const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Connector } = require('../src/connector');
const { SendReceipts } = require('../src/send-receipts');

const threadId = '00000000-0000-4000-8000-000000000001';
function answer(index, value = 'yes', call = 'call1') {
  return { questionItemId: JSON.stringify(['request_user_input_async', call, index]), question: 'question ' + index, answer: value };
}
function envelope(...rows) {
  return '<send_user_message_question_reply>\n' + JSON.stringify(rows) + '\n</send_user_message_question_reply>';
}
function user(text, at = Date.now() + 1000) {
  return { type: 'response_item', timestamp: new Date(at).toISOString(), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } };
}
function setup() {
  const c = Object.create(Connector.prototype);
  c.followups = { get: () => null };
  c.sendReceipts = new SendReceipts();
  const events = [];
  c.emit = (...args) => events.push(args);
  c.log = message => { if (message instanceof Error) throw message; };
  function fail(id, text, thread = threadId, backend = 'codex') {
    c.sendReceipts.begin(id, backend, { text, threadId: thread });
    return c.sendReceipts.update(id, { state: 'failed' });
  }
  return { c, events, fail };
}

test('closing a receipt-only failure is durable, scoped and safe against replay', async () => {
  const { c, fail, events } = setup();
  const row = fail('id', 'original'), other = fail('other', 'original');
  await assert.rejects(c.cancelFollowup(row.id, 'phone', 'other-thread'));
  assert.equal(row.state, 'failed');
  assert.equal((await c.cancelFollowup(row.id, 'phone', threadId)).dismissed, true);
  assert.equal((await c.cancelFollowup(row.id, 'phone', threadId)).cancelled, true);
  assert.equal(row.state, 'cancelled');
  assert.deepEqual(c.sendReceipts.visible(threadId).map(r => r.id), [other.id]);
  const replay = await c.receiveCodexSend({ action: 'turn.start', requestId: row.id, args: { threadId, text: 'original' } }, 'phone');
  assert.equal(replay.cancelled, true);
  assert.equal(replay.accepted, false);
  assert.equal(events.length, 1);
});

test('only real user answers to every question in the same thread retire a failed reply', () => {
  const { c, fail, events } = setup();
  const row = fail('id', envelope(answer(0), answer(1)));
  const unrelated = fail('other', 'ordinary message'), unresolved = fail('unknown', envelope(answer(0)), threadId, 'claude');
  for (const record of [user(envelope(answer(0)), row.createdAt - 10), user('quote: ' + envelope(answer(0))),
    user(envelope(answer(0, 'yes', 'other'))), { ...user(''), payload: { role: 'assistant', type: 'message', content: [{ text: envelope(answer(0)) }] } }]) {
    c.retireAnsweredFailures(threadId, record);
  }
  c.retireAnsweredFailures('other-thread', user(envelope(answer(0))));
  assert.equal(row.resolvedQuestionIds, undefined);
  c.retireAnsweredFailures(threadId, user(envelope(answer(0, 'different answer'))));
  assert.equal(row.state, 'failed');
  c.retireAnsweredFailures(threadId, user(envelope(answer(1))));
  c.retireAnsweredFailures(threadId, user(envelope(answer(1))));
  assert.deepEqual([row.state, unrelated.state, unresolved.state], ['cancelled', 'failed', 'failed']);
  assert.equal(events.length, 1);
});

test('an accepted desktop answer arriving during a send wins over a late failure', async () => {
  for (const failure of ['exception', 'result', 'event']) {
    const { c, events } = setup();
    const text = envelope(answer(0));
    c.send = (...args) => events.push(args);
    c.emit = Connector.prototype.emit;
    c.command = async () => {
      c.retireAnsweredFailures(threadId, user(envelope(answer(0, 'answered in Codex'))));
      if (failure === 'exception') throw Object.assign(new Error('未送达'), { delivery: 'not_sent' });
      if (failure === 'event') c.emit('followup.failed', threadId, { id: 'id', state: 'failed' });
      return { failed: true };
    };
    const result = await c.receiveCodexSend({ action: 'turn.start', requestId: 'id', args: { threadId, text } }, 'phone');
    assert.equal(result.cancelled, true);
    assert.equal(result.accepted, false);
    assert.equal(c.sendReceipts.visible(threadId).length, 0);
    assert.deepEqual(events.map(([kind]) => kind), ['followup.cancelled']);
  }
});

