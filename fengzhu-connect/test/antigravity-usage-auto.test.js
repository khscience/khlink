const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sync = require('../src/backends/antigravity-sync');

const LINES = ['Usage', 'Gemini Models', 'Weekly limit', 'Resets in 6d 15h', '84% left', '5h limit', 'Resets in 4h 21m', '88% left'];

function parsedUsage(observedAt = Date.now()) {
  return {
    observedAt,
    groups: [{
      id: 'gemini',
      name: 'Gemini Models',
      fiveHour: { remainingPercent: 88, resetsAt: observedAt + 4 * 3600_000, observedAt },
      sevenDay: { remainingPercent: 84, resetsAt: observedAt + 6 * 86400_000, observedAt },
    }],
  };
}

function fixture(t, { cliAvailable = false, cliReader, desktopScript } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-usage-auto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const events = [];
  const desktopCalls = [];
  const cliCalls = [];
  const self = {
    ...sync.methods,
    antigravityUsageFile: path.join(dir, 'antigravity-usage.json'),
    antigravityUsageCache: null,
    canUseAntigravityCliUsage: () => cliAvailable,
    readAntigravityAcpUsage: async () => {
      cliCalls.push(Date.now());
      return cliReader ? cliReader(cliCalls.length) : { ok: true, source: 'agy-cli', parsed: parsedUsage(), elapsedMs: 12 };
    },
    emit: (type, _tid, payload) => events.push({ type, payload }),
    log: () => {},
    runAntigravitySend: async (_id, mode, _text, opts) => {
      desktopCalls.push({ mode, ...opts });
      return desktopScript ? desktopScript(desktopCalls.length) : { ok: true, lines: LINES, observedAt: Date.now() };
    },
  };
  return { self, events, desktopCalls, cliCalls };
}

test('scheduled auto-refresh NEVER steals foreground focus via Desktop UI when agy CLI is unavailable', async (t) => {
  const { self, events, desktopCalls, cliCalls } = fixture(t, { cliAvailable: false });
  const now = Date.now();
  const next = await self.autoRefreshAntigravityUsage(now);
  assert.equal(desktopCalls.length, 0, 'background auto-refresh must never call Desktop UIA');
  assert.equal(cliCalls.length, 0);
  assert.equal(next, 15 * 60_000);
  assert.equal(self._antigravityUsageQuietReason, 'cli_unavailable');
  assert.equal(events.length, 0);

  const directQuiet = await self.refreshAntigravityUsage({ idleSeconds: 60, quiet: true });
  assert.equal(directQuiet, null);
  assert.equal(desktopCalls.length, 0, 'direct quiet refresh must also never call Desktop UIA');
});

test('scheduled auto-refresh runs silently via agy CLI every 2 minutes without touching Desktop UI', async (t) => {
  const { self, events, desktopCalls, cliCalls } = fixture(t, { cliAvailable: true });
  const now = Date.now();
  const next = await self.autoRefreshAntigravityUsage(now);
  assert.equal(cliCalls.length, 1);
  assert.equal(desktopCalls.length, 0, 'CLI quota refresh never touches Desktop UI');
  assert.equal(next, 2 * 60_000);
  assert.equal(events.at(-1).type, 'antigravity.usage');
  assert.equal(events.at(-1).payload.groups[0].fiveHour.remainingPercent, 88);

  // Fresh reading is not re-read before the 2-minute interval expires.
  const left = await self.autoRefreshAntigravityUsage(now + 45_000);
  assert.equal(cliCalls.length, 1);
  assert.ok(left > 60_000 && left <= 80_000, String(left));
});

test('quiet CLI failure stays silent and never falls back to foreground Desktop UI', async (t) => {
  const { self, events, desktopCalls, cliCalls } = fixture(t, {
    cliAvailable: true,
    cliReader: () => ({ ok: false, reason: 'agy_usage_failed' }),
  });
  const next = await self.autoRefreshAntigravityUsage(Date.now());
  assert.equal(cliCalls.length, 1);
  assert.equal(desktopCalls.length, 0);
  assert.equal(events.length, 0);
  assert.equal(next, 2 * 60_000);
  assert.equal(self._antigravityUsageQuietReason, 'agy_usage_failed');
});

test('explicit manual refresh still works on user demand (waits for in-flight quiet CLI read and falls back only on explicit tap)', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { self, desktopCalls, cliCalls } = fixture(t, {
    cliAvailable: true,
    antigravityHomeDir: '',
    cliReader: async (n) => {
      if (n === 1) { await gate; return { ok: false, reason: 'agy_usage_failed' }; }
      return { ok: true, source: 'agy-cli', parsed: parsedUsage(), elapsedMs: 15 };
    },
  });
  const auto = self.refreshAntigravityUsage({ quiet: true });
  const tap = self.refreshAntigravityUsage();
  release();
  assert.equal(await auto, null);
  const state = await tap;
  assert.equal(cliCalls.length, 2);
  assert.equal(desktopCalls.length, 0);
  assert.equal(state.groups[0].sevenDay.remainingPercent, 84);
  assert.equal(state.refreshUnavailableReason, null);
});

test('explicit manual refresh without agy CLI still allows user-initiated Desktop UI read', async (t) => {
  const { self, desktopCalls } = fixture(t, {
    cliAvailable: false,
    desktopScript: () => ({ ok: true, lines: LINES, observedAt: Date.now() }),
  });
  const state = await self.refreshAntigravityUsage();
  assert.equal(desktopCalls.length, 1);
  assert.equal(desktopCalls[0].idleSeconds, 0);
  assert.equal(state.groups[0].fiveHour.remainingPercent, 88);
  assert.equal(state.groups[0].sevenDay.remainingPercent, 84);
});
