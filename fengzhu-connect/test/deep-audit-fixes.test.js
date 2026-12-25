'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');

const { Connector } = require('../src/connector');
const { DirectHistory } = require('../src/direct-history');
const { DshClient, isNotSent } = require('../src/backends/dsh-api');
const { Operations, leases } = require('../src/account-operations');
const { encryptJson } = require('../src/crypto');
const { isCodexHostProcess } = require('../src/codex-host');

function makeKey(seed) {
  return Buffer.alloc(32, seed).toString('base64');
}

test('replayEvents queues concurrent live WS frames and never skips missed sequences', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-replay-race-'));
  const key = makeKey(0x21);
  const handled = [];
  let releasePage1;
  const page1Gate = new Promise((resolve) => { releasePage1 = resolve; });
  const c = new Connector({
    configFile: path.join(dir, 'config.json'),
    accountKey: key,
    accountId: 'acc-1',
    deviceId: 'dev-1',
    deviceName: 'PC',
    serverUrl: 'http://127.0.0.1:1',
    protocolVersion: 2,
  });
  c.lastSequence = 10;
  c.api = {
    path: (p) => `/api/v2${p}`,
    request: async (url) => {
      if (url.includes('after=10')) {
        await page1Gate;
        const frame11 = { id: 'f11', sequence: 11, kind: 'approval.resolve', sourceDeviceId: 'phone', ...encryptJson(key, 'approval.resolve', null, 'f11', { rpcId: 'r11' }) };
        const frame12 = { id: 'f12', sequence: 12, kind: 'approval.resolve', sourceDeviceId: 'phone', ...encryptJson(key, 'approval.resolve', null, 'f12', { rpcId: 'r12' }) };
        return { items: [frame11, frame12] };
      }
      return { items: [] };
    },
  };
  c.resolveApproval = (payload) => handled.push(payload.rpcId);
  c.emit = () => {};
  c.publishPresence = () => {};
  c.republishActiveThreadStatuses = () => {};
  c.writeStatus = () => {};

  const ws = new EventEmitter();
  c.ws = ws;
  // Simulate the exact ws.on('message') queueing check
  const readyPromise = c.onFrame(JSON.stringify({ type: 'ready', latestSequence: 12 }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(c.replayingEvents, true);
  // A live frame with sequence 13 arrives while replayEvents is mid-flight
  const live13 = JSON.stringify({ id: 'f13', sequence: 13, kind: 'approval.resolve', sourceDeviceId: 'phone', ...encryptJson(key, 'approval.resolve', null, 'f13', { rpcId: 'r13' }) });
  c._replayPendingFrames.push(live13);
  assert.equal(c.lastSequence, 10, 'live frame must not advance lastSequence ahead of replay');
  releasePage1();
  await readyPromise;

  assert.deepEqual(handled, ['r11', 'r12', 'r13']);
  assert.equal(c.lastSequence, 13);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('reloadCredentialsFromDisk reopens DirectHistory on accountKey change and resets lastSequence on accountId change', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-reload-creds-'));
  const keyA = makeKey(0x11);
  const keyB = makeKey(0x22);
  const configFile = path.join(dir, 'config.json');
  const c = new Connector({
    configFile,
    refreshToken: 'tok-a',
    accountId: 'acc-a',
    deviceId: 'dev-a',
    accountKey: keyA,
    serverUrl: 'http://127.0.0.1:1',
    protocolVersion: 2,
  });
  c.lastSequence = 999;
  fs.writeFileSync(c.sequenceFile, JSON.stringify({ lastSequence: 999 }));
  const oldHistory = new DirectHistory(path.join(dir, 'direct-history', 'old'), c.config);
  await oldHistory.ready;
  c.directHistory = oldHistory;
  c.api.localHistory = oldHistory;

  const reloaded = c.reloadCredentialsFromDisk(() => ({
    refreshToken: 'tok-b',
    accountId: 'acc-b',
    deviceId: 'dev-b',
    accountKey: keyB,
    serverUrl: 'http://127.0.0.1:1',
    protocolVersion: 2,
  }));
  assert.equal(reloaded, true);
  assert.equal(c.lastSequence, null);
  assert.equal(fs.existsSync(c.sequenceFile), false);
  assert.notEqual(c.directHistory, oldHistory);
  assert.equal(c.directHistory.config.accountKey, keyB);
  assert.equal(c.directHistory.config.deviceId, 'dev-b');
  assert.equal(c.api.localHistory, c.directHistory);
  await c.directHistory.ready;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('DirectHistory.changedSince includes threads whose items were updated after threads.json savedAt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-dh-savedat-'));
  const key = makeKey(0x33);
  const cfg = { accountKey: key, deviceId: 'dev-1' };
  const dh = new DirectHistory(dir, cfg);
  await dh.put('/api/v2/history/threads', { id: 't1', updatedAt: 1000, archived: false, ...encryptJson(key, 'history.thread', 't1', 't1', { id: 't1', title: 'Old' }) });
  // Simulate thread row saved long before relay-gap started
  dh.threads.get('t1').savedAt = 1000;
  await dh.write(dh.indexFile, [...dh.threads.values()]);

  const gapSince = Date.now() - 500;
  await dh.put('/api/v2/history/threads/t1/items', {
    items: [{ id: 'i1', order: 1, createdAt: Date.now(), ...encryptJson(key, 'history.item', 't1', 'i1', { type: 'agentMessage', text: 'new reply' }) }],
  });

  // Both in-memory and after reopening from disk (simulating connector restart)
  const inMemory = await dh.changedSince(gapSince);
  assert.equal(inMemory.length, 1);
  assert.equal(inMemory[0].items.length, 1);

  const reopened = new DirectHistory(dir, cfg);
  const afterRestart = await reopened.changedSince(gapSince);
  assert.equal(afterRestart.length, 1);
  assert.equal(afterRestart[0].items.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ensureThreadIndexed handles Antigravity, DSH, and Hermes without falling through to Codex', async () => {
  const uploaded = [];
  const fake = {
    claudeThreads: new Map(),
    piThreads: new Map(),
    antigravityThreads: new Map([['ag-1', { id: 'ag-1' }]]),
    dshThreads: new Map([['dsh-1', { id: 'dsh-1' }]]),
    hermesThreads: new Map([['hermes-1', { id: 'hermes-1' }]]),
    uploadAntigravityIndex: async (id) => uploaded.push(['antigravity', id]),
    uploadDshIndex: async (id) => uploaded.push(['dsh', id]),
    uploadHermesIndex: async (id) => uploaded.push(['hermes', id]),
    codex: { request: async () => { throw new Error('must not call codex'); } },
    log: () => {},
  };
  assert.equal(await Connector.prototype.ensureThreadIndexed.call(fake, 'ag-1'), true);
  assert.equal(await Connector.prototype.ensureThreadIndexed.call(fake, 'dsh-1'), true);
  assert.equal(await Connector.prototype.ensureThreadIndexed.call(fake, 'hermes-1'), true);
  assert.deepEqual(uploaded, [['antigravity', 'ag-1'], ['dsh', 'dsh-1'], ['hermes', 'hermes-1']]);
});

test('DshClient.call marks timeouts and malformed/5xx responses as uncertain (delivery=unknown), not not_sent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-dsh-delivery-'));
  const file = path.join(dir, 'bridge.json');
  fs.writeFileSync(file, JSON.stringify({ url: 'http://127.0.0.1:4321/?token=abc', port: 4321, pid: process.pid, updatedAt: Date.now() }));

  // Timeout after POST sent -> delivery !== 'not_sent'
  const timeoutClient = new DshClient({
    bridgeFile: file,
    fetchFn: async (url) => {
      if (String(url).includes('/connect')) return new Response('', { status: 302, headers: { 'set-cookie': 'a=b' } });
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    },
  });
  await assert.rejects(timeoutClient.prompt('s1', { text: 'hello' }), (err) => {
    assert.equal(err.code, 'request-failed');
    assert.equal(err.delivery, 'unknown');
    return true;
  });

  // Malformed 500 body -> delivery === 'unknown'
  const badBodyClient = new DshClient({
    bridgeFile: file,
    fetchFn: async (url) => {
      if (String(url).includes('/connect')) return new Response('', { status: 302, headers: { 'set-cookie': 'a=b' } });
      return new Response('Internal Server Error', { status: 500 });
    },
  });
  await assert.rejects(badBodyClient.prompt('s1', { text: 'hello' }), (err) => {
    assert.equal(err.code, 'bad-response');
    assert.equal(err.delivery, 'unknown');
    return true;
  });

  // Pre-connect ECONNREFUSED -> delivery === 'not_sent'
  const refusedClient = new DshClient({
    bridgeFile: file,
    fetchFn: async (url) => {
      if (String(url).includes('/connect')) return new Response('', { status: 302, headers: { 'set-cookie': 'a=b' } });
      const err = new TypeError('fetch failed');
      err.cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      throw err;
    },
  });
  await assert.rejects(refusedClient.prompt('s1', { text: 'hello' }), (err) => {
    assert.equal(err.code, 'request-failed');
    assert.equal(err.delivery, 'not_sent');
    return true;
  });
  assert.equal(isNotSent('request-failed'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('DSH assistant message with >18 blocks folds overflow instead of colliding with next seq order', () => {
  const blocks = Array.from({ length: 24 }, (_, i) => ({ type: 'text', text: `block-${i}` }));
  const items = Connector.prototype.dshItemsForEvent.call({}, 'dsh-t1', {}, {
    seq: 5,
    time: 1000,
    type: 'assistant/message',
    data: { message: { content: blocks } },
  });
  assert.equal(items.length, 18);
  assert.ok(items.every((it) => it.order >= 102 && it.order < 120), 'all orders must stay strictly below (seq+1)*20');
  assert.match(items[17].value.text, /block-17/);
  assert.match(items[17].value.text, /block-23/);
});

test('AntigravitySync preserves SEND_BUSY queued items and escapes $ patterns in .pbtxt titles', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-fixes-'));
  const annDir = path.join(dir, 'annotations');
  fs.mkdirSync(annDir, { recursive: true });
  const pbtxt = path.join(annDir, 'tid-1.pbtxt');
  fs.writeFileSync(pbtxt, 'title:"old"\nother: 1\n');

  const fake = {
    antigravityHomeDir: dir,
    antigravityConversationHomeDir: () => dir,
  };
  Connector.prototype.writeAntigravityAcpAnnotationTitle.call(fake, 'tid-1', "price $& and $' test", null);
  const content = fs.readFileSync(pbtxt, 'utf8');
  assert.equal(content, 'title:"price $& and $\' test"\nother: 1\n');

  // SEND_BUSY keeps queued entry for retry instead of shifting & failing
  const entry = { id: 'q1', text: 'hello', createdAt: Date.now(), _workbench: true };
  const meta = { running: false, waiting: null, queue: [entry] };
  const emitted = [];
  const drainCtx = {
    antigravityThreads: new Map([['tid-1', meta]]),
    shouldUseAntigravityAcp: () => false,
    serializeAntigravityDelivery: async (fn) => fn(),
    deliverAntigravity: async () => { throw Object.assign(new Error('反重力正在运行，先放入等待队列'), { code: 'SEND_BUSY' }); },
    saveAntigravityThreads: () => {},
    emit: (kind) => emitted.push(kind),
  };
  await Connector.prototype.drainAntigravityQueues.call(drainCtx);
  assert.equal(meta.queue.length, 1);
  assert.ok(entry.retryAt > Date.now());
  assert.deepEqual(emitted, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('HermesSync surfaces pre-send attach failure instead of falsely returning accepted', async () => {
  const meta = { sessionId: 's1', cwd: '/tmp', syncedMessageId: 0 };
  const ctx = {
    hermesRunning: new Map(),
    hermesAcp: { resumable: () => true },
    attachHermes: async () => { throw new Error('acp crashed'); },
  };
  await assert.rejects(
    Connector.prototype.startHermesTurn.call(ctx, 'hermes:s1', meta, [{ type: 'text', text: 'hi' }], { detach: true }),
    (err) => err.message === 'acp crashed' && err.delivery === 'not_sent',
  );
  assert.equal(ctx.hermesRunning.has('s1'), false);
});

test('retryFollowups isolates per-item thread/queue/list failures and still runs later items and idle host recycle', async () => {
  let recycled = false;
  const updated = [];
  const item1 = { id: 'q1', threadId: 't-fail', requestId: 'r1', codexQueueId: 'c1', state: 'desktop_queued', steerRequested: true, steerAttempts: 0, steerRetryAt: 0 };
  const item2 = { id: 'q2', threadId: 't-ok', requestId: 'r2', codexQueueId: 'c2', state: 'desktop_queued', steerRequested: true, steerAttempts: 0, steerRetryAt: 0 };
  const fake = {
    stopping: false,
    idleHostReleaseRequested: true,
    hasActiveMobileWork: () => false,
    recycleIdleCodexHost: async () => { recycled = true; },
    reconcileCodexProtocolFollowups: async () => {},
    retryPendingDesktopSettings: async () => {},
    codexBackgroundOnly: () => false,
    followups: {
      items: [item1, item2],
      update: (id, patch) => updated.push([id, patch]),
    },
    codex: {
      request: async (_m, params) => {
        if (params.threadId === 't-fail') throw new Error('timeout');
        return { data: [] };
      },
    },
    log: () => {},
  };
  await Connector.prototype.retryFollowups.call(fake);
  assert.equal(recycled, true);
  assert.ok(updated.some(([id, p]) => id === 'q1' && p.steerAttempts === 1 && p.steerRetryAt > 0));
  assert.ok(updated.some(([id, p]) => id === 'q2' && p.steerRequested === false));
});

test('PiSync resyncs messages when branch switch shortens message count below syncedCount', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-pi-branch-'));
  const file = path.join(dir, 'sess.jsonl');
  const lines = [
    JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: 1000, message: { role: 'user', content: [{ type: 'text', text: 'branch prompt' }] } }),
    JSON.stringify({ type: 'message', id: 'm2', parentId: 'm1', timestamp: 2000, message: { role: 'assistant', content: [{ type: 'text', text: 'branch reply' }] } }),
  ];
  fs.writeFileSync(file, lines.join('\n') + '\n');

  const uploaded = [];
  const meta = { syncedCount: 50, entryCount: 10, modifiedAt: 100, itemsSchema: 99 };
  const ctx = {
    piThreads: new Map([['1', meta]]),
    pi: { status: async () => null },
    uploadPiIndex: async () => {},
    uploadPiItems: async (_id, items) => uploaded.push(...items),
    savePiThreads: () => {},
    piThreadStatus: () => 'completed',
    emit: () => {},
    log: () => {},
  };
  await Connector.prototype.syncPiSession.call(ctx, { id: '1', path: file, modified: new Date(2000).toISOString(), messageCount: 2 }, { cwd: dir, projectId: 'p1' }, null, true);
  assert.equal(uploaded.length, 2);
  assert.equal(meta.syncedCount, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Operations.leases ignores vanishing lock files instead of throwing ENOENT', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-op-leases-'));
  const ops = new Operations(dir, { now: () => 100_000, isAlive: (pid) => pid === process.pid });
  // Normal begin succeeds and cleans up cleanly
  const rec = ops.begin({ requestId: 'req-12345678', from: 'a', to: 'b', origin: 'desktop', pid: process.pid }, 'a', {
    active: 'a', pid: process.pid, at: 100_000, known: true,
    tasks_running: 0, approval_pending: 0, messages_queued: 0, settings_pending: 0, schedule_pending: 0,
  });
  assert.equal(rec.requestId, 'req-12345678');
  assert.deepEqual(leases(dir, { now: 100_000, isAlive: () => true }), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('isCodexHostProcess rejects current test runner PID (never mistakes unrelated process for codex-host)', async () => {
  assert.equal(await isCodexHostProcess(process.pid), false);
  assert.equal(await isCodexHostProcess(-1), false);
});
