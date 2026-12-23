const test = require('node:test');
const assert = require('node:assert/strict');
const { refreshFromTray } = require('../src/backends/claude-tray-usage');
const { methods } = require('../src/backends/claude-desktop-sync');

const observation = (at, fingerprint = 'a') => ({
  accountState: 'ready', accountFingerprint: fingerprint,
  fiveHour: { remainingPercent: 51, observedAt: at, source: 'official-desktop-cached-response' },
  sevenDay: { remainingPercent: 14, observedAt: at, source: 'desktop_sample' },
});
const options = { before: observation(10), startedAt: 30, open: async () => true, sleep: async () => {} };

test('unchanged percentages are refreshed by newer same-account desktop observations in both windows', async () => {
  const samples = [observation(10), { ...observation(35), sevenDay: observation(10).sevenDay }, observation(36)];
  assert.equal(await refreshFromTray({ ...options, read: () => samples.shift() }), null);
  assert.equal(samples.length, 0);
});

test('opening the menu, an old response, a single fresh window or CLI observations cannot re-date usage', async () => {
  for (const sample of [observation(10), observation(25), { ...observation(35), fiveHour: observation(10).fiveHour },
    { ...observation(35), fiveHour: { ...observation(35).fiveHour, source: 'rate_limit_event' } }]) {
    assert.equal(await refreshFromTray({ ...options, read: () => sample }), 'desktop_no_new_observation');
  }
  assert.equal(await refreshFromTray({ ...options, open: async () => false, read: assert.fail }), 'desktop_tray_unavailable');
});

test('profile switches do not confirm or mix samples from the other account', async () => {
  assert.equal(await refreshFromTray({ ...options, before: { accountState: 'switching' }, open: assert.fail }), 'account_unconfirmed');
  assert.equal(await refreshFromTray({ ...options, read: () => observation(40, 'b') }), 'account_unconfirmed');
});

test('two pending phone refreshes share a single menu operation and can retry after failure', async () => {
  let complete, opens = 0, pushes = 0;
  const owner = {
    openClaudeUsageTray() { opens++; return new Promise(resolve => { complete = resolve; }); },
    claudeUsageState: () => observation(10),
    publishClaudeUsage() { pushes++; return this._claudeUsageRefreshUnavailableReason; },
  };
  const first = methods.refreshClaudeUsage.call(owner), second = methods.refreshClaudeUsage.call(owner);
  assert.equal(opens, 1);
  complete(false);
  assert.deepEqual(await Promise.all([first, second]), ['desktop_tray_unavailable', 'desktop_tray_unavailable']);
  assert.equal(pushes, 1);
  const retry = methods.refreshClaudeUsage.call(owner);
  assert.equal(opens, 2);
  complete(false);
  await retry;
  assert.equal(pushes, 2);
});
