const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseProjectPage, parseProjectList, parseSidebarProjects, messageTime } = require('../src/backends/claude-project-page');
const { methods, conversationId } = require('../src/backends/claude-projects');
const desktop = require('../src/backends/claude-desktop-sync');

const PROJECT = 'chan_01TestProject0000000000';
const THREAD = 'cmsg_01TestThread00000000000';
const OTHER = 'cmsg_01OtherThread0000000000';
const BASE = `https://claude.ai/epitaxy/project/${PROJECT}`;
const NOW = new Date(2027, 0, 2, 12, 0).getTime();
// [type, kind, name, value, children] as the script writes it.
const el = (type, name = '', children = [], kind = '', value = '') => ({ type, name, children, kind, value });
const t = (name) => el('Text', name);
const p = (...children) => el('Group', '', children);
const time = (label) => el('Text', '', [t(label)], 'time');
const head = (text) => el('Text', text, [t(text)], '标题');
const message = (n, ...children) => el('Group', `Message ${n}`, [el('Group', '', children)], '文章');
function dump(nodes, depth = 0) {
  return nodes.map((node) => [depth, node.type, node.kind, node.name.replace(/\n/g, '\\n'), node.value].join('\t') + '\n' + dump(node.children, depth + 1)).join('');
}
const permission = (who) => el('Group', `Permission request: use ${who}`, [t('Allow Claude to '), t(`use ${who}`), el('List', 'What Claude sent', [el('ListItem', 'pathnotes.md', [t('path'), t('notes.md')])]), el('Button', 'Deny'), el('Button', 'Allow once')]);
const sidebar = [
  el('Button', '周报, 1 thread waiting on you'), el('Button', 'More options for 周报'),
  el('Hyperlink', '买菜清单 khlink-test'), el('Button', 'More options for 买菜清单'),
];
const chat = el('Group', 'Chat messages', [
  message(2, head('You said: 整理周报'), p(t('整理周报')), el('Button', 'Show message actions for You said: 整理周报'), time('Jan 1, 11:18 PM')),
  message(3, el('Button', '写周报 Step 2 of 3, needs attention: 排版'), p(t('Needs your approval')), head('Claude responded: 好的，'),
    p(t('好的，运行 '), el('Text', '', [t('go.exe')], '代码'), t(' 就行。')), p(t('要点：')),
    el('List', '', [el('ListItem', '快：一分钟', [t('• '), el('Text', '', [t('快')], '紧急'), t('：一分钟')])]),
    el('Button', 'View image a.png'), el('Button', 'Download a.png'), time('8:13 AM'), t('Saturday, January 2, 2027')),
  message(4, head('Claude responded: 还在写')),
]);
const composer = (name, ...buttons) => [el('Edit', name), ...buttons.map((label) => el('Button', label))];
const row = (id, title) => el('Hyperlink', title, [], '', `${BASE}?thread=${id}`);
const projectPage = (threads) => dump([el('Document', 'x', [...sidebar, el('Group', 'Primary pane', [
  el('Button', '周报, rename project'), chat, permission('Other tool'), ...composer('Write your prompt to Claude', 'Add', 'Send'),
  el('TabItem', 'Threads'), el('Edit', 'Search threads'), ...threads])])]);
const threadPage = (body, ...buttons) => dump([el('Document', 'x', [el('Group', 'Primary pane', [
  el('Button', '周报, rename project'), chat, permission('Other tool'), ...composer('Write your prompt to Claude', 'Send'),
  el('TabItem', 'Threads'), el('Group', 'Thread messages', body), ...composer('Write your reply to Claude', ...buttons)])])]);
const threadBody = [message(1, t('You'), p(t('整理周报')), el('Button', 'Forwarded from project chat'), time('Jan 1, 11:18 PM')),
  message(2, el('Button', '2 messages from coordinator'), time('Jan 1, 11:18 PM')),
  message(3, el('List', '', [el('ListItem', 'done写初稿', [t('写初稿')]), el('ListItem', 'in progress排版', [t('排版')])]), permission('Write'))];
