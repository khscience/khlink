'use strict';
// Values come from the same KhLinkSkin that draws the surrounding native tabs.
window.applyWorkbenchTheme = ({ id, tokens }) => {
  const root = document.documentElement;
  const changed = root.dataset.skin !== id;
  root.dataset.skin = id;
  for (const [key, value] of Object.entries(tokens)) root.style.setProperty(key, value);
  try { localStorage.setItem('khlink.theme', JSON.stringify({ id, tokens })); } catch { /* applied again on the next start */ }
  // The chat theme draws different markup (avatars, bubbles), not just colors.
  if (changed) { window.KhWorkbench?.restyle?.(); renderMobileHead(); }
};

// The saved list paints before the app hands over the theme: start with the last one.
try {
  const last = JSON.parse(localStorage.getItem('khlink.theme') || 'null');
  if (last?.id && !document.documentElement.dataset.skin) {
    document.documentElement.dataset.skin = last.id;
    for (const [key, value] of Object.entries(last.tokens || {})) document.documentElement.style.setProperty(key, value);
  }
} catch { /* the app applies its theme once the page has loaded */ }

const requests = new Map();
let nextId = 0, sequence = 0, listening, started = false, pollGeneration = 0, tip;
let pollWake = null;
let resumeSyncPending = false;
function wakePoll() {
  const wake = pollWake;
  pollWake = null;
  wake?.();
}
function sleepPoll(ms) {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      if (pollWake === done) pollWake = null;
      resolve();
    };
    const timer = setTimeout(done, ms);
    pollWake = done;
  });
}
let lastDetailMeta = null;
let dismissRailActions = () => false;
let workbenchConnection = 'connecting';
function updateConnection(next) {
  if (workbenchConnection === next) return;
  workbenchConnection = next;
  if (lastDetailMeta) renderMobileHead();
}
const statusLine = document.querySelector('#mobile-status');
const headTitle = document.querySelector('#mobile-head-title');
const headSub = document.querySelector('#mobile-head-sub');
const headLogo = document.querySelector('#mobile-head-logo');
const headDot = document.querySelector('#mobile-head-dot');
const moreBtn = document.querySelector('#mobile-more');
const sheetRoot = document.querySelector('#mobile-sheet-root');
const escHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

window.toast = message => {
  const el = document.querySelector('#mobile-toast');
  el.hidden = false; el.textContent = message;
  clearTimeout(tip); tip = setTimeout(() => { el.hidden = true; }, 3300);
};

function request(method, route, body) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    requests.set(id, { resolve, reject });
    KhAndroid.send(id, method, route, JSON.stringify(body || {}));
  });
}

// Schedule the next page only while its reader is visible. The shared history
// reader owns in-flight requests and cached pages across visits.
let nextHistoryPage = null;
function forgetNextHistory() {
  clearTimeout(nextHistoryPage?.timer);
  nextHistoryPage = null;
}
function historyScope() {
  return typeof KhAndroid.workbenchScope === 'function' ? KhAndroid.workbenchScope() : 'web';
}
function prepareHistory(routes, loadPageBatch) {
  if (!routes.length || document.hidden || !document.body.classList.contains('detail')) return;
  const key = JSON.stringify(routes), scope = historyScope();
  if (!scope || (nextHistoryPage?.key === key && nextHistoryPage.scope === scope)) return;
  forgetNextHistory();
  const page = {key, scope};
  nextHistoryPage = page;
  page.timer = setTimeout(() => {
    if (document.hidden || !document.body.classList.contains('detail') || scope !== historyScope()) return;
    // The foreground read will retry a failed prefetch and report any error.
    void loadPageBatch().catch(() => {});
  }, 350);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    forgetNextHistory();
    return;
  }
  if (!started) return;
  resumeSyncPending = true;
  const gen = ++pollGeneration;
  wakePoll();
  void poll(gen);
});

window.acceptWorkbench = (id, ok, json) => {
  const pending = requests.get(id);
  if (!pending) return;
  requests.delete(id);
  if (!ok) return pending.reject(new Error(json));
  try { pending.resolve(JSON.parse(json).value); } catch (error) { pending.reject(error); }
};

async function poll(gen = ++pollGeneration) {
  started = true;
  let interrupted = false;
  while (started && gen === pollGeneration) {
    if (document.hidden) { await sleepPoll(1000); continue; }
    const needsResumeSync = resumeSyncPending;
    const timeout = needsResumeSync ? 1000 : 15000;
    try {
      const reply = await request('GET', '/workbench/events?since=' + sequence + '&timeout=' + timeout);
      if (!started || gen !== pollGeneration) return;
      updateConnection('online');
      if (needsResumeSync || interrupted || reply.reset || reply.seq < sequence || reply.events?.[0]?.seq > sequence + 1) {
        resumeSyncPending = false;
        listening?.({ payload: { type: 'reconnected' } });
      } else {
        for (const payload of reply.events || []) listening?.({ payload });
      }
      sequence = reply.seq;
      interrupted = false;
    } catch {
      if (!started || gen !== pollGeneration) return;
      interrupted = true;
      updateConnection('connecting');
      await sleepPoll(2500);
    }
  }
}

let preload = null;
function prefetchTimeline(groups) {
  const last = getLocal('last-group');
  if (!last || !groups?.some(g => g.id === last) || document.body.classList.contains('detail')) return;
  const route = '/workbench/groups/' + encodeURIComponent(last) + '/timeline?limit=40&detail=1';
  if (preload?.route === route || KhAndroid.peekRead?.(route)) return;
  const entry = {route, pending:request('GET', route, {})};
  preload = entry;
  const clear = () => { if (preload === entry) preload = null; };
  entry.pending.then(clear, clear);
}

window.__TAURI__ = {
  event: { listen: async (name, callback) => { listening = callback; } },
  core: {
    invoke: async (cmd, args = {}) => {
      if (cmd === 'workbench_start_events') { if (!started) void poll(); return; }
      if (cmd === 'workbench_focus_self') return;
      if (cmd === 'workbench_open_url' && args.url) {
        if (typeof KhAndroid.openUrl === 'function') { KhAndroid.openUrl(String(args.url)); return; }
      }
      if (cmd !== 'workbench_request') throw Error('此操作需要在电脑端完成');
      try {
        const pending = args.method === 'GET' && preload?.route === args.route ? preload.pending : null;
        if (args.method !== 'GET' || pending) preload = null;
        const result = await (pending || request(args.method, args.route, args.body));
        if (args.route === '/workbench/bootstrap') {
          if (!started || resumeSyncPending) sequence = result.seq;
          statusLine.hidden = true;
          statusLine.classList.remove('is-offline');
          updateConnection('online');
        }
        return result;
      } catch (e) {
        if (args.route === '/workbench/bootstrap') {
          statusLine.hidden = false;
          updateConnection('offline');
          statusLine.classList.add('is-offline');
          if (!statusLine.querySelector('button')) {
            statusLine.innerHTML = '<div><strong>工作台连接中断</strong><details><summary>连接详情</summary><span></span></details></div><button type="button">重试</button>';
            const retry = statusLine.querySelector('button');
            retry.onclick = refreshWorkbenchList;
          }
          statusLine.querySelector('details span').textContent = e.message || '请确认电脑上的连接器已启动。';
        }
        throw e;
      }
    }
  }
};

