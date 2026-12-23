// Local conversation records only. No model requests, credentials or prices.
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { setImmediate: yieldLoop } = require('node:timers/promises');
const { Worker } = require('node:worker_threads');
const FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'total'];
const zero = () => Object.fromEntries(FIELDS.map(key => [key, 0]));
const number = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const at = value => typeof value === 'number' ? value : Date.parse(value || '') || 0;

function counts(backend, value) {
  if (!value || typeof value !== 'object') return null;
  let input, output, cacheRead, cacheWrite, reasoning, total;
  if (backend === 'codex') {
    input = number(value.input_tokens); output = number(value.output_tokens);
    cacheRead = number(value.cached_input_tokens); cacheWrite = number(value.cache_write_input_tokens);
    reasoning = number(value.reasoning_output_tokens); total = number(value.total_tokens);
  } else if (backend === 'claude') {
    input = number(value.input_tokens); output = number(value.output_tokens);
    cacheRead = number(value.cache_read_input_tokens); cacheWrite = number(value.cache_creation_input_tokens);
    reasoning = null;
    if (input != null) input += (cacheRead || 0) + (cacheWrite || 0);
  } else {
    output = number(value.output); cacheRead = number(value.cacheRead); cacheWrite = number(value.cacheWrite);
    reasoning = number(value.reasoning); total = number(value.totalTokens);
    // Pi providers can report cached input separately. The native total is
    // authoritative; derive inclusive input from it instead of adding twice.
    input = total != null && output != null && total >= output ? total - output : number(value.input);
    if (total == null && input != null) input += (cacheRead || 0) + (cacheWrite || 0);
  }
  if (input == null || output == null || !Number.isSafeInteger(input + output)) return null;
  if (total == null) total = input + output;
  if (total !== input + output || (cacheRead || 0) + (cacheWrite || 0) > input || (reasoning || 0) > output) return null;
  return { input, output, cacheRead, cacheWrite, reasoning, total };
}

function add(rows) {
  const result = zero();
  for (const row of rows) for (const key of FIELDS) {
    result[key] = result[key] == null || row[key] == null ? null : result[key] + row[key];
  }
  return result;
}

function subtract(total, baseline) {
  if (!total || !baseline) return null;
  const result = {};
  for (const key of FIELDS) {
    result[key] = total[key] == null || baseline[key] == null ? null : total[key] - baseline[key];
    if (result[key] != null && result[key] < 0) return null;
  }
  return result;
}

// Pi's built-in providers create message.timestamp immediately before the
// request; SessionManager timestamps the entry after message_end. The latter
// may include local event/extension handling, so this is an approximate
// end-to-end request rate, never a pure decode rate. Do not infer a time from
// a user message, a tool event, text length, or an unknown provider adapter.
const PI_TIMED_APIS = new Set(['openai-completions', 'openai-responses', 'openai-codex-responses', 'anthropic-messages']);
function piRequestOutputSpeed(row, owner = null) {
  const m = row?.message;
  if (row?.type !== 'message' || m?.role !== 'assistant' || typeof row.id !== 'string' || !row.id.trim() || !PI_TIMED_APIS.has(m.api) ||
      !['stop', 'toolUse', 'length'].includes(m.stopReason)) return null;
  const start = number(m.timestamp), end = at(row.timestamp), usage = counts('pi', m.usage);
  if (!start || start < 1_000_000_000_000 || !Number.isSafeInteger(end) || end <= start || !usage?.output) return null;
  return { method: 'pi_request_elapsed_v1', outputTokens: usage.output, durationMs: end - start,
    completedAt: end, turnId: owner, messageId: String(row.id) };
}

class UsageAccumulator {
  constructor(backend, { complete = true, maxRequests = 100_000, periods = null } = {}) {
    this.backend = backend; this.complete = complete; this.maxRequests = maxRequests;
    this.requests = new Map(); this.missing = new Map(); this.updatedAt = 0; this.usageUpdatedAt = 0;
    this.turnId = null; this.turnActive = false; this.turnStartedAt = 0; this.turnBaseline = null; this.latest = null; this.total = null;
    this.model = null; this.limited = false; this.inherited = false; this.inheritanceKnown = complete;
    this.turns = new Map();
    this.periods = periods;
    this.periodTotals = { today: 0, month: 0 };
    this.firstCountAt = 0; this.periodUncertainAt = 0;
    this.latestOutputSpeed = null; this.speedObservedAt = 0;
  }

