//! Local Desktop Workbench bridge: proxies authenticated `/workbench/*`
//! requests to the local `fengzhu-connect` control server on 127.0.0.1,
//! long-polls live events into the WebView via `workbench-event`, and offers
//! safe local folder/terminal open and focus-return helpers.

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn hidden_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

static EVENT_LOOP_STARTED: OnceLock<AtomicBool> = OnceLock::new();

fn validate_route(route: &str) -> Result<&str, String> {
    if !route.starts_with("/workbench") || route.contains("://") || route.contains("..") {
        return Err("不允许的工作台接口路径".into());
    }
    Ok(route)
}

fn validate_method(method: &str) -> Result<reqwest::Method, String> {
    let upper = method.trim().to_ascii_uppercase();
    match upper.as_str() {
        "GET" | "POST" | "PATCH" | "DELETE" => {
            reqwest::Method::from_bytes(upper.as_bytes()).map_err(|e| e.to_string())
        }
        _ => Err(format!("不支持的请求方法：{method}")),
    }
}

fn send_local(method: &str, route: &str, body: Option<Value>, timeout_secs: u64) -> Result<Value, String> {
    let safe_route = validate_route(route)?;
    let http_method = validate_method(method)?;
    let (port, token) = crate::direct_control_credentials()?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client
        .request(http_method, format!("http://127.0.0.1:{port}{safe_route}"))
        .bearer_auth(token);
    if let Some(payload) = body {
        req = req.json(&payload);
    }
    let resp = req
        .send()
        .map_err(|e| if e.is_timeout() {
            "本机连接器响应超时".to_string()
        } else {
            "暂时无法连接本机连接器".to_string()
        })?;
    let ok = resp.status().is_success();
    let val: Value = resp.json().map_err(|e| if e.is_timeout() || e.is_body() {
        "本机连接器响应超时".to_string()
    } else {
        format!("解析工作台响应失败：{}", e.without_url())
    })?;
    if !ok {
        return Err(val
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("工作台请求失败")
            .to_string());
    }
    Ok(val)
}

#[tauri::command]
pub async fn workbench_request(
    method: String,
    route: String,
    body: Option<Value>,
) -> Result<Value, String> {
    let timeout_secs = if method.eq_ignore_ascii_case("GET") { 25 } else { 90 };
    tauri::async_runtime::spawn_blocking(move || send_local(&method, &route, body, timeout_secs))
        .await
        .map_err(|e| e.to_string())?
}

fn should_emit_visible_reconnect(was_hidden: &mut bool, visible: bool) -> bool {
    if !visible {
        *was_hidden = true;
        false
    } else if *was_hidden {
        *was_hidden = false;
        true
    } else {
        false
    }
}

