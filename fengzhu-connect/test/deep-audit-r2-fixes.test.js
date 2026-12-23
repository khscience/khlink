'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');

const { processIsConnector } = require('../src/process-lock');
const { AttachmentStore } = require('../src/attachment-store');
const { ImageRefPhones } = require('../src/history-images');
const { DirectHistory } = require('../src/direct-history');
const { LightMode } = require('../src/light-mode');
const { PhoneShell } = require('../src/phone-shell');
const { BridgeApi } = require('../src/api');
const { DirectHub } = require('../src/direct-hub');
const { WorkbenchApi } = require('../src/workbench-api');
const { VideoPreviews } = require('../src/video-previews');
const { CodexClient } = require('../src/codex-client');
const { killChildTree } = require('../src/process-tree');
const { decryptJson } = require('../src/crypto');
const { Connector, codexUsageSignature, USAGE_HEARTBEAT_MS } = require('../src/connector');
const { usagePayload } = require('../src/codex-account-usage');
const { ClaudeBackend } = require('../src/backends/claude-backend');
const { parseScriptArgs } = require('../src/backends/claude-desktop-mac');
const { snappyDecompress } = require('../src/backends/claude-desktop');
const claudeDesktopSync = require('../src/backends/claude-desktop-sync');
const { AntigravityAcp } = require('../src/backends/antigravity-acp');
const antigravitySync = require('../src/backends/antigravity-sync');
const { HermesAcp } = require('../src/backends/hermes-acp');
const hermesSync = require('../src/backends/hermes-sync');
const dshSync = require('../src/backends/dsh-sync');
const piSync = require('../src/backends/pi-sync');

function mkTmp(t, prefix = 'kh-r2-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const TEST_KEY = crypto.randomBytes(32).toString('base64');

// [C-1] process-lock recognizes bundled Windows connector CLI path
test('[C-1] processIsConnector recognizes bundled installer connector\\src\\cli.js start path', () => {
  const startedAt = Date.now();
  const bundled = processIsConnector(1234, startedAt, () => ({
    name: 'node.exe',
    cmd: '"C:\\Users\\me\\AppData\\Local\\khLink\\connector\\src\\cli.js" start --config "C:\\Users\\me\\AppData\\Roaming\\FengzhuAgentBridge\\config.json"',
    created: startedAt - 1000,
  }));
  assert.equal(bundled, true);

  const unrelated = processIsConnector(1234, startedAt, () => ({
    name: 'node.exe',
    cmd: 'node.exe C:\\projects\\other-app\\server.js',
    created: startedAt - 1000,
  }));
  assert.equal(unrelated, false);

  const cliWithoutStart = processIsConnector(1234, startedAt, () => ({
    name: 'node.exe',
    cmd: 'node.exe C:\\Users\\me\\AppData\\Local\\khLink\\connector\\src\\cli.js status',
    created: startedAt - 1000,
  }));
  assert.equal(cliWithoutStart, false);
});

// [C-2] saveSequence force reset & ready replay failure handling
test('[C-2] saveSequence supports force reset and initial 0; failed replay does not drain live frames or advance lastSequence', async (t) => {
  const dir = mkTmp(t);
  const seqFile = path.join(dir, 'seq.json');
  const owner = {
    lastSequence: null,
    sequenceFile: seqFile,
    log() {},
  };
  Connector.prototype.saveSequence.call(owner, 0, { force: true });
  assert.equal(owner.lastSequence, 0);
  assert.equal(JSON.parse(fs.readFileSync(seqFile, 'utf8')).lastSequence, 0);

  Connector.prototype.saveSequence.call(owner, 50);
  assert.equal(owner.lastSequence, 50);
  // Without force, downward update is ignored.
  Connector.prototype.saveSequence.call(owner, 12);
  assert.equal(owner.lastSequence, 50);
  // With force, downward reset succeeds.
  Connector.prototype.saveSequence.call(owner, 12, { force: true });
  assert.equal(owner.lastSequence, 12);
  assert.equal(JSON.parse(fs.readFileSync(seqFile, 'utf8')).lastSequence, 12);

  // Failed replayEvents must terminate socket and never drain _replayPendingFrames or advance lastSequence.
  let terminated = false;
  let onlineEmitted = false;
  let liveHandled = 0;
  const fakeWs = { terminate() { terminated = true; } };
  const connector = {
    ws: fakeWs,
    lastSequence: 10,
    sequenceFile: seqFile,
    replayingEvents: false,
    _replayPendingFrames: null,
    config: { deviceName: 'PC', deviceId: 'pc-1', accountKey: TEST_KEY },
    log() {},
    saveSequence: Connector.prototype.saveSequence,
    emit(kind) { if (kind === 'connector.online') onlineEmitted = true; },
    publishPresence() {},
    republishActiveThreadStatuses() {},
    phoneQueueItems() { return []; },
    writeStatus() {},
    async replayEvents() {
      // Simulate a live frame arriving mid-replay that would advance sequence to 25 if drained.
      this._replayPendingFrames.push(JSON.stringify({ kind: 'command', sequence: 25, targetDeviceId: 'other-pc' }));
      throw new Error('503 replay unavailable');
    },
    async onFrame(raw, opts) {
      const parsed = JSON.parse(raw);
      if (parsed.sequence === 25) liveHandled += 1;
      return Connector.prototype.onFrame.call(this, raw, opts);
    },
  };
  await Connector.prototype.onFrame.call(connector, JSON.stringify({ type: 'ready', latestSequence: 25 }));
  assert.equal(terminated, true);
  assert.equal(onlineEmitted, false);
  assert.equal(liveHandled, 0);
  assert.equal(connector.lastSequence, 10);
  assert.equal(connector.replayingEvents, true);
});

// [C-3] WorkbenchApi.readProjectFile security boundary
test('[C-3] readProjectFile ignores untrusted cwd, trusts workspace/cachedThreads, and blocks configDir & credential files', (t) => {
  const root = mkTmp(t);
  const workspace = path.join(root, 'workspace');
  const threadDir = path.join(root, 'thread-proj');
  const outsideDir = path.join(root, 'outside');
  const configDir = path.join(root, 'connector-config');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(threadDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(path.join(workspace, '.aws'), { recursive: true });
  fs.mkdirSync(path.join(workspace, '.config', 'gh'), { recursive: true });

  fs.writeFileSync(path.join(workspace, 'ok.txt'), 'hello workspace');
  fs.writeFileSync(path.join(threadDir, 'note.md'), 'hello thread');
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'top secret');
  fs.writeFileSync(path.join(configDir, 'direct-control.json'), '{"secret":1}');
  fs.writeFileSync(path.join(workspace, '.npmrc'), '//registry/:_authToken=123');
  fs.writeFileSync(path.join(workspace, '.netrc'), 'password xyz');
  fs.writeFileSync(path.join(workspace, '.git-credentials'), 'https://u:p@github.com');
  fs.writeFileSync(path.join(workspace, '.aws', 'credentials'), '[default]\naws_secret_access_key=abc');
  fs.writeFileSync(path.join(workspace, '.config', 'gh', 'hosts.yml'), 'github.com:\n  oauth_token: gho_123');

  const wb = new WorkbenchApi({
    config: { workspace, configFile: path.join(configDir, 'config.json') },
    cachedThreads: () => [{ id: 't1', cwd: threadDir }],
  }, { configDir });

  // Trusted workspace & thread roots work.
  assert.equal(wb.readProjectFile({ filePath: 'ok.txt', cwd: workspace }).text, 'hello workspace');
  assert.equal(wb.readProjectFile({ filePath: 'note.md', cwd: threadDir }).text, 'hello thread');

  // Untrusted cwd query param MUST NOT widen allowedRoots.
  assert.throws(() => wb.readProjectFile({ filePath: 'secret.txt', cwd: outsideDir }), /安全限制/);
  assert.throws(() => wb.readProjectFile({ filePath: path.join(outsideDir, 'secret.txt'), cwd: outsideDir }), /安全限制/);

  // Connector configDir and sensitive credential files are blocked even inside trusted roots.
  assert.throws(() => wb.readProjectFile({ filePath: '.npmrc', cwd: workspace }), /敏感凭据/);
  assert.throws(() => wb.readProjectFile({ filePath: '.netrc', cwd: workspace }), /敏感凭据/);
  assert.throws(() => wb.readProjectFile({ filePath: '.git-credentials', cwd: workspace }), /敏感凭据/);
  assert.throws(() => wb.readProjectFile({ filePath: '.aws/credentials', cwd: workspace }), /敏感凭据/);
  assert.throws(() => wb.readProjectFile({ filePath: '.config/gh/hosts.yml', cwd: workspace }), /敏感凭据/);

  // Even if configDir were somehow listed as a thread cwd, configDir itself is blocked by isSensitive.
  const wb2 = new WorkbenchApi({
    config: { workspace: configDir, configFile: path.join(configDir, 'config.json') },
  }, { configDir });
  assert.throws(() => wb2.readProjectFile({ filePath: 'direct-control.json', cwd: configDir }), /敏感凭据/);
});

// [C-4] AttachmentStore quarantines corrupt file & Connector.start cleans up on post-lock throw
test('[C-4] AttachmentStore quarantines corrupt registry and Connector.start releases lock & stops codex on post-lock error', async (t) => {
  const dir = mkTmp(t);
  const file = path.join(dir, 'mcp-attachments.dat');
  fs.writeFileSync(file, 'not-valid-protected-payload{{{');
  const store = new AttachmentStore(file);
  const items = store.load();
  assert.deepEqual(items, []);
  assert.equal(fs.existsSync(file), false);
  const quarantined = fs.readdirSync(dir).filter((name) => name.startsWith('mcp-attachments.dat.corrupt-'));
  assert.equal(quarantined.length, 1);

  let lockReleased = false;
  let codexStopped = false;
  const fakeConnector = {
    config: { configFile: path.join(dir, 'config.json'), accountKey: TEST_KEY },
    processLock: { acquire() {}, release() { lockReleased = true; } },
    codex: { async start() {}, async stop() { codexStopped = true; }, on() {} },
    attachmentStore: { clean() { throw new Error('disk failure'); } },
    writeStatus() {},
    cleanUploads() {},
    log() {},
  };
  await assert.rejects(() => Connector.prototype.start.call(fakeConnector), /disk failure/);
  assert.equal(lockReleased, true);
  assert.equal(codexStopped, true);
  assert.equal(fakeConnector.lifecycle, 'offline');
});

// [C-5] WorkbenchApi.close & DirectHub.close do not hang on active long-poll
test('[C-5] WorkbenchApi.close wakes long-poll waiters and DirectHub.close completes promptly with active HTTP connection', async (t) => {
  const dir = mkTmp(t);
  const wb = new WorkbenchApi({ config: { workspace: dir } });
  const fakeConnector = {
    config: { configFile: path.join(dir, 'config.json'), deviceId: 'pc-1', deviceName: 'PC', directOnly: false },
    workbenchApi: wb,
    isConnected: () => false,
    writeStatus() {},
    log() {},
  };
  const hub = new DirectHub(fakeConnector, {
    tunnel: { available: false, running: false, stop() {} },
  });
  await hub.start();
  let req;
  t.after(async () => {
    try { req?.destroy(); } catch {}
    await hub.close();
  });
  const { port } = hub.server.address();

  // Start a long-poll request that would otherwise hold the HTTP server open for 20s.
  const pollPromise = new Promise((resolve) => {
    req = http.get({
      host: '127.0.0.1',
      port,
      agent: false,
      path: '/workbench/events?since=0&timeout=20000',
      headers: { Authorization: `Bearer ${hub.controlSecret}`, Connection: 'close' },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve('ended'));
      res.on('close', () => resolve('closed'));
    });
    req.on('error', () => resolve('errored'));
  });

  // Deterministically wait for the request to enter waitEvents() (safe under heavy CPU load).
  const waitDeadline = Date.now() + 5000;
  while (wb.waiters.size < 1 && Date.now() < waitDeadline) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(wb.waiters.size, 1);

  const startedAt = Date.now();
  await hub.close();
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 1500, `DirectHub.close took ${elapsed}ms (expected < 1500ms)`);
  assert.equal(wb.waiters.size, 0);
  await pollPromise;
});

