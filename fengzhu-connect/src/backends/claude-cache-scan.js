'use strict';

const { Worker, parentPort } = require('node:worker_threads');
const { readUsage } = require('./claude-usage-cache');

if (parentPort && require.main === module) {
  parentPort.on('message', ({ dir, org, hint, now, cursor }) => {
    const value = readUsage(dir, org, hint, now, cursor);
    parentPort.postMessage({ value, cursor });
  });
}

// A Chromium blockfile walk can take seconds on a busy disk. The connector
// must keep serving control requests and turn events while that scan runs.
function backgroundUsageReader(onReady) {
  let worker = null;
  let active = null;
  let latest = null;
  function failed(instance) {
    if (worker !== instance) return;
    worker = null;
    if (latest === active) latest.readAt = Date.now();
    active = null;
  }
  return function read(dir, org, hint, now, cursor) {
    const key = JSON.stringify([dir, org, hint]);
    if (latest?.key !== key) latest = { key, value: null, cursor: cursor ? {} : null, readAt: 0 };
    if (!active && (now < latest.readAt || now - latest.readAt >= 350)) {
      if (!worker) {
        const instance = new Worker(__filename);
        worker = instance;
        instance.on('message', ({ value, cursor: nextCursor }) => {
          if (worker !== instance) return;
          const finished = active;
          active = null;
          if (finished !== latest) return;
          const changed = JSON.stringify(finished.value) !== JSON.stringify(value);
          finished.value = value;
          finished.cursor = nextCursor;
          finished.readAt = Date.now();
          if (changed) onReady();
        });
        instance.on('error', () => failed(instance));
        instance.on('exit', () => failed(instance));
        instance.unref();
      }
      active = latest;
      worker.postMessage({ dir, org, hint, now, cursor: active.cursor });
    }
    return latest.value;
  };
}

module.exports = { backgroundUsageReader };
