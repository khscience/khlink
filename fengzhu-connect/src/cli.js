#!/usr/bin/env node
// First, before any module keeps a reference to fs/child_process functions.
require('./sync-probe').installSyncProbe();
const os = require('node:os');
// Task Scheduler starts us below normal priority. With the PC busy (a render
// using every core) the connector then got no CPU for 25 minutes and the
// phone lost it. Normal priority for this process and what it starts.
try { os.setPriority(os.constants.priority.PRIORITY_NORMAL); } catch { /* not allowed: keep going */ }
const crypto = require('node:crypto');
// The Windows resolver can return the local test-network address before the
// reachable IPv4 route. Prefer IPv4 for the relay so a connector restart does
// not look like a long offline period when the first fetch times out.
require('node:dns').setDefaultResultOrder('ipv4first');
const { loadConfig, saveConfig, file, DEFAULT_SERVER_URL } = require('./config');
const { BridgeApi } = require('./api');
const { Connector } = require('./connector');
const { ready } = require('./crypto');
const { findCodexBinary } = require('./codex-client');
const { installMcp } = require('./mcp-install');
const { installFileLog, cleanStaleTemps } = require('./file-log');
const path = require('node:path');
const CONNECTOR_VERSION = require('../package.json').version;

function arg(name, fallback = null) { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; }

