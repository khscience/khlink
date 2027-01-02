// Claude Code Projects on the phone (docs/zh-CN/claude-projects.md).
//
// A project is one conversation with a coordinator plus the threads it starts.
// All of it runs in Anthropic's cloud, so there is no transcript on this disk:
// it is read from, and written to, the Claude desktop window. Each project
// conversation and each of its threads becomes an ordinary Claude conversation
// on the phone, grouped under the project's name.
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseDesktopResult, ADAPTER_ERRORS } = require('./claude-desktop-result');
const { parseProjectPage, parseProjectList, parseSidebarProjects } = require('./claude-project-page');

const SCRIPT = path.join(__dirname, '../../scripts/claude-desktop-project.ps1');
const PROJECT_ROOT = 'Claude Projects';
const PEEK_MS = 2 * 60_000;
const LIST_MS = 6 * 60 * 60_000;
const LIST_RETRY_MS = 10 * 60_000;
// The window is only moved on its own accord while nobody uses the computer.
const IDLE_SECONDS = 120;
const FOLLOW_IDLE_SECONDS = 20;
const RUNNING_MS = 10 * 60_000;
const OPEN_FRESH_MS = 60_000;
// After a message: how long to wait before each look for the answer.
const FOLLOW_MS = [8_000, 15_000, 30_000, 45_000, 60_000, 60_000, 90_000, 120_000, 180_000, 300_000];
const UNSUPPORTED = '这是 Claude 的 Project 对话，这个操作请在电脑端完成。';
const ERRORS = {
  ...ADAPTER_ERRORS,
  desktop_not_running: '电脑端 Claude 没有在运行，无法打开 Project。',
  page_not_found: '电脑端 Claude 没有停在 Code 页面，无法打开 Project。',
  project_not_shown: '电脑端 Claude 没能打开这个 Project，请稍后重试，或在电脑上看看它是否还在。',
  desktop_draft_present: '电脑端这个对话的输入框里有未发送的草稿，为避免一起发出已取消。请先在电脑上处理草稿。',
  paste_failed: '没能把消息填入电脑端输入框，请重试。',
  not_sent: '消息没有发出，请到电脑上看看。',
  prompt_gone: '这个请求已经处理过了。',
  prompt_changed: '电脑上的请求已经变了，请刷新后再看。',
  button_not_found: '没能在电脑端找到对应的按钮，没有处理这个请求。',
  answer_not_confirmed: '已经点了，但电脑端还没确认，请先看看对话，勿重复操作。',
};
const WAITING_FIELDS = { waitingCategory: null, waitingRequestId: null, waitingDetail: null, waitingText: '', waitingAt: null };
const conversationId = (projectId, thread = null) => `claude-project:${projectId}${thread ? `:${thread}` : ''}`;
const hashText = (text) => crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 12);