const WAITING = [head('Waiting on you · 1'), row(THREAD, '写周报'), t('Needs attention'), head('Working · 1'), row(OTHER, '查数据')];

test('a project conversation is read with its text, times and thread cards', () => {
  const page = parseProjectPage(projectPage(WAITING), `${BASE}?overviewTab=threads`, NOW);
  assert.equal(page.title, '周报'); assert.equal(page.threadId, null); assert.equal(page.busy, false); assert.equal(page.threadsShown, true);
  assert.deepEqual([...page.threads], [{ id: THREAD, title: '写周报', group: 'waiting' }, { id: OTHER, title: '查数据', group: 'working' }]);
  // The reply without a time is still being written.
  assert.deepEqual(page.messages.map((item) => [item.type, item.text, item.at]), [
    ['userMessage', '整理周报', new Date(2027, 0, 1, 23, 18).getTime()],
    ['agentMessage', `> 线程：[写周报](#claude-project:${PROJECT}:${THREAD})（第 2/3 步，等你批准）\n\n` + '好的，运行 `go.exe` 就行。\n\n要点：\n\n- **快**：一分钟\n\n`a.png`', new Date(2027, 0, 2, 8, 13).getTime()],
  ]);
  // The next day the same message shows its date: it stays the same message.
  const later = parseProjectPage(projectPage(WAITING).replace('8:13 AM', 'Jan 2, 8:13 AM'), BASE, NOW + 86_400_000);
  assert.deepEqual(later.messages.map((item) => item.id), page.messages.map((item) => item.id));
});

test('a message sent just now is read at once and stays the same message later', () => {
  const sent = (...times) => threadPage([message(1, head('You said: 你好'), p(t('你好')), el('Button', 'thumbs up reactions: 1'), el('Button', 'Add reaction'), p(...times))], 'Send');
  const read = (body) => parseProjectPage(body, `${BASE}?thread=${THREAD}`, NOW).thread.messages;
  const fresh = read(sent(time('now'), t('Saturday, January 2, 2027 at 11:13 AM')));
  assert.deepEqual(fresh.map((item) => [item.text, item.at]), [['你好', new Date(2027, 0, 2, 11, 13).getTime()]]);
  assert.deepEqual(read(sent(time('11:13 AM'), t('Saturday, January 2, 2027'))), fresh);
});

test('a finished thread shows as done, and folds away only when the whole list is in view', () => {
  const page = (...threads) => dump([el('Document', 'x', [el('Button', '周报, rename project'), el('Group', 'Chat messages', [
    message(1, head('Claude responded: 好'), p(t('好')), el('Button', '写周报 Resolved'), time('8:13 AM')), message(2, head('Claude responded: Bug Resolved'), p(t('Bug Resolved')), time('8:14 AM'))]),
  ...composer('Write your prompt to Claude', 'Send'), el('TabItem', 'Threads'), el('Edit', 'Search threads'), ...threads])]);
  const read = (...threads) => parseProjectPage(page(...threads), BASE, NOW);
  assert.deepEqual(read(head('Resolved · 1')).messages.map((item) => item.text), ['好\n\n> 线程：写周报（已完成）', 'Bug Resolved']);
  assert.equal(read(head('Resolved · 1')).threads.complete, true);
  assert.equal(read(head('Idle · 2'), row(THREAD, '写周报')).threads.complete, false);
  assert.equal(read().threads.complete, false, 'a list still loading says nothing');
});

test('an unread mark is not part of a thread title', () => {
  const link = { ...row(THREAD, '写周报 Unread'), children: [t('写周报'), t('Unread')] };
  const titles = (threadRow) => parseProjectPage(projectPage([head('Idle · 1'), threadRow]), BASE, NOW).threads.map((item) => item.title);
  assert.deepEqual(titles(link), ['写周报']); assert.deepEqual(titles(row(THREAD, '写周报 Unread')), ['写周报']);
});

