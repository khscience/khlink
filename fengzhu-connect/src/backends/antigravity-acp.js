'use strict';
// Official Google Antigravity ACP (`agy acp`) stdio JSON-RPC client.
//
// Security & ToS compliance invariant:
//   - Launches ONLY the user's locally installed, unmodified official `agy` binary.
//   - Sends honest clientInfo (`khLink`) and standard ACP JSON-RPC messages.
//   - Never reads, copies, intercepts, or transmits any OAuth token or API key;
//     authentication stays strictly inside the official `agy` runtime.
//   - Uses an isolated `--app-data-dir antigravity-khlink` beside
//     `~/.gemini/antigravity` with directory junctions/symlinks ONLY for
//     `conversations/`, `annotations/`, and `brain/` so old and new
//     conversations share one unified store without colliding with Antigravity
//     Desktop's `builtin/`, `conversation_summaries.db`, or runtime state.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const readline = require('node:readline');
const { EventEmitter } = require('node:events');

const REQUEST_TIMEOUT_MS = 60_000;
const INIT_TIMEOUT_MS = 60_000;
const AUTH_TIMEOUT_MS = 60_000;
const INIT_ATTEMPT_TIMEOUTS_MS = Object.freeze([15_000, 30_000]);
const AUTH_ATTEMPT_TIMEOUTS_MS = Object.freeze([20_000, 35_000]);
const PROMPT_TIMEOUT_MS = 6 * 60 * 60_000;
const OPEN_MODEL_MIN_VERSION = [1, 5, 1];
const ANTIGRAVITY_ACP_MIN_VERSION = OPEN_MODEL_MIN_VERSION.join('.');
const STEER_MIN_VERSION = [1, 5, 0];

const AUTH_URL_PREFIX = 'Open the following link to authenticate the ACP server: ';
const NO_BROWSER_PREFIX = 'No browser is available here';

const LEVEL_NAMES = Object.freeze({
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  extra: '超高',
  max: '最高',
});

// Permission modes supported by Antigravity ACP sessions.
// `Default`, `Auto`, `Accept Edits`, `Plan` map to native ACP session modes;
// `Request Review` stays in native `default` and prompts on every request;
// `Turbo` stays in native `auto` (or `default` fallback) and auto-approves requests.
const ACP_PERMISSION_PRESETS = Object.freeze([
  { value: 'Request Review', name: '逐条审批', description: '每条敏感操作都要你批准', acpMode: 'default' },
  { value: 'Default', name: '默认', description: '编辑和命令前先问你', acpMode: 'default' },
  { value: 'Accept Edits', name: '自动改文件', description: '工作区改文件免确认，命令前仍问你', acpMode: 'accept-edits' },
  { value: 'Auto', name: '自动', description: '自动批准安全和编辑操作，高风险操作前问你', acpMode: 'auto' },
  { value: 'Plan', name: '只做计划', description: '先制定计划，不直接改动代码', acpMode: 'plan' },
  { value: 'Turbo', name: '全自动', description: '自动批准所有权限请求，不再打断', acpMode: 'auto', autoApprove: true },
]);

const STRIPPED_ENV_KEYS = new Set([
  'ELECTRON_RUN_AS_NODE',
  'CHROME_CRASHPAD_PIPE_NAME',
  'AGY_CLI_DISABLE_AUTO_UPDATE',
]);

class AntigravityAcpError extends Error {
  constructor(message, code, data) {
    super(message);
    this.name = 'AntigravityAcpError';
    this.code = code;
    this.data = data;
  }
}

