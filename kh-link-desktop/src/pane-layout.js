(function (root) {
  'use strict';

  const pad = 10, gap = 10, minimumWidth = 316, minimumHeight = 248, snapDistance = 11;
  const storagePrefix = 'khlink:desktop:member-layout:v1:';
  const clamp = (value, low, high) => Math.max(low, Math.min(value, Math.max(low, high)));
  let active;
  // Keep the current trial usable when local storage is unavailable in an embedded view.
  const sessionLayouts = new Map();

  function readLayout(key) {
    try {
      const raw = root.localStorage.getItem(storagePrefix + key);
      if (raw) return JSON.parse(raw);
    } catch { /* Storage may be disabled or contain an obsolete value. */ }
    return sessionLayouts.get(key) || null;
  }

  function tiles(count, width, height, narrow) {
    if (!count) return [];
    const maxCols = Math.max(1, Math.floor((width - 2 * pad + gap) / (minimumWidth + gap)));
    const available = narrow ? 1 : Math.min(maxCols, Math.max(2, Math.round(Math.sqrt(count * width / Math.max(height, minimumHeight)))));
    const rows = Math.ceil(count / available);
    const cols = Math.ceil(count / rows);
    const rowHeight = narrow
      ? Math.max(minimumHeight, Math.min(height - 2 * pad, 560))
      : Math.max(minimumHeight, Math.floor((height - 2 * pad - (rows - 1) * gap) / rows));
    return Array.from({length: count}, (_, i) => {
      const row = Math.floor(i / cols), inRow = Math.min(cols, count - row * cols);
      const space = width - 2 * pad + gap;
      const x = pad + Math.round((i % cols) * space / inRow);
      const right = pad + Math.round((i % cols + 1) * space / inRow) - gap;
      return {x, y: pad + row * (rowHeight + gap), w: Math.max(1, right - x), h: rowHeight, z: 1};
    });
  }

  function validRect(rect) {
    return rect && ['x','y','w','h'].every(key => Number.isFinite(rect[key])) && rect.w > 0 && rect.h > 0;
  }

  function clampRect(rect, width, height) {
    const w = clamp(rect.w, Math.min(minimumWidth, width - 2 * pad), width - 2 * pad);
    const h = clamp(rect.h, minimumHeight, Math.max(minimumHeight, height * 2));
    return {
      x: Math.round(clamp(rect.x, pad, width - pad - w)), y: Math.round(Math.max(pad, rect.y)),
      w: Math.round(w), h: Math.round(h), z: clamp(Math.round(rect.z) || 1, 1, 9999)
    };
  }

  function intersects(a, b, tolerance = 0) {
    return Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > tolerance &&
      Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > tolerance;
  }

  function restoredFrames(panes, saved, width, height) {
    const frames = new Map();
    if (!saved?.frames || !Number.isFinite(saved.width) || saved.width <= 0 || !Number.isFinite(saved.height) || saved.height <= 0) return frames;
    const sx = width / saved.width, sy = height / saved.height;
    for (const id of panes.keys()) {
      const rect = Object.hasOwn(saved.frames, id) && saved.frames[id];
      if (validRect(rect)) frames.set(id, clampRect({x: rect.x * sx, y: rect.y * sy, w: rect.w * sx, h: rect.h * sy, z: rect.z}, width, height));
    }
    return frames;
  }

  function introducedOverlap(frames, original) {
    const entries = [...frames];
    for (let i = 1; i < entries.length; i++) {
      const [id, rect] = entries[i];
      for (let j = 0; j < i; j++) {
        const [otherId, other] = entries[j];
        // Positions and dimensions each round to CSS pixels. Only act on a new, visible collision.
        if (intersects(rect, other, 2) && !intersects(original[id], original[otherId])) return true;
      }
    }
    return false;
  }

  function save(state) {
    const {board, key, frames} = state;
    if (state.narrow || !board.clientWidth || !board.clientHeight) return;
    const snapshot = {width: board.clientWidth, height: board.clientHeight, frames: Object.fromEntries(frames)};
    let saved = snapshot;
    if (state.temporarySize) {
      // Editing the smaller desk should not replace the layout used by the larger desk.
      const previous = Array.isArray(state.saved?.alternates) ? state.saved.alternates : [];
      const others = previous.filter(view => view && (view.width !== snapshot.width || view.height !== snapshot.height));
      saved = {...state.saved, alternates: [snapshot, ...others.slice(0, 3)]};
    }
    sessionLayouts.set(key, saved);
    try { root.localStorage.setItem(storagePrefix + key, JSON.stringify(saved)); } catch { /* Session fallback above. */ }
    state.saved = saved;
  }

  function paint(pane, frame) {
    Object.assign(pane.style, {
      left: frame.x + 'px', top: frame.y + 'px', width: frame.w + 'px', height: frame.h + 'px',
      zIndex: String(frame.z)
    });
  }

  function arrange(state) {
    const {board} = state, width = board.clientWidth, height = board.clientHeight;
    if (!width || !height || !board.isConnected) return;
    if (state.gesture) {
      // The board owns pointer capture, so removing the dragged member doesn't end the gesture itself.
      if (state.panes.get(state.gesture.id)?.parentElement !== board) {
        state.layoutPending = false;
        finish(state, false);
      } else {
        state.layoutPending = true;
        return;
      }
    }
    const panes = [...board.children].filter(node => node.matches('.wb-split-col[data-source-thread]'));
    state.panes = new Map(panes.map(pane => [pane.dataset.sourceThread, pane]));
    state.narrow = width < minimumWidth * 2 + gap + 2 * pad;
    board.classList.toggle('is-narrow', state.narrow);
    const tiled = tiles(panes.length, width, height, state.narrow);
    const saved = !state.narrow && state.saved;
    let frames = restoredFrames(state.panes, saved, width, height);
    state.temporarySize = Boolean(frames.size && (saved.width !== width || saved.height !== height) && introducedOverlap(frames, saved.frames));
    if (state.temporarySize) {
      const view = Array.isArray(saved.alternates) && saved.alternates.find(entry => entry?.width === width && entry.height === height);
      frames = restoredFrames(state.panes, view, width, height);
    }
    const hasPositions = frames.size > 0;
    panes.forEach((pane, i) => {
      const id = pane.dataset.sourceThread;
      if (frames.has(id)) return;
      let frame = tiled[i];
      if (hasPositions && [...frames.values()].some(other => intersects(frame, other))) {
        frame = tiled.find(tile => ![...frames.values()].some(other => intersects(tile, other))) ||
          {...frame, y: Math.max(pad, ...[...frames.values()].map(other => other.y + other.h + gap))};
      }
      frames.set(id, frame);
    });
    state.frames = frames;
    for (const [id, pane] of state.panes) {
      paint(pane, frames.get(id));
      for (const handle of pane.querySelectorAll('[data-pane-drag],[data-pane-resize]')) {
        handle.tabIndex = state.narrow ? -1 : 0;
      }
    }
    if (state.front && state.panes.has(state.front)) raise(state, state.front);
  }

  function raise(state, id) {
    const pane = state.panes.get(id);
    if (!pane) return;
    const changed = state.front !== id;
    if (changed) {
      state.panes.get(state.front)?.classList.remove('pane-front');
      state.front = id;
    }
    pane.classList.add('pane-front');
    const frame = state.frames.get(id);
    const otherIds = [...state.frames.keys()].filter(key => key !== id)
      .sort((a, b) => state.frames.get(a).z - state.frames.get(b).z);
    otherIds.concat(id).forEach((key, i) => {
      state.frames.get(key).z = i + 1;
      state.panes.get(key).style.zIndex = String(i + 1);
    });
    if (changed) {
      state.board.dispatchEvent(new CustomEvent('kh-pane-focus', { bubbles: true, detail: { id } }));
    }
    return frame;
  }

  function setGuide(board, axis, value) {
    const attribute = 'data-snap-' + axis, prop = '--pane-guide-' + axis;
    if (value == null) {
      board.removeAttribute(attribute);
      board.style.removeProperty(prop);
    } else {
      board.setAttribute(attribute, '');
      board.style.setProperty(prop, value + 'px');
    }
  }

  // The guide sits on the moving window's edge. Between adjacent windows the normal gutter remains.
  function nearest(candidates, start, end, resizing) {
    let best = null, distance = snapDistance + 1;
    for (const [position, trailing] of candidates) {
      if (resizing && !trailing) continue;
      const delta = position - (trailing ? end : start), d = Math.abs(delta);
      if (d < distance) { best = {delta, position}; distance = d; }
    }
    return best;
  }

  function adjust(state, gesture, dx, dy) {
    const {board} = state, {origin, id, resizing} = gesture;
    const width = board.clientWidth;
    const height = gesture.canvasHeight;
    const roomW = width - pad - origin.x, roomH = height - pad - origin.y;
    const frame = {...origin};
    if (resizing) {
      frame.w = clamp(origin.w + dx, minimumWidth, roomW);
      frame.h = clamp(origin.h + dy, minimumHeight, roomH);
    } else {
      frame.x = clamp(origin.x + dx, pad, width - pad - origin.w);
      frame.y = clamp(origin.y + dy, pad, height - pad - origin.h);
    }
    const xs = [[pad, false], [width - pad, true]];
    const ys = [[pad, false], [height - pad, true]];
    for (const [otherId, other] of state.frames) {
      if (otherId === id) continue;
      if (frame.y <= other.y + other.h + gap && other.y <= frame.y + frame.h + gap) {
        xs.push([other.x, false], [other.x + other.w + gap, false], [other.x - gap, true], [other.x + other.w, true]);
      }
      if (frame.x <= other.x + other.w + gap && other.x <= frame.x + frame.w + gap) {
        ys.push([other.y, false], [other.y + other.h + gap, false], [other.y - gap, true], [other.y + other.h, true]);
      }
    }
    const xSnap = nearest(xs, frame.x, frame.x + frame.w, resizing);
    const ySnap = nearest(ys, frame.y, frame.y + frame.h, resizing);
    const left = resizing ? 'w' : 'x', top = resizing ? 'h' : 'y';
    const x = frame[left] + (xSnap?.delta || 0), y = frame[top] + (ySnap?.delta || 0);
    frame[left] = Math.round(clamp(x, resizing ? minimumWidth : pad, resizing ? roomW : width - pad - frame.w));
    frame[top] = Math.round(clamp(y, resizing ? minimumHeight : pad, resizing ? roomH : height - pad - frame.h));
    setGuide(board, 'x', frame[left] === Math.round(x) ? xSnap?.position : null);
    setGuide(board, 'y', frame[top] === Math.round(y) ? ySnap?.position : null);
    state.frames.set(id, frame);
    paint(state.panes.get(id), frame);
  }

  function begin(state, pane, handle) {
    const id = pane.dataset.sourceThread;
    const origin = {...raise(state, id)};
    return {
      id, origin, resizing: handle.hasAttribute('data-pane-resize'),
      canvasHeight: Math.max(state.board.clientHeight, ...[...state.frames.values()].map(frame => frame.y + frame.h + pad))
    };
  }

  function finish(state, keep) {
    const gesture = state.gesture;
    if (!gesture) return;
    const {board} = state;
    state.gesture = null;
    if (board.hasPointerCapture(gesture.pointerId)) board.releasePointerCapture(gesture.pointerId);
    if (gesture.started) {
      if (keep) save(state);
      else {
        state.frames.set(gesture.id, gesture.origin);
        paint(state.panes.get(gesture.id), gesture.origin);
      }
    }
    state.panes.get(gesture.id)?.classList.remove('pane-moving');
    board.classList.remove('is-positioning');
    setGuide(board, 'x', null);
    setGuide(board, 'y', null);
    if (state.layoutPending) {
      state.layoutPending = false;
      arrange(state);
    }
  }

  function mount(board, key) {
    if (!board || !key || board.closest('body.mobile-wb')) return;
    if (active?.board === board && active.key === key) { arrange(active); return; }
    unmount();
    const state = {board, key, saved: readLayout(key), events: new AbortController(), panes: new Map(), frames: new Map()};
    active = state;
    board.classList.add('wb-pane-board');
    const on = (type, listener) => board.addEventListener(type, listener, {signal: state.events.signal});
    const paneOf = element => {
      const pane = element.closest?.('.wb-split-col[data-source-thread]');
      return pane?.parentElement === board && state.frames.has(pane.dataset.sourceThread) ? pane : null;
    };
    const handleOf = element => {
      const handle = element.closest?.('[data-pane-drag],[data-pane-resize]');
      const interactive = element.closest?.('button,input,textarea,select,a,[role="button"]');
      return handle && (!interactive || interactive === handle || !handle.contains(interactive)) ? handle : null;
    };
    on('pointerdown', event => {
      const pane = paneOf(event.target);
      if (!pane || event.button !== 0 || !event.isPrimary || state.gesture) return;
      const handle = handleOf(event.target);
      if (!handle || state.narrow) { raise(state, pane.dataset.sourceThread); return; }
      const gesture = begin(state, pane, handle);
      Object.assign(gesture, {pointerId:event.pointerId, x:event.clientX, y:event.clientY, scroll:board.scrollTop, started:false});
      state.gesture = gesture;
      handle.focus({preventScroll:true});
      board.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    on('pointermove', event => {
      const gesture = state.gesture;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
      if (!gesture.started && Math.max(Math.abs(dx), Math.abs(dy)) < 3) return;
      if (!gesture.started) {
        gesture.started = true;
        board.classList.add('is-positioning');
        state.panes.get(gesture.id).classList.add('pane-moving');
      }
      const rect = board.getBoundingClientRect();
      if (event.clientY < rect.top + 22) board.scrollTop -= 14;
      if (event.clientY > rect.bottom - 22) board.scrollTop += 14;
      adjust(state, gesture, dx, dy + board.scrollTop - gesture.scroll);
    });
    on('pointerup', event => { if (event.pointerId === state.gesture?.pointerId) finish(state, true); });
    on('pointercancel', event => { if (event.pointerId === state.gesture?.pointerId) finish(state, false); });
    on('lostpointercapture', event => { if (event.pointerId === state.gesture?.pointerId) finish(state, false); });
    on('focusin', event => {
      const pane = paneOf(event.target);
      if (pane && state.front !== pane.dataset.sourceThread) raise(state, pane.dataset.sourceThread);
    });
    on('keydown', event => {
      if (event.key === 'Escape' && state.gesture) { finish(state, false); event.preventDefault(); return; }
      const handle = handleOf(event.target), pane = paneOf(event.target);
      if (!pane || !handle || state.narrow || event.target !== handle || state.gesture) return;
      const directions = {ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1]};
      const direction = directions[event.key];
      if (!direction || event.altKey || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? 64 : 24;
      adjust(state, begin(state, pane, handle), direction[0] * step, direction[1] * step);
      save(state);
      setGuide(board, 'x', null);
      setGuide(board, 'y', null);
    });
    state.observer = new ResizeObserver(() => arrange(state));
    state.observer.observe(board);
    arrange(state);
  }

  function reset(board) {
    if (!active || active.board !== board) return;
    finish(active, false);
    sessionLayouts.delete(active.key);
    try { root.localStorage.removeItem(storagePrefix + active.key); } catch { /* Session reset still applies. */ }
    active.saved = null;
    active.board.scrollTop = 0;
    arrange(active);
  }

  function focus(board, id) {
    if (!active || active.board !== board) return;
    const frame = raise(active, id);
    if (!frame) return;
    const pane = active.panes.get(id);
    if (frame.y < board.scrollTop || frame.y + Math.min(frame.h, board.clientHeight) > board.scrollTop + board.clientHeight) {
      board.scrollTop = Math.max(0, frame.y - pad);
    }
    pane.querySelector('[data-pane-drag]')?.focus({preventScroll:true});
  }

  function unmount() {
    if (!active) return;
    finish(active, false);
    active.panes.get(active.front)?.classList.remove('pane-front');
    active.events.abort();
    active.observer.disconnect();
    active = null;
  }

  root.KhPaneLayout = {mount, reset, focus, unmount};
})(window);
