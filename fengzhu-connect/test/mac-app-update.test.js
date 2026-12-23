const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { stageMacApp, designatedRequirement } = require('../src/self-update');
const { macHelperBin, legacyMacHelperBin } = require('../src/mac-helper-path');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pem = publicKey.export({ type: 'spki', format: 'pem' });
const SIGNED = 'identifier "vip.fengzhu.khlink" and certificate root = H"a4ab627de40201139d7d4bef7be84ea70efe10b7"';

function fakeFetch(files) {
  return async (url) => {
    const body = files[url];
    if (body === undefined) throw new Error(`no ${url}`);
    const bytes = Buffer.from(body);
    return { ok: true, status: 200, headers: { get: () => String(bytes.length) }, arrayBuffer: async () => bytes };
  };
}

function served(manifestObject) {
  const manifest = JSON.stringify(manifestObject);
  return { 'https://a/update-manifest.json': manifest, 'https://a/update-manifest.sig': crypto.sign(null, Buffer.from(manifest), privateKey) };
}

// plutil / codesign stand-ins: apps are directories holding an `info.json`.
function fakeRun({ requirements = {}, verifyFails = false } = {}) {
  return (cmd, args) => {
    if (cmd.endsWith('plutil')) {
      const plist = args[args.length - 1];
      const info = JSON.parse(fs.readFileSync(path.join(path.dirname(path.dirname(plist)), 'info.json'), 'utf8'));
      const value = info[args[1]];
      if (value === undefined) throw new Error('no key');
      return `${value}\n`;
    }
    if (cmd.endsWith('codesign') && args[0] === '--verify') { if (verifyFails) throw new Error('invalid'); return ''; }
    if (cmd.endsWith('codesign')) {
      const app = args[args.length - 1];
      return `Executable=${app}/Contents/MacOS/khLink\ndesignated => ${requirements[path.basename(path.dirname(app))] || requirements.default}\n`;
    }
    throw new Error(`unexpected ${cmd}`);
  };
}

function makeApp(dir, version, id = 'vip.fengzhu.khlink') {
  fs.mkdirSync(path.join(dir, 'Contents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'info.json'), JSON.stringify({ CFBundleShortVersionString: version, CFBundleIdentifier: id }));
}

function setup(t, { newVersion = '0.3.1', newId, requirements = { default: SIGNED }, verifyFails, installed = '0.3.0' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-macapp-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const appPath = path.join(root, 'Applications', 'khLink.app');
  makeApp(appPath, installed);
  const zip = Buffer.from(`zip ${newVersion}`);
  const sha256 = crypto.createHash('sha256').update(zip).digest('hex');
  const files = { ...served({ macApp: { version: newVersion, sha256, url: 'https://relay/app.zip', urls: ['https://cdn/app.zip'] } }), 'https://cdn/app.zip': zip };
  const unzip = (archive, into) => { assert.equal(fs.readFileSync(archive, 'utf8'), `zip ${newVersion}`); makeApp(path.join(into, 'khLink.app'), newVersion, newId); };
  const options = { appPath, workDir: path.join(root, 'work'), sources: ['https://a'], publicKey: pem, fetchFn: fakeFetch(files), unzip, run: fakeRun({ requirements, verifyFails }) };
  return { options, root };
}

test('mac app: a newer signed package is staged next to the installed app', async (t) => {
  const { options } = setup(t);
  const result = await stageMacApp(options);
  assert.equal(result.available, true);
  assert.equal(result.installed, '0.3.0');
  assert.equal(result.version, '0.3.1');
  assert.ok(fs.existsSync(path.join(result.staged, 'info.json')));
});

test('mac app: up to date, or no macApp entry yet', async (t) => {
  assert.deepEqual(await stageMacApp(setup(t, { installed: '0.3.1' }).options), { available: false, installed: '0.3.1', latest: '0.3.1' });
  const { options } = setup(t);
  options.fetchFn = fakeFetch(served({ windowsConnector: { version: '0.3.9' } }));
  assert.deepEqual(await stageMacApp(options), { available: false, installed: '0.3.0', latest: null });
});

test('mac app: a package with another signer, an ad hoc signature, another bundle id or a broken signature is refused', async (t) => {
  await assert.rejects(stageMacApp(setup(t, { requirements: { Applications: SIGNED, 'staged-app-0.3.1': SIGNED.replace('a4ab', 'ffff') } }).options), /签名与已安装的不一致/);
  await assert.rejects(stageMacApp(setup(t, { requirements: { Applications: SIGNED, 'staged-app-0.3.1': 'cdhash H"98a0"' } }).options), /签名与已安装的不一致/);
  await assert.rejects(stageMacApp(setup(t, { newId: 'com.example.other' }).options), /内容不完整/);
  await assert.rejects(stageMacApp(setup(t, { verifyFails: true }).options), /签名无效/);
});

test('mac app: an ad hoc installed app (test build) may be replaced by the signed release', async (t) => {
  const result = await stageMacApp(setup(t, { requirements: { Applications: 'cdhash H"98a0" or cdhash H"3df2"', 'staged-app-0.3.1': SIGNED } }).options);
  assert.equal(result.version, '0.3.1');
});

test('mac app: designated requirement is read from codesign output', () => {
  assert.equal(designatedRequirement('/Applications/khLink.app', fakeRun({ requirements: { default: SIGNED } })), SIGNED);
  assert.equal(designatedRequirement('/x.app', () => { throw Object.assign(new Error('x'), { stdout: '', stderr: 'not signed' }); }), '');
});

test('mac helper: KHLINK_HELPER_BIN, then the khLink app, then the helper built by older installs', () => {
  const home = '/Users/kh';
  const has = (...files) => (file) => files.includes(file);
  assert.equal(macHelperBin({ env: { KHLINK_HELPER_BIN: '/x/khLink' }, home, exists: has('/x/khLink', '/Applications/khLink.app/Contents/MacOS/khLink') }), '/x/khLink');
  assert.equal(macHelperBin({ env: {}, home, exists: has('/Applications/khLink.app/Contents/MacOS/khLink') }), '/Applications/khLink.app/Contents/MacOS/khLink');
  assert.equal(macHelperBin({ env: {}, home, exists: has() }), legacyMacHelperBin(home));
});
