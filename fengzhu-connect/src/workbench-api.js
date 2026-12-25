'use strict';
// Local-only Desktop Workbench API mounted on DirectHub's 127.0.0.1 DPAPI-
// authenticated HTTP server. Reuses the running Connector's 6 backends,
// DirectHistory local store, live statuses, approvals, questions, and queues
// with zero public relay traffic. Also owns Desktop Workbench preferences
// (per-agent foreground/background driver mode + auto-minimize), local-only
// streaming text deltas, Cross-Agent Task Groups (roles, shared brief,
// unified timeline, @mention/broadcast, controllable auto-relay), Broadcast
// Compare, and Cross-Agent Context Fork.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { detectImageMime, isImageAttachment } = require('./attachment-store');
const { encryptJson, decryptJson } = require('./crypto');
const { requestMarkerId, stripRequestMarker } = require('./request-marker');
const { parseAsyncAnswers } = require('./codex-desktop-async-answer');
const { normalizeDesktopQuestionReply } = require('./codex-questions');
const { writeFileAtomic } = require('./atomic-file');
const { GroupPlans } = require('./workbench-group-plans');
const { AntigravitySignIn } = require('./backends/antigravity-sign-in');

const MAX_BODY_BYTES = 12 * 1024 * 1024;
function groupMessageHash(text) {
  return crypto.createHash('sha256').update(text.trim()).digest('hex');
}

function groupAssignment(threadId, text) {
  return { threadId, text, requestId: crypto.randomUUID(), textHash: groupMessageHash(text), createdAt: Date.now() };
}

function assignedReply(items, assignment) {
  const start = items.findLastIndex(item => {
    if (item.type !== 'userMessage') return false;
    const requestId = item.raw?.requestId || item.requestId;
    if (requestId) return requestId === assignment.requestId;
    // Some original desktop windows do not preserve a client request ID.
    return item.createdAt >= Math.floor(assignment.createdAt / 1000) * 1000 &&
      groupMessageHash(item.text || '') === assignment.textHash;
  });
  if (start === -1) return '';
  const end = items.findIndex((item, index) => index > start && item.type === 'userMessage');
  return latestReply(items.slice(start + 1, end === -1 ? items.length : end));
}

function latestReply(items) {
  return items.findLast(item => item.type === 'agentMessage' && item.text?.trim())?.text || '';
}

const EVENT_BUFFER_LIMIT = 400;
const DELTA_THROTTLE_MS = 120;
const DEFAULT_PREFS = Object.freeze({
  codexMode: 'background',          // 'background' (app-server) | 'foreground' (Codex Desktop)
  claudeMode: 'foreground',         // 'foreground' (Claude Desktop) | 'background' (Claude CLI)
  antigravityMode: 'background',    // 'background' (official `agy acp`) | 'foreground' (Antigravity Desktop)
  autoMinimizeForeground: true,     // minimize external desktop window right after foreground action
  streamReveal: true,               // smooth progressive reveal on non-streaming block arrivals
});
const ROLE_PRESETS = Object.freeze([
  { id: 'architect', label: '架构师', color: '#2a78d6' },
  { id: 'implementer', label: '实现工程师', color: '#d9773a' },
  { id: 'reviewer', label: '审稿人', color: '#1baf7a' },
  { id: 'tester', label: '测试员', color: '#6250d6' },
  { id: 'researcher', label: '调研员', color: '#0e9aa7' },
  { id: 'coordinator', label: '协调员', color: '#b862c7' },
]);

const AGENT_NAMES = Object.freeze({ codex: 'Codex', claude: 'Claude Code', antigravity: '反重力', pi: 'Pi', hermes: 'Hermes', dsh: 'DeepSeek' });
const EFFORT_LABELS = Object.freeze({ none: '关闭', off: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高', ultra: '极致' });
const CLAUDE_EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
// Permission modes as the connector's settings.set takes them for each agent
// (T3 Code keeps the same idea: one mode per thread, applied from the next turn).
const CODEX_PERMISSION_MODES = Object.freeze([
  { id: 'manual', label: '请求批准', description: '每次操作前都先问你' },
  { id: 'auto', label: '按需批准', description: '只有越出工作区等敏感操作才问你' },
  { id: 'yolo', label: '完全访问', description: '不再询问，可读写整台电脑' },
]);
const CLAUDE_PERMISSION_MODES = Object.freeze([
  { id: 'default', label: 'Manual', description: '每次改文件、跑命令前都先问你' },
  { id: 'acceptEdits', label: '自动改文件', description: '改文件不问，跑命令前问你' },
  { id: 'plan', label: '只做计划', description: '先出方案，不动文件' },
  { id: 'auto', label: 'Auto', description: '由 Claude 判断哪些操作需要问你' },
  { id: 'bypassPermissions', label: '完全放开', description: '所有操作都不再询问' },
]);
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const COMPARE_MAX_TARGETS = 4;

function effortOptions(list) {
  return (Array.isArray(list) ? list : []).map((e) => {
    const id = typeof e === 'string' ? e : String(e?.id ?? e?.value ?? e?.reasoningEffort ?? e?.effort ?? '');
    const label = typeof e === 'string' ? '' : String(e?.name || e?.label || '');
    return id ? { id, label: label || EFFORT_LABELS[id] || id } : null;
  }).filter(Boolean);
}

/** Models out of the `{ groups: [{ id, name, models: [{ id, name, reasoning }] }] }` catalogs DSH and 反重力 report. */
function catalogModels(catalog) {
  const out = [];
  for (const group of catalog?.groups || []) {
    for (const model of group?.models || []) {
      if (!model?.id) continue;
      out.push({
        id: `${group.id}/${model.id}`,
        label: (catalog.groups.length > 1 ? `${group.name || group.id} · ` : '') + (model.name || model.id),
        efforts: effortOptions(model.reasoning?.efforts),
        defaultEffort: String(model.reasoning?.defaultEffort || ''),
      });
    }
  }
  return out;
}

/** Older builds stored message bodies in the group log in plain text; keep only who sent to whom. */
function stripLogBody(entry) {
  if (!entry || !['broadcast', 'mention', 'handoff'].includes(entry.kind)) return entry;
  const text = String(entry.text || '');
  const cut = text.indexOf('：');
  return cut > 0 ? { ...entry, text: text.slice(0, cut) } : entry;
}

const GROUP_MODES = Object.freeze(['free', 'supervisor', 'pipeline', 'parallel', 'teamwork']);
const MODE_NAMES = Object.freeze({ free: '自由协作', supervisor: '主管模式', pipeline: '接力流水线', parallel: '并行对比', teamwork: '并行协作' });

// A group definition (group.json): only configuration, never messages or
// run state. Export writes it; import (after the user confirms a preview)
// builds the group from it. Members name an existing conversation by
// threadId, or describe a new one by agent/model/effort/cwd.
const GROUP_SPEC_VERSION = 1;
const PERMISSIONS_BY_AGENT = Object.freeze({
  codex: CODEX_PERMISSION_MODES.map((m) => m.id),
  claude: CLAUDE_PERMISSION_MODES.map((m) => m.id),
});
const RISKY_PERMISSIONS = new Set(['yolo', 'bypassPermissions']);
const MAX_SPEC_MEMBERS = 8;
const nameKey = value => String(value || '').normalize('NFKC').trim().toLowerCase();
const memberLabel = m => m?.name || m?.role || '成员';

function uniqueMemberName(base, used) {
  const stem = String(base || '成员').trim().slice(0, 24) || '成员';
  let name = stem;
  for (let i = 2; used.has(nameKey(name)); i++) {
    const suffix = ' ' + i;
    name = stem.slice(0, 24 - suffix.length) + suffix;
  }
  return name;
}

// Old plans address a member by role. Only an unambiguous role is a safe fallback.
function resolveMember(members, value) {
  const key = nameKey(value);
  if (!key) return null;
  const named = members.find(m => m.name && nameKey(m.name) === key);
  if (named) return named;
  const matches = members.filter(m => nameKey(m.role) === key);
  return matches.length === 1 ? matches[0] : null;
}

function noteFileFor(name, identity) {
  const suffix = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 16);
  return `${slugName(name)}-${suffix}.md`;
}

function safeLegacyNote(role) {
  const slug = slugName(role);
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(slug) ? '' : slug + '.md';
}

/**
 * Check a group definition and say what importing it would do.
 * `threads` are the computer's conversations (to resolve threadId).
 * Returns { spec, errors, warnings, plan } with one plan row per member.
 */
function validateGroupSpec(raw, threads = []) {
  const errors = [];
  const warnings = [];
  let spec = raw;
  if (typeof raw === 'string') {
    // Pasted text may carry words around the JSON, or a ```json block (as an AI writes it).
    const text = raw.replace(/^\uFEFF/, '').trim();
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1];
    const braces = text.indexOf('{') >= 0 ? text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1) : '';
    let lastError = null;
    spec = null;
    for (const candidate of [text, fenced, braces].filter(Boolean)) {
      try { spec = JSON.parse(candidate); break; } catch (err) { lastError = err; }
    }
    if (spec === null) return { spec: null, errors: [`不是有效的 JSON：${lastError?.message || '找不到 { … }'}`], warnings, plan: [] };
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return { spec: null, errors: ['群配置应该是一个 JSON 对象'], warnings, plan: [] };
  const str = (v, max) => String(v ?? '').trim().slice(0, max);
  if (spec.version !== undefined && Number(spec.version) > GROUP_SPEC_VERSION) warnings.push(`这份配置是更新的版本（${spec.version}），部分字段可能会被忽略`);
  const name = str(spec.name, 60);
  if (!name) errors.push('缺少群名 name');
  const mode = spec.mode === undefined || spec.mode === '' ? 'free' : String(spec.mode);
  if (!GROUP_MODES.includes(mode)) errors.push(`不认识的协作方式 mode：${mode}（可用 ${GROUP_MODES.join('、')}）`);
  const members = Array.isArray(spec.members) ? spec.members : [];
  if (!members.length) errors.push('members 里至少要有一位成员');
  if (members.length > MAX_SPEC_MEMBERS) errors.push(`成员最多 ${MAX_SPEC_MEMBERS} 位，这份有 ${members.length} 位`);
  const byId = new Map(threads.map((t) => [t.id, t]));
  const names = new Set();
  const plan = members.slice(0, MAX_SPEC_MEMBERS).map((m, i) => {
    const at = `第 ${i + 1} 位成员`;
    if (!m || typeof m !== 'object') { errors.push(`${at}格式不对`); return null; }
    const role = str(m.role, 24);
    if (!role) errors.push(`${at}缺少角色 role`);
    const name = m.name === undefined ? role : String(m.name ?? '').trim();
    if (name.length > 24) errors.push(`${at}的名称最多 24 个字`);
    if (!name) errors.push(`${at}缺少成员名称 name`);
    if (names.has(nameKey(name))) errors.push(m.name === undefined
      ? `角色「${role}」重复了，请给成员分别填写唯一名称 name` : `成员名称「${name}」已被使用`);
    names.add(nameKey(name));
    const threadId = str(m.threadId, 120);
    const existing = threadId ? byId.get(threadId) : null;
    if (threadId && !existing) errors.push(`${role || at}：找不到会话 ${threadId}`);
    const agent = existing?.backend || str(m.agent || m.backend, 20) || 'codex';
    if (!AGENT_NAMES[agent]) errors.push(`${role || at}：不认识的智能体 ${agent}`);
    const permission = str(m.permission || m.permissionMode, 40);
    if (permission && PERMISSIONS_BY_AGENT[agent] && !PERMISSIONS_BY_AGENT[agent].includes(permission)) {
      errors.push(`${role || at}：${AGENT_NAMES[agent]} 没有权限模式 ${permission}（可用 ${PERMISSIONS_BY_AGENT[agent].join('、')}）`);
    }
    if (RISKY_PERMISSIONS.has(permission)) warnings.push(`${role}：权限是「${permission}」，不再询问就能读写整台电脑`);
    const cwd = existing?.cwd || str(m.cwd || spec.cwd, 400);
    if (!existing && !cwd) errors.push(`${role || at}：新建会话需要项目目录 cwd`);
    else if (!existing && !fs.existsSync(cwd)) errors.push(`${role || at}：项目目录不存在 ${cwd}`);
    const driver = ['foreground', 'background'].includes(m.driver || m.driverMode) ? (m.driver || m.driverMode) : 'auto';
    return {
      name, role, agent, threadId: existing ? threadId : '', title: existing?.title || '',
      action: existing ? 'use' : 'new',
      model: str(m.model, 80), effort: str(m.effort, 20), permission, cwd, driver,
      permissionLabel: [...CODEX_PERMISSION_MODES, ...CLAUDE_PERMISSION_MODES].find((x) => x.id === permission && PERMISSIONS_BY_AGENT[agent]?.includes(x.id))?.label || permission,
      scope: str(m.scope, 300), note: str(m.note || m.roleNote, 160), task: str(m.task, 6000),
    };
  }).filter(Boolean);
  const supervisor = str(spec.supervisor, 24);
  const leader = resolveMember(plan, supervisor);
  if (mode === 'supervisor' && supervisor && !leader) errors.push(`主管「${supervisor}」无法唯一确定，请填写成员名称`);
  const pipeline = [];
  for (const value of Array.isArray(spec.pipeline) ? spec.pipeline : []) {
    const member = resolveMember(plan, value);
    if (member && !pipeline.includes(member.name)) pipeline.push(member.name);
    else if (mode === 'pipeline') errors.push(`接力成员「${value}」无法唯一确定或重复，请填写成员名称`);
  }
  const clean = {
    version: GROUP_SPEC_VERSION, name, mode,
    goal: str(spec.goal, 300), brief: str(spec.brief, 4000),
    decisions: Array.isArray(spec.decisions) ? spec.decisions.map((d) => str(d, 300)).filter(Boolean).slice(0, 20) : [],
    supervisor: leader?.name || supervisor, pipeline,
  };
  return { spec: clean, errors, warnings, plan };
}

/** A folder name from a group name: letters, digits and CJK, at most 24. */
function slugName(name) {
  return String(name || 'group').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'group';
}

function plannedMemberFile(role, index) {
  return `members/${String(index + 1).padStart(2, '0')}-${slugName(role)}.md`;
}

function plannedGroupFiles(plan) {
  return ['PLAN.md', 'group.json', 'COLLAB.md', 'log.jsonl', ...plan.map((m, i) => plannedMemberFile(memberLabel(m), i))];
}

