// Started by the logon task with the user's elevated token. Windows gives a
// task the environment from HKCU\Environment, which any normal program can
// write, and the .NET loader takes a profiler DLL and an install root from it.
// Start the helper with a fixed environment instead. Takes no arguments and
// only ever runs the helper beside it, in the protected program directory.
#![windows_subsystem = "windows"]
use std::ffi::{OsStr, OsString, c_void};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::ptr::{null, null_mut};

#[repr(C)]
struct StartupInfo {
    cb: u32,
    reserved: *mut u16,
    desktop: *mut u16,
    title: *mut u16,
    rest: [u32; 8],
    show: u16,
    reserved2: u16,
    reserved3: *mut u8,
    std: [*mut c_void; 3],
}
#[repr(C)]
struct ProcessInfo {
    process: *mut c_void,
    thread: *mut c_void,
    pid: u32,
    tid: u32,
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetSystemWindowsDirectoryW(buffer: *mut u16, size: u32) -> u32;
    fn CreateProcessW(
        app: *const u16, cmd: *mut u16, pa: *const c_void, ta: *const c_void, inherit: i32,
        flags: u32, env: *const c_void, dir: *const u16, si: *const StartupInfo, pi: *mut ProcessInfo,
    ) -> i32;
    fn WaitForSingleObject(handle: *mut c_void, ms: u32) -> u32;
    fn GetExitCodeProcess(handle: *mut c_void, code: *mut u32) -> i32;
}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain([0]).collect()
}

fn run() -> Option<i32> {
    let mut buffer = [0u16; 300];
    let n = unsafe { GetSystemWindowsDirectoryW(buffer.as_mut_ptr(), 300) } as usize;
    if n == 0 || n >= 300 {
        return None;
    }
    let windows = OsString::from_wide(&buffer[..n]);
    let mut system = windows.clone();
    system.push("\\System32");
    let mut path = system.clone();
    path.push(";");
    path.push(&windows);

    // The block must be sorted by name.
    let mut vars: Vec<(&str, OsString)> = vec![
        ("PATH", path),
        ("SystemDrive", OsString::from_wide(&buffer[..2])),
        ("SystemRoot", windows.clone()),
        ("windir", windows),
    ];
    // Data folders of this user. The helper never loads code from them.
    for name in ["APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "USERDOMAIN", "USERNAME", "USERPROFILE"] {
        if let Some(value) = std::env::var_os(name) {
            vars.push((name, value));
        }
    }
    vars.sort_by_key(|(name, _)| name.to_ascii_uppercase());
    let mut block = Vec::new();
    for (name, value) in vars {
        let mut entry = OsString::from(name);
        entry.push("=");
        entry.push(value);
        block.extend(wide(&entry));
    }
    block.push(0);

    let folder = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let app = folder.join("khLink-SkydiveMic.exe");
    let mut command = OsString::from("\"");
    command.push(&app);
    command.push("\" serve");
    let (app, mut command, dir) = (wide(app.as_os_str()), wide(&command), wide(&system));
    let mut startup: StartupInfo = unsafe { std::mem::zeroed() };
    startup.cb = size_of::<StartupInfo>() as u32;
    let mut info = ProcessInfo { process: null_mut(), thread: null_mut(), pid: 0, tid: 0 };
    unsafe {
        // CREATE_UNICODE_ENVIRONMENT
        if CreateProcessW(app.as_ptr(), command.as_mut_ptr(), null(), null(), 0, 0x400,
            block.as_ptr().cast(), dir.as_ptr(), &startup, &mut info) == 0
        {
            return None;
        }
        // Stay until it ends, so that the task can restart it after a crash.
        WaitForSingleObject(info.process, u32::MAX);
        let mut code = 1;
        GetExitCodeProcess(info.process, &mut code);
        Some(code as i32)
    }
}

fn main() {
    std::process::exit(run().unwrap_or(1));
}
