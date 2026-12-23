const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { WorkbenchApi } = require('../src/workbench-api');
const { MobileWorkbench } = require('../src/mobile-workbench');

test('phone and desktop manage the same app defaults while retaining overrides and fixed transports', async () => {
  const api = new WorkbenchApi({ config: {}, antigravityAcpAvailable: () => false });
  const phone = new MobileWorkbench(api), route = '/workbench/driver-settings';
  const read = () => phone.handle('phone', { method: 'GET', route, claudeEnabled: true });
  const set = (backend, mode, claudeEnabled = true) => phone.handle('phone', { method: 'POST', route, body: { backend, mode }, claudeEnabled });
  api.setCodexDriver('pinned-thread', 'background');
  const initial = (await read()).value.apps;
  assert.equal(initial.length, 6);
  assert.equal(initial.find(a => a.id === 'antigravity').effective, 'background');
  assert.match(initial.find(a => a.id === 'antigravity').detail, /后台发送暂不可用/);
  assert.equal(api.effectiveDriverMode('antigravity'), 'background');
  assert.equal(initial.filter(a => !a.foreground).length, 3);
  await assert.rejects(set('antigravity', 'background'), /不支持/);
  await assert.rejects(set('pi', 'foreground'), /不支持/);
  await assert.rejects(set('codex', 'typo'), /不支持/);
  await assert.rejects(set('claude', 'background', false), /Claude/);
  const hidden = await phone.handle('phone', { method: 'GET', route });
  assert.ok(!hidden.value.apps.some(a => a.id === 'claude'));
  await Promise.all([set('codex', 'foreground'),
    api.routeRequest('POST', new URL(route, 'http://localhost'), async () => ({ backend: 'claude', mode: 'background' }))]);
  assert.equal(api.effectiveDriverMode('codex', undefined, 'pinned-thread'), 'background');
  assert.equal(api.effectiveDriverMode('codex'), 'foreground');
  assert.equal((await read()).value.apps.find(a => a.id === 'claude').preferred, 'background');
});

test('native phone sends and queued messages inherit the chosen app driver', async () => {
  const { Connector } = require('../src/connector');
  const connector = Object.create(Connector.prototype);
  connector.threadState = new Map([['cc', { backendId: 'claude' }]]);
  connector.workbenchApi = new WorkbenchApi(connector);
  connector.workbenchApi.prefs.claudeMode = 'background';
  connector.wireClaudeBackend = () => {};
  connector.deliverOnce = (payload, next) => next(payload);
  connector.claudeQueueCommandOnce = p => connector.claudeQueueItem('cc', 'r1', p.args);
  const item = await connector.command({ action: 'turn.start', args: { threadId: 'cc', text: '你好' } }, 'phone');
  assert.equal(connector.claudeQueuedDriverArgs(item).driverMode, 'background');
  connector.antigravityThreads = new Map();
  connector.antigravityAcpAvailable = () => true;
  connector.antigravityCommand = p => p.args.driverMode;
  assert.equal(await connector.command({ action: 'thread.newWithTurn', args: { backend: 'antigravity' } }, 'phone'), 'background');
  connector.workbenchApi.prefs.antigravityMode = 'foreground';
  assert.equal(await connector.command({ action: 'antigravity.models.list', args: {} }, 'phone'), 'foreground');
});

test('background Claude controls leave desktop-owned turns and prompts in the original window', async () => {
  const { Connector } = require('../src/connector');
  const connector = Object.create(Connector.prototype);
  connector.config = {};
  connector.claudeThreads = new Map([['cc', {}]]);
  connector.workbenchApi = new WorkbenchApi(connector);
  connector.workbenchApi.prefs.claudeMode = 'background';
  connector.ensureClaudeSession = () => {};
  connector.wireClaudeBackend = () => {};
  let stops = 0, desktopCalls = 0;
  connector.claude = { isRunning: () => false, interruptTurn: () => { stops++; return false; } };
  connector.interruptClaudeOnDesktop = connector.answerClaudeOnDesktop = () => { desktopCalls++; return { fromDesktop: true }; };
  const command = (action, args = {}) => connector.command({ action, args: { threadId: 'cc', ...args } }, 'phone');
  assert.deepEqual(await command('turn.stop'), { interrupted: false });
  assert.equal(stops, 1);
  await assert.rejects(command('claude.desktop.answer'), error => error.delivery === 'not_sent' && /Claude.*窗口/.test(error.message));
  assert.equal(desktopCalls, 0);
  connector.workbenchApi.prefs.claudeMode = 'foreground';
  assert.deepEqual(await command('turn.stop'), { fromDesktop: true });
  assert.equal(desktopCalls, 1);
});