async function main() {
  const command = process.argv[2] || 'start';
  // The process Task Scheduler started only supervises; the connector runs as
  // its child so that it can be swapped without ending the task (see supervisor.js).
  const { runSupervised, WORKER_ENV } = require('./supervisor');
  if (command === 'start' && !process.env[WORKER_ENV] && !process.argv.includes('--no-supervisor')) {
    installFileLog(path.join(path.dirname(file), 'logs'));
    runSupervised({ dataDir: path.dirname(file), argv: process.argv.slice(1), log: (line) => console.log(`[fengzhu-connect] ${line}`) });
    return;
  }
  // A start that stalls (seen once under Task Scheduler: no output at all and
  // the process idle) keeps the task "Running", and with IgnoreNew no later
  // trigger or restart-on-failure starts another one: the computer stays
  // offline until someone steps in. Give up instead, so the task starts afresh.
  const startupWatchdog = command === 'start' ? setTimeout(() => {
    console.error('[fengzhu-connect] start did not finish within 3 minutes; exiting so a fresh one is started');
    process.exit(1);
  }, 180_000) : null;
  // Used by scripts/khlink-macos.sh update: fetch, verify and unpack a newer
  // connector; the script swaps it in and restarts. Prints one JSON line.
  // With --mac-app <khLink.app>: the same for the macOS menu bar app.
  if (command === 'update-stage' && arg('mac-app')) {
    const { stageMacApp } = require('./self-update');
    const result = await stageMacApp({ appPath: path.resolve(arg('mac-app')), workDir: path.resolve(arg('work', path.join(path.dirname(file), 'update'))) });
    console.log(JSON.stringify(result));
    return;
  }
  if (command === 'update-stage') {
    const { stageUpdate } = require('./self-update');
    const appDir = path.resolve(arg('app', path.join(__dirname, '..')));
    const result = await stageUpdate({ appDir, workDir: path.resolve(arg('work', path.join(appDir, '..', 'update'))),
      statusFile: path.join(path.dirname(file), 'status.json'), force: process.argv.includes('--force') });
    console.log(JSON.stringify(result));
    return;
  }
  await ready();
  if (command === 'setup') {
    const password = process.env.FENGZHU_BRIDGE_PASSWORD;
    if (!password || password.length < 16) throw new Error('Set FENGZHU_BRIDGE_PASSWORD to a passphrase of at least 16 characters for setup');
    const serverUrl = arg('server', DEFAULT_SERVER_URL);
    if (!serverUrl) throw new Error('Pass --server <relay URL> for setup');
    const config = saveConfig({ serverUrl, deviceId: crypto.randomUUID(),
      deviceName: arg('name', os.hostname()), workspace: arg('workspace', process.env.USERPROFILE || os.homedir()), codexBin: arg('codex-bin'), accountKey: '' });
    await new BridgeApi(config).setup(password); console.log(`Configured ${file}`); return;
  }
  // Account login without the desktop app (macOS/Linux): browser OAuth, shared
  // account key from a running computer, then this computer's connector config.
  if (command === 'login') {
    const { loginAccount } = require('./account-login');
    const { protect, unprotect } = require('./config');
    const noBrowser = process.argv.includes('--no-browser');
    const openUrl = noBrowser ? null : (url) => {
      const { spawn } = require('node:child_process');
      const opener = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['explorer.exe', [url]] : ['xdg-open', [url]];
      spawn(opener[0], opener[1], { detached: true, stdio: 'ignore' }).unref();
    };
    let previous = null; try { previous = JSON.parse(require('node:fs').readFileSync(file, 'utf8')); } catch { /* first login */ }
    const result = await loginAccount({
      serverUrl: arg('server', DEFAULT_SERVER_URL), deviceName: arg('name', os.hostname()),
      workspace: arg('workspace', previous?.workspace || os.homedir()), codexBin: arg('codex-bin', previous?.codexBin || null),
      clientVersion: CONNECTOR_VERSION, protect, unprotect, saveConfig, dataDir: path.dirname(file), openUrl,
      // The khLink app on a Mac uses the account session for its window (account, pairing, devices).
      saveSession: process.platform === 'darwin' ? ({ session, profile }) => require('./desktop-session').saveLoginSession({
        dataDir: path.dirname(file), protect, unprotect, serverUrl: arg('server', DEFAULT_SERVER_URL), session, profile,
      }) : null,
    });
    console.log(`khLink 连接器已配置：${result.configFile}`);
    return;
  }
  // For the khLink window on a Mac: one JSON line per call.
  if (command === 'desktop') {
    const { protect, unprotect } = require('./config');
    const sub = process.argv[3];
    let args = {}; try { args = JSON.parse(process.argv[4] || '{}'); } catch { /* none */ }
    let out;
    try {
      let value;
      if (sub === 'update_check') {
        const { fetchManifest, newer } = require('./self-update');
        const m = await fetchManifest({ key: 'macApp' });
        const c = m.windowsConnector || {}, a = m.macApp || {};
        value = {
          connector: { installed: CONNECTOR_VERSION, latest: c.version || null, available: Boolean(c.version && newer(c.version, CONNECTOR_VERSION)), notes: c.notes || '' },
          app: { installed: args.app || null, latest: a.version || null, available: Boolean(a.version && args.app && newer(a.version, args.app)), notes: a.notes || '' },
        };
      } else {
        value = await require('./desktop-session').runDesktopCommand(sub, args, {
          dataDir: path.dirname(file), protect, unprotect, serverUrl: DEFAULT_SERVER_URL,
        });
      }
      out = { ok: true, value };
    } catch (error) { out = { ok: false, error: String(error?.message || error) }; }
    process.stdout.write(`${JSON.stringify(out)}\n`);
    return;
  }
  const config = loadConfig();
  if (command === 'mcp-install') {
    console.log(JSON.stringify(installMcp(config), null, 2)); return;
  }
  if (command === 'enroll-envelope') {
    const password = process.env.FENGZHU_BRIDGE_PASSWORD;
    if (!password || password.length < 16) throw new Error('Set FENGZHU_BRIDGE_PASSWORD for enrollment');
    await new BridgeApi(config).setup(password); console.log('Account key envelope enrolled'); return;
  }
  if (command === 'doctor') {
    const response = await fetch(`${config.serverUrl}/healthz`); console.log(JSON.stringify({ config: file, codex: findCodexBinary(config.codexBin), server: response.status }, null, 2)); return;
  }
  if (process.argv.includes('--codex-host')) config.useCodexHost = true;
  const dataDir = path.dirname(config.configFile || file);
  installFileLog(path.join(dataDir, 'logs'));
  cleanStaleTemps(dataDir);
  console.log(`[fengzhu-connect] starting v${CONNECTOR_VERSION} pid=${process.pid} node=${process.version} codexHost=${!!config.useCodexHost}`);
  // Node 22 terminates the process on an unhandled rejection. A stray async
  // failure in a timer must not silently take the connector offline, so log it
  // and keep running. A synchronous uncaught exception leaves state unknown:
  // log it and exit non-zero so the scheduled task restarts a clean process.
  process.on('unhandledRejection', (reason) => { console.error('[fengzhu-connect] unhandled rejection:', reason?.stack || reason); });
  process.on('uncaughtException', (error) => { console.error('[fengzhu-connect] uncaught exception, exiting:', error?.stack || error); process.exit(1); });
  process.on('exit', (code) => { console.log(`[fengzhu-connect] exit code=${code}`); });
  const connector = new Connector(config);
  let shuttingDown = false;
  const requestShutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const result = await connector.shutdown({ requireIdle: true });
    if (!result.ok) {
      console.error(`[fengzhu-connect] safe stop refused: ${result.activeThreads?.length || 0} active task(s)`);
      shuttingDown = false;
      return;
    }
    process.exitCode = 0;
    // Stopped is stopped: a leftover timer or child handle must not keep a
    // "draining" connector on the relay next to its replacement.
    setTimeout(() => process.exit(0), 500).unref();
  };
  // The supervisor is gone (killed, or it crashed): nobody will restart or stop
  // this connector any more, and launchd / Task Scheduler start a new one.
  // Leave instead of staying on as a second copy of this computer.
  if (process.env[WORKER_ENV] && process.send) {
    process.on('disconnect', () => {
      console.error('[fengzhu-connect] supervisor gone; stopping this connector');
      setTimeout(() => process.exit(0), 20_000).unref();
      connector.shutdown({ requireIdle: false }).catch((error) => console.error(error?.stack || error)).finally(() => process.exit(0));
    });
  }
  // Asked by the supervisor to make way for a new connector: save and leave,
  // leaving the Codex host (and any turn it runs) for the next one.
  process.on('message', (message) => {
    // The supervisor was stopped (launchd's SIGTERM on a Mac): stop now, even
    // with tasks running, so the relay hears "offline" instead of a kill.
    if (message?.type === 'stop') {
      console.log(`[fengzhu-connect] ${message.signal || 'stop'} from the supervisor: stopping`);
      setTimeout(() => process.exit(0), 10_000).unref();
      connector.shutdown({ requireIdle: false }).catch((error) => console.error(error?.stack || error)).finally(() => process.exit(0));
      return;
    }
    if (message?.type !== 'reload') return;
    console.log('[fengzhu-connect] reload: handing over to a new connector; the Codex host stays');
    connector.prepareReload().catch((error) => console.error(error?.stack || error)).finally(() => process.exit(0));
  });
  process.on('SIGINT', () => { requestShutdown().catch((error) => { console.error(error.stack || error); shuttingDown = false; }); });
  process.on('SIGTERM', () => { requestShutdown().catch((error) => { console.error(error.stack || error); shuttingDown = false; }); });
  await connector.start(); clearTimeout(startupWatchdog); console.log(`Fengzhu connector online as ${config.deviceName}`);
}
main().catch((error) => {
  // A second scheduled/manual launch is expected after the single-instance
  // guard. Keep it quiet and successful so the scheduler does not retry-loop;
  // real startup failures remain non-zero and visible.
  console.error(`[fengzhu-connect] ${error?.message || error}`);
  process.exitCode = error?.code === 'EALREADY' ? 0 : 1;
  // Exit for real: a half-started connector (Codex host child, timers) would
  // otherwise linger without a relay connection, and the scheduled task would
  // keep reporting it as running and never start a replacement.
  if (process.argv[2] === undefined || process.argv[2] === 'start') process.exit(process.exitCode);
});
