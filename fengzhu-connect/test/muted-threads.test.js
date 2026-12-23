const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MutedThreadsStore } = require('../src/muted-threads');
const { Connector } = require('../src/connector');
const { WorkbenchApi } = require('../src/workbench-api');
const { ready, encryptJson } = require('../src/crypto');

test('MutedThreadsStore persists LWW mute state and prunes expired unmute tombstones', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-muted-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = 1_000_000;
  const store = new MutedThreadsStore(dir, { now: () => clock });

  assert.equal(store.isMuted('t-1'), false);
  assert.deepEqual(store.mutedIds(), []);

  // Mute t-1 at t=1_000_000.
  const r1 = store.set('t-1', true, clock);
  assert.equal(r1.applied, true);
  assert.equal(r1.changed, true);
  assert.equal(store.isMuted('t-1'), true);
  assert.deepEqual(store.mutedIds(), ['t-1']);

  // Stale unmute from earlier timestamp is ignored.
  const stale = store.set('t-1', false, clock - 500);
  assert.equal(stale.applied, false);
  assert.equal(store.isMuted('t-1'), true);

  // Reloading from disk preserves muted state.
  const reloaded = new MutedThreadsStore(dir, { now: () => clock });
  assert.equal(reloaded.isMuted('t-1'), true);
  assert.deepEqual(reloaded.mutedIds(), ['t-1']);

  // Newer unmute creates a tombstone; after 31 days it is pruned.
  const r2 = reloaded.set('t-1', false, clock + 1000);
  assert.equal(r2.applied, true);
  assert.equal(r2.changed, true);
  assert.equal(reloaded.isMuted('t-1'), false);
  assert.equal(reloaded.snapshot().entries['t-1'].muted, false);

  clock += 31 * 24 * 60 * 60_000;
  assert.equal(reloaded.snapshot().entries['t-1'], undefined);
});

test('Connector thread.mute updates presence, status.json, and workbench events', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-muted-conn-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const connector = Object.create(Connector.prototype);
  connector.config = { deviceId: 'pc-1', deviceName: 'PC', directOnly: false };
  connector.mutedThreads = new MutedThreadsStore(dir);
  connector.desktopStatuses = new Map();
  connector.statusFile = path.join(dir, 'status.json');
  connector.lifecycle = 'running';
  connector.isConnected = () => true;
  connector.activeThreadSnapshot = () => [];
  connector.canShutdownSafely = () => true;
  connector.log = () => {};
  let publishedPresence = 0;
  connector.publishPresence = () => { publishedPresence += 1; };
  const wbEvents = [];
  connector.workbenchApi = { pushEvent: (type, threadId, payload) => wbEvents.push({ type, threadId, payload }) };

  const res = await connector.executeCommand({
    action: 'thread.mute',
    args: { threadId: 'claude:abc', muted: true, changedAt: 5_000 },
  });
  assert.equal(res.ok, true);
  assert.equal(res.muted, true);
  assert.deepEqual(res.mutedIds, ['claude:abc']);
  assert.equal(publishedPresence, 1);
  assert.equal(wbEvents.length, 1);
  assert.equal(wbEvents[0].type, 'thread.muted');
  assert.deepEqual(wbEvents[0].payload.mutedThreads, ['claude:abc']);

  const presence = connector.presencePayload(6_000);
  assert.deepEqual(presence.mutedThreads.ids, ['claude:abc']);
  assert.equal(presence.mutedThreads.entries['claude:abc'].muted, true);

  // Flush status.json write and check mutedThreads is present for Desktop Rust.
  await connector._statusWriter?.running;
  const statusJson = JSON.parse(fs.readFileSync(connector.statusFile, 'utf8'));
  assert.deepEqual(statusJson.mutedThreads, ['claude:abc']);

  // Unmuting restores empty list.
  const res2 = await connector.executeCommand({
    action: 'thread.mute',
    args: { threadId: 'claude:abc', muted: false, changedAt: 7_000 },
  });
  assert.equal(res2.muted, false);
  assert.deepEqual(res2.mutedIds, []);
  assert.equal(publishedPresence, 2);
});

test('WorkbenchApi exposes POST /workbench/threads/:id/mute and thread muted flag', async (t) => {
  await ready();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-muted-wb-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const key = Buffer.alloc(32, 9);
  const id = 'thread-mute-1';
  const row = {
    id,
    archived: false,
    updatedAt: 2000,
    ...encryptJson(key, 'history.thread', id, id, { id, backend: 'codex', title: 'Test', updatedAt: 2000 }),
  };
  const connector = Object.create(Connector.prototype);
  connector.config = { accountKey: key, deviceName: 'PC' };
  connector.mutedThreads = new MutedThreadsStore(dir);
  connector.directHistory = { ready: Promise.resolve(), threads: new Map([[id, row]]) };
  connector.isConnected = () => false;

  const api = Object.create(WorkbenchApi.prototype);
  api.connector = connector;
  connector.workbenchApi = api;
  api.liveStatuses = new Map();
  api.liveApprovals = new Map();
  api.waitingForThread = () => null;
  api.events = [];
  api.waiters = new Set();
  api.seq = 0;
  api.groups = [];
  api.prefs = {};
  api.availableBackends = () => [];
  api.storageScope = () => 'test-scope';

  const before = await api.readLocalThreads();
  assert.equal(before[0].muted, false);

  const reply = await api.routeRequest(
    'POST',
    new URL(`http://127.0.0.1/workbench/threads/${encodeURIComponent(id)}/mute`),
    async () => ({ muted: true, changedAt: 10_000 }),
  );
  assert.equal(reply.muted, true);
  assert.deepEqual(reply.mutedIds, [id]);

  const after = await api.readLocalThreads();
  assert.equal(after[0].muted, true);

  const boot = await api.bootstrap();
  assert.deepEqual(boot.mutedThreads, [id]);
});
