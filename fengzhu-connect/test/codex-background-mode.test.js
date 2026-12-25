const test = require('node:test');
const assert = require('node:assert/strict');
const { Connector } = require('../src/connector');

function fixture(reply) {
  const c = Object.create(Connector.prototype);
  const calls = [], windows = [];
  const rows = new Map(), owners = new Map();
  c.followups = {
    get items() { return [...rows.values()]; },
    get: id => rows.get(id),
    add(item) { rows.set(item.id, item); return item; },
    update(id, patch) { const row = rows.get(id); return row && Object.assign(row, patch); },
    list(threadId) { return [...rows.values()].filter(row => row.threadId === threadId); },
    remove: id => rows.delete(id),
  };
  c.defaultBackendId = 'codex';
  c.threadState = new Map();
  c.desktopStatuses = new Map();
  c.mobileOwnedThreads = new Set();
  c.threadOwner = id => ({ owner: owners.get(id) });
  c.claimBridgeThread = id => owners.set(id, 'khlink');
  c.markDesktopThread = id => owners.set(id, 'desktop');
  c.emit = c.log = () => {};
  c.currentRolloutOffset = () => 0;
  c.readThreadSettings = () => ({ model: 'model', effort: 'high', permissionMode: 'auto' });
  c.desktopAdapter = c.codexDesktopSteer = c.codexDesktopAnswer = new Proxy({}, {
    get: (_, name) => () => { windows.push(name); throw new Error('不应访问桌面窗口'); },
  });
  c.codex = { request: async (method, params) => {
    calls.push([method, params]);
    return reply ? reply(method, params) : { turn: { id: 'turn1' } };
  } };
  return { c, calls, windows, owners };
}

function send(c, action, requestId, args = {}) {
  return c.command({ action, requestId, args: { threadId: 'chat', driverMode: 'background', text: '进展如何？', ...args } }, 'phone');
}

async function persistentFixture(t) {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { CodexSettingsStore } = require('../src/codex-settings-store');
  await require('../src/crypto').ready();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-test-codex-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return (key = Buffer.alloc(32, 7)) => {
    const worker = fixture();
    worker.c.codexSettingsStore = new CodexSettingsStore(dir, key);
    worker.c.codexSettingsStore.restore(worker.c.threadState);
    return worker;
  };
}

test('a handover retains unsent settings of the original empty thread and respects later desktop changes', async t => {
  const reopen = await persistentFixture(t);
  const { c } = reopen();
  await send(c, 'settings.set', 'set', { settings: { model: 'chosen', effort: 'medium', permissionMode: 'manual', collaborationMode: 'plan' } });
  const fresh = reopen();
  fresh.c.readThreadSettings = () => null;
  await fresh.c.startTurn({ threadId: 'chat', text: '去几天合适？' });
  const [[method, turn]] = fresh.calls;
  assert.deepEqual([method, turn.threadId, turn.model, turn.effort, turn.collaborationMode.mode, turn.approvalPolicy],
    ['turn/start', 'chat', 'chosen', 'medium', 'plan', 'untrusted']);
  assert.deepEqual(fresh.windows, []);
  assert.equal(fresh.c.threadState.has('other'), false);
  assert.equal(reopen(Buffer.alloc(32, 8)).c.threadState.has('chat'), false);
  const later = reopen();
  later.c.readThreadSettings = () => ({ model: 'desktop', effort: 'low', permissionMode: 'manual', collaborationMode: 'default', settingsObservedAt: Date.now() + 1000 });
  await later.c.startTurn({ threadId: 'chat', text: '推荐哪座园林？' });
  assert.equal(later.calls[0][1].model, 'desktop');
  assert.equal(later.calls[0][1].effort, 'low');
  assert.equal(later.calls[0][1].collaborationMode.mode, 'default');
  const opened = reopen();
  opened.c.readThreadSettings = () => null;
  await opened.c.executeCommand({ action: 'thread.settings.read', args: { threadId: 'chat' } });
  const newer = { model: 'desktop', effort: 'high', permissionMode: 'manual' };
  opened.c.publishRolloutThreadSettings('chat', newer, Date.now() + 1000);
  opened.c.publishRolloutThreadSettings('chat', { ...newer, model: 'stale' }, Date.now() - 5000);
  await opened.c.startTurn({ threadId: 'chat', text: '接下来去哪里？' });
  assert.equal(opened.calls[0][1].model, 'desktop');
  assert.equal(opened.calls[0][1].effort, 'high');
});

test('queued edits survive handover, retry only on the original background thread and stay settled on a second restart', async t => {
  const reopen = await persistentFixture(t);
  const { c, owners } = reopen();
  owners.set('chat', 'desktop');
  c.desktopStatuses.set('chat', 'desktop_running');
  for (const settings of [{ model: 'chosen', serviceTier: 'fast' }, { effort: 'low', permissionMode: 'manual' }]) {
    assert.equal((await send(c, 'settings.set', 'edit', { settings })).queued, true);
  }
  const recovered = reopen();
  recovered.c.threadState.get('chat').activeTurnId = 'keep-this-turn';
  await recovered.c.retryPendingDesktopSettings();
  assert.equal(recovered.c.threadState.get('chat').activeTurnId, 'keep-this-turn');
  assert.deepEqual(recovered.calls.map(([method, p]) => [method, p.threadId, p.model, p.effort, p.serviceTier, p.approvalPolicy]),
    [['thread/settings/update', 'chat', 'chosen', 'low', 'fast', 'untrusted']]);
  assert.deepEqual(recovered.windows, []);
  const next = reopen();
  await next.c.retryPendingDesktopSettings();
  assert.deepEqual(next.calls, []);
});

