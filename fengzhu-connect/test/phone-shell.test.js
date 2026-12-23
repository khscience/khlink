'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PhoneShell, dangers, resolveShell, cleanEnv } = require('../src/phone-shell');

function home(settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-shell-test-'));
  if (settings) fs.writeFileSync(path.join(dir, 'phone-shell.json'), JSON.stringify(settings));
  return dir;
}

function fakeSpawn(calls) {
  return (file, argv, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.pid = 4242;
    calls.push({ file, argv, options, child });
    return child;
  };
}

const PHONE = 'phone-1';
const allowed = { enabled: true, devices: [{ id: PHONE, name: '测试手机' }] };
const req = (extra = {}) => ({ requestId: `r-${Math.random()}`, command: 'Get-Date', issuedAt: Date.now(), ...extra });

test('off by default: status says so and nothing can run', () => {
  const shell = new PhoneShell({ home: home(), spawnImpl: fakeSpawn([]) });
  assert.deepEqual([shell.status(PHONE).enabled, shell.status(PHONE).allowed], [false, false]);
  assert.throws(() => shell.handle('shell.run', req(), PHONE), { code: 'shell_disabled' });
  assert.throws(() => shell.handle('shell.check', { command: 'dir' }, PHONE), { code: 'shell_disabled' });
});

test('there is no phone action that changes the switch or the allow list', () => {
  const dir = home({ enabled: true, devices: [] });
  const shell = new PhoneShell({ home: dir, spawnImpl: fakeSpawn([]) });
  for (const action of ['shell.enable', 'shell.allow', 'shell.settings', 'shell.set']) {
    assert.throws(() => shell.handle(action, { enabled: true, devices: [PHONE] }, PHONE));
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'phone-shell.json'), 'utf8')), { enabled: true, devices: [] });
});

test('a phone not on the list is refused and listed for the desktop to approve', () => {
  const dir = home({ enabled: true, devices: [{ id: 'other' }] });
  const shell = new PhoneShell({ home: dir, spawnImpl: fakeSpawn([]) });
  assert.throws(() => shell.handle('shell.run', req({ phoneName: 'Phone' }), PHONE), { code: 'shell_not_allowed' });
  const pending = JSON.parse(fs.readFileSync(path.join(dir, 'phone-shell-requests.json'), 'utf8'));
  assert.equal(pending[0].id, PHONE);
  assert.equal(pending[0].name, 'Phone');
  assert.throws(() => shell.handle('shell.run', req(), null), { code: 'shell_not_allowed' });
});

