const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const agAcp = require('../src/backends/antigravity-acp');
const agSync = require('../src/backends/antigravity-sync');
const { WorkbenchApi, sanitizePrefs } = require('../src/workbench-api');

function makeTempDir(t, prefix = 'khlink-ag-acp-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createFakeAgySpawn(handler) {
  const launches = [];
  const spawnFn = (command, args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => {
      if (child.killed) return;
      child.killed = true;
      child.stdout.end();
      child.emit('exit', 0, 'SIGTERM');
    };
    let buf = '';
    const send = (msg) => child.stdout.write(`${JSON.stringify(msg)}\n`);
    child.stdin.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        const idx = buf.indexOf('\n');
        if (idx < 0) break;
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        handler(msg, send, child);
      }
    });
    launches.push({ command, args, options, child, send });
    return child;
  };
  return { spawnFn, launches };
}

test('expired Antigravity login confirms non-delivery without exposing the provider sign-in URL', async t => {
  const root = makeTempDir(t);
  const methods = [];
  const { spawnFn } = createFakeAgySpawn((msg, send, child) => {
    methods.push(msg.method);
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { version: '1.5.24' } } });
    } else if (msg.method === 'authenticate') {
      child.stderr.write('Open the following link to authenticate the ACP server: https://example.test/private-state\n');
      send({ id: msg.id, error: { code: -32000, message: 'Sign-in required' } });
    }
  });
  const client = new agAcp.AntigravityAcp({ executablePath: process.execPath, configDir: root, spawnFn });
  await assert.rejects(client.newSession(root), error => {
    assert.equal(error.code, 'agy-auth-required');
    assert.equal(error.delivery, 'not_sent');
    assert.equal(error.data, undefined);
    assert.match(error.message, /应用运行方式/);
    return true;
  });
  assert.deepEqual(methods, ['initialize', 'authenticate']);
  assert.doesNotMatch(client.stderrTail, /example\.test|private-state/);
});

test('ACP process exit keeps diagnostics and omits sign-in URLs', async t => {
  const root = makeTempDir(t);
  const { spawnFn } = createFakeAgySpawn((msg, send, child) => {
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { version: '1.5.24' } } });
    } else if (msg.method === 'authenticate') {
      child.stderr.write('Open the following link to authenticate ');
      child.stderr.write('the ACP server: https://example.test/private-state\n');
      child.stderr.write('Sign-in required: https://example.test/other-private-state\n');
      child.kill();
    }
  });
  const client = new agAcp.AntigravityAcp({ executablePath: process.execPath, configDir: root, spawnFn });
  let exitMessage = '';
  client.on('exit', error => { exitMessage = error.message; });
  await assert.rejects(client.newSession(root), { code: 'agy-auth-required', delivery: 'not_sent' });
  assert.match(exitMessage, /Sign-in required/);
  assert.doesNotMatch(exitMessage, /example\.test|private-state/);
});

test('an uncached conversation and a replaced ACP process leave no stale reload markers', () => {
  const client = {
    attached: new Set(['cached']),
    dirtySessions: new Set(),
    isRunning: () => true,
    detach(id) {
      this.attached.delete(id);
      this.dirtySessions.add(id);
    },
  };
  const ctx = {
    ...agSync.methods,
    _antigravityAcpClient: client,
    antigravityAcpRunning: new Map([['other-chat', {}]]),
    antigravityThreads: new Map(),
  };
  ctx.releaseAntigravityAcpSession('uncached');
  assert.equal(client.dirtySessions.has('uncached'), false);
  ctx.releaseAntigravityAcpSession('cached');
  assert.equal(ctx._antigravityAcpDirtySessions.has('cached'), true);
  ctx.handleAntigravityAcpExit();
  assert.equal(ctx._antigravityAcpDirtySessions.size, 0);
});

test('resolveAgyBinary discovers explicit, managed, and T3-cached official binaries in order', (t) => {
  const root = makeTempDir(t);
  const binName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const explicit = path.join(root, 'explicit', binName);
  fs.mkdirSync(path.dirname(explicit), { recursive: true });
  fs.writeFileSync(explicit, 'stub');
  if (process.platform !== 'win32') fs.chmodSync(explicit, 0o755);

  const hit1 = agAcp.resolveAgyBinary({ explicitPath: explicit, homeDir: root, env: {} });
  assert.deepEqual(hit1, { path: explicit, source: 'config' });

  const releaseId = 'a'.repeat(64);
  const t3Dir = path.join(root, '.t3', 'tools', 'antigravity-acp', `${process.platform}-${process.arch}`);
  const t3Bin = path.join(t3Dir, 'versions', releaseId, binName);
  fs.mkdirSync(path.dirname(t3Bin), { recursive: true });
  fs.writeFileSync(t3Bin, 'stub');
  if (process.platform !== 'win32') fs.chmodSync(t3Bin, 0o755);
  fs.writeFileSync(path.join(t3Dir, 'active.json'), JSON.stringify({ releaseId }));

  const hit2 = agAcp.resolveAgyBinary({ homeDir: root, env: {} });
  assert.deepEqual(hit2, { path: t3Bin, source: 't3-cache' });

  const empty = makeTempDir(t, 'khlink-ag-none-');
  assert.equal(agAcp.resolveAgyBinary({ homeDir: empty, env: {} }), null);
});

test('version checks gate open ACP models (>=1.5.1) and prompt steering (>=1.5.0)', () => {
  assert.equal(agAcp.supportsOpenAcpModels('1.5.23'), true);
  assert.equal(agAcp.supportsOpenAcpModels('1.5.1'), true);
  assert.equal(agAcp.supportsOpenAcpModels('1.5.0'), false);
  assert.equal(agAcp.supportsOpenAcpModels('agy_acp_server_1.1.1'), false);
  assert.equal(agAcp.supportsPromptSteering('1.5.0'), true);
  assert.equal(agAcp.supportsPromptSteering('1.4.9'), false);
});