test('model-only edits and restart keep the read-only sandbox of the original conversation', async t => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
  const reopen = await persistentFixture(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-test-readonly-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'rollout.jsonl');
  fs.writeFileSync(file, JSON.stringify({ timestamp: new Date(Date.now() - 60000).toISOString(), type: 'event_msg',
    payload: { type: 'thread_settings_applied', thread_settings: { model: 'old', approval_policy: 'never',
      permission_profile: { type: 'managed', network: 'restricted', file_system: { type: 'restricted',
        entries: [{ path: { type: 'special', value: { kind: 'root' } }, access: 'read' }] } } } } }));
  function worker() {
    const w = reopen();
    w.c.readThreadSettings = Connector.prototype.readThreadSettings;
    w.c.rolloutFilesByThread = new Map([['chat', file]]);
    return w;
  }
  const original = worker();
  assert.equal(original.c.readThreadSettings('chat').sandboxPolicy, 'readOnly');
  assert.notEqual(original.c.readThreadSettings('chat').permissionMode, 'yolo');
  await send(original.c, 'settings.set', 'model-change', { settings: { model: 'chosen', effort: 'low' } });
  const { c, calls } = worker();
  await c.resumeThreadForBackground({ threadId: 'chat' });
  await c.startTurn({ threadId: 'chat', text: '推荐一个园林？' });
  assert.equal(calls[0][1].sandbox, 'read-only');
  assert.equal(calls[1][1].model, 'chosen');
  assert.equal(calls[1][1].approvalPolicy, 'never');
  assert.deepEqual(calls[1][1].sandboxPolicy, { type: 'readOnly', networkAccess: false });
  await send(c, 'settings.set', 'explicit-permission', { settings: { permissionMode: 'manual' } });
  const settings = await c.executeCommand({ action: 'thread.settings.read', args: { threadId: 'chat' } });
  assert.deepEqual([settings.permissionMode, settings.approvalPolicy, settings.sandboxPolicy], ['manual', 'untrusted', 'workspaceWrite']);
});

test('the first write on a newly created host thread works before a rollout exists, including after worker handover', async () => {
  const { c, calls } = fixture(method => {
    if (method === 'thread/start') return { thread: { id: 'chat' } };
    if (method === 'turn/start') return { turn: { id: 'first' } };
    throw new Error('no rollout found for thread id chat');
  });
  Object.assign(c.codex, { mode: 'host', ready: true, host: { state: { pid: 123 } } });
  c.threadParams = async () => ({ model: 'model' });
  let owner = null;
  c.claimBridgeThread = (_, lease) => { owner = { owner: 'khlink', hostPid: 123, ...lease }; };
  c.threadOwner = () => owner;
  for (const handover of [false, true]) {
    await c.executeCommand({ action: 'thread.new', args: { backend: 'codex' } });
    if (handover) c.threadState.clear();
    await c.startTurn({ threadId: 'chat', text: '去几天合适？' });
  }
  assert.deepEqual(calls.map(([method]) => method), ['thread/start', 'turn/start', 'thread/start', 'turn/start']);
});

test('late completions and retryable failures do not publish terminal state or release a newer turn', async () => {
  const { c } = fixture();
  const events = [];
  c.threadState.set('chat', { activeTurnId: 'current' });
  c.publishThreadStatus = (_id, status) => events.push(status);
  c.turnStatus = (_id, status) => status;
  c.emit = event => events.push(event);
  c.afterMobileTurn = async () => {};
  c.pushCodexUsage = async () => {};
  const notify = (method, id, extra) => c.onCodexNotification({ method, params: { threadId: 'chat', turn: { id }, ...extra } });
  notify('turn/completed', 'previous');
  notify('turn/failed', 'current', { willRetry: true });
  assert.deepEqual(events, []);
  assert.equal(c.threadState.get('chat').activeTurnId, 'current');
  assert.equal(c.protocolTerminalTurns?.get('chat'), undefined);
  notify('turn/interrupted', 'current');
  notify('turn/interrupted', 'current');
  await c.withThreadTurnLock('chat', () => {});
  assert.equal(c.threadState.get('chat').activeTurnId, null);
  assert.equal(c.protocolTerminalTurns.get('chat'), 'current');
  assert.equal(events.filter(event => event === 'control.release').length, 1);
});

test('an unsubscribed warm thread resumes its original subscription before a new write', async () => {
  const { c, calls } = fixture((method, params) => method === 'thread/resume'
    ? { thread: { id: params.threadId } } : { turn: { id: 'second' } });
  c.threadState.set('chat', { model: 'model', permissionMode: 'manual', needsCodexSubscription: true });
  await c.startTurn({ threadId: 'chat', text: 'after the question' });
  assert.deepEqual(calls.map(([method]) => method), ['thread/resume', 'turn/start']);
  assert.deepEqual(calls[0][1], { threadId: 'chat', excludeTurns: true });
  assert.equal(c.threadState.get('chat').activeTurnId, 'second');
});

test('a wrong-thread resume cannot deliver the pending message', async () => {
  const { c, calls } = fixture(() => ({ thread: { id: 'other' } }));
  c.threadState.set('chat', { model: 'model', permissionMode: 'manual', needsCodexSubscription: true });
  await assert.rejects(c.startTurn({ threadId: 'chat', text: 'pending' }, () => assert.fail('write')), { delivery: 'not_sent' });
  assert.equal(calls.length, 1);
});

test('a retained host protects an unwritten thread and verifies its identity after a lease recovery', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'khlink-empty-thread-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const thread = { id: 'chat', path: path.join(dir, 'rollout.jsonl'), preview: '', status: { type: 'idle' } };
  const { c, calls } = fixture(method => {
    if (method === 'thread/loaded/list') return { data: ['chat'] };
    if (method === 'thread/read') return { thread };
    if (method === 'thread/resume') throw new Error('no rollout found for thread id chat');
    if (method === 'turn/start') return { turn: { id: 'first' } };
    assert.fail(method);
  });
  Object.assign(c.codex, { mode: 'host', ready: true, host: { state: { pid: 123 } } });
  c.threadOwner = () => ({ owner: 'khlink', source: 'bridge_recovered', hostPid: 123 });
  assert.equal(await c.codexHostHasActiveWork(), true);
  thread.id = 'wrong';
  await assert.rejects(c.startTurn({ threadId: 'chat', text: '周末去苏州' }), { delivery: 'not_sent' });
  thread.id = 'chat';
  await c.startTurn({ threadId: 'chat', text: '周末去苏州' });
  assert.equal(calls.filter(([method]) => method === 'turn/start').length, 1);
  fs.writeFileSync(thread.path, '{}\n');
  assert.equal(await c.codexHostHasActiveWork(), false);
});

