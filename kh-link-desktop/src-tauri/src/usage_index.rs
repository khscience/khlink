//! Token usage dashboard data: every token count Codex and Claude Code wrote
//! on this computer, bucketed by hour, model and project, plus the quota
//! readings the connector already keeps. Only usage numbers, model names and
//! working folders are read; message text never leaves the transcript.
//!
//! The transcripts are large (GBs), so each file is parsed once and then only
//! from where it was last read (they are append-only). The per-file result is
//! kept in %APPDATA%\FengzhuAgentBridge\usage-index.json.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const INDEX_VERSION: u32 = 3;
/// Agents on the usage page, in chart order.
const AGENTS: [&str; 6] = ["codex", "claude", "antigravity", "pi", "hermes", "dsh"];
const LIVE_WINDOW_MS: i64 = 15 * 60_000;
const SCAN_INTERVAL: Duration = Duration::from_secs(8);
/// Thousands of old transcripts never change again. Between full passes only
/// the recently written ones and the folders they live in are looked at.
const FULL_SCAN_MS: i64 = 60_000;
const HOT_FILE_MS: i64 = 6 * 60 * 60_000;
/// The saved index is only a head start: anything missing from it is read again.
const SAVE_INTERVAL_MS: i64 = 60_000;
const IDLE_AFTER_MS: i64 = 90_000;

#[derive(Clone, Copy, Default, Serialize, Deserialize, Debug, PartialEq)]
pub struct Agg {
    pub input: u64,
    pub cached: u64,
    pub output: u64,
    pub reasoning: u64,
    pub total: u64,
}

impl Agg {
    fn add(&mut self, o: &Agg) {
        self.input += o.input;
        self.cached += o.cached;
        self.output += o.output;
        self.reasoning += o.reasoning;
        self.total += o.total;
    }
    fn json(&self) -> Value {
        json!({ "input": self.input, "cached": self.cached, "output": self.output, "reasoning": self.reasoning, "total": self.total })
    }
}

#[derive(Clone, Serialize, Deserialize, Default)]
struct Entry {
    hour: i64,
    model: String,
    cwd: String,
    agg: Agg,
}

#[derive(Clone, Serialize, Deserialize, Default)]
struct FileState {
    agent: String,
    len: u64,
    mtime: u64,
    offset: u64,
    cwd: String,
    model: String,
    prev: Agg,
    last_id: String,
    /// Largest observed usage for `last_id` so multi-fragment Claude streaming
    /// messages emit only the positive delta up to their final output_tokens.
    #[serde(default)]
    last_msg_agg: Agg,
    #[serde(default)]
    last_msg_hour: i64,
    /// Latest Codex rate-limit reading in this file: (timestamp ms, rate_limits).
    #[serde(default)]
    rate: Option<(i64, Value)>,
    entries: Vec<Entry>,
}

#[derive(Clone, Serialize, Deserialize, Default)]
struct Index {
    version: u32,
    files: HashMap<String, FileState>,
}

#[derive(Default)]
struct Runtime {
    index: Index,
    live: Vec<(i64, String, u64)>,
    scanning: bool,
    scanned_once: bool,
    progress: (usize, usize),
    last_request: i64,
    dirty: bool,
    started: bool,
    last_full: i64,
    last_save: i64,
}

static RUNTIME: OnceLock<Mutex<Runtime>> = OnceLock::new();

fn runtime() -> &'static Mutex<Runtime> {
    RUNTIME.get_or_init(|| Mutex::new(Runtime::default()))
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Milliseconds since the epoch for "2026-11-29T03:33:04.571Z" (UTC only).
pub fn parse_ts(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[10] != b'T' {
        return None;
    }
    let num = |a: usize, z: usize| s.get(a..z)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (num(0, 4)?, num(5, 7)?, num(8, 10)?, num(11, 13)?, num(14, 16)?, num(17, 19)?);
    let mut ms = 0;
    if b.len() > 20 && b[19] == b'.' {
        let frac: String = s[20..].chars().take_while(|c| c.is_ascii_digit()).take(3).collect();
        ms = format!("{:0<3}", frac).parse::<i64>().unwrap_or(0);
    }
    // Days from civil (Howard Hinnant).
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = if y2 >= 0 { y2 } else { y2 - 399 } / 400;
    let yoe = y2 - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(((days * 24 + h) * 60 + mi) * 60_000 + se * 1000 + ms)
}

fn add_entry(state: &mut FileState, ts: i64, agg: Agg) {
    let hour = ts.div_euclid(3_600_000);
    if let Some(e) = state.entries.iter_mut().rev().find(|e| e.hour == hour && e.model == state.model && e.cwd == state.cwd) {
        e.agg.add(&agg);
        return;
    }
    state.entries.push(Entry { hour, model: state.model.clone(), cwd: state.cwd.clone(), agg });
}

fn u(v: &Value, k: &str) -> u64 {
    v.get(k).and_then(Value::as_u64).unwrap_or(0)
}

