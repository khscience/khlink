const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  UsageDashboardStore,
  codexLine,
  claudeLine,
  buildDashboard,
  proratedYesterday,
  mergeCodexQuota,
  codexQuotaFromFiles,
} = require('../src/usage-dashboard');

test('codexLine subtracts cached_input_tokens from fresh input without double-counting', () => {
  const s = { agent: 'codex', cwd: '', model: '', prev: { input: 0, cached: 0, output: 0, reasoning: 0, total: 0 }, entries: [], rate: null };
  codexLine(s, JSON.stringify({ timestamp: '2026-11-29T03:00:00Z', type: 'session_meta', payload: { cwd: 'I:\\work\\demo' } }));
  codexLine(s, JSON.stringify({ timestamp: '2026-11-29T03:00:01Z', type: 'turn_context', payload: { model: 'gpt-5.4' } }));
  const h1 = codexLine(s, JSON.stringify({
    timestamp: '2026-11-29T03:10:00Z',
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 900, output_tokens: 50, reasoning_output_tokens: 20, total_tokens: 1050 } },
    },
  }));
  assert.deepEqual(h1.agg, { input: 100, cached: 900, output: 50, reasoning: 20, total: 1050 });
  const h2 = codexLine(s, JSON.stringify({
    timestamp: '2026-11-29T03:12:00Z',
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: { input_tokens: 2500, cached_input_tokens: 2300, output_tokens: 150, reasoning_output_tokens: 60, total_tokens: 2650 } },
    },
  }));
  assert.deepEqual(h2.agg, { input: 100, cached: 1400, output: 100, reasoning: 40, total: 1600 });
  assert.equal(s.entries.length, 1);
  assert.deepEqual(s.entries[0].agg, { input: 200, cached: 2300, output: 150, reasoning: 60, total: 2650 });
});

test('claudeLine merges multi-fragment streaming messages so final output tokens are preserved', () => {
  const s = { agent: 'claude', cwd: '', model: '', last_id: '', last_msg_agg: { input: 0, cached: 0, output: 0, reasoning: 0, total: 0 }, last_msg_hour: 0, entries: [] };
  const f1 = claudeLine(s, JSON.stringify({
    type: 'assistant',
    timestamp: '2026-11-29T03:34:41.088Z',
    cwd: 'I:\\proj',
    message: { id: 'msg_1', model: 'claude-opus-4-6', usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 4, output_tokens_details: { thinking_tokens: 2 } } },
  }));
  assert.deepEqual(f1.agg, { input: 102, cached: 50, output: 4, reasoning: 2, total: 156 });
  const f2 = claudeLine(s, JSON.stringify({
    type: 'assistant',
    timestamp: '2026-11-29T03:34:45.088Z',
    cwd: 'I:\\proj',
    message: { id: 'msg_1', model: 'claude-opus-4-6', usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 120, output_tokens_details: { thinking_tokens: 30 } } },
  }));
  assert.deepEqual(f2.agg, { input: 0, cached: 0, output: 116, reasoning: 28, total: 116 });
  assert.equal(s.entries[0].agg.output, 120);
  assert.equal(s.entries[0].agg.total, 272);
});

test('proratedYesterday and mergeCodexQuota compute exact comparisons and combined windows', () => {
  assert.equal(proratedYesterday(10 * 3_600_000, 15 * 3_600_000 + 1_800_000, 1000), 1000);
  assert.equal(proratedYesterday(15 * 3_600_000, 15 * 3_600_000 + 1_800_000, 1000), 500);
  assert.equal(proratedYesterday(16 * 3_600_000, 15 * 3_600_000 + 1_800_000, 1000), 0);

  const merged = mergeCodexQuota(
    { at: 100, plan: 'pro', sevenDay: { remainingPercent: 7 } },
    { at: 200, plan: 'pro', fiveHour: { remainingPercent: 85 } },
  );
  assert.equal(merged.fiveHour.remainingPercent, 85);
  assert.equal(merged.sevenDay.remainingPercent, 7);
  // Another plan's 5-hour window does not stay beside a free account's month.
  const switched = mergeCodexQuota(
    { at: 100, plan: 'plus', fiveHour: { remainingPercent: 62 }, sevenDay: { remainingPercent: 78 } },
    { at: 200, plan: 'free', sevenDay: { remainingPercent: 84, windowMinutes: 43200 } },
  );
  assert.equal(switched.fiveHour, null);
  assert.equal(switched.sevenDay.remainingPercent, 84);
});

