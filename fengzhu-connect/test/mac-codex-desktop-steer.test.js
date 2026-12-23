const test = require('node:test');
const assert = require('node:assert/strict');
const { MacCodexDesktopSteer } = require('../src/mac-codex-desktop-steer');

function adapter(answer) {
  const calls = [];
  return { calls, call: async (request) => { calls.push(request); return typeof answer === 'function' ? answer(request) : answer; } };
}

test('Mac steer types through the window and maps the helper answer', async () => {
  const running = adapter({ ok: true, code: 'steer_accepted', delivery: 'sent' });
  const result = await new MacCodexDesktopSteer(running).steer({ threadId: 't1', title: '你好', text: '再短一点', mode: 'steer' });
  assert.deepEqual(result, { code: 'steer_accepted', delivery: 'confirmed', message: '' });
  assert.equal(running.calls[0].action, 'dispatch');
  assert.equal(running.calls[0].mode, 'steer');
  assert.equal(running.calls[0].title, '你好');

  // Idle by the time it got there: a plain Send starts a new turn.
  const idle = adapter({ ok: true, code: 'dispatched', delivery: 'sent' });
  assert.equal((await new MacCodexDesktopSteer(() => idle).steer({ threadId: 't1', title: '你好', text: '好', mode: 'queue' })).code, 'sent');
});

test('Mac steer never types a message whose receipt is already handled', async () => {
  const helper = adapter({ ok: true, code: 'dispatched' });
  const result = await new MacCodexDesktopSteer(helper).steer({ threadId: 't1', title: '你好', text: '好', canSubmit: () => false });
  assert.equal(result.code, 'already_handled');
  assert.equal(result.delivery, 'not_sent');
  assert.equal(helper.calls.length, 0);
});

test('a Steer-only composer leaves a queued message untouched (not sent)', async () => {
  const helper = { call: async () => { const error = new Error('Codex Desktop queue control was not available'); error.response = { ok: false, code: 'control_not_found', delivery: 'not_sent' }; throw error; } };
  const result = await new MacCodexDesktopSteer(helper).steer({ threadId: 't1', title: '你好', text: '好', mode: 'queue' });
  assert.equal(result.code, 'control_not_found');
  assert.equal(result.delivery, 'not_sent');
});

test('a timed-out window write is uncertain, a missing helper is not sent', async () => {
  const slow = { call: async () => { const error = new Error('Desktop adapter timed out'); error.delivery = 'uncertain'; throw error; } };
  assert.equal((await new MacCodexDesktopSteer(slow).steer({ threadId: 't1', title: 'x', text: 'y' })).delivery, 'uncertain');
  assert.equal((await new MacCodexDesktopSteer(() => null).steer({ threadId: 't1', title: 'x', text: 'y' })).delivery, 'not_sent');
  assert.equal((await new MacCodexDesktopSteer(adapter({})).steer({ threadId: 't1', title: '', text: 'y' })).code, 'missing_input');
});
