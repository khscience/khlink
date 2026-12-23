const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { ready, decryptJson } = require('../src/crypto');
const { HistoryImages, ImageRefPhones } = require('../src/history-images');
const { Connector } = require('../src/connector');

const key = Buffer.alloc(32, 7);
const home = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'images-test-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const open = (threadId, id, frame) => decryptJson(key, { kind: 'history.item', threadId, id, ...frame });
const picture = (size, fill = 1) => Buffer.alloc(size, fill);
const uri = (bytes, mime = 'image/png') => `data:${mime};base64,${bytes.toString('base64')}`;
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

test('a large image moves out of the row and a small one stays inline', (t) => {
  const images = new HistoryImages(home(t));
  const big = picture(100 * 1024); const small = picture(1024, 2);
  const value = { type: 'imageView', text: '在电脑端查看了图片', images: [{ data: uri(big), mimeType: 'image/png' }, { data: uri(small), mimeType: 'image/png' }], status: 'completed' };
  const next = images.refsFor(value);
  assert.deepEqual(next.imageRefs, [{ ref: sha(big), mimeType: 'image/png', bytes: big.length }]);
  assert.equal(next.images.length, 1);
  assert.equal(next.images[0].data, uri(small));
  assert.equal(next.text, value.text);
  assert.ok(value.images.length === 2, 'the original row is not changed');
});

test('rows without large images are returned unchanged', (t) => {
  const images = new HistoryImages(home(t));
  const plain = { type: 'agentMessage', text: '好了' };
  assert.equal(images.refsFor(plain), plain);
  const tiny = { type: 'imageGeneration', images: [{ data: uri(picture(2000)) }] };
  assert.equal(images.refsFor(tiny), tiny);
});

test('large pictures in a user message become references and repeats are stored once', (t) => {
  const dir = home(t);
  const images = new HistoryImages(dir);
  const big = picture(100 * 1024); const small = picture(2000);
  const message = (text) => ({ type: 'userMessage', text, images: [{ data: uri(big) }, { data: uri(small) }] });
  const first = images.refsFor(message('画一张'));
  const second = images.refsFor(message('再画一张'));
  assert.equal(first.text, '画一张');
  assert.equal(first.imageRefs.length, 1);
  assert.equal(first.imageRefs[0].ref, second.imageRefs[0].ref);
  assert.equal(first.images.length, 1, 'the small picture stays inline');
  assert.equal(first.images[0].data, uri(small));
  assert.deepEqual(fs.readdirSync(dir), [`${sha(big)}.png`]);
});

test('the same picture is stored once and read back in chunks', (t) => {
  const dir = home(t);
  const images = new HistoryImages(dir);
  const bytes = crypto.randomBytes(300 * 1024);
  const first = images.refsFor({ type: 'imageGeneration', images: [{ data: uri(bytes, 'image/jpeg') }] });
  const second = images.refsFor({ type: 'agentMessage', text: '图', images: [{ data: uri(bytes, 'image/jpeg') }] });
  assert.equal(first.imageRefs[0].ref, second.imageRefs[0].ref);
  assert.equal(first.images, undefined);
  assert.deepEqual(fs.readdirSync(dir), [`${sha(bytes)}.jpg`]);
  const parts = []; let offset = 0; let chunk;
  do { chunk = images.read(first.imageRefs[0].ref, offset, 128 * 1024); parts.push(Buffer.from(chunk.data, 'base64')); offset += 128 * 1024; } while (!chunk.eof);
  assert.equal(chunk.mimeType, 'image/jpeg');
  assert.equal(chunk.bytes, bytes.length);
  assert.ok(Buffer.concat(parts).equals(bytes));
});

test('reading refuses bad or missing references', (t) => {
  const images = new HistoryImages(home(t));
  assert.throws(() => images.read('../../secret'), /不在电脑上/);
  assert.throws(() => images.read('a'.repeat(64)), /不在电脑上/);
});

test('old images nobody used are pruned', (t) => {
  let now = Date.now();
  const dir = home(t);
  const images = new HistoryImages(dir, { now: () => now });
  const { ref } = images.put(uri(picture(64 * 1024)));
  const file = path.join(dir, `${ref}.png`);
  const old = new Date(now - 100 * 86_400_000); fs.utimesSync(file, old, old);
  assert.equal(images.prune(), 1);
  assert.equal(fs.existsSync(file), false);
  // Gone from the in-memory set too: the next upload writes it again.
  images.put(uri(picture(64 * 1024)));
  assert.equal(fs.existsSync(file), true);
});

