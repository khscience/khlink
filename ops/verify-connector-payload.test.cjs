'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { verifyPayload } = require('./verify-connector-payload.cjs');

function stage(t, missing = '') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-install-check-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const connector = path.join(root, 'connector');
  function write(name, data) {
    const file = path.join(connector, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
  function dep(name, deps, prefix = '') {
    const dir = prefix + 'node_modules/' + name;
    write(dir + '/package.json', JSON.stringify({ name, main: 'index.js', dependencies: deps }));
    write(dir + '/index.js', 'throw Error("must not execute packaged code")');
  }
  write('package.json', '{}');
  write('src/cli.js', '');
  for (const name of ['ws', 'werift', '@primno/dpapi', 'libsodium-wrappers-sumo']) {
    if (name !== missing) dep(name, name === 'werift' ? { buffer: '1' } : {});
  }
  if (missing !== 'buffer') dep('buffer', {}, 'node_modules/werift/');
  return { connector, dep, write, check: () => verifyPayload(connector) };
}

test('packaged direct and nested dependencies resolve without executing their code', t => {
  stage(t).check();
});

test('a hoisted development package must not mask missing production files', t => {
  const fixture = stage(t, 'ws');
  fixture.dep('ws', {}, '../');
  assert.ok(createRequire(path.join(fixture.connector, 'src/cli.js')).resolve('ws'));
  assert.throws(fixture.check, /outside the installer/);
});

test('an indirect dependency named like a Node builtin must also be packaged', t => {
  const fixture = stage(t, 'buffer');
  assert.throws(fixture.check, /Missing connector dependency: buffer/);
  fixture.dep('buffer');
  fixture.check();
});

test('indirect package manifests cannot replace executable entries, including Node builtins', t => {
  const { connector, check, write, dep } = stage(t);
  const buffer = 'node_modules/werift/node_modules/buffer/';
  fs.unlinkSync(path.join(connector, buffer, 'index.js'));
  assert.throws(check, /Missing connector entry: buffer/);
  write(buffer + 'index.js', 'throw Error("do not execute")');
  write(buffer + 'package.json', JSON.stringify({ name: 'buffer', main: './index',
    dependencies: { helper: '1', '@types/example': '1' } }));
  dep('helper');
  write('node_modules/@types/example/package.json', '{"types":"index.d.ts"}');
  check();
  fs.unlinkSync(path.join(connector, 'node_modules/helper/index.js'));
  dep('helper', {}, '../');
  assert.throws(check, /Missing connector entry: helper/);
});

test('Windows payload must ship the native DPAPI binding for its own Node architecture', t => {
  const { check, write } = stage(t);
  function image(machine) {
    const data = Buffer.alloc(1024);
    data.write('MZ');
    data.writeUInt32LE(128, 60);
    data.write('PE', 128);
    data.writeUInt16LE(machine, 132);
    return data;
  }
  const x64 = 0x8664, arm64 = 0xaa64;
  const prefix = 'node_modules/@primno/dpapi/prebuilds/win32-';
  write('node.exe', image(x64));
  write(prefix + 'arm64/@primno+dpapi.node', image(arm64));
  assert.throws(check, /DPAPI.*x64/);
  write(prefix + 'x64/@primno+dpapi.node', image(arm64));
  assert.throws(check, /DPAPI.*x64/);
  write(prefix + 'x64/@primno+dpapi.node', image(x64));
  check();
  write('node.exe', image(arm64));
  check();
  write('node.exe', 'invalid');
  assert.throws(check, /node.exe/);
});

test('packaging catches missing Freefall modules and stale compiled panel code', t => {
  const { write, check } = stage(t);
  write('src/skydive-share.js', "require('./freefall')");
  write('src/freefall.js', '');
  assert.throws(check, /freefall-voice/);
  write('src/freefall-voice.js', '');
  write('src/skydive-account.js', "require('./freefall-mac')");
  assert.throws(check, /freefall-mac/);
  write('src/freefall-mac.js', '');
  for (const name of ['skydive-share.ps1', 'Skydive-Manage.cmd', 'khLink-SkydiveMic.exe']) write('scripts/' + name, 'demo');
  const names = ['SkydiveShare', 'SkydiveMic', 'SkydivePanel', 'SkydiveTrust', 'SkydiveAudio'];
  for (const name of names) write('scripts/' + name + '.cs', '\uFEFF' + name + '\r\n');
  const digest = x => createHash('sha256').update(x).digest('base64');
  const source = names.map(name => name + '\n').join('\n');
  write('scripts/khLink-SkydiveShare.dll', 'demo');
  write('scripts/khLink-SkydiveShare.dll.sha256', digest(source) + ' ' + digest('demo'));
  check();
  write('src/freefall.js', "const name = 'khLink-Freefall.exe';");
  assert.throws(check, /khLink-Freefall.exe/);
  write('scripts/khLink-Freefall.exe', 'bad');
  assert.throws(check, /Invalid Freefall guard/);
  write('scripts/khLink-Freefall.exe', 'MZ' + 'x'.repeat(1024));
  assert.throws(check, /khLink-Freefall.LICENSE/);
  write('scripts/khLink-Freefall.LICENSE.txt', 'Freefall contributors');
  check();
  write('scripts/SkydivePanel.cs', 'changed');
  assert.throws(check, /Rebuild/);
});

test('a partially packaged phone remote cannot pass verification before its first connection', t => {
  const { write, check } = stage(t);
  write('src/cli.js', "require('./connector')");
  write('src/connector.js', 'function onPhone() { return require( "./skydive-account" ); }');
  assert.throws(check, /skydive-account/);
  write('src/skydive-account.js', "require('./skydive-share')");
  assert.throws(check, /skydive-share/);
  write('src/skydive-share.js', "require('./skydive-adpcm');");
  assert.throws(check, /skydive-adpcm/);
});

test('follows literal imports, including cycles and nested modules, without running them', t => {
  const { write, check } = stage(t);
  write('src/cli.js', "throw Error('do not execute'); require('./protocol/remote.js')");
  write('src/protocol/remote.js', "require('../cli'); require('./preview')");
  assert.throws(check, /preview/);
  write('src/protocol/preview.js', "require('./remote')");
  check();
});

test('standalone update checks its own tarball before recording its URL', t => {
  const { execFileSync } = require('node:child_process');
  const { verifyArchive } = require('./verify-connector-payload.cjs');
  const { connector, write } = stage(t);
  const archive = path.join(connector, 'published.tgz');
  write('package/src/cli.js', "require('./skydive-account')");
  const pack = () => execFileSync('tar', ['-czf', 'published.tgz', 'package'], { cwd: connector, windowsHide: true });
  pack();
  write('package/src/skydive-account.js', 'throw Error("do not run")');
  assert.throws(() => verifyArchive(archive), /skydive-account/);
  pack();
  verifyArchive(archive);
  const release = fs.readFileSync(path.join(__dirname, 'publish-release.sh'), 'utf8');
  const verify = release.indexOf('verify-connector-payload.cjs" --archive "$tgz"');
  assert.ok(verify > release.indexOf('npm pack --loglevel=error') && verify < release.indexOf('m.windowsConnector='));
});

test('release scripts copied from Windows stay usable by Bash on Linux and macOS', () => {
  for (const file of ['ops/publish-release.sh', 'ops/build-mac-release.sh',
    'fengzhu-connect/macos-adapter/build.sh', 'fengzhu-connect/macos-adapter/build-app.sh',
    'fengzhu-connect/macos-adapter/package-mac.sh']) {
    const bytes = fs.readFileSync(path.resolve(__dirname, '..', file));
    assert.ok(!bytes.includes(13), file + ' must use LF endings');
  }
});

test('a mixed update rejects a different helper or source in the same-version connector archive', t => {
  const { execFileSync } = require('node:child_process');
  const { verifyArchive } = require('./verify-connector-payload.cjs');
  const desktop = require('./desktop-build.cjs');
  const { connector, write } = stage(t);
  const archive = path.join(connector, 'published.tgz');
  const setup = path.join(connector, 'desktop setup.exe');
  const pack = () => execFileSync('tar', ['-czf', 'published.tgz', 'package'], { cwd: connector, windowsHide: true });
  write('package/package.json', JSON.stringify({ name: 'fengzhu-connect', version: '0.4.54', files: ['src', 'scripts'] }));
  write('package/src/cli.js', 'throw Error("do not run")');
  write('package/scripts/khLink-Freefall.exe', 'sealed');
  const expected = desktop.connector(path.join(connector, 'package'));
  write('desktop setup.exe.build.json', JSON.stringify({ inputs: { connector: expected } }));
  pack();
  verifyArchive(archive, setup);
  for (const file of ['scripts/khLink-Freefall.exe', 'src/cli.js']) {
    const original = fs.readFileSync(path.join(connector, 'package', file));
    write('package/' + file, 'changed');
    pack();
    verifyArchive(archive);
    assert.throws(() => verifyArchive(archive, setup), /differs from desktop/);
    write('package/' + file, original);
  }
});
