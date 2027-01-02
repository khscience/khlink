'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const child = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

test('Windows launch uses only a valid local port and keeps existing grants on 8765',
  { skip: process.platform !== 'win32' }, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'khlink-ff-test-'));
    const before = { LOCALAPPDATA: process.env.LOCALAPPDATA, ProgramW6432: process.env.ProgramW6432 };
    t.after(async () => {
      for (const [name, value] of Object.entries(before)) {
        if (value == null) delete process.env[name];
        else process.env[name] = value;
      }
      await fs.rm(dir, { recursive: true, force: true });
    });
    const exe = path.join(dir, 'Freefall/bin/freefall-windows.exe');
    const file = path.join(dir, 'khLink/freefall.json');
    await fs.mkdir(path.dirname(exe), { recursive: true });
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(exe, '');
    const calls = [];
    t.mock.method(child, 'spawn', (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() { this.emit('close', null); return true; } });
    });
    process.env.ProgramW6432 = process.env.LOCALAPPDATA = dir;
    const { FreefallSession } = require('../src/freefall');
    for (const port of [undefined, 28769, 1024, 65535, 0, 1023, 65536, 8178, 1024.1, '28769', null, '8765@example.com']) {
      const f = new FreefallSession();
      const current = () => true;
      await fs.writeFile(file, JSON.stringify({ mode: 'dry-run', app: 'notepad', dictation: 'whisper-local', port, replies: port === 28769 ? 'last-say' : 'yes' }));
      await f.update('begin', '', '', current);
      const v = f.describe();
      if (![undefined, 28769, 1024, 65535].includes(port)) {
        assert.equal(v, undefined);
        assert.equal(await f.update('freefall', '', 'test', current), 'changed');
        assert.equal(calls.length, 0);
        continue;
      }
      const text = 'click "x" --brain ws://example.invalid';
      assert.equal(await f.update('freefall', v.token, text, current), 'freefallStarted');
      const call = calls.shift();
      assert.equal(call.cmd, exe);
      assert.deepEqual(call.args, ['--brain', 'ws://127.0.0.1:' + (port ?? 8765) + '/v1/session',
        '--mode', 'dry-run', '--private', 'notepad', '--seconds', '60', '--text', text]);
      assert.equal(call.opts.shell, false);
      f.child.stdout.emit('data', Buffer.from('say: reply'));
      f.child.emit('close', 0);
      assert.equal(f.describe().lastReply, port === 28769 ? 'reply' : undefined);
      f.close();
    }
    // This fixture has an empty placeholder as its installed client. A missing
    // or mismatched protected installation cannot launch the standard client.
    await fs.writeFile(file, JSON.stringify({ mode: 'guarded', app: 'notepad' }));
    const unavailable = new FreefallSession();
    await unavailable.update('begin', '', '', () => true);
    assert.equal(unavailable.describe(), undefined);
    assert.equal(await unavailable.update('freefall', '', 'test', () => true), 'changed');
    assert.equal(calls.length, 0);
    unavailable.close();
    // The settings dialog refuses these process names. A stale or manually
    // edited profile must not bypass that restriction in the connector.
    for (const app of ['notepad.exe', 'Foo.EXE', 'WindowsTerminal', 'applicationFRAMEhost', 'app/window']) {
      await fs.writeFile(file, JSON.stringify({ mode: 'background', app }));
      const session = new FreefallSession();
      try {
        await session.update('begin', '', '', () => true);
        assert.equal(session.describe(), undefined, app);
        assert.equal(calls.length, 0);
      } finally { session.close(); }
    }
    // The connector may see no intermediate frame while access is off.
    const policy = { mode: 'dry-run', app: 'notepad', port: 8765, approval: '1'.repeat(32) };
    await fs.writeFile(file, JSON.stringify(policy));
    await t.test('atomic save keeps a running task but reapproval stops it without phone frames', async () => {
      const f = new FreefallSession();
      const current = () => true;
      const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
      const replace = async next => {
        await fs.writeFile(file + '.tmp', JSON.stringify(next, null, 2));
        await fs.rename(file + '.tmp', file);
      };
      try {
        await f.update('frame', '', '', current);
        const original = f.describe();
        assert.equal(await f.update('freefall', original.token, 'scroll down', current), 'freefallStarted');
        const running = f.child;
        assert.ok(running);
        assert.equal(calls.length, 1);
        calls.shift();
        await replace(policy);
        await delay(400); // Allow both a directory event and a periodic check.
        assert.equal(f.child, running);
        assert.equal(f.describe().state, 'running');
        const ticket = f.describe().token;
        await replace({ ...policy, approval: '3'.repeat(32) });
        for (let i = 0; i < 60 && f.child; i++) await delay(25);
        assert.equal(f.child, null);
        assert.equal(f.describe(), undefined);
        await f.update('frame', '', '', current);
        assert.notEqual(f.describe().draftScope, original.draftScope);
        assert.equal(await f.update('freefall', ticket, 'scroll down', current), 'changed');
        assert.equal(calls.length, 0);
      } finally { f.close(); }
    });
    await fs.writeFile(file, JSON.stringify(policy));
    const session = new FreefallSession();
    t.after(() => session.close());
    await session.update('frame', undefined, undefined, () => true);
    const old = session.describe();
    assert.equal(old.approval, undefined);
    await fs.unlink(file);
    await fs.writeFile(file, JSON.stringify({ ...policy, approval: '2'.repeat(32) }));
    const receipt = await session.update('freefall', old.token, 'stale draft', () => true);
    assert.equal(receipt, 'changed');
    assert.equal(calls.length, 0);
    assert.notEqual(session.describe().token, old.token);
    assert.notEqual(session.describe().draftScope, old.draftScope);
    await fs.writeFile(file, JSON.stringify({ ...policy, approval: null }));
    await session.update('freefall', session.describe().token, 'bad grant', () => true);
    assert.equal(session.describe(), undefined);
    assert.equal(calls.length, 0);
  });
