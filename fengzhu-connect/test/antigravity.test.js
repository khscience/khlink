const test = require('node:test');
const assert = require('node:assert/strict');
const ag = require('../src/backends/antigravity');
const sync = require('../src/backends/antigravity-sync');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('Antigravity rename and pin acknowledge desktop metadata and reject missing controls', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-ag-manage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const threadId = '00000000-0000-4000-8000-000000000001';
  const annotations = path.join(dir, 'annotations');
  fs.mkdirSync(annotations);
  const file = path.join(annotations, threadId + '.pbtxt');
  const storage = path.join(dir, 'app_storage.json');
  const calls = [];
  const ctx = { antigravityThreads: new Map([[threadId, {}]]), antigravityHomeDir: dir, antigravityStorageFile: storage,
    async pollAntigravity() {}, async runAntigravitySend(id, mode, title) {
      assert.equal(id, threadId);
      calls.push(mode);
      if (mode === 'rename') fs.writeFileSync(file, 'title:' + JSON.stringify(title));
      if (mode === 'pin') {
        fs.appendFileSync(file, ' pinned:true');
        fs.writeFileSync(storage, JSON.stringify({ pinned_conversations_order: JSON.stringify([threadId]) }));
      }
      if (mode === 'unpin') fs.writeFileSync(file, 'title:"周一安排"');
      return { ok: true };
    } };
  const command = (action, args) => sync.methods.antigravityCommand.call(ctx, { action, args: { threadId, ...args } });
  assert.equal((await command('thread.rename', { name: ' 周一安排 ' })).title, '周一安排');
  assert.deepEqual(await command('thread.pin', { pinned: true }), { threadId, backend: 'antigravity', pinned: true, pinOrder: 0 });
  assert.equal((await command('thread.pin', { pinned: false })).pinned, false);
  await assert.rejects(command('thread.rename', { name: '  ' }), /标题/);
  await assert.rejects(command('thread.pin', { pinned: 'false' }), /状态/);
  assert.deepEqual(calls, ['rename', 'pin', 'unpin']);
  ctx.runAntigravitySend = async () => ({ ok: false, reason: 'row_control_unavailable' });
  await assert.rejects(command('thread.pin', { pinned: true }), /管理按钮/);
  ctx.runAntigravitySend = async (_id, _mode, title) => {
    fs.writeFileSync(file, 'title:' + JSON.stringify(title));
    return { ok: false, reason: 'title_edit_unavailable' };
  };
  assert.equal((await command('thread.rename', { name: '午餐安排' })).title, '午餐安排');
});

test('Antigravity refreshes a stale rename menu before another window command can run', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-ag-menu-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const calls = [];
  const ctx = {
    antigravityHomeDir: home,
    execFileFn(_file, args, _options, done) {
      const mode = args[args.indexOf('-Mode') + 1];
      assert.ok(args.includes('-MTA'));
      calls.push(mode);
      done(null, JSON.stringify(calls.length === 1 ? { ok: false, reason: 'row_control_unavailable' } : { ok: true }));
    },
  };
  const command = (mode, title) => sync.methods.runAntigravitySend.call(ctx, '00000000-0000-4000-8000-000000000001', mode, title);
  const results = await Promise.all([command('rename', '午餐安排'), command('pin', '')]);
  assert.deepEqual(calls, ['rename', 'rename', 'pin']);
  assert.ok(results.every(result => result.ok));
});

// Build protobuf bytes by hand (varint keys / length-delimited fields).
function varint(n) { const out = []; do { let b = n & 0x7f; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); }
function field(num, value) {
  if (typeof value === 'number') return Buffer.concat([varint(num * 8), varint(value)]);
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
  return Buffer.concat([varint(num * 8 + 2), varint(bytes.length), bytes]);
}
const msg = (...parts) => Buffer.concat(parts);
const header = (seconds, extra = Buffer.alloc(0)) => field(5, msg(field(1, msg(field(1, seconds), field(2, 0))), extra));

test('Antigravity steps become user, thinking, reply and tool items', () => {
  const user = ag.stepItems({ idx: 0, step_type: 14, status: 3, step_payload: msg(field(1, 14), header(1790000000), field(19, msg(field(2, '看一下')))) });
  assert.deepEqual(user.map((i) => [i.id, i.value.type, i.value.text, i.at]), [['ag-0', 'userMessage', '看一下', 1790000000000]]);
  const reply = ag.stepItems({ idx: 1, step_type: 15, status: 3, step_payload: msg(header(1790000001), field(20, msg(field(1, '好了'), field(3, 'thinking')))) });
  assert.deepEqual(reply.map((i) => [i.id, i.value.type]), [['ag-1-think', 'reasoning'], ['ag-1', 'agentMessage']]);
  const call = msg(field(1, 'call_1'), field(2, 'run_command'), field(3, JSON.stringify({ CommandLine: 'git status', toolSummary: 'Check git' })));
  const tool = ag.stepItems({ idx: 2, step_type: 132, status: 6, step_payload: header(1790000002, field(4, call)) });
  assert.equal(tool[0].value.type, 'commandExecution');
  assert.equal(tool[0].value.text, 'git status\n\nCheck git');
  assert.equal(tool[0].value.status, 'interrupted');
  const trimmed = ag.stepItems({ idx: 3, step_type: 14, status: 5, step_payload: header(1790000003) });
  assert.deepEqual(trimmed, []);
});

test('Antigravity workspace URIs', () => {
  assert.equal(ag.workspaceFromUri('file:///i%3A/qmt5/code'), 'I:\\qmt5\\code');
  assert.equal(ag.workspaceFromUri('outside-of-project'), '');
  // A Mac project folder keeps its own form.
  assert.equal(ag.workspaceFromUri('file:///Users/cz/khlink-ag-project'), '/Users/cz/khlink-ag-project');
  assert.equal(ag.workspaceFromUri('file:///Users/cz/my%20project'), '/Users/cz/my project');
});

test('Antigravity error steps, refused and open tool calls', () => {
  const failure = (headline, detail) => field(24, msg(field(3, msg(...[headline && field(1, headline), field(2, detail)].filter(Boolean)))));
  const error = ag.stepItems({ idx: 4, step_type: 17, status: 3, step_payload: msg(header(1790000004), failure('Agent execution terminated due to error.', 'INVALID_ARGUMENT (code 400)\nTrace...')) });
  assert.deepEqual(error.map((i) => [i.value.type, i.value.text]), [['error', 'Agent execution terminated due to error.\nINVALID_ARGUMENT (code 400)']]);
  const retry = ag.stepItems({ idx: 5, step_type: 17, status: 3, step_payload: msg(header(1790000005), failure('', 'API error (attempt 1): request failed (code 502)')) });
  assert.deepEqual(retry, []);
  const call = msg(field(1, 'call_2'), field(2, 'grep_search'), field(3, JSON.stringify({ Query: 'x' })));
  const refused = ag.stepItems({ idx: 6, step_type: 132, status: 4, step_payload: msg(header(1790000006, field(4, call)), field(31, msg(field(2, 'invalid arguments')))) });
  assert.equal(refused[0].value.status, 'failed');
  assert.match(refused[0].value.text, /invalid arguments/);
  assert.equal(ag.stepState(2), 'inProgress');
  assert.equal(ag.stepState(8), 'inProgress');
  assert.equal(ag.stepState(6), 'interrupted');
  assert.equal(ag.stepState(12), 'interrupted');
  assert.equal(ag.stepState(3), 'completed');
});

test('Antigravity running state follows the last step', () => {
  const { install } = require('../src/backends/antigravity-sync');
  const self = {}; install({ prototype: self });
  const now = Date.now();
  const at = (ago) => ({ mtimeMs: now - ago, size: 1 });
  // A reply that is not the last one: the next step can take a while to appear.
  assert.equal(self.antigravityRunning({ lastType: ag.STEP_MODEL, lastStatus: 3 }, at(12_000)), true);
  assert.equal(self.antigravityRunning({ lastType: ag.STEP_MODEL, lastStatus: 3 }, at(30_000)), false);
  assert.equal(self.antigravityRunning({ lastType: ag.STEP_TOOL, lastStatus: 3 }, at(60_000)), true);
  assert.equal(self.antigravityRunning({ lastType: ag.STEP_TOOL, lastStatus: 3 }, at(100_000)), false);
  assert.equal(self.antigravityRunning({ lastType: ag.STEP_TOOL, lastStatus: 2 }, at(10 * 60_000)), true);
  assert.equal(self.antigravityRunning({ lastType: ag.STEP_TOOL, lastStatus: 2 }, at(40 * 60_000)), false);
  assert.equal(self.antigravityRunning({ lastType: ag.STEP_MODEL, lastStatus: 3, sentAt: now - 5_000 }, at(60_000)), true);
  assert.equal(self.antigravityThreadStatus({ running: false, lastType: ag.STEP_ERROR }), 'failed');
});

test('Antigravity ask_question: waiting card, then question and answer in history', () => {
  const args = JSON.stringify({ questions: [{ question: '选哪个？', options: ['(Recommended) 甲', '乙'], is_multi_select: false }] });
  const call = msg(field(1, 'call_9'), field(2, 'ask_question'), field(3, args));
  const waiting = ag.waitingFor({ idx: 7, status: 9, step_payload: header(1790000007, field(4, call)) });
  assert.equal(waiting.kind, 'question');
  assert.equal(waiting.requestId, 'call_9');
  assert.deepEqual(waiting.questions[0].options.map((o) => o.label), ['(Recommended) 甲', '乙']);
  assert.equal(ag.waitingFor({ idx: 7, status: 3, step_payload: header(1790000007, field(4, call)) }), null);
  const answered = ag.stepItems({ idx: 7, step_type: 132, status: 3, step_payload: msg(header(1790000007, field(4, call)), field(140, msg(field(2, msg(field(1, 'A1: (Recommended) 甲')))))) });
  assert.equal(answered[0].value.text, '提问\n选哪个？\n回答：(Recommended) 甲');
  const { install } = require('../src/backends/antigravity-sync');
  const self = {}; install({ prototype: self });
  assert.equal(self.antigravityThreadStatus({ waiting, running: false }), 'desktop_waiting');
});

test('Antigravity send waits while the computer is in use', async () => {
  const { install } = require('../src/backends/antigravity-sync');
  const self = {}; install({ prototype: self });
  const id = '11111111-1111-1111-1111-111111111111';
  const calls = []; let active = true;
  Object.assign(self, {
    antigravityThreads: new Map([[id, { lastIdx: 1 }]]), events: [],
    saveAntigravityThreads() {}, announceAntigravityStatus() {}, pollAntigravity: async () => {}, log() {},
    readAntigravitySendState(_id, text) { return { lastIdx: 1, receipt: text ? { idx: 2, at: Date.now() } : null }; },
    emit(type) { this.events.push(type); },
    execFileFn(_cmd, args, _opts, done) {
      const mode = args[args.indexOf('-Mode') + 1]; calls.push(args.includes('-IdleSeconds') ? `${mode}+idle` : mode);
      if (mode === 'list') return done(null, JSON.stringify({ ok: true, ids: [id] }));
      done(null, JSON.stringify(active && args.includes('-IdleSeconds') ? { ok: false, reason: 'user_active' } : { ok: true, reason: 'sent' }));
    },
  });
  const queued = await self.antigravityCommand({ action: 'turn.start', args: { threadId: id, text: 'hi' } });
  assert.equal(queued.queued, true);
  assert.deepEqual(calls, ['send+idle']);
  await self.drainAntigravityQueues();            // still in use: kept, retried later
  assert.equal(self.antigravityThreads.get(id).queue.length, 1);
  active = false; self.antigravityThreads.get(id).queue[0].retryAt = 0;
  await self.drainAntigravityQueues();
  assert.equal(self.antigravityThreads.get(id).queue.length, 0);
  assert.ok(self.events.includes('followup.started'));
  await assert.rejects(self.antigravityCommand({ action: 'turn.start', args: { threadId: id.replace(/1/g, '2'), text: 'x' } }), /没有找到/);
});

test('terminal and stopped Antigravity turns are not kept running by fresh file writes, while mid-run tool/retry errors keep running', () => {
  const { methods } = require('../src/backends/antigravity-sync');
  const self = { ...methods };
  const now = Date.now(); const fresh = { mtimeMs: now };
  for (const lastStatus of [6, 10, 12]) {
    const meta = { lastType: ag.STEP_TOOL, lastStatus, lastAt: now - 1000 };
    assert.equal(self.antigravityRunning(meta, fresh), false);
    assert.equal(self.antigravityThreadStatus(meta), 'interrupted');
  }
  // A failed tool step (4 invalid, 7 error) is handled by the agent in the next step:
  // stay running while fresh instead of falsely flipping to failed mid-turn.
  for (const lastStatus of [4, 7]) {
    const midRun = { lastType: ag.STEP_TOOL, lastStatus, lastAt: now - 1000 };
    assert.equal(self.antigravityRunning(midRun, fresh), true);
    assert.equal(self.antigravityThreadStatus({ ...midRun, running: true }), 'desktop_running');
    const stale = { lastType: ag.STEP_TOOL, lastStatus, lastAt: now - 100_000 };
    assert.equal(self.antigravityRunning(stale, { mtimeMs: now - 100_000 }), false);
  }
  // Retryable STEP_ERROR stays running while fresh; terminal STEP_ERROR or failed STEP_MODEL stops immediately.
  assert.equal(self.antigravityRunning({ lastType: ag.STEP_ERROR, lastStatus: 7, lastErrorRetryable: true, lastAt: now - 1000 }, fresh), true);
  assert.equal(self.antigravityRunning({ lastType: ag.STEP_ERROR, lastStatus: 7, lastErrorRetryable: false, lastAt: now - 1000 }, fresh), false);
  assert.equal(self.antigravityRunning({ lastType: ag.STEP_MODEL, lastStatus: 7, lastAt: now - 1000 }, fresh), false);
  const stopped = { lastType: ag.STEP_TOOL, lastStatus: 2, lastAt: now - 2000, stoppedAt: now - 1000 };
  assert.equal(self.antigravityRunning(stopped, fresh), false);
  assert.equal(self.antigravityThreadStatus(stopped), 'interrupted');
  assert.equal(self.antigravityRunning({ lastType: ag.STEP_MODEL, lastStatus: 3, lastAt: now - 60_000 }, fresh), false);
  assert.equal(self.antigravityRunning({ ...stopped, lastAt: now }, fresh), true, 'a new desktop turn supersedes the earlier stop');
});

function deliveryFixture(t) {
  const { methods } = require('../src/backends/antigravity-sync');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-receipt-'));
  const id = '44444444-4444-4444-4444-444444444444';
  fs.mkdirSync(path.join(home, 'conversations'));
  const file = path.join(home, 'conversations', `${id}.db`);
  const { DatabaseSync } = ag.loadSqlite(); const db = new DatabaseSync(file);
  db.exec('create table steps(idx integer primary key, step_type integer, status integer, step_payload blob); create table trajectory_metadata_blob(data blob); create table gen_metadata(idx integer, data blob)');
  const addUser = (idx, text) => db.prepare('insert into steps values(?, 14, 3, ?)').run(idx, msg(header(Math.floor(Date.now() / 1000)), field(19, msg(field(2, text)))));
  addUser(1, 'earlier message');
  const createSelf = () => ({
    ...methods, antigravityHomeDir: home, antigravityFile: path.join(home, 'outbox.json'),
    antigravityThreads: new Map([[id, { lastIdx: 1 }]]), antigravitySendConfirmMs: 0,
    frames: [], emit(kind, threadId, payload) { this.frames.push({ kind, threadId, payload }); }, log(error) { throw error; },
    announceAntigravityStatus() {}, pollAntigravity: async () => {},
    uploadAntigravityIndex: async () => {}, uploadAntigravityItems: async () => {},
  });
  const self = createSelf();
  t.after(() => { db.close(); fs.rmSync(home, { recursive: true, force: true }); });
  return { self, createSelf, id, file, home, addUser };
}

