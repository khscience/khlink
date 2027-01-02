// Computer-wide Token usage dashboard aggregator for mobile/remote clients
// (`usage.dashboard` command). Produces the exact same JSON schema as
// kh-link-desktop's Rust `usage_index.rs` so phone and desktop stay 100%
// consistent, and works even when kh-link-desktop is closed or on macOS.
// Only usage numbers, model names, folder basenames and timestamps are read;
// message text never leaves the transcripts.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: yieldLoop } = require('node:timers/promises');
const { writeFileAtomic } = require('./atomic-file');

const INDEX_VERSION = 3;
const AGENTS = ['codex', 'claude', 'antigravity', 'pi', 'hermes', 'dsh'];
const LIVE_WINDOW_MS = 15 * 60_000;
const SUMMARY_TTL_MS = 45_000;
const READ_BYTES = 512 * 1024;
const MAX_LINE_BYTES = 4 * 1024 * 1024;

function zeroAgg() {
  return { input: 0, cached: 0, output: 0, reasoning: 0, total: 0 };
}

function addAgg(dst, src) {
  dst.input += src.input || 0;
  dst.cached += src.cached || 0;
  dst.output += src.output || 0;
  dst.reasoning += src.reasoning || 0;
  dst.total += src.total || 0;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function parseTs(s) {
  if (typeof s !== 'string' || s.length < 19) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

function addEntry(state, ts, agg) {
  const hour = Math.floor(ts / 3_600_000);
  for (let i = state.entries.length - 1; i >= 0; i--) {
    const e = state.entries[i];
    if (e.hour === hour && e.model === state.model && e.cwd === state.cwd) {
      addAgg(e.agg, agg);
      return;
    }
  }
  state.entries.push({ hour, model: state.model || '', cwd: state.cwd || '', agg: { ...agg } });
}

function codexLine(state, line) {
  if (!line.includes('"token_count"') && !line.includes('"session_meta"') && !line.includes('"turn_context"')) {
    return null;
  }
  let v;
  try { v = JSON.parse(line); } catch { return null; }
  const payload = v?.payload;
  if (!payload || typeof payload !== 'object') return null;
  if (v.type === 'session_meta') {
    if (typeof payload.cwd === 'string') state.cwd = payload.cwd;
    return null;
  }
  if (v.type === 'turn_context') {
    if (typeof payload.model === 'string') state.model = payload.model;
    if (typeof payload.cwd === 'string') state.cwd = payload.cwd;
    return null;
  }
  if (payload.type !== 'token_count') return null;
  if (payload.rate_limits && typeof payload.rate_limits === 'object') {
    const ts = parseTs(v.timestamp);
    if (ts != null && (!state.rate || ts >= state.rate[0])) {
      state.rate = [ts, payload.rate_limits];
    }
  }
  const t = payload.info?.total_token_usage;
  if (!t || typeof t !== 'object') return null;
  const cur = {
    input: num(t.input_tokens),
    cached: num(t.cached_input_tokens),
    output: num(t.output_tokens),
    reasoning: num(t.reasoning_output_tokens),
    total: num(t.total_tokens),
  };
  const p = state.prev || zeroAgg();
  const rawDelta = cur.total >= p.total
    ? {
        input: Math.max(0, cur.input - p.input),
        cached: Math.max(0, cur.cached - p.cached),
        output: Math.max(0, cur.output - p.output),
        reasoning: Math.max(0, cur.reasoning - p.reasoning),
        total: cur.total - p.total,
      }
    : cur;
  state.prev = cur;
  if (rawDelta.total === 0) return null;
  const delta = {
    input: Math.max(0, rawDelta.input - rawDelta.cached),
    cached: rawDelta.cached,
    output: rawDelta.output,
    reasoning: Math.min(rawDelta.output, rawDelta.reasoning),
    total: rawDelta.total,
  };
  const ts = parseTs(v.timestamp);
  if (ts == null) return null;
  addEntry(state, ts, delta);
  return { ts, agg: delta };
}

function claudeLine(state, line) {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
  let v;
  try { v = JSON.parse(line); } catch { return null; }
  if (v?.type !== 'assistant') return null;
  const msg = v.message;
  const usage = msg?.usage;
  if (!usage || typeof usage !== 'object') return null;
  const id = typeof msg.id === 'string' ? msg.id : '';
  if (typeof msg.model === 'string' && msg.model !== '<synthetic>') state.model = msg.model;
  if (typeof v.cwd === 'string') state.cwd = v.cwd;
  const input = num(usage.input_tokens) + num(usage.cache_creation_input_tokens);
  const cached = num(usage.cache_read_input_tokens);
  const output = num(usage.output_tokens);
  const reasoning = Math.min(output, num(usage.output_tokens_details?.thinking_tokens));
  const agg = { input, cached, output, reasoning, total: input + cached + output };
  if (agg.total === 0) return null;
  const ts = parseTs(v.timestamp);
  if (ts == null) return null;

  if (id && id === state.last_id) {
    const prev = state.last_msg_agg || zeroAgg();
    const mi = Math.max(prev.input, agg.input);
    const mc = Math.max(prev.cached, agg.cached);
    const mo = Math.max(prev.output, agg.output);
    const mr = Math.min(mo, Math.max(prev.reasoning, agg.reasoning));
    const merged = { input: mi, cached: mc, output: mo, reasoning: mr, total: mi + mc + mo };
    const delta = {
      input: Math.max(0, merged.input - prev.input),
      cached: Math.max(0, merged.cached - prev.cached),
      output: Math.max(0, merged.output - prev.output),
      reasoning: Math.max(0, merged.reasoning - prev.reasoning),
      total: Math.max(0, merged.total - prev.total),
    };
    state.last_msg_agg = merged;
    if (delta.total === 0) return null;
    const entryTs = state.last_msg_hour ? state.last_msg_hour * 3_600_000 : ts;
    addEntry(state, entryTs, delta);
    return { ts, agg: delta };
  }
  state.last_id = id;
  state.last_msg_agg = agg;
  state.last_msg_hour = Math.floor(ts / 3_600_000);
  addEntry(state, ts, agg);
  return { ts, agg };
}

function projectName(cwd) {
  const trimmed = String(cwd || '').replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/);
  const name = parts[parts.length - 1] || '';
  return name || '（未知目录）';
}

function civilFromDay(day) {
  const z = day + 719468;
  const era = Math.floor((z >= 0 ? z : z - 146096) / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  return [y, m, d];
}

function remEuclid(a, b) {
  return ((a % b) + b) % b;
}

function proratedYesterday(hourMsOfDay, msIntoToday, amount) {
  const curHourMs = Math.floor(msIntoToday / 3_600_000) * 3_600_000;
  if (hourMsOfDay < curHourMs) return amount;
  if (hourMsOfDay === curHourMs) {
    return Math.round(amount * ((msIntoToday % 3_600_000) / 3_600_000));
  }
  return 0;
}

function codexQuotaFromFiles(files) {
  let bestAt = -1;
  let bestRate = null;
  for (const state of Object.values(files || {})) {
    if (Array.isArray(state?.rate) && state.rate.length === 2 && state.rate[0] > bestAt) {
      bestAt = state.rate[0];
      bestRate = state.rate[1];
    }
  }
  if (!bestRate || typeof bestRate !== 'object') return null;
  const out = { at: bestAt, plan: bestRate.plan_type ?? null };
  for (const key of ['primary', 'secondary']) {
    const w = bestRate[key];
    if (!w || typeof w !== 'object') continue;
    const mins = Number(w.window_minutes) || 0;
    const slot = mins > 0 && mins <= 24 * 60 ? 'fiveHour' : 'sevenDay';
    const used = typeof w.used_percent === 'number' && Number.isFinite(w.used_percent) ? w.used_percent : null;
    const resets = typeof w.resets_at === 'number' && Number.isFinite(w.resets_at) ? Math.round(w.resets_at * 1000) : null;
    out[slot] = {
      remainingPercent: used == null ? null : Math.round(Math.max(0, Math.min(100, 100 - used))),
      resetsAt: resets,
      windowMinutes: mins,
    };
  }
  return out;
}

function mergeCodexQuota(rollout, live) {
  if (!rollout && !live) return null;
  if (!rollout) return live;
  if (!live) return rollout;
  const rAt = Number(rollout.at) || 0;
  const lAt = Number(live.at) || 0;
  const [primary, older] = lAt >= rAt ? [live, rollout] : [rollout, live];
  // A window only the older reading has is kept within one plan. Across plans it
  // belongs to another account: a Plus account's 5 hours beside a free one's month.
  const samePlan = !primary.plan || !older.plan || primary.plan === older.plan;
  const fallback = samePlan || (!primary.fiveHour && !primary.sevenDay) ? older : { plan: null };
  return {
    at: Math.max(rAt, lAt),
    plan: primary.plan ?? fallback.plan ?? null,
    fiveHour: primary.fiveHour || fallback.fiveHour || null,
    sevenDay: primary.sevenDay || fallback.sevenDay || null,
  };
}

function normalizeSummaryAgg(r) {
  const rawInput = num(r.input);
  const cached = num(r.cached);
  const output = num(r.output);
  const reasoning = Math.min(output, num(r.reasoning));
  const total = num(r.total);
  const input = cached > 0 && rawInput + output === total && total > 0
    ? Math.max(0, rawInput - cached)
    : rawInput;
  return { input, cached, output, reasoning, total: total > 0 ? total : input + cached + output };
}

function buildDashboard({ files, summary, quotas, liveEvents, range = 'today', tzOffsetMin = 480, now = Date.now(), scanning = false, progress = { done: 0, total: 0 }, computerName = '' }) {
  const tz = tzOffsetMin * 60_000;
  const localDay = (ms) => Math.floor((ms + tz) / 86_400_000);
  const today = localDay(now);
  const localHourOfDay = (hour) => Math.floor(remEuclid(hour * 3_600_000 + tz, 86_400_000) / 3_600_000);
  const rangeStartDay = range === '7d' ? today - 6 : range === '30d' ? today - 29 : range === 'all' ? -Infinity : today;

  const totals = { today: zeroAgg(), '7d': zeroAgg(), '30d': zeroAgg(), all: zeroAgg() };
  const daily = new Map();
  const series = new Map();
  const byAgent = new Map();
  const byProject = new Map();
  const byModel = new Map();
  const comp = zeroAgg();
  let yesterdaySameTime = 0;
  const msIntoToday = remEuclid(now + tz, 86_400_000);

  const rows = [];
  for (const f of Object.values(files || {})) {
    for (const e of f.entries || []) rows.push([f.agent, e]);
  }
  for (const r of summary?.rows || []) {
    const agent = typeof r?.agent === 'string' ? r.agent : '';
    if (!agent || agent === 'codex' || agent === 'claude') continue;
    rows.push([agent, { hour: Number(r.hour) || 0, model: String(r.model || ''), cwd: String(r.cwd || ''), agg: normalizeSummaryAgg(r) }]);
  }

  const seenAgents = new Set();
  for (const [agent, e] of rows) {
    seenAgents.add(agent);
    const start = e.hour * 3_600_000;
    const day = localDay(start);
    let dAgg = daily.get(day);
    if (!dAgg) { dAgg = zeroAgg(); daily.set(day, dAgg); }
    addAgg(dAgg, e.agg);
    addAgg(totals.all, e.agg);
    if (day === today) addAgg(totals.today, e.agg);
    if (day >= today - 6) addAgg(totals['7d'], e.agg);
    if (day >= today - 29) addAgg(totals['30d'], e.agg);
    if (day === today - 1) {
      yesterdaySameTime += proratedYesterday(remEuclid(start + tz, 86_400_000), msIntoToday, e.agg.total);
    }
    if (day < rangeStartDay) continue;
    const bucket = range === '7d' || range === '30d'
      ? day
      : range === 'all'
        ? (() => { const [y, m] = civilFromDay(day); return y * 12 + m - 1; })()
        : localHourOfDay(e.hour);
    const sKey = `${bucket}|${agent}`;
    series.set(sKey, (series.get(sKey) || 0) + e.agg.total);
    byAgent.set(agent, (byAgent.get(agent) || 0) + e.agg.total);

    const pName = projectName(e.cwd);
    let p = byProject.get(pName);
    if (!p) { p = { total: 0, agents: new Map() }; byProject.set(pName, p); }
    p.total += e.agg.total;
    p.agents.set(agent, (p.agents.get(agent) || 0) + e.agg.total);

    const mName = e.model || '（未知模型）';
    let mAgg = byModel.get(mName);
    if (!mAgg) { mAgg = zeroAgg(); byModel.set(mName, mAgg); }
    addAgg(mAgg, e.agg);
    addAgg(comp, e.agg);
  }

  let buckets;
  if (range === '7d') buckets = Array.from({ length: 7 }, (_, i) => today - 6 + i);
  else if (range === '30d') buckets = Array.from({ length: 30 }, (_, i) => today - 29 + i);
  else if (range === 'all') {
    const days = [...daily.keys()];
    const first = days.length ? Math.min(...days) : today;
    const [fy, fm] = civilFromDay(first);
    const [ty, tm] = civilFromDay(today);
    const startM = fy * 12 + fm - 1;
    const endM = ty * 12 + tm - 1;
    buckets = [];
    for (let m = startM; m <= endM; m++) buckets.push(m);
  } else {
    buckets = Array.from({ length: 24 }, (_, i) => i);
  }

  const points = buckets.map((b) => {
    let label;
    if (range === '7d' || range === '30d') {
      const [, m, d] = civilFromDay(b);
      label = `${m}/${d}`;
    } else if (range === 'all') {
      label = `${Math.floor(b / 12)}/${(b % 12) + 1}`;
    } else {
      label = String(b);
    }
    const p = { label };
    for (const a of AGENTS) p[a] = series.get(`${b}|${a}`) || 0;
    return p;
  });

  const nowIndex = range === '7d' ? 6 : range === '30d' ? 29 : range === 'all' ? Math.max(0, points.length - 1) : Math.floor(msIntoToday / 3_600_000);

  const sortedProjects = [...byProject.entries()].sort((a, b) => b[1].total - a[1].total);
  const topProjects = sortedProjects.slice(0, 8).map(([name, info]) => {
    let main = '';
    let best = -1;
    for (const [a, v] of info.agents) if (v > best) { best = v; main = a; }
    return { name, total: info.total, agent: main };
  });
  const otherProjects = sortedProjects.slice(8).reduce((s, [, info]) => s + info.total, 0);

  const sortedModels = [...byModel.entries()].sort((a, b) => b[1].total - a[1].total);
  const heat = Array.from({ length: 365 }, (_, i) => daily.get(today - 364 + i)?.total || 0);

  const liveCutoff = now - 60_000;
  let perMinute = 0;
  const spark = new Array(60).fill(0);
  const runningSet = new Set();
  for (const [ts, agent, tok] of liveEvents || []) {
    if (ts >= liveCutoff) perMinute += tok;
    const age = now - ts;
    if (age >= 0 && age < 300_000) spark[59 - Math.min(59, Math.floor(age / 5_000))] += tok;
    if (age >= 0 && age < 120_000) runningSet.add(agent);
  }
  if (summary?.at && now - summary.at < 5 * 60_000) {
    for (const a of summary.running || []) if (typeof a === 'string') runningSet.add(a);
  }

  const agentTotals = {};
  for (const a of AGENTS) {
    const v = byAgent.get(a) || 0;
    if (v > 0) agentTotals[a] = v;
  }

  return {
    range,
    scanning,
    progress,
    updatedAt: now,
    computerName,
    totals,
    yesterdaySameTime,
    series: points,
    nowIndex,
    projects: topProjects,
    otherProjects,
    models: sortedModels.slice(0, 8).map(([model, agg]) => ({ model, agg })),
    composition: comp,
    heat,
    live: { perMinute, spark, running: [...runningSet].sort() },
    quotas,
    agents: AGENTS.filter((a) => seenAgents.has(a)),
    agentTotals,
  };
}

async function walkJsonl(dir, out) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walkJsonl(p, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
}

/** Nothing new in the file, and the last pass got to its end: an older version stopped for good at a line longer than one read. */
function upToDate(prev, len, mtime, agent) {
  return Boolean(prev) && prev.len === len && prev.mtime === mtime && prev.agent === agent && len - prev.offset < READ_BYTES;
}

async function updateFileIncremental(filePath, agent, prev, liveEvents, liveSince) {
  let stat;
  try { stat = await fsp.stat(filePath); } catch { return null; }
  const len = stat.size;
  const mtime = Math.trunc(stat.mtimeMs);
  if (upToDate(prev, len, mtime, agent)) return prev;
  const state = prev && len >= prev.offset && prev.agent === agent
    ? prev
    : { agent, len: 0, mtime: 0, offset: 0, cwd: '', model: '', prev: zeroAgg(), last_id: '', last_msg_agg: zeroAgg(), last_msg_hour: 0, rate: null, entries: [] };
  const fd = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(READ_BYTES);
    let pos = state.offset || 0;
    // The line that runs past the end of a read. A screenshot makes one of
    // several MB: it is put together across reads, or passed over when it is
    // longer than any usage record, and what follows it still counts.
    let parts = [];
    let held = 0;
    let skipping = false;
    while (pos < len) {
      const { bytesRead } = await fd.read(buf, 0, Math.min(READ_BYTES, len - pos), pos);
      if (bytesRead <= 0) break;
      const data = buf.subarray(0, bytesRead);
      let from = 0;
      for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, from)) {
        if (!skipping && held + end - from <= MAX_LINE_BYTES) {
          const raw = held ? Buffer.concat([...parts, data.subarray(from, end)]) : data.subarray(from, end);
          const line = raw.toString('utf8');
          const hit = agent === 'codex' ? codexLine(state, line) : claudeLine(state, line);
          if (hit && hit.ts >= liveSince) liveEvents.push([hit.ts, agent, hit.agg.total]);
        }
        parts = [];
        held = 0;
        skipping = false;
        from = end + 1;
        // Only complete lines are consumed.
        state.offset = pos + from;
      }
      const rest = bytesRead - from;
      if (held + rest > MAX_LINE_BYTES) {
        skipping = true;
        parts = [];
        held = 0;
      } else if (rest && !skipping) {
        parts.push(Buffer.from(data.subarray(from)));
        held += rest;
      }
      pos += bytesRead;
    }
  } finally {
    await fd.close();
  }
  state.len = len;
  state.mtime = mtime;
  return state;
}

