'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WorkbenchApi, parseDispatch } = require('../src/workbench-api');

const members = [
  { threadId: 'lead', name: '小白', role: '主管', backend: 'codex' },
  { threadId: 'worker', name: '小张', role: '实现工程师', backend: 'codex' },
  { threadId: 'reader', name: '小林', role: '实现工程师', backend: 'codex' },
];

function workbench() {
  const wb = new WorkbenchApi({ config: {} });
  wb.writeCollabDoc = async () => {};
  wb.teamworkNotes = async () => new Map();
  return wb;
}

test('an unknown or abbreviated supervisor addressee never selects a similarly named member', () => {
  const input = '【派给 @小张二号】整理结果\n【派给 @实现工程师】复核\n【派给 @小林（Codex）】写总结';
  assert.deepEqual(parseDispatch(input, members).map(x => x.toThreadId), [null, null, 'reader']);
});

test('multiple approved tasks for one member form one delivery and one report', async () => {
  const wb = workbench();
  const group = wb.createGroup({ name: '校对', mode: 'supervisor', supervisorId: 'lead', members });
  const sent = [];
  wb.dispatchCommand = async command => { sent.push(command); return {result:{accepted:true}}; };
  const items = parseDispatch('【派给 @小张】检查标题\n【派给 @小林】整理目录\n【派给 @小张】核对页码', members);
  const card = wb.addCard(group, { type: 'dispatch', fromThreadId: 'lead', items }, 'dispatch');
  const result = await wb.resolveRelaySuggestion(group.id, card.id, { approve: true });
  assert.deepEqual(sent.map(c => c.threadId).sort(), ['reader', 'worker']);
  assert.match(sent.find(c => c.threadId === 'worker').args.text, /检查标题[\s\S]*核对页码/);
  assert.doesNotMatch(sent.find(c => c.threadId === 'reader').args.text, /核对页码/);
  assert.equal(result.results.length, 2);
  await wb.onSupervisorTurn(group, members[1], '标题和页码已核对');
  assert.equal(group.pendingRelays.length, 0);
  await wb.onSupervisorTurn(group, members[2], '目录已整理');
  assert.deepEqual(group.pendingRelays[0].items.map(x => x.fromThreadId), ['worker','reader']);
});

test('group send keeps the original receipt when a submitted recipient is removed', async () => {
  const wb = workbench();
  const group = wb.createGroup({ name: '并行', mode: 'teamwork', members });
  const started = Promise.withResolvers();
  const receipt = Promise.withResolvers();
  let submissions = 0;
  wb.dispatchCommand = () => { submissions++; started.resolve(); return receipt.promise; };
  const delivery = wb.sendToGroup(group.id, { targetThreadIds: ['worker'], text: '核对页码' });
  await started.promise;
  wb.updateGroup(group.id, { members: [members[0], members[2]] });
  receipt.resolve({result:{accepted:true}});
  const response = await delivery;
  assert.equal(submissions, 1);
  assert.equal(response.results[0].threadId, 'worker');
  assert.equal(response.results[0].ok, true);
  assert.match(group.log.at(-1).text, /小张/);
});

test('removing a summary recipient or its group releases only that pending handoff', async () => {
  const wb = workbench();
  wb.dispatchCommand = async () => ({result:{accepted:true}});
  const first = wb.createGroup({ name: '一组', members });
  const second = wb.createGroup({ name: '二组', members });
  const summary = { fromThreadId: 'worker', toThreadId: 'lead' };
  await wb.requestHandoffSummary(first.id, summary);
  await wb.requestHandoffSummary(second.id, {fromThreadId:'reader',toThreadId:'lead'});
  wb.updateGroup(first.id, { members: members.slice(1) });
  assert.equal(wb.pendingSummaries.has('worker'), false);
  await wb.requestHandoffSummary(second.id, summary);
  wb.deleteGroup(first.id);
  assert.equal(wb.pendingSummaries.size, 2);
  wb.rounds.set(second.id, {round:1});
  wb.deleteGroup(second.id);
  assert.equal(wb.pendingSummaries.size, 0);
  assert.equal(wb.rounds.size, 0);
});

test('closing an uncertain queue notice survives reopening and preserves the actual delivery', async t => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'khl-group-notice-'));
  t.after(() => fs.rmSync(configDir, { recursive: true, force: true }));
  const entries = ['worker', 'reader'].map(threadId => ({ threadId, id: 'same', text: '核对结果', state: 'uncertain' }));
  const connector = { config: {}, phoneQueueItems: () => entries, command: () => assert.fail('A dismissal must not dispatch') };
  const create = () => new WorkbenchApi(connector, {configDir});
  let wb = create();
  const close = (threadId) => wb.dispatchCommand({ action: 'workbench.queue.dismissUncertain', threadId, args: { id: 'same' } });
  assert.equal((await close('absent')).result.missing, true);
  assert.equal((await close('worker')).result.dismissed, true);
  assert.equal((await close('worker')).result.dismissed, true);
  assert.equal(wb.events.filter(e => e.type === 'followup.noticeDismissed').length, 1);
  wb = create();
  assert.equal(wb.queueItemsForThread('worker').length, 0);
  assert.equal(wb.queueItemsForThread('reader').length, 1);
  assert.deepEqual(entries.map(e => e.state), ['uncertain','uncertain']);
  entries[0].state = 'failed';
  assert.equal((await close('worker')).result.dismissed, false);
  assert.equal(wb.queueItemsForThread('worker')[0].state, 'failed');
  entries[0].state = 'started';
  assert.equal(wb.queueItemsForThread('worker').length, 0);
});

test('group queue formats a question reply for display and retains the original payload for delivery', () => {
  const threadId = 'worker';
  const answer = {questionItemId: JSON.stringify(['request_user_input_async', 'tea', 0]), question: '选哪杯茶？', answer: '茉莉花茶'};
  const text = '<send_user_message_question_reply>\n' + JSON.stringify([answer]) + '\n</send_user_message_question_reply>';
  const wb = new WorkbenchApi({config:{}, phoneQueueItems: () => [{id:'tea', threadId, state:'failed', text}]});
  const [item] = wb.queueItemsForThread(threadId);
  assert.equal(item.displayText, '回答：茉莉花茶');
  assert.equal(item.text, text);
});

test('deleting a group while delivery is in flight keeps the receipt without a late group log', async () => {
  const wb = workbench();
  const group = wb.createGroup({ name: '临时群', mode: 'teamwork', members });
  const started = Promise.withResolvers(), receipt = Promise.withResolvers();
  wb.dispatchCommand = () => { started.resolve(); return receipt.promise; };
  const delivery = wb.sendToGroup(group.id, { targetThreadIds: ['worker'], text: '核对页码' });
  await started.promise;
  wb.deleteGroup(group.id);
  receipt.resolve({result:{accepted:true}});
  const response = await delivery;
  assert.equal(response.results[0].ok, true);
  assert.equal(group.log.length, 1);
  assert.ok(!wb.events.some(e => e.payload?.action === 'log'));
});