test('native generating replies stay open and upgrade rebuilds the old interrupted history once', async (t) => {
  const { self, id, file, home } = deliveryFixture(t);
  const { DatabaseSync } = ag.loadSqlite(); const db = new DatabaseSync(file);
  db.prepare('insert into steps values(?, 15, 8, ?)').run(2, msg(header(Math.floor(Date.now() / 1000)), field(20, field(1, 'partial reply'))));
  const meta = self.antigravityThreads.get(id);
  Object.assign(meta, { itemsVersion: 1, lastIdx: 2, lastStatus: 8, lastType: ag.STEP_MODEL });
  const uploaded = [];
  self.uploadAntigravityItems = async (_id, items) => uploaded.push(...items);
  await self.syncAntigravityConversation(path.join(home, 'conversations'), `${id}.db`, id);
  assert.equal(meta.openIdx, 2, 'generating is reread until it finishes');
  assert.equal(meta.running, true);
  assert.equal(self.antigravityThreadStatus(meta), 'desktop_running');
  assert.ok(uploaded.some((item) => item.id === 'ag-2' && item.value.status !== 'interrupted'));
  assert.ok(self.frames.some((frame) => frame.kind === 'history.updated' && frame.payload.fullHistory));
  uploaded.length = 0; self.frames.length = 0;
  await self.syncAntigravityConversation(path.join(home, 'conversations'), `${id}.db`, id);
  assert.equal(uploaded.length, 0, 'unchanged history is not rebuilt repeatedly');
  const quiet = { ...meta, lastAt: Date.now() - 60_000, sentAt: 0 };
  assert.equal(self.antigravityRunning(quiet, { mtimeMs: Date.now() }), true, 'a long stream is still running');
  db.prepare('update steps set status=3 where idx=2').run(); db.close();
  const finished = ag.readConversation(file, 2, meta.openIdx);
  assert.equal(finished.openIdx, null);
  assert.equal(finished.lastStatus, 3);
  assert.equal(self.antigravityRunning({ ...quiet, lastStatus: 3 }, { mtimeMs: Date.now() }), false);
});

test('send receipts require a new matching user step in the intended conversation', (t) => {
  const { file, addUser } = deliveryFixture(t);
  assert.equal(ag.readSendState(file, 'earlier message', 1).receipt, null);
  addUser(2, 'different message');
  assert.equal(ag.readSendState(file, 'earlier message', 1).receipt, null);
  addUser(3, 'line one\nline two');
  assert.equal(ag.readSendState(file, 'line one  line two', 1).receipt.idx, 3);
  assert.equal(ag.readSendState(file).lastIdx, 3);
});

test('verified idle window ends the running badge and cannot outlive a newer send', () => {
  const { methods } = require('../src/backends/antigravity-sync'); const now = Date.now();
  const meta = { lastType: ag.STEP_MODEL, lastStatus: 3, lastAt: now - 1000, windowState: { at: now, active: false, foreground: true } };
  assert.equal(methods.antigravityRunning.call(methods, meta, { mtimeMs: now }), false);
  assert.equal(methods.antigravityRunning.call(methods, { ...meta, sentAt: now + 1 }, { mtimeMs: now }), true);
  assert.equal(methods.antigravityRunning.call(methods, { ...meta, windowState: { at: now - 20_000, active: false } }, { mtimeMs: now }), true);
  assert.equal(methods.antigravityRunning.call(methods, { ...meta, lastAt: now - 30_000, windowState: { at: now, active: true, foreground: false } }, { mtimeMs: now }), false, 'cached background Cancel cannot keep a completed reply running');
  assert.equal(methods.antigravityRunning.call(methods, { ...meta, waiting: { kind: 'question' }, windowState: { at: now, active: true, foreground: true } }, { mtimeMs: now }), false);
});

test('background window probes cannot override native history', async () => {
  const { methods } = require('../src/backends/antigravity-sync'); const now = Date.now();
  for (const result of [
    { foreground: false, active: false }, { foreground: false, active: true },
    { foreground: true, active: false, observedAt: now - 1000 },
  ]) {
    const meta = { running: true, sentAt: now }; let announcements = 0;
    const self = { runAntigravitySend: async () => ({ ok: true, current: true, box: true, send: true, ...result }), announceAntigravityStatus() { announcements++; } };
    methods.refreshAntigravityWindowState.call(self, 'own-test', meta);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(meta.running, true); assert.equal(announcements, 0); assert.equal(meta.windowState, undefined);
  }
});

test('concurrent replay of a confirmed Antigravity send presses Send only once', async (t) => {
  const { self, id, addUser } = deliveryFixture(t); let sends = 0;
  self.runAntigravitySend = async (_id, _mode, text) => {
    assert.ok(self.frames.some((frame) => frame.kind === 'followup.queued' && frame.payload.state === 'dispatching' && !frame.payload.blocking), 'phone sees durable processing before the window is driven');
    sends++; addUser(2, text); return { ok: true, reason: 'clicked' };
  };
  const payload = { action: 'turn.start', requestId: 'confirmed', args: { threadId: id, text: 'hello' } };
  const results = await Promise.all([self.antigravityCommand(payload), self.antigravityCommand(payload)]);
  assert.equal(sends, 1); assert.ok(results.every((result) => result.accepted)); assert.ok(results[1].duplicate);
  assert.equal(self.antigravityThreads.get(id).deliveries[0].receiptIdx, 2);
});

test('a new message verified by the intended window acknowledges without waiting for SQLite', async (t) => {
  const { self, id } = deliveryFixture(t);
  self.runAntigravitySend = async () => ({ ok: true, reason: 'confirmed', receiptSource: 'window', confirmedAt: Date.now() });
  const result = await self.antigravityCommand({ action: 'turn.start', requestId: 'window-receipt', args: { threadId: id, text: 'new' } });
  assert.equal(result.accepted, true);
  assert.equal(self.antigravityThreads.get(id).deliveries[0].receiptSource, 'window');
  assert.equal(self.antigravityThreads.get(id).deliveries[0].receiptIdx, undefined);
  const meta = self.antigravityThreads.get(id);
  assert.equal(meta.sentAt, meta.deliveries[0].attemptedAt);
});

test('a pre-click timeout is failed rather than falsely accepted or uncertain', async (t) => {
  const { self, id } = deliveryFixture(t);
  self.runAntigravitySend = async () => ({ ok: false, reason: 'automation_timeout', phase: 'finding', mayHaveSent: false });
  const result = await self.antigravityCommand({ action: 'turn.start', requestId: 'pre-click-timeout', args: { threadId: id, text: 'new' } });
  assert.equal(result.accepted, false); assert.equal(result.failed, true); assert.equal(result.uncertain, false);
});

test('cancelling during handoff cannot falsely cancel an already sent message', async (t) => {
  const { self, id } = deliveryFixture(t); let release;
  self.runAntigravitySend = () => new Promise((resolve) => { release = () => resolve({ ok: true, receiptSource: 'window', confirmedAt: Date.now() }); });
  const send = self.antigravityCommand({ action: 'turn.start', requestId: 'sending', args: { threadId: id, text: 'new' } });
  await new Promise((resolve) => setImmediate(resolve));
  const cancellation = assert.rejects(self.antigravityCommand({ action: 'followup.cancel', args: { threadId: id, id: 'sending' } }), /已经开始发送/);
  release(); assert.equal((await send).accepted, true); await cancellation;
  assert.equal(self.antigravityThreads.get(id).deliveries[0].state, 'started');
  assert.equal(self.frames.some((frame) => frame.kind === 'followup.cancelled'), false);
});

test('Antigravity queue cancellation is durable before acknowledgement', async (t) => {
  const { self, id } = deliveryFixture(t); const meta = self.antigravityThreads.get(id);
  meta.waiting = { kind: 'question' };
  await self.antigravityCommand({ action: 'followup.enqueue', requestId: 'waiting', args: { threadId: id, text: 'later' } });
  self.saveAntigravityThreads = () => { throw new Error('disk busy'); };
  await assert.rejects(self.antigravityCommand({ action: 'followup.cancel', args: { threadId: id, id: 'waiting' } }), /disk busy/);
  assert.equal(meta.queue.length, 1); assert.equal(meta.queue[0].state, undefined);
  assert.equal(self.frames.some((frame) => frame.kind === 'followup.cancelled'), false);
});

test('uncertain sends survive a connector restart and are never automatically resent', async (t) => {
  const { self, id, createSelf } = deliveryFixture(t); let sends = 0;
  self.runAntigravitySend = async () => { sends++; return { ok: true, reason: 'clicked' }; };
  const payload = { action: 'turn.start', requestId: 'uncertain', args: { threadId: id, text: 'hello' } };
  const result = await self.antigravityCommand(payload);
  assert.equal(result.accepted, false); assert.equal(result.uncertain, true); assert.equal(result.item.blocking, false);
  const restarted = createSelf(); restarted.antigravityThreads = restarted.readAntigravityThreads(); restarted.recoverAntigravityDeliveries();
  restarted.runAntigravitySend = async () => { throw new Error('must not resend'); };
  const replay = await restarted.antigravityCommand(payload);
  assert.equal(replay.uncertain, true); assert.equal(replay.duplicate, true); assert.equal(sends, 1);
  assert.equal(restarted.antigravityQueueItems(id)[0].state, 'uncertain');
  await restarted.drainAntigravityQueues();
});

test('a crash between clicking Send and saving its receipt recovers from history', async (t) => {
  const { self, id, addUser } = deliveryFixture(t);
  const entry = { id: 'crashed', text: 'hello', createdAt: Date.now(), state: 'dispatching', afterIdx: 1 };
  const meta = self.antigravityThreads.get(id); meta.queue = [entry]; meta.deliveries = [entry];
  addUser(2, 'hello'); self.saveAntigravityThreads(); self.recoverAntigravityDeliveries();
  assert.equal(meta.queue.length, 0); assert.equal(entry.state, 'started');
  self.runAntigravitySend = async () => { throw new Error('must not resend'); };
  const replay = await self.antigravityCommand({ action: 'turn.start', requestId: entry.id, args: { threadId: id, text: entry.text } });
  assert.equal(replay.accepted, true); assert.equal(replay.duplicate, true);
});

test('late history receipt clears an uncertain Antigravity delivery', async (t) => {
  const { self, id, home, addUser } = deliveryFixture(t);
  self.runAntigravitySend = async () => ({ ok: false, reason: 'bad_output' });
  await self.antigravityCommand({ action: 'turn.start', requestId: 'late', args: { threadId: id, text: 'hello' } });
  const entry = self.antigravityThreads.get(id).deliveries[0]; const olderVersion = entry.stateVersion;
  addUser(2, 'hello');
  await self.syncAntigravityConversation(path.join(home, 'conversations'), `${id}.db`, id);
  assert.equal(entry.state, 'started'); assert.ok(entry.stateVersion > olderVersion);
  assert.ok(self.frames.some((frame) => frame.kind === 'followup.started'));
});

test('known pre-send failures stay failed and outbox write failures never click Send', async (t) => {
  const { self, id } = deliveryFixture(t);
  self.runAntigravitySend = async () => ({ ok: false, reason: 'conversation_not_opened' });
  const result = await self.antigravityCommand({ action: 'turn.start', requestId: 'wrong-page', args: { threadId: id, text: 'hello' } });
  assert.equal(result.failed, true); assert.equal(result.accepted, false); assert.equal(result.uncertain, false);
  self.saveAntigravityThreads = () => { throw new Error('disk full'); };
  self.runAntigravitySend = async () => { throw new Error('must not touch window'); };
  await assert.rejects(self.antigravityCommand({ action: 'turn.start', requestId: 'disk', args: { threadId: id, text: 'hello' } }), /disk full/);
});

test('Antigravity question answered from the phone through the app window', async () => {
  const { install } = require('../src/backends/antigravity-sync');
  const fs = require('node:fs');
  const self = {}; install({ prototype: self });
  const id = '33333333-3333-3333-3333-333333333333'; let sent = null;
  Object.assign(self, {
    antigravityThreads: new Map([[id, { lastIdx: 1, waiting: { kind: 'question', requestId: 'call_1', questions: [{ question: 'Q', options: [{ label: 'Banana' }] }] } }]]),
    pollAntigravity: async () => {}, log() {},
    execFileFn(_cmd, args, _opts, done) {
      sent = { mode: args[args.indexOf('-Mode') + 1], body: JSON.parse(fs.readFileSync(args[args.indexOf('-TextFile') + 1], 'utf8')) };
      done(null, JSON.stringify({ ok: true, reason: 'answered' }));
    },
  });
  const result = await self.antigravityCommand({ action: 'claude.desktop.answer', args: { threadId: id, requestId: 'call_1', answers: [{ labels: ['Banana'], other: '' }] } });
  assert.equal(result.ok, true);
  assert.deepEqual(sent, { mode: 'answer', body: { answers: [{ labels: ['Banana'], other: '' }] } });
  await assert.rejects(self.antigravityCommand({ action: 'claude.desktop.answer', args: { threadId: id, requestId: 'call_old', answers: [{ labels: ['Banana'] }] } }), /没有正在等待/);
});

test('stopping a native questionnaire does not restore its stale SQLite waiting card', async (t) => {
  const { self, id, file, home } = deliveryFixture(t);
  const { DatabaseSync } = ag.loadSqlite(); const db = new DatabaseSync(file);
  const call = msg(field(1, 'stop-question'), field(2, 'ask_question'), field(3, JSON.stringify({ questions: [{ question: 'Choose', options: ['A', 'B'] }] })));
  db.prepare('insert into steps values(?, 132, 9, ?)').run(2, header(Math.floor(Date.now() / 1000) - 1, field(4, call)));
  db.close();
  const dir = path.join(home, 'conversations');
  await self.syncAntigravityConversation(dir, `${id}.db`, id);
  assert.equal(self.antigravityThreadStatus(self.antigravityThreads.get(id)), 'desktop_waiting');
  self.runAntigravitySend = async (_id, mode) => {
    assert.equal(mode, 'stop'); return { ok: true, questionCancelled: true };
  };
  await self.antigravityCommand({ action: 'turn.stop', args: { threadId: id } });
  // Force another checkpoint read containing the old unanswered question.
  self.antigravityThreads.get(id).mtimeMs = 0;
  await self.syncAntigravityConversation(dir, `${id}.db`, id);
  const meta = self.antigravityThreads.get(id);
  assert.equal(meta.waiting, null);
  assert.equal(meta.waitingId, null);
  assert.equal(self.antigravityThreadStatus(meta), 'interrupted');
  assert.deepEqual(self.antigravityActiveThreadRows(), []);
});

test('an unchanged annotation is not read again; a changed one is', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const ag = require('../src/backends/antigravity');
const sync = require('../src/backends/antigravity-sync');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-ag-'));
  fs.mkdirSync(path.join(home, 'annotations'));
  const file = path.join(home, 'annotations', 'a.pbtxt');
  fs.writeFileSync(file, 'title:"First" last_user_view_time:{seconds:10}');
  assert.deepEqual(ag.readAnnotation(home, 'a'), { title: 'First', viewedAt: 10_000, pinned: false });
  const realRead = fs.readFileSync; let reads = 0;
  fs.readFileSync = (...args) => { reads += 1; return realRead.apply(fs, args); };
  try {
    assert.equal(ag.readAnnotation(home, 'a').title, 'First');
    assert.equal(reads, 0, 'served from the cache');
    fs.writeFileSync(file, 'title:"Second title" last_user_view_time:{seconds:20} pinned:true');
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    assert.deepEqual(ag.readAnnotation(home, 'a'), { title: 'Second title', viewedAt: 20_000, pinned: true });
    assert.equal(reads, 1);
    fs.writeFileSync(file, 'title:"Archived" archived:true pinned:true');
    fs.utimesSync(file, new Date(), new Date(Date.now() + 10_000));
    assert.equal(ag.readAnnotation(home, 'a').pinned, false, 'archived annotations are not pinned');
  } finally { fs.readFileSync = realRead; fs.rmSync(home, { recursive: true, force: true }); }
});

