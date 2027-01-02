'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { Worker } = require('node:worker_threads');
const { WebSocketServer } = require('ws');
const { ready, encryptJson, decryptJson } = require('../src/crypto');
const { RelaySocket } = require('../src/skydive-relay');
const { AccountSkydive } = require('../src/skydive-account');

test('only authenticated account context scopes remembered consent, never phone arguments', async () => {
  async function identity({ accountId = 'a', pc = 'pc', phone = 'phone', serverUrl = 'wss://a' } = {}) {
    let command;
    const sky = new AccountSkydive({ platform: 'win32', start: () => ({
      read(req) { command = req; return { state: 'pending' }; }, close() {},
    }) });
    try {
      await sky.receive({ socket: {}, pc, accountId, serverUrl,
        frame: { kind: 'file.command', sequence: 0, sourceDeviceId: phone, targetDeviceId: pc },
        payload: { requestId: 'sky-' + randomUUID(), args: { op: 'begin', sessionId: randomUUID(), sentAt: Date.now(),
          phoneId: phone, pcId: pc, identity: 'a'.repeat(64), remember: true, control: true } },
        reply: value => assert.equal(value.ok, true) });
      assert.equal(command.remember, undefined);
      assert.equal(command.control, undefined);
      return command.identity;
    } finally { sky.close(); }
  }
  const key = await identity();
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.notEqual(key, 'a'.repeat(64));
  assert.equal(await identity(), key);
  for (const field of ['pc', 'phone', 'accountId', 'serverUrl']) assert.notEqual(await identity({ [field]: 'other' }), key);
  assert.equal(await identity({ accountId: null }), undefined);
});

function request(config, op = 'frame') {
  const kind = 'file.command', id = randomUUID();
  return JSON.stringify({ kind, id, sequence: 0, sourceDeviceId: 'phone', targetDeviceId: 'pc',
    ...encryptJson(config.accountKey, kind, null, id, {
      action: 'skydive.preview', requestId: 'sky-' + randomUUID(),
      args: { op, sentAt: Date.now(), sessionId: randomUUID(), phoneId: 'phone', pcId: 'pc' },
    }) });
}

async function fixture(t) {
  await ready();
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => { for (const ws of server.clients) ws.terminate(); server.close(); });
  await once(server, 'listening');
  const url = 'ws://127.0.0.1:' + server.address().port;
  return { server, url, config: { deviceId: 'pc', serverUrl: url, accountId: 'test', accountKey: randomBytes(32) } };
}

test('relay answers an encrypted preview while the connector event loop is blocked', { timeout: 20000 }, async t => {
  const { server, url, config } = await fixture(t);
  const connected = once(server, 'connection');
  const worker = new Worker(`
    const { workerData:d, parentPort:p } = require('node:worker_threads');
    const socket = new (require(d.module).RelaySocket)(d.url, {}, d.config);
    socket.on('open', () => {
      p.postMessage('blocked');
      Atomics.wait(new Int32Array(d.pause), 0, 0, 7000);
      p.postMessage('released');
    });
    socket.on('close', () => p.close());
    socket.on('message', () => { throw new Error('unexpected forwarding'); });
  `, { eval: true, workerData: { module: require.resolve('../src/skydive-relay'), url, config,
    pause: new SharedArrayBuffer(4) } });
  t.after(() => worker.terminate());
  const states = [];
  worker.on('message', v => states.push(v));
  const blocked = once(worker, 'message');
  const [ws] = await connected;
  assert.equal((await blocked)[0], 'blocked');
  const result = once(ws, 'message');
  ws.send(request(config)); // no session exists, must answer without touching any desktop
  const frame = JSON.parse((await result)[0]);
  assert.equal(frame.kind, 'file.result');
  assert.equal(frame.targetDeviceId, 'phone');
  assert.equal(decryptJson(config.accountKey, frame).ok, false);
  assert.deepEqual(states, ['blocked']);
});

