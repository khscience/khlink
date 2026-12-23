// Local Windows preview for an installation that cannot restart its active connector.
// No connector login, control server, persisted direct pair or account transport.
'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const { DirectHub } = require('../fengzhu-connect/src/direct-hub');
const { ready } = require('../fengzhu-connect/src/crypto');
const { decodeOffer } = require('../fengzhu-connect/src/direct-compact');
const qrPath = path.join(path.dirname(process.execPath), 'node_modules/npm/node_modules/qrcode-terminal/vendor/QRCode');
const QRCode = require(qrPath);
const level = require(path.join(qrPath, 'QRErrorCorrectLevel'));
const emit = value => process.stdout.write('preview ' + JSON.stringify(value) + '\n');

let closing = false, hub, timer;
async function stop(status, code = 0) {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  const timeout = setTimeout(() => process.exit(1), 2500);
  try {
    await hub?.end('idle');
    clearTimeout(timeout);
    emit({ status });
    process.stdin.pause();
    process.exitCode = code;
  } catch { process.exit(1); }
}

async function run() {
  if (process.platform !== 'win32') throw Error('Windows only');
  await ready();
  const reject = () => { throw Error('Temporary preview only'); };
  const connector = {
    config: { deviceId: crypto.randomUUID(), deviceName: 'Windows · Skydive',
      configFile: path.join(os.tmpdir(), crypto.randomUUID(), 'unused.json'), directOnly: false },
    setDirectMode: reject, onFrame: reject, syncHistory: reject, pushCodexUsage: reject,
    log() {},
  };
  hub = new DirectHub(connector, { pairs: { list: () => [], remember: reject } });
  const accept = hub.answer.bind(hub);
  hub.answer = (payload, previewOnly) => previewOnly === true ? accept(payload, true) : reject();
  process.stdin.on('end', () => stop('closed'));
  process.stdin.on('data', () => stop('closed'));
  process.on('SIGINT', () => stop('closed'));
  process.stdout.on('error', () => stop('closed'));
  const offer = await hub.offer(false);
  if (closing) return;
  if (!decodeOffer(offer.payload).skyPreview) throw Error('Not a preview offer');
  const qr = new QRCode(0, level.M);
  qr.addData(offer.payload);
  qr.make();
  const rows = qr.modules.map(row => row.map(x => x ? '1' : '0').join(''));
  if (process.argv.includes('--check')) {
    const digest = crypto.createHash('sha256').update(offer.payload).digest('hex');
    await stop('checked');
    emit({ rows, digest });
    return;
  }
  emit({ rows });
  let connected = false;
  timer = setInterval(() => {
    const s = hub.session;
    if (!s || s.status === 'failed' || s.status === 'expired') return void stop('closed');
    if (!s.authenticated && Date.now() >= offer.expiresAt) return void stop('expired');
    if (s.authenticated && (!s.previewOnly || Date.now() - s.lastReceived > 12000)) return void stop('closed');
    if (!connected && s.authenticated && s.previewOnly) {
      connected = true;
      emit({ status: 'connected' });
    }
    if (connected && s.skyShare && !s.skyShare.active) void stop('closed');
  }, 400);
}
run().catch(() => stop('error', 1));
