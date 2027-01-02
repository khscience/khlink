'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once, EventEmitter } = require('node:events');
const { SkydiveShare } = require('../src/skydive-share');
const { FreefallSession } = require('../src/freefall');
const { localWhisper, voiceWave, LocalDictation } = require('../src/freefall-voice');

const packet = Buffer.alloc(1444);
packet[3] = 3;
packet.fill(0x77, 4);
const clips = Array(6).fill(packet.toString('base64'));

function setup(t, transcribe) {
  const f = { grant: { app: 'notepad', exe: 'desk', mode: 'dry-run', whisper: true },
    allowed: ['draft'], calls: 0, time: 100 };
  const s = new SkydiveShare({
    start: () => ({
      async read() { return { state: 'sharing', allowed: f.allowed, jpeg: 'ZmFrZQ==', status: 'unknown' }; },
      close() {},
    }), now: () => f.time,
    freefall: () => new FreefallSession({
      read: async () => f.read ? f.read() : f.grant, now: () => f.time,
      run: (_, text) => f.start ? f.start(text) : assert.fail('dictation must never start Freefall'),
      transcribe: async (wave, signal) => {
        f.calls++;
        return transcribe ? transcribe(wave, signal) : '向下滚动';
      },
    }),
  });
  t.after(() => s.close());
  f.open = (account = true) => s.handle({ op: 'begin', attempt: 1, preview: 2, freefall: 1 }, account ? 'a'.repeat(64) : undefined);
  f.ask = (v, n = 1, extra = {}) => s.handle({ op: 'freefallDictate', lease: v.lease, freefallToken: v.freefall?.token, n, clips, ...extra });
  f.readBack = (v, n = 1, extra = {}) => s.handle({ op: 'freefallDictateRead', lease: v.lease, freefallToken: v.freefall.token, n, ...extra });
  f.frame = (v, seq = 1) => s.handle({ op: 'frame', seq, lease: v.lease });
  f.cancel = (v, n, token = v.freefall.token) => s.handle({ op: 'freefallDictateCancel', lease: v.lease, freefallToken: token, n });
  f.command = (v, seq, extra) => s.handle({ op: 'freefall', seq, frame: v.frame, lease: v.lease,
    text: '向下滚动', freefallToken: v.freefall.token, ...extra });
  f.close = () => s.close();
  return f;
}

test('dictation is a separate opt-in and never uses the Skydive audio sink or screen sequence', async t => {
  for (const kind of ['qr', 'read', 'off', 'ok']) {
    const f = setup(t);
    if (kind === 'read') f.allowed = [];
    if (kind === 'off') f.grant.whisper = false;
    const v = await f.open(kind !== 'qr');
    if (kind !== 'ok') {
      assert.ok(!v.freefall?.whisper);
      await assert.rejects(f.ask(v));
      assert.equal(f.calls, 0);
      continue;
    }
    assert.equal(v.freefall.whisper, true);
    await assert.rejects(f.ask(v, 1, { freefallToken: 'wrong' }));
    assert.deepEqual(await f.ask(v), { state: 'dictation', n: 1, text: '向下滚动' });
    await assert.rejects(f.ask(v));
    const next = await f.frame(v);
    assert.equal(next.freefall.token, v.freefall.token);
    assert.equal(next.freefall.state, 'idle');
    assert.ok(!JSON.stringify(next).includes('向下'));
    assert.equal(f.calls, 1);
  }
});

test('a slow unchanged settings refresh must not drop a concurrent utterance', async t => {
  const f = setup(t);
  const v = await f.open();
  f.time += 1600;
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  f.read = async () => {
    f.read = null; // Only the preview's read blocks. The upload checks its own grant.
    await waiting;
    return f.grant;
  };
  const frame = f.frame(v);
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.equal((await f.ask(v)).text, '向下滚动');
    assert.equal(f.calls, 1);
  } finally {
    release();
    assert.equal((await frame).freefall.token, v.freefall.token);
  }
});

test('a transient settings read failure recovers without reusing old consent or polling every frame', async t => {
  const f = setup(t);
  let reads = 0;
  f.read = async () => {
    if (++reads === 2) throw Error('file temporarily unavailable');
    return f.grant;
  };
  const initial = await f.open();
  f.time += 1600;
  const lost = await f.frame(initial);
  assert.equal(lost.freefall, undefined);
  await assert.rejects(f.ask(initial));
  f.time += 500;
  assert.equal((await f.frame(lost, 2)).freefall, undefined);
  assert.equal(reads, 2);
  f.time += 5000;
  const back = await f.frame(lost, 3);
  assert.equal(back.freefall?.app, 'notepad');
  assert.notEqual(back.freefall.token, initial.freefall.token);
  await assert.rejects(f.ask(initial));
  assert.equal((await f.ask(back, 2)).text, '向下滚动');
  assert.equal(f.calls, 1);
});

