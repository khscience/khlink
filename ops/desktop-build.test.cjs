'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { snapshot, seal, select, stagePublic } = require('./desktop-build.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khLink 组合包-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, bytes) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return file;
  };
  const manifest = { name: 'fengzhu-connect', version: '0.4.38', files: ['src', 'scripts', '!scripts/unused'] };
  for (const folder of ['fengzhu-connect', 'stage']) {
    write(folder + '/package.json', JSON.stringify(manifest));
    write(folder + '/src/freefall-mac.js', 'new');
    write(folder + '/src/codex-account-usage.js', 'new');
    write(folder + '/scripts/SkydivePanel.cs', 'new');
  }
  const stage = path.join(root, 'stage');
  write('fengzhu-connect/scripts/unused', 'not in npm archive');
  write('kh-link-desktop/src/index.html', 'new');
  for (const file of ['src/main.rs', 'capabilities/default.json', 'icons/icon.ico', 'Cargo.lock',
    'Cargo.toml', '.cargo/config.toml', 'build.rs', 'installer.nsh'])
    write('kh-link-desktop/src-tauri/' + file, 'same');
  write('kh-link-desktop/src-tauri/tauri.combined.conf.json', JSON.stringify({
    bundle: { resources: { '../../fengzhu-connect/src/codex-account-usage.js': 'codex-switch/codex-account-usage.js' } },
  }));
  write('kh-link-desktop/src-tauri/tauri.conf.json', '{"version":"0.4.28"}');
  for (const file of ['claude-switch/run.ps1', 'codex-switch/run.ps1', 'connector-task.ps1',
    'run-program-hidden.vbs', 'freefall-guard/main.rs', 'build-freefall-guard.ps1', 'skydive-mic/launch.rs', 'build-skydive-mic.ps1', 'build-combined-installer.ps1'])
    write('ops/' + file, 'same');
  const name = 'khLink_0.4.28_x64-setup.exe';
  const installer = write('bundle/' + name, Buffer.from([0, 0xff, 0x12]));
  const before = snapshot(root, stage);
  return { root, stage, before, installer, manifest, write, name };
}

test('same version cannot hide missing, extra or outdated connector files', t => {
  const { root, stage, write } = fixture(t);
  write('stage/src/freefall-mac.js', 'old');
  assert.throws(() => snapshot(root, stage), /differs/);
  fs.unlinkSync(path.join(stage, 'src/freefall-mac.js'));
  assert.throws(() => snapshot(root, stage), /differs/);
  write('stage/src/freefall-mac.js', 'new');
  write('stage/scripts/unwanted.cmd', 'old');
  assert.throws(() => snapshot(root, stage), /differs/);
});

test('desktop changed during packaging cannot receive a build stamp', t => {
  const { root, stage, before, installer, write } = fixture(t);
  write('kh-link-desktop/src/index.html', 'changed');
  assert.throws(() => seal(root, stage, installer, before), /changed while building/);
  assert.equal(fs.existsSync(installer + '.build.json'), false);
});

test('explicit old connector can be packaged for comparison but cannot be published', t => {
  const { root, stage, installer, manifest, write } = fixture(t);
  write('stage/package.json', JSON.stringify({ ...manifest, version: '0.4.34' }));
  seal(root, stage, installer, snapshot(root, stage, true), true);
  assert.throws(() => select(root, [installer]), /No desktop installer/);
});

test('an explicit package cannot hide stale files copied separately to account tools', t => {
  const { root, stage, installer, write } = fixture(t);
  const shared = 'fengzhu-connect/src/codex-account-usage.js';
  const initial = snapshot(root, stage, true);
  write(shared, 'stale account resource');
  assert.throws(() => seal(root, stage, installer, initial, true), /changed while building/);
  seal(root, stage, installer, snapshot(root, stage, true), true);
  // After a source refresh the workspace now matches the embedded connector,
  // but the separately packaged tool still has its stale copy.
  write(shared, 'new');
  assert.throws(() => select(root, [installer]), /No desktop installer/);
  seal(root, stage, installer, snapshot(root, stage, true), true);
  assert.equal(select(root, [installer]), installer);
});

test('a stale installer in a preferred directory must not shadow a current build', t => {
  const { root, stage, installer, write, name } = fixture(t);
  const wrong = write('first/' + name, 'old bundle');
  seal(root, stage, wrong, snapshot(root, stage));
  write('kh-link-desktop/src/index.html', 'another build, same version');
  seal(root, stage, installer, snapshot(root, stage));
  const broken = write('second/' + name, 'broken stamp');
  fs.writeFileSync(broken + '.build.json', '{');
  const unsigned = write('third/' + name, 'missing stamp');
  assert.throws(() => select(root, [wrong, broken, unsigned]), /No desktop installer/);
  assert.equal(select(root, ['', wrong, broken, unsigned, installer]), installer);
  write('fengzhu-connect/scripts/SkydivePanel.cs', 'even newer');
  assert.throws(() => select(root, [wrong, installer]), /No desktop installer/);
});

