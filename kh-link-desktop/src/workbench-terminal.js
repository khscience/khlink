(() => {
  'use strict';
  const drawer = document.getElementById('chrome-term-drawer');
  const control = document.querySelector('[data-tool="terminal"]');
  const sessions = document.getElementById('terminal-sessions');
  const panes = document.getElementById('terminal-panes');
  const path = document.getElementById('terminal-path');
  const quote = drawer.querySelector('[data-terminal="quote"]');
  const parked = document.createElement('div');
  parked.className = 'terminal-parked';
  panes.after(parked);
  const workspaces = new Map();
  const MAX_PARKED_WORKSPACES = 8;
  let number = 0;
  let context;
  let workspace;

  function isIdleOrEnded(tab) {
    return !tab.used || Boolean(tab.ended);
  }

  function totalTerminalCount() {
    return [...workspaces.values()].reduce((sum, item) =>
      sum + item.groups.reduce((total, entry) => total + entry.tabs.length, 0), 0);
  }

  function disposeTab(ws, tab) {
    for (const item of ws.groups) {
      item.tabs = item.tabs.filter(t => t !== tab);
    }
    ws.groups = ws.groups.filter(item => item.tabs.length > 0);
    if (ws.active === tab) ws.active = ws.groups.at(-1)?.tabs[0] || null;
    tab.closed = true;
    tab.observer?.disconnect();
    tab.terminal?.dispose();
    tab.entry.remove();
    tab.ready?.then(started => started && invoke('terminal_close', { id: tab.id }))
      .catch(() => {});
  }

  function evictOldestIdleParkedTerminal() {
    for (const [key, ws] of [...workspaces]) {
      if (ws === workspace) continue;
      const idle = ws.groups.flatMap(item => item.tabs).find(isIdleOrEnded);
      if (idle) {
        disposeTab(ws, idle);
        if (!ws.groups.length) workspaces.delete(key);
        return true;
      }
    }
    return false;
  }

  function pruneParkedWorkspaces(ctx) {
    const activeKey = context?.key;
    const hasLists = ctx && ctx.loaded !== false && Array.isArray(ctx.threads) && Array.isArray(ctx.groups)
      && (ctx.threads.length > 0 || ctx.groups.length > 0);
    const validThreads = hasLists ? new Set(ctx.threads.map(t => t?.id).filter(Boolean)) : null;
    const validGroups = hasLists ? new Set(ctx.groups.map(g => g?.id).filter(Boolean)) : null;

    if (hasLists) {
      for (const [key, ws] of [...workspaces]) {
        if (key === activeKey) continue;
        let kind = null, id = null;
        try { [kind, id] = JSON.parse(key); } catch { continue; }
        const exists = kind === 'thread' ? validThreads.has(id)
          : kind === 'group' ? validGroups.has(id)
          : true;
        if (!exists) {
          for (const tab of ws.groups.flatMap(item => item.tabs)) {
            if (isIdleOrEnded(tab)) disposeTab(ws, tab);
          }
          if (!ws.groups.length) workspaces.delete(key);
        }
      }
    }

    const parkedEntries = [...workspaces.entries()].filter(([key]) => key !== activeKey);
    let excess = parkedEntries.length - MAX_PARKED_WORKSPACES;
    for (const [key, ws] of parkedEntries) {
      if (excess <= 0) break;
      for (const tab of ws.groups.flatMap(item => item.tabs)) {
        if (isIdleOrEnded(tab)) disposeTab(ws, tab);
      }
      if (!ws.groups.length) {
        workspaces.delete(key);
        excess--;
      }
    }
  }

  function currentContext() {
    const current = window.KhWorkbench?.getContext();
    return {
      key: JSON.stringify([current?.selectedKind, current?.selectedId]),
      cwd: current?.cwd || '',
    };
  }

  function invoke(command, args) {
    return window.__TAURI__.core.invoke(command, args);
  }

  function visible() { return !drawer.classList.contains('hidden'); }
  function group() { return workspace?.groups.find(item => item.tabs.includes(workspace.active)); }

  function cycleTerminal(offset) {
    const tabs = workspace.groups.flatMap(item => item.tabs);
    if (tabs.length < 2) return;
    const next = (tabs.indexOf(workspace.active) + offset + tabs.length) % tabs.length;
    workspace.active = tabs[next];
    draw();
    workspace.active.terminal?.focus();
  }

  function refreshQuote() {
    quote.hidden = !workspace?.active?.terminal?.hasSelection();
  }

  function quoteSelection() {
    const tab = workspace?.active;
    const selection = tab?.terminal?.getSelection().trim();
    if (!selection || context.key !== currentContext().key) return;
    if (selection.length > 6000) {
      window.toast?.('请选择 6000 个字符以内的终端输出');
      return;
    }
    const block = selection.split(/\r?\n/).map(line => '    ' + line).join('\n');
    if (!window.KhWorkbench?.appendComposerText(`\n\n终端输出（${tab.name}）\n\n${block}\n`)) {
      window.toast?.('请先打开要引用到的对话');
    }
  }

  function terminalTheme() {
    const css = getComputedStyle(drawer);
    const ink = css.getPropertyValue('--ink').trim() || '#20242b';
    return {
      background: css.getPropertyValue('--surface').trim() || '#f8f9fb',
      foreground: ink,
      cursor: ink,
      selectionBackground: '#4c83bb48',
      black: '#25292e', red: '#b52e3a', green: '#207248', yellow: '#7c580b',
      blue: '#235da0', magenta: '#854ba0', cyan: '#186c76', white: '#5e6772',
      brightBlack: '#656e7a', brightRed: '#bb3043', brightGreen: '#207f4d',
      brightYellow: '#856013', brightBlue: '#2b6cb5', brightMagenta: '#944d9d',
      brightCyan: '#127882', brightWhite: '#242a31',
    };
  }

  function setStatus(tab, text) {
    tab.status.textContent = text;
    tab.status.hidden = !text;
  }

  async function launch(tab) {
    try {
      const terminal = new window.Terminal({
        theme: terminalTheme(),
        fontFamily: 'Cascadia Mono, Consolas, "Microsoft YaHei Mono", monospace',
        fontSize: 13,
        lineHeight: 1.16,
        scrollback: 6000,
        cursorBlink: true,
        windowsPty: { backend: 'conpty' },
      });
      tab.terminal = terminal;
      terminal.onSelectionChange(refreshQuote);
      const fit = new window.FitAddon.FitAddon();
      terminal.loadAddon(fit);
      terminal.open(tab.host);
      terminal.attachCustomKeyEventHandler(event => {
        if (event.type !== 'keydown') return true;
        const key = event.key.toLowerCase();
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.code === 'Backquote') return false;
        event.stopPropagation();
        if (event.ctrlKey && event.altKey && ['BracketLeft', 'BracketRight'].includes(event.code)) {
          event.preventDefault();
          cycleTerminal(event.code === 'BracketLeft' ? -1 : 1);
          return false;
        }
        if (event.ctrlKey && event.shiftKey && event.code === 'Backquote') {
          event.preventDefault();
          addTerminal();
          return false;
        }
        if (event.shiftKey && ['PageUp', 'PageDown'].includes(event.key)) {
          event.preventDefault();
          terminal.scrollPages(event.key === 'PageUp' ? -1 : 1);
          return false;
        }
        if (event.ctrlKey && event.shiftKey && ['Home', 'End', 'KeyA', 'KeyL'].includes(event.code)) {
          event.preventDefault();
          if (event.code === 'Home') terminal.scrollToTop();
          else if (event.code === 'End') terminal.scrollToBottom();
          else if (event.code === 'KeyA') terminal.selectAll();
          else terminal.clear();
          return false;
        }
        if (event.ctrlKey && key === 'c' && (event.shiftKey || terminal.hasSelection())) {
          event.preventDefault();
          const selected = terminal.getSelection();
          if (selected) navigator.clipboard?.writeText(selected).catch(() => setStatus(tab, '无法复制选中文本'));
          return false;
        }
        if (event.ctrlKey && event.shiftKey && key === 'v') {
          event.preventDefault();
          navigator.clipboard?.readText().then(text => terminal.paste(text)).catch(() => setStatus(tab, '无法读取剪贴板，请用 Ctrl+V'));
          return false;
        }
        return true;
      });
      terminal.onData(data => {
        if (tab.closed || tab.ended) return;
        // Cursor-position reports from the emulator do not count as user input.
        if (!/^\x1b\[\d+;\d+R$/.test(data)) tab.used = true;
        tab.writes = tab.writes
          .then(() => tab.ready)
          .then(started => started && !tab.closed && !tab.ended && invoke('terminal_write', { id: tab.id, data }))
          .catch(error => { if (!tab.closed && !tab.ended) setStatus(tab, String(error)); });
      });
      const resize = () => {
        if (!tab.host.clientWidth || !tab.host.clientHeight) return;
        fit.fit();
        const { cols, rows } = terminal;
        const size = `${cols}:${rows}`;
        if (!tab.started || tab.size === size || tab.closed || tab.ended) return;
        tab.size = size;
        tab.resizes = tab.resizes.then(() => !tab.closed && !tab.ended && invoke('terminal_resize', { id: tab.id, cols, rows }))
          .catch(() => {});
      };
      tab.observer = new ResizeObserver(resize);
      tab.observer.observe(tab.host);
      fit.fit();
      const output = new window.__TAURI__.core.Channel();
      output.onmessage = data => {
        if (tab.closed) return;
        if (data) {
          terminal.write(Uint8Array.from(atob(data), c => c.charCodeAt(0)));
        } else {
          tab.ended = true;
          setStatus(tab, '会话已结束');
        }
      };
      const { cols, rows } = terminal;
      tab.size = `${cols}:${rows}`;
      await invoke('terminal_open', { id: tab.id, cwd: tab.cwd, cols, rows, output });
      tab.started = true;
      if (!tab.closed && !tab.ended) { setStatus(tab, ''); resize(); }
      return true;
    } catch (error) {
      tab.ended = true;
      if (!tab.closed) setStatus(tab, `无法打开终端 · ${error?.message || error}`);
      return false;
    }
  }

  function addTerminal(direction) {
    const current = group();
    while (totalTerminalCount() >= 24 && evictOldestIdleParkedTerminal()) {}
    if (totalTerminalCount() >= 24) { window.toast?.('已打开 24 个终端，请先关闭一个'); return; }
    if (direction && (!current || current.tabs.length >= 4)) return;
    const entry = document.createElement('section');
    entry.className = 'terminal-pane';
    const name = `PowerShell ${++number}`;
    entry.setAttribute('aria-label', name);
    const host = document.createElement('div');
    host.className = 'terminal-xterm';
    const status = document.createElement('span');
    status.className = 'terminal-pane-status';
    status.setAttribute('role', 'status');
    entry.append(host, status);
    const tab = {
      id: crypto.randomUUID(), name, cwd: context.cwd, entry, host, status,
      writes: Promise.resolve(), resizes: Promise.resolve(),
    };
    entry.addEventListener('focusin', () => {
      if (workspace.active === tab || !panes.contains(entry)) return;
      workspace.active = tab;
      draw();
    });
    if (direction) {
      current.direction = direction;
      current.tabs.push(tab);
    } else {
      workspace.groups.push({ direction: 'columns', tabs: [tab] });
    }
    workspace.active = tab;
    setStatus(tab, '正在打开 PowerShell…');
    draw();
    tab.ready = launch(tab);
    tab.terminal?.focus();
  }

  function closeTerminal(tab) {
    if (tab.used && !tab.ended && !window.confirm('关闭此终端并结束其中运行的命令？')) return;
    const owner = workspace.groups.find(item => item.tabs.includes(tab));
    owner.tabs = owner.tabs.filter(item => item !== tab);
    if (!owner.tabs.length) workspace.groups = workspace.groups.filter(item => item !== owner);
    if (workspace.active === tab) workspace.active = owner.tabs[0] || workspace.groups.at(-1)?.tabs[0];
    tab.closed = true;
    tab.observer?.disconnect();
    tab.terminal?.dispose();
    tab.entry.remove();
    tab.ready?.then(started => started && invoke('terminal_close', { id: tab.id }))
      .catch(error => window.toast?.(String(error)));
    draw();
    workspace.active?.terminal?.focus();
  }

  function draw() {
    const current = group();
    const active = workspace?.active;
    const shown = current?.tabs || [];
    for (const child of Array.from(panes.children)) {
      if (!shown.some(tab => tab.entry === child)) {
        if (child.classList.contains('terminal-pane')) parked.append(child);
        else child.remove();
      }
    }
    panes.classList.toggle('is-stacked', current?.direction === 'rows');
    for (const tab of shown) {
      tab.entry.classList.toggle('is-active', tab === active);
      if (tab.entry.parentElement !== panes) panes.append(tab.entry);
    }
    if (!shown.length) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'terminal-start';
      button.dataset.terminal = 'new';
      button.textContent = '打开 PowerShell';
      panes.append(button);
    }
    path.textContent = active?.cwd || context.cwd || '用户目录';
    path.title = path.textContent;
    for (const button of drawer.querySelectorAll('[data-terminal="columns"], [data-terminal="rows"]')) {
      button.disabled = !current || shown.length >= 4;
    }
    drawer.querySelector('[data-terminal="close"]').disabled = !active;
    refreshQuote();
    const all = workspace.groups.flatMap(item => item.tabs);
    sessions.hidden = all.length < 2;
    sessions.replaceChildren(...all.map(tab => {
      const row = document.createElement('div');
      row.className = 'terminal-session' + (tab === active ? ' is-active' : '');
      row.innerHTML = '<button type="button" class="terminal-session-picker"><svg viewBox="0 0 24 24"><path d="m4 6 5 6-5 6m8 0h8"/></svg><span></span></button>' +
        '<button type="button" class="terminal-session-close"><svg viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></svg></button>';
      const [pick, close] = row.children;
      pick.lastChild.textContent = tab.name;
      pick.setAttribute('aria-pressed', String(tab === active));
      pick.addEventListener('click', () => { workspace.active = tab; draw(); tab.terminal?.focus(); });
      close.setAttribute('aria-label', `结束 ${tab.name}`);
      close.title = `结束 ${tab.name}`;
      close.addEventListener('click', () => closeTerminal(tab));
      return row;
    }));
  }

  function selectContext(next, rawCtx) {
    if (context?.key === next.key && context.cwd === next.cwd) {
      pruneParkedWorkspaces(rawCtx || window.KhWorkbench?.getContext?.());
      return;
    }
    context = next;
    workspace = workspaces.get(next.key);
    if (!workspace) {
      workspace = { groups: [], active: null };
    } else {
      workspaces.delete(next.key);
    }
    workspaces.set(next.key, workspace);
    pruneParkedWorkspaces(rawCtx || window.KhWorkbench?.getContext?.());
    draw();
  }

  function toggle() {
    const open = !visible();
    drawer.classList.toggle('hidden', !open);
    control.classList.toggle('is-active', open);
    control.setAttribute('aria-pressed', String(open));
    if (!open) { control.focus(); return; }
    selectContext(currentContext());
    if (workspace.active) workspace.active.terminal?.focus();
    else addTerminal();
  }

  drawer.addEventListener('click', event => {
    const action = event.target.closest('[data-terminal]')?.dataset.terminal;
    if (action === 'hide') toggle();
    else if (action === 'close' && workspace.active) closeTerminal(workspace.active);
    else if (action === 'quote') quoteSelection();
    else if (action === 'new') addTerminal();
    else if (action === 'columns' || action === 'rows') addTerminal(action);
  });
  window.addEventListener('kh-workbench-context', (ev) => {
    const rawCtx = ev?.detail || window.KhWorkbench?.getContext?.();
    if (visible()) selectContext(currentContext(), rawCtx);
    else pruneParkedWorkspaces(rawCtx);
  });

  const resizer = document.getElementById('chrome-term-resizer');
  const savedHeight = Number(localStorage.getItem('khlink.terminalHeight'));
  if (savedHeight >= 160 && savedHeight <= 2500) resizeDrawer(savedHeight);
  function resizeDrawer(height) {
    const next = Math.round(Math.max(160, Math.min(window.innerHeight * 0.62, height)));
    drawer.style.setProperty('--terminal-height', `${next}px`);
    resizer.setAttribute('aria-valuenow', String(next));
  }
  let drag;
  resizer.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    drag = { y: event.clientY, height: drawer.offsetHeight };
    resizer.classList.add('is-dragging');
    resizer.setPointerCapture(event.pointerId);
  });
  resizer.addEventListener('pointermove', event => { if (drag) resizeDrawer(drag.height + drag.y - event.clientY); });
  resizer.addEventListener('lostpointercapture', () => {
    if (drag) localStorage.setItem('khlink.terminalHeight', String(drawer.offsetHeight));
    drag = null;
    resizer.classList.remove('is-dragging');
  });
  resizer.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    resizeDrawer(drawer.offsetHeight + (event.key === 'ArrowUp' ? 18 : -18));
    localStorage.setItem('khlink.terminalHeight', String(drawer.offsetHeight));
  });

  window.KhTerminal = { toggle, visible };
})();
