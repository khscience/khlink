'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'src');
const tick = () => new Promise((r) => setImmediate(r));
const flush = async (n = 4) => { for (let i = 0; i < n; i++) await tick(); };
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

// Lightweight DOM implementation supporting querySelector, closest, classList,
// dataset, HTML parsing (minimal for testing rendered markup/elements), and events.
function createMiniDom() {
  class ClassList {
    constructor(el) { this.el = el; this.set = new Set(); }
    _syncFromAttr(val) {
      this.set = new Set(String(val || '').split(/\s+/).filter(Boolean));
    }
    _syncToAttr() {
      this.el.attrs.class = [...this.set].join(' ');
    }
    add(...names) { for (const n of names) if (n) this.set.add(n); this._syncToAttr(); }
    remove(...names) { for (const n of names) this.set.delete(n); this._syncToAttr(); }
    contains(n) { return this.set.has(n); }
    toggle(n, force) {
      const on = force === undefined ? !this.set.has(n) : Boolean(force);
      if (on) this.set.add(n); else this.set.delete(n);
      this._syncToAttr();
      return on;
    }
  }

  function decodeHtmlAttr(str) {
    return String(str ?? '')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function parseHtmlFragment(html, ownerDoc) {
    const root = ownerDoc.createElement('div');
    const stack = [root];
    const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g;
    const voidTags = new Set(['img', 'input', 'br', 'hr', 'meta', 'link', 'col', 'source']);
    let m;
    while ((m = tokenRe.exec(html)) !== null) {
      const parent = stack[stack.length - 1];
      if (m[1]) {
        const closing = m[1].toUpperCase();
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].tagName === closing) { stack.length = i; break; }
        }
      } else if (m[2]) {
        const el = ownerDoc.createElement(m[2]);
        const attrStr = m[3] || '';
        const attrRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
        let am;
        while ((am = attrRe.exec(attrStr)) !== null) {
          const val = am[2] ?? am[3] ?? am[4] ?? '';
          el.setAttribute(am[1], decodeHtmlAttr(val));
        }
        parent.appendChild(el);
        if (!m[4] && !voidTags.has(m[2].toLowerCase())) stack.push(el);
      } else if (m[5]) {
        parent._nodes.push(m[5]);
        parent._textParts.push(decodeHtmlAttr(m[5]));
      }
    }
    return root.children;
  }

  function matchesSingle(el, sel) {
    if (!el || !sel) return false;
    let s = sel.trim();
    if (!s || s === '*') return true;
    // Attribute selectors
    const attrRe = /\[([^\]=]+)(?:="([^"]*)"|='([^']*)'|=([^\]]*))?\]/g;
    let am;
    while ((am = attrRe.exec(s)) !== null) {
      const name = am[1].trim();
      const rawExpected = am[2] ?? am[3] ?? am[4];
      if (!(name in el.attrs)) return false;
      if (rawExpected !== undefined) {
        const expected = rawExpected.replace(/\\(.)/g, '$1');
        if (el.attrs[name] !== expected) return false;
      }
    }
    s = s.replace(attrRe, '');
    // Ignore pseudo-classes like :not(...)
    s = s.replace(/:[a-z-]+(?:\([^)]*\))?/gi, '');
    const idMatch = /#([\w-]+)/.exec(s);
    if (idMatch && el.id !== idMatch[1]) return false;
    s = s.replace(/#[\w-]+/g, '');
    const classes = [...s.matchAll(/\.([\w-]+)/g)].map((x) => x[1]);
    for (const c of classes) if (!el.classList.contains(c)) return false;
    s = s.replace(/\.[\w-]+/g, '');
    if (s && el.tagName !== s.toUpperCase()) return false;
    return true;
  }

  function matchesSelector(el, selector) {
    return String(selector).split(',').some((branch) => {
      const parts = branch.trim().split(/\s+/).filter(Boolean);
      if (!parts.length) return false;
      if (!matchesSingle(el, parts[parts.length - 1])) return false;
      let cur = el.parentElement;
      for (let i = parts.length - 2; i >= 0; i--) {
        while (cur && !matchesSingle(cur, parts[i])) cur = cur.parentElement;
        if (!cur) return false;
        cur = cur.parentElement;
      }
      return true;
    });
  }

  class Element {
    constructor(tag, doc) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.ownerDocument = doc;
      this.attrs = {};
      this.dataset = new Proxy({}, {
        get: (_, prop) => {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
          return this.attrs[attr];
        },
        set: (_, prop, value) => {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
          this.attrs[attr] = String(value);
          return true;
        },
        deleteProperty: (_, prop) => {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
          delete this.attrs[attr];
          return true;
        },
      });
      this.classList = new ClassList(this);
      this.style = {
        _props: {},
        setProperty(k, v) { this._props[k] = v; },
      };
      this.children = [];
      this._nodes = [];
      this._textParts = [];
      this._rawHtml = '';
      this.parentElement = null;
      this.parentNode = null;
      this.listeners = new Map();
      this.disabled = false;
      this.hidden = false;
      this.checked = false;
      this.open = false;
      this.scrollTop = 0;
      this.scrollHeight = 100;
      this.clientHeight = 100;
      this.clientWidth = 400;
      this.offsetHeight = 220;
      this.selectionStart = 0;
      this.selectionEnd = 0;
      this._value = '';
      this._captured = new Set();
    }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.setAttribute('id', v); }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.setAttribute('class', v); }
    get value() { return this._value; }
    set value(v) { this._value = String(v ?? ''); }
    get src() { return this.attrs.src || ''; }
    set src(v) { this.setAttribute('src', v); }
    get title() { return this.attrs.title || ''; }
    set title(v) { this.setAttribute('title', v); }
    get isConnected() { return Boolean(this.parentElement || this === this.ownerDocument.body); }
    get firstChild() { return this.children[0] || null; }
    get firstElementChild() { return this.children[0] || null; }
    get lastChild() { return this.children[this.children.length - 1] || null; }
    get nextElementSibling() {
      if (!this.parentElement) return null;
      const i = this.parentElement.children.indexOf(this);
      return i >= 0 ? this.parentElement.children[i + 1] || null : null;
    }
    get textContent() {
      if (this.children.length) return this._textParts.join('') + this.children.map((c) => c.textContent).join('');
      return this._textParts.join('');
    }
    set textContent(v) {
      this.children.forEach((c) => { c.parentElement = null; c.parentNode = null; });
      this.children = [];
      this._nodes = [String(v ?? '')];
      this._textParts = [String(v ?? '')];
      this._rawHtml = String(v ?? '');
    }
    get innerHTML() {
      if (this._nodes.length) {
        return this._nodes.map((n) => (typeof n === 'string' ? n : n.outerHTML)).join('');
      }
      return this._rawHtml;
    }
    set innerHTML(html) {
      this._rawHtml = String(html ?? '');
      this.children.forEach((c) => { c.parentElement = null; c.parentNode = null; });
      this.children = [];
      this._nodes = [];
      this._textParts = [];
      const tmp = this.ownerDocument.createElement('div');
      parseHtmlFragment(this._rawHtml, this.ownerDocument).forEach((k) => tmp.appendChild(k));
      // Re-parse directly into this element so interleaved text and child nodes keep exact order
      const root = this.ownerDocument.createElement('div');
      const stack = [root];
      const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g;
      const voidTags = new Set(['img', 'input', 'br', 'hr', 'meta', 'link', 'col', 'source']);
      let m;
      while ((m = tokenRe.exec(this._rawHtml)) !== null) {
        const parent = stack[stack.length - 1];
        if (m[1]) {
          const closing = m[1].toUpperCase();
          for (let i = stack.length - 1; i > 0; i--) {
            if (stack[i].tagName === closing) { stack.length = i; break; }
          }
        } else if (m[2]) {
          const el = this.ownerDocument.createElement(m[2]);
          const attrStr = m[3] || '';
          const attrRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
          let am;
          while ((am = attrRe.exec(attrStr)) !== null) {
            const val = am[2] ?? am[3] ?? am[4] ?? '';
            el.setAttribute(am[1], decodeHtmlAttr(val));
          }
          parent.appendChild(el);
          if (!m[4] && !voidTags.has(m[2].toLowerCase())) stack.push(el);
        } else if (m[5]) {
          parent._nodes.push(m[5]);
          parent._textParts.push(decodeHtmlAttr(m[5]));
        }
      }
      for (const n of [...root._nodes]) {
        if (typeof n === 'string') { this._nodes.push(n); this._textParts.push(decodeHtmlAttr(n)); }
        else this.appendChild(n);
      }
    }
    get outerHTML() {
      const attrs = Object.entries(this.attrs).map(([k, v]) => ` ${k}="${String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('');
      return `<${this.tagName.toLowerCase()}${attrs}>${this.innerHTML}</${this.tagName.toLowerCase()}>`;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    setAttribute(k, v) {
      const val = String(v ?? '');
      this.attrs[k] = val;
      if (k === 'class') this.classList._syncFromAttr(val);
      if (k === 'value') this._value = val;
      if (k === 'disabled') this.disabled = true;
      if (k === 'hidden') this.hidden = true;
    }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    hasAttribute(k) { return k in this.attrs; }
    removeAttribute(k) {
      delete this.attrs[k];
      if (k === 'disabled') this.disabled = false;
      if (k === 'hidden') this.hidden = false;
    }
    appendChild(child) {
      if (child.parentElement) child.remove();
      child.parentElement = this;
      child.parentNode = this;
      this.children.push(child);
      this._nodes.push(child);
      return child;
    }
    append(...nodes) { for (const n of nodes) if (n instanceof Element) this.appendChild(n); }
    prepend(node) {
      if (node instanceof Element) {
        if (node.parentElement) node.remove();
        node.parentElement = this;
        node.parentNode = this;
        this.children.unshift(node);
        this._nodes.unshift(node);
      }
    }
    after(node) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (node.parentElement) node.remove();
      node.parentElement = this.parentElement;
      node.parentNode = this.parentElement;
      this.parentElement.children.splice(idx + 1, 0, node);
      const nIdx = this.parentElement._nodes.indexOf(this);
      if (nIdx >= 0) this.parentElement._nodes.splice(nIdx + 1, 0, node);
    }
    insertBefore(child, ref) {
      if (child.parentElement) child.remove();
      const idx = ref ? this.children.indexOf(ref) : this.children.length;
      child.parentElement = this;
      child.parentNode = this;
      this.children.splice(idx < 0 ? this.children.length : idx, 0, child);
      const nIdx = ref ? this._nodes.indexOf(ref) : this._nodes.length;
      this._nodes.splice(nIdx < 0 ? this._nodes.length : nIdx, 0, child);
      return child;
    }
    insertAdjacentElement(pos, el) {
      if (pos === 'beforebegin' && this.parentElement) {
        this.parentElement.insertBefore(el, this);
      } else {
        this.appendChild(el);
      }
    }
    replaceChildren(...nodes) {
      this.children.forEach((c) => { c.parentElement = null; c.parentNode = null; });
      this.children = [];
      this._nodes = [];
      this._textParts = [];
      for (const n of nodes) if (n instanceof Element) this.appendChild(n);
    }
    replaceWith(next) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      const nIdx = this.parentElement._nodes.indexOf(this);
      if (idx >= 0) {
        if (next.parentElement) next.remove();
        next.parentElement = this.parentElement;
        next.parentNode = this.parentElement;
        this.parentElement.children.splice(idx, 1, next);
        if (nIdx >= 0) this.parentElement._nodes.splice(nIdx, 1, next);
      }
      this.parentElement = null;
      this.parentNode = null;
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      const nIdx = this.parentElement._nodes.indexOf(this);
      if (nIdx >= 0) this.parentElement._nodes.splice(nIdx, 1);
      this.parentElement = null;
      this.parentNode = null;
    }
    matches(sel) { return matchesSelector(this, sel); }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (matchesSelector(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const arr = this.listeners.get(type);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    }
    dispatchEvent(evt) {
      evt.target = evt.target || this;
      evt.preventDefault = evt.preventDefault || (() => {});
      evt.stopPropagation = evt.stopPropagation || (() => { evt._stopped = true; });
      evt.stopImmediatePropagation = evt.stopImmediatePropagation || (() => { evt._immStopped = true; evt._stopped = true; });
      let cur = this;
      while (cur) {
        const list = [...(cur.listeners.get(evt.type) || [])];
        for (const fn of list) {
          fn(evt);
          if (evt._immStopped) return;
        }
        if (evt._stopped || !evt.bubbles) break;
        cur = cur.parentElement;
      }
    }
    getBoundingClientRect() { return { left: 0, top: 0, right: 400, bottom: 40, width: 400, height: 40 }; }
    getClientRects() { return [{ width: 40, height: 40 }]; }
    focus() { this.ownerDocument.activeElement = this; }
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
    scrollIntoView() {}
    showModal() { this.open = true; }
    close(val) {
      if (val !== undefined) this.returnValue = String(val);
      this.open = false;
      this.dispatchEvent({ type: 'close', bubbles: false });
    }
    cloneNode(deep) {
      const copy = this.ownerDocument.createElement(this.tagName.toLowerCase());
      for (const [k, v] of Object.entries(this.attrs)) copy.setAttribute(k, v);
      copy._value = this._value;
      copy.disabled = this.disabled;
      copy.hidden = this.hidden;
      copy.checked = this.checked;
      if (deep) copy.innerHTML = this.innerHTML;
      return copy;
    }
    isEqualNode(other) {
      return Boolean(other && this.outerHTML === other.outerHTML);
    }
    setPointerCapture(id) { this._captured.add(id); this.lastCaptured = id; }
    releasePointerCapture(id) { this._captured.delete(id); this.lastReleased = id; }
    hasPointerCapture(id) { return this._captured.has(id); }
    setCustomValidity() {}
    reportValidity() {}
    click() { this.dispatchEvent({ type: 'click', bubbles: true }); }
  }

  class TemplateElement extends Element {
    constructor(doc) { super('template', doc); this.content = new Element('#fragment', doc); }
    set innerHTML(html) {
      this._rawHtml = String(html ?? '');
      this.content.innerHTML = this._rawHtml;
    }
    get innerHTML() {
      if (this.children.length) {
        return this._textParts.join('') + this.children.map((c) => c.outerHTML).join('');
      }
      return this._rawHtml;
    }
  }

  const docListeners = new Map();
  const doc = {
    hidden: false,
    readyState: 'complete',
    activeElement: null,
    documentElement: null,
    body: null,
    createElement(tag) {
      return String(tag).toLowerCase() === 'template' ? new TemplateElement(doc) : new Element(tag, doc);
    },
    createElementNS(_, tag) {
      return doc.createElement(tag);
    },
    getElementById(id) {
      return doc.body.querySelector(`#${id}`);
    },
    querySelector(sel) { return doc.body.querySelector(sel); },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent(evt) {
      evt.preventDefault = evt.preventDefault || (() => {});
      evt.stopPropagation = evt.stopPropagation || (() => {});
      evt.stopImmediatePropagation = evt.stopImmediatePropagation || (() => { evt._immStopped = true; });
      const list = [...(docListeners.get(evt.type) || [])];
      for (const fn of list) {
        fn(evt);
        if (evt._immStopped) break;
      }
    },
  };
  doc.documentElement = new Element('html', doc);
  doc.body = new Element('body', doc);
  return { doc, Element };
}