  startTurn(id, timestamp, baseline = null) {
    if (timestamp < this.turnStartedAt || this.turns.has(id)) return;
    this.turnId = id; this.turnActive = true; this.turnStartedAt = timestamp; this.turnBaseline = baseline;
    this.turns.set(id, { turnId: id, startedAt: timestamp, baseline, total: null,
      completedAt: 0, finalMessageAt: 0, finalMessageId: null });
    if (this.turns.size > 1_000) this.turns.delete(this.turns.keys().next().value);
  }

  consume(row, sourceId = null) {
    const timestamp = at(row.timestamp);
    this.updatedAt = Math.max(this.updatedAt, timestamp);
    if (this.backend === 'codex') {
      const p = row.payload || {};
      if (row.type === 'session_meta') { this.inheritanceKnown = true; this.inherited ||= Boolean(p.forked_from_id || p.forkedFromId); }
      if (row.type === 'turn_context') this.model = p.model || this.model;
      const descriptor = this.turns.get(this.turnId);
      if (row.type === 'response_item' && p.type === 'message' && p.role === 'assistant'
        && (!p.phase || p.phase === 'final_answer') && descriptor && timestamp >= descriptor.startedAt) {
        descriptor.finalMessageAt = timestamp; descriptor.finalMessageId = p.id || sourceId;
      }
      if (row.type !== 'event_msg') return;
      if (p.type === 'task_started') {
        this.startTurn(p.turn_id || String(timestamp), timestamp,
          this.total ? { ...this.total } : this.complete && !this.inherited ? zero() : null);
      }
      if (['task_complete', 'turn_aborted', 'turn_cancelled', 'turn_interrupted'].includes(p.type)
        && descriptor && timestamp >= descriptor.startedAt && (!p.turn_id || p.turn_id === this.turnId)) {
        this.turnActive = false; descriptor.completedAt = Math.max(descriptor.completedAt, timestamp);
        descriptor.total = this.total;
        if (p.type === 'task_complete' && p.turn_id === descriptor.turnId) {
          const duration = number(p.duration_ms);
          const first = number(p.time_to_first_token_ms);
          if (duration > 0) {
            descriptor.durationMs = duration;
            if (first !== null && first <= duration) descriptor.firstTokenMs = first;
          }
        }
      }
      if (p.type !== 'token_count') return;
      const total = counts('codex', p.info?.total_token_usage);
      if (!total) return;
      if (timestamp < this.usageUpdatedAt) return;
      // The native snapshot is cumulative. Only its positive change belongs
      // to this timestamp; never sum snapshots or estimate from message text.
      if (this.periods) {
        const previous = this.total;
        const delta = previous ? subtract(total, previous) : this.complete && !this.inherited ? total : null;
        if (!this.firstCountAt && timestamp) this.firstCountAt = timestamp;
        if (!timestamp || (!delta && previous)) this.periodUncertainAt = Math.max(this.periodUncertainAt, timestamp || Number.MAX_SAFE_INTEGER);
        if (delta && timestamp) {
          if (timestamp >= this.periods.todayFrom) this.periodTotals.today += delta.total;
          if (timestamp >= this.periods.monthFrom) this.periodTotals.month += delta.total;
        }
      }
      this.total = total; this.latest = counts('codex', p.info?.last_token_usage);
      if (descriptor) descriptor.total = total;
      // A later native cumulative snapshot covers earlier skipped image or
      // chat rows. They do not make its cumulative counters incomplete.
      this.limited = false;
      this.usageUpdatedAt = Math.max(this.usageUpdatedAt, timestamp);
      return;
    }
    if (this.backend === 'claude' && (row.isSidechain || row.isMeta || row.isCompactSummary === true)) return;
    const message = row.message;
    if (!message) return;
    if (message.role === 'user' || (this.backend === 'claude' && row.type === 'user')) {
      const content = message.content;
      const toolResult = Array.isArray(content) && content.some(part => part.type === 'tool_result');
      const text = typeof content === 'string' ? content : Array.isArray(content) ? content.filter(part => part.type === 'text').map(part => part.text).join('\n') : '';
      if (this.backend === 'claude' && /^\s*\[Request interrupted\b/.test(text)) {
        const interrupted = this.turns.get(this.turnId);
        if (interrupted && timestamp >= interrupted.startedAt) {
          interrupted.completedAt = Math.max(interrupted.completedAt, timestamp);
          this.turnActive = false;
        }
        return;
      }
      const internal = /^\s*(<(command-name|command-message|local-command|system-reminder|task-notification)|\[Request interrupted)/.test(text);
      // User input absorbed during a tool call stays in the same running turn.
      if (!toolResult && !internal && !this.turnActive) {
        this.startTurn(row.uuid || row.id || String(timestamp), timestamp);
      }
      return;
    }
    if (message.role !== 'assistant' && row.type !== 'assistant') return;
    const id = this.backend === 'claude' ? message.id || row.requestId || row.uuid : row.id || message.id;
    const known = id ? this.requests.get(id) : null;
    const owner = known?.turnId ?? this.missing.get(id) ?? this.turnId;
    const descriptor = this.turns.get(owner);
    const content = Array.isArray(message.content) ? message.content : [];
    const lastText = content.findLastIndex(part => part.type === 'text' && part.text?.trim());
    const visibleText = lastText >= 0 || (typeof message.content === 'string' && message.content.trim());
    if (visibleText && descriptor && timestamp >= descriptor.finalMessageAt) {
      descriptor.finalMessageAt = this.backend === 'pi' ? at(message.timestamp) || timestamp : timestamp;
      descriptor.finalMessageId = this.backend === 'claude' && row.uuid ? `${row.uuid}:${Math.max(0, lastText)}` : this.backend === 'pi' ? row.id : null;
      if (this.backend === 'pi') descriptor.finalOutputSpeed = piRequestOutputSpeed(row, owner);
    }
    const stop = message.stop_reason || message.stopReason;
    if (this.backend === 'pi' && timestamp > 0 && timestamp >= this.speedObservedAt) {
      // A later unsupported/failed request clears the old number; it must not
      // masquerade as that request's speed.
      this.speedObservedAt = timestamp;
      this.latestOutputSpeed = piRequestOutputSpeed(row, owner);
    }
    if (stop && !['tool_use', 'toolUse', 'pause_turn'].includes(stop) && descriptor && timestamp >= descriptor.startedAt) {
      descriptor.completedAt = Math.max(descriptor.completedAt, timestamp);
      if (owner === this.turnId) this.turnActive = false;
    }
    if (!id) { this.limited = true; return; }
    const usage = counts(this.backend, message.usage);
    if (!usage) { if (!this.requests.has(id)) { if (this.missing.size < this.maxRequests) this.missing.set(id, owner); else this.limited = true; } return; }
    this.missing.delete(id);
    if (!known && this.requests.size >= this.maxRequests) { this.limited = true; return; }
    // Claude writes the same response in several transcript fragments. Merge
    // its largest observed counters per message, rather than charging twice.
    const merged = known ? Object.fromEntries(FIELDS.map(key => [key,
      usage[key] == null ? known.usage[key] : known.usage[key] == null ? usage[key] : Math.max(usage[key], known.usage[key])])) : usage;
    merged.total = merged.input + merged.output;
    const requestAt = known?.requestAt && timestamp ? Math.min(known.requestAt, timestamp) : known?.requestAt || timestamp;
    this.requests.set(id, { usage: merged, turnId: owner, requestAt });
    if (timestamp >= this.usageUpdatedAt) {
      this.latest = merged;
      this.model = message.model ? String(message.model) : this.model;
    }
    this.usageUpdatedAt = Math.max(this.usageUpdatedAt, timestamp);
  }

  periodSnapshot(rows, total) {
    const range = (name, from) => {
      if (this.backend === 'codex') {
        const missingBaseline = (!this.complete || this.inherited) && (!this.firstCountAt || this.firstCountAt >= from);
        return { total: this.periodTotals[name], partial: Boolean(missingBaseline || this.limited || this.periodUncertainAt >= from) };
      }
      const missingTime = rows.some(row => !row.requestAt);
      return { total: rows.filter(row => row.requestAt >= from).reduce((sum, row) => sum + row.usage.total, 0),
        partial: Boolean(!this.complete || this.limited || this.missing.size || missingTime) };
    };
    return { todayFrom: this.periods.todayFrom, monthFrom: this.periods.monthFrom,
      today: range('today', this.periods.todayFrom), month: range('month', this.periods.monthFrom),
      // A fork's native cumulative snapshot may include the parent's history.
      all: this.backend === 'codex' && (this.inherited || !this.inheritanceKnown) ? null : { total: total.total,
        partial: Boolean(this.limited || this.missing.size || (this.backend !== 'codex' && !this.complete)) } };
  }

  snapshot(historyFrom = 0) {
    const rows = [...this.requests.values()];
    const total = this.backend === 'codex' ? this.total : rows.length ? add(rows.map(row => row.usage)) : null;
    const turnRows = rows.filter(row => row.turnId === this.turnId);
    const turn = this.backend === 'codex' ? subtract(this.total, this.turnBaseline)
      : this.turnId && turnRows.length ? add(turnRows.map(row => row.usage)) : null;
    const byTurn = new Map();
    for (const row of rows) { if (!byTurn.has(row.turnId)) byTurn.set(row.turnId, []); byTurn.get(row.turnId).push(row.usage); }
    const incomplete = new Set(this.missing.values());
    const completedTurns = [...this.turns.values()].filter(row => row.completedAt && row.finalMessageAt && row.completedAt >= historyFrom).map(row => {
      const usage = this.backend === 'codex' ? subtract(row.total, row.baseline)
        : byTurn.has(row.turnId) ? add(byTurn.get(row.turnId)) : null;
      return { turnId: row.turnId, startedAt: row.startedAt, completedAt: row.completedAt,
        finalMessageAt: row.finalMessageAt, finalMessageId: row.finalMessageId, usage,
        ...(row.durationMs ? { durationMs: row.durationMs } : {}),
        ...(row.firstTokenMs != null ? { firstTokenMs: row.firstTokenMs } : {}),
        ...(row.finalOutputSpeed ? { finalOutputSpeed: row.finalOutputSpeed } : {}),
        partial: this.backend !== 'codex' && (!this.complete || this.limited || incomplete.has(row.turnId)) };
    }).filter(row => row.usage).slice(-200);
    const covered = [...this.turns.values()].filter(row => this.backend !== 'codex' || row.baseline);
    const periodStats = this.periods && total ? this.periodSnapshot(rows, total) : undefined;
    return { schemaVersion: 1, backend: this.backend, status: total ? 'ready' : 'unavailable',
      ...(periodStats ? { periods: periodStats } : {}),
      totals: total, turn, latest: this.latest, turnId: this.turnId, turnActive: this.turnActive,
      latestOutputSpeed: this.latestOutputSpeed,
      completedTurns, historyFromAt: this.complete ? 0 : covered[0]?.startedAt || this.updatedAt,
      model: this.model, updatedAt: this.updatedAt, usageUpdatedAt: this.usageUpdatedAt,
      partial: this.limited || this.missing.size > 0 || (this.backend !== 'codex' && !this.complete),
      scope: this.backend === 'claude' ? 'main_session_excludes_subagents' : 'session_records', reason: total ? null : '此对话尚无可读取的 token 用量记录' };
  }
}

let antigravityWorker = null;
let antigravityRequestId = 0;
function readAntigravityUsage(file, options) {
  if (!antigravityWorker) {
    const worker = new Worker(require.resolve('./backends/antigravity-usage-worker'));
    const pending = new Map();
    antigravityWorker = { worker, pending };
    worker.on('message', ({ id, result, error }) => {
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (error) request.reject(new Error(error));
      else request.resolve(result);
      if (!pending.size) worker.unref();
    });
    const failed = error => {
      if (worker === antigravityWorker?.worker) antigravityWorker = null;
      for (const request of pending.values()) request.reject(error);
      pending.clear();
    };
    worker.on('error', failed);
    worker.on('exit', code => failed(new Error('反重力用量读取进程已退出（' + code + '）')));
  }
  const { worker, pending } = antigravityWorker;
  const id = ++antigravityRequestId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.ref();
    worker.postMessage({ id, file, options });
  });
}