test('native preference sends in background, resumes native settings and retains image input', async () => {
  let loaded = false;
  const { c, calls, windows } = fixture(method => {
    if (method === 'thread/resume') { loaded = true; return {}; }
    if (!loaded) throw Object.assign(new Error('thread not found'), { delivery: 'not_sent' });
    return { turn: { id: 'turn1' } };
  });
  c.workbenchApi = { effectiveDriverMode(backend, explicit, id) {
    assert.deepEqual([backend, explicit, id], ['codex', undefined, 'chat']); return 'background';
  } };
  const attachments = [{ path: 'C:/work/chart.png', mimeType: 'image/png', name: 'chart.png' }];
  const result = await send(c, 'turn.start', 'r1', { driverMode: undefined, attachments });
  assert.equal(result.accepted, true);
  assert.equal(result.queued, false);
  assert.deepEqual(calls.map(([method]) => method), ['turn/start', 'thread/resume', 'turn/start']);
  assert.deepEqual(calls[1][1], { threadId: 'chat', excludeTurns: true });
  assert.equal(calls[2][1].approvalPolicy, 'on-request');
  assert.ok(calls[2][1].input.some(part => part.type === 'localImage' && part.path === attachments[0].path));
  assert.deepEqual(windows, []);
});

test('concurrent sends serialize; an owned running turn accepts a queued steer exactly once', async () => {
  const { c, calls, windows } = fixture();
  const results = await Promise.all([send(c, 'turn.start', 'r1'), send(c, 'followup.enqueue', 'r2')]);
  assert.equal(results[0].queued, false);
  assert.equal(results[1].item.state, 'pending');
  const row = c.followups.get('r2');
  assert.equal(row.driverMode, 'background');
  assert.deepEqual(calls.map(([method]) => method), ['turn/start']);
  const res = await send(c, 'followup.steer', 'click', { id: 'r2' });
  assert.equal(res.accepted, true);
  const again = await send(c, 'followup.steer', 'click2', { id: 'r2' });
  assert.equal(again.alreadyStarted, true);
  assert.deepEqual(calls.map(([method]) => method), ['turn/start', 'turn/steer']);
  assert.equal(calls[1][1].expectedTurnId, 'turn1');
  assert.deepEqual(windows, []);
});

test('running and idle external writers receive one same-thread native ticket in background', async () => {
  for (const status of ['desktop_running', 'completed']) {
    const { c, calls, windows } = fixture((method, params) => {
      if (method === 'thread/queue/add') return { queuedSubmission: { id: 'ticket', clientUserMessageId: params.clientUserMessageId } };
      throw Object.assign(new Error('already open in another application'), { delivery: 'not_sent' });
    });
    c.desktopStatuses.set('chat', status);
    const res = await send(c, 'turn.start', 'r1');
    assert.equal(res.item.state, 'desktop_queued');
    assert.equal(res.item.queuedInOriginalCodex, true);
    assert.equal((await send(c, 'turn.start', 'r1')).duplicate, true);
    await c.dispatchFollowup(c.followups.get('r1'));
    const tickets = calls.filter(([method]) => method === 'thread/queue/add');
    assert.equal(tickets.length, 1);
    assert.equal(tickets[0][1].threadId, 'chat');
    assert.equal(tickets[0][1].clientUserMessageId, 'r1');
    assert.deepEqual(windows, []);
  }
});

for (const named of [false, true]) {
  test(`model-only edit and restart preserve the original ${named ? 'named' : 'workspace'} policy`, async t => {
    const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
    const reopen = await persistentFixture(t);
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-policy-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const extra = path.join(cwd, 'resources'), file = path.join(cwd, 'rollout.jsonl');
    const entries = [
      { access: 'read', path: { type: 'special', value: { kind: 'root' } } },
      { access: 'write', path: { type: 'path', path: cwd } },
      { access: 'write', path: { type: 'path', path: extra } },
      { access: 'write', path: { type: 'special', value: { kind: 'tmpdir' } } },
    ];
    const profile = { type: 'managed', network: 'restricted', file_system: { type: 'restricted', entries } };
    fs.writeFileSync(file, JSON.stringify({ timestamp: new Date(Date.now() - 60000).toISOString(), type: 'event_msg',
      payload: { type: 'thread_settings_applied', thread_settings: { model: 'old', cwd, approval_policy: 'on-request',
        approvals_reviewer: 'user', permission_profile: profile, active_permission_profile: named ? { id: 'project-profile' } : null } } }));
    function worker() {
      const w = reopen();
      w.c.readThreadSettings = Connector.prototype.readThreadSettings;
      w.c.rolloutFilesByThread = new Map([['chat', file]]);
      return w;
    }
    const original = worker();
    await send(original.c, 'settings.set', 'change', { settings: { model: 'chosen', effort: 'medium' } });
    const { c, calls, windows } = worker();
    const display = await send(c, 'thread.settings.read', 'read');
    assert.equal(display.permissionMode, 'manual');
    assert.equal(display.nativeCodexPolicy, undefined);
    await c.resumeThreadForBackground({ threadId: 'chat' });
    await c.startTurn({ threadId: 'chat', text: '推荐一条散步路线' });
    const [resume, turn] = calls.map(call => call[1]);
    for (const request of [resume, turn]) {
      assert.equal(request.threadId, 'chat');
      assert.equal(request.approvalsReviewer, 'user');
      assert.equal(request.approvalPolicy, 'on-request');
    }
    assert.equal(turn.model, 'chosen');
    assert.equal(turn.effort, 'medium');
    assert.equal(resume.config.model_reasoning_effort, 'medium');
    if (named) {
      assert.equal(resume.permissions, 'project-profile');
      assert.equal(turn.permissions, 'project-profile');
      assert.equal(resume.sandbox, undefined);
      assert.equal(turn.sandboxPolicy, undefined);
    } else {
      assert.deepEqual(resume.config.sandbox_workspace_write, { writable_roots: [extra], network_access: false, exclude_slash_tmp: true, exclude_tmpdir_env_var: false });
      assert.deepEqual(turn.sandboxPolicy, { type: 'workspaceWrite', writableRoots: [extra], networkAccess: false, excludeSlashTmp: true, excludeTmpdirEnvVar: false });
    }
    assert.deepEqual(windows, []);
  });
}

test('an unnamed scope with a custom restriction cannot be replayed as generic workspace write', async () => {
  const { nativeCodexPolicy, nativePermissionParams } = require('../src/codex-native-permissions');
  const ctx = { cwd: '/work', approval_policy: 'on-request', approvals_reviewer: 'user',
    permission_profile: { type: 'managed', network: 'restricted', file_system: { type: 'restricted', entries: [
      { access: 'read', path: { type: 'special', value: { kind: 'root' } } },
      { access: 'write', path: { type: 'path', path: '/work' } },
      { access: 'none', path: { type: 'path', path: '/work/private' } },
    ] } } };
  const policy = nativeCodexPolicy(ctx, null, false, false, ctx.approval_policy);
  for (const resume of [true, false]) assert.throws(() => nativePermissionParams(policy, resume), { delivery: 'not_sent' });
  const projection = nativeCodexPolicy(ctx, { type: 'readOnly' }, true, false, ctx.approval_policy);
  assert.throws(() => nativePermissionParams(projection), { delivery: 'not_sent' });
});