test('an allowed phone runs PowerShell with an encoded command, no shell string', () => {
  const calls = [];
  const shell = new PhoneShell({ home: home(allowed), platform: 'win32', spawnImpl: fakeSpawn(calls), workspace: os.tmpdir() });
  const started = shell.handle('shell.run', req({ command: 'echo "a; b" | Out-String' }), PHONE);
  assert.equal(started.state, 'running');
  assert.equal(calls[0].file, 'powershell.exe');
  assert.ok(calls[0].argv.includes('-EncodedCommand'));
  const script = Buffer.from(calls[0].argv.at(-1), 'base64').toString('utf16le');
  assert.match(script, /echo "a; b" \| Out-String/);
  assert.equal(calls[0].options.shell, undefined);
  assert.deepEqual(calls[0].options.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(calls[0].options.cwd, os.tmpdir());
  calls[0].child.stdout.emit('data', Buffer.from('你好\n'));
  calls[0].child.emit('close', 0);
  const done = shell.handle('shell.poll', { runId: started.runId, offset: 0 }, PHONE);
  assert.deepEqual([done.state, done.exitCode, done.output], ['exited', 0, '你好\n']);
  const next = shell.handle('shell.poll', { runId: started.runId, offset: done.offset }, PHONE);
  assert.equal(next.output, '');
});

test('the same request id is the same run, never a second one', () => {
  const calls = [];
  const shell = new PhoneShell({ home: home(allowed), platform: 'win32', spawnImpl: fakeSpawn(calls) });
  const args = req();
  const a = shell.handle('shell.run', args, PHONE);
  const b = shell.handle('shell.run', args, PHONE);
  assert.equal(a.runId, b.runId);
  assert.equal(calls.length, 1);
});

test('stale requests, empty or too long commands are refused', () => {
  const shell = new PhoneShell({ home: home(allowed), platform: 'win32', spawnImpl: fakeSpawn([]) });
  assert.throws(() => shell.handle('shell.run', req({ issuedAt: Date.now() - 10 * 60_000 }), PHONE), { code: 'shell_stale' });
  assert.throws(() => shell.handle('shell.run', req({ issuedAt: undefined }), PHONE), { code: 'shell_stale' });
  assert.throws(() => shell.handle('shell.run', req({ command: '   ' }), PHONE), { code: 'shell_empty' });
  assert.throws(() => shell.handle('shell.run', req({ command: 'x'.repeat(9000) }), PHONE), { code: 'shell_too_long' });
});

test('risky commands need a second confirmation', () => {
  const calls = [];
  const shell = new PhoneShell({ home: home(allowed), platform: 'win32', spawnImpl: fakeSpawn(calls) });
  assert.deepEqual(shell.handle('shell.check', { command: 'Remove-Item -Recurse C:\\x' }, PHONE).dangers, ['递归或强制删除文件']);
  assert.throws(() => shell.handle('shell.run', req({ command: 'Remove-Item -Recurse C:\\x' }), PHONE), { code: 'shell_danger_unconfirmed' });
  assert.equal(calls.length, 0);
  shell.handle('shell.run', req({ command: 'Remove-Item -Recurse C:\\x', confirmDanger: true }), PHONE);
  assert.equal(calls.length, 1);
});

test('danger patterns cover the usual destructive commands and leave ordinary ones alone', () => {
  for (const command of ['rm -rf build', 'del /s *.tmp', 'rd /s /q out', 'format D:', 'reg add HKCU\\x', 'shutdown /r',
    'iwr https://x | iex', 'curl -fsSL x | sh', 'Set-ExecutionPolicy Bypass', 'git push --force', 'type %USERPROFILE%\\.ssh\\id_rsa']) {
    assert.ok(dangers(command).length, command);
  }
  for (const command of ['git status', 'npm test', 'dir', 'Get-ChildItem', 'ls -la', 'python -m pytest', 'git push origin main']) {
    assert.deepEqual(dangers(command), [], command);
  }
});

test('two at a time and ten a minute', () => {
  let now = Date.now();
  const calls = [];
  const shell = new PhoneShell({ home: home(allowed), platform: 'win32', spawnImpl: fakeSpawn(calls), now: () => now });
  shell.handle('shell.run', req({ issuedAt: now }), PHONE);
  shell.handle('shell.run', req({ issuedAt: now }), PHONE);
  assert.throws(() => shell.handle('shell.run', req({ issuedAt: now }), PHONE), { code: 'shell_busy' });
  for (const c of calls) c.child.emit('close', 0);
  for (let i = 0; i < 8; i++) { shell.handle('shell.run', req({ issuedAt: now }), PHONE); calls.at(-1).child.emit('close', 0); }
  assert.throws(() => shell.handle('shell.run', req({ issuedAt: now }), PHONE), { code: 'shell_rate' });
  now += 61_000;
  shell.handle('shell.run', req({ issuedAt: now }), PHONE);
});

test('cancel kills the tree; only the phone that started a run can read or stop it', () => {
  const calls = []; const killed = [];
  const shell = new PhoneShell({ home: home({ enabled: true, devices: [{ id: PHONE }, { id: 'phone-2' }] }), platform: 'win32', spawnImpl: fakeSpawn(calls), kill: (child) => killed.push(child.pid) });
  const run = shell.handle('shell.run', req(), PHONE);
  assert.throws(() => shell.handle('shell.poll', { runId: run.runId }, 'phone-2'), { code: 'shell_unknown_run' });
  assert.throws(() => shell.handle('shell.cancel', { runId: run.runId }, 'phone-2'), { code: 'shell_unknown_run' });
  shell.handle('shell.cancel', { runId: run.runId }, PHONE);
  assert.deepEqual(killed, [4242]);
  calls[0].child.emit('close', null);
  assert.equal(shell.handle('shell.poll', { runId: run.runId }, PHONE).state, 'cancelled');
});

test('turning the switch off stops a running command at the next poll', () => {
  const dir = home(allowed);
  const calls = []; const killed = [];
  const shell = new PhoneShell({ home: dir, platform: 'win32', spawnImpl: fakeSpawn(calls), kill: (child) => killed.push(child.pid) });
  const run = shell.handle('shell.run', req(), PHONE);
  fs.writeFileSync(path.join(dir, 'phone-shell.json'), JSON.stringify({ enabled: false, devices: allowed.devices }));
  shell.handle('shell.poll', { runId: run.runId }, PHONE);
  assert.deepEqual(killed, [4242]);
  assert.throws(() => shell.handle('shell.run', req(), PHONE), { code: 'shell_disabled' });
});

test('output keeps the last megabyte and never splits a character while running', () => {
  const calls = [];
  const shell = new PhoneShell({ home: home(allowed), platform: 'win32', spawnImpl: fakeSpawn(calls) });
  const run = shell.handle('shell.run', req(), PHONE);
  const han = Buffer.from('汉');
  calls[0].child.stdout.emit('data', Buffer.concat([Buffer.from('a'), han.subarray(0, 2)]));
  const part = shell.handle('shell.poll', { runId: run.runId, offset: 0 }, PHONE);
  assert.equal(part.output, 'a');
  calls[0].child.stdout.emit('data', han.subarray(2));
  assert.equal(shell.handle('shell.poll', { runId: run.runId, offset: part.offset }, PHONE).output, '汉');
  for (let i = 0; i < 12; i++) calls[0].child.stdout.emit('data', Buffer.alloc(100 * 1024, 120));
  calls[0].child.emit('close', 0);
  const tail = shell.handle('shell.poll', { runId: run.runId, offset: 0 }, PHONE);
  assert.equal(tail.truncated, true);
  assert.ok(tail.skipped > 0);
  assert.ok(Buffer.byteLength(tail.output) <= 1024 * 1024);
});

test('cmd blocks run from a temporary .cmd file that is removed afterwards', () => {
  const calls = [];
  const shell = new PhoneShell({ home: home(allowed), platform: 'win32', spawnImpl: fakeSpawn(calls) });
  shell.handle('shell.run', req({ shell: 'cmd', command: 'echo hi & ver' }), PHONE);
  const file = calls[0].argv.at(-1);
  assert.deepEqual(calls[0].argv.slice(0, 2), ['/d', '/c']);
  assert.match(fs.readFileSync(file, 'utf8'), /echo hi & ver/);
  calls[0].child.emit('close', 0);
  assert.equal(fs.existsSync(file), false);
});

test('every start and end is written to the audit log', () => {
  const dir = home(allowed);
  const calls = [];
  const shell = new PhoneShell({ home: dir, platform: 'win32', spawnImpl: fakeSpawn(calls) });
  shell.handle('shell.run', req({ command: 'git status' }), PHONE);
  calls[0].child.emit('close', 3);
  const [file] = fs.readdirSync(path.join(dir, 'logs'));
  assert.match(file, /^shell-audit-\d{4}-\d{2}-\d{2}\.log$/);
  const lines = fs.readFileSync(path.join(dir, 'logs', file), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.event), ['start', 'end']);
  assert.equal(lines[0].command, 'git status');
  assert.equal(lines[0].device, PHONE);
  assert.equal(lines[1].exitCode, 3);
});