function currentDraftScope(viewOwner) {
  // An old WebView may still receive input while its replacement index loads.
  const id = historyScope();
  if (viewOwner !== undefined && viewOwner !== id) return '';
  return id ? 'khlink.workbench.v1:' + id + ':' : '';
}
function getLocal(key, viewOwner) {
  const scope = currentDraftScope(viewOwner);
  if (!scope) return null;
  try { return localStorage.getItem(scope + key); } catch { return null; }
}
function putLocal(key, value, viewOwner) {
  const scope = currentDraftScope(viewOwner);
  if (!scope) return;
  try {
    if (value) localStorage.setItem(scope + key, value);
    else localStorage.removeItem(scope + key);
  } catch { /* The running view still owns its in-memory draft. */ }
}
function syncComposerDraftState() {
  const input = document.getElementById('wb-composer-input');
  const box = input?.closest('.wb-composer-box');
  if (!box) return;
  const hasText = Boolean(input.value && input.value.trim().length > 0);
  const hasAttach = Boolean(document.querySelector('#wb-attach-chips:not([hidden]) :is(.wb-attach-chip, .wb-attach-thumb)'));
  box.classList.toggle('has-draft', hasText || hasAttach);
}

// Position the same Compose quota control used in single-agent chat beside the visible history.
let observedHistory, observedModal, railFrame = 0, lastRail = '';
function scheduleQuotaRail() {
  if (railFrame || typeof KhAndroid.setQuotaRail !== 'function') return;
  railFrame = requestAnimationFrame(() => {
    railFrame = 0;
    const thread = document.body.dataset.detailKind === 'thread' && lastDetailMeta;
    const stream = thread && document.getElementById('wb-stream');
    if (stream !== observedHistory) {
      if (observedHistory) railSize?.unobserve(observedHistory);
      observedHistory = stream;
      if (stream) railSize?.observe(stream);
    }
    const modal = document.getElementById('wb-modal-root');
    if (modal !== observedModal) {
      railModal.disconnect();
      observedModal = modal;
      if (modal) railModal.observe(modal, {childList:true});
    }
    const rect = stream && stream.getBoundingClientRect();
    const center = rect && (rect.top + rect.bottom) / 2;
    const visible = rect && rect.height >= 64 && ['codex','claude','antigravity'].includes(thread.backend) &&
      document.getElementById('mobile-sheet-root').hidden && !modal?.childElementCount &&
      stream.contains(document.elementFromPoint(rect.left + 5, center));
    const args = visible ? [thread.backend, thread.model || '', Math.round(center / window.innerHeight * 10000) / 10000] : ['', '', 0];
    const key = JSON.stringify(args);
    if (lastRail !== key) { lastRail = key; KhAndroid.setQuotaRail(...args); }
  });
}
const railSize = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleQuotaRail) : null;
const railModal = new MutationObserver(scheduleQuotaRail);
new MutationObserver(scheduleQuotaRail).observe(document.getElementById('mobile-sheet-root'), {attributes:true, attributeFilter:['hidden']});
window.addEventListener('resize', scheduleQuotaRail);

// Android can resize the WebView after focus has already moved to a field.
// Recheck its position during that resize so the IME cannot cover the field;
// only move the modal when necessary, leaving ordinary manual scrolling alone.
let revealFieldFrame = 0;
function revealFocusedModalField() {
  revealFieldFrame = 0;
  const field = document.activeElement;
  // The question card scrolls inside its own space, which shrinks with the keyboard.
  if (field?.matches('.wb-interact-tray .wb-question-custom')) { field.closest('.wb-q-custom-row, .wb-interact-actions').scrollIntoView({block:'nearest'}); return; }
  if (!field?.matches('#wb-modal-root textarea, #wb-modal-root input:not([type="checkbox"]):not([type="radio"])')) return;
  const modal = field.closest('.wb-modal');
  if (!modal) return;
  const rect = field.getBoundingClientRect(), bounds = modal.getBoundingClientRect();
  const viewport = window.visualViewport;
  const top = Math.max(bounds.top, viewport?.offsetTop || 0) + 12;
  const bottom = Math.min(bounds.bottom, viewport ? viewport.offsetTop + viewport.height : window.innerHeight) - 12;
  if (rect.top < top) modal.scrollTop += rect.top - top;
  else if (rect.bottom > bottom) modal.scrollTop += Math.min(rect.bottom - bottom, rect.top - top);
}
let revealFieldSettled = 0;
function scheduleFocusedModalField() {
  // Once more when the keyboard has stopped moving: the page can still be sizing on the first frame.
  clearTimeout(revealFieldSettled);
  revealFieldSettled = setTimeout(revealFocusedModalField, 220);
  if (!revealFieldFrame) revealFieldFrame = requestAnimationFrame(revealFocusedModalField);
}
document.addEventListener('focusin', scheduleFocusedModalField);
window.addEventListener('resize', scheduleFocusedModalField);
window.visualViewport?.addEventListener('resize', scheduleFocusedModalField);

// The chat theme's title bar is the name alone. A tap on it shows the
// connection and the model, as in the native conversation.
let headOpenFor = '';
const headCenter = document.querySelector('.mobile-head-center');
const headFolds = () => document.documentElement.dataset.skin === 'wechat' &&
  document.body.classList.contains('detail') && lastDetailMeta?.kind === 'thread';