test('legacy rollout uses snake case for its workspace restrictions', () => {
  const { nativeCodexPolicy, nativePermissionParams } = require('../src/codex-native-permissions');
  const policy = nativeCodexPolicy({ approvals_reviewer: 'user' }, { type: 'workspace-write',
    writable_roots: ['/projects/shared'], exclude_slash_tmp: true, exclude_tmpdir_env_var: false, network_access: false }, false, false, 'on-request');
  assert.deepEqual(nativePermissionParams(policy).sandboxPolicy, { type: 'workspaceWrite', writableRoots: ['/projects/shared'],
    excludeSlashTmp: true, excludeTmpdirEnvVar: false, networkAccess: false });
});

test('an unconfirmed native queue write only recovers an exact receipt and does not enqueue again', async () => {
  const { c, calls, windows } = fixture((method) => {
    if (method === 'thread/resume') throw new Error('active writer');
    if (method === 'thread/queue/add') throw Object.assign(new Error('lost receipt'), { delivery: 'uncertain' });
    if (method === 'thread/queue/list') return { data: [{ id: 'ticket', clientUserMessageId: 'r1' }] };
    if (method === 'thread/loaded/list') return { data: [] };
    throw new Error(method);
  });
  c.desktopStatuses.set('chat', 'desktop_running');
  const first = await send(c,'turn.start','r1');
  assert.equal(first.uncertain, true);
  Object.assign(c.codex, {mode:'host', ready:true});
  c.followups.get('r1').writerProbeAfter = 0;
  await c.reconcileCodexProtocolFollowups();
  assert.equal(c.followups.get('r1').codexQueueId, 'ticket');
  assert.equal(c.followups.get('r1').state, 'desktop_queued');
  assert.equal(calls.filter(([m])=>m==='thread/queue/add').length, 1);
  assert.deepEqual(windows, []);
});

test('a stale external running badge does not block an idle released writer', async () => {
  const { c, calls, windows } = fixture(method => {
    if (method === 'thread/resume') return { thread: { id: 'chat', status: { type: 'idle' } } };
    assert.equal(method, 'turn/start');
    return { turn: { id: 'next' } };
  });
  c.desktopStatuses.set('chat', 'desktop_running');
  const sent = await send(c, 'turn.start', 'stale');
  assert.equal(sent.accepted, true);
  assert.equal(c.followups.get('stale').state, 'started');
  assert.deepEqual(calls.map(([method]) => method), ['thread/resume', 'turn/start']);
  assert.deepEqual(windows, []);
});

test('an explicit one-message handoff submits a blocked text once without changing its thread preference', async () => {
  const { c, calls } = fixture(method => { throw new Error(method === 'thread/resume' ? 'active writer' : 'method not found'); });
  c.desktopStatuses.set('chat', 'desktop_running');
  await send(c, 'turn.start', 'blocked', { title: '独立对话' });
  let windowCalls = 0;
  c.codexDesktopSteer = { steer: async request => {
    windowCalls++;
    assert.equal(request.threadId, 'chat');
    assert.equal(request.mode, 'steer');
    assert.ok(request.canSubmit());
    return { code: 'sent', delivery: 'confirmed' };
  } };
  await c.dispatchFollowup(c.followups.get('blocked'));
  assert.equal(windowCalls, 0);
  c.workbenchApi = { effectiveDriverMode: () => 'background' };
  calls.length = 0;
  const click = () => send(c, 'followup.steer', 'clicked', { id: 'blocked', sendViaWindowOnce: true });
  const [one, two] = await Promise.all([click(), click()]);
  assert.ok(one.accepted);
  assert.ok(two.accepted);
  assert.ok((await click()).alreadyStarted);
  assert.equal(windowCalls, 1);
  assert.equal(c.followups.get('blocked').state, 'started');
  assert.deepEqual(calls, []);
});

function ownerQueued(windowResult, addAgain) {
  let adds = 0;
  const f = fixture((method, params) => {
    if (method === 'thread/queue/add') {
      if (++adds > 1 && addAgain) return addAgain();
      return { queuedSubmission: { id: 'ticket' + adds, clientUserMessageId: params.clientUserMessageId } };
    }
    if (method === 'thread/queue/delete') return { deleted: true };
    throw Object.assign(new Error('already open in another application'), { delivery: 'not_sent' });
  });
  f.c.workbenchApi = { effectiveDriverMode: () => 'background' };
  f.c.desktopStatuses.set('chat', 'desktop_running');
  f.requests = [];
  f.c.codexDesktopSteer = { steer: async request => { f.requests.push(request); assert.ok(request.canSubmit()); return windowResult; } };
  f.click = () => send(f.c, 'followup.steer', 'clicked', { id: 'r1', sendViaWindowOnce: true });
  return f;
}

test('one tap moves a message from the original Codex queue into the running turn in background mode', async () => {
  const { c, calls, requests, click } = ownerQueued({ code: 'steer_accepted', delivery: 'confirmed' });
  assert.equal((await send(c, 'turn.start', 'r1', { title: '独立对话' })).item.queuedInOriginalCodex, true);
  assert.deepEqual((await send(c, 'followup.steer', 'plain', { id: 'r1' })).deferred, true);
  assert.equal(requests.length, 0);
  const [one, two] = await Promise.all([click(), click()]);
  assert.ok(one.accepted && two.accepted);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].mode, 'steer');
  assert.equal(c.followups.get('r1').state, 'started');
  assert.deepEqual(calls.filter(([m]) => m === 'thread/queue/delete').map(([, p]) => p.queuedSubmissionId), ['ticket1']);
  assert.equal(calls.filter(([m]) => m === 'thread/queue/add').length, 1);
});