test('workbench selects the conversation provider when its id is inside command arguments', async () => {
  const calls = [];
  const api = new WorkbenchApi({ config: {}, threadBackendId: () => 'claude', command: async p => { calls.push(p); return {}; } });
  const args = { threadId: 'member' };
  const result = await api.dispatchCommand({ action: 'settings.set', args });
  assert.equal(result.backend, 'claude');
  assert.equal(result.driverMode, 'foreground');
  assert.equal(calls[0].threadId, 'member');
  await assert.rejects(api.dispatchCommand({ action: 'settings.set', threadId: 'other', args }), /编号不一致/);
  assert.equal(calls.length, 1);
});

test('member settings use the Claude member override independently of the global preference', async () => {
  const seen = [];
  const api = new WorkbenchApi({ config: {}, threadBackendId: () => 'claude', command: async p => { seen.push(p.args.driverMode); return {}; } });
  for (const mode of ['foreground', 'background']) {
    api.prefs.claudeMode = mode;
    await api.applyMemberSettings('member', { effort: 'medium' });
    await api.applyMemberSettings('member', { effort: 'high', executionMode: mode === 'foreground' ? 'background' : 'foreground' });
  }
  assert.deepEqual(seen, ['foreground', 'background', 'background', 'foreground']);
});

test('a native background Claude setting change notifies the open workbench about that chat', async () => {
  const { Connector } = require('../src/connector');
  const c = Object.create(Connector.prototype);
  const api = c.workbenchApi = new WorkbenchApi(c);
  c.config = {};
  c.claudeThreads = new Map([['member', { desktopId: 'original' }]]);
  c.threadState = new Map();
  c.ensureClaudeSession = () => {};
  c.desktopShouldTakeClaudeSession = () => assert.fail('background settings accessed the window');
  c.claude = { updateSettings: (_id, changes) => changes };
  c.upsertClaudeThread = (id, changes) => Object.assign(c.claudeThreads.get(id), changes);
  c.claudeSettingsResult = id => ({ effort: c.claudeThreads.get(id).effort });
  const events = [];
  api.pushEvent = (kind, id, payload) => events.push({ kind, id, payload });
  c.emit = (kind, id, value) => api.onConnectorEmit(kind, id, value);
  const result = await c.executeClaudeCommand('settings.set', { threadId: 'member', driverMode: 'background', settings: { effort: 'low' } });
  assert.equal(result.effort, 'low');
  assert.equal(events.length, 1);
  assert.deepEqual([events[0].kind, events[0].id, events[0].payload.settings.effort], ['thread.settings', 'member', 'low']);
});

test('legacy Claude queue follows the current default and retains explicit submission choices', () => {
  const { Connector } = require('../src/connector');
  const connector = Object.create(Connector.prototype);
  connector.workbenchApi = new WorkbenchApi(connector);
  connector.workbenchApi.prefs.claudeMode = 'background';
  assert.equal(connector.claudeQueuedDriverArgs({ threadId: 't' }).driverMode, 'background');
  assert.equal(connector.claudeQueuedDriverArgs({ threadId: 't', driverMode: 'foreground' }).driverMode, 'foreground');
});

test('background-only group members never use the desktop queue, and an unavailable agent cannot start Codex', async () => {
  const { Connector } = require('../src/connector');
  const connector = Object.create(Connector.prototype);
  const api = new WorkbenchApi(connector);
  connector.config = {};
  connector.startCodexThread = () => assert.fail('Unexpected Codex thread');
  for (const backend of ['pi', 'hermes', 'dsh']) {
    assert.equal(api.isForegroundMember({ backend, driverMode: 'foreground' }), false);
  }
  for (const backend of ['pi', 'hermes', 'dsh', 'antigravity']) {
    const unavailable = e => e.delivery === 'not_sent' && /未接通/.test(e.message);
    await assert.rejects(connector.command({ action: 'thread.new', args: { backend } }, 'phone'), unavailable);
    await assert.rejects(connector.command({ action: 'turn.start', args: { backend, threadId: 'old', text: '你好' } }, 'phone'), unavailable);
    await assert.rejects(connector.executeCommand({ action: 'thread.new', args: { backend } }), unavailable);
  }
});