#[tauri::command]
pub fn workbench_start_events(app: AppHandle) -> Result<(), String> {
    let flag = EVENT_LOOP_STARTED.get_or_init(|| AtomicBool::new(false));
    if flag.swap(true, Ordering::SeqCst) {
        let _ = app.emit("workbench-event", serde_json::json!({ "type": "reconnected" }));
        return Ok(());
    }
    thread::spawn(move || {
        let mut since: u64 = 0;
        let mut interrupted = false;
        let mut was_hidden = false;
        loop {
            let visible = app
                .get_webview_window("main")
                .and_then(|w| w.is_visible().ok())
                .unwrap_or(false);
            if should_emit_visible_reconnect(&mut was_hidden, visible) {
                let _ = app.emit(
                    "workbench-event",
                    serde_json::json!({ "type": "reconnected", "seq": since }),
                );
            }
            if !visible {
                thread::sleep(Duration::from_millis(900));
                continue;
            }
            let route = format!("/workbench/events?since={since}&timeout=18000");
            match send_local("GET", &route, None, 25) {
                Ok(val) => {
                    if let Some(next_seq) = val.get("seq").and_then(Value::as_u64) {
                        let first = val["events"].get(0).and_then(|event| event["seq"].as_u64());
                        let missing = first.is_some_and(|seq| seq.saturating_sub(since) > 1);
                        let reset = interrupted || val["reset"] == true || next_seq < since || missing;
                        since = next_seq;
                        interrupted = false;
                        if reset {
                            let _ = app.emit("workbench-event", serde_json::json!({ "type": "reconnected", "seq": since }));
                            continue;
                        }
                    }
                    if let Some(events) = val.get("events").and_then(Value::as_array) {
                        for evt in events {
                            let _ = app.emit("workbench-event", evt);
                        }
                    }
                }
                Err(_) => {
                    interrupted = true;
                    thread::sleep(Duration::from_millis(1600));
                }
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn workbench_open_path(app: AppHandle, path: String, kind: Option<String>, cwd: Option<String>) -> Result<(), String> {
    // Pass the handle as an integer, so the file chooser can run on a blocking STA thread.
    #[cfg(windows)]
    let owner = app.get_webview_window("main").and_then(|window| window.hwnd().ok()).map(|handle| handle.0 as isize);
    #[cfg(not(windows))]
    let owner = { let _ = app; None };
    tauri::async_runtime::spawn_blocking(move || open_path_inner(&path, kind.as_deref(), cwd.as_deref(), owner))
        .await.map_err(|e| e.to_string())?
}

fn validate_local_explorer_path(display: &str) -> Result<(), String> {
    if display.contains('"') || display.contains('\0') || is_unc_path_str(display) {
        return Err("路径包含不支持的字符或网络路径".into());
    }
    Ok(())
}

fn resolve_explorer_target(cwd: Option<&str>, path: &str) -> Result<(String, bool), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("路径为空".into());
    }
    if trimmed.contains('"') || trimmed.contains('\0') {
        return Err("路径包含不支持的字符".into());
    }
    if is_unc_path_str(trimmed) || cwd.is_some_and(is_unc_path_str) {
        return Err("不允许访问网络共享路径".into());
    }
    let (resolved, _) = resolve_file_target(cwd.unwrap_or_default(), trimmed)?;
    let display = strip_win_verbatim(&resolved);
    validate_local_explorer_path(&display)?;
    let is_dir = resolved.is_dir();
    Ok((display, is_dir))
}

fn open_path_inner(path: &str, kind: Option<&str>, cwd: Option<&str>, owner: Option<isize>) -> Result<(), String> {
    let mode = kind.unwrap_or("folder");
    let (display, is_dir) = resolve_explorer_target(cwd, path)?;
    if matches!(mode, "default-app" | "open-with" | "reveal") {
        #[cfg(windows)]
        return open_windows_file_action(&display, mode, owner);
        #[cfg(not(windows))]
        {
            let _ = owner;
            let resolved = Path::new(&display);
            let (target, action) = if mode == "default-app" {
                (resolved, "用默认应用打开")
            } else {
                (resolved.parent().unwrap_or(resolved), "打开所在文件夹")
            };
            return open::that_detached(target).map_err(|e| format!("无法{action}：{e}"));
        }
    }
    let p = Path::new(&display);
    if mode == "terminal" {
        let dir = if is_dir { p } else { p.parent().unwrap_or(p) };
        #[cfg(windows)]
        {
            if Command::new("wt.exe").args(["-d"]).arg(dir).spawn().is_ok() {
                return Ok(());
            }
        }
        Command::new("powershell.exe")
            .args(["-NoExit", "-Command", "Set-Location -LiteralPath $env:KHLINK_OPEN_DIR"])
            .env("KHLINK_OPEN_DIR", dir)
            .spawn()
            .map_err(|e| format!("无法打开终端：{e}"))?;
        return Ok(());
    }
    #[cfg(windows)]
    {
        if is_dir {
            let windows_dir = std::env::var_os("SystemRoot").ok_or("找不到 Windows 资源管理器")?;
            Command::new(Path::new(&windows_dir).join("explorer.exe"))
                .arg(&display)
                .spawn()
                .map_err(|e| format!("无法打开文件夹：{e}"))?;
            return Ok(());
        }
        return open_windows_file_action(&display, "reveal", owner);
    }
    #[cfg(not(windows))]
    {
        let _ = owner;
        open::that(p).map_err(|e| format!("无法打开路径：{e}"))?;
        Ok(())
    }
}

#[cfg(windows)]
fn open_windows_file_action(path: &str, mode: &str, owner: Option<isize>) -> Result<(), String> {
    validate_local_explorer_path(path)?;
    use windows::{
        Win32::{
            Foundation::HWND,
            System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize},
            UI::{
                Shell::{OAIF_EXEC, OPENASINFO, SHOpenWithDialog, ShellExecuteW},
                WindowsAndMessaging::SW_SHOWNORMAL,
            },
        },
        core::{HRESULT, PCWSTR, w},
    };
    if mode == "reveal" {
        let windows_dir = std::env::var_os("SystemRoot").ok_or("找不到 Windows 资源管理器")?;
        // Explorer separates /select from its path at the first comma and
        // expects quotes around the path itself. No command interpreter runs.
        return Command::new(Path::new(&windows_dir).join("explorer.exe"))
            .raw_arg(format!("/select,\"{path}\""))
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("无法在文件夹中定位：{e}"));
    }
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let file = PCWSTR(wide.as_ptr());
    let hwnd = owner.map(|handle| HWND(handle as *mut std::ffi::c_void));
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.ok()
        .map_err(|e| format!("无法连接 Windows 资源管理器：{e}"))?;
    let result = if mode == "open-with" {
        let info = OPENASINFO { pcszFile: file, pcszClass: PCWSTR::null(), oaifInFlags: OAIF_EXEC };
        match unsafe { SHOpenWithDialog(hwnd, &info) } {
            Ok(()) => Ok(()),
            Err(e) if e.code() == HRESULT(0x800704c7_u32 as i32) => Ok(()),
            Err(e) => Err(format!("无法打开应用选择窗口：{e}")),
        }
    } else {
        let status = unsafe { ShellExecuteW(hwnd, w!("open"), file, PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) }.0 as isize;
        match status {
            33.. => Ok(()),
            31 => Err("此文件类型没有设置默认应用，可选择其他应用打开".into()),
            _ => Err(format!("Windows 无法用默认应用打开此文件（错误 {status}）")),
        }
    };
    unsafe { CoUninitialize() };
    result
}

#[tauri::command]
pub fn workbench_focus_self(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(())
}

#[tauri::command]
pub fn workbench_window_action(app: AppHandle, action: String) -> Result<Value, String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口未就绪".to_string())?;
    match action.as_str() {
        "minimize" => {
            win.minimize().map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "toggle_maximize" => {
            let max = win.is_maximized().unwrap_or(false);
            if max {
                win.unmaximize().map_err(|e| e.to_string())?;
            } else {
                win.maximize().map_err(|e| e.to_string())?;
            }
            Ok(json!({ "ok": true, "maximized": !max }))
        }
        "is_maximized" => Ok(json!({ "maximized": win.is_maximized().unwrap_or(false) })),
        "close" => {
            crate::hide_main_window_to_tray(&win)?;
            Ok(json!({ "ok": true, "hidden": true }))
        }
        "start_dragging" => {
            win.start_dragging().map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        _ => Err(format!("不支持的窗口操作：{action}")),
    }
}

#[tauri::command]
pub fn workbench_open_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err("仅支持打开 http:// 或 https:// 网址".into());
    }
    open::that(trimmed).map_err(|e| format!("无法在浏览器打开：{e}"))
}

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    "__pycache__",
    ".venv",
    "venv",
    ".idea",
    ".vs",
    "out",
    ".turbo",
    ".cache",
];