test('acpCatalogFromSession maps configOptions, per-model effort subsets, and permissions cleanly', () => {
  const shaped = agAcp.acpCatalogFromSession({
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: 'gemini-4-neon',
        options: [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
          { value: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: 'high',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'Extra' },
        ],
      },
      {
        id: 'mode',
        category: 'mode',
        currentValue: 'accept-edits',
        options: [
          { value: 'default', name: 'Default' },
          { value: 'accept-edits', name: 'Accept edits' },
          { value: 'auto', name: 'Auto' },
          { value: 'plan', name: 'Plan' },
        ],
      },
    ],
    models: {
      currentModelId: 'gemini-4-neon-high',
      availableModels: [
        { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
        { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
        { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
        { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
        { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
        { modelId: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
      ],
    },
  });

  assert.equal(shaped.settings.model, 'antigravity/gemini-4-neon');
  assert.equal(shaped.settings.effort, 'high');
  assert.equal(shaped.settings.permissionMode, 'Accept Edits');
  const models = shaped.catalog.groups[0].models;
  assert.deepEqual(models[0].reasoning.efforts.map((e) => e.id), ['low', 'high', 'xhigh']);
  assert.deepEqual(models[1].reasoning.efforts.map((e) => e.id), ['medium', 'high']);
  assert.equal(models[2].reasoning, null);
  assert.ok(shaped.permissionCatalog.options.some((p) => p.value === 'Turbo'));
});

test('parseAcpPermission distinguishes tool approvals from interaction_* questions and maps elicitation forms', () => {
  const approval = agAcp.parseAcpPermission(42, {
    sessionId: 'sess-1',
    toolCall: { toolCallId: 'call-9', kind: 'execute', title: 'Run command', rawInput: { CommandLine: 'git status' } },
    options: [
      { optionId: 'opt-once', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'opt-always', kind: 'allow_always', name: 'Allow always' },
      { optionId: 'opt-deny', kind: 'reject_once', name: 'Deny' },
    ],
  });
  assert.equal(approval.kind, 'approval');
  assert.match(approval.summary, /git status/);
  assert.deepEqual(agAcp.chooseAcpPermissionOutcome(approval.options, 'accept'), { outcome: { outcome: 'selected', optionId: 'opt-once' } });
  assert.deepEqual(agAcp.chooseAcpPermissionOutcome(approval.options, 'acceptForSession'), { outcome: { outcome: 'selected', optionId: 'opt-always' } });
  assert.deepEqual(agAcp.chooseAcpPermissionOutcome(approval.options, 'decline'), { outcome: { outcome: 'selected', optionId: 'opt-deny' } });

  const question = agAcp.parseAcpPermission(43, {
    sessionId: 'sess-1',
    toolCall: { toolCallId: 'interaction_7', title: '选择发布方式' },
    options: [
      { optionId: 'local', kind: 'allow_once', name: '仅本机试用' },
      { optionId: 'pub', kind: 'allow_once', name: '公开发布' },
    ],
  });
  assert.equal(question.kind, 'question');
  assert.equal(question.waiting.questions[0].options.length, 2);

  const elicit = agAcp.parseAcpElicitation(44, {
    sessionId: 'sess-1',
    mode: 'form',
    message: '请选择配置',
    requestedSchema: {
      type: 'object',
      properties: {
        env: { title: '目标环境', type: 'string', enum: ['staging', 'prod'], enumNames: ['测试', '生产'] },
        tags: { title: '标签', type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
      },
    },
  });
  assert.equal(elicit.kind, 'question');
  assert.equal(elicit.elicitation, true);
  assert.equal(elicit.waiting.questions.length, 2);
  const resp = agAcp.buildAcpElicitationResponse(elicit, [
    { labels: ['生产'], other: '' },
    { labels: ['a', 'b'], other: '' },
  ]);
  assert.deepEqual(resp, { action: 'accept', content: { env: 'prod', tags: ['a', 'b'] } });
});

test('antigravity-sync ACP background flow handles new session, streaming, approval, question, rename, settings, and stop', async (t) => {
  const root = makeTempDir(t);
  const binName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const fakeBin = path.join(root, binName);
  fs.writeFileSync(fakeBin, 'stub');
  if (process.platform !== 'win32') fs.chmodSync(fakeBin, 0o755);

  const sessionId = '11111111-2222-4333-8444-555555555555';
  const received = [];
  let promptResolveSend = null;
  let lastPermissionReply = null;
  let lastElicitReply = null;

  const { spawnFn, launches } = createFakeAgySpawn((msg, send) => {
    received.push(msg);
    if (msg.method === 'initialize') {
      assert.equal(msg.params.clientInfo.name, 'khLink');
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.23' },
          agentCapabilities: { loadSession: true },
        },
      });
      return;
    }
    if (msg.method === 'authenticate') {
      send({ jsonrpc: '2.0', id: msg.id, result: { _meta: { antigravity: { tier: { name: 'Google AI Ultra' } } } } });
      return;
    }
    if (msg.method === 'session/new') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          sessionId,
          configOptions: [
            { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }] },
            { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
            { id: 'mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }] },
          ],
          models: {
            currentModelId: 'gemini-4-neon-high',
            availableModels: [
              { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
              { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
              { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
            ],
          },
        },
      });
      return;
    }
    if (msg.method === 'session/set_config_option') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          configOptions: [
            { id: 'model', category: 'model', currentValue: msg.params.configId === 'model' ? msg.params.value : 'gemini-4-carbon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }] },
            { id: 'thought_level', category: 'thought_level', currentValue: msg.params.configId === 'thought_level' ? msg.params.value : 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
            { id: 'mode', category: 'mode', currentValue: msg.params.configId === 'mode' ? msg.params.value : 'auto', options: [{ value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }] },
          ],
        },
      });
      return;
    }
    if (msg.method === 'session/prompt') {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'session_info_update', title: 'ACP 测试标题' } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '正在思考...' } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '你好，这是 ACP 流式回复' } } } });
      // Emit a permission request and an elicitation form before completing the turn.
      send({
        jsonrpc: '2.0',
        id: 901,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: { toolCallId: 'call-1', kind: 'execute', title: 'Run test', rawInput: { CommandLine: 'npm test' } },
          options: [
            { optionId: 'allow-1', kind: 'allow_once', name: 'Allow once' },
            { optionId: 'deny-1', kind: 'reject_once', name: 'Deny' },
          ],
        },
      });
      promptResolveSend = () => send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (msg.id === 901 && !msg.method) {
      lastPermissionReply = msg.result;
      send({
        jsonrpc: '2.0',
        id: 902,
        method: 'elicitation/create',
        params: {
          sessionId,
          mode: 'form',
          message: '请确认',
          requestedSchema: { type: 'object', properties: { step: { title: '下一步', type: 'string', enum: ['ship', 'wait'] } } },
        },
      });
      return;
    }
    if (msg.id === 902 && !msg.method) {
      lastElicitReply = msg.result;
      promptResolveSend?.();
    }
  });

  const emitted = [];
  const deltas = [];
  const acpHome = path.join(root, '.gemini', 'antigravity-cli');
  const ctx = {
    config: { workspace: root, antigravityCliPath: fakeBin },
    antigravityHomeDir: path.join(root, '.gemini', 'antigravity'),
    antigravityAcpHomeDir: acpHome,
    antigravityThreads: new Map(),
    antigravityCatalogCache: null,
    workbench: {
      prefs: { antigravityMode: 'background' },
      onStreamDelta: (tid, payload) => deltas.push({ tid, ...payload }),
      clearStream: () => {},
    },
    emit: (kind, tid, data) => emitted.push({ kind, tid, data }),
    log: () => {},
    saveAntigravityThreads: () => {},
    saveAntigravityCatalogCache: function (v) { this.antigravityCatalogCache = v; },
    uploadAntigravityIndex: async () => {},
    pollAntigravity: async () => {},
  };
  Object.assign(ctx, agSync.methods);
  const client = new agAcp.AntigravityAcp({
    executablePath: fakeBin,
    geminiDir: path.join(root, '.gemini'),
    appDataDir: 'antigravity-cli',
    spawnFn,
  });
  ctx._wireAntigravityAcpClient(client);

  const created = await ctx.antigravityCommand({
    action: 'thread.newWithTurn',
    args: {
      backend: 'antigravity',
      cwd: root,
      text: '帮我跑测试',
      driverMode: 'background',
      model: 'antigravity/gemini-4-carbon',
      effort: 'low',
      permissionMode: 'Auto',
    },
  });
  assert.equal(created.threadId, sessionId);
  assert.equal(created.deliveredTo, 'acp');
  assert.equal(created.acpManaged, true);
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].args, ['acp', '--app-data-dir', 'antigravity-cli', '--gemini-dir', path.join(root, '.gemini')]);

  // Wait for streaming + permission request
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(deltas.some((d) => d.channel === 'reasoning' && d.delta.includes('正在思考')));
  assert.ok(deltas.some((d) => d.channel === 'text' && d.delta.includes('ACP 流式回复')));
  assert.equal(ctx.antigravityThreads.get(sessionId).title, 'ACP 测试标题');

  const approvalEvt = emitted.find((e) => e.kind === 'approval.request');
  assert.ok(approvalEvt, 'should emit approval.request');
  assert.equal(ctx.resolveAntigravityAcpApproval({ threadId: sessionId, requestId: approvalEvt.data.requestId, decision: 'accept' }), true);

  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(lastPermissionReply, { outcome: { outcome: 'selected', optionId: 'allow-1' } });
  const qEvt = emitted.find((e) => e.kind === 'antigravity.question' && !e.data.cleared);
  assert.ok(qEvt, 'should emit antigravity.question for elicitation');

  const ans = await ctx.antigravityCommand({
    action: 'claude.desktop.answer',
    args: { threadId: sessionId, requestId: qEvt.data.requestId, answers: [{ labels: ['ship'], other: '' }] },
  });
  assert.equal(ans.answered, true);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(lastElicitReply, { action: 'accept', content: { step: 'ship' } });
  assert.equal(ctx.antigravityThreads.get(sessionId).running, false);

  // Rename updates annotations/<id>.pbtxt without touching desktop window
  const renamed = await ctx.antigravityCommand({
    action: 'thread.rename',
    args: { threadId: sessionId, name: '新 ACP 标题' },
  });
  assert.equal(renamed.title, '新 ACP 标题');
  const pbtxt = fs.readFileSync(path.join(acpHome, 'annotations', `${sessionId}.pbtxt`), 'utf8');
  assert.match(pbtxt, /title:"新 ACP 标题"/);

  // Settings read & set over ACP
  const setRes = await ctx.antigravityCommand({
    action: 'settings.set',
    args: { threadId: sessionId, model: 'antigravity/gemini-4-neon', effort: 'high', permissionMode: 'Turbo' },
  });
  assert.equal(setRes.saved, true);
  assert.equal(setRes.permissionMode, 'Turbo');

  ctx.stopAntigravityAcp();
});

test('WorkbenchApi exposes unified antigravityMode preference for both existing and new conversations', (t) => {
  const dir = makeTempDir(t);
  assert.equal(sanitizePrefs({}).antigravityMode, 'background');
  assert.equal(sanitizePrefs({ antigravityMode: 'foreground' }).antigravityMode, 'foreground');

  const desktopHome = path.join(dir, '.gemini', 'antigravity');
  const legacyCliHome = path.join(dir, '.gemini', 'antigravity-cli');
  const agThreads = new Map([
    ['legacy-cli-thread', { acpManaged: true, homeDir: legacyCliHome, title: '独立 CLI 会话' }],
    ['desktop-thread', { homeDir: desktopHome, title: '老桌面会话' }],
    ['new-unified-thread', { homeDir: desktopHome, title: '新建统一会话' }],
  ]);
  const connector = {
    antigravityHomeDir: desktopHome,
    antigravityAcpHomeDir: legacyCliHome,
    antigravityThreads: agThreads,
    antigravityAcpAvailable: () => true,
    antigravityAcpOnlyThread: agSync.methods.antigravityAcpOnlyThread,
    threadBackendId: () => 'antigravity',
  };
  const wb = new WorkbenchApi(connector, { dataDir: dir });

  const agBackend = wb.availableBackends().find((b) => b.id === 'antigravity');
  assert.equal(agBackend.supportsBackground, true);
  assert.equal(agBackend.defaultMode, 'background');

  // Unified default = background: BOTH existing Desktop conversations and new ones run in background.
  assert.equal(wb.effectiveDriverMode('antigravity', undefined, 'desktop-thread'), 'background');
  assert.equal(wb.effectiveDriverMode('antigravity', undefined, 'new-unified-thread'), 'background');
  assert.equal(wb.effectiveDriverMode('antigravity', undefined, 'legacy-cli-thread'), 'background');
  assert.equal(wb.effectiveDriverMode('antigravity'), 'background');
  assert.equal(wb.isForegroundMember({ backend: 'antigravity', threadId: 'desktop-thread' }), false);

  const driversBg = wb.driverSettings(false).apps.find((a) => a.id === 'antigravity');
  assert.match(driversBg.detail, /已有与新建/);

  // Flip to foreground: BOTH existing and new unified conversations switch to foreground together!
  wb.savePrefs({ ...wb.prefs, antigravityMode: 'foreground' });
  assert.equal(wb.effectiveDriverMode('antigravity'), 'foreground');
  assert.equal(wb.effectiveDriverMode('antigravity', undefined, 'desktop-thread'), 'foreground');
  assert.equal(wb.effectiveDriverMode('antigravity', undefined, 'new-unified-thread'), 'foreground');
  assert.equal(wb.isForegroundMember({ backend: 'antigravity', threadId: 'desktop-thread' }), true);
  // Only legacy isolated antigravity-cli threads stay pinned to background.
  assert.equal(wb.effectiveDriverMode('antigravity', undefined, 'legacy-cli-thread'), 'background');
});