function desktopIndexCandidate() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'khLink', 'usage-index.json');
  }
  return null;
}

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

class UsageDashboardStore {
  constructor({ configDir, codexHome, claudeHome } = {}) {
    this.configDir = configDir || null;
    this.codexHome = codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    this.claudeHome = claudeHome || path.join(os.homedir(), '.claude');
    this.index = { version: INDEX_VERSION, files: {} };
    this.loaded = false;
    this.scannedOnce = false;
    this.scanning = false;
    this.progress = { done: 0, total: 0 };
    this.liveEvents = [];
    this.scanPromise = null;
    this.lastScanAt = 0;
  }

  cacheFile() {
    return this.configDir ? path.join(this.configDir, 'usage-dashboard-index.json') : null;
  }

  loadInitial() {
    if (this.loaded) return;
    this.loaded = true;
    const candidates = [this.cacheFile(), desktopIndexCandidate()].filter(Boolean);
    let best = null;
    let bestMtime = 0;
    for (const file of candidates) {
      try {
        const st = fs.statSync(file);
        if (st.mtimeMs <= bestMtime) continue;
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed?.version === INDEX_VERSION && parsed.files && typeof parsed.files === 'object') {
          best = parsed;
          bestMtime = st.mtimeMs;
        }
      } catch { /* ignore */ }
    }
    if (best) {
      this.index = best;
      this.scannedOnce = Object.keys(best.files).length > 0;
    }
  }

  saveIndex() {
    const file = this.cacheFile();
    if (!file) return;
    try {
      this.index.version = INDEX_VERSION;
      writeFileAtomic(file, JSON.stringify(this.index));
    } catch { /* non-fatal */ }
  }

  async discoverSources() {
    const out = [];
    const codexFiles = [];
    await walkJsonl(path.join(this.codexHome, 'sessions'), codexFiles);
    await walkJsonl(path.join(this.codexHome, 'archived_sessions'), codexFiles);
    for (const f of codexFiles) out.push(['codex', f]);
    const claudeFiles = [];
    await walkJsonl(path.join(this.claudeHome, 'projects'), claudeFiles);
    for (const f of claudeFiles) out.push(['claude', f]);
    return out;
  }

  async scan({ force = false } = {}) {
    this.loadInitial();
    if (this.scanPromise) return this.scanPromise;
    if (!force && this.scannedOnce && Date.now() - this.lastScanAt < 8_000) return;
    this.scanning = true;
    this.scanPromise = (async () => {
      try {
        const sources = await this.discoverSources();
        this.progress = { done: 0, total: sources.length };
        const liveSince = Date.now() - LIVE_WINDOW_MS;
        const seen = new Set();
        let dirty = false;
        for (let i = 0; i < sources.length; i++) {
          const [agent, filePath] = sources[i];
          seen.add(filePath);
          const prev = this.index.files[filePath] || null;
          let st;
          try { st = await fsp.stat(filePath); } catch { continue; }
          if (upToDate(prev, st.size, Math.trunc(st.mtimeMs), agent)) {
            this.progress.done = i + 1;
            continue;
          }
          const live = [];
          const next = await updateFileIncremental(filePath, agent, prev, live, liveSince);
          if (next) {
            this.index.files[filePath] = next;
            dirty = true;
          }
          if (this.scannedOnce && live.length) this.liveEvents.push(...live);
          this.progress.done = i + 1;
          if (i % 8 === 7) await yieldLoop();
        }
        for (const key of Object.keys(this.index.files)) {
          if (!seen.has(key)) {
            delete this.index.files[key];
            dirty = true;
          }
        }
        const cutoff = Date.now() - LIVE_WINDOW_MS;
        this.liveEvents = this.liveEvents.filter(([ts]) => ts >= cutoff);
        this.scannedOnce = true;
        this.lastScanAt = Date.now();
        if (dirty) this.saveIndex();
      } finally {
        this.scanning = false;
        this.scanPromise = null;
      }
    })();
    return this.scanPromise;
  }
}