class ConversationUsageReader {
  constructor({ chunkBytes = 256 * 1024, tailBytes = 8 * 1024 * 1024, rowBytes = 512 * 1024, maxFiles = 24, maxHistoryBytes = Infinity } = {}) {
    this.chunkBytes = chunkBytes; this.tailBytes = tailBytes; this.rowBytes = rowBytes; this.maxFiles = maxFiles; this.maxHistoryBytes = maxHistoryBytes;
    this.states = new Map(); this.inFlight = new Map();
    this.historyRequests = new Map();
  }

  async read(backend, file, { historyFrom = 0, periods = null, turnActive = null } = {}) {
    if (!['codex', 'claude', 'pi', 'antigravity'].includes(backend) || !file) return { schemaVersion: 1, backend, status: 'unavailable', reason: '暂时找不到此对话的用量记录' };
    const windows = validPeriodStarts(periods) ? periods : null;
    if (backend === 'antigravity') {
      const key = JSON.stringify([backend, file, windows?.todayFrom, windows?.monthFrom, historyFrom, turnActive]);
      const running = this.inFlight.get(key);
      if (running) return running;
      const work = readAntigravityUsage(file, { historyFrom, periods: windows, turnActive });
      this.inFlight.set(key, work);
      try { return await work; } finally { this.inFlight.delete(key); }
    }
    const key = `${backend}:${file}${windows ? `:${windows.todayFrom}:${windows.monthFrom}` : ''}`;
    if (Number.isSafeInteger(historyFrom) && historyFrom > 1_000_000_000_000)
      this.historyRequests.set(key, Math.min(this.historyRequests.get(key) || historyFrom, historyFrom));
    const running = this.inFlight.get(key);
    if (running) return running;
    // Register before the first asynchronous stat. Otherwise two first reads
    // can both scan and advance the same file offset.
    const work = this.readFile(backend, file, key, windows);
    this.inFlight.set(key, work);
    try { return await work; } finally { this.inFlight.delete(key); }
  }

