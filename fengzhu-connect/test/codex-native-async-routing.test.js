'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Connector, rolloutItem } = require('../src/connector');
const { stripRequestMarker } = require('../src/request-marker');
const { FollowupStore } = require('../src/followup-store');

const id = JSON.stringify(['request_user_input_async', 'call-drink', 0]);
const reply = `<send_user_message_question_reply>\n${JSON.stringify([{ questionItemId: id, question: '喝什么？', answer: '咖啡' }])}\n</send_user_message_question_reply>`;
const now = () => new Date().toISOString();
const record = (type, payload) => JSON.stringify({ timestamp: now(), type, payload }) + '\n';
const userRecord = text => record('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-native-routing-'));
  const file = path.join(dir, 'rollout.jsonl');
  t.after(() => { fs.unlinkSync(file); fs.rmdirSync(dir); });
  fs.writeFileSync(file, record('event_msg', { type: 'task_started', turn_id: 'turn-a' }) +
    record('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: 'call-drink',
      arguments: JSON.stringify({ questions: [{ question: '喝什么？', options: [{ label: '茶' }, { label: '咖啡' }] }] }) }));
  const self = Object.create(Connector.prototype);
  self.followups = Object.create(FollowupStore.prototype);
  self.followups.items = [{ id: 'm1', requestId: 'm1', threadId: 'thread-a', title: '测试饮品', text: reply, displayText: reply,
    mode: 'queue', state: 'pending', steerRequested: true, createdAt: Date.now(), attachments: [] }];
  self.followups.save = () => true;
  self.events = []; self.emit = (kind, thread, value) => self.events.push({ kind, value }); self.log = () => {};
  self.nativeAsyncReceiptChecks = 0;
  self.codexQuestionThreadInfo = () => ({ title: '测试饮品', file });
  self.noteMatchedRolloutFollowupStarted = () => {};
  self.threadState = new Map(); self.desktopStatuses = new Map(); self.desktopActiveThreads = new Set();
  self.threadOwner = () => ({ owner: 'desktop' }); self.isBridgeOwnedThread = () => false;
  self.confirmCodexHostThread = async () => false; self.markDesktopThread = () => {};
  self.desktopAdapter = { probe: async () => ({ code: 'task_active' }) };
  self.probeDesktopThread = async () => ({ code: 'task_active' });
  self.codex = { request: async () => assert.fail('native answer must not enter the protocol queue') };
  self.codexDesktopSteer = { steer: async () => assert.fail('native answer must not enter the ordinary composer') };
  return { self, file };
}

test('Desktop-owned async reply is submitted by the native question control and confirmed by the raw record', async t => {
  const { self, file } = fixture(t); let calls = 0;
  self.codexDesktopAnswer = { answer: async value => {
    calls++; assert.equal(value.asynchronous, true); assert.equal(value.answer.value, '咖啡');
    fs.appendFileSync(file, userRecord(reply)); return { code: 'invoked', delivery: 'confirmed' };
  } };
  const result = await self.dispatchFollowup(self.followups.get('m1'));
  assert.equal(result.state, 'started'); assert.equal(calls, 1);
  assert.equal(self.events.filter(e => e.kind === 'steer.accepted').length, 1);
  assert.equal(self.followups.matchStarted('thread-a', reply), null, 'generic text reconciliation cannot consume a native receipt');
  self.reconcileStartedFollowups('thread-a', file);
  assert.equal(self.followups.get('m1'), undefined);
});

test('an escaped lookalike or missing receipt stays uncertain and is never resent; a late raw receipt resolves it', async t => {
  const { self, file } = fixture(t); let calls = 0;
  self.codexDesktopAnswer = { answer: async () => {
    calls++; const escaped = reply.replace(/\\/g, '\\\\').replace(/</g, '\\<').replace(/\n/g, '\\\n');
    fs.appendFileSync(file, userRecord(escaped)); return { code: 'invoked', delivery: 'confirmed' };
  } };
  const result = await self.dispatchFollowup(self.followups.get('m1'));
  assert.equal(result.state, 'uncertain');
  self.trackCodexWaiting('thread-a', JSON.parse(userRecord(reply)), file);
  assert.equal(self.followups.get('m1').state, 'uncertain'); assert.equal(calls, 1);
  fs.appendFileSync(file, userRecord(reply));
  self.trackCodexWaiting('thread-a', JSON.parse(userRecord(reply)), file);
  self.trackCodexWaiting('thread-a', JSON.parse(userRecord(reply)), file);
  assert.equal(self.followups.get('m1'), undefined);
  assert.equal(self.events.filter(e => e.kind === 'followup.started').length, 1);
  assert.equal(self.events.find(e => e.kind === 'followup.started').value.state, 'started');
  assert.equal(calls, 1);
});

