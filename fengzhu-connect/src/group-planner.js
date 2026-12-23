'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const readline = require('node:readline');
const { resolveCodexBinary } = require('./codex-client');

const MODES = ['teamwork', 'supervisor'];
const text = { type: 'string' };
const list = items => ({ type: 'array', items });
const object = properties => ({ type: 'object', required: Object.keys(properties), additionalProperties: false, properties });

function groupPlanSchema(agents) {
  return object({
    name: text, mode: { type: 'string', enum: MODES }, goal: text, brief: text,
    decisions: list(text), supervisor: text, pipeline: list(text),
    members: list(object({ name: text, role: text, agent: { type: 'string', enum: agents }, note: text, scope: text, task: text })),
  });
}

function promptFor(requirement, agents) {
  return [
    '你是 khLink 的协作群规划员。根据下面的需求设计真正有用的团队，并按指定 JSON 结构回复。不要执行任务或使用工具。',
    '给出简短群名、目标、共同简报、可检验的交付标准和分工。用用户的语言。每位成员用 name 指定唯一名称（如小白、小张），用 role 指定角色（如实现工程师）。角色可以相同，名称和角色各不超过 24 个字。',
    'members 为 1 至 8 位新成员，优先遵循用户指定的成员数量和可用智能体。无明确数量按工作量安排，一般 2 至 4 位。',
    '仅可选这些本机智能体：' + agents.join('、') + '。用户未指定智能体时，同一智能体可以担任多个角色。',
    '每位成员的 note 写职责，scope 写工作范围，task 写给成员的第一条可执行指示；如果用户要求先待命，就写待命及等待何种指示。',
    '名称、约定、职责和任务要反映此项目。只在有必要时提及项目内的相对路径，不生成系统路径、权限设置或已有会话编号。',
    'mode 只能选择 teamwork 并行协作或 supervisor 主管派活。主管模式用 supervisor 指定一位成员的 name。pipeline 留空。',
    '原始需求如下：', requirement,
  ].join('\n');
}

function runCodex(binary, args, cwd, { prompt = '', onLine, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const shim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binary);
    // A Windows npm shim gets its path from an environment variable. Only
    // constant flags and validated ASCII server names reach its command line.
    const stdio = ['pipe', onLine ? 'pipe' : 'ignore', 'pipe'];
    const child = shim
      ? spawn('cmd.exe', ['/d','/v:off','/s','/c', '""%KHLINK_PLAN_EXE%" ' + args.join(' ') + '"'], {
        cwd, env: { ...process.env, KHLINK_PLAN_EXE: binary }, windowsHide: true,
        windowsVerbatimArguments: true, stdio,
      })
      : spawn(binary, args, { cwd, windowsHide: true, stdio });
    if (onLine) readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', onLine);
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) {
        execFile('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 5000 }, () => child.kill());
      } else child.kill('SIGKILL');
    }, timeoutMs);
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-12_000); });
    child.stdin.on('error', () => {}); // An early exit is reported with the process status.
    child.once('error', error => { clearTimeout(timer); reject(new Error('无法启动本机 Codex：' + (error.code || '进程错误'))); });
    child.once('close', code => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error('Codex 生成方案超时，请稍后重试'));
      if (code === 0) return resolve();
      // CLI diagnostics can contain account metadata or prompt text; do not relay them to a phone.
      if (/not logged in|unauthorized|sign in|authentication|401/i.test(stderr)) return reject(new Error('请先在电脑上登录 Codex，再生成方案'));
      if (/quota|rate.limit|429/i.test(stderr)) return reject(new Error('Codex 当前额度或请求频率受限，请稍后重试'));
      if (/unknown (variant|field)|unrecognized subcommand|unexpected argument/i.test(stderr)) return reject(new Error('本机 Codex 版本或配置不兼容，请检查电脑上的 Codex 后重试'));
      reject(new Error('Codex 未能生成方案，请检查电脑上的模型连接后重试'));
    });
    child.stdin.end(prompt, 'utf8');
  });
}

async function listMcpServers(binary, args, dir, timeoutMs) {
  const servers = [];
  let understood = true, empty = false;
  await runCodex(binary, ['mcp','list', ...args], dir, { timeoutMs, onLine(line) {
    const row = line.trim();
    if (!row || /^Name\s+(Command|Url)\s/.test(row)) return;
    if (row.startsWith('No MCP servers configured')) { empty = true; return; }
    // Parse the CLI's masked table, keeping only the name and the status.
    // The JSON listing includes connection parameters that we do not need.
    const match = /^([A-Za-z0-9_-]{1,64})\s+.+\s+(enabled|disabled)\s+\S/.exec(row);
    if (!match || servers.length >= 64) understood = false;
    else servers.push({ name: match[1], enabled: match[2] === 'enabled' });
  } });
  if (!understood || (!empty && !servers.length)) throw new Error('无法确认本机 Codex 的 MCP 状态，未开始生成方案');
  return servers;
}

async function generateGroupPlan({ requirement, agents, codexBin }) {
  const binary = resolveCodexBinary(codexBin);
  if (!binary) throw new Error('请先在电脑上安装并登录 Codex，以使用 AI 建群');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'khlink-plan-'));
  try {
    await fs.writeFile(path.join(dir, 'plan-schema.json'), JSON.stringify(groupPlanSchema(agents)), { mode: 0o600 });
    const settings = ['-c','approval_policy="never"', '-c','web_search="disabled"',
      ...['shell_tool','unified_exec','apps','plugins','hooks','multi_agent','image_generation'].flatMap(flag => ['-c', 'features.' + flag + '=false'])];
    const deadline = Date.now() + 180_000;
    const servers = await listMcpServers(binary, settings, dir, 10_000);
    if (servers.some(s => s.enabled)) {
      for (const server of servers) settings.push('-c', 'mcp_servers.' + server.name + '.enabled=false');
      const effective = await listMcpServers(binary, settings, dir, 10_000);
      if (effective.some(s => s.enabled)) throw new Error('本机 Codex 仍启用了 MCP，未开始生成方案');
    }
    const args = ['exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', ...settings,
      '--output-schema', 'plan-schema.json', '--output-last-message', 'answer.json', '-'];
    await runCodex(binary, args, dir, { prompt: promptFor(requirement, agents), timeoutMs: deadline - Date.now() });
    const output = path.join(dir, 'answer.json');
    const stat = await fs.stat(output).catch(() => null);
    if (!stat || stat.size > 65536 || !stat.size) throw new Error('Codex 没有返回有效方案，请重新生成');
    try { return JSON.parse(await fs.readFile(output, 'utf8')); }
    catch { throw new Error('Codex 返回的方案格式不完整，请重新生成'); }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

module.exports = { generateGroupPlan, listMcpServers };

