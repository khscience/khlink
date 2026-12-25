const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { toolUseAnswered, DesktopPermissionLog } = require('../src/backends/claude-desktop');

test('a tool call denied when a scheduled run ended counts as answered', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-stale-prompt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 's.jsonl');
  const call = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_A', name: 'mcp__scheduled-tasks__update_scheduled_task', input: {} }] } };
  fs.writeFileSync(file, JSON.stringify(call) + '\n');
  assert.equal(toolUseAnswered(file, 'toolu_A'), false);
  const denied = { type: 'user', message: { content: [{ type: 'tool_result', content: "The user doesn't want to proceed with this tool use.", is_error: true, tool_use_id: 'toolu_A' }] } };
  fs.appendFileSync(file, JSON.stringify(denied) + '\n');
  assert.equal(toolUseAnswered(file, 'toolu_A'), true);
  assert.equal(toolUseAnswered(file, 'toolu_B'), false);
  assert.equal(toolUseAnswered(null, 'toolu_A'), false);
});

test('the permission log can drop a request it never saw answered', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-stale-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'main.log');
  fs.writeFileSync(log, '2026-11-29 13:06:50 [info] Emitted tool permission request e2bb for mcp__scheduled-tasks__update_scheduled_task in session local_2749203b-7c1c-4bf8-b6f2-3a94e60a44b4\n');
  const reader = new DesktopPermissionLog([log]);
  assert.equal(reader.poll(Date.parse('2026-11-29T05:10:00Z')).size, 1);
  reader.pending.delete('e2bb');
  assert.equal(reader.poll(Date.parse('2026-11-29T05:10:00Z')).size, 0);
});

const SESSION = 'local_1209f4df-13b7-4249-9267-04c59b2f499f';
const local = (text) => Date.parse(text.replace(' ', 'T'));

test('a scheduled run denied for want of an answer closes that prompt and leaves later ones', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-stale-denied-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'main.log');
  const other = 'local_2749203b-7c1c-4bf8-b6f2-3a94e60a44b4';
  fs.writeFileSync(log, [
    `2026-12-25 08:30:37 [info] Emitted tool permission request old for Bash in session ${SESSION}`,
    `2026-12-25 08:30:00 [info] Emitted tool permission request other for Bash in session ${other}`,
    `2026-12-25 09:10:00 [info] Emitted tool permission request later for Bash in session ${SESSION}`,
    `2026-12-25 09:19:01 [warn] [CCD] Session ${SESSION}: denied 1 permission prompt(s) unanswered for 2903s on a scheduled-task run (process untouched)`, '',
  ].join('\n'));
  const reader = new DesktopPermissionLog([log]);
  reader.poll(local('2026-12-25 09:20:00'));
  assert.deepEqual([...reader.pending.keys()], ['other', 'later']);
});

test('a prompt closed before the connector restarted does not come back', (t) => {
  const { methods } = require('../src/backends/claude-desktop-sync');
  const { projectDirName, START_SESSION_TOOL } = require('../src/backends/claude-desktop');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-stale-restart-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = 'I:\\work'; const cliSessionId = '7314b6a8-2498-4623-8554-2917b9bea210';
  fs.mkdirSync(path.join(root, projectDirName(cwd)), { recursive: true });
  const file = path.join(root, projectDirName(cwd), `${cliSessionId}.jsonl`);
  const at = local('2026-12-25 08:30:37');
  const row = (offset, type, block) => fs.appendFileSync(file, JSON.stringify({ type, timestamp: new Date(at + offset).toISOString(), message: { content: [block] } }) + '\n');
  const use = (offset, id, name = 'Bash') => row(offset, 'assistant', { type: 'tool_use', id, name, input: { command: 'ls' } });
  const result = (offset, id, content, is_error) => row(offset, 'user', { type: 'tool_result', tool_use_id: id, content, is_error });
  const session = { cwd, cliSessionId, desktopId: SESSION };
  const prompt = { requestId: 'r1', tool: 'Bash', desktopId: SESSION, at };
  const connector = () => ({ ...methods, claudeDesktop: { projectsRoot: root } });

  use(-60_000, 'toolu_0'); result(-50_000, 'toolu_0', "The user doesn't want to proceed with this tool use.", true);
  use(300, 'toolu_1');
  assert.equal(connector().claudePromptClosed(null, session, prompt), false, 'an earlier refusal is not this one');
  // Another agent's call finishing normally says nothing about this prompt.
  result(5_000, 'toolu_1', 'ok', false);
  assert.equal(connector().claudePromptClosed(null, session, prompt), false);
  use(400, 'toolu_2'); result(2_900_000, 'toolu_2', "The user doesn't want to proceed with this tool use. The tool use was rejected", true);
  assert.equal(connector().claudePromptClosed(null, session, prompt), true);

  // Remembered: the same request and older ones stay closed, a newer one shows.
  const prior = { closedPromptId: 'r9', closedPromptAt: at + 9_000_000 };
  const later = { requestId: 'r10', tool: 'Bash', desktopId: SESSION, at: at + 9_000_000 };
  assert.equal(connector().claudePromptClosed(prior, session, { ...later, requestId: 'r9' }), true);
  assert.equal(connector().claudePromptClosed(prior, session, { ...later, requestId: 'r8', at: at + 8_000_000 }), true);
  assert.equal(connector().claudePromptClosed(prior, session, later), false);
  // A suggested session's card may be older and still on screen.
  assert.equal(connector().claudePromptClosed(prior, session, { requestId: 'offer-1', tool: START_SESSION_TOOL, desktopId: SESSION, at }), false);
});