function syncHeadDetails() {
  const folds = headFolds();
  const open = folds && Boolean(lastDetailMeta.id) && headOpenFor === lastDetailMeta.id;
  if (!open) headOpenFor = '';
  document.body.classList.toggle('head-open', open);
  if (folds) {
    headCenter.setAttribute('role', 'button');
    headCenter.setAttribute('aria-expanded', String(open));
    headCenter.setAttribute('aria-label', `${lastDetailMeta.title || '会话'}，${open ? '收起' : '显示'}连接和模型`);
  } else for (const name of ['role', 'aria-expanded', 'aria-label']) headCenter.removeAttribute(name);
}
headCenter.addEventListener('click', () => {
  if (!headFolds()) return;
  headOpenFor = headOpenFor ? '' : lastDetailMeta.id;
  syncHeadDetails();
});

// Where the minimal theme's model button sits: beside the connection, on the title bar's second row.
const headSize = new ResizeObserver(() => {
  document.body.style.setProperty('--head-state-width', Math.ceil(headSub.offsetWidth) + 'px');
  document.body.style.setProperty('--head-height', Math.ceil(headSub.closest('.mobile-head').offsetHeight) + 'px');
});
headSize.observe(headSub);
headSize.observe(headSub.closest('.mobile-head'));

function renderMobileHead() {
  scheduleQuotaRail();
  let layouts = document.getElementById('mobile-group-layout');
  if (!layouts) {
    layouts = document.createElement('div');
    layouts.id = 'mobile-group-layout';
    moreBtn.before(layouts);
    layouts.addEventListener('click', e => {
      const button = e.target.closest('[data-mode]');
      if (button) window.KhWorkbench?.setGroupLayout(button.dataset.mode);
    });
  }
  layouts.hidden = !(document.body.classList.contains('detail') && lastDetailMeta?.kind === 'group');
  if (!layouts.hidden) {
    const html = window.KhWorkbench?.layoutSwitchMarkup() || '';
    if (layouts._markup !== html) { layouts.innerHTML = html; layouts._markup = html; }
  }
  const inDetail = document.body.classList.contains('detail');
  document.body.dataset.detailKind = (inDetail && lastDetailMeta?.kind) ? lastDetailMeta.kind : '';
  document.body.dataset.detailBackend = inDetail && lastDetailMeta?.kind === 'thread' ? lastDetailMeta.backend || '' : '';
  syncHeadDetails();
  if (!inDetail || !lastDetailMeta) {
    headTitle.textContent = '协作工作台';
    headSub.hidden = true;
    headSub.innerHTML = '';
    headLogo.hidden = true;
    headDot.hidden = true;
    if (moreBtn) moreBtn.hidden = true;
    return;
  }
  const wechat = document.documentElement.dataset.skin === 'wechat';
  const memberCount = lastDetailMeta.kind === 'group' ? parseInt(lastDetailMeta.subtitle, 10) : NaN;
  // WeChat names a group with its head count: 群名(3).
  headTitle.textContent = (lastDetailMeta.title || '协作工作台') + (wechat && memberCount > 0 ? `(${memberCount})` : '');
  const light = workbenchConnection !== 'online' ? workbenchConnection : lastDetailMeta.waiting ? 'waiting' :
    lastDetailMeta.background ? 'background' : lastDetailMeta.busy ? 'busy' : 'online';
  const stateText = ({online:'电脑在线', waiting:'等你回复', busy:'正在运行', background:'后台运行中', connecting:'连接中', offline:'电脑离线'})[light];
  if (lastDetailMeta.kind === 'thread') {
    const muted = Boolean(lastDetailMeta.id && window.KhWorkbench?.isThreadMuted?.(lastDetailMeta.id));
    const agentLabel = lastDetailMeta.subtitle ? `<span class="m-sub-agent"> · ${escHtml(lastDetailMeta.subtitle)}</span>` : '';
    const muteLabel = muted ? ' · 已关闭提醒' : '';
    const stateLabel = `<span class="m-sub-dot is-${light}"></span><span class="m-sub-state is-${light}">${stateText}</span>${agentLabel}${muteLabel}`;
    headSub.innerHTML = stateLabel;
    headSub.hidden = false;
  } else if (lastDetailMeta.subtitle) {
    headSub.innerHTML = `<span class="m-sub-dot is-online"></span><span class="m-sub-state is-online">协作群</span> · ${escHtml(lastDetailMeta.subtitle)}`;
    headSub.hidden = false;
  } else {
    headSub.hidden = true;
  }
  const thread = lastDetailMeta.kind === 'thread';
  const codexSkin = document.documentElement.dataset.skin === 'codex';
  if (lastDetailMeta.logo && !(thread && codexSkin)) {
    headLogo.src = lastDetailMeta.logo;
    headLogo.hidden = false;
  } else {
    headLogo.hidden = true;
  }
  headDot.hidden = thread ? !(codexSkin || wechat) : !lastDetailMeta.busy;
  headDot.dataset.state = light;
  headDot.setAttribute('role', 'img');
  headDot.setAttribute('aria-label', stateText);
  headDot.classList.toggle('running', light === 'busy' || light === 'background');
  if (moreBtn) moreBtn.hidden = false;
  requestAnimationFrame(syncComposerDraftState);
}

let syncOverlay = () => {};
let afterSheet = null;
function closeSheet() {
  if (!sheetRoot || sheetRoot.hidden) return false;
  sheetRoot.hidden = true;
  sheetRoot.innerHTML = '';
  syncOverlay();
  const finish = afterSheet;
  afterSheet = null;
  finish?.();
  return true;
}

document.addEventListener('pointerdown', () => { document.documentElement.dataset.touch = ''; }, true);
document.addEventListener('keydown', ev => { if (/^(Tab|Arrow)/.test(ev.key)) delete document.documentElement.dataset.touch; }, true);

function showChoices(title, options, choose, {danger = false, active = -1, restoreFocus = null} = {}) {
  closeSheet();
  // A select intercepts mousedown, so the previously focused element can be
  // a text field. Returning focus to it would unexpectedly reopen the IME.
  const trigger = restoreFocus || document.activeElement;
  sheetRoot.hidden = false;
  sheetRoot.innerHTML = `<div class="mobile-sheet-backdrop" data-sheet-close="1"><section class="mobile-action-sheet" role="dialog" aria-modal="true" aria-label="${escHtml(title)}">
    <div class="mobile-sheet-head"><strong>${escHtml(title)}</strong></div><div class="mobile-sheet-list">
    ${options.map((o,i) => `<button type="button" class="mobile-sheet-item${i === active ? ' is-selected' : ''}${danger ? ' is-danger' : ''}" data-choice="${i}" ${o.disabled ? 'disabled' : ''} ${i === active ? 'aria-current="true"' : ''}>${escHtml(o.label)}</button>`).join('')}
    </div><button type="button" class="mobile-sheet-cancel" data-sheet-close="1">取消</button></section></div>`;
  const end = accepted => {
    if (trigger?.isConnected && trigger !== document.body) trigger.focus({preventScroll:true});
    choose(accepted);
  };
  afterSheet = () => end(null);
  sheetRoot.querySelector('.mobile-sheet-list').onclick = ev => {
    const btn = ev.target.closest('button[data-choice]:not(:disabled)');
    if (!btn) return;
    const index = Number(btn.dataset.choice);
    afterSheet = null;
    closeSheet();
    end(index);
  };
  const current = danger ? sheetRoot.querySelector('.mobile-sheet-cancel') :
    sheetRoot.querySelector('.is-selected') || sheetRoot.querySelector('.mobile-sheet-item:not(:disabled)');
  current?.focus({preventScroll:true});
  sheetRoot.querySelector('.is-selected')?.scrollIntoView({block:'nearest'});
}

