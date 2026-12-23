'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sodium = require('libsodium-wrappers-sumo');
const { pairingEnvelope, createDesktop, saveLoginSession } = require('../src/desktop-session');
const { identityStore } = require('../src/account-login');

const plain = { protect: (v) => Buffer.from(v).toString('base64'), unprotect: (v) => Buffer.from(v, 'base64').toString() };

test('pairing envelope opens on the phone with the account key', async () => {
  await sodium.ready;
  const identity = { privateKey: crypto.randomBytes(32).toString('base64'), accountKey: crypto.randomBytes(32).toString('base64') };
  const phonePriv = crypto.randomBytes(32);
  const phonePub = Buffer.from(sodium.crypto_scalarmult_base(phonePriv)).toString('base64');
  const env = JSON.parse(pairingEnvelope(identity, 'pair-1', 'phone-1', phonePub));
  assert.equal(env.version, 2);
  const shared = sodium.crypto_scalarmult(phonePriv, Buffer.from(env.desktopPublicKey, 'base64'));
  const key = crypto.createHash('sha256').update('KH Link pairing v2').update(shared).update('pair-1').digest();
  const opened = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, Buffer.from(env.ciphertext, 'base64'),
    Buffer.from('kh-link-pairing-v2|pair-1|phone-1'), Buffer.from(env.nonce, 'base64'), key);
  assert.equal(Buffer.from(opened).toString('base64'), identity.accountKey);
});

test('desktop session: state, refresh, logout', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khds-'));
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push([url, init.method, init.headers.authorization || null]);
    const body = url.endsWith('/session/refresh') ? { accessToken: 'a2', refreshToken: 'r2', expiresAt: Date.now() + 3600_000 } : { profile: { displayName: 'K' } };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const desktop = createDesktop({ dataDir: dir, ...plain, serverUrl: 'https://relay.example', fetchFn });
  assert.deepEqual(await desktop.state(), { authenticated: false, profile: null });
  await assert.rejects(desktop.account(), /尚未登录/);
  identityStore({ dir, ...plain }).save({ deviceId: 'dev', privateKey: 'p', accountKey: 'k' });
  saveLoginSession({ dataDir: dir, ...plain, serverUrl: 'https://relay.example', session: { accountId: 'acc', accessToken: 'a1', refreshToken: 'r1', expiresAt: 1 }, profile: { displayName: 'K' } });
  assert.equal((await desktop.state()).authenticated, true);
  await desktop.account();
  assert.equal(calls[0][0], 'https://relay.example/api/v2/session/refresh');
  assert.deepEqual(calls[1], ['https://relay.example/api/v2/account', 'GET', 'Bearer a2']);
  await desktop.account();
  assert.equal(calls.length, 3, 'fresh token is reused');
  await desktop.logout();
  assert.equal((await desktop.state()).authenticated, false);
});

test('desktop session: commands running at once refresh the token once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khds-'));
  let refreshes = 0;
  const fetchFn = async (url) => {
    if (url.endsWith('/session/refresh')) {
      refreshes++;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { ok: true, status: 200, text: async () => JSON.stringify({ accessToken: `a${refreshes + 1}`, refreshToken: `r${refreshes + 1}`, expiresAt: Date.now() + 3600_000 }) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ profile: { displayName: 'K' } }) };
  };
  identityStore({ dir, ...plain }).save({ deviceId: 'dev', privateKey: 'p', accountKey: 'k' });
  saveLoginSession({ dataDir: dir, ...plain, serverUrl: 'https://relay.example', session: { accountId: 'acc', accessToken: 'a1', refreshToken: 'r1', expiresAt: 1 }, profile: { displayName: 'K' } });
  // Separate instances stand for the window's separate processes.
  const make = () => createDesktop({ dataDir: dir, ...plain, serverUrl: 'https://relay.example', fetchFn });
  await Promise.all([make().account(), make().account(), make().account()]);
  assert.equal(refreshes, 1);
  assert.equal(fs.existsSync(path.join(dir, 'desktop-session.lock')), false);
});
