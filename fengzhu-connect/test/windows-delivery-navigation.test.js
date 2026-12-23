const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const windows = { skip: process.platform !== 'win32' };
const cases = new Map();
test.before(() => {
  if (windows.skip) return;
  const fixture = path.join(__dirname, 'fixtures', 'window-delivery.ps1');
  const output = execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fixture,
    '-ScriptDirectory', path.join(__dirname, '..', 'scripts'),
  ], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  const lines = output.trim().split(/\r?\n/).map(line => JSON.parse(line));
  for (let i = 0; i < lines.length; i += 2) {
    const { scenario, ...state } = lines[i + 1];
    assert.ok(scenario, 'driver must finish before any edit or write phase');
    cases.set(scenario, [lines[i], state]);
  }
});

test('Antigravity opens the current ID with no sidebar and returns a minimized window to the taskbar', windows, () => {
  const [result, state] = cases.get('hidden');
  assert.equal(result.reason, 'opened');
  assert.equal(result.ok, true);
  assert.equal(result.title, 'Meeting');
  assert.deepEqual(state, { minimized: true, commands: [4, 6], editorReads: 0, linkClicks: 0 });
});

test('Antigravity leaves an already visible window visible with the sidebar collapsed', windows, () => {
  const [result, state] = cases.get('visible');
  assert.equal(result.reason, 'opened');
  assert.equal(state.minimized, false);
  assert.deepEqual(state.commands, []);
});

test('Antigravity refuses a same-title conversation when navigation has not changed its ID', windows, () => {
  const [result, state] = cases.get('wrong-page');
  assert.equal(result.reason, 'conversation_not_opened');
  assert.equal(result.ok, false);
  assert.equal(result.mayHaveSent, false);
  assert.equal(state.linkClicks, 1);
  assert.equal(state.minimized, false);
});

test('Codex restores the minimized editor before inspecting its draft, then minimizes again', windows, () => {
  const [result, state] = cases.get('draft');
  assert.equal(result.code, 'draft_present');
  assert.equal(result.delivery, 'not_sent');
  assert.ok(state.editorReads > 0);
  assert.equal(state.minimized, true);
  assert.deepEqual(state.commands, [4, 7]);
});

test('Codex reports not sent before reading the editor if Windows cannot restore it', windows, () => {
  const [result, state] = cases.get('cannot-restore');
  assert.equal(result.code, 'desktop_not_ready');
  assert.equal(result.delivery, 'not_sent');
  assert.equal(state.editorReads, 0);
  assert.equal(state.minimized, true);
});