test('a thread page gives only its own messages, request and state', () => {
  const page = parseProjectPage(threadPage(threadBody, 'Stop'), `${BASE}?overviewTab=threads&thread=${THREAD}`, NOW);
  assert.equal(page.threadId, THREAD); assert.deepEqual(page.messages, []); assert.equal(page.threads, null);
  assert.equal(page.thread.busy, true); assert.equal(page.busy, false);
  assert.deepEqual(page.thread.messages.map((item) => [item.type, item.text]), [['userMessage', '整理周报']]);
  assert.equal(page.thread.permission.action, 'use Write');
  assert.deepEqual(page.thread.permission.details, ['path notes.md']);
  assert.equal(page.thread.permission.answerable, true);
  // A request of another thread, copied into the project's conversation, is not this one's.
  assert.equal(parseProjectPage(threadPage(threadBody.slice(0, 2), 'Send'), `${BASE}?thread=${THREAD}`, NOW).thread.permission, null);
  assert.equal(parseProjectPage('', 'https://claude.ai/epitaxy/local_x'), null);
});

test('project names and message times are read from either language', () => {
  const list = dump([el('Hyperlink', '周报 Personal', [], '', BASE), el('Button', 'More options for 周报'), row(THREAD, '写周报')]);
  assert.deepEqual(parseProjectList(list), [{ id: PROJECT, title: '周报' }]);
  assert.deepEqual(parseSidebarProjects(projectPage([])), [{ title: '周报', waiting: 1 }]);
  const at = (...date) => new Date(...date).getTime();
  assert.equal(messageTime('Dec 31, 2026, 7:00 PM', NOW), at(2026, 11, 31, 19, 0));
  assert.equal(messageTime('Dec 31, 7:00 PM', NOW), at(2026, 11, 31, 19, 0));
  assert.equal(messageTime('12:05 AM', NOW), at(2027, 0, 2, 0, 5));
  assert.equal(messageTime('11:50 PM', at(2027, 0, 2, 0, 3)), at(2027, 0, 1, 23, 50));
  assert.equal(messageTime('1月1日 下午11:22', NOW), at(2027, 0, 1, 23, 22));
  assert.equal(messageTime('20:05', at(2027, 0, 2, 21, 0)), at(2027, 0, 2, 20, 5));
  assert.equal(messageTime('just now', NOW), 0);
});

function connector(pages) {
  const calls = []; const events = []; const uploads = [];
  const owner = {
    ...desktop.methods, ...methods, claudeThreads: new Map(), threadState: new Map(), config: { accountKey: 'k' }, calls, events, uploads,
    saveClaudeThreads() {}, log() {}, async syncClaudeThreadMetadata() {}, emit: (type, id, data) => events.push([type, id, data]), followClaudeProject() {},
    async uploadClaudeHistoryItems(id, items) { uploads.push([id, items.map((item) => item.text)]); },
    async runClaudeProjectScript(mode, options = {}) { calls.push([mode, options]); const next = pages.shift(); return typeof next === 'function' ? next(options) : next; },
    claudeProjectExec: () => {}, claudeSettingsResult: () => ({}),
  };
  return owner;
}
const ok = (page, query = '') => ({ ok: true, url: `${BASE}${query}`, page });