/// One Codex rollout line. Token counts are cumulative per session, so the
/// difference from the previous count is what this step used.
fn codex_line(state: &mut FileState, line: &str) -> Option<(i64, Agg)> {
    if !(line.contains("\"token_count\"") || line.contains("\"session_meta\"") || line.contains("\"turn_context\"")) {
        return None;
    }
    let v: Value = serde_json::from_str(line).ok()?;
    let payload = v.get("payload")?;
    match v.get("type").and_then(Value::as_str) {
        Some("session_meta") => {
            if let Some(c) = payload.get("cwd").and_then(Value::as_str) {
                state.cwd = c.to_string();
            }
            None
        }
        Some("turn_context") => {
            if let Some(m) = payload.get("model").and_then(Value::as_str) {
                state.model = m.to_string();
            }
            if let Some(c) = payload.get("cwd").and_then(Value::as_str) {
                state.cwd = c.to_string();
            }
            None
        }
        _ => {
            if payload.get("type").and_then(Value::as_str) != Some("token_count") {
                return None;
            }
            if let (Some(r), Some(ts)) = (payload.get("rate_limits").filter(|r| r.is_object()), v.get("timestamp").and_then(Value::as_str).and_then(parse_ts)) {
                if state.rate.as_ref().is_none_or(|(t, _)| ts >= *t) {
                    state.rate = Some((ts, r.clone()));
                }
            }
            let t = payload.get("info")?.get("total_token_usage")?;
            let cur = Agg { input: u(t, "input_tokens"), cached: u(t, "cached_input_tokens"), output: u(t, "output_tokens"), reasoning: u(t, "reasoning_output_tokens"), total: u(t, "total_tokens") };
            let p = state.prev;
            // A smaller total means the session was reset (compaction / new count): take it whole.
            let raw_delta = if cur.total >= p.total {
                Agg { input: cur.input.saturating_sub(p.input), cached: cur.cached.saturating_sub(p.cached), output: cur.output.saturating_sub(p.output), reasoning: cur.reasoning.saturating_sub(p.reasoning), total: cur.total - p.total }
            } else {
                cur
            };
            state.prev = cur;
            if raw_delta.total == 0 {
                return None;
            }
            // OpenAI Codex `input_tokens` includes `cached_input_tokens`. Store
            // exclusive fresh input in entries so composition and cache-hit
            // ratios never double-count cached tokens.
            let delta = Agg {
                input: raw_delta.input.saturating_sub(raw_delta.cached),
                cached: raw_delta.cached,
                output: raw_delta.output,
                reasoning: raw_delta.reasoning.min(raw_delta.output),
                total: raw_delta.total,
            };
            let ts = v.get("timestamp").and_then(Value::as_str).and_then(parse_ts)?;
            add_entry(state, ts, delta);
            Some((ts, delta))
        }
    }
}

/// One Claude Code transcript line: an assistant message with its usage. A
/// message streamed in several blocks repeats the same id on adjacent lines,
/// with early blocks carrying partial output_tokens and later blocks carrying
/// the final counts. Merge the maximum observed per-field values and emit only
/// the positive delta so output tokens are neither lost nor double-counted.
fn claude_line(state: &mut FileState, line: &str) -> Option<(i64, Agg)> {
    if !line.contains("\"usage\"") || !line.contains("\"assistant\"") {
        return None;
    }
    let v: Value = serde_json::from_str(line).ok()?;
    if v.get("type").and_then(Value::as_str) != Some("assistant") {
        return None;
    }
    let msg = v.get("message")?;
    let usage = msg.get("usage")?;
    let id = msg.get("id").and_then(Value::as_str).unwrap_or("");
    if let Some(m) = msg.get("model").and_then(Value::as_str) {
        if m != "<synthetic>" {
            state.model = m.to_string();
        }
    }
    if let Some(c) = v.get("cwd").and_then(Value::as_str) {
        state.cwd = c.to_string();
    }
    let input = u(usage, "input_tokens") + u(usage, "cache_creation_input_tokens");
    let cached = u(usage, "cache_read_input_tokens");
    let output = u(usage, "output_tokens");
    let reasoning = usage.get("output_tokens_details").map(|d| u(d, "thinking_tokens")).unwrap_or(0).min(output);
    let agg = Agg { input, cached, output, reasoning, total: input + cached + output };
    if agg.total == 0 {
        return None;
    }
    let ts = v.get("timestamp").and_then(Value::as_str).and_then(parse_ts)?;
    if !id.is_empty() && id == state.last_id {
        let prev = state.last_msg_agg;
        let mi = prev.input.max(agg.input);
        let mc = prev.cached.max(agg.cached);
        let mo = prev.output.max(agg.output);
        let mr = prev.reasoning.max(agg.reasoning).min(mo);
        let merged = Agg { input: mi, cached: mc, output: mo, reasoning: mr, total: mi + mc + mo };
        let delta = Agg {
            input: merged.input.saturating_sub(prev.input),
            cached: merged.cached.saturating_sub(prev.cached),
            output: merged.output.saturating_sub(prev.output),
            reasoning: merged.reasoning.saturating_sub(prev.reasoning),
            total: merged.total.saturating_sub(prev.total),
        };
        state.last_msg_agg = merged;
        if delta.total == 0 {
            return None;
        }
        let entry_ts = if state.last_msg_hour != 0 { state.last_msg_hour * 3_600_000 } else { ts };
        add_entry(state, entry_ts, delta);
        return Some((ts, delta));
    }
    state.last_id = id.to_string();
    state.last_msg_agg = agg;
    state.last_msg_hour = ts.div_euclid(3_600_000);
    add_entry(state, ts, agg);
    Some((ts, agg))
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

const MAX_LINE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
enum BoundedLine {
    Eof,
    Incomplete,
    Complete(usize),
    Oversized(usize),
}

fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    max_bytes: usize,
) -> std::io::Result<BoundedLine> {
    buf.clear();
    let mut total: usize = 0;
    let mut oversized = false;
    loop {
        let available = match reader.fill_buf() {
            Ok(slice) => slice,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        if available.is_empty() {
            return Ok(if total == 0 {
                BoundedLine::Eof
            } else {
                BoundedLine::Incomplete
            });
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let chunk_len = pos + 1;
            if !oversized {
                if buf.len() + chunk_len <= max_bytes {
                    buf.extend_from_slice(&available[..chunk_len]);
                } else {
                    oversized = true;
                    buf.clear();
                }
            }
            reader.consume(chunk_len);
            total += chunk_len;
            return Ok(if oversized {
                BoundedLine::Oversized(total)
            } else {
                BoundedLine::Complete(total)
            });
        }
        let chunk_len = available.len();
        if !oversized {
            if buf.len() + chunk_len <= max_bytes {
                buf.extend_from_slice(available);
            } else {
                oversized = true;
                buf.clear();
            }
        }
        reader.consume(chunk_len);
        total += chunk_len;
    }
}

/// Reads a file from its last offset; only complete lines are consumed.
fn update_file(path: &Path, agent: &str, prev: Option<FileState>, live: &mut Vec<(i64, String, u64)>, live_since: i64) -> Option<FileState> {
    let meta = fs::metadata(path).ok()?;
    let len = meta.len();
    let mtime = mtime_ms(&meta);
    let mut state = match prev {
        Some(s) if s.len == len && s.mtime == mtime => return Some(s),
        Some(s) if len >= s.offset && s.agent == agent => s,
        _ => FileState { agent: agent.to_string(), ..Default::default() },
    };
    let mut file = fs::File::open(path).ok()?;
    file.seek(SeekFrom::Start(state.offset)).ok()?;
    let mut reader = BufReader::with_capacity(1 << 20, file);
    let mut buf = Vec::new();
    loop {
        match read_bounded_line(&mut reader, &mut buf, MAX_LINE_BYTES).ok()? {
            BoundedLine::Eof | BoundedLine::Incomplete => break,
            BoundedLine::Oversized(n) => {
                state.offset += n as u64;
                continue;
            }
            BoundedLine::Complete(n) => {
                state.offset += n as u64;
            }
        }
        let line = String::from_utf8_lossy(&buf);
        let hit = if agent == "codex" { codex_line(&mut state, &line) } else { claude_line(&mut state, &line) };
        if let Some((ts, agg)) = hit {
            if ts >= live_since {
                live.push((ts, agent.to_string(), agg.total));
            }
        }
    }
    state.len = len;
    state.mtime = mtime;
    Some(state)
}

fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let p = e.path();
        match e.file_type() {
            Ok(t) if t.is_dir() => walk(&p, out),
            Ok(t) if t.is_file() && p.extension().and_then(|x| x.to_str()) == Some("jsonl") => out.push(p),
            _ => {}
        }
    }
}

