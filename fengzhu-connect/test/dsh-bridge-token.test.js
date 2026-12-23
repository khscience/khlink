const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'dsh-bridge', 'index.js')).href);
const BASE = 'http://127.0.0.1:51234';

test('DSH up to 0.2.2: the bridge asks Connection for the tokenized URL', async () => {
  const { tokenUrl } = await load();
  const ctx = { connection: { authenticatedUrl: (base) => `${base}/?token=old` }, emit: () => assert.fail('no event needed') };
  assert.equal(tokenUrl(ctx, BASE), `${BASE}/?token=old`);
});

test('DSH 0.2.3+: the bridge collects the token entry from webserver/entry-url', async () => {
  const { tokenUrl } = await load();
  const seen = [];
  const ctx = {
    connection: {},
    emit(name, base, entries) {
      seen.push(name);
      // Other contributors may add entries without a token, or junk.
      entries.push({ label: 'remote', url: `${base}/remote` }, { label: 'bad', url: 'not a url' });
      entries.push({ label: 'dsh web', url: `${base}/?token=abc123`, open: true });
    },
  };
  assert.equal(tokenUrl(ctx, BASE), `${BASE}/?token=abc123`);
  assert.deepEqual(seen, ['webserver/entry-url']);
});

test('DSH 0.2.3+ without the token plugin: a clear failure, no URL', async () => {
  const { tokenUrl } = await load();
  const ctx = { connection: {}, emit: (_name, base, entries) => entries.push({ url: `${base}/` }) };
  assert.throws(() => tokenUrl(ctx, BASE), (error) => error.code === 'ENOTOKEN');
});
