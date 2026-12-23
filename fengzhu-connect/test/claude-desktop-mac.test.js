const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { macClaudeExecFile, parseScriptArgs, helperRequest } = require('../src/backends/claude-desktop-mac');
const paths = require('../src/backends/claude-desktop-paths');
const { ClaudeDesktopStore } = require('../src/backends/claude-desktop');

const ID = 'local_89f87352-c19a-4bc0-ad3d-029bbb5b968f';
const base = ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File'];

function temp(t, content) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-mac-claude-')), 'f.txt');
  fs.writeFileSync(file, content);
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  return file;
}

test('a send script call becomes a helper send, with the title, images and draft choice', t => {
  const text = temp(t, '你好');
  const parsed = parseScriptArgs([...base, '/x/scripts/claude-desktop-send.ps1', '-SessionId', ID, '-TextFile', text, '-Mode', 'send',
    '-TitleB64', Buffer.from('初次问候').toString('base64'), '-ImageFiles', '/tmp/a.png|/tmp/b.png', '-ReplaceDraft']);
  assert.equal(parsed.script, 'claude-desktop-send.ps1');
  const request = helperRequest(parsed);
  assert.deepEqual({ ...request, attachments: request.attachments.map((a) => a.path) }, {
    action: 'claude', mode: 'send', threadId: ID, title: '初次问候', text: '你好',
    attachments: ['/tmp/a.png', '/tmp/b.png'], steerNow: true, target: '',
  });
  const stop = helperRequest(parseScriptArgs([...base, 'claude-desktop-send.ps1', '-SessionId', ID, '-TextFile', temp(t, ''), '-Mode', 'interrupt']));
  assert.equal(stop.mode, 'interrupt');
  assert.equal(stop.steerNow, false);
});

test('new task, trust, answer and sidebar calls carry their files as JSON', t => {
  const created = helperRequest(parseScriptArgs([...base, 'claude-desktop-new.ps1', '-TextFile', temp(t, '周末去哪'), '-Folder', '/Users/cz/khlink-mac-test', '-ConfirmTrust']));
  assert.equal(created.mode, 'new');
  assert.deepEqual(JSON.parse(created.text), { text: '周末去哪', folder: '/Users/cz/khlink-mac-test', confirmTrust: true });

  const pages = [{ question: '你喜欢在什么样的公园里散步？', multi: false, other: null, options: [{ name: '林荫小径 树多、安静，适合慢慢走。', chosen: true }] }];
  const answer = helperRequest(parseScriptArgs([...base, 'claude-desktop-answer.ps1', '-SessionId', ID, '-Kind', 'question',
    '-Choice', temp(t, JSON.stringify(pages)), '-ExpectFile', temp(t, pages[0].question), '-RequestId', 'req-1']));
  assert.equal(answer.threadId, ID);
  assert.deepEqual(JSON.parse(answer.text), { kind: 'question', choice: pages, expect: pages[0].question, prompt: null, requestId: 'req-1', feedback: '', noNavigate: false });

  const permission = JSON.parse(helperRequest(parseScriptArgs([...base, 'claude-desktop-answer.ps1', '-SessionId', ID, '-Kind', 'permission', '-Choice', 'allow', '-ExpectFile', temp(t, 'ls -la')])).text);
  assert.equal(permission.choice, 'allow');
  assert.equal(permission.expect, 'ls -la');

  const trust = helperRequest(parseScriptArgs([...base, 'claude-desktop-trust.ps1', '-Action', 'trust', '-ExpectFile', temp(t, '/Users/cz/x')]));
  assert.deepEqual(JSON.parse(trust.text), { action: 'trust', expect: '/Users/cz/x' });

  assert.equal(helperRequest(parseScriptArgs([...base, 'desktop-sidebar.ps1', '-App', 'codex', '-Action', 'pin', '-TitleFile', temp(t, 'x')])), null);
  assert.equal(helperRequest(parseScriptArgs([...base, 'desktop-sidebar.ps1', '-App', 'claude', '-Action', 'pin', '-TitleFile', temp(t, 'x')])).mode, 'sidebar');
});