test('a proven Codex submission wins over a delayed send error, queued update or failed queue snapshot', async () => {
  for (const outcome of ['exception', 'failure', 'queued', 'uncertain']) {
    const { c, events } = setup();
    const args = { threadId, text: '继续执行' };
    const stale = { id: 'id', ...args, state: 'failed', createdAt: 1 };
    c.send = (...event) => events.push(event);
    c.emit = Connector.prototype.emit;
    c.allFollowupItems = () => [stale];
    c.claudeQueueItems = () => [];
    c.command = async () => {
      c.emit('followup.started', threadId, { id: 'id', state: 'started' });
      c.emit('followup.queued', threadId, { id: 'id', state: 'pending' });
      c.emit('followup.failed', threadId, stale);
      if (outcome === 'exception') throw new Error('回执超时');
      if (outcome === 'failure') return { failed: true, item: stale };
      return { [outcome]: true };
    };
    const payload = { action: 'turn.start', requestId: 'id', args };
    const result = await c.receiveCodexSend(payload, 'phone');
    assert.equal(result.accepted, true, outcome);
    assert.equal(result.item.state, 'started');
    assert.deepEqual(events.map(([kind]) => kind), ['followup.started']);
    assert.deepEqual(c.phoneQueueItems(threadId), []);
    assert.equal((await c.receiveCodexSend(payload, 'phone')).accepted, true);
    assert.equal(events.length, 1);
  }
});

test('reconnecting a phone only dismisses a still-failed receipt in the original conversation', async () => {
  const { c, fail, events } = setup();
  const args = { threadId, id: 'id' };
  const close = (override = {}) => c.command({ action: 'followup.dismissFailed', args: { ...args, ...override } }, 'phone');
  const row = fail('id', '继续执行');
  assert.equal((await close({threadId: 'other'})).dismissed, false);
  assert.equal(row.state, 'failed');
  c.followups.get = () => ({ id: 'id', threadId, state: 'pending' });
  assert.equal((await close()).dismissed, false);
  c.followups.get = () => null;
  assert.equal((await close()).dismissed, true);
  assert.equal((await close()).dismissed, true);
  assert.equal(events.length, 1);
  for (const state of ['uncertain', 'started', 'desktop_queued']) {
    const id = state;
    fail(id, '其他消息');
    c.sendReceipts.update(id, {state});
    assert.equal((await close({id})).dismissed, false);
    assert.equal(c.sendReceipts.get(id).state, state);
  }
});

test('a pending answer can still be delivered or remain uncertain', async () => {
  for (const outcome of ['started', 'uncertain']) {
    const { c, events } = setup();
    const text = envelope(answer(0));
    c.command = async () => {
      c.retireAnsweredFailures(threadId, user(text));
      return outcome === 'started' ? { accepted: true } : { uncertain: true };
    };
    await c.receiveCodexSend({ action: 'turn.start', requestId: 'id', args: { threadId, text } }, 'phone');
    assert.equal(c.sendReceipts.get('id').state, outcome);
    assert.deepEqual(events, []);
  }
});

test('restart recovery finds an older answer, then resumes after the last complete line', async t => {
  const { c, fail, events } = setup();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'khlink-reply-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, threadId + '.jsonl');
  c.rolloutFilesByThread = new Map([[threadId, file]]);
  const a = fail('a', envelope(answer(0)));
  const b = fail('b', envelope(answer(0, 'yes', 'call2')));
  await fs.writeFile(file, [JSON.stringify(user(envelope(answer(0)))),JSON.stringify(user('later message')), ''].join('\n'));
  await c.recoverFailedCodexAnswers();
  assert.equal(a.state, 'cancelled');
  assert.equal(b.state, 'failed');
  assert.equal(b.answerHistoryCursor.size, (await fs.stat(file)).size);
  assert.equal(c.sendReceipts.visible()[0].answerHistoryCursor, undefined);
  await fs.appendFile(file, JSON.stringify(user(envelope(answer(0, 'no', 'call2')))).slice(0,-1));
  await c.recoverFailedCodexAnswers();
  assert.equal(b.state, 'failed');
  await fs.appendFile(file, '}\n');
  await c.recoverFailedCodexAnswers();
  assert.equal(b.state, 'cancelled');
  assert.equal(events.length, 2);
});

