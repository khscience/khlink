'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { SkydiveShare } = require('../src/skydive-share');
const { FreefallSession } = require('../src/freefall');

function setup(t, slot = {}) {
  const f = { time: 0, allowed: ['draft'], runs: [], calls: [], grant: { mode: 'background', app: 'notepad', exe: 'desktop' } };
  const panel = {
    async read(cmd) {
      f.calls.push(cmd);
      if (f.holdFrame) await f.holdFrame;
      return { state: 'sharing', allowed: f.allowed, jpeg: 'ZmFrZQ==', status: 'unknown', typingReady: f.typingReady };
    },
    close() {},
  };
  const s = new SkydiveShare({
    now: () => f.time, start: () => panel, freefall: () => new FreefallSession({
      slot, now: () => f.time, read: async () => f.grant,
      run(grant, text) {
        const child = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(), stderr: new EventEmitter(),
          killed: false, kill() { this.killed = true; }, grant, text,
        });
        f.runs.push(child);
        f.onLaunch?.(child);
        return child;
      },
    }),
  });
  f.panel = panel;
  f.start = (account = true, capability = 1) => s.handle({ op: 'begin', preview: 2, attempt: 1, freefall: capability },
    account ? 'a'.repeat(64) : undefined);
  let seq = 0;
  f.op = (v, op = 'frame', args = {}) => s.handle({ op, frame: v.frame, lease: v.lease, seq: ++seq,
    text: '向下滚动', freefallToken: v.freefall?.token, ...args });
  f.request = packet => s.handle(packet);
  f.close = () => s.close();
  t.after(f.close);
  return f;
}

test('Windows publishes the result only alongside a frame captured after the client exits', async t => {
  for (const outcome of ['finished', 'failed', 'stopped']) {
    const f = setup(t);
    f.grant.replies = true;
    f.grant.whisper = true;
    let v = await f.op(await f.start(), 'freefall');
    if (outcome === 'stopped') v = await f.op(v, 'freefallStop');
    const child = f.runs[0];
    const hold = Promise.withResolvers();
    f.holdFrame = hold.promise;
    const before = f.calls.length;
    const stale = f.op(v);
    assert.equal(f.calls.length, before + 1);
    child.stdout.emit('data', Buffer.from('c_000000000001 ok=true\nsay: done\n'));
    child.emit('close', outcome === 'failed' ? 1 : 0);
    hold.resolve();
    const old = await stale;
    // This image may precede the last edit. Do not offer to send/stop,
    // start dictation or show a result until we have sampled again.
    assert.equal(old.freefall.state, 'stopping', outcome);
    assert.equal(old.freefall.commandRef, v.freefall.commandRef);
    assert.equal(old.freefall.lastReply, undefined);
    assert.equal(old.freefall.reason, undefined);
    assert.equal(old.freefall.stepAcknowledged, undefined);
    assert.equal(old.freefall.whisper, undefined);
    assert.equal(old.allowed.some(name => name.startsWith('freefall')), false);
    const current = await f.op(old);
    assert.equal(current.freefall.state, outcome);
    assert.equal(current.freefall.lastReply, outcome === 'finished' ? 'done' : undefined);
    assert.equal(current.freefall.stepAcknowledged, outcome === 'finished' ? undefined : true);
    assert.equal(current.freefall.whisper, true);
    assert.ok(current.allowed.includes('freefall'));
    assert.equal(f.calls.length, before + 2);
    assert.equal(f.runs.length, 1);
  }
});

test('a receipt query and an instant exit cannot pair a stale desktop with the new result', async t => {
  for (const finishOnStart of [true, false]) {
    const f = setup(t);
    const initial = await f.start();
    if (finishOnStart) f.onLaunch = c => queueMicrotask(() => c.emit('close', 0));
    const first = await f.op(initial, 'freefall');
    assert.equal(first.receipt, 'freefallStarted');
    let oldFrame = first;
    if (!finishOnStart) {
      const hold = Promise.withResolvers();
      f.holdFrame = hold.promise;
      const check = f.op(first, 'frame', { receiptFor: 1, text: undefined, freefallToken: undefined });
      f.runs[0].emit('close', 0);
      hold.resolve();
      const result = await check;
      assert.equal(result.receiptFor, 1);
      assert.equal(result.receipt, 'freefallStarted');
      oldFrame = result;
    }
    assert.equal(oldFrame.freefall.state, 'stopping');
    assert.ok(!oldFrame.allowed.includes('freefall'));
    const fresh = await f.op(oldFrame);
    assert.equal(fresh.freefall.state, 'finished');
    assert.equal(fresh.freefall.commandRef, first.freefall.commandRef);
    assert.equal(f.runs.length, 1);
  }
});

test('Windows literal typing checks the local target before launch and rotates a refused ticket', async t => {
  const f = setup(t);
  f.panel.windowsConsent = true;
  const first = await f.start();
  const text = 'type "28"';
  const rejected = await f.op(first, 'freefall', { text, typingApp: 'other', typingReady: true });
  assert.equal(f.calls.at(-1).typingApp, 'notepad');
  assert.equal(f.calls.at(-1).text, undefined);
  assert.equal(rejected.receipt, 'freefallFailed');
  assert.equal(rejected.freefall.reason, 'inputFocus');
  assert.equal(rejected.freefall.state, 'failed');
  assert.equal(rejected.freefall.draftScope, first.freefall.draftScope);
  assert.notEqual(rejected.freefall.token, first.freefall.token);
  assert.equal(f.runs.length, 0);
  f.typingReady = true;
  const old = await f.op(rejected, 'freefall', { text, freefallToken: first.freefall.token });
  assert.equal(old.receipt, 'changed');
  assert.equal(f.calls.at(-1).typingApp, undefined);
  assert.equal(f.runs.length, 0);
  const accepted = await f.op(old, 'freefall', { text });
  assert.equal(accepted.receipt, 'freefallStarted');
  assert.equal(accepted.typingReady, undefined);
  assert.equal(accepted.freefall.typingReady, undefined);
  assert.deepEqual(f.runs.map(child => child.text), [text]);
});

test('Windows checks the editor for spoken and typed Freefall instant text without rewriting it', async t => {
  // Matched as instant typing by the shipped Freefall 0.3.2 parser.
  for (const text of [
    'Type 28', 'TYPE  "28"', 'type 28', '   type “28”   ', 'please TYPE 28, please.',
    'Hey Freefall, could you type 28!', "Freefall, type '28'", 'type\u00a0"海风"',
    'Type "meet me in the park"', 'type "28" please', 'type 北京站', 'type " 28 "   ',
    'type 18-1', 'type 28.', 'type 28 please!', 'type 北京in京', 'type 28,   please.',
  ]) {
    const f = setup(t);
    f.panel.windowsConsent = true;
    const blocked = await f.op(await f.start(), 'freefall', { text });
    assert.equal(f.calls.at(-1).typingApp, 'notepad', text);
    assert.equal(f.calls.at(-1).text, undefined);
    assert.equal(f.runs.length, 0);
    assert.equal(blocked.receipt, 'freefallFailed');
    assert.equal(blocked.freefall.reason, 'inputFocus');
    f.typingReady = true;
    assert.equal((await f.op(blocked, 'freefall', { text })).receipt, 'freefallStarted');
    assert.deepEqual(f.runs.map(child => child.text), [text]);
  }
});