function mobileConfirm(title, label) {
  return new Promise(resolve => showChoices(title, [{label}], index => resolve(index === 0), {danger:true}));
}

function pickSelect(select) {
  const options = Array.from(select.options);
  const group = document.querySelector('#wb-g-head')?.parentElement?.dataset.groupId;
  const member = select.closest('.wb-split-col')?.dataset.sourceThread;
  const title = select.getAttribute('aria-label') || select.closest('.wb-field')?.querySelector('label')?.textContent || '选择选项';
  showChoices(title, options.map(o => ({label:o.label, disabled:o.disabled || o.parentElement?.disabled})), index => {
    if (index === null) return;
    let target = select;
    if (!target.isConnected && member && document.querySelector('#wb-g-head')?.parentElement?.dataset.groupId === group) {
      target = document.querySelector(`.wb-split-col[data-source-thread="${CSS.escape(member)}"] select[data-action="member-pick"]`);
    }
    if (!target?.isConnected || target.disabled) return;
    const option = Array.from(target.options).find(o => o.value === options[index].value);
    if (!option || option.disabled || option.parentElement?.disabled || target.value === option.value) return;
    target.value = option.value;
    for (const event of ['input','change']) target.dispatchEvent(new Event(event, {bubbles:true}));
  }, {active:select.selectedIndex, restoreFocus:select});
}

// WebView's platform select dialog ignores the workbench skin. Keep the
// real select as the source of truth for validation, keyboard input and forms.
const sheetSelect = el => el.closest?.('#workbench-view select:not(:disabled):not([multiple])');
document.addEventListener('mousedown', ev => {
  if (sheetSelect(ev.target)) ev.preventDefault();
}, true);
document.addEventListener('click', ev => {
  const select = sheetSelect(ev.target);
  if (select) { ev.preventDefault(); ev.stopPropagation(); pickSelect(select); }
}, true);
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && !sheetRoot.hidden) {
    ev.preventDefault(); ev.stopImmediatePropagation(); closeSheet(); return;
  }
  const select = sheetSelect(ev.target);
  if (select && ['Enter',' ','ArrowDown','ArrowUp'].includes(ev.key)) {
    ev.preventDefault(); ev.stopPropagation(); pickSelect(select);
  }
}, true);

function copyTextNative(text) {
  const value = String(text ?? '');
  if (typeof KhAndroid.copyText === 'function') {
    KhAndroid.copyText(value);
    return;
  }
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(value).catch(() => {});
  }
}

async function openFilePreview(targetPath, { lineStart = 0, lineEnd = 0, cwd = '', threadId = '' } = {}) {
  const cleanPath = String(targetPath || '').trim();
  if (!cleanPath) return;
  // The phone has a real file viewer (Markdown reader, code, images, PDF):
  // open there, as a link in a single conversation does.
  if (typeof KhAndroid.openFile === 'function') {
    const absolute = /^([a-zA-Z]:[\\/]|[\\/]|~)/.test(cleanPath);
    const sep = cwd.includes('\\') ? '\\' : '/';
    const full = absolute || !cwd ? cleanPath : cwd.replace(/[\\/]+$/, '') + sep + cleanPath.replace(/^\.[\\/]/, '');
    KhAndroid.openFile(full, threadId || '');
    return;
  }
  const lineTag = lineStart > 0 ? (lineEnd > lineStart ? `#L${lineStart}-L${lineEnd}` : `#L${lineStart}`) : '';
  const citeRef = cleanPath + lineTag;
  sheetRoot.hidden = false;
  sheetRoot.innerHTML =
    `<div class="mobile-sheet-backdrop" data-sheet-close="1">` +
      `<div class="mobile-file-dialog" role="dialog" aria-label="文件预览">` +
        `<div class="mobile-file-head">` +
          `<div class="mobile-file-title"><strong>${escHtml(cleanPath.split(/[\\/]/).pop() || cleanPath)}</strong><span>${escHtml(citeRef)}</span></div>` +
          `<button type="button" class="mobile-file-close" data-sheet-close="1" aria-label="关闭">✕</button>` +
        `</div>` +
        `<div class="mobile-file-body"><div class="mobile-file-loading">正在从电脑读取文件…</div></div>` +
      `</div>` +
    `</div>`;
  try {
    const qs = new URLSearchParams({ path: cleanPath });
    if (cwd) qs.set('cwd', cwd);
    if (threadId) qs.set('threadId', threadId);
    const data = await request('GET', `/workbench/file?${qs.toString()}`);
    if (sheetRoot.hidden) return;
    const bodyEl = sheetRoot.querySelector('.mobile-file-body');
    const titleEl = sheetRoot.querySelector('.mobile-file-title');
    if (titleEl) {
      titleEl.innerHTML = `<strong>${escHtml(data.name || cleanPath)}</strong><span>${escHtml((data.path || cleanPath) + lineTag)}</span>`;
    }
    let contentHtml = '';
    if (data.isImage && data.dataUrl) {
      contentHtml = `<div class="mobile-file-img-wrap"><img src="${data.dataUrl}" alt="${escHtml(data.name || '')}"></div>`;
    } else {
      const lines = String(data.text || '').replace(/\r\n/g, '\n').split('\n');
      const hiStart = lineStart > 0 ? lineStart : 0;
      const hiEnd = lineEnd >= hiStart && hiStart > 0 ? lineEnd : hiStart;
      contentHtml =
        `<div class="mobile-file-code">` +
          lines.map((line, i) => {
            const no = i + 1;
            const hi = hiStart > 0 && no >= hiStart && no <= hiEnd ? ' is-hi' : '';
            return `<div class="mobile-code-line${hi}" data-line="${no}"><span class="mobile-code-no">${no}</span><span class="mobile-code-txt">${escHtml(line || ' ')}</span></div>`;
          }).join('') +
        `</div>` +
        (data.truncated ? `<div class="mobile-file-note">文件超过 128 KB，已截断显示前段内容。</div>` : '');
    }
    bodyEl.innerHTML = contentHtml;
    const dialog = sheetRoot.querySelector('.mobile-file-dialog');
    const foot = document.createElement('div');
    foot.className = 'mobile-file-foot';
    foot.innerHTML =
      `<button type="button" class="wb-ghost" data-file-action="cite">引用到输入框</button>` +
      (!data.isImage ? `<button type="button" class="wb-ghost" data-file-action="copy">复制内容</button>` : '') +
      `<button type="button" class="wb-primary" data-sheet-close="1">关闭</button>`;
    dialog.appendChild(foot);
    foot.addEventListener('click', (ev) => {
      const act = ev.target.closest('[data-file-action]')?.dataset.fileAction;
      if (act === 'copy') {
        copyTextNative(data.text || '');
        window.toast('文件内容已复制');
      } else if (act === 'cite') {
        const snippet = `\`${(data.path || cleanPath) + lineTag}\``;
        if (window.KhWorkbench?.appendComposerText?.(snippet)) {
          closeSheet();
          syncComposerDraftState();
          window.toast('已引用到输入框');
        } else {
          copyTextNative(snippet);
          closeSheet();
          window.toast('已复制路径引用');
        }
      }
    });
    if (lineStart > 0) {
      requestAnimationFrame(() => {
        sheetRoot.querySelector(`.mobile-code-line[data-line="${lineStart}"]`)?.scrollIntoView({ block: 'center' });
      });
    }
  } catch (err) {
    if (sheetRoot.hidden) return;
    const bodyEl = sheetRoot.querySelector('.mobile-file-body');
    if (bodyEl) bodyEl.innerHTML = `<div class="mobile-file-error">无法预览文件：${escHtml(err?.message || err)}</div>`;
  }
}