test('UsageDashboardStore scans incremental files and buildDashboard returns unified schema', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-usage-dash-'));
  try {
    const codexDir = path.join(tmp, 'codex', 'sessions', '2026');
    const claudeDir = path.join(tmp, 'claude', 'projects', 'p1');
    fs.mkdirSync(codexDir, { recursive: true });
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(path.join(codexDir, 'r1.jsonl'), [
      JSON.stringify({ timestamp: '2026-11-29T07:00:00Z', type: 'session_meta', payload: { cwd: 'I:\\work\\alpha' } }),
      JSON.stringify({ timestamp: '2026-11-29T07:00:01Z', type: 'turn_context', payload: { model: 'gpt-5.4' } }),
      JSON.stringify({
        timestamp: '2026-11-29T07:10:00Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 500, cached_input_tokens: 400, output_tokens: 100, reasoning_output_tokens: 30, total_tokens: 600 } },
          rate_limits: { primary: { used_percent: 25, window_minutes: 300, resets_at: 1795940000 }, secondary: { used_percent: 60, window_minutes: 10080, resets_at: 1796200000 }, plan_type: 'pro' },
        },
      }),
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(claudeDir, 'c1.jsonl'), [
      JSON.stringify({ type: 'assistant', timestamp: '2026-11-29T07:15:00Z', cwd: 'I:\\work\\beta', message: { id: 'm1', model: 'claude-opus-4-6', usage: { input_tokens: 50, cache_creation_input_tokens: 50, cache_read_input_tokens: 800, output_tokens: 100 } } }),
    ].join('\n') + '\n');

    const store = new UsageDashboardStore({ configDir: tmp, codexHome: path.join(tmp, 'codex'), claudeHome: path.join(tmp, 'claude') });
    await store.scan({ force: true });
    const now = Date.UTC(2026, 10, 29, 7, 30); // 15:30 UTC+8
    const dash = buildDashboard({
      files: store.index.files,
      summary: { at: now, running: ['antigravity'], rows: [{ hour: Math.floor(now / 3_600_000), agent: 'antigravity', model: 'Gemini 3', cwd: 'I:\\work\\alpha', input: 300, cached: 200, output: 100, reasoning: 0, total: 400 }] },
      quotas: { codex: codexQuotaFromFiles(store.index.files), claude: null, antigravity: null, dsh: null },
      liveEvents: [],
      range: 'today',
      tzOffsetMin: 480,
      now,
      computerName: 'TEST-PC',
    });

    assert.equal(dash.totals.today.total, 2000);
    assert.equal(dash.agentTotals.codex, 600);
    assert.equal(dash.agentTotals.claude, 1000);
    assert.equal(dash.agentTotals.antigravity, 400);
    assert.equal(dash.composition.input, 300); // 100 codex + 100 claude + 100 ag (normalized from inclusive 300-200)
    assert.equal(dash.composition.cached, 1400); // 400 + 800 + 200
    assert.equal(dash.composition.output, 300); // 100 + 100 + 100
    assert.equal(dash.quotas.codex.fiveHour.remainingPercent, 75);
    assert.equal(dash.quotas.codex.sevenDay.remainingPercent, 40);
    assert.deepEqual(dash.live.running, ['antigravity']);
    assert.equal(dash.projects[0].name, 'alpha');
    assert.equal(dash.projects[0].total, 1000);
    assert.equal(dash.heat.length, 365);
    assert.equal(dash.series.length, 24);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('usage after a line longer than one read still counts, also where an older version got stuck', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-usage-long-'));
  try {
    const dir = path.join(tmp, 'claude', 'projects', 'p1');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'c1.jsonl');
    const reply = (id, output) => JSON.stringify({ type: 'assistant', timestamp: '2026-11-29T07:15:00Z', cwd: 'I:\\work\\beta', message: { id, model: 'claude-opus-4-6', usage: { input_tokens: 0, output_tokens: output } } }) + '\n';
    const shot = (bytes) => JSON.stringify({ type: 'user', blob: '图'.repeat(Math.ceil(bytes / 3)) }) + '\n';
    // A screenshot of 1.2 MB, one beyond the line limit, and a usage record that itself spans reads.
    const wide = JSON.stringify({ type: 'assistant', timestamp: '2026-11-29T07:16:00Z', cwd: 'I:\\work\\beta', text: '长'.repeat(300_000), message: { id: 'm4', model: 'claude-opus-4-6', usage: { input_tokens: 0, output_tokens: 1000 } } }) + '\n';
    fs.writeFileSync(file, reply('m1', 1) + shot(1_200_000) + reply('m2', 10) + shot(5_000_000) + reply('m3', 100) + wide + '{"type":"assistant","usage"');
    const open = () => new UsageDashboardStore({ configDir: tmp, codexHome: path.join(tmp, 'codex'), claudeHome: path.join(tmp, 'claude') });
    const total = (store) => Object.values(store.index.files).flatMap((f) => f.entries).reduce((sum, e) => sum + e.agg.total, 0);
    const store = open();
    await store.scan({ force: true });
    assert.equal(total(store), 1111);
    const state = store.index.files[file];
    assert.equal(state.offset, fs.statSync(file).size - Buffer.byteLength('{"type":"assistant","usage"'));
    await store.scan({ force: true });
    assert.equal(total(store), 1111);

    // The index an older version left: everything read by its account, the offset still at the first long line.
    const first = Buffer.byteLength(reply('m1', 1));
    const { entries, ...rest } = state;
    const stuck = { ...rest, offset: first, last_id: 'm1', last_msg_agg: { input: 0, cached: 0, output: 1, reasoning: 0, total: 1 }, entries: [{ ...entries[0], agg: { input: 0, cached: 0, output: 1, reasoning: 0, total: 1 } }] };
    fs.writeFileSync(path.join(tmp, 'usage-dashboard-index.json'), JSON.stringify({ version: 3, files: { [file]: stuck } }));
    const again = open();
    await again.scan({ force: true });
    assert.equal(total(again), 1111);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
