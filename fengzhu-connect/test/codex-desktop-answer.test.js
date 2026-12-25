'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Connector } = require('../src/connector');
const { canAnswerDesktopQuestion, desktopQuestionAnswer, questionRolloutState, questionAnswerMatches, pendingDesktopQuestion } = require('../src/codex-desktop-answer');

const question = { id: 'drink', question: '喝什么？', multiSelect: false, options: [{ label: '茶' }, { label: '咖啡' }] };
const waiting = { requestId: 'call-one', questions: [question], answerable: true };
const args = { threadId: 'thread-one', requestId: 'call-one', answers: [{ labels: ['咖啡'], other: '' }] };
const record = (type, payload) => JSON.stringify({ type, payload }) + '\n';

test('question routing uses the unique active display name even with an archived namesake', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-question-names-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const oldHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => { if (oldHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldHome; });
  const { DatabaseSync } = require('../src/backends/antigravity').loadSqlite();
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  try {
    db.exec('create table threads (id text, name text, title text, rollout_path text, archived integer)');
    const insert = db.prepare('insert into threads values (?, ?, ?, ?, ?)');
    insert.run('active', '5.NAS', '原标题', 'current.jsonl', 0);
    insert.run('renamed', '另一个会话', '5.NAS', 'renamed.jsonl', 0);
    const lookup = id => Connector.prototype.codexQuestionThreadInfo(id);
    assert.deepEqual(lookup('active'), { title: '5.NAS', file: 'current.jsonl', archivedNamesake: false });
    insert.run('archived', null, '5.NAS', 'old.jsonl', 1);
    assert.deepEqual(lookup('active'), { title: '5.NAS', file: 'current.jsonl', archivedNamesake: true });
    assert.equal(lookup('archived'), null);
    insert.run('second-active', ' ', '5.NAS', 'second.jsonl', 0);
    assert.equal(lookup('active'), null);
    assert.equal(lookup('second-active'), null);
    // The window shows 59 characters of a longer title, so these look alike.
    const head = '甲乙丙丁戊己庚辛壬癸'.repeat(6);
    insert.run('long', null, head + '第一件事', 'long.jsonl', 0);
    insert.run('long-other', null, '别的' + head, 'other.jsonl', 0);
    assert.deepEqual(lookup('long'), { title: head + '第一件事', file: 'long.jsonl', archivedNamesake: false });
    insert.run('long-archived', null, head + '第二件事', 'long2.jsonl', 1);
    assert.deepEqual(lookup('long'), { title: head + '第一件事', file: 'long.jsonl', archivedNamesake: true });
    insert.run('long-active', head.slice(0, 20) + '  ' + head.slice(20), '原标题', 'long3.jsonl', 0);
    assert.notEqual(lookup('long'), null);
    insert.run('long-lookalike', null, head + '\n第三件事', 'long4.jsonl', 0);
    assert.equal(lookup('long'), null);
  } finally { db.close(); }
});

test('the Windows answer script takes the cut title of its own long task, and no other', { skip: process.platform !== 'win32' }, t => {
  const { execFileSync } = require('node:child_process');
  const scripts = path.join(__dirname, '..', 'scripts');
  const source = fs.readFileSync(path.join(scripts, 'codex-desktop-answer.ps1'), 'utf8');
  assert.match(source, /codex-desktop-steer-logic\.ps1/);
  const getTitle = source.slice(source.indexOf('function Get-Title'), source.indexOf('function Elements'));
  const script = `
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$AE = [System.Windows.Automation.AutomationElement]
. '${path.join(scripts, 'codex-desktop-steer-logic.ps1').replace(/'/g, "''")}'
${getTitle}
function Shows($name) {
  $w = [pscustomobject]@{ doc = [pscustomobject]@{ Current = @{ Name = $name } } }
  $w | Add-Member ScriptMethod FindFirst { return $this.doc }
  return (Get-Title $w) -ceq $data.title
}
$full = ('甲乙丙丁戊己庚辛壬癸' * 6) + '后面还有很多字'
$data = @{ title = $full }
$cut = Shows ($full.Substring(0, 59) + [char]0x2026)
$whole = Shows $full
$other = Shows ('别' + $full.Substring(0, 58) + [char]0x2026)
$data = @{ title = '18-1 插件' }
@{ cut = $cut; whole = $whole; other = $other; short = (Shows '18-1 插件'); shortOther = (Shows '18-1') } | ConvertTo-Json -Compress
`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 15000 });
  assert.deepEqual(JSON.parse(out.trim()), { cut: true, whole: true, other: false, short: true, shortOther: false });
});

function rollout(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-answer-test-'));
  const file = path.join(dir, 'rollout.jsonl');
  fs.writeFileSync(file, record('event_msg', { type: 'task_started' }) + record('response_item', { type: 'function_call', name: 'request_user_input', call_id: 'call-one' }));
  t.after(() => { fs.unlinkSync(file); fs.rmdirSync(dir); });
  return file;
}
function output(file, answer = '咖啡') {
  fs.appendFileSync(file, record('response_item', { type: 'function_call_output', call_id: 'call-one', output: JSON.stringify({ answers: { drink: { answers: [answer] } } }) }));
}
function receipts() {
  const rows = new Map();
  return { get: (id) => rows.get(id), begin(id) { const row = { id, state: 'dispatching' }; rows.set(id, row); return row; },
    update(id, value) { Object.assign(rows.get(id), value); return rows.get(id); } };
}

test('only a single non-secret question with distinct named choices can be offered on the phone', () => {
  assert.equal(canAnswerDesktopQuestion(waiting), true);
  for (const q of [{ ...question, multiSelect: true }, { ...question, secret: true }, { ...question, id: '' },
    { ...question, options: [{ label: '茶' }, { label: '茶' }] }]) assert.equal(canAnswerDesktopQuestion({ ...waiting, questions: [q] }), false);
  assert.equal(canAnswerDesktopQuestion({ ...waiting, questions: [question, question] }), false);
});

