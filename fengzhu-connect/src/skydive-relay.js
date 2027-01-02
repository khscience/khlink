'use strict';

// One authenticated connection. Its event loop, not another login, keeps the
// live desktop responsive while a backend runs a synchronous native probe.
const { EventEmitter } = require('node:events');
const { Worker, parentPort, workerData } = require('node:worker_threads');
const { randomUUID } = require('node:crypto');
const WebSocket = require('ws');

class RelaySocket extends EventEmitter {
  constructor(url, options, config) {
    super();
    this.readyState = WebSocket.CONNECTING;
    const { accountId, deviceId, serverUrl, accountKey } = config;
    const worker = this.worker = new Worker(__filename, {
      workerData: { mode: 'relay', url, options, accountId, deviceId, serverUrl, accountKey },
    });
    const closed = (code, reason) => {
      if (this.readyState === WebSocket.CLOSED) return;
      this.readyState = WebSocket.CLOSED;
      this.desktopSharing = false;
      this.emit('close', code, reason);
    };
    worker.on('message', ({ event, data, code }) => {
      // The connector's file logger is installed on the main thread only.
      if (event === 'skyVoice') return console.log('[fengzhu-connect] skydive voice ' + JSON.stringify(data));
      if (event === 'close') return closed(code, data);
      if (this.readyState >= WebSocket.CLOSING) return;
      if (event === 'open') this.readyState = WebSocket.OPEN;
      if (event === 'skyActivity') this.desktopSharing = data === true;
      this.emit(event, event === 'error' ? new Error(data) : data);
    });
    worker.on('error', error => this.emit('error', error));
    worker.on('exit', () => closed(1006, 'relay worker exited'));
  }
  send(data) {
    if (this.readyState !== WebSocket.OPEN) throw new Error('relay closed');
    this.worker.postMessage({ op: 'send', data });
  }
  ping() { this.worker.postMessage({ op: 'ping' }); }
  disableSkydive() { this.worker.postMessage({ op: 'disable' }); }
  close(code, reason) {
    if (this.readyState >= WebSocket.CLOSING) return;
    this.readyState = WebSocket.CLOSING;
    this.worker.postMessage({ op: 'close', code, reason });
  }
  terminate() {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSING;
    this.worker.postMessage({ op: 'terminate' });
  }
}

async function run({ url, options, deviceId: pc, accountId, serverUrl, accountKey }) {
  const { ready, decryptJson, encryptJson, blobFields } = require('./crypto');
  const { AccountSkydive } = require('./skydive-account');
  await ready();
  const post = (event, data, code) => parentPort.postMessage({ event, data, code });
  const sky = new AccountSkydive({
    voiceReport: stats => post('skyVoice', stats),
    onActivity: active => post('skyActivity', active),
  });
  const socket = new WebSocket(url, options);
  let enabled = true;
  let usageAfter = 0;
  const disable = () => { enabled = false; sky.close(); };
  socket.on('open', () => post('open'));
  socket.on('pong', () => post('pong'));
  socket.on('error', e => post('error', e.message));
  socket.on('close', (code, reason) => {
    disable();
    post('close', reason.toString(), code);
    parentPort.close();
  });
  socket.on('message', raw => {
    const text = raw.toString();
    let frame, payload;
    try {
      frame = JSON.parse(text);
      if (frame?.kind === 'file.command' && frame.targetDeviceId === pc && !frame.threadId && frame.sequence === 0)
        payload = decryptJson(accountKey, frame);
    } catch { /* leave error handling for ordinary traffic to the connector */ }
    if (payload?.action !== 'skydive.preview') return post('message', text);
    if (!enabled || socket.readyState !== WebSocket.OPEN) return;
    sky.receive({ socket, pc, frame, payload, accountId, serverUrl, reply: value => {
      if (!enabled || socket.readyState !== WebSocket.OPEN) return;
      const id = randomUUID(), kind = 'file.result';
      socket.send(JSON.stringify({ id, kind, threadId: null, targetDeviceId: frame.sourceDeviceId,
        createdAt: Date.now(), ...encryptJson(accountKey, kind, null, id, value), ...blobFields(accountKey, id, value) }));
      // Never block a frame or microphone packet on a quota lookup. The
      // existing account stream otherwise suppresses unchanged values for 15m.
      if (value.ok && value.result?.state === 'sharing' && Date.now() >= usageAfter) {
        usageAfter = Date.now() + 60000;
        post('skyUsage');
      }
    } }).catch(() => sky.close());
  });
  parentPort.on('message', ({ op, data, code, reason }) => {
    if (op === 'disable') return disable();
    if (op === 'close' || op === 'terminate') {
      disable();
      return op === 'close' ? socket.close(code, reason) : socket.terminate();
    }
    if (socket.readyState !== WebSocket.OPEN) return;
    if (op === 'send') socket.send(data);
    if (op === 'ping') socket.ping();
  });
}

if (parentPort && workerData?.mode === 'relay') run(workerData).catch(() => {
  parentPort.postMessage({ event: 'error', data: 'could not start relay worker' });
  parentPort.close();
});
module.exports = { RelaySocket };
