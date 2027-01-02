'use strict';

// build.gradle.kts describes the next APK, not necessarily the one left in
// build/outputs. Inspect the compiled manifest before updating any release file.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function findAapt(env = process.env) {
  const exe = process.platform === 'win32' ? 'aapt2.exe' : 'aapt2';
  const sdks = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT];
  if (env.LOCALAPPDATA) sdks.push(path.join(env.LOCALAPPDATA, 'Android/Sdk'));
  if (env.HOME) sdks.push(path.join(env.HOME, 'Android/Sdk'), path.join(env.HOME, 'Library/Android/sdk'));
  for (const sdk of sdks.filter(Boolean)) {
    const tools = path.join(sdk, 'build-tools');
    if (!fs.existsSync(tools)) continue;
    const versions = fs.readdirSync(tools).filter(v => /^\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    for (const version of versions) {
      const candidate = path.join(tools, version, exe);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return exe; // Also support build-tools on PATH.
}

function inspect(apk) {
  try {
    return execFileSync(findAapt(), ['dump', 'badging', apk], {
      encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
    });
  } catch (err) {
    if (err.code === 'ENOENT') throw Error('Missing aapt2. Set ANDROID_HOME or put Android build-tools on PATH.');
    throw err;
  }
}

// Public certificate of the Android distribution (verified on builds 505
// and 507). Key rotation requires testing an in-place upgrade before changing it.
const RELEASE_CERT = '4b4dee556e8166c6252e5637d9c121331b614a16f413d05351ae561ff20008f4';

function inspectSignature(apk) {
  const aapt = findAapt();
  const dirs = path.isAbsolute(aapt) ? [path.dirname(aapt)] :
    (process.env.PATH || '').split(path.delimiter).filter(dir => path.isAbsolute(dir));
  const options = { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] };
  const args = ['verify', '--print-certs', path.resolve(apk)];
  // Use the SDK jar directly on Windows. The .bat wrapper would require a
  // shell and reinterpret special characters in the installation path.
  if (process.platform === 'win32') {
    const jar = dirs.map(dir => path.join(dir, 'lib/apksigner.jar')).find(file => fs.existsSync(file));
    if (!jar) throw Error('Missing apksigner.jar. Install Android SDK build-tools and set ANDROID_HOME.');
    const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin/java.exe') : 'java.exe';
    return execFileSync(java, ['-jar', jar, ...args], options);
  }
  const signer = dirs.map(dir => path.join(dir, 'apksigner')).find(file => fs.existsSync(file));
  return execFileSync(signer || 'apksigner', args, options);
}

// The app uses shared desktop scripts even when Gradle is run in android/.
// Check the packaged files too: a previously built APK may predate the guard.
function workbenchFiles() {
  const mobile = path.join(__dirname, '../android/app/src/main/assets/workbench');
  const desktop = path.join(__dirname, '../kh-link-desktop/src');
  const page = fs.readFileSync(path.join(mobile, 'mobile.html'), 'utf8');
  const script = fs.readFileSync(path.join(desktop, 'workbench.js'), 'utf8');
  const files = new Set(['mobile.html', 'workbench.js', 'vendor/markdown-it.LICENSE']);
  for (const ref of page.matchAll(/(?:src|href)=["']([^"']+)["']/g)) files.add(ref[1]);
  for (const ref of script.matchAll(/brand\/agent_[a-z0-9_]+\.png/g)) files.add(ref[0]);
  if (!files.has('mobile.js') || !script.trim()) throw Error('Incomplete workbench sources');
  return files;
}

function inspectAssets(apk) {
  const aapt = findAapt().replace(/aapt2(\.exe)?$/, 'aapt$1');
  return execFileSync(aapt, ['list', '-v', path.resolve(apk)], {
    encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
  });
}

function verifyWorkbench(listing) {
  const needed = workbenchFiles();
  const seen = new Set();
  for (const line of listing.split(/\r?\n/)) {
    const entry = line.match(/^\s*(\d+)\s+.*\sassets\/workbench\/(\S+)\s*$/);
    if (!entry) continue;
    const name = entry[2];
    if (seen.has(name) || Number(entry[1]) === 0) throw Error('Duplicate or empty workbench asset: ' + name);
    seen.add(name);
    needed.delete(name);
  }
  if (needed.size) throw Error('Missing Android workbench assets: ' + [...needed].join(', '));
}

// A previous signed candidate can have the same version and all of the
// expected asset names. Match the build's runtime inputs, not its filename.
function sourceFingerprint(root = path.resolve(__dirname, '..')) {
  const globs = fs.readFileSync(path.join(root, 'android/release-inputs.txt'), 'utf8')
    .split(/\r?\n/).filter(s => s.trim());
  const names = new Set();
  for (const match of fs.globSync(globs, { cwd: root })) {
    const name = match.split(path.sep).join('/');
    const st = fs.lstatSync(path.join(root, name));
    if (st.isDirectory()) continue;
    if (!st.isFile()) throw Error('Unexpected Android build input: ' + name);
    names.add(name);
  }
  if (!names.has('android/app/src/main/AndroidManifest.xml') || !names.has('kh-link-desktop/src/workbench.js'))
    throw Error('Incomplete Android build inputs');
  const hash = createHash('sha256');
  for (const name of [...names].sort()) {
    const bytes = fs.readFileSync(path.join(root, name));
    hash.update(name).update('\0').update(createHash('sha256').update(bytes).digest());
  }
  return hash.digest('hex');
}

function verifySourceStamp(listing) {
  const rows = listing.split(/\r?\n/).filter(line => /\sassets\/khlink-source-/.test(line));
  const stamp = rows.length === 1 && rows[0].match(/^\s*[1-9]\d*\s+.*\sassets\/khlink-source-([a-f0-9]{64})\.txt\s*$/);
  if (!stamp || stamp[1] !== sourceFingerprint())
    throw Error('APK source fingerprint missing or different. Rebuild :app:assembleRelease from this checkout.');
}

function verifyApk(apk, version, code, output, dump = inspect, signature = inspectSignature, assets = inspectAssets) {
  const bytes = fs.readFileSync(apk);
  const badging = dump(apk);
  const lines = badging.split(/\r?\n/).filter(line => line.startsWith('package: '));
  const field = key => lines[0]?.match(new RegExp(" " + key + "='([^']*)'"))?.[1];
  const id = field('name');
  const actual = field('versionName');
  const build = field('versionCode');
  if (lines.length !== 1 || id !== 'vip.fengzhu.bridge' || !version || actual !== version ||
      !/^[1-9]\d*$/.test(code) || build !== code || /^application-debuggable(?:\s|:|$)/m.test(badging)) {
    throw Error('Expected khLink release ' + version + ' (' + code + '), found ' +
      id + ' ' + actual + ' (' + build + ') or debug build. Rebuild :app:assembleRelease.');
  }
  const signers = signature(apk).split(/\r?\n/).filter(line => /^Signer #\d+ certificate SHA-256 digest:/.test(line));
  if (signers.length !== 1 || signers[0].trim().toLowerCase() !== 'signer #1 certificate sha-256 digest: ' + RELEASE_CERT) {
    throw Error('Unexpected khLink signing certificate. Use the Android distribution key.');
  }
  const listing = assets(apk);
  verifyWorkbench(listing);
  verifySourceStamp(listing);
  if (!bytes.equals(fs.readFileSync(apk))) throw Error('APK changed during verification. Try again.');
  if (output) fs.writeFileSync(output, bytes);
}

if (require.main === module) {
  const [apk, version, code, output] = process.argv.slice(2);
  verifyApk(apk, version, code, output);
}
module.exports = { sourceFingerprint, verifyApk, findAapt, workbenchFiles, verifyWorkbench, inspectAssets };
