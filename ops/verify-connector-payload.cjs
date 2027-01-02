'use strict';

// The staged connector sits under the development checkout. An ordinary
// require.resolve() may silently pick up packages from that checkout.
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');

function inside(root, file) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

// DPAPI catches binding load errors at startup. Missing or mismatched binaries
// otherwise surface only when an account needs to save or restore a secret.
function machine(file) {
  const fd = fs.openSync(file, 'r');
  const header = Buffer.alloc(64);
  try {
    if (fs.readSync(fd, header, 0, 64, 0) === 64 && header.readUInt16LE(0) === 0x5a4d) {
      const offset = header.readUInt32LE(60);
      if (fs.readSync(fd, header, 0, 6, offset) === 6 && header.readUInt32LE(0) === 0x4550)
        return header.readUInt16LE(4);
    }
    return null;
  } finally { fs.closeSync(fd); }
}

function verifyInstalledDependencies(root, entry, local, read) {
  const resolve = createRequire(entry).resolve;
  const required = new Set(['ws', 'werift', '@primno/dpapi', 'libsodium-wrappers-sumo']);
  for (const name of Object.keys(JSON.parse(read('package.json')).dependencies || {})) required.add(name);
  for (const name of required) local(resolve(name));

  // Inspect package declarations without executing their code. Keep optional
  // platform-specific modules optional; nested dependencies may be hoisted.
  const seen = new Set();
  function visit(parent, names) {
    const from = createRequire(parent);
    for (const name of names) {
      const manifest = from.resolve.paths(name + '/package.json').map(dir => path.join(dir, name, 'package.json'))
        .find(candidate => inside(root, candidate) && fs.existsSync(candidate));
      if (!manifest) throw Error('Missing connector dependency: ' + name);
      const real = local(manifest);
      if (seen.has(real)) continue;
      seen.add(real);
      const pkg = JSON.parse(fs.readFileSync(real, 'utf8'));
      // Check declared runtime entries from the package directory itself.
      // Bare resolution of e.g. 'buffer' returns a builtin even with no files.
      // Types-only packages may legitimately omit main.
      if (pkg.main) {
        const target = path.resolve(path.dirname(real), pkg.main);
        if (!inside(root, target)) throw Error('Connector entry outside the installer: ' + name);
        try {
          // Recheck the returned path even if Node cached a prior resolution.
          local(from.resolve(target));
        } catch (error) {
          if (!['ENOENT', 'MODULE_NOT_FOUND', 'ENOTDIR'].includes(error.code)) throw error;
          throw Error('Missing connector entry: ' + name, { cause: error });
        }
      }
      const node = path.join(root, 'node.exe');
      if (name === '@primno/dpapi' && fs.existsSync(node)) {
        const type = machine(local(node));
        const arch = { 0x8664: 'x64', 0xaa64: 'arm64' }[type];
        if (!arch) throw Error('Unsupported connector node.exe');
        const native = path.join(path.dirname(real), 'prebuilds', 'win32-' + arch, '@primno+dpapi.node');
        if (!fs.existsSync(native) || machine(local(native)) !== type)
          throw Error('Missing or incompatible DPAPI binding for Windows ' + arch);
      }
      visit(real, Object.keys(pkg.dependencies || {}).filter(dep => !Object.hasOwn(pkg.optionalDependencies || {}, dep)));
    }
  }
  visit(entry, required);
}

function verifyPayload(directory, { packed = false } = {}) {
  const root = fs.realpathSync(directory);
  function local(file) {
    const actual = fs.realpathSync(file);
    if (!inside(root, actual))
      throw Error('Connector file resolved outside the installer: ' + file);
    if (!fs.statSync(actual).isFile()) throw Error('Missing connector file: ' + file);
    return actual;
  }
  const file = name => local(path.join(root, name));
  const read = name => fs.readFileSync(file(name), 'utf8').replace(/^\uFEFF/, '');
  const entry = file('src/cli.js');
  if (!packed) verifyInstalledDependencies(root, entry, local, read);

  // Some routes only load on first use (e.g. a phone begins sharing).
  // Check the connector's literal relative imports without starting the CLI.
  // External packages are checked separately above, using their manifests.
  const modules = new Set();
  function visitSource(source) {
    if (modules.has(source) || !/\.[cm]?js$/i.test(source)) return;
    modules.add(source);
    const from = createRequire(source);
    const calls = fs.readFileSync(source, 'utf8').matchAll(/\brequire\s*\(\s*(['"])(\.\.?\/[\w./-]+)\1\s*\)/g);
    for (const [, , request] of calls) visitSource(local(from.resolve(request)));
  }
  visitSource(entry);

  if (!fs.existsSync(path.join(root, 'src/skydive-share.js'))) return;
  const panel = read('src/skydive-share.js');
  if (panel.includes("require('./freefall')")) {
    if (read('src/freefall.js').includes('khLink-Freefall.exe')) {
      const guard = fs.readFileSync(file('scripts/khLink-Freefall.exe'));
      if (guard.length < 1024 || guard[0] !== 0x4d || guard[1] !== 0x5a) throw Error('Invalid Freefall guard');
      if (!read('scripts/khLink-Freefall.LICENSE.txt').includes('Freefall contributors'))
        throw Error('Missing Freefall license');
    }
    file('src/freefall-voice.js');
    if (fs.existsSync(path.join(root, 'src/skydive-account.js')) &&
        read('src/skydive-account.js').includes("require('./freefall-mac')")) file('src/freefall-mac.js');
  }
  for (const name of ['skydive-share.ps1', 'Skydive-Manage.cmd', 'khLink-SkydiveMic.exe']) file('scripts/' + name);
  const parts = ['SkydiveShare', 'SkydiveMic', 'SkydivePanel', 'SkydiveTrust', 'SkydiveAudio'];
  const source = parts.map(name => read('scripts/' + name + '.cs')).join('\n').replace(/\r\n/g, '\n');
  const digest = bytes => createHash('sha256').update(bytes).digest('base64');
  const binary = fs.readFileSync(file('scripts/khLink-SkydiveShare.dll'));
  if (read('scripts/khLink-SkydiveShare.dll.sha256') !== digest(source) + ' ' + digest(binary))
    throw Error('Rebuild the packaged Skydive panel and its source stamp.');
}

// npm packs source only. Smoke-check the files in the actual archive,
// before updating any connector URLs. npm installs dependencies on the PC.
function verifyArchive(archive, desktop) {
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'khlink-connector-'));
  try {
    execFileSync(tar, ['-xzf', '-', '-C', temp], { input: fs.readFileSync(archive), windowsHide: true });
    const root = path.join(temp, 'package');
    verifyPayload(root, { packed: true });
    if (desktop) {
      const expected = JSON.parse(fs.readFileSync(desktop + '.build.json', 'utf8')).inputs.connector;
      const actual = require('./desktop-build.cjs').connector(root);
      if (actual.version !== expected.version || actual.hash !== expected.hash)
        throw Error('Published connector differs from desktop installer. Rebuild both packages together.');
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  if (process.argv[2] === '--archive') {
    const [archive, flag, desktop, ...extra] = process.argv.slice(3);
    if (flag !== undefined && (flag !== '--desktop' || !desktop || extra.length))
      throw Error('Expected --archive <connector> [--desktop <installer>]');
    verifyArchive(archive, desktop);
  } else verifyPayload(process.argv[2]);
}
module.exports = { verifyPayload, verifyArchive };