test('Windows leaves multi-step tasks and other verbs to Freefall without requiring initial focus', async t => {
  for (const text of [
    'type the title', 'type a reply to Anna', 'type 28 into the form', 'type 28 and press Enter',
    'click and type 28', 'Please open editor', 'type', 'prototype 28', 'typing 28', 'type 28\nand scroll down',
  ]) {
    const f = setup(t);
    f.panel.windowsConsent = true;
    assert.equal((await f.op(await f.start(), 'freefall', { text })).receipt, 'freefallStarted');
    assert.equal(f.calls.at(-1).typingApp, undefined, text);
    assert.deepEqual(f.runs.map(child => child.text), [text]);
  }
});

test('Windows literal preflight is isolated from previews, other instructions and grant changes', async t => {
  for (const [mode, text] of [['dry-run', 'type "28"'], ['background', 'scroll down']]) {
    const f = setup(t);
    f.panel.windowsConsent = true;
    f.grant.mode = mode;
    const v = await f.op(await f.start(), 'freefall', { text });
    assert.equal(f.calls.at(-1).typingApp, undefined);
    assert.equal(v.receipt, 'freefallStarted');
  }
  const f = setup(t);
  f.panel.windowsConsent = true;
  f.typingReady = true;
  const first = await f.start();
  f.grant = { ...f.grant, app: 'different' };
  const refused = await f.op(first, 'freefall', { text: 'type "海风🐘"' });
  assert.equal(f.calls.at(-1).typingApp, 'notepad');
  assert.equal(refused.receipt, 'changed');
  assert.equal(f.runs.length, 0);
});

test('Windows drafts follow the local grant even for the same application and mode', async t => {
  const f = setup(t);
  f.grant.port = 8765;
  const first = await f.start();
  const scope = first.freefall.draftScope;
  assert.ok(scope && scope !== first.freefall.token);
  const started = await f.op(first, 'freefall');
  assert.equal(started.freefall.draftScope, scope);
  assert.ok(started.freefall.commandRef);
  assert.notEqual(started.freefall.commandRef, scope);
  assert.notEqual(started.freefall.commandRef, started.freefall.token);
  assert.notEqual(started.freefall.token, first.freefall.token);
  f.runs[0].emit('close', 0);
  f.time += 1700;
  const complete = await f.op(started);
  assert.equal(complete.freefall.draftScope, scope);
  f.grant = { ...f.grant, port: 9876 };
  const changed = await f.op(complete, 'freefall');
  assert.equal(changed.receipt, 'changed');
  assert.notEqual(changed.freefall.draftScope, scope);
  assert.equal(changed.freefall.commandRef, undefined);
  assert.equal(changed.freefall.app, first.freefall.app);
  assert.equal(changed.freefall.mode, first.freefall.mode);
  assert.equal(changed.freefall.port, undefined);
  assert.equal(f.runs.length, 1);
  const rejected = await f.op(changed, 'freefall', { freefallToken: changed.freefall.draftScope });
  assert.equal(rejected.receipt, 'changed');
  assert.equal(f.runs.length, 1);
});

test('refused launch keeps a draft local but re-enabling an identical grant starts clean', async t => {
  let enabled = true;
  const grant = { app: 'notepad', mode: 'dry-run', exe: 'desktop', port: 8765 };
  const session = new FreefallSession({
    read: async () => enabled ? grant : null,
    run: () => { throw Error('launch failed'); },
  });
  t.after(() => session.close());
  const send = () => session.update('freefall', session.describe()?.token, 'text', () => true);
  await session.update('frame', undefined, undefined, () => true);
  const first = session.describe();
  assert.equal(await send(), 'freefallFailed');
  assert.notEqual(session.describe().token, first.token);
  assert.equal(session.describe().draftScope, first.draftScope);
  enabled = false;
  assert.equal(await send(), 'changed');
  assert.equal(session.describe(), undefined);
  enabled = true;
  assert.equal(await send(), 'changed');
  assert.ok(session.describe().draftScope);
  assert.notEqual(session.describe().draftScope, first.draftScope);
});

test('a lost command or stop receipt can be read once on a fresh frame, never replayed', async t => {
  const f = setup(t);
  let v = await f.start();
  assert.equal(v.freefallReceipts, 1);
  await f.op(v, 'freefall');
  v = await f.op(v, 'frame', { receiptFor: 1, text: undefined, freefallToken: undefined });
  assert.equal(v.receiptFor, 1);
  assert.equal(v.receipt, 'freefallStarted');
  assert.equal(v.freefall.state, 'running');
  assert.equal(f.runs.length, 1);
  let stops = 0;
  f.runs[0].kill = () => { stops++; return false; };
  await f.op(v, 'freefallStop');
  v = await f.op(v, 'frame', { receiptFor: 3, text: undefined, freefallToken: undefined });
  assert.equal(v.receipt, 'freefallStopFailed');
  assert.equal(v.receiptFor, 3);
  assert.equal(stops, 1);
  assert.equal(f.runs.length, 1);
  assert.ok(f.calls.slice(1).every(r => r.op === 'frame' && !r.text));
  assert.doesNotMatch(JSON.stringify(v), /向下滚动/);
  await assert.rejects(f.op(v, 'frame', { receiptFor: 3, text: undefined, freefallToken: undefined }));
});

test('a receipt query cannot smuggle an action, refer to another share or outlive the lease', async t => {
  for (const invalid of [{ receiptFor: 99 }, { lease: 'other' }, { text: 'again' },
    { freefallToken: 'old' }, { listen: true }, { base: 'stale' }, { expired: true }]) {
    const f = setup(t);
    const v = await f.start();
    await f.op(v, 'freefall');
    if (invalid.expired) f.time += 10001;
    await assert.rejects(f.op(v, 'frame', { receiptFor: 1, text: undefined, freefallToken: undefined, ...invalid }));
    assert.equal(f.runs.length, 1);
    assert.equal(f.calls.length, 2);
  }
});

test('one read may wait for a slow stop without repeating the stop or returning a stale frame', async t => {
  const f = setup(t);
  const running = await f.op(await f.start(), 'freefall');
  let stops = 0;
  f.runs[0].kill = () => { stops++; return true; };
  const hold = Promise.withResolvers();
  f.holdFrame = hold.promise;
  const stopping = f.op(running, 'freefallStop');
  f.time += 6500;
  const query = { lease: running.lease, op: 'frame', seq: 3, receiptFor: 2 };
  for (const extra of [{ lease: 'wrong' }, { seq: 4 }, { receiptFor: 1 }, { text: 'again' }, { op: 'freefallStop' }])
    await assert.rejects(f.request({ ...query, ...extra }));
  const recovery = f.request(query);
  const duplicate = f.request(query);
  hold.resolve();
  const [original, checked] = await Promise.all([stopping, recovery, assert.rejects(duplicate)]);
  assert.equal(original.receipt, 'freefallStopped');
  assert.equal(checked.receiptFor, 2);
  assert.equal(checked.receipt, original.receipt);
  assert.notEqual(checked.frame, original.frame);
  assert.equal(stops, 1);
  assert.equal(f.runs.length, 1);
  assert.equal(f.calls.length, 4);
  await assert.rejects(f.request(query));
  const next = await f.request({ lease: running.lease, op: 'frame', seq: 4 });
  assert.equal(next.receiptFor, undefined);
});

