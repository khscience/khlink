'use strict';

// One-shot check of which model actually answers this computer's Codex.
// It runs the official Codex CLI on a tiny read-only, ephemeral turn with
// the WebSocket / SSE trace logs on, and reads only the `model` field of the
// server's `response.created` / `response.completed` events. Raw log lines
// can contain the prompt and account metadata: they are scanned in memory,
// never stored, logged or relayed (user 2026-12-18).

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const readline = require('node:readline');
const { resolveCodexBinary } = require('./codex-client');

const PROMPT = 'Reply with exactly the single word: pong';
const TRACE = 'tungstenite::protocol=trace,tungstenite::protocol::frame=off,codex_api::sse::responses=trace';
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const EFFORT_ID = /^[a-z]{1,16}$/;
// Tools, MCP and web access are off: the probe only needs one text reply.
const LOCKDOWN = ['-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
  ...['shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks', 'multi_agent', 'image_generation'].flatMap(flag => ['-c', `features.${flag}=false`])];

// `{"type":"response.created","response":{…,"model":"gpt-…"}}` as logged by
// tungstenite (WebSocket) or codex_api (SSE). Escaped quotes inside strings
// never match `"model":"`, so prompt text cannot forge the field.
function servedModelFromLine(line) {
  const type = /"type":"response\.(created|completed)"/.exec(line || '');
  if (!type) return null;
  const model = /"model":"([^"\\]{1,80})"/.exec(line);
  return model ? { event: type[1], model: model[1] } : null;
}

function sameModel(requested, served) {
  if (!requested || !served) return false;
  if (requested === served) return true;
  // A dated snapshot of the same model (gpt-x-2026-12-01) is not a reroute.
  return served.startsWith(requested + '-') && /^-\d{4}/.test(served.slice(requested.length));
}

function verdictFor(requested, served) {
  if (!served.length) return 'unknown';
  const other = served.find(model => !sameModel(requested, model));
  if (!requested) return 'unknown';
  return other ? 'rerouted' : 'ok';
}

async function configuredModel(codexHome) {
  try {
    const text = await fs.readFile(path.join(codexHome, 'config.toml'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) break; // only the top-level setting
      const match = /^\s*model\s*=\s*"([^"]+)"/.exec(line);
      if (match) return match[1];
    }
  } catch {}
  return '';
}

function runProbe(binary, args, cwd, { onLine, timeoutMs, spawnImpl = spawn }) {
  return new Promise((resolve, reject) => {
    const shim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binary);
    const env = { ...process.env, RUST_LOG: TRACE, KHLINK_ROUTE_EXE: binary };
    const stdio = ['pipe', 'ignore', 'pipe'];
    // Only constant flags and validated model / effort ids reach the command line.
    const child = shim
      ? spawnImpl('cmd.exe', ['/d', '/v:off', '/s', '/c', '""%KHLINK_ROUTE_EXE%" ' + args.join(' ') + '"'], {
        cwd, env, windowsHide: true, windowsVerbatimArguments: true, stdio,
      })
      : spawnImpl(binary, args, { cwd, env, windowsHide: true, stdio });
    let tail = '';
    let timedOut = false;
    readline.createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', line => {
      onLine(line);
      // Keep a short tail of non-trace lines for the error message only.
      if (!/TRACE|"type":"/.test(line)) tail = (tail + '\n' + line).slice(-4000);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) {
        execFile('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 5000 }, () => child.kill());
      } else child.kill('SIGKILL');
    }, timeoutMs);
    child.stdin.on('error', () => {});
    child.once('error', error => { clearTimeout(timer); reject(new Error('无法启动本机 Codex：' + (error.code || '进程错误'))); });
    child.once('close', code => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error('检测超时，Codex 没有在规定时间内回复'));
      if (code === 0) return resolve();
      // Diagnostics can contain account metadata; only a category is relayed.
      if (/not logged in|unauthorized|sign in|authentication|401/i.test(tail)) return reject(new Error('请先在电脑上登录 Codex 再检测'));
      if (/quota|rate.limit|429|usage limit/i.test(tail)) return reject(new Error('Codex 当前额度或请求频率受限，请稍后再检测'));
      if (/unknown (variant|field)|unrecognized subcommand|unexpected argument/i.test(tail)) return reject(new Error('本机 Codex 版本或配置不兼容，无法检测'));
      if (/model.*(not supported|not found|does not exist)|unsupported model/i.test(tail)) return reject(new Error('这个账号不能使用该模型'));
      reject(new Error('Codex 没有完成检测，请检查电脑上的网络和登录后重试'));
    });
    child.stdin.end(PROMPT, 'utf8');
  });
}

