//! Managed embedded background engine lifecycle for unified khLink Desktop.
//!
//! When installed via the combined package, `kh-link-desktop.exe` ships its
//! background engine right beside itself in `<install_dir>\connector\`.
//! This module makes the desktop app own that lifecycle cleanly:
//! - Auto-ensures the bundled engine is running on desktop launch.
//! - Uses the `FengzhuAgentBridge` scheduled task when it points at this
//!   bundled copy (keeping logon auto-start and Task Scheduler job hygiene),
//!   and falls back to directly spawning `<install_dir>\connector\node.exe`
//!   detached with `CREATE_NO_WINDOW` if the task is absent or fails.
//! - Provides gentle self-healing while Desktop is open, safe pause during
//!   in-app hot updates, explicit restart, and clean full shutdown ("完全退出").

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter};

use crate::{
    Runtime, app_dir, append_custom_diagnostic, autostart_enabled, connector_config_path,
    connector_is_running, connector_status, ensure_local_engine_config, now_ms,
};

const NO_WINDOW: u32 = 0x08000000;
const DETACHED_PROCESS: u32 = 0x00000008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;

static ENGINE_UPDATING: AtomicBool = AtomicBool::new(false);
static ENGINE_STOPPED_BY_USER: AtomicBool = AtomicBool::new(false);
static MANAGED_PID: AtomicU32 = AtomicU32::new(0);
static ENGINE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

pub fn emit_engine_ready() {
    if let Some(app) = APP_HANDLE.get() {
        let _ = app.emit(
            "engine-ready",
            json!({
                "running": true,
                "mode": engine_mode_name(),
                "at": now_ms(),
            }),
        );
    }
}

fn user_stopped_path() -> Option<PathBuf> {
    app_dir().ok().map(|dir| dir.join("user-stopped.json"))
}

fn save_user_stopped_at(path: &Path, restore_autostart: bool) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(
        path,
        json!({ "stoppedAt": now_ms(), "restoreAutostart": restore_autostart }).to_string(),
    );
}

fn take_user_stopped_at(path: &Path) -> Option<bool> {
    let text = fs::read_to_string(path).ok()?;
    let _ = fs::remove_file(path);
    let parsed: Value = serde_json::from_str(&text).ok()?;
    Some(
        parsed
            .get("restoreAutostart")
            .and_then(Value::as_bool)
            .unwrap_or(true),
    )
}

pub struct UpdateGuard;

impl Drop for UpdateGuard {
    fn drop(&mut self) {
        ENGINE_UPDATING.store(false, Ordering::SeqCst);
    }
}

/// Pauses watchdog auto-recovery for the duration of an in-app engine update.
pub fn begin_update() -> UpdateGuard {
    ENGINE_UPDATING.store(true, Ordering::SeqCst);
    UpdateGuard
}

pub(crate) fn lock_engine() -> std::sync::MutexGuard<'static, ()> {
    ENGINE_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn normalize_win_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    stripped.replace('/', "\\").to_ascii_lowercase()
}

pub(crate) fn image_path_matches_bundled_node(image_path: &Path, dir: &Path) -> bool {
    let expected = dir.join("node.exe");
    let expected_norm = normalize_win_path(&fs::canonicalize(&expected).unwrap_or(expected));
    let actual_norm = normalize_win_path(
        &fs::canonicalize(image_path).unwrap_or_else(|_| image_path.to_path_buf()),
    );
    !actual_norm.is_empty() && actual_norm == expected_norm
}

#[cfg(windows)]
fn process_image_path(pid: u32) -> Option<PathBuf> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    };
    use windows::core::PWSTR;

    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut buf = vec![0u16; 32768];
    let mut len = buf.len() as u32;
    let ok = unsafe {
        QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len)
    }
    .is_ok();
    unsafe {
        let _ = CloseHandle(handle);
    }
    if !ok || len == 0 {
        return None;
    }
    Some(PathBuf::from(String::from_utf16_lossy(&buf[..len as usize])))
}

pub(crate) fn pid_matches_bundled_node(pid: u32, dir: &Path) -> bool {
    #[cfg(windows)]
    {
        process_image_path(pid).is_some_and(|image| image_path_matches_bundled_node(&image, dir))
    }
    #[cfg(not(windows))]
    {
        let _ = (pid, dir);
        false
    }
}

/// Pure helper so unit tests can verify bundled layout detection.
pub fn bundled_dir_at(exe_dir: &Path) -> Option<PathBuf> {
    let dir = exe_dir.join("connector");
    let complete = ["node.exe", "src\\cli.js", "package.json"]
        .iter()
        .all(|name| dir.join(name).is_file());
    complete.then_some(dir)
}

