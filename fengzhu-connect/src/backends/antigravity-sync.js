// Mirrors Google Antigravity conversations to the phone and desktop workbench:
//   - Desktop foreground mode reads ~/.gemini/antigravity and drives
//     Antigravity's own window (scripts/antigravity-send.ps1).
//   - Official ACP background mode runs the unmodified `agy acp` binary against
//     an isolated `--app-data-dir antigravity-khlink` whose `conversations/`,
//     `annotations/`, and `brain/` link to `~/.gemini/antigravity`, so BOTH
//     existing Desktop conversations and newly created conversations follow the
//     unified foreground/background switch without touching Desktop's `builtin/`
//     bundle, runtime state, or credentials.
// Installed onto Connector.prototype by install().

const crypto = require('node:crypto');
const { selectedQueueIds } = require('../followup-store');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { writeFileAtomic } = require('../atomic-file');
const { detectImageMime, isImageAttachment, MAX_IMAGE_BYTES } = require('../attachment-store');
const { publicAttachments, publicQueueText } = require('../attachment-privacy');
const { encryptJson } = require('../crypto');
const { clip } = require('../history');
const { isPinAlreadyInPosition, pinReorderApplied, pinOrderMap } = require('../desktop-sidebar');
const ag = require('./antigravity');
const agAcp = require('./antigravity-acp');

// A SQLite write can change only the WAL until the next checkpoint.
// `stats` (name -> stat) comes from a poll that already looked at every file
// without blocking; the rest ask the disk for this one conversation.
function conversationFileStat(file, stats = null) {
  const read = (target) => {
    if (!stats) return fs.statSync(target);
    const found = stats.get(path.basename(target));
    if (!found) throw new Error('missing');
    return found;
  };
  let db;
  try { db = read(file); } catch { return null; }
  try {
    const wal = read(file + '-wal');
    // An empty WAL holds no data: any process that merely opens the database
    // (the 2-minute `agy usage` run does, for every conversation) creates or
    // touches it. Counting its time made ~60 idle conversations look changed
    // every run and re-upload their index (2026-12-09). A checkpoint that
    // empties it writes the main file, whose time still counts.
    if (!wal.size) return { mtimeMs: db.mtimeMs, size: db.size };
    return { mtimeMs: Math.max(db.mtimeMs, wal.mtimeMs), size: db.size + wal.size };
  } catch { return { mtimeMs: db.mtimeMs, size: db.size }; }
}

// Every file of a folder with its size and time, read on the thread pool.
// `known` is an earlier answer: a file unchanged for an hour keeps its entry.
// `skip` leaves out files of conversations another folder already supplied.
// (1,300 conversations are some 10,000 files in all, asked every 4 s.)
async function statFolder(dir, { known = null, skip = null } = {}) {
  const names = await fs.promises.readdir(dir);
  const settled = Date.now() - SETTLED_FILE_MS;
  const rows = await Promise.all(names.map(async (name) => {
    if (skip?.has(name.slice(0, 36))) return null;
    const before = known?.get(name);
    if (before && before.mtimeMs < settled) return [name, before];
    try { return [name, await fs.promises.stat(path.join(dir, name))]; } catch { return null; }
  }));
  return new Map(rows.filter(Boolean));
}

const POLL_MS = 4_000;
// Conversations quiet for this long are looked at every fourth poll only. One
// that is resumed gets a new write-ahead file, which is noticed at once.
const SETTLED_FILE_MS = 60 * 60_000;
const SETTLED_EVERY = 4;
const INDEX_VERSION = 7;
const ITEMS_VERSION = 3; // Aggregate update_steps into live per-turn task list cards.
// The conversation file is written as the agent works; quiet this long = idle.
const RUNNING_QUIET_MS = 90_000;
// After a finished reply or an error step the turn is over; this short quiet
// only covers the next step being written right after it.
const TURN_END_QUIET_MS = 25_000;
// A step left "in progress" (waiting for approval, a long command) counts as
// busy, but not for ever: the app may have been closed mid-step.
const OPEN_STEP_STALE_MS = 30 * 60_000;
// A send waits until the keyboard and mouse have been still this long, so the
// window does not jump in front of someone at the computer; after waiting
// MAX_IDLE_WAIT_MS it goes anyway.
const IDLE_BEFORE_SEND_S = 15;
const MAX_IDLE_WAIT_MS = 3 * 60_000;
const IDLE_RETRY_MS = 8_000;
const SEND_CONFIRM_MS = 15_000;
const WINDOW_QUEUE_CHECK_MS = 2_500;
const USAGE_STALE_MS = 30 * 60_000;
// Quota is read again by itself every 15 minutes, only once the keyboard and
// mouse have been still for a minute (it opens Antigravity's model menu).
// Someone at the computer, a locked screen or a closed app retry later and
// say nothing to the phone.
const USAGE_AUTO_REFRESH_MS = 15 * 60_000;
const USAGE_AUTO_ACP_REFRESH_MS = 2 * 60_000;
// `agy usage` opens every stored conversation and can take 25 s on a busy PC.
// From the second run that finds nothing new, or fails, each doubles the wait
// up to this; a changed figure or a finished turn brings back the 2 minutes.
const USAGE_AUTO_ACP_MAX_MS = 10 * 60_000;
const USAGE_POST_TURN_MIN_GAP_MS = 20_000;
// Keep an authenticated `agy acp` daemon warm across active multi-turn exchanges
// (3 minutes) to avoid repeated cold-start authenticate HTTP handshakes, while
// still releasing when idle or explicitly handing back to Antigravity Desktop.
const ACP_IDLE_RELEASE_MS = 3 * 60_000;
const USAGE_AUTO_IDLE_S = 60;
const USAGE_AUTO_RETRY_MS = 2 * 60_000;
const USAGE_AUTO_FIRST_MS = 30_000;
const DESKTOP_QUEUED_REASON = '已进入反重力等待队列，当前任务完成后自动发送';
const SEND_UNCERTAIN = '已尝试发送，但还没有确认到新消息。请检查电脑上的对话；系统不会自动重发。';

// The relay takes at most 100 items per request; keep requests small too.
const UPLOAD_BATCH = 100;
const UPLOAD_BATCH_BYTES = 1_500_000;
// First sight of a conversation: only its most recent items (old ones are
// long tool logs nobody scrolls back to from a phone).
const FIRST_SYNC_ITEMS = 600;
const ANTIGRAVITY_ACTIONS_UNSUPPORTED = '这个操作请在电脑上的反重力里完成。';
const SEND_SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'antigravity-send.ps1');
const SEND_ERRORS = {
  not_running: '电脑上的反重力没有打开。',
  unsupported_on_mac: 'Mac 版暂时不支持这个反重力操作，请在电脑上完成。',
  ax_permission_required: '要遥控 Mac 上的反重力，请先在菜单栏 khLink 里授权桌面控制（辅助功能）。',
  helper_unavailable: 'Mac 上的 khLink 桌面控制助手没有运行，请在菜单栏 khLink 里点「重新启动后台服务」。',
  row_control_unavailable: '电脑端反重力没有显示这个对话的管理按钮，请确认桌面窗口已打开。',
  title_edit_in_progress: '电脑上正在编辑这个对话的标题，请先结束编辑。',
  title_edit_unavailable: '未能在电脑端确认标题输入框，请检查反重力窗口。',
  conversation_not_in_sidebar: '在反重力的对话列表和历史记录里都没找到这个对话（可能已被删除），请在电脑上打开它一次。',
  conversation_not_opened: '电脑上的反重力未能切换到这个对话，已取消发送。',
  no_message_box: '反重力里没找到这个对话的输入框。',
  draft_in_box: '电脑上反重力的输入框里有还没发出的草稿，已取消，免得覆盖它。',
  needs_foreground: '要把文字填进反重力，需要它的窗口能切到前台（电脑可能锁屏了），已取消发送。',
  text_not_taken: '文字没能填进反重力的输入框，已取消发送。',
  image_missing: '手机上传的图片已不在电脑临时目录中，请重新选择后再发送。',
  image_needs_foreground: '要把图片粘贴进反重力，需要它的窗口能切到前台（电脑可能锁屏了），已取消发送。',
  image_paste_failed: '图片没能粘贴进反重力的输入框，已取消发送。',
  send_unavailable: '反重力的发送按钮当前不可用（可能还在运行），已取消。',
  no_stop_button: '反重力里没有找到停止按钮（可能已经停了）。',
  no_question: '反重力里没有正在等待回答的问题（可能已经在电脑上答过了）。',
  option_not_found: '反重力里没找到这个选项，请在电脑上回答。',
  other_not_taken: '自己写的答案没能填进反重力，已取消。',
  submit_unavailable: '反重力的提交按钮当前不可用，请在电脑上回答。',
  bad_answer: '回答内容不完整。',
  empty_message: '消息是空的。',
  no_settings: '反重力里没找到模型和权限的选择按钮。',
  model_list_changed: '电脑上的反重力模型菜单已变化，请重新打开模型设置。',
  bad_settings: '没有要切换的模型或权限。',
  model_not_set: '反重力没能切换到这个模型（可能当前不可用），请在电脑上选择。',
  level_not_set: '反重力没能切换到这个思考强度，请在电脑上选择。',
  permission_not_set: '反重力没能切换到这个权限模式，请在电脑上选择。',
  no_usage_entry: '反重力里没找到用量入口（请先打开任意对话）。',
  usage_unreadable: '没能从反重力窗口读到用量数据（电脑可能已锁屏，或菜单未展开）。',
  no_queue: '反重力里目前没有等待发送的消息。',
  queued_item_not_found: '反重力等待队列里没找到这条消息（可能已经发出或被删除）。',
  steer_button_not_found: '在反重力等待队列里没找到立即发送按钮，请在电脑上操作。',
  steer_invoke_failed: '没能触发反重力里的立即发送按钮，请在电脑上重试。',
  delete_button_not_found: '在反重力等待队列里没找到删除按钮，请在电脑上操作。',
  delete_invoke_failed: '没能触发反重力里的删除按钮，请在电脑上重试。',
  new_conversation_unavailable: '未能在电脑端反重力打开新建对话页面，请确认反重力窗口已打开。',
  project_not_found: '电脑端反重力里没有找到对应的项目，请先在反重力中添加该项目，或选择其他项目。',
  project_not_selected: '未能切换到指定的反重力项目，为避免发错工作区已取消发送。',
  new_conversation_unconfirmed: '已尝试在反重力中发送，但暂未确认新对话创建结果，请检查电脑端反重力。',
  not_pinned: '只有电脑端已置顶的反重力对话才能同步拖拽排序。',
  drag_failed: '未能在电脑端反重力侧边栏完成拖拽排序，请确认窗口可见且未锁屏。',
};

// Antigravity's permission presets (this conversation only), in its own order.
const PRESETS = [
  { value: 'Request Review', name: '逐条审批', description: '每条命令都要你批准' },
  { value: 'Default', name: '默认', description: '敏感操作前先问你' },
  { value: 'Auto', name: '自动', description: '由反重力判断命令能否直接执行' },
  { value: 'Turbo', name: '全自动', description: '所有命令直接执行，不做限制' },
];
const LEVEL_NAMES = { Minimal: '最低', Low: '低', Medium: '中', High: '高', 'Extra High': '超高', Max: '最高' };

/** Splits a selector label such as "Gemini 3.8 Flash High" into a listed model and its thinking level. */
function antigravityModelOf(models, label) {
  const text = String(label || '').trim();
  for (const model of models || []) {
    if (text === model.name) return { model: model.name, effort: model.level || '' };
    if (model.levels?.length && text.startsWith(`${model.name} `)) {
      const level = text.slice(model.name.length + 1);
      if (model.levels.includes(level)) return { model: model.name, effort: level };
    }
  }
  return { model: text, effort: '' };
}

/**
 * A model row's accessible name can also hold its current level and a
 * description ("Gemini Carbon Medium For your hardest, long-horizon tasks"),
 * and the menu ends with an upgrade link that is no model at all.
 */
