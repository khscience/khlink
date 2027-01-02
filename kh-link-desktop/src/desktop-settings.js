(() => {
  'use strict';
  const get = id => document.getElementById(id);
  const view = get('settings-view');
  const tabList = view.querySelector('[role="tablist"]');
  const tabs = [...tabList.querySelectorAll('[role="tab"]')];
  let selected = tabs[0];
  let returnPage = 'workbench';
  let returnFocus = null;

  function select(tab, focus = false) {
    selected = tab;
    for (const item of tabs) {
      const current = item === selected;
      item.setAttribute('aria-selected', String(current));
      item.tabIndex = current ? 0 : -1;
      get(item.getAttribute('aria-controls')).classList.toggle('hidden', !current);
    }
    window.KhDesktopDrivers.setActive(selected.id === 'sheet-driver-settings' && !view.classList.contains('hidden'));
    if (focus) selected.focus();
  }

  function open(tab = selected, focusTab = false) {
    get('account-sheet').classList.add('hidden');
    window.KhProfiles.navigate('settings');
    select(tab, focusTab);
    if (!focusTab) get('settings-title').focus();
  }

  window.KhDesktopSettings = {
    onNavigate(page, previous) {
      if (page === 'settings' && previous !== 'settings') {
        returnPage = previous;
        returnFocus = document.activeElement;
      }
      window.KhDesktopDrivers.setActive(page === 'settings' && selected.id === 'sheet-driver-settings');
    },
  };

  if (/^Win/i.test(window.navigator?.userAgentData?.platform || window.navigator?.platform || '')) {
    const button = get('settings-remote-controls');
    get('remote-controls-row').classList.remove('hidden');
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      const label = button.textContent;
      button.disabled = true;
      button.textContent = '管理中…';
      try {
        await window.__TAURI__.core.invoke('open_remote_controls');
      } catch (error) {
        toast(String(error));
      } finally {
        button.disabled = false;
        button.textContent = label;
      }
    });
  }
  get('nav-settings').addEventListener('click', () => open());
  get('account-settings-shortcut').addEventListener('click', () => open());
  get('settings-back').addEventListener('click', () => {
    window.KhProfiles.navigate(returnPage);
    const target = returnFocus?.getClientRects().length ? returnFocus : get('nav-settings');
    target.focus();
  });
  tabList.addEventListener('click', event => {
    const tab = event.target.closest('[role="tab"]');
    if (!tab) return;
    if (view.classList.contains('hidden')) open(tab, true);
    else select(tab, true);
  });
  tabList.addEventListener('keydown', event => {
    const index = tabs.indexOf(selected);
    const next = {
      ArrowUp: (index + tabs.length - 1) % tabs.length,
      ArrowDown: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(tabs[next], true);
  });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.key !== ',' ||
        (!event.ctrlKey && !event.metaKey) || event.altKey || event.shiftKey ||
        get('app-view').classList.contains('hidden') ||
        document.querySelector('dialog[open], [aria-modal="true"]:not(.hidden)')) return;
    event.preventDefault();
    open();
  });
})();