test('Antigravity pinned order is read from app_storage.json and cached until changed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-ag-pinorder-'));
  const storage = path.join(dir, 'app_storage.json');
  const id1 = '11111111-1111-1111-1111-111111111111';
  const id2 = '22222222-2222-2222-2222-222222222222';
  const realRead = fs.readFileSync; let reads = 0;
  try {
    assert.deepEqual(ag.readPinnedOrder(storage), []);
    fs.writeFileSync(storage, JSON.stringify({ pinned_conversations_order: JSON.stringify([id2, id1, id2]) }));
    fs.readFileSync = (...args) => { if (args[0] === storage) reads += 1; return realRead.apply(fs, args); };
    assert.deepEqual(ag.readPinnedOrder(storage), [id2, id1]);
    assert.deepEqual(ag.readPinnedOrder(storage), [id2, id1]);
    assert.equal(reads, 1, 'cached while mtime and size are unchanged');
    fs.writeFileSync(storage, JSON.stringify({ pinned_conversations_order: [id1, id2] }));
    fs.utimesSync(storage, new Date(), new Date(Date.now() + 5_000));
    assert.deepEqual(ag.readPinnedOrder(storage), [id1, id2]);
    assert.equal(reads, 2);
    fs.writeFileSync(storage, '{not json');
    fs.utimesSync(storage, new Date(), new Date(Date.now() + 10_000));
    assert.deepEqual(ag.readPinnedOrder(storage), []);
  } finally { fs.readFileSync = realRead; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Antigravity sync mirrors desktop pins, order, unpins and presence snapshot', async (t) => {
  const { install } = require('../src/backends/antigravity-sync');
  const { ready, decryptJson } = require('../src/crypto');
  await ready();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-pins-'));
  const convDir = path.join(home, 'conversations');
  const annDir = path.join(home, 'annotations');
  fs.mkdirSync(convDir); fs.mkdirSync(annDir);
  const storage = path.join(home, 'app_storage.json');
  const idA = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const idB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const idC = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  const idD = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
  const oldSec = 1_700_000_000;
  const { DatabaseSync } = ag.loadSqlite();
  for (const [cid, sec] of [[idA, oldSec], [idB, oldSec + 10], [idC, oldSec + 20], [idD, oldSec + 30]]) {
    const db = new DatabaseSync(path.join(convDir, `${cid}.db`));
    db.exec('create table steps(idx integer primary key, step_type integer, status integer, step_payload blob); create table trajectory_metadata_blob(data blob); create table gen_metadata(idx integer, data blob)');
    db.prepare('insert into steps values(1, 14, 3, ?)').run(msg(header(sec), field(19, msg(field(2, `hi ${cid.slice(0, 4)}`)))));
    db.close();
  }
  const writeAnn = (cid, content, bump = 0) => {
    const f = path.join(annDir, `${cid}.pbtxt`);
    fs.writeFileSync(f, content);
    if (bump) fs.utimesSync(f, new Date(), new Date(Date.now() + bump));
  };
  writeAnn(idA, 'title:"Alpha" pinned:true');
  writeAnn(idB, 'title:"Beta" pinned:true');
  writeAnn(idC, 'title:"Gamma" pinned:false');
  writeAnn(idD, 'title:"Delta" pinned:true');
  fs.writeFileSync(storage, JSON.stringify({ pinned_conversations_order: JSON.stringify([idB, idA]) }));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const key = Buffer.alloc(32, 9);
  const uploads = [];
  const self = {}; install({ prototype: self });
  Object.assign(self, {
    config: { accountKey: key },
    antigravityHomeDir: home,
    antigravityStorageFile: storage,
    antigravityFile: path.join(home, 'threads.json'),
    antigravityThreads: new Map(),
    api: {
      path: (p) => p,
      request: async (p, opts) => {
        if (p === '/history/threads') {
          uploads.push({
            indexUpdatedAt: opts.body.updatedAt,
            ...decryptJson(key, { ...opts.body, kind: 'history.thread', threadId: opts.body.id }),
          });
        }
        return {};
      },
    },
    historyItemFrame: async () => ({ ciphertext: 'x', nonce: 'y', keyVersion: 1 }),
    saveAntigravityThreads() {},
    emit() {},
    log(error) { throw error; },
    drainAntigravityQueues: async () => {},
  });

  assert.equal(self.antigravityPinSnapshot(), null, 'null before first full scan');
  const start = Date.now();
  await self.pollAntigravity();
  assert.deepEqual(self.antigravityPinSnapshot(), [idB, idA, idD]);
  const byId = new Map(uploads.map((row) => [row.id, row]));
  assert.equal(byId.get(idB).pinned, true);
  assert.equal(byId.get(idB).pinOrder, 0);
  assert.equal(byId.get(idB).updatedAt, (oldSec + 10) * 1000, 'preserves real activity time inside encrypted payload');
  assert.ok(byId.get(idB).indexUpdatedAt >= start, 'bumps relay row timestamp when pin changes');
  assert.equal(byId.get(idA).pinned, true);
  assert.equal(byId.get(idA).pinOrder, 1);
  assert.equal(byId.get(idC).pinned, false);
  assert.equal(byId.get(idC).pinOrder, -1);
  assert.equal(byId.get(idD).pinned, true);
  assert.equal(byId.get(idD).pinOrder, -1);

  uploads.length = 0;
  await self.pollAntigravity();
  assert.equal(uploads.length, 0, 'unchanged poll does not re-upload');

  // Unpin Beta and reorder Alpha/Delta on desktop.
  writeAnn(idB, 'title:"Beta" pinned:false', 5_000);
  fs.writeFileSync(storage, JSON.stringify({ pinned_conversations_order: JSON.stringify([idD, idA]) }));
  fs.utimesSync(storage, new Date(), new Date(Date.now() + 5_000));
  const unpinStart = Date.now();
  await self.pollAntigravity();
  assert.deepEqual(self.antigravityPinSnapshot(), [idD, idA]);
  const updated = new Map(uploads.map((row) => [row.id, row]));
  assert.equal(updated.get(idB).pinned, false);
  assert.equal(updated.get(idB).pinOrder, -1);
  assert.ok(updated.get(idB).indexUpdatedAt >= unpinStart);
  assert.equal(updated.get(idD).pinOrder, 0);
  assert.equal(updated.has(idC), false, 'unpinned unchanged thread is skipped');
});

test('a deleted Antigravity conversation stops being announced as running', async () => {
  const { install } = require('../src/backends/antigravity-sync');
  const self = {}; install({ prototype: self });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-ghost-'));
  fs.mkdirSync(path.join(home, 'conversations'));
  const frames = [];
  Object.assign(self, {
    config: { accountKey: 'k' }, antigravityHomeDir: home, antigravityInstanceId: 'x',
    antigravityThreads: new Map([['a5f02de2-0ec2-4954-8d5d-cb4c6ef55bcd', { running: true, announcedAt: 0, title: 'gone' }]]),
    saveAntigravityThreads() {}, emit(kind, id, payload) { frames.push({ kind, id, payload }); }, log() {},
    drainAntigravityQueues: async () => {},
  });
  await self.pollAntigravity();
  const meta = self.antigravityThreads.get('a5f02de2-0ec2-4954-8d5d-cb4c6ef55bcd');
  assert.equal(meta.running, false);
  assert.ok(frames.some((f) => f.kind === 'thread.status' && f.payload.status !== 'desktop_running'));
  assert.ok(!frames.some((f) => f.kind === 'thread.status' && f.payload.status === 'desktop_running'), 'not re-announced as running');
  fs.rmSync(home, { recursive: true, force: true });
});

test('a deleted Antigravity conversation is archived on the relay once, even when no longer running', async () => {
  const { install } = require('../src/backends/antigravity-sync');
  const self = {}; install({ prototype: self });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-deleted-'));
  fs.mkdirSync(path.join(home, 'conversations'));
  const requests = [];
  const id = 'a5f02de2-0ec2-4954-8d5d-cb4c6ef55bce';
  Object.assign(self, {
    config: { accountKey: Buffer.alloc(32, 7) }, antigravityHomeDir: home, antigravityInstanceId: 'x',
    // Seen 2026-10-09: not running here, but the relay row still said running.
    antigravityThreads: new Map([[id, { running: false, announcedAt: 0, title: '01 khMarkdown', lastAt: Date.parse('2026-09-29T10:10:33Z') }]]),
    api: { path: (p) => p, request: async (p, opts) => { requests.push({ p, body: opts.body }); return {}; } },
    saveAntigravityThreads() {}, emit() {}, log() {}, drainAntigravityQueues: async () => {},
  });
  await self.pollAntigravity();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].p, '/history/threads');
  assert.equal(requests[0].body.id, id);
  assert.equal(requests[0].body.archived, true);
  await self.pollAntigravity();
  assert.equal(requests.length, 1, 'archived only once');
  fs.rmSync(home, { recursive: true, force: true });
});

test('Antigravity model and permission are read from its window only on request and switched there', async () => {
  const { install } = require('../src/backends/antigravity-sync');
  const self = {}; install({ prototype: self });
  const id = '33333333-3333-3333-3333-333333333333';
  const calls = []; const events = [];
  const read = {
    ok: true, reason: 'settings', model: 'Gemini 3.8 Flash High', permission: 'Auto',
    models: [
      { name: 'Gemini 3.8 Flash', available: true, levels: ['Low', 'Medium', 'High'], level: 'High' },
      { name: 'Claude Sonnet 4.6 (Thinking)', available: true },
      { name: 'Gemini 4 Carbon', available: false },
    ],
    permissions: [{ name: 'Request Review' }, { name: 'Default' }, { name: 'Auto', isDefault: true }, { name: 'Turbo' }],
  };
  Object.assign(self, {
    antigravityThreads: new Map([[id, { lastIdx: 1 }]]),
    saveAntigravityThreads() {}, log() {},
    emit(type, threadId, payload) { events.push([type, payload]); },
    execFileFn(_cmd, args, _opts, done) {
      const mode = args[args.indexOf('-Mode') + 1];
      const text = require('node:fs').readFileSync(args[args.indexOf('-TextFile') + 1], 'utf8');
      calls.push(mode === 'set' ? `set ${text}` : mode);
      if (mode === 'settings') return done(null, JSON.stringify(read));
      const wanted = JSON.parse(text);
      done(null, JSON.stringify({ ok: true, reason: 'set', model: `${wanted.model} ${wanted.level}`.trim(), permission: wanted.permission || 'Auto' }));
    },
  });
  const cached = await self.antigravityCommand({ action: 'thread.settings.read', args: { threadId: id } });
  assert.deepEqual(calls, [], 'opening a conversation does not drive the window');
  assert.equal(cached.catalog, null);
  const fresh = await self.antigravityCommand({ action: 'thread.settings.read', args: { threadId: id, refresh: true } });
  assert.deepEqual(fresh.settings, { model: 'antigravity/Gemini 3.8 Flash', effort: 'High', permissionMode: 'Auto' });
  assert.deepEqual([fresh.model, fresh.effort, fresh.permissionMode], ['antigravity/Gemini 3.8 Flash', 'High', 'Auto'], 'also at the top level, where the phone reads a result');
  const models = fresh.catalog.groups[0].models;
  assert.deepEqual(models.map((model) => model.id), ['Gemini 3.8 Flash', 'Claude Sonnet 4.6 (Thinking)'], 'unavailable models are left out');
  assert.deepEqual(models[0].reasoning.efforts.map((effort) => effort.name), ['低', '中', '高']);
  assert.equal(fresh.permissionCatalog.defaultPreset, 'Auto');
  assert.deepEqual(fresh.permissionCatalog.options.map((option) => option.value), ['Request Review', 'Default', 'Auto', 'Turbo']);
  const again = await self.antigravityCommand({ action: 'thread.settings.read', args: { threadId: id } });
  assert.equal(again.settings.effort, 'High'); assert.ok(again.catalog);
  assert.equal(calls.length, 1);

  const saved = await self.antigravityCommand({ action: 'settings.set', args: { threadId: id, model: 'antigravity/Gemini 3.8 Flash', effort: 'Low', permissionMode: 'Turbo' } });
  assert.equal(calls[1], 'set {"model":"Gemini 3.8 Flash","level":"Low","permission":"Turbo"}');
  assert.deepEqual([saved.model, saved.effort, saved.permissionMode], ['antigravity/Gemini 3.8 Flash', 'Low', 'Turbo']);
  assert.match(saved.reason, /Gemini 3\.8 Flash 低 · 全自动/);
  assert.equal(events.at(-1)[0], 'thread.settings');
  await assert.rejects(self.antigravityCommand({ action: 'settings.set', args: { threadId: id, permissionMode: 'yolo' } }), /没有这个权限模式/);
  read.models = [{ name: 'Orchestrator Gemini 4 Neon', levels: ['High', 'Extra High'], level: 'High' }];
  read.model = 'Orchestrator Gemini 4 Neon Extra High';
  const nested = await self.antigravityCommand({ action: 'thread.settings.read', args: { threadId: id, refresh: true } });
  assert.equal(nested.model, 'antigravity/Orchestrator Gemini 4 Neon');
  assert.equal(nested.effort, 'Extra High');
  assert.equal(nested.catalog.groups[0].models[0].reasoning.efforts[1].name, '超高');
  read.models = [{ name: '' }];
  await assert.rejects(self.antigravityCommand({ action: 'thread.settings.read', args: { threadId: id, refresh: true } }), /可用模型/, 'a stale catalogue must not pass for a successful refresh');
});

test('queued user steps (status 11) stay out of sent history and sync via desktop queue', async (t) => {
  const { DatabaseSync } = ag.loadSqlite();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-q-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const id = '44444444-4444-4444-4444-444444444444';
  const convDir = path.join(home, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });
  fs.mkdirSync(path.join(home, 'annotations'), { recursive: true });
  fs.writeFileSync(path.join(home, 'annotations', `${id}.pbtxt`), 'title:"Queue test"\n');
  const dbPath = path.join(convDir, `${id}.db`);
  const db = new DatabaseSync(dbPath);
  db.exec('create table trajectory_metadata_blob (data blob); create table steps (idx integer primary key, step_type integer, status integer, step_payload blob);');
  const t0 = Math.floor(Date.now() / 1000) - 20;
  const userPayload = (txt, sec) => msg(header(sec), field(19, msg(field(2, txt))));
  db.prepare('insert into steps values (?, ?, ?, ?)').run(0, ag.STEP_USER, ag.STATUS_DONE, userPayload('first', t0));
  db.prepare('insert into steps values (?, ?, ?, ?)').run(1, ag.STEP_MODEL, ag.STATUS_DONE, msg(header(t0 + 2), field(20, msg(field(1, 'reply')))));
  db.prepare('insert into steps values (?, ?, ?, ?)').run(2, ag.STEP_USER, ag.STATUS_QUEUED, userPayload('好的', t0 + 5));
  db.close();

  const parsed = ag.readConversation(dbPath, -1, null);
  assert.deepEqual(parsed.items.map((i) => i.value.text), ['first', 'reply']);
  assert.equal(parsed.queuedSteps.length, 1);
  assert.equal(parsed.queuedSteps[0].idx, 2);
  assert.equal(parsed.queuedSteps[0].text, '好的');
  const sendState = ag.readSendState(dbPath, '好的', 1);
  assert.equal(sendState.receipt.idx, 2);
  assert.equal(sendState.receipt.queued, true);

  // Sync should emit desktop_queued and expose it in antigravityQueueItems.
  const events = [];
  const self = {
    ...sync.methods,
    antigravityHomeDir: home,
    antigravityFile: path.join(home, 'state.json'),
    antigravityThreads: new Map(),
    config: { accountKey: Buffer.alloc(32, 9), configFile: path.join(home, 'cfg.json') },
    api: { path: (p) => p, request: async () => ({}) },
    historyItemFrame: async (_id, itemId, value) => ({ ciphertext: JSON.stringify(value), itemId }),
    emit: (type, tid, payload) => events.push({ type, tid, payload }),
    log: () => {},
  };
  await self.syncAntigravityConversation(convDir, `${id}.db`, id);
  const qItems = self.antigravityQueueItems(id);
  assert.equal(qItems.length, 1);
  assert.equal(qItems[0].origin, 'desktop');
  assert.equal(qItems[0].state, 'desktop_queued');
  assert.equal(qItems[0].text, '好的');
  assert.ok(events.some((e) => e.type === 'followup.queued' && e.payload.origin === 'desktop' && e.payload.text === '好的'));

  // Transition status 11 -> 3 (Antigravity dequeued and sent it).
  const db2 = new DatabaseSync(dbPath);
  db2.prepare('update steps set status = ? where idx = 2').run(ag.STATUS_DONE);
  db2.close();
  // Bump mtime so poll detects change.
  const nowS = (Date.now() + 2000) / 1000;
  fs.utimesSync(dbPath, nowS, nowS);
  await self.syncAntigravityConversation(convDir, `${id}.db`, id);
  assert.equal(self.antigravityQueueItems(id).length, 0);
  assert.ok(events.some((e) => e.type === 'followup.started' && e.payload.text === '好的'));
});