const methods = {
  isClaudeProject(threadId) { return !!this.claudeThreads?.get(threadId)?.projectId; },

  claudeProjectsAvailable() { return process.platform === 'win32' || !!this.claudeProjectExec; },

  // One look at, or action in, the desktop window.
  async runClaudeProjectScript(mode, { projectId, thread, text, expect, choice, idleSeconds, expectCard } = {}) {
    const id = crypto.randomUUID(); const made = [];
    const temp = (name, content) => { const file = path.join(os.tmpdir(), `kh-link-project-${id}-${name}.txt`); made.push(file); if (content !== undefined) fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 }); return file; };
    const out = temp('page');
    const args = ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-Mode', mode, '-OutFile', out];
    if (projectId) args.push('-ProjectId', projectId);
    if (thread) args.push('-ThreadId', thread);
    if (text !== undefined) args.push('-TextFile', temp('text', text));
    if (expect !== undefined) args.push('-ExpectFile', temp('expect', expect), '-Choice', choice);
    if (idleSeconds) args.push('-IdleSeconds', String(idleSeconds));
    if (expectCard) args.push('-ExpectCard');
    try {
      const result = await new Promise((resolve) => {
        (this.claudeProjectExec || execFile)('powershell.exe', args, { windowsHide: true, encoding: 'utf8', timeout: 50_000 }, (error, stdout) => resolve(parseDesktopResult(error, stdout)));
      });
      let page = ''; try { page = fs.readFileSync(out, 'utf8'); } catch { /* nothing was read */ }
      return { ...result, page };
    } finally { for (const file of made) fs.rm(file, { force: true }, () => {}); }
  },

  // Sends, approvals and these reads all move the same window: one at a time.
  queueClaudeProjectWork(work) {
    const run = (this._claudeDesktopSendChain || Promise.resolve()).then(work);
    this._claudeDesktopSendChain = run.catch(() => {});
    return run;
  },

  // Called from the desktop poll's timer. Never holds it up, and takes its turn
  // at the window one short step at a time: a message from the phone goes next.
  pollClaudeProjects(now = Date.now()) {
    if (!this.claudeProjectsAvailable() || this._claudeProjectPolling || this.claudeProfileLock?.switching?.()) return null;
    const state = this._claudeProjectState ||= { peekAt: 0, listAt: 0, listTriedAt: 0, listed: null };
    if (now - state.peekAt < PEEK_MS) return null;
    state.peekAt = now;
    this._claudeProjectPolling = true;
    const work = this.lookForClaudeProjects(state, now).catch((error) => this.log(error))
      .finally(() => { this._claudeProjectPolling = false; });
    return work;
  },

  async lookForClaudeProjects(state, now = Date.now()) {
    const peek = await this.runClaudeProjectScript('peek');
    if (!peek.ok) return;
    // Whatever project the user has open on the computer is read for free.
    const shown = parseProjectPage(peek.page, peek.url, now);
    const shownId = shown && conversationId(shown.projectId, shown.threadId);
    // A known request missing from a page that may still be loading: look again, properly.
    if (shown?.threadId && !shown.thread?.permission && this.claudeThreads.get(shownId)?.waitingCategory === 'prompt') await this.readClaudeProject(shownId, { idleSeconds: IDLE_SECONDS });
    else if (shown) await this.applyClaudeProjectPage(shown);
    const rows = parseSidebarProjects(peek.page);
    const known = [...this.claudeThreads.values()].filter((meta) => meta.projectId && !meta.projectThread && !meta.archived);
    const unknown = rows.some((row) => !known.some((meta) => meta.projectTitle === row.title));
    const due = now - state.listAt > LIST_MS ? rows.length > 0 || known.length > 0 || !state.listAt : unknown;
    if (due && now - state.listTriedAt > LIST_RETRY_MS) {
      state.listTriedAt = now;
      const list = await this.queueClaudeProjectWork(() => this.runClaudeProjectScript('list', { idleSeconds: IDLE_SECONDS }));
      // Someone was at the computer: nothing was tried, so look again next round.
      if (list.reason === 'user_active') state.listTriedAt = 0;
      if (list.ok) { state.listAt = now; await this.applyClaudeProjectList(parseProjectList(list.page)); }
    }
    // Not in the sidebar, or a read that was cut short: three tries each.
    const unread = (meta) => meta.projectId && !meta.archived && !meta.projectReadAt;
    for (const meta of [...this.claudeThreads.values()].filter((item) => unread(item) && (item.projectThread || !rows.some((row) => row.title === item.projectTitle)))) {
      const tries = (this._claudeProjectFirstReads ||= new Map()); const count = tries.get(meta.id) || 0;
      if (count >= 3) continue;
      if (await this.readClaudeProject(meta.id, { idleSeconds: IDLE_SECONDS, withWaiting: !meta.projectThread })) continue;
      if (this._claudeProjectReadReason !== 'user_active') tries.set(meta.id, count + 1);
    }
    // Still running when last seen, with nothing following it any more.
    for (const meta of [...this.claudeThreads.values()].filter((item) => item.projectId && !item.archived && item.projectStatus === 'running')) {
      if (now - (meta.projectReadAt || 0) < RUNNING_MS || this._claudeProjectFollow?.has(meta.id)) continue;
      await this.readClaudeProject(meta.id, { idleSeconds: IDLE_SECONDS });
    }
    for (const row of rows) {
      const matches = [...this.claudeThreads.values()].filter((meta) => meta.projectId && !meta.projectThread && !meta.archived && meta.projectTitle === row.title);
      if (matches.length !== 1) continue;
      const meta = matches[0];
      // The sidebar counts threads waiting on the user; the page says which.
      if (!meta.projectReadAt || row.waiting !== (meta.projectSidebarWaiting || 0)) {
        const read = await this.readClaudeProject(meta.id, { idleSeconds: IDLE_SECONDS, withWaiting: true });
        if (read) this.setClaudeThreadFields(meta.id, { projectSidebarWaiting: row.waiting });
      }
    }
  },

  async applyClaudeProjectList(projects) {
    if (!projects.length) return;
    const ids = new Set(projects.map((project) => project.id));
    for (const project of projects) await this.saveClaudeProjectThread(conversationId(project.id), { projectId: project.id, projectThread: null, projectTitle: project.title, title: project.title, workdir: `${PROJECT_ROOT}/${project.title}`, archived: false });
    for (const meta of [...this.claudeThreads.values()]) {
      if (meta.projectId && !ids.has(meta.projectId) && !meta.archived) await this.saveClaudeProjectThread(meta.id, { archived: true });
    }
  },

  // Stores one conversation's fields and tells the phone when any changed.
  async saveClaudeProjectThread(threadId, changes) {
    const prior = this.claudeThreads.get(threadId);
    const statusBefore = prior ? this.claudeThreadStatus(threadId) : null;
    const differs = (key) => JSON.stringify(prior[key] ?? null) !== JSON.stringify(changes[key] ?? null);
    // When it was last read is this computer's own note, not news for the phone.
    if (prior && !Object.keys(changes).some((key) => key !== 'projectReadAt' && differs(key))) {
      if (changes.projectReadAt) this.setClaudeThreadFields(threadId, { projectReadAt: changes.projectReadAt });
      return false;
    }
    this.setClaudeThreadFields(threadId, { origin: 'project', ...(prior ? {} : { updatedAt: changes.activityAt || Date.now() }), ...changes });
    this.threadState?.set?.(threadId, { ...(this.threadState.get(threadId) || {}), backendId: 'claude' });
    this.saveClaudeThreads();
    // Until it has been read its time is unknown, and the phone would list an
    // old conversation as if something had just happened in it.
    const meta = this.claudeThreads.get(threadId);
    if (!meta.activityAt && !meta.projectReadAt) return true;
    await this.syncClaudeThreadMetadata(threadId, true).catch((error) => this.log(error));
    const status = this.claudeThreadStatus(threadId);
    if (status !== statusBefore || changes.waitingDetail !== undefined) this.emit('thread.status', threadId, { threadId, status, backend: 'claude', updatedAt: prior?.projectReadAt || !meta.activityAt ? Date.now() : meta.activityAt });
    this.emit('threads.updated', null, { backend: 'claude', count: 1, updatedAt: Date.now() });
    return true;
  },

  async uploadClaudeProjectMessages(threadId, messages) {
    const meta = this.claudeThreads.get(threadId);
    const known = meta?.projectItems || {};
    const changed = messages.filter((item) => known[item.id] !== hashText(item.text));
    if (!changed.length || !this.config.accountKey) return 0;
    this.reconcileSendReceipts?.('claude', threadId, changed);
    await this.uploadClaudeHistoryItems(threadId, changed);
    const entries = Object.entries({ ...known, ...Object.fromEntries(changed.map((item) => [item.id, hashText(item.text)])) }).slice(-400);
    const lastAt = messages.at(-1).at;
    await this.saveClaudeProjectThread(threadId, { projectItems: Object.fromEntries(entries), activityAt: lastAt, updatedAt: Math.max(lastAt, meta?.updatedAt && Object.keys(known).length ? meta.updatedAt : 0) });
    this.emit('history.updated', threadId, { threadId, itemCount: changed.length, updatedAt: lastAt, backend: 'claude' });
    return changed.length;
  },

  async applyClaudeProjectPage(page, { running = false } = {}) {
    const id = conversationId(page.projectId);
    const title = page.title || this.claudeThreads.get(id)?.projectTitle || 'Project';
    const workdir = `${PROJECT_ROOT}/${title}`;
    // The first read dates the conversation by its last message.
    const dated = (key, messages = []) => (this.claudeThreads.get(key)?.projectReadAt || !messages.length ? {} : { activityAt: messages.at(-1).at, updatedAt: messages.at(-1).at });
    if (!page.threadId) {
      const knownProject = !!this.claudeThreads.get(id)?.projectReadAt;
      const waiting = (page.threads || []).filter((thread) => thread.group === 'waiting');
      await this.saveClaudeProjectThread(id, {
        projectId: page.projectId, projectThread: null, projectTitle: title, title, workdir, archived: false, projectReadAt: Date.now(),
        projectStatus: page.busy ? 'running' : 'idle', ...dated(id, page.messages),
        ...WAITING_FIELDS, ...(waiting.length ? { waitingCategory: 'reply', waitingText: `${waiting.length} 个线程等你处理` } : {}),
      });
      await this.uploadClaudeProjectMessages(id, page.messages);
      if (page.threadsShown) await this.applyClaudeProjectThreadList(page, title, workdir, knownProject);
      return id;
    }
    const threadId = conversationId(page.projectId, page.threadId);
    const prior = this.claudeThreads.get(threadId);
    const permission = page.thread?.permission;
    // The same request can come again after it was answered: it gets an id of
    // its own, or the phone takes it for the one already dealt with.
    const same = permission && prior?.waitingCategory === 'prompt' && prior.waitingDetail?.promptKey === permission.requestId;
    const requestId = permission && (same ? prior.waitingRequestId : `${permission.requestId}-${Date.now().toString(36)}`);
    const waiting = permission ? {
      waitingCategory: 'prompt', waitingRequestId: requestId, waitingText: '等你批准', waitingAt: same ? prior.waitingAt : Date.now(),
      waitingDetail: { kind: 'permission', source: 'claude-project', requestId, promptKey: permission.requestId, tool: permission.action || '电脑端操作', summary: permission.details.slice(0, 40).join('\n') || permission.action, expect: permission.expect, answerable: permission.answerable, autoOption: false },
    } : prior?.projectGroup === 'waiting' && prior.waitingCategory === 'reply' && !running ? {} : WAITING_FIELDS;
    await this.saveClaudeProjectThread(threadId, {
      projectId: page.projectId, projectThread: page.threadId, projectTitle: title, workdir, archived: !!prior?.archived, projectReadAt: Date.now(),
      title: prior?.title || '线程', projectStatus: running || page.thread?.busy ? 'running' : 'idle', ...dated(threadId, page.thread?.messages), ...waiting,
    });
    await this.uploadClaudeProjectMessages(threadId, page.thread?.messages || []);
    await this.recountClaudeProjectWaiting(page.projectId);
    return threadId;
  },

  // The project's own "N threads wait for you" follows what its threads show.
  async recountClaudeProjectWaiting(projectId) {
    const main = this.claudeThreads.get(conversationId(projectId)); if (!main?.projectReadAt) return;
    const count = [...this.claudeThreads.values()].filter((meta) => meta.projectId === projectId && meta.projectThread && !meta.archived && meta.waitingCategory && meta.projectGroup !== 'review').length;
    await this.saveClaudeProjectThread(main.id, { ...WAITING_FIELDS, ...(count ? { waitingCategory: 'reply', waitingText: `${count} 个线程等你处理` } : {}) });
  },

  async applyClaudeProjectThreadList(page, title, workdir, knownProject = false) {
    const listed = new Set();
    for (const thread of page.threads) {
      const threadId = conversationId(page.projectId, thread.id); listed.add(threadId);
      const prior = this.claudeThreads.get(threadId);
      const waiting = thread.group === 'waiting' ? (prior?.waitingCategory === 'prompt' ? {} : { ...WAITING_FIELDS, waitingCategory: 'reply', waitingText: '等你处理' })
        : thread.group === 'review' ? { ...WAITING_FIELDS, waitingCategory: 'reply', waitingText: 'PR 等你查看' } : WAITING_FIELDS;
      await this.saveClaudeProjectThread(threadId, {
        projectId: page.projectId, projectThread: thread.id, projectTitle: title, title: thread.title, workdir, projectGroup: thread.group,
        archived: thread.group === 'resolved', projectStatus: thread.group === 'working' ? 'running' : 'idle', ...waiting,
        // One that appears in a project already followed has just been started.
        ...(!prior && knownProject ? { activityAt: Date.now() } : {}),
      });
    }
    // Not among the open ones any more: resolved (its group is folded) or archived.
    for (const meta of [...this.claudeThreads.values()]) {
      if (meta.projectId === page.projectId && meta.projectThread && !listed.has(meta.id) && !meta.archived && page.threads.complete) await this.saveClaudeProjectThread(meta.id, { archived: true });
    }
  },

  // Opens a conversation in the window, reads it and puts the window back.
  async readClaudeProject(threadId, { idleSeconds = 0, withWaiting = false } = {}) {
    const meta = this.claudeThreads.get(threadId); if (!meta?.projectId) return false;
    const result = await this.queueClaudeProjectWork(() => this.runClaudeProjectScript('read', { projectId: meta.projectId, thread: meta.projectThread, idleSeconds, expectCard: !!meta.projectThread && (meta.waitingCategory === 'prompt' || meta.projectGroup === 'waiting') }));
    this._claudeProjectReadReason = result.reason || null;
    if (!result.ok) { if (result.reason !== 'user_active') this.log(`Claude project not read: ${result.reason}`); return false; }
    await this.takeClaudeProjectPage(threadId, result);
    if (withWaiting) for (const other of [...this.claudeThreads.values()]) {
      if (other.projectId === meta.projectId && other.projectThread && !other.archived && ((other.projectGroup === 'waiting' && other.waitingCategory !== 'prompt') || !other.projectReadAt)) await this.readClaudeProject(other.id, { idleSeconds });
    }
    return true;
  },

  async takeClaudeProjectPage(threadId, result, options) {
    const page = parseProjectPage(result.page, result.url);
    const meta = this.claudeThreads.get(threadId);
    // Never file one conversation's messages under another.
    if (!page || page.projectId !== meta.projectId || (page.threadId || null) !== (meta.projectThread || null)) return false;
    await this.applyClaudeProjectPage(page, options);
    return true;
  },

  // The phone opened it: what is stored shows at once, and a fresh read follows
  // unless someone is at the computer, whose window must not change under them.
  openClaudeProject(threadId) {
    const meta = this.claudeThreads.get(threadId);
    this._claudeProjectOpening ||= new Map();
    // Waiting, but for what is not known here yet: that is worth a look right away.
    const unknown = meta?.projectGroup === 'waiting' && meta.waitingCategory !== 'prompt' && Date.now() - (meta.projectReadAt || 0) > 5_000;
    if (this._claudeProjectOpening.has(threadId) || (!unknown && Date.now() - (meta?.projectReadAt || 0) < OPEN_FRESH_MS)) return;
    const work = this.readClaudeProject(threadId, { idleSeconds: FOLLOW_IDLE_SECONDS }).catch((error) => this.log(error)).finally(() => this._claudeProjectOpening.delete(threadId));
    this._claudeProjectOpening.set(threadId, work);
  },

  // Looks for the answer after a message, further apart each time, and stops
  // once the conversation has been quiet for two looks in a row.
  followClaudeProject(threadId, step = 0, quiet = 0) {
    this._claudeProjectFollow ||= new Map();
    clearTimeout(this._claudeProjectFollow.get(threadId));
    if (step >= FOLLOW_MS.length || quiet >= 2) { this._claudeProjectFollow.delete(threadId); return; }
    const timer = setTimeout(async () => {
      const last = () => JSON.stringify([this.claudeThreads.get(threadId)?.projectItems, this.claudeThreadStatus(threadId)]);
      const before = last();
      // With any thread that started waiting, so its request shows by itself.
      const read = await this.readClaudeProject(threadId, { idleSeconds: FOLLOW_IDLE_SECONDS, withWaiting: !this.claudeThreads.get(threadId)?.projectThread }).catch((error) => { this.log(error); return false; });
      const meta = this.claudeThreads.get(threadId);
      const newest = Object.keys(meta?.projectItems || {}).length;
      const still = read && before === last() && meta?.projectStatus !== 'running' && newest > 0;
      if (this._claudeProjectFollow.get(threadId) === timer) this.followClaudeProject(threadId, step + 1, still ? quiet + 1 : 0);
    }, FOLLOW_MS[step]);
    timer.unref?.();
    this._claudeProjectFollow.set(threadId, timer);
  },

  async deliverToClaudeProject(threadId, args) {
    const refuse = (message) => { throw Object.assign(new Error(message), { delivery: 'not_sent' }); };
    const meta = this.claudeThreads.get(threadId);
    if (!this.claudeProjectsAvailable()) refuse('这台电脑暂不支持从手机操作 Claude Project。');
    if (Array.isArray(args?.attachments) && args.attachments.length) refuse('Claude Project 对话暂时只能从手机发文字，图片和文件请在电脑上添加。');
    const text = String(args?.text || '').trim();
    if (!text) refuse('消息为空');
    return this.queueClaudeProjectWork(async () => {
      const result = await this.runClaudeProjectScript('send', { projectId: meta.projectId, thread: meta.projectThread, text });
      if (!result.ok) {
        this.log(`Claude project send failed: reason=${result.reason} delivery=${result.delivery || 'unknown'}`);
        throw Object.assign(new Error(ERRORS[result.reason] || `发送到 Claude Project 失败：${result.reason}`), { delivery: result.delivery === 'not_sent' ? 'not_sent' : 'uncertain' });
      }
      // A finished thread that is written to is open again.
      if (meta.archived) await this.saveClaudeProjectThread(threadId, { archived: false });
      await this.takeClaudeProjectPage(threadId, result).catch((error) => this.log(error));
      this.followClaudeProject(threadId);
      return { turnId: `project-${Date.now()}`, deliveredTo: 'desktop', backend: 'claude' };
    });
  },

  async answerClaudeProject(threadId, { requestId, choice } = {}) {
    const meta = this.claudeThreads.get(threadId); const detail = meta?.waitingDetail;
    if (!meta?.projectThread || !detail || !requestId || detail.requestId !== requestId) throw new Error('这个提示已经处理过或已经变了，请刷新后再看。');
    if (!['allow', 'deny'].includes(choice)) throw new Error('只能选择允许或拒绝');
    return this.queueClaudeProjectWork(async () => {
      const result = await this.runClaudeProjectScript('answer', { projectId: meta.projectId, thread: meta.projectThread, expect: detail.expect, choice });
      // Answered, it goes on with the answer: not "finished" before that shows.
      if (result.ok) await this.saveClaudeProjectThread(threadId, { ...WAITING_FIELDS, projectStatus: 'running' });
      else if (['prompt_gone', 'prompt_changed'].includes(result.reason)) await this.saveClaudeProjectThread(threadId, WAITING_FIELDS);
      if (result.page) await this.takeClaudeProjectPage(threadId, result, { running: !!result.ok }).catch((error) => this.log(error));
      if (!result.ok) throw new Error(ERRORS[result.reason] || `没能在电脑端操作：${result.reason}`);
      this.followClaudeProject(threadId);
      return { answered: true, kind: 'permission' };
    });
  },

  // The phone offers "new conversation here" on the project's group.
  refuseNewInClaudeProject(workdir) {
    if (!String(workdir || '').startsWith(`${PROJECT_ROOT}/`)) return;
    throw Object.assign(new Error('Claude Project 里不能直接新建对话。请在 Project 主对话里说要做什么，它会自己开线程。'), { delivery: 'not_sent' });
  },

  async executeClaudeProjectCommand(action, args) {
    const threadId = args.threadId;
    switch (action) {
      case 'turn.start': case 'turn.steer': return this.deliverToClaudeProject(threadId, args);
      case 'claude.desktop.answer': return this.answerClaudeProject(threadId, args);
      case 'thread.read': this.openClaudeProject(threadId); return { threadId, backend: 'claude', items: [], thread: this.claudeThreads.get(threadId) || null };
      case 'history.sync': this.openClaudeProject(threadId); return { queued: false, backend: 'claude', items: 0 };
      case 'claude.desktop.open': {
        const meta = this.claudeThreads.get(threadId);
        const result = await this.queueClaudeProjectWork(() => this.runClaudeProjectScript('open', { projectId: meta.projectId, thread: meta.projectThread }));
        if (!result.ok) throw new Error(ERRORS[result.reason] || `没能在电脑上打开：${result.reason}`);
        return { opened: true };
      }
      case 'claude.desktop.read': {
        const read = await this.readClaudeProject(threadId);
        if (!read) throw new Error(ERRORS[this._claudeProjectReadReason] || '没能读取电脑上的 Project，请稍后重试。');
        if (this.claudeThreads.get(threadId)?.waitingCategory !== 'prompt') throw new Error('电脑上没有要批准的内容，直接回复这个线程就行。');
        return { threadId, read, backend: 'claude' };
      }
      case 'thread.settings.read': return this.claudeSettingsResult(threadId);
      case 'thread.ownership.read': return { threadId, owner: 'khlink', backend: 'claude' };
      default: throw new Error(UNSUPPORTED);
    }
  },
};

function install(Connector) { Object.assign(Connector.prototype, methods); }

module.exports = { install, methods, conversationId, ERRORS };