test('simultaneous desktop and phone patches from one initial relay list keep both edits', async () => {
  const api = new WorkbenchApi({config:{},threadBackendId:()=> 'codex'});
  const phone = new MobileWorkbench(api);
  const group = api.createGroup({name:'接力',members:[{threadId:'review'},{threadId:'write'}]});
  const route = '/workbench/groups/'+group.id;
  const patch = id => {
    const rule = {id, fromThreadId:'write',toThreadId:'review',promptTemplate:id,enabled:true};
    return {relays:[rule],relayChange:{action:'add',rule}};
  };
  await Promise.all([
    api.routeRequest('PATCH',new URL(route,'http://localhost'),async()=>patch('desktop-rule')),
    phone.handle('paired-phone',{method:'PATCH',route,body:patch('phone-rule')}),
  ]);
  const after = (await phone.handle('paired-phone',{method:'GET',route:'/workbench/groups'})).value;
  assert.deepEqual(after.groups[0].relays.map(rule=>rule.id).sort(),['desktop-rule','phone-rule']);
});

test('phone and desktop share group membership, mode, roster and decisions', async () => {
  const api = new WorkbenchApi({config:{},threadBackendId:()=> 'codex'});
  const phone = new MobileWorkbench(api);
  const call = async (method,route,body) => (await phone.handle('paired-phone',{method,route,body})).value;
  const created = await call('POST','/workbench/groups',{name:'校对组',mode:'supervisor',supervisorId:'t1',members:[{threadId:'t1',role:'主笔'}]});
  api.updateGroup(created.id,{goal:'完成校对'});
  assert.equal((await call('GET','/workbench/groups')).groups[0].goal,'完成校对');
  await call('PATCH','/workbench/groups/'+created.id,{mode:'supervisor',supervisorId:'t1',decisions:['周五交稿']});
  await assert.rejects(call('PATCH','/workbench/groups/'+created.id,{mode:'teamwork',decisions:[]}),/已固定/);
  assert.equal(api.groups[0].mode,'supervisor');
  assert.deepEqual(api.groups[0].decisions,['周五交稿']);
  await assert.rejects(call('POST','/workbench/command',{action:'shell.exec'}));
  await assert.rejects(call('POST','/workbench/prefs',{}));
  await call('DELETE','/workbench/groups/'+created.id);
  assert.equal(api.groups.length,0);
});

test('phone passes Claude next-step identity and choice only when remote control is enabled', async () => {
  let received;
  const phone = new MobileWorkbench({
    groups: [], connector: { threadBackendId: () => 'claude' },
    routeRequest: async (_method, _url, readBody) => { received = await readBody(); return { result: { accepted: true } }; },
  });
  const body = { action:'workbench.claude.nextStep', threadId:'cc', args:{
    backend:'claude', threadId:'cc', itemId:'card', actionIndex:0, choice:'公园', feedback:'去公园', requestId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  } };
  await assert.rejects(phone.handle('phone',{method:'POST',route:'/workbench/command',body}), /开启 Claude/);
  assert.equal(received, undefined);
  const result = await phone.handle('phone',{method:'POST',route:'/workbench/command',body,claudeEnabled:true});
  assert.equal(result.value.result.accepted, true);
  assert.deepEqual(received, body);
});

test('paired phones can plan, read and confirm a group with their current Claude setting', async () => {
  const calls = [];
  const mobile = new MobileWorkbench({
    groups: [],
    async routeRequest(method, url, readBody, context) {
      calls.push([method, url.pathname, context.claudeEnabled]);
      return { id: 'plan-1' };
    },
  });
  const parent = '/workbench/group-plans';
  await mobile.handle('phone', { method: 'POST', route: parent, body: {requirement:'编写并校对清单', claudeEnabled:true} });
  await mobile.handle('phone', { method: 'GET', route: parent + '/plan-1', claudeEnabled:true });
  await mobile.handle('phone', { method: 'POST', route: parent + '/plan-1/create', claudeEnabled:false });
  assert.deepEqual(calls, [
    ['POST', parent, false], ['GET', parent + '/plan-1', true], ['POST', parent + '/plan-1/create', false],
  ]);
  await assert.rejects(mobile.handle('phone', {method:'GET',route:parent + '/plan-1/create'}));
});

