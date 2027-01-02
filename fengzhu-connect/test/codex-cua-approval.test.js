const test = require('node:test');
const assert = require('node:assert/strict');
const {
  Connector,
  commandLine, describeApproval,
  normalizeDesktopApprovalPrompt,
  matchDesktopApprovalChoice,
  semanticAnswerResult,
} = require('../src/connector');
const { WorkbenchApi } = require('../src/workbench-api');

test('describeApproval formats Codex Computer Use mcpServer/elicitation/request with persist modes', () => {
  const req = describeApproval('mcpServer/elicitation/request', {
    threadId: '01a28225-6f11-7c30-9613-250a10c3bfb1',
    turnId: 'turn-1',
    serverName: 'cua_repl',
    mode: 'form',
    message: 'Allow ChatGPT to use MiniMax Code?',
    requestedSchema: { type: 'object', properties: {} },
    _meta: {
      codex_approval_kind: 'mcp_tool_call',
      connector_id: 'computer-use',
      connector_name: 'Computer Use',
      tool_name: 'js',
      tool_params: { app: 'MiniMax Code' },
      tool_params_display: [{ name: 'app', display_name: 'App', value: 'MiniMax Code' }],
      persist: ['session', 'always'],
    },
  });
  assert.equal(req.kind, 'computer_use');
  assert.equal(req.title, '允许 ChatGPT 使用 MiniMax Code？');
  assert.match(req.detail, /Computer Use/);
  assert.equal(req.allowAlways, true);
  assert.equal(req.allowSession, false);
  assert.equal(req.acceptLabel, '允许此对话');
  assert.equal(req.alwaysLabel, '始终允许');
  assert.equal(req.declineLabel, '拒绝');
});

test('describeApproval formats generic MCP tool call, URL elicitation, and form elicitation', () => {
  const mcp = describeApproval('mcpServer/elicitation/request', {
    threadId: 't-mcp',
    serverName: 'github',
    mode: 'form',
    message: 'Create an issue in kh/app',
    requestedSchema: { type: 'object', properties: {} },
    _meta: {
      codex_approval_kind: 'mcp_tool_call',
      connector_name: 'GitHub',
      tool_name: 'create_issue',
      tool_title: '创建 Issue',
      tool_params_display: [{ name: 'repo', display_name: '仓库', value: 'kh/app' }],
      persist: ['session', 'always'],
    },
  });
  assert.equal(mcp.kind, 'mcp_elicitation');
  assert.equal(mcp.title, '允许 GitHub 执行「创建 Issue」？');
  assert.match(mcp.detail, /仓库：kh\/app/);
  assert.equal(mcp.acceptLabel, '允许一次');
  assert.equal(mcp.allowSession, true);
  assert.equal(mcp.sessionLabel, '允许此对话');
  assert.equal(mcp.allowAlways, true);
  assert.equal(mcp.alwaysLabel, '始终允许');

  const urlReq = describeApproval('mcpServer/elicitation/request', {
    threadId: 't-url',
    serverName: 'notion',
    mode: 'url',
    message: 'Sign in to Notion',
    url: 'https://example.com/oauth',
    elicitationId: 'el-1',
  });
  assert.equal(urlReq.kind, 'mcp_elicitation');
  assert.match(urlReq.title, /授权链接/);
  assert.match(urlReq.detail, /https:\/\/example\.com\/oauth/);
  assert.equal(urlReq.acceptLabel, '确认');

  const formParams = {
    threadId: 't-form',
    serverName: 'deploy',
    mode: 'form',
    message: 'Enter release config',
    requestedSchema: {
      type: 'object',
      required: ['env', 'dryRun'],
      properties: {
        env: { type: 'string', title: '部署环境', enum: ['staging', 'prod'], enumNames: ['预发', '生产'] },
        dryRun: { type: 'boolean', title: '仅演练' },
        retries: { type: 'integer', title: '重试次数' },
      },
    },
  };
  const formReq = describeApproval('mcpServer/elicitation/request', formParams);
  assert.equal(formReq.kind, 'user_input');
  assert.equal(formReq.questions.length, 3);
  const formRes = semanticAnswerResult(
    { method: 'mcpServer/elicitation/request', params: formParams },
    {
      answers: {
        env: { selected: ['prod'] },
        dryRun: { selected: ['true'] },
        retries: { customText: '3' },
      },
    },
  );
  assert.deepEqual(formRes, {
    action: 'accept',
    content: { env: 'prod', dryRun: true, retries: 3 },
    _meta: null,
  });
});

