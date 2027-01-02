/* khLink Desktop Workspace Chrome (Pro Edition):
   - Frameless integrated titlebar (drag, minimize/maximize/close, sidebar toggle, help)
   - Codex-style leftmost icon rail (Home / Phone Remote / Token Usage / Status / Account)
   - Live Agent remaining quotas (5h + weekly) with rich floating detail popover
   - Deeply upgraded T3 Code drawers:
     1. Browser (responsive viewport Desktop/Tablet/Mobile + zoom + history)
     2. Terminal (persistent interactive PowerShell per conversation)
     3. Files & Code Viewer (collapsible folder tree + multi-tabs + line numbers + syntax highlighting + target line highlight + Markdown/Image preview)
     4. Git Diff Reviewer (Unified & Split side-by-side + staged/unstaged filter + untracked files + dual line numbers + review handoff)
     5. Side Chat (live auto-refresh + Markdown/steps + handoff to main + swap)
*/
(function (root) {
  'use strict';

  const invoke = (cmd, args) => root.__TAURI__?.core?.invoke(cmd, args);
  const $ = (id) => document.getElementById(id);

  const AGENT_META = {
    antigravity: { name: '反重力', logo: 'brand/agent_antigravity.png' },
    claude: { name: 'Claude Code', logo: 'brand/agent_claude.png' },
    codex: { name: 'Codex', logo: 'brand/agent_codex.png' },
    dsh: { name: 'DeepSeek', logo: 'brand/agent_dsh.png' },
    pi: { name: 'Pi', logo: 'brand/agent_pi.png' },
    hermes: { name: 'Hermes', logo: 'brand/agent_hermes.png' },
  };

  const RIGHT_STATE_KEYS = [
    'rightTool',
    'browserUrl', 'browserHistory', 'browserIdx', 'browserViewport', 'browserZoom',
    'filesQuery', 'filesData', 'filesLoading', 'filesRequest', 'expandedDirs', 'treeHidden', 'openTabs', 'activeTabKey',
    'diffData', 'diffLoading', 'diffRequest', 'diffFilter', 'diffMode', 'selectedDiffFile',
    'sideThreadId', 'sideRequest', 'sideItemsId', 'sideItems', 'sideStream', 'sideError',
    'sideComposing', 'sideLoading', 'sideSending', 'sideStopping', 'sideDrafts', 'sidePending',
  ];

  function createRightDrawerState() {
    return {
      rightTool: null, // 'browser' | 'files' | 'diff' | 'sidechat' | null
      // Browser
      browserUrl: localStorage.getItem('khlink.browserUrl') || 'http://localhost:3000',
      browserHistory: [],
      browserIdx: -1,
      browserViewport: 'desktop', // 'desktop' | 'tablet' | 'mobile'
      browserZoom: 1,
      // Files & Multi-tab Code Viewer
      filesQuery: '',
      filesData: null,
      filesLoading: false,
      filesRequest: 0,
      expandedDirs: new Set(),
      treeHidden: false,
      openTabs: [], // [{ key, path, fullPath, ext, size, content, isImage, imageDataUrl, binary, truncated, lineCount, lineStart, lineEnd, mdPreview, loading, error }]
      activeTabKey: null,
      // Diff
      diffData: null,
      diffLoading: false,
      diffRequest: 0,
      diffFilter: 'all', // 'all' | 'unstaged' | 'staged'
      diffMode: 'unified', // 'unified' | 'split'
      selectedDiffFile: null,
      // Side Chat
      sideThreadId: null,
      sideRequest: 0,
      sideItemsId: null,
      sideItems: [],
      sideStream: null,
      sideError: '',
      sideComposing: false,
      sideLoading: false,
      sideSending: new Set(),
      sideStopping: new Set(),
      sideDrafts: new Map(),
      sidePending: new Map(),
    };
  }

  const scopeStates = new Map();
  let currentScopeKey = null;

  const MD_READER_THEMES = [
    { id: 'wechat', label: '科技蓝' },
    { id: 'paper', label: '素白' },
    { id: 'warm', label: '暖纸' },
    { id: 'night', label: '夜间' },
    { id: 'follow', label: '跟随应用' },
  ];

  function loadMdReaderTheme() {
    try {
      const saved = localStorage.getItem('khlink.mdReaderTheme');
      if (MD_READER_THEMES.some((item) => item.id === saved)) return saved;
    } catch {}
    return 'wechat';
  }

  const state = {
    sidebarCollapsed: localStorage.getItem('khlink.sidebarCollapsed') === '1',
    mdReaderTheme: loadMdReaderTheme(),
    cwd: '',
    threads: [],
    backends: [],
    // Quotas + Popover
    quotaData: null,
    openQuotaId: null,
    quotaAnchorRect: null,
    quotaTimer: null,
    usagePopoverOpen: false,
    diffPollTimer: null,
    ...createRightDrawerState(),
  };

  function contextScopeKey(ctx) {
    if (ctx?.selectedKind && ctx?.selectedId) return `${ctx.selectedKind}:${ctx.selectedId}`;
    return '__none__';
  }

  function ensureCurrentScope() {
    if (currentScopeKey) return currentScopeKey;
    const ctx = root.KhWorkbench?.getContext?.();
    if (ctx?.selectedKind && ctx?.selectedId) currentScopeKey = `${ctx.selectedKind}:${ctx.selectedId}`;
    return currentScopeKey || '__none__';
  }

  function snapshotRightDrawerState() {
    const snap = {};
    for (const key of RIGHT_STATE_KEYS) snap[key] = state[key];
    return snap;
  }

  function applyRightDrawerState(snap) {
    for (const key of RIGHT_STATE_KEYS) state[key] = snap[key];
  }

  function switchRightDrawerScope(nextKey) {
    if (currentScopeKey === null) {
      currentScopeKey = nextKey;
      scopeStates.set(nextKey, snapshotRightDrawerState());
      return false;
    }
    if (currentScopeKey === nextKey) return false;
    previewResize?.disconnect();
    documentImageObserver?.disconnect?.();
    const host = $('chrome-side-content');
    host?.querySelector('.cd-html-preview, .cd-media-resource')?.remove();
    state.sideComposing = false;
    scopeStates.set(currentScopeKey, snapshotRightDrawerState());
    // Evict oldest background scopes beyond 8 so hidden HTML/media preview
    // sessions cannot silently exhaust the 24-session local server cap.
    const MAX_SCOPES = 8;
    for (const [k, snap] of [...scopeStates]) {
      if (scopeStates.size <= MAX_SCOPES) break;
      if (k === currentScopeKey || k === nextKey) continue;
      for (const tab of snap.openTabs || []) closeFilePreview(tab);
      if (Array.isArray(snap.openTabs)) snap.openTabs.length = 0;
      scopeStates.delete(k);
    }

    const nextSnap = scopeStates.get(nextKey) || createRightDrawerState();
    scopeStates.delete(nextKey);
    scopeStates.set(nextKey, nextSnap);
    applyRightDrawerState(nextSnap);
    currentScopeKey = nextKey;

    const drawer = $('chrome-side-drawer');
    if (drawer) drawer.classList.toggle('hidden', !state.rightTool);
    syncToolButtons();
    if (!state.rightTool) {
      if (host) host.innerHTML = '';
    } else if (state.rightTool === 'browser') {
      renderBrowserDrawer();
    } else if (state.rightTool === 'files') {
      if (!state.filesData) loadAndRenderFiles();
      else renderFilesDrawer();
    } else if (state.rightTool === 'diff') {
      loadAndRenderDiff();
    } else if (state.rightTool === 'sidechat') {
      loadAndRenderSideChat();
    }
    updateDiffBadge(state.diffData?.isRepo ? (state.diffData.files?.length || 0) : 0);
    return true;
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function formatBytes(n) {
    const v = Number(n) || 0;
    if (v >= 1048576) return `${(v / 1048576).toFixed(1)} MB`;
    if (v >= 1024) return `${(v / 1024).toFixed(1)} KB`;
    return `${v} B`;
  }

  function formatCompact(n) {
    const v = Math.max(0, Math.round(Number(n) || 0));
    if (v >= 1e8) return (v / 1e8).toFixed(v >= 1e9 ? 1 : 2) + ' 亿';
    if (v >= 1e4) return (v / 1e4).toFixed(v >= 1e6 ? 0 : 1) + ' 万';
    return v.toLocaleString('zh-CN');
  }

  function formatResetDetailed(ts) {
    if (!ts) return '重置时间未提供';
    const d = ts - Date.now();
    const dt = new Date(ts);
    const pad = (x) => String(x).padStart(2, '0');
    const clock = `${dt.getMonth() + 1}/${dt.getDate()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
    if (d <= 0) return `即将重置 · ${clock}`;
    const mins = Math.round(d / 60000);
    if (mins < 60) return `${mins} 分钟后重置 · ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
    const hours = Math.floor(mins / 60), rem = mins % 60;
    if (hours < 24) return `${hours}h${rem ? `${rem}m` : ''} 后重置 · ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
    const days = Math.floor(hours / 24), rh = hours % 24;
    return `${days}天${rh ? `${rh}h` : ''} 后重置 · ${clock}`;
  }

  function remPercent(w) {
    if (!w) return null;
    if (w.remainingPercent != null) return Math.max(0, Math.min(100, Math.round(w.remainingPercent)));
    if (w.used != null) return Math.max(0, Math.min(100, Math.round(100 - w.used)));
    return null;
  }

  function sevClass(pct) {
    if (pct == null) return 'is-muted';
    if (pct < 15) return 'is-low';
    if (pct < 35) return 'is-warn';
    return 'is-ok';
  }

  function activeCwd() {
    const ctx = root.KhWorkbench?.getContext?.();
    return ctx?.cwd ?? state.cwd;
  }

  function inlineFileTarget(link) {
    const tab = link.closest('.cd-md-preview') && state.openTabs.find(item => item.key === state.activeTabKey);
    let path = link.dataset.openPath;
    if (tab && link.matches('.wb-file-link') && !/^(?:[A-Za-z]:|[\\/])/.test(path)) {
      path = tab.path.replace(/[^/]+$/, '') + path;
    }
    return {
      path,
      cwd: tab?.cwd ?? link.closest('[data-source-cwd]')?.dataset.sourceCwd ?? activeCwd(),
      lineStart: Number(link.dataset.lineStart) || 0,
      lineEnd: Number(link.dataset.lineEnd) || 0,
    };
  }

  function linkMenu(event, fromKeyboard) {
    const anchorEl = event.target.closest?.('[data-open-path], .cd-file-row[data-path], .cd-file-tab-name, [data-action="open-folder"][data-path], a[data-external-url]');
    const openMenu = root.KhWorkbench?.openDesktopContextMenu;
    if (!anchorEl || !openMenu) return;
    const url = anchorEl.dataset.externalUrl;
    let file;
    if (url) {
      if (!/^https?:\/\//i.test(url)) return;
    } else if (anchorEl.hasAttribute('data-open-path')) {
      file = inlineFileTarget(anchorEl);
    } else if (anchorEl.matches('.cd-file-tab-name')) {
      const tab = state.openTabs.find(item => item.key === anchorEl.dataset.key);
      if (tab) file = { path: tab.path, cwd: tab.cwd, lineStart: tab.lineStart, lineEnd: tab.lineEnd };
    } else {
      file = { path: anchorEl.dataset.path, cwd: anchorEl.closest('[data-source-cwd]')?.dataset.sourceCwd ?? activeCwd() };
    }
    if (!url && !file?.path) return;

    event.preventDefault();
    event.stopPropagation();
    const rect = anchorEl.getBoundingClientRect();
    const keyboard = fromKeyboard || (!event.clientX && !event.clientY);
    const placement = { x: keyboard ? rect.left : event.clientX, y: keyboard ? rect.bottom : event.clientY, anchorEl, fileActions: true };
    const showError = error => root.toast?.(String(error?.message || error));
    const copy = (label, value, dividerBefore = false) => ({
      label, icon: 'copy', dividerBefore,
      onSelect: () => root.KhWorkbench.copyToClipboard(value).then(() => root.toast?.('已复制到剪贴板')).catch(showError),
    });
    if (url) {
      openMenu({ ...placement, title: anchorEl.hostname || '网页链接', subtitle: url, items: [
        { label: '用默认浏览器打开', icon: 'openExternal', onSelect: () => invoke('workbench_open_url', { url }).catch(showError) },
        copy('复制链接地址', url, true),
      ] });
      return;
    }
    const { path, cwd } = file;
    const title = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
    const original = copy('复制链接中的路径', path);
    const update = openMenu({
      ...placement, title, subtitle: path,
      items: [{ label: '正在检查文件…', disabled: true, icon: 'file' }, original],
    });
    const action = (label, icon, kind) => ({
      label, icon, onSelect: () => invoke('workbench_open_path', { path, cwd, kind }).catch(showError),
    });
    invoke('workbench_file_info', { path, cwd }).then(info => {
      if (!info?.fullPath) throw new Error('无法获取文件路径');
      const items = info.isDir ? [
        action('打开文件夹', 'folder', 'default-app'),
        action('在上一级文件夹中定位', 'openExternal', 'reveal'),
      ] : [
        { label: '在 khLink 中查看', icon: 'file', onSelect: () => openFileInViewer(path, { ...file, collapseTree: true }) },
        action('用默认应用打开', 'openExternal', 'default-app'),
        action('选择其他应用…', 'sliders', 'open-with'),
        action('在所在文件夹中定位', 'folder', 'reveal'),
      ];
      items.push(copy('复制完整路径', info.fullPath, true));
      if (info.relativePath) items.push(copy('复制项目相对路径', info.relativePath));
      update?.(items, info.fullPath);
    }).catch(error => update?.([original], String(error?.message || error)));
  }

  function insertIntoMainComposer(text) {
    const box = document.getElementById('wb-composer-input');
    if (!box) return false;
    const prefix = box.value && !box.value.endsWith('\n') ? `${box.value}\n` : box.value;
    box.value = `${prefix}${text}`;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.focus();
    return true;
  }

  // ---- Sidebar Collapse ----
  function applySidebarState() {
    document.body.classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
    const btn = $('chrome-toggle-sidebar');
    if (btn) btn.setAttribute('aria-pressed', String(!state.sidebarCollapsed));
    try { localStorage.setItem('khlink.sidebarCollapsed', state.sidebarCollapsed ? '1' : '0'); } catch {}
  }

  function toggleSidebar(force) {
    state.sidebarCollapsed = typeof force === 'boolean' ? force : !state.sidebarCollapsed;
    applySidebarState();
  }

  // ---- Frameless Window Controls ----
  async function winAction(action) {
    try {
      const res = await invoke('workbench_window_action', { action });
      if (action === 'toggle_maximize' || action === 'is_maximized') {
        updateMaxButton(Boolean(res?.maximized));
      }
    } catch {
      const win = root.__TAURI__?.window?.getCurrentWindow?.();
      if (!win) return;
      if (action === 'minimize') win.minimize?.();
      else if (action === 'toggle_maximize') win.toggleMaximize?.();
      else if (action === 'close') (win.hide ? win.hide() : win.close?.());
      else if (action === 'start_dragging') win.startDragging?.();
    }
  }

  function updateMaxButton(maximized) {
    const btn = $('win-max-btn');
    if (!btn) return;
    btn.title = maximized ? '还原窗口' : '最大化';
    btn.innerHTML = maximized
      ? '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2" y="3.5" width="6.5" height="6.5" rx="0.8"/><path d="M3.8 3.5V2.2h6v6H8.5"/></svg>'
      : '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1"/></svg>';
  }

  // ---- Live Agent Quotas (5h + Weekly) & Floating Detail Popover ----
  async function refreshQuotas(forceScan = false) {
    try {
      const d = await invoke('token_dashboard', {
        range: 'today',
        tzOffsetMin: -new Date().getTimezoneOffset(),
        refresh: forceScan,
      });
      state.quotaData = d;
      renderTitlebarQuotas();
      if (state.openQuotaId) renderQuotaPopover();
    } catch { /* wait until ready */ }
  }

  function buildQuotaSummaries() {
    const d = state.quotaData;
    const q = d?.quotas || {};
    const running = new Set(d?.live?.running || []);
    const installedSet = new Set((state.backends || []).filter((b) => b.installed).map((b) => b.id));
    const hasInstalledInfo = installedSet.size > 0;
    const isPresent = (id) => !hasInstalledInfo || installedSet.has(id) || running.has(id);
    const list = [];

    if (q.antigravity?.groups?.length && isPresent('antigravity')) {
      const groups = q.antigravity.groups.map((g) => ({
        name: g.name || g.label || '模型组',
        h5: g.fiveHour ? remPercent(g.fiveHour) : (g.remainingPercent == null ? null : Math.round(g.remainingPercent)),
        h5Reset: g.fiveHour?.resetsAt || g.resetsAt || null,
        d7: g.sevenDay ? remPercent(g.sevenDay) : null,
        d7Reset: g.sevenDay?.resetsAt || null,
      })).filter((x) => x.h5 != null || x.d7 != null);
      if (groups.length) {
        const h5Vals = groups.map((g) => g.h5).filter((v) => v != null);
        const d7Vals = groups.map((g) => g.d7).filter((v) => v != null);
        const minH5 = h5Vals.length ? Math.min(...h5Vals) : null;
        const minD7 = d7Vals.length ? Math.min(...d7Vals) : null;
        list.push({
          id: 'antigravity',
          h5: minH5,
          d7: minD7,
          groups,
          plan: q.antigravity.plan || '',
          live: running.has('antigravity'),
          observedAt: q.antigravity.observedAt || null,
        });
      }
    }

    if (q.claude && isPresent('claude')) {
      const h5 = remPercent(q.claude.fiveHour);
      const d7 = remPercent(q.claude.sevenDay);
      if (h5 != null || d7 != null) {
        list.push({
          id: 'claude',
          h5,
          h5Reset: q.claude.fiveHour?.resetsAt || null,
          d7,
          d7Reset: q.claude.sevenDay?.resetsAt || null,
          live: running.has('claude'),
          observedAt: q.claude.fiveHour?.observedAt || q.claude.sevenDay?.observedAt || q.claude.at || null,
        });
      }
    }

    if (q.codex && (q.codex.fiveHour || q.codex.sevenDay) && isPresent('codex')) {
      const h5 = remPercent(q.codex.fiveHour);
      const d7 = remPercent(q.codex.sevenDay);
      if (h5 != null || d7 != null) {
        list.push({
          id: 'codex',
          h5,
          h5Reset: q.codex.fiveHour?.resetsAt || null,
          d7,
          d7Reset: q.codex.sevenDay?.resetsAt || null,
          monthly: q.codex.sevenDay?.windowMinutes >= 28 * 1440,
          plan: q.codex.plan || '',
          live: running.has('codex'),
          observedAt: q.codex.fiveHour?.observedAt || q.codex.sevenDay?.observedAt || null,
        });
      }
    }

    if (q.dsh && q.dsh.balance != null && isPresent('dsh')) {
      list.push({
        id: 'dsh',
        balance: Number(q.dsh.balance),
        todayCost: q.dsh.today != null ? Number(q.dsh.today) : null,
        currency: q.dsh.currency === 'USD' ? '$' : '¥',
        live: running.has('dsh'),
      });
    }
    return list;
  }

  function renderTitlebarQuotas() {
    const host = $('chrome-quotas');
    if (!host) return;
    const list = buildQuotaSummaries();
    if (!list.length) {
      if (host.renderedHtml !== '') { host.innerHTML = ''; host.renderedHtml = ''; }
      return;
    }

    const html = list.map((p) => {
      const meta = AGENT_META[p.id] || { name: p.id, logo: '' };
      const openCls = state.openQuotaId === p.id ? 'is-open' : '';
      let content = '';
      if (p.id === 'dsh') {
        const cls = p.balance < 10 ? 'is-low' : 'is-ok';
        content = `<span class="tb-quota-val ${cls}">${esc(p.currency)}${p.balance.toFixed(1)}</span>`;
      } else {
        const primary = p.h5 != null ? p.h5 : p.d7;
        const primaryLabel = p.h5 != null ? `${p.h5}%` : `${p.monthly ? '月' : '周'}${p.d7}%`;
        const showWeek = p.h5 != null && p.d7 != null;
        content =
          `<span class="tb-quota-val ${sevClass(primary)}">${primaryLabel}</span>` +
          (showWeek ? `<span class="tb-quota-div">/</span><span class="tb-quota-wk ${sevClass(p.d7)}">${p.monthly ? '月' : '周'}${p.d7}%</span>` : '');
      }
      return (
        `<button type="button" class="tb-quota-pill ${openCls}" data-quota-id="${esc(p.id)}" title="点击查看 ${esc(meta.name)} 5小时/周额度、重置时间与今日用量">` +
          (p.live ? '<span class="tb-quota-live"></span>' : '') +
          `<img src="${meta.logo}" alt="">` +
          content +
        `</button>`
      );
    }).join('');
    if (host.renderedHtml !== html) {
      host.innerHTML = html;
      host.renderedHtml = html;
    }
  }

  function closeQuotaPopover() {
    state.openQuotaId = null;
    $('chrome-quota-pop')?.remove();
    renderTitlebarQuotas();
  }

  function mountUsageTrigger() {
    // Move total usage entry from left icon rail to the left of top-right quota buttons.
    $('nav-usage')?.classList.add('hidden');
    const quotasHost = $('chrome-quotas');
    if (!quotasHost || $('chrome-usage-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'chrome-usage-btn';
    btn.className = 'tb-quota-pill tb-usage-trigger';
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'usage-view');
    btn.title = '查看用量统计与全部智能体剩余额度合集';
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 20V11M10 20V4.5M15.5 20v-7M21 20H3"/></svg>' +
      '<span>用量统计</span>';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleUsagePopover();
    });
    quotasHost.insertAdjacentElement('beforebegin', btn);
  }

  function ensureUsageFloatingChrome(view) {
    if (!view) return;
    const toolbar = view.querySelector('.td-toolbar');
    if (toolbar && !view.querySelector('#td-float-heading')) {
      const heading = document.createElement('div');
      heading.id = 'td-float-heading';
      heading.className = 'td-float-heading';
      heading.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 20V11M10 20V4.5M15.5 20v-7M21 20H3"/></svg><span>用量与额度总览</span>';
      toolbar.insertBefore(heading, toolbar.firstChild);
    }
    const tools = view.querySelector('.td-tools');
    if (tools && !view.querySelector('#td-float-close')) {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.id = 'td-float-close';
      closeBtn.className = 'td-float-close';
      closeBtn.setAttribute('aria-label', '关闭用量统计悬浮窗');
      closeBtn.title = '关闭 (Esc)';
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', () => closeUsagePopover());
      tools.appendChild(closeBtn);
    }
  }

  function openUsagePopover() {
    const view = $('usage-view');
    if (!view) return;
    closeQuotaPopover();
    ensureUsageFloatingChrome(view);
    if (!$('chrome-usage-backdrop')) {
      const backdrop = document.createElement('div');
      backdrop.id = 'chrome-usage-backdrop';
      backdrop.className = 'chrome-usage-backdrop';
      backdrop.addEventListener('click', () => closeUsagePopover());
      document.body.appendChild(backdrop);
    }
    state.usagePopoverOpen = true;
    view.classList.remove('hidden');
    view.classList.add('td-floating-open');
    view.setAttribute('role', 'dialog');
    view.setAttribute('aria-modal', 'false');
    view.querySelector('#td-float-heading')?.classList.remove('hidden');
    view.querySelector('#td-float-close')?.classList.remove('hidden');
    const btn = $('chrome-usage-btn');
    if (btn) {
      btn.classList.add('is-open');
      btn.setAttribute('aria-expanded', 'true');
    }
    root.khTokenDashboard?.setKnownBackends?.(state.backends);
    root.khTokenDashboard?.setActive?.(true);
  }

  function closeUsagePopover() {
    const view = $('usage-view');
    state.usagePopoverOpen = false;
    $('chrome-usage-backdrop')?.remove();
    if (view) {
      view.classList.remove('td-floating-open');
      view.removeAttribute('role');
      view.removeAttribute('aria-modal');
      view.querySelector('#td-float-heading')?.classList.add('hidden');
      view.querySelector('#td-float-close')?.classList.add('hidden');
      if (document.body.dataset.page !== 'usage') {
        view.classList.add('hidden');
        root.khTokenDashboard?.setActive?.(false);
      }
    }
    const btn = $('chrome-usage-btn');
    if (btn) {
      btn.classList.remove('is-open');
      btn.setAttribute('aria-expanded', 'false');
    }
  }

  function toggleUsagePopover() {
    if (state.usagePopoverOpen) closeUsagePopover();
    else openUsagePopover();
  }

  function renderQuotaPopover() {
    $('chrome-quota-pop')?.remove();
    if (!state.openQuotaId) return;
    const list = buildQuotaSummaries();
    const item = list.find((x) => x.id === state.openQuotaId);
    if (!item) { state.openQuotaId = null; return; }

    const meta = AGENT_META[item.id] || { name: item.id, logo: '' };
    const d = state.quotaData || {};
    const todayTotal = d.totals?.today?.total || 0;
    const agentToday = d.agentTotals?.[item.id] || 0;
    const share = todayTotal > 0 && agentToday > 0 ? Math.max(1, Math.round(agentToday * 100 / todayTotal)) : 0;

    const barRow = (title, pct, resetTs) => {
      const cls = sevClass(pct);
      const width = pct == null ? 0 : Math.max(0, Math.min(100, pct));
      return (
        `<div class="tb-qpop-row">` +
          `<div class="tb-qpop-row-top"><span>${esc(title)}</span><strong class="tb-quota-val ${cls}">${pct == null ? '—' : `${pct}%`}</strong></div>` +
          `<div class="tb-qpop-bar ${cls}"><i style="width:${width}%"></i></div>` +
          `<div class="tb-qpop-meta"><span>${esc(formatResetDetailed(resetTs))}</span><span>${pct == null ? '' : `已用 ${100 - pct}%`}</span></div>` +
        `</div>`
      );
    };

    let rowsHtml = '';
    if (item.id === 'dsh') {
      const low = item.balance < 10;
      rowsHtml =
        `<div class="tb-qpop-row">` +
          `<div class="tb-qpop-row-top"><span>当前账户余额</span><strong class="tb-quota-val ${low ? 'is-low' : 'is-ok'}">${esc(item.currency)}${item.balance.toFixed(2)}</strong></div>` +
          `<div class="tb-qpop-meta"><span>${item.todayCost != null ? `今日消费 ${esc(item.currency)}${item.todayCost.toFixed(2)}` : '按量计费'}</span><span>${low ? '余额偏低，建议充值' : '余额充足'}</span></div>` +
        `</div>`;
    } else if (item.id === 'antigravity' && item.groups?.length) {
      rowsHtml = item.groups.map((g) => {
        const blocks = [];
        if (g.h5 != null) blocks.push(barRow(`${g.name} · 5 小时剩余`, g.h5, g.h5Reset));
        if (g.d7 != null) blocks.push(barRow(`${g.name} · 7 天（周）剩余`, g.d7, g.d7Reset));
        return blocks.join('');
      }).join('');
    } else {
      if (item.h5 != null) rowsHtml += barRow('5 小时剩余额度', item.h5, item.h5Reset);
      if (item.d7 != null) rowsHtml += barRow(item.monthly ? '30 天（月）剩余额度' : '7 天（周）剩余额度', item.d7, item.d7Reset);
    }

    const pop = document.createElement('div');
    pop.id = 'chrome-quota-pop';
    pop.className = 'tb-quota-pop';
    pop.innerHTML =
      `<div class="tb-qpop-head">` +
        `<div class="tb-qpop-agent">` +
          `<img src="${meta.logo}" alt="">` +
          `<span>${esc(meta.name)}</span>` +
          (item.plan ? `<span class="tb-qpop-badge is-plan">${esc(item.plan)}</span>` : '') +
          (item.live ? `<span class="tb-qpop-badge">运行中</span>` : '') +
        `</div>` +
        `<div style="display:flex;gap:2px;">` +
          `<button type="button" class="cd-btn" data-qpop="refresh" title="刷新额度">↻</button>` +
          `<button type="button" class="cd-btn" data-qpop="close" title="关闭">×</button>` +
        `</div>` +
      `</div>` +
      `<div class="tb-qpop-rows">${rowsHtml}</div>` +
      `<div class="tb-qpop-today">` +
        `<span>今日 Token 用量</span>` +
        `<strong>${agentToday > 0 ? `${formatCompact(agentToday)}${share ? `（占 ${share}%）` : ''}` : '今日暂无记录'}</strong>` +
      `</div>` +
      `<div class="tb-qpop-foot">` +
        `<span class="subtle" style="font-size:11px;">${item.observedAt ? `记录于 ${new Date(item.observedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}` : '本机实时读取'}</span>` +
        `<button type="button" class="tb-qpop-link" data-qpop="open-usage">查看完整统计 →</button>` +
      `</div>`;

    document.body.appendChild(pop);
    if (state.quotaAnchorRect) {
      const rightEdge = Math.max(12, window.innerWidth - state.quotaAnchorRect.right);
      pop.style.right = `${Math.min(window.innerWidth - 336, rightEdge)}px`;
    }
    pop.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-qpop]');
      if (!btn) return;
      const act = btn.dataset.qpop;
      if (act === 'close') closeQuotaPopover();
      else if (act === 'refresh') refreshQuotas(false);
      else if (act === 'open-usage') {
        closeQuotaPopover();
        openUsagePopover();
      }
    });
  }

  // ---- Tool Panel Switching ----
  function syncToolButtons() {
    document.querySelectorAll('.tb-tool-btn').forEach((btn) => {
      const tool = btn.dataset.tool;
      const active = tool === 'terminal' ? root.KhTerminal?.visible() : state.rightTool === tool;
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('is-active', active);
    });
  }

  function openRightTool(tool) {
    if (state.rightTool === 'browser' && tool !== 'browser') previewResize?.disconnect();
    if (state.rightTool === 'files' && tool !== 'files') $('chrome-side-content')?.querySelector('.cd-html-preview, .cd-media-resource')?.remove();
    if (tool !== 'sidechat') state.sideComposing = false;
    state.rightTool = tool;
    const el = $('chrome-side-drawer');
    if (el) el.classList.toggle('hidden', !state.rightTool);
    syncToolButtons();
    if (tool === 'browser') renderBrowserDrawer();
    else if (tool === 'files') {
      if (!state.filesData) loadAndRenderFiles();
      else renderFilesDrawer();
    } else if (tool === 'diff') loadAndRenderDiff();
    else if (tool === 'sidechat') loadAndRenderSideChat();
  }

  function toggleTool(tool) {
    if (tool === 'terminal') { root.KhTerminal?.toggle(); return; }
    if (state.rightTool === tool) openRightTool(null);
    else openRightTool(tool);
  }

  // ---- 1. Browser Preview Drawer (Responsive Viewport + Zoom) ----
  function normalizeUrl(raw) {
    let u = String(raw || '').trim();
    if (!u) return 'http://localhost:3000';
    if (!/^https?:\/\//i.test(u)) {
      u = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?/i.test(u) ? `http://${u}` : `https://${u}`;
    }
    return u;
  }

  function navigateBrowser(rawUrl, pushHistory = true) {
    const url = normalizeUrl(rawUrl);
    try {
      if (!/^https?:$/.test(new URL(url).protocol) || /^[a-z][\w+.-]*:\/\//i.test(rawUrl) && !/^https?:\/\//i.test(rawUrl)) throw Error();
    } catch {
      const input = $('cd-url-input');
      input?.setCustomValidity('请输入有效的 HTTP 或 HTTPS 网址');
      input?.reportValidity();
      return;
    }
    state.browserUrl = url;
    try { localStorage.setItem('khlink.browserUrl', url); } catch {}
    if (pushHistory && url !== state.browserHistory[state.browserIdx]) {
      state.browserHistory = state.browserHistory.slice(0, state.browserIdx + 1);
      state.browserHistory.push(url);
      state.browserIdx = state.browserHistory.length - 1;
    }
    renderBrowserDrawer();
  }

  let previewResize;
  function sizeBrowserPreview() {
    const frame = $('cd-browser-frame');
    if (!frame) return;
    const shell = frame.parentElement;
    const stage = shell.parentElement;
    const framed = state.browserViewport !== 'desktop';
    stage.classList.toggle('is-framed', framed);
    const available = Math.max(1, stage.clientWidth - (framed ? 24 : 0));
    const width = state.browserViewport === 'tablet' ? 768 : state.browserViewport === 'mobile' ? 390 : Math.round(available / state.browserZoom);
    const scale = Math.min(state.browserZoom, available / width);
    shell.style.width = `${Math.floor(width * scale)}px`;
    frame.style.width = `${width}px`;
    frame.style.height = `${Math.ceil(shell.clientHeight / scale)}px`;
    frame.style.transform = `scale(${scale})`;
    const label = $('cd-browser-size');
    if (label) label.textContent = `${width} px · ${Math.round(scale * 100)}%`;
    stage.parentElement.querySelectorAll('[data-cd=browser-vp],[data-cd=browser-zoom]').forEach(btn => {
      const selected = btn.dataset.vp ? btn.dataset.vp === state.browserViewport : Number(btn.dataset.z) === state.browserZoom;
      btn.classList.toggle('is-active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
  }

  function renderBrowserDrawer() {
    const host = $('chrome-side-content');
    if (!host) return;
    if (state.browserHistory.length === 0) {
      state.browserHistory = [state.browserUrl];
      state.browserIdx = 0;
    }
    const canBack = state.browserIdx > 0;
    const canFwd = state.browserIdx < state.browserHistory.length - 1;
    const framed = state.browserViewport !== 'desktop';
    const zoom = state.browserZoom || 1;
    previewResize?.disconnect();

    host.innerHTML =
      `<div class="cd-head">` +
        `<div class="cd-head-left"><span>浏览器预览</span></div>` +
        `<div class="cd-head-actions">` +
          `<div class="cd-seg" title="切换预览设备宽度">` +
            `<button type="button" class="${state.browserViewport === 'desktop' ? 'is-active' : ''}" data-cd="browser-vp" data-vp="desktop">桌面</button>` +
            `<button type="button" class="${state.browserViewport === 'tablet' ? 'is-active' : ''}" data-cd="browser-vp" data-vp="tablet">平板</button>` +
            `<button type="button" class="${state.browserViewport === 'mobile' ? 'is-active' : ''}" data-cd="browser-vp" data-vp="mobile">手机</button>` +
          `</div>` +
          `<button type="button" class="cd-btn" data-cd="browser-ext" title="在系统默认浏览器打开">外部打开</button>` +
          `<button type="button" class="cd-btn" data-cd="close-side" title="关闭">×</button>` +
        `</div>` +
      `</div>` +
      `<form class="cd-browser-bar" id="cd-browser-form">` +
        `<button type="button" class="cd-btn" data-cd="browser-back" ${canBack ? '' : 'disabled'} title="后退">←</button>` +
        `<button type="button" class="cd-btn" data-cd="browser-fwd" ${canFwd ? '' : 'disabled'} title="前进">→</button>` +
        `<button type="button" class="cd-btn" data-cd="browser-reload" title="刷新">↻</button>` +
        `<input id="cd-url-input" class="cd-url-input" type="text" value="${esc(state.browserUrl)}" placeholder="输入 localhost:3000 或网址…">` +
        `<button type="submit" class="cd-btn primary">前往</button>` +
      `</form>` +
      `<div class="cd-browser-subbar">` +
        `<div class="cd-presets">` +
          `<button type="button" class="cd-preset" data-cd="browser-preset" data-url="http://localhost:3000">:3000</button>` +
          `<button type="button" class="cd-preset" data-cd="browser-preset" data-url="http://localhost:5173">:5173</button>` +
          `<button type="button" class="cd-preset" data-cd="browser-preset" data-url="http://localhost:8080">:8080</button>` +
          `<button type="button" class="cd-preset" data-cd="browser-preset" data-url="http://127.0.0.1:8000">:8000</button>` +
        `</div>` +
        `<div class="cd-seg" title="缩放比例">` +
          `<button type="button" class="${zoom === 1 ? 'is-active' : ''}" data-cd="browser-zoom" data-z="1">100%</button>` +
          `<button type="button" class="${zoom === 0.75 ? 'is-active' : ''}" data-cd="browser-zoom" data-z="0.75">75%</button>` +
          `<button type="button" class="${zoom === 0.5 ? 'is-active' : ''}" data-cd="browser-zoom" data-z="0.5">50%</button>` +
        `</div>` +
      `</div>` +
      `<div class="cd-browser-stage ${framed ? 'is-framed' : ''}">` +
        `<div class="cd-browser-shell">` +
          `<iframe id="cd-browser-frame" title="网页预览" class="cd-browser-frame" src="${esc(state.browserUrl)}" sandbox="allow-scripts allow-same-origin allow-forms allow-popups"></iframe>` +
        `</div>` +
      `</div>` +
      `<div class="cd-browser-note"><span>预览尺寸</span><output id="cd-browser-size"></output></div>`;
    previewResize = new ResizeObserver(sizeBrowserPreview);
    previewResize.observe(host.querySelector('.cd-browser-stage'));
    sizeBrowserPreview();
  }

  // ---- 3. Files & Multi-Tab IDE Code Viewer ----
  function fileIconInfo(name, isDir, expanded) {
    if (isDir) return { cls: 'is-dir', glyph: expanded ? '▾' : '▸' };
    const ext = String(name || '').split('.').pop().toLowerCase();
    if (['js', 'mjs', 'cjs', 'jsx'].includes(ext)) return { cls: 'is-js', glyph: 'JS' };
    if (['ts', 'tsx'].includes(ext)) return { cls: 'is-ts', glyph: 'TS' };
    if (ext === 'rs') return { cls: 'is-rs', glyph: 'RS' };
    if (['css', 'scss', 'less'].includes(ext)) return { cls: 'is-css', glyph: '#' };
    if (ext === 'md') return { cls: 'is-md', glyph: 'M' };
    if (['json', 'toml', 'yml', 'yaml'].includes(ext)) return { cls: 'is-json', glyph: '{}' };
    return { cls: '', glyph: '·' };
  }

  const CODE_HL_RE = /(&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);)|\u0000T\d+\u0000|\b(const|let|var|function|return|async|await|if|else|for|while|switch|case|break|continue|try|catch|finally|throw|new|class|extends|import|export|from|default|pub|fn|struct|enum|impl|match|use|mod|mut|true|false|null|undefined|None|Some|Ok|Err|def|self|print|SELECT|FROM|WHERE|INSERT|UPDATE)\b|\b(\d+(?:\.\d+)?)\b/g;

  function highlightCodeLine(rawLine, ext) {
    const line = String(rawLine ?? '');
    if (!['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'rs', 'py', 'css', 'json', 'sql', 'sh', 'ps1', 'java', 'kt', 'go', 'swift', 'c', 'cpp', 'h'].includes(ext)) {
      return esc(line || ' ');
    }
    const tokens = [];
    const stash = (cls, text) => {
      const idx = tokens.length;
      tokens.push(`<span class="${cls}">${esc(text)}</span>`);
      return `\u0000T${idx}\u0000`;
    };
    let s = line;
    // Comments first (// or # in py/sh/ps1)
    if (['py', 'sh', 'ps1', 'toml', 'yml', 'yaml'].includes(ext)) {
      s = s.replace(/(^|\s)(#.*)$/, (_, pre, com) => pre + stash('tok-com', com));
    } else {
      s = s.replace(/(\/\/.*)$/, (_, com) => stash('tok-com', com));
    }
    // Strings
    s = s.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/g, (m) => stash('tok-str', m));
    s = esc(s);
    // Keywords & numbers (preserving HTML entities such as &#39; and stashed tokens)
    s = s.replace(CODE_HL_RE, (m, entity, kw, num) => {
      if (entity) return entity;
      if (kw) return `<span class="tok-kw">${kw}</span>`;
      if (num) return `<span class="tok-num">${num}</span>`;
      return m;
    });
    s = s.replace(/\u0000T(\d+)\u0000/g, (_, i) => tokens[Number(i)] || '');
    return s || ' ';
  }

  async function loadAndRenderFiles() {
    const scope = ensureCurrentScope();
    const cwd = activeCwd();
    const query = state.filesQuery;
    const request = ++state.filesRequest;
    const current = () => currentScopeKey === scope && request === state.filesRequest && cwd === activeCwd() && query === state.filesQuery;
    state.filesLoading = true;
    renderFilesDrawer();
    if (!cwd) {
      state.filesData = { error: '当前会话没有关联的本地项目目录。' };
      state.filesLoading = false;
      renderFilesDrawer();
      return;
    }
    try {
      const data = await invoke('workbench_list_files', { cwd, query: query || null });
      if (!current()) return;
      state.filesData = data;
      if (!state.expandedDirs.size && state.filesData?.entries?.length) {
        // Auto-expand top-level source dirs for instant orientation
        for (const e of state.filesData.entries) {
          if (e.isDir && e.depth === 0 && /^(src|kh-link-desktop|fengzhu-connect|docs)$/i.test(e.name)) {
            state.expandedDirs.add(e.path);
          }
        }
      }
    } catch (err) {
      if (current()) state.filesData = { error: String(err) };
    } finally {
      if (current()) {
        state.filesLoading = false;
        renderFilesDrawer();
      }
    }
  }

  function activateFileTab(key, fields, collapseTree) {
    ensureCurrentScope();
    if (collapseTree) state.treeHidden = true;
    let tab = state.openTabs.find((t) => t.key === key);
    if (!tab) {
      tab = { key, ...fields };
      state.openTabs.push(tab);
      if (state.openTabs.length > 10) closeFilePreview(state.openTabs.shift());
    }
    state.activeTabKey = key;
    openRightTool('files');
    return tab;
  }

  async function openFileInViewer(targetPath, { lineStart = 0, lineEnd = 0, collapseTree = false, cwd = activeCwd() } = {}) {
    const filePath = String(targetPath || '').trim().replace(/\\/g, '/');
    if (!filePath) return;
    const scope = ensureCurrentScope();
    const key = JSON.stringify([cwd, filePath]);
    const tab = activateFileTab(key, { cwd, path: filePath, fullPath: filePath, loading: true, lineStart, lineEnd, mdPreview: false }, collapseTree);
    const tabsAtStart = state.openTabs;
    if (tab.read) {
      tab.lineStart = lineStart || 0;
      tab.lineEnd = lineEnd || lineStart || 0;
      if (tab.lineStart) tab.htmlPreview = false;
      tab.loading = !tab.content && !tab.isImage && !tab.binary && !tab.mediaSession;
    }
    const read = tab.read = (tab.read || 0) + 1;
    renderFilesDrawer();
    try {
      const res = await invoke('workbench_read_file', { cwd, relPath: targetPath });
      if (tab.read !== read) return;
      Object.assign(tab, {
        path: res.path || filePath,
        isDir: Boolean(res.isDir),
        fullPath: res.fullPath || targetPath,
        ext: res.ext || '',
        size: res.size || 0,
        truncated: Boolean(res.truncated),
        binary: Boolean(res.binary),
        isImage: Boolean(res.isImage),
        previewKind: res.previewKind || '',
        imageDataUrl: res.imageDataUrl || '',
        content: res.content || '',
        lineCount: res.lineCount || 0,
        loading: Boolean(res.previewKind && !tab.mediaSession),
        error: null,
      });
      if (tab.previewKind && !tab.mediaSession) {
        const session = await invoke('media_preview_open', { file: tab.fullPath });
        if (tab.read !== read || !tabsAtStart.includes(tab)) { closePreviewSession(session); return; }
        try {
          tab.mediaSession = validatedPreviewSession(session, 'media');
        } catch (err) {
          closePreviewSession(session);
          throw err;
        }
        tab.loading = false;
      }
    } catch (err) {
      if (tab.read !== read) return;
      tab.loading = false;
      tab.error = String(err);
    }
    if (currentScopeKey !== scope || state.activeTabKey !== tab.key) return;
    renderFilesDrawer();
    if (tab.lineStart > 0) {
      requestAnimationFrame(() => {
        if (currentScopeKey !== scope || state.rightTool !== 'files' || state.activeTabKey !== tab.key) return;
        const row = document.querySelector(`.cd-code-row[data-ln="${tab.lineStart}"]`);
        row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    }
  }

  function isHtmlTab(tab) {
    return !tab.loading && !tab.error && !tab.binary && (tab.ext === 'html' || tab.ext === 'htm');
  }

  function isMarkdownTab(tab) {
    return !tab.loading && !tab.error && !tab.binary && (tab.ext === 'md' || tab.ext === 'markdown');
  }

  function validatedPreviewSession(session, route) {
    const url = new URL(session.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || !/^[\w-]{32}$/.test(session.id)
        || url.pathname !== `/${session.id}/${route}` || url.username || url.password || url.search || url.hash) {
      throw new Error('文件预览地址无效');
    }
    return session;
  }

  function closePreviewSession(session) {
    if (session?.id) invoke('html_preview_close', { id: session.id }).catch(() => {});
  }

  function closeHtmlPreview(tab) {
    if (!tab?.htmlSession) return;
    closePreviewSession(tab.htmlSession);
    tab.htmlSession = null;
  }

  function closeFilePreview(tab) {
    closeHtmlPreview(tab);
    if (tab?.mediaSession) {
      closePreviewSession(tab.mediaSession);
      tab.mediaSession = null;
    }
  }

  async function openHtmlPreview(tab) {
    if (!isHtmlTab(tab)) return;
    const scope = ensureCurrentScope();
    const tabsAtStart = state.openTabs;
    tab.htmlPreview = true;
    if (tab.htmlOpening || tab.htmlSession) { renderFilesDrawer(); return; }
    tab.htmlOpening = true;
    tab.htmlError = '';
    renderFilesDrawer();
    try {
      const session = await invoke('html_preview_open', { cwd: tab.cwd, file: tab.fullPath });
      if (!tabsAtStart.includes(tab) || !tab.htmlPreview) {
        closePreviewSession(session);
        return;
      }
      try {
        tab.htmlSession = validatedPreviewSession(session, 'view');
      } catch (err) {
        closePreviewSession(session);
        throw err;
      }
    } catch (error) {
      tab.htmlError = String(error?.message || error);
    } finally {
      tab.htmlOpening = false;
      if (currentScopeKey === scope && state.activeTabKey === tab.key && tab.htmlPreview) renderFilesDrawer();
    }
  }

  function safeImageSource(value) {
    return typeof value === 'string' && /^(?:https:\/\/|data:image\/[\w.+-]+;base64,)/i.test(value) ? value : '';
  }

  function openImageGallery(images, index, load) {
    if (!images[index]) return;
    const key = JSON.stringify(['images', images[0].key]);
    const tab = activateFileTab(key, { path: '对话图片', content: '', isImage: true }, true);
    tab.gallery = { images, index, load };
    showGalleryImage(tab, index);
  }

  async function showGalleryImage(tab, index) {
    const gallery = tab.gallery;
    const image = gallery.images[index];
    gallery.index = index;
    tab.path = image.name || (gallery.images.length > 1 ? `对话图片 ${index + 1}` : '对话图片');
    tab.loading = true;
    tab.error = '';
    tab.zoomImage = false;
    const read = tab.read = (tab.read || 0) + 1;
    renderFilesDrawer();
    try {
      const result = await gallery.load(image);
      if (tab.read !== read) return;
      tab.imageDataUrl = safeImageSource(result?.dataUrl);
      if (!tab.imageDataUrl) throw new Error(result?.error || '图片暂不可用');
    } catch (error) {
      if (tab.read !== read) return;
      tab.error = String(error?.message || error);
    }
    tab.loading = false;
    if (state.openTabs.includes(tab) && state.activeTabKey === tab.key) renderFilesDrawer();
  }

  function openLinkedMedia(raw) {
    let url;
    try { url = new URL(raw); } catch { return false; }
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const name = url.pathname.split('/').pop();
    const ext = name.split('.').pop().toLowerCase();
    const formats = {
      image: /^(?:png|jpe?g|webp|gif|avif|bmp|svg|ico)$/,
      video: /^(?:mp4|m4v|webm|mov|ogv)$/,
      audio: /^(?:mp3|m4a|wav|og[ga]|opus|flac)$/,
    };
    const kind = Object.keys(formats).find(type => formats[type].test(ext));
    if (!kind || !name.includes('.')) return false;
    let label = name;
    try { label = decodeURIComponent(name); } catch {}
    activateFileTab(JSON.stringify(['media', raw]), {
      path: label, fullPath: raw, linkedUrl: raw, content: '', previewKind: kind,
    }, true);
    return true;
  }

  function isTreeEntryVisible(entry) {
    if (state.filesQuery) return !entry.isDir;
    if (entry.depth === 0) return true;
    const parts = entry.path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join('/');
      if (!state.expandedDirs.has(parent)) return false;
    }
    return true;
  }

  let documentImageObserver;
  function observeDocumentImages(preview, tab) {
    if (!preview) return;
    const directory = tab.path.replace(/[^/]+$/, '');
    const absolute = /^(?:[A-Za-z]:|[\\/])/.test(directory);
    const cwd = absolute ? directory : tab.cwd;
    const prefix = absolute ? '' : directory;
    const observer = new IntersectionObserver(async (entries) => {
      for (const entry of entries) {
        const image = entry.target;
        if (!entry.isIntersecting || image.dataset.requested) continue;
        image.dataset.requested = 'true';
        observer.unobserve(image);
        if (!image.isConnected) continue;
        try {
          const relPath = prefix + image.dataset.documentImage;
          const file = await invoke('workbench_read_file', { cwd, relPath, markdownImage: true });
          if (image.isConnected && file.isImage) image.src = file.imageDataUrl;
        } catch {
          // The label and original link remain available if the image is missing.
        }
      }
    }, { root: preview, rootMargin: '160px' });
    documentImageObserver = observer;
    preview.querySelectorAll('img[data-document-image]:not([data-requested])').forEach(img => observer.observe(img));
  }

  function renderFilesDrawer() {
    const host = $('chrome-side-content');
    if (!host || state.rightTool !== 'files') return;
    const cwd = activeCwd();
    const entries = (state.filesData?.entries || []).filter(isTreeEntryVisible);
    const activeTab = state.openTabs.find((t) => t.key === state.activeTabKey) || null;
    if (activeTab && state.activeTabKey !== activeTab.key) state.activeTabKey = activeTab.key;

    const listHtml = state.filesLoading && !state.filesData
      ? '<div class="cd-empty">正在读取项目文件…</div>'
      : state.filesData?.error && !activeTab
        ? `<div class="cd-empty">${esc(state.filesData.error)}</div>`
        : !entries.length
          ? '<div class="cd-empty">没有匹配的文件。</div>'
          : entries.map((e) => {
              const pad = state.filesQuery ? 8 : 8 + (e.depth || 0) * 14;
              const expanded = e.isDir && state.expandedDirs.has(e.path);
              const ico = fileIconInfo(e.name, e.isDir, expanded);
              const active = activeTab?.cwd === cwd && activeTab.path === e.path;
              return `<button type="button" class="cd-file-row ${e.isDir ? 'is-dir' : ''} ${active ? 'is-active' : ''}" style="padding-left:${pad}px" data-cd="${e.isDir ? 'dir-toggle' : 'file-open'}" data-path="${esc(e.path)}" title="${esc(e.path)}">` +
                `<span class="cd-file-ico ${ico.cls}">${ico.glyph}</span>` +
                `<span class="cd-file-name">${esc(state.filesQuery ? e.path : e.name)}</span>` +
                (!e.isDir ? `<span class="cd-file-meta">${esc(formatBytes(e.size))}</span>` : '') +
              `</button>`;
            }).join('') + (state.filesData?.truncated ? '<div class="cd-empty" style="padding:8px;">仅显示前 450 项，请输入关键字筛选</div>' : '');

    const tabsHtml = state.openTabs.length
      ? `<div class="cd-file-tabs">` + state.openTabs.map((t) => {
          const base = t.path.split('/').pop() || t.path;
          return `<div class="cd-file-tab ${t.key === activeTab?.key ? 'is-active' : ''}">` +
            `<button type="button" class="cd-file-tab-name" data-cd="tab-select" data-key="${esc(t.key)}" title="${esc(t.fullPath || t.path)}" aria-pressed="${t.key === activeTab?.key}">${esc(base)}</button>` +
            `<button type="button" class="cd-file-tab-x" data-cd="tab-close" data-key="${esc(t.key)}" aria-label="关闭 ${esc(base)}" title="关闭标签">×</button>` +
          `</div>`;
        }).join('') + `</div>`
      : '';

    let previewHtml = '';
    if (activeTab) {
      let body = '';
      const mediaSrc = activeTab.mediaSession?.url || activeTab.linkedUrl;
      const hasFilePath = !activeTab.gallery && !activeTab.linkedUrl;
      const canOpen = activeTab.linkedUrl || (hasFilePath && !activeTab.isDir && !activeTab.loading && !activeTab.error);
      const openDefault = '<button type="button" class="cd-btn" data-cd="file-open-default">用默认应用打开</button>';
      const fallback = canOpen ? openDefault : '';
      if (activeTab.loading) {
        body = '<div class="cd-empty">读取文件中…</div>';
      } else if (activeTab.error) {
        body = `<div class="cd-empty" role="alert">${esc(activeTab.error)}</div>`;
      } else if ((activeTab.isImage && activeTab.imageDataUrl) || (activeTab.previewKind === 'image' && mediaSrc)) {
        body = `<div class="cd-img-preview${activeTab.zoomImage ? ' is-zoomed' : ''}"><img class="cd-preview-image" src="${esc(activeTab.imageDataUrl || mediaSrc)}" alt="${esc(activeTab.path)}"></div>`;
      } else if (activeTab.previewKind === 'video' && mediaSrc) {
        body = `<div class="cd-media-preview"><video class="cd-media-resource" aria-label="${esc(activeTab.path)}" controls preload="metadata" playsinline src="${esc(mediaSrc)}"></video></div>`;
      } else if (activeTab.previewKind === 'audio' && mediaSrc) {
        body = `<div class="cd-media-preview"><audio class="cd-media-resource" aria-label="${esc(activeTab.path)}" controls preload="metadata" src="${esc(mediaSrc)}"></audio></div>`;
      } else if (activeTab.previewKind === 'pdf' && activeTab.mediaSession?.url) {
        body = `<iframe class="cd-html-preview cd-media-resource" title="${esc(activeTab.path)}" referrerpolicy="no-referrer" src="${esc(activeTab.mediaSession.url)}"></iframe>`;
      } else if (activeTab.isDir) {
        body = '<div class="cd-empty"><button type="button" class="cd-btn" data-cd="file-reveal">在资源管理器中打开文件夹</button></div>';
      } else if (activeTab.binary) {
        body = `<div class="cd-file-unavailable"><span>此格式暂不支持内嵌预览 · ${esc(formatBytes(activeTab.size))}</span>${fallback}</div>`;
      } else if (isMarkdownTab(activeTab) && activeTab.mdPreview && root.KhWorkbenchMd?.renderMarkdown) {
        body = `<div class="cd-md-preview" data-md-theme="${esc(state.mdReaderTheme)}"><article class="cd-md-article">${root.KhWorkbenchMd.renderMarkdown(activeTab.content, { documentImages: true })}</article></div>`;
      } else if (isHtmlTab(activeTab) && activeTab.htmlPreview) {
        body = activeTab.htmlError ? `<div class="cd-empty" role="alert">${esc(activeTab.htmlError)}</div>`
          : activeTab.htmlSession ? `<iframe class="cd-html-preview" title="HTML 预览" referrerpolicy="no-referrer" src="${esc(activeTab.htmlSession.url)}"></iframe>`
          : '<div class="cd-empty" role="status">正在打开预览…</div>';
      } else {
        const lines = activeTab.content.replace(/\r\n?/g, '\n').split('\n');
        const rows = lines.map((line, i) => {
          const ln = i + 1;
          const hl = activeTab.lineStart > 0 && ln >= activeTab.lineStart && ln <= (activeTab.lineEnd || activeTab.lineStart);
          return `<tr class="cd-code-row ${hl ? 'is-hl' : ''}" data-ln="${ln}"><td class="cd-ln">${ln}</td><td class="cd-lc">${highlightCodeLine(line, activeTab.ext)}</td></tr>`;
        }).join('');
        body = `<div class="cd-code-scroll"><table class="cd-code-table"><tbody>${rows}</tbody></table>${activeTab.truncated ? '<div class="cd-empty" style="padding:10px;">文件超过 256 KB，已截断显示</div>' : ''}</div>`;
      }
      previewHtml =
        `<div class="cd-file-preview">` +
          `<div class="cd-file-preview-head">` +
            `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(activeTab.fullPath || activeTab.path)}">${esc(!hasFilePath || activeTab.cwd === cwd ? activeTab.path : activeTab.fullPath)}${activeTab.lineCount ? ` · ${activeTab.lineCount} 行` : ''}</span>` +
            `<div style="display:flex;gap:3px;flex-shrink:0;">` +
              (activeTab.gallery?.images.length > 1 ?
                `<button type="button" class="cd-btn" data-cd="image-step" data-dir="-1" aria-label="上一张">‹</button><button type="button" class="cd-btn" data-cd="image-step" data-dir="1" aria-label="下一张">›</button>` : '') +
              ((activeTab.isImage || activeTab.previewKind === 'image') && !activeTab.loading && !activeTab.error ?
                `<button type="button" class="cd-btn" data-cd="image-zoom" aria-pressed="${Boolean(activeTab.zoomImage)}">${activeTab.zoomImage ? '适应' : '放大'}</button>` : '') +
              (isMarkdownTab(activeTab) && activeTab.mdPreview ? `<select class="cd-md-theme-select" data-cd="md-theme" aria-label="Markdown 阅读主题" title="切换 Markdown 阅读主题">${MD_READER_THEMES.map((item) => `<option value="${item.id}"${item.id === state.mdReaderTheme ? ' selected' : ''}>${item.label}</option>`).join('')}</select>` : '') +
              (isMarkdownTab(activeTab) ? `<button type="button" class="cd-btn ${activeTab.mdPreview ? 'is-active' : ''}" data-cd="file-toggle-md">${activeTab.mdPreview ? '源码' : '渲染'}</button>` : '') +
              (isHtmlTab(activeTab) ? `<div class="cd-file-mode" role="group" aria-label="HTML 显示方式"><button type="button" class="cd-btn" data-cd="html-source" aria-pressed="${!activeTab.htmlPreview}">源码</button><button type="button" class="cd-btn" data-cd="html-preview" aria-pressed="${Boolean(activeTab.htmlPreview)}">预览</button></div>` : '') +
              (activeTab.htmlPreview && isHtmlTab(activeTab) ? '<button type="button" class="cd-btn" data-cd="html-refresh" aria-label="刷新 HTML 预览" title="刷新 HTML 预览">↻</button>' : '') +
              (hasFilePath ? '<button type="button" class="cd-btn" data-cd="file-cite" title="将此文件路径引用到对话输入框">引用</button>' : '') +
              (activeTab.content ? '<button type="button" class="cd-btn" data-cd="file-copy" title="复制文件内容">复制</button>' : '') +
              (hasFilePath ? '<button type="button" class="cd-btn" data-cd="file-reveal" title="在资源管理器中定位">定位</button>' : '') +
              (fallback && !activeTab.binary ? '<button type="button" class="cd-btn" data-cd="file-open-default" aria-label="用默认应用打开">打开</button>' : '') +
            `</div>` +
          `</div>` +
          body +
        `</div>`;
    }

    const splitCls = !activeTab ? 'tree-only' : state.treeHidden ? 'viewer-only' : '';
    const hadFocus = document.activeElement?.id === 'cd-files-search';
    const selStart = hadFocus ? document.activeElement.selectionStart : null;
    const previous = host.querySelector('.cd-md-preview');
    const scrollTop = previous?.scrollTop || 0;
    documentImageObserver?.disconnect();
    const layout =
      `<div class="cd-head">` +
        `<div class="cd-head-left"><span>文件与代码</span><span class="cd-head-sub" title="${esc(cwd)}">${esc(cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : '')}</span></div>` +
        `<div class="cd-head-actions">` +
          (activeTab ? `<button type="button" class="cd-btn ${!state.treeHidden ? 'is-active' : ''}" data-cd="files-toggle-tree">${state.treeHidden ? '显示树' : '隐藏树'}</button>` : '') +
          (cwd ? `<button type="button" class="cd-btn" data-cd="files-explorer" title="在资源管理器打开项目目录">目录</button>` : '') +
          `<button type="button" class="cd-btn" data-cd="files-refresh" title="刷新文件列表">↻</button>` +
          `<button type="button" class="cd-btn" data-cd="close-side" title="关闭">×</button>` +
        `</div>` +
      `</div>` +
      tabsHtml +
      (!state.treeHidden || !activeTab ? `<div class="cd-search-bar"><input id="cd-files-search" class="cd-search-input" type="text" value="${esc(state.filesQuery)}" placeholder="按文件名或路径快速筛选…"></div>` : '') +
      `<div class="cd-files-split ${splitCls}">` +
        `<div class="cd-file-list">${listHtml}</div>` +
        previewHtml +
      `</div>`;
    const mediaElement = host.querySelector('.cd-html-preview, .cd-media-resource');
    const previewSrc = activeTab?.previewKind
      ? (activeTab.previewKind === 'pdf' ? activeTab.mediaSession?.url : activeTab.mediaSession?.url || activeTab.linkedUrl)
      : activeTab?.htmlPreview && isHtmlTab(activeTab) ? activeTab.htmlSession?.url : null;
    if (mediaElement && previewSrc && mediaElement.src === previewSrc && !activeTab.loading && !activeTab.error) {
      // Keep the player or iframe connected when project search redraws the file list.
      const next = document.createElement('template');
      next.innerHTML = layout;
      const split = host.querySelector('.cd-files-split');
      const incoming = next.content.querySelector('.cd-files-split');
      split.className = incoming.className;
      split.querySelector('.cd-file-list').replaceWith(incoming.querySelector('.cd-file-list'));
      split.querySelector('.cd-file-preview-head').replaceWith(incoming.querySelector('.cd-file-preview-head'));
      incoming.remove();
      while (host.firstChild !== split) host.firstChild.remove();
      host.prepend(next.content);
    } else {
      host.innerHTML = layout;
    }
    let preview = host.querySelector('.cd-md-preview');
    if (preview) {
      if (previous?.fileTab === activeTab && previous.documentContent === activeTab.content) {
        preview.replaceWith(previous);
        preview = previous;
        preview.dataset.mdTheme = state.mdReaderTheme;
        preview.scrollTop = scrollTop;
      } else {
        preview.fileTab = activeTab;
        preview.documentContent = activeTab.content;
      }
      observeDocumentImages(preview, activeTab);
    }
    if (hadFocus) {
      const inp = $('cd-files-search');
      if (inp) { inp.focus(); if (selStart != null) inp.setSelectionRange(selStart, selStart); }
    }
  }

  // ---- 4. Git Diff Pro Reviewer (Unified + Split + Staged/Unstaged + Untracked) ----
  function parseDiffChunks(fullDiff) {
    if (!fullDiff) return new Map();
    const map = new Map();
    const chunks = fullDiff.split(/(?=^diff --git )/m).filter((c) => c.trim());
    for (const chunk of chunks) {
      const m = /^diff --git a\/(.+?) b\/(.+?)(?:\r?\n|$)/.exec(chunk);
      if (!m) continue;
      const p = m[2].replace(/^"|"$/g, '');
      map.set(p, (map.get(p) ? `${map.get(p)}\n` : '') + chunk);
    }
    return map;
  }

  function parseDiffRows(chunkText) {
    const rows = [];
    let oldLn = 0;
    let newLn = 0;
    for (const line of String(chunkText || '').split(/\r?\n/)) {
      if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('new file')) continue;
      const hm = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
      if (hm) {
        oldLn = Number(hm[1]);
        newLn = Number(hm[2]);
        rows.push({ kind: 'hunk', text: line });
        continue;
      }
      if (line.startsWith('+')) {
        rows.push({ kind: 'add', oldLn: '', newLn: newLn++, text: line.slice(1) });
      } else if (line.startsWith('-')) {
        rows.push({ kind: 'del', oldLn: oldLn++, newLn: '', text: line.slice(1) });
      } else if (line.startsWith(' ')) {
        rows.push({ kind: 'ctx', oldLn: oldLn++, newLn: newLn++, text: line.slice(1) });
      }
    }
    return rows;
  }

  function renderUnifiedTable(chunkText) {
    const rows = parseDiffRows(chunkText);
    if (!rows.length) return '<div class="cd-empty" style="padding:12px;">暂无文本差异（可能是二进制或重命名文件）</div>';
    return `<table class="cd-diff-tbl"><tbody>` + rows.map((r) => {
      if (r.kind === 'hunk') return `<tr class="cd-diff-tr is-hunk"><td colspan="3">${esc(r.text)}</td></tr>`;
      const sign = r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : ' ';
      return `<tr class="cd-diff-tr is-${r.kind}"><td class="cd-diff-gn">${r.oldLn}</td><td class="cd-diff-gn">${r.newLn}</td><td class="cd-diff-code">${sign}${esc(r.text)}</td></tr>`;
    }).join('') + `</tbody></table>`;
  }

  function renderSplitTable(chunkText) {
    const rows = parseDiffRows(chunkText);
    if (!rows.length) return '<div class="cd-empty" style="padding:12px;">暂无文本差异</div>';
    const pairs = [];
    let i = 0;
    while (i < rows.length) {
      const r = rows[i];
      if (r.kind === 'hunk') { pairs.push({ hunk: r.text }); i++; continue; }
      if (r.kind === 'ctx') { pairs.push({ left: r, right: r }); i++; continue; }
      const dels = [];
      const adds = [];
      while (i < rows.length && rows[i].kind === 'del') { dels.push(rows[i]); i++; }
      while (i < rows.length && rows[i].kind === 'add') { adds.push(rows[i]); i++; }
      const len = Math.max(dels.length, adds.length);
      for (let k = 0; k < len; k++) pairs.push({ left: dels[k] || null, right: adds[k] || null });
    }
    const cell = (side, kind) => {
      if (!side) return `<div class="cd-diff-split-inner is-empty"><span class="cd-diff-split-ln"></span><span class="cd-diff-split-code"></span></div>`;
      const ln = kind === 'left' ? side.oldLn : side.newLn;
      const cls = side.kind === 'del' ? 'is-del' : side.kind === 'add' ? 'is-add' : '';
      return `<div class="cd-diff-split-inner ${cls}"><span class="cd-diff-split-ln">${ln}</span><span class="cd-diff-split-code">${esc(side.text)}</span></div>`;
    };
    return `<table class="cd-diff-tbl"><tbody>` + pairs.map((p) =>
      p.hunk
        ? `<tr class="cd-diff-tr is-hunk"><td colspan="2">${esc(p.hunk)}</td></tr>`
        : `<tr><td class="cd-diff-split-td">${cell(p.left, 'left')}</td><td class="cd-diff-split-td">${cell(p.right, 'right')}</td></tr>`
    ).join('') + `</tbody></table>`;
  }

  function updateDiffBadge(count) {
    const badge = $('chrome-diff-badge');
    if (!badge) return;
    if (count > 0) {
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  async function loadAndRenderDiff(quiet = false) {
    const scope = ensureCurrentScope();
    const cwd = activeCwd();
    const request = ++state.diffRequest;
    if (!quiet) {
      state.diffLoading = true;
      renderDiffDrawer();
    }
    let data;
    const summaryOnly = quiet && state.rightTool !== 'diff';
    try {
      data = cwd
        ? await invoke('workbench_git_diff', summaryOnly ? { cwd, summaryOnly: true } : { cwd })
        : { error: '当前会话没有关联的本地项目目录。' };
    } catch (err) {
      data = { error: String(err) };
    }
    if (currentScopeKey !== scope || request !== state.diffRequest || cwd !== activeCwd()) return;
    const unchanged = quiet && !state.diffLoading && JSON.stringify(data) === JSON.stringify(state.diffData);
    state.diffLoading = false;
    if (unchanged) return;
    state.diffData = data;
    if (state.selectedDiffFile && !data?.files?.some(f => f.path === state.selectedDiffFile)) state.selectedDiffFile = null;
    updateDiffBadge(data?.isRepo ? (data.files?.length || 0) : 0);
    renderDiffDrawer();
  }

  function renderDiffDrawer() {
    const host = $('chrome-side-content');
    if (!host || state.rightTool !== 'diff') return;
    const fileScroll = host.querySelector('.cd-diff-files')?.scrollTop || 0;
    const cardScroll = host.querySelector('.cd-diff-cards')?.scrollTop || 0;
    const d = state.diffData;
    const allFiles = d?.files || [];
    const files = allFiles.filter((f) =>
      state.diffFilter === 'staged' ? f.staged
        : state.diffFilter === 'unstaged' ? (f.unstaged || f.status === '?')
          : true
    );
    const diffSource = state.diffFilter === 'staged'
      ? (d?.stagedDiff || '')
      : state.diffFilter === 'unstaged'
        ? (d?.diff || '')
        : [d?.stagedDiff, d?.diff].filter(Boolean).join('\n');
    const chunkMap = parseDiffChunks(diffSource);

    let bodyHtml = '';
    if (state.diffLoading && !d) {
      bodyHtml = '<div class="cd-empty">正在读取 Git 改动…</div>';
    } else if (d?.error) {
      bodyHtml = `<div class="cd-empty">${esc(d.error)}</div>`;
    } else if (d && !d.isRepo) {
      bodyHtml = '<div class="cd-empty">当前项目目录不是 Git 仓库。</div>';
    } else if (!allFiles.length) {
      bodyHtml = '<div class="cd-empty">工作区干净，暂无未提交改动。</div>';
    } else {
      const shownFiles = state.selectedDiffFile ? files.filter((f) => f.path === state.selectedDiffFile) : files;
      const cardsHtml = shownFiles.length
        ? shownFiles.map((f) => {
            const st = f.status === '?' ? 'U' : f.status;
            const chunk = chunkMap.get(f.path) || '';
            return (
              `<div class="cd-diff-card">` +
                `<div class="cd-diff-card-head">` +
                  `<span class="cd-diff-card-title" title="${esc(f.path)}"><span class="cd-diff-badge is-${esc(st)}">${esc(f.status)}</span>${esc(f.path)}</span>` +
                  `<div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">` +
                    `<span class="cd-diff-stat">${f.added ? `<span class="cd-stat-add">+${f.added}</span>` : ''}${f.removed ? `<span class="cd-stat-del">-${f.removed}</span>` : ''}</span>` +
                    `<button type="button" class="cd-btn" data-cd="diff-open-file" data-path="${esc(f.path)}" title="在代码阅读器打开完整文件">源码</button>` +
                  `</div>` +
                `</div>` +
                (state.diffMode === 'split' ? renderSplitTable(chunk) : renderUnifiedTable(chunk)) +
              `</div>`
            );
          }).join('')
        : '<div class="cd-empty">当前筛选条件下没有改动文件。</div>';

      bodyHtml =
        `<div class="cd-diff-toolbar">` +
          `<div class="cd-diff-summary">` +
            `<span>${allFiles.length} 个文件</span>` +
            `<span class="cd-stat-add">+${d.totalAdded || 0}</span>` +
            `<span class="cd-stat-del">-${d.totalRemoved || 0}</span>` +
          `</div>` +
          `<div style="display:flex;align-items:center;gap:6px;">` +
            `<div class="cd-seg">` +
              `<button type="button" class="${state.diffFilter === 'all' ? 'is-active' : ''}" data-cd="diff-filter" data-f="all">全部</button>` +
              `<button type="button" class="${state.diffFilter === 'unstaged' ? 'is-active' : ''}" data-cd="diff-filter" data-f="unstaged">未暂存</button>` +
              `<button type="button" class="${state.diffFilter === 'staged' ? 'is-active' : ''}" data-cd="diff-filter" data-f="staged">已暂存</button>` +
            `</div>` +
            `<div class="cd-seg">` +
              `<button type="button" class="${state.diffMode === 'unified' ? 'is-active' : ''}" data-cd="diff-mode" data-m="unified">统一</button>` +
              `<button type="button" class="${state.diffMode === 'split' ? 'is-active' : ''}" data-cd="diff-mode" data-m="split">双栏</button>` +
            `</div>` +
          `</div>` +
        `</div>` +
        `<div class="cd-diff-files">` +
          `<button type="button" class="cd-diff-file ${!state.selectedDiffFile ? 'is-active' : ''}" data-cd="diff-pick" data-path="">` +
            `<span class="cd-file-name"><strong>全部文件（${files.length}）</strong></span>` +
          `</button>` +
          files.map((f) => {
            const st = f.status === '?' ? 'U' : f.status;
            return `<button type="button" class="cd-diff-file ${state.selectedDiffFile === f.path ? 'is-active' : ''}" data-cd="diff-pick" data-path="${esc(f.path)}" title="${esc(f.path)}">` +
              `<span class="cd-diff-badge is-${esc(st)}">${esc(f.status)}</span>` +
              `<span class="cd-file-name">${esc(f.path)}</span>` +
              `<span class="cd-diff-stat">${f.added ? `<span class="cd-stat-add">+${f.added}</span>` : ''}${f.removed ? `<span class="cd-stat-del">-${f.removed}</span>` : ''}</span>` +
            `</button>`;
          }).join('') +
        `</div>` +
        `<div class="cd-diff-cards">${cardsHtml}</div>`;
    }

    host.innerHTML =
      `<div class="cd-head">` +
        `<div class="cd-head-left"><span>Git 改动</span>${d?.branch ? `<span class="cd-branch-pill" title="${esc(d.branch)}">${esc(d.branch)}</span>` : ''}</div>` +
        `<div class="cd-head-actions">` +
          (allFiles.length ? `<button type="button" class="cd-btn" data-cd="diff-review" title="让当前主对话智能体审查这些改动">让AI审查</button>` : '') +
          `<button type="button" class="cd-btn" data-cd="diff-refresh" title="刷新 Diff">↻</button>` +
          `<button type="button" class="cd-btn" data-cd="close-side" title="关闭">×</button>` +
        `</div>` +
      `</div>` +
      bodyHtml;
    const fileList = host.querySelector('.cd-diff-files'), cards = host.querySelector('.cd-diff-cards');
    if (fileList) fileList.scrollTop = fileScroll;
    if (cards && !state.selectedDiffFile) cards.scrollTop = cardScroll;
  }

  // ---- 5. Side Chat Pro Drawer ----
  const isSideBusy = (status) => ['running', 'desktop_running', 'mobile_running', 'in_progress', 'in-progress', 'inProgress', 'active', 'streaming', 'started', 'compacting', 'desktop_compacting', 'mobile_compacting'].includes(status);

  function buildSideChatRows(items, cur, wb, Md) {
    const out = [];
    let stepRun = [];
    const stepTypes = new Set(['reasoning', 'plan', 'commandExecution', 'fileChange', 'mcpToolCall', 'collabAgentToolCall', 'toolImages', 'imageView', 'imageGeneration']);
    const kindLabels = { reasoning: '思考', plan: '计划', commandExecution: '命令', fileChange: '改文件', mcpToolCall: '工具', collabAgentToolCall: '子智能体', toolImages: '图片', imageView: '图片', imageGeneration: '生图' };
    const flushSteps = () => {
      if (!stepRun.length) return;
      const lines = stepRun.map((s) => {
        const tag = kindLabels[s.type] || '步骤';
        const detail = s.title || s.command || (s.files?.length ? `修改 ${s.files.length} 个文件` : String(s.text || s.output || '').trim().split(/\r?\n/)[0]?.slice(0, 72)) || '';
        return `<div class="cd-sc-step-row"><span class="cd-sc-step-tag">${esc(tag)}</span><span>${esc(detail || '已执行')}</span></div>`;
      }).join('');
      out.push(
        `<details class="cd-sc-steps">` +
          `<summary><span>执行过程 · ${stepRun.length} 项操作</span></summary>` +
          `<div class="cd-sc-steps-body">${lines}</div>` +
        `</details>`
      );
      stepRun = [];
    };
    const slice = (items || []).slice(-60);
    for (const it of slice) {
      if (!it || it.type === 'hidden' || it.type === 'queuedInstruction') continue;
      if (it.type === 'userMessage' || it.type === 'agentMessage') {
        const text = String(it.text || '').trim();
        const gallery = wb?.renderImageGallery ? wb.renderImageGallery(it, cur.id, it.type === 'userMessage' ? 'is-user-imgs' : 'is-agent-imgs') : '';
        if (!text && !gallery) continue;
        flushSteps();
        const isUser = it.type === 'userMessage';
        const body = isUser ? esc(it.text || '') : (Md?.renderMarkdown ? Md.renderMarkdown(it.text || '') : esc(it.text || ''));
        const logo = !isUser && wb?.agentLogo ? wb.agentLogo(cur.backend, 'is-xs') : '';
        out.push(
          `<div data-source-cwd="${esc(cur.cwd || '')}" class="cd-sc-msg ${isUser ? 'is-user' : 'is-agent'}">` +
            `<div class="cd-sc-meta">${logo}<span>${isUser ? '你' : esc(wb?.agentInfo?.(cur.backend)?.short || cur.backend)}</span></div>` +
            (body ? `<div class="cd-sc-bubble">${body}</div>` : '') + gallery +
          `</div>`
        );
      } else if (it.type === 'turnError') {
        flushSteps();
        out.push(`<div class="cd-sc-error">执行报错：${esc(String(it.text || '').slice(0, 260))}</div>`);
      } else if (stepTypes.has(it.type)) {
        const text = String(it.text || '').trim();
        if ((it.type === 'reasoning' || it.type === 'plan') && (!text || text === '[]' || text === '{}' || text === 'AskUserQuestion')) continue;
        stepRun.push(it);
      }
    }
    flushSteps();
    return out.slice(-36).join('');
  }

  async function loadAndRenderSideChat() {
    const scope = ensureCurrentScope();
    const wb = root.KhWorkbench;
    const ctx = wb?.getContext?.() || {};
    const threads = ctx.threads || state.threads || [];
    if (!state.sideThreadId || !threads.some((t) => t.id === state.sideThreadId)) {
      const other = threads.find((t) => t.id !== ctx.selectedId) || threads[0];
      state.sideThreadId = other?.id || null;
    }
    const id = state.sideThreadId;
    const request = ++state.sideRequest;
    if (state.sideItemsId !== id) {
      state.sideItems = [];
      state.sideStream = null;
    }
    state.sideItemsId = id;
    state.sideError = '';
    if (!id || !wb?.api) { state.sideLoading = false; renderSideChatDrawer(); return; }
    state.sideLoading = true;
    renderSideChatDrawer();
    try {
      const res = await wb.api('GET', `/workbench/threads/${encodeURIComponent(state.sideThreadId)}/items?limit=40`);
      if (currentScopeKey !== scope || state.sideRequest !== request) return;
      state.sideItems = Array.isArray(res?.items) ? res.items : [];
      state.sideStream = res?.stream && (res.stream.text || res.stream.reasoning) ? res.stream : null;
      const pending = state.sidePending.get(id) || [];
      const consumed = new Set();
      state.sidePending.set(id, pending.filter(m => {
        const it = state.sideItems.find(it => it.type === 'userMessage' && !m.seen.has(it.id) && !consumed.has(it.id) && (it.raw?.requestId === m.id || it.text === m.text));
        if (!it) return true;
        consumed.add(it.id);
        for (const entry of pending) entry.seen.add(it.id);
        return false;
      }));
    } catch (err) {
      if (currentScopeKey === scope && state.sideRequest === request) state.sideError = String(err?.message || err);
    } finally {
      if (currentScopeKey === scope && state.sideRequest === request) {
        state.sideLoading = false;
        renderSideChatDrawer();
      }
    }
  }

  function buildSideLiveHtml(cur, wb, Md) {
    if (!cur || !state.sideStream || (!state.sideStream.text && !state.sideStream.reasoning)) return '';
    return `<div data-source-cwd="${esc(cur.cwd || '')}" class="cd-sc-msg is-agent is-streaming cd-side-live">` +
      `<div class="cd-sc-meta">${wb?.agentLogo ? wb.agentLogo(cur.backend, 'is-xs') : ''}<span>${esc(wb?.agentInfo?.(cur.backend)?.short || cur.backend)} · 实时输出中…</span></div>` +
      `<div class="cd-sc-bubble">${state.sideStream.text ? (Md?.renderMarkdown ? Md.renderMarkdown(state.sideStream.text) : esc(state.sideStream.text)) : '<span class="subtle">正在思考…</span>'}<span class="wb-stream-cursor"></span></div>` +
    `</div>`;
  }

  function patchSideChatLive() {
    const streamEl = $('cd-sidechat-stream');
    if (!streamEl || streamEl.dataset.thread !== state.sideThreadId) {
      renderSideChatDrawer();
      return;
    }
    const wb = root.KhWorkbench;
    const Md = root.KhWorkbenchMd;
    const ctx = wb?.getContext?.() || {};
    const threads = ctx.threads || state.threads || [];
    const cur = threads.find((t) => t.id === state.sideThreadId);
    if (!cur) {
      renderSideChatDrawer();
      return;
    }
    const stickBottom = streamEl.scrollHeight - streamEl.clientHeight - streamEl.scrollTop <= 24;
    const hasLive = Boolean(state.sideStream && (state.sideStream.text || state.sideStream.reasoning));
    let liveEl = streamEl.querySelector('.cd-side-live');
    if (!hasLive) {
      if (liveEl) liveEl.remove();
      return;
    }
    const emptyEl = streamEl.querySelector('.cd-empty');
    if (emptyEl) emptyEl.remove();
    const bubbleHtml = `${state.sideStream.text ? (Md?.renderMarkdown ? Md.renderMarkdown(state.sideStream.text) : esc(state.sideStream.text)) : '<span class="subtle">正在思考…</span>'}<span class="wb-stream-cursor"></span>`;
    if (!liveEl) {
      const tpl = document.createElement('template');
      tpl.innerHTML = buildSideLiveHtml(cur, wb, Md);
      liveEl = tpl.content.firstElementChild;
      if (liveEl) streamEl.appendChild(liveEl);
    } else {
      const bubble = liveEl.querySelector('.cd-sc-bubble');
      if (bubble) bubble.innerHTML = bubbleHtml;
      else liveEl.outerHTML = buildSideLiveHtml(cur, wb, Md);
    }
    if (stickBottom) streamEl.scrollTop = streamEl.scrollHeight;
  }

  function renderSideChatDrawer() {
    const host = $('chrome-side-content');
    if (!host || state.rightTool !== 'sidechat') return;
    const previous = $('cd-sidechat-stream');
    const sameThread = previous?.dataset.thread === state.sideThreadId;
    if (sameThread && state.sideComposing) return;
    const keepScroll = sameThread && previous.scrollHeight - previous.clientHeight - previous.scrollTop > 24;
    const top = keepScroll ? previous.scrollTop : 0;
    const oldInput = $('cd-sidechat-input');
    const cursor = sameThread && oldInput && oldInput === document.activeElement ? [oldInput.selectionStart, oldInput.selectionEnd] : null;
    const wb = root.KhWorkbench;
    const Md = root.KhWorkbenchMd;
    const ctx = wb?.getContext?.() || {};
    const threads = ctx.threads || state.threads || [];
    const cur = threads.find((t) => t.id === state.sideThreadId);
    const busy = Boolean(cur && isSideBusy(cur.status));

    const choices = threads.slice(0, 80);
    if (cur && !choices.some(t => t.id === cur.id)) choices.unshift(cur);
    const optsHtml = choices.map((t) => {
      const info = wb?.agentInfo?.(t.backend) || { short: t.backend || '' };
      const dot = isSideBusy(t.status) ? '● ' : '';
      return `<option value="${esc(t.id)}" ${t.id === state.sideThreadId ? 'selected' : ''}>${dot}[${esc(info.short)}] ${esc(t.title || t.id)}</option>`;
    }).join('');

    const lastAgentMsg = [...(state.sideItems || [])].reverse().find((it) => it.type === 'agentMessage' && it.text);
    const pending = state.sidePending.get(cur?.id) || [];
    const rowsHtml = cur ? buildSideChatRows(state.sideItems, cur, wb, Md) : '';
    const liveHtml = buildSideLiveHtml(cur, wb, Md);
    const streamHtml = state.sideLoading && !rowsHtml && !liveHtml
      ? '<div class="cd-empty">加载对话中…</div>'
      : !cur
        ? '<div class="cd-empty">暂无可打开的对话。</div>'
        : !rowsHtml && !liveHtml && !pending.length
          ? '<div class="cd-empty">该会话暂无消息记录，可在下方直接发送。</div>'
          : rowsHtml + pending.map(m => `<div class="cd-sc-msg is-user"><div class="cd-sc-meta"><span>你 · ${esc(m.status)}</span>${m.failed ? `<button type="button" class="cd-btn" data-cd="sidechat-dismiss-pending" data-id="${esc(m.id)}" title="移除未确认消息">×</button>` : ''}</div><div class="cd-sc-bubble">${esc(m.text)}</div></div>`).join('') + liveHtml;

    const curLogo = cur && AGENT_META[cur.backend] ? `<img src="${AGENT_META[cur.backend].logo}" alt="" style="width:14px;height:14px;border-radius:3px;">` : '';
    const sending = Boolean(cur && state.sideSending.has(cur.id));
    const stopping = Boolean(cur && state.sideStopping.has(cur.id));
    const composeBtns = busy
      ? `<button type="button" class="cd-btn primary" data-cd="sidechat-steer" ${!cur || sending ? 'disabled' : ''} title="插入当前这一轮 (Enter)">引导</button>` +
        `<button type="button" class="cd-btn" data-cd="sidechat-queue" ${!cur || sending ? 'disabled' : ''} title="本轮结束后自动发送">排队</button>` +
        `<button type="button" class="cd-btn danger" data-cd="sidechat-stop" ${stopping ? 'disabled' : ''} title="停止当前运行">${stopping ? '停止中' : '停止'}</button>`
      : `<button type="button" class="cd-btn primary" data-cd="sidechat-send" ${!cur || sending ? 'disabled' : ''}>发送</button>`;
    host.innerHTML =
      `<div class="cd-head">` +
        `<div class="cd-head-left">${curLogo}<span>副对话</span>${busy ? '<span class="wb-pulse-dot running" title="运行中"></span>' : ''}</div>` +
        `<div class="cd-head-actions">` +
          (lastAgentMsg ? `<button type="button" class="cd-btn" data-cd="sidechat-handoff" title="将副对话最新回复转入主对话输入框">转主窗</button>` : '') +
          (cur ? `<button type="button" class="cd-btn" data-cd="sidechat-swap" title="互换主副对话">互换</button>` : '') +
          `<button type="button" class="cd-btn" data-cd="sidechat-refresh" title="刷新">↻</button>` +
          `<button type="button" class="cd-btn" data-cd="close-side" title="关闭">×</button>` +
        `</div>` +
      `</div>` +
      `<div class="cd-sidechat-pick">` +
        `<select id="cd-sidechat-select" class="cd-sidechat-select">${optsHtml || '<option value="">无可用会话</option>'}</select>` +
      `</div>` +
      (state.sideError ? `<div class="cd-tool-error" role="alert">读取失败 · ${esc(state.sideError)} <button class="cd-btn" data-cd="sidechat-refresh">重试</button></div>` : '') +
      `<div id="cd-sidechat-stream" class="cd-sidechat-stream" data-thread="${esc(cur?.id || '')}">${streamHtml}</div>` +
      `<div class="cd-sidechat-compose">` +
        `<textarea id="cd-sidechat-input" class="cd-sidechat-input" rows="1" placeholder="${cur ? `给 ${esc(wb?.agentInfo?.(cur.backend)?.short || '')} ${busy ? '发引导消息' : '发消息'} (Enter)` : '请先选择会话'}" ${!cur ? 'disabled' : ''}>${esc(state.sideDrafts.get(cur?.id) || '')}</textarea>` +
        `<div class="cd-sidechat-btns">${composeBtns}</div>` +
      `</div>`;

    wb?.hydrateVisibleImages?.(host);
    const stream = $('cd-sidechat-stream');
    if (stream) stream.scrollTop = keepScroll ? top : stream.scrollHeight;
    const input = $('cd-sidechat-input');
    if (input?.value) input.style.height = `${Math.min(130, Math.max(34, input.scrollHeight))}px`;
    if (cursor) { input.focus({preventScroll:true}); input.setSelectionRange(...cursor); }
  }

  async function sendSideChat(mode = 'auto') {
    const wb = root.KhWorkbench;
    const input = $('cd-sidechat-input');
    const text = input?.value.trim() || '';
    const threads = wb?.getContext?.()?.threads || state.threads || [];
    const cur = threads.find((t) => t.id === state.sideThreadId);
    const scope = ensureCurrentScope();
    const sendingSet = state.sideSending;
    const draftsMap = state.sideDrafts;
    const pendingMap = state.sidePending;
    if (!wb?.api || !cur || !text || sendingSet.has(cur.id)) return;
    const busy = isSideBusy(cur.status);
    const action = mode === 'steer' || (mode === 'auto' && busy) ? 'turn.steer' : 'turn.start';
    const entry = { id: crypto.randomUUID(), text, status: mode === 'queue' ? '正在排队' : '正在发送', failed: false, seen: new Set(state.sideItems.map(it => it.id)) };
    pendingMap.set(cur.id, [...(pendingMap.get(cur.id) || []), entry]);
    sendingSet.add(cur.id);
    draftsMap.delete(cur.id);
    input.value = '';
    renderSideChatDrawer();
    try {
      const res = await wb.api('POST', '/workbench/command', {
        action,
        threadId: cur.id,
        args: { threadId: cur.id, text, requestId: entry.id, backend: cur.backend, title: cur.title, deliveryReceipt: true, ...(mode === 'queue' ? { preferQueue: true } : {}) },
      });
      if (res?.result?.uncertain || res?.result?.accepted === false && !res?.result?.queued) throw new Error(res.result.reason || '电脑尚未确认送达');
      entry.status = res?.result?.queued ? '已排队' : action === 'turn.steer' ? '已引导' : '已提交';
      if (currentScopeKey === scope && state.sideThreadId === cur.id && state.rightTool === 'sidechat') await loadAndRenderSideChat();
    } catch (err) {
      entry.status = '发送未确认 · ' + String(err?.message || err);
      entry.failed = true;
      draftsMap.set(cur.id, [draftsMap.get(cur.id), text].filter(Boolean).join('\n'));
    } finally {
      sendingSet.delete(cur.id);
      if (currentScopeKey === scope && state.rightTool === 'sidechat') renderSideChatDrawer();
    }
  }

  async function stopSideChat() {
    const wb = root.KhWorkbench;
    const threads = wb?.getContext?.()?.threads || state.threads || [];
    const cur = threads.find((t) => t.id === state.sideThreadId);
    const scope = ensureCurrentScope();
    const stoppingSet = state.sideStopping;
    if (!wb?.api || !cur || stoppingSet.has(cur.id)) return;
    stoppingSet.add(cur.id);
    renderSideChatDrawer();
    try {
      await wb.api('POST', '/workbench/command', {
        action: 'turn.stop',
        threadId: cur.id,
        args: { threadId: cur.id, backend: cur.backend, title: cur.title },
      });
      root.toast?.('已请求停止副对话');
      if (currentScopeKey === scope && state.sideThreadId === cur.id && state.rightTool === 'sidechat') await loadAndRenderSideChat();
    } catch (err) {
      root.toast?.(`停止失败：${err?.message || err}`);
    } finally {
      stoppingSet.delete(cur.id);
      if (currentScopeKey === scope && state.rightTool === 'sidechat') renderSideChatDrawer();
    }
  }

  // ---- Resizers ----
  function bindResizers() {
    const vHandle = $('chrome-side-resizer');
    const sideDrawer = $('chrome-side-drawer');
    if (vHandle && sideDrawer) {
      vHandle.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
        vHandle.classList.add('is-dragging');
        const pointerId = e.pointerId;
        try { vHandle.setPointerCapture?.(pointerId); } catch {}
        const startX = e.clientX;
        const startW = sideDrawer.getBoundingClientRect().width;
        let ended = false;
        const onMove = (ev) => {
          const next = Math.max(300, Math.min(window.innerWidth * 0.68, startW + (startX - ev.clientX)));
          sideDrawer.style.flexBasis = `${next}px`;
          sideDrawer.style.width = `${next}px`;
        };
        const onUp = () => {
          if (ended) return;
          ended = true;
          vHandle.classList.remove('is-dragging');
          try {
            if (pointerId != null && (!vHandle.hasPointerCapture || vHandle.hasPointerCapture(pointerId))) {
              vHandle.releasePointerCapture?.(pointerId);
            }
          } catch {}
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          window.removeEventListener('blur', onUp);
          vHandle.removeEventListener('lostpointercapture', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        window.addEventListener('blur', onUp);
        vHandle.addEventListener('lostpointercapture', onUp);
      });
    }

  }

  // ---- Init & Event Wiring ----
  function init() {
    document.addEventListener('contextmenu', event => linkMenu(event, false), true);
    document.addEventListener('keydown', event => {
      if (!event.isComposing && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) linkMenu(event, true);
    }, true);
    applySidebarState();
    bindResizers();
    mountUsageTrigger();

    $('chrome-toggle-sidebar')?.addEventListener('click', () => toggleSidebar());
    $('chrome-help-btn')?.addEventListener('click', () => {
      const ver = $('desktop-version')?.textContent || '';
      const hv = $('chrome-help-version');
      if (hv) hv.textContent = ver ? `v${ver}` : '';
      $('chrome-help-dialog')?.classList.remove('hidden');
    });
    $('chrome-help-diag')?.addEventListener('click', () => {
      $('chrome-help-dialog')?.classList.add('hidden');
      $('diagnostics-button')?.click();
    });
    $('sidebar-brand-home')?.addEventListener('click', () => root.KhProfiles?.navigate?.('workbench'));

    $('app-titlebar')?.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || event.detail > 2) return;
      if (event.target.closest('button, a[href], input, select, textarea, [role="button"], [contenteditable="true"]')) return;
      event.preventDefault();
      winAction(event.detail === 2 ? 'toggle_maximize' : 'start_dragging');
    });

    $('win-min-btn')?.addEventListener('click', () => winAction('minimize'));
    $('win-max-btn')?.addEventListener('click', () => winAction('toggle_maximize'));
    $('win-close-btn')?.addEventListener('click', () => winAction('close'));
    winAction('is_maximized');

    document.querySelectorAll('.tb-tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.usagePopoverOpen) closeUsagePopover();
        toggleTool(btn.dataset.tool);
      });
    });

    // Click quota pill -> toggle rich floating detail popover (NOT jumping pages)
    $('chrome-quotas')?.addEventListener('click', (e) => {
      const pill = e.target.closest('[data-quota-id]');
      if (!pill) return;
      e.stopPropagation();
      if (state.usagePopoverOpen) closeUsagePopover();
      const id = pill.dataset.quotaId;
      if (state.openQuotaId === id) {
        closeQuotaPopover();
      } else {
        state.openQuotaId = id;
        state.quotaAnchorRect = pill.getBoundingClientRect();
        renderTitlebarQuotas();
        renderQuotaPopover();
      }
    });

    document.addEventListener('click', (e) => {
      if (state.openQuotaId && !e.target.closest('#chrome-quota-pop') && !e.target.closest('#chrome-quotas')) {
        closeQuotaPopover();
      }
    });

    // All Markdown surfaces share external navigation; avoid opening a WebView popup.
    document.addEventListener('click', e => {
      const link = e.target.closest('a[data-external-url]');
      if (!link) return;
      e.preventDefault();
      if (openLinkedMedia(link.dataset.externalUrl)) return;
      invoke('workbench_open_url', { url: link.dataset.externalUrl }).catch(err => root.toast?.(String(err)));
    });

    // Right Drawer Delegation
    $('chrome-side-drawer')?.addEventListener('error', e => {
      if (!e.target.matches('video.cd-media-resource, audio.cd-media-resource, img.cd-preview-image')) return;
      const tab = state.openTabs.find(item => item.key === state.activeTabKey);
      if (!tab) return;
      const box = e.target.parentElement;
      if (box.querySelector('.cd-media-error')) return;
      e.target.hidden = true;
      const description = document.createElement('p');
      description.className = 'cd-media-error';
      description.role = 'status';
      description.textContent = '无法显示此文件。可从上方菜单用默认应用打开。';
      if (tab.gallery) description.textContent = '图片暂不可用。';
      box.append(description);
    }, true);
    $('chrome-side-drawer')?.addEventListener('click', (e) => {
      const image = e.target.closest('[data-action="open-lightbox"]');
      if (image) { root.KhWorkbench?.openGallery(image); return; }
      const copy = e.target.closest('[data-copy-code]');
      if (copy) {
        navigator.clipboard.writeText(decodeURIComponent(copy.dataset.copyCode))
          .then(() => {
            copy.textContent = '已复制';
            copy.classList.add('is-copied');
            setTimeout(() => { copy.textContent = '复制'; copy.classList.remove('is-copied'); }, 1600);
          })
          .catch(() => root.toast?.('复制失败'));
        return;
      }
      // Allow clicking file links inside Side Chat or Markdown preview too!
      const fileLink = e.target.closest('[data-open-path]');
      if (fileLink) {
        const file = inlineFileTarget(fileLink);
        openFileInViewer(file.path, { ...file, collapseTree: true });
        return;
      }

      const btn = e.target.closest('[data-cd]');
      if (!btn) return;
      const act = btn.dataset.cd;
      if (act === 'close-side') { openRightTool(null); return; }
      // Browser
      if (act === 'browser-ext') { invoke('workbench_open_url', { url: state.browserUrl }).catch(err => root.toast?.(String(err))); return; }
      if (act === 'browser-back' && state.browserIdx > 0) { state.browserIdx -= 1; navigateBrowser(state.browserHistory[state.browserIdx], false); return; }
      if (act === 'browser-fwd' && state.browserIdx < state.browserHistory.length - 1) { state.browserIdx += 1; navigateBrowser(state.browserHistory[state.browserIdx], false); return; }
      if (act === 'browser-reload') { const f = $('cd-browser-frame'); if (f) f.src = f.src; return; }
      if (act === 'browser-preset') { navigateBrowser(btn.dataset.url, true); return; }
      if (act === 'browser-vp') { state.browserViewport = btn.dataset.vp; sizeBrowserPreview(); return; }
      if (act === 'browser-zoom') { state.browserZoom = Number(btn.dataset.z) || 1; sizeBrowserPreview(); return; }
      // Files & Code Viewer
      if (act === 'files-refresh') { loadAndRenderFiles(); return; }
      if (act === 'files-toggle-tree') { state.treeHidden = !state.treeHidden; renderFilesDrawer(); return; }
      if (act === 'files-explorer') { const cwd = activeCwd(); if (cwd) invoke('workbench_open_path', { path: cwd, kind: 'explorer' }).catch(err => root.toast?.(String(err))); return; }
      if (act === 'dir-toggle') {
        const p = btn.dataset.path;
        if (state.expandedDirs.has(p)) state.expandedDirs.delete(p);
        else state.expandedDirs.add(p);
        renderFilesDrawer();
        return;
      }
      if (act === 'file-open') { openFileInViewer(btn.dataset.path); return; }
      if (act === 'tab-close') {
        e.stopPropagation();
        const k = btn.dataset.key;
        const index = state.openTabs.findIndex(tab => tab.key === k);
        if (index >= 0) closeFilePreview(state.openTabs.splice(index, 1)[0]);
        if (state.activeTabKey === k) state.activeTabKey = state.openTabs[state.openTabs.length - 1]?.key || null;
        if (!state.openTabs.length) state.treeHidden = false;
        renderFilesDrawer();
        return;
      }
      if (act === 'tab-select') { state.activeTabKey = btn.dataset.key; renderFilesDrawer(); return; }
      if (act === 'image-step' || act === 'image-zoom' || act === 'file-open-default') {
        const tab = state.openTabs.find(item => item.key === state.activeTabKey);
        if (!tab) return;
        if (act === 'image-step' && tab.gallery) {
          const { index, images } = tab.gallery;
          showGalleryImage(tab, (index + Number(btn.dataset.dir) + images.length) % images.length);
        } else if (act === 'image-zoom') {
          tab.zoomImage = !tab.zoomImage;
          renderFilesDrawer();
        } else if (act === 'file-open-default' && !tab.gallery) {
          const open = tab.linkedUrl ? invoke('workbench_open_url', { url: tab.linkedUrl })
            : invoke('workbench_open_path', { path: tab.fullPath, cwd: tab.cwd, kind: 'default-app' });
          open.catch(err => root.toast?.(String(err)));
        }
        return;
      }
      if (act === 'html-source' || act === 'html-preview' || act === 'html-refresh') {
        const tab = state.openTabs.find(item => item.key === state.activeTabKey);
        if (!tab) return;
        if (act === 'html-source') {
          tab.htmlPreview = false;
          closeHtmlPreview(tab);
          renderFilesDrawer();
        } else if (act === 'html-refresh' && tab.htmlSession) {
          const frame = document.querySelector('.cd-html-preview');
          if (frame) frame.src = tab.htmlSession.url;
        } else {
          openHtmlPreview(tab);
        }
        return;
      }
      if (act === 'file-toggle-md') {
        const t = state.openTabs.find((x) => x.key === state.activeTabKey);
        if (t) { t.mdPreview = !t.mdPreview; renderFilesDrawer(); }
        return;
      }
      if (act === 'md-theme') return;
      if (act === 'file-copy') {
        const t = state.openTabs.find((x) => x.key === state.activeTabKey);
        if (t?.content) navigator.clipboard.writeText(t.content).then(() => root.toast?.('已复制文件内容')).catch(() => root.toast?.('复制失败'));
        return;
      }
      if (act === 'file-cite') {
        const t = state.openTabs.find((x) => x.key === state.activeTabKey);
        if (t) {
          const path = t.cwd === activeCwd() ? t.path : t.fullPath;
          const ref = t.lineStart ? `${path}:${t.lineStart}${t.lineEnd && t.lineEnd !== t.lineStart ? `-${t.lineEnd}` : ''}` : path;
          insertIntoMainComposer(`请查看 \`${ref}\` `);
        }
        return;
      }
      if (act === 'file-reveal') {
        const t = state.openTabs.find((x) => x.key === state.activeTabKey);
        if (t?.fullPath) invoke('workbench_open_path', { path: t.fullPath, kind: 'explorer' }).catch(err => root.toast?.(String(err)));
        return;
      }
      // Diff
      if (act === 'diff-refresh') { loadAndRenderDiff(); return; }
      if (act === 'diff-pick') { state.selectedDiffFile = btn.dataset.path || null; renderDiffDrawer(); return; }
      if (act === 'diff-filter') { state.diffFilter = btn.dataset.f; state.selectedDiffFile = null; renderDiffDrawer(); return; }
      if (act === 'diff-mode') { state.diffMode = btn.dataset.m; renderDiffDrawer(); return; }
      if (act === 'diff-open-file') { openFileInViewer(btn.dataset.path, { collapseTree: true }); return; }
      if (act === 'diff-review') {
        const files = (state.diffData?.files || []).slice(0, 12).map((f) => f.path).join('、');
        insertIntoMainComposer(`请审查当前 Git 工作区改动（${files}），重点检查潜在 bug、边界条件和回归风险。`);
        return;
      }
      // Side Chat
      if (act === 'sidechat-refresh') { loadAndRenderSideChat(); return; }
      if (act === 'sidechat-send') { sendSideChat('auto'); return; }
      if (act === 'sidechat-steer') { sendSideChat('steer'); return; }
      if (act === 'sidechat-queue') { sendSideChat('queue'); return; }
      if (act === 'sidechat-stop') { stopSideChat(); return; }
      if (act === 'sidechat-dismiss-pending' && state.sideThreadId && btn.dataset.id) {
        const list = (state.sidePending.get(state.sideThreadId) || []).filter(m => m.id !== btn.dataset.id);
        state.sidePending.set(state.sideThreadId, list);
        renderSideChatDrawer();
        return;
      }
      if (act === 'sidechat-handoff') {
        const last = [...(state.sideItems || [])].reverse().find((it) => it.type === 'agentMessage' && it.text);
        if (last) insertIntoMainComposer(`【来自 Side Chat 的参考回复】\n${last.text.slice(0, 3000)}\n\n请基于以上内容继续：`);
        return;
      }
      if (act === 'sidechat-swap' && state.sideThreadId) {
        const mainId = root.KhWorkbench?.getContext?.()?.selectedId;
        const target = state.sideThreadId;
        const targetKey = `thread:${target}`;
        const targetSnap = scopeStates.get(targetKey) || createRightDrawerState();
        targetSnap.rightTool = 'sidechat';
        if (mainId && mainId !== target) targetSnap.sideThreadId = mainId;
        scopeStates.set(targetKey, targetSnap);
        root.KhProfiles?.navigate?.('workbench');
        root.KhWorkbench?.selectThread?.(target);
      }
    });

    $('chrome-side-drawer')?.addEventListener('submit', (e) => {
      if (e.target.id === 'cd-browser-form') {
        e.preventDefault();
        navigateBrowser($('cd-url-input')?.value || state.browserUrl, true);
      }
    });

    let fileSearchTimer = null;
    $('chrome-side-drawer')?.addEventListener('input', (e) => {
      if (e.target.id === 'cd-url-input') e.target.setCustomValidity('');
      else if (e.target.id === 'cd-files-search') {
        state.filesQuery = e.target.value;
        clearTimeout(fileSearchTimer);
        fileSearchTimer = setTimeout(() => loadAndRenderFiles(), 160);
      } else if (e.target.id === 'cd-sidechat-input') {
        state.sideDrafts.set(state.sideThreadId, e.target.value);
        e.target.style.height = 'auto';
        e.target.style.height = `${Math.min(130, Math.max(34, e.target.scrollHeight))}px`;
      }
    });

    $('chrome-side-drawer')?.addEventListener('change', (e) => {
      if (e.target.id === 'cd-sidechat-select') {
        state.sideThreadId = e.target.value || null;
        loadAndRenderSideChat();
      } else if (e.target.dataset?.cd === 'md-theme') {
        const next = e.target.value;
        if (!MD_READER_THEMES.some((item) => item.id === next)) return;
        state.mdReaderTheme = next;
        try { localStorage.setItem('khlink.mdReaderTheme', next); } catch {}
        const preview = $('chrome-side-drawer')?.querySelector('.cd-md-preview');
        if (preview) preview.dataset.mdTheme = next;
      }
    });

    $('chrome-side-drawer')?.addEventListener('keydown', (e) => {
      if (e.target.id === 'cd-sidechat-input' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendSideChat();
      }
    });
    $('chrome-side-drawer')?.addEventListener('compositionstart', e => {
      if (e.target.id === 'cd-sidechat-input') state.sideComposing = true;
    });
    $('chrome-side-drawer')?.addEventListener('compositionend', e => {
      if (e.target.id === 'cd-sidechat-input') {
        state.sideComposing = false;
        requestAnimationFrame(renderSideChatDrawer);
      }
    });

    // Global Shortcuts
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b' && !e.shiftKey && !e.altKey) {
        const tag = document.activeElement?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
          e.preventDefault();
          toggleSidebar();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key === '`') {
        e.preventDefault();
        toggleTool('terminal');
      } else if (e.key === 'Escape') {
        if (state.usagePopoverOpen) closeUsagePopover();
        else if (state.openQuotaId) closeQuotaPopover();
        else if (!$('chrome-help-dialog')?.classList.contains('hidden')) $('chrome-help-dialog')?.classList.add('hidden');
        else if (!e.isComposing && !e.target.closest?.('.terminal-xterm') && !document.querySelector('dialog[open],#wb-modal-root:not(:empty)') && e.target.closest?.('#chrome-side-drawer,#chrome-term-drawer')) {
          const tool = e.target.closest('#chrome-term-drawer') ? 'terminal' : state.rightTool;
          if (tool) { toggleTool(tool); document.querySelector(`.tb-tool-btn[data-tool="${tool}"]`)?.focus(); }
        }
      }
    });

    // Live refresh Side Chat when workbench events arrive for that thread
    if (root.__TAURI__?.event?.listen) {
      let sideTimer = null;
      root.__TAURI__.event.listen('workbench-event', (e) => {
        const evt = e?.payload;
        if (!evt || state.rightTool !== 'sidechat') return;
        if (evt.type === 'reconnected') {
          state.sideStream = null;
          clearTimeout(sideTimer);
          if (state.sideThreadId) loadAndRenderSideChat();
          return;
        }
        if (!state.sideThreadId || evt.threadId !== state.sideThreadId) return;
        if (evt.type === 'item.delta' || evt.type === 'stream.delta' || evt.type === 'turn.delta') {
          const payload = evt.payload || evt;
          if (payload.cleared) {
            state.sideStream = null;
            patchSideChatLive();
          } else if (payload.text !== undefined || payload.reasoning !== undefined) {
            state.sideStream = { ...(state.sideStream || {}), ...(payload.text !== undefined ? { text: payload.text } : {}), ...(payload.reasoning !== undefined ? { reasoning: payload.reasoning } : {}) };
            patchSideChatLive();
          }
          return;
        }
        if (['items.updated', 'history.updated', 'thread.status', 'turn.completed'].includes(evt.type)) {
          if (evt.type === 'turn.completed') state.sideStream = null;
          clearTimeout(sideTimer);
          sideTimer = setTimeout(() => loadAndRenderSideChat(), 220);
        }
      }).catch(() => {});
    }

    // Workbench context updates
    root.addEventListener('kh-workbench-context', (ev) => {
      const ctx = ev.detail || {};
      const prevCwd = state.cwd;
      const nextScope = contextScopeKey(ctx);
      state.cwd = ctx.cwd ?? state.cwd;
      state.threads = ctx.threads || state.threads;
      state.backends = ctx.backends || state.backends;
      root.khTokenDashboard?.setKnownBackends?.(state.backends);

      const dot = $('rail-home-dot');
      if (dot) dot.classList.toggle('hidden', !((ctx.urgentCount || 0) > 0 || (ctx.runningCount || 0) > 0));

      renderTitlebarQuotas();
      const scopeChanged = switchRightDrawerScope(nextScope);
      if (scopeChanged) {
        if (state.rightTool !== 'diff') loadAndRenderDiff(true);
      } else if (state.cwd !== prevCwd) {
        state.filesQuery = '';
        state.expandedDirs.clear();
        const localTab = state.openTabs.findLast(t => t.cwd === state.cwd);
        if (localTab) state.activeTabKey = localTab.key;
        else state.treeHidden = false;
        state.filesRequest += 1;
        state.filesLoading = false;
        state.filesData = null;
        state.diffData = null;
        state.selectedDiffFile = null;
        updateDiffBadge(0);
        loadAndRenderDiff(state.rightTool !== 'diff');
        if (state.rightTool === 'files') loadAndRenderFiles();
      }
      if (state.rightTool === 'sidechat' && (state.sideThreadId ? !state.threads.some(t => t.id === state.sideThreadId) : state.threads.length)) {
        loadAndRenderSideChat();
      }
    });

    refreshQuotas();
    state.quotaTimer = setInterval(() => { if (!document.hidden) refreshQuotas(); }, 30_000);
    state.diffPollTimer = setInterval(() => { if (!document.hidden && activeCwd()) loadAndRenderDiff(true); }, 20_000);
  }

  root.KhChrome = {
    openFile: (path, opts = {}) => openFileInViewer(path, { collapseTree: true, ...opts }),
    openImageGallery,
    toggleTool,
    refreshQuotas,
    openUsagePopover,
    closeUsagePopover,
    toggleUsagePopover,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof window === 'undefined' ? globalThis : window);