// Codex Desktop 26.1117 removes the panel at task_complete (2026-11-26).
test('after its own turn completes, the answer is sent as a plain message through the window', async t => {
  const { self, file } = fixture(t); const sent = [];
  self.followups.items[0].requestId = 'f5614da6-3245-452d-882e-e25c39b1ea05';
  fs.appendFileSync(file, record('event_msg', { type: 'task_complete', turn_id: 'turn-a' }));
  self.codexDesktopAnswer = { answer: async () => assert.fail('the panel is gone after completion') };
  self.codexDesktopSteer = { steer: async value => {
    sent.push(value); assert.equal(value.mode, 'queue'); assert.equal(value.title, '测试饮品');
    assert.equal(value.canSubmit(), true);
    return { code: 'sent', delivery: 'confirmed' };
  } };
  const result = await self.dispatchFollowup(self.followups.get('m1'));
  assert.equal(result.state, 'started'); assert.equal(sent.length, 1);
  assert.match(sent[0].text, /^咖啡/); assert.doesNotMatch(sent[0].text, /send_user_message_question_reply/);
  assert.equal(self.followups.get('m1').displayText, reply, 'the phone still reads the receipt as this answer');
  // The history shows the sent message as the answer to this question.
  // The history shows it exactly as the phone's reply, so the phone matches it.
  const message = { type: 'event_msg', payload: { type: 'user_message', message: sent[0].text } };
  assert.equal(rolloutItem(message, self.asyncQuestionTitleLookup(file)).text, reply);
  self.asyncQuestionTitles.clear(); // after a restart the title is read from the rollout
  assert.equal(rolloutItem(message, self.asyncQuestionTitleLookup(file)).text, reply);
  const item = rolloutItem(message);
  assert.equal(item.type, 'userMessage');
  const rows = JSON.parse(item.text.replace(/^<send_user_message_question_reply>\n|\n<\/send_user_message_question_reply>$/g, ''));
  assert.deepEqual(rows, [{ questionItemId: id, question: '', answer: '咖啡' }]);
  assert.equal(stripRequestMarker(sent[0].text), '咖啡');
  assert.equal(self.followups.get('m1').nativeAsync, false);
  assert.equal(self.events.filter(e => e.kind === 'followup.started').length, 1);
});

test('a turn that completes while the panel is searched for falls back to a plain message', async t => {
  const { self, file } = fixture(t); let calls = 0; const sent = [];
  self.codexDesktopAnswer = { answer: async () => {
    calls++; fs.appendFileSync(file, record('event_msg', { type: 'task_complete', turn_id: 'turn-a' }));
    return { code: 'timeout', delivery: 'not_sent' };
  } };
  self.codexDesktopSteer = { steer: async value => { sent.push(value); return { code: 'sent', delivery: 'confirmed' }; } };
  const result = await self.dispatchFollowup(self.followups.get('m1'));
  assert.equal(calls, 1); assert.equal(sent.length, 1);
  assert.equal(result.state, 'started');
});

test('a plain-message answer that was not sent fails without retry and keeps the choice', async t => {
  const { self, file } = fixture(t);
  fs.appendFileSync(file, record('event_msg', { type: 'task_complete', turn_id: 'turn-a' }));
  self.codexDesktopSteer = { steer: async () => ({ code: 'composer_not_found', delivery: 'not_sent' }) };
  const result = await self.dispatchFollowup(self.followups.get('m1'));
  assert.equal(result.state, 'failed'); assert.equal(result.displayText, reply);
  assert.match(result.reason, /收起/);
});