// [C-6] setDirectMode(false) catches up open relay & putHistoryItems skips digests/stats on localOnly
test('[C-6] setDirectMode(false) replays relay gap on open socket and putHistoryItems skips digests on localOnly', async () => {
  const cfgMod = require('../src/config');
  const origLoad = cfgMod.loadConfig;
  const origSave = cfgMod.saveConfig;
  let savedCfg = null;
  cfgMod.loadConfig = () => ({ directOnly: true, refreshToken: 'tok', serverUrl: 'https://example.invalid', accountKey: TEST_KEY });
  cfgMod.saveConfig = (next) => { savedCfg = next; };
  try {
    let replayed = 0; let flushed = 0; let republished = 0;
    const connector = {
      config: { directOnly: true, refreshToken: 'tok', serverUrl: 'https://example.invalid', accountKey: TEST_KEY },
      api: { config: { directOnly: true }, serverAbort: new AbortController() },
      ws: { readyState: WebSocket.OPEN },
      reloadCredentialsFromDisk() {},
      replayRelayGap() { replayed += 1; },
      flushPendingStatusFrames() { flushed += 1; },
      republishActiveThreadStatuses() { republished += 1; },
      isConnected: () => true,
      writeStatus() {},
    };
    await Connector.prototype.setDirectMode.call(connector, false);
    assert.equal(savedCfg?.directOnly, false);
    assert.equal(replayed, 1);
    assert.equal(flushed, 1);
    assert.equal(republished, 1);
  } finally {
    cfgMod.loadConfig = origLoad;
    cfgMod.saveConfig = origSave;
  }

  // Test BridgeApi.sendRequest tagging localOnly: true
  const api = new BridgeApi({ directOnly: true, serverUrl: 'https://example.invalid' });
  api.localHistory = { async put() { return { saved: 2 }; } };
  const localResult = await api.sendRequest('/api/v2/history/threads/t1/items', { method: 'PUT', body: { items: [{ id: 'i1' }] } });
  assert.equal(localResult.saved, 2);
  assert.equal(localResult.localOnly, true);

  // Test putHistoryItems skipping digests.remember & uploadStats.add when localOnly
  let remembered = 0;
  let statsAdded = 0;
  const putOwner = {
    api: { path: (p) => p, async request() { return { saved: 1, localOnly: true }; } },
    historyUploadDigests: () => ({
      filter: (_tid, rows) => ({ send: rows.map((row) => ({ row, info: { kind: 'other' } })), skipped: [] }),
      remember() { remembered += 1; },
    }),
    uploadStats: { add() { statsAdded += 1; } },
  };
  const out = await Connector.prototype.putHistoryItems.call(putOwner, 't1', [{ id: 'r1', order: 1, ciphertext: 'x' }]);
  assert.equal(out.localOnly, true);
  assert.equal(remembered, 0);
  assert.equal(statsAdded, 0);

  // Verify non-localOnly DOES remember and count stats.
  putOwner.api.request = async () => ({ saved: 1 });
  await Connector.prototype.putHistoryItems.call(putOwner, 't1', [{ id: 'r1', order: 1, ciphertext: 'x' }]);
  assert.equal(remembered, 1);
  assert.equal(statsAdded, 1);
});