function createWindowEnv(doc, extras = {}) {
  const winListeners = new Map();
  const intervals = [];
  const timeouts = [];
  let timerSeq = 0;
  const storage = new Map();
  const eventListeners = new Map();
  const env = {
    document: doc,
    console,
    URL,
    URLSearchParams,
    Date,
    Math,
    Promise,
    Set,
    Map,
    WeakMap,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    JSON,
    Uint8Array,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    encodeURIComponent,
    decodeURIComponent,
    innerWidth: 1400,
    innerHeight: 900,
    CSS: { escape: (s) => String(s).replace(/([^\w-])/g, '\\$1') },
    crypto: { randomUUID: () => '11111111-2222-4333-8444-' + String(++timerSeq).padStart(12, '0') },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: {
      clipboard: {
        written: [],
        writeText: async (text) => { env.navigator.clipboard.written.push(text); },
      },
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    getSelection: () => ({ isCollapsed: true, toString: () => '' }),
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame: (cb) => { cb(Date.now()); return ++timerSeq; },
    cancelAnimationFrame: () => {},
    ResizeObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    CustomEvent: class { constructor(type, opts = {}) { this.type = type; this.detail = opts.detail; } },
    Event: class { constructor(type, opts = {}) { this.type = type; this.bubbles = Boolean(opts.bubbles); } },
    setInterval: (fn, ms) => { const id = ++timerSeq; intervals.push({ id, fn, ms }); return id; },
    clearInterval: (id) => { const i = intervals.findIndex((x) => x.id === id); if (i >= 0) intervals.splice(i, 1); },
    setTimeout: (fn, ms) => { const id = ++timerSeq; timeouts.push({ id, fn, ms }); return id; },
    clearTimeout: (id) => { const i = timeouts.findIndex((x) => x.id === id); if (i >= 0) timeouts.splice(i, 1); },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent(evt) {
      for (const fn of [...(winListeners.get(evt.type) || [])]) fn(evt);
    },
    _emitTauri(name, payload) {
      for (const fn of [...(eventListeners.get(name) || [])]) fn({ payload });
    },
    _intervals: intervals,
    _timeouts: timeouts,
    _eventListeners: eventListeners,
    ...extras,
  };
  env.window = env;
  env.globalThis = env;
  env.self = env;
  return vm.createContext(env);
}

// ---- D-1, D-6 (JS), D-10, D-11, D-14, D-15: workspace-chrome.js ----
function loadWorkspaceChrome(invokeImpl, wbStub = {}) {
  const { doc } = createMiniDom();
  doc.body.innerHTML = `
    <div id="chrome-quotas"></div>
    <button id="chrome-toggle-sidebar"></button>
    <div id="chrome-side-drawer" class="hidden">
      <div id="chrome-side-resizer"></div>
      <div id="chrome-side-content"></div>
    </div>
    <span id="chrome-diff-badge" class="hidden"></span>
    <div id="usage-view" class="hidden"></div>
    <div id="chrome-help-dialog" class="hidden"></div>
  `;
  const toasts = [];
  const invokeCalls = [];
  const ctx = createWindowEnv(doc, {
    KhWorkbenchMd: require(path.join(SRC, 'workbench-md.js')),
    toast: (m) => toasts.push(String(m)),
    KhWorkbench: {
      getContext: () => ({ selectedKind: 'thread', selectedId: 't1', cwd: 'C:/proj', threads: [{ id: 't1', title: 'T1', backend: 'codex', cwd: 'C:/proj', status: 'idle' }, { id: 't2', title: 'T2', backend: 'claude', cwd: 'C:/proj', status: 'running' }], backends: [] }),
      api: async (method, route) => invokeImpl('workbench_request', { method, route }),
      agentInfo: (b) => ({ short: b || 'Agent' }),
      agentLogo: () => '',
      hydrateVisibleImages: () => {},
      ...wbStub,
    },
    __TAURI__: {
      core: {
        invoke: async (cmd, args) => {
          invokeCalls.push({ cmd, args });
          return invokeImpl(cmd, args);
        },
      },
      event: {
        listen: async (name, cb) => {
          if (!ctx._eventListeners.has(name)) ctx._eventListeners.set(name, []);
          ctx._eventListeners.get(name).push(cb);
          return () => {};
        },
      },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(SRC, 'workspace-chrome.js'), 'utf8'), ctx, { filename: 'workspace-chrome.js' });
  return { ctx, doc, toasts, invokeCalls };
}

test('D-1: external https PDF links open in system browser via workbench_open_url instead of unsandboxed iframe', async () => {
  const { doc, invokeCalls } = loadWorkspaceChrome(async () => ({}));
  const pdfLink = doc.createElement('a');
  pdfLink.setAttribute('data-external-url', 'https://example.com/spec.pdf');
  doc.body.appendChild(pdfLink);

  doc.dispatchEvent({ type: 'click', target: pdfLink });
  await flush();
  assert.ok(invokeCalls.some((c) => c.cmd === 'workbench_open_url' && c.args.url === 'https://example.com/spec.pdf'));
  assert.equal(doc.getElementById('chrome-side-drawer').classList.contains('hidden'), true);

  // External image links still preview inline in the drawer
  const imgLink = doc.createElement('a');
  imgLink.setAttribute('data-external-url', 'https://example.com/chart.png');
  doc.body.appendChild(imgLink);
  doc.dispatchEvent({ type: 'click', target: imgLink });
  await flush();
  assert.equal(doc.getElementById('chrome-side-drawer').classList.contains('hidden'), false);
  assert.ok(doc.getElementById('chrome-side-content').innerHTML.includes('https://example.com/chart.png'));
});

test('D-6 JS: 20s background diffPollTimer passes summaryOnly: true when Diff drawer is closed', async () => {
  const { ctx, invokeCalls } = loadWorkspaceChrome(async (cmd) => {
    if (cmd === 'workbench_git_diff') return { isRepo: true, branch: 'main', files: [{ path: 'a.js', status: 'M' }], diff: '', stagedDiff: '' };
    return {};
  });
  const poll = ctx._intervals.find((x) => x.ms === 20_000);
  assert.ok(poll, 'expected 20s diffPollTimer');

  // Diff drawer is closed -> summaryOnly: true
  invokeCalls.length = 0;
  await poll.fn();
  await flush();
  const bgCall = invokeCalls.find((c) => c.cmd === 'workbench_git_diff');
  assert.ok(bgCall);
  assert.equal(bgCall.args.summaryOnly, true);

  // Open Diff drawer -> full diff without summaryOnly
  invokeCalls.length = 0;
  ctx.KhChrome.toggleTool('diff');
  await flush();
  const openCall = invokeCalls.find((c) => c.cmd === 'workbench_git_diff');
  assert.ok(openCall);
  assert.equal(openCall.args.summaryOnly, undefined);
});

test('D-10: Side Chat handles reconnected before threadId filter and patches .cd-side-live in place', async () => {
  let itemReads = 0;
  const { ctx, doc } = loadWorkspaceChrome(async (cmd, args) => {
    if (cmd === 'workbench_request' && args.route.includes('/items?')) {
      itemReads++;
      return { items: [{ id: 'm1', type: 'agentMessage', text: 'initial reply' }], stream: null };
    }
    return {};
  });
  ctx.KhChrome.toggleTool('sidechat');
  await flush();
  assert.equal(itemReads, 1);

  const selectBefore = doc.getElementById('cd-sidechat-select');
  assert.ok(selectBefore);

  // Streaming delta patches .cd-side-live in place without rebuilding <select>
  ctx._emitTauri('workbench-event', { type: 'item.delta', threadId: 't2', payload: { text: 'streaming chunk 1' } });
  await flush();
  assert.equal(doc.getElementById('cd-sidechat-select'), selectBefore, 'select element must not be destroyed on delta');
  const liveEl = doc.getElementById('cd-sidechat-stream').querySelector('.cd-side-live');
  assert.ok(liveEl);
  assert.match(liveEl.innerHTML, /streaming chunk 1/);

  ctx._emitTauri('workbench-event', { type: 'item.delta', threadId: 't2', payload: { text: 'streaming chunk 2' } });
  assert.equal(doc.getElementById('cd-sidechat-select'), selectBefore);
  assert.match(liveEl.innerHTML, /streaming chunk 2/);

  // Reconnected event has NO threadId — must clear sideStream and reload Side Chat
  ctx._emitTauri('workbench-event', { type: 'reconnected', seq: 42 });
  await flush();
  assert.equal(itemReads, 2, 'reconnected should reload Side Chat');
  assert.equal(doc.getElementById('cd-sidechat-stream').querySelector('.cd-side-live'), null);
});

test('D-11: HTML/media preview closes sessions on cancel, validation error, closeFilePreview, and scope eviction', async () => {
  const closedIds = [];
  let pendingHtmlOpen = null;
  let nextHtmlResponse = null;
  const { ctx, doc } = loadWorkspaceChrome(async (cmd, args) => {
    if (cmd === 'workbench_read_file') {
      return { path: args.relPath, fullPath: 'C:/proj/' + args.relPath, ext: 'html', size: 20, content: '<p>hi</p>', lineCount: 1 };
    }
    if (cmd === 'html_preview_open') {
      if (pendingHtmlOpen) return pendingHtmlOpen.promise;
      return nextHtmlResponse;
    }
    if (cmd === 'html_preview_close') {
      closedIds.push(args.id);
      return {};
    }
    return {};
  });

  // 1) Invalid URL returned by html_preview_open must still close the server-side session
  nextHtmlResponse = { id: 'a'.repeat(32), url: 'http://evil.example/' + 'a'.repeat(32) + '/view' };
  await ctx.KhChrome.openFile('bad.html');
  await flush();
  doc.getElementById('chrome-side-drawer').querySelector('[data-cd="html-preview"]').click();
  await flush();
  assert.ok(closedIds.includes('a'.repeat(32)), 'invalid session should be closed immediately');

  // 2) Switching back to source while html_preview_open is in flight closes session when resolved
  closedIds.length = 0;
  pendingHtmlOpen = deferred();
  await ctx.KhChrome.openFile('page.html');
  await flush();
  doc.getElementById('chrome-side-drawer').querySelector('[data-cd="html-preview"]').click();
  await tick();
  doc.getElementById('chrome-side-drawer').querySelector('[data-cd="html-source"]').click();
  pendingHtmlOpen.resolve({ id: 'b'.repeat(32), url: 'http://127.0.0.1:9999/' + 'b'.repeat(32) + '/view' });
  await flush();
  assert.ok(closedIds.includes('b'.repeat(32)), 'cancelled in-flight html preview must close session');

  // 3) Scope eviction closes open sessions AND empties snap.openTabs so in-flight opens close on arrival
  closedIds.length = 0;
  pendingHtmlOpen = deferred();
  doc.getElementById('chrome-side-drawer').querySelector('[data-cd="html-preview"]').click();
  await tick();
  // Switch across 10 other scopes to evict the initial scope (MAX_SCOPES = 8)
  for (let i = 1; i <= 10; i++) {
    ctx.dispatchEvent(new ctx.CustomEvent('kh-workbench-context', {
      detail: { selectedKind: 'thread', selectedId: `other-${i}`, cwd: 'C:/proj', threads: [], backends: [] },
    }));
  }
  pendingHtmlOpen.resolve({ id: 'c'.repeat(32), url: 'http://127.0.0.1:9999/' + 'c'.repeat(32) + '/view' });
  await flush();
  assert.ok(closedIds.includes('c'.repeat(32)), 'in-flight preview on evicted scope must close immediately');
});

test('D-14: bindResizers captures pointer and cleans up drag on pointercancel, lostpointercapture, and blur', () => {
  const { ctx, doc } = loadWorkspaceChrome(async () => ({}));
  const handle = doc.getElementById('chrome-side-resizer');
  const drawer = doc.getElementById('chrome-side-drawer');

  // pointercancel cleanup
  handle.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 7, clientX: 500 });
  assert.equal(handle.lastCaptured, 7);
  assert.equal(handle.classList.contains('is-dragging'), true);
  ctx.dispatchEvent({ type: 'pointercancel' });
  assert.equal(handle.classList.contains('is-dragging'), false);
  assert.equal(handle.lastReleased, 7);

  // window blur cleanup
  handle.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 8, clientX: 500 });
  assert.equal(handle.classList.contains('is-dragging'), true);
  ctx.dispatchEvent({ type: 'blur' });
  assert.equal(handle.classList.contains('is-dragging'), false);
  assert.equal(handle.lastReleased, 8);
  const wBefore = drawer.style.width;
  ctx.dispatchEvent({ type: 'pointermove', clientX: 200 });
  assert.equal(drawer.style.width, wBefore, 'pointermove after blur must not resize drawer');

  // lostpointercapture cleanup
  handle.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 9, clientX: 500 });
  assert.equal(handle.classList.contains('is-dragging'), true);
  handle.dispatchEvent({ type: 'lostpointercapture' });
  assert.equal(handle.classList.contains('is-dragging'), false);
});