test('receipt waiter respects stale command checks, expiry and explicit disconnection', async t => {
  for (const reason of ['stale', 'expired', 'ended']) {
    const f = setup(t);
    const first = await f.start();
    const hold = Promise.withResolvers();
    f.holdFrame = hold.promise;
    const action = f.op(first, 'freefall');
    f.time += 6500;
    const check = f.request({ lease: first.lease, op: 'frame', seq: 2, receiptFor: 1 });
    if (reason === 'ended') f.close();
    if (reason === 'expired') f.time += 3500;
    hold.resolve();
    if (reason === 'stale') {
      const [original, checked] = await Promise.all([action, check]);
      assert.equal(original.receipt, 'changed');
      assert.equal(checked.receipt, 'changed');
      assert.equal(checked.receiptFor, 1);
      assert.equal(f.calls.length, 3);
    } else {
      await Promise.all([assert.rejects(action), assert.rejects(check)]);
      assert.equal(f.calls.length, 2);
    }
    assert.equal(f.runs.length, 0);
  }
});

test('a delayed confirmation recovers changed without starting a client', async t => {
  const f = setup(t);
  const first = await f.start();
  f.time += 2600;
  await f.op(first, 'freefall');
  const checked = await f.op(first, 'frame', { receiptFor: 1, text: undefined, freefallToken: undefined });
  assert.equal(checked.receipt, 'changed');
  assert.equal(checked.receiptFor, 1);
  assert.equal(f.runs.length, 0);
  assert.equal((await f.op(checked)).receiptFor, undefined);
});

test('Freefall is absent on QR, legacy, view-only or non-opted-in shares', async t => {
  for (const kind of ['qr', 'legacy', 'observe', 'off']) {
    const f = setup(t);
    if (kind === 'observe') f.allowed = [];
    if (kind === 'off') f.grant = null;
    const v = await f.start(kind !== 'qr', kind === 'legacy' ? 0 : 1);
    assert.equal(v.freefall, undefined);
    assert.ok(!v.allowed.includes('freefall'));
    await assert.rejects(f.op(v, 'freefall'));
    assert.equal(f.runs.length, 0);
  }
});

test('Windows shares only a complete last spoken line with a PC grant, even across UTF-8 chunks', async t => {
  const f = setup(t);
  f.grant.replies = true;
  let v = await f.op(await f.start(), 'freefall');
  const run = f.runs[0];
  run.stderr.emit('data', Buffer.from('say: private error\n'));
  for (const b of Buffer.from('private\r\nsay: first\nsay: 下一步往哪里滚动？\r\nlog: internal\n')) {
    run.stdout.emit('data', Buffer.from([b]));
  }
  v = await f.op(v);
  assert.equal(v.freefall.lastReply, undefined);
  run.emit('close', 0);
  v = await f.op(v);
  assert.equal(v.freefall.lastReply, '下一步往哪里滚动？');
  assert.equal(v.freefall.state, 'finished');
  assert.equal(v.freefall.question, undefined);
  assert.doesNotMatch(JSON.stringify(v), /private|first|internal/);
  f.grant = { ...f.grant, replies: false };
  f.time += 2000;
  v = await f.op(v);
  assert.equal(v.freefall.lastReply, undefined);
  f.grant = { ...f.grant, replies: true };
  f.time += 2000;
  assert.equal((await f.op(v)).freefall.lastReply, undefined);
});

test('Windows keeps continuation text out of status detection, with or without sharing replies', async t => {
  for (const replies of [true, false]) {
    const f = setup(t);
    f.grant.replies = replies;
    let v = await f.start();
    for (const text of ['第二行', 'key is not set', 'ok=false', 'stopped: 正常', 'c_12 ok=false type_not_delivered',
      'you did not accept', 'cannot reach the brain:', 'brain error stuck: demo', 'x'.repeat(8000)]) {
      v = await f.op(v, 'freefall');
      const c = f.runs.at(-1);
      const output = Buffer.from('say: 第一行\r\n' + text + '\nlog: internal\n');
      for (let i = 0; i < output.length; i += 2) c.stdout.emit('data', output.subarray(i, i + 2));
      c.emit('close', 0);
      v = await f.op(v);
      assert.equal(v.freefall.state, 'finished', text.slice(0, 32));
      assert.equal(v.freefall.lastReply, replies ? '第一行' : undefined);
      assert.equal(v.freefall.replyPreview, replies ? true : undefined);
      assert.doesNotMatch(JSON.stringify(v), /internal|第二行|type_not_delivered/);
    }
  }
});

test('Windows shares only the final say record, never a line in a diagnostic', async t => {
  const f = setup(t);
  f.grant.replies = true;
  let v = await f.start();
  for (const [out, expected, preview] of [
    ['say: 仅一行\n', '仅一行'],
    ['say: 第一行\n\n第三行', '第一行', true],
    ['say: 前一条\n第二行\nsay: 最后一条\r\nlog: test\n', '最后一条'],
    ['say: 可见\nlog: diagnostic\nsay: private\n', '可见'],
    ['log: diagnostic\nsay: private\n'],
    ['say: 可见\nlog: action stopped:\nkey is not set\nsay: private\n', '可见'],
    ['say: 可见\nreleased: input\nsay: private\n', '可见'],
    ['say: 可见\nc_000000012: input\nsay: private\n', '可见'],
  ]) {
    v = await f.op(v, 'freefall');
    assert.equal(v.freefall.replyPreview, undefined);
    const child = f.runs.at(-1);
    child.stdout.emit('data', Buffer.from(out));
    child.emit('close', 0);
    v = await f.op(v);
    assert.equal(v.freefall.lastReply, expected);
    assert.equal(v.freefall.replyPreview, preview);
    assert.doesNotMatch(JSON.stringify(v), /private|diagnostic|第三行/);
  }
});

test('Windows still reports native failures and Esc after a multiline say', async t => {
  for (const [out, err, code, state, reason] of [
    ['log: brain error max_turns: stopped', '', 0, 'failed', 'turnLimit'],
    ['stopped: Esc pressed twice', '', 0, 'stopped'],
    ['log: release failed: lost focus', '', 0, 'failed'],
    ['log: capture stopped: guard', '', 0, 'failed'],
    ['log: no frame: redirected', '', 0, 'failed'],
    ['', 'error: timed out before the task ended', 1, 'timeout'],
    ['', 'error: cannot reach the brain:', 1, 'offline'],
    ['log: brain error missing_key: Missing model key', '', 1, 'setup'],
  ]) {
    const f = setup(t);
    f.grant.replies = true;
    const v = await f.op(await f.start(), 'freefall');
    const child = f.runs[0];
    child.stdout.emit('data', Buffer.from('say: preview\n第二行\n' + out));
    child.stderr.emit('data', Buffer.from(err));
    child.emit('close', code);
    const { freefall } = await f.op(v);
    assert.equal(freefall.state, state);
    assert.equal(freefall.reason, reason);
    assert.equal(freefall.lastReply, undefined);
    assert.equal(freefall.replyPreview, undefined);
  }
});

