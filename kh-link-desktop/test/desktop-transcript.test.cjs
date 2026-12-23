const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const script = fs.readFileSync(path.join(__dirname, '../src/desktop-transcript.js'), 'utf8');
const thread = { id:'10000000-0000-4000-8000-000000000001', backend:'codex', status:'idle' };
const start = 1_800_000_000_000;
const row = (id,type,offset,text='') => ({ id, type, createdAt:start + offset, text });
const rows = [row('user','userMessage',410), row('phase','mcpToolCall',700), row('wait','collabAgentToolCall',1300,'协作：wait'), row('final','agentMessage',5200)];
const turn = {turnId:'a', startedAt:start, completedAt:start+5000, durationMs:5280, finalMessageAt:start+5184};
const data = {
  turns:[turn], events:[
    {at:start+700, type:'mcpToolCall', progressLabel:'检查布局'},
    {at:start+1100, type:'subAgentActivity', turnId:'a', collaboration:{ members:[{id:'A',name:'核对',status:'completed'}] }}
  ]
};

function renderer(result) {
  const calls = [];
  const window = {__TAURI__:{core:{invoke:async (cmd, args) => { calls.push(args); return result; }}}};
  vm.runInNewContext(script, {window, requestAnimationFrame:fn => setImmediate(fn)});
  return { api:window.KhDesktopTranscript, calls };
}

test('local annotations are asynchronous, keyed by thread, and survive revisiting history', async () => {
  const {api,calls} = renderer(data);
  await new Promise(resolve => assert.strictEqual(api.project(rows, thread, resolve), rows));
  const result = api.project(rows, thread, () => {});
  assert.equal(result.find(r => r.type === 'turnTiming').turn.durationMs, 5280);
  assert.equal(result.find(r => r.id === 'phase').progressLabel, '检查布局');
  assert.equal(result.find(r => r.id === 'wait'), undefined);
  assert.deepEqual(Array.from(result.find(r => r.collaboration)?.collaboration.members, m => m.name), ['核对']);
  assert.equal(calls.length, 1);
  assert.equal(rows[1].progressLabel, undefined);
});

test('partial member records keep the original wait and an ambiguous final cannot receive a time', async () => {
  const {api} = renderer({...data, partial:true});
  await new Promise(resolve => api.project(rows, thread, resolve));
  const partial = api.project(rows, thread, () => {});
  assert.ok(partial.some(r => r.type === 'turnTiming'));
  assert.ok(partial.some(r => r.id === 'wait'));
  assert.ok(!partial.some(r => r.collaboration));
  const ambiguous = [...rows.slice(0,-1), row('other','agentMessage',5110), rows.at(-1)];
  assert.ok(!api.project(ambiguous, thread, () => {}).some(r => r.type === 'turnTiming'));
});
