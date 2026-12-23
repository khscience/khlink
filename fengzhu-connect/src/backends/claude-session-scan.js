'use strict';

const { Worker, parentPort } = require('node:worker_threads');

if (parentPort && require.main === module) {
  const { ClaudeDesktopStore } = require('./claude-desktop');
  let store, identity;
  parentPort.on('message', ({ id, root, profileRegistryRoot, profile, generation, pins, force }) => {
    try {
      const key = JSON.stringify([root, profileRegistryRoot, profile, generation]);
      if (key !== identity) {
        store = new ClaudeDesktopStore({ root, profileRegistryRoot, logFiles: [] });
        identity = key;
      }
      const current = () => store.profileSignature() === profile && profile !== 'switching' && profile !== 'unavailable';
      if (!current()) { parentPort.postMessage({ id, value: null }); return; }
      if (force) store.metaCache.clear();
      const sessions = pins ? store.listSessions() : store.readSessions();
      const value = current() ? { sessions, source: store.sessionSource, complete: store.sessionScanComplete } : null;
      parentPort.postMessage({ id, value });
    } catch (error) { parentPort.postMessage({ id, error: String(error.message || error) }); }
  });
}

// Keep the existing per-file mtime cache in one worker. Concurrent identical
// requests share the same scan. A forced scan always queues behind a normal one.
function createSessionScanner() {
  let worker, seq = 0;
  const pending = new Map(), inFlight = new Map();
  function start() {
    const instance = new Worker(__filename);
    instance.on('message', ({ id, value, error }) => {
      const task = pending.get(id);
      if (!task) return;
      pending.delete(id);
      if (error) task.reject(new Error(error)); else task.resolve(value);
      if (!pending.size) instance.unref();
    });
    const failed = error => {
      if (worker !== instance) return;
      worker = null;
      for (const task of pending.values()) task.reject(error);
      pending.clear();
    };
    instance.on('error', failed);
    instance.on('exit', () => failed(new Error('Claude 会话读取进程已退出')));
    worker = instance;
  }
  return function scan(desktop, { pins = false, force = false } = {}) {
    const { root, profileRegistryRoot, sessionScanGeneration: generation } = desktop;
    const profile = desktop.profileSignature();
    const request = { root, profileRegistryRoot, profile, generation, pins, force };
    const key = JSON.stringify(request);
    if (inFlight.has(key)) return inFlight.get(key);
    if (!worker) start();
    const id = ++seq;
    const work = new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject }); worker.ref();
      worker.postMessage({ id, ...request });
    }).then(result => {
      if (!result || desktop.root !== root || desktop.sessionScanGeneration !== generation || desktop.profileSignature() !== profile) return null;
      return result;
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, work);
    return work;
  };
}

module.exports = { createSessionScanner };