test('Windows rechecks a revoked grant before sharing even a fast response', async t => {
  const f = setup(t);
  f.grant.replies = true;
  let v = await f.op(await f.start(), 'freefall');
  const run = f.runs[0];
  run.stdout.emit('data', Buffer.from('say: must not leave the PC'));
  f.grant = { ...f.grant, replies: false };
  run.emit('close', 0);
  v = await f.op(v);
  assert.equal(v.freefall.state, 'idle');
  assert.equal(v.freefall.lastReply, undefined);
  assert.doesNotMatch(JSON.stringify(v), /must not leave/);
});

test('Windows clears the previous response at launch and discards malformed or failed output', async t => {
  const f = setup(t);
  f.grant.replies = true;
  f.grant.mode = 'dry-run';
  let v = await f.start();
  for (const [text, code, expected] of [
    ['last', 0, 'last'], ['discard', 1], ['x'.repeat(1200), 0, 'x'.repeat(1200)],
    ['x'.repeat(1201), 0], ['x'.repeat(5000), 0], ['x\u202ebad', 0], ['\x00', 0], ['   ', 0],
  ]) {
    v = await f.op(v, 'freefall');
    assert.equal(v.freefall.lastReply, undefined);
    const run = f.runs.at(-1);
    run.stdout.emit('data', Buffer.from('say: hidden\nsay: ' + text));
    run.emit('close', code);
    v = await f.op(v);
    assert.equal(v.freefall.lastReply, expected);
  }
});

test('Freefall only receives a single approved text and cannot switch target, leak stdout, or replay', async t => {
  const f = setup(t);
  let v = await f.start();
  assert.equal(v.freefall.app, 'notepad');
  const token = v.freefall.token;
  v = await f.op(v, 'freefall', { freefallToken: 'wrong' });
  assert.equal(v.receipt, 'changed');
  assert.equal(f.runs.length, 0);
  v = await f.op(v, 'freefall', { app: 'other-app', mode: 'drive' });
  assert.equal(v.receipt, 'freefallStarted');
  assert.equal(f.runs[0].text, '向下滚动');
  assert.equal(f.runs[0].grant.app, 'notepad');
  assert.equal(f.runs[0].grant.mode, 'background');
  assert.equal(v.freefall.state, 'running');
  assert.ok(v.allowed.includes('freefallStop'));
  assert.ok(!v.allowed.includes('freefall'));
  f.runs[0].stdout.emit('data', Buffer.from('say: personal-text'));
  f.runs[0].emit('close', 0);
  v = await f.op(v);
  assert.equal(v.freefall.state, 'finished');
  assert.ok(!JSON.stringify(v).includes('personal-text'));
  v = await f.op(v, 'freefall', { freefallToken: token });
  assert.equal(v.receipt, 'changed');
  assert.equal(f.runs.length, 1);
  assert.ok(f.calls.every(c => !c.text));
});

test('Freefall never executes a stale tap or silently changes PC application scope', async t => {
  const f = setup(t);
  let v = await f.start();
  f.time += 2700;
  v = await f.op(v, 'freefall');
  assert.equal(v.receipt, 'changed');
  f.grant = { ...f.grant, app: 'calc' };
  v = await f.op(v, 'freefall');
  assert.equal(v.receipt, 'changed');
  assert.equal(v.freefall.app, 'calc');
  f.allowed = [];
  v = await f.op(v, 'freefall');
  assert.equal(v.freefall, undefined);
  assert.equal(f.runs.length, 0);
});

test('Freefall stop, authorization loss and disconnect terminate only the session child', async t => {
  for (const end of ['stop', 'revocation', 'disconnect']) {
    const f = setup(t);
    let v = await f.op(await f.start(), 'freefall');
    if (end === 'stop') {
      v = await f.op(v, 'freefallStop');
      assert.equal(v.freefall.state, 'stopping');
      assert.ok(!v.allowed.includes('freefall') && !v.allowed.includes('freefallStop'));
      f.runs[0].emit('close', null);
      assert.equal((await f.op(v)).freefall.state, 'stopped');
    } else if (end === 'revocation') {
      f.allowed = [];
      v = await f.op(v);
      assert.equal(v.freefall, undefined);
    } else f.close();
    assert.equal(f.runs[0].killed, true);
  }
});

test('a failed kill never unlocks input, only the current client can be stopped again', async t => {
  for (const failure of ['false', 'throw', 'error', 'delayedError']) {
    const f = setup(t);
    let v = await f.op(await f.start(), 'freefall');
    const before = v.freefall.token;
    const child = f.runs[0];
    child.pid = 1024;
    let calls = 0;
    child.kill = () => {
      if (++calls > 1) return true;
      if (failure === 'throw') throw Error('failed to signal');
      if (failure === 'error') child.emit('error', Error('not terminated'));
      return failure === 'error' || failure === 'delayedError';
    };
    v = await f.op(v, 'freefallStop');
    if (failure === 'delayedError') {
      assert.equal(v.freefall.state, 'stopping');
      child.emit('error', Error('asynchronous failure'));
      v = await f.op(v);
    } else assert.equal(v.receipt, 'freefallStopFailed');
    assert.equal(v.freefall.state, 'stopFailed');
    assert.ok(v.allowed.includes('freefallStop') && !v.allowed.includes('freefall'));
    v = await f.op(v, 'freefallStop', { freefallToken: before });
    assert.equal(v.receipt, 'changed');
    assert.equal(calls, 1);
    v = await f.op(v, 'freefallStop');
    assert.equal(v.freefall.state, 'stopping');
    assert.equal(calls, 2);
    assert.ok(!v.allowed.includes('freefall') && !v.allowed.includes('freefallStop'));
    const during = v.freefall.token;
    child.emit('exit', null, 'SIGTERM');
    v = await f.op(v);
    assert.equal(v.freefall.state, 'stopped');
    v = await f.op(v, 'freefall', { freefallToken: during });
    assert.equal(v.receipt, 'changed');
    assert.equal(f.runs.length, 1);
    v = await f.op(v, 'freefall');
    child.emit('close', 0);
    assert.equal((await f.op(v)).freefall.state, 'running');
    f.runs[1].emit('close', 0);
  }
});

test('reconnecting cannot control or overlap a previous Windows client while it is exiting', async t => {
  const slot = {};
  const first = setup(t, slot);
  await first.op(await first.start(), 'freefall');
  first.close();
  const next = setup(t, slot);
  next.grant.whisper = true;
  let v = await next.start();
  assert.equal(v.freefall.state, 'waitingClient');
  assert.equal(v.freefall.whisper, undefined);
  assert.ok(!v.allowed.includes('freefall') && !v.allowed.includes('freefallStop'));
  assert.equal(next.runs.length, 0);
  first.runs[0].emit('close', 0);
  v = await next.op(v);
  assert.equal(v.freefall.state, 'idle');
  assert.equal(v.freefall.whisper, true);
  v = await next.op(v, 'freefall');
  assert.equal(v.freefall.state, 'running');
  assert.equal(next.runs.length, 1);
  next.runs[0].emit('close', 0);
});

