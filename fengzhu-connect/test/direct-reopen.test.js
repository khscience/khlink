'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { DirectHub } = require('../src/direct-hub');
const { answerMac, encodeQr } = require('../src/direct-protocol');
const { SkydiveShare } = require('../src/skydive-share');
const { encryptJson, decryptJson, ready } = require('../src/crypto');

function peer() {
  const key = crypto.randomBytes(32).toString('base64');
  const results = [];
  const session = {
    key, deviceId: crypto.randomUUID(), skyNonce: crypto.randomUUID(), authenticated: true,
    sequence: 0, seen: new Set(), channel: { readyState: 'open' },
    framed: { send(raw) { results.push(decryptJson(key, JSON.parse(raw))); return true; } },
  };
  function request(payload, kind = 'direct.skydive', id = crypto.randomUUID()) {
    return JSON.stringify({ id, kind, ...encryptJson(key, kind, null, id,
      { requestId: id, nonce: session.skyNonce, ...payload }) });
  }
  return { session, results, request };
}

test('slow direct history belongs only to the requesting channel, even on same-phone reconnect', async () => {
  await ready();
  for (const fail of [false, true]) {
    const old = peer(), fresh = peer();
    fresh.session.deviceId = old.session.deviceId;
    let finish;
    const hub = Object.assign(Object.create(DirectHub.prototype), {
      session: old.session, connector: { config: { deviceId: 'pc' },
        directHistory: { get: () => new Promise((resolve, reject) => {
          finish = () => fail ? reject(new Error('old failure')) : resolve({ items: ['old'] });
        }) } },
    });
    const pending = hub.receive(old.session, old.request({ path: '/api/v2/threads' }, 'direct.request'));
    hub.session = fresh.session;
    finish();
    await pending;
    assert.deepEqual(fresh.results, []);
    assert.deepEqual(old.results, []);
    const current = hub.receive(fresh.session, fresh.request({ path: '/api/v2/threads' }, 'direct.request'));
    finish();
    await current;
    assert.equal(fresh.results.length, 1);
    assert.equal(fresh.results[0].ok, !fail);
  }
});

test('direct cancel retires exactly the original opening before first frame, including a delayed panel', async t => {
  await ready();
  const { session, request, results } = peer();
  const hub = Object.assign(Object.create(DirectHub.prototype), { session, connector: { config: { deviceId: 'pc' } } });
  let now = 0, closes = 0, finish;
  const share = session.skyShare = new SkydiveShare({ now: () => now, start: () => ({
    read: () => new Promise(resolve => { finish = () => resolve({ state: 'pending' }); }),
    close: () => { closes++; },
  }) });
  t.after(() => share.close());
  const send = (payload, id) => hub.receive(session, request(payload, 'direct.skydive', id));
  const id = crypto.randomUUID(), next = crypto.randomUUID();
  const pending = send({ op: 'begin', attempt: 1 }, id);
  const resolveFirst = finish;
  const cancel = { op: 'cancelOpening', openingId: id };
  await send({ ...cancel, nonce: 'stale' });
  await send({ ...cancel, openingId: next });
  await send({ ...cancel, openingId: undefined });
  assert.equal(closes, 0);
  await send(cancel);
  assert.equal(closes, 1);
  await send(cancel);
  await send({ op: 'begin', attempt: 2 });
  assert.match(results.at(-1).error, /稍后/);
  now = 3001;
  const second = send({ op: 'begin', attempt: 3 }, next);
  resolveFirst();
  await pending;
  assert.equal(results.at(-1).ok, false);
  await send(cancel);
  assert.equal(closes, 1);
  finish();
  await second;
  const lease = results.at(-1).result.lease;
  assert.ok(lease);
  await send({ op: 'end', lease });
  assert.equal(closes, 2);
});