/// Locate `<install_dir>\connector` next to the running `kh-link-desktop.exe`.
pub fn bundled_dir() -> Option<PathBuf> {
    let exe_dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    bundled_dir_at(&exe_dir)
}

pub fn engine_mode_name() -> &'static str {
    if bundled_dir().is_some() {
        "bundled"
    } else {
        "external"
    }
}

const TASK_QUERY_SCRIPT: &str = r#"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$t = Get-ScheduledTask -TaskName FengzhuAgentBridge -ErrorAction SilentlyContinue
if ($t) { ($t.Actions | ForEach-Object { $_.Arguments }) -join "`n" }
"#;

const NODE_ALIVE_SCRIPT: &str = r#"
$dir = $env:KHLINK_ENGINE_DIR
if (-not $dir) { exit 0 }
# A lingering codex-host or MCP process also runs from this directory.
# Match only the supervisor/worker invocation, as in connector-task.ps1.
$cli = Join-Path $dir 'src\cli.js'
$p = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object {
    if (!$_.CommandLine) { return $false }
    $parts = [regex]::Matches($_.CommandLine.Replace('/', '\'), '"[^"]*"|[^\s"]+')
    $parts.Count -ge 2 -and $parts[1].Value.Trim('"') -eq $cli -and
      ($parts.Count -eq 2 -or $parts[2].Value.Trim('"') -ceq 'start')
  }
if ($p) { 'alive' }
"#;

/// Query the `FengzhuAgentBridge` scheduled task's action arguments, if registered.
/// Uses `-EncodedCommand` so PowerShell never strips quotes or escape sequences.
pub fn scheduled_task_arguments() -> Option<String> {
    let encoded = crate::notifications::encode_powershell_command(TASK_QUERY_SCRIPT);
    let mut command = Command::new("powershell.exe");
    command.args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded]);
    #[cfg(windows)]
    command.creation_flags(NO_WINDOW);
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() { None } else { Some(text) }
}

/// Returns true if the scheduled task explicitly launches `<dir>\src\cli.js`.
pub fn task_args_match_dir(task_args: Option<&str>, dir: &Path) -> bool {
    let Some(args) = task_args else {
        return false;
    };
    let cli = normalize_win_path(&dir.join("src").join("cli.js"));
    args.lines().any(|line| {
        // The registered actions have simple quoted paths and no escaped
        // quotes. Never treat a path passed as data to another job as ours.
        let args = line.replace('/', "\\");
        let parts: Vec<_> = args
            .split('"')
            .enumerate()
            .flat_map(|(i, chunk)| {
                if i % 2 == 1 {
                    vec![chunk]
                } else {
                    chunk.split_whitespace().collect()
                }
            })
            .collect();
        let index = match parts.first() {
            Some(value) if value.eq_ignore_ascii_case("--headless") => 2,
            Some(value) if value.to_ascii_lowercase().ends_with(r"\run-program-hidden.vbs") => 3,
            _ => 0,
        };
        let node = index == 0
            || parts.get(index - 1).is_some_and(|exe| {
                matches!(exe.to_ascii_lowercase().rsplit('\\').next(), Some("node.exe" | "node"))
            });
        node && parts.get(index).is_some_and(|arg| normalize_win_path(Path::new(arg)) == cli)
            && matches!(parts.get(index + 1), None | Some(&"start"))
    })
}

/// Returns true if this desktop installation owns its bundled connector:
/// either the scheduled task runs this bundled copy, OR no scheduled task exists
/// (meaning desktop directly supervises `<install_dir>\connector`).
/// Returns false only when a scheduled task explicitly points at a different
/// path (e.g., a developer's source checkout).
pub fn owns_bundled_dir_with_task(task_args: Option<&str>, dir: &Path) -> bool {
    match task_args {
        None => true,
        Some(_) => task_args_match_dir(task_args, dir),
    }
}

pub fn task_runs(dir: &Path) -> bool {
    task_args_match_dir(scheduled_task_arguments().as_deref(), dir)
}

pub fn owns_bundled_dir(dir: &Path) -> bool {
    owns_bundled_dir_with_task(scheduled_task_arguments().as_deref(), dir)
}