test('a window that cannot take the tapped message gives it back to the background queue once', async () => {
  const kept = ownerQueued({ code: 'draft_present', delivery: 'not_sent' });
  await send(kept.c, 'turn.start', 'r1', { title: '独立对话' });
  const result = await kept.click();
  assert.equal(result.accepted, false);
  assert.match(result.item.reason, /草稿/);
  assert.equal(result.item.queuedInOriginalCodex, true);
  assert.equal(kept.c.followups.get('r1').codexQueueId, 'ticket2');
  assert.equal(kept.c.followups.get('r1').steerRetryAt, null);

  const refused = ownerQueued({ code: 'desktop_not_ready', delivery: 'not_sent' },
    () => { throw Object.assign(new Error('method not found'), { delivery: 'not_sent' }); });
  await send(refused.c, 'turn.start', 'r1', { title: '独立对话' });
  assert.match((await refused.click()).reason, /没有打开/);
  assert.equal(refused.c.followups.get('r1').state, 'pending');
  assert.equal(refused.c.followups.get('r1').driverMode, 'background');
});

test('a tapped message the window kept or did not confirm is never sent twice', async () => {
  const kept = ownerQueued({ code: 'steer_deferred', delivery: 'confirmed' });
  await send(kept.c, 'turn.start', 'r1', { title: '独立对话' });
  assert.equal((await kept.click()).item.queuedInOriginalCodex, undefined);
  assert.ok((await kept.click()).unavailable);
  assert.match((await send(kept.c, 'followup.steer', 'plain', { id: 'r1' })).reason, /窗口排队/);
  assert.equal(kept.requests.length, 1);

  const unsure = ownerQueued({ code: 'delivery_uncertain', delivery: 'uncertain' });
  await send(unsure.c, 'turn.start', 'r1', { title: '独立对话' });
  assert.ok((await unsure.click()).uncertain);
  assert.ok((await unsure.click()).unavailable);
  await unsure.c.dispatchFollowup(unsure.c.followups.get('r1'));
  assert.equal(unsure.requests.length, 1);
  assert.equal(unsure.calls.filter(([m]) => m === 'thread/queue/add').length, 1);
});

test('a message with files stays in the queue instead of using the window', async () => {
  const f = ownerQueued({ code: 'steer_accepted', delivery: 'confirmed' });
  await send(f.c, 'turn.start', 'r1', { title: '独立对话' });
  f.c.followups.update('r1', { attachments: [{ path: 'C:/work/a.png', mimeType: 'image/png' }] });
  assert.match((await f.click()).reason, /附件/);
  assert.equal(f.requests.length, 0);
  assert.equal(f.c.followups.get('r1').state, 'desktop_queued');
});

test('a declined window write remains queued in background and an uncertain write cannot replay', async () => {
  const { c, calls } = fixture(method => { throw new Error(method === 'thread/resume' ? 'active writer' : 'method not found'); });
  c.desktopStatuses.set('chat', 'desktop_running');
  await send(c, 'turn.start', 'blocked', { title: '独立对话' });
  let attempts = 0;
  c.codexDesktopSteer = { steer: async () => ++attempts === 1
    ? { delivery: 'not_sent', code: 'draft_present' }
    : { delivery: 'uncertain', code: 'delivery_uncertain' } };
  const click = () => send(c, 'followup.steer', 'clicked', { id: 'blocked', driverMode: 'foreground', sendViaWindowOnce: true });
  assert.ok((await click()).deferred);
  assert.equal(c.followups.get('blocked').state, 'pending');
  assert.ok((await click()).uncertain);
  assert.ok((await click()).unavailable);
  await c.dispatchFollowup(c.followups.get('blocked'));
  assert.equal(attempts, 2);
  assert.deepEqual(calls.map(([method]) => method), ['thread/resume', 'thread/queue/add']);
});

test('missing write receipt is uncertain and never sent again on retry', async () => {
  const { c, calls, windows } = fixture(() => { throw Object.assign(new Error('turn/start timed out'), { delivery: 'uncertain' }); });
  const result = await send(c, 'turn.start', 'r1');
  assert.equal(result.uncertain, true);
  Object.assign(c.codex, { mode: 'host', ready: true });
  await c.reconcileCodexProtocolFollowups();
  assert.equal((await send(c, 'followup.steer', 'manual', { id: 'r1' })).uncertain, true);
  await c.dispatchFollowup(c.followups.get('r1'));
  assert.equal((await send(c, 'turn.start', 'r1')).duplicate, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(windows, []);
});

test('background phone answers protocol questions directly and identifies questions owned by another app', async () => {
  const { c, windows } = fixture();
  c.workbenchApi = { effectiveDriverMode: () => 'background' };
  for (const action of ['claude.desktop.answer', 'codex.question.skip']) {
    await assert.rejects(send(c, action, action, { driverMode: undefined }), /原窗口/);
  }
  c.codex.serverRequests = new Map([['7', { id: 7, method: 'item/tool/requestUserInput',
    params: { threadId: 'chat', questions: [{ id: 'q', question: '选哪一个？', options: [{ label: '一', description: '方案一' }] }] } }]]);
  const replies = [];
  c.codex.respond = (id, result) => replies.push([id, result]);
  c.publishThreadStatus = () => {};
  const answers = { q: { answers: ['一'] } };
  assert.equal(c.resolveApproval({ threadId: 'chat', rpcId: 7, answers }), true);
  assert.deepEqual(replies, [[7, { answers }]]);
  assert.deepEqual(windows, []);
});

function asyncCard(t, c, completed = false) {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-async-card-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'chat.jsonl');
  c.rolloutFilesByThread = new Map([['chat', file]]);
  const base = Date.now() - 10000;
  let n = 0;
  const record = (type, payload) => fs.appendFileSync(file, JSON.stringify({ type, payload,
    timestamp: new Date(base + ++n * 100).toISOString() }) + '\n');
  const edge = (type, turn = 'original-turn') => record('event_msg', { type, turn_id: turn });
  edge('task_started');
  record('response_item', { type: 'function_call', call_id: 'tea', name: 'request_user_input_async',
    arguments: JSON.stringify({ questions: [{ title: '选哪种茶？' }] }) });
  if (completed) edge('task_complete');
  const rows = [{ questionItemId: JSON.stringify(['request_user_input_async','tea',0]), question: '选哪种茶？', answer: '绿茶' }];
  return { edge, record, text: '<send_user_message_question_reply>' + JSON.stringify(rows) + '</send_user_message_question_reply>' };
}

