'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DesktopAdapter } = require('../src/desktop-adapter');
const { ScreenMonitor } = require('../src/screen-monitor');

function fakeSocket(handler) {
  const sock = new EventEmitter();
  sock.writable = true;
  sock.setEncoding = () => {};
  sock.destroy = () => {
    sock.writable = false;
    sock.emit('close');
  };
  sock.write = (chunk) => {
    const lines = String(chunk).split('\n').filter(Boolean);
    for (const line of lines) {
      const env = JSON.parse(line);
      handler(env, (reply) => sock.emit('data', `${JSON.stringify(reply)}\n`));
    }
    return true;
  };
  queueMicrotask(() => sock.emit('connect'));
  return sock;
}

test('DesktopAdapter on darwin communicates over helper Unix socket and propagates ax_permission_required', async () => {
  const seen = [];
  const adapter = new DesktopAdapter({
    platform: 'darwin',
    desktopAdapterSocket: '/tmp/mock-khlink-helper.sock',
    desktopAdapterConnect: () => fakeSocket((env, send) => {
      seen.push(env.request.action);
      if (env.request.action === 'agent_presence') {
        send({
          id: env.id,
          response: {
            ok: true,
            code: 'presence',
            message: 'ok',
            delivery: 'not_sent',
            axTrusted: false,
            agentPresence: { codex: true, claude: false, antigravity: false, codexProfileIsolation: false },
          },
        });
      } else if (env.request.action === 'probe') {
        send({
          id: env.id,
          response: {
            ok: false,
            code: 'ax_permission_required',
            message: '需要在 macOS 辅助功能中允许 khLink Helper',
            delivery: 'not_sent',
            axTrusted: false,
          },
        });
      }
    }),
  });

  const presence = await adapter.agentPresence();
  assert.equal(presence.agentPresence.codex, true);
  assert.equal(presence.axTrusted, false);

  await assert.rejects(
    () => adapter.probe('thread-1', 'Test Thread'),
    (err) => err.code === 'ax_permission_required' && err.delivery === 'not_sent',
  );
  assert.deepEqual(seen, ['agent_presence', 'probe']);
  adapter.child?.kill();
});

test('DesktopAdapter on darwin reports desktop_not_ready when helper is absent', async () => {
  const adapter = new DesktopAdapter({
    platform: 'darwin',
    desktopAdapterSocket: null,
    desktopAdapterBin: path.join(os.tmpdir(), `missing-khlink-helper-${Date.now()}`),
  });
  await assert.rejects(
    () => adapter.probe('thread-1', 'Test'),
    (err) => err.code === 'desktop_not_ready' && err.delivery === 'not_sent',
  );
});

test('ScreenMonitor on darwin spawns khLinkHelper --screen-monitor and handles lock/wake state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-mac-screen-'));
  const spawned = [];
  const written = [];
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.stdin = new EventEmitter();
  child.stdin.write = (line) => {
    written.push(line);
    const keepAwake = String(line).trim() === '1';
    child.stdout.emit('data', `${JSON.stringify({ locked: false, wakeActive: keepAwake, wakeError: false })}\n`);
    return true;
  };
  child.stdin.end = () => child.emit('exit', 0);
  child.kill = () => child.emit('exit', 0);

  try {
    const mon = new ScreenMonitor(dir, {
      platform: 'darwin',
      helperBin: '/mock/khLinkHelper.app/Contents/MacOS/khLinkHelper',
      spawnFn: (exe, args) => {
        spawned.push({ exe, args });
        return child;
      },
    });
    assert.equal(mon.supported, true);
    mon.start();
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].exe, '/mock/khLinkHelper.app/Contents/MacOS/khLinkHelper');
    assert.deepEqual(spawned[0].args, ['--screen-monitor']);
    assert.equal(mon.snapshot().locked, false);
    assert.equal(mon.snapshot().wakeActive, false);

    mon.setEnabled(true);
    assert.equal(mon.snapshot().keepAwake, true);
    assert.equal(mon.snapshot().wakeActive, true);
    assert.ok(written.includes('1\n'));
    mon.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DesktopAdapter on darwin forwards settings, dispatch mode, approval observation, and marker-tagged cancel/steer', async () => {
  const requests = [];
  const adapter = new DesktopAdapter({
    platform: 'darwin',
    desktopAdapterSocket: '/tmp/mock-khlink-helper-full.sock',
    desktopAdapterConnect: () => fakeSocket((env, send) => {
      requests.push(env.request);
      const action = env.request.action;
      if (action === 'list_queued') {
        send({
          id: env.id,
          response: {
            ok: true,
            code: 'queued_listed',
            message: 'ok',
            delivery: 'not_sent',
            activeTitle: '帮我建个文件',
            reason: 'desktop_approval_pending',
            effectiveCollaborationMode: 'plan',
            items: [{ text: '排队任务', order: 0 }],
          },
        });
      } else if (action === 'settings') {
        send({
          id: env.id,
          response: {
            ok: true,
            code: 'settings_updated',
            message: 'ok',
            delivery: 'not_sent',
            effectiveCollaborationMode: 'default',
            desiredCollaborationMode: 'default',
            modeSyncState: 'applied',
          },
        });
      } else if (action === 'dispatch') {
        send({ id: env.id, phase: 'write' });
        send({ id: env.id, response: { ok: true, code: 'steer_accepted', message: 'ok', delivery: 'sent' } });
      } else {
        send({ id: env.id, response: { ok: true, code: `${action}_ok`, message: 'ok', delivery: 'sent' } });
      }
    }),
  });

  const queued = await adapter.listQueued([{ title: '帮我建个文件' }]);
  assert.equal(queued.activeTitle, '帮我建个文件');
  assert.equal(queued.reason, 'desktop_approval_pending');
  assert.equal(queued.effectiveCollaborationMode, 'plan');

  const settingsRes = await adapter.settings({
    threadId: 't1',
    title: '帮我建个文件',
    model: 'gpt-5.6-sol',
    effort: 'high',
    serviceTier: 'priority',
    permissionMode: 'auto',
    collaborationMode: 'default',
  });
  assert.equal(settingsRes.modeSyncState, 'applied');

  const steerRes = await adapter.dispatch({
    requestId: 'req-1',
    threadId: 't1',
    title: '帮我建个文件',
    mode: 'steer',
    text: '立即调整',
    attachments: [],
  });
  assert.equal(steerRes.code, 'steer_accepted');

  await adapter.cancel({ requestId: 'req-2', threadId: 't1', title: '帮我建个文件', text: '排队任务', queueTransport: 'codex' });
  await adapter.steer({ requestId: 'req-3', threadId: 't1', title: '帮我建个文件', text: '排队任务', queueTransport: 'codex' });

  assert.deepEqual(requests.map((r) => r.action), ['list_queued', 'settings', 'dispatch', 'cancel', 'steer_queued']);
  assert.equal(requests[1].serviceTier, 'priority');
  assert.equal(requests[1].collaborationMode, 'default');
  assert.equal(requests[2].mode, 'steer');
  assert.ok(requests[3].text.includes('排队任务'));
  assert.ok(requests[4].text.includes('排队任务'));
  adapter.child?.kill();
});

