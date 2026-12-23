const test = require('node:test');
const assert = require('node:assert/strict');
const { install } = require('../src/backends/antigravity-sync');

function connector(call) {
  class C {}
  install(C);
  const c = new C();
  c.antigravityPlatform = 'darwin';
  c.desktopAdapter = { call };
  return c;
}

test('mac: antigravity operations go to khLink.app and return its one-line result', async () => {
  const seen = [];
  const c = connector(async (request, timeout) => {
    seen.push({ request, timeout });
    return { ok: true, code: 'antigravity', payload: JSON.stringify({ ok: true, reason: 'confirmed', receiptSource: 'window', confirmedAt: 5 }) };
  });
  const result = await c.runAntigravitySend('11111111-2222-3333-4444-555555555555', 'send', '你好', { idleSeconds: 20, imagePaths: ['/tmp/a.png'] });
  assert.deepEqual(result, { ok: true, reason: 'confirmed', receiptSource: 'window', confirmedAt: 5 });
  assert.equal(seen[0].request.action, 'antigravity');
  assert.equal(seen[0].request.mode, 'send');
  assert.equal(seen[0].request.idleSeconds, 20);
  assert.deepEqual(seen[0].request.attachments, [{ name: 'a.png', path: '/tmp/a.png' }]);
  assert.equal(seen[0].timeout, 60_000);
});

test('mac: no permission, no helper or a timeout map to clear reasons', async () => {
  assert.deepEqual(await connector(async () => ({ ok: false, code: 'ax_permission_required', delivery: 'not_sent' })).runAntigravitySend('x', 'stop'),
    { ok: false, reason: 'ax_permission_required', mayHaveSent: false });
  assert.deepEqual(await connector(async () => { throw Object.assign(new Error('gone'), { delivery: 'not_sent' }); }).runAntigravitySend('x', 'send', 'hi'),
    { ok: false, reason: 'helper_unavailable', mayHaveSent: false });
  assert.deepEqual(await connector(async () => { throw Object.assign(new Error('Desktop adapter timed out'), { delivery: 'uncertain' }); }).runAntigravitySend('x', 'send', 'hi'),
    { ok: false, reason: 'automation_timeout', mayHaveSent: true });
});

test('mac: a failure the helper answered keeps its own reason, not "helper not running"', async () => {
  // DesktopAdapter rejects ok:false answers; the answer rides on error.response.
  const answered = (response) => connector(async () => { throw Object.assign(new Error(response.code), { code: response.code, delivery: response.delivery, response }); });
  assert.deepEqual(await answered({ ok: false, code: 'conversation_not_opened', delivery: 'not_sent',
    payload: JSON.stringify({ ok: false, reason: 'conversation_not_opened', mayHaveSent: false }) }).runAntigravitySend('x', 'send', 'hi'),
  { ok: false, reason: 'conversation_not_opened', mayHaveSent: false });
  assert.deepEqual(await answered({ ok: false, code: 'ax_permission_required', delivery: 'not_sent' }).runAntigravitySend('x', 'send', 'hi'),
    { ok: false, reason: 'ax_permission_required', mayHaveSent: false });
  assert.deepEqual(await answered({ ok: false, code: 'something_else', delivery: 'not_sent' }).runAntigravitySend('x', 'send', 'hi'),
    { ok: false, reason: 'something_else', mayHaveSent: false });
});
