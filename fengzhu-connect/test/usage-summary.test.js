const test = require('node:test');
const assert = require('node:assert/strict');
const { methods, addTurn, normalizeCodexQuotaFromPayload } = require('../src/usage-summary');

test('turn usage lands in hour buckets per agent, model and folder', () => {
  const b = new Map();
  const at = Date.UTC(2026, 10, 29, 3, 10);
  addTurn(b, 'pi', at, { input: 100, output: 20, cacheRead: 50, total: 170 }, 'I:\\p', 'm1');
  addTurn(b, 'pi', at + 60_000, { input: 10, output: 5 }, 'I:\\p', 'm1');
  addTurn(b, 'pi', at, { total: 0 }, 'I:\\p', 'm1');
  const rows = [...b.values()];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].total, 185);
  assert.equal(rows[0].input, 110);
  assert.equal(rows[0].cached, 50);
  assert.equal(rows[0].hour, Math.floor(at / 3_600_000));
});

test('addTurn normalizes inclusive input from conversation-usage without double-counting cached tokens', () => {
  const b = new Map();
  const at = Date.UTC(2026, 10, 29, 4, 15);
  // conversation-usage.js produces input = uncached + cacheRead + cacheWrite, total = input + output
  addTurn(b, 'antigravity', at, { input: 1000, cacheRead: 900, output: 50, reasoning: 20, total: 1050 }, 'I:\\p', 'gemini-3');
  const [row] = [...b.values()];
  assert.equal(row.input, 100);
  assert.equal(row.cached, 900);
  assert.equal(row.output, 50);
  assert.equal(row.reasoning, 20);
  assert.equal(row.total, 1050);
});

test('the summary covers Pi, Antigravity, Hermes and DSH turns plus live Claude and Codex quotas', async () => {
  const now = Date.UTC(2026, 10, 29, 6);
  const self = {
    ...methods,
    piThreads: new Map([['p1', { updatedAt: now, cwd: 'I:\\a' }]]),
    antigravityThreads: new Map([['g1', { updatedAt: now - 500 * 86_400_000 }]]),
    hermesThreads: new Map([['h1', { cwd: '/home/x', completedUsage: [{ completedAt: now - 3_600_000, usage: { input: 5, output: 5, total: 10 } }] }]]),
    dshThreads: new Map([['d1', { completedUsage: [{ completedAt: now - 1000, usage: { total: 7 } }] }]]),
    readConversationUsage: async (id) => (id === 'p1' ? { model: 'pm', completedTurns: [{ completedAt: now - 60_000, usage: { input: 3, output: 4, total: 7 } }] } : assert.fail('old thread read')),
    claudeUsageState: () => ({ fiveHour: { remainingPercent: 80, resetsAt: now + 1 }, sevenDay: { remainingPercent: 55 } }),
    codexAccountUsage: {
      value: {
        snapshotAt: now,
        rateLimits: {
          planType: 'pro',
          primary: { usedPercent: 12, resetsAt: Math.floor((now + 3_600_000) / 1000), windowDurationMins: 300 },
          secondary: { usedPercent: 93, resetsAt: Math.floor((now + 86_400_000) / 1000), windowDurationMins: 10080 },
        },
      },
    },
  };
  const s = await self.usageSummary(now);
  const by = Object.fromEntries(s.rows.map((r) => [r.agent, r]));
  assert.equal(by.pi.total, 7);
  assert.equal(by.pi.model, 'pm');
  assert.equal(by.hermes.total, 10);
  assert.equal(by.dsh.total, 7);
  assert.equal(by.antigravity, undefined, 'a conversation untouched for over 400 days is skipped');
  assert.equal(s.claude.fiveHour.remainingPercent, 80);
  assert.equal(s.claude.sevenDay.remainingPercent, 55);
  assert.equal(s.codex.fiveHour.remainingPercent, 88);
  assert.equal(s.codex.sevenDay.remainingPercent, 7);
  assert.equal(s.codex.plan, 'pro');
});

test('normalizeCodexQuotaFromPayload returns null when no windows exist', () => {
  assert.equal(normalizeCodexQuotaFromPayload(null), null);
  assert.equal(normalizeCodexQuotaFromPayload({ rateLimits: {} }), null);
});

test('offline DSH summary uses completed records without calling the unavailable host', async () => {
  const now = Date.now();
  let calls = 0;
  const collector = { ...methods, dsh: {}, dshOnline: false,
    dshThreads: new Map([['d1', { updatedAt: now, completedUsage: [{ completedAt: now, usage: { total: 19 } }] }]]),
    async readConversationUsage() { calls++; return {}; } };
  const summary = await collector.usageSummary(now);
  assert.equal(calls, 0);
  assert.equal(summary.rows[0].total, 19);
});

test('overlapping summary ticks share one scan and the next tick retries a failed scan', async t => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const directory = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'kh-usage-summary-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'usage-summary.json');
  let calls = 0, fail;
  const collector = { ...methods, usageSummaryFile: file, usageSummary() {
    calls++;
    return calls === 1 ? new Promise((resolve, reject) => { fail = reject; }) : Promise.resolve({ rows: [] });
  } };
  const first = collector.writeUsageSummary();
  const second = collector.writeUsageSummary();
  assert.equal(calls, 1);
  fail(new Error('扫描暂时失败'));
  assert.deepEqual((await Promise.allSettled([first, second])).map(result => result.status), ['rejected', 'rejected']);
  await collector.writeUsageSummary();
  assert.equal(calls, 2);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { rows: [] });
});