test('large encrypted-channel responses are returned in bounded device-owned pieces', async () => {
  const value = {text:randomBytes(300000).toString('hex')};
  const phone = new MobileWorkbench({routeRequest:async()=>value});
  const snap = await phone.handle('phone',{method:'GET',route:'/workbench/threads',claudeEnabled:true});
  const chunks = [Buffer.from(snap.gzip,'base64')];
  let offset = chunks[0].length;
  await assert.rejects(phone.handle('second',{id:snap.id,part:'read',offset}));
  while(offset<snap.size) {
    const part = await phone.handle('phone',{id:snap.id,part:'read',offset});
    const bytes=Buffer.from(part.chunk,'base64');
    assert.ok(bytes.length<=98304); chunks.push(bytes); offset+=bytes.length;
  }
  assert.deepEqual(JSON.parse(gunzipSync(Buffer.concat(chunks))),value);
});

test('disabled Claude consent also filters group activity and directory suggestions', async () => {
  const groups = [{ id: 'mixed', members: [{ threadId: 'cc', backend: 'claude' }] }];
  const api = {
    groups,
    connector: { threadBackendId: id => id === 'cc' ? 'claude' : 'codex' },
    routeRequest: async (_method, url) => url.pathname.endsWith('bootstrap')
      ? { groups, threads: [{ id: 'cc', backend: 'claude', cwd: 'cc-only' }, { id: 'c', backend: 'codex', cwd: 'shared' }], recentWorkdirs: ['cc-only', 'shared'] }
      : { seq: 3, events: [{ seq: 1, threadId: 'cc' }, { seq: 2, payload: { groupId: 'mixed', entry: {} } }, { seq: 3, threadId: 'c' }] },
  };
  const phone = new MobileWorkbench(api);
  const call = async path => (await phone.handle('phone', { method: 'GET', route: path })).value;
  const snapshot = await call('/workbench/bootstrap');
  assert.deepEqual(snapshot.groups, []);
  assert.deepEqual(snapshot.recentWorkdirs, ['shared']);
  assert.deepEqual((await call('/workbench/events')).events.map(e => e.seq), [3]);
});

test('phone can preview project files via /workbench/file while blocking traversal and secrets', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-wb-file-'));
  try {
    fs.writeFileSync(path.join(dir, 'demo.js'), 'const a = 1;\nconsole.log(a);\n');
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
    const api = new WorkbenchApi({ config: { workspace: dir }, threadBackendId: () => 'codex' });
    const phone = new MobileWorkbench(api);
    const call = async (route) => (await phone.handle('phone', { method: 'GET', route })).value;
    const ok = await call(`/workbench/file?path=demo.js&cwd=${encodeURIComponent(dir)}`);
    assert.equal(ok.name, 'demo.js');
    assert.equal(ok.lineCount, 3);
    assert.match(ok.text, /const a = 1/);
    await assert.rejects(call(`/workbench/file?path=.env&cwd=${encodeURIComponent(dir)}`), /敏感凭据/);
    await assert.rejects(call(`/workbench/file?path=..%2F..%2Fetc%2Fhosts&cwd=${encodeURIComponent(dir)}`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mid-size replies go out gzipped in one piece and each route is counted hourly', async () => {
  let clock = 1_000;
  const lines = [];
  const threads = Array.from({length:400}, (_, i) => ({id:`t${i}`, title:`对话 ${i}`, backend:'codex', status:'idle', updatedAt:i}));
  const phone = new MobileWorkbench({groups:[], routeRequest:async(_m, url) => url.pathname === '/workbench/threads' ? {threads} : {seq:1, events:[]}},
    {now:() => clock, log:(line) => lines.push(line), statsIntervalMs:60_000});
  const small = await phone.handle('phone-abcdef12', {method:'GET', route:'/workbench/events?since=0&timeout=15000', claudeEnabled:true});
  assert.deepEqual(small, {value:{seq:1, events:[]}});
  const list = await phone.handle('phone-abcdef12', {method:'GET', route:'/workbench/threads', claudeEnabled:true});
  assert.equal(list.id, undefined);
  assert.ok(list.size < Buffer.byteLength(JSON.stringify({threads})) / 4);
  assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(list.gzip, 'base64'))), {threads});
  clock += 61_000;
  await phone.handle('phone-abcdef12', {method:'GET', route:'/workbench/threads/t1/items?limit=24', claudeEnabled:true});
  assert.equal(lines.length, 1);
  assert.match(lines[0], /phone workbench since .*: sent .* in 3 requests; top threads phone-ab [\d.]+ MB \(raw [\d.]+ MB\) x1/);
  assert.match(lines[0], /events phone-ab/);
  assert.match(lines[0], /threads\/:id\/items phone-ab/);
});
