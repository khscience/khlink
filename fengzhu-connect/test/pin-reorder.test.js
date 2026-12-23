const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Connector } = require('../src/connector');
const { runSidebarScript, isPinAlreadyInPosition, pinReorderApplied, pinOrderMap } = require('../src/desktop-sidebar');

test('pin reorder helpers evaluate relative moves accurately', () => {
  assert.equal(isPinAlreadyInPosition(['a', 'b', 'c'], 'a', 'b', 'before'), true);
  assert.equal(isPinAlreadyInPosition(['a', 'b', 'c'], 'b', 'a', 'after'), true);
  assert.equal(isPinAlreadyInPosition(['a', 'b', 'c'], 'c', 'b', 'before'), false);

  assert.equal(pinReorderApplied(['a', 'b', 'c', 'd'], ['a', 'd', 'b', 'c'], 'd', 'b', 'before'), true);
  assert.equal(pinReorderApplied(['a', 'b', 'c', 'd'], ['b', 'c', 'a', 'd'], 'a', 'c', 'after'), true);
  assert.equal(pinReorderApplied(['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'd'], 'd', 'b', 'before'), false);
  assert.deepEqual(pinOrderMap(['d', 'a', 'b']), { d: 0, a: 1, b: 2 });
});

test('runSidebarScript passes TargetTitleFile and Position for reorder_pin', async () => {
  let capturedArgs = null;
  let titleText = '';
  let targetText = '';
  const execFileFn = (_bin, args, _opts, cb) => {
    capturedArgs = args;
    const ti = args.indexOf('-TitleFile');
    const di = args.indexOf('-TargetTitleFile');
    titleText = fs.readFileSync(args[ti + 1], 'utf8');
    targetText = fs.readFileSync(args[di + 1], 'utf8');
    cb(null, JSON.stringify({ ok: true, reason: null, state: 'done' }));
  };
  const res = await runSidebarScript({
    app: 'claude',
    action: 'reorder_pin',
    title: '03-5 策略研究',
    targetTitle: '02 总体调度',
    position: 'before',
    execFileFn,
  });
  assert.equal(res.ok, true);
  assert.equal(titleText, '03-5 策略研究');
  assert.equal(targetText, '02 总体调度');
  assert.equal(capturedArgs[capturedArgs.indexOf('-Action') + 1], 'reorder_pin');
  assert.equal(capturedArgs[capturedArgs.indexOf('-Position') + 1], 'before');
});

test('Codex reorderCodexPinOnDesktop drags pinned row, waits for state file update, and syncs metadata', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-codex-pin-reorder-'));
  const stateFile = path.join(dir, '.codex-global-state.json');
  const writeState = (order) => fs.writeFileSync(stateFile, JSON.stringify({
    'pinned-thread-ids': order,
    'electron-persisted-atom-state': { 'unified-sidebar-pinned-order-v1': order },
  }));
  writeState(['t1', 't2', 't3']);

  const titles = { t1: 'Alpha', t2: 'Beta', t3: 'Gamma' };
  const emitted = [];
  let syncedPins = null;
  const fake = Object.create(Connector.prototype);
  fake.desktopStateFile = stateFile;
  fake.codex = {
    request: async (method, params) => {
      if (method === 'thread/read') return { thread: { id: params.threadId, name: titles[params.threadId] } };
      if (method === 'thread/list') return { data: Object.entries(titles).map(([id, name]) => ({ id, name })) };
      throw new Error(`unexpected ${method}`);
    },
  };
  fake.execFileFn = (_bin, args, _opts, cb) => {
    assert.equal(args[args.indexOf('-App') + 1], 'codex');
    assert.equal(args[args.indexOf('-Action') + 1], 'reorder_pin');
    assert.equal(args[args.indexOf('-Position') + 1], 'before');
    writeState(['t3', 't1', 't2']);
    cb(null, JSON.stringify({ ok: true, state: 'done' }));
  };
  fake.syncPinnedMetadata = async (nextPins) => { syncedPins = nextPins; };
  fake.emit = (kind, threadId, payload) => emitted.push({ kind, threadId, payload });
  fake.log = () => {};

  const out = await fake.reorderCodexPinOnDesktop({ threadId: 't3', targetId: 't1', position: 'before' });
  assert.equal(out.synced, true);
  assert.equal(out.changed, true);
  assert.equal(out.backend, 'codex');
  assert.deepEqual(out.orderedIds, ['t3', 't1', 't2']);
  assert.deepEqual(out.pinOrderById, { t3: 0, t1: 1, t2: 2 });
  assert.ok(syncedPins);
  assert.equal(emitted.some((e) => e.kind === 'threads.updated'), true);

  // Calling again when already in position is a fast no-op.
  const noop = await fake.reorderCodexPinOnDesktop({ threadId: 't3', targetId: 't1', position: 'before' });
  assert.equal(noop.synced, true);
  assert.equal(noop.changed, false);

  // Non-pinned thread is refused cleanly.
  await assert.rejects(() => fake.reorderCodexPinOnDesktop({ threadId: 't9', targetId: 't1', position: 'before' }), /已置顶/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Claude reorderClaudePinOnDesktop drags pinned row, clears probe cache, and triggers sync', async () => {
  let diskOrder = ['local_a', 'local_b', 'local_c'];
  let synced = false;
  const fake = Object.create(Connector.prototype);
  fake.claudeThreads = new Map([
    ['claude-1', { id: 'claude-1', desktopId: 'local_a', title: '01 任务A', pinned: true }],
    ['claude-2', { id: 'claude-2', desktopId: 'local_b', title: '02 任务B', pinned: true }],
    ['claude-3', { id: 'claude-3', desktopId: 'local_c', title: '03 任务C', pinned: true }],
  ]);
  fake.claudeDesktop = {
    listSessions: () => [
      { desktopId: 'local_a', title: '01 任务A', pinned: true, archived: false },
      { desktopId: 'local_b', title: '02 任务B', pinned: true, archived: false },
      { desktopId: 'local_c', title: '03 任务C', pinned: true, archived: false },
    ],
    readPinnedOrder: () => diskOrder,
    sidebarPins: { probe: { key: 'cached', order: diskOrder } },
  };
  fake.execFileFn = (_bin, args, _opts, cb) => {
    assert.equal(args[args.indexOf('-App') + 1], 'claude');
    assert.equal(args[args.indexOf('-Action') + 1], 'reorder_pin');
    assert.equal(args[args.indexOf('-Position') + 1], 'after');
    diskOrder = ['local_b', 'local_c', 'local_a'];
    cb(null, JSON.stringify({ ok: true, state: 'done' }));
  };
  fake.syncClaudeDesktopSessions = async () => { synced = true; };
  fake.log = () => {};

  const out = await fake.reorderClaudePinOnDesktop({ threadId: 'claude-1', targetId: 'claude-3', position: 'after' });
  assert.equal(out.synced, true);
  assert.equal(out.changed, true);
  assert.equal(out.backend, 'claude');
  assert.deepEqual(out.orderedIds, ['claude-2', 'claude-3', 'claude-1']);
  assert.deepEqual(out.pinOrderById, { 'claude-2': 0, 'claude-3': 1, 'claude-1': 2 });
  assert.equal(fake.claudeDesktop.sidebarPins.probe, null);
  assert.equal(synced, true);
});

test('Antigravity thread.pin.reorder invokes reorder_pin mode and confirms app_storage order', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-pin-reorder-'));
  const storageFile = path.join(dir, 'app_storage.json');
  const idA = '11111111-1111-4111-8111-111111111111';
  const idB = '22222222-2222-4222-8222-222222222222';
  const idC = '33333333-3333-4333-8333-333333333333';
  const writeStorage = (order) => fs.writeFileSync(storageFile, JSON.stringify({ pinned_conversations_order: order }));
  writeStorage([idA, idB, idC]);

  let polled = false;
  let saved = false;
  const fake = Object.create(Connector.prototype);
  fake.antigravityStorageFile = storageFile;
  fake.antigravityThreads = new Map([
    [idA, { pinned: true, pinOrder: 0 }],
    [idB, { pinned: true, pinOrder: 1 }],
    [idC, { pinned: true, pinOrder: 2 }],
  ]);
  fake.runAntigravitySend = async (convId, mode, text) => {
    assert.equal(convId, idC);
    assert.equal(mode, 'reorder_pin');
    assert.deepEqual(JSON.parse(text), { targetId: idA, position: 'before' });
    writeStorage([idC, idA, idB]);
    return { ok: true, reason: 'reordered' };
  };
  fake.saveAntigravityThreads = () => { saved = true; };
  fake.pollAntigravity = async () => { polled = true; };
  fake.log = () => {};

  const out = await fake.antigravityCommand({
    action: 'thread.pin.reorder',
    threadId: idC,
    args: { threadId: idC, targetId: idA, position: 'before' },
  });
  assert.equal(out.synced, true);
  assert.equal(out.changed, true);
  assert.equal(out.backend, 'antigravity');
  assert.deepEqual(out.orderedIds, [idC, idA, idB]);
  assert.equal(fake.antigravityThreads.get(idC).pinOrder, 0);
  assert.equal(fake.antigravityThreads.get(idA).pinOrder, 1);
  assert.equal(saved, true);
  assert.equal(polled, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Hermes thread.pin.reorder persists pinOrder and uploads changed indexes', async () => {
  const uploaded = [];
  const emitted = [];
  let saved = false;
  const fake = Object.create(Connector.prototype);
  fake.hermesThreads = new Map([
    ['h1', { sessionId: 's1', title: 'H1', pinned: true, pinOrder: 0, updatedAt: 100 }],
    ['h2', { sessionId: 's2', title: 'H2', pinned: true, pinOrder: 1, updatedAt: 200 }],
    ['h3', { sessionId: 's3', title: 'H3', pinned: true, pinOrder: 2, updatedAt: 300 }],
  ]);
  fake.uploadHermesIndex = async (id, meta) => { uploaded.push({ id, pinOrder: meta.pinOrder }); };
  fake.saveHermesThreads = () => { saved = true; };
  fake.emit = (kind) => emitted.push(kind);

  const out = await fake.hermesCommand({
    action: 'thread.pin.reorder',
    threadId: 'h3',
    args: { threadId: 'h3', targetId: 'h1', position: 'before', orderedIds: ['h3', 'h1', 'h2'] },
  });
  assert.equal(out.synced, true);
  assert.equal(out.changed, true);
  assert.deepEqual(out.orderedIds, ['h3', 'h1', 'h2']);
  assert.deepEqual(out.pinOrderById, { h3: 0, h1: 1, h2: 2 });
  assert.equal(fake.hermesIndexValue('h3', fake.hermesThreads.get('h3')).pinOrder, 0);
  assert.equal(fake.hermesIndexValue('h1', fake.hermesThreads.get('h1')).pinOrder, 1);
  assert.equal(uploaded.length, 3);
  assert.equal(saved, true);
  assert.equal(emitted.includes('threads.updated'), true);
});

test('DSH thread.pin.reorder returns clean unsupported result without throwing', async () => {
  const fake = Object.create(Connector.prototype);
  fake.dshThreads = new Map([['dsh-1', { sessionId: 's1', pinned: true }]]);
  const out = await fake.dshCommand({
    action: 'thread.pin.reorder',
    threadId: 'dsh-1',
    args: { threadId: 'dsh-1', targetId: 'dsh-2', position: 'before' },
  });
  assert.equal(out.synced, false);
  assert.equal(out.unsupported, true);
  assert.equal(out.backend, 'dsh');
  assert.match(out.reason, /暂不支持/);
});
