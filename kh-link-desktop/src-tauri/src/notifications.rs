//! Native Windows Toast notifications with click-to-focus conversation routing.
//!
//! Monitors `connector_status()` transitions (permission/question waiting and
//! background task completion) while the desktop window is unfocused or hidden
//! in the tray. Clicking a Toast invokes `khlink://focus?thread=<id>`, which
//! routes through `tauri_plugin_single_instance` to foreground khLink and open
//! that exact conversation.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use serde_json::Value;
use url::Url;
use winreg::RegKey;
use winreg::enums::HKEY_CURRENT_USER;

use crate::{app_dir, now_ms};

const NO_WINDOW: u32 = 0x08000000;
const COOLDOWN_MS: u64 = 30_000;

static NOTIFY_ENABLED: AtomicBool = AtomicBool::new(true);
static NOTIFY_LOADED: AtomicBool = AtomicBool::new(false);
static MUTED_THREADS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static MUTED_LOADED: AtomicBool = AtomicBool::new(false);
static PENDING_FOCUS_THREAD: OnceLock<Mutex<Option<String>>> = OnceLock::new();

pub fn set_pending_focus_thread(thread_id: Option<String>) {
    let slot = PENDING_FOCUS_THREAD.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = thread_id;
    }
}

pub fn take_pending_focus_thread() -> Option<String> {
    let slot = PENDING_FOCUS_THREAD.get_or_init(|| Mutex::new(None));
    slot.lock().ok().and_then(|mut guard| guard.take())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ThreadPhase {
    Running,
    Waiting,
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackedThread {
    pub phase: ThreadPhase,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToastNotice {
    pub thread_id: String,
    pub title: String,
    pub body: String,
}

fn prefs_path() -> Option<PathBuf> {
    app_dir().ok().map(|dir| dir.join("ui-prefs.json"))
}

fn load_enabled_from(path: &Path) -> bool {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|val| val.get("desktopNotifications").and_then(Value::as_bool))
        .unwrap_or(true)
}

fn save_enabled_to(path: &Path, enabled: bool) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut obj = fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    obj.insert("desktopNotifications".into(), Value::Bool(enabled));
    fs::write(path, Value::Object(obj).to_string()).map_err(|e| e.to_string())
}

fn load_muted_from(path: &Path) -> HashSet<String> {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|val| val.get("mutedThreads").and_then(Value::as_array).cloned())
        .map(|arr| {
            arr.into_iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(|c| c.is_control()))
                .collect()
        })
        .unwrap_or_default()
}

fn save_muted_to(path: &Path, ids: &[String]) -> Result<Vec<String>, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut clean: Vec<String> = ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(|c| c.is_control()))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    clean.sort();
    let mut obj = fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    obj.insert(
        "mutedThreads".into(),
        Value::Array(clean.iter().cloned().map(Value::String).collect()),
    );
    fs::write(path, Value::Object(obj).to_string()).map_err(|e| e.to_string())?;
    Ok(clean)
}

pub fn local_muted_threads() -> HashSet<String> {
    let slot = MUTED_THREADS.get_or_init(|| Mutex::new(HashSet::new()));
    if !MUTED_LOADED.swap(true, Ordering::SeqCst) {
        let loaded = prefs_path().map(|p| load_muted_from(&p)).unwrap_or_default();
        if let Ok(mut guard) = slot.lock() {
            *guard = loaded;
        }
    }
    slot.lock().map(|g| g.clone()).unwrap_or_default()
}

pub fn set_muted_threads(ids: Vec<String>) -> Result<Vec<String>, String> {
    let clean = if let Some(path) = prefs_path() {
        save_muted_to(&path, &ids)?
    } else {
        let mut set: Vec<String> = ids
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(|c| c.is_control()))
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
        set.sort();
        set
    };
    let slot = MUTED_THREADS.get_or_init(|| Mutex::new(HashSet::new()));
    if let Ok(mut guard) = slot.lock() {
        *guard = clean.iter().cloned().collect();
    }
    MUTED_LOADED.store(true, Ordering::SeqCst);
    Ok(clean)
}