fn sources() -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    let codex = std::env::var("CODEX_HOME").ok().map(PathBuf::from).or_else(|| dirs::home_dir().map(|h| h.join(".codex")));
    if let Some(c) = codex {
        let mut files = Vec::new();
        walk(&c.join("sessions"), &mut files);
        walk(&c.join("archived_sessions"), &mut files);
        out.extend(files.into_iter().map(|f| ("codex".to_string(), f)));
    }
    if let Some(h) = dirs::home_dir() {
        let mut files = Vec::new();
        walk(&h.join(".claude").join("projects"), &mut files);
        out.extend(files.into_iter().map(|f| ("claude".to_string(), f)));
    }
    out
}

/// The files worth checking between full passes: those written lately, plus any
/// new transcript next to them (a new conversation in the same folder).
fn hot_sources(files: &HashMap<String, FileState>, now: i64) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    let mut folders: HashMap<PathBuf, String> = HashMap::new();
    for (key, state) in files {
        if now - (state.mtime as i64) >= HOT_FILE_MS {
            continue;
        }
        let path = PathBuf::from(key);
        if let Some(dir) = path.parent() {
            folders.insert(dir.to_path_buf(), state.agent.clone());
        }
        out.push((state.agent.clone(), path));
    }
    for (dir, agent) in folders {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("jsonl")
                && !files.contains_key(p.to_string_lossy().as_ref())
                && e.file_type().is_ok_and(|t| t.is_file())
            {
                out.push((agent.clone(), p));
            }
        }
    }
    out
}

fn index_path() -> Option<PathBuf> {
    // Kept beside the desktop app, not in the connector folder (its ACL is locked down).
    dirs::data_local_dir().map(|d| d.join("khLink").join("usage-index.json"))
}

fn load_index() -> Index {
    let index = index_path().and_then(|p| fs::read(p).ok()).and_then(|b| serde_json::from_slice::<Index>(&b).ok()).unwrap_or_default();
    if index.version == INDEX_VERSION { index } else { Index { version: INDEX_VERSION, files: HashMap::new() } }
}

fn save_index(index: &Index) {
    let Some(path) = index_path() else { return };
    let bytes = match serde_json::to_vec(index) {
        Ok(b) => b,
        Err(e) => { eprintln!("usage index: cannot serialize: {e}"); return; }
    };
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let tmp = path.with_extension("json.tmp");
    if let Err(e) = fs::write(&tmp, bytes).and_then(|_| fs::rename(&tmp, &path)) {
        eprintln!("usage index: cannot save {}: {e}", path.display());
    }
}