test('idle phone learns about local settings changes before uploading', async t => {
  const f = setup(t);
  const v = await f.open();
  f.grant = { ...f.grant, app: 'another' };
  f.time += 1600;
  const after = await f.frame(v);
  assert.notEqual(after.freefall.token, v.freefall.token);
  assert.equal(after.freefall.app, 'another');
  await assert.rejects(f.ask(v));
  f.grant = null;
  f.time += 1600;
  assert.equal((await f.frame(after, 2)).freefall, undefined);
  assert.equal(f.calls, 0);
});

test('cancel retires only its own upload, including reordered requests', async t => {
  const pending = [];
  const f = setup(t, (_, signal) => new Promise(resolve => pending.push({ resolve, signal })));
  const v = await f.open();
  await f.cancel(v, 1);
  await assert.rejects(f.ask(v, 1));
  const first = assert.rejects(f.ask(v, 2));
  await new Promise(resolve => setImmediate(resolve));
  await f.cancel(v, 2, 'wrong');
  assert.equal(pending[0].signal.aborted, false);
  await f.cancel(v, 2);
  assert.equal(pending[0].signal.aborted, true);
  const second = f.ask(v, 3);
  await new Promise(resolve => setImmediate(resolve));
  pending[0].resolve('late');
  await first;
  await f.cancel(v, 2);
  assert.equal(pending[1].signal.aborted, false);
  pending[1].resolve('new');
  assert.equal((await second).text, 'new');
  assert.equal((await f.frame(v)).freefall.token, v.freefall.token);
});

test('a replacement cancels only abandoned dictation, even if the original cancel was lost', async t => {
  const pending = [];
  const f = setup(t, (_, signal) => new Promise(resolve => pending.push({ resolve, signal })));
  const v = await f.open();
  const first = assert.rejects(f.ask(v, 1, { wantReceipt: 1 }));
  await new Promise(resolve => setImmediate(resolve));
  for (const invalid of [{}, { cancelThrough: 0 }, { cancelThrough: '1' }, { cancelThrough: 2 },
    { cancelThrough: 1, clips: [] }, { cancelThrough: 1, freefallToken: 'wrong' }]) {
    await assert.rejects(f.ask(v, 2, invalid));
  }
  // A matching ticket cannot replace an upload through a changed desktop grant.
  f.grant = { ...f.grant, app: 'other' };
  await assert.rejects(f.ask(v, 2, { cancelThrough: 1 }));
  f.grant = { ...f.grant, app: 'notepad' };
  assert.equal(pending[0].signal.aborted, false);
  assert.equal(f.calls, 1);

  const next = f.ask(v, 2, { cancelThrough: 1, wantReceipt: 1 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending[0].signal.aborted, true);
  assert.equal(f.calls, 2);
  await f.cancel(v, 1); // late cancel must not stop clip 2
  assert.equal(pending[1].signal.aborted, false);
  pending[1].resolve('第二句');
  assert.equal((await next).text, '第二句');
  pending[0].resolve('迟到的第一句');
  await first;
  await assert.rejects(f.readBack(v, 1));
  assert.equal((await f.readBack(v, 2)).text, '第二句');
  await assert.rejects(f.ask(v, 2, { cancelThrough: 1 }));
  assert.equal(f.calls, 2);
});

test('computer revocation cancels ongoing transcription without a phone poll', async t => {
  let signal;
  const f = setup(t, (wave, controller) => new Promise(resolve => {
    signal = controller;
    signal.addEventListener('abort', () => resolve('old text'), { once: true });
  }));
  const v = await f.open();
  const uploading = assert.rejects(f.ask(v));
  await new Promise(done => setImmediate(done));
  assert.ok(signal && !signal.aborted);
  f.grant = null;
  for (let i = 0; i < 40 && !signal.aborted; i++) await new Promise(done => setTimeout(done, 25));
  assert.ok(signal.aborted);
  await uploading;
  assert.equal((await f.frame(v)).freefall, undefined);
  await assert.rejects(f.readBack(v));
});

test('cancellation or an expired grant while checking a replacement prevents the new transcription', async t => {
  for (const change of ['cancel', 'revoke']) {
    let finish, release;
    const f = setup(t, () => new Promise(resolve => { finish = resolve; }));
    const v = await f.open();
    const first = assert.rejects(f.ask(v, 1));
    await new Promise(resolve => setImmediate(resolve));
    f.read = () => new Promise(resolve => { release = resolve; });
    const second = assert.rejects(f.ask(v, 2, { cancelThrough: 1 }));
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(release);
    if (change === 'cancel') await f.cancel(v, 2);
    else f.grant = null;
    f.read = null;
    release(f.grant);
    await second;
    assert.equal(f.calls, 1);
    await f.cancel(v, 1);
    finish('第一句');
    await first;
  }
});

test('only the confirmed action on the current grant can retire its cancelled upload', async t => {
  let old, calls = 0;
  const f = setup(t, (_, signal) => new Promise(resolve => { old = { signal, resolve }; }));
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: new EventEmitter(), kill() { return true; },
  });
  f.start = text => { calls++; assert.equal(text, '向下滚动'); return child; };
  let v = await f.open();
  const held = assert.rejects(f.ask(v, 1));
  await new Promise(done => setImmediate(done));
  let seq = 0;
  for (const extra of [{}, { cancelThrough: 2 }, { cancelThrough: '1' },
    { cancelThrough: 1, freefallToken: 'old' }]) {
    v = await f.command(v, ++seq, extra);
    assert.equal(v.receipt, 'changed');
    assert.equal(old.signal.aborted, false);
    assert.equal(calls, 0);
  }
  const accepted = await f.command(v, ++seq, { cancelThrough: 1 });
  assert.equal(accepted.receipt, 'freefallStarted');
  assert.equal(calls, 1);
  assert.equal(old.signal.aborted, true);
  child.emit('close', 0);
  old.resolve('迟到的语音');
  await held;
});

