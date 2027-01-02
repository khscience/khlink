'use strict';

// A desktop version can be rebuilt several times before release. The filename
// alone cannot identify the installer that contains the current UI and bridge.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, verify } = require('node:crypto');

const read = name => JSON.parse(fs.readFileSync(name, 'utf8').replace(/^\uFEFF/, ''));
const sha = name => createHash('sha256').update(fs.readFileSync(name)).digest('hex');

function digest(root, paths, ignore = new Set()) {
  const hash = createHash('sha256');
  function add(name) {
    if (ignore.has(name)) return;
    const file = path.join(root, name);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(file).sort()) add(name + '/' + child);
    } else if (stat.isFile()) {
      hash.update(name).update('\0').update(sha(file));
    } else throw Error('Not a regular build input: ' + name);
  }
  paths.forEach(add);
  return hash.digest('hex');
}

function connector(root) {
  const pkg = read(path.join(root, 'package.json'));
  // Use the connector's npm allowlist, including versioned native adapters.
  // Entries are literal files/directories, with explicit exclusions.
  if (pkg.name !== 'fengzhu-connect' || !pkg.version || !pkg.files?.includes('src') ||
      !pkg.files.includes('scripts') || pkg.files.some(p => !/^!?[\w.-]+(?:\/[\w.-]+)*$/.test(p) ||
        p.replace(/^!/, '').split('/').some(part => part === '.' || part === '..')))
    throw Error('Unexpected connector package or unsupported files list');
  const included = pkg.files.filter(p => !p.startsWith('!'));
  const excluded = new Set(pkg.files.filter(p => p.startsWith('!')).map(p => p.slice(1)));
  return { version: pkg.version, hash: digest(root, ['package.json', ...included], excluded) };
}

function snapshot(root, stage, explicit = false) {
  const source = connector(explicit ? stage : path.join(root, 'fengzhu-connect'));
  if (stage && !explicit) {
    const payload = connector(stage);
    if (source.version !== payload.version || source.hash !== payload.hash)
      throw Error('Packaged connector differs from workspace. Rebuild from workspace.');
  }
  const app = path.join(root, 'kh-link-desktop/src-tauri');
  const version = read(path.join(app, 'tauri.conf.json')).version;
  const desktop = digest(root, [
    'kh-link-desktop/src',
    ...['src', 'capabilities', 'icons', 'Cargo.lock', 'Cargo.toml', '.cargo/config.toml', 'build.rs',
      'installer.nsh', 'tauri.conf.json', 'tauri.combined.conf.json'].map(p => 'kh-link-desktop/src-tauri/' + p),
    'ops/claude-switch', 'ops/codex-switch', 'ops/connector-task.ps1', 'ops/run-program-hidden.vbs',
    'ops/freefall-guard/main.rs', 'ops/build-freefall-guard.ps1', 'ops/skydive-mic/launch.rs', 'ops/build-skydive-mic.ps1', 'ops/build-combined-installer.ps1',
  ]);
  const inputs = { version, desktop, connector: source };
  if (explicit) {
    // Tauri copies account tools directly from the workspace, even when the
    // connector comes from a tarball. Preserve comparison builds, but never
    // mistake their mixed resources for a publishable workspace snapshot.
    const resources = read(path.join(app, 'tauri.combined.conf.json')).bundle.resources;
    const prefix = '../../fengzhu-connect/';
    for (const name of Object.keys(resources).filter(key => key.startsWith(prefix)).sort()) {
      const local = sha(path.join(app, name));
      const packaged = path.join(stage, name.slice(prefix.length));
      if (!fs.existsSync(packaged) || sha(packaged) !== local)
        (inputs.comparisonOnly ??= []).push([name, local]);
    }
  }
  return JSON.stringify(inputs);
}

function seal(root, stage, installer, before, explicit = false) {
  const current = snapshot(root, stage, explicit);
  if (before !== current) throw Error('Desktop or connector changed while building. Rebuild the installer.');
  fs.writeFileSync(installer + '.build.json', JSON.stringify({ inputs: JSON.parse(current), sha256: sha(installer) }) + '\n');
}

function select(root, candidates, destination) {
  const current = snapshot(root);
  for (const file of candidates) {
    if (!file || !fs.existsSync(file)) continue;
    let stamp;
    try { stamp = read(file + '.build.json'); }
    catch { continue; }
    if (!stamp || JSON.stringify(stamp.inputs) !== current) continue;
    // Check the exact bytes that will be published, even if a concurrent
    // rebuild replaces the selected path after the multi-target preflight.
    let bytes;
    try { bytes = fs.readFileSync(file); }
    catch { continue; }
    if (stamp.sha256 !== createHash('sha256').update(bytes).digest('hex')) continue;
    if (destination) fs.writeFileSync(destination, bytes);
    return file;
  }
  throw Error('No desktop installer matches the current source and hash. Run ops/build-combined-installer.ps1.');
}

// A locally sealed build can have the exact same name and version as the
// public release. Pin upgrade tests to signed manifest bytes instead.
function stagePublic(root, manifest, signature, installer, directory) {
  const bytes = fs.readFileSync(manifest);
  const sig = fs.readFileSync(signature);
  const key = fs.readFileSync(path.join(root, 'releases/update-signing-public.pem'));
  const raw = sig.length === 64 ? sig : Buffer.from(sig.toString().trim(), 'base64');
  if (!verify(null, bytes, key, raw)) throw Error('Invalid update manifest signature');
  const { channel, windowsDesktop } = JSON.parse(bytes);
  const { version, sha256 } = windowsDesktop || {};
  if (channel !== 'stable' || typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version))
    throw Error('Missing stable Windows desktop release');
  const data = fs.readFileSync(installer);
  if (createHash('sha256').update(data).digest('hex') !== sha256)
    throw Error('Expected the published installer for ' + version);
  const file = path.join(directory, `khLink_${version}_x64-setup.exe`);
  fs.writeFileSync(file, data, { flag: 'wx' });
  return { version, sha256, file };
}

if (require.main === module) {
  const [op, ...args] = process.argv.slice(2);
  const root = path.resolve(__dirname, '..');
  if (op === 'snapshot') console.log(Buffer.from(snapshot(root, args[0], args[1] === 'explicit')).toString('base64'));
  else if (op === 'seal') seal(root, args[0], args[1], Buffer.from(args[2], 'base64').toString(), args[3] === 'explicit');
  else if (op === 'select') console.log(select(root, args));
  else if (op === 'copy' && args.length === 2) select(root, [args[0]], args[1]);
  else if (op === 'stage-public' && args.length === 4) console.log(JSON.stringify(stagePublic(root, ...args)));
  else throw Error('Expected snapshot, seal, select, copy <installer> <destination> or stage-public <manifest> <signature> <installer> <directory>');
}
module.exports = { connector, snapshot, seal, select, stagePublic };
