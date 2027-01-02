'use strict';

// After an in-place upgrade in Windows Sandbox, run with the installed
// connector's node.exe from its directory and set WSB_FIXTURE=isolated.
// No account, grant or audio needed.
// A real consent panel must stay pending until we cancel it from loopback.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');

assert.equal(process.platform, 'win32');
assert.equal(process.env.WSB_FIXTURE, 'isolated');
assert.equal(process.env.USERNAME, 'WDAGUtilityAccount');
assert.equal(process.cwd().toLowerCase(), path.join(process.env.LOCALAPPDATA, 'khLink', 'connector').toLowerCase());
const { WebSocketServer } = require(require.resolve('ws', { paths: [process.cwd()] }));
const { Connector } = require(path.resolve('src/connector.js'));
const { ready, encryptJson, decryptJson } = require(path.resolve('src/crypto.js'));
const { restartBlocker } = require(path.resolve('src/self-update.js'));

async function checkLease(end) {
  await ready();
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const accountKey = randomBytes(32);
  const pc = randomUUID(), phone = randomUUID(), sessionId = randomUUID();
  function packet(op, sender = phone) {
    const kind = 'file.command', id = randomUUID();
    return JSON.stringify({ id, kind, targetDeviceId: pc, sourceDeviceId: sender, sequence: 0,
      ...encryptJson(accountKey, kind, null, id, {
        requestId: 'sky-' + randomUUID(), action: 'skydive.preview',
        args: { op, sessionId, preview: 2, freefall: 1, pcId: pc, phoneId: sender, sentAt: Date.now() },
      }) });
  }
  const statusFile = path.join(process.env.TEMP, randomUUID() + '.json');
  // A cold Windows launch has its own 30 s budget. The idle-expiry
  // check below still starts at the first pending response.
  const deadline = setTimeout(() => { console.error('consent test timed out', end); process.exit(1); }, 50000);
  let connector;
  try {
    await once(server, 'listening');
    const url = 'ws://127.0.0.1:' + server.address().port;
    connector = Object.assign(Object.create(Connector.prototype), {
      config: { protocolVersion: 2, accountKey, accountId: randomUUID(), serverUrl: url, deviceId: pc },
      statusFile, threadState: new Map(), desktopStatuses: new Map(), inFlightCommands: new Set(),
      lifecycle: 'running', log: err => console.error(err.message),
    });
    const connected = once(server, 'connection');
    const client = connector.ws = connector.createWebSocket(url, {});
    await once(client, 'open');
    const [peer] = await connected;
    const reply = once(peer, 'message');
    const started = performance.now();
    peer.send(packet('begin'));
    const result = decryptJson(accountKey, JSON.parse((await reply)[0]));
    assert.equal(result.ok, true, result.error || 'missing consent response');
    assert.equal(result.result?.state, 'pending');
    console.log(end, 'consent visible after', Math.round(performance.now() - started), 'ms');
    for (const key of ['jpeg', 'freefall', 'jpegBytes', 'binaryJpeg', 'allowed', 'voice']) assert.equal(result.result[key], undefined);
    async function check(active) {
      for (let i = 0; i < 80; i++) {
        if (fs.existsSync(statusFile)) {
          const status = JSON.parse(fs.readFileSync(statusFile));
          if (status.desktopSharing === active) {
            assert.equal(connector.canShutdownSafely(), !active);
            assert.equal(status.restartSafe, !active);
            assert.equal(Boolean(restartBlocker(status)), active);
            return;
          }
        }
        await sleep(50);
      }
      throw Error('missing lease transition');
    }
    await check(true);
    // A different handset must not be able to end the original lease.
    const otherReply = once(peer, 'message');
    peer.send(packet('cancel', randomUUID()));
    const otherResult = decryptJson(accountKey, JSON.parse((await otherReply)[0]));
    assert.equal(otherResult.ok, false);
    assert.equal(otherResult.result, undefined);
    await check(true);
    if (end === 'cancel') {
      peer.send(packet('cancel'));
    } else if (end === 'disconnect') {
      const closed = once(client, 'close');
      peer.terminate();
      await closed;
    } else {
      // No further packets. The computer must release a stale lease on its own.
      await sleep(10500);
    }
    await check(false);
    console.log('PASS', end, 'native pending consent, no preview or controls, foreign cancel rejected, restart blocked then released');
  } finally {
    clearTimeout(deadline);
    connector?.ws?.terminate();
    for (const peer of server.clients) peer.terminate();
    server.close();
  }
}

async function main() {
  for (const end of ['cancel', 'disconnect', 'timeout']) await checkLease(end);
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