test('a typed command retires only an explicitly cancelled run, including uploads still in transit', async t => {
  for (const n of [1, 2, 3]) {
    let held, commands = 0;
    const f = setup(t, (_, signal) => new Promise(resolve => { held = { signal, resolve }; }));
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    f.start = () => { commands++; return child; };
    let v = await f.open();
    const pending = assert.rejects(f.ask(v, n));
    await new Promise(resolve => setImmediate(resolve));
    let seq = 0;
    const interval = { cancelFrom: 1, cancelThrough: 3 };
    for (const invalid of [
      { cancelFrom: 1 }, { cancelFrom: 0, cancelThrough: n }, { cancelFrom: '1', cancelThrough: n },
      { cancelFrom: n + 1, cancelThrough: n }, { cancelFrom: 4, cancelThrough: 5 },
      { cancelFrom: 1, cancelThrough: 3.5 }, { ...interval, freefallToken: 'old' },
    ]) {
      v = await f.command(v, ++seq, invalid);
      assert.equal(v.receipt, 'changed');
      assert.equal(held.signal.aborted, false);
      assert.equal(commands, 0);
    }
    const first = v;
    const accepted = await f.command(v, ++seq, interval);
    assert.equal(accepted.receipt, 'freefallStarted');
    assert.equal(held.signal.aborted, true);
    held.resolve('迟到的语音');
    await pending;
    child.emit('close', 0);
    await assert.rejects(f.ask(first, 3, { cancelThrough: 2 }));
    assert.equal(commands, 1);
    assert.equal(f.calls, 1);
  }
});

test('command cancellation fences late recordings before the Mac check returns', async () => {
  const local = new LocalDictation(async () => 'new');
  assert.equal(local.retireForCommand(3, 1), true);
  for (const n of [1, 2, 3]) await assert.rejects(local.recognize(n, clips, () => true));
  assert.equal((await local.recognize(4, clips, () => true)).text, 'new');
});

test('typed confirmation drops a cancelled draft even when transcription just finished', async () => {
  const local = new LocalDictation(async () => '已放弃的旧草稿');
  await local.recognize(1, clips, () => true, 'retain');
  assert.equal(local.ready, 1);
  assert.equal(local.retireForCommand(2, 1), true);
  assert.equal(local.ready, undefined);
  await assert.rejects(local.take(1, () => true));
});

test('revoking desktop dictation before upload blocks a stale phone', async t => {
  const f = setup(t);
  const v = await f.open();
  f.grant = { ...f.grant, whisper: false };
  await assert.rejects(f.ask(v));
  assert.equal(f.calls, 0);
});