  async readFile(backend, file, key, periods = null) {
    let stat;
    try {
      stat = await fs.stat(file);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        this.states.delete(key);
        return { schemaVersion: 1, backend, status: 'unavailable', reason: '此对话的本地记录已不存在' };
      }
      throw error;
    }
    if (!stat.isFile()) throw new Error('用量来源不是对话文件');
    const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
    let state = this.states.get(key);
    if (!state || stat.size < state.offset || state.identity !== identity) {
      // Per-agent statistics deliberately bound disk work for every backend.
      // The ordinary per-conversation reader keeps its unlimited full scan.
      const boundedStart = Number.isFinite(this.maxHistoryBytes) ? Math.max(0, stat.size - this.maxHistoryBytes) : 0;
      const start = backend === 'codex' ? Math.max(boundedStart, stat.size - this.tailBytes) : boundedStart;
      state = { identity, start, offset: start, pending: Buffer.alloc(0), discard: start > 0,
        accumulator: new UsageAccumulator(backend, { complete: start === 0, periods }) };
      this.states.set(key, state);
      // A tail may omit session_meta. Read only its bounded first line so a
      // fork cannot be mistaken for an independent all-time total.
      if (periods && backend === 'codex' && start > 0) {
        const fd = await fs.open(file, 'r');
        try {
          const buf = Buffer.alloc(Math.min(this.rowBytes, stat.size));
          const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
          const end = buf.indexOf(10, 0);
          if (end >= 0 && end < bytesRead) {
            try {
              const row = JSON.parse(buf.subarray(0, end).toString('utf8'));
              if (row.type === 'session_meta') {
                state.accumulator.inheritanceKnown = true;
                state.accumulator.inherited = Boolean(row.payload?.forked_from_id || row.payload?.forkedFromId);
              }
            } catch { /* no safe all-time baseline */ }
          }
        } finally { await fd.close(); }
      }
    }
    // In-flight scans are never evicted. Only opened statistics panels read
    // files; large history is scanned once asynchronously, then by size growth.
    for (const [old, value] of this.states) {
      if (this.states.size <= this.maxFiles) break;
      if (old !== key && !value.running) { this.states.delete(old); this.historyRequests.delete(old); }
    }
    const work = (async () => {
      let result = await this.scan(file, state, stat.size);
      // Rewind only when the visible history needs an older turn boundary.
      // Subsequent polls still read appended bytes only, even on GB rollouts.
      const earliest = Number.isFinite(this.maxHistoryBytes) ? Math.max(0, stat.size - this.maxHistoryBytes) : 0;
      while (backend === 'codex' && state.start > earliest && this.historyRequests.has(key)
        && result.historyFromAt > this.historyRequests.get(key)) {
        const start = Math.max(earliest, state.start - Math.max(this.tailBytes, stat.size - state.start));
        const inherited = state.accumulator.inherited, inheritanceKnown = state.accumulator.inheritanceKnown;
        state = { identity, start, offset: start, pending: Buffer.alloc(0), discard: start > 0,
          accumulator: new UsageAccumulator(backend, { complete: start === 0, periods }) };
        if (start > 0 && inheritanceKnown) {
          state.accumulator.inherited = inherited;
          state.accumulator.inheritanceKnown = true;
        }
        state.running = work;
        this.states.set(key, state);
        result = await this.scan(file, state, stat.size);
      }
      return state.accumulator.snapshot(this.historyRequests.get(key) || 0);
    })();
    state.running = work;
    try { return await work; } finally { state.running = null; }
  }

  async scan(file, state, target) {
    const fd = await fs.open(file, 'r');
    const scratch = Buffer.alloc(this.chunkBytes);
    try {
      while (state.offset < target) {
        const { bytesRead } = await fd.read(scratch, 0, Math.min(scratch.length, target - state.offset), state.offset);
        if (!bytesRead) break;
        state.offset += bytesRead;
        const data = Buffer.concat([state.pending, scratch.subarray(0, bytesRead)]);
        let from = 0;
        while (true) {
          const end = data.indexOf(10, from);
          if (end < 0) break;
          if (state.discard) state.discard = false;
          else if (end - from > this.rowBytes) state.accumulator.limited = true;
          else {
            try {
              const line = data.subarray(from, end).toString('utf8');
              const row = JSON.parse(line);
              const sourceId = state.accumulator.backend === 'codex' && row.type === 'response_item'
                && row.payload?.type === 'message' && row.payload.role === 'assistant'
                ? row.payload.id || crypto.createHash('sha256').update(line).digest('hex') : null;
              state.accumulator.consume(row, sourceId);
            }
            catch { if (end > from + 1) state.accumulator.limited = true; }
          }
          from = end + 1;
        }
        const rest = data.subarray(from);
        if (state.discard) state.pending = Buffer.alloc(0);
        else if (rest.length > this.rowBytes) {
          state.pending = Buffer.alloc(0); state.discard = true; state.accumulator.limited = true;
        } else state.pending = Buffer.from(rest);
        await yieldLoop();
      }
      return state.accumulator.snapshot();
    } finally { await fd.close(); }
  }
}

function validPeriodStarts(value) {
  const now = Date.now();
  return value && Number.isSafeInteger(value.todayFrom) && Number.isSafeInteger(value.monthFrom)
    && value.monthFrom > 1_000_000_000_000 && value.monthFrom <= value.todayFrom
    && value.todayFrom <= now + 2 * 86_400_000 && value.todayFrom - value.monthFrom <= 32 * 86_400_000;
}

module.exports = { ConversationUsageReader, UsageAccumulator, counts, subtract, piRequestOutputSpeed, validPeriodStarts };