/// One pass over the transcripts; unchanged files cost one metadata call.
/// `full` looks at every file, otherwise only at the recently active ones.
fn scan_once(full: bool) {
    let hot = {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        if rt.scanning {
            return;
        }
        rt.scanning = true;
        let now = now_ms();
        if full || !rt.scanned_once || rt.last_full == 0 || now - rt.last_full >= FULL_SCAN_MS {
            rt.last_full = now;
            None
        } else {
            Some(hot_sources(&rt.index.files, now))
        }
    };
    let full = hot.is_none();
    let files = hot.unwrap_or_else(sources);
    if full {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        rt.progress = (0, files.len());
    }
    let live_since = now_ms() - LIVE_WINDOW_MS;
    let mut seen = HashSet::new();
    for (i, (agent, path)) in files.iter().enumerate() {
        let key = path.to_string_lossy().to_string();
        seen.insert(key.clone());
        let prev = { runtime().lock().unwrap_or_else(|e| e.into_inner()).index.files.get(&key).cloned() };
        let unchanged = prev.as_ref().is_some_and(|s| fs::metadata(path).map(|m| m.len() == s.len && mtime_ms(&m) == s.mtime).unwrap_or(false));
        if unchanged {
            continue;
        }
        let mut live = Vec::new();
        let next = update_file(path, agent, prev, &mut live, live_since);
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(s) = next {
            rt.index.files.insert(key, s);
            rt.dirty = true;
        }
        if rt.scanned_once {
            rt.live.extend(live);
        }
        if full {
            rt.progress = (i + 1, files.len());
        }
    }
    let snapshot = {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        let before = rt.index.files.len();
        if full {
            rt.index.files.retain(|k, _| seen.contains(k));
        }
        if rt.index.files.len() != before {
            rt.dirty = true;
        }
        let cutoff = now_ms() - LIVE_WINDOW_MS;
        rt.live.retain(|(ts, _, _)| *ts >= cutoff);
        rt.scanning = false;
        rt.scanned_once = true;
        if full {
            rt.progress = (files.len(), files.len());
        }
        let now = now_ms();
        if rt.dirty && now - rt.last_save >= SAVE_INTERVAL_MS {
            rt.dirty = false;
            rt.last_save = now;
            rt.index.version = INDEX_VERSION;
            Some(rt.index.clone())
        } else {
            None
        }
    };
    if let Some(index) = snapshot {
        save_index(&index);
    }
}

fn ensure_started() {
    let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
    rt.last_request = now_ms();
    if rt.started {
        return;
    }
    rt.started = true;
    if rt.index.files.is_empty() {
        rt.index = load_index();
    }
    // Files already indexed feed the live chart only with what is new from now on.
    rt.scanned_once = !rt.index.files.is_empty();
    drop(rt);
    std::thread::spawn(|| loop {
        scan_once(false);
        loop {
            std::thread::sleep(SCAN_INTERVAL);
            let last = runtime().lock().unwrap_or_else(|e| e.into_inner()).last_request;
            if now_ms() - last < IDLE_AFTER_MS {
                break;
            }
        }
    });
}

fn project_name(cwd: &str) -> String {
    let trimmed = cwd.trim_end_matches(['\\', '/']);
    let name = trimmed.rsplit(['\\', '/']).next().unwrap_or("");
    if name.is_empty() { "（未知目录）".to_string() } else { name.to_string() }
}