test('re-approving the same profile during Whisper drops the old result even before the next picture', async t => {
  const f = setup(t, async () => {
    if (f.calls === 1) f.grant = { ...f.grant, approval: 'b'.repeat(32) };
    return f.calls === 1 ? 'old voice' : 'new voice';
  });
  f.grant.approval = 'a'.repeat(32);
  const old = await f.open();
  await assert.rejects(f.ask(old));
  await assert.rejects(f.ask(old, 2));
  assert.equal(f.calls, 1);
  f.time += 1700;
  const fresh = await f.frame(old);
  assert.notEqual(fresh.freefall.draftScope, old.freefall.draftScope);
  assert.equal((await f.ask(fresh, 3)).text, 'new voice');
});

test('authorization loss or disconnect cancels transcription and rejects late drafts', async t => {
  for (const end of ['close', 'revoke', 'change']) {
    let started, signal;
    const ready = new Promise(resolve => { started = resolve; });
    const f = setup(t, async (_, s) => {
      signal = s;
      started();
      await once(signal, 'abort');
      return 'stale';
    });
    const v = await f.open();
    const job = f.ask(v);
    const blocked = assert.rejects(job);
    await ready;
    await assert.rejects(f.ask(v, 2));
    if (end === 'close') f.close();
    else {
      if (end === 'revoke') f.allowed = [];
      else f.grant = { ...f.grant, app: 'other' };
      await f.frame(v);
    }
    assert.equal(signal.aborted, true);
    await blocked;
    assert.equal(f.calls, 1);
  }
});

test('dictation bounds audio and accepts only valid ADPCM blocks', () => {
  const wave = voiceWave(clips);
  assert.equal(wave.subarray(0, 4).toString(), 'RIFF');
  assert.equal(wave.readUInt32LE(24), 16000);
  assert.equal(wave.length, 44 + 1920 * 18);
  for (const bad of [undefined, [], ['!!'], [clips[0]], Array(60).fill(clips[0]), ['a'.repeat(3000)], [42]]) {
    assert.throws(() => voiceWave(bad));
  }
});

test('local speech never follows a redirect, sends credentials, or accepts oversized text', async t => {
  const http = require('node:http');
  const { EventEmitter } = require('node:events');
  const mode = [307, 200, 200, 200];
  const checks = [];
  t.mock.method(http, 'request', (options, receive) => {
    checks.push(options);
    const statusCode = mode.shift();
    const req = new EventEmitter();
    const chunks = [];
    req.write = p => chunks.push(p);
    req.end = p => {
      chunks.push(p);
      const resp = Object.assign(new EventEmitter(), {
        statusCode, headers: { location: 'https://example.invalid/' }, destroy() {},
      });
      receive(resp);
      const json = checks.length === 2 ? 'x'.repeat(18000) : checks.length === 3 ? '{' : '{"text":"test"}';
      for (let i = 0; i < json.length; i += 1024) resp.emit('data', Buffer.from(json.slice(i, i + 1024)));
      resp.emit('end');
      assert.equal(Buffer.concat(chunks).length, options.headers['Content-Length']);
    };
    return req;
  });
  const send = () => localWhisper(voiceWave(clips), new AbortController().signal);
  await assert.rejects(send(), /unavailable/);
  await assert.rejects(send(), /unavailable/);
  await assert.rejects(send(), /unavailable/);
  assert.equal(await send(), 'test');
  assert.equal(checks.length, 4);
  for (const o of checks) {
    assert.equal(o.hostname, '127.0.0.1');
    assert.equal(o.port, 8178);
    assert.equal(o.path, '/v1/audio/transcriptions');
    assert.equal(o.agent, false);
    assert.deepEqual(Object.keys(o.headers).sort(), ['Content-Length', 'Content-Type']);
  }
});