test('resolveAcpModelSelection maps slugs, variant slugs, and Desktop display names cleanly', () => {
  const configOptions = [
    {
      id: 'model',
      category: 'model',
      options: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      ],
    },
  ];
  assert.deepEqual(agAcp.resolveAcpModelSelection('antigravity/gemini-4-neon', 'High', configOptions), { modelId: 'gemini-4-neon', effort: 'high' });
  assert.deepEqual(agAcp.resolveAcpModelSelection('gemini-4-neon-xhigh', '', configOptions), { modelId: 'gemini-4-neon', effort: 'xhigh' });
  assert.deepEqual(agAcp.resolveAcpModelSelection('antigravity/Gemini 4 Neon', 'Extra High', configOptions), { modelId: 'gemini-4-neon', effort: 'xhigh' });
  assert.deepEqual(agAcp.resolveAcpModelSelection('Claude Opus 5.5 Medium', '', configOptions), { modelId: 'claude-opus-5-5', effort: 'medium' });
});

test('WorkbenchApi isolates Antigravity Desktop and ACP model catalogs by driverMode and allows antigravity-cli brain artifacts', async (t) => {
  const dir = makeTempDir(t);
  const desktopCatalog = {
    catalog: { groups: [{ id: 'antigravity', name: '反重力', models: [{ id: 'Gemini 4 Neon', name: 'Gemini 4 Neon' }] }] },
    permissionCatalog: { options: [{ value: 'Default', name: '默认' }] },
  };
  const acpCatalog = {
    catalog: { groups: [{ id: 'antigravity', name: '反重力', models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', reasoning: { efforts: [{ id: 'high', name: '高' }], defaultEffort: 'high' } }] }] },
    permissionCatalog: { options: [{ value: 'Auto', name: '自动' }, { value: 'Turbo', name: '全自动' }] },
  };
  const wb = new WorkbenchApi({
    antigravityThreads: new Map(),
    antigravityAcpAvailable: () => true,
    antigravityCatalogCache: desktopCatalog,
    antigravityAcpCatalogCache: acpCatalog,
    config: { workspace: dir },
  }, { dataDir: dir });

  const bgOpts = await wb.readBackendOptions('antigravity', { driverMode: 'background' });
  assert.equal(bgOpts.models[0].id, 'antigravity/gemini-4-neon');
  assert.ok(bgOpts.permissionModes.some((p) => p.id === 'Turbo'));

  const fgOpts = await wb.readBackendOptions('antigravity', { driverMode: 'foreground' });
  assert.equal(fgOpts.models[0].id, 'antigravity/Gemini 4 Neon');
  assert.equal(fgOpts.permissionModes.length, 1);

  // Artifact preview allows ~/.gemini/antigravity-cli/brain/ but still blocks /.system_generated/
  const cliBrain = path.join(dir, '.gemini', 'antigravity-cli', 'brain', 'sess-1');
  const sysGen = path.join(cliBrain, '.system_generated');
  fs.mkdirSync(sysGen, { recursive: true });
  const goodFile = path.join(cliBrain, 'plan.md');
  const blockedFile = path.join(sysGen, 'secret.jsonl');
  fs.writeFileSync(goodFile, '# ACP Plan\n');
  fs.writeFileSync(blockedFile, '{}');
  const otherCwd = makeTempDir(t, 'khlink-other-cwd-');
  const wbOther = new WorkbenchApi({ config: { workspace: otherCwd } }, { dataDir: otherCwd });
  const preview = wbOther.readProjectFile({ filePath: goodFile, cwd: otherCwd });
  assert.match(preview.text ?? preview.content ?? '', /ACP Plan/);
  assert.throws(() => wbOther.readProjectFile({ filePath: blockedFile, cwd: otherCwd }), /安全限制/);
});

test('normalizeAcpPermission handles aliases and attachAntigravityAcpSession restores settings after restart', async (t) => {
  assert.equal(agAcp.normalizeAcpPermission('default'), 'Default');
  assert.equal(agAcp.normalizeAcpPermission('manual'), 'Request Review');
  assert.equal(agAcp.normalizeAcpPermission('acceptEdits'), 'Accept Edits');
  assert.equal(agAcp.normalizeAcpPermission('accept-edits'), 'Accept Edits');
  assert.equal(agAcp.normalizeAcpPermission('auto'), 'Auto');
  assert.equal(agAcp.normalizeAcpPermission('plan'), 'Plan');
  assert.equal(agAcp.normalizeAcpPermission('yolo'), 'Turbo');
  assert.equal(agAcp.normalizeAcpPermission('unknown-mode'), '');

  const root = makeTempDir(t);
  const binName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const fakeBin = path.join(root, binName);
  fs.writeFileSync(fakeBin, 'stub');
  if (process.platform !== 'win32') fs.chmodSync(fakeBin, 0o755);

  const sessionId = '22222222-3333-4444-8555-666666666666';
  const applied = [];
  const uploadedErrors = [];
  let failPrompt = false;

  const { spawnFn } = createFakeAgySpawn((msg, send) => {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.23' } } });
      return;
    }
    if (msg.method === 'authenticate') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
      return;
    }
    if (msg.method === 'session/resume') {
      // Simulate agy acp resetting to defaults on process restart
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          sessionId,
          configOptions: [
            { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }] },
            { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
            { id: 'mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }] },
          ],
        },
      });
      return;
    }
    if (msg.method === 'session/set_config_option') {
      applied.push({ configId: msg.params.configId, value: msg.params.value });
      send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: [] } });
      return;
    }
    if (msg.method === 'session/prompt') {
      if (failPrompt) {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: 'quota exceeded' } });
      } else {
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      }
    }
  });

  const ctx = {
    config: { workspace: root, accountKey: Buffer.alloc(32, 9), antigravityCliPath: fakeBin },
    antigravityHomeDir: path.join(root, '.gemini', 'antigravity'),
    antigravityAcpHomeDir: path.join(root, '.gemini', 'antigravity-cli'),
    antigravityThreads: new Map([[sessionId, {
      acpManaged: true,
      homeDir: path.join(root, '.gemini', 'antigravity-cli'),
      cwd: root,
      lastIdx: 2,
      acpPermissionOverride: 'Auto',
      acpSavedSettings: { model: 'antigravity/gemini-4-carbon', effort: 'low', permissionMode: 'Auto' },
    }]]),
    emit: () => {},
    log: () => {},
    saveAntigravityThreads: () => {},
    uploadAntigravityItems: async (_id, items) => uploadedErrors.push(...items),
    pollAntigravity: async () => {},
  };
  Object.assign(ctx, agSync.methods);
  let terminalErrorUploaded;
  const terminalUpload = new Promise((resolve) => { terminalErrorUploaded = resolve; });
  ctx.uploadAntigravityItems = async (_id, items) => {
    uploadedErrors.push(...items);
    terminalErrorUploaded();
  };
  ctx.pollAntigravity = async () => {};
  const client = new agAcp.AntigravityAcp({ executablePath: fakeBin, geminiDir: path.join(root, '.gemini'), appDataDir: 'antigravity-cli', spawnFn });
  ctx._wireAntigravityAcpClient(client);

  failPrompt = true;
  const started = await ctx.antigravityCommand({ action: 'turn.start', args: { threadId: sessionId, text: 'hello' } });
  assert.equal(started.deliveredTo, 'acp');
  await terminalUpload;

  // Verify saved settings were re-applied after fresh attach
  assert.deepEqual(applied, [
    { configId: 'model', value: 'gemini-4-carbon' },
    { configId: 'thought_level', value: 'low' },
    { configId: 'mode', value: 'auto' },
  ]);
  // Verify prompt error was surfaced into conversation history
  assert.equal(uploadedErrors.length, 1);
  assert.equal(uploadedErrors[0].value.type, 'error');
  assert.match(uploadedErrors[0].value.text, /quota exceeded/);

  ctx.stopAntigravityAcp();
});