/// Prefer live `status.json`'s `mutedThreads` array when the connector reports
/// it (stays synced with phone toggles even while the desktop window is closed);
/// fall back to `ui-prefs.json` for older connectors.
pub fn effective_muted_threads(status: Option<&Value>) -> HashSet<String> {
    if let Some(arr) = status
        .and_then(|s| s.get("mutedThreads"))
        .and_then(Value::as_array)
    {
        return arr
            .iter()
            .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .collect();
    }
    local_muted_threads()
}

pub fn notifications_enabled() -> bool {
    if !NOTIFY_LOADED.swap(true, Ordering::SeqCst) {
        let enabled = prefs_path()
            .map(|p| load_enabled_from(&p))
            .unwrap_or(true);
        NOTIFY_ENABLED.store(enabled, Ordering::SeqCst);
    }
    NOTIFY_ENABLED.load(Ordering::SeqCst)
}

pub fn set_notifications_enabled(enabled: bool) -> Result<bool, String> {
    if let Some(path) = prefs_path() {
        save_enabled_to(&path, enabled)?;
    }
    NOTIFY_LOADED.store(true, Ordering::SeqCst);
    NOTIFY_ENABLED.store(enabled, Ordering::SeqCst);
    Ok(enabled)
}

/// Register the current-user `khlink://` URL protocol so clicking a native
/// Windows Toast notification activates khLink via single-instance.
pub fn register_focus_protocol() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok((root, _)) = hkcu.create_subkey(r"Software\Classes\khlink") else {
        return;
    };
    let _ = root.set_value("", &"URL:khLink Protocol");
    let _ = root.set_value("URL Protocol", &"");
    if let Ok((icon, _)) = root.create_subkey("DefaultIcon") {
        let _ = icon.set_value("", &format!("\"{}\",0", exe.display()));
    }
    if let Ok((cmd, _)) = root.create_subkey(r"shell\open\command") {
        let _ = cmd.set_value("", &format!("\"{}\" \"%1\"", exe.display()));
    }
    if let Ok((aumid, _)) = hkcu.create_subkey(r"Software\Classes\AppUserModelId\vip.khlink.desktop") {
        let _ = aumid.set_value("DisplayName", &"khLink");
        let _ = aumid.set_value("ShowInSettings", &1u32);
    }
}

/// Parse `khlink://focus?thread=<id>` from single-instance CLI arguments.
pub fn parse_focus_thread_from_args(args: &[String]) -> Option<String> {
    for raw in args {
        let trimmed = raw.trim().trim_matches('"');
        if !trimmed.to_ascii_lowercase().starts_with("khlink://") {
            continue;
        }
        let Ok(url) = Url::parse(trimmed) else {
            continue;
        };
        if url.host_str() != Some("focus") {
            continue;
        }
        for (key, value) in url.query_pairs() {
            if key == "thread" {
                let id = value.trim();
                if !id.is_empty()
                    && id.len() <= 256
                    && !id.chars().any(|c| c.is_control())
                {
                    return Some(id.to_string());
                }
            }
        }
    }
    None
}

fn classify_status(status: &str) -> ThreadPhase {
    let s = status.trim().to_ascii_lowercase();
    if s.contains("waiting")
        || s.contains("approval")
        || s.contains("question")
        || s.contains("input")
    {
        ThreadPhase::Waiting
    } else if matches!(
        s.as_str(),
        "running"
            | "desktop_running"
            | "mobile_running"
            | "streaming"
            | "active"
            | "in_progress"
            | "in-progress"
            | "started"
            | "compacting"
            | "desktop_compacting"
            | "mobile_compacting"
    ) {
        ThreadPhase::Running
    } else {
        ThreadPhase::Other
    }
}

