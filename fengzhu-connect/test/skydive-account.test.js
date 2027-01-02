'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { ready, encryptJson, decryptJson, decryptBlob } = require('../src/crypto');
const { Connector } = require('../src/connector');
const { AccountSkydive } = require('../src/skydive-account');
before(ready);

function setup({ platform = 'win32', read } = {}) {
  const key = randomBytes(32);
  const pc = randomUUID(), phone = randomUUID(), sessionId = randomUUID();
  let now = Date.now(), starts = 0, ends = 0;
  const output = [], operations = [];
  const bytes = randomBytes(24000);
  const ws = { readyState: 1, send(data) { output.push(JSON.parse(data)); } };
  const start = () => {
    starts++;
    return {
      close() { ends++; },
      async read(packet) {
        operations.push(packet.op);
        if (read) return read(packet);
        if (packet.op === 'begin') return { state: 'pending' };
        if (packet.delta) return { state: 'sharing', unchanged: true, allowed: ['draft'] };
        return { state: 'sharing', jpeg: bytes.toString('base64'), allowed: ['draft'] };
      },
    };
  };
  const connector = Object.assign(Object.create(Connector.prototype), {
    config: { accountKey: key, deviceId: pc }, ws, saveSequence(sequence) { assert.equal(sequence, 0); },
    accountSky: new AccountSkydive({ start, now: () => now, platform }),
    emit() { assert.fail('went through workbench'); }, command() { assert.fail('went through normal commands'); },
    direct: { send() { assert.fail('sent to direct phone'); } },
  });
  async function send(op, extra = {}, fields = {}, options = {}) {
    const args = { pcId: pc, phoneId: phone, op, sessionId, preview: 2, sentAt: now, ...extra };
    const id = randomUUID(), requestId = 'sky-' + randomUUID();
    const kind = fields.kind || 'file.command';
    const frame = { kind, id, sourceDeviceId: phone, targetDeviceId: pc, sequence: 0, ...fields,
      ...encryptJson(key, kind, null, id, { action: 'skydive.preview', requestId, args }) };
    await connector.onFrame(JSON.stringify(frame), { relaySocket: ws, ...options });
    const result = output.shift();
    if (!result) return;
    assert.equal(result.kind, 'file.result');
    assert.equal(result.targetDeviceId, frame.sourceDeviceId);
    const response = decryptJson(key, result);
    assert.equal(response.requestId, requestId);
    assert.equal(response.sessionId, args.sessionId);
    if (result.blob) {
      assert.deepEqual(decryptBlob(key, result), bytes);
      assert.equal(response.result.binaryJpeg, true);
      assert.equal(response.result.jpeg, undefined);
    }
    return response;
  }
  return { connector, send, operations, advance(ms) { now += ms; }, counts() { return [starts, ends]; } };
}

test('account preview: pending, encrypted image, unchanged frame and single close', async () => {
  const ctx = setup();
  const { result: pending } = await ctx.send('begin');
  assert.equal(pending.state, 'pending');
  assert.match(pending.code, /^\d{6}$/);
  assert.equal(pending.binaryJpeg, undefined);
  const { lease } = pending;
  const img = (await ctx.send('frame', { lease, seq: 1 })).result;
  assert.equal(img.binaryJpeg, true);
  const next = (await ctx.send('frame', { lease, seq: 2, base: img.frame })).result;
  assert.equal(next.unchanged, true);
  assert.equal(next.base, img.frame);
  assert.equal((await ctx.send('end', { lease })).result.state, 'closed');
  assert.deepEqual(ctx.counts(), [1, 1]);
});

test('account preview: a pending anchor recovers one lost first read and invalidates its controls', async () => {
  for (const delivered of [true, false]) {
    const ctx = setup();
    const { lease, pendingFrame } = (await ctx.send('begin')).result;
    assert.ok(pendingFrame);
    const lost = delivered && (await ctx.send('frame', { lease, seq: 1 })).result;
    ctx.advance(5600);
    const read = { lease, seq: 1, refreshAfter: pendingFrame, maxEdge: 1280 };
    assert.equal((await ctx.send('frame', { ...read, sessionId: randomUUID() })).ok, false);
    const fresh = (await ctx.send('frame', read)).result;
    assert.equal(fresh.refreshedAfter, pendingFrame);
    assert.equal(fresh.binaryJpeg, true);
    assert.equal(fresh.receipt, undefined);
    assert.equal((await ctx.send('frame', read)).ok, false);
    const action = { lease, seq: 2, text: 'test' };
    assert.equal((await ctx.send('draft', { ...action, frame: lost?.frame || pendingFrame })).ok, false);
    assert.equal((await ctx.send('draft', { ...action, frame: fresh.frame })).ok, true);
    assert.equal(ctx.operations.filter(op => op === 'draft').length, 1);
    assert.equal((await ctx.send('end', { lease })).result.state, 'closed');
    assert.deepEqual(ctx.counts(), [1, 1]);
  }
});