test('a background phone answer resumes the exact unloaded thread after completion, including free text', async t => {
  let loaded = false;
  const { c, calls, windows } = fixture((method, params) => {
    if (method === 'thread/resume') { loaded = true; return { thread: { id: params.threadId } }; }
    if (!loaded) throw Object.assign(new Error('thread not found'), { delivery: 'not_sent' });
    return { turn: { id: 'answer-turn' } };
  });
  const { text } = asyncCard(t, c, true);
  c.workbenchApi = { effectiveDriverMode: () => 'background' };
  const answer = id => send(c, 'turn.steer', id, { driverMode: undefined, text, turnId: 'stale-phone-turn' });
  assert.equal((await answer('one')).accepted, true);
  assert.equal((await answer('two')).accepted, true);
  assert.equal(c.followups.get('two'), undefined);
  assert.deepEqual(calls.map(([method]) => method), ['turn/start','thread/resume','turn/start']);
  assert.ok(calls.every(([, p]) => p.threadId === 'chat'));
  assert.equal(calls.at(-1)[1].input[0].text, text);
  assert.deepEqual(windows, []);
});

test('live answers steer the asking turn; an answered, replaced or cancelled question never writes', async t => {
  for (const status of ['running','cancelled','newer','answered']) {
    const { c, calls, windows } = fixture(() => ({ turnId: 'original-turn' }));
    const { text, edge, record } = asyncCard(t, c);
    if (status === 'newer') { edge('task_complete'); edge('task_started','next-turn'); }
    if (status === 'cancelled') edge('turn_aborted');
    if (status === 'answered') record('event_msg', {type:'user_message',message:text});
    const res = await send(c, 'turn.steer', 'one', { text, turnId: 'other-turn' });
    assert.equal(res.accepted, status === 'running');
    assert.equal(calls.length, status === 'running' ? 1 : 0);
    if (calls.length) assert.equal(calls[0][1].expectedTurnId, 'original-turn');
    assert.deepEqual(windows, []);
  }
});

test('an answer the window holds goes through its question panel once, even in background mode', async t => {
  const { c, calls } = fixture(() => { throw Object.assign(new Error('already open in another application'), {delivery:'not_sent'}); });
  const { text, record } = asyncCard(t, c);
  record('response_item', { type: 'function_call', call_id: 'tea', name: 'request_user_input_async',
    arguments: JSON.stringify({ questions: [{ title: '选哪种茶？', options: ['绿茶', '红茶'] }] }) });
  c.codexQuestionThreadInfo = () => ({ title: '示例对话', file: c.rolloutFilesByThread.get('chat'), archivedNamesake: false });
  const panel = [];
  c.codexDesktopAnswer = { answer: async (args) => { panel.push(args); return { code: 'question_unavailable', delivery: 'not_sent' }; } };
  const first = await send(c, 'turn.steer', 'one', { text });
  assert.equal(calls.length, 1);
  assert.equal(panel.length, 1, JSON.stringify(c.followups.get('one')));
  assert.equal(panel[0].title, '示例对话');
  assert.equal(c.followups.get('one').state, 'failed', JSON.stringify(first));
  // A failed panel answer is never retried by itself.
  c.followups.update('one', { state: 'pending' });
  await c.dispatchFollowup(c.followups.get('one'));
  assert.equal(panel.length, 1);
  assert.equal(c.followups.get('one').state, 'pending');
  assert.match(c.followups.get('one').reason, /电脑上回答/);
});

test('without a window helper an answer the window holds waits, and a new turn invalidates it', async t => {
  const { c, calls } = fixture(() => { throw Object.assign(new Error('already open in another application'), {delivery:'not_sent'}); });
  c.codexDesktopAnswer = null;
  const { text, edge } = asyncCard(t, c, true);
  assert.equal((await send(c, 'turn.steer', 'one', { text })).item.state, 'pending');
  edge('task_started','new-turn');
  assert.equal((await c.dispatchFollowup(c.followups.get('one'))).state, 'failed');
  assert.deepEqual(calls.map(([method])=>method), ['turn/start']);
});

test('losing the acknowledgement for an async answer cannot cause another submission', async t => {
  const { c, calls } = fixture(() => { throw Object.assign(new Error('disconnected'), {delivery:'uncertain'}); });
  const { text } = asyncCard(t, c, true);
  assert.equal((await send(c,'turn.steer','one',{text})).uncertain,true);
  assert.equal((await send(c,'turn.steer','two',{text})).uncertain,true);
  assert.equal(calls.length,1);
});

test('a one-time permission decision stays scoped to one turn', () => {
  const { c } = fixture();
  c.publishThreadStatus = () => {};
  const permissions = { network: { enabled: true } };
  c.codex.serverRequests = new Map([['9',{id:9,method:'item/permissions/requestApproval',params:{threadId:'chat',permissions}}]]);
  const results = [];
  c.codex.respond = (id, result) => results.push(result);
  for (const decision of ['accept','acceptForSession','decline']) c.resolveApproval({threadId:'chat',rpcId:'9',decision});
  assert.deepEqual(results,[{permissions,scope:'turn'},{permissions,scope:'session'},{permissions:{},scope:'turn'}]);
});

test('background stop and settings never use native window controls', async () => {
  const { c, calls, windows, owners } = fixture();
  owners.set('chat', 'desktop'); c.desktopStatuses.set('chat', 'desktop_running');
  await assert.rejects(send(c, 'turn.stop', 'stop'), /原窗口/);
  const setting = await send(c, 'settings.set', 'settings', { settings: { effort: 'low' }, title: '会话' });
  assert.equal(setting.queued, true);
  c.desktopStatuses.set('chat', 'completed');
  c.threadState.get('chat').pendingDesktopSettingsNextRetryAt = 0;
  await c.retryPendingDesktopSettings();
  assert.deepEqual(calls.map(([method]) => method), ['thread/settings/update']);
  assert.deepEqual(windows, []);
});

test('a background conversation ignores a stale foreground model request from a group', async () => {
  const { c, calls, windows } = fixture();
  c.workbenchApi = { effectiveDriverMode: () => 'background' };
  const settings = { model: 'gpt-6.2-astra', effort: 'medium', permissionMode: 'manual', serviceTier: 'default' };
  await c.command({ action: 'settings.set', args: { threadId: 'chat', driverMode: 'foreground', title: '会话', settings } }, 'desktop-workbench');
  assert.deepEqual(windows, []);
  assert.equal(calls.length, 1);
  const [[method, update]] = calls;
  assert.deepEqual([method, update.threadId, update.model, update.effort, update.approvalPolicy, update.serviceTier],
    ['thread/settings/update', 'chat', settings.model, settings.effort, 'untrusted', 'default']);
});

