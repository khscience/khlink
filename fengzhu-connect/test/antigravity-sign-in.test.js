'use strict';

const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { setImmediate: nextTask } = require('node:timers/promises');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { AntigravitySignIn: SignInService } = require('../src/backends/antigravity-sign-in');
const { ANTIGRAVITY_ACP_MIN_VERSION, readAgyUsage } = require('../src/backends/antigravity-acp');
const { WorkbenchApi } = require('../src/workbench-api');
const { MobileWorkbench } = require('../src/mobile-workbench');

function signIn(resolveBinary, options) {
  return new SignInService(resolveBinary, { readVersion: async () => '1.5.24', ...options });
}

test('missing CLI explains installation without checking or launching it', async () => {
  const setup = signIn(() => null, { checkUsage: assert.fail, launch: assert.fail });
  assert.deepEqual(await setup.status(), { state: 'missing' });
  assert.deepEqual(await setup.start(), { state: 'missing' });
});

test('old CLI with valid Google auth is routed to upgrade and updates at the same path are detected', async () => {
  let version = 'v1.4.9';
  let probes = 0;
  let launches = 0;
  const setup = signIn(() => ({ path: '/provider/agy' }), {
    readVersion: async () => version,
    async checkUsage() { probes++; return { ok: true }; },
    async launch() { launches++; return { completion: Promise.resolve('closed') }; },
  });
  const outdated = { state: 'outdated', version: '1.4.9', minimumVersion: ANTIGRAVITY_ACP_MIN_VERSION };
  assert.deepEqual(await setup.status(), outdated);
  assert.deepEqual(await setup.start(), outdated);
  assert.equal(probes, 0);
  assert.equal(launches, 0);
  version = '1.5.24';
  assert.deepEqual(await setup.status(true), { state: 'ready' });
  assert.equal(probes, 1);
  version = '1.4.9';
  assert.deepEqual(await setup.start(), outdated);
  assert.equal(launches, 0);
});

test('checking never launches login and refresh detects a completed Google sign-in', async () => {
  let checks = 0;
  const setup = signIn(() => ({ path: '/provider/agy' }), {
    async checkUsage({ executablePath }) {
      assert.equal(executablePath, '/provider/agy');
      checks++;
      return checks === 1 ? { ok: false, reason: 'agy_auth_required' } : { ok: true, parsed: { quota: 'internal' } };
    },
    launch: assert.fail,
  });
  assert.deepEqual(await setup.status(), { state: 'signed-out' });
  assert.deepEqual(await setup.status(), { state: 'signed-out' });
  assert.deepEqual(await setup.status(true), { state: 'ready' });
  assert.equal(checks, 2);
});

test('reopening settings reuses the active login, and closing the official window allows a retry', async () => {
  let launches = 0;
  let signedIn = false;
  let closeWindow;
  const setup = signIn(() => ({ path: '/provider/agy' }), {
    checkUsage: async () => signedIn ? { ok: true } : { ok: false, reason: 'agy_auth_required' },
    async launch(executable) {
      assert.equal(executable, '/provider/agy');
      launches++;
      const completion = new Promise(resolve => { closeWindow = resolve; });
      return { completion };
    },
  });
  assert.deepEqual(await setup.status(), { state: 'signed-out' });
  assert.deepEqual(await Promise.all([setup.start(), setup.start()]), [{ state: 'started' }, { state: 'started' }]);
  assert.deepEqual(await setup.status(true), { state: 'signed-out', signIn: 'waiting' });
  assert.deepEqual(await setup.start(), { state: 'started' });
  assert.equal(launches, 1);
  closeWindow('closed');
  await nextTask();
  assert.deepEqual(await setup.status(), { state: 'signed-out', signIn: 'closed' });
  assert.deepEqual(await setup.start(), { state: 'started' });
  signedIn = true;
  closeWindow('closed');
  await nextTask();
  assert.deepEqual(await setup.status(), { state: 'ready' });
  assert.equal(launches, 2);
});

test('a check that overlapped window close keeps waiting until it can confirm the final state', async () => {
  let closeWindow;
  let finishCheck;
  let first = true;
  const setup = signIn(() => ({ path: '/provider/agy' }), {
    checkUsage() {
      if (!first) return Promise.resolve({ ok: true });
      first = false;
      return new Promise(resolve => { finishCheck = resolve; });
    },
    async launch() {
      return { completion: new Promise(resolve => { closeWindow = resolve; }) };
    },
  });
  await setup.start();
  const oldCheck = setup.status(true);
  closeWindow('closed');
  await nextTask();
  finishCheck({ ok: false, reason: 'agy_auth_required' });
  assert.deepEqual(await oldCheck, { state: 'signed-out', signIn: 'waiting' });
  assert.deepEqual(await setup.status(true), { state: 'ready' });
});