test('a question from a previous turn cannot be submitted after the next turn completes', async t => {
  const { self, file } = fixture(t); let calls = 0;
  self.codexDesktopAnswer = { answer: async () => { calls++; return { delivery: 'not_sent' }; } };
  fs.appendFileSync(file, record('event_msg', { type: 'task_complete', turn_id: 'turn-a' }) +
    record('event_msg', { type: 'task_started', turn_id: 'turn-b' }) +
    record('event_msg', { type: 'task_complete', turn_id: 'turn-b' }));
  const result = await self.dispatchFollowup(self.followups.get('m1'));
  assert.equal(result.state, 'failed'); assert.equal(calls, 0);
  assert.match(result.reason, /选项/);
});

test('an incomplete multi-question group fails without skipping any question', async t => {
  const { self, file } = fixture(t); let calls = 0;
  fs.appendFileSync(file, record('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: 'call-drink',
    arguments: JSON.stringify({ questions: [
      { question: '喝什么？', options: [{ label: '茶' }, { label: '咖啡' }] },
      { question: '何时？', options: [{ label: '现在' }, { label: '稍后' }] },
    ] }) }));
  self.codexDesktopAnswer = { answer: async () => { calls++; } };
  const result = await self.dispatchFollowup(self.followups.get('m1'));
  assert.equal(result.state, 'failed'); assert.match(result.reason, /选项/); assert.equal(calls, 0);
});

test('a full multi-question group uses one native control invocation and one complete receipt', async t => {
  const { self, file } = fixture(t);
  const id2 = JSON.stringify(['request_user_input_async', 'call-drink', 1]);
  const grouped = `<send_user_message_question_reply>\n${JSON.stringify([
    { questionItemId: id, question: '喝什么？', answer: '咖啡' },
    { questionItemId: id2, question: '何时？', answer: '一会儿' },
  ])}\n</send_user_message_question_reply>`;
  const item = self.followups.get('m1'); item.text = grouped; item.displayText = grouped;
  fs.appendFileSync(file, record('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: 'call-drink',
    arguments: JSON.stringify({ questions: [
      { question: '喝什么？', options: [{ label: '茶' }, { label: '咖啡' }] },
      { question: '何时？', options: [{ label: '现在' }, { label: '稍后' }] },
    ] }) }));
  let calls = 0;
  self.codexDesktopAnswer = { answer: async value => {
    calls++; assert.equal(value.questions.length, 2); assert.deepEqual(value.answers.map(a => a.value), ['咖啡', '一会儿']);
    fs.appendFileSync(file, userRecord(grouped)); return { code: 'invoked', delivery: 'confirmed' };
  } };
  const result = await self.dispatchFollowup(item);
  assert.equal(result.state, 'started'); assert.equal(calls, 1);
  self.reconcileStartedFollowups('thread-a', file);
  assert.equal(self.followups.get('m1'), undefined);
});

test('a definite unavailable native control preserves the choice without automatic retry', async t => {
  const { self } = fixture(t);
  self.codexDesktopAnswer = { answer: async () => ({ code: 'question_unavailable', delivery: 'not_sent',
    message: 'title=True visibleQuestions=0 allQuestions=0 visibleRadios=0 allRadios=0' }) };
  const result = await self.dispatchFollowup(self.followups.get('m1'));
  assert.equal(result.state, 'failed'); assert.equal(result.nextRetryAt, null);
  assert.match(result.reason, /手机输入框里用文字回复/);
  assert.equal(self.events.some(e => e.kind === 'steer.accepted'), false);
});

test('racing answers to one question invoke the native control at most once', async t => {
  const { self, file } = fixture(t); let calls = 0;
  const first = self.followups.get('m1');
  const second = { ...first, id: 'm2', requestId: 'm2' };
  self.followups.add(second);
  self.codexDesktopAnswer = { answer: async () => {
    calls++; fs.appendFileSync(file, userRecord(reply)); return { code: 'invoked', delivery: 'confirmed' };
  } };
  const results = await Promise.all([
    self.withCodexDesktopWindowLock(() => self.answerNativeAsyncFollowup(first, 'phone', { retainReceipt: true })),
    self.withCodexDesktopWindowLock(() => self.answerNativeAsyncFollowup(second, 'phone', { retainReceipt: true })),
  ]);
  assert.equal(calls, 1); assert.equal(results[0].accepted, true); assert.equal(results[1].failed, true);
  assert.equal(self.events.filter(e => e.kind === 'steer.accepted').length, 1);
});