function connectionFixture() {
  const { session, request } = peer();
  const config = { directOnly: true, deviceId: 'pc' };
  const hub = Object.assign(Object.create(DirectHub.prototype), {
    connector: { config }, generation: 0, tunnelSeen: new Map(), session: null,
    pairs: { get: () => session },
  });
  function connect() {
    let receive, rejected = 0;
    const channel = { readyState: 'open', onMessage: { subscribe(fn) { receive = fn; } },
      stateChange: { subscribe() {} } };
    hub.acceptTunnel('resume', channel, { authenticated() {}, reject() { rejected++; } });
    const id = crypto.randomUUID();
    receive(JSON.stringify({ v: 1, id, deviceId: session.deviceId, kind: 'direct.resume',
      ...encryptJson(session.key, 'direct.resume', null, id,
        { pcId: config.deviceId, deviceId: session.deviceId, sentAt: Date.now() }) }));
    return { channel, send: (data, id) => receive(request(data, 'direct.skydive', id)), rejected: () => rejected };
  }
  return { hub, connect, nonce: session.skyNonce };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('a slow peer shutdown cannot replace a newer connection with stale failure or resume state', async () => {
  await ready();
  for (const failed of [true, false]) {
    const { hub, connect } = connectionFixture();
    let finish;
    hub.session = { peer: { close: () => new Promise(resolve => { finish = resolve; }) } };
    hub.authenticate = async s => { s.authenticated = true; };
    const old = failed ? hub.end('failed', 'stale') : connect();
    const fresh = connect();
    await tick();
    assert.equal(hub.session.channel, fresh.channel);
    finish();
    await tick();
    assert.equal(hub.session.channel, fresh.channel);
    assert.equal(fresh.rejected(), 0);
    if (!failed) assert.equal(old.rejected(), 1);
  }
});

test('resuming a tunnel rechecks pairing, transport and mode after closing the old peer', async () => {
  await ready();
  for (const change of ['forgotten', 'closed', 'account']) {
    const { hub, connect } = connectionFixture();
    let finish, welcomed = false;
    hub.session = { peer: { close: () => new Promise(resolve => { finish = resolve; }) } };
    hub.authenticate = async () => { welcomed = true; };
    const pending = connect();
    if (change === 'forgotten') hub.pairs.get = () => undefined;
    if (change === 'closed') pending.channel.readyState = 'closed';
    if (change === 'account') hub.connector.config.directOnly = false;
    finish();
    await tick();
    assert.equal(welcomed, false, change);
    assert.equal(hub.session, null);
    assert.equal(pending.rejected(), 1);
  }
});

test('a cancellation arriving during startup is not stuck behind the first pending panel', async () => {
  await ready();
  const { hub, connect, nonce } = connectionFixture();
  let readyNow, release, openingId, closed = 0;
  hub.authenticate = async session => {
    session.authenticated = true;
    session.skyNonce = nonce;
    session.skyShare = {
      handle: (_, __, id) => new Promise(resolve => { openingId = id; release = resolve; }),
      cancelOpening(id) { if (id === openingId) closed++; },
    };
    await new Promise(resolve => { readyNow = resolve; });
  };
  hub.sendToPeer = () => {};
  const pending = connect();
  await tick();
  const id = crypto.randomUUID();
  pending.send({ op: 'begin', attempt: 1 }, id);
  pending.send({ op: 'cancelOpening', openingId: id });
  readyNow();
  await tick();
  release({});
  assert.equal(closed, 1);
  assert.equal(pending.rejected(), 0);
});

function lanResume() {
  const { session, results, request } = peer();
  const calls = [];
  Object.assign(session, {
    id: crypto.randomUUID(), resumeDeviceId: session.deviceId, expiresAt: Date.now() + 60000,
    authenticated: false, status: 'waiting',
    peer: { async setRemoteDescription() { calls.push('answer'); }, async close() { calls.push('close'); } },
  });
  const pair = { deviceId: session.deviceId, key: session.key };
  const hub = Object.assign(Object.create(DirectHub.prototype), {
    session, generation: 0, tunnel: {}, resume: {},
    pairs: { get: () => pair, list: () => [], remember() { calls.push('remember'); } },
    connector: {
      config: { directOnly: true, deviceId: 'pc' }, setDirectMode() { calls.push('mode'); },
      async onFrame() { calls.push('ready'); }, async pushCodexUsage() {}, async syncHistory() {},
    },
    async syncResume() {},
  });
  const answer = { v: 1, id: session.id, name: 'test', deviceId: session.deviceId,
    sdp: 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 AB:CD\r\n' };
  answer.mac = answerMac(session.key, answer);
  const hello = () => hub.receive(session, request({ id: session.id, deviceId: session.deviceId }, 'direct.hello'));
  return { hub, session, pair, calls, results, answer: encodeQr('answer', answer), hello };
}

test('a forgotten or replaced LAN pairing cannot reconnect through a pending answer', async () => {
  for (const reason of ['forgotten', 'changed', 'server']) {
    const { hub, calls, answer } = lanResume();
    if (reason === 'server') hub.connector.config.directOnly = false;
    else hub.pairs.get = () => reason === 'changed' ? { key: 'new key' } : undefined;
    await assert.rejects(hub.answer(answer), /取消/);
    assert.deepEqual(calls, ['close']);
  }
});

test('a delayed hello cannot restore a forgotten pairing or send a welcome after a mode change', async () => {
  await ready();
  for (const stage of ['before', 'during']) {
    const { hub, session, calls, results, hello } = lanResume();
    if (stage === 'before') hub.pairs.get = () => undefined;
    else hub.syncResume = async () => { hub.connector.config.directOnly = false; };
    await assert.rejects(hello(), /取消/);
    assert.equal(session.authenticated, false);
    assert.deepEqual(results, []);
    assert.deepEqual(calls, stage === 'before' ? [] : ['remember']);
  }
});

test('simultaneous hello callbacks only send one welcome and start one history sync', async () => {
  await ready();
  const { calls, results, hello } = lanResume();
  await Promise.all([hello(), hello()]);
  assert.deepEqual(calls, ['remember', 'ready']);
  assert.equal(results.length, 1);
});

test('WebRTC resets the channel before closing the transport even if the other side stalls', async () => {
  for (const stalled of [false, true]) {
    const { hub, session, calls } = lanResume();
    let notify;
    session.channel.stateChange = { subscribe(fn) {
      notify = fn;
      return { unSubscribe() { calls.push('unsubscribe'); } };
    } };
    session.channel.close = () => {
      calls.push('reset');
      if (!stalled) setImmediate(() => { calls.push('ack'); notify('closed'); });
    };
    const closing = hub.end('idle');
    assert.equal(hub.session, null);
    await closing;
    assert.deepEqual(calls, ['reset', ...(stalled ? [] : ['ack']), 'unsubscribe', 'close']);
  }
});

test('LAN resume uses existing direct mode without rewriting config or waiting for a relay', async () => {
  const { hub, calls, answer } = lanResume();
  await hub.answer(answer);
  assert.deepEqual(calls, ['answer']);
});

test('a superseded ready callback does not initiate history sync on the replacement channel', async () => {
  await ready();
  const { hub, calls, hello } = lanResume();
  hub.connector.onFrame = async () => { hub.session = peer().session; };
  hub.connector.syncHistory = async () => { calls.push('history'); };
  hub.connector.pushCodexUsage = async () => { calls.push('usage'); };
  await hello();
  assert.deepEqual(calls, ['remember']);
});

test('if an offer changes hands while a retry waits, do not return the replacement', async () => {
  const { hub, session, pair } = lanResume();
  session.status = 'gathering';
  hub.offer = async () => {
    hub.session = { ...session, id: crypto.randomUUID(), offerValue: { id: 'replacement' } };
    return { id: session.id };
  };
  await assert.rejects(hub.resumeOffer(pair, { pcId: 'pc' }), /取消/);
});
