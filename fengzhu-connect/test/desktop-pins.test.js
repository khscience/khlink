const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const { Connector } = require('../src/connector');
const { ready, decryptJson } = require('../src/crypto');
const { desktopPinState, mergeServerPinState, readDesktopPinState } = require('../src/history');
const { WorkbenchApi } = require('../src/workbench-api');
const { encryptJson } = require('../src/crypto');
const { loadSqlite } = require('../src/backends/antigravity');

const first = '00000000-0000-0000-0000-000000000001';
const second = '00000000-0000-0000-0000-000000000002';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-pins-'));
  // Remove only files created by this fixture, without recursive deletion.
  const file = path.join(root, 'state.json');
  t.after(() => { if (fs.existsSync(file)) fs.unlinkSync(file); fs.rmdirSync(root); });
  const connector = Object.create(Connector.prototype);
  connector.desktopStateFile = file;
  connector.config = { accountKey: Buffer.alloc(32) };
  const uploads = [];
  connector.api = { path: (p) => p, request: async (_p, { body }) => uploads.push({
    indexUpdatedAt: body.updatedAt,
    ...decryptJson(connector.config.accountKey, { ...body, kind: 'history.thread', threadId: body.id }),
  }) };
  const write = (ids) => fs.writeFileSync(file, JSON.stringify({ 'pinned-thread-ids': ids }));
  return { connector, uploads, write };
}

test('raw history and conversation uploads retain the current Desktop pins and order', async (t) => {
  await ready();
  const { connector, uploads, write } = fixture(t);
  write([second, first]);
  const oldTime = 1_700_000_000_000;
  await connector.syncThreadMetadata({ id: first, updatedAt: oldTime }, false);
  assert.equal(uploads[0].pinned, true);
  assert.equal(uploads[0].pinOrder, 1);
  assert.equal(uploads[0].updatedAt, oldTime);
  // Stale decorated input cannot override a more recent Desktop reorder.
  write([first, second]);
  await connector.syncThreadMetadata({ id: first, _fengzhuPinned: false, _fengzhuPinOrder: -1 }, false);
  assert.equal(uploads[1].pinOrder, 0);
  await connector.syncThreadMetadata({ id: first }, true);
  assert.equal(uploads[2].pinned, false);
});

test('presence supplies a complete current pin set, including explicit empty state', (t) => {
  const { connector, write } = fixture(t);
  connector.config.deviceId = 'computer';
  connector.desktopStatuses = new Map();
  assert.equal(connector.presencePayload().codexPins, null);
  assert.equal(connector.presencePayload().antigravityPins, null);
  write([second, first]);
  connector._antigravityPinsPublished = true;
  connector.antigravityThreads = new Map([[second, { pinned: true, pinOrder: 0 }], [first, { pinned: true, pinOrder: 1 }]]);
  assert.deepEqual(connector.presencePayload().codexPins, { connectorId: 'computer', ids: [second, first] });
  assert.deepEqual(connector.presencePayload().antigravityPins, { connectorId: 'computer', ids: [second, first] });
  write([]);
  connector.antigravityThreads = new Map([[first, { pinned: false, pinOrder: -1 }]]);
  assert.deepEqual(connector.presencePayload().codexPins, { connectorId: 'computer', ids: [] });
  assert.deepEqual(connector.presencePayload().antigravityPins, { connectorId: 'computer', ids: [] });
});

test('unpinning an old conversation reaches the newest page without changing its activity time', async (t) => {
  await ready();
  const { connector, uploads, write } = fixture(t);
  write([]);
  const oldTime = 1_700_000_000_000;
  const start = Date.now();
  await connector.syncPinnedMetadata(desktopPinState({ 'pinned-thread-ids': [] }), [first], [], [
    { id: first, updatedAt: oldTime, _fengzhuPinned: true, _fengzhuPinOrder: 0 },
  ]);
  assert.equal(uploads[0].pinned, false);
  assert.equal(uploads[0].pinOrder, -1);
  assert.equal(uploads[0].updatedAt, oldTime);
  assert.ok(uploads[0].indexUpdatedAt >= start);
});