test('disconnect while waiting for a stop keeps the original deadline and never retries on the next client', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slot = {}, f = setup(t, slot), next = setup(t, slot);
  const running = await f.op(await f.start(), 'freefall');
  const child = f.runs[0];
  let attempts = 0;
  child.kill = () => { ++attempts; return true; };
  await f.op(running, 'freefallStop');
  f.time = 4200;
  f.close();
  const waiting = await next.start();
  assert.equal(waiting.freefall.state, 'waitingClient');
  t.mock.timers.tick(799);
  assert.equal(attempts, 1);
  t.mock.timers.tick(1);
  assert.equal(attempts, 2);
  assert.equal(slot.child, child);
  child.emit('exit', null, 'SIGTERM');
  const available = await next.op(waiting);
  assert.equal(available.freefall.state, 'idle');
  await next.op(available, 'freefall');
  child.emit('error', Error('late failure'));
  child.emit('close', null);
  t.mock.timers.tick(6000);
  assert.equal(attempts, 2);
  assert.equal(slot.child, next.runs[0]);
  assert.equal(next.runs[0].killed, false);
  next.runs[0].emit('close', 0);
});

test('late signal errors after disconnect trigger at most two retries, even with duplicate errors', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup(t);
  await f.op(await f.start(), 'freefall');
  const child = f.runs[0];
  let attempts = 0;
  child.kill = () => { ++attempts; return true; };
  f.close();
  for (const [i, wait] of [300, 750].entries()) {
    child.emit('error', Error('signal rejected later'));
    t.mock.timers.tick(wait - 1);
    child.emit('error', Error('same failure'));
    assert.equal(attempts, i + 1);
    t.mock.timers.tick(1);
    assert.equal(attempts, i + 2);
  }
  child.emit('error', Error('unavailable'));
  t.mock.timers.tick(80000);
  assert.equal(attempts, 3);
  assert.equal(f.runs.length, 1);
  child.emit('close', null);
});

test('revocation, reapproval and disconnect share one stop budget until actual exit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slot = {}, f = setup(t, slot);
  const running = await f.op(await f.start(), 'freefall');
  const child = f.runs[0];
  let attempts = 0;
  child.kill = () => { ++attempts; return true; };
  const grant = f.grant;
  f.grant = null;
  const revoked = await f.op(running);
  assert.equal(revoked.freefall, undefined);
  f.grant = grant;
  const reapproved = await f.op(revoked);
  assert.equal(reapproved.freefall.state, 'waitingClient');
  assert.equal(reapproved.freefall.commandRef, undefined);
  t.mock.timers.tick(5000);
  assert.equal(attempts, 2);
  f.close();
  t.mock.timers.tick(4999);
  assert.equal(attempts, 2);
  t.mock.timers.tick(1);
  t.mock.timers.tick(80000);
  assert.equal(attempts, 3);
  assert.equal(slot.child, child);
  assert.equal(f.runs.length, 1);
  child.emit('exit', null, 'SIGTERM');
  assert.equal(slot.child, null);
});

test('revocation is still monitored after a failed stop even if the phone stops polling', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const f = setup(t);
  const running = await f.op(await f.start(), 'freefall');
  const child = f.runs[0];
  let attempts = 0;
  child.kill = () => ++attempts > 1;
  const refused = await f.op(running, 'freefallStop');
  assert.equal(refused.freefall.state, 'stopFailed');
  t.mock.timers.tick(1000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 1); // Still connected. Leave manual retry available.
  f.grant = null;
  t.mock.timers.tick(300);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(300);
  assert.equal(attempts, 2);
  child.emit('exit', null, 'SIGTERM');
  t.mock.timers.tick(10000);
  assert.equal(attempts, 2);
});

test('an async failure cannot rearm retries after the OS has confirmed exit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup(t);
  await f.op(await f.start(), 'freefall');
  const child = f.runs[0];
  let attempts = 0;
  child.kill = () => {
    ++attempts;
    child.emit('error', Error('synchronous error'));
    return false;
  };
  f.close();
  child.exitCode = 1;
  child.emit('error', Error('late failure'));
  t.mock.timers.tick(1000);
  assert.equal(attempts, 1);
  child.emit('exit', 1);
  t.mock.timers.tick(10000);
  assert.equal(attempts, 1);
});

test('an unconfirmed signal reopens only stop, never another task', async t => {
  const f = setup(t);
  f.grant.whisper = true;
  const running = await f.op(await f.start(), 'freefall');
  let attempts = 0;
  const child = f.runs[0];
  child.kill = () => { ++attempts; return true; };
  let v = await f.op(running, 'freefallStop');
  assert.equal(v.freefall.state, 'stopping');
  f.time += 4900;
  v = await f.op(v);
  assert.equal(v.freefall.state, 'stopping');
  f.time += 200;
  v = await f.op(v);
  assert.equal(v.freefall.state, 'stopFailed');
  assert.equal(v.freefall.whisper, undefined);
  assert.ok(v.allowed.includes('freefallStop') && !v.allowed.includes('freefall'));
  assert.equal(attempts, 1);
  v = await f.op(v, 'freefallStop', { freefallToken: running.freefall.token });
  assert.equal(v.receipt, 'changed');
  v = await f.op(v, 'freefallStop');
  assert.equal(attempts, 2);
  assert.equal(v.freefall.state, 'stopping');
  child.emit('exit', null, 'SIGTERM');
  v = await f.op(v);
  assert.equal(v.freefall.state, 'stopped');
  assert.ok(v.allowed.includes('freefall'));
  assert.equal(f.runs.length, 1);
});

test('a stop racing delayed stdio does not overwrite a completed result', async t => {
  const f = setup(t);
  f.grant.replies = true;
  let v = await f.op(await f.start(), 'freefall');
  const child = f.runs[0];
  child.exitCode = 0;
  child.emit('exit', 0);
  v = await f.op(v, 'freefallStop');
  assert.equal(v.receipt, 'changed');
  assert.equal(child.killed, false);
  child.stdout.emit('data', Buffer.from('say: 已完成\n'));
  child.emit('close', 0);
  v = await f.op(v);
  assert.equal(v.freefall.state, 'finished');
  assert.equal(v.freefall.lastReply, '已完成');
});

test('delayed stdio cannot hold the slot forever after confirmed exit', async t => {
  const slot = {};
  const first = setup(t, slot);
  const next = setup(t, slot);
  let v = await first.op(await first.start(), 'freefall');
  const child = first.runs[0];
  child.emit('exit', 0);
  const before = await next.start();
  assert.equal(before.freefall.state, 'waitingClient');
  await new Promise(resolve => setTimeout(resolve, 2500));
  v = await first.op(v);
  assert.equal(v.freefall.state, 'timeout');
  const available = await next.op(before);
  assert.equal(available.freefall.state, 'idle');
  const active = await next.op(available, 'freefall');
  child.emit('close', 0);
  assert.equal((await next.op(active)).freefall.state, 'running');
  assert.equal((await first.op(v)).freefall.state, 'waitingClient');
  next.runs[0].emit('close', 0);
});