// [C-7] Claude history items clip text/input and cap inline images below 12 MiB
test('[C-7] uploadClaudeHistoryItems & persistClaudeItem clip oversized text/input and cap inline images', async () => {
  const uploaded = [];
  const owner = {
    config: { accountKey: TEST_KEY },
    imageRefPhones: { enabled: () => false },
    claudeThreads: new Map([['th-1', { id: 'th-1', nextOrder: 0 }]]),
    upsertClaudeThread(id, patch) {
      const next = { ...(this.claudeThreads.get(id) || { id }), ...patch };
      this.claudeThreads.set(id, next);
      return next;
    },
    historyItemFrame: Connector.prototype.historyItemFrame,
    async putHistoryItems(_tid, batch) { uploaded.push(...batch); },
    emit() {},
    log() {},
  };

  const hugeText = 'A'.repeat(200 * 1024);
  const hugeInput = { payload: 'B'.repeat(100 * 1024) };
  const hugeImages = [
    { mimeType: 'image/png', data: 'x'.repeat(4_000_000) },
    { mimeType: 'image/png', data: 'y'.repeat(4_000_000) },
    { mimeType: 'image/png', data: 'z'.repeat(4_000_000) },
  ];

  await claudeDesktopSync.methods.uploadClaudeHistoryItems.call(owner, 'th-1', [{
    id: 'item-1', order: 1, at: 1000, type: 'mcpToolCall', tool: 'Bash',
    text: hugeText, input: hugeInput, images: hugeImages,
  }]);
  assert.equal(uploaded.length, 1);
  const dec1 = decryptJson(TEST_KEY, { kind: 'history.item', threadId: 'th-1', ...uploaded[0] });
  assert.ok(Buffer.byteLength(dec1.text, 'utf8') <= 64 * 1024 + 128);
  assert.equal(dec1.truncated, true);
  assert.equal(dec1.input._truncated, true);
  assert.ok(Buffer.byteLength(dec1.input.preview, 'utf8') <= 32 * 1024 + 128);
  assert.equal(dec1.images.length, 1, 'second and third 4MB inline images trimmed to fit budget');

  // Same check for persistClaudeItem
  await Connector.prototype.persistClaudeItem.call(owner, 'th-1', {
    id: 'item-2', type: 'mcpToolCall', tool: 'Bash', text: hugeText, input: hugeInput, images: hugeImages, at: 2000,
  });
  assert.equal(uploaded.length, 2);
  const dec2 = decryptJson(TEST_KEY, { kind: 'history.item', threadId: 'th-1', ...uploaded[1] });
  assert.ok(Buffer.byteLength(dec2.text, 'utf8') <= 64 * 1024 + 128);
  assert.equal(dec2.input._truncated, true);
  assert.equal(dec2.images.length, 1);
});

// [C-8] ImageRefPhones defaults to enabled when no recent phone lacks support
test('[C-8] ImageRefPhones defaults enabled for desktop-only and quiet >14d accounts', (t) => {
  let now = 1_700_000_000_000;
  const phones = new ImageRefPhones(path.join(mkTmp(t), 'phones.json'), { now: () => now });
  assert.equal(phones.enabled(), true);
  phones.note('legacy-phone', false);
  assert.equal(phones.enabled(), false);
  now += 15 * 86_400_000;
  assert.equal(phones.enabled(), true);
});

// [C-9] Deterministic fallback timestamps across antigravity, dsh, hermes, pi sync
test('[C-9] undated history items use deterministic timestamps instead of Date.now()', async () => {
  const mkOwner = (extra = {}) => ({
    config: { accountKey: TEST_KEY },
    historyItemFrame: async (_tid, _id, value) => ({ nonce: 'n', ciphertext: JSON.stringify(value) }),
    uploaded: [],
    async putHistoryItems(_tid, batch) { this.uploaded.push(...batch); },
    ...extra,
  });

  // Antigravity
  const ag1 = mkOwner({ antigravityThreads: new Map([['ag-1', { createdAt: 1_700_000_000_000 }]]), antigravityItemTime: antigravitySync.methods.antigravityItemTime });
  const ag2 = mkOwner({ antigravityThreads: new Map([['ag-1', { createdAt: 1_700_000_000_000 }]]), antigravityItemTime: antigravitySync.methods.antigravityItemTime });
  await antigravitySync.methods.uploadAntigravityItems.call(ag1, 'ag-1', [{ id: 'i1', index: 0, value: { type: 'agentMessage', text: 'hi' } }]);
  await new Promise((r) => setTimeout(r, 15));
  await antigravitySync.methods.uploadAntigravityItems.call(ag2, 'ag-1', [{ id: 'i1', index: 0, value: { type: 'agentMessage', text: 'hi' } }]);
  assert.equal(ag1.uploaded[0].createdAt, ag2.uploaded[0].createdAt);
  assert.equal(ag1.uploaded[0].createdAt, 1_700_000_000_001);

  // DSH
  const dsh1 = mkOwner({ dshThreads: new Map([['dsh-1', { createdAt: 1_700_000_010_000 }]]) });
  const dsh2 = mkOwner({ dshThreads: new Map([['dsh-1', { createdAt: 1_700_000_010_000 }]]) });
  const evItems1 = dshSync.methods.dshItemsForEvent.call(dsh1, 'dsh-1', { createdAt: 1_700_000_010_000 }, { seq: 5, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: 'hello' }] } } });
  await new Promise((r) => setTimeout(r, 15));
  const evItems2 = dshSync.methods.dshItemsForEvent.call(dsh2, 'dsh-1', { createdAt: 1_700_000_010_000 }, { seq: 5, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: 'hello' }] } } });
  assert.equal(evItems1[0].at, evItems2[0].at);
  assert.equal(evItems1[0].at, 1_700_000_010_005);

  // Hermes
  const h1 = mkOwner({ hermesThreads: new Map([['h-1', { createdAt: 1_700_000_020_000 }]]), hermesMirrorFiles: async () => [] });
  const h2 = mkOwner({ hermesThreads: new Map([['h-1', { createdAt: 1_700_000_020_000 }]]), hermesMirrorFiles: async () => [] });
  const hm1 = await hermesSync.methods.hermesItemsForMessage.call(h1, 'h-1', { createdAt: 1_700_000_020_000 }, { id: 3, role: 'user', content: 'hi' });
  await new Promise((r) => setTimeout(r, 15));
  const hm2 = await hermesSync.methods.hermesItemsForMessage.call(h2, 'h-1', { createdAt: 1_700_000_020_000 }, { id: 3, role: 'user', content: 'hi' });
  assert.equal(hm1[0].at, hm2[0].at);
  assert.equal(hm1[0].at, 1_700_000_020_003);

  // Pi
  const p1 = mkOwner({ piThreads: new Map([['p-1', { createdAt: 1_700_000_030_000 }]]) });
  const p2 = mkOwner({ piThreads: new Map([['p-1', { createdAt: 1_700_000_030_000 }]]) });
  await piSync.methods.uploadPiItems.call(p1, 'p-1', [{ id: 'pi-1', order: 1, value: { type: 'agentMessage', text: 'ok' } }]);
  await new Promise((r) => setTimeout(r, 15));
  await piSync.methods.uploadPiItems.call(p2, 'p-1', [{ id: 'pi-1', order: 1, value: { type: 'agentMessage', text: 'ok' } }]);
  assert.equal(p1.uploaded[0].createdAt, p2.uploaded[0].createdAt);
  assert.equal(p1.uploaded[0].createdAt, 1_700_000_030_001);
});

