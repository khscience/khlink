use std::ffi::CString;
use std::mem::size_of_val;
use windows::Win32::Foundation::{
    CloseHandle, ERROR_FILE_NOT_FOUND, HANDLE, HWND, LPARAM, WAIT_ABANDONED, WAIT_OBJECT_0,
    WAIT_TIMEOUT, WPARAM,
};
use windows::Win32::System::{
    DataExchange::COPYDATASTRUCT,
    StationsAndDesktops::{
        GetProcessWindowStation, GetThreadDesktop, GetUserObjectInformationW, UOI_NAME,
    },
    Threading::{
        CreateMutexW, GetCurrentThreadId, OpenMutexW, ReleaseMutex, SYNCHRONIZATION_SYNCHRONIZE,
        WaitForSingleObject,
    },
};
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, FindWindowW, GetWindowThreadProcessId, MB_ICONWARNING, MB_OK,
    MessageBoxW, SMTO_ABORTIFHUNG, SMTO_BLOCK, SMTO_ERRORONEXIT, SendMessageTimeoutW, WM_COPYDATA,
};
use windows::core::{PCWSTR, w};

// The endpoint belongs to tauri-plugin-single-instance 2.x. Forward before Tauri creates
// its event loop so an unresponsive instance cannot block a second launcher indefinitely.
const STARTUP_MUTEX: PCWSTR = w!("vip.khlink.desktop-startup");
const INSTANCE_MUTEX: PCWSTR = w!("vip.khlink.desktop-sim");
const INSTANCE_CLASS: PCWSTR = w!("vip.khlink.desktop-sic");
const INSTANCE_WINDOW: PCWSTR = w!("vip.khlink.desktop-siw");
const INSTANCE_MESSAGE: usize = 1542;
const STARTUP_TIMEOUT_MS: u32 = 5_000;
const WAKE_TIMEOUT_MS: u32 = 2_000;

pub(crate) enum Launch {
    Start(StartupLock),
    Existing,
    Blocked(StartupError),
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum StartupError {
    NonInteractiveDesktop,
    Starting,
    WindowUnavailable,
    WakeFailed,
    InstanceCheckFailed,
}

impl StartupError {
    pub(crate) fn diagnostic(&self) -> (&'static str, &'static str) {
        match self {
            Self::NonInteractiveDesktop => (
                "desktop_startup_noninteractive",
                "桌面启动请求来自非交互桌面，未创建 khLink 窗口。",
            ),
            Self::Starting => (
                "desktop_startup_busy",
                "khLink 正在启动，请稍后从开始菜单或桌面快捷方式重新打开。",
            ),
            Self::WindowUnavailable => (
                "desktop_startup_window_unavailable",
                "已有 khLink 桌面进程，但当前桌面找不到它的窗口。请稍后重试。如果仍打不开，请在任务管理器结束 khLink 桌面进程后重新打开。",
            ),
            Self::WakeFailed => (
                "desktop_startup_wake_failed",
                "khLink 窗口暂时无响应，请稍后重试。如果持续无响应，请退出 khLink 桌面端后重新打开。",
            ),
            Self::InstanceCheckFailed => (
                "desktop_startup_instance_check_failed",
                "无法确认 khLink 桌面进程的状态。请使用与现有 khLink 相同的 Windows 用户从开始菜单打开。",
            ),
        }
    }