function liveQuotas(connector, files, summary, now) {
  const configDir = connector?.config?.configFile ? path.dirname(connector.config.configFile) : null;
  const readCfg = (name) => (configDir ? readJsonSafe(path.join(configDir, name)) : null);

  let claude = summary?.claude || null;
  if (!claude) {
    try {
      const state = connector?.claudeUsageState?.(now);
      if (state) {
        const w = (x) => (x ? { remainingPercent: x.remainingPercent ?? null, lastKnownRemainingPercent: x.lastKnownRemainingPercent ?? null, resetsAt: x.resetsAt ?? null, observedAt: x.observedAt ?? null } : null);
        claude = { fiveHour: w(state.fiveHour), sevenDay: w(state.sevenDay), at: now };
      }
    } catch { /* ignore */ }
  }
  if (!claude) {
    const file = readCfg('claude-usage.json');
    if (file) {
      const w = (x) => (x ? { used: x.utilization ?? null, resetsAt: x.resetsAt ?? null, observedAt: x.observedAt ?? null } : null);
      claude = { fiveHour: w(file.fiveHour), sevenDay: w(file.sevenDay), at: file.at ?? null };
    }
  }

  const codex = mergeCodexQuota(codexQuotaFromFiles(files), summary?.codex || null);

  let antigravity = null;
  try {
    const ag = connector?.antigravityUsageState?.();
    if (ag?.groups) antigravity = { groups: ag.groups, observedAt: ag.observedAt ?? null };
  } catch { /* ignore */ }
  if (!antigravity) {
    const file = readCfg('antigravity-usage.json');
    if (file) antigravity = { groups: file.groups || [], observedAt: file.observedAt ?? null };
  }

  let dsh = null;
  const dshFile = readCfg('dsh-balance.json');
  if (dshFile && typeof dshFile.lastBalance === 'number') {
    const today = typeof dshFile.startBalance === 'number' ? Math.max(0, dshFile.startBalance - dshFile.lastBalance) : null;
    dsh = { balance: dshFile.lastBalance, currency: dshFile.currency || 'CNY', today, at: dshFile.lastAt ?? null };
  } else if (connector?.dshBalance && typeof connector.dshBalance.lastBalance === 'number') {
    const b = connector.dshBalance;
    const today = typeof b.startBalance === 'number' ? Math.max(0, b.startBalance - b.lastBalance) : null;
    dsh = { balance: b.lastBalance, currency: b.currency || 'CNY', today, at: b.lastAt ?? null };
  }
  return { claude, codex, antigravity, dsh };
}