// [C-10] connect single-flight, reconnectTimer clearing, and prior socket cleanup
test('[C-10] connect single-flights concurrent calls, clears reconnectTimer, and closes prior socket', async () => {
  let tokenCalls = 0;
  let resolveToken;
  const sockets = [];
  const makeWs = () => {
    const ws = new EventEmitter();
    ws.readyState = WebSocket.OPEN;
    ws.closed = false;
    ws.terminated = false;
    ws.close = () => { ws.closed = true; ws.readyState = WebSocket.CLOSED; };
    ws.terminate = () => { ws.terminated = true; ws.readyState = WebSocket.CLOSED; };
    sockets.push(ws);
    return ws;
  };
  const owner = {
    config: { serverUrl: 'https://relay.invalid', refreshToken: 'rt' },
    stopping: false,
    reconnectMs: 1000,
    api: {
      token: () => { tokenCalls += 1; return new Promise((r) => { resolveToken = r; }); },
      webSocketPath: () => '/ws',
    },
    createWebSocket: makeWs,
    connect: Connector.prototype.connect,
    _connectOnce: Connector.prototype._connectOnce,
    scheduleReconnect: Connector.prototype.scheduleReconnect,
    log() {},
  };

  // scheduleReconnect twice must clear the first timer
  owner.scheduleReconnect();
  const firstTimer = owner.reconnectTimer;
  owner.scheduleReconnect();
  assert.notEqual(owner.reconnectTimer, firstTimer);

  // Concurrent connect() calls share one flight and clear reconnectTimer
  const p1 = owner.connect();
  const p2 = owner.connect();
  assert.equal(owner.reconnectTimer, null);
  assert.equal(tokenCalls, 1);
  resolveToken('jwt-1');
  await Promise.all([p1, p2]);
  assert.equal(sockets.length, 1);

  // Subsequent connect closes prior open socket before assigning new one
  const p3 = owner.connect();
  resolveToken('jwt-2');
  await p3;
  assert.equal(sockets.length, 2);
  assert.equal(sockets[0].closed, true);
  assert.equal(owner.ws, sockets[1]);
});

// [C-11] CodexClient.start cleans up host on initialize failure
test('[C-11] CodexClient.start closes host transport and nulls this.host when initialize throws', async () => {
  const client = new CodexClient({ codexBin: process.execPath, workspace: os.tmpdir(), configFile: path.join(os.tmpdir(), 'c.json') });
  let closed = false;
  const fakeHost = new EventEmitter();
  fakeHost.state = { initialized: false };
  fakeHost.close = () => { closed = true; };
  fakeHost.send = () => {};

  const codexHost = require('../src/codex-host');
  const origEnsure = codexHost.ensureCodexHost;
  const origConnect = codexHost.connectHost;
  codexHost.ensureCodexHost = async () => ({ codexVersion: '1.0' });
  codexHost.connectHost = async () => fakeHost;
  client.useHost = () => true;
  client.request = async () => { throw new Error('initialize failed'); };
  try {
    await assert.rejects(() => client.start(), /initialize failed/);
    assert.equal(closed, true);
    assert.equal(client.host, null);
    assert.equal(client.ready, false);
  } finally {
    codexHost.ensureCodexHost = origEnsure;
    codexHost.connectHost = origConnect;
  }
});

// [C-12] startSessionWatcher attaches error handler without uncaughtException
test('[C-12] startSessionWatcher handles fs.watch error cleanly and schedules retry', (t) => {
  const root = mkTmp(t);
  const sessionsDir = path.join(root, 'sessions');
  fs.mkdirSync(sessionsDir, { recursive: true });
  const prevCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = root;
  t.after(() => {
    if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodexHome;
  });

  const logs = [];
  const owner = {
    stopping: false,
    desktopSyncTimers: new Map(),
    desktopSyncAt: new Map(),
    log: (e) => logs.push(String(e?.message || e)),
    bootstrapRecentRolloutStatuses: async () => {},
    startRolloutPoller() {},
    startSessionWatcher: Connector.prototype.startSessionWatcher,
  };
  owner.startSessionWatcher();
  assert.ok(owner.sessionWatcher);
  assert.ok(owner.sessionWatcher.listenerCount('error') >= 1);
  // Emit a simulated fs.watch error: must NOT throw uncaughtException!
  owner.sessionWatcher.emit('error', new Error('EPERM watch lost'));
  assert.equal(owner.sessionWatcher, null);
  assert.ok(owner._sessionWatcherRetryTimer);
  clearTimeout(owner._sessionWatcherRetryTimer);
  assert.ok(logs.some((m) => /session watcher error: EPERM watch lost/.test(m)));
});

// [C-13] Claude missing cwd throws CWD_MISSING & deliverAgentOnce / drainClaudeQueue guard result.failed
test('[C-13] missing cwd throws CWD_MISSING and result.failed emits followup.failed instead of followup.started', async () => {
  const be = new ClaudeBackend({ workspace: os.tmpdir() }, {
    claudeBin: 'claude.exe',
    resolveCwd: (dir) => dir,
  });
  const errors = [];
  be.on('error', (e) => errors.push(e));
  const { threadId } = be.newThread({ workdir: path.join(os.tmpdir(), 'nonexistent-cwd-' + crypto.randomUUID()) });
  assert.throws(
    () => be.startTurn(threadId, { text: 'hello' }),
    (err) => err.delivery === 'not_sent' && err.code === 'CWD_MISSING',
  );
  assert.equal(errors.length, 1);

  // Without an error listener attached, still throws CWD_MISSING cleanly (not ERR_UNHANDLED_ERROR)
  const beNoListener = new ClaudeBackend({ workspace: os.tmpdir() }, {
    claudeBin: 'claude.exe',
    resolveCwd: (dir) => dir,
  });
  const { threadId: tNoL } = beNoListener.newThread({ workdir: path.join(os.tmpdir(), 'nonexistent-cwd-' + crypto.randomUUID()) });
  assert.throws(
    () => beNoListener.startTurn(tNoL, { text: 'hello' }),
    (err) => err.delivery === 'not_sent' && err.code === 'CWD_MISSING',
  );

  // deliverAgentOnce guard on result.failed
  const emitted = [];
  const { SendReceipts } = require('../src/send-receipts');
  const receipts = new SendReceipts();
  const owner = {
    sendReceipts: receipts,
    emit: (kind, tid, val) => emitted.push({ kind, tid, val }),
  };
  await Connector.prototype.deliverAgentOnce.call(
    owner,
    { action: 'turn.start', requestId: 'req-fail-1', args: { threadId: 't1', text: 'hi' } },
    async () => ({ failed: true, error: 'missing cwd', code: 'CWD_MISSING' }),
    'claude',
  );
  assert.ok(emitted.some((e) => e.kind === 'followup.failed'));
  assert.ok(!emitted.some((e) => e.kind === 'followup.started'));

  // drainClaudeQueue guard on result.failed
  const emitted2 = [];
  const qOwner = {
    _claudeQueues: new Map([['t2', [{ id: 'q1', text: 'next', state: 'desktop_queued' }]]]),
    claudeQueue(id) { return this._claudeQueues.get(id); },
    claude: { isRunning: () => false },
    claudeDesktopBusy: () => false,
    serializeAgentMutation: async (_b, _t, fn) => fn(),
    saveClaudeQueue() {},
    claudeQueuedDriverArgs: () => ({}),
    executeClaudeCommand: async () => ({ failed: true, error: 'bad cwd', code: 'CWD_MISSING' }),
    emit: (kind, tid, val) => emitted2.push({ kind, tid, val }),
  };
  await Connector.prototype.drainClaudeQueue.call(qOwner, 't2');
  assert.ok(emitted2.some((e) => e.kind === 'followup.failed'));
  assert.ok(!emitted2.some((e) => e.kind === 'followup.started'));
});

