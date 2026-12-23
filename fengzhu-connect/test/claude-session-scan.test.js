const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ClaudeDesktopStore } = require('../src/backends/claude-desktop');
const { createSessionScanner } = require('../src/backends/claude-session-scan');

test('background session scan uses the same rows, account, completeness and pinned ordering as Desktop', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-claude-session-scan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'claude-code-sessions', 'a', 'org');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'local_a.json');
  const put = model => {
    fs.writeFileSync(file, JSON.stringify({sessionId:'local_a', cliSessionId:'cli-a', model, isStarred:true,
      permissionMode:'acceptEdits', effort:'high', lastFocusedAt:123}));
    fs.utimesSync(file, 1_800_000_000, 1_800_000_000);
  };
  put('initial');
  const store = new ClaudeDesktopStore({ root, logFiles: [], profileRegistryRoot: path.join(root, 'unused-profile-registry') });
  const scan = createSessionScanner();
  const pending = scan(store, {pins:true});
  assert.equal(scan(store, {pins:true}), pending);
  const first = await pending;
  assert.deepEqual(first.sessions, store.listSessions());
  assert.equal(first.source, dir);
  assert.equal(first.complete, true);
  assert.equal(store.focusedSessionId(first.sessions), 'local_a');
  put('changed');
  assert.equal((await scan(store)).sessions[0].model, 'initial');
  fs.writeFileSync(path.join(dir, 'local_partial.json'), '{');
  const refresh = await scan(store, {force:true});
  assert.equal(refresh.sessions[0].model, 'changed');
  assert.equal(refresh.sessions[0].effort, 'high');
  assert.equal(refresh.complete, false);
  const prior = scan(store, {force:true});
  store.resetProfileCaches();
  put('next-generation');
  const current = scan(store, {force:true});
  assert.notEqual(prior, current);
  assert.equal(scan(store, {force:true}), current);
  assert.equal(await prior, null);
  assert.equal((await current).sessions[0].model, 'next-generation');
});