fn list_files_inner(cwd: &str, query: Option<&str>) -> Result<Value, String> {
    let root = Path::new(cwd.trim());
    if cwd.trim().is_empty() || !root.exists() || !root.is_dir() {
        return Err("当前会话没有有效的本地项目目录".into());
    }
    let needle = query.unwrap_or("").trim().to_ascii_lowercase();
    let max_entries: usize = 450;
    let max_depth: usize = 5;
    let mut entries: Vec<Value> = Vec::new();
    let mut truncated = false;

    fn walk(
        base: &Path,
        dir: &Path,
        depth: usize,
        max_depth: usize,
        max_entries: usize,
        needle: &str,
        out: &mut Vec<Value>,
        truncated: &mut bool,
    ) {
        if depth > max_depth || *truncated {
            return;
        }
        let Ok(rd) = fs::read_dir(dir) else {
            return;
        };
        let mut items: Vec<(bool, String, PathBuf, u64)> = Vec::new();
        for entry in rd.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            #[cfg(windows)]
            let is_link = {
                use std::os::windows::fs::FileTypeExt;
                ft.is_symlink() || ft.is_symlink_dir() || ft.is_symlink_file()
            };
            #[cfg(not(windows))]
            let is_link = ft.is_symlink();
            if is_link {
                continue;
            }
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let is_dir = meta.is_dir();
            if is_dir && IGNORED_DIRS.iter().any(|skip| skip.eq_ignore_ascii_case(&name)) {
                continue;
            }
            items.push((is_dir, name, path, if is_dir { 0 } else { meta.len() }));
        }
        items.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| a.1.to_ascii_lowercase().cmp(&b.1.to_ascii_lowercase()))
        });
        for (is_dir, name, path, size) in items {
            if out.len() >= max_entries {
                *truncated = true;
                return;
            }
            let rel = path
                .strip_prefix(base)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            let matches = needle.is_empty() || rel.to_ascii_lowercase().contains(needle);
            if matches && (!is_dir || needle.is_empty()) {
                out.push(json!({
                    "path": rel,
                    "name": name,
                    "isDir": is_dir,
                    "size": size,
                    "depth": depth,
                }));
            }
            if is_dir && depth < max_depth {
                walk(base, &path, depth + 1, max_depth, max_entries, needle, out, truncated);
            }
        }
    }

    walk(root, root, 0, max_depth, max_entries, &needle, &mut entries, &mut truncated);
    Ok(json!({
        "cwd": root.to_string_lossy(),
        "entries": entries,
        "truncated": truncated,
    }))
}

#[tauri::command]
pub async fn workbench_list_files(cwd: String, query: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_files_inner(&cwd, query.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) fn is_unc_path_str(raw: &str) -> bool {
    let normalized = raw.trim().replace('\\', "/");
    if normalized.starts_with("//") {
        return !normalized.strip_prefix("//?/").is_some_and(|s| {
            s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
                && s.as_bytes().get(1) == Some(&b':')
        });
    }
    false
}

pub(crate) fn on_local_disk(path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    !is_unc_path_str(&path.to_string_lossy())
}

pub(crate) fn is_sensitive_file(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let full = path.to_string_lossy().to_ascii_lowercase().replace('\\', "/");
    if matches!(
        name.as_str(),
        ".env"
            | ".credentials.json"
            | ".npmrc"
            | ".netrc"
            | "_netrc"
            | ".pypirc"
            | "id_rsa"
            | "id_ed25519"
            | "id_ecdsa"
            | "id_dsa"
            | "auth.json"
            | "credentials.json"
            | "send-receipts.dat"
            | "session.json"
    ) || name.starts_with(".env.")
        || name.ends_with(".pem")
        || name.ends_with(".key")
        || name.ends_with(".p12")
        || name.ends_with(".pfx")
    {
        return true;
    }
    if path.components().any(|part| {
        matches!(
            part.as_os_str()
                .to_str()
                .unwrap_or_default()
                .to_ascii_lowercase()
                .as_str(),
            ".ssh" | ".aws" | ".secrets" | ".codex" | ".claude"
        )
    }) {
        return true;
    }
    if full.contains("/fengzhuagentbridge/config.json") || full.contains("/khlink/session.json") {
        return true;
    }
    false
}

pub(crate) fn image_mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        "ico" => Some("image/x-icon"),
        "avif" => Some("image/avif"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

pub(crate) fn media_preview_type(ext: &str) -> Option<(&'static str, &'static str)> {
    Some(match ext {
        "mp4" | "m4v" => ("video", "video/mp4"),
        "webm" => ("video", "video/webm"),
        "mov" => ("video", "video/quicktime"),
        "ogv" => ("video", "video/ogg"),
        "mp3" => ("audio", "audio/mpeg"),
        "m4a" => ("audio", "audio/mp4"),
        "wav" => ("audio", "audio/wav"),
        "ogg" | "oga" | "opus" => ("audio", "audio/ogg"),
        "flac" => ("audio", "audio/flac"),
        "pdf" => ("pdf", "application/pdf"),
        _ => ("image", image_mime_for_ext(ext)?),
    })
}

fn strip_win_verbatim(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

fn resolve_file_target(cwd: &str, raw: &str) -> Result<(PathBuf, Option<PathBuf>), String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("文件路径为空".into());
    }
    if is_unc_path_str(raw) {
        return Err("不允许访问网络共享路径".into());
    }
    let cwd_trimmed = cwd.trim();
    if !cwd_trimmed.is_empty() && is_unc_path_str(cwd_trimmed) {
        return Err("不允许访问网络共享路径".into());
    }
    let requested = Path::new(raw);
    let root = (!cwd_trimmed.is_empty())
        .then(|| {
            let root_path = Path::new(cwd_trimmed);
            if !on_local_disk(root_path) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "non-local root",
                ));
            }
            fs::canonicalize(root_path).and_then(|canon| {
                if on_local_disk(&canon) {
                    Ok(canon)
                } else {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "non-local root",
                    ))
                }
            })
        })
        .transpose();
    if requested.is_absolute() {
        if !on_local_disk(requested) {
            return Err("不允许访问网络共享路径".into());
        }
        let target = fs::canonicalize(requested).map_err(|_| format!("文件不存在：{raw}"))?;
        if !on_local_disk(&target) {
            return Err("不允许访问网络共享路径".into());
        }
        return Ok((target, root.ok().flatten()));
    }
    let root = root.map_err(|_| "项目目录不存在")?.ok_or("当前会话没有关联的项目目录")?;
    let target = fs::canonicalize(root.join(raw)).map_err(|_| format!("文件不存在：{raw}"))?;
    if !on_local_disk(&target) {
        return Err("不允许访问网络共享路径".into());
    }
    if !target.starts_with(&root) {
        return Err("禁止读取项目目录以外的文件".into());
    }
    Ok((target, Some(root)))
}