// [C-14] Claude clears pendingApprovals on exit/error/result and emits approval.resolved
test('[C-14] ClaudeBackend clears pendingApprovals and wireClaudeBackend emits approval.resolved on turnComplete/terminal error', () => {
  const spawns = [];
  const be = new ClaudeBackend({ workspace: os.tmpdir() }, {
    claudeBin: 'claude.exe',
    spawnFn: () => {
      const child = new EventEmitter();
      child.exitCode = null; child.killed = false;
      child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
      child.stderr = new EventEmitter(); child.stderr.setEncoding = () => {}; child.stderr.resume = () => {};
      child.stdin = { write() {}, on() {} };
      child.kill = () => { child.killed = true; child.exitCode = 1; };
      spawns.push(child);
      return child;
    },
  });
  const { threadId } = be.newThread({ workdir: os.tmpdir() });
  const events = [];
  const connector = {
    claude: be,
    claudeThreads: new Map([[threadId, { id: threadId }]]),
    threadState: new Map(),
    upsertClaudeThread() {},
    setClaudeThreadFields() {},
    saveClaudeThreads() {},
    registerClaudeThreadOnDesktop() {},
    scheduleClaudeTranscriptSync() {},
    syncClaudeThreadMetadata: async () => {},
    drainClaudeQueue: async () => {},
    isLegacyLiveClaudeThread: () => false,
    emit: (kind, tid, val) => events.push({ kind, tid, val }),
    log() {},
  };
  Connector.prototype.wireClaudeBackend.call(connector);

  be.startTurn(threadId, { text: 'run' });
  const child = spawns[0];
  child.stdout.emit('data', JSON.stringify({ type: 'control_request', request_id: 'ap-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } }) + '\n');
  assert.equal(be.sessions.get(threadId).pendingApprovals.size, 1);

  child.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', is_error: false }) + '\n');
  assert.equal(be.sessions.get(threadId).pendingApprovals.size, 0);
  assert.ok(events.some((e) => e.kind === 'approval.resolved' && e.tid === threadId));

  // Terminal error / exit also clears pendingApprovals & emits approval.resolved
  events.length = 0;
  be.startTurn(threadId, { text: 'run2' });
  child.stdout.emit('data', JSON.stringify({ type: 'control_request', request_id: 'ap-2', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } }) + '\n');
  assert.equal(be.sessions.get(threadId).pendingApprovals.size, 1);
  child.exitCode = 1;
  child.emit('exit', 1);
  assert.equal(be.sessions.get(threadId).pendingApprovals.size, 0);
  assert.ok(events.some((e) => e.kind === 'approval.resolved' && e.tid === threadId));
});

// [C-15] MinimizeAfter switch in claude-desktop-mac & serialization of startClaudeDesktopNewSession
test('[C-15] MinimizeAfter is parsed as switch preserving -ImageFiles, and startClaudeDesktopNewSession serializes on _claudeDesktopSendChain', async (t) => {
  const parsed = parseScriptArgs([
    '-NoProfile', '-File', 'claude-desktop-new.ps1',
    '-TextFile', '/tmp/t.txt', '-ConfirmTrust', '-MinimizeAfter', '-ImageFiles', '/tmp/a.png|/tmp/b.png',
  ]);
  assert.equal(parsed.switches.has('MinimizeAfter'), true);
  assert.equal(parsed.params.ImageFiles, '/tmp/a.png|/tmp/b.png');

  const dir = mkTmp(t);
  const order = [];
  let releaseFirst;
  const owner = {
    config: { workspace: dir },
    claudeDesktop: { available: () => true, listSessions: () => [], focusedSessionId: () => '' },
    claudeLiveSnapshot: async () => ({ appRunning: true }),
    _claudeDesktopSendChain: new Promise((r) => { releaseFirst = r; }),
    log() {},
    execFileFn: (_exe, _args, _opts, cb) => {
      order.push('new:exec');
      cb(null, JSON.stringify({ ok: false, reason: 'desktop_not_running', delivery: 'not_sent' }));
    },
    startClaudeDesktopNewSession: claudeDesktopSync.methods.startClaudeDesktopNewSession,
  };
  const pending = owner.startClaudeDesktopNewSession('th-new', { text: 'hello' });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(order, [], 'waits for existing _claudeDesktopSendChain task');
  order.push('first-done');
  releaseFirst();
  await assert.rejects(() => pending, (err) => err.delivery === 'not_sent');
  assert.deepEqual(order, ['first-done', 'new:exec']);
});

// [C-16] Stale upload sweep, closeAllUploads, and readFile negative size safety
test('[C-16] sweepStaleUploads/closeAllUploads clean open FDs and readFile clamps negative size without leaking FD', (t) => {
  const dir = mkTmp(t);
  const sample = path.join(dir, 'sample.txt');
  fs.writeFileSync(sample, 'abcdef');

  const owner = {
    uploads: new Map(),
    uploadRoot: () => dir,
    beginUpload: Connector.prototype.beginUpload,
    writeUpload: Connector.prototype.writeUpload,
    abortUpload: Connector.prototype.abortUpload,
    sweepStaleUploads: Connector.prototype.sweepStaleUploads,
    closeAllUploads: Connector.prototype.closeAllUploads,
    readFile: Connector.prototype.readFile,
  };
  t.after(() => owner.closeAllUploads());

  // Negative size must clamp cleanly to 1 byte (never throw RangeError leaking FD)
  const r = owner.readFile({ path: sample, offset: 0, size: -50 });
  assert.equal(Buffer.from(r.data, 'base64').toString('utf8'), 'a');

  // Stale upload >30 min gets swept
  const u1 = owner.beginUpload({ threadId: 't1', name: 'old.bin' });
  const u2 = owner.beginUpload({ threadId: 't1', name: 'fresh.bin' });
  owner.uploads.get(u1.uploadId).lastActivityAt = Date.now() - 40 * 60_000;
  const swept = owner.sweepStaleUploads(30 * 60_000);
  assert.equal(swept, 1);
  assert.equal(owner.uploads.has(u1.uploadId), false);
  assert.equal(owner.uploads.has(u2.uploadId), true);

  owner.closeAllUploads();
  assert.equal(owner.uploads.size, 0);
});

// [C-17] DirectHistory validates Array in read() and evicts rejected Promise from withItems()
test('[C-17] DirectHistory sets aside non-array files and evicts rejected Promise entries in withItems', async (t) => {
  const dir = mkTmp(t);
  let damaged = 0;
  const dh = new DirectHistory(dir, { deviceId: 'pc-1', accountKey: TEST_KEY });
  await dh.ready;
  dh.onDamage = () => { damaged += 1; };

  const badFile = path.join(dir, 'not-an-array.json');
  fs.writeFileSync(badFile, JSON.stringify({ corrupt: true }));
  const rows = await dh.read(badFile);
  assert.deepEqual(rows, []);
  assert.equal(damaged, 1);
  assert.equal(fs.existsSync(badFile), false);

  // Evict rejected promise from this.items so next call retries cleanly
  let calls = 0;
  const origRead = dh.read.bind(dh);
  dh.read = async (file) => {
    calls += 1;
    if (calls === 1) throw new Error('transient EIO');
    return origRead(file);
  };
  const target = dh.itemFile('thread-retry');
  await assert.rejects(() => dh.withItems(target, (m) => m.size), /transient EIO/);
  assert.equal(dh.items.has(target), false);
  const retrySize = await dh.withItems(target, (m) => m.size);
  assert.equal(retrySize, 0);
  assert.equal(calls, 2);
});

// [C-18] LightMode.diskIndex LRU eviction
test('[C-18] LightMode caps diskIndex with insertion-order LRU eviction', async (t) => {
  const dir = mkTmp(t);
  const lm = new LightMode(dir, { maxDiskIndexFiles: 3 });
  assert.equal(lm.maxDiskIndexFiles, 3);
  await lm.diskRows(path.join(dir, 'a.jsonl'));
  await lm.diskRows(path.join(dir, 'b.jsonl'));
  await lm.diskRows(path.join(dir, 'c.jsonl'));
  // Touch 'a' so 'b' becomes LRU
  await lm.diskRows(path.join(dir, 'a.jsonl'));
  await lm.diskRows(path.join(dir, 'd.jsonl'));
  assert.equal(lm.diskIndex.size, 3);
  assert.equal(lm.diskIndex.has(path.join(dir, 'b.jsonl')), false);
  assert.equal(lm.diskIndex.has(path.join(dir, 'a.jsonl')), true);
  assert.equal(lm.diskIndex.has(path.join(dir, 'd.jsonl')), true);
});

// [C-19] VideoPreviews timeout/stop/TTL, killChildTree safety, and canShutdownSafely active agents
test('[C-19] VideoPreviews supports timeout, stop(), and failed-job TTL; canShutdownSafely checks active agent runs', async (t) => {
  const dir = mkTmp(t);
  const videoFile = path.join(dir, 'clip.mp4');
  fs.writeFileSync(videoFile, Buffer.alloc(1024));

  let now = 1_000_000;
  let killed = 0;
  let onFirstKill;
  const firstKillPromise = new Promise((r) => { onFirstKill = r; });
  const vp = new VideoPreviews({
    dir: path.join(dir, 'previews'),
    minSourceBytes: 100,
    timeoutMs: 40,
    failedJobTtlMs: 1000,
    now: () => now,
    log() {},
    spawn: () => {
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stderr.setEncoding = () => {};
      child.kill = () => { killed += 1; onFirstKill?.(); };
      return child;
    },
  });
  t.after(() => vp.stop());

  const first = vp.request(videoFile);
  assert.equal(first.status, 'pending');
  const keepAlive = setTimeout(() => {}, 5000);
  try {
    await firstKillPromise;
  } finally {
    clearTimeout(keepAlive);
  }
  // Wait for convert() catch/finally microtasks to populate failedAt
  const jobDeadline = Date.now() + 2000;
  while (vp.running && Date.now() < jobDeadline) await new Promise((r) => setTimeout(r, 10));
  assert.ok(killed >= 1, 'hung ffmpeg was killed on timeout');
  assert.equal(vp.jobs.size, 1);

  // Advance clock past failedJobTtlMs -> pruneFailedJobs drops stale failed entry
  now += 2000;
  vp.pruneFailedJobs();
  assert.equal(vp.jobs.size, 0);

  // stop() kills active child and clears queue
  killed = 0;
  vp.request(videoFile);
  assert.ok(vp.activeChild);
  vp.stop();
  assert.equal(killed, 1);
  assert.equal(vp.activeChild, null);
  assert.equal(vp.queue.length, 0);

  // killChildTree safely falls back to child.kill() for non-ChildProcess mocks (never runs taskkill on fake pid)
  let mockKilled = false;
  killChildTree({ pid: 999999, exitCode: null, kill() { mockKilled = true; } });
  assert.equal(mockKilled, true);

  // canShutdownSafely checks active Claude, Hermes, Pi, DSH runs
  const base = () => ({
    inFlightCommands: new Set(),
    threadState: new Map(),
    desktopStatuses: new Map(),
    antigravityAcpRunning: new Set(),
    _antigravityAcpStarts: new Set(),
    hasActiveTurns: Connector.prototype.hasActiveTurns,
    hasActiveAgentRuns: Connector.prototype.hasActiveAgentRuns,
    canShutdownSafely: Connector.prototype.canShutdownSafely,
  });
  assert.equal(base().canShutdownSafely(), true);
  assert.equal({ ...base(), claude: { sessions: new Map([['c1', { status: 'running' }]]) } }.canShutdownSafely(), false);
  assert.equal({ ...base(), hermesRunning: new Map([['h1', {}]]) }.canShutdownSafely(), false);
  assert.equal({ ...base(), _piWatched: new Map([['p1', {}]]) }.canShutdownSafely(), false);
  assert.equal({ ...base(), _dshWatched: new Map([['d1', {}]]) }.canShutdownSafely(), false);
});

// [C-20] ACP stale-child guards, HermesAcp.attach dedupe, Hermes flushTimer cleanup & map caps
test('[C-20] ACP ignores replaced child streams, HermesAcp.attach dedupes in-flight calls, and Hermes cleans timers & caps maps', async (t) => {
  // AntigravityAcp ignores stale child stdout/stderr lines
  const agChildren = [];
  const ag = new AntigravityAcp({
    spawnFn: () => {
      const child = new EventEmitter();
      child.stdin = { on() {}, write() {} };
      child.stdout = new (require('node:stream').PassThrough)();
      child.stderr = new (require('node:stream').PassThrough)();
      child.kill = () => {};
      agChildren.push(child);
      return child;
    },
  });
  let receivedLines = 0;
  ag._onLine = () => { receivedLines += 1; };
  ag._request = async () => ({ agentInfo: { version: '2.0.0' } });
  await ag._startAttempt({ path: 'agy' }, 1000, 1000);
  const firstChild = agChildren[0];
  ag.child = {}; // simulate replaced child
  firstChild.stdout.write('{"jsonrpc":"2.0"}\n');
  firstChild.stderr.write('stale stderr line\n');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(receivedLines, 0);
  assert.equal(ag.stderrTail, '');

  // HermesAcp.attach dedupes concurrent calls & ignores replaced child
  let resumeCalls = 0;
  let resolveResume;
  let notifyResumeStarted;
  const resumeStarted = new Promise((r) => { notifyResumeStarted = r; });
  const hChild = new EventEmitter();
  hChild.stdin = { on() {}, write(line) {
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      setImmediate(() => hChild.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentInfo: { name: 'hermes' } } }) + '\n'));
    } else if (msg.method === 'session/resume') {
      resumeCalls += 1;
      resolveResume = () => hChild.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\n');
      notifyResumeStarted();
    }
  } };
  hChild.stdout = new (require('node:stream').PassThrough)();
  hChild.stderr = new (require('node:stream').PassThrough)();
  hChild.kill = () => {};

  const hAcp = new HermesAcp({ spawnAcp: () => hChild });
  t.after(() => hAcp.stop());
  const a1 = hAcp.attach('s1', '/tmp');
  const a2 = hAcp.attach('s1', '/tmp');
  await resumeStarted;
  assert.equal(resumeCalls, 1, 'concurrent attach calls share one session/resume RPC');
  resolveResume();
  await Promise.all([a1, a2]);

  // Stale child lines are ignored after stop()
  let hLines = 0;
  hAcp._onLine = () => { hLines += 1; };
  hAcp.stop();
  hChild.stdout.write('{"jsonrpc":"2.0"}\n');
  hChild.stderr.write('ignored');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(hLines, 0);

  // Hermes onHermesAcpExit clears flushTimer & pendingCalls is capped at 200
  let timerFired = false;
  const flushTimer = setTimeout(() => { timerFired = true; }, 50);
  const hOwner = {
    hermesThreads: new Map(),
    hermesRunning: new Map([['s1', { flushTimer }]]),
    hermesPermissions: new Map(),
    stopping: true,
    nudgeHermes() {},
    log() {},
    hermesMirrorFiles: async () => [],
  };
  hermesSync.methods.onHermesAcpExit.call(hOwner, new Error('exit'));
  assert.equal(hOwner.hermesRunning.size, 0);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(timerFired, false);

  const meta = { pendingCalls: {}, createdAt: 1000 };
  for (let i = 0; i < 210; i++) {
    await hermesSync.methods.hermesItemsForMessage.call(hOwner, 'h1', meta, {
      id: i + 1, role: 'assistant', content: '',
      tool_calls: [{ id: `c-${i}`, function: { name: 'terminal', arguments: '{"command":"echo 1"}' } }],
    });
  }
  assert.ok(Object.keys(meta.pendingCalls).length <= 200);
});

