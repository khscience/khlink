// Windows, repo root. Measures actual outbound application bytes, before the
// underlying WebRTC/TCP/IP transports. No sockets or real desktop required.
const { createInterface } = require('node:readline');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const crypto = require('node:crypto');
const path = require('node:path');
const assert = require('node:assert/strict');
const { DirectHub } = require('../../src/direct-hub');
const { FramedChannel } = require('../../src/direct-protocol');
const { SkydiveShare } = require('../../src/skydive-share');
const { ready } = require('../../src/crypto');

async function counter(v2) {
  const stats = { bytes: 0, full: 0, patches: 0, moves: 0, unchanged: 0 };
  const channel = { readyState: 'open', bufferedAmount: 0, onMessage: { subscribe() {} },
    send(value) { stats.bytes += Buffer.byteLength(value); } };
  const session = { authenticated: true, channel, deviceId: crypto.randomUUID(), sequence: 0,
    framed: new FramedChannel(channel), key: crypto.randomBytes(32).toString('base64') };
  const hub = Object.assign(Object.create(DirectHub.prototype),
    { session, connector: { config: { deviceId: crypto.randomUUID() } } });
  let now = 0, sample, seq = 0, base;
  const share = new SkydiveShare({ now: () => now, start: () => ({
    async read(command) {
      if (command.op === 'begin') return { state: 'pending' };
      assert.ok(command.delta || (!sample.patch && !sample.unchanged));
      return { state: 'sharing', status: 'view', allowed: [], ...sample };
    }, close() {},
  }) });
  const { lease } = await share.handle({ op: 'begin', attempt: 1, preview: v2 ? 2 : undefined });
  return { stats, close() { share.close(); }, async count(data) {
    now = data.t;
    sample = v2 ? data.updated : { jpeg: data.old };
    const result = await share.handle({ op: 'frame', lease, base, seq: ++seq });
    base = result.frame;
    stats[result.unchanged ? 'unchanged' : result.patch?.dy ? 'moves' : result.patch ? 'patches' : 'full']++;
    assert.ok(hub.send('direct.response', null, { requestId: crypto.randomUUID(), ok: true, result }, session.deviceId));
    assert.equal(session.framed.queue.length, 0);
  } };
}

async function main() {
  await ready();
  const ps = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-File',path.join(__dirname, 'skydive-bandwidth.ps1')],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const exit = once(ps, 'exit');
  const scenes = new Map();
  for await (const line of createInterface({ input: ps.stdout })) {
    const row = JSON.parse(line);
    if (!scenes.has(row.scene)) scenes.set(row.scene, [await counter(false), await counter(true)]);
    for (const test of scenes.get(row.scene)) await test.count(row);
  }
  assert.equal((await exit)[0], 0);
  assert.equal(scenes.size, 5);
  for (const [scene, tests] of scenes) {
    for (const test of tests) test.close();
    const [before, after] = tests.map(({ stats }) => ({ ...stats, Mbps: +(stats.bytes * 8 / 30e6).toFixed(4) }));
    console.log(JSON.stringify({ scene, before, after, saved: Math.round(100 * (1 - after.bytes / before.bytes)) }));
    assert.ok(after.bytes < before.bytes);
    if (scene === 'scroll') assert.ok(after.moves > 0);
    if (scene === 'redraw') assert.equal(after.full, 120);
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