test('a project and its threads become conversations under the project name', async () => {
  const owner = connector([
    { ok: true, url: 'https://claude.ai/epitaxy/local_x', page: projectPage([]) },
    { ok: true, url: 'https://claude.ai/epitaxy/projects/browse', page: dump([el('Hyperlink', '周报 Personal', [], '', BASE), el('Button', 'More options for 周报')]) },
    ok(projectPage(WAITING), '?overviewTab=threads'), ok(threadPage(threadBody, 'Send'), `?thread=${THREAD}`), ok(threadPage(threadBody.slice(0, 1), 'Stop'), `?thread=${OTHER}`),
  ]);
  await owner.pollClaudeProjects(NOW);
  const id = conversationId(PROJECT); const thread = conversationId(PROJECT, THREAD); const other = conversationId(PROJECT, OTHER);
  assert.deepEqual([...owner.claudeThreads.keys()], [id, thread, other]);
  assert.deepEqual([id, thread, other].map((key) => owner.claudeThreadStatus(key)), ['needs_reply', 'desktop_waiting', 'desktop_running']);
  assert.deepEqual([...owner.claudeThreads.values()].map((meta) => [meta.title, meta.workdir]), [['周报', 'Claude Projects/周报'], ['写周报', 'Claude Projects/周报'], ['查数据', 'Claude Projects/周报']]);
  assert.equal(owner.claudeThreadIndexValue(thread).waiting.kind, 'permission');
  // Only the free look may run while someone uses the computer.
  assert.deepEqual(owner.calls.map(([mode, options]) => [mode, options.idleSeconds || 0]), [['peek', 0], ['list', 120], ['read', 120], ['read', 120], ['read', 120]]);
  assert.equal(owner.pollClaudeProjects(NOW + 1000), null);
  // Found long after it was last used: listed by its last message, not by now.
  assert.equal(owner.claudeThreadIndexValue(id).updatedAt, new Date(2027, 0, 2, 8, 13).getTime());
  assert.equal(owner.claudeThreadIndexValue(thread).updatedAt, new Date(2027, 0, 1, 23, 18).getTime());
  assert.ok(owner.events.filter(([type]) => type === 'thread.status').every(([, , data]) => data.updatedAt < NOW));
  const sent = owner.uploads.length; const told = owner.events.length;
  await owner.takeClaudeProjectPage(id, ok(projectPage(WAITING), '?overviewTab=threads'));
  assert.equal(owner.uploads.length, sent, 'unchanged messages are not uploaded again');
  assert.equal(owner.events.length, told, 'and the phone is not told of nothing');
  // A page of another conversation is never stored here.
  assert.equal(await owner.takeClaudeProjectPage(id, ok(threadPage(threadBody), `?thread=${THREAD}`)), false);
});

test('a computer in use postpones the first look by one round, not ten minutes', async () => {
  const sidebarOnly = { ok: true, url: 'https://claude.ai/epitaxy/local_x', page: projectPage([]) };
  const busy = { ok: false, reason: 'user_active', page: '' };
  const owner = connector([sidebarOnly, busy, sidebarOnly, busy]);
  await owner.pollClaudeProjects(NOW); await owner.pollClaudeProjects(NOW + 121_000);
  assert.deepEqual(owner.calls.map(([mode]) => mode), ['peek', 'list', 'peek', 'list']);
});