// [C-21] Antigravity WAL size>0 gate, queue filter by id, and pbtxt title newline escaping
test('[C-21] Antigravity gates 0-byte WAL, removes failed queue item by id, and strips newlines in pbtxt title', async (t) => {
  const dir = mkTmp(t);
  const convDir = path.join(dir, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });
  const id = '11111111-2222-3333-4444-555555555555';
  const dbFile = path.join(convDir, `${id}.db`);
  fs.writeFileSync(dbFile, 'x');
  const dbStat = fs.statSync(dbFile);
  // Create a 0-byte WAL with a newer mtime
  const walFile = `${dbFile}-wal`;
  fs.writeFileSync(walFile, '');
  const future = new Date(Date.now() + 60_000);
  fs.utimesSync(walFile, future, future);

  const agOwner = {
    antigravityHomeDir: dir,
    antigravityAcpOnlyThread: () => false,
    antigravityAcpRunning: new Set(),
    antigravityConversationAdvanced: () => false,
    antigravityAcpFinishedWithoutNewTurn: () => false,
    antigravityDesktopSummaryBusy: () => false,
    antigravityConversationHomeDir: () => dir,
  };
  const live = antigravitySync.methods.inspectAntigravityDesktopLiveState.call(agOwner, id, {
    homeDir: dir, mtimeMs: dbStat.mtimeMs, size: dbStat.size, lastIdx: 0, running: false,
  });
  assert.equal(live.desktopModified, false, '0-byte WAL with newer mtime must not trigger desktopModified');

  // writeAntigravityAcpAnnotationTitle strips newlines
  antigravitySync.methods.writeAntigravityAcpAnnotationTitle.call(agOwner, id, 'Line1\r\nmalicious: "yes"');
  const pbtxt = fs.readFileSync(path.join(dir, 'annotations', `${id}.pbtxt`), 'utf8');
  assert.equal(pbtxt.trim().split(/\r?\n/).length, 1);
  assert.match(pbtxt, /^title:"Line1 malicious: \\"yes\\""$/m);

  // drainAntigravityQueues removes failed entry by entry.id even if another item was prepended
  const meta = { running: false, waiting: null, queue: [{ id: 'e1', text: 'first', createdAt: Date.now() }] };
  const drainOwner = {
    antigravityThreads: new Map([[id, meta]]),
    antigravityAcpRunning: new Set(),
    _antigravityDraining: false,
    antigravityQueueItem: (tid, entry) => ({ id: entry.id, threadId: tid }),
    serializeAntigravityDelivery: async (fn) => fn(),
    async deliverAntigravity() {
      // Simulate another item getting unshifted onto queue before error throws
      meta.queue.unshift({ id: 'e0', text: 'prepended', createdAt: Date.now() });
      throw new Error('permanent failure');
    },
    releaseFollowupAttachments() {},
    saveAntigravityThreads() {},
    emit() {},
  };
  await antigravitySync.methods.drainAntigravityQueues.call(drainOwner);
  assert.deepEqual(meta.queue.map((q) => q.id), ['e0'], 'removed e1 by id without dropping prepended e0');
});

