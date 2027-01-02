// khLink Desktop Aggregated Conversation Workbench
// Unifies Codex, Claude Code, Antigravity, Pi, Hermes, and DeepSeek Harness
// over the local DPAPI-authenticated /workbench/* bridge, with Cross-Agent
// Task Groups, Broadcast Compare, Cross-Agent Context Fork, and Ctrl+K Palette.
(function (root) {
  'use strict';

  const Md = root.KhWorkbenchMd;
  const invoke = (...args) => root.__TAURI__.core.invoke(...args);
  const toast = (msg) => { if (typeof root.toast === 'function') root.toast(msg); };
  const esc = (s) => Md.esc(s);
  const safeUri = (s) => encodeURIComponent(
    typeof String.prototype.toWellFormed === 'function'
      ? String(s ?? '').toWellFormed()
      : String(s ?? '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/g, (m) => (m.length === 2 ? m[0] + '\uFFFD' : '\uFFFD'))
  );
  // One line-icon set (lucide paths, 16px, stroke 1.5) instead of emoji.
  const ICONS = {
    x: '<path d="m6 6 12 12M18 6 6 18"/>',
    folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>',
    sliders: '<path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
    paperclip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    queueError: '<circle cx="12" cy="12" r="9" fill="currentColor" stroke="none"/><path d="M12 7.5v5.5M12 16.5h.01" stroke="var(--surface)" stroke-width="2"/>',
    queueSend: '<path d="M3 4v6l9 2-9 2v6l13-8Z"/><circle cx="17.5" cy="17.5" r="4.5" fill="var(--surface-strong)"/><path d="M17.5 15v2.7l1.6 1"/>',
    refresh: '<path d="M20 7v5h-5"/><path d="M4 17v-5h5"/><path d="M5.5 9a7 7 0 0 1 12-2L20 12M4 12l2.5 5a7 7 0 0 0 12-2"/>',
    help: '<circle cx="12" cy="12" r="9.5"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-2.9 2.5-2.9 4"/><path d="M12 17.3h.01"/>',
    message: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    stop: '<rect width="12" height="12" x="6" y="6" rx="2"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
    send: '<path d="m2 3 20 9L2 21l.1-7.2L15 12 2.1 10.2Z" stroke="none" fill="currentColor"/>',
    arrowUp: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
    arrowDown: '<path d="M12 5v14"/><path d="m5 12 7 7 7-7"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    zoomIn: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M11 8v6"/><path d="M8 11h6"/>',
    zoomOut: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M8 11h6"/>',
    dial: '<circle cx="12" cy="12" r="9" opacity="0.28"/><path d="M12 3a9 9 0 0 1 6.36 2.64"/>',
    more: '<circle cx="5" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="19" cy="12" r="1.5" fill="currentColor"/>',
    copy: '<rect width="13" height="13" x="8" y="8" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>',
    openExternal: '<path d="M13 5h6v6m0-6-9 9"/><path d="M18 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    forward: '<polyline points="15 17 20 12 15 7"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/>',
    rows: '<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h10"/>',
    tabs: '<rect width="18" height="16" x="3" y="5" rx="2"/><path d="M3 10h18"/><path d="M9 5v5"/><path d="M15 5v5"/>',
    columns: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/>',
    network: '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/>',
    chevronRight: '<path d="m9 18 6-6-6-6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    bellOff: '<path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5"/><path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/><path d="m2 2 20 20"/>',
  };
  const icon = (name) => `<svg class="wb-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  const isMobileWorkbench = () => Boolean(root.KhMobileWorkbench || (typeof document !== 'undefined' && document.body?.classList.contains('mobile-wb')));
  const engineLabel = () => isMobileWorkbench() ? '电脑连接器' : 'khLink 后台引擎';
  const updateTargetLabel = () => isMobileWorkbench() ? '电脑连接器' : 'khLink';
  async function copyToClipboard(text) {
    const val = String(text ?? '');
    if (typeof root.KhMobileWorkbench?.copyText === 'function') {
      root.KhMobileWorkbench.copyText(val);
      return;
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(val);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = val;
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none;left:-9999px;';
    document.body.appendChild(ta);
    ta.select();
    try {
      if (!document.execCommand('copy')) throw new Error('copy failed');
    } finally {
      ta.remove();
    }
  }

  const AGENTS = {
    codex: { name: 'Codex', short: 'Codex', cls: 'wb-agent-codex', color: '#2a78d6', logo: 'brand/agent_codex.png' },
    claude: { name: 'Claude Code', short: 'Claude', cls: 'wb-agent-claude', color: '#d9773a', logo: 'brand/agent_claude.png' },
    antigravity: { name: '反重力', short: '反重力', cls: 'wb-agent-antigravity', color: '#1baf7a', logo: 'brand/agent_antigravity.png' },
    pi: { name: 'Pi', short: 'Pi', cls: 'wb-agent-pi', color: '#0e9aa7', logo: 'brand/agent_pi.png' },
    hermes: { name: 'Hermes', short: 'Hermes', cls: 'wb-agent-hermes', color: '#b862c7', logo: 'brand/agent_hermes.png' },
    dsh: { name: 'DeepSeek', short: 'DSH', cls: 'wb-agent-dsh', color: '#6250d6', logo: 'brand/agent_dsh.png' },
  };
  const agentInfo = (id) => AGENTS[id] || { name: id || 'Agent', short: id || 'Agent', cls: 'wb-agent-codex', color: '#445dd6', logo: '' };
  function agentLogo(id, cls = '') {
    const info = agentInfo(id);
    if (!info.logo) return `<span class="wb-dot" style="--agent:${esc(info.color)}" title="${esc(info.name)}"></span>`;
    return `<img class="wb-agent-logo ${cls}" src="${info.logo}" alt="${esc(info.short)}" title="${esc(info.name)}" draggable="false">`;
  }
  // Phone pages follow the native single-agent screen: an 18px logo and the
  // name above a reply, a copy icon and the time below it.
  function mobileTime(at) {
    const d = new Date(Number(at) || at || 0);
    if (!at || Number.isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function mobileAgentHead(backend, name, extra = '') {
    return `<div class="wb-msg-head m-agent-head">${agentLogo(backend, 'is-m')}<strong class="m-agent-name">${esc(name)}</strong>${extra}</div>`;
  }
  let usageRevision = 0;
  let usageSource = null;
  let usageStatus = '';
  let projectMobileUsage;
  let mobileFooters = {};
  function syncMobileUsage(members, items, grouped) {
    if (typeof root.KhAndroid?.setUsageContext !== 'function' || !root.createWorkbenchUsageProjection) return;
    const descriptors = members.map(m => ({ id: m.threadId || m.id, backend: m.backend || '',
      busy: Boolean(m.stream) || isBusyStatus(m.status) || isWaitingStatus(m.status) }));
    const status = JSON.stringify(descriptors);
    if (items === usageSource && status === usageStatus) return;
    usageSource = items;
    usageStatus = status;
    if (!projectMobileUsage) projectMobileUsage = root.createWorkbenchUsageProjection();
    const threads = projectMobileUsage(descriptors, items, grouped);
    if (!threads) return;
    usageRevision++;
    mobileFooters = {};
    root.KhAndroid.setUsageContext(JSON.stringify({ revision: usageRevision, threads }));
  }
  function mobileMsgFoot(text, at, extra = '', usage = '') {
    const time = at ? `<span class="m-time">${esc(mobileTime(at))}</span>` : '';
    return (
      `<div class="wb-msg-foot m-foot${usage ? ' has-usage' : ''}">` +
        (text ? `<button type="button" class="m-icon-btn" data-action="copy-text" data-text="${esc(safeUri(text))}" aria-label="复制这条消息">${icon('copy')}</button>` : '') +
        (usage ? `<span class="m-foot-lines">${time}<span class="m-usage">${esc(usage)}</span></span>` : time) +
        extra +
      `</div>`
    );
  }
  // The phone's chat theme (WeChat-like): the same pictures as the native chat,
  // bubbles beside avatars, a centered time when five minutes have passed.
  const isWechat = () => isMobileWorkbench() && document.documentElement?.dataset.skin === 'wechat';
  const sessionAvatar = (id, cls = '') => `<img class="wx-av ${cls}" src="session-avatar/${encodeURIComponent(id || '')}" alt="" draggable="false">`;
  const selfAvatar = () => `<img class="wx-av" src="self-avatar" alt="" draggable="false">`;
  const WX_DAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  function wxDay(at) {
    const d = new Date(Number(at) || at || 0);
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const days = Math.floor((start - d) / 86400000) + 1;
    return { d, today: d >= start, days, sameYear: d.getFullYear() === start.getFullYear() };
  }
  function wxTimeLabel(at) {
    if (!at) return '';
    const { d, today, days, sameYear } = wxDay(at);
    const clock = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (today) return clock;
    if (days <= 1) return `昨天 ${clock}`;
    if (days < 7) return `${WX_DAYS[d.getDay()]} ${clock}`;
    return sameYear ? `${d.getMonth() + 1}月${d.getDate()}日 ${clock}` : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${clock}`;
  }
  function wxListTime(at) {
    if (!at) return '';
    const { d, today, days, sameYear } = wxDay(at);
    if (today) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (days <= 1) return '昨天';
    if (days < 7) return WX_DAYS[d.getDay()];
    return sameYear ? `${d.getMonth() + 1}/${d.getDate()}` : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  }
  /** A centered time before a message when five minutes passed since the last one. */
  function wxTimeMarks() {
    let last = 0;
    return (at) => {
      const t = Number(at) || 0;
      if (!t || (last && t - last < 5 * 60e3)) { if (t) last = last || t; return ''; }
      last = t;
      return `<div class="wx-time">${esc(wxTimeLabel(t))}</div>`;
    };
  }
  const wxCopyAttrs = (text) => `data-wx-copy="${esc(safeUri(text || ''))}"`;
  const isBusyStatus = s => /^(?:(?:desktop|mobile)[_-])?(?:running|streaming|active|in[ _-]?progress|started)$/i.test(String(s || '').trim());
  const isWaitingStatus = (s) => /waiting|approval|question|input/i.test(String(s || ''));
  const isErrorStatus = (s) => /error|fail|crash/i.test(String(s || ''));
  const isDoneStatus = s => /^(?:(?:desktop|mobile)[_-])?(?:completed|done|finished|succeeded)$/i.test(String(s || '').trim());
  const isIdleStatus = s => /^(?:(?:desktop|mobile)[_-])?idle$/i.test(String(s || '').trim());
  const reducedMotion = () => root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;

  const state = {
    active: false,
    loaded: false,
    loadingError: null,
    eventsStarted: false,
    computerName: '',
    workspace: '',
    prefs: { codexMode: 'background', claudeMode: 'foreground', antigravityMode: 'background', autoMinimizeForeground: true, streamReveal: true },
    rolePresets: [],
    backends: [],
    recentWorkdirs: [],
    threads: [],
    groups: [],
    approvals: [],
    questions: [],
    // Navigation & filters
    filter: 'all',          // 'all' | 'attention' | 'groups'
    groupBy: 'time',        // 'time' | 'project' | 'agent'
    search: '',
    railLimit: 80,
    railBeforeSearch: 0,
    bucketLimits: new Map(),
    closedAgents: new Set(),
    closedProjects: new Set(),
    pendingPins: new Map(),
    groupListActions: false,
    selectedKind: null,     // 'thread' | 'group' | null
    selectedId: null,
    // Single thread detail
    threadData: { items: [], hasMore: false, stream: null, approvals: [], question: null, followups: [] },
    // Group detail
    groupData: null,        // { group, members, entries }
    groupViewMode: 'timeline', // 'timeline' | 'tabs' | 'split'
    groupNotes: new Map(), // unsaved goal, brief and decision by group ID
    groupDrawer: null,      // null | 'brief' | 'relays'
    groupTargets: new Set(),// selected member threadIds (empty => @all)
    groupIncludeBrief: false,
    groupIncludeContext: false, // 附带群上下文 (free mode)
    sendSteer: new Set(),   // phone: threads whose running-turn sends go in now instead of queuing
    mobilePageId: null,
    groupEnteredMemberId: null, // desktop: member sub-card explicitly clicked/focused inside the open group
    // Sending & UI state
    sending: new Set(),
    stopping: new Map(),
    queueActions: new Map(),
    retriedFailures: new Map(),
    outbox: new Map(),
    createdThreads: new Map(),
    questionForms: new Map(), // edits and delivery state scoped to the original card
    nextStepReplies: new Map(),
    composerDrafts: new Map(), // key -> text
    attachments: new Map(),    // draft key -> [{ path, name, kind, size }]
    groupHistory: null,        // older-page cursor for each member in the open group
    threadHistoryLoading: false,
    threadHistoryAutoLoading: false,
    threadHistoryPrepending: false,
    topoCollapsed: true,
    openSteps: new Set(),      // folded step runs the user opened (keyed by their first item)
    seenItemIds: new Map(),    // threadId -> Set<itemId>
    revealAnimations: new Map(), // itemId -> { full, shown, raf }
    imageCache: new Map(),     // cacheKey -> { status, dataUrl, mimeType, bytes, error }
    threadSettings: new Map(), // threadId -> { supported, current, models, permissionModes, ... }
    composerPopover: null,     // null | 'perm' | 'model'
    streamStickBottom: true,   // keep stream pinned to bottom while user stays at bottom
    recentDone: new Map(),     // threadId -> completedAt (for unread just-finished tasks)
    lastDoneAt: new Map(),     // threadId -> completedAt (for topology elapsed age after dot clears)
    readThreads: new Map(),    // threadId -> lastViewedAt (clears just-finished badge once opened)
    doneAcknowledged: new Set(), // threadId whose current completed state has already been viewed/cleared
    finishedThreads: null,     // phone only: Set of finished, not yet seen threads, as the app's own lists show them
    mutedThreads: new Set(),   // threadId with update reminders muted ("不再提醒更新")
    hideGroupedThreads: (() => { try { return localStorage.getItem('khlink.workbench.hideGroupedThreads') === '1'; } catch { return false; } })(),
    modal: null,            // { type, ... }
    paletteIndex: 0,
    paletteQuery: '',
  };

  let railRefreshTimer = null;
  let railRefreshRunning = false;
  let railRefreshAgain = false;
  let railRefreshDeferred = false;
  let railRefreshLastAt = 0;
  const MOBILE_RAIL_GAP_MS = 8000;
  // A busy conversation refreshes the rail many times a second; a click whose
  // press and release land on two different renders is lost. Hold the rail
  // still while the pointer is down on it.
  let railPointerDown = false;
  let desktopRailDragging = false;
  let railRenderPending = false;
  // Same for the message list: a busy conversation redraws it often, which
  // would swallow clicks (opening a folded step) and break text selection.
  let threadViewGeneration = 0;
  let latestThreadRefresh = 0;
  let latestGroupRefresh = 0;
  let stagePointerDown = false;
  let stageBodyPending = false;
  let streamPointerHolding = false;
  let streamTouchHolding = false;
  const unpinnedReaders = new WeakSet();
  const readerScrollUpUntil = new WeakMap();
  let detailRefreshTimer = null;
  let detailRefreshRunning = false;
  let detailRefreshAgain = false;
  let detailNeedsSync = false;
  let retryTimer = null;

  async function wbApi(method, route, body) {
    const command = method === 'POST' && route === '/workbench/command';
    let payload = command ? { ...body, deliveryReceipt: true } : body ?? null;
    if (command && !body.args?.driverMode) {
      const driverMode = memberDriverMode(body.threadId || body.args?.threadId);
      if (driverMode) payload = { ...payload, args: { ...payload.args, driverMode } };
    }
    const response = await invoke('workbench_request', { method, route, body: payload });
    if (command && response?.ok === false) {
      const delivery = response.delivery === 'not_sent' ? 'not_sent' : 'uncertain';
      throw Object.assign(new Error(response.error || (delivery === 'not_sent' ? '指令未发送' : '送达未确认，请核对目标会话')),
        { delivery, code: response.code });
    }
    return response;
  }

  function needsAntigravitySetup(code) {
    return !isMobileWorkbench() && ['agy-auth-required', 'agy-not-found', 'agy-version-too-old'].includes(code);
  }

  function focusSelfSoon() {
    if (!state.prefs.autoMinimizeForeground) return;
    setTimeout(() => { invoke('workbench_focus_self').catch(() => {}); }, 180);
  }

  function effectiveDriver(backend, threadId) {
    if (backend === 'codex') return state.prefs.codexThreadModes?.[threadId] || state.prefs.codexMode || 'background';
    if (backend === 'claude') return state.prefs.claudeMode || 'foreground';
    if (backend === 'antigravity') {
      const thread = threadId ? state.threads.find((row) => row.id === threadId) : null;
      if (thread?.acpManaged) return 'background';
      const agBackend = state.backends.find((b) => b.id === 'antigravity');
      return (state.prefs.antigravityMode === 'background' && agBackend?.supportsBackground) ? 'background' : 'foreground';
    }
    return 'background';
  }

  function driverLabel(backend, threadId) {
    const mode = effectiveDriver(backend, threadId);
    if (mode === 'background') {
      if (backend === 'codex') return { text: '后台运行', fg: false };
      if (backend === 'claude') return { text: '后台 CLI', fg: false };
      if (backend === 'antigravity') return { text: '后台 ACP', fg: false };
      return { text: '后台直连', fg: false };
    }
    return {
      text: state.prefs.autoMinimizeForeground ? '前台联动 · 自动最小化' : '前台联动',
      fg: true,
    };
  }

  function currentThread() {
    if (state.selectedKind !== 'thread' || !state.selectedId) return null;
    return state.threads.find((t) => t.id === state.selectedId) || null;
  }

  function currentGroup() {
    if (state.selectedKind !== 'group' || !state.selectedId) return null;
    return state.groups.find((g) => g.id === state.selectedId) || null;
  }

  function memberDriverMode(threadId) {
    const member = currentGroup()?.members?.find(m => m.threadId === threadId);
    return member && ['codex', 'claude', 'antigravity'].includes(member.backend) && ['foreground', 'background'].includes(member.driverMode)
      ? member.driverMode : undefined;
  }

  function invalidateAntigravityCaches() {
    for (const k of [...optionCache.keys()]) {
      if (k === 'antigravity' || k.startsWith('antigravity:')) optionCache.delete(k);
    }
    for (const row of state.threads) {
      if (row?.backend === 'antigravity') settingsReadAt.delete(row.id);
    }
    if (state.selectedKind === 'thread' && state.selectedId) {
      const cur = state.threads.find((x) => x.id === state.selectedId);
      if (cur?.backend === 'antigravity') loadThreadSettings(state.selectedId, { force: true });
    } else if (state.selectedKind === 'group' && state.selectedId) {
      const g = state.groups.find((x) => x.id === state.selectedId);
      for (const m of g?.members || []) {
        if (m.backend === 'antigravity') loadThreadSettings(m.threadId, { force: true });
      }
    }
  }

  function openNativeThreadSettings(threadId) {
    const mode = memberDriverMode(threadId);
    if (mode && typeof root.KhAndroid?.openMemberSettings === 'function') root.KhAndroid.openMemberSettings(threadId, mode);
    else root.KhAndroid?.openSettings?.(threadId);
  }

  function desktopTabView() {
    return !isMobileWorkbench() && state.selectedKind === 'group' && state.groupViewMode === 'tabs';
  }

  function pageMember(g = currentGroup()) {
    if (!g) return null;
    const isMemberPage = isMobileWorkbench() ? state.groupViewMode === 'split' : state.groupViewMode === 'tabs';
    if (!isMemberPage) return null;
    const members = state.groupData?.members || g.members || [];
    return members.find(m => m.threadId === state.mobilePageId) || members[0] || null;
  }

  function memberDraftKey(groupId, threadId) {
    return 'member:' + JSON.stringify([groupId, threadId]);
  }

  function draftKey() {
    const member = pageMember();
    if (member) return memberDraftKey(state.selectedId, member.threadId);
    if (currentGroup() && state.groupTargets.size) {
      const targets = [...state.groupTargets].sort();
      return targets.length === 1 ? memberDraftKey(state.selectedId, targets[0]) : 'recipients:' + JSON.stringify([state.selectedId, targets]);
    }
    return state.selectedKind && state.selectedId ? `${state.selectedKind}:${state.selectedId}` : 'none';
  }

  let desktopDraftScope = '';
  let viewOwner; // Shell account at the time we populated the workbench.
  let connectorScope = ''; // May change independently when switching computers.
  let desktopRailPrefsScope = '';
  let desktopReadStateScope = '';
  function desktopReadStorageKey() {
    return desktopDraftScope ? `khlink.workbench.readDone.${desktopDraftScope}` : '';
  }
  function restoreDesktopReadState() {
    if (isMobileWorkbench() || !desktopDraftScope || desktopReadStateScope === desktopDraftScope) return;
    desktopReadStateScope = desktopDraftScope;
    const key = desktopReadStorageKey();
    if (!key) return;
    try {
      const parsed = JSON.parse(root.localStorage.getItem(key) || 'null');
      if (!parsed || typeof parsed !== 'object') return;
      if (parsed.read && typeof parsed.read === 'object') {
        for (const [id, ts] of Object.entries(parsed.read)) {
          const n = Number(ts) || 0;
          if (id && n > (state.readThreads.get(id) || 0)) state.readThreads.set(id, n);
        }
      }
      if (Array.isArray(parsed.acked)) {
        for (const id of parsed.acked) if (id) state.doneAcknowledged.add(String(id));
      }
    } catch { /* Ignore malformed local read state. */ }
  }
  function persistDesktopReadState() {
    if (isMobileWorkbench()) return;
    const key = desktopReadStorageKey();
    if (!key) return;
    try {
      const entries = [...state.readThreads.entries()]
        .filter(([id, ts]) => id && Number(ts) > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 400);
      const keep = new Set(entries.map(([id]) => id));
      const acked = [...state.doneAcknowledged].filter(id => keep.has(id)).slice(0, 400);
      root.localStorage.setItem(key, JSON.stringify({ read: Object.fromEntries(entries), acked }));
    } catch { /* Ignore storage quota errors. */ }
  }
  function readClosedProjectsPref() {
    try {
      const raw = draftStorage('closedProjects');
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x) : []);
    } catch { return new Set(); }
  }
  function saveClosedProjectsPref() {
    const arr = [...state.closedProjects].slice(-200);
    draftStorage('closedProjects', arr.length ? JSON.stringify(arr) : '');
  }
  function isThreadMuted(id) {
    return Boolean(id && state.mutedThreads.has(String(id)));
  }
  function readMutedThreadsPref() {
    try {
      const raw = draftStorage('mutedThreads');
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()) : []);
    } catch { return new Set(); }
  }
  function saveMutedThreadsPref() {
    const arr = [...state.mutedThreads].slice(-500);
    draftStorage('mutedThreads', arr.length ? JSON.stringify(arr) : '');
  }
  function syncDesktopMutedToNative() {
    if (isMobileWorkbench()) return;
    try {
      void invoke('set_muted_threads', { ids: [...state.mutedThreads] }).catch(() => {});
    } catch { /* Ignore in non-Tauri test environments. */ }
  }
  function applyMutedThreadsSnapshot(ids, { persist = true, notifyNative = true } = {}) {
    if (!Array.isArray(ids)) return;
    const next = new Set(ids.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()));
    state.mutedThreads = next;
    for (const id of next) {
      state.recentDone.delete(id);
      state.doneAcknowledged.add(id);
      unseenReplies.delete(id);
    }
    for (const t of state.threads) t.muted = next.has(t.id);
    if (persist) saveMutedThreadsPref();
    if (notifyNative) syncDesktopMutedToNative();
  }
  async function setThreadMuted(threadId, muted, { syncServer = true, notifyToast = true } = {}) {
    const id = String(threadId || '').trim();
    if (!id) return false;
    const next = Boolean(muted);
    if (next) state.mutedThreads.add(id);
    else state.mutedThreads.delete(id);
    for (const t of state.threads) if (t.id === id) t.muted = next;
    // Clear existing done/reply reminders on mute; also stamp current time on
    // unmute so older updates from while muted do not suddenly burst as unread.
    state.recentDone.delete(id);
    unseenReplies.delete(id);
    if (!isMobileWorkbench()) markDesktopDoneSeen(id, Date.now());
    else state.readThreads.set(id, Date.now());
    saveMutedThreadsPref();
    syncDesktopMutedToNative();
    if (isMobileWorkbench()) {
      root.KhMobileWorkbench?.setThreadMuted?.(id, next);
      root.KhMobileWorkbench?.syncDetailMuted?.(id, next);
    }
    renderRail();
    renderStageHeaderOnly();
    if (notifyToast) toast(next ? '已关闭此对话的更新提醒' : '已重新开启此对话的更新提醒');
    if (syncServer) {
      try {
        const res = await wbApi('POST', `/workbench/threads/${encodeURIComponent(id)}/mute`, {
          muted: next,
          changedAt: Date.now(),
        });
        if (Array.isArray(res?.mutedIds)) {
          applyMutedThreadsSnapshot(res.mutedIds, { persist: true, notifyNative: true });
          renderRail();
          renderStageHeaderOnly();
        }
      } catch {
        // Older connectors without /mute still keep the local setting active.
      }
    }
    return next;
  }
  function toggleThreadMute(threadId, opts = {}) {
    return setThreadMuted(threadId, !isThreadMuted(threadId), opts);
  }
  let mobileRailPrefsRestored = false;
  function restoreMobileRailPrefs() {
    if (!isMobileWorkbench() || mobileRailPrefsRestored) return;
    mobileRailPrefsRestored = true;
    const savedFilter = draftStorage('filter');
    if (['all', 'attention', 'groups'].includes(savedFilter)) state.filter = savedFilter;
    const savedGroupBy = draftStorage('groupBy');
    if (['agent', 'project', 'time'].includes(savedGroupBy)) state.groupBy = savedGroupBy;
    state.closedProjects = readClosedProjectsPref();
    if (!state.mutedThreads.size) state.mutedThreads = readMutedThreadsPref();
  }
  function restoreDesktopRailPrefs() {
    if (isMobileWorkbench() || !desktopDraftScope || desktopRailPrefsScope === desktopDraftScope) return;
    desktopRailPrefsScope = desktopDraftScope;
    restoreDesktopReadState();
    const savedFilter = draftStorage('filter');
    if (['all', 'attention', 'groups'].includes(savedFilter)) state.filter = savedFilter;
    const savedGroupBy = draftStorage('groupBy');
    if (['agent', 'project', 'time'].includes(savedGroupBy)) state.groupBy = savedGroupBy;
    state.closedProjects = readClosedProjectsPref();
    state.mutedThreads = readMutedThreadsPref();
    syncDesktopMutedToNative();
  }
  function draftStorage(key, value) {
    const mobile = root.KhMobileWorkbench;
    if (mobile) return value === undefined ? mobile.getLocal(key, viewOwner) : mobile.putLocal(key, value, viewOwner);
    if (!desktopDraftScope) return null;
    const name = 'khlink.workbench.v1:' + desktopDraftScope + ':' + key;
    try {
      if (value === undefined) return root.localStorage.getItem(name);
      if (value) root.localStorage.setItem(name, value);
      else root.localStorage.removeItem(name);
    } catch { /* Drafts remain available in the current window. */ }
  }

  const isGroupDraft = key => /^(group|member|recipients):/.test(key);
  function readDraft(key) {
    if (!state.composerDrafts.has(key) && isGroupDraft(key)) {
      const value = draftStorage('text:' + key);
      if (value) state.composerDrafts.set(key, value);
    }
    return state.composerDrafts.get(key) || '';
  }

  function writeDraft(key, value) {
    if (state.composerDrafts.get(key) === value) return;
    state.composerDrafts.set(key, value);
    if (isGroupDraft(key)) draftStorage('text:' + key, value);
  }

  const savedViews = new Map();
  function saveGroupView(g) {
    if (!g) return;
    const value = JSON.stringify({ view: state.groupViewMode, page: state.mobilePageId, targets: [...state.groupTargets] });
    if (savedViews.get(g.id) !== value) {
      savedViews.set(g.id, value);
      draftStorage('view:' + g.id, value);
    }
  }

  function restoreGroupView(g) {
    let saved = null;
    try { saved = JSON.parse(savedViews.get(g.id) || draftStorage('view:' + g.id) || 'null'); } catch { /* older or invalid data */ }
    const ids = new Set((g.members || []).map(m => m.threadId));
    const savedView = saved?.view;
    if (!isMobileWorkbench() && savedView === 'tabs') state.groupViewMode = 'tabs';
    else if (savedView === 'split' || (isMobileWorkbench() && savedView === 'tabs') || (!saved && g.kind === 'compare')) state.groupViewMode = 'split';
    else state.groupViewMode = 'timeline';
    const lastMember = saved?.page || saved?.left;
    state.mobilePageId = ids.has(lastMember) ? lastMember : null;
    state.groupTargets = new Set((Array.isArray(saved?.targets) ? saved.targets : []).filter(id => ids.has(id)));
  }

  function saveCurrentDraft() {
    const input = document.getElementById('wb-composer-input');
    if (input?.dataset.draftKey) writeDraft(input.dataset.draftKey, input.value);
  }

  // ---- Model / effort / permission pickers (per conversation, like T3 Code) ----
  // Every conversation keeps its own model, effort and permission mode; a
  // change applies from its next turn. The efforts offered follow the model.
  const optionCache = new Map();   // backend -> Promise<options>
  const pickerData = new Map();    // field prefix -> options last shown
  const pickerLoads = new WeakMap();
  function backendOptions(backend, { refresh = false, driverMode = '' } = {}) {
    const mode = backend === 'antigravity' ? (driverMode || effectiveDriver('antigravity')) : '';
    const cacheKey = mode ? `${backend}:${mode}` : backend;
    if (refresh || !optionCache.has(cacheKey)) {
      const qs = mode ? `?driverMode=${encodeURIComponent(mode)}` : '';
      const request = wbApi('GET', `/workbench/backends/${encodeURIComponent(backend)}/options${qs}`)
        .catch((err) => ({ backend, supported: true, models: [], permissionModes: [], error: String(err) }));
      optionCache.set(cacheKey, request);
      request.then(opts => { if (opts?.error && optionCache.get(cacheKey) === request) optionCache.delete(cacheKey); });
    }
    return optionCache.get(cacheKey);
  }
  function modelOptionsHtml(models, current) {
    const list = [...(models || [])];
    if (!list.some((m) => m.id === '')) list.unshift({ id: '', label: '默认' });
    if (current && !list.some((m) => m.id === current)) list.push({ id: current, label: `${current}（当前）` });
    return list.map((m) => `<option value="${esc(m.id)}" ${m.id === (current || '') ? 'selected' : ''}>${esc(m.label || m.id || '默认')}</option>`).join('');
  }
  function effortOptionsHtml(models, modelId, current) {
    const model = (models || []).find((m) => m.id === modelId) || (models || []).find((m) => m.isDefault);
    const efforts = model?.efforts || [];
    const list = [{ id: '', label: '默认' }, ...efforts];
    if (current && !list.some((e) => e.id === current)) list.push({ id: current, label: `${effortLabel(current)}（当前）` });
    return list.map((e) => `<option value="${esc(e.id)}" ${e.id === (current || '') ? 'selected' : ''}>${esc(e.label && e.label !== e.id ? e.label : effortLabel(e.id))}</option>`).join('');
  }
  function permissionOptionsHtml(modes, current) {
    const list = [{ id: '', label: '默认' }, ...(modes || [])];
    if (current && !list.some((p) => p.id === current)) list.push({ id: current, label: `${current}（当前）` });
    return list.map((p) => `<option value="${esc(p.id)}" ${p.id === (current || '') ? 'selected' : ''} title="${esc(p.description || '')}">${esc(p.label || p.id)}${p.description ? ` · ${esc(p.description)}` : ''}</option>`).join('');
  }
  function settingsFieldsHtml(prefix, { withPermission = true, modelOnly = false } = {}) {
    return (
      `<div class="wb-settings-grid ${modelOnly ? 'one' : withPermission ? '' : 'two'}">` +
        `<div class="wb-field"><label>模型</label><select id="${prefix}-model" data-action="picker-model" data-prefix="${prefix}"><option value="">读取中…</option></select></div>` +
        (modelOnly ? '' : `<div class="wb-field"><label>思考强度</label><select id="${prefix}-effort"><option value="">默认</option></select></div>`) +
        (withPermission && !modelOnly ? `<div class="wb-field"><label>权限</label><select id="${prefix}-perm"><option value="">默认</option></select></div>` : '') +
      `</div>` +
      `<div class="subtle wb-settings-note" id="${prefix}-picker-note"></div>`
    );
  }
  function applyPickerOptions(prefix, opts, current = {}) {
    const modelSel = document.getElementById(`${prefix}-model`);
    if (!modelSel) return;
    pickerLoads.delete(modelSel);
    pickerData.set(prefix, opts || {});
    const off = opts?.supported === false;
    modelSel.innerHTML = modelOptionsHtml(opts?.models, current.model || '');
    modelSel.disabled = off;
    const effSel = document.getElementById(`${prefix}-effort`);
    if (effSel) { effSel.innerHTML = effortOptionsHtml(opts?.models, modelSel.value, current.effort || ''); effSel.disabled = off; }
    const permSel = document.getElementById(`${prefix}-perm`);
    if (permSel) { permSel.innerHTML = permissionOptionsHtml(opts?.permissionModes, current.permissionMode || ''); permSel.disabled = off || !(opts?.permissionModes || []).length; }
    const note = document.getElementById(`${prefix}-picker-note`);
    if (note) note.textContent = opts?.error ? `读取可选项失败：${opts.error}` : (opts?.note || '');
  }
  async function fillPicker(prefix, backend, current = {}, driverMode = '') {
    const modelSel = document.getElementById(`${prefix}-model`);
    if (!modelSel) return;
    applyPickerOptions(prefix, { supported: false });
    modelSel.innerHTML = '<option value="">读取中…</option>';
    const pending = {};
    pickerLoads.set(modelSel, pending);
    const opts = await backendOptions(backend, { driverMode });
    if (pickerLoads.get(modelSel) === pending && document.getElementById(`${prefix}-model`) === modelSel) {
      applyPickerOptions(prefix, opts, current);
    }
  }
  function refreshEffortPicker(prefix) {
    const opts = pickerData.get(prefix) || {};
    const modelSel = document.getElementById(`${prefix}-model`);
    const effSel = document.getElementById(`${prefix}-effort`);
    if (modelSel && effSel) effSel.innerHTML = effortOptionsHtml(opts.models, modelSel.value, effSel.value);
  }
  function readPicker(prefix) {
    const val = (id) => document.getElementById(`${prefix}-${id}`)?.value || '';
    return { model: val('model'), effort: val('effort'), permissionMode: val('perm') };
  }
  /** Only the choices actually made, ready to spread into a new-conversation command. */
  function pickerArgs(prefix) {
    const p = readPicker(prefix);
    return {
      ...(p.model ? { model: p.model } : {}),
      ...(p.effort ? { effort: p.effort } : {}),
      ...(p.permissionMode ? { permissionMode: p.permissionMode, mode: p.permissionMode } : {}),
    };
  }
  function effortLabel(id) {
    return ({ none: '关闭', off: '关闭', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大', ultra: '超高', persistent: '持续' })[id] || id || '';
  }

  // Draft previews are ready before the local connector finishes saving the file.
  function currentAttachments(key = draftKey()) {
    return state.attachments.get(key) || [];
  }
  function sendBusy(key = draftKey()) {
    return state.sending.has(key);
  }
  function attachChipsHtml(owner = null, paneKey = null) {
    const list = owner ? owner.files || [] : currentAttachments(paneKey || draftKey());
    const target = paneKey ? 'data-pane-chips' : `id="${owner ? 'wb-nt-chips' : 'wb-attach-chips'}"`;
    if (!list.length) return `<div class="wb-attach-chips" ${target} hidden></div>`;
    return `<div class="wb-attach-chips" ${target}>` + list.map((a, i) => {
      if (a.kind === 'image' && a.previewUrl) {
        return `<div class="wb-attach-thumb" title="${esc(a.name)}">` +
          (owner ? '<span class="wb-attach-thumb-btn">' : `<button type="button" class="wb-attach-thumb-btn" data-action="open-attach-lightbox" data-idx="${i}">`) +
            `<img src="${esc(a.previewUrl)}" alt="${esc(a.name)}">` +
          (owner ? '</span>' : '</button>') +
          `<button type="button" class="wb-attach-thumb-rm" data-action="remove-attachment" data-idx="${i}" title="移除">×</button>` +
        `</div>`;
      }
      return `<span class="wb-attach-chip" title="${esc(a.path)}">${icon(a.kind === 'image' ? 'image' : 'file')}<span>${esc(a.name)}</span><button type="button" class="wb-icon-btn" data-action="remove-attachment" data-idx="${i}" title="移除">×</button></span>`;
    }).join('') + `</div>`;
  }
  function paneComposer(key) {
    return key && document.querySelector(`.wb-pane-composer[data-draft-key="${CSS.escape(key)}"]`);
  }
  function setInnerIfChanged(el, html) {
    if (!el || el.renderedInnerHtml === html) return false;
    el.innerHTML = html;
    el.renderedInnerHtml = html;
    return true;
  }

  function replaceOuterIfChanged(el, html) {
    if (!el) return null;
    if (el.renderedOuterHtml === html) return el;
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const next = tpl.content.firstElementChild;
    if (!next) {
      el.outerHTML = html;
      return null;
    }
    next.renderedOuterHtml = html;
    el.replaceWith(next);
    return next;
  }

  function stableHoverTime(at) {
    const ms = Number(at);
    if (!Number.isFinite(ms) || ms <= 0) return '';
    try { return new Date(ms).toLocaleString('zh-CN', { hour12: false }); }
    catch { return ''; }
  }

  function syncRailNodeList(container, incomingNodes) {
    const existing = new Map();
    let fallbackIdx = 0;
    const keyOf = (el) => {
      if (el.dataset?.railKey) return 'r:' + el.dataset.railKey;
      if (el.dataset?.backend && el.classList?.contains('wb-agent-bucket')) return 'b:' + el.dataset.backend;
      if (el.dataset?.project && el.classList?.contains('wb-project-bucket')) return 'p:' + el.dataset.project;
      if (el.dataset?.bucket) return 'm:' + el.dataset.bucket;
      if (el.dataset?.action) return 'a:' + el.dataset.action + ':' + (el.dataset.id || '');
      return 'o:' + (fallbackIdx++);
    };
    for (const child of Array.from(container.children)) {
      existing.set(child.dataset.syncKey || keyOf(child), child);
    }
    fallbackIdx = 0;
    const wanted = new Set();
    let cursor = container.firstElementChild;
    for (const fresh of incomingNodes) {
      const key = keyOf(fresh);
      wanted.add(key);
      let node = existing.get(key);
      if (node && node.tagName === fresh.tagName) {
        if (node.classList.contains('wb-agent-bucket')) {
          const curSum = node.querySelector(':scope > summary');
          const newSum = fresh.querySelector(':scope > summary');
          if (curSum && newSum && curSum.innerHTML !== newSum.innerHTML) curSum.innerHTML = newSum.innerHTML;
          if (node.open !== fresh.open) node.open = fresh.open;
          const curKids = Array.from(node.children).slice(1);
          const newKids = Array.from(fresh.children).slice(1);
          const subHolder = { children: curKids };
          // Reconcile bucket children in-place below summary
          const subMap = new Map(curKids.map((c, idx) => [c.dataset.syncKey || (c.dataset?.railKey ? 'r:' + c.dataset.railKey : 's:' + idx), c]));
          let subCursor = curSum ? curSum.nextElementSibling : node.firstElementChild;
          const subWanted = new Set();
          newKids.forEach((nk, idx) => {
            const sk = nk.dataset?.railKey ? 'r:' + nk.dataset.railKey : 's:' + idx;
            subWanted.add(sk);
            const html = nk.outerHTML;
            const norm = html.replace(/(<span class="wb-row-time">)[^<]*(<\/span>)/, '$1$2');
            let sn = subMap.get(sk);
            if (sn && sn.tagName === nk.tagName && sn.railRowHtml === html) {
              // unchanged
            } else if (sn && sn.tagName === nk.tagName && sn.railRowNormHtml === norm) {
              const tOld = sn.querySelector('.wb-row-time');
              const tNew = nk.querySelector('.wb-row-time');
              if (tOld && tNew && tOld.textContent !== tNew.textContent) tOld.textContent = tNew.textContent;
              sn.railRowHtml = html;
            } else {
              nk.dataset.syncKey = sk;
              nk.railRowHtml = html;
              nk.railRowNormHtml = norm;
              if (sn?.classList?.contains('is-ctx-open')) nk.classList.add('is-ctx-open');
              if (sn === subCursor) subCursor = nk;
              sn?.replaceWith(nk);
              sn = nk;
            }
            if (sn !== subCursor) node.insertBefore(sn, subCursor);
            subCursor = sn.nextElementSibling;
          });
          for (const old of subHolder.children) {
            if (!subWanted.has(old.dataset.syncKey)) old.remove();
          }
          node.dataset.syncKey = key;
        } else {
          const html = fresh.outerHTML;
          const norm = html.replace(/(<span class="wb-row-time">)[^<]*(<\/span>)/, '$1$2');
          if (node.railRowHtml === html) {
            // Identical row: preserve existing DOM, images and CSS animations.
          } else if (node.railRowNormHtml === norm) {
            const tOld = node.querySelector('.wb-row-time');
            const tNew = fresh.querySelector('.wb-row-time');
            if (tOld && tNew && tOld.textContent !== tNew.textContent) tOld.textContent = tNew.textContent;
            node.railRowHtml = html;
          } else if (node.classList.contains('is-desktop-card') && fresh.classList.contains('is-desktop-card')) {
            const wasOpen = node.classList.contains('is-topo-open') || node.dataset.topoPendingOpen === '1';
            const wantOpen = fresh.classList.contains('is-topo-open');
            for (const sel of ['.wb-group-card-head', '.wb-group-card-members', '.wb-group-card-meta']) {
              const curPart = node.querySelector(sel);
              const nextPart = fresh.querySelector(sel);
              if (curPart && nextPart && curPart.outerHTML !== nextPart.outerHTML) curPart.replaceWith(nextPart);
            }
            node.dataset.pinned = fresh.dataset.pinned;
            node.dataset.archived = fresh.dataset.archived;
            node.dataset.railSection = fresh.dataset.railSection;
            node.classList.toggle('is-pinned', fresh.classList.contains('is-pinned'));
            const shell = node.querySelector('.wb-rail-topo-shell');
            const inner = shell?.querySelector('.wb-rail-topo-shell-inner');
            if (!wasOpen && wantOpen && shell && inner) {
              if (node._topoCloseTimer) { clearTimeout(node._topoCloseTimer); node._topoCloseTimer = 0; }
              node.classList.remove('is-topo-closing');
              const freshWrap = fresh.querySelector('.wb-rail-topo-wrap');
              if (freshWrap) inner.replaceChildren(freshWrap);
              shell.setAttribute('aria-hidden', 'false');
              node.classList.add('is-selected');
              node.dataset.topoPendingOpen = '1';
            } else if (wasOpen && !wantOpen && shell && inner) {
              if (node._topoExpandTimer) { clearTimeout(node._topoExpandTimer); node._topoExpandTimer = 0; }
              delete node.dataset.topoPendingOpen;
              const slot = inner.querySelector('.wb-rail-topo-slot');
              if (slot) {
                slot.removeAttribute('id');
                if (topo.el && slot.contains(topo.el)) {
                  const ghost = topo.el.cloneNode(true);
                  ghost.removeAttribute('id');
                  ghost.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
                  ghost.classList.add('is-collapsing-ghost');
                  slot.replaceChildren(ghost);
                }
              }
              const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
              node.classList.remove('is-selected', 'is-topo-open', 'is-topo-expanding');
              shell.setAttribute('aria-hidden', 'true');
              if (reduced) {
                node.classList.remove('is-topo-closing');
                inner.replaceChildren();
              } else {
                node.classList.add('is-topo-closing');
                if (node._topoCloseTimer) clearTimeout(node._topoCloseTimer);
                node._topoCloseTimer = setTimeout(() => {
                  node._topoCloseTimer = 0;
                  if (!node.classList.contains('is-topo-open') && node.dataset.topoPendingOpen !== '1') {
                    node.classList.remove('is-topo-closing');
                    inner.replaceChildren();
                  }
                }, 400);
              }
            }
            node.railRowHtml = html;
            node.railRowNormHtml = norm;
          } else {
            const liveTopo = topo.el && node.contains(topo.el) ? topo.el : null;
            fresh.dataset.syncKey = key;
            fresh.railRowHtml = html;
            fresh.railRowNormHtml = norm;
            if (node.classList.contains('is-ctx-open')) fresh.classList.add('is-ctx-open');
            if (node === cursor) cursor = fresh;
            node.replaceWith(fresh);
            if (liveTopo) {
              const host = fresh.querySelector('.wb-rail-topo-slot');
              if (host) host.appendChild(liveTopo);
            }
            node = fresh;
          }
        }
      } else {
        const html = fresh.outerHTML;
        fresh.dataset.syncKey = key;
        fresh.railRowHtml = html;
        fresh.railRowNormHtml = html.replace(/(<span class="wb-row-time">)[^<]*(<\/span>)/, '$1$2');
        node = fresh;
      }
      if (node !== cursor) container.insertBefore(node, cursor);
      cursor = node.nextElementSibling;
    }
    for (const [key, old] of existing) {
      if (!wanted.has(key) && old.parentNode === container) old.remove();
    }
  }

  function syncRailScroll(scrollEl, html) {
    if (scrollEl.railMarkup === html) return false;
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    syncRailNodeList(scrollEl, Array.from(tpl.content.children));
    scrollEl.railMarkup = html;
    return true;
  }

  function rerenderAttachChips(owner = null, key = draftKey()) {
    const pane = !owner && paneComposer(key);
    const el = owner ? owner.form?.querySelector('#wb-nt-chips') : pane ? pane.querySelector('[data-pane-chips]') :
      key === draftKey() ? document.getElementById('wb-attach-chips') : null;
    if (el) replaceOuterIfChanged(el, attachChipsHtml(owner, pane ? key : null));
    if (pane) syncPaneSendButton(pane);
    if (!owner) syncNextStepDraft();
  }
  function uploadFiles(files, owner = null, key = draftKey()) {
    const current = ownerGuard();
    if (owner?.submitting || !current()) return;
    const refresh = item => {
      rerenderAttachChips(owner, key);
      if (!owner && key !== draftKey() && currentAttachments().includes(item)) rerenderAttachChips();
    };
    for (const file of Array.from(files || [])) {
      if (file.size > 20 * 1024 * 1024) { toast(`「${file.name}」超过 20 MB`); continue; }
      const item = { name: file.name || `截图-${Date.now()}.png`, size: file.size, kind: file.type.startsWith('image/') ? 'image' : 'file' };
      if (owner) (owner.files ||= []).push(item);
      else state.attachments.set(key, [...(state.attachments.get(key) || []), item]);
      item.ready = (async () => {
        try {
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
          });
          if (!current()) return;
          if (item.kind === 'image') item.previewUrl = dataUrl;
          refresh(item);
          // A pending upload can move with its draft to another recipient before send.
          const visibleKey = draftKey();
          if (!owner && [key, visibleKey].some(k => state.sending.has(k) && state.outbox.get(k)?.some(msg => msg.files.includes(item)))) renderStageBody();
          const saved = await wbApi('POST', '/workbench/attachments', { name: item.name, dataUrl });
          if (!current()) return;
          Object.assign(item, saved);
          if (saved.kind === 'image') item.previewUrl = dataUrl;
        } catch (err) {
          if (!current()) return;
          item.error = `「${item.name}」未能保存，请重新添加：${err?.message || err}`;
          toast(item.error);
        } finally {
          if (current()) refresh(item);
        }
      })();
    }
    refresh();
  }

  // ---- Local Images: Thumbnails & Click-to-Zoom Lightbox ----
  function formatBytes(n) {
    const v = Number(n) || 0;
    if (!v) return '';
    if (v >= 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
    if (v >= 1024) return `${Math.round(v / 1024)} KB`;
    return `${v} B`;
  }

  function normalizeImageUrl(img) {
    if (!img) return null;
    if (typeof img === 'string') {
      if (/^(?:data:image\/|https?:\/\/)/i.test(img)) return img;
      return null;
    }
    const raw = img.data || img.dataUrl || img.url || '';
    if (typeof raw === 'string' && /^(?:data:image\/|https?:\/\/)/i.test(raw)) return raw;
    if (typeof raw === 'string' && raw.length > 32 && /^[A-Za-z0-9+/=\r\n]+$/.test(raw.slice(0, 64))) {
      return `data:${img.mimeType || 'image/png'};base64,${raw.replace(/\s+/g, '')}`;
    }
    return null;
  }

  function itemImageList(item, threadId) {
    const out = [];
    const seen = new Set();
    let idx = 0;
    for (const img of Array.isArray(item?.images) ? item.images : []) {
      const url = normalizeImageUrl(img);
      if (url) {
        const key = `inline:${threadId}:${item.id || ''}:${idx++}`;
        out.push({ key, threadId, ref: null, dataUrl: url, mimeType: img?.mimeType || 'image/png', bytes: Number(img?.bytes) || 0 });
      } else if (img?.ref && !seen.has(img.ref)) {
        seen.add(img.ref);
        out.push({ key: `${threadId}|${img.ref}`, threadId, ref: img.ref, dataUrl: null, mimeType: img.mimeType || 'image/png', bytes: Number(img.bytes) || 0 });
      }
    }
    for (const r of Array.isArray(item?.imageRefs) ? item.imageRefs : []) {
      const ref = typeof r === 'string' ? r : r?.ref;
      if (!ref || seen.has(ref)) continue;
      seen.add(ref);
      out.push({ key: `${threadId}|${ref}`, threadId, ref, dataUrl: null, mimeType: r?.mimeType || 'image/png', bytes: Number(r?.bytes) || 0 });
    }
    return out;
  }

  const IMAGE_CACHE_MAX_ENTRIES = 64;
  const IMAGE_CACHE_MAX_BYTES = 64 * 1024 * 1024;

  function isValidImageUrl(val) {
    if (typeof val !== 'string' || !val) return false;
    if (/^data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=\s]+$/i.test(val)) return true;
    if (/^https:\/\//i.test(val) && !/\s/.test(val)) {
      try { return new URL(val).protocol === 'https:'; } catch { return false; }
    }
    return false;
  }

  function imageEntryBytes(entry) {
    if (!entry) return 0;
    const reported = Number(entry.bytes) || 0;
    const dataLen = typeof entry.dataUrl === 'string' ? entry.dataUrl.length : 0;
    return Math.max(reported, dataLen);
  }

  function getImageCache(key) {
    const entry = state.imageCache.get(key);
    if (!entry) return undefined;
    state.imageCache.delete(key);
    state.imageCache.set(key, entry);
    return entry;
  }

  function setImageCache(key, entry) {
    state.imageCache.delete(key);
    state.imageCache.set(key, entry);
    let totalBytes = 0;
    for (const val of state.imageCache.values()) totalBytes += imageEntryBytes(val);
    while (state.imageCache.size > IMAGE_CACHE_MAX_ENTRIES || (totalBytes > IMAGE_CACHE_MAX_BYTES && state.imageCache.size > 1)) {
      let evictKey = null;
      for (const [k, v] of state.imageCache.entries()) {
        if (k !== key && v?.status !== 'loading') { evictKey = k; break; }
      }
      if (evictKey == null) break;
      totalBytes -= imageEntryBytes(state.imageCache.get(evictKey));
      state.imageCache.delete(evictKey);
    }
  }

  function renderImageGallery(item, threadId, extraCls = '') {
    const imgs = itemImageList(item, threadId);
    if (!imgs.length) return '';
    const payload = safeUri(JSON.stringify(imgs.map((x) => ({ key: x.key, threadId: x.threadId, ref: x.ref, mimeType: x.mimeType, bytes: x.bytes }))));
    // Cache inline dataUrls immediately so lightbox lookup works uniformly by key.
    for (const img of imgs) {
      if (img.dataUrl && isValidImageUrl(img.dataUrl) && !state.imageCache.has(img.key)) {
        setImageCache(img.key, { status: 'ready', dataUrl: img.dataUrl, mimeType: img.mimeType, bytes: img.bytes });
      }
    }
    return `<div class="wb-img-grid ${extraCls}" data-img-group="${esc(payload)}">` + imgs.map((img, i) => {
      const cached = getImageCache(img.key);
      const src = (isValidImageUrl(img.dataUrl) ? img.dataUrl : '') || (isValidImageUrl(cached?.dataUrl) ? cached.dataUrl : '');
      const sizeText = formatBytes(img.bytes || cached?.bytes);
      if (src) {
        return `<button type="button" class="wb-img-thumb is-ready" data-action="open-lightbox" data-img-index="${i}" title="点击放大查看${sizeText ? `（${sizeText}）` : ''}">` +
          `<img class="wb-img-thumb-pic" src="${esc(src)}" alt="图片缩略图" loading="lazy">` +
          `<span class="wb-img-thumb-zoom">${icon('zoomIn')}</span>` +
        `</button>`;
      }
      if (cached?.status === 'error') {
        return `<div class="wb-img-thumb is-error" title="${esc(cached.error || '图片读取失败')}">${icon('image')}<span>图片暂不可用</span></div>`;
      }
      return `<button type="button" class="wb-img-thumb is-loading" data-action="open-lightbox" data-img-index="${i}" data-img-ref="${esc(img.ref || '')}" data-img-thread="${esc(threadId || '')}" data-img-key="${esc(img.key)}" title="点击放大查看">` +
        `<span class="wb-img-thumb-ph">${icon('image')}<span>${sizeText || '加载中…'}</span></span>` +
      `</button>`;
    }).join('') + `</div>`;
  }

  function ensureImageLoaded(threadId, ref, key) {
    const cacheKey = key || `${threadId}|${ref}`;
    const cur = getImageCache(cacheKey);
    if (cur?.status === 'ready') return cur;
    if (cur?.status === 'loading') return cur.promise;
    if (!ref) return null;
    const qs = new URLSearchParams({ threadId: threadId || '', ref });
    const promise = wbApi('GET', `/workbench/image?${qs}`).then(res => {
      if (!isValidImageUrl(res?.dataUrl)) {
        return { status: 'error', error: '图片地址或格式无效' };
      }
      return { status: 'ready', dataUrl: res.dataUrl, mimeType: res.mimeType || 'image/png', bytes: Number(res.bytes) || 0 };
    }, err => ({ status: 'error', error: String(err?.message || err) })).then(entry => {
      setImageCache(cacheKey, entry);
      patchImageSlots(cacheKey, entry);
      return entry;
    });
    setImageCache(cacheKey, { status: 'loading', promise });
    return promise;
  }

  function patchImageSlots(cacheKey, entry) {
    document.querySelectorAll(`[data-img-key="${CSS.escape(cacheKey)}"]`).forEach((el) => {
      if (entry.status === 'ready' && isValidImageUrl(entry.dataUrl)) {
        el.classList.remove('is-loading');
        el.classList.add('is-ready');
        el.removeAttribute('data-img-ref');
        el.innerHTML = `<img class="wb-img-thumb-pic" src="${esc(entry.dataUrl)}" alt="图片缩略图"><span class="wb-img-thumb-zoom">${icon('zoomIn')}</span>`;
      } else if (entry.status === 'error') {
        el.classList.remove('is-loading');
        el.classList.add('is-error');
        el.title = entry.error || '图片读取失败';
        el.innerHTML = `<span class="wb-img-thumb-ph">${icon('image')}<span>图片已不可用</span></span>`;
      }
    });
    if (state.modal?.type === 'lightbox') {
      const cur = state.modal.images?.[state.modal.index];
      if (cur && cur.key === cacheKey) renderModal();
    }
  }

  function hydrateVisibleImages(scope = document) {
    const nodes = scope.querySelectorAll('[data-img-ref]');
    if (!nodes.length) return;
    const queue = [];
    const queued = new Set();
    nodes.forEach((el) => {
      // A collapsed queue still displays the first thumbnail in its summary.
      if (el.closest('details:not([open])') && !el.closest('.wb-queue-panel > summary')) return;
      // The summary contains the whole gallery so it can open the viewer, but
      // only the first image is visible until the queue is expanded.
      if (el.closest('.wb-queue-collapsed-gallery') && !el.getClientRects().length) return;
      const ref = el.dataset.imgRef;
      const tid = el.dataset.imgThread || '';
      const key = el.dataset.imgKey || `${tid}|${ref}`;
      if (!ref || queued.has(key)) return;
      const cached = state.imageCache.get(key);
      if (cached?.status === 'ready' || cached?.status === 'error') {
        patchImageSlots(key, cached);
        return;
      }
      if (cached?.status === 'loading') return;
      queued.add(key);
      queue.push({ tid, ref, key });
    });
    const runNext = async () => {
      while (queue.length) {
        const job = queue.shift();
        await ensureImageLoaded(job.tid, job.ref, job.key);
      }
    };
    for (let i = 0; i < Math.min(4, queue.length); i++) runNext();
  }

  // ---- Per-thread inline Model / Effort / Permission settings ----
  const settingsReads = new Map();
  const settingsWrites = new Map();
  const settingsReadAt = new Map();
  async function loadThreadSettings(threadId, { force = false } = {}) {
    if (!threadId) return null;
    if (settingsWrites.has(threadId)) return state.threadSettings.get(threadId) || null;
    if (!force && state.threadSettings.has(threadId)) return state.threadSettings.get(threadId);
    const revision = (settingsReads.get(threadId) || 0) + 1;
    settingsReads.set(threadId, revision);
    try {
      const data = await wbApi('GET', `/workbench/threads/${encodeURIComponent(threadId)}/settings`);
      if (settingsReads.get(threadId) !== revision || settingsWrites.has(threadId)) return state.threadSettings.get(threadId) || null;
      state.threadSettings.set(threadId, data);
      settingsReadAt.set(threadId, Date.now());
      patchGroupMemberSettings(threadId);
      if (state.selectedKind === 'thread' && state.selectedId === threadId) {
        renderComposerInlineBar();
      }
      return data;
    } catch { return null; }
  }

  // ---- Codex model route (user 2026-12-18) ----
  // The connector asks the server which model really answers (one tiny
  // read-only request) and keeps the official per-turn reroute notices.
  const modelRoute = { last: null, running: false, error: '', notices: new Map() };
  function routeCommandResult(res) {
    if (res?.ok === false) throw new Error(res.error || '电脑端没能完成检测');
    return res?.result ?? res;
  }
  async function loadModelRoute(threadId) {
    try {
      const data = routeCommandResult(await wbApi('POST', '/workbench/command', { action: 'codex.route.read', threadId, args: { threadId, backend: 'codex' } }));
      if (data?.lastCheck) modelRoute.last = data.lastCheck;
      if (threadId) modelRoute.notices.set(threadId, Array.isArray(data?.notices) ? data.notices : []);
      if (data?.running) modelRoute.running = true;
      renderComposerInlineBar();
    } catch {}
  }
  async function runModelRouteCheck(t) {
    if (!t || modelRoute.running) return;
    const cur = state.threadSettings.get(t.id)?.current || {};
    const model = cur.model && cur.model !== 'default' ? cur.model : (cur.effectiveModel || '');
    modelRoute.running = true; modelRoute.error = '';
    renderComposerInlineBar();
    try {
      const result = routeCommandResult(await wbApi('POST', '/workbench/command', {
        action: 'codex.route.check', threadId: t.id, args: { threadId: t.id, backend: 'codex', model, effort: cur.effort || '' },
      }));
      modelRoute.last = result;
      if (result?.verdict === 'rerouted') toast(`被改道：请求 ${result.requested}，实际由 ${result.servedModel} 回答`);
    } catch (err) {
      modelRoute.error = err?.message || '检测失败';
    } finally {
      modelRoute.running = false;
      renderComposerInlineBar();
    }
  }
  function modelRouteResultText(r) {
    if (!r) return '';
    const when = Md.relativeTime(r.checkedAt);
    if (r.verdict === 'ok') return `正常 · 请求 ${r.requested} → 实际 ${r.servedModel} · ${when}`;
    if (r.verdict === 'rerouted') return `被改道 · 请求 ${r.requested} → 实际 ${r.servedModel} · ${when}`;
    return `无法确认 · ${r.note || '没有读到模型名称'} · ${when}`;
  }
  function modelRouteHtml(t) {
    const r = modelRoute.last;
    const notice = (modelRoute.notices.get(t.id) || []).at(-1);
    const line = modelRoute.running ? '正在检测，大约 20 秒…' : modelRoute.error || modelRouteResultText(r) ||
      '发一条只读的小请求，看服务器实际用哪个模型回答';
    const warn = !modelRoute.running && (modelRoute.error || r?.verdict === 'rerouted');
    return `<div class="wb-cpop-efforts wb-cpop-route">` +
      `<span class="wb-cpop-subhead">实际模型</span>` +
      `<div class="wb-cpop-route-row">` +
        `<button type="button" class="wb-cpop-pill" data-action="check-model-route"${modelRoute.running ? ' disabled' : ''}>${modelRoute.running ? '检测中…' : '路由检测'}</button>` +
        `<span class="wb-cpop-route-text${warn ? ' is-warn' : r?.verdict === 'ok' && !modelRoute.error ? ' is-ok' : ''}">${esc(line)}</span>` +
      `</div>` +
      (notice ? `<div class="wb-cpop-route-text is-warn">${esc(notice.text)} · ${esc(Md.relativeTime(notice.at))}</div>` : '') +
    `</div>`;
  }

  function memberDisplaySettings(member) {
    const data = state.threadSettings.get(member.threadId);
    const current = data && !data.error && data.supported !== false ? data.current : null;
    return {
      model: String((current?.model && current.model !== 'default' ? current.model : current?.effectiveModel || current?.model) || member.model || ''),
      effort: String(current && Object.prototype.hasOwnProperty.call(current, 'effort') ? current.effort || '' : member.effort || ''),
    };
  }

  function patchGroupMemberSettings(threadId) {
    const group = currentGroup();
    const member = group && (state.groupData?.members || group.members || []).find(m => m.threadId === threadId);
    if (!member) return;
    const current = memberDisplaySettings(member);
    for (const node of document.querySelectorAll('[data-wb-member-settings]')) {
      if (node.dataset.wbMemberSettings !== threadId) continue;
      if (node.dataset.wbMemberSettingsKind === 'composer') {
        node.innerHTML = groupComposerModelContents(member);
      } else if (node.dataset.wbMemberSettingsKind === 'model') node.textContent = current.model ? ' · ' + current.model : '';
      else {
        const text = [current.model, effortLabel(current.effort)].filter(Boolean).join(' · ');
        node.textContent = text;
        node.hidden = !text;
      }
    }
  }

  // The history index may describe the last turn rather than the model chosen
  // for the next one. Resolve visible member labels in the background, without
  // blocking the group or opening a Hermes/Pi session just to read a label.
  const groupSettingsQueue = [], groupSettingsPending = new Set(), groupSettingsRetryAt = new Map();
  let groupSettingsWorkers = 0;
  function queueGroupMemberSettings(groupId, members) {
    const now = Date.now();
    for (const member of members || []) {
      const id = member.threadId;
      if (!id || member.backend === 'hermes' || member.backend === 'pi' || groupSettingsPending.has(id) || settingsWrites.has(id) ||
          now - (settingsReadAt.get(id) || 0) < 60_000 || now < (groupSettingsRetryAt.get(id) || 0)) continue;
      groupSettingsPending.add(id);
      groupSettingsQueue.push({ id, groupId });
    }
    drainGroupMemberSettings();
  }
  function drainGroupMemberSettings() {
    while (groupSettingsWorkers < 2 && groupSettingsQueue.length) {
      const job = groupSettingsQueue.shift();
      if (state.selectedKind !== 'group' || state.selectedId !== job.groupId) {
        groupSettingsPending.delete(job.id);
        continue;
      }
      groupSettingsWorkers++;
      loadThreadSettings(job.id, { force: true }).then(data => {
        if (!data || data.error || data.supported === false) groupSettingsRetryAt.set(job.id, Date.now() + 30_000);
        else groupSettingsRetryAt.delete(job.id);
      }).finally(() => {
        groupSettingsPending.delete(job.id);
        groupSettingsWorkers--;
        drainGroupMemberSettings();
      });
    }
  }

  async function applyInlineSetting(threadId, patch) {
    if (!threadId) return;
    settingsReads.set(threadId, (settingsReads.get(threadId) || 0) + 1);
    const cfg = state.threadSettings.get(threadId);
    if (cfg) cfg.current = { ...(cfg.current || {}), ...patch };
    renderComposerInlineBar();
    const previous = settingsWrites.get(threadId) || Promise.resolve();
    const executionMode = memberDriverMode(threadId);
    if (executionMode) patch = { ...patch, executionMode };
    const write = previous.catch(() => {}).then(() =>
      wbApi('POST', `/workbench/threads/${encodeURIComponent(threadId)}/settings`, patch));
    settingsWrites.set(threadId, write);
    try {
      const res = await write;
      if (patch.model !== undefined) {
        const t = state.threads.find((x) => x.id === threadId);
        if (t) t.model = patch.model;
      }
      renderComposerInlineBar();
      renderStageHeaderOnly();
      toast(res?.reason || '已更新对话设置');
    } catch (err) {
      toast(`切换失败：${err}`);
    } finally {
      if (settingsWrites.get(threadId) === write) {
        settingsWrites.delete(threadId);
        await loadThreadSettings(threadId, { force: true });
        renderComposerInlineBar();
      }
    }
  }

  // ---- Data Loading & Event Sync ----
  // A GET may have taken its snapshot just before a live event arrived. Keep
  // events only for the requests they can race; the next fresh read owns its
  // fields again (including a later genuine completion or a cleared stream).
  const pendingHeadReads = new Set();
  let nextHeadRead = 0, appliedIndexRead = 0;
  const headOwner = () => isMobileWorkbench() ? root.KhMobileWorkbench.historyScope?.() : root.khWorkbenchOwner?.();
  function forgetHeadReads() {
    pendingHeadReads.clear();
    appliedIndexRead = 0;
  }
  function noteHeadEvent(id, field, value) {
    const owner = headOwner();
    for (const read of pendingHeadReads) {
      if (read.owner !== owner || !read[field] || (read.ids && !read.ids.has(id))) continue;
      read[field].set(id, value);
    }
  }
  async function readLiveHead(route, kind, ids) {
    const read = { seq:++nextHeadRead, owner:headOwner(), ids,
      statuses:kind !== 'thread' ? new Map() : null, streams:kind !== 'index' ? new Map() : null };
    const current = () => pendingHeadReads.has(read) && (!read.owner || read.owner === headOwner());
    pendingHeadReads.add(read);
    try {
      const data = await wbApi('GET', route);
      if (!data || !current()) return null;
      if (kind === 'index' && Array.isArray(data.threads)) {
        if (read.seq < appliedIndexRead) return { ...data, threads: null };
        appliedIndexRead = read.seq;
        for (const row of data.threads) {
          const status = read.statuses.get(row.id);
          if (status) { row.status = status.status; row.updatedAt = Math.max(Number(row.updatedAt) || 0, status.updatedAt); }
        }
      } else if (kind === 'thread') {
        const [id] = ids;
        if (read.streams.has(id)) data.stream = read.streams.get(id);
      } else if (kind === 'group') {
        for (const member of data.members || []) {
          const status = read.statuses.get(member.threadId);
          if (status) member.status = status.status;
          if (read.streams.has(member.threadId)) member.stream = read.streams.get(member.threadId);
        }
      }
      return data;
    } catch (error) {
      if (!current()) return null;
      throw error;
    } finally { pendingHeadReads.delete(read); }
  }

  function selectedIndexRevision() {
    const members = currentGroup()?.members;
    if (members) {
      const index = new Map(state.threads.map(t => [t.id,t]));
      return JSON.stringify(members.map(m => [m.threadId,index.get(m.threadId)?.status,index.get(m.threadId)?.updatedAt]));
    }
    const thread = currentThread();
    return thread ? JSON.stringify([thread.id,thread.status,thread.updatedAt]) : '';
  }

  function isDesktopWorkbenchVisible() {
    if (isMobileWorkbench()) return false;
    if (typeof document !== 'undefined' && document.hidden) return false;
    const view = document.getElementById('workbench-view');
    if (view && view.classList.contains('hidden')) return false;
    return true;
  }

  function isDesktopThreadCurrentlyViewed(id) {
    if (!id || isMobileWorkbench() || !isDesktopWorkbenchVisible()) return false;
    if (state.selectedKind === 'thread') return state.selectedId === id;
    if (state.selectedKind === 'group') {
      const grp = currentGroup();
      const members = state.groupData?.members || grp?.members || [];
      if (!members.some(m => m.threadId === id)) return false;
      if (state.groupEnteredMemberId !== id) return false;
      if (desktopTabView()) return pageMember(grp)?.threadId === id;
      if (desktopPaneView()) return groupFocusMember(grp, members)?.threadId === id;
      return true;
    }
    return false;
  }

  function hasVisibleDoneDotFor(id) {
    if (!id || typeof document === 'undefined') return false;
    const escId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/"/g, '\\"');
    if (document.querySelector(`#wb-rail-scroll [data-action="select-thread"][data-id="${escId}"] .wb-pulse-dot.done`)) return true;
    if (document.querySelector(`#wb-rail-scroll .wb-group-member-chip[data-thread-id="${escId}"] .wb-pulse-dot.done`)) return true;
    if (state.selectedKind === 'thread' && state.selectedId === id && document.querySelector('#wb-stage-head .wb-pulse-dot.done')) return true;
    if (document.querySelector(`.wb-member-window[data-source-thread="${escId}"] [data-pane-status].done`)) return true;
    if (document.querySelector(`.wb-group-tabs [data-action="group-tab"][data-id="${escId}"] .wb-pulse-dot.done`)) return true;
    if (document.querySelector(`.wb-member-chip[data-thread-id="${escId}"] .wb-pulse-dot.done`)) return true;
    return false;
  }

  function markDesktopDoneSeen(threadIds, at = Date.now()) {
    if (isMobileWorkbench()) return false;
    const ids = Array.isArray(threadIds) ? threadIds : [threadIds];
    let cleared = false;
    let persisted = false;
    for (const id of ids) {
      if (!id) continue;
      const t = state.threads.find(x => x.id === id);
      const m = state.groupData?.members?.find(x => x.threadId === id);
      const prevSeen = state.readThreads.get(id) || 0;
      const recentAt = state.recentDone.get(id) || 0;
      const statusAt = Math.max(
        Number(t?.completedAt) || 0,
        Number(t?.updatedAt) || 0,
        Number(m?.completedAt) || 0,
        Number(m?.updatedAt) || 0,
      );
      const hadDone = recentAt > prevSeen ||
        (!state.doneAcknowledged.has(id) && isDoneStatus(t?.status) && statusAt > prevSeen && Date.now() - statusAt <= RECENT_DONE_WINDOW_MS) ||
        (!state.doneAcknowledged.has(id) && isDoneStatus(m?.status) && statusAt > prevSeen && Date.now() - statusAt <= RECENT_DONE_WINDOW_MS) ||
        hasVisibleDoneDotFor(id);
      const nextSeen = Math.max(prevSeen, Number(at) || Date.now(), recentAt, statusAt);
      if (nextSeen > prevSeen) {
        state.readThreads.set(id, nextSeen);
        persisted = true;
      }
      if (!state.doneAcknowledged.has(id)) {
        state.doneAcknowledged.add(id);
        persisted = true;
      }
      unseenReplies.delete(id);
      if (state.recentDone.delete(id) || hadDone) cleared = true;
    }
    if (persisted || cleared) persistDesktopReadState();
    return cleared;
  }

  function markVisibleGroupMembersSeen(group) {
    if (isMobileWorkbench() || !group) return false;
    const members = state.groupData?.members || group.members || [];
    if (!members.length) return false;
    if (desktopTabView()) {
      const active = pageMember(group);
      return active && !isBusyStatus(active.status) && !isWaitingStatus(active.status) && !isErrorStatus(active.status)
        ? markDesktopDoneSeen(active.threadId)
        : false;
    }
    const ids = members
      .filter(m => !isBusyStatus(m.status) && !isWaitingStatus(m.status) && !isErrorStatus(m.status))
      .map(m => m.threadId);
    return markDesktopDoneSeen(ids);
  }

  function rememberDesktopCompletion(id, previousStatus, status, at = Date.now(), { explicitCompletedAt = 0, quiet = false } = {}) {
    if (!id || !status || isMobileWorkbench()) return;
    if (isThreadMuted(id)) {
      state.recentDone.delete(id);
      state.doneAcknowledged.add(id);
      return;
    }
    if (isBusyStatus(status) || isWaitingStatus(status)) {
      state.recentDone.delete(id);
      state.doneAcknowledged.delete(id);
      return;
    }
    if (isErrorStatus(status) || /cancelled|canceled|interrupted|stopped|aborted/i.test(status)) {
      state.recentDone.delete(id);
      state.doneAcknowledged.add(id);
      return;
    }
    const seenAt = state.readThreads.get(id) || 0;
    const wasActive = isBusyStatus(previousStatus) || isWaitingStatus(previousStatus);
    const explicitAt = Number(explicitCompletedAt) || 0;
    if (wasActive && (isIdleStatus(status) || isDoneStatus(status))) {
      if (quiet) return;
      state.doneAcknowledged.delete(id);
      const doneAt = Math.max(explicitAt || Number(at) || Date.now(), seenAt + 1);
      state.lastDoneAt.set(id, doneAt);
      if (isDesktopThreadCurrentlyViewed(id)) markDesktopDoneSeen(id, doneAt);
      else state.recentDone.set(id, doneAt);
      return;
    }
    // Replaying a completion or settling to idle after returning from Settings
    // is not an interaction with the pane that was focused before we left.
    const unreadAt = state.recentDone.get(id) || 0;
    if (unreadAt > seenAt && (isDoneStatus(status) || isIdleStatus(status))) {
      if (!quiet && explicitAt > unreadAt) {
        state.lastDoneAt.set(id, explicitAt);
        state.recentDone.set(id, explicitAt);
      }
      return;
    }
    if (isDoneStatus(status)) {
      if (quiet) return;
      // If the user already acknowledged this completion, only a strictly newer explicit
      // completedAt (from a real subsequent turn) may re-light the dot; routine updatedAt
      // jitter or duplicate status replays must never resurrect a cleared green dot.
      if (state.doneAcknowledged.has(id) && !(explicitAt > seenAt)) return;
      const doneAt = explicitAt || Number(at) || 0;
      if (doneAt) state.lastDoneAt.set(id, doneAt);
      if (isDesktopThreadCurrentlyViewed(id)) {
        markDesktopDoneSeen(id, doneAt || Date.now());
      } else if (doneAt > seenAt && Date.now() - doneAt <= RECENT_DONE_WINDOW_MS && (!previousStatus || isIdleStatus(previousStatus) || explicitAt > seenAt)) {
        state.doneAcknowledged.delete(id);
        state.recentDone.set(id, doneAt);
      }
      return;
    }
    // completed -> idle is a normal status settlement, NOT a brand-new turn completion:
    // keep any already-unread recentDone intact, but never resurrect an acknowledged thread.
    if (isIdleStatus(status) && isDoneStatus(previousStatus)) {
      if (isDesktopThreadCurrentlyViewed(id)) markDesktopDoneSeen(id, Date.now());
      else if (state.doneAcknowledged.has(id)) state.recentDone.delete(id);
    }
  }

  function applyThreadIndex(rows, ownerChanged = false) {
    const previous = isMobileWorkbench() || ownerChanged ? null : new Map(state.threads.map(t => [t.id, t.status]));
    for (const thread of rows) {
      state.createdThreads.delete(thread.id);
      if (previous) {
        const oldStatus = previous.get(thread.id);
        rememberDesktopCompletion(
          thread.id,
          oldStatus,
          thread.status,
          isBusyStatus(oldStatus) || isWaitingStatus(oldStatus) ? Date.now() : Number(thread.completedAt || thread.updatedAt) || 0,
          { explicitCompletedAt: Number(thread.completedAt) || 0 },
        );
      }
      if (state.stopping.get(thread.id)?.acknowledged && thread.status && !isBusyStatus(thread.status)) state.stopping.delete(thread.id);
    }
    state.threads = [...state.createdThreads.values(), ...rows];
  }

  const recentTimelines = new Map();
  function rememberTimeline(groupId, data) {
    if (isMobileWorkbench()) return;
    recentTimelines.delete(groupId);
    const owner = historyScope();
    if (!owner) return;
    if ((data.entries || []).some(e => e.images?.length) ||
        (data.entries || []).reduce((n,e) => n + (e.text?.length || 0), 0) > 750000) return;
    recentTimelines.set(groupId, { owner, data });
    if (recentTimelines.size > 5) recentTimelines.delete(recentTimelines.keys().next().value);
  }
  const timelineRoute = (id, limit = 40) => `/workbench/groups/${encodeURIComponent(id)}/timeline?limit=${limit}&detail=1`;
  function previewGroupList(tries = 0) {
    const mobile = root.KhMobileWorkbench;
    if (state.loaded) return;
    // Just started: the app has not read its account yet, so it cannot say whose list this is.
    if (mobile && !historyScope() && tries < 60) {
      setTimeout(() => { if (state.active) previewGroupList(tries + 1); }, 100);
      return;
    }
    const previewOwner = headOwner();
    if (mobile) viewOwner = previewOwner;
    restoreMobileRailPrefs();
    const cache = mobile?.peekRead('/workbench/bootstrap');
    if (cache) {
      connectorScope = cache.storageScope || '';
      state.groups = cache.groups || [];
      applyThreadIndex(cache.threads || []);
      mobile.showIndex();
      renderAll();
    } else {
      // The small group index can paint while the full conversation index is in transit.
      wbApi('GET', '/workbench/groups').then(data => {
        if (state.loaded || !Array.isArray(data?.groups) || state.selectedId || previewOwner !== headOwner()) return;
        if (!mobile) {
          // Open a group early only after we can restore its owner's drafts.
          const scope = root.khWorkbenchOwner?.() || data.storageScope;
          if (!scope) return;
          viewOwner = previewOwner;
          desktopDraftScope = scope;
          restoreDesktopRailPrefs();
        }
        connectorScope = data.storageScope || '';
        state.groups = data.groups;
        if (data.groups.length) mobile?.showIndex();
        renderAll();
        mobile?.prefetchTimeline(state.groups);
      }).catch(() => {});
    }
  }

  function applyGroupIndex(groups) {
    if (!Array.isArray(groups)) return;
    state.groups = groups.filter(group => !group.archived);
    if (state.selectedKind !== 'group' || currentGroup()) return;
    saveCurrentDraft();
    recentTimelines.delete(state.selectedId);
    latestGroupRefresh++;
    state.selectedKind = null;
    state.selectedId = null;
    state.groupData = null;
    state.groupDrawer = null;
    state.groupTargets.clear();
    root.KhMobileWorkbench?.showList();
  }

  function resetWorkbenchOwner() {
    // Rotate the action map even on A → B → A. A late response from the
    // first visit must never release the new visit's lock on the same key.
    state.queueActions = new Map();
    forgetHeadReads();
    latestGroupRefresh++;
    threadViewGeneration++;
    historyStore = null;
    for (const cache of [state.recentDone, state.lastDoneAt, state.readThreads, state.doneAcknowledged,
      state.mutedThreads, state.composerDrafts, savedViews, recentTimelines, recentThreadSnapshots,
      renderedReplies, state.imageCache, state.retriedFailures, state.outbox, state.sending, state.attachments,
      state.groupNotes, state.createdThreads, state.nextStepReplies, state.questionForms, state.stopping,
      state.sendSteer, state.groupTargets, state.seenItemIds, state.threadSettings, routeDrafts, optionCache,
      pickerData, expandedQueues, unseenReplies]) cache.clear();
    root.KhDesktopTranscript?.clear();
    desktopReadStateScope = desktopRailPrefsScope = '';
    mobileRailPrefsRestored = false;
    pendingNewTask = null;
    state.modal = null;
    renderModal();
    state.selectedKind = state.selectedId = state.composerPopover = null;
    state.groupData = state.groupHistory = state.groupDrawer = state.mobilePageId = state.groupEnteredMemberId = null;
    state.groupIncludeBrief = state.groupIncludeContext = false;
    state.threadData = { items: [], hasMore: false, stream: null, approvals: [], question: null, followups: [] };
    state.threads = [];
    state.groups = [];
    state.prefs = {};
    document.getElementById('wb-stage')?.replaceChildren();
    root.KhMobileWorkbench?.showList();
  }

  async function loadBootstrap({ preserveSelection = true, indexOnly = false, syncSelected = false } = {}) {
    try {
      const data = await readLiveHead('/workbench/bootstrap', 'index');
      if (!data) return;
      const owner = headOwner();
      const scope = isMobileWorkbench() ? '' : owner || data.storageScope || '';
      // Desktop can learn its own account after the connector's scoped preview.
      // Use the effective scope so that the same account keeps its open chat.
      const shellChanged = isMobileWorkbench()
        ? viewOwner !== undefined && viewOwner !== owner
        : Boolean(desktopDraftScope && scope !== desktopDraftScope);
      const ownerChanged = shellChanged || Boolean(connectorScope && data.storageScope && connectorScope !== data.storageScope);
      if (ownerChanged) resetWorkbenchOwner();
      connectorScope = data.storageScope || (shellChanged ? '' : connectorScope);
      viewOwner = owner;
      desktopDraftScope = scope;
      if (isMobileWorkbench()) restoreMobileRailPrefs();
      else restoreDesktopRailPrefs();
      state.loaded = true;
      state.groupListActions = data.groupListActions === true;
      state.loadingError = null;
      state.computerName = data.computerName || '';
      if (state.modal?.type === 'group-plan' && state.modal.status !== 'connecting' && state.modal.storageKey !== 'group-plan:' + (data.workspace || '')) {
        state.modal = null; renderModal();
      }
      state.workspace = data.workspace || '';
      state.prefs = data.prefs || state.prefs;
      state.rolePresets = data.rolePresets || [];
      state.supportsMemberNames = data.groupMemberNames === true || !Object.hasOwn(data, 'computerName');
      state.backends = data.backends || [];
      state.recentWorkdirs = data.recentWorkdirs || [];
      if (Array.isArray(data.mutedThreads)) {
        applyMutedThreadsSnapshot(data.mutedThreads, { persist: true, notifyNative: true });
      }
      if (data.threads !== null) applyThreadIndex(Array.isArray(data.threads) ? data.threads : [], ownerChanged);
      applyGroupIndex(data.groups);
      state.approvals = Array.isArray(data.approvals) ? data.approvals : [];
      state.questions = Array.isArray(data.questions) ? data.questions : [];
      clearTimeout(retryTimer); retryTimer = null;

      if (root.KhMobileWorkbench && (!state.selectedId || (indexOnly && !document.body.classList.contains('detail')))) {
        if (indexOnly && document.getElementById('wb-rail-scroll')) renderRail();
        else renderAll();
        root.KhMobileWorkbench.prefetchTimeline(state.groups);
        scheduleHeadWarming();
        ensureEventStream();
        return;
      }
      if (!preserveSelection && state.selectedId && (isMobileWorkbench() || state.selectedKind === 'group')) {
        // A user can open a preview before the full index arrives.
        if (state.selectedKind === 'group' && !currentGroup()) {
          state.selectedKind = null; state.selectedId = null; state.groupData = null;
          root.KhMobileWorkbench?.showList();
        }
        renderAll(); ensureEventStream(); return;
      }
      if (!preserveSelection || !state.selectedId) {
        // Auto-select highest-priority item: attention thread > first group with pending relay > latest thread
        const attnThread = state.threads.find((t) => !isThreadMuted(t.id) && (t.hasApproval || t.hasQuestion || isBusyStatus(t.status)));
        const pendingGroup = state.groups.find((g) => g.pendingRelays?.length);
        if (attnThread) {
          await selectThread(attnThread.id, { skipRenderRail: true });
        } else if (pendingGroup) {
          await selectGroup(pendingGroup.id, { skipRenderRail: true });
        } else if (state.threads.length) {
          await selectThread(state.threads[0].id, { skipRenderRail: true });
        } else if (state.groups.length) {
          await selectGroup(state.groups[0].id, { skipRenderRail: true });
        }
      } else if (state.selectedKind === 'thread') {
        await loadThreadItems(state.selectedId, { keepScroll: true, sync: syncSelected });
      } else if (state.selectedKind === 'group') {
        await loadGroupTimeline(state.selectedId, { keepScroll: true });
      }
      renderAll();
      ensureEventStream();
    } catch (err) {
      state.loadingError = String(err?.message || err);
      renderAll();
      if (state.active && !retryTimer) {
        retryTimer = setTimeout(() => { retryTimer = null; if (state.active) loadBootstrap(); }, 2500);
      }
    }
  }

  async function ensureEventStream() {
    if (state.eventsStarted) return;
    state.eventsStarted = true;
    try {
      if (root.__TAURI__?.event?.listen) {
        await root.__TAURI__.event.listen('workbench-event', (e) => handleWorkbenchEvent(e.payload));
      }
      await invoke('workbench_start_events');
    } catch {
      state.eventsStarted = false;
    }
  }

  // Phone traffic (2026-12-02): every history event of any running agent
  // re-read the whole thread index over the relay, ~17k times and ~1 GB a day.
  // On the phone the list is hidden behind an open conversation, so it is read
  // once on the way back, and otherwise at most once per MOBILE_RAIL_GAP_MS.
  function mobileRailHidden() {
    return isMobileWorkbench() && (document.hidden || document.body?.classList.contains('detail'));
  }
  function scheduleRailRefresh() {
    if (mobileRailHidden()) { railRefreshDeferred = true; return; }
    if (railRefreshRunning) { railRefreshAgain = true; return; }
    if (railRefreshTimer) return;
    const wait = isMobileWorkbench() ? Math.max(400, MOBILE_RAIL_GAP_MS - (Date.now() - railRefreshLastAt)) : 400;
    railRefreshTimer = setTimeout(async () => {
      railRefreshTimer = null;
      if (mobileRailHidden()) { railRefreshDeferred = true; return; }
      railRefreshLastAt = Date.now();
      railRefreshRunning = true;
      try {
        const res = await readLiveHead('/workbench/threads', 'index');
        if (Array.isArray(res?.threads)) {
          const oldRevision = selectedIndexRevision();
          const wasBusy = isBusyStatus(currentThread()?.status);
          applyThreadIndex(res.threads);
          if (state.selectedId && oldRevision !== selectedIndexRevision()) scheduleDetailRefresh(true);
          if (wasBusy !== isBusyStatus(currentThread()?.status)) renderComposerInlineBar();
          else refreshStopButtons();
          renderRail();
          renderStageHeaderOnly();
          scheduleLatestAnchors();
        }
      } catch { /* retry on next event */ }
      finally {
        railRefreshRunning = false;
        if (railRefreshAgain) { railRefreshAgain = false; scheduleRailRefresh(); }
      }
    }, wait);
  }

  function scheduleDetailRefresh(keepScroll = true, sync = false) {
    detailNeedsSync ||= sync;
    if (detailRefreshRunning) { detailRefreshAgain = true; return; }
    if (detailRefreshTimer) return;
    detailRefreshTimer = setTimeout(async () => {
      detailRefreshTimer = null;
      detailRefreshRunning = true;
      const id = state.selectedId, kind = state.selectedKind, syncHead = detailNeedsSync;
      detailNeedsSync = false;
      try {
        if (kind === 'thread' && id) {
          await loadThreadItems(id, { keepScroll, sync: syncHead });
        } else if (kind === 'group' && id) {
          const before = groupStopSignature();
          await loadGroupTimeline(id, { keepScroll });
          if (state.selectedKind === kind && state.selectedId === id && before !== groupStopSignature()) renderGroupStatusControls();
        }
        if (id && state.selectedKind === kind && state.selectedId === id) renderStageBody();
      } finally {
        detailRefreshRunning = false;
        if (detailRefreshAgain) { detailRefreshAgain = false; scheduleDetailRefresh(); }
      }
    }, 90);
  }

  function handleWorkbenchEvent(evt) {
    if (!evt || !evt.type) return;
    const { type, threadId, payload } = evt;

    if (type === 'group.communication') {
      noteTransferEvent(evt);
      return;
    }
    if (type === 'reconnected') {
      forgetHeadReads();
      // A settings event can be lost while the connector is restarting.
      // Keep displayed values until the visible conversations are read again.
      settingsReadAt.clear();
      groupSettingsRetryAt.clear();
      if (state.selectedKind === 'thread' && state.selectedId) loadThreadSettings(state.selectedId, { force: true });
      resetTransferLights();
      paintTransferLights();
      loadBootstrap({ preserveSelection: true, syncSelected: true });
      return;
    }

    if (type === 'prefs.updated' && payload) {
      const agChanged = state.prefs.antigravityMode !== payload.antigravityMode;
      state.prefs = payload;
      renderStageHeaderOnly();
      renderStage();
      if (agChanged) invalidateAntigravityCaches();
      return;
    }

    if (type === 'thread.muted') {
      if (Array.isArray(payload?.mutedThreads)) {
        applyMutedThreadsSnapshot(payload.mutedThreads, { persist: true, notifyNative: true });
      } else if (threadId && typeof payload?.muted === 'boolean') {
        if (payload.muted) {
          state.mutedThreads.add(threadId);
          state.recentDone.delete(threadId);
          state.doneAcknowledged.add(threadId);
          unseenReplies.delete(threadId);
        } else {
          state.mutedThreads.delete(threadId);
        }
        for (const t of state.threads) if (t.id === threadId) t.muted = payload.muted;
        saveMutedThreadsPref();
        syncDesktopMutedToNative();
      }
      renderRail();
      renderStageHeaderOnly();
      if (isMobileWorkbench() && state.selectedKind === 'thread' && state.selectedId) {
        root.KhMobileWorkbench?.syncDetailMuted?.(state.selectedId, isThreadMuted(state.selectedId));
      }
      return;
    }

    if (type === 'thread.status' && threadId) {
      const updatedAt = Number(payload?.updatedAt) || Date.now();
      if (payload?.status) noteHeadEvent(threadId, 'statuses', {status:payload.status, updatedAt});
      scheduleLatestAnchors();
      if (payload?.status && !isBusyStatus(payload.status)) {
        forgetMemberActivity(threadId);
        memberActivityTimes.delete(threadId);
      }
      if (payload?.status && !isBusyStatus(payload.status)) state.stopping.delete(threadId);
      const t = state.threads.find((x) => x.id === threadId);
      const member = state.groupData?.members?.find(m => m.threadId === threadId);
      rememberDesktopCompletion(threadId, t?.status || member?.status, payload?.status, updatedAt, {
        explicitCompletedAt: Number(payload?.completedAt) || 0,
        quiet: Boolean(payload?.quiet),
      });
      const memberStatusChanged = member && payload?.status && member.status !== payload.status;
      if (memberStatusChanged) member.status = payload.status;
      if (t) {
        const wasBusy = isBusyStatus(t.status);
        const nextStatus = payload?.status || t.status;
        const nowDone = !isBusyStatus(nextStatus) && !isWaitingStatus(nextStatus);
        t.status = nextStatus;
        t.updatedAt = updatedAt;
        if (isMobileWorkbench() && wasBusy && nowDone && !isThreadMuted(threadId) && !(state.selectedKind === 'thread' && state.selectedId === threadId)) {
          state.recentDone.set(threadId, Date.now());
        } else if (isBusyStatus(nextStatus) || isThreadMuted(threadId)) {
          state.recentDone.delete(threadId);
        }
        renderRail();
        if (state.selectedKind === 'thread' && state.selectedId === threadId) {
          renderStageHeaderOnly();
          if (document.querySelector('#wb-t-tasks .m-task')) renderStageBody();
          else renderComposerControls();
          if (wasBusy !== isBusyStatus(nextStatus)) scheduleDetailRefresh();
        }
      } else {
        scheduleRailRefresh();
      }
      if (state.selectedKind === 'group' && currentGroup()?.members?.some((m) => m.threadId === threadId)) {
        if (memberStatusChanged) renderGroupStatusControls();
        scheduleDetailRefresh(true);
      }
      return;
    }

    if (type === 'item.delta' && threadId) {
      noteHeadEvent(threadId, 'streams', payload?.cleared ? null : payload);
      scheduleLatestAnchors();
      if (state.selectedKind === 'thread' && state.selectedId === threadId) {
        state.threadData.stream = payload?.cleared ? null : payload;
        patchLiveStreamBubble(threadId, state.threadData.stream);
      } else if (state.selectedKind === 'group' && state.groupData) {
        const mem = state.groupData.members.find((m) => m.threadId === threadId);
        if (mem) {
          if (payload?.text && payload.text !== mem.stream?.text) newGroupReply(state.selectedId, threadId, memberLabel(mem));
          mem.stream = payload?.cleared || !payload ? null : { ...payload, updatedAt: payload.updatedAt || Date.now() };
          patchLiveStreamBubble(threadId, mem.stream);
        }
      }
      return;
    }

    if (type === 'items.updated' || type === 'history.updated') {
      if (threadId && payload?.fullHistory === true) invalidateThreadHistory(threadId);
      scheduleRailRefresh();
      if (state.selectedKind === 'thread' && state.selectedId === threadId) {
        scheduleDetailRefresh(true);
      } else if (state.selectedKind === 'group' && currentGroup()?.members?.some((m) => m.threadId === threadId)) {
        if (state.groupData?.members?.some(m => m.threadId === threadId && isBusyStatus(m.status))) {
          memberActivityTimes.set(threadId, Number(payload?.updatedAt) || Date.now());
          const read = memberActivityReads.get(threadId);
          if (read) read.dirty = true;
          scheduleLatestAnchors();
        }
        scheduleDetailRefresh(true);
      }
      return;
    }

    if (type.startsWith('followup.') && threadId) {
      const key = 'thread:' + threadId;
      const entries = state.outbox.get(key);
      const msg = entries?.find(m => payload && matchesQueue(payload, m));
      if (msg && (type === 'followup.cancelled' || type === 'followup.noticeDismissed' && msg.status !== '已提交')) {
        state.outbox.set(key, entries.filter(m => m !== msg));
      }
      if (msg && type === 'followup.queued' && (msg.status !== '已提交' || desktopQueueOwnsMessage(payload, msg))) {
        msg.queueOnly = true;
        msg.queueReceipt = payload;
        if (desktopQueueOwnsMessage(payload, msg)) { msg.queueSeen = true; msg.status = '已排队'; }
      }
      // Desktop can acknowledge the click before Claude actually takes the
      // message out of its queue. Keep the proven queued row until it leaves
      // that queue or a transcript receipt proves it was consumed.
      if (msg && type === 'followup.started' && (!desktopQueueOwnsMessage(msg.queueReceipt, msg) || payload?.historyId)) {
        msg.queueOnly = false; msg.status = '已提交'; msg.error = '';
      }
      if (msg && type === 'followup.failed' && ['failed','uncertain'].includes(payload?.state)) {
        msg.queueReceipt = payload;
        msg.status = payload.state === 'failed' ? '未发送' : '发送未确认';
        msg.error = payload.reason || msg.status;
      }
      if (currentThread()?.id === threadId) {
        renderStageBody();
        scheduleDetailRefresh(true);
      } else if (currentGroup()?.members?.some(m => m.threadId === threadId)) scheduleDetailRefresh(true);
      scheduleRailRefresh();
      return;
    }
    if (type === 'approval.request' || type === 'approval.resolved' || type === 'question.updated') {
      loadBootstrap({ preserveSelection: true });
      return;
    }

    if (type === 'thread.settings' && threadId) {
      loadThreadSettings(threadId, { force: true });
      return;
    }

    if (type === 'codex.route.check') {
      if (payload) modelRoute.last = payload;
      renderComposerInlineBar();
      return;
    }
    if (type === 'codex.model.route' && threadId) {
      const notice = payload;
      if (notice) {
        modelRoute.notices.set(threadId, [...(modelRoute.notices.get(threadId) || []), notice].slice(-10));
        if (state.selectedKind === 'thread' && state.selectedId === threadId) toast(notice.text);
      }
      renderComposerInlineBar();
      return;
    }

    if (type === 'threads.updated') {
      scheduleRailRefresh();
      return;
    }

    if (type === 'group.updated' || type === 'relay.suggested') {
      if (type === 'relay.suggested' && payload) {
        const what = { dispatch: `主管 ${payload.fromName || payload.fromRole} 拆好了任务，等你确认派发`, report: `成员都做完了，等你确认交给主管 ${payload.toName || payload.toRole}`, pipeline: `${payload.fromName || payload.fromRole} 做完了，等你确认交给下一棒 ${payload.toName || payload.toRole}`, summary: `${payload.fromName || payload.fromRole} 写好了交接摘要，等你确认交给 ${payload.toName || payload.toRole}` }[payload.type];
        toast(what || `接力建议：${payload.fromName || payload.fromRole} 已完成，等待确认发给 ${payload.toName || payload.toRole}`);
      }
      wbApi('GET', '/workbench/groups').then(async (res) => {
        applyGroupIndex(res?.groups);
        renderRail();
        if (!state.selectedId) renderStage();
        // Cards, mode and members live outside the message list: refresh the whole group view.
        if (state.selectedKind === 'group') { await loadGroupTimeline(state.selectedId, { keepScroll: true }); renderStage(); }
      }).catch(() => {});
    }
  }

  function openCreation(action) {
    ensureWorkbenchVisible();
    if (action === 'open-group-plan' || action === 'open-group-import') { openGroupPlan(); return; }
    if (action === 'open-compare') { openRoutingDialog('compare'); return; }
    if (action === 'open-new-task') state.modal = pendingNewTask || { type: 'new-task' };
    else if (action === 'open-new-group') state.modal = { type: 'group-editor' };
    else return;
    renderModal();
  }

  function ensureWorkbenchVisible() {
    if (!state.active) root.KhProfiles?.navigate('workbench');
  }

  // Desktop instant-open thread snapshot LRU cache (scoped to current owner).
  // Re-opening a visited conversation renders immediately while refreshing live.
  const recentThreadSnapshots = new Map();
  let reconnectWake = null;

  function peekThreadSnapshot(threadId) {
    if (!threadId) return null;
    if (isMobileWorkbench()) {
      const page = root.KhMobileWorkbench?.peekRead?.(threadItemsRoute(threadId, headLimit, null));
      return Array.isArray(page?.items) && page.items.length ? threadPreview(page) : null;
    }
    const saved = recentThreadSnapshots.get(threadId);
    if (!saved) return null;
    const scope = historyScope();
    if (!scope || saved.scope !== scope) {
      recentThreadSnapshots.delete(threadId);
      return null;
    }
    // Touch LRU order.
    recentThreadSnapshots.delete(threadId);
    recentThreadSnapshots.set(threadId, saved);
    return threadPreview(saved);
  }
  function threadPreview(saved) {
    return {
      preview: true,
      items: saved.items.slice(),
      expandedHistory: false,
      hasMore: Boolean(saved.hasMore),
      // Never flash stale interactive stream/approval/question controls from cache;
      // the immediate background refresh restores live interactive state.
      stream: null,
      taskList: saved.taskList,
      nextSteps: Array.isArray(saved.nextSteps) ? saved.nextSteps : undefined,
      approvals: [],
      question: null,
      followups: [],
    };
  }

  // The phone keeps the first page of each conversation it has read. Fetch the
  // ones in view ahead of a tap, one at a time and only when they have changed.
  const headLimit = 120;
  const headWarmGap = 60_000;
  const warmedHeads = new Map();
  let warmScope = '', warmTimer = null, warming = null;
  function restoreWarmedHeads() {
    const scope = historyScope();
    if (scope === warmScope) return;
    warmScope = scope;
    warmedHeads.clear();
    try {
      for (const [id, revision] of JSON.parse(root.KhMobileWorkbench?.getLocal('warm-heads') || '[]')) warmedHeads.set(id, { revision, at: 0 });
    } catch { /* fetched again below */ }
  }
  function noteWarmHead(key, revision) {
    warmedHeads.delete(key);
    warmedHeads.set(key, { revision, at: Date.now() });
    while (warmedHeads.size > 80) warmedHeads.delete(warmedHeads.keys().next().value);
    root.KhMobileWorkbench?.putLocal('warm-heads', JSON.stringify(Array.from(warmedHeads, ([id, v]) => [id, v.revision])));
  }
  function headRevision(kind, id) {
    if (kind === 'thread') return Number(state.threads.find(t => t.id === id)?.updatedAt) || 0;
    const ids = new Set((state.groups.find(g => g.id === id)?.members || []).map(m => m.threadId));
    return Math.max(ids.size, ...state.threads.filter(t => ids.has(t.id)).map(t => Number(t.updatedAt) || 0));
  }
  function nextColdHead() {
    const list = document.getElementById('wb-rail-scroll');
    if (!list) return null;
    const view = list.getBoundingClientRect();
    let seen = 0;
    for (const row of list.querySelectorAll('[data-action="select-thread"][data-id],[data-action="select-group"][data-id]')) {
      const box = row.getBoundingClientRect();
      if (!box.height || box.bottom <= view.top) continue;
      if (box.top >= view.bottom || ++seen > 10) return null;
      const kind = row.dataset.action === 'select-thread' ? 'thread' : 'group', id = row.dataset.id;
      if (!id || state.createdThreads.has(id)) continue;
      const key = kind + ':' + id, revision = headRevision(kind, id), known = warmedHeads.get(key);
      if (known && (known.revision === revision || Date.now() - known.at < headWarmGap)) continue;
      // A running reply changes constantly. Its last page is enough to open at once.
      if (known && kind === 'thread' && isBusyStatus(state.threads.find(t => t.id === id)?.status)) continue;
      return { kind, id, key, revision };
    }
    return null;
  }
  function scheduleHeadWarming(wait = 500) {
    if (!isMobileWorkbench() || typeof root.KhAndroid?.peekRead !== 'function') return;
    clearTimeout(warmTimer);
    warmTimer = setTimeout(async () => {
      if (warming || mobileRailHidden() || !state.loaded) return;
      restoreWarmedHeads();
      const next = nextColdHead();
      if (!next || !warmScope) return;
      const scope = warmScope;
      noteWarmHead(next.key, next.revision);
      const route = next.kind === 'thread' ? threadItemsRoute(next.id, headLimit, null) : timelineRoute(next.id);
      const read = wbApi('GET', route);
      warming = { ...next, read };
      try { await read; }
      catch { if (scope === historyScope()) warmedHeads.set(next.key, { revision: -1, at: Date.now() }); }
      finally { warming = null; scheduleHeadWarming(120); }
    }, wait);
  }

  function rememberThreadSnapshot(threadId, data) {
    if (isMobileWorkbench() || !threadId || !data || !Array.isArray(data.items) || !data.items.length) return;
    // Keep only the newest head slice (<= 140 items) and enforce memory cap.
    const headItems = data.items.length > 140 ? data.items.slice(-140) : data.items.slice();
    if (historySize(headItems, 2 * 1024 * 1024) > 2 * 1024 * 1024) return;
    const scope = historyScope();
    if (!scope) return;
    recentThreadSnapshots.delete(threadId);
    recentThreadSnapshots.set(threadId, {
      scope,
      items: headItems,
      hasMore: Boolean(data.hasMore || data.items.length > headItems.length),
      stream: data.stream || null,
      taskList: data.taskList,
      nextSteps: Array.isArray(data.nextSteps) ? data.nextSteps : undefined,
      approvals: Array.isArray(data.approvals) ? data.approvals.slice() : [],
      question: data.question || null,
      followups: Array.isArray(data.followups) ? data.followups.slice() : [],
      savedAt: Date.now(),
    });
    while (recentThreadSnapshots.size > 32) {
      const oldestKey = recentThreadSnapshots.keys().next().value;
      recentThreadSnapshots.delete(oldestKey);
    }
  }

  // Laying out a whole page of history takes a phone longer than a frame. Open
  // on the rows that fill the screen and add the earlier ones right after.
  const openingSteps = [18, 40, 80];
  let openingStep = -1, openingTimer = null;
  function beginOpening() {
    clearTimeout(openingTimer);
    openingTimer = null;
    openingStep = isMobileWorkbench() ? 0 : -1;
  }
  function endOpening() {
    if (openingStep < 0) return;
    clearTimeout(openingTimer);
    openingTimer = null;
    openingStep = -1;
    renderStageBody();
  }
  function openingRows(rows) {
    const limit = openingSteps[openingStep];
    if (!limit || rows.length <= limit) return rows;
    if (!openingTimer) {
      const view = threadViewGeneration;
      openingTimer = setTimeout(() => requestAnimationFrame(() => setTimeout(() => {
        if (view !== threadViewGeneration || openingStep < 0) return;
        openingTimer = null;
        if (++openingStep >= openingSteps.length) openingStep = -1;
        renderStageBody();
        pinStreamIfStuck();
      })), 40);
    }
    return rows.slice(-limit);
  }

  // The thin line under the title, as in a single conversation, says the page
  // on screen is still being checked against the computer.
  let syncLineView = 0;
  async function withSyncLine(read) {
    if (!isMobileWorkbench()) return read;
    const view = ++syncLineView;
    document.body.classList.remove('is-syncing');
    // Choices on a saved page may already have been answered elsewhere.
    document.body.classList.add('is-checking');
    const timer = setTimeout(() => { if (view === syncLineView) document.body.classList.add('is-syncing'); }, 400);
    try { return await read; }
    finally {
      clearTimeout(timer);
      if (view === syncLineView) document.body.classList.remove('is-syncing', 'is-checking');
    }
  }

  // The row was already being fetched when it was tapped.
  function showWarmingThread(threadId) {
    if (warming?.kind !== 'thread' || warming.id !== threadId) return;
    const view = threadViewGeneration;
    warming.read.then(page => {
      if (view !== threadViewGeneration || state.selectedId !== threadId || !state.threadData.loading || !page?.items?.length) return;
      state.threadData = threadPreview(page);
      renderStageBody();
      pinStreamIfStuck();
    }).catch(() => {});
  }

  async function selectThread(threadId, { skipRenderRail = false } = {}) {
    root.KhDesktopTranscript?.prune();
    if (!skipRenderRail) root.KhMobileWorkbench?.showDetail();
    ensureWorkbenchVisible();
    saveCurrentDraft();
    const changed = state.selectedKind !== 'thread' || state.selectedId !== threadId;
    state.selectedKind = 'thread';
    state.selectedId = threadId;
    state.groupEnteredMemberId = null;
    let hydratedFromCache = false;
    if (changed) {
      resetMemberActivity();
      resetTransferLights();
      threadViewGeneration++;
      state.threadHistoryLoading = false;
      state.threadHistoryAutoLoading = false;
      state.threadHistoryPrepending = false;
      beginOpening();
      const cached = peekThreadSnapshot(threadId);
      if (cached) {
        state.threadData = { ...cached, loading: false };
        restoreCachedThreadHistory(threadId);
        hydratedFromCache = true;
      } else {
        state.threadData = { items: [], loading: true };
        showWarmingThread(threadId);
      }
    }
    state.groupData = null;
    state.composerPopover = null;
    state.streamStickBottom = true;
    let clearedDone = false;
    if (isMobileWorkbench()) {
      state.recentDone.delete(threadId);
      state.readThreads.set(threadId, Date.now());
    } else {
      clearedDone = markDesktopDoneSeen(threadId);
    }
    if (changed || clearedDone) {
      if (!skipRenderRail) renderRail();
      if (changed) {
        renderStage();
        if (hydratedFromCache) pinStreamIfStuck();
      } else {
        renderStageHeaderOnly();
      }
    }
    await withSyncLine(loadThreadItems(threadId, { keepScroll: hydratedFromCache, initial: true }));
    if (state.selectedKind !== 'thread' || state.selectedId !== threadId) return;
    if (!skipRenderRail) renderRail();
    renderStage();
    pinStreamIfStuck();
    loadThreadSettings(threadId);
    void fillShortPage();
  }

  async function selectGroup(groupId, { skipRenderRail = false } = {}) {
    root.KhDesktopTranscript?.prune();
    if (!skipRenderRail) root.KhMobileWorkbench?.showDetail();
    const view = ++threadViewGeneration;
    console.info('[workbench] open group', groupId);
    ensureWorkbenchVisible();
    saveCurrentDraft();
    const changed = state.selectedKind !== 'group' || state.selectedId !== groupId;
    if (changed) { beginOpening(); resetMemberActivity(); resetTransferLights(); state.groupData = null; state.groupHistory = null; state.mobilePageId = null; state.groupEnteredMemberId = null; }
    state.selectedKind = 'group';
    state.selectedId = groupId;
    const grp = state.groups.find((g) => g.id === groupId);
    restoreGroupView(grp || {id: groupId});
    root.KhMobileWorkbench?.putLocal('last-group', groupId, viewOwner);
    if (changed) {
      const saved = recentTimelines.get(groupId);
      const cached = root.KhMobileWorkbench?.peekRead(timelineRoute(groupId)) ||
        (saved?.owner === historyScope() ? saved?.data : null);
      if (cached?.group?.id === groupId) {
        const valid = new Set((grp?.members || []).map(m => m.threadId));
        const savedMembers = new Map((cached.members || []).map(member => [member.threadId, member]));
        const preview = { ...cached, round: null,
          members: (grp?.members || []).map(m => {
            const page = savedMembers.get(m.threadId);
            return { ...m, status: 'idle', oldestOrder: page?.oldestOrder, latestOrder: page?.latestOrder, hasMore: page?.hasMore };
          }),
          entries: (cached.entries || []).filter(e => !e.threadId || valid.has(e.threadId)) };
        state.groupData = isMobileWorkbench() ? preview : mergeLatestGroupTimeline(groupId, preview);
      }
    }
    state.groupDrawer = null;
    state.streamStickBottom = true;
    if (changed) {
      if (!skipRenderRail) {
        renderRail();
        if (usesDesktopRailTopology()) {
          document.querySelector(`.wb-rail .wb-group-card.is-selected[data-id="${CSS.escape(groupId)}"]`)?.scrollIntoView({ block: 'nearest' });
        }
      }
      renderStage();
    }
    await withSyncLine(loadGroupTimeline(groupId, { keepScroll: false }));
    if (threadViewGeneration !== view || state.selectedKind !== 'group' || state.selectedId !== groupId) return;
    if (!skipRenderRail) renderRail();
    renderStage();
    pinStreamIfStuck();
    void fillShortPage();
  }

  function localConnectionInterrupted(error) {
    return !isMobileWorkbench() && /暂时无法连接本机连接器|本机连接器响应超时|无法连接本机连接器工作台|请启动支持本地工作台的新版本连接器|本机控制认证失败|内置后台引擎|后台引擎/.test(String(error?.message || error));
  }

  // Only closed history pages pass through here. The head, questions and queue
  // continue to refresh live. Group and member views share each member's cursor.
  let historyStore;
  function historyScope() {
    if (root.KhMobileWorkbench) return root.KhMobileWorkbench.historyScope();
    return typeof root.khWorkbenchOwner === 'function' ? root.khWorkbenchOwner() : desktopDraftScope;
  }
  function currentHistoryStore() {
    const scope = historyScope();
    if (!scope || historyStore?.scope !== scope) historyStore = { scope, pages: new Map(), pending: new Map(), heads: new Map(), rebuilt: new Map(), bytes: 0 };
    return historyStore;
  }
  function checkHistoryScope(store) {
    if (store.scope !== historyScope() || (store.scope && historyStore !== store)) throw new Error('工作台的访问权限已变更，请重新打开对话');
  }
  function invalidateThreadHistory(threadId) {
    recentThreadSnapshots.delete(threadId);
    for (const [id, saved] of recentTimelines) {
      if (saved.data.members.some(member => member.threadId === threadId)) recentTimelines.delete(id);
    }
    const store = currentHistoryStore();
    store.rebuilt.set(threadId, (store.rebuilt.get(threadId) || 0) + 1);
    for (const [key, record] of store.pages) if (record.threadId === threadId) {
      store.bytes -= record.size;
      store.pages.delete(key);
      store.heads.delete(record.series);
    }
    for (const [key, part] of store.pending) if (part.threadId === threadId) store.pending.delete(key);
    if (currentThread()?.id === threadId) {
      threadViewGeneration++;
      threadHistoryPreview = null;
      state.threadHistoryLoading = false;
      state.threadHistoryAutoLoading = false;
      state.threadData.expandedHistory = false;
    }
    if (currentGroup() && state.groupHistory?.members.has(threadId)) {
      const members = new Map(state.groupHistory.members);
      members.delete(threadId);
      state.groupHistory = { groupId: state.selectedId, members, loading: false, error: '' };
    }
  }
  function groupCursorRoute(base, parts) {
    return base + '&' + new URLSearchParams({ before: JSON.stringify(Object.fromEntries(parts.map(p => [p.id, p.before]))) });
  }
  function groupHistoryPart(base, id, before, owner) {
    const limit = Number(new URLSearchParams(base.split('?')[1]).get('limit'));
    const part = { id, before, base, owner, limit, family: JSON.stringify([owner, id]), series: JSON.stringify([base, id]) };
    part.key = groupCursorRoute(base, [part]);
    return part;
  }
  function historyParts(route) {
    const [base, cursor] = route.split('&before=');
    const owner = decodeURIComponent(base.split('/')[3]);
    if (!route.startsWith('/workbench/groups/')) return [{ key: route, before: Number(cursor), series: base, owner }];
    const cursors = JSON.parse(new URLSearchParams('before=' + cursor).get('before'));
    return Object.entries(cursors).map(([id, before]) => groupHistoryPart(base, id, before, owner));
  }
  function activeHeadRows(part) {
    if (state.selectedId !== part.owner) return null;
    if (!part.base) {
      const data = state.threadData;
      return state.selectedKind === 'thread' && !data.expandedHistory && data.items[0]?.order === part.before ? data.items : null;
    }
    const cursor = state.groupHistory?.members.get(part.id);
    if (state.selectedKind !== 'group' || !cursor || cursor.expanded || cursor.before !== part.before) return null;
    return state.groupData?.entries.filter(e => e.threadId === part.id && e.order >= part.before);
  }
  // The head may move between visits. Join the previously visible rows to the
  // older page only if the new boundary still names the very same message.
  function overlapHistoryPage(store, part) {
    const head = store.heads.get(part.series);
    if (!head || head.before >= part.before) return null;
    const old = store.pages.get(head.key)?.page;
    const anchor = head.rows.find(row => row.order === part.before);
    if (!old || !anchor || !activeHeadRows(part)?.some(row => row.id === anchor.id && row.order === part.before)) return null;
    const prefix = head.rows.filter(row => row.order < part.before);
    return part.base ? { ...old, entries: [...old.entries, ...prefix] } : { ...old, items: [...old.items, ...prefix] };
  }

  function restoreCachedThreadHistory(threadId) {
    if (isMobileWorkbench()) return;
    const store = currentHistoryStore();
    if (!store.scope || !store.pages.size) return;
    const data = state.threadData;
    const chunks = [];
    let before = data.items[0]?.order;
    while (data.hasMore && Number.isFinite(before)) {
      const [part] = historyParts(threadItemsRoute(threadId, olderPageSize, before));
      const page = store.pages.get(part.key)?.page || overlapHistoryPage(store, part);
      if (!page) break;
      const first = page.items[0]?.order;
      if (page.hasMore && !(first < before)) break;
      chunks.push(page.items.filter(item => item.order < before));
      data.hasMore = page.hasMore;
      before = first;
    }
    if (!chunks.length) return;
    data.items = [...chunks.reverse().flat(), ...data.items];
    data.expandedHistory = true;
  }

  function restoreCachedGroupHistory(groupId, timeline, history) {
    if (isMobileWorkbench()) return;
    const store = currentHistoryStore();
    if (!store.scope || !store.pages.size) return;
    const added = [];
    // Each member has its own covered intervals, even in the merged reader.
    // Join only pages already in memory and leave the first unknown gap pageable.
    for (const [threadId, cursor] of history.members) {
      while (cursor.hasMore && Number.isFinite(cursor.before)) {
        const base = timelineRoute(groupId, olderPageSize);
        const part = groupHistoryPart(base, threadId, cursor.before, groupId);
        const direct = store.pages.get(part.key)?.page;
        const overlap = direct ? null : [...store.pages.values()].filter(record => record.family === part.family)
          .map(record => overlapHistoryPage(store, { ...part, series: record.series })).find(Boolean);
        const range = direct || overlap ? null : cachedGroupRange(part, store.pages.values());
        const page = direct || overlap || range?.page || range?.prefix;
        if (!page) break;
        const member = page.members[0];
        if (member.hasMore && !(member.oldestOrder < cursor.before)) break;
        added.push(...page.entries.filter(entry => entry.order < cursor.before));
        cursor.expanded = true;
        cursor.before = member.oldestOrder;
        cursor.hasMore = member.hasMore;
      }
    }
    if (added.length) {
      const entries = new Map(added.map(entry => [entry.id, entry]));
      for (const entry of timeline.entries || []) entries.set(entry.id, entry);
      timeline.entries = [...entries.values()].sort(groupEntryOrder);
    }
    for (const member of timeline.members || []) member.hasMore = history.members.get(member.threadId).hasMore;
  }
  // Count the decoded data without serializing it a second time on the UI
  // thread. Big inline images or tool outputs can outweigh dozens of pages.
  function historySize(value, limit, depth = 0) {
    if (depth > 40) return limit + 1;
    if (typeof value === 'string') return 2 * value.length + 16;
    if (!value || typeof value !== 'object') return 16;
    let size = 32;
    for (const key of Object.keys(value)) {
      size += 16 + 2 * key.length + historySize(value[key], limit - size, depth + 1);
      if (size > limit) break;
    }
    return size;
  }
  function rememberHistoryPage(store, part, page) {
    const rows = activeHeadRows(part);
    const bytes = historySize(page, 2 * 1024 * 1024);
    if (bytes > 2 * 1024 * 1024) return;
    const headBytes = rows ? historySize(rows, 2 * 1024 * 1024) : 0;
    const keepHead = rows && headBytes <= 2 * 1024 * 1024;
    const size = bytes + (keepHead ? headBytes : 0);
    store.pages.set(part.key, { page, size, series: part.series, threadId: part.threadId, family: part.family, before: part.before, limit: part.limit });
    store.bytes += size;
    if (keepHead) store.heads.set(part.series, { key: part.key, before: part.before, rows });
    while (store.pages.size > 48 || store.bytes > 16 * 1024 * 1024) {
      const [key, evicted] = store.pages.entries().next().value;
      store.bytes -= evicted.size;
      store.pages.delete(key);
      if (store.heads.get(evicted.series)?.key === key) store.heads.delete(evicted.series);
    }
  }
  function memberHistoryPage(value, part) {
    if (!part.base) {
      if (!Array.isArray(value?.items) || value.cachePartial || typeof value.hasMore !== 'boolean' ||
          (value.hasMore && !(Number.isFinite(value.items[0]?.order) && value.items[0].order < part.before))) return null;
      return { items: value.items, hasMore: value.hasMore };
    }
    if (value?.historyPage !== true || !Array.isArray(value.entries)) return null;
    const member = value.members?.find(m => m.threadId === part.id);
    if (typeof member?.hasMore !== 'boolean' || (member.hasMore && !(Number.isFinite(member.oldestOrder) && member.oldestOrder < part.before))) return null;
    return { historyPage: true, members: [member], entries: value.entries.filter(e => e.threadId === part.id) };
  }
  // A member's merged and split readers have different budgets but cover the
  // same closed history. Only use proven intervals; order numbers can have gaps
  // and a raw page can contain operations omitted from the timeline entirely.
  function cachedGroupRange(part, records) {
    const candidates = Array.from(records).filter(record => record.family === part.family);
    let cursor = part.before, remaining = part.limit, member;
    const entries = [];
    while (remaining > 0) {
      const record = candidates.find(record => {
        if (record.before < cursor) return false;
        const bounds = record.page.members[0];
        return !bounds.hasMore || bounds.oldestOrder < cursor;
      });
      if (!record) break;
      const bounds = record.page.members[0];
      const rows = record.page.entries.filter(row => row.order < cursor).sort((a, b) => b.order - a.order);
      const boundary = rows.length >= remaining ? rows[remaining - 1].order : bounds.oldestOrder;
      const chunk = rows.filter(row => row.order >= boundary);
      entries.push(...chunk);
      const hasMore = bounds.hasMore || (bounds.oldestOrder != null && bounds.oldestOrder < boundary);
      member = { threadId: part.id, latestOrder: member?.latestOrder ?? rows[0]?.order ?? null,
        oldestOrder: boundary ?? member?.oldestOrder ?? null, hasMore };
      remaining -= record.before === cursor && bounds.hasMore ? Math.max(chunk.length, record.limit) : chunk.length;
      if (!hasMore || remaining <= 0) return { page: { historyPage: true, members: [member], entries } };
      cursor = boundary;
    }
    if (!member) return { tail: part };
    const base = part.base.replace(/limit=\d+/, 'limit=' + Math.max(20, remaining));
    const tail = groupHistoryPart(base, part.id, cursor, part.owner);
    return { tail, prefix: { historyPage: true, entries, members: [member] }, join: older => ({ historyPage: true, entries: [...older.entries, ...entries],
      members: [{ ...older.members[0], oldestOrder: older.members[0].oldestOrder ?? member.oldestOrder, latestOrder: member.latestOrder }] }) };
  }
  function requestHistoryPart(store, part, batches) {
    part.threadId = part.id ?? part.owner;
    part.generation = store.rebuilt.get(part.threadId);
    const pending = store.pending.get(part.key);
    if (pending) return pending.read;
    part.read = new Promise((resolve, reject) => { part.resolve = resolve; part.reject = reject; });
    store.pending.set(part.key, part);
    const key = part.base ?? part.key;
    if (!batches.has(key)) batches.set(key, []);
    batches.get(key).push(part);
    return part.read;
  }
  function readGroupHistoryPart(store, part, batches) {
    const cached = cachedGroupRange(part, store.pages.values());
    if (cached.page) return Promise.resolve(cached.page);
    const tail = cached.tail;
    const pending = Array.from(store.pending.values()).find(p => p.family === tail.family && p.before === tail.before);
    let read;
    if (pending && pending.key !== tail.key) {
      read = pending.read.then(async page => {
        checkHistoryScope(store);
        if (store.rebuilt.get(pending.threadId) !== pending.generation) throw new Error('历史记录已更新');
        const range = cachedGroupRange(tail, [{ ...pending, page }]);
        if (range.page) return range.page;
        const [older] = await readHistoryPages([range.tail.key]);
        return range.join(older);
      });
    } else read = requestHistoryPart(store, tail, batches);
    return cached.join ? read.then(cached.join) : read;
  }
  async function fetchHistoryParts(store, parts) {
    let missing = parts;
    const route = () => missing[0].base ? groupCursorRoute(missing[0].base, missing) : missing[0].key;
    function accept(value) {
      checkHistoryScope(store);
      missing = missing.filter(part => {
        if (store.rebuilt.get(part.threadId) !== part.generation) {
          part.reject(new Error('历史记录已更新'));
          return false;
        }
        const page = memberHistoryPage(value, part);
        if (!page) return true;
        if (store.scope) rememberHistoryPage(store, part, page);
        store.pending.delete(part.key);
        part.resolve(page);
        return false;
      });
    }
    try {
      if (store.scope && root.KhMobileWorkbench?.cachedHistory) {
        const saved = await root.KhMobileWorkbench.cachedHistory(route()).catch(() => null);
        if (saved) accept(saved);
      }
      if (!missing.length) return;
      checkHistoryScope(store);
      const fresh = await wbApi('GET', route());
      if (missing[0].base && fresh?.historyPage !== true) throw new Error(`请先更新${updateTargetLabel()}`);
      accept(fresh);
      if (missing.length) throw new Error('历史记录未能完整返回，请重试');
    } catch (error) {
      for (const part of missing) {
        if (store.pending.get(part.key) === part) store.pending.delete(part.key);
        part.reject(error);
      }
    }
  }
  async function readHistoryPages(routes, showPreview) {
    const store = currentHistoryStore(), reads = [], ready = [];
    let previewTimer, finished = false;
    for (const route of routes) {
      const batches = new Map();
      for (const part of historyParts(route)) {
        const saved = store.pages.get(part.key);
        let read;
        if (saved) {
          store.pages.delete(part.key);
          store.pages.set(part.key, saved);
          read = Promise.resolve(saved.page);
        } else {
          const overlap = overlapHistoryPage(store, part);
          if (overlap) read = Promise.resolve(overlap);
          else if (part.base) read = readGroupHistoryPart(store, part, batches);
          else read = requestHistoryPart(store, part, batches);
        }
        reads.push(read.then(page => {
          ready.push(page);
          if (!finished && showPreview && !previewTimer && ready.length < reads.length) {
            previewTimer = setTimeout(() => {
              previewTimer = null;
              if (ready.length < reads.length && store.scope === historyScope()) showPreview(ready);
            }, 16);
          }
          return page;
        }));
      }
      for (const missing of batches.values()) void fetchHistoryParts(store, missing);
    }
    try {
      const pages = await Promise.all(reads);
      checkHistoryScope(store);
      return pages;
    } finally { finished = true; clearTimeout(previewTimer); }
  }

  let threadHistoryPreview = null;

  function threadItemsRoute(threadId, limit, before, sync = false) {
    const query = new URLSearchParams({ limit: String(limit) });
    if (before !== null) query.set('before', String(before));
    else if (sync) query.set('sync', '1');
    return `/workbench/threads/${encodeURIComponent(threadId)}/items?${query}`;
  }

  async function loadThreadItems(threadId, { limit = headLimit, before = null, keepScroll = false, initial = false, sync = false, historyBudget } = {}) {
    const view = threadViewGeneration;
    const sequence = before === null ? ++latestThreadRefresh : latestThreadRefresh;
    const current = () => view === threadViewGeneration && state.selectedKind === 'thread' && state.selectedId === threadId &&
      (before === null ? sequence === latestThreadRefresh : state.threadData.items[0]?.order === before);
    try {
      const route = threadItemsRoute(threadId, limit, before, Boolean(before === null && (initial || sync)));
      const delays = [600, 1500, 3000, 6000, 10000];
      let res;
      for (let attempt = 0; ; attempt++) {
        try {
          if (before === null) res = await readLiveHead(route, 'thread', new Set([threadId]));
          else [res] = await readHistoryPages([route], ([page]) => {
            if (!current() || !Array.isArray(page.items) || !page.items.length) return;
            threadHistoryPreview = { view, threadId, before, items: page.items };
            state.threadHistoryPrepending = true;
            renderStageBody();
          });
          break;
        } catch (error) {
          if (!current() || !state.active) return;
          if (historyBudget) throw error;
          if (!localConnectionInterrupted(error) || attempt >= delays.length) throw error;
          if (attempt === 0 && !isMobileWorkbench() && !/响应超时/.test(String(error?.message || error))) {
            invoke('ensure_connector').catch(() => {});
          }
          if (!state.threadData.reconnecting) {
            state.threadData.reconnecting = true;
            state.threadData.error = '';
            renderStageBody();
          }
          await new Promise(resolve => {
            const wake = () => {
              clearTimeout(timer);
              if (reconnectWake === wake) reconnectWake = null;
              resolve();
            };
            const timer = setTimeout(wake, delays[attempt]);
            reconnectWake = wake;
          });
          if (!current() || !state.active) return;
        }
      }
      if (!current() || !res) return;
      delete state.threadData.reconnecting;
      delete state.threadData.error;
      delete state.threadData.failedPage;

      const prevSeen = state.seenItemIds.get(threadId) || new Set();
      const incoming = Array.isArray(res.items) ? res.items : [];
      if (historyBudget && !useDesktopHistoryBudget(historyBudget, incoming)) return;
      if (before === null) {
        reconcileQueue(threadId, res.followups);
        reconcileOutbox(threadId, incoming);
      }
      if (before !== null) {
        const existingIds = new Set(state.threadData.items.map((x) => x.id));
        const prepended = incoming.filter((x) => !existingIds.has(x.id));
        for (const it of prepended) prevSeen.add(it.id);
        state.threadData.items = [...prepended, ...state.threadData.items];
        state.threadData.expandedHistory = true;
        state.threadData.hasMore = Boolean(res.hasMore);
        return prepended;
      } else {
        // Identify brand-new assistant messages for smooth progressive reveal (never replay history!)
        if (!initial && !reducedMotion() && prevSeen.size > 0) {
          for (const it of incoming) {
            if (!prevSeen.has(it.id) && it.type === 'agentMessage' && it.text && it.text.length > 48 && !state.revealAnimations.has(it.id)) {
              startProgressiveReveal(it.id, it.text);
            }
          }
        }
        for (const it of incoming) prevSeen.add(it.id);
        state.seenItemIds.set(threadId, prevSeen);
        // A refresh contains only the newest page. Keep the earlier pages the reader opened
        // while the two snapshots overlap; after a gap, let the reader page back from the new head.
        const previous = state.threadData;
        const boundary = previous.expandedHistory && res.hasMore && incoming.length
          ? previous.items.findIndex(item => item.id === incoming[0].id) : -1;
        const keepEarlier = boundary >= 0;
        state.threadData = {
          items: keepEarlier ? [...previous.items.slice(0, boundary), ...incoming] : incoming,
          expandedHistory: keepEarlier,
          hasMore: keepEarlier ? previous.hasMore : Boolean(res.hasMore),
          stream: res.stream || null,
          taskList: res.taskList,
          nextSteps: Array.isArray(res.nextSteps) ? res.nextSteps : undefined,
          approvals: Array.isArray(res.approvals) ? res.approvals : [],
          question: res.question || null,
          followups: Array.isArray(res.followups) ? res.followups : [],
        };
        if (isMobileWorkbench()) { restoreWarmedHeads(); noteWarmHead('thread:' + threadId, headRevision('thread', threadId)); }
        rememberThreadSnapshot(threadId, { ...state.threadData, items: incoming, hasMore: res.hasMore });
        restoreCachedThreadHistory(threadId);
      }
      if (!keepScroll) requestAnimationFrame(() => { if (current() && state.streamStickBottom) scrollStreamToBottom(); });
    } catch (err) {
      if (!current()) return;
      if (historyBudget) return;
      state.threadData.loading = false;
      delete state.threadData.reconnecting;
      state.threadData.failedPage = { before, limit };
      state.threadData.error = localConnectionInterrupted(err)
        ? (isMobileWorkbench() ? '电脑连接器暂未响应。' : 'khLink 后台引擎暂未响应，正在等待恢复。')
        : String(err?.message || err);
    } finally {
      if (before !== null && threadHistoryPreview?.view === view && threadHistoryPreview.before === before) threadHistoryPreview = null;
    }
  }

  const groupEntryOrder = (a, b) => (a.at - b.at) || ((a.order || 0) - (b.order || 0)) || String(a.id).localeCompare(String(b.id));

  // Poll only the newest page. Pages the reader opened are retained separately
  // by member, so a live update never downloads the whole history again.
  function mergeLatestGroupTimeline(groupId, next) {
    const previous = state.groupData;
    const history = state.groupHistory?.groupId === groupId ? state.groupHistory : { groupId, members: new Map(), loading: false, error: '' };
    const oldMembers = history.members;
    const keep = new Map(), members = new Map();
    for (const member of next.members || []) {
      const old = oldMembers.get(member.threadId);
      const oldest = Number.isFinite(member.oldestOrder) ? member.oldestOrder : null;
      const latest = Number.isFinite(member.latestOrder) ? member.latestOrder : null;
      const overlaps = old?.expanded && oldest !== null && Number.isFinite(old.latestOrder) && oldest <= old.latestOrder && member.hasMore;
      const page = overlaps ? { ...old, latestOrder: latest } : {
        before: oldest, latestOrder: latest, hasMore: Boolean(member.hasMore), expanded: false,
      };
      if (overlaps) keep.set(member.threadId, oldest);
      members.set(member.threadId, page);
      member.hasMore = page.hasMore;
    }
    history.members = members;
    state.groupHistory = history;
    reconcileTransferLights(groupId, next);
    if (previous?.group?.id === groupId && keep.size) {
      const incoming = new Set((next.entries || []).map(entry => entry.id));
      const older = (previous.entries || []).filter(entry => keep.has(entry.threadId) &&
        Number.isFinite(entry.order) && entry.order < keep.get(entry.threadId) && !incoming.has(entry.id));
      next.entries = [...older, ...(next.entries || [])].sort(groupEntryOrder);
    }
    restoreCachedGroupHistory(groupId, next, history);
    next.hasMore = [...members.values()].some(page => page.hasMore);
    return next;
  }

  async function loadGroupTimeline(groupId, { keepScroll = false } = {}) {
    if (state.selectedKind !== 'group' || state.selectedId !== groupId) return;
    const sequence = ++latestGroupRefresh;
    const current = () => sequence === latestGroupRefresh && state.selectedKind === 'group' && state.selectedId === groupId && currentGroup()?.id === groupId;
    try {
      const res = await readLiveHead(timelineRoute(groupId, 40), 'group', new Set((currentGroup()?.members || []).map(m => m.threadId)));
      if (!res || !current()) return;
      if (isMobileWorkbench()) { restoreWarmedHeads(); noteWarmHead('group:' + groupId, headRevision('group', groupId)); }
      rememberTimeline(groupId, { ...res, members: (res.members || []).map(member => ({ ...member })), entries: [...(res.entries || [])] });
      for (const member of res.members || []) reconcileQueue(member.threadId, member.followups);
      reconcileGroupOutbox(groupId, res.entries || [], res.members || []);
      observeGroupReplies(groupId, state.groupData, res);
      if (!isMobileWorkbench()) {
        const previous = new Map((state.groupData?.members || []).map(m => [m.threadId, m.status]));
        const threadStatusById = new Map(state.threads.map(t => [t.id, t.status]));
        for (const member of res.members || []) {
          const status = previous.get(member.threadId) ?? threadStatusById.get(member.threadId);
          rememberDesktopCompletion(
            member.threadId,
            status,
            member.status,
            isBusyStatus(status) || isWaitingStatus(status) ? Date.now() : Number(member.completedAt || member.updatedAt) || 0,
            { explicitCompletedAt: Number(member.completedAt) || 0 },
          );
        }
      }
      state.groupData = mergeLatestGroupTimeline(groupId, res);
      if (res?.group) {
        const idx = state.groups.findIndex((g) => g.id === res.group.id);
        if (idx >= 0) state.groups[idx] = res.group;
      }
      const members = res?.members || [];
      const memberIds = new Set(members.map(m => m.threadId));
      for (const target of state.groupTargets) {
        if (!memberIds.has(target)) state.groupTargets.delete(target);
      }
      for (const target of unseenReplies.keys()) {
        if (!memberIds.has(target)) unseenReplies.delete(target);
      }
      for (const m of members) {
        if (state.stopping.get(m.threadId)?.acknowledged && m.status && !isBusyStatus(m.status)) state.stopping.delete(m.threadId);
      }
      const field = document.getElementById('wb-g-composer')?.querySelector('textarea');
      if (field && field.dataset.draftKey !== draftKey()) {
        saveCurrentDraft();
        renderGroupComposer(currentGroup(), members);
        saveGroupView(currentGroup());
      }
      if (!keepScroll) requestAnimationFrame(() => { if (current() && state.streamStickBottom) scrollStreamToBottom(); });
    } catch (err) {
      if (current()) toast(`加载群组失败：${err}`);
    }
  }

  const olderPageSize = 160;
  const desktopHistoryPages = 4;
  const desktopHistoryBytes = 8 * 1024 * 1024;
  let desktopHistoryVisit;

  function useDesktopHistoryBudget(budget, rows) {
    const bytes = historySize(rows, budget.remaining);
    if (bytes > budget.remaining) return false;
    budget.remaining -= bytes;
    return true;
  }

  function historyNeedsContext(rows, threadId) {
    let messages = 0, prompts = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
      const item = rows[i];
      if (threadId && item.threadId !== threadId) continue;
      const kind = item.kind || item.type;
      if (!['userMessage', 'agentMessage', 'user', 'agent'].includes(kind)) continue;
      if (!(item.text?.trim() || item.images?.length || item.imageRefs?.length)) continue;
      messages++;
      if (kind === 'userMessage' || kind === 'user') prompts++;
      if (messages >= 24 && prompts >= 3) return false;
    }
    return true;
  }

  function desktopHistoryMembers(history) {
    if (desktopTabView()) {
      const activeId = pageMember()?.threadId;
      return [...new Set([activeId, ...history.members.keys()])].filter(id => history.members.has(id)).slice(0, 4);
    }
    if (state.groupViewMode !== 'split') return [...history.members.keys()].slice(0, 4);
    const slot = document.getElementById('wb-body-slot');
    const bounds = slot?.getBoundingClientRect();
    const focused = document.activeElement?.closest('.wb-member-window')?.dataset.sourceThread;
    const visible = bounds ? [...slot.querySelectorAll('.wb-member-window')].filter(pane => {
      const box = pane.getBoundingClientRect();
      return box.right > bounds.left && box.left < bounds.right && box.bottom > bounds.top && box.top < bounds.bottom;
    }).map(pane => pane.dataset.sourceThread) : [];
    return [...new Set([focused, ...visible, ...history.members.keys()])].filter(id => history.members.has(id)).slice(0, 4);
  }

  function prepareDesktopHistory() {
    if (!state.active || !state.selectedId || document.hidden) return;
    const owner = historyScope();
    if (!owner) return;
    const view = state.selectedKind === 'group' ? state.groupHistory : threadViewGeneration;
    if (desktopHistoryVisit?.view !== view || desktopHistoryVisit?.owner !== owner) {
      desktopHistoryVisit = { view, owner, attempted: new Set() };
    }
    const { attempted } = desktopHistoryVisit;
    if (state.selectedKind === 'thread') {
      const { items, hasMore, error } = state.threadData;
      if (attempted.has(state.selectedId) || state.threadHistoryLoading || error || !hasMore ||
          !Number.isFinite(items[0]?.order) || !historyNeedsContext(items)) return;
      attempted.add(state.selectedId);
      void loadThreadHistory(true);
    } else if (state.selectedKind === 'group' && view?.groupId === state.selectedId && !view.loading && !view.error) {
      const entries = state.groupData?.entries || [];
      const targets = desktopHistoryMembers(view).filter(id => {
        const cursor = view.members.get(id);
        return !attempted.has(id) && cursor.hasMore && Number.isFinite(cursor.before) && historyNeedsContext(entries, id);
      });
      if (!targets.length) return;
      for (const id of targets) attempted.add(id);
      void loadGroupHistory('', new Set(targets));
    }
  }

  // Use a full page for a single reader and spread the work across a merged timeline.
  function groupHistoryRoutes(groupId, cursors) {
    const count = Object.keys(cursors).length;
    const limit = [olderPageSize, 120, 80, 60][count - 1] || 40;
    const route = before => `/workbench/groups/${encodeURIComponent(groupId)}/timeline?` +
      new URLSearchParams({ limit: String(limit), detail: '1', before: JSON.stringify(before) });
    const batches = [];
    let current = Object.create(null);
    for (const [threadId, before] of Object.entries(cursors)) {
      const next = { ...current, [threadId]: before };
      if (Object.keys(current).length && route(next).length > 3500) { batches.push(current); current = Object.create(null); }
      current[threadId] = before;
    }
    if (Object.keys(current).length) batches.push(current);
    return batches.map(route);
  }

  function groupHistoryButton(threadId = '') {
    const history = state.groupHistory;
    if (!history || history.groupId !== state.selectedId) return '';
    const candidates = threadId ? [history.members.get(threadId)] : [...history.members.values()];
    if (history.autoLoading || !candidates.some(page => page?.hasMore)) return '';
    const text = history.loading ? '正在加载更早消息…' : history.error ? '加载失败，点击重试' : '加载更早消息';
    return `<button type="button" class="wb-load-more" data-action="group-load-more" data-thread-id="${esc(threadId)}" ${history.loading ? 'disabled' : ''}>${text}</button>`;
  }

  function groupHistoryCursors(history, threadId) {
    return Object.fromEntries([...history.members].filter(([id, page]) => page.hasMore && (!threadId || id === threadId))
      .map(([id, page]) => [id, page.before]));
  }

  function prepareNextHistory() {
    const mobile = root.KhMobileWorkbench;
    if (!isMobileWorkbench()) { prepareDesktopHistory(); return; }
    if (!mobile?.prepareHistory || !state.active) return;
    let routes;
    if (state.selectedKind === 'thread' && state.threadData.hasMore && !state.threadData.error) {
      const before = state.threadData.items?.[0]?.order;
      if (Number.isFinite(before)) routes = [threadItemsRoute(state.selectedId, olderPageSize, before)];
    } else if (state.selectedKind === 'group' && state.groupHistory?.groupId === state.selectedId) {
      const cursors = groupHistoryCursors(state.groupHistory, pageMember()?.threadId);
      if (Object.values(cursors).every(Number.isFinite)) routes = groupHistoryRoutes(state.selectedId, cursors);
    }
    if (routes?.length) mobile.prepareHistory(routes, () => readHistoryPages(routes));
  }

  // A page that is nearly all tool calls folds to a line or two. Opened on a
  // phone it continues with earlier messages until the screen is filled.
  async function fillShortPage() {
    const view = threadViewGeneration, kind = state.selectedKind, id = state.selectedId;
    for (let page = 0; isMobileWorkbench() && page < 2; page++) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (view !== threadViewGeneration || state.selectedId !== id || document.hidden || !document.body.classList.contains('detail')) return;
      endOpening();
      const reader = kind === 'group' ? root.KhMobileWorkbench?.groupReader?.() : document.getElementById('wb-stream');
      if (!reader?.clientHeight || reader.scrollHeight > reader.clientHeight + 8 || isStreamHeld()) break;
      const member = pageMember()?.threadId || '';
      if (kind === 'group' ? !Object.keys(groupHistoryCursors(state.groupHistory, member)).length
        : !state.threadData.hasMore || state.threadData.error) break;
      await (kind === 'group' ? loadGroupHistory(member) : loadThreadHistory());
      if (view !== threadViewGeneration) return;
      pinStreamIfStuck();
    }
    if (view === threadViewGeneration) prepareNextHistory();
  }

  // Tool calls fold into activity rows. Continue through sparse pages so one
  // pull can reach conversation messages even during long-running work.
  function sparseHistoryPage(rows) {
    let messages = 0;
    for (const row of rows) {
      if (!['userMessage', 'agentMessage', 'user', 'agent'].includes(row.kind || row.type)) continue;
      if (!(row.text?.trim() || row.images?.length || row.imageRefs?.length)) continue;
      if (++messages >= 8) return false;
    }
    return true;
  }

  async function loadGroupHistory(threadId = '', autoTargets = null) {
    endOpening();
    const groupId = state.selectedId, history = state.groupHistory;
    if (state.selectedKind !== 'group' || !groupId || !history || history.groupId !== groupId || history.loading) return;
    const olderCursors = () => {
      const cursors = groupHistoryCursors(history, threadId);
      if (!autoTargets) return cursors;
      const entries = state.groupData?.entries || [];
      return Object.fromEntries(Object.entries(cursors).filter(([id]) => autoTargets.has(id) && historyNeedsContext(entries, id)));
    };
    const cursors = olderCursors();
    if (!Object.keys(cursors).length) return;
    if (!Object.values(cursors).every(Number.isFinite)) {
      history.error = `${engineLabel()}需要更新后才能加载更早消息`;
      toast(history.error); renderStageBody(); return;
    }
    const budget = autoTargets ? { remaining: desktopHistoryBytes } : null;
    if (budget && !useDesktopHistoryBudget(budget, state.groupData?.entries || [])) return;
    history.loading = true; history.error = '';
    history.autoLoading = Boolean(autoTargets);
    for (const button of document.querySelectorAll('[data-action="group-load-more"]')) {
      button.disabled = true;
      if (autoTargets) button.hidden = true;
      else button.textContent = '正在加载更早消息…';
    }
    const owner = historyScope();
    const current = () => state.selectedKind === 'group' && state.selectedId === groupId && state.groupHistory === history &&
      (!autoTargets || historyScope() === owner);
    async function appendPage(cursors) {
      const pages = await readHistoryPages(groupHistoryRoutes(groupId, cursors), autoTargets ? undefined : saved => {
        if (!current() || saved.some(page => !page.historyPage)) return;
        history.previewEntries = saved.flatMap(page => page.entries || []).filter(entry =>
          Object.hasOwn(cursors, entry.threadId) && history.members.get(entry.threadId)?.before === cursors[entry.threadId]);
        if (history.previewEntries.length) { history.pendingPrepend = true; renderStageBody(); }
      });
      if (!current()) return;
      if (budget && !useDesktopHistoryBudget(budget, pages)) return;
      if (pages.some(page => page.historyPage !== true)) throw new Error(`请先更新${updateTargetLabel()}`);
      const added = [], accepted = new Set(), updates = [];
      for (const page of pages) for (const member of page.members || []) {
        const cursor = history.members.get(member.threadId);
        if (!cursor || cursor.before !== cursors[member.threadId]) continue;
        if (member.hasMore && (!Number.isFinite(member.oldestOrder) || member.oldestOrder >= cursor.before)) throw new Error('历史记录未能继续向前，请重试');
        updates.push({ cursor, member });
        accepted.add(member.threadId);
      }
      for (const [id, before] of Object.entries(cursors)) {
        if (history.members.get(id)?.before === before && !accepted.has(id)) throw new Error('历史记录未能完整返回，请重试');
      }
      for (const { cursor, member } of updates) {
        cursor.before = Number.isFinite(member.oldestOrder) ? member.oldestOrder : null;
        cursor.hasMore = Boolean(member.hasMore);
        cursor.expanded = true;
      }
      for (const page of pages) for (const entry of page.entries || []) if (accepted.has(entry.threadId)) added.push(entry);
      const entries = state.groupData?.entries || [];
      const known = new Set(entries.map(entry => entry.id));
      for (const entry of added) if (!known.has(entry.id)) { known.add(entry.id); entries.push(entry); }
      entries.sort(groupEntryOrder);
      if (state.groupData) {
        state.groupData.entries = entries;
        for (const member of state.groupData.members || []) member.hasMore = Boolean(history.members.get(member.threadId)?.hasMore);
        state.groupData.hasMore = [...history.members.values()].some(page => page.hasMore);
        history.pendingPrepend = !autoTargets;
      }
      delete history.previewEntries;
      return accepted.size ? added : null;
    }
    try {
      let next = cursors;
      const loaded = [];
      for (let page = 0; page < (autoTargets ? desktopHistoryPages : 8) && current() && (!autoTargets || state.active); page++) {
        const added = await appendPage(next);
        if (!added || !current()) break;
        loaded.push(...added);
        renderStageBody();
        if (!autoTargets && !sparseHistoryPage(loaded)) break;
        if (threadId && isMobileWorkbench() && pageMember()?.threadId !== threadId) break;
        next = olderCursors();
        if (!Object.keys(next).length || !Object.values(next).every(Number.isFinite)) break;
      }
    } catch (error) {
      if (!autoTargets && current()) { history.error = String(error?.message || error); toast(history.error); }
    } finally {
      delete history.previewEntries;
      history.loading = false;
      history.autoLoading = false;
      if (current()) {
        for (const button of document.querySelectorAll('[data-action="group-load-more"]')) {
          button.disabled = false;
          button.hidden = false;
          button.textContent = history.error ? '加载失败，点击重试' : '加载更早消息';
        }
        renderStageBody();
        if (!history.error) prepareNextHistory();
      }
    }
  }

  async function loadThreadHistory(automatic = false) {
    endOpening();
    const view = threadViewGeneration;
    const threadId = state.selectedId, owner = historyScope();
    let before = state.threadData.items?.[0]?.order;
    if (state.selectedKind !== 'thread' || !threadId || state.threadHistoryLoading || !state.threadData.hasMore || !Number.isFinite(before)) return;
    const budget = automatic ? { remaining: desktopHistoryBytes } : null;
    if (budget && !useDesktopHistoryBudget(budget, state.threadData.items)) return;
    state.threadHistoryLoading = true;
    state.threadHistoryAutoLoading = automatic;
    const button = document.querySelector('[data-action="load-more"]');
    if (button) {
      button.disabled = true;
      if (automatic) button.hidden = true;
      else button.textContent = '正在加载更早消息…';
    }
    try {
      for (let page = 0; page < (automatic ? desktopHistoryPages : 2); page++) {
        const added = await loadThreadItems(threadId, { before, limit: olderPageSize, keepScroll: true, historyBudget: budget });
        if (view !== threadViewGeneration || historyScope() !== owner || !added) break;
        const next = state.threadData.items?.[0]?.order;
        state.threadHistoryPrepending = !automatic;
        renderStageBody();
        if (!state.threadData.hasMore || !(next < before) ||
            !(automatic ? state.active && historyNeedsContext(state.threadData.items) : sparseHistoryPage(added))) break;
        before = next;
      }
    } finally {
      if (view === threadViewGeneration && state.selectedKind === 'thread' && state.selectedId === threadId) {
        state.threadHistoryLoading = false;
        state.threadHistoryAutoLoading = false;
        const button = document.querySelector('[data-action="load-more"]');
        if (button) { button.disabled = false; button.hidden = false; button.textContent = '加载更早消息'; }
        state.threadHistoryPrepending = !automatic;
        renderStageBody();
        if (!state.threadData.error) prepareNextHistory();
      }
    }
  }

  function holdSelectedText(node) {
    const selection = root.getSelection();
    if (!node || !selection || selection.isCollapsed || !selection.containsNode(node, true)) return false;
    stageBodyPending = true;
    return true;
  }

  function startProgressiveReveal(itemId, fullText) {
    const entry = { full: fullText, shown: Math.min(24, fullText.length), startedAt: performance.now() };
    state.revealAnimations.set(itemId, entry);
    const totalMs = Math.max(360, Math.min(1300, fullText.length * 1.4));
    const step = (now) => {
      const cur = state.revealAnimations.get(itemId);
      if (!cur) return;
      const t = Math.min(1, (now - cur.startedAt) / totalMs);
      cur.shown = Math.floor(cur.full.length * t);
      const bubble = document.querySelector(`[data-reveal-id="${CSS.escape(itemId)}"]`);
      if (holdSelectedText(bubble)) {
        state.revealAnimations.delete(itemId);
        return;
      }
      if (bubble) {
        bubble.innerHTML = Md.renderMarkdown(cur.full.slice(0, cur.shown)) + (t < 1 ? '<span class="wb-stream-cursor"></span>' : '');
        const streamEl = document.getElementById('wb-stream');
        if (shouldAutoFollowReader(streamEl)) scrollStreamToBottom();
        else if (streamEl && isStreamHeld()) unpinReader(streamEl);
      }
      if (t < 1 && bubble) {
        requestAnimationFrame(step);
      } else {
        state.revealAnimations.delete(itemId);
        if (bubble) bubble.innerHTML = Md.renderMarkdown(cur.full);
        const streamEl = document.getElementById('wb-stream');
        if (shouldAutoFollowReader(streamEl)) scrollStreamToBottom();
      }
    };
    requestAnimationFrame(step);
  }

  function isStreamHeld() {
    return streamTouchHolding || streamPointerHolding || stagePointerDown;
  }

  function unpinReader(reader) {
    if (!reader) return;
    unpinnedReaders.add(reader);
    if (reader.id === 'wb-stream') state.streamStickBottom = false;
  }

  function shouldAutoFollowReader(reader) {
    if (!reader || isStreamHeld()) return false;
    if (unpinnedReaders.has(reader)) return false;
    if (reader.id === 'wb-stream' && !state.streamStickBottom) return false;
    return isNearBottom(reader);
  }

  function scrollStreamToBottom() {
    const el = document.getElementById('wb-stream');
    if (el) el.scrollTop = el.scrollHeight;
  }

  function pinStreamIfStuck() {
    const el = document.getElementById('wb-stream');
    if (!el || isStreamHeld() || unpinnedReaders.has(el) || !state.streamStickBottom) return;
    scrollStreamToBottom();
    requestAnimationFrame(() => {
      const cur = document.getElementById('wb-stream');
      if (cur && !isStreamHeld() && !unpinnedReaders.has(cur) && state.streamStickBottom) scrollStreamToBottom();
    });
  }

  // Keep the current reader at its end as the keyboard or composer changes
  // height. A reader the user has scrolled up stays at its chosen position.
  let composerFollow = null;
  let composerResizeObserver = null;
  let composerUserScrollUntil = 0;
  let composerAdjustingScroll = false;
  function observeComposerReader() {
    if (!isMobileWorkbench() || document.activeElement?.id !== 'wb-composer-input') return;
    const reader = currentGroup() ? groupReader() : document.getElementById('wb-stream');
    if (!reader || composerFollow?.reader === reader) return;
    const key = state.selectedKind + ':' + state.selectedId + ':' + (reader.dataset.reader || 'timeline');
    const following = composerFollow?.key === key ? composerFollow.following : isNearBottom(reader);
    composerResizeObserver?.disconnect();
    composerFollow = { reader, key, following };
    if (typeof ResizeObserver === 'function') {
      composerResizeObserver ||= new ResizeObserver(() => keepComposerReaderAtEnd());
      composerResizeObserver.observe(reader);
    }
  }
  function keepComposerReaderAtEnd() {
    observeComposerReader();
    if (composerFollow?.following && composerFollow.reader.isConnected) {
      composerAdjustingScroll = true;
      composerFollow.reader.scrollTop = composerFollow.reader.scrollHeight;
      requestAnimationFrame(() => { composerAdjustingScroll = false; });
    }
    scheduleLatestAnchors();
  }

  function isNearBottom(el) {
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight <= 36;
  }

  function latestAnchorHtml() {
    return '<div class="wb-latest-anchor-slot"><button type="button" class="wb-latest-anchor" data-action="jump-latest" hidden>' +
      '<span class="wb-latest-scan" aria-hidden="true"></span><span class="wb-latest-preview"></span>' +
      '<span class="wb-latest-arrow" aria-hidden="true">' + icon('arrowDown') + '</span></button></div>';
  }

  const previewTypes = {
    reasoning: '思考', plan: '计划', commandExecution: '命令', fileChange: '变更',
    imageGeneration: '生图', imageView: '图片', agentMessage: '回复', mcpToolCall: '操作',
    webSearch: '操作', collabAgentToolCall: '操作', workflow: 'Workflow',
  };
  function activityText(type, text) {
    const label = previewTypes[type] || '处理中';
    const detail = String(text || '').trim().slice(0, 200).replace(/\s+/g, ' ');
    if (type === 'reasoning' && (!detail || /^\[\s*\]$|^\{\s*\}$/.test(detail))) return '正在思考';
    return detail ? label + ' · ' + Array.from(detail).slice(0, 18).join('') : label;
  }
  function lastTurnActivity(items, threadId) {
    let fallback;
    for (let i = (items?.length || 0) - 1; i >= 0; i--) {
      const item = items[i];
      if (threadId && item.threadId !== threadId) continue;
      if (item.type === 'userMessage' || item.kind === 'user') break;
      if (threadId && item.kind !== 'agent') continue;
      const type = threadId ? 'agentMessage' : item.type;
      if (type === 'queuedInstruction' || type === 'claudeTaskList') continue;
      const text = [item.command, item.text, item.title].find(value => typeof value === 'string' && value.trim());
      const activity = { label: activityText(type, text), at: Number(item.createdAt || item.at) || 0, order: Number(item.order) || 0 };
      if (text) return activity;
      fallback ||= activity;
    }
    return fallback;
  }
  function activityPreview(thread, grouped, turn) {
    const stream = grouped ? thread.stream : state.threadData.stream;
    if (stream?.text) return activityText('agentMessage', stream.text);
    if (stream?.reasoning) return activityText('reasoning', stream.reasoning);
    if (!grouped) return lastTurnActivity(state.threadData.items)?.label || '正在思考';
    const fromTimeline = lastTurnActivity(state.groupData?.entries, thread.threadId);
    const read = memberActivityReads.get(thread.threadId);
    const detail = read?.turn === turn && read.activity;
    if (detail && (!fromTimeline || compareActivity(detail, fromTimeline) >= 0)) return detail.label;
    return fromTimeline?.label || '正在运行';
  }
  function compareActivity(a, b) {
    // The two routes share item ordering. Some connectors omit timestamps for tool calls.
    if (a.order && b.order && a.order !== b.order) return a.order - b.order;
    return a.at - b.at;
  }

  // Group timelines intentionally omit tools. Read the small recent page only for a
  // displayed, running member with no live delta. Item events invalidate it without polling.
  const memberActivityReads = new Map();
  const memberActivityTimes = new Map();
  const legacyMemberTasks = new Map();
  function forgetMemberActivity(id) {
    clearTimeout(memberActivityReads.get(id)?.timer);
    memberActivityReads.delete(id);
  }
  function resetMemberActivity() {
    for (const id of memberActivityReads.keys()) forgetMemberActivity(id);
    memberActivityTimes.clear();
    legacyMemberTasks.clear();
  }
  function groupDetailVisible() {
    return state.active && !document.hidden && (!isMobileWorkbench() || document.body.classList.contains('detail'));
  }
  function syncMemberActivityReads(targets) {
    for (const [id, read] of memberActivityReads) {
      if (!targets.has(id) || read.groupId !== state.selectedId || read.turn !== targets.get(id)) forgetMemberActivity(id);
    }
    for (const [id, turn] of targets) {
      let read = memberActivityReads.get(id);
      if (!read) {
        read = { groupId: state.selectedId, turn, dirty: true, pending: false, next: 0 };
        memberActivityReads.set(id, read);
      }
      if (!read.dirty || read.pending || read.timer) continue;
      const wait = read.next - Date.now();
      if (wait > 0) {
        read.timer = setTimeout(() => { read.timer = null; scheduleLatestAnchors(); }, wait);
        continue;
      }
      read.pending = true;
      read.dirty = false;
      read.next = Date.now() + 2000;
      wbApi('GET', '/workbench/threads/' + encodeURIComponent(id) + '/items?limit=24')
        .then(response => {
          if (memberActivityReads.get(id) !== read || !groupDetailVisible() || currentGroup()?.id !== read.groupId) return;
          const items = response?.items || [];
          const user = items.findLast(item => item.type === 'userMessage');
          // The navigation timeline can arrive before or after this detail page.
          if (turn && user?.id && turn !== user.id && turn !== id + ':' + user.id) return;
          read.activity = lastTurnActivity(items);
          const member = state.groupData?.members?.find(m => m.threadId === id);
          if (member && member.taskList === undefined) {
            const task = arrangeTaskLists(items, [response], id).docked.get(id);
            if (task || user) {
              legacyMemberTasks.set(id, { turn, task });
              renderStageBody();
            }
          }
        })
        .catch(() => { /* The live stream and group timeline remain available. */ })
        .finally(() => {
          read.pending = false;
          if (memberActivityReads.get(id) === read) scheduleLatestAnchors();
        });
    }
  }

  // The composer and the header settle after a conversation is drawn, and a
  // shorter reader fires no scroll event. One that was at its end stays there.
  const readerHeights = new WeakMap();
  const readerSize = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
    for (const { target: reader } of entries) {
      const lost = (readerHeights.get(reader) || 0) - reader.clientHeight;
      readerHeights.set(reader, reader.clientHeight);
      if (lost <= 0 || !reader.clientHeight || isStreamHeld() || unpinnedReaders.has(reader)) continue;
      if (reader.id === 'wb-stream' && !state.streamStickBottom) continue;
      if (reader.scrollHeight - reader.scrollTop - reader.clientHeight <= lost + 4) reader.scrollTop = reader.scrollHeight;
    }
  }) : null;
  function watchReaderSize(reader) {
    if (!readerSize || !reader || readerHeights.has(reader)) return;
    readerHeights.set(reader, reader.clientHeight);
    readerSize.observe(reader);
  }

  let anchorFrame = 0;
  function scheduleLatestAnchors() {
    if (!anchorFrame) anchorFrame = requestAnimationFrame(updateLatestAnchors);
  }
  function updateLatestAnchors() {
    anchorFrame = 0;
    const group = currentGroup();
    const single = currentThread();
    const members = state.groupData?.members || group?.members || [];
    const targets = new Map();
    const turns = new Map();
    for (const entry of state.groupData?.entries || []) {
      if (entry.kind === 'user') turns.set(entry.threadId, entry.id);
    }
    const traySelector = desktopPaneView() ? '.wb-pane-tray' : group ? '#wb-g-tray' : '#wb-t-tray';
    const questions = [...document.querySelectorAll(traySelector + ' [data-q-card]')]
      .filter(card => card.querySelector('button:not(:disabled)'));
    const running = members.filter(member => isBusyStatus(member.status));
    let active = running[0];
    if (running.length > 1 && state.groupViewMode !== 'split') {
      const activityTimes = new Map(running.map(m => [m.threadId, Math.max(Number(m.stream?.updatedAt) || 0, memberActivityTimes.get(m.threadId) || 0)]));
      for (const entry of state.groupData?.entries || []) {
        if (activityTimes.has(entry.threadId) && (entry.kind === 'user' || entry.kind === 'agent')) {
          activityTimes.set(entry.threadId, Math.max(activityTimes.get(entry.threadId), Number(entry.at) || 0));
        }
      }
      for (const member of running) {
        if (activityTimes.get(member.threadId) > activityTimes.get(active.threadId)) active = member;
      }
    }
    for (const button of document.querySelectorAll('#wb-body-slot .wb-latest-anchor')) {
      const reader = button.parentElement.previousElementSibling;
      watchReaderSize(reader);
      const memberId = reader?.dataset.reader;
      const question = memberId ? questions.find(card => card.dataset.threadId === memberId) : questions[0];
      const subject = memberId ? members.find(m => m.threadId === memberId) : single || active;
      const busy = Boolean(subject && isBusyStatus(subject.status));
      const up = !isNearBottom(reader);
      const canFollow = shouldAutoFollowReader(reader);
      // The phone's single conversation keeps the question card in view above the input.
      const mode = question && single && isMobileWorkbench() && !up ? '' : question ? 'question' : busy ? 'running' : up ? 'latest' : '';
      const enteringRun = mode === 'running' && (button.hidden || button.dataset.mode !== mode);
      button.hidden = !mode || Boolean(group && unseenReplies.size);
      if (button.hidden) continue;
      button.dataset.mode = mode;
      // Account for the clearance below the last message when the overlay first appears.
      if (enteringRun && canFollow) reader.scrollTop = reader.scrollHeight;
      let preview = '';
      let label = '跳至最新内容';
      if (mode === 'running') {
        const turn = turns.get(subject.threadId) || '';
        if (group && groupDetailVisible() && (!memberId || !isMobileWorkbench() || pageMember(group)?.threadId === memberId)
            && !subject.stream?.text && !subject.stream?.reasoning) targets.set(subject.threadId, turn);
        preview = activityPreview(subject, Boolean(group), turn);
        if (group && !memberId) {
          const who = subject.name || subject.role || agentInfo(subject.backend).short;
          preview = (running.length > 1 ? running.length + ' 位运行 · ' : '') + who + ' · ' + preview;
        }
        label = '跳至最新执行内容并跟随';
      } else if (mode === 'question') {
        const source = group ? members.find(m => m.threadId === question.dataset.threadId) : single;
        label = source?.backend === 'codex' ? '回答 Codex 的问题' : '查看待回答的问题';
        preview = '等待你回答';
        button.dataset.formKey = question.dataset.formKey;
      }
      if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
      const line = button.querySelector('.wb-latest-preview');
      if (line.textContent !== preview) line.textContent = preview;
    }
    syncMemberActivityReads(targets);
  }
  function jumpLatest(button) {
    const reader = button.parentElement.previousElementSibling;
    if (!reader) return;
    if (button.dataset.mode === 'question') {
      const scope = button.closest('.wb-member-window') || document;
      const card = scope.querySelector(`[data-q-card][data-form-key="${CSS.escape(button.dataset.formKey)}"]`);
      if (card) {
        card.scrollIntoView({block: 'nearest'});
        (card.querySelector('button:not(:disabled)') || card).focus({preventScroll:true});
        return;
      }
    }
    unpinnedReaders.delete(reader);
    readerScrollUpUntil.delete(reader);
    if (reader.id === 'wb-stream') state.streamStickBottom = true;
    reader.scrollTop = reader.scrollHeight;
    scheduleLatestAnchors();
  }

  function patchLiveStreamBubble(threadId, stream) {
    const container = document.querySelector(`[data-live-stream="${CSS.escape(threadId)}"]`);
    if (!container) {
      if (stream && (stream.text || stream.reasoning)) renderStageBody();
      return;
    }
    if (holdSelectedText(container)) return;
    if (!stream || (!stream.text && !stream.reasoning)) {
      container.remove();
      return;
    }
    const streamEl = container.closest('.wb-stream, .wb-split-col-stream');
    const held = isStreamHeld();
    const stick = shouldAutoFollowReader(streamEl);
    const body = container.querySelector('.wb-live-text');
    const reason = container.querySelector('.wb-live-reason');
    if (reason) {
      reason.classList.toggle('hidden', !stream.reasoning);
      const pre = reason.querySelector('.wb-step-body');
      if (pre) pre.textContent = stream.reasoning || '';
      else if (reason.classList.contains('m-thought-text')) reason.textContent = stream.reasoning || '';
    }
    if (body) {
      const hideEmpty = (!isMobileWorkbench() || reason?.classList.contains('m-thought-text')) && !stream.text;
      body.classList.toggle('hidden', hideEmpty);
      body.innerHTML = (stream.text ? Md.renderMarkdown(stream.text) : (hideEmpty ? '' : '<span class="subtle">正在思考…</span>')) + '<span class="wb-stream-cursor"></span>';
    }
    if (!isMobileWorkbench() && !reason) {
      container.classList.toggle('hidden', !stream.text);
    }
    if (stick && streamEl) {
      streamEl.scrollTop = streamEl.scrollHeight;
      requestAnimationFrame(() => {
        if (streamEl.isConnected && shouldAutoFollowReader(streamEl)) streamEl.scrollTop = streamEl.scrollHeight;
      });
    } else if (held && streamEl) {
      unpinReader(streamEl);
    }
  }

  // ---- Filtering & Attention Helpers ----
  const RECENT_DONE_WINDOW_MS = 15 * 60 * 1000;
  const WECHAT_NEW_MS = 3 * 60 * 60 * 1000; // the red dot of the app's chat-style list (RED_DOT_MS)
  const statusLabels = { waiting: '待处理', running: '运行中', error: '运行失败', done: '已完成' };

  function desktopStatus(thread, now = Date.now()) {
    const id = thread.threadId || thread.id;
    if (isThreadMuted(id)) return '';
    if (thread.hasApproval || thread.hasQuestion || openApprovals(id, thread.approvals).length || thread.question || isWaitingStatus(thread.status)) return 'waiting';
    if (state.sending.has('thread:' + id) || isBusyStatus(thread.status)) return 'running';
    if (isErrorStatus(thread.status)) return 'error';
    if (state.finishedThreads) return state.finishedThreads.has(id) ? 'done' : '';
    const seenAt = state.readThreads.get(id) || 0;
    const recentAt = state.recentDone.get(id) || 0;
    if (recentAt > seenAt && (now - recentAt <= RECENT_DONE_WINDOW_MS) && (isDoneStatus(thread.status) || isIdleStatus(thread.status))) return 'done';
    if (isDoneStatus(thread.status) && !state.doneAcknowledged.has(id)) {
      const doneAt = Number(thread.completedAt || thread.updatedAt) || 0;
      if (doneAt > seenAt && now - doneAt <= RECENT_DONE_WINDOW_MS) return 'done';
    }
    return '';
  }

  // The phone app keeps one record of what is finished and unseen. Its lists and
  // this page read the same record, and what is opened here counts as seen there.
  function setFinishedThreads(ids) {
    if (!isMobileWorkbench() || !Array.isArray(ids)) return;
    state.finishedThreads = new Set(ids);
    renderRail();
    renderGroupStatusControls();
  }
  let viewedThreads = '';
  function reportViewedThreads(ids) {
    const next = JSON.stringify(ids.filter(Boolean));
    if (next === viewedThreads) return;
    viewedThreads = next;
    root.KhAndroid?.setViewedThreads?.(next);
  }

  function statusDotHtml(phase, pane = false) {
    const label = statusLabels[phase];
    return label ? `<span${pane ? ' data-pane-status' : ''} class="wb-pulse-dot ${phase}" role="img" aria-label="${label}" title="${label}"></span>` : '';
  }

  function isRecentlyCompleted(t, now = Date.now()) {
    if (!t || isThreadMuted(t.id) || t.hasApproval || t.hasQuestion || isBusyStatus(t.status) || isWaitingStatus(t.status) || isErrorStatus(t.status)) return false;
    if (state.selectedKind === 'thread' && state.selectedId === t.id) return false;
    if (state.finishedThreads) return state.finishedThreads.has(t.id);
    if (!isMobileWorkbench() && desktopStatus(t) !== 'done') return false;
    const seenAt = state.readThreads.get(t.id) || 0;
    const explicitAt = state.recentDone.get(t.id) || 0;
    if (explicitAt > seenAt && now - explicitAt <= RECENT_DONE_WINDOW_MS) return true;
    const updatedAt = Number(t.updatedAt) || 0;
    return updatedAt > seenAt && now - updatedAt <= RECENT_DONE_WINDOW_MS;
  }

  function isRecentError(t, now = Date.now()) {
    if (!t || isThreadMuted(t.id) || !isErrorStatus(t.status)) return false;
    const seenAt = state.readThreads.get(t.id) || 0;
    const explicitAt = state.recentDone.get(t.id) || 0;
    if (explicitAt > seenAt && now - explicitAt <= RECENT_DONE_WINDOW_MS) return true;
    const updatedAt = Number(t.updatedAt) || 0;
    return updatedAt > seenAt && now - updatedAt <= RECENT_DONE_WINDOW_MS;
  }

  function attentionCounts() {
    const now = Date.now();
    let urgentCount = state.groups.filter(g => g.pendingRelays?.length).length;
    let runningCount = state.sending.size;
    for (const t of state.threads) {
      if (isThreadMuted(t.id)) continue;
      if (t.hasApproval || t.hasQuestion || isWaitingStatus(t.status) || isRecentError(t, now)) urgentCount++;
      else if (isBusyStatus(t.status) && !state.sending.has('thread:' + t.id)) runningCount++;
    }
    return { urgentCount, runningCount };
  }

  function threadMatches(t, query) {
    const agent = agentInfo(t.backend);
    return [t.title || '未命名任务', t.cwd, t.backend, agent.name, agent.short, t.backend === 'claude' ? 'CC' : '', t.preview]
      .some(value => String(value || '').toLowerCase().includes(query));
  }

  function setRailSearch(value) {
    const scroll = document.getElementById('wb-rail-scroll');
    if (!state.search.trim() && value.trim()) state.railBeforeSearch = scroll.scrollTop;
    state.search = value;
    renderRail();
    scroll.scrollTop = value.trim() ? 0 : state.railBeforeSearch;
  }

  let railOrderScope;
  const railOrders = new Map();
  const visibleRailSections = new Map();

  function orderStorageKey(section) {
    return 'rail-order:' + JSON.stringify([state.filter, state.groupBy, section]);
  }
  const railOwner = () => isMobileWorkbench() ? root.KhMobileWorkbench.historyScope?.() : (root.khWorkbenchOwner?.() || desktopDraftScope);
  function railOrder(section) {
    const scope = railOwner();
    if (railOrderScope !== scope) { railOrders.clear(); railOrderScope = scope; }
    const key = orderStorageKey(section);
    if (!railOrders.has(key)) {
      let saved;
      try { saved = JSON.parse(draftStorage(key)); } catch { /* Ignore an outdated preference. */ }
      railOrders.set(key, Array.isArray(saved?.ids) ? saved : null);
    }
    return railOrders.get(key);
  }
  // Preserve a new conversation's natural slot. Fresh activity can still rise
  // within its band after the reader last moved a row, like the native list.
  function orderRailBand(entries, section) {
    const saved = railOrder(section);
    if (saved) {
      const rank = new Map(saved.ids.map((key, index) => [key, index]));
      const fresh = entries.filter(entry => entry.at > saved.at);
      const other = entries.filter(entry => entry.at <= saved.at);
      const known = other.filter(entry => rank.has(entry.key)).sort((a,b) => rank.get(a.key) - rank.get(b.key));
      let i = 0;
      entries = [...fresh, ...other.map(entry => rank.has(entry.key) ? known[i++] : entry)];
    }
    visibleRailSections.set(section, entries.map(entry => entry.key));
    return entries;
  }

  function moveRailRow(source, target, after) {
    if (!source || source === target || railOrderScope !== railOwner()) return false;
    const band = [...visibleRailSections].find(([,ids]) => ids.includes(source) && ids.includes(target));
    if (!band) return false;
    const [section, current] = band;
    const moved = current.filter(key => key !== source);
    moved.splice(moved.indexOf(target) + Number(Boolean(after)), 0, source);
    if (moved.every((key,i) => key === current[i])) return false;
    // Moving a search result also keeps the saved positions of filtered-out rows.
    const previous = railOrder(section)?.ids || [];
    const visible = new Set(current);
    let i = 0;
    const ids = previous.map(key => visible.has(key) ? moved[i++] : key).concat(moved.slice(i));
    const saved = {at: Date.now(), ids};
    const key = orderStorageKey(section);
    railOrders.set(key, saved);
    draftStorage(key, JSON.stringify(saved));
    renderRail();
    return true;
  }

  function syncDesktopGeneralSettingsToggle() {
    const toggle = document.getElementById('sheet-hide-grouped-toggle');
    if (toggle) toggle.checked = Boolean(state.hideGroupedThreads);
  }

  function setHideGroupedThreads(enabled, { persist = true } = {}) {
    const next = Boolean(enabled);
    state.hideGroupedThreads = next;
    if (persist) {
      try { localStorage.setItem('khlink.workbench.hideGroupedThreads', next ? '1' : '0'); } catch {}
    }
    syncDesktopGeneralSettingsToggle();
    renderRail();
    return next;
  }

  function mountDesktopGeneralSettings() {
    if (isMobileWorkbench()) return;
    const card = document.querySelector('#settings-general .settings-card');
    if (!card) return;
    let toggle = document.getElementById('sheet-hide-grouped-toggle');
    if (!toggle) {
      card.insertAdjacentHTML('beforeend',
        '<label class="settings-row">' +
          '<span class="settings-copy"><strong>隐藏已入群的单独对话</strong>' +
            '<small id="settings-hide-grouped-help">已加入协作群组的对话不再单独显示在对话列表中，仅在对应群组内查看。</small></span>' +
          '<span class="switch"><input id="sheet-hide-grouped-toggle" type="checkbox" role="switch" aria-label="隐藏已入群的单独对话" aria-describedby="settings-hide-grouped-help"><span></span></span>' +
        '</label>'
      );
      toggle = document.getElementById('sheet-hide-grouped-toggle');
      toggle?.addEventListener('change', (e) => {
        setHideGroupedThreads(e.target.checked);
      });
    }
    if (toggle) toggle.checked = Boolean(state.hideGroupedThreads);
  }

  function rowPinned(t) { return state.pendingPins.get(t.id) ?? Boolean(t.pinned); }

  function railCollections() {
    const query = state.search.trim().toLowerCase();
    const now = Date.now();
    const threadIndex = new Map(state.threads.map(t => [t.id, t]));
    const groupedThreadIds = state.hideGroupedThreads
      ? new Set(state.groups.filter(g => !g.archived).flatMap(g => (g.members || []).map(m => m.threadId).filter(Boolean)))
      : null;
    const visibleThreads = groupedThreadIds?.size
      ? state.threads.filter(t => !groupedThreadIds.has(t.id))
      : state.threads;
    const threads = query ? visibleThreads.filter(t => threadMatches(t, query)) : visibleThreads;
    const groups = query ? state.groups.filter(g =>
      [g.name, g.goal, g.docRoot, ...(g.members || []).flatMap(m => {
        const t = threadIndex.get(m.threadId);
        const backend = m.backend || t?.backend;
        return [m.name, m.role, m.roleNote, m.title, backend, agentInfo(backend).name, backend === 'claude' ? 'CC' : '', t?.title, t?.cwd];
      })].some(value => String(value || '').toLowerCase().includes(query))) : state.groups;
    const sendingAt = new Map();
    for (const key of state.sending) {
      const pending = state.outbox.get(key)?.at(-1);
      if (!pending) continue;
      const listKey = pending.groupId ? 'group:' + pending.groupId : key;
      sendingAt.set(listKey, Math.max(sendingAt.get(listKey) || 0, pending.createdAt || 0));
    }
    const busyThread = t => state.sending.has('thread:' + t.id) || t.hasApproval || t.hasQuestion ||
      isBusyStatus(t.status) || isWaitingStatus(t.status);
    const groupStates = new Map(groups.map(g => {
      const members = (g.members || []).map(m => threadIndex.get(m.threadId) || m);
      const status = g.pendingRelays?.length ? '待确认' : sendingAt.has('group:' + g.id) ? '正在发送' :
        members.some(t => t.hasApproval || t.hasQuestion || isWaitingStatus(t.status)) ? '成员待处理' :
        members.some(busyThread) ? '成员运行中' : '';
      return [g.id, status];
    }));
    const busyGroup = g => Boolean(groupStates.get(g.id));
    const attentionThread = t => isThreadMuted(t.id)
      ? state.sending.has('thread:' + t.id)
      : (busyThread(t) || isRecentError(t, now) || isRecentlyCompleted(t, now));
    const activeThreads = threads.filter(attentionThread);
    const activeGroups = groups.filter(busyGroup);
    return {
      allCount: threads.length + groups.length, groupCount: groups.length,
      attentionCount: activeThreads.length + activeGroups.length,
      urgent: activeThreads.some(t => !isThreadMuted(t.id) && (t.hasApproval || t.hasQuestion || isWaitingStatus(t.status) || isRecentError(t, now))) ||
        activeGroups.some(g => g.pendingRelays?.length || (g.members || []).some(m => {
          const t = threadIndex.get(m.threadId) || m;
          return !isThreadMuted(m.threadId) && (t.hasApproval || t.hasQuestion || isWaitingStatus(t.status));
        })),
      threads: state.filter === 'groups' ? [] : state.filter === 'attention' ? activeThreads : threads,
      groups: state.filter === 'attention' ? activeGroups : groups,
      busyThread, attentionThread, busyGroup, groupStates, sendingAt,
    };
  }

  // ---- Rendering ----
  function renderAll() {
    mountDesktopGeneralSettings();
    const rootEl = document.getElementById('workbench-view');
    const sidebarRailHost = document.getElementById('wb-sidebar-rail');
    if (!rootEl) return;
    if (!rootEl.dataset.initialized) {
      rootEl.dataset.initialized = '1';
      const mobile = isMobileWorkbench();
      const railMarkup =
        `<div class="wb-rail-top">` +
          `<div class="wb-search-wrap">` +
            `<input id="wb-search" class="wb-search" type="text" role="searchbox" aria-label="搜索会话" enterkeyhint="search" placeholder="${mobile ? '搜索会话或协作群' : '搜索会话、项目、智能体…'}" autocomplete="off">` +
            `<button id="wb-search-clear" type="button" class="wb-search-clear hidden" data-action="clear-search" aria-label="清空搜索">×</button>` +
            (mobile ? '<button id="mobile-search-done" type="button">取消</button>' : '') +
          `</div>` +
          (mobile ? '' : `<div class="wb-quick-actions">` +
            `<button type="button" class="wb-primary" data-action="open-new-task">${icon('plus')}新任务</button>` +
            `<button type="button" class="wb-ghost" data-action="open-group-plan">AI 建群</button><button type="button" class="wb-ghost" data-action="open-new-group">手动建群</button>` +

          `</div>`) +
          `<div class="wb-filter-bar">` +
            `<div class="wb-tabs" id="wb-filter-tabs" role="group" aria-label="列表筛选"></div>` +
            `<select id="wb-groupby" class="wb-groupby" aria-label="会话分组方式" title="会话分组方式">` +
              `<option value="time">按时间</option>` +
              `<option value="project">按项目</option>` +
              `<option value="agent">按智能体</option>` +
            `</select>` +
          `</div>` +
        `</div>` +
        `<div id="wb-rail-scroll" class="wb-rail-scroll"></div>`;
      if (sidebarRailHost) {
        sidebarRailHost.innerHTML = `<div class="wb-rail">${railMarkup}</div>`;
        rootEl.innerHTML =
          `<section id="wb-stage" class="wb-stage" aria-live="polite"></section>` +
          `<div id="wb-modal-root"></div>`;
        bindShellListeners(sidebarRailHost);
        document.getElementById('sidebar-kbd')?.addEventListener('click', () => {
          ensureWorkbenchVisible();
          state.paletteQuery = '';
          state.paletteIndex = 0;
          state.modal = { type: 'palette' };
          renderModal();
        });
      } else {
        rootEl.innerHTML =
          `<aside class="wb-rail" aria-label="聚合会话列表">${railMarkup}</aside>` +
          `<section id="wb-stage" class="wb-stage" aria-live="polite"></section>` +
          `<div id="wb-modal-root"></div>`;
      }
      bindShellListeners(rootEl);
    }
    renderRail();
    renderStage();
    renderModal();
  }

  function renderRail() {
    if (isMobileWorkbench() && document.body.classList.contains('detail')) return;
    if (railPointerDown || desktopRailDragging) { railRenderPending = true; return; }
    scheduleHeadWarming();
    const tabsEl = document.getElementById('wb-filter-tabs');
    const scrollEl = document.getElementById('wb-rail-scroll');
    if (!tabsEl || !scrollEl) return;

    const collection = railCollections();
    const { threads, groups, busyThread, attentionThread, busyGroup, groupStates, sendingAt } = collection;
    const tabsMarkup = [
      { id: 'all', label: '全部', count: collection.allCount },
      { id: 'attention', label: '动态', count: collection.attentionCount, alert: collection.urgent },
      { id: 'groups', label: '协作群', count: collection.groupCount },
    ].map((tab) =>
      `<button type="button" class="wb-tab ${state.filter === tab.id ? 'is-active' : ''}" data-action="set-filter" data-filter="${tab.id}" aria-pressed="${state.filter === tab.id}">` +
        `${tab.label}${tab.count ? `<span class="wb-tab-count ${tab.alert ? 'alert' : ''}">${tab.count}</span>` : ''}` +
      `</button>`
    ).join('');

    if (tabsEl.innerHTML !== tabsMarkup) {
      const focusedFilter = tabsEl.contains(document.activeElement) ? document.activeElement.dataset.filter : null;
      tabsEl.innerHTML = tabsMarkup;
      if (focusedFilter) tabsEl.querySelector(`[data-filter="${CSS.escape(focusedFilter)}"]`)?.focus({ preventScroll: true });
    }

    const gbEl = document.getElementById('wb-groupby');
    if (gbEl) gbEl.value = state.groupBy;
    const clearBtn = document.getElementById('wb-search-clear');
    if (clearBtn) clearBtn.classList.toggle('hidden', !state.search);

    if (state.loadingError && !state.loaded && !state.groups.length && !state.threads.length) {
      const errHtml = isMobileWorkbench() ? '' :
        `<div class="wb-status-note">正在启动 khLink 内置后台引擎…<br><small>${esc(state.loadingError)}</small>` +
        `<div style="margin-top:8px"><button type="button" class="wb-btn-mini" data-action="reload-bootstrap">立即重试</button></div></div>`;
      if (scrollEl.railMarkup !== errHtml) { scrollEl.innerHTML = errHtml; scrollEl.railMarkup = errHtml; }
      return;
    }

    if (!state.loaded && !groups.length && !threads.length) {
      const mobileStatus = document.getElementById('mobile-status');
      const loadHtml = mobileStatus && !mobileStatus.hidden ? '' : '<div class="wb-status-note" role="status">正在加载会话列表…</div>';
      if (scrollEl.railMarkup !== loadHtml) { scrollEl.innerHTML = loadHtml; scrollEl.railMarkup = loadHtml; }
      return;
    }
    const parts = [];

    const now = Date.now();
    const at = (kind, row) => Math.max(Number(row.updatedAt) || 0, sendingAt.get(kind + ':' + row.id) || 0);
    const titleCollator = typeof Intl !== 'undefined' && Intl.Collator
      ? new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
      : null;
    const entryTitle = (e) => e.kind === 'group'
      ? (String(e.row.name || '').trim() || '未命名协作群')
      : (String(e.row.title || '').trim() || '未命名任务');
    const desktopTimeBucketRank = (ts) => {
      const n = Number(ts) || 0;
      if (!n) return Number.MAX_SAFE_INTEGER;
      const diff = Math.max(0, now - n);
      if (diff < 60_000) return 0;                                   // 刚刚
      if (diff < 3600_000) return Math.floor(diff / 60_000);         // 1..59 分钟前
      if (diff < 86_400_000) return 60 + Math.floor(diff / 3600_000); // 1..23 小时前
      if (diff < 7 * 86_400_000) return 100 + Math.floor(diff / 86_400_000); // 1..6 天前
      return 200;                                                    // >= 7 天前
    };
    const compareEntryTime = (a, b) => {
      if (isMobileWorkbench()) {
        // The phone's rows show the clock minute: rows of the same minute, and
        // everything still working, keep their title order instead of trading
        // places with each update (2026-12-25, at the owner's request).
        const minute = e => e.active ? Number.MAX_SAFE_INTEGER : Math.floor(e.at / 60_000);
        if (minute(a) !== minute(b)) return minute(b) - minute(a);
      } else {
        const ra = desktopTimeBucketRank(a.at);
        const rb = desktopTimeBucketRank(b.at);
        if (ra !== rb) return ra - rb;
        if (ra >= 200 && b.at !== a.at) return b.at - a.at;
      }
      const ta = entryTitle(a), tb = entryTitle(b);
      const cmp = titleCollator ? titleCollator.compare(ta, tb) : ta.localeCompare(tb, 'zh-CN');
      if (cmp !== 0) return cmp;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    };
    visibleRailSections.clear();
    const entry = (kind, row, attention, active = attention) => ({kind, row, key: kind + ':' + row.id, at: at(kind, row), busy: attention, active, pinned: kind === 'group' ? row.pinned : rowPinned(row)});
    const groupEntries = groups.map(g => entry('group', g, busyGroup(g), busyGroup(g)));
    const threadEntries = threads.map(t => entry('thread', t, attentionThread(t), busyThread(t)));
    const renderEntry = (e, section) => e.kind === 'thread' ? renderThreadRow(e.row, section, now) : renderGroupRow(e.row, groupStates.get(e.row.id), section, now);
    function rowsInBands(list, prefix) {
      const output = [];
      const usePinOrder = prefix.startsWith('agent:');
      for (const priority of ['live','pinned','recent']) {
        const section = prefix + ':' + priority;
        const subset = list.filter(e => (e.busy ? 'live' : e.pinned ? 'pinned' : 'recent') === priority)
          .sort((a, b) => {
            if (priority === 'live' && a.active !== b.active) return a.active ? -1 : 1;
            if (priority === 'pinned' && usePinOrder) {
              const rank = e => e.row.pinOrder >= 0 ? e.row.pinOrder : Number.MAX_SAFE_INTEGER;
              if (rank(a) !== rank(b)) return rank(a) - rank(b);
            }
            return compareEntryTime(a, b);
          });
        for (const e of orderRailBand(subset, section)) output.push({ ...e, section });
      }
      return output;
    }
    function renderBucket(rows, key, initialLimit) {
      const limit = state.bucketLimits.get(key) || initialLimit;
      const html = rows.slice(0, limit).map(e => renderEntry(e, e.section)).join('');
      if (rows.length <= limit) return html;
      return html + `<button type="button" class="wb-btn-mini wb-bucket-more" data-action="more-bucket" data-bucket="${esc(key)}" data-limit="${limit}">显示更多会话（还有 ${rows.length - limit} 条）</button>`;
    }
    const mixed = state.filter !== 'groups' && state.groupBy === 'time';
    if (groups.length && !mixed) {
      parts.push(`<div class="wb-section-head"><span>协作群</span><span class="wb-meta">${groups.length}</span></div>`);
      const sortedGroups = rowsInBands(groupEntries, 'groups');
      for (const e of sortedGroups) parts.push(renderEntry(e, e.section));
    } else if (state.filter === 'groups') {
      parts.push(`<div class="wb-status-note" role="status">${state.search.trim() ? '没有匹配的协作群。' : isMobileWorkbench() ? '还没有协作群。点「新建」创建协作群。' : '还没有协作群。可以用 AI 建群，也可以手动选择会话。'}</div>`);
    }

    if (state.filter !== 'groups') {
      if (mixed && (threads.length || groups.length)) {
        // Whatever is running or waiting for you rises to the top of 置顶, groups included.
        const entries = rowsInBands([...threadEntries, ...groupEntries], 'time');
        const live = entries.filter(e => e.busy);
        const pinned = entries.filter(e => !e.busy && e.pinned);
        const rows = entries.filter(e => !e.busy && !e.pinned);
        if (live.length || pinned.length) {
          const hasCustomPinOrder = Boolean(railOrder('time:pinned'));
          parts.push(
            `<div class="wb-section-head is-time">` +
              `<span>置顶</span>` +
              `<span class="wb-meta">${live.length + pinned.length}</span>` +
              (hasCustomPinOrder ? `<button type="button" class="wb-section-reset" data-action="reset-pin-order" title="按最新时间重新排序置顶区">按时间排</button>` : '') +
            `</div>`
          );
          parts.push(live.map(e => renderEntry(e,e.section)).join(''));
          parts.push(renderBucket(pinned, 'time:pinned', 8));
        }
        if (rows.length) parts.push(`<div class="wb-section-head is-time"><span>最近</span><span class="wb-meta">${rows.length}</span></div>`);
        const recentLimit = Math.max(20, state.railLimit - live.length);
        parts.push(rows.slice(0, recentLimit).map(e => renderEntry(e,e.section)).join(''));
        if (rows.length > recentLimit) {
          parts.push(`<button type="button" class="wb-btn-mini" style="width:100%;margin-top:6px;" data-action="more-threads">显示更多会话（还有 ${rows.length - recentLimit} 条）</button>`);
        }
      } else if (!threads.length) {
        if (!groups.length) {
          const text = state.search.trim() ? '没有匹配的会话或协作群。' : state.filter === 'attention' ? '当前没有会话动态。' : '暂无会话记录。';
          parts.push(`<div class="wb-status-note" role="status">${text}</div>`);
        }
      } else if (state.groupBy === 'project') {
        const buckets = new Map();
        for (const t of threads) {
          const key = Md.projectLabel(t.cwd);
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push(t);
        }
        const projectLimit = state.bucketLimits.get('projects') || 30;
        for (const [proj, list] of [...buckets].slice(0, projectLimit)) {
          const closed = state.closedProjects.has(proj) && !state.search.trim();
          const sampleCwd = list.find((t) => t.cwd)?.cwd || '';
          parts.push(
            `<details class="wb-agent-bucket wb-project-bucket" data-project="${esc(proj)}"${closed ? '' : ' open'}>` +
              `<summary class="wb-section-head wb-bucket-head"${sampleCwd ? ` title="${esc(sampleCwd)}"` : ''}>` +
                `<span class="wb-bucket-name"><span class="wb-bucket-chevron" aria-hidden="true">${icon('chevronDown')}</span><span class="wb-bucket-label">${esc(proj)}</span></span>` +
                `<span class="wb-meta">${list.length}</span>` +
              `</summary>` +
              renderBucket(rowsInBands(list.map(t => entry('thread', t, attentionThread(t), busyThread(t))), 'project:' + proj), 'project:' + proj, 15) +
            `</details>`
          );
        }
        if (buckets.size > projectLimit) {
          parts.push(`<button type="button" class="wb-btn-mini wb-bucket-more" data-action="more-bucket" data-bucket="projects" data-limit="${projectLimit}">显示更多项目（还有 ${buckets.size - projectLimit} 个）</button>`);
        }
      } else {
        // Group ALL threads by backend so every agent (including Pi, Hermes, DeepSeek)
        // is always visible instead of being cut off by the global top-80 time slice.
        const buckets = new Map();
        for (const id of Object.keys(AGENTS)) buckets.set(id, []);
        for (const t of threads) {
          const key = t.backend || 'codex';
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push(t);
        }
        for (const [backend, list] of buckets) {
          if (!list.length) continue;
          const closed = state.closedAgents.has(backend) && !state.search.trim();
          parts.push(
            `<details class="wb-agent-bucket" data-backend="${esc(backend)}"${closed ? '' : ' open'}>` +
              `<summary class="wb-section-head wb-bucket-head">` +
                `<span class="wb-bucket-name"><span class="wb-bucket-chevron" aria-hidden="true">${icon('chevronDown')}</span>${agentLogo(backend, 'is-xs')}<span class="wb-bucket-label">${esc(agentInfo(backend).name)}</span></span>` +
                `<span class="wb-meta">${list.length}</span>` +
              `</summary>` +
              renderBucket(rowsInBands(list.map(t => entry('thread', t, attentionThread(t), busyThread(t))), 'agent:' + backend), 'agent:' + backend, 40) +
            `</details>`
          );
        }
      }
    }

    if (state.filter === 'groups' && state.groupListActions) parts.push('<button type="button" class="wb-btn-mini wb-bucket-more" data-action="archived-groups">已归档协作群</button>');
    const nextRailHtml = parts.join('');
    if (scrollEl.railMarkup !== nextRailHtml) {
      const focus = document.activeElement;
      const focusedRow = scrollEl.contains(focus) ? focus.closest('.wb-thread-row, .wb-group-card') : null;
      syncRailScroll(scrollEl, nextRailHtml);
      if (focusedRow && !focusedRow.isConnected) {
        const nextRow = scrollEl.querySelector(`[data-action="${focusedRow.dataset.action}"][data-id="${CSS.escape(focusedRow.dataset.id)}"]`);
        const nextFocus = focus === focusedRow ? nextRow : nextRow?.querySelector(`[data-action="${CSS.escape(focus.dataset.action || '')}"]`);
        nextFocus?.focus({preventScroll: true});
      }
    }
    if (usesDesktopRailTopology()) mountDesktopRailTopology();
    emitChromeContext();
  }

  function railAttrs(kind, row, section) {
    return `data-rail-key="${esc(kind + ':' + row.id)}" data-rail-section="${esc(section)}" data-pinned="${kind === 'thread' ? rowPinned(row) : Boolean(row.pinned)}" data-archived="${Boolean(row.archived)}"${isMobileWorkbench() ? '' : ' draggable="true"'}`;
  }
  function renderGroupRow(g, status, section, now = Date.now()) {
    const selected = state.selectedKind === 'group' && state.selectedId === g.id;
    const pendingRelays = g.pendingRelays?.length || 0;
    const members = (selected && state.groupData?.group?.id === g.id && state.groupData?.members?.length)
      ? state.groupData.members
      : (g.members || []).map((m) => {
          const live = state.threads.find((t) => t.id === m.threadId);
          return live ? { ...m, status: live.status || m.status, updatedAt: live.updatedAt ?? m.updatedAt, completedAt: live.completedAt ?? m.completedAt, hasApproval: live.hasApproval, hasQuestion: live.hasQuestion } : m;
        });
    const modeInfo = MODES.find((x) => x.id === groupMode(g)) || MODES[0];
    const dots = members.slice(0, 6).map((m) =>
      agentLogo(m.backend, 'is-tiny')
    ).join('');
    if (isWechat()) {
      // A WeChat group picture: its members' photos in a small grid.
      const faces = members.slice(0, 9);
      return (
        `<div ${railAttrs('group', g, section)} class="wb-group-card wx-row ${g.pinned ? 'is-pinned' : ''} ${selected ? 'is-selected' : ''}" role="button" tabindex="0" data-action="select-group" data-id="${esc(g.id)}">` +
          `<span class="wx-row-av"><span class="wx-grid n${Math.min(faces.length, 9)}">${faces.map((m) => sessionAvatar(m.threadId)).join('')}</span>${pendingRelays ? `<span class="wx-badge">${pendingRelays}</span>` : ''}</span>` +
          `<span class="wx-row-main">` +
            `<span class="wx-row-line"><span class="wb-row-title">${esc(g.name)}(${members.length})</span><span class="wx-row-time">${esc(wxListTime(g.updatedAt))}</span></span>` +
            `<span class="wx-row-line wx-row-sub">${groupEmblem(g, members)}<span class="wx-row-text">${pendingRelays ? `<span class="wx-alert">[${pendingRelays} 条待确认]</span> ` : status ? esc(status) + ' · ' : ''}${esc(modeInfo.label)}</span></span>` +
          `</span>` +
        `</div>`
      );
    }
    if (isMobileWorkbench()) {
      return (
        `<div ${railAttrs('group', g, section)} class="wb-group-card ${g.pinned ? 'is-pinned' : ''} ${selected ? 'is-selected' : ''}" role="button" tabindex="0" data-action="select-group" data-id="${esc(g.id)}">` +
          `<div class="wb-row-top">` +
            `<span class="m-group-badge">${groupEmblem(g, members)}</span>` +
            `<span class="wb-row-title">${esc(g.name)}</span>` +
            (status ? `<span class="wb-relay-pill">${pendingRelays ? pendingRelays + ' 待确认' : esc(status)}</span>` : '') +
          `</div>` +
          `<div class="wb-row-sub">` +
            `<span class="wb-member-dots">${dots}<span>${esc(modeInfo.label)} · ${members.length} 位</span></span>` +
            `<span class="wb-row-time">${esc(mobileTime(g.updatedAt))}</span>` +
          `</div>` +
        `</div>`
      );
    }
    const busyMembers = members.filter(m => desktopStatus(m) === 'running');
    const waitMembers = members.filter(m => desktopStatus(m) === 'waiting');
    const completedCount = members.filter(m => desktopStatus(m) === 'done').length;
    const chips = members.slice(0, 4).map((m) => {
      const phase = desktopStatus(m);
      const stateCls = phase === 'waiting' ? 'is-waiting' : phase === 'running' ? 'is-busy' : '';
      return `<span class="wb-group-member-chip ${stateCls}" data-thread-id="${esc(m.threadId)}" title="${esc(memberLabel(m))}">${agentLogo(m.backend, 'is-tiny')}<span>${esc(memberLabel(m))}</span>${statusDotHtml(phase)}</span>`;
    }).join('') + (members.length > 4 ? `<span class="wb-group-member-chip is-more">+${members.length - 4}</span>` : '');
    const briefLine = String(g.brief || '').trim().split(/\r?\n/)[0] || '';
    let summaryHtml = '';
    if (pendingRelays) {
      summaryHtml = `<span class="wb-relay-pill">${pendingRelays} 条待确认</span>`;
    } else if (waitMembers.length) {
      summaryHtml = `<span class="wb-group-live-pill is-waiting"><i class="wb-pulse-dot waiting" aria-hidden="true"></i>待处理：${esc(waitMembers.slice(0, 2).map(memberLabel).join('、'))}</span>`;
    } else if (busyMembers.length) {
      summaryHtml = `<span class="wb-group-live-pill"><i class="wb-pulse-dot running" aria-hidden="true"></i>运行中：${esc(busyMembers.slice(0, 2).map(memberLabel).join('、'))}${busyMembers.length > 2 ? ` 等 ${busyMembers.length} 位` : ''}</span>`;
    } else if (status) {
      summaryHtml = `<span class="wb-relay-pill">${esc(status)}</span>`;
    } else if (completedCount) {
      summaryHtml = `<span class="wb-attn-chip is-done">${statusDotHtml('done')}${completedCount === members.length ? '全部完成' : `已完成 ${completedCount}/${members.length}`}</span>`;
    } else {
      summaryHtml = `<span class="wb-group-summary-text">${esc(briefLine || modeInfo.desc)}</span>`;
    }
    const countLabel = busyMembers.length ? `活跃 ${busyMembers.length}/${members.length}` : `${members.length} 位成员`;
    return (
      `<div ${railAttrs('group', g, section)} class="wb-group-card is-desktop-card ${g.pinned ? 'is-pinned' : ''} ${selected ? 'is-selected is-topo-open' : ''}" role="button" tabindex="0" data-action="select-group" data-id="${esc(g.id)}">` +
        `<div class="wb-group-card-head">` +
          `<span class="m-group-badge">${groupEmblem(g, members)}</span>` +
          `<span class="wb-row-title" title="${esc(g.name)}">${esc(g.name)}</span>` +
          `<span class="wb-group-mode-tag">${esc(modeInfo.label)}</span>` +
          `<span class="wb-row-time">${esc(Md.relativeTime(g.updatedAt, now))}</span>` +
          `<span class="wb-group-chevron" aria-hidden="true">${icon('chevronDown')}</span>` +
        `</div>` +
        `<div class="wb-group-card-members">${chips || '<span class="wb-group-summary-text">暂无成员</span>'}</div>` +
        `<div class="wb-group-card-meta">` +
          `<div class="wb-group-card-status">${summaryHtml}</div>` +
          `<span class="wb-group-card-count">${esc(countLabel)}</span>` +
        `</div>` +
        `<div class="wb-rail-topo-shell" aria-hidden="${selected ? 'false' : 'true'}">` +
          `<div class="wb-rail-topo-shell-inner">` +
            (selected ? (
              `<div class="wb-rail-topo-wrap" data-group-id="${esc(g.id)}" draggable="false">` +
                `<div class="wb-rail-topo-bar">` +
                  `<span class="wb-rail-topo-label">协作拓扑</span>` +
                  `<span class="wb-rail-topo-hint">点击节点切换窗口</span>` +
                `</div>` +
                `<div class="wb-rail-topo-slot" id="wb-rail-topo-slot" data-group-id="${esc(g.id)}"></div>` +
              `</div>`
            ) : '') +
          `</div>` +
        `</div>` +
      `</div>`
    );

  }

  function renderThreadRow(t, section, now = Date.now()) {
    const info = agentInfo(t.backend);
    const selected = state.selectedKind === 'thread' && state.selectedId === t.id;
    const muted = isThreadMuted(t.id);
    const sending = state.sending.has('thread:' + t.id);
    const busy = sending || isBusyStatus(t.status);
    const wait = !muted && (t.hasApproval || t.hasQuestion || isWaitingStatus(t.status));
    const err = !muted && (isRecentError(t) || (isErrorStatus(t.status) && selected && Date.now() - (Number(t.updatedAt) || 0) <= RECENT_DONE_WINDOW_MS));
    const done = !muted && !busy && !wait && !err && (isMobileWorkbench() ? isRecentlyCompleted(t) : desktopStatus(t) === 'done');
    const dotCls = wait ? 'waiting' : err ? 'error' : (!muted && busy) ? 'running' : done ? 'done' : '';
    const title = t.title?.trim() || '未命名任务';
    const statusText = wait ? (t.hasApproval ? '待审批' : t.hasQuestion ? '待回答' : '等待处理') : err ? '运行失败' : sending ? '正在发送' : busy ? '运行中' : done ? (isMobileWorkbench() ? '刚完成' : '已完成') : '';
    const dot = dotCls ? `<span class="wb-pulse-dot ${dotCls}" role="img" aria-label="${statusText}" title="${statusText}"></span>` : '';
    const mutedBadge = muted ? `<span class="wb-muted-badge" role="img" aria-label="已关闭更新提醒" title="已关闭更新提醒">${icon('bellOff')}</span>` : '';
    if (isWechat()) {
      // A chat-list row: photo, title and time, then a gray line; pinned rows are shaded.
      return (
        `<div ${railAttrs('thread', t, section)} class="wb-thread-row wx-row ${rowPinned(t) && !dotCls ? 'is-pinned' : ''} ${selected ? 'is-selected' : ''} ${muted ? 'is-muted' : ''}" role="button" tabindex="0" data-action="select-thread" data-id="${esc(t.id)}">` +
          `<span class="wx-row-av">${sessionAvatar(t.id)}${wait ? '<span class="wx-badge">1</span>' : done && now - (Number(t.updatedAt) || 0) < WECHAT_NEW_MS ? '<span class="wx-new"></span>' : ''}</span>` +
          `<span class="wx-row-main">` +
            `<span class="wx-row-line"><span class="wb-row-title">${esc(title)}</span><span class="wx-row-time">${sending ? '发送中' : esc(wxListTime(t.updatedAt))}</span></span>` +
            `<span class="wx-row-line wx-row-sub">${dot}<span class="wx-row-text">${esc(info.short)} · ${esc(Md.projectLabel(t.cwd))}</span>${mutedBadge}</span>` +
          `</span>` +
        `</div>`
      );
    }
    const mobile = isMobileWorkbench();
    return (
      `<div ${railAttrs('thread', t, section)} class="wb-thread-row ${selected ? 'is-selected' : ''} ${muted ? 'is-muted' : ''}" data-row-status="${dotCls}" role="button" tabindex="0" data-action="select-thread" data-id="${esc(t.id)}">` +
        `<div class="wb-row-top">` +
          agentLogo(t.backend) +
          `<span class="wb-row-title" title="${esc(title)}">${esc(title)}</span>` +
          mutedBadge +
          dot +
        `</div>` +
        `<div class="wb-row-sub">` +
          `<span class="wb-row-cwd" title="${esc(t.cwd || '')}">${esc(info.short)} · ${esc(Md.projectLabel(t.cwd))}</span>` +
          `<span class="wb-row-time">${sending ? '正在发送' : esc(mobile ? mobileTime(t.updatedAt) : Md.relativeTime(t.updatedAt, now))}</span>` +
        `</div>` +
        (mobile ? (
          `<div class="wb-row-actions">` +
            `<button type="button" class="wb-icon-btn" data-action="add-to-group" data-id="${esc(t.id)}" title="加入协作群">群</button>` +
            `<button type="button" class="wb-icon-btn" data-action="toggle-pin" data-id="${esc(t.id)}" title="${state.pendingPins.has(t.id) ? '正在同步置顶状态' : rowPinned(t) ? '取消置顶' : '置顶'}" ${state.pendingPins.has(t.id) ? 'disabled aria-busy="true"' : ''}>${icon('pin')}</button>` +
            `<button type="button" class="wb-icon-btn" data-action="archive-thread" data-id="${esc(t.id)}" title="归档会话">归</button>` +
          `</div>`
        ) : '') +
      `</div>`
    );
  }

  function renderStage() {
    try { renderStageInner(); } catch (err) {
      console.error(err);
      toast(`界面出错：${err?.message || err}`);
    }
  }

  function renderStageInner() {
    const stageEl = document.getElementById('wb-stage');
    if (!stageEl) return;
    if (!desktopPaneView()) root.KhPaneLayout?.unmount();
    // Keep what is typed but not sent: the textarea knows whose draft it holds.
    const typed = document.getElementById('wb-composer-input');
    if (typed?.dataset.draftKey) writeDraft(typed.dataset.draftKey, typed.value);

    if (!(state.selectedKind === 'group' && currentGroup())) delete stageEl.dataset.groupId;
    if (state.selectedKind === 'thread' && currentThread()) {
      renderSingleThreadStage(stageEl, currentThread());
    } else if (state.selectedKind === 'group' && currentGroup()) {
      renderGroupStage(stageEl, currentGroup());
    } else {
      renderEmptyStage(stageEl);
    }
    hydrateVisibleImages(stageEl);
    observeComposerReader();
    scheduleLatestAnchors();
    root.KhDesktopConversation?.sync(stageEl);
    emitChromeContext();
  }

  function renderStageHeaderOnly() {
    if (state.selectedKind === 'thread' && currentThread()) {
      const head = document.getElementById('wb-stage-head');
      if (head) replaceOuterIfChanged(head, buildSingleThreadHeader(currentThread()));
    }
  }

  function renderStageBody() {
    if (stagePointerDown || streamTouchHolding) { stageBodyPending = true; return; }
    const streamWrap = document.getElementById('wb-body-slot');
    if (!streamWrap) { renderStage(); return; }
    const stream = document.getElementById('wb-stream');
    const stick = currentGroup()
      ? shouldAutoFollowReader(stream)
      : !state.threadHistoryPrepending && !isStreamHeld() && (stream ? shouldAutoFollowReader(stream) : state.streamStickBottom);
    const prevTop = stream ? stream.scrollTop : 0;
    const viewportTop = stream?.getBoundingClientRect().top || 0;
    const anchor = stream && !stick && state.selectedKind === 'thread' ?
      Array.from(stream.children).find(node => node.dataset.historyKey?.startsWith('item:') && node.getBoundingClientRect().bottom > viewportTop) : null;
    const anchorTop = anchor?.getBoundingClientRect().top;
    const priorHeight = state.threadHistoryPrepending ? stream?.scrollHeight : null;
    if (state.selectedKind === 'thread' && currentThread()) {
      const t = currentThread();
      renderThreadStream(stream, t);
      updateQuestionTray(document.getElementById('wb-t-tray'), buildInteractTray(t));
    } else if (state.selectedKind === 'group' && currentGroup()) {
      renderGroupBodyInto(streamWrap, currentGroup());
      syncReplyNotice(state.selectedId);
      updateQuestionTray(document.getElementById('wb-g-tray'), buildGroupInteractTray(state.groupData?.members || []));
    }
    updateQueueStrip();
    const nextStream = document.getElementById('wb-stream');
    if (nextStream && state.selectedKind !== 'group') {
      if (stick) {
        nextStream.scrollTop = nextStream.scrollHeight;
        requestAnimationFrame(() => { if (nextStream.isConnected && shouldAutoFollowReader(nextStream)) nextStream.scrollTop = nextStream.scrollHeight; });
      } else if (anchor?.isConnected) {
        nextStream.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
      } else if (priorHeight != null) {
        nextStream.scrollTop = prevTop + nextStream.scrollHeight - priorHeight;
      } else {
        nextStream.scrollTop = prevTop;
      }
      state.threadHistoryPrepending = false;
    }
    renderComposerControls();
    hydrateVisibleImages(streamWrap);
    observeComposerReader();
    scheduleLatestAnchors();
    const stage = document.getElementById('wb-stage');
    if (stage) root.KhDesktopConversation?.sync(stage);
  }

  function renderEmptyStage(stageEl) {
    const installedNames = state.backends.filter((b) => b.installed).map((b) => b.name).join(' · ') || 'Codex · Claude Code · 反重力';
    stageEl.innerHTML =
      `<div class="wb-empty-stage">` +
        `<div class="wb-empty-card">` +
          `<h2>khLink 聚合对话工作台</h2>` +
          `<p>在一个窗口里统一调度 ${esc(installedNames)}。<br>Codex 默认后台静默直驱，Claude Code 默认前台联动并在操作后自动最小化；还能把跨智能体会话拉进同一个协作群分配角色。</p>` +
          `<div class="wb-empty-actions">` +
            `<button type="button" class="primary" data-action="open-new-task">＋ 发起新任务</button>` +
            `<button type="button" class="secondary" data-action="open-group-plan">AI 建群</button><button type="button" class="secondary" data-action="open-new-group">手动创建协作群</button>` +

            `<button type="button" class="secondary" data-action="open-palette">Ctrl+K 快速跳转</button>` +
          `</div>` +
        `</div>` +
      `</div>`;
  }

  // ---- Single Thread Stage ----
  function buildSingleThreadHeader(t) {
    const info = agentInfo(t.backend);
    const drv = driverLabel(t.backend, t.id);
    const driverControl = t.backend === 'codex' && state.prefs.codexThreadModes
      ? `<button type="button" class="wb-mode-badge wb-driver-select ${drv.fg ? 'fg' : ''}" data-action="choose-codex-driver" aria-label="设置此对话的运行方式，当前${esc(drv.text)}" title="设置此对话的运行方式">${esc(drv.fg ? '前台运行' : drv.text)} ${icon('chevronDown')}</button>`
      : `<span class="wb-mode-badge ${drv.fg ? 'fg' : ''}">${esc(drv.text)}</span>`;
    const busy = isBusyStatus(t.status);
    const muted = isThreadMuted(t.id);
    const mutedBadge = muted
      ? `<span class="wb-muted-badge" role="img" aria-label="已关闭更新提醒" title="已关闭更新提醒">${icon('bellOff')}</span>`
      : '';
    const stageActions = isMobileWorkbench() ? '' : (
      `<div class="wb-stage-actions">` +
        `<button type="button" class="wb-icon-btn" data-action="thread-more-menu" data-id="${esc(t.id)}" aria-label="对话更多选项" title="更多选项">${icon('more')}</button>` +
      `</div>`
    );

    return (
      `<header id="wb-stage-head" class="wb-stage-head">` +
        `<div class="wb-stage-title-block">` +
          `<div class="wb-stage-title-row">` +
            `<span class="wb-agent-tag ${info.cls}">${agentLogo(t.backend, 'is-xs')}${esc(info.name)}</span>` +
            driverControl +
            (isMobileWorkbench() ? statusDotHtml(busy && !muted ? 'running' : '') : statusDotHtml(desktopStatus(t))) +
            `<h2 class="wb-stage-title" title="${esc(t.title)}">${esc(t.title)}</h2>` +
            mutedBadge +
          `</div>` +
          `<div class="wb-stage-meta">` +
            (t.cwd ? `<button type="button" class="wb-workdir-btn" data-action="open-folder" data-path="${esc(t.cwd)}" title="点击打开目录：${esc(t.cwd)}">${icon('folder')}${esc(t.cwd)}</button>` : '') +
          `</div>` +
        `</div>` +
        stageActions +
      `</header>`
    );
  }

  const WRENCH = '<svg class="wb-i" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M22.7 19 13.6 9.9c.9-2.3.4-5-1.5-6.9-2-2-5-2.4-7.4-1.3L9 6 6 9 1.6 4.7C.4 7.1.9 10.1 2.9 12.1c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.5-.4.5-1.1.1-1.4z"/></svg>';
  // Consecutive tool steps (commands, tool calls, file edits, thinking) fold
  // into one summary line, like Claude's "Ran 2 commands, edited a file";
  // clicking it shows the steps. Replies, errors and plans stay visible.
  const VISIBLE_TYPES = new Set(['userMessage', 'agentMessage', 'turnError', 'turnTiming', 'hidden', 'plan', 'claudeTaskList', 'claudeWrapUp', 'modelReroute']);
  const isStepItem = (it) => it && !VISIBLE_TYPES.has(it.type);

  function stepFilesOf(it) {
    const files = new Set();
    for (const f of it.files || []) { const p = typeof f === 'string' ? f : f?.path; if (p) files.add(p); }
    for (const line of String(it.text || '').split('\n')) {
      const m = /^(?:修改|新建|删除|新增|重命名|移动|创建|编辑)\s+(.+)$/.exec(line.trim());
      if (m) files.add(m[1].trim());
    }
    return files.size || 1;
  }

  const processKinds = {
    commandExecution: 'command', collabAgentToolCall: 'collaboration', fileChange: 'file',
    reasoning: 'reasoning', toolImages: 'image', imageView: 'image', imageGeneration: 'image', contextCompaction: 'compaction',
  };
  const processIcons = { command: 'terminal', collaboration: 'network', file: 'file',
    reasoning: 'message', image: 'image', compaction: 'rows', tool: 'sliders' };

  function commandPreview(item) {
    // Old connectors put command and output in a single text field. Only show
    // recognizable command lines here, never an arbitrary first output line.
    const line = String(item.command || item.text || '').trim().split(/\r?\n/, 1)[0];
    if (/secret|token|password|passwd|credential|authorization|bearer|api[_-]?key|private[_ -]?key|\.env\b|(?:^|\W)(?:sk[-_]|gh[pousr]_)[\w-]{12}|:\/\/[^\s]+@|[A-Za-z0-9+/=_-]{40,}/i.test(line)) return '';
    if (!/^(?:Get-[A-Za-z]+|Select-(?:Object|String)|Test-Path|Set-Location|rg|git|npm|pnpm|yarn|cargo|node|python3?|pytest|go|ls|pwd|cd|cat|find|adb|gradlew?)(?=[\s;|&]|$)/i.test(line)) return '';
    return line.length > 88 ? line.slice(0, 87) + '…' : line;
  }

  function collabView(item) {
    const meta = item.collaboration || {};
    const action = String(meta.action || String(item.text || '').split(/\r?\n/, 1)[0].replace(/^协作[：:]\s*/, '')).trim();
    const members = Array.isArray(meta.members) ? meta.members : [];
    const names = [...new Set(members.map(m => m?.name).filter(s => typeof s === 'string' && s.trim()))];
    const total = Math.max(Number(meta.memberCount) || 0, members.length);
    const target = total > 1 ? `${total} 个智能体` : names[0] || '智能体';
    const complete = total > 0 && members.length === total && members.every(m => /^(?:completed|done|finished)$/i.test(m.status));
    const actions = {
      spawn: '启动', spawn_agent: '启动', send_message: '发送消息给', send_input: '发送消息给',
      followup_task: '追加任务给', resume_agent: '继续', close_agent: '关闭', interrupt_agent: '中断',
      wait: '等待', wait_agent: '等待', wait_agents: '等待', list_agents: '查看',
    };
    if (action === 'members') return {label: target + (complete ? ' 已完成' : ' 参与协作'), names};
    const label = complete && /^(?:wait|wait_agent|wait_agents)$/.test(action) ? target + ' 已完成' :
      actions[action] ? actions[action] + (/^[\x00-\x7F]/.test(target) ? ' ' : '') + target : '智能体协作';
    return { label, names };
  }

  function toolProgressLabel(item) {
    if (typeof item.progressLabel === 'string') return item.progressLabel.trim().slice(0, 100);
    const lines = String(item.text || '').split(/\r?\n/);
    if (/update_running_summary\b/.test(lines[0]) && lines[1] && !/^[\[{]/.test(lines[1])) return lines[1].trim().slice(0, 100);
    return '';
  }

  function processLabel(kind, items, running) {
    const first = items[0], n = items.length;
    if (kind === 'command') {
      const preview = n === 1 && commandPreview(first);
      if (preview) return (running ? '正在运行 ' : '已运行 ') + preview;
      return n > 1 ? `运行了 ${n} 条命令` : running ? '正在运行命令' : '运行了命令';
    }
    if (kind === 'collaboration') return collabView(first).label;
    if (kind === 'file') return '编辑了 ' + items.reduce((sum, it) => sum + (it.fileCount || stepFilesOf(it)), 0) + ' 个文件';
    if (kind === 'reasoning') return running ? '正在思考' : '思考过程';
    if (kind === 'compaction') return '上下文已压缩';
    if (kind === 'image') return first.type === 'imageGeneration' ? '生成了图片' : '查看了图片';
    if (first.type === 'webSearch') return '搜索了网页';
    return toolProgressLabel(first) || (n > 1 ? `使用了 ${n} 次工具` : '调用了工具');
  }

  function processDetail(item, thread) {
    if (processKinds[item.type] === 'image') return renderItemHtml(item, thread);
    const body = item.output || item.detail || item.text || (item.files || []).map(f => f.path || f).join('\n');
    const title = item.command || item.title;
    const text = [title, body].filter((s, i, a) => s && a.indexOf(s) === i).join('\n\n');
    const members = item.type === 'collabAgentToolCall' ? collabView(item).names : [];
    return (text ? `<div class="wb-step-body">${esc(text)}</div>` : '') +
      (members.length ? `<div class="wb-step-body">${esc(members.join('、'))}</div>` : '');
  }

  // Match the Android ActivityGroupBlock. Some transcripts store a command
  // and its output as separate records, but they describe one operation.
  const activityLabels = new Map(Object.entries({
    reasoning: '次思考', plan: '项计划', commandExecution: '条命令', fileChange: '次文件变更',
    mcpToolCall: '次 MCP 调用', webSearch: '次网页搜索', imageView: '次图片查看',
    imageGeneration: '次图片生成', collabAgentToolCall: '个协作任务', error: '条错误',
    dynamicToolCall: '次工具调用', other: '项其他操作',
  }));
  const activityStatuses = { failed: '运行失败', running: '运行中', partial: '部分失败', cancelled: '已停止', declined: '已拒绝', completed: '运行完成' };

  function mobileActivityStatus(run, live) {
    const statuses = run.map(item => item.status || (['turnError', 'error'].includes(item.type) ? 'failed' : '')).filter(Boolean);
    // Turned down on an approval card: neither an error nor done.
    const declined = status => /declin/i.test(status);
    const failed = status => /fail|error/i.test(status) && !declined(status);
    if (failed(statuses.at(-1))) return 'failed';
    if (live || statuses.some(s => isBusyStatus(s) || s === 'in_progress')) return 'running';
    if (statuses.some(failed)) return 'partial';
    if (statuses.some(declined)) return 'declined';
    if (statuses.some(s => /cancel|abort|interrupt/i.test(s))) return 'cancelled';
    return statuses.length ? 'completed' : '';
  }

  // Same wording as the phone's conversation page (knownTurnError in Models.kt).
  function knownTurnError(text) {
    const model = /The '([^']+)' model is not supported when using Codex/i.exec(text || '');
    if (model) return `当前 ChatGPT 账号不能用 ${model[1]}，请在模型设置里换一个`;
    return /you['’]ve hit your usage limit|usage limit (?:has been )?reached/i.test(text || '') ? 'Codex 额度已用完，恢复后再发' : '';
  }

  function mobileStepGroup(run, t, live) {
    const entries = [];
    const counts = new Map();
    for (const item of run) {
      const previous = entries.at(-1);
      if (previous?.item.type === 'commandExecution' && item.type === 'commandExecution' &&
          /^\s*(?:Script (?:completed|running)|Command (?:completed|failed))/i.test(item.text || '')) {
        previous.outputs.push(item);
        continue;
      }
      entries.push({ item, outputs: [] });
      const type = item.type === 'toolImages' ? 'imageView' : item.type === 'turnError' ? 'error' : item.type;
      const label = activityLabels.has(type) ? type : 'other';
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    const status = mobileActivityStatus(run, live);
    const reason = status === 'running' ? '' : knownTurnError(run.findLast(item => item.type === 'turnError')?.text);
    const summary = reason ? esc(reason) : Array.from(activityLabels).filter(([type]) => counts.has(type))
      .map(([type, label]) => counts.get(type) + ' ' + label).join(' · ');
    const textClass = 'wb-steps-text' + (reason ? ' is-reason' : '');
    const chev = '<span class="wb-steps-chev" aria-hidden="true">' + icon('chevronRight') + '</span>';
    const codex = document.documentElement.dataset.skin === 'codex';
    let heading;
    if (codex) {
      const title = status === 'running' ? '正在处理' : status === 'failed' ? '运行错误' : status === 'declined' ? '已拒绝' : '执行过程';
      heading = `<span class="${textClass}">${title} · ${summary}</span>${chev}`;
    } else {
      const title = counts.has('error') ? '运行错误' : counts.has('reasoning') || counts.has('plan') ? '思考与操作' : `执行了 ${entries.length} 项操作`;
      const badgeIcon = status === 'completed' ? icon('check') : ['failed', 'partial'].includes(status) ? icon('alert') : '';
      const badge = status && !reason ? `<span class="m-process-status" data-status="${status}" title="${activityStatuses[status]}">${badgeIcon}<span>${activityStatuses[status]}</span></span>` : '';
      heading = `${chev}<span class="m-process-icon">${WRENCH}</span><span class="m-process-lines"><strong>${title}</strong><span class="${textClass}">${summary}</span></span>${badge}`;
    }
    const key = JSON.stringify([t.id, run[0].id]);
    const body = entries.map(({ item, outputs }) => {
      if (!outputs.length) return renderItemHtml(item, t);
      const text = item.output || item.detail || item.text || '';
      const output = [text, ...outputs.map(o => o.output || o.detail || o.text)].filter(Boolean).join('\n\n');
      return renderItemHtml({ ...item, output }, t);
    }).join('');
    return `<details class="wb-steps m-process" data-status="${status}" data-steps-key="${esc(key)}" ${state.openSteps.has(key) ? 'open' : ''}><summary>${heading}</summary><div class="wb-steps-body">${body}</div></details>`;
  }

  function renderStepGroup(run, t, live) {
    if (isMobileWorkbench()) return mobileStepGroup(run, t, live);
    const rows = [];
    for (const item of run) {
      const kind = Object.hasOwn(processKinds, item.type) ? processKinds[item.type] : 'tool';
      const previous = rows.at(-1);
      if (kind === 'command' && previous?.kind === kind &&
          /^\s*(?:Script (?:completed|running)|Command (?:completed|failed))/i.test(item.text || '')) {
        previous.detail.push(item);
        continue;
      }
      const label = processLabel(kind, [item], false);
      // Preserve changing activity and distinct command previews in order.
      // Repeated waits, empty shell calls and adjacent edits can share a row.
      const identity = kind === 'collaboration' ? JSON.stringify([label, item.collaboration?.members || []]) : label;
      if (previous?.kind === kind && (kind === 'command' || previous.identity === identity)) {
        previous.items.push(item);
        previous.detail.push(item);
      } else rows.push({ kind, identity, items: [item], detail: [item] });
    }
    const markup = rows.map(({kind, items, detail}, index) => {
      const first = items[0], last = items.at(-1);
      const key = 'process:' + JSON.stringify([t.id, first.id]);
      const failed = detail.some(it => /^(failed|error)$/i.test(it.status));
      const running = live && index === rows.length - 1 && (!last.status || isBusyStatus(last.status));
      const label = processLabel(kind, items, running) + (failed ? ' · 失败' : detail.some(it => /declin/i.test(it.status)) ? ' · 已拒绝' : '');
      const members = kind === 'collaboration' && Array.isArray(first.collaboration?.members) ? first.collaboration.members : [];
      const icons = members.length ? '<span class="wb-process-members" aria-hidden="true">' + members.slice(0, 4)
        .map(() => '<span class="wb-process-member">' + icon('network') + '</span>').join('') + '</span>' : '';
      return `<details class="wb-steps wb-process-record${failed ? ' has-failed' : ''}${running ? ' is-live' : ''}" data-process-kind="${kind}" data-steps-key="${esc(key)}"${state.openSteps.has(key) ? ' open' : ''}>` +
        `<summary><span class="wb-process-icon" aria-hidden="true">${icons || icon(processIcons[kind])}</span><span class="wb-steps-text">${esc(label)}</span><span class="wb-steps-chev" aria-hidden="true">${icon('chevronRight')}</span></summary>` +
        `<div class="wb-steps-body">${detail.map(it => processDetail(it, t)).join('')}</div></details>`;
    });
    if (markup.length < 2) return markup[0] || '';
    const commands = rows.filter(row => row.kind === 'command').reduce((sum, row) => sum + row.items.length, 0);
    const files = rows.filter(row => row.kind === 'file').reduce((sum, row) => sum + row.items.reduce((n, item) => n + stepFilesOf(item), 0), 0);
    const others = rows.filter(row => row.kind !== 'command' && row.kind !== 'file').reduce((sum, row) => sum + row.items.length, 0);
    const failed = run.some(item => /^(failed|error)$/i.test(item.status));
    const last = rows.at(-1).items.at(-1);
    const running = live && (!last.status || isBusyStatus(last.status));
    const label = [running ? '正在处理' : '执行过程', commands && `${commands} 条命令`, files && `${files} 个文件`,
      others && `${others} 项其他操作`, failed && '含失败项'].filter(Boolean).join(' · ');
    const key = 'activity:' + JSON.stringify([t.id, run[0].id]);
    return `<details class="wb-steps wb-process-log${failed ? ' has-failed' : ''}${running ? ' is-live' : ''}" data-steps-key="${esc(key)}"${state.openSteps.has(key) ? ' open' : ''}>` +
      `<summary><span class="wb-process-icon" aria-hidden="true">${icon('terminal')}</span><span class="wb-steps-text">${esc(label)}</span><span class="wb-steps-chev" aria-hidden="true">${icon('chevronRight')}</span></summary>` +
      '<div class="wb-process-log-body">' + markup.join('') + '</div></details>';
  }

  function nextStepData(item) {
    const step = item?.nextStep || item?.raw?.nextStep;
    if (!step || typeof step !== 'object') return null;
    const text = (key, max) => typeof step[key] === 'string' ? step[key].trim().slice(0, max) : '';
    const actions = (Array.isArray(step.actions) ? step.actions : []).slice(0, 8).flatMap(action => {
      if (!action || typeof action !== 'object') return [];
      const label = typeof action.label === 'string' ? action.label.trim().slice(0, 100) : '';
      const message = Object.hasOwn(action, 'message') ? action.message : label;
      return label && typeof message === 'string' && message.trim() && message.length <= 16000 ? [{ label, message }] : [];
    });
    const recap = text('recap', 16000), ask = text('ask', 4000), title = text('title', 100);
    return recap || ask || actions.length ? { recap, ask, title, actions, blocked: step.blocked === true } : null;
  }

  // Fallback for an older connector: never make a card actionable after a
  // later user turn or new work, even if its old snapshot is still visible.
  function deriveNextSteps(items) {
    const found = [];
    for (let i = items.length - 1; i >= 0; i--) {
      const entry = items[i];
      const item = entry.kind === 'nextStep' || entry.kind === 'activity' || entry.kind === 'taskList' ? entry.item : entry;
      const type = item?.type || (entry.kind === 'agent' ? 'agentMessage' : entry.kind === 'user' ? 'userMessage' : '');
      if (type === 'claudeWrapUp') {
        const step = nextStepData(item);
        if (item.status === 'completed' && step && (step.ask || step.actions.length || step.blocked)) found.push(item);
      } else if (!['agentMessage', 'reasoning', 'hidden', 'contextCompaction', 'claudeTaskList'].includes(type)) break;
    }
    return found.reverse();
  }

  function activeNextSteps(threadId) {
    if (currentThread()?.id === threadId) {
      return Array.isArray(state.threadData.nextSteps) ? state.threadData.nextSteps : deriveNextSteps(state.threadData.items || []);
    }
    const member = state.groupData?.members?.find(m => m.threadId === threadId);
    if (Array.isArray(member?.nextSteps)) return member.nextSteps;
    return deriveNextSteps((state.groupData?.entries || []).filter(e => e.threadId === threadId));
  }

  function nextStepKey(threadId, itemId) { return JSON.stringify([threadId, itemId]); }
  function hasComposerDraft(threadId) {
    if (threadId && desktopPaneView()) {
      const key = memberDraftKey(state.selectedId, threadId);
      return Boolean(readDraft(key).trim() || currentAttachments(key).length);
    }
    return Boolean(document.getElementById('wb-composer-input')?.value.trim() || currentAttachments().length);
  }
  function syncNextStepDraft() {
    const draft = hasComposerDraft();
    if (!isMobileWorkbench()) {
      document.querySelector('#wb-stage .wb-composer-box')?.classList.toggle('has-draft', draft);
    } else {
      root.KhMobileWorkbench?.syncComposer?.();
    }
    for (const card of document.querySelectorAll('.wb-next-step[data-can-reply="1"]')) {
      const held = desktopPaneView() ? hasComposerDraft(card.closest('[data-source-thread]')?.dataset.sourceThread) : draft;
      card.querySelectorAll('[data-action="answer-next-step"]').forEach(button => { button.disabled = held || button.dataset.locked === '1'; });
      const hint = card.querySelector('.wb-next-hint');
      if (hint) hint.textContent = held ? '下方有未发送的草稿，请先处理后再点选。' : hint.dataset.defaultText;
    }
  }

  function nextStepCard(item, thread, role = '') {
    const step = nextStepData(item);
    const threadId = thread.threadId || thread.id;
    const key = nextStepKey(threadId, item.id);
    const reply = state.nextStepReplies.get(key);
    const pending = [...state.outbox.entries()].some(([k, rows]) => rows.some(m => !m.error &&
      (k === 'thread:' + threadId || m.groupId && m.targets?.includes(threadId))));
    const active = activeNextSteps(threadId).some(card => card.id === item.id) &&
      !isBusyStatus(thread.status) && !isWaitingStatus(thread.status) && !pending && !reply?.submitted && !reply?.uncertain;
    const recapOnly = step && !step.ask && !step.actions.length && !step.blocked;
    const title = recapOnly ? 'Claude 本轮总结' : step?.title || (active ? 'Claude 等你回复' : 'Claude 的下一步');
    const draft = hasComposerDraft(threadId), locked = !active || Boolean(reply?.sending);
    const actions = (step?.actions || []).map((action, index) =>
      `<button type="button" class="wb-next-action" data-action="answer-next-step" data-thread-id="${esc(threadId)}" data-item-id="${esc(item.id)}" data-index="${index}" data-locked="${locked ? '1' : '0'}" ${locked || draft ? 'disabled' : ''}>${esc(action.label)}</button>`).join('');
    const defaultHint = step?.actions.length ? '点选选项会直接发送，也可在下方输入反馈后发送。' : '可在下方输入回复，再点发送。';
    return `<section class="wb-next-step${active ? ' is-active' : ''}" data-next-step="${esc(key)}" data-can-reply="${active ? '1' : '0'}">` +
      `<div class="wb-next-title">${role ? `${esc(role)} · ` : ''}${esc(title)}</div>` +
      (step?.recap ? `<div class="wb-next-recap">${esc(step.recap)}</div>` : '') +
      (step?.ask ? `<div class="wb-next-ask">${esc(step.ask)}</div>` : '') +
      (!step && item.text ? `<div class="wb-next-ask">${esc(item.text)}</div>` : '') +
      (actions ? `<div class="wb-next-actions">${actions}</div>` : '') +
      (active ? `<div class="wb-next-hint" data-default-text="${esc(defaultHint)}">${esc(draft ? '下方有未发送的草稿，请先处理后再点选。' : defaultHint)}</div>` :
        item.status === 'failed' ? '<div class="wb-next-hint">卡片未显示成功，可在输入框继续对话。</div>' : '') +
      (reply?.message ? `<div class="wb-next-hint" role="status">${esc(reply.message)}</div>` : '') + '</section>';
  }

  function arrangeNextStepCards(entries, sources, singleId = '') {
    const held = new Map(), output = [];
    const ids = new Map(sources.map(source => {
      const id = singleId || source.threadId;
      return [id, new Set(activeNextSteps(id).map(card => card.id))];
    }));
    for (const entry of entries) {
      const id = singleId || entry.threadId;
      const item = singleId ? entry : entry.kind === 'nextStep' ? entry.item : null;
      if (item?.type === 'claudeWrapUp' && ids.get(id)?.has(item.id)) {
        const group = held.get(id) || { cards: [], at: output.length };
        group.cards.push(entry); held.set(id, group);
      } else {
        output.push(entry);
        if (held.has(id)) held.get(id).at = output.length;
      }
    }
    const insert = new Map();
    for (const {cards, at} of held.values()) insert.set(at, [...(insert.get(at) || []), ...cards]);
    const result = [];
    for (let i = 0; i <= output.length; i++) {
      if (insert.has(i)) result.push(...insert.get(i));
      if (i < output.length) result.push(output[i]);
    }
    return result;
  }

  /** The message list with each run of steps folded into one line. */
  function historyRows(items, t) {
    const out = [];
    let run = [];
    const mobile = isMobileWorkbench();
    let activeGroup = null;
    const busy = isBusyStatus(t.status);
    const flush = (isLast) => {
      if (!run.length) return;
      if (busy && (mobile || isLast)) activeGroup = run;
      out.push(['steps:' + run[0].id, run]);
      run = [];
    };
    const mark = isWechat() ? wxTimeMarks() : null;
    for (const it of items) {
      if (it.type === 'queuedInstruction') continue;
      let step = isStepItem(it) && !(mobile && it.type === 'codexQuestion');
      if (it.type === 'agentMessage' && !it.text?.trim() && !it.images?.length && !it.imageRefs?.length) continue;
      if (it.type === 'reasoning' || it.type === 'plan') {
        const structured = it.type === 'plan' && extractTaskListSteps(it).length > 0;
        const text = String(it.text || '').trim();
        if (!structured && (!text || text === '[]' || text === '{}' || (it.type === 'plan' && text === 'AskUserQuestion'))) continue;
        step = !structured && !(mobile && it.type === 'reasoning' && t.backend === 'claude');
      } else if (mobile && it.type === 'turnError') step = true;
      if (step) run.push(it);
      else {
        const html = renderItemHtml(it, t);
        if (!html) continue;
        flush(false);
        if (it.type === 'userMessage') activeGroup = null;
        const dated = it.type === 'userMessage' || it.type === 'agentMessage' || (it.type === 'reasoning' && t.backend === 'claude');
        const time = mark && html && dated ? mark(it.createdAt) : '';
        if (time) out.push(['time:' + it.id, time]);
        out.push(['item:' + it.id, html]);
      }
    }
    flush(true);
    return out.map(([key, value]) => [key, Array.isArray(value) ? renderStepGroup(value, t, value === activeGroup) : value]);
  }

  // The phone's task list, drawn as the native ClaudeTaskListCard: a progress
  // ring (a check when done), 「任务清单 3/5」, the current step, a chevron;
  // on the computer open while the turn runs, folded afterwards.
  const TASK_ICONS = {
    done: '<svg class="m-task-svg" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-1.4 14.2-4.3-4.3 1.4-1.4 2.9 2.9 6.1-6.1 1.4 1.4-7.5 7.5Z"/></svg>',
    error: '<svg class="m-task-svg" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 15h-2v-2h2v2Zm0-4h-2V7h2v6Z"/></svg>',
    todo: '<svg class="m-task-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/></svg>',
    skip: '<svg class="m-task-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M7 7l10 10M17 7 7 17"/></svg>',
    current: '<svg class="m-task-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none"/></svg>',
  };
  function taskCard(item, t, running = false, showRole = false) {
    const steps = extractTaskListSteps(item);
    if (!steps.length) return '';
    const threadId = t.threadId || t.id;
    const title = item.type === 'plan' ? '执行计划' : '任务清单';
    const doneCount = steps.filter(s => s.status === 'completed').length;
    const failed = steps.some((s) => s.status === 'failed');
    const finished = steps.every(s => s.status === 'completed' || s.status === 'skipped');
    const curIndex = steps.findIndex((s) => s.status === 'in_progress');
    const cur = curIndex >= 0 ? steps[curIndex] : null;
    const key = 'task:' + JSON.stringify([threadId, item.id, running]);
    // The phone keeps the list folded until it is tapped (2026-12-25).
    const open = running && !isMobileWorkbench() ? !state.openSteps.has('closed:' + key) : state.openSteps.has(key);
    const result = failed && !running ? '有步骤失败' : finished ? '全部完成' : '';
    const summary = cur ? `第${curIndex + 1}步 · ${cur.content}` : result;
    const openSummary = running && cur ? `正在执行第 ${curIndex + 1} 步` : result;
    const summaryCls = cur && running ? 'is-run' : failed && !running ? 'is-fail' : finished ? 'is-done' : '';
    const pct = steps.length ? doneCount / steps.length : 0;
    const ring = finished ? `<span class="m-task-head-ico is-done">${TASK_ICONS.done}</span>`
      : failed && !running ? `<span class="m-task-head-ico is-fail">${TASK_ICONS.error}</span>`
      : `<span class="m-task-head-ico"><svg class="m-task-ring" viewBox="0 0 20 20"><circle cx="10" cy="10" r="7.5" class="m-task-ring-track"/><circle cx="10" cy="10" r="7.5" class="m-task-ring-fill" style="stroke-dasharray:${(47.1 * pct).toFixed(1)} 47.1"/></svg></span>`;
    return (
      `<details class="m-task ${running ? 'is-running' : ''} ${failed ? 'has-failed' : ''}" data-steps-key="${esc(key)}" data-task-thread="${esc(threadId)}" ${open ? 'open' : ''}>` +
        `<summary>${ring}<strong>${esc(showRole && t.role ? memberLabel(t) + ' · ' + title : title)}</strong><span class="m-task-count">${doneCount}/${steps.length}</span>` +
          `<span class="m-task-summary ${summaryCls}"><span class="m-task-closed-summary">${esc(summary)}</span><span class="m-task-open-summary">${esc(openSummary)}</span></span><span class="m-task-chev">${icon('chevronDown')}</span></summary>` +
        `<ul class="m-task-steps">` +
          steps.map((s) => {
            const st = s.status || 'pending';
            const mark = st === 'completed' ? TASK_ICONS.done : st === 'failed' ? TASK_ICONS.error : st === 'skipped' ? TASK_ICONS.skip
              : st === 'in_progress' ? (running ? '<span class="m-task-pulse"></span>' : TASK_ICONS.current) : TASK_ICONS.todo;
            return `<li class="is-${esc(st)}"><span class="m-task-mark">${mark}</span><span class="m-task-text">${esc(s.content)}</span>${st === 'in_progress' ? `<span class="m-task-now">${running ? '进行中' : '当前'}</span>` : ''}</li>`;
          }).join('') +
        `</ul>` +
      `</details>`
    );
  }

  /** Extract structured steps from Claude/Antigravity/Codex task list & plan items. */
  function extractTaskListSteps(item) {
    const rawList = item?.taskList?.steps || item?.raw?.taskList?.steps || item?.plan?.steps || item?.raw?.plan?.steps || item?.raw?.steps || item?.raw?.todos;
    if (Array.isArray(rawList) && rawList.length) {
      return rawList.map((s) => {
        if (typeof s === 'string') return { content: s, status: 'pending' };
        const stRaw = String(s?.status || '').toLowerCase();
        const status = /done|complete/.test(stRaw) ? 'completed'
          : /progress|running|active/.test(stRaw) ? 'in_progress'
          : /fail|error/.test(stRaw) ? 'failed'
          : /skip|cancel/.test(stRaw) ? 'skipped' : 'pending';
        return { content: String(s?.content || s?.title || s?.step || s?.text || '').trim(), status };
      }).filter((s) => s.content);
    }
    const text = String(item?.text || '').trim();
    if (!text) return [];
    const parsed = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || /^任务清单\s*\d+\/\d+/.test(line)) continue;
      const m = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line) || /^([✓✔☑▶●◉○☐×✗–])\s+(.+)$/.exec(line);
      if (m) {
        const sym = m[1];
        const status = /[✓✔☑xX]/.test(sym) ? 'completed' : /[▶●◉]/.test(sym) ? 'in_progress' : /[×✗]/.test(sym) ? 'failed' : /[–]/.test(sym) ? 'skipped' : 'pending';
        parsed.push({ content: m[2].trim(), status });
      }
    }
    return parsed;
  }

  // Keep one snapshot per member and confirmed user turn. Historical snapshots
  // follow that member's last output, even in a timeline interleaving several members.
  function arrangeTaskLists(entries, sources, singleId) {
    const turns = new Map();
    const docked = new Map();
    const history = [];
    const atEnd = new Map();
    const finish = turn => {
      if (!turn?.card) return;
      if (!atEnd.has(turn.end)) atEnd.set(turn.end, []);
      atEnd.get(turn.end).push(turn.card);
    };
    for (const entry of entries) {
      const id = singleId || entry.threadId;
      if (!id) { history.push(entry); continue; }
      let turn = turns.get(id);
      if (!turn || entry.type === 'userMessage' || entry.kind === 'user') {
        finish(turn);
        turn = { end: history.length, card: null, user: entry.kind === 'user' ? entry.id : '' };
        turns.set(id, turn);
      }
      const item = singleId ? entry : entry.kind === 'taskList' ? entry.item : null;
      if (item && ['claudeTaskList', 'plan'].includes(item.type) && extractTaskListSteps(item).length) {
        turn.card = entry;
      } else {
        history.push(entry);
      }
      turn.end = history.length;
    }
    for (const source of sources) {
      const id = singleId || source.threadId;
      const turn = turns.get(id);
      const row = turn?.card;
      // An explicit null from the connector wins even when an older page was loaded.
      const legacy = !singleId && legacyMemberTasks.get(id);
      const item = source.taskList !== undefined ? source.taskList : singleId ? row :
        row?.item || (legacy && legacy.turn === (turn?.user || '') ? legacy.task : null);
      // The phone's single conversation keeps a finished list in the
      // transcript, as its native screen does.
      if (item && singleId && row && isMobileWorkbench() && !taskOwnerRunning(source) &&
          extractTaskListSteps(item).every(step => ['completed', 'skipped'].includes(step.status))) finish(turn);
      else if (item) docked.set(id, item);
      else finish(turn);
    }
    const rows = [];
    for (let i = 0; i <= history.length; i++) {
      if (atEnd.has(i)) rows.push(...atEnd.get(i));
      if (i < history.length) rows.push(history[i]);
    }
    return { rows, docked };
  }

  const taskOwnerRunning = t => isBusyStatus(t.status) || isWaitingStatus(t.status) || /background/i.test(t.status || '');
  function taskDockContent(members, docked, showRoles = false) {
    return members.map(member => {
      const item = docked.get(member.threadId || member.id);
      const running = taskOwnerRunning(member);
      return item ? taskCard(item, member, running, showRoles) : '';
    }).join('');
  }

  function scrollTaskStepIntoView(card) {
    const steps = card?.querySelector?.('.m-task-steps');
    const active = steps?.querySelector?.('li.is-in_progress');
    if (!steps || !active) return;
    const align = () => {
      if (!steps.isConnected || !active.isConnected) return;
      if (steps.scrollHeight <= steps.clientHeight + 2) return;
      const target = Math.max(0, active.offsetTop - Math.max(0, (steps.clientHeight - active.offsetHeight) / 2));
      steps.scrollTop = target;
    };
    align();
    requestAnimationFrame(align);
  }

  function syncTaskDockMarkup(dock, markup) {
    if (!dock || dock.taskMarkup === markup) return;
    const prev = new Map();
    for (const card of dock.querySelectorAll('.m-task[data-steps-key]')) {
      const steps = card.querySelector('.m-task-steps');
      const items = steps ? Array.from(steps.children) : [];
      prev.set(card.dataset.stepsKey, {
        scrollTop: steps ? steps.scrollTop : 0,
        activeIdx: items.findIndex((li) => li.classList.contains('is-in_progress')),
      });
    }
    dock.innerHTML = markup;
    dock.taskMarkup = markup;
    for (const card of dock.querySelectorAll('.m-task[data-steps-key]')) {
      const steps = card.querySelector('.m-task-steps');
      if (!steps) continue;
      const items = Array.from(steps.children);
      const activeIdx = items.findIndex((li) => li.classList.contains('is-in_progress'));
      const saved = prev.get(card.dataset.stepsKey);
      if (activeIdx >= 0 && (!saved || saved.activeIdx !== activeIdx)) {
        scrollTaskStepIntoView(card);
      } else if (saved && saved.scrollTop > 0) {
        steps.scrollTop = saved.scrollTop;
      }
    }
  }

  function taskDock(members, docked, showRoles = false) {
    const cards = taskDockContent(members, docked, showRoles);
    return cards ? '<div class="wb-task-dock">' + cards + '</div>' : '';
  }

  // Polling can redraw a whole group while just one member is streaming.
  // Reuse completed Markdown bodies without retaining live deltas or large files.
  const renderedReplies = new Map();
  function settledMarkdown(text) {
    if (text.length > 16000) return Md.renderMarkdown(text);
    if (!renderedReplies.has(text)) {
      renderedReplies.set(text, Md.renderMarkdown(text));
      if (renderedReplies.size > 100) renderedReplies.delete(renderedReplies.keys().next().value);
    }
    return renderedReplies.get(text);
  }
  function mobileChatMessage(e, { group, directTo, showNames = false, bodyAttrs = '', cursor = '', shown = e.text, stream = false } = {}) {
    const user = e.kind === 'user';
    const thinking = e.kind === 'reasoning';
    const sourceId = group && e.id?.startsWith(e.threadId + ':') ? e.id.slice(e.threadId.length + 1) : e.id;
    const usage = !stream && !user && sourceId ? mobileFooters[e.threadId]?.[sourceId] : '';
    const wx = isWechat();
    const content = shown ? (thinking ? esc(shown.trimEnd()) : user ? esc(shownUserText(shown)) : stream || cursor ? Md.renderMarkdown(shown) : settledMarkdown(shown)) : '';
    const gallery = stream ? '' : renderImageGallery(e, e.threadId, user ? 'is-user-imgs' : 'is-agent-imgs');
    if (!content && !gallery && !stream && !cursor) return '';
    const name = user ? `发给 ${memberLabel(e)}` : memberLabel(e);
    const sup = !user && showNames && groupMode(group) === 'supervisor' && group?.supervisorId === e.threadId ? '<span class="m-role-tag">主管</span>' : '';
    const canHandoff = !group || (group.members?.length || 0) > 1;
    const target = directTo ? `data-action="direct-handoff" data-from-thread="${esc(e.threadId)}" data-from-role="${esc(memberLabel(e))}" data-from-backend="${esc(e.backend)}" data-target-id="${esc(directTo.threadId)}"` : 'data-action="open-handoff"';
    const handoff = canHandoff && !user && !thinking && !stream && e.text ? `<button type="button" class="m-handoff-action" hidden ${target} data-thread-id="${esc(e.threadId)}" data-backend="${esc(e.backend)}" data-role="${esc(memberLabel(e))}"${group ? ` data-group-id="${esc(group.id)}"` : ''} data-text="${esc(safeUri(e.text))}" aria-label="转交给其他成员">${icon('forward')}</button>` : '';
    const attrs = `data-source-thread="${esc(e.threadId)}" data-source-cwd="${esc(e.cwd || '')}"` + (stream ? ` data-live-stream="${esc(e.threadId)}"` : '');
    const liveThought = stream && e.backend === 'claude';
    const thought = liveThought ? `<div class="m-thought-text wb-live-reason${e.stream?.reasoning ? '' : ' hidden'}">${esc(e.stream?.reasoning || '')}</div>` : '';
    const bubble = thought + (content || stream || cursor ? `<div class="wb-msg-bubble${thinking ? ' m-thought-text' : ''}${wx ? ' wx-bubble' : ''}${stream ? ' wb-live-text' : ''}${liveThought && !content ? ' hidden' : ''}" ${bodyAttrs}>${content || (stream ? '<span class="subtle">正在输入…</span>' : '')}${cursor}</div>` : '');
    const article = `<article class="wb-msg ${user ? 'is-user' : 'is-agent'}${stream ? ' is-streaming' : ''}${wx ? ' wx-msg' : ''}" ${attrs}${wx ? ' ' + wxCopyAttrs(e.text) : ''}>`;
    if (wx) {
      const label = showNames ? `<div class="wx-name">${esc(name)}${sup}</div>` : '';
      const col = `<div class="wx-col">${label}${bubble}${gallery}${usage ? `<span class="m-usage">${esc(usage)}</span>` : ''}</div>`;
      return article + (user ? col + selfAvatar() : sessionAvatar(e.threadId) + col + handoff) + '</article>';
    }
    const head = user ? (showNames ? `<div class="m-user-to">${esc(name)}</div>` : '') :
      (showNames ? mobileAgentHead(e.backend, memberLabel(e), sup) : '');
    return article + head + bubble + gallery + (stream ? '' : mobileMsgFoot(e.text, e.at, handoff, usage)) + '</article>';
  }

  function transcriptRows(rows, thread, members) {
    if (isMobileWorkbench() || !root.KhDesktopTranscript) return rows;
    return root.KhDesktopTranscript.project(rows, thread, () => { if (state.active) renderStageBody(); }, members);
  }

  function turnTiming(item, threadId) {
    const {durationMs, startedAt, completedAt} = item.turn;
    const seconds = Math.floor(durationMs / 1000), minutes = Math.floor(seconds / 60);
    const label = minutes ? minutes + ' 分钟 ' + (seconds % 60) + ' 秒' : seconds + ' 秒';
    const key = 'timing:' + threadId + '/' + item.id;
    const format = at => new Date(at).toLocaleString('zh-CN', {hour12:false});
    return `<details class="wb-turn-timing" data-steps-key="${esc(key)}"${state.openSteps.has(key) ? ' open' : ''}><summary>用时 ${label}${icon('chevronDown')}</summary>` +
      `<div>开始　${esc(format(startedAt))}</div><div>完成　${esc(format(completedAt))}</div></details>`;
  }

  // An answer to a Codex question travels as a tagged user message; both the
  // plain envelope and the one Codex Desktop's editor escapes are read here.
  function questionReplies(text) {
    let value = String(text || '').trim();
    if (value.startsWith('\\<send_user_message_question_reply>')) value = value.replace(/\\([\\<\r\n])/g, '$1');
    const body = /^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/.exec(value)?.[1];
    if (!body) return [];
    try {
      const rows = JSON.parse(body);
      return Array.isArray(rows) ? rows.filter(row => typeof row?.questionItemId === 'string' && typeof row.answer === 'string' && row.answer.trim()) : [];
    } catch { return []; }
  }
  function shownUserText(text) {
    const replies = questionReplies(text);
    return replies.length ? replies.map(row => '回答：' + row.answer.trim()).join('\n') : Md.attachmentNotes(text);
  }

  // An answer reaches the transcript a moment after its card closes. Until then
  // the record shows what was just sent instead of claiming nobody answered.
  const sentAnswers = new Map();

  /** The phone's record of a Codex question, as CodexQuestionCard keeps it. A question still open shows in the tray. */
  function questionRecord(item, t) {
    const waiting = state.threadData.question;
    const open = !waiting || waiting.cleared ? [] : waiting.prompt?.questions || waiting.questions || [];
    // Connectors before 0.4.37 send only the wording, one question a line.
    // A saved page cannot tell an unanswered question from one still open on the computer.
    const saved = state.threadData.preview;
    const asked = item.questions || item.raw?.questions || String(item.text || '').split('\n').map(line => ({ question: line.trim() }));
    const rows = asked.filter(q => q?.question && !open.some(o => q.id ? o.id === q.id : o.question === q.question));
    if (!rows.length) return '';
    const answers = new Map(asked.filter(q => q?.id && sentAnswers.has(q.id)).map(q => [q.id, sentAnswers.get(q.id)]));
    const preview = threadHistoryPreview?.threadId === t.id ? threadHistoryPreview.items : [];
    for (const entry of [...preview, ...(state.threadData.items || [])]) {
      if (entry.type === 'userMessage') for (const row of questionReplies(entry.text)) {
        answers.set(row.questionItemId, row.answer.trim());
        if (entry.order > item.order) answers.set('text:' + row.question, row.answer.trim());
      }
    }
    if (saved && !rows.every(q => answers.has(q.id || 'text:' + q.question))) return '';
    return `<div class="wb-interact-card is-question is-record">${questionCardHead('Codex 在问你', '不影响任务继续执行')}` +
      rows.map(q => {
        const answer = answers.get(q.id || 'text:' + q.question);
        return `<div class="wb-q-block"><div class="wb-q-heading"><span class="wb-q-text">${esc(q.question)}</span></div><div class="wb-q-result">` +
          (answer ? `${TASK_ICONS.done}<span>已回答：${esc(answer)}</span>` : '<span>没有回答</span>') + '</div></div>';
      }).join('') + '</div>';
  }
  function questionCardHead(title, note = '') {
    return `<div class="wb-interact-title"><span>${icon('help')}${esc(title)}</span>${note ? `<small>${esc(note)}</small>` : ''}</div>`;
  }

  function renderItemHtml(item, t) {
    if (item.type === 'codexQuestion' && isMobileWorkbench()) return questionRecord(item, t);
    if (item.type === 'userMessage') item = { ...item, text: shownUserText(item.text) };
    if (item.type === 'turnTiming' && !isMobileWorkbench()) return turnTiming(item, t.id);
    if (item.type === 'hidden') return '';
    if (item.type === 'claudeWrapUp') return nextStepCard(item, t);
    if (isMobileWorkbench() && item.type === 'reasoning' && t.backend === 'claude') {
      return mobileChatMessage({ ...item, kind: 'reasoning', threadId: t.id, backend: t.backend, at: item.createdAt });
    }
    if (isMobileWorkbench() && (item.type === 'userMessage' || item.type === 'agentMessage')) {
      const anim = item.type === 'agentMessage' ? state.revealAnimations.get(item.id) : null;
      return mobileChatMessage({ ...item, kind: item.type === 'userMessage' ? 'user' : 'agent',
        threadId: t.id, backend: t.backend, role: agentInfo(t.backend).short, cwd: t.cwd, at: item.createdAt }, {
        shown: anim ? anim.full.slice(0, anim.shown) : item.text,
        bodyAttrs: item.type === 'agentMessage' ? `data-reveal-id="${esc(item.id)}" data-action="finish-reveal"` : '',
        cursor: anim ? '<span class="wb-stream-cursor"></span>' : '',
      });
    }
    if (item.type === 'userMessage') {
      const gallery = renderImageGallery(item, t.id, 'is-user-imgs');
      if (!item.text?.trim() && !gallery && !item.imageRefs?.length && !item.images?.length) return '';
      return (
        `<article class="wb-msg is-user" aria-label="你的消息" title="${esc(stableHoverTime(item.createdAt))}">` +
          (item.text ? `<div class="wb-msg-bubble">${esc(item.text)}</div>` : (!gallery ? `<div class="wb-msg-bubble">(含图片消息)</div>` : '')) +
          gallery +
        `</article>`
      );
    }
    if (item.type === 'agentMessage') {
      const gallery = renderImageGallery(item, t.id, 'is-agent-imgs');
      if (!item.text?.trim() && !gallery) return '';
      const info = agentInfo(t.backend);
      const anim = state.revealAnimations.get(item.id);
      const shownText = anim ? anim.full.slice(0, anim.shown) : item.text?.trim();
      return (
        `<article class="wb-msg is-agent" data-desktop-reply tabindex="0" aria-label="${esc(info.short)}的回复" title="${esc(stableHoverTime(item.createdAt))}">` +
          (shownText ? `<div class="wb-msg-bubble" data-reveal-id="${esc(item.id)}" data-action="finish-reveal">${Md.renderMarkdown(shownText)}${anim ? '<span class="wb-stream-cursor"></span>' : ''}</div>` : '') +
          gallery +
          `<div class="wb-reply-options" hidden>` +
            `<button type="button" class="wb-msg-action" data-action="copy-text" data-text="${esc(safeUri(item.text || ''))}">复制内容</button>` +
            `<button type="button" class="wb-msg-action" data-action="open-handoff" data-thread-id="${esc(t.id)}" data-backend="${esc(t.backend)}" data-role="${esc(info.name)}" data-text="${esc(safeUri(item.text || ''))}">转交给其他 Agent…</button>` +
          `</div>` +
        `</article>`
      );
    }
    if (item.type === 'toolImages' || item.type === 'imageView' || item.type === 'imageGeneration') {
      const gallery = renderImageGallery(item, t.id, 'is-step-imgs');
      const cnt = (item.imageRefs?.length || item.images?.length || 1);
      const label = item.type === 'imageGeneration' ? `生成了 ${cnt} 张图片` : `工具生成或读取了 ${cnt} 张图片`;
      return (
        `<div class="wb-img-step">` +
          `<div class="wb-img-step-head"><span>${icon('image')}${esc(label)}</span><span>${esc(Md.relativeTime(item.createdAt))}</span></div>` +
          gallery +
        `</div>`
      );
    }
    if (item.type === 'modelReroute') {
      // An official Codex notice: the server answered this turn with another model.
      return `<div class="wb-system-log wb-model-reroute"><span>${icon('alert')}${esc((item.text || '').slice(0, 240))}</span><span>${esc(Md.relativeTime(item.createdAt))}</span></div>`;
    }
    if (item.type === 'turnError') {
      return `<div class="wb-system-log" style="background:#fff5f5;border-color:#efc7c4;color:#a5352d;"><span>${icon('alert')}执行报错：${esc(knownTurnError(item.text) || (item.text || '').slice(0, 320))}</span><span>${esc(Md.relativeTime(item.createdAt))}</span></div>`;
    }
    if (item.type === 'claudeTaskList' || item.type === 'plan') {
      const steps = extractTaskListSteps(item);
      if (steps.length) return taskCard(item, t);
      if (item.type === 'plan' && item.text && item.text !== 'AskUserQuestion') {
        return (
          `<div class="wb-tasklist-card">` +
            `<div class="wb-tasklist-head"><span class="wb-tasklist-title">${icon('check')}<strong>执行计划</strong></span></div>` +
            `<div class="wb-tasklist-md">${Md.renderMarkdown(item.text)}</div>` +
          `</div>`
        );
      }
      if (item.type === 'plan' && item.text === 'AskUserQuestion') return '';
    }
    // Tool / Reasoning / Command / FileChange / Plan collapsible card
    const kindLabel = ({
      reasoning: '思考',
      commandExecution: '命令',
      fileChange: '改文件',
      mcpToolCall: '工具',
      collabAgentToolCall: '子智能体',
      claudeTaskList: '任务清单',
      plan: '计划',
    })[item.type] || item.type || '步骤';
    const rawBody = item.output || item.detail || item.text || (item.files ? item.files.map((f) => f.path || f).join('\n') : '');
    const firstLine = String(rawBody || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
    const summary = item.title || item.command || (item.raw?.tool ? `${item.raw.tool}: ${firstLine.slice(0, 64)}` : '') || (item.files?.length ? `修改了 ${item.files.length} 个文件` : firstLine.slice(0, 76)) || '查看详情';
    if (!rawBody && !item.title && !item.command) return '';
    return (
      `<details class="wb-step-card">` +
        `<summary><span class="wb-step-tag">${esc(kindLabel)}</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(summary)}</span></summary>` +
        (rawBody ? `<div class="wb-step-body">${esc(rawBody)}</div>` : '') +
      `</details>`
    );
  }

  function questionTarget(card) {
    const id = card?.dataset.threadId;
    if (!id) return null;
    const thread = state.threads.find(t => t.id === id);
    const member = state.groupData?.members?.find(m => m.threadId === id);
    return thread || (member ? { id, title: member.title, backend: member.backend } : null);
  }

  function questionForm(card) {
    const key = card.dataset.formKey;
    let form = state.questionForms.get(key);
    if (!form) {
      if (state.questionForms.size >= 128) {
        for (const [id, saved] of state.questionForms) {
          if (!saved.sending) { state.questionForms.delete(id); break; }
        }
      }
      form = { values: {}, picks: {} };
      state.questionForms.set(key, form);
    }
    return form;
  }

  async function sendQuestion(card, target, action, args) {
    const form = questionForm(card);
    if (form.sending || form.submitted) return true;
    const key = card.dataset.formKey;
    const paint = () => {
      for (const el of document.querySelectorAll('[data-q-card]')) {
        if (el.dataset.formKey !== key) continue;
        el.querySelector('fieldset').disabled = Boolean(form.sending || form.submitted);
        el.querySelector('[role="status"]').textContent = form.message;
      }
      scheduleLatestAnchors();
    };
    form.sending = true;
    form.message = '正在提交…';
    paint();
    try {
      const response = await wbApi('POST', '/workbench/command', {
        action, threadId: target.id, args: { ...args, threadId: target.id, backend: target.backend },
      });
      const result = response?.result;
      if (result === false || result?.ok === false || result?.resolved === false || result?.uncertain || result?.delivery === 'uncertain' ||
          result?.delivery === 'not_sent' || (result?.accepted === false && !result.queued)) {
        throw new Error(result.reason || result.message || result.error || '智能体未确认收到回答');
      }
      const skipping = action === 'codex.question.skip' || action === 'workbench.question.dismiss';
      if (skipping && !args.rows.every(row => result?.skipped?.includes(row.id))) {
        throw new Error('电脑尚未确认跳过，请核对原问题');
      }
      form.submitted = true;
      form.message = result?.queued ? '回答已排队' : skipping || args.choice === 'skip' ? '已跳过' : '已提交回答';
      if (state.selectedId === target.id || currentGroup()?.members?.some(m => m.threadId === target.id)) scheduleDetailRefresh(true);
    } catch (err) {
      form.message = String(err?.message || err);
    } finally {
      form.sending = false;
      paint();
    }
    return Boolean(form.submitted);
  }

  function renderQuestionCardHtml({ threadId, who, title, summary, requestId, rpcId = '', questions = [], canSkip = false, answerable = true, asyncQuestion = false, skipScope = 'desktop' }) {
    const tid = esc(threadId);
    const multiStep = questions.length > 1 || questions.some((q) => q.multiSelect || q.multiple);
    const mode = asyncQuestion ? 'async' : rpcId ? 'rpc' : 'desktop';
    const key = JSON.stringify([threadId, mode, requestId, skipScope, canSkip, questions.map(q => [q.id, q.question || q.title || q.message, q.options])]);
    const draft = state.questionForms.get(key);
    const locked = Boolean(draft?.sending || draft?.submitted);
    const mobile = isMobileWorkbench();
    const skip = canSkip ? `<button type="button" class="wb-btn-mini" data-action="answer-question-skip" data-scope="${esc(skipScope)}" data-thread-id="${tid}" data-request-id="${esc(requestId)}">${skipScope === 'workbench' && !mobile ? '在工作台跳过' : '跳过'}</button>` : '';
    const blocks = questions.map((q, qi) => {
      const opts = (Array.isArray(q.options) ? q.options : []).filter(opt => !opt?.custom);
      const qTitle = q.question || q.title || q.message || summary || '请选择或输入回答';
      const multiple = Boolean(q.multiSelect || q.multiple);
      const allowOther = (q.allowOther ?? q.allowCustomInput) !== false;
      const folded = mobile && allowOther && opts.length > 0 && !draft?.values?.[qi] && !draft?.writing?.[qi];
      const optHtml = opts.map((opt) => {
        const label = typeof opt === 'string' ? opt : (opt.label || opt.title || String(opt));
        const value = typeof opt === 'string' ? opt : String(opt.value ?? label);
        const desc = typeof opt === 'object' && opt?.description ? opt.description : '';
        return (
          `<button type="button" class="wb-q-opt${draft?.picks?.[qi]?.includes(value) ? ' is-picked' : ''}" data-action="${multiStep ? 'toggle-question-opt' : 'answer-question-opt'}" ` +
            `data-thread-id="${tid}" data-mode="${mode}" data-request-id="${esc(requestId)}" data-rpc-id="${esc(rpcId)}" ` +
            `data-q-idx="${qi}" data-q-id="${esc(q.id || String(qi))}" data-multi="${multiple ? '1' : '0'}" data-label="${esc(label)}" data-value="${esc(value)}">` +
            `<span class="wb-q-opt-label">${esc(label)}</span>` +
            (desc ? `<span class="wb-q-opt-desc">${esc(desc)}</span>` : '') +
          `</button>`
        );
      }).join('');
      return (
        `<div class="wb-q-block" data-q-idx="${qi}" data-q-id="${esc(q.id || String(qi))}" data-multi="${multiple ? '1' : '0'}">` +
          `<div class="wb-q-heading">` +
            (q.header ? `<span class="wb-q-tag">${esc(q.header)}</span>` : '') +
            `<span class="wb-q-text">${esc(qTitle)}</span>` +
            (multiple ? `<span class="wb-q-badge">多选</span>` : '') +
          `</div>` +
          (optHtml ? `<div class="wb-q-opts">${optHtml}</div>` : '') +
          (allowOther
            ? `<div class="wb-q-custom-row"${folded ? ' hidden' : ''}>` +
                `<input class="wb-question-custom" value="${esc(draft?.values?.[qi] || '')}" data-q-idx="${qi}" data-thread-id="${tid}" type="${q.secret ? 'password' : 'text'}" placeholder="${opts.length ? '或输入其他自定义回答…' : '输入回答…'}">` +
                (!multiStep
                  ? `<button type="button" class="wb-btn-mini primary" data-action="answer-question-submit" data-thread-id="${tid}" data-mode="${mode}" data-request-id="${esc(requestId)}" data-rpc-id="${esc(rpcId)}">提交</button>`
                  : '') +
              `</div>`
            : '') +
          // As in the single conversation: writing an answer of one's own is a tap away, next to 跳过.
          (mobile && (folded || (!multiStep && skip))
            ? `<div class="wb-q-more">${folded ? `<button type="button" class="wb-btn-mini" data-action="write-question-answer">其他回答…</button>` : ''}${multiStep ? '' : skip}</div>`
            : '') +
        `</div>`
      );
    }).join('');

    const footBtns = [];
    if (multiStep) {
      footBtns.push(`<button type="button" class="wb-btn-mini primary" data-action="answer-question-submit" data-thread-id="${tid}" data-mode="${mode}" data-request-id="${esc(requestId)}" data-rpc-id="${esc(rpcId)}">提交选择</button>`);
    }
    if (skip && !(mobile && !multiStep)) footBtns.push(skip);
    const note = answerable === false ? `<div class="subtle" style="font-size:11.5px;">该问题包含多项或有同名会话，提交受限时请在原窗口处理。</div>` : '';

    return (
      `<div class="wb-interact-card is-question" data-q-card="1" data-form-key="${esc(key)}" data-thread-id="${tid}" data-mode="${mode}" data-request-id="${esc(requestId)}" data-rpc-id="${esc(rpcId)}">` +
        (mobile ? questionCardHead(`${who ? who + ' · ' : ''}${title || '智能体正在等待你选择'}`, asyncQuestion ? '不影响任务继续执行' : '')
          : `<div class="wb-interact-title"><span>${icon('message')}${who ? `${esc(who)} · ` : ''}${esc(title || '智能体正在等待你选择')}</span></div>`) +
        `<fieldset class="wb-answer-fields" ${locked ? 'disabled' : ''}>` + blocks + note +
        (footBtns.length ? `<div class="wb-interact-actions">${footBtns.join('')}</div>` : '') +
        `</fieldset><div class="wb-answer-status" role="status">${esc(draft?.message || '')}</div>` +
      `</div>`
    );
  }

  // A decided request leaves the screen at once. The computer lists it until
  // the next read, and a button that stays looks as if the tap was missed. A
  // request ID can come back after Codex restarts, so this only lasts briefly.
  const decidedApprovals = new Map(); // conversation and request -> until when
  const decidedApprovalMs = 15_000;
  const approvalKey = (threadId, rpcId) => JSON.stringify([threadId, String(rpcId)]);
  function openApprovals(threadId, approvals) {
    if (!decidedApprovals.size) return approvals || [];
    return (approvals || []).filter(ap => !(decidedApprovals.get(approvalKey(threadId, ap.rpcId || ap.requestId || '')) > Date.now()));
  }
  function markApprovalDecided(threadId, rpcId, until) {
    const key = approvalKey(threadId, rpcId);
    if (until) decidedApprovals.set(key, until);
    else decidedApprovals.delete(key);
    renderStageBody();
    if (state.selectedKind === 'group') renderGroupStatusControls();
  }

  /** Approval and question cards for one conversation; `who` names the member in a group. */
  function interactCards(threadId, approvals, question, who = '') {
    const parts = [];
    const tid = esc(threadId);
    for (const ap of openApprovals(threadId, approvals)) {
      const rpcId = ap.rpcId || ap.requestId || '';
      if ((ap.request?.kind === 'user_input' || ap.request?.type === 'question') && Array.isArray(ap.request?.questions) && ap.request.questions.length) {
        parts.push(renderQuestionCardHtml({
          threadId,
          who,
          title: ap.request.summary || '智能体需要你选择',
          summary: ap.request.summary || '',
          requestId: rpcId,
          rpcId,
          questions: ap.request.questions,
        }));
        continue;
      }
      const title = ap.request?.title || '权限审批请求';
      const summary = ap.request?.detail || ap.request?.summary || ap.request?.command || ap.params?.command || '等待你确认执行权限';
      const acceptLabel = ap.request?.acceptLabel || '允许一次';
      const showSession = ap.request?.allowSession === true || (ap.request?.allowSession !== false && !ap.request?.acceptLabel);
      const sessionLabel = ap.request?.sessionLabel || '本会话允许';
      const showAlways = ap.request?.allowAlways === true;
      const alwaysLabel = ap.request?.alwaysLabel || '始终允许';
      const declineLabel = ap.request?.declineLabel || '拒绝';
      parts.push(
        `<div class="wb-interact-card">` +
          `<div class="wb-interact-title"><span>${icon('alert')}${who ? `${esc(who)} · ` : ''}${esc(title)}</span></div>` +
          `<div class="wb-interact-detail">${esc(typeof summary === 'string' ? summary : JSON.stringify(summary, null, 2))}</div>` +
          `<div class="wb-interact-actions">` +
            `<button type="button" class="wb-btn-mini primary" data-action="approval-decide" data-thread-id="${tid}" data-rpc-id="${esc(rpcId)}" data-decision="accept">${esc(acceptLabel)}</button>` +
            (showSession ? `<button type="button" class="wb-btn-mini" data-action="approval-decide" data-thread-id="${tid}" data-rpc-id="${esc(rpcId)}" data-decision="acceptForSession">${esc(sessionLabel)}</button>` : '') +
            (showAlways ? `<button type="button" class="wb-btn-mini" data-action="approval-decide" data-thread-id="${tid}" data-rpc-id="${esc(rpcId)}" data-decision="acceptAlways">${esc(alwaysLabel)}</button>` : '') +
            `<button type="button" class="wb-btn-mini danger" data-action="approval-decide" data-thread-id="${tid}" data-rpc-id="${esc(rpcId)}" data-decision="decline">${esc(declineLabel)}</button>` +
          `</div>` +
        `</div>`
      );
    }
    const q = question;
    if (q && !q.cleared) {
      const reqId = q.requestId || q.prompt?.requestId || '';
      if (q.kind === 'permission') {
        const dynamicChoices = Array.isArray(q.choices) ? q.choices.map((c) => String(c || '').trim()).filter(Boolean) : [];
        const actionsHtml = dynamicChoices.length
          ? dynamicChoices.map((choice) => {
              const lower = choice.toLowerCase();
              const cls = (lower === '拒绝' || lower === 'deny')
                ? 'wb-btn-mini danger'
                : (lower === '允许此对话' || lower === '允许一次' || lower === 'allow this conversation' || lower === 'allow once')
                  ? 'wb-btn-mini primary'
                  : 'wb-btn-mini';
              return `<button type="button" class="${cls}" data-action="answer-waiting-choice" data-thread-id="${tid}" data-request-id="${esc(reqId)}" data-choice="${esc(choice)}">${esc(choice)}</button>`;
            }).join('')
          : `<button type="button" class="wb-btn-mini primary" data-action="answer-waiting-choice" data-thread-id="${tid}" data-request-id="${esc(reqId)}" data-choice="allow">允许</button>` +
            (q.autoOption !== false ? `<button type="button" class="wb-btn-mini" data-action="answer-waiting-choice" data-thread-id="${tid}" data-request-id="${esc(reqId)}" data-choice="allow_auto">允许并切自动</button>` : '') +
            `<button type="button" class="wb-btn-mini danger" data-action="answer-waiting-choice" data-thread-id="${tid}" data-request-id="${esc(reqId)}" data-choice="deny">拒绝</button>`;
        const toolBadge = q.tool ? `<span>${esc(q.tool)}</span>` : '';
        parts.push(
          `<div class="wb-interact-card">` +
            `<div class="wb-interact-title"><span>${icon('alert')}${who ? `${esc(who)} · ` : ''}${esc(q.summary || '等待权限确认')}</span>${toolBadge}</div>` +
            (q.description ? `<div class="wb-interact-detail">${esc(q.description)}</div>` : '') +
            `<div class="wb-interact-actions">${actionsHtml}</div>` +
          `</div>`
        );
      } else if (q.kind === 'plan') {
        parts.push(
          `<div class="wb-interact-card is-question">` +
            `<div class="wb-interact-title"><span>${icon('message')}${who ? `${esc(who)} · ` : ''}${esc(q.summary || '计划等待你的确认')}</span></div>` +
            (q.description ? `<div class="wb-interact-detail">${esc(q.description)}</div>` : '') +
            `<div class="wb-interact-actions">` +
              `<button type="button" class="wb-btn-mini primary" data-action="answer-waiting-choice" data-thread-id="${tid}" data-request-id="${esc(reqId)}" data-choice="accept">接受计划</button>` +
              `<button type="button" class="wb-btn-mini" data-action="answer-waiting-choice" data-thread-id="${tid}" data-request-id="${esc(reqId)}" data-choice="accept_auto">接受并自动执行</button>` +
              `<button type="button" class="wb-btn-mini danger" data-action="answer-waiting-choice" data-thread-id="${tid}" data-request-id="${esc(reqId)}" data-choice="reject">拒绝</button>` +
              `<input class="wb-question-custom" data-thread-id="${tid}" type="text" placeholder="或写下修改意见…">` +
              `<button type="button" class="wb-btn-mini" data-action="answer-waiting-choice" data-thread-id="${tid}" data-request-id="${esc(reqId)}" data-choice="revise">提修改意见</button>` +
            `</div>` +
          `</div>`
        );
      } else {
        const promptObj = q.prompt || q;
        const list = Array.isArray(promptObj.questions) && promptObj.questions.length
          ? promptObj.questions
          : [{
              id: '0',
              header: promptObj.header || '',
              question: promptObj.question || promptObj.title || promptObj.summary || promptObj.message || '智能体正在等待你的选择或回答',
              multiSelect: Boolean(promptObj.multiSelect),
              allowOther: promptObj.allowOther !== false,
              options: Array.isArray(promptObj.options) ? promptObj.options : (Array.isArray(promptObj.choices) ? promptObj.choices : []),
            }];
        const batches = new Map();
        for (const row of list) {
          let call = reqId;
          if (q.async) {
            try {
              const [tool, callId] = JSON.parse(row.id);
              if (tool !== 'request_user_input_async' || !callId) continue;
              call = callId;
            } catch { continue; }
          }
          if (!batches.has(call)) batches.set(call, []);
          batches.get(call).push(row);
        }
        for (const [call, rows] of batches) parts.push(renderQuestionCardHtml({
          threadId,
          who,
          title: q.async ? 'Codex 在问你' : promptObj.summary || '智能体正在等待你的选择',
          summary: promptObj.summary || '',
          requestId: call,
          asyncQuestion: Boolean(q.async),
          questions: rows,
          canSkip: Boolean(promptObj.canSkip),
          skipScope: promptObj.skipScope,
          answerable: promptObj.answerable !== false,
        }));
      }
    }
    return parts.join('');
  }

  function updateQuestionTray(host, html) {
    if (!host) return;
    const previous = host.firstElementChild;
    if (!html) {
      for (const card of host.querySelectorAll('[data-q-card]')) state.questionForms.delete(card.dataset.formKey);
      if (previous) host.replaceChildren();
      return;
    }
    if (!previous) { host.innerHTML = html; return; }
    const template = document.createElement('template');
    template.innerHTML = html;
    const old = new Map([...previous.querySelectorAll('[data-q-card]')].map(card => [card.dataset.formKey, card]));
    let position = 0;
    for (const node of [...template.content.firstElementChild.children]) {
      const key = node.dataset.formKey;
      const keep = key && old.get(key);
      if (keep) old.delete(key);
      const current = previous.children[position++];
      const next = keep || node;
      if (next !== current && !(current && !keep && current.isEqualNode(node))) previous.insertBefore(next, current || null);
    }
    while (previous.children.length > position) previous.lastElementChild.remove();
    for (const key of old.keys()) state.questionForms.delete(key);
  }

  function buildInteractTray(t) {
    const html = interactCards(t.id, state.threadData.approvals, state.threadData.question);
    return html ? `<div class="wb-interact-tray">${html}</div>` : '';
  }

  /** In a group, every member's pending approvals and questions show above the composer (T3 shows them inline too). */
  function buildGroupInteractTray(members) {
    if (desktopPaneView()) return '';
    const html = (members || []).map((m) => interactCards(m.threadId, m.approvals, m.question, `${memberLabel(m)}（${agentInfo(m.backend).short}）`)).join('');
    return html ? `<div class="wb-interact-tray">${html}</div>` : '';
  }

  const expandedQueues = new Set();
  const queueLabels = { submitting: '正在排队', pending: '等待发送', desktop_queued: '已排队', dispatching: '正在发送', failed: '发送失败', uncertain: '送达未确认' };

  function queueId(item) { return item.id || item.requestId; }
  // Replies and confirmations belong to the account that initiated the action.
  // An older callback must never unlock another account's same-ID operation.
  function ownerGuard() {
    const actions = state.queueActions;
    // A preview may already know the owner before the desktop shell does.
    // Once the shell supplies an identity, its disappearance means sign-out.
    const activeOwner = () => headOwner() || (viewOwner ? '' : desktopDraftScope);
    const owner = activeOwner();
    return () => actions === state.queueActions && owner === activeOwner() &&
      (viewOwner === undefined || owner === (viewOwner || desktopDraftScope));
  }
  function queueActionKey(threadId, id) { return JSON.stringify([threadId, id]); }
  function matchesQueue(item, message) {
    return [item.id, item.requestId].some(id => id && (id === message.id || id === message.queueReceipt?.id));
  }
  function desktopQueueOwnsMessage(item, message) {
    return Boolean(item && message && item.origin === 'desktop' && item.state === 'desktop_queued' &&
      item.requestId && item.requestId === message.id);
  }
  function queueAlreadyInHistory(threadId, item) {
    if (item.origin !== 'desktop' || !item.requestId) return false;
    const history = currentThread()?.id === threadId ? state.threadData.items || [] : state.groupData?.entries || [];
    return history.some(entry => (entry.threadId == null || entry.threadId === threadId) &&
      (entry.type === 'userMessage' || entry.kind === 'user') &&
      (entry.requestId || entry.raw?.requestId) === item.requestId);
  }
  function reconcileQueue(threadId, remote) {
    if (!Array.isArray(remote)) return;
    // Native retry creates a new request ID. The old failure can outlive
    // the first refresh while the connector is releasing its attachments.
    const retired = state.retriedFailures.get(threadId);
    if (retired) {
      for (const id of retired) {
        if (!remote.some(row => queueId(row) === id && row.state === 'failed')) retired.delete(id);
      }
      if (!retired.size) state.retriedFailures.delete(threadId);
    }
    const key = 'thread:' + threadId;
    const local = state.outbox.get(key);
    if (!local) return;
    const keep = local.filter(message => {
      const item = remote.find(row => matchesQueue(row, message));
      if (item && ['started','steered'].includes(item.state)) {
        message.queueOnly = false;
        message.status = '已提交';
        message.queueReceipt = item;
        return true;
      }
      if (item?.state === 'cancelled') return false;
      if (item && (message.status !== '已提交' || desktopQueueOwnsMessage(item, message))) {
        message.queueOnly = true;
        message.queueSeen = true;
        message.queueReceipt = item;
        if (desktopQueueOwnsMessage(item, message)) message.status = '已排队';
      }
      // A queue snapshot can remove an entry after a different client cancels or sends it.
      return item || !message.queueOnly || !message.queueSeen;
    });
    if (keep.length !== local.length) state.outbox.set(key, keep);
  }
  function queueSources() {
    const t = currentThread();
    if (t) return [{ thread: t, items: state.threadData.followups || [] }];
    const member = pageMember();
    return (member ? [member] : state.groupData?.members || []).map(m => ({
      thread: { ...m, id: m.threadId }, items: m.followups || [],
    }));
  }
  function queueRows() {
    const rows = [];
    for (const {thread, items} of queueSources()) {
      const local = state.outbox.get('thread:' + thread.id) || [];
      const retired = state.retriedFailures.get(thread.id);
      for (const item of items) {
        if (item.state === 'failed' && retired?.has(queueId(item))) continue;
        if (['started','steered','cancelled'].includes(item.state) || queueAlreadyInHistory(thread.id, item)) continue;
        const message = local.find(m => matchesQueue(item, m));
        if (message?.status !== '已提交' || desktopQueueOwnsMessage(item, message)) rows.push({thread, item, message, remote: true});
      }
      for (const message of local) {
        if (!message.queueOnly || items.some(it => matchesQueue(it, message))) continue;
        const item = { id: message.id, text: message.text, attachments: message.files, createdAt: message.createdAt,
          state: message.error ? 'uncertain' : message.status === '正在发送' ? 'submitting' : 'pending',
          reason: message.error, ...message.queueReceipt };
        if (item.state === 'failed' && retired?.has(queueId(item))) continue;
        rows.push({thread, item, message, remote: Boolean(message.queueReceipt)});
      }
    }
    return rows;
  }
  function queueContent({item, message}) {
    const attachments = item.attachments?.length ? item.attachments : message?.files || [];
    const text = item.displayText || message?.text || item.text || '';
    const refs = (item.imageRefs || []).map(ref => typeof ref === 'string' ? {ref} : ref).filter(ref => ref?.ref);
    const names = [], images = [...(item.images || [])];
    for (const [index, file] of attachments.entries()) {
      const preview = message?.files?.[index]?.previewUrl;
      const match = refs.findIndex(r => r.index === index || (r.index == null && r.name && r.name === file.name));
      const ref = match >= 0 ? refs.splice(match, 1)[0] : file.ref ? file : null;
      // Older connectors identify a single image by ref only.
      const legacy = !ref && attachments.length === 1 && refs.length === 1 && refs[0].index == null ? refs.shift() : null;
      if (preview || ref || legacy) images.push(preview || ref || legacy);
      else if (file.name) names.push(file.name);
    }
    const media = { id: 'queue-' + queueId(item), images, imageRefs: refs };
    return { text, names, media };
  }
  // The computer's own Codex holds the conversation: only its window can send this now.
  function codexHeld(item) {
    return Boolean(item?.waitingForCodexWriter || item?.queuedInOriginalCodex);
  }
  function canSendViaCodexWindow(row) {
    return row?.remote && row.thread.backend === 'codex' && codexHeld(row.item) &&
      ['pending','desktop_queued'].includes(row.item.state) && !row.item.attachments?.length;
  }
  function queueSteerable({thread, item, remote}) {
    if (codexHeld(item)) return false;
    if (!remote || !queueId(item) || !['pending', 'desktop_queued'].includes(item.state)) return false;
    return thread.backend === 'antigravity' || (item.origin !== 'desktop' &&
      (item.state === 'desktop_queued' || (thread.backend === 'codex' && isBusyStatus(thread.status))));
  }
  function queueRetryable({item, message, remote}) {
    return Boolean(remote && queueId(item) && item.origin !== 'desktop' && item.state === 'failed' &&
      (String(item.text || message?.text || '').trim() || item.attachments?.length));
  }
  function queueVisibleReason(item) {
    const reason = String(item.reason || '').trim();
    return reason && (item.waitingForCodexWriter || ['failed', 'uncertain'].includes(item.state) ||
      reason.startsWith('电脑端队列因中断而暂停')) ? reason : '';
  }
  function queueAction(row, key, title, symbol, extraClass = '') {
    const id = queueId(row.item);
    const inFlight = target => state.queueActions.has(queueActionKey(target.thread.id, queueId(target.item)));
    const busy = key === 'steer-all' ? queueRows().some(target =>
      target.thread.id === row.thread.id && queueSteerable(target) && inFlight(target)) : inFlight(row);
    const disabled = key !== 'copy' && busy ? ' disabled' : '';
    return '<button type="button" class="wb-queue-op ' + extraClass + '" title="' + title + '" aria-label="' + title +
      '" data-action="queue-' + key + '" data-qid="' + esc(id) + '" data-thread-id="' + esc(row.thread.id) + '"' + disabled +
      '>' + icon(symbol) + '<span>' + title + '</span></button>';
  }
  function buildQueueStrip(queue = queueRows(), context = queueContext()) {
    if (!queue.length) return '';
    const issues = queue.filter(row => ['failed', 'uncertain'].includes(row.item.state));
    const lead = issues[0] || queue[0];
    const {text, names, media} = queueContent(lead);
    const mobile = isMobileWorkbench();
    const first = itemImageList(media, lead.thread.id)[0];
    const src = first && (first.dataUrl || state.imageCache.get(first.key)?.dataUrl);
    const thumb = !first ? '' : mobile ? renderImageGallery(media, lead.thread.id, 'wb-queue-collapsed-gallery') :
      '<span class="wb-queue-thumb"' + (src ? '><img src="' + esc(src) + '" alt="排队图片">' :
        ' data-img-ref="' + esc(first.ref) + '" data-img-thread="' + esc(lead.thread.id) + '" data-img-key="' + esc(first.key) + '">' + icon('image')) + '</span>';
    const preview = (text || names.join('、') || (first ? '图片附件' : lead.item.reason) || '').replace(/\s+/g, ' ').trim();
    const reason = queueVisibleReason(lead.item);
    const compactReason = reason && preview !== reason ? reason : '';
    const steerable = queue.filter(queueSteerable);
    let headerActions = '';
    const batchInHeader = mobile && steerable.length > 1 && steerable.length === queue.length &&
      steerable.every(row => row.thread.id === lead.thread.id);
    if (mobile && steerable.length === 1 && steerable[0] === lead) {
      const row = steerable[0];
      headerActions += queueAction(row, 'steer', row.thread.backend === 'antigravity' ? '立即发送' : '立即引导', 'arrowUp', 'wb-queue-header-action wb-queue-collapsed-only');
    } else if (batchInHeader) {
      const row = steerable[0];
      headerActions += queueAction(row, 'steer-all', row.thread.backend === 'antigravity' ? '全部立即发送' : '全部立即引导', 'arrowUp', 'wb-queue-header-action');
    }
    if (mobile && queueRetryable(lead)) headerActions += queueAction(lead, 'retry', '重新发送', 'refresh', 'wb-queue-header-action wb-queue-collapsed-only');
    const rows = queue.map((row, index) => {
      const {thread, item, message, remote} = row;
      const {text, names, media} = queueContent(row);
      const id = queueId(item);
      const op = state.queueActions.get(queueActionKey(thread.id, id));
      const waiting = ['pending','desktop_queued'].includes(item.state);
      const owned = item.origin !== 'desktop' || thread.backend === 'antigravity';
      const review = ['failed','uncertain'].includes(item.state);
      const steer = queueSteerable(row);
      const action = (key, title, symbol) => queueAction(row, key, title, symbol);
      const buttons = [];
      if (mobile) buttons.push(action('copy', '复制待发送', 'copy'));
      if (remote && id) {
        if (canSendViaCodexWindow(row)) buttons.push(action('window-once', '用原窗口发送', 'arrowUp'));
        if (mobile && queueRetryable(row)) buttons.push(action('retry', '重新发送', 'refresh'));
        if (steer) buttons.push(action('steer', thread.backend === 'antigravity' ? '立即发送' : '立即引导', 'arrowUp'));
        if (!batchInHeader && steer && steerable.find(r => r.thread.id === thread.id) === row && steerable.filter(r => r.thread.id === thread.id).length > 1) {
          buttons.push(action('steer-all', thread.backend === 'antigravity' ? '全部立即发送' : '全部立即引导', 'arrowUp'));
        }
        if (review || owned && waiting) buttons.push(action('cancel', review ? '关闭提示' : '取消', 'x'));
      } else if (message?.error) {
        buttons.push('<button type="button" class="wb-btn-mini" data-action="restore-outgoing" data-key="' + esc('thread:' + thread.id) + '" data-id="' + esc(message.id) + '">放回输入框</button>');
      }
      const gallery = renderImageGallery(media, thread.id, 'wb-queue-images');
      const status = esc([queue.length > 1 ? (index + 1) + '.' : '', thread.role, op || (item.queuedInOriginalCodex ? '原 Codex 对话已接收' : queueLabels[item.state]) || '处理中'].filter(Boolean).join(' '));
      const meta = '<span class="wb-queue-state" role="status">' + status + '</span>';
      const ops = '<span class="wb-queue-ops">' + buttons.join('') + '</span>';
      const itemReason = queueVisibleReason(item);
      return '<div class="wb-queue-row' + (review ? ' has-issue' : '') + '">' +
        (mobile ? meta : '<div class="wb-queue-meta">' + meta + ops + '</div>') +
        (text ? '<div class="wb-queue-text">' + esc(text) + '</div>' : '') + gallery +
        (names.length ? '<div class="wb-queue-files">' + esc(names.join('、')) + '</div>' : '') +
        (itemReason ? '<small class="wb-queue-reason">' + esc(itemReason) + '</small>' : '') + (mobile ? ops : '') + '</div>';
    });
    const label = lead.item.queuedInOriginalCodex ? '原 Codex 对话已排队' : lead.item.waitingForCodexWriter ? '等待 Codex 释放对话' : lead.item.state === 'uncertain' ? '需确认' : lead.item.state === 'failed' ? '发送失败' :
      lead.item.state === 'submitting' ? '正在排队' : lead.item.state === 'dispatching' ? '正在发送' :
      lead.item.origin === 'desktop' ? '电脑待发' : '待发送';
    const caption = isMobileWorkbench() ? label + (queue.length > 1 ? ' · ' + queue.length + ' 条' : '') :
      (lead.item.waitingForCodexWriter || lead.item.queuedInOriginalCodex ? label : '消息队列') + ' · ' + queue.length + ' 条' + (issues.length ? ' · ' + issues.length + ' 条需处理' : '');
    return '<details class="wb-queue-panel' + (issues.length ? ' has-issue' : '') + '" data-queue-thread="' + esc(context) + '"' + (expandedQueues.has(context) ? ' open' : '') +
      '><summary><span class="wb-queue-caption">' + icon(mobile ? (issues.length ? 'queueError' : 'queueSend') : (issues.length ? 'alert' : 'clock')) + esc(caption) +
      '</span>' + (mobile ? '<span class="wb-queue-header-actions">' + headerActions + '</span>' : '') + thumb + '<span class="wb-queue-preview">' + esc(preview) + '</span>' +
      (isMobileWorkbench() && compactReason ? '<span class="wb-queue-compact-reason">' + esc(compactReason) + '</span>' : '') +
      '<span class="wb-queue-arrow">' + icon('chevronRight') + '</span></summary>' +
      '<div class="wb-queue-strip" aria-label="消息队列">' + rows.join('') + '</div></details>';
  }
  function queueContext() {
    return state.selectedKind + ':' + state.selectedId + (pageMember() ? ':' + pageMember().threadId : '');
  }
  function updateQueueStrip() {
    const host = document.getElementById(currentThread() ? 'wb-t-queue' : 'wb-g-queue');
    if (!host) return;
    const rows = queueRows();
    if (desktopPaneView()) {
      if (host.firstChild) host.replaceChildren();
      delete host.queueMarkup;
      for (const slot of document.querySelectorAll('.wb-pane-queue')) {
        const pane = slot.closest('.wb-pane-composer');
        paintQueueStrip(slot, rows.filter(row => row.thread.id === pane.dataset.threadId), pane.dataset.draftKey);
      }
    } else paintQueueStrip(host, rows, queueContext());
  }
  function paintQueueStrip(host, rows, context) {
    const panel = host.querySelector('.wb-queue-panel');
    // Read the live disclosure before a receipt redraws it; toggle events arrive asynchronously.
    if (panel?.dataset.queueThread === context) {
      if (panel.open) expandedQueues.add(context); else expandedQueues.delete(context);
    }
    const html = buildQueueStrip(rows, context);
    if (host.queueMarkup !== html) {
      const previous = host.querySelector('.wb-queue-strip')?.scrollTop || 0;
      const same = host.queueContext === context;
      host.innerHTML = html;
      host.queueMarkup = html;
      host.queueContext = context;
      const strip = host.querySelector('.wb-queue-strip');
      if (same && strip) strip.scrollTop = previous;
    }
    hydrateVisibleImages(host);
  }

  async function actOnQueueItem(t, id, cancel, viaWindow = false) {
    const key = queueActionKey(t.id, id);
    const item = queueRows().find(row => row.thread.id === t.id && queueId(row.item) === id)?.item;
    if (!item || state.queueActions.has(key)) return;
    const dismiss = ['failed', 'uncertain'].includes(item.state);
    const dismissUncertain = cancel && item.state === 'uncertain';
    const current = ownerGuard();
    if (!current()) return;
    state.queueActions.set(key, cancel ? (dismiss ? '正在关闭' : '正在取消') : '正在提交');
    renderStageBody();
    try {
      const res = await wbApi('POST', '/workbench/command', {
        action: dismissUncertain ? 'workbench.queue.dismissUncertain' : cancel ? 'followup.cancel' : 'followup.steer', threadId: t.id,
        args: { threadId: t.id, backend: t.backend, id, ...(viaWindow ? { sendViaWindowOnce: true } : {}) },
      });
      if (!current()) return;
      const result = res?.result;
      const success = dismissUncertain ? result?.dismissed : cancel ? result?.cancelled :
        (result?.accepted || result?.steered || result?.delivered) && !result?.busy && !result?.failed &&
        !result?.missing && !result?.deferred && !result?.scheduled && !result?.queued && !result?.dispatching &&
        !result?.unavailable && (!result?.item || ((!result.item.id || result.item.id === id) &&
          (!result.item.threadId || result.item.threadId === t.id) &&
          (!result.item.state || ['steered','started'].includes(result.item.state))));
      if (result?.uncertain) throw new Error(result.item?.reason || result.reason || '电脑正在核对送达状态');
      if (!success) {
        if (result?.missing || result?.skipped) { toast('这条消息已移出队列'); return; }
        if (!cancel && (result?.deferred || result?.scheduled || result?.queued)) {
          toast(result.item?.reason || result.reason || (result.scheduled || result.dispatching ? '已请求发送，电脑正在处理' : '仍在队列中，将按原顺序发送'));
          return;
        }
        throw new Error(result?.reason || result?.item?.reason || '操作未确认，请核对队列');
      }
      const draft = 'thread:' + t.id;
      const entries = state.outbox.get(draft) || [];
      if (cancel) state.outbox.set(draft, entries.filter(m => !matchesQueue(item, m) || (dismissUncertain && m.status === '已提交')));
      if (!cancel) {
        const sent = entries.find(m => matchesQueue(item, m));
        if (sent) { sent.status = '已提交'; sent.queueOnly = false; }
      }
    } catch (err) { if (current()) toast(String(err?.message || err)); }
    finally {
      try {
        if (current() && queueSources().some(source => source.thread.id === t.id)) await refreshCurrent();
      } finally {
        if (current()) state.queueActions.delete(key);
        if (current() && queueSources().some(source => source.thread.id === t.id)) renderStageBody();
      }
    }
  }

  async function retryQueueItem(row) {
    if (!queueRetryable(row)) return;
    const {thread, item} = row, id = queueId(item), key = queueActionKey(thread.id, id);
    if (state.queueActions.has(key)) return;
    const current = ownerGuard();
    if (!current()) return;
    state.queueActions.set(key, '重新发送中');
    renderStageBody();
    try {
      const result = await wbApi('POST', '/workbench/native/retry-queue', {
        threadId: thread.id, id, title: thread.title || thread.role || '', preferQueue: isBusyStatus(thread.status),
      });
      if (!current()) return;
      if (!result?.accepted) throw new Error('消息状态已变化，请刷新后重试');
      const retired = state.retriedFailures.get(thread.id) || new Set();
      retired.add(id);
      state.retriedFailures.set(thread.id, retired);
      toast('已提交重新发送');
    } catch (err) { if (current()) toast(String(err?.message || err)); }
    finally {
      if (current()) state.queueActions.delete(key);
      if (current() && queueSources().some(source => source.thread.id === thread.id)) {
        renderStageBody();
        await refreshCurrent();
      }
    }
  }

  async function steerQueueAll(threadId) {
    const rows = queueRows().filter(row => row.thread.id === threadId && queueSteerable(row));
    if (!rows.length || rows.some(row => state.queueActions.has(queueActionKey(threadId, queueId(row.item))))) return;
    const current = ownerGuard();
    if (!current()) return;
    const thread = rows[0].thread;
    for (const row of rows) state.queueActions.set(queueActionKey(threadId, queueId(row.item)), '正在提交');
    renderStageBody();
    try {
      const args = { threadId, backend: thread.backend, ids: rows.map(row => queueId(row.item)) };
      const res = isMobileWorkbench()
        ? await wbApi('POST', '/workbench/native/steer-all', args)
        : await wbApi('POST', '/workbench/command', { action: 'followup.steer_all', threadId, args });
      if (!current()) return;
      const result = res?.result;
      // A partial result can precede the per-message events. Retire only
      // explicitly identified local rows, never the first N in a new snapshot.
      const pending = new Set([result?.item, ...[result?.items, result?.remaining].filter(Array.isArray).flat()]
        .filter(item => item?.threadId === threadId &&
          ['pending','desktop_queued','dispatching','failed','uncertain','cancelled'].includes(item.state))
        .map(queueId));
      const accepted = Array.isArray(result?.requestIds)
        ? rows.filter(({item}) => result.requestIds.includes(queueId(item)) && !pending.has(queueId(item))) : [];
      for (const row of accepted) {
        if (row.message) { row.message.status = '已提交'; row.message.queueOnly = false; }
      }
      const progress = accepted.length ? '已提交 ' + accepted.length + ' 条，' : '';
      if (result?.uncertain || result?.failed) {
        toast(progress + (result.reason || (result.failed ? '发送失败，请查看队列' : '电脑正在核对送达状态，其余消息保留在队列中')));
        return;
      }
      if (result?.missing || result?.missingCount) { toast(progress + '队列已更新'); return; }
      if (result?.scheduledCount) { toast(progress + '电脑正在处理 ' + result.scheduledCount + ' 条'); return; }
      if (!result?.accepted && !result?.steered) {
        if (result?.deferred || result?.queued || result?.busy) { toast(result.reason || '仍在队列中，将按原顺序发送'); return; }
        throw new Error(result?.reason || '操作未确认，请核对队列');
      }
      const acceptedCount = Array.isArray(result.requestIds) ? accepted.length :
        Number.isInteger(result.acceptedCount) ? result.acceptedCount : result.count;
      if (Number.isInteger(acceptedCount) && acceptedCount < rows.length) {
        toast('已提交 ' + acceptedCount + ' 条，其余消息仍在队列中');
      }
    } catch (err) { if (current()) toast(String(err?.message || err)); }
    finally {
      try {
        if (current() && queueSources().some(source => source.thread.id === threadId)) await refreshCurrent();
      } finally {
        if (current()) for (const row of rows) state.queueActions.delete(queueActionKey(threadId, queueId(row.item)));
        if (current() && queueSources().some(source => source.thread.id === threadId)) renderStageBody();
      }
    }
  }

  function renderThreadStream(el, t) {
    const items = state.threadData.items || [];
    const preview = threadHistoryPreview;
    const visibleItems = preview?.view === threadViewGeneration && preview.threadId === t.id && items[0]?.order === preview.before
      ? [...preview.items.filter(item => item.order < preview.before), ...items] : [...items];
    for (const card of state.threadData.nextSteps || []) if (!visibleItems.some(item => item.id === card.id)) visibleItems.push(card);
    const tasks = arrangeTaskLists(visibleItems, [state.threadData], t.id);
    const history = transcriptRows(arrangeNextStepCards(tasks.rows, [state.threadData], t.id), t);
    const dock = document.getElementById('wb-t-tasks');
    if (dock) {
      syncTaskDockMarkup(dock, taskDockContent([t], tasks.docked));
    }
    const stream = state.threadData.stream;
    if (isMobileWorkbench()) {
      syncMobileUsage([{ ...t, stream }], items, false);
      reportViewedThreads([t.id]);
    }
    const info = agentInfo(t.backend);
    const streamHtml = stream && (stream.text || stream.reasoning)
      ? isMobileWorkbench() && t.backend === 'claude'
        ? mobileChatMessage({ threadId: t.id, backend: t.backend, kind: 'agent', text: stream.text, stream }, { stream: true, cursor: '<span class="wb-stream-cursor"></span>' })
        : `<article class="wb-msg is-agent is-streaming" data-live-stream="${esc(t.id)}">` +
          (isMobileWorkbench() ? `<div class="wb-msg-head"><span class="wb-agent-tag ${info.cls}">${esc(info.short)}</span><span>实时输出中…</span></div>` : '') +
          `<details class="wb-step-card wb-live-reason ${stream.reasoning ? '' : 'hidden'}"><summary><span class="wb-step-tag">实时思考</span><span>点击展开</span></summary><div class="wb-step-body">${esc(stream.reasoning || '')}</div></details>` +
          `<div class="wb-msg-bubble wb-live-text${!isMobileWorkbench() && !stream.text ? ' hidden' : ''}">${stream.text ? Md.renderMarkdown(stream.text) : (isMobileWorkbench() ? '<span class="subtle">正在思考…</span>' : '')}<span class="wb-stream-cursor"></span></div>` +
        `</article>`
      : '';
    const pending = (state.outbox.get('thread:' + t.id) || []).filter(m => !m.queueOnly);
    const rows = [];
    const past = visibleItems.length ? historyRows(history, t).filter(([, html]) => html) : [];
    const shown = openingRows(past);
    if (state.threadData.hasMore && !state.threadHistoryAutoLoading && shown === past) rows.push(['previous', '<button type="button" class="wb-load-more" data-action="load-more">加载更早消息</button>']);
    if (state.threadData.reconnecting) rows.push(['reconnecting', '<div class="wb-status-note" role="status">正在重新连接电脑…</div>']);
    else if (state.threadData.error) rows.push(['error', `<div class="wb-status-note" role="alert">无法读取此对话：${esc(state.threadData.error)} <button type="button" class="wb-btn-mini" data-action="retry-thread">重试</button></div>`]);
    if (visibleItems.length) rows.push(...shown);
    else if (state.threadData.loading && !state.threadData.reconnecting) rows.push(['loading', '<div class="wb-status-note" role="status">正在读取对话…</div>']);
    else if (!streamHtml && !state.threadData.error && !state.threadData.reconnecting && !pending.length) rows.push(['empty', '<div class="wb-status-note wb-empty-history">还没有消息记录，直接在下方发送指令即可开始。</div>']);
    for (const message of pending) rows.push(['pending:' + message.id, outgoingMessageHtml('thread:' + t.id, message)]);
    if (streamHtml) rows.push(['live', streamHtml]);

    const existing = new Map(Array.from(el.children, node => [node.dataset.historyKey, node]));
    const visible = rows.filter(([, html]) => html);
    const wanted = new Set(visible.map(([key]) => key));
    const obsolete = Array.from(el.children).filter(node => !wanted.has(node.dataset.historyKey));
    if (obsolete.some(holdSelectedText)) return;
    for (const node of obsolete) node.remove();
    const template = document.createElement('template');
    let next = el.firstElementChild;
    for (const [key, html] of visible) {
      let node = existing.get(key);
      if ((!node || node.historyMarkup !== html) && !holdSelectedText(node)) {
        template.innerHTML = html;
        const updated = template.content.firstElementChild;
        updated.dataset.historyKey = key;
        updated.historyMarkup = html;
        if (node === next) next = updated;
        node?.replaceWith(updated);
        node = updated;
      }
      if (node !== next) el.insertBefore(node, next);
      next = node.nextElementSibling;
    }
  }



  function isElevatedPermission(id) {
    return /full|auto|turbo|bypass|danger|yolo/i.test(String(id || ''));
  }

  function phoneModelLabel(label, backend) {
    const bare = label.split('/').at(-1).replace(/^(?:claude|gpt|gemini)[ _-]+/i, '');
    if (backend === 'claude') {
      const family = /^(opus|sonnet|haiku)(?:[ -]+(\d+)(?:[.-](\d+))?)?/i.exec(bare);
      if (!family) return label;
      const name = family[1][0].toUpperCase() + family[1].slice(1).toLowerCase();
      const version = [family[2], family[3]].filter(Boolean).join('.');
      return 'Claude · ' + name + (version ? ' ' + version : '') + (/\[1m\]|\(1m\)/i.test(bare) ? ' (1M)' : '');
    }
    return bare.replace(/^(\d[\d.]*)-([a-z][a-z0-9-]*)$/i, (_, version, family) =>
      version + ' ' + family.split('-').map(word => word[0].toUpperCase() + word.slice(1)).join(' ')) || label;
  }

  function phoneEffortLabel(id, fallback) {
    return ({ minimal:'最低', none:'最低', low:'低', medium:'中', high:'高', xhigh:'极高',
      'extra-high':'极高', 'very-high':'极高', max:'最大', ultra:'超高', persistent:'持续' })[id] || fallback;
  }

  async function chooseThreadPermission() {
    const thread = currentThread();
    if (!thread) return;
    if (isMobileWorkbench() && typeof root.KhAndroid?.openSettings === 'function') {
      openNativeThreadSettings(thread.id);
      return;
    }
    const settings = await loadThreadSettings(thread.id);
    if (currentThread()?.id !== thread.id) return;
    const choices = settings?.permissionModes || [];
    if (!choices.length) return;
    const active = choices.findIndex(p => p.id === settings.current?.permissionMode);
    const index = await root.KhMobileWorkbench.choose('权限模式', choices.map(p => p.label || p.id), false, active);
    if (choices[index] && currentThread()?.id === thread.id) await applyInlineSetting(thread.id, { permissionMode: choices[index].id });
  }

  async function chooseCodexDriver() {
    const t = currentThread();
    if (t?.backend !== 'codex' || !state.prefs.codexThreadModes) return;
    const modes = ['auto', 'background', 'foreground'];
    const active = state.prefs.codexThreadModes[t.id] || 'auto';
    const labels = [`跟随工作台设置（${state.prefs.codexMode === 'foreground' ? '前台' : '后台'}）`, '后台运行（保留桌面焦点）', '前台运行（使用 Codex 窗口）'];
    const choice = await chooseAction('此对话的运行方式', labels.map((label, i) => modes[i] === active ? label + ' · 当前' : label));
    const mode = modes[choice];
    if (!mode || mode === active || currentThread()?.id !== t.id) return;
    try {
      const result = await wbApi('POST', `/workbench/threads/${encodeURIComponent(t.id)}/settings`, { driverMode: mode });
      if (result?.driverMode !== mode) throw new Error('请更新电脑上的 khLink 后重试');
      const overrides = { ...state.prefs.codexThreadModes, [t.id]: mode };
      if (mode === 'auto') delete overrides[t.id];
      state.prefs = { ...state.prefs, codexThreadModes: overrides };
      renderStage();
      toast('已保存此对话的运行方式');
    } catch (err) { toast(err?.message || String(err)); }
  }

  function phonePicker(popover) {
    if (!popover || !isMobileWorkbench()) return popover;
    return '<button type="button" class="m-picker-backdrop" data-action="close-cpop" aria-label="关闭选择面板"></button>' + popover;
  }

  function composerModelInfo(t, cfg) {
    const cur = cfg?.current || {};
    const models = Array.isArray(cfg?.models) ? cfg.models : [];
    const mobile = isMobileWorkbench();
    const curModelId = cur.model ?? t.model ?? '';
    const useDefault = !curModelId || curModelId === 'default';
    const effectiveId = useDefault ? cur.effectiveModel || '' : curModelId;
    const curModel = models.find(m => m.id === curModelId);
    const effective = models.find(m => effectiveId && m.id === effectiveId);
    const defaultLabel = cur.effectiveModelLabel || effective?.label || curModel?.effectiveLabel || effectiveId;
    const rawLabel = (useDefault ? defaultLabel || curModel?.label : curModel?.label || effectiveId) ||
      (cfg?.current ? '默认模型' : '模型设置');
    const shortModel = String(rawLabel).replace(/^默认（(?:跟随[^）]+|(.+))）$/, (_, inner) => inner || defaultLabel || '默认');
    const effortModel = curModel?.efforts?.length ? curModel : effective || curModel;
    const efforts = Array.isArray(effortModel?.efforts) ? effortModel.efforts : [];
    const effort = Object.prototype.hasOwnProperty.call(cur, 'effort') ? cur.effort : t.effort;
    const effortOption = efforts.find(e => String(e.id).toLowerCase() === String(effort).toLowerCase());
    if (mobile && t.backend === 'antigravity' && effectiveId) {
      const modelText = String(curModel?.label || effective?.label || effectiveId).replace(/^antigravity\//i, '');
      const level = String(effort || '').toLowerCase();
      const effortText = ({ minimal:'最低', low:'低', medium:'中', high:'高', xhigh:'超高', 'extra high':'超高', max:'最高' })[level] || effortOption?.label || effort || '';
      const suffixIncluded = [level, effortText].some(value => value && modelText.toLowerCase().endsWith(' ' + String(value).toLowerCase()));
      return { models, curModelId, efforts, modelText, effortText: suffixIncluded ? '' : effortText };
    }
    const effortText = mobile && t.backend === 'codex' ? phoneEffortLabel(String(effort).toLowerCase(), effortOption?.label || effortLabel(effort))
      : effortOption?.label || effortLabel(effort);
    const modelText = mobile ? phoneModelLabel(shortModel, t.backend) : shortModel;
    const hasEffortSuffix = t.backend === 'antigravity' && [effort, effortText].some(value =>
      value && modelText.toLowerCase().endsWith(' ' + String(value).toLowerCase()));
    return { models, curModelId, efforts, modelText, effortText: hasEffortSuffix ? '' : effortText };
  }

  function buildComposerInlineBarHtml(t) {
    const info = agentInfo(t.backend);
    const cfg = state.threadSettings.get(t.id);
    const cur = cfg?.current || {};
    const perms = Array.isArray(cfg?.permissionModes) ? cfg.permissionModes : [];
    const curPerm = perms.find((p) => p.id === cur.permissionMode) || perms[0] || null;
    const mobile = isMobileWorkbench();
    const mobileClaude = mobile && t.backend === 'claude';
    const { models, curModelId, efforts, modelText, effortText } = composerModelInfo(t, cfg);
    const permText = curPerm?.label || (cur.permissionMode ? cur.permissionMode : '');
    const elevated = isElevatedPermission(curPerm?.id || cur.permissionMode);

    let permPopover = '';
    if (state.composerPopover === 'perm' && perms.length) {
      permPopover =
        `<div class="wb-cpop" role="menu">` +
          `<div class="wb-cpop-head">权限模式</div>` +
          perms.map((p) =>
            `<button type="button" class="wb-cpop-item ${p.id === (curPerm?.id || '') ? 'is-active' : ''}" data-action="inline-set-perm" data-val="${esc(p.id)}">` +
              `<span class="wb-cpop-main"><strong>${esc(p.label)}</strong>${p.description ? `<small>${esc(p.description)}</small>` : ''}</span>` +
              (p.id === (curPerm?.id || '') ? icon('check') : '') +
            `</button>`
          ).join('') +
        `</div>`;
    }

    let modelPopover = '';
    if (state.composerPopover === 'model') {
      modelPopover =
        `<div class="wb-cpop wb-cpop-right" role="menu">` +
          `<div class="wb-cpop-head"><span>${esc(info.name)} 模型与推理强度</span></div>` +
          (models.length
            ? `<div class="wb-cpop-list">` + models.map((m) =>
                `<button type="button" class="wb-cpop-item ${m.id === curModelId ? 'is-active' : ''}" data-action="inline-set-model" data-val="${esc(m.id)}">` +
                  `<span class="wb-cpop-main"><strong>${esc(m.label)}</strong></span>` +
                  (m.id === curModelId ? icon('check') : '') +
                `</button>`
              ).join('') + `</div>`
            : `<div class="wb-cpop-empty">${esc(cfg?.note || cfg?.error || '正在读取可用模型…')}</div>`) +
          (efforts.length
            ? `<div class="wb-cpop-efforts">` +
                `<span class="wb-cpop-subhead">思考 / 推理强度</span>` +
                `<div class="wb-cpop-pills">` +
                  efforts.map((ef) =>
                    `<button type="button" class="wb-cpop-pill ${ef.id === cur.effort ? 'is-active' : ''}" data-action="inline-set-effort" data-val="${esc(ef.id)}">${esc(mobile && t.backend === 'codex' ? phoneEffortLabel(ef.id, ef.label) : ef.label)}</button>`
                  ).join('') +
                `</div>` +
              `</div>`
            : '') +
          (t.backend === 'codex' ? modelRouteHtml(t) : '') +
        `</div>`;
    }

    const busy = isBusyStatus(t.status);
    const steer = state.sendSteer.has(t.id);
    const sendBtns = busy && isMobileWorkbench()
      // Native while running: stop, then one send button that does what the
      // 排队 / 立即发送 switch above the input says (排队 by default).
      ? stopButton('stop-turn', [t.id]) +
        `<button type="button" class="wb-send-circle ${steer ? '' : 'is-queue'}" data-action="${steer ? 'send-steer' : 'send-queue'}" ${sendBusy() ? 'disabled' : ''} aria-label="${steer ? '立即发送' : '排队'}">${icon(steer ? 'arrowUp' : 'clock')}</button>`
      : busy
      ? `<button type="button" class="wb-btn-mini primary" data-action="send-steer" ${sendBusy() ? 'disabled' : ''}>引导</button>` +
        `<button type="button" class="wb-btn-mini" data-action="send-queue" ${sendBusy() ? 'disabled' : ''}>排队</button>` +
        stopButton('stop-turn', [t.id])
      : `<button type="button" class="wb-send-circle" data-action="send-message" ${sendBusy() ? 'disabled' : ''} title="发送 (Enter)">${icon('arrowUp')}</button>`;

    return (
      `<div class="wb-composer-bar" id="wb-composer-bar" data-has-permissions="${perms.length > 0}">` +
        `<div class="wb-cbar-left">` +
          `<button type="button" class="wb-cbar-plus" data-action="attach-file" title="添加图片或文件（也支持 Ctrl+V 粘贴截图或拖入）">${icon('plus')}</button>` +
          (perms.length && !mobile
            ? `<div class="wb-cpop-anchor">` +
                `<button type="button" class="wb-cbar-perm ${elevated ? 'is-elevated' : ''}" data-action="toggle-cpop" data-pop="perm" title="切换权限模式">${esc(permText)}</button>` +
                permPopover +
              `</div>`
            : '') +
        `</div>` +
        `<div class="wb-cbar-right">` +
          (t.backend !== 'hermes'
            ? `<div class="wb-cpop-anchor">` +
                `<button type="button" class="wb-cbar-model" data-action="toggle-cpop" data-pop="model" aria-haspopup="menu" aria-expanded="${state.composerPopover === 'model'}" title="切换模型与推理强度">` +
                  `<span class="wb-cbar-dial">${icon('dial')}</span>` +
                  `<span class="wb-cbar-model-name">${esc(mobileClaude && effortText ? modelText + ' · ' + effortText : modelText)}</span>` +
                  (effortText && !mobileClaude ? `<span class="wb-cbar-effort">${mobile ? '· ' : ''}${esc(effortText)}</span>` : '') +
                  (mobile ? icon('chevronDown') : '') +
                `</button>` +
                phonePicker(modelPopover) +
              `</div>`
            : '') +
          `<div id="wb-composer-btns" class="wb-composer-btns">${sendBtns}</div>` +
        `</div>` +
      `</div>`
    );
  }

  /** Phone, while a turn runs: 排队 (after this turn) or 立即发送 (into it), as the native switch. */
  function buildSendModeHtml(t) {
    if (!isMobileWorkbench() || !t || !isBusyStatus(t.status)) return '<div id="wb-send-mode" hidden></div>';
    const steer = state.sendSteer.has(t.id);
    return (
      `<div id="wb-send-mode" class="m-send-mode ${steer ? 'is-steer' : ''}" role="radiogroup" aria-label="发送方式">` +
        `<button type="button" role="radio" aria-checked="${!steer}" class="${steer ? '' : 'is-active'}" data-action="set-send-mode" data-steer="0"><strong>排队</strong><small>本轮结束后发</small></button>` +
        `<button type="button" role="radio" aria-checked="${steer}" class="${steer ? 'is-active' : ''}" data-action="set-send-mode" data-steer="1"><strong>立即发送</strong><small>插入当前这一轮</small></button>` +
      `</div>`
    );
  }

  function renderComposerInlineBar() {
    if (!state.composerPopover && isMobileWorkbench()) document.documentElement.style.removeProperty('--m-picker-open-height');
    const mode = document.getElementById('wb-send-mode');
    if (mode && state.selectedKind === 'thread' && currentThread()) replaceOuterIfChanged(mode, buildSendModeHtml(currentThread()));
    const bar = document.getElementById('wb-composer-bar');
    if (!bar) return;
    let barChanged = false;
    if (state.selectedKind === 'group' && isMobileWorkbench() && currentGroup()) {
      barChanged = replaceOuterIfChanged(bar, buildGroupComposerBar(currentGroup())) !== bar;
    } else if (state.selectedKind === 'thread' && currentThread()) {
      barChanged = replaceOuterIfChanged(bar, buildComposerInlineBarHtml(currentThread())) !== bar;
    }
    if (barChanged) root.KhMobileWorkbench?.popoverChanged?.();
  }

  function resizeComposerInput(el) {
    if (!el) return;
    if (!isMobileWorkbench() && root.KhDesktopConversation) {
      root.KhDesktopConversation.resizeInput(el);
      return;
    }
    // The chat theme's field is one line, about 40 dp, and grows as you type.
    const codexCard = isMobileWorkbench() && document.documentElement.dataset.skin === 'codex';
    if (isWechat() || codexCard) el.rows = 1;
    const pane = el.matches('.wb-pane-input');
    const minH = pane ? 27 : isWechat() ? 40 : codexCard ? 50 : 44;
    const maxH = pane ? 100 : codexCard ? 130 : el.closest('.m-inline-composer') ? 110 : 220;
    el.style.height = 'auto';
    const next = Math.min(maxH, Math.max(minH, el.scrollHeight));
    el.style.height = `${next}px`;
    // On phones the keyboard can shrink the CSS height after this measurement.
    el.style.overflowY = isMobileWorkbench() || el.scrollHeight > maxH ? 'auto' : 'hidden';
  }

  function renderSingleThreadStage(stageEl, t) {
    const draft = readDraft(draftKey());
    const info = agentInfo(t.backend);
    if (stageEl.dataset.threadId === t.id && document.getElementById('wb-t-tray')) {
      renderStageHeaderOnly();
      renderStageBody();
      rerenderAttachChips();

      return;
    }
    stageEl.dataset.threadId = t.id;
    const inlineComposer = isMobileWorkbench() && document.documentElement.dataset.skin === 'minimal';
    const headHtml = buildSingleThreadHeader(t);
    const sendModeHtml = buildSendModeHtml(t);
    const chipsHtml = attachChipsHtml();
    const inlineBarHtml = buildComposerInlineBarHtml(t);
    stageEl.innerHTML =
      headHtml +
      `<div id="wb-body-slot" class="wb-body-slot"><div id="wb-stream" class="wb-stream"></div>${latestAnchorHtml()}<div id="wb-t-tasks" class="wb-task-dock"></div></div>` +
      `<div id="wb-t-tray">${buildInteractTray(t)}</div><div id="wb-t-queue">${buildQueueStrip()}</div>` +
      `<div class="wb-composer-wrap">` +
        `<div class="wb-composer-inner">` +
          `<input type="file" id="wb-attach-input" multiple hidden>` +
          sendModeHtml +
          `<div class="wb-composer-box ${inlineComposer ? 'm-inline-composer m-thread-inline' : 'is-codex-card'}">` +
            chipsHtml +
            `<textarea id="wb-composer-input" class="wb-composer-input" data-draft-key="${esc(draftKey())}" rows="${inlineComposer ? 1 : 2}" aria-label="输入消息" placeholder="和 ${esc(isMobileWorkbench() ? info.short : info.name)} 一起工作">${esc(draft)}</textarea>` +
            inlineBarHtml +
          `</div>` +
        `</div>` +
      `</div>`;
    const headEl = document.getElementById('wb-stage-head');
    if (headEl) headEl.renderedOuterHtml = headHtml;
    const modeEl = document.getElementById('wb-send-mode');
    if (modeEl) modeEl.renderedOuterHtml = sendModeHtml;
    const chipsEl = document.getElementById('wb-attach-chips');
    if (chipsEl) chipsEl.renderedOuterHtml = chipsHtml;
    const barEl = document.getElementById('wb-composer-bar');
    if (barEl) barEl.renderedOuterHtml = inlineBarHtml;
    renderThreadStream(document.getElementById('wb-stream'), t);
    resizeComposerInput(document.getElementById('wb-composer-input'));
    syncNextStepDraft();
  }

  function renderComposerControls() {
    if (desktopPaneView()) { syncDesktopPaneComposers(); return; }
    if (state.selectedKind === 'thread' && currentThread()) {
      renderComposerInlineBar();
      syncNextStepDraft();
      return;
    }
    if (state.selectedKind === 'group' && isMobileWorkbench()) {
      renderComposerInlineBar();
      return;
    }
    const el = document.getElementById('wb-composer-btns');
    if (!el) return;
    const attach = `<button type="button" class="wb-cbar-plus" data-action="attach-file" title="附加文件或图片（也可以直接粘贴截图、拖进来）">${icon('plus')}</button>`;
    if (state.selectedKind === 'group') {
      const grp = currentGroup();
      const mode = groupMode(grp);
      const activeTab = pageMember(grp);
      const count = activeTab ? 1 : (state.groupTargets.size || grp?.members?.length || 0);
      const label = activeTab
        ? `发送给 ${memberLabel(activeTab)}`
        : state.groupTargets.size === 1
          ? `发送给 ${memberLabel((state.groupData?.members || grp?.members || []).find(m => state.groupTargets.has(m.threadId)))}`
          : state.groupTargets.size
            ? `发送给 ${count} 位`
            : ({ supervisor: '交给主管', pipeline: '开始接力', parallel: `同时发 ${count} 位`, teamwork: '先选成员' })[mode] || `发给全员 ${count} 位`;
      const members = state.groupData?.members || grp?.members || [];
      const recipient = groupComposerRecipient(grp, members);
      const stopHtml = activeTab && isBusyStatus(activeTab.status) ? stopButton('stop-member', [activeTab.threadId]) : '';
      setInnerIfChanged(el,
        attach +
        `<div class="wb-cbar-right">` +
          (recipient ? groupComposerModelButton(grp, recipient) : '') +
          stopHtml +
          `<button type="button" class="primary" style="min-height:32px;padding:0 14px;" data-action="send-group" ${sendBusy() ? 'disabled' : ''}>${state.sending.has(draftKey()) ? '派发中…' : esc(label)}</button>` +
        `</div>`
      );
      syncNextStepDraft();
    }
  }

  // ---- Cross-Agent Task Group Stage ----
  // How a group works together. The topology drawing is the one rich element
  // of the workbench: switching mode moves its nodes and re-routes its edges.
  const MODES = [
    { id: 'free', label: '自由协作', desc: '你直接 @ 成员，成员之间按接力规则转交' },
    { id: 'supervisor', label: '主管派活', desc: '需求先交给主管，由它拆分派给成员，成员做完再汇报给主管，每一步都等你确认' },
    { id: 'pipeline', label: '接力流水线', desc: '按顺序一棒接一棒，上一棒做完弹出卡片，确认后交给下一棒' },
    { id: 'parallel', label: '并行对比', desc: '同一件事同时发给所有成员，各做各的，并排比较' },
    { id: 'teamwork', label: '并行协作', desc: '你分头给每位成员布置不同的活，各自开发；共享一份协作文档，有冲突随时让一位成员衔接' },
  ];
  const groupMode = (g) => g?.mode || (g?.kind === 'compare' ? 'parallel' : 'free');

  function allStopping(threadIds) {
    return threadIds.length > 0 && threadIds.every(id => state.stopping.has(id));
  }

  function stopButton(action, threadIds) {
    const all = action === 'stop-group';
    const pending = allStopping(threadIds);
    const attrs = all ? '' : ` data-thread-id="${esc(threadIds[0])}"`;
    const title = all ? '停止群里所有正在运行的成员' : '停止当前运行';
    const style = all ? 'wb-ghost danger' : action === 'stop-turn' ? 'wb-send-circle is-stop' : 'wb-icon-btn danger';
    const label = pending ? '正在停止…' : all ? '全部停止' : icon('stop');
    return `<button type="button" class="${pending ? 'wb-meta wb-stop-pending' : style}" data-action="${action}"${attrs} title="${pending ? '等待智能体确认停止' : title}" ${pending ? 'disabled aria-busy="true"' : ''}>${label}</button>`;
  }

  function groupStopSignature() {
    const members = state.groupData?.members || [];
    if (isMobileWorkbench()) return JSON.stringify(members.filter(m => isBusyStatus(m.status))
      .map(m => [m.threadId, state.stopping.has(m.threadId)]));
    return JSON.stringify(members.map(m => [m.threadId, desktopStatus(m), state.stopping.has(m.threadId)]));
  }

  function renderGroupStatusControls() {
    const group = currentGroup();
    if (!group) return;
    const members = state.groupData?.members || group.members || [];
    const header = document.getElementById('wb-g-head');
    setInnerIfChanged(header, buildGroupHeader(group));
    if (desktopPaneView()) {
      for (const member of members) {
        const head = groupReader(member.threadId)?.closest('.wb-member-window')?.querySelector('[data-pane-drag]');
        if (!head) continue;
        const light = head.querySelector('[data-pane-status]');
        const phase = desktopStatus(member);
        if (phase && light?.classList.contains(phase)) continue;
        light?.remove();
        if (phase) (head.querySelector('.wb-window-head-btn') || head.querySelector('.wb-window-grip'))?.insertAdjacentHTML('beforebegin', statusDotHtml(phase, true));
      }
      syncDesktopPaneComposers();
      scheduleLatestAnchors();
    }
    const routeBtn = document.querySelector('#wb-composer-bar .m-route-icon');
    setInnerIfChanged(routeBtn, groupEmblem(group, members, { decorative: true }));
    if (isTopologyVisible(group)) {
      if (usesDesktopRailTopology()) mountDesktopRailTopology(group);
      else updateTopology(group);
    } else if (transferLights.size) paintTransferLights();
    const strip = document.querySelector('#wb-g-drawers .wb-member-strip');
    if (strip) {
      const html = buildMemberStrip(group);
      const parent = strip.parentElement;
      strip.outerHTML = html;
      parent.renderedHtml = conflictBanner(group) + html;
    }
    const tabbar = document.querySelector('#wb-g-drawers .wb-group-tabs');
    if (tabbar && desktopTabView()) {
      const html = buildGroupTabBar(group);
      const parent = tabbar.parentElement;
      tabbar.outerHTML = html;
      parent.renderedHtml = conflictBanner(group) + html;
    }
    if (desktopTabView()) renderComposerControls();
  }

  function refreshStopButtons() {
    for (const btn of document.querySelectorAll('[data-action="stop-group"],[data-action="stop-member"],[data-action="stop-turn"]')) {
      const action = btn.dataset.action;
      const ids = action === 'stop-group'
        ? (state.groupData?.members || []).filter(m => isBusyStatus(m.status)).map(m => m.threadId)
        : [btn.dataset.threadId];
      if (btn.disabled !== allStopping(ids)) btn.outerHTML = stopButton(action, ids);
    }
  }

  async function stopTask(threadId, backend, title) {
    if (state.stopping.has(threadId)) return;
    const request = {};
    state.stopping.set(threadId, request);
    refreshStopButtons();
    try {
      const res = await wbApi('POST', '/workbench/command', { action: 'turn.stop', threadId, args: { threadId, backend, title } });
      if (state.stopping.get(threadId) !== request) return;
      request.acknowledged = true;
      const receipt = res?.result;
      if (!receipt?.notRunning && (receipt?.stopped === false || receipt?.interrupted === false || receipt?.accepted === false)) {
        throw new Error(receipt.reason || '智能体未接受停止指令');
      }
      scheduleRailRefresh();
      if (state.selectedKind === 'group') scheduleDetailRefresh(true);
      // Most agents acknowledge the command before publishing their idle status.
      // If the status event never arrives, let the user explicitly try again.
      setTimeout(() => {
        if (state.stopping.get(threadId) !== request) return;
        state.stopping.delete(threadId);
        refreshStopButtons();
        scheduleRailRefresh();
      }, 10000);
    } catch (err) {
      if (state.stopping.get(threadId) !== request) return;
      state.stopping.delete(threadId);
      refreshStopButtons();
      toast(`「${title || agentInfo(backend).name}」停止失败：${err?.message || err}`);
    }
  }

  function layoutSwitchMarkup() {
    const items = isMobileWorkbench()
      ? [['timeline','rows','串行显示'],['split','columns','并排显示']]
      : [['timeline','rows','串行显示'],['tabs','tabs','标签页显示'],['split','columns','并排显示']];
    return '<div class="m-view-seg wb-layout-switch" role="group" aria-label="对话排布">' +
      items.map(([mode, glyph, label]) =>
        `<button type="button" data-action="group-mode" data-mode="${mode}" class="${state.groupViewMode === mode ? 'is-active' : ''}" aria-label="${label}" aria-pressed="${state.groupViewMode === mode}" title="${label}">${icon(glyph)}</button>`).join('') + '</div>';
  }

  function groupFocusMember(g, members) {
    if (state.groupViewMode === 'split' || state.groupViewMode === 'tabs') {
      const id = state.mobilePageId;
      return members.find(m => m.threadId === id) || members[0];
    }
    if (state.groupTargets.size === 1) return members.find(m => state.groupTargets.has(m.threadId));
    return null;
  }

  function usesDesktopRailTopology() {
    return !isMobileWorkbench();
  }

  function isTopologyVisible(g = currentGroup()) {
    if (!g) return false;
    if (usesDesktopRailTopology()) return state.selectedKind === 'group' && state.selectedId === g.id;
    return !state.topoCollapsed;
  }

  function buildGroupHeader(g) {
    const members = state.groupData?.members || g.members || [];
    const selected = groupFocusMember(g, members);
    const mode = MODES.find(m => m.id === groupMode(g))?.label || '协作';
    if (!isMobileWorkbench()) {
      const modePill =
        `<span class="wb-team-mode-pill" title="${esc(mode)}（协作拓扑位于左侧群组卡片中）">` +
          `<span class="wb-team-switch-mark" aria-hidden="true">${groupEmblem(g, members, { decorative: true })}</span>` +
          `<span class="wb-team-mode">${esc(mode)}</span>` +
        `</span>`;
      return '<header id="wb-stage-head" class="wb-stage-head wb-desktop-team-head wb-window-head">' +
        '<div class="wb-window-heading"><h2 class="wb-stage-title">' + esc(g.name) + '</h2>' + modePill + '</div>' +
        '<div class="wb-stage-actions">' + layoutSwitchMarkup() + '<button type="button" class="wb-icon-btn" data-action="group-more-menu" aria-label="群组菜单">' + icon('more') + '</button></div></header>';
    }
    const targets = selected ? [selected] : members.filter(m => state.groupTargets.has(m.threadId));
    const shown = targets.length ? targets : members;
    let identity = shown.length === members.length ? '全部成员' : shown.map(memberLabel).join('、');
    let caption = isMobileWorkbench() && shown.length ? '' : identity;
    let splitIdentity = '';
    if (selected) {
      const agent = agentInfo(selected.backend);
      const name = memberLabel(selected);
      identity = [...new Set([name, selected.role, agent.short].filter(Boolean))].join(' · ');
      if (state.groupViewMode === 'split') {
        const displayName = selected.name || agent.short || name;
        splitIdentity = `<span class="wb-team-identity"><strong>${esc(displayName)}</strong>` +
          (selected.role ? `<span class="wb-team-role">${esc(selected.role)}</span>` : '') + '</span>';
      } else if (isMobileWorkbench()) {
        const sameAgent = members.some(m => m.threadId !== selected.threadId && m.backend === selected.backend);
        caption = sameAgent || !agent.logo ? name : '';
      } else {
        const branding = agent.logo ? [agent.name, agent.short, selected.backend].map(groupTitleKey) : [];
        caption = [...new Set([name, selected.role].filter(s => s && !branding.includes(groupTitleKey(s))))].join(' · ');
      }
    }
    const logos = shown.slice(0, 3).map(m => agentLogo(m.backend)).join('');
    const count = shown.length > 3 ? `<small>+${shown.length - 3}</small>` : '';
    const label = `${mode}，${identity}，查看协作拓扑并切换成员`;
    const chip = `<button type="button" class="m-mode-chip wb-team-switch" data-action="toggle-topo" aria-label="${esc(label)}" aria-expanded="${!state.topoCollapsed}" aria-controls="wb-g-collab" title="${esc(label)}">` +
      `<span class="wb-team-switch-mark" aria-hidden="true">${groupEmblem(g, members, { decorative: true })}</span><span class="wb-team-mode">${esc(mode)}</span><span class="wb-team-separator" aria-hidden="true"></span>` +
      (logos ? `<span class="wb-team-logos" aria-hidden="true">${logos}${count}</span>` : '') +
      (splitIdentity || (caption ? `<strong>${esc(caption)}</strong>` : '')) + icon('chevronDown') + '</button>';
    return `<header id="wb-stage-head" class="wb-stage-head m-group-bar wb-team-bar">${chip}</header>`;
  }

  function mountDesktopRailTopology(g = currentGroup()) {
    if (!usesDesktopRailTopology()) return;
    if (!g || state.selectedKind !== 'group' || state.selectedId !== g.id) return;
    const slot = document.querySelector(`#wb-rail-topo-slot[data-group-id="${CSS.escape(g.id)}"]`) || document.getElementById('wb-rail-topo-slot');
    if (!slot) return;
    const svg = topoElement(g);
    if (svg.parentElement !== slot) slot.replaceChildren(svg);
    updateTopology(g);
    const card = slot.closest('.wb-group-card.is-desktop-card');
    if (card && card.dataset.topoPendingOpen === '1') {
      delete card.dataset.topoPendingOpen;
      const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!reduced) void card.offsetHeight;
      card.classList.add('is-topo-open');
      if (!reduced) {
        card.classList.add('is-topo-expanding');
        if (card._topoExpandTimer) clearTimeout(card._topoExpandTimer);
        card._topoExpandTimer = setTimeout(() => {
          card._topoExpandTimer = 0;
          card.classList.remove('is-topo-expanding');
        }, 480);
      }
    }
  }

  function paintGroupTopology(g) {
    if (!g) return;
    if (usesDesktopRailTopology()) {
      mountDesktopRailTopology(g);
      return;
    }
    const section = document.getElementById('wb-g-collab');
    if (!section) return;
    section.classList.toggle('is-collapsed', state.topoCollapsed);
    section.hidden = state.topoCollapsed;
    if (!state.topoCollapsed) updateTopology(g);
    else if (transferLights.size) paintTransferLights();
  }

  function toggleGroupTopology() {
    if (usesDesktopRailTopology()) {
      const g = currentGroup();
      if (g) mountDesktopRailTopology(g);
      return;
    }
    const g = currentGroup();
    if (!g) return;
    state.topoCollapsed = !state.topoCollapsed;
    const trigger = document.querySelector('.wb-team-switch');
    trigger?.setAttribute('aria-expanded', String(!state.topoCollapsed));
    paintGroupTopology(g);
    if (!state.topoCollapsed) {
      renderGroupDrawers(g);
      queueGroupMemberSettings(g.id, state.groupData?.members || g.members || []);
    } else renderGroupDrawers(g);
  }

  function selectDesktopGroupTab(id, { focusComposer = false } = {}) {
    const g = currentGroup();
    const members = state.groupData?.members || g?.members || [];
    if (!g || !desktopTabView() || !members.some(m => m.threadId === id)) return;
    const prevId = pageMember(g)?.threadId;
    saveCurrentDraft();
    state.mobilePageId = id;
    state.groupEnteredMemberId = id;
    unseenReplies.delete(id);
    const clearedDone = markDesktopDoneSeen(id);
    state.composerPopover = null;
    saveGroupView(g);
    if (prevId !== id) {
      if (clearedDone) renderRail();
      renderStage();
      mountDesktopRailTopology(g);
      prepareNextHistory();
    } else {
      if (clearedDone) {
        renderRail();
        renderGroupStatusControls();
      }
      syncReplyNotice(g.id);
    }
    if (focusComposer) document.getElementById('wb-composer-input')?.focus({ preventScroll: true });
  }

  function showGroupMember(id) {
    const g = currentGroup();
    const members = state.groupData?.members || g?.members || [];
    if (!g || !members.some(m => m.threadId === id)) return;
    if (desktopTabView()) {
      selectDesktopGroupTab(id, { focusComposer: true });
      return;
    }
    saveCurrentDraft();
    if (!usesDesktopRailTopology()) state.topoCollapsed = true;
    state.groupViewMode = 'split';
    state.mobilePageId = id;
    state.groupEnteredMemberId = id;
    state.groupTargets = new Set([id]);
    state.composerPopover = null;
    const clearedDone = markDesktopDoneSeen(id);
    saveGroupView(g);
    if (clearedDone) renderRail();
    renderStage();
    if (isMobileWorkbench()) root.KhMobileWorkbench.goToMember(id);
    else {
      mountDesktopRailTopology(g);
      root.KhPaneLayout?.focus(document.querySelector('#wb-body-slot .wb-pane-board'), id);
      groupReader(id)?.closest('.wb-member-window')?.querySelector('.wb-pane-input')?.focus({ preventScroll: true });
    }
    prepareNextHistory();
    if (isMobileWorkbench()) document.querySelector('.wb-team-switch')?.focus({preventScroll:true});
  }

  function setGroupLayout(mode) {
    const allowed = isMobileWorkbench() ? ['timeline', 'split'] : ['timeline', 'tabs', 'split'];
    const g = currentGroup();
    if (!g || !allowed.includes(mode) || state.groupViewMode === mode) return;
    saveCurrentDraft();
    state.composerPopover = null;
    if (mode === 'tabs' && !state.mobilePageId) {
      const members = state.groupData?.members || g.members || [];
      const firstTarget = [...state.groupTargets].find(id => members.some(m => m.threadId === id));
      state.mobilePageId = firstTarget || members[0]?.threadId || null;
    }
    state.groupViewMode = mode;
    state.groupEnteredMemberId = null;
    saveGroupView(g);
    renderStage();
    if (usesDesktopRailTopology()) mountDesktopRailTopology(g);
    prepareNextHistory();
  }

  const SVGNS = 'http://www.w3.org/2000/svg';
  const topo = { groupId: null, el: null, nodes: new Map(), edges: new Map(), pulses: new Map(), flows: new Map() };
  const transferLights = new Map();
  let transferTimer, transferSnapshotSeq = -1, connectorClockOffset = 0;

  function resetTransferLights() {
    transferLights.clear();
    clearTimeout(transferTimer);
    transferSnapshotSeq = -1;
  }

  const recentOrbLaunches = new Map();
  const deployHitTimers = new WeakMap();

  function ensureOrbLayer() {
    let layer = document.getElementById('wb-orb-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'wb-orb-layer';
      layer.className = 'wb-orb-layer';
      layer.setAttribute('aria-hidden', 'true');
      document.body.appendChild(layer);
    }
    return layer;
  }

  function resolveGroupDeployTargets(g, explicitTargets) {
    if (!g) return [];
    const members = state.groupData?.members || g.members || [];
    const ids = members.map(m => m.threadId).filter(Boolean);
    if (!ids.length) return [];
    if (Array.isArray(explicitTargets) && explicitTargets.length) {
      const valid = new Set(ids);
      return [...new Set(explicitTargets.filter(id => valid.has(id)))];
    }
    const mode = groupMode(g);
    if (mode === 'supervisor' && g.supervisorId && ids.includes(g.supervisorId)) return [g.supervisorId];
    if (mode === 'pipeline') {
      const order = [...(g.pipelineOrder || []).filter(id => ids.includes(id)), ...ids.filter(id => !(g.pipelineOrder || []).includes(id))];
      return order[0] ? [order[0]] : [];
    }
    if (mode === 'parallel' || mode === 'free') return ids;
    return [];
  }

  function getOrbOriginPoint(sourceEl) {
    const candidates = [
      sourceEl,
      document.querySelector('#wb-g-composer [data-action="send-group"]'),
      document.getElementById('wb-composer-input'),
      document.getElementById('wb-g-composer'),
      document.getElementById('wb-body-slot'),
    ];
    for (const el of candidates) {
      if (!el || !el.isConnected) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
      }
    }
    return null;
  }

  function getTopoNodeViewportCenter(groupId, targetThreadId) {
    if (!groupId || !targetThreadId) return null;
    if (topo.groupId !== groupId || !topo.el || !topo.el.isConnected) return null;
    const nodeEl = topo.nodes.get(targetThreadId);
    if (!nodeEl || !nodeEl.isConnected) return null;
    const tile = nodeEl.querySelector('.wb-topo-tile') || nodeEl;
    const r = tile.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5, nodeEl };
  }

  function pulseTopoDeployHit(nodeEl) {
    if (!nodeEl || !nodeEl.isConnected) return;
    const prev = deployHitTimers.get(nodeEl);
    if (prev) clearTimeout(prev);
    nodeEl.classList.remove('is-deploy-hit');
    // Force reflow so rapid consecutive deployments re-trigger the landing burst.
    void nodeEl.getBoundingClientRect();
    nodeEl.classList.add('is-deploy-hit');
    deployHitTimers.set(nodeEl, setTimeout(() => {
      nodeEl.classList.remove('is-deploy-hit');
      deployHitTimers.delete(nodeEl);
    }, 950));
  }

  function flyDeployOrb(startPoint, groupId, targetThreadId, { delayMs = 0, durationMs = 620 } = {}) {
    if (!usesDesktopRailTopology() || !startPoint || !groupId || !targetThreadId) return;
    const key = groupId + ':' + targetThreadId;
    recentOrbLaunches.set(key, Date.now());
    const startFlight = () => {
      const dest = getTopoNodeViewportCenter(groupId, targetThreadId);
      if (!dest) return;
      const reduced = root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      if (reduced) {
        pulseTopoDeployHit(dest.nodeEl);
        return;
      }
      const layer = ensureOrbLayer();
      const orb = document.createElement('div');
      orb.className = 'wb-deploy-orb';
      orb.dataset.orbTarget = targetThreadId;
      orb.dataset.groupId = groupId;
      const tails = [0, 1, 2].map((idx) => {
        const t = document.createElement('span');
        t.className = `wb-deploy-orb-tail t${idx}`;
        orb.appendChild(t);
        return t;
      });
      const core = document.createElement('span');
      core.className = 'wb-deploy-orb-core';
      orb.appendChild(core);
      layer.appendChild(orb);

      const x0 = startPoint.x, y0 = startPoint.y;
      const x1 = dest.x, y1 = dest.y;
      const dist = Math.hypot(x1 - x0, y1 - y0);
      const lift = Math.min(118, Math.max(36, dist * 0.22));
      const cx = (x0 + x1) * 0.5;
      const cy = Math.min(y0, y1) - lift;
      const bezier = (u) => {
        const inv = 1 - u;
        return {
          x: inv * inv * x0 + 2 * inv * u * cx + u * u * x1,
          y: inv * inv * y0 + 2 * inv * u * cy + u * u * y1,
        };
      };
      const ease = (p) => p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      const t0 = performance.now();
      const paintAt = (p) => {
        const u = ease(Math.max(0, Math.min(1, p)));
        const head = bezier(u);
        const scale = 0.8 + Math.sin(u * Math.PI) * 0.36;
        core.style.transform = `translate3d(${head.x.toFixed(1)}px, ${head.y.toFixed(1)}px, 0) translate(-50%, -50%) scale(${scale.toFixed(2)})`;
        tails.forEach((tail, idx) => {
          const tu = Math.max(0, u - (idx + 1) * 0.048);
          const pt = bezier(tu);
          const alpha = Math.max(0, (1 - (idx + 1) * 0.24) * Math.sin(Math.min(1, u * 1.15) * Math.PI));
          const ts = Math.max(0.35, scale - (idx + 1) * 0.18);
          tail.style.opacity = alpha.toFixed(2);
          tail.style.transform = `translate3d(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px, 0) translate(-50%, -50%) scale(${ts.toFixed(2)})`;
        });
      };
      paintAt(0);
      const step = (nowTs) => {
        const elapsed = nowTs - t0;
        const progress = Math.min(1, elapsed / durationMs);
        paintAt(progress);
        if (progress < 1) {
          requestAnimationFrame(step);
        } else {
          orb.remove();
          const liveDest = getTopoNodeViewportCenter(groupId, targetThreadId) || dest;
          pulseTopoDeployHit(liveDest.nodeEl);
        }
      };
      requestAnimationFrame(step);
    };
    if (delayMs > 0) setTimeout(startFlight, delayMs);
    else startFlight();
  }

  function launchTaskDeployOrbs(g, targetIds, sourceEl = null) {
    if (!usesDesktopRailTopology() || !g || state.selectedKind !== 'group' || state.selectedId !== g.id) return;
    mountDesktopRailTopology(g);
    const list = resolveGroupDeployTargets(g, targetIds);
    if (!list.length) return;
    const origin = getOrbOriginPoint(sourceEl);
    if (!origin) return;
    list.forEach((tid, index) => {
      flyDeployOrb(origin, g.id, tid, { delayMs: index * 85, durationMs: 620 });
    });
  }

  function noteTransferEvent({ payload, seq, at }) {
    if (!payload?.id || !state.groups.some(g => g.id === payload.groupId)) return;
    if (payload.groupId === currentGroup()?.id && seq <= transferSnapshotSeq) return;
    const now = Date.now();
    const previous = transferLights.get(payload.id);
    if (seq <= (previous?.seq ?? -1)) return;
    // Historical events delivered after a reconnect must not light an idle link.
    if (!previous && at && now - (at + connectorClockOffset) > 5000) return;
    const end = payload.phase === 'start' ? now + 120000 : payload.phase === 'failed' ? now : Math.max(now, (previous?.started || now) + 1250);
    transferLights.set(payload.id, { ...payload, seq, started: previous?.started || now, end });
    paintTransferLights();
    if (payload.phase === 'start' && !previous && usesDesktopRailTopology() && payload.groupId === currentGroup()?.id && payload.toThreadId) {
      if (payload.fromThreadId) {
        const src = getTopoNodeViewportCenter(payload.groupId, payload.fromThreadId);
        if (src) flyDeployOrb(src, payload.groupId, payload.toThreadId, { durationMs: 440 });
      } else {
        const last = recentOrbLaunches.get(payload.groupId + ':' + payload.toThreadId) || 0;
        if (now - last > 1200) {
          const origin = getOrbOriginPoint(null);
          if (origin) flyDeployOrb(origin, payload.groupId, payload.toThreadId, { durationMs: 600 });
        }
      }
    }
  }

  function reconcileTransferLights(groupId, snapshot) {
    if (!Array.isArray(snapshot.transfers) || !Number.isFinite(snapshot.transferSeq) || snapshot.transferSeq < transferSnapshotSeq) return;
    transferSnapshotSeq = snapshot.transferSeq;
    if (snapshot.transferAt) connectorClockOffset = Date.now() - snapshot.transferAt;
    const active = new Set(snapshot.transfers.map(t => t.id));
    const now = Date.now();
    for (const [id, light] of transferLights) {
      if (light.groupId === groupId && light.seq <= snapshot.transferSeq && light.phase === 'start' && !active.has(id)) transferLights.delete(id);
    }
    for (const t of snapshot.transfers) {
      const prior = transferLights.get(t.id);
      if (t.groupId === groupId && !(prior?.seq > snapshot.transferSeq)) {
        transferLights.set(t.id, { ...t, seq: snapshot.transferSeq, phase: 'start', started: prior?.started || now, end: now + 120000 });
      }
    }
    paintTransferLights();
  }

  function paintTransferLights() {
    clearTimeout(transferTimer);
    const now = Date.now(), lit = new Map();
    let next = Infinity;
    for (const [id, t] of transferLights) {
      if (t.end <= now) { transferLights.delete(id); continue; }
      next = Math.min(next, t.end);
      if (t.groupId === topo.groupId && t.groupId === currentGroup()?.id && isTopologyVisible()) {
        const from = t.fromThreadId || 'me';
        lit.set(JSON.stringify([from, t.toThreadId]), { from, to: t.toThreadId });
      }
    }
    for (const svg of document.querySelectorAll('.wb-group-emblem[data-group-id]')) {
      const lights = [...transferLights.values()].filter(t => t.groupId === svg.dataset.groupId);
      if (!lights.length && !svg.hasAttribute('data-lit')) continue;
      svg.toggleAttribute('data-lit', Boolean(lights.length));
      for (const edge of svg.querySelectorAll('[data-from]')) {
        const match = lights.find(t => (t.fromThreadId || 'me') === edge.dataset.from && t.toThreadId === edge.dataset.to);
        const reverse = !match && edge.hasAttribute('data-peer') && lights.some(t => t.fromThreadId === edge.dataset.to && t.toThreadId === edge.dataset.from);
        edge.classList.toggle('is-flow', Boolean(match || reverse));
        edge.classList.toggle('is-reverse', Boolean(reverse));
      }
    }
    if (next < Infinity) transferTimer = setTimeout(paintTransferLights, Math.max(1, next - now));
    if (!topo.el) return;
    const layer = topo.el.querySelector('.wb-topo-flows');
    for (const [key, signal] of lit) {
      const edge = [...topo.edges.values()].find(p => p.dataset.from === signal.from && p.dataset.to === signal.to ||
        p.hasAttribute('marker-start') && p.dataset.from === signal.to && p.dataset.to === signal.from);
      if (!edge) { lit.delete(key); continue; }
      let flow = topo.flows.get(key);
      if (!flow) {
        flow = svgEl('path', { class: 'wb-topo-flow' });
        flow.dataset.from = signal.from;
        flow.dataset.to = signal.to;
        layer.appendChild(flow);
        topo.flows.set(key, flow);
      }
      flow.classList.toggle('is-reverse', edge.dataset.from !== signal.from);
      flow.setAttribute('d', edge.getAttribute('d'));
    }
    for (const [key, flow] of topo.flows) if (!lit.has(key)) { flow.remove(); topo.flows.delete(key); }
  }
  const TOPO_W = 640;
  const TOPO_H = 196;
  const CY = 82;  // node row; labels hang below the discs

  /** Where every node sits and which edges exist, per mode. */
  function topoLayout(g, members, { forEmblem = false } = {}) {
    const mode = groupMode(g);
    const nodes = new Map();
    const edges = [];
    const ids = members.map((m) => m.threadId);
    const compactRail = !forEmblem && usesDesktopRailTopology();
    if (compactRail) {
      const width = 256;
      const cx = width / 2;
      const colX = [64, width - 64];
      const placeGrid = (list, startY, rowGap = 48) => {
        list.forEach((id, i) => {
          const row = Math.floor(i / 2);
          const countInRow = Math.min(2, list.length - row * 2);
          const x = countInRow === 1 ? cx : colX[i % 2];
          nodes.set(id, { x, y: startY + row * rowGap });
        });
        return Math.max(1, Math.ceil(list.length / 2));
      };
      let height = 160;
      if (mode === 'supervisor' && ids.includes(g.supervisorId)) {
        const rest = ids.filter(id => id !== g.supervisorId);
        nodes.set('me', { x: cx, y: 18 });
        nodes.set(g.supervisorId, { x: cx, y: 60 });
        edges.push({ from: 'me', to: g.supervisorId, kind: 'ask' });
        const rows = rest.length ? placeGrid(rest, 114, 48) : 0;
        height = rest.length ? 114 + rows * 48 - 10 : 94;
        rest.forEach((id) => {
          edges.push({ from: g.supervisorId, to: id, kind: 'dispatch', bend: 9 });
          edges.push({ from: id, to: g.supervisorId, kind: 'report', bend: 14 });
        });
      } else if (mode === 'pipeline') {
        const order = [...(g.pipelineOrder || []).filter(id => ids.includes(id)), ...ids.filter(id => !(g.pipelineOrder || []).includes(id))];
        nodes.set('me', { x: cx, y: 18 });
        if (order.length <= 2) {
          order.forEach((id, i) => nodes.set(id, { x: cx, y: 64 + i * 50 }));
          height = 64 + Math.max(1, order.length) * 50 - 12;
        } else {
          order.forEach((id, i) => {
            const row = Math.floor(i / 2);
            const countInRow = Math.min(2, order.length - row * 2);
            const isLeft = row % 2 === 0 ? (i % 2 === 0) : (i % 2 === 1);
            const x = countInRow === 1 ? cx : (isLeft ? colX[0] : colX[1]);
            nodes.set(id, { x, y: 66 + row * 50 });
          });
          height = 66 + Math.ceil(order.length / 2) * 50 - 10;
        }
        if (order[0]) edges.push({ from: 'me', to: order[0], kind: 'ask' });
        for (let i = 0; i + 1 < order.length; i += 1) edges.push({ from: order[i], to: order[i + 1], kind: 'dispatch' });
      } else if (mode === 'teamwork') {
        nodes.set('me', { x: cx, y: 18 });
        const rows = placeGrid(ids, 72, 52);
        height = 72 + rows * 52 - 8;
        ids.forEach((id, i) => {
          edges.push({ from: 'me', to: id, kind: 'ask' });
          for (let j = 0; j < i; j++) {
            const a = nodes.get(ids[j]), b = nodes.get(id);
            const sameCol = Math.abs(a.x - b.x) < 10;
            edges.push({ from: ids[j], to: id, kind: 'peer', bidirectional: true, bend: sameCol ? 16 : 0 });
          }
        });
      } else if (mode === 'parallel') {
        nodes.set('me', { x: cx, y: 18 });
        const rows = placeGrid(ids, 70, 48);
        height = 70 + rows * 48 - 10;
        for (const id of ids) edges.push({ from: 'me', to: id, kind: 'ask', bend: 0 });
      } else {
        nodes.set('me', { x: cx, y: 18 });
        const rows = placeGrid(ids, 70, 48);
        height = 70 + rows * 48 - 10;
        for (const id of ids) edges.push({ from: 'me', to: id, kind: 'ask', bend: 0 });
        for (const r of g.relays || []) if (r.enabled && ids.includes(r.fromThreadId) && ids.includes(r.toThreadId)) edges.push({ from: r.fromThreadId, to: r.toThreadId, kind: 'relay', bend: 20 });
      }
      for (const [id, pos] of nodes) {
        pos.hw = id === 'me' ? 24 : 54;
        pos.hh = id === 'me' ? 12 : 18;
      }
      return { nodes, width, height, compact: true, edges: edges.map((e) => ({ ...e, id: JSON.stringify([e.kind, e.from, e.to]) })) };
    }
    let width = TOPO_W, height = TOPO_H;
    const spread = (list, x, top = 26, bottom = TOPO_H - 62) => list.forEach((id, i) => {
      const y = list.length === 1 ? CY : top + ((bottom - top) * i) / (list.length - 1);
      nodes.set(id, { x, y });
    });
    if (mode === 'supervisor' && ids.includes(g.supervisorId)) {
      width = isMobileWorkbench() ? 400 : 610;
      const rest = ids.filter(id => id !== g.supervisorId);
      const columns = rest.length === 1 ? 1 : isMobileWorkbench() ? 2 : Math.min(3, rest.length);
      height = 188 + Math.max(0, Math.ceil(rest.length / Math.max(1, columns)) - 1) * 62;
      nodes.set('me', { x: width / 2, y: 20 });
      nodes.set(g.supervisorId, { x: width / 2, y: 81 });
      edges.push({ from: 'me', to: g.supervisorId, kind: 'ask' });
      rest.forEach((id,i) => {
        const row = Math.floor(i / columns), count = Math.min(columns, rest.length - row * columns);
        nodes.set(id,{ x: (i % columns + .5) * width / count, y: 157 + row * 62 });
        edges.push({ from: g.supervisorId, to: id, kind: 'dispatch', bend: 10 });
        edges.push({ from: id, to: g.supervisorId, kind: 'report', bend: 17 });
      });
    } else if (mode === 'pipeline') {
      const order = [...(g.pipelineOrder || []).filter((id) => ids.includes(id)), ...ids.filter((id) => !(g.pipelineOrder || []).includes(id))];
      nodes.set('me', { x: 48, y: CY });
      const step = order.length > 1 ? (TOPO_W - 150) / (order.length - 1) : 0;
      order.forEach((id, i) => nodes.set(id, { x: order.length > 1 ? 140 + step * i : TOPO_W / 2, y: CY + (i % 2 ? 16 : -16) }));
      if (order[0]) edges.push({ from: 'me', to: order[0], kind: 'ask' });
      for (let i = 0; i + 1 < order.length; i += 1) edges.push({ from: order[i], to: order[i + 1], kind: 'dispatch' });
    } else if (mode === 'teamwork') {
      width = isMobileWorkbench() ? 400 : 610;
      const n = ids.length, cx = width / 2, side = width * .21;
      height = n < 3 ? 142 : n > 4 ? 60 + Math.ceil(n / 2) * 61 : 223;
      const cy = height / 2;
      nodes.set('me', { x: cx, y: n < 3 ? 28 : cy });
      ids.forEach((id, i) => {
        let x, y;
        if (n < 3) { x = (i + .5) * width / n; y = 99; }
        else if (n === 3) { x = [cx, width - side, side][i]; y = i ? 186 : 32; }
        else {
          const rows = Math.ceil(n / 2);
          x = i % 2 ? width - side : side;
          y = 37 + (height - 74) * Math.floor(i / 2) / (rows - 1);
        }
        nodes.set(id, { x, y });
        edges.push({ from: 'me', to: id, kind: 'ask' });
        for (let j = 0; j < i; j++) {
          // A chord across the centre curves around the user's node.
          const a = nodes.get(ids[j]);
          const acrossCenter = Math.abs((a.x + x) / 2 - cx) < 10 && Math.abs((a.y + y) / 2 - cy) < 24;
          edges.push({ from: ids[j], to: id, kind: 'peer', bidirectional: true, bend: acrossCenter ? 54 : 0 });
        }
      });
    } else if (mode === 'parallel') {
      nodes.set('me', { x: 90, y: CY });
      spread(ids, 420);
      for (const id of ids) edges.push({ from: 'me', to: id, kind: 'ask', bend: 0 });
    } else {
      const cy = CY;
      nodes.set('me', { x: TOPO_W / 2, y: cy });
      ids.forEach((id, i) => {
        const a = Math.PI + (2 * Math.PI * i) / Math.max(1, ids.length);
        nodes.set(id, { x: TOPO_W / 2 + Math.cos(a) * 240, y: cy + Math.sin(a) * 50 });
      });
      for (const id of ids) edges.push({ from: 'me', to: id, kind: 'ask', bend: 0 });
      for (const r of g.relays || []) if (r.enabled && ids.includes(r.fromThreadId) && ids.includes(r.toThreadId)) edges.push({ from: r.fromThreadId, to: r.toThreadId, kind: 'relay', bend: 30 });
    }
    for (const [id, pos] of nodes) {
      pos.hw = id === 'me' ? 27 : isMobileWorkbench() ? 58 : 73;
      pos.hh = id === 'me' ? 14 : 21;
    }
    return { nodes, width, height, edges: edges.map((e) => ({ ...e, id: JSON.stringify([e.kind, e.from, e.to]) })) };
  }

  const memberColor = m => /^#[0-9a-f]{6}$/i.test(m?.color) ? m.color : agentInfo(m?.backend).color;

  function miniatureArrow(node, control) {
    const dx = control.x - node.x, dy = control.y - node.y;
    const length = Math.hypot(dx, dy);
    if (length < 4) return '';
    const ux = dx / length, uy = dy / length;
    const x = node.x + ux * 4.6, y = node.y + uy * 4.6;
    const bx = x + ux * 2.2, by = y + uy * 2.2;
    return `<path d="M${bx - uy * 1.25},${by + ux * 1.25} L${x},${y} ${bx + uy * 1.25},${by - ux * 1.25}" fill="none" stroke="currentColor" stroke-width="1"/>`;
  }

  function groupEmblem(g, members = g.members || [], { decorative = false } = {}) {
    const { nodes, edges } = topoLayout(g, members, { forEmblem: true });
    const points = [...nodes.values()];
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    const minX = Math.min(...xs), minY = Math.min(...ys);
    const dx = Math.max(...xs) - minX, dy = Math.max(...ys) - minY;
    const height = groupMode(g) === 'pipeline' ? 12 : 25;
    const xy = id => {
      const p = nodes.get(id);
      return { x: dx > 0.01 ? 5 + 30 * (p.x - minX) / dx : 20, y: dy > 0.01 ? 18 - height / 2 + height * (p.y - minY) / dy : 18 };
    };
    const lines = edges.map(e => {
      const a = xy(e.from), b = xy(e.to);
      const dash = e.kind === 'relay' || e.kind === 'peer' ? ' stroke-dasharray="2.4 1.6"' : '';
      const curved = e.kind === 'report' || e.bend && e.kind === 'peer';
      const control = { x: (a.x+b.x)/2, y: (a.y+b.y)/2 + (curved ? 7 : 0) };
      const path = `M${a.x},${a.y} Q${control.x},${control.y} ${b.x},${b.y}`;
      const tips = groupMode(g) === 'teamwork' ? miniatureArrow(b, control) + (e.bidirectional ? miniatureArrow(a, control) : '') : '';
      return `<path class="wb-emblem-edge" data-from="${esc(e.from)}" data-to="${esc(e.to)}"${e.bidirectional ? ' data-peer' : ''} d="${path}" fill="none" stroke="currentColor" stroke-width="1.35"${dash}/>` + tips;
    }).join('');
    const discs = [...nodes.keys()].map(id => {
      const { x, y } = xy(id);
      if (id === 'me') return `<path d="M${x},${y-3.8}l3.8,3.8 -3.8,3.8 -3.8,-3.8Z" fill="currentColor"/>`;
      const member = members.find(m => m.threadId === id);
      const color = memberColor(member);
      const leader = groupMode(g) === 'supervisor' && id === g.supervisorId;
      const running = isBusyStatus(member?.status || state.threads.find(t => t.id === id)?.status);
      return (running ? `<circle class="wb-emblem-busy" data-member="${esc(id)}" cx="${x}" cy="${y}" r="5.4"/>` : '') +
        (leader ? `<circle cx="${x}" cy="${y}" r="5" fill="none" stroke="currentColor" stroke-width="1.4"/>` : '') +
        `<circle cx="${x}" cy="${y}" r="${nodes.size > 6 ? 2.4 : 3.3}" fill="${color}"/>`;
    }).join('');
    const label = (MODES.find(m => m.id === groupMode(g)) || MODES[0]).label;
    const a11y = decorative ? 'aria-hidden="true"' : `role="img" aria-label="${label}，${members.length} 位成员"`;
    return `<svg class="wb-group-emblem" data-group-id="${esc(g.id || '')}" viewBox="0 0 40 36" ${a11y}>${lines}${discs}</svg>`;
  }

  /** Same command shape in every state (M … Q … …) so CSS can morph `d` between modes. */
  function edgePath(a, b, bend = 0) {
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy) || 1;
    const cx = (a.x + b.x) / 2 - dy / length * bend, cy = (a.y + b.y) / 2 + dx / length * bend;
    function port(p) {
      const vx = cx - p.x, vy = cy - p.y;
      const t = Math.min((p.hw + 4) / (Math.abs(vx) || .01), (p.hh + 4) / (Math.abs(vy) || .01));
      return (p.x + vx * t).toFixed(1) + ' ' + (p.y + vy * t).toFixed(1);
    }
    return 'M ' + port(a) + ' Q ' + cx.toFixed(1) + ' ' + cy.toFixed(1) + ' ' + port(b);
  }

  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  }

  function topoElement(g) {
    if (topo.groupId === g.id && topo.el) return topo.el;
    const svg = svgEl('svg', { class: 'wb-topo', viewBox: `0 0 ${TOPO_W} ${TOPO_H}`, role: 'group', 'aria-label': '协作拓扑' });
    const defs = svgEl('defs');
    for (const kind of ['ask', 'dispatch', 'report', 'relay', 'peer']) {
      const marker = svgEl('marker', { id: `wb-arrow-${kind}`, viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' });
      marker.appendChild(svgEl('path', { d: 'M 1 1 L 9 5 L 1 9', class: `wb-topo-arrow ${kind}` }));
      defs.appendChild(marker);
    }
    svg.appendChild(defs);
    svg.appendChild(svgEl('g', { class: 'wb-topo-edges' }));
    svg.appendChild(svgEl('g', { class: 'wb-topo-pulses', 'aria-hidden': 'true' }));
    svg.appendChild(svgEl('g', { class: 'wb-topo-flows', 'aria-hidden': 'true' }));
    svg.appendChild(svgEl('g', { class: 'wb-topo-nodes' }));
    Object.assign(topo, { groupId: g.id, el: svg, nodes: new Map(), edges: new Map(), pulses: new Map(), flows: new Map() });
    return svg;
  }

  function shortElapsed(ts, now = Date.now()) {
    const value = Number(ts);
    if (!Number.isFinite(value) || value <= 0) return '';
    const sec = Math.max(0, Math.floor((now - value) / 1000));
    if (sec < 60) return '<1m';
    if (sec < 3600) return `${Math.floor(sec / 60)}m`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h`;
    if (sec < 86400 * 365) return `${Math.floor(sec / 86400)}d`;
    return `${Math.floor(sec / (86400 * 365))}y`;
  }

  function memberDoneTimestamp(member, thread, entries) {
    const id = member?.threadId;
    let ts = Math.max(
      Number(state.recentDone.get(id)) || 0,
      Number(state.lastDoneAt.get(id)) || 0,
      Number(member?.completedAt) || 0,
      Number(member?.updatedAt) || 0,
      Number(thread?.updatedAt) || 0,
    );
    if (!ts && Array.isArray(entries)) {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const e = entries[i];
        if (e?.threadId === id && Number(e.at) > 0) {
          ts = Number(e.at);
          break;
        }
      }
    }
    return ts;
  }

  /** Move existing nodes and re-route edges in place, so mode changes animate. */
  function updateTopology(g) {
    const svg = topoElement(g);
    const members = state.groupData?.members || g.members || [];
    const waiting = new Set(state.groupData?.round?.waiting || []);
    const { nodes, edges, width, height, compact } = topoLayout(g, members);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.dataset.mode = groupMode(g);
    svg.dataset.groupId = g.id;
    svg.classList.toggle('is-rail-compact', Boolean(compact));
    svg.style.setProperty('--wb-topo-ratio', `${width} / ${height}`);
    const edgeLayer = svg.querySelector('.wb-topo-edges');
    const pulseLayer = svg.querySelector('.wb-topo-pulses');
    const nodeLayer = svg.querySelector('.wb-topo-nodes');
    const mode = groupMode(g);
    const busyIds = new Set();
    const threadById = new Map(state.threads.map((t) => [t.id, t]));
    const entries = state.groupData?.entries || null;
    const now = Date.now();
    let nodeIndex = 0;

    for (const [id, pos] of nodes) {
      let node = topo.nodes.get(id);
      const member = members.find((m) => m.threadId === id);
      if (!node) {
        node = svgEl('g', { class: 'wb-topo-node' });
        node.dataset.id = id;
        if (member) {
          node.dataset.action = 'topo-node';
          node.setAttribute('role','button');
          node.setAttribute('tabindex','0');
        }
        const card = svgEl('g', { class: 'wb-topo-card' });
        card.append(svgEl('rect', {class:'wb-topo-signal', 'aria-hidden':'true'}), svgEl('rect', {class:'wb-topo-tile'}),
          svgEl('text', {class:'wb-topo-initial', 'text-anchor':'middle', y:4}),
          svgEl('image', {class:'wb-topo-brand', y:-12, width:24, height:24}),
          svgEl('text', {class:'wb-topo-label'}), svgEl('text', {class:'wb-topo-sub'}),
          svgEl('text', {class:'wb-topo-age', 'text-anchor':'end'}),
          svgEl('circle', {class:'wb-topo-halo', r:5}), svgEl('circle', {class:'wb-topo-led', r:2.6}));
        node.append(svgEl('title'), card);
        nodeLayer.appendChild(node);
        topo.nodes.set(id, node);
      }
      const info = member && agentInfo(member.backend);
      const name = member ? memberLabel(member) : '你';
      const role = member ? (member.role && member.role !== name ? member.role : info.short) : '';
      const busy = Boolean(member && isBusyStatus(member.status));
      if (busy) busyIds.add(id);
      node.style.setProperty('--agent', member ? memberColor(member) : 'var(--wb-ink)');
      node.setAttribute('transform', 'translate(' + pos.x + ' ' + pos.y + ')');
      const tile = node.querySelector('.wb-topo-tile');
      for (const rect of [tile, node.querySelector('.wb-topo-signal')]) {
        for (const [key,value] of Object.entries({x:-pos.hw,y:-pos.hh,width:2*pos.hw,height:2*pos.hh,rx:member?(compact?8:10):(compact?12:14)})) rect.setAttribute(key,value);
      }
      node.style.setProperty('--topo-arrival', `${Math.min(nodeIndex++, 8) * 65}ms`);
      const brand=node.querySelector('image'), initial=node.querySelector('.wb-topo-initial');
      const logoSize = compact ? 18 : 24;
      brand.setAttribute('width', logoSize);
      brand.setAttribute('height', logoSize);
      brand.setAttribute('y', -logoSize / 2);
      if (info?.logo) brand.setAttribute('href',info.logo); else brand.removeAttribute('href');
      brand.setAttribute('x', -pos.hw + (compact ? 7 : 9));
      initial.textContent = member && !info.logo ? name.slice(0,1) : '';
      initial.setAttribute('x', -pos.hw + (compact ? 16 : 21));
      const label=node.querySelector('.wb-topo-label'), sub=node.querySelector('.wb-topo-sub');
      const ageEl = node.querySelector('.wb-topo-age');
      const idle = member && !busy && !isWaitingStatus(member.status) && !isErrorStatus(member.status);
      const doneAt = idle ? memberDoneTimestamp(member, threadById.get(id), entries) : 0;
      const ageText = doneAt ? shortElapsed(doneAt, now) : '';
      const labelX = member ? -pos.hw + (compact ? 30 : 40) : 0;
      // Constrain long mixed-script names to the actual tile, keeping the full name accessible.
      const fit = (value, units) => {
        let length=0, text='';
        for (const ch of value) { length += ch.codePointAt(0)>255 ? 1 : .54; if(length > units) return text + '…'; text += ch; }
        return text;
      };
      label.textContent = fit(name, compact ? (2*pos.hw-38)/11 : (2*pos.hw-52)/13);
      if (!member) label.textContent=name;
      label.setAttribute('x',labelX); label.setAttribute('y',member ? -1 : (compact ? 3.5 : 4));
      label.setAttribute('text-anchor',member ? 'start' : 'middle');
      const ageReserve = ageText ? Math.ceil(ageText.length * (compact ? 5.4 : 6.0)) + (compact ? 4 : 6) : 0;
      sub.textContent = fit(role, compact ? Math.max(2, (2*pos.hw-36-ageReserve)/9.2) : Math.max(2, (2*pos.hw-50-ageReserve)/10));
      sub.setAttribute('x',labelX); sub.setAttribute('y', compact ? 11 : 13);
      if (ageEl) {
        ageEl.textContent = ageText;
        ageEl.setAttribute('x', pos.hw - (compact ? 6 : 8));
        ageEl.setAttribute('y', compact ? 11 : 13);
      }
      node.querySelector('title').textContent = member ? [name,role,info.short,busy?'运行中':(ageText ? `${ageText}前完成` : idle && !isMobileWorkbench() ? '已完成' : '')].filter(Boolean).join(' · ') : name;
      if (member) node.setAttribute('aria-label','切换到' + name + '的对话');
      for (const lamp of node.querySelectorAll('circle')) { lamp.setAttribute('cx',pos.hw-(compact?6.5:8));lamp.setAttribute('cy',-pos.hh+(compact?6:7)); }
      node.classList.toggle('is-me',!member);
      node.classList.toggle('is-selected',Boolean(member && groupFocusMember(g,members)?.threadId===id));
      node.classList.toggle('is-supervisor',mode==='supervisor' && id===g.supervisorId);
      node.classList.toggle('is-busy',busy);
      node.classList.toggle('is-waiting',waiting.has(id));
    }
    for (const [id,node] of topo.nodes) if (!nodes.has(id)) { node.remove(); topo.nodes.delete(id); }

    const keep = new Set();
    let edgeIndex = 0;
    for (const e of edges) {
      const a = nodes.get(e.from); const b = nodes.get(e.to);
      if (!a || !b) continue;
      keep.add(e.id);
      const d = edgePath(a, b, e.bend ?? 0);
      let path = topo.edges.get(e.id);
      if (!path) {
        path = svgEl('path', { class: `wb-topo-edge ${e.kind}`, 'marker-end': `url(#wb-arrow-${e.kind})`, pathLength: '100' });
        path.dataset.from = e.from;
        path.dataset.to = e.to;
        if (e.bidirectional) path.setAttribute('marker-start', `url(#wb-arrow-${e.kind})`);
        edgeLayer.appendChild(path);
        topo.edges.set(e.id, path);
      }
      path.style.setProperty('--edge-arrival', `${90 + Math.min(edgeIndex, 10) * 55}ms`);
      path.setAttribute('d', d);
      if (pulseLayer) {
        let pulse = topo.pulses.get(e.id);
        if (!pulse) {
          pulse = svgEl('path', { class: `wb-topo-pulse ${e.kind}`, pathLength: '100' });
          pulse.dataset.from = e.from;
          pulse.dataset.to = e.to;
          pulseLayer.appendChild(pulse);
          topo.pulses.set(e.id, pulse);
        }
        const busyLink = ((e.kind === 'ask' || e.kind === 'dispatch' || e.kind === 'relay') && busyIds.has(e.to)) ||
          (e.kind === 'report' && busyIds.has(e.from));
        pulse.classList.toggle('is-busy-link', busyLink);
        pulse.classList.toggle('is-peer-bidir', Boolean(e.bidirectional));
        pulse.style.setProperty('--pulse-delay', `${(edgeIndex % 6) * 320}ms`);
        pulse.setAttribute('d', d);
      }
      edgeIndex += 1;
    }
    for (const [id, path] of topo.edges) {
      if (keep.has(id)) continue;
      path.remove();
      topo.edges.delete(id);
    }
    for (const [id, pulse] of topo.pulses) {
      if (keep.has(id)) continue;
      pulse.remove();
      topo.pulses.delete(id);
    }
    paintTransferLights();
  }


  /** A card the user confirms before anything is sent. */
  function renderCard(g, sug) {
    const id = esc(sug.id);
    const dot = (backend) => `<span class="wb-dot" style="--agent:${esc(agentInfo(backend).color)}"></span>`;
    const ignore = `<button type="button" class="wb-ghost" data-action="relay-resolve" data-sug-id="${id}" data-approve="0">忽略</button>`;
    if (sug.type === 'dispatch') {
      return (
        `<div class="wb-card">` +
          `<div class="wb-card-head"><span>${dot(sug.fromBackend)}主管 ${esc(sug.fromName || sug.fromRole)} 拆出了 ${sug.items.length} 项任务 · 第 ${sug.round || 1} 轮</span>${ignore}</div>` +
          sug.items.map((it, i) => (
            `<label class="wb-dispatch-row ${it.toThreadId ? '' : 'is-missing'}">` +
              `<input type="checkbox" id="wb-dispchk-${id}-${i}" ${it.toThreadId ? 'checked' : 'disabled'}>` +
              `<span class="wb-dispatch-to">${it.toThreadId ? dot(it.backend) : ''}${esc(memberLabel(it))}${it.toThreadId ? '' : '（请用群内唯一名称指定成员）'}</span>` +
              `<textarea id="wb-disptxt-${id}-${i}" rows="2" ${it.toThreadId ? '' : 'disabled'}>${esc(it.text)}</textarea>` +
            `</label>`
          )).join('') +
          `<div class="wb-card-foot"><button type="button" class="wb-primary" data-action="relay-resolve" data-sug-id="${id}" data-approve="1">确认派发</button></div>` +
        `</div>`
      );
    }
    if (sug.type === 'report') {
      return (
        `<div class="wb-card">` +
          `<div class="wb-card-head"><span>${dot(sug.toBackend)}${sug.items.length} 位成员已完成，汇报给主管 ${esc(sug.toName || sug.toRole)} · 第 ${sug.round || 1} 轮</span>${ignore}</div>` +
          sug.items.map((it) => `<div class="wb-report-row"><span class="wb-dispatch-to">${dot(it.backend)}${esc(memberLabel(it))}</span><span class="wb-report-text">${esc(String(it.text || '').slice(0, 220))}</span></div>`).join('') +
          `<div class="wb-card-foot">` +
            `<input type="text" id="wb-relay-inst-${id}" placeholder="给主管的补充（可不填）">` +
            `<button type="button" class="wb-primary" data-action="relay-resolve" data-sug-id="${id}" data-approve="1">交给主管</button>` +
          `</div>` +
        `</div>`
      );
    }
    const title = sug.type === 'summary' ? '交接摘要写好了' : sug.type === 'pipeline' ? '接力' : '接力建议';
    return (
      `<div class="wb-card">` +
        `<div class="wb-card-head"><span>${title}：${dot(sug.fromBackend)}${esc(sug.fromName || sug.fromRole)}${sug.type === 'summary' ? '' : ' 做完了'} → ${dot(sug.toBackend)}${esc(sug.toName || sug.toRole)}</span>${ignore}</div>` +
        `<div class="wb-card-preview">${esc((sug.sourceText || '').slice(0, 320))}</div>` +
        `<div class="wb-card-foot">` +
          `<input type="text" id="wb-relay-inst-${id}" value="${esc(sug.instruction || '')}" placeholder="给下一位的指令">` +
          (sug.type === 'summary' ? '' : `<button type="button" class="wb-ghost" data-action="relay-resolve" data-sug-id="${id}" data-approve="1" data-ask-summary="1" title="先让 ${esc(sug.fromName || sug.fromRole)} 写一段交接摘要，写好后再交接">先要摘要</button>`) +
          `<button type="button" class="wb-primary" data-action="relay-resolve" data-sug-id="${id}" data-approve="1">确认交接</button>` +
        `</div>` +
      `</div>`
    );
  }

  function buildMemberStrip(g) {
    const members = state.groupData?.members || g.members || [];
    return (
      `<div class="wb-member-strip">` +
        members.map((m) => {
          const info = agentInfo(m.backend);
          const selectedSettings = memberDisplaySettings(m);
          const busy = isBusyStatus(m.status);
          const drv = m.driverMode === 'foreground' ? ' · 前台' : m.driverMode === 'background' ? ' · 后台' : '';
          const isSup = groupMode(g) === 'supervisor' && m.threadId === g.supervisorId;
          return (
            `<span class="wb-member-chip" data-group-id="${esc(g.id)}" data-thread-id="${esc(m.threadId)}">` +
              `<button type="button" class="wb-member-main" data-action="select-thread" data-id="${esc(m.threadId)}" title="${esc(memberLabel(m))} · ${esc(m.role)} · ${esc(m.title || '')}${m.roleNote ? `\n职责：${esc(m.roleNote)}` : ''}">` +
                `<span class="wb-dot" style="--agent:${esc(info.color)}"></span>` +
                `<span class="wb-member-role">${esc(memberLabel(m))}</span>` +
                (isSup ? `<span class="wb-member-tag">主管</span>` : '') +
                `<span class="wb-meta">${m.name && m.role !== m.name ? esc(m.role) + ' · ' : ''}${esc(info.short)}<span data-wb-member-settings="${esc(m.threadId)}" data-wb-member-settings-kind="model">${selectedSettings.model ? ` · ${esc(selectedSettings.model)}` : ''}</span>${drv}</span>` +
                statusDotHtml(isMobileWorkbench() && busy ? 'running' : desktopStatus(m)) +
              `</button>` +
              `<button type="button" class="wb-icon-btn" data-action="rename-member" data-thread-id="${esc(m.threadId)}" data-group-id="${esc(g.id)}" title="重命名${esc(memberLabel(m))}" aria-label="重命名${esc(memberLabel(m))}">${icon('pencil')}</button>` +
              `<button type="button" class="wb-icon-btn" data-action="open-member-settings" data-thread-id="${esc(m.threadId)}" data-group-id="${esc(g.id)}" title="模型、思考强度、权限、驱动方式和职责">${icon('sliders')}</button>` +
              (busy ? stopButton('stop-member', [m.threadId]) : '') +
            `</span>`
          );
        }).join('') +
        `<button type="button" class="wb-ghost" data-action="open-new-member" data-group-id="${esc(g.id)}" title="加入已有对话或新开对话">${icon('plus')}新成员</button>` +
      `</div>`
    );
  }

  /** 并行协作: files two members both changed (or one changed in another's area), found by the connector without a model. */
  function conflictBanner(g) {
    const list = groupMode(g) === 'teamwork' ? (g.conflicts || []) : [];
    if (!list.length) return '';
    const text = list.slice(0, 3).map((c) => c.kind === 'both' ? `${c.file}（${c.roles.join('、')} 都改过）` : `${c.file}（${c.roles[0]} 改了 ${c.owner} 负责的文件）`).join('；');
    return (
      `<div class="wb-conflict">` +
        `<span class="wb-conflict-ico">${icon('alert')}</span>` +
        `<span class="wb-conflict-text">需要衔接：${esc(text)}${list.length > 3 ? ` 等 ${list.length} 处` : ''}</span>` +
        `<button type="button" class="wb-btn-mini" data-action="conflict-handoff">让成员衔接</button>` +
        `<button type="button" class="wb-ghost" data-action="conflict-clear">已处理</button>` +
      `</div>`
    );
  }

  function buildGroupTabBar(g) {
    const members = state.groupData?.members || g.members || [];
    const active = pageMember(g);
    const activeId = active?.threadId || '';
    return (
      `<div class="wb-group-tabs" role="tablist" aria-label="成员标签页">` +
        `<div class="wb-group-tabs-list">` +
          members.map((m) => {
            const info = agentInfo(m.backend);
            const isSel = m.threadId === activeId;
            const busy = isBusyStatus(m.status);
            const phase = desktopStatus(m);
            const unread = !isSel && unseenReplies.has(m.threadId);
            const isSup = groupMode(g) === 'supervisor' && m.threadId === g.supervisorId;
            const roleText = m.role && m.role !== memberLabel(m) ? m.role : '';
            const statusDot = statusDotHtml(phase) +
              (unread && (!phase || phase === 'done') ? `<span class="wb-gtab-unread" title="有新回复"></span>` : '');
            return (
              `<div class="wb-gtab-item ${isSel ? 'is-active' : ''} ${busy ? 'is-busy' : ''}" data-group-id="${esc(g.id)}" data-thread-id="${esc(m.threadId)}">` +
                `<button type="button" class="wb-gtab-btn" role="tab" aria-selected="${isSel}" tabindex="${isSel ? '0' : '-1'}" data-action="group-tab" data-id="${esc(m.threadId)}" title="${esc(memberLabel(m))}${roleText ? ` · ${esc(roleText)}` : ''} · ${esc(info.name)}（双击或右键重命名）">` +
                  agentLogo(m.backend, 'is-xs') +
                  `<span class="wb-gtab-name">${esc(memberLabel(m))}</span>` +
                  (isSup ? `<span class="wb-member-tag">主管</span>` : '') +
                  (roleText ? `<span class="wb-gtab-role">${esc(roleText)}</span>` : '') +
                  statusDot +
                `</button>` +
                (isSel
                  ? `<button type="button" class="wb-icon-btn wb-gtab-rename" data-action="rename-member" data-thread-id="${esc(m.threadId)}" data-group-id="${esc(g.id)}" title="重命名${esc(memberLabel(m))}" aria-label="重命名${esc(memberLabel(m))}">${icon('pencil')}</button>` +
                    `<button type="button" class="wb-icon-btn wb-gtab-gear" data-action="open-member-settings" data-thread-id="${esc(m.threadId)}" data-group-id="${esc(g.id)}" title="${esc(memberLabel(m))}的模型、思考强度与权限">${icon('sliders')}</button>`
                  : '') +
              `</div>`
            );
          }).join('') +
        `</div>` +
        `<button type="button" class="wb-ghost wb-gtab-add" data-action="open-new-member" data-group-id="${esc(g.id)}" title="加入已有对话或新开对话">${icon('plus')}新成员</button>` +
      `</div>`
    );
  }

  function renderGroupDrawers(g) {
    const members = state.groupData?.members || g.members || [];
    const topStrip = !isMobileWorkbench()
      ? (state.groupViewMode === 'split' ? '' : state.groupViewMode === 'tabs' ? buildGroupTabBar(g) : buildMemberStrip(g))
      : buildMemberStrip(g);
    const strip = topStrip + conflictBanner(g);
    const banners = (g.pendingRelays || []).map((sug) => renderCard(g, sug)).join('');

    let drawer = '';
    if (state.groupDrawer === 'brief') {
      drawer =
        `<div class="wb-drawer">` +
          `<div class="wb-drawer-grid">` +
            `<div>` +
              `<label>群组目标</label>` +
              `<input id="wb-brief-goal" type="text" value="${esc(g.goal || '')}" placeholder="例如：把 Token 统计页从方案、代码实现到测试全部闭环">` +
              `<label style="margin-top:8px;">共享任务简报（发送或交接时可一键附带给任意 Agent）</label>` +
              `<textarea id="wb-brief-text" rows="4" placeholder="写下项目背景、约束条件、接口约定、不能碰的边界…">${esc(g.brief || '')}</textarea>` +
              `<div style="margin-top:8px;"><button type="button" class="wb-btn-mini primary" data-action="save-brief">保存简报</button></div>` +
            `</div>` +
            `<div>` +
              `<label>已拍板决策清单（${(g.decisions || []).length}）</label>` +
              `<div class="wb-decisions-list">` +
                ((g.decisions || []).length
                  ? (g.decisions || []).map((d, idx) =>
                      `<div class="wb-decision-item"><span>${icon('check')}${esc(d)}</span><button type="button" class="wb-icon-btn" data-action="del-decision" data-idx="${idx}" title="移除">×</button></div>`
                    ).join('')
                  : `<div class="subtle" style="margin-bottom:6px;">还没有记录已确认的决策。</div>`) +
              `</div>` +
              `<div style="display:flex;gap:6px;">` +
                `<input id="wb-decision-input" type="text" placeholder="新增一条已拍板共识…">` +
                `<button type="button" class="wb-btn-mini" data-action="add-decision">添加</button>` +
              `</div>` +
            `</div>` +
          `</div>` +
        `</div>`;
    } else if (state.groupDrawer === 'relays') {
      const memberOptions = selected => members.map(m => `<option value="${esc(m.threadId)}" ${m.threadId === selected ? 'selected' : ''}>${esc(memberLabel(m))} (${esc(agentInfo(m.backend).short)})</option>`).join('');
      const rules = (g.relays || []).map((r) => {
        const fromM = members.find((m) => m.threadId === r.fromThreadId);
        const toM = members.find((m) => m.threadId === r.toThreadId);
        return (
          `<div class="wb-relay-rule-row">` +
            `<div>` +
              `<strong>${esc(fromM ? memberLabel(fromM) : r.fromThreadId)}</strong> 完成后 → <strong>${esc(toM ? memberLabel(toM) : r.toThreadId)}</strong>` +
              ` <span class="subtle">（完成后弹出接力卡片，由你确认发送）</span>` +
              (r.promptTemplate ? `<div class="subtle">指令：${esc(r.promptTemplate)}</div>` : '') +
            `</div>` +
            `<div style="display:flex;gap:5px;">` +
              `<button type="button" class="wb-btn-mini ${r.enabled ? 'active' : ''}" data-action="toggle-relay-rule" data-rid="${esc(r.id)}">${r.enabled ? '已启用' : '已暂停'}</button>` +
              `<button type="button" class="wb-btn-mini danger" data-action="delete-relay-rule" data-rid="${esc(r.id)}">删除</button>` +
            `</div>` +
          `</div>`
        );
      }).join('');
      drawer =
        `<div class="wb-drawer">` +
          `<div class="subtle" style="margin-bottom:8px;">成员这一轮真正做完（不是停在审批或提问上）后，会弹出接力卡片，由你确认后才发给下一位；不会无人值守地自动互发。</div>` +
          `<div class="wb-relay-rules">${rules || '<div class="subtle">暂未配置接力规则。</div>'}</div>` +
          (members.length >= 2
            ? `<div class="wb-relay-form">` +
                `<label>来源成员<select id="wb-rly-from" aria-label="来源成员">${memberOptions(members[0].threadId)}</select></label>` +
                `<label>接收成员<select id="wb-rly-to" aria-label="接收成员">${memberOptions(members[1].threadId)}</select></label>` +
                `<input id="wb-rly-tpl" type="text" placeholder="接力指令，例如：请审查上面的代码改动和边界情况">` +
                `<button type="button" class="wb-btn-mini primary" data-action="add-relay-rule">＋ 添加规则</button>` +
              `</div>`
            : `<div class="subtle">至少需要 2 位群成员才能配置接力规则。</div>`) +
        `</div>`;
    }

    const host = document.getElementById('wb-g-drawers');
    if (!host.firstElementChild) host.innerHTML = '<div></div><div></div><div></div>';
    const [people, cards, panel] = host.children;
    for (const [el, html] of [[people, strip], [cards, banners]]) {
      if (el.renderedHtml !== html) { el.innerHTML = html; el.renderedHtml = html; }
    }
    const sameBrief = panel.drawerType === 'brief' && state.groupDrawer === 'brief';
    if (panel.renderedHtml !== drawer) {
      if (sameBrief) {
        // Leave the live fields, their selection and any IME composition in place.
        const template = document.createElement('template');
        template.innerHTML = drawer;
        const next = template.content.querySelector('.wb-decisions-list');
        const list = panel.querySelector('.wb-decisions-list');
        list.previousElementSibling.textContent = next.previousElementSibling.textContent;
        list.replaceChildren(...next.childNodes);
      } else if (panel.drawerType === 'relays' && state.groupDrawer === 'relays' && panel.querySelector('.wb-relay-form') && members.length >= 2) {
        const template = document.createElement('template');
        template.innerHTML = drawer;
        const next = template.content;
        panel.querySelector('.wb-relay-rules').replaceChildren(...next.querySelector('.wb-relay-rules').childNodes);
        for (const select of panel.querySelectorAll('.wb-relay-form select')) {
          const fresh = next.getElementById(select.id);
          if (select.innerHTML === fresh.innerHTML) continue;
          const value = select.value;
          select.replaceChildren(...fresh.childNodes);
          if ([...select.options].some(option => option.value === value)) select.value = value;
        }
      } else panel.innerHTML = drawer;
      panel.renderedHtml = drawer;
      panel.drawerType = state.groupDrawer;
    }
    if (state.groupDrawer === 'brief') {
      const notes = state.groupNotes.get(g.id) || {};
      for (const [id, saved] of [['wb-brief-goal', g.goal], ['wb-brief-text', g.brief], ['wb-decision-input', '']]) {
        const field = document.getElementById(id);
        const value = notes[id] ?? saved ?? '';
        if (field.value !== value) field.value = value;
      }
    }
  }

  function chooseAction(title, labels, danger = false) {
    if (isMobileWorkbench()) return root.KhMobileWorkbench.choose(title, labels, danger);
    return new Promise(resolve => {
      const dialog = document.createElement('dialog');
      dialog.className = 'wb-confirm-dialog';
      dialog.setAttribute('aria-label', title);
      dialog.innerHTML = `<form method="dialog"><h3>${esc(title)}</h3><div class="${danger ? 'wb-modal-foot' : 'wb-member-choices'}"><button value="cancel" class="secondary" autofocus>取消</button>${labels.map((label,i) => `<button value="${i}" class="wb-btn-mini${danger ? ' danger' : ''}">${esc(label)}</button>`).join('')}</div></form>`;
      const trigger = document.activeElement;
      dialog.addEventListener('close', () => {
        dialog.remove();
        if (trigger?.isConnected) trigger.focus({preventScroll:true});
        resolve(/^\d+$/.test(dialog.returnValue) ? Number(dialog.returnValue) : null);
      }, {once:true});
      document.getElementById('workbench-view').append(dialog);
      dialog.showModal();
    });
  }

  async function confirmAction(title, label) {
    return (await chooseAction(title, [label], true)) === 0;
  }

  let activeDesktopCtxMenu = null;
  function closeDesktopContextMenu(restoreFocus = false) {
    const cur = activeDesktopCtxMenu;
    if (!cur) return;
    activeDesktopCtxMenu = null;
    cur.cleanup();
    cur.menu.remove();
    cur.anchorEl?.classList.remove('is-ctx-open');
    if (restoreFocus && cur.anchorEl?.isConnected) cur.anchorEl.focus({ preventScroll: true });
  }

  function openDesktopContextMenu({ x, y, title, anchorEl, items, subtitle = '', fileActions = false }) {
    closeDesktopContextMenu(false);
    if (!items?.length) return;
    const menu = document.createElement('div');
    menu.id = 'wb-ctx-menu';
    menu.className = 'wb-ctx-menu';
    menu.classList.toggle('is-file-context', fileActions);
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', title || '快捷操作');
    function draw() {
      const heading = title ? `<div class="wb-ctx-head"><div title="${esc(title)}">${esc(title)}</div>` +
        (subtitle ? `<small title="${esc(subtitle)}">${esc(subtitle)}</small>` : '') + '</div>' : '';
      menu.innerHTML = heading + items.map((item, i) =>
        (item.dividerBefore ? '<div class="wb-ctx-sep" role="separator"></div>' : '') +
        `<button type="button" class="wb-ctx-item${item.danger ? ' is-danger' : ''}" data-ctx-idx="${i}"` +
        (item.disabled ? ' disabled' : '') +
        (item.title ? ` title="${esc(item.title)}"` : '') +
        `>${item.icon ? icon(item.icon) : ''}<span>${esc(item.label)}</span></button>`
      ).join('');
      const titlebarH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--titlebar-h')) || 36;
      const rect = menu.getBoundingClientRect();
      menu.style.left = `${Math.round(Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)))}px`;
      menu.style.top = `${Math.round(Math.max(titlebarH + 4, Math.min(y, window.innerHeight - rect.height - 8)))}px`;
    }
    document.body.append(menu);
    anchorEl?.classList.add('is-ctx-open');
    draw();

    const enabledBtns = () => [...menu.querySelectorAll('.wb-ctx-item:not(:disabled)')];
    menu.addEventListener('click', (e) => {
      const btn = e.target.closest?.('.wb-ctx-item[data-ctx-idx]');
      if (!btn || btn.disabled) return;
      const item = items[Number(btn.dataset.ctxIdx)];
      closeDesktopContextMenu(true);
      item?.onSelect?.();
    });

    const onPointerDown = (e) => {
      if (!menu.contains(e.target)) closeDesktopContextMenu(false);
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeDesktopContextMenu(true);
        return;
      }
      if (e.key === 'Tab' && menu.contains(e.target)) {
        closeDesktopContextMenu(true);
        return;
      }
      const list = enabledBtns();
      if (!list.length) return;
      const curIdx = list.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        list[(curIdx + 1) % list.length].focus({ preventScroll: true });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        list[(curIdx < 0 ? list.length - 1 : (curIdx - 1 + list.length) % list.length)].focus({ preventScroll: true });
      } else if (e.key === 'Home') {
        e.preventDefault();
        list[0].focus({ preventScroll: true });
      } else if (e.key === 'End') {
        e.preventDefault();
        list[list.length - 1].focus({ preventScroll: true });
      }
    };
    const openedAt = performance.now();
    const onScroll = (e) => {
      if (performance.now() - openedAt < 120) return;
      if (!menu.contains(e.target)) closeDesktopContextMenu(false);
    };
    const onDismiss = () => closeDesktopContextMenu(false);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('scroll', onScroll, true);
    root.addEventListener('resize', onDismiss);
    root.addEventListener('blur', onDismiss);
    activeDesktopCtxMenu = {
      menu,
      anchorEl,
      cleanup() {
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('keydown', onKeyDown, true);
        document.removeEventListener('scroll', onScroll, true);
        root.removeEventListener('resize', onDismiss);
        root.removeEventListener('blur', onDismiss);
      },
    };
    enabledBtns()[0]?.focus({ preventScroll: true });
    return (nextItems, nextSubtitle) => {
      if (activeDesktopCtxMenu?.menu !== menu) return;
      const current = items[document.activeElement?.dataset.ctxIdx]?.label;
      items = nextItems;
      subtitle = nextSubtitle;
      draw();
      const buttons = enabledBtns();
      (buttons.find(button => items[button.dataset.ctxIdx]?.label === current) || buttons[0])?.focus({ preventScroll: true });
    };
  }

  function openRailRowContextMenu(rowEl, x, y) {
    if (!rowEl || isMobileWorkbench()) return;
    if (rowEl.dataset.action === 'select-group') {
      const key = 'group:' + rowEl.dataset.id;
      const group = findRailRow(key);
      const owner = railOwner();
      if (!group) return;
      openDesktopContextMenu({
        x, y,
        title: group.name || '协作群',
        anchorEl: rowEl,
        items: [
          { label: group.pinned ? '取消置顶' : '置顶', onSelect: () => { if (owner === railOwner()) void railAction(key, 'pin'); } },
          { label: '重命名', onSelect: () => { if (owner === railOwner()) void railAction(key, 'rename'); } },
          { label: '归档', danger: true, dividerBefore: true, onSelect: () => { if (owner === railOwner()) void railAction(key, 'archive'); } },
        ],
      });
      return;
    }
    if (rowEl.dataset.action === 'select-thread') {
      const t = state.threads.find((row) => row.id === rowEl.dataset.id);
      if (!t) return;
      const pendingPin = state.pendingPins.has(t.id);
      const pinned = rowPinned(t);
      const muted = isThreadMuted(t.id);
      openDesktopContextMenu({
        x, y,
        title: t.title?.trim() || '未命名任务',
        anchorEl: rowEl,
        items: [
          { label: muted ? '开启更新提醒' : '不再提醒更新', onSelect: () => { void toggleThreadMute(t.id); } },
          { label: '加入协作群', dividerBefore: true, onSelect: () => triggerRowAction('add-to-group', t.id) },
          {
            label: pinned ? '取消置顶' : '置顶会话',
            disabled: pendingPin,
            title: pendingPin ? '正在同步置顶状态' : (pinned ? '取消置顶' : '置顶'),
            onSelect: () => triggerRowAction('toggle-pin', t.id),
          },
          { label: '重命名', onSelect: () => triggerRowAction('rename-thread', t.id) },
          { label: '归档会话', danger: true, dividerBefore: true, onSelect: () => triggerRowAction('archive-thread', t.id) },
        ],
      });
    }
  }

  function findGroupMember(groupId, threadId) {
    if (!groupId || !threadId) return null;
    const group = state.groups.find((g) => g.id === groupId)
      || (state.groupData?.group?.id === groupId ? state.groupData.group : null);
    if (!group) return null;
    const liveMembers = state.groupData?.group?.id === group.id && Array.isArray(state.groupData.members)
      ? state.groupData.members
      : group.members || [];
    const member = liveMembers.find((m) => m.threadId === threadId)
      || (group.members || []).find((m) => m.threadId === threadId);
    return member ? { group, member } : null;
  }

  function openRenameMemberModal(groupId, threadId) {
    if (state.supportsMemberNames === false) {
      toast(`请将${engineLabel()}更新到 0.3.38 或更高版本，再修改成员名称`);
      return false;
    }
    const found = findGroupMember(groupId || state.selectedId, threadId);
    if (!found) return false;
    const { group, member } = found;
    state.modal = {
      type: 'rename-member',
      groupId: group.id,
      threadId: member.threadId,
      name: memberLabel(member),
      currentStoredName: String(member.name || '').trim(),
      role: member.role || '',
      backend: member.backend || '',
      owner: railOwner(),
    };
    renderModal();
    return true;
  }

  function resolveMemberContextTarget(target) {
    if (!target || typeof target.closest !== 'function') return null;
    const topoNode = target.closest('.wb-topo-node[data-id]:not(.is-me)');
    if (topoNode) {
      const groupId = topoNode.closest('.wb-group-card')?.dataset.id || (state.selectedKind === 'group' ? state.selectedId : '');
      const threadId = topoNode.dataset.id;
      if (groupId && threadId) return { groupId, threadId, anchorEl: topoNode };
    }
    const paneHead = target.closest('.wb-member-window .wb-split-col-head');
    if (paneHead && state.selectedKind === 'group' && state.selectedId) {
      const threadId = paneHead.closest('.wb-member-window')?.dataset.sourceThread;
      if (threadId) return { groupId: state.selectedId, threadId, anchorEl: paneHead };
    }
    const tabItem = target.closest('.wb-group-tabs .wb-gtab-item[data-thread-id]');
    if (tabItem) {
      const groupId = tabItem.dataset.groupId || (state.selectedKind === 'group' ? state.selectedId : '');
      const threadId = tabItem.dataset.threadId;
      if (groupId && threadId) return { groupId, threadId, anchorEl: tabItem };
    }
    const memberChip = target.closest('.wb-member-strip .wb-member-chip[data-thread-id]');
    if (memberChip) {
      const groupId = memberChip.dataset.groupId || (state.selectedKind === 'group' ? state.selectedId : '');
      const threadId = memberChip.dataset.threadId;
      if (groupId && threadId) return { groupId, threadId, anchorEl: memberChip };
    }
    const mentionPill = target.closest('.wb-mention-pill[data-target]');
    if (mentionPill && mentionPill.dataset.target !== 'all' && state.selectedKind === 'group' && state.selectedId) {
      return { groupId: state.selectedId, threadId: mentionPill.dataset.target, anchorEl: mentionPill };
    }
    return null;
  }

  function openGroupMemberContextMenu(groupId, threadId, anchorEl, x, y) {
    if (isMobileWorkbench()) return false;
    const found = findGroupMember(groupId, threadId);
    if (!found) return false;
    const { group, member } = found;
    const owner = railOwner();
    const label = memberLabel(member);
    const info = agentInfo(member.backend);
    const subtitle = [member.role && member.role !== label ? member.role : '', info.short].filter(Boolean).join(' · ');
    const items = [
      {
        label: isThreadMuted(member.threadId) ? '开启更新提醒' : '不再提醒更新',
        onSelect: () => { if (owner === railOwner()) void toggleThreadMute(member.threadId); },
      },
      {
        label: '重命名成员',
        dividerBefore: true,
        onSelect: () => { if (owner === railOwner()) openRenameMemberModal(group.id, member.threadId); },
      },
      {
        label: '成员设置…',
        onSelect: () => {
          if (owner !== railOwner()) return;
          state.modal = { type: 'member-settings', threadId: member.threadId, groupId: group.id };
          renderModal();
        },
      },
    ];
    if (isBusyStatus(member.status)) {
      items.push({
        label: '停止当前运行',
        danger: true,
        dividerBefore: true,
        onSelect: () => {
          if (owner === railOwner()) void stopTask(member.threadId, member.backend, member.title || label);
        },
      });
    }
    openDesktopContextMenu({ x, y, title: label, subtitle, anchorEl, items });
    return true;
  }

  let replyGroup = '';
  const unseenReplies = new Map();
  function groupReader(threadId) {
    if (isMobileWorkbench()) return root.KhMobileWorkbench.groupReader();
    if (desktopTabView()) {
      const active = pageMember();
      return active && active.threadId === threadId ? document.getElementById('wb-stream') : null;
    }
    if (state.groupViewMode !== 'split') return document.getElementById('wb-stream');
    return document.querySelector(`#wb-body-slot .wb-split-col[data-source-thread="${CSS.escape(threadId)}"] .wb-split-col-stream`);
  }
  function newGroupReply(id, threadId, role) {
    if (isThreadMuted(threadId)) return;
    if (replyGroup !== id || !state.active || (isMobileWorkbench() && !document.body.classList.contains('detail'))) return;
    const reader = groupReader(threadId);
    const page = reader?.closest('.wb-split-col');
    if (reader && isNearBottom(reader) && (!page || page.dataset.sourceThread === threadId)) return;
    if (reader?.id === 'wb-stream') state.streamStickBottom = false;
    unseenReplies.delete(threadId);
    unseenReplies.set(threadId, role);
    syncReplyNotice(id);
    if (desktopTabView()) {
      const g = currentGroup();
      const tabbar = document.querySelector('#wb-g-drawers .wb-group-tabs');
      if (g && tabbar) {
        const html = buildGroupTabBar(g);
        const parent = tabbar.parentElement;
        tabbar.outerHTML = html;
        parent.renderedHtml = conflictBanner(g) + html;
      }
    }
  }
  function jumpToGroupReply() {
    const id = [...unseenReplies.keys()].at(-1);
    if (!id) return;
    if (desktopTabView()) {
      selectDesktopGroupTab(id);
      unseenReplies.delete(id);
    } else if (state.groupViewMode === 'split') {
      if (isMobileWorkbench()) root.KhMobileWorkbench.goToMember(id);
      else root.KhPaneLayout?.focus(document.querySelector('#wb-body-slot .wb-pane-board'), id);
      unseenReplies.delete(id);
    } else unseenReplies.clear();
    const reader = groupReader(id);
    if (reader) reader.scrollTop = reader.scrollHeight;
    syncReplyNotice(replyGroup);
  }

  function syncReplyNotice(id) {
    scheduleLatestAnchors();
    if (replyGroup !== id) { replyGroup = id; unseenReplies.clear(); }
    const btn = document.getElementById('m-new-reply');
    if (!btn) return;
    btn.hidden = !unseenReplies.size;
    if (!btn.hidden) {
      const latest = [...unseenReplies.values()].at(-1);
      btn.textContent = unseenReplies.size > 1 ? `${unseenReplies.size} 位成员有新回复 ↓` : `${latest || '群里'}有新回复 ↓`;
      btn.setAttribute('aria-label', btn.textContent.replace('↓','，跳到最新消息'));
    }
  }
  function observeGroupReplies(id, previous, next) {
    if (!previous || previous.group?.id !== id || next.limitPerMember > previous.limitPerMember) return;
    const known = new Set((previous.entries || []).map(e => e.id));
    const last = new Map();
    for (const e of previous.entries || []) if (e.kind === 'agent') last.set(e.threadId, e);
    for (const e of next.entries || []) {
      const prior = last.get(e.threadId);
      if (e.kind !== 'agent' || known.has(e.id) || (prior && (e.at < prior.at || e.at === prior.at && e.order < prior.order))) continue;
      newGroupReply(id, e.threadId, memberLabel(e));
    }
  }

  function memberEdge(member, side) {
    if (!member) return '';
    return `<button type="button" class="m-page-edge ${side}" data-action="member-page" data-id="${esc(member.threadId)}" aria-label="${side === 'prev' ? '上一位' : '下一位'}：${esc(memberLabel(member))}">${icon('chevronRight')}</button>`;
  }

  function groupActivityRows(entries) {
    const rows = [];
    for (const entry of entries) {
      if (entry.kind !== 'activity' || !entry.item) { rows.push(entry); continue; }
      if (!isMobileWorkbench() && ['reasoning', 'plan'].includes(entry.item.type) &&
        ['', '[]', '{}'].includes(String(entry.item.text || '').trim())) continue;
      const inline = entry.backend === 'claude' && entry.item.type === 'reasoning';
      if (inline) {
        const text = String(entry.item.text || '').trim();
        if (text && text !== '[]' && text !== '{}') rows.push(entry);
        continue;
      }
      const last = rows.at(-1);
      if (last?.run && last.threadId === entry.threadId) last.run.push(entry.item);
      else rows.push({ ...entry, run: [entry.item] });
    }
    return rows;
  }

  function withGroupEntryKey(html, id) {
    if (!html) return '';
    const attribute = ` data-group-entry="${esc(id)}"`;
    // WeChat inserts a separate timestamp before the message; anchor the
    // message itself so long replies also keep their position when paging.
    if (/^\s*<div class="wx-time">/.test(html)) {
      return html.replace(/^(\s*<div class="wx-time">[^<]*<\/div>\s*<[a-z][\w:-]*)/i, `$1${attribute}`);
    }
    return html.replace(/^(\s*<[a-z][\w:-]*)/i, `$1${attribute}`);
  }

  function buildGroupBody(g) {
    const members = state.groupData?.members || g.members || [];
    let timeline = state.groupData?.entries || [];
    const preview = state.groupHistory?.previewEntries;
    if (preview?.length) {
      const ids = new Set(timeline.map(entry => entry.id));
      const visibleMembers = new Set(members.map(member => member.threadId));
      timeline = [...timeline, ...preview.filter(entry => visibleMembers.has(entry.threadId) && !ids.has(entry.id))].sort(groupEntryOrder);
    }
    const { rows, docked } = arrangeTaskLists(timeline, members);
    const entries = transcriptRows(arrangeNextStepCards(rows, members), null, members);

    const mobile = isMobileWorkbench();
    const groupActivity = (e, member, showNames, mark) => {
      if (!member || !e.item) return '';
      if (!e.run && mobile) {
        const thought = mobileChatMessage({ ...e, kind: 'reasoning', text: e.item.text }, { group: g, showNames });
        return thought && mark ? mark(e.at) + thought : thought;
      }
      const thread = { ...member, id: member.threadId };
      const live = e.run?.some(it => isBusyStatus(it.status || '') || it.status === 'in_progress') && isBusyStatus(member.status);
      const body = renderStepGroup(e.run || [e.item], thread, live);
      return showNames ? '<div class="wb-member-activity">' + mobileAgentHead(member.backend, memberLabel(member), '') + body + '</div>' : body;
    };
    const message = (e, mark, showNames) => {
      const member = members.find(m => m.threadId === e.threadId);
      if (e.kind === 'taskList') return member && e.item ? taskCard(e.item, member, false, showNames) : '';
      if (e.kind === 'nextStep') return member && e.item ? nextStepCard(e.item, member, showNames ? memberLabel(member) : '') : '';
      if (e.kind === 'activity') return groupActivity(e, member, showNames, mark);
      const directTo = state.groupViewMode === 'split' && members.length === 2 ? members.find(m => m.threadId !== e.threadId) : null;
      const html = mobileChatMessage({ ...member, ...e }, { group: g, directTo, showNames });
      return html && mark ? mark(e.at) + html : html;
    };
    const liveMessage = (m, showNames) => mobileChatMessage({ ...m, kind: 'agent', text: m.stream.text },
      { group: g, showNames, stream: true, cursor: '<span class="wb-stream-cursor"></span>' });

    if (state.groupViewMode === 'split') {
      const renderCol = (member, index) => {
        const allEntries = groupActivityRows(entries.filter(e => e.threadId === member.threadId && ['user', 'agent', 'taskList', 'activity', 'nextStep', 'turnTiming'].includes(e.kind)));
        const colEntries = openingRows(allEntries);
        const hasLive = member.stream && (member.stream.text || member.stream.reasoning);
        const liveHtml = hasLive && mobile ? liveMessage(member, false) : hasLive
          ? `<article class="wb-msg is-agent is-streaming${member.stream.text ? '' : ' hidden'}" data-live-stream="${esc(member.threadId)}">` +
              `<div class="wb-msg-bubble wb-live-text${member.stream.text ? '' : ' hidden'}">${member.stream.text ? Md.renderMarkdown(member.stream.text) : ''}<span class="wb-stream-cursor"></span></div>` +
            `</article>`
          : '';
        if (isMobileWorkbench()) {
          const mark = isWechat() ? wxTimeMarks() : null;
          const isSup = groupMode(g) === 'supervisor' && g.supervisorId === member.threadId;
          return (
            `<div class="wb-split-col" data-source-thread="${esc(member.threadId)}" data-source-cwd="${esc(member.cwd || '')}">` +
              memberEdge(members[index - 1], 'prev') + memberEdge(members[index + 1], 'next') +
              `<div class="wb-split-col-stream" data-reader="${esc(member.threadId)}">` +
                (colEntries === allEntries ? groupHistoryButton(member.threadId) : '') +
                (colEntries.length
                  ? colEntries.map(e => withGroupEntryKey(message(e, mark, false), e.id)).join('')
                  : `<div class="m-empty">${state.groupData ? `等待 ${esc(memberLabel(member))} 输出…` : '正在读取对话…'}</div>`) +
                outboxHtml(memberDraftKey(g.id, member.threadId)) + liveHtml +
              `</div>` + latestAnchorHtml() + taskDock([member], docked) +
            `</div>`
          );
        }
        return (
          `<section class="wb-split-col wb-member-window" data-source-thread="${esc(member.threadId)}" data-source-cwd="${esc(member.cwd || '')}" aria-label="${esc(memberLabel(member))}的对话">` +
            `<div class="wb-split-col-head" data-pane-drag tabindex="0" role="button" aria-label="移动${esc(memberLabel(member))}的窗口" title="拖动标题栏移动窗口，双击名称或右键可重命名">` +
              agentLogo(member.backend) + `<strong>${esc(memberLabel(member))}</strong>` +
              (member.role && member.role !== memberLabel(member) ? `<span class="wb-window-role">${esc(member.role)}</span>` : '') +
              statusDotHtml(desktopStatus(member), true) +
              `<button type="button" class="wb-icon-btn wb-window-head-btn" data-action="rename-member" data-thread-id="${esc(member.threadId)}" data-group-id="${esc(g.id)}" title="重命名${esc(memberLabel(member))}" aria-label="重命名${esc(memberLabel(member))}">${icon('pencil')}</button>` +
              '<span class="wb-window-grip" aria-hidden="true"></span></div>' +
            `<div class="wb-split-col-stream" data-reader="${esc(member.threadId)}">` +
              groupHistoryButton(member.threadId) +
              (colEntries.length
                ? colEntries.map((e) => {
                    if (e.kind === 'turnTiming') return turnTiming(e.item, member.threadId);
                    if (e.kind === 'taskList') return e.item ? taskCard(e.item, member) : '';
                    if (e.kind === 'nextStep') return e.item ? nextStepCard(e.item, member) : '';
                    if (e.kind === 'activity') return groupActivity(e, member, false);
                    const gallery = renderImageGallery(e, e.threadId, e.kind === 'user' ? 'is-user-imgs' : 'is-agent-imgs');
                    if (!e.text?.trim() && !gallery) return '';
                    return `<article ${e.kind === 'agent' && members.length > 1 ? 'data-desktop-reply tabindex="0"' : ''} title="${esc(Md.relativeTime(e.at))}" class="wb-msg ${e.kind === 'user' ? 'is-user' : 'is-agent'}">` +
                      (e.text ? `<div class="wb-msg-bubble">${e.kind === 'user' ? esc(shownUserText(e.text)) : settledMarkdown(e.text)}</div>` : '') +
                      gallery +
                      (e.kind === 'agent' && members.length > 1
                        ? `<div class="wb-reply-options" hidden>` +
                            `<button type="button" class="wb-msg-action" data-action="open-handoff" data-group-id="${esc(g.id)}" data-thread-id="${esc(member.threadId)}" data-role="${esc(memberLabel(member))}" data-backend="${esc(member.backend)}" data-text="${esc(safeUri(e.text || ''))}">转交给成员…</button>` +
                          `</div>`
                        : '') +
                    `</article>`;
                  }).map((html, i) => withGroupEntryKey(html, colEntries[i].id)).join('')
                : `<div class="subtle" style="text-align:center;margin-top:20px;">等待 ${esc(memberLabel(member))} 输出…</div>`) +
              outboxHtml(memberDraftKey(g.id, member.threadId)) + liveHtml +
            '</div>' + latestAnchorHtml() + '<div class="wb-pane-tasks">' + taskDock([member], docked) + '</div>' +
            buildDesktopPaneComposer(g, member) +
            `<button type="button" class="wb-window-resize" data-pane-resize aria-label="调整${esc(memberLabel(member))}窗口大小" title="拖动或使用方向键调整大小"></button></section>`
        );
      };
      if (isMobileWorkbench()) return members.length
        ? `<div class="wb-split-grid" role="region" aria-label="成员对话">${members.map(renderCol).join('')}</div>`
        : '<div class="m-empty">群里还没有成员</div>';
      return members.length
        ? `<div class="wb-split-grid wb-pane-board" role="region" aria-label="成员窗口">${members.map(renderCol).join('')}</div>`
        : `<div class="wb-window-empty"><button type="button" class="wb-btn-mini" data-action="open-new-member" data-group-id="${esc(g.id)}">${icon('plus')}加入成员</button></div>`;
    }

    if (desktopTabView()) {
      const member = pageMember(g);
      if (!member) {
        return `<div class="wb-window-empty"><button type="button" class="wb-btn-mini" data-action="open-new-member" data-group-id="${esc(g.id)}">${icon('plus')}加入成员</button></div>`;
      }
      const tabEntries = groupActivityRows(entries.filter(e => e.threadId === member.threadId && ['user', 'agent', 'taskList', 'activity', 'nextStep', 'turnTiming'].includes(e.kind)));
      const hasLive = member.stream && (member.stream.text || member.stream.reasoning);
      const liveHtml = hasLive
        ? `<article class="wb-msg is-agent is-streaming${member.stream.text ? '' : ' hidden'}" data-source-thread="${esc(member.threadId)}" data-source-cwd="${esc(member.cwd || '')}" data-live-stream="${esc(member.threadId)}">` +
            `<div class="wb-msg-bubble wb-live-text${member.stream.text ? '' : ' hidden'}">${member.stream.text ? Md.renderMarkdown(member.stream.text) : ''}<span class="wb-stream-cursor"></span></div>` +
          `</article>`
        : '';
      const peers = members.filter((m) => m.threadId !== member.threadId);
      const tabHtml = tabEntries.map((e) => {
        if (e.kind === 'turnTiming') return turnTiming(e.item, member.threadId);
        if (e.kind === 'taskList') return e.item ? taskCard(e.item, member) : '';
        if (e.kind === 'nextStep') return e.item ? nextStepCard(e.item, member) : '';
        if (e.kind === 'activity') return groupActivity(e, member, false);
        const gallery = renderImageGallery(e, e.threadId, e.kind === 'user' ? 'is-user-imgs' : 'is-agent-imgs');
        if (!e.text?.trim() && !gallery) return '';
        return (
          `<article ${e.kind === 'agent' && members.length > 1 ? 'data-desktop-reply tabindex="0"' : ''} title="${esc(stableHoverTime(e.at))}" class="wb-msg ${e.kind === 'user' ? 'is-user' : 'is-agent'}" data-source-thread="${esc(member.threadId)}" data-source-cwd="${esc(member.cwd || '')}">` +
            (e.text ? `<div class="wb-msg-bubble">${e.kind === 'user' ? esc(shownUserText(e.text)) : settledMarkdown(e.text)}</div>` : '') +
            gallery +
            (e.kind === 'agent' && members.length > 1
              ? `<div class="wb-reply-options" hidden>` +
                  `<button type="button" class="wb-msg-action" data-action="copy-text" data-text="${esc(safeUri(e.text || ''))}">复制</button>` +
                  peers.slice(0, 3).map((p) =>
                    `<button type="button" class="wb-msg-action" data-action="direct-handoff" data-group-id="${esc(g.id)}" data-from-thread="${esc(member.threadId)}" data-target-id="${esc(p.threadId)}" data-from-role="${esc(memberLabel(member))}" data-from-backend="${esc(member.backend)}" data-text="${esc(safeUri(e.text || ''))}">→ 转交给 @${esc(memberLabel(p))}</button>`
                  ).join('') +
                  `<button type="button" class="wb-msg-action" data-action="open-handoff" data-group-id="${esc(g.id)}" data-thread-id="${esc(member.threadId)}" data-role="${esc(memberLabel(member))}" data-backend="${esc(member.backend)}" data-text="${esc(safeUri(e.text || ''))}">带指令转交…</button>` +
                `</div>`
              : '') +
          `</article>`
        );
      }).map((html, i) => withGroupEntryKey(html, tabEntries[i].id)).join('');
      return (
        `<div id="wb-stream" class="wb-stream wb-tab-stream" data-reader="${esc(member.threadId)}" data-source-thread="${esc(member.threadId)}" data-source-cwd="${esc(member.cwd || '')}">` +
          groupHistoryButton(member.threadId) +
          (tabHtml || `<div class="wb-status-note" style="max-width:560px;margin:20px auto;text-align:center;">在下方直接给 ${esc(memberLabel(member))} 发送消息，或切换上方标签页查看其他成员。</div>`) +
          outboxHtml(memberDraftKey(g.id, member.threadId)) + liveHtml +
        `</div>` + latestAnchorHtml() + taskDock([member], docked)
      );
    }

    // Unified chronological timeline
    const liveCards = members.filter((m) => m.stream && (m.stream.text || m.stream.reasoning)).map((m) => {
      const info = agentInfo(m.backend);
      if (mobile) return liveMessage(m, true);
      return (
        `<article class="wb-msg is-agent is-streaming${m.stream.text ? '' : ' hidden'}" data-source-thread="${esc(m.threadId)}" data-source-cwd="${esc(m.cwd || '')}" data-live-stream="${esc(m.threadId)}">` +
          `<div class="wb-msg-head">` +
            `<span class="wb-msg-role-pill" style="background:${esc(m.color || info.color)}">${esc(memberLabel(m))}</span>` +
            `<span class="subtle">正在回复…</span>` +
          `</div>` +
          `<div class="wb-msg-bubble wb-live-text${m.stream.text ? '' : ' hidden'}">${m.stream.text ? Md.renderMarkdown(m.stream.text) : ''}<span class="wb-stream-cursor"></span></div>` +
        `</article>`
      );
    }).join('');

    const wx = isWechat();
    const mark = wx ? wxTimeMarks() : null;
    let previousAuthor = '';
    const allRows = groupActivityRows(entries), timelineRows = openingRows(allRows);
    const html = timelineRows.map((e) => {
      if (e.kind === 'turnTiming') return turnTiming(e.item, e.threadId);
      if (e.kind === 'activity') {
        const showAuthor = wx || previousAuthor !== e.threadId;
        previousAuthor = e.threadId;
        return groupActivity(e, members.find(m => m.threadId === e.threadId), showAuthor, mark);
      }
      if (e.kind === 'taskList') {
        previousAuthor = '';
        const member = members.find(m => m.threadId === e.threadId);
        return e.item && member ? taskCard(e.item, member, false, true) : '';
      }
      if (e.kind === 'nextStep') {
        previousAuthor = '';
        const member = members.find(m => m.threadId === e.threadId);
        return e.item && member ? nextStepCard(e.item, member, memberLabel(member)) : '';
      }
      if (mobile) {
        if (['system', 'handoff', 'broadcast', 'mention'].includes(e.kind)) {
          previousAuthor = '';
          return `<div class="m-sys-line ${wx ? 'wx-sys' : e.kind === 'handoff' ? 'is-handoff' : ''}">${esc(e.text)}</div>`;
        }
        const showAuthor = wx || e.kind === 'user' || previousAuthor !== e.threadId;
        previousAuthor = e.kind === 'user' ? '' : e.threadId;
        return message(e, mark, showAuthor);
      }
      if (e.kind === 'system' || e.kind === 'handoff' || e.kind === 'broadcast' || e.kind === 'mention') {
        previousAuthor = '';
        return `<div class="wb-system-log ${e.kind === 'handoff' ? 'is-handoff' : ''}"><span>${esc(e.text)}</span><span>${esc(Md.relativeTime(e.at))}</span></div>`;
      }
      if (e.kind === 'user') {
        previousAuthor = '';
        const gallery = renderImageGallery(e, e.threadId, 'is-user-imgs');
        return (
          `<article class="wb-msg is-user" title="${esc(stableHoverTime(e.at))}">` +
            `<div class="wb-msg-head"><span>发给 ${esc(memberLabel(e))}</span></div>` +
            (e.text ? `<div class="wb-msg-bubble">${esc(shownUserText(e.text))}</div>` : '') +
            gallery +
          `</article>`
        );
      }
      const info = agentInfo(e.backend);
      const peers = members.filter((m) => m.threadId !== e.threadId);
      const gallery = renderImageGallery(e, e.threadId, 'is-agent-imgs');
      if (!e.text?.trim() && !gallery) return '';
      const showAuthor = previousAuthor !== e.threadId;
      previousAuthor = e.threadId;
      return (
        `<article class="wb-msg is-agent" data-desktop-reply tabindex="0" aria-label="${esc(e.name || e.role || info.short)}的回复" title="${esc(stableHoverTime(e.at))}" data-source-thread="${esc(e.threadId)}" data-source-cwd="${esc(members.find(m => m.threadId === e.threadId)?.cwd || '')}">` +
          (showAuthor ? `<div class="wb-msg-head wb-author">${agentLogo(e.backend,'is-xs')}<strong>${esc(e.name || e.role || info.short)}</strong></div>` : '') +
          (e.text ? `<div class="wb-msg-bubble">${settledMarkdown(e.text)}</div>` : '') +
          gallery +
          `<div class="wb-reply-options" hidden>` +
            `<button type="button" class="wb-msg-action" data-action="copy-text" data-text="${esc(safeUri(e.text || ''))}">复制</button>` +
            peers.slice(0, 3).map((p) =>
              `<button type="button" class="wb-msg-action" data-action="direct-handoff" data-group-id="${esc(g.id)}" data-from-thread="${esc(e.threadId)}" data-target-id="${esc(p.threadId)}" data-from-role="${esc(memberLabel(e))}" data-from-backend="${esc(e.backend)}" data-text="${esc(safeUri(e.text || ''))}">→ 转交给 @${esc(memberLabel(p))}</button>`
            ).join('') +
            `<button type="button" class="wb-msg-action" data-action="open-handoff" data-thread-id="${esc(e.threadId)}" data-backend="${esc(e.backend)}" data-role="${esc(memberLabel(e))}" data-group-id="${esc(g.id)}" data-text="${esc(safeUri(e.text || ''))}">带指令转交…</button>` +
          `</div>` +
        `</article>`
      );
    }).map((content, i) => withGroupEntryKey(content, timelineRows[i].id)).join('');

    return (
      `<div id="wb-stream" class="wb-stream">` +
        (timelineRows === allRows ? groupHistoryButton() : '') +
        (html || (!state.groupData ? '<div class="wb-status-note" role="status">正在读取对话…</div>' : '') || `<div class="wb-status-note" style="max-width:560px;margin:20px auto;text-align:center;">在下方选择 @某位成员 或 @全员广播，即可在同一个群里调度跨 Agent 协作。</div>`) +
        groupOutboxHtml(g.id) + liveCards +
      `</div>` + latestAnchorHtml() + taskDock(members, docked, true)
    );
  }

  /** Who a message with no @ goes to in the group's current mode. */
  function defaultTargetLabel(g, members) {
    const mode = groupMode(g);
    if (mode === 'supervisor') {
      const sup = members.find((m) => m.threadId === g.supervisorId);
      return sup ? `交给主管 ${memberLabel(sup)}` : '先设一位主管';
    }
    if (mode === 'pipeline') {
      const order = [...(g.pipelineOrder || []), ...members.map((m) => m.threadId)];
      const first = members.find((m) => m.threadId === order.find((id) => members.some((x) => x.threadId === id)));
      return first ? `交给第一棒 ${memberLabel(first)}` : '交给第一棒';
    }
    if (mode === 'parallel') return `同时发给 ${members.length} 位`;
    if (mode === 'teamwork') return '选择成员';
    return '全员';
  }

  /** group.json beside the collaboration document; also copied, so it can be pasted or sent on. */
  async function exportCurrentGroup() {
    const g = currentGroup();
    if (!g) return;
    try {
      const out = await wbApi('POST', `/workbench/groups/${encodeURIComponent(g.id)}/export`);
      await copyToClipboard(out.text).catch(() => {});
      if (typeof root.KhMobileWorkbench?.openFile === 'function') root.KhMobileWorkbench.openFile(out.file, {});
      else if (typeof root.KhChrome?.openFile === 'function') root.KhChrome.openFile(out.file, {});
      toast('群配置已保存为 group.json，并复制到剪贴板');
    } catch (err) { toast(`导出失败：${err?.message || err}`); }
  }

  async function openCollabDoc() {
    const g = currentGroup();
    if (!g) return;
    if (root.KhCollabManager) { root.KhCollabManager.open(g); return; }
    try {
      const info = await wbApi('GET', `/workbench/groups/${encodeURIComponent(g.id)}/collab`);
      if (typeof root.KhMobileWorkbench?.openFile === 'function') root.KhMobileWorkbench.openFile(info.file, {});
      else if (typeof root.KhChrome?.openFile === 'function') root.KhChrome.openFile(info.file, {});
      else toast(`协作文档：${info.file}`);
    } catch (err) { toast(`打不开协作文档：${err?.message || err}`); }
  }

  // Match dispatch, including a default route only when it resolves to one member.
  function groupComposerRecipient(g, members) {
    if (!g || !members.length) return null;
    const page = pageMember(g);
    if (page) return page;
    if (state.groupTargets.size) return state.groupTargets.size === 1
      ? members.find(m => state.groupTargets.has(m.threadId)) : null;
    const mode = groupMode(g);
    if (mode === 'supervisor') return members.find(m => m.threadId === g.supervisorId);
    if (mode === 'pipeline') {
      for (const id of g.pipelineOrder || []) {
        const first = members.find(m => m.threadId === id);
        if (first) return first;
      }
      return members[0];
    }
    return mode !== 'teamwork' && members.length === 1 ? members[0] : null;
  }

  function groupComposerModelContents(member) {
    const data = state.threadSettings.get(member.threadId);
    const cfg = data && !data.error && data.supported !== false ? data : null;
    const { modelText, effortText } = composerModelInfo(member, cfg);
    return `<span class="wb-cbar-model-name">${esc(modelText)}</span>` +
      (effortText ? `<span class="wb-cbar-effort">· ${esc(effortText)}</span>` : '') + icon('chevronDown');
  }

  function groupComposerModelButton(g, member) {
    queueGroupMemberSettings(g.id, [member]);
    const action = isMobileWorkbench() && typeof root.KhAndroid?.openSettings === 'function' ? 'native-member-settings' : 'open-member-settings';
    return `<button type="button" class="wb-cbar-model wb-group-model" data-action="${action}" data-group-id="${esc(g.id)}" data-thread-id="${esc(member.threadId)}" data-wb-member-settings="${esc(member.threadId)}" data-wb-member-settings-kind="composer" title="${esc(memberLabel(member))}的模型、强度与权限">${groupComposerModelContents(member)}</button>`;
  }

  function desktopPaneView() {
    return !isMobileWorkbench() && state.selectedKind === 'group' && state.groupViewMode === 'split';
  }

  // A pane owns its editor for the lifetime of the member, including while
  // history, tool output and queue receipts arrive in other windows.
  function buildDesktopPaneComposer(g, member) {
    const key = memberDraftKey(g.id, member.threadId);
    const who = esc(memberLabel(member));
    return `<div class="wb-pane-composer" data-draft-key="${esc(key)}" data-thread-id="${esc(member.threadId)}">` +
      '<div class="wb-pane-tray"></div><div class="wb-pane-queue"></div>' +
      '<div class="wb-pane-compose-box"><div class="wb-attach-chips" data-pane-chips hidden></div>' +
      `<textarea class="wb-composer-input wb-pane-input" rows="1" data-draft-key="${esc(key)}" aria-label="发给${who}" placeholder="发给${who}…"></textarea>` +
      '<div class="wb-pane-toolbar">' +
        '<input type="file" data-pane-file multiple hidden>' +
        `<button type="button" class="wb-cbar-plus" data-action="attach-file" title="添加图片或文件" aria-label="给${who}添加附件">${icon('plus')}</button>` +
        groupComposerModelButton(g, member) +
        '<span class="wb-pane-stop"></span>' +
        `<button type="button" class="wb-send-circle" data-action="send-pane" aria-label="发送给${who}" title="发送给${who} (Enter)" disabled>${icon('arrowUp')}</button>` +
      '</div></div></div>';
  }

  function syncPaneSendButton(pane) {
    const input = pane.querySelector('.wb-pane-input');
    const send = pane.querySelector('[data-action="send-pane"]');
    send.disabled = sendBusy(pane.dataset.draftKey) || !(input.value.trim() || currentAttachments(pane.dataset.draftKey).length);
  }

  function syncDesktopPaneComposers() {
    const members = state.groupData?.members || currentGroup()?.members || [];
    for (const pane of document.querySelectorAll('.wb-pane-composer')) {
      const member = members.find(m => m.threadId === pane.dataset.threadId);
      if (!member) continue;
      const input = pane.querySelector('.wb-pane-input');
      if (!input.dataset.ready) {
        input.value = readDraft(pane.dataset.draftKey);
        input.dataset.ready = 'true';
        if (currentAttachments(pane.dataset.draftKey).length) rerenderAttachChips(null, pane.dataset.draftKey);
        if (input.value) resizeComposerInput(input);
      }
      syncPaneSendButton(pane);
      const stop = pane.querySelector('.wb-pane-stop');
      const markup = isBusyStatus(member.status) ? stopButton('stop-member', [member.threadId]) : '';
      if (stop.markup !== markup) { stop.innerHTML = markup; stop.markup = markup; }
      const tray = pane.querySelector('.wb-pane-tray');
      const cards = interactCards(member.threadId, member.approvals, member.question);
      updateQuestionTray(tray, cards ? `<div class="wb-interact-tray">${cards}</div>` : '');
    }
    syncNextStepDraft();
  }

  /** Phone: model settings for one recipient, routing choices for group dispatch. */
  function buildGroupComposerBar(g) {
    const members = state.groupData?.members || g.members || [];
    const member = pageMember(g);
    const picked = member ? [member] : members.filter(m => state.groupTargets.has(m.threadId));
    const recipient = groupComposerRecipient(g, members);
    const selected = id => picked.some(m => m.threadId === id);
    const fallback = defaultTargetLabel(g, members);
    const label = picked.length === 0 ? (fallback === '全员' ? '发给全员' : fallback)
      : picked.length === 1 ? `发给 ${memberLabel(picked[0])}` : `发给 ${picked.length} 位`;
    const extras = [state.groupIncludeContext && groupMode(g) === 'free' ? '上下文' : '', state.groupIncludeBrief ? '简报' : ''].filter(Boolean);
    const check = (on) => on ? `<span class="m-check">${icon('check')}</span>` : '<span class="m-check"></span>';
    const pop = state.composerPopover === 'targets'
      ? `<div class="wb-cpop wb-cpop-right m-target-pop" role="menu">` +
          `<div class="wb-cpop-head">发给谁</div>` +
          // 并行协作 has no "everyone" choice: each task goes to the members you pick.
          (groupMode(g) === 'teamwork' || member ? '' :
          `<button type="button" class="wb-cpop-item ${picked.length === 0 ? 'is-active' : ''}" data-action="toggle-target" data-target="all">` +
            `<span class="m-target-ico">${icon(groupMode(g) === 'free' ? 'message' : 'network')}</span><span class="wb-cpop-main"><strong>${esc(defaultTargetLabel(g, members))}</strong></span>${check(picked.length === 0)}` +
          `</button>`) +
          members.map((m) => {
            const selectedSettings = memberDisplaySettings(m);
            const hint = [selectedSettings.model, effortLabel(selectedSettings.effort)].filter(Boolean).join(' · ');
            return `<button type="button" class="wb-cpop-item ${selected(m.threadId) ? 'is-active' : ''}" data-action="${member ? 'member-page' : 'toggle-target'}" data-id="${esc(m.threadId)}" data-target="${esc(m.threadId)}">` +
              `<span class="m-target-ico">${agentLogo(m.backend, 'is-m')}</span><span class="wb-cpop-main"><strong>${esc(memberLabel(m))}</strong><small data-wb-member-settings="${esc(m.threadId)}" data-wb-member-settings-kind="hint" ${hint ? '' : 'hidden'}>${esc(hint)}</small></span>${check(selected(m.threadId))}` +
            `</button>`;
          }).join('') +
          `<div class="m-pop-sep"></div>` +
          (groupMode(g) === 'free'
            ? `<label class="wb-cpop-item m-pop-toggle"><span class="wb-cpop-main"><strong>附带群上下文</strong><small>附上其他成员最近的回复和操作</small></span><input type="checkbox" data-action="toggle-include-context" ${state.groupIncludeContext ? 'checked' : ''}></label>`
            : '') +
          `<label class="wb-cpop-item m-pop-toggle"><span class="wb-cpop-main"><strong>附带简报</strong><small>附上群目标、简报和决策</small></span><input type="checkbox" data-action="toggle-include-brief" ${state.groupIncludeBrief ? 'checked' : ''}></label>` +
        `</div>`
      : '';
    return (
      `<div class="wb-composer-bar" id="wb-composer-bar">` +
        `<div class="wb-cbar-left">` +
          `<button type="button" class="wb-cbar-plus" data-action="attach-file" title="添加图片或文件">${icon('plus')}</button>` +
        `</div>` +
        `<div class="wb-cbar-right">` +
          `<div class="wb-cpop-anchor">` +
            `<button type="button" class="wb-cbar-model m-target-pill${recipient ? ' m-route-icon' : ''}" data-action="toggle-cpop" data-pop="targets" aria-label="${esc(label)}，选择收件人和附带内容" title="${esc(label)}" aria-haspopup="menu" aria-expanded="${state.composerPopover === 'targets'}">` +
              (recipient ? groupEmblem(g, members, { decorative: true }) : `<span class="wb-cbar-model-name">${esc(label)}</span>` +
                (extras.length ? `<span class="wb-cbar-effort">+${esc(extras.join('、'))}</span>` : '') + icon('chevronDown')) +
            `</button>` +
            (recipient ? groupComposerModelButton(g, recipient) : '') +
            phonePicker(pop) +
          `</div>` +
          `<div id="wb-composer-btns" class="wb-composer-btns">` +
            `<button type="button" class="wb-send-circle" data-action="send-group" ${sendBusy() ? 'disabled' : ''} aria-label="${state.sending.has(draftKey()) ? '派发中' : '发送'}">${icon(document.documentElement.dataset.skin === 'minimal' ? 'send' : 'arrowUp')}</button>` +
          `</div>` +
        `</div>` +
      `</div>`
    );
  }

  function groupReaderPositions(slot) {
    const positions = new Map();
    for (const view of slot.querySelectorAll('#wb-stream, .wb-split-col-stream')) {
      const box = view.getBoundingClientRect(), anchors = [];
      const atEnd = shouldAutoFollowReader(view);
      if (!atEnd || state.groupHistory?.pendingPrepend) {
        for (const node of view.children) {
          if (!node.dataset.groupEntry) continue;
          const rect = node.getBoundingClientRect();
          if (rect.bottom > box.top && rect.top < box.bottom) anchors.push({ id: node.dataset.groupEntry, top: rect.top - box.top });
          if (anchors.length >= 4 || rect.top >= box.bottom) break;
        }
      }
      positions.set(view.dataset.reader || 'timeline', { top: view.scrollTop, height: view.scrollHeight, atEnd, anchors });
    }
    return positions;
  }

  function restoreGroupReaderPositions(slot, positions, prepended) {
    for (const view of slot.querySelectorAll('#wb-stream, .wb-split-col-stream')) {
      const prior = positions.get(view.dataset.reader || 'timeline');
      if (!prior) { view.scrollTop = view.scrollHeight; continue; }
      if (prior.atEnd && !prepended) { view.scrollTop = view.scrollHeight; continue; }
      const box = view.getBoundingClientRect();
      let restored = false;
      for (const anchor of prior.anchors) {
        const node = view.querySelector(`[data-group-entry="${CSS.escape(anchor.id)}"]`);
        if (!node) continue;
        view.scrollTop += node.getBoundingClientRect().top - box.top - anchor.top;
        restored = true; break;
      }
      if (!restored) view.scrollTop = prior.top + (prepended ? view.scrollHeight - prior.height : 0);
    }
  }

  function syncGroupTimelineChildren(container, incoming) {
    const entries = new Map(Array.from(container.children).filter(node => node.dataset.groupEntry)
      .map(node => [node.dataset.groupEntry, node]));
    let next = container.firstElementChild;
    for (const fresh of [...incoming.children]) {
      if (fresh.id === 'wb-stream') {
        const sameReader = next?.id === 'wb-stream' && (next.dataset.reader || '') === (fresh.dataset.reader || '');
        const reader = sameReader ? next : container.insertBefore(fresh.cloneNode(false), next);
        syncGroupTimelineChildren(reader, fresh);
        next = reader.nextElementSibling;
        continue;
      }
      const key = fresh.dataset.groupEntry;
      let node = key ? entries.get(key) : (next?.dataset.groupEntry ? null : next);
      const source = fresh.outerHTML;
      const unchanged = node && (node.groupSource === undefined ? node.isEqualNode(fresh) : node.groupSource === source);
      if (!unchanged) {
        if (node && node === next) next = node.nextElementSibling;
        node?.remove();
        node = fresh;
      }
      node.groupSource = source;
      if (node !== next) container.insertBefore(node, next);
      next = node.nextElementSibling;
    }
    while (next) {
      const obsolete = next;
      next = next.nextElementSibling;
      obsolete.remove();
    }
  }

  function syncDesktopMemberWindows(slot, incoming, groupId) {
    let board = slot.querySelector(':scope > .wb-pane-board');
    if (!board) {
      board = incoming.cloneNode(false);
      slot.replaceChildren(board);
    }
    const current = new Map(Array.from(board.children, node => [node.dataset.sourceThread, node]));
    // Preserve the editor during IME input and the title during a drag, even if
    // another member streams new output or the connector refreshes the roster.
    for (const fresh of [...incoming.children]) {
      const id = fresh.dataset.sourceThread;
      const pane = current.get(id);
      if (!pane) { board.append(fresh); continue; }
      current.delete(id);
      pane.dataset.sourceCwd = fresh.dataset.sourceCwd;
      pane.setAttribute('aria-label', fresh.getAttribute('aria-label'));
      const title = pane.querySelector('[data-pane-drag]');
      const newTitle = fresh.querySelector('[data-pane-drag]');
      if (title.innerHTML !== newTitle.innerHTML) title.innerHTML = newTitle.innerHTML;
      title.setAttribute('aria-label', newTitle.getAttribute('aria-label'));
      const selector = '.wb-split-col-stream';
      syncGroupTimelineChildren(pane.querySelector(selector), fresh.querySelector(selector));
      const dock = pane.querySelector('.wb-pane-tasks');
      const tasks = fresh.querySelector('.wb-pane-tasks').innerHTML;
      if (dock.sourceMarkup !== tasks) { dock.innerHTML = tasks; dock.sourceMarkup = tasks; }
      const input = pane.querySelector('.wb-pane-input');
      const newInput = fresh.querySelector('.wb-pane-input');
      input.placeholder = newInput.placeholder;
      input.setAttribute('aria-label', newInput.getAttribute('aria-label'));
      for (const attr of ['[data-pane-resize]','[data-action="send-pane"]','[data-action="attach-file"]']) {
        const previous = pane.querySelector(attr), updated = fresh.querySelector(attr);
        if (previous && updated) previous.setAttribute('aria-label', updated.getAttribute('aria-label'));
      }
    }
    for (const removed of current.values()) removed.remove();
    root.KhPaneLayout?.mount(board, JSON.stringify([desktopDraftScope, groupId]));
    syncDesktopPaneComposers();
  }

  function renderGroupBodyInto(slot, group) {
    if (isMobileWorkbench()) {
      const members = state.groupData?.members || group.members || [];
      const page = pageMember(group);
      syncMobileUsage(members, state.groupData?.entries || [], true);
      reportViewedThreads(page ? [page.threadId] : members.map(m => m.threadId));
    }
    const markup = buildGroupBody(group);
    if (slot.groupBodyMarkup === markup) { if (state.groupHistory) state.groupHistory.pendingPrepend = false; return; }
    if (holdSelectedText(slot)) return;
    const prevTaskState = new Map();
    for (const card of slot.querySelectorAll('.wb-task-dock .m-task[data-steps-key]')) {
      const steps = card.querySelector('.m-task-steps');
      const items = steps ? Array.from(steps.children) : [];
      prevTaskState.set(card.dataset.stepsKey, {
        scrollTop: steps ? steps.scrollTop : 0,
        activeIdx: items.findIndex((li) => li.classList.contains('is-in_progress')),
      });
    }
    const positions = groupReaderPositions(slot);
    const prepended = Boolean(state.groupHistory?.pendingPrepend);
    const member = isMobileWorkbench() ? pageMember(group) : null;
    if (member) {
      root.KhMobileWorkbench.renderPages(slot, markup, member.threadId, selectMemberComposer);
    } else if (root.KhMobileWorkbench?.renderTimeline) {
      root.KhMobileWorkbench.renderTimeline(slot, markup);
    } else if (state.groupViewMode === 'timeline' || desktopTabView()) {
      const template = document.createElement('template');
      template.innerHTML = markup;
      syncGroupTimelineChildren(slot, template.content);
    } else {
      const template = document.createElement('template');
      template.innerHTML = markup;
      const board = template.content.querySelector('.wb-pane-board');
      if (board) syncDesktopMemberWindows(slot, board, group.id);
      else { root.KhPaneLayout?.unmount(); slot.replaceChildren(template.content); }
    }
    slot.groupBodyMarkup = markup;
    restoreGroupReaderPositions(slot, positions, prepended);
    for (const card of slot.querySelectorAll('.wb-task-dock .m-task[data-steps-key]')) {
      const steps = card.querySelector('.m-task-steps');
      if (!steps) continue;
      const items = Array.from(steps.children);
      const activeIdx = items.findIndex((li) => li.classList.contains('is-in_progress'));
      const saved = prevTaskState.get(card.dataset.stepsKey);
      if (activeIdx >= 0 && (!saved || saved.activeIdx !== activeIdx)) scrollTaskStepIntoView(card);
      else if (saved && saved.scrollTop > 0) steps.scrollTop = saved.scrollTop;
    }
    if (state.groupHistory) state.groupHistory.pendingPrepend = false;
  }

  function renderGroupStage(stageEl, g) {
    saveGroupView(g);
    const members = state.groupData?.members || g.members || [];
    if (isTopologyVisible(g)) queueGroupMemberSettings(g.id, members);
    const railTopo = usesDesktopRailTopology();
    const needsSkeleton = stageEl.dataset.groupId !== g.id ||
      !document.getElementById('wb-g-head') ||
      !document.getElementById('wb-body-slot') ||
      (!railTopo && !document.getElementById('wb-topo-slot')) ||
      (railTopo && Boolean(document.getElementById('wb-g-collab')));
    // The stage keeps one skeleton per group and refreshes its regions, so the
    // topology drawing stays in the page and its transitions are never cut.
    if (needsSkeleton) {
      stageEl.dataset.groupId = g.id;
      stageEl.innerHTML =
        `<div id="wb-g-head"></div>` +
        (railTopo ? '' : `<section class="wb-collab" id="wb-g-collab"><div id="wb-g-collabbar" class="wb-topo-heading"><strong>协作拓扑</strong><span>点成员切换对话</span><button type="button" data-action="toggle-topo" aria-label="收起协作拓扑">×</button></div><div class="wb-topo-slot" id="wb-topo-slot"></div></section>`) +
        `<div id="wb-g-drawers"></div>` +
        `<div id="wb-body-slot" class="wb-body-slot"></div>` +
        '<div class="m-reply-anchor"><button id="m-new-reply" data-action="jump-group-reply" type="button" hidden></button></div>' +
        `<div id="wb-g-tray"></div><div id="wb-g-queue"></div>` +
        `<div id="wb-g-composer"></div>`;
      if (!railTopo) {
        const slot = document.getElementById('wb-topo-slot');
        slot.appendChild(topoElement(g));
      }
      // Node positions are assigned synchronously on opening.
    }
    const set = (id, html) => setInnerIfChanged(document.getElementById(id), html);
    set('wb-g-head', buildGroupHeader(g));
    paintGroupTopology(g);
    renderGroupDrawers(g);
    if (desktopPaneView()) {
      setInnerIfChanged(document.getElementById('wb-g-composer'), '');
    }
    renderGroupBodyInto(document.getElementById('wb-body-slot'), g);
    syncReplyNotice(g.id);
    updateQuestionTray(document.getElementById('wb-g-tray'), buildGroupInteractTray(members));
    updateQueueStrip();
    renderGroupComposer(g, members);
    // The diagram updates independently from history and the composer.
  }

  function selectMemberComposer(id) {
    const g = currentGroup();
    const members = state.groupData?.members || g?.members || [];
    if (!g || state.groupViewMode !== 'split' || !members.some(m => m.threadId === id)) return;
    const composer = document.getElementById('wb-composer-input');
    if (composer?.dataset.draftKey === memberDraftKey(g.id, id)) return;
    const focused = composer === document.activeElement;
    saveCurrentDraft();
    state.mobilePageId = id;
    if (isMobileWorkbench()) reportViewedThreads([id]);
    const head = document.getElementById('wb-g-head');
    setInnerIfChanged(head, buildGroupHeader(g));
    updateQueueStrip();
    scheduleLatestAnchors();
    saveGroupView(g);
    state.composerPopover = null;
    if (isTopologyVisible(g)) updateTopology(g);
    renderGroupComposer(g, members);
    if (focused) document.getElementById('wb-composer-input')?.focus({ preventScroll: true });
    prepareNextHistory();
  }

  function renderGroupComposer(g, members) {
    if (desktopPaneView()) {
      setInnerIfChanged(document.getElementById('wb-g-composer'), '');
      syncDesktopPaneComposers();
      return;
    }
    const allSelected = state.groupTargets.size === 0;
    const rawPlaceholder = ({
      supervisor: '说出需求，主管会拆分派给成员…（Enter 发送）',
      pipeline: '说出需求，从第一棒开始接力…（Enter 发送）',
      parallel: '同一件事同时发给所有成员…（Enter 发送）',
      teamwork: '分头布置：先选一位成员，再写给它的任务…（Enter 发送）',
    })[groupMode(g)] || '输入指令，发给选中的成员…（Enter 发送）';
    const placeholder = isMobileWorkbench() ? rawPlaceholder.replace(/（Enter 发送）$/, '') : rawPlaceholder;
    const activeMember = pageMember(g);
    const draft = readDraft(draftKey());
    const composerEl = document.getElementById('wb-g-composer');
    const typing = document.activeElement?.id === 'wb-composer-input';
    const viewSig = `${groupMode(g)}:${state.groupViewMode}`;
    const buildDesktopMentionHtml = () => {
      const extras =
        (groupMode(g) === 'free' ? `<label class="wb-check wb-brief-check" title="发给某位成员时，附上其他成员最近的回复和做过的操作（命令结果、改动文件），不带原始思考过程">` +
          `<input type="checkbox" data-action="toggle-include-context" ${state.groupIncludeContext ? 'checked' : ''}> 附带群上下文` +
        `</label>` : '') +
        `<label class="wb-check wb-brief-check">` +
          `<input type="checkbox" data-action="toggle-include-brief" ${state.groupIncludeBrief ? 'checked' : ''}> 附带简报` +
        `</label>`;
      if (desktopTabView() && activeMember) {
        return `<span class="wb-mention-label">当前标签：<strong>${esc(memberLabel(activeMember))}</strong>${activeMember.role && activeMember.role !== memberLabel(activeMember) ? ` · ${esc(activeMember.role)}` : ''}</span>` + extras;
      }
      const allBtn = groupMode(g) === 'teamwork'
        ? `<span class="wb-mention-label">发给：</span>`
        : `<button type="button" class="wb-mention-pill ${allSelected ? 'is-selected' : ''}" data-action="toggle-target" data-target="all">${esc(defaultTargetLabel(g, members))}</button>`;
      return allBtn +
        members.map((m) =>
          `<button type="button" class="wb-mention-pill ${state.groupTargets.has(m.threadId) ? 'is-selected' : ''}" data-action="toggle-target" data-target="${esc(m.threadId)}">${agentLogo(m.backend, 'is-xs')}${esc(memberLabel(m))}</button>`
        ).join('') + extras;
    };
    if (isMobileWorkbench() && (!typing || composerEl.dataset.skin !== document.documentElement.dataset.skin || composerEl.dataset.mode !== viewSig || composerEl.querySelector('textarea')?.dataset.draftKey !== draftKey())) {
      const cardComposer = document.documentElement.dataset.skin === 'codex';
      composerEl.dataset.skin = document.documentElement.dataset.skin;
      composerEl.dataset.mode = viewSig;
      setInnerIfChanged(composerEl,
        `<div class="wb-composer-wrap">` +
          `<div class="wb-composer-inner">` +
            `<input type="file" id="wb-attach-input" multiple hidden>` +
            `<div class="wb-composer-box ${cardComposer ? 'is-codex-card' : 'm-inline-composer'}">` +
              attachChipsHtml() +
              `<textarea id="wb-composer-input" class="wb-composer-input" data-draft-key="${esc(draftKey())}" rows="${cardComposer ? 2 : 1}" aria-label="输入消息" placeholder="${esc(activeMember ? '发给' + memberLabel(activeMember) + '…' : placeholder)}">${esc(draft)}</textarea>` +
              buildGroupComposerBar(g) +
            `</div>` +
          `</div>` +
        `</div>`
      );
    } else if (!isMobileWorkbench()) {
      const mentionHtml = buildDesktopMentionHtml();
      const inputPlaceholder = activeMember ? `发给 ${memberLabel(activeMember)}…（Enter 发送）` : placeholder;
      if (!typing || composerEl.dataset.mode !== viewSig || composerEl.querySelector('textarea')?.dataset.draftKey !== draftKey()) {
        composerEl.dataset.mode = viewSig;
        setInnerIfChanged(composerEl,
          `<div class="wb-composer-wrap">` +
            `<div class="wb-composer-inner">` +
              `<div class="wb-mention-bar">${mentionHtml}</div>` +
              attachChipsHtml() +
              `<input type="file" id="wb-attach-input" multiple hidden>` +
              `<div class="wb-composer-box is-codex-card wb-group-input">` +
                `<textarea id="wb-composer-input" class="wb-composer-input" data-draft-key="${esc(draftKey())}" rows="2" placeholder="${esc(inputPlaceholder)}">${esc(draft)}</textarea>` +
                `<div id="wb-composer-btns" class="wb-composer-btns wb-group-send-bar"></div>` +
              `</div>` +
            `</div>` +
          `</div>`
        );
      } else {
        setInnerIfChanged(composerEl.querySelector('.wb-mention-bar'), mentionHtml);
      }
    }
    renderComposerControls();
    resizeComposerInput(document.getElementById('wb-composer-input'));
    root.KhMobileWorkbench?.syncComposer?.();
  }

  // ---- Modals & Ctrl+K Palette ----
  let pendingNewTask = null;
  const routeDrafts = new Map();

  function openRoutingDialog(type, contextId = null) {
    const key = contextId ? `${type}:${contextId}` : type;
    const context = type === 'new-member' ? { groupId: contextId } : { threadId: contextId };
    state.modal = routeDrafts.get(key) || { type, ...context, key };
    renderModal();
  }

  async function submitWorkbenchForm(form, label, send, onSuccess) {
    const owner = state.modal;
    if (!owner || owner.submitting) return;
    const origin = draftKey();
    if (owner.key) {
      routeDrafts.set(owner.key, owner);
      owner.backdrop = form.parentElement;
    }
    owner.submitting = true;
    const submit = form.querySelector('[type="submit"]');
    const dismiss = form.querySelector('.wb-modal-foot [data-action="close-modal"]');
    const originalLabel = submit.textContent;
    let error = form.querySelector('.wb-route-error');
    if (!error) {
      error = document.createElement('p');
      error.className = 'wb-nt-error wb-route-error';
      error.setAttribute('role', 'alert');
      form.insertBefore(error, submit.parentElement);
    }
    error.hidden = true;
    const fields = [...form.children].filter(el => !el.matches('.wb-modal-head, .wb-modal-foot, .wb-route-error'));
    fields.forEach(el => { el.inert = true; });
    form.setAttribute('aria-busy', 'true');
    submit.disabled = true;
    submit.textContent = label;
    if (owner.key) dismiss.textContent = '收起';
    let result;
    try {
      result = await send();
    } catch (err) {
      error.textContent = String(err?.message || err);
      error.hidden = false;
      if (state.modal !== owner) toast(owner.key ? `${error.textContent}；可重新打开原表单查看。` : error.textContent);
      else error.scrollIntoView({block: 'nearest'});
      return;
    } finally {
      owner.submitting = false;
      fields.forEach(el => { el.inert = false; });
      form.removeAttribute('aria-busy');
      submit.disabled = false;
      submit.textContent = originalLabel;
      dismiss.textContent = '取消';
    }
    if (owner.key) routeDrafts.delete(owner.key);
    const navigate = state.modal === owner && state.active && draftKey() === origin;
    if (state.modal === owner) { state.modal = null; renderModal(); }
    await onSuccess(result, navigate);
  }


  function groupPlanDirectories() {
    return [...new Set([state.workspace, ...state.recentWorkdirs, ...state.threads.map(t => t.cwd)].filter(Boolean))];
  }

  async function openGroupPlan() {
    if (!state.loaded) {
      const loading = {type: 'group-plan', status: 'connecting', busy: true};
      state.modal = loading;
      renderModal();
      await loadBootstrap({indexOnly: true});
      if (state.modal !== loading) return;
      if (!state.loaded) {
        loading.busy = false;
        loading.error = state.loadingError || '暂时读不到电脑上的项目目录。';
        refreshGroupPlan(loading);
        return;
      }
    }
    const storageKey = 'group-plan:' + (state.workspace || '');
    let saved = {};
    try { saved = JSON.parse(draftStorage(storageKey) || '{}') || {}; } catch { /* Fresh draft if a local record was damaged. */ }
    const m = {
      type: 'group-plan', storageKey, confirmed: !!saved.confirmed, requirement: saved.requirement || '',
      cwd: saved.cwd ?? groupPlanDirectories()[0] ?? '', requestId: saved.requestId || '',
      id: saved.id || '', status: saved.id || saved.requestId ? 'checking' : 'edit'
    };
    state.modal = m;
    renderModal();
    if (m.status === 'checking') requestGroupPlan(m, m.id ? 'check' : 'generate');
  }

  function saveGroupPlan(m) {
    draftStorage(m.storageKey, JSON.stringify({ requirement: m.requirement, cwd: m.cwd, requestId: m.requestId, id: m.id, confirmed: m.confirmed }));
  }

  function refreshGroupPlan(m) {
    if (state.modal !== m) return;
    m.backdrop = null;
    renderModal();
  }

  async function requestGroupPlan(m, action) {
    if (state.modal !== m || m.busy) return;
    const previous = m.status;
    m.busy = true;
    m.error = '';
    if (action === 'generate') m.status = 'planning';
    if (action === 'create') { m.status = 'creating'; m.confirmed = true; }
    saveGroupPlan(m);
    if (previous !== m.status || action !== 'check' || m.status === 'checking' || m.backdrop?.querySelector('[role=alert]')) refreshGroupPlan(m);
    try {
      const base = '/workbench/group-plans';
      const path = `${base}/${encodeURIComponent(m.id)}`;
      const job = action === 'generate'
        ? await wbApi('POST', base, {requirement: m.requirement, cwd: m.cwd, requestId: m.requestId})
        : action === 'create' ? await wbApi('POST', path + '/create', {}) : await wbApi('GET', path);
      // The user may already have switched computers, closed this sheet or started another plan.
      if (state.modal !== m) return;
      if (!job?.id || !['planning','creating','ready','created','failed'].includes(job.status)) throw new Error(`${engineLabel()}没有返回建群进度，请更新${updateTargetLabel()}后重试。`);
      if (job.status === 'ready' && !Array.isArray(job.preview?.plan)) throw new Error('没有收到完整的协作方案，请重新查询。');
      if (job.status === 'created' && !job.result?.group?.id) throw new Error('没有收到群组编号，请重新查询。');
      const changed = job.status !== m.status;
      Object.assign(m, {id: job.id, status: job.status, preview: job.preview, result: job.result, error: job.error || '', busy: false});
      saveGroupPlan(m);
      if (changed || !['planning','creating'].includes(m.status)) refreshGroupPlan(m);
      if (m.status === 'planning' || m.status === 'creating') {
        setTimeout(() => requestGroupPlan(m, 'check'), 1200);
      }
    } catch (err) {
      if (state.modal !== m) return;
      m.busy = false;
      const message = String(err?.message || err);
      m.error = /未知的工作台接口|unknown workbench route/i.test(message) ? `请更新${updateTargetLabel()}后，再用 AI 建群。` : message;
      refreshGroupPlan(m);
    }
  }

  function groupPlanPreview(pv) {
    const mode = MODES.find(x => x.id === pv.spec?.mode)?.label;
    const rows = pv.plan.map(x => `<div class="wb-imp-row"><span class="wb-imp-ico">${agentLogo(x.agent, 'is-m')}</span>` +
      `<div class="wb-imp-main"><strong>${esc(memberLabel(x))}</strong><small>${esc([x.name && x.name !== x.role ? x.role : '', agentInfo(x.agent).short, x.model, effortLabel(x.effort), x.permissionLabel || x.permission].filter(Boolean).join(' · '))}</small>` +
      (x.scope || x.note ? `<small>${esc([x.scope,x.note].filter(Boolean).join(' · '))}</small>` : '') + (x.task ? `<span class="wb-imp-task">${esc(x.task)}</span>` : '') + '</div></div>').join('');
    return `<div class="wb-imp-sum"><strong>${esc(pv.spec?.name)}</strong><span>${esc([mode, `${pv.plan.length} 位成员`].filter(Boolean).join(' · '))}</span>` +
      (pv.spec?.goal ? `<small>${esc(pv.spec.goal)}</small>` : '') + `</div><div class="wb-imp-list">${rows}</div>` +
      (pv.warnings || []).map(w => `<p class="wb-imp-warn">${esc(w)}</p>`).join('');
  }

  function renderGroupPlan(rootEl, m) {
    const editing = m.status === 'edit', ready = m.status === 'ready', created = m.status === 'created', failed = m.status === 'failed';
    const workdirs = groupPlanDirectories();
    const custom = !workdirs.includes(m.cwd);
    const files = created ? m.result.files?.files : m.preview?.files;
    const incomplete = created && (!!m.result.failed?.length || !files?.length);
    const title = editing ? '用 AI 创建协作群' : ready ? '确认协作方案' : incomplete ? '群已建立，部分初始化未完成' : created ? '协作群已创建' : failed ? '建群未完成' : 'AI 建群';
    const note = m.status === 'connecting' ? '正在读取电脑上的项目目录…' : m.status === 'creating' ? '正在创建成员会话并写入初始化文件…' :
      m.status === 'checking' ? '正在读取上次的进度…' : 'AI 正在根据需求安排成员和任务…';
    let body;
    if (editing) {
      body = `<div class="wb-field"><label for="wb-plan-requirement">你想让这个团队完成什么？</label>` +
        `<textarea required maxlength="6000" name="requirement" id="wb-plan-requirement" rows="4" placeholder="例如：做一个待办清单。让一位成员负责界面，一位负责存储，再由一位成员验收。">${esc(m.requirement)}</textarea></div>` +
        `<div class="wb-field"><label for="wb-plan-project">电脑上的项目目录</label><select name="project" id="wb-plan-project">` +
        workdirs.map(dir => `<option value="${esc(dir)}" ${dir === m.cwd ? 'selected' : ''}>${esc(dir)}</option>`).join('') +
        `<option value="" ${custom ? 'selected' : ''}>输入其他目录…</option></select></div>` +
        `<div class="wb-field" ${custom ? '' : 'hidden'}><label for="wb-plan-directory">项目绝对路径</label><input type="text" id="wb-plan-directory" name="directory" ${custom ? 'required' : ''} value="${esc(custom ? m.cwd : '')}"></div>`;
    } else if (ready) {
      body = groupPlanPreview(m.preview);
    } else if (created) {
      const {group, failed: issues = []} = m.result;
      body = `<div class="wb-imp-sum"><strong>${esc(group.name)}</strong><span>${group.members?.length || 0} 位成员</span></div>` +
        (issues.length ? `<div role="alert" class="wb-imp-errors">${issues.map(x => `<div>${esc(memberLabel(x))} ${esc(x.error)}</div>`).join('')}</div>` : '');
    } else {
      body = `<p class="wb-imp-note" role="status">${m.error ? '' : note}</p>`;
    }
    if (ready || created) {
      const dir = created ? m.result.files?.dir : m.cwd;
      body += `<div class="wb-field wb-plan-files"><strong>${created ? '已写入的文件' : '将初始化的文件'}</strong>` +
        (dir ? `<small>${esc(dir)}</small>` : '') +
        (created && !files?.length ? '<small>尚未收到文件写入记录。</small>' : '') +
        (Array.isArray(files) && files.length ? `<ul>${files.map(file => `<li>${esc(file)}</li>`).join('')}</ul>` : '') + '</div>';
    }
    const canEdit = ready || failed || (m.error && m.status !== 'connecting' && !m.confirmed && !created);
    const label = editing ? '生成方案' : ready ? '确认创建' : created ? '进入协作群' : failed ? '' : m.error ? '重试' : '';
    rootEl.innerHTML = `<div class="wb-modal-backdrop" data-action="close-modal-backdrop"><form class="wb-modal" id="wb-form-group-plan" data-status="${esc(m.status)}" aria-labelledby="wb-plan-title">` +
      `<div class="wb-modal-head"><h3 tabindex="-1" id="wb-plan-title">${title}</h3><button type="button" class="wb-icon-btn" aria-label="关闭" data-action="close-modal">×</button></div>` +
      body + (m.error ? `<p role="alert" class="wb-nt-error">${esc(m.error)}</p>` : '') +
      `<div class="wb-modal-foot"><button type="button" class="secondary" data-action="${canEdit ? 'edit-group-plan' : 'close-modal'}">${canEdit ? '修改需求' : editing || created ? '关闭' : '收起'}</button>` +
      (label ? `<button type="submit" class="primary" ${m.busy ? 'disabled' : ''}>${label}</button>` : '') + '</div></form></div>';
    m.backdrop = rootEl.firstElementChild;
    (editing && !isMobileWorkbench() ? m.backdrop.querySelector('textarea') : m.backdrop.querySelector('h3')).focus({preventScroll: true});
  }

  const groupPageSize = 30;
  const groupTitleKey = text => String(text || '').normalize('NFKC').trim().toLowerCase();

  const memberLabel = m => m?.name || m?.role || '成员';

  function availableMemberName(members, backend) {
    const used = new Set(Array.from(members, m => groupTitleKey(memberLabel(m))));
    const base = agentInfo(backend).short || '成员';
    let name = base;
    for (let i = 2; used.has(groupTitleKey(name)); i++) name = base + ' ' + i;
    return name;
  }

  function checkMemberName(input, used) {
    const key = groupTitleKey(input.value);
    const error = !key ? '请填写成员名称' : used.has(key) ? '群内已有同名成员，请换一个名称' : '';
    input.setCustomValidity(error);
    if (error) { input.reportValidity(); return false; }
    used.add(key);
    return true;
  }

  function groupThreadIdentity(t, duplicate = false) {
    const title = t.title || '未命名会话';
    const meta = [agentInfo(t.backend).name, t.cwd ? Md.projectLabel(t.cwd) : '', mobileTime(t.updatedAt)];
    if (duplicate) meta.push(t.id.slice(-8));
    return `<span class="wb-ge-identity"><strong class="wb-ge-title">${esc(title)}</strong>` +
      `<small class="wb-ge-meta" title="${esc(t.cwd || '')}">${esc(meta.filter(Boolean).join(' · '))}</small></span>`;
  }

  function matchingGroupThreads(query, backend, exclude) {
    const terms = groupTitleKey(query).split(/\s+/).filter(Boolean);
    return state.threads.filter(t => (!backend || t.backend === backend) && !exclude?.has(t.id) &&
      terms.every(term => groupTitleKey(t.title || '未命名会话').includes(term)));
  }

  function duplicateThreadTitles(threads) {
    const key = t => JSON.stringify([t.backend, groupTitleKey(t.title), Md.projectLabel(t.cwd)]);
    const seen = new Set(), duplicates = new Set();
    for (const thread of threads) {
      const id = key(thread);
      if (seen.has(id)) duplicates.add(id);
      seen.add(id);
    }
    return t => duplicates.has(key(t));
  }

  function groupEditorBackends() {
    const raw = state.backends.length
      ? state.backends
      : Object.keys(AGENTS).map((id) => ({ id, name: AGENTS[id].name, installed: true }));
    const installed = raw.filter((b) => b.installed !== false);
    return installed.length ? installed : raw;
  }

  function addNewGroupEditorRole(m, presetRole = '') {
    if (!m || m.type !== 'group-editor') return null;
    m.newMembers ||= new Map();
    m.newSeq = (m.newSeq || 0) + 1;
    const draftId = `new-role-${m.newSeq}`;
    const available = groupEditorBackends();
    const backend = available[(m.newSeq - 1) % available.length]?.id || 'codex';
    const allCurrent = [...m.members.values(), ...m.newMembers.values()];
    const defaultRoles = ['实现工程师', '架构师', '测试员', '审稿人', '调研员', '协调员'];
    const role = String(presetRole || '').trim() || defaultRoles[(m.newSeq - 1) % defaultRoles.length];
    const workdirs = [...new Set([state.workspace, ...state.recentWorkdirs].filter(Boolean))];
    const item = {
      draftId,
      backend,
      name: availableMemberName(allCurrent, backend),
      autoName: true,
      role,
      roleNote: '',
      cwd: workdirs[0] || '',
      driverMode: 'auto',
      text: '',
    };
    m.newMembers.set(draftId, item);
    updateGroupPicker(m);
    const card = m.form?.querySelector(`.wb-ge-new-role[data-new-id="${CSS.escape(draftId)}"]`);
    card?.scrollIntoView({ block: 'nearest' });
    card?.querySelector('.wb-ge-new-name')?.focus({ preventScroll: true });
    return item;
  }

  function updateGroupPicker(m) {
    const form = m.form;
    m.newMembers ||= new Map();
    const index = new Map(state.threads.map(t => [t.id, t]));
    const manager = form.querySelector('#wb-ge-supervisor');
    manager.parentElement.hidden = (m.group ? groupMode(m.group) : form.querySelector('#wb-ge-mode').value) !== 'supervisor';
    if (!manager.parentElement.hidden) {
      const current = manager.value || m.group?.supervisorId;
      const allSupCandidates = [
        ...[...m.members].map(([id, mem]) => [id, memberLabel(mem)]),
        ...[...m.newMembers].map(([id, mem]) => [id, `新建 · ${memberLabel(mem)}`]),
      ];
      const options = allSupCandidates.map(([id, label]) => '<option value="' + esc(id) + '">' + esc(label) + '</option>').join('');
      if (manager.groupOptions !== options) {
        manager.innerHTML = manager.groupOptions = options;
        if (allSupCandidates.some(([id]) => id === current)) manager.value = current;
      }
    }
    const backends = [...new Set(state.threads.map(t => t.backend).filter(Boolean))].sort((a, b) =>
      agentInfo(a).name.localeCompare(agentInfo(b).name));
    // Keep an active filter available even if its last thread disappears mid-edit.
    if (m.backendFilter && !backends.includes(m.backendFilter)) backends.push(m.backendFilter);
    const filters = ['', ...backends].map(id =>
      `<button type="button" class="wb-ge-filter" data-action="group-filter" data-backend="${esc(id)}" aria-pressed="${m.backendFilter === id}">${id ? esc(agentInfo(id).short) : '全部'}</button>`).join('');
    if (filters !== m.filtersMarkup) {
      form.querySelector('.wb-ge-filters').innerHTML = m.filtersMarkup = filters;
    }
    const query = form.elements.namedItem('threadSearch').value.trim();
    const matches = matchingGroupThreads(query, m.backendFilter);
    const duplicate = duplicateThreadTitles(matches);
    const displayed = matches.slice(0, m.resultLimit);
    const rows = displayed.map(t => `<label class="wb-pick-row wb-ge-result">` +
      `<input type="checkbox" class="wb-ge-chk" value="${esc(t.id)}" aria-label="选择 ${esc(t.title || '未命名会话')}">` +
      groupThreadIdentity(t, duplicate(t)) + '</label>').join('');
    const results = form.querySelector('.wb-pick-list');
    const remaining = matches.length - displayed.length;
    const markup = rows + (remaining ? `<button type="button" class="wb-ge-more" data-action="group-more">显示更多（还有 ${remaining} 条）</button>` : '');
    if (markup !== m.resultsMarkup) {
      results.innerHTML = m.resultsMarkup = markup;
    }
    for (const chk of results.querySelectorAll('.wb-ge-chk')) chk.checked = m.members.has(chk.value);
    results.hidden = !matches.length;
    const status = matches.length ? `共 ${matches.length} 个可选对话${m.members.size ? ` · 已勾选 ${m.members.size} 个` : ''}` : query || m.backendFilter ?
      '没有匹配的对话' : state.loadingError ? '会话列表暂不可用' : state.loaded ? '暂无可选对话' : '正在读取对话…';
    const counter = form.querySelector('.wb-ge-result-count');
    if (counter.textContent !== status) counter.textContent = status;

    const presets = state.rolePresets.length ? state.rolePresets.map(r => r.label) :
      ['架构师', '实现工程师', '审稿人', '测试员', '调研员', '协调员'];
    const choices = presets.map(role =>
      `<button type="button" data-action="group-set-role" data-role="${esc(role)}">${esc(role)}</button>`).join('');

    const newSection = form.querySelector('.wb-ge-new-section');
    if (newSection) {
      newSection.hidden = !m.newMembers.size;
      newSection.querySelector('h4').textContent = `新建并拉入的角色（${m.newMembers.size}）`;
      const newList = newSection.querySelector('.wb-ge-new-list');
      const existingNewCards = new Map([...newList.children].map(el => [el.dataset.newId, el]));
      for (const [id, el] of existingNewCards) if (!m.newMembers.has(id)) el.remove();
      const backendChoices = (state.backends.length ? state.backends : Object.keys(AGENTS).map(id => ({ id, name: AGENTS[id].name, installed: true })));
      for (const [draftId, item] of m.newMembers) {
        let card = existingNewCards.get(draftId);
        if (!card) {
          const opts = backendChoices.map(b => `<option value="${esc(b.id)}" ${b.id === item.backend ? 'selected' : ''}>${esc(b.name)}${b.installed === false ? '（未检测到）' : ''}</option>`).join('');
          newList.insertAdjacentHTML('beforeend',
            `<section class="wb-ge-new-role" data-new-id="${esc(draftId)}">` +
              `<div class="wb-ge-member-head wb-ge-new-head">` +
                `<div class="wb-ge-new-head-left">` +
                  `<span class="wb-ge-new-badge">新建角色</span>` +
                  `<select class="wb-ge-new-backend" data-new-id="${esc(draftId)}" aria-label="选择新建角色的智能体">${opts}</select>` +
                `</div>` +
                `<button type="button" class="wb-ge-remove" data-action="group-remove-new-role" data-new-id="${esc(draftId)}" aria-label="移除新建角色">移除</button>` +
              `</div>` +
              `<div class="wb-ge-member-fields">` +
                `<label><span>成员名称</span><input class="wb-ge-member-name wb-ge-new-name" data-new-id="${esc(draftId)}" maxlength="24" required placeholder="如小白" value="${esc(item.name || '')}"></label>` +
                `<label><span>角色</span><input class="wb-ge-role wb-ge-new-role-input" data-new-id="${esc(draftId)}" maxlength="24" value="${esc(item.role || '')}"></label>` +
                `<label><span>职责（可选）</span><input class="wb-ge-note wb-ge-new-note" data-new-id="${esc(draftId)}" maxlength="160" placeholder="如：负责前端实现与测试" value="${esc(item.roleNote || '')}"></label>` +
              `</div>` +
              `<details class="wb-ge-presets"><summary>常用角色</summary><div>${choices}</div></details>` +
              `<details class="wb-ge-new-adv"><summary>目录、运行方式与开场指令（可选）</summary>` +
                `<div class="wb-ge-new-adv-grid">` +
                  `<label><span>项目目录</span><input class="wb-ge-new-cwd" data-new-id="${esc(draftId)}" type="text" list="wb-ge-cwds" value="${esc(item.cwd || '')}" placeholder="工作目录路径"></label>` +
                  `<label><span>运行方式</span><select class="wb-ge-new-driver" data-new-id="${esc(draftId)}"><option value="auto" ${item.driverMode === 'auto' ? 'selected' : ''}>跟随默认</option><option value="background" ${item.driverMode === 'background' ? 'selected' : ''}>后台运行</option><option value="foreground" ${item.driverMode === 'foreground' ? 'selected' : ''}>前台联动</option></select></label>` +
                  `<label class="is-full"><span>开场指令（可选）</span><input class="wb-ge-new-text" data-new-id="${esc(draftId)}" type="text" value="${esc(item.text || '')}" placeholder="留空则按角色与群目标自动生成开场指令"></label>` +
                `</div>` +
              `</details>` +
            `</section>`
          );
          card = newList.lastElementChild;
        }
      }
    }

    const selected = form.querySelector('.wb-ge-selected');
    selected.hidden = !m.members.size;
    selected.querySelector('h4').textContent = `已选成员（${m.members.size}）`;
    const list = selected.querySelector('.wb-ge-members');
    const cards = new Map([...list.children].map(el => [el.dataset.tid, el]));
    for (const [id, el] of cards) if (!m.members.has(id)) el.remove();
    for (const [id, mem] of m.members) {
      const thread = index.get(id) || mem;
      const title = thread.title || id;
      let card = cards.get(id);
      if (!card) {
        list.insertAdjacentHTML('beforeend', `<section class="wb-ge-member" data-tid="${esc(id)}">` +
          `<div class="wb-ge-member-head"><span></span><button type="button" class="wb-ge-remove" data-action="group-remove" data-id="${esc(id)}">移除</button></div>` +
          `<div class="wb-ge-member-fields"><label><span>成员名称</span><input class="wb-ge-member-name" data-tid="${esc(id)}" maxlength="24" required placeholder="如小白" value="${esc(mem.name || '')}"></label>` +
          `<label><span>角色</span><input class="wb-ge-role" data-tid="${esc(id)}" maxlength="24" value="${esc(mem.role)}"></label>` +
          `<label><span>职责（可选）</span><input class="wb-ge-note" data-tid="${esc(id)}" maxlength="160" value="${esc(mem.roleNote || '')}"></label></div>` +
          `<details class="wb-ge-presets"><summary>常用角色</summary><div></div></details></section>`);
        card = list.lastElementChild;
      }
      // Leave the inputs mounted across polling and searches, including during IME composition.
      const head = card.querySelector('.wb-ge-member-head');
      const identity = groupThreadIdentity({ ...thread, id, title }, duplicate(thread));
      if (card.groupIdentity !== identity) {
        head.firstElementChild.outerHTML = card.groupIdentity = identity;
        head.querySelector('button').setAttribute('aria-label', `移除 ${title}`);
        card.querySelector('.wb-ge-member-name').setAttribute('aria-label', `${title}的成员名称`);
        card.querySelector('.wb-ge-role').setAttribute('aria-label', `${title}的角色`);
        card.querySelector('.wb-ge-note').setAttribute('aria-label', `${title}的职责`);
      }
      if (card.groupRoles !== choices) card.querySelector('details div').innerHTML = card.groupRoles = choices;
    }

    const submitBtn = form.querySelector('.wb-modal-foot [type="submit"]');
    if (submitBtn && !submitBtn.disabled) {
      const nNew = m.newMembers.size;
      const baseText = m.group ? '保存修改' : '创建群组';
      submitBtn.textContent = nNew ? `${baseText}并新建 ${nNew} 个角色` : baseText;
    }
  }

  function updateNewMember(m) {
    const form = m.form;
    const existing = m.source === 'existing';
    const members = state.groups.find(g => g.id === m.groupId)?.members || [];
    const thread = m.thread;
    for (const btn of form.querySelectorAll('[data-action="new-member-source"]')) btn.setAttribute('aria-pressed', btn.dataset.source === m.source);
    form.querySelector('.wb-nm-existing').hidden = !existing;
    for (const el of form.querySelectorAll('.wb-nm-create')) el.hidden = existing;
    const selected = form.querySelector('.wb-nm-selection');
    selected.hidden = !thread;
    form.querySelector('.wb-nm-searching').hidden = !!thread;
    if (existing && !thread) {
      const query = form.querySelector('#wb-nm-search').value;
      const matches = matchingGroupThreads(query, '', new Set(members.map(x => x.threadId)));
      const duplicate = duplicateThreadTitles(matches);
      const rows = matches.slice(0, m.resultLimit).map(t => `<button type="button" class="wb-nm-row" data-action="new-member-pick" data-id="${esc(t.id)}">` +
        agentLogo(t.backend, 'is-m') + groupThreadIdentity(t, duplicate(t)) + icon('chevronRight') + '</button>');
      if (matches.length > m.resultLimit) rows.push(`<button type="button" class="wb-ge-more" data-action="new-member-more">显示更多（还有 ${matches.length - m.resultLimit} 条）</button>`);
      const markup = rows.join('');
      if (markup !== m.resultsMarkup) form.querySelector('#wb-nm-results').innerHTML = m.resultsMarkup = markup;
      form.querySelector('#wb-nm-results').hidden = !matches.length;
      form.querySelector('.wb-nm-count').textContent = matches.length ? `可选对话 · ${matches.length}` : query.trim() ? '没有匹配的对话' :
        state.loadingError ? '会话列表暂不可用' : state.loaded ? '暂无可加入的对话' : '正在读取对话…';
    } else if (existing) {
      selected.innerHTML = agentLogo(thread.backend, 'is-m') + groupThreadIdentity(thread) + '<button type="button" class="wb-ghost" data-action="new-member-reselect">更换</button>';
    }
    const ready = !existing || !!thread;
    form.querySelector('.wb-nm-identity').hidden = !ready;
    form.querySelector('.wb-nm-details').hidden = !ready;
    const name = form.querySelector('#wb-nm-name');
    name.disabled = !ready;
    if (ready && (!name.value || name.value === m.autoName)) {
      m.autoName = availableMemberName(members, existing ? thread.backend : form.querySelector('#wb-nm-backend').value);
      name.value = m.autoName;
      name.setCustomValidity('');
    }
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = !ready;
    submit.textContent = existing ? '加入群组' : '新建并加入';
  }

  function renderModal() {
    const rootEl = document.getElementById('wb-modal-root');
    if (!rootEl) return;
    const m = state.modal;
    if (!m) { rootEl.innerHTML = ''; return; }

    if (m.backdrop) {
      if (m.backdrop.parentElement !== rootEl) rootEl.replaceChildren(m.backdrop);
      if (m.type === 'new-member' && !m.submitting && m.source === 'existing' && !m.thread) updateNewMember(m);
      return;
    }
    if (m.type === 'rename-row') {
      rootEl.innerHTML = `<div class="wb-modal-backdrop" data-action="close-modal-backdrop"><form class="wb-modal wb-rail-rename" id="wb-rail-rename" role="dialog" aria-modal="true" aria-labelledby="wb-rename-heading">
        <div class="wb-modal-head"><h3 id="wb-rename-heading">重命名${m.group ? '协作群' : '会话'}</h3><button type="button" class="wb-icon-btn" data-action="close-modal" aria-label="关闭">×</button></div>
        <div class="wb-field"><label for="wb-rename-value">${m.group ? '协作群名称' : '会话标题'}</label><input id="wb-rename-value" value="${esc(m.title)}" maxlength="${m.group ? 60 : 200}" required autocomplete="off"></div>
        <div class="wb-modal-foot"><button type="button" class="secondary" data-action="close-modal">取消</button><button type="submit" class="primary">保存</button></div></form></div>`;
      m.backdrop = rootEl.firstElementChild;
      const input = rootEl.querySelector('#wb-rename-value');
      input.focus(); input.select();
      return;
    }
    if (m.type === 'rename-member') {
      const info = agentInfo(m.backend);
      const roleHint = m.role && m.role !== m.name ? ` · ${m.role}` : '';
      rootEl.innerHTML = `<div class="wb-modal-backdrop" data-action="close-modal-backdrop"><form class="wb-modal wb-rail-rename" id="wb-form-rename-member" role="dialog" aria-modal="true" aria-labelledby="wb-rm-heading">
        <div class="wb-modal-head"><h3 id="wb-rm-heading">重命名成员</h3><button type="button" class="wb-icon-btn" data-action="close-modal" aria-label="关闭">×</button></div>
        <div class="wb-rm-meta">${agentLogo(m.backend, 'is-xs')}<span>${esc(info.name)}${esc(roleHint)}</span></div>
        <div class="wb-field"><label for="wb-rm-name">成员名称</label><input id="wb-rm-name" value="${esc(m.name)}" maxlength="24" required autocomplete="off" placeholder="输入新名称（最多 24 字）"></div>
        <div class="wb-modal-foot"><button type="button" class="secondary" data-action="close-modal">取消</button><button type="submit" class="primary">保存</button></div></form></div>`;
      m.backdrop = rootEl.firstElementChild;
      const input = rootEl.querySelector('#wb-rm-name');
      input.focus(); input.select();
      return;
    }
    if (m.type === 'lightbox') {
      const list = m.images || [];
      const idx = Math.max(0, Math.min(m.index || 0, Math.max(0, list.length - 1)));
      const cur = list[idx];
      const cached = cur?.dataUrl ? { status: 'ready', dataUrl: cur.dataUrl, bytes: cur.bytes, mimeType: cur.mimeType } : state.imageCache.get(cur?.key);
      if (cur && !cur.dataUrl && !cached && cur.ref) {
        ensureImageLoaded(cur.threadId, cur.ref, cur.key);
      }
      const zoom = Number(m.zoom) || 1;
      const src = cur?.dataUrl || cached?.dataUrl || '';
      const sizeText = formatBytes(cur?.bytes || cached?.bytes);
      const countText = list.length > 1 ? `${idx + 1} / ${list.length}` : '';
      const preview = [cur, src, zoom, countText, sizeText, cached?.error];
      if (m.preview && rootEl.firstElementChild?.classList.contains('wb-lightbox-backdrop') &&
          preview.every((value, index) => value === m.preview[index])) return;
      m.preview = preview;
      rootEl.innerHTML =
        `<div class="wb-lightbox-backdrop" data-action="close-modal-backdrop" role="dialog" aria-modal="true" aria-label="图片放大预览">` +
          `<div class="wb-lightbox-stage" data-action="close-modal-backdrop">` +
            (list.length > 1 ? `<button type="button" class="wb-lb-nav wb-lb-prev" data-action="lightbox-step" data-delta="-1" aria-label="上一张">‹</button>` : '') +
            (src
              ? `<div class="wb-lb-scroll"><img class="wb-lb-img ${zoom > 1 ? 'is-zoomed' : ''}" src="${esc(src)}" alt="放大图片" data-action="lightbox-toggle-zoom" style="${zoom !== 1 ? `transform:scale(${zoom});transform-origin:center center;` : ''}"></div>`
              : `<div class="wb-lb-loading">${cached?.status === 'error' ? esc(cached.error || '图片无法加载') : '正在加载原图…'}</div>`) +
            (list.length > 1 ? `<button type="button" class="wb-lb-nav wb-lb-next" data-action="lightbox-step" data-delta="1" aria-label="下一张">›</button>` : '') +
          `</div>` +
          `<div class="wb-lb-bar">` +
            `<div class="wb-lb-meta">${countText ? `<span>${countText}</span>` : ''}${sizeText ? `<span>${esc(sizeText)}</span>` : ''}<span>${Math.round(zoom * 100)}%</span></div>` +
            `<div class="wb-lb-tools">` +
              `<button type="button" class="wb-lb-btn" data-action="lightbox-zoom" data-delta="-0.5" title="缩小 (-)">${icon('zoomOut')}</button>` +
              `<button type="button" class="wb-lb-btn" data-action="lightbox-zoom" data-reset="1" title="适应屏幕 (0)">适应</button>` +
              `<button type="button" class="wb-lb-btn" data-action="lightbox-zoom" data-delta="0.5" title="放大 (+)">${icon('zoomIn')}</button>` +
              (src ? `<button type="button" class="wb-lb-btn" data-action="lightbox-copy" title="复制图片到剪贴板">复制图片</button>` : '') +
              `<button type="button" class="wb-lb-btn" data-action="close-modal" title="关闭 (Esc)">关闭</button>` +
            `</div>` +
          `</div>` +
        `</div>`;
      return;
    }

    if (m.type === 'palette') {
      const items = getPaletteItems(state.paletteQuery);
      state.paletteIndex = Math.max(0, Math.min(state.paletteIndex, Math.max(0, items.length - 1)));
      let input = rootEl.querySelector('#wb-palette-input');
      if (!input) {
        rootEl.innerHTML =
          `<div class="wb-modal-backdrop" data-action="close-modal-backdrop"><div class="wb-palette" role="dialog" aria-modal="true" aria-label="快速跳转">` +
          `<input id="wb-palette-input" class="wb-palette-input" aria-label="搜索会话、协作群或快捷动作" placeholder="搜索会话、协作群或快捷动作…" autocomplete="off">` +
          `<div class="wb-palette-list"></div></div></div>`;
        input = rootEl.querySelector('#wb-palette-input');
        input.value = state.paletteQuery;
        input.focus();
      }
      const list = rootEl.querySelector('.wb-palette-list');
      const results = items.map((it, idx) =>
        `<button type="button" class="wb-palette-item ${idx === state.paletteIndex ? 'is-active' : ''}" data-action="run-palette" data-kind="${esc(it.kind)}" data-id="${esc(it.id)}">` +
          `<span>${esc(it.label)}</span><span class="subtle">${esc(it.hint || '')}</span></button>`
      ).join('') || '<div class="wb-status-note">没有匹配项</div>';
      if (results !== m.resultMarkup) {
        list.innerHTML = results;
        m.resultMarkup = results;
        if (document.activeElement === input) list.querySelector('.is-active')?.scrollIntoView({block: 'nearest'});
      }
      return;
    }

    if (m.type === 'new-task') {
      const workdirs = [...new Set([state.workspace, ...state.recentWorkdirs].filter(Boolean))];
      const backendOpts = (state.backends.length ? state.backends : Object.keys(AGENTS).map((id) => ({ id, name: AGENTS[id].name, installed: true }))).map((b) =>
        `<option value="${esc(b.id)}">${esc(b.name)}${b.installed ? '' : '（未检测到）'} · 默认${effectiveDriver(b.id) === 'background' ? '后台' : '前台'}</option>`
      ).join('');
      rootEl.innerHTML =
        `<div class="wb-modal-backdrop" data-action="close-modal-backdrop">` +
          `<form class="wb-modal" id="wb-form-new-task">` +
            `<div class="wb-modal-head"><h3>发起新任务</h3><button type="button" class="wb-icon-btn" data-action="close-modal">×</button></div>` +
            `<div class="wb-field"><label>选择智能体</label><select id="wb-nt-backend" data-action="picker-backend" data-prefix="wb-nt">${backendOpts}</select></div>` +
            settingsFieldsHtml('wb-nt') +
            `<div class="wb-field"><label for="wb-nt-mode">运行方式</label>` +
              `<select id="wb-nt-mode">` +
                `<option value="">跟随工作台驱动设置</option>` +
                `<option value="background">后台运行（保留桌面焦点）</option>` +
                `<option value="foreground">前台联动（官方桌面窗口）</option>` +
              `</select>` +
            `</div>` +
            `<div class="wb-field"><label>项目目录</label>` +
              `<input id="wb-nt-cwd" type="text" list="wb-cwd-list" value="${esc(workdirs[0] || '')}" placeholder="例如 D:\\work\\my-project">` +
              `<datalist id="wb-cwd-list">${workdirs.map((w) => `<option value="${esc(w)}"></option>`).join('')}</datalist>` +
            `</div>` +
            `<div class="wb-field"><label for="wb-nt-prompt">任务描述</label><textarea id="wb-nt-prompt" aria-label="任务描述" placeholder="输入要让智能体完成的第一条任务…"></textarea></div>` +
            `<div class="wb-nt-message" role="status" hidden><strong>正在发送</strong><p></p></div>` +
            attachChipsHtml(m) +
            `<p class="wb-nt-error" role="alert" hidden></p>` +
            `<button type="button" class="secondary" data-action="antigravity-sign-in-settings" hidden>打开反重力设置</button>` +
            `<button type="button" class="secondary" data-action="nt-foreground-retry" hidden>改用前台发送</button>` +
            `<div class="wb-modal-foot">` +
              `<input id="wb-nt-files" type="file" multiple hidden><button type="button" class="secondary" data-action="nt-attach">${icon('plus')} 添加附件</button>` +
              `<button type="button" class="secondary" data-action="close-modal">取消</button>` +
              `<button type="submit" class="primary">创建并发送</button>` +
            `</div>` +
          `</form>` +
        `</div>`;
      m.form = rootEl.querySelector('#wb-form-new-task');
      m.backdrop = m.form.parentElement;
      document.getElementById('wb-nt-prompt')?.focus();
      fillPicker('wb-nt', document.getElementById('wb-nt-backend')?.value || 'codex');
      return;
    }

    if (m.type === 'group-editor') {
      const editing = m.group || null;
      if (m.form && rootEl.contains(m.form)) {
        updateGroupPicker(m);
        return;
      }
      m.members = new Map();
      m.newMembers = new Map();
      m.newSeq = 0;
      for (const mem of editing?.members || []) {
        m.members.set(mem.threadId, { ...mem, name: mem.name || availableMemberName(m.members.values(), mem.backend) });
      }
      if (m.preselectThreadId && !m.members.has(m.preselectThreadId)) {
        const thread = state.threads.find(t => t.id === m.preselectThreadId);
        m.members.set(m.preselectThreadId, { threadId: m.preselectThreadId, backend: thread?.backend, title: thread?.title, name: availableMemberName(m.members.values(), thread?.backend), role: '实现工程师' });
      }
      m.backendFilter = '';
      m.resultLimit = groupPageSize;
      const workdirs = [...new Set([state.workspace, ...state.recentWorkdirs].filter(Boolean))];
      rootEl.innerHTML =
        `<div class="wb-modal-backdrop" data-action="close-modal-backdrop">` +
          `<form class="wb-modal" id="wb-form-group" aria-labelledby="wb-ge-heading">` +
            `<div class="wb-modal-head"><h3 id="wb-ge-heading" tabindex="-1">${editing ? '管理协作群组与成员角色' : '创建跨 Agent 协作群组'}</h3><button type="button" class="wb-icon-btn" data-action="close-modal" aria-label="关闭">×</button></div>` +
            `<div class="wb-field"><label for="wb-ge-name">群组名称</label><input id="wb-ge-name" type="text" required value="${esc(editing?.name || '')}" placeholder="例如：项目开发协作"></div>` +
            `<section class="wb-group-picker" aria-label="选择群成员">` +
              `<div class="wb-ge-picker-head">` +
                `<label for="wb-ge-search">从现有列表多选拉入</label>` +
                `<button type="button" class="wb-ge-add-role-btn" data-action="group-add-new-role">${icon('plus')} 新建角色拉入群</button>` +
              `</div>` +
              `<div class="wb-ge-searchbox">${icon('search')}<input id="wb-ge-search" name="threadSearch" type="search" autocomplete="off" placeholder="搜索各个 Agent 的对话标题，勾选即可多选拉入" aria-label="搜索对话标题" aria-controls="wb-ge-results"></div>` +
              `<div class="wb-ge-filters" role="group" aria-label="按 Agent 筛选"></div><div class="wb-ge-result-count" role="status"></div>` +
              `<div class="wb-pick-list" id="wb-ge-results"></div>` +
              `<datalist id="wb-ge-cwds">${workdirs.map(w => `<option value="${esc(w)}"></option>`).join('')}</datalist>` +
              `<div class="wb-ge-new-section" hidden>` +
                `<div class="wb-ge-new-section-head">` +
                  `<h4 class="wb-ge-selected-title"></h4>` +
                  `<div class="wb-ge-quick-roles">` +
                    `<button type="button" class="wb-ge-quick-role" data-action="group-add-new-role" data-role="架构师">+ 架构师</button>` +
                    `<button type="button" class="wb-ge-quick-role" data-action="group-add-new-role" data-role="实现工程师">+ 实现工程师</button>` +
                    `<button type="button" class="wb-ge-quick-role" data-action="group-add-new-role" data-role="测试员">+ 测试员</button>` +
                    `<button type="button" class="wb-ge-quick-role" data-action="group-add-new-role" data-role="审稿人">+ 审稿人</button>` +
                  `</div>` +
                `</div>` +
                `<div class="wb-ge-new-list"></div>` +
                `<button type="button" class="wb-ge-add-more-role" data-action="group-add-new-role">${icon('plus')} 再新建一个角色</button>` +
              `</div>` +
              `<div class="wb-ge-selected" hidden><h4 class="wb-ge-selected-title"></h4><div class="wb-ge-members"></div></div>` +
            `</section>` +
            `<div class="wb-field"><label for="wb-ge-goal">共同目标（可选）</label><input id="wb-ge-goal" type="text" value="${esc(editing?.goal || '')}" placeholder="例如：Claude 设计与审查 + Codex 编码与测试"></div>` +
            `<div class="wb-field"><label for="wb-ge-brief">群共享简报（可选）</label><textarea id="wb-ge-brief" placeholder="写下统一约定、架构边界，成员间交接时可一键携带…">${esc(editing?.brief || '')}</textarea></div>` +
            (editing ? '' : `<div class="wb-field"><label for="wb-ge-mode">协作方式</label><select id="wb-ge-mode">${['teamwork','supervisor'].map(id => MODES.find(m=>m.id===id)).map(x => `<option value="${x.id}">${x.label}</option>`).join('')}</select></div>`) +
            '<div class="wb-field" hidden><label for="wb-ge-supervisor">主管成员</label><select id="wb-ge-supervisor"></select></div>' +
            `<div class="wb-modal-foot">` +
              (editing ? `<button type="button" class="wb-btn-mini danger" style="margin-right:auto;" data-action="delete-group" data-id="${esc(editing.id)}">解散群组</button>`
                : `<button type="button" class="wb-ghost" style="margin-right:auto;" data-action="open-group-plan">用 AI 建群…</button>`) +
              `<button type="button" class="secondary" data-action="close-modal">取消</button>` +
              `<button type="submit" class="primary">${editing ? '保存修改' : '创建群组'}</button>` +
            `</div>` +
          `</form>` +
        `</div>`;
      m.form = rootEl.querySelector('#wb-form-group');
      updateGroupPicker(m);
      const initialFocus = isMobileWorkbench() ? '#wb-ge-heading' : '#wb-ge-name';
      m.form.querySelector(initialFocus)?.focus({preventScroll: true});
      return;
    }

    if (m.type === 'group-plan') {
      renderGroupPlan(rootEl, m);
      return;
    }

    if (m.type === 'compare') {
      const workdirs = [...new Set([state.workspace, ...state.recentWorkdirs].filter(Boolean))];
      const list = state.backends.length ? state.backends : Object.keys(AGENTS).map((id) => ({ id, name: AGENTS[id].name }));
      const defaults = ['codex', 'claude', '', ''];
      const row = (i) => {
        const opts = (i >= 2 ? `<option value="">（不参加）</option>` : '') +
          list.map((b) => `<option value="${esc(b.id)}" ${b.id === defaults[i] ? 'selected' : ''}>${esc(b.name)}</option>`).join('');
        return (
          `<div class="wb-compare-row">` +
            `<div class="wb-field"><label>方案 ${'ABCD'[i]}</label><select id="wb-cmp-b${i}" data-action="picker-backend" data-prefix="wb-cmp${i}">${opts}</select></div>` +
            settingsFieldsHtml(`wb-cmp${i}`, { withPermission: false }) +
          `</div>`
        );
      };
      rootEl.innerHTML =
        `<div class="wb-modal-backdrop" data-action="close-modal-backdrop">` +
          `<form class="wb-modal wb-modal-wide" id="wb-form-compare">` +
            `<div class="wb-modal-head"><h3>对比派单</h3><button type="button" class="wb-icon-btn" data-action="close-modal">×</button></div>` +
            `<div class="subtle">同一个需求同时派给 2 到 4 家（也可以是同一家的不同模型、不同强度）：后台的同时发，前台的依次发，然后并排对比。</div>` +
            [0, 1, 2, 3].map(row).join('') +
            `<div class="wb-field"><label>项目目录</label><input id="wb-cmp-cwd" type="text" list="wb-cmp-cwds" value="${esc(workdirs[0] || '')}" placeholder="工作目录路径"><datalist id="wb-cmp-cwds">${workdirs.map((w) => `<option value="${esc(w)}"></option>`).join('')}</datalist></div>` +
            `<div class="wb-field"><label>共同需求 / 问题</label><textarea id="wb-cmp-prompt" required placeholder="输入你想让几家同时作答的问题或方案需求…"></textarea></div>` +
            `<div class="wb-modal-foot">` +
              `<button type="button" class="secondary" data-action="close-modal">取消</button>` +
              `<button type="submit" class="primary">同时派发并对比</button>` +
            `</div>` +
          `</form>` +
        `</div>`;
      m.backdrop = rootEl.firstElementChild;
      document.getElementById('wb-cmp-prompt')?.focus();
      [0, 1, 2, 3].forEach((i) => {
        const b = document.getElementById(`wb-cmp-b${i}`)?.value;
        if (b) fillPicker(`wb-cmp${i}`, b); else applyPickerOptions(`wb-cmp${i}`, { supported: false, models: [] });
      });
      return;
    }

    if (m.type === 'member-settings') {
      const t = state.threads.find((x) => x.id === m.threadId);
      const g = m.groupId ? state.groups.find((x) => x.id === m.groupId) : null;
      const member = g?.members?.find((x) => x.threadId === m.threadId) || null;
      const backend = member?.backend || t?.backend || m.data?.backend || 'codex';
      const info = agentInfo(backend);
      const canChooseDriver = backend === 'codex' || backend === 'claude'
        || (backend === 'antigravity' && Boolean(state.backends.find((b) => b.id === 'antigravity')?.supportsBackground));
      const nativeSettings = isMobileWorkbench() && typeof root.KhAndroid?.openSettings === 'function';
      const roles = (state.rolePresets.length ? state.rolePresets.map((r) => r.label) : ['架构师', '实现工程师', '审稿人', '测试员', '调研员', '协调员']);
      rootEl.innerHTML =
        `<div class="wb-modal-backdrop" data-action="close-modal-backdrop">` +
          `<form class="wb-modal" id="wb-form-member-settings">` +
            `<div class="wb-modal-head"><h3><span class="wb-agent-tag ${info.cls}">${esc(info.short)}</span> ${esc(member ? `${memberLabel(member)} · ` : '')}${esc(t?.title || '会话')}</h3><button type="button" class="wb-icon-btn" data-action="close-modal">×</button></div>` +
            (nativeSettings
              ? `<button type="button" class="wb-native-member-settings" data-action="native-member-settings" data-thread-id="${esc(m.threadId)}">模型、思考强度与权限 ${icon('chevronRight')}</button>`
              : settingsFieldsHtml('wb-ms', { modelOnly: backend === 'hermes' })) +
            (member
              ? `<div class="wb-settings-grid two">` +
                  `<div class="wb-field"><label for="wb-ms-name">成员名称</label><input id="wb-ms-name" required maxlength="24" value="${esc(memberLabel(member))}"></div>` +
                  `<div class="wb-field"><label>角色</label><input id="wb-ms-role" type="text" list="wb-ms-roles" value="${esc(member.role || '')}" maxlength="24"><datalist id="wb-ms-roles">${roles.map((r) => `<option value="${esc(r)}"></option>`).join('')}</datalist></div>` +
                  `<div class="wb-field"><label>驱动方式</label><select id="wb-ms-driver" ${canChooseDriver ? '' : 'disabled'}>` +
                    `<option value="auto" ${member.driverMode === 'auto' || !member.driverMode ? 'selected' : ''}>跟随${backend === 'codex' ? '会话' : '全局'}（${effectiveDriver(backend, member.threadId) === 'background' ? '后台' : '前台'}）</option>` +
                    (canChooseDriver ? `<option value="background" ${member.driverMode === 'background' ? 'selected' : ''}>后台直驱</option><option value="foreground" ${member.driverMode === 'foreground' ? 'selected' : ''}>前台窗口</option>` : '') +
                  `</select></div>` +
                `</div>` +
                `<div class="wb-field"><label>职责说明</label><input id="wb-ms-note" type="text" maxlength="160" value="${esc(member.roleNote || '')}" placeholder="例如：只做代码审查，不直接改文件"></div>` +
                `<div class="wb-field"><label>负责范围（并行协作）</label><input id="wb-ms-scope" type="text" maxlength="300" value="${esc(member.scope || '')}" placeholder="目录或文件，用逗号分隔，例如 src/store.js, src/db/"></div>`
              : '') +
            `<div class="wb-modal-foot">` +
              `<button type="button" class="secondary" data-action="close-modal">取消</button>` +
              `<button type="submit" class="primary">保存</button>` +
            `</div>` +
          `</form>` +
        `</div>`;
      if (nativeSettings) return;
      if (m.data) applyPickerOptions('wb-ms', m.data, m.data.current || {});
      else {
        const qs = backend === 'antigravity' && ['foreground', 'background'].includes(member?.driverMode)
          ? `?driverMode=${encodeURIComponent(member.driverMode)}` : '';
        wbApi('GET', `/workbench/threads/${encodeURIComponent(m.threadId)}/settings${qs}`).then((res) => {
          if (state.modal !== m) return;
          m.data = res;
          applyPickerOptions('wb-ms', res, res.current || {});
        }).catch((err) => applyPickerOptions('wb-ms', { models: [], error: String(err) }));
      }
      return;
    }

    if (m.type === 'new-member') {
      const g = state.groups.find(x => x.id === m.groupId);
      const firstCwd = (state.groupData?.members || []).find(x => x.cwd)?.cwd || '';
      const workdirs = [...new Set([firstCwd, state.workspace, ...state.recentWorkdirs].filter(Boolean))];
      const list = state.backends.length ? state.backends : Object.keys(AGENTS).map(id => ({id, name: agentInfo(id).name}));
      const roles = state.rolePresets.length ? state.rolePresets.map(r => r.label) : ['实现工程师', '审稿人', '测试员', '架构师', '协调员'];
      m.source = 'existing';
      m.resultLimit = groupPageSize;
      rootEl.innerHTML = `<div class="wb-modal-backdrop wb-nm-backdrop" data-action="close-modal-backdrop">` +
        `<form class="wb-modal" id="wb-form-new-member" aria-labelledby="wb-nm-heading">` +
          `<div class="wb-modal-head"><div><h3 id="wb-nm-heading" tabindex="-1">添加成员</h3><small>${esc(g?.name || '')}</small></div><button type="button" class="wb-icon-btn" data-action="close-modal" aria-label="关闭">×</button></div>` +
          `<div class="wb-nm-switch" role="group" aria-label="成员来源">` +
            `<button type="button" data-action="new-member-source" data-source="existing">已有对话</button><button type="button" data-action="new-member-source" data-source="create">新开对话</button></div>` +
          `<div class="wb-nm-body">` +
            `<section class="wb-nm-existing"><div class="wb-nm-searching"><div class="wb-ge-searchbox">${icon('search')}<input id="wb-nm-search" type="search" autocomplete="off" aria-label="搜索对话标题" placeholder="搜索各个 Agent 的对话标题" aria-controls="wb-nm-results"></div>` +
              `<div class="wb-nm-count" role="status"></div><div id="wb-nm-results" class="wb-pick-list"></div></div><div class="wb-nm-selection" hidden></div></section>` +
            `<div class="wb-field wb-nm-create" hidden><label for="wb-nm-backend">智能体</label><select id="wb-nm-backend" data-action="picker-backend" data-prefix="wb-nm">${list.map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')}</select></div>` +
            `<div class="wb-nm-identity"><div class="wb-field"><label for="wb-nm-name">成员名称</label><input type="text" id="wb-nm-name" required maxlength="24"></div>` +
              `<div class="wb-field"><label for="wb-nm-role">角色</label><input id="wb-nm-role" type="text" list="wb-nm-roles" value="协作成员" maxlength="24"><datalist id="wb-nm-roles">${roles.map(r => `<option value="${esc(r)}"></option>`).join('')}</datalist></div></div>` +
            `<details class="wb-nm-details"><summary>职责与分工 ${icon('chevronDown')}</summary>` +
              `<div class="wb-field"><label for="wb-nm-note">职责说明</label><input id="wb-nm-note" type="text" maxlength="160" placeholder="例如，审查其他成员的代码"></div>` +
              `<div class="wb-field"><label for="wb-nm-scope">负责范围</label><input id="wb-nm-scope" type="text" maxlength="300" placeholder="目录或文件，用逗号分隔"></div></details>` +
            `<details class="wb-nm-details wb-nm-create" hidden><summary>模型与会话设置 ${icon('chevronDown')}</summary>` + settingsFieldsHtml('wb-nm') +
              `<div class="wb-nm-grid"><div class="wb-field"><label for="wb-nm-driver">驱动方式</label><select id="wb-nm-driver"><option value="auto">跟随全局</option><option value="background">后台直驱</option><option value="foreground">前台窗口</option></select></div>` +
              `<div class="wb-field"><label for="wb-nm-cwd">项目目录</label><input id="wb-nm-cwd" type="text" list="wb-nm-cwds" value="${esc(workdirs[0] || '')}"><datalist id="wb-nm-cwds">${workdirs.map(w => `<option value="${esc(w)}"></option>`).join('')}</datalist></div></div>` +
              `<div class="wb-field"><label for="wb-nm-text">开场指令</label><textarea id="wb-nm-text" rows="2" placeholder="留空使用群目标和简报"></textarea></div></details>` +
          `</div><div class="wb-modal-foot"><button type="button" class="secondary" data-action="close-modal">取消</button><button type="submit" class="primary" disabled>加入群组</button></div>` +
        `</form></div>`;
      m.backdrop = rootEl.firstElementChild;
      m.form = m.backdrop.querySelector('form');
      updateNewMember(m);
      m.form.querySelector(isMobileWorkbench() ? '#wb-nm-heading' : '#wb-nm-search').focus({preventScroll:true});
      return;
    }

    if (m.type === 'fork') {
      const src = state.threads.find((t) => t.id === m.threadId);
      const defaultTarget = src?.backend === 'codex' ? 'claude' : 'codex';
      const bOpts = Object.entries(AGENTS).map(([id, info]) =>
        `<option value="${id}" ${id === defaultTarget ? 'selected' : ''}>${esc(info.name)}（默认${effectiveDriver(id) === 'background' ? '后台' : '前台'}）</option>`
      ).join('');
      rootEl.innerHTML =
        `<div class="wb-modal-backdrop" data-action="close-modal-backdrop">` +
          `<form class="wb-modal" id="wb-form-fork">` +
            `<div class="wb-modal-head"><h3>换一家接着聊（跨 Agent 上下文接力）</h3><button type="button" class="wb-icon-btn" data-action="close-modal">×</button></div>` +
            `<div class="subtle">从「${esc(src?.title || '')}」（${esc(agentInfo(src?.backend).name)}）提取最近对话要点，直接交给另一位智能体无缝接着干（适合额度快用完或想换视角审查）。</div>` +
            `<div style="display:grid;grid-template-columns:1.4fr 1fr;gap:10px;">` +
              `<div class="wb-field"><label>接手智能体</label><select id="wb-fk-backend" data-action="picker-backend" data-prefix="wb-fk">${bOpts}</select></div>` +
              `<div class="wb-field"><label>携带的最近消息</label><select id="wb-fk-turns"><option value="4">最近 4 条</option><option value="6" selected>最近 6 条</option><option value="10">最近 10 条</option></select></div>` +
            `</div>` +
            settingsFieldsHtml('wb-fk') +
            `<div class="wb-field"><label>补充给新智能体的指令</label><textarea id="wb-fk-inst" placeholder="例如：请基于以上进度继续排查报错，并给出修复方案"></textarea></div>` +
            `<div class="wb-modal-foot">` +
              `<button type="button" class="secondary" data-action="close-modal">取消</button>` +
              `<button type="submit" class="primary">提取上下文并启动</button>` +
            `</div>` +
          `</form>` +
        `</div>`;
      m.backdrop = rootEl.firstElementChild;
      document.getElementById('wb-fk-inst')?.focus();
      fillPicker('wb-fk', defaultTarget);
      return;
    }

    if (m.type === 'handoff') {
      // Inside a group the handoff goes through the group: it then carries the
      // source's earlier turns and its record of commands and changed files,
      // and can first ask the source for a short handoff summary.
      const g = m.groupId ? state.groups.find((x) => x.id === m.groupId) : null;
      const targets = g
        ? g.members.filter((x) => x.threadId !== m.sourceThreadId).map((x) => ({ id: x.threadId, label: `${memberLabel(x)}（${agentInfo(x.backend).short}）` }))
        : state.threads.filter((t) => t.id !== m.sourceThreadId).slice(0, 35).map((t) => ({ id: t.id, label: `[${agentInfo(t.backend).short}] ${t.title}` }));
      rootEl.innerHTML =
        `<div class="wb-modal-backdrop" data-action="close-modal-backdrop">` +
          `<form class="wb-modal" id="wb-form-handoff">` +
            `<div class="wb-modal-head"><h3>转交给其他成员</h3><button type="button" class="wb-icon-btn" data-action="close-modal">×</button></div>` +
            `<div class="wb-card-preview">${esc((m.text || '').slice(0, 420))}</div>` +
            `<div class="wb-field"><label>接收方</label><select id="wb-ho-target">${targets.map((x) => `<option value="${esc(x.id)}">${esc(x.label)}</option>`).join('')}</select></div>` +
            `<div class="wb-field"><label>给接收方的指令</label><textarea id="wb-ho-inst" placeholder="例如：请审查这些改动的边界情况，或者在此基础上继续实现"></textarea></div>` +
            (g
              ? `<label class="wb-check"><input type="checkbox" id="wb-ho-summary"> 先让 ${esc(m.fromRole || '对方')} 写一段交接摘要（结论、关键决定和理由、否掉的方案、改动和验证、遗留问题），写好后再确认交接</label>` +
                `<div class="subtle">交接会自动带上对方最近几轮要点、这一轮跑过的命令和结果、改过的文件，不带原始思考过程。</div>`
              : '') +
            `<div class="wb-modal-foot">` +
              `<button type="button" class="secondary" data-action="close-modal">取消</button>` +
              `<button type="submit" class="primary">转交</button>` +
            `</div>` +
          `</form>` +
        `</div>`;
      document.getElementById('wb-ho-inst')?.focus();
    }
  }

  function getPaletteItems(query) {
    const q = String(query || '').trim().toLowerCase();
    const actions = [
      { kind: 'action', id: 'new-task', label: '＋ 发起新任务', hint: '新建跨 Agent 会话' },
      { kind: 'action', id: 'group-plan', label: 'AI 建群', hint: '按需求生成分工和项目文件' },
      { kind: 'action', id: 'new-group', label: '＋ 创建跨 Agent 协作群组', hint: '拉多智能体协同' },

      { kind: 'action', id: 'driver-settings', label: '应用运行方式', hint: '设置' },
      { kind: 'action', id: 'nav-usage', label: '打开 Token 用量统计', hint: '页面跳转' },
      { kind: 'action', id: 'nav-remote', label: '打开手机远程控制', hint: '页面跳转' },
    ];
    const groups = state.groups.map((g) => ({
      kind: 'group', id: g.id, label: `[群组] ${g.name}`, hint: `${g.members?.length || 0} 成员`,
    }));
    const threads = (q ? state.threads.filter(t => threadMatches(t, q)).slice(0, 20) : state.threads.slice(0, 20)).map((t) => ({
      kind: 'thread', id: t.id, label: `[${agentInfo(t.backend).short}] ${t.title}`, hint: Md.projectLabel(t.cwd),
    }));
    const all = [...actions, ...groups, ...threads];
    if (!q) return all.slice(0, 20);
    return all.filter((x) => x.kind === 'thread' || x.label.toLowerCase().includes(q) || (x.hint || '').toLowerCase().includes(q)).slice(0, 20);
  }

  async function executePaletteItem(item) {
    if (!item) return;
    state.modal = null;
    renderModal();
    if (item.kind === 'thread') return selectThread(item.id);
    if (item.kind === 'group') return selectGroup(item.id);
    if (item.id === 'new-task') { state.modal = pendingNewTask || { type: 'new-task' }; renderModal(); }
    else if (item.id === 'group-plan') openCreation('open-group-plan');
    else if (item.id === 'new-group') { state.modal = { type: 'group-editor' }; renderModal(); }
    else if (item.id === 'compare') { openRoutingDialog('compare'); }
    else if (item.id === 'driver-settings') document.getElementById('sheet-driver-settings')?.click();
    else if (item.id === 'nav-usage') root.KhProfiles?.navigate('usage');
    else if (item.id === 'nav-remote') root.KhProfiles?.navigate('remote');
  }

  // ---- Actions ----


  function beginSend(key, input, items, context = {}) {
    const text = input?.value.trim() || '';
    const files = currentAttachments(key);
    if ((!text && !files.length) || sendBusy(key)) return null;
    const m = { id: crypto.randomUUID(), text, files, createdAt: Date.now(), status: '正在发送', ...context,
      existing: new Set(items.filter(i => i.type === 'userMessage').map(i => i.id)) };
    state.outbox.set(key, [...(state.outbox.get(key) || []), m]);
    state.sending.add(key);
    state.attachments.delete(key);
    writeDraft(key, '');
    if (input) { input.value = ''; resizeComposerInput(input); }
    if (!m.queueOnly) state.streamStickBottom = true;
    rerenderAttachChips(null, key);
    const stream = document.getElementById('wb-stream');
    if (stream && !m.queueOnly) {
      stream.querySelector('.wb-empty-history')?.remove();
      const html = outgoingMessageHtml(key, m);
      stream.insertAdjacentHTML('beforeend', html);
      if (state.selectedKind === 'thread') {
        stream.lastElementChild.dataset.historyKey = 'pending:' + m.id;
        stream.lastElementChild.historyMarkup = html;
      } else {
        delete stream.parentElement.groupBodyMarkup;
      }
      stream.scrollTop = stream.scrollHeight;
      renderComposerControls();
    } else renderStageBody();
    renderRail();
    pinStreamIfStuck();
    return m;
  }

  function outboxHtml(key) {
    return (state.outbox.get(key) || []).map(m => outgoingMessageHtml(key, m)).join('');
  }

  function groupOutboxHtml(groupId) {
    const rows = [];
    for (const [key, messages] of state.outbox) {
      for (const message of messages) if (message.groupId === groupId) rows.push({key, message});
    }
    rows.sort((a,b) => a.message.createdAt - b.message.createdAt);
    return rows.map(({key, message}) => outgoingMessageHtml(key, message)).join('');
  }

  function outgoingMessageHtml(key, m) {
    const images = m.files.filter(f => f.previewUrl).map(f => f.previewUrl);
    const wx = isWechat();
    const bubble = m.text ? `<div class="wb-msg-bubble${wx ? ' wx-bubble' : ''}">${esc(m.text)}</div>` : '';
    const content = bubble + renderImageGallery({id: m.id, images}, key, 'is-user-imgs') +
      m.files.filter(f => !f.previewUrl).map(f => `<small>${esc(f.name)}</small>`).join('');
    const status = `<div class="wb-outgoing-status" role="status">${m.recipient ? esc(m.recipient) + ' · ' : ''}${esc(m.status)}</div>` +
      (m.error ? `<div role="alert">${esc(m.error)} ${needsAntigravitySetup(m.errorCode) ? '<button type="button" class="wb-btn-mini" data-action="antigravity-sign-in-settings">打开反重力设置</button>' : ''} <button type="button" class="wb-btn-mini" data-action="restore-outgoing" data-key="${esc(key)}" data-id="${esc(m.id)}">${m.retryTargets ? '恢复到对应成员草稿' : '放回输入框'}</button></div>` : '') +
      (m.groupAccepted && !m.error ? `<button type="button" class="wb-btn-mini" data-action="dismiss-receipt" data-key="${esc(key)}" data-id="${esc(m.id)}">收起回执</button>` : '');
    return wx ? `<article class="wb-msg is-user wb-outgoing wx-msg" ${wxCopyAttrs(m.text)}><div class="wx-col">${content}${status}</div>${selfAvatar()}</article>`
      : `<article class="wb-msg is-user wb-outgoing">${content}${status}</article>`;
  }

  function reconcileOutbox(id, items) {
    const key = 'thread:' + id;
    const entries = state.outbox.get(key);
    if (!entries?.length) return;
    const consumed = new Set();
    const users = items.filter(it => it.type === 'userMessage');
    const requestId = it => it.raw?.requestId || it.requestId;
    const keep = entries.filter(m => {
      // Prefer a real receipt even if a legacy echo with the same text arrived
      // first. An explicit different ID belongs to another send, even on retry.
      const available = it => !m.existing.has(it.id) && !consumed.has(it.id);
      const confirmed = users.find(it => available(it) && requestId(it) &&
        (requestId(it) === m.id || requestId(it) === m.queueReceipt?.requestId));
      if (!confirmed && m.queueOnly && (m.queueSeen || m.status === '正在发送')) return true;
      const match = confirmed || users.find(it => {
        if (requestId(it) || !available(it)) return false;
        const hasPictures = m.files.some(f => f.previewUrl);
        if (hasPictures && !(it.images?.length || it.imageRefs?.length)) return false;
        if (m.firstTurn && !m.text && hasPictures && it === users[0]) return true;
        const value = String(it.text || '').trim();
        return m.text ? value === m.text : hasPictures && (!value || value === '图片附件');
      });
      if (!match) return true;
      consumed.add(match.id);
      return false;
    });
    for (const m of keep) for (const id of consumed) m.existing.add(id);
    if (keep.length) state.outbox.set(key, keep);
    else state.outbox.delete(key);
  }

  function reconcileGroupOutbox(groupId, history, members = []) {
    const pending = [];
    for (const [key, messages] of state.outbox) {
      for (const message of messages) if (message.groupId === groupId) pending.push({key, message});
    }
    if (!pending.length) return;
    const users = history.filter(entry => entry.kind === 'user');
    const consumed = new Set();
    for (const {key, message} of pending) {
      if (!message.receipts?.length) continue;
      message.receipts = message.receipts.filter(receipt => {
        const queued = receipt.requestId && members.find(member => member.threadId === receipt.threadId)?.followups?.find(item =>
          desktopQueueOwnsMessage(item, { id: receipt.requestId }));
        if (queued) {
          const target = 'thread:' + receipt.threadId;
          const local = state.outbox.get(target) || [];
          if (!local.some(item => item.id === receipt.requestId)) {
            state.outbox.set(target, [...local, { id: receipt.requestId, text: message.text, files: message.files,
              createdAt: message.createdAt, status: '已排队', queueOnly: true, queueSeen: true,
              queueReceipt: queued, existing: new Set() }]);
          }
          return false;
        }
        const available = entry => entry.threadId === receipt.threadId && !consumed.has(entry.id) && !message.existing.has(entry.id);
        const confirmed = receipt.requestId && users.find(entry => available(entry) && receipt.requestId === entry.requestId);
        const echo = confirmed || users.find(entry => {
          if (!available(entry) || entry.requestId || !message.hasBaseline) return false;
          if (message.files.some(file => file.previewUrl || file.mimeType?.startsWith('image/')) && !(entry.images?.length || entry.imageRefs?.length)) return false;
          if (receipt.textHash && entry.textHash) return receipt.textHash === entry.textHash;
          return message.text && entry.text?.trim() === message.text;
        });
        if (echo) consumed.add(echo.id);
        return !echo;
      });
      if (!message.receipts.length && !message.error) {
        const rest = (state.outbox.get(key) || []).filter(item => item !== message);
        if (rest.length) state.outbox.set(key, rest); else state.outbox.delete(key);
      }
    }
    for (const {message} of pending) for (const id of consumed) message.existing.add(id);
  }

  function restoreOutgoing(id, key) {
    const entries = state.outbox.get(key) || [];
    const msg = entries.find(m => m.id === id && m.error);
    if (!msg) return;
    let targetKey;
    if (msg.groupId) {
      const group = currentGroup();
      if (group?.id !== msg.groupId) return;
      const intended = msg.retryTargets || msg.targets;
      const remaining = intended.filter(id => group.members.some(m => m.threadId === id));
      if (intended.length && !remaining.length) { toast('需要核对的成员已离开这个群'); return; }
      saveCurrentDraft();
      if (desktopPaneView()) {
        if (remaining.length === 1) targetKey = memberDraftKey(group.id, remaining[0]);
        else state.groupViewMode = 'timeline';
      }
      if (pageMember() && remaining.length === 1) {
        if (desktopTabView()) selectDesktopGroupTab(remaining[0], { focusComposer: true });
        else root.KhMobileWorkbench?.goToMember?.(remaining[0]);
      }
      state.groupTargets = new Set(remaining);
      saveGroupView(group);
      renderStage();
    }
    if (!msg.groupId && desktopPaneView() && key.startsWith('thread:')) targetKey = memberDraftKey(state.selectedId, key.slice(7));
    const pane = paneComposer(targetKey);
    targetKey ||= draftKey();
    const input = pane?.querySelector('.wb-pane-input') || document.getElementById('wb-composer-input');
    if (!input || input.dataset.draftKey !== targetKey) return;
    input.value = [input.value, msg.text].filter(Boolean).join('\n');
    writeDraft(targetKey, input.value);
    state.attachments.set(targetKey, [...currentAttachments(targetKey), ...msg.files]);
    state.outbox.set(key, entries.filter(m => m !== msg));
    rerenderAttachChips(null, targetKey);
    renderStageBody();
    resizeComposerInput(input);
    input.focus();
  }

  async function sendNextStep(button) {
    const current = ownerGuard();
    if (!current()) return;
    const threadId = button.dataset.threadId, itemId = button.dataset.itemId;
    const group = currentGroup();
    const member = group && state.groupData?.members?.find(m => m.threadId === threadId);
    const thread = currentThread()?.id === threadId ? currentThread() : member ? { ...member, id: threadId } : null;
    const card = activeNextSteps(threadId).find(item => item.id === itemId);
    const index = Number(button.dataset.index);
    const choice = nextStepData(card)?.actions[index];
    const replyKey = nextStepKey(threadId, itemId);
    if (!thread || thread.backend !== 'claude' || !card || !choice || !Number.isInteger(index) ||
        isBusyStatus(thread.status) || isWaitingStatus(thread.status) || state.nextStepReplies.has(replyKey)) {
      toast('提问已变化，请刷新后重新选择'); return;
    }
    if (hasComposerDraft(threadId)) { toast('请先处理下方未发送的草稿'); return; }
    const key = group ? memberDraftKey(group.id, threadId) : 'thread:' + threadId;
    if (sendBusy(key)) return;
    const msg = { id: crypto.randomUUID(), text: choice.message.trim(), files: [], createdAt: Date.now(), status: '正在发送',
      existing: new Set(group ? (state.groupData?.entries || []).filter(e => e.kind === 'user').map(e => e.id) :
        (state.threadData.items || []).filter(e => e.type === 'userMessage').map(e => e.id)),
      ...(group ? { groupId: group.id, targets: [threadId], recipient: memberLabel(member), hasBaseline: true } : {}) };
    state.outbox.set(key, [...(state.outbox.get(key) || []), msg]);
    state.sending.add(key);
    state.nextStepReplies.set(replyKey, { sending: true });
    state.streamStickBottom = true;
    renderStageBody(); renderRail(); pinStreamIfStuck();
    try {
      const response = await wbApi('POST', '/workbench/command', { action: 'workbench.claude.nextStep', threadId,
        args: { backend: 'claude', threadId, itemId, actionIndex: index, choice: choice.label,
          feedback: choice.message, requestId: msg.id, title: thread.title || '' } });
      if (!current()) return;
      const result = response?.result;
      if (result === false || result?.uncertain || result?.accepted === false && !result?.queued) {
        throw new Error(result?.reason || '回答尚未确认，请先核对对话');
      }
      state.nextStepReplies.set(replyKey, { submitted: true });
      if (group && result?.queued) {
        const target = 'thread:' + threadId;
        const receipt = result.item || { id: msg.id, state: 'pending', text: msg.text };
        state.outbox.set(target, [...(state.outbox.get(target) || []), { ...msg, groupId: undefined,
          queueOnly: true, queueReceipt: receipt, status: '已排队' }]);
        state.outbox.set(key, (state.outbox.get(key) || []).filter(item => item !== msg));
      } else if (group) {
        msg.groupAccepted = true;
        msg.status = '已提交，等待历史同步';
        msg.receipts = [{ threadId, requestId: msg.id }];
      } else {
        msg.status = result?.queued ? '已排队' : '已提交';
        msg.queueOnly = Boolean(result?.queued);
        if (result?.queued && result.item) msg.queueReceipt = result.item;
      }
      if (response?.minimizedForeground && draftKey() === key) focusSelfSoon();
    } catch (error) {
      if (!current()) return;
      const safe = error?.delivery === 'not_sent';
      if (safe) state.nextStepReplies.delete(replyKey);
      else state.nextStepReplies.set(replyKey, { uncertain: true, message: '送达尚未确认，请先核对原对话。' });
      msg.status = safe ? '未发送' : '发送未确认';
      msg.error = String(error?.message || error);
    } finally {
      if (current()) finishSend(key);
    }
    if (!current()) return;
    if (group && currentGroup()?.id === group.id) await loadGroupTimeline(group.id, { keepScroll: true });
    else if (currentThread()?.id === threadId) await loadThreadItems(threadId, { keepScroll: true });
    if (current()) renderStageBody();
  }

  async function sendSingleMessage(action = 'turn.start') {
    const current = ownerGuard();
    if (!current()) return;
    const t = currentThread();
    if (!t) return;
    const key = draftKey();
    const msg = beginSend(key, document.getElementById('wb-composer-input'), state.threadData.items, { queueOnly: action === 'followup.enqueue' });
    if (!msg) return;
    try {
      const attachments = await attachmentsForSend(msg.files);
      if (!current()) return;
      const res = await wbApi('POST', '/workbench/command', {
        action, threadId: t.id,
        args: { threadId: t.id, text: msg.text, requestId: msg.id, attachments, backend: t.backend, title: t.title },
      });
      if (!current()) return;
      const result = res?.result;
      if (result === false || result?.uncertain || result?.accepted === false && !result?.queued) throw new Error(result?.reason || result?.item?.reason || '送达尚未确认，请先核对对话');
      if (msg.status === '正在发送') {
        msg.status = result?.queued ? '已排队' : '已提交';
        msg.queueOnly = Boolean(result?.queued);
        if (result?.queued && result.item) msg.queueReceipt = result.item;
      }
      if (currentThread()?.id === t.id) renderStageBody();
      if (res?.minimizedForeground && draftKey() === key) focusSelfSoon();
      await loadThreadItems(t.id, { keepScroll: true });
    } catch (err) {
      if (msg.status === '正在发送') {
        msg.status = err?.delivery === 'not_sent' ? '未发送' : '发送未确认';
        msg.error = String(err?.message || err);
        msg.errorCode = err?.code;
      }
    } finally {
      if (current()) finishSend(key);
    }
  }

  async function sendGroupMessage(pane = null) {
    const current = ownerGuard();
    if (!current()) return;
    const g = currentGroup();
    if (!g) return;
    const member = pane ? (state.groupData?.members || g.members || []).find(m => m.threadId === pane.dataset.threadId) : pageMember(g);
    if (pane && (!desktopPaneView() || !member || !pane.isConnected)) return;
    const targets = member ? [member.threadId] : [...state.groupTargets];
    if (groupMode(g) === 'teamwork' && !targets.length) {
      toast('并行协作是分头布置：先选择发给哪位成员');
      if (isMobileWorkbench()) {
        if (document.activeElement?.id === 'wb-composer-input') document.documentElement.style.setProperty('--m-picker-open-height', root.innerHeight + 'px');
        state.composerPopover = 'targets';
        renderComposerInlineBar();
      }
      return;
    }
    const key = pane ? memberDraftKey(g.id, member.threadId) : draftKey();
    const input = pane ? pane.querySelector('.wb-pane-input') : document.getElementById('wb-composer-input');
    if (!input || input.dataset.draftKey !== key) { renderStage(); return; }
    const includeBrief = state.groupIncludeBrief;
    const includeContext = groupMode(g) === 'free' && state.groupIncludeContext;
    const recipient = targets.length ? targets.map(id => memberLabel(g.members.find(m => m.threadId === id))).join('、') : defaultTargetLabel(g, g.members);
    const msg = beginSend(key, input, [], { groupId: g.id, targets, recipient });
    if (!msg) return;
    const orbOriginEl = pane
      ? (pane.querySelector('[data-action="send-pane"]') || pane.querySelector('.wb-pane-input') || pane)
      : (document.querySelector('#wb-g-composer [data-action="send-group"]') || input);
    const launchedTargets = new Set(resolveGroupDeployTargets(g, targets));
    if (launchedTargets.size) launchTaskDeployOrbs(g, [...launchedTargets], orbOriginEl);
    msg.hasBaseline = state.groupData?.group?.id === g.id;
    msg.existing = new Set((state.groupData?.entries || []).filter(e => e.kind === 'user').map(e => e.id));
    try {
      const attachments = await attachmentsForSend(msg.files);
      if (!current()) return;
      const res = await wbApi('POST', `/workbench/groups/${encodeURIComponent(g.id)}/send`, {
        targetThreadIds: targets, text: msg.text, attachments,
        includeBrief, includeContext,
      });
      if (!current()) return;
      if (res?.results?.length) {
        const extraTargets = res.results.filter(r => r.ok && r.threadId && !launchedTargets.has(r.threadId)).map(r => r.threadId);
        if (extraTargets.length) launchTaskDeployOrbs(g, extraTargets, orbOriginEl);
      }
      if (res?.communicationLogSaved === false) toast('通信正文未能保存到协作记录，请核对派发结果');
      if (!state.outbox.get(key)?.includes(msg)) return;
      if (!res?.results?.length) throw new Error('电脑未返回成员派发回执');
      const failed = res.results.filter(r => !r.ok);
      const accepted = res.results.filter(r => r.ok);
      const queued = accepted.filter(r => r.result?.queued && (r.requestId || r.result.item?.id));
      for (const receipt of queued) {
        const target = 'thread:' + receipt.threadId;
        const id = receipt.requestId || receipt.result.item.id;
        const local = state.outbox.get(target) || [];
        if (!local.some(m => m.id === id)) state.outbox.set(target, [...local, {
          id, text: msg.text, files: msg.files, createdAt: msg.createdAt, status: '已排队',
          queueOnly: true, queueReceipt: receipt.result.item, existing: new Set(),
        }]);
      }
      if (failed.length) {
        msg.status = accepted.length ? `已派发 ${accepted.length} 位，另有 ${failed.length} 位需核对` : '派发未成功确认';
        msg.error = failed.map(f => `${f.name || f.role || '成员'}：${f.error || '未确认送达'}${f.delivery === 'uncertain' ? '（重发前请核对会话）' : ''}`).join('；');
        if (failed.every(r => r.threadId)) msg.retryTargets = failed.map(r => r.threadId);
      } else if (queued.length === accepted.length) {
        state.outbox.set(key, (state.outbox.get(key) || []).filter(item => item !== msg));
      } else {
        msg.groupAccepted = true;
        msg.status = '已派发，等待历史同步';
        msg.receipts = accepted.filter(r => !queued.includes(r));
      }
    } catch (err) {
      msg.status = '派发未确认';
      msg.error = String(err?.message || err);
    } finally {
      if (current()) finishSend(key);
      if (current() && currentGroup()?.id === g.id && draftKey() !== key) renderStageBody();
    }
    if (current() && currentGroup()?.id === g.id) {
      await loadGroupTimeline(g.id, { keepScroll: true });
      if (current() && currentGroup()?.id === g.id) renderStageBody();
    }
  }

  function finishSend(key) {
    state.sending.delete(key);
    if (draftKey() === key) renderStageBody();
    renderRail();
  }

  async function attachmentsForSend(files) {
    await Promise.all(files.map(f => f.ready));
    const failed = files.find(f => f.error);
    if (failed) throw new Error(failed.error);
    return files.map(({ path, name, size, mimeType }) => ({ path, name, size, mimeType }));
  }

  function deliveryNotice(response, success) {
    const results = response?.results;
    if (!results?.length) return '未收到派发回执，请核对目标会话';
    const failed = results.filter(result => !result.ok);
    const delivered = results.length - failed.length;
    const notice = failed.length ? (delivered ? `已派发 ${delivered} 位 · ` : '') + failed.map(result =>
      `${result.name || result.role || '目标成员'}：${result.error || '送达未确认'}`).join('；') : success;
    return response?.communicationLogSaved === false ? `${notice}，通信正文未能保存到协作记录` : notice;
  }

  async function handleFormSubmit(form) {
    if (form.id === 'wb-rail-rename') {
      const m = state.modal;
      if (m?.type !== 'rename-row' || m.busy) return;
      const name = form.querySelector('input').value.trim();
      if (!name) { form.querySelector('input').focus(); return; }
      if (m.owner !== railOwner()) { state.modal = null; renderModal(); return; }
      m.busy = true;
      const submit = form.querySelector('[type=submit]');
      submit.disabled = true;
      const ok = name === m.title || await writeRailAction(m.key, 'rename', name);
      m.busy = false;
      if (state.modal === m && ok) { state.modal = null; renderModal(); }
      else submit.disabled = false;
      return;
    }
    if (form.id === 'wb-form-rename-member') {
      const m = state.modal;
      if (m?.type !== 'rename-member' || m.busy) return;
      const input = form.querySelector('#wb-rm-name');
      const otherNames = (state.groups.find((g) => g.id === m.groupId)?.members || [])
        .filter((x) => x.threadId !== m.threadId)
        .map((x) => groupTitleKey(memberLabel(x)));
      if (!checkMemberName(input, new Set(otherNames))) return;
      const name = input.value.trim();
      if (m.owner !== railOwner()) { state.modal = null; renderModal(); return; }
      if (name === m.name && m.currentStoredName === name) {
        state.modal = null; renderModal(); return;
      }
      m.busy = true;
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true;
      try {
        const updated = await wbApi('PATCH', `/workbench/groups/${encodeURIComponent(m.groupId)}/members/${encodeURIComponent(m.threadId)}`, { name });
        if (m.owner !== railOwner()) { state.modal = null; renderModal(); return; }
        const idx = state.groups.findIndex((x) => x.id === updated.id);
        if (idx >= 0) state.groups[idx] = updated;
        if (state.groupData?.group?.id === updated.id) {
          state.groupData.group = updated;
          const updatedMap = new Map((updated.members || []).map((x) => [x.threadId, x]));
          if (Array.isArray(state.groupData.members)) {
            state.groupData.members = state.groupData.members.map((x) => {
              const fresh = updatedMap.get(x.threadId);
              return fresh ? { ...x, name: fresh.name, role: fresh.role } : x;
            });
          }
        }
        state.modal = null; renderModal();
        renderRail();
        renderStage();
        toast(`已重命名为「${name}」`);
        if (state.selectedKind === 'group' && state.selectedId === updated.id) {
          await loadGroupTimeline(updated.id, { keepScroll: true });
          renderRail();
          renderStage();
        }
      } catch (err) {
        toast(`重命名失败：${err?.message || err}`);
        m.busy = false;
        if (state.modal === m) submit.disabled = false;
      }
      return;
    }
    if (form.id === 'wb-form-new-task') {
      const current = ownerGuard();
      if (!current()) return;
      const backend = document.getElementById('wb-nt-backend').value;
      const driverMode = document.getElementById('wb-nt-mode').value || undefined;
      const cwd = document.getElementById('wb-nt-cwd').value.trim();
      const text = document.getElementById('wb-nt-prompt').value.trim();
      const settings = pickerArgs('wb-nt');
      const owner = state.modal;
      if (owner?.form !== form || owner.submitting) return;
      const files = owner.files || [];
      const errorLine = form.querySelector('.wb-nt-error');
      if (!text && !files.length) {
        errorLine.textContent = '请输入任务或添加附件。';
        errorLine.hidden = false;
        form.querySelector('textarea').focus();
        return;
      }
      errorLine.hidden = true;
      const foregroundRetry = form.querySelector('[data-action="nt-foreground-retry"]');
      foregroundRetry.hidden = true;
      const antigravitySettings = form.querySelector('[data-action="antigravity-sign-in-settings"]');
      antigravitySettings.hidden = true;
      pendingNewTask = owner;
      const requestId = crypto.randomUUID();
      const createdAt = Date.now();
      owner.submitting = true;
      const submit = form.querySelector('[type="submit"]');
      const submitLabel = submit.textContent;
      submit.disabled = true;
      submit.textContent = '正在创建…';
      const message = form.querySelector('.wb-nt-message');
      message.querySelector('p').textContent = text;
      message.hidden = false;
      form.setAttribute('aria-busy', 'true');
      try {
        const attachments = await attachmentsForSend(files);
        if (!current()) return;
        const res = await wbApi('POST', '/workbench/command', {
          action: 'thread.newWithTurn',
          args: { backend, cwd, text, requestId, driverMode, ...settings, attachments },
        });
        if (!current()) return;
        const newId = res?.result?.threadId || res?.result?.thread?.id || res?.result?.id;
        if (!newId) throw new Error('电脑没有返回新会话');
        if (res?.driverModeWarning) toast(res.driverModeWarning);
        else if (backend === 'codex' && driverMode && state.prefs.codexThreadModes) {
          state.prefs = { ...state.prefs, codexThreadModes: { ...state.prefs.codexThreadModes, [newId]: driverMode } };
        }
        pendingNewTask = null;
        if (!state.threads.some(t => t.id === newId)) {
          const thread = { id: newId, backend, cwd, title: text.slice(0, 60) || files[0]?.name || '新任务', updatedAt: createdAt };
          state.createdThreads.set(newId, thread);
          state.threads.unshift(thread);
        }
        const key = 'thread:' + newId;
        state.outbox.set(key, [...(state.outbox.get(key) || []), {
          id: requestId, text, files, createdAt, status: '已提交', firstTurn: true, existing: new Set(),
        }]);
        if (state.modal === owner) {
          state.modal = null; renderModal();
          if (res?.minimizedForeground) focusSelfSoon();
          await selectThread(newId);
        } else renderRail();
        scheduleRailRefresh();
      } catch (err) {
        if (!current()) return;
        errorLine.textContent = err?.delivery === 'not_sent' ? `未发送。${err.message}` : `发送未确认：${err?.message || err}`;
        errorLine.hidden = false;
        foregroundRetry.hidden = err?.code !== 'CLAUDE_CLI_SIGNED_OUT' || form.querySelector('#wb-nt-backend').value !== 'claude';
        antigravitySettings.hidden = !needsAntigravitySetup(err?.code);
        if (state.modal !== owner) toast('新任务的原稿已保留，可从“新任务”继续。');
      } finally {
        message.hidden = true;
        owner.submitting = false;
        form.removeAttribute('aria-busy');
        submit.disabled = false;
        submit.textContent = submitLabel;
      }
      return;
    }

    if (form.id === 'wb-form-group-plan') {
      const m = state.modal;
      if (m?.type !== 'group-plan' || m.busy) return;
      if (m.status === 'connecting') { await openGroupPlan(); return; }
      if (m.status === 'created') {
        const group = m.result.group;
        draftStorage(m.storageKey, '');
        state.modal = null; renderModal();
        const index = state.groups.findIndex(g => g.id === group.id);
        if (index < 0) state.groups.unshift(group);
        else state.groups[index] = group;
        await selectGroup(group.id);
      } else if (m.status === 'edit') {
        m.requirement = form.elements.requirement.value.trim();
        m.cwd = (form.elements.project.value || form.elements.directory.value).trim();
        if (!m.requirement || !m.cwd) {
          const input = !m.requirement ? form.elements.requirement : form.elements.directory;
          input.setCustomValidity(!m.requirement ? '请写下要完成的任务' : '请选择或输入项目目录');
          input.reportValidity();
          return;
        }
        m.requestId ||= root.crypto.randomUUID();
        await requestGroupPlan(m, 'generate');
      } else if (m.status === 'ready') {
        await requestGroupPlan(m, 'create');
      } else if (m.error) {
        await requestGroupPlan(m, m.id ? 'check' : 'generate');
      }
      return;
    }

    if (['wb-form-group','wb-form-new-member'].includes(form.id) && state.supportsMemberNames === false) {
      toast(`请将${engineLabel()}更新到 0.3.38 或更高版本，再保存成员名称`);
      return;
    }
    if (form.id === 'wb-form-group') {
      const name = document.getElementById('wb-ge-name').value.trim();
      const goal = document.getElementById('wb-ge-goal').value.trim();
      const pickedMode = document.getElementById('wb-ge-mode')?.value;
      const manager = form.querySelector('#wb-ge-supervisor');
      const selectedSup = !manager.parentElement.hidden && manager.value ? manager.value : '';
      const newRoles = Array.from(state.modal.newMembers?.values() || [], item => ({
        draftId: item.draftId,
        backend: item.backend || 'codex',
        name: item.name?.trim(),
        role: item.role?.trim() || '协作成员',
        roleNote: item.roleNote?.trim() || '',
        cwd: item.cwd?.trim() || '',
        driverMode: item.driverMode || 'auto',
        text: item.text?.trim() || '',
      }));
      const supIsNew = Boolean(selectedSup && newRoles.some(r => r.draftId === selectedSup));
      const supervisor = selectedSup && !supIsNew ? { supervisorId: selectedSup } : {};
      const brief = document.getElementById('wb-ge-brief').value.trim();
      const members = Array.from(state.modal.members.values(), member => ({
        threadId: member.threadId,
        backend: member.backend,
        name: member.name?.trim(),
        role: member.role?.trim() || '协作成员',
        roleNote: member.roleNote?.trim() || '',
      }));
      const used = new Set();
      for (const input of form.querySelectorAll('.wb-ge-member-name')) if (!checkMemberName(input, used)) return;
      const editing = state.modal?.group;
      const submitBtn = form.querySelector('.wb-modal-foot [type="submit"]');
      await submitWorkbenchForm(form, newRoles.length ? '正在创建群组与新角色…' : '正在保存…', async () => {
        let saved = editing
          ? await wbApi('PATCH', `/workbench/groups/${encodeURIComponent(editing.id)}`, { name, goal, brief, members, ...supervisor })
          : await wbApi('POST', '/workbench/groups', { name, goal, brief, members, mode: pickedMode || undefined, ...supervisor });
        const failedRoles = [];
        let createdRoles = 0;
        let resolvedSupId = '';
        for (let i = 0; i < newRoles.length; i += 1) {
          const item = newRoles[i];
          if (submitBtn) submitBtn.textContent = `正在新建角色 ${i + 1}/${newRoles.length}（${item.name || item.role}）…`;
          try {
            const res = await wbApi('POST', `/workbench/groups/${encodeURIComponent(saved.id)}/members/new`, {
              backend: item.backend,
              name: item.name,
              role: item.role,
              roleNote: item.roleNote,
              cwd: item.cwd,
              driverMode: item.driverMode,
              text: item.text,
            });
            if (res?.group?.id === saved.id) saved = res.group;
            if (res?.threadId) {
              createdRoles += 1;
              if (supIsNew && item.draftId === selectedSup) resolvedSupId = res.threadId;
            } else {
              failedRoles.push(`${item.name || item.role}（未返回新会话）`);
            }
          } catch (err) {
            failedRoles.push(`${item.name || item.role}（${err?.message || err}）`);
          }
        }
        if (resolvedSupId) {
          try {
            saved = await wbApi('PATCH', `/workbench/groups/${encodeURIComponent(saved.id)}`, { supervisorId: resolvedSupId });
          } catch {}
        }
        return { saved, createdRoles, failedRoles };
      }, async ({ saved, createdRoles, failedRoles }, navigate) => {
        const index = state.groups.findIndex(g => g.id === saved.id);
        if (index < 0) state.groups.unshift(saved);
        else state.groups[index] = saved;
        renderRail();
        if (navigate) await selectGroup(saved.id);
        if (failedRoles.length) {
          toast(`${editing ? '群组已更新' : '协作群组已创建'}${createdRoles ? `，已新建 ${createdRoles} 个角色` : ''}；另有 ${failedRoles.length} 个未建成：${failedRoles.join('；')}`);
        } else if (createdRoles) {
          toast(`${editing ? '群组已更新' : '协作群组已创建'}，已新建并拉入 ${createdRoles} 个角色`);
        } else {
          toast(editing ? '群组已更新' : '协作群组已创建');
        }
      });
      return;
    }

    if (form.id === 'wb-form-compare') {
      const cwd = document.getElementById('wb-cmp-cwd').value.trim();
      const prompt = document.getElementById('wb-cmp-prompt').value.trim();
      const targets = [0, 1, 2, 3].map((i) => {
        const backend = document.getElementById(`wb-cmp-b${i}`)?.value;
        if (!backend) return null;
        const p = readPicker(`wb-cmp${i}`);
        const modelLabel = p.model ? (pickerData.get(`wb-cmp${i}`)?.models || []).find((x) => x.id === p.model)?.label || p.model : '';
        return {
          backend,
          ...(p.model ? { model: p.model } : {}),
          ...(p.effort ? { effort: p.effort } : {}),
          role: `${agentInfo(backend).short}${modelLabel ? ` · ${modelLabel}` : ''}${p.effort ? ` · ${effortLabel(p.effort)}` : ''}`.slice(0, 24),
        };
      }).filter(Boolean);
      if (!prompt) return;
      if (targets.length < 2) { toast('至少选两家来对比'); return; }
      await submitWorkbenchForm(form, `正在派发给 ${targets.length} 家…`,
        async () => {
          const res = await wbApi('POST', '/workbench/broadcast-compare', { prompt, cwd, targets });
          if (!res?.group?.id) throw new Error('还没有收到对比组的编号，请先核对群组列表');
          return res;
        },
        async (res, navigate) => {
          const group = res.group;
          state.groups = [group, ...state.groups.filter(g => g.id !== group.id)];
          renderRail();
          if (navigate) await selectGroup(group.id);
          if (res.failures?.length) toast(`${res.members.length} 家已接单，${res.failures.length} 家未确认；详情见群组记录。`);
          else if (!navigate) toast('对比组已加入群组列表');
        });
      return;
    }

    if (form.id === 'wb-form-member-settings') {
      const m = state.modal;
      const before = m?.data?.current || {};
      const now = readPicker('wb-ms');
      const changed = {};
      if (m?.data && now.model !== (before.model || '')) changed.model = now.model;
      if (m?.data && now.effort !== (before.effort || '')) changed.effort = now.effort;
      if (m?.data && now.permissionMode && now.permissionMode !== (before.permissionMode || '')) changed.permissionMode = now.permissionMode;
      const memberPatch = m?.groupId && document.getElementById('wb-ms-role')
        ? {
            name: document.getElementById('wb-ms-name').value.trim(),
            role: document.getElementById('wb-ms-role').value.trim(),
            roleNote: document.getElementById('wb-ms-note')?.value.trim() || '',
            scope: document.getElementById('wb-ms-scope')?.value.trim() || '',
            driverMode: document.getElementById('wb-ms-driver')?.value || 'auto',
          }
        : null;
      if (memberPatch && state.supportsMemberNames === false && memberPatch.name !== memberLabel(currentGroup()?.members?.find(x => x.threadId === m.threadId))) {
        toast(`请将${engineLabel()}更新到 0.3.38 或更高版本，再修改成员名称`); return;
      }
      if (memberPatch) {
        const otherNames = (state.groups.find(g => g.id === m.groupId)?.members || []).filter(x => x.threadId !== m.threadId).map(x => groupTitleKey(memberLabel(x)));
        if (!checkMemberName(form.querySelector('#wb-ms-name'), new Set(otherNames))) return;
      }
      state.modal = null; renderModal();
      try {
        const notes = [];
        if (Object.keys(changed).length) {
          const res = await wbApi('POST', `/workbench/threads/${encodeURIComponent(m.threadId)}/settings`, {
            ...changed, ...(memberPatch ? { executionMode: memberPatch.driverMode } : {}),
          });
          notes.push(res?.reason || '设置已保存，从下一轮开始生效');
          await loadThreadSettings(m.threadId, { force: true });
        }
        if (memberPatch) {
          const updated = await wbApi('PATCH', `/workbench/groups/${encodeURIComponent(m.groupId)}/members/${encodeURIComponent(m.threadId)}`, memberPatch);
          const idx = state.groups.findIndex((x) => x.id === updated.id);
          if (idx >= 0) state.groups[idx] = updated;
          if (state.groupData?.group?.id === updated.id) {
            state.groupData.group = updated;
            if (Array.isArray(updated.members) && Array.isArray(state.groupData.members)) {
              const updatedByThread = new Map(updated.members.map((x) => [x.threadId, x]));
              state.groupData.members = state.groupData.members.map((mem) => {
                const fresh = updatedByThread.get(mem.threadId);
                return fresh ? { ...mem, ...fresh } : mem;
              });
            }
          }
          renderRail();
          if (!notes.length) notes.push('成员设置已保存');
        }
        toast(notes.join('；') || '没有改动');
        if (state.selectedKind === 'group') await loadGroupTimeline(state.selectedId, { keepScroll: true });
        else await loadBootstrap({ preserveSelection: true });
        renderStage();
      } catch (err) { toast(`保存失败：${err}`); }
      return;
    }

    if (form.id === 'wb-form-new-member') {
      const m = state.modal;
      if (m?.type !== 'new-member' || m.submitting) return;
      const groupId = m.groupId, existing = m.source === 'existing';
      if (existing && !m.thread) return;
      const otherNames = (state.groups.find(g => g.id === groupId)?.members || [])
        .filter(x => !existing || x.threadId !== m.thread.id).map(x => groupTitleKey(memberLabel(x)));
      if (!checkMemberName(form.querySelector('#wb-nm-name'), new Set(otherNames))) return;
      const body = {
        name: form.querySelector('#wb-nm-name').value.trim(),
        role: form.querySelector('#wb-nm-role').value.trim(),
        roleNote: form.querySelector('#wb-nm-note').value.trim(),
        scope: form.querySelector('#wb-nm-scope').value.trim(),
        ...(existing ? {threadId: m.thread.id} : {
          backend: form.querySelector('#wb-nm-backend').value,
          driverMode: form.querySelector('#wb-nm-driver').value,
          cwd: form.querySelector('#wb-nm-cwd').value.trim(),
          text: form.querySelector('#wb-nm-text').value.trim(),
          ...readPicker('wb-nm'),
        }),
      };
      await submitWorkbenchForm(form, existing ? '正在加入…' : '正在新建…',
        async () => {
          let res;
          try {
            res = await wbApi('POST', `/workbench/groups/${encodeURIComponent(groupId)}/members${existing ? '' : '/new'}`, body);
          } catch (err) {
            if (existing && /未知的工作台接口|unknown workbench route|此操作仅支持在桌面端完成/i.test(String(err?.message || err))) {
              throw new Error(`请更新${updateTargetLabel()}后重试，所选对话已保留。`);
            }
            throw err;
          }
          if (res?.group?.id !== groupId || !res.threadId) throw new Error('还没有收到新成员的会话编号，请先核对群组');
          if (existing && (res.threadId !== body.threadId || !res.group.members?.some(x => x.threadId === body.threadId))) throw new Error('尚未确认所选对话已经加入，请重试。');
          return res;
        },
        async (res, navigate) => {
          const idx = state.groups.findIndex(g => g.id === groupId);
          if (idx >= 0) state.groups[idx] = res.group;
          if (state.selectedKind === 'group' && state.selectedId === groupId && state.groupData) {
            const previous = new Map(state.groupData.members.map(x => [x.threadId, x]));
            state.groupData = { ...state.groupData, group: res.group,
              members: res.group.members.map(x => ({ ...previous.get(x.threadId), ...x })) };
            renderStage();
          }
          renderRail();
          toast(`${body.name || body.role || '新成员'} 已加入群组`);
          if (navigate) await loadGroupTimeline(groupId, { keepScroll: true });
        });
      return;
    }

    if (form.id === 'wb-form-fork') {
      const targetBackend = document.getElementById('wb-fk-backend').value;
      const maxTurns = Number(document.getElementById('wb-fk-turns').value) || 6;
      const instruction = document.getElementById('wb-fk-inst').value.trim();
      const settings = pickerArgs('wb-fk');
      const sourceThreadId = state.modal?.threadId;
      const source = state.threads.find(t => t.id === sourceThreadId);
      await submitWorkbenchForm(form, '正在交接…',
        async () => {
          const res = await wbApi('POST', '/workbench/fork-context', { sourceThreadId, targetBackend, maxTurns, instruction, ...settings });
          if (!res?.newThreadId) throw new Error('还没有收到接手会话的编号，请先核对会话列表');
          return res;
        },
        async (res, navigate) => {
          const id = res.newThreadId;
          if (!state.threads.some(t => t.id === id)) {
            const thread = { id, backend: targetBackend, cwd: source?.cwd || '', title: instruction || source?.title || '接手会话', updatedAt: Date.now() };
            state.createdThreads.set(id, thread);
            state.threads.unshift(thread);
          }
          renderRail();
          if (navigate) await selectThread(id);
          else toast('交接完成，接手会话已加入列表');
          scheduleRailRefresh();
        });
      return;
    }

    if (form.id === 'wb-form-handoff') {
      const targetId = document.getElementById('wb-ho-target').value;
      const instruction = document.getElementById('wb-ho-inst').value.trim();
      const askSummary = Boolean(document.getElementById('wb-ho-summary')?.checked);
      const m = state.modal;
      state.modal = null; renderModal();
      if (!targetId) return;
      if (m.groupId) {
        try {
          if (askSummary) {
            const result = await wbApi('POST', `/workbench/groups/${encodeURIComponent(m.groupId)}/summary-handoff`, { fromThreadId: m.sourceThreadId, toThreadId: targetId, instruction, includeBrief: state.groupIncludeBrief });
            if (result?.minimizedForeground) focusSelfSoon();
            toast(deliveryNotice(result, `已请 ${m.fromRole || '对方'} 先写交接摘要，写好后会弹出卡片`));
          } else {
            const result = await wbApi('POST', `/workbench/groups/${encodeURIComponent(m.groupId)}/send`, {
              targetThreadIds: [targetId], text: instruction, includeBrief: state.groupIncludeBrief,
              handoffFrom: { role: m.fromRole, backend: m.fromBackend, threadId: m.sourceThreadId, text: m.text || '' },
            });
            if (result?.minimizedForeground) focusSelfSoon();
            toast(deliveryNotice(result, '已转交'));
          }
          await loadGroupTimeline(m.groupId, { keepScroll: false });
          renderStage();
        } catch (err) { toast(`转交失败：${err}`); }
        return;
      }
      const targetThread = state.threads.find((t) => t.id === targetId);
      const body = `【来自 ${m.fromRole || '协作成员'}（${agentInfo(m.fromBackend).name}）的转交输出】\n${(m.text || '').slice(0, 8000)}\n\n【请你继续完成】\n${instruction || '请审阅并基于以上内容继续推进。'}`;
      try {
        const res = await wbApi('POST', '/workbench/command', {
          action: 'turn.start',
          threadId: targetId,
          args: { threadId: targetId, text: body, backend: targetThread?.backend, title: targetThread?.title },
        });
        if (res?.minimizedForeground) focusSelfSoon();
        toast(`已转交给 ${targetThread?.title || '目标会话'}`);
        await selectThread(targetId);
      } catch (err) { toast(`转交失败：${err}`); }
    }
  }

  // ---- Event Delegation ----
  let pointerUpBound = false;
  function bindDesktopRailDrag(rootEl) {
    let source, target;
    function clearDrop() {
      target?.removeAttribute('data-rail-drop');
      target = null;
    }
    rootEl.addEventListener('dragstart', event => {
      if (event.target.closest?.('.wb-rail-topo-wrap')) { event.preventDefault(); return; }
      const row = event.target.closest?.('[data-rail-key]');
      if (!row || !event.dataTransfer) return;
      source = row;
      desktopRailDragging = true;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-khlink-rail', row.dataset.railKey);
    });
    rootEl.addEventListener('dragover', event => {
      if (!source) return;
      const row = event.target.closest?.('[data-rail-key]');
      clearDrop();
      if (!row || row === source || row.dataset.railSection !== source.dataset.railSection) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      target = row;
      const bounds = row.getBoundingClientRect();
      row.dataset.railDrop = event.clientY > bounds.top + bounds.height / 2 ? 'after' : 'before';
    });
    rootEl.addEventListener('drop', event => {
      if (!source || !target) return;
      event.preventDefault();
      moveRailRow(source.dataset.railKey, target.dataset.railKey, target.dataset.railDrop === 'after');
      clearDrop();
    });
    function endDrag() {
      if (!source) return;
      clearDrop(); source = null; desktopRailDragging = false; railPointerDown = false;
      if (railRenderPending) { railRenderPending = false; renderRail(); }
    }
    rootEl.addEventListener('dragend', endDrag);
    root.addEventListener('blur', endDrag);
  }
  function bindShellListeners(rootEl) {
    if (!isMobileWorkbench()) bindDesktopRailDrag(rootEl);
    root.addEventListener('resize', keepComposerReaderAtEnd);
    root.visualViewport?.addEventListener('resize', keepComposerReaderAtEnd);
    rootEl.addEventListener('focusin', e => {
      if (e.target.id === 'wb-composer-input') {
        composerUserScrollUntil = 0;
        observeComposerReader();
      }
      if (e.target.matches?.('.wb-pane-input')) prepareNextHistory();
    });
    rootEl.addEventListener('focusout', e => {
      if (e.target.id !== 'wb-composer-input') return;
      requestAnimationFrame(() => {
        if (document.activeElement?.id === 'wb-composer-input') return;
        composerResizeObserver?.disconnect();
        composerFollow = null;
      });
    });

    // Leave the browser's selection, link and code menus intact.
    rootEl.addEventListener('contextmenu', async (e) => {
      if (!isMobileWorkbench()) {
        const memberTarget = resolveMemberContextTarget(e.target);
        if (memberTarget) {
          e.preventDefault();
          e.stopPropagation();
          openGroupMemberContextMenu(memberTarget.groupId, memberTarget.threadId, memberTarget.anchorEl, e.clientX, e.clientY);
          return;
        }
        const railRow = e.target.closest?.('.wb-thread-row[data-action="select-thread"], .wb-group-card[data-action="select-group"]');
        if (railRow) {
          e.preventDefault();
          e.stopPropagation();
          openRailRowContextMenu(railRow, e.clientX, e.clientY);
          return;
        }
      }
      const reply = e.target.closest?.('[data-desktop-reply]');
      if (!reply || root.getSelection()?.toString() || e.target.closest('a, button, input, textarea, img, pre, code')) return;
      const options = [...reply.querySelectorAll('.wb-reply-options button')];
      if (!options.length) return;
      e.preventDefault();
      const pick = await chooseAction('回复操作', options.map(button => button.textContent));
      if (options[pick]?.isConnected) options[pick].click();
    });
    rootEl.addEventListener('dblclick', (e) => {
      if (isMobileWorkbench()) return;
      const tabBtn = e.target.closest?.('.wb-group-tabs .wb-gtab-btn[data-id]');
      if (tabBtn) {
        const item = tabBtn.closest('.wb-gtab-item');
        e.preventDefault();
        openRenameMemberModal(item?.dataset.groupId || state.selectedId, tabBtn.dataset.id);
        return;
      }
      const paneTitle = e.target.closest?.('.wb-member-window .wb-split-col-head strong');
      if (paneTitle && state.selectedKind === 'group' && state.selectedId) {
        const tid = paneTitle.closest('.wb-member-window')?.dataset.sourceThread;
        if (tid) {
          e.preventDefault();
          openRenameMemberModal(state.selectedId, tid);
        }
      }
    });
    rootEl.addEventListener('pointerdown', (e) => {
      if (isMobileWorkbench() && e.pointerType === 'touch' && document.activeElement?.id === 'wb-composer-input') {
        const action = e.target.closest('[data-action]')?.dataset.action;
        const needsRecipient = action === 'send-group' && groupMode(currentGroup()) === 'teamwork' && !pageMember() && !state.groupTargets.size;
        if (action === 'toggle-cpop' || needsRecipient) {
          // Keep Gboard and the caret in place for a touch-opened picker. Keyboard
          // and accessibility activation still move focus to the selected option.
          e.preventDefault();
        }
      }
      if (e.target.closest?.('.wb-rail')) railPointerDown = true;
      if (e.target.closest?.('#wb-body-slot')) {
        stagePointerDown = true;
        if (e.target.closest?.('#wb-stream,.wb-split-col-stream')) {
          if (e.pointerType !== 'touch') streamPointerHolding = true;
          composerUserScrollUntil = performance.now() + 1500;
        }
      }
    }, true);
    rootEl.addEventListener('touchstart', (e) => {
      if (e.target.closest?.('#wb-stream,.wb-split-col-stream') && e.touches?.length) {
        streamTouchHolding = true;
        composerUserScrollUntil = performance.now() + 1500;
      }
    }, { capture: true, passive: true });
    if (!pointerUpBound) {
      pointerUpBound = true;
      document.addEventListener('selectionchange', () => {
        if (stageBodyPending && !stagePointerDown && !streamTouchHolding && root.getSelection()?.isCollapsed) {
          stageBodyPending = false;
          renderStageBody();
        }
      });
      const flushPendingStageBody = () => {
        if (stageBodyPending && !stagePointerDown && !streamTouchHolding) {
          stageBodyPending = false;
          setTimeout(() => { if (!String(root.getSelection?.() || '')) renderStageBody(); else stageBodyPending = true; }, 0);
        }
      };
      const releaseTouch = (e) => {
        if (e && e.touches && e.touches.length > 0) return;
        if (!streamTouchHolding) return;
        streamTouchHolding = false;
        flushPendingStageBody();
      };
      const releasePointer = () => {
        streamPointerHolding = false;
        if (stagePointerDown) {
          stagePointerDown = false;
          // A text selection stays until the user clicks elsewhere; redraw after the click is handled.
          flushPendingStageBody();
        }
        if (!railPointerDown) return;
        railPointerDown = false;
        if (railRenderPending) { railRenderPending = false; setTimeout(renderRail, 0); }
      };
      document.addEventListener('pointerup', releasePointer, true);
      document.addEventListener('pointercancel', releasePointer, true);
      document.addEventListener('touchend', releaseTouch, { capture: true, passive: true });
      document.addEventListener('touchcancel', releaseTouch, { capture: true, passive: true });
      root.addEventListener('blur', () => {
        streamTouchHolding = false;
        releasePointer();
      });
    }
    rootEl.addEventListener('keydown', (e) => {
      if (!isMobileWorkbench() && e.target.matches?.('.wb-gtab-btn[role="tab"]')) {
        const tabs = Array.from(e.target.closest('.wb-group-tabs')?.querySelectorAll('.wb-gtab-btn[role="tab"]') || []);
        const idx = tabs.indexOf(e.target);
        if (idx >= 0 && tabs.length > 1) {
          const next = e.key === 'ArrowRight' ? (idx + 1) % tabs.length
            : e.key === 'ArrowLeft' ? (idx - 1 + tabs.length) % tabs.length
            : e.key === 'Home' ? 0
            : e.key === 'End' ? tabs.length - 1 : -1;
          if (next >= 0) {
            e.preventDefault();
            const targetId = tabs[next].dataset.id;
            selectDesktopGroupTab(targetId);
            document.querySelector(`.wb-gtab-btn[data-id="${CSS.escape(targetId)}"]`)?.focus({ preventScroll: true });
            return;
          }
        }
      }
      if (!isMobileWorkbench() && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
        const memberTarget = resolveMemberContextTarget(e.target);
        if (memberTarget) {
          e.preventDefault();
          const rect = memberTarget.anchorEl.getBoundingClientRect();
          openGroupMemberContextMenu(memberTarget.groupId, memberTarget.threadId, memberTarget.anchorEl, rect.left + Math.min(rect.width * 0.65, 140), rect.top + rect.height * 0.5);
          return;
        }
        const railRow = e.target.closest?.('.wb-thread-row[data-action="select-thread"], .wb-group-card[data-action="select-group"]');
        if (railRow) {
          e.preventDefault();
          const rect = railRow.getBoundingClientRect();
          openRailRowContextMenu(railRow, rect.left + Math.min(rect.width * 0.65, 160), rect.top + rect.height * 0.5);
          return;
        }
      }
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.repeat || !e.target.matches('.wb-question-custom[data-q-idx]')) return;
      const submit = e.target.closest('[data-q-card]')?.querySelector('[data-action="answer-question-submit"]');
      if (submit && !submit.matches(':disabled')) { e.preventDefault(); submit.click(); }
    });
    rootEl.addEventListener('input', (e) => {
      if (e.target.id === 'wb-nm-search') {
        state.modal.resultLimit = groupPageSize;
        updateNewMember(state.modal);
        e.target.form.querySelector('#wb-nm-results').scrollTop = 0;
      } else if (e.target.id === 'wb-ge-search') {
        state.modal.resultLimit = groupPageSize;
        updateGroupPicker(state.modal);
        state.modal.form.querySelector('.wb-pick-list').scrollTop = 0;
      } else if (e.target.matches('#wb-ms-name, #wb-nm-name, #wb-rm-name')) {
        e.target.setCustomValidity('');
      } else if (e.target.matches('.wb-ge-new-name, .wb-ge-new-role-input, .wb-ge-new-note, .wb-ge-new-cwd, .wb-ge-new-text')) {
        const item = state.modal?.newMembers?.get(e.target.dataset.newId);
        if (item) {
          const field = e.target.matches('.wb-ge-new-name') ? 'name'
            : e.target.matches('.wb-ge-new-role-input') ? 'role'
            : e.target.matches('.wb-ge-new-note') ? 'roleNote'
            : e.target.matches('.wb-ge-new-cwd') ? 'cwd' : 'text';
          item[field] = e.target.value;
        }
        if (e.target.matches('.wb-ge-new-name')) {
          if (item) item.autoName = false;
          for (const input of e.target.form.querySelectorAll('.wb-ge-member-name')) input.setCustomValidity('');
          if (item && !e.target.form.querySelector('#wb-ge-supervisor').parentElement.hidden) updateGroupPicker(state.modal);
        }
      } else if (e.target.matches('.wb-ge-member-name, .wb-ge-role, .wb-ge-note')) {
        const mem = state.modal?.members?.get(e.target.dataset.tid);
        if (mem) mem[e.target.matches('.wb-ge-member-name') ? 'name' : e.target.matches('.wb-ge-role') ? 'role' : 'roleNote'] = e.target.value;
        for (const input of e.target.form.querySelectorAll('.wb-ge-member-name')) input.setCustomValidity('');
        if (mem && e.target.matches('.wb-ge-member-name') && !e.target.form.querySelector('#wb-ge-supervisor').parentElement.hidden) updateGroupPicker(state.modal);
      } else if (e.target.id === 'wb-plan-requirement' || e.target.id === 'wb-plan-directory') {
        if (state.modal?.type === 'group-plan') {
          e.target.setCustomValidity('');
          state.modal[e.target.id === 'wb-plan-requirement' ? 'requirement' : 'cwd'] = e.target.value;
          saveGroupPlan(state.modal);
        }
      } else if (e.target.matches('.wb-question-custom[data-q-idx]')) {
        const card = e.target.closest('[data-q-card]');
        if (card) questionForm(card).values[e.target.dataset.qIdx] = e.target.value;
      } else if (['wb-brief-goal', 'wb-brief-text', 'wb-decision-input'].includes(e.target.id) && currentGroup()) {
        const id = currentGroup().id;
        const notes = state.groupNotes.get(id) || {};
        notes[e.target.id] = e.target.value;
        state.groupNotes.set(id, notes);
      } else if (e.target.id === 'wb-search') {
        setRailSearch(e.target.value);
      } else if (e.target.id === 'wb-palette-input') {
        state.paletteQuery = e.target.value;
        state.paletteIndex = 0;
        renderModal();
      } else if (e.target.matches('.wb-pane-input')) {
        const reader = e.target.closest('.wb-member-window')?.querySelector('.wb-split-col-stream');
        const following = !root.KhDesktopConversation && reader && isNearBottom(reader);
        writeDraft(e.target.dataset.draftKey, e.target.value);
        resizeComposerInput(e.target);
        if (following) reader.scrollTop = reader.scrollHeight;
        syncPaneSendButton(e.target.closest('.wb-pane-composer'));
        syncNextStepDraft();
      } else if (e.target.id === 'wb-composer-input') {
        if (e.target.dataset.draftKey) writeDraft(e.target.dataset.draftKey, e.target.value);
        resizeComposerInput(e.target);
        syncNextStepDraft();
        if (isMobileWorkbench()) keepComposerReaderAtEnd();
        else if (!root.KhDesktopConversation) pinStreamIfStuck();
      }
    });

    // A gesture near the top starts the next bounded page. Programmatic scroll
    // restoration does not count as a gesture and cannot drain the history.
    let historyIntent = null, historyTouch = null;
    const historyReader = target => target?.closest?.('#wb-stream,.wb-split-col-stream') || null;
    const tryHistory = reader => {
      if (!reader || !reader.isConnected || !historyIntent || historyIntent.reader !== reader || historyIntent.used ||
          performance.now() > historyIntent.until || reader.scrollTop > Math.max(180, reader.clientHeight * (isMobileWorkbench() ? 1.75 : 0.75))) return;
      historyIntent.used = true;
      if (state.selectedKind === 'group') void loadGroupHistory(reader.classList.contains('wb-split-col-stream') ? reader.dataset.reader : '');
      else if (state.selectedKind === 'thread' && reader.id === 'wb-stream') void loadThreadHistory();
    };
    rootEl.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) { historyTouch = null; return; }
      const reader = historyReader(e.target), touch = e.touches[0];
      historyTouch = reader ? { reader, id: touch.identifier, x: touch.clientX, y: touch.clientY, armed: false } : null;
    }, { passive: true });
    rootEl.addEventListener('touchmove', e => {
      if (!historyTouch) return;
      const touch = [...e.touches].find(point => point.identifier === historyTouch.id);
      if (!touch) return;
      const dy = touch.clientY - historyTouch.y, dx = touch.clientX - historyTouch.x;
      if (!historyTouch.armed && dy > 16 && dy > Math.abs(dx) * 1.2) {
        historyTouch.armed = true;
        historyIntent = { reader: historyTouch.reader, until: performance.now() + 2000, used: false };
      }
      if (historyTouch.armed) {
        if (historyIntent?.reader === historyTouch.reader && !historyIntent.used) historyIntent.until = performance.now() + 2000;
        tryHistory(historyTouch.reader);
      }
    }, { passive: true });
    rootEl.addEventListener('touchend', () => {
      const reader = historyTouch?.reader;
      if (historyTouch?.armed) requestAnimationFrame(() => tryHistory(reader));
      historyTouch = null;
    }, { passive: true });
    rootEl.addEventListener('touchcancel', () => { historyTouch = null; }, { passive: true });
    rootEl.addEventListener('keydown', e => {
      const reader = historyReader(e.target);
      if (reader && ['ArrowUp', 'PageUp', 'Home'].includes(e.key)) {
        historyIntent = { reader, until: performance.now() + 1500, used: false };
        requestAnimationFrame(() => tryHistory(reader));
      }
    });

    const acknowledgeDesktopStageInteraction = (target, eventType) => {
      if (isMobileWorkbench() || !target || !target.closest?.('#wb-stage')) return;
      // Never replace action buttons (such as group tabs or member chips) during pointerdown
      // before their click handler fires, and never treat stage header controls (e.g. layout
      // mode switchers / group menu) as entering a member sub-card.
      if (eventType === 'pointerdown' && target.closest?.('[data-action]')) return;
      if (target.closest?.('#wb-stage-head, #wb-g-head')) return;
      if (state.selectedKind === 'thread' && state.selectedId) {
        if (markDesktopDoneSeen(state.selectedId)) {
          renderRail();
          renderStageHeaderOnly();
        }
        return;
      }
      if (state.selectedKind !== 'group') return;
      const g = currentGroup();
      if (!g) return;
      const members = state.groupData?.members || g.members || [];
      if (desktopPaneView()) {
        const pane = target.closest('.wb-member-window[data-source-thread]');
        const id = pane?.dataset.sourceThread;
        if (!id || !members.some(m => m.threadId === id)) return;
        const focusChanged = state.mobilePageId !== id;
        state.groupEnteredMemberId = id;
        const clearedDone = markDesktopDoneSeen(id);
        if (focusChanged) {
          state.mobilePageId = id;
          saveGroupView(g);
          mountDesktopRailTopology(g);
        }
        if (clearedDone) {
          renderRail();
          renderGroupStatusControls();
        }
        return;
      }
      if (desktopTabView()) {
        if (target.closest?.('.wb-group-tabs') || !target.closest?.('#wb-body-slot, #wb-g-composer')) return;
        const active = pageMember(g);
        if (active) state.groupEnteredMemberId = active.threadId;
        if (active && markDesktopDoneSeen(active.threadId)) {
          renderRail();
          renderGroupStatusControls();
        }
        return;
      }
      if (target.closest?.('.wb-member-strip') || !target.closest?.('#wb-body-slot, #wb-g-composer')) return;
      const msgHost = target.closest?.('[data-source-thread], [data-thread-id]');
      const msgThreadId = msgHost?.dataset?.sourceThread || msgHost?.dataset?.threadId || '';
      if (msgThreadId && members.some(m => m.threadId === msgThreadId)) {
        state.groupEnteredMemberId = msgThreadId;
        if (markDesktopDoneSeen(msgThreadId)) {
          renderRail();
          renderGroupStatusControls();
        }
        return;
      }
      if (state.groupTargets.size) {
        const targetIds = [...state.groupTargets].filter(tid => members.some(m => m.threadId === tid));
        if (targetIds.length === 1) state.groupEnteredMemberId = targetIds[0];
        if (targetIds.length && markDesktopDoneSeen(targetIds)) {
          renderRail();
          renderGroupStatusControls();
        }
        return;
      }
      if (markVisibleGroupMembersSeen(g)) {
        renderRail();
        renderGroupStatusControls();
      }
    };

    rootEl.addEventListener('pointerdown', (e) => {
      acknowledgeDesktopStageInteraction(e.target, 'pointerdown');
    });
    rootEl.addEventListener('focusin', (e) => {
      acknowledgeDesktopStageInteraction(e.target, 'focusin');
    });

    // Keep the rail topology focus highlight synced when the user switches member panes directly.
    rootEl.addEventListener('kh-pane-focus', (e) => {
      const g = currentGroup();
      const id = e.detail?.id;
      if (!g || !id || !desktopPaneView()) return;
      const members = state.groupData?.members || g.members || [];
      if (!members.some(m => m.threadId === id)) return;
      state.groupEnteredMemberId = id;
      const clearedDone = markDesktopDoneSeen(id);
      if (state.mobilePageId === id) {
        if (clearedDone) {
          renderRail();
          renderGroupStatusControls();
        }
        return;
      }
      state.mobilePageId = id;
      saveGroupView(g);
      mountDesktopRailTopology(g);
      if (clearedDone) {
        renderRail();
        renderGroupStatusControls();
      }
    });

    // Track whether the user is parked at the bottom of the stream, and re-pin
    // whenever newly loaded images expand the stream height.
    let desktopHistoryFrame;
    rootEl.addEventListener('scroll', (e) => {
      if (e.target.matches?.('.wb-pane-board') && !desktopHistoryFrame) {
        desktopHistoryFrame = requestAnimationFrame(() => {
          desktopHistoryFrame = 0;
          prepareNextHistory();
        });
      }
      if (e.target === composerFollow?.reader && !composerAdjustingScroll && performance.now() <= composerUserScrollUntil) {
        composerFollow.following = isNearBottom(e.target);
      }
      if (e.target.matches?.('#wb-stream,.wb-split-col-stream')) scheduleLatestAnchors();
      if (e.target.matches?.('#wb-stream,.wb-split-col-stream')) tryHistory(e.target);
      if (unseenReplies.size && e.target.matches?.('#wb-stream,.wb-split-col-stream') && isNearBottom(e.target)) {
        const id = e.target.closest('.wb-split-col')?.dataset.sourceThread;
        if (e.target === groupReader(id || '')) {
          if (id) unseenReplies.delete(id); else unseenReplies.clear();
          syncReplyNotice(replyGroup);
        }
      }
      if (e.target?.matches?.('#wb-stream,.wb-split-col-stream')) {
        const atEnd = isNearBottom(e.target);
        const strictBottom = e.target.scrollHeight - e.target.scrollTop - e.target.clientHeight <= 4;
        if (!atEnd) {
          unpinReader(e.target);
        } else if (!isStreamHeld() && (strictBottom || performance.now() > (readerScrollUpUntil.get(e.target) || 0))) {
          unpinnedReaders.delete(e.target);
          if (e.target.id === 'wb-stream') state.streamStickBottom = true;
        }
      }
    }, true);
    rootEl.addEventListener('wheel', e => {
      const reader = historyReader(e.target);
      if (reader) {
        composerUserScrollUntil = performance.now() + 1500;
        if (e.deltaY < 0) {
          readerScrollUpUntil.set(reader, performance.now() + 400);
          unpinReader(reader);
          historyIntent = { reader, until: performance.now() + 1500, used: false };
          requestAnimationFrame(() => tryHistory(reader));
        } else if (e.deltaY > 0) {
          readerScrollUpUntil.delete(reader);
        }
      }
    }, { passive: true });
    rootEl.addEventListener('load', (e) => {
      if (e.target?.tagName === 'IMG' && e.target.closest?.('#wb-stream')) {
        pinStreamIfStuck();
      }
    }, true);

    rootEl.addEventListener('change', async (e) => {
      if (e.target.id === 'wb-ge-mode') { updateGroupPicker(state.modal); return; }
      if (e.target.matches('.wb-ge-new-backend, .wb-ge-new-driver')) {
        const m = state.modal;
        const item = m?.type === 'group-editor' ? m.newMembers?.get(e.target.dataset.newId) : null;
        if (item) {
          if (e.target.matches('.wb-ge-new-backend')) {
            item.backend = e.target.value;
            if (item.autoName) {
              const taken = [...m.members.values(), ...[...m.newMembers.values()].filter(x => x !== item)];
              item.name = availableMemberName(taken, item.backend);
              const nameInput = e.target.closest('.wb-ge-new-role')?.querySelector('.wb-ge-new-name');
              if (nameInput) nameInput.value = item.name;
              if (!e.target.form?.querySelector('#wb-ge-supervisor')?.parentElement.hidden) updateGroupPicker(m);
            }
          } else {
            item.driverMode = e.target.value;
          }
        }
        return;
      }
      if (e.target.matches('.wb-ge-chk')) {
        const m = state.modal;
        if (m?.type !== 'group-editor') return;
        const tid = e.target.value;
        if (e.target.checked) {
          const t = state.threads.find(thread => thread.id === tid);
          if (t) {
            const taken = [...m.members.values(), ...(m.newMembers?.values() || [])];
            m.members.set(tid, { threadId: tid, title: t.title, backend: t.backend, name: availableMemberName(taken, t.backend), role: '实现工程师', roleNote: '' });
          }
        } else {
          m.members.delete(tid);
        }
        updateGroupPicker(m);
        return;
      }
      if (['wb-nt-backend', 'wb-nt-mode'].includes(e.target.id)) {
        const form = e.target.form;
        form.querySelector('[data-action="nt-foreground-retry"]').hidden = true;
        form.querySelector('[data-action="antigravity-sign-in-settings"]').hidden = true;
        form.querySelector('.wb-nt-error').hidden = true;
        if (e.target.id === 'wb-nt-mode') {
          const b = form.querySelector('#wb-nt-backend')?.value || '';
          if (b === 'antigravity') fillPicker('wb-nt', 'antigravity', {}, e.target.value || '');
        }
      }
      if (e.target.id === 'wb-nm-driver') {
        const b = e.target.form?.querySelector('#wb-nm-backend')?.value || '';
        const mode = ['foreground', 'background'].includes(e.target.value) ? e.target.value : '';
        if (b === 'antigravity') fillPicker('wb-nm', 'antigravity', {}, mode);
      }
      if (e.target.id === 'wb-ms-driver' && state.modal?.type === 'member-settings') {
        const m = state.modal;
        const t = state.threads.find((x) => x.id === m.threadId);
        if ((t?.backend || m.data?.backend) === 'antigravity') {
          const mode = ['foreground', 'background'].includes(e.target.value) ? e.target.value : '';
          const qs = mode ? `?driverMode=${encodeURIComponent(mode)}` : '';
          wbApi('GET', `/workbench/threads/${encodeURIComponent(m.threadId)}/settings${qs}`).then((res) => {
            if (state.modal !== m) return;
            m.data = res;
            applyPickerOptions('wb-ms', res, res.current || {});
          }).catch(() => {});
        }
      }
      if (e.target.id === 'wb-groupby') {
        state.groupBy = e.target.value;
        draftStorage('groupBy', state.groupBy);
        renderRail();
      } else if (e.target.dataset.action === 'toggle-include-brief') {
        state.groupIncludeBrief = e.target.checked;
      } else if (e.target.dataset.action === 'toggle-include-context') {
        state.groupIncludeContext = e.target.checked;
      } else if (e.target.dataset.action === 'picker-backend') {
        const prefix = e.target.dataset.prefix;
        if (prefix === 'wb-nm') updateNewMember(state.modal);
        if (e.target.value) fillPicker(prefix, e.target.value);
        else applyPickerOptions(prefix, { supported: false, models: [] });
      } else if (e.target.dataset.action === 'picker-model') {
        refreshEffortPicker(e.target.dataset.prefix);
      } else if (e.target.id === 'wb-plan-project') {
        const form = e.target.form;
        const custom = !e.target.value;
        form.elements.directory.closest('.wb-field').hidden = !custom;
        form.elements.directory.required = custom;
        const m = state.modal;
        if (m?.type === 'group-plan') {
          m.cwd = e.target.value || form.elements.directory.value;
          saveGroupPlan(m);
        }
      } else if (e.target.matches('#wb-attach-input, #wb-nt-files, [data-pane-file]')) {
        uploadFiles(e.target.files, e.target.id === 'wb-nt-files' ? state.modal : null, e.target.closest('.wb-pane-composer')?.dataset.draftKey);
        e.target.value = '';
      } else if (e.target.dataset.action === 'member-pick') {
        const target = e.target.value;
        e.target.value = e.target.closest('.wb-split-col').dataset.sourceThread;
        root.KhMobileWorkbench.goToMember(target);
      }
    });

    // Screenshots pasted or files dropped into the composer become attachments.
    rootEl.addEventListener('paste', (e) => {
      if (!e.target.matches?.('#wb-composer-input, #wb-nt-prompt, .wb-pane-input')) return;
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) { e.preventDefault(); uploadFiles(files, e.target.id === 'wb-nt-prompt' ? state.modal : null, e.target.closest('.wb-pane-composer')?.dataset.draftKey); }
    });
    // <details> toggles do not bubble: listen in the capture phase to remember open step runs.
    rootEl.addEventListener('toggle', (e) => {
      if (e.target.matches('.wb-queue-panel') && e.target.isConnected) {
        if (e.target.open) expandedQueues.add(e.target.dataset.queueThread);
        else expandedQueues.delete(e.target.dataset.queueThread);
        if (e.target.open) hydrateVisibleImages(e.target);
        return;
      }
      const key = e.target?.dataset?.stepsKey;
      if (!key) return;
      // A running task list opens by itself; closing it is remembered too.
      const closedKey = key.startsWith('task:') ? 'closed:' + key : null;
      if (e.target.open) {
        state.openSteps.add(key);
        if (closedKey) state.openSteps.delete(closedKey);
        hydrateVisibleImages(e.target);
        if (e.target.matches('.m-task')) scrollTaskStepIntoView(e.target);
      } else {
        state.openSteps.delete(key);
        if (closedKey) state.openSteps.add(closedKey);
      }
      if (e.target.matches('.m-task') && e.target.closest('.wb-task-dock')) {
        const slot = e.target.closest('.wb-body-slot, .wb-member-window, .wb-split-col');
        const stream = slot?.querySelector('#wb-stream, .wb-split-col-stream');
        if (stream && (stream.id === 'wb-stream' ? state.streamStickBottom : isNearBottom(stream))) {
          requestAnimationFrame(() => {
            if (stream.isConnected) stream.scrollTop = stream.scrollHeight;
            scheduleLatestAnchors();
          });
        } else {
          scheduleLatestAnchors();
        }
      }
    }, true);

    rootEl.addEventListener('submit', (e) => {
      if (e.target.tagName === 'FORM' && e.target.method !== 'dialog') {
        e.preventDefault();
        handleFormSubmit(e.target);
      }
    });

    rootEl.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && ['wb-ge-search', 'wb-nm-search'].includes(e.target.id)) {
        e.preventDefault();
        if (isMobileWorkbench()) e.target.blur();
      } else if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.wb-thread-row, .wb-group-card, .wb-topo-node[role=button]')) {
        e.preventDefault();
        if (!e.repeat) {
          if (e.target.matches('.wb-topo-node')) showGroupMember(e.target.dataset.id);
          else e.target.click();
        }
      } else if (e.target.matches('.wb-pane-input') && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat) sendGroupMessage(e.target.closest('.wb-pane-composer'));
      } else if (e.target.id === 'wb-composer-input' && e.key === 'Enter' && !e.shiftKey) {
        if (isMobileWorkbench()) return;
        e.preventDefault();
        if (state.selectedKind === 'group') sendGroupMessage();
        else sendSingleMessage(isBusyStatus(currentThread()?.status) ? 'turn.steer' : 'turn.start');
      } else if (e.target.id === 'wb-palette-input') {
        const items = getPaletteItems(state.paletteQuery);
        if (e.key === 'ArrowDown') { e.preventDefault(); state.paletteIndex = (state.paletteIndex + 1) % Math.max(1, items.length); renderModal(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); state.paletteIndex = (state.paletteIndex - 1 + Math.max(1, items.length)) % Math.max(1, items.length); renderModal(); }
        else if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) rootEl.querySelector('.wb-palette-item.is-active')?.click(); }
      }
    });

    rootEl.addEventListener('click', async (e) => {
      const bucketHeader = e.target.closest('.wb-agent-bucket > summary');
      if (bucketHeader) {
        // Capture the user's choice before a refresh can replace the details element.
        e.preventDefault();
        const bucket = bucketHeader.parentElement;
        bucket.open = !bucket.open;
        if (!state.search.trim()) {
          if (bucket.classList.contains('wb-project-bucket') && bucket.dataset.project !== undefined) {
            if (bucket.open) state.closedProjects.delete(bucket.dataset.project);
            else state.closedProjects.add(bucket.dataset.project);
            saveClosedProjectsPref();
          } else if (bucket.dataset.backend) {
            if (bucket.open) state.closedAgents.delete(bucket.dataset.backend);
            else state.closedAgents.add(bucket.dataset.backend);
          }
        }
        return;
      }
      // Copy code button inside rendered markdown
      const copyBtn = e.target.closest('[data-copy-code]');
      if (copyBtn) {
        try {
          await copyToClipboard(decodeURIComponent(copyBtn.dataset.copyCode));
          copyBtn.textContent = '已复制';
          setTimeout(() => { copyBtn.textContent = '复制'; }, 1200);
        } catch { toast('复制失败'); }
        return;
      }
      // File path pill / file:// link inside markdown -> open directly in right-side Code Viewer (Desktop) or File Preview Modal (Mobile)
      const pathBtn = e.target.closest('[data-open-path]');
      if (pathBtn) {
        const targetPath = pathBtn.dataset.openPath;
        const lineStart = Number(pathBtn.dataset.lineStart) || 0;
        const lineEnd = Number(pathBtn.dataset.lineEnd) || lineStart;
        const ctx = getContext();
        const cwd = pathBtn.closest('[data-source-cwd]')?.dataset.sourceCwd || ctx.cwd || '';
        if (root.KhChrome?.openFile) {
          root.KhChrome.openFile(targetPath, { lineStart, lineEnd, cwd });
        } else if (typeof root.KhMobileWorkbench?.openFile === 'function') {
          root.KhMobileWorkbench.openFile(targetPath, { lineStart, lineEnd, cwd, threadId: pathBtn.closest('[data-source-thread]')?.dataset.sourceThread || ctx.thread?.id || '' });
        } else {
          invoke('workbench_open_path', { path: targetPath, kind: 'explorer' }).catch((err) => toast(String(err)));
        }
        return;
      }

      const btn = e.target.closest('[data-action]');
      if (state.composerPopover && !e.target.closest('.wb-cpop-anchor')) {
        state.composerPopover = null;
        renderComposerInlineBar();
      }
      if (!btn) return;
      const action = btn.dataset.action;

      if (action === 'close-cpop') { closeComposerPopover(); return; }
      if (action === 'toggle-cpop') {
        const pop = btn.dataset.pop;
        const thread = currentThread();
        if (pop === 'model' && thread && isMobileWorkbench() && typeof root.KhAndroid?.openSettings === 'function') {
          state.composerPopover = null;
          openNativeThreadSettings(thread.id);
          return;
        }
        const editing = isMobileWorkbench() && e.detail > 0 && document.activeElement?.id === 'wb-composer-input';
        state.composerPopover = state.composerPopover === pop ? null : pop;
        if (state.composerPopover && editing) document.documentElement.style.setProperty('--m-picker-open-height', root.innerHeight + 'px');
        const t = currentThread();
        if (state.composerPopover && t && !state.threadSettings.has(t.id)) {
          loadThreadSettings(t.id);
        }
        if (state.composerPopover === 'model' && t?.backend === 'codex') loadModelRoute(t.id);
        if (state.composerPopover === 'targets' && currentGroup()) {
          queueGroupMemberSettings(state.selectedId, state.groupData?.members || currentGroup().members || []);
        }
        renderComposerInlineBar();
        if (isMobileWorkbench() && state.composerPopover) {
          const menu = document.querySelector('#wb-composer-bar .wb-cpop');
          const current = menu?.querySelector('.wb-cpop-item.is-active') || menu?.querySelector('button');
          if (!editing) current?.focus({ preventScroll: true });
          current?.scrollIntoView({block: 'nearest'});
        }
        return;
      }
      if (action === 'inline-set-perm') {
        const t = currentThread();
        state.composerPopover = null;
        renderComposerInlineBar();
        if (t) await applyInlineSetting(t.id, { permissionMode: btn.dataset.val });
        return;
      }
      if (action === 'inline-set-model') {
        const t = currentThread();
        if (!t) return;
        const val = btn.dataset.val;
        const cfg = state.threadSettings.get(t.id);
        const picked = cfg?.models?.find((x) => x.id === val);
        const keepEffort = picked?.efforts?.some((ef) => ef.id === cfg?.current?.effort) ? cfg.current.effort : (picked?.efforts?.[0]?.id || '');
        state.composerPopover = null;
        renderComposerInlineBar();
        await applyInlineSetting(t.id, { model: val, ...(keepEffort ? { effort: keepEffort } : {}) });
        return;
      }
      if (action === 'check-model-route') {
        // The panel stays open so the result shows where the button was.
        await runModelRouteCheck(currentThread());
        return;
      }
      if (action === 'inline-set-effort') {
        const t = currentThread();
        state.composerPopover = null;
        renderComposerInlineBar();
        if (t) await applyInlineSetting(t.id, { effort: btn.dataset.val });
        return;
      }
      if (action === 'open-lightbox') {
        if (btn.closest('summary')) { e.preventDefault(); e.stopPropagation(); }
        root.KhWorkbench.openGallery(btn);
        return;
      }
      if (action === 'open-attach-lightbox') {
        const files = currentAttachments(btn.closest('.wb-pane-composer')?.dataset.draftKey);
        const list = files.filter((a) => a.kind === 'image' && a.previewUrl);
        const clicked = files[Number(btn.dataset.idx)];
        const index = Math.max(0, list.indexOf(clicked));
        if (list.length) {
          const images = list.map((a, i) => ({ key: `attach:${a.path || a.name}:${i}`, name: a.name, dataUrl: a.previewUrl, bytes: a.size, mimeType: a.mimeType }));
          if (root.KhChrome?.openImageGallery) {
            root.KhChrome.openImageGallery(images, index, image => image);
            return;
          }
          state.modal = {
            type: 'lightbox',
            images,
            index,
            zoom: 1,
          };
          renderModal();
        }
        return;
      }
      if (action === 'lightbox-toggle-zoom' && state.modal?.type === 'lightbox') {
        state.modal.zoom = state.modal.zoom > 1.05 ? 1 : 2;
        renderModal();
        return;
      }
      if (action === 'lightbox-zoom' && state.modal?.type === 'lightbox') {
        if (btn.dataset.reset === '1') state.modal.zoom = 1;
        else state.modal.zoom = Math.max(0.5, Math.min(4, Number((state.modal.zoom + Number(btn.dataset.delta || 0)).toFixed(2))));
        renderModal();
        return;
      }
      if (action === 'lightbox-step' && state.modal?.type === 'lightbox') {
        const n = state.modal.images?.length || 1;
        state.modal.index = (state.modal.index + Number(btn.dataset.delta || 0) + n) % n;
        state.modal.zoom = 1;
        renderModal();
        return;
      }
      if (action === 'lightbox-copy' && state.modal?.type === 'lightbox') {
        const cur = state.modal.images?.[state.modal.index];
        const src = cur?.dataUrl || state.imageCache.get(cur?.key)?.dataUrl;
        if (!src) return;
        try {
          const resp = await fetch(src);
          const blob = await resp.blob();
          await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
          toast('图片已复制到剪贴板');
        } catch {
          toast('复制图片失败');
        }
        return;
      }

      if (action === 'close-modal-backdrop' && e.target !== btn) return;
      if (state.modal?.type === 'group-editor') {
        const m = state.modal;
        if (action === 'group-filter') {
          m.backendFilter = btn.dataset.backend;
          m.resultLimit = groupPageSize;
          updateGroupPicker(m);
          m.form.querySelector('.wb-pick-list').scrollTop = 0;
          m.form.querySelector('.wb-ge-filter[aria-pressed="true"]')?.focus({ preventScroll: true });
          return;
        }
        if (action === 'group-more') {
          const firstNew = m.resultLimit;
          m.resultLimit += groupPageSize;
          updateGroupPicker(m);
          m.form.querySelectorAll('.wb-ge-chk')[firstNew]?.focus({ preventScroll: true });
          return;
        }
        if (action === 'group-add-new-role') {
          addNewGroupEditorRole(m, btn.dataset.role || '');
          return;
        }
        if (action === 'group-remove-new-role') {
          m.newMembers?.delete(btn.dataset.newId);
          updateGroupPicker(m);
          return;
        }
        if (action === 'group-remove') {
          m.members.delete(btn.dataset.id);
          updateGroupPicker(m);
          return;
        }
        if (action === 'group-set-role') {
          const newCard = btn.closest('.wb-ge-new-role');
          const role = btn.dataset.role;
          if (newCard) {
            const item = m.newMembers?.get(newCard.dataset.newId);
            if (item) item.role = role;
            newCard.querySelector('.wb-ge-new-role-input').value = role;
          } else {
            const card = btn.closest('.wb-ge-member');
            m.members.get(card.dataset.tid).role = role;
            card.querySelector('.wb-ge-role').value = role;
          }
          const details = btn.closest('details');
          details.open = false;
          details.querySelector('summary').focus({ preventScroll: true });
          return;
        }
      }
      if (action === 'close-modal' || action === 'close-modal-backdrop') { if (pendingNewTask && pendingNewTask === state.modal && !pendingNewTask.submitting) pendingNewTask = null; if (state.modal?.key && !state.modal.submitting) routeDrafts.delete(state.modal.key); state.modal = null; renderModal(); return; }
      if (action === 'clear-search') {
        const input = document.getElementById('wb-search');
        input.value = '';
        setRailSearch('');
        input.focus();
        return;
      }
      if (action === 'more-bucket') {
        state.bucketLimits.set(btn.dataset.bucket, Number(btn.dataset.limit) + 40);
        renderRail();
        return;
      }
      if (action === 'set-filter') {
        state.filter = btn.dataset.filter;
        draftStorage('filter', state.filter);
        state.railLimit = 80; renderRail(); return;
      }
      if (action === 'more-threads') { state.railLimit += 80; renderRail(); return; }
      if (action === 'reset-pin-order') {
        for (const section of ['time:pinned', 'time:live']) {
          const key = orderStorageKey(section);
          railOrders.set(key, null);
          draftStorage(key, '');
        }
        renderRail();
        return;
      }
      if (action === 'jump-group-reply') { jumpToGroupReply(); return; }
      if (action === 'jump-latest') { jumpLatest(btn); return; }
      if (action === 'dismiss-receipt') {
        const key = btn.dataset.key;
        state.outbox.set(key, (state.outbox.get(key) || []).filter(m => m.id !== btn.dataset.id || !m.groupAccepted));
        renderStageBody(); return;
      }
      if (action === 'restore-outgoing') {
        const {key, id} = btn.dataset;
        if (key.startsWith('thread:') && draftKey() !== key) {
          const threadId = key.slice('thread:'.length);
          await selectThread(threadId);
          if (currentThread()?.id !== threadId) return;
        }
        restoreOutgoing(id, key);
        return;
      }
      if (action === 'retry-thread') {
        if (currentThread()) {
          await loadThreadItems(state.selectedId, { ...state.threadData.failedPage, keepScroll: true });
          renderStageBody();
        }
        return;
      }
      if (action === 'reload-bootstrap') { loadBootstrap(); return; }
      if (action === 'select-thread') { selectThread(btn.dataset.id); return; }
      if (action === 'select-group') {
        if (e.target.closest('.wb-rail-topo-wrap')) return;
        selectGroup(btn.dataset.id);
        return;
      }
      if (action === 'open-palette') { state.paletteQuery = ''; state.paletteIndex = 0; state.modal = { type: 'palette' }; renderModal(); return; }
      if (action === 'run-palette') { executePaletteItem({kind: btn.dataset.kind, id: btn.dataset.id}); return; }
      if (['open-new-task', 'open-new-group', 'open-group-plan', 'open-group-import', 'open-compare'].includes(action)) { openCreation(action); return; }
      if (action === 'edit-group-plan') {
        const m = state.modal;
        if (m?.type === 'group-plan' && !m.busy) {
          Object.assign(m, {id: '', requestId: '', confirmed: false, status: 'edit', error: '', preview: null});
          saveGroupPlan(m); refreshGroupPlan(m);
        }
        return;
      }
      if (action === 'export-group') { exportCurrentGroup(); return; }
      if (action === 'open-edit-group') { openMemberEditor(); return; }
      if (action === 'open-fork') { openRoutingDialog('fork', btn.dataset.id); return; }
      if (action === 'archived-groups') { await showArchivedGroups(); return; }
      if (action === 'group-row-menu') {
        const key = 'group:' + btn.dataset.id, group = findRailRow(key), owner = railOwner();
        if (!group) return;
        const i = await chooseAction(group.name, [group.pinned ? '取消置顶' : '置顶', '重命名', '归档']);
        if (i != null && owner === railOwner()) await railAction(key, ['pin','rename','archive'][i]);
        return;
      }
      if (action === 'open-row-menu') {
        e.stopPropagation();
        const t = state.threads.find((x) => x.id === btn.dataset.id);
        if (t && typeof root.KhMobileWorkbench?.openRowMenu === 'function') {
          root.KhMobileWorkbench.openRowMenu({
            id: t.id,
            title: t.title,
            backend: t.backend,
            agentName: agentInfo(t.backend).name,
            pinned: rowPinned(t),
            pendingPin: state.pendingPins.has(t.id),
            muted: isThreadMuted(t.id),
          });
        } else if (t) {
          const choices = [
            ['toggle-mute', isThreadMuted(t.id) ? '开启更新提醒' : '不再提醒更新'],
            ['add-to-group', '加入协作群'],
            ...(state.pendingPins.has(t.id) ? [] : [['toggle-pin', rowPinned(t) ? '取消置顶' : '置顶会话']]),
            ['rename-thread', '重命名'], ['archive-thread', '归档会话'],
          ];
          const picked = await chooseAction(t.title || '未命名任务', choices.map(c => c[1]));
          if (choices[picked]) triggerRowAction(choices[picked][0], t.id);
        }
        return;
      }
      if (action === 'add-to-group') {
        e.stopPropagation();
        state.modal = { type: 'group-editor', group: currentGroup() || null, preselectThreadId: btn.dataset.id };
        renderModal();
        return;
      }
      if (action === 'open-handoff') {
        state.modal = {
          type: 'handoff',
          groupId: btn.dataset.groupId || null,
          sourceThreadId: btn.dataset.threadId,
          fromBackend: btn.dataset.backend,
          fromRole: btn.dataset.role,
          text: decodeURIComponent(btn.dataset.text || ''),
        };
        renderModal();
        return;
      }
      if (action === 'copy-text') {
        copyToClipboard(decodeURIComponent(btn.dataset.text || '')).then(() => toast('已复制到剪贴板')).catch(() => toast('复制失败'));
        return;
      }
      if (action === 'finish-reveal') {
        const id = btn.dataset.revealId;
        const anim = state.revealAnimations.get(id);
        if (anim) { state.revealAnimations.delete(id); btn.innerHTML = Md.renderMarkdown(anim.full); }
        return;
      }
      if (action === 'choose-codex-driver') { await chooseCodexDriver(); return; }

      if (action === 'open-folder') { invoke('workbench_open_path', { path: btn.dataset.path, kind: 'explorer' }).catch((err) => toast(String(err))); return; }
      if (action === 'send-message') { sendSingleMessage('turn.start'); return; }
      if (action === 'set-send-mode') {
        const t = currentThread();
        if (!t) return;
        if (btn.dataset.steer === '1') state.sendSteer.add(t.id); else state.sendSteer.delete(t.id);
        renderComposerInlineBar();
        return;
      }
      if (action === 'send-steer') { sendSingleMessage('turn.steer'); return; }
      if (action === 'send-queue') { sendSingleMessage('followup.enqueue'); return; }
      if (action === 'send-pane') { sendGroupMessage(btn.closest('.wb-pane-composer')); return; }
      if (action === 'send-group') { sendGroupMessage(); return; }
      if (action === 'answer-next-step') { await sendNextStep(btn); return; }
      if (action === 'refresh-current') {
        if (state.selectedKind === 'thread') await loadThreadItems(state.selectedId, { keepScroll: true, sync: true });
        else if (state.selectedKind === 'group') await loadGroupTimeline(state.selectedId, { keepScroll: true });
        renderStageBody();
        return;
      }
      if (action === 'load-more') {
        state.streamStickBottom = false;
        await loadThreadHistory();
        return;
      }
      if (action === 'stop-turn') {
        const t = currentThread();
        if (t?.id === btn.dataset.threadId && isBusyStatus(t.status)) await stopTask(t.id, t.backend, t.title);
        return;
      }
      if (action === 'open-desktop-window') {
        const t = currentThread();
        if (!t) return;
        wbApi('POST', '/workbench/command', { action: 'desktop.open', threadId: t.id, args: { threadId: t.id, backend: t.backend, title: t.title } })
          .then(() => toast(`已切换到 ${agentInfo(t.backend).name} 窗口`))
          .catch((err) => toast(String(err)));
        return;
      }
      if (action === 'toggle-pin' || action === 'archive-thread') {
        e.stopPropagation();
        await railAction('thread:' + btn.dataset.id, action === 'toggle-pin' ? 'pin' : 'archive');
        return;
      }
      if (action === 'approval-decide') {
        const t = state.threads.find((x) => x.id === btn.dataset.threadId) || currentThread();
        if (!t) return;
        const rpcId = btn.dataset.rpcId;
        markApprovalDecided(t.id, rpcId, Infinity);
        wbApi('POST', '/workbench/command', {
          action: 'approval.resolve',
          threadId: t.id,
          args: { threadId: t.id, backend: t.backend, rpcId, requestId: rpcId, decision: btn.dataset.decision },
        }).then((response) => {
          if (response?.result === false || response?.result?.resolved === false) throw new Error('审批请求已结束，请刷新对话');
          markApprovalDecided(t.id, rpcId, Date.now() + decidedApprovalMs);
          toast('已提交审批结果'); scheduleDetailRefresh(true);
        }).catch((err) => { markApprovalDecided(t.id, rpcId, 0); toast(String(err)); });
        return;
      }
      if (action === 'write-question-answer') {
        const block = btn.closest('.wb-q-block');
        const form = questionForm(btn.closest('[data-q-card]'));
        (form.writing ||= {})[block.dataset.qIdx] = true;
        const row = block.querySelector('.wb-q-custom-row');
        row.hidden = false;
        btn.remove();
        row.querySelector('input').focus();
        return;
      }
      if (action === 'toggle-question-opt') {
        const block = btn.closest('.wb-q-block');
        if (!block) return;
        const multi = btn.dataset.multi === '1';
        if (!multi) {
          block.querySelectorAll('.wb-q-opt.is-picked').forEach((el) => { if (el !== btn) el.classList.remove('is-picked'); });
        }
        btn.classList.toggle('is-picked');
        questionForm(btn.closest('[data-q-card]')).picks[block.dataset.qIdx] =
          [...block.querySelectorAll('.wb-q-opt.is-picked')].map(el => el.dataset.value);
        return;
      }
      if (action === 'answer-question-opt' || action === 'answer-question-submit') {
        const card = btn.closest('[data-q-card]');
        const t = questionTarget(card);
        if (!t || !card) return;
        const mode = btn.dataset.mode || card.dataset.mode || 'desktop';
        const requestId = btn.dataset.requestId || card.dataset.requestId || '';
        const rpcId = btn.dataset.rpcId || card.dataset.rpcId || '';
        const blocks = [...card.querySelectorAll('.wb-q-block')];
        const answers = blocks.map((block, idx) => {
          if (action === 'answer-question-opt' && Number(btn.dataset.qIdx) === idx) {
            return { id: block.dataset.qId || String(idx), labels: [btn.dataset.value || ''], other: '' };
          }
          const picked = [...block.querySelectorAll('.wb-q-opt.is-picked')].map((el) => el.dataset.value || '').filter(Boolean);
          const custom = block.querySelector('.wb-question-custom')?.value.trim() || '';
          return { id: block.dataset.qId || String(idx), labels: picked, other: custom };
        });
        if (answers.some((a) => !a.labels.length && !a.other)) {
          toast('请先为每个问题选择选项或输入自定义回答');
          return;
        }
        if (mode === 'rpc' && rpcId) {
          const answerMap = t.backend === 'claude'
            ? Object.fromEntries(answers.map((a, idx) => [blocks[idx].querySelector('.wb-q-text').textContent,
                [...a.labels, ...(a.other ? [a.other] : [])].join('、')]))
            : Object.fromEntries(answers.map(a => [a.id, { answers: [...a.labels, ...(a.other ? [a.other] : [])] }]));
          await sendQuestion(card, t, 'approval.resolve', { rpcId, requestId: rpcId, decision: 'accept', answers: answerMap });
        } else if (mode === 'async') {
          const rows = answers.map((a, idx) => ({ questionItemId: a.id,
            question: blocks[idx].querySelector('.wb-q-text').textContent,
            answer: [...a.labels, ...(a.other ? [a.other] : [])].join('、') }));
          const text = '<send_user_message_question_reply>\n' + JSON.stringify(rows) + '\n</send_user_message_question_reply>';
          for (const row of rows) sentAnswers.set(row.questionItemId, row.answer);
          if (!await sendQuestion(card, t, 'turn.steer', { text, title: t.title })) for (const row of rows) sentAnswers.delete(row.questionItemId);
        } else {
          await sendQuestion(card, t, 'claude.desktop.answer', { ...(requestId ? { requestId } : {}),
            answers: answers.map(({ labels, other }) => ({ labels, other })) });
        }
        return;
      }
      if (action === 'answer-question-skip') {
        const card = btn.closest('[data-q-card]');
        const t = questionTarget(card);
        if (!t) return;
        if (card.dataset.mode === 'async') {
          const rows = [...card.querySelectorAll('.wb-q-block')].map(block => ({
            id: block.dataset.qId, question: block.querySelector('.wb-q-text').textContent, skip: true,
          }));
          await sendQuestion(card, t, btn.dataset.scope === 'workbench' ? 'workbench.question.dismiss' : 'codex.question.skip', { rows });
        } else await sendQuestion(card, t, 'claude.desktop.answer', { requestId: card.dataset.requestId, choice: 'skip' });
        return;
      }
      if (action === 'answer-waiting-choice') {
        const t = state.threads.find((x) => x.id === btn.dataset.threadId) || currentThread();
        if (!t) return;
        const requestId = btn.dataset.requestId || '';
        const choice = btn.dataset.choice || '';
        const feedback = btn.closest('.wb-interact-actions')?.querySelector('.wb-question-custom')?.value.trim() || '';
        if (choice === 'revise' && !feedback) { toast('请先写下修改意见'); return; }
        wbApi('POST', '/workbench/command', {
          action: 'claude.desktop.answer',
          threadId: t.id,
          args: {
            threadId: t.id,
            backend: t.backend,
            ...(requestId ? { requestId } : {}),
            choice,
            ...(feedback ? { feedback } : {}),
          },
        }).then((res) => { if (res?.minimizedForeground) focusSelfSoon(); toast('已提交选择'); scheduleDetailRefresh(true); }).catch((err) => toast(String(err)));
        return;
      }
      if (action === 'queue-copy' || action === 'queue-retry' || action === 'queue-steer-all' || action === 'queue-steer' || action === 'queue-cancel' || action === 'queue-window-once') {
        if (btn.closest('summary')) { e.preventDefault(); e.stopPropagation(); }
        const id = btn.dataset.qid;
        const identify = () => queueRows().find(row => row.thread.id === btn.dataset.threadId && queueId(row.item) === id);
        const row = identify();
        if (!row) return;
        const {thread: t, item} = row;
        if (action === 'queue-copy') {
          const value = queueContent(row);
          try { await copyToClipboard(value.text || value.names.join('、') || '图片附件'); toast('已复制待发送内容'); }
          catch { toast('复制失败'); }
          return;
        }
        if (action === 'queue-retry') { await retryQueueItem(row); return; }
        if (action === 'queue-steer-all') { await steerQueueAll(t.id); return; }
        const current = ownerGuard();
        if (!current()) return;
        const waiting = value => ['pending', 'desktop_queued'].includes(value?.state);
        if (!isMobileWorkbench() && action === 'queue-cancel' && waiting(item)) {
          const text = String(item.displayText || item.text || item.attachments?.[0]?.name || '附件').trim();
          if (!await confirmAction(`取消排队消息「${text.slice(0, 36)}${text.length > 36 ? '…' : ''}」？`, '取消这条消息')) return;
          if (!current() || !waiting(identify()?.item)) return;
        }
        if (action === 'queue-window-once') {
          if (!await confirmAction('仅这条消息通过 Codex 原窗口立即发送，窗口会切换到这个对话。', '用原窗口发送')) return;
          if (!current()) return;
          if (!canSendViaCodexWindow(identify())) { toast('消息状态已变化，请查看最新队列'); return; }
        }
        await actOnQueueItem(t, id, action === 'queue-cancel', action === 'queue-window-once');
        return;
      }
      if (action === 'rename-member') {
        openRenameMemberModal(btn.dataset.groupId || state.selectedId, btn.dataset.threadId);
        return;
      }
      if (action === 'open-member-settings') {
        state.modal = { type: 'member-settings', threadId: btn.dataset.threadId, groupId: btn.dataset.groupId || null };
        renderModal();
        return;
      }
      if (action === 'native-member-settings') {
        if (isMobileWorkbench() && btn.dataset.threadId) openNativeThreadSettings(btn.dataset.threadId);
        return;
      }
      if (action === 'open-new-member') { openRoutingDialog('new-member', btn.dataset.groupId); return; }
      if (action.startsWith('new-member-')) {
        const m = state.modal;
        if (m?.type !== 'new-member' || m.submitting) return;
        if (action === 'new-member-source') {
          m.source = btn.dataset.source;
          if (m.source === 'create' && !m.loadedOptions) {
            m.loadedOptions = true;
            fillPicker('wb-nm', m.form.querySelector('#wb-nm-backend').value);
          }
        } else if (action === 'new-member-more') {
          m.resultLimit += groupPageSize;
        } else if (action === 'new-member-pick') {
          m.thread = state.threads.find(t => t.id === btn.dataset.id);
        } else if (action === 'new-member-reselect') {
          m.thread = null;
        }
        const error = m.form.querySelector('.wb-route-error');
        if (error) error.hidden = true;
        updateNewMember(m);
        if (action === 'new-member-reselect') m.form.querySelector('#wb-nm-search').focus();
        if (action === 'new-member-pick') m.form.querySelector('[data-action="new-member-reselect"]')?.focus({preventScroll:true});
        return;
      }
      if (action === 'nt-attach') { document.getElementById('wb-nt-files')?.click(); return; }
      if (action === 'remove-attachment' && btn.closest('#wb-form-new-task')) {
        if (!state.modal?.submitting) {
          state.modal.files.splice(Number(btn.dataset.idx), 1);
          rerenderAttachChips(state.modal);
        }
        return;
      }
      if (action === 'nt-foreground-retry') {
        const form = btn.form;
        if (btn.hidden || state.modal?.form !== form || state.modal.submitting || form.querySelector('#wb-nt-backend').value !== 'claude') return;
        form.querySelector('#wb-nt-mode').value = 'foreground';
        form.requestSubmit();
        return;
      }
      if (action === 'antigravity-sign-in-settings') {
        document.getElementById('sheet-driver-settings')?.click();
        return;
      }
      if (action === 'attach-file') {
        (btn.closest('.wb-pane-composer')?.querySelector('[data-pane-file]') || document.getElementById('wb-attach-input'))?.click();
        return;
      }
      if (action === 'remove-attachment') {
        const key = btn.closest('.wb-pane-composer')?.dataset.draftKey || draftKey();
        const list = [...currentAttachments(key)];
        list.splice(Number(btn.dataset.idx), 1);
        state.attachments.set(key, list);
        rerenderAttachChips(null, key);
        return;
      }
      if (action === 'stop-member' || action === 'stop-group') {
        const members = state.groupData?.members || [];
        const targets = action === 'stop-member' ? members.filter(m => isBusyStatus(m.status) && m.threadId === btn.dataset.threadId) : members.filter(m => isBusyStatus(m.status));
        await Promise.all(targets.map(m => stopTask(m.threadId, m.backend, m.title || m.role)));
        return;
      }
      if (action === 'group-load-more') {
        await loadGroupHistory(btn.dataset.threadId || '');
        return;
      }
      if (action === 'thread-more-menu') {
        const t = state.threads.find((row) => row.id === btn.dataset.id) || currentThread();
        if (!t) return;
        const rect = btn.getBoundingClientRect();
        const pendingPin = state.pendingPins.has(t.id);
        const pinned = rowPinned(t);
        const muted = isThreadMuted(t.id);
        openDesktopContextMenu({
          x: rect.right,
          y: rect.bottom + 6,
          title: t.title?.trim() || '未命名任务',
          subtitle: muted ? '当前已关闭更新提醒' : '当前接收更新提醒',
          anchorEl: btn,
          items: [
            { label: muted ? '开启更新提醒' : '不再提醒更新', onSelect: () => { void toggleThreadMute(t.id); } },
            {
              label: pinned ? '取消置顶' : '置顶会话',
              disabled: pendingPin,
              dividerBefore: true,
              title: pendingPin ? '正在同步置顶状态' : (pinned ? '取消置顶' : '置顶'),
              onSelect: () => triggerRowAction('toggle-pin', t.id),
            },
            { label: '加入协作群', onSelect: () => triggerRowAction('add-to-group', t.id) },
            { label: '重命名', onSelect: () => triggerRowAction('rename-thread', t.id) },
            { label: '归档会话', danger: true, dividerBefore: true, onSelect: () => triggerRowAction('archive-thread', t.id) },
          ],
        });
        return;
      }
      if (action === 'group-more-menu') {
        const options = [['成员管理',openMemberEditor],['协作资料',openCollabDoc],['共享简报与决策',()=>toggleGroupDrawer('brief')],['导出群配置',()=>root.KhWorkbench.exportGroup()]];
        if (desktopPaneView()) {
          const groupId = currentGroup().id;
          options.splice(1, 0, ['加入成员', () => openRoutingDialog('new-member', groupId)]);
          options.push(['恢复平铺布局', () => root.KhPaneLayout?.reset(document.querySelector('#wb-body-slot .wb-pane-board'))]);
        }
        if (groupMode(currentGroup()) === 'free') options.push(['接力规则',()=>toggleGroupDrawer('relays')]);
        const picked = await chooseAction('群组菜单',options.map(entry=>entry[0]));
        if (picked != null) options[picked]?.[1]();
        return;
      }
      if (action === 'open-collab') { openCollabDoc(); return; }
      if (action === 'conflict-clear') {
        const g = currentGroup();
        if (!g) return;
        g.conflicts = [];
        renderStage();
        try { Object.assign(g, await wbApi('PATCH', `/workbench/groups/${encodeURIComponent(g.id)}`, { clearConflicts: true })); } catch (err) { toast(String(err)); }
        return;
      }
      if (action === 'conflict-handoff') {
        // Select a recipient before modifying either draft.
        const g = currentGroup();
        if (!g) return;
        const list = (g.conflicts || []).map((c) => c.kind === 'both' ? `- ${c.file}：${c.roles.join('、')} 都改过` : `- ${c.file}：${c.roles[0]} 改了 ${c.owner} 负责的文件`).join('\n');
        const text = `请检查并衔接下面这些地方，保证各模块能一起工作，处理完跑一下测试：\n${list}\n协作文档里有分工和各自的改动记录。`;
        const members = [...g.members];
        const selected = await chooseAction('选择负责衔接的成员', members.map(m => `${memberLabel(m)}（${agentInfo(m.backend).short}）`));
        if (selected == null || currentGroup()?.id !== g.id) return;
        const target = members[selected]?.threadId;
        if (!currentGroup().members.some(m => m.threadId === target)) { toast('这位成员已离开群组'); return; }
        saveCurrentDraft();
        if (pageMember()) {
          if (desktopTabView()) selectDesktopGroupTab(target, { focusComposer: true });
          else root.KhMobileWorkbench?.goToMember?.(target);
        }
        state.groupTargets = new Set([target]);
        saveGroupView(currentGroup());
        renderStage();
        const field = paneComposer(memberDraftKey(g.id, target))?.querySelector('.wb-pane-input') || document.getElementById('wb-composer-input');
        if (field?.dataset.draftKey === memberDraftKey(g.id, target)) appendComposerText((field.value ? '\n' : '') + text, field);
        return;
      }
      if (action === 'toggle-topo') { toggleGroupTopology(); return; }
      if (action === 'topo-node') { showGroupMember(btn.dataset.id); return; }
      // Group-specific actions
      if (action === 'member-page') {
        state.composerPopover = null;
        root.KhMobileWorkbench.goToMember(btn.dataset.id, btn.classList.contains('m-page-edge'));
        renderComposerInlineBar();
        return;
      }
      if (action === 'group-mode') { setGroupLayout(btn.dataset.mode); return; }
      if (action === 'group-tab') { selectDesktopGroupTab(btn.dataset.id, { focusComposer: false }); return; }
      if (action === 'group-drawer') { toggleGroupDrawer(btn.dataset.drawer); return; }
      if (action === 'toggle-target') {
        const id = btn.dataset.target;
        const panel = btn.closest('.m-target-pop');
        const menuScroll = panel?.scrollTop;
        const keepFocus = document.activeElement === btn;
        const previousKey = draftKey();
        if (id === 'all') state.groupTargets.clear();
        else if (state.groupTargets.has(id)) state.groupTargets.delete(id);
        else state.groupTargets.add(id);
        const key = draftKey();
        const input = document.getElementById('wb-composer-input');
        if (previousKey.startsWith('group:') && key !== previousKey && input?.dataset.draftKey === previousKey) {
          const files = state.attachments.get(previousKey) || [];
          if (input.value || files.length) {
            if (readDraft(key) || state.attachments.get(key)?.length) {
              toast('已打开成员原有的草稿，取消勾选成员可回到刚写的内容');
            } else {
              writeDraft(key, input.value);
              if (files.length) {
                state.attachments.set(key, files);
                state.attachments.delete(previousKey);
              }
              // renderStage saves the outgoing editor before showing the destination.
              input.value = '';
              writeDraft(previousKey, '');
            }
          }
        }
        renderStage();
        if (panel) {
          const nextPanel = document.querySelector('.m-target-pop');
          if (nextPanel) {
            nextPanel.scrollTop = menuScroll;
            if (keepFocus) nextPanel.querySelector(`[data-target="${CSS.escape(id)}"]`)?.focus({preventScroll:true});
          }
        }
        return;
      }
      if (action === 'save-brief') {
        const g = currentGroup();
        if (!g || btn.disabled) return;
        const goal = document.getElementById('wb-brief-goal')?.value.trim() || '';
        const brief = document.getElementById('wb-brief-text')?.value.trim() || '';
        btn.disabled = true;
        try {
          const updated = await wbApi('PATCH', `/workbench/groups/${encodeURIComponent(g.id)}`, { goal, brief });
          const idx = state.groups.findIndex((x) => x.id === g.id);
          if (idx >= 0) state.groups[idx] = updated;
          const notes = state.groupNotes.get(g.id);
          if (notes?.['wb-brief-goal']?.trim() === goal) delete notes['wb-brief-goal'];
          if (notes?.['wb-brief-text']?.trim() === brief) delete notes['wb-brief-text'];
          toast('群共享简报已保存');
          renderStage();
        } catch (err) {
          toast(`保存简报失败：${err?.message || err}`);
        } finally {
          btn.disabled = false;
        }
        return;
      }
      if (action === 'add-decision' || action === 'del-decision') {
        const g = currentGroup();
        if (!g || btn.disabled) return;
        const list = [...(g.decisions || [])];
        let decisionChange;
        const val = document.getElementById('wb-decision-input')?.value.trim();
        if (action === 'add-decision') {
          if (!val) return;
          if (list.includes(val) || list.length >= 20) { toast(list.includes(val) ? '已记录这条决定' : '群决定最多 20 条'); return; }
          list.push(val);
          decisionChange = { action: 'add', value: val };
        } else {
          const index = Number(btn.dataset.idx);
          if (!Number.isInteger(index) || index < 0 || index >= list.length) return;
          decisionChange = { action: 'delete', value: list[index], index };
          list.splice(index, 1);
        }
        btn.disabled = true;
        try {
          const updated = await wbApi('PATCH', `/workbench/groups/${encodeURIComponent(g.id)}`, { decisions: list, decisionChange });
          const notes = state.groupNotes.get(g.id);
          if (action === 'add-decision' && notes?.['wb-decision-input']?.trim() === val) delete notes['wb-decision-input'];
          const idx = state.groups.findIndex((x) => x.id === g.id);
          if (idx >= 0) state.groups[idx] = updated;
          renderStage();
        } catch (err) {
          toast(`更新群决定失败：${err?.message || err}`);
        } finally {
          btn.disabled = false;
        }
        return;
      }
      if (action === 'add-relay-rule' || action === 'toggle-relay-rule' || action === 'delete-relay-rule') {
        const g = currentGroup();
        if (!g || btn.disabled) return;
        let relays = [...(g.relays || [])];
        let relayChange;
        const ruleInput = document.getElementById('wb-rly-tpl');
        const originalInstruction = ruleInput?.value;
        if (action === 'add-relay-rule') {
          const fromThreadId = document.getElementById('wb-rly-from')?.value;
          const toThreadId = document.getElementById('wb-rly-to')?.value;
          const promptTemplate = originalInstruction?.trim() || '';
          if (!fromThreadId || !toThreadId || fromThreadId === toThreadId) { toast('请选择两位不同的成员'); return; }
          const rule = { id: 'rly-' + crypto.randomUUID(), fromThreadId, toThreadId, promptTemplate, enabled: true };
          relays.push(rule);
          relayChange = { action: 'add', rule };
        } else if (action === 'toggle-relay-rule') {
          const rule = relays.find(r => r.id === btn.dataset.rid);
          if (!rule) return;
          relayChange = { action: 'set', id: rule.id, enabled: !rule.enabled };
          relays = relays.map(r => r === rule ? { ...r, enabled: relayChange.enabled } : r);
        } else {
          relayChange = { action: 'delete', id: btn.dataset.rid };
          relays = relays.filter((r) => r.id !== btn.dataset.rid);
        }
        btn.disabled = true;
        try {
          const updated = await wbApi('PATCH', `/workbench/groups/${encodeURIComponent(g.id)}`, { relays, relayChange });
          if (action === 'add-relay-rule' && ruleInput?.isConnected && ruleInput.value === originalInstruction) ruleInput.value = '';
          const idx = state.groups.findIndex((x) => x.id === g.id);
          if (idx >= 0) state.groups[idx] = updated;
          toast('接力规则已更新');
          renderStage();
        } catch (err) {
          toast(`更新接力规则失败：${err?.message || err}`);
        } finally {
          btn.disabled = false;
        }
        return;
      }
      if (action === 'relay-resolve') {
        const g = currentGroup();
        if (!g) return;
        const approve = btn.dataset.approve === '1';
        const sugId = btn.dataset.sugId;
        const instruction = document.getElementById(`wb-relay-inst-${sugId}`)?.value;
        const card = (g.pendingRelays || []).find((x) => x.id === sugId);
        const items = card?.type === 'dispatch'
          ? card.items.map((it, i) => ({ ...it, text: document.getElementById(`wb-disptxt-${sugId}-${i}`)?.value ?? it.text, skip: !document.getElementById(`wb-dispchk-${sugId}-${i}`)?.checked }))
          : undefined;
        try {
          if (approve) {
            const deployIds = card?.type === 'dispatch'
              ? (items || []).filter((it) => !it.skip && it.toThreadId).map((it) => it.toThreadId)
              : (card?.toThreadId ? [card.toThreadId] : []);
            if (deployIds.length) launchTaskDeployOrbs(g, deployIds, btn);
          }
          const result = await wbApi('POST', `/workbench/groups/${encodeURIComponent(g.id)}/relays/${encodeURIComponent(sugId)}`, { approve, instruction, items, askSummary: btn.dataset.askSummary === '1' });
          if (result?.minimizedForeground) focusSelfSoon();
          if (approve) toast(deliveryNotice(result, btn.dataset.askSummary === '1' ? '已请对方先写交接摘要，写好后会弹出卡片' : '已发送'));
          else toast('已忽略此条接力建议');
          await loadGroupTimeline(g.id, { keepScroll: false });
          renderRail();
          renderStage();
        } catch (err) { toast(String(err)); }
        return;
      }
      if (action === 'direct-handoff') {
        const gid = btn.dataset.groupId;
        const targetId = btn.dataset.targetId;
        try {
          const grp = state.groups.find((x) => x.id === gid) || currentGroup();
          if (grp && targetId) launchTaskDeployOrbs(grp, [targetId], btn);
          const result = await wbApi('POST', `/workbench/groups/${encodeURIComponent(gid)}/send`, {
            targetThreadIds: [targetId],
            text: '',
            includeBrief: state.groupIncludeBrief,
            handoffFrom: { role: btn.dataset.fromRole, backend: btn.dataset.fromBackend, threadId: btn.dataset.fromThread || null, text: decodeURIComponent(btn.dataset.text || '') },
          });
          if (result?.minimizedForeground) focusSelfSoon();
          toast(deliveryNotice(result, '已一键转交给目标成员'));
          await loadGroupTimeline(gid, { keepScroll: false });
          renderStageBody();
        } catch (err) { toast(`转交失败：${err}`); }
        return;
      }
      if (action === 'promote-group') {
        const g = currentGroup();
        if (!g || btn.disabled) return;
        btn.disabled = true;
        try {
          const updated = await wbApi('PATCH', `/workbench/groups/${encodeURIComponent(g.id)}`, { kind: 'group' });
          const idx = state.groups.findIndex((x) => x.id === g.id);
          if (idx >= 0) state.groups[idx] = updated;
          state.groupViewMode = 'timeline';
          toast('已升级为跨 Agent 协作群组');
          renderRail();
          renderStage();
        } catch (err) {
          toast(`升级群组失败：${err?.message || err}`);
        } finally {
          btn.disabled = false;
        }
        return;
      }
      if (action === 'delete-group') {
        const gid = btn.dataset.id;
        if (!await confirmAction('解散此协作群组？原会话记录将保留。', '解散群组')) return;
        state.modal = null; renderModal();
        try {
          await wbApi('DELETE', `/workbench/groups/${encodeURIComponent(gid)}`);
          state.groups = state.groups.filter((g) => g.id !== gid);
          state.groupNotes.delete(gid);
          if (state.selectedKind === 'group' && state.selectedId === gid) {
            state.groupData = null;
            state.groupHistory = null;
            state.threadData = null;
            if (isMobileWorkbench()) {
              state.selectedKind = null;
              state.selectedId = null;
              renderAll();
              root.KhMobileWorkbench?.showList?.();
            } else if (state.threads.length) {
              await selectThread(state.threads[0].id);
            } else {
              state.selectedKind = null;
              state.selectedId = null;
              renderAll();
            }
          } else {
            renderAll();
          }
          toast('群组已解散');
        } catch (err) { toast(String(err)); }
      }
    });
  }

  // WebView2 must not navigate away from the app when a file misses a composer.
  const dropTarget = (e) => e.target.closest?.('.wb-composer-wrap, #wb-form-new-task, .wb-pane-composer');
  document.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = dropTarget(e) ? 'copy' : 'none';
  });
  document.addEventListener('drop', (e) => {
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    e.preventDefault();
    const target = dropTarget(e);
    if (target) uploadFiles(files, target.id === 'wb-form-new-task' ? state.modal : null, target.dataset.draftKey);
  });


  // Global keyboard shortcuts (Ctrl+K palette, Escape close modal)
  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      ensureWorkbenchVisible();
      state.paletteQuery = '';
      state.paletteIndex = 0;
      state.modal = state.modal?.type === 'palette' ? null : { type: 'palette' };
      renderModal();
      return;
    }
    if (!state.active) return;
    if (e.key === 'Escape' && state.modal) {
      if (pendingNewTask && pendingNewTask === state.modal && !pendingNewTask.submitting) pendingNewTask = null;
      if (state.modal?.key && !state.modal.submitting) routeDrafts.delete(state.modal.key);
      state.modal = null;
      renderModal();
    } else if (e.key === 'Escape' && state.composerPopover) {
      closeComposerPopover();
    } else if (state.modal?.type === 'lightbox') {
      if (e.key === 'ArrowLeft' && state.modal.images?.length > 1) {
        e.preventDefault();
        state.modal.index = (state.modal.index - 1 + state.modal.images.length) % state.modal.images.length;
        state.modal.zoom = 1;
        renderModal();
      } else if (e.key === 'ArrowRight' && state.modal.images?.length > 1) {
        e.preventDefault();
        state.modal.index = (state.modal.index + 1) % state.modal.images.length;
        state.modal.zoom = 1;
        renderModal();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        state.modal.zoom = Math.min(4, Number((state.modal.zoom + 0.5).toFixed(2)));
        renderModal();
      } else if (e.key === '-') {
        e.preventDefault();
        state.modal.zoom = Math.max(0.5, Number((state.modal.zoom - 0.5).toFixed(2)));
        renderModal();
      } else if (e.key === '0') {
        e.preventDefault();
        state.modal.zoom = 1;
        renderModal();
      }
    }
  });

  function getContext() {
    const t = currentThread();
    const g = currentGroup();
    const cwd = t?.cwd || (g ? (state.groupData?.members || []).find((m) => m.cwd)?.cwd : '') || state.workspace || '';
    return {
      selectedKind: state.selectedKind,
      selectedId: state.selectedId,
      thread: t,
      group: g,
      cwd,
      threads: state.threads,
      groups: state.groups,
      loaded: state.loaded,
      backends: state.backends,
      ...attentionCounts(),
    };
  }

  function emitChromeContext() {
    try {
      root.KhMobileWorkbench?.popoverChanged?.();
      const ctx = getContext();
      root.dispatchEvent(new CustomEvent('kh-workbench-context', { detail: ctx }));
      if (typeof root.KhMobileWorkbench?.syncDetail === 'function') {
        const t = ctx.thread;
        const g = ctx.group;
        if (ctx.selectedKind === 'thread' && t) {
          const info = agentInfo(t.backend);
          root.KhMobileWorkbench.syncDetail({
            kind: 'thread',
            id: t.id,
            title: t.title || info.name,
            subtitle: info.short,
            backend: t.backend,
            codexDriver: t.backend === 'codex' && state.prefs.codexThreadModes ? effectiveDriver('codex', t.id) : null,
            model: state.threadSettings.get(t.id)?.current?.model || t.model || '',
            logo: info.logo,
            waiting: Boolean(t.hasApproval || t.hasQuestion || isWaitingStatus(t.status)),
            background: /background/i.test(t.status || ''),
            busy: isBusyStatus(t.status) || /compact/i.test(t.status || ''),
          });
        } else if (ctx.selectedKind === 'group' && g) {
          const members = state.groupData?.members || g.members || [];
          root.KhMobileWorkbench.syncDetail({
            kind: 'group',
            id: g.id,
            title: g.name || '协作群组',
            subtitle: `${members.length} 位成员`,
            mode: groupMode(g), viewMode: state.groupViewMode, emblem: groupEmblem(g, members),
            busy: members.some((m) => isBusyStatus(m.status)),
          });
        } else {
          root.KhMobileWorkbench.syncDetail(null);
        }
      }
    } catch { /* ignore */ }
  }

  async function refreshCurrent() {
    if (state.selectedKind === 'thread' && state.selectedId) {
      await loadThreadItems(state.selectedId, { keepScroll: true });
      renderStageBody();
    } else if (state.selectedKind === 'group' && state.selectedId) {
      await loadGroupTimeline(state.selectedId, { keepScroll: true });
      renderStage();
    } else {
      await loadBootstrap({ preserveSelection: true });
    }
    if (!isMobileWorkbench()) prepareDesktopHistory();
  }

  function openMemberEditor() {
    const group = currentGroup();
    if (group) { ensureWorkbenchVisible(); state.modal = { type: 'group-editor', group }; renderModal(); }
  }

  function toggleGroupDrawer(drawer) {
    state.groupDrawer = state.groupDrawer === drawer ? null : drawer;
    renderStage();
  }

  const activeRailWrites = new Set();
  function findRailRow(key) {
    const div = key.indexOf(':');
    const kind = key.slice(0, div), id = key.slice(div + 1);
    return kind === 'group' ? state.groups.find(g => g.id === id) :
      kind === 'thread' ? state.threads.find(t => t.id === id) : null;
  }

  async function writeRailAction(key, action, value) {
    const owner = railOwner(), token = JSON.stringify([owner, key]);
    if (activeRailWrites.has(token)) return false;
    const group = key.startsWith('group:'), row = findRailRow(key);
    if (!row && !(group && action === 'restore')) return false;
    const id = key.slice(key.indexOf(':') + 1);
    const pin = action === 'pin', rename = action === 'rename';
    const field = pin ? 'pinned' : rename ? 'name' : 'archived';
    activeRailWrites.add(token);
    if (pin && !group) { state.pendingPins.set(id, value); renderRail(); }
    try {
      if (group) {
        const updated = await wbApi('PATCH', '/workbench/groups/' + encodeURIComponent(id), {[field]: value});
        if (updated?.id !== id || updated[field] !== value) throw new Error(`${engineLabel()}未确认修改，请更新${updateTargetLabel()}后重试`);
        if (owner !== railOwner()) return false;
        const selected = state.selectedKind === 'group' && state.selectedId === id;
        const remaining = state.groups.filter(g => g.id !== id);
        applyGroupIndex(updated.archived ? remaining : [...remaining, updated]);
        if (selected && updated.archived) renderStage();
        else if (selected && rename) {
          if (state.groupData?.group) state.groupData.group.name = updated.name;
          renderStage();
        }
      } else {
        const args = {threadId:id, backend:row.backend, [field]:value};
        const receipt = await wbApi('POST', '/workbench/command', {action:'thread.' + action, threadId:id, args});
        const result = receipt?.result ?? receipt;
        if (result === false || result?.ok === false || result?.unsupported || result?.renamed === false ||
            (pin && result?.pinned !== value) || (action === 'archive' && result?.archived === false))
          throw new Error(result?.error || result?.reason || '智能体未确认这项修改');
        if (owner !== railOwner()) return false;
        const current = findRailRow(key);
        if (pin && current) { current.pinned = value; if (Number.isFinite(result.pinOrder)) current.pinOrder = result.pinOrder; }
        if (rename && current) { current.title = value; if (current.id === state.selectedId) renderStageHeaderOnly(); }
        if (action === 'archive') {
          state.createdThreads.delete(id);
          state.threads = state.threads.filter(t => t.id !== id);
          if (state.selectedKind === 'thread' && state.selectedId === id) {
            saveCurrentDraft(); threadViewGeneration++; state.selectedKind = null; state.selectedId = null;
            root.KhMobileWorkbench?.showList(); renderStage();
          }
        }
      }
      return true;
    } catch (error) { if (owner === railOwner()) toast(String(error?.message || error)); return false; }
    finally {
      activeRailWrites.delete(token);
      if (owner === railOwner()) {
        if (pin && !group) state.pendingPins.delete(id);
        renderRail();
      }
    }
  }
  async function railAction(key, verb) {
    const row = findRailRow(key);
    if (!row || !['pin','archive','rename'].includes(verb)) return false;
    const group = key.startsWith('group:'), title = (group ? row.name : row.title) || '';
    if (group && !state.groupListActions && verb !== 'rename') { toast(`请先更新${updateTargetLabel()}，再管理群组列表`); return false; }
    if (verb === 'rename') {
      state.modal = {type:'rename-row', key, title, group, owner:railOwner()}; renderModal(); return true;
    }
    if (verb === 'pin') return writeRailAction(key, verb, !row.pinned);
    const owner = railOwner();
    if (!await confirmAction(`确定归档${group ? '协作群' : '会话'}「${title}」吗？`, '归档') || owner !== railOwner()) return false;
    return writeRailAction(key, verb, true);
  }

  async function showArchivedGroups() {
    const owner = railOwner();
    try {
      const result = await wbApi('GET', '/workbench/groups?archived=1');
      if (owner !== railOwner()) return;
      const groups = (result?.groups || []).filter(g => g.archived);
      if (!groups.length) { toast('暂无已归档的协作群'); return; }
      const i = await chooseAction('恢复已归档的协作群', groups.map(g => g.name));
      if (groups[i] && owner === railOwner()) await writeRailAction('group:' + groups[i].id, 'restore', false);
    } catch (error) { toast(String(error?.message || error)); }
  }

  function triggerRowAction(action, id) {
    const verb = {'toggle-pin':'pin','archive-thread':'archive','rename-thread':'rename'}[action];
    if (verb) { void railAction('thread:' + id, verb); return; }
    if (action === 'toggle-mute') { void toggleThreadMute(id); return; }
    const row = document.querySelector(`.wb-thread-row[data-id="${CSS.escape(id)}"]`);
    if (action === 'open-fork') { openRoutingDialog('fork', id); return; }
    if (action === 'add-to-group') {
      state.modal = { type: 'group-editor', group: currentGroup() || null, preselectThreadId: id };
      renderModal();
      return;
    }
    const targetBtn = row?.querySelector(`.wb-row-actions [data-action="${CSS.escape(action)}"]`);
    if (targetBtn) targetBtn.click();
  }

  function appendComposerText(snippet, input = document.getElementById('wb-composer-input') ||
    document.querySelector('.wb-member-window.pane-front .wb-pane-input') ||
    document.querySelector(`.wb-pane-composer[data-thread-id="${CSS.escape(state.mobilePageId || '')}"] .wb-pane-input`) ||
    document.querySelector('.wb-pane-input')) {
    if (!input || !snippet) return false;
    const cur = input.value || '';
    const sep = cur && !/\s$/.test(cur) && !/^\s/.test(snippet) ? ' ' : '';
    input.value = cur + sep + snippet;
    if (input.dataset.draftKey) writeDraft(input.dataset.draftKey, input.value);
    resizeComposerInput(input);
    if (input.matches('.wb-pane-input')) syncPaneSendButton(input.closest('.wb-pane-composer'));
    input.focus();
    return true;
  }

  function closeComposerPopover() {
    if (!state.composerPopover) return false;
    const pop = state.composerPopover;
    state.composerPopover = null;
    renderComposerInlineBar();
    if (isMobileWorkbench()) document.querySelector(`#wb-composer-bar [data-pop="${pop}"]`)?.focus({preventScroll:true});
    return true;
  }

  function setActive(on) {
    const wasActive = state.active;
    state.active = Boolean(on);
    if (!state.active) resetMemberActivity();
    if (state.active) {
      if (!state.loaded) {
        if (isMobileWorkbench()) renderAll();
        previewGroupList();
        loadBootstrap({ preserveSelection: false });
      }
      else {
        renderAll();
        scheduleRailRefresh();
        if (!wasActive && !isMobileWorkbench()) scheduleDetailRefresh(true, true);
      }
    }
  }

  function detailVisibilityChanged() {
    if (!groupDetailVisible()) resetMemberActivity();
    scheduleLatestAnchors();
    if (railRefreshDeferred && !mobileRailHidden()) { railRefreshDeferred = false; scheduleRailRefresh(); }
  }
  document.addEventListener('scroll', e => { if (e.target.id === 'wb-rail-scroll') scheduleHeadWarming(); }, { capture: true, passive: true });
  function resumeDesktopReader() {
    if (state.active && state.loaded && state.selectedId && !document.hidden && !isMobileWorkbench()) {
      scheduleDetailRefresh(true, true); scheduleRailRefresh();
    }
  }
  document.addEventListener('visibilitychange', () => {
    detailVisibilityChanged();
    resumeDesktopReader();
  });
  root.addEventListener('focus', resumeDesktopReader);

  // Desktop-only native lifecycle events pushed from Rust:
  // 1) `engine-ready`: embedded engine just came online -> cancel backoff and load immediately.
  // 2) `focus-thread`: user clicked a native Windows Toast notification -> jump straight to that conversation.
  if (!isMobileWorkbench() && root.__TAURI__?.event?.listen) {
    root.__TAURI__.event.listen('engine-ready', () => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (reconnectWake) reconnectWake();
      if (state.active && (!state.loaded || state.loadingError)) {
        loadBootstrap({ preserveSelection: true, syncSelected: true });
      } else if (state.active && state.loaded) {
        if ((state.selectedKind === 'thread' || state.selectedKind === 'group') && state.selectedId) {
          scheduleDetailRefresh(true, true);
        }
        scheduleRailRefresh();
      }
    }).catch(() => {});

    const focusThreadById = async (threadId) => {
      const id = String(threadId || '').trim();
      if (!id) return;
      ensureWorkbenchVisible();
      if (!state.loaded) await loadBootstrap({ preserveSelection: true });
      if (state.threads.some((t) => t.id === id)) {
        await selectThread(id);
        return;
      }
      const owningGroup = state.groups.find((g) => (g.members || []).some((m) => m.threadId === id));
      if (owningGroup) {
        await selectGroup(owningGroup.id);
        return;
      }
      await loadBootstrap({ preserveSelection: true });
      if (state.threads.some((t) => t.id === id)) await selectThread(id);
    };

    root.__TAURI__.event.listen('focus-thread', (event) => {
      void focusThreadById(event?.payload?.threadId);
    }).catch(() => {});

    // Cold-start protocol launch (e.g. clicking a Windows Toast while UI was closed).
    invoke('take_pending_focus_thread').then((threadId) => {
      if (threadId) void focusThreadById(threadId);
    }).catch(() => {});
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountDesktopGeneralSettings, { once: true });
    else mountDesktopGeneralSettings();
    if (typeof setInterval === 'function') {
      setInterval(() => {
        if (document.hidden || !state.active) return;
        const g = currentGroup();
        if (g && isTopologyVisible(g)) updateTopology(g);
      }, 30000);
    }
  }

  root.KhWorkbench = {
    acceptUsageFooters(revision, footers) {
      if (revision !== usageRevision || !state.active) return;
      mobileFooters = footers;
      renderStageBody();
    },
    setActive, detailVisibilityChanged,
    setHideGroupedThreads,
    getHideGroupedThreads: () => Boolean(state.hideGroupedThreads),
    isThreadMuted,
    setThreadMuted,
    toggleThreadMute,
    setFinishedThreads,
    setMutedThreads: (ids) => {
      applyMutedThreadsSnapshot(ids, { persist: true, notifyNative: false });
      renderRail();
      renderStageHeaderOnly();
      if (isMobileWorkbench() && state.selectedKind === 'thread' && state.selectedId) {
        root.KhMobileWorkbench?.syncDetailMuted?.(state.selectedId, isThreadMuted(state.selectedId));
      }
    },
    reload: () => loadBootstrap({ preserveSelection: true }),
    reloadIndex: () => loadBootstrap({ indexOnly: true }),
    refreshCurrent,
    railAction, moveRailRow, triggerRowAction, openMemberEditor, toggleGroupDrawer, setGroupLayout, layoutSwitchMarkup, toggleGroupTopology, openCollabDoc, chooseThreadPermission, chooseCodexDriver, refreshRail: renderRail,
    appendComposerText,
    openDesktopContextMenu,
    copyToClipboard,
    closeComposerPopover,
    exportGroup: exportCurrentGroup,
    openCreation,
    openGroupImport: () => openCreation('open-group-plan'),
    /** Draws everything again, e.g. after the phone switched themes. */
    restyle() {
      const stage = document.getElementById('wb-stage');
      if (stage) { stage.innerHTML = ''; delete stage.dataset.groupId; delete stage.dataset.threadId; }
      // Cached groups can already be visible while bootstrap is still loading.
      if (state.active) renderAll();
    },
    getContext,
    api: wbApi,
    renderImageGallery,
    hydrateVisibleImages,
    openGallery(button) {
      const grid = button.closest('[data-img-group]');
      if (!grid) return;
      const images = JSON.parse(decodeURIComponent(grid.dataset.imgGroup || '[]'));
      const index = Number(button.dataset.imgIndex) || 0;
      if (root.KhChrome?.openImageGallery) {
        root.KhChrome.openImageGallery(images, index, image =>
          state.imageCache.get(image.key)?.status === 'ready'
            ? state.imageCache.get(image.key) : ensureImageLoaded(image.threadId, image.ref, image.key));
        return;
      }
      state.modal = { type: 'lightbox', images, index, zoom: 1 };
      renderModal();
    },
    agentInfo,
    agentLogo,
    selectThread,
    openPalette: () => {
      ensureWorkbenchVisible();
      state.paletteQuery = '';
      state.paletteIndex = 0;
      state.modal = { type: 'palette' };
      renderModal();
    },
  };
})(typeof window === 'undefined' ? globalThis : window);
