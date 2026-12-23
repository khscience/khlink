//! Bounded, read-only metadata from a Codex rollout. Message bodies stay local.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const MAX_LINE: usize = 1024 * 1024;
const MAX_SCAN: u64 = 32 * 1024 * 1024;
const MAX_EVENTS: usize = 3000;

fn valid_id(id: &str) -> bool {
    id.len() == 36 && id.bytes().enumerate().all(|(i, b)| {
        if [8, 13, 18, 23].contains(&i) { b == b'-' } else { b.is_ascii_hexdigit() }
    })
}

fn find_rollout(home: &Path, id: &str) -> Option<PathBuf> {
    static CACHE: OnceLock<Mutex<HashMap<(PathBuf, String), PathBuf>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let key = (home.to_path_buf(), id.to_ascii_lowercase());
    if let Some(path) = cache.lock().ok()?.get(&key).cloned().filter(|p| p.is_file()) { return Some(path); }
    let path = find_rollout_uncached(home, id)?.canonicalize().ok()?;
    if let Ok(mut cache) = cache.lock() {
        if cache.len() >= 128 { cache.clear(); }
        cache.insert(key, path.clone());
    }
    Some(path)
}

fn find_rollout_uncached(home: &Path, id: &str) -> Option<PathBuf> {
    let suffix = format!("-{}.jsonl", id.to_ascii_lowercase());
    let mut dirs = vec![home.join("archived_sessions"), home.join("sessions")];
    let mut visited = 0;
    while let Some(dir) = dirs.pop() {
        visited += 1;
        if visited > 30_000 { break; }
        let entries = match fs::read_dir(dir) { Ok(entries) => entries, Err(_) => continue };
        for entry in entries.flatten() {
            let kind = match entry.file_type() { Ok(v) => v, Err(_) => continue };
            if kind.is_symlink() { continue; }
            if kind.is_dir() { dirs.push(entry.path()); }
            else if kind.is_file() && entry.file_name().to_string_lossy().to_ascii_lowercase().ends_with(&suffix) {
                return Some(entry.path());
            }
        }
    }
    None
}

// JSONL records begin with an ISO-8601 UTC timestamp. This conversion accepts
// the standard Z form without introducing a dependency or the local time zone.
fn timestamp(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' { return None; }
    let n = |a, z| s.get(a..z)?.parse::<i64>().ok();
    let (mut y, m, d) = (n(0,4)?, n(5,7)?, n(8,10)?);
    let (h, min, sec) = (n(11,13)?, n(14,16)?, n(17,19)?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) || h > 23 || min > 59 || sec > 60 || !s.ends_with('Z') { return None; }
    y -= i64::from(m <= 2);
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = m + if m > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let days = era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
    let fraction = s.get(19..).unwrap_or("");
    let ms = if let Some(fraction) = fraction.strip_prefix('.') {
        let digits = fraction.trim_end_matches('Z');
        if digits.is_empty() || !digits.bytes().all(|c| c.is_ascii_digit()) { return None; }
        format!("{digits:0<3}").get(..3)?.parse::<i64>().ok()?
    } else if fraction == "Z" { 0 } else { return None; };
    Some((days * 86400 + h * 3600 + min * 60 + sec) * 1000 + ms)
}

// Retain at most MAX_LINE bytes, while consuming a whole line in bounded chunks.
fn line(reader: &mut BufReader<File>) -> std::io::Result<Option<Vec<u8>>> {
    let mut out = Vec::new();
    let mut consumed = 0usize;
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() { return Ok(if out.is_empty() { None } else { Some(out) }); }
        let end = buf.iter().position(|b| *b == b'\n').map(|i| i + 1).unwrap_or(buf.len());
        consumed += end;
        if consumed > MAX_LINE * 16 { return Err(std::io::Error::other("会话记录单行过长")); }
        let keep = end.min(MAX_LINE.saturating_sub(out.len()));
        out.extend_from_slice(&buf[..keep]);
        let finished = buf[end - 1] == b'\n';
        reader.consume(end);
        if finished { return Ok(Some(out)); }
    }
}

fn line_time(bytes: &[u8]) -> Option<i64> {
    let prefix = String::from_utf8_lossy(bytes.get(..bytes.len().min(256))?);
    let start = prefix.find("\"timestamp\"")?;
    let rest = prefix.get(start + 11..)?.trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?;
    timestamp(rest.split('"').next()?)
}