// [C-22] PhoneShell authorizes before byRequest replay and verifies deviceId match
test('[C-22] PhoneShell enforces enabled/allowed before byRequest replay and rejects cross-device requestId reuse', (t) => {
  const dir = mkTmp(t);
  let enabled = true;
  let allowedDevices = [{ id: 'phone-a', name: 'A' }, { id: 'phone-b', name: 'B' }];
  const shell = new PhoneShell({
    home: dir,
    now: () => 100_000,
    spawnImpl: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => child.emit('close', 0));
      return child;
    },
  });
  t.after(() => shell.stopAll());
  shell.settings = () => ({ enabled, timeoutSec: 30, devices: allowedDevices });

  const first = shell.run({ requestId: 'req-1', issuedAt: 100_000, command: 'echo hi' }, 'phone-a');
  assert.equal(first.requestId, 'req-1');

  // Same device while allowed & enabled gets cached run
  assert.equal(shell.run({ requestId: 'req-1', issuedAt: 100_000, command: 'echo hi' }, 'phone-a').id, first.id);

  // Different authorized device cannot read phone-a's cached run
  assert.throws(
    () => shell.run({ requestId: 'req-1', issuedAt: 100_000, command: 'echo hi' }, 'phone-b'),
    (e) => e.code === 'shell_not_allowed',
  );

  // Revoking phone-a blocks even its own cached requestId
  allowedDevices = [{ id: 'phone-b', name: 'B' }];
  assert.throws(
    () => shell.run({ requestId: 'req-1', issuedAt: 100_000, command: 'echo hi' }, 'phone-a'),
    (e) => e.code === 'shell_not_allowed',
  );

  // Disabling phone shell blocks cached requestId
  allowedDevices = [{ id: 'phone-a', name: 'A' }];
  enabled = false;
  assert.throws(
    () => shell.run({ requestId: 'req-1', issuedAt: 100_000, command: 'echo hi' }, 'phone-a'),
    (e) => e.code === 'shell_disabled',
  );
  shell.stopAll();
});

// [C-23] DSH staging commits only after uploadDshItems succeeds & snappyDecompress caps >16MiB
test('[C-23] DSH stages pendingCalls/Questions/Approvals until upload succeeds and snappyDecompress rejects >16MiB lengths', async () => {
  // Snappy varint encoding 32 MiB (0x02000000 -> 0x80 0x80 0x80 0x10)
  const hugeLenBuf = Buffer.from([0x80, 0x80, 0x80, 0x10, 0x00]);
  assert.equal(snappyDecompress(hugeLenBuf), null);

  // Valid small snappy payload still decompresses cleanly: len=5, literal tag=(4<<2)=16, "hello"
  const okBuf = Buffer.from([5, 16, ...Buffer.from('hello')]);
  assert.equal(snappyDecompress(okBuf).toString('utf8'), 'hello');

  // DSH staging rollback on failed upload, then commit on retry
  let failUpload = true;
  const meta = {
    sessionId: 's1', syncedSeq: 0, lastEventSeq: 0, itemsSchema: 6,
    pendingCalls: { c1: { id: 'dsh-s1-1', order: 23, at: 1000, value: { type: 'mcpToolCall', text: 'run', status: 'inProgress', createdAt: 1000 } } },
    pendingQuestions: { c1: [{ question: 'q?' }] },
    pendingApprovals: {},
  };
  const owner = {
    config: { accountKey: TEST_KEY },
    dshThreads: new Map([['dsh-s1', meta]]),
    dsh: {
      sessionPage: async () => ({
        records: [
          { event: { seq: 2, time: 2000, type: 'tool/result', data: { callId: 'c1', result: 'done' } } },
          { event: { seq: 3, time: 3000, type: 'turn/end', data: { reason: 'completed' } } },
        ],
      }),
    },
    dshIndexValue: dshSync.methods.dshIndexValue,
    dshThreadStatus: dshSync.methods.dshThreadStatus,
    dshItemsForEvent: dshSync.methods.dshItemsForEvent,
    uploadDshIndex: async () => {},
    uploadDshItems: async () => { if (failUpload) throw new Error('relay 502'); },
    saveDshThreads() {},
    emit() {},
  };
  const summary = { sessionId: 's1', projections: { asOfSeq: 3 }, updatedAt: 3000, running: false };
  await assert.rejects(() => dshSync.methods.syncDshSession.call(owner, summary, false), /relay 502/);
  // pendingCalls & pendingQuestions MUST still be intact for retry!
  assert.ok(meta.pendingCalls.c1);
  assert.ok(meta.pendingQuestions.c1);

  failUpload = false;
  await dshSync.methods.syncDshSession.call(owner, summary, false);
  assert.deepEqual(meta.pendingCalls, {});
  assert.deepEqual(meta.pendingQuestions, {});
  assert.equal(meta.syncedSeq, 3);
});