// Finish the whole file set before publishing the group or opening any member session.
function prepareGroupFiles(workspace, requirement, spec, plan) {
  if (!workspace || !path.isAbsolute(workspace) || !fs.statSync(workspace).isDirectory()) throw new Error('请选择有效的项目目录');
  const root = fs.realpathSync(workspace);
  let parent = root;
  for (const part of ['.khlink', 'groups']) {
    parent = path.join(parent, part);
    try { fs.mkdirSync(parent); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    if (!fs.lstatSync(parent).isDirectory()) throw new Error(`协作目录被文件或链接占用：${parent}`);
  }
  const id = `grp-${crypto.randomUUID().slice(0, 8)}`;
  const folder = `${slugName(spec.name)}-${id.slice(4)}`;
  const dir = path.join(parent, folder);
  fs.mkdirSync(dir);
  const written = [];
  const write = (name, body) => {
    const file = path.join(dir, name);
    const fd = fs.openSync(file, 'wx');
    written.push(file);
    try { fs.writeFileSync(fd, body); } finally { fs.closeSync(fd); }
  };
  const roles = plan.map((member, index) => ({ name: memberLabel(member), role: member.role, threadId: member.threadId || '', file: plannedMemberFile(memberLabel(member), index) }));
  try {
    fs.mkdirSync(path.join(dir, 'members'));
    const lines = [`# ${spec.name}`, '', '## 原始需求', requirement, '', '## 协作计划', spec.goal, spec.brief,
      `协作方式：${MODE_NAMES[spec.mode]}`, ...spec.decisions.map(d => `- ${d}`)];
    if (spec.supervisor) lines.push(`主管：${spec.supervisor}`);
    if (spec.pipeline.length) lines.push(`接力顺序：${spec.pipeline.join(' → ')}`);
    for (const [index, m] of plan.entries()) {
      const assignment = [`角色：${m.role}`, `智能体：${AGENT_NAMES[m.agent]}`, m.note && `职责：${m.note}`, m.scope && `负责范围：${m.scope}`, m.task && `起始任务：${m.task}`].filter(Boolean);
      lines.push('', `## ${memberLabel(m)}`, ...assignment, `交接记录：${roles[index].file}`);
      write(roles[index].file, [`# ${memberLabel(m)}`, '', ...assignment, '', '## 交接记录', ''].join('\n'));
    }
    write('PLAN.md', lines.join('\n') + '\n');
    write('COLLAB.md', [`# ${spec.name} · 协作文档`, '', spec.goal, '', '完整分工和首轮任务见 PLAN.md。', ...roles.map(r => `- ${r.name}（${r.role}）：${r.file}`), ''].join('\n'));
    write('group.json', JSON.stringify({ ...spec, cwd: root, members: plan.map(m => ({ name: memberLabel(m), role: m.role, agent: m.agent, note: m.note, scope: m.scope, ...(m.threadId ? {threadId: m.threadId} : {}) })) }, null, 2) + '\n');
    write('log.jsonl', '');
  } catch (err) {
    for (const file of written.reverse()) { try { fs.unlinkSync(file); } catch { /* keep unexpected files */ } }
    for (const folder of [path.join(dir, 'members'), dir]) { try { fs.rmdirSync(folder); } catch { /* never remove other content */ } }
    throw err;
  }
  return { id, root, folder, roles, dir, files: plannedGroupFiles(plan) };
}

/** The nearest folder at or above `dir` holding .git, else `dir` itself. */
function repoRoot(dir) {
  let cur = path.resolve(String(dir || ''));
  for (let i = 0; i < 12; i += 1) {
    if (fs.existsSync(path.join(cur, '.git'))) return cur;
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return path.resolve(String(dir || ''));
}

/** `file` relative to `root` with forward slashes when it lies inside it. */
function relPath(root, file) {
  const raw = String(file || '').trim();
  if (!raw) return '';
  const abs = path.isAbsolute(raw) ? raw : path.resolve(root, raw);
  const rel = path.relative(root, abs);
  return (rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : raw).replace(/\\/g, '/');
}

/** A member's 负责范围: comma/semicolon/newline separated folders or files, matched by prefix (a trailing * is ignored). */
function inScope(scope, file) {
  const f = String(file || '').replace(/\\/g, '/').toLowerCase();
  return String(scope || '').split(/[,，;；\n]+/).map((x) => x.trim().replace(/\\/g, '/').replace(/\*+$/, '').replace(/^\.\//, '').toLowerCase()).filter(Boolean)
    .some((pre) => f === pre || f.startsWith(pre.endsWith('/') ? pre : `${pre}/`) || (pre.includes('.') && f.endsWith(`/${pre}`)));
}

/**
 * Work a supervisor hands out in its reply, written as
 *   【派给 @成员名称】
 *   what to do …
 * one block per member. A role is matched exactly first, then loosely; a
 * block for nobody in the group is kept with `toThreadId: null` so the user
 * sees it.
 */
function parseDispatch(text, members = []) {
  const out = [];
  const re = /【\s*派给\s*[:：]?\s*@?\s*([^】\n]+?)\s*】([\s\S]*?)(?=【\s*派给|$)/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const role = m[1].trim();
    const body = m[2].trim();
    if (!body) continue;
    const key = role.replace(/[（(].*$/, '').trim().toLowerCase();
    const member = resolveMember(members, role) || resolveMember(members, key);
    out.push({ name: member ? memberLabel(member) : role, role: member?.role || role, toThreadId: member?.threadId || null, backend: member?.backend || '', text: body.slice(0, 6000) });
  }
  return out;
}

/**
 * What a member did in its latest turn (everything after the last user
 * message): commands with their outcome and last output lines, files it
 * changed, errors. A handoff carries this record of actions and results,
 * not the raw reasoning, which is long, noisy and often not available.
 */
function turnOps(items = []) {
  const list = Array.isArray(items) ? items : [];
  const lastUser = list.map((it) => it.type).lastIndexOf('userMessage');
  const turn = list.slice(lastUser + 1);
  const commands = [];
  const files = new Set();
  const errors = [];
  for (const it of turn) {
    const text = String(it.text || it.output || '').trim();
    if (it.type === 'commandExecution') {
      const [head, ...rest] = text.split(/\n\s*\n/);
      const cmd = String(it.command || head || '').split('\n')[0].trim().slice(0, 160);
      const out = rest.join('\n').split('\n').map((l) => l.trim()).filter(Boolean);
      const failed = it.status === 'failed' || (it.exitCode != null && Number(it.exitCode) !== 0) || (it.raw?.exitCode != null && Number(it.raw.exitCode) !== 0);
      const exit = it.exitCode ?? it.raw?.exitCode ?? null;
      if (cmd) commands.push({ cmd, ok: !failed, exit, tail: out.slice(-2).map((l) => l.slice(0, 160)) });
    } else if (it.type === 'fileChange') {
      for (const f of it.files || it.raw?.changes || []) {
        const p = typeof f === 'string' ? f : f?.path || f?.file || f?.newPath;
        if (p) files.add(String(p));
      }
      for (const line of text.split('\n')) {
        const m = /^(?:修改|新建|删除|新增|重命名|移动|创建|编辑|add(?:ed)?|update(?:d)?|delete(?:d)?|edit(?:ed)?|create(?:d)?|write|wrote)\s+(.+)$/i.exec(line.trim());
        if (m) files.add(m[1].trim());
      }
    } else if (it.type === 'turnError' && text) {
      errors.push(text.split('\n')[0].slice(0, 200));
    }
  }
  return {
    commands: commands.slice(-8),
    commandCount: commands.length,
    failedCount: commands.filter((c) => !c.ok).length,
    files: [...files],
    errors: errors.slice(-3),
  };
}

function opsSection(ops, { sameCwd = false } = {}) {
  if (!ops) return '';
  const lines = [];
  if (ops.commands?.length) {
    lines.push(`命令（共 ${ops.commandCount} 条${ops.failedCount ? `，${ops.failedCount} 条失败` : ''}${ops.commandCount > ops.commands.length ? `，以下为最近 ${ops.commands.length} 条` : ''}）：`);
    for (const c of ops.commands) {
      lines.push(`- ${c.ok ? '成功' : `失败${c.exit != null ? `（退出码 ${c.exit}）` : ''}`}：${c.cmd}${c.tail.length ? ` → ${c.tail.join(' / ')}` : ''}`);
    }
  }
  if (ops.files?.length) {
    lines.push(`改动的文件（${ops.files.length} 个）：`);
    for (const f of ops.files.slice(0, 20)) lines.push(`- ${f}`);
    if (ops.files.length > 20) lines.push(`…另有 ${ops.files.length - 20} 个`);
  }
  if (ops.errors?.length) lines.push(`出过的错：${ops.errors.join('；')}`);
  if (!lines.length) return '';
  if (sameCwd && ops.files?.length) lines.push('你们在同一个目录，可以先看 git diff 了解完整改动。');
  return `\n【对方这一轮的操作和结果】\n${lines.join('\n')}`;
}

function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function questionDigest(threadId, row) {
  return crypto.createHash('sha256').update(JSON.stringify([threadId, row.id, row.question])).digest('hex');
}

function sanitizePrefs(raw = {}) {
  return {
    codexMode: raw?.codexMode === 'foreground' ? 'foreground' : 'background',
    codexThreadModes: Object.fromEntries(Object.entries(raw?.codexThreadModes || {}).filter(
      ([id, mode]) => id && (mode === 'foreground' || mode === 'background'),
    )),
    claudeMode: raw?.claudeMode === 'background' ? 'background' : 'foreground',
    antigravityMode: raw?.antigravityMode === 'foreground' ? 'foreground' : 'background',
    autoMinimizeForeground: raw?.autoMinimizeForeground !== false,
    streamReveal: raw?.streamReveal !== false,
  };
}

function trimText(value, limit = 12_000) {
  const s = String(value || '').trim();
  return s.length > limit ? `${s.slice(0, limit)}\n…（内容较长，已截断）` : s;
}

function buildHandoffPrompt({ fromRole, fromBackend, fromTitle, text, brief, instruction, groupName, earlier = [], fromCwd = '', targetCwd = '', files = [], ops = null, isSummary = false }) {
  const agentName = AGENT_NAMES[fromBackend] || fromBackend || '协作成员';
  const lines = [];
  lines.push(`【跨智能体协作交接${groupName ? ` · 群组「${groupName}」` : ''}】`);
  lines.push(`来源成员：${fromRole ? `${fromRole}（${agentName}）` : agentName}${fromTitle ? ` · 会话「${fromTitle}」` : ''}`);
  if (fromCwd) {
    const differs = targetCwd && path.resolve(fromCwd).toLowerCase() !== path.resolve(targetCwd).toLowerCase();
    lines.push(`对方工作目录：${fromCwd}${differs ? `（注意：和你的目录 ${targetCwd} 不同，引用文件时请用完整路径）` : ''}`);
  }
  if (brief && String(brief).trim()) {
    lines.push(`\n【群组共享简报】\n${trimText(brief, 2400)}`);
  }
  // Like T3 Code's context handoff: a few earlier turns within a budget, not only the last reply.
  const recent = (Array.isArray(earlier) ? earlier : []).filter((t) => t?.text && String(t.text).trim());
  if (recent.length) {
    let budget = 4000;
    const kept = [];
    for (const t of [...recent].reverse()) {
      const piece = trimText(t.text, 1200);
      if (piece.length > budget) break;
      budget -= piece.length;
      kept.unshift(`[${t.role === 'user' ? '用户' : agentName}] ${piece}`);
    }
    if (kept.length) lines.push(`\n【此前几轮要点】\n${kept.join('\n\n')}`);
  }
  if (text && String(text).trim()) {
    lines.push(`\n【${isSummary ? '对方写的交接摘要' : '对方最新输出'}】\n${trimText(text, 8000)}`);
  }
  const sameCwd = Boolean(fromCwd && targetCwd && path.resolve(fromCwd).toLowerCase() === path.resolve(targetCwd).toLowerCase());
  const opsText = opsSection(ops, { sameCwd });
  if (opsText) lines.push(opsText);
  const changed = ops ? [] : (Array.isArray(files) ? files : []).filter(Boolean);
  if (changed.length) {
    lines.push(`\n【对方这一轮改动的文件】\n${changed.slice(0, 20).map((f) => `- ${f}`).join('\n')}${changed.length > 20 ? `\n…另有 ${changed.length - 20} 个` : ''}`);
  }
  if (instruction && String(instruction).trim()) {
    lines.push(`\n【请你继续完成】\n${String(instruction).trim()}`);
  } else {
    lines.push('\n【请你继续完成】\n请基于以上信息，按你的角色职责给出分析、审查意见或下一步实现。');
  }
  return lines.join('\n');
}

function buildForkContextPrompt({ sourceBackend, sourceTitle, cwd, turns, instruction }) {
  const agentName = ({ codex: 'Codex', claude: 'Claude Code', antigravity: '反重力', pi: 'Pi', hermes: 'Hermes', dsh: 'DeepSeek' })[sourceBackend] || sourceBackend || '原智能体';
  const lines = [
    `【跨智能体上下文接力】`,
    `原会话来自 ${agentName}${sourceTitle ? `「${sourceTitle}」` : ''}${cwd ? `（目录：${cwd}）` : ''}。以下是最近几轮对话要点，请直接接着往下处理：`,
  ];
  for (const t of turns) {
    const tag = t.role === 'user' ? '用户' : agentName;
    lines.push(`\n[${tag}] ${trimText(t.text, 1800)}`);
  }
  if (instruction && String(instruction).trim()) {
    lines.push(`\n【接下来的任务】\n${String(instruction).trim()}`);
  }
  return lines.join('\n');
}

function isTaskListItem(item) {
  if (item?.type === 'claudeTaskList') return true;
  if (item?.type !== 'plan') return false;
  const raw = item.raw || item;
  const steps = raw.taskList?.steps || raw.plan?.steps || raw.steps || raw.todos;
  return (Array.isArray(steps) && steps.length > 0) || /^\s*(?:[-*]\s+\[[ xX]\]|[✓✔☑▶●◉○☐×✗])\s+\S/m.test(item.text || '');
}

// Claude Desktop's wrap-up is a history item, not an approval RPC. Keep its
// labels and actual replies distinct and apply the same bounds as Android.
function claudeNextStep(item) {
  const value = item?.nextStep || item?.raw?.nextStep;
  if (!value || typeof value !== 'object') return null;
  const string = (key, max) => typeof value[key] === 'string' ? value[key].trim().slice(0, max) : '';
  const actions = (Array.isArray(value.actions) ? value.actions : []).slice(0, 8).flatMap(row => {
    if (!row || typeof row !== 'object') return [];
    const label = typeof row.label === 'string' ? row.label.trim().slice(0, 100) : '';
    const message = Object.hasOwn(row, 'message') ? row.message : label;
    return label && typeof message === 'string' && message.trim() && message.length <= 16000 ? [{ label, message }] : [];
  });
  const recap = string('recap', 16000), ask = string('ask', 4000), title = string('title', 100);
  return recap || ask || actions.length ? { recap, ask, title, actions, blocked: value.blocked === true } : null;
}

function actionableClaudeNextStep(item) {
  const step = claudeNextStep(item);
  return item?.type === 'claudeWrapUp' && item.status === 'completed' && step &&
    Boolean(step.ask || step.actions.length || step.blocked);
}

const NEXT_STEP_CLOSING = new Set(['agentMessage', 'reasoning', 'hidden', 'contextCompaction', 'claudeTaskList']);

const GROUP_ACTIVITY_TYPES = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall',
  'collabAgentToolCall', 'webSearch', 'imageView', 'imageGeneration']);

function groupActivityItem(item, backend) {
  const thought = backend === 'claude' && item.type === 'reasoning';
  if (!thought && !GROUP_ACTIVITY_TYPES.has(item.type)) return null;
  if (thought && !item.text?.trim()) return null;
  // Only the reasoning text already shown in single-agent history is returned in
  // full. Execution records may contain large command outputs and complete file diffs.
  const brief = String(item.title || item.raw?.tool || item.command || item.text || '').split('\n', 1)[0].trim().slice(0, 200);
  return { id: item.id, order: item.order, createdAt: item.createdAt, type: item.type, status: item.status,
    title: String(item.title || '').slice(0, 200), text: thought ? item.text : brief,
    ...(item.type === 'fileChange' && item.files?.length ? { fileCount: item.files.length } : {}) };
}

class WorkbenchApi {
  constructor(connector, { configDir = null, generateGroupPlan } = {}) {
    this.connector = connector;
    this.antigravitySignIn = new AntigravitySignIn(() => connector?.antigravityAcpBinary?.());
    this.provisioningGroups = new Set();
    this.pendingMemberNames = new Map();
    this.configDir = configDir || (connector?.config?.configFile ? path.dirname(connector.config.configFile) : null);
    this.prefsFile = this.configDir ? path.join(this.configDir, 'workbench-prefs.json') : null;
    this.dismissedFile = this.configDir ? path.join(this.configDir, 'workbench-dismissed-questions.json') : null;
    const dismissed = this.dismissedFile && readJsonSafe(this.dismissedFile, []);
    this.dismissed = new Set(Array.isArray(dismissed) ? dismissed : []);
    this.queueNoticesFile = this.configDir ? path.join(this.configDir, 'workbench-dismissed-queue-notices.json') : null;
    const notices = this.queueNoticesFile && readJsonSafe(this.queueNoticesFile, []);
    this.dismissedQueueNotices = new Set(Array.isArray(notices) ? notices : []);
    this.groupsFile = this.configDir ? path.join(this.configDir, 'workbench-groups.json') : null;
    this.prefs = sanitizePrefs(this.prefsFile ? readJsonSafe(this.prefsFile, DEFAULT_PREFS) : DEFAULT_PREFS);
    this.groups = this.loadGroups();
    this.groupPlans = new GroupPlans(this, { generate: generateGroupPlan });
    this.seq = 0;
    this.events = [];
    this.activeTransfers = new Map();
    this.waiters = new Set();
    this._closed = false;
    // Live local-only streaming buffers keyed by threadId -> { text, reasoning, updatedAt, itemId }
    this.streams = new Map();
    this._deltaTimers = new Map();
    // Tracks previous status per thread so auto-relay fires once on busy -> idle/completed
    this._lastStatuses = new Map();
    this._relayInFlight = new Set();
    this._teamworkReconcileTimers = new Map();
    // Tracks active pending approvals / questions observed via connector.emit
    this.liveApprovals = new Map(); // rpcId -> payload
    this.liveQuestions = new Map(); // threadId -> payload
    this.liveStatuses = new Map();  // threadId -> { status, backend, updatedAt }
    this._lastWaitingKeys = new Map(); // threadId -> serialized waiting key
    this._turnLists = new Map();
    this._taskBoundaries = new WeakMap(); // immutable encrypted row -> user, list or unrelated
    this._nextStepBoundaries = new WeakMap();
    this._nextStepReplies = new Map();
    // Foreground drivers move real windows: run them one at a time, across
    // groups and compares, while background agents go in parallel.
    this._foregroundChain = Promise.resolve();
    this._codexModels = null;
    // Supervisor rounds per group: { round, outstanding: Set<threadId>, replies: Map<threadId, text> }.
    this.rounds = new Map();
    // Handoffs waiting for the source member's summary: sourceThreadId -> { groupId, toThreadId, instruction, includeBrief }.
    this.pendingSummaries = new Map();
  }

  loadGroups() {
    if (!this.groupsFile) return [];
    const data = readJsonSafe(this.groupsFile, null);
    const groups = Array.isArray(data?.groups) ? data.groups : [];
    for (const group of groups) {
      delete group.pendingRelays;
      const previous = Array.isArray(group.members) ? group.members : [];
      const oldFiles = previous.filter(m => !m.noteFile && !group.setupRoles?.some(r => r.threadId === m.threadId))
        .map(m => safeLegacyNote(m.role)).filter(Boolean);
      const shared = oldFiles.filter((file, i) => oldFiles.findIndex(f => nameKey(f) === nameKey(file)) !== i);
      group.legacySharedNotes = [...new Set([...(group.legacySharedNotes || []), ...shared])];
      const originals = new Map(previous.map(m => [m.threadId, m]));
      group.members = this.normalizeMembers(previous, previous, { migrating: true, shared }).map(m => ({ ...originals.get(m.threadId), ...m }));
      group.log = (group.log || []).map(stripLogBody);
      for (const relay of group.relays || []) { delete relay.autoSend; delete relay.maxHops; delete relay.hopCount; }
    }
    return groups;
  }

  saveGroups({ required = false, source = this.groups } = {}) {
    if (!this.groupsFile) return;
    // Pending relay cards quote a member's reply: they stay in memory only,
    // since the conversation history itself is stored encrypted.
    const groups = source.map(({ pendingRelays, ...group }) => group);
    try {
      fs.mkdirSync(path.dirname(this.groupsFile), {recursive: true});
      writeFileAtomic(this.groupsFile, JSON.stringify({ version: 2, groups }, null, 2));
    }
    catch (err) { if (required) throw err; this.connector?.log?.(err); }
  }

  savePrefs(prefs) {
    const prevAntigravityMode = this.prefs?.antigravityMode;
    if (this.prefsFile) writeFileAtomic(this.prefsFile, JSON.stringify(prefs, null, 2));
    this.prefs = prefs;
    if (prevAntigravityMode !== 'foreground' && prefs?.antigravityMode === 'foreground') {
      this.connector?.releaseIdleAntigravityAcp?.('prefs_switched_to_foreground');
    }
    if (prevAntigravityMode !== prefs?.antigravityMode && this.connector?.isConnected?.()) {
      this.connector.publishPresence?.({ full: true });
    }
    this.pushEvent('prefs.updated', null, prefs);
  }

  pushEvent(type, threadId, payload) {
    const evt = { seq: ++this.seq, at: Date.now(), type, threadId: threadId || null, payload };
    this.events.push(evt);
    if (this.events.length > EVENT_BUFFER_LIMIT) this.events.splice(0, this.events.length - EVENT_BUFFER_LIMIT);
    for (const wake of this.waiters) wake();
    this.waiters.clear();
    return evt;
  }

  waitingForThread(threadId) {
    if (!threadId) return null;
    const c = this.connector;
    const agMeta = c?.antigravityThreads?.get?.(threadId);
    if (agMeta?.waiting) return { threadId, backend: 'antigravity', ...agMeta.waiting };
    const claudeMeta = c?.claudeThreads?.get?.(threadId);
    if (claudeMeta?.waitingCategory === 'prompt' && claudeMeta.waitingDetail) {
      return { threadId, backend: 'claude', ...claudeMeta.waitingDetail };
    }
    const codexApproval = c?.desktopApprovalPrompts?.get?.(threadId);
    if (codexApproval) return { threadId, backend: 'codex', ...codexApproval };
    const codexWait = c?.codexWaiting?.get?.(threadId);
    if (codexWait) return { threadId, backend: 'codex', ...codexWait };
    const live = this.liveQuestions.get(threadId);
    const status = c?.desktopStatuses?.get(threadId);
    const snapshot = c?.codexQuestionTracker?.snapshot?.(threadId, {
      running: status === undefined ? undefined : /running|waiting|input|approval|compact/i.test(status),
    }) ?? (live?.async ? live : null);
    if (snapshot?.pending === true && snapshot.questions?.length) {
      const questions = snapshot.questions.filter(q => !this.dismissed.has(questionDigest(threadId, q)));
      if (questions.length) return { threadId, backend: 'codex', kind: 'question', async: true, canSkip: true,
        skipScope: c?.isBridgeOwnedThread?.(threadId) ? 'workbench' : 'desktop',
        summary: questions[0].question, questions };

    }
    for (const [backend, map] of [
      ['pi', c?.piThreads],
      ['hermes', c?.hermesThreads],
      ['dsh', c?.dshThreads],
    ]) {
      const m = map?.get?.(threadId);
      if (m?.waiting) return { threadId, backend, ...m.waiting };
    }
    const liveQ = this.liveQuestions.get(threadId);
    if (liveQ && !liveQ.async && !liveQ.cleared && !liveQ.resolved) return liveQ;
    return null;
  }

  emitWaitingIfChanged(threadId) {
    if (!threadId) return;
    const w = this.waitingForThread(threadId);
    const key = w ? `${w.kind || ''}:${w.requestId || ''}:${w.summary || ''}:${(w.questions || []).length}:${(w.choices || []).join('|')}` : '';
    if ((this._lastWaitingKeys.get(threadId) || '') === key) return;
    if (key) this._lastWaitingKeys.set(threadId, key);
    else this._lastWaitingKeys.delete(threadId);
    this.pushEvent('question.updated', threadId, w || { threadId, cleared: true });
  }

  // Called by Connector.emit() — observes all outbound events locally without
  // adding a single byte to the public relay.
  onConnectorEmit(kind, threadId, value) {
    if (!kind) return;
    if (kind === 'thread.status' && threadId) {
      const status = String(value?.status || '');
      const prev = this._lastStatuses.get(threadId) || '';
      this._lastStatuses.set(threadId, status);
      this.liveStatuses.set(threadId, { status, backend: value?.backend || this.connector?.threadBackendId?.(threadId) || 'codex', updatedAt: Number(value?.updatedAt) || Date.now() });
      const wasBusy = /running|streaming|active|inProgress|started/i.test(prev);
      // Waiting on an approval or an answer (desktop_waiting …) is not done: a
      // relay then would hand over half a turn.
      const isNowDone = /idle|completed|done|notLoaded/i.test(status) && !/running|streaming|active|inProgress|waiting/i.test(status);
      const interrupted = /^(?:desktop_)?(?:cancelled|canceled|interrupted|stopped|failed|error)$/i.test(status);
      if (isNowDone || interrupted || (status === 'unknown' && value?.quiet === true)) {
        this.clearStream(threadId);
      }
      if (wasBusy && isNowDone) {
        this.maybeTriggerAutoRelay(threadId).catch((err) => this.connector?.log?.(err));
      }
      this.pushEvent('thread.status', threadId, { status, backend: value?.backend || null, updatedAt: Date.now() });
      this.emitWaitingIfChanged(threadId);
      return;
    }
    if (kind === 'approval.request') {
      const id = String(value?.rpcId || value?.requestId || value?.id || crypto.randomUUID());
      const owner = threadId || value?.threadId || null;
      const key = JSON.stringify([owner, id]);
      this.liveApprovals.set(key, { ...value, rpcId: id, threadId: owner, receivedAt: Date.now() });
      this.pushEvent('approval.request', owner, this.liveApprovals.get(key));
      return;
    }
    if (kind === 'approval.resolved') {
      const id = value?.rpcId != null ? String(value.rpcId) : value?.requestId != null ? String(value.requestId) : null;
      if (id) {
        for (const [key, approval] of this.liveApprovals) {
          if (String(approval.rpcId) === id && (!threadId || approval.threadId === threadId)) this.liveApprovals.delete(key);
        }
      }
      else if (threadId) {
        for (const [k, v] of this.liveApprovals) if (v.threadId === threadId) this.liveApprovals.delete(k);
      }
      this.pushEvent('approval.resolved', threadId, value);
      return;
    }
    if (kind === 'claude.prompt' || kind === 'codex.question' || kind === 'codex.question.state' || kind === 'codex.question.skipped' || kind === 'antigravity.question') {
      if (threadId) {
        if (value?.cleared || value?.resolved || value?.prompt === null || kind === 'codex.question.skipped') {
          this.liveQuestions.delete(threadId);
        } else if (kind === 'codex.question.state' || kind === 'codex.question') {
          if (value?.pending === true && value.questions?.length) {
            this.liveQuestions.set(threadId, { ...value, threadId, async: true });
          } else this.liveQuestions.delete(threadId);
        } else {
          this.liveQuestions.set(threadId, { kind, threadId, ...value, receivedAt: Date.now() });
        }
        const current = this.waitingForThread(threadId);
        this.pushEvent('question.updated', threadId, current || { threadId, cleared: true });
      }
      return;
    }
    if (threadId && kind === 'followup.cancelled') this.discardCancelledGroupAssignment(threadId, value);
    if (threadId && kind === 'history.updated' && this.tracksGroupAssignment(threadId) &&
        /^(?:(?:mobile|desktop)_)?(?:idle|completed|done)$/i.test(this.liveStatuses.get(threadId)?.status || '')) {
      this.maybeTriggerAutoRelay(threadId, { assignmentsOnly: true }).catch(err => this.connector?.log?.(err));
    }
    // Codex model route: a probe result, or a turn the server answered with another model.
    if (kind === 'codex.model.route' || kind === 'codex.route.check') {
      this.pushEvent(kind, threadId, value);
      return;
    }
    if (kind === 'threads.updated' || kind === 'history.updated' || kind.startsWith('followup.') || kind === 'thread.settings') {
      if (threadId) this.emitWaitingIfChanged(threadId);
      this.pushEvent(kind, threadId, value);
    }
  }

  // Called by Connector on raw Codex app-server notifications or Claude CLI stream
  // chunks. Stays 100% local to desktop workbench (throttled every 120ms).
  onStreamDelta(threadId, { channel = 'text', delta = '', itemId = null, replace = false } = {}) {
    if (!threadId || (!delta && !replace)) return;
    const entry = this.streams.get(threadId) || { text: '', reasoning: '', itemId: null, updatedAt: 0 };
    if (itemId && entry.itemId && entry.itemId !== itemId && channel === 'text') {
      entry.text = '';
    }
    entry.itemId = itemId || entry.itemId;
    if (channel === 'reasoning') entry.reasoning = replace ? String(delta) : `${entry.reasoning}${delta}`;
    else entry.text = replace ? String(delta) : `${entry.text}${delta}`;
    entry.updatedAt = Date.now();
    this.streams.set(threadId, entry);

    if (!this._deltaTimers.has(threadId)) {
      const timer = setTimeout(() => {
        this._deltaTimers.delete(threadId);
        const cur = this.streams.get(threadId);
        if (cur) this.pushEvent('item.delta', threadId, { ...cur });
      }, DELTA_THROTTLE_MS);
      timer.unref?.();
      this._deltaTimers.set(threadId, timer);
    }
  }

  clearStream(threadId) {
    if (!threadId) return;
    const timer = this._deltaTimers.get(threadId);
    if (timer) { clearTimeout(timer); this._deltaTimers.delete(threadId); }
    if (this.streams.delete(threadId)) {
      this.pushEvent('item.delta', threadId, { text: '', reasoning: '', cleared: true });
    }
  }

  onHistoryWritten(threadId, count = 1) {
    if (!threadId) return;
    this._turnLists.delete(threadId);
    this.pushEvent('items.updated', threadId, { count, updatedAt: Date.now() });
    // History may arrive after a turn's completion event, including items
    // inserted before an already-present final message. Reconcile only turns
    // whose original user-message identity is known; never infer ownership
    // from concurrent filesystem changes.
    this.scheduleTeamworkReconcile(threadId);
  }

  scheduleTeamworkReconcile(threadId) {
    if (this.groups.some(g => g.mode === 'teamwork' &&
      (g.teamworkLog || []).some(e => e.threadId === threadId && e.turnUserId))) {
      clearTimeout(this._teamworkReconcileTimers.get(threadId));
      const timer = setTimeout(() => {
        this._teamworkReconcileTimers.delete(threadId);
        this.reconcileTeamworkHistory(threadId).catch(err => this.connector?.log?.(err));
      }, this.teamworkReconcileMs ?? 300);
      timer.unref?.();
      this._teamworkReconcileTimers.set(threadId, timer);
    }
  }

  async readLocalThreads({ includeArchived = false, threadIds = null } = {}) {
    const history = this.connector?.directHistory;
    const key = this.connector?.config?.accountKey;
    const list = [];
    const seen = new Set();
    const codexPins = this.connector?.currentDesktopPinState?.() || this.connector?.desktopPins || null;
    if (history && key) {
      await history.ready;
      for (const row of history.threads.values()) {
        if (threadIds && !threadIds.has(row.id)) continue;
        try {
          const val = decryptJson(key, { ...row, kind: 'history.thread', threadId: row.id });
          if (!val || typeof val !== 'object') continue;
          const archived = Boolean(val.archived || row.archived);
          if (archived && !includeArchived) continue;
          const id = val.id || row.id;
          seen.add(id);
          const live = this.liveStatuses.get(id);
          const backend = val.backend || this.connector?.threadBackendId?.(id) || 'codex';
          const liveCodexOrder = !archived && backend === 'codex' && codexPins?.orderById ? codexPins.orderById[id] : undefined;
          const pinned = !archived && backend === 'codex' && codexPins?.orderById
            ? Number.isInteger(liveCodexOrder)
            : Boolean(val.pinned);
          const pinOrder = !archived && backend === 'codex' && codexPins?.orderById
            ? (Number.isInteger(liveCodexOrder) ? liveCodexOrder : -1)
            : (Number.isFinite(Number(val.pinOrder)) ? Number(val.pinOrder) : -1);
          list.push({
            id,
            backend,
            title: String(val.title || val.name || val.preview || '未命名会话').trim(),
            preview: String(val.preview || '').trim(),
            cwd: String(val.cwd || val.workdir || '').trim(),
            model: String(val.model || '').trim(),
            pinned,
            pinOrder,
            muted: Boolean(this.connector?.mutedThreads?.isMuted?.(id)),
            archived,
            updatedAt: Number(val.updatedAt || row.updatedAt || 0),
            ...(val.requestId ? { requestId: val.requestId } : {}),
            ...(((backend === 'antigravity' && this.connector?.antigravityThreads?.has?.(id))
              ? Boolean(this.connector?.antigravityAcpOnlyThread?.(this.connector.antigravityThreads.get(id)))
              : Boolean(val.acpManaged)) ? { acpManaged: true } : {}),
          createdAt: Number(val.createdAt || row.createdAt || 0),
            status: live?.status || String(val.status || 'idle'),
            hasApproval: [...this.liveApprovals.values()].some((a) => a.threadId === id),
            hasQuestion: Boolean(this.waitingForThread(id)),
          });
        } catch { /* skip unreadable row */ }
      }
    }
    // Supplement live in-memory threads not yet flushed to DirectHistory
    for (const [backend, map] of [
      ['claude', this.connector?.claudeThreads],
      ['antigravity', this.connector?.antigravityThreads],
      ['pi', this.connector?.piThreads],
      ['hermes', this.connector?.hermesThreads],
      ['dsh', this.connector?.dshThreads],
    ]) {
      for (const [id, meta] of map || []) {
        if ((threadIds && !threadIds.has(id)) || seen.has(id) || (!includeArchived && meta?.archived)) continue;
        seen.add(id);
        const live = this.liveStatuses.get(id);
        list.push({
          id,
          backend,
          title: String(meta?.title || meta?.name || '未命名会话').trim(),
          preview: String(meta?.preview || '').trim(),
          cwd: String(meta?.cwd || meta?.workdir || '').trim(),
          model: String(meta?.model || '').trim(),
          pinned: Boolean(meta?.pinned),
          pinOrder: Number.isFinite(Number(meta?.pinOrder)) ? Number(meta.pinOrder) : -1,
          muted: Boolean(this.connector?.mutedThreads?.isMuted?.(id)),
          archived: Boolean(meta?.archived),
          updatedAt: Number(meta?.updatedAt || meta?.lastAt || 0),
          createdAt: Number(meta?.createdAt || 0),
          ...(backend === 'antigravity' && this.connector?.antigravityAcpOnlyThread?.(meta) ? { acpManaged: true } : {}),
          status: live?.status || (meta?.running ? 'running' : 'idle'),
          hasApproval: [...this.liveApprovals.values()].some((a) => a.threadId === id),
          hasQuestion: Boolean(this.waitingForThread(id)),
        });
      }
    }
    list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return list;
  }

  isClientActive(windowMs = 60_000) {
    return Boolean(this._lastClientAt && Date.now() - this._lastClientAt <= windowMs);
  }

  async syncLocalThread(threadId, explicit = true) {
    if (!threadId || !this.connector) return;
    const backend = this.connector.threadBackendId?.(threadId);
    if (!explicit && backend !== 'codex' && backend !== 'antigravity') return;
    const inflight = (this._syncingThreads ||= new Map());
    let work = inflight.get(threadId);
    if (!work) {
      const run = backend === 'codex' && typeof this.connector.syncWorkbenchCodexThread === 'function'
        ? () => this.connector.syncWorkbenchCodexThread(threadId)
        : backend === 'antigravity' && typeof this.connector.syncWorkbenchAntigravityThread === 'function'
        ? () => this.connector.syncWorkbenchAntigravityThread(threadId)
        : backend === 'claude' && typeof this.connector.syncClaudeTranscript === 'function'
        ? () => this.connector.syncClaudeTranscript(threadId, { watch: true })
        : explicit && typeof this.dispatchCommand === 'function' && typeof this.connector.runCommand === 'function'
          ? () => this.dispatchCommand({ action: 'thread.read', threadId, args: { threadId, ...(backend ? { backend } : {}) } })
          : null;
      if (!run) return;
      work = Promise.resolve().then(run).catch(() => {});
      inflight.set(threadId, work);
      work.finally(() => { if (inflight.get(threadId) === work) inflight.delete(threadId); });
    }
    // Serve the available page promptly while a slow catch-up continues.
    // onHistoryWritten signals the UI as soon as the local rows arrive.
    let timer;
    try { await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, explicit ? 2500 : 120); })]); }
    finally { clearTimeout(timer); }
  }

  async readLocalItems(threadId, { limit = 120, before = null } = {}) {
    const history = this.connector?.directHistory;
    const key = this.connector?.config?.accountKey;
    if (!history || !key || !threadId) return { items: [], hasMore: false, oldestOrder: null, latestOrder: null, taskList: null, nextSteps: [], followups: threadId ? this.queueItemsForThread(threadId) : [] };
    await history.ready;
    const file = history.itemFile(threadId);
    const rows = await history.withItems(file, (values) => [...values.values()]);
    rows.sort((a, b) => b.itemOrder - a.itemOrder);
    const filtered = before === null ? rows : rows.filter(r => r.itemOrder < before);
    const slice = filtered.slice(0, Math.max(1, Math.min(300, Number(limit) || 120))).reverse();
    const readItem = (row) => {
      try {
        const decrypted = decryptJson(key, { ...row, kind: 'history.item', threadId });
        if (!decrypted || typeof decrypted !== 'object') return null;
        const val = this.desktopHistoryMessage(decrypted);
        const item = {
          id: row.id,
          order: row.itemOrder ?? row.order ?? 0,
          type: val.type || 'agentMessage',
          text: typeof val.text === 'string' ? val.text : '',
          title: typeof val.title === 'string' ? val.title : '',
          detail: typeof val.detail === 'string' ? val.detail : '',
          status: val.status ?? null,
          createdAt: Number(val.createdAt || row.createdAt || 0),
          images: Array.isArray(val.images) ? val.images : [],
          imageRefs: Array.isArray(val.imageRefs) ? val.imageRefs : [],
          command: val.command || null,
          output: val.output || null,
          files: Array.isArray(val.files) ? val.files : null,
          plan: val.plan || null,
          ...(val.type === 'codexQuestion' && Array.isArray(val.questions) ? { questions: val.questions } : {}),
          nextStep: val.type === 'claudeWrapUp' ? claudeNextStep({ nextStep: val.nextStep }) : null,
          raw: val,
        };
        this._taskBoundaries.set(row, item.type === 'userMessage' ? 'user' : isTaskListItem(item) ? item : null);
        this._nextStepBoundaries.set(row, item.type === 'claudeWrapUp' ? item : NEXT_STEP_CLOSING.has(item.type) ? 'closing' : 'stop');
        return item;
      } catch { return null; }
    };
    const items = slice.map(readItem).filter(Boolean);
    // The latest turn can extend past a small page. Stop at its user message
    // or list; cache negative results too. Group polls share this index.
    let cached = this._turnLists.get(threadId);
    if (!cached || cached.count !== rows.length || cached.head !== rows[0]?.id || cached.savedAt !== rows[0]?.savedAt) {
      let taskList = null;
      for (const row of rows) {
        if (!this._taskBoundaries.has(row)) readItem(row);
        const boundary = this._taskBoundaries.get(row);
        if (!boundary) continue;
        if (boundary !== 'user') taskList = boundary;
        break;
      }
      const nextSteps = [];
      for (const row of rows) {
        if (!this._nextStepBoundaries.has(row)) readItem(row);
        const boundary = this._nextStepBoundaries.get(row);
        if (!boundary || boundary === 'stop') break;
        if (boundary !== 'closing' && actionableClaudeNextStep(boundary)) nextSteps.push(boundary);
      }
      nextSteps.reverse();
      cached = { count: rows.length, head: rows[0]?.id, savedAt: rows[0]?.savedAt, taskList, nextSteps };
      this._turnLists.set(threadId, cached);
      if (this._turnLists.size > 128) this._turnLists.delete(this._turnLists.keys().next().value);
    }
    return {
      items,
      taskList: cached.taskList,
      nextSteps: cached.nextSteps,
      hasMore: filtered.length > slice.length,
      oldestOrder: slice.length ? slice[0].itemOrder : null,
      latestOrder: slice.length ? slice[slice.length - 1].itemOrder : null,
      stream: this.streams.get(threadId) || null,
      approvals: [...this.liveApprovals.values()].filter((a) => a.threadId === threadId),
      question: this.waitingForThread(threadId),
      followups: this.queueItemsForThread(threadId),
    };
  }

  dismissUncertainNotice(threadId, id) {
    if (!threadId || !id || typeof id !== 'string') throw new Error('缺少待核对消息编号');
    const row = this.connector.phoneQueueItems(threadId).find(item => item.threadId === threadId && (item.id || item.requestId) === id);
    if (!row) return { missing: true };
    if (row.state !== 'uncertain') return { dismissed: false, reason: '送达状态已更新，请查看最新回执' };
    const key = JSON.stringify([threadId, id]);
    if (!this.dismissedQueueNotices.has(key)) {
      const next = [...this.dismissedQueueNotices, key].slice(-2048);
      if (this.queueNoticesFile) writeFileAtomic(this.queueNoticesFile, JSON.stringify(next));
      this.dismissedQueueNotices = new Set(next);
      this.pushEvent('followup.noticeDismissed', threadId, { id, requestId: row.requestId });
    }
    return { dismissed: true };
  }

  queueItemsForThread(threadId) {
    try {
      const all = this.connector?.phoneQueueItems?.(threadId) || [];
      const seen = new Map();
      for (const item of all) {
        if (!item || item.threadId !== threadId) continue;
        if (['started', 'steered', 'cancelled'].includes(item.state)) continue;
        const key = item.id || item.requestId;
        if (key && seen.has(key)) continue;
        if (item.state === 'uncertain' && this.dismissedQueueNotices.has(JSON.stringify([threadId, key]))) continue;
        // Resolve bytes only when a client expands the queue. No local path or
        // base64 payload is included in snapshots or group timelines.
        const imageRefs = item.id && item.attachments?.flatMap((attachment, index) => isImageAttachment(attachment)
          ? [{ ref: `queue-image:${encodeURIComponent(item.id)}:${index}`, mimeType: attachment.mimeType, bytes: attachment.size, name: attachment.name, index }] : []);
        let visible = imageRefs?.length ? { ...item, imageRefs } : item;
        const answers = parseAsyncAnswers(normalizeDesktopQuestionReply(item.displayText || item.text), true);
        if (answers) visible = { ...visible, displayText: answers.map(row => '回答：' + row.value).join('\n') };
        if (item.origin === 'desktop' && item.text?.includes('[附件「')) {
          const note = this.desktopHistoryMessage({ type: 'userMessage', text: item.text });
          if (note.imageRefs?.length) visible = { ...visible, text: note.text, imageRefs: imageRefs?.length ? imageRefs : note.imageRefs };
        }
        seen.set(key || `anon-${seen.size}`, visible);
      }
      return [...seen.values()];
    } catch { return []; }
  }

  availableBackends() {
    const agAcpReady = Boolean(this.connector?.antigravityAcpAvailable?.());
    const result = [
      { id: 'codex', name: 'Codex', installed: !this.connector?.codexMissing, supportsBackground: true, supportsForeground: true, defaultMode: 'background' },
      { id: 'claude', name: 'Claude Code', installed: Boolean(this.connector?.claude || this.connector?.claudeThreads?.size), supportsBackground: true, supportsForeground: true, defaultMode: 'foreground' },
      { id: 'antigravity', name: '反重力', installed: Boolean(this.connector?.antigravityThreads || agAcpReady), supportsBackground: agAcpReady, supportsForeground: true, defaultMode: agAcpReady ? 'background' : 'foreground' },
      { id: 'pi', name: 'Pi', installed: Boolean(this.connector?.pi), supportsBackground: true, supportsForeground: false, defaultMode: 'background' },
      { id: 'hermes', name: 'Hermes', installed: Boolean(this.connector?.hermesTransport), supportsBackground: true, supportsForeground: false, defaultMode: 'background' },
      { id: 'dsh', name: 'DeepSeek', installed: Boolean(this.connector?.dsh), supportsBackground: true, supportsForeground: false, defaultMode: 'background' },
    ];
    return result;
  }

  driverSettings(claudeEnabled, change) {
    const backends = this.availableBackends().filter(b => b.id !== 'claude' || claudeEnabled);
    if (change !== undefined) {
      const app = backends.find(b => b.id === change?.backend);
      if (!app || !['foreground', 'background'].includes(change.mode) || !app.supportsForeground ||
          (change.mode === 'background' && !app.supportsBackground)) {
        throw new Error('这台电脑不支持所选的应用运行方式');
      }
      const key = app.id + 'Mode';
      if (this.prefs[key] !== change.mode) this.savePrefs({ ...this.prefs, [key]: change.mode });
    }
    return { apps: backends.map(app => {
      const preferred = this.prefs[app.id + 'Mode'] || app.defaultMode;
      const effective = preferred;
      let detail = '';
      if (app.id === 'codex') {
        const count = Object.keys(this.prefs.codexThreadModes || {}).length;
        detail = count ? `有 ${count} 个对话单独设置了运行方式，其余跟随此处。` : '对话可单独指定运行方式。';
      } else if (app.id === 'antigravity') {
        detail = app.supportsBackground ? '所有反重力对话（含已有与新建）统一按此处方式运行。' : '当前电脑未检测到 agy ACP，后台发送暂不可用。';
      } else if (app.id === 'claude') {
        detail = '前台联动 Claude 桌面窗口，后台使用 Claude CLI。';
      }
      return { id: app.id, name: app.name, preferred, effective, detail,
        foreground: app.supportsForeground, background: app.supportsBackground };
    }) };
  }

  storageScope() {
    const config = this.connector?.config;
    if (!config?.deviceId) return '';
    return crypto.createHash('sha256')
      .update(JSON.stringify([config.deviceId, config.accountId || config.accountKey || 'local']))
      .digest('hex');
  }

  async bootstrap() {
    const threads = await this.readLocalThreads();
    const recentWorkdirs = [...new Set(threads.map((t) => t.cwd).filter(Boolean))].slice(0, 12);
    return {
      seq: this.seq,
      storageScope: this.storageScope(),
      groupMemberNames: true,
      groupListActions: true,
      computerName: this.connector?.config?.deviceName || '',
      workspace: this.connector?.config?.workspace || '',
      prefs: this.prefs,
      rolePresets: ROLE_PRESETS,
      backends: this.availableBackends(),
      threads,
      mutedThreads: this.connector?.mutedThreads?.mutedIds?.() || [],
      groups: this.groups.filter(g => !g.archived),
      approvals: [...this.liveApprovals.values()],
      questions: threads.map((t) => this.waitingForThread(t.id)).filter(Boolean),
      recentWorkdirs,
    };
  }

  close() {
    this._closed = true;
    for (const wake of [...this.waiters]) wake();
    this.waiters.clear();
    for (const timer of this._deltaTimers.values()) clearTimeout(timer);
    this._deltaTimers.clear();
    for (const timer of this._teamworkReconcileTimers.values()) clearTimeout(timer);
    this._teamworkReconcileTimers.clear();
  }

  async waitEvents(since, timeoutMs = 18_000, { req = null } = {}) {
    const after = Number(since) || 0;
    const collect = () => {
      if (after > this.seq || after < (this.events[0]?.seq || 1) - 1) {
        // Older window builds also understand a reconnected event in the stream.
        return { seq: this.seq, reset: true, events: [{ type: 'reconnected', seq: this.seq }] };
      }
      return { seq: this.seq, events: this.events.filter(e => e.seq > after) };
    };
    const batch = collect();
    if (batch.events.length || this._closed || req?.destroyed || req?.aborted) return batch;
    const wait = Math.max(1000, Math.min(25_000, Number(timeoutMs) || 18_000));
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        req?.off?.('close', finish);
        req?.off?.('aborted', finish);
        this.waiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, wait);
      timer.unref?.();
      this.waiters.add(finish);
      req?.once?.('close', finish);
      req?.once?.('aborted', finish);
      if (this._closed || req?.destroyed || req?.aborted) finish();
    });
    return collect();
  }

  effectiveDriverMode(backend, explicitMode, threadId) {
    if (['pi', 'hermes', 'dsh'].includes(backend)) return 'background';
    if (backend === 'antigravity') {
      if (threadId) {
        const meta = this.connector?.antigravityThreads?.get?.(threadId);
        if (meta && this.connector?.antigravityAcpOnlyThread?.(meta)) return 'background';
      }
      if (explicitMode === 'foreground' || explicitMode === 'background') return explicitMode;
      return this.prefs.antigravityMode === 'background' ? 'background' : 'foreground';
    }
    if (backend === 'codex' && threadId && this.codexDriverSettings(threadId).effectiveDriverMode === 'background') return 'background';
    if (explicitMode === 'background' || explicitMode === 'foreground') return explicitMode;
    if (backend === 'codex') return this.codexDriverSettings(threadId).effectiveDriverMode;
    if (backend === 'claude') return this.prefs.claudeMode;
    return 'background';
  }

  codexDriverSettings(threadId) {
    const modes = this.prefs.codexThreadModes;
    const driverMode = threadId && modes && Object.hasOwn(modes, threadId) ? modes[threadId] : 'auto';
    return { driverMode, effectiveDriverMode: driverMode === 'auto' ? this.prefs.codexMode : driverMode };
  }

  setCodexDriver(threadId, mode) {
    if (typeof threadId !== 'string' || !threadId || !['auto', 'foreground', 'background'].includes(mode)) {
      throw new Error('Codex 对话运行方式无效');
    }
    if (this.codexDriverSettings(threadId).driverMode !== mode) {
      const modes = { ...this.prefs.codexThreadModes, [threadId]: mode };
      if (mode === 'auto') delete modes[threadId];
      this.savePrefs({ ...this.prefs, codexThreadModes: modes });
    }
    return { ok: true, backend: 'codex', ...this.codexDriverSettings(threadId) };
  }

  /** Run fn after every foreground send queued before it. */
  foregroundSerial(fn) {
    const run = this._foregroundChain.then(fn, fn);
    this._foregroundChain = run.catch(() => {});
    return run;
  }

  isForegroundMember(member) {
    const mode = this.effectiveDriverMode(member?.backend, member?.driverMode, member?.threadId);
    return mode === 'foreground';
  }

  /** A connector command with no driver-mode rewriting (settings reads and writes). */
  rawCommand(action, threadId, args = {}) {
    const payload = {
      action,
      threadId: threadId || null,
      requestId: crypto.randomUUID(),
      args: { ...args, ...(threadId ? { threadId } : {}), _workbench: true },
    };
    return typeof this.connector.command === 'function'
      ? this.connector.command(payload, 'desktop-workbench')
      : this.connector.handleCommand(payload, 'desktop-workbench');
  }

  async codexModels() {
    const host = this.connector?.codex?.host || this.connector?.codex?.child;
    if (this._codexModels && this._codexModels.host === host && Date.now() - this._codexModels.at < 5 * 60_000) return this._codexModels.list;
    const resp = await this.connector?.codex?.request?.('model/list', {});
    const rows = Array.isArray(resp) ? resp : resp?.data || resp?.models || [];
    const list = rows.filter((m) => m && !m.hidden).map((m) => ({
      id: String(m.model || m.id || ''),
      label: String(m.displayName || m.model || m.id || ''),
      efforts: effortOptions(m.supportedReasoningEfforts),
      defaultEffort: String(m.defaultReasoningEffort || ''),
      isDefault: Boolean(m.isDefault),
    })).filter((m) => m.id);
    this._codexModels = { at: Date.now(), host, list };
    return list;
  }

  /** The models, efforts and permission modes an agent offers before any conversation exists (new task, compare, new member). */
  async readBackendOptions(backend, { driverMode = '' } = {}) {
    const out = { backend, supported: true, models: [], permissionModes: [], note: null, error: null };
    try {
      if (backend === 'codex') {
        out.models = await this.codexModels();
        out.permissionModes = CODEX_PERMISSION_MODES;
      } else if (backend === 'claude') {
        const list = this.connector.publishClaudeModelCatalog?.() || this.connector.claudeModels || [];
        const concrete = list.filter((m) => m?.value && m.value !== 'default').map((m) => ({
          id: String(m.value), label: String(m.label || m.value), efforts: effortOptions(m.efforts?.length ? m.efforts : CLAUDE_EFFORTS),
        }));
        const defEntry = list.find((m) => m?.value === 'default');
        const defDesc = String(defEntry?.description || defEntry?.label || '');
        const matchedDef = concrete.find((m) => defDesc && (defDesc.toLowerCase().includes(m.label.toLowerCase()) || defDesc.toLowerCase().includes(m.id.toLowerCase()))) || concrete[0] || null;
        out.models = [
          { id: '', label: matchedDef ? `默认（${matchedDef.label}）` : '默认', effectiveLabel: matchedDef?.label || '', efforts: matchedDef?.efforts?.length ? matchedDef.efforts : effortOptions(CLAUDE_EFFORTS) },
          ...concrete,
        ];
        out.permissionModes = CLAUDE_PERMISSION_MODES;
      } else if (backend === 'dsh') {
        const [catalog, perms] = await Promise.all([
          this.connector.dsh?.modelCatalog?.().catch(() => null),
          this.connector.dsh?.permissionCatalog?.().catch(() => null),
        ]);
        out.models = catalogModels(catalog);
        out.permissionModes = (perms?.options || perms?.presets || []).map((o) => ({
          id: String(o.value ?? o.id ?? o.name ?? ''), label: String(o.name || o.label || o.value || o.id || ''), description: String(o.description || ''),
        })).filter((o) => o.id);
      } else if (backend === 'antigravity') {
        const mode = this.effectiveDriverMode('antigravity', driverMode || undefined);
        let cached;
        if (mode === 'background' && this.connector?.antigravityAcpAvailable?.()) {
          cached = this.connector.antigravityAcpCatalogCache || {};
          if (!cached?.catalog?.groups?.[0]?.models?.length) {
            const probed = await this.connector.probeAntigravityAcpCatalog?.().catch(() => null);
            if (probed?.catalog) cached = { catalog: probed.catalog, permissionCatalog: probed.permissionCatalog };
          }
        } else {
          cached = this.connector.antigravityCatalogCache || {};
        }
        out.models = catalogModels(cached.catalog);
        out.permissionModes = (cached.permissionCatalog?.options || []).map((o) => ({ id: String(o.value), label: String(o.name || o.value), description: String(o.description || '') }));
        if (!out.models.length) out.note = '还没读到反重力的模型列表，新会话会用反重力当前的设置。';
      } else if (backend === 'pi') {
        const cached = this.connector.piModelCache;
        const levels = effortOptions(Array.isArray(cached?.levels) ? cached.levels : cached?.levels?.levels);
        out.models = (cached?.catalog?.models || []).filter((m) => m?.provider && m?.id).map((m) => ({
          id: `${m.provider}/${m.id}`, label: String(m.name || `${m.provider} · ${m.id}`), efforts: m.reasoning === false ? [] : levels,
        }));
        if (!out.models.length) {
          // Opening the very first desktop picker must not depend on a phone or
          // an existing conversation having warmed the connector's model cache.
          const catalog = await this.rawCommand('pi.models.list', null, { backend });
          out.models = (catalog?.models || []).filter(model => model?.id).map(model => ({
            id: model.id, label: model.label || model.id, efforts: levels,
          }));
        }
        if (!out.models.length) out.note = 'Pi 没有返回可选模型，新会话将使用当前设置。';
      } else {
        out.supported = false;
        out.note = `${AGENT_NAMES[backend] || backend} 暂不支持在这里选模型和强度。`;
      }
    } catch (err) {
      out.error = err?.message || String(err);
    }
    return out;
  }

  /**
   * One member's model, effort and permission mode with the choices its agent
   * offers. Each model lists its own efforts, as in T3 Code's model picker.
   */
  // The agent a conversation belongs to. Right after a connector restart the
  // Antigravity / Pi / Hermes thread tables are still loading and
  // threadBackendId falls back to Codex; the stored history row (what the
  // conversation list shows) still knows the agent (user 2026-12-16).
  async threadBackend(threadId) {
    const known = this.connector?.threadBackendId?.(threadId) || '';
    if (known && known !== 'codex') return known;
    const history = this.connector?.directHistory;
    const key = this.connector?.config?.accountKey;
    if (history && key && threadId) {
      try {
        await history.ready;
        const row = history.threads?.get?.(threadId);
        const val = row ? decryptJson(key, { ...row, kind: 'history.thread', threadId: row.id }) : null;
        if (val?.backend) return String(val.backend);
      } catch {}
    }
    return known || 'codex';
  }

  // A read in that same window would reach a backend that has not started yet
  // and come back empty ("默认模型"), so wait until the connector has started
  // its agent syncs.
  async waitForBackend(backend, timeoutMs = this.backendReadyTimeoutMs ?? 30_000) {
    const connector = this.connector;
    if (!['antigravity', 'pi', 'hermes', 'dsh'].includes(backend) || !connector?.agentSyncsPending) return;
    const until = Date.now() + timeoutMs;
    while (connector.agentSyncsPending && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 200));
  }

  async readMemberSettings(threadId, { driverMode = '' } = {}) {
    if (!threadId) throw new Error('缺少会话');
    const backend = await this.threadBackend(threadId);
    await this.waitForBackend(backend);
    const pick = (s) => ({
      model: String(s?.model || ''),
      effort: String(s?.effort || s?.reasoningEffort || s?.thinkingLevel || ''),
      permissionMode: String(s?.permissionMode || ''),
    });
    const out = { threadId, backend, supported: true, current: pick({}), models: [], permissionModes: [], note: null, error: null };
    try {
      if (backend === 'codex') {
        Object.assign(out, this.codexDriverSettings(threadId));
        out.current = pick(await this.rawCommand('thread.settings.read', threadId, { backend }));
        out.models = await this.codexModels().catch(() => []);
        const defCodex = out.models.find((m) => m.isDefault) || out.models[0] || null;
        if (!out.current.model && defCodex) {
          out.current.effectiveModel = defCodex.id;
          out.current.effectiveModelLabel = defCodex.label;
        }
        out.permissionModes = CODEX_PERMISSION_MODES;
        out.note = '模型和强度从下一轮开始生效，运行中的这一轮不受影响。';
      } else if (backend === 'claude') {
        out.current = pick(this.connector.claudeSettingsResult?.(threadId));
        const list = this.connector.publishClaudeModelCatalog?.() || this.connector.claudeModels || [];
        const concrete = list.filter((m) => m?.value && m.value !== 'default').map((m) => ({
          id: String(m.value), label: String(m.label || m.value), efforts: effortOptions(m.efforts?.length ? m.efforts : CLAUDE_EFFORTS),
        }));
        const defEntry = list.find((m) => m?.value === 'default');
        const defDesc = String(defEntry?.description || defEntry?.label || '');
        const matchedDef = concrete.find((m) => defDesc && (defDesc.toLowerCase().includes(m.label.toLowerCase()) || defDesc.toLowerCase().includes(m.id.toLowerCase()))) || concrete[0] || null;
        const clMeta = this.connector.claudeThreads?.get?.(threadId) || {};
        const observedRaw = String(clMeta.observedModel || clMeta.lastModel || clMeta.model || '').trim();
        const matchedObserved = observedRaw ? concrete.find((m) => m.id === observedRaw || observedRaw.toLowerCase().includes(m.id.toLowerCase()) || observedRaw.toLowerCase().includes(m.label.toLowerCase())) : null;
        const resolved = matchedObserved || matchedDef;
        if ((!out.current.model || out.current.model === 'default') && resolved) {
          out.current.effectiveModel = resolved.id;
          out.current.effectiveModelLabel = resolved.label;
        }
        out.models = [
          { id: '', label: resolved ? `默认（${resolved.label}）` : '默认', effectiveLabel: resolved?.label || '', efforts: resolved?.efforts?.length ? resolved.efforts : effortOptions(CLAUDE_EFFORTS) },
          ...concrete,
        ];
        out.permissionModes = CLAUDE_PERMISSION_MODES;
        out.note = '电脑上在跑的会话会在 Claude 里同一会话切换；正在运行时模型和强度等这一轮结束再换。';
      } else if (backend === 'dsh' || backend === 'antigravity' || backend === 'hermes') {
        const readArgs = backend === 'antigravity'
          ? { backend, driverMode: this.effectiveDriverMode('antigravity', driverMode || undefined, threadId) }
          : { backend };
        const r = await this.rawCommand('thread.settings.read', threadId, readArgs);
        out.current = pick(r?.settings || r);
        out.models = catalogModels(r?.catalog);
        out.permissionModes = (r?.permissionCatalog?.options || r?.permissionCatalog?.presets || []).map((o) => ({
          id: String(o.value ?? o.id ?? o.name ?? ''), label: String(o.name || o.label || o.value || o.id || ''), description: String(o.description || ''),
        })).filter((o) => o.id);
        if (backend === 'antigravity' && !out.models.length) out.note = '还没读到反重力的模型列表，先在单会话里打开一次模型设置。';
        else if (backend === 'hermes') out.note = '模型和专家会诊从下一条消息起生效。';
        else out.note = backend === 'dsh' ? '模型和权限立即生效。' : null;
      } else if (backend === 'pi') {
        const r = await this.rawCommand('settings.get', threadId, { backend });
        const st = r?.status || {};
        out.current = { model: st.model?.provider ? `${st.model.provider}/${st.model.id}` : '', effort: String(st.thinkingLevel || ''), permissionMode: '' };
        const levels = effortOptions(Array.isArray(r?.thinkingLevels) ? r.thinkingLevels : r?.thinkingLevels?.levels);
        out.models = (r?.catalog?.models || []).filter((m) => m?.provider && m?.id).map((m) => ({
          id: `${m.provider}/${m.id}`, label: String(m.name || `${m.provider} · ${m.id}`), efforts: m.reasoning === false ? [] : levels,
        }));
      } else {
        out.supported = false;
        out.note = `${AGENT_NAMES[backend] || backend} 暂不支持在工作台里切换模型和强度。`;
      }
    } catch (err) {
      out.error = err?.message || String(err);
    }
    return out;
  }

  async applyMemberSettings(threadId, { model, effort, permissionMode, driverMode, executionMode } = {}) {
    if (!threadId) throw new Error('缺少会话');
    const backend = await this.threadBackend(threadId);
    await this.waitForBackend(backend);
    if (driverMode !== undefined) {
      if (backend !== 'codex' || model != null || effort != null || permissionMode != null) {
        throw new Error('请在 Codex 对话中单独更改运行方式');
      }
      return this.setCodexDriver(threadId, driverMode);
    }
    if (backend === 'hermes' && (effort || permissionMode)) throw new Error('Hermes 不支持在此设置思考强度或权限');
    const settings = {};
    if (model !== undefined && model !== null) settings.model = String(model);
    if (effort !== undefined && effort !== null) settings.effort = String(effort);
    if (permissionMode) settings.permissionMode = String(permissionMode);
    if (!Object.keys(settings).length) throw new Error('没有要修改的设置');
    const title = this.connector?.desktopTitles?.get?.(threadId) || undefined;
    const result = await this.rawCommand('settings.set', threadId, {
      backend, settings, ...(title ? { title } : {}),
      ...(['codex', 'claude', 'antigravity'].includes(backend) ? { driverMode: this.effectiveDriverMode(backend, executionMode, threadId) } : {}),
    });
    this.pushEvent('thread.settings', threadId, { settings: result || settings, source: 'workbench' });
    return { ok: true, backend, result, reason: result?.reason || result?.note || null };
  }

  dismissWorkbenchQuestions(threadId, rows) {
    if (!this.connector?.isBridgeOwnedThread?.(threadId) || !Array.isArray(rows) || !rows.length || rows.length > 8) {
      throw new Error('当前问题需要在原会话处理');
    }
    const callId = row => {
      try {
        const [tool, call, index] = JSON.parse(row.id);
        if (tool === 'request_user_input_async' && typeof call === 'string' && Number.isInteger(index)) return call;
      } catch { /* unsupported question ID */ }
      return null;
    };
    if (!rows.every(r => r && r.skip === true && typeof r.question === 'string' && callId(r) && callId(r) === callId(rows[0]))) {
      throw new Error('请选择同一组异步问题');
    }
    const hashes = rows.map(r => questionDigest(threadId, r));
    const skipped = rows.map(r => r.id);
    if (hashes.every(hash => this.dismissed.has(hash))) return { skipped, scope: 'workbench' };
    const waiting = this.waitingForThread(threadId);
    const group = waiting?.async ? waiting.questions.filter(r => callId(r) === callId(rows[0])) : [];
    if (group.length !== rows.length || group.some((r, i) => questionDigest(threadId, r) !== hashes[i])) {
      throw new Error('提问已更新，请查看当前卡片');
    }
    // Background tasks have no native Skip button. Dismiss only this workbench's
    // card, without creating a user turn or acknowledging another client.
    const next = [...this.dismissed, ...hashes].slice(-1024);
    if (this.dismissedFile) writeFileAtomic(this.dismissedFile, JSON.stringify(next));
    this.dismissed = new Set(next);
    this.pushEvent('question.updated', threadId, this.waitingForThread(threadId) || { threadId, cleared: true });
    this.pushEvent('threads.updated', threadId, {});
    return { skipped, scope: 'workbench' };
  }

  async replyClaudeNextStep(threadId, args) {
    const requestId = String(args.requestId || '');
    const itemId = String(args.itemId || '');
    const index = args.actionIndex;
    if (!threadId || !itemId || itemId.length > 512 || !Number.isInteger(index) || index < 0 || index >= 8 ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) {
      throw new Error('回答信息不完整，请刷新对话');
    }
    if (this.connector?.threadBackendId?.(threadId) !== 'claude') throw new Error('这张卡片不属于 Claude 对话');
    const key = JSON.stringify([threadId, itemId]);
    const existing = this._nextStepReplies.get(key);
    if (existing) {
      if (existing.requestId === requestId) return existing.promise;
      throw new Error('这张卡片的回答已提交，请等待同步');
    }
    const slot = { requestId, promise: null };
    this._nextStepReplies.set(key, slot);
    slot.promise = (async () => {
      let dispatched = false;
      try {
        const page = await this.readLocalItems(threadId, { limit: 1 });
        const card = (page.nextSteps || []).find(item => item.id === itemId);
        const choice = claudeNextStep(card)?.actions[index];
        const status = this.connector?.claudeThreadStatus?.(threadId) || this.liveStatuses.get(threadId)?.status || '';
        if (!card || !choice || choice.label !== args.choice || choice.message !== args.feedback ||
            /running|progress|waiting|approval/i.test(status) || page.question || page.approvals?.length) {
          throw new Error('提问已变化或会话正在运行，请刷新后重新选择');
        }
        dispatched = true;
        return await this.dispatchCommand({ action: 'turn.start', threadId, args: {
          backend: 'claude', requestId, text: choice.message.trim(), ...(args.title ? { title: args.title } : {}),
          ...(args.driverMode ? { driverMode: args.driverMode } : {}),
        } });
      } catch (error) {
        if (!dispatched || error?.delivery === 'not_sent') {
          this._nextStepReplies.delete(key);
          error.delivery = 'not_sent';
        }
        throw error;
      }
    })();
    return slot.promise;
  }

  async dispatchCommand({ action, threadId = null, args = {} }) {
    if (threadId && args.threadId && threadId !== args.threadId) throw new Error('会话编号不一致');
    threadId = threadId || args.threadId || null;
    if (action === 'workbench.queue.dismissUncertain') {
      return { ok: true, result: this.dismissUncertainNotice(threadId, args.id) };
    }
    if (action === 'workbench.claude.nextStep') return this.replyClaudeNextStep(threadId, args);
    if (action === 'workbench.question.dismiss') {
      return { ok: true, result: this.dismissWorkbenchQuestions(threadId, args.rows) };
    }
    if (!action || typeof action !== 'string') throw new Error('缺少操作类型');
    const backend = args.backend || (threadId ? this.connector?.threadBackendId?.(threadId) : null) || 'codex';
    const driverMode = this.effectiveDriverMode(backend, args.driverMode, threadId);
    const shouldMinimize = Boolean(this.prefs.autoMinimizeForeground && driverMode === 'foreground');
    const enrichedArgs = {
      ...args,
      ...(args.attachments?.length ? { attachments: this.workbenchAttachments(args.attachments) } : {}),
      ...(threadId ? { threadId } : {}),
      driverMode,
      ...(backend === 'claude' && ['turn.start', 'followup.enqueue'].includes(action) &&
        !['foreground', 'background'].includes(args.driverMode) ? { _inheritClaudeQueueDriver: true } : {}),
      ...(backend === 'antigravity' && ['turn.start', 'turn.steer', 'followup.enqueue'].includes(action) &&
        !['foreground', 'background'].includes(args.driverMode) ? { _inheritAntigravityQueueDriver: true } : {}),
      _workbench: true,
      _workbenchMinimize: shouldMinimize,
    };
    if (action === 'approval.resolve') {
      if (typeof this.connector.resolveApproval !== 'function') throw new Error('当前连接器不支持审批响应');
      const result = await this.connector.resolveApproval(enrichedArgs);
      if (result === false) throw Object.assign(new Error('这项请求已结束，或回答与当前问题不符。请刷新对话再查看。'), { delivery: 'not_sent' });
      return { ok: true, backend, driverMode, minimizedForeground: false, result: result ?? { resolved: true } };
    }
    if (action === 'desktop.open') {
      return this.openDesktopWindow({ backend, threadId, title: args.title || '' });
    }
    if (backend === 'codex' && driverMode === 'foreground' && action === 'turn.start' && threadId && args.text && this.connector.codexDesktopSteer && !args.attachments?.length) {
      const title = args.title || this.connector.desktopTitles?.get?.(threadId) || '';
      if (title && !this.connector.codexTitleShared?.(threadId, title)) {
        let steered;
        try {
          const steer = () => {
            if (this.effectiveDriverMode('codex', args.driverMode, threadId) === 'background') return { delivery: 'not_sent' };
            return this.connector.codexDesktopSteer.steer({
              threadId, title, text: String(args.text), mode: 'queue', minimizeAfter: shouldMinimize,
            });
          };
          steered = this.connector.withCodexDesktopWindowLock
            ? await this.connector.withCodexDesktopWindowLock(steer)
            : await steer();
        } catch (err) {
          this.connector?.log?.(err);
          throw new Error('电脑窗口未确认送达，请核对原会话');
        }
        if (steered?.delivery === 'confirmed') {
          return { ok: true, backend, driverMode: 'foreground', minimizedForeground: shouldMinimize, result: steered };
        }
        // The desktop may already contain a draft or a submitted message.
        // Only an explicit pre-send failure is eligible for another transport.
        if (steered?.delivery !== 'not_sent') throw new Error('电脑窗口未确认送达，请核对原会话');
      }
    }
    if (backend === 'codex' && driverMode === 'foreground' && threadId && this.effectiveDriverMode(backend, args.driverMode, threadId) === 'background') {
      return this.dispatchCommand({ action, threadId, args: { ...args, driverMode: 'background' } });
    }
    const payload = {
      action,
      threadId: threadId || enrichedArgs.threadId || null,
      requestId: args.requestId || crypto.randomUUID(),
      args: enrichedArgs,
    };
    const runner = typeof this.connector.command === 'function'
      ? (p, src) => this.connector.command(p, src)
      : (p, src) => this.connector.handleCommand(p, src);
    const usesCodexReceipts = backend === 'codex' && driverMode === 'background' && payload.threadId &&
      ['turn.start', 'turn.steer', 'followup.enqueue'].includes(action) && typeof this.connector.receiveCodexSend === 'function';
    const result = usesCodexReceipts
      ? await this.connector.receiveCodexSend(payload, 'desktop-workbench')
      : await runner(payload, 'desktop-workbench');
    if (['turn.start', 'turn.steer', 'followup.enqueue', 'thread.newWithTurn'].includes(action)) {
      const uncertain = result?.uncertain || result?.delivery === 'uncertain';
      if (uncertain || result?.delivery === 'not_sent' || (result?.accepted === false && !result?.queued)) {
        const error = new Error(result.reason || result.item?.reason || (uncertain ? '送达未确认，请核对目标会话' : '智能体未接受指令'));
        if (!uncertain && (result.delivery === 'not_sent' || (result.failed && result.item?.delivery === 'not_sent'))) {
          error.delivery = 'not_sent';
          error.code = result.code || result.item?.code;
        }
        throw error;
      }
    }
    const response = { ok: true, backend, driverMode, minimizedForeground: shouldMinimize, result };
    if (action === 'thread.newWithTurn' && backend === 'codex' && ['foreground', 'background'].includes(args.driverMode)) {
      const id = result?.threadId || result?.thread?.id || result?.id;
      if (id) {
        try { this.setCodexDriver(id, driverMode); }
        catch (err) {
          // Creation succeeded. Never signal a failed send that could be retried.
          this.connector?.log?.(err);
          response.driverModeWarning = '已创建对话，但未能保存运行方式，请在下次发送前重新选择。';
        }
      }
    }
    return response;
  }

  // ---- Task Groups (Cross-Agent Collaboration) ----
  createGroup({ name, goal = '', brief = '', members = [], kind = 'group', mode = null, supervisorId = null }, setup = null) {
    const cleanName = String(name || '').trim() || '未命名任务群组';
    const now = Date.now();
    const group = {
      id: setup?.id || `grp-${crypto.randomUUID().slice(0, 8)}`,
      ...(setup ? { docRoot: setup.root, docFolder: setup.folder, setupRoles: setup.roles, docWritten: true, creationPlanId: setup.planId } : {}),
      kind: kind === 'compare' ? 'compare' : 'group',
      name: cleanName.slice(0, 60),
      goal: String(goal || '').trim().slice(0, 300),
      brief: String(brief || '').trim().slice(0, 4000),
      decisions: [],
      members: this.normalizeMembers(members),
      // 协作方式：free 自由协作 / supervisor 主管派活 / pipeline 接力流水线 / parallel 并行对比.
      mode: GROUP_MODES.includes(mode) ? mode : (kind === 'compare' ? 'parallel' : 'free'),
      supervisorId: null,
      pipelineOrder: [],
      relays: [],
      log: [{ id: `log-${now}`, at: now, kind: 'system', text: `创建了${kind === 'compare' ? '双智能体对比组' : '跨智能体任务群组'}「${cleanName}」` }],
      createdAt: now,
      updatedAt: now,
    };
    const ids = group.members.map((m) => m.threadId);
    group.supervisorId = ids.includes(supervisorId) ? supervisorId : (group.mode === 'supervisor' ? ids[0] || null : null);
    group.pipelineOrder = ids;
    this.groups.unshift(group);
    try { this.saveGroups({ required: Boolean(setup) }); }
    catch (err) { this.groups.splice(this.groups.indexOf(group), 1); throw err; }
    this.pushEvent('group.updated', null, { action: 'created', group });
    this.writeCollabDoc(group).catch((err) => this.connector?.log?.(err));
    return group;
  }

  /** Members as given; what a caller leaves out (职责, 颜色, 驱动方式) is kept from `previous`. */
  normalizeMembers(members, previous = [], { migrating = false, shared = [], reserved = [] } = {}) {
    const before = new Map((Array.isArray(previous) ? previous : []).map((m) => [m.threadId, m]));
    const seen = new Set();
    const out = [];
    for (const m of Array.isArray(members) ? members : []) {
      const threadId = String(m?.threadId || '').trim();
      if (!threadId || seen.has(threadId)) continue;
      seen.add(threadId);
      const old = before.get(threadId) || {};
      const backend = String(m?.backend || old.backend || this.connector?.threadBackendId?.(threadId) || 'codex');
      const driverMode = m?.driverMode !== undefined ? m.driverMode : old.driverMode;
      out.push({
        threadId,
        backend,
        name: m?.name === undefined ? old.name : m.name,
        role: String(m?.role || old.role || '协作成员').trim().slice(0, 24) || '协作成员',
        roleNote: String(m?.roleNote !== undefined ? m.roleNote || '' : old.roleNote || '').trim().slice(0, 160),
        scope: String(m?.scope !== undefined ? m.scope || '' : old.scope || '').trim().slice(0, 300),
        color: String(m?.color || old.color || ROLE_PRESETS[out.length % ROLE_PRESETS.length].color),
        driverMode: driverMode === 'foreground' || driverMode === 'background' ? driverMode : 'auto',
        addedAt: Number(m?.addedAt || old.addedAt) || Date.now(),
      });
    }
    const used = new Set(reserved);
    const roles = new Map();
    for (const m of out) {
      const role = nameKey(m.role);
      roles.set(role, (roles.get(role) || 0) + 1);
      if (m.name == null) continue;
      const name = String(m.name).trim();
      if (!name || name.length > 24 || used.has(nameKey(name))) {
        if (migrating) { m.name = undefined; continue; }
        throw new Error(!name ? '请填写成员名称' : name.length > 24 ? '成员名称最多 24 个字' : `成员名称「${name}」已被使用`);
      }
      m.name = name;
      used.add(nameKey(name));
    }
    for (const m of out) {
      if (!m.name) {
        const base = roles.get(nameKey(m.role)) === 1 ? m.role : AGENT_NAMES[m.backend] || '成员';
        m.name = uniqueMemberName(base, used);
        used.add(nameKey(m.name));
      }
      const legacy = migrating && safeLegacyNote(m.role);
      const oldFile = before.get(m.threadId)?.noteFile;
      m.noteFile = oldFile || (legacy && !shared.some(f => nameKey(f) === nameKey(legacy))
        ? legacy : noteFileFor(m.name, m.threadId));
    }
    return out;
  }

  updateMember(groupId, threadId, patch = {}) {
    const group = this.groups.find((g) => g.id === groupId);
    if (!group) throw new Error('找不到该任务群组');
    if (!group.members.some((m) => m.threadId === threadId)) throw new Error('这个会话不在群组里');
    const { threadId: _ignored, backend: _backend, ...rest } = patch || {};
    group.members = this.normalizeMembers(group.members.map((m) => (m.threadId === threadId ? { ...m, ...rest } : m)), group.members, { reserved: this.pendingMemberNames.get(groupId) });
    group.updatedAt = Date.now();
    this.saveGroups();
    this.pushEvent('group.updated', null, { action: 'updated', group });
    this.writeCollabDoc(group).catch((err) => this.connector?.log?.(err));
    return group;
  }

  async addExistingMember(groupId, options, { claudeEnabled = true } = {}) {
    const threadId = String(options?.threadId || '').trim();
    if (!threadId) throw new Error('请选择要加入的对话');
    const threads = await this.readLocalThreads({ includeArchived: true, threadIds: new Set([threadId]) });
    // Read the group after the asynchronous lookup so simultaneous additions compose.
    const group = this.groups.find(g => g.id === groupId);
    if (!group) throw new Error('找不到该任务群组');
    const existing = group.members.find(m => m.threadId === threadId);
    const thread = threads.find(t => t.id === threadId);
    if (!claudeEnabled && (thread?.backend === 'claude' || group.members.some(m => m.backend === 'claude'))) {
      throw new Error('请先在手机端开启 Claude 远程控制');
    }
    if (existing) return { group, threadId };
    if (!thread || thread.archived) throw new Error('这个对话已归档或找不到，请重新选择');

    const { name, role, roleNote, scope, driverMode } = options;
    const incoming = { threadId, backend: thread.backend, name, role, roleNote, scope, driverMode };
    const member = this.normalizeMembers([...group.members, incoming], group.members, {
      reserved: this.pendingMemberNames.get(groupId),
    }).at(-1);
    const now = Date.now();
    const logEntry = { id: `log-${crypto.randomUUID().slice(0, 8)}`, at: now, kind: 'system', text: `已有对话以「${member.name}」加入群组` };
    const next = { ...group, members: [...group.members, member], updatedAt: now, log: [...(group.log || []), logEntry].slice(-120) };
    if (group.mode === 'supervisor' && !group.supervisorId) next.supervisorId = threadId;
    if (group.mode === 'pipeline') next.pipelineOrder = [...new Set([...(group.pipelineOrder || []), threadId])];
    if (group.setupRoles?.some(r => !r.threadId && memberLabel(r) === member.name)) {
      next.setupRoles = group.setupRoles.map(r => !r.threadId && memberLabel(r) === member.name ? { ...r, threadId } : r);
    }
    this.saveGroups({ required: true, source: this.groups.map(g => g === group ? next : g) });
    Object.assign(group, next);
    this.pushEvent('group.updated', null, { action: 'updated', group });
    this.writeCollabDoc(group).catch(err => this.connector?.log?.(err));
    return { group, threadId };
  }

  /** Start a new conversation with the given agent, model and effort and add it to the group (T3-style per-thread settings). */
  async addNewMember(groupId, options = {}) {
    const group = this.groups.find(g => g.id === groupId);
    if (!group) throw new Error('找不到该任务群组');
    const reserved = this.pendingMemberNames.get(groupId) || new Set();
    const pendingId = crypto.randomUUID();
    const draft = this.normalizeMembers([...group.members, { ...options, threadId: pendingId }], group.members, { reserved }).at(-1);
    const key = nameKey(draft.name);
    reserved.add(key);
    this.pendingMemberNames.set(groupId, reserved);
    try {
      return await this.startGroupMember(group, draft, options);
    } finally {
      reserved.delete(key);
      if (!reserved.size) this.pendingMemberNames.delete(groupId);
    }
  }

  async startGroupMember(group, draft, { backend = 'codex', cwd = '', model = '', effort = '', permissionMode = '', driverMode = 'auto', roleNote = '', scope = '', text = '' }) {
    const roleName = draft.role;
    const plannedRole = group.setupRoles?.find(m => !m.threadId && memberLabel(m) === draft.name);
    // 并行协作: the new member's first message already says what it owns and where the document is.
    let teamworkLine = '';
    if (group.mode === 'teamwork' || group.setupRoles) {
      const where = cwd && fs.existsSync(cwd) && !(await this.collabRoot(group)) ? { root: repoRoot(cwd) } : null;
      if (where) group.docRoot = where.root;
      const dir = await this.ensureCollabDir(group).catch(() => null);
      if (dir) teamworkLine = this.teamworkNoteFor(group, dir, draft) + '\n\n';
    }
    // The opening's first line names the conversation: keep the role's own words first.
    const opening = (String(text || '').trim() || [
      `你以「${draft.name}」加入跨智能体协作群组「${group.name}」，担任「${roleName}」${roleNote ? `，职责：${roleNote}` : ''}。`,
      group.goal ? `群组目标：${group.goal}` : '',
      group.brief ? `共享简报：\n${trimText(group.brief, 2400)}` : '',
      '先简单确认你理解的任务和你接下来会怎么做，等待进一步指令。',
    ].filter(Boolean).join('\n')) + (teamworkLine ? `\n\n${teamworkLine.trim()}` : '');
    const mode = driverMode === 'foreground' || driverMode === 'background' ? driverMode : undefined;
    const create = () => this.dispatchCommand({
      action: 'thread.newWithTurn',
      args: {
        backend, cwd: cwd || this.connector?.config?.workspace || '', text: opening, driverMode: mode,
        ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(permissionMode ? { permissionMode, mode: permissionMode } : {}),
      },
    });
    const foreground = this.isForegroundMember({ backend, driverMode });
    const res = foreground ? await this.foregroundSerial(create) : await create();
    const threadId = res?.result?.threadId || res?.result?.thread?.id || res?.result?.id || '';
    if (!threadId) throw new Error(`${AGENT_NAMES[backend] || backend} 没有返回新会话，可能还在电脑上创建，请稍后在列表里把它拉进群`);
    if (group.members.some(m => m.threadId === threadId)) throw new Error('智能体返回了已在群内的会话，未重复添加');
    if (!this.groups.includes(group)) throw new Error('群组已移除，新开的会话可在列表中找到');
    if (plannedRole) plannedRole.threadId = threadId;
    group.members.push({ ...draft, threadId });
    this.writeCollabDoc(group).catch(() => {});
    this.appendGroupLog(group, { kind: 'system', text: `新建了 ${draft.name}（${roleName} · ${AGENT_NAMES[backend] || backend}${model ? ` · ${model}` : ''}${effort ? ` · ${EFFORT_LABELS[effort] || effort}` : ''}）并拉进群` });
    return { group, threadId };
  }

  // Apply a field edit to the current group. Older clients can still send a complete list.
  editedRelays(group, change) {
    const rules = group.relays || [];
    if (change.action === 'delete') return rules.filter(rule => rule.id !== change.id);
    if (change.action === 'set') {
      if (!rules.some(rule => rule.id === change.id)) throw new Error('这条接力规则已删除');
      return rules.map(rule => rule.id === change.id ? { ...rule, enabled: change.enabled === true } : rule);
    }
    const rule = change.rule;
    if (change.action !== 'add' || !rule?.id) throw new Error('无效的接力规则操作');
    if (!group.members.some(m => m.threadId === rule.fromThreadId) || !group.members.some(m => m.threadId === rule.toThreadId)
        || rule.fromThreadId === rule.toThreadId) throw new Error('接力成员已变更，请重新选择');
    return rules.some(entry => entry.id === rule.id) ? rules : [...rules, rule];
  }

  editedDecisions(group, change) {
    const list = [...(group.decisions || [])];
    const value = String(change.value || '').trim();
    if (!value) throw new Error('群决定不能为空');
    if (change.action === 'add') {
      if (list.includes(value)) return list;
      if (list.length >= 20) throw new Error('群决定最多保留 20 条，请先移除旧决定');
      return [...list, value];
    }
    if (change.action !== 'delete') throw new Error('无效的群决定操作');
    const index = list[change.index] === value ? change.index : list.indexOf(value);
    if (index >= 0) list.splice(index, 1);
    return list;
  }

  groupDocFolder(group) {
    return group.docFolder || `${slugName(group.name)}-${String(group.id).replace(/^grp-/, '')}`;
  }

  updateGroup(id, patch = {}) {
    const stored = this.groups.find((g) => g.id === id);
    if (!stored) throw new Error('找不到该任务群组');
    const group = { ...stored };
    if (patch.mode !== undefined && patch.mode !== (group.mode || (group.kind === 'compare' ? 'parallel' : 'free'))) throw new Error('建群后协作方式已固定');
    const listOnly = Object.keys(patch).every(key => ['pinned', 'archived', 'name'].includes(key));
    for (const field of ['pinned', 'archived']) {
      if (!Object.hasOwn(patch, field)) continue;
      if (typeof patch[field] !== 'boolean') throw new Error('群组状态无效');
      group[field] = patch[field];
    }
    const previousSupervisor = group.supervisorId;
    const decisions = patch.decisionChange ? this.editedDecisions(group, patch.decisionChange) : patch.decisions;
    const relays = patch.relayChange ? this.editedRelays(group, patch.relayChange) : patch.relays;
    const members = Array.isArray(patch.members) ? this.normalizeMembers(patch.members, group.members, { reserved: this.pendingMemberNames.get(id) }) : null;
    if (patch.name !== undefined) {
      if (listOnly && (typeof patch.name !== 'string' || !patch.name.trim() || patch.name.trim().length > 60)) throw new Error('群名称请填写 1 至 60 个字符');
      const name = String(patch.name || '').trim().slice(0, 60);
      if (name && name !== group.name) {
        group.docFolder = this.groupDocFolder(group);
        group.name = name;
      }
    }
    if (patch.goal !== undefined) group.goal = String(patch.goal || '').trim().slice(0, 300);
    if (patch.brief !== undefined) group.brief = String(patch.brief || '').trim().slice(0, 4000);
    if (Array.isArray(decisions)) group.decisions = decisions.map((d) => String(d || '').trim()).filter(Boolean).slice(0, 20);
    if (members) group.members = members;
    if (Array.isArray(relays)) {
      // Relays only ever prepare a card the user confirms: no unattended sends
      // between agents (the workbench's compliance rule).
      group.relays = relays.filter((r) => r?.fromThreadId && r?.toThreadId && r.fromThreadId !== r.toThreadId).map((r) => ({
        id: String(r.id || `rly-${crypto.randomUUID().slice(0, 6)}`),
        fromThreadId: String(r.fromThreadId),
        toThreadId: String(r.toThreadId),
        promptTemplate: String(r.promptTemplate || '').trim().slice(0, 500),
        enabled: r.enabled !== false,
      }));
    }
    // Rules and cards that point at a member who left the group go with them.
    const memberIds = new Set(group.members.map((m) => m.threadId));
    group.relays = (group.relays || []).filter((r) => memberIds.has(r.fromThreadId) && memberIds.has(r.toThreadId));
    if (patch.kind === 'group' || patch.kind === 'compare') group.kind = patch.kind;
    if (patch.supervisorId !== undefined) group.supervisorId = memberIds.has(patch.supervisorId) ? patch.supervisorId : null;
    if (Array.isArray(patch.pipelineOrder)) group.pipelineOrder = patch.pipelineOrder.filter((id) => memberIds.has(id));
    if (!group.mode) group.mode = 'free';
    if (group.supervisorId && !memberIds.has(group.supervisorId)) group.supervisorId = group.members[0]?.threadId || null;
    if (previousSupervisor !== group.supervisorId) {
      group.pendingRelays = (group.pendingRelays || []).filter(card => card.type !== 'dispatch' && card.type !== 'report');
    }
    if (Array.isArray(patch.members)) {
      group.pendingRelays = (group.pendingRelays || []).flatMap(card => {
        if (card.type === 'dispatch') {
          const items = card.items.filter(item => !item.toThreadId || memberIds.has(item.toThreadId));
          return memberIds.has(card.fromThreadId) && items.length ? [{ ...card, items }] : [];
        }
        if (card.type === 'report') {
          const items = card.items.filter(item => memberIds.has(item.fromThreadId));
          return memberIds.has(card.toThreadId) && items.length ? [{ ...card, items }] : [];
        }
        return memberIds.has(card.fromThreadId) && memberIds.has(card.toThreadId) ? [card] : [];
      });
    }
    if (patch.clearConflicts) group.conflicts = [];
    if (!listOnly) group.updatedAt = Date.now();
    this.saveGroups({ required: true, source: this.groups.map(g => g === stored ? group : g) });
    const renamed = stored.name !== group.name;
    Object.assign(stored, group);
    if (previousSupervisor !== stored.supervisorId) this.rounds.delete(stored.id);
    if (members) {
      for (const [source, pending] of this.pendingSummaries) {
        if (pending.groupId === stored.id && (!memberIds.has(source) || !memberIds.has(pending.toThreadId))) {
          this.pendingSummaries.delete(source);
        }
      }
      const round = this.rounds.get(stored.id);
      if (round) {
        for (const id of round.replies.keys()) if (!memberIds.has(id)) round.replies.delete(id);
        const removed = [...round.outstanding].filter(id => !memberIds.has(id));
        for (const id of removed) round.outstanding.delete(id);
        if (removed.length && !round.outstanding.size) this.finishSupervisorReport(stored, round);
      }
    }
    this.pushEvent('group.updated', null, { action: 'updated', group: stored });
    if (!listOnly || renamed) this.writeCollabDoc(stored).catch((err) => this.connector?.log?.(err));
    return stored;
  }

  deleteGroup(id) {
    const remaining = this.groups.filter(g => g.id !== id);
    if (remaining.length === this.groups.length) throw new Error('找不到该任务群组');
    this.saveGroups({ required: true, source: remaining });
    this.groups = remaining;
    this.rounds.delete(id);
    for (const [source, pending] of this.pendingSummaries) {
      if (pending.groupId === id) this.pendingSummaries.delete(source);
    }
    this.pushEvent('group.updated', null, { action: 'deleted', groupId: id });
    return { deleted: true, id };
  }

  appendGroupLog(group, entry) {
    group.log = [...(group.log || []), { id: `log-${crypto.randomUUID().slice(0, 8)}`, at: Date.now(), ...entry }].slice(-120);
    group.updatedAt = Date.now();
    this.saveGroups();
    this.pushEvent('group.updated', null, { action: 'log', groupId: group.id, entry: group.log[group.log.length - 1] });
    return group.log[group.log.length - 1];
  }

  async groupTimeline(id, { limitPerMember = 40, detail = true, beforeByThread = null } = {}) {
    const stored = this.groups.find((g) => g.id === id);
    if (!stored) throw new Error('找不到该任务群组');
    const group = { ...stored, members: stored.members.map(member => ({ ...member })) };
    const limit = Math.max(20, Math.min(300, Number(limitPerMember) || 40));
    const historyPage = beforeByThread !== null;
    if (historyPage && (!beforeByThread || typeof beforeByThread !== 'object' || Array.isArray(beforeByThread))) throw new Error('历史分页参数无效');
    const members = historyPage ? group.members.filter(member => Object.hasOwn(beforeByThread, member.threadId)) : group.members;
    if (historyPage && (Object.keys(beforeByThread).length !== members.length || members.some(member => !Number.isFinite(beforeByThread[member.threadId])))) throw new Error('历史分页参数无效');
    const threadIds = new Set(members.map(member => member.threadId));
    const entries = [];
    const memberStates = [];
    const [metadata, pages] = await Promise.all([
      this.readLocalThreads({ includeArchived: true, threadIds }),
      Promise.all(members.map(async member => {
        if (!historyPage) await this.syncLocalThread(member.threadId, false);
        return this.readLocalItems(member.threadId, { limit, before: historyPage ? beforeByThread[member.threadId] : null });
      })),
    ]);
    const allThreads = new Map(metadata.map(thread => [thread.id, thread]));
    for (const [index, member] of members.entries()) {
      const meta = allThreads.get(member.threadId);
      // Items are read in turn order (each is a page of `limit` messages);
      // the timeline asks for a larger `limit` to page further back.
      const loaded = pages[index];
      memberStates.push(historyPage ? {
        threadId: member.threadId, hasMore: Boolean(loaded.hasMore), oldestOrder: loaded.oldestOrder, latestOrder: loaded.latestOrder,
      } : {
        ...member,
        title: meta?.title || '未命名会话',
        cwd: meta?.cwd || '',
        model: meta?.model || '',
        status: this.liveStatuses.get(member.threadId)?.status || meta?.status || 'idle',
        stream: loaded.stream,
        approvals: loaded.approvals,
        question: loaded.question,
        followups: loaded.followups || [],
        taskList: loaded.taskList || null,
        ...(detail ? { nextSteps: loaded.nextSteps || [] } : {}),
        hasMore: Boolean(loaded.hasMore),
        oldestOrder: loaded.oldestOrder,
        latestOrder: loaded.latestOrder,
      });
      // An item without its own time takes the one before it, so it does not
      // jump to the very top of the merged timeline.
      let lastAt = Number(meta?.createdAt) || 0;
      const items = [...loaded.items];
      if (detail && !historyPage) for (const card of loaded.nextSteps || []) {
        if (!items.some(item => item.id === card.id)) items.push(card);
      }
      items.sort((a, b) => a.order - b.order);
      for (const item of items) {
        const at = Number(item.createdAt) || lastAt;
        lastAt = at;
        const taskList = detail && isTaskListItem(item);
        const nextStep = detail && item.type === 'claudeWrapUp' && (item.nextStep || item.text);
        const activity = detail ? groupActivityItem(item, meta?.backend || member.backend) : null;
        if (!taskList && !nextStep && !activity && !['userMessage', 'agentMessage'].includes(item.type)) continue;
        if (!taskList && !nextStep && !activity && !item.text && !item.images?.length && !item.imageRefs?.length) continue;
        entries.push({
          id: `${member.threadId}:${item.id}`,
          ...(item.type === 'userMessage' ? {
            requestId: item.raw?.requestId || null,
            textHash: groupMessageHash(item.text || ''),
          } : {}),
          kind: taskList ? 'taskList' : nextStep ? 'nextStep' : activity ? 'activity' : item.type === 'userMessage' ? 'user' : 'agent',
          ...(taskList || activity ? { item: activity || item } : nextStep ? { item: {
            id: item.id, order: item.order, type: item.type, status: item.status,
            createdAt: item.createdAt, text: item.text, nextStep: item.nextStep,
          } } : {}),
          at,
          order: item.order || 0,
          threadId: member.threadId,
          backend: member.backend,
          name: memberLabel(member),
          role: member.role,
          color: member.color,
          title: meta?.title || '',
          text: activity ? '' : item.text,
          images: activity ? [] : item.images || [],
          imageRefs: activity ? [] : item.imageRefs || [],
        });
      }
    }
    for (const log of historyPage ? [] : group.log || []) {
      entries.push({ ...log, kind: log.kind || 'system', at: log.at || 0 });
    }
    entries.sort((a, b) => (a.at - b.at) || ((a.order || 0) - (b.order || 0)));
    const round = this.rounds.get(id);
    return {
      ...(historyPage ? {} : { group, transfers: [...this.activeTransfers.values()].filter(t => t.groupId === id), transferSeq: this.seq, transferAt: Date.now(), round: round ? { round: round.round, waiting: [...round.outstanding] } : null }),
      members: memberStates, entries, limitPerMember: limit, hasMore: memberStates.some((m) => m.hasMore), historyPage,
    };
  }

  /** What a handoff carries besides the chosen reply: earlier turns, folder and files changed in the last turn. */
  async handoffContext(threadId) {
    if (!threadId) return { earlier: [], cwd: '', files: [], ops: null };
    const meta = (await this.readLocalThreads({ includeArchived: true })).find((t) => t.id === threadId);
    const { items } = await this.readLocalItems(threadId, { limit: 120 });
    const ops = turnOps(items);
    const talk = items.filter((it) => (it.type === 'userMessage' || it.type === 'agentMessage') && it.text.trim());
    return {
      earlier: talk.slice(-7, -1).map((it) => ({ role: it.type === 'userMessage' ? 'user' : 'assistant', text: it.text })),
      cwd: meta?.cwd || '',
      title: meta?.title || '',
      files: ops.files,
      ops,
    };
  }

  /** Each other member's latest finished reply and what it did, for 「附带群上下文」 in free mode. */
  async groupContextFor(group, targetThreadId, budget = 6000, sources = []) {
    const parts = [];
    let left = budget;
    for (const m of group.members) {
      if (m.threadId === targetThreadId || left < 300) continue;
      const { items } = await this.readLocalItems(m.threadId, { limit: 60 }).catch(() => ({ items: [] }));
      const last = [...items].reverse().find((it) => it.type === 'agentMessage' && it.text.trim());
      if (!last) continue;
      const ops = turnOps(items);
      const opsLine = [
        ops.files.length ? `改动 ${ops.files.length} 个文件（${ops.files.slice(0, 4).join('、')}${ops.files.length > 4 ? ' 等' : ''}）` : '',
        ops.commands.length ? `运行 ${ops.commandCount} 条命令${ops.failedCount ? `，${ops.failedCount} 条失败` : ''}` : '',
      ].filter(Boolean).join('；');
      const piece = `@${memberLabel(m)}（${AGENT_NAMES[m.backend] || m.backend}）：${trimText(last.text, Math.min(1500, left - 100))}${opsLine ? `\n（${opsLine}）` : ''}`;
      left -= piece.length;
      parts.push(piece);
      sources.push(m.threadId);
    }
    return parts.length ? `【群里其他成员的最新进展（供参考）】\n${parts.join('\n\n')}` : '';
  }

  desktopHistoryMessage(value) {
    if (value.type !== 'userMessage' || typeof value.text !== 'string') return value;
    // Older workbenches supplied "wb-UUID", which Codex recorded as a literal footer.
    const oldFooter = /\n+\[KH_LINK_REQUEST_ID:(wb-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\]\s*$/i.exec(value.text);
    if (oldFooter) value = { ...value, text: value.text.slice(0, oldFooter.index), requestId: oldFooter[1] };
    else {
      const id = requestMarkerId(value.text);
      const clean = id && stripRequestMarker(value.text);
      if (id && clean !== value.text.trim()) value = { ...value, text: clean, requestId: id };
    }
    if (!value.text.includes('[附件「') || !this.configDir) return value;
    const root = path.resolve(this.configDir, 'workbench-attachments');
    const refs = [];
    const text = value.text.replace(/^\[附件「([^\r\n」]+)」已保存在：([^\r\n]+)\]\s*$/gm, (note, name, file) => {
      if (!/\.(png|jpe?g|gif|webp|bmp)$/i.test(name) || !path.isAbsolute(file)) return note;
      const rel = path.relative(root, file).split(path.sep).join('/');
      if (!/^\d{4}-\d\d-\d\d\/[a-f0-9]{8}-[^\\/]+$/i.test(rel) || path.basename(file).slice(9) !== name) return note;
      refs.push({ ref: 'wb-upload:' + rel });
      return '';
    }).trim();
    return refs.length ? { ...value, text, imageRefs: [...(value.imageRefs || []), ...refs] } : value;
  }

  workbenchAttachments(items) {
    const root = path.resolve(this.configDir, 'workbench-attachments');
    const outside = rel => !rel || path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep);
    return items.map(item => {
      if (!item?.path || outside(path.relative(root, path.resolve(item.path)))) throw new Error('请重新添加此附件');
      const file = fs.realpathSync(item.path);
      if (outside(path.relative(fs.realpathSync(root), file))) throw new Error('附件不在工作台目录内');
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > MAX_ATTACHMENT_BYTES) throw new Error('附件不存在或超过 20 MB');
      return { path: file, name: item.name || path.basename(file), size: stat.size, mimeType: item.mimeType || null };
    });
  }

  async saveAttachment({ name = '', dataUrl = '' } = {}) {
    if (!this.configDir) throw new Error('没有可用的保存目录');
    const match = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(String(dataUrl || ''));
    if (!match) throw new Error('附件格式不对');
    const bytes = match[2] ? Buffer.from(match[3], 'base64') : Buffer.from(decodeURIComponent(match[3]), 'utf8');
    if (!bytes.length) throw new Error('附件是空的');
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error('附件超过 20 MB');
    const mimeType = detectImageMime(bytes) || match[1] || 'application/octet-stream';
    const safe = String(name || 'attachment').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(-80) || 'attachment';
    const dir = path.join(this.configDir, 'workbench-attachments', new Date().toISOString().slice(0, 10));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${crypto.randomUUID().slice(0, 8)}-${safe}`);
    fs.writeFileSync(file, bytes);
    return { path: file, name: safe, size: bytes.length, mimeType, kind: /^image\//.test(mimeType) ? 'image' : 'file' };
  }

  async withGroupTransfer(group, sources, target, send) {
    // Emit when dispatch actually starts (foreground targets can wait in a queue).
    const transfers = [];
    for (const fromThreadId of new Set(sources)) {
      if (fromThreadId === target || (fromThreadId && !group.members.some(m => m.threadId === fromThreadId))) continue;
      const transfer = { id: crypto.randomUUID(), groupId: group.id, fromThreadId, toThreadId: target };
      transfers.push(transfer);
      this.activeTransfers.set(transfer.id, transfer);
      this.pushEvent('group.communication', target, { ...transfer, phase: 'start' });
    }
    let ok = false;
    try {
      const response = await send();
      ok = !response?.result?.uncertain && (response?.result?.accepted !== false || Boolean(response?.result?.queued));
      return response;
    } finally {
      for (const transfer of transfers) {
        this.activeTransfers.delete(transfer.id);
        this.pushEvent('group.communication', target, { ...transfer, phase: ok ? 'finish' : 'failed' });
      }
    }
  }

  async sendToGroup(id, { targetThreadIds = [], text = '', includeBrief = false, handoffFrom = null, attachments = [], includeContext = false }) {
    const group = this.groups.find((g) => g.id === id);
    if (!group) throw new Error('找不到该任务群组');
    const requested = Array.isArray(targetThreadIds) ? [...new Set(targetThreadIds)] : [];
    const recipients = new Map(group.members.map(m => [m.threadId, m]));
    if (requested.some(tid => !recipients.has(tid))) throw new Error('所选成员已变更，本次未派发。请重新选择成员。');
    let targets = requested.length ? requested : [...recipients.keys()];
    if (!targets.length) throw new Error('群组内没有可发送的目标成员');

    const bodyText = String(text || '').trim();
    if (!bodyText && !handoffFrom && !attachments.length) throw new Error('消息内容不能为空');
    const sourceMember = handoffFrom?.threadId && group.members.find(m => m.threadId === handoffFrom.threadId);
    const context = handoffFrom?.threadId ? await this.handoffContext(handoffFrom.threadId).catch(() => null) : null;
    const allThreads = handoffFrom ? new Map((await this.readLocalThreads({ includeArchived: true })).map((t) => [t.id, t])) : null;

    // A message to "everyone" goes where the group's mode says: the
    // supervisor (with the team roster and how to hand out work), or the
    // first member of the pipeline.
    let modeText = null;
    let logKind = null;
    const routed = !handoffFrom && !requested.length;
    if (routed && group.mode === 'supervisor') {
      if (!recipients.has(group.supervisorId)) throw new Error('请先在群组设置中指定主管，本次未派发');
      targets = [group.supervisorId];
      modeText = await this.supervisorPrompt(group, bodyText, includeBrief);
      if (!this.rounds.has(group.id)) this.rounds.set(group.id, { round: 0, outstanding: new Set(), replies: new Map() });
      logKind = 'supervisor';
    } else if (routed && group.mode === 'pipeline') {
      targets = [this.pipelineOrder(group)[0]];
      logKind = 'pipeline';
    } else if (routed && group.mode === 'teamwork') {
      // 并行协作: you hand each member its own task; nothing goes to everyone at once.
      throw new Error('并行协作要先选择发给哪位成员');
    }
    // 并行协作: one short line (not the document itself) on where the shared
    // document is, what this member owns and where to leave notes for others.
    const teamworkNote = group.mode === 'teamwork' && !handoffFrom ? await this.teamworkNotes(group, targets).catch(() => new Map()) : new Map();

    // 附带群上下文: each target also gets the other members' latest results
    // (their replies and what they did, within a budget), never raw reasoning.
    const contexts = new Map();
    const contextSources = new Map();
    if (includeContext && !handoffFrom && modeText == null) {
      for (const tid of targets) {
        const sources = [];
        contexts.set(tid, await this.groupContextFor(group, tid, 6000, sources).catch(() => ''));
        if (contexts.get(tid)) contextSources.set(tid, sources);
      }
    }

    const textFor = (tid) => {
      const note = teamworkNote.get(tid);
      return note ? `${note}\n\n${textForBody(tid)}` : textForBody(tid);
    };
    const textForBody = (tid) => {
      const ctx = contexts.get(tid);
      if (ctx) {
        const own = includeBrief && group.brief ? `【群组「${group.name}」共享简报】\n${group.brief}\n\n${bodyText}` : bodyText;
        return `${ctx}\n\n【本次指令】\n${own}`;
      }
      const base = modeText != null ? modeText : handoffFrom
        ? buildHandoffPrompt({
            fromRole: memberLabel(sourceMember || handoffFrom),
            fromBackend: handoffFrom.backend,
            fromTitle: handoffFrom.title || context?.title || '',
            text: handoffFrom.text,
            brief: includeBrief ? group.brief : '',
            instruction: bodyText,
            groupName: group.name,
            earlier: context?.earlier || [],
            fromCwd: context?.cwd || '',
            targetCwd: allThreads?.get(tid)?.cwd || '',
            files: context?.files || [],
            ops: context?.ops || null,
            isSummary: Boolean(handoffFrom.isSummary),
          })
        : includeBrief && group.brief
          ? `【群组「${group.name}」共享简报】\n${group.brief}\n\n【本次指令】\n${bodyText}`
          : bodyText;
      return base;
    };

    const deliveredText = new Map();
    // Background agents get the message at once, in parallel (as T3 Code fans
    // out); foreground ones drive real windows and go one after another.
    const send = async (tid) => {
      if (logKind === 'supervisor' && group.supervisorId !== tid) {
        return { threadId: tid, ok: false, delivery: 'not_sent', error: '主管已变更，请核对后重新派发' };
      }
      const member = this.groups.find(g => g.id === id)?.members.find(m => m.threadId === tid);
      if (!member) return { threadId: tid, ok: false, delivery: 'not_sent', error: '这位成员已离开群组' };
      const requestId = crypto.randomUUID();
      try {
        const prepared = textFor(tid);
        deliveredText.set(tid, prepared);
        const sources = handoffFrom ? [handoffFrom.threadId] : [null, ...(contextSources.get(tid) || [])];
        const res = await this.withGroupTransfer(group, sources, tid, () => this.dispatchCommand({
          action: 'turn.start',
          threadId: tid,
          args: { threadId: tid, requestId, text: prepared, attachments, backend: member?.backend, driverMode: member?.driverMode === 'auto' ? undefined : member?.driverMode },
        }));
        return { threadId: tid, name: member.name, role: member.role, ok: true, result: res.result, minimizedForeground: res.minimizedForeground, requestId,
          textHash: groupMessageHash(prepared) };
      } catch (err) {
        return { threadId: tid, name: member.name, role: member.role, ok: false, delivery: err.delivery || 'uncertain', error: err.message || String(err) };
      }
    };
    const foreground = targets.filter((tid) => this.isForegroundMember(group.members.find((m) => m.threadId === tid)));
    const background = targets.filter((tid) => !foreground.includes(tid));
    const results = [];
    await Promise.all([
      ...background.map(async (tid) => { results.push(await send(tid)); }),
      (async () => { for (const tid of foreground) results.push(await this.foregroundSerial(() => send(tid))); })(),
    ]);
    const outcome = { ok: results.some(r => r.ok), results, minimizedForeground: results.some(r => r.minimizedForeground) };
    if (!this.groups.includes(group)) return outcome;
    const targetLabels = targets.map((tid) => {
      const m = recipients.get(tid);
      return m ? `@${memberLabel(m)}(${AGENT_NAMES[m.backend] || m.backend})` : tid;
    }).join('、');
    const failed = results.filter((r) => !r.ok);
    // The log says who got what, never the message itself: that stays in each
    // member's (encrypted) history and shows in the timeline from there.
    const logEntry = this.appendGroupLog(group, {
      kind: logKind || (handoffFrom ? 'handoff' : targets.length > 1 ? 'broadcast' : 'mention'),
      fromName: handoffFrom ? memberLabel(sourceMember || handoffFrom) : '你',
      fromRole: sourceMember?.role || handoffFrom?.role || '你',
      toRoles: targetLabels,
      text: (handoffFrom
        ? `已将 ${memberLabel(sourceMember || handoffFrom)}（${AGENT_NAMES[handoffFrom.backend] || handoffFrom.backend}）的输出转交给 ${targetLabels}`
        : `${logKind === 'supervisor' ? '交给主管' : logKind === 'pipeline' ? '交给第一棒' : '发送给'} ${targetLabels}（${bodyText.length} 字${attachments.length ? ` · ${attachments.length} 个附件` : ''}）`)
        + (failed.length ? `，${failed.map((r) => r.name || r.role || r.threadId).join('、')} 没发出去` : ''),
    });
    const communicationLogSaved = this.recordCommunication(group, logEntry, results.filter(r => r.ok).map(r => ({ threadId: r.threadId, text: deliveredText.get(r.threadId) })));
    return { ...outcome, communicationLogSaved };
  }

  // ---- 并行协作 and the shared collaboration document ----
  // The document lives in the project (agents may write there without an
  // approval), under .khlink/groups/<name>-<id>/, kept out of git through
  // .git/info/exclude; a copy sits in the connector's folder. Only code writes
  // COLLAB.md and log.jsonl; each member writes only members/<role>.md.

  async collabRoot(group) {
    if (group.setupRoles) return group.docRoot && fs.existsSync(group.docRoot) ? group.docRoot : null;
    if (group.docRoot && fs.existsSync(group.docRoot)) return group.docRoot;
    const threads = new Map((await this.readLocalThreads({ includeArchived: true })).map((t) => [t.id, t]));
    const cwd = group.members.map((m) => threads.get(m.threadId)?.cwd).find((c) => c && fs.existsSync(c));
    return cwd ? repoRoot(cwd) : null;
  }

  async collabDir(group) {
    const root = await this.collabRoot(group);
    if (!root) return null;
    const dir = path.join(root, '.khlink', 'groups', this.groupDocFolder(group));
    return { root, dir };
  }

  async ensureCollabDir(group) {
    const where = await this.collabDir(group);
    if (!where) return null;
    fs.mkdirSync(path.join(where.dir, 'members'), { recursive: true });
    // Kept out of commits without touching the project's .gitignore.
    const exclude = path.join(where.root, '.git', 'info', 'exclude');
    try {
      if (fs.existsSync(path.dirname(exclude))) {
        const text = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
        if (!/^\/?\.khlink\/?$/m.test(text)) fs.appendFileSync(exclude, `${text && !text.endsWith('\n') ? '\n' : ''}.khlink/\n`);
      }
    } catch { /* a read-only .git still works */ }
    return where;
  }

  memberNoteFile(dir, member, group) {
    const planned = group?.setupRoles?.find(m => m.threadId ? m.threadId === member.threadId : memberLabel(m) === memberLabel(member));
    if (planned) return path.join(dir, planned.file);
    return path.join(dir, 'members', member.noteFile || noteFileFor(memberLabel(member), member.threadId));
  }

  async teamworkNotes(group, targets) {
    const where = await this.ensureCollabDir(group);
    if (!where) return new Map();
    await this.writeCollabDoc(group);
    const out = new Map();
    for (const tid of targets) {
      const m = group.members.find((x) => x.threadId === tid);
      if (m) out.set(tid, this.teamworkNoteFor(group, where, m));
    }
    return out;
  }

  ensureMemberNote(group, dir, m) {
    const note = this.memberNoteFile(dir, m, group);
    if (!fs.existsSync(note)) {
      try { fs.writeFileSync(note, `# ${memberLabel(m)} 的留言\n\n（写给其他成员：你改了哪些共用的东西、需要谁配合什么。没事不用写。）\n`, { flag: 'wx' }); }
      catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
    return note;
  }

  teamworkNoteFor(group, where, m) {
    const note = this.ensureMemberNote(group, where.dir, m);
    const own = [m.roleNote ? `负责：${m.roleNote}` : '', m.scope ? `负责范围：${m.scope}` : ''].filter(Boolean).join('，');
    const plan = group.setupRoles ? `完整需求与分工：${path.join(where.dir, 'PLAN.md')}。` : '';
    const identity = m.name && m.name !== m.role ? `你是「${m.name}」，角色是「${m.role}」` : `你是「${m.role}」`;
    return `【${MODE_NAMES[group.mode] || '并行协作'} · ${group.name}】${identity}${own ? `，${own}` : ''}。${plan}协作文档：${path.join(where.dir, 'COLLAB.md')}（分工和其他成员的改动，需要时再读）。别人负责的文件先别改；要改或需要别人配合，写进 ${note}。`;
  }

  /** After a member's turn: which files it changed, and which of them overlap another member. Code only, no model. */
  async recordTeamworkTurn(group, member) {
    if (!member) return;
    const where = await this.ensureCollabDir(group);
    // A turn's last items (file changes especially) reach the history a few
    // seconds after it ends: read until two reads agree, at most ~12 s.
    let items = (await this.readLocalItems(member.threadId, { limit: 80 })).items;
    for (let i = 0; i < 4; i += 1) {
      await new Promise((r) => setTimeout(r, this.settleMs ?? 3000));
      const again = (await this.readLocalItems(member.threadId, { limit: 80 })).items;
      const same = again.length === items.length && again.at(-1)?.id === items.at(-1)?.id;
      items = again;
      if (same) break;
    }
    if (!this.groups.includes(group) || !group.members.some(m => m.threadId === member.threadId)) return;
    const ops = turnOps(items);
    const root = where?.root || '';
    const files = [...new Set(ops.files.map((f) => (root ? relPath(root, f) : f)).filter(Boolean))].filter((f) => !f.startsWith('.khlink/'));
    const at = Date.now();
    this.recordTeamworkFiles(group, member, files, at);
    const user = [...items].reverse().find(item => item.type === 'userMessage');
    const entry = { at, threadId: member.threadId, name: memberLabel(member), role: member.role, files, commands: ops.commandCount, failed: ops.failedCount, errors: ops.errors.slice(0, 1), ...(user?.id ? { turnUserId: user.id } : {}) };
    group.teamworkLog = [...(group.teamworkLog || []), entry].slice(-40);
    if (where) {
      try { fs.appendFileSync(path.join(where.dir, 'log.jsonl'), `${JSON.stringify(entry)}\n`); } catch { /* the copy below still has it */ }
    }
    group.updatedAt = at;
    this.saveGroups();
    this.pushEvent('group.updated', null, { action: 'updated', group });
    await this.writeCollabDoc(group);
    // A history write can have landed between our read and the log entry.
    this.scheduleTeamworkReconcile(member.threadId);
  }

  recordTeamworkFiles(group, member, files, at) {
    const changes = { ...(group.changes || {}) };
    for (const f of files) {
      const previous = (changes[f] || []).find((x) => x.threadId === member.threadId);
      const who = (changes[f] || []).filter((x) => x.threadId !== member.threadId);
      changes[f] = [...who, { threadId: member.threadId, at: Math.max(at, previous?.at || 0) }].slice(-4);
    }
    // Keep the most recent 300 files.
    group.changes = Object.fromEntries(Object.entries(changes).sort((a, b) => Math.max(...b[1].map((x) => x.at)) - Math.max(...a[1].map((x) => x.at))).slice(0, 300));
    const roleOf = (tid) => group.members.find((m) => m.threadId === tid)?.name || '已离开的成员';
    const found = [];
    for (const f of files) {
      const others = (group.changes[f] || []).filter((x) => x.threadId !== member.threadId && group.members.some((m) => m.threadId === x.threadId));
      const owner = group.members.find((m) => m.threadId !== member.threadId && m.scope && inScope(m.scope, f));
      if (others.length) found.push({ file: f, kind: 'both', roles: [...new Set([...others.map((x) => roleOf(x.threadId)), memberLabel(member)])], at });
      else if (owner) found.push({ file: f, kind: 'scope', roles: [memberLabel(member)], owner: memberLabel(owner), at });
    }
    if (found.length) {
      const keep = (group.conflicts || []).filter((c) => !found.some((x) => x.file === c.file));
      group.conflicts = [...keep, ...found].slice(-20);
    }
  }

  /** Merge late history only into its original user-message-delimited turn. */
  async reconcileTeamworkHistory(threadId) {
    const groups = this.groups.filter(g => g.mode === 'teamwork' &&
      (g.teamworkLog || []).some(e => e.threadId === threadId && e.turnUserId));
    if (!groups.length) return;
    const { items } = await this.readLocalItems(threadId, { limit: 300 });
    for (const group of groups) {
      const member = group.members.find(m => m.threadId === threadId);
      if (!member) continue;
      const where = await this.collabDir(group);
      if (!this.groups.includes(group) || group.mode !== 'teamwork' || !group.members.includes(member)) continue;
      let changed = false;
      for (const entry of group.teamworkLog || []) {
        if (entry.threadId !== threadId || !entry.turnUserId) continue;
        const start = items.findIndex(item => item.type === 'userMessage' && item.id === entry.turnUserId);
        if (start < 0) continue; // Anchor outside the page: never guess a turn.
        const end = items.findIndex((item, i) => i > start && item.type === 'userMessage');
        const ops = turnOps(items.slice(start, end < 0 ? undefined : end));
        const files = [...new Set(ops.files.map(f => where?.root ? relPath(where.root, f) : f).filter(Boolean))]
          .filter(f => !f.startsWith('.khlink/'));
        const added = files.filter(f => !(entry.files || []).includes(f));
        const commands = Math.max(entry.commands || 0, ops.commandCount);
        const failed = Math.max(entry.failed || 0, ops.failedCount);
        const errors = [...new Set([...(entry.errors || []), ...ops.errors])].slice(0, 1);
        if (!added.length && commands === entry.commands && failed === entry.failed &&
            JSON.stringify(errors) === JSON.stringify(entry.errors || [])) continue;
        if (added.length) this.recordTeamworkFiles(group, member, added, entry.at);
        entry.files = [...new Set([...(entry.files || []), ...added])];
        entry.commands = commands;
        entry.failed = failed;
        entry.errors = errors;
        if (where) {
          try { fs.appendFileSync(path.join(where.dir, 'log.jsonl'), `${JSON.stringify({ ...entry, update: true })}\n`); } catch { /* persisted group remains authoritative */ }
        }
        changed = true;
      }
      if (changed) {
        group.updatedAt = Date.now();
        this.saveGroups();
        this.pushEvent('group.updated', null, { action: 'updated', group });
        await this.writeCollabDoc(group);
      }
    }
  }

  /** COLLAB.md: who does what, notes and decisions, overlaps and recent changes; kept short. */
  async writeCollabDoc(group, { requireExport = false } = {}) {
    if (!group || this.provisioningGroups.has(group.id)) return null;
    const where = (group.mode === 'teamwork' || group.docWritten) ? await this.ensureCollabDir(group) : await this.collabDir(group);
    if (!where || (!fs.existsSync(where.dir) && group.mode !== 'teamwork')) return null;
    const time = (t) => { const d = new Date(t); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
    const lines = [];
    lines.push(`# ${group.name} · 协作文档`);
    lines.push('');
    lines.push(`> 协作方式：${MODE_NAMES[group.mode || 'free'] || '自由协作'}。本文件由 khLink 自动生成（${time(Date.now())}），不要直接改；你的进展和要别人配合的事写在 members/ 下你自己的文件里。`);
    lines.push('');
    lines.push('## 目标');
    lines.push(group.goal || '（未填写）');
    if (group.setupRoles) lines.push('完整需求、初始分工和首轮任务见 [PLAN.md](PLAN.md)。');
    lines.push('');
    lines.push('## 分工');
    lines.push('| 名称 | 角色 | 智能体 | 负责 | 范围 |');
    lines.push('|---|---|---|---|---|');
    for (const m of group.members) lines.push(`| ${memberLabel(m)} | ${m.role} | ${AGENT_NAMES[m.backend] || m.backend} | ${m.roleNote || '—'} | ${m.scope || '—'} |`);
    if (group.brief || (group.decisions || []).length) {
      lines.push('');
      lines.push('## 约定和决策');
      if (group.brief) lines.push(trimText(group.brief, 800));
      for (const d of group.decisions || []) lines.push(`- ${d}`);
    }
    const conflicts = group.conflicts || [];
    lines.push('');
    lines.push('## 需要衔接的地方');
    if (!conflicts.length) lines.push('暂无。');
    for (const c of conflicts) lines.push(c.kind === 'both' ? `- \`${c.file}\`：${c.roles.join('、')} 都改过（${time(c.at)}）` : `- \`${c.file}\`：${c.roles[0]} 改了 ${c.owner} 负责范围里的文件（${time(c.at)}）`);
    lines.push('');
    lines.push('## 各成员留言');
    for (const file of group.legacySharedNotes || []) {
      if (fs.existsSync(path.join(where.dir, 'members', file))) lines.push(`旧版共用留言：[${file}](members/${encodeURIComponent(file)})`);
    }
    for (const m of group.members) {
      let note = '';
      try {
        const file = group.mode === 'teamwork' ? this.ensureMemberNote(group, where.dir, m) : this.memberNoteFile(where.dir, m, group);
        let content = fs.readFileSync(file, 'utf8');
        const header = /^## 交接记录\s*$/m.exec(content);
        if (header) content = content.slice(header.index + header[0].length);
        note = content.split('\n').filter((l) => l.trim() && !l.startsWith('#') && !l.startsWith('（写给其他成员')).slice(-6).join('\n');
      } catch { /* none yet */ }
      lines.push(`- **${memberLabel(m)}**：${note ? `\n${note.split('\n').map((l) => `  ${l}`).join('\n')}` : '（无）'}`);
    }
    lines.push('');
    lines.push('## 最近改动');
    lines.push('自动记录只包含可识别的文件变更；命令执行等方式可能不会提供文件记录，请结合成员留言和实际文件核对。');
    const recent = (group.teamworkLog || []).slice(-10).reverse();
    if (!recent.length) lines.push('暂无。');
    for (const e of recent) lines.push(`- ${time(e.at)} ${e.name || e.role}：${e.files.length ? `改了 ${e.files.slice(0, 6).map((f) => `\`${f}\``).join('、')}${e.files.length > 6 ? ` 等 ${e.files.length} 个文件` : ''}` : '未检测到文件变更'}${e.commands ? `，${e.commands} 条命令${e.failed ? `（${e.failed} 条失败）` : ''}` : ''}`);
    const text = `${lines.join('\n')}\n`;
    fs.mkdirSync(where.dir, { recursive: true });
    fs.writeFileSync(path.join(where.dir, 'COLLAB.md'), text);
    if (this.configDir) {
      const copy = path.join(this.configDir, 'workbench-groups', group.id);
      fs.mkdirSync(copy, { recursive: true });
      fs.writeFileSync(path.join(copy, 'COLLAB.md'), text);
    }
    if (!group.docWritten) { group.docWritten = true; this.saveGroups(); }
    // The definition file stays beside the document, so the group can be rebuilt from it.
    if (requireExport) await this.exportGroupSpec(group.id);
    else await this.exportGroupSpec(group.id).catch(() => {});
    return { dir: where.dir, file: path.join(where.dir, 'COLLAB.md') };
  }

  /** The group as a definition file (configuration only). */
  async groupSpec(id) {
    const group = this.groups.find((g) => g.id === id);
    if (!group) throw new Error('找不到该任务群组');
    const threads = new Map((await this.readLocalThreads({ includeArchived: true })).map((t) => [t.id, t]));
    const roleOf = tid => group.members.find(m => m.threadId === tid)?.name;
    const cwds = group.members.map((m) => threads.get(m.threadId)?.cwd).filter(Boolean);
    const shared = group.setupRoles ? group.docRoot : (cwds.length && cwds.every((c) => c === cwds[0]) ? cwds[0] : '');
    const spec = {
      version: GROUP_SPEC_VERSION,
      name: group.name,
      mode: group.mode || 'free',
      ...(group.goal ? { goal: group.goal } : {}),
      ...(group.brief ? { brief: group.brief } : {}),
      ...((group.decisions || []).length ? { decisions: group.decisions } : {}),
      ...(group.mode === 'supervisor' && roleOf(group.supervisorId) ? { supervisor: roleOf(group.supervisorId) } : {}),
      ...(group.mode === 'pipeline' && (group.pipelineOrder || []).length ? { pipeline: group.pipelineOrder.map(roleOf).filter(Boolean) } : {}),
      ...(shared ? { cwd: shared } : {}),
      members: group.members.map((m) => {
        const t = threads.get(m.threadId);
        return {
          name: memberLabel(m),
          role: m.role,
          agent: m.backend,
          threadId: m.threadId,
          // Only a hint for people reading the file: the first line, short.
          ...(t?.title ? { title: String(t.title).split('\n')[0].slice(0, 40) } : {}),
          ...(t?.model ? { model: t.model } : {}),
          ...(t?.cwd && t.cwd !== shared ? { cwd: t.cwd } : {}),
          ...(m.scope ? { scope: m.scope } : {}),
          ...(m.roleNote ? { note: m.roleNote } : {}),
          ...(m.driverMode && m.driverMode !== 'auto' ? { driver: m.driverMode } : {}),
        };
      }),
    };
    return spec;
  }

  /** Write group.json beside the collaboration document and return where it is. */
  async exportGroupSpec(id) {
    const group = this.groups.find((g) => g.id === id);
    if (!group) throw new Error('找不到该任务群组');
    const spec = await this.groupSpec(id);
    const text = `${JSON.stringify(spec, null, 2)}\n`;
    const where = await this.ensureCollabDir(group);
    let file = null;
    if (where) {
      file = path.join(where.dir, 'group.json');
      fs.writeFileSync(file, text);
    }
    if (this.configDir) {
      const copy = path.join(this.configDir, 'workbench-groups', group.id);
      fs.mkdirSync(copy, { recursive: true });
      fs.writeFileSync(path.join(copy, 'group.json'), text);
      file = file || path.join(copy, 'group.json');
    }
    return { file, spec, text };
  }

  prepareGroupPlan(raw, cwd, agents) {
    if (!raw || !Array.isArray(raw.members) || !raw.members.length || raw.members.length > MAX_SPEC_MEMBERS) {
      throw new Error('AI 方案没有给出有效的成员名单，请重新生成');
    }
    // Only descriptive fields cross the planner boundary. Session identity,
    // working directory, permissions, command driver and model settings are
    // never taken from model output.
    const members = raw.members.map(m => {
      if (!agents.includes(m?.agent) || typeof m.task !== 'string' || !m.task.trim()) {
        throw new Error('AI 方案包含不可用的成员或空任务，请重新生成');
      }
      return { agent: m.agent, name: m.name, role: m.role, note: m.note, scope: m.scope, task: m.task, cwd };
    });
    const { spec, plan, warnings, errors } = validateGroupSpec({
      name: raw.name, mode: raw.mode, goal: raw.goal, brief: raw.brief, decisions: raw.decisions,
      supervisor: raw.supervisor, pipeline: raw.pipeline, members,
    });
    if (!spec.goal) errors.push('缺少协作目标');
    if (spec.mode === 'supervisor' && !spec.supervisor) errors.push('缺少主管角色');
    if (!['teamwork','supervisor'].includes(raw.mode)) errors.push('协作方式请选择并行协作或主管派活');
    if (errors.length) throw new Error('AI 方案需要重新生成：' + errors.join('；'));
    const definition = { ...spec, cwd, members: plan.map(({ agent, name, role, note, scope, task }) => ({ agent, name, role, note, scope, task })) };
    return { definition, preview: { spec, plan, warnings, files: plannedGroupFiles(plan) } };
  }

  async previewGroupSpec(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('群配置是空的');
    if (text.length > 64 * 1024) throw new Error('群配置太大（超过 64 KB）');
    const threads = await this.readLocalThreads({ includeArchived: true });
    return validateGroupSpec(text, threads);
  }

  /**
   * Build a group from a definition the user confirmed: existing conversations
   * join as they are; new ones are started with their opening (their task when
   * given); existing members with a task get it once the group is built.
   */
  async importGroupSpec(text, options = null) {
    const check = await this.previewGroupSpec(text);
    if (check.errors.length) throw new Error(check.errors.join('；'));
    const { spec, plan } = check;
    const setup = options?.workspace ? prepareGroupFiles(options.workspace, options.requirement, spec, plan) : null;
    if (setup) {
      setup.planId = options.planId;
      this.provisioningGroups.add(setup.id);
    }
    let result;
    try { result = await this.applyGroupSpec(spec, plan, setup); }
    catch (err) {
      if (setup && !this.groups.some(g => g.id === setup.id)) {
        for (const name of setup.files) { try { fs.unlinkSync(path.join(setup.dir, name)); } catch { /* leave unexpected contents */ } }
        for (const dir of [path.join(setup.dir, 'members'), setup.dir]) { try { fs.rmdirSync(dir); } catch { /* possibly edited */ } }
      }
      throw err;
    }
    finally { if (setup) this.provisioningGroups.delete(setup.id); }
    if (setup) {
      try {
        if (!await this.writeCollabDoc(result.group, { requireExport: true })) throw new Error('协作目录已不可用');
        this.saveGroups({ required: true });
      } catch (err) {
        result.failed.push({ role: '初始化文件', error: err.message || String(err) });
      }
      const missing = [];
      const files = setup.files.filter(name => {
        const present = fs.lstatSync(path.join(setup.dir, name), {throwIfNoEntry: false})?.isFile();
        if (!present) missing.push(name);
        return present;
      });
      if (missing.length) result.failed.push({ role: '初始化文件', error: `未能核对：${missing.join('、')}` });
      result.files = { dir: setup.dir, files };
    } else {
      await this.exportGroupSpec(result.group.id).catch(() => {});
    }
    return result;
  }

  async applyGroupSpec(spec, plan, setup) {
    const existing = plan.filter((x) => x.action === 'use');
    const group = this.createGroup({
      name: spec.name, goal: spec.goal, brief: spec.brief, mode: spec.mode,
      members: existing.map((x) => ({ threadId: x.threadId, backend: x.agent, name: x.name, role: x.role, roleNote: x.note, scope: x.scope, driverMode: x.driver })),
    }, setup);
    if (spec.decisions.length) group.decisions = spec.decisions;
    if (!setup && (spec.mode === 'teamwork' || plan.some((x) => x.scope))) {
      const first = plan.find((x) => x.cwd)?.cwd;
      if (first && fs.existsSync(first)) group.docRoot = repoRoot(first);
    }
    const created = [];
    const failed = [];
    for (const x of plan.filter((y) => y.action === 'new')) {
      try {
        const res = await this.addNewMember(group.id, {
          backend: x.agent, cwd: x.cwd, model: x.model, effort: x.effort, permissionMode: x.permission,
          driverMode: x.driver, name: x.name, role: x.role, roleNote: x.note, scope: x.scope, text: x.task,
        });
        created.push({ name: x.name, role: x.role, threadId: res.threadId });
      } catch (err) {
        failed.push({ ...(x.name !== x.role ? {name: x.name} : {}), role: x.role, error: err.message || String(err) });
      }
    }
    // Existing members: apply the model/effort/permission the file asks for, then hand over their task.
    for (const x of existing) {
      if (x.model || x.effort || x.permission) {
        await this.applyMemberSettings(x.threadId, { model: x.model || undefined, effort: x.effort || undefined, permissionMode: x.permission || undefined, executionMode: x.driver })
          .catch((err) => failed.push({ ...(x.name !== x.role ? {name: x.name} : {}), role: x.role, error: `设置没改成：${err.message || err}` }));
      }
    }
    const roleId = r => resolveMember(group.members, r)?.threadId;
    const patch = {};
    if (spec.mode === 'supervisor' && spec.supervisor && roleId(spec.supervisor)) patch.supervisorId = roleId(spec.supervisor);
    if (spec.mode === 'pipeline' && spec.pipeline.length) patch.pipelineOrder = spec.pipeline.map(roleId).filter(Boolean);
    if (Object.keys(patch).length) this.updateGroup(group.id, patch);
    for (const x of existing.filter((y) => y.task)) {
      try {
        const res = await this.sendToGroup(group.id, { targetThreadIds: [x.threadId], text: x.task });
        if (!res.ok) throw new Error(res.results?.[0]?.error || '发送失败');
      } catch (err) { failed.push({ ...(x.name !== x.role ? {name: x.name} : {}), role: x.role, error: `任务没发出去：${err.message || err}` }); }
    }
    this.appendGroupLog(group, { kind: 'system', text: `${setup ? '按 AI 方案建群' : '从群配置文件建群'}：${plan.length} 位成员${created.length ? `，新建 ${created.length} 个会话` : ''}${failed.length ? `，${failed.length} 处没成功` : ''}` });
    return { group, created, failed };
  }

  async collabInfo(id) {
    const group = this.groups.find((g) => g.id === id);
    if (!group) throw new Error('找不到该任务群组');
    const written = await this.ensureCollabDir(group).then(() => this.writeCollabDoc(Object.assign(group, { docWritten: true })));
    if (!written) throw new Error('找不到群成员的工作目录，没法放协作文档');
    return written;
  }

  // The collaboration browser is read-only and stays within the selected group directory.
  async collaborationDocuments(id) {
    const group = this.groups.find(g => g.id === id);
    if (!group) throw new Error('找不到该任务群组');
    const where = await this.collabDir(group);
    if (!where || !fs.existsSync(where.dir)) return { group, where: null, documents: [] };
    const relative = path.relative(where.root, where.dir);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('协作目录无效');
    let cursor = where.root;
    for (const part of relative.split(path.sep)) {
      cursor = path.join(cursor, part);
      if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error('协作目录不能使用链接');
    }
    const root = fs.realpathSync(where.dir);
    where.dir = root;
    const documents = [];
    const visit = (dir, depth) => {
      if (depth > 8 || documents.length >= 200) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (documents.length >= 200) break;
        if (entry.isSymbolicLink()) continue;
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) { visit(file, depth + 1); continue; }
        if (!entry.isFile() || !/\.(?:md|txt|json|jsonl)$/i.test(entry.name)) continue;
        const stat = fs.statSync(file);
        const rel = path.relative(root, file).split(path.sep).join('/');
        documents.push({ name: entry.name, path: rel, size: stat.size, modifiedAt: stat.mtimeMs });
      }
    };
    visit(root, 0);
    documents.sort((a, b) => a.path.localeCompare(b.path));
    return { group, where: { ...where, dir: root }, documents };
  }

  communicationFile(groupId) {
    const key = this.connector?.config?.accountKey;
    if (!key || !this.configDir) return null;
    const scope = crypto.createHmac('sha256', key).update(`collaboration|${groupId}`).digest('hex');
    return path.join(this.configDir, 'workbench-communication', `${scope}.json`);
  }

  readCommunication(groupId) {
    const file = this.communicationFile(groupId);
    if (!file || !fs.existsSync(file)) return [];
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const value = decryptJson(this.connector.config.accountKey, { kind: 'workbench.communication', threadId: groupId, id: 'log', ...data });
    if (!Array.isArray(value)) throw new Error('协作通信记录格式无效');
    return value;
  }

  recordCommunication(group, entry, deliveries) {
    if (!deliveries.length) return true;
    try {
      const file = this.communicationFile(group.id);
      if (!file) return false;
      const records = this.readCommunication(group.id).filter(record => record.id !== entry.id);
      records.push({ id: entry.id, deliveries: deliveries.map(({ threadId, text }) => ({
        threadId, text: String(text).slice(0, 65536), truncated: String(text).length > 65536,
      })) });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const encrypted = encryptJson(this.connector.config.accountKey, 'workbench.communication', group.id, 'log', records.slice(-120));
      writeFileAtomic(file, JSON.stringify(encrypted));
      return true;
    } catch (error) {
      this.connector?.log?.(`保存协作通信记录失败：${error.message || error}`);
      return false;
    }
  }

  async collaborationOverview(id) {
    const { group, where, documents } = await this.collaborationDocuments(id);
    let teamwork = [...(group.teamworkLog || [])];
    let teamworkTruncated = false;
    const log = where && documents.find(d => d.path === 'log.jsonl');
    if (log) {
      const maxBytes = 1024 * 1024;
      const length = Math.min(log.size, maxBytes);
      teamworkTruncated = log.size > maxBytes;
      const logPath = path.join(where.dir, 'log.jsonl');
      if (fs.lstatSync(logPath).isSymbolicLink() || fs.realpathSync(logPath) !== logPath) throw new Error('协作日志路径无效');
      const handle = fs.openSync(logPath, 'r');
      try {
        const buffer = Buffer.alloc(length);
        const bytes = fs.readSync(handle, buffer, 0, length, log.size - length);
        const lines = buffer.subarray(0, bytes).toString('utf8').split('\n');
        if (teamworkTruncated) lines.shift();
        const records = lines.flatMap(line => { try { return line ? [JSON.parse(line)] : []; } catch { return []; } });
        const byId = new Map();
        for (const item of [...records, ...teamwork]) byId.set(item.id || JSON.stringify(item), item);
        teamwork = [...byId.values()];
      } finally { fs.closeSync(handle); }
    }
    if (teamwork.length > 200) teamworkTruncated = true;
    let records = [];
    let communicationReadError = false;
    try { records = this.readCommunication(id); } catch { communicationReadError = true; }
    const saved = new Map(records.map(record => [record.id, record.deliveries]));
    const communication = (group.log || []).map(entry => ({ ...entry, ...(saved.has(entry.id) ? { deliveries: saved.get(entry.id) } : {}) }));
    return { documents, directoryAvailable: Boolean(where), communication, communicationReadError,
      teamwork: teamwork.slice(-200), teamworkTruncated };
  }

  async collaborationDocument(id, relative) {
    const { where, documents } = await this.collaborationDocuments(id);
    const doc = documents.find(d => d.path === relative);
    if (!where || !doc) throw new Error('找不到协作文档');
    if (doc.size > 2 * 1024 * 1024) throw new Error('文档过大，无法预览');
    const file = path.join(where.dir, ...doc.path.split('/'));
    const resolved = fs.realpathSync(file);
    const rel = path.relative(where.dir, resolved);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || fs.lstatSync(file).isSymbolicLink()) throw new Error('协作文档路径无效');
    const data = fs.readFileSync(resolved);
    if (data.length > 2 * 1024 * 1024) throw new Error('文档过大，无法预览');
    return { ...doc, content: data.toString('utf8') };
  }

  /** Read enough of the finished conversation to locate an assigned user turn. */
  async finishedItems(threadId, limit) {
    const blocked = () => /running|streaming|active|inProgress|waiting/i.test(this.liveStatuses.get(threadId)?.status || '') ||
      [...this.liveApprovals.values()].some(a => a.threadId === threadId) || this.waitingForThread(threadId);
    if (blocked()) return [];
    const { items } = await this.readLocalItems(threadId, { limit });
    return blocked() ? [] : items;
  }

  /** Put a card the user confirms on the group; nothing is ever sent on its own. */
  addCard(group, card, replaceKey = null) {
    const full = { id: `sug-${crypto.randomUUID().slice(0, 8)}`, groupId: group.id, createdAt: Date.now(), ...card };
    const keep = (group.pendingRelays || []).filter((x) => !replaceKey || x.replaceKey !== replaceKey);
    group.pendingRelays = [...keep, { ...full, replaceKey }].slice(-8);
    group.updatedAt = Date.now();
    this.pushEvent('relay.suggested', card.toThreadId || null, full);
    this.pushEvent('group.updated', null, { action: 'updated', group });
    return full;
  }

  /**
   * A member finished a turn. What happens next depends on the group's mode
   * (T3 Code's supervisor/delegate idea, but every step waits for the user):
   * - free: the group's relay rules prepare a handoff card;
   * - supervisor: the supervisor's reply is read for 【派给 @角色】 blocks and
   *   becomes a dispatch card; once every member it sent work to has
   *   finished, their replies become a report card back to the supervisor;
   * - pipeline: the next member in the order gets a handoff card;
   * - parallel: nothing, the results are compared side by side.
   */
  tracksGroupAssignment(threadId) {
    return this.pendingSummaries.has(threadId) ||
      [...this.rounds.values()].some(round => round.outstanding.has(threadId));
  }

  async maybeTriggerAutoRelay(completedThreadId, { assignmentsOnly = false } = {}) {
    if (this._relayInFlight.has(completedThreadId)) return;
    const groups = this.groups.filter((g) => g.members.some((m) => m.threadId === completedThreadId));
    if (!groups.length) return;
    this._relayInFlight.add(completedThreadId);
    try {
      await new Promise((r) => setTimeout(r, 900));
      const tracking = this.tracksGroupAssignment(completedThreadId);
      const items = await this.finishedItems(completedThreadId, tracking ? 160 : 20);
      const reply = latestReply(items);
      if (!reply) return;
      const currentGroups = groups.filter(g => this.groups.includes(g) && g.members.some(m => m.threadId === completedThreadId));
      // This turn was the handoff summary the user asked for: it becomes the handoff card.
      const wanted = this.pendingSummaries.get(completedThreadId);
      const summary = wanted ? assignedReply(items, wanted.assignment) : '';
      if (summary) {
        this.pendingSummaries.delete(completedThreadId);
        const group = currentGroups.find(g => g.id === wanted.groupId);
        const from = group?.members.find((m) => m.threadId === completedThreadId);
        const to = group?.members.find((m) => m.threadId === wanted.toThreadId);
        if (group && from && to) {
          this.addCard(group, {
            type: 'summary',
            fromThreadId: from.threadId, fromName: memberLabel(from), fromRole: from.role, fromBackend: from.backend,
            toThreadId: to.threadId, toName: memberLabel(to), toRole: to.role, toBackend: to.backend,
            sourceText: trimText(summary, 6000),
            instruction: wanted.instruction || '请基于交接摘要继续推进。',
            includeBrief: wanted.includeBrief,
          }, `summary:${from.threadId}>${to.threadId}`);
          return;
        }
      }
      for (const group of currentGroups) {
        const mode = group.mode || 'free';
        const assignment = this.rounds.get(group.id)?.assignments?.get(completedThreadId);
        if (assignmentsOnly && (mode !== 'supervisor' || !assignment)) continue;
        const from = group.members.find((m) => m.threadId === completedThreadId);
        if (!from || !this.groups.includes(group)) continue;
        if (mode === 'teamwork') await this.recordTeamworkTurn(group, from);
        else if (mode === 'supervisor') {
          const result = assignment ? assignedReply(items, assignment) : reply;
          if (result) await this.onSupervisorTurn(group, from, result);
        }
        else if (mode === 'pipeline') this.onPipelineTurn(group, from, reply);
        else if (mode === 'free') this.onRelayRules(group, from, reply);
      }
    } finally {
      this._relayInFlight.delete(completedThreadId);
    }
  }

  onRelayRules(group, from, reply) {
    for (const relay of group.relays || []) {
      if (!relay.enabled || relay.fromThreadId !== from.threadId) continue;
      const to = group.members.find((m) => m.threadId === relay.toThreadId);
      if (!to) continue;
      this.addCard(group, {
        type: 'relay', relayId: relay.id,
        fromThreadId: from.threadId, fromName: memberLabel(from), fromRole: from.role, fromBackend: from.backend,
        toThreadId: to.threadId, toName: memberLabel(to), toRole: to.role, toBackend: to.backend,
        sourceText: trimText(reply, 6000),
        instruction: relay.promptTemplate || '请接力审阅以上结果，并按你的角色继续推进。',
        includeBrief: Boolean(group.brief),
      }, `relay:${relay.id}`);
    }
  }

  onPipelineTurn(group, from, reply) {
    const order = this.pipelineOrder(group);
    const at = order.indexOf(from.threadId);
    if (at < 0) return;
    if (at === order.length - 1) {
      this.appendGroupLog(group, { kind: 'system', text: `接力到最后一棒 ${memberLabel(from)}，流水线这一轮完成` });
      return;
    }
    const to = group.members.find((m) => m.threadId === order[at + 1]);
    this.addCard(group, {
      type: 'pipeline',
      fromThreadId: from.threadId, fromName: memberLabel(from), fromRole: from.role, fromBackend: from.backend,
      toThreadId: to.threadId, toName: memberLabel(to), toRole: to.role, toBackend: to.backend,
      sourceText: trimText(reply, 6000),
      instruction: `你是接力的第 ${at + 2} 棒（共 ${order.length} 棒）。请在上一棒的基础上按你的角色继续${to.roleNote ? `：${to.roleNote}` : ''}。`,
      includeBrief: Boolean(group.brief),
    }, `pipeline:${to.threadId}`);
  }

  discardCancelledGroupAssignment(threadId, receipt) {
    const matches = assignment => assignment && (assignment.requestId === receipt?.id || assignment.requestId === receipt?.requestId);
    if (matches(this.pendingSummaries.get(threadId)?.assignment)) this.pendingSummaries.delete(threadId);
    for (const [groupId, round] of this.rounds) {
      if (!matches(round.assignments?.get(threadId)) || !round.outstanding.delete(threadId)) continue;
      const group = this.groups.find(g => g.id === groupId);
      if (!group) continue;
      if (!round.outstanding.size) this.finishSupervisorReport(group, round);
      this.pushEvent('group.updated', null, { action: 'progress', group, groupId, waiting: [...round.outstanding] });
    }
  }

  async onSupervisorTurn(group, from, reply) {
    const round = this.rounds.get(group.id);
    if (from.threadId === group.supervisorId) {
      const items = parseDispatch(reply, group.members.filter((m) => m.threadId !== group.supervisorId));
      if (!items.length) {
        if (round && !round.outstanding.size) {
          this.rounds.delete(group.id);
          this.appendGroupLog(group, { kind: 'system', text: `主管 ${memberLabel(from)} 没有再派活，给出了结论（共 ${round.round} 轮）` });
        }
        return;
      }
      const next = round || { round: 0, outstanding: new Set(), replies: new Map() };
      this.rounds.set(group.id, next);
      this.addCard(group, {
        type: 'dispatch',
        fromThreadId: from.threadId, fromName: memberLabel(from), fromRole: from.role, fromBackend: from.backend,
        round: next.round + 1,
        items,
        includeBrief: Boolean(group.brief),
      }, 'dispatch');
      return;
    }
    if (!round || !round.outstanding.has(from.threadId)) return;
    round.outstanding.delete(from.threadId);
    round.replies.set(from.threadId, reply);
    if (round.outstanding.size) {
      this.pushEvent('group.updated', null, { action: 'progress', group, groupId: group.id, waiting: [...round.outstanding] });
      return;
    }
    this.finishSupervisorReport(group, round);
  }

  finishSupervisorReport(group, round) {
    const supervisor = group.members.find(m => m.threadId === group.supervisorId);
    if (!supervisor || !round.replies.size) { this.rounds.delete(group.id); return; }
    const items = [...round.replies.entries()].map(([threadId, text]) => {
      const m = group.members.find((x) => x.threadId === threadId) || {};
      return { fromThreadId: threadId, name: memberLabel(m), role: m.role, backend: m.backend || '', text: trimText(text, 4000) };
    });
    this.addCard(group, {
      type: 'report',
      toThreadId: supervisor.threadId, toName: memberLabel(supervisor), toRole: supervisor.role, toBackend: supervisor.backend,
      round: round.round,
      items,
    }, 'report');
  }

  pipelineOrder(group) {
    const ids = group.members.map((m) => m.threadId);
    const order = (group.pipelineOrder || []).filter((id) => ids.includes(id));
    return [...order, ...ids.filter((id) => !order.includes(id))];
  }

  /** Text that makes a member the supervisor: who is on the team and how to hand out work. */
  async supervisorPrompt(group, text, includeBrief) {
    const metas = new Map((await this.readLocalThreads({ includeArchived: true })).map((t) => [t.id, t]));
    const sup = group.members.find((m) => m.threadId === group.supervisorId);
    const team = group.members.filter((m) => m.threadId !== group.supervisorId).map((m) => {
      const model = metas.get(m.threadId)?.model;
      return `- @${memberLabel(m)}（${m.name !== m.role ? m.role + ' · ' : ''}${AGENT_NAMES[m.backend] || m.backend}${model ? ` · ${model}` : ''}）${m.roleNote ? `：${m.roleNote}` : ''}`;
    });
    const round = this.rounds.get(group.id);
    return [
      `【你是跨智能体协作群组「${group.name}」的主管${sup ? `（${memberLabel(sup)}）` : ''}】`,
      '你的团队成员：',
      ...team,
      '',
      '请把需求拆开，派给最合适的成员；小事可以自己直接回答。需要派活时，在回复里按下面的格式写，每个成员一段：',
      '【派给 @成员名称】',
      '要做什么、验收标准、需要知道的上下文',
      '',
      '派完就停下，等成员的结果。我会把他们的汇报转给你，由你决定继续派活还是给出最终结论；不需要再派活时，正常给出结论即可。',
      group.goal ? `\n【群组目标】${group.goal}` : '',
      includeBrief && group.brief ? `\n【共享简报】\n${trimText(group.brief, 2400)}` : '',
      round ? `\n（这是第 ${round.round + 1} 轮）` : '',
      `\n【需求】\n${text}`,
    ].filter((line) => line !== '').join('\n');
  }

  /**
   * Before a handoff, ask the source member for a short structured summary
   * (conclusion, decisions and why, rejected options, changes and checks,
   * open issues). Its reply becomes a handoff card the user confirms.
   */
  async requestHandoffSummary(groupId, { fromThreadId, toThreadId, instruction = '', includeBrief = false } = {}) {
    const group = this.groups.find((g) => g.id === groupId);
    if (!group) throw new Error('找不到该任务群组');
    const from = group.members.find((m) => m.threadId === fromThreadId);
    const to = group.members.find((m) => m.threadId === toThreadId);
    if (!from || !to || from.threadId === to.threadId) throw new Error('请选择两位不同的群成员');
    if (this.pendingSummaries.has(from.threadId)) throw new Error('这位成员已有待完成的交接摘要');
    const pending = { groupId: group.id, toThreadId: to.threadId, instruction: String(instruction || '').trim(), includeBrief: Boolean(includeBrief) };
    const prompt = [
      `【交接前请先写一段交接摘要】`,
      `接下来这部分工作要交给 ${memberLabel(to)}（${AGENT_NAMES[to.backend] || to.backend}）继续。请先不要继续做事，只按下面的格式写一段简短的交接摘要，总共不超过 600 字：`,
      '结论：',
      '关键决定和理由：',
      '否掉的方案和原因：',
      '改动和验证：改了哪些文件、跑了哪些检查、结果如何',
      '遗留问题和下一步建议：',
      instruction && String(instruction).trim() ? `\n对方接下来要做的是：${String(instruction).trim()}` : '',
    ].filter(Boolean).join('\n');
    pending.assignment = groupAssignment(from.threadId, prompt);
    this.pendingSummaries.set(from.threadId, pending);
    const delivery = await this.deliver(group, [pending.assignment], { kind: 'summary', label: `请 %TARGETS% 先写交接摘要，写好后交给 ${memberLabel(to)}` });
    if (!delivery.ok && this.pendingSummaries.get(from.threadId) === pending) this.pendingSummaries.delete(from.threadId);
    return delivery;
  }

  async resolveRelaySuggestion(groupId, suggestionId, { approve = false, instruction = null, includeBrief = null, items = null, askSummary = false } = {}) {
    const group = this.groups.find((g) => g.id === groupId);
    if (!group) throw new Error('找不到该任务群组');
    const sug = (group.pendingRelays || []).find((x) => x.id === suggestionId);
    if (!sug) throw new Error('这张卡片已处理或不存在');
    const chosen = approve && sug.type === 'dispatch' ? (Array.isArray(items) ? items : sug.items)
      .filter(it => it && !it.skip && String(it.text || '').trim() && it.toThreadId !== group.supervisorId
        && group.members.some(m => m.threadId === it.toThreadId)) : null;
    if (chosen && !chosen.length) throw new Error('请至少选择一项任务和有效成员');
    if (chosen && this.rounds.get(group.id)?.outstanding.size) throw new Error('上一轮仍有成员待汇报，完成后可确认这一轮派发');
    if (approve && askSummary && this.pendingSummaries.has(sug.fromThreadId)) throw new Error('这位成员已有待完成的交接摘要');
    group.pendingRelays = (group.pendingRelays || []).filter((x) => x.id !== suggestionId);
    group.updatedAt = Date.now();
    this.saveGroups();
    this.pushEvent('group.updated', null, { action: 'updated', group });
    if (!approve) {
      if (sug.type === 'dispatch' && !this.rounds.get(group.id)?.outstanding.size) this.rounds.delete(group.id);
      return { ok: true, dismissed: true };
    }
    const brief = includeBrief != null ? Boolean(includeBrief) : Boolean(sug.includeBrief);
    if (sug.type === 'dispatch') {
      const round = this.rounds.get(group.id) || { round: 0, outstanding: new Set(), replies: new Map() };
      round.round = sug.round || round.round + 1;
      // A round expects one reply per member. Send all of that member's tasks in the same turn.
      const assignments = new Map();
      for (const item of chosen) {
        if (!assignments.has(item.toThreadId)) assignments.set(item.toThreadId, []);
        assignments.get(item.toThreadId).push(item.text.trim());
      }
      round.outstanding = new Set(assignments.keys());
      round.replies = new Map();
      this.rounds.set(group.id, round);
      const header = `【来自主管 ${sug.fromName || sug.fromRole}（${AGENT_NAMES[sug.fromBackend] || sug.fromBackend}）的派活 · 群组「${group.name}」· 第 ${round.round} 轮】`;
      const deliveries = Array.from(assignments, ([threadId, tasks]) => groupAssignment(threadId,
        [header, brief && group.brief ? `【共享简报】\n${trimText(group.brief, 2400)}` : '', ...tasks, '做完后直接给出结果和要点，我会转交给主管。'].filter(Boolean).join('\n\n')));
      round.assignments = new Map(deliveries.map(item => [item.threadId, item]));
      const delivery = await this.deliver(group, deliveries, { kind: 'dispatch', sources: [sug.fromThreadId], label: `主管 ${sug.fromName || sug.fromRole} 派活给 %TARGETS%（第 ${round.round} 轮）` });
      if (this.rounds.get(group.id) === round) {
        const received = new Set(delivery.results.filter(r => r.ok).map(r => r.threadId));
        let changed = false;
        for (const result of delivery.results) {
          if (!received.has(result.threadId) && round.outstanding.delete(result.threadId)) changed = true;
        }
        if (changed && !round.outstanding.size) this.finishSupervisorReport(group, round);
      }
      return delivery;
    }
    if (sug.type === 'report') {
      const body = [
        `【成员汇报 · 第 ${sug.round || 1} 轮】`,
        ...(Array.isArray(items) ? items : sug.items).map((it) => `\n@${memberLabel(it)}（${AGENT_NAMES[it.backend] || it.backend}）：\n${it.text}`),
        instruction && String(instruction).trim() ? `\n【我的补充】\n${String(instruction).trim()}` : '',
        '\n请根据汇报决定下一步：继续派活（同样用【派给 @成员名称】格式），或给出最终结论。',
      ].filter(Boolean).join('\n');
      return this.deliver(group, [{ threadId: sug.toThreadId, text: body }], { kind: 'report', sources: sug.items.map(it => it.fromThreadId), label: `成员汇报已交给主管 %TARGETS%（第 ${sug.round || 1} 轮）` });
    }
    if (askSummary && (sug.type === 'relay' || sug.type === 'pipeline' || !sug.type)) {
      return this.requestHandoffSummary(group.id, { fromThreadId: sug.fromThreadId, toThreadId: sug.toThreadId, instruction: instruction != null ? instruction : sug.instruction, includeBrief: brief });
    }
    return this.sendToGroup(group.id, {
      targetThreadIds: [sug.toThreadId],
      text: instruction != null ? String(instruction) : sug.instruction,
      includeBrief: brief,
      handoffFrom: { name: sug.fromName, role: sug.fromRole, backend: sug.fromBackend, title: '', text: sug.sourceText, threadId: sug.fromThreadId, isSummary: sug.type === 'summary' },
    });
  }

  /** Send each target its own text: background members in parallel, foreground ones one at a time. */
  async deliver(group, list, { kind = 'mention', label = '发送给 %TARGETS%', sources = [null] } = {}) {
    const recipients = new Map(group.members.map(m => [m.threadId, m]));
    const send = async ({ threadId, text, requestId }) => {
      const member = this.groups.find(g => g.id === group.id)?.members.find(m => m.threadId === threadId);
      if (!member) return { threadId, ok: false, error: '成员已离开群组' };
      try {
        const res = await this.withGroupTransfer(group, sources, threadId, () => this.dispatchCommand({
          action: 'turn.start',
          threadId,
          args: { threadId, text, requestId, backend: member?.backend, driverMode: member?.driverMode === 'auto' ? undefined : member?.driverMode },
        }));
        return { threadId, name: member.name, role: member.role, ok: true, result: res.result, minimizedForeground: res.minimizedForeground };
      } catch (err) {
        return { threadId, name: member.name, role: member.role, ok: false, error: err.message || String(err) };
      }
    };
    const fg = list.filter((it) => this.isForegroundMember(group.members.find((m) => m.threadId === it.threadId)));
    const bg = list.filter((it) => !fg.includes(it));
    const results = [];
    await Promise.all([
      ...bg.map(async (it) => { results.push(await send(it)); }),
      (async () => { for (const it of fg) results.push(await this.foregroundSerial(() => send(it))); })(),
    ]);
    const outcome = { ok: results.some(r => r.ok), results, minimizedForeground: results.some(r => r.minimizedForeground) };
    if (!this.groups.includes(group)) return outcome;
    const labels = list.map((it) => {
      const m = recipients.get(it.threadId);
      return m ? `@${memberLabel(m)}(${AGENT_NAMES[m.backend] || m.backend})` : it.threadId;
    }).join('、');
    const failed = results.filter((r) => !r.ok);
    const logEntry = this.appendGroupLog(group, {
      kind,
      text: label.replace('%TARGETS%', labels) + (failed.length ? `，${failed.map((r) => r.name || r.role || r.threadId).join('、')} 没发出去` : ''),
    });
    const communicationLogSaved = this.recordCommunication(group, logEntry, list.filter(item => results.some(result => result.ok && result.threadId === item.threadId)));
    return { ...outcome, communicationLogSaved };
  }

  /**
   * The same request to 2–4 agents or models at once (T3 Code's multi-model
   * send). Each target may set its own model, effort and permission mode; a
   * target that fails is reported instead of silently dropped.
   */
  async broadcastCompare({ prompt, cwd, targets = [], name = '', attachments = [] }) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) throw new Error('请输入要同时对比的问题或需求');
    if (!Array.isArray(targets) || targets.length < 2) throw new Error('请至少选择 2 个智能体进行对比');
    const chosen = targets.slice(0, COMPARE_MAX_TARGETS);
    const text = cleanPrompt;
    const letters = ['A', 'B', 'C', 'D'];
    const colors = ['#2a78d6', '#d9773a', '#1baf7a', '#6250d6'];
    const run = async (t, i) => {
      const backend = String(t.backend || 'codex');
      const driverMode = t.driverMode === 'foreground' || t.driverMode === 'background' ? t.driverMode : undefined;
      const label = `${AGENT_NAMES[backend] || backend}${t.model ? ` · ${t.model}` : ''}`;
      try {
        let threadId = t.threadId ? String(t.threadId) : '';
        if (threadId) {
          if (t.model || t.effort || t.permissionMode) {
            await this.applyMemberSettings(threadId, { model: t.model || undefined, effort: t.effort || undefined, permissionMode: t.permissionMode || undefined, executionMode: driverMode });
          }
          await this.dispatchCommand({ action: 'turn.start', threadId, args: { threadId, text, attachments, backend, driverMode } });
        } else {
          const res = await this.dispatchCommand({
            action: 'thread.newWithTurn',
            args: {
              backend, cwd: cwd || this.connector?.config?.workspace || '', text, attachments, driverMode,
              ...(t.model ? { model: t.model } : {}), ...(t.effort ? { effort: t.effort } : {}),
              ...(t.permissionMode ? { permissionMode: t.permissionMode, mode: t.permissionMode } : {}),
            },
          });
          threadId = res?.result?.threadId || res?.result?.thread?.id || res?.result?.id || '';
          if (!threadId) throw new Error('电脑没有返回新会话');
        }
        return { ok: true, index: i, label, member: { threadId, backend, role: t.role || `方案 ${letters[i]}`, color: colors[i], driverMode: driverMode || 'auto' } };
      } catch (err) {
        return { ok: false, index: i, label, error: err?.message || String(err) };
      }
    };
    const fg = [], bg = [];
    chosen.forEach((t, i) => (this.isForegroundMember({ ...t, backend: t.backend || 'codex' }) ? fg : bg).push([t, i]));
    const results = [];
    await Promise.all([
      ...bg.map(async ([t, i]) => { results.push(await run(t, i)); }),
      (async () => { for (const [t, i] of fg) results.push(await this.foregroundSerial(() => run(t, i))); })(),
    ]);
    results.sort((a, b) => a.index - b.index);
    const createdMembers = results.filter((r) => r.ok).map((r) => r.member);
    const failures = results.filter((r) => !r.ok).map((r) => ({ label: r.label, error: r.error }));
    if (!createdMembers.length) throw new Error(`均未确认送达：${failures.map((f) => `${f.label}（${f.error}）`).join('；')}`);
    const group = this.createGroup({
      kind: 'compare',
      name: name || `对比：${cleanPrompt.slice(0, 18)}`,
      goal: cleanPrompt.slice(0, 200),
      members: createdMembers,
    });
    if (failures.length) this.appendGroupLog(group, { kind: 'system', text: `未确认送达：${failures.map(f => f.label + '（' + f.error + '）').join('；').slice(0, 800)}` });
    return { group, members: createdMembers, failures };
  }

  async forkContext({ sourceThreadId, targetBackend, targetDriverMode = null, instruction = '', cwd = '', maxTurns = 6, model = '', effort = '', permissionMode = '' }) {
    if (!sourceThreadId || !targetBackend) throw new Error('缺少源会话或目标智能体');
    const allThreads = await this.readLocalThreads({ includeArchived: true });
    const src = allThreads.find((t) => t.id === sourceThreadId);
    const { items } = await this.readLocalItems(sourceThreadId, { limit: 60 });
    const convo = items
      .filter((it) => (it.type === 'userMessage' || it.type === 'agentMessage') && it.text.trim())
      .slice(-Math.max(2, Math.min(12, Number(maxTurns) || 6)))
      .map((it) => ({ role: it.type === 'userMessage' ? 'user' : 'assistant', text: it.text }));
    const prompt = buildForkContextPrompt({
      sourceBackend: src?.backend || this.connector?.threadBackendId?.(sourceThreadId) || 'codex',
      sourceTitle: src?.title || '',
      cwd: cwd || src?.cwd || '',
      turns: convo,
      instruction,
    });
    const res = await this.dispatchCommand({
      action: 'thread.newWithTurn',
      args: {
        backend: targetBackend,
        cwd: cwd || src?.cwd || this.connector?.config?.workspace || '',
        text: prompt,
        driverMode: targetDriverMode || undefined,
        ...(model ? { model } : {}), ...(effort ? { effort } : {}),
        ...(permissionMode ? { permissionMode, mode: permissionMode } : {}),
      },
    });
    const newThreadId = res?.result?.threadId || res?.result?.thread?.id || res?.result?.id;
    if (!newThreadId) throw new Error('接手的智能体没有返回新会话，请先核对会话列表');
    return {
      newThreadId,
      targetBackend,
      promptPreview: prompt.slice(0, 240),
      result: res.result,
    };
  }

  async openDesktopWindow({ backend, threadId = '', title = '' } = {}) {
    if (!['claude', 'codex', 'antigravity'].includes(backend)) {
      throw new Error(`该智能体（${AGENT_NAMES[backend] || backend}）暂不支持直接唤起原桌面窗口`);
    }
    if (backend === 'antigravity' && !this.connector?.antigravityAcpRunning?.has?.(threadId)) {
      this.connector?.releaseAntigravityAcpSession?.(threadId, 'open_desktop_window');
    }
    if (process.platform === 'win32' && !process.env.NODE_TEST_CONTEXT) {
      let deepLink = '';
      let procNames = [];
      if (backend === 'claude') {
        const meta = this.connector?.claudeThreads?.get?.(threadId);
        const desktopId = meta?.desktopId || (String(threadId).startsWith('local_') ? threadId : '');
        if (desktopId && /^[A-Za-z0-9_-]{6,80}$/.test(desktopId)) {
          deepLink = `claude://claude.ai/epitaxy/${desktopId}`;
        }
        procNames = ['Claude'];
      } else if (backend === 'codex') {
        if (threadId && /^[A-Za-z0-9_-]{6,80}$/.test(threadId)) {
          deepLink = `codex://threads/${threadId}`;
        }
        procNames = ['Codex', 'ChatGPT'];
      } else if (backend === 'antigravity') {
        procNames = ['Antigravity'];
      }

      const ps = [
        'Add-Type -TypeDefinition @"',
        'using System;',
        'using System.Runtime.InteropServices;',
        'public class KhWinFocus {',
        '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);',
        '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
        '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
        '  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);',
        '  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);',
        '}',
        '"@',
        '$link = $env:KHLINK_OPEN_LINK',
        'if ($link) { try { Start-Process $link } catch {} }',
        '$names = ($env:KHLINK_OPEN_PROCS -split ",") | Where-Object { $_ }',
        '$found = $null',
        'for ($i = 0; $i -lt 12 -and -not $found; $i++) {',
        '  foreach ($n in $names) {',
        '    $p = Get-Process -Name $n -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1',
        '    if ($p) { $found = $p; break }',
        '  }',
        '  if (-not $found) { Start-Sleep -Milliseconds 150 }',
        '}',
        'if (-not $found) { Write-Output "NOT_FOUND"; exit 0 }',
        '$h = $found.MainWindowHandle',
        'if ([KhWinFocus]::IsIconic($h)) { [KhWinFocus]::ShowWindow($h, 9) | Out-Null; Start-Sleep -Milliseconds 120 }',
        '[KhWinFocus]::keybd_event(0x87, 0, 0, [UIntPtr]::Zero)',
        '[KhWinFocus]::BringWindowToTop($h) | Out-Null',
        '[KhWinFocus]::SetForegroundWindow($h) | Out-Null',
        '[KhWinFocus]::keybd_event(0x87, 0, 2, [UIntPtr]::Zero)',
        'Write-Output "OK"',
      ].join('\n');

      const out = await new Promise((resolve, reject) => {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
          {
            windowsHide: true,
            timeout: 15_000,
            env: { ...process.env, KHLINK_OPEN_LINK: deepLink, KHLINK_OPEN_PROCS: procNames.join(',') },
          },
          (error, stdout) => (error ? reject(error) : resolve(String(stdout || '').trim())),
        );
      });
      if (out === 'NOT_FOUND' && !deepLink) {
        throw new Error(`电脑上没有找到正在运行的 ${AGENT_NAMES[backend] || backend} 窗口`);
      }
      if (backend === 'antigravity' && threadId) {
        const script = path.join(__dirname, '..', 'scripts', 'antigravity-send.ps1');
        if (fs.existsSync(script)) {
          const agTitle = title || this.connector?.antigravityThreads?.get?.(threadId)?.title || '';
          const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Mode', 'open', '-ConversationId', threadId];
          if (agTitle) args.push('-TitleB64', Buffer.from(String(agTitle), 'utf8').toString('base64'));
          execFile('powershell.exe', args, { windowsHide: true, timeout: 20_000 }, () => {});
        }
      }
      return { ok: true, backend, driverMode: 'foreground', minimizedForeground: false, result: { opened: true, status: out || 'OK' } };
    }
    if (backend === 'claude' && typeof this.connector.openClaudeOnDesktop === 'function') {
      const result = await this.connector.openClaudeOnDesktop(threadId);
      return { ok: true, backend, driverMode: 'foreground', minimizedForeground: false, result };
    }
    if (backend === 'codex' && typeof this.connector.openCodexThreadOnDesktop === 'function') {
      const result = await this.connector.openCodexThreadOnDesktop({ threadId, title: title || null });
      return { ok: true, backend, driverMode: 'foreground', minimizedForeground: false, result };
    }
    throw new Error(`该智能体（${AGENT_NAMES[backend] || backend}）暂不支持直接唤起原桌面窗口`);
  }

  readImage({ threadId = '', ref = '' } = {}) {
    const cleanRef = String(ref || '').trim();
    if (!cleanRef) throw new Error('缺少图片标识');
    const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
    if (cleanRef.startsWith('queue-image:')) {
      const match = /^queue-image:([^:]+):(\d+)$/.exec(cleanRef);
      const row = threadId && match && this.queueItemsForThread(threadId).find(item => item.id === decodeURIComponent(match[1]));
      const index = Number(match?.[2]);
      const attachment = row?.attachments?.[index];
      if (!attachment || !isImageAttachment(attachment)) throw new Error('这张图片已离开当前队列');
      let file;
      if (attachment.attachmentId) {
        file = this.connector.attachmentStore?.resolve(attachment.attachmentId, threadId);
      } else {
        const local = [this.connector.followups?.get?.(row.id), this.connector.sendReceipts?.get?.(row.requestId || row.id)]
          .find(record => record?.threadId === threadId && record.attachments?.[index]?.path);
        let source = local?.attachments[index];
        if (!source) {
          // Antigravity persists the ordered image paths separately from the
          // public attachment metadata. Non-image files do not occupy a slot.
          const meta = this.connector.antigravityThreads?.get(threadId);
          const entry = [...(meta?.queue || []), ...(meta?.deliveries || [])].find(item => item.id === row.id);
          const ordinal = row.attachments.slice(0, index).filter(isImageAttachment).length;
          source = { path: entry?.imagePaths?.[ordinal], name: entry?.attachments?.[index]?.name };
        }
        if (source.name !== attachment.name || !source.path) throw new Error('缺少这张排队图片的预览');
        [file] = this.workbenchAttachments([source]);
      }
      if (!file || file.size > MAX_ATTACHMENT_BYTES) throw new Error('当前图片无法预览或超过 20 MB');
      const bytes = fs.readFileSync(file.path);
      const mimeType = detectImageMime(bytes);
      if (!mimeType) throw new Error('图片格式不受支持');
      return { ref: cleanRef, mimeType, bytes: bytes.length, dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}` };
    }
    if (cleanRef.startsWith('wb-upload:')) {
      const rel = cleanRef.slice('wb-upload:'.length);
      if (!/^\d{4}-\d\d-\d\d\/[0-9a-f]{8}-[^\\/:]+?\.(png|jpe?g|gif|webp|bmp)$/i.test(rel)) throw new Error('无效的历史图片');
      const [file] = this.workbenchAttachments([{ path: path.join(this.configDir, 'workbench-attachments', rel) }]);
      const bytes = fs.readFileSync(file.path);
      const mimeType = detectImageMime(bytes);
      if (!mimeType) throw new Error('历史图片格式不受支持');
      return { ref: cleanRef, mimeType, bytes: bytes.length, dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}` };
    }
    if (/^[0-9a-f]{64}$/.test(cleanRef) && this.connector?.historyImages) {
      const found = this.connector.historyImages.find?.(cleanRef);
      if (found) {
        const size = fs.statSync(found.file).size;
        if (size > MAX_IMAGE_BYTES) throw new Error('图片超过 16 MB 预览上限');
        const buf = fs.readFileSync(found.file);
        const mimeType = found.mimeType || 'image/png';
        return { ref: cleanRef, mimeType, bytes: buf.length, dataUrl: `data:${mimeType};base64,${buf.toString('base64')}` };
      }
      if (typeof this.connector.historyImages.read === 'function') {
        const chunks = [];
        let offset = 0;
        let mimeType = 'image/png';
        for (let i = 0; i < 40; i++) {
          const part = this.connector.historyImages.read(cleanRef, offset, 512 * 1024);
          if (part?.mimeType) mimeType = part.mimeType;
          const b = Buffer.from(part?.data || '', 'base64');
          chunks.push(b);
          offset += b.length;
          if (offset > MAX_IMAGE_BYTES) throw new Error('图片超过 16 MB 预览上限');
          if (!b.length || part?.eof) break;
        }
        const buf = Buffer.concat(chunks);
        return { ref: cleanRef, mimeType, bytes: buf.length, dataUrl: `data:${mimeType};base64,${buf.toString('base64')}` };
      }
    }
    if (threadId && typeof this.connector?.claudeTranscriptImage === 'function') {
      const chunks = [];
      let offset = 0;
      let mimeType = 'image/png';
      for (let i = 0; i < 40; i++) {
        const part = this.connector.claudeTranscriptImage({ threadId, ref: cleanRef, offset, size: 512 * 1024 });
        if (part?.mimeType) mimeType = part.mimeType;
        const b = Buffer.from(part?.data || '', 'base64');
        chunks.push(b);
        offset += b.length;
        if (offset > MAX_IMAGE_BYTES) throw new Error('图片超过 16 MB 预览上限');
        if (!b.length || part?.eof) break;
      }
      const buf = Buffer.concat(chunks);
      return { ref: cleanRef, mimeType, bytes: buf.length, dataUrl: `data:${mimeType};base64,${buf.toString('base64')}` };
    }
    throw new Error('这张图片已不在电脑上或暂不支持读取');
  }

  readProjectFile({ filePath = '', cwd = '' } = {}) {
    let raw = String(filePath || '').trim();
    if (!raw) throw new Error('文件路径为空');
    if (/^file:\/\//i.test(raw)) {
      try {
        raw = decodeURIComponent(raw.replace(/^file:\/\/\//i, '').replace(/^file:\/\//i, ''));
        if (/^\/[a-zA-Z]:\//.test(raw)) raw = raw.slice(1);
      } catch {
        raw = raw.replace(/^file:\/\/\//i, '').replace(/^file:\/\//i, '');
      }
    }
    const cleanCwd = String(cwd || '').trim();
    const pathInside = (child, parent) => {
      const a = path.resolve(child);
      const b = path.resolve(parent);
      const rel = path.relative(
        process.platform === 'win32' ? b.toLowerCase() : b,
        process.platform === 'win32' ? a.toLowerCase() : a,
      );
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    };
    const blockedDirs = [];
    for (const dir of [
      this.configDir,
      this.connector?.config?.configFile ? path.dirname(this.connector.config.configFile) : null,
    ]) {
      const d = String(dir || '').trim();
      if (!d) continue;
      let resolved = path.resolve(d);
      try { resolved = fs.realpathSync(d); } catch {}
      if (!blockedDirs.some((r) => r.toLowerCase() === resolved.toLowerCase())) blockedDirs.push(resolved);
    }
    const isSensitive = (targetPath) => {
      if (blockedDirs.some((dir) => pathInside(targetPath, dir))) return true;
      const norm = String(targetPath || '').replace(/\\/g, '/').toLowerCase();
      const base = path.basename(norm);
      if (['.env', '.env.local', '.env.production', '.env.development', '.npmrc', '.netrc', '.git-credentials',
        'id_rsa', 'id_ed25519', 'auth.json', 'credentials.json', 'send-receipts.dat', 'session.json',
        'android-signing.json'].includes(base)) {
        return true;
      }
      if (/^\.env\./.test(base) || /\.(pem|key|p12|pfx|jks|keystore)$/i.test(base)) return true;
      if (norm.includes('/.secrets/') || norm.includes('/.ssh/') ||
          norm.includes('/.aws/credentials') || norm.includes('/.config/gh/hosts.yml') ||
          norm.includes('/fengzhuagentbridge/config.json') || norm.includes('/khlink/session.json')) {
        return true;
      }
      return false;
    };

    const allowedRoots = [];
    const addRoot = (dir) => {
      const d = String(dir || '').trim();
      if (!d) return;
      try {
        const real = fs.realpathSync(d);
        if (!allowedRoots.some((r) => r.toLowerCase() === real.toLowerCase())) allowedRoots.push(real);
      } catch { /* ignore */ }
    };
    addRoot(this.connector?.config?.workspace);
    for (const t of this.connector?.cachedThreads?.() || []) {
      addRoot(t?.cwd || t?.workdir);
    }
    for (const map of [
      this.connector?.claudeThreads,
      this.connector?.antigravityThreads,
      this.connector?.piThreads,
      this.connector?.hermesThreads,
      this.connector?.dshThreads,
    ]) {
      for (const meta of map?.values?.() || []) addRoot(meta?.cwd || meta?.workdir);
    }
    let directHistoryLoaded = false;
    const loadDirectHistoryRoots = () => {
      if (directHistoryLoaded) return;
      directHistoryLoaded = true;
      const history = this.connector?.directHistory;
      const key = this.connector?.config?.accountKey;
      if (!history?.threads || !key) return;
      for (const row of history.threads.values()) {
        try {
          const val = decryptJson(key, { ...row, kind: 'history.thread', threadId: row.id });
          if (val?.cwd || val?.workdir) addRoot(val.cwd || val.workdir);
        } catch { /* skip */ }
      }
    };

    let trustedCwd = null;
    if (cleanCwd) {
      let realCwd = null;
      try { realCwd = fs.realpathSync(cleanCwd); } catch { realCwd = null; }
      if (realCwd) {
        if (!allowedRoots.some((r) => pathInside(realCwd, r))) loadDirectHistoryRoots();
        if (allowedRoots.some((r) => pathInside(realCwd, r))) trustedCwd = realCwd;
      }
    }

    let target = '';
    let displayPath = raw.replace(/\\/g, '/');
    if (path.isAbsolute(raw)) {
      try { target = fs.realpathSync(raw); } catch { throw new Error(`文件不存在：${raw}`); }
      let matchedRoot = allowedRoots.find((r) => pathInside(target, r));
      const normTarget = target.replace(/\\/g, '/').toLowerCase();
      const isArtifact = (
        normTarget.includes('/.gemini/antigravity/brain/')
        || normTarget.includes('/.gemini/antigravity-khlink/brain/')
        || normTarget.includes('/.gemini/antigravity-cli/brain/')
      )
        && !normTarget.includes('/.system_generated/');
      if (!matchedRoot && !isArtifact) {
        loadDirectHistoryRoots();
        matchedRoot = allowedRoots.find((r) => pathInside(target, r));
        if (!matchedRoot) throw new Error('出于安全限制，手机端仅允许查看当前项目目录内的文件');
      }
      if (matchedRoot) {
        displayPath = path.relative(matchedRoot, target).replace(/\\/g, '/') || path.basename(target);
      }
    } else {
      if (cleanCwd && !trustedCwd) {
        throw new Error('出于安全限制，手机端仅允许查看当前项目目录内的文件');
      }
      const baseRoot = trustedCwd || allowedRoots[0];
      if (!baseRoot) throw new Error('当前会话没有关联的项目目录');
      try { target = fs.realpathSync(path.resolve(baseRoot, raw)); } catch { throw new Error(`文件不存在：${raw}`); }
      if (!pathInside(target, baseRoot) || !allowedRoots.some((r) => pathInside(target, r))) {
        throw new Error('禁止读取项目目录以外的文件');
      }
      displayPath = path.relative(baseRoot, target).replace(/\\/g, '/') || raw.replace(/\\/g, '/');
    }

    if (isSensitive(target)) throw new Error('该文件包含敏感凭据，已阻止预览');
    const stat = fs.statSync(target);
    if (!stat.isFile()) throw new Error('目标路径不是可预览的文件');

    const ext = path.extname(target).replace(/^\./, '').toLowerCase();
    const imageMimes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml' };
    if (imageMimes[ext]) {
      const MAX_IMG = 4 * 1024 * 1024;
      if (stat.size > MAX_IMG) throw new Error('图片超过 4 MB 预览上限');
      const buf = fs.readFileSync(target);
      return {
        path: displayPath,
        fullPath: target,
        name: path.basename(target),
        ext,
        size: stat.size,
        isImage: true,
        dataUrl: `data:${imageMimes[ext]};base64,${buf.toString('base64')}`,
      };
    }

    const MAX_TEXT_BYTES = 128 * 1024;
    const truncated = stat.size > MAX_TEXT_BYTES;
    const readLen = Math.min(stat.size, MAX_TEXT_BYTES);
    const fd = fs.openSync(target, 'r');
    let buf;
    try {
      buf = Buffer.alloc(readLen);
      if (readLen > 0) fs.readSync(fd, buf, 0, readLen, 0);
    } finally {
      fs.closeSync(fd);
    }
    const sample = buf.subarray(0, Math.min(buf.length, 4096));
    if (sample.includes(0)) throw new Error('暂不支持预览二进制文件');
    const text = buf.toString('utf8');
    return {
      path: displayPath,
      fullPath: target,
      name: path.basename(target),
      ext,
      size: stat.size,
      isImage: false,
      text,
      truncated,
      lineCount: text ? text.split(/\r?\n/).length : 0,
    };
  }

  async handleHttp(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    if (!pathname.startsWith('/workbench')) return false;

    const readBody = async (limit = MAX_BODY_BYTES) => {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > limit) throw new Error('请求体超过大小限制');
        chunks.push(bytes);
      }
      return size ? JSON.parse(Buffer.concat(chunks, size).toString('utf8')) : {};
    };

    try {
      // Interactive sign-in is only available to the local, authenticated desktop.
      let value;
      if (pathname === '/workbench/antigravity/sign-in' && req.method === 'POST') {
        value = await this.antigravitySignIn.start();
      } else if (pathname === '/workbench/antigravity/sign-in' && req.method === 'GET') {
        value = await this.antigravitySignIn.status(url.searchParams.get('refresh') === '1');
      } else {
        value = await this.routeRequest(req.method, url, readBody, { req });
      }
      if (res.writableEnded || res.destroyed) return true;
      res.writeHead(200);
      res.end(JSON.stringify(value));
    } catch (error) {
      if (res.writableEnded || res.destroyed) return true;
      res.writeHead(error.statusCode || 400);
      res.end(JSON.stringify({ error: error?.message || String(error) }));
    }
    return true;
  }

  async routeRequest(method, url, readBody, { claudeEnabled = true, req = null } = {}) {
    this._lastClientAt = Date.now();
    const pathname = url.pathname;
    let value;
    if (method === 'GET' && pathname === '/workbench/bootstrap') {
      value = await this.bootstrap();
    } else if (method === 'GET' && pathname === '/workbench/threads') {
      value = { threads: await this.readLocalThreads({ includeArchived: url.searchParams.get('archived') === '1' }) };
    } else if (method === 'GET' && /^\/workbench\/threads\/([^/]+)\/items$/.test(pathname)) {
      const id = decodeURIComponent(RegExp.$1);
      const limit = Number(url.searchParams.get('limit')) || 120;
      const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : null;
      if (before === null) await this.syncLocalThread(id, url.searchParams.get('sync') === '1');
      value = await this.readLocalItems(id, { limit, before });
    } else if (method === 'GET' && pathname === '/workbench/image') {
      value = this.readImage({
        threadId: url.searchParams.get('threadId') || '',
        ref: url.searchParams.get('ref') || '',
      });
    } else if (method === 'GET' && pathname === '/workbench/file') {
      value = this.readProjectFile({
        filePath: url.searchParams.get('path') || '',
        cwd: url.searchParams.get('cwd') || '',
      });
    } else if (method === 'GET' && pathname === '/workbench/events') {
      value = await this.waitEvents(url.searchParams.get('since'), url.searchParams.get('timeout'), { req });
    } else if ((method === 'GET' || method === 'POST') && pathname === '/workbench/driver-settings') {
      value = this.driverSettings(claudeEnabled, method === 'POST' ? await readBody() : undefined);
    } else if (method === 'GET' && pathname === '/workbench/prefs') {
      value = this.prefs;
    } else if (method === 'POST' && pathname === '/workbench/prefs') {
      const patch = await readBody();
      this.savePrefs(sanitizePrefs({ ...this.prefs, ...patch, codexThreadModes: this.prefs.codexThreadModes }));
      value = this.prefs;
    } else if (method === 'POST' && pathname === '/workbench/command') {
      const command = await readBody();
      try {
        value = await this.dispatchCommand(command);
      } catch (error) {
        if (!command.deliveryReceipt || error.delivery !== 'not_sent') throw error;
        value = { ok: false, delivery: 'not_sent', code: error.code, error: error.message };
      }
    } else if (method === 'POST' && pathname === '/workbench/group-plans') {
      value = this.groupPlans.start(await readBody(32768), claudeEnabled);
    } else if (method === 'GET' && /^\/workbench\/group-plans\/([a-z0-9-]+)$/.test(pathname)) {
      const job = this.groupPlans.get(RegExp.$1);
      value = this.groupPlans.result(job, claudeEnabled);
    } else if (method === 'POST' && /^\/workbench\/group-plans\/([a-z0-9-]+)\/create$/.test(pathname)) {
      value = this.groupPlans.confirm(RegExp.$1, claudeEnabled);
    } else if (method === 'GET' && pathname === '/workbench/groups') {
      value = { groups: url.searchParams.get('archived') === '1' ? this.groups : this.groups.filter(g => !g.archived), storageScope: this.storageScope() };
    } else if (method === 'POST' && pathname === '/workbench/groups') {
      value = this.createGroup(await readBody());
    } else if (method === 'GET' && /^\/workbench\/groups\/([^/]+)\/timeline$/.test(pathname)) {
      const groupId = decodeURIComponent(RegExp.$1);
      let beforeByThread = null;
      if (url.searchParams.has('before')) {
        try { beforeByThread = JSON.parse(url.searchParams.get('before')); }
        catch { throw new Error('历史分页参数无效'); }
      }
      value = await this.groupTimeline(groupId, { limitPerMember: Number(url.searchParams.get('limit')) || 40, detail: url.searchParams.get('detail') === '1', beforeByThread });
    } else if (method === 'POST' && /^\/workbench\/groups\/([^/]+)\/send$/.test(pathname)) {
      value = await this.sendToGroup(decodeURIComponent(RegExp.$1), await readBody());
    } else if (method === 'POST' && /^\/workbench\/groups\/([^/]+)\/relays\/([^/]+)$/.test(pathname)) {
      value = await this.resolveRelaySuggestion(decodeURIComponent(RegExp.$1), decodeURIComponent(RegExp.$2), await readBody());
    } else if (method === 'PATCH' && /^\/workbench\/groups\/([^/]+)$/.test(pathname)) {
      value = this.updateGroup(decodeURIComponent(RegExp.$1), await readBody());
    } else if (method === 'DELETE' && /^\/workbench\/groups\/([^/]+)$/.test(pathname)) {
      value = this.deleteGroup(decodeURIComponent(RegExp.$1));
    } else if (method === 'GET' && /^\/workbench\/backends\/([^/]+)\/options$/.test(pathname)) {
      value = await this.readBackendOptions(decodeURIComponent(RegExp.$1), { driverMode: url.searchParams.get('driverMode') || '' });
    } else if (method === 'GET' && /^\/workbench\/threads\/([^/]+)\/settings$/.test(pathname)) {
      const id = decodeURIComponent(RegExp.$1);
      const driverMode = url.searchParams.get('driverMode') || '';
      value = url.searchParams.get('driver') === '1' && await this.threadBackend(id) === 'codex'
        ? { threadId: id, backend: 'codex', ...this.codexDriverSettings(id) } : await this.readMemberSettings(id, { driverMode });
    } else if (method === 'POST' && /^\/workbench\/threads\/([^/]+)\/settings$/.test(pathname)) {
      const id = decodeURIComponent(RegExp.$1);
      value = await this.applyMemberSettings(id, await readBody());
    } else if (method === 'POST' && /^\/workbench\/threads\/([^/]+)\/mute$/.test(pathname)) {
      const id = decodeURIComponent(RegExp.$1);
      const body = await readBody();
      if (typeof this.connector?.setThreadMuted !== 'function') {
        throw new Error('当前连接器暂不支持对话免打扰同步');
      }
      value = this.connector.setThreadMuted(id, Boolean(body?.muted), Number(body?.changedAt) || Date.now());
    } else if (method === 'POST' && /^\/workbench\/groups\/([^/]+)\/members$/.test(pathname)) {
      const id = decodeURIComponent(RegExp.$1);
      value = await this.addExistingMember(id, await readBody(), { claudeEnabled });
    } else if (method === 'POST' && /^\/workbench\/groups\/([^/]+)\/members\/new$/.test(pathname)) {
      const id = decodeURIComponent(RegExp.$1);
      value = await this.addNewMember(id, await readBody());
    } else if (method === 'PATCH' && /^\/workbench\/groups\/([^/]+)\/members\/([^/]+)$/.test(pathname)) {
      const id = decodeURIComponent(RegExp.$1); const tid = decodeURIComponent(RegExp.$2);
      value = this.updateMember(id, tid, await readBody());
    } else if (method === 'POST' && pathname === '/workbench/groups/import/preview') {
      value = await this.previewGroupSpec(String((await readBody()).text || ''));
    } else if (method === 'POST' && pathname === '/workbench/groups/import') {
      value = await this.importGroupSpec(String((await readBody()).text || ''));
    } else if (method === 'POST' && /^\/workbench\/groups\/([^/]+)\/export$/.test(pathname)) {
      value = await this.exportGroupSpec(decodeURIComponent(RegExp.$1));
    } else if (method === 'GET' && /^\/workbench\/groups\/([^/]+)\/collab\/overview$/.test(pathname)) {
      value = await this.collaborationOverview(decodeURIComponent(RegExp.$1));
    } else if (method === 'GET' && /^\/workbench\/groups\/([^/]+)\/collab\/document$/.test(pathname)) {
      value = await this.collaborationDocument(decodeURIComponent(RegExp.$1), url.searchParams.get('path'));
    } else if (method === 'GET' && /^\/workbench\/groups\/([^/]+)\/collab$/.test(pathname)) {
      value = await this.collabInfo(decodeURIComponent(RegExp.$1));
    } else if (method === 'POST' && /^\/workbench\/groups\/([^/]+)\/summary-handoff$/.test(pathname)) {
      const id = decodeURIComponent(RegExp.$1);
      value = await this.requestHandoffSummary(id, await readBody());
    } else if (method === 'POST' && pathname === '/workbench/attachments') {
      value = await this.saveAttachment(await readBody(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 8192));
    } else if (method === 'POST' && pathname === '/workbench/broadcast-compare') {
      value = await this.broadcastCompare(await readBody());
    } else if (method === 'POST' && pathname === '/workbench/fork-context') {
      value = await this.forkContext(await readBody());
    } else {
      throw Object.assign(new Error('未知的工作台接口'), { statusCode: 404 });
    }
    return value;
  }
}

module.exports = {
  WorkbenchApi,
  DEFAULT_PREFS,
  ROLE_PRESETS,
  sanitizePrefs,
  buildHandoffPrompt,
  buildForkContextPrompt,
  catalogModels,
  effortOptions,
  stripLogBody,
  parseDispatch,
  turnOps,
  opsSection,
  GROUP_MODES,
  inScope,
  relPath,
  validateGroupSpec,
  repoRoot,
  CODEX_PERMISSION_MODES,
  CLAUDE_PERMISSION_MODES,
};
