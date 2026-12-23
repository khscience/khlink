'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { ANTIGRAVITY_ACP_MIN_VERSION, parseAgyVersion, readAgyUsage, supportsOpenAcpModels } = require('./antigravity-acp');

const run = promisify(execFile);
const CHECK_TTL = 30_000;
const SIGN_IN_TIMEOUT = 5 * 60_000;

async function readCliVersion(executablePath) {
  const { stdout } = await run(executablePath, ['--version'], { windowsHide: true, timeout: 3000 });
  return stdout;
}

async function openSignIn(executablePath) {
  if (process.platform === 'win32') {
    const cmd = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
    // START opens a separate console, allowing the official CLI to prompt interactively.
    // The command is constant. Its executable is passed as a quoted environment value.
    const child = spawn(cmd, ['/d', '/v:off', '/s', '/c', '"start "" /wait "%KHLINK_AGY_SIGN_IN_EXE%" acp --login"'], {
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: 'ignore',
      env: { ...process.env, KHLINK_AGY_SIGN_IN_EXE: executablePath },
    });
    const completion = new Promise(resolve => {
      child.once('exit', () => resolve('closed'));
      child.once('error', () => resolve('closed'));
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
    return { completion };
  }
  if (process.platform !== 'darwin') throw new Error('当前系统暂不支持从设置打开反重力登录');

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-agy-login-'));
  const script = path.join(directory, 'Antigravity Sign In.command');
  const finished = path.join(directory, 'finished');
  const quoted = "'" + executablePath.replaceAll("'", "'\\''") + "'";
  try {
    fs.writeFileSync(script, [
      '#!/bin/sh',
      'finished="${0%/*}/finished"',
      'trap \'touch "$finished"\' EXIT',
      'trap \'exit 130\' HUP INT TERM',
      'cd "$HOME" || exit 1',
      quoted + ' acp --login',
      '',
    ].join('\n'), { mode: 0o700, flag: 'wx' });
    await run('/usr/bin/open', ['-a', 'Terminal', script], { timeout: 5000 });
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  return { completion: waitForTerminal(finished, directory) };
}

async function waitForTerminal(finished, directory) {
  try {
    const until = Date.now() + SIGN_IN_TIMEOUT;
    while (Date.now() < until) {
      if (fs.existsSync(finished)) return 'closed';
      await delay(1000, undefined, { ref: false });
    }
    return 'timed-out';
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

class AntigravitySignIn {
  constructor(resolveBinary, { checkUsage = readAgyUsage, readVersion = readCliVersion, launch = openSignIn } = {}) {
    this.resolveBinary = resolveBinary;
    this.checkUsage = checkUsage;
    this.readVersion = readVersion;
    this.launch = launch;
    this.attempt = null;
  }

  async status(refresh = false) {
    const binary = this.resolveBinary();
    if (!binary) return { state: 'missing' };
    const wasWaiting = this.attempt?.path === binary.path && this.attempt.state === 'waiting';
    const value = await this.checkStatus(binary, refresh);
    const attempt = this.attempt;
    if (attempt?.path !== binary.path || ['ready', 'outdated'].includes(value.state) || Date.now() - attempt.finishedAt > SIGN_IN_TIMEOUT) return value;
    // If the login closed while this read was in flight, the next check needs a fresh result.
    return { ...value, signIn: wasWaiting ? 'waiting' : attempt.state };
  }

  async installedVersion(binary) {
    try {
      const version = parseAgyVersion(await this.readVersion(binary.path))?.join('.');
      if (version && !supportsOpenAcpModels(version)) {
        return { state: 'outdated', version, minimumVersion: ANTIGRAVITY_ACP_MIN_VERSION };
      }
    } catch {
      // Older distributions may omit --version even though ACP is available.
    }
    return null;
  }

  checkStatus(binary, refresh) {
    if (this.checking?.path === binary.path) return this.checking.result;
    if (!refresh && this.checked?.path === binary.path && Date.now() - this.checked.at < CHECK_TTL) {
      return this.checked.value;
    }
    const check = { path: binary.path };
    this.checking = check;
    check.result = (async () => {
      let value = await this.installedVersion(binary);
      if (!value) {
        const result = await this.checkUsage({ executablePath: binary.path, timeoutMs: 15_000 });
        const state = result.ok ? 'ready' : result.reason === 'agy_auth_required' ? 'signed-out' : 'unavailable';
        value = { state };
      }
      if (this.checking === check) this.checked = { path: binary.path, at: Date.now(), value };
      return value;
    })().catch(() => ({ state: 'unavailable' })).finally(() => {
      if (this.checking === check) this.checking = null;
    });
    return check.result;
  }

  async start() {
    const binary = this.resolveBinary();
    if (!binary) return { state: 'missing' };
    if (this.attempt?.state === 'waiting') {
      return this.attempt.started;
    }
    const attempt = { path: binary.path, state: 'waiting' };
    this.attempt = attempt;
    attempt.started = (async () => {
      const outdated = await this.installedVersion(binary);
      if (outdated) {
        if (this.attempt === attempt) this.attempt = null;
        return outdated;
      }
      const { completion } = await this.launch(binary.path);
      this.checked = null;
      this.checking = null;
      this.watchCompletion(attempt, completion);
      return { state: 'started' };
    })().catch(() => {
      if (this.attempt === attempt) this.attempt = null;
      throw new Error('无法打开反重力登录窗口，请重试');
    });
    return attempt.started;
  }

  watchCompletion(attempt, completion) {
    const timer = setTimeout(() => finish('timed-out'), SIGN_IN_TIMEOUT);
    timer.unref();
    const finish = state => {
      clearTimeout(timer);
      if (this.attempt !== attempt || attempt.state !== 'waiting') return;
      attempt.state = state;
      attempt.finishedAt = Date.now();
      this.checked = null;
      this.checking = null;
    };
    completion.then(finish, () => finish('closed'));
  }
}

module.exports = { AntigravitySignIn };