async function checkModelRoute({ codexBin, model = '', effort = '', codexHome = path.join(os.homedir(), '.codex'),
  timeoutMs = 180_000, spawnImpl, listMcpServers = null, now = () => Date.now() } = {}) {
  const binary = resolveCodexBinary(codexBin);
  if (!binary) throw new Error('请先在电脑上安装并登录 Codex');
  model = String(model || '').trim();
  effort = String(effort || '').trim().toLowerCase();
  if (model && !MODEL_ID.test(model)) throw new Error('模型名称不正确');
  if (effort && !EFFORT_ID.test(effort)) throw new Error('推理强度不正确');
  const requested = model || await configuredModel(codexHome);
  const startedAt = now();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'khlink-route-'));
  try {
    const settings = [...LOCKDOWN];
    if (model) settings.push('-c', `model="${model}"`);
    if (effort) settings.push('-c', `model_reasoning_effort="${effort}"`);
    if (listMcpServers) {
      const servers = await listMcpServers(binary, settings, dir, 10_000).catch(() => []);
      for (const server of servers) if (server.enabled) settings.push('-c', `mcp_servers.${server.name}.enabled=false`);
    }
    const served = [];
    const events = { created: 0, completed: 0 };
    await runProbe(binary, ['exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', ...settings, '-'], dir, {
      timeoutMs, spawnImpl,
      onLine(line) {
        const hit = servedModelFromLine(line);
        if (!hit) return;
        events[hit.event] += 1;
        if (!served.includes(hit.model)) served.push(hit.model);
      },
    });
    const verdict = verdictFor(requested, served);
    return {
      requested, effort: effort || null, served, events, verdict,
      // The model a reroute went to, else the one that answered.
      servedModel: served.find(m => !sameModel(requested, m)) || served[0] || null,
      note: verdict === 'unknown' ? (served.length ? '没有读到请求的模型名称' : '没有读到服务器返回的模型名称（API Key 登录或自定义服务地址时读不到）') : null,
      checkedAt: now(), durationMs: now() - startedAt,
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

// Official per-turn notices from the app-server: a declared reroute, or a
// safety buffer that hands the turn to a faster model.
const REROUTE_REASONS = { highRiskCyberActivity: '涉及高风险网络安全内容' };

function routeNoticeFromNotification(method, params = {}) {
  if (method === 'model/rerouted') {
    const from = String(params.fromModel || ''), to = String(params.toModel || '');
    if (!from || !to || from === to) return null;
    return { kind: 'rerouted', fromModel: from, toModel: to, reason: String(params.reason || ''),
      reasonLabel: REROUTE_REASONS[params.reason] || 'Codex 服务端改道' };
  }
  if (method === 'model/safetyBuffering/updated') {
    const from = String(params.model || ''), to = typeof params.fasterModel === 'string' ? params.fasterModel : '';
    if (!to || to === from) return null;
    return { kind: 'buffering', fromModel: from, toModel: to,
      reason: (Array.isArray(params.reasons) ? params.reasons : []).map(String).slice(0, 4).join(','), reasonLabel: '安全缓冲期间改用更快的模型' };
  }
  return null;
}

// The same facts as written to the rollout (event_msg), so turns run in the
// Codex window get the notice too, when Codex records it there.
function routeNoticeFromRollout(payload = {}) {
  const type = String(payload.type || '');
  if (type === 'model_reroute') {
    const reason = String(payload.reason || '');
    return routeNoticeFromNotification('model/rerouted', {
      fromModel: payload.from_model ?? payload.fromModel, toModel: payload.to_model ?? payload.toModel,
      reason: /high[_-]?risk[_-]?cyber/i.test(reason) ? 'highRiskCyberActivity' : reason,
    });
  }
  if (type === 'safety_buffering') {
    return routeNoticeFromNotification('model/safetyBuffering/updated', {
      model: payload.model, fasterModel: payload.faster_model ?? payload.fasterModel, reasons: payload.reasons,
    });
  }
  return null;
}

function routeNoticeText(notice) {
  if (!notice) return '';
  return notice.kind === 'buffering'
    ? `本轮改用 ${notice.toModel} 回答（${notice.reasonLabel}，原为 ${notice.fromModel || '所选模型'}）`
    : `本轮由 ${notice.fromModel} 改为 ${notice.toModel} 回答（${notice.reasonLabel}）`;
}

module.exports = { checkModelRoute, servedModelFromLine, verdictFor, sameModel, configuredModel,
  routeNoticeFromNotification, routeNoticeFromRollout, routeNoticeText };