fn bundled_node_process_alive(dir: &Path) -> bool {
    let encoded = crate::notifications::encode_powershell_command(NODE_ALIVE_SCRIPT);
    let mut command = Command::new("powershell.exe");
    command
        .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded])
        .env("KHLINK_ENGINE_DIR", dir);
    #[cfg(windows)]
    command.creation_flags(NO_WINDOW);
    command
        .output()
        .ok()
        .map(|out| out.status.success() && String::from_utf8_lossy(&out.stdout).contains("alive"))
        .unwrap_or(false)
}

fn run_schtasks(args: &[&str]) -> Result<(), String> {
    let mut command = Command::new("schtasks.exe");
    command.args(args);
    #[cfg(windows)]
    command.creation_flags(NO_WINDOW);
    let output = command
        .output()
        .map_err(|error| format!("无法调用计划任务：{error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        Err(if detail.is_empty() {
            "计划任务执行失败".into()
        } else {
            detail
        })
    }
}

/// Directly spawns `<dir>\node.exe <dir>\src\cli.js start --codex-host` detached,
/// without a console window. `cli.js` starts its own supervisor child and logs
/// to `%APPDATA%\FengzhuAgentBridge\logs\`.
pub fn spawn_bundled_node(dir: &Path) -> Result<u32, String> {
    let node = dir.join("node.exe");
    let cli = dir.join("src").join("cli.js");
    if !node.is_file() || !cli.is_file() {
        return Err("内置后台引擎文件不完整，请重新安装 khLink".into());
    }
    let mut command = Command::new(&node);
    command
        .arg(&cli)
        .args(["start", "--codex-host"])
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(NO_WINDOW | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    let child = command
        .spawn()
        .map_err(|error| format!("无法启动内置后台引擎：{error}"))?;
    let pid = child.id();
    MANAGED_PID.store(pid, Ordering::SeqCst);
    Ok(pid)
}

fn run_task_script_args(dir: &Path, action: &str, extra: &[&str]) -> Result<(), String> {
    let script = dir.join("connector-task.ps1");
    if !script.is_file() {
        return Err("缺少内置引擎控制脚本".into());
    }
    let mut command = Command::new("powershell.exe");
    command
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(script)
        .args(["-Action", action])
        .args(extra);
    #[cfg(windows)]
    command.creation_flags(NO_WINDOW);
    let output = command
        .output()
        .map_err(|error| format!("无法运行内置引擎脚本：{error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "内置引擎脚本失败（{action}）：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

fn run_task_script(dir: &Path, action: &str) -> Result<(), String> {
    run_task_script_args(dir, action, &[])
}

/// Synchronize the bundled engine's Task Scheduler logon/repetition triggers
/// with the unified desktop "开机自动运行" toggle without stopping a running engine.
pub fn sync_engine_autostart(enabled: bool) {
    let Some(dir) = bundled_dir() else {
        return;
    };
    if !owns_bundled_dir(&dir) || !dir.join("connector-task.ps1").is_file() {
        return;
    }
    let extra: &[&str] = if enabled { &[] } else { &["-NoAutoStart"] };
    let _ = run_task_script_args(&dir, "set-autostart", extra);
}

fn restore_triggers_if_user_stopped() {
    let Some(path) = user_stopped_path() else {
        return;
    };
    let Some(restore_autostart) = take_user_stopped_at(&path) else {
        return;
    };
    let should_enable = restore_autostart && autostart_enabled();
    sync_engine_autostart(should_enable);
}

fn wait_until_running(timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if connector_is_running() {
            return true;
        }
        thread::sleep(Duration::from_millis(200));
    }
    connector_is_running()
}

/// Start the bundled engine at `dir`: prefers the matching scheduled task so
/// Task Scheduler stays aware of it, and transparently falls back to direct
/// detached `node.exe` launch if the task is missing or fails to wake it.
pub fn start_bundled_engine(dir: &Path) -> Result<(), String> {
    ENGINE_STOPPED_BY_USER.store(false, Ordering::SeqCst);
    if connector_is_running() {
        return Ok(());
    }
    if task_runs(dir) {
        if run_schtasks(&["/Run", "/TN", "FengzhuAgentBridge"]).is_ok() {
            if wait_until_running(Duration::from_millis(2400)) || bundled_node_process_alive(dir) {
                return Ok(());
            }
        }
    }
    if bundled_node_process_alive(dir) {
        return Ok(());
    }
    spawn_bundled_node(dir)?;
    Ok(())
}

/// Stop the bundled engine at `dir` regardless of whether it was started by
/// Task Scheduler or directly spawned by the desktop app.
pub fn stop_bundled_engine(dir: &Path) -> Result<(), String> {
    if dir.join("connector-task.ps1").is_file() {
        let result = run_task_script(dir, "stop");
        MANAGED_PID.store(0, Ordering::SeqCst);
        crate::invalidate_connector_status();
        return result;
    }
    let _ = run_schtasks(&["/End", "/TN", "FengzhuAgentBridge"]);
    let pid = MANAGED_PID.swap(0, Ordering::SeqCst);
    if pid > 0 && pid_matches_bundled_node(pid, dir) {
        let mut kill = Command::new("taskkill.exe");
        kill.args(["/PID", &pid.to_string(), "/T", "/F"]);
        #[cfg(windows)]
        kill.creation_flags(NO_WINDOW);
        let _ = kill.output();
    }
    crate::invalidate_connector_status();
    Ok(())
}

/// Ensure the background engine (bundled or external scheduled task) is running.
pub fn ensure_engine_running() -> Result<(), String> {
    let _guard = lock_engine();
    if ENGINE_UPDATING.load(Ordering::SeqCst) {
        return Err("内置后台引擎正在更新中，请稍候".into());
    }
    ENGINE_STOPPED_BY_USER.store(false, Ordering::SeqCst);
    restore_triggers_if_user_stopped();
    if connector_is_running() {
        return Ok(());
    }
    if let Some(dir) = bundled_dir() {
        return start_bundled_engine(&dir);
    }
    run_schtasks(&["/Run", "/TN", "FengzhuAgentBridge"])
        .map_err(|error| format!("后台引擎启动失败：{error}"))
}

/// Stop the background engine when the user selects "完全退出 khLink".
/// Also pauses Task Scheduler repeating triggers so Windows does not silently
/// resurrect the engine 2 minutes later; triggers are restored on next launch.
pub fn stop_engine_for_exit() {
    let _guard = lock_engine();
    ENGINE_STOPPED_BY_USER.store(true, Ordering::SeqCst);
    if let Some(path) = user_stopped_path() {
        save_user_stopped_at(&path, autostart_enabled());
    }
    if let Some(dir) = bundled_dir() {
        if dir.join("connector-task.ps1").is_file() {
            let _ = run_task_script(&dir, "pause");
            MANAGED_PID.store(0, Ordering::SeqCst);
            crate::invalidate_connector_status();
        } else {
            let _ = stop_bundled_engine(&dir);
        }
    } else {
        let _ = run_schtasks(&["/End", "/TN", "FengzhuAgentBridge"]);
        crate::invalidate_connector_status();
    }
}

/// Cleanly restart the background engine and wait for its heartbeat.
pub fn restart_engine() -> Result<Value, String> {
    let _guard = lock_engine();
    if ENGINE_UPDATING.load(Ordering::SeqCst) {
        return Err("内置后台引擎正在更新中，请稍候".into());
    }
    ENGINE_STOPPED_BY_USER.store(false, Ordering::SeqCst);
    restore_triggers_if_user_stopped();
    if let Some(dir) = bundled_dir() {
        let _ = stop_bundled_engine(&dir);
        thread::sleep(Duration::from_millis(500));
        start_bundled_engine(&dir)?;
    } else {
        let _ = run_schtasks(&["/End", "/TN", "FengzhuAgentBridge"]);
        thread::sleep(Duration::from_millis(500));
        run_schtasks(&["/Run", "/TN", "FengzhuAgentBridge"])
            .map_err(|error| format!("后台引擎启动失败：{error}"))?;
    }
    let online = wait_until_running(Duration::from_secs(15));
    if online {
        emit_engine_ready();
    }
    let status = connector_status();
    append_custom_diagnostic(
        if online { "info" } else { "warn" },
        "engine_restart",
        if online {
            "内置后台引擎已手动重启并上线"
        } else {
            "内置后台引擎已触发重启，正在等待心跳上线"
        },
        &status,
    );
    Ok(json!({
        "restarted": true,
        "running": online,
        "mode": engine_mode_name(),
        "connector": status,
    }))
}

fn config_exists() -> bool {
    connector_config_path()
        .map(|path| path.is_file())
        .unwrap_or(false)
}

/// Background startup bootstrap + gentle self-healing watchdog.
/// Runs inside `setup()` on a background thread so opening the desktop window
/// is never blocked by engine startup. Emits `engine-ready` whenever the engine
/// comes online so the UI reconnects immediately without waiting on retry timers.
pub fn spawn_lifecycle_watchdog(shared: Arc<Mutex<Runtime>>, app: AppHandle) {
    let _ = APP_HANDLE.set(app);
    thread::spawn(move || {
        // Short yield so the WebView window paints immediately.
        thread::sleep(Duration::from_millis(250));

        let mut was_running = connector_is_running();

        // 1. Startup auto-ensure: restore paused triggers (if any) and boot the embedded engine.
        if !ENGINE_UPDATING.load(Ordering::SeqCst)
            && !ENGINE_STOPPED_BY_USER.load(Ordering::SeqCst)
            && !was_running
        {
            let ready = if config_exists() {
                true
            } else if bundled_dir().is_some() {
                ensure_local_engine_config(&shared).is_ok()
            } else {
                false
            };
            if ready {
                match ensure_engine_running() {
                    Ok(()) => {
                        let up = wait_until_running(Duration::from_secs(12));
                        if up {
                            was_running = true;
                            emit_engine_ready();
                        }
                        let status = connector_status();
                        append_custom_diagnostic(
                            if up { "info" } else { "warn" },
                            "engine_autostart",
                            if up {
                                "随桌面启动已自动拉起内置后台引擎"
                            } else {
                                "随桌面启动已触发后台引擎，正在初始化"
                            },
                            &status,
                        );
                    }
                    Err(error) => {
                        let status = connector_status();
                        append_custom_diagnostic(
                            "warn",
                            "engine_autostart_failed",
                            &format!("随桌面启动拉起后台引擎失败：{error}"),
                            &status,
                        );
                    }
                }
            }
        } else if was_running {
            // Even if engine was already running, clean up any stale user-stopped marker.
            restore_triggers_if_user_stopped();
        }

        // 2. Gentle self-healing loop while Desktop stays open.
        // While warming up (not yet running), check every 1s so `engine-ready`
        // pushes to the UI the instant the engine finishes initializing.
        let mut misses: u32 = 0;
        let mut consecutive_failures: u32 = 0;
        let mut last_attempt: Option<Instant> = None;
        let started_at = Instant::now();

        loop {
            let warming = !was_running && started_at.elapsed() < Duration::from_secs(30);
            thread::sleep(Duration::from_secs(if warming { 1 } else { 15 }));
            if ENGINE_UPDATING.load(Ordering::SeqCst)
                || ENGINE_STOPPED_BY_USER.load(Ordering::SeqCst)
            {
                misses = 0;
                continue;
            }
            if connector_is_running() {
                if !was_running {
                    was_running = true;
                    emit_engine_ready();
                }
                misses = 0;
                consecutive_failures = 0;
                continue;
            }
            was_running = false;
            if warming || !config_exists() {
                continue;
            }
            misses = misses.saturating_add(1);
            if misses < 2 || consecutive_failures >= 3 {
                continue;
            }
            if last_attempt.is_some_and(|at| at.elapsed() < Duration::from_secs(60)) {
                continue;
            }
            last_attempt = Some(Instant::now());
            match ensure_engine_running() {
                Ok(()) => {
                    if wait_until_running(Duration::from_secs(10)) {
                        was_running = true;
                        emit_engine_ready();
                        misses = 0;
                        consecutive_failures = 0;
                        let status = connector_status();
                        append_custom_diagnostic(
                            "info",
                            "engine_auto_recovered",
                            "检测到后台引擎离线，已自动拉起恢复",
                            &status,
                        );
                    } else {
                        consecutive_failures += 1;
                    }
                }
                Err(error) => {
                    consecutive_failures += 1;
                    let status = connector_status();
                    append_custom_diagnostic(
                        "warn",
                        "engine_auto_recover_failed",
                        &format!("后台引擎自动恢复失败：{error}"),
                        &status,
                    );
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn bundled_dir_requires_node_cli_and_package() {
        let base = std::env::temp_dir().join(format!("khlink-bundled-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let conn = base.join("connector");
        fs::create_dir_all(conn.join("src")).unwrap();
        fs::write(conn.join("node.exe"), b"").unwrap();
        assert!(bundled_dir_at(&base).is_none());
        fs::write(conn.join("src").join("cli.js"), b"").unwrap();
        assert!(bundled_dir_at(&base).is_none());
        fs::write(conn.join("package.json"), b"{}").unwrap();
        assert_eq!(bundled_dir_at(&base).as_deref(), Some(conn.as_path()));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn task_ownership_requires_the_connector_start_entrypoint() {
        let dir = Path::new(r"C:\Some Folder\connector");
        let cli = r"C:\Some Folder\connector\src\cli.js";
        for args in [
            format!(r#""{cli}" start"#),
            format!(r#""{cli}""#),
            format!(r#""C:\Some Folder\run-program-hidden.vbs" "C:\Some Folder" "C:\Some Folder\node.exe" "{cli}" start --codex-host"#),
            r#"--headless "C:\node.exe" "C:/Some Folder/connector/src/cli.js" start"#.to_string(),
        ] {
            assert!(task_args_match_dir(Some(&args), dir), "{args}");
        }
        for args in [
            format!(r#""{cli}.backup" start"#),
            format!(r#""{cli}" mcp-install"#),
            format!(r#""{cli}" START"#),
            format!(r#""other.js" "{cli}" start"#),
            format!(r#"--headless "C:\tool.exe" "{cli}" start"#),
            "--headless".into(),
        ] {
            assert!(!task_args_match_dir(Some(&args), dir), "{args}");
        }
    }

    #[test]
    fn ownership_allows_missing_task_or_matching_task_and_rejects_external_checkout() {
        let dir = Path::new(r"C:\Users\me\AppData\Local\khLink\connector");
        assert!(owns_bundled_dir_with_task(None, dir));
        assert!(owns_bundled_dir_with_task(
            Some(r#""C:\Users\me\AppData\Local\khLink\connector\src\cli.js" start --codex-host"#),
            dir,
        ));
        assert!(task_args_match_dir(
            Some(r#"--headless "c:\users\me\appdata\local\khlink\connector\node.exe" "c:\users\me\appdata\local\khlink\connector\src\cli.js" start"#),
            dir,
        ));
        assert!(!owns_bundled_dir_with_task(
            Some(r#""I:\work\fengzhu-agent-bridge\fengzhu-connect\src\cli.js" start --codex-host"#),
            dir,
        ));
    }

    static UPDATE_TEST_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn update_guard_toggles_flag_cleanly() {
        let _serial = UPDATE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        assert!(!ENGINE_UPDATING.load(Ordering::SeqCst));
        {
            let _guard = begin_update();
            assert!(ENGINE_UPDATING.load(Ordering::SeqCst));
        }
        assert!(!ENGINE_UPDATING.load(Ordering::SeqCst));
    }

    #[test]
    fn user_stopped_marker_persists_restore_flag_and_consumes_once() {
        let base = std::env::temp_dir().join(format!("khlink-stopped-{}", std::process::id()));
        let marker = base.join("user-stopped.json");
        let _ = fs::remove_dir_all(&base);
        assert_eq!(take_user_stopped_at(&marker), None);
        save_user_stopped_at(&marker, true);
        assert!(marker.is_file());
        assert_eq!(take_user_stopped_at(&marker), Some(true));
        assert!(!marker.exists());
        assert_eq!(take_user_stopped_at(&marker), None);
        save_user_stopped_at(&marker, false);
        assert_eq!(take_user_stopped_at(&marker), Some(false));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn encoded_engine_queries_preserve_quotes_and_backticks() {
        use base64::Engine as _;
        use base64::engine::general_purpose::STANDARD as B64;
        for (script, expected) in [
            (TASK_QUERY_SCRIPT, r#"-join "`n""#),
            (NODE_ALIVE_SCRIPT, r#"-Filter "Name='node.exe'""#),
        ] {
            let encoded = crate::notifications::encode_powershell_command(script);
            let raw = B64.decode(encoded).unwrap();
            assert_eq!(raw.len() % 2, 0);
            let units: Vec<u16> = raw
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            let decoded = String::from_utf16(&units).unwrap();
            assert!(decoded.contains(expected), "missing {expected} in {decoded}");
        }
    }

    #[test]
    fn pid_verification_matches_only_bundled_node_and_rejects_unrelated_process() {
        let base = std::env::temp_dir().join(format!("khlink-pid-check-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let expected_node = base.join("node.exe");
        fs::write(&expected_node, b"").unwrap();
        assert!(image_path_matches_bundled_node(&expected_node, &base));
        assert!(image_path_matches_bundled_node(
            Path::new(&format!(r"\\?\{}", expected_node.display())),
            &base,
        ));
        assert!(!image_path_matches_bundled_node(Path::new(r"C:\Windows\System32\notepad.exe"), &base));
        assert!(!pid_matches_bundled_node(std::process::id(), &base));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn update_guard_blocks_ensure_and_restart_under_engine_lock() {
        let _serial = UPDATE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _guard = begin_update();
        assert!(ensure_engine_running().is_err());
        assert!(restart_engine().is_err());
    }
}