test('resolveApproval sends spec-compliant McpServerElicitationRequestResponse payloads', () => {
  const responses = [];
  const statuses = [];
  const connector = Object.create(Connector.prototype);
  connector.threadBackendId = () => 'codex';
  connector.publishThreadStatus = (threadId, status) => statuses.push([threadId, status]);
  connector.emit = () => {};
  connector.log = () => {};
  connector.codex = {
    serverRequests: new Map(),
    respond: (id, result) => responses.push({ id, result }),
  };

  const cuaParams = {
    threadId: 't-cua',
    serverName: 'cua_repl',
    mode: 'form',
    message: 'Allow ChatGPT to use MiniMax Code?',
    _meta: { connector_id: 'computer-use', persist: ['session', 'always'] },
  };
  connector.codex.serverRequests.set('1', { id: 1, method: 'mcpServer/elicitation/request', params: cuaParams });
  assert.equal(connector.resolveApproval({ rpcId: '1', threadId: 't-cua', decision: 'accept' }), true);
  assert.deepEqual(responses.at(-1), { id: 1, result: { action: 'accept', content: {}, _meta: { persist: 'session' } } });

  connector.codex.serverRequests.set('2', { id: 2, method: 'mcpServer/elicitation/request', params: cuaParams });
  assert.equal(connector.resolveApproval({ rpcId: '2', threadId: 't-cua', decision: 'acceptAlways' }), true);
  assert.deepEqual(responses.at(-1), { id: 2, result: { action: 'accept', content: {}, _meta: { persist: 'always' } } });

  connector.codex.serverRequests.set('3', { id: 3, method: 'mcpServer/elicitation/request', params: cuaParams });
  assert.equal(connector.resolveApproval({ rpcId: '3', threadId: 't-cua', decision: 'decline' }), true);
  assert.deepEqual(responses.at(-1), { id: 3, result: { action: 'decline', content: null, _meta: null } });

  connector.codex.serverRequests.set('4', { id: 4, method: 'mcpServer/elicitation/request', params: cuaParams });
  assert.equal(connector.resolveApproval({ rpcId: '4', threadId: 't-cua', decision: 'cancel' }), true);
  assert.deepEqual(responses.at(-1), { id: 4, result: { action: 'cancel', content: null, _meta: null } });

  const genericMcpParams = {
    threadId: 't-mcp',
    serverName: 'github',
    mode: 'form',
    message: 'Create issue',
    _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'] },
  };
  connector.codex.serverRequests.set('5', { id: 5, method: 'mcpServer/elicitation/request', params: genericMcpParams });
  assert.equal(connector.resolveApproval({ rpcId: '5', threadId: 't-mcp', decision: 'accept' }), true);
  assert.deepEqual(responses.at(-1), { id: 5, result: { action: 'accept', content: {}, _meta: null } });

  connector.codex.serverRequests.set('6', { id: 6, method: 'mcpServer/elicitation/request', params: genericMcpParams });
  assert.equal(connector.resolveApproval({ rpcId: '6', threadId: 't-mcp', decision: 'acceptForSession' }), true);
  assert.deepEqual(responses.at(-1), { id: 6, result: { action: 'accept', content: {}, _meta: { persist: 'session' } } });

  const urlParams = { threadId: 't-url', serverName: 'notion', mode: 'url', url: 'https://example.com' };
  connector.codex.serverRequests.set('7', { id: 7, method: 'mcpServer/elicitation/request', params: urlParams });
  assert.equal(connector.resolveApproval({ rpcId: '7', threadId: 't-url', decision: 'accept' }), true);
  assert.deepEqual(responses.at(-1), { id: 7, result: { action: 'accept', content: null, _meta: null } });
  assert.ok(statuses.length >= 7);
});