function parseAgyVersion(version) {
  const match = /^(?:v|agy_acp_server_)?(\d+)\.(\d+)\.(\d+)/.exec(String(version || '').trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function supportsOpenAcpModels(version) {
  const parsed = parseAgyVersion(version);
  return !parsed || compareVersions(parsed, OPEN_MODEL_MIN_VERSION) >= 0;
}

function supportsPromptSteering(version) {
  const parsed = parseAgyVersion(version);
  return Boolean(parsed && compareVersions(parsed, STEER_MIN_VERSION) >= 0);
}

function isExecutableFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readManagedReleaseBinary(baseDir, platform = process.platform, arch = process.arch) {
  if (!baseDir) return null;
  const binName = platform === 'win32' ? 'agy.exe' : 'agy';
  const platformKey = `${platform}-${arch}`;
  const root = path.join(baseDir, 'tools', 'antigravity-acp', platformKey);
  try {
    const active = JSON.parse(fs.readFileSync(path.join(root, 'active.json'), 'utf8'));
    const releaseId = String(active?.releaseId || '').trim();
    if (/^[a-f0-9]{64}$/i.test(releaseId)) {
      const candidate = path.join(root, 'versions', releaseId, binName);
      if (isExecutableFile(candidate)) return candidate;
    }
  } catch {}
  try {
    const versionsDir = path.join(root, 'versions');
    const dirs = fs.readdirSync(versionsDir, { withFileTypes: true })
      .filter((ent) => ent.isDirectory())
      .map((ent) => {
        const candidate = path.join(versionsDir, ent.name, binName);
        try { return { candidate, mtimeMs: fs.statSync(candidate).mtimeMs }; } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (dirs[0] && isExecutableFile(dirs[0].candidate)) return dirs[0].candidate;
  } catch {}
  return null;
}

/**
 * Discovers an installed, unmodified official `agy` binary.
 * Order: explicit config/env -> PATH -> official CLI install dirs -> managed/T3 ACP cache.
 */
function resolveAgyBinary({
  explicitPath = '',
  configDir = '',
  homeDir = os.homedir(),
  env = process.env,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const binName = platform === 'win32' ? 'agy.exe' : 'agy';
  const explicit = String(explicitPath || env.KHLINK_AGY_BIN || '').trim();
  if (explicit && isExecutableFile(explicit)) return { path: explicit, source: 'config' };

  const pathVar = String(env.PATH || env.Path || '');
  const sep = platform === 'win32' ? ';' : ':';
  for (const dir of pathVar.split(sep).map((s) => s.trim()).filter(Boolean)) {
    const candidate = path.join(dir, binName);
    if (isExecutableFile(candidate)) return { path: candidate, source: 'path' };
  }

  const localAppData = env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
  const standardCandidates = platform === 'win32'
    ? [
        path.join(homeDir, '.local', 'bin', 'agy.exe'),
        path.join(homeDir, '.gemini', 'antigravity-cli', 'bin', 'agy.exe'),
        path.join(localAppData, 'Programs', 'Antigravity CLI', 'agy.exe'),
        path.join(localAppData, 'antigravity-cli', 'agy.exe'),
      ]
    : [
        path.join(homeDir, '.local', 'bin', 'agy'),
        path.join(homeDir, '.gemini', 'antigravity-cli', 'bin', 'agy'),
        '/opt/homebrew/bin/agy',
        '/usr/local/bin/agy',
      ];
  for (const candidate of standardCandidates) {
    if (isExecutableFile(candidate)) return { path: candidate, source: 'standard' };
  }

  if (configDir) {
    const managed = readManagedReleaseBinary(configDir, platform, arch);
    if (managed) return { path: managed, source: 'managed' };
  }
  const t3Cached = readManagedReleaseBinary(path.join(homeDir, '.t3'), platform, arch);
  if (t3Cached) return { path: t3Cached, source: 't3-cache' };

  return null;
}

function antigravityAcpHome(desktopHomeDir = '') {
  if (desktopHomeDir) return path.join(path.dirname(desktopHomeDir), 'antigravity-cli');
  return path.join(os.homedir(), '.gemini', 'antigravity-cli');
}

/**
 * Prepares an isolated `--app-data-dir` (`antigravity-khlink`) beside the
 * desktop app's `~/.gemini/antigravity` directory.
 *
 * Only `conversations`, `annotations`, and `brain` are linked via OS directory
 * junctions/symlinks to the desktop home so old and new conversations share
 * one unified store (enabling seamless foreground <-> background switching for
 * EVERY conversation), while `builtin/`, `cache/`, `conversation_summaries.db`,
 * `jetski_state.pbtxt`, and logs stay 100% isolated from Antigravity Desktop.
 */
function prepareUnifiedAcpAppDir(desktopHomeDir = '') {
  const desktopHome = desktopHomeDir || path.join(os.homedir(), '.gemini', 'antigravity');
  const geminiDir = path.dirname(desktopHome);
  const appDataDir = 'antigravity-khlink';
  const acpAppDir = path.join(geminiDir, appDataDir);

  fs.mkdirSync(desktopHome, { recursive: true });
  fs.mkdirSync(acpAppDir, { recursive: true });

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  for (const sub of ['conversations', 'annotations', 'brain']) {
    const target = path.join(desktopHome, sub);
    const link = path.join(acpAppDir, sub);
    fs.mkdirSync(target, { recursive: true });
    let needCreate = true;
    try {
      const lstat = fs.lstatSync(link);
      if (lstat.isSymbolicLink()) {
        const resolvedLink = fs.realpathSync(link);
        const resolvedTarget = fs.realpathSync(target);
        const same = process.platform === 'win32'
          ? resolvedLink.toLowerCase() === resolvedTarget.toLowerCase()
          : resolvedLink === resolvedTarget;
        if (same) {
          needCreate = false;
        } else {
          fs.rmSync(link, { recursive: true, force: true });
        }
      } else if (lstat.isDirectory()) {
        // Only replace an empty leftover directory; never delete user files.
        const entries = fs.readdirSync(link);
        if (entries.length === 0) {
          fs.rmdirSync(link);
        } else {
          needCreate = false;
        }
      }
    } catch {
      // Does not exist yet; create below.
    }
    if (needCreate) {
      fs.symlinkSync(target, link, linkType);
    }
  }

  return { geminiDir, appDataDir, acpAppDir, sharedDesktopHome: desktopHome };
}

function normalizeEffortId(raw) {
  const value = String(raw || '').trim().toLowerCase();
  if (!value) return '';
  if (value === 'extra' || value === 'extra high' || value === 'extra-high') return 'xhigh';
  return value;
}

function normalizeAcpPermission(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const exact = ACP_PERMISSION_PRESETS.find((p) => p.value === text);
  if (exact) return exact.value;
  const key = text.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (key === 'request review' || key === 'manual') return 'Request Review';
  if (key === 'default') return 'Default';
  if (key === 'accept edits' || key === 'acceptedits' || key === 'auto edit') return 'Accept Edits';
  if (key === 'auto') return 'Auto';
  if (key === 'plan') return 'Plan';
  if (key === 'turbo' || key === 'yolo' || key === 'bypasspermissions' || key === 'bypass permissions' || key === 'full access') return 'Turbo';
  return '';
}

function permissionPresetFromAcpMode(modeId, overridePermission = '') {
  const override = normalizeAcpPermission(overridePermission);
  if (override) return override;
  const id = String(modeId || '').trim().toLowerCase();
  if (id === 'accept-edits' || id === 'auto_edit') return 'Accept Edits';
  if (id === 'auto') return 'Auto';
  if (id === 'plan') return 'Plan';
  if (id === 'yolo') return 'Turbo';
  return 'Default';
}

function acpModeForPermission(permissionValue, availableModeIds = null) {
  const normalized = normalizeAcpPermission(permissionValue) || permissionValue;
  const preset = ACP_PERMISSION_PRESETS.find((p) => p.value === normalized)
    || ACP_PERMISSION_PRESETS.find((p) => p.value.toLowerCase() === String(normalized || '').trim().toLowerCase());
  const desired = preset?.acpMode || 'default';
  if (Array.isArray(availableModeIds) && availableModeIds.length && !availableModeIds.includes(desired)) {
    return availableModeIds.includes('default') ? 'default' : availableModeIds[0];
  }
  return desired;
}

/**
 * Splits a combined ACP modelId (e.g. "gemini-4-neon-high") into { baseModelId, effort }
 * using the known base model IDs from configOptions (or trailing effort suffix).
 */
function splitAcpModelVariant(modelId, baseModelIds = []) {
  const raw = String(modelId || '').trim();
  if (!raw) return { baseModelId: '', effort: '' };
  const sortedBases = [...baseModelIds].filter(Boolean).sort((a, b) => b.length - a.length);
  for (const base of sortedBases) {
    if (raw === base) return { baseModelId: base, effort: '' };
    if (raw.startsWith(`${base}-`)) {
      return { baseModelId: base, effort: normalizeEffortId(raw.slice(base.length + 1)) };
    }
  }
  const suffix = raw.match(/^(.*)-(minimal|low|medium|high|xhigh|max)$/i);
  if (suffix) return { baseModelId: suffix[1], effort: normalizeEffortId(suffix[2]) };
  return { baseModelId: raw, effort: '' };
}

/**
 * Resolves a model + effort passed by any caller (ACP slug "gemini-4-neon",
 * variant slug "gemini-4-neon-high", or Desktop display name "Gemini 4 Neon" /
 * "Gemini 4 Neon High") against live ACP `configOptions`.
 */
function resolveAcpModelSelection(rawModel = '', rawEffort = '', configOptions = []) {
  const cleaned = String(rawModel || '').trim().replace(/^antigravity\//i, '');
  let effort = normalizeEffortId(rawEffort);
  if (!cleaned) return { modelId: '', effort };

  const opts = Array.isArray(configOptions) ? configOptions : [];
  const modelOpt = opts.find((o) => o && (o.id === 'model' || o.category === 'model'));
  const entries = Array.isArray(modelOpt?.options) ? modelOpt.options : [];
  const baseIds = entries.map((e) => String(e.value || '').trim()).filter(Boolean);

  // 1. Exact value match
  const exact = entries.find((e) => String(e.value || '').trim().toLowerCase() === cleaned.toLowerCase());
  if (exact) return { modelId: String(exact.value), effort };

  // 2. Variant slug match (e.g. "gemini-4-neon-high")
  const split = splitAcpModelVariant(cleaned, baseIds);
  if (split.baseModelId && baseIds.includes(split.baseModelId)) {
    return { modelId: split.baseModelId, effort: effort || split.effort };
  }

  // 3. Display name match (e.g. "Gemini 4 Neon" or "Gemini 4 Neon High")
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const target = norm(cleaned);
  const byName = entries.find((e) => norm(e.name) === target);
  if (byName) return { modelId: String(byName.value), effort };

  const displaySuffix = target.match(/^(.*?)\s+(minimal|low|medium|high|extra high|extra|xhigh|max)$/i);
  if (displaySuffix) {
    const baseName = displaySuffix[1].trim();
    const matchedBase = entries.find((e) => norm(e.name) === baseName || norm(e.value) === baseName);
    if (matchedBase) {
      return { modelId: String(matchedBase.value), effort: effort || normalizeEffortId(displaySuffix[2]) };
    }
  }

  // 4. A name from before Antigravity renamed it ("Gemini 4 Hydrogen", now
  // "Gemini Hydrogen"): the slug still carries the version.
  const slug = splitAcpModelVariant(cleaned.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), baseIds);
  if (baseIds.includes(slug.baseModelId)) return { modelId: slug.baseModelId, effort: effort || slug.effort };

  // Not offered any more: never sent as if it were an id.
  return { modelId: split.baseModelId || cleaned, effort: effort || split.effort, ...(baseIds.length ? { unknown: true } : {}) };
}

/**
 * Converts ACP `configOptions` / `models` / `modes` into khLink's unified
 * Antigravity catalog shape (`catalog`, `permissionCatalog`, `settings`).
 */
function acpCatalogFromSession({ configOptions = [], models = null, modes = null, permissionOverride = '' } = {}) {
  const opts = Array.isArray(configOptions) ? configOptions : [];
  const modelOpt = opts.find((o) => o && (o.id === 'model' || o.category === 'model'));
  const thoughtOpt = opts.find((o) => o && (o.id === 'thought_level' || o.category === 'thought_level'));
  const modeOpt = opts.find((o) => o && (o.id === 'mode' || o.category === 'mode'));

  const availableVariants = Array.isArray(models?.availableModels) ? models.availableModels : [];
  const baseOptions = Array.isArray(modelOpt?.options) ? modelOpt.options : [];
  const globalEfforts = Array.isArray(thoughtOpt?.options)
    ? thoughtOpt.options.map((e) => ({ id: normalizeEffortId(e.value), name: LEVEL_NAMES[normalizeEffortId(e.value)] || e.name || e.value }))
    : [];

  // Map per-base-model supported efforts from availableModels when present.
  const baseIds = baseOptions.map((o) => String(o.value || '')).filter(Boolean);
  const perModelEfforts = new Map();
  for (const variant of availableVariants) {
    const { baseModelId, effort } = splitAcpModelVariant(variant.modelId, baseIds);
    if (!baseModelId) continue;
    if (!perModelEfforts.has(baseModelId)) perModelEfforts.set(baseModelId, []);
    if (effort && !perModelEfforts.get(baseModelId).includes(effort)) {
      perModelEfforts.get(baseModelId).push(effort);
    }
  }

  let catalogModels = [];
  if (baseOptions.length) {
    catalogModels = baseOptions.map((opt) => {
      const id = String(opt.value || '').trim();
      const name = String(opt.name || id).trim();
      const supported = perModelEfforts.get(id);
      let efforts = [];
      if (supported && supported.length) {
        efforts = supported.map((eid) => ({
          id: eid,
          name: LEVEL_NAMES[eid] || globalEfforts.find((g) => g.id === eid)?.name || eid,
        }));
      } else if (!availableVariants.length && globalEfforts.length) {
        efforts = globalEfforts;
      }
      const defaultEffort = efforts.length
        ? (efforts.find((e) => e.id === 'high')?.id || efforts.find((e) => e.id === 'medium')?.id || efforts[0].id)
        : '';
      return {
        id,
        name,
        reasoning: efforts.length ? { efforts, defaultEffort } : null,
      };
    }).filter((m) => m.id);
  } else if (availableVariants.length) {
    const grouped = new Map();
    for (const variant of availableVariants) {
      const { baseModelId, effort } = splitAcpModelVariant(variant.modelId);
      if (!baseModelId) continue;
      const cleanName = String(variant.name || baseModelId).replace(/\s*\((?:Minimal|Low|Medium|High|XHigh|Extra|Max)\)\s*$/i, '').trim() || baseModelId;
      if (!grouped.has(baseModelId)) grouped.set(baseModelId, { id: baseModelId, name: cleanName, efforts: [] });
      if (effort && !grouped.get(baseModelId).efforts.includes(effort)) grouped.get(baseModelId).efforts.push(effort);
    }
    catalogModels = [...grouped.values()].map((entry) => ({
      id: entry.id,
      name: entry.name,
      reasoning: entry.efforts.length
        ? {
            efforts: entry.efforts.map((eid) => ({ id: eid, name: LEVEL_NAMES[eid] || eid })),
            defaultEffort: entry.efforts.find((e) => e === 'high') || entry.efforts[0],
          }
        : null,
    }));
  }

  const availableModeIds = (Array.isArray(modeOpt?.options) ? modeOpt.options.map((o) => String(o.value || '')) : [])
    .concat(Array.isArray(modes?.availableModes) ? modes.availableModes.map((m) => String(m.id || '')) : [])
    .filter(Boolean);
  const modeSet = new Set(availableModeIds);
  const permOptions = ACP_PERMISSION_PRESETS
    .filter((preset) => !modeSet.size || modeSet.has(preset.acpMode) || preset.value === 'Turbo' || preset.value === 'Request Review')
    .map(({ value, name, description }) => ({ value, name, description }));

  const currentModelRaw = String(modelOpt?.currentValue || '').trim();
  const currentThoughtRaw = normalizeEffortId(thoughtOpt?.currentValue || '');
  const fallbackVariant = splitAcpModelVariant(models?.currentModelId || '', catalogModels.map((m) => m.id));
  const currentModelId = currentModelRaw || fallbackVariant.baseModelId || '';
  const currentEffort = currentThoughtRaw || fallbackVariant.effort || '';
  const currentModeId = String(modeOpt?.currentValue || modes?.currentModeId || 'default').trim();
  const currentPermission = permissionPresetFromAcpMode(currentModeId, permissionOverride);

  return {
    catalog: catalogModels.length ? { groups: [{ id: 'antigravity', name: '反重力', models: catalogModels }] } : null,
    permissionCatalog: { options: permOptions.length ? permOptions : ACP_PERMISSION_PRESETS.map(({ value, name, description }) => ({ value, name, description })) },
    settings: {
      model: currentModelId ? `antigravity/${currentModelId}` : '',
      effort: currentEffort,
      permissionMode: currentPermission,
    },
    availableModeIds: [...modeSet],
  };
}

/**
 * Classifies an ACP `session/request_permission` request into either a
 * user-input question (`interaction_*`) or a tool permission approval.
 */
function parseAcpPermission(rpcId, params = {}) {
  const toolCall = params.toolCall || {};
  const toolCallId = String(toolCall.toolCallId || `acp-${rpcId}`);
  const title = String(toolCall.title || '').trim();
  const rawInput = toolCall.rawInput && typeof toolCall.rawInput === 'object' ? toolCall.rawInput : {};
  const options = Array.isArray(params.options) ? params.options.filter((o) => o && String(o.optionId || '').trim()) : [];
  const requestId = `ag-acp-${rpcId}`;

  if (toolCallId.startsWith('interaction_') && options.length) {
    return {
      kind: 'question',
      rpcId,
      requestId,
      toolCallId,
      sessionId: String(params.sessionId || ''),
      options,
      waiting: {
        kind: 'question',
        requestId,
        source: 'antigravity-acp',
        questions: [{
          id: toolCallId,
          header: '反重力提问',
          question: title || '请选择一个选项',
          multiSelect: false,
          allowOther: false,
          options: options.map((opt) => ({
            value: String(opt.optionId),
            label: String(opt.name || opt.optionId).trim().slice(0, 512),
            description: String(opt.description || '').trim().slice(0, 512),
          })),
        }],
      },
    };
  }

  const command = String(rawInput.CommandLine || rawInput.command || rawInput.commandLine || rawInput.command_line || '').trim();
  const filePath = String(rawInput.TargetFile || rawInput.AbsolutePath || rawInput.path || rawInput.file_path || '').trim();
  const summary = command
    ? `${title || '执行命令'}：${command.slice(0, 400)}`
    : filePath
      ? `${title || '操作文件'}：${filePath}`
      : (title || '反重力请求执行操作');

  return {
    kind: 'approval',
    rpcId,
    requestId,
    toolCallId,
    sessionId: String(params.sessionId || ''),
    tool: String(toolCall.kind || 'tool'),
    title: title || '操作授权',
    input: rawInput,
    summary,
    options,
  };
}

function chooseAcpPermissionOutcome(options = [], decision = 'decline') {
  const list = Array.isArray(options) ? options : [];
  const byKind = (kind) => list.find((o) => o.kind === kind && String(o.optionId || '').trim());
  const d = String(decision || '').trim().toLowerCase();
  if (d === 'acceptforsession' || d === 'allow_always' || d === 'always') {
    const opt = byKind('allow_always') || byKind('allow_once') || list[0];
    if (opt) return { outcome: { outcome: 'selected', optionId: opt.optionId } };
  }
  if (d === 'accept' || d === 'allow' || d === 'allow_once' || d === 'approve' || d === 'true') {
    const opt = byKind('allow_once') || byKind('allow_always') || list[0];
    if (opt) return { outcome: { outcome: 'selected', optionId: opt.optionId } };
  }
  if (d === 'decline' || d === 'deny' || d === 'reject' || d === 'reject_once' || d === 'false') {
    const opt = byKind('reject_once') || byKind('reject_always');
    if (opt) return { outcome: { outcome: 'selected', optionId: opt.optionId } };
  }
  return { outcome: { outcome: 'cancelled' } };
}

/**
 * Parses an ACP `elicitation/create` (`mode: 'form'`) request (used by `ask_question`)
 * into khLink's question waiting card shape.
 */
function parseAcpElicitation(rpcId, params = {}) {
  if (params?.mode !== 'form') return null;
  const schema = params.requestedSchema;
  const props = schema && typeof schema === 'object' && schema.properties && typeof schema.properties === 'object'
    ? schema.properties
    : null;
  if (!props) return null;
  const entries = Object.entries(props);
  if (!entries.length) return null;
  const requestId = `ag-elicit-${rpcId}`;
  const questions = entries.map(([fieldId, field], index) => {
    const f = field && typeof field === 'object' ? field : {};
    const title = String(f.title || f.description || params.message || `问题 ${index + 1}`).trim();
    const isArray = f.type === 'array';
    const itemsSchema = isArray && f.items && typeof f.items === 'object' ? f.items : f;
    const rawEnums = Array.isArray(itemsSchema.enum) ? itemsSchema.enum : (Array.isArray(itemsSchema.oneOf) ? itemsSchema.oneOf : []);
    const rawNames = Array.isArray(itemsSchema.enumNames) ? itemsSchema.enumNames : [];
    const isBoolean = f.type === 'boolean';
    const options = rawEnums.length
      ? rawEnums.map((entry, idx) => {
          if (entry && typeof entry === 'object') {
            const value = String(entry.const ?? entry.value ?? entry.title ?? '');
            return { value, label: String(entry.title || value), description: String(entry.description || '') };
          }
          const value = String(entry);
          return { value, label: String(rawNames[idx] || value), description: '' };
        }).filter((o) => o.label)
      : (isBoolean ? [{ value: 'true', label: '是', description: '' }, { value: 'false', label: '否', description: '' }] : []);
    return {
      id: fieldId,
      header: entries.length > 1 ? `问题 ${index + 1}` : '反重力提问',
      question: title,
      multiSelect: isArray,
      allowOther: !isBoolean && (!options.length || f.type === 'string'),
      options,
      _fieldType: f.type || 'string',
    };
  });
  return {
    kind: 'question',
    elicitation: true,
    rpcId,
    requestId,
    sessionId: String(params.sessionId || ''),
    waiting: {
      kind: 'question',
      requestId,
      source: 'antigravity-acp',
      questions: questions.map(({ _fieldType, ...q }) => q),
    },
    _questions: questions,
  };
}

function buildAcpElicitationResponse(parsed, answers = []) {
  const content = {};
  const list = Array.isArray(answers) ? answers : [];
  for (let i = 0; i < (parsed._questions || []).length; i += 1) {
    const q = parsed._questions[i];
    const ans = list[i] || {};
    const labels = Array.isArray(ans.labels) ? ans.labels.map((s) => String(s || '').trim()).filter(Boolean) : [];
    const other = String(ans.other || '').trim();
    const mapToValue = (label) => {
      const hit = (q.options || []).find((o) => o.value === label || o.label === label);
      return hit ? hit.value : label;
    };
    if (q._fieldType === 'array') {
      const values = [...labels.map(mapToValue), ...(other ? [other] : [])];
      if (values.length) content[q.id] = values;
    } else if (q._fieldType === 'boolean') {
      const first = (labels[0] || other).toLowerCase();
      content[q.id] = ['true', 'yes', '1', '是', '同意', '确认'].includes(first);
    } else if (q._fieldType === 'integer' || q._fieldType === 'number') {
      const chosen = other || (labels[0] ? mapToValue(labels[0]) : '');
      const num = Number(chosen);
      if (chosen !== '' && Number.isFinite(num)) content[q.id] = q._fieldType === 'integer' ? Math.trunc(num) : num;
    } else {
      const chosen = other || (labels[0] ? mapToValue(labels[0]) : '');
      if (chosen) content[q.id] = chosen;
    }
  }
  if (!Object.keys(content).length) return { action: 'cancel' };
  return { action: 'accept', content };
}

class AntigravityAcp extends EventEmitter {
  constructor({
    executablePath = '',
    configDir = '',
    geminiDir = '',
    appDataDir = 'antigravity-cli',
    authMethod = 'oauth-personal',
    clientVersion = '',
    log = () => {},
    spawnFn = spawn,
    initAttemptTimeouts = INIT_ATTEMPT_TIMEOUTS_MS,
    authAttemptTimeouts = AUTH_ATTEMPT_TIMEOUTS_MS,
  } = {}) {
    super();
    this.executablePath = executablePath;
    this.configDir = configDir;
    this.geminiDir = geminiDir;
    this.appDataDir = appDataDir;
    this.authMethod = authMethod || 'oauth-personal';
    this.clientVersion = clientVersion || (() => { try { return require('../../package.json').version; } catch { return '0.0.0'; } })();
    this.log = log;
    this.spawnFn = spawnFn;
    this.initAttemptTimeouts = Array.isArray(initAttemptTimeouts) && initAttemptTimeouts.length
      ? initAttemptTimeouts : [INIT_TIMEOUT_MS];
    this.authAttemptTimeouts = Array.isArray(authAttemptTimeouts) && authAttemptTimeouts.length
      ? authAttemptTimeouts : [AUTH_TIMEOUT_MS];

    this.child = null;
    this.ready = null;
    this.nextId = 0;
    this.pending = new Map();
    this.attached = new Set();
    this.attaching = new Map();
    this.dirtySessions = new Set();
    this.agentInfo = null;
    this.agentCapabilities = null;
    this.tier = null;
    this.lastConfigOptions = [];
    this.lastModels = null;
    this.lastModes = null;
    this.sessionConfigs = new Map(); // sessionId -> { configOptions, models, modes }
    this.stderrTail = '';
    this.authUrlSeen = false;
  }

  resolveBinary() {
    if (this.executablePath && isExecutableFile(this.executablePath)) {
      return { path: this.executablePath, source: 'explicit' };
    }
    return resolveAgyBinary({ explicitPath: this.executablePath, configDir: this.configDir });
  }

  isAvailable() {
    return Boolean(this.resolveBinary());
  }

  supportsSteering() {
    return supportsPromptSteering(this.agentInfo?.version);
  }

  buildEnv() {
    const out = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!STRIPPED_ENV_KEYS.has(k.toUpperCase())) out[k] = v;
    }
    out.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
    out.PYTHONUNBUFFERED = '1';
    return out;
  }

  buildArgs() {
    const args = ['acp', '--app-data-dir', this.appDataDir];
    if (this.geminiDir) args.push('--gemini-dir', this.geminiDir);
    return args;
  }

  start() {
    if (this.ready) return this.ready;
    this.ready = this._start().catch((error) => {
      this.ready = null;
      error.delivery = 'not_sent';
      throw error;
    });
    return this.ready;
  }

  async _start() {
    const resolved = this.resolveBinary();
    if (!resolved) {
      throw new AntigravityAcpError(
        '本机未找到官方 Antigravity CLI（agy）。请安装官方 agy CLI，或在驱动设置中切换为前台模式。',
        'agy-not-found',
      );
    }
    const maxAttempts = Math.max(1, this.authAttemptTimeouts.length, this.initAttemptTimeouts.length);
    let lastError = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const initTimeoutMs = this.initAttemptTimeouts[Math.min(attempt, this.initAttemptTimeouts.length - 1)];
      const authTimeoutMs = this.authAttemptTimeouts[Math.min(attempt, this.authAttemptTimeouts.length - 1)];
      try {
        return await this._startAttempt(resolved, initTimeoutMs, authTimeoutMs);
      } catch (error) {
        lastError = error;
        const canRetryTimeout = error?.code === 'agy-timeout'
          && !this.authUrlSeen
          && attempt + 1 < maxAttempts;
        if (!canRetryTimeout) throw error;
        try {
          this.log?.(`[antigravity-acp] startup timed out on attempt ${attempt + 1}/${maxAttempts} (${error.message}), restarting fresh daemon`);
        } catch {}
      }
    }
    throw lastError;
  }

  async _startAttempt(resolved, initTimeoutMs, authTimeoutMs) {
    this.stderrTail = '';
    this.authUrlSeen = false;
    const child = this.spawnFn(resolved.path, this.buildArgs(), {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: this.buildEnv(),
    });
    this.child = child;
    this.attached = new Set();
    this.attaching = new Map();
    this.dirtySessions = new Set();
    child.stdin.on('error', () => {});
    if (child.stderr) {
      readline.createInterface({ input: child.stderr }).on('line', (line) => {
        if (this.child !== child) return;
        if (line.includes(AUTH_URL_PREFIX)) {
          this.authUrlSeen = true;
          return;
        }
        const safeLine = line.replace(/https?:\/\/[^\s]+/g, '[链接已省略]');
        this.stderrTail = (this.stderrTail + safeLine + '\n').slice(-4000);
      });
    }
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.child !== child) return;
      this._onLine(line);
    });
    child.on('exit', (code, signal) => this._onExit(child, code, signal));
    child.on('error', (error) => this._onExit(child, null, error.message));

    let init;
    try {
      init = await this._request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: {
          name: 'khLink',
          title: 'khLink',
          version: this.clientVersion,
        },
      }, initTimeoutMs);
    } catch (error) {
      if (this.child === child) this.child = null;
      this._killChild(child);
      throw error;
    }
    this.agentInfo = init?.agentInfo || null;
    this.agentCapabilities = init?.agentCapabilities || null;
    if (this.agentInfo?.version && !supportsOpenAcpModels(this.agentInfo.version)) {
      if (this.child === child) this.child = null;
      this._killChild(child);
      throw new AntigravityAcpError(
        `本机 agy 版本过低（${this.agentInfo.version}），请升级到 ${ANTIGRAVITY_ACP_MIN_VERSION} 及以上版本。`,
        'agy-version-too-old',
      );
    }

    try {
      const auth = await this._request('authenticate', { methodId: this.authMethod }, authTimeoutMs);
      this.tier = auth?._meta?.antigravity?.tier || null;
    } catch (error) {
      if (this.child === child) this.child = null;
      this._killChild(child);
      const msg = String(error?.message || '');
      if (error?.code === -32000 || msg.startsWith(NO_BROWSER_PREFIX) || this.authUrlSeen) {
        throw new AntigravityAcpError(
          '反重力需要重新连接 Google。请在电脑的 khLink「应用运行方式」中完成登录后重试。',
          'agy-auth-required',
        );
      }
      throw error;
    }
    return init;
  }

  _killChild(child) {
    if (!child) return;
    if (process.platform === 'win32' && Number.isInteger(child.pid) && child.pid > 0) {
      try {
        execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
          try { child.kill(); } catch {}
        });
        return;
      } catch {}
    }
    try { child.kill(); } catch {}
  }

  _onExit(child, code, signal) {
    if (this.child !== child) return;
    this.child = null;
    this.ready = null;
    this.attached = new Set();
    this.attaching = new Map();
    this.dirtySessions = new Set();
    const tail = this.stderrTail.trim().split('\n').slice(-3).join(' | ');
    const error = new AntigravityAcpError(
      `反重力 ACP 进程已退出（${signal || code}）${tail ? `：${tail.slice(0, 300)}` : ''}`,
      'agy-acp-exit',
    );
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.pending.clear();
    this.emit('exit', error);
  }

  stop() {
    const child = this.child;
    this.child = null;
    this.ready = null;
    this.attached = new Set();
    this.attaching = new Map();
    this.dirtySessions = new Set();
    const error = new AntigravityAcpError('反重力 ACP 已停止', 'agy-acp-stopped');
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.pending.clear();
    this._killChild(child);
  }

  isRunning() {
    return Boolean(this.child || this.ready);
  }

  detach(sessionId) {
    if (!sessionId) return;
    this.attached.delete(sessionId);
    this.attaching.delete(sessionId);
    this.sessionConfigs.delete(sessionId);
    if (this.child || this.ready) this.dirtySessions.add(sessionId);
  }

  _write(message) {
    if (!this.child) throw new AntigravityAcpError('反重力 ACP 未运行', 'agy-acp-down');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  _request(method, params, timeoutMs = REQUEST_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AntigravityAcpError(`反重力 ACP 请求 ${method} 超时（${Math.round(timeoutMs / 1000)}s）`, 'agy-timeout'));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this._write({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async request(method, params, timeoutMs) {
    await this.start();
    return this._request(method, params, timeoutMs);
  }

  respond(id, result) {
    this._write({ jsonrpc: '2.0', id, result });
  }

  respondError(id, code, message) {
    this._write({ jsonrpc: '2.0', id, error: { code, message } });
  }

  _rememberSessionConfig(sessionId, payload = {}) {
    const prev = this.sessionConfigs.get(sessionId) || {};
    const next = {
      configOptions: Array.isArray(payload.configOptions) ? payload.configOptions : (prev.configOptions || this.lastConfigOptions),
      models: payload.models || prev.models || this.lastModels,
      modes: payload.modes || prev.modes || this.lastModes,
    };
    if (Array.isArray(payload.configOptions) && payload.configOptions.length) this.lastConfigOptions = payload.configOptions;
    if (payload.models?.availableModels?.length) this.lastModels = payload.models;
    if (payload.modes?.availableModes?.length) this.lastModes = payload.modes;
    if (sessionId) this.sessionConfigs.set(sessionId, next);
    return next;
  }

  _onLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    if (trimmed.startsWith(AUTH_URL_PREFIX)) {
      this.authUrlSeen = true;
      return;
    }
    let message;
    try { message = JSON.parse(trimmed); } catch { return; }

    if (message.id != null && !message.method && this.pending.has(message.id)) {
      const { resolve, reject, timer } = this.pending.get(message.id);
      this.pending.delete(message.id);
      clearTimeout(timer);
      if (message.error) {
        reject(new AntigravityAcpError(
          String(message.error.message || '反重力 ACP 返回错误'),
          message.error.code,
          message.error.data,
        ));
      } else {
        resolve(message.result);
      }
      return;
    }

    if (message.method === 'session/update') {
      const sessionId = String(message.params?.sessionId || '');
      const update = message.params?.update || {};
      if (update.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions)) {
        this._rememberSessionConfig(sessionId, { configOptions: update.configOptions });
      }
      this.emit('update', sessionId, update);
      return;
    }

    if (message.method && message.id != null) {
      if (message.method === 'session/request_permission') {
        this.emit('permission', message.id, message.params || {});
        return;
      }
      if (message.method === 'elicitation/create') {
        this.emit('elicitation', message.id, message.params || {});
        return;
      }
      try { this.respondError(message.id, -32601, 'not implemented by khLink'); } catch {}
    }
  }

  // ---- ACP verbs ------------------------------------------------------------

  async listSessions() {
    const result = await this.request('session/list', {}, 30_000);
    return Array.isArray(result?.sessions) ? result.sessions : [];
  }

  async newSession(cwd, { mcpServers = [] } = {}) {
    const result = await this.request('session/new', { cwd: cwd || os.homedir(), mcpServers }, 120_000);
    if (result?.sessionId) {
      this.attached.add(result.sessionId);
      this._rememberSessionConfig(result.sessionId, result);
    }
    return result;
  }

  async attach(sessionId, cwd) {
    await this.start();
    if (this.attached.has(sessionId)) return this.sessionConfigs.get(sessionId) || null;
    if (this.attaching.has(sessionId)) return this.attaching.get(sessionId);
    const run = this._request('session/resume', {
      sessionId,
      cwd: cwd || os.homedir(),
      mcpServers: [],
    }, 120_000).then((result) => {
      this.attached.add(sessionId);
      this._rememberSessionConfig(sessionId, result || {});
      return result;
    }).finally(() => {
      if (this.attaching.get(sessionId) === run) this.attaching.delete(sessionId);
    });
    this.attaching.set(sessionId, run);
    return run;
  }

  async setConfigOption(sessionId, configId, value) {
    const result = await this.request('session/set_config_option', { sessionId, configId, value }, 60_000);
    if (result?.configOptions) this._rememberSessionConfig(sessionId, { configOptions: result.configOptions });
    return result;
  }

  async setModel(sessionId, modelId) {
    try {
      return await this.setConfigOption(sessionId, 'model', modelId);
    } catch (error) {
      if (error?.code === -32601) {
        return this.request('session/set_model', { sessionId, modelId }, 60_000);
      }
      throw error;
    }
  }

  async setThoughtLevel(sessionId, level) {
    return this.setConfigOption(sessionId, 'thought_level', normalizeEffortId(level));
  }

  async setMode(sessionId, modeId) {
    try {
      return await this.setConfigOption(sessionId, 'mode', modeId);
    } catch (error) {
      if (error?.code === -32601) {
        return this.request('session/set_mode', { sessionId, modeId }, 60_000);
      }
      throw error;
    }
  }

  prompt(sessionId, blocks) {
    return this.request('session/prompt', { sessionId, prompt: blocks }, PROMPT_TIMEOUT_MS);
  }

  async cancel(sessionId) {
    if (!this.child) return;
    this._write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
  }
}