test('a failed pin upload retries the removed IDs before acknowledging the new snapshot', async (t) => {
  const { connector, write } = fixture(t);
  write([second]);
  const previous = desktopPinState({ 'pinned-thread-ids': [first] });
  connector.desktopPins = previous;
  connector.desktopPinSignature = 'previous';
  connector.ws = { readyState: WebSocket.OPEN };
  connector.realtimeThreads = new Map();
  connector.desktopStatuses = new Map();
  connector.codex = { ready: true, request: async () => ({ data: [] }) };
  connector.syncNativeDesktopQueues = async () => {};
  connector.syncArchivedDesktopThreads = async () => {};
  connector.reconcileLiveStatusesFromRollouts = () => {};
  const calls = []; const events = [];
  connector.syncPinnedMetadata = async (pins, oldIds) => {
    calls.push({ ids: pins.ids, oldIds });
    if (calls.length === 1) throw new Error('temporary upload failure');
  };
  connector.emit = (kind) => events.push(kind);
  await assert.rejects(connector.syncDesktopActivity(), /temporary upload failure/);
  assert.equal(connector.desktopPinSignature, 'previous');
  assert.equal(connector.desktopPins, previous);
  await connector.syncDesktopActivity();
  assert.deepEqual(calls, [
    { ids: [second], oldIds: [first] },
    { ids: [second], oldIds: [first] },
  ]);
  assert.deepEqual(events, ['threads.updated']);
});

