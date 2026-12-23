'use strict';

const { gzipSync } = require('node:zlib');
const { randomUUID } = require('node:crypto');

const CHUNK = 96 * 1024;
const MAX_BYTES = 32 * 1024 * 1024;
const GZIP_FROM = 2 * 1024;
const ROUTES = {
  GET: /^\/workbench\/(?:driver-settings|bootstrap|threads|groups|group-plans\/[\w-]+|events|image|file|threads\/[^/]+\/(?:items|settings)|backends\/[^/]+\/options|groups\/[^/]+\/(?:timeline|collab(?:\/(?:overview|document))?))$/,
  POST: /^\/workbench\/(?:driver-settings|command|groups|group-plans(?:\/[\w-]+\/create)?|attachments|broadcast-compare|fork-context|threads\/[^/]+\/settings|groups\/import(?:\/preview)?|groups\/[^/]+\/(?:send|members(?:\/new)?|summary-handoff|export|relays\/[^/]+))$/,
  PATCH: /^\/workbench\/groups\/[^/]+(?:\/members\/[^/]+)?$/,
  DELETE: /^\/workbench\/groups\/[^/]+$/,
};
const COMMANDS = new Set(['turn.start','turn.stop','turn.steer','thread.newWithTurn','thread.pin','thread.rename','thread.archive','followup.enqueue','followup.cancel','followup.steer','approval.resolve','claude.desktop.answer','codex.question.skip','workbench.question.dismiss','workbench.claude.nextStep']);
const COMMAND_KEYS = new Set(['backend','threadId','title','text','requestId','id','itemId','actionIndex','queueId','driverMode','cwd','model','effort','permissionMode','mode','attachments','archived','pinned','rpcId','decision','answers','rows','choice','feedback','settings']);
class MobileWorkbench {
  constructor(api, options = {}) {
    this.api = api;
    this.transfers = new Map();
    this.now = options.now || Date.now;
    this.log = options.log || ((line) => console.log(line));
    this.statsIntervalMs = options.statsIntervalMs ?? 3_600_000;
  }

  transfer(owner, record) {
    if (this.transfers.size >= 16 || [...this.transfers.values()].filter(t => t.owner === owner).length >= 8) throw new Error('文件传输繁忙，请稍后重试');
    const id = randomUUID();
    this.transfers.set(id, { ...record, owner });
    setTimeout(() => this.transfers.delete(id), 120000).unref();
    return id;
  }