/**
 * Parses the JSON output of official `agy usage --json` into khLink's
 * standard Antigravity usage shape (`{ groups, plan, credits, observedAt }`).
 */
function parseAgyUsageJson(raw, now = Date.now()) {
  let payload = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try { payload = JSON.parse(trimmed); } catch { return null; }
  }
  const data = payload?.command?.data || payload?.data || payload;
  const rawGroups = Array.isArray(data?.groups) ? data.groups : [];
  if (!rawGroups.length) return null;

  const groups = [];
  for (const g of rawGroups) {
    const rawName = String(g?.name || '').trim();
    if (!rawName) continue;
    let id = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    let name = rawName;
    if (/^Gemini\s+Models$/i.test(rawName)) {
      id = 'gemini';
      name = 'Gemini';
    } else if (/^Claude\s+and\s+GPT\s+models$/i.test(rawName)) {
      id = 'claude_gpt';
      name = 'Claude / GPT';
    } else if (/\s+models$/i.test(rawName)) {
      name = rawName.replace(/\s+models$/i, '').trim();
      id = name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    }
    const group = { id, name, fiveHour: null, sevenDay: null };
    for (const bucket of Array.isArray(g.buckets) ? g.buckets : []) {
      const winRaw = String(bucket?.window || bucket?.id || bucket?.name || '').toLowerCase();
      const key = (winRaw === '5h' || /5h|five\s*hour/i.test(winRaw))
        ? 'fiveHour'
        : ((winRaw === 'weekly' || /weekly|7d|seven\s*day/i.test(winRaw)) ? 'sevenDay' : null);
      if (!key) continue;
      const frac = Number(bucket?.remaining_fraction);
      if (!Number.isFinite(frac)) continue;
      const remainingPercent = Math.max(0, Math.min(100, Math.round(frac * 100)));
      const parsedReset = bucket?.reset_time ? Date.parse(String(bucket.reset_time)) : NaN;
      const resetsAt = Number.isFinite(parsedReset) && parsedReset > 86_400_000 ? parsedReset : null;
      group[key] = { remainingPercent, resetsAt, observedAt: now };
    }
    if (group.fiveHour || group.sevenDay) groups.push(group);
  }
  if (!groups.length) return null;
  return { groups, plan: null, credits: null, observedAt: now };
}

