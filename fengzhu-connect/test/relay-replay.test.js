'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Connector } = require('../src/connector');

function fixture(request) {
  const seen = [], notices = [];
  const owner = Object.assign(Object.create(Connector.prototype), {
    lastSequence: 10, config: { deviceName: 'Fixture' },
    ws: { terminate() { this.terminated = true; } },
    api: { path: p => p, request },
    onFrame: async function(raw) {
      const frame = JSON.parse(raw);
      seen.push(frame.sequence);
      this.lastSequence = frame.sequence;
    },
    emit(kind) { notices.push(kind); },
    publishPresence() {}, republishActiveThreadStatuses() {}, phoneQueueItems() { return []; },
    writeStatus() {}, log() {},
  });
  const ready = () => Connector.prototype.onFrame.call(owner, JSON.stringify({ type: 'ready', latestSequence: 30 }));
  return { owner, seen, notices, ready };
}

test('byte-limited short pages must finish before live commands are drained', async () => {
  const urls = [];
  const { owner, seen, ready } = fixture(async url => {
    urls.push(url);
    if (urls.length === 1) {
      owner._replayPendingFrames.push(JSON.stringify({sequence:31}));
      return {items:[{sequence:11}], hasMore:true};
    }
    return {items:[{sequence:25},{sequence:30}], hasMore:false};
  });
  await ready();
  assert.deepEqual(seen, [11,25,30,31]);
  assert.deepEqual(urls, ['/events?after=10&limit=500','/events?after=11&limit=500']);
});

test('a short page without a continuation flag still ends a legacy replay', async () => {
  let pages = 0;
  const { seen, ready } = fixture(async () => { pages++; return {items:[{sequence:21}]}; });
  await ready();
  assert.equal(pages, 1);
  assert.deepEqual(seen, [21]);
});

test('a broken continuation does not skip past a gap or advertise readiness', async () => {
  const { owner, seen, notices, ready } = fixture(async () => {
    owner._replayPendingFrames.push(JSON.stringify({sequence:31}));
    return { items:[], hasMore:true };
  });
  await ready();
  assert.equal(owner.ws.terminated, true);
  assert.deepEqual(seen, []);
  assert.deepEqual(notices, []);
});

for (const fail of [false, true]) {
  test('an abandoned replay cannot drain or replace the new socket backlog, failure=' + fail, async () => {
    const pending = [JSON.stringify({sequence:32})];
    const { owner, seen, notices, ready } = fixture(async () => {
      owner.ws = {};
      owner._replayPendingFrames = pending;
      if (fail) throw new Error('old request timed out');
      return {items:[{sequence:11}], hasMore:false};
    });
    await ready();
    assert.deepEqual(seen, []);
    assert.equal(owner.replayingEvents, true);
    assert.equal(owner._replayPendingFrames, pending);
    assert.deepEqual(notices, []);
  });
}

test('live commands arriving during a slow drain cannot overtake earlier commands', async () => {
  const { owner, seen, ready } = fixture(async () => {
    owner._replayPendingFrames.push(JSON.stringify({sequence:31}), JSON.stringify({sequence:32}));
    return {items:[], hasMore:false};
  });
  const handle = owner.onFrame;
  owner.onFrame = async function(raw) {
    if (JSON.parse(raw).sequence === 31) {
      const live = JSON.stringify({sequence:33});
      if (this.replayingEvents) this._replayPendingFrames.push(live);
      else await this.onFrame(live);
    }
    await handle.call(this,raw);
  };
  await ready();
  assert.deepEqual(seen, [31,32,33]);
  assert.equal(owner.replayingEvents, false);
});

test('a saturated live buffer reconnects at the last applied cursor instead of dropping a command', async () => {
  let finish;
  const page = new Promise(resolve => { finish = resolve; });
  const { owner, seen, notices, ready } = fixture(() => page);
  const socket = new EventEmitter();
  let terminations = 0;
  socket.terminate = () => { terminations++; };
  owner.ws = null;
  owner.config.serverUrl = 'https://127.0.0.1:1';
  owner.api.token = async () => 'fixture';
  owner.api.webSocketPath = () => '/ws';
  owner.noteRelayFrame = () => {};
  owner.createWebSocket = () => socket;
  await owner._connectOnce();
  const catchingUp = ready();
  for (let i = 0; i < 2002; i++) socket.emit('message', JSON.stringify({ sequence: 31 + i }));
  assert.equal(terminations, 1);
  finish({ items:[{sequence:25}], hasMore:false });
  await catchingUp;
  assert.equal(owner.lastSequence, 10);
  assert.deepEqual(seen, []);
  assert.deepEqual(notices, []);
});