test('abnormal relay loss closes the old worker and reconnect rejects a delayed listen request', { timeout: 15000 }, async t => {
  const { server, url, config } = await fixture(t);
  async function connect() {
    const incoming = once(server, 'connection');
    const client = new RelaySocket(url, {}, config);
    t.after(() => client.terminate());
    await once(client, 'open');
    return { client, peer: (await incoming)[0] };
  }
  const old = await connect();
  const delayed = request(config, 'listen');
  const closed = once(old.client, 'close');
  old.peer.terminate();
  assert.equal((await closed)[0], 1006);
  assert.throws(() => old.client.send('old command'), /relay closed/);
  const fresh = await connect();
  const response = once(fresh.peer, 'message');
  fresh.peer.send(delayed);
  const packet = JSON.parse((await response)[0]);
  const result = decryptJson(config.accountKey, packet);
  assert.equal(result.ok, false);
  // Only Windows reaches the lease check for a listen request. Other
  // platforms refuse the operation before it can touch a panel.
  const expected = process.platform === 'win32' ? /重新连接/ :
    process.platform === 'darwin' ? /^Mac 当前仅支持 Freefall/ : /^目前仅支持连接 Windows 电脑$/;
  assert.match(result.error, expected);
  assert.equal(result.result, undefined);
  assert.equal(packet.blob, undefined);
  const pong = once(fresh.client, 'pong');
  fresh.client.ping();
  await pong;
});

test('relay worker reports lease boundaries without sharing screen data with the main thread', { timeout: 15000 }, async t => {
  const { server, url, config } = await fixture(t);
  const connected = once(server, 'connection');
  // Use the production worker entry with an isolated pending-consent panel.
  const worker = new Worker(`
    const { workerData } = require('node:worker_threads');
    const moduleUnderTest = require(workerData.account);
    moduleUnderTest.AccountSkydive = class extends moduleUnderTest.AccountSkydive {
      constructor(opts) {
        super({ ...opts, platform: 'win32', start: () => ({
          read: () => ({ state: 'pending' }), close() {},
        }) });
      }
    };
    require(workerData.relay);
  `, { eval: true, workerData: {
    ...config, url, options: {}, mode: 'relay',
    account: require.resolve('../src/skydive-account'), relay: require.resolve('../src/skydive-relay'),
  } });
  t.after(() => worker.terminate());
  const transitions = [];
  worker.on('message', entry => { if (entry.event === 'skyActivity') transitions.push(entry.data); });
  const [peer] = await connected;
  const result = once(peer, 'message');
  peer.send(request(config, 'begin'));
  const packet = decryptJson(config.accountKey, JSON.parse((await result)[0]));
  assert.equal(packet.result.state, 'pending');
  const closed = once(worker, 'exit');
  peer.terminate();
  await closed;
  assert.deepEqual(transitions, [true, false]);
});

test('ordinary traffic, ping, credential change and shutdown use the original socket', { timeout: 15000 }, async t => {
  const { server, url, config } = await fixture(t);
  const connected = once(server, 'connection');
  const client = new RelaySocket(url, {}, config);
  t.after(() => client.terminate());
  await once(client, 'open');
  const [ws] = await connected;
  const incoming = once(ws, 'message');
  client.send('ordinary');
  assert.equal((await incoming)[0].toString(), 'ordinary');
  const pong = once(client, 'pong');
  client.ping();
  await pong;
  client.disableSkydive();
  const fence = once(ws, 'message');
  client.send('disabled');
  await fence;
  const received = [];
  ws.on('message', () => received.push('reply'));
  const messages = [];
  client.on('message', msg => messages.push(msg));
  const done = once(client, 'message');
  ws.send(request(config));
  ws.send('normal event');
  await done;
  assert.deepEqual(messages, ['normal event']);
  assert.deepEqual(received, []);
  const closed = once(client, 'close');
  client.close(1000, 'done');
  assert.equal((await closed)[0], 1000);
});