test('foreground Codex Desktop approval prompt updates mobile_running thread, exposes waiting card, and resolves via desktopAdapter', async () => {
  const threadId = '01a28225-6f11-7c30-9613-250a10c3bfb1';
  const resolvedCalls = [];
  const emitted = [];
  const connector = Object.create(Connector.prototype);
  connector.desktopStatuses = new Map([[threadId, 'mobile_running']]);
  connector.mobileOwnedThreads = new Set([threadId]);
  connector.desktopTitles = new Map([[threadId, '28 商务']]);
  connector.isBridgeOwnedThread = () => true;
  connector.connectorRunsThread = () => false;
  connector.withCodexDesktopWindowLock = async (fn) => fn();
  connector.emit = (kind, tid, value) => emitted.push({ kind, tid, value });
  connector.log = () => {};
  connector.desktopAdapter = {
    resolveApproval: async (item) => {
      resolvedCalls.push(item);
      return { ok: true, code: 'approval_resolved', delivery: 'confirmed' };
    },
  };
  const workbench = Object.create(WorkbenchApi.prototype);
  workbench.connector = connector;
  workbench.liveQuestions = new Map();
  workbench.dismissed = new Set();
  workbench._lastWaitingKeys = new Map();
  workbench.pushEvent = (kind, tid, value) => emitted.push({ kind: `wb:${kind}`, tid, value });
  connector.workbenchApi = workbench;

  connector.applyDesktopApprovalObservation(threadId, 'desktop_approval_pending', 'desktop_ui', {
    header: 'Computer Use',
    title: '允许 ChatGPT 使用 MiniMax Code?',
    detail: '',
    buttons: ['允许此对话', '始终允许', '拒绝'],
  });

  assert.equal(connector.desktopStatuses.get(threadId), 'desktop_waiting_approval');
  const waiting = connector.desktopApprovalPrompts.get(threadId);
  assert.ok(waiting);
  assert.equal(waiting.kind, 'permission');
  assert.equal(waiting.tool, 'Computer Use');
  assert.equal(waiting.summary, '允许 ChatGPT 使用 MiniMax Code?');
  assert.deepEqual(waiting.choices, ['允许此对话', '始终允许', '拒绝']);
  assert.equal(waiting.answerable, true);
  assert.match(waiting.requestId, /^codex-ap:/);

  const wbWaiting = workbench.waitingForThread(threadId);
  assert.equal(wbWaiting.summary, '允许 ChatGPT 使用 MiniMax Code?');
  assert.deepEqual(wbWaiting.choices, ['允许此对话', '始终允许', '拒绝']);

  assert.equal(matchDesktopApprovalChoice(waiting.choices, 'allow_always'), '始终允许');
  assert.equal(matchDesktopApprovalChoice(waiting.choices, 'allow_session'), '允许此对话');
  assert.equal(matchDesktopApprovalChoice(waiting.choices, 'allow'), '允许此对话');
  assert.equal(matchDesktopApprovalChoice(waiting.choices, 'deny'), '拒绝');

  const res = await connector.answerCodexOnDesktop(threadId, {
    requestId: waiting.requestId,
    choice: '始终允许',
  });
  assert.deepEqual(res, { answered: true, backend: 'codex', button: '始终允许' });
  assert.deepEqual(resolvedCalls, [{
    threadId,
    title: '28 商务',
    cardTitle: '允许 ChatGPT 使用 MiniMax Code?',
    button: '始终允许',
  }]);
  assert.equal(connector.desktopApprovalPrompts.has(threadId), false);
  assert.equal(connector.desktopStatuses.get(threadId), 'mobile_running');
  assert.equal(workbench.waitingForThread(threadId), null);
});

test('normalizeDesktopApprovalPrompt returns null for empty prompts', () => {
  assert.equal(normalizeDesktopApprovalPrompt('t1', null, true), null);
  assert.equal(normalizeDesktopApprovalPrompt('t1', { header: 'Codex', title: '', buttons: [] }, true), null);
});

test('a command waiting for approval reads as it was written, without shell quoting', () => {
  const quoted = String.raw`"C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe" -NoProfile -Command '$root='"'I:\\tmp\\khlink-test'; "'$name='"'新建文件.txt'; "'$path=Join-Path $root $name'`;
  const plain = String.raw`$root='I:\tmp\khlink-test'; $name='新建文件.txt'; $path=Join-Path $root $name`;
  assert.equal(commandLine(quoted), plain);
  assert.equal(describeApproval('item/commandExecution/requestApproval', { command: quoted, cwd: 'I:\\tmp' }).detail, `${plain}\n目录：I:\\tmp`);
  assert.equal(commandLine(String.raw`/bin/zsh -lc "echo \"hi\" && ls ~/a"`), 'echo "hi" && ls ~/a');
  assert.equal(commandLine("/bin/zsh -lc 'ls -la'"), 'ls -la');
  assert.equal(commandLine(['/bin/zsh', '-lc', 'ls -la']), 'ls -la');
  assert.equal(commandLine('/bin/zsh -lc ls'), 'ls');
  // Not one quoted word, or quoted another way: left alone.
  assert.equal(commandLine(`pwsh.exe -Command 'a' + 'b'`), `'a' + 'b'`);
  assert.equal(commandLine(String.raw`"C:\Program Files\pwsh.exe" -Command "Get-Content \\nas\x.txt"`), String.raw`Get-Content \\nas\x.txt`);
  assert.equal(commandLine('git commit -m "it\'s"'), 'git commit -m "it\'s"');
  assert.equal(commandLine('git status'), 'git status');
});