test('ACP uses real Connector workbenchApi binding, deduplicates concurrent new/turn retries, and rotates streamItemId across tool_call', async (t) => {
  const root = makeTempDir(t);
  const binName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const fakeBin = path.join(root, binName);
  fs.writeFileSync(fakeBin, 'stub');
  if (process.platform !== 'win32') fs.chmodSync(fakeBin, 0o755);

  const sessionId = '33333333-4444-4555-8666-777777777777';
  let newCalls = 0;
  let promptCalls = 0;

  const { spawnFn } = createFakeAgySpawn((msg, send) => {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.23' } } });
      return;
    }
    if (msg.method === 'authenticate') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
      return;
    }
    if (msg.method === 'session/new') {
      newCalls += 1;
      setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { sessionId, configOptions: [] } }), 40);
      return;
    }
    if (msg.method === 'session/prompt') {
      promptCalls += 1;
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '先查文件。' } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'Read' } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '查完了。' } } } });
      setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }), 30);
    }
  });

  const deltas = [];
  let cleared = 0;
  const ctx = {
    config: { workspace: root, antigravityCliPath: fakeBin },
    antigravityHomeDir: path.join(root, '.gemini', 'antigravity'),
    antigravityAcpHomeDir: path.join(root, '.gemini', 'antigravity-cli'),
    antigravityThreads: new Map(),
    // Connector exposes `workbenchApi` (NOT `workbench`) in production!
    workbenchApi: {
      prefs: { antigravityMode: 'background' },
      onStreamDelta: (tid, payload) => deltas.push({ tid, ...payload }),
      clearStream: () => { cleared += 1; },
    },
    emit: () => {},
    log: () => {},
  };
  Object.assign(ctx, agSync.methods);
  ctx.saveAntigravityThreads = () => {};
  ctx.uploadAntigravityIndex = async () => {};
  ctx.pollAntigravity = async () => {};
  const client = new agAcp.AntigravityAcp({ executablePath: fakeBin, geminiDir: path.join(root, '.gemini'), appDataDir: 'antigravity-cli', spawnFn });
  ctx._wireAntigravityAcpClient(client);

  // Concurrent thread.newWithTurn with same requestId (no explicit driverMode -> reads workbenchApi.prefs.antigravityMode)
  const [r1, r2] = await Promise.all([
    ctx.antigravityCommand({ action: 'thread.newWithTurn', requestId: 'req-create-1', args: { backend: 'antigravity', cwd: root, text: '查一下' } }),
    ctx.antigravityCommand({ action: 'thread.newWithTurn', requestId: 'req-create-1', args: { backend: 'antigravity', cwd: root, text: '查一下' } }),
  ]);
  assert.equal(newCalls, 1);
  assert.equal(promptCalls, 1);
  assert.equal(r1.threadId, sessionId);
  assert.equal(r2.threadId, sessionId);
  assert.equal(r2.duplicate, true);

  await ctx.antigravityAcpRunning.get(sessionId)?.promptPromise;
  assert.equal(cleared, 1);
  assert.equal(deltas.length, 2);
  assert.notEqual(deltas[0].itemId, deltas[1].itemId, 'tool_call should rotate streamItemId');

  // Replayed turn.start with same requestId must deduplicate against meta.deliveries
  const replay = await ctx.antigravityCommand({
    action: 'turn.start',
    requestId: 'req-create-1',
    args: { threadId: sessionId, text: '查一下' },
  });
  assert.equal(replay.duplicate, true);
  assert.equal(promptCalls, 1);

  ctx.stopAntigravityAcp();
});

test('prepareUnifiedAcpAppDir links conversations/annotations/brain while isolating builtin', (t) => {
  const root = makeTempDir(t, 'khlink-ag-unified-');
  const desktopHome = path.join(root, '.gemini', 'antigravity');
  fs.mkdirSync(path.join(desktopHome, 'builtin'), { recursive: true });
  fs.writeFileSync(path.join(desktopHome, 'builtin', 'desktop-only.txt'), 'SAFE');

  const prepared = agAcp.prepareUnifiedAcpAppDir(desktopHome);
  assert.equal(prepared.appDataDir, 'antigravity-khlink');
  assert.equal(prepared.geminiDir, path.join(root, '.gemini'));

  // Writing through antigravity-khlink/conversations lands in Desktop's conversations/
  fs.writeFileSync(path.join(prepared.acpAppDir, 'conversations', 'shared.txt'), 'OK');
  assert.equal(fs.readFileSync(path.join(desktopHome, 'conversations', 'shared.txt'), 'utf8'), 'OK');

  // Writing/wiping antigravity-khlink/builtin does NOT touch Desktop's builtin/
  fs.mkdirSync(path.join(prepared.acpAppDir, 'builtin'), { recursive: true });
  fs.writeFileSync(path.join(prepared.acpAppDir, 'builtin', 'acp-only.txt'), 'ACP');
  assert.equal(fs.readFileSync(path.join(desktopHome, 'builtin', 'desktop-only.txt'), 'utf8'), 'SAFE');
  assert.equal(fs.existsSync(path.join(desktopHome, 'builtin', 'acp-only.txt')), false);

  // Idempotent on second call
  const prepared2 = agAcp.prepareUnifiedAcpAppDir(desktopHome);
  assert.equal(prepared2.acpAppDir, prepared.acpAppDir);
});

test('unified old Desktop thread switches seamlessly between ACP background and Desktop foreground with busy/owner guards and approval status', async (t) => {
  const root = makeTempDir(t, 'khlink-ag-switch-');
  const binName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const fakeBin = path.join(root, binName);
  fs.writeFileSync(fakeBin, 'stub');
  if (process.platform !== 'win32') fs.chmodSync(fakeBin, 0o755);

  const desktopHome = path.join(root, '.gemini', 'antigravity');
  fs.mkdirSync(path.join(desktopHome, 'conversations'), { recursive: true });
  const oldId = '44444444-5555-4666-8777-888888888888';
  let acpPrompts = 0;
  let acpCancels = 0;
  let desktopSends = 0;
  let resolvePrompt = null;

  const { spawnFn } = createFakeAgySpawn((msg, send) => {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.23' } } });
      return;
    }
    if (msg.method === 'authenticate') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
      return;
    }
    if (msg.method === 'session/resume') {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: oldId, configOptions: [] } });
      return;
    }
    if (msg.method === 'session/prompt') {
      acpPrompts += 1;
      // Trigger a tool permission request so we can verify desktop_waiting_approval status.
      send({
        jsonrpc: '2.0',
        id: 701,
        method: 'session/request_permission',
        params: {
          sessionId: oldId,
          toolCall: { toolCallId: 'c-1', kind: 'execute', title: 'Run shell', rawInput: { CommandLine: 'echo hi' } },
          options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }],
        },
      });
      resolvePrompt = () => send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'cancelled' } });
      return;
    }
    if (msg.method === 'session/cancel') {
      acpCancels += 1;
      resolvePrompt?.();
    }
  });

  const ctx = {
    config: { workspace: root, antigravityCliPath: fakeBin },
    antigravityHomeDir: desktopHome,
    antigravityAcpHomeDir: path.join(root, '.gemini', 'antigravity-cli'),
    antigravityThreads: new Map([[oldId, { homeDir: desktopHome, cwd: root, lastIdx: 5, running: false }]]),
    workbenchApi: { prefs: { antigravityMode: 'background' }, onStreamDelta: () => {}, clearStream: () => {} },
    emit: () => {},
    log: () => {},
  };
  Object.assign(ctx, agSync.methods);
  ctx.saveAntigravityThreads = () => {};
  ctx.uploadAntigravityIndex = async () => {};
  ctx.pollAntigravity = async () => {};
  ctx.deliverAntigravity = async (_id, _meta, entry) => {
    desktopSends += 1;
    entry.state = 'started';
    return { accepted: true, deliveredTo: 'desktop', item: ctx.antigravityQueueItem(oldId, entry), backend: 'antigravity' };
  };
  ctx._antigravityAcpUsesUnified = true;
  const client = new agAcp.AntigravityAcp({ executablePath: fakeBin, geminiDir: path.join(root, '.gemini'), appDataDir: 'antigravity-khlink', spawnFn });
  ctx._wireAntigravityAcpClient(client);

  const meta = ctx.antigravityThreads.get(oldId);

  // 1. If Desktop is currently mid-turn on this old thread, background send MUST queue (no concurrent SQLite write).
  meta.running = true;
  const queuedWhileDesktopBusy = await ctx.antigravityCommand({
    action: 'turn.start',
    args: { threadId: oldId, text: '等桌面跑完再后台发' },
  });
  assert.equal(queuedWhileDesktopBusy.queued, true);
  assert.equal(acpPrompts, 0);
  meta.queue = [];
  meta.running = false;

  // 2. Now idle + antigravityMode='background': old Desktop thread runs via ACP and stays unified (acpManaged=false)!
  const bgStart = await ctx.antigravityCommand({
    action: 'turn.start',
    args: { threadId: oldId, text: '老对话用后台跑' },
  });
  assert.equal(bgStart.deliveredTo, 'acp');
  assert.equal(acpPrompts, 1);
  assert.equal(meta.acpManaged, false);
  assert.equal(meta.homeDir, desktopHome);

  // Wait for ACP approval request -> status MUST report desktop_waiting_approval
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(ctx.antigravityThreadStatus(meta), 'desktop_waiting_approval');
  assert.equal(ctx.antigravityActiveThreadRows().find((r) => r.threadId === oldId)?.status, 'desktop_waiting_approval');

  // 3. Flip setting to foreground mid-turn -> turn.stop MUST still cancel the active ACP owner!
  ctx.workbenchApi.prefs.antigravityMode = 'foreground';
  const stopped = await ctx.antigravityCommand({ action: 'turn.stop', args: { threadId: oldId } });
  assert.equal(stopped.stopped, true);
  assert.equal(acpCancels, 1);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(meta.running, false);

  // 4. Next turn with antigravityMode='foreground' runs via Desktop window!
  const fgStart = await ctx.antigravityCommand({
    action: 'turn.start',
    args: { threadId: oldId, text: '切回前台发送' },
  });
  assert.equal(fgStart.deliveredTo, 'desktop');
  assert.equal(desktopSends, 1);

  // 5. Phone thread.newWithTurn attachment resolution preserves original pre-upload threadId scope (null, not newId).
  const resolvedScopes = [];
  const sampleFile = path.join(root, 'note.txt');
  fs.writeFileSync(sampleFile, 'hello');
  ctx.resolveAttachments = (tid, raw) => {
    resolvedScopes.push(tid);
    return raw.map((r) => ({ ...r, path: sampleFile }));
  };
  ctx.workbenchApi.prefs.antigravityMode = 'background';
  const createdNewId = '55555555-6666-4777-8888-999999999999';
  ctx._antigravityAcpClient.newSession = async () => ({ sessionId: createdNewId, configOptions: [] });
  ctx._antigravityAcpClient.attach = async () => ({ configOptions: [] });
  ctx._antigravityAcpClient.prompt = async () => ({ stopReason: 'end_turn' });
  const created = await ctx.antigravityCommand({
    action: 'thread.newWithTurn',
    args: { backend: 'antigravity', cwd: root, text: '带附件新建', attachments: [{ attachmentId: 'att-1', name: 'note.txt' }] },
  });
  assert.equal(created.threadId, createdNewId);
  assert.equal(created.acpManaged, undefined);
  assert.equal(ctx.antigravityThreads.get(createdNewId).homeDir, desktopHome);
  assert.equal(resolvedScopes.length, 1);
  assert.equal(resolvedScopes[0], undefined, 'must NOT pass newId to resolveAttachments');

  ctx.stopAntigravityAcp();
});