test('the stand-in returns the helper payload as the script line, one call at a time', async t => {
  const calls = [];
  let running = 0; let overlapped = false;
  const adapter = { call: async (request, timeout) => {
    running++; if (running > 1) overlapped = true;
    calls.push({ request, timeout });
    await new Promise((resolve) => setTimeout(resolve, 10));
    running--;
    if (request.mode === 'new') { const error = new Error('trust_required'); error.response = { ok: false, code: 'trust_required', payload: JSON.stringify({ ok: false, reason: 'trust_required', detail: { folder: '/Users/cz/x' } }) }; throw error; }
    return { ok: true, payload: JSON.stringify({ ok: true, sessionId: request.threadId }) };
  } };
  const exec = macClaudeExecFile(() => adapter);
  const run = (args, options = {}) => new Promise((resolve) => exec('powershell.exe', args, options, (error, stdout) => resolve({ error, stdout })));
  const [sent, created] = await Promise.all([
    run([...base, 'claude-desktop-send.ps1', '-SessionId', ID, '-TextFile', temp(t, '你好'), '-Mode', 'send'], { timeout: 45_000 }),
    run([...base, 'claude-desktop-new.ps1', '-TextFile', temp(t, '你好'), '-Folder', '/Users/cz/x'], { timeout: 75_000 }),
  ]);
  assert.equal(overlapped, false);
  assert.deepEqual(JSON.parse(sent.stdout), { ok: true, sessionId: ID });
  assert.deepEqual(JSON.parse(created.stdout), { ok: false, reason: 'trust_required', detail: { folder: '/Users/cz/x' } });
  assert.deepEqual(calls.map((c) => c.timeout), [45_000, 75_000]);

  const inspect = await run([...base, 'claude-desktop-answer.ps1', '-SessionId', ID, '-Kind', 'inspect', '-NoNavigate']);
  assert.deepEqual(JSON.parse(inspect.stdout), { ok: false, reason: 'unsupported_on_mac' });
  assert.equal(calls.length, 2, 'the per-poll permission read never reaches the helper');

  const missing = await new Promise((resolve) => macClaudeExecFile(() => ({ call: async () => { throw Object.assign(new Error('no helper'), { delivery: 'not_sent' }); } }))(
    'powershell.exe', [...base, 'claude-desktop-send.ps1', '-SessionId', ID, '-TextFile', temp(t, 'x')], {}, (e, out) => resolve(JSON.parse(out))));
  assert.deepEqual(missing, { ok: false, reason: 'adapter_start_failed', delivery: 'not_sent' });
});

test('macOS data, logs and session binaries: Claude and the gateway build Claude-3p', t => {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-mac-lib-'));
  t.after(() => fs.rmSync(library, { recursive: true, force: true }));
  const options = { platform: 'darwin', library };
  const support = path.join(library, 'Application Support');
  assert.deepEqual(paths.claudeDataDirs(options), [path.join(support, 'Claude'), path.join(support, 'Claude-3p')]);
  fs.mkdirSync(path.join(support, 'Claude'), { recursive: true });
  const sessions = path.join(support, 'Claude-3p', 'claude-code-sessions', 'acct', 'org');
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, `${ID}.json`), '{}');
  assert.equal(paths.claudeAppDir(options), path.join(support, 'Claude-3p'));
  assert.deepEqual(paths.desktopLogFiles(path.join(support, 'Claude-3p'), options), [path.join(library, 'Logs', 'Claude-3p', 'main.log')]);
  assert.ok(paths.isDesktopClaudeBinaryPath('/Users/cz/Library/Application Support/Claude-3p/claude-code/2.1.331/5cdc5c10ac5c/claude.app/Contents/MacOS/claude'));
  assert.ok(paths.isDesktopClaudeBinaryPath('/Users/cz/Library/Application Support/Claude/claude-code/2.1.331/claude'));
  assert.equal(paths.isDesktopClaudeBinaryPath('/Users/cz/.local/bin/claude'), false);
  // Windows keeps leaving Claude-3p alone.
  assert.ok(!paths.claudeDataDirs({ roaming: library, local: library, platform: 'win32' }).some((dir) => dir.includes('Claude-3p')));
});

test('macOS live sessions come from ps: the app, attributed and unattributed session processes', async () => {
  const bin = '/Users/cz/Library/Application Support/Claude-3p/claude-code/2.1.331/5cdc5c10ac5c/claude.app/Contents/MacOS/claude';
  const stdout = [
    '/Applications/Claude.app/Contents/MacOS/Claude',
    '/Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper --type=gpu-process',
    `/Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- ${bin} --output-format stream-json --resume 11111111-2222-3333-4444-555555555555`,
    `${bin} --output-format stream-json --resume 7edb9853-5404-48e0-b92c-214b0fe215d7 --model x`,
    `${bin} --output-format stream-json --input-format stream-json`,
    '/Users/cz/.local/bin/claude --resume 99999999-2222-3333-4444-555555555555',
  ].join('\n');
  const store = Object.create(ClaudeDesktopStore.prototype);
  store.execFileFn = (file, args, options, callback) => { assert.equal(file, '/bin/ps'); callback(null, stdout); };
  const live = await store.liveDesktopSessions('darwin');
  assert.equal(live.appRunning, true);
  assert.equal(live.unattributed, true);
  assert.deepEqual([...live], ['7edb9853-5404-48e0-b92c-214b0fe215d7']);
  store.execFileFn = (file, args, options, callback) => callback(new Error('busy'));
  assert.equal((await store.liveDesktopSessions('darwin')).failed, true);
});
