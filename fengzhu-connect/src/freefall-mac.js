'use strict';

// Freefall 0.3.1 dispatches MCP to an existing app on this private Unix
// socket. Do not run the CLI fallback: it can start a new screen capture.
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { lstatSync } = require('node:fs');
const { createConnection } = require('node:net');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { LocalDictation } = require('./freefall-voice');
const { macHelperBin } = require('./mac-helper-path');

const offline = '请在 Mac 上打开 Freefall，连接本机服务并选择演练或后台模式';
const changed = 'Freefall 连接或共享范围已变化，请在 Mac 上核对后重新连接';
function failure(publicReason) { return Object.assign(new Error(publicReason), { publicReason }); }

function endpoint(file) {
  const dir = lstatSync(join(file, '..'));
  const socket = lstatSync(file);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077) ||
      !socket.isSocket() || socket.uid !== dir.uid) throw failure(offline);
  return [dir.dev, dir.ino, socket.dev, socket.ino, socket.birthtimeMs].join(':');
}

function request(file, identity, op, fields = {}, valid = () => true) {
  // Only these operations are implemented here. In particular 'stop' is
  // session-wide and can stop a different user's job between two calls.
  if (!['tasks', 'observe', 'run_task'].includes(op) || endpoint(file) !== identity) throw failure(changed);
  return new Promise((resolve, reject) => {
    const connection = createConnection({ path: file });
    const pieces = [];
    let length = 0;
    const timer = setTimeout(() => finish(failure(offline)), 4000);
    let done = false;
    function finish(error, value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      connection.destroy();
      if (error) reject(error);
      else resolve(value);
    }
    connection.once('connect', () => {
      try {
        if (!valid() || endpoint(file) !== identity) return finish(failure(changed));
        connection.write(JSON.stringify({ op, ...fields }) + '\n');
      } catch { finish(failure(changed)); }
    });
    connection.on('error', err => finish(err));
    connection.on('close', () => finish(failure(offline)));
    connection.on('data', chunk => {
      length += chunk.length;
      if (length > 5_000_000) return finish(failure(offline));
      pieces.push(chunk);
      const end = chunk.indexOf(10);
      if (end < 0) return;
      try {
        const body = JSON.parse(Buffer.concat(pieces).toString('utf8'));
        if (body.offline) return finish(failure(offline));
        if (end + 1 !== chunk.length || body.error || !body.value)
          return finish(failure('请在 Mac 上核对 Freefall，只保留一个已连接的应用，并检查模型和共享状态'));
        if (!valid() || endpoint(file) !== identity) return finish(failure(changed));
        finish(null, body.value);
      } catch { finish(failure(changed)); }
    });
  });
}

async function discover(home, valid) {
  // The app may move up to ten ports when another service occupies 8765.
  // Never pick the first of several connected brains. Ignore dead sockets
  // from a prior shutdown, but fail closed on unsafe or ambiguous endpoints.
  const live = [];
  for (let port = 8765; port <= 8775; port++) {
    const file = join(home, '.freefall', 'control-' + port + '.sock');
    try {
      const id = endpoint(file);
      live.push((op, fields, guard) => request(file, id, op, fields, guard));
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ECONNREFUSED') throw e;
    }
  }
  if (!live.length) throw failure(offline);
  let call;
  for (const probe of live) {
    try { await probe('tasks', {}, valid); }
    catch (e) {
      if (e.code === 'ECONNREFUSED' || e.code === 'ENOENT') continue;
      throw e;
    }
    if (call) throw failure('检测到多个 Freefall 服务，请只保留一个后重新连接');
    call = probe;
  }
  if (!call) throw failure(offline);
  return { call, value: await call('observe', {}, valid) };
}

