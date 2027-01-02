'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanupProbe } = require('./cleanup-adb.cjs');

const folder = '/data/local/tmp/khlink-voice-01234567-0123-4123-8123-0123456789ab';

test('cleanup tolerates partial pushes and a lost rmdir reply, including an already absent directory', async () => {
  const calls = [], waits = [];
  await cleanupProbe((...args) => {
    calls.push(args);
    if (calls.length === 2) throw Error('lost reply');
  }, folder, ['voice.jar'], ms => waits.push(ms));
  const files = ['shell', 'rm', '-f', folder + '/voice.jar'];
  const dir = ['shell', 'if [ -d ' + folder + ' ]; then rmdir ' + folder + '; fi'];
  assert.deepEqual(calls, [files, dir, files, dir]);
  assert.deepEqual(waits, [1000]);
});

test('a disconnected phone fails after bounded retries without widening the cleanup target', async () => {
  const waits = [];
  let attempts = 0;
  await assert.rejects(cleanupProbe(() => {
    attempts++;
    throw Error('offline');
  }, folder.replace('voice', 'direct'), ['app.apk', 'fixture.json'], ms => waits.push(ms)), /offline/);
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [1000, 2000]);
});

test('cleanup refuses a different folder, traversal, and wildcard names before contacting ADB', async () => {
  let calls = 0;
  for (const [dir, name] of [['/data/local/tmp', 'voice.jar'], [folder, '../voice.jar'], [folder, '*.jar']])
    await assert.rejects(cleanupProbe(() => calls++, dir, [name]), /Unexpected/);
  assert.equal(calls, 0);
});