/**
 * Runs official unmodified `agy usage --json` in the background (no desktop
 * window focus, no mouse-idle wait, works even when locked or Desktop closed).
 */
function readAgyUsage({
  executablePath = '',
  configDir = '',
  timeoutMs = 25_000,
  execFileFn = execFile,
} = {}) {
  const startedAt = Date.now();
  const resolved = (executablePath && isExecutableFile(executablePath))
    ? { path: executablePath, source: 'explicit' }
    : resolveAgyBinary({ explicitPath: executablePath, configDir });
  if (!resolved) return Promise.resolve({ ok: false, reason: 'agy_not_found', elapsedMs: 0 });
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!STRIPPED_ENV_KEYS.has(k.toUpperCase())) env[k] = v;
  }
  env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
  return new Promise((resolve) => {
    execFileFn(resolved.path, ['usage', '--json'], { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env }, (error, stdout, stderr) => {
      const elapsedMs = Date.now() - startedAt;
      const now = Date.now();
      const parsed = parseAgyUsageJson(String(stdout || ''), now);
      if (parsed) {
        return resolve({ ok: true, parsed, source: 'agy-cli', elapsedMs, observedAt: now });
      }
      const errMsg = String(stderr || error?.message || '').trim();
      const signedOut = /\b(?:please (?:sign|log)\s*in|(?:sign|log)\s*in required|not authenticated|unauthenticated|authentication required|unauthorized|http\s*401|invalid_grant)\b/i.test(errMsg);
      const reason = error?.killed ? 'agy_usage_timeout'
        : (signedOut ? 'agy_auth_required' : 'agy_usage_failed');
      return resolve({ ok: false, reason, error: errMsg.slice(0, 300), elapsedMs });
    });
  });
}

module.exports = {
  AntigravityAcp,
  ANTIGRAVITY_ACP_MIN_VERSION,
  AntigravityAcpError,
  ACP_PERMISSION_PRESETS,
  LEVEL_NAMES,
  resolveAgyBinary,
  antigravityAcpHome,
  prepareUnifiedAcpAppDir,
  parseAgyVersion,
  supportsOpenAcpModels,
  supportsPromptSteering,
  normalizeEffortId,
  normalizeAcpPermission,
  permissionPresetFromAcpMode,
  acpModeForPermission,
  splitAcpModelVariant,
  resolveAcpModelSelection,
  acpCatalogFromSession,
  parseAcpPermission,
  chooseAcpPermissionOutcome,
  parseAcpElicitation,
  buildAcpElicitationResponse,
  parseAgyUsageJson,
  readAgyUsage,
};