    pub(crate) fn can_show_notice(&self) -> bool {
        *self != Self::NonInteractiveDesktop
    }
}

pub(crate) struct StartupLock(HANDLE);

impl StartupLock {
    fn acquire(name: PCWSTR, timeout: u32) -> Result<Self, StartupError> {
        let handle = unsafe { CreateMutexW(None, false, name) }
            .map_err(|_| StartupError::InstanceCheckFailed)?;
        let result = unsafe { WaitForSingleObject(handle, timeout) };
        match result {
            WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(Self(handle)),
            _ => {
                let _ = unsafe { CloseHandle(handle) };
                Err(if result == WAIT_TIMEOUT {
                    StartupError::Starting
                } else {
                    StartupError::InstanceCheckFailed
                })
            }
        }
    }
}

impl Drop for StartupLock {
    fn drop(&mut self) {
        unsafe {
            let _ = ReleaseMutex(self.0);
            let _ = CloseHandle(self.0);
        }
    }
}

pub(crate) fn prepare(args: &[String], background: bool) -> Launch {
    if !on_interactive_desktop() {
        return Launch::Blocked(StartupError::NonInteractiveDesktop);
    }

    // Hold this until Tauri's instance endpoint is registered. This serializes even cold launches.
    let lock = match StartupLock::acquire(STARTUP_MUTEX, STARTUP_TIMEOUT_MS) {
        Ok(lock) => lock,
        Err(error) => return Launch::Blocked(error),
    };

    if let Ok(window) = unsafe { FindWindowW(INSTANCE_CLASS, INSTANCE_WINDOW) } {
        return if background || wake_window(window, args, WAKE_TIMEOUT_MS) {
            Launch::Existing
        } else {
            Launch::Blocked(StartupError::WakeFailed)
        };
    }

    match instance_exists(INSTANCE_MUTEX) {
        Ok(false) => {
            if mic_launch_args(args) {
                // Never wait for PowerShell or UAC while holding the startup
                // lock. This runs only on a genuine, interactive cold start.
                let _ = std::thread::Builder::new()
                    .name("skydive-startup".into())
                    .spawn(|| {
                        let _ = start_opted_in_mic();
                    });
            }
            Launch::Start(lock)
        }
        Ok(true) => Launch::Blocked(StartupError::WindowUnavailable),
        Err(error) => Launch::Blocked(error),
    }
}

// Limit the local script launch to this child. Group and explicitly
// configured restrictions still apply (checked in skydive-share.ps1).
pub(crate) const SKY_SCRIPT_ARGS: [&str; 6] = [
    "-STA", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-File",
];

fn mic_launch_args(args: &[String]) -> bool {
    matches!(args, [_]) || matches!(args, [_, arg] if arg == "--background")
}

fn start_opted_in_mic() -> Option<()> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use winreg::{RegKey, enums::HKEY_CURRENT_USER};

    let settings = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\khLink\Skydive")
        .ok()?;
    let pref: String = settings.get_value("MicAtStartup").ok()?;
    if pref.is_empty() {
        return None;
    }
    // No path, parameters or commands come from the preference or launch
    // arguments. The local trust manager rechecks the grant and binary.
    let install = dirs::data_local_dir()?.join("khLink");
    if std::env::current_exe().ok()? != install.join("kh-link-desktop.exe") {
        return None;
    }
    let scripts = install.join("connector").join("scripts");
    let script = scripts.join("skydive-share.ps1");
    if !script.is_file() || !scripts.join("khLink-SkydiveMic.exe").is_file() {
        return None;
    }
    let powershell = std::path::PathBuf::from(std::env::var_os("SystemRoot")?)
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    Command::new(powershell)
        .args(SKY_SCRIPT_ARGS)
        .arg(script)
        .arg("-MicStartup")
        .current_dir(scripts)
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .ok()?;
    Some(())
}

fn instance_exists(name: PCWSTR) -> Result<bool, StartupError> {
    match unsafe { OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, false, name) } {
        Ok(handle) => {
            let _ = unsafe { CloseHandle(handle) };
            Ok(true)
        }
        Err(error) if error.code() == ERROR_FILE_NOT_FOUND.to_hresult() => Ok(false),
        Err(_) => Err(StartupError::InstanceCheckFailed),
    }
}

fn on_interactive_desktop() -> bool {
    let Ok(station) = (unsafe { GetProcessWindowStation() }) else {
        return false;
    };
    let Ok(desktop) = (unsafe { GetThreadDesktop(GetCurrentThreadId()) }) else {
        return false;
    };
    object_has_name(HANDLE(station.0), "WinSta0") && object_has_name(HANDLE(desktop.0), "Default")
}

