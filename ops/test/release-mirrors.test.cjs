const test = require('node:test');
const assert = require('node:assert/strict');
const { planManifest, verifyReleaseAssets, MAX_CDN_BYTES } = require('../release-mirrors.cjs');
const crypto = require('node:crypto');

const repo = 'owner/public-releases';
const tag = 'v2026.11.01.1';
const relay = 'https://example.org/downloads';
function input() {
  return {
    android: { versionName: '0.1.298', url: `${relay}/old.apk`, urls: ['https://github.com/owner/private/releases/old'] },
    windowsConnector: { version: '0.2.112', url: `${relay}/connector.tgz` },
    windowsDesktop: { version: '0.1.27', url: `${relay}/desktop.exe` },
  };
}
test('small APK and connector receive independent CDN routes before the relay', () => {
  const { manifest, assets } = planManifest(input(), { repo, tag, fileSize: name => name.endsWith('.exe') ? MAX_CDN_BYTES + 1 : 1024 });
  assert.equal(assets.length, 3);
  for (const entry of [manifest.android, manifest.windowsConnector]) {
    assert.match(entry.urls[0], /^https:\/\/gcore\.jsdelivr\.net\//);
    assert.match(entry.urls[1], /^https:\/\/github\.com\/owner\/public-releases\/releases\/download\//);
    assert.match(entry.urls[2], /^https:\/\/fastly\.jsdelivr\.net\//);
    assert.match(entry.urls[3], /^https:\/\/cdn\.jsdelivr\.net\//);
    assert.equal(entry.urls[4], entry.url);
  }
  assert.equal(manifest.windowsDesktop.urls.length, 2);
  assert.equal(manifest.windowsDesktop.urls[1], manifest.windowsDesktop.url);
});
test('unchanged releases retain working public sources and drop private or malformed links', () => {
  const before = input();
  const publicUrl = `https://github.com/${repo}/releases/download/older/a.apk`;
  const cdn = `https://gcore.jsdelivr.net/gh/${repo}@older-dist/a.apk`;
  before.android.urls = [publicUrl, cdn, publicUrl, 'https://github.com/owner/private/releases/a', 'http://evil.test/a'];
  const { manifest, assets } = planManifest(before, { repo, tag, fileSize: () => null });
  assert.deepEqual(manifest.android.urls, [publicUrl, cdn, before.android.url]);
  assert.deepEqual(manifest.windowsConnector.urls, [before.windowsConnector.url]);
  assert.equal(assets.length, 0);
  assert.equal(before.android.urls.length, 5);
});
test('a package an earlier release already holds is not uploaded again', () => {
  const before = input();
  const exe = `https://github.com/${repo}/releases/download/older/khLink-windows-0.1.27-x64-setup.exe`;
  before.windowsDesktop.urls = [exe, before.windowsDesktop.url];
  // A different file name in an older release (the previous APK) does not count.
  before.android.urls = [`https://github.com/${repo}/releases/download/older/khLink-android-0.1.297.apk`];
  const { manifest, assets } = planManifest(before, { repo, tag, fileSize: () => 1024 });
  assert.deepEqual(assets.map(a => a.asset).sort(), ['khLink-android-0.1.298.apk', 'khLink-connector-0.2.112.tgz']);
  assert.deepEqual(manifest.windowsDesktop.urls, [exe, before.windowsDesktop.url]);
  assert.match(manifest.android.urls[1], /releases\/download\/v2026\.11\.01\.1\/khLink-android-0\.1\.298\.apk$/);
});
test('rejects malformed repository, tag and fallback URL', () => {
  assert.throws(() => planManifest(input(), { repo: '../bad', tag, fileSize: () => 1 }));
  assert.throws(() => planManifest(input(), { repo, tag: '../bad', fileSize: () => 1 }));
  const bad = input(); bad.android.url = 'https://user:password@example.org/file.apk';
  assert.throws(() => planManifest(bad, { repo, tag, fileSize: () => 1 }));
});

test('verifies every uploaded asset digest and rejects missing or altered packages', () => {
  const files = ['khLink-android-1.apk', 'update-manifest.json', 'update-manifest.sig', 'SHA256SUMS.txt'];
  const fs = { readdirSync: () => files, readFileSync: name => Buffer.from(require('node:path').basename(name)) };
  const assets = files.map(name => ({ name, digest: 'sha256:' + crypto.createHash('sha256').update(name).digest('hex') }));
  assert.equal(verifyReleaseAssets({ assets }, 'stage', fs, crypto), 4);
  assert.throws(() => verifyReleaseAssets({ assets: assets.slice(1) }, 'stage', fs, crypto), /digest differs/);
  assets[0].digest = 'sha256:' + '0'.repeat(64);
  assert.throws(() => verifyReleaseAssets({ assets }, 'stage', fs, crypto), /digest differs/);
  assert.throws(() => verifyReleaseAssets({ assets: [] }, 'stage', { ...fs, readdirSync: () => [] }, crypto), /No release package/);
  // A Mac-only release: its .dmg and .zip are the packages.
  const mac = ['khLink-mac-0.3.4.dmg', 'khLink-mac-0.3.4-app.zip', 'update-manifest.json', 'update-manifest.sig', 'SHA256SUMS.txt'];
  const macFs = { ...fs, readdirSync: () => mac, readFileSync: (file) => Buffer.from(require('node:path').basename(file)) };
  const macAssets = mac.map((name) => ({ name, digest: 'sha256:' + crypto.createHash('sha256').update(Buffer.from(name)).digest('hex') }));
  assert.equal(verifyReleaseAssets({ assets: macAssets }, 'stage', macFs, crypto), 5);
});
test('links into a release that never went out (a draft) are uploaded again', () => {
  const before = input();
  const exe = `https://github.com/${repo}/releases/download/draft/khLink-windows-0.1.27-x64-setup.exe`;
  before.windowsDesktop.urls = [exe, before.windowsDesktop.url];
  const kept = planManifest(before, { repo, tag, fileSize: () => 1024, publishedTags: new Set(['draft']) });
  assert.ok(!kept.assets.some(a => a.asset.endsWith('.exe')));
  const redone = planManifest(before, { repo, tag, fileSize: () => 1024, publishedTags: new Set(['older']) });
  assert.ok(redone.assets.some(a => a.asset === 'khLink-windows-0.1.27-x64-setup.exe'));
  assert.ok(redone.manifest.windowsDesktop.urls.includes(`https://github.com/${repo}/releases/download/${tag}/khLink-windows-0.1.27-x64-setup.exe`));
});

test('macOS: the small app update goes through the CDN, the large disk image through GitHub and the relay', () => {
  const m = { macApp: { version: '0.3.0', url: `${relay}/khLink-mac-0.3.0-app.zip` }, macInstaller: { version: '0.3.0', url: `${relay}/khLink-mac-0.3.0.dmg` } };
  const { manifest, assets } = planManifest(m, { repo, tag, fileSize: name => name.endsWith('.dmg') ? 64 * 1024 * 1024 : 800 * 1024 });
  assert.deepEqual(assets.map(a => a.asset), ['khLink-mac-0.3.0-app.zip', 'khLink-mac-0.3.0.dmg']);
  assert.match(manifest.macApp.urls[0], /^https:\/\/gcore\.jsdelivr\.net\/gh\/owner\/public-releases@v2026\.11\.01\.1-dist\/khLink-mac-0\.3\.0-app\.zip$/);
  assert.deepEqual(manifest.macInstaller.urls, [`https://github.com/${repo}/releases/download/${tag}/khLink-mac-0.3.0.dmg`, manifest.macInstaller.url]);
});

test('unchanged entries drop stale draft GitHub and CDN URLs when publishedTags is provided', () => {
  const before = input();
  const publishedGit = `https://github.com/${repo}/releases/download/v2026.11.01/khLink-android-0.1.298.apk`;
  const publishedCdn = `https://gcore.jsdelivr.net/gh/${repo}@v2026.11.01-dist/khLink-android-0.1.298.apk`;
  const draftGit = `https://github.com/${repo}/releases/download/v2026.11.06.9/khLink-android-0.1.298.apk`;
  const draftCdn = `https://gcore.jsdelivr.net/gh/${repo}@v2026.11.06.9-dist/khLink-android-0.1.298.apk`;
  before.android.urls = [draftCdn, draftGit, publishedCdn, publishedGit, before.android.url];
  before.windowsDesktop.urls = [
    `https://github.com/${repo}/releases/download/v2026.11.06.9/khLink-windows-0.1.27-x64-setup.exe`,
    before.windowsDesktop.url,
  ];
  const { manifest, assets } = planManifest(before, {
    repo,
    tag,
    fileSize: () => null,
    publishedTags: new Set(['v2026.11.01']),
  });
  assert.equal(assets.length, 0);
  assert.deepEqual(manifest.android.urls, [publishedCdn, publishedGit, before.android.url]);
  assert.deepEqual(manifest.windowsDesktop.urls, [before.windowsDesktop.url]);
});
