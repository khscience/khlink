'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { saveDocument } = require('../src/document-save');
const { ready, encryptJson } = require('../src/crypto');
const { Connector } = require('../src/connector');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const pc = 'pc.connector';
const submit = args => saveDocument(args, 'phone', pc);

function fixture(t, name = '中文 notes.md', original = '\uFEFF标题\r\n', edit = '# 新标题 🚲\r\n') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-document-')));
  const file = path.join(dir, name);
  fs.writeFileSync(file, original);
  t.after(() => {
    for (const entry of fs.readdirSync(dir)) {
      const p = path.join(dir, entry);
      fs.chmodSync(p, 0o600);
      fs.unlinkSync(p);
    }
    fs.rmdirSync(dir);
  });
  return { path: file, computer: pc, data: Buffer.from(edit).toString('base64'), sha256: sha(edit), baseSha256: sha(original) };
}

test('BOM, Unicode and CRLF survive and a lost receipt can be retried without rewriting', t => {
  const edit = '\uFEFF## 一二三 😃\r\n';
  const args = fixture(t, '测试.MD', 'old', edit);
  const reply = submit(args);
  assert.equal(fs.readFileSync(args.path, 'utf8'), edit);
  assert.equal(reply.total, Buffer.byteLength(edit));
  assert.equal(reply.sha256, sha(edit));
  t.mock.method(fs, 'renameSync', () => assert.fail('second write'));
  assert.deepEqual(submit(args), reply);
});

test('explicit empty text is valid, missing or malformed data is not', t => {
  const args = fixture(t, 'empty.txt', 'keep', '');
  for (const data of [undefined, ' ', '%%%%', 'QQ==']) assert.throws(() => submit({ ...args, data }));
  assert.equal(fs.readFileSync(args.path, 'utf8'), 'keep');
  assert.equal(submit(args).total, 0);
  assert.equal(fs.statSync(args.path).size, 0);
});

test('wrong computer, unbound sender, changed file of same length, and deleted original', t => {
  const args = fixture(t, 'test.html', 'one');
  assert.throws(() => saveDocument(args, '', pc), /电脑/);
  assert.throws(() => saveDocument(args, 'phone', 'other'), /电脑/);
  assert.equal(fs.readFileSync(args.path, 'utf8'), 'one');
  fs.writeFileSync(args.path, 'two');
  assert.throws(() => submit(args), /已更改/);
  assert.equal(fs.readFileSync(args.path, 'utf8'), 'two');
  fs.unlinkSync(args.path);
  assert.throws(() => submit(args), /删除/);
  assert.ok(!fs.existsSync(args.path));
});

test('unsupported formats, binary originals and corrupt or oversized replacement', t => {
  for (const args of [
    fixture(t, 'a.docx'), fixture(t, 'a.txt', '\u0000'),
    fixture(t, 'b.md', 'old', Buffer.from([0xff])), fixture(t, 'c.csv', 'old', Buffer.alloc(524289, 97)),
    fixture(t, 'd.md', Buffer.alloc(524289, 97)), fixture(t, 'e.md', 'old', '\0'),
  ]) {
    assert.throws(() => submit(args));
    assert.equal(sha(fs.readFileSync(args.path)), args.baseSha256);
  }
});

test('hard links and readonly files are not replaced', t => {
  const args = fixture(t);
  const other = args.path + '.txt';
  fs.linkSync(args.path, other);
  assert.throws(() => submit(args), /普通/);
  fs.unlinkSync(other);
  fs.chmodSync(args.path, 0o400);
  assert.throws(() => submit(args), /只读/);
  assert.equal(sha(fs.readFileSync(args.path)), args.baseSha256);
});

test('disk error before rename leaves original and no temp files', t => {
  const args = fixture(t);
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(Error(), { code: 'EIO' }); });
  assert.throws(() => submit(args), /保存失败/);
  assert.equal(sha(fs.readFileSync(args.path)), args.baseSha256);
  assert.deepEqual(fs.readdirSync(path.dirname(args.path)), [path.basename(args.path)]);
});

test('concurrent computer edit during a write wins', t => {
  const args = fixture(t);
  const sync = fs.fsyncSync;
  t.mock.method(fs, 'fsyncSync', fd => { sync(fd); fs.writeFileSync(args.path, 'on computer'); });
  assert.throws(() => submit(args), /已更改/);
  assert.equal(fs.readFileSync(args.path, 'utf8'), 'on computer');
  assert.deepEqual(fs.readdirSync(path.dirname(args.path)), [path.basename(args.path)]);
});

test('only live directed file commands write, both via relay and direct', async t => {
  await ready();
  const key = crypto.randomBytes(32);
  const messages = [];
  const connector = Object.assign(Object.create(Connector.prototype), {
    config: { accountKey: key, deviceId: pc }, inFlightCommands: new Set(), saveSequence() {}, log() {},
    emit(kind, thread, result, target) { messages.push({ kind, result, target }); },
  });
  const args = fixture(t, 'limit.md', 'v1', Buffer.alloc(524288, 97));
  async function send(kind, sequence, targetDeviceId, direct = false) {
    const id = crypto.randomUUID();
    const payload = { requestId: id, action: 'file.document.save', args };
    const raw = JSON.stringify({ id, kind, threadId: null, sequence, sourceDeviceId: 'phone',
      targetDeviceId, ...encryptJson(key, kind, null, id, payload) });
    assert.ok(Buffer.byteLength(raw) < 1024 * 1024);
    await connector.onFrame(raw, direct ? { direct, key } : {});
    return messages.pop();
  }
  assert.equal(await send('file.command', 0, 'other'), undefined);
  for (const [kind, seq, target] of [['command', 1, pc], ['file.command', 3, pc], ['file.command', 0, null]]) {
    assert.equal((await send(kind, seq, target)).result.ok, false);
    assert.equal(fs.readFileSync(args.path, 'utf8'), 'v1');
  }
  const response = await send('file.command', 0, pc);
  assert.equal(response.kind, 'file.result');
  assert.equal(response.target, 'phone');
  assert.equal(response.result.result.sha256, args.sha256);
  args.baseSha256 = args.sha256;
  args.data = Buffer.from('direct').toString('base64');
  args.sha256 = sha('direct');
  assert.equal((await send('file.command', undefined, pc, true)).result.ok, true);
  assert.equal(fs.readFileSync(args.path, 'utf8'), 'direct');
});
