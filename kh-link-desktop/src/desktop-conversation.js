(() => {
  'use strict';
  const readerSelector = '#wb-stream, .wb-split-col-stream';
  const inputSelector = '#wb-composer-input, .wb-pane-input';
  const readers = new Map();
  const inputs = new Map();
  const pendingInputs = new WeakSet();

  function atBottom(reader) {
    return reader.scrollHeight - reader.clientHeight - reader.scrollTop <= 3;
  }

  function fitInput(input) {
    if (!input.isConnected || !input.offsetWidth) return;
    const pane = input.closest('.wb-member-window');
    const reader = pane?.querySelector(readerSelector) || document.getElementById('wb-stream');
    const rail = readers.get(reader);
    // A scroll event can be queued behind the input event. Measure actual
    // scrolling when we can, but keep the pre-resize intent during reflow.
    if (rail && reader.clientHeight === rail.height && reader.scrollTop !== rail.scrollTop) {
      rail.following = atBottom(reader);
    }
    const following = reader && (rail ? rail.following : atBottom(reader));
    const scrollTop = input.scrollTop;
    input.rows = 1;
    input.style.overflowY = 'hidden';
    input.style.height = '0px';
    input.scrollTop = 0;
    const needed = input.value ? input.scrollHeight : 0;
    const limit = parseFloat(getComputedStyle(input).maxHeight);
    input.style.height = `${Math.min(needed, limit || needed)}px`;
    input.style.overflowY = input.scrollHeight > input.clientHeight + 1 ? 'auto' : 'hidden';
    input.scrollTop = scrollTop;
    if (following) reader.scrollTop = reader.scrollHeight;
  }

  function resizeInput(input) {
    if (pendingInputs.has(input)) return;
    pendingInputs.add(input);
    requestAnimationFrame(() => {
      pendingInputs.delete(input);
      fitInput(input);
    });
  }

  function activate(rail) {
    const { reader, nav, rows, buttons } = rail;
    const height = reader.clientHeight;
    nav.style.setProperty('--reader-height', height + 'px');
    if (!height || !rows.length) return;
    const top = reader.getBoundingClientRect().top + Math.min(64, height / 4);
    let left = 0;
    let right = rows.length - 1;
    while (left < right) {
      const middle = Math.ceil((left + right) / 2);
      if (rows[middle].getBoundingClientRect().top <= top) left = middle;
      else right = middle - 1;
    }
    const index = reader.scrollHeight - reader.scrollTop - height <= 8 ? rows.length - 1 : left;
    const next = buttons[index];
    if (next !== rail.current) {
      rail.current?.removeAttribute('aria-current');
      next.setAttribute('aria-current', 'location');
      rail.current = next;
      if (!nav.contains(document.activeElement)) {
        for (const button of buttons) button.tabIndex = button === next ? 0 : -1;
        const offset = next.offsetTop - nav.scrollTop;
        if (offset < 0) nav.scrollTop += offset;
        else if (offset + next.offsetHeight > nav.clientHeight) nav.scrollTop += offset + next.offsetHeight - nav.clientHeight;
      }
    }
  }

  const observer = new ResizeObserver(entries => {
    for (const entry of entries) {
      const width = entry.borderBoxSize[0]?.inlineSize ?? entry.contentRect.width;
      if (inputs.has(entry.target) && width && inputs.get(entry.target) !== width) {
        inputs.set(entry.target, width);
        resizeInput(entry.target);
      }
      const rail = readers.get(entry.target);
      if (rail) {
        const height = rail.reader.clientHeight;
        if (height && height !== rail.height && rail.following) rail.reader.scrollTop = rail.reader.scrollHeight;
        rail.height = height;
        rail.scrollTop = rail.reader.scrollTop;
        activate(rail);
      }
    }
  });

  function initRail(reader, slot) {
    const nav = document.createElement('nav');
    nav.className = 'wb-user-rail';
    nav.setAttribute('aria-label', '跳转到用户消息');
    const rail = { reader, nav, rows: [], buttons: [], current: null,
      height: reader.clientHeight, scrollTop: reader.scrollTop, following: atBottom(reader) };
    nav.addEventListener('click', event => {
      const index = rail.buttons.indexOf(event.target.closest('button'));
      if (index < 0) return;
      const row = rail.rows[index];
      reader.scrollTop += row.getBoundingClientRect().top - reader.getBoundingClientRect().top - 12;
      rail.scrollTop = reader.scrollTop;
      rail.following = atBottom(reader);
      row.classList.remove('wb-user-jump-hit');
      requestAnimationFrame(() => row.classList.add('wb-user-jump-hit'));
      activate(rail);
    });
    nav.addEventListener('keydown', event => {
      const index = rail.buttons.indexOf(event.target);
      const step = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : 0;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? rail.buttons.length - 1 : step ? index + step : -1;
      if (index < 0 || !rail.buttons[next]) return;
      event.preventDefault();
      event.stopPropagation();
      rail.buttons[next].focus();
    });
    slot.append(nav);
    readers.set(reader, rail);
    observer.observe(reader);
    return rail;
  }

  function sync(stage) {
    for (const [reader, rail] of readers) if (!stage.contains(reader) || !stage.contains(rail.nav)) {
      observer.unobserve(reader);
      readers.delete(reader);
    }
    for (const input of inputs.keys()) if (!stage.contains(input)) {
      observer.unobserve(input);
      inputs.delete(input);
    }
    for (const input of stage.querySelectorAll(inputSelector)) if (!inputs.has(input)) {
      inputs.set(input, 0);
      observer.observe(input);
      if (input.offsetWidth) resizeInput(input);
    }
    for (const reader of stage.querySelectorAll(readerSelector)) {
      const slot = reader.nextElementSibling;
      if (!slot?.matches('.wb-latest-anchor-slot')) continue;
      const rows = [...reader.querySelectorAll(':scope > .wb-msg.is-user')].filter(row =>
        !row.classList.contains('is-pending') && !row.dataset.historyKey?.startsWith('pending:'));
      const rail = readers.get(reader) || initRail(reader, slot);
      rail.nav.hidden = !rows.length;
      if (rows.length === rail.rows.length && rows.every((row, index) => rail.rows[index] === row)) {
        activate(rail);
        continue;
      }
      const focusedRow = rail.rows[rail.buttons.indexOf(document.activeElement)];
      rail.rows = rows;
      rail.current = null;
      rail.buttons = rows.map((row, index) => {
        const button = document.createElement('button');
        const label = row.querySelector('.wb-msg-bubble')?.textContent.trim().replace(/\s+/g, ' ').slice(0, 80) || '图片或附件';
        button.type = 'button';
        button.tabIndex = -1;
        button.title = label;
        button.setAttribute('aria-label', `第 ${index + 1} 条用户消息，${label}`);
        return button;
      });
      rail.nav.replaceChildren(...rail.buttons);
      activate(rail);
      const index = rows.indexOf(focusedRow);
      if (index >= 0) rail.buttons[index].focus({ preventScroll: true });
    }
  }

  document.addEventListener('scroll', event => {
    const rail = readers.get(event.target);
    if (!rail) return;
    const { reader } = rail;
    const end = atBottom(reader);
    // A viewport shrink can emit a scroll before ResizeObserver runs. It
    // should not be mistaken for the reader deliberately leaving the bottom.
    if (reader.clientHeight === rail.height || end) rail.following = end;
    rail.scrollTop = reader.scrollTop;
    activate(rail);
  }, true);
  for (const type of ['wheel', 'pointerdown', 'keydown']) {
    document.addEventListener(type, event => {
      const reader = event.target.closest?.(readerSelector);
      const rail = readers.get(reader);
      if (!rail) return;
      const scrollingUp = type === 'wheel' && event.deltaY < 0 ||
        type === 'keydown' && (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey));
      const dragging = type === 'pointerdown' && (
        event.pointerType === 'touch' ||
        (event.target === reader && event.clientX >= reader.getBoundingClientRect().left + reader.clientWidth)
      );
      if (scrollingUp || dragging) rail.following = false;
    }, { capture: true, passive: true });
  }
  window.KhDesktopConversation = { resizeInput, sync };
})();