test('references are enabled by default unless a recent phone explicitly lacks support', (t) => {
  let now = 1_000_000_000_000;
  const file = path.join(home(t), 'phones.json');
  const phones = new ImageRefPhones(file, { now: () => now });
  assert.equal(phones.enabled(), true, 'desktop-only / no phone heard from yet defaults to refs');
  assert.equal(phones.note('phone-a', true), false);
  assert.equal(phones.enabled(), true);
  assert.equal(phones.note('phone-b', false), true);
  assert.equal(phones.enabled(), false, 'an older phone still needs inline images');
  assert.equal(phones.note('x.connector', false), false, 'connectors are not phones');
  // The older phone not heard from for 14 days no longer holds it back,
  // even when no phone has checked in recently.
  now += 15 * 86_400_000;
  assert.equal(phones.enabled(), true);
  phones.note('phone-a', true);
  assert.equal(phones.enabled(), true);
  // Survives a restart.
  assert.equal(new ImageRefPhones(file, { now: () => now }).enabled(), true);
});

test('the connector uploads references once phones support them and serves history.image', async (t) => {
  await ready();
  const dir = home(t);
  const historyImages = new HistoryImages(path.join(dir, 'images'));
  const imageRefPhones = new ImageRefPhones(path.join(dir, 'phones.json'));
  const connector = { config: { accountKey: key }, historyImages, imageRefPhones, log() {} };
  const bytes = crypto.randomBytes(80 * 1024);
  const value = { type: 'imageView', text: '查看了截图', images: [{ data: uri(bytes), mimeType: 'image/png' }], status: 'completed' };
  // An older phone explicitly lacks imageRefs: the image stays inline.
  imageRefPhones.note('phone-old', false);
  let frame = await Connector.prototype.historyItemFrame.call(connector, 'th', 'row', value);
  assert.equal(open('th', 'row', frame).images.length, 1);
  // That phone upgrades and says it can load references.
  connector.command = Connector.prototype.command;
  await Connector.prototype.command.call(connector, { action: 'history.image', args: { ref: sha(bytes) } }).then(() => assert.fail('not stored yet'), () => {});
  imageRefPhones.note('phone-old', true);
  frame = await Connector.prototype.historyItemFrame.call(connector, 'th', 'row', value);
  const row = open('th', 'row', frame);
  assert.equal(row.images, undefined);
  assert.deepEqual(row.imageRefs, [{ ref: sha(bytes), mimeType: 'image/png', bytes: bytes.length }]);
  assert.ok(Buffer.byteLength(frame.ciphertext) < 2000, 'the row itself is small');
  const chunk = await Connector.prototype.command.call(connector, { action: 'history.image', args: { ref: sha(bytes), offset: 0, size: 512 * 1024 } });
  assert.equal(chunk.eof, true);
  assert.ok(Buffer.from(chunk.data, 'base64').equals(bytes));
});

test('a phone asking for capabilities records whether it loads image references', async (t) => {
  const dir = home(t);
  const imageRefPhones = new ImageRefPhones(path.join(dir, 'phones.json'));
  const lines = [];
  const connector = { imageRefPhones, log: (line) => lines.push(line), threadBackendId: () => 'codex', executeCommand: async () => ({ ok: true }) };
  // Only the recording matters here; the rest of capabilities may fail in this stub.
  await Connector.prototype.command.call(connector, { action: 'capabilities', args: {} }, 'phone-b').catch(() => {});
  assert.equal(imageRefPhones.enabled(), false);
  await Connector.prototype.command.call(connector, { action: 'capabilities', args: { imageRefs: true } }, 'phone-b').catch(() => {});
  assert.equal(imageRefPhones.enabled(), true);
  assert.match(lines.join('\n'), /history images kept on this computer/);
});

test('a temporary override turns references on for testing and expires', (t) => {
  let now = 1_000_000_000_000;
  const file = path.join(home(t), 'phones.json');
  const phones = new ImageRefPhones(file, { now: () => now });
  phones.note('old-phone', false);
  assert.equal(phones.enabled(), false);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), forceUntil: now + 3_600_000 }));
  now += 61_000;
  assert.equal(phones.enabled(), true);
  phones.note('new-phone', true);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).forceUntil, 'saving a phone keeps the override');
  now += 3_600_000;
  assert.equal(phones.enabled(), false);
});