function cleanDesktopModelRow(name, levels = []) {
  const text = String(name || '').replace(/\s+/g, ' ').trim();
  if (!text || /(?:\(opens in your browser\)|[（(]在浏览器中打开[）)])$/i.test(text)) return null;
  const known = [...levels].filter(Boolean).sort((a, b) => b.length - a.length)
    .map((level) => String(level).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const match = known.length ? text.match(new RegExp(`^(.+?) (${known.join('|')})(?: .*)?$`)) : null;
  return match ? { name: match[1], level: match[2] } : { name: text, level: '' };
}

/** A list saved before such rows were cleaned. */
function cleanDesktopCatalog(saved) {
  const group = saved?.catalog?.groups?.[0];
  if (!Array.isArray(group?.models)) return saved;
  const models = [];
  for (const model of group.models) {
    const row = cleanDesktopModelRow(model.name || model.id, (model.reasoning?.efforts || []).map((effort) => effort.id));
    if (!row) continue;
    models.push(row.level ? { ...model, id: row.name, name: row.name, reasoning: { ...model.reasoning, defaultEffort: model.reasoning.defaultEffort || row.level } } : model);
  }
  const current = saved.catalog.default?.model;
  const match = models.find((model) => current && String(current).startsWith(`${model.id} `)
    && model.reasoning?.efforts?.some((effort) => `${model.id} ${effort.id}` === current));
  return { ...saved, catalog: { ...saved.catalog, groups: [{ ...group, models }, ...saved.catalog.groups.slice(1)],
    ...(match ? { default: { ...saved.catalog.default, model: match.id } } : {}) } };
}

/** The script's menus in the catalogue shape the phone already reads for DeepSeek and Hermes. */
function antigravityCatalog(read) {
  const rows = (read.models || []).flatMap((model) => {
    const row = cleanDesktopModelRow(model?.name, model?.levels);
    return row ? [row.level ? { ...model, name: row.name, level: model.level || row.level } : model] : [];
  });
  const models = rows.filter((model) => model.available !== false && model.name).map((model) => ({
    id: model.name,
    name: model.name,
    ...(model.levels?.length ? { reasoning: { efforts: model.levels.map((level) => ({ id: level, name: LEVEL_NAMES[level] || level })), defaultEffort: model.level || '' } } : {}),
  }));
  const current = antigravityModelOf(rows, read.model);
  const listed = new Set((read.permissions || []).map((option) => option.name));
  const fallback = (read.permissions || []).find((option) => option.isDefault)?.name;
  return {
    catalog: models.length ? { groups: [{ id: 'antigravity', name: '反重力', models }], default: current.model ? { provider: 'antigravity', model: current.model } : null } : null,
    permissionCatalog: { options: PRESETS.filter((preset) => !listed.size || listed.has(preset.value)), ...(fallback ? { defaultPreset: fallback } : {}) },
    settings: { model: current.model ? `antigravity/${current.model}` : '', effort: current.effort, permissionMode: read.permission || '' },
  };
}

/** Shapes saved thread settings to match Antigravity Desktop's display-name catalog. */
function antigravityDesktopSettingsFor(saved, desktopCatalogCache) {
  if (!saved) return { model: '', effort: '', permissionMode: '', at: 0 };
  const models = desktopCatalogCache?.catalog?.groups?.[0]?.models || [];
  const rawModel = String(saved.model || '').replace(/^antigravity\//i, '').trim();
  const rawEffort = String(saved.effort || '').trim();
  const rawPerm = String(saved.permissionMode || '').trim();

  let matchedModel = null;
  if (rawModel && models.length) {
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    matchedModel = models.find((m) => m.id === rawModel || m.name === rawModel)
      || models.find((m) => norm(m.id) === norm(rawModel) || norm(m.name) === norm(rawModel))
      || null;
  }
  const modelId = matchedModel
    ? `antigravity/${matchedModel.id}`
    : (rawModel && !models.length ? `antigravity/${rawModel}` : '');

  let effortId = '';
  const efforts = matchedModel?.reasoning?.efforts || [];
  if (rawEffort && efforts.length) {
    const lower = rawEffort.toLowerCase();
    const mapped = lower === 'xhigh' || lower === 'extra' ? 'extra high' : lower;
    const hit = efforts.find((e) => {
      const eid = String(e.id || '').toLowerCase();
      return eid === lower || eid === mapped;
    });
    effortId = hit ? hit.id : '';
  } else if (rawEffort && !models.length) {
    effortId = rawEffort;
  }

  let perm = PRESETS.some((p) => p.value === rawPerm) ? rawPerm : '';
  if (!perm && rawPerm) {
    const k = rawPerm.toLowerCase();
    if (k === 'accept edits' || k === 'accept-edits' || k === 'acceptedits') perm = 'Auto';
    else if (k === 'plan') perm = 'Default';
  }
  return { model: modelId, effort: effortId, permissionMode: perm, at: saved.at || 0 };
}

const methods = {
  startAntigravitySync() {
    if (this._antigravityTimer || !this.config?.configFile) return;
    const home = ag.antigravityHome();
    const acpHome = agAcp.antigravityAcpHome(home);
    const hasDesktop = fs.existsSync(path.join(home, 'conversations'));
    const hasAcp = this.antigravityAcpAvailable();
    if (!hasDesktop && !hasAcp && !fs.existsSync(path.join(acpHome, 'conversations'))) return;
    this.antigravityHomeDir = home;
    this.antigravityAcpHomeDir = acpHome;
    this.antigravityStorageFile = ag.antigravityStorageFile();
    this.antigravityFile = path.join(path.dirname(this.config.configFile), 'antigravity-threads.json');
    this.antigravityUsageFile = path.join(path.dirname(this.config.configFile), 'antigravity-usage.json');
    this.antigravityCatalogFile = path.join(path.dirname(this.config.configFile), 'antigravity-catalog.json');
    this.antigravityAcpCatalogFile = path.join(path.dirname(this.config.configFile), 'antigravity-acp-catalog.json');
    this.antigravityUsageCache = this.readAntigravityUsage();
    this.antigravityCatalogCache = this.readAntigravityCatalogCache();
    this.antigravityAcpCatalogCache = this.readAntigravityAcpCatalogCache();
    this.antigravityThreads = this.readAntigravityThreads();
    this.antigravityAcpRunning ||= new Map();
    this.antigravityAcpApprovals ||= new Map();
    this.antigravityAcpQuestions ||= new Map();
    this.recoverInterruptedAntigravityAcpTurns({ legacy: true });
    this.recoverAntigravityDeliveries();
    // A question still waiting is read again, so its card reflects this version.
    for (const meta of this.antigravityThreads.values()) {
      meta.windowProbePending = false;
      if (!this.antigravityAcpOnlyThread?.(meta)) meta.acpManaged = false;
      if (meta.waiting) meta.mtimeMs = 0;
    }
    console.log(`[fengzhu-connect] antigravity sync on (${this.antigravityThreads.size} known${hasAcp ? ', acp ready' : ''})`);
    this._antigravityTimer = setInterval(() => {
      this.pollAntigravity().catch((error) => this.log(error));
      this.drainAntigravityQueues().catch((error) => this.log(error));
    }, POLL_MS);
    this._antigravityTimer.unref?.();
    this.pollAntigravity().catch((error) => this.log(error));
    if (hasDesktop || hasAcp) this.scheduleAntigravityUsageAuto(this.canUseAntigravityCliUsage?.() ? 5_000 : USAGE_AUTO_FIRST_MS);
  },

  antigravityAcpBinary() {
    // Asked for on every poll. Looking through all of PATH each time took
    // seconds on a busy disk, so a found program is only looked for again
    // when a minute has passed or its file is gone.
    const cached = this._antigravityBinary;
    if (cached && Date.now() < cached.until && fs.existsSync(cached.found.path)) return cached.found;
    const configDir = this.config?.configFile ? path.dirname(this.config.configFile) : '';
    const found = this._antigravityAcpClient ? this._antigravityAcpClient.resolveBinary() : agAcp.resolveAgyBinary({
      explicitPath: this.config?.antigravityCliPath || '',
      configDir,
    });
    this._antigravityBinary = found?.path ? { found, until: Date.now() + 60_000 } : null;
    return found;
  },

  antigravityAcpAvailable() {
    return Boolean(this.antigravityAcpBinary());
  },

  canUseAntigravityCliUsage() {
    return Boolean(
      (this.config || this._antigravityAcpClient || this.antigravityWorkbench?.())
      && this.antigravityAcpAvailable?.(),
    );
  },

  schedulePostTurnAntigravityUsageRefresh() {
    if (!this.canUseAntigravityCliUsage?.()) return;
    this._antigravityUsageStillRuns = 0;
    if (this._antigravityTimer) this.scheduleAntigravityUsageAuto(USAGE_AUTO_ACP_REFRESH_MS);
    if (Date.now() - (Number(this.antigravityUsageCache?.observedAt) || 0) < USAGE_POST_TURN_MIN_GAP_MS) return;
    this.refreshAntigravityUsage?.({ quiet: true })?.catch?.(() => {});
  },

  antigravityAcpOnlyThread(meta) {
    return Boolean(
      meta?.homeDir
      && this.antigravityAcpHomeDir
      && meta.homeDir === this.antigravityAcpHomeDir
      && meta.homeDir !== this.antigravityHomeDir,
    );
  },

  antigravityConversationHomeDir(meta) {
    if (meta?.homeDir) return meta.homeDir;
    if (meta?.acpManaged && this.antigravityAcpHomeDir) return this.antigravityAcpHomeDir;
    return this.antigravityHomeDir || this.antigravityAcpHomeDir || '';
  },

  antigravityWorkbench() {
    return this.workbenchApi || this.workbench || null;
  },

  shouldUseAntigravityAcp(args = {}, meta = null) {
    if (this.antigravityAcpOnlyThread(meta)) return true;
    const mode = String(args?.driverMode || '').trim();
    if (mode === 'foreground') return false;
    if (mode === 'background') return true;
    const pref = this.antigravityWorkbench()?.prefs?.antigravityMode || '';
    if (pref === 'background') return true;
    return false;
  },

  shouldUseAntigravityAcpForNew(args = {}) {
    return this.shouldUseAntigravityAcp(args, null);
  },

  ensureAntigravityAcp() {
    if (this._antigravityAcpClient) return this._antigravityAcpClient;
    const configDir = this.config?.configFile ? path.dirname(this.config.configFile) : '';
    let geminiDir = '';
    let appDataDir = 'antigravity-cli';
    this._antigravityAcpUsesUnified = false;
    if (this.antigravityHomeDir && this.antigravityAcpUnified !== false) {
      try {
        const unified = agAcp.prepareUnifiedAcpAppDir(this.antigravityHomeDir);
        geminiDir = unified.geminiDir;
        appDataDir = unified.appDataDir;
        this.antigravityAcpUnifiedDir = unified.acpAppDir;
        this._antigravityAcpUsesUnified = true;
      } catch (error) {
        this.log?.(error);
      }
    }
    if (!geminiDir) {
      const acpHome = this.antigravityAcpHomeDir || agAcp.antigravityAcpHome(this.antigravityHomeDir || '');
      this.antigravityAcpHomeDir = acpHome;
      geminiDir = path.dirname(acpHome);
      appDataDir = path.basename(acpHome);
    }
    const client = new agAcp.AntigravityAcp({
      executablePath: this.config?.antigravityCliPath || '',
      configDir,
      geminiDir,
      appDataDir,
      authMethod: this.config?.antigravityAuthMethod || 'oauth-personal',
      log: (err) => this.log?.(err),
    });
    this._wireAntigravityAcpClient(client);
    return client;
  },

  _wireAntigravityAcpClient(client) {
    this._antigravityAcpClient = client;
    this.antigravityAcpRunning ||= new Map();
    this.antigravityAcpApprovals ||= new Map();
    this.antigravityAcpQuestions ||= new Map();
    client.on('update', (sessionId, update) => this.handleAntigravityAcpUpdate(sessionId, update));
    client.on('permission', (rpcId, params) => this.handleAntigravityAcpPermission(rpcId, params));
    client.on('elicitation', (rpcId, params) => this.handleAntigravityAcpElicitation(rpcId, params));
    client.on('exit', (error) => this.handleAntigravityAcpExit(error));
  },

  markAntigravityAcpInterrupted(meta, at) {
    Object.assign(meta, { running: false, acpWorkerPid: 0, lastAcpEndedAt: at,
      stoppedAt: at, waitingApproval: false, notFullyIdle: false, indexVersion: 0 });
    if (meta.waiting?.source === 'antigravity-acp') {
      meta.waiting = null;
      meta.waitingId = null;
    }
  },

  legacyInterruptedAntigravityAcpAt(id, meta) {
    if (!meta.running || !meta.sentAt || meta.lastAcpEndedAt || meta.waiting || meta.waitingApproval
      || !ag.STATUS_ACTIVE.has(meta.lastStatus) || !this.antigravityHomeDir
      || meta.homeDir !== this.antigravityHomeDir) return 0;
    const sent = meta.deliveries?.findLast(row => row.state === 'started' && !row.receiptSource && row.startedAt === meta.sentAt);
    if (!sent?.text) return 0;
    // Before worker PIDs were persisted, only recover if the private ACP index,
    // native index, shared step log and local send receipt identify the same turn.
    const home = this.antigravityHomeDir;
    const desktop = ag.readConversationSummaries(home).get(id);
    const acp = ag.readConversationSummaries(path.join(path.dirname(home), 'antigravity-khlink')).get(id);
    if (!desktop?.activityAt || desktop.activityAt >= meta.sentAt || desktop.notFullyIdle
      || desktop.status !== 'CASCADE_RUN_STATUS_IDLE' || acp?.status !== 'CASCADE_RUN_STATUS_IDLE'
      || acp.notFullyIdle || !(acp.activityAt >= meta.lastAt && meta.lastAt >= meta.sentAt)
      || Date.now() - acp.activityAt < TURN_END_QUIET_MS || !(acp.userIdx >= 0)
      || acp.stepCount !== meta.lastIdx + 1) return 0;
    try {
      const state = ag.readSendState(path.join(home, 'conversations', id + '.db'), sent.text, acp.userIdx - 1);
      if (state.lastIdx === meta.lastIdx && state.receipt?.idx === acp.userIdx
        && state.receipt.status === ag.STATUS_DONE && state.receipt.at >= meta.sentAt) return acp.activityAt;
    } catch { /* unavailable history is not proof the turn was interrupted */ }
    return 0;
  },

  recoverInterruptedAntigravityAcpTurns({ legacy = false } = {}) {
    let changed = false;
    for (const [id, meta] of this.antigravityThreads || []) {
      if (this.antigravityAcpRunning?.has(id)) continue;
      if (legacy && meta.acpWorkerPid === undefined) {
        const endedAt = this.legacyInterruptedAntigravityAcpAt(id, meta);
        if (endedAt) {
          this.markAntigravityAcpInterrupted(meta, endedAt);
          changed = true;
        }
      }
      if (!Number.isSafeInteger(meta.acpWorkerPid) || meta.acpWorkerPid <= 0) continue;
      try { process.kill(meta.acpWorkerPid, 0); } catch (error) {
        if (error.code !== 'ESRCH') continue;
        // A native turn may already have started since the last checkpoint.
        // Use the old turn's watermark so a newer DB step still wins.
        this.markAntigravityAcpInterrupted(meta, Math.max(meta.lastAt || 0, meta.sentAt || 0));
        changed = true;
      }
    }
    if (changed) this.saveAntigravityThreads();
  },

  stopAntigravityAcp() {
    this.cancelAntigravityAcpIdleRelease?.();
    const interruptedAt = Date.now();
    for (const [id, run] of this.antigravityAcpRunning || []) {
      run.stopped = true;
      const meta = this.antigravityThreads?.get(id);
      if (meta) this.markAntigravityAcpInterrupted(meta, interruptedAt);
    }
    if (this.antigravityAcpRunning?.size) this.saveAntigravityThreads?.();
    try { this._antigravityAcpClient?.stop(); } catch (error) { this.log?.(error); }
    this.antigravityAcpRunning?.clear?.();
    this.antigravityAcpApprovals?.clear?.();
    this.antigravityAcpQuestions?.clear?.();
    this._antigravityAcpDirtySessions?.clear?.();
  },

  scheduleAntigravityAcpPoll(threadId, delayMs = 900) {
    this._antigravityAcpPollTimers ||= new Map();
    if (this._antigravityAcpPollTimers.has(threadId)) return;
    const timer = setTimeout(() => {
      this._antigravityAcpPollTimers?.delete(threadId);
      this.pollAntigravity?.().catch?.((error) => this.log?.(error));
    }, delayMs);
    timer.unref?.();
    this._antigravityAcpPollTimers.set(threadId, timer);
  },

  handleAntigravityAcpUpdate(sessionId, update = {}) {
    if (!sessionId || !update) return;
    const meta = this.antigravityThreads?.get?.(sessionId);
    const run = this.antigravityAcpRunning?.get?.(sessionId);
    const kind = String(update.sessionUpdate || '');

    if (kind === 'agent_message_chunk') {
      if (run?.stopped) return;
      const delta = typeof update.content?.text === 'string' ? update.content.text : '';
      if (delta) {
        if (run) run.text += delta;
        this.antigravityWorkbench()?.onStreamDelta?.(sessionId, { channel: 'text', delta, itemId: run?.streamItemId || null });
      }
      return;
    }
    if (kind === 'agent_thought_chunk') {
      if (run?.stopped) return;
      const delta = typeof update.content?.text === 'string' ? update.content.text : '';
      if (delta) {
        if (run) run.thought += delta;
        this.antigravityWorkbench()?.onStreamDelta?.(sessionId, { channel: 'reasoning', delta, itemId: run?.streamItemId || null });
      }
      return;
    }
    if (kind === 'session_info_update' && update.title && meta) {
      const nextTitle = String(update.title).trim();
      if (nextTitle && meta.title !== nextTitle) {
        meta.title = nextTitle;
        meta.acpTitle = nextTitle;
        meta.updatedAt = Date.now();
        this.uploadAntigravityIndex?.(sessionId, meta, { indexChanged: true }).catch?.((error) => this.log?.(error));
        this.saveAntigravityThreads?.();
        this.emit?.('threads.updated', sessionId, { updatedAt: Date.now() });
      }
      return;
    }
    if (kind === 'config_option_update' && Array.isArray(update.configOptions)) {
      const shaped = agAcp.acpCatalogFromSession({
        configOptions: update.configOptions,
        models: this._antigravityAcpClient?.sessionConfigs?.get(sessionId)?.models || this._antigravityAcpClient?.lastModels,
        modes: this._antigravityAcpClient?.sessionConfigs?.get(sessionId)?.modes || this._antigravityAcpClient?.lastModes,
        permissionOverride: meta?.acpPermissionOverride || '',
      });
      if (shaped.catalog) {
        this.saveAntigravityAcpCatalogCache?.({ catalog: shaped.catalog, permissionCatalog: shaped.permissionCatalog });
      }
      if (meta) {
        meta.settings = { ...shaped.settings, at: Date.now() };
        if (this._antigravityAcpClient?.attached?.has?.(sessionId)) {
          meta.acpSavedSettings = {
            model: shaped.settings.model || meta.acpSavedSettings?.model || '',
            effort: shaped.settings.effort || meta.acpSavedSettings?.effort || '',
            permissionMode: shaped.settings.permissionMode || meta.acpSavedSettings?.permissionMode || '',
          };
        }
        if (shaped.settings.model) meta.model = shaped.settings.model.replace(/^antigravity\//, '');
        this.saveAntigravityThreads?.();
      }
      return;
    }
    if (kind === 'tool_call' || kind === 'tool_call_update' || kind === 'plan') {
      if (run?.stopped) return;
      // Rotate streamItemId when a new tool call starts so post-tool prose starts
      // a fresh live bubble instead of gluing onto pre-tool text already synced from SQLite.
      if (kind === 'tool_call' && run && (run.text || run.thought)) {
        run.streamSeg = (run.streamSeg || 0) + 1;
        run.streamItemId = `ag-acp-live-${run.startedAt}-${run.streamSeg}`;
        run.text = '';
        run.thought = '';
      }
      this.scheduleAntigravityAcpPoll(sessionId, 800);
    }
  },

  handleAntigravityAcpPermission(rpcId, params = {}) {
    const parsed = agAcp.parseAcpPermission(rpcId, params);
    const threadId = parsed.sessionId;
    const meta = threadId ? this.antigravityThreads?.get?.(threadId) : null;

    if (parsed.kind === 'question') {
      this.antigravityAcpQuestions ||= new Map();
      this.antigravityAcpQuestions.set(parsed.requestId, { threadId, rpcId, parsed });
      if (meta) {
        meta.waiting = parsed.waiting;
        meta.waitingId = parsed.requestId;
        meta.waitingAt = Date.now();
        this.announceAntigravityStatus?.(threadId, meta);
        this.saveAntigravityThreads?.();
      }
      this.emit?.('antigravity.question', threadId, { threadId, backend: 'antigravity', ...parsed.waiting });
      return;
    }

    const permissionMode = meta?.acpPermissionOverride || meta?.settings?.permissionMode || '';
    if (permissionMode === 'Turbo') {
      try {
        this._antigravityAcpClient?.respond(rpcId, agAcp.chooseAcpPermissionOutcome(parsed.options, 'accept'));
      } catch (error) { this.log?.(error); }
      return;
    }

    this.antigravityAcpApprovals ||= new Map();
    this.antigravityAcpApprovals.set(parsed.requestId, { threadId, ...parsed });
    if (meta) {
      meta.waitingApproval = true;
      this.announceAntigravityStatus?.(threadId, meta);
    }
    const allowAlways = parsed.options.some((o) => o.kind === 'allow_always');
    this.emit?.('approval.request', threadId, {
      threadId,
      backend: 'antigravity',
      rpcId: parsed.requestId,
      requestId: parsed.requestId,
      method: 'antigravity/request_permission',
      request: {
        kind: 'approval',
        type: 'tool',
        tool: parsed.tool,
        title: parsed.title,
        input: parsed.input,
        detail: parsed.summary,
        summary: parsed.summary,
        allowSession: allowAlways,
        allowForSession: allowAlways,
      },
      expiresAt: 0,
    });
  },

  handleAntigravityAcpElicitation(rpcId, params = {}) {
    const parsed = agAcp.parseAcpElicitation(rpcId, params);
    if (!parsed) {
      try { this._antigravityAcpClient?.respond(rpcId, { action: 'cancel' }); } catch {}
      return;
    }
    const threadId = parsed.sessionId;
    const meta = threadId ? this.antigravityThreads?.get?.(threadId) : null;
    this.antigravityAcpQuestions ||= new Map();
    this.antigravityAcpQuestions.set(parsed.requestId, { threadId, rpcId, parsed });
    if (meta) {
      meta.waiting = parsed.waiting;
      meta.waitingId = parsed.requestId;
      meta.waitingAt = Date.now();
      this.announceAntigravityStatus?.(threadId, meta);
      this.saveAntigravityThreads?.();
    }
    this.emit?.('antigravity.question', threadId, { threadId, backend: 'antigravity', ...parsed.waiting });
  },

  handleAntigravityAcpExit(error) {
    // Detached handles belong to this daemon. A new daemon always loads SQLite.
    this._antigravityAcpDirtySessions?.clear?.();
    if (this.antigravityAcpApprovals?.size) {
      for (const [reqId, item] of this.antigravityAcpApprovals) {
        const meta = this.antigravityThreads?.get?.(item.threadId);
        if (meta) meta.waitingApproval = false;
        this.emit?.('approval.resolved', item.threadId, { rpcId: reqId, threadId: item.threadId });
      }
      this.antigravityAcpApprovals.clear();
    }
    if (this.antigravityAcpQuestions?.size) {
      for (const [, item] of this.antigravityAcpQuestions) {
        const meta = this.antigravityThreads?.get?.(item.threadId);
        if (meta?.waiting?.source === 'antigravity-acp') {
          meta.waiting = null;
          meta.waitingId = null;
          this.announceAntigravityStatus?.(item.threadId, meta);
        }
        this.emit?.('antigravity.question', item.threadId, { threadId: item.threadId, cleared: true });
      }
      this.antigravityAcpQuestions.clear();
    }
    const exitedAt = Date.now();
    let changed = false;
    for (const [threadId] of this.antigravityAcpRunning || []) {
      const meta = this.antigravityThreads?.get?.(threadId);
      if (meta) {
        meta.running = false;
        meta.waitingApproval = false;
        changed = true;
        meta.lastAcpEndedAt = exitedAt;
        meta.acpWorkerPid = 0;
        this.announceAntigravityStatus?.(threadId, meta);
      }
      this.antigravityWorkbench()?.clearStream?.(threadId);
    }
    if (changed) this.saveAntigravityThreads?.();
    this.antigravityAcpRunning?.clear?.();
    if (error) this.log?.(error);
  },

  resolveAntigravityAcpApproval(payload = {}) {
    const reqId = String(payload.requestId || payload.rpcId || '').trim();
    const pending = reqId ? this.antigravityAcpApprovals?.get?.(reqId) : null;
    if (!pending) {
      if (reqId) {
        this.emit?.('approval.result', payload.threadId || null, {
          rpcId: reqId,
          accepted: false,
          expired: true,
          message: '这个请求已结束或已由其他设备处理，请刷新对话。',
        });
      }
      return false;
    }
    if (payload.threadId && pending.threadId && payload.threadId !== pending.threadId) {
      this.emit?.('approval.result', payload.threadId, {
        rpcId: reqId,
        accepted: false,
        message: '问题所属对话不一致，未提交回答。',
      });
      return false;
    }
    this.antigravityAcpApprovals.delete(reqId);
    const decision = payload.decision != null
      ? String(payload.decision)
      : (payload.approved === true ? 'accept' : 'decline');
    try {
      this._antigravityAcpClient?.respond(pending.rpcId, agAcp.chooseAcpPermissionOutcome(pending.options, decision));
    } catch (error) {
      this.log?.(error);
      return false;
    }
    const meta = pending.threadId ? this.antigravityThreads?.get?.(pending.threadId) : null;
    if (meta && !this.hasPendingAntigravityAcpApproval(pending.threadId)) {
      meta.waitingApproval = false;
      this.announceAntigravityStatus?.(pending.threadId, meta);
    }
    this.emit?.('approval.resolved', pending.threadId, { rpcId: reqId, threadId: pending.threadId });
    return true;
  },

  answerAntigravityAcpQuestion(threadId, meta, requestId, answers = []) {
    const map = this.antigravityAcpQuestions;
    let entry = requestId && map?.get(requestId);
    if (!entry && map) {
      for (const candidate of map.values()) {
        if (candidate.threadId === threadId) { entry = candidate; break; }
      }
    }
    if (!entry) return false;
    const key = entry.parsed.requestId;
    map.delete(key);
    if (entry.parsed.elicitation) {
      const response = agAcp.buildAcpElicitationResponse(entry.parsed, answers);
      this._antigravityAcpClient?.respond(entry.rpcId, response);
    } else {
      const first = answers[0] || {};
      const choice = String(first.labels?.[0] || first.other || '').trim();
      const matched = entry.parsed.options.find((o) => o.optionId === choice || String(o.name || '').trim() === choice);
      const outcome = matched
        ? { outcome: { outcome: 'selected', optionId: matched.optionId } }
        : { outcome: { outcome: 'cancelled' } };
      this._antigravityAcpClient?.respond(entry.rpcId, outcome);
    }
    if (meta) {
      meta.waiting = null;
      meta.waitingId = null;
      meta.lastAcpQuestionAnsweredAt = Date.now();
      this.announceAntigravityStatus?.(threadId, meta);
      this.saveAntigravityThreads?.();
    }
    this.emit?.('antigravity.question', threadId, { threadId, cleared: true });
    return true;
  },

  hasPendingAntigravityAcpQuestion(threadId) {
    for (const item of this.antigravityAcpQuestions?.values?.() || []) {
      if (item.threadId === threadId) return true;
    }
    return false;
  },

  hasPendingAntigravityAcpApproval(threadId) {
    for (const item of this.antigravityAcpApprovals?.values?.() || []) {
      if (item.threadId === threadId) return true;
    }
    return false;
  },

  resolveExistingAcpCwd(preferred = '') {
    for (const candidate of [preferred, this.config?.workspace, os.homedir()]) {
      const dir = String(candidate || '').trim();
      if (!dir) continue;
      try {
        if (fs.statSync(dir).isDirectory()) return dir;
      } catch {}
    }
    return os.homedir();
  },

  async probeAntigravityAcpCatalog({ force = false } = {}) {
    if (!this.antigravityAcpAvailable()) return null;
    const acp = this.ensureAntigravityAcp();
    if (!force && (acp.lastConfigOptions?.length || acp.lastModels?.availableModels?.length)) {
      const shaped = agAcp.acpCatalogFromSession({
        configOptions: acp.lastConfigOptions,
        models: acp.lastModels,
        modes: acp.lastModes,
      });
      if (shaped.catalog) {
        this.saveAntigravityAcpCatalogCache?.({ catalog: shaped.catalog, permissionCatalog: shaped.permissionCatalog });
        return shaped;
      }
    }
    // Always probe in an isolated temp dir instead of attaching a real user
    // Desktop conversation (which may be actively running or very large).
    const tmpGemini = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-agy-probe-'));
    const probeClient = new agAcp.AntigravityAcp({
      executablePath: this.antigravityAcpBinary()?.path || '',
      geminiDir: tmpGemini,
      appDataDir: 'antigravity-cli',
      authMethod: this.config?.antigravityAuthMethod || 'oauth-personal',
      log: (err) => this.log?.(err),
    });
    try {
      await probeClient.start();
      const created = await probeClient.newSession(tmpGemini);
      const shaped = agAcp.acpCatalogFromSession({
        configOptions: created?.configOptions || probeClient.lastConfigOptions,
        models: created?.models || probeClient.lastModels,
        modes: created?.modes || probeClient.lastModes,
      });
      if (shaped.catalog) {
        acp.lastConfigOptions = created?.configOptions || probeClient.lastConfigOptions;
        acp.lastModels = created?.models || probeClient.lastModels;
        acp.lastModes = created?.modes || probeClient.lastModes;
        this.saveAntigravityAcpCatalogCache?.({ catalog: shaped.catalog, permissionCatalog: shaped.permissionCatalog });
      }
      return shaped;
    } finally {
      try { probeClient.stop(); } catch {}
      setTimeout(() => { try { fs.rmSync(tmpGemini, { recursive: true, force: true }); } catch {} }, 500).unref?.();
    }
  },

  hasActiveAntigravityAcpWork(excludeSessionId = null) {
    for (const id of this._antigravityAcpStarts?.keys?.() || []) {
      if (id !== excludeSessionId) return true;
    }
    for (const id of this.antigravityAcpRunning?.keys?.() || []) {
      if (id !== excludeSessionId) return true;
    }
    for (const item of this.antigravityAcpApprovals?.values?.() || []) {
      if (item?.threadId !== excludeSessionId) return true;
    }
    for (const item of this.antigravityAcpQuestions?.values?.() || []) {
      if (item?.threadId !== excludeSessionId) return true;
    }
    for (const id of this._antigravityAcpClient?.attaching?.keys?.() || []) {
      if (id !== excludeSessionId) return true;
    }
    if (!excludeSessionId && (this._antigravityAcpClient?.pending?.size || 0) > 0) {
      return true;
    }
    return false;
  },

  cancelAntigravityAcpIdleRelease() {
    if (this._antigravityAcpIdleTimer) {
      clearTimeout(this._antigravityAcpIdleTimer);
      this._antigravityAcpIdleTimer = null;
    }
  },

  _isAntigravityAcpClientAlive(acp = this._antigravityAcpClient) {
    if (!acp) return false;
    if (typeof acp.isRunning === 'function') return Boolean(acp.isRunning());
    return Boolean(acp.child || acp.ready);
  },

  scheduleAntigravityAcpIdleRelease(delayMs) {
    this.cancelAntigravityAcpIdleRelease();
    if (!this._isAntigravityAcpClientAlive()) return;
    if (this.hasActiveAntigravityAcpWork()) return;
    const ms = Number.isFinite(Number(delayMs))
      ? Math.max(0, Number(delayMs))
      : (Number.isFinite(Number(this.antigravityAcpIdleReleaseMs)) ? Math.max(0, Number(this.antigravityAcpIdleReleaseMs)) : ACP_IDLE_RELEASE_MS);
    this._antigravityAcpIdleTimer = setTimeout(() => {
      this._antigravityAcpIdleTimer = null;
      this.releaseIdleAntigravityAcp('idle_timeout');
    }, ms);
    this._antigravityAcpIdleTimer.unref?.();
  },

  releaseIdleAntigravityAcp(reason = 'idle') {
    this.cancelAntigravityAcpIdleRelease();
    const acp = this._antigravityAcpClient;
    if (!this._isAntigravityAcpClientAlive(acp)) {
      this._antigravityAcpDirtySessions?.clear?.();
      return { released: false, reason: 'not_running' };
    }
    if (this.hasActiveAntigravityAcpWork()) {
      return { released: false, busy: true };
    }
    try { acp.stop(); } catch (error) { this.log?.(error); }
    this._antigravityAcpDirtySessions?.clear?.();
    this.log?.(`[antigravity-acp] released idle daemon (${reason})`);
    return { released: true, reason };
  },

  releaseAntigravityAcpSession(sessionId, reason = 'desktop_handover') {
    if (!sessionId) return this.releaseIdleAntigravityAcp(reason);
    if (this.antigravityAcpRunning?.has?.(sessionId)) {
      return { released: false, busy: true };
    }
    const acp = this._antigravityAcpClient;
    if (acp?.attached?.has?.(sessionId)) {
      if (typeof acp.detach === 'function') {
        acp.detach(sessionId);
      } else {
        acp.attached?.delete?.(sessionId);
        acp.sessionConfigs?.delete?.(sessionId);
      }
      if (this._isAntigravityAcpClientAlive(acp)) {
        this._antigravityAcpDirtySessions ||= new Set();
        this._antigravityAcpDirtySessions.add(sessionId);
      }
    }
    if (!this.hasActiveAntigravityAcpWork()) {
      return this.releaseIdleAntigravityAcp(reason);
    }
    return { released: false, detached: true, deferredRestart: true };
  },

  antigravityConversationAdvanced(meta, conversation) {
    return conversation && Number.isInteger(meta.lastIdx)
      && (conversation.lastIdx !== meta.lastIdx
        || conversation.lastType !== (meta.lastType ?? null)
        || conversation.lastStatus !== (meta.lastStatus ?? null)
        || (conversation.lastAt != null && conversation.lastAt !== meta.lastAt));
  },

  antigravityAcpFinishedWithoutNewTurn(meta, stat, conversation = null) {
    const endedAt = Number(meta.lastAcpEndedAt) || 0;
    const lastAt = conversation?.lastAt || meta.lastAt || 0;
    return Boolean(endedAt && endedAt >= (meta.sentAt || 0) && lastAt <= endedAt + 2_000
      && (conversation?.lastAt || stat.mtimeMs <= endedAt + 3_000
        || (lastAt && stat.mtimeMs === meta.mtimeMs && stat.size === meta.size)));
  },

  antigravityDesktopSummaryBusy(meta, summary) {
    // Native Desktop marks activity before the conversation DB may write a step.
    // Only a dated summary from before the last ACP turn can be ignored.
    return Boolean(summary?.notFullyIdle
      && (!summary.activityAt || summary.activityAt >= (meta.lastAcpEndedAt || 0)));
  },

  // Fast synchronous pre-flight check against SQLite/WAL + conversation_summaries.db
  // so background ACP never collides with a foreground Antigravity Desktop turn that
  // started between 4s poll ticks, and flushes stale ACP caches when Desktop wrote newer turns.
  inspectAntigravityDesktopLiveState(id, meta) {
    if (!id || !meta || this.antigravityAcpOnlyThread?.(meta)) {
      return { desktopBusy: false, desktopModified: false, dirtyBlocked: false };
    }
    const acpRunning = Boolean(this.antigravityAcpRunning?.has?.(id));
    if (acpRunning) {
      return { desktopBusy: false, desktopModified: false, dirtyBlocked: false };
    }
    const desktopDispatching = Boolean(meta.deliveries?.some((entry) => entry.state === 'dispatching'));
    let desktopBusy = Boolean(meta.running || meta.notFullyIdle || desktopDispatching);
    let desktopModified = false;
    const homeDir = meta.homeDir || this.antigravityHomeDir || '';
    if (homeDir) {
      const dbFile = path.join(homeDir, 'conversations', `${id}.db`);
      let stat = null;
      try { stat = fs.statSync(dbFile); } catch {}
      if (stat) {
        try {
          const wal = fs.statSync(`${dbFile}-wal`);
          if (wal.size > 0) stat = { mtimeMs: Math.max(stat.mtimeMs, wal.mtimeMs), size: stat.size + wal.size };
        } catch {}
        const fileMoved = stat.mtimeMs !== meta.mtimeMs || stat.size !== meta.size;
        let summary = null;
        try {
          const summaries = ag.readConversationSummaries(homeDir);
          summary = summaries.get(id) || null;
        } catch {}
        let conversation = null;
        if (fileMoved) {
          try { conversation = ag.readConversation(dbFile, meta.lastIdx ?? -1, meta.openIdx ?? null); } catch {}
        }
        const advanced = this.antigravityConversationAdvanced(meta, conversation);
        const acpJustFinished = this.antigravityAcpFinishedWithoutNewTurn(meta, stat, conversation);
        const summaryBusy = this.antigravityDesktopSummaryBusy(meta, summary);
        if (acpJustFinished && !advanced && !summaryBusy && !desktopDispatching) {
          desktopBusy = false;
        }
        // not_fully_idle also covers background work from previous turns.
        // Check both stores before allowing ACP to resume this exact thread.
        let closedDesktopTurn = false;
        if ((desktopBusy || summaryBusy) && summary?.status === 'CASCADE_RUN_STATUS_IDLE' && summary.activityAt
          && Date.now() - Math.max(summary.activityAt, meta.sentAt || 0) >= TURN_END_QUIET_MS
          && !desktopDispatching && !meta.waiting && !meta.waitingApproval
          && !(meta.windowState?.foreground && meta.windowState.active && Date.now() - meta.windowState.at < 10_000)) {
          try { closedDesktopTurn = ag.currentTurnClosed(dbFile, summary); } catch { /* busy or older DB: keep waiting */ }
        }
        if (closedDesktopTurn) {
          desktopBusy = false;
        } else if (summaryBusy) {
          desktopBusy = true;
          meta.notFullyIdle = true;
          meta.summaryStatus = summary.status || meta.summaryStatus || '';
        }
        // A WAL checkpoint or compaction is not a Desktop conversation edit.
        desktopModified = Boolean(advanced && !acpJustFinished);
        if (advanced && ag.STATUS_ACTIVE.has(conversation.lastStatus) && !this.antigravityStopped(meta)) {
          desktopBusy = true;
        }
      }
    }
    if ((desktopModified || desktopBusy) && this._antigravityAcpClient?.attached?.has?.(id)) {
      this.releaseAntigravityAcpSession(id, desktopBusy ? 'desktop_active_preflight' : 'desktop_modified_preflight');
    }
    if (desktopBusy && !meta.running) {
      meta.running = true;
      this.announceAntigravityStatus?.(id, meta);
      this.saveAntigravityThreads?.();
    }
    const dirtyBlocked = Boolean(this._antigravityAcpDirtySessions?.has?.(id) && this.hasActiveAntigravityAcpWork(id));
    return { desktopBusy, desktopModified, dirtyBlocked };
  },

  async attachAntigravityAcpSession(sessionId, meta) {
    this.cancelAntigravityAcpIdleRelease();
    const acp = this.ensureAntigravityAcp();
    // If Desktop wrote to this conversation while this `agy acp` process was alive,
    // restart the daemon when idle so `session/resume` reloads the latest SQLite state.
    const isDirty = Boolean(this._antigravityAcpDirtySessions?.has?.(sessionId) || acp.dirtySessions?.has?.(sessionId));
    if (isDirty) {
      if (!this.hasActiveAntigravityAcpWork(sessionId) && this._isAntigravityAcpClientAlive(acp)) {
        try { acp.stop(); } catch (error) { this.log?.(error); }
        this._antigravityAcpDirtySessions?.clear?.();
      } else if (this.hasActiveAntigravityAcpWork(sessionId)) {
        const err = new Error('电脑端反重力刚更新了该对话，等待其他后台任务完成后再同步加载');
        err.code = 'ACP_DIRTY_BUSY';
        throw err;
      }
    }
    const wasAttached = acp.attached.has(sessionId);
    const result = await acp.attach(sessionId, this.resolveExistingAcpCwd(meta?.cwd));
    // `agy acp session/resume` resets model, thought_level and mode to defaults
    // whenever a fresh `agy` process re-attaches an existing session. Re-apply
    // the thread's saved user preferences immediately on first attach.
    if (!wasAttached && meta) {
      const saved = meta.acpSavedSettings || meta.settings || null;
      const savedModel = String(saved?.model || '').trim();
      const savedEffort = String(saved?.effort || '').trim();
      const savedPerm = agAcp.normalizeAcpPermission(meta.acpPermissionOverride || saved?.permissionMode || '');
      if (savedModel || savedEffort || savedPerm) {
        const cfg = acp.sessionConfigs.get(sessionId) || {};
        const liveOpts = cfg.configOptions || acp.lastConfigOptions || [];
        const before = agAcp.acpCatalogFromSession({
          configOptions: liveOpts,
          models: cfg.models || acp.lastModels,
          modes: cfg.modes || acp.lastModes,
          permissionOverride: savedPerm,
        });
        const resolved = agAcp.resolveAcpModelSelection(savedModel, savedEffort, liveOpts);
        if (resolved.unknown) this.log?.(`antigravity: saved model ${savedModel} is no longer offered; using the default`);
        else if (resolved.modelId && `antigravity/${resolved.modelId}` !== before.settings.model) {
          try { await acp.setModel(sessionId, resolved.modelId); } catch (error) { this.log?.(error); }
        }
        if (resolved.effort && resolved.effort !== before.settings.effort) {
          try { await acp.setThoughtLevel(sessionId, resolved.effort); } catch (error) { this.log?.(error); }
        }
        if (savedPerm) {
          const targetMode = agAcp.acpModeForPermission(savedPerm, before.availableModeIds);
          const currentMode = String((liveOpts.find((o) => o && (o.id === 'mode' || o.category === 'mode'))?.currentValue) || cfg.modes?.currentModeId || 'default');
          if (targetMode && targetMode !== currentMode) {
            try { await acp.setMode(sessionId, targetMode); } catch (error) { this.log?.(error); }
          }
          meta.acpPermissionOverride = savedPerm;
        }
      }
    }
    return result;
  },

  async applyAntigravityAcpSettings(sessionId, meta, { model = '', effort = '', permissionMode = '' } = {}) {
    const acp = this.ensureAntigravityAcp();
    await this.attachAntigravityAcpSession(sessionId, meta);
    const sessionCfg = acp.sessionConfigs.get(sessionId) || {};
    const liveConfigOptions = sessionCfg.configOptions || acp.lastConfigOptions || [];
    const resolved = agAcp.resolveAcpModelSelection(model, effort, liveConfigOptions);
    const cleanModel = resolved.modelId;
    if (resolved.unknown) throw new Error('反重力现在没有这个模型了，请在对话设置里重新选择。');
    const cleanEffort = resolved.effort;
    const cleanPermission = agAcp.normalizeAcpPermission(permissionMode);
    const beforeShaped = agAcp.acpCatalogFromSession({
      configOptions: liveConfigOptions,
      models: sessionCfg.models || acp.lastModels,
      modes: sessionCfg.modes || acp.lastModes,
      permissionOverride: meta?.acpPermissionOverride || '',
    });

    if (cleanModel) {
      await acp.setModel(sessionId, cleanModel);
    }
    if (cleanEffort) {
      try { await acp.setThoughtLevel(sessionId, cleanEffort); } catch (error) { this.log?.(error); }
    }
    if (cleanPermission) {
      const targetMode = agAcp.acpModeForPermission(cleanPermission, beforeShaped.availableModeIds);
      try { await acp.setMode(sessionId, targetMode); } catch (error) { this.log?.(error); }
      if (meta) meta.acpPermissionOverride = cleanPermission;
    }
    const latestCfg = acp.sessionConfigs.get(sessionId) || {};
    const shaped = agAcp.acpCatalogFromSession({
      configOptions: latestCfg.configOptions || acp.lastConfigOptions,
      models: latestCfg.models || acp.lastModels,
      modes: latestCfg.modes || acp.lastModes,
      permissionOverride: meta?.acpPermissionOverride || cleanPermission || '',
    });
    if (shaped.catalog) {
      this.saveAntigravityAcpCatalogCache?.({ catalog: shaped.catalog, permissionCatalog: shaped.permissionCatalog });
    }
    if (meta) {
      meta.settings = { ...shaped.settings, at: Date.now() };
      meta.acpSavedSettings = {
        model: shaped.settings.model || meta.acpSavedSettings?.model || '',
        effort: shaped.settings.effort || meta.acpSavedSettings?.effort || '',
        permissionMode: shaped.settings.permissionMode || meta.acpSavedSettings?.permissionMode || '',
      };
      if (shaped.settings.model) meta.model = shaped.settings.model.replace(/^antigravity\//i, '');
      this.saveAntigravityThreads?.();
    }
    return shaped;
  },

  buildAntigravityAcpPromptBlocks(text = '', imagePaths = []) {
    const blocks = [];
    for (const imgPath of imagePaths || []) {
      try {
        const bytes = fs.readFileSync(imgPath);
        if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) continue;
        const mimeType = detectImageMime(bytes) || 'image/png';
        blocks.push({ type: 'image', data: bytes.toString('base64'), mimeType });
      } catch (error) { this.log?.(error); }
    }
    const cleanText = String(text || '').trim();
    if (cleanText || !blocks.length) {
      blocks.push({ type: 'text', text: cleanText || '请看图片' });
    }
    return blocks;
  },

  writeAntigravityAcpAnnotationTitle(threadId, title, meta = null) {
    const home = this.antigravityConversationHomeDir(meta) || agAcp.antigravityAcpHome(this.antigravityHomeDir || '');
    const annDir = path.join(home, 'annotations');
    fs.mkdirSync(annDir, { recursive: true });
    const file = path.join(annDir, `${threadId}.pbtxt`);
    let existing = '';
    try { existing = fs.readFileSync(file, 'utf8'); } catch {}
    const escaped = String(title || '').replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    let next;
    if (/title:\s*"(?:\\.|[^"\\])*"/.test(existing)) {
      next = existing.replace(/title:\s*"(?:\\.|[^"\\])*"/, () => `title:"${escaped}"`);
    } else {
      next = `${existing ? `${existing.trimEnd()}\n` : ''}title:"${escaped}"\n`;
    }
    writeFileAtomic(file, next);
  },

  async syncSingleAntigravityAcpConversation(id) {
    if (!this.config?.accountKey) return false;
    const meta = this.antigravityThreads?.get?.(id) || null;
    const home = this.antigravityConversationHomeDir(meta) || agAcp.antigravityAcpHome(this.antigravityHomeDir || '');
    const dir = path.join(home, 'conversations');
    const name = `${id}.db`;
    if (!fs.existsSync(path.join(dir, name))) return false;
    const isLegacyAcpOnly = this.antigravityAcpOnlyThread(meta);
    return this.syncAntigravityConversation(dir, name, id, null, null, false, { homeDir: home, acpManaged: isLegacyAcpOnly });
  },

  recordAntigravityAcpDelivery(meta, entry, state = 'started') {
    const now = Date.now();
    const record = {
      id: entry.id,
      text: entry.text,
      displayText: entry.displayText,
      createdAt: entry.createdAt || now,
      startedAt: state === 'started' ? now : (entry.startedAt || null),
      state,
      stateVersion: Math.max(now, (entry.stateVersion || 0) + 1),
      ...(entry.attachments?.length ? { attachments: entry.attachments } : {}),
    };
    const prev = Array.isArray(meta.deliveries) ? meta.deliveries.filter((d) => d.id !== entry.id) : [];
    meta.deliveries = [...prev.slice(-39), record];
    return record;
  },

  startAntigravityAcpTurn(id, meta, entry, options) {
    const starts = (this._antigravityAcpStarts ||= new Map());
    const existing = starts.get(id);
    if (existing?.id === entry.id) return existing.promise;
    if (existing) return Promise.reject(new Error('反重力正在发送此对话中的另一条消息'));
    const promise = this.dispatchAntigravityAcpTurn(id, meta, entry, options)
      .finally(() => starts.delete(id));
    starts.set(id, { id: entry.id, promise });
    return promise;
  },

  async dispatchAntigravityAcpTurn(id, meta, entry, { steer = false } = {}) {
    let acp;
    let blocks;
    try {
      acp = this.ensureAntigravityAcp();
      await this.attachAntigravityAcpSession(id, meta);
      if (this.stopping) {
        const error = new Error('连接器正在重载，稍后再发送');
        error.code = 'ACP_DIRTY_BUSY';
        throw error;
      }
      blocks = this.buildAntigravityAcpPromptBlocks(entry.text, entry.imagePaths);
    } catch (error) {
      if (error.code !== 'ACP_DIRTY_BUSY' || !meta.queue?.some((row) => row.id === entry.id)) {
        this.releaseFollowupAttachments?.(entry);
      }
      throw error;
    }
    const now = Date.now();
    this.antigravityAcpRunning ||= new Map();

    if (steer && this.antigravityAcpRunning.has(id)) {
      const existingRun = this.antigravityAcpRunning.get(id);
      this.cancelAntigravityAcpIdleRelease?.();
      meta.queue = meta.queue?.filter((row) => row.id !== entry.id);
      this.recordAntigravityAcpDelivery(meta, entry, 'started');
      meta.running = true;
      meta.updatedAt = now;
      this.saveAntigravityThreads?.();
      existingRun.inFlightPrompts = (existingRun.inFlightPrompts || 1) + 1;
      // agy acp 1.5.0+ natively steers an in-flight turn when a prompt arrives concurrently.
      // agy acp resolves the superseded prompt immediately while continuing on the steer prompt,
      // so track every concurrent prompt on existingRun and only finish/idle-release when all settle.
      const steerPromise = acp.prompt(id, blocks);
      steerPromise.then(
        (result) => existingRun.onPromptSettled?.(result, null, entry),
        (error) => existingRun.onPromptSettled?.(null, error, entry),
      );
      return { accepted: true, steered: true, backend: 'antigravity', deliveredTo: 'acp', item: this.antigravityQueueItem(id, entry) };
    }

    const run = {
      startedAt: now,
      text: '',
      thought: '',
      streamSeg: 0,
      streamItemId: `ag-acp-live-${now}`,
      stopped: false,
      inFlightPrompts: 1,
      onPromptSettled: null,
    };
    if (meta.lastAcpEndedAt) this.antigravityWorkbench()?.clearStream?.(id);
    this.antigravityAcpRunning.set(id, run);
    meta.queue = meta.queue?.filter((row) => row.id !== entry.id);
    this.recordAntigravityAcpDelivery(meta, entry, 'started');
    const resolvedHome = meta.homeDir
      || (this._antigravityAcpUsesUnified && this.antigravityHomeDir ? this.antigravityHomeDir : (this.antigravityAcpHomeDir || agAcp.antigravityAcpHome(this.antigravityHomeDir || '')));
    const isLegacyAcpOnly = Boolean(
      resolvedHome
      && this.antigravityAcpHomeDir
      && resolvedHome === this.antigravityAcpHomeDir
      && resolvedHome !== this.antigravityHomeDir,
    );
    Object.assign(meta, {
      acpManaged: isLegacyAcpOnly,
      acpWorkerPid: acp.child?.pid || 0,
      homeDir: resolvedHome,
      running: true,
      sentAt: now,
      stoppedAt: 0,
      lastAcpEndedAt: 0,
      waiting: null,
      waitingId: null,
      windowState: null,
      updatedAt: now,
    });
    this.announceAntigravityStatus?.(id, meta);
    this.saveAntigravityThreads?.();

    const finishTurn = async (result, error, settledEntry = entry) => {
      this.releaseFollowupAttachments?.(settledEntry);
      const currentRun = this.antigravityAcpRunning?.get(id);
      const superseded = Boolean(currentRun && currentRun !== run);
      if (superseded || (this.stopping && run.stopped && !currentRun)) return;
      run.inFlightPrompts = Math.max(0, (run.inFlightPrompts || 1) - 1);
      if (run.inFlightPrompts > 0) return;
      if (currentRun === run) this.antigravityAcpRunning.delete(id);
      // Clear any leftover approvals/questions tied to this turn.
      for (const [reqId, item] of this.antigravityAcpApprovals || []) {
        if (item.threadId === id) {
          this.antigravityAcpApprovals.delete(reqId);
          this.emit?.('approval.resolved', id, { rpcId: reqId, threadId: id });
        }
      }
      for (const [reqId, item] of this.antigravityAcpQuestions || []) {
        if (item.threadId === id) {
          this.antigravityAcpQuestions.delete(reqId);
          this.emit?.('antigravity.question', id, { threadId: id, cleared: true });
        }
      }
      const wasStopped = run.stopped || result?.stopReason === 'cancelled';
      const prevLastIdx = meta.lastIdx;
      const endedAt = Date.now();
      meta.running = false;
      meta.waiting = null;
      meta.waitingId = null;
      meta.waitingApproval = false;
      meta.lastAcpEndedAt = endedAt;
      meta.acpWorkerPid = 0;
      if (wasStopped) meta.stoppedAt = endedAt;
      if (error && !wasStopped) this.log?.(error);
      meta.mtimeMs = 0; // force fresh DB read so final items appear immediately
      // Sync this ACP session directly so an in-flight periodic pollAntigravity()
      // can never skip uploading the finished reply before clearStream() runs.
      const syncedDirect = await this.syncSingleAntigravityAcpConversation?.(id).catch?.((err) => { this.log?.(err); return false; });
      if (!syncedDirect) {
        await this.pollAntigravity?.().catch?.((err) => this.log?.(err));
      }
      // The queue can start the next turn while the previous history uploads.
      if (meta.lastAcpEndedAt !== endedAt) return;
      // If ACP rejected before writing a new STEP_ERROR into SQLite, surface the
      // error directly in conversation history so the user sees why it failed.
      const dbWroteError = meta.lastType === ag.STEP_ERROR && meta.lastIdx !== prevLastIdx;
      if (error && !wasStopped) {
        meta.lastType = ag.STEP_ERROR;
        meta.lastStatus = 7;
        if (!dbWroteError) {
          const errAt = Date.now();
          const errOrder = ((Number.isInteger(meta.lastIdx) && meta.lastIdx >= 0 ? meta.lastIdx : 0) + 1) * 10 + 9;
          const errItem = {
            id: `ag-acp-err-${errAt}`,
            order: errOrder,
            at: errAt,
            value: { type: 'error', text: `反重力后台运行失败：${String(error.message || error)}` },
          };
          try {
            if (this.config?.accountKey) await this.uploadAntigravityItems?.(id, [errItem]);
            this.emit?.('history.updated', id, { threadId: id, itemCount: 1, updatedAt: errAt, backend: 'antigravity' });
          } catch (uploadErr) { this.log?.(uploadErr); }
        }
      }
      this.antigravityWorkbench()?.clearStream?.(id);
      this.announceAntigravityStatus?.(id, meta);
      this.saveAntigravityThreads?.();
      this.drainAntigravityQueues?.().catch?.((err) => this.log?.(err));
      this.scheduleAntigravityAcpIdleRelease?.();
      if (!error && !wasStopped) {
        this.schedulePostTurnAntigravityUsageRefresh?.();
      }
    };
    run.onPromptSettled = finishTurn;

    const promptPromise = acp.prompt(id, blocks)
      .then((result) => finishTurn(result, null, entry))
      .catch((error) => finishTurn(null, error, entry));
    run.promptPromise = promptPromise;
    // Periodically poll the SQLite DB during long tool-calling turns so step items sync live.
    this.scheduleAntigravityAcpPoll(id, 1_500);
    return {
      accepted: true,
      deliveredTo: 'acp',
      backend: 'antigravity',
      item: { ...this.antigravityQueueItem(id, entry), state: 'started', blocking: false, startedAt: now },
    };
  },

  scheduleAntigravityUsageAuto(delayMs) {
    clearTimeout(this._antigravityUsageAutoTimer);
    this._antigravityUsageAutoTimer = setTimeout(() => {
      this.autoRefreshAntigravityUsage().catch((error) => { this.log(error); this.scheduleAntigravityUsageAuto(USAGE_AUTO_RETRY_MS); });
    }, Math.max(1_000, delayMs));
    this._antigravityUsageAutoTimer.unref?.();
  },

  /** Reads the quota again on schedule (2 min, up to 10 while nothing changes, via silent `agy usage --json` whenever `agy` CLI is available; never steals foreground focus via Desktop UI when absent). */
  async autoRefreshAntigravityUsage(now = Date.now()) {
    const useAcp = Boolean(this.canUseAntigravityCliUsage?.());
    if (!useAcp) {
      this._antigravityUsageQuietReason = 'cli_unavailable';
      if (this._antigravityTimer) this.scheduleAntigravityUsageAuto(USAGE_AUTO_REFRESH_MS);
      return USAGE_AUTO_REFRESH_MS;
    }
    const wait = () => Math.min(USAGE_AUTO_ACP_MAX_MS, USAGE_AUTO_ACP_REFRESH_MS * 2 ** Math.min(8, Math.max(0, (this._antigravityUsageStillRuns || 0) - 1)));
    const figures = () => JSON.stringify((this.antigravityUsageCache?.groups || []).map((g) => [g.id, g.fiveHour?.remainingPercent, g.sevenDay?.remainingPercent]));
    const last = Number(this.antigravityUsageCache?.observedAt) || 0;
    const due = last + wait() - now;
    let next = due;
    if (due <= 5_000) {
      const before = figures();
      const runs = this._antigravityUsageStillRuns || 0;
      const state = await this.refreshAntigravityUsage({ idleSeconds: 0, quiet: true });
      // A turn that finished during the read already set the count to 0.
      if (state && figures() !== before) this._antigravityUsageStillRuns = 0;
      else if ((this._antigravityUsageStillRuns || 0) === runs) this._antigravityUsageStillRuns = runs + 1;
      next = wait();
    }
    if (this._antigravityTimer) this.scheduleAntigravityUsageAuto(next);
    return next;
  },

  readAntigravityAcpUsage() {
    const configDir = this.config?.configFile ? path.dirname(this.config.configFile) : '';
    return agAcp.readAgyUsage({
      executablePath: this.config?.antigravityCliPath || this._antigravityAcpClient?.executablePath || '',
      configDir,
      execFileFn: this.execFileFn || execFile,
    });
  },

  readAntigravityThreads() {
    try { return new Map(Object.entries(JSON.parse(fs.readFileSync(this.antigravityFile, 'utf8')))); } catch { return new Map(); }
  },

  saveAntigravityThreads({ required = false } = {}) {
    try { writeFileAtomic(this.antigravityFile, JSON.stringify(Object.fromEntries(this.antigravityThreads))); }
    catch (error) { if (required) throw error; this.log(error); }
  },

  readAntigravityUsage() {
    if (!this.antigravityUsageFile) return null;
    try { return JSON.parse(fs.readFileSync(this.antigravityUsageFile, 'utf8')); } catch { return null; }
  },

  saveAntigravityUsage(value) {
    this.antigravityUsageCache = value;
    if (!this.antigravityUsageFile) return;
    try { writeFileAtomic(this.antigravityUsageFile, JSON.stringify(value)); } catch (error) { this.log(error); }
  },

  readAntigravityCatalogCache() {
    if (!this.antigravityCatalogFile) return null;
    try { return cleanDesktopCatalog(JSON.parse(fs.readFileSync(this.antigravityCatalogFile, 'utf8'))); } catch { return null; }
  },

  saveAntigravityCatalogCache(value) {
    this.antigravityCatalogCache = value;
    if (!this.antigravityCatalogFile) return;
    try { writeFileAtomic(this.antigravityCatalogFile, JSON.stringify(value)); } catch (error) { this.log(error); }
  },

  readAntigravityAcpCatalogCache() {
    if (!this.antigravityAcpCatalogFile) return null;
    try { return JSON.parse(fs.readFileSync(this.antigravityAcpCatalogFile, 'utf8')); } catch { return null; }
  },

  saveAntigravityAcpCatalogCache(value) {
    this.antigravityAcpCatalogCache = value;
    if (!this.antigravityAcpCatalogFile) return;
    try { writeFileAtomic(this.antigravityAcpCatalogFile, JSON.stringify(value)); } catch (error) { this.log(error); }
  },

  antigravityProjectsList() {
    const projects = ag.readProjects(this.antigravityHomeDir);
    return { projects, allowStandalone: true, backend: 'antigravity' };
  },

  antigravityModelsListPayload({ acp = false } = {}) {
    const cached = (acp ? this.antigravityAcpCatalogCache : this.antigravityCatalogCache) || null;
    const rawModels = cached?.catalog?.groups?.[0]?.models || [];
    const models = rawModels.map((model) => ({
      id: `antigravity/${model.id}`,
      label: model.name || model.id,
      efforts: (model.reasoning?.efforts || []).map((effort) => ({ id: effort.id, name: effort.name || LEVEL_NAMES[effort.id] || agAcp.LEVEL_NAMES[effort.id] || effort.id })),
      defaultEffort: model.reasoning?.defaultEffort || '',
    }));
    const permissionCatalog = cached?.permissionCatalog || { options: acp ? agAcp.ACP_PERMISSION_PRESETS.map(({ value, name, description }) => ({ value, name, description })) : PRESETS };
    return {
      models,
      catalog: cached?.catalog || null,
      permissionCatalog,
      cached: Boolean(models.length),
      backend: 'antigravity',
    };
  },

  findNewAntigravityConversationId(beforeIds, prompt, startedAt) {
    const home = this.antigravityHomeDir;
    if (!home) return '';
    const wanted = ag.normalizeSendText(prompt);
    const candidates = ag.listConversationIds(home).filter((cid) => !beforeIds.has(cid));
    let fallback = '';
    for (const cid of candidates) {
      const dbFile = path.join(home, 'conversations', `${cid}.db`);
      try {
        const conv = ag.readConversation(dbFile, -1, null);
        if (conv.isSubagent) continue;
        if (wanted && ag.normalizeSendText(conv.firstText) === wanted) return cid;
        if (!fallback && ((conv.createdAt && conv.createdAt >= startedAt - 15_000) || (conv.lastAt && conv.lastAt >= startedAt - 15_000))) {
          fallback = cid;
        }
      } catch { /* db may still be initializing */ }
    }
    return fallback;
  },

  formatAntigravityUsageState(raw, now = Date.now()) {
    const cached = raw || {};
    const observedAt = Number(cached.observedAt) || 0;
    const groups = (Array.isArray(cached.groups) ? cached.groups : []).map((group) => {
      const shapeWindow = (win) => {
        if (!win) return null;
        const winObservedAt = Number(win.observedAt) || observedAt || 0;
        const resetsAt = Number(win.resetsAt) > 0 ? Number(win.resetsAt) : null;
        const remaining = Number.isFinite(win.remainingPercent) ? Math.max(0, Math.min(100, Math.round(win.remainingPercent))) : null;
        const crossedReset = Boolean(resetsAt && winObservedAt && winObservedAt < resetsAt && now >= resetsAt);
        const stale = Boolean(winObservedAt && (now - winObservedAt > USAGE_STALE_MS || crossedReset));
        return {
          remainingPercent: stale ? null : remaining,
          lastKnownRemainingPercent: stale ? remaining : null,
          resetsAt: resetsAt && resetsAt > now ? resetsAt : null,
          observedAt: winObservedAt || null,
          stale,
        };
      };
      return {
        id: String(group.id || ''),
        name: String(group.name || group.id || ''),
        fiveHour: shapeWindow(group.fiveHour),
        sevenDay: shapeWindow(group.sevenDay),
      };
    }).filter((g) => g.id && (g.fiveHour || g.sevenDay));
    return {
      backend: 'antigravity',
      groups,
      plan: cached.plan || null,
      credits: Number.isFinite(cached.credits) ? cached.credits : null,
      observedAt: observedAt || null,
      updatedAt: observedAt || 0,
      refreshResultAt: Number(cached.refreshResultAt) || 0,
      refreshUnavailableReason: cached.refreshUnavailableReason || null,
    };
  },

  antigravityUsageState(now = Date.now()) {
    return this.formatAntigravityUsageState(this.antigravityUsageCache, now);
  },

  // `quiet` (the 15-minute refresh): a failure changes nothing and answers
  // null, the reason kept in _antigravityUsageQuietReason. A tap on the phone
  // during a quiet read waits for it, then reads itself if that one failed.
  async refreshAntigravityUsage({ idleSeconds = 0, quiet = false } = {}) {
    const pending = this._antigravityUsageRefresh;
    if (pending && (quiet || !pending.quiet)) return pending.promise;
    if (pending) {
      const state = await pending.promise;
      if (state) return state;
      if (this._antigravityUsageRefresh) return this._antigravityUsageRefresh.promise;
    }
    const run = (async () => {
      const useAcp = Boolean(this.canUseAntigravityCliUsage?.());
      if (useAcp) {
        const acpResult = await this.readAntigravityAcpUsage().catch(() => ({ ok: false, reason: 'agy_usage_failed' }));
        const now = Date.now();
        if (acpResult?.ok && acpResult.parsed) {
          if (quiet) this._antigravityUsageQuietReason = null;
          console.log(`[fengzhu-connect] antigravity usage refreshed: source=${acpResult.source || 'agy-cli'} groups=${acpResult.parsed.groups.length} elapsed=${acpResult.elapsedMs || 0}ms`);
          const next = {
            ...acpResult.parsed,
            plan: acpResult.parsed.plan ?? this.antigravityUsageCache?.plan ?? null,
            credits: acpResult.parsed.credits ?? this.antigravityUsageCache?.credits ?? null,
            refreshResultAt: now,
            refreshUnavailableReason: null,
          };
          this.saveAntigravityUsage(next);
          const state = this.formatAntigravityUsageState(next, now);
          this.emitAntigravityUsage(state, { force: !quiet, now });
          return state;
        }
        if (quiet) {
          this._antigravityUsageQuietReason = acpResult?.reason || 'agy_usage_failed';
          console.log(`[fengzhu-connect] antigravity usage auto refresh skipped: source=agy-cli reason=${this._antigravityUsageQuietReason}`);
          return null;
        }
        if (acpResult?.reason === 'agy_auth_required') {
          const reason = '反重力后台引擎尚未登录，请先运行 agy acp --login 或切换为前台模式。';
          const next = { ...(this.antigravityUsageCache || {}), refreshResultAt: now, refreshUnavailableReason: reason };
          this.saveAntigravityUsage(next);
          const state = this.formatAntigravityUsageState(next, now);
          this.emitAntigravityUsage(state, { force: true, now });
          return state;
        }
        // Manual refresh in background mode: if agy usage failed transiently and Desktop
        // is not present, surface the error directly without invoking Desktop UIA.
        if (!this.antigravityHomeDir || !fs.existsSync(path.join(this.antigravityHomeDir, 'conversations'))) {
          const reason = '暂时无法通过官方 agy CLI 读取剩余用量，请稍后重试。';
          const next = { ...(this.antigravityUsageCache || {}), refreshResultAt: now, refreshUnavailableReason: reason };
          this.saveAntigravityUsage(next);
          const state = this.formatAntigravityUsageState(next, now);
          this.emitAntigravityUsage(state, { force: true, now });
          return state;
        }
      }
      if (quiet) {
        // Background scheduled refreshes must never steal foreground window focus via Desktop UI automation.
        this._antigravityUsageQuietReason = 'cli_unavailable';
        return null;
      }
      const result = await this.runAntigravitySend('', 'usage', '', { idleSeconds })
        .catch(() => ({ ok: false, reason: 'automation_error' }));
      const now = Date.now();
      if (quiet) this._antigravityUsageQuietReason = result.ok ? null : (result.reason || 'unknown');
      if (!result.ok && quiet) {
        if (result.reason !== 'user_active') console.log(`[fengzhu-connect] antigravity usage auto refresh skipped: reason=${result.reason || 'unknown'}`);
        return null;
      }
      if (!result.ok) {
        console.log(`[fengzhu-connect] antigravity usage refresh failed: reason=${result.reason || 'unknown'} elapsed=${result.elapsedMs || 0}ms`);
        const reason = SEND_ERRORS[result.reason] || '暂时无法从反重力窗口读取剩余用量，请确认反重力已打开且电脑未锁屏。';
        const next = { ...(this.antigravityUsageCache || {}), refreshResultAt: now, refreshUnavailableReason: reason };
        this.saveAntigravityUsage(next);
        const state = this.formatAntigravityUsageState(next, now);
        this.emitAntigravityUsage(state, { force: true, now });
        return state;
      }
      const parsed = ag.parseAntigravityUsage(result.lines, result.observedAt || now);
      if (!parsed) {
        console.log(`[fengzhu-connect] antigravity usage parse failed: source=${result.source || ''} lines=${JSON.stringify(result.lines || []).slice(0, 800)}`);
        if (quiet) { this._antigravityUsageQuietReason = 'usage_unreadable'; return null; }
        const next = { ...(this.antigravityUsageCache || {}), refreshResultAt: now, refreshUnavailableReason: SEND_ERRORS.usage_unreadable };
        this.saveAntigravityUsage(next);
        const state = this.formatAntigravityUsageState(next, now);
        this.emitAntigravityUsage(state, { force: true, now });
        return state;
      }
      console.log(`[fengzhu-connect] antigravity usage refreshed: source=${result.source || ''} groups=${parsed.groups.length} elapsed=${result.elapsedMs || 0}ms`);
      const next = {
        ...parsed,
        plan: parsed.plan ?? this.antigravityUsageCache?.plan ?? null,
        credits: parsed.credits ?? this.antigravityUsageCache?.credits ?? null,
        refreshResultAt: now,
        refreshUnavailableReason: null,
      };
      this.saveAntigravityUsage(next);
      const state = this.formatAntigravityUsageState(next, now);
      this.emitAntigravityUsage(state, { force: !quiet, now });
      return state;
    })();
    const entry = { quiet, promise: null };
    entry.promise = run.finally(() => { if (this._antigravityUsageRefresh === entry) this._antigravityUsageRefresh = null; });
    this._antigravityUsageRefresh = entry;
    return entry.promise;
  },

  antigravityUsageSignature(state) {
    if (!state || typeof state !== 'object') return 'null';
    const roundReset = (value) => {
      const n = Number(value);
      return Number.isFinite(n) && n > 0 ? Math.round(n / 60_000) * 60_000 : (value ?? null);
    };
    return JSON.stringify({
      plan: state.plan ?? null,
      credits: state.credits ?? null,
      refreshUnavailableReason: state.refreshUnavailableReason ?? null,
      groups: (Array.isArray(state.groups) ? state.groups : []).map((g) => ({
        id: g?.id ?? g?.label ?? g?.name ?? null,
        label: g?.label ?? g?.name ?? null,
        remainingPercent: g?.remainingPercent ?? null,
        usedPercent: g?.usedPercent ?? null,
        resetsAt: roundReset(g?.resetsAt),
        resetText: g?.resetText ?? null,
      })),
    });
  },

  emitAntigravityUsage(state, { force = false, now = Date.now() } = {}) {
    const sig = this.antigravityUsageSignature(state);
    const unchanged = sig === this._antigravityUsageEmitSig
      && now - (this._antigravityUsageEmitAt || 0) < 15 * 60_000;
    if (!force && unchanged) return false;
    this._antigravityUsageEmitSig = sig;
    this._antigravityUsageEmitAt = now;
    this.emit('antigravity.usage', null, state);
    return true;
  },

  antigravityMidRunRecoverableError(meta) {
    if (!meta) return false;
    // A failed tool call (invalid args / non-zero command / missing file) or a
    // retryable API error is handled by the agent in the next step; the turn is
    // still alive until it genuinely goes quiet or hits a terminal error.
    if (meta.lastType === ag.STEP_TOOL && ag.STATUS_FAILED.has(meta.lastStatus)) return true;
    if (meta.lastType === ag.STEP_ERROR && meta.lastErrorRetryable) return true;
    return false;
  },

  antigravityBackgroundRunning(meta) {
    if (!meta || meta.waiting || meta.running) return false;
    return Boolean(meta.notFullyIdle);
  },

  antigravityThreadStatus(meta) {
    if (meta.waitingApproval) return 'desktop_waiting_approval';
    if (meta.waiting) return 'desktop_waiting';
    if (meta.running) return 'desktop_running';
    if (this.antigravityBackgroundRunning(meta)) return 'desktop_background';
    if (this.antigravityStopped(meta) || ag.STATUS_STOPPED.has(meta.lastStatus)) return 'interrupted';
    return meta.lastType === ag.STEP_ERROR || ag.STATUS_FAILED.has(meta.lastStatus) ? 'failed' : 'completed';
  },

  antigravityStopped(meta) {
    return Boolean(meta.stoppedAt && meta.stoppedAt >= (meta.lastAt || 0) && meta.stoppedAt >= (meta.sentAt || 0));
  },

  antigravityRunning(meta, stat) {
    const now = Date.now(); const quiet = now - (meta.lastAt || stat.mtimeMs);
    if (this.antigravityStopped(meta)) return false;
    if (meta.waiting) return false;
    const window = meta.windowState;
    // Only a foreground observation is authoritative. An occluded Electron
    // window can retain its old Cancel button after the reply has finished.
    if (window?.foreground && window.at >= (meta.lastAt || 0) && window.at >= (meta.sentAt || 0) &&
      (!window.active || now - window.at < 10_000)) return window.active;
    // Sent from the phone and nothing written yet: the agent may be thinking.
    if (meta.sentAt && now - meta.sentAt < RUNNING_QUIET_MS && (meta.lastAt || stat.mtimeMs) < meta.sentAt &&
      (!Number.isInteger(meta.sentReceiptIdx) || meta.sentReceiptIdx > (meta.lastIdx ?? -1))) return true;
    if (ag.STATUS_STOPPED.has(meta.lastStatus)) return false;
    if ((ag.STATUS_FAILED.has(meta.lastStatus) || meta.lastType === ag.STEP_ERROR) && !this.antigravityMidRunRecoverableError(meta)) return false;
    if (ag.STATUS_ACTIVE.has(meta.lastStatus)) return quiet < OPEN_STEP_STALE_MS;
    // Stopped from the phone: whatever the last step is, the turn is over.
    const ended = meta.lastType === ag.STEP_MODEL;
    return quiet < (ended ? TURN_END_QUIET_MS : RUNNING_QUIET_MS);
  },

  // The turn went quiet and was taken as over (see antigravityRunning): an open
  // step left for OPEN_STEP_STALE_MS, or no step written for RUNNING_QUIET_MS
  // after a tool step. A stop, a terminal failure, a finished model reply and a
  // foreground window that says the turn is over are explicit ends, not silence.
  antigravityEndedBySilence(meta, stat) {
    if (this.antigravityRunning(meta, stat)) return false;
    if (this.antigravityStopped(meta) || meta.waiting) return false;
    const window = meta.windowState;
    if (window?.foreground && window.at >= (meta.lastAt || 0)) return false;
    if (ag.STATUS_STOPPED.has(meta.lastStatus)) return false;
    if ((ag.STATUS_FAILED.has(meta.lastStatus) || meta.lastType === ag.STEP_ERROR) && !this.antigravityMidRunRecoverableError(meta)) return false;
    if (meta.lastType === ag.STEP_MODEL && !ag.STATUS_ACTIVE.has(meta.lastStatus)) return false;
    return true;
  },

  antigravityIndexValue(id, meta) {
    const status = this.antigravityThreadStatus(meta);
    const pinned = Boolean(meta.pinned);
    const pinOrder = pinned && Number.isInteger(meta.pinOrder) && meta.pinOrder >= 0 ? meta.pinOrder : -1;
    const acpOnly = Boolean(this.antigravityAcpOnlyThread?.(meta));
    return {
      id, title: meta.title || meta.firstText?.slice(0, 40) || '反重力对话', cwd: meta.cwd || '', status,
      note: meta.waiting?.summary || '', waiting: meta.waiting || null, model: meta.model || '',
      updatedAt: meta.updatedAt || Date.now(), activityAt: meta.lastAt || meta.createdAt || 0, backend: 'antigravity', archived: false, pinned, pinOrder,
      unread: !meta.running && !this.antigravityBackgroundRunning(meta) && (meta.lastAt || 0) > (meta.viewedAt || 0) + 1_000,
      origin: acpOnly ? 'acp' : 'desktop',
      ...(acpOnly ? { acpManaged: true } : {}),
    };
  },

  // The desktop sidebar's Antigravity pins in order, for the phone to
  // reconcile cached rows against. null until the first full scan finishes.
  antigravityPinSnapshot() {
    if (!this._antigravityPinsPublished || !this.antigravityThreads) return null;
    return [...this.antigravityThreads.entries()]
      .filter(([, meta]) => Boolean(meta?.pinned) && !meta?.deletedSynced)
      .sort(([idA, a], [idB, b]) => {
        const orderA = Number.isInteger(a.pinOrder) && a.pinOrder >= 0 ? a.pinOrder : Infinity;
        const orderB = Number.isInteger(b.pinOrder) && b.pinOrder >= 0 ? b.pinOrder : Infinity;
        if (orderA !== orderB) return orderA - orderB;
        const timeA = a.lastAt || a.updatedAt || 0;
        const timeB = b.lastAt || b.updatedAt || 0;
        return (timeB - timeA) || String(idA).localeCompare(String(idB));
      })
      .map(([id]) => id);
  },

  async uploadAntigravityIndex(id, meta, { archived = false, indexChanged = false } = {}) {
    const value = { ...this.antigravityIndexValue(id, meta), archived };
    const encrypted = encryptJson(this.config.accountKey, 'history.thread', id, id, value);
    // Keep the conversation's real activity time inside encrypted metadata,
    // while bumping the relay row timestamp on pin/archive changes so older
    // pinned or unpinned threads reach the phone's newest page.
    const indexUpdatedAt = indexChanged ? Date.now() : value.updatedAt;
    await this.api.request(this.api.path('/history/threads'), { method: 'PUT', body: { id, archived, updatedAt: indexUpdatedAt, ...encrypted } });
  },

  antigravityItemTime(threadId, itemId, fallbackAt = null) {
    const times = (this.antigravityItemTimes ||= new Map());
    const key = `${threadId}\0${itemId}`;
    if (!times.has(key)) {
      if (times.size >= 50_000) times.delete(times.keys().next().value);
      const deterministic = Number(fallbackAt) > 0
        ? Number(fallbackAt)
        : (Number(this.antigravityThreads?.get?.(threadId)?.createdAt) || 1);
      times.set(key, deterministic);
    }
    return times.get(key);
  },

  // The local workbench must be able to read a completed native reply even
  // while the relay is rejecting thread-index uploads. Do not advance the
  // relay cursor here: it still has to upload these rows after reconnecting.
  async syncWorkbenchAntigravityThread(id) {
    const meta = this.antigravityThreads?.get(id);
    if (!meta || meta.hiddenSubagent || !this.directHistory) return;
    const home = meta.homeDir || this.antigravityHomeDir;
    if (!home) return;
    const dbFile = path.join(home, 'conversations', id + '.db');
    const stat = conversationFileStat(dbFile);
    if (!stat || (stat.mtimeMs === meta.mtimeMs && stat.size === meta.size && meta.itemsVersion === ITEMS_VERSION)) return;
    const heads = (this._antigravityLocalHeads ||= new WeakMap());
    const previous = heads.get(meta);
    if (previous?.mtimeMs === stat.mtimeMs && previous.size === stat.size) return previous.work;
    if (previous?.work) {
      await previous.work;
      return this.syncWorkbenchAntigravityThread(id);
    }
    const cursor = previous && previous.lastIdx >= (meta.lastIdx ?? -1) ? previous : meta;
    const state = { mtimeMs: stat.mtimeMs, size: stat.size };
    const work = Promise.resolve().then(async () => {
      const page = ag.readConversation(dbFile, cursor.lastIdx ?? -1, cursor.openIdx);
      if (!page.isSubagent) {
        const items = (cursor.lastIdx ?? -1) < 0 ? page.items.slice(-FIRST_SYNC_ITEMS) : page.items;
        if (items.length) await this.uploadAntigravityItems(id, items, { localOnly: true });
      }
      Object.assign(state, { lastIdx: page.lastIdx, openIdx: page.openIdx });
    });
    state.work = work;
    heads.set(meta, state);
    try { await work; } catch (error) { heads.delete(meta); throw error; }
    finally { delete state.work; }
  },

  async uploadAntigravityItems(id, items, { localOnly = false } = {}) {
    const meta = this.antigravityThreads?.get?.(id);
    let prevAt = Number(meta?.createdAt) || 0;
    const prepared = items.map((item) => {
      // Steps are ordered by index; a step's thinking comes before its reply.
      // Per-turn task list cards carry an explicit order advancing with each update_steps call.
      const order = ag.itemOrderOf(item);
      // A step without its own time gets a deterministic timestamp derived from
      // the conversation's creation/previous timestamp so restarts never
      // invalidate UploadDigests and re-upload whole conversations.
      const rawAt = Number(item.at) || 0;
      const fallbackAt = prevAt > 0 ? prevAt + 1 : Math.max(1, Number(order) || 1);
      const createdAt = rawAt > 0 ? rawAt : this.antigravityItemTime(id, item.id, fallbackAt);
      prevAt = Math.max(prevAt, createdAt);
      const value = { ...item.value, ...clip(item.value.text || '', 32 * 1024) };
      return { item, order, createdAt, value };
    });
    const rows = await Promise.all(prepared.map(async ({ item, order, createdAt, value }) => (
      { id: item.id, order, createdAt, ...await this.historyItemFrame(id, item.id, value) }
    )));
    // Through putHistoryItems: rows this computer already uploaded unchanged
    // are skipped and counted in the hourly upload log (before 0.3.8 every
    // re-read sent them all again and the log never saw them).
    if (localOnly) {
      await this.directHistory.put(`/history/threads/${encodeURIComponent(id)}/items`, { items: rows });
      return;
    }
    const put = typeof this.putHistoryItems === 'function'
      ? (items) => this.putHistoryItems(id, items)
      : (items) => this.api.request(this.api.path(`/history/threads/${encodeURIComponent(id)}/items`), { method: 'PUT', body: { items } });
    let batch = []; let bytes = 0;
    const flush = async () => {
      if (!batch.length) return;
      await put(batch);
      batch = []; bytes = 0;
    };
    for (const row of rows) {
      const size = row.ciphertext.length + 200;
      if (batch.length >= UPLOAD_BATCH || (batch.length && bytes + size > UPLOAD_BATCH_BYTES)) await flush();
      batch.push(row); bytes += size;
    }
    await flush();
  },

  async pollAntigravity() {
    if (this._antigravityPolling || this.stopping || !this.config.accountKey) return;
    this._antigravityPolling = true;
    try {
      this.recoverInterruptedAntigravityAcpTurns();
      let changed = false;
      let allScanned = true;
      const pinOrderIds = ag.readPinnedOrder(this.antigravityStorageFile);
      const pinOrderMap = new Map(pinOrderIds.map((cid, index) => [cid, index]));
      const homes = [];
      if (this.antigravityHomeDir && fs.existsSync(path.join(this.antigravityHomeDir, 'conversations'))) {
        homes.push({ homeDir: this.antigravityHomeDir, acpManaged: false });
      }
      if (this.antigravityAcpHomeDir
        && this.antigravityAcpHomeDir !== this.antigravityHomeDir
        && fs.existsSync(path.join(this.antigravityAcpHomeDir, 'conversations'))) {
        homes.push({ homeDir: this.antigravityAcpHomeDir, acpManaged: true });
      }
      const seenIds = new Set();
      this._antigravityPolls = (this._antigravityPolls || 0) + 1;
      const folders = this._antigravityFolders ||= new Map();
      const statOf = async (folder) => {
        const known = this._antigravityPolls % SETTLED_EVERY === 1 ? null : folders.get(folder);
        const stats = await statFolder(folder, { known, skip: seenIds });
        folders.set(folder, stats);
        return stats;
      };
      const hiddenSubagents = new Set();

      for (const source of homes) {
        const dir = path.join(source.homeDir, 'conversations');
        const summaries = ag.readConversationSummaries(source.homeDir);
        // Most recently active first, so the conversations that matter show up first.
        // Asynchronous: on a busy disk this listing once took 24 s and, done
        // synchronously, stalled the whole connector (2026-10-09 05:18).
        // The same goes for the three files behind each conversation: a
        // thousand synchronous checks per round held it for up to 25 s
        // (2026-12-24 22:49).
        const stats = await statOf(dir);
        source.stats = stats;
        source.annotations = await statOf(path.join(source.homeDir, 'annotations')).catch(() => new Map());
        const names = [...stats].sort((a, b) => b[1].mtimeMs - a[1].mtimeMs).map(([name]) => name);
        for (const name of names) {
          const match = name.match(/^([0-9a-f-]{36})\.db$/i); if (!match) continue;
          const id = match[1];
          if (seenIds.has(id)) continue;
          seenIds.add(id);
          const summary = summaries.get(id) || null;
          if (summary?.isSubagent) {
            hiddenSubagents.add(id);
            continue;
          }
          try {
            if (await this.syncAntigravityConversation(dir, name, id, pinOrderMap, summary, summaries.size > 0, source)) changed = true;
          } catch (error) { allScanned = false; this.log(new Error(`antigravity ${id}: ${error.message}`)); }
        }
      }
      // A conversation deleted in Antigravity (or an internal subagent child
      // conversation hidden from the desktop sidebar) cannot stay visible or
      // keep announcing "running" on the phone. Archive it once on the relay.
      for (const [id, meta] of this.antigravityThreads) {
        const activeAcp = Boolean(this.antigravityAcpRunning?.has?.(id));
        const isHidden = (!seenIds.has(id) && !activeAcp) || hiddenSubagents.has(id) || Boolean(meta.hiddenSubagent);
        if (!isHidden) { if (meta.deletedSynced) Object.assign(meta, { deletedSynced: false, indexVersion: 0 }); continue; }
        if (hiddenSubagents.has(id)) meta.hiddenSubagent = true;
        if (meta.running || meta.waiting || meta.notFullyIdle) {
          // A conversation deleted mid-turn or mid-background-task is not a live task: no reminder.
          Object.assign(meta, { running: false, waiting: null, notFullyIdle: false, summaryStatus: '', quietEnd: true });
          this.announceAntigravityStatus(id, meta); changed = true;
        }
        // The relay keeps the row as last uploaded, possibly "running" from
        // before the conversation was deleted (seen: a deleted conversation
        // shown running for 10 days). Archive it there once.
        if (!meta.deletedSynced) {
          try {
            Object.assign(meta, { pinned: false, pinOrder: -1 });
            await this.uploadAntigravityIndex(id, meta, { archived: true, indexChanged: true });
            meta.deletedSynced = true; changed = true;
          }
          catch (error) { allScanned = false; this.log(new Error(`antigravity ${id}: ${error.message}`)); }
        }
      }
      if (allScanned) this._antigravityPinsPublished = true;
      if (changed) { this.saveAntigravityThreads(); this.emit('threads.updated', null, { updatedAt: Date.now() }); }
      // A running turn or background task is re-announced every 15 s, as for the other agents.
      for (const [id, meta] of this.antigravityThreads) if ((meta.running || this.antigravityBackgroundRunning(meta)) && Date.now() - (meta.announcedAt || 0) > 15_000) this.announceAntigravityStatus(id, meta);
    } finally { this._antigravityPolling = false; }
    await this.drainAntigravityQueues();
  },

  // Reconcile Antigravity's native queued user steps (CortexStepStatus = 11)
  // with both phone-originated deliveries and desktop-originated queued items.
  syncAntigravityDesktopQueue(id, meta, dbFile, queuedSteps = [], items = []) {
    const queued = Array.isArray(queuedSteps) ? queuedSteps : [];
    const queuedByIdx = new Map(queued.map((step) => [step.idx, step]));
    const claimedIdxs = new Set();
    let changed = false;

    const matchesQueuedStep = (entry, step) => {
      if (entry.text) return ag.normalizeSendText(step.text) === ag.normalizeSendText(entry.text);
      return Boolean(entry.imagePaths?.length) && !ag.normalizeSendText(step.text) && Number(step.mediaCount) > 0;
    };
    const matchesHistoryItem = (entry, item) => {
      if (item.value.type !== 'userMessage' || Number(item.id.slice(3)) <= entry.afterIdx) return false;
      if (entry.text) return ag.normalizeSendText(item.value.text) === ag.normalizeSendText(entry.text);
      return Boolean(entry.imagePaths?.length) && !ag.normalizeSendText(item.value.text) && Array.isArray(item.value.images) && item.value.images.length > 0;
    };

    // 1. Reconcile phone deliveries waiting in Antigravity's native queue (or uncertain).
    for (const entry of meta.deliveries || []) {
      if (entry.state === 'desktop_queued' && entry.queuedAtDesktop) {
        let matched = Number.isInteger(entry.receiptIdx) ? queuedByIdx.get(entry.receiptIdx) : null;
        if (!matched && !Number.isInteger(entry.receiptIdx)) {
          const after = Number.isInteger(entry.afterIdx) ? entry.afterIdx : -1;
          matched = queued.find((step) => !claimedIdxs.has(step.idx) && step.idx > after && matchesQueuedStep(entry, step)) || null;
          if (matched) { entry.receiptIdx = matched.idx; changed = true; }
        }
        if (matched) {
          claimedIdxs.add(matched.idx);
          continue;
        }
        // Step left the queued state: check whether it started or was deleted/cancelled.
        let startedAt = null;
        let resolved = false;
        let cancelled = false;
        if (Number.isInteger(entry.receiptIdx)) {
          let statuses = new Map();
          try { statuses = ag.readStepStatuses(dbFile, [entry.receiptIdx]); } catch {}
          const status = statuses.get(entry.receiptIdx);
          if (status === undefined || ag.STATUS_STOPPED.has(status) || ag.STATUS_FAILED.has(status)) {
            cancelled = true; resolved = true;
          } else if (status !== ag.STATUS_QUEUED) {
            const item = items.find((row) => row.id === `ag-${entry.receiptIdx}`);
            startedAt = item?.at || Date.now(); resolved = true;
          }
        } else if (Number.isInteger(entry.afterIdx)) {
          const item = items.find((row) => matchesHistoryItem(entry, row));
          if (item) {
            entry.receiptIdx = Number(item.id.slice(3));
            startedAt = item.at || Date.now(); resolved = true;
          }
          // Note: when Antigravity queues messages during a background task
          // (not_fully_idle = 1), they live in its in-memory/UI Queued Messages
          // panel without a SQLite status=11 step. Never auto-cancel them after
          // a short timeout; reconcile them against history or a live window queue scan.
        }
        if (resolved) {
          changed = true;
          this.releaseFollowupAttachments?.(entry);
          if (cancelled) {
            Object.assign(entry, { state: 'cancelled', queuedAtDesktop: false, reason: null, stateVersion: Math.max(Date.now(), (entry.stateVersion || 0) + 1) });
            this.emit('followup.cancelled', id, { id: entry.id, threadId: id });
          } else {
            Object.assign(entry, { state: 'started', queuedAtDesktop: false, startedAt, reason: null, stateVersion: Math.max(Date.now(), (entry.stateVersion || 0) + 1) });
            this.emit('followup.started', id, this.antigravityQueueItem(id, entry));
          }
        }
      } else if (entry.state === 'uncertain' && Number.isInteger(entry.afterIdx)) {
        const queuedMatch = queued.find((step) => !claimedIdxs.has(step.idx) && step.idx > entry.afterIdx && matchesQueuedStep(entry, step));
        if (queuedMatch) {
          claimedIdxs.add(queuedMatch.idx);
          Object.assign(entry, { state: 'desktop_queued', queuedAtDesktop: true, receiptIdx: queuedMatch.idx, reason: DESKTOP_QUEUED_REASON, stateVersion: Math.max(Date.now(), (entry.stateVersion || 0) + 1) });
          this.emit('followup.queued', id, this.antigravityQueueItem(id, entry));
          changed = true;
          continue;
        }
        const receipt = items.find((item) => matchesHistoryItem(entry, item));
        if (receipt) {
          this.releaseFollowupAttachments?.(entry);
          Object.assign(entry, { state: 'started', receiptIdx: Number(receipt.id.slice(3)), startedAt: receipt.at || Date.now(), reason: null, stateVersion: Math.max(Date.now(), (entry.stateVersion || 0) + 1) });
          this.emit('followup.started', id, this.antigravityQueueItem(id, entry));
          changed = true;
        }
      }
    }

    // 2. Reconcile desktop-originated queued user steps not claimed by phone deliveries.
    const prevDesktop = Array.isArray(meta.desktopQueued) ? meta.desktopQueued : [];
    const prevStepEntries = prevDesktop.filter((entry) => entry.source !== 'window');
    const prevWindowEntries = prevDesktop.filter((entry) => entry.source === 'window');
    const prevByIdx = new Map(prevStepEntries.map((entry) => [entry.idx, entry]));
    const nextDesktop = [];
    for (const step of queued) {
      if (claimedIdxs.has(step.idx)) continue;
      const label = step.text || (step.mediaCount > 1 ? `[图片] ×${step.mediaCount}` : (step.mediaCount > 0 ? '[图片]' : ''));
      const existing = prevByIdx.get(step.idx);
      const entry = existing && existing.text === label
        ? existing
        : { id: `ag-step-${step.idx}`, idx: step.idx, text: label, createdAt: step.at || Date.now(), state: 'desktop_queued', origin: 'desktop', queuedAtDesktop: true, reason: DESKTOP_QUEUED_REASON, stateVersion: Date.now() };
      nextDesktop.push(entry);
      if (!existing) {
        this.emit('followup.queued', id, this.antigravityQueueItem(id, entry));
        changed = true;
      }
    }
    // Keep window-observed desktop queued entries unless a newer matching user step already started.
    for (const winEntry of prevWindowEntries) {
      const normText = ag.normalizeSendText(winEntry.text);
      const duplicateStep = nextDesktop.some((e) => ag.normalizeSendText(e.text) === normText);
      if (duplicateStep) {
        this.emit('followup.cancelled', id, { id: winEntry.id, threadId: id });
        changed = true;
        continue;
      }
      const after = Number.isInteger(winEntry.afterIdx) ? winEntry.afterIdx : -1;
      const startedItem = normText
        ? items.find((row) => row.value.type === 'userMessage' && Number(row.id.slice(3)) > after && ag.normalizeSendText(row.value.text) === normText)
        : null;
      if (startedItem) {
        this.emit('followup.started', id, { ...this.antigravityQueueItem(id, winEntry), state: 'started', blocking: false, reason: null, startedAt: startedItem.at || Date.now(), stateVersion: Math.max(Date.now(), (winEntry.stateVersion || 0) + 1) });
        changed = true;
      } else {
        nextDesktop.push(winEntry);
      }
    }
    const nextIdxs = new Set(nextDesktop.filter((entry) => entry.source !== 'window').map((entry) => entry.idx));
    const removed = prevStepEntries.filter((entry) => !nextIdxs.has(entry.idx) && !claimedIdxs.has(entry.idx));
    if (removed.length) {
      changed = true;
      let statuses = new Map();
      try { statuses = ag.readStepStatuses(dbFile, removed.map((entry) => entry.idx)); } catch {}
      for (const prev of removed) {
        const status = statuses.get(prev.idx);
        if (status !== undefined && status !== ag.STATUS_QUEUED && !ag.STATUS_STOPPED.has(status) && !ag.STATUS_FAILED.has(status)) {
          this.emit('followup.started', id, { ...this.antigravityQueueItem(id, prev), state: 'started', blocking: false, reason: null, startedAt: Date.now(), stateVersion: Math.max(Date.now(), (prev.stateVersion || 0) + 1) });
        } else {
          this.emit('followup.cancelled', id, { id: prev.id, threadId: id });
        }
      }
    }
    meta.desktopQueued = nextDesktop;
    return changed;
  },

  // Reconcile the live Queued Messages list observed directly in Antigravity's
  // window (covers both desktop-typed and phone-sent messages queued during a
  // background task when SQLite has no status=11 step).
  applyAntigravityWindowQueue(id, meta, rawQueuedItems = []) {
    if (!meta || !Array.isArray(rawQueuedItems)) return false;
    const normalizedList = rawQueuedItems
      .map((text) => String(text || '').trim())
      .filter(Boolean);
    const remaining = normalizedList.map((text, index) => ({ text, norm: ag.normalizeSendText(text), used: false, index }));
    let changed = false;

    const claimMatching = (text) => {
      const norm = ag.normalizeSendText(text);
      if (!norm) return null;
      const lower = norm.toLowerCase();
      const hit = remaining.find((slot) => {
        if (slot.used) return false;
        const slotLower = slot.norm.toLowerCase();
        const trimmed = slotLower.replace(/[.…]+$/, '').trim();
        return slotLower === lower ||
          slotLower.startsWith(lower) ||
          lower.startsWith(slotLower) ||
          (trimmed.length >= 4 && lower.startsWith(trimmed));
      });
      if (hit) hit.used = true;
      return hit || null;
    };

    // 1. Reconcile phone deliveries waiting in Antigravity's window queue (or uncertain).
    for (const entry of meta.deliveries || []) {
      if (entry.state === 'uncertain') {
        if (claimMatching(entry.text)) {
          Object.assign(entry, {
            state: 'desktop_queued',
            queuedAtDesktop: true,
            reason: DESKTOP_QUEUED_REASON,
            startedAt: null,
            stateVersion: Math.max(Date.now(), (entry.stateVersion || 0) + 1),
          });
          this.emit('followup.queued', id, this.antigravityQueueItem(id, entry));
          changed = true;
        }
        continue;
      }
      if (entry.state !== 'desktop_queued' || !entry.queuedAtDesktop) continue;
      const hasText = Boolean(ag.normalizeSendText(entry.text));
      if (hasText && claimMatching(entry.text)) continue;
      // Image-only messages have no text row in UI Automation; keep them queued while
      // the window still has queued items unless SQLite already recorded a receipt.
      if (!hasText && entry.imagePaths?.length && normalizedList.length > 0 && !Number.isInteger(entry.receiptIdx)) {
        continue;
      }
      // Only retire window-only entries here; SQLite-backed entries are retired by step status.
      if (!Number.isInteger(entry.receiptIdx)) {
        let receipt = null;
        try {
          receipt = this.readAntigravitySendState(id, entry.text, entry.afterIdx ?? -1, { expectMedia: Boolean(entry.imagePaths?.length) }).receipt;
        } catch {}
        changed = true;
        this.releaseFollowupAttachments?.(entry);
        if (receipt && !receipt.queued) {
          Object.assign(entry, { state: 'started', queuedAtDesktop: false, startedAt: receipt.at || Date.now(), receiptIdx: receipt.idx, reason: null, stateVersion: Math.max(Date.now(), (entry.stateVersion || 0) + 1) });
          this.emit('followup.started', id, this.antigravityQueueItem(id, entry));
        } else {
          Object.assign(entry, { state: 'cancelled', queuedAtDesktop: false, reason: null, stateVersion: Math.max(Date.now(), (entry.stateVersion || 0) + 1) });
          this.emit('followup.cancelled', id, { id: entry.id, threadId: id });
        }
      }
    }

    // 2. Claim any SQLite-backed desktopQueued steps first so we don't duplicate them.
    const prevDesktop = Array.isArray(meta.desktopQueued) ? meta.desktopQueued : [];
    const stepDesktop = prevDesktop.filter((entry) => entry.source !== 'window');
    for (const entry of stepDesktop) claimMatching(entry.text);

    // 3. Match remaining window-observed items against previous window desktopQueued entries.
    const prevWin = prevDesktop.filter((entry) => entry.source === 'window');
    const prevWinUsed = new Set();
    const nextWin = [];
    const seenCounts = new Map();
    for (const slot of remaining) {
      if (slot.used) continue;
      const existing = prevWin.find((entry) => !prevWinUsed.has(entry.id) && ag.normalizeSendText(entry.text) === slot.norm);
      if (existing) {
        prevWinUsed.add(existing.id);
        nextWin.push(existing);
      } else {
        const occ = (seenCounts.get(slot.norm) || 0) + 1;
        seenCounts.set(slot.norm, occ);
        const hash = crypto.createHash('sha1').update(slot.norm).digest('hex').slice(0, 10);
        const entry = {
          id: `ag-winq-${hash}-${occ}`,
          text: slot.text,
          createdAt: Date.now(),
          afterIdx: Number.isInteger(meta.lastIdx) ? meta.lastIdx : -1,
          state: 'desktop_queued',
          origin: 'desktop',
          queuedAtDesktop: true,
          source: 'window',
          reason: DESKTOP_QUEUED_REASON,
          stateVersion: Date.now(),
        };
        nextWin.push(entry);
        this.emit('followup.queued', id, this.antigravityQueueItem(id, entry));
        changed = true;
      }
    }
    for (const stale of prevWin) {
      if (prevWinUsed.has(stale.id)) continue;
      changed = true;
      let receipt = null;
      try { receipt = this.readAntigravitySendState(id, stale.text, stale.afterIdx ?? -1).receipt; } catch {}
      if (receipt && !receipt.queued) {
        this.emit('followup.started', id, { ...this.antigravityQueueItem(id, stale), state: 'started', blocking: false, reason: null, startedAt: receipt.at || Date.now(), stateVersion: Math.max(Date.now(), (stale.stateVersion || 0) + 1) });
      } else {
        this.emit('followup.cancelled', id, { id: stale.id, threadId: id });
      }
    }
    meta.desktopQueued = [...stepDesktop, ...nextWin];
    if (changed) this.saveAntigravityThreads();
    return changed;
  },

  async refreshAntigravityWindowQueue(id, meta, { force = false } = {}) {
    if (!meta) return false;
    if (!force && (meta.windowQueuePending || Date.now() - (meta.windowQueueCheckedAt || 0) < 4_000)) return false;
    meta.windowQueuePending = true;
    meta.windowQueueCheckedAt = Date.now();
    try {
      const result = await this.runAntigravitySend(id, 'queue').catch(() => ({ ok: false }));
      if (result.ok && Array.isArray(result.queuedItems)) {
        return this.applyAntigravityWindowQueue(id, meta, result.queuedItems);
      }
      return false;
    } finally {
      meta.windowQueuePending = false;
    }
  },

  // One conversation; returns whether anything was uploaded.
  async syncAntigravityConversation(dir, name, id, pinOrderMap = null, summary = null, hasSummaryIndex = false, source = null) {
    const dbFile = path.join(dir, name);
    const stat = conversationFileStat(dbFile, source?.stats);
    if (!stat) return false;
    const effectiveHome = source?.homeDir || this.antigravityHomeDir;
    const isLegacyAcpOnly = Boolean(source?.acpManaged) && Boolean(
      effectiveHome
      && this.antigravityHomeDir
      && effectiveHome !== this.antigravityHomeDir,
    );
    const annotation = ag.readAnnotation(effectiveHome, id, source?.annotations);
    const pinned = isLegacyAcpOnly ? false : Boolean(annotation.pinned);
    const pinOrder = pinned && pinOrderMap?.has(id) ? pinOrderMap.get(id) : -1;
    const meta = this.antigravityThreads.get(id) || { lastIdx: -1 };
    meta.homeDir = effectiveHome;
    meta.acpManaged = isLegacyAcpOnly;
    const acpActive = Boolean(
      this.antigravityAcpRunning?.has?.(id)
      || this.hasPendingAntigravityAcpQuestion?.(id)
      || this.hasPendingAntigravityAcpApproval?.(id),
    );
    const rebuilt = meta.itemsVersion !== ITEMS_VERSION;
    const fileChanged = rebuilt || meta.mtimeMs !== stat.mtimeMs || meta.size !== stat.size;
    // A helper's conversation is never shown, so nothing else notes that this
    // version was read; it was read in full again on every poll (2026-12-27).
    const helperFiles = this._antigravityHelperFiles ||= new Map();
    const version = `${stat.mtimeMs}:${stat.size}`;
    if (helperFiles.get(dbFile) === version) return false;
    const conversation = fileChanged
      ? ag.readConversation(dbFile, rebuilt ? -1 : meta.lastIdx, rebuilt ? null : meta.openIdx)
      : null;
    if (conversation?.isSubagent) {
      helperFiles.set(dbFile, version);
      if (this.antigravityThreads.has(id)) meta.hiddenSubagent = true;
      return false;
    }
    const advanced = this.antigravityConversationAdvanced(meta, conversation);
    const summaryBusy = this.antigravityDesktopSummaryBusy(meta, summary);
    const acpJustFinished = !acpActive && !summaryBusy && this.antigravityAcpFinishedWithoutNewTurn(meta, stat, conversation)
      && !(advanced && ag.STATUS_ACTIVE.has(conversation.lastStatus));
    const prevNotFullyIdle = Boolean(meta.notFullyIdle);
    const prevStatus = this.antigravityThreadStatus(meta);
    if (isLegacyAcpOnly || acpActive || acpJustFinished) {
      meta.summaryStatus = '';
      meta.notFullyIdle = false;
    } else if (summary) {
      meta.summaryStatus = summary.status || '';
      meta.notFullyIdle = summaryBusy;
    } else if (hasSummaryIndex) {
      meta.summaryStatus = '';
      meta.notFullyIdle = false;
    }
    // Only invalidate an attached ACP session for a real Desktop write.
    if (!acpActive && !isLegacyAcpOnly && !acpJustFinished && (advanced || summaryBusy)) {
      if (this._antigravityAcpClient?.attached?.has?.(id)) {
        this.releaseAntigravityAcpSession(id, summaryBusy ? 'desktop_summary_active' : 'desktop_file_changed');
      }
    }
    let queueChanged = false;
    if (conversation) {
      if (conversation.lastIdx !== meta.lastIdx || conversation.lastStatus !== meta.lastStatus || conversation.lastType !== meta.lastType) meta.windowState = null;
      if (!isLegacyAcpOnly && !acpActive) {
        queueChanged = this.syncAntigravityDesktopQueue(id, meta, dbFile, conversation.queuedSteps, conversation.items);
      }
      const hasLiveAcpQuestion = Boolean(this.hasPendingAntigravityAcpQuestion?.(id));
      const keepAcpWaiting = hasLiveAcpQuestion ? meta.waiting : null;
      const recentlyAcpAnswered = Boolean(meta.lastAcpQuestionAnsweredAt && Date.now() - meta.lastAcpQuestionAnsweredAt < 10_000);
      // While ACP owns the active turn (or right after an ACP question was answered),
      // live ACP JSON-RPC (`antigravityAcpQuestions`) is authoritative; never let a
      // stale SQLite ask_question row resurrect an already-answered question card.
      const resolvedWaiting = hasLiveAcpQuestion
        ? keepAcpWaiting
        : ((acpActive || isLegacyAcpOnly || recentlyAcpAnswered) ? null : conversation.waiting);
      Object.assign(meta, { cwd: conversation.cwd || meta.cwd || '', lastAt: conversation.lastAt || meta.lastAt,
        createdAt: conversation.createdAt || meta.createdAt, firstText: conversation.firstText || meta.firstText,
        lastType: conversation.lastType, lastStatus: conversation.lastStatus,
        lastErrorRetryable: Boolean(conversation.lastErrorRetryable), waiting: resolvedWaiting,
        model: conversation.model || meta.model || '' });
      // SQLite may still contain the unanswered question immediately after
      // its native panel was cancelled. A later native turn supersedes stop.
      if (this.antigravityStopped(meta) && !keepAcpWaiting) meta.waiting = null;
      if (meta.waiting && meta.waitingId !== meta.waiting.requestId) { meta.waitingId = meta.waiting.requestId; meta.waitingAt = Date.now(); }
      if (!meta.waiting) meta.waitingId = null;
    }
    // Busy while the last step is open or the file keeps moving (see antigravityRunning).
    // When ACP owns the turn, the live ACP prompt tracker is authoritative; right after
    // an ACP turn finishes on a unified DB, suppress the Desktop 25s TURN_END_QUIET_MS
    // heuristic until a genuinely newer Desktop write arrives.
    const externalAcpActive = Boolean(
      isLegacyAcpOnly
      && !this.antigravityAcpRunning?.has?.(id)
      && !this.antigravityStopped(meta)
      && ag.STATUS_ACTIVE.has(meta.lastStatus)
      && (Date.now() - stat.mtimeMs < 30_000),
    );
    let running;
    if (acpActive) {
      running = Boolean(this.antigravityAcpRunning?.has?.(id)) && !meta.waiting;
    } else if (isLegacyAcpOnly) {
      running = externalAcpActive && !meta.waiting;
    } else if (acpJustFinished) {
      running = false;
    } else {
      running = this.antigravityRunning(meta, stat);
    }
    if (!acpActive && !isLegacyAcpOnly && running && meta.lastType === ag.STEP_MODEL && !ag.STATUS_ACTIVE.has(meta.lastStatus) && this.config?.configFile) this.refreshAntigravityWindowState(id, meta);
    const prevPinOrder = Number.isInteger(meta.pinOrder) && meta.pinOrder >= 0 ? meta.pinOrder : -1;
    const pinChanged = Boolean(meta.pinned) !== pinned || prevPinOrder !== pinOrder;
    const nextStatus = this.antigravityThreadStatus({ ...meta, running });
    const statusChanged = prevNotFullyIdle !== Boolean(meta.notFullyIdle) || prevStatus !== nextStatus || Boolean(meta.announcedStatus && meta.announcedStatus !== nextStatus);
    // 2: re-sent once after the integration came back (its rows had been
    // archived on the relay when it was removed). 3: rows gained the model.
    if (annotation.title && meta.acpTitle) meta.acpTitle = '';
    const effectiveTitle = annotation.title || meta.acpTitle || (isLegacyAcpOnly ? meta.title : '') || '';
    const titleChanged = meta.title !== effectiveTitle;
    const labelChanged = titleChanged || meta.viewedAt !== annotation.viewedAt || Boolean(meta.running) !== running || statusChanged || pinChanged || meta.indexVersion !== INDEX_VERSION;
    if (!fileChanged && !labelChanged && !queueChanged) return false;
    if (meta.model === undefined) meta.model = ag.readModel(dbFile);
    const wasRunning = Boolean(meta.running);
    Object.assign(meta, { title: effectiveTitle, viewedAt: annotation.viewedAt, running, pinned, pinOrder,
      quietEnd: !running && !acpActive && !isLegacyAcpOnly && !acpJustFinished && this.antigravityEndedBySilence(meta, stat),
      updatedAt: meta.lastAt || stat.mtimeMs });
    // The relay stores items only for a thread it already has.
    try {
      await this.uploadAntigravityIndex(id, meta, { indexChanged: pinChanged || Boolean(meta.indexVersion && titleChanged) });
    } catch (error) {
      if (conversation) await this.syncWorkbenchAntigravityThread(id);
      throw error;
    }
    meta.indexVersion = INDEX_VERSION;
    if (conversation) {
      const items = rebuilt || meta.lastIdx < 0 ? conversation.items.slice(-FIRST_SYNC_ITEMS) : conversation.items;
      if (items.length) await this.uploadAntigravityItems(id, items);
      Object.assign(meta, { lastIdx: conversation.lastIdx, openIdx: conversation.openIdx, mtimeMs: stat.mtimeMs, size: stat.size, itemsVersion: ITEMS_VERSION });
      if (conversation.items.length) this.emit('history.updated', id, { threadId: id, itemCount: conversation.items.length, updatedAt: conversation.lastAt || stat.mtimeMs, backend: 'antigravity', ...(rebuilt ? { fullHistory: true } : {}) });
    }
    this.antigravityThreads.set(id, meta);
    this.saveAntigravityThreads();
    if (meta.announcedStatus !== this.antigravityThreadStatus(meta)) this.announceAntigravityStatus(id, meta);
    if (wasRunning && !running && !meta.waiting && !this.antigravityStopped(meta)) {
      this.schedulePostTurnAntigravityUsageRefresh?.();
    }
    return true;
  },

  announceAntigravityStatus(id, meta) {
    const status = this.antigravityThreadStatus(meta);
    // The list row on the relay carries a status too; re-upload it on the next
    // scan whenever the status changes outside a file change.
    if (meta.announcedStatus !== undefined && meta.announcedStatus !== status) meta.indexVersion = 0;
    meta.announcedRunning = Boolean(meta.running); meta.announcedStatus = status; meta.announcedAt = Date.now();
    this.emit('thread.status', id, { threadId: id, status, backend: 'antigravity', updatedAt: Date.now(), ...(status === 'completed' && meta.quietEnd ? { quiet: true } : {}) });
  },

  // For the connector's live-task snapshot: without these rows the phone
  // clears a running badge on every heartbeat.
  antigravityActiveThreadRows() {
    const rows = [];
    for (const [threadId, meta] of this.antigravityThreads || []) {
      if (meta.deletedSynced || meta.hiddenSubagent) continue;
      const base = {
        threadId,
        backend: 'antigravity',
        ...(meta.title ? { title: meta.title } : {}),
      };
      if (meta.waitingApproval) rows.push({ ...base, status: 'desktop_waiting_approval', updatedAt: meta.announcedAt || Date.now() });
      else if (meta.waiting) rows.push({ ...base, status: 'desktop_waiting', updatedAt: meta.waitingAt || Date.now() });
      else if (meta.running) rows.push({ ...base, status: 'desktop_running', updatedAt: meta.announcedAt || meta.updatedAt || Date.now() });
      else if (this.antigravityBackgroundRunning(meta)) rows.push({ ...base, status: 'desktop_background', updatedAt: meta.announcedAt || meta.updatedAt || Date.now() });
    }
    return rows;
  },

  // Phone uploads arrive as files. Images are pasted natively into Antigravity's
  // composer; other files are referenced by path so Antigravity can read them.
  antigravityAttachmentParts(args) {
    const raw = Array.isArray(args.attachments) ? args.attachments : [];
    const attachments = raw.length && typeof this.resolveAttachments === 'function'
      ? this.resolveAttachments(args.threadId, raw)
      : raw;
    const imagePaths = [];
    const notes = [];
    const kept = [];
    try {
      for (const item of attachments) {
        if (!item?.path) continue;
        let bytes = null;
        let size = 0;
        try {
          size = fs.statSync(item.path).size;
          if (size <= MAX_IMAGE_BYTES) bytes = fs.readFileSync(item.path);
        } catch {
          const message = isImageAttachment(item)
            ? '图片无法读取，请重新选择后再发送。'
            : '附件文件无法读取，请重新选择后再发送。';
          throw Object.assign(new Error(message), { delivery: 'not_sent' });
        }
        const mime = bytes ? detectImageMime(bytes) : null;
        if (isImageAttachment(item) && !mime) {
          const reason = size > MAX_IMAGE_BYTES ? '图片超过 25 MB，请压缩后重新选择。' : '图片格式不受支持或文件已损坏，请重新选择。';
          throw Object.assign(new Error(reason), { delivery: 'not_sent' });
        }
        if (item.attachmentId) {
          try { this.attachmentStore?.retain?.(item.attachmentId); } catch {}
        }
        kept.push(item);
        if (mime) {
          imagePaths.push(item.path);
        } else {
          notes.push(`[附件] ${item.name || path.basename(item.path)}\n路径：${item.path}`);
        }
      }
    } catch (error) {
      if (kept.length) this.releaseFollowupAttachments?.({ attachments: kept });
      throw error;
    }
    const base = String(args.text || '').trim();
    const text = notes.length ? [base, ...notes].filter(Boolean).join('\n\n') : base;
    return { text, imagePaths, attachments: kept };
  },

  // Messages waiting for the running turn to end (Antigravity's Send button is
  // not available meanwhile) or mirrored from Antigravity's own Queued Messages.
  antigravityQueueItem(threadId, entry) {
    const state = entry.state || 'desktop_queued';
    const attachments = publicAttachments(entry.attachments);
    const displayText = publicQueueText(entry);
    const fileLabels = attachments.filter(a => !isImageAttachment(a)).map(a =>
      a.attachmentId ? `[附件] ${a.name}\n附件编号：${a.attachmentId}` : a.name);
    return {
      id: entry.id, requestId: entry.id, threadId,
      text: displayText || fileLabels.join('\n\n') || (attachments.length ? '图片附件' : ''),
      createdAt: entry.createdAt, state, reason: entry.reason || null,
      startedAt: entry.startedAt || null, stateVersion: entry.stateVersion || 0,
      origin: entry.origin || 'mobile', blocking: state === 'desktop_queued',
      backend: 'antigravity',
      ...(attachments.length ? { attachments } : {}),
    };
  },

  antigravityQueueItems(threadId = null) {
    const byId = new Map();
    for (const [id, meta] of this.antigravityThreads || []) {
      if (threadId && id !== threadId) continue;
      const activeDeliveryNorms = new Set();
      for (const entry of meta.deliveries || []) {
        if (['dispatching', 'desktop_queued', 'uncertain', 'failed'].includes(entry.state)) {
          const item = this.antigravityQueueItem(id, entry);
          byId.set(entry.id, item);
          if (entry.queuedAtDesktop && entry.text) activeDeliveryNorms.add(ag.normalizeSendText(entry.text));
        }
      }
      for (const entry of meta.queue || []) {
        if (!byId.has(entry.id)) byId.set(entry.id, this.antigravityQueueItem(id, entry));
      }
      for (const entry of meta.desktopQueued || []) {
        if (byId.has(entry.id)) continue;
        if (entry.text && activeDeliveryNorms.has(ag.normalizeSendText(entry.text))) continue;
        byId.set(entry.id, this.antigravityQueueItem(id, entry));
      }
    }
    return [...byId.values()];
  },

  refreshAntigravityWindowState(id, meta) {
    if (meta.windowProbePending || Date.now() - (meta.windowProbedAt || 0) < 5_000) return;
    meta.windowProbePending = true; meta.windowProbedAt = Date.now();
    this.runAntigravitySend(id, 'probe').then((result) => {
      if (result.ok && result.current && Array.isArray(result.queuedItems)) {
        this.applyAntigravityWindowQueue(id, meta, result.queuedItems);
      }
      if (!result.ok || !result.current || !result.foreground || !result.box || !result.send || result.active) return;
      if (meta.deliveries?.some((entry) => entry.state === 'dispatching')) return;
      const observedAt = result.observedAt || Date.now();
      if (observedAt < Math.max(meta.lastAt || 0, meta.sentAt || 0)) return;
      meta.windowState = { at: observedAt, active: false, foreground: true };
      if (!result.active && meta.running && !meta.waiting) {
        meta.running = false; this.announceAntigravityStatus(id, meta);
        this.saveAntigravityThreads(); this.uploadAntigravityIndex(id, meta).catch((error) => this.log(error));
        this.schedulePostTurnAntigravityUsageRefresh?.();
      }
    }).catch((error) => this.log(error)).finally(() => { meta.windowProbePending = false; });
  },

  readAntigravitySendState(id, text = '', afterIdx = -1, options = {}) {
    return ag.readSendState(path.join(this.antigravityHomeDir, 'conversations', `${id}.db`), text, afterIdx, options);
  },

  recoverAntigravityDeliveries() {
    for (const [id, meta] of this.antigravityThreads) for (const entry of meta.deliveries || []) {
      if (entry.state !== 'dispatching') continue;
      let receipt = null;
      try { receipt = this.readAntigravitySendState(id, entry.text, entry.afterIdx, { expectMedia: Boolean(entry.imagePaths?.length) }).receipt; } catch {}
      if (receipt?.queued) {
        Object.assign(entry, { state: 'desktop_queued', queuedAtDesktop: true, reason: DESKTOP_QUEUED_REASON, receiptIdx: receipt.idx, startedAt: null, stateVersion: Math.max(Date.now(), (entry.stateVersion || 0) + 1) });
      } else {
        if (receipt) this.releaseFollowupAttachments?.(entry);
        Object.assign(entry, { state: receipt ? 'started' : 'uncertain', reason: receipt ? null : SEND_UNCERTAIN, receiptIdx: receipt?.idx, startedAt: receipt?.at || null, stateVersion: Math.max(Date.now(), (entry.stateVersion || 0) + 1) });
      }
      meta.queue = (meta.queue || []).filter((queued) => queued.id !== entry.id);
    }
    this.saveAntigravityThreads();
  },

  serializeAntigravityDelivery(run) {
    const next = (this._antigravityDeliveryChain || Promise.resolve()).then(run, run);
    this._antigravityDeliveryChain = next.catch(() => {});
    return next;
  },

  antigravityDeliveryResult(id, entry) {
    const item = this.antigravityQueueItem(id, entry);
    return { accepted: entry.state === 'started', queued: !entry.state || entry.state === 'desktop_queued', uncertain: entry.state === 'uncertain', failed: entry.state === 'failed', cancelled: entry.state === 'cancelled', item, deliveredTo: entry.state === 'started' ? 'desktop' : (entry.queuedAtDesktop ? 'desktop_queue' : null), backend: 'antigravity' };
  },

  runAntigravitySend(conversationId, mode, text = '', { idleSeconds = 0, imagePaths = [], steerNow = false, minimizeAfter = false } = {}) {
    if ((this.antigravityPlatform || process.platform) === 'darwin') return this.runAntigravityMac(conversationId, mode, text, { idleSeconds, imagePaths, steerNow });
    const file = path.join(os.tmpdir(), `kh-link-antigravity-${crypto.randomUUID()}.txt`);
    const progressFile = `${file}.progress.json`;
    fs.writeFileSync(file, text || '', { encoding: 'utf8', mode: 0o600 });
    fs.writeFileSync(progressFile, JSON.stringify({ phase: 'starting', mayHaveSent: false }), { mode: 0o600 });
    // Row management uses UI Automation with no clipboard. Its Chromium menu
    // can stay stale on an STA thread while the actual desktop has changed.
    const apartment = ['rename', 'pin', 'unpin'].includes(mode) ? '-MTA' : '-STA';
    const args = ['-NoProfile', '-NonInteractive', apartment, '-ExecutionPolicy', 'Bypass', '-File', SEND_SCRIPT, '-TextFile', file, '-ProgressFile', progressFile, '-Mode', mode];
    if (conversationId) args.push('-ConversationId', conversationId);
    if (idleSeconds > 0) args.push('-IdleSeconds', String(idleSeconds));
    if (steerNow) args.push('-SteerNow');
    if (minimizeAfter && mode !== 'open') args.push('-MinimizeAfter');
    const images = Array.isArray(imagePaths) ? imagePaths.filter(Boolean) : [];
    if (images.length) args.push('-ImageFiles', images.join('|'));
    const exec = this.execFileFn || execFile;
    const timeout = images.length || mode === 'new' ? 60_000 : 45_000;
    // One at a time: two scripts driving the same window would trip over each other.
    const run = () => new Promise((resolve) => {
      exec('powershell.exe', args, { windowsHide: true, timeout }, (error, stdout) => {
        let progress = {};
        try { progress = JSON.parse(fs.readFileSync(progressFile, 'utf8')); } catch {}
        if (progress.phase === 'confirmed') return resolve({ ...progress, ok: true, reason: 'confirmed' });
        if (error && !stdout) return resolve({ ...progress, ok: false, reason: 'automation_timeout' });
        try { resolve(JSON.parse(String(stdout).trim().split(/\r?\n/).pop())); } catch { resolve({ ...progress, ok: false, reason: 'bad_output' }); }
      });
    });
    const runRetrying = async () => {
      const result = await run();
      if (result.ok) return result;
      const refreshRename = mode === 'rename' && ['row_control_unavailable', 'title_edit_unavailable'].includes(result.reason);
      if (!refreshRename && !/TypeInitializationException/i.test(String(result.reason || ''))) return result;
      await new Promise(resolve => setTimeout(resolve, 800));
      // A fresh UIA client can see a menu the first client missed. Skip the
      // replay if the target title already reached the desktop's metadata.
      if (refreshRename && ag.readAnnotation(this.antigravityHomeDir, conversationId).title === text) return result;
      return run();
    };
    const next = (this._antigravitySendChain || Promise.resolve()).then(runRetrying, runRetrying);
    next.finally(() => { for (const temporary of [file, progressFile]) fs.rm(temporary, { force: true }, () => {}); }).catch(() => {});
    this._antigravitySendChain = next.catch(() => {});
    return next;
  },

  // macOS: the same window operations through khLink.app (Accessibility),
  // same one-line result as antigravity-send.ps1. Modes the Mac helper does
  // not do yet answer `unsupported_on_mac` and change nothing.
  runAntigravityMac(conversationId, mode, text = '', { idleSeconds = 0, imagePaths = [], steerNow = false } = {}) {
    const images = Array.isArray(imagePaths) ? imagePaths.filter(Boolean) : [];
    const timeout = images.length || mode === 'new' ? 60_000 : 45_000;
    const run = async () => {
      let response;
      try {
        response = await this.desktopAdapter.call({ action: 'antigravity', mode, threadId: conversationId || null, text: text || '',
          attachments: images.map((file) => ({ name: path.basename(file), path: file })), idleSeconds, steerNow }, timeout);
      } catch (error) {
        // The helper answered with a failure of its own: keep its reason.
        // Only no answer at all means the helper is not there.
        if (error.response?.payload) { try { return JSON.parse(error.response.payload); } catch { /* fall through */ } }
        if (error.code === 'ax_permission_required') return { ok: false, reason: 'ax_permission_required', mayHaveSent: false };
        if (error.response) return { ok: false, reason: error.code || 'bad_output', mayHaveSent: error.delivery !== 'not_sent' };
        return { ok: false, reason: error.delivery === 'not_sent' ? 'helper_unavailable' : 'automation_timeout', mayHaveSent: error.delivery !== 'not_sent' };
      }
      if (response?.payload) { try { return JSON.parse(response.payload); } catch { /* fall through */ } }
      if (response?.code === 'ax_permission_required') return { ok: false, reason: 'ax_permission_required', mayHaveSent: false };
      return { ok: Boolean(response?.ok), reason: response?.reason || response?.code || 'bad_output', mayHaveSent: response?.delivery !== 'not_sent' };
    };
    const next = (this._antigravitySendChain || Promise.resolve()).then(run, run);
    this._antigravitySendChain = next.catch(() => {});
    return next;
  },

  async deliverAntigravity(id, meta, entry, { waitForIdle = false, steerNow = false } = {}) {
    // Release any idle ACP session handle before driving the foreground Desktop window.
    this.releaseAntigravityAcpSession?.(id, 'foreground_send');
    const boundary = this.readAntigravitySendState(id).lastIdx;
    Object.assign(entry, { state: 'dispatching', afterIdx: boundary, attemptedAt: Date.now(), stateVersion: Date.now() });
    const previous = (meta.deliveries || []).filter((row) => row.id !== entry.id);
    meta.deliveries = [...previous.filter((row) => ['uncertain', 'dispatching', 'desktop_queued'].includes(row.state)),
      ...previous.filter((row) => !['uncertain', 'dispatching', 'desktop_queued'].includes(row.state) && Date.now() - row.createdAt < 7 * 86400_000).slice(-99), entry];
    // Save before touching the Send button. After a restart this request is
    // checked against history, never blindly driven through the window again.
    this.saveAntigravityThreads({ required: true });
    // This acknowledges durable processing, not delivery to Antigravity.
    // The phone keeps showing "sending" until the history receipt arrives.
    this.emit('followup.queued', id, this.antigravityQueueItem(id, entry));
    const minimizeAfter = Boolean(entry.minimizeAfter || this.workbenchApi?.prefs?.autoMinimizeForeground && entry._workbench);
    const result = await this.runAntigravitySend(id, 'send', entry.text, { idleSeconds: waitForIdle ? IDLE_BEFORE_SEND_S : 0, imagePaths: entry.imagePaths || [], steerNow: Boolean(steerNow || entry.steerNow), minimizeAfter })
      .catch(() => ({ ok: false, reason: 'automation_error' }));
    if (!result.ok && result.reason === 'user_active') {
      meta.deliveries = meta.deliveries.filter((row) => row.id !== entry.id); delete entry.state; this.saveAntigravityThreads();
      const error = new Error('电脑正在使用，等空闲后再发'); error.code = 'USER_ACTIVE'; throw error;
    }
    if (!result.ok && result.reason === 'send_unavailable' && entry._workbench && meta.running) {
      meta.deliveries = meta.deliveries.filter((row) => row.id !== entry.id); delete entry.state; this.saveAntigravityThreads();
      const error = new Error('反重力正在运行，先放入等待队列'); error.code = 'SEND_BUSY'; throw error;
    }
    if (!result.ok && (SEND_ERRORS[result.reason] || result.mayHaveSent === false)) {
      Object.assign(entry, { state: 'failed', reason: SEND_ERRORS[result.reason] || '反重力窗口操作失败，消息没有发出。', stateVersion: Date.now() });
      this.releaseFollowupAttachments?.(entry);
      this.saveAntigravityThreads();
      return this.antigravityDeliveryResult(id, entry);
    }
    const windowConfirmed = Boolean(result.ok && result.receiptSource === 'window' && Number.isFinite(result.confirmedAt));
    const windowQueued = Boolean(result.queuedInWindow && !result.steered);
    const confirmBudget = this.antigravitySendConfirmMs ?? SEND_CONFIRM_MS;
    const deadline = Date.now() + (windowConfirmed ? Math.min(WINDOW_QUEUE_CHECK_MS, confirmBudget) : confirmBudget);
    const expectMedia = Boolean(entry.imagePaths?.length);
    let receipt = null;
    do {
      try { receipt = this.readAntigravitySendState(id, entry.text, boundary, { expectMedia }).receipt; } catch {}
      if (receipt || Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 400));
    } while (true);
    if (!receipt && windowConfirmed) {
      receipt = { at: result.confirmedAt, source: 'window', queued: windowQueued };
    }
    const isQueued = Boolean((receipt?.queued || windowQueued) && !result.steered);
    if (isQueued) {
      Object.assign(entry, {
        state: 'desktop_queued',
        queuedAtDesktop: true,
        reason: DESKTOP_QUEUED_REASON,
        startedAt: null,
        receiptIdx: receipt?.idx ?? null,
        receiptSource: receipt?.source || 'history',
        stateVersion: Math.max(Date.now(), entry.stateVersion + 1),
      });
      if (Array.isArray(result.queuedItems)) this.applyAntigravityWindowQueue(id, meta, result.queuedItems);
      this.saveAntigravityThreads();
      this.emit('followup.queued', id, this.antigravityQueueItem(id, entry));
      setTimeout(() => this.pollAntigravity().catch((error) => this.log(error)), 2_000).unref?.();
      return this.antigravityDeliveryResult(id, entry);
    }
    Object.assign(entry, { state: receipt ? 'started' : 'uncertain', queuedAtDesktop: false, reason: receipt ? null : SEND_UNCERTAIN, startedAt: receipt?.at || null, receiptIdx: receipt?.idx, receiptSource: receipt?.source || 'history', stateVersion: Math.max(Date.now(), entry.stateVersion + 1) });
    if (receipt) this.releaseFollowupAttachments?.(entry);
    if (Array.isArray(result.queuedItems)) this.applyAntigravityWindowQueue(id, meta, result.queuedItems);
    this.saveAntigravityThreads();
    if (!receipt) return this.antigravityDeliveryResult(id, entry);
    // Receipt observation happens after native history timestamps. Using that
    // later time would make a finished reply look like a pending new send.
    Object.assign(meta, { running: true, sentAt: entry.attemptedAt, sentReceiptIdx: receipt.idx, stoppedAt: 0, lastAcpEndedAt: 0, windowState: null });
    this.announceAntigravityStatus(id, meta);
    this.saveAntigravityThreads();
    setTimeout(() => this.pollAntigravity().catch((error) => this.log(error)), 2_000).unref?.();
    return this.antigravityDeliveryResult(id, entry);
  },

  async drainAntigravityQueues() {
    if (this.stopping) return;
    for (const [id, meta] of this.antigravityThreads || []) {
      if (!meta.queue?.length || meta.waiting) continue;
      if (this.antigravityAcpRunning?.has?.(id) || this._antigravityAcpStarts?.has?.(id)) continue;
      const entry = meta.queue[0];
      if (entry.retryAt && Date.now() < entry.retryAt) continue;
      if (this.shouldUseAntigravityAcp?.(entry, meta)) {
        const live = this.inspectAntigravityDesktopLiveState?.(id, meta) || {};
        if (live.desktopBusy || live.dirtyBlocked) continue;
        try {
          const result = await this.startAntigravityAcpTurn(id, meta, entry);
          this.emit('followup.started', id, result.item);
        } catch (error) {
          if (error.code === 'ACP_DIRTY_BUSY') continue;
          meta.queue = meta.queue.filter((row) => row.id !== entry.id);
          this.saveAntigravityThreads();
          this.emit('followup.failed', id, { ...this.antigravityQueueItem(id, entry), state: 'failed', reason: error.message });
        }
        continue;
      }
      if (meta.running || this._antigravityDraining) continue;
      this._antigravityDraining = true;
      try {
        await this.serializeAntigravityDelivery(async () => {
          if (meta.running || meta.waiting || this.antigravityAcpRunning?.has?.(id) || meta.queue?.[0]?.id !== entry.id) return;
          const result = await this.deliverAntigravity(id, meta, entry, { waitForIdle: !entry._workbench && Date.now() - entry.createdAt < MAX_IDLE_WAIT_MS });
          meta.queue = meta.queue.filter((row) => row.id !== entry.id); this.saveAntigravityThreads();
          const event = result.accepted ? 'followup.started' : (result.queued ? 'followup.queued' : 'followup.failed');
          this.emit(event, id, { ...result.item, needsConfirmation: result.uncertain });
        });
      } catch (error) {
        // Someone is at the computer, Antigravity became busy, or SQLite is momentarily locked: keep it first in line and retry shortly.
        if (error.code === 'USER_ACTIVE' || error.code === 'SEND_BUSY' || /SQLITE_BUSY|database is locked/i.test(String(error?.message || ''))) {
          entry.retryAt = Date.now() + IDLE_RETRY_MS;
          continue;
        }
        meta.queue = (meta.queue || []).filter((row) => row.id !== entry.id); this.releaseFollowupAttachments?.(entry); this.saveAntigravityThreads();
        this.emit('followup.failed', id, { ...this.antigravityQueueItem(id, entry), state: 'failed', reason: error.message });
      } finally { this._antigravityDraining = false; }
    }
  },

  async steerAntigravityQueuedItem(threadId, meta, id) {
    const queued = meta.queue?.find((entry) => entry.id === id);
    if (queued) {
      if (this._antigravityAcpStarts?.has?.(threadId)) {
        return { deferred: true, queued: true, item: this.antigravityQueueItem(threadId, queued), backend: 'antigravity' };
      }
      const acpRunning = Boolean(this.antigravityAcpRunning?.has?.(threadId));
      const wantAcp = Boolean(this.shouldUseAntigravityAcp?.(queued, meta));
      const live = (!acpRunning && wantAcp) ? (this.inspectAntigravityDesktopLiveState?.(threadId, meta) || {}) : { desktopBusy: false, dirtyBlocked: false };
      const desktopBusy = Boolean(wantAcp && !acpRunning ? live.desktopBusy : meta.running && !acpRunning);
      // A background request waits for a desktop-owned turn to finish.
      const routeToAcp = acpRunning || wantAcp;
      if (routeToAcp) {
        if (acpRunning && !this._antigravityAcpClient?.supportsSteering?.()) {
          return {
            accepted: false, deferred: true, queued: true,
            reason: '反重力后台正在执行当前轮次，完成后将自动发送',
            item: this.antigravityQueueItem(threadId, queued),
            backend: 'antigravity',
          };
        }
        if (desktopBusy || live.dirtyBlocked) {
          return {
            accepted: false, deferred: true, queued: true,
            reason: live.dirtyBlocked
              ? '电脑端反重力刚更新了该对话，等待其他后台任务完成后将自动发送'
              : '电脑端反重力正在执行当前轮次，完成后将自动在后台发送',
            item: this.antigravityQueueItem(threadId, queued),
            backend: 'antigravity',
          };
        }
        try {
          const result = await this.startAntigravityAcpTurn(threadId, meta, queued, { steer: acpRunning });
          this.emit('followup.started', threadId, result.item);
          return { ...result, steered: true };
        } catch (error) {
          const item = this.antigravityQueueItem(threadId, queued);
          if (error.code === 'ACP_DIRTY_BUSY') return { queued: true, deferred: true, item, reason: error.message, backend: 'antigravity' };
          meta.queue = meta.queue.filter((entry) => entry.id !== id);
          this.saveAntigravityThreads();
          this.emit('followup.failed', threadId, { ...item, state: 'failed', reason: error.message });
          throw error;
        }
      }
      // deliverAntigravity persists the queue removal and the dispatching receipt
      // in one snapshot before touching the window. A pre-send failure restores the row.
      const previousQueue = [...meta.queue];
      meta.queue = previousQueue.filter(entry => entry.id !== id);
      let result;
      try {
        result = await this.deliverAntigravity(threadId, meta, queued, { waitForIdle: false, steerNow: true });
      } catch (error) {
        const preSend = !meta.deliveries?.some(entry => entry.id === id) || error.code === 'USER_ACTIVE' || error.code === 'SEND_BUSY';
        if (preSend) { meta.queue = previousQueue; this.saveAntigravityThreads(); }
        if (error.code === 'USER_ACTIVE' || error.code === 'SEND_BUSY') {
          queued.retryAt = Date.now() + IDLE_RETRY_MS;
          this.saveAntigravityThreads();
          return { accepted: false, deferred: true, queued: true, reason: error.message, item: this.antigravityQueueItem(threadId, queued), backend: 'antigravity' };
        }
        throw error;
      }
      const event = result.accepted ? 'followup.started' : (result.queued ? 'followup.queued' : 'followup.failed');
      this.emit(event, threadId, { ...result.item, needsConfirmation: result.uncertain });
      return { ...result, steered: result.accepted };
    }
    const delivery = meta.deliveries?.find((entry) => entry.id === id && entry.state === 'desktop_queued');
    const desktopQueued = meta.desktopQueued?.find((entry) => entry.id === id);
    const target = delivery || desktopQueued;
    if (!target) {
      const receipt = meta.deliveries?.find(entry => entry.id === id);
      if (receipt?.state === 'started') return { accepted: true, alreadyStarted: true, backend: 'antigravity' };
      if (receipt?.state === 'dispatching') return { deferred: true, dispatching: true, backend: 'antigravity' };
      if (receipt?.state === 'uncertain' || receipt?.state === 'failed') {
        return { accepted: false, uncertain: receipt.state === 'uncertain', reason: receipt.reason, backend: 'antigravity' };
      }
      return { accepted: false, missing: true, backend: 'antigravity' };
    }
    if (this.shouldUseAntigravityAcp?.(target, meta)) {
      return {
        accepted: false, deferred: true, queued: true,
        reason: '这条消息已在电脑端反重力的队列中，将由原队列发送',
        item: this.antigravityQueueItem(threadId, target), backend: 'antigravity',
      };
    }
    const result = await this.runAntigravitySend(threadId, 'steer', target.text || '');
    if (!result.ok) {
      if (Array.isArray(result.queuedItems) && ['no_queue', 'queued_item_not_found', 'steer_button_not_found'].includes(result.reason)) {
        this.applyAntigravityWindowQueue(threadId, meta, result.queuedItems);
        const current = this.antigravityQueueItems(threadId).find((item) => item.id === id);
        if (!current && desktopQueued?.source === 'window') {
          // Reconciliation already announced its receipt or removal. Never retype it.
          return { skipped: true, missing: true, backend: 'antigravity' };
        }
        if (current?.state === 'desktop_queued' && result.reason === 'steer_button_not_found') {
          return { queued: true, item: { ...current, reason: '仍在反重力队列中，当前无法提前发送，会按原顺序处理。' }, backend: 'antigravity' };
        }
      }
      throw new Error(SEND_ERRORS[result.reason] || `立即发送失败：${result.reason}`);
    }
    const now = Date.now();
    if (delivery) {
      Object.assign(delivery, { state: 'started', queuedAtDesktop: false, startedAt: now, reason: null, stateVersion: Math.max(now, (delivery.stateVersion || 0) + 1) });
      this.releaseFollowupAttachments?.(delivery);
    } else if (desktopQueued) {
      meta.desktopQueued = (meta.desktopQueued || []).filter((entry) => entry.id !== id);
    }
    if (Array.isArray(result.queuedItems)) this.applyAntigravityWindowQueue(threadId, meta, result.queuedItems);
    const item = { ...this.antigravityQueueItem(threadId, target), state: 'started', blocking: false, reason: null, startedAt: now, stateVersion: Math.max(now, (target.stateVersion || 0) + 1) };
    Object.assign(meta, { running: true, sentAt: now, stoppedAt: 0, windowState: null });
    this.announceAntigravityStatus(threadId, meta);
    this.saveAntigravityThreads();
    this.emit('followup.started', threadId, item);
    setTimeout(() => this.pollAntigravity().catch((error) => this.log(error)), 1_500).unref?.();
    return { steered: true, accepted: true, item, backend: 'antigravity' };
  },

  // Phone commands for an Antigravity thread.
  async antigravityCommand(payload) {
    const threadId = payload.args?.threadId;
    if (payload.action === 'history.sync') {
      const meta = this.antigravityThreads.get(threadId);
      if (meta) {
        meta.mtimeMs = 0;
        await this.pollAntigravity();
        const hasDesktopQueued = Boolean(meta.desktopQueued?.length || meta.deliveries?.some((entry) => entry.state === 'desktop_queued'));
        if (!this.antigravityAcpOnlyThread?.(meta)
          && !this.antigravityAcpRunning?.has?.(threadId)
          && (hasDesktopQueued || !this.shouldUseAntigravityAcp?.(payload.args, meta))
          && (this.config?.configFile || this.antigravityWindowQueueEnabled)) {
          await this.refreshAntigravityWindowQueue(threadId, meta, { force: true });
        }
      }
      return { synced: true, threadId, backend: 'antigravity' };
    }
    const meta = this.antigravityThreads.get(threadId);
    const args = payload.args || {};
    switch (payload.action) {
      case 'antigravity.projects.list': {
        return this.antigravityProjectsList();
      }
      case 'antigravity.models.list': {
        const wantAcp = this.antigravityAcpAvailable() && (
          args.driverMode === 'background'
          || (args.driverMode !== 'foreground' && this.antigravityWorkbench()?.prefs?.antigravityMode === 'background')
          || !this.antigravityHomeDir
          || !fs.existsSync(path.join(this.antigravityHomeDir, 'conversations'))
        );
        if (wantAcp) {
          if (args.refresh || !this.antigravityAcpCatalogCache?.catalog) {
            await this.probeAntigravityAcpCatalog({ force: Boolean(args.refresh) }).catch((error) => {
              this.log?.(error);
              return null;
            });
          }
          if (this.antigravityAcpCatalogCache?.catalog) return this.antigravityModelsListPayload({ acp: true });
        }
        if (args.refresh) {
          const sampleId = [...(this.antigravityThreads?.entries?.() || [])]
            .filter(([, m]) => m && !m.acpManaged && !m.hiddenSubagent && !m.deletedSynced)
            .sort((a, b) => (b[1].lastAt || b[1].updatedAt || 0) - (a[1].lastAt || a[1].updatedAt || 0))[0]?.[0];
          if (sampleId) {
            const read = await this.runAntigravitySend(sampleId, 'settings');
            if (!read.ok) throw new Error(SEND_ERRORS[read.reason] || `读取反重力设置失败：${read.reason}`);
            const shaped = antigravityCatalog(read);
            if (!shaped.catalog) throw new Error('暂时无法读取反重力的可用模型，请重新打开模型设置。');
            this.saveAntigravityCatalogCache({ catalog: shaped.catalog, permissionCatalog: shaped.permissionCatalog });
          }
        }
        return this.antigravityModelsListPayload({ acp: false });
      }
      case 'thread.new':
      case 'thread.newWithTurn': {
        if (this.shouldUseAntigravityAcpForNew(args)) {
          const requestId = String(payload.requestId || args.requestId || '').trim();
          this._antigravityCreatedTasks ||= new Map();
          this._antigravityCreatedInFlight ||= new Map();
          if (requestId && this._antigravityCreatedTasks.has(requestId)) {
            return { ...this._antigravityCreatedTasks.get(requestId), duplicate: true };
          }
          if (requestId && this._antigravityCreatedInFlight.has(requestId)) {
            const first = await this._antigravityCreatedInFlight.get(requestId);
            return { ...first, duplicate: true };
          }
          const runCreate = async () => {
            const hasFiles = Boolean(args.attachments?.length);
            const prompt = String(args.text || '').trim();
            if (payload.action === 'thread.newWithTurn' && !prompt && !hasFiles) throw new Error(SEND_ERRORS.empty_message);

            const rawProjectId = String(args.projectId || '').trim();
            const rawCwd = String(args.cwd || '').trim();
            let resolvedCwd = rawCwd;
            let targetProjectId = rawProjectId || 'outside-of-project';
            if (!resolvedCwd && rawProjectId && rawProjectId !== 'outside-of-project') {
              const projects = ag.readProjects(this.antigravityHomeDir);
              const matched = ag.findProject(projects, { projectId: rawProjectId, cwd: rawCwd });
              if (matched?.cwd) resolvedCwd = matched.cwd;
            }
            if (!resolvedCwd) resolvedCwd = this.config?.workspace || os.homedir();
            resolvedCwd = this.resolveExistingAcpCwd(resolvedCwd);

            const acp = this.ensureAntigravityAcp();
            const startedAt = Date.now();
            const createdSession = await acp.newSession(resolvedCwd);
            const newId = String(createdSession?.sessionId || '').trim();
            if (!newId) throw new Error('反重力 ACP 未返回新会话 ID');

            const acpHome = (this._antigravityAcpUsesUnified && this.antigravityHomeDir)
              ? this.antigravityHomeDir
              : (this.antigravityAcpHomeDir || agAcp.antigravityAcpHome(this.antigravityHomeDir || ''));
            const isLegacyAcpOnly = Boolean(
              acpHome
              && this.antigravityAcpHomeDir
              && acpHome === this.antigravityAcpHomeDir
              && acpHome !== this.antigravityHomeDir,
            );
            const shapedInit = agAcp.acpCatalogFromSession({
              configOptions: createdSession.configOptions || acp.lastConfigOptions,
              models: createdSession.models || acp.lastModels,
              modes: createdSession.modes || acp.lastModes,
            });
            if (shapedInit.catalog) {
              this.saveAntigravityAcpCatalogCache?.({ catalog: shapedInit.catalog, permissionCatalog: shapedInit.permissionCatalog });
            }

            const newMeta = {
              acpManaged: isLegacyAcpOnly,
              homeDir: acpHome,
              lastIdx: -1,
              cwd: resolvedCwd,
              firstText: prompt,
              title: '',
              running: false,
              sentAt: 0,
              stoppedAt: 0,
              windowState: null,
              lastAt: startedAt,
              createdAt: startedAt,
              updatedAt: startedAt,
              model: shapedInit.settings.model ? shapedInit.settings.model.replace(/^antigravity\//i, '') : '',
              settings: { ...shapedInit.settings, at: startedAt },
            };
            this.antigravityThreads.set(newId, newMeta);

            const rawModel = String(args.model || '').trim();
            const level = String(args.effort || '').trim();
            const rawPermission = String(args.permissionMode || args.mode || '').trim();
            if (rawModel || level || rawPermission) {
              await this.applyAntigravityAcpSettings(newId, newMeta, {
                model: rawModel,
                effort: level,
                permissionMode: rawPermission,
              });
            }

            try { await this.uploadAntigravityIndex(newId, newMeta, { indexChanged: true }); } catch (error) { this.log?.(error); }
            this.saveAntigravityThreads();
            this.emit?.('threads.updated', null, { updatedAt: Date.now() });

            if (prompt || hasFiles) {
              // Keep the original args.threadId (null / pre-upload scope) so
              // AttachmentStore.resolve() does not reject uploads against newId.
              const parts = hasFiles ? this.antigravityAttachmentParts(args) : { text: prompt, imagePaths: [], attachments: [] };
              const entry = {
                id: requestId || `ag-acp-${crypto.randomUUID()}`,
                text: parts.text || (parts.imagePaths.length ? '请看图片' : ''),
                displayText: prompt,
                createdAt: startedAt,
                ...(parts.imagePaths.length ? { imagePaths: parts.imagePaths } : {}),
                ...(parts.attachments?.length ? { attachments: publicAttachments(parts.attachments) } : {}),
              };
              await this.startAntigravityAcpTurn(newId, newMeta, entry);
            }

            const created = {
              thread: { id: newId },
              threadId: newId,
              accepted: true,
              deliveredTo: 'acp',
              ...(isLegacyAcpOnly ? { acpManaged: true } : {}),
              backend: 'antigravity',
              cwd: resolvedCwd,
              projectId: targetProjectId,
            };
            if (requestId) {
              this._antigravityCreatedTasks.set(requestId, created);
              if (this._antigravityCreatedTasks.size > 100) {
                const oldest = this._antigravityCreatedTasks.keys().next().value;
                if (oldest) this._antigravityCreatedTasks.delete(oldest);
              }
            }
            return created;
          };
          const promise = runCreate();
          if (requestId) this._antigravityCreatedInFlight.set(requestId, promise);
          try { return await promise; }
          finally { if (requestId && this._antigravityCreatedInFlight.get(requestId) === promise) this._antigravityCreatedInFlight.delete(requestId); }
        }
        return this.serializeAntigravityDelivery(async () => {
          const requestId = String(payload.requestId || args.requestId || '').trim();
          this._antigravityCreatedTasks ||= new Map();
          if (requestId && this._antigravityCreatedTasks.has(requestId)) {
            return { ...this._antigravityCreatedTasks.get(requestId), duplicate: true };
          }
          const hasFiles = Boolean(args._workbench && args.attachments?.length);
          const prompt = String(args.text || '').trim();
          if (!prompt && !hasFiles) throw new Error(SEND_ERRORS.empty_message);

          const rawProjectId = String(args.projectId || '').trim();
          const rawCwd = String(args.cwd || '').trim();
          let targetProjectId = '';
          let targetProjectName = '';
          let resolvedCwd = '';
          if (rawProjectId === 'outside-of-project' || (!rawProjectId && !rawCwd)) {
            targetProjectId = 'outside-of-project';
            targetProjectName = 'No Project';
            resolvedCwd = '';
          } else {
            const projects = ag.readProjects(this.antigravityHomeDir);
            const matched = ag.findProject(projects, { projectId: rawProjectId, cwd: rawCwd });
            if (!matched) throw new Error(SEND_ERRORS.project_not_found);
            targetProjectId = matched.id;
            targetProjectName = matched.name;
            resolvedCwd = matched.cwd;
          }

          const rawModel = String(args.model || '').trim();
          const model = rawModel.startsWith('antigravity/') ? rawModel.slice('antigravity/'.length) : rawModel;
          const level = String(args.effort || '').trim();
          const rawPermission = String(args.permissionMode || args.mode || '').trim();
          const permission = rawPermission && PRESETS.some((preset) => preset.value === rawPermission) ? rawPermission : '';
          if (rawPermission && !permission && !['manual', 'default', 'auto', 'yolo'].includes(rawPermission.toLowerCase())) {
            throw new Error('反重力没有这个权限模式');
          }

          const beforeIds = new Set(ag.listConversationIds(this.antigravityHomeDir));
          const startedAt = Date.now();
          const parts = hasFiles ? this.antigravityAttachmentParts(args) : { text: prompt, imagePaths: [] };
          try {
            const scriptPayload = {
              prompt: parts.text || (parts.imagePaths.length ? '请看图片' : ''),
              projectId: targetProjectId,
              projectName: targetProjectName,
              ...(model ? { model, level } : {}),
              ...(permission ? { permission } : {}),
            };
            this.releaseIdleAntigravityAcp?.('foreground_new');
            const result = await this.runAntigravitySend('', 'new', JSON.stringify(scriptPayload), { imagePaths: parts.imagePaths, minimizeAfter: Boolean(args._workbenchMinimize) })
              .catch(() => ({ ok: false, reason: 'automation_error', mayHaveSent: false }));

            if (!result.ok && (SEND_ERRORS[result.reason] || result.mayHaveSent === false)) {
              throw new Error(SEND_ERRORS[result.reason] || '反重力新建任务失败，请检查电脑端反重力窗口。');
            }

            let newId = /^[0-9a-f-]{36}$/i.test(String(result.conversationId || '')) ? String(result.conversationId) : '';
            if (!newId) {
              const confirmMs = this.antigravityNewConfirmMs ?? 10_000;
              const deadline = Date.now() + confirmMs;
              while (!newId && Date.now() <= deadline) {
                newId = this.findNewAntigravityConversationId(beforeIds, prompt, startedAt);
                if (newId || Date.now() >= deadline) break;
                await new Promise((resolve) => setTimeout(resolve, 350));
              }
            }
            if (!newId) throw new Error(SEND_ERRORS.new_conversation_unconfirmed);

            const dir = path.join(this.antigravityHomeDir || '', 'conversations');
            const dbName = `${newId}.db`;
            const dbFile = path.join(dir, dbName);
            const dbWaitMs = this.antigravityNewDbWaitMs ?? 3_000;
            const dbDeadline = Date.now() + dbWaitMs;
            while (this.antigravityHomeDir && !fs.existsSync(dbFile) && Date.now() < dbDeadline) {
              await new Promise((resolve) => setTimeout(resolve, 200));
            }
            if (this.antigravityHomeDir && fs.existsSync(dbFile) && typeof this.syncAntigravityConversation === 'function') {
              try { await this.syncAntigravityConversation(dir, dbName, newId); } catch (error) { this.log?.(error); }
            }

            const newMeta = this.antigravityThreads.get(newId) || { lastIdx: -1 };
            Object.assign(newMeta, {
              cwd: resolvedCwd || newMeta.cwd || '',
              firstText: newMeta.firstText || prompt,
              running: true,
              sentAt: startedAt,
              stoppedAt: 0,
              windowState: null,
              lastAt: newMeta.lastAt || startedAt,
              createdAt: newMeta.createdAt || startedAt,
              updatedAt: newMeta.updatedAt || Date.now(),
            });
            this.antigravityThreads.set(newId, newMeta);
            try { await this.uploadAntigravityIndex(newId, newMeta, { indexChanged: true }); } catch (error) { this.log?.(error); }
            this.announceAntigravityStatus(newId, newMeta);
            this.saveAntigravityThreads();
            this.emit?.('threads.updated', null, { updatedAt: Date.now() });
            setTimeout(() => this.pollAntigravity().catch((error) => this.log?.(error)), 1_500).unref?.();

            const created = {
              thread: { id: newId },
              threadId: newId,
              accepted: true,
              deliveredTo: 'desktop',
              backend: 'antigravity',
              cwd: resolvedCwd,
              projectId: targetProjectId,
            };
            if (requestId) {
              this._antigravityCreatedTasks.set(requestId, created);
              if (this._antigravityCreatedTasks.size > 100) {
                const oldest = this._antigravityCreatedTasks.keys().next().value;
                if (oldest) this._antigravityCreatedTasks.delete(oldest);
              }
            }
            return created;
          } finally {
            if (hasFiles) this.releaseFollowupAttachments?.(args);
          }
        });
      }
      case 'thread.rename':
      case 'thread.pin': {
        if (!meta || meta.hiddenSubagent || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(threadId)) throw new Error('找不到这个反重力对话。');
        const rename = payload.action === 'thread.rename';
        const title = typeof args.name === 'string' ? args.name.trim() : '';
        if (rename && (!title || /[\r\n\0]/.test(title))) throw new Error('请输入单行对话标题。');
        if (!rename && typeof args.pinned !== 'boolean') throw new Error('缺少置顶状态。');
        if (rename && this.shouldUseAntigravityAcp?.(args, meta)) {
          this.writeAntigravityAcpAnnotationTitle(threadId, title, meta);
          meta.title = title;
          meta.updatedAt = Date.now();
          await this.uploadAntigravityIndex?.(threadId, meta, { indexChanged: true }).catch?.((error) => this.log?.(error));
          this.saveAntigravityThreads?.();
          this.emit?.('threads.updated', threadId, { updatedAt: Date.now() });
          return { backend: 'antigravity', threadId, title };
        }
        if (!rename && this.antigravityAcpOnlyThread?.(meta)) {
          throw new Error('独立 CLI 反重力会话暂不支持桌面侧边栏置顶。');
        }
        const mode = rename ? 'rename' : args.pinned ? 'pin' : 'unpin';
        const result = await this.runAntigravitySend(threadId, mode, title);
        // Some desktop versions save as the editor closes, before UI Automation
        // can verify focus. The annotation is the receipt in either case.
        for (let attempt = 0; attempt < 20; attempt++) {
          const annotation = ag.readAnnotation(this.antigravityHomeDir, threadId);
          if (rename ? annotation.title === title : annotation.pinned === args.pinned) {
            this.pollAntigravity().catch(error => this.log(error));
            if (rename) return { backend: 'antigravity', threadId, title };
            const order = ag.readPinnedOrder(this.antigravityStorageFile) || [];
            return { backend: 'antigravity', threadId, pinned: args.pinned, pinOrder: args.pinned ? order.indexOf(threadId) : -1 };
          }
          await new Promise(resolve => setTimeout(resolve, 150));
        }
        if (!result.ok) throw new Error(SEND_ERRORS[result.reason] || '反重力未能修改这个对话，请检查电脑端。');
        throw new Error('反重力尚未确认保存，列表会在电脑状态同步后更新。');
      }
      case 'thread.pin.reorder': {
        const targetId = String(args.targetId || '').trim();
        const position = args.position === 'after' ? 'after' : 'before';
        const uuidRe = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
        if (!meta || meta.hiddenSubagent || !uuidRe.test(threadId) || !uuidRe.test(targetId) || threadId === targetId) {
          throw new Error('找不到对应的反重力置顶对话。');
        }
        const targetMeta = this.antigravityThreads.get(targetId);
        if (!targetMeta || targetMeta.hiddenSubagent) throw new Error('找不到目标反重力置顶对话。');
        const beforeOrder = ag.readPinnedOrder(this.antigravityStorageFile) || [];
        const srcPinned = Boolean(meta.pinned || beforeOrder.includes(threadId));
        const dstPinned = Boolean(targetMeta.pinned || beforeOrder.includes(targetId));
        if (!srcPinned || !dstPinned) throw new Error(SEND_ERRORS.not_pinned);
        if (isPinAlreadyInPosition(beforeOrder, threadId, targetId, position)) {
          return { synced: true, changed: false, backend: 'antigravity', orderedIds: beforeOrder, pinOrderById: pinOrderMap(beforeOrder) };
        }
        const result = await this.runAntigravitySend(threadId, 'reorder_pin', JSON.stringify({ targetId, position }));
        let afterOrder = beforeOrder;
        for (let attempt = 0; attempt < 25; attempt++) {
          afterOrder = ag.readPinnedOrder(this.antigravityStorageFile) || [];
          if (pinReorderApplied(beforeOrder, afterOrder, threadId, targetId, position)) {
            const rankMap = pinOrderMap(afterOrder);
            for (const [id, m] of this.antigravityThreads) {
              if (m.pinned && rankMap[id] !== undefined) m.pinOrder = rankMap[id];
            }
            this.saveAntigravityThreads?.();
            this.pollAntigravity?.().catch?.((error) => this.log?.(error));
            return { synced: true, changed: true, backend: 'antigravity', orderedIds: afterOrder, pinOrderById: rankMap };
          }
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        if (!result.ok) throw new Error(SEND_ERRORS[result.reason] || '反重力未能完成置顶拖拽排序，请检查电脑端。');
        throw new Error('反重力尚未确认保存置顶排序，请检查电脑端。');
      }
      case 'followup.list': {
        const hasDesktopQueued = Boolean(meta?.desktopQueued?.length || meta?.deliveries?.some((entry) => entry.state === 'desktop_queued'));
        const shouldInspectWindow = Boolean(
          meta
          && !this.antigravityAcpOnlyThread?.(meta)
          && !this.antigravityAcpRunning?.has?.(threadId)
          && (this.config?.configFile || this.antigravityWindowQueueEnabled)
          && (hasDesktopQueued || (!this.shouldUseAntigravityAcp?.(args, meta) && (meta.notFullyIdle || meta.running))),
        );
        if (shouldInspectWindow) await this.refreshAntigravityWindowQueue(threadId, meta);
        return { items: this.antigravityQueueItems(threadId) };
      }
      case 'turn.start':
      case 'turn.steer':
      case 'followup.enqueue': {
        if (!meta) throw new Error('没有找到这个反重力对话');
        const starting = this._antigravityAcpStarts?.get?.(threadId);
        const requestId = payload.requestId || args.requestId || `ag-q-${crypto.randomUUID()}`;
        if (starting?.id === requestId) return starting.promise;
        const isSteer = payload.action === 'turn.steer';
        const acpRunningNow = Boolean(this.antigravityAcpRunning?.has?.(threadId));
        const wantAcp = Boolean(this.shouldUseAntigravityAcp?.(args, meta));
        const liveDesktopNow = (!acpRunningNow && wantAcp) ? (this.inspectAntigravityDesktopLiveState?.(threadId, meta) || {}) : { desktopBusy: false, dirtyBlocked: false };
        const desktopBusyNow = Boolean(wantAcp && !acpRunningNow ? liveDesktopNow.desktopBusy : meta.running && !acpRunningNow);
        // Preserve the selected background mode even when Desktop owns the current turn.
        const useAcp = (isSteer && acpRunningNow) || wantAcp;
        if (useAcp) {
          const previous = [...(meta.queue || []), ...(meta.deliveries || [])].find((entry) => entry.id === requestId);
          if (previous) return { ...this.antigravityDeliveryResult(threadId, previous), duplicate: true };
          const { text, imagePaths, attachments } = this.antigravityAttachmentParts({ ...args, threadId });
          if (!text && !imagePaths.length) throw new Error(SEND_ERRORS.empty_message);
          const explicitEntryDriver = !args?._inheritAntigravityQueueDriver && args?.driverMode ? args.driverMode : '';
          const entry = {
            id: requestId, text, displayText: String(args.text || '').trim(), createdAt: Date.now(),
            ...(isSteer ? { steerNow: true } : {}),
            ...(explicitEntryDriver ? { driverMode: explicitEntryDriver } : {}),
            ...(args?._workbench ? { _workbench: true } : {}),
            ...(imagePaths.length ? { imagePaths } : {}),
            ...(attachments.length ? { attachments: publicAttachments(attachments) } : {}),
          };
          const acpRunning = acpRunningNow;
          const desktopBusy = desktopBusyNow;
          const busy = Boolean(starting || acpRunning || desktopBusy || liveDesktopNow.dirtyBlocked || meta.waiting);
          const canAcpSteer = Boolean(isSteer && acpRunning && !starting && !meta.waiting && !desktopBusy && this._antigravityAcpClient?.supportsSteering?.());
          if ((busy || (!isSteer && meta.queue?.length)) && !canAcpSteer) {
            const before = meta.queue || [];
            meta.queue = [...before, entry];
            try { this.saveAntigravityThreads({ required: true }); } catch (error) { meta.queue = before; throw error; }
            const item = this.antigravityQueueItem(threadId, entry);
            this.emit('followup.queued', threadId, item);
            return { queued: true, item, backend: 'antigravity' };
          }
          const delivered = await this.startAntigravityAcpTurn(threadId, meta, entry, { steer: canAcpSteer });
          this.emit('followup.started', threadId, delivered.item);
          return delivered;
        }
        return this.serializeAntigravityDelivery(async () => {
          const previous = [...(meta.queue || []), ...(meta.deliveries || [])].find((entry) => entry.id === requestId);
          if (previous) return { ...this.antigravityDeliveryResult(threadId, previous), duplicate: true };
          const { text, imagePaths, attachments } = this.antigravityAttachmentParts({ ...args, threadId });
          if (!text && !imagePaths.length) throw new Error(SEND_ERRORS.empty_message);
          const explicitEntryDriver = !args?._inheritAntigravityQueueDriver && args?.driverMode ? args.driverMode : '';
          const entry = {
            id: requestId, text, displayText: String(args.text || '').trim(), createdAt: Date.now(),
            ...(isSteer ? { steerNow: true } : {}),
            ...(explicitEntryDriver ? { driverMode: explicitEntryDriver } : {}),
            ...(args?._workbench ? { _workbench: true } : {}),
            ...(args?._workbenchMinimize ? { minimizeAfter: true } : {}),
            ...(imagePaths.length ? { imagePaths } : {}),
            ...(attachments.length ? { attachments: publicAttachments(attachments) } : {}),
          };
          const enqueue = () => {
            const before = meta.queue || [];
            meta.queue = [...before, entry];
            try { this.saveAntigravityThreads({ required: true }); } catch (error) { meta.queue = before; throw error; }
            const item = this.antigravityQueueItem(threadId, entry);
            this.emit('followup.queued', threadId, item);
            return { queued: true, item, backend: 'antigravity' };
          };
          // Never drive Desktop window while an ACP turn is actively writing to this DB.
          if (this.antigravityAcpRunning?.has?.(threadId) || this._antigravityAcpStarts?.has?.(threadId)) return enqueue();
          const fromWorkbench = Boolean(args?._workbench);
          if (!isSteer && (meta.waiting || meta.queue?.length || (!fromWorkbench && meta.running))) return enqueue();
          try {
            const delivered = await this.deliverAntigravity(threadId, meta, entry, { waitForIdle: !isSteer && !fromWorkbench, steerNow: isSteer });
            if (delivered.accepted) this.emit('followup.started', threadId, delivered.item);
            else if (delivered.failed || delivered.uncertain) this.emit('followup.failed', threadId, { ...delivered.item, needsConfirmation: delivered.uncertain });
            return delivered;
          }
          catch (error) { if (error.code === 'USER_ACTIVE' || error.code === 'SEND_BUSY') return enqueue(); throw error; }
        });
      }
      case 'followup.steer': {
        if (!meta) throw new Error('没有找到这个反重力对话');
        return this.serializeAntigravityDelivery(() => this.steerAntigravityQueuedItem(threadId, meta, args.id));
      }
      case 'followup.steer_all': {
        if (!meta) throw new Error('没有找到这个反重力对话');
        return this.serializeAntigravityDelivery(async () => {
          const ids = selectedQueueIds(args.ids);
          if (!ids.size) return { steered: false, missing: true, count: 0, backend: 'antigravity' };
          const results = [], requestIds = [];
          for (const itemId of ids) {
            // A previous row may have drained or disappeared during this batch.
            const result = await this.steerAntigravityQueuedItem(threadId, meta, itemId);
            results.push(result);
            if ((result.steered || result.accepted) && !result.queued && !result.deferred &&
                !result.uncertain && !result.failed && !result.missing) requestIds.push(itemId);
            if (result.uncertain || result.failed || result.deferred && !result.queued) break;
          }
          const count = requestIds.length;
          const last = results.find(r => r.uncertain || r.failed) || results.find(r => r.deferred || r.queued);
          return { steered: count > 0, count, requestIds, acceptedCount: count, failed: last?.failed === true,
            missingCount: results.filter(r => r.missing).length,
            deferred: Boolean(last?.deferred || last?.queued), uncertain: last?.uncertain === true, reason: last?.reason || last?.item?.reason,
            items: results.map(r => r.item).filter(Boolean), backend: 'antigravity' };
        });
      }
      case 'followup.cancel': {
        return this.serializeAntigravityDelivery(async () => {
          if (meta) {
            if (this._antigravityAcpStarts?.get?.(threadId)?.id === args.id) throw new Error('这条消息已经开始发送，无法再从队列取消。');
            const queued = meta.queue?.find((entry) => entry.id === args.id);
            const delivery = meta.deliveries?.find((entry) => entry.id === args.id);
            const desktopQueued = meta.desktopQueued?.find((entry) => entry.id === args.id);
            if (['dispatching', 'started'].includes(delivery?.state)) throw new Error('这条消息已经开始发送，无法再从队列取消。');
            if (delivery?.queuedAtDesktop || desktopQueued) {
              const target = delivery || desktopQueued;
              const result = await this.runAntigravitySend(threadId, 'cancel_queued', target.text || '');
              if (!result.ok) {
                if (Array.isArray(result.queuedItems) && ['no_queue', 'queued_item_not_found'].includes(result.reason)) {
                  this.applyAntigravityWindowQueue(threadId, meta, result.queuedItems);
                  setTimeout(() => this.pollAntigravity().catch((error) => this.log(error)), 500).unref?.();
                }
                throw new Error(SEND_ERRORS[result.reason] || '无法从反重力等待队列删除这条消息，请在电脑上操作。');
              }
              if (delivery) {
                Object.assign(delivery, { state: 'cancelled', queuedAtDesktop: false, reason: null, stateVersion: Math.max(Date.now(), (delivery.stateVersion || 0) + 1) });
                this.releaseFollowupAttachments?.(delivery);
              } else {
                meta.desktopQueued = (meta.desktopQueued || []).filter((entry) => entry.id !== args.id);
              }
              if (Array.isArray(result.queuedItems)) this.applyAntigravityWindowQueue(threadId, meta, result.queuedItems);
              this.saveAntigravityThreads();
              this.emit('followup.cancelled', threadId, { id: args.id, threadId });
              return { cancelled: true, backend: 'antigravity' };
            }
            const before = { queue: meta.queue, deliveries: meta.deliveries };
            const cancelled = (entry) => ({ ...entry, state: 'cancelled', stateVersion: Math.max(Date.now(), (entry.stateVersion || 0) + 1) });
            meta.queue = (meta.queue || []).filter((entry) => entry.id !== args.id);
            meta.deliveries = (meta.deliveries || []).map((entry) => entry.id === args.id ? cancelled(entry) : entry);
            if (queued && !delivery) meta.deliveries.push(cancelled(queued));
            try { this.saveAntigravityThreads({ required: true }); } catch (error) { Object.assign(meta, before); throw error; }
            this.releaseFollowupAttachments?.(queued || delivery);
          }
          this.emit('followup.cancelled', threadId, { id: args.id, threadId });
          return { cancelled: true, backend: 'antigravity' };
        });
      }
      // The phone's waiting card (shared with Claude): answer Antigravity's question.
      case 'claude.desktop.answer': {
        const waiting = meta?.waiting;
        if (!waiting || waiting.kind !== 'question') throw new Error(SEND_ERRORS.no_question);
        if (args.requestId && waiting.requestId && args.requestId !== waiting.requestId) throw new Error(SEND_ERRORS.no_question);
        const answers = Array.isArray(args.answers) ? args.answers.map((answer) => ({
          labels: (Array.isArray(answer?.labels) ? answer.labels : []).map(String), other: String(answer?.other || '').trim(),
        })) : (args.choice ? [{ labels: [String(args.choice)], other: '' }] : []);
        if (!answers.length || answers.some((answer) => !answer.labels.length && !answer.other)) throw new Error(SEND_ERRORS.bad_answer);
        if (this.hasPendingAntigravityAcpQuestion?.(threadId) || waiting.source === 'antigravity-acp' || this.antigravityAcpOnlyThread?.(meta)) {
          const ok = this.answerAntigravityAcpQuestion(threadId, meta, args.requestId || waiting.requestId, answers);
          if (!ok) throw new Error(SEND_ERRORS.no_question);
          return { ok: true, answered: true, backend: 'antigravity' };
        }
        const result = await this.runAntigravitySend(threadId, 'answer', JSON.stringify({ answers }));
        if (!result.ok) throw new Error(SEND_ERRORS[result.reason] || `回答失败：${result.reason}`);
        setTimeout(() => this.pollAntigravity().catch((error) => this.log(error)), 1_500).unref?.();
        return { ok: true, answered: true, backend: 'antigravity' };
      }
      case 'turn.stop': {
        const acpOwnsActive = Boolean(
          this.antigravityAcpRunning?.has?.(threadId)
          || this.hasPendingAntigravityAcpApproval?.(threadId)
          || this.hasPendingAntigravityAcpQuestion?.(threadId),
        );
        if (acpOwnsActive || this.antigravityAcpOnlyThread?.(meta)) {
          const run = this.antigravityAcpRunning?.get?.(threadId);
          if (run) run.stopped = true;
          await this._antigravityAcpClient?.cancel(threadId).catch?.((error) => this.log?.(error));
          for (const [reqId, item] of this.antigravityAcpApprovals || []) {
            if (item.threadId === threadId) {
              this.antigravityAcpApprovals.delete(reqId);
              try { this._antigravityAcpClient?.respond(item.rpcId, { outcome: { outcome: 'cancelled' } }); } catch {}
              this.emit?.('approval.resolved', threadId, { rpcId: reqId, threadId });
            }
          }
          for (const [reqId, item] of this.antigravityAcpQuestions || []) {
            if (item.threadId === threadId) {
              this.antigravityAcpQuestions.delete(reqId);
              try {
                this._antigravityAcpClient?.respond(item.rpcId, item.parsed.elicitation ? { action: 'cancel' } : { outcome: { outcome: 'cancelled' } });
              } catch {}
              this.emit?.('antigravity.question', threadId, { threadId, cleared: true });
            }
          }
          const stoppedAt = Date.now();
          if (meta) {
            Object.assign(meta, { stoppedAt, lastAcpEndedAt: stoppedAt, sentAt: 0, running: false, waiting: null, waitingId: null, waitingApproval: false, notFullyIdle: false, summaryStatus: '', indexVersion: 0 });
            this.announceAntigravityStatus(threadId, meta);
            this.saveAntigravityThreads();
          }
          this.antigravityWorkbench()?.clearStream?.(threadId);
          return { stopped: true, backend: 'antigravity' };
        }
        const result = await this.runAntigravitySend(threadId, 'stop');
        if (!result.ok) throw new Error(SEND_ERRORS[result.reason] || `停止失败：${result.reason}`);
        if (meta) { Object.assign(meta, { stoppedAt: Date.now(), sentAt: 0, running: false, waiting: null, notFullyIdle: false, summaryStatus: '', indexVersion: 0 }); this.announceAntigravityStatus(threadId, meta); this.saveAntigravityThreads(); }
        setTimeout(() => this.pollAntigravity().catch((error) => this.log(error)), 1_500).unref?.();
        return { stopped: true, backend: 'antigravity' };
      }
      // Reading the model and permission means opening the conversation in
      // Antigravity's window, so that happens only when the phone asks for a
      // fresh read (its settings dialog); opening a conversation gets the last one.
      case 'settings.get':
      case 'thread.settings.read': {
        if (!meta) throw new Error('没有找到这个反重力对话');
        if (this.shouldUseAntigravityAcp?.(args, meta)) {
          const acp = this.ensureAntigravityAcp();
          const liveDesktop = this.inspectAntigravityDesktopLiveState?.(threadId, meta) || {};
          const desktopBusy = Boolean((meta.running && !this.antigravityAcpRunning?.has?.(threadId)) || liveDesktop.desktopBusy || liveDesktop.dirtyBlocked);
          if (!desktopBusy && (args.refresh || !acp.sessionConfigs.has(threadId))) {
            await this.attachAntigravityAcpSession(threadId, meta);
            this.scheduleAntigravityAcpIdleRelease?.();
          }
          const cfg = acp.sessionConfigs.get(threadId) || {};
          const shaped = agAcp.acpCatalogFromSession({
            configOptions: cfg.configOptions || acp.lastConfigOptions,
            models: cfg.models || acp.lastModels,
            modes: cfg.modes || acp.lastModes,
            permissionOverride: meta.acpPermissionOverride || '',
          });
          if (shaped.catalog) {
            this.saveAntigravityAcpCatalogCache?.({ catalog: shaped.catalog, permissionCatalog: shaped.permissionCatalog });
          }
          const resolvedSettings = (shaped.settings.model || shaped.settings.effort || shaped.settings.permissionMode)
            ? shaped.settings
            : (meta.acpSavedSettings || meta.settings || {});
          meta.settings = { ...resolvedSettings, at: Date.now() };
          if (resolvedSettings.model) meta.model = resolvedSettings.model.replace(/^antigravity\//i, '');
          this.saveAntigravityThreads();
          const settings = { model: resolvedSettings.model || '', effort: resolvedSettings.effort || '', permissionMode: resolvedSettings.permissionMode || '' };
          return { backend: 'antigravity', ...settings, settings, catalog: shaped.catalog || this.antigravityAcpCatalogCache?.catalog || null, permissionCatalog: shaped.permissionCatalog || this.antigravityAcpCatalogCache?.permissionCatalog || null, updatedAt: meta.settings.at };
        }
        if (args.refresh) {
          const read = await this.runAntigravitySend(threadId, 'settings');
          if (!read.ok) throw new Error(SEND_ERRORS[read.reason] || `读取反重力设置失败：${read.reason}`);
          const shaped = antigravityCatalog(read);
          if (!shaped.catalog) throw new Error('暂时无法读取反重力的可用模型，请重新打开模型设置。');
          this.saveAntigravityCatalogCache({ catalog: shaped.catalog, permissionCatalog: shaped.permissionCatalog });
          const nextDesktop = { ...shaped.settings, at: Date.now() };
          meta.desktopSettings = nextDesktop;
          meta.settings = nextDesktop;
          this.saveAntigravityThreads();
        }
        const cached = this.antigravityCatalogCache || {};
        const saved = meta.desktopSettings || antigravityDesktopSettingsFor(meta.settings, cached);
        const settings = { model: saved.model || '', effort: saved.effort || '', permissionMode: saved.permissionMode || '' };
        // The phone reads a command result's settings from its top level
        // (the thread.settings event nests them); give both.
        return { backend: 'antigravity', ...settings, settings, catalog: cached.catalog || null, permissionCatalog: cached.permissionCatalog || null, updatedAt: saved.at || 0 };
      }
      case 'settings.set': {
        if (!meta) throw new Error('没有找到这个反重力对话');
        const useAcp = Boolean(this.shouldUseAntigravityAcp?.(args, meta));
        const settings = args.settings || args;
        const key = String(settings.model || '').trim();
        const model = key.startsWith('antigravity/') ? key.slice('antigravity/'.length) : (useAcp ? key : '');
        const level = String(settings.effort || '').trim();
        const permission = String(settings.permissionMode || '').trim();
        if (useAcp) {
          const normalizedPermission = permission ? agAcp.normalizeAcpPermission(permission) : '';
          if (permission && !normalizedPermission) {
            throw new Error('反重力没有这个权限模式');
          }
          if (!model && !level && !normalizedPermission) throw new Error(SEND_ERRORS.bad_settings);
          const shaped = await this.applyAntigravityAcpSettings(threadId, meta, { model, effort: level, permissionMode: normalizedPermission });
          this.scheduleAntigravityAcpIdleRelease?.();
          const now = { model: shaped.settings.model, effort: shaped.settings.effort, permissionMode: shaped.settings.permissionMode };
          this.emit('thread.settings', threadId, { threadId, settings: now, updatedAt: meta.settings.at, source: 'antigravity-acp' });
          const permissionName = agAcp.ACP_PERMISSION_PRESETS.find((preset) => preset.value === now.permissionMode)?.name;
          const modelLabel = shaped.catalog?.groups?.[0]?.models?.find((m) => `antigravity/${m.id}` === now.model)?.name || now.model.replace(/^antigravity\//i, '');
          const label = [modelLabel && `${modelLabel}${now.effort ? ` ${agAcp.LEVEL_NAMES[now.effort] || now.effort}` : ''}`, permissionName].filter(Boolean).join(' · ');
          return { saved: true, backend: 'antigravity', ...now, reason: `反重力已切换，下一条消息起生效${label ? `：${label}` : ''}` };
        }
        if (permission && !PRESETS.some((preset) => preset.value === permission)) throw new Error('反重力没有这个权限模式');
        if (!model && !permission) throw new Error(SEND_ERRORS.bad_settings);
        const result = await this.runAntigravitySend(threadId, 'set', JSON.stringify({ ...(model ? { model, level } : {}), ...(permission ? { permission } : {}) }));
        if (!result.ok) throw new Error(SEND_ERRORS[result.reason] || `反重力设置失败：${result.reason}`);
        const known = this.antigravityCatalogCache?.catalog?.groups?.[0]?.models?.map((row) => ({ name: row.id, levels: row.reasoning?.efforts?.map((effort) => effort.id) })) || [];
        const current = antigravityModelOf(known, result.model);
        const nextDesktop = { model: current.model ? `antigravity/${current.model}` : '', effort: current.effort, permissionMode: result.permission || '', at: Date.now() };
        meta.desktopSettings = nextDesktop;
        meta.settings = nextDesktop;
        this.saveAntigravityThreads();
        const now = { model: meta.settings.model, effort: meta.settings.effort, permissionMode: meta.settings.permissionMode };
        this.emit('thread.settings', threadId, { threadId, settings: now, updatedAt: meta.settings.at, source: 'antigravity' });
        const permissionName = PRESETS.find((preset) => preset.value === now.permissionMode)?.name;
        const label = [current.model && `${current.model}${current.effort ? ` ${LEVEL_NAMES[current.effort] || current.effort}` : ''}`, permissionName].filter(Boolean).join(' · ');
        return { saved: true, backend: 'antigravity', ...now, reason: `反重力已切换，下一条消息起生效${label ? `：${label}` : ''}` };
      }
      default:
        if (/^(followup\.|thread\.(archive|compact|fork|rollback|resume)|approval)/.test(payload.action || '')) throw new Error(ANTIGRAVITY_ACTIONS_UNSUPPORTED);
        return { backend: 'antigravity', readOnly: true };
    }
  },
};

function install(Connector) { Object.assign(Connector.prototype, methods); }

module.exports = { install, methods, conversationFileStat, cleanDesktopCatalog, ANTIGRAVITY_ACTIONS_UNSUPPORTED, antigravityCatalog, antigravityModelOf, antigravityDesktopSettingsFor };