test('creating an empty conversation preserves its chosen model and effort for the first real turn', async () => {
  const { c, calls, windows } = fixture(method => method === 'thread/start' ? { thread: { id: 'chat' } } : { turn: { id: 'turn1' } });
  const settings = { model: 'gpt-6.2-astra', effort: 'low', permissionMode: 'auto', cwd: 'work' };
  await c.executeCommand({ action: 'thread.new', args: settings });
  await send(c, 'turn.start', 'first');
  const [[create, config], [sendTurn, params]] = calls;
  assert.equal(create, 'thread/start');
  assert.deepEqual(config.config, { model_reasoning_effort: 'low' });
  assert.deepEqual([sendTurn, params.threadId, params.model, params.effort, params.approvalPolicy], ['turn/start', 'chat', settings.model, 'low', 'on-request']);
  assert.deepEqual(windows, []);
});

test('a background model change survives a long writer lock and later applies once', async () => {
  let locked = true;
  const { c, calls, windows, owners } = fixture(() => {
    if (locked) throw new Error('active writer');
    return {};
  });
  c.workbenchApi = { effectiveDriverMode: () => 'background' };
  owners.set('chat', 'khlink');
  const result = await send(c, 'settings.set', 'change', { settings: { model: 'gpt-6.2-astra' } });
  assert.equal(result.queued, true);
  for (let i = 0; i < 7; i++) {
    c.threadState.get('chat').pendingDesktopSettingsNextRetryAt = 0;
    await c.retryPendingDesktopSettings();
    assert.equal(c.threadState.get('chat').pendingDesktopSettings.model, 'gpt-6.2-astra');
  }
  locked = false;
  c.threadState.get('chat').pendingDesktopSettingsNextRetryAt = 0;
  await c.retryPendingDesktopSettings();
  assert.equal(c.threadState.get('chat').pendingDesktopSettings, null);
  assert.equal(c.threadState.get('chat').model, 'gpt-6.2-astra');
  assert.ok(calls.every(([method]) => method === 'thread/settings/update'));
  assert.deepEqual(windows, []);
});

test('a message after a pending model change still reaches a thread the Codex window holds', async () => {
  const { c, calls, windows, owners } = fixture(method => {
    if (method === 'thread/queue/add') return { queuedSubmission: { id: 'ticket', clientUserMessageId: 'msg' } };
    if (method === 'thread/loaded/list') return { data: [] };
    throw new Error('active writer');
  });
  owners.set('chat', 'desktop');
  c.desktopStatuses.set('chat', 'completed');
  const setting = await send(c, 'settings.set', 'change', { settings: { model: 'gpt-6.2-astra' } });
  assert.equal(setting.queued, true);
  await send(c, 'turn.start', 'msg');
  const row = c.followups.get('msg');
  assert.equal(row.state, 'desktop_queued');
  assert.equal(row.codexQueueId, 'ticket');
  assert.equal(calls.filter(([m]) => m === 'thread/queue/add').length, 1);
  assert.equal(c.threadState.get('chat').pendingDesktopSettings.model, 'gpt-6.2-astra');
  assert.deepEqual(windows, []);
});

test('a setting the held window blocks is applied in that window before the message joins its queue', async () => {
  const { c, calls, owners } = fixture(method => {
    if (method === 'thread/queue/add') return { queuedSubmission: { id: 'ticket', clientUserMessageId: 'msg' } };
    if (method === 'thread/loaded/list') return { data: [] };
    throw new Error('active writer');
  });
  const order = [];
  c.desktopAdapter = { settings: async request => { order.push(['window', request.title, request.effort]); return { ok: true }; } };
  c.desktopTitles = new Map([['chat', '03-5 策略研究']]);
  c.connectorRunsThread = () => false;
  owners.set('chat', 'desktop');
  c.desktopStatuses.set('chat', 'completed');
  await send(c, 'settings.set', 'change', { settings: { effort: 'xhigh' } });
  await send(c, 'turn.start', 'msg');
  calls.filter(([m]) => m === 'thread/queue/add').forEach(() => order.push(['queue']));
  assert.deepEqual(order, [['window', '03-5 策略研究', 'xhigh'], ['queue']]);
  assert.equal(c.threadState.get('chat').pendingDesktopSettings, null);
  assert.equal(c.threadState.get('chat').effort, 'xhigh');
  assert.equal(c.followups.get('msg').state, 'desktop_queued');
});

test('a window that will not take the setting is tried twice and the setting keeps waiting', async () => {
  const { c, calls, owners } = fixture(method => {
    if (method === 'thread/queue/add') return { queuedSubmission: { id: 'ticket', clientUserMessageId: 'msg' } };
    if (method === 'thread/loaded/list') return { data: [] };
    throw new Error('active writer');
  });
  let tries = 0;
  c.desktopAdapter = { settings: async () => { tries++; throw Object.assign(new Error('menu missing'), { code: 'menu_not_found' }); } };
  c.desktopTitles = new Map([['chat', '会话']]);
  c.connectorRunsThread = () => false;
  owners.set('chat', 'desktop');
  c.desktopStatuses.set('chat', 'completed');
  await send(c, 'settings.set', 'change', { settings: { effort: 'xhigh' } });
  await send(c, 'turn.start', 'msg');
  assert.equal(c.followups.get('msg').state, 'desktop_queued');
  for (let i = 0; i < 4; i++) {
    c.threadState.get('chat').pendingDesktopSettingsNextRetryAt = 0;
    await c.retryPendingDesktopSettings();
  }
  assert.equal(tries, 2);
  assert.equal(c.threadState.get('chat').pendingDesktopSettings.effort, 'xhigh');
  assert.equal(calls.filter(([m]) => m === 'thread/queue/add').length, 1);
});

test('settings queued before switching drivers keep separate edits and retry on the current background protocol', async () => {
  const { c, calls, windows } = fixture();
  let mode = 'foreground';
  c.workbenchApi = { effectiveDriverMode: () => mode };
  c.desktopStatuses.set('chat', 'desktop_running');
  const change = settings => c.command({ action: 'settings.set', args: { threadId: 'chat', title: '会话', settings } }, 'phone');
  await change({ model: 'gpt-6.2-astra', serviceTier: 'fast' });
  await change({ effort: 'medium' });
  mode = 'background';
  c.desktopStatuses.set('chat', 'completed');
  c.threadState.get('chat').pendingDesktopSettingsNextRetryAt = 0;
  await c.retryPendingDesktopSettings();
  assert.deepEqual(windows, []);
  assert.deepEqual(calls, [['thread/settings/update', { threadId: 'chat', model: 'gpt-6.2-astra', effort: 'medium', serviceTier: 'fast' }]]);
});