function openRowActionSheet(meta) {
  if (!meta?.id) return;
  sheetRoot.hidden = false;
  sheetRoot.innerHTML =
    `<div class="mobile-sheet-backdrop" data-sheet-close="1">` +
      `<div class="mobile-action-sheet" role="dialog" aria-label="会话操作">` +
        `<div class="mobile-sheet-head">` +
          `<strong>${escHtml(meta.title || '会话')}</strong>` +
          `<span>${escHtml(meta.agentName || meta.backend || '')}</span>` +
        `</div>` +
        `<div class="mobile-sheet-list">` +
          `<button type="button" class="mobile-sheet-item" data-row-act="toggle-mute">${meta.muted ? '开启更新提醒' : '不再提醒更新'}</button>` +
          `<button type="button" class="mobile-sheet-item" data-row-act="add-to-group">加入协作群</button>` +
          `<button type="button" class="mobile-sheet-item" data-row-act="toggle-pin" ${meta.pendingPin ? 'disabled' : ''}>${meta.pendingPin ? '正在同步置顶…' : meta.pinned ? '取消置顶' : '置顶会话'}</button>` +
          `<button type="button" class="mobile-sheet-item" data-row-act="open-fork">换一家接着聊</button>` +
          `<button type="button" class="mobile-sheet-item is-danger" data-row-act="archive-thread">归档会话</button>` +
        `</div>` +
        `<button type="button" class="mobile-sheet-cancel" data-sheet-close="1">取消</button>` +
      `</div>` +
    `</div>`;
  sheetRoot.querySelector('.mobile-sheet-list')?.addEventListener('click', (ev) => {
    const act = ev.target.closest('[data-row-act]')?.dataset.rowAct;
    if (!act) return;
    closeSheet();
    window.KhWorkbench?.triggerRowAction?.(act, meta.id);
  });
}

function openDetailMoreSheet() {
  if (!lastDetailMeta) return;
  const isGroup = lastDetailMeta.kind === 'group';
  sheetRoot.hidden = false;

  const threadMuted = !isGroup && Boolean(lastDetailMeta.id && window.KhWorkbench?.isThreadMuted?.(lastDetailMeta.id));
  const items = isGroup
    ? `<button type="button" class="mobile-sheet-item" data-detail-act="collab-doc">协作资料</button>` +
      `<button type="button" class="mobile-sheet-item" data-detail-act="export-group">导出群配置</button>` +
      `<button type="button" class="mobile-sheet-item" data-detail-act="refresh">重新同步群聊</button>` +
      `<button type="button" class="mobile-sheet-item" data-detail-act="group-brief">共享简报与决策</button>` +
      (lastDetailMeta.mode === 'free' ? '<button type="button" class="mobile-sheet-item" data-detail-act="group-relays">接力规则</button>' : '') +

      `<button type="button" class="mobile-sheet-item" data-detail-act="group-members">管理群成员</button>`
    : `<button type="button" class="mobile-sheet-item" data-detail-act="toggle-mute">${threadMuted ? '开启更新提醒' : '不再提醒更新'}</button>` +
      (document.querySelector('#wb-composer-bar[data-has-permissions="true"]') ? '<button type="button" class="mobile-sheet-item" data-detail-act="permissions">权限模式</button>' : '') +
      (lastDetailMeta.codexDriver ? `<button type="button" class="mobile-sheet-item" data-detail-act="codex-driver">Codex 运行方式 · ${lastDetailMeta.codexDriver === 'background' ? '后台' : '前台'}</button>` : '') +
      `<button type="button" class="mobile-sheet-item" data-detail-act="refresh">重新同步对话</button>` +
      `<button type="button" class="mobile-sheet-item" data-detail-act="add-to-group">拉入协作群</button>` +
      `<button type="button" class="mobile-sheet-item" data-detail-act="open-fork">换一家接着聊</button>`;
  sheetRoot.innerHTML =
    `<div class="mobile-sheet-backdrop" data-sheet-close="1">` +
      `<div class="mobile-action-sheet" role="dialog" aria-label="对话菜单">` +
        `<div class="mobile-sheet-head">` +
          `<strong>${isGroup ? lastDetailMeta.emblem || '' : ''}${escHtml(lastDetailMeta.title || '协作工作台')}</strong>` +
          `<span>${escHtml(lastDetailMeta.subtitle || '')}</span>` +
        `</div>` +
        `<div class="mobile-sheet-list">${items}</div>` +
        `<button type="button" class="mobile-sheet-cancel" data-sheet-close="1">取消</button>` +
      `</div>` +
    `</div>`;
  sheetRoot.querySelector('.mobile-sheet-list')?.addEventListener('click', (ev) => {
    const act = ev.target.closest('[data-detail-act]')?.dataset.detailAct;
    if (!act) return;
    closeSheet();
    if (act === 'toggle-mute' && lastDetailMeta.id) {
      void KhWorkbench.toggleThreadMute?.(lastDetailMeta.id);
    } else if (act === 'refresh') {
      KhWorkbench.refreshCurrent?.();
      window.toast('正在同步最新消息…');
    } else if (act === 'permissions') {
      void KhWorkbench.chooseThreadPermission();
    } else if (act === 'codex-driver') {
      void KhWorkbench.chooseCodexDriver();
    } else if (act === 'add-to-group' && lastDetailMeta.id) {
      KhWorkbench.triggerRowAction?.('add-to-group', lastDetailMeta.id);
    } else if (act === 'open-fork' && lastDetailMeta.id) {
      KhWorkbench.triggerRowAction?.('open-fork', lastDetailMeta.id);
    } else if (act === 'export-group') {
      window.KhWorkbench?.exportGroup?.();
    } else if (act === 'collab-doc') {
      window.KhWorkbench?.openCollabDoc();
    } else if (act === 'group-brief') {
      KhWorkbench.toggleGroupDrawer('brief');
    } else if (act === 'group-relays') {
      KhWorkbench.toggleGroupDrawer('relays');
    } else if (act === 'group-members') {
      KhWorkbench.openMemberEditor();
    }
  });
}