// [Live L-1] DirectHub sends slim beat on steady ticks and full presence on change/interval
test('[L-1] DirectHub.sendPresence sends slim beat when steady and full payload on change or PRESENCE_FULL_MS', (t) => {
  const dir = mkTmp(t);
  const sent = [];
  let active = [];
  const fakeConnector = {
    config: { configFile: path.join(dir, 'config.json'), deviceId: 'pc-1', deviceName: 'PC' },
    presencePayload: (sentAt) => ({
      deviceName: 'PC', connectorId: 'pc-1', sentAt, pcLoad: { cpu: 12 },
      agents: { codex: true }, activeThreads: active,
    }),
    log() {},
  };
  const hub = new DirectHub(fakeConnector, { tunnel: { available: false, running: false, stop() {} } });
  hub.session = {
    id: 's1', authenticated: true, deviceId: 'phone-1', key: TEST_KEY, sequence: 0,
    channel: { readyState: 'open' },
    framed: { send: (raw) => { sent.push(JSON.parse(raw)); return true; } },
  };
  const readSent = (i) => decryptJson(TEST_KEY, sent[i]);

  // First beat -> full
  assert.equal(hub.sendPresence({ sentAt: 10_000 }), true);
  assert.ok(readSent(0).agents);

  // Steady 1s later -> slim (no agents)
  assert.equal(hub.sendPresence({ sentAt: 11_000 }), false);
  assert.equal(readSent(1).agents, undefined);
  assert.deepEqual(Object.keys(readSent(1)).sort(), ['connectorId', 'deviceName', 'pcLoad', 'sentAt']);

  // Signature change (activeThreads changes) -> full immediately
  active = [{ threadId: 't1', status: 'running', updatedAt: 12_000 }];
  assert.equal(hub.sendPresence({ sentAt: 12_000 }), true);
  assert.ok(readSent(2).agents);

  // Same activeThreads with newer updatedAt only -> still slim!
  active = [{ threadId: 't1', status: 'running', updatedAt: 13_000 }];
  assert.equal(hub.sendPresence({ sentAt: 13_000 }), false);
  assert.equal(readSent(3).agents, undefined);

  // After PRESENCE_FULL_MS (60s) -> full again
  assert.equal(hub.sendPresence({ sentAt: 73_000 }), true);
  assert.ok(readSent(4).agents);
});

// [Live L-2] Deduplicate codex.usage, antigravity.usage, and dsh.usage when values are unchanged
test('[L-2] codex.usage, antigravity.usage, and dsh.usage deduplicate unchanged payloads across timestamp refreshes', async () => {
  // 1. codex.usage: advancing snapshotAt every 30s with identical quota must NOT re-emit
  let snapAt = 1_000_000;
  let remaining = 75;
  const emittedCodex = [];
  const codexOwner = {
    codex: { request() {} },
    isConnected: () => true,
    readCodexUsage: async () => usagePayload({
      loggedIn: true, fingerprint: 'fp-1', plan: 'pro',
      usage: { sevenDay: { remaining, resetsAt: 3_600_000, observedAt: snapAt, windowDurationMins: 10080 } },
    }, snapAt),
    emit: (kind, tid, val) => { emittedCodex.push({ kind, tid, val }); return true; },
  };
  assert.equal(await Connector.prototype.pushCodexUsage.call(codexOwner), true);
  // 30s later: snapshotAt changes, values identical -> suppressed!
  snapAt += 30_000;
  assert.equal(await Connector.prototype.pushCodexUsage.call(codexOwner), false);
  // Value changes -> emits immediately!
  remaining = 70;
  snapAt += 30_000;
  assert.equal(await Connector.prototype.pushCodexUsage.call(codexOwner), true);
  // Unchanged again -> suppressed!
  snapAt += 30_000;
  assert.equal(await Connector.prototype.pushCodexUsage.call(codexOwner), false);
  // Explicit force (reconnect / user request) -> emits!
  assert.equal(await Connector.prototype.pushCodexUsage.call(codexOwner, true), true);
  // Heartbeat >= USAGE_HEARTBEAT_MS -> emits!
  codexOwner.codexUsageEmitAt = Date.now() - USAGE_HEARTBEAT_MS - 1;
  assert.equal(await Connector.prototype.pushCodexUsage.call(codexOwner), true);
  assert.equal(emittedCodex.length, 4);

  // Verify codexUsageSignature ignores snapshotAt and rounds resetsAt jitter
  const s1 = codexUsageSignature({ snapshotAt: 1000, accountFingerprint: 'a', rateLimits: { primary: { usedPercent: 10, resetsAt: 3600 } } });
  const s2 = codexUsageSignature({ snapshotAt: 9999, accountFingerprint: 'a', rateLimits: { primary: { usedPercent: 10, resetsAt: 3605 } } });
  assert.equal(s1, s2);

  // 2. antigravity.usage: quiet poll deduplicates unchanged values, manual force still emits
  const emittedAg = [];
  const agOwner = {
    antigravityUsageSignature: antigravitySync.methods.antigravityUsageSignature,
    emitAntigravityUsage: antigravitySync.methods.emitAntigravityUsage,
    emit: (kind, _tid, val) => emittedAg.push({ kind, val }),
  };
  const agState1 = { plan: 'Pro', groups: [{ id: 'g1', remainingPercent: 80, resetsAt: 1_800_000 }], observedAt: 1000 };
  const agState2 = { plan: 'Pro', groups: [{ id: 'g1', remainingPercent: 80, resetsAt: 1_805_000 }], observedAt: 121_000 };
  assert.equal(agOwner.emitAntigravityUsage(agState1, { force: false, now: 1000 }), true);
  assert.equal(agOwner.emitAntigravityUsage(agState2, { force: false, now: 121_000 }), false);
  assert.equal(agOwner.emitAntigravityUsage(agState2, { force: true, now: 122_000 }), true);
  assert.equal(emittedAg.length, 2);

  // 3. dsh.usage: unchanged account poll suppresses redundant emit, balance change emits immediately
  const emittedDsh = [];
  const dshOwner = {
    stopping: false,
    isConnected: () => true,
    dshUsage: { day: '2026-12-18', input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15, updatedAt: 1000 },
    dshAccount: { status: 'credential-stored', balance: [{ currency: 'CNY', balance: '50.00' }], at: 1000 },
    dshUsageState: dshSync.methods.dshUsageState,
    dshUsageSignature: dshSync.methods.dshUsageSignature,
    emitDshUsage: dshSync.methods.emitDshUsage,
    emit: (kind, _tid, val) => emittedDsh.push({ kind, val }),
  };
  dshOwner.emitDshUsage(false, { allowImmediateChange: true });
  assert.equal(emittedDsh.length, 1);
  // 5 minutes later, only dshAccount.at changed -> suppressed!
  dshOwner.dshAccount = { ...dshOwner.dshAccount, at: Date.now() + 300_000 };
  dshOwner._dshUsageEmitAt = Date.now() - 300_000;
  dshOwner.emitDshUsage(false, { allowImmediateChange: true });
  assert.equal(emittedDsh.length, 1);
  // Real balance change -> emits immediately!
  dshOwner.dshAccount = { ...dshOwner.dshAccount, balance: [{ currency: 'CNY', balance: '49.50' }], at: Date.now() };
  dshOwner.emitDshUsage(false, { allowImmediateChange: true });
  assert.equal(emittedDsh.length, 2);
});