class MacConsent {
  constructor(code) {
    const child = this.child = spawn(macHelperBin(), ['--freefall-share', code], {
      stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, KHLINK_FREEFALL_QUESTIONS: '1' },
    });
    child.on('error', () => this.close());
    child.on('exit', () => this.close());
    child.stdin.on('error', () => this.close());
    this.ready = new Promise(resolve => { this.started = resolve; });
    const lines = createInterface({ input: child.stdout });
    lines.on('close', () => this.close());
    lines.on('line', line => {
      if (line === 'pending' && !this.mode) this.started(true);
      else if (/^(dry-run|background)([+]dictation)?([+]questions)?$/.test(line) && !this.mode) {
        this.mode = line.split('+')[0];
        this.whisper = line.includes('+dictation');
        this.questions = line.endsWith('+questions');
      }
      else if (line === 'unavailable' || line === 'closed' || !this.receive) this.close();
      else this.receive(line);
    });
  }

  async open() {
    const timer = setTimeout(() => this.close(), 3500);
    const started = await this.ready;
    clearTimeout(timer);
    if (!started) throw failure(offline);
  }

  async exchange(input) {
    if (this.closed || !this.mode || this.receive) throw failure(changed);
    const value = await new Promise(resolve => {
      const timer = setTimeout(() => this.close(), 2500);
      this.receive = line => {
        this.receive = null;
        clearTimeout(timer);
        resolve(line);
      };
      this.child.stdin.write(input + '\n');
    });
    if (!value || this.closed) throw failure(changed);
    return value;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.onClose?.();
    this.started(false);
    this.receive?.(null);
    this.child.kill();
  }
}

function stateOf(tasks, id) {
  if (!Array.isArray(tasks) || tasks.some(t => !Number.isSafeInteger(t?.task_id) ||
      !['active', 'queued', 'done', 'stopped'].includes(t.state)))
    throw failure(changed);
  if (new Set(tasks.map(t => t.task_id)).size !== tasks.length) throw failure(changed);
  if (tasks.some(t => ['active', 'queued'].includes(t.state) && t.task_id !== id)) return 'busy';
  if (id == null) return 'ready';
  const mine = tasks.find(t => t.task_id === id);
  if (!mine || mine.origin !== 'model') throw failure(changed);
  if (['active', 'queued'].includes(mine.state)) return 'running';
  if (mine.state === 'stopped' || mine.outcome === 'stopped') return 'stopped';
  if (mine.outcome === 'needs_input') return 'needsInput';
  return mine.outcome === 'completed' ? 'finished' : 'failed';
}

// In 0.3.1, "asked" stores the spoken question as the last note of
// that specific task. Never send the notes array, other tasks or a title.
function questionOf(task) {
  const line = Array.isArray(task?.notes) ? task.notes.at(-1) : null;
  if (typeof line !== 'string' || line.length > 1200 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(line)) return;
  return line.trim() || undefined;
}

class MacFreefallPanel {
  constructor({ home = homedir(), consent = code => new MacConsent(code), find = discover, transcribe } = {}) {
    this.home = home;
    this.consent = consent;
    this.find = find;
    this.freefallSession = this;
    this.speech = new LocalDictation(transcribe);
    this.token = randomUUID();
  }

  close() {
    this.closed = true;
    this.pieces = [];
    this.question = undefined;
    this.speech.abort();
    this.gate?.close();
  }