test('queued messages inherit live antigravityMode on drain, Desktop settings map ACP slugs cleanly, and attach failure releases attachments', async (t) => {
  // 1. Desktop settings translation from ACP slugs/efforts/permissions
  const desktopCatalogCache = {
    catalog: {
      groups: [{
        id: 'antigravity',
        name: '反重力',
        models: [
          { id: 'Gemini 4 Carbon', name: 'Gemini 4 Carbon', reasoning: { efforts: [{ id: 'Low', name: '低' }, { id: 'Extra High', name: '超高' }] } },
        ],
      }],
    },
    permissionCatalog: { options: [{ value: 'Default', name: '默认' }, { value: 'Auto', name: '自动' }] },
  };
  const mapped = agSync.antigravityDesktopSettingsFor(
    { model: 'antigravity/gemini-4-carbon', effort: 'xhigh', permissionMode: 'Accept Edits', at: 1234 },
    desktopCatalogCache,
  );
  assert.deepEqual(mapped, { model: 'antigravity/Gemini 4 Carbon', effort: 'Extra High', permissionMode: 'Auto', at: 1234 });

  const unknownMapped = agSync.antigravityDesktopSettingsFor(
    { model: 'antigravity/nonexistent-acp-slug', effort: 'low', permissionMode: 'Plan', at: 1234 },
    desktopCatalogCache,
  );
  assert.deepEqual(unknownMapped, { model: '', effort: '', permissionMode: 'Default', at: 1234 });

  // 2. Queued message stamped by WorkbenchApi with _inheritAntigravityQueueDriver follows updated global mode when draining
  const root = makeTempDir(t, 'khlink-ag-qinherit-');
  const desktopHome = path.join(root, '.gemini', 'antigravity');
  fs.mkdirSync(path.join(desktopHome, 'conversations'), { recursive: true });
  const tid = '66666666-7777-4888-8999-aaaaaaaaaaaa';
  let acpStarts = 0;
  let released = 0;

  const ctx = {
    config: { workspace: root },
    antigravityHomeDir: desktopHome,
    antigravityAcpHomeDir: path.join(root, '.gemini', 'antigravity-cli'),
    antigravityThreads: new Map([[tid, { homeDir: desktopHome, cwd: root, lastIdx: 1, running: true }]]),
    workbenchApi: { prefs: { antigravityMode: 'foreground' }, onStreamDelta: () => {}, clearStream: () => {} },
    emit: () => {},
    log: () => {},
  };
  Object.assign(ctx, agSync.methods);
  ctx.antigravityAcpAvailable = () => true;
  ctx.saveAntigravityThreads = () => {};
  ctx.releaseFollowupAttachments = () => { released += 1; };
  ctx.startAntigravityAcpTurn = async (_id, _meta, entry) => {
    acpStarts += 1;
    return { accepted: true, deliveredTo: 'acp', item: ctx.antigravityQueueItem(tid, entry), backend: 'antigravity' };
  };

  // Enqueue while foreground + busy, simulating WorkbenchApi stamping resolved driverMode + _inheritAntigravityQueueDriver
  const enq = await ctx.antigravityCommand({
    action: 'turn.start',
    args: { threadId: tid, text: '先排队再切后台', driverMode: 'foreground', _inheritAntigravityQueueDriver: true },
  });
  assert.equal(enq.queued, true);
  assert.equal(ctx.antigravityThreads.get(tid).queue[0].driverMode, undefined);

  // User flips global setting to background before current turn finishes
  ctx.workbenchApi.prefs.antigravityMode = 'background';
  ctx.antigravityThreads.get(tid).running = false;
  await ctx.drainAntigravityQueues();
  assert.equal(acpStarts, 1, 'queued message should drain via newly selected background ACP mode');

  // 3. startAntigravityAcpTurn releases retained attachments if attachAntigravityAcpSession fails
  ctx.startAntigravityAcpTurn = agSync.methods.startAntigravityAcpTurn;
  ctx.ensureAntigravityAcp = () => ({ attach: async () => { throw new Error('auth failed'); }, attached: new Set() });
  ctx.attachAntigravityAcpSession = async () => { throw new Error('auth failed'); };
  await assert.rejects(
    () => ctx.startAntigravityAcpTurn(tid, ctx.antigravityThreads.get(tid), { id: 'e-1', text: 'hi', attachments: [{ attachmentId: 'a-1' }] }),
    /auth failed/,
  );
  assert.equal(released, 1, 'must release attachments when attach fails before prompt starts');
});