fn seek_time(reader: &mut BufReader<File>, size: u64, target: i64) -> std::io::Result<u64> {
    let (mut low, mut high) = (0, size);
    let mut probed = 0u64;
    for _ in 0..24 {
        if high.saturating_sub(low) < 4096 { break; }
        let mid = low + (high - low) / 2;
        reader.seek(SeekFrom::Start(mid))?;
        let _ = line(reader)?;
        let pos = reader.stream_position()?;
        let candidate = line(reader)?;
        probed += reader.stream_position()?.saturating_sub(mid);
        if probed > MAX_SCAN { return Err(std::io::Error::other("定位会话时间超过读取上限")); }
        match candidate.and_then(|l| line_time(&l)) {
            Some(at) if at < target => low = pos,
            Some(_) => high = mid,
            None => high = mid,
        }
    }
    reader.seek(SeekFrom::Start(low))?;
    if low > 0 { let _ = line(reader)?; }
    reader.stream_position()
}

fn parse_file(path: &Path, from: i64, to: i64) -> Result<Value, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let mut reader = BufReader::new(file);
    // Include a small overlap for a turn start or completion near a page edge.
    let start = match seek_time(&mut reader, size, from.saturating_sub(60_000)) {
        Ok(start) => start,
        Err(_) => return Ok(json!({"events":[],"turns":[],"truncated":true,"partial":true})),
    };
    let mut events = Vec::new();
    let mut turns = Vec::new();
    let mut final_message: Option<(String, i64, String)> = None;
    let mut truncated = false;
    loop {
        let pos = reader.stream_position().map_err(|e| e.to_string())?;
        if pos.saturating_sub(start) >= MAX_SCAN { truncated = true; break; }
        let bytes = match line(&mut reader) {
            Ok(Some(value)) => value,
            Ok(None) => break,
            Err(_) => { truncated = true; break; }
        };
        let at = match line_time(&bytes) { Some(v) => v, None => continue };
        if at > to.saturating_add(60_000) { break; }
        let record: Value = match serde_json::from_slice(&bytes) { Ok(v) => v, Err(_) => continue };
        if record["type"] != "event_msg" { continue; }
        let payload = &record["payload"];
        match payload["type"].as_str().unwrap_or("") {
            "task_complete" => {
                let started = payload["started_at"].as_i64().map(|v| v * 1000);
                let completed = payload["completed_at"].as_i64().map(|v| v * 1000);
                let duration = payload["duration_ms"].as_i64();
                if let (Some(started), Some(completed), Some(duration)) = (started, completed, duration) {
                    if started <= to && completed >= from && duration >= 0 {
                        let id = payload["turn_id"].as_str().unwrap_or("");
                        let mut item = json!({"turnId":id,"startedAt":started,"completedAt":completed,"durationMs":duration});
                        if let Some((turn, time, message)) = &final_message {
                            if turn == id { item["finalMessageAt"] = json!(time); item["finalMessageId"] = json!(message); }
                        }
                        turns.push(item);
                    }
                }
            }
            "item_completed" => {
                let item = &payload["item"];
                let item_type = item["type"].as_str().unwrap_or("");
                if item_type == "AgentMessage" && item["phase"] == "final_answer" {
                    if let (Some(turn), Some(id)) = (payload["turn_id"].as_str(), item["id"].as_str()) {
                        final_message = Some((turn.to_owned(), at, id.to_owned()));
                    }
                }
                if at < from || at > to { continue; }
                let mut event = match item_type {
                    "McpToolCall" if item["server"] == "codex_app" && item["tool"] == "update_running_summary" => {
                        let labels: Vec<&str> = item["arguments"]["labels"].as_array().into_iter().flatten().filter_map(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 300).take(8).collect();
                        if labels.is_empty() { None } else { Some(json!({"at":at,"type":"mcpToolCall","progressLabel":labels.last().unwrap_or(&"")})) }
                    }
                    "SubAgentActivity" => {
                        let id = item["agent_thread_id"].as_str().unwrap_or("");
                        let name = item["agent_path"].as_str().unwrap_or("").rsplit('/').next().unwrap_or("");
                        let kind = item["kind"].as_str().unwrap_or("");
                        if !valid_id(id) || name.is_empty() { None } else {
                            let status = match kind { "completed" => "completed", "started" | "spawned" => "running", _ => "unknown" };
                            Some(json!({"at":at,"type":"subAgentActivity","id":item["id"],"collaboration":{"action":kind,"members":[{"id":id,"name":name,"status":status}]}}))
                        }
                    }
                    "CollabAgentToolCall" => {
                        let action = item["tool"].as_str().unwrap_or("");
                        let members: Vec<Value> = item["receiver_agents"].as_array().into_iter().flatten().filter_map(|agent| {
                            let id = agent["thread_id"].as_str().or_else(|| agent["id"].as_str())?;
                            if !valid_id(id) { return None; }
                            let name = agent["name"].as_str().or_else(|| agent["nickname"].as_str()).unwrap_or("");
                            let status = item["agents_states"][id]["status"].as_str().unwrap_or("unknown");
                            Some(json!({"id":id,"name":name,"status":status}))
                        }).collect();
                        if members.is_empty() { None } else { Some(json!({"at":at,"type":"collabAgentToolCall","collaboration":{"action":action,"members":members}})) }
                    }
                    _ => None,
                };
                if let Some(event) = event.as_mut() {
                    if let Some(turn) = payload["turn_id"].as_str().or_else(|| item["turn_id"].as_str()) { event["turnId"] = json!(turn); }
                }
                if let Some(event) = event { events.push(event); }
                if events.len() >= MAX_EVENTS { truncated = true; break; }
            }
            _ => {}
        }
    }
    Ok(json!({"events":events,"turns":turns,"truncated":truncated,"partial":truncated}))
}

