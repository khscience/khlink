//! Phone command line settings (docs/zh-CN/phone-shell-2026-11.md).
//!
//! The switch and the allowed phones live in the connector's
//! phone-shell.json. Only this desktop console writes it; the phone has no
//! action that can. The connector re-reads it on every request and stops
//! running commands within two seconds once a phone is no longer allowed.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;

const TIMEOUTS: [u64; 5] = [60, 120, 300, 600, 1800];
const MAX_AUDIT_ROWS: usize = 30;

#[derive(Serialize, Deserialize, Clone)]
pub struct Phone {
    id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    at: Option<u64>,
}

#[derive(Serialize, Deserialize, Default)]
struct Settings {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    devices: Vec<Phone>,
    #[serde(rename = "timeoutSec", default)]
    timeout_sec: Option<u64>,
    #[serde(rename = "changedAt", default)]
    changed_at: Option<u64>,
}

fn home() -> Result<PathBuf, String> {
    let base = dirs::config_dir().ok_or_else(|| "无法定位用户配置目录".to_string())?;
    Ok(base.join("FengzhuAgentBridge"))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn read_settings(dir: &PathBuf) -> Settings {
    fs::read_to_string(dir.join("phone-shell.json"))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn write_json(path: PathBuf, value: &impl Serialize) -> Result<(), String> {
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let temp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    fs::write(&temp, text).map_err(|e| format!("无法保存手机命令行设置：{e}"))?;
    fs::rename(&temp, &path).map_err(|e| format!("无法保存手机命令行设置：{e}"))
}

fn read_requests(dir: &PathBuf) -> Vec<Phone> {
    fs::read_to_string(dir.join("phone-shell-requests.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Vec<Phone>>(&raw).ok())
        .unwrap_or_default()
}

fn clean_id(id: &str) -> Result<String, String> {
    let id = id.trim();
    if id.is_empty() || id.len() > 100 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("手机标识无效".into());
    }
    Ok(id.to_string())
}

/// Newest audit lines first, without output; at most a few days are read.
fn recent_audit(dir: &PathBuf) -> Vec<Value> {
    let logs = dir.join("logs");
    let mut names: Vec<String> = fs::read_dir(&logs)
        .map(|entries| {
            entries
                .filter_map(|e| e.ok()?.file_name().into_string().ok())
                .filter(|n| n.starts_with("shell-audit-") && n.ends_with(".log"))
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names.reverse();
    let mut rows = Vec::new();
    for name in names.into_iter().take(7) {
        let Ok(file) = fs::File::open(logs.join(&name)) else { continue };
        let mut day: Vec<Value> = BufReader::new(file)
            .lines()
            .map_while(Result::ok)
            .filter_map(|line| serde_json::from_str::<Value>(&line).ok())
            .collect();
        day.reverse();
        rows.extend(day);
        if rows.len() >= MAX_AUDIT_ROWS * 2 {
            break;
        }
    }
    rows.truncate(MAX_AUDIT_ROWS * 2);
    rows
}

#[tauri::command]
pub fn phone_shell_state() -> Result<Value, String> {
    let dir = home()?;
    let settings = read_settings(&dir);
    let allowed: Vec<&str> = settings.devices.iter().map(|d| d.id.as_str()).collect();
    let requests: Vec<Phone> = read_requests(&dir).into_iter().filter(|r| !allowed.contains(&r.id.as_str())).collect();
    Ok(json!({
        "enabled": settings.enabled,
        "devices": settings.devices,
        "timeoutSec": settings.timeout_sec.unwrap_or(120),
        "requests": requests,
        "audit": recent_audit(&dir),
        "timeouts": TIMEOUTS,
    }))
}

#[tauri::command]
pub fn phone_shell_set(enabled: bool, timeout_sec: u64) -> Result<Value, String> {
    let dir = home()?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut settings = read_settings(&dir);
    settings.enabled = enabled;
    settings.timeout_sec = Some(if TIMEOUTS.contains(&timeout_sec) { timeout_sec } else { 120 });
    settings.changed_at = Some(now_ms());
    write_json(dir.join("phone-shell.json"), &settings)?;
    phone_shell_state()
}

#[tauri::command]
pub fn phone_shell_allow(id: String, name: Option<String>, allow: bool) -> Result<Value, String> {
    let id = clean_id(&id)?;
    let dir = home()?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut settings = read_settings(&dir);
    settings.devices.retain(|d| d.id != id);
    if allow {
        let name = name.map(|n| n.chars().take(60).collect::<String>()).filter(|n| !n.trim().is_empty());
        settings.devices.push(Phone { id: id.clone(), name, at: Some(now_ms()) });
    }
    settings.changed_at = Some(now_ms());
    write_json(dir.join("phone-shell.json"), &settings)?;
    let requests: Vec<Phone> = read_requests(&dir).into_iter().filter(|r| r.id != id).collect();
    write_json(dir.join("phone-shell-requests.json"), &requests)?;
    phone_shell_state()
}

#[tauri::command]
pub fn phone_shell_dismiss(id: String) -> Result<Value, String> {
    let id = clean_id(&id)?;
    let dir = home()?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let requests: Vec<Phone> = read_requests(&dir).into_iter().filter(|r| r.id != id).collect();
    write_json(dir.join("phone-shell-requests.json"), &requests)?;
    phone_shell_state()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_plain_tokens() {
        assert!(clean_id("4f0c-a_1").is_ok());
        assert!(clean_id("").is_err());
        assert!(clean_id("../x").is_err());
        assert!(clean_id("a b").is_err());
    }

    #[test]
    fn settings_round_trip_keeps_the_connector_field_names() {
        let settings: Settings = serde_json::from_str(r#"{"enabled":true,"devices":[{"id":"p1","name":"Phone"}],"timeoutSec":300}"#).unwrap();
        let text = serde_json::to_string(&settings).unwrap();
        assert!(text.contains("\"timeoutSec\":300"));
        assert!(text.contains("\"enabled\":true"));
        assert!(text.contains("\"id\":\"p1\""));
    }
}