  async handle(owner, request) {
    let { method, route, body = {} } = request;
    if (request.part === 'upload') {
      const size = Number(request.size);
      if (!Number.isSafeInteger(size) || size < 1 || size > MAX_BYTES) throw new Error('附件太大');
      return { id: this.transfer(owner, { size, parts: [], length: 0 }) };
    }
    if (request.id) {
      const item = this.transfers.get(request.id);
      if (!item || item.owner !== owner) throw new Error('临时传输已过期');
      const offset = request.offset;
      if (request.part === 'read' && item.data && Number.isSafeInteger(offset) && offset >= 0 && offset < item.data.length) {
        const chunk = item.data.subarray(offset, offset + CHUNK);
        if (offset + chunk.length === item.data.length) this.transfers.delete(request.id);
        this.note(owner, 'more pieces', chunk.length);
        return { chunk: chunk.toString('base64') };
      }
      if (!item.parts) throw new Error('传输类型不符');
      if (request.part === 'append' && offset === item.length && typeof request.chunk === 'string' && request.chunk.length <= CHUNK * 2) {
        const bytes = Buffer.from(request.chunk, 'base64');
        if (!bytes.length || bytes.length > CHUNK || bytes.length + offset > item.size) throw new Error('附件分片无效');
        item.parts.push(bytes);
        item.length += bytes.length;
        return { offset: item.length };
      }
      if (request.part !== 'finish' || item.length !== item.size) throw new Error('附件传输不完整');
      this.transfers.delete(request.id);
      method = 'POST';
      route = '/workbench/attachments';
      body = JSON.parse(Buffer.concat(item.parts).toString('utf8'));
    }
    if (typeof route !== 'string' || !route.startsWith('/workbench/') || route.length > 4096) throw new Error('无效的工作台请求');
    const url = new URL(route, 'http://localhost');
    const path = url.pathname;
    if (!ROUTES[method]?.test(path)) throw new Error('此操作仅支持在桌面端完成');
    if (path === '/workbench/command') {
      if (!COMMANDS.has(body.action) || Object.keys(body.args || {}).some(k => !COMMAND_KEYS.has(k) && !(body.action === 'thread.rename' && k === 'name') && !(body.action === 'followup.steer' && k === 'sendViaWindowOnce' && body.args[k] === true))) throw new Error('手机工作台不支持这项指令');
      if (body.threadId && body.args?.threadId && body.threadId !== body.args.threadId) throw new Error('会话编号不一致');
    }
    const claude = request.claudeEnabled === true;
    const isClaude = id => id && this.api.connector?.threadBackendId?.(id) === 'claude';
    const containsClaude = members => members?.some(m => m.backend === 'claude' || isClaude(m.threadId));
    if (!claude) {
      const [, , section, rawId] = path.split('/');
      const id = rawId && decodeURIComponent(rawId);
      const group = section === 'groups' && id && this.api.groups.find(g => g.id === id);
      // A group definition file may bring Claude in too.
      let specMembers = null;
      if (path === '/workbench/groups/import' || path === '/workbench/groups/import/preview') {
        try { specMembers = (JSON.parse(String(body.text || '')).members || []).map(m => ({ backend: m?.agent || m?.backend, threadId: m?.threadId })); } catch { specMembers = null; }
      }
      if (containsClaude(group?.members) || containsClaude(body.members) || containsClaude(body.targets) || containsClaude(specMembers) ||
          [body.backend,body.targetBackend,body.args?.backend].includes('claude') || section === 'backends' && id === 'claude' ||
          [section === 'threads' && id,url.searchParams.get('threadId'),body.threadId,body.args?.threadId,body.sourceThreadId,body.handoffFrom?.threadId].some(isClaude)) throw new Error('请先在手机端开启 Claude 远程控制');
    }
    let value = await this.api.routeRequest(method, url, async () => body, { claudeEnabled: claude });
    if (!claude && value) {
      if (path === '/workbench/bootstrap' || path === '/workbench/groups' || path === '/workbench/threads') {
        value = { ...value };
        if (value.threads) {
          value.threads = value.threads.filter(t => t.backend !== 'claude');
          if (value.recentWorkdirs) value.recentWorkdirs = [...new Set(value.threads.map(t => t.cwd).filter(Boolean))].slice(0, 12);
        }
        if (value.groups) value.groups = value.groups.filter(g => !containsClaude(g.members));
        if (value.backends) value.backends = value.backends.filter(b => b.id !== 'claude');
        for (const key of ['questions','approvals']) if (value[key]) value[key] = value[key].filter(q => !isClaude(q.threadId));
      }
      if (path === '/workbench/events') {
        const hiddenGroups = new Set(this.api.groups.filter(g => containsClaude(g.members)).map(g => g.id));
        value = { ...value, events: value.events.filter(({ threadId, payload }) =>
          !isClaude(threadId) && !isClaude(payload?.fromThreadId) && !isClaude(payload?.toThreadId) &&
          !hiddenGroups.has(payload?.groupId) && !containsClaude(payload?.group?.members)) };
      }
    }
    const json = JSON.stringify(value ?? {});
    const raw = Buffer.byteLength(json);
    // 2026-12-02 traffic: a ~820-row thread index (~65 KB) went out as plain
    // JSON on every history event, ~1 GB a day. Every phone that has the
    // workbench already inflates a single-piece {gzip,size} reply, so anything
    // past a small reply is compressed (small ones are not worth the base64).
    if (raw <= GZIP_FROM) { this.note(owner, path, raw); return { value: JSON.parse(json) }; }
    const data = gzipSync(json, { level: 1 });
    if (data.length > MAX_BYTES || raw > 64 * 1024 * 1024) throw new Error('内容过大，请缩小查询范围');
    this.note(owner, path, Math.min(data.length, CHUNK), raw);
    if (data.length <= CHUNK) return { gzip: data.toString('base64'), size: data.length };
    return { id: this.transfer(owner, { data }), gzip: data.subarray(0, CHUNK).toString('base64'), size: data.length };
  }

  // Hourly "phone workbench" line in the connector log: what each route sent
  // over the relay (counted there as ws.file.result), so the next traffic
  // jump names its route instead of hiding behind file reads.
  note(owner, path, bytes, raw = bytes) {
    try {
      const now = this.now();
      this.stats ||= { since: now, routes: new Map(), bytes: 0, requests: 0 };
      const key = `${String(path).replace(/^\/workbench\//, '').replace(/\/(threads|groups|group-plans|backends|relays|members)\/[^/]+/g, '/$1/:id').replace(/^(threads|groups|group-plans|backends)\/[^/]+/, '$1/:id')} ${String(owner || '-').slice(0, 8)}`;
      const entry = this.stats.routes.get(key) || { bytes: 0, raw: 0, requests: 0 };
      entry.bytes += bytes; entry.raw += raw; entry.requests += 1;
      this.stats.routes.set(key, entry);
      this.stats.bytes += bytes; this.stats.requests += 1;
      if (now - this.stats.since >= this.statsIntervalMs) this.reportStats();
    } catch { /* traffic log only */ }
  }

  reportStats() {
    const stats = this.stats;
    this.stats = null;
    if (!stats?.requests) return;
    const mb = (n) => `${(n / 1048576).toFixed(2)} MB`;
    const top = [...stats.routes].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 6)
      .map(([key, e]) => `${key} ${mb(e.bytes)}${e.raw > e.bytes ? ` (raw ${mb(e.raw)})` : ''} x${e.requests}`).join(', ');
    this.log(`[fengzhu-connect] phone workbench since ${new Date(stats.since).toISOString()}: sent ${mb(stats.bytes)} in ${stats.requests} requests; top ${top}`);
  }
}
module.exports = { MobileWorkbench, GZIP_FROM };