test('copy checks the actual bytes again after preflight and preserves the destination on mismatch', t => {
  const { root, stage, before, installer, write, name } = fixture(t);
  seal(root, stage, installer, before);
  const selected = select(root, [installer]);
  const dest = write('release/' + name, 'old release');
  select(root, [selected], dest);
  const expected = fs.readFileSync(installer);
  assert.deepEqual(fs.readFileSync(dest), expected);
  fs.writeFileSync(selected, Buffer.from([0, 0xff, 0x13]));
  assert.throws(() => select(root, [selected], dest), /No desktop installer/);
  assert.deepEqual(fs.readFileSync(dest), expected);
});

test('mixed release checks desktop before preparing any Android or connector updates', () => {
  const script = fs.readFileSync(path.join(__dirname, 'publish-release.sh'), 'utf8');
  const preflight = script.indexOf('desktop-build.cjs" select');
  assert.ok(preflight > 0 && preflight < script.indexOf('if [ "$android" = 1 ]; then'));
  assert.ok(preflight < script.indexOf('if [ "$connector" = 1 ]; then'));
  assert.match(script, /desktop-build\.cjs" copy "\$setup_src" "\$setup"/);
});

test('Git Bash preflight rejects a stale desktop before a mixed run can change files', t => {
  const { spawnSync } = require('node:child_process');
  const bash = process.platform === 'win32' ? path.join(process.env.ProgramFiles, 'Git/bin/bash.exe') : '/bin/bash';
  if (!fs.existsSync(bash)) return t.skip('bash unavailable');
  const { root, stage, installer, before, write } = fixture(t);
  write('ops/desktop-build.cjs', fs.readFileSync(path.join(__dirname, 'desktop-build.cjs')));
  const script = fs.readFileSync(path.join(__dirname, 'publish-release.sh'), 'utf8').replace(/\r\n/g, '\n');
  const start = script.indexOf('# Check the desktop');
  const end = script.indexOf('if [ "$android" = 1 ]; then');
  assert.ok(start > 0 && end > start);
  // Only exercise the local read-only preflight. No network, keys or release files.
  const preflight = [
    'set -euo pipefail', 'ROOT="$1"', 'desktop=1', 'android=1', 'CARGO_TARGET_DIR=""',
    'KHLINK_LOCAL_INSTALLERS="$ROOT/bundle"', 'notes() { echo "test"; }',
    script.slice(start, end), 'echo "ready: $setup_src"',
  ].join('\n');
  const check = () => spawnSync(bash, ['-c', preflight, '--', root.replace(/\\/g, '/')], { cwd: root, encoding: 'utf8' });
  const stale = check();
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /No desktop installer/);
  assert.doesNotMatch(stale.stdout, /ready:/);
  seal(root, stage, installer, before);
  const fresh = check();
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.match(fresh.stdout, /ready: .*khLink_0\.4\.28_x64-setup\.exe/);
});

test('NSIS build retries once on a locked bundle marker and refuses repeated warnings', {
  skip: process.platform !== 'win32',
}, () => {
  const script = fs.readFileSync(path.join(__dirname, 'build-combined-installer.ps1'), 'utf8').replace(/\r\n/g, '\n');
  const start = script.indexOf("  foreach ($action in 'build', 'bundle')");
  const end = script.indexOf('\n} finally {', start);
  assert.ok(start > 0 && end > start);
  const program = [
    "$ErrorActionPreference = 'Continue'",
    'function Start-Sleep {}',
    'function npx.cmd {',
    '  $script:attempts += $args[2]',
    '  $script:LASTEXITCODE = 0',
    "  if ($scenario -eq 'error') { $script:LASTEXITCODE = 1; return }",
    "  if ($scenario -eq 'locked' -or ($scenario -eq 'retry' -and $args[2] -eq 'build')) {",
    "    Write-Error 'Warn Failed to add bundler type to the binary: os error 32'",
    '  }',
    '}',
    "foreach ($scenario in 'ok', 'retry', 'locked', 'error') {",
    '  $attempts = @()',
    '  try {',
    script.slice(start, end),
    "    $outcome = 'allowed'",
    "  } catch { $outcome = 'rejected' }",
    '  Write-Output "$scenario $attempts $outcome"',
    '}',
  ].join('\n');
  const result = require('node:child_process').spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(program, 'utf16le').toString('base64'),
  ], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /ok build allowed/);
  assert.match(result.stdout, /retry build bundle allowed/);
  assert.match(result.stdout, /locked build bundle rejected/);
  assert.match(result.stdout, /error build rejected/);
});

