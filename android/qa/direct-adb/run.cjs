// Windows + ARM64 Android. No installation, cloud tunnel, real pairing,
// desktop access, capture, or microphone. LAN tests use the selected local IPv4 interface with UDP and WebRTC.
'use strict';

const { cleanupProbe } = require('../cleanup-adb.cjs');

const assert = require('node:assert/strict');
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID, randomBytes, randomInt } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bundle = process.env.KHLINK_QA_CONNECTOR_DIR;
const connectorRoot = bundle ? path.resolve(bundle) : path.resolve(__dirname, '../../../fengzhu-connect');
if (bundle) {
  require('../../../ops/verify-connector-payload.cjs').verifyPayload(connectorRoot);
  const pkg = JSON.parse(fs.readFileSync(path.join(connectorRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'fengzhu-connect');
  console.log('Testing packaged connector', pkg.version);
}
const fromConnector = require('node:module').createRequire(path.join(connectorRoot, 'package.json'));
const { DirectHub } = fromConnector('./src/direct-hub');
const { DirectTunnel } = fromConnector('./src/direct-tunnel');
const { SkydiveShare } = fromConnector('./src/skydive-share');
const { ready } = fromConnector('./src/crypto');

async function run() {
  const [serial, port = '5037', mode, host, fault] = process.argv.slice(2);
  assert.equal(process.platform, 'win32');
  assert(serial && /^\d+$/.test(port), 'run.cjs <serial> [adb port]');
  const lan = mode === '--lan';
  const loseFirst = (lan ? fault : mode) === '--drop-first-frame';
  const slowBegin = (lan ? fault : mode) === '--delay-begin';
  const staleFill = (lan ? fault : mode) === '--stale-fill';
  const panelFault = loseFirst || slowBegin || staleFill;
  assert(lan ? !fault || panelFault || ['--drop-offer', '--delay-offer', '--delay-request'].includes(fault)
    : !host && (!mode || panelFault), 'expected [--lan <local IPv4>] [--drop-first-frame|--delay-begin|--stale-fill] or a LAN resume fault');
  if (lan) assert(Object.values(os.networkInterfaces()).flat().some(entry =>
    entry.family === 'IPv4' && !entry.internal && entry.address === host &&
    /^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(host)), 'select a local LAN IPv4 address');
  const device = ['-P', port, '-s', serial];
  const adb = (...args) => execFileSync('adb', [...device, ...args],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 }).trim();
  assert.equal(adb('shell', 'getprop', 'ro.product.cpu.abi'), 'arm64-v8a');
  await ready();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-direct-qa-'));
  const remote = '/data/local/tmp/khlink-direct-' + randomUUID();
  const fixture = { pcId: randomUUID() + '.connector', deviceId: randomUUID(), key: randomBytes(32).toString('base64') };
  if (staleFill) fixture.staleFill = true;
  let pair = lan ? undefined : { ...fixture, name: 'fixture' };
  const pairs = { get: id => id === pair?.deviceId ? pair : undefined,
    remember(row) { pair = row; }, list: () => pair ? [pair] : [], port: () => null, setPort() {} };
  // Stall the first sync until the phone has dismissed the opening.
  let synced;
  const initialSync = new Promise(resolve => { synced = resolve; });
  const connector = { config: { deviceName: 'fixture', deviceId: fixture.pcId, directOnly: true,
    configFile: path.join(directory, 'unused.json') }, onFrame: () => initialSync, async pushCodexUsage() {}, async syncHistory() {},
    directHistory: {
      get(query) {
        assert.equal(query, '/api/v2/threads');
        return { items: [{ title: (panels ? '重连' : '首次').repeat(8192) }] };
      },
    },
    async setDirectMode(enabled) { assert.equal(enabled, true); },
    log: e => console.error(e.message) };
  const tunnel = new DirectTunnel({ binary: null, accept: (...args) => hub.acceptTunnel(...args) });
  const hub = new DirectHub(connector, { pairs, tunnel,
    ...(lan && { signaling: { addresses: [host] }, resume: { host, port: 0 } }) });
  let dropped = 0, late, deferredRetry, retried = false;
  if (!lan) hub.syncResume = async () => {}; // tunnel test, no LAN listener
  const authenticate = hub.authenticate.bind(hub);
  let panels = 0, blocks = 0, release;
  const closed = [], fills = [], streams = [];
  let recovered = 0, delayed = 0;
  if (loseFirst) {
    const send = hub.sendToPeer.bind(hub);
    hub.sendToPeer = (session, kind, threadId, value) => {
      if (kind === 'direct.response' && value?.result?.state === 'sharing' && panels === 2) {
        if (!dropped) {
          dropped++;
          console.log('Withheld first shared frame after pending');
          return true;
        }
        if (value.result.refreshedAfter) recovered++;
      }
      return send(session, kind, threadId, value);
    };
  }
  hub.authenticate = session => {
    session.skyShare = new SkydiveShare({ freefall: () => undefined, voiceReport() {}, start: () => {
      const panel = ++panels;
      return {
        async read(cmd) {
          if (panel === 1) {
            hub.sendToPeer(session, 'direct.pong', null, { fixtureOpening: true });
            return new Promise(resolve => { release = () => resolve({ state: 'pending' }); });
          }
          if (cmd.op === 'begin') {
            if (panel === 2) release();
            return { state: 'pending' };
          }
          if (cmd.op === 'fill') fills.push([panel, cmd.text]);
          return { state: 'sharing', voice: 'ready', allowed: ['fill'], receipt: cmd.op === 'fill' ? 'filled' : cmd.op,
            jpeg: Buffer.alloc(96000, panel).toString('base64') };
        },
        audio({ op, pcm }) {
          assert.equal(panel, 2);
          if (op === 'voice') {
            assert.equal(Buffer.from(pcm, 'base64').length, 1920);
            blocks++;
          } else streams.push(op);
          return true;
        },
        close() { closed.push(panel); if (panel === 1) synced(); },
      };
    } });
    if (slowBegin) {
      const handle = session.skyShare.handle.bind(session.skyShare);
      session.skyShare.handle = async (packet, ...rest) => {
        if (packet.op === 'begin' && !delayed) {
          delayed++;
          console.log('Delayed initial opening by 470 ms');
          await new Promise(resolve => setTimeout(resolve, 470));
        }
        return handle(packet, ...rest);
      };
    }
    return authenticate(session).then(async () => {
      if (session.resumeDeviceId && deferredRetry) {
        // Deliver the second datagram only after the first offer was accepted.
        await deferredRetry();
        retried = hub.session === session && hub.connected;
        console.log('Connected after delayed retry:', retried);
      }
    });
  };

  let reverse, created = false;
  function mapped() {
    const match = ' tcp:' + reverse + ' tcp:' + tunnel.server.address().port;
    return adb('reverse', '--list').split(/\r?\n/).some(row => row.endsWith(match));
  }
  const apk = path.resolve(__dirname, '../../app/build/outputs/apk');
  const inputs = { 'app.apk': path.join(apk, 'debug/app-debug.apk'),
    'test.apk': path.join(apk, 'androidTest/debug/app-debug-androidTest.apk'),
    'fixture.json': path.join(directory, 'fixture.json') };
  try {
    const libraries = ['libjnidispatch.so', 'libsodium.so'];
    if (lan) {
      libraries.push('libjingle_peerconnection_so.so');
      fixture.offer = (await hub.offer(false)).payload;
      assert.ok(fixture.offer);
      delete fixture.key;
      if (fault && !panelFault) {
        await hub.resume.start();
        const socket = hub.resume.socket;
        const send = socket.send.bind(socket);
        if (fault === '--delay-request') {
          const receive = hub.resume.receive.bind(hub.resume);
          hub.resume.receive = (...args) => {
            if (!late) return receive(...args);
            if (!deferredRetry) {
              deferredRetry = () => receive(...args);
              send(...late);
            }
            return Promise.resolve();
          };
        }
        socket.send = (...args) => {
          if (!dropped) {
            dropped++;
            if (fault === '--delay-offer' || fault === '--delay-request') late = args;
            console.log('Withheld the first resume offer', fault);
            return;
          }
          if (late) {
            // Suppress the current reply. Only the delayed first one can succeed.
            console.log('Delivering the earlier offer');
            return send(...late);
          }
          return send(...args);
        };
      }
    }
    fs.writeFileSync(inputs['fixture.json'], JSON.stringify(fixture));
    for (const lib of libraries) {
      inputs[lib] = path.join(directory, lib);
      fs.writeFileSync(inputs[lib], execFileSync('tar', ['-xOf', inputs['app.apk'], 'lib/arm64-v8a/' + lib],
        { maxBuffer: 32 * 1024 * 1024, windowsHide: true }));
    }
    adb('shell', 'mkdir', '-m', '700', remote);
    created = true;
    for (const [file, local] of Object.entries(inputs)) {
      adb('push', local, remote + '/' + file);
      adb('shell', 'chmod', '400', remote + '/' + file);
    }
    if (!lan) {
      // Use a test port outside this workstation's dynamic port range.
      for (let i = 0; ; i++) {
        try { await tunnel.listen(randomInt(33000, 48000)); break; }
        catch (error) { if (error.code !== 'EADDRINUSE' || i >= 4) throw error; }
      }
      // Let adbd allocate its own free port and verify the exact mapping.
      const destination = 'tcp:' + tunnel.server.address().port;
      reverse = adb('reverse', 'tcp:0', destination);
      assert.match(reverse, /^\d+$/);
      assert.ok(mapped(), 'Missing test port mapping');
    }
    const command = 'CLASSPATH=' + remote + '/test.apk:' + remote + '/app.apk LD_LIBRARY_PATH=' + remote +
      ' timeout 35 app_process -Djava.library.path=' + remote + ' -Djna.library.path=' + remote + ' /system/bin vip.fengzhu.bridge.DirectProbe ' +
      remote + '/fixture.json ' + (reverse || 0);
    const { stdout } = await promisify(execFile)('adb', [...device, 'shell', command],
      { windowsHide: true, timeout: 45000 });
    assert.match(stdout, /PASS direct /);
    if (slowBegin) assert.equal(delayed, 1);
    else if (!staleFill && (fault || loseFirst)) assert.equal(dropped, 1);
    if (loseFirst) assert.equal(recovered, 1);
    if (fault === '--delay-request') assert.ok(retried, 'a late retry displaced the active connection');
    if (lan) {
      assert.match(stdout, /PASS direct LAN pair \+ resume/);
      const closedMs = Number(stdout.match(/Old connection closed ms=(\d+)/)?.[1]);
      // Leave ample time for Wi-Fi jitter while catching an ICE timeout.
      assert.ok(closedMs < 5000, 'stale LAN connection remained active for ' + closedMs + ' ms');
    }
    assert.deepEqual(closed, [1, 2, 3]);
    assert.deepEqual(fills, [[2, staleFill ? 'confirmed-test' : 'test-only']]);
    assert.deepEqual(streams, ['voiceOpen', 'voiceClose']);
    assert.equal(blocks, 6);
    console.log(stdout.trim(), { panels, closed, blocks, streams });
  } finally {
    try {
      if (/^\d+$/.test(reverse) && mapped()) adb('reverse', '--remove', 'tcp:' + reverse);
    } catch (error) {
      process.exitCode = 1;
      console.error('Check ADB reverse mapping:', reverse, error.message);
    }
    await hub.close();
    fs.rmSync(directory, { recursive: true, force: true });
    if (created) {
      try { await cleanupProbe(adb, remote, Object.keys(inputs)); }
      catch (error) {
        process.exitCode = 1;
        console.error('Check test cleanup:', remote, error.message);
      }
    }
  }
}

run().catch(e => { console.error(e.stdout || e.message, e.stack); process.exitCode = 1; });