#[tauri::command]
pub async fn codex_transcript_meta(thread_id: String, from_ms: i64, to_ms: i64) -> Result<Value, String> {
    if !valid_id(&thread_id) || from_ms < 0 || to_ms < from_ms || to_ms - from_ms > 7 * 86400_000 {
        return Err("无效的会话编号或时间范围".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let home = std::env::var_os("CODEX_HOME").map(PathBuf::from).or_else(|| dirs::home_dir().map(|p| p.join(".codex"))).ok_or("找不到 Codex 目录")?;
        match find_rollout(&home, &thread_id) {
            Some(path) => parse_file(&path, from_ms, to_ms),
            None => Ok(json!({"events":[],"turns":[]})),
        }
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn projects_only_display_metadata_from_a_completed_turn() {
        let path = std::env::temp_dir().join(format!("kh-transcript-projection-{}.jsonl", std::process::id()));
        let entries = [
            ("01", json!({"type":"item_completed","turn_id":"test-turn","item":{"type":"McpToolCall","server":"codex_app","tool":"update_running_summary","arguments":{"labels":["阶段目标","核对文件"]}}})),
            ("02", json!({"type":"item_completed","turn_id":"test-turn","item":{"type":"SubAgentActivity","kind":"completed","agent_thread_id":"10000000-0000-4000-8000-000000000001","agent_path":"/root/reviewer","id":"member-event"}})),
            ("03", json!({"type":"item_completed","turn_id":"test-turn","item":{"type":"AgentMessage","phase":"final_answer","id":"msg_final","text":"private sample text"}})),
            ("04", json!({"type":"task_complete","turn_id":"test-turn","started_at":1800000000,"completed_at":1800000004,"duration_ms":4150})),
        ];
        let lines: Vec<String> = entries.into_iter().map(|(ss, payload)| {
            format!(r#"{{"timestamp":"2027-01-15T08:00:{ss}.000Z","type":"event_msg","payload":{payload}}}"#)
        }).collect();
        fs::write(&path, lines.join("\n")).unwrap();
        let result = parse_file(&path, 1_800_000_000_000, 1_800_000_004_000).unwrap();
        fs::remove_file(path).unwrap();
        assert_eq!(result["events"][0]["progressLabel"], "核对文件");
        assert_eq!(result["events"][1]["collaboration"]["members"][0]["name"], "reviewer");
        assert_eq!(result["turns"][0]["durationMs"], 4150);
        assert_eq!(result["turns"][0]["finalMessageId"], "msg_final");
        assert!(!result.to_string().contains("private sample text"));
    }

    #[test]
    fn large_lines_keep_reader_aligned_and_bounded() {
        use std::io::Write;
        let path = std::env::temp_dir().join(format!("kh-transcript-test-{}.jsonl", std::process::id()));
        let mut file = File::create(&path).unwrap();
        writeln!(file, "{{\"timestamp\":\"2026-12-02T16:02:42.564Z\",\"data\":\"{}\"}}", "a".repeat(MAX_LINE * 2)).unwrap();
        writeln!(file, "{{\"timestamp\":\"2026-12-02T16:02:43.000Z\"}}").unwrap();
        drop(file);
        let mut reader = BufReader::with_capacity(4096, File::open(&path).unwrap());
        let first = line(&mut reader).unwrap().unwrap();
        assert_eq!(first.len(), MAX_LINE);
        assert_eq!(line_time(&first), Some(1796227362564));
        assert_eq!(line_time(&line(&mut reader).unwrap().unwrap()), Some(1796227363000));
        drop(reader);
        let _ = fs::remove_file(path);
    }
    #[test]
    fn validates_identifiers_and_utc_timestamps() {
        assert!(valid_id("10000000-0000-4000-8000-000000000001"));
        assert!(!valid_id("../../secret"));
        assert_eq!(timestamp("2026-12-02T16:02:42.564Z"), Some(1796227362564));
        assert_eq!(timestamp("2026-12-02T16:02:42+08:00"), None);
    }
}