fn thread_label(entry: &Value, thread_id: &str) -> String {
    for key in ["title", "name", "threadTitle"] {
        if let Some(s) = entry.get(key).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                let clipped: String = trimmed.chars().take(40).collect();
                return clipped;
            }
        }
    }
    let backend = entry.get("backend").and_then(Value::as_str).unwrap_or("");
    match backend {
        "codex" => return "Codex 会话".into(),
        "claude" => return "Claude Code 会话".into(),
        "antigravity" => return "反重力会话".into(),
        "pi" => return "Pi 会话".into(),
        "hermes" => return "Hermes 会话".into(),
        "dsh" => return "DeepSeek 会话".into(),
        _ => {}
    }
    let lower = thread_id.to_ascii_lowercase();
    if lower.starts_with("claude:") {
        "Claude Code 会话".into()
    } else if lower.starts_with("ag:") || lower.starts_with("antigravity:") {
        "反重力会话".into()
    } else if lower.starts_with("pi:") {
        "Pi 会话".into()
    } else if lower.starts_with("hermes:") {
        "Hermes 会话".into()
    } else if lower.starts_with("dsh:") {
        "DeepSeek 会话".into()
    } else if !thread_id.is_empty() {
        "Codex 会话".into()
    } else {
        "智能体会话".into()
    }
}

/// Inspect `connector_status()` and emit notices on meaningful state transitions:
/// - New waiting state (permission / question card awaiting user action)
/// - Running task completed (transitioned out of Running without waiting)
pub struct TransitionTracker {
    initialized: bool,
    previous: HashMap<String, TrackedThread>,
    last_notified: HashMap<String, u64>,
}

impl TransitionTracker {
    pub fn new() -> Self {
        Self {
            initialized: false,
            previous: HashMap::new(),
            last_notified: HashMap::new(),
        }
    }