test('legacy ACP restart recovery requires matching native and private indexes and the original user receipt', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-legacy-owner-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'antigravity');
  const server = path.join(root, 'antigravity-khlink');
  const id = 'old-turn';
  fs.mkdirSync(path.join(home, 'conversations'), { recursive: true });
  fs.mkdirSync(server);
  const { DatabaseSync } = ag.loadSqlite();
  const at = Math.floor(Date.now() / 1000) - 120;
  function makeIndex(dir, seconds, userIdx, count) {
    const db = new DatabaseSync(path.join(dir, 'conversation_summaries.db'));
    try {
      db.exec('create table conversation_summaries(conversation_id text, status text, not_fully_idle integer, parent_conversation_id text, nesting_depth integer, last_modified_time text, last_user_input_time text, last_user_input_step_index integer, step_count integer)');
      const date = new Date(seconds * 1000).toISOString();
      db.prepare('insert into conversation_summaries values(?, ?, 0, null, 0, ?, ?, ?, ?)').run(id, 'CASCADE_RUN_STATUS_IDLE', date, date, userIdx, count);
    } finally { db.close(); }
  }
  makeIndex(home, at - 100, 0, 1);
  makeIndex(server, at + 5, 1, 3);
  const db = new DatabaseSync(path.join(home, 'conversations', id + '.db'));
  try {
    db.exec('create table steps(idx integer primary key, step_type integer, status integer, step_payload blob)');
    const add = db.prepare('insert into steps values(?,?,?,?)');
    add.run(1, ag.STEP_USER, ag.STATUS_DONE, msg(header(at), field(19, msg(field(2, 'original')))));
    add.run(2, ag.STEP_TOOL, ag.STATUS_RUNNING, msg(header(at + 4)));
    const meta = { homeDir: home, running: true, sentAt: at * 1000, lastAt: (at + 4) * 1000, lastIdx: 2,
      lastStatus: ag.STATUS_RUNNING, deliveries: [{ text: 'different', state: 'started', startedAt: at * 1000 }], queue: [{ id: 'pending' }] };
    const self = { ...sync.methods, antigravityHomeDir: home, antigravityThreads: new Map([[id, meta]]), saveAntigravityThreads() {} };
    assert.equal(self.legacyInterruptedAntigravityAcpAt(id, meta), 0);
    meta.deliveries[0].text = 'original';
    self.recoverInterruptedAntigravityAcpTurns({ legacy: true });
    assert.equal(self.antigravityThreadStatus(meta), 'interrupted');
    assert.equal(meta.queue[0].id, 'pending');
    add.run(3, ag.STEP_USER, ag.STATUS_RUNNING, msg(header(at + 10)));
    assert.equal(self.legacyInterruptedAntigravityAcpAt(id, { ...meta, running: true, lastAcpEndedAt: 0 }), 0);
  } finally { db.close(); }
});

test('background followup resumes an idle native reply with stale tools only in earlier turns', async t => {
  const { self, id, file, home } = deliveryFixture(t);
  const { DatabaseSync } = ag.loadSqlite();
  const db = new DatabaseSync(file);
  const index = new DatabaseSync(path.join(home, 'conversation_summaries.db'));
  try {
    const time = Math.floor(Date.now() / 1000) - 120;
    const add = db.prepare('insert into steps values(?,?,?,?)');
    add.run(2, ag.STEP_TOOL, ag.STATUS_RUNNING, msg(header(time)));
    add.run(3, ag.STEP_USER, ag.STATUS_DONE, msg(header(time), field(19, msg(field(2, 'check')))));
    add.run(4, ag.STEP_TOOL, ag.STATUS_RUNNING, msg(header(time)));
    add.run(5, ag.STEP_MODEL, ag.STATUS_DONE, msg(header(time), field(20, msg(field(1, 'ready')))));
    index.exec('create table conversation_summaries(conversation_id text, status text, not_fully_idle integer, parent_conversation_id text, nesting_depth integer, last_modified_time text, last_user_input_time text, last_user_input_step_index integer, step_count integer)');
    const date = new Date(time * 1000).toISOString();
    index.prepare('insert into conversation_summaries values(?, ?, 1, null, 0, ?, ?, 3, 6)').run(id, 'CASCADE_RUN_STATUS_IDLE', date, date);
    const meta = self.antigravityThreads.get(id);
    meta.running = meta.notFullyIdle = true;
    meta.sentAt = 0;
    meta.queue = [{ id: 'confirm', text: 'confirm', createdAt: Date.now() }];
    self.shouldUseAntigravityAcp = () => true;
    const sent = [];
    self.startAntigravityAcpTurn = async (threadId, state, entry) => {
      sent.push([threadId, entry.id]);
      state.queue = [];
      return { item: entry };
    };
    await self.drainAntigravityQueues();
    assert.deepEqual(sent, [], 'a current tool remains active even behind a completed model response');
    db.exec('update steps set status=3 where idx=4');
    assert.equal(self.inspectAntigravityDesktopLiveState(id, meta).desktopBusy, false);
    await self.drainAntigravityQueues();
    await self.drainAntigravityQueues();
    assert.deepEqual(sent, [[id, 'confirm']]);
    add.run(6, ag.STEP_USER, ag.STATUS_RUNNING, msg(header(time)));
    assert.equal(self.inspectAntigravityDesktopLiveState(id, meta).desktopBusy, true, 'a new input racing the summary holds the queue');
  } finally { db.close(); index.close(); }
});

test('a WAL timestamp change leaves a warm ACP chat available while another chat is running', async (t) => {
  const { DatabaseSync } = ag.loadSqlite();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-acp-checkpoint-'));
  const id = '11111111-2222-4333-8444-555555555555';
  const dir = path.join(home, 'conversations');
  fs.mkdirSync(dir);
  const file = path.join(dir, `${id}.db`);
  const db = new DatabaseSync(file);
  const summaryFile = path.join(home, 'conversation_summaries.db');
  const summaryDb = new DatabaseSync(summaryFile);
  t.after(() => {
    db.close();
    summaryDb.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  db.exec('create table trajectory_metadata_blob(data blob); create table steps(idx integer primary key, step_type integer, status integer, step_payload blob)');
  const now = Math.floor(Date.now() / 1000) - 8;
  const addStep = db.prepare('insert into steps values (?, ?, ?, ?)');
  addStep.run(0, ag.STEP_MODEL, ag.STATUS_DONE, msg(header(now - 1), field(20, msg(field(1, '完成')))));
  const stat = fs.statSync(file);
  const meta = { lastAt: (now - 1) * 1000, lastIdx: 0, lastType: ag.STEP_MODEL, lastStatus: ag.STATUS_DONE,
    mtimeMs: stat.mtimeMs, size: stat.size, lastAcpEndedAt: now * 1000,
    running: true, queue: [{ id: 'send-1', createdAt: Date.now(), text: '再算一道题' }] };
  const sends = [];
  const releases = [];
  const self = {
    ...sync.methods, antigravityHomeDir: home, antigravityThreads: new Map([[id, meta]]),
    _antigravityAcpClient: { attached: new Set([id]) },
    antigravityAcpRunning: new Map([['another-chat', {}]]),
    _antigravityDraining: true, // An unrelated foreground delivery must not block ACP.
    shouldUseAntigravityAcp: () => true,
    releaseAntigravityAcpSession: (...args) => releases.push(args),
    startAntigravityAcpTurn: async (_id, state, entry) => {
      sends.push(entry.id);
      state.queue = [];
      return { item: entry };
    },
    saveAntigravityThreads() {}, emit() {},
  };
  const touched = now + 6;
  fs.utimesSync(file, touched, touched);
  assert.deepEqual(self.inspectAntigravityDesktopLiveState(id, meta), {
    desktopBusy: false, desktopModified: false, dirtyBlocked: false,
  });
  await self.drainAntigravityQueues();
  assert.deepEqual(sends, ['send-1']);
  assert.deepEqual(releases, []);

  summaryDb.exec('create table conversation_summaries(conversation_id text, status text, not_fully_idle integer, parent_conversation_id text, nesting_depth integer, last_modified_time text, last_user_input_time text)');
  const markedActive = summaryDb.prepare('replace into conversation_summaries values (?, ?, 1, null, 0, ?, ?)');
  const iso = (seconds) => new Date(seconds * 1000).toISOString().replace('T', ' ').replace('Z', '0000+00:00');
  markedActive.run(id, 'CASCADE_RUN_STATUS_RUNNING', iso(now - 5), iso(now - 8));
  assert.equal(self.inspectAntigravityDesktopLiveState(id, meta).desktopBusy, false, 'a dated summary from before the ACP turn stays stale');
  summaryDb.exec('delete from conversation_summaries');
  markedActive.run(id, 'CASCADE_RUN_STATUS_RUNNING', iso(now + 4), iso(now + 4));
  fs.utimesSync(summaryFile, now + 5, now + 5);
  assert.equal(self.inspectAntigravityDesktopLiveState(id, meta).desktopBusy, true, 'new Desktop activity blocks before the conversation DB writes its first step');
  assert.deepEqual(releases, [[id, 'desktop_active_preflight']]);
  meta.queue = [{ id: 'send-2', createdAt: Date.now(), text: '等桌面处理完' }];
  await self.drainAntigravityQueues();
  assert.deepEqual(sends, ['send-1']);
  summaryDb.exec('delete from conversation_summaries');
  fs.utimesSync(summaryFile, now + 6, now + 6);
  await self.drainAntigravityQueues();
  assert.deepEqual(sends, ['send-1', 'send-2'], 'the queue can resume as soon as the fresh desktop activity ends');

  meta.deliveries = [{ state: 'dispatching' }];
  assert.equal(self.inspectAntigravityDesktopLiveState(id, meta).desktopBusy, true);
  meta.deliveries = [];
  releases.length = 0;
  meta.running = false;
  addStep.run(1, ag.STEP_USER, ag.STATUS_RUNNING, msg(header(now + 6), field(19, msg(field(2, '桌面新一轮')))));
  fs.utimesSync(file, now + 7, now + 7);
  const live = self.inspectAntigravityDesktopLiveState(id, meta);
  assert.equal(live.desktopBusy, true);
  assert.equal(live.desktopModified, true);
  assert.equal(releases.length, 1);
});

test('phone send landing in Antigravity waiting queue reports desktop_queued, not started', async (t) => {
  const { DatabaseSync } = ag.loadSqlite();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-phone-q-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const id = '55555555-5555-5555-5555-555555555555';
  const convDir = path.join(home, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });
  fs.mkdirSync(path.join(home, 'annotations'), { recursive: true });
  fs.writeFileSync(path.join(home, 'annotations', `${id}.pbtxt`), 'title:"BG task"\n');
  const dbPath = path.join(convDir, `${id}.db`);
  const db = new DatabaseSync(dbPath);
  db.exec('create table trajectory_metadata_blob (data blob); create table steps (idx integer primary key, step_type integer, status integer, step_payload blob);');
  const t0 = Math.floor(Date.now() / 1000) - 60;
  db.prepare('insert into steps values (?, ?, ?, ?)').run(0, ag.STEP_MODEL, ag.STATUS_DONE, msg(header(t0), field(20, msg(field(1, 'waiting bg')))));
  db.close();

  const events = [];
  const self = {
    ...sync.methods,
    antigravityHomeDir: home,
    antigravityFile: path.join(home, 'state.json'),
    antigravityThreads: new Map([[id, { lastIdx: 0, running: false, waiting: null }]]),
    antigravitySendConfirmMs: 800,
    config: { accountKey: Buffer.alloc(32, 7), configFile: path.join(home, 'cfg.json') },
    api: { path: (p) => p, request: async () => ({}) },
    historyItemFrame: async (_id, itemId, value) => ({ ciphertext: JSON.stringify(value), itemId }),
    emit: (type, tid, payload) => events.push({ type, tid, payload }),
    log: () => {},
    runAntigravitySend: async (_cid, mode) => {
      if (mode === 'cancel_queued') return { ok: false, reason: 'delete_button_not_found' };
      // Simulate Antigravity accepting the click and writing a status=11 queued step.
      const wdb = new DatabaseSync(dbPath);
      wdb.prepare('insert into steps values (?, ?, ?, ?)').run(1, ag.STEP_USER, ag.STATUS_QUEUED, msg(header(Math.floor(Date.now() / 1000)), field(19, msg(field(2, '跟进消息')))));
      wdb.close();
      return { ok: true, reason: 'confirmed', receiptSource: 'window', confirmedAt: Date.now(), queuedInWindow: true, backgroundTask: true };
    },
  };

  const res = await self.antigravityCommand({ action: 'turn.start', requestId: 'req-bg-1', args: { threadId: id, text: '跟进消息' } });
  assert.equal(res.accepted, false);
  assert.equal(res.queued, true);
  assert.equal(res.deliveredTo, 'desktop_queue');
  assert.equal(res.item.state, 'desktop_queued');
  assert.equal(res.item.id, 'req-bg-1');
  // Must stay in queue items without duplication after sync poll.
  await self.syncAntigravityConversation(convDir, `${id}.db`, id);
  const queued = self.antigravityQueueItems(id);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].id, 'req-bg-1');
  // Cancelling an item already in Antigravity's desktop queue explains clearly.
  await assert.rejects(self.antigravityCommand({ action: 'followup.cancel', args: { threadId: id, id: 'req-bg-1' } }), /等待队列/);

  // Once Antigravity dequeues step 1 (status 11 -> 3), the same requestId emits followup.started.
  const udb = new DatabaseSync(dbPath);
  udb.prepare('update steps set status = ? where idx = 1').run(ag.STATUS_DONE);
  udb.close();
  const bump = (Date.now() + 3000) / 1000;
  fs.utimesSync(dbPath, bump, bump);
  await self.syncAntigravityConversation(convDir, `${id}.db`, id);
  assert.equal(self.antigravityQueueItems(id).length, 0);
  assert.ok(events.some((e) => e.type === 'followup.started' && e.payload.id === 'req-bg-1'));
});