fn workbench_file_info_inner(cwd: &str, path: &str) -> Result<Value, String> {
    let (target, root) = resolve_file_target(cwd, path)?;
    let metadata = fs::metadata(&target).map_err(|_| "文件已移动或无法读取")?;
    let relative_path = root.as_ref().and_then(|dir| target.strip_prefix(dir).ok()).filter(|path| !path.as_os_str().is_empty())
        .map(|path| path.to_string_lossy().replace('\\', "/"));
    Ok(json!({
        "fullPath": strip_win_verbatim(&target),
        "relativePath": relative_path,
        "isDir": metadata.is_dir(),
    }))
}

#[tauri::command]
pub async fn workbench_file_info(cwd: String, path: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || workbench_file_info_inner(&cwd, &path))
        .await.map_err(|e| e.to_string())?
}

fn read_file_inner(cwd: &str, rel_path: &str, markdown_image: bool) -> Result<Value, String> {
    let raw = rel_path.trim();
    if raw.is_empty() {
        return Err("文件路径为空".into());
    }
    let req_path = Path::new(raw);
    if markdown_image && (raw.starts_with(['/', '\\']) || raw.contains(':')
        || cwd.trim().replace('\\', "/").starts_with("//") || !Path::new(cwd).is_absolute()) {
        return Err("配图须位于本地文档的项目内".into());
    }
    let (target, root) = resolve_file_target(cwd, raw)?;
    let display_path = if req_path.is_absolute() {
        root.as_ref().and_then(|dir| target.strip_prefix(dir).ok())
            .map(|path| path.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|| strip_win_verbatim(&target).replace('\\', "/"))
    } else {
        raw.replace('\\', "/")
    };
    if is_sensitive_file(&target) {
        return Err("为保护本地凭据安全，不允许在预览窗直接读取敏感凭据文件".into());
    }
    let meta = fs::metadata(&target).map_err(|e| e.to_string())?;
    if markdown_image {
        let ext = target.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
        if !meta.is_file() || !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp" | "ico")
            || meta.len() > 8 * 1024 * 1024 {
            return Err("配图预览支持 8 MB 以内的本地位图".into());
        }
    }
    if meta.is_dir() {
        return Ok(json!({ "isDir": true, "path": display_path.trim_end_matches('/'), "fullPath": strip_win_verbatim(&target) }));
    }
    if !meta.is_file() {
        return Err("目标不是文件".into());
    }
    let ext = target
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let full_path = strip_win_verbatim(&target);

    if let Some(mime) = image_mime_for_ext(&ext) {
        if meta.len() <= 8 * 1024 * 1024 {
            let bytes = fs::read(&target).map_err(|e| e.to_string())?;
            return Ok(json!({
                "path": display_path,
                "fullPath": full_path,
                "ext": ext,
                "size": meta.len(),
                "truncated": false,
                "binary": false,
                "isImage": true,
                "imageDataUrl": format!("data:{mime};base64,{}", B64.encode(&bytes)),
                "content": "",
                "lineCount": 0,
            }));
        }
    }

    if let Some((kind, _)) = media_preview_type(&ext) {
        return Ok(json!({
            "path": display_path,
            "fullPath": full_path,
            "ext": ext,
            "size": meta.len(),
            "previewKind": kind,
        }));
    }

    let max_bytes: usize = 256 * 1024;
    let mut file = fs::File::open(&target).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; max_bytes.min(meta.len() as usize) + 1];
    let n = file.read(&mut buf).map_err(|e| e.to_string())?;
    buf.truncate(n);
    let truncated = (meta.len() as usize) > max_bytes || n > max_bytes;
    if buf.len() > max_bytes {
        buf.truncate(max_bytes);
    }
    let binary = buf.iter().take(4096).any(|&b| b == 0);
    let content = if binary {
        String::new()
    } else {
        String::from_utf8_lossy(&buf).to_string()
    };
    let line_count = if content.is_empty() { 0 } else { content.lines().count() };
    Ok(json!({
        "path": display_path,
        "fullPath": full_path,
        "ext": ext,
        "size": meta.len(),
        "truncated": truncated,
        "binary": binary,
        "isImage": false,
        "content": content,
        "lineCount": line_count,
    }))
}

#[tauri::command]
pub async fn workbench_read_file(cwd: String, rel_path: String, markdown_image: Option<bool>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || read_file_inner(&cwd, &rel_path, markdown_image.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())?
}

const GIT_DEFAULT_MAX_BYTES: usize = 2 * 1024 * 1024;
const GIT_DEFAULT_TIMEOUT: Duration = Duration::from_secs(15);

fn trim_incomplete_utf8_tail(buf: &mut Vec<u8>) {
    let len = buf.len();
    if len == 0 {
        return;
    }
    let mut pos = len - 1;
    let min_pos = len.saturating_sub(4);
    while pos > min_pos && (buf[pos] & 0xC0) == 0x80 {
        pos -= 1;
    }
    if let Err(err) = std::str::from_utf8(&buf[pos..]) {
        if err.error_len().is_none() {
            buf.truncate(pos);
        }
    }
}