fn read_json(name: &str) -> Option<Value> {
    let path = dirs::config_dir()?.join("FengzhuAgentBridge").join(name);
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// Quota readings the connector keeps: Claude's 5-hour / weekly windows,
/// Antigravity's per-model windows and the DeepSeek balance.
/// Codex (GPT) windows from the newest rate-limit reading in any session:
/// each window is sorted into 5-hour or weekly by its length.
fn codex_quota(files: &HashMap<String, FileState>) -> Value {
    let Some((at, r)) = files.values().filter_map(|f| f.rate.as_ref()).max_by_key(|(t, _)| *t) else { return Value::Null };
    let mut out = json!({ "at": at, "plan": r.get("plan_type") });
    for key in ["primary", "secondary"] {
        let Some(w) = r.get(key).filter(|w| w.is_object()) else { continue };
        let minutes = w.get("window_minutes").and_then(Value::as_i64).unwrap_or(0);
        let slot = if minutes > 0 && minutes <= 24 * 60 { "fiveHour" } else { "sevenDay" };
        let used = w.get("used_percent").and_then(Value::as_f64);
        let resets = w.get("resets_at").and_then(Value::as_i64).map(|s| s * 1000);
        out[slot] = json!({ "remainingPercent": used.map(|u| (100.0 - u).clamp(0.0, 100.0).round()), "resetsAt": resets, "windowMinutes": minutes });
    }
    out
}

fn merge_codex_quota(rollout: Value, summary: &Option<Value>) -> Value {
    let live = summary.as_ref().and_then(|s| s.get("codex")).filter(|c| c.is_object()).cloned();
    match (rollout.is_object(), live) {
        (false, None) => Value::Null,
        (false, Some(l)) => l,
        (true, None) => rollout,
        (true, Some(l)) => {
            let r_at = rollout.get("at").and_then(Value::as_i64).unwrap_or(0);
            let l_at = l.get("at").and_then(Value::as_i64).unwrap_or(0);
            let (primary, fallback) = if l_at >= r_at { (&l, &rollout) } else { (&rollout, &l) };
            let pick = |k: &str| {
                let p = primary.get(k).filter(|v| v.is_object());
                p.or_else(|| fallback.get(k).filter(|v| v.is_object())).cloned().unwrap_or(Value::Null)
            };
            let plan = primary.get("plan").filter(|v| !v.is_null()).or_else(|| fallback.get("plan")).cloned().unwrap_or(Value::Null);
            json!({
                "at": r_at.max(l_at),
                "plan": plan,
                "fiveHour": pick("fiveHour"),
                "sevenDay": pick("sevenDay"),
            })
        }
    }
}

fn quotas(files: &HashMap<String, FileState>, summary: &Option<Value>) -> Value {
    // The connector's live reading (usage-summary.json, connector 0.3.24+) wins over the older cache file.
    let live = summary.as_ref().and_then(|s| s.get("claude")).filter(|c| c.is_object()).map(|c| {
        let w = |k: &str| c.get(k).filter(|x| x.is_object()).map(|x| json!({ "remainingPercent": x.get("remainingPercent"), "lastKnownRemainingPercent": x.get("lastKnownRemainingPercent"), "resetsAt": x.get("resetsAt"), "observedAt": x.get("observedAt") })).unwrap_or(Value::Null);
        json!({ "fiveHour": w("fiveHour"), "sevenDay": w("sevenDay"), "at": c.get("at") })
    });
    let claude = live.or_else(|| read_json("claude-usage.json").map(|c| {
        let w = |k: &str| c.get(k).map(|x| json!({ "used": x.get("utilization"), "resetsAt": x.get("resetsAt"), "observedAt": x.get("observedAt") })).unwrap_or(Value::Null);
        json!({ "fiveHour": w("fiveHour"), "sevenDay": w("sevenDay"), "at": c.get("at") })
    }));
    let codex = merge_codex_quota(codex_quota(files), summary);
    let antigravity = read_json("antigravity-usage.json").map(|a| json!({ "groups": a.get("groups").cloned().unwrap_or(json!([])), "observedAt": a.get("observedAt") }));
    let dsh = read_json("dsh-balance.json").map(|d| {
        let last = d.get("lastBalance").and_then(Value::as_f64);
        let start = d.get("startBalance").and_then(Value::as_f64);
        json!({ "balance": last, "currency": d.get("currency"), "today": match (start, last) { (Some(s), Some(l)) => json!((s - l).max(0.0)), _ => Value::Null }, "at": d.get("lastAt") })
    });
    json!({ "claude": claude, "codex": codex, "antigravity": antigravity, "dsh": dsh })
}

/// Normalizes one connector summary row so `input` is always exclusive of
/// `cached`, even if written by an older connector (0.3.24) that passed
/// inclusive input from `conversation-usage.js`.
fn normalize_summary_agg(r: &Value) -> Agg {
    let raw_input = u(r, "input");
    let cached = u(r, "cached");
    let output = u(r, "output");
    let reasoning = u(r, "reasoning").min(output);
    let total = u(r, "total");
    let input = if cached > 0 && raw_input + output == total && total > 0 {
        raw_input.saturating_sub(cached)
    } else {
        raw_input
    };
    let final_total = if total > 0 { total } else { input + cached + output };
    Agg { input, cached, output, reasoning, total: final_total }
}

/// Prorated share of a yesterday hourly bucket that falls before `ms_into_today`.
fn prorated_yesterday(hour_ms_of_day: i64, ms_into_today: i64, amount: u64) -> u64 {
    let cur_hour_ms = (ms_into_today / 3_600_000) * 3_600_000;
    if hour_ms_of_day < cur_hour_ms {
        amount
    } else if hour_ms_of_day == cur_hour_ms {
        let frac = (ms_into_today % 3_600_000) as f64 / 3_600_000.0;
        (amount as f64 * frac).round() as u64
    } else {
        0
    }
}

/// Everything the usage page draws. `tz_offset_min` is the local offset from
/// UTC (east positive), so days and hours follow the user's clock.
pub fn dashboard(range: &str, tz_offset_min: i64) -> Value {
    ensure_started();
    let rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
    let now = now_ms();
    let tz = tz_offset_min * 60_000;
    let local_day = |ms: i64| (ms + tz).div_euclid(86_400_000);
    let today = local_day(now);
    let local_hour_of_day = |hour: i64| ((hour * 3_600_000 + tz).rem_euclid(86_400_000) / 3_600_000) as usize;
    let range_start_day = match range { "7d" => today - 6, "30d" => today - 29, "all" => i64::MIN, _ => today };

    let mut totals: BTreeMap<&str, Agg> = BTreeMap::new();
    let mut daily: BTreeMap<i64, Agg> = BTreeMap::new();
    let mut series: BTreeMap<(i64, String), u64> = BTreeMap::new();
    let mut by_agent: HashMap<String, u64> = HashMap::new();
    let mut by_project: HashMap<String, (u64, HashMap<String, u64>)> = HashMap::new();
    let mut by_model: HashMap<String, Agg> = HashMap::new();
    let mut comp = Agg::default();
    let mut yesterday_same_time = 0u64;
    let ms_into_today = (now + tz).rem_euclid(86_400_000);

    let summary = read_json("usage-summary.json");
    let mut rows: Vec<(String, Entry)> = rt.index.files.values().flat_map(|f| f.entries.iter().map(move |e| (f.agent.clone(), e.clone()))).collect();
    for r in summary.as_ref().and_then(|s| s.get("rows")).and_then(Value::as_array).into_iter().flatten() {
        let agent = r.get("agent").and_then(Value::as_str).unwrap_or("").to_string();
        if agent.is_empty() || agent == "codex" || agent == "claude" { continue; }
        let agg = normalize_summary_agg(r);
        let hour = r.get("hour").and_then(Value::as_i64).unwrap_or(0);
        rows.push((agent, Entry { hour, model: r.get("model").and_then(Value::as_str).unwrap_or("").to_string(), cwd: r.get("cwd").and_then(Value::as_str).unwrap_or("").to_string(), agg }));
    }
    for (agent, e) in &rows {
        {
            let start = e.hour * 3_600_000;
            let day = local_day(start);
            daily.entry(day).or_default().add(&e.agg);
            totals.entry("all").or_default().add(&e.agg);
            if day == today { totals.entry("today").or_default().add(&e.agg); }
            if day >= today - 6 { totals.entry("7d").or_default().add(&e.agg); }
            if day >= today - 29 { totals.entry("30d").or_default().add(&e.agg); }
            if day == today - 1 {
                yesterday_same_time += prorated_yesterday((start + tz).rem_euclid(86_400_000), ms_into_today, e.agg.total);
            }
            if day < range_start_day { continue; }
            // Chart buckets: hours today, days for 7/30 days, months for all.
            let bucket = match range {
                "7d" | "30d" => day,
                "all" => { let (y, m) = civil(day); y * 12 + m - 1 }
                _ => local_hour_of_day(e.hour) as i64,
            };
            *series.entry((bucket, agent.clone())).or_default() += e.agg.total;
            *by_agent.entry(agent.clone()).or_default() += e.agg.total;
            let p = by_project.entry(project_name(&e.cwd)).or_default();
            p.0 += e.agg.total;
            *p.1.entry(agent.clone()).or_default() += e.agg.total;
            by_model.entry(if e.model.is_empty() { "（未知模型）".into() } else { e.model.clone() }).or_default().add(&e.agg);
            comp.add(&e.agg);
        }
    }

    let buckets: Vec<i64> = match range {
        "7d" => (today - 6..=today).collect(),
        "30d" => (today - 29..=today).collect(),
        "all" => {
            let first = daily.keys().next().copied().unwrap_or(today);
            let (fy, fm) = civil(first);
            let (ty, tm) = civil(today);
            (fy * 12 + fm - 1..=ty * 12 + tm - 1).collect()
        }
        _ => (0..24).collect(),
    };
    let points: Vec<Value> = buckets.iter().map(|b| {
        let label = match range {
            "7d" | "30d" => { let (_, m) = civil(*b); format!("{}/{}", m, day_of_month(*b)) }
            "all" => format!("{}/{}", b / 12, b % 12 + 1),
            _ => format!("{}", b),
        };
        let mut p = json!({ "label": label });
        for a in AGENTS { p[a] = json!(series.get(&(*b, a.to_string())).copied().unwrap_or(0)); }
        p
    }).collect();
    let now_index = match range { "7d" => 6, "30d" => 29, "all" => points.len().saturating_sub(1), _ => ((now + tz).rem_euclid(86_400_000) / 3_600_000) as usize };

    let mut projects: Vec<(String, u64, HashMap<String, u64>)> = by_project.into_iter().map(|(k, (t, a))| (k, t, a)).collect();
    projects.sort_by(|a, b| b.1.cmp(&a.1));
    let top_projects: Vec<Value> = projects.iter().take(8).map(|(n, t, a)| {
        let main = a.iter().max_by_key(|x| x.1).map(|x| x.0.clone()).unwrap_or_default();
        json!({ "name": n, "total": t, "agent": main })
    }).collect();
    let other: u64 = projects.iter().skip(8).map(|p| p.1).sum();
    let mut models: Vec<(String, Agg)> = by_model.into_iter().collect();
    models.sort_by(|a, b| b.1.total.cmp(&a.1.total));

    let heat: Vec<Value> = (today - 364..=today).map(|d| json!(daily.get(&d).map(|a| a.total).unwrap_or(0))).collect();
    let live_cutoff = now - 60_000;
    let per_minute: u64 = rt.live.iter().filter(|(ts, _, _)| *ts >= live_cutoff).map(|x| x.2).sum();
    let mut spark = vec![0u64; 60];
    for (ts, _, t) in &rt.live {
        let age = now - ts;
        if (0..300_000).contains(&age) {
            spark[59 - (age / 5_000).min(59) as usize] += t;
        }
    }
    let running: Vec<String> = {
        let mut a: Vec<String> = rt.live.iter().filter(|(ts, _, _)| now - ts < 120_000).map(|x| x.1.clone()).collect();
        if let Some(s_at) = summary.as_ref().and_then(|s| s.get("at")).and_then(Value::as_i64) {
            if now - s_at < 5 * 60_000 {
                for r in summary.as_ref().and_then(|s| s.get("running")).and_then(Value::as_array).into_iter().flatten() {
                    if let Some(name) = r.as_str() { a.push(name.to_string()); }
                }
            }
        }
        a.sort();
        a.dedup();
        a
    };
    let mut agent_totals = serde_json::Map::new();
    for a in AGENTS {
        let v = by_agent.get(a).copied().unwrap_or(0);
        if v > 0 { agent_totals.insert(a.to_string(), json!(v)); }
    }

    json!({
        "range": range,
        "scanning": rt.scanning && !rt.scanned_once,
        "progress": { "done": rt.progress.0, "total": rt.progress.1 },
        "updatedAt": now,
        "totals": { "today": totals.get("today").copied().unwrap_or_default().json(), "7d": totals.get("7d").copied().unwrap_or_default().json(), "30d": totals.get("30d").copied().unwrap_or_default().json(), "all": totals.get("all").copied().unwrap_or_default().json() },
        "yesterdaySameTime": yesterday_same_time,
        "series": points,
        "nowIndex": now_index,
        "projects": top_projects,
        "otherProjects": other,
        "models": models.iter().take(8).map(|(m, a)| json!({ "model": m, "agg": a.json() })).collect::<Vec<_>>(),
        "composition": comp.json(),
        "heat": heat,
        "live": { "perMinute": per_minute, "spark": spark, "running": running },
        "quotas": quotas(&rt.index.files, &summary),
        "agents": AGENTS.iter().filter(|a| rows.iter().any(|(x, _)| x == *a)).collect::<Vec<_>>(),
        "agentTotals": agent_totals,
    })
}

/// (year, month) of a day number since 1970-01-01.
fn civil(day: i64) -> (i64, i64) {
    let z = day + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + if m <= 2 { 1 } else { 0 }, m)
}