test('concurrent attach deduplicates session/resume, approval emits Android detail/allowSession, and stop/crash handle streaming cleanly', async (t) => {
  const root = makeTempDir(t, 'khlink-ag-p6-');
  const binName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const fakeBin = path.join(root, binName);
  fs.writeFileSync(fakeBin, 'stub');
  if (process.platform !== 'win32') fs.chmodSync(fakeBin, 0o755);

  const tid = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
  let resumeCalls = 0;
  let sendToClient = null;
  const { spawnFn } = createFakeAgySpawn((msg, send) => {
    sendToClient = send;
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.23' } } });
      return;
    }
    if (msg.method === 'authenticate') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
      return;
    }
    if (msg.method === 'session/resume') {
      resumeCalls += 1;
      setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: tid, configOptions: [] } }), 30);
      return;
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0',
        id: 801,
        method: 'session/request_permission',
        params: {
          sessionId: tid,
          toolCall: { toolCallId: 'tc-9', kind: 'execute', title: 'Run shell', rawInput: { CommandLine: 'git diff --stat' } },
          options: [
            { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
            { optionId: 'always', kind: 'allow_always', name: 'Allow always' },
          ],
        },
      });
    }
  });

  const emitted = [];
  const deltas = [];
  let cleared = 0;
  const desktopHome = path.join(root, '.gemini', 'antigravity');
  fs.mkdirSync(path.join(desktopHome, 'conversations'), { recursive: true });
  const ctx = {
    config: { workspace: root, antigravityCliPath: fakeBin },
    antigravityHomeDir: desktopHome,
    antigravityAcpHomeDir: path.join(root, '.gemini', 'antigravity-cli'),
    antigravityThreads: new Map([[tid, { homeDir: desktopHome, cwd: root, lastIdx: 1, running: false }]]),
    workbenchApi: {
      prefs: { antigravityMode: 'background' },
      onStreamDelta: (id, p) => deltas.push({ id, ...p }),
      clearStream: () => { cleared += 1; },
    },
    emit: (kind, id, data) => emitted.push({ kind, id, data }),
    log: () => {},
  };
  Object.assign(ctx, agSync.methods);
  ctx.saveAntigravityThreads = () => {};
  ctx.uploadAntigravityIndex = async () => {};
  ctx.pollAntigravity = async () => {};
  ctx._antigravityAcpUsesUnified = true;
  const client = new agAcp.AntigravityAcp({ executablePath: fakeBin, geminiDir: path.join(root, '.gemini'), appDataDir: 'antigravity-khlink', spawnFn });
  ctx._wireAntigravityAcpClient(client);

  // 1. Concurrent attach() calls share a single session/resume RPC
  await Promise.all([client.attach(tid, root), client.attach(tid, root)]);
  assert.equal(resumeCalls, 1, 'concurrent attach must send only one session/resume');

  // 2. Approval request carries Android-compatible detail & allowSession alongside Workbench summary & allowForSession
  await ctx.antigravityCommand({ action: 'turn.start', args: { threadId: tid, text: 'check git' } });
  await new Promise((r) => setTimeout(r, 40));
  const ap = emitted.find((e) => e.kind === 'approval.request');
  assert.ok(ap, 'approval.request emitted');
  assert.match(ap.data.request.detail, /git diff --stat/);
  assert.equal(ap.data.request.summary, ap.data.request.detail);
  assert.equal(ap.data.request.allowSession, true);
  assert.equal(ap.data.request.allowForSession, true);

  // 3. Post-stop buffered chunks must NOT resurrect live stream
  await ctx.antigravityCommand({ action: 'turn.stop', args: { threadId: tid } });
  const deltasBefore = deltas.length;
  sendToClient({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: tid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late chunk after stop' } } } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(deltas.length, deltasBefore, 'buffered chunks after stop must be ignored');

  // 4. Process crash clears stream and does NOT set stoppedAt (so status is failed, not interrupted)
  const meta = ctx.antigravityThreads.get(tid);
  meta.stoppedAt = 0;
  meta.running = true;
  ctx.antigravityAcpRunning.set(tid, { startedAt: Date.now(), stopped: false });
  const clearedBeforeCrash = cleared;
  ctx.handleAntigravityAcpExit(new Error('boom'));
  assert.equal(cleared, clearedBeforeCrash + 1, 'crash exit must clear live stream');
  assert.equal(meta.running, false);
  assert.equal(meta.stoppedAt, 0, 'crash must not set stoppedAt');
  assert.ok(meta.lastAcpEndedAt > 0, 'crash must stamp lastAcpEndedAt');

  ctx.stopAntigravityAcp();
});

test('background usage reads official agy usage --json without touching Desktop, expired approvals emit approval.result, Toast rows carry backend/title, and boolean/number elicitations map cleanly', async (t) => {
  // 1. parseAgyUsageJson maps official agy usage --json payload accurately
  const now = Date.parse('2026-12-04T12:00:00Z');
  const parsed = agAcp.parseAgyUsageJson(JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.6768, reset_time: '2026-12-08T11:20:06Z' },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.8186, reset_time: '2026-12-04T15:03:15Z' },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
              { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
            ],
          },
        ],
      },
    },
  }), now);
  assert.equal(parsed.groups.length, 2);
  assert.equal(parsed.groups[0].id, 'gemini');
  assert.equal(parsed.groups[0].name, 'Gemini');
  assert.equal(parsed.groups[0].sevenDay.remainingPercent, 68);
  assert.equal(parsed.groups[0].sevenDay.resetsAt, Date.parse('2026-12-08T11:20:06Z'));
  assert.equal(parsed.groups[0].fiveHour.remainingPercent, 82);
  assert.equal(parsed.groups[1].id, 'claude_gpt');
  assert.equal(parsed.groups[1].fiveHour.remainingPercent, 100);
  assert.equal(parsed.groups[1].fiveHour.resetsAt, null);

  // 2. Background mode autoRefreshAntigravityUsage uses agy usage --json (2-min interval, zero Desktop window calls)
  const dir = makeTempDir(t, 'khlink-ag-usage-acp-');
  let desktopCalls = 0;
  const emitted = [];
  const ctx = {
    ...agSync.methods,
    antigravityUsageFile: path.join(dir, 'antigravity-usage.json'),
    antigravityUsageCache: null,
    antigravityThreads: new Map([['11111111-2222-4333-8444-555555555555', { running: true, title: '反重力实时测试' }]]),
    antigravityAcpApprovals: new Map(),
    workbenchApi: { prefs: { antigravityMode: 'background' } },
    antigravityAcpAvailable: () => true,
    readAntigravityAcpUsage: async () => ({ ok: true, parsed, source: 'agy-cli', elapsedMs: 120 }),
    runAntigravitySend: async () => { desktopCalls += 1; return { ok: false, reason: 'should_not_be_called' }; },
    emit: (kind, tid, data) => emitted.push({ kind, tid, data }),
    log: () => {},
  };
  const nextDelay = await ctx.autoRefreshAntigravityUsage(now);
  assert.equal(nextDelay, 2 * 60_000);
  assert.equal(desktopCalls, 0, 'background quota refresh must never call Desktop window');
  assert.equal(ctx.antigravityUsageState(now).groups[0].fiveHour.remainingPercent, 82);
  assert.ok(emitted.some((e) => e.kind === 'antigravity.usage'));

  // 3. Active thread rows include backend='antigravity' & title for Windows Toast notifications
  const activeRows = ctx.antigravityActiveThreadRows();
  assert.equal(activeRows.length, 1);
  assert.equal(activeRows[0].backend, 'antigravity');
  assert.equal(activeRows[0].title, '反重力实时测试');

  // 4. Stale approval emits approval.result (expired=true) so Android clears submitting spinner
  assert.equal(ctx.resolveAntigravityAcpApproval({ threadId: 't-1', rpcId: 'ag-acp-expired', decision: 'accept' }), false);
  const expiredEvt = emitted.find((e) => e.kind === 'approval.result' && e.data.rpcId === 'ag-acp-expired');
  assert.ok(expiredEvt && expiredEvt.data.expired === true && expiredEvt.data.accepted === false);

  // 5. Elicitation boolean fields expose 是/否 options and numeric fields coerce to JS numbers
  const elicit = agAcp.parseAcpElicitation(55, {
    sessionId: 's-1',
    mode: 'form',
    requestedSchema: {
      type: 'object',
      properties: {
        confirm: { title: '是否继续', type: 'boolean' },
        retries: { title: '重试次数', type: 'integer' },
      },
    },
  });
  assert.deepEqual(elicit.waiting.questions[0].options.map((o) => o.label), ['是', '否']);
  assert.equal(elicit.waiting.questions[0].allowOther, false);
  assert.deepEqual(
    agAcp.buildAcpElicitationResponse(elicit, [{ labels: ['是'], other: '' }, { labels: [], other: '3' }]),
    { action: 'accept', content: { confirm: true, retries: 3 } },
  );
});