  async read({ op, code, delta, piece, maxEdge = 1280 }) {
    if (op === 'begin') {
      this.gate = this.consent(code);
      this.gate.onClose = () => this.speech.abort();
      await this.gate.open();
    }
    const valid = () => !this.closed && !this.gate.closed;
    if (!valid()) throw failure('Mac 已拒绝或停止共享');
    if (!this.gate.mode) return { state: 'pending' };
    if (await this.gate.exchange('check') !== 'ok') throw failure(changed);
    if (op === 'piece') {
      // SkydiveShare validates frame, sequence and index. Only release
      // bytes already encoded for that frame, never repeat the control.
      const jpeg = this.pieces?.[piece];
      if (!jpeg || !valid()) throw failure(changed);
      this.pieces[piece] = null;
      return { state: 'sharing', piece, jpeg };
    }
    this.pieces = [];
    let observed;
    if (!this.call) {
      const found = await this.find(this.home, valid);
      this.call = found.call;
      this.mode = this.gate.mode;
      observed = found.value;
    } else observed = await this.call('observe', {}, valid);
    const { mode, seq, jpeg, tasks } = observed;
    if (!valid() || mode !== this.mode || !['dry-run', 'background'].includes(mode) ||
        !Number.isSafeInteger(seq) || seq < 0 || seq < this.seq || typeof jpeg !== 'string' ||
        !jpeg.startsWith('/9j/') || jpeg.length > 4_000_000) throw failure(changed);
    const state = stateOf(tasks, this.task);
    this.ids = new Set(tasks.map(t => t.task_id));
    const question = state === 'needsInput' && this.gate.questions === true
      ? questionOf(tasks.find(t => t.task_id === this.task)) : undefined;
    const hash = createHash('sha256').update(jpeg).digest('hex');
    const result = { state: 'sharing', allowed: [], freefallOnly: true };
    // A changed picture invalidates an open confirmation, even when a
    // subsequent frame is static again. Keep dictation independent of motion.
    const targetChanged = state !== this.state || question !== this.question;
    if (targetChanged) {
      this.speech.abort();
      this.speechToken = randomUUID();
    }
    if (targetChanged || hash !== this.hash) this.token = randomUUID();
    this.question = question;
    this.state = state;
    this.seq = seq;
    if (delta && hash === this.hash) {
      if (await this.gate.exchange('check') !== 'ok') throw failure(changed);
      return { ...result, unchanged: true };
    }
    const frame = await this.gate.exchange(maxEdge + ' ' + jpeg);
    const limit = [2560, 3840].includes(maxEdge) ? 6 : 1;
    if (!valid() || !frame.startsWith('/9j/') || frame.length > limit * 360000) throw failure(changed);
    this.hash = hash;
    const parts = Math.ceil(frame.length / 360000);
    for (let part = 1; part < parts; part++) {
      this.pieces[part] = frame.slice(part * 360000, (part + 1) * 360000);
    }
    return { ...result, parts, jpeg: frame.slice(0, 360000) };
  }

  canDictate() {
    return !this.closed && !this.gate?.closed && this.gate?.whisper === true &&
      this.mode === this.gate.mode && !!this.speechToken && !['busy', 'running'].includes(this.state);
  }

  cancelDictation(token, n) {
    if (token === this.speechToken) this.speech.cancel(n);
  }

  async dictate(token, n, clips, current, recovery, cancelThrough) {
    const allowed = () => this.canDictate() && token === this.speechToken && current();
    if (!allowed()) throw Error('invalid dictation');
    return this.speech.recognize(n, clips, allowed, recovery, cancelThrough);
  }

  describe() {
    return { app: 'Freefall', mac: true, token: this.token, mode: this.mode,
      ...(this.question && !this.closed && !this.gate.closed && this.gate.questions === true
        ? { question: this.question } : {}),
      ...(this.canDictate() ? { whisper: true, speechToken: this.speechToken } : {}),
      state: this.state === 'finished' && this.mode === 'dry-run' ? 'planned' : this.state };
  }

  async update(op, token, text, current, { cancelThrough, cancelFrom } = {}) {
    if (op !== 'freefall') return;
    const valid = () => !this.closed && !this.gate.closed && this.mode === this.gate.mode && current();
    // The app does not supply a stable target window ID. A newly observed
    // picture is not the one on which the phone confirmed the action.
    if (token !== this.token || ['busy', 'running'].includes(this.state) || !valid() ||
        !this.speech.retireForCommand(cancelThrough, cancelFrom)) return 'changed';
    this.token = randomUUID();
    if (await this.gate.exchange('check') !== 'ok' || !valid() || this.speech.active) return 'changed';
    this.speech.clearReceipt();
    this.speechToken = null;
    try {
      // No automatic retry. A broken reply does not prove non-delivery.
      const task = await this.call('run_task', { mode: this.mode, text }, valid);
      if (!Number.isSafeInteger(task.task_id) || task.task_id <= 0 || this.ids.has(task.task_id) ||
          task.origin !== 'model') throw failure(changed);
      this.task = task.task_id;
      this.question = undefined;
      this.state = 'running';
      return 'freefallStarted';
    } catch {
      throw failure('未能确认 Freefall 是否接收指令，请先核对 Mac 上的任务，避免重复发送');
    }
  }
}

module.exports = { MacFreefallPanel, discover };