    pub fn observe(&mut self, status: &Value, now: u64) -> Vec<ToastNotice> {
        let fresh = status
            .get("updatedAt")
            .or_else(|| status.get("updated_at"))
            .and_then(Value::as_u64)
            .is_some_and(|at| now.saturating_sub(at) <= 15_000);
        if !fresh {
            return Vec::new();
        }
        let mut current: HashMap<String, TrackedThread> = HashMap::new();
        if let Some(items) = status.get("activeThreads").and_then(Value::as_array) {
            for item in items {
                let Some(id) = item
                    .get("threadId")
                    .or_else(|| item.get("id"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                let phase = classify_status(
                    item.get("status").and_then(Value::as_str).unwrap_or(""),
                );
                current.insert(
                    id.to_string(),
                    TrackedThread {
                        phase,
                        label: thread_label(item, id),
                    },
                );
            }
        }

        if !self.initialized {
            self.initialized = true;
            self.previous = current;
            return Vec::new();
        }

        let muted = effective_muted_threads(Some(status));
        let mut notices = Vec::new();

        // 1. Newly waiting threads (needs approval / user reply).
        for (id, now_state) in &current {
            if now_state.phase != ThreadPhase::Waiting {
                continue;
            }
            if muted.contains(id) {
                continue;
            }
            let was_waiting = self
                .previous
                .get(id)
                .is_some_and(|p| p.phase == ThreadPhase::Waiting);
            let wait_key = format!("{id}:waiting");
            if !was_waiting && Self::allow_notify(&mut self.last_notified, &wait_key, now) {
                notices.push(ToastNotice {
                    thread_id: id.clone(),
                    title: "khLink · 需要你确认".into(),
                    body: format!("「{}」正在等待你的确认或回复", now_state.label),
                });
            }
        }

        // 2. Previously running threads that finished cleanly.
        for (id, prev_state) in &self.previous {
            if prev_state.phase != ThreadPhase::Running {
                continue;
            }
            if muted.contains(id) {
                continue;
            }
            let still_active = current.get(id).is_some_and(|cur| {
                matches!(cur.phase, ThreadPhase::Running | ThreadPhase::Waiting)
            });
            let done_key = format!("{id}:done");
            if !still_active && Self::allow_notify(&mut self.last_notified, &done_key, now) {
                notices.push(ToastNotice {
                    thread_id: id.clone(),
                    title: "khLink · 任务已完成".into(),
                    body: format!("「{}」已完成当前轮次", prev_state.label),
                });
            }
        }

        self.previous = current;
        notices
    }

    fn allow_notify(last_notified: &mut HashMap<String, u64>, id: &str, now: u64) -> bool {
        if last_notified
            .get(id)
            .is_some_and(|at| now.saturating_sub(*at) < COOLDOWN_MS)
        {
            return false;
        }
        last_notified.insert(id.to_string(), now);
        true
    }
}

pub fn focus_uri_for(thread_id: Option<&str>) -> String {
    match thread_id {
        Some(id) if !id.is_empty() => {
            let encoded: String = url::form_urlencoded::byte_serialize(id.as_bytes()).collect();
            format!("khlink://focus?thread={encoded}")
        }
        _ => "khlink://focus".into(),
    }
}

const TOAST_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$doc = New-Object Windows.Data.Xml.Dom.XmlDocument
$doc.LoadXml('<toast activationType="protocol"><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>')
$doc.DocumentElement.SetAttribute('launch', $env:KHLINK_TOAST_LAUNCH)
$texts = $doc.GetElementsByTagName('text')
[void]$texts.Item(0).AppendChild($doc.CreateTextNode($env:KHLINK_TOAST_TITLE))
[void]$texts.Item(1).AppendChild($doc.CreateTextNode($env:KHLINK_TOAST_BODY))
$toast = [Windows.UI.Notifications.ToastNotification]::new($doc)
try {
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('vip.khlink.desktop').Show($toast)
} catch {
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe').Show($toast)
}
"#;

pub(crate) fn encode_powershell_command(script: &str) -> String {
    let mut bytes = Vec::with_capacity(script.len() * 2);
    for unit in script.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    B64.encode(bytes)
}

/// Show a native Windows 10/11 Action Center Toast notification.
/// Uses `-EncodedCommand` (UTF-16LE Base64) so PowerShell never strips XML
/// double quotes, passes title/body/launch via environment variables, and
/// populates XML via DOM text nodes so no thread content can inject XML/script.
pub fn show_windows_toast(title: &str, body: &str, thread_id: Option<&str>) {
    let launch = focus_uri_for(thread_id);
    let encoded = encode_powershell_command(TOAST_SCRIPT);
    let mut command = Command::new("powershell.exe");
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-EncodedCommand",
            &encoded,
        ])
        .env("KHLINK_TOAST_TITLE", title)
        .env("KHLINK_TOAST_BODY", body)
        .env("KHLINK_TOAST_LAUNCH", launch)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(NO_WINDOW);
    let _ = command.spawn();
}

pub fn notify_if_appropriate(title: &str, body: &str, thread_id: Option<&str>) {
    if !notifications_enabled() {
        return;
    }
    show_windows_toast(title, body, thread_id);
}