test('parseAntigravityUsage parses submenu and modal formats, and usage cache persists', async (t) => {
  const now = Date.now();
  const submenu = ag.parseAntigravityUsage([
    'Usage',
    'Gemini Models',
    'Weekly limit',
    'Resets in 6d 15h',
    '84% left',
    '5h limit',
    'Resets in 4h 21m',
    '88% left',
    'Claude and GPT models',
    'Weekly limit',
    '100% left',
    '5h limit',
    '100% left',
  ], now);
  assert.equal(submenu.groups.length, 2);
  assert.equal(submenu.groups[0].id, 'gemini');
  assert.equal(submenu.groups[0].sevenDay.remainingPercent, 84);
  assert.equal(submenu.groups[0].sevenDay.resetsAt, now + (6 * 24 + 15) * 3_600_000);
  assert.equal(submenu.groups[0].fiveHour.remainingPercent, 88);
  assert.equal(submenu.groups[0].fiveHour.resetsAt, now + (4 * 60 + 21) * 60_000);
  assert.equal(submenu.groups[1].id, 'claude_gpt');
  assert.equal(submenu.groups[1].sevenDay.remainingPercent, 100);
  assert.equal(submenu.groups[1].sevenDay.resetsAt, null);
  assert.equal(submenu.groups[1].fiveHour.remainingPercent, 100);

  const modal = ag.parseAntigravityUsage([
    'Models & Usage',
    'Manage your model quota and credits.',
    'Your Plan: Google AI Ultra',
    'Available AI Credits: 0',
    'Gemini Models',
    'Weekly Limit Remaining',
    'You have used some of your weekly limit, it will fully refresh in 6 days, 15 hours.',
    '84%',
    'Five Hour Limit Remaining',
    'You have used some of your 5-hour limit, it will fully refresh in 4 hours, 22 minutes.',
    '88%',
    'Claude and GPT models',
    'Weekly Limit Remaining',
    '100%',
    'Five Hour Limit Remaining',
    '100%',
  ], now);
  assert.equal(modal.plan, 'Google AI Ultra');
  assert.equal(modal.credits, 0);
  assert.equal(modal.groups[0].fiveHour.remainingPercent, 88);
  assert.equal(modal.groups[0].fiveHour.resetsAt, now + (4 * 60 + 22) * 60_000);

  // Real UIA output splits percentage digits ("82") and "% left" into adjacent nodes.
  const splitUia = ag.parseAntigravityUsage([
    'Usage', 'Gemini Models', 'Weekly limit', '82', '% left', 'Resets in 6d 14h',
    '5h limit', '73', '% left', 'Resets in 3h 40m',
    'Claude and GPT models', 'Weekly limit', '100', '% left', '5h limit', '100', '% left',
  ], now);
  assert.equal(splitUia.groups.length, 2);
  assert.equal(splitUia.groups[0].sevenDay.remainingPercent, 82);
  assert.equal(splitUia.groups[0].fiveHour.remainingPercent, 73);
  assert.equal(splitUia.groups[1].sevenDay.remainingPercent, 100);
  assert.equal(splitUia.groups[1].fiveHour.remainingPercent, 100);

  // Mac (2.35): a group's percentage can come before its window label.
  const mac = ag.parseAntigravityUsage([
    'Usage', 'Refreshing...', 'Gemini Models', '81', '% left', 'Weekly limit, resets in 5d 14h',
    'Claude and GPT models', 'Weekly limit', '100', '% left', '5h limit', '100', '% left',
    'Notification Preferences',
  ], now);
  assert.equal(mac.groups.length, 2);
  assert.equal(mac.groups[0].id, 'gemini');
  assert.equal(mac.groups[0].sevenDay.remainingPercent, 81);
  assert.equal(mac.groups[0].sevenDay.resetsAt, now + (5 * 24 + 14) * 3_600_000);
  assert.equal(mac.groups[1].sevenDay.remainingPercent, 100);
  assert.equal(mac.groups[1].fiveHour.remainingPercent, 100);

  // Refresh + cache persistence + error preservation
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-usage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const events = [];
  let scriptRes = { ok: true, lines: ['Usage', 'Gemini Models', 'Weekly limit', 'Resets in 6d 15h', '84% left', '5h limit', 'Resets in 4h 21m', '88% left'], observedAt: now };
  const self = {
    ...sync.methods,
    antigravityUsageFile: path.join(dir, 'antigravity-usage.json'),
    antigravityUsageCache: null,
    emit: (type, _tid, payload) => events.push({ type, payload }),
    log: () => {},
    runAntigravitySend: async () => scriptRes,
  };
  const refreshed = await self.refreshAntigravityUsage();
  assert.equal(refreshed.groups.length, 1);
  assert.equal(refreshed.groups[0].fiveHour.remainingPercent, 88);
  assert.equal(events.at(-1).type, 'antigravity.usage');
  assert.ok(fs.existsSync(self.antigravityUsageFile));

  // Failed manual refresh keeps cached numbers and reports reason.
  scriptRes = { ok: false, reason: 'not_running' };
  const failed = await self.refreshAntigravityUsage();
  assert.equal(failed.groups.length, 1);
  assert.match(failed.refreshUnavailableReason, /没有打开/);
});

// Minimal valid 1x1 PNG bytes for image attachment tests.
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082',
  'hex',
);

test('Antigravity STEP_USER extracts inline media images and confirms image-only sends', (t) => {
  const { file } = deliveryFixture(t);
  const { DatabaseSync } = ag.loadSqlite();
  const db = new DatabaseSync(file);
  try {
    const mediaField = (name, bytes) => field(9, msg(field(1, 'image/png'), field(4, name), field(6, bytes)));
    // Image-only user step (idx=2)
    const imgOnlyPayload = msg(header(1790000100), field(19, msg(mediaField('shot.png', TINY_PNG))));
    db.prepare('insert into steps values(?, 14, 3, ?)').run(2, imgOnlyPayload);
    // Text + image user step (idx=3)
    const mixedPayload = msg(header(1790000101), field(19, msg(field(2, '看截图'), mediaField('shot2.png', TINY_PNG))));
    db.prepare('insert into steps values(?, 14, 3, ?)').run(3, mixedPayload);
    // Queued image-only user step (idx=4, status=11)
    const queuedImgPayload = msg(header(1790000102), field(19, msg(mediaField('queued.png', TINY_PNG))));
    db.prepare('insert into steps values(?, 14, 11, ?)').run(4, queuedImgPayload);

    const imgOnlyItems = ag.stepItems({ idx: 2, step_type: 14, status: 3, step_payload: imgOnlyPayload });
    assert.equal(imgOnlyItems.length, 1);
    assert.equal(imgOnlyItems[0].value.type, 'userMessage');
    assert.equal(imgOnlyItems[0].value.text, '');
    assert.equal(imgOnlyItems[0].value.images.length, 1);
    assert.equal(imgOnlyItems[0].value.images[0].mimeType, 'image/png');
    assert.ok(imgOnlyItems[0].value.images[0].data.startsWith('data:image/png;base64,'));

    const mixedItems = ag.stepItems({ idx: 3, step_type: 14, status: 3, step_payload: mixedPayload });
    assert.equal(mixedItems[0].value.text, '看截图');
    assert.equal(mixedItems[0].value.images.length, 1);

    const conv = ag.readConversation(file, -1, null);
    assert.equal(conv.queuedSteps.length, 1);
    assert.equal(conv.queuedSteps[0].idx, 4);
    assert.equal(conv.queuedSteps[0].mediaCount, 1);

    // Confirm image-only send after idx=1 -> matches idx=2
    const receipt = ag.readSendState(file, '', 1, { expectMedia: true });
    assert.equal(receipt.receipt?.idx, 2);
    assert.equal(receipt.receipt?.queued, false);
    // Confirm queued image-only send after idx=3 -> matches idx=4 (queued)
    const queuedReceipt = ag.readSendState(file, '', 3, { expectMedia: true });
    assert.equal(queuedReceipt.receipt?.idx, 4);
    assert.equal(queuedReceipt.receipt?.queued, true);
    // Without expectMedia, empty message matches nothing
    assert.equal(ag.readSendState(file, '', 1).receipt, null);
  } finally {
    db.close();
  }
});

test('Antigravity supports mobile image and file attachments (image-only, file-only, mixed, invalid)', async (t) => {
  const { self, id, file } = deliveryFixture(t);
  const { DatabaseSync } = ag.loadSqlite();
  const db = new DatabaseSync(file);

  const uploadDir = path.join(os.tmpdir(), 'FengzhuAgentBridge', 'uploads', id);
  fs.mkdirSync(uploadDir, { recursive: true });
  const imgId = '11111111-1111-4111-8111-111111111111';
  const docId = '22222222-2222-4222-8222-222222222222';
  const badId = '33333333-3333-4333-8333-333333333333';
  const imgPath = path.join(uploadDir, `${imgId}-photo.png`);
  const docPath = path.join(uploadDir, `${docId}-notes.md`);
  const badPath = path.join(uploadDir, `${badId}-broken.png`);
  fs.writeFileSync(imgPath, TINY_PNG);
  fs.writeFileSync(docPath, '# hello\n', 'utf8');
  fs.writeFileSync(badPath, 'not-a-png', 'utf8');

  try {
    const retained = [];
    const released = [];
    self.attachmentStore = {
      retain(attId) { retained.push(attId); },
      remove(attId) { released.push(attId); },
    };
    self.releaseFollowupAttachments = (item) => {
      for (const att of item?.attachments || []) if (att?.attachmentId) self.attachmentStore.remove(att.attachmentId);
    };

    const calls = [];
    let nextIdx = 2;
    const mediaField = (name, bytes) => field(9, msg(field(1, 'image/png'), field(4, name), field(6, bytes)));
    self.execFileFn = (_cmd, args, _opts, done) => {
      const textFile = args[args.indexOf('-TextFile') + 1];
      const sentText = fs.readFileSync(textFile, 'utf8');
      const imgArgIdx = args.indexOf('-ImageFiles');
      const sentImages = imgArgIdx >= 0 ? args[imgArgIdx + 1].split('|') : [];
      calls.push({ sentText, sentImages });
      const parts = [];
      if (sentText) parts.push(field(2, sentText));
      for (const p of sentImages) parts.push(mediaField(path.basename(p), TINY_PNG));
      db.prepare('insert into steps values(?, 14, 3, ?)').run(nextIdx++, msg(header(Math.floor(Date.now() / 1000)), field(19, msg(...parts))));
      done(null, JSON.stringify({ ok: true, reason: 'confirmed', receiptSource: 'window', confirmedAt: Date.now() }));
    };

    // 1. Image-only send
    const r1 = await self.antigravityCommand({
      action: 'turn.start',
      requestId: 'req-img-only',
      args: { threadId: id, text: '', attachments: [{ name: 'photo.png', path: imgPath, size: TINY_PNG.length, mimeType: 'image/png', attachmentId: imgId }] },
    });
    assert.equal(r1.accepted, true);
    assert.equal(r1.item.text, '图片附件');
    assert.equal(r1.item.attachments.length, 1);
    assert.equal('path' in r1.item.attachments[0], false, 'local path must not leak to phone');
    assert.deepEqual(calls[0], { sentText: '', sentImages: [imgPath] });
    assert.ok(retained.includes(imgId));
    assert.ok(released.includes(imgId));

    // Reset running flag between turns
    self.antigravityThreads.get(id).running = false;

    // 2. Non-image file-only send: path delivered to Antigravity, sanitized in phone event
    const r2 = await self.antigravityCommand({
      action: 'turn.start',
      requestId: 'req-file-only',
      args: { threadId: id, text: '', attachments: [{ name: 'notes.md', path: docPath, size: 8, mimeType: 'text/markdown', attachmentId: docId }] },
    });
    assert.equal(r2.accepted, true);
    assert.deepEqual(calls[1].sentImages, []);
    assert.equal(calls[1].sentText, `[附件] notes.md\n路径：${docPath}`);
    assert.equal(r2.item.text, `[附件] notes.md\n附件编号：${docId}`);
    assert.ok(released.includes(docId));

    self.antigravityThreads.get(id).running = false;

    // 3. Mixed image + file + text
    const r3 = await self.antigravityCommand({
      action: 'turn.start',
      requestId: 'req-mixed',
      args: {
        threadId: id,
        text: '帮我对照看看',
        attachments: [
          { name: 'photo.png', path: imgPath, size: TINY_PNG.length, mimeType: 'image/png', attachmentId: imgId },
          { name: 'notes.md', path: docPath, size: 8, mimeType: 'text/markdown', attachmentId: docId },
        ],
      },
    });
    assert.equal(r3.accepted, true);
    assert.deepEqual(calls[2].sentImages, [imgPath]);
    assert.equal(calls[2].sentText, `帮我对照看看\n\n[附件] notes.md\n路径：${docPath}`);
    assert.equal(r3.item.attachments.length, 2);

    self.antigravityThreads.get(id).running = false;

    // 4. Corrupt image rejected before calling PowerShell
    const beforeCount = calls.length;
    await assert.rejects(
      self.antigravityCommand({
        action: 'turn.start',
        requestId: 'req-bad-img',
        args: { threadId: id, text: '', attachments: [{ name: 'broken.png', path: badPath, size: 9, mimeType: 'image/png', attachmentId: badId }] },
      }),
      (err) => err.delivery === 'not_sent' && /格式不受支持或文件已损坏/.test(err.message),
    );
    assert.equal(calls.length, beforeCount);

    // 5. Image paste error maps to friendly Chinese message
    self.execFileFn = (_cmd, _args, _opts, done) => done(null, JSON.stringify({ ok: false, reason: 'image_paste_failed', mayHaveSent: false }));
    const r5 = await self.antigravityCommand({
      action: 'turn.start',
      requestId: 'req-paste-fail',
      args: { threadId: id, text: '', attachments: [{ name: 'photo.png', path: imgPath, size: TINY_PNG.length, mimeType: 'image/png', attachmentId: imgId }] },
    });
    assert.equal(r5.failed, true);
    assert.match(r5.item.reason, /图片没能粘贴进反重力/);
  } finally {
    db.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
});

test('a stale window row or an unavailable button does not fail the remaining Antigravity batch', async (t) => {
  const { self, id } = deliveryFixture(t);
  const meta = self.antigravityThreads.get(id);
  const stale = 'Waiting on 1 background task: cleanup';
  const queue = [stale, '第一条', '第二条'];
  self.applyAntigravityWindowQueue(id, meta, queue);
  const ids = meta.desktopQueued.map((item) => item.id);
  const calls = [];
  self.runAntigravitySend = async (_id, mode, text) => {
    calls.push([mode, text]);
    if (text === stale) return { ok: false, reason: 'queued_item_not_found', queuedItems: queue.slice(1) };
    if (text === '第一条') return { ok: false, reason: 'steer_button_not_found', queuedItems: queue.slice(1) };
    return { ok: true, reason: 'steered', queuedItems: ['第一条'] };
  };
  const result = await self.antigravityCommand({ action: 'followup.steer_all', args: { threadId: id, ids: [...ids, ids[2]] } });
  assert.deepEqual(calls, queue.map((text) => ['steer', text]));
  assert.equal(result.count, 1);
  assert.deepEqual(result.requestIds, [ids[2]]);
  assert.equal(result.acceptedCount, 1);
  assert.deepEqual(result.items.map((item) => item.state), ['desktop_queued', 'started']);
  assert.deepEqual(self.antigravityQueueItems(id).map((item) => item.text), ['第一条']);
});

test('Antigravity window-only Queued Messages persist across polls, sync desktop items, steer and cancel', async (t) => {
  const { self, id, home } = deliveryFixture(t);
  const convDir = path.join(home, 'conversations');
  const meta = self.antigravityThreads.get(id);
  meta.notFullyIdle = true;
  self.antigravityWindowQueueEnabled = true;

  let windowQueue = ['电脑发的第一条'];
  const scriptCalls = [];
  self.execFileFn = (_cmd, args, _opts, done) => {
    const mode = args[args.indexOf('-Mode') + 1];
    const textFile = args[args.indexOf('-TextFile') + 1];
    const text = fs.readFileSync(textFile, 'utf8');
    const steerNow = args.includes('-SteerNow');
    scriptCalls.push({ mode, text, steerNow });
    if (mode === 'queue') {
      return done(null, JSON.stringify({ ok: true, reason: 'queue', queued: windowQueue.length > 0, queuedItems: [...windowQueue], observedAt: Date.now() }));
    }
    if (mode === 'send') {
      if (steerNow) {
        return done(null, JSON.stringify({ ok: true, reason: 'confirmed', receiptSource: 'window', confirmedAt: Date.now(), queuedInWindow: false, steered: true, queuedItems: [...windowQueue] }));
      }
      windowQueue.push(text);
      return done(null, JSON.stringify({ ok: true, reason: 'confirmed', receiptSource: 'window', confirmedAt: Date.now(), queuedInWindow: true, queuedItems: [...windowQueue] }));
    }
    if (mode === 'steer') {
      windowQueue = windowQueue.filter((item) => item !== text);
      return done(null, JSON.stringify({ ok: true, reason: 'steered', queuedItems: [...windowQueue], observedAt: Date.now() }));
    }
    if (mode === 'cancel_queued') {
      windowQueue = windowQueue.filter((item) => item !== text);
      return done(null, JSON.stringify({ ok: true, reason: 'deleted', queuedItems: [...windowQueue], observedAt: Date.now() }));
    }
    done(null, JSON.stringify({ ok: false, reason: 'unknown_mode' }));
  };

  // 1. Phone opens thread -> followup.list discovers desktop-originated Queued Message even though SQLite has no status=11 step.
  const listed = await self.antigravityCommand({ action: 'followup.list', args: { threadId: id } });
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].text, '电脑发的第一条');
  assert.equal(listed.items[0].origin, 'desktop');
  assert.equal(listed.items[0].state, 'desktop_queued');
  const desktopItemId = listed.items[0].id;

  // 2. Phone sends a follow-up that lands in Antigravity's window-only Queued Messages.
  const sent = await self.antigravityCommand({ action: 'turn.start', requestId: 'req-win-q', args: { threadId: id, text: '声纹识别能做到了吗？' } });
  assert.equal(sent.queued, true);
  assert.equal(sent.item.state, 'desktop_queued');
  assert.equal(self.antigravityQueueItems(id).length, 2);

  // 3. Even >60s later when DB mtime changes without a status=11 step, neither queued item is falsely cancelled!
  meta.deliveries.find((d) => d.id === 'req-win-q').attemptedAt = Date.now() - 60_000;
  meta.mtimeMs = 0;
  await self.syncAntigravityConversation(convDir, `${id}.db`, id);
  assert.equal(self.antigravityQueueItems(id).length, 2, 'window-only queued messages must survive DB sync polls');

  // 4. User taps "立即发送" on the desktop-originated queued item -> invokes -Mode steer!
  const steered = await self.antigravityCommand({ action: 'followup.steer', args: { threadId: id, id: desktopItemId } });
  assert.equal(steered.steered, true);
  assert.equal(scriptCalls.at(-1).mode, 'steer');
  assert.equal(scriptCalls.at(-1).text, '电脑发的第一条');
  assert.equal(self.antigravityQueueItems(id).length, 1);
  assert.equal(self.antigravityQueueItems(id)[0].id, 'req-win-q');

  // 5. User chooses "立即发送" (turn.steer) while running -> delivers immediately with -SteerNow without waiting!
  meta.running = true;
  const directSteer = await self.antigravityCommand({ action: 'turn.steer', requestId: 'req-direct-steer', args: { threadId: id, text: '立刻执行这个' } });
  assert.equal(directSteer.accepted, true);
  assert.equal(scriptCalls.at(-1).mode, 'send');
  assert.equal(scriptCalls.at(-1).steerNow, true);

  // 6. User cancels the remaining queued item -> invokes -Mode cancel_queued and removes it cleanly!
  const cancelled = await self.antigravityCommand({ action: 'followup.cancel', args: { threadId: id, id: 'req-win-q' } });
  assert.equal(cancelled.cancelled, true);
  assert.equal(scriptCalls.at(-1).mode, 'cancel_queued');
  assert.equal(self.antigravityQueueItems(id).length, 0);
});