fn run_git_capture_bounded(
    cwd: &Path,
    args: &[&str],
    max_bytes: usize,
    timeout: Duration,
) -> Result<(bool, String, bool), String> {
    let mut child = hidden_command("git")
        .arg("-C")
        .arg(cwd)
        .args(["-c", "core.quotePath=false"])
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("无法执行 git：{e}"))?;
    let stdout_pipe = child.stdout.take();
    let limit = max_bytes as u64;
    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(r) = stdout_pipe {
            let _ = r.take(limit.saturating_add(1)).read_to_end(&mut buf);
        }
        buf
    });
    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    kill_process_tree(child.id());
                    let _ = child.kill();
                    let _ = child.wait();
                    break false;
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(_) => {
                kill_process_tree(child.id());
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let mut buf = reader.join().unwrap_or_default();
    if timed_out {
        return Err("git 执行超时".into());
    }
    let truncated = buf.len() > max_bytes;
    if truncated {
        buf.truncate(max_bytes);
        trim_incomplete_utf8_tail(&mut buf);
    }
    Ok((
        success || truncated,
        String::from_utf8_lossy(&buf).into_owned(),
        truncated,
    ))
}

fn run_git_capture(cwd: &Path, args: &[&str]) -> Result<(bool, String), String> {
    let (ok, text, _) = run_git_capture_bounded(cwd, args, GIT_DEFAULT_MAX_BYTES, GIT_DEFAULT_TIMEOUT)?;
    Ok((ok, text))
}

fn parse_numstat(text: &str, stats: &mut HashMap<String, (u64, u64)>) {
    let mut records = text.split_terminator('\0');
    while let Some(record) = records.next() {
        let mut parts = record.splitn(3, '\t');
        let (Some(a), Some(r), Some(p)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        // With -z, renames have two separate paths after an empty third field.
        let p = if p.is_empty() {
            let (Some(_old), Some(new)) = (records.next(), records.next()) else { break };
            new
        } else { p };
        let add = a.parse::<u64>().unwrap_or(0);
        let rem = r.parse::<u64>().unwrap_or(0);
        let entry = stats.entry(p.replace('\\', "/")).or_insert((0, 0));
        entry.0 += add;
        entry.1 += rem;
    }
}

fn build_untracked_diff(root: &Path, rel: &str) -> Option<(u64, String)> {
    let full = root.join(rel);
    if is_sensitive_file(&full) {
        return None;
    }
    let meta = fs::symlink_metadata(&full).ok()?;
    if !meta.is_file() || meta.len() > 64 * 1024 {
        return None;
    }
    let bytes = fs::read(&full).ok()?;
    if bytes.iter().take(4096).any(|&b| b == 0) {
        return None;
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    let count = lines.len() as u64;
    let mut out = format!(
        "diff --git a/{rel} b/{rel}\nnew file (untracked)\n--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1,{count} @@\n"
    );
    for l in lines {
        out.push('+');
        out.push_str(l);
        out.push('\n');
    }
    Some((count, out))
}

fn truncate_diff(diff: &mut String, limit: usize, suffix: &str) {
    if diff.len() <= limit { return; }
    let mut end = limit;
    while !diff.is_char_boundary(end) { end -= 1; }
    diff.truncate(end);
    diff.push_str(suffix);
}

fn git_diff_inner(cwd: &str, summary_only: bool) -> Result<Value, String> {
    let root = Path::new(cwd.trim());
    if cwd.trim().is_empty() || !root.exists() || !root.is_dir() {
        return Err("当前会话没有有效的本地项目目录".into());
    }
    let (_, inside) = run_git_capture(root, &["rev-parse", "--is-inside-work-tree"])?;
    if inside.trim() != "true" {
        return Ok(json!({ "isRepo": false, "cwd": root.to_string_lossy(), "files": [], "diff": "", "stagedDiff": "", "totalAdded": 0, "totalRemoved": 0 }));
    }
    // symbolic-ref also works before the first commit. Detached HEAD has no branch.
    let (on_branch, branch_raw) = run_git_capture(root, &["symbolic-ref", "--short", "-q", "HEAD"])?;
    let branch = if on_branch { branch_raw.trim() } else { "HEAD" };
    let (_, status_raw) = run_git_capture(root, &["status", "--porcelain=v1", "-z", "-uall"])?;
    let (_, num_unstaged) = run_git_capture(root, &["diff", "--numstat", "-z"])?;
    let (_, num_staged) = run_git_capture(root, &["diff", "--cached", "--numstat", "-z"])?;
    let mut stats: HashMap<String, (u64, u64)> = HashMap::new();
    parse_numstat(&num_unstaged, &mut stats);
    parse_numstat(&num_staged, &mut stats);

    let max_diff = 350 * 1024;
    let (mut diff, diff_truncated, mut staged_diff, staged_truncated) = if summary_only {
        (String::new(), false, String::new(), false)
    } else {
        let (_, diff_text, d_trunc) =
            run_git_capture_bounded(root, &["diff", "--no-color"], max_diff, GIT_DEFAULT_TIMEOUT)?;
        let (_, staged_text, s_trunc) = run_git_capture_bounded(
            root,
            &["diff", "--cached", "--no-color"],
            max_diff,
            GIT_DEFAULT_TIMEOUT,
        )?;
        (diff_text, d_trunc, staged_text, s_trunc)
    };

    let mut files: Vec<Value> = Vec::new();
    let mut total_added: u64 = 0;
    let mut total_removed: u64 = 0;
    let mut untracked_budget: usize = 120 * 1024;

    let mut records = status_raw.split_terminator('\0');
    while let Some(line) = records.next() {
        if line.len() < 4 {
            continue;
        }
        let x = line.as_bytes()[0] as char;
        let y = line.as_bytes()[1] as char;
        let path_norm = line[3..].replace('\\', "/");
        if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
            records.next(); // porcelain -z puts the original path in the next field.
        }
        let code = if x == '?' && y == '?' {
            "?"
        } else if y != ' ' {
            match y {
                'M' => "M",
                'D' => "D",
                'A' => "A",
                _ => "M",
            }
        } else {
            match x {
                'A' => "A",
                'D' => "D",
                'R' => "R",
                _ => "M",
            }
        };
        let (mut added, removed) = stats.get(&path_norm).copied().unwrap_or((0, 0));
        if !summary_only && code == "?" && untracked_budget > 0 {
            if let Some((cnt, syn)) = build_untracked_diff(root, &path_norm) {
                added = cnt;
                if syn.len() <= untracked_budget {
                    untracked_budget -= syn.len();
                    if !diff.is_empty() && !diff.ends_with('\n') {
                        diff.push('\n');
                    }
                    diff.push_str(&syn);
                }
            }
        }
        total_added += added;
        total_removed += removed;
        files.push(json!({
            "path": path_norm,
            "status": code,
            "staged": x != ' ' && x != '?',
            "unstaged": y != ' ',
            "added": added,
            "removed": removed,
        }));
    }

    if !summary_only {
        if diff_truncated {
            diff.push_str("\n... (diff 已截断，可在终端运行 git diff 查看全文)\n");
        } else {
            truncate_diff(&mut diff, max_diff, "\n... (diff 已截断，可在终端运行 git diff 查看全文)\n");
        }
        if staged_truncated {
            staged_diff.push_str("\n... (staged diff 已截断)\n");
        } else {
            truncate_diff(&mut staged_diff, max_diff, "\n... (staged diff 已截断)\n");
        }
    }
    Ok(json!({
        "isRepo": true,
        "cwd": root.to_string_lossy(),
        "branch": branch,
        "files": files,
        "totalAdded": total_added,
        "totalRemoved": total_removed,
        "diff": diff,
        "stagedDiff": staged_diff,
    }))
}

#[tauri::command]
pub async fn workbench_git_diff(cwd: String, summary_only: Option<bool>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || git_diff_inner(&cwd, summary_only.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) fn kill_process_tree(pid: u32) {
    #[cfg(windows)]
    {
        let _ = hidden_command("taskkill.exe")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

fn run_shell_inner(cwd: &str, command: &str) -> Result<Value, String> {
    run_shell_with_timeout(cwd, command, Duration::from_secs(25))
}

fn run_shell_with_timeout(cwd: &str, command: &str, timeout: Duration) -> Result<Value, String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("命令为空".into());
    }
    let dir = if !cwd.trim().is_empty() && Path::new(cwd.trim()).is_dir() {
        PathBuf::from(cwd.trim())
    } else {
        dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
    };
    let marker = "__KHLINK_CWD_9F42__:";
    let script = format!(
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding; $ec = 0; $source = $env:KHLINK_WORKBENCH_COMMAND; Remove-Item Env:KHLINK_WORKBENCH_COMMAND; try {{ Invoke-Expression $source; $ok = $?; if ($LASTEXITCODE -is [int] -and $LASTEXITCODE -ne 0) {{ $ec = $LASTEXITCODE }} elseif (-not $ok) {{ $ec = 1 }} }} catch {{ [Console]::Error.WriteLine($_.Exception.Message); $ec = 1 }}; Write-Output ('{marker}' + (Get-Location).Path); exit $ec"
    );
    let started = Instant::now();
    let mut child = hidden_command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .env("KHLINK_WORKBENCH_COMMAND", trimmed)
        .current_dir(&dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法启动 PowerShell：{e}"))?;

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    let out_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut r) = stdout_pipe {
            let _ = r.take(256 * 1024).read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).to_string()
    });
    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut r) = stderr_pipe {
            let _ = r.take(128 * 1024).read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).to_string()
    });

    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(0),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    kill_process_tree(child.id());
                    let _ = child.kill();
                    let _ = child.wait();
                    break -1;
                }
                thread::sleep(Duration::from_millis(40));
            }
            Err(_) => break -1,
        }
    };
    let raw_stdout = out_handle.join().unwrap_or_default();
    let stderr = err_handle.join().unwrap_or_default();
    let mut next_cwd = dir.to_string_lossy().to_string();
    let mut clean_lines: Vec<&str> = Vec::new();
    for line in raw_stdout.lines() {
        if let Some(rest) = line.strip_prefix(marker) {
            let candidate = rest.trim();
            if !candidate.is_empty() && Path::new(candidate).is_dir() {
                next_cwd = candidate.to_string();
            }
        } else {
            clean_lines.push(line);
        }
    }
    let stdout = clean_lines.join("\n");
    Ok(json!({
        "cwd": next_cwd,
        "stdout": stdout,
        "stderr": stderr,
        "exitCode": exit_code,
        "timedOut": timed_out,
        "durationMs": started.elapsed().as_millis() as u64,
    }))
}