test('D-15: highlightCodeLine does not corrupt &#39; HTML entity with tok-num span', async () => {
  const { ctx, doc } = loadWorkspaceChrome(async (cmd) => {
    if (cmd === 'workbench_read_file') {
      return {
        path: 'lib.rs',
        fullPath: 'C:/proj/lib.rs',
        ext: 'rs',
        size: 64,
        content: "fn foo<'a>() -> i32 { 39 }",
        lineCount: 1,
      };
    }
    return {};
  });
  await ctx.KhChrome.openFile('lib.rs');
  await flush();
  const html = doc.getElementById('chrome-side-content').innerHTML;
  assert.ok(!html.includes('&#<span class="tok-num">39</span>;'), `corrupted entity in: ${html}`);
  assert.ok(html.includes('&#39;a'), `expected intact lifetime quote in: ${html}`);
  assert.ok(html.includes('<span class="tok-num">39</span>'), `expected standalone 39 highlighted in: ${html}`);
  assert.ok(html.includes('<span class="tok-kw">fn</span>'));
});

// ---- D-13: workbench-terminal.js ----
test('D-13: workbench-terminal prunes deleted conversations and LRU-evicts idle parked terminals', async () => {
  const { doc } = createMiniDom();
  doc.body.innerHTML = `
    <button class="tb-tool-btn" data-tool="terminal"></button>
    <div id="chrome-term-drawer" class="hidden">
      <div id="chrome-term-resizer"></div>
      <span id="terminal-path"></span>
      <button data-terminal="quote"></button>
      <button data-terminal="columns"></button>
      <button data-terminal="rows"></button>
      <button data-terminal="close"></button>
      <div id="terminal-sessions"></div>
      <div id="terminal-panes"></div>
    </div>
  `;
  const closed = [];
  const opened = [];
  let activeCtx = { selectedKind: 'thread', selectedId: 't0', cwd: 'C:/p0', threads: [], groups: [], loaded: true };
  for (let i = 0; i < 12; i++) activeCtx.threads.push({ id: `t${i}`, cwd: `C:/p${i}` });

  const ctx = createWindowEnv(doc, {
    confirm: () => true,
    toast: () => {},
    KhWorkbench: { getContext: () => activeCtx },
    Terminal: class {
      constructor() { this.cols = 80; this.rows = 24; }
      onSelectionChange() {}
      loadAddon() {}
      open() {}
      attachCustomKeyEventHandler() {}
      onData(fn) { this._onData = fn; }
      hasSelection() { return false; }
      focus() {}
      dispose() { this.disposed = true; }
      write() {}
    },
    FitAddon: { FitAddon: class { fit() {} } },
    __TAURI__: {
      core: {
        Channel: class {},
        invoke: async (cmd, args) => {
          if (cmd === 'terminal_open') opened.push(args.id);
          if (cmd === 'terminal_close') closed.push(args.id);
          return {};
        },
      },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(SRC, 'workbench-terminal.js'), 'utf8'), ctx, { filename: 'workbench-terminal.js' });

  // Open terminal drawer on t0..t10 (11 conversations -> exceeds MAX_PARKED_WORKSPACES=8)
  ctx.KhTerminal.toggle();
  await flush();
  assert.equal(opened.length, 1);

  for (let i = 1; i <= 10; i++) {
    activeCtx = { ...activeCtx, selectedId: `t${i}`, cwd: `C:/p${i}` };
    ctx.dispatchEvent(new ctx.CustomEvent('kh-workbench-context', { detail: activeCtx }));
    await flush();
    // Create a terminal in this conversation
    doc.getElementById('chrome-term-drawer').querySelector('[data-terminal="new"]').click();
    await flush();
  }
  assert.ok(closed.length >= 2, `expected LRU eviction of oldest idle parked terminals, closed=${closed.length}`);

  // Delete t9 from threads list and notify context change -> t9's idle terminal is pruned
  const closedBeforeDelete = closed.length;
  activeCtx = { ...activeCtx, threads: activeCtx.threads.filter((t) => t.id !== 't9') };
  ctx.dispatchEvent(new ctx.CustomEvent('kh-workbench-context', { detail: activeCtx }));
  await flush();
  assert.ok(closed.length > closedBeforeDelete, 'deleted conversation terminal should be closed');
});

// ---- D-16 (JS): token-dashboard.js ----
test('D-16 JS: refreshMini only polls token_dashboard when #remote-view is visible', async () => {
  const { doc } = createMiniDom();
  doc.body.innerHTML = `
    <section id="remote-view" class="hidden">
      <div id="td-mini-total"></div>
      <div id="td-mini-speed"></div>
      <svg><polyline id="td-mini-spark"></polyline></svg>
    </section>
  `;
  let calls = 0;
  const ctx = createWindowEnv(doc, {
    __TAURI__: {
      core: {
        invoke: async (cmd) => {
          if (cmd === 'token_dashboard') {
            calls++;
            return { totals: { today: { total: 1234 } }, live: { perMinute: 50, spark: [1, 2] } };
          }
          return {};
        },
      },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(SRC, 'token-dashboard.js'), 'utf8'), ctx, { filename: 'token-dashboard.js' });
  doc.dispatchEvent({ type: 'DOMContentLoaded' });
  await flush();
  assert.equal(calls, 0, 'must not poll when #remote-view is hidden');

  await ctx.khTokenDashboard.refreshMini();
  assert.equal(calls, 0, 'explicit refreshMini still skips while #remote-view is hidden');

  doc.getElementById('remote-view').classList.remove('hidden');
  await ctx.khTokenDashboard.refreshMini();
  assert.equal(calls, 1, 'polls once #remote-view is visible');
});

// ---- D-17: collab-manager.js ----
test('D-17: collab-manager handles [data-copy-code] and [data-open-path] clicks', async () => {
  const { doc } = createMiniDom();
  const openedFiles = [];
  const copiedTexts = [];
  const ctx = createWindowEnv(doc, {
    KhWorkbenchMd: require(path.join(SRC, 'workbench-md.js')),
    KhChrome: { openFile: (p, opts) => openedFiles.push({ p, opts }) },
    KhWorkbench: {
      getContext: () => ({ cwd: 'C:/repo' }),
      copyToClipboard: async (txt) => { copiedTexts.push(txt); },
      api: async (method, route) => {
        if (route.includes('/overview')) {
          return { directoryAvailable: true, documents: [{ name: 'PLAN.md', path: 'PLAN.md' }], communication: [], teamwork: [] };
        }
        return {
          name: 'PLAN.md',
          content: 'Check `src/app.js:12-20`\n\n```js\nconst ok = 1;\n```',
        };
      },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(SRC, 'collab-manager.js'), 'utf8'), ctx, { filename: 'collab-manager.js' });
  ctx.KhCollabManager.open({ id: 'grp-1', name: 'G1', cwd: 'C:/repo', members: [] });
  await flush();

  const dialog = doc.querySelector('dialog.collab-manager');
  dialog.querySelector('[data-cm="open"]').click();
  await flush();

  const copyBtn = dialog.querySelector('[data-copy-code]');
  assert.ok(copyBtn, 'expected code copy button in rendered markdown');
  copyBtn.click();
  await flush();
  assert.deepEqual(copiedTexts, ['const ok = 1;']);
  assert.equal(copyBtn.textContent, '已复制');

  const pathBtn = dialog.querySelector('[data-open-path]');
  assert.ok(pathBtn, 'expected file path pill in rendered markdown');
  pathBtn.click();
  await flush();
  assert.equal(dialog.open, false, 'dialog should close when handing off to KhChrome.openFile');
  assert.deepEqual(JSON.parse(JSON.stringify(openedFiles)), [{ p: 'src/app.js', opts: { lineStart: 12, lineEnd: 20, cwd: 'C:/repo' } }]);
});

// ---- D-19: main.js Escape stopImmediatePropagation ----
test('D-19: main.js Escape handler calls stopImmediatePropagation when closing top-level overlay', async () => {
  const { doc } = createMiniDom();
  const html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
  for (const m of html.matchAll(/id="([^"]+)"/g)) {
    if (!doc.getElementById(m[1])) {
      const el = doc.createElement('div');
      el.id = m[1];
      if (['login-view', 'pairing-dialog', 'direct-dialog', 'phone-shell-sheet', 'diagnostics-dialog', 'account-sheet', 'chrome-help-dialog'].includes(m[1])) {
        el.classList.add('hidden');
      }
      doc.body.appendChild(el);
    }
  }
  const ctx = createWindowEnv(doc, {
    KhConnection: require(path.join(SRC, 'connection.js')),
    __TAURI__: {
      app: { getVersion: async () => '0.4.10' },
      core: { invoke: async () => ({}) },
      event: { listen: async () => () => {} },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(SRC, 'main.js'), 'utf8'), ctx, { filename: 'main.js' });
  doc.dispatchEvent({ type: 'DOMContentLoaded' });

  let downstreamFired = 0;
  doc.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') downstreamFired++;
  });

  // Open diagnostics-dialog and press Escape
  doc.getElementById('diagnostics-dialog').classList.remove('hidden');
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: false });
  assert.equal(doc.getElementById('diagnostics-dialog').classList.contains('hidden'), true);
  assert.equal(downstreamFired, 0, 'downstream Escape listener must not run when overlay consumed Escape');

  // When no overlay is open, downstream Escape listener runs normally
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: false });
  assert.equal(downstreamFired, 1);
});