test('antigravity-send.ps1 emits UTF-8 JSON without CP936/GBK mojibake on Windows', { skip: process.platform !== 'win32' }, async () => {
  const { execFile } = require('node:child_process');
  const scriptPath = path.join(__dirname, '..', 'scripts', 'antigravity-send.ps1');
  const src = fs.readFileSync(scriptPath, 'utf8');
  assert.match(src, /OpenStandardOutput\(\)/, 'stdout must be written as raw UTF-8 bytes');
  assert.match(src, /UTF8Encoding\(\$false\)/, 'must use UTF-8 without BOM');

  // Verify the exact UTF-8 byte-stream pattern round-trips Chinese text via windowsHide pipe.
  const sample = '现在声纹识别可以实现了吗？';
  const stdout = await new Promise((resolve, reject) => {
    const cmd = "$u = New-Object System.Text.UTF8Encoding($false); $o = @{ queuedItems = @([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + Buffer.from(sample, 'utf8').toString('base64') + "'))) }; $b = $u.GetBytes(($o | ConvertTo-Json -Compress -Depth 6) + \"`n\"); $s = [Console]::OpenStandardOutput(); $s.Write($b, 0, $b.Length); $s.Flush()";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 10_000 }, (err, out) => {
      if (err) reject(err); else resolve(out);
    });
  });
  const parsed = JSON.parse(String(stdout).trim());
  assert.equal(parsed.queuedItems[0], sample);
  assert.equal(stdout.includes('\uFFFD'), false);
});

test('Antigravity reads token usage, per-turn footers, output speed and period stats from gen_metadata', async (t) => {
  const { ConversationUsageReader } = require('../src/conversation-usage');
  const { Connector } = require('../src/connector');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-usage-'));
  const id = '55555555-5555-5555-5555-555555555555';
  fs.mkdirSync(path.join(home, 'conversations'));
  const file = path.join(home, 'conversations', `${id}.db`);
  const { DatabaseSync } = ag.loadSqlite();
  const db = new DatabaseSync(file);
  t.after(() => { try { db.close(); } catch {} fs.rmSync(home, { recursive: true, force: true }); });

  db.exec('create table steps(idx integer primary key, step_type integer, status integer, step_payload blob); create table trajectory_metadata_blob(data blob); create table gen_metadata(idx integer, data blob)');
  const nowSec = Math.floor(Date.now() / 1000);
  const oldSec = nowSec - 40 * 86400; // 40 days ago (outside month & today)
  const monthSec = nowSec - 3 * 86400; // 3 days ago (in month, not today)
  const todaySec = nowSec - 60; // 1 minute ago (in today & month)

  const addUser = (idx, sec, text) => db.prepare('insert into steps values(?, 14, 3, ?)').run(idx, msg(header(sec), field(19, msg(field(2, text)))));
  const addModel = (idx, sec, reply) => db.prepare('insert into steps values(?, 15, 3, ?)').run(idx, msg(header(sec), field(20, msg(field(1, reply)))));
  const kv = (k, v) => field(20, msg(field(1, k), field(2, String(v))));
  const dur = (sec, nanos = 0) => msg(...[sec ? field(1, sec) : null, nanos ? field(2, nanos) : null].filter(Boolean));
  const addGen = (idx, { uncached, output, cacheRead = 0, reasoning = null, responseOut = null, durSec = 4, ttftSec = 1, lastStepIndex, model = 'gemini-4-neon', displayModel = 'Gemini 4 Neon (High)' }) => {
    const f4Parts = [field(1, 1532)];
    if (uncached != null) f4Parts.push(field(2, uncached));
    if (output != null) f4Parts.push(field(3, output));
    if (cacheRead) f4Parts.push(field(5, cacheRead));
    if (reasoning != null) f4Parts.push(field(9, reasoning));
    if (responseOut != null) f4Parts.push(field(10, responseOut));
    const f1Parts = [
      field(4, msg(...f4Parts)),
      ...(durSec != null ? [field(11, dur(durSec, 0))] : []),
      ...(ttftSec != null ? [field(12, dur(ttftSec, 0))] : []),
      field(19, model),
      kv('last_step_index', lastStepIndex),
      field(21, displayModel),
    ];
    db.prepare('insert into gen_metadata values(?, ?)').run(idx, field(1, msg(...f1Parts)));
  };

  // Turn 1 (40 days ago): 1000 uncached + 0 cacheRead, 200 output (50 reasoning + 150 response) -> total 1200
  addUser(0, oldSec, 'old question');
  addModel(1, oldSec + 2, 'old answer');
  addGen(0, { uncached: 1000, output: 200, reasoning: 50, responseOut: 150, durSec: 2, ttftSec: 1, lastStepIndex: 0 });
  // Empty/aborted gen_metadata row (only model enum, no token counts) must be skipped without marking partial.
  db.prepare('insert into gen_metadata values(?, ?)').run(1, field(1, msg(field(4, field(1, 1532)), kv('last_step_index', 1))));

  // Turn 2 (3 days ago): 500 uncached + 2000 cacheRead = 2500 input, 300 output (100 reasoning) -> total 2800
  addUser(2, monthSec, 'month question');
  addModel(3, monthSec + 3, 'month answer');
  addGen(2, { uncached: 500, output: 300, cacheRead: 2000, reasoning: 100, responseOut: 200, durSec: 3, ttftSec: 1, lastStepIndex: 2 });

  // Turn 3 (today, two model calls in same turn):
  // Call A: 400 uncached + 3000 cacheRead = 3400 input, 100 output (40 reasoning) -> 3500
  // Call B: 600 uncached + 4000 cacheRead = 4600 input, 400 output (160 reasoning) -> 5000
  // Turn 3 total = 8500
  addUser(4, todaySec, 'today question');
  addModel(5, todaySec + 2, '');
  addModel(6, todaySec + 5, 'today final answer');
  addGen(3, { uncached: 400, output: 100, cacheRead: 3000, reasoning: 40, responseOut: 60, durSec: 2, ttftSec: 1, lastStepIndex: 4 });
  addGen(4, { uncached: 600, output: 400, cacheRead: 4000, reasoning: 160, responseOut: 240, durSec: 4, ttftSec: 1, lastStepIndex: 5 });

  const todayFrom = (todaySec - 3600) * 1000;
  const monthFrom = (monthSec - 3600) * 1000;
  const reader = new ConversationUsageReader();
  const prepare = DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype, 'prepare', function(sql) {
    assert.doesNotMatch(sql, /select .*step_payload from steps order by idx/i, 'the full usage scan must run outside the connector event loop');
    return prepare.call(this, sql);
  });
  const single = await reader.read('antigravity', file, { turnActive: false });
  assert.equal(single.status, 'ready');
  assert.equal(single.backend, 'antigravity');
  assert.equal(single.partial, false);
  assert.equal(single.model, 'Gemini 4 Neon (High)');
  assert.deepEqual(single.totals, { input: 11500, output: 1000, cacheRead: 9000, cacheWrite: null, reasoning: 350, total: 12500 });
  assert.deepEqual(single.turn, { input: 8000, output: 500, cacheRead: 7000, cacheWrite: null, reasoning: 200, total: 8500 });
  assert.deepEqual(single.latest, { input: 4600, output: 400, cacheRead: 4000, cacheWrite: null, reasoning: 160, total: 5000 });
  assert.equal(single.completedTurns.length, 3);
  assert.equal(single.completedTurns[2].finalMessageId, 'ag-6');
  assert.equal(single.completedTurns[2].usage.total, 8500);
  assert.equal(single.completedTurns[2].finalOutputSpeed.method, 'antigravity_request_elapsed_v1');
  assert.equal(single.completedTurns[2].finalOutputSpeed.outputTokens, 400);
  assert.equal(single.completedTurns[2].finalOutputSpeed.durationMs, 4000);
  assert.equal(single.latestOutputSpeed.messageId, 'ag-6');

  // Active turn excludes the in-progress last turn from completedTurns.
  const active = await reader.read('antigravity', file, { turnActive: true });
  assert.equal(active.turnActive, true);
  assert.equal(active.completedTurns.length, 2);

  // Connector integration with periods (global distribution stats).
  const connector = Object.create(Connector.prototype);
  connector.antigravityHomeDir = home;
  connector.antigravityThreads = new Map([[id, { running: false }]]);
  connector.config = { deviceId: 'pc-ag' };
  connector.log = () => {};
  const stats = await connector.readConversationUsage(id, 'phone-1', 0, { todayFrom, monthFrom, requestKey: 'req-ag-1' });
  assert.equal(stats.status, 'ready');
  assert.equal(stats.backend, 'antigravity');
  assert.equal(stats.requestKey, 'req-ag-1');
  assert.deepEqual(stats.periods.today, { total: 8500, partial: false });
  assert.deepEqual(stats.periods.month, { total: 11300, partial: false });
  assert.deepEqual(stats.periods.all, { total: 12500, partial: false });
  db.exec('pragma journal_mode=wal');
  await reader.read('antigravity', file, { turnActive: false });
  addGen(5, { uncached: 7, output: 2, lastStepIndex: 5 });
  const revised = await reader.read('antigravity', file, { turnActive: false });
  assert.equal(revised.totals.total, 12509, 'new WAL records invalidate the cached summary');
});

test('Antigravity recognizes background-task state (desktop_background) and supports both queue and steer-now', async (t) => {
  const { self, id, file, home } = deliveryFixture(t);
  const convDir = path.join(home, 'conversations');
  const { DatabaseSync } = ag.loadSqlite();
  const db = new DatabaseSync(file);
  const oldSec = Math.floor((Date.now() - 120_000) / 1000);
  db.prepare('insert into steps values(?, 15, 3, ?)').run(2, msg(header(oldSec), field(20, msg(field(1, '后台任务已启动')))));
  db.close();
  const meta = self.antigravityThreads.get(id);
  const announced = [];
  self.announceAntigravityStatus = (threadId, m) => {
    const status = self.antigravityThreadStatus(m);
    m.announcedStatus = status;
    announced.push(status);
  };
  self.saveAntigravityThreads = () => {};

  // 1. Idle main turn with notFullyIdle=true -> desktop_background (NOT completed, NOT unread!)
  await self.syncAntigravityConversation(convDir, `${id}.db`, id, null, { status: 'CASCADE_RUN_STATUS_IDLE', notFullyIdle: true }, true);
  assert.equal(meta.running, false);
  assert.equal(meta.notFullyIdle, true);
  assert.equal(self.antigravityThreadStatus(meta), 'desktop_background');
  assert.equal(self.antigravityIndexValue(id, meta).status, 'desktop_background');
  assert.equal(self.antigravityIndexValue(id, meta).unread, false);
  assert.deepEqual(self.antigravityActiveThreadRows().map((r) => [r.threadId, r.status]), [[id, 'desktop_background']]);
  assert.equal(announced.at(-1), 'desktop_background');

  // 2. Sending with followup.enqueue during desktop_background delivers without SteerNow and enters Antigravity native queue.
  const calls = [];
  self.runAntigravitySend = async (_id, mode, text, opts = {}) => {
    calls.push({ mode, text, steerNow: Boolean(opts.steerNow) });
    if (opts.steerNow) {
      return { ok: true, reason: 'confirmed', receiptSource: 'window', confirmedAt: Date.now(), queuedInWindow: false, steered: true, queuedItems: [] };
    }
    return { ok: true, reason: 'confirmed', receiptSource: 'window', confirmedAt: Date.now(), queuedInWindow: true, steered: false, queuedItems: [text] };
  };
  const queuedRes = await self.antigravityCommand({ action: 'followup.enqueue', requestId: 'bg-q-1', args: { threadId: id, text: '排队消息' } });
  assert.equal(queuedRes.queued, true);
  assert.equal(queuedRes.item.state, 'desktop_queued');
  assert.equal(calls.at(-1).steerNow, false);

  // 3. Sending with turn.steer during desktop_background uses -SteerNow to send directly immediately.
  const steerRes = await self.antigravityCommand({ action: 'turn.steer', requestId: 'bg-s-1', args: { threadId: id, text: '直接发消息' } });
  assert.equal(steerRes.accepted, true);
  assert.equal(calls.at(-1).steerNow, true);

  // 4. Once background task finishes (notFullyIdle flips to false) without DB file change, sync transitions back to completed!
  meta.running = false;
  meta.sentAt = 0;
  meta.lastAt = Date.now() - 120_000;
  await self.syncAntigravityConversation(convDir, `${id}.db`, id, null, { status: 'CASCADE_RUN_STATUS_IDLE', notFullyIdle: false }, true);
  assert.equal(meta.notFullyIdle, false);
  assert.equal(self.antigravityThreadStatus(meta), 'completed');
  assert.equal(announced.at(-1), 'completed');
  assert.deepEqual(self.antigravityActiveThreadRows(), []);
});

test('Antigravity usage handles proto3 zero-value omissions cleanly without marking partial, and missing files return unavailable', async (t) => {
  const { ConversationUsageReader } = require('../src/conversation-usage');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-proto3-zero-'));
  const id = '66666666-6666-6666-6666-666666666666';
  fs.mkdirSync(path.join(home, 'conversations'));
  const file = path.join(home, 'conversations', `${id}.db`);
  const { DatabaseSync } = ag.loadSqlite();
  const db = new DatabaseSync(file);
  t.after(() => { try { db.close(); } catch {} fs.rmSync(home, { recursive: true, force: true }); });

  db.exec('create table steps(idx integer primary key, step_type integer, status integer, step_payload blob); create table trajectory_metadata_blob(data blob); create table gen_metadata(idx integer, data blob)');
  const nowSec = Math.floor(Date.now() / 1000);
  db.prepare('insert into steps values(?, 14, 3, ?)').run(0, msg(header(nowSec - 10), field(19, msg(field(2, 'test')))));
  db.prepare('insert into steps values(?, 15, 3, ?)').run(1, msg(header(nowSec - 5), field(20, msg(field(1, 'ok')))));
  const kv = (k, v) => field(20, msg(field(1, k), field(2, String(v))));
  // Row 0: proto3 omits f3 (output = 0), has uncached f2=2049 and cacheRead f5=41511.
  db.prepare('insert into gen_metadata values(?, ?)').run(0, field(1, msg(
    field(4, msg(field(1, 1418), field(2, 2049), field(5, 41511))),
    kv('last_step_index', 0),
  )));
  // Row 1: proto3 omits f2 (uncached = 0, 100% cache hit), has output f3=100, cacheRead f5=10000, reasoning f9=30.
  db.prepare('insert into gen_metadata values(?, ?)').run(1, field(1, msg(
    field(4, msg(field(1, 1418), field(3, 100), field(5, 10000), field(9, 30))),
    kv('last_step_index', 0),
  )));

  const reader = new ConversationUsageReader();
  const usage = await reader.read('antigravity', file, { turnActive: false });
  assert.equal(usage.status, 'ready');
  assert.equal(usage.partial, false);
  assert.deepEqual(usage.totals, { input: 53560, output: 100, cacheRead: 51511, cacheWrite: null, reasoning: 30, total: 53660 });

  // Missing files (both Antigravity .db and Codex .jsonl) return unavailable cleanly without throwing ENOENT.
  const missingAg = await reader.read('antigravity', path.join(home, 'conversations', 'missing.db'));
  assert.equal(missingAg.status, 'unavailable');
  const missingCodex = await reader.read('codex', path.join(home, 'missing-rollout.jsonl'));
  assert.equal(missingCodex.status, 'unavailable');
});