test('foreground/background conflict guard: idle ACP auto-releases, pre-flight queues on live Desktop write, and handover flushes stale ACP state', async (t) => {
  const root = makeTempDir(t, 'khlink-ag-guard-');
  const desktopHome = path.join(root, '.gemini', 'antigravity');
  const convDir = path.join(desktopHome, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });
  const binName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const fakeBin = path.join(root, binName);
  fs.writeFileSync(fakeBin, 'stub');
  if (process.platform !== 'win32') fs.chmodSync(fakeBin, 0o755);

  const tidA = 'aaaaaaaa-1111-4222-8333-444444444444';
  const tidB = 'bbbbbbbb-1111-4222-8333-444444444444';
  const dbA = path.join(convDir, `${tidA}.db`);
  fs.writeFileSync(dbA, 'v1');
  const stat1 = fs.statSync(dbA);

  let stopCount = 0;
  let spawnCount = 0;
  let promptCount = 0;
  let holdPromptB = null;
  const { spawnFn } = createFakeAgySpawn((msg, send) => {
    if (msg.method === 'initialize') {
      spawnCount += 1;
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.23' } } });
      return;
    }
    if (msg.method === 'authenticate') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
      return;
    }
    if (msg.method === 'session/resume') {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params.sessionId, configOptions: [] } });
      return;
    }
    if (msg.method === 'session/prompt') {
      promptCount += 1;
      if (msg.params.sessionId === tidB) {
        holdPromptB = () => send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        return;
      }
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }
  });

  const ctx = {
    config: { workspace: root, antigravityCliPath: fakeBin },
    antigravityHomeDir: desktopHome,
    antigravityAcpHomeDir: path.join(root, '.gemini', 'antigravity-cli'),
    antigravityAcpIdleReleaseMs: 50,
    antigravityThreads: new Map([
      [tidA, { homeDir: desktopHome, cwd: root, lastIdx: 1, running: false, mtimeMs: stat1.mtimeMs, size: stat1.size }],
      [tidB, { homeDir: desktopHome, cwd: root, lastIdx: 1, running: false }],
    ]),
    workbenchApi: { prefs: { antigravityMode: 'background' }, onStreamDelta: () => {}, clearStream: () => {} },
    emit: () => {},
    log: () => {},
  };
  Object.assign(ctx, agSync.methods);
  ctx.saveAntigravityThreads = () => {};
  ctx.uploadAntigravityIndex = async () => {};
  ctx.pollAntigravity = async () => {};
  ctx.syncSingleAntigravityAcpConversation = async () => true;
  ctx._antigravityAcpUsesUnified = true;
  const client = new agAcp.AntigravityAcp({ executablePath: fakeBin, geminiDir: path.join(root, '.gemini'), appDataDir: 'antigravity-khlink', spawnFn });
  const origStop = client.stop.bind(client);
  client.stop = () => { stopCount += 1; origStop(); };
  ctx._wireAntigravityAcpClient(client);

  // 1. After an ACP turn finishes, idle daemon auto-releases once antigravityAcpIdleReleaseMs elapses.
  const turn1 = await ctx.antigravityCommand({ action: 'turn.start', args: { threadId: tidA, text: '第一轮后台' } });
  assert.equal(turn1.deliveredTo, 'acp');
  assert.equal(promptCount, 1);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(stopCount, 1, 'idle ACP daemon must auto-release after quiet window');
  assert.equal(client.isRunning(), false);

  // 2. While tidB is actively running in ACP, Desktop modifies tidA -> tidA is detached & marked dirty,
  //    ACP daemon stays alive for tidB, and a background send to tidA queues instead of colliding!
  ctx.antigravityAcpIdleReleaseMs = 5_000;
  await ctx.attachAntigravityAcpSession(tidA, ctx.antigravityThreads.get(tidA));
  assert.equal(client.attached.has(tidA), true);
  const startB = await ctx.antigravityCommand({ action: 'turn.start', args: { threadId: tidB, text: '会话 B 运行中' } });
  assert.equal(startB.deliveredTo, 'acp');
  const relWhileBusy = ctx.releaseAntigravityAcpSession(tidA, 'desktop_file_changed');
  assert.equal(relWhileBusy.detached, true);
  assert.equal(relWhileBusy.deferredRestart, true);
  assert.equal(client.isRunning(), true, 'must NOT kill active tidB turn when tidA changes');
  assert.equal(client.attached.has(tidA), false);

  const queuedDirtyA = await ctx.antigravityCommand({ action: 'turn.start', args: { threadId: tidA, text: '等 B 结束重连 A' } });
  assert.equal(queuedDirtyA.queued, true, 'dirty session must queue while another ACP turn holds the process');

  // Once tidB finishes, draining tidA restarts ACP fresh and runs tidA cleanly!
  const stopsBeforeDrain = stopCount;
  const spawnsBeforeDrain = spawnCount;
  holdPromptB();
  await new Promise((r) => setTimeout(r, 90));
  assert.ok(stopCount > stopsBeforeDrain, 'dirty session must restart ACP daemon before re-attaching');
  assert.ok(spawnCount > spawnsBeforeDrain, 'fresh ACP daemon must spawn to reload Desktop SQLite state');
  assert.equal(promptCount, 3);

  // 3. Pre-flight check catches a Desktop turn that started between 4s polls (notFullyIdle or moved WAL/DB)
  const metaA = ctx.antigravityThreads.get(tidA);
  metaA.running = false;
  metaA.lastAcpEndedAt = Date.now() - 10_000;
  metaA.notFullyIdle = true;
  const queuedPreflight = await ctx.antigravityCommand({ action: 'turn.start', args: { threadId: tidA, text: '桌面刚启动时发' } });
  assert.equal(queuedPreflight.queued, true, 'pre-flight must queue when Desktop is active');
  assert.equal(promptCount, 3);
  metaA.queue = [];
  metaA.running = false;
  metaA.notFullyIdle = false;

  // 4. WorkbenchApi savePrefs -> foreground & openDesktopWindow immediately release idle ACP daemon!
  const { WorkbenchApi } = require('../src/workbench-api');
  await ctx.attachAntigravityAcpSession(tidA, metaA);
  assert.equal(client.isRunning(), true);
  const api = new WorkbenchApi(ctx, { dataDir: root });
  api.prefs = { ...api.prefs, antigravityMode: 'background' };
  const stopsBeforePrefs = stopCount;
  api.savePrefs({ ...api.prefs, antigravityMode: 'foreground' });
  assert.equal(stopCount, stopsBeforePrefs + 1, 'switching to foreground mode must release idle ACP');
  assert.equal(client.isRunning(), false);

  await ctx.attachAntigravityAcpSession(tidA, metaA);
  assert.equal(client.isRunning(), true);
  const stopsBeforeOpen = stopCount;
  await api.openDesktopWindow({ backend: 'antigravity', threadId: tidA }).catch(() => {});
  assert.equal(stopCount, stopsBeforeOpen + 1, 'opening Antigravity Desktop window must release idle ACP');
  assert.equal(client.isRunning(), false);

  // 5. Background requests wait while Desktop owns the live turn.
  let desktopSteers = 0;
  ctx.deliverAntigravity = async (id, m, entry, opts) => {
    if (opts?.steerNow) desktopSteers += 1;
    entry.state = 'started';
    return { accepted: true, deliveredTo: 'desktop', item: ctx.antigravityQueueItem(id, entry), backend: 'antigravity' };
  };
  ctx.workbenchApi.prefs.antigravityMode = 'background';
  metaA.running = true;
  metaA.notFullyIdle = true;
  const directSteer = await ctx.antigravityCommand({
    action: 'turn.steer',
    args: { threadId: tidA, text: '立即引导桌面端正在跑的任务' },
  });
  assert.equal(directSteer.queued, true);
  assert.equal(desktopSteers, 0);

  const queuedForSteer = await ctx.antigravityCommand({
    action: 'turn.start',
    args: { threadId: tidA, text: '先排队再点立即发送' },
  });
  assert.equal(queuedForSteer.queued, true);
  const promoted = await ctx.antigravityCommand({
    action: 'followup.steer',
    args: { threadId: tidA, id: queuedForSteer.item.id },
  });
  assert.equal(promoted.deferred, true);
  assert.equal(promoted.queued, true);
  assert.equal(desktopSteers, 0);
  assert.equal(metaA.queue.filter(entry => entry.id === directSteer.item.id).length, 1);
  assert.equal(metaA.queue.filter(entry => entry.id === queuedForSteer.item.id).length, 1);

  metaA.desktopQueued = [{ id: 'existing-desktop-queue', text: '原队列消息', source: 'window' }];
  ctx.runAntigravitySend = async () => assert.fail('background mode activated a desktop queue button');
  const desktopQueue = await ctx.antigravityCommand({
    action: 'followup.steer',
    args: { threadId: tidA, id: 'existing-desktop-queue' },
  });
  assert.equal(desktopQueue.deferred, true);
  assert.equal(desktopQueue.queued, true);
  assert.equal(metaA.desktopQueued.length, 1);
  metaA.desktopQueued = [];

  //    (b) ACP owns live turn + global mode flipped to 'foreground' -> `turn.steer` still steers live ACP owner!
  metaA.running = false;
  metaA.notFullyIdle = false;
  ctx.antigravityAcpIdleReleaseMs = 5_000;
  const startB2 = await ctx.antigravityCommand({ action: 'turn.start', args: { threadId: tidB, text: '后台运行 B2' } });
  assert.equal(startB2.deliveredTo, 'acp');
  ctx.workbenchApi.prefs.antigravityMode = 'foreground';
  const promptsBeforeAcpSteer = promptCount;
  const acpSteer = await ctx.antigravityCommand({
    action: 'turn.steer',
    args: { threadId: tidB, text: '切前台后依然引导正在跑的 ACP' },
  });
  assert.equal(acpSteer.steered, true);
  assert.equal(acpSteer.deliveredTo, 'acp');
  assert.equal(promptCount, promptsBeforeAcpSteer + 1);
  holdPromptB?.();
  await new Promise((r) => setTimeout(r, 60));

  ctx.stopAntigravityAcp();
});