test('fengzhu-connect bundles macos-adapter, selectors, and LF-clean macOS scripts', () => {
  const pkgRoot = path.join(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('macos-adapter'));
  assert.ok(pkg.files.includes('scripts'));

  for (const rel of [
    'macos-adapter/Sources/main.swift',
    'macos-adapter/build.sh',
    'macos-adapter/Info.plist',
    'scripts/khlink-macos.sh',
    'scripts/macos-selectors.json',
  ]) {
    assert.ok(fs.existsSync(path.join(pkgRoot, rel)), `missing ${rel}`);
  }

  const selectors = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'scripts', 'macos-selectors.json'), 'utf8'));
  assert.ok(selectors.queuedSteerLabels.includes('引导'));
  assert.ok(selectors.queuedCancelLabels.includes('删除排队的消息'));
  assert.ok(selectors.permissionButtonHints.includes('更改权限'));

  for (const rel of ['scripts/khlink-macos.sh', 'macos-adapter/build.sh']) {
    const content = fs.readFileSync(path.join(pkgRoot, rel), 'utf8');
    assert.equal(content.includes('\r'), false, `${rel} must use LF line endings for macOS bash`);
  }
  const installScript = fs.readFileSync(path.join(pkgRoot, 'scripts', 'khlink-macos.sh'), 'utf8');
  assert.ok(installScript.includes('UPDATE_NAMES="package.json src scripts native dsh-bridge macos-adapter"'));
  assert.ok(installScript.includes('rebuild-helper)'));
});

test('a stand-in helper process started while khLink.app was away is replaced by the helper socket', async () => {
  const { spawn } = require('node:child_process');
  const echo = "let b='';process.stdin.on('data',d=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const m=JSON.parse(b.slice(0,i));b=b.slice(i+1);process.stdout.write(JSON.stringify({id:m.id,response:{ok:true,code:'standin'}})+'\\n')}})";
  let up = false; let spawned = 0; let standIn = null;
  const adapter = new DesktopAdapter({
    platform: 'darwin',
    desktopAdapterSocket: '/tmp/mock-khlink-helper-away.sock',
    desktopAdapterConnect: () => {
      if (up) return fakeSocket((env, send) => send({ id: env.id, response: { ok: true, code: 'helper' } }));
      const sock = new EventEmitter(); sock.setEncoding = () => {}; sock.destroy = () => {};
      queueMicrotask(() => sock.emit('error', Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' })));
      return sock;
    },
    desktopAdapterSpawn: () => { spawned++; standIn = spawn(process.execPath, ['-e', echo], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); return standIn; },
  });
  assert.equal((await adapter.call({ action: 'agent_presence' })).code, 'standin');
  // Helper still away: the stand-in keeps answering, no second process.
  adapter.socketRetryAt = 0;
  assert.equal((await adapter.call({ action: 'agent_presence' })).code, 'standin');
  assert.equal(spawned, 1);
  up = true;
  adapter.socketRetryAt = 0;
  assert.equal((await adapter.call({ action: 'agent_presence' })).code, 'helper');
  await new Promise((resolve) => (standIn.exitCode !== null || standIn.signalCode ? resolve() : standIn.once('exit', resolve)));
  assert.equal((await adapter.call({ action: 'agent_presence' })).code, 'helper');
});