test('re-reads the desktop pin state only when the file changed', () => {
  const { readDesktopPinState } = require('../src/history');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-pin-state-'));
  const file = path.join(dir, '.codex-global-state.json');
  const id1 = '11111111-1111-1111-1111-111111111111'; const id2 = '22222222-2222-2222-2222-222222222222';
  fs.writeFileSync(file, JSON.stringify({ 'pinned-thread-ids': [id1] }));
  const realRead = fs.readFileSync; let reads = 0;
  fs.readFileSync = function (target, ...rest) { if (target === file) reads += 1; return realRead.call(this, target, ...rest); };
  try {
    assert.deepEqual(readDesktopPinState(file).ids, [id1]);
    assert.deepEqual(readDesktopPinState(file).ids, [id1]);
    assert.equal(reads, 1);
    fs.writeFileSync(file, JSON.stringify({ 'pinned-thread-ids': [id1, id2] }));
    assert.deepEqual(readDesktopPinState(file).ids, [id1, id2]);
    assert.equal(reads, 2);
    fs.rmSync(file);
    assert.equal(readDesktopPinState(file), null);
  } finally { fs.readFileSync = realRead; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('prefers live .codex-global-state.sqlite with app-server-pinned-thread-order-v1 over frozen json and tracks WAL updates', (t) => {
  const { DatabaseSync } = loadSqlite();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-pin-sqlite-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const jsonFile = path.join(dir, '.codex-global-state.json');
  const sqliteFile = path.join(dir, '.codex-global-state.sqlite');
  const id1 = '11111111-1111-1111-1111-111111111111';
  const id2 = '22222222-2222-2222-2222-222222222222';
  const id3 = '33333333-3333-3333-3333-333333333333';
  const staleId = '44444444-4444-4444-4444-444444444444';
  const owner = 'owner-abc123';

  // Legacy frozen JSON from before migration (older mtime).
  fs.writeFileSync(jsonFile, JSON.stringify({ 'pinned-thread-ids': [staleId, id1] }));
  const oldDate = new Date(Date.now() - 60_000);
  fs.utimesSync(jsonFile, oldDate, oldDate);

  // Live SQLite in WAL mode (Codex Desktop 26.1215+).
  const db = new DatabaseSync(sqliteFile);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('CREATE TABLE settings (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key)) WITHOUT ROWID');
  const upsert = db.prepare('INSERT OR REPLACE INTO settings (scope, key, value) VALUES (?, ?, ?)');
  upsert.run('global', 'electron-renderer-content-owner', JSON.stringify(owner));
  // Legacy pinned-thread-ids lacks id3 and still contains unpinned staleId.
  upsert.run('global', 'pinned-thread-ids', JSON.stringify([staleId, id1, id2]));
  upsert.run('global', 'electron-thread-read-state-v1', JSON.stringify({ unreadByIdentity: { [owner]: { local: [id3] } } }));
  upsert.run(`electron-owner-atoms:${owner}`, 'app-server-pinned-thread-order-v1', JSON.stringify([id2, id3, id1]));
  try {
    const firstRead = readDesktopPinState(jsonFile);
    assert.deepEqual(firstRead.ids, [id2, id3, id1]);
    assert.deepEqual(firstRead.orderById, { [id2]: 0, [id3]: 1, [id1]: 2 });
    assert.deepEqual(firstRead.unreadIds, [id3]);

    // Update order in WAL without closing the writer; cache must invalidate via -wal stat.
    upsert.run(`electron-owner-atoms:${owner}`, 'app-server-pinned-thread-order-v1', JSON.stringify([id3, id1, id2]));
    const secondRead = readDesktopPinState(jsonFile);
    assert.deepEqual(secondRead.ids, [id3, id1, id2]);
    assert.deepEqual(secondRead.orderById, { [id3]: 0, [id1]: 1, [id2]: 2 });

    // Unpinning all threads writes an empty array; stale pinned-thread-ids must not resurrect them.
    upsert.run(`electron-owner-atoms:${owner}`, 'app-server-pinned-thread-order-v1', JSON.stringify([]));
    const emptyRead = readDesktopPinState(jsonFile);
    assert.deepEqual(emptyRead.ids, []);
  } finally {
    db.close();
  }
});

test('refreshCodexAppServerPins reads Pinned section by section_position and degrades cleanly on older Codex', async (t) => {
  const { connector, write } = fixture(t);
  const third = '00000000-0000-0000-0000-000000000003';
  write([first]);
  const calls = [];
  connector.codex = {
    ready: true,
    version: '26.1215',
    request: async (method, params) => {
      calls.push({ method, params });
      if (method === 'threadSection/list') return { data: [{ id: 'sec-pinned', name: 'Pinned', appearance: null }] };
      if (method === 'thread/list' && params?.sectionId === 'sec-pinned' && !params?.cursor) {
        assert.equal(params.sortKey, 'section_position');
        assert.equal(params.useStateDbOnly, true);
        return { data: [{ id: third }, { id: second }], nextCursor: 'page-2' };
      }
      if (method === 'thread/list' && params?.sectionId === 'sec-pinned' && params?.cursor === 'page-2') {
        return { data: [{ id: first }], nextCursor: null };
      }
      return { data: [] };
    },
  };
  const ids = await connector.refreshCodexAppServerPins();
  assert.deepEqual(ids, [third, second, first]);
  const merged = connector.currentDesktopPinState();
  assert.deepEqual(merged.ids, [third, second, first]);
  assert.deepEqual(merged.orderById, { [third]: 0, [second]: 1, [first]: 2 });
  assert.deepEqual(mergeServerPinState({ unreadIds: [second] }, [third, first]), {
    ids: [third, first],
    orderById: { [third]: 0, [first]: 1 },
    unreadIds: [second],
  });

  // Older Codex build returning -32601 disables section RPCs once and falls back to file state.
  let legacyCalls = 0;
  connector.codex = {
    ready: true,
    version: '25.1000',
    request: async (method) => {
      if (method === 'threadSection/list') {
        legacyCalls += 1;
        throw new Error('JSON-RPC -32601: unknown variant `threadSection/list`');
      }
      return { data: [] };
    },
  };
  assert.equal(await connector.refreshCodexAppServerPins(), null);
  assert.equal(await connector.refreshCodexAppServerPins(), null);
  assert.equal(legacyCalls, 1);
  assert.deepEqual(connector.currentDesktopPinState().ids, [first]);
});

test('WorkbenchApi overlays live Codex pin order onto DirectHistory rows', async () => {
  await ready();
  const key = Buffer.alloc(32, 7);
  const rowA = { id: first, archived: false, updatedAt: 1000, ...encryptJson(key, 'history.thread', first, first, { id: first, backend: 'codex', title: 'A', pinned: true, pinOrder: 0, updatedAt: 1000 }) };
  const rowB = { id: second, archived: false, updatedAt: 2000, ...encryptJson(key, 'history.thread', second, second, { id: second, backend: 'codex', title: 'B', pinned: false, pinOrder: -1, updatedAt: 2000 }) };
  const connector = {
    config: { accountKey: key },
    directHistory: { ready: Promise.resolve(), threads: new Map([[first, rowA], [second, rowB]]) },
    currentDesktopPinState: () => ({ ids: [second, first], orderById: { [second]: 0, [first]: 1 }, unreadIds: [] }),
  };
  const api = Object.create(WorkbenchApi.prototype);
  api.connector = connector;
  api.liveStatuses = new Map();
  api.liveApprovals = new Map();
  api.waitingForThread = () => null;
  const threads = await api.readLocalThreads();
  const byId = Object.fromEntries(threads.map((item) => [item.id, item]));
  assert.equal(byId[second].pinned, true);
  assert.equal(byId[second].pinOrder, 0);
  assert.equal(byId[first].pinned, true);
  assert.equal(byId[first].pinOrder, 1);
});