function signedBaseline(t) {
  const { generateKeyPairSync, sign, createHash } = require('node:crypto');
  const { root, installer, write, name } = fixture(t);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  write('releases/update-signing-public.pem', publicKey.export({ type: 'spki', format: 'pem' }));
  const bytes = Buffer.from(JSON.stringify({
    channel: 'stable', windowsDesktop: {
      version: '0.4.28', sha256: createHash('sha256').update(fs.readFileSync(installer)).digest('hex'),
    },
  }));
  const manifest = write('update-manifest.json', bytes);
  const signature = write('update-manifest.sig', sign(null, bytes, privateKey));
  const output = path.join(root, name);
  const stage = () => stagePublic(root, manifest, signature, installer, root);
  return { manifest, signature, installer, output, stage };
}

test('only the exact signed Windows installer can be staged for an upgrade test', t => {
  const { stage, installer, output } = signedBaseline(t);
  assert.equal(stage().version, '0.4.28');
  assert.deepEqual(fs.readFileSync(output), fs.readFileSync(installer));
  assert.throws(stage, { code: 'EEXIST' });
});

test('same filename and matching local build stamp cannot substitute for published bytes', t => {
  const { stage, installer, output } = signedBaseline(t);
  fs.appendFileSync(installer, 'rebuilt');
  const sha256 = require('node:crypto').createHash('sha256').update(fs.readFileSync(installer)).digest('hex');
  fs.writeFileSync(installer + '.build.json', JSON.stringify({ inputs: { version: '0.4.28' }, sha256 }));
  assert.throws(stage, /published installer/);
  assert.equal(fs.existsSync(output), false);
});

test('a modified manifest fails before staging even when its installer digest matches', t => {
  const { stage, manifest, output } = signedBaseline(t);
  fs.appendFileSync(manifest, ' ');
  assert.throws(stage, /signature/);
  assert.equal(fs.existsSync(output), false);
});

test('upgrade baseline accepts a mirror signature encoded in base64', t => {
  const { stage, signature } = signedBaseline(t);
  fs.writeFileSync(signature, fs.readFileSync(signature).toString('base64') + '\n');
  assert.equal(stage().version, '0.4.28');
});

test('a mixed release reuses the sealed Freefall guard, while a connector-only release builds it', t => {
  const { spawnSync } = require('node:child_process');
  const bash = process.platform === 'win32' ? path.join(process.env.ProgramFiles, 'Git/bin/bash.exe') : '/bin/bash';
  if (!fs.existsSync(bash)) return t.skip('bash unavailable');
  const { root, stage, installer, write } = fixture(t);
  write('stage/scripts/khLink-Freefall.exe', 'sealed');
  const guard = write('fengzhu-connect/scripts/khLink-Freefall.exe', 'sealed');
  seal(root, stage, installer, snapshot(root, stage));
  const script = fs.readFileSync(path.join(__dirname, 'publish-release.sh'), 'utf8').replace(/\r\n/g, '\n');
  const start = script.indexOf('  sky="$ROOT/fengzhu-connect/scripts"');
  const end = script.indexOf('  # Not --silent:', start);
  assert.ok(start > 0 && end > start);
  const run = desktop => {
    const code = 'set -eu\nROOT="$1"; desktop="$2"; setup_src="$ROOT/desktop setup.exe"\npowershell.exe() { printf rebuilt > "$sky/khLink-Freefall.exe"; }\n';
    const verify = script.split('\n').find(line => line.includes('verify-connector-payload.cjs" --archive'));
    const check = '\ntgz=connector.tgz\nnode() { shift; printf "%s\\n" "$@"; }\n' + verify;
    const r = spawnSync(bash, ['-c', code + script.slice(start, end) + check, '--', root.replace(/\\/g, '/'), desktop],
      { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const expected = ['--archive', 'connector.tgz'];
    if (desktop === '1') expected.push('--desktop', root.replace(/\\/g, '/') + '/desktop setup.exe');
    assert.deepEqual(r.stdout.trim().split(/\r?\n/), expected);
  };
  run('1');
  assert.equal(fs.readFileSync(guard, 'utf8'), 'sealed');
  assert.equal(select(root, [installer]), installer);
  run('0');
  assert.equal(fs.readFileSync(guard, 'utf8'), 'rebuilt');
  assert.throws(() => select(root, [installer]), /No desktop installer/);
});