sheetRoot.addEventListener('click', (ev) => {
  const closeTrigger = ev.target.closest('[data-sheet-close]');
  if (!closeTrigger) return;
  if (closeTrigger.classList.contains('mobile-sheet-backdrop') && ev.target !== closeTrigger) return;
  closeSheet();
});

document.addEventListener('input', (ev) => {
  if (ev.target?.id === 'wb-composer-input') syncComposerDraftState();
});
document.addEventListener('click', () => {
  requestAnimationFrame(syncComposerDraftState);
});

// Keep a search session when reading a result. Returning to the list must not reopen the keyboard.
let searchOrigin = 0;
let listReturnTop = null;
let listBackGuardUntil = 0;
function syncListSearch() {
  const active = document.body.classList.contains('list-search-open') && !document.body.classList.contains('detail');
  window.KhAndroid.setListSearchActive?.(active);
}
function closeListSearch() {
  if (!document.body.classList.contains('list-search-open')) return false;
  const input = document.getElementById('wb-search');
  input?.blur();
  document.body.classList.remove('list-search-open');
  if (input?.value) {
    input.value = '';
    input.dispatchEvent(new Event('input', {bubbles:true}));
  }
  const list = document.getElementById('wb-rail-scroll');
  if (list) list.scrollTop = searchOrigin;
  syncListSearch();
  return true;
}

let listRefreshing = false;
async function refreshWorkbenchList() {
  if (listRefreshing) return;
  listRefreshing = true;
  window.KhAndroid.setListRefreshing?.(true);
  const retry = statusLine.querySelector('button');
  if (retry) { retry.disabled = true; retry.textContent = '正在重试…'; }
  try {
    await window.KhWorkbench.reloadIndex();
  } finally {
    listRefreshing = false;
    if (retry) { retry.disabled = false; retry.textContent = '重试'; }
    window.KhAndroid.setListRefreshing?.(false);
  }
}

function openListAction(action) {
  if (document.body.classList.contains('detail') || document.querySelector('#wb-modal-root')?.childElementCount) return false;
  if (action === 'refresh') { void refreshWorkbenchList(); return true; }
  if (['open-new-task', 'open-new-group', 'open-group-plan', 'open-compare'].includes(action)) {
    document.getElementById('wb-search')?.blur();
    window.KhWorkbench.openCreation(action);
    return true;
  }
  if (action !== 'search') return false;
  closeSheet();
  const input = document.getElementById('wb-search');
  if (!input) return false;
  if (!document.body.classList.contains('list-search-open')) {
    searchOrigin = document.getElementById('wb-rail-scroll').scrollTop;
    document.body.classList.add('list-search-open');
    syncListSearch();
  }
  input.focus({preventScroll:true});
  window.KhAndroid.showListSearchKeyboard?.();
  return true;
}

document.addEventListener('click', ev => {
  if (ev.target.closest('#mobile-search-done')) closeListSearch();
});
document.addEventListener('keydown', ev => {
  if (ev.isComposing || ev.keyCode === 229 || document.body.classList.contains('detail') ||
      !document.body.classList.contains('list-search-open') || !sheetRoot.hidden ||
      document.querySelector('#wb-modal-root')?.childElementCount) return;
  if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopPropagation();
    closeListSearch();
  } else if (ev.key === 'Enter' && ev.target.id === 'wb-search') {
    ev.preventDefault();
    ev.target.blur();
  }
}, true);

// Long press, as in a chat app: copy or hand over a message, and suppress the WebView menu on list rows.
document.addEventListener('contextmenu', (ev) => {
  const row = ev.target.closest('.wb-thread-row, .wb-group-card');
  const msg = ev.target.closest('.wx-msg[data-wx-copy], .wb-msg-foot:has(.m-handoff-action)');
  if (!row && !msg) return;
  if (ev.target.closest('a, img.wb-gallery-img') || window.getSelection()?.toString()) return;
  ev.preventDefault();
  if (row && !msg) return;
  const text = decodeURIComponent(msg.dataset.wxCopy || msg.querySelector('[data-action="copy-text"]')?.dataset.text || '');
  const handoff = msg.querySelector('.m-handoff-action');
  sheetRoot.hidden = false;
  sheetRoot.innerHTML =
    `<div class="mobile-sheet-backdrop" data-sheet-close="1">` +
      `<div class="mobile-action-sheet" role="dialog" aria-label="消息操作">` +
        `<div class="mobile-sheet-list">` +
          (text ? `<button type="button" class="mobile-sheet-item" data-msg-act="copy">复制</button>` : '') +
          (handoff ? `<button type="button" class="mobile-sheet-item" data-msg-act="handoff">转交给其他成员</button>` : '') +
        `</div>` +
        `<button type="button" class="mobile-sheet-cancel" data-sheet-close="1">取消</button>` +
      `</div>` +
    `</div>`;
  sheetRoot.querySelector('.mobile-sheet-list').addEventListener('click', (e2) => {
    const act = e2.target.closest('[data-msg-act]')?.dataset.msgAct;
    if (!act) return;
    closeSheet();
    if (act === 'copy') { copyTextNative(text); window.toast('已复制'); }
    else handoff?.click();
  });
});