test('a real subprocess stays reserved through a refused stop, retry and actual OS exit', async t => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  let child;
  let runs = 0;
  const session = new FreefallSession({
    read: async () => ({ app: 'test', mode: 'background' }),
    run() {
      ++runs;
      child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      return child;
    },
  });
  const send = op => session.update(op, session.describe()?.token, 'test', () => true);
  await send('begin');
  assert.equal(await send('freefall'), 'freefallStarted');
  const terminate = child.kill.bind(child);
  t.after(() => {
    if (child.exitCode == null && child.signalCode == null) terminate();
    session.close();
  });
  await once(child, 'spawn');
  const closed = once(child, 'close');
  child.kill = () => false;
  assert.equal(await send('freefallStop'), 'freefallStopFailed');
  assert.equal(session.describe().state, 'stopFailed');
  assert.equal(await send('freefall'), 'changed');
  assert.equal(runs, 1);
  child.kill = terminate;
  assert.equal(await send('freefallStop'), 'freefallStopped');
  assert.equal(session.describe().state, 'stopping');
  await closed;
  assert.equal(session.describe().state, 'stopped');
  assert.equal(runs, 1);
});

test('a watchdog stop keeps the slot until close and preserves timeout on late success', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true,
  });
  const s = new FreefallSession({ read: async () => ({ app: 'test', mode: 'background' }), run: () => child });
  const send = op => s.update(op, s.describe()?.token, 'scroll down', () => true);
  await send('begin');
  await send('freefall');
  const initial = s.describe();
  s.stop('timeout');
  assert.equal(s.describe().state, 'stopping');
  assert.notEqual(s.describe().token, initial.token);
  assert.ok(initial.commandRef);
  assert.equal(s.describe().commandRef, initial.commandRef);
  assert.equal(await send('freefall'), 'changed');
  child.stdout.emit('data', Buffer.from('c_123 ok=true'));
  child.emit('close', 0);
  assert.equal(s.describe().state, 'timeout');
  assert.notEqual(s.describe().token, initial.token);
  assert.equal(s.describe().commandRef, initial.commandRef);
  assert.equal(await s.update('freefall', initial.commandRef, 'scroll down', () => true), 'changed');
  assert.equal(await send('freefall'), 'freefallStarted');
  assert.notEqual(s.describe().commandRef, initial.commandRef);
  child.emit('close', 0);
  s.close();
});

test('Freefall retries slow initial permission checks and stops on local opt-out', async () => {
  let enabled = true;
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: new EventEmitter(), kill() { this.killed = true; },
  });
  const session = new FreefallSession({
    read: async () => enabled ? { app: 'notepad', mode: 'dry-run', exe: 'desktop' } : null,
    run: () => child,
  });
  await session.update('begin', '', '', () => false);
  assert.equal(session.describe(), undefined);
  await session.update('frame', '', '', () => true);
  const token = session.describe().token;
  await session.update('freefall', token, 'scroll down', () => true);
  enabled = false;
  await session.update('frame', '', '', () => true);
  assert.equal(child.killed, true);
  assert.equal(session.describe(), undefined);
});

test('Freefall reports a stopped local brain even when stderr arrives in fragments', async t => {
  const f = setup(t);
  const v = await f.op(await f.start(), 'freefall');
  const child = f.runs[0];
  child.stderr.emit('data', Buffer.from('error: cannot reach the '));
  child.stderr.emit('data', Buffer.from('brain: (os error 10061)'));
  child.emit('close', 1);
  const result = await f.op(v);
  assert.equal(result.freefall.state, 'offline');
  assert.equal(f.runs.length, 1);
  assert.ok(result.allowed.includes('freefall'));
});

test('Freefall reports refusal, consent and simulation separately from completion', async t => {
  for (const [line, code, state] of [['cmd ok=false', 0, 'failed'], ['no screen sent: you did not accept', 1, 'consent'],
    ['missing key', 1, 'setup'], ['', 1, 'failed'], ['', 0, 'planned']]) {
    const f = setup(t);
    f.grant.mode = 'dry-run';
    const v = await f.op(await f.start(), 'freefall');
    f.runs[0].stderr.emit('data', Buffer.from(line));
    f.runs[0].emit('close', code);
    assert.equal((await f.op(v)).freefall.state, state);
  }
});

test('Freefall endpoint belongs to the PC grant and changes cancel an active task and revoke the ticket', async t => {
  const f = setup(t);
  f.grant.port = 28769;
  let v = await f.start();
  const old = v.freefall.token;
  assert.equal(v.freefall.port, undefined);
  v = await f.op(v, 'freefall', { port: 30000, brain: 'ws://example.invalid' });
  assert.equal(f.runs[0].grant.port, 28769);
  assert.equal(v.freefall.state, 'running');
  f.grant = { ...f.grant, port: 28768 };
  v = await f.op(v);
  assert.equal(f.runs[0].killed, true);
  assert.equal(v.freefall.state, 'waitingClient');
  assert.equal(v.allowed.includes('freefall'), false);
  f.runs[0].emit('close', null);
  v = await f.op(v);
  assert.equal(v.freefall.state, 'idle');
  assert.notEqual(v.freefall.token, old);
  const offered = v.freefall.token;
  f.grant = { ...f.grant, port: 28767 };
  v = await f.op(v, 'freefall', { freefallToken: offered });
  assert.equal(v.receipt, 'changed');
  assert.equal(f.runs.length, 1);
});

test('only the guarded client can report a blocked repeated write, even with a misleading reply', async t => {
  for (const guardTyping of [false, true]) {
    const f = setup(t);
    f.grant = { ...f.grant, guardTyping, replies: true };
    let v = await f.start();
    assert.equal(v.freefall.guardTyping, guardTyping || undefined);
    v = await f.op(v, 'freefall');
    const c = f.runs[0];
    c.stdout.emit('data', Buffer.from('c_000001 ok=true\nsay: 完成\nkhlink: repeated typing blocked\n'));
    c.emit('close', 42);
    v = await f.op(v);
    assert.equal(v.freefall.state, 'failed');
    assert.equal(v.freefall.reason, guardTyping ? 'repeatBlocked' : 'partial');
    assert.equal(v.freefall.stepAcknowledged, true);
    assert.equal(v.freefall.lastReply, undefined);
    assert.equal(f.runs.length, 1);
  }
});

test('the PC revokes a running task without another phone frame and discards the late reply', async t => {
  const f = setup(t);
  f.grant.replies = true;
  let v = await f.op(await f.start(), 'freefall');
  const old = v.freefall;
  const child = f.runs[0];
  f.grant = { ...f.grant, approval: 'b'.repeat(32) };
  // Even a silent phone must not keep the Windows grant alive.
  for (let i = 0; i < 40 && !child.killed; i++) await new Promise(done => setTimeout(done, 25));
  assert.equal(child.killed, true);
  child.stdout.emit('data', Buffer.from('c_1 ok=true\nsay: old reply\n'));
  child.emit('close', 0);
  v = await f.op(v);
  assert.equal(v.freefall.state, 'idle');
  assert.notEqual(v.freefall.token, old.token);
  assert.notEqual(v.freefall.draftScope, old.draftScope);
  assert.equal(v.freefall.lastReply, undefined);
  assert.equal(v.freefall.commandRef, undefined);
  assert.equal((await f.op(v, 'freefall', { freefallToken: old.token })).receipt, 'changed');
  assert.equal(f.runs.length, 1);
});