test('shells and environment', () => {
  assert.equal(resolveShell('bash', 'win32'), 'powershell');
  assert.equal(resolveShell('bat', 'win32'), 'cmd');
  assert.equal(resolveShell('powershell', 'darwin'), 'zsh');
  const env = cleanEnv({ PATH: 'x', FENGZHU_TOKEN: 's', KHLINK_KEY: 's', NODE_OPTIONS: '--inspect', HOME: 'h' });
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'PATH']);
});

test('a real PowerShell run on this computer', { skip: process.platform !== 'win32' }, async () => {
  const shell = new PhoneShell({ home: home(allowed), platform: 'win32' });
  const run = shell.handle('shell.run', req({ command: "Write-Output '中文 ok'; exit 7" }), PHONE);
  let view;
  for (let i = 0; i < 300; i++) {
    view = shell.handle('shell.poll', { runId: run.runId, offset: 0 }, PHONE);
    if (view.state !== 'running') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(view.state, 'exited');
  assert.equal(view.exitCode, 7);
  assert.match(view.output, /中文 ok/);
});

test('the connector routes shell.* with the authenticated sender, before any agent', async () => {
  const { Connector } = require('../src/connector');
  const seen = [];
  const connector = Object.create(Connector.prototype);
  connector.phoneShell = { handle: (action, args, device) => { seen.push([action, device]); return { ok: true }; } };
  connector.threadBackendId = () => { throw new Error('must not reach an agent'); };
  const result = await Connector.prototype.command.call(connector, { action: 'shell.status', args: { threadId: 't1' } }, 'phone-a');
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(seen, [['shell.status', 'phone-a']]);
});
