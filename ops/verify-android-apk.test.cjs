'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { sourceFingerprint, verifyApk, findAapt, workbenchFiles } = require('./verify-android-apk.cjs');

const good = "package: name='vip.fengzhu.bridge' versionCode='507' versionName='0.4.37' compileSdkVersion='36'\r\n";
const cert = '4b4dee556e8166c6252e5637d9c121331b614a16f413d05351ae561ff20008f4';
const trusted = 'Signer #1 certificate SHA-256 digest: ' + cert + '\r\n';
const current = sourceFingerprint();
function listing(include = () => true) {
  return [...workbenchFiles()].filter(include)
    .map(name => '    123  Deflate   82   33%  16028696  01-01-81 01:01  6b6f8e6e  assets/workbench/' + name)
    .concat('  3  Deflate  5  00000000  assets/khlink-source-' + current + '.txt')
    .join('\r\n');
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khLink APK-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const source = path.join(dir, 'app-release.apk');
  const dest = path.join(dir, 'fengzhu-codex-0.4.37.apk');
  fs.writeFileSync(source, 'new build');
  fs.writeFileSync(dest, 'last release');
  return { dir, source, dest, run: (dump, signature = () => trusted, assets = () => listing()) =>
    verifyApk(source, '0.4.37', '507', dest, dump, signature, assets) };
}

test('release copies the APK whose compiled name, version and code were verified', t => {
  const { run, dest } = fixture(t);
  run(() => good);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'new build');
});

test('an older, different, debug, unreadable or ambiguous APK leaves the last release intact', t => {
  const { run, dest } = fixture(t);
  for (const info of [good.replace('507', '503'), good.replace('0.4.37', '0.4.33'),
    good.replace('bridge', 'bridge.demo'), good + 'application-debuggable\r\n', '', good + good]) {
    assert.throws(() => run(() => info), /Rebuild/);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'last release');
  }
  assert.throws(() => run(() => { throw Error('failed reading manifest'); }), /failed reading/);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'last release');
});

test('an in-progress rebuild cannot replace the release after its version was read', t => {
  const { run, source, dest } = fixture(t);
  assert.throws(() => run(() => { fs.writeFileSync(source, 'another build'); return good; }), /changed/);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'last release');
});

test('only the installed distribution certificate can replace the published APK', t => {
  const { run, dest } = fixture(t);
  for (const report of ['', trusted.replace(cert, 'b'.repeat(64)), trusted + trusted.replace('#1', '#2'),
    trusted.replace('certificate', 'public key'), trusted.replace('#1', '#2')]) {
    assert.throws(() => run(() => good, () => report), /signing certificate/);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'last release');
  }
  assert.throws(() => run(() => good, () => { throw Error('invalid signature'); }), /invalid signature/);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'last release');
  run(() => good, () => trusted.replace(cert, cert.toUpperCase()));
  assert.equal(fs.readFileSync(dest, 'utf8'), 'new build');
});

test('release requires the mobile page and shared renderer, themes, markdown and agent logos', t => {
  const { run, dest } = fixture(t);
  const expected = [
    'mobile.html', 'mobile.js', 'mobile-rail.js', 'mobile-usage.js', 'mobile.css',
    'workbench.js', 'loop-motion.js', 'workbench-md.js', 'workbench.css', 'styles.css',
    'collab-manager.js', 'collab-manager.css', 'vendor/markdown-it.LICENSE',
    'brand/agent_antigravity.png', 'brand/agent_claude.png', 'brand/agent_codex.png',
    'brand/agent_dsh.png', 'brand/agent_hermes.png', 'brand/agent_pi.png',
  ];
  for (const name of expected) assert.ok(workbenchFiles().has(name), name);
  assert.ok([...workbenchFiles()].some(name => /^vendor\/markdown-it-.*\.min\.js$/.test(name)));
  for (const name of workbenchFiles()) {
    assert.throws(() => run(() => good, undefined, () => listing(n => n !== name)), /Missing Android workbench/);
  }
  for (const rows of ['', listing(n => n.startsWith('mobile')),
    listing() + '\n' + listing(n => n === 'workbench.js'),
    listing().replace(/^ *123 /, '  0 '), listing().replace('assets/workbench/mobile.js', 'res/assets/workbench/mobile.js')]) {
    assert.throws(() => run(() => good, undefined, () => rows), /workbench/);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'last release');
  }
});

test('a stale signed build with matching version and all assets cannot replace the release', t => {
  const { run, dest } = fixture(t);
  const line = listing().split('\r\n').at(-1);
  const stale = listing().replace(current, current.replace(/^./, c => c === '0' ? '1' : '0'));
  for (const untrusted of [listing().replace(line, ''), stale, listing() + '\r\n' + line,
      listing().replace(line, line.replace('3  Deflate', '0  Deflate')), listing().replace(current + '.txt', current + '.bak')]) {
    assert.throws(() => run(() => good, undefined, () => untrusted), /source fingerprint/);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'last release');
  }
});

test('Android fingerprint includes equal-size edits, renames and shared UI but excludes test fixtures', t => {
  const { dir } = fixture(t);
  const write = (name, data) => {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  };
  write('android/release-inputs.txt', fs.readFileSync(path.join(__dirname, '../android/release-inputs.txt')));
  write('android/app/src/main/AndroidManifest.xml', '<manifest/>');
  write('kh-link-desktop/src/workbench.js', 'v1');
  const main = 'android/app/src/main/java/app/Voice.kt';
  write(main, 'old');
  const first = sourceFingerprint(dir);
  write('android/app/src/androidTest/java/app/Fixture.kt', 'new test');
  write('android/app/build/outputs/release/result.txt', 'output');
  assert.equal(sourceFingerprint(dir), first);
  write(main, 'new');
  assert.notEqual(sourceFingerprint(dir), first);
  write(main, 'old');
  write('kh-link-desktop/src/workbench.js', 'v2');
  assert.notEqual(sourceFingerprint(dir), first);
  write('kh-link-desktop/src/workbench.js', 'v1');
  assert.equal(sourceFingerprint(dir), first);
  fs.renameSync(path.join(dir, main), path.join(dir, main + '.moved'));
  assert.notEqual(sourceFingerprint(dir), first);
});

test('prefer the latest installed stable Android build tools with aapt2', t => {
  const { dir } = fixture(t);
  const exe = process.platform === 'win32' ? 'aapt2.exe' : 'aapt2';
  for (const version of ['35.9.0', '35.10.0', '36.0.0-rc1']) {
    const folder = path.join(dir, 'build-tools', version);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, exe), '');
  }
  assert.equal(findAapt({ ANDROID_HOME: dir }), path.join(dir, 'build-tools', '35.10.0', exe));
});