test('messages and approvals go to the very conversation the phone shows', async () => {
  const owner = connector([ok(threadPage(threadBody, 'Send'), `?thread=${THREAD}`)]);
  const thread = conversationId(PROJECT, THREAD);
  owner.claudeThreads.set(thread, { id: thread, projectId: PROJECT, projectThread: THREAD, title: '写周报' });
  const sent = await owner.deliverClaudeToDesktop(thread, { text: ' 继续 ' });
  assert.equal(sent.deliveredTo, 'desktop');
  assert.deepEqual(owner.calls.pop(), ['send', { projectId: PROJECT, thread: THREAD, text: '继续' }]);
  await assert.rejects(owner.deliverClaudeToDesktop(thread, { text: '图', attachments: [{}] }), (error) => error.delivery === 'not_sent');
  const detail = owner.claudeThreads.get(thread).waitingDetail;
  await assert.rejects(owner.answerClaudeProject(thread, { requestId: 'old', choice: 'allow' }), /已经变了/);
  await assert.rejects(owner.answerClaudeProject(thread, { requestId: detail.requestId, choice: 'allow_auto' }), /只能选择/);
  assert.equal(owner.calls.length, 0);
  // Answered: it runs on, and the same request asked again is a new one.
  const main = conversationId(PROJECT); owner.claudeThreads.set(main, { id: main, projectId: PROJECT, projectThread: null, title: '周报', projectReadAt: 1, waitingCategory: 'reply', waitingText: '1 个线程等你处理' });
  const plain = owner.runClaudeProjectScript;
  owner.runClaudeProjectScript = async () => ok(threadPage(threadBody.slice(0, 2), 'Send'), `?thread=${THREAD}`);
  await owner.answerClaudeProject(thread, { requestId: detail.requestId, choice: 'deny' });
  assert.equal(owner.claudeThreadStatus(thread), 'desktop_running');
  assert.equal(owner.claudeThreadStatus(main), 'completed');
  await new Promise((resolve) => setTimeout(resolve, 5));
  await owner.takeClaudeProjectPage(thread, ok(threadPage(threadBody, 'Send'), `?thread=${THREAD}`));
  const again = owner.claudeThreads.get(thread).waitingDetail;
  assert.notEqual(again.requestId, detail.requestId); assert.equal(again.expect, detail.expect);
  assert.equal(owner.claudeThreads.get(main).waitingText, '1 个线程等你处理');
  await owner.takeClaudeProjectPage(thread, ok(threadPage(threadBody, 'Send'), `?thread=${THREAD}`));
  assert.equal(owner.claudeThreads.get(thread).waitingDetail.requestId, again.requestId);
  owner.runClaudeProjectScript = plain;
  const run = owner.runClaudeProjectScript;
  owner.runClaudeProjectScript = async (...args) => { await run.apply(owner, args).catch(() => {}); return { ok: false, reason: 'prompt_changed', page: '' }; };
  await assert.rejects(owner.answerClaudeProject(thread, { requestId: again.requestId, choice: 'deny' }), /已经变了/);
  assert.equal(owner.calls[0][1].expect, detail.expect); assert.equal(owner.calls[0][1].choice, 'deny');
  assert.equal(owner.claudeThreadStatus(thread), 'completed');
  owner.runClaudeProjectScript = async () => ({ ok: false, reason: 'adapter_timeout', delivery: 'uncertain' });
  await assert.rejects(owner.deliverClaudeToDesktop(thread, { text: '继续' }), (error) => error.delivery === 'uncertain');
  owner.runClaudeProjectScript = async (mode, options) => { owner.calls.push([mode, options]); return { ok: true }; };
  assert.deepEqual(await owner.executeClaudeProjectCommand('claude.desktop.open', { threadId: thread }), { opened: true });
  assert.deepEqual(owner.calls.pop(), ['open', { projectId: PROJECT, thread: THREAD }]);
  await assert.rejects(owner.executeClaudeProjectCommand('thread.archive', { threadId: thread }), /电脑端完成/);
  assert.throws(() => owner.refuseNewInClaudeProject('Claude Projects/周报'), /主对话/);
  assert.equal(owner.refuseNewInClaudeProject('I:/work'), undefined);
});

test('a phone message waits for one background read at most, and a plain sync never drives the window', async () => {
  const order = []; const owner = connector([]); let release;
  const id = conversationId(PROJECT); owner.claudeThreads.set(id, { id, projectId: PROJECT, projectThread: null, title: '周报' });
  owner.runClaudeProjectScript = async (mode) => { order.push(mode); if (order.length === 1) await new Promise((resolve) => { release = resolve; }); return mode === 'send' ? ok(projectPage(WAITING)) : { ok: false, reason: 'user_active', page: '' }; };
  const background = (async () => { await owner.readClaudeProject(id); await owner.readClaudeProject(id); })();
  const sent = owner.deliverToClaudeProject(id, { text: '继续' });
  await new Promise(setImmediate); release(); await sent; await background;
  assert.deepEqual(order, ['read', 'send', 'read']);
  const source = fs.readFileSync(path.join(__dirname, '../src/backends/claude-desktop-sync.js'), 'utf8');
  assert.ok(!desktop.methods.syncClaudeDesktopSessions.toString().includes('pollClaudeProjects'));
  assert.equal(source.split('pollClaudeProjects').length, 2);
});