test('a late desktop read cannot undo revocation, and a failed kill cannot free the slot', async t => {
  const grant = { mode: 'background', app: 'notepad', exe: 'desktop' };
  let read = async () => grant;
  let attempts = 0;
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: new EventEmitter(),
    kill() { return ++attempts > 1; },
  });
  const slot = {};
  const session = new FreefallSession({ slot, read: () => read(), run: () => child });
  t.after(() => { child.emit('close', null); session.close(); });
  const poll = () => session.update('frame', '', '', () => true);
  await poll();
  const old = session.describe();
  await session.update('freefall', old.token, 'scroll', () => true);
  let release;
  read = () => new Promise(resolve => { release = () => resolve(grant); });
  const pending = poll();
  read = async () => null;
  for (let i = 0; i < 40 && !attempts; i++) await new Promise(done => setTimeout(done, 25));
  assert.equal(attempts, 1);
  release();
  await pending;
  assert.equal(session.describe(), undefined);
  for (let i = 0; i < 40 && attempts < 2; i++) await new Promise(done => setTimeout(done, 25));
  assert.equal(attempts, 2);
  assert.equal(slot.child, child);
  read = async () => ({ ...grant, approval: 'c'.repeat(32) });
  await poll();
  assert.equal(session.describe().state, 'waitingClient');
  assert.notEqual(session.describe().draftScope, old.draftScope);
  assert.equal(slot.child, child);
  child.emit('close', null);
  assert.equal(slot.child, null);
  assert.equal(session.describe().state, 'idle');
});

test('switching repeat protection invalidates pending commands and drafts', async t => {
  const f = setup(t);
  const start = await f.start();
  f.grant = { ...f.grant, guardTyping: true };
  const v = await f.op(start, 'freefall');
  assert.equal(v.receipt, 'changed');
  assert.notEqual(v.freefall.draftScope, start.freefall.draftScope);
  assert.equal(f.runs.length, 0);
});

test('Freefall returns safe failure hints even with interleaved process streams, never resubmits', async t => {
  for (const [line, reason] of [
    ['log: brain error max_turns: Stopped after 6 turns', 'turnLimit'],
    ['log: brain error stuck: Stopped: the same text was typed in 2 turns', 'repeatInput'],
    ['log: brain error stuck: Stopped: no progress', 'stuck'],
    ['c_000000000001 ok=false off_target_window', 'offTarget'],
  ]) {
    const f = setup(t);
    let v = await f.op(await f.start(), 'freefall');
    const c = f.runs[0];
    c.stdout.emit('data', Buffer.from(line.slice(0, 21)));
    c.stderr.emit('data', Buffer.from('private diagnostic'.repeat(10)));
    c.stdout.emit('data', Buffer.from(line.slice(21)));
    if (reason !== 'turnLimit') c.stderr.emit('data', Buffer.from('error: task stopped'));
    c.emit('close', reason === 'turnLimit' ? 0 : 1);
    v = await f.op(v);
    assert.equal(v.freefall.state, 'failed');
    assert.equal(v.freefall.reason, reason);
    assert.equal(f.runs.length, 1);
    assert.ok(!JSON.stringify(v).includes('diagnostic'));
    v = await f.op(v, 'freefall');
    assert.equal(v.freefall.reason, undefined);
  }
});

test('stopping after an acknowledged step keeps the warning only until the grant changes', async t => {
  const f = setup(t);
  let v = await f.op(await f.start(), 'freefall');
  const child = f.runs[0];
  child.stdout.emit('data', Buffer.from('c_000000000001 ok=true\n'));
  v = await f.op(v, 'freefallStop');
  assert.equal(v.freefall.stepAcknowledged, undefined);
  child.emit('close', 1);
  v = await f.op(v);
  assert.equal(v.freefall.state, 'stopped');
  assert.equal(v.freefall.stepAcknowledged, true);
  f.grant = { ...f.grant, approval: 'a'.repeat(32) };
  f.time += 2000;
  v = await f.op(v);
  assert.equal(v.freefall.state, 'idle');
  assert.equal(v.freefall.stepAcknowledged, undefined);
});

test('Freefall reports a prior successful step on interruption only for this live background command', async t => {
  const ack = 'c_000000000001 ok=true \r\n';
  const limit = 'log: brain error max_turns: Stopped after 1 turn';
  for (const [output, mode, expected] of [
    [ack + limit, 'background', true],
    [limit, 'background', undefined],
    ['say: example\n' + ack + limit, 'background', undefined],
    [ack + limit, 'dry-run', undefined],
  ]) {
    const f = setup(t);
    f.grant.mode = mode;
    let v = await f.op(await f.start(), 'freefall');
    const c = f.runs[0];
    c.stdout.emit('data', Buffer.from(output.slice(0, 19)));
    c.stdout.emit('data', Buffer.from(output.slice(19)));
    c.emit('close', 1);
    v = await f.op(v);
    assert.equal(v.freefall.reason, 'turnLimit');
    assert.equal(v.freefall.state, 'failed');
    assert.equal(v.freefall.stepAcknowledged, expected);
    assert.ok(!JSON.stringify(v).includes('c_000000000001'));
    v = await f.op(v, 'freefall');
    assert.equal(v.freefall.stepAcknowledged, undefined);
    f.runs[1].stdout.emit('data', Buffer.from(limit));
    f.runs[1].emit('close', 1);
    assert.equal((await f.op(v)).freefall.stepAcknowledged, undefined);
  }
});

