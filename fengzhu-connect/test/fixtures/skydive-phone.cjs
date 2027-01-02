// Disposable direct endpoint for SkydiveInstrumentedTest. Only serves
// generated test pixels and cannot launch Skydive or receive a real desktop.
const { DirectHub } = require('../../src/direct-hub');
const { SkydiveShare } = require('../../src/skydive-share');
const { ready } = require('../../src/crypto');
const net = require('node:net');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

async function run() {
  await ready();
  const [initial, change, refreshed] = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    '& ./fengzhu-connect/scripts/skydive-share.ps1 -CompileOnly',
    '$bitmap=[Drawing.Bitmap]::new(1280,720)',
    '$g=[Drawing.Graphics]::FromImage($bitmap)',
    '$g.Clear([Drawing.Color]::MidnightBlue)',
    'foreach($i in 0..59){$g.FillRectangle([Drawing.Brushes]::Turquoise,40+$i*20,600-($i*31%417),12,($i*31%417))}',
    '$g.DrawString("khLink  /  Direct preview", [Drawing.Font]::new("Arial",36),[Drawing.Brushes]::White,40,40)',
    '$enc=[KhLink.SkydiveShare+PreviewEncoder]::new()',
    '$enc.Encode($bitmap,$true,$false) | ConvertTo-Json -Compress',
    '$g.FillRectangle([Drawing.Brushes]::Gold,160,144,48,32)',
    '$enc.Encode($bitmap,$true,$true) | ConvertTo-Json -Compress',
    '$enc.Encode($bitmap,$true,$false) | ConvertTo-Json -Compress',
  ].join(';')], { windowsHide: true, encoding: 'utf8' }).trim().split(/\r?\n/).map(line => JSON.parse(line));
  if (!initial.jpeg.startsWith('/9j/') || initial.jpeg.length < 16384 || change.patch?.x !== 160 ||
      change.patch?.y !== 144 || change.patch?.w !== 48 || change.patch?.h !== 32) throw Error('bad test image');
  let patches = 0, full = 0, unchanged = 0;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-sky-preview-'));
  let drafts = 0, frames = 0, other = 0, closed = 0;
  const controls = process.argv.includes('--controls');
  const temporary = process.argv.includes('--temporary');
  const viewOnly = process.argv.includes('--view-only');
  if (viewOnly && (!temporary || controls)) throw Error('view-only requires a temporary preview without controls');
  const phrase = temporary ? 'SkyPreviewTest' : '帮我看一下这张表';
  let modeChanges = 0, pairWrites = 0, historyReads = 0, temporaryHello = false;
  const actions = [];
  const operation = () => ['fill', 'submit', 'stop'][actions.length];
  // A remembered pairing must never consult the developer's Freefall grant.
  const fixture = new SkydiveShare({ freefall: () => undefined, start: () => ({
    async read({ op, text, delta, regions }) {
      if (op === 'begin') return { state: 'pending' };
      let receipt = op;
      if (op === 'draft' && text === phrase) drafts++;
      else if (controls && drafts && op === operation() && (op === 'stop' || text === phrase)) {
        actions.push(op);
        receipt = { fill: 'filled', submit: 'submitted', stop: 'stop_requested' }[op];
      }
      else if (op !== 'frame') other++;
      frames++;
      const allowed = viewOnly ? [] : drafts ? ['draft'] : ['draft', 'open'];
      const enabled = controls && drafts && operation();
      if (enabled) allowed.push(enabled);
      let image;
      if (!regions || !delta) { full++; image = patches ? refreshed : initial; }
      else if (!patches) { patches++; image = change; }
      else { unchanged++; image = { unchanged: true }; }
      return { state: 'sharing', allowed, status: enabled ? 'ready' : 'unknown', ...image, receipt,
        region: drafts ? { x: 817, y: 0, w: 286, h: 77, screenWidth: 1920, screenHeight: 1080 } : undefined,
        targetToken: enabled ? 'synthetic-' + enabled : undefined };
    },
    close() { closed++; },
  }) });
  const connector = { config: { accountKey: crypto.randomBytes(32).toString('base64'), deviceId: crypto.randomUUID(),
    deviceName: 'Skydive test', configFile: path.join(directory, 'unused.json') },
    async setDirectMode(enabled) { modeChanges++; this.config.directOnly = enabled; },
    isConnected: () => hub.connected, writeStatus() {}, presencePayload: () => ({ deviceName: 'Skydive test' }),
    republishActiveThreadStatuses() {}, async pushCodexUsage() {}, async syncHistory() { historyReads++; },
    async onFrame() {}, log() {}, directHistory: { get: () => ({ items: [] }) } };
  // Resolve only this fixture's ephemeral pairing for the normal share.
  // Do not advertise a saved device or start a persistent resume listener.
  let paired;
  const hub = new DirectHub(connector, { pairs: {
    list: () => [],
    remember(pair) { pairWrites++; paired = pair; },
    get(id) { return paired?.deviceId === id ? paired : undefined; },
  } });
  const receive = hub.receive.bind(hub);
  const handle = fixture.handle.bind(fixture);
  fixture.handle = async request => {
    if (request.op !== 'frame') console.log(request.op, 'frame age', Date.now() - (fixture.active?.frameAt || Date.now()),
      'current', fixture.active?.frame === request.frame);
    return handle(request);
  };
  hub.receive = (session, raw) => {
    session.skyShare = fixture;
    if (session.previewOnly && session.authenticated) temporaryHello = true;
    return receive(session, raw);
  };
  let server;
  async function end() {
    clearTimeout(deadline);
    const isolated = temporaryHello && !modeChanges && !pairWrites && !historyReads;
    console.log(JSON.stringify({ drafts, frames, other, closed, actions, patches, full, unchanged,
      ...(temporary ? { isolated, modeChanges, pairWrites, historyReads } : {}) }));
    server?.close();
    await hub.close();
    fs.rmSync(directory, { recursive: true, force: true });
    process.exit(drafts === (viewOnly ? 0 : 1) && frames > 10 && !other && closed === 1 && patches === 1 && full >= 1 &&
      unchanged > 0 && (!temporary || isolated) && (!controls || actions.length === 3) ? 0 : 1);
  }
  const deadline = setTimeout(end, temporary ? 180000 : 95000);
  process.once('SIGINT', end);
  const view = await hub.offer(false);
  server = net.createServer(socket => {
    server.close();
    socket.end(view.payload + '\n');
    setInterval(() => { if (closed) end(); }, 250).unref();
  });
  server.listen(0, '127.0.0.1', () => console.log('fixture port ' + server.address().port));
}
run().catch(err => { console.error(err.message); process.exit(1); });