test('an older queued question answer is removed from the protocol queue before using the native control', async t => {
  const { self, file } = fixture(t); const item = self.followups.get('m1');
  Object.assign(item, { state: 'desktop_queued', queueTransport: 'codex', codexQueueId: 'old-row' });
  const calls = [];
  self.codex.request = async (method, args) => { calls.push([method, args.queuedSubmissionId]); return { deleted: true }; };
  self.codexDesktopAnswer = { answer: async () => {
    fs.appendFileSync(file, userRecord(reply)); return { code: 'invoked', delivery: 'confirmed' };
  } };
  const result = await self.steerCodexQueueThroughWindow(item, 'phone', { retainReceipt: true });
  assert.equal(result.accepted, true); assert.deepEqual(calls, [['thread/queue/delete', 'old-row']]);
});

test('all skipped: verify native dismissal, deduplicate retry, send no user message', async t => {
  const { self } = fixture(t);
  let calls = 0;
  self.codexDesktopAnswer = { answer: async input => {
    calls++; assert.equal(input.answer.skip, true); assert.equal(input.answer.value, undefined);
    return { code: 'skipped', delivery: 'confirmed' };
  } };
  const rows = [{ id, question: '喝什么？', skip: true }];
  assert.deepEqual(await self.submitSkippedQuestions('thread-a', rows), { skipped: [id] });
  assert.deepEqual(await self.submitSkippedQuestions('thread-a', rows), { skipped: [id] });
  assert.equal(calls, 1);
  assert.equal(self.events.filter(x => x.kind === 'codex.question.skipped').length, 1);
});

test('mixed group omits skipped rows from the native reply, including leading skips', async t => {
  const { self, file } = fixture(t);
  const call = 'call-mixed', titles = ['留空吗？','喝什么？','最后一题？'];
  fs.appendFileSync(file, record('event_msg', { type: 'task_started', turn_id: 'turn-mixed' }) +
    record('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: call,
      arguments: JSON.stringify({ questions: titles.map(title => ({ title })) }) }));
  const rows = titles.map((question, i) => ({ id: JSON.stringify(['request_user_input_async',call,i]), question,
    ...(i === 1 ? { answer: '热水' } : { skip: true }) }));
  self.codexDesktopAnswer = { answer: async input => {
    assert.deepEqual(input.answers.map(a => a.skip === true), [true,false,true]);
    const actual = [{ questionItemId: rows[1].id, question: rows[1].question, answer: '热水' }];
    fs.appendFileSync(file, userRecord('<send_user_message_question_reply>\n'+JSON.stringify(actual)+'\n</send_user_message_question_reply>'));
    return { code: 'skipped', delivery: 'confirmed' };
  } };
  assert.deepEqual(await self.submitSkippedQuestions('thread-a', rows), { skipped: [rows[0].id,rows[2].id] });
});

test('stale, unavailable, and ambiguous skip do not mark the phone question skipped', async t => {
  const { self } = fixture(t);
  let calls = 0;
  self.codexDesktopAnswer = { answer: async () => { calls++; return { code: 'draft_present', delivery: 'not_sent' }; } };
  await assert.rejects(self.submitSkippedQuestions('thread-a', [{ id, question: '旧题', skip: true }]));
  assert.equal(calls, 0);
  const rows = [{ id, question: '喝什么？', skip: true }];
  await assert.rejects(self.submitSkippedQuestions('thread-a', rows));
  self.codexDesktopAnswer.answer = async () => { calls++; return { code: 'delivery_uncertain', delivery: 'uncertain' }; };
  await assert.rejects(self.submitSkippedQuestions('thread-a', rows));
  await assert.rejects(self.submitSkippedQuestions('thread-a', rows));
  assert.equal(calls, 2);
  assert.ok(!self.events.some(x => x.kind === 'codex.question.skipped'));
});