test('local Whisper segments become one reviewable draft, even after receipt recovery', async t => {
  let raw;
  t.mock.method(require('node:http'), 'request', (_, receive) => {
    const req = new EventEmitter();
    req.write = () => {};
    req.end = () => {
      const resp = Object.assign(new EventEmitter(), { statusCode: 200 });
      receive(resp);
      const bytes = Buffer.from(JSON.stringify({ text: raw }));
      resp.emit('data', bytes.subarray(0, 11));
      resp.emit('data', bytes.subarray(11));
      resp.emit('end');
    };
    return req;
  });
  const f = setup(t, localWhisper);
  const v = await f.open();
  let n = 0;
  for (const [text, expected] of [
    ['先点击中间的输入框。\n输入数字28。\n', '先点击中间的输入框。 输入数字28。'],
    ['page\r\nnext\r\n', 'page next'],
    ['1\n2', '1 2'],
    ['保留  空格', '保留  空格'],
    ['[BLANK_AUDIO]\r\n打开页面\n[BLANK_AUDIO]', '打开页面'],
    ['输入数字1\n [BLANK_AUDIO] \n2', '输入数字1 2'],
    ['请写 [BLANK_AUDIO] 这个标签\n然后停下', '请写 [BLANK_AUDIO] 这个标签 然后停下'],
  ]) {
    raw = text;
    const result = await f.ask(v, ++n, { wantReceipt: 1 });
    assert.deepEqual(result, { state: 'dictation', n, text: expected });
    assert.deepEqual(await f.readBack(v, n), result);
    await assert.rejects(f.readBack(v, n));
  }
  raw = ' [BLANK_AUDIO]\r\n [BLANK_AUDIO] \n';
  const silent = await f.ask(v, ++n, { wantReceipt: 1 });
  assert.deepEqual(silent, { state: 'dictation', n, error: 'empty' });
  assert.deepEqual(await f.readBack(v, n), silent);
  await assert.rejects(f.readBack(v, n));
  for (raw of ['a\rb', 'a\tb\nc', 'a\0b', 'a\n' + 'b'.repeat(1199), 'a\u2028b', 'a\u2029b', 'a\u0085b']) {
    assert.deepEqual(await f.ask(v, ++n), { state: 'dictation', n, error: 'invalid' });
  }
  assert.equal(f.calls, n);
  assert.equal((await f.frame(v)).freefall.state, 'idle');
});

test('Whisper silence markers are missed segments, not draft words', async t => {
  for (const raw of [' [BLANK_AUDIO]\n', '[BLANK_AUDIO]', '[BLANK_AUDIO]   [BLANK_AUDIO]']) {
    const f = setup(t, async () => raw);
    const v = await f.open();
    assert.deepEqual(await f.ask(v), { state: 'dictation', n: 1, error: 'empty' });
  }
  const text = '输入 [BLANK_AUDIO] 这个标签';
  const f = setup(t, async () => text);
  assert.equal((await f.ask(await f.open())).text, text);
});

test('no untrusted service response is rendered as a command or forwarded as an exception', async t => {
  for (const text of ['a\nb', '', '   ', 'a'.repeat(1201), 1, undefined, null]) {
    const f = setup(t, async () => {
      if (text === null) throw Error('user data');
      return text;
    });
    const v = await f.open();
    const r = await f.ask(v);
    assert.equal(r.state, 'dictation');
    assert.equal(r.text, undefined);
    assert.equal(r.error, text === null ? 'unavailable' : typeof text === 'string' && !text.trim() ? 'empty' : 'invalid');
    assert.equal((await f.frame(v)).freefall.state, 'idle');
  }
});

test('recover only a requested transcript once without sending it on the frame channel', async t => {
  const f = setup(t);
  const v = await f.open();
  assert.equal(v.dictationRecovery, 1);
  await f.ask(v);
  await assert.rejects(f.readBack(v));
  const expected = await f.ask(v, 2, { wantReceipt: 1 });
  const info = await f.frame(v);
  assert.equal(info.dictationReady, 2);
  assert.ok(!JSON.stringify(info).includes(expected.text));
  for (const extra of [{ clips }, { text: 'start' }, { n: 1 }, { freefallToken: 'bad' }, { lease: 'bad' }])
    await assert.rejects(f.readBack(v, 2, extra));
  const results = await Promise.allSettled([f.readBack(v, 2), f.readBack(v, 2)]);
  assert.deepEqual(results.filter(x => x.status === 'fulfilled').map(x => x.value), [expected]);
  assert.equal((await f.frame(v, 2)).dictationReady, undefined);
  await assert.rejects(f.readBack(v, 2));
  assert.equal(f.calls, 2);
});