test('ACP steer keeps turn active and blocks idle release when original prompt resolves early', async (t) => {
  const root = makeTempDir(t, 'khlink-ag-steer-idle-');
  const binName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const fakeBin = path.join(root, binName);
  fs.writeFileSync(fakeBin, 'stub');
  if (process.platform !== 'win32') fs.chmodSync(fakeBin, 0o755);

  const desktopHome = path.join(root, '.gemini', 'antigravity');
  fs.mkdirSync(path.join(desktopHome, 'conversations'), { recursive: true });
  const tid = '99999999-aaaa-4bbb-8ccc-dddddddddddd';

  const pendingPrompts = [];
  const { spawnFn } = createFakeAgySpawn((msg, send) => {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.23' } } });
      return;
    }
    if (msg.method === 'authenticate') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
      return;
    }
    if (msg.method === 'session/resume') {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: tid, configOptions: [] } });
      return;
    }
    if (msg.method === 'session/prompt') {
      // Simulate real agy acp steering: when prompt #2 arrives concurrently,
      // prompt #1 immediately resolves while prompt #2 continues executing!
      if (pendingPrompts.length === 1) {
        const prev = pendingPrompts.shift();
        prev.resolve({ stopReason: 'end_turn' });
      }
      pendingPrompts.push({
        id: msg.id,
        resolve: (result) => send({ jsonrpc: '2.0', id: msg.id, result }),
      });
    }
  });

  const ctx = {
    config: { workspace: root, antigravityCliPath: fakeBin },
    antigravityHomeDir: desktopHome,
    antigravityAcpHomeDir: path.join(root, '.gemini', 'antigravity-cli'),
    antigravityAcpIdleReleaseMs: 40,
    antigravityThreads: new Map([[tid, { homeDir: desktopHome, cwd: root, lastIdx: 1, running: false }]]),
    workbenchApi: { prefs: { antigravityMode: 'background' }, onStreamDelta: () => {}, clearStream: () => {} },
    emit: () => {},
    log: () => {},
  };
  Object.assign(ctx, agSync.methods);
  ctx.saveAntigravityThreads = () => {};
  ctx.uploadAntigravityIndex = async () => {};
  ctx.pollAntigravity = async () => {};
  ctx.syncSingleAntigravityAcpConversation = async () => true;
  ctx._antigravityAcpUsesUnified = true;

  const client = new agAcp.AntigravityAcp({ executablePath: fakeBin, geminiDir: path.join(root, '.gemini'), appDataDir: 'antigravity-khlink', spawnFn });
  ctx._wireAntigravityAcpClient(client);

  const meta = ctx.antigravityThreads.get(tid);

  // 1. Start initial ACP turn
  const started = await ctx.antigravityCommand({ action: 'turn.start', args: { threadId: tid, text: '第一条任务' } });
  assert.equal(started.deliveredTo, 'acp');
  assert.equal(pendingPrompts.length, 1);
  assert.equal(meta.running, true);

  // 2. Steer mid-turn -> fake agy acp immediately resolves prompt #1 while prompt #2 runs
  const steered = await ctx.antigravityCommand({ action: 'turn.steer', args: { threadId: tid, text: '中途补充引导' } });
  assert.equal(steered.steered, true);
  assert.equal(steered.deliveredTo, 'acp');
  assert.equal(pendingPrompts.length, 1);

  // 3. Wait well beyond antigravityAcpIdleReleaseMs (40ms): daemon MUST stay alive & turn MUST stay running!
  await new Promise((r) => setTimeout(r, 140));
  assert.equal(client.isRunning(), true, 'ACP daemon must NOT be idle-killed while steered prompt is still running');
  assert.equal(meta.running, true, 'thread must stay running until steered prompt completes');
  assert.equal(ctx.antigravityAcpRunning.has(tid), true);
  assert.equal(ctx.hasActiveAntigravityAcpWork(), true);

  // 4. Steered prompt finally completes -> turn finishes and THEN idle release cleans up cleanly
  pendingPrompts.shift().resolve({ stopReason: 'end_turn' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(meta.running, false);
  assert.equal(ctx.antigravityAcpRunning.has(tid), false);

  await new Promise((r) => setTimeout(r, 90));
  assert.equal(client.isRunning(), false, 'ACP daemon should release cleanly once steered prompt finishes');
});

test('silent agy CLI usage refresh runs even in foreground mode with 2-minute interval and post-turn refresh', async (t) => {
  const root = makeTempDir(t, 'khlink-ag-cli-usage-fg-');
  const binName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const fakeBin = path.join(root, binName);
  fs.writeFileSync(fakeBin, 'stub');
  if (process.platform !== 'win32') fs.chmodSync(fakeBin, 0o755);

  const sampleJson = JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.86, reset_time: '2026-12-05T08:00:00Z' },
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.72, reset_time: '2026-12-10T00:00:00Z' },
            ],
          },
        ],
      },
    },
  });
  let desktopUiCalls = 0;
  let cliUsageCalls = 0;
  const emitted = [];
  const ctx = {
    config: { workspace: root, antigravityCliPath: fakeBin },
    antigravityUsageFile: path.join(root, 'antigravity-usage.json'),
    antigravityUsageCache: null,
    workbenchApi: { prefs: { antigravityMode: 'foreground' } },
    execFileFn: (_bin, args, _opts, cb) => {
      if (args.includes('usage')) {
        cliUsageCalls += 1;
        cb(null, sampleJson, '');
        return;
      }
      cb(new Error('unexpected exec'));
    },
    runAntigravitySend: async () => { desktopUiCalls += 1; return { ok: true, lines: [] }; },
    emit: (type, _id, payload) => emitted.push({ type, payload }),
    log: () => {},
  };
  Object.assign(ctx, agSync.methods);

  assert.equal(ctx.canUseAntigravityCliUsage(), true, 'CLI usage should be preferred even in foreground mode');
  const nextInterval = await ctx.autoRefreshAntigravityUsage(Date.now());
  assert.equal(cliUsageCalls, 1);
  assert.equal(desktopUiCalls, 0, 'must NOT open/hijack Desktop foreground window when agy CLI is available');
  assert.equal(nextInterval, 2 * 60_000, 'silent CLI auto-refresh interval should be 2 minutes');
  assert.equal(emitted.at(-1)?.type, 'antigravity.usage');
  assert.equal(emitted.at(-1)?.payload?.groups?.[0]?.fiveHour?.remainingPercent, 86);
});

test('AntigravityAcp automatically retries with a fresh daemon when authenticate hangs on first attempt', async (t) => {
  const keepAlive = setInterval(() => {}, 250);
  t.after(() => clearInterval(keepAlive));
  const root = makeTempDir(t);
  let attempt = 0;
  const logs = [];
  const { spawnFn, launches } = createFakeAgySpawn((msg, send) => {
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { version: '1.5.24' } } });
      return;
    }
    if (msg.method === 'authenticate') {
      attempt += 1;
      if (attempt === 1) {
        // Simulate a stalled startup HTTP socket inside agy acp (no response).
        return;
      }
      send({ id: msg.id, result: { _meta: { antigravity: { tier: 'pro' } } } });
    }
  });
  const client = new agAcp.AntigravityAcp({
    executablePath: process.execPath,
    configDir: root,
    spawnFn,
    initAttemptTimeouts: [80, 120],
    authAttemptTimeouts: [60, 150],
    log: (line) => logs.push(String(line)),
  });
  t.after(() => client.stop());

  const init = await client.start();
  assert.equal(init.agentInfo.version, '1.5.24');
  assert.equal(client.tier, 'pro');
  assert.equal(launches.length, 2, 'should spawn a clean second daemon after attempt 1 hung');
  assert.equal(launches[0].child.killed, true, 'hung first daemon must be killed before retrying');
  assert.equal(launches[1].child.killed, false);
  assert.ok(logs.some((l) => l.includes('restarting fresh daemon')));
});

test('AntigravityAcp does NOT retry when authenticate hangs after emitting a sign-in URL', async (t) => {
  const keepAlive = setInterval(() => {}, 250);
  t.after(() => clearInterval(keepAlive));
  const root = makeTempDir(t);
  const { spawnFn, launches } = createFakeAgySpawn((msg, send, child) => {
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { version: '1.5.24' } } });
    } else if (msg.method === 'authenticate') {
      child.stderr.write('Open the following link to authenticate the ACP server: https://example.test/oauth\n');
      // Waiting for interactive browser sign-in, never replies.
    }
  });
  const client = new agAcp.AntigravityAcp({
    executablePath: process.execPath,
    configDir: root,
    spawnFn,
    authAttemptTimeouts: [60, 150],
  });
  await assert.rejects(client.start(), { code: 'agy-auth-required', delivery: 'not_sent' });
  assert.equal(launches.length, 1, 'real sign-in prompt must fail fast without retrying');
  assert.equal(launches[0].child.killed, true);
});

test('AntigravityAcp fails cleanly with agy-timeout when all authenticate attempts hang', async (t) => {
  const keepAlive = setInterval(() => {}, 250);
  t.after(() => clearInterval(keepAlive));
  const root = makeTempDir(t);
  const { spawnFn, launches } = createFakeAgySpawn((msg, send) => {
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { version: '1.5.24' } } });
    }
    // authenticate never replies on either attempt
  });
  const client = new agAcp.AntigravityAcp({
    executablePath: process.execPath,
    configDir: root,
    spawnFn,
    authAttemptTimeouts: [50, 70],
  });
  await assert.rejects(client.start(), { code: 'agy-timeout', delivery: 'not_sent' });
  assert.equal(launches.length, 2);
  assert.equal(launches[0].child.killed, true);
  assert.equal(launches[1].child.killed, true);
});

test('a model Antigravity renamed is still found, and one it dropped is not sent as an id', () => {
  const options = [{ id: 'model', options: [{ value: 'gemini-4-hydrogen', name: 'Gemini Hydrogen' }, { value: 'gemini-4-neon', name: 'Gemini Neon' }] }];
  assert.deepEqual(agAcp.resolveAcpModelSelection('antigravity/Gemini 4 Hydrogen', '', options), { modelId: 'gemini-4-hydrogen', effort: '' });
  assert.deepEqual(agAcp.resolveAcpModelSelection('Gemini 4 Neon High', '', options), { modelId: 'gemini-4-neon', effort: 'high' });
  assert.equal(agAcp.resolveAcpModelSelection('Gemini 3.8 Flash', '', options).unknown, true);
  assert.equal(agAcp.resolveAcpModelSelection('Gemini 3.8 Flash', '', []).unknown, undefined);
});