test('a request is not taken for answered while its card is still loading', async () => {
  const full = ok(threadPage(threadBody, 'Send'), `?thread=${THREAD}`); const early = ok(threadPage(threadBody.slice(0, 2), 'Send'), `?thread=${THREAD}`);
  const owner = connector([full, early, full]); const thread = conversationId(PROJECT, THREAD);
  owner.claudeThreads.set(thread, { id: thread, projectId: PROJECT, projectThread: THREAD, title: '写周报' });
  await owner.readClaudeProject(thread);
  const { requestId } = owner.claudeThreads.get(thread).waitingDetail;
  assert.equal(owner.calls.pop()[1].expectCard, false);
  await owner.lookForClaudeProjects({ listAt: Date.now(), listTriedAt: Date.now(), tries: new Map() }).catch(() => {});
  assert.deepEqual(owner.calls.slice(0, 2).map(([mode, options]) => [mode, options.expectCard]), [['peek', undefined], ['read', true]]);
  assert.equal(owner.claudeThreads.get(thread).waitingRequestId, requestId);
});

test('the phone can fetch a request it does not know yet, and is told when there is none', async () => {
  const full = ok(threadPage(threadBody, 'Send'), `?thread=${THREAD}`); const none = ok(threadPage(threadBody.slice(0, 2), 'Send'), `?thread=${THREAD}`);
  const owner = connector([none, { ok: false, reason: 'project_not_shown', page: '' }, full, full]); const thread = conversationId(PROJECT, THREAD);
  owner.claudeThreads.set(thread, { id: thread, projectId: PROJECT, projectThread: THREAD, title: '写周报', projectGroup: 'waiting', waitingCategory: 'reply', waitingText: '等你处理', projectReadAt: Date.now() - 10_000 });
  await assert.rejects(owner.executeClaudeProjectCommand('claude.desktop.read', { threadId: thread }), /没有要批准的内容/);
  await assert.rejects(owner.executeClaudeProjectCommand('claude.desktop.read', { threadId: thread }), /没能打开/);
  // Opened on the phone while it waits for something unknown: looked at right away.
  owner.claudeThreads.get(thread).projectReadAt = Date.now() - 10_000;
  owner.openClaudeProject(thread); await owner._claudeProjectOpening.get(thread);
  assert.equal(owner.calls.pop()[1].expectCard, true);
  assert.equal(owner.claudeThreads.get(thread).waitingDetail.kind, 'permission');
  owner.openClaudeProject(thread); assert.equal(owner._claudeProjectOpening.size, 0);
  assert.equal((await owner.executeClaudeProjectCommand('claude.desktop.read', { threadId: thread })).read, true);
});

test('the window script is plain ASCII, parses, and checks ids before touching the window', { skip: process.platform !== 'win32' }, () => {
  const file = path.join(__dirname, '..', 'scripts', 'claude-desktop-project.ps1');
  assert.ok(/^[\x00-\x7f]*$/.test(fs.readFileSync(file, 'utf8')));
  const run = (...args) => JSON.parse(require('node:child_process').execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', file, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60_000 }));
  assert.equal(run('-Mode', 'read', '-ProjectId', 'chan_x?thread=1').reason, 'bad_project_id');
  assert.equal(run('-Mode', 'answer', '-ProjectId', PROJECT, '-Choice', 'allow').reason, 'bad_thread_id');
});
