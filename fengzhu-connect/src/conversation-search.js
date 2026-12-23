'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker, workerData, parentPort } = require('node:worker_threads');
const { ready, encryptJson, decryptJson } = require('./crypto');
const { writeFileAtomic } = require('./atomic-file');
const { isInternalContextText } = require('./history');

const runners = new WeakMap();
async function searchConversations(connector, args, device) {
  const history = connector.directHistory, key = connector.config?.accountKey;
  const query = typeof args?.query === 'string' ? args.query.trim() : '';
  const ids = args?.ids;
  if (!history || !key) throw Error('电脑端历史暂不可用');
  if (!query || query.length > 128 || !Array.isArray(ids) || !ids.length || ids.length > 32 ||
      !ids.every(id => typeof id === 'string' && id && id.length <= 512) ||
      !['codex', 'claude', 'antigravity', 'pi', 'hermes', 'dsh'].includes(args.backend)) throw Error('无效的搜索条件');
  await history.ready;
  const files = [], missing = [];
  // Only the signed-in account's history index can supply filenames.
  for (const id of new Set(ids)) {
    const row = history.threads.get(id);
    if (!row) { missing.push(id); continue; }
    try {
      const thread = decryptJson(key, { ...row, kind: 'history.thread', threadId: id });
      if ((thread.backend || connector.threadBackendId?.(id) || 'codex') !== args.backend) continue;
      files.push({ id, file: history.itemFile(id) });
    } catch { missing.push(id); }
  }
  if (!files.length) return { hits: [], missing };
  let runner = runners.get(history);
  if (!runner) {
    runner = new SearchRunner(key, () => runners.delete(history));
    runners.set(history, runner);
  }
  const result = await runner.read(device, query, files);
  if (connector.directHistory !== history) throw Error('账号已切换');
  return { hits: result.hits, missing: missing.concat(result.missing) };
}

// Keep scans off the websocket / heartbeat loop. Shard by file so subsequent
// searches revisit the same worker even when the conversation order changes.
class SearchRunner {
  constructor(key, clear) {
    this.pending = new Map();
    this.sequence = 0;
    this.clear = clear;
    const count = Math.max(1, Math.min(3, Math.floor(os.availableParallelism() / 3), Math.floor(os.totalmem() / 2 ** 32)));
    this.workers = [];
    const receive = ({ seq, result }) => {
      const job = this.pending.get(seq);
      if (!job) return;
      job.hits.push(...result.hits);
      job.missing.push(...result.missing);
      if (--job.remaining) return;
      this.pending.delete(seq);
      job.resolve({ hits: job.hits, missing: job.missing });
      if (!this.pending.size) {
        for (const worker of this.workers) worker.unref();
        this.idle = setTimeout(() => this.stop(), 120_000);
        this.idle.unref();
      }
    };
    try {
      for (let i = 0; i < count; i++) {
        const worker = new Worker(__filename, { workerData: { search: true, key, count } });
        worker.on('message', receive);
        worker.on('error', () => this.stop());
        worker.on('exit', () => this.stop());
        this.workers.push(worker);
      }
    } catch (e) { this.stop(); throw e; }
  }
  stop() {
    if (!this.workers.length) return;
    clearTimeout(this.idle);
    this.clear();
    for (const worker of this.workers.splice(0)) worker.terminate();
    for (const job of this.pending.values()) job.reject(Error('搜索已结束'));
    this.pending.clear();
  }
  read(device, query, files) {
    clearTimeout(this.idle);
    for (const [seq, job] of this.pending) {
      if (job.device !== device) continue;
      Atomics.store(job.cancel, 0, 1);
      this.pending.delete(seq);
      job.reject(Error('搜索条件已变更'));
    }
    if (this.pending.size >= 8) throw Error('搜索繁忙');
    return new Promise((resolve, reject) => {
      const seq = ++this.sequence;
      const cancel = new Int32Array(new SharedArrayBuffer(4));
      const shards = this.workers.map(() => []);
      for (const row of files) {
        const hash = parseInt(path.basename(row.file).slice(0, 8), 16) || 0;
        shards[hash % shards.length].push(row);
      }
      const remaining = shards.filter(shard => shard.length).length;
      this.pending.set(seq, { device, resolve, reject, cancel, remaining, hits: [], missing: [] });
      shards.forEach((shard, i) => {
        if (!shard.length) return;
        this.workers[i].ref();
        this.workers[i].postMessage({ seq, files: shard, query, cancel });
      });
    });
  }
}