test('an unavailable launcher can be retried', async () => {
  let calls = 0;
  const setup = signIn(() => ({ path: '/provider/agy' }), {
    launch() {
      if (!calls++) throw new Error('missing system launcher');
      return { completion: Promise.resolve('closed') };
    },
  });
  await assert.rejects(setup.start(), /无法打开反重力登录窗口/);
  assert.deepEqual(await setup.start(), { state: 'started' });
});

test('an expired login can be retried and a late exit cannot close the new attempt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const completions = [];
  const setup = signIn(() => ({ path: '/provider/agy' }), {
    checkUsage: async () => ({ ok: false, reason: 'agy_auth_required' }),
    async launch() {
      return { completion: new Promise(resolve => completions.push(resolve)) };
    },
  });
  await setup.start();
  t.mock.timers.tick(5 * 60_000);
  assert.deepEqual(await setup.status(), { state: 'signed-out', signIn: 'timed-out' });
  await setup.start();
  completions[0]('closed');
  await nextTask();
  assert.deepEqual(await setup.status(), { state: 'signed-out', signIn: 'waiting' });
  completions[1]('closed');
  await nextTask();
  assert.deepEqual(await setup.status(), { state: 'signed-out', signIn: 'closed' });
});

test('the official Mac CLI wording is classified as a sign-in requirement', async () => {
  const result = await readAgyUsage({
    executablePath: process.execPath,
    execFileFn(_binary, args, _options, done) {
      assert.deepEqual(args, ['usage', '--json']);
      done(new Error('exit 1'), '', 'Error reading usage: Please sign in first.');
      return new EventEmitter();
    },
  });
  assert.equal(result.reason, 'agy_auth_required');
});

test('a network problem reaching the authentication service is not classified as signed out', async () => {
  const result = await readAgyUsage({
    executablePath: process.execPath,
    execFileFn(_binary, _args, _options, done) {
      done(new Error('exit 1'), '', 'Network error while contacting the authentication service');
    },
  });
  assert.equal(result.reason, 'agy_usage_failed');
});

test('only the local HTTP settings can start the sign-in process', async () => {
  const api = new WorkbenchApi({ config: {} });
  let starts = 0;
  api.antigravitySignIn = {
    status: async refresh => ({ state: refresh ? 'ready' : 'signed-out' }),
    start: async () => { starts++; return { state: 'started' }; },
  };
  const route = '/workbench/antigravity/sign-in';
  const phone = new MobileWorkbench(api);
  for (const method of ['GET', 'POST']) {
    await assert.rejects(phone.handle('paired-phone', { method, route }));
  }
  await assert.rejects(api.routeRequest('POST', new URL(route, 'http://127.0.0.1'), async () => ({})));
  assert.equal(starts, 0);
  async function http(method, url) {
    const request = Object.assign(Readable.from([]), { method, url });
    let status, value;
    await api.handleHttp(request, { writeHead: code => { status = code; }, end: text => { value = JSON.parse(text); } });
    return { status, value };
  }
  assert.deepEqual(await http('GET', route + '?refresh=1'), { status: 200, value: { state: 'ready' } });
  assert.deepEqual(await http('POST', route), { status: 200, value: { state: 'started' } });
  assert.equal(starts, 1);
});

test('a login failure reaches the desktop as not sent for both new and existing conversations', async () => {
  const api = new WorkbenchApi({
    config: {},
    antigravityAcpAvailable: () => true,
    async command(payload) {
      assert.equal(payload.args.driverMode, 'background');
      throw Object.assign(new Error('反重力需要重新连接 Google。'), { code: 'agy-auth-required', delivery: 'not_sent' });
    },
  });
  for (const action of ['thread.newWithTurn', 'turn.start']) {
    const body = JSON.stringify({
      action,
      deliveryReceipt: true,
      args: { backend: 'antigravity', driverMode: 'background', text: '帮我整理今天的任务。' },
      ...(action === 'turn.start' ? { threadId: 'qa-existing' } : {}),
    });
    const req = Object.assign(Readable.from([body]), { method: 'POST', url: '/workbench/command' });
    let status, result;
    await api.handleHttp(req, { writeHead: value => { status = value; }, end: text => { result = JSON.parse(text); } });
    assert.equal(status, 200);
    assert.deepEqual(result, { ok: false, delivery: 'not_sent', code: 'agy-auth-required', error: '反重力需要重新连接 Google。' });
  }
});