pub fn now_ms_compat() -> u64 {
    now_ms()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_focus_thread_uri_safely() {
        assert_eq!(
            parse_focus_thread_from_args(&[
                "kh-link-desktop.exe".into(),
                "khlink://focus?thread=claude%3Aabc-123".into()
            ]),
            Some("claude:abc-123".into())
        );
        assert_eq!(
            parse_focus_thread_from_args(&["khlink://other?thread=abc".into()]),
            None
        );
        assert_eq!(
            parse_focus_thread_from_args(&["khlink://focus?thread=".into()]),
            None
        );
        assert_eq!(
            focus_uri_for(Some("claude:a b")),
            "khlink://focus?thread=claude%3Aa+b"
        );
    }

    #[test]
    fn tracker_notifies_on_new_waiting_and_completion_with_cooldown() {
        let mut tracker = TransitionTracker::new();
        let t0 = 1_000_000u64;
        // First observation establishes baseline without spamming.
        let s0 = json!({
            "updatedAt": t0,
            "activeThreads": [
                { "threadId": "t-run", "title": "重构引擎", "status": "desktop_running" },
                { "threadId": "t-wait", "title": "权限确认", "status": "desktop_waiting" }
            ]
        });
        assert!(tracker.observe(&s0, t0).is_empty());

        // t-run finishes and t-new enters waiting.
        let t1 = t0 + 5_000;
        let s1 = json!({
            "updatedAt": t1,
            "activeThreads": [
                { "threadId": "t-wait", "title": "权限确认", "status": "desktop_waiting" },
                { "threadId": "t-new", "backend": "codex", "status": "waitingOnApproval" }
            ]
        });
        let notices = tracker.observe(&s1, t1);
        assert_eq!(notices.len(), 2);
        assert!(notices.iter().any(|n| n.thread_id == "t-new" && n.title.contains("需要你确认") && n.body.contains("Codex")));
        assert!(notices.iter().any(|n| n.thread_id == "t-run" && n.title.contains("任务已完成") && n.body.contains("重构引擎")));

        // Cooldown prevents repeat spam within 30s if t-new flaps.
        let t2 = t1 + 5_000;
        assert!(tracker.observe(&json!({ "updatedAt": t2, "activeThreads": [] }), t2).is_empty());
        let t3 = t2 + 5_000;
        assert!(tracker.observe(&json!({
            "updatedAt": t3,
            "activeThreads": [{ "threadId": "t-new", "backend": "codex", "status": "waitingOnApproval" }]
        }), t3).is_empty());
    }

    #[test]
    fn prefs_round_trip_defaults_to_enabled() {
        let base = std::env::temp_dir().join(format!("khlink-notify-prefs-{}", std::process::id()));
        let path = base.join("ui-prefs.json");
        let _ = fs::remove_dir_all(&base);
        assert!(load_enabled_from(&path));
        save_enabled_to(&path, false).unwrap();
        assert!(!load_enabled_from(&path));
        save_enabled_to(&path, true).unwrap();
        assert!(load_enabled_from(&path));

        // Muted threads round-trip cleanly alongside desktopNotifications.
        let saved = save_muted_to(&path, &["t-b".into(), "t-a".into(), "t-a".into(), "".into()]).unwrap();
        assert_eq!(saved, vec!["t-a".to_string(), "t-b".to_string()]);
        assert_eq!(load_muted_from(&path), HashSet::from(["t-a".to_string(), "t-b".to_string()]));
        assert!(load_enabled_from(&path));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn tracker_suppresses_notifications_for_muted_threads_and_resumes_after_unmute() {
        let mut tracker = TransitionTracker::new();
        let t0 = 2_000_000u64;
        assert!(tracker
            .observe(
                &json!({
                    "updatedAt": t0,
                    "mutedThreads": ["t-muted"],
                    "activeThreads": [
                        { "threadId": "t-muted", "title": "静默对话", "status": "desktop_running" },
                        { "threadId": "t-loud", "title": "正常对话", "status": "desktop_running" }
                    ]
                }),
                t0
            )
            .is_empty());

        // Both finish, and t-muted also enters waiting: only t-loud notifies.
        let t1 = t0 + 5_000;
        let notices = tracker.observe(
            &json!({
                "updatedAt": t1,
                "mutedThreads": ["t-muted"],
                "activeThreads": [
                    { "threadId": "t-muted", "title": "静默对话", "status": "desktop_waiting" }
                ]
            }),
            t1,
        );
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0].thread_id, "t-loud");

        // Unmuting does not replay the old suppressed waiting state, but a brand-new run->done notifies.
        let t2 = t1 + 5_000;
        assert!(tracker
            .observe(
                &json!({
                    "updatedAt": t2,
                    "mutedThreads": [],
                    "activeThreads": [
                        { "threadId": "t-muted", "title": "静默对话", "status": "desktop_running" }
                    ]
                }),
                t2
            )
            .is_empty());
        let t3 = t2 + 5_000;
        let resumed = tracker.observe(
            &json!({
                "updatedAt": t3,
                "mutedThreads": [],
                "activeThreads": []
            }),
            t3,
        );
        assert_eq!(resumed.len(), 1);
        assert_eq!(resumed[0].thread_id, "t-muted");
        assert!(resumed[0].title.contains("任务已完成"));
    }

    #[test]
    fn infers_agent_label_from_thread_id_prefix_when_status_omits_title() {
        assert_eq!(thread_label(&json!({}), "claude:session-1"), "Claude Code 会话");
        assert_eq!(thread_label(&json!({}), "ag:conv-2"), "反重力会话");
        assert_eq!(thread_label(&json!({}), "hermes:h-3"), "Hermes 会话");
        assert_eq!(thread_label(&json!({}), "019c1234-5678"), "Codex 会话");
        assert_eq!(thread_label(&json!({ "title": "我的任务" }), "claude:x"), "我的任务");
    }

    #[test]
    fn waiting_notice_does_not_suppress_subsequent_completion_notice() {
        let mut tracker = TransitionTracker::new();
        let t0 = 2_000_000u64;
        assert!(tracker
            .observe(
                &json!({
                    "updatedAt": t0,
                    "activeThreads": [{ "threadId": "t-1", "title": "部署检查", "status": "desktop_running" }]
                }),
                t0
            )
            .is_empty());

        // Thread asks for approval -> waiting toast fires.
        let t1 = t0 + 4_000;
        let wait_notices = tracker.observe(
            &json!({
                "updatedAt": t1,
                "activeThreads": [{ "threadId": "t-1", "title": "部署检查", "status": "desktop_waiting" }]
            }),
            t1,
        );
        assert_eq!(wait_notices.len(), 1);
        assert!(wait_notices[0].title.contains("需要你确认"));

        // User approves -> resumes running.
        let t2 = t1 + 4_000;
        assert!(tracker
            .observe(
                &json!({
                    "updatedAt": t2,
                    "activeThreads": [{ "threadId": "t-1", "title": "部署检查", "status": "desktop_running" }]
                }),
                t2
            )
            .is_empty());

        // Completes 6s later (within 30s of waiting) -> done toast MUST still fire.
        let t3 = t2 + 6_000;
        let done_notices = tracker.observe(&json!({ "updatedAt": t3, "activeThreads": [] }), t3);
        assert_eq!(done_notices.len(), 1);
        assert!(done_notices[0].title.contains("任务已完成"));
    }

    #[test]
    fn encodes_toast_script_as_utf16le_base64_without_losing_quotes() {
        let encoded = encode_powershell_command(TOAST_SCRIPT);
        let raw = B64.decode(encoded).unwrap();
        assert_eq!(raw.len() % 2, 0);
        let units: Vec<u16> = raw
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let decoded = String::from_utf16(&units).unwrap();
        assert!(decoded.contains(r#"activationType="protocol""#));
        assert!(decoded.contains(r#"template="ToastGeneric""#));
    }

    #[test]
    fn compacting_status_stays_running_and_does_not_fire_premature_completion() {
        assert_eq!(classify_status("compacting"), ThreadPhase::Running);
        assert_eq!(classify_status("desktop_compacting"), ThreadPhase::Running);
        assert_eq!(classify_status("mobile_compacting"), ThreadPhase::Running);
        let mut tracker = TransitionTracker::new();
        let t0 = 2_000_000u64;
        assert!(tracker
            .observe(&json!({ "updatedAt": t0, "activeThreads": [{ "threadId": "c1", "title": "长对话", "status": "desktop_running" }] }), t0)
            .is_empty());
        let t1 = t0 + 3_000;
        assert!(tracker
            .observe(&json!({ "updatedAt": t1, "activeThreads": [{ "threadId": "c1", "title": "长对话", "status": "desktop_compacting" }] }), t1)
            .is_empty());
    }
}