fn day_of_month(day: i64) -> i64 {
    let z = day + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    doy - (153 * mp + 2) / 5 + 1
}

#[tauri::command]
pub async fn token_dashboard(range: String, tz_offset_min: i64, refresh: Option<bool>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ensure_started();
        if refresh == Some(true) {
            let busy = runtime().lock().unwrap_or_else(|e| e.into_inner()).scanning;
            if !busy {
                scan_once(true);
            }
        }
        dashboard(&range, tz_offset_min)
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_utc_timestamps() {
        assert_eq!(parse_ts("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_ts("2026-11-29T03:33:04.571Z"), Some(1_795_923_184_571));
        assert_eq!(civil(20_421), (2025, 11));
        assert_eq!(day_of_month(20_421), 29);
    }

    #[test]
    fn codex_counts_the_difference_between_cumulative_totals() {
        let mut s = FileState { agent: "codex".into(), ..Default::default() };
        codex_line(&mut s, r#"{"timestamp":"2026-11-29T03:00:00Z","type":"session_meta","payload":{"cwd":"I:\\a\\proj"}}"#);
        codex_line(&mut s, r#"{"timestamp":"2026-11-29T03:00:01Z","type":"turn_context","payload":{"model":"gpt-x"}}"#);
        let tc = |t: u64| format!(r#"{{"timestamp":"2026-11-29T03:10:00Z","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":{t},"cached_input_tokens":0,"output_tokens":10,"reasoning_output_tokens":0,"total_tokens":{}}}}}}}}}"#, t + 10);
        assert_eq!(codex_line(&mut s, &tc(100)).unwrap().1.total, 110);
        assert!(codex_line(&mut s, &tc(100)).is_none(), "a repeated count adds nothing");
        assert_eq!(codex_line(&mut s, &tc(300)).unwrap().1.total, 200);
        assert_eq!(s.entries.len(), 1);
        assert_eq!(s.entries[0].agg.total, 310);
        assert_eq!(s.entries[0].model, "gpt-x");
        assert_eq!(project_name(&s.entries[0].cwd), "proj");
    }

    #[test]
    fn codex_rate_limits_become_the_gpt_quota() {
        let mut s = FileState { agent: "codex".into(), ..Default::default() };
        let line = r#"{"timestamp":"2026-11-29T03:34:29.025Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"primary":{"used_percent":93,"window_minutes":10080,"resets_at":1795941909},"secondary":{"used_percent":40,"window_minutes":300,"resets_at":1795930000},"plan_type":"prolite"}}}"#;
        codex_line(&mut s, line);
        let mut files = HashMap::new();
        files.insert("a".to_string(), s);
        let q = codex_quota(&files);
        assert_eq!(q["sevenDay"]["remainingPercent"], 7.0);
        assert_eq!(q["sevenDay"]["resetsAt"], 1_795_941_909_000i64);
        assert_eq!(q["fiveHour"]["remainingPercent"], 60.0);
        assert_eq!(q["plan"], "prolite");
    }

    #[test]
    fn claude_counts_each_message_once_and_keeps_final_output_tokens() {
        let mut s = FileState { agent: "claude".into(), ..Default::default() };
        let frag1 = r#"{"type":"assistant","timestamp":"2026-11-29T03:34:41.088Z","cwd":"J:\\mov","message":{"id":"msg_1","model":"claude-x","usage":{"input_tokens":2,"cache_creation_input_tokens":100,"cache_read_input_tokens":50,"output_tokens":4,"output_tokens_details":{"thinking_tokens":2}}}}"#;
        let frag2 = r#"{"type":"assistant","timestamp":"2026-11-29T03:34:45.088Z","cwd":"J:\\mov","message":{"id":"msg_1","model":"claude-x","usage":{"input_tokens":2,"cache_creation_input_tokens":100,"cache_read_input_tokens":50,"output_tokens":120,"output_tokens_details":{"thinking_tokens":30}}}}"#;
        let a = claude_line(&mut s, frag1).unwrap().1;
        assert_eq!((a.input, a.cached, a.output, a.reasoning, a.total), (102, 50, 4, 2, 156));
        let delta = claude_line(&mut s, frag2).unwrap().1;
        assert_eq!((delta.input, delta.cached, delta.output, delta.reasoning, delta.total), (0, 0, 116, 28, 116));
        assert!(claude_line(&mut s, frag2).is_none(), "identical repeat adds nothing");
        assert_eq!(s.entries.len(), 1);
        assert_eq!(s.entries[0].agg, Agg { input: 102, cached: 50, output: 120, reasoning: 30, total: 272 });
        assert_eq!(s.model, "claude-x");
    }

    #[test]
    fn codex_subtracts_cached_from_fresh_input() {
        let mut s = FileState { agent: "codex".into(), ..Default::default() };
        let line1 = r#"{"timestamp":"2026-11-29T03:10:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1000,"cached_input_tokens":900,"output_tokens":50,"reasoning_output_tokens":20,"total_tokens":1050}}}}"#;
        let line2 = r#"{"timestamp":"2026-11-29T03:12:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":2500,"cached_input_tokens":2300,"output_tokens":150,"reasoning_output_tokens":60,"total_tokens":2650}}}}"#;
        let d1 = codex_line(&mut s, line1).unwrap().1;
        assert_eq!(d1, Agg { input: 100, cached: 900, output: 50, reasoning: 20, total: 1050 });
        let d2 = codex_line(&mut s, line2).unwrap().1;
        assert_eq!(d2, Agg { input: 100, cached: 1400, output: 100, reasoning: 40, total: 1600 });
        assert_eq!(s.entries[0].agg, Agg { input: 200, cached: 2300, output: 150, reasoning: 60, total: 2650 });
    }

    #[test]
    fn an_outdated_claude_reading_reaches_the_page() {
        let summary = Some(json!({ "claude": { "at": 1, "sevenDay": { "remainingPercent": null, "lastKnownRemainingPercent": 34 } } }));
        let q = quotas(&HashMap::new(), &summary);
        assert!(q["claude"]["sevenDay"]["remainingPercent"].is_null());
        assert_eq!(q["claude"]["sevenDay"]["lastKnownRemainingPercent"], 34);
    }

    #[test]
    fn prorates_yesterday_same_time_and_merges_codex_quota() {
        assert_eq!(prorated_yesterday(10 * 3_600_000, 15 * 3_600_000 + 1_800_000, 1000), 1000);
        assert_eq!(prorated_yesterday(15 * 3_600_000, 15 * 3_600_000 + 1_800_000, 1000), 500);
        assert_eq!(prorated_yesterday(16 * 3_600_000, 15 * 3_600_000 + 1_800_000, 1000), 0);

        let rollout = json!({ "at": 100, "plan": "pro", "sevenDay": { "remainingPercent": 7.0 } });
        let summary = Some(json!({ "codex": { "at": 200, "plan": "pro", "fiveHour": { "remainingPercent": 88.0 } } }));
        let merged = merge_codex_quota(rollout, &summary);
        assert_eq!(merged["fiveHour"]["remainingPercent"], 88.0);
        assert_eq!(merged["sevenDay"]["remainingPercent"], 7.0);
        assert_eq!(merged["at"], 200);
    }

    #[test]
    fn normalize_summary_row_handles_inclusive_and_exclusive_input() {
        let inclusive = json!({ "input": 1000, "cached": 900, "output": 50, "reasoning": 10, "total": 1050 });
        assert_eq!(normalize_summary_agg(&inclusive), Agg { input: 100, cached: 900, output: 50, reasoning: 10, total: 1050 });
        let exclusive = json!({ "input": 100, "cached": 900, "output": 50, "reasoning": 10, "total": 1050 });
        assert_eq!(normalize_summary_agg(&exclusive), Agg { input: 100, cached: 900, output: 50, reasoning: 10, total: 1050 });
    }

    #[test]
    fn bounded_line_reader_discards_oversized_lines_and_keeps_parsing() {
        let mut payload = Vec::new();
        let line1 = b"first-line\n";
        let oversized = format!("{}\n", "x".repeat(512));
        let line3 = b"third-line\n";
        let partial = b"incomplete-tail";
        payload.extend_from_slice(line1);
        payload.extend_from_slice(oversized.as_bytes());
        payload.extend_from_slice(line3);
        payload.extend_from_slice(partial);

        let mut reader = BufReader::with_capacity(64, std::io::Cursor::new(payload));
        let mut buf = Vec::new();

        assert_eq!(read_bounded_line(&mut reader, &mut buf, 128).unwrap(), BoundedLine::Complete(line1.len()));
        assert_eq!(buf, line1);

        assert_eq!(read_bounded_line(&mut reader, &mut buf, 128).unwrap(), BoundedLine::Oversized(oversized.len()));
        assert!(buf.len() <= 128);

        assert_eq!(read_bounded_line(&mut reader, &mut buf, 128).unwrap(), BoundedLine::Complete(line3.len()));
        assert_eq!(buf, line3);

        assert_eq!(read_bounded_line(&mut reader, &mut buf, 128).unwrap(), BoundedLine::Incomplete);
        assert_eq!(read_bounded_line(&mut reader, &mut buf, 128).unwrap(), BoundedLine::Eof);
    }

    #[test]
    fn update_file_skips_oversized_line_and_reads_following_usage() {
        let dir = std::env::temp_dir().join(format!("khlink-usage-oversized-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("rollout.jsonl");
        let big = format!(r#"{{"type":"user","blob":"{}"}}"#, "A".repeat(MAX_LINE_BYTES + 1024));
        let good = r#"{"timestamp":"2026-11-29T03:10:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":120,"cached_input_tokens":20,"output_tokens":30,"reasoning_output_tokens":0,"total_tokens":150}}}}"#;
        fs::write(&path, format!("{big}\n{good}\n{{\"partial\":true")).unwrap();

        let mut live = Vec::new();
        let state = update_file(&path, "codex", None, &mut live, 0).unwrap();
        assert_eq!(state.entries.len(), 1);
        assert_eq!(state.entries[0].agg.total, 150);
        assert_eq!(state.offset, (big.len() + 1 + good.len() + 1) as u64);

        let mut index = Index { version: INDEX_VERSION, files: HashMap::new() };
        index.files.insert("k".into(), state);
        let cloned = index.clone();
        assert_eq!(serde_json::to_vec(&index).unwrap(), serde_json::to_vec(&cloned).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn between_full_passes_only_recent_files_and_their_new_neighbours_are_checked() {
        let dir = std::env::temp_dir().join(format!("khlink-usage-hot-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (active, quiet) = (dir.join("active"), dir.join("quiet"));
        fs::create_dir_all(&active).unwrap();
        fs::create_dir_all(&quiet).unwrap();
        for f in [active.join("now.jsonl"), active.join("old.jsonl"), active.join("new.jsonl"), active.join("note.txt"), quiet.join("old.jsonl")] {
            fs::write(f, "").unwrap();
        }
        let now = now_ms();
        let known = |p: PathBuf, age: i64| (p.to_string_lossy().to_string(), FileState { agent: "claude".into(), mtime: (now - age) as u64, ..Default::default() });
        let files: HashMap<String, FileState> = [
            known(active.join("now.jsonl"), 1000),
            known(active.join("old.jsonl"), HOT_FILE_MS + 1000),
            known(quiet.join("old.jsonl"), HOT_FILE_MS + 1000),
        ].into_iter().collect();
        let mut got: Vec<_> = hot_sources(&files, now).into_iter().map(|(a, p)| (a, p.file_name().unwrap().to_string_lossy().to_string())).collect();
        got.sort();
        assert_eq!(got, vec![("claude".to_string(), "new.jsonl".to_string()), ("claude".to_string(), "now.jsonl".to_string())]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore]
    fn real_scan_on_this_computer() {
        let t = std::time::Instant::now();
        scan_once(true);
        println!("scan {:?} files {}", t.elapsed(), runtime().lock().unwrap().index.files.len());
        let t = std::time::Instant::now();
        scan_once(true);
        println!("full again {:?}", t.elapsed());
        let t = std::time::Instant::now();
        scan_once(false);
        println!("recent only {:?}", t.elapsed());
        if let Ok(dir) = std::env::var("KH_USAGE_DUMP") {
            for r in ["today", "7d", "30d", "all"] {
                let _ = &dir;
                println!("DUMP {r} {}", dashboard(r, 480));
            }
        }

    }
}
