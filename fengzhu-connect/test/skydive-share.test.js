const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { SkydiveShare } = require('../src/skydive-share');
const { DirectHub } = require('../src/direct-hub');
const { encryptJson, decryptJson, ready, FILE_BLOB } = require('../src/crypto');
const { answerMac, encodeQr } = require('../src/direct-protocol');

test('temporary session never switches mode, persists a phone, syncs history or carries account messages', async () => {
  await ready();
  const frames = [];
  const calls = [];
  const key = crypto.randomBytes(32).toString('base64');
  const session = { id: crypto.randomUUID(), key, expiresAt: Date.now() + 60000, canPreview: true, status: 'waiting',
    channel: { readyState: 'open' }, sequence: 0, peer: { async setRemoteDescription() {}, async close() {} },
    framed: { send(raw) { frames.push(JSON.parse(raw)); return true; } }, seen: new Set() };
  const hub = Object.assign(Object.create(DirectHub.prototype), { session, connector: {
    config: { deviceId: crypto.randomUUID(), directOnly: false },
    setDirectMode() { calls.push('mode'); }, onFrame() { calls.push('frame'); },
    pushCodexUsage() { calls.push('usage'); }, syncHistory() { calls.push('history'); },
  }, pairs: { list: () => [], remember() { calls.push('pair'); } }, tunnel: {} });
  const answer = { v: 1, id: session.id, name: 'ephemeral', deviceId: crypto.randomUUID(),
    sdp: 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 AB:CD\r\n' };
  answer.mac = answerMac(key, answer);
  const raw = (kind, value) => {
    const id = crypto.randomUUID();
    return JSON.stringify({ id, kind, ...encryptJson(key, kind, null, id, value) });
  };
  session.resumeDeviceId = answer.deviceId;
  await assert.rejects(hub.answer(encodeQr('answer', answer), true), /临时共享/);
  delete session.resumeDeviceId;
  await hub.answer(encodeQr('answer', answer), true);
  const hello = { id: session.id, deviceId: session.deviceId };
  await assert.rejects(hub.receive(session, raw('direct.hello', hello)), /用途/);
  await hub.receive(session, raw('direct.hello', { ...hello, previewOnly: true }));
  const welcome = decryptJson(key, frames[0]);
  assert.equal(welcome.previewOnly, true);
  assert.equal(welcome.resume, undefined);
  assert.equal(hub.connected, false);
  assert.equal(hub.status().mode, 'server');
  assert.equal(hub.status().previewOnly, true);
  assert.equal(hub.send('direct.response', null, { history: 'private' }), false);
  assert.equal(hub.sendPresence(), false);
  await hub.receive(session, raw('command.start', {}));
  await hub.receive(session, raw('direct.request', { path: '/devices' }));
  assert.equal(frames.length, 1);
  assert.deepEqual(calls, []);
  session.skyNonce = crypto.randomUUID();
  session.skyShare = { async handle() { return { state: 'pending' }; }, close() { calls.push('closed'); } };
  await hub.receive(session, raw('direct.skydive', { requestId: crypto.randomUUID(), nonce: session.skyNonce }));
  assert.equal(decryptJson(key, frames[1]).result.state, 'pending');
  await hub.end('idle');
  assert.deepEqual(calls, ['closed']);
});

function scenario(t) {
  const f = { time: 1, granted: false, calls: [], closes: 0, allowed: ['draft'] };
  const panel = {
    async read(cmd) {
      f.calls.push(cmd);
      if (!f.granted) return { state: 'pending', jpeg: 'must not escape' };
      return { state: 'sharing', allowed: f.allowed, jpeg: 'fixture', status: 'unknown', receipt: cmd.op };
    },
    close() { f.closes++; },
  };
  const share = new SkydiveShare({ start: () => panel, now: () => f.time });
  t.after(() => share.close());
  return Object.assign(f, { share, panel, begin: () => share.handle({ op: 'begin', attempt: 1 }) });
}

test('changing a pending phone grant ends that lease and tells the phone to reconnect', async t => {
  const f = scenario(t);
  const { lease } = await f.share.handle({ op: 'begin', attempt: 1 }, 'a'.repeat(64));
  f.panel.read = async () => ({ state: 'consentChanged', jpeg: 'private', allowed: ['listen'] });
  await assert.rejects(f.share.handle({ op: 'frame', seq: 1, lease, listen: true }),
    { publicReason: '电脑上的手机授权已更新，请重新连接当前电脑' });
  assert.equal(f.share.active, null);
  assert.equal(f.closes, 1);
  await assert.rejects(f.share.handle({ op: 'frame', seq: 2, lease }), /重新申请/);
});

test('no pixels or control before desktop approval, view-only permission cannot be upgraded by phone', async t => {
  const f = scenario(t);
  const pending = await f.begin();
  assert.match(pending.code, /^\d{6}$/);
  assert.equal(pending.jpeg, undefined);
  const lease = pending.lease;
  await assert.rejects(f.share.handle({ op: 'open', lease, seq: 1 }));
  await assert.rejects(f.begin());
  f.granted = true;
  f.allowed = [];
  const view = await f.share.handle({ op: 'frame', lease, seq: 1 });
  for (const op of ['open', 'fill', 'draft', 'submit', 'stop', 'key', 'exec']) {
    await assert.rejects(f.share.handle({ op, lease, frame: view.frame, seq: 2, text: '请查看表格' }));
  }
  assert.equal(f.calls.length, 2);
});

test('a draft only goes to the companion, is bounded and cannot be replayed', async t => {
  const f = scenario(t);
  const { lease } = await f.begin();
  f.granted = true;
  const { frame } = await f.share.handle({ op: 'frame', lease, seq: 1 });
  const packet = { op: 'draft', frame, lease, seq: 2, text: '请查看表格' };
  for (const text of [' ', 'x'.repeat(1201), 'a\0b', 7]) await assert.rejects(f.share.handle({ ...packet, text }));
  f.time += 2900; // slow preview, same explicitly approved PC draft
  assert.equal((await f.share.handle(packet)).receipt, 'draft');
  await assert.rejects(f.share.handle(packet));
  await assert.rejects(f.share.handle({ ...packet, seq: 3 }));
  assert.equal(f.calls.filter(c => c.op === 'draft').length, 1);
  assert.equal(f.calls[2].text, packet.text);
  await f.share.handle({ op: 'end', lease });
  assert.equal(f.closes, 1);
  await assert.rejects(f.share.handle({ ...packet, seq: 3 }));
  f.time += 4000;
  await assert.rejects(f.begin());
});

test('fresh frame and live lease are necessary even for previously authorized actions', async t => {
  const f = scenario(t);
  const { lease } = await f.begin();
  f.granted = true;
  f.allowed = ['open', 'fill', 'submit', 'stop'];
  const { frame } = await f.share.handle({ op: 'frame', lease, seq: 1 });
  await assert.rejects(f.share.handle({ op: 'end', lease: 'wrong' }));
  f.time += 2600;
  await assert.rejects(f.share.handle({ op: 'submit', text: '继续', lease, seq: 2, frame }));
  f.time += 7500;
  await assert.rejects(f.share.handle({ op: 'frame', lease, seq: 2 }));
  assert.equal(f.closes, 1);
});

test('after reconnect a late request cannot close the new session and a double tap submits once', async t => {
  const f = scenario(t);
  const begin = attempt => f.share.handle({ op: 'begin', attempt, preview: 2 });
  const { lease: previous } = await begin(1);
  f.allowed = ['submit'];
  f.granted = true;
  const first = await f.share.handle({ op: 'frame', lease: previous, seq: 1 });
  f.time += 11000;
  await assert.rejects(f.share.handle({ op: 'frame', lease: previous, seq: 2 }));
  assert.equal(f.closes, 1);

  f.granted = false;
  const pending = await begin(2);
  assert.equal(pending.state, 'pending');
  const { lease } = pending;
  assert.notEqual(lease, previous);
  f.granted = true;
  const { frame, binaryJpeg } = await f.share.handle({ op: 'frame', lease, seq: 1, base: first.frame });
  assert.ok(binaryJpeg);
  assert.equal(f.calls.at(-1).delta, false);
  const packet = { op: 'submit', text: '请查看表格', seq: 2, lease, frame };
  await assert.rejects(f.share.handle({ ...packet, lease: previous, frame: first.frame }));
  await assert.rejects(f.share.handle({ op: 'end', lease: previous }));
  const sending = f.share.handle(packet);
  await assert.rejects(f.share.handle(packet));
  assert.equal((await sending).receipt, 'submit');
  await assert.rejects(f.share.handle(packet));
  assert.equal(f.calls.filter(c => c.op === 'submit').length, 1);
  await f.share.handle({ op: 'end', lease });
  assert.equal(f.closes, 2);
});

test('close interrupts an outstanding read and blocks the late frame', async t => {
  const f = scenario(t);
  const { lease } = await f.begin();
  let resolve;
  f.panel.read = () => new Promise(r => { resolve = r; });
  const reading = f.share.handle({ op: 'frame', lease, seq: 1 });
  await assert.rejects(f.share.handle({ op: 'frame', lease, seq: 2 }));
  await f.share.handle({ op: 'end', lease });
  resolve({ state: 'sharing', jpeg: 'late' });
  await assert.rejects(reading);
  assert.equal(f.closes, 1);
});

test('static display omits repeat pixels but refreshes access and forces a new image after 5 s', async t => {
  const f = scenario(t);
  const { lease } = await f.begin();
  f.granted = true;
  const first = await f.share.handle({ op: 'frame', lease, seq: 1 });
  f.allowed = [];
  const second = await f.share.handle({ op: 'frame', lease, seq: 2 });
  assert.equal(first.jpeg, 'fixture');
  assert.equal(second.unchanged, true);
  assert.equal(second.jpeg, undefined);
  assert.deepEqual(second.allowed, []);
  assert.notEqual(first.frame, second.frame);
  f.time += 5000;
  assert.equal((await f.share.handle({ op: 'frame', lease, seq: 3 })).jpeg, first.jpeg);
});

test('4K pieces are ordered reads on the original lease and never replay a control', async t => {
  const f = scenario(t);
  const { lease } = await f.share.handle({ op: 'begin', preview: 2, attempt: 1 });
  const reads = [];
  f.panel.read = async cmd => {
    reads.push(cmd);
    if (cmd.op === 'piece') return { state: 'sharing', jpeg: 'YWJj', piece: cmd.piece };
    return { state: 'sharing', jpeg: Buffer.alloc(270000).toString('base64'), parts: 2 };
  };
  const first = await f.share.handle({ op: 'frame', lease, seq: 1, maxEdge: 3840 });
  assert.equal(first[FILE_BLOB].length, 270000);
  assert.equal(first.parts, 2);
  assert.equal(reads[0].maxEdge, 3840);
  const part = { op: 'piece', seq: 2, piece: 1, frame: first.frame, lease, text: 'draft', listen: true };
  for (const change of [{piece: 2}, {frame: 'bad'}, {lease: 'bad'}, {op: 'frame'}])
    await assert.rejects(f.share.handle({ ...part, ...change }));
  const tail = await f.share.handle(part);
  assert.equal(tail[FILE_BLOB].toString(), 'abc');
  assert.equal(tail.frame, first.frame);
  assert.equal(tail.piece, 1);
  assert.deepEqual(Object.keys(reads[1]).sort(), ['code','op','piece']);
  await assert.rejects(f.share.handle({ ...part, seq: 3 }));
  await f.share.handle({ op: 'frame', lease, seq: 3, base: first.frame, maxEdge: 2560 });
  assert.equal(reads[2].maxEdge, 2560);
  assert.equal(reads[2].delta, false);
  await f.share.handle({ op: 'end', lease });
  await assert.rejects(f.share.handle({ ...part, seq: 4 }));
});

test('quality changes reset the base without opening a new lease or accepting arbitrary dimensions', async t => {
  const f = scenario(t);
  const { lease } = await f.share.handle({ op: 'begin', preview: 2, attempt: 1 });
  const seen = [];
  f.panel.read = async cmd => {
    seen.push([cmd.maxEdge, cmd.delta]);
    return { state: 'sharing', jpeg: Buffer.from('pixels').toString('base64') };
  };
  let seq = 0, base;
  for (const maxEdge of [undefined, 1920, 1920, 960, 1280, 123456, '1920']) {
    const result = await f.share.handle({ op: 'frame', lease, seq: ++seq, base, maxEdge });
    base = result.frame;
  }
  assert.deepEqual(seen, [[undefined, false], [1920, false], [1920, true], [960, false],
    [1280, false], [undefined, false], [undefined, true]]);
});

test('negotiated regions use attachments, require a matching base and refresh at 30 seconds', async t => {
  const f = scenario(t);
  const { lease } = await f.share.handle({ op: 'begin', preview: 2, attempt: 1 });
  const patch = { x: 16, y: 32, w: 64, h: 256, dy: -32, edge: 16 };
  f.panel.read = async ({ delta, regions }) => {
    assert.ok(regions);
    return { state: 'sharing', jpeg: Buffer.from('pixels').toString('base64'), patch: delta ? patch : null };
  };
  const pull = (seq, base) => f.share.handle({ op: 'frame', lease, seq, base });
  const first = await pull(1);
  assert.equal(first[FILE_BLOB].toString(), 'pixels');
  assert.equal(first.binaryJpeg, true);
  assert.equal(first.jpeg, undefined);
  assert.equal(first.patch, undefined);
  const second = await pull(2, first.frame);
  assert.deepEqual(second.patch, patch);
  assert.equal(second.base, first.frame);
  let current = await pull(3, first.frame);
  assert.equal(current.patch, undefined);
  for (let seq = 4; seq <= 8; seq++) {
    f.time += 6000;
    current = await pull(seq, current.frame);
    assert.equal(Boolean(current.patch), seq !== 8);
  }
});

test('a partial image cannot start a new session or appear on a legacy client', async t => {
  for (const preview of [undefined, 2]) {
    const f = scenario(t);
    const { lease } = await f.share.handle({ op: 'begin', attempt: 1, preview });
    f.panel.read = async () => ({ state: 'sharing', patch: { x: 0, y: 0, w: 16, h: 16 }, jpeg: 'abcd' });
    await assert.rejects(f.share.handle({ op: 'frame', lease, seq: 1, base: 'stale' }));
    assert.equal(f.closes, 1);
  }
});

test('pending consent expires at one minute even with polls', async t => {
  const f = scenario(t);
  const { lease } = await f.begin();
  for (let seq = 1; seq < 10; seq++) {
    f.time += 6000;
    assert.equal((await f.share.handle({ op: 'frame', lease, seq })).state, 'pending');
  }
  f.time += 6000;
  await assert.rejects(f.share.handle({ op: 'frame', lease, seq: 10 }), /共享已过期/);
  assert.equal(f.closes, 1);
});

test('a live grant survives an hour of pulls, then expires on loss of heartbeat', async t => {
  const f = scenario(t);
  const { lease } = await f.begin();
  f.granted = true;
  for (let seq = 1; seq <= 602; seq++) {
    f.time += 6000;
    const view = await f.share.handle({ op: 'frame', lease, seq });
    assert.equal(view.state, 'sharing');
    assert.equal(view.remaining, undefined);
  }
  f.time += 10000;
  await assert.rejects(f.share.handle({ op: 'frame', lease, seq: 603 }), /共享已过期/);
  assert.equal(f.closes, 1);
});

test('temporary QR or a changed pairing never inherits permanent remote consent', async () => {
  await ready();
  const key = crypto.randomBytes(32).toString('base64');
  let pairing = key;
  const identities = [];
  const session = { deviceId: 'phone', key, skyNonce: crypto.randomUUID(), authenticated: true, seen: new Set(),
    skyShare: { async handle(_, identity) { identities.push(identity); return { state: 'pending' }; } } };
  const hub = Object.assign(Object.create(DirectHub.prototype), {
    session, pairs: { get() { return { key: pairing }; } }, connector: { config: { deviceId: 'pc' } }, sendToPeer() {},
  });
  async function begin() {
    const id = crypto.randomUUID();
    await hub.receive(session, JSON.stringify({ id, kind: 'direct.skydive', ...encryptJson(key, 'direct.skydive', null, id,
      { requestId: id, nonce: session.skyNonce, op: 'begin', identity: 'a'.repeat(64) }) }));
  }
  await begin();
  session.previewOnly = true;
  await begin();
  session.previewOnly = false;
  pairing = 'other';
  await begin();
  assert.match(identities[0], /^[0-9a-f]{64}$/);
  assert.notEqual(identities[0], 'a'.repeat(64));
  assert.deepEqual(identities.slice(1), [undefined, undefined]);
});

test('DirectHub pins replies to the authenticated peer and never routes a late response to another session', async () => {
  await ready();
  const key = crypto.randomBytes(32).toString('base64');
  const nonce = crypto.randomUUID();
  let resolve, calls = 0;
  const session = { deviceId: 'phone', key, skyNonce: nonce, authenticated: true, seen: new Set(),
    skyShare: { handle() { calls++; return new Promise(r => { resolve = r; }); } } };
  const hub = Object.assign(Object.create(DirectHub.prototype), { session, send() { assert.fail('late reply'); } });
  const raw = value => {
    const id = crypto.randomUUID();
    return JSON.stringify({ id, kind: 'direct.skydive', ...encryptJson(key, 'direct.skydive', null, id,
      { requestId: id, nonce: value, op: 'begin', attempt: 1 }) });
  };
  await hub.receive(session, raw('old'));
  assert.equal(calls, 0);
  const frame = raw(nonce);
  const response = hub.receive(session, frame);
  await hub.receive(session, frame);
  assert.equal(calls, 1);
  hub.session = {};
  resolve({ jpeg: 'late' });
  await response;
});