test('a Codex host disconnect before startup or submission keeps the same background send pending', async () => {
  const { c, calls, windows } = fixture(method => {
    assert.equal(method, 'turn/start');
    return { turn: { id: 'resumed' } };
  });
  c.codex.ready = false;
  c.codex.restart = async () => {};
  c.recoverCodex = async () => { throw new Error('Codex host handshake failed'); };
  const payload = { action: 'turn.start', requestId: 'host-down', args: { threadId: 'chat', driverMode: 'background', text: '测试断线恢复' } };
  const paused = await c.receiveCodexSend(payload, 'phone');
  assert.equal(paused.item.state, 'pending');
  assert.equal(paused.queued, true);
  assert.match(paused.item.reason, /自动发送/);
  assert.equal(calls.length, 0);
  c.codex.ready = true;
  await c.dispatchFollowup(c.followups.get(payload.requestId));
  assert.equal(c.followups.get(payload.requestId).state, 'started');
  assert.equal((await c.receiveCodexSend(payload, 'phone')).duplicate, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(windows, []);
});

test('a known pre-write Codex disconnect while reserving an original queue ticket can be retried once', async () => {
  let offline = true;
  const { c, calls } = fixture((method, params) => {
    if (method === 'thread/resume') throw new Error('active writer');
    assert.equal(method, 'thread/queue/add');
    if (offline) throw Object.assign(new Error('Codex app-server is unavailable'), { code: 'codex_unavailable', delivery: 'not_sent' });
    return { queuedSubmission: { id: 'ticket', clientUserMessageId: params.clientUserMessageId } };
  });
  c.desktopStatuses.set('chat', 'desktop_running');
  const result = await send(c, 'turn.start', 'offline-ticket');
  assert.equal(result.item.state, 'pending');
  offline = false;
  c.followups.update('offline-ticket', { writerProbeAfter: 0 });
  await c.dispatchFollowup(c.followups.get('offline-ticket'));
  assert.equal(c.followups.get('offline-ticket').codexQueueId, 'ticket');
  assert.equal(c.followups.get('offline-ticket').state, 'desktop_queued');
  assert.equal(calls.filter(([method]) => method === 'thread/queue/add').length, 2);
});

test('old local messages migrate once and previously submitted window rows are retained in background', async () => {
  const { c, calls, windows } = fixture();
  c.workbenchApi = { effectiveDriverMode: () => 'background' };
  const item = c.followups.add({ id: 'older', requestId: 'older', threadId: 'chat', text: '你好', mode: 'queue', state: 'pending' });
  await c.dispatchFollowup(item);
  assert.equal(c.followups.get('older').driverMode, 'background');
  assert.equal(c.followups.get('older').state, 'started');
  assert.equal(calls.filter(([m]) => m === 'turn/start').length, 1);
  c.followups.add({ id: 'in-window', threadId: 'chat', queueTransport: 'desktop', state: 'desktop_queued' });
  assert.equal((await c.cancelFollowup('in-window', 'phone', 'chat')).cancelled, false);
  assert.equal(c.followups.get('in-window').state, 'desktop_queued');
  assert.deepEqual(windows, []);
});

test('a phone steer cannot strand an explicit queue request behind an external writer', async () => {
  const { c, calls, windows } = fixture((method, params) => {
    if (method === 'thread/resume') throw new Error('thread chat already has an active writer');
    if (method === 'thread/queue/add') return { queuedSubmission: { id: 'ticket', clientUserMessageId: params.clientUserMessageId } };
    throw new Error('unexpected write');
  });
  c.desktopStatuses.set('chat', 'desktop_running');
  c.followups.add({ id: 'r1', requestId: 'r1', threadId: 'chat', text: '做得怎么样了？', state: 'pending',
    mode: 'queue', driverMode: 'background', queueRequested: true, waitingForCodexWriter: true, writerProbeAfter: Date.now() + 25000 });
  const click = () => send(c, 'followup.steer', 'click', { id: 'r1' });
  const [result] = await Promise.all([click(), click()]);
  assert.equal(result.deferred, true);
  assert.equal(result.item.queuedInOriginalCodex, true);
  assert.equal((await click()).deferred, true);
  assert.deepEqual(calls.map(([m]) => m), ['thread/resume', 'thread/queue/add']);
  assert.equal(calls[1][1].clientUserMessageId, 'r1');
  assert.deepEqual(windows, []);
});

test('a lost owner queue receipt after steer is uncertain and cannot be copied into a new turn', async () => {
  const { c, calls, windows } = fixture(method => {
    if (method === 'thread/resume') throw new Error('active writer');
    throw new Error('lost queue response');
  });
  c.desktopStatuses.set('chat', 'desktop_running');
  c.followups.add({ id: 'r1', requestId: 'r1', threadId: 'chat', text: '进度如何？', state: 'pending',
    mode: 'queue', driverMode: 'background', queueRequested: true });
  const click = () => send(c, 'followup.steer', 'click', { id: 'r1' });
  assert.equal((await click()).uncertain, true);
  await click();
  assert.deepEqual(calls.map(([m]) => m), ['thread/resume', 'thread/queue/add']);
  assert.deepEqual(windows, []);
});

test('a slow resume probe does not hold an explicit queue entry for repeated 30s probes', async () => {
  const { c, calls, windows } = fixture((method, params) => {
    if (method === 'thread/resume') throw Object.assign(new Error('thread/resume timed out'),
      { method, code: 'rpc_timeout', delivery: 'uncertain' });
    assert.equal(method, 'thread/queue/add');
    return { queuedSubmission: { id: 'ticket', clientUserMessageId: params.clientUserMessageId } };
  });
  c.desktopStatuses.set('chat', 'desktop_running');
  const sent = await send(c, 'followup.enqueue', 'slow');
  assert.equal(sent.item.queuedInOriginalCodex, true);
  assert.equal((await send(c, 'followup.steer', 'click', { id: 'slow' })).deferred, true);
  assert.deepEqual(calls.map(([m]) => m), ['thread/resume', 'thread/queue/add']);
  assert.deepEqual(windows, []);
});