test('Antigravity reconciles stale desktop_queued items immediately when steer or cancel reports queued_item_not_found', async (t) => {
  const { self, id } = deliveryFixture(t);
  const meta = self.antigravityThreads.get(id);
  self.saveAntigravityThreads = () => {};
  const emitted = [];
  self.emit = (event, threadId, payload) => emitted.push({ event, threadId, payload });
  self.applyAntigravityWindowQueue(id, meta, ['旧排队消息 A', '旧排队消息 B']);
  assert.equal(meta.desktopQueued.length, 2);
  const [first, second] = meta.desktopQueued;

  // The first item has already left the desktop. Reconcile it without turning it into a failed send.
  self.runAntigravitySend = async () => ({ ok: false, reason: 'queued_item_not_found', queuedItems: ['旧排队消息 B'] });
  const stale = await self.antigravityCommand({ action: 'followup.steer', args: { threadId: id, id: first.id } });
  assert.equal(stale.skipped, true);
  assert.equal(stale.steered, undefined);
  assert.equal(meta.desktopQueued.length, 1);
  assert.equal(meta.desktopQueued[0].id, second.id);
  assert.ok(emitted.some((e) => e.event === 'followup.cancelled' && e.payload.id === first.id));

  // Cancel fails with no_queue because queue is now empty; second stale item is also cleared immediately.
  self.runAntigravitySend = async () => ({ ok: false, reason: 'no_queue', queuedItems: [] });
  await assert.rejects(() => self.antigravityCommand({ action: 'followup.cancel', args: { threadId: id, id: second.id } }), /没有等待发送/);
  assert.equal(meta.desktopQueued.length, 0);
  assert.ok(emitted.some((e) => e.event === 'followup.cancelled' && e.payload.id === second.id));
});

test('Antigravity readConversation ignores cancelled/queued STEP_USER tail rows, preserving running and waiting states', (t) => {
  const { id, file } = deliveryFixture(t);
  const { DatabaseSync } = ag.loadSqlite();
  const db = new DatabaseSync(file);
  const sec = Math.floor(Date.now() / 1000);
  // Step 2: active running tool; Step 3: cancelled user follow-up (status=6).
  db.prepare('insert into steps values(?, ?, 2, ?)').run(2, ag.STEP_TOOL, msg(header(sec), field(21, msg(field(1, 'run_command')))));
  db.prepare('insert into steps values(?, 14, 6, ?)').run(3, msg(header(sec + 1), field(19, msg(field(2, '已取消的排队消息')))));
  db.close();
  const conv = ag.readConversation(file, -1, null);
  assert.equal(conv.lastType, ag.STEP_TOOL);
  assert.equal(conv.lastStatus, ag.STATUS_RUNNING);

  // Step 4: queued user follow-up (status=11) after waiting tool (status=9).
  const db2 = new DatabaseSync(file);
  db2.prepare('update steps set status = 9 where idx = 2').run();
  db2.prepare('insert into steps values(?, 14, 11, ?)').run(4, msg(header(sec + 2), field(19, msg(field(2, '仍在排队的消息')))));
  db2.close();
  const conv2 = ag.readConversation(file, -1, null);
  assert.equal(conv2.lastStatus, ag.STATUS_WAITING);
  assert.ok(conv2.waiting);
  assert.equal(conv2.queuedSteps.length, 1);
});

test('Antigravity window queue keeps image-only and ellipsis-truncated deliveries, promotes uncertain, and turn.stop clears notFullyIdle', async (t) => {
  const { self, id } = deliveryFixture(t);
  const meta = self.antigravityThreads.get(id);
  const emitted = [];
  self.emit = (event, threadId, payload) => emitted.push({ event, threadId, payload });
  self.saveAntigravityThreads = () => {};
  const longText = '这是一条非常非常长的排队消息用来测试反重力窗口截断后是否能正确匹配不会误删';

  meta.deliveries = [
    { id: 'img-1', text: '', imagePaths: ['C:\\fake\\a.png'], createdAt: Date.now(), state: 'desktop_queued', queuedAtDesktop: true, stateVersion: 1 },
    { id: 'long-1', text: longText, createdAt: Date.now(), state: 'desktop_queued', queuedAtDesktop: true, stateVersion: 1 },
    { id: 'unc-1', text: '不确定的排队消息', createdAt: Date.now(), state: 'uncertain', queuedAtDesktop: false, stateVersion: 1 },
  ];
  self.applyAntigravityWindowQueue(id, meta, ['这是一条非常非常长的排队消息…', '不确定的排队消息']);
  assert.equal(meta.deliveries.find((d) => d.id === 'img-1').state, 'desktop_queued');
  assert.equal(meta.deliveries.find((d) => d.id === 'long-1').state, 'desktop_queued');
  assert.equal(meta.deliveries.find((d) => d.id === 'unc-1').state, 'desktop_queued');
  assert.equal((meta.desktopQueued || []).length, 0);

  // turn.stop during desktop_background clears notFullyIdle so status becomes interrupted, not desktop_background.
  meta.notFullyIdle = true;
  meta.running = false;
  self.runAntigravitySend = async () => ({ ok: true, reason: 'stopped', tasks: 1 });
  const stopRes = await self.antigravityCommand({ action: 'turn.stop', args: { threadId: id } });
  assert.equal(stopRes.stopped, true);
  assert.equal(meta.notFullyIdle, false);
  assert.equal(self.antigravityThreadStatus(meta), 'interrupted');
});

test('Antigravity filters out internal subagent conversations (via summaries and metadata blob) and archives previously synced ones', async (t) => {
  const { install } = require('../src/backends/antigravity-sync');
  const { DatabaseSync } = ag.loadSqlite();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-subagent-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const convDir = path.join(home, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });

  const parentId = '11111111-1111-4111-8111-111111111111';
  const subBySummary = '22222222-2222-4222-8222-222222222222';
  const subByBlobOnly = '33333333-3333-4333-8333-333333333333';
  const oldSyncedSub = '44444444-4444-4444-8444-444444444444';
  const sec = Math.floor(Date.now() / 1000) - 120;

  const writeDb = (id, { parent = '', depth = 0 } = {}) => {
    const db = new DatabaseSync(path.join(convDir, `${id}.db`));
    db.exec('create table trajectory_metadata_blob(data blob); create table steps(idx int, step_type int, status int, step_payload blob);');
    const parts = [field(2, msg(field(1, sec))), field(7, 'file:///I:/work')];
    if (parent) parts.push(field(5, parent));
    if (depth > 0) parts.push(field(17, depth));
    db.prepare('insert into trajectory_metadata_blob values(?)').run(msg(...parts));
    db.prepare('insert into steps values(0, 14, 3, ?)').run(msg(header(sec), field(19, msg(field(2, '你好')))));
    db.close();
  };
  writeDb(parentId);
  writeDb(subBySummary, { parent: parentId, depth: 1 });
  writeDb(subByBlobOnly, { parent: parentId, depth: 1 });
  writeDb(oldSyncedSub, { parent: parentId, depth: 1 });

  // Summaries index knows parent, subBySummary, and oldSyncedSub — intentionally omits subByBlobOnly to test blob fallback!
  const sumDb = new DatabaseSync(path.join(home, 'conversation_summaries.db'));
  sumDb.exec('create table conversation_summaries(conversation_id text primary key, status text, not_fully_idle int, parent_conversation_id text, nesting_depth int);');
  sumDb.prepare('insert into conversation_summaries values(?, ?, ?, ?, ?)').run(parentId, 'CASCADE_RUN_STATUS_IDLE', 0, '', 0);
  sumDb.prepare('insert into conversation_summaries values(?, ?, ?, ?, ?)').run(subBySummary, 'CASCADE_RUN_STATUS_IDLE', 0, parentId, 1);
  sumDb.prepare('insert into conversation_summaries values(?, ?, ?, ?, ?)').run(oldSyncedSub, 'CASCADE_RUN_STATUS_IDLE', 0, parentId, 1);
  sumDb.close();

  const summaries = ag.readConversationSummaries(home);
  assert.equal(summaries.get(parentId)?.isSubagent, false);
  assert.equal(summaries.get(subBySummary)?.isSubagent, true);
  assert.equal(ag.readConversation(path.join(convDir, `${parentId}.db`)).isSubagent, false);
  assert.equal(ag.readConversation(path.join(convDir, `${subByBlobOnly}.db`)).isSubagent, true);

  const self = {}; install({ prototype: self });
  const uploads = [];
  Object.assign(self, {
    config: { accountKey: Buffer.alloc(32, 9) },
    antigravityHomeDir: home,
    antigravityThreads: new Map([
      [oldSyncedSub, { title: '', running: true, notFullyIdle: false, lastAt: sec * 1000, announcedAt: 0 }],
    ]),
    api: {
      path: (p) => p,
      request: async (p, opts) => {
        if (p === '/history/threads') uploads.push(opts.body);
        return {};
      },
    },
    historyItemFrame: async (_tid, _id, value) => ({ nonce: 'n', ciphertext: JSON.stringify(value) }),
    saveAntigravityThreads() {},
    emit() {},
    log() {},
    drainAntigravityQueues: async () => {},
  });

  await self.pollAntigravity();
  assert.ok(self.antigravityThreads.has(parentId), 'top-level conversation synced');
  assert.equal(self.antigravityThreads.has(subBySummary), false, 'summary-flagged subagent never tracked');
  assert.equal(self.antigravityThreads.has(subByBlobOnly), false, 'blob-only subagent never tracked');
  const archivedOld = uploads.find((u) => u.id === oldSyncedSub);
  assert.ok(archivedOld && archivedOld.archived === true, 'previously synced subagent is archived on relay');
  assert.equal(uploads.some((u) => u.id === subBySummary || u.id === subByBlobOnly), false, 'new subagents never uploaded');
  assert.equal(self.antigravityActiveThreadRows().some((r) => r.threadId === oldSyncedSub), false);
});

test('Antigravity update_steps aggregates into one live per-turn taskList card across incremental reads', async (t) => {
  const { install } = require('../src/backends/antigravity-sync');
  const { DatabaseSync } = ag.loadSqlite();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-ag-steps-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const convDir = path.join(home, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });
  const id = '44444444-4444-4444-4444-444444444444';
  const file = path.join(convDir, `${id}.db`);
  const db = new DatabaseSync(file);
  db.exec('create table trajectory_metadata_blob(data blob); create table steps(idx int primary key, step_type int, status int, step_payload blob);');
  const sec = Math.floor(Date.now() / 1000) - 30;
  db.prepare('insert into trajectory_metadata_blob values(?)').run(msg(field(2, msg(field(1, sec)))));
  const insertStep = db.prepare('insert into steps values(?, ?, ?, ?)');
  const stepCall = (callId, steps) => msg(field(1, callId), field(2, 'update_steps'), field(3, JSON.stringify({ steps })));

  // Turn 1 starts at idx=0, calls update_steps twice (idx=2 and idx=5).
  insertStep.run(0, ag.STEP_USER, 3, msg(header(sec), field(19, msg(field(2, '按计划执行任务')))));
  insertStep.run(2, ag.STEP_TOOL, 3, msg(header(sec + 2), field(4, stepCall('s1', [
    { title: '分析代码', status: 'in_progress' },
    { title: '修改实现', status: 'pending' },
    { title: '运行测试', status: 'pending' },
  ]))));
  insertStep.run(4, ag.STEP_TOOL, 3, msg(header(sec + 4), field(4, msg(field(1, 'f1'), field(2, 'update_focus'), field(3, JSON.stringify({ focus: '正在修改实现' }))))));
  insertStep.run(5, ag.STEP_TOOL, 3, msg(header(sec + 5), field(4, stepCall('s2', [
    { title: '分析代码', status: 'done' },
    { title: '修改实现', status: 'in_progress' },
    { title: '运行测试', status: 'pending' },
  ]))));

  const first = ag.readConversation(file, -1, null);
  const firstCards = first.items.filter((i) => i.value.type === 'claudeTaskList');
  assert.equal(firstCards.length, 1, 'multiple update_steps in one turn collapse into one card');
  assert.equal(firstCards[0].id, 'ag-turn-0:tasks');
  assert.equal(firstCards[0].order, 59);
  assert.equal(firstCards[0].value.status, 'inProgress');
  assert.deepEqual(firstCards[0].value.taskList.steps, [
    { content: '分析代码', status: 'completed' },
    { content: '修改实现', status: 'in_progress' },
    { content: '运行测试', status: 'pending' },
  ]);
  // Raw update_steps calls become hidden so they don't clutter tool logs.
  assert.equal(first.items.find((i) => i.id === 'ag-2')?.value.type, 'hidden');
  assert.equal(first.items.find((i) => i.id === 'ag-5')?.value.type, 'hidden');
  // update_focus displays human-readable focus text.
  assert.equal(first.items.find((i) => i.id === 'ag-4')?.value.text, '正在修改实现');

  // Incremental update later in the SAME turn (afterIdx=8): must reuse ag-turn-0:tasks and advance order!
  insertStep.run(10, ag.STEP_TOOL, 3, msg(header(sec + 10), field(4, stepCall('s3', [
    { title: '分析代码', status: 'done' },
    { title: '修改实现', status: 'skipped' },
    { title: '运行测试', status: 'failed' },
  ]))));
  const inc = ag.readConversation(file, 8, null);
  const incCard = inc.items.find((i) => i.value.type === 'claudeTaskList');
  assert.equal(incCard?.id, 'ag-turn-0:tasks');
  assert.equal(incCard?.order, 109);
  assert.equal(incCard?.value.status, 'inProgress');
  assert.deepEqual(incCard?.value.taskList.steps, [
    { content: '分析代码', status: 'completed' },
    { content: '修改实现', status: 'skipped' },
    { content: '运行测试', status: 'failed' },
  ]);

  // Turn 2 starts at idx=12: gets its own card id ag-turn-12:tasks.
  insertStep.run(12, ag.STEP_USER, 3, msg(header(sec + 12), field(19, msg(field(2, '再来一轮')))));
  insertStep.run(14, ag.STEP_TOOL, 3, msg(header(sec + 14), field(4, stepCall('s4', [
    { title: '核对结果', status: 'done' },
  ]))));
  db.close();

  const turn2 = ag.readConversation(file, 11, null);
  const turn2Card = turn2.items.find((i) => i.id === 'ag-turn-12:tasks');
  assert.equal(turn2Card?.value.type, 'claudeTaskList');
  assert.equal(turn2Card?.order, 149);
  assert.equal(turn2Card?.value.status, 'completed');

  // Verify uploadAntigravityItems preserves explicit order and taskList payload.
  const self = {}; install({ prototype: self });
  const uploaded = [];
  Object.assign(self, {
    api: {
      path: (p) => p,
      request: async (_p, opts) => { uploaded.push(...opts.body.items); return {}; },
    },
    historyItemFrame: async (_tid, _id, value) => ({ nonce: 'n', ciphertext: JSON.stringify(value) }),
  });
  await self.uploadAntigravityItems(id, [turn2Card]);
  assert.equal(uploaded.length, 1);
  assert.equal(uploaded[0].id, 'ag-turn-12:tasks');
  assert.equal(uploaded[0].order, 149);
  const decoded = JSON.parse(uploaded[0].ciphertext);
  assert.equal(decoded.type, 'claudeTaskList');
  assert.deepEqual(decoded.taskList.steps, [{ content: '核对结果', status: 'completed' }]);
});