const methods = {
  async readUsageDashboard(args = {}) {
    const range = ['today', '7d', '30d', 'all'].includes(args?.range) ? args.range : 'today';
    const tzOffsetMin = Number.isFinite(Number(args?.tzOffsetMin)) ? Math.trunc(Number(args.tzOffsetMin)) : -new Date().getTimezoneOffset();
    const force = Boolean(args?.refresh);
    const configDir = this.config?.configFile ? path.dirname(this.config.configFile) : null;
    this._usageDashboardStore ||= new UsageDashboardStore({ configDir });
    const store = this._usageDashboardStore;

    // Kick off scan; wait up to 2.5s so warm scans return fresh data immediately
    // while a cold 1500-file scan returns progress without timing out the phone.
    const scanWork = store.scan({ force }).catch((err) => this.log?.(err));
    await Promise.race([scanWork, new Promise((r) => setTimeout(r, force ? 5_000 : 2_500))]);

    const now = Date.now();
    let summary = this._usageDashboardSummaryCache?.data || null;
    const summaryFresh = this._usageDashboardSummaryCache && now - this._usageDashboardSummaryCache.at < SUMMARY_TTL_MS;
    if (force || !summaryFresh) {
      try {
        if (typeof this.usageSummary === 'function') {
          summary = await Promise.race([this.usageSummary(now), new Promise((r) => setTimeout(() => r(summary), 2_000))]);
          if (summary) this._usageDashboardSummaryCache = { at: now, data: summary };
        }
      } catch { /* fall back to disk file */ }
    }
    if (!summary && configDir) {
      summary = readJsonSafe(path.join(configDir, 'usage-summary.json'));
    }

    const quotas = liveQuotas(this, store.index.files, summary, now);
    const computerName = this.config?.deviceName || os.hostname() || '';
    return buildDashboard({
      files: store.index.files,
      summary,
      quotas,
      liveEvents: store.liveEvents,
      range,
      tzOffsetMin,
      now,
      scanning: store.scanning && !store.scannedOnce,
      progress: { ...store.progress },
      computerName,
    });
  },
};

function install(Connector) {
  for (const [name, fn] of Object.entries(methods)) {
    if (!Connector.prototype[name]) Connector.prototype[name] = fn;
  }
}

module.exports = {
  install,
  methods,
  UsageDashboardStore,
  codexLine,
  claudeLine,
  buildDashboard,
  proratedYesterday,
  mergeCodexQuota,
  codexQuotaFromFiles,
  projectName,
  normalizeSummaryAgg,
};