fn object_has_name(handle: HANDLE, expected: &str) -> bool {
    let mut name = [0u16; 64];
    if unsafe {
        GetUserObjectInformationW(
            handle,
            UOI_NAME,
            Some(name.as_mut_ptr().cast()),
            size_of_val(&name) as u32,
            None,
        )
    }
    .is_err()
    {
        return false;
    }
    let len = name.iter().position(|ch| *ch == 0).unwrap_or(name.len());
    String::from_utf16_lossy(&name[..len]).eq_ignore_ascii_case(expected)
}

fn wake_window(window: HWND, args: &[String], timeout: u32) -> bool {
    let Ok(payload) = CString::new(format!("|{}", args.join("|"))) else {
        return false;
    };
    let packet = COPYDATASTRUCT {
        dwData: INSTANCE_MESSAGE,
        cbData: payload.as_bytes_with_nul().len() as u32,
        lpData: payload.as_ptr().cast_mut().cast(),
    };
    let mut pid = 0;
    let mut handled = 0;
    unsafe {
        GetWindowThreadProcessId(window, Some(&mut pid));
        if pid != 0 {
            let _ = AllowSetForegroundWindow(pid);
        }
        SendMessageTimeoutW(
            window,
            WM_COPYDATA,
            WPARAM(0),
            LPARAM(&packet as *const COPYDATASTRUCT as isize),
            SMTO_BLOCK | SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT,
            timeout,
            Some(&mut handled),
        )
        .0 != 0
            && handled != 0
    }
}

pub(crate) fn show_notice(message: &str) {
    let title = w!("打开 khLink");
    let message: Vec<u16> = message.encode_utf16().chain([0]).collect();
    unsafe {
        MessageBoxW(
            None,
            PCWSTR(message.as_ptr()),
            title,
            MB_OK | MB_ICONWARNING,
        )
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mic_prompt_only_for_normal_start_or_login() {
        let app = String::from("kh-link-desktop.exe");
        assert!(mic_launch_args(std::slice::from_ref(&app)));
        assert!(mic_launch_args(&[app.clone(), "--background".into()]));
        assert!(!mic_launch_args(&[app.clone(), "khlink://focus".into()]));
        assert!(!mic_launch_args(&[
            app,
            "--background".into(),
            "--other".into()
        ]));
        assert!(!mic_launch_args(&[]));
    }

    use windows::Win32::System::StationsAndDesktops::{CloseDesktop, HDESK, SetThreadDesktop};

    #[link(name = "user32")]
    unsafe extern "system" {
        fn CreateDesktopW(
            name: PCWSTR,
            device: PCWSTR,
            mode: *const core::ffi::c_void,
            flags: u32,
            access: u32,
            security: *const core::ffi::c_void,
        ) -> HDESK;
    }

    #[test]
    fn refuses_a_noninteractive_desktop_before_touching_the_instance_lock() {
        std::thread::spawn(|| {
            let name: Vec<u16> = format!("khLinkTest-{}", std::process::id())
                .encode_utf16()
                .chain([0])
                .collect();
            unsafe {
                let original = GetThreadDesktop(GetCurrentThreadId()).unwrap();
                let alternate = CreateDesktopW(
                    PCWSTR(name.as_ptr()),
                    PCWSTR::null(),
                    std::ptr::null(),
                    0,
                    0x01ff,
                    std::ptr::null(),
                );
                assert!(!alternate.0.is_null());
                SetThreadDesktop(alternate).unwrap();
                let launch = prepare(&[], true);
                SetThreadDesktop(original).unwrap();
                CloseDesktop(alternate).unwrap();
                assert!(matches!(
                    launch,
                    Launch::Blocked(StartupError::NonInteractiveDesktop)
                ));
            }
        })
        .join()
        .unwrap();
    }
}