test('account preview: no broadcast, replay, direct peer, stale socket, wrong target or spoofed source', async () => {
  const ctx = setup();
  for (const fields of [{ targetDeviceId: null }, { targetDeviceId: 'other' }, { sourceDeviceId: 'other' },
    { kind: 'command' }, { sequence: 3 }]) assert.equal(await ctx.send('begin', {}, fields), undefined);
  for (const options of [{ relaySocket: null }, { relaySocket: {} }, { direct: true }])
    assert.equal(await ctx.send('begin', {}, {}, options), undefined);
  assert.equal((await ctx.send('begin', { sentAt: 1 })).ok, false);
  assert.deepEqual(ctx.counts(), [0, 0]);
  await ctx.send('begin');
  const other = randomUUID();
  assert.equal((await ctx.send('cancel', { phoneId: other }, { sourceDeviceId: other })).ok, false);
  assert.equal((await ctx.send('begin', { sessionId: other })).ok, false);
  assert.deepEqual(ctx.counts(), [1, 0]);
  await ctx.send('cancel');
  ctx.advance(4000);
  assert.equal((await ctx.send('begin')).ok, false);
  assert.equal((await ctx.send('begin', { sessionId: other })).ok, true);
  await ctx.send('cancel', { sessionId: other });
  assert.deepEqual(ctx.counts(), [2, 2]);
});

test('account preview: no duplicate commands or operations on a stale frame', async () => {
  const ctx = setup();
  const { lease } = (await ctx.send('begin')).result;
  assert.equal((await ctx.send('draft', { lease, seq: 1, text: 'test' })).ok, false);
  const { frame } = (await ctx.send('frame', { lease, seq: 1 })).result;
  const command = { lease, frame, seq: 2, text: 'test' };
  assert.equal((await ctx.send('draft', command)).ok, true);
  assert.equal((await ctx.send('draft', command)).ok, false);
  assert.equal((await ctx.send('draft', { ...command, seq: 3 })).ok, false);
  assert.deepEqual(ctx.operations, ['begin', 'frame', 'draft']);
  ctx.advance(11000);
  assert.equal((await ctx.send('frame', { lease, seq: 3 })).ok, false);
  assert.deepEqual(ctx.counts(), [1, 1]);
});

test('account preview: cancellation arriving first prevents a delayed opening, never another phone', async () => {
  const ctx = setup();
  const sessionId = randomUUID();
  await ctx.send('cancel', { sessionId });
  ctx.advance(500);
  assert.equal((await ctx.send('begin', { sessionId })).ok, false);
  assert.deepEqual(ctx.counts(), [0, 0]);
  const phone = randomUUID();
  assert.equal((await ctx.send('begin', { sessionId, phoneId: phone }, { sourceDeviceId: phone })).ok, true);
  assert.deepEqual(ctx.counts(), [1, 0]);
  await ctx.send('cancel', { sessionId, phoneId: phone }, { sourceDeviceId: phone });
  assert.deepEqual(ctx.counts(), [1, 1]);
});

test('account preview: only a fresh cancellation from the original Mac route suppresses an opening', async () => {
  let starts = 0;
  const sky = new AccountSkydive({ platform: 'darwin', start() { starts++; throw new Error('unexpected panel'); } });
  const pc = randomUUID(), phone = randomUUID(), sessionId = randomUUID(), socket = {};
  const now = Date.now();
  async function send(op, sentAt) {
    let response;
    await sky.receive({
      socket, pc, accountId: 'account', serverUrl: 'https://relay.invalid',
      frame: { sourceDeviceId: phone, targetDeviceId: pc, sequence: 0, kind: 'file.command' },
      payload: { requestId: 'sky-' + randomUUID(), args: {
        op, pcId: pc, phoneId: phone, sessionId, sentAt, preview: 2, freefall: 1, freefallMac: 1,
      } },
      reply: value => { response = value; },
    });
    return response;
  }
  assert.match((await send('cancel', now - 70_000)).error, /过期/);
  assert.equal(sky.cancelledOpenings.size, 0);
  await send('cancel', now);
  assert.match((await send('begin', now)).error, /已取消/);
  assert.equal(starts, 0);
  assert.ok(!sky.share.active);
});

test('account preview: repeated cancellation expires and never consumes the valid opening quota', async () => {
  const ctx = setup();
  const sessionId = randomUUID();
  await ctx.send('cancel', { sessionId });
  ctx.advance(60_000);
  await ctx.send('cancel', { sessionId });
  assert.equal((await ctx.send('begin', { sessionId })).ok, false);
  ctx.advance(62_000);
  assert.equal((await ctx.send('begin', { sessionId })).ok, true);
  await ctx.send('cancel', { sessionId });
  ctx.advance(4000);
  for (let i = 0; i < 101; i++) await ctx.send('cancel', { sessionId: randomUUID() });
  assert.equal((await ctx.send('begin')).ok, true);
  await ctx.send('cancel');
  assert.deepEqual(ctx.counts(), [2, 2]);
});

test('account preview: old cancel cannot close a subsequent sharing session', async () => {
  const ctx = setup();
  const sessionId = randomUUID();
  await ctx.send('begin');
  await ctx.send('cancel', { sessionId });
  assert.deepEqual(ctx.counts(), [1, 0]);
  await ctx.send('cancel');
  ctx.advance(4000);
  assert.equal((await ctx.send('begin', { sessionId })).ok, false);
  assert.equal((await ctx.send('begin', { sessionId: randomUUID() })).ok, true);
  await ctx.send('cancel', { sessionId });
  assert.deepEqual(ctx.counts(), [2, 1]);
  ctx.connector.accountSky.close();
});

test('account preview: closing during permission prompt drops delayed reply', async () => {
  let finish;
  const ctx = setup({ read: () => new Promise(resolve => { finish = resolve; }) });
  const result = ctx.send('begin');
  await ctx.send('cancel');
  finish({ state: 'pending' });
  assert.equal(await result, undefined);
  assert.deepEqual(ctx.counts(), [1, 1]);
});

test('account preview: unsupported hosts never start a helper', async () => {
  const ctx = setup({ platform: 'darwin' });
  assert.match((await ctx.send('begin')).error, /Windows/);
  assert.deepEqual(ctx.counts(), [0, 0]);
});