test('a phone answer must match the exact active request and one option or one custom value', () => {
  assert.deepEqual(desktopQuestionAnswer(waiting, args), { value: '咖啡', custom: false, questionId: 'drink' });
  assert.deepEqual(desktopQuestionAnswer(waiting, { ...args, answers: [{ labels: [], other: '  热水  ' }] }), { value: '热水', custom: true, questionId: 'drink' });
  for (const input of [{ ...args, requestId: 'old' }, { ...args, answers: [{ labels: ['水'] }] },
    { ...args, answers: [{ labels: ['茶', '咖啡'] }] }, { ...args, answers: [{ labels: ['茶'], other: '水' }] }]) {
    assert.throws(() => desktopQuestionAnswer(waiting, input));
  }
});

test('rollout confirmation requires the same call and matching answer, not an older completion', (t) => {
  const file = rollout(t);
  assert.equal(questionRolloutState(file, 'call-one').state, 'waiting');
  fs.appendFileSync(file, record('response_item', { type: 'function_call_output', call_id: 'old', output: '{}' }));
  assert.equal(questionRolloutState(file, 'call-one').state, 'waiting');
  output(file);
  const state = questionRolloutState(file, 'call-one');
  assert.equal(questionAnswerMatches(state, desktopQuestionAnswer(waiting, args)), true);
  assert.equal(questionAnswerMatches(state, { value: '茶', questionId: 'drink' }), false);
});

test('an ended or incomplete rollout question never permits an answer', (t) => {
  const file = rollout(t);
  fs.appendFileSync(file, record('event_msg', { type: 'turn_aborted' }));
  assert.equal(questionRolloutState(file, 'call-one').state, 'ended');
  fs.appendFileSync(file, '{"type":"response_item"');
  assert.equal(questionRolloutState(file, 'call-one').state, 'ended');
  assert.equal(questionRolloutState(file, 'unknown').state, 'missing');
});

test('a pending original question survives a connector restart but disappears after its output', (t) => {
  const file = rollout(t);
  assert.equal(pendingDesktopQuestion(file)?.payload.call_id, 'call-one');
  output(file);
  assert.equal(pendingDesktopQuestion(file), null);
});

test('desktop answer acknowledges only its original rollout output and does not replay a duplicate', async (t) => {
  const file = rollout(t); const self = Object.create(Connector.prototype); let calls = 0;
  self.codexWaiting = new Map([['thread-one', waiting]]); self.codexQuestionReceipts = receipts();
  self.codexQuestionThreadInfo = () => ({ title: '测试', file });
  self.codexDesktopAnswer = { answer: async () => { calls++; output(file); return { delivery: 'confirmed' }; } };
  assert.deepEqual(await self.answerCodexOnDesktop('thread-one', args), { answered: true, backend: 'codex' });
  await assert.rejects(self.answerCodexOnDesktop('thread-one', args), /已变化/);
  assert.equal(calls, 1);
});

test('unconfirmed desktop invocation is durable and never replays, while a proven not-sent result may be retried', async (t) => {
  const file = rollout(t); const self = Object.create(Connector.prototype); let calls = 0;
  self.codexWaiting = new Map([['thread-one', waiting]]); self.codexQuestionReceipts = receipts();
  self.codexQuestionThreadInfo = () => ({ title: '测试', file });
  self.codexDesktopAnswer = { answer: async () => { calls++; return { delivery: 'not_sent', code: 'draft_present' }; } };
  await assert.rejects(self.answerCodexOnDesktop('thread-one', args), /未发送/);
  self.codexDesktopAnswer = { answer: async () => { calls++; fs.appendFileSync(file, record('event_msg', { type: 'turn_aborted' })); return { delivery: 'uncertain' }; } };
  await assert.rejects(self.answerCodexOnDesktop('thread-one', args), /尚未确认/);
  await assert.rejects(self.answerCodexOnDesktop('thread-one', args), /已变化/);
  assert.equal(calls, 2);
});

test('desktop-only question mapping exposes only supported cards on a Windows driver', () => {
  const self = Object.create(Connector.prototype);
  self.codexDesktopAnswer = {}; self.codexQuestionTracker = { consume: () => false };
  self.isBridgeOwnedThread = () => false;
  const row = { type: 'response_item', timestamp: '2026-11-02T10:00:00Z', payload: { type: 'function_call', name: 'request_user_input', call_id: 'call-one', arguments: JSON.stringify({ questions: [question] }) } };
  self.trackCodexWaiting('thread-one', row);
  assert.equal(self.codexWaiting.get('thread-one').answerable, true);
  assert.equal(self.codexWaiting.get('thread-one').questions[0].id, 'drink');
  row.payload.arguments = JSON.stringify({ questions: [{ ...question, multiSelect: true }] });
  self.trackCodexWaiting('thread-one', row);
  assert.equal(self.codexWaiting.get('thread-one').answerable, false);
});

test('skip uses the original empty desktop RPC response', () => {
  const skip = desktopQuestionAnswer(waiting, { requestId: waiting.requestId, choice: 'skip' });
  assert.deepEqual(skip, { skip: true, questionId: 'drink' });
  assert.equal(questionAnswerMatches({ state: 'answered', output: { answers: {} } }, skip), true);
  assert.equal(questionAnswerMatches({ state: 'answered', output: { answers: { drink: { answers: ['跳过'] } } } }, skip), false);
  assert.equal(questionAnswerMatches({ state: 'answered', output: null }, skip), false);
  assert.throws(() => desktopQuestionAnswer(waiting, { ...args, choice: 'skip' }));
});
