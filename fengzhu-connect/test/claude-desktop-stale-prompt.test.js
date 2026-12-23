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
