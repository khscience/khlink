'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { reduceQueue } = require('../src/backends/claude-desktop-queue');
const { readDesktopQueue, transcriptItems } = require('../src/backends/claude-desktop');
const { withRequestMarker, encodeClaudeRequestMarker } = require('../src/request-marker');
const withClaudeMarker = (text, id) => text + encodeClaudeRequestMarker(id);

test('an actual user receipt repairs FIFO drift left by an orphan harness notification', () => {
  const state = reduceQueue([], [
    { op: 'enqueue', content: '<task-notification>old</task-notification>', at: 1 },
    { op: 'enqueue', content: '请继续测试', at: 2 },
    { op: 'dequeue', at: 3 },
    { op: 'received', content: '请继续测试', at: 4 },
  ]);
  assert.deepEqual(state.queue, []);
});

test('a dequeue receipt survives incremental reads and keeps an identical queued message', () => {
  const a = reduceQueue([], [
    { op: 'enqueue', content: '请继续', at: 1 },
    { op: 'enqueue', content: '请继续', at: 2 },
    { op: 'dequeue', at: 3 },
  ]);
  const saved = JSON.parse(JSON.stringify(a));
  const b = reduceQueue(saved.queue, [{ op: 'received', content: '请继续', at: 4 }], saved.receipts);
  assert.equal(b.queue.length, 1);
  assert.equal(b.queue[0].createdAt, 2);
  const c = reduceQueue(b.queue, [{ op: 'dequeue', at: 5 }, { op: 'received', content: '请继续', at: 6 }], b.receipts);
  assert.deepEqual(c.queue, []);
});

test('out-of-order older user records cannot consume a later pending message', () => {
  const state = reduceQueue([], [{ op: 'enqueue', content: '稍后运行', at: 20 }, { op: 'received', content: '稍后运行', at: 10 }]);
  assert.equal(state.queue.length, 1);
});

test('identical messages retain distinct request identities through enqueue and removal', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-queue-identity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = '11111111-1111-4111-8111-111111111111';
  const second = '22222222-2222-4222-8222-222222222222';
  const content = id => withClaudeMarker('进展怎么样了', id);
  const timestamp = '2026-10-15T01:00:00Z';
  const file = path.join(dir, 'transcript.jsonl');
  const row = o => JSON.stringify(o) + '\n';
  fs.writeFileSync(file, row({ type: 'queue-operation', operation: 'enqueue', timestamp, content: content(first) }) +
    row({ type: 'queue-operation', operation: 'enqueue', timestamp, content: content(second) }));
  const queued = readDesktopQueue(file).queue;
  assert.deepEqual(queued.map(item => item.requestId), [first, second]);
  assert.deepEqual(queued.map(item => item.text), ['进展怎么样了', '进展怎么样了']);
  assert.notEqual(queued[0].id, queued[1].id);
  fs.appendFileSync(file, row({ type: 'queue-operation', operation: 'remove', timestamp: '2026-10-15T01:00:01Z', content: content(second) }));
  assert.deepEqual(readDesktopQueue(file).queue.map(item => item.requestId), [first]);
  fs.appendFileSync(file, row({ type: 'user', uuid: 'u1', timestamp: '2026-10-15T01:00:02Z', message: { content: content(first) } }));
  assert.deepEqual(readDesktopQueue(file).queue, []);
});

test('receipt for a different marked message does not consume an identical queue entry', () => {
  const state = reduceQueue([], [
    { op: 'enqueue', content: '请继续', requestId: 'a', at: 1 },
    { op: 'enqueue', content: '请继续', requestId: 'b', at: 2 },
    { op: 'received', content: '请继续', requestId: 'b', at: 3 },
  ]);
  assert.deepEqual(state.queue.map(item => item.requestId), ['a']);
});

test('transcript and rebuilt queue expose clean text and the same request identity', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-queue-transcript-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'transcript.jsonl');
  const requestId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const content = '<system-reminder>内部提示</system-reminder>\n' + withClaudeMarker('检查进展', requestId);
  const timestamp = '2026-10-15T01:00:00Z';
  const enqueue = JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp, content });
  fs.writeFileSync(file, enqueue + '\n');
  const state = {};
  transcriptItems([enqueue], 0, state);
  assert.equal(state.queueOps[0].requestId, requestId);
  assert.equal(state.queueOps[0].content, '检查进展');
  assert.equal(readDesktopQueue(file).queue[0].requestId, requestId);
  const user = JSON.stringify({ type: 'user', uuid: 'u1', timestamp, message: { content } });
  const [item] = transcriptItems([user]);
  assert.equal(item.text, '检查进展');
  assert.equal(item.requestId, requestId);
});

test('a marked image-only submission is a visible queue item and is removed by its receipt', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-queue-image-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'transcript.jsonl');
  const requestId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const content = withClaudeMarker('', requestId);
  const row = o => JSON.stringify(o) + '\n';
  fs.writeFileSync(file, row({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-10-15T01:00:00Z', content }));
  const pending = readDesktopQueue(file).queue;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].text, '');
  assert.equal(pending[0].requestId, requestId);
  assert.ok(!pending[0].internal);
  fs.appendFileSync(file, row({ type: 'user', timestamp: '2026-10-15T01:00:01Z', message: { content } }));
  assert.deepEqual(readDesktopQueue(file).queue, []);
});

test('legacy Codex marker and damaged Claude trial marker remain readable', () => {
  const requestId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const timestamp = '2026-10-15T01:00:00Z';
  const valid = withRequestMarker('老消息', requestId);
  const damaged = valid.replace(/\u200b/g, '');
  const row = content => JSON.stringify({ type:'user', uuid:content === valid ? 'old' : 'damaged', timestamp, message:{content} });
  const [old] = transcriptItems([row(valid)]);
  const [broken] = transcriptItems([row(damaged)]);
  assert.equal(old.requestId, requestId);
  assert.equal(old.text, '老消息');
  assert.equal(broken.requestId, undefined);
  assert.equal(broken.text, '老消息');
});

test('queue-only rebuild stops at the committed byte offset and ignores interrupted markers', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-queue-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test-transcript.jsonl');
  const row = o => JSON.stringify(o) + '\n';
  fs.writeFileSync(file, row({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-10-15T01:00:00Z', content: '保留待发消息' }));
  const offset = fs.statSync(file).size;
  fs.appendFileSync(file, row({ type: 'user', timestamp: '2026-10-15T01:00:01Z', message: { content: '[Request interrupted by user]' } }));
  assert.equal(readDesktopQueue(file).queue.length, 1);
  fs.appendFileSync(file, row({ type: 'user', timestamp: '2026-10-15T01:00:02Z', message: { content: '保留待发消息' } }));
  assert.equal(readDesktopQueue(file, offset).queue.length, 1);
  assert.equal(readDesktopQueue(file).queue.length, 0);
});