#[tauri::command]
pub async fn workbench_run_shell(cwd: String, command: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_shell_inner(&cwd, &command))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "uses the running local connector and a live model"]
    fn desktop_image_delivery_live() {
        let backend = std::env::var("KHLINK_QA_BACKEND").expect("select a test backend");
        let image = std::env::var("KHLINK_QA_PICTURE").expect("test image fixture");
        let cwd = std::env::var("KHLINK_QA_WORKSPACE").expect("isolated test workspace");
        let existing = std::env::var("KHLINK_QA_EXISTING").ok();
        let id = existing.unwrap_or_else(|| {
            let file = send_local("POST", "/workbench/attachments", Some(json!({
                "name": "示意图.png", "dataUrl": format!("data:image/png;base64,{image}")
            })), 30).unwrap();
            let mode = std::env::var("KHLINK_QA_DRIVER").unwrap_or_else(|_| "background".into());
            let reply = send_local("POST", "/workbench/command", Some(json!({
                "action":"thread.newWithTurn", "args": {
                    "backend":backend, "driverMode":mode, "cwd":cwd,
                    "title":"桌面图片验收", "text":"只看这张图，告诉我每种颜色分别有几个什么形状。", "attachments":[file]
                }
            })), 90).unwrap();
            let id = reply["result"]["threadId"].as_str().or_else(|| reply["result"]["thread"]["id"].as_str()).expect("test thread id");
            id.to_owned()
        });
        println!("test thread {id}");
        let deadline = std::time::Instant::now() + Duration::from_secs(110);
        for attempt in 0..45 {
            if std::time::Instant::now() >= deadline { break; }
            let Ok(response) = send_local("GET", &format!("/workbench/threads/{id}/items?limit=20"), None, 20) else {
                thread::sleep(Duration::from_secs(2));
                continue;
            };
            let items = response["items"].as_array().unwrap();
            if attempt == 4 || attempt == 44 {
                for item in items {
                    println!("fixture item {} · inline={} · refs={}", item["type"], item["images"].as_array().map_or(0, Vec::len), item["imageRefs"].as_array().map_or(0, Vec::len));
                    if item["type"] == "turnError" {
                        panic!("test provider returned a turn error: {}", item["text"]);
                    }
                }
            }
            let visible_image = items.iter().any(|i| i["type"] == "userMessage" &&
                ["images", "imageRefs"].iter().any(|k| i[*k].as_array().is_some_and(|v| !v.is_empty())));
            for item in items.iter().filter(|i| i["type"] == "agentMessage") {
                let text = item["text"].as_str().unwrap_or("");
                if text.contains("红") && text.contains("三角") && text.contains("蓝") && text.contains("圆") {
                    println!("model recognized shapes; user history image: {visible_image}");
                    if visible_image { return; }
                }
            }
            thread::sleep(Duration::from_secs(2));
        }
        panic!("test conversation did not produce both the visual answer and its history image");
    }

    #[test]
    fn diff_handles_an_unborn_branch_and_multibyte_paths() {
        let tmp = std::env::temp_dir().join(format!("khlink-new-git-{}", std::process::id()));
        fs::create_dir_all(&tmp).unwrap();
        assert!(run_git_capture(&tmp, &["init", "-q"]).unwrap().0);
        fs::write(tmp.join("说明 文档.md"), "预览\n").unwrap();
        assert!(run_git_capture(&tmp, &["add", "--", "说明 文档.md"]).unwrap().0);
        let view = git_diff_inner(tmp.to_str().unwrap(), false).unwrap();
        assert_eq!(view["isRepo"], true);
        assert_eq!(view["files"][0]["path"], "说明 文档.md");
        assert_eq!(view["totalAdded"], 1);
        assert!(!view["stagedDiff"].as_str().unwrap().is_empty());
        let summary = git_diff_inner(tmp.to_str().unwrap(), true).unwrap();
        assert_eq!(summary["isRepo"], true);
        assert_eq!(summary["files"][0]["path"], "说明 文档.md");
        assert_eq!(summary["diff"], "");
        assert_eq!(summary["stagedDiff"], "");
        fs::remove_dir_all(tmp).unwrap();
        let mut text = "甲乙丙".to_string();
        truncate_diff(&mut text, 5, "…");
        assert_eq!(text, "甲…");
    }

    #[cfg(windows)]
    #[test]
    fn workbench_terminal_runs_the_command_and_preserves_its_output_and_directory() {
        let tmp = std::env::temp_dir();
        let result = run_shell_inner(tmp.to_str().unwrap(), "Write-Output ('测试 ' + '完成')").unwrap();
        assert_eq!(result["exitCode"], 0);
        assert_eq!(result["stdout"].as_str().unwrap().trim(), "测试 完成");
        assert!(Path::new(result["cwd"].as_str().unwrap()).is_dir());
    }

    #[cfg(windows)]
    #[test]
    fn workbench_terminal_timeout_kills_grandchild_process_tree_without_deadlock() {
        let tmp = std::env::temp_dir();
        let started = Instant::now();
        let result = run_shell_with_timeout(
            tmp.to_str().unwrap(),
            "cmd.exe /c ping -n 20 127.0.0.1",
            Duration::from_millis(1200),
        )
        .unwrap();
        assert_eq!(result["timedOut"], true);
        assert_eq!(result["exitCode"], -1);
        assert!(
            started.elapsed() < Duration::from_secs(8),
            "grandchild process tree held stdout pipe open too long: {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn route_guard_only_allows_workbench_prefix() {
        assert!(validate_route("/workbench/bootstrap").is_ok());
        assert!(validate_route("/workbench/groups/grp-1/timeline").is_ok());
        assert!(validate_route("/status").is_err());
        assert!(validate_route("/workbench/../secret").is_err());
        assert!(validate_route("http://127.0.0.1/workbench").is_err());
    }

    #[test]
    fn method_guard_restricts_verbs() {
        assert!(validate_method("GET").is_ok());
        assert!(validate_method("post").is_ok());
        assert!(validate_method("PATCH").is_ok());
        assert!(validate_method("DELETE").is_ok());
        assert!(validate_method("PUT").is_err());
    }

    #[test]
    fn file_reader_blocks_path_traversal_and_lists_files() {
        let dir = std::env::temp_dir().join(format!("khlink-wb-files-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(dir.join("src").join("hello.txt"), "hi khLink").unwrap();
        let listed = list_files_inner(dir.to_str().unwrap(), None).unwrap();
        assert!(listed["entries"].as_array().unwrap().iter().any(|e| e["path"] == "src/hello.txt"));
        let folder = read_file_inner(dir.to_str().unwrap(), "src/", false).unwrap();
        assert_eq!(folder["isDir"], true);
        let content = read_file_inner(dir.to_str().unwrap(), "src/hello.txt", false).unwrap();
        assert_eq!(content["content"], "hi khLink");
        assert!(read_file_inner(dir.to_str().unwrap(), "../outside.txt", false).is_err());
        let root = dir.to_str().unwrap();
        fs::write(dir.join("sample.png"), b"test").unwrap();
        assert_eq!(read_file_inner(root, "src/../sample.png", true).unwrap()["isImage"], true);
        assert!(read_file_inner(root, dir.join("sample.png").to_str().unwrap(), true).is_err());
        assert!(read_file_inner(dir.join("src").to_str().unwrap(), "../sample.png", true).is_err());
        assert!(read_file_inner(root, "src/hello.txt", true).is_err());
        assert!(read_file_inner(root, "src/", true).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn unc_paths_rejected_and_sensitive_files_blocked() {
        for unc in [
            r"\\server\share\file.txt",
            "//server/share/file.txt",
            r"\\?\UNC\server\share\file.txt",
        ] {
            assert!(is_unc_path_str(unc), "should detect UNC: {unc}");
            assert!(!on_local_disk(Path::new(unc)), "on_local_disk should reject: {unc}");
            assert!(resolve_file_target("", unc).is_err(), "resolve_file_target should reject: {unc}");
            assert!(open_path_inner(unc, Some("explorer"), None, None).is_err(), "open_path_inner should reject: {unc}");
        }
        assert!(on_local_disk(Path::new(r"C:\Users\test\file.txt")));
        assert!(on_local_disk(Path::new(r"\\?\C:\Users\test\file.txt")));

        for sensitive in [
            r"C:\proj\.env",
            r"C:\proj\.env.local",
            r"C:\proj\.env.staging",
            r"C:\proj\.credentials.json",
            r"C:\proj\.npmrc",
            r"C:\proj\.netrc",
            r"C:\proj\_netrc",
            r"C:\proj\.pypirc",
            r"C:\proj\id_ecdsa",
            r"C:\proj\id_dsa",
            r"C:\Users\me\.ssh\config",
            r"C:\Users\me\.aws\credentials",
            r"C:\proj\.secrets\api.txt",
            r"C:\Users\me\.codex\sessions\rollout.jsonl",
            r"C:\Users\me\.claude\settings.json",
        ] {
            assert!(is_sensitive_file(Path::new(sensitive)), "should block sensitive path: {sensitive}");
        }
        assert!(!is_sensitive_file(Path::new(r"C:\proj\src\main.rs")));
        assert!(!is_sensitive_file(Path::new(r"C:\proj\README.md")));
    }

    #[test]
    fn resolve_explorer_target_normalizes_forward_slashes_and_rejects_quotes_and_unc() {
        let dir = std::env::temp_dir().join(format!("khlink-explorer-norm-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("note.txt");
        fs::write(&file, "ok").unwrap();

        let forward = file.to_string_lossy().replace('\\', "/");
        let (normalized, is_dir) = resolve_explorer_target(None, &forward).unwrap();
        assert!(!is_dir);
        assert!(!normalized.starts_with(r"\\?\"));
        #[cfg(windows)]
        assert!(!normalized.contains('/'), "expected backslash path, got {normalized}");

        let (dir_norm, is_dir_flag) = resolve_explorer_target(None, &dir.to_string_lossy().replace('\\', "/")).unwrap();
        assert!(is_dir_flag);
        assert!(!dir_norm.starts_with(r"\\?\"));

        assert!(resolve_explorer_target(None, r#"C:\tmp\"evil".txt"#).is_err());
        assert!(resolve_explorer_target(None, r"\\server\share\note.txt").is_err());
        assert!(resolve_explorer_target(Some(r"\\server\share"), "note.txt").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_diff_summary_only_and_bounded_capture_work() {
        let tmp = std::env::temp_dir().join(format!("khlink-git-bounded-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        assert!(run_git_capture(&tmp, &["init", "-q"]).unwrap().0);
        assert!(run_git_capture(&tmp, &["config", "user.email", "test@example.com"]).unwrap().0);
        assert!(run_git_capture(&tmp, &["config", "user.name", "Test"]).unwrap().0);
        fs::write(tmp.join("a.txt"), "line1\n").unwrap();
        assert!(run_git_capture(&tmp, &["add", "--", "a.txt"]).unwrap().0);
        assert!(run_git_capture(&tmp, &["commit", "-q", "-m", "init"]).unwrap().0);

        // Modify tracked file and add untracked file.
        fs::write(tmp.join("a.txt"), "line1\n".to_string() + &"汉字行\n".repeat(400)).unwrap();
        fs::write(tmp.join("new.txt"), "untracked line\n").unwrap();

        let summary = git_diff_inner(tmp.to_str().unwrap(), true).unwrap();
        assert_eq!(summary["isRepo"], true);
        assert_eq!(summary["files"].as_array().unwrap().len(), 2);
        assert_eq!(summary["diff"], "");
        assert_eq!(summary["stagedDiff"], "");

        let full = git_diff_inner(tmp.to_str().unwrap(), false).unwrap();
        assert!(full["diff"].as_str().unwrap().contains("diff --git a/a.txt b/a.txt"));
        assert!(full["diff"].as_str().unwrap().contains("new file (untracked)"));

        let (ok, capped, truncated) =
            run_git_capture_bounded(&tmp, &["diff", "--no-color"], 128, Duration::from_secs(10)).unwrap();
        assert!(ok);
        assert!(truncated);
        assert!(capped.len() <= 128);
        assert!(std::str::from_utf8(capped.as_bytes()).is_ok());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[cfg(windows)]
    #[test]
    fn list_files_skips_windows_directory_junctions() {
        let base = std::env::temp_dir().join(format!("khlink-junction-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let project = base.join("project");
        let outside = base.join("outside");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(project.join("inside.txt"), "ok").unwrap();
        fs::write(outside.join("secret.txt"), "outside").unwrap();
        let junction = project.join("linked_out");
        let status = hidden_command("cmd.exe")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&outside)
            .status()
            .unwrap();
        assert!(status.success(), "mklink /J failed");

        let listed = list_files_inner(project.to_str().unwrap(), None).unwrap();
        let paths: Vec<&str> = listed["entries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|e| e["path"].as_str())
            .collect();
        assert!(paths.contains(&"inside.txt"));
        assert!(!paths.iter().any(|p| p.contains("linked_out") || p.contains("secret.txt")), "junction leaked: {paths:?}");

        let _ = hidden_command("cmd.exe").args(["/C", "rmdir"]).arg(&junction).status();
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn visibility_transition_emits_reconnected_only_on_hidden_to_visible() {
        let mut was_hidden = false;
        assert!(!should_emit_visible_reconnect(&mut was_hidden, true));
        assert!(!was_hidden);
        assert!(!should_emit_visible_reconnect(&mut was_hidden, false));
        assert!(was_hidden);
        assert!(!should_emit_visible_reconnect(&mut was_hidden, false));
        assert!(was_hidden);
        assert!(should_emit_visible_reconnect(&mut was_hidden, true));
        assert!(!was_hidden);
        assert!(!should_emit_visible_reconnect(&mut was_hidden, true));
    }
}
