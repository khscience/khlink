// Token use of the agents the desktop console cannot read by itself, for its
// Token 用量 page (2026-11-29): Pi, Antigravity and DeepSeek Harness (their
// completed turns, from the same readers as the phone's 对话 Token 用量),
// Hermes (the per-turn usage the connector records), plus live Claude and
// Codex quotas and active running agents. Written every few minutes to
// usage-summary.json beside config.json; only numbers, model names, folders
// and times go in it, never message text.
// Installed onto Connector.prototype.

const path = require('node:path');
const { writeFileAtomic } = require('./atomic-file');

const INTERVAL_MS = 3 * 60_000;
const FIRST_MS = 15_000;
const KEEP_MS = 400 * 86_400_000;

/**
 * Adds one turn into hour buckets keyed "hour|agent|model|cwd".
 * Normalizes `input` to ALWAYS be exclusive of `cached` (fresh uncached input
 * + cache writes), whether the caller passes inclusive input (from
 * conversation-usage.js / dshConversation) or already-exclusive input.
 */
function addTurn(buckets, agent, at, usage, cwd, model) {
  if (!at || !usage || typeof usage !== 'object') return;
  const rawInput = Math.max(0, Number(usage.input) || 0);
  const cached = Math.max(0, Number(usage.cacheRead ?? usage.cached) || 0);
  const output = Math.max(0, Number(usage.output) || 0);
  const reasoning = Math.min(output, Math.max(0, Number(usage.reasoning) || 0));
  const explicitTotal = Number(usage.total);
  const total = Number.isFinite(explicitTotal) && explicitTotal > 0 ? explicitTotal : rawInput + output;
  if (!total) return;

  // Detect inclusive vs exclusive `input`:
  // - Inclusive (conversation-usage.js, dshConversation): rawInput + output === total
  // - Exclusive (explicit fresh input): rawInput + cached + output === total
  let freshInput = rawInput;
  if (cached > 0 && rawInput + output === total) {
    freshInput = Math.max(0, rawInput - cached);
  } else if (cached > 0 && rawInput + cached + output > total && rawInput >= cached) {
    freshInput = Math.max(0, rawInput - cached);
  }

  const hour = Math.floor(at / 3_600_000);
  const key = `${hour}|${agent}|${model || ''}|${cwd || ''}`;
  const row = buckets.get(key) || { hour, agent, model: model || '', cwd: cwd || '', input: 0, cached: 0, output: 0, reasoning: 0, total: 0 };
  row.input += freshInput;
  row.cached += cached;
  row.output += output;
  row.reasoning += reasoning;
  row.total += total;
  buckets.set(key, row);
}

function normalizeCodexQuotaFromPayload(payload) {
  const rl = payload?.rateLimits;
  if (!rl || typeof rl !== 'object') return null;
  const convert = (w) => {
    if (!w || typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) return null;
    const resets = typeof w.resetsAt === 'number' && Number.isFinite(w.resetsAt) && w.resetsAt > 0
      ? (w.resetsAt > 1e12 ? w.resetsAt : Math.round(w.resetsAt * 1000))
      : null;
    return {
      remainingPercent: Math.round(Math.max(0, Math.min(100, 100 - w.usedPercent))),
      resetsAt: resets,
      windowMinutes: w.windowDurationMins ?? w.windowMinutes ?? null,
    };
  };
  const windows = [rl.primary, rl.secondary].filter(Boolean);
  let fiveHour = null;
  let sevenDay = null;
  for (const w of windows) {
    const mins = Number(w.windowDurationMins ?? w.windowMinutes) || 0;
    const norm = convert(w);
    if (!norm) continue;
    if (mins > 0 && mins <= 24 * 60) fiveHour = norm;
    else sevenDay = norm;
  }
  if (!fiveHour && !sevenDay) return null;
  return {
    at: Number(payload.snapshotAt) || Date.now(),
    plan: rl.planType || null,
    fiveHour,
    sevenDay,
  };
}

function activeRunningAgents(connector) {
  const running = new Set();
  try {
    if (connector.antigravityThreads) {
      for (const [, meta] of connector.antigravityThreads) {
        if (meta?.running) { running.add('antigravity'); break; }
      }
    }
    if (connector.piThreads) {
      for (const [, meta] of connector.piThreads) {
        if (meta?.running || meta?.active) { running.add('pi'); break; }
      }
    }
    if (connector.dshThreads) {
      for (const [, meta] of connector.dshThreads) {
        if (meta?.running || meta?.active) { running.add('dsh'); break; }
      }
    }
    if (connector.hermesRuns?.size > 0) running.add('hermes');
    if (connector.activeThreads) {
      for (const info of connector.activeThreads.values?.() || []) {
        const st = String(info?.status || '');
        if (/running|streaming|active/i.test(st)) {
          const b = info?.backend || connector.threadBackendId?.(info?.threadId);
          if (b) running.add(b);
        }
      }
    }
  } catch { /* optional */ }
  return [...running].sort();
}

