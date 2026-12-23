'use strict';

// Keep the list itself as the native vertical scroller. Only claim a horizontal
// swipe, or a vertical movement after the same 550 ms hold as the Compose list.
function bindMobileRailGestures(rail) {
  let gesture = null, revealed = null, scrollFrame = 0, blockClick = false;
  const icons = {
    pin: '<path d="m9 3 9 4-2 2-1 5 1 2-1 1-5-2-4 6 2-7-4-2 1-1 3-1 2-5z"/>',
    rename: '<path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z"/>',
    archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11h14V8m-10 4h6"/>'
  };
  const rowAt = target => target.closest?.('[data-rail-key]');
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const touchOptions = {passive:false};

  function closeSwipe(animate = false) {
    if (!revealed) return false;
    const {row, tray, offset} = revealed;
    revealed = null;
    row.classList.remove('m-rail-swiping');
    row.style.removeProperty('transform');
    if (animate && offset && row.isConnected && !reducedMotion()) {
      tray.inert = true;
      const motion = row.animate([{transform:'translateX(' + offset + 'px)'}, {transform:'none'}], {duration:150, easing:'ease-out'});
      motion.onfinish = motion.oncancel = () => tray.remove();
    } else tray.remove();
    return true;
  }

  function reveal(row) {
    if (revealed?.row === row) return revealed;
    closeSwipe();
    const tray = document.createElement('div');
    tray.className = 'm-rail-swipe-actions';
    tray.setAttribute('role', 'group');
    tray.setAttribute('aria-label', '对话操作');
    const archived = row.dataset.archived === 'true';
    const buttons = [...(archived ? [] : [['pin', row.dataset.pinned === 'true' ? '取消置顶' : '置顶']]),
      ['rename', '重命名'], ['archive', archived ? '取消归档' : '归档']];
    for (const [verb, label] of buttons) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.railVerb = verb;
      button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + icons[verb] + '</svg><span>' + label + '</span>';
      tray.append(button);
    }
    const rect = row.getBoundingClientRect(), bounds = rail.getBoundingClientRect();
    Object.assign(tray.style, {
      top:(rect.top - bounds.top + rail.scrollTop) + 'px',
      right:Math.max(0, bounds.right - rect.right) + 'px',
      height:rect.height + 'px',
      width:Math.min(72 * buttons.length, rect.width * .76) + 'px',
    });
    rail.append(tray);
    row.classList.add('m-rail-swiping');
    revealed = {key:row.dataset.railKey, row, tray, width:tray.offsetWidth, offset:0, open:false};
    return revealed;
  }
  function offsetSwipe(value) {
    revealed.offset = Math.max(-revealed.width, Math.min(0, value));
    revealed.row.style.transform = 'translateX(' + revealed.offset + 'px)';
  }
  function settleOpen(row) {
    const swipe = reveal(row);
    const initial = swipe.offset;
    swipe.open = true;
    offsetSwipe(-swipe.width);
    if (!reducedMotion()) row.animate([{transform:'translateX(' + initial + 'px)'}, {transform:row.style.transform}], {duration:145, easing:'ease-out'});
  }

  // A synchronous list refresh replaces rows. Re-anchor an open tray by its
  // conversation ID so a later tap cannot hit a different conversation.
  new MutationObserver(() => {
    if (gesture && !gesture.row.isConnected) finish(true);
    if (!revealed || revealed.row.isConnected) return;
    const next = rail.querySelector('[data-rail-key="' + CSS.escape(revealed.key) + '"]');
    const open = revealed.open;
    closeSwipe();
    if (open && next) {
      reveal(next).open = true;
      offsetSwipe(-revealed.width);
    }
  }).observe(rail, {childList:true});

  function lift(g) {
    if (gesture !== g || !g.row.isConnected || !g.row.dataset.railSection || g.row.dataset.archived === 'true') return;
    const rows = [...rail.querySelectorAll('[data-rail-section="' + CSS.escape(g.row.dataset.railSection) + '"]')].filter(row => row.getClientRects().length);
    if (rows.length < 2) return;
    closeSwipe();
    // Snapshot positions before applying transforms. No DOM order changes until drop.
    g.rows = rows.map(row => {
      const rect = row.getBoundingClientRect();
      return {row, center:rect.top + rect.height / 2, height:rect.height};
    });
    g.index = rows.indexOf(g.row);
    g.target = g.index;
    g.startScroll = rail.scrollTop;
    g.mode = 'held';
    g.row.classList.add('m-rail-lifted');
    navigator.vibrate?.(10);
  }
  function moveLifted(g) {
    const delta = g.y - g.startY + rail.scrollTop - g.startScroll;
    const source = g.rows[g.index];
    const center = source.center + delta;
    let next = g.index;
    while (next + 1 < g.rows.length && center >= g.rows[next + 1].center) next++;
    while (next > 0 && center <= g.rows[next - 1].center) next--;
    g.row.style.transform = 'translateY(' + delta + 'px)';
    if (next === g.target) return;
    g.target = next;
    g.rows.forEach(({row}, index) => {
      if (index === g.index) return;
      const sign = index > g.index && index <= next ? -1 : index < g.index && index >= next ? 1 : 0;
      row.classList.toggle('m-rail-shifted', Boolean(sign));
      row.style.transform = sign ? 'translateY(' + (sign * source.height) + 'px)' : '';
    });
  }
  function followEdge() {
    scrollFrame = 0;
    if (gesture?.mode !== 'drag') return;
    const bounds = rail.getBoundingClientRect(), edge = Math.min(56, bounds.height / 5);
    const top = Math.max(0, bounds.top + edge - gesture.y);
    const bottom = Math.max(0, gesture.y - (bounds.bottom - edge));
    const speed = Math.max(-14, Math.min(14, (bottom - top) / 3));
    const before = rail.scrollTop;
    rail.scrollTop += speed;
    if (rail.scrollTop === before) return;
    moveLifted(gesture);
    scrollFrame = requestAnimationFrame(followEdge);
  }

  function finish(cancelled) {
    const g = gesture;
    if (!g) return;
    gesture = null;
    clearTimeout(g.timer);
    cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
    if (g.mode === 'swipe' && revealed) {
      if (cancelled ? g.wasOpen : g.velocity < -.8 || (g.velocity <= .8 && -revealed.offset > revealed.width / 2)) settleOpen(g.row);
      else closeSwipe(true);
    }
    if (g.rows) {
      for (const {row} of g.rows) {
        row.classList.remove('m-rail-lifted', 'm-rail-shifted');
        row.style.removeProperty('transform');
      }
      if (!cancelled && g.target !== g.index) {
        void window.KhWorkbench.moveRailRow(g.row.dataset.railKey, g.rows[g.target].row.dataset.railKey, g.target > g.index);
      }
    }
  }
  rail.addEventListener('touchstart', ev => {
    blockClick = false;
    if (gesture || ev.touches.length !== 1) { finish(true); return; }
    const row = rowAt(ev.target);
    if (!row || ev.target.closest('button, input, a')) return;
    const touch = ev.touches[0];
    const wasOpen = revealed?.row === row && revealed.open;
    if (!wasOpen) closeSwipe();
    const g = gesture = {row, id:touch.identifier, x:touch.clientX, y:touch.clientY, startY:touch.clientY, mode:'pending', wasOpen};
    if (!wasOpen) g.timer = setTimeout(() => lift(g), 550);
  }, {passive:true});
  rail.addEventListener('touchmove', ev => {
    const g = gesture;
    if (!g) return;
    const pt = ev.touches[0];
    if (ev.touches.length !== 1 || pt.identifier !== g.id) { finish(true); return; }
    const dx = pt.clientX - g.x, dy = pt.clientY - g.startY;
    g.y = pt.clientY;
    if (g.mode === 'pending') {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 7) return;
      clearTimeout(g.timer);
      if (Math.abs(dx) <= Math.abs(dy) * 1.2 || (!g.wasOpen && dx > 0)) { finish(true); closeSwipe(); return; }
      g.mode = 'swipe';
      reveal(g.row);
      g.prevX = g.x;
      g.prevTime = ev.timeStamp - 30;
    }
    if (!ev.cancelable) { finish(true); return; }
    ev.preventDefault();
    if (g.mode === 'swipe') {
      g.velocity = (pt.clientX - g.prevX) / Math.max(1, ev.timeStamp - g.prevTime);
      g.prevX = pt.clientX;
      g.prevTime = ev.timeStamp;
      offsetSwipe((g.wasOpen ? -revealed.width : 0) + dx);
    } else if (g.mode === 'drag' || Math.abs(dy) >= 5) {
      g.mode = 'drag';
      moveLifted(g);
      if (!scrollFrame) followEdge();
    }
  }, touchOptions);
  rail.addEventListener('touchend', ev => {
    const g = gesture;
    if (!g) return;
    if (g.mode === 'swipe' && ev.timeStamp - g.prevTime > 100) g.velocity = 0;
    if (g.mode !== 'pending' || g.wasOpen) {
      blockClick = true;
      if (ev.cancelable) ev.preventDefault();
      if (g.mode === 'pending') closeSwipe(true);
    }
    finish(false);
  }, touchOptions);
  rail.addEventListener('touchcancel', () => finish(true), {passive:true});
  rail.addEventListener('contextmenu', ev => {
    if (gesture && rowAt(ev.target)) { ev.preventDefault(); ev.stopPropagation(); }
  });
  document.addEventListener('click', ev => {
    const button = ev.target.closest('[data-rail-verb]');
    if (revealed && button && revealed.tray.contains(button)) {
      ev.preventDefault(); ev.stopPropagation();
      const key = revealed.key;
      closeSwipe();
      void window.KhWorkbench.railAction(key, button.dataset.railVerb);
    } else if (blockClick && ev.detail && rowAt(ev.target)) {
      ev.preventDefault(); ev.stopPropagation();
      blockClick = false;
    } else if (revealed) {
      if (rowAt(ev.target) === revealed.row) { ev.preventDefault(); ev.stopPropagation(); }
      closeSwipe(true);
    }
  }, true);
  window.addEventListener('resize', () => { finish(true); closeSwipe(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { finish(true); closeSwipe(); } });
  return () => closeSwipe(true);
}