test('Antigravity readProjects, findProject and listConversationIds read SQLite projects and skip standalone/subagents', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-projects-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, 'conversations'));
  const { DatabaseSync } = ag.loadSqlite();
  const sumDb = new DatabaseSync(path.join(home, 'conversation_summaries.db'));
  sumDb.exec(`
    create table conversation_summaries(
      conversation_id text primary key,
      workspace_uris text not null,
      project_id text not null default '',
      parent_conversation_id text not null default '',
      last_modified_time datetime not null
    );
    create table conversations_fts(conversation_id text, project text);
  `);
  const pidA = '11111111-1111-4111-8111-111111111111';
  const pidB = '22222222-2222-4222-8222-222222222222';
  const pidSub = '33333333-3333-4333-8333-333333333333';
  const ins = sumDb.prepare('insert into conversation_summaries values(?,?,?,?,?)');
  ins.run('c1', '["file:///i%3A/work/fengzhu-agent-bridge"]', pidA, '', '2026-11-25 10:00:00');
  ins.run('c2', '["file:///i%3A/qmt5/code"]', pidB, '', '2026-11-25 12:00:00');
  ins.run('c3', '', 'outside-of-project', '', '2026-11-25 13:00:00');
  ins.run('c4', '["file:///i%3A/sub"]', pidSub, 'c1', '2026-11-25 14:00:00');
  sumDb.prepare('insert into conversations_fts values(?,?)').run('c1', 'khLink 主仓');
  sumDb.close();

  const projects = ag.readProjects(home);
  assert.deepEqual(projects, [
    { id: pidB, name: 'code', cwd: 'I:\\qmt5\\code' },
    { id: pidA, name: 'khLink 主仓', cwd: 'I:\\work\\fengzhu-agent-bridge' },
  ]);
  assert.equal(ag.findProject(projects, { projectId: pidA })?.id, pidA);
  assert.equal(ag.findProject(projects, { cwd: 'i:/qmt5/code/' })?.id, pidB);
  assert.equal(ag.findProject(projects, { cwd: 'I:\\unknown' }), null);

  fs.writeFileSync(path.join(home, 'conversations', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.db'), '');
  fs.writeFileSync(path.join(home, 'conversations', 'not-a-uuid.db'), '');
  assert.deepEqual(ag.listConversationIds(home), ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']);
});

test('Antigravity thread.newWithTurn creates, deduplicates, supports standalone and disk-diff fallback', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ag-newtask-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, 'conversations'));
  const { DatabaseSync } = ag.loadSqlite();
  const pidBridge = 'b5b23028-9a82-473d-9567-8629683a200e';
  const sumDb = new DatabaseSync(path.join(home, 'conversation_summaries.db'));
  sumDb.exec(`
    create table conversation_summaries(
      conversation_id text primary key,
      workspace_uris text not null,
      project_id text not null default '',
      parent_conversation_id text not null default '',
      last_modified_time datetime not null
    );
    create table conversations_fts(conversation_id text, project text);
  `);
  sumDb.prepare('insert into conversation_summaries values(?,?,?,?,?)')
    .run('old-1', '["file:///i%3A/work/fengzhu-agent-bridge"]', pidBridge, '', '2026-11-25 10:00:00');
  sumDb.prepare('insert into conversations_fts values(?,?)').run('old-1', 'fengzhu-agent-bridge');
  sumDb.close();

  const createConvDb = (cid, promptText, cwdUri = 'file:///i%3A/work/fengzhu-agent-bridge') => {
    const file = path.join(home, 'conversations', `${cid}.db`);
    const db = new DatabaseSync(file);
    db.exec('create table steps(idx integer primary key, step_type integer, status integer, step_payload blob); create table trajectory_metadata_blob(data blob); create table gen_metadata(idx integer, data blob)');
    const sec = Math.floor(Date.now() / 1000);
    db.prepare('insert into trajectory_metadata_blob values(?)').run(msg(field(2, msg(field(1, sec), field(2, 0))), field(7, cwdUri)));
    db.prepare('insert into steps values(0, 14, 3, ?)').run(msg(header(sec), field(19, msg(field(2, promptText)))));
    db.close();
  };

  const calls = [];
  const uploadedIndexes = [];
  const announced = [];
  const emitted = [];
  const self = {
    ...sync.methods,
    antigravityHomeDir: home,
    antigravityFile: path.join(home, 'antigravity-threads.json'),
    antigravityCatalogFile: path.join(home, 'antigravity-catalog.json'),
    antigravityThreads: new Map(),
    antigravityNewConfirmMs: 600,
    antigravityNewDbWaitMs: 200,
    saveAntigravityThreads() {},
    log(err) { throw err; },
    pollAntigravity: async () => {},
    uploadAntigravityIndex: async (id, meta) => { uploadedIndexes.push({ id, cwd: meta.cwd, running: meta.running }); },
    uploadAntigravityItems: async () => {},
    announceAntigravityStatus(id, meta) { announced.push({ id, status: this.antigravityThreadStatus(meta) }); },
    emit(kind, id, payload) { emitted.push({ kind, id, payload }); },
    async runAntigravitySend(_id, mode, text) {
      const parsed = mode === 'new' ? JSON.parse(text) : text;
      calls.push({ mode, parsed });
      if (parsed.prompt === 'first task') {
        const cid = 'aaaaaaaa-1111-4111-8111-111111111111';
        createConvDb(cid, parsed.prompt);
        return { ok: true, reason: 'created', conversationId: cid };
      }
      if (parsed.prompt === 'standalone task') {
        const cid = 'bbbbbbbb-2222-4222-8222-222222222222';
        createConvDb(cid, parsed.prompt, '');
        return { ok: true, reason: 'created', conversationId: cid };
      }
      if (parsed.prompt === 'slow url task') {
        const cid = 'cccccccc-3333-4333-8333-333333333333';
        createConvDb(cid, parsed.prompt);
        return { ok: true, reason: 'clicked', mayHaveSent: true };
      }
      return { ok: false, reason: 'draft_in_box', mayHaveSent: false };
    },
  };

  // 1. Projects list & cached models list.
  const projRes = await self.antigravityCommand({ action: 'antigravity.projects.list', args: {} });
  assert.equal(projRes.projects.length, 1);
  assert.equal(projRes.projects[0].id, pidBridge);
  assert.equal(projRes.allowStandalone, true);

  self.saveAntigravityCatalogCache({
    catalog: {
      groups: [{
        id: 'antigravity',
        name: '反重力',
        models: [{ id: 'Gemini 3.8 Flash', name: 'Gemini 3.8 Flash', reasoning: { efforts: [{ id: 'High', name: '高' }], defaultEffort: 'High' } }],
      }],
    },
    permissionCatalog: { options: [{ value: 'Auto', name: '自动', description: '' }] },
  });
  const modRes = await self.antigravityCommand({ action: 'antigravity.models.list', args: {} });
  assert.equal(modRes.cached, true);
  assert.equal(modRes.models[0].id, 'antigravity/Gemini 3.8 Flash');
  assert.deepEqual(modRes.models[0].efforts, [{ id: 'High', name: '高' }]);
  assert.equal(self.readAntigravityCatalogCache().catalog.groups[0].models[0].id, 'Gemini 3.8 Flash');

  // 2. Happy path + idempotent replay by requestId.
  const firstPayload = {
    action: 'thread.newWithTurn',
    requestId: 'req-new-1',
    args: {
      backend: 'antigravity',
      cwd: 'I:\\work\\fengzhu-agent-bridge',
      text: 'first task',
      model: 'antigravity/Gemini 3.8 Flash',
      effort: 'High',
      permissionMode: 'Auto',
    },
  };
  const created = await self.antigravityCommand(firstPayload);
  assert.equal(created.threadId, 'aaaaaaaa-1111-4111-8111-111111111111');
  assert.equal(created.accepted, true);
  assert.equal(created.projectId, pidBridge);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].parsed, {
    prompt: 'first task',
    projectId: pidBridge,
    projectName: 'fengzhu-agent-bridge',
    model: 'Gemini 3.8 Flash',
    level: 'High',
    permission: 'Auto',
  });
  assert.ok(uploadedIndexes.some((x) => x.id === created.threadId));
  assert.ok(announced.some((x) => x.id === created.threadId && x.status === 'desktop_running'));
  assert.ok(emitted.some((x) => x.kind === 'threads.updated'));

  const replay = await self.antigravityCommand(firstPayload);
  assert.equal(replay.threadId, created.threadId);
  assert.equal(replay.duplicate, true);
  assert.equal(calls.length, 1, 'replayed requestId must not run antigravity-send again');

  // 3. Standalone ("outside-of-project") task.
  const standalone = await self.antigravityCommand({
    action: 'thread.newWithTurn',
    args: { backend: 'antigravity', projectId: 'outside-of-project', cwd: '', text: 'standalone task' },
  });
  assert.equal(standalone.threadId, 'bbbbbbbb-2222-4222-8222-222222222222');
  assert.equal(standalone.cwd, '');
  assert.equal(calls[1].parsed.projectId, 'outside-of-project');
  assert.equal(calls[1].parsed.projectName, 'No Project');

  // 4. Disk-diff fallback when URL navigation did not report conversationId.
  const slow = await self.antigravityCommand({
    action: 'thread.newWithTurn',
    args: { backend: 'antigravity', projectId: pidBridge, text: 'slow url task' },
  });
  assert.equal(slow.threadId, 'cccccccc-3333-4333-8333-333333333333');

  // 5. Validation & failure propagation.
  await assert.rejects(
    self.antigravityCommand({ action: 'thread.newWithTurn', args: { backend: 'antigravity', projectId: pidBridge, text: '   ' } }),
    /消息是空的/,
  );
  await assert.rejects(
    self.antigravityCommand({ action: 'thread.newWithTurn', args: { backend: 'antigravity', cwd: 'I:\\missing-project', text: 'hi' } }),
    /没有找到对应的项目/,
  );
  await assert.rejects(
    self.antigravityCommand({ action: 'thread.newWithTurn', args: { backend: 'antigravity', projectId: pidBridge, text: 'hi', permissionMode: 'Bogus' } }),
    /没有这个权限模式/,
  );
  await assert.rejects(
    self.antigravityCommand({ action: 'thread.newWithTurn', args: { backend: 'antigravity', projectId: pidBridge, text: 'draft blocked' } }),
    /草稿/,
  );
});

test('Connector routes Antigravity new-task and catalog commands to antigravityCommand', async () => {
  const { Connector } = require('../src/connector');
  const seen = [];
  const fake = Object.create(Connector.prototype);
  fake.antigravityThreads = new Map();
  fake.antigravityCommand = async (payload) => { seen.push(payload.action); return { ok: true, action: payload.action }; };
  for (const payload of [
    { action: 'antigravity.projects.list', args: {} },
    { action: 'antigravity.models.list', args: {} },
    { action: 'thread.newWithTurn', args: { backend: 'antigravity', text: 'hello' } },
  ]) {
    const res = await fake.command(payload, 'phone-1');
    assert.equal(res.ok, true);
  }
  assert.deepEqual(seen, ['antigravity.projects.list', 'antigravity.models.list', 'thread.newWithTurn']);
});

test('Antigravity a step left running far behind the newest one does not pin re-reads to it', (t) => {
  const { DatabaseSync } = ag.loadSqlite();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-ag-stale-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, 'stale.db');
  const db = new DatabaseSync(file);
  db.exec('create table trajectory_metadata_blob(data blob); create table steps(idx int primary key, step_type int, status int, step_payload blob);');
  const sec = Math.floor(Date.now() / 1000) - 3600;
  const insert = db.prepare('insert into steps values(?, ?, ?, ?)');
  insert.run(0, ag.STEP_USER, ag.STATUS_DONE, msg(header(sec), field(19, msg(field(2, '开始')))));
  // Step 10 stays "running" forever; 600 finished steps follow it.
  db.exec('begin');
  for (let idx = 1; idx <= 610; idx++) insert.run(idx, ag.STEP_USER, idx === 10 ? ag.STATUS_RUNNING : ag.STATUS_DONE, msg(header(sec + idx), field(19, msg(field(2, `第${idx}步`)))));
  db.exec('commit');
  db.close();
  const steps = (conversation) => conversation.items.map((item) => Number(String(item.value?.text || '').match(/第(\d+)步/)?.[1])).filter(Number.isFinite);

  const first = ag.readConversation(file, 605, 10);
  assert.ok(steps(first).length > 0);
  assert.ok(Math.min(...steps(first)) >= 605 - 200, `read from ${Math.min(...steps(first))}`);
  // The stale step is out of the window, so it no longer counts as open.
  assert.equal(first.openIdx, null);
  // A recent open step is still read again.
  const recent = ag.readConversation(file, 605, 590);
  assert.equal(Math.min(...steps(recent)), 590);
});

test('Antigravity desktop workbench sends skip idle wait and queue items never duplicate', async (t) => {
  const { self, id } = deliveryFixture(t);
  const meta = self.antigravityThreads.get(id);
  const calls = [];
  self.runAntigravitySend = async (_id, mode, text, opts = {}) => {
    calls.push({ mode, text, idleSeconds: opts.idleSeconds, steerNow: Boolean(opts.steerNow) });
    return { ok: true, reason: 'confirmed', receiptSource: 'window', confirmedAt: Date.now(), queuedInWindow: false, steered: false, queuedItems: [] };
  };

  // Even when meta.running is stale true from a recent reply, a desktop workbench send
  // must NOT wait for 15s keyboard idle and must deliver immediately.
  meta.running = true;
  const res = await self.antigravityCommand({
    action: 'turn.start',
    requestId: 'wb-ag-1',
    args: { threadId: id, text: '立刻发出去', _workbench: true },
  });
  assert.equal(res.accepted, true);
  assert.equal(res.queued, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].idleSeconds, 0);

  // Deduplication: same entry in queue + deliveries + matching window desktopQueued produces 1 row.
  meta.queue = [{ id: 'dup-1', text: '同一句话', createdAt: Date.now(), state: 'pending' }];
  meta.deliveries = [{ id: 'dup-1', text: '同一句话', createdAt: Date.now(), state: 'desktop_queued', queuedAtDesktop: true }];
  meta.desktopQueued = [{ id: 'ag-winq-1', text: '同一句话', createdAt: Date.now(), state: 'desktop_queued', source: 'window' }];
  const items = self.antigravityQueueItems(id);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 'dup-1');
  assert.equal(items[0].state, 'desktop_queued');
});
test('a relay index outage preserves native replies in the local workbench and retries the relay cursor', async (t) => {
  const { methods } = require('../src/backends/antigravity-sync');
  const { WorkbenchApi } = require('../src/workbench-api');
  const { self, id, file, home } = deliveryFixture(t);
  const db = new (ag.loadSqlite().DatabaseSync)(file);
  db.prepare('insert into steps values(?, 15, 3, ?)').run(2, msg(header(100), field(20, field(1, 'native vocabulary list'))));
  db.close();
  const local = [], remote = [];
  self.directHistory = { put: async (_route, body) => local.push(...body.items) };
  self.historyItemFrame = async (_tid, _id, value) => ({ ciphertext: JSON.stringify(value) });
  self.uploadAntigravityItems = methods.uploadAntigravityItems;
  self.putHistoryItems = async (_id, rows) => remote.push(...rows);
  self.uploadAntigravityIndex = async () => { throw Error('502 Bad Gateway'); };
  self.threadBackendId = () => 'antigravity';
  const sync = () => self.syncAntigravityConversation(path.dirname(file), path.basename(file), id);
  const workbench = { connector: self };
  await Promise.all([false, true].map(explicit => WorkbenchApi.prototype.syncLocalThread.call(workbench, id, explicit)));
  assert.equal(local.filter(row => row.id === 'ag-2').length, 1);
  assert.equal(JSON.parse(local.find(row => row.id === 'ag-2').ciphertext).text, 'native vocabulary list');
  await assert.rejects(sync, /502/);
  assert.equal(self.antigravityThreads.get(id).lastIdx, 1);
  assert.equal(local.filter(row => row.id === 'ag-2').length, 1);
  assert.equal(remote.length, 0);
  self.uploadAntigravityIndex = async () => {};
  await sync();
  assert.equal(remote.filter(row => row.id === 'ag-2').length, 1);
  assert.equal(self.antigravityThreads.get(id).lastIdx, 2);
});