test('recovery cannot outlive the clip, deadline, original permission or session', async t => {
  for (const change of ['cancel', 'newer', 'expired', 'permission', 'closed', 'pending']) {
    const f = setup(t);
    const v = await f.open();
    await f.ask(v, 1, { wantReceipt: 1 });
    assert.equal((await f.frame(v)).dictationReady, 1);
    if (change === 'cancel') await f.cancel(v, 1);
    if (change === 'newer') await f.ask(v, 2);
    if (change === 'expired') f.time += 8000;
    if (change === 'permission') f.grant = null;
    if (change === 'closed') f.close();
    if (change === 'pending') f.read = async () => { await f.cancel(v, 1); return f.grant; };
    await assert.rejects(f.readBack(v), change);
    if (change !== 'closed') assert.equal((await f.frame(v, 2)).dictationReady, undefined, change);
    assert.equal(f.calls, change === 'newer' ? 2 : 1);
  }
});

test('only a matching receipt-capable phone can wait longer, while the share stays live', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const [offer, limit] of [
    [{ wantReceipt: 1 }, 15000],
    [{ dictationSeconds: 30 }, 15000],
    [{ wantReceipt: 1, dictationSeconds: 3600 }, 15000],
    [{ wantReceipt: 1, dictationSeconds: 30 }, 30000],
  ]) {
    const started = new EventEmitter();
    const f = setup(t, async (_, signal) => {
      started.emit('start', signal);
      await once(signal, 'abort');
      return '迟到的文字';
    });
    const v = await f.open();
    assert.equal(v.dictationSeconds, 30);
    const listening = once(started, 'start');
    const answer = f.ask(v, 1, offer);
    const [signal] = await listening;
    for (let seq = 1; seq < limit / 5000; seq++) {
      t.mock.timers.tick(5000);
      f.time += 5000;
      await f.frame(v, seq);
    }
    t.mock.timers.tick(4999);
    assert.equal(signal.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(signal.aborted, true);
    const timeout = { state: 'dictation', n: 1, error: 'timeout' };
    assert.deepEqual(await answer, timeout);
    if (offer.wantReceipt) assert.deepEqual(await f.readBack(v), timeout);
    else await assert.rejects(f.readBack(v));
    f.close();
  }
});

test('a longer dictation cannot keep a disconnected share alive or outlast cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const reason of ['disconnected', 'cancelled', 'revoked']) {
    const started = new EventEmitter();
    const f = setup(t, async (_, signal) => {
      started.emit('start', signal);
      await once(signal, 'abort');
      return 'abandoned';
    });
    const v = await f.open();
    const listening = once(started, 'start');
    const rejected = assert.rejects(f.ask(v, 1, { wantReceipt: 1, dictationSeconds: 30 }));
    const [signal] = await listening;
    if (reason === 'disconnected') t.mock.timers.tick(10000);
    else {
      for (let i = 1; i <= 4; i++) {
        t.mock.timers.tick(5000);
        f.time += 5000;
        await f.frame(v, i);
      }
      assert.equal(signal.aborted, false);
      if (reason === 'cancelled') await f.cancel(v, 1);
      else {
        f.grant = { ...f.grant, whisper: false };
        assert.equal((await f.frame(v, 5)).dictationSeconds, undefined);
      }
    }
    assert.equal(signal.aborted, true, reason);
    await rejected;
    await assert.rejects(f.readBack(v));
    f.close();
  }
});

test('an expired Whisper deadline is distinct from cancellation and discards even a late transcript', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const outcome of ['deadline', 'late', 'revoked', 'cancelled']) {
    let authorized = true;
    const local = new LocalDictation(async (_wave, signal) => {
      t.mock.timers.tick(15000);
      assert.equal(signal.aborted, true);
      if (outcome === 'cancelled') local.cancel(1);
      if (outcome === 'revoked') authorized = false;
      if (outcome === 'deadline') throw Error('timeout');
      return '应当丢弃的迟到结果';
    });
    const answer = local.recognize(1, clips, () => authorized, 'retain');
    if (outcome === 'revoked' || outcome === 'cancelled') {
      await assert.rejects(answer);
      assert.equal(local.ready, undefined);
    } else {
      const result = { state: 'dictation', n: 1, error: 'timeout' };
      assert.deepEqual(await answer, result);
      assert.deepEqual(await local.take(1, () => true), result);
    }
    assert.equal(local.active, null);
  }
});

test('a cancel at the end of the last permission check cannot resurrect a receipt', async () => {
  const local = new LocalDictation(async () => '草稿');
  let checks = 0;
  await local.recognize(1, clips, () => {
    if (++checks === 2) queueMicrotask(() => queueMicrotask(() => local.cancel(1)));
    return true;
  }, 'retain');
  assert.equal(checks, 2);
  assert.equal(local.ready, undefined);
});