// Let the native scroller track the finger. Some WebViews snap back to the
// starting page when the gesture begins inside the vertical message scroller.
function settleMemberSwipe(grid) {
  let start;
  grid.addEventListener('touchstart', ev => {
    start = null;
    if (ev.touches.length !== 1 || ev.target.closest('button, select, textarea, input, a')) return;
    for (let el = ev.target; el && el !== grid; el = el.parentElement) {
      if (el.scrollWidth > el.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return;
    }
    const page = visibleMember(grid);
    const touch = ev.touches[0];
    if (page) start = {page, x:touch.clientX, y:touch.clientY, id:touch.identifier};
  }, {passive:true});
  grid.addEventListener('touchcancel', () => { start = null; }, {passive:true});
  grid.addEventListener('touchend', ev => {
    const from = start;
    start = null;
    if (!from || ev.touches.length || !from.page.isConnected || !sheetRoot.hidden || window.getSelection()?.isCollapsed === false) return;
    const touch = Array.from(ev.changedTouches).find(t => t.identifier === from.id);
    if (!touch) return;
    const dx = touch.clientX - from.x, dy = touch.clientY - from.y;
    if (Math.abs(dx) < Math.max(36, grid.clientWidth * 0.18) || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const next = dx < 0 ? from.page.nextElementSibling : from.page.previousElementSibling;
    if (next) requestAnimationFrame(() => {
      if (grid.isConnected && next.parentElement === grid) goToMember(next.dataset.sourceThread, true);
    });
  }, {passive:true});
}

// Keep the scrolling surface and unchanged messages mounted across both a
// cached prepend and its verification, including timestamps between messages.
function syncGroupChildren(container, incoming) {
  const entries = new Map(Array.from(container.children).filter(node => node.dataset.groupEntry)
    .map(node => [node.dataset.groupEntry, node]));
  let next = container.firstElementChild;
  for (const fresh of [...incoming.children]) {
    if (fresh.id === 'wb-stream') {
      const reader = next?.id === 'wb-stream' ? next : container.insertBefore(fresh.cloneNode(false), next);
      syncGroupChildren(reader, fresh);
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

function renderTimeline(slot, markup) {
  const template = document.createElement('template');
  template.innerHTML = markup;
  syncGroupChildren(slot, template.content);
}

// Track active finger-hold on message streams so live updates never yank
// scrollTop back to the bottom while the reader holds the screen still.
let mobileStreamTouchHolding = false;
const mobileUnpinnedStreams = new WeakSet();
document.addEventListener('touchstart', (ev) => {
  if (ev.target?.closest?.('.wb-split-col-stream, #wb-stream')) {
    mobileStreamTouchHolding = true;
  }
}, { capture: true, passive: true });
const clearMobileStreamTouch = (ev) => {
  if (!ev.touches || ev.touches.length === 0) mobileStreamTouchHolding = false;
};
document.addEventListener('touchend', clearMobileStreamTouch, { capture: true, passive: true });
document.addEventListener('touchcancel', clearMobileStreamTouch, { capture: true, passive: true });
window.addEventListener('blur', () => { mobileStreamTouchHolding = false; });
document.addEventListener('scroll', (ev) => {
  const el = ev.target;
  if (!el?.matches?.('.wb-split-col-stream, #wb-stream')) return;
  if (!atReplyEnd(el)) mobileUnpinnedStreams.add(el);
  else if (!mobileStreamTouchHolding) mobileUnpinnedStreams.delete(el);
}, true);

// The scrolling element stays mounted when live messages update a member.
function renderPages(slot, markup, activeId, onPage) {
  const template = document.createElement('template');
  template.innerHTML = markup;
  const next = template.content.firstElementChild;
  let grid = slot.querySelector('.wb-split-grid');
  if (!grid) {
    grid = next.cloneNode(false);
    slot.replaceChildren(grid);
    settleMemberSwipe(grid);
    grid.onscroll = () => {
      const page = visibleMember(grid);
      if (!page) return;
      const previous = grid.querySelector('.m-page-current');
      if (page !== previous) {
        previous?.classList.remove('m-page-current');
        page.classList.add('m-page-current');
      }
      onPage(page.dataset.sourceThread);
    };
  }
  const pages = new Map([...grid.children].map(el => [el.dataset.sourceThread, el]));
  const ids = [...next.children].map(el => el.dataset.sourceThread);
  const changedOrder = ids.join('\n') !== [...pages.keys()].join('\n');
  for (const [index, fresh] of [...next.children].entries()) {
    let page = pages.get(fresh.dataset.sourceThread);
    if (!page) {
      page = fresh;
      grid.insertBefore(page, grid.children[index] || null);
      const stream = page.querySelector('.wb-split-col-stream');
      stream.scrollTop = stream.scrollHeight;
    } else {
      if (grid.children[index] !== page) grid.insertBefore(page, grid.children[index] || null);
      const oldStream = page.querySelector('.wb-split-col-stream');
      const newStream = fresh.querySelector('.wb-split-col-stream');
      const streamHtml = newStream.innerHTML;
      if (oldStream.lastMarkup !== streamHtml) {
        const holding = mobileStreamTouchHolding;
        const follow = !holding && !mobileUnpinnedStreams.has(oldStream) && atReplyEnd(oldStream);
        const top = oldStream.scrollTop;
        syncGroupChildren(oldStream, newStream);
        oldStream.lastMarkup = streamHtml;
        if (follow) {
          oldStream.scrollTop = oldStream.scrollHeight;
        } else {
          if (holding) mobileUnpinnedStreams.add(oldStream);
          if (Math.abs(oldStream.scrollTop - top) > 0.5) oldStream.scrollTop = top;
        }
      }
      const head = page.firstElementChild;
      const freshHead = fresh.firstElementChild;
      if (head && freshHead && head !== oldStream && freshHead !== newStream && !head.isEqualNode(freshHead)) {
        head.replaceWith(freshHead.cloneNode(true));
      }
      const previousDock = page.querySelector('.wb-task-dock');
      const nextDock = fresh.querySelector('.wb-task-dock');
      if (previousDock && !nextDock) previousDock.remove();
      else if (nextDock && !previousDock) page.append(nextDock);
      else if (nextDock && !previousDock.isEqualNode(nextDock)) {
        const top = previousDock.scrollTop;
        previousDock.replaceWith(nextDock);
        nextDock.scrollTop = top;
      }
      if (changedOrder) {
        page.querySelectorAll('.m-page-edge').forEach(edge => edge.remove());
        fresh.querySelectorAll('.m-page-edge').forEach(edge => page.insertBefore(edge, oldStream));
      }
      pages.delete(page.dataset.sourceThread);
    }
  }
  for (const stale of pages.values()) stale.remove();
  if (changedOrder) goToMember(activeId);
}

function visibleMember(grid) {
  if (!grid?.clientWidth) return null;
  return grid.children[Math.round(grid.scrollLeft / grid.clientWidth)] || null;
}

function goToMember(id, animated = false) {
  const grid = document.querySelector('#wb-body-slot .wb-split-grid');
  if (!grid) return;
  const index = [...grid.children].findIndex(el => el.dataset.sourceThread === id);
  if (index < 0) return;
  const smooth = animated && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  grid.scrollTo({ left: index * grid.clientWidth, behavior: smooth ? 'smooth' : 'instant' });
  if (!smooth) grid.onscroll();
}

// A reply received while reading history or another member stays reachable above the composer.
function atReplyEnd(el) {
  return el && el.scrollHeight - el.clientHeight - el.scrollTop <= 36;
}
function groupReader() {
  const grid = document.querySelector('#wb-body-slot .wb-split-grid');
  const page = visibleMember(grid);
  return page ? page.querySelector('.wb-split-col-stream') : document.getElementById('wb-stream');
}
window.KhMobileWorkbench = {
  renderPages, renderTimeline, goToMember, groupReader, prepareHistory, historyScope, syncComposer: syncComposerDraftState,
  openListAction,
  dismissMenu: () => closeSheet() || dismissRailActions() || window.KhWorkbench.closeComposerPopover(),
  popoverChanged: () => syncOverlay(),
  showList() {
    // A second Android back event must not also leave the group list.
    if (document.body.classList.contains('detail')) listBackGuardUntil = performance.now() + 650;
    forgetNextHistory();
    document.body.classList.remove('detail');
    window.KhWorkbench?.detailVisibilityChanged();
    window.KhWorkbench?.refreshRail();
    const list = document.getElementById('wb-rail-scroll');
    if (list && listReturnTop !== null) list.scrollTop = listReturnTop;
    listReturnTop = null;
    syncListSearch();
    if (typeof KhAndroid.setDetail === 'function') KhAndroid.setDetail(false);
    renderMobileHead();
  },
  showDetail() {
    dismissRailActions();
    forgetNextHistory();
    if (!document.body.classList.contains('detail')) {
      listReturnTop = document.getElementById('wb-rail-scroll')?.scrollTop ?? null;
      document.getElementById('wb-search')?.blur();
    }
    document.body.classList.add('detail');
    window.KhWorkbench?.detailVisibilityChanged();
    syncListSearch();
    if (typeof KhAndroid.setDetail === 'function') KhAndroid.setDetail(true);
    renderMobileHead();
  },
  syncDetail(meta) {
    lastDetailMeta = meta || null;
    renderMobileHead();
  },
  confirm: mobileConfirm,
  choose: (title, labels, danger, active = -1) => new Promise(resolve =>
    showChoices(title, labels.map(label => ({label})), resolve, {danger, active})),
  getLocal, putLocal, prefetchTimeline,
  cachedHistory: route => request('CACHE', route),
  showIndex() { if (!statusLine.classList.contains('is-offline')) statusLine.hidden = true; },
  peekRead(route) {
    try { return JSON.parse(KhAndroid.peekRead?.(route) || 'null')?.value || null; } catch { return null; }
  },
  copyText: copyTextNative,
  openFile: openFilePreview,
  openRowMenu: openRowActionSheet,
  syncComposer: syncComposerDraftState,
  setThreadMuted: (id, muted) => {
    if (typeof KhAndroid.setThreadMuted === 'function') KhAndroid.setThreadMuted(String(id || ''), Boolean(muted));
  },
  syncDetailMuted: (id) => {
    if (lastDetailMeta?.kind === 'thread' && lastDetailMeta.id === id) renderMobileHead();
  },
};

window.mobileBack = () => {
  if (closeSheet() || dismissRailActions()) return;
  if (window.KhWorkbench?.closeComposerPopover?.()) return;
  const modal = document.querySelector('#wb-modal-root [data-action="close-modal"]');
  if (modal) { modal.click(); return; }
  if (document.querySelector('#wb-modal-root')?.childElementCount) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return;
  }
  if (document.body.classList.contains('detail')) {
    window.KhMobileWorkbench.showList();
  } else if (performance.now() >= listBackGuardUntil && !closeListSearch() && typeof KhAndroid.close === 'function') {
    KhAndroid.close();
  }
};

document.querySelector('#mobile-back').onclick = mobileBack;
document.addEventListener('click', (ev) => {
  const link = ev.target.closest('a[data-external-url]');
  if (!link) return;
  const url = link.dataset.externalUrl || link.getAttribute('href') || '';
  if (/^https?:\/\//i.test(url) && typeof KhAndroid.openUrl === 'function') {
    ev.preventDefault();
    KhAndroid.openUrl(url);
  }
});
if (moreBtn) moreBtn.onclick = openDetailMoreSheet;

KhWorkbench.setActive(true);
dismissRailActions = bindMobileRailGestures(document.getElementById('wb-rail-scroll'));

// The action sheets and form pages are modal across both halves of the Android screen.
const modalRoot = document.getElementById('wb-modal-root');
if (modalRoot) {
  let lastOverlay = null;
  syncOverlay = () => {
    const page = modalRoot.childElementCount > 0;
    const sheet = !sheetRoot.hidden;
    const popover = document.querySelector('#wb-composer-bar .wb-cpop');
    const kind = page ? 'page' : sheet ? 'sheet' : popover ? 'menu' : 'none';
    if (kind !== lastOverlay) {
      lastOverlay = kind;
      window.KhAndroid.setWorkbenchOverlay?.(kind);
    }
    document.getElementById('workbench-view').inert = sheet;
    for (const element of document.querySelectorAll('.mobile-head, #mobile-status, .wb-rail, #wb-stage')) {
      element.inert = page || sheet;
    }
  };
  const dialogChanges = new MutationObserver(syncOverlay);
  dialogChanges.observe(sheetRoot, {attributes:true, attributeFilter:['hidden'], childList:true});
  dialogChanges.observe(modalRoot, {childList:true});
  syncOverlay();
}
