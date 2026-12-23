'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WorkbenchApi } = require('../src/workbench-api');

const members = [
  {threadId: 'lead', name: '小白', role: '主管', backend: 'codex'},
  {threadId: 'worker', name: '小张', role: '校对', backend: 'codex'},
  {threadId: 'reader', name: '小林', role: '校对', backend: 'codex'},
];

function fixture() {
  const commands = [];
  const history = new Map();
  const connector = {config: {}, command: async p => {
    commands.push(p);
    return {accepted: true, queued: true};
  }};
  const wb = new WorkbenchApi(connector);
  wb.writeCollabDoc = async () => {};
  wb.readLocalItems = async id => ({items: history.get(id) || []});
  wb.readLocalThreads = async () => [];
  const group = wb.createGroup({name: '校对组', mode: 'supervisor', supervisorId: 'lead', members});
  const card = (ids) => wb.addCard(group, {type: 'dispatch', fromThreadId: 'lead', items: ids.map(id => ({
    toThreadId: id, text: '核对标题'
  }))}, 'dispatch');
  const approve = proposal => wb.resolveRelaySuggestion(group.id, proposal.id, {approve: true});
  const finish = (id, ...items) => {
    history.set(id, items);
    return wb.maybeTriggerAutoRelay(id);
  };
  return {wb, group, commands, card, approve, finish, history};
}

const user = (text, requestId) => ({type: 'userMessage', text, createdAt: Date.now(), raw: {requestId}});
const answer = text => ({type: 'agentMessage', text, status: 'completed'});

test('a queued assignment ignores both an earlier turn and an earlier response while its own reply has not arrived', async () => {
  const {group, commands, card, approve, finish} = fixture();
  await approve(card(['worker']));
  await finish('worker', user('前一项：整理目录'), answer('目录已整理'));
  assert.equal(group.pendingRelays.length, 0);
  const assignment = user(commands[0].args.text, commands[0].requestId);
  await finish('worker', user('前一项：整理目录'), answer('目录已整理'), assignment);
  assert.equal(group.pendingRelays.length, 0);
  await finish('worker', assignment, answer('本轮标题已核对'), user('顺便核对排版'), answer('排版也已完成'));
  assert.deepEqual(group.pendingRelays[0].items.map(x => x.text), ['本轮标题已核对']);
});

test('request identity keeps simultaneous tasks from different groups separate', async () => {
  const {wb, group, commands, card, approve, finish} = fixture();
  const other = wb.createGroup({name: '另一个群', mode: 'supervisor', supervisorId: 'lead', members});
  await approve(card(['worker']));
  const next = {type: 'dispatch', fromThreadId: 'lead', items: [{toThreadId: 'worker', text: '另一个群的任务'}]};
  await wb.resolveRelaySuggestion(other.id, wb.addCard(other, next).id, {approve: true});
  await finish('worker', user(commands[0].args.text, commands[0].requestId), answer('原群已完成'));
  assert.equal(group.pendingRelays[0].items[0].text, '原群已完成');
  assert.equal(other.pendingRelays.length, 0);
});

test('cancelling one queued assignment lets the remaining members report', async () => {
  const {wb, group, commands, card, approve, finish} = fixture();
  await approve(card(['worker','reader']));
  const [worker, reader] = ['worker','reader'].map(id => commands.find(c => c.threadId === id));
  await finish('worker', user(worker.args.text), answer('已核对标题'));
  wb.onConnectorEmit('followup.cancelled', 'worker', {id: reader.requestId});
  assert.equal(group.pendingRelays.length, 0);
  wb.onConnectorEmit('followup.cancelled', 'reader', {id: reader.requestId});
  assert.deepEqual(group.pendingRelays[0].items.map(x => x.fromThreadId), ['worker']);
});

test('a handoff waits for its own summary and never offers the preceding reply', async () => {
  const {wb, group, commands, finish} = fixture();
  await wb.requestHandoffSummary(group.id, {fromThreadId: 'worker', toThreadId: 'reader'});
  await finish('worker', user('旧任务'), answer('旧任务回复'));
  assert.ok(!group.pendingRelays?.some(x => x.type === 'summary'));
  assert.equal(wb.pendingSummaries.has('worker'), true);
  await finish('worker', user(commands[0].args.text, commands[0].requestId), answer('这是交接摘要'));
  assert.equal(wb.pendingSummaries.has('worker'), false);
  assert.equal(group.pendingRelays[0].sourceText, '这是交接摘要');
});

test('a previous round keeps its assignments if the user confirms a second proposal too early', async () => {
  const {wb, group, commands, card, approve} = fixture();
  await approve(card(['worker']));
  const second = card(['reader']);
  await assert.rejects(approve(second), /上一轮仍有成员待汇报/);
  assert.ok(group.pendingRelays.some(x => x.id === second.id));
  assert.deepEqual([...wb.rounds.get(group.id).outstanding], ['worker']);
  assert.equal(commands.length, 1);
});

test('a late transcript is checked again after an earlier empty completion update', async () => {
  const {wb, group, commands, card, approve, finish, history} = fixture();
  await approve(card(['worker']));
  const assignment = user(commands[0].args.text, commands[0].requestId);
  await finish('worker', assignment);
  assert.equal(group.pendingRelays.length, 0);
  wb.liveStatuses.set('worker', {status: 'mobile_completed'});
  history.set('worker', [assignment, answer('最终标题已核对')]);
  const {promise, resolve} = Promise.withResolvers();
  const add = wb.addCard.bind(wb);
  wb.addCard = (...args) => {
    const result = add(...args);
    if (result.type === 'report') resolve(result);
    return result;
  };
  wb.onConnectorEmit('history.updated', 'worker', {});
  const report = await promise;
  assert.equal(report.items[0].text, '最终标题已核对');
});

test('a group with no selected supervisor cannot silently send a task to all members', async () => {
  const {wb, commands, group} = fixture();
  wb.updateGroup(group.id, {supervisorId: null});
  await assert.rejects(wb.sendToGroup(group.id, {text: '核对标题'}), /主管/);
  assert.equal(commands.length, 0);
});