// DirectHistory writes an array of flat, sealed rows. Stream row boundaries
// (a quote inside a JSON string is escaped) even for 500 MB+ conversations.
async function readMessages(file, id, key, cancel) {
  const stream = fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 256 * 1024 });
  let tail = '', size = 256, partial = false, started = false;
  const messages = [];
  function take(record) {
    try {
      const row = JSON.parse(record);
      const item = decryptJson(key, { ...row, kind: 'history.item', threadId: id });
      if (!['agentMessage', 'userMessage'].includes(item.type) || typeof item.text !== 'string' ||
          !item.text.trim() || isInternalContextText(item.text)) return;
      messages.push({ text: item.text, user: item.type === 'userMessage', order: row.itemOrder ?? row.order });
      size += 128 + item.text.length * 2;
    } catch { partial = true; }
  }
  for await (const chunk of stream) {
    if (Atomics.load(cancel, 0)) return null;
    tail += chunk;
    if (!started) {
      if (!tail.trimStart().startsWith('[')) throw Error('invalid history');
      tail = tail.trimStart().slice(1);
      started = true;
    }
    const split = /}\s*,\s*(?=\{\s*")/g;
    let from = 0, boundary;
    while ((boundary = split.exec(tail))) {
      take(tail.slice(from, boundary.index + 1));
      from = split.lastIndex;
    }
    tail = tail.slice(from);
    if (tail.length > 24 * 1024 * 1024) throw Error('oversized history row');
  }
  if (!tail.trimEnd().endsWith(']')) throw Error('incomplete history');
  const last = tail.trimEnd().slice(0, -1);
  if (last.trim()) take(last);
  return { messages, size, partial };
}

function findText(messages, query) {
  const needle = new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'iu');
  let count = 0, best = null, index = 0;
  for (const message of messages) {
    const at = message.text.search(needle);
    if (at < 0) continue;
    count++;
    if (!best || message.order >= best.order) { best = message; index = at; }
  }
  if (!best) return null;
  const start = Math.max(0, index - 42), end = index + query.length + 74;
  const excerpt = best.text.slice(start, end).replace(/[\r\n\t]/g, ' ');
  return { count, user: best.user, snippet: (start ? '…' : '') + excerpt + (end < best.text.length ? '…' : '') };
}

if (workerData?.search && parentPort) {
  const cache = new Map();
  let bytes = 0;
  const budget = Math.floor(64 * 1024 * 1024 / workerData.count);
  const key = Buffer.from(workerData.key, 'base64');
  // Reopening search should not repeatedly decrypt GBs of tool output. Only
  // derive an index from a readable history, seal it with the same account
  // key, and authenticate its source file signature as associated data.
  async function indexed(file, id, stamp, cancel) {
    const dir = path.join(path.dirname(file), 'search-v1');
    const target = path.join(dir, path.basename(file));
    const identity = { kind: 'history.search', threadId: id, id: stamp };
    try {
      const { nonce, ciphertext } = JSON.parse(await fs.promises.readFile(target, 'utf8'));
      return decryptJson(key, { ...identity, nonce, ciphertext });
    } catch { /* absent, changed, or damaged: rebuild from the original */ }
    let entry;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        entry = await readMessages(file, id, key, cancel);
        if (!entry?.partial) break;
      } catch (error) {
        if (attempt || error.code === 'ENOENT') throw error;
      }
      if (Atomics.load(cancel, 0)) return null;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    if (entry && !entry.partial && entry.size <= 8 * 1024 * 1024 && !Atomics.load(cancel, 0)) {
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const sealed = encryptJson(key, identity.kind, id, stamp, entry);
        writeFileAtomic(target, JSON.stringify(sealed), { mode: 0o600 });
      } catch { /* read-only disk: the current result is still usable */ }
    }
    return entry;
  }
  async function scan({ seq, files, query, cancel }) {
    await ready();
    const hits = [], missing = [];
    for (const { file, id } of files) {
      if (Atomics.load(cancel, 0)) break;
      try {
        const s = await fs.promises.stat(file, { bigint: true });
        const stamp = s.ino + ':' + s.mtimeNs + ':' + s.size;
        let entry = cache.get(id);
        if (entry) { bytes -= entry.size; cache.delete(id); }
        if (entry?.stamp !== stamp) entry = await indexed(file, id, stamp, cancel);
        if (!entry) break;
        if (entry.partial) missing.push(id);
        else if (entry.size <= budget) {
          entry.stamp = stamp;
          cache.set(id, entry);
          bytes += entry.size;
          while (bytes > budget) {
            const oldest = cache.keys().next().value;
            bytes -= cache.get(oldest).size;
            cache.delete(oldest);
          }
        }
        const hit = findText(entry.messages, query);
        if (hit) hits.push({ id, ...hit });
      } catch { missing.push(id); }
    }
    parentPort.postMessage({ seq, result: { hits, missing } });
  }
  let queue = Promise.resolve();
  parentPort.on('message', task => { queue = queue.then(() => scan(task)); });
}

module.exports = { searchConversations, findText, stopSearch: history => runners.get(history)?.stop() };
