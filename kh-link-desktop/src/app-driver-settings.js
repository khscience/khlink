(() => {
  'use strict';
  const list = document.getElementById('app-drivers-list');
  const status = document.getElementById('app-drivers-status');
  const minimize = document.getElementById('app-drivers-minimize');
  const signInRoute = '/workbench/antigravity/sign-in';
  const installUrl = 'https://antigravity.google/docs/install?tab=cli';
  const SIGN_IN_WAIT_MS = 5 * 60_000;
  let savedMinimize;
  let generation = 0, timer, active = false, saving = false, reading = false, signature = '';
  let signInState, signInNotice, signInPending, signInChecking, signInLaunching, signInDeadline, signInVersionHint;
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const needsConnectorUpdate = error => /404|not found|未知(?:的工作台)?接口/i.test(String(error));

  function showSignIn() {
    const card = list.querySelector('.driver-sign-in');
    if (!card) return;
    const heading = signInPending ? '等待 Google 授权' : ({
      ready: 'Google 已连接',
      'signed-out': '需要连接 Google 账号',
      missing: '尚未安装官方反重力 CLI',
      outdated: '反重力 CLI 需要升级',
      unavailable: '暂时无法确认 Google 登录状态',
      unsupported: '请更新本机连接器以使用登录引导',
    }[signInState] || '正在检测 Google 登录状态…');
    const details = signInNotice || signInVersionHint || (signInPending
      ? '在官方窗口完成授权或关闭窗口，khLink 会在你返回后自动检测。'
      : signInState === 'signed-out' ? '完成官方登录后，可在上方切换到后台。' : '');
    const title = node('span', heading);
    title.className = 'driver-sign-in-title';
    title.dataset.state = signInState || 'checking';
    const summary = node('div', '');
    summary.setAttribute('role', 'status');
    summary.append(title);
    if (details) summary.append(node('small', details));

    const buttons = node('div', '');
    buttons.className = 'driver-sign-in-actions';
    function action(label, id, primary = false) {
      const button = node('button', label);
      button.type = 'button';
      button.dataset.signIn = id;
      button.className = (primary ? 'primary' : 'secondary') + ' small';
      button.disabled = signInLaunching || signInChecking;
      buttons.append(button);
    }
    if (signInState === 'missing') action('安装官方 CLI', 'install', true);
    if (signInState === 'outdated') action('升级官方 CLI', 'install', true);
    if (!signInPending && (signInState === 'signed-out' || signInState === 'unavailable')) {
      action('连接 Google', 'start', true);
    }
    if (signInState && signInState !== 'unsupported') {
      action(signInChecking ? '检测中…' : '检测登录', 'check', Boolean(signInPending));
    }
    const focus = card.contains(document.activeElement) ? document.activeElement.dataset.signIn : '';
    card.replaceChildren(summary, buttons);
    if (focus) card.querySelector(`[data-sign-in="${focus}"]:not(:disabled)`)?.focus();
    const background = list.querySelector('[data-backend="antigravity"][data-mode="background"]');
    if (background && background.dataset.supported === 'true') {
      background.disabled = !['ready', 'unsupported'].includes(signInState) && background.getAttribute('aria-pressed') !== 'true';
    }
  }

  function recordSignInState({ state, version, minimumVersion }) {
    signInState = state;
    signInVersionHint = state === 'outdated' && version && minimumVersion
      ? `本机是 ${version}，后台模式需要 ${minimumVersion} 或更新版本。`
      : '';
  }

  async function checkSignIn(refresh = false) {
    if (!active || signInChecking || signInLaunching) return;
    signInChecking = true;
    signInNotice = '';
    showSignIn();
    try {
      const result = await window.KhWorkbench.api('GET', signInRoute + (refresh ? '?refresh=1' : ''));
      const { state, signIn } = result;
      const installed = signInState === 'missing' && state !== 'missing';
      recordSignInState(result);
      if (state === 'ready' || state === 'missing' || state === 'outdated') {
        signInPending = false;
      } else if (signIn === 'waiting') {
        signInPending = true;
      } else if (signIn === 'closed' || signIn === 'timed-out' || (signInPending && Date.now() >= signInDeadline)) {
        signInPending = false;
        signInNotice = signIn === 'closed'
          ? '登录窗口已关闭，尚未确认 Google 登录。可以重新连接。'
          : '等待授权超时。可以重新连接。';
      }
      if (installed) await sync();
    } catch (error) {
      recordSignInState({ state: needsConnectorUpdate(error) ? 'unsupported' : 'unavailable' });
    } finally {
      signInChecking = false;
      showSignIn();
    }
  }

  async function startSignIn() {
    if (signInPending || signInChecking || signInLaunching) return;
    signInLaunching = true;
    signInNotice = '正在打开官方登录…';
    showSignIn();
    try {
      const result = await window.KhWorkbench.api('POST', signInRoute, {});
      if (result.state === 'missing' || result.state === 'outdated') {
        recordSignInState(result);
        signInPending = false;
      } else {
        signInPending = true;
        signInDeadline = Date.now() + SIGN_IN_WAIT_MS;
      }
      signInNotice = '';
    } catch (error) {
      signInNotice = String(error.message || error);
    } finally {
      signInLaunching = false;
      showSignIn();
    }
  }

  function render(apps) {
    const next = JSON.stringify(apps);
    if (next === signature) return;
    signature = next;
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset : null;
    list.replaceChildren(...apps.map(app => {
      const row = node('section', '');
      const header = node('div', '');
      header.className = 'driver-row';
      const info = node('div', '');
      info.append(node('strong', app.name));
      if (app.detail) info.append(node('small', app.detail));
      header.append(info);
      row.append(header);
      if (!app.foreground) { header.append(node('span', '仅后台')); return row; }
      const choices = node('div', '');
      choices.className = 'driver-choices';
      choices.setAttribute('role', 'group');
      choices.setAttribute('aria-label', app.name + ' 默认运行方式');
      for (const [mode, label] of [['foreground', '前台'], ['background', '后台']]) {
        const button = node('button', label);
        button.type = 'button';
        button.dataset.backend = app.id;
        button.dataset.mode = mode;
        button.disabled = mode === 'background' && !app.background;
        button.dataset.supported = String(!button.disabled);
        button.setAttribute('aria-pressed', String(app.preferred === mode));
        choices.append(button);
      }
      header.append(choices);
      if (app.id === 'antigravity') {
        const card = node('div', '');
        card.className = 'driver-sign-in';
        row.append(card);
      }
      return row;
    }));
    showSignIn();
    if (focused?.backend && focused.mode) {
      const sameChoice = [...list.querySelectorAll('button[data-mode]')].find(button =>
        button.dataset.backend === focused.backend && button.dataset.mode === focused.mode && !button.disabled);
      sameChoice?.focus();
    }
  }

  async function sync(change) {
    if (!change && (reading || saving)) return;
    const ticket = ++generation;
    if (change) { saving = true; minimize.disabled = true; status.textContent = '正在保存…'; }
    else reading = true;
    try {
      const appChange = Boolean(change?.backend);
      const result = await Promise.all([
        !change || appChange ? window.KhWorkbench.api(change ? 'POST' : 'GET', '/workbench/driver-settings', change) : null,
        !appChange ? window.KhWorkbench.api(change ? 'POST' : 'GET', '/workbench/prefs', change) : null,
      ]);
      if (ticket !== generation) return;
      const [drivers, prefs] = result;
      if (drivers) render(drivers.apps);
      if (typeof prefs?.autoMinimizeForeground === 'boolean') savedMinimize = prefs.autoMinimizeForeground;
      status.textContent = change ? '已保存到这台电脑' : '';
    } catch (error) {
      if (ticket === generation) status.textContent = needsConnectorUpdate(error) ? '请更新这台电脑的 khLink 连接器。' : '无法同步运行方式 · ' + String(error.message || error);
    } finally {
      if (ticket === generation) {
        saving = false;
        reading = false;
        minimize.checked = savedMinimize === true;
        minimize.disabled = savedMinimize === undefined;
      }
    }
  }
  window.KhDesktopDrivers = {
    setActive(visible) {
      if (visible === active) return;
      active = visible;
      clearInterval(timer);
      if (!active) return;
      if (!signature && !saving) status.textContent = '正在读取电脑设置…';
      sync();
      checkSignIn(signInPending === true);
      timer = setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        sync();
        if (signInPending) checkSignIn(true);
      }, 8000);
    },
  };
  list.addEventListener('click', event => {
    const action = event.target.closest('button[data-sign-in]')?.dataset.signIn;
    if (action === 'start') { startSignIn(); return; }
    if (action === 'check') { checkSignIn(true); return; }
    if (action === 'install') {
      window.__TAURI__.core.invoke('open_external', { url: installUrl }).catch(error => {
        signInNotice = String(error.message || error);
        showSignIn();
      });
      return;
    }
    const b = event.target.closest('button[data-mode]');
    if (b && !b.disabled && !saving && b.getAttribute('aria-pressed') !== 'true') sync({ backend: b.dataset.backend, mode: b.dataset.mode });
  });
  minimize.addEventListener('change', () => {
    if (!saving) sync({ autoMinimizeForeground: minimize.checked });
  });
  function checkOnReturn() {
    if (document.visibilityState === 'visible' && (signInPending || ['missing', 'outdated'].includes(signInState))) checkSignIn(true);
  }
  window.addEventListener('focus', checkOnReturn);
  document.addEventListener('visibilitychange', checkOnReturn);
})();
