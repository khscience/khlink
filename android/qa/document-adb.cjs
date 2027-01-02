// node android/qa/document-adb.cjs SERIAL [connector directory]
// Uses only the shell's own temporary files. Doesn't install or launch the app.
'use strict';
const { execFileSync } = require('node:child_process');
const { randomUUID, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const serial = process.argv[2];
assert.match(serial || '', /^[\w.:-]+$/);
const root = path.resolve(__dirname, '../..');
const source = path.resolve(process.argv[3] || path.join(root, 'fengzhu-connect'), 'src');
const { ready, encryptJson } = require(path.join(source, 'crypto'));
const { Connector } = require(path.join(source, 'connector'));
const folder = '/data/local/tmp/khlink-doc-' + randomUUID();
const adb = (...args) => execFileSync('adb', ['-P', process.env.ANDROID_ADB_SERVER_PORT || '5037', '-s', serial, ...args],
  { encoding: 'utf8', timeout: 45000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
const shell = (...args) => adb('shell', ...args);
const apks = path.join(root, 'android/app/build/outputs/apk');
const push = (file, name) => adb('push', file, folder + '/' + name);
const remove = (...files) => shell('rm', '-f', ...files.map(name => folder + '/' + name));
const probe = () => shell('CLASSPATH=' + folder + '/test.apk:' + folder + '/app.apk',
  'timeout', '25', 'app_process', '/system/bin', 'vip.fengzhu.bridge.DocumentProbe', folder);
const files = ['notes.md', 'notes.txt', 'case.json', 'packet.json', 'receipt.json', 'meta.json', '.khlink-edit-base-v1'];

async function run() {
  await ready();
  const key = randomBytes(32);
  let response;
  const pc = 'test-pc';
  const connector = Object.assign(Object.create(Connector.prototype), {
    config: { deviceId: pc, accountKey: key }, inFlightCommands: new Set(), saveSequence() {}, log() {},
    emit(kind, _, receipt, target) {
      assert.equal(kind, 'file.result');
      assert.equal(target, 'test-phone');
      response = receipt;
    },
  });
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-return-')));
  const temp = name => path.join(dir, name);
  console.log(shell('getprop', 'ro.product.model').trim(), 'document round trip');
  shell('mkdir', folder);
  try {
    push(path.join(apks, 'debug/app-debug.apk'), 'app.apk');
    push(path.join(apks, 'androidTest/debug/app-debug-androidTest.apk'), 'test.apk');
    shell('chmod', '400', folder + '/app.apk', folder + '/test.apk');
    for (const scenario of ['markdown', 'empty', 'conflict']) {
      const empty = scenario === 'empty';
      const conflict = scenario === 'conflict';
      const pcFile = temp(empty ? '说明.txt' : '笔记.md');
      fs.writeFileSync(pcFile, '\uFEFF中文\r\n原始文件\r\n');
      push(pcFile, empty ? 'notes.txt' : 'notes.md');
      fs.writeFileSync(temp('case.json'), JSON.stringify({ path: pcFile, conflict, empty }));
      push(temp('case.json'), 'case.json');
      assert.match(probe(), /PACKET_OK/);
      const args = JSON.parse(adb('exec-out', 'cat', folder + '/packet.json'));
      assert.equal(args.path, pcFile);
      assert.equal(fs.readFileSync(pcFile, 'utf8'), '\uFEFF中文\r\n原始文件\r\n');
      if (conflict) fs.writeFileSync(pcFile, '电脑新内容');
      for (let i = 0; i < 2; i++) {
        const id = randomUUID();
        response = null;
        const payload = { requestId: id, action: 'file.document.save', args };
        await connector.onFrame(JSON.stringify({ id, kind: 'file.command', sequence: 0, sourceDeviceId: 'test-phone',
          targetDeviceId: pc, threadId: null, ...encryptJson(key, 'file.command', null, id, payload) }));
        assert.equal(response.requestId, id);
        assert.equal(response.ok, !conflict);
        assert.equal(fs.readFileSync(pcFile, 'utf8'), conflict ? '电脑新内容' : empty ? '\uFEFF' : '\uFEFF# 手机保存\r\n一行文字 ☀\r\n');
      }
      fs.writeFileSync(temp('receipt.json'), JSON.stringify(response));
      push(temp('receipt.json'), 'receipt.json');
      assert.match(probe(), conflict ? /CONFLICT_OK/ : /RETURN_OK/);
      remove(...files);
      console.log(scenario, 'OK');
    }
  } finally {
    try { remove(...files, 'test.apk', 'app.apk'); shell('rmdir', folder); }
    finally {
      for (const name of ['笔记.md', '说明.txt', 'case.json', 'receipt.json']) if (fs.existsSync(temp(name))) fs.unlinkSync(temp(name));
      fs.rmdirSync(dir);
    }
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