const methods = {
  startUsageSummary() {
    if (this._usageSummaryTimer || !this.config?.configFile) return;
    this.usageSummaryFile = path.join(path.dirname(this.config.configFile), 'usage-summary.json');
    const run = () => this.writeUsageSummary().catch((error) => this.log(error));
    setTimeout(run, FIRST_MS).unref?.();
    this._usageSummaryTimer = setInterval(run, INTERVAL_MS);
    this._usageSummaryTimer.unref?.();
  },

  async usageSummary(now = Date.now()) {
    const since = now - KEEP_MS;
    const buckets = new Map();
    const recent = (meta) => Math.max(Number(meta?.updatedAt) || 0, Number(meta?.lastAt) || 0, Number(meta?.mtimeMs) || 0) >= since;
    // Pi, Antigravity and DSH: the conversation usage reader's completed turns.
    for (const [agent, threads] of [['pi', this.piThreads], ['antigravity', this.antigravityThreads], ['dsh', this.dshThreads]]) {
      for (const [threadId, meta] of threads || []) {
        let added = false;
        const canReadLive = recent(meta) && (agent !== 'dsh' || (this.dsh && this.dshOnline !== false));
        if (canReadLive) {
          try {
            const usage = await this.readConversationUsage(threadId, null, 0, null, { waitForResult: true });
            for (const turn of usage?.completedTurns || []) {
              const at = turn.completedAt || turn.startedAt;
              if (at && at >= since) {
                addTurn(buckets, agent, at, turn.usage, meta.cwd || meta.workdir, turn.model || usage.model || meta.model);
                added = true;
              }
            }
          } catch { /* one unreadable conversation does not stop the rest */ }
        }
        if (!added && Array.isArray(meta?.completedUsage)) {
          for (const turn of meta.completedUsage) {
            if ((turn.completedAt || 0) < since) continue;
            addTurn(buckets, agent, turn.completedAt, turn.usage, meta.cwd || meta.workdir, turn.model || meta.model);
          }
        }
      }
    }
    // Hermes: usage the connector recorded when each turn finished.
    for (const [, meta] of this.hermesThreads || []) {
      for (const turn of meta?.completedUsage || []) {
        if ((turn.completedAt || 0) < since) continue;
        addTurn(buckets, 'hermes', turn.completedAt, turn.usage, meta.cwd || meta.workdir, turn.model || meta.model);
      }
    }
    let claude = null;
    try {
      const state = this.claudeUsageState?.(now);
      if (state) {
        const w = (x) => (x ? { remainingPercent: x.remainingPercent ?? null, lastKnownRemainingPercent: x.lastKnownRemainingPercent ?? null, resetsAt: x.resetsAt ?? null, observedAt: x.observedAt ?? null, stale: Boolean(x.stale) } : null);
        claude = { fiveHour: w(state.fiveHour), sevenDay: w(state.sevenDay), at: now };
      }
    } catch { /* quota optional */ }
    let codex = null;
    try {
      const cached = this.codexAccountUsage?.value || (typeof this.readCodexUsage === 'function' ? await Promise.race([this.readCodexUsage().catch(() => null), new Promise((r) => setTimeout(() => r(null), 1500))]) : null);
      codex = normalizeCodexQuotaFromPayload(cached);
    } catch { /* quota optional */ }
    return { version: 2, at: now, claude, codex, running: activeRunningAgents(this), rows: [...buckets.values()] };
  },

  async writeUsageSummary() {
    if (!this.usageSummaryFile) return;
    if (this._pendingUsageSummary) return this._pendingUsageSummary;
    this._pendingUsageSummary = this.usageSummary().then(summary => writeFileAtomic(this.usageSummaryFile, JSON.stringify(summary)));
    try { await this._pendingUsageSummary; } finally { this._pendingUsageSummary = null; }
  },
};

function install(Connector) {
  for (const [name, fn] of Object.entries(methods)) {
    if (!Connector.prototype[name]) Connector.prototype[name] = fn;
  }
}

module.exports = { install, methods, addTurn, normalizeCodexQuotaFromPayload };