test('Freefall separates acknowledged actions from the task result and never replays a failed tap', async t => {
  const acted = 'c_000000000001 ok=true \r\n';
  const hint = 'Missing model key. Set FIXTURE_API_KEY in your user environment variables, then restart the brain and Freefall.\n';
  for (const [out, error, code, state, reason, mode] of [
    [acted, 'error: timed out before the task ended', 1, 'timeout'],
    [acted, 'error: task stopped', 1, 'failed', 'partial'],
    [acted, 'error: connection lost', 1, 'failed', 'partial'],
    [acted + 'c_000000000002 ok=false target_lost', '', 0, 'failed', 'partial'],
    [acted + 'log: brain error max_turns: Stopped after 1 turn', '', 1, 'failed', 'turnLimit'],
    [acted, 'error: task stopped', 1, 'failed', undefined, 'dry-run'],
    [hint + acted, '', 0, 'finished'],
    [hint + acted, '', 0, 'planned', undefined, 'dry-run'],
    [hint, 'error: Missing model key', 1, 'setup'],
    [hint + acted + 'log: brain error missing_key: Missing model key', '', 1, 'failed', 'partial'],
    ['say: Missing model key. ok=false. timed out before the task ended', '', 0, 'finished'],
    ['say: c_000000000001 ok=true', 'error: task stopped', 1, 'failed'],
    ['c_000000000001 ok=false', 'error: task stopped', 1, 'failed'],
  ]) {
    const f = setup(t);
    f.grant.mode = mode || 'background';
    const first = await f.start();
    const v = await f.op(first, 'freefall');
    const child = f.runs[0];
    for (let i = 0; i < Math.max(out.length, error.length); i += 3) {
      child.stdout.emit('data', Buffer.from(out.slice(i, i + 3)));
      child.stderr.emit('data', Buffer.from(error.slice(i, i + 3)));
    }
    child.emit('close', code);
    const result = await f.op(v);
    assert.equal(result.freefall.state, state, out + error);
    assert.equal(result.freefall.reason, reason, out + error);
    const interrupted = ['stopped', 'timeout', 'failed'].includes(state);
    const acknowledged = mode !== 'dry-run' && interrupted && out.includes(acted);
    assert.equal(result.freefall.stepAcknowledged, acknowledged ? true : undefined, out + error);
    assert.ok(!JSON.stringify(result).includes('FIXTURE_API_KEY'));
    const stale = await f.op(result, 'freefall', { freefallToken: first.freefall.token });
    assert.equal(stale.receipt, 'changed');
    assert.equal(f.runs.length, 1);
  }
});

test('a frame-bound read seals one lost command slot before a late Windows command can run', async t => {
  const f = setup(t);
  const v = await f.start();
  const command = { op: 'freefall', frame: v.frame, lease: v.lease, seq: 1, text: '向下滚动', freefallToken: v.freefall.token };
  const query = { op: 'frame', lease: v.lease, seq: 2, receiptFor: 1, receiptFrame: v.frame };
  const fresh = await f.request(query);
  assert.equal(v.freefallReceiptFrame, 1);
  assert.equal(fresh.receipt, 'freefallNotReceived');
  assert.equal(fresh.receiptFor, 1);
  assert.equal(fresh.receiptFrame, v.frame);
  assert.notEqual(fresh.frame, v.frame);
  assert.equal(fresh.unchanged, undefined);
  assert.ok(fresh.allowed.includes('freefall'));
  await assert.rejects(f.request(command));
  await assert.rejects(f.request(query));
  assert.equal(f.runs.length, 0);
  const accepted = await f.request({ ...command, seq: 3, frame: fresh.frame, freefallToken: fresh.freefall.token });
  assert.equal(accepted.receipt, 'freefallStarted');
  assert.equal(f.runs.length, 1);
  const stop = { op: 'freefallStop', lease: v.lease, seq: 4, frame: accepted.frame, freefallToken: accepted.freefall.token };
  const live = await f.request({ ...query, seq: 5, receiptFor: 4, receiptFrame: accepted.frame });
  assert.equal(live.receipt, 'freefallStopNotReceived');
  assert.equal(live.freefall.state, 'running');
  await assert.rejects(f.request(stop));
  assert.equal(f.runs[0].killed, false);
  assert.equal((await f.request({ ...stop, seq: 6, frame: live.frame })).receipt, 'freefallStopped');
  assert.equal(f.runs[0].killed, true);
});

test('a gap read must match the active frame, lease, capability and exactly one missing sequence', async t => {
  const f = setup(t);
  const v = await f.start();
  const query = { op: 'frame', lease: v.lease, seq: 2, receiptFor: 1, receiptFrame: v.frame };
  for (const override of [{ receiptFrame: undefined }, { receiptFrame: 'old' }, { seq: 3 },
    { receiptFor: 0 }, { receiptFor: 2 }, { receiptFor: undefined }, { lease: 'other' },
    { op: 'freefall' }, { text: 'again' }, { freefallToken: 'other' }, { cancelThrough: 1 },
    { refreshAfter: v.frame }, { replaceFrame: v.frame }, { frame: v.frame }, { base: v.frame }]) {
    await assert.rejects(f.request({ ...query, ...override }));
  }
  assert.equal(f.calls.length, 1);
  const accepted = await f.op(v, 'freefall');
  await assert.rejects(f.request({ ...query, receiptFrame: accepted.frame }));
  const actual = await f.request(query);
  assert.equal(actual.receipt, 'freefallStarted');
  assert.equal(actual.receiptFrame, v.frame);
  assert.notEqual(actual.frame, accepted.frame);
  assert.equal(f.runs.length, 1);
  for (const account of [true, false]) {
    const other = setup(t);
    const disabled = await other.start(account, account ? 0 : 1);
    await assert.rejects(other.request({ ...query, lease: disabled.lease, receiptFrame: disabled.frame }));
    assert.equal(other.calls.length, 1);
  }
});

test('a late command is blocked even while the replacement desktop image is being captured', async t => {
  const f = setup(t);
  const v = await f.start();
  let release;
  f.holdFrame = new Promise(resolve => { release = resolve; });
  const pending = f.request({ op: 'frame', lease: v.lease, seq: 2, receiptFor: 1, receiptFrame: v.frame });
  const late = f.op(v, 'freefall');
  release();
  const results = await Promise.allSettled([pending, late]);
  assert.equal(results[0].value?.receipt, 'freefallNotReceived');
  assert.equal(results[1].status, 'rejected');
  assert.equal(f.runs.length, 0);
});

test('Windows distinguishes refused typing from uncertain readback and partial execution', async t => {
  const denied = 'log: confirm false: type [typed 7 chars] (the focused element is unknown)\r\n';
  const blocked = 'log: brain error instant: “type [typed 7 chars]” did not run: blocked by the safety gate\r\n';
  const unchanged = "c_000000000001 ok=false type_not_delivered: the target control's text did not change\r\n";
  for (const [output, error, code, state, reason] of [
    [denied + blocked, 'error: task stopped', 1, 'failed', 'inputFocus'],
    [blocked, '', 0, 'failed', 'inputBlocked'],
    [unchanged, '', 0, 'failed', 'inputUnverified'],
    ['c_000000000002 ok=true\r\n' + denied + blocked, 'error: task stopped', 1, 'failed', 'partial'],
    ['c_000000000002 ok=true\r\n' + unchanged, '', 0, 'failed', 'partial'],
    ['say: ' + blocked, '', 0, 'finished'],
    ['say: ' + unchanged, '', 0, 'finished'],
    [denied, 'error: connection lost', 1, 'failed'],
    ['c_000000000001 ok=true\r\n', '', 0, 'finished'],
  ]) {
    const f = setup(t);
    const started = await f.op(await f.start(), 'freefall', { text: 'type "abc def"' });
    const data = Buffer.from(output);
    for (const b of data) f.runs[0].stdout.emit('data', Buffer.from([b]));
    f.runs[0].stderr.emit('data', Buffer.from(error));
    f.runs[0].emit('close', code);
    const result = await f.op(started);
    assert.equal(result.freefall.state, state, output);
    assert.equal(result.freefall.reason, reason, output);
    assert.equal(f.runs.length, 1);
    assert.ok(!JSON.stringify(result).includes('abc def'));
    assert.ok(!JSON.stringify(result).includes('typed 7 chars'));
  }
});