// ---- D-0, D-2, D-4, D-8 (JS), D-9, D-18: workbench.js ----
function loadWorkbench(apiHandler) {
  const { doc } = createMiniDom();
  doc.body.innerHTML = `
    <div id="wb-sidebar-rail"></div>
    <section id="workbench-view"></section>
  `;
  const toasts = [];
  const apiCalls = [];
  let ownerValue = 'owner-A';
  const ctx = createWindowEnv(doc, {
    KhWorkbenchMd: require(path.join(SRC, 'workbench-md.js')),
    khWorkbenchOwner: () => ownerValue,
    setOwner: (v) => { ownerValue = v; },
    confirm: () => true,
    toast: (m) => toasts.push(String(m)),
    __TAURI__: {
      core: {
        invoke: async (cmd, args) => {
          if (cmd === 'workbench_request') {
            apiCalls.push(args);
            return apiHandler(args.method, args.route, args.body);
          }
          return {};
        },
      },
      event: {
        listen: async (name, cb) => {
          if (!ctx._eventListeners.has(name)) ctx._eventListeners.set(name, []);
          ctx._eventListeners.get(name).push(cb);
          return () => {};
        },
      },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(SRC, 'workbench.js'), 'utf8'), ctx, { filename: 'workbench.js' });
  return { ctx, doc, toasts, apiCalls };
}

test('D-0, D-4, D-8 JS, D-18: workbench group dissolve, lone surrogates, engine-ready single-thread refresh, and error/in-flight guards', async () => {
  const loneSurrogate = 'hello \uD800 middle \uDC00 end';
  let failPatch = false;
  let holdPatch = null;
  const groupObj = {
    id: 'g1',
    name: 'Test Group',
    kind: 'compare',
    goal: 'G',
    brief: 'B',
    decisions: ['D1'],
    relays: [{ id: 'r1', fromThreadId: 't1', toThreadId: 't2', promptTemplate: 'go', enabled: true }],
    members: [
      { threadId: 't1', backend: 'codex', role: 'Dev', name: 'Dev', cwd: 'C:/p', status: 'idle' },
      { threadId: 't2', backend: 'claude', role: 'Rev', name: 'Rev', cwd: 'C:/p', status: 'idle' },
    ],
  };
  const threads = [
    { id: 't1', title: 'Thread 1', backend: 'codex', cwd: 'C:/p', status: 'idle', updatedAt: 10 },
    { id: 't2', title: 'Thread 2', backend: 'claude', cwd: 'C:/p', status: 'idle', updatedAt: 9 },
  ];

  const { ctx, doc, toasts, apiCalls } = loadWorkbench(async (method, route, body) => {
    if (route === '/workbench/bootstrap') return { threads, groups: [groupObj], workspace: 'C:/p', backends: [] };
    if (route === '/workbench/threads') return { threads };
    if (route.includes('/items?')) {
      return {
        items: [{ id: 'i1', order: 1, type: 'agentMessage', text: loneSurrogate, createdAt: 10 }],
        hasMore: false,
      };
    }
    if (route.includes('/timeline?')) {
      return {
        group: groupObj,
        members: groupObj.members.map((m) => ({ ...m, oldestOrder: 1, latestOrder: 2, hasMore: false })),
        entries: [{ id: 'e1', kind: 'agent', threadId: 't1', backend: 'codex', role: 'Dev', text: loneSurrogate, at: 10, order: 1 }],
      };
    }
    if (route.includes('/settings')) return { supported: true, current: { model: 'gpt-5', effort: 'high' }, models: [], permissionModes: [] };
    if (method === 'PATCH' && route === '/workbench/groups/g1') {
      if (holdPatch) await holdPatch.promise;
      if (failPatch) throw new Error('模拟网络错误');
      return { ...groupObj, ...body };
    }
    if (method === 'DELETE' && route === '/workbench/groups/g1') return { ok: true };
    return {};
  });

  ctx.KhWorkbench.setActive(true);
  await flush(8);

  // D-4: single-thread stage rendered lone surrogate without throwing URIError
  assert.ok(doc.getElementById('wb-stage').innerHTML.includes('data-text='), 'single thread rendered with safeUri');

  // D-8 JS: engine-ready refreshes active single thread AND rail
  apiCalls.length = 0;
  ctx._emitTauri('engine-ready', { running: true });
  for (const t of [...ctx._timeouts]) t.fn();
  await flush(6);
  assert.ok(apiCalls.some((c) => c.route.includes('/workbench/threads/t1/items') && c.route.includes('sync=1')), 'engine-ready must refresh active single thread');
  assert.ok(apiCalls.some((c) => c.route === '/workbench/threads'), 'engine-ready must refresh rail');

  // Select group g1 -> populates state.groupHistory as plain object + renders lone surrogate across all 3 group layouts
  doc.querySelector('[data-action="select-group"][data-id="g1"]').click();
  await flush(8);
  assert.equal(ctx.KhWorkbench.getContext().selectedKind, 'group');
  assert.ok(Array.isArray(ctx.KhWorkbench.getContext().groups), 'D-13: getContext exposes groups');
  for (const mode of ['timeline', 'tabs', 'split']) {
    ctx.KhWorkbench.setGroupLayout(mode);
    await flush(4);
    assert.ok(doc.getElementById('wb-stage').innerHTML.includes('data-text='), `lone surrogate rendered cleanly in ${mode} layout`);
  }
  ctx.KhWorkbench.setGroupLayout('timeline');
  await flush(4);

  // D-18: promote-group with in-flight guard & error toast
  failPatch = true;
  holdPatch = deferred();
  const promoteBtn = doc.createElement('button');
  promoteBtn.setAttribute('data-action', 'promote-group');
  doc.getElementById('workbench-view').appendChild(promoteBtn);
  apiCalls.length = 0;
  promoteBtn.click();
  await tick();
  assert.equal(promoteBtn.disabled, true, 'promote-group button disabled while in flight');
  promoteBtn.click(); // duplicate click ignored
  assert.equal(apiCalls.filter((c) => c.method === 'PATCH').length, 1);
  holdPatch.resolve();
  await flush(6);
  assert.equal(promoteBtn.disabled, false, 'button re-enabled after error');
  assert.ok(toasts.some((m) => m.includes('模拟网络错误')), 'error surfaced via toast');
  holdPatch = null;

  // D-18: save-brief, add-decision, del-decision, add-relay-rule, toggle-relay-rule, delete-relay-rule all catch errors cleanly
  const briefGoal = doc.createElement('input'); briefGoal.id = 'wb-brief-goal'; briefGoal.value = 'New Goal';
  const briefText = doc.createElement('textarea'); briefText.id = 'wb-brief-text'; briefText.value = 'New Brief';
  const decInput = doc.createElement('input'); decInput.id = 'wb-decision-input'; decInput.value = 'D2';
  const rlyFrom = doc.createElement('select'); rlyFrom.id = 'wb-rly-from'; rlyFrom.value = 't1';
  const rlyTo = doc.createElement('select'); rlyTo.id = 'wb-rly-to'; rlyTo.value = 't2';
  const rlyTpl = doc.createElement('input'); rlyTpl.id = 'wb-rly-tpl'; rlyTpl.value = 'next';
  doc.getElementById('workbench-view').append(briefGoal, briefText, decInput, rlyFrom, rlyTo, rlyTpl);

  for (const [act, attrs] of [
    ['save-brief', {}],
    ['add-decision', {}],
    ['del-decision', { 'data-idx': '0' }],
    ['add-relay-rule', {}],
    ['toggle-relay-rule', { 'data-rid': 'r1' }],
    ['delete-relay-rule', { 'data-rid': 'r1' }],
  ]) {
    const b = doc.createElement('button');
    b.setAttribute('data-action', act);
    for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
    doc.getElementById('workbench-view').appendChild(b);
    toasts.length = 0;
    b.click();
    await flush(4);
    assert.equal(b.disabled, false, `${act} button re-enabled after failure`);
    assert.ok(toasts.some((m) => m.includes('模拟网络错误')), `${act} surfaced error toast`);
  }

  // D-0: dissolving active group must NOT throw TypeError on state.groupHistory
  toasts.length = 0;
  const delBtn = doc.createElement('button');
  delBtn.setAttribute('data-action', 'delete-group');
  delBtn.setAttribute('data-id', 'g1');
  doc.getElementById('workbench-view').appendChild(delBtn);
  delBtn.click();
  await flush(4);
  const confirmDlg = doc.querySelector('dialog.wb-confirm-dialog');
  assert.ok(confirmDlg, 'expected confirm dialog for dissolve');
  confirmDlg.close('0');
  await flush(10);
  assert.ok(toasts.includes('群组已解散'), `expected dissolve toast, got ${JSON.stringify(toasts)}`);
  assert.ok(!toasts.some((m) => /TypeError|delete is not a function/i.test(m)), `unexpected error toast: ${JSON.stringify(toasts)}`);
});

test('D-2: imageCache validates res.dataUrl, escapes slot src, enforces 64-entry / 64MB LRU, and clears on ownerChanged', async () => {
  const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
  const { ctx, doc } = loadWorkbench(async (method, route) => {
    if (route === '/workbench/bootstrap') return { threads: [{ id: 't1', title: 'T1', backend: 'codex', cwd: 'C:/p', status: 'idle' }], groups: [], workspace: 'C:/p', backends: [] };
    if (route.includes('/items?')) return { items: [], hasMore: false };
    if (route.includes('/workbench/image?')) {
      const ref = new URL('http://x' + route).searchParams.get('ref');
      if (ref === 'xss') return { dataUrl: 'javascript:alert(1)', mimeType: 'image/png', bytes: 100 };
      if (ref === 'inject') return { dataUrl: 'data:image/png;base64,AAAA" onerror="alert(1)', mimeType: 'image/png', bytes: 100 };
      if (ref === 'https') return { dataUrl: 'https://cdn.example.com/a.png?a=1&b=2', mimeType: 'image/png', bytes: 100 };
      if (ref.startsWith('big-')) return { dataUrl: validPng, mimeType: 'image/png', bytes: 25 * 1024 * 1024 };
      return { dataUrl: validPng, mimeType: 'image/png', bytes: 1024 };
    }
    return {};
  });

  ctx.KhWorkbench.setActive(true);
  await flush(6);

  // Invalid URLs become error slots; valid https URL is escaped (&amp;)
  const stage = doc.getElementById('workbench-view');
  stage.innerHTML = ctx.KhWorkbench.renderImageGallery({ imageRefs: ['xss', 'inject', 'https'] }, 't1');
  ctx.KhWorkbench.hydrateVisibleImages(stage);
  await flush(8);

  const xssSlot = stage.querySelector('[data-img-key="t1|xss"]');
  assert.ok(xssSlot.classList.contains('is-error'), 'javascript: dataUrl must be rejected');
  const injSlot = stage.querySelector('[data-img-key="t1|inject"]');
  assert.ok(injSlot.classList.contains('is-error'), 'malformed base64 with quote must be rejected');
  const httpsSlot = stage.querySelector('[data-img-key="t1|https"]');
  assert.ok(httpsSlot.classList.contains('is-ready'));
  assert.ok(httpsSlot.innerHTML.includes('src="https://cdn.example.com/a.png?a=1&amp;b=2"'), 'src attribute must be HTML-escaped');

  // 64-entry LRU cap
  const refs = Array.from({ length: 70 }, (_, i) => `img-${i}`);
  stage.innerHTML = ctx.KhWorkbench.renderImageGallery({ imageRefs: refs }, 't1');
  ctx.KhWorkbench.hydrateVisibleImages(stage);
  await flush(20);
  // Check cache size via renderImageGallery: oldest img-0 was evicted so it renders as is-loading again
  const probeOld = ctx.KhWorkbench.renderImageGallery({ imageRefs: ['img-0'] }, 't1');
  const probeNew = ctx.KhWorkbench.renderImageGallery({ imageRefs: ['img-69'] }, 't1');
  assert.ok(probeOld.includes('is-loading'), 'oldest image img-0 should have been evicted beyond 64 entries');
  assert.ok(probeNew.includes('is-ready'), 'newest image img-69 should remain cached');

  // 64 MB byte cap: 3 x 25MB = 75MB -> evicts big-1 so total <= 64MB
  stage.innerHTML = ctx.KhWorkbench.renderImageGallery({ imageRefs: ['big-1', 'big-2', 'big-3'] }, 't1');
  ctx.KhWorkbench.hydrateVisibleImages(stage);
  await flush(10);
  assert.ok(ctx.KhWorkbench.renderImageGallery({ imageRefs: ['big-1'] }, 't1').includes('is-loading'), 'big-1 should be evicted by 64MB cap');
  assert.ok(ctx.KhWorkbench.renderImageGallery({ imageRefs: ['big-3'] }, 't1').includes('is-ready'), 'big-3 should stay cached');

  // ownerChanged clears imageCache
  ctx.setOwner('owner-B');
  await ctx.KhWorkbench.reload();
  await flush(6);
  assert.ok(ctx.KhWorkbench.renderImageGallery({ imageRefs: ['big-3'] }, 't1').includes('is-loading'), 'ownerChanged must clear imageCache');
});

test('D-9: wb-form-member-settings reloads thread settings, updates state.groupData.members, and re-renders rail', async () => {
  let settingsGets = 0;
  let currentModel = 'gpt-4';
  const group = {
    id: 'g1',
    name: 'Group One',
    kind: 'group',
    members: [
      { threadId: 't1', backend: 'codex', role: 'Dev', name: 'OldName', cwd: 'C:/p', status: 'idle', driverMode: 'auto' },
    ],
  };
  const { ctx, doc, apiCalls } = loadWorkbench(async (method, route, body) => {
    if (route === '/workbench/bootstrap') return { threads: [{ id: 't1', title: 'T1', backend: 'codex', cwd: 'C:/p', status: 'idle' }], groups: [group], workspace: 'C:/p', backends: [] };
    if (route.includes('/timeline?')) return { group, members: [{ ...group.members[0], oldestOrder: 1, latestOrder: 1, hasMore: false }], entries: [] };
    if (method === 'GET' && route.includes('/settings')) {
      settingsGets++;
      return { supported: true, current: { model: currentModel, effort: 'medium', permissionMode: '' }, models: [{ id: 'gpt-4', label: 'GPT-4' }, { id: 'gpt-5', label: 'GPT-5' }], permissionModes: [] };
    }
    if (method === 'POST' && route.includes('/settings')) {
      currentModel = body.model || currentModel;
      return { ok: true, reason: '已切换模型' };
    }
    if (method === 'PATCH' && route === '/workbench/groups/g1/members/t1') {
      group.members[0] = { ...group.members[0], ...body };
      return { ...group, members: [...group.members] };
    }
    return {};
  });

  ctx.KhWorkbench.setActive(true);
  await flush(8);
  doc.querySelector('[data-action="select-group"][data-id="g1"]').click();
  await flush(8);

  // Open member settings modal via [data-action="open-member-settings"]
  const msBtn = doc.createElement('button');
  msBtn.setAttribute('data-action', 'open-member-settings');
  msBtn.setAttribute('data-group-id', 'g1');
  msBtn.setAttribute('data-thread-id', 't1');
  doc.getElementById('workbench-view').appendChild(msBtn);
  msBtn.click();
  await flush(8);
  const getsBeforeSubmit = settingsGets;
  const form = doc.getElementById('wb-form-member-settings');
  assert.ok(form, 'member settings form should be rendered');
  doc.getElementById('wb-ms-model').value = 'gpt-5';
  doc.getElementById('wb-ms-name').value = 'NewName';
  doc.getElementById('wb-ms-role').value = 'Architect';

  form.dispatchEvent({ type: 'submit', bubbles: true });
  await flush(10);

  assert.ok(apiCalls.some((c) => c.method === 'POST' && c.route.includes('/workbench/threads/t1/settings')));
  assert.ok(settingsGets > getsBeforeSubmit, 'must call loadThreadSettings(..., { force: true }) after saving');
  assert.ok(apiCalls.some((c) => c.method === 'PATCH' && c.route === '/workbench/groups/g1/members/t1'));
  assert.ok(doc.getElementById('wb-sidebar-rail').innerHTML.includes('NewName'), 'rail must reflect renamed member');
});
