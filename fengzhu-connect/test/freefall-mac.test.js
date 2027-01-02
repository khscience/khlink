'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AccountSkydive } = require('../src/skydive-account');
const { MacFreefallPanel, discover } = require('../src/freefall-mac');
const { FILE_BLOB } = require('../src/crypto');

function setup(t, transcribe) {
  const requests = [], socket = {}, pc = 'mac', phone = 'phone', sessionId = randomUUID();
  const observed = { mode: 'dry-run', seq: 1, jpeg: '/9j/AAAA', tasks: [], label: 'private' };
  const gate = {
    async open() {},
    close() { this.closed = true; },
    async exchange(data) { return data === 'check' ? 'ok' : data.split(' ')[1]; },
  };
  const task = { task_id: 7329, state: 'active', origin: 'model', notes: ['secret'], title: 'private' };
  const peer = {
    value: observed,
    async call(op, fields) {
      requests.push({ op, ...fields });
      if (op === 'observe') return observed;
      assert.equal(op, 'run_task');
      observed.tasks.push(task);
      return task;
    },
  };
  let code, seq = 0, lease, frame, freefallToken;
  const share = new AccountSkydive({ platform: 'darwin', start: () => new MacFreefallPanel({
    transcribe, consent: value => { code = value; return gate; },
    find: async () => { requests.push({ op: 'discover' }); return peer; },
  }) });
  t.after(() => share.close());
  async function send(op, args = {}, fields = {}) {
    const next = ['frame', 'piece', 'freefall'].includes(op) ? ++seq : 0;
    let response;
    await share.receive({ socket, pc, accountId: 'account', serverUrl: 'server',
      frame: { kind: 'file.command', sequence: 0, sourceDeviceId: phone, targetDeviceId: pc },
      payload: { requestId: 'sky-' + randomUUID(), args: {
        op, lease, freefallToken,
        ...(op === 'freefallDictateRead' ? {} : { seq: next, frame, base: frame, freefallMac: 1, freefall: 1, preview: 2 }),
        sessionId, phoneId: phone, pcId: pc, sentAt: Date.now(), ...args,
      } }, reply: v => { response = v; }, ...fields });
    const value = response?.result;
    if (value?.lease) {
      lease = value.lease;
      frame = value.frame;
      freefallToken = value.freefall?.token;
      if (value.state === 'pending') assert.equal(code, value.code);
    }
    return response;
  }
  return { send, observed, peer, task, gate, requests, share };
}

test('lost 4K task acknowledgement allows a fresh frame, not a second Mac task or an old piece', async t => {
  const { send, gate, observed, requests } = setup(t);
  gate.mode = observed.mode;
  observed.jpeg = '/9j/' + 'A'.repeat(360000);
  const first = (await send('begin', { maxEdge: 3840 })).result;
  assert.equal(first.parts, 2);
  assert.equal(first.freefallReceipts, 1);
  await send('piece', { piece: 1 });
  const lost = (await send('freefall', {
    base: undefined, maxEdge: 3840, text: 'scroll down', freefallToken: first.freefall.token,
  })).result;
  assert.equal(lost.receipt, 'freefallStarted');
  assert.equal(lost.parts, 2);
  observed.jpeg = '/9j/BBBB';
  const fresh = (await send('frame', { receiptFor: 2, base: undefined, freefallToken: undefined })).result;
  assert.equal(fresh.receiptFor, 2);
  assert.equal(fresh.receipt, 'freefallStarted');
  assert.equal(fresh[FILE_BLOB].toString('base64'), observed.jpeg);
  assert.equal(fresh.parts, undefined);
  assert.equal(fresh.freefall.state, 'running');
  assert.equal((await send('frame')).result.receiptFor, undefined);
  assert.equal((await send('piece', { frame: lost.frame, piece: 1 })).ok, false);
  assert.equal(requests.filter(r => r.op === 'run_task').length, 1);
});

test('Mac task acknowledgement pending at status read: refresh once or drop both on disconnect', async t => {
  for (const disconnect of [false, true]) {
    const { send, gate, observed, requests, peer } = setup(t);
    gate.mode = observed.mode;
    const accepted = Promise.withResolvers();
    const release = Promise.withResolvers();
    const call = peer.call;
    peer.call = async (...args) => {
      const result = await call(...args);
      if (args[0] === 'run_task') {
        accepted.resolve();
        await release.promise;
      }
      return result;
    };
    await send('begin');
    const action = send('freefall', { text: 'scroll' });
    await accepted.promise;
    const read = send('frame', { receiptFor: 1, base: undefined, freefallToken: undefined, frame: undefined });
    observed.jpeg = '/9j/BBBB';
    if (disconnect) await send('end');
    release.resolve();
    const [original, recovered] = await Promise.all([action, read]);
    assert.equal(requests.filter(r => r.op === 'run_task').length, 1);
    if (disconnect) {
      assert.equal(original, undefined);
      assert.equal(recovered, undefined);
    } else {
      assert.equal(original.result.receipt, 'freefallStarted');
      assert.equal(recovered.ok, true);
      assert.equal(recovered.result.receiptFor, 1);
      assert.equal(recovered.result.receipt, 'freefallStarted');
      assert.equal(recovered.result[FILE_BLOB].toString('base64'), observed.jpeg);
      assert.equal((await send('frame')).result.receiptFor, undefined);
    }
  }
});

test('Mac receipt recovery requires the native grant to still be live', async t => {
  const { send, gate, observed, requests } = setup(t);
  gate.mode = observed.mode;
  await send('begin');
  assert.equal((await send('freefall', { text: 'scroll' })).result.receipt, 'freefallStarted');
  gate.closed = true;
  const denied = await send('frame', { receiptFor: 1, base: undefined, freefallToken: undefined });
  assert.equal(denied.ok, false);
  assert.equal(denied.result, undefined);
  assert.equal(requests.filter(r => r.op === 'run_task').length, 1);
});

test('Mac requires account, capable phone, local approval, and an existing app', async t => {
  const { send, gate, requests } = setup(t);
  for (const [args, fields] of [[{ freefallMac: undefined }], [{ preview: 1 }], [{ freefall: 0 }],
    [{}, { accountId: undefined }], [{}, { serverUrl: undefined }]]) {
    assert.equal((await send('begin', args, fields)).ok, false);
  }
  assert.equal((await send('begin', { listen: true, approved: true })).result.state, 'pending');
  assert.equal((await send('frame')).result.state, 'pending');
  for (const op of ['freefallStop', 'voiceOpen', 'freefallDictate', 'listen', 'submit', 'open', 'retry']) {
    assert.equal((await send(op)).ok, false);
  }
  assert.deepEqual(requests, []);
  gate.closed = true;
  assert.equal((await send('frame')).ok, false);
  assert.deepEqual(requests, []);
});

test('Mac only sends the approved mode, a confirmed draft and one frame, never global stop', async t => {
  const { send, gate, observed, task, requests } = setup(t);
  gate.mode = observed.mode = 'background';
  const first = (await send('begin')).result;
  assert.equal(first.freefall.mac, true);
  assert.equal(first[FILE_BLOB].toString('base64'), observed.jpeg);
  assert.deepEqual(first.allowed, ['freefall']);
  const stale = (await send('freefall', { text: 'test', freefallToken: 'old' })).result;
  assert.equal(stale.receipt, 'changed');
  assert.equal(stale.unchanged, true);
  observed.jpeg = '/9j/BBBB';
  assert.equal((await send('freefall', { text: 'test' })).result.receipt, 'changed');
  const accepted = (await send('freefall', { text: 'test', mode: 'drive', provider: 'other' })).result;
  assert.equal(accepted.receipt, 'freefallStarted');
  assert.deepEqual(accepted.allowed, []);
  assert.equal(accepted.freefall.state, 'running');
  assert.notEqual(accepted.freefall.token, first.freefall.token);
  assert.doesNotMatch(JSON.stringify((await send('frame')).result), /private|secret|7329/);
  task.state = 'done';
  task.outcome = 'needs_input';
  assert.equal((await send('frame')).result.freefall.state, 'needsInput');
  observed.tasks.push({ task_id: 999, origin: 'user', state: 'queued' });
  const other = (await send('frame')).result;
  assert.equal(other.freefall.state, 'busy');
  assert.deepEqual(other.allowed, []);
  assert.equal((await send('freefallStop')).ok, false);
  assert.equal((await send('end')).ok, true);
  assert.deepEqual(requests.filter(x => !['observe', 'discover'].includes(x.op)),
    [{ op: 'run_task', text: 'test', mode: 'background' }]);
});

test('Mac exposes only the approved question, rejects stale answers and starts one separate request', async t => {
  const { send, gate, observed, task, requests, peer } = setup(t, async () => 'unused');
  gate.mode = 'dry-run';
  gate.questions = gate.whisper = true;
  const oldCall = peer.call;
  const answer = { task_id: 7330, origin: 'model', state: 'active' };
  peer.call = async (op, fields) => {
    if (op === 'observe' || !observed.tasks.includes(task)) return oldCall(op, fields);
    requests.push({ op, ...fields });
    observed.tasks.push(answer);
    return answer;
  };
  observed.tasks.push({ task_id: 7310, origin: 'model', state: 'done', outcome: 'needs_input', notes: ['other'] });
  assert.equal((await send('begin')).result.freefall.question, undefined);
  await send('freefall', { text: 'ask' });
  Object.assign(task, { state: 'done', outcome: 'needs_input', notes: ['secret', ' Which way? '] });
  const first = (await send('frame')).result;
  assert.equal(first.freefall.question, 'Which way?');
  assert.doesNotMatch(JSON.stringify(first), /secret|private|other|7329/);
  assert.ok(first.freefall.speechToken);
  task.notes[1] = 'Which page?';
  const stale = (await send('freefall', { text: 'stale' })).result;
  assert.equal(stale.receipt, 'changed');
  assert.equal(stale.unchanged, true);
  assert.equal(stale.freefall.question, 'Which page?');
  assert.notEqual(stale.freefall.token, first.freefall.token);
  assert.notEqual(stale.freefall.speechToken, first.freefall.speechToken);
  const accepted = (await send('freefall', { text: 'scroll down' })).result;
  assert.equal(accepted.receipt, 'freefallStarted');
  assert.equal(accepted.freefall.question, undefined);
  Object.assign(answer, { state: 'done', outcome: 'completed' });
  const latest = (await send('frame')).result.freefall;
  assert.equal(latest.state, 'planned');
  assert.equal(latest.question, undefined);
  assert.equal((await send('freefall', { text: 'replay', freefallToken: stale.freefall.token })).result.receipt, 'changed');
  assert.deepEqual(requests.filter(x => x.op === 'run_task'), [
    { op: 'run_task', mode: 'dry-run', text: 'ask' },
    { op: 'run_task', mode: 'dry-run', text: 'scroll down' },
  ]);
});

test('Mac hides unapproved, ambiguous, interrupted or malformed questions and refuses reused IDs', async t => {
  const { send, gate, observed, task } = setup(t);
  gate.mode = 'dry-run';
  await send('begin');
  await send('freefall', { text: 'ask' });
  Object.assign(task, { state: 'done', outcome: 'needs_input', notes: ['secret'] });
  assert.equal((await send('frame')).result.freefall.question, undefined);
  gate.questions = true;
  for (const last of ['', null, ['bad'], 2, 'x'.repeat(1201), 'zero\x00', 'right\u202e', '\udfff']) {
    task.notes = ['secret', last];
    assert.equal((await send('frame')).result.freefall.question, undefined);
  }
  task.notes = ['secret'];
  task.state = 'stopped';
  const stopped = (await send('frame')).result.freefall;
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.question, undefined);
  task.state = 'done';
  observed.tasks.push({ task_id: 7330, origin: 'user', state: 'queued' });
  assert.equal((await send('frame')).result.freefall.question, undefined);
  observed.tasks[1].task_id = task.task_id;
  assert.equal((await send('frame')).ok, false);
  const reused = setup(t);
  reused.gate.mode = 'dry-run';
  reused.observed.tasks.push({ ...reused.task, state: 'done' });
  await reused.send('begin');
  assert.equal((await reused.send('freefall', { text: 'ask' })).ok, false);
});

test('Mac retains UHD detail, checks the gate on each piece and never repeats a control', async t => {
  const { gate, send, observed, requests } = setup(t);
  gate.mode = 'dry-run';
  observed.jpeg = '/9j/' + 'A'.repeat(720000);
  const first = (await send('begin', { maxEdge: 3840 })).result;
  assert.equal(first.parts, 3);
  assert.equal(first[FILE_BLOB].length, 270000);
  const second = (await send('piece', { piece: 1 })).result;
  assert.equal(second[FILE_BLOB].length, 270000);
  const last = (await send('piece', { piece: 2 })).result;
  assert.equal(last[FILE_BLOB].length, 3);
  const next = (await send('frame', { maxEdge: 3840 })).result;
  assert.equal(next.unchanged, true);
  assert.deepEqual(requests, [{ op: 'discover' }, { op: 'observe' }]);
  observed.jpeg += 'AAAA';
  await send('frame', { maxEdge: 3840 });
  gate.closed = true;
  assert.equal((await send('piece', { piece: 1 })).ok, false);
});

test('Mac refuses a mode switch, session reset, task loss, or locked helper before another send', async t => {
  for (const change of ['mode', 'seq', 'locked', 'missing', 'corrupt']) {
    const { send, gate, observed, requests } = setup(t);
    gate.mode = 'dry-run';
    await send('begin');
    if (change === 'mode') observed.mode = 'drive';
    if (change === 'locked') gate.closed = true;
    if (change === 'seq') observed.seq = 0;
    if (change === 'corrupt') observed.tasks = [{}];
    if (change === 'missing') {
      await send('freefall', { text: 'test' });
      observed.tasks = [];
    }
    assert.equal((await send(change === 'missing' ? 'frame' : 'freefall', { text: 'test' })).ok, false);
    assert.equal(requests.filter(x => x.op === 'run_task').length, change === 'missing' ? 1 : 0);
  }
});

test('Mac disconnect during scaling cancels a pending operation, uncertain delivery never retries', async t => {
  const first = setup(t);
  first.gate.mode = 'dry-run';
  await first.send('begin');
  first.gate.exchange = async () => { first.share.close(); return 'ok'; };
  await first.send('freefall', { text: 'test' });
  assert.ok(!first.requests.some(x => x.op === 'run_task'));
  const second = setup(t);
  second.gate.mode = 'dry-run';
  const call = second.peer.call;
  let attempts = 0;
  second.peer.call = async op => {
    if (op === 'observe') return call(op);
    attempts++;
    throw Error('private task');
  };
  await second.send('begin');
  const result = await second.send('freefall', { text: 'test' });
  assert.match(result.error, /重复/);
  assert.doesNotMatch(result.error, /private/);
  assert.equal((await second.send('frame')).ok, false);
  assert.equal(attempts, 1);
});

function utterance(freefallToken, n = 1) {
  const packet = Buffer.alloc(1444);
  packet[3] = 3;
  packet.fill(0x77, 4);
  return { freefallToken, n, clips: Array(6).fill(packet.toString('base64')) };
}

test('Mac changed image retires the open confirmation even if the next poll is static', async t => {
  const { send, gate, observed, requests } = setup(t);
  gate.mode = 'dry-run';
  const prior = (await send('begin')).result.freefall.token;
  observed.jpeg = '/9j/BBBB';
  observed.seq++;
  const now = (await send('frame')).result.freefall.token;
  assert.notEqual(prior, now);
  assert.equal((await send('frame')).result.freefall.token, now);
  const stale = await send('freefall', { freefallToken: prior, text: 'scroll down' });
  assert.equal(stale.result.receipt, 'changed');
  assert.equal(requests.filter(x => x.op === 'run_task').length, 0);
});

test('Mac voice draft requires its own opt-in and survives a changed image without executing', async t => {
  let calls = 0, buffer;
  const { send, gate, observed, requests } = setup(t, async wave => {
    calls++; buffer = wave;
    return '向下滚动';
  });
  gate.mode = 'dry-run';
  const off = (await send('begin', { whisper: true })).result.freefall;
  assert.equal(off.whisper, undefined);
  assert.equal((await send('freefallDictate', utterance(off.token))).ok, false);
  gate.whisper = true;
  const voice = (await send('frame')).result.freefall;
  assert.equal(voice.whisper, true);
  assert.notEqual(voice.speechToken, voice.token);
  assert.equal((await send('freefallDictate', utterance(voice.token))).ok, false);
  observed.jpeg = '/9j/CCCC';
  const next = (await send('frame')).result.freefall;
  assert.notEqual(next.token, voice.token);
  assert.equal(next.speechToken, voice.speechToken);
  const audio = utterance(voice.speechToken);
  assert.deepEqual((await send('freefallDictate', audio)).result, { state: 'dictation', n: 1, text: '向下滚动' });
  assert.ok(buffer.every(v => v === 0));
  assert.equal((await send('freefallDictate', audio)).ok, false);
  assert.equal((await send('freefall', { freefallToken: voice.speechToken, text: 'test' })).result.receipt, 'changed');
  assert.equal(calls, 1);
  assert.equal(requests.filter(x => x.op === 'run_task').length, 0);
});

test('Mac only recovers for the original speech token across a picture change', async t => {
  const { send, gate, observed, requests } = setup(t, async () => '下一页');
  gate.mode = observed.mode;
  gate.whisper = true;
  const start = (await send('begin')).result;
  const key = start.freefall.speechToken;
  const reply = await send('freefallDictate', { ...utterance(key), wantReceipt: 1 });
  observed.jpeg = '/9j/CCCC';
  const frame = (await send('frame')).result;
  assert.equal(frame.dictationReady, 1);
  assert.equal((await send('freefallDictateRead', { n: 1 })).ok, false);
  const read = () => send('freefallDictateRead', { freefallToken: key, n: 1 });
  assert.deepEqual((await read()).result, reply.result);
  assert.equal((await read()).ok, false);
  assert.equal(requests.filter(x => x.op === 'run_task').length, 0);
});

test('Mac accepts a re-recording with a lost cancel only on the original speech grant', async t => {
  let old, count = 0;
  const { send, gate, observed, requests } = setup(t, async (_, signal) => {
    if (++count > 1) return '向下滚动';
    return new Promise(resolve => { old = { signal, resolve }; });
  });
  gate.mode = observed.mode;
  gate.whisper = true;
  const voice = (await send('begin')).result.freefall;
  const first = send('freefallDictate', utterance(voice.speechToken));
  await new Promise(done => setImmediate(done));
  assert.equal((await send('freefallDictate', { ...utterance(voice.token, 2), cancelThrough: 1 })).ok, false);
  assert.equal(old.signal.aborted, false);
  observed.jpeg = '/9j/BBBB';
  await send('frame');
  const second = await send('freefallDictate', { ...utterance(voice.speechToken, 2), cancelThrough: 1 });
  assert.equal(old.signal.aborted, true);
  old.resolve('迟到的旧草稿');
  assert.equal((await first).ok, false);
  assert.equal(second.result.text, '向下滚动');
  assert.equal(count, 2);
  assert.equal(requests.filter(x => x.op === 'run_task').length, 0);
});

test('Mac typed confirmation can retire only its cancelled recording on the current screen', async t => {
  let old;
  const { send, gate, observed, requests } = setup(t, (_, signal) =>
    new Promise(resolve => { old = { signal, resolve }; }));
  gate.mode = observed.mode;
  gate.whisper = true;
  const voice = (await send('begin')).result.freefall;
  const pending = send('freefallDictate', utterance(voice.speechToken));
  await new Promise(done => setImmediate(done));
  const typed = { text: '向下滚动', cancelThrough: 1 };
  observed.jpeg = '/9j/BBBB';
  assert.equal((await send('freefall', typed)).result.receipt, 'changed');
  assert.equal((await send('freefall', { ...typed, cancelThrough: 2 })).result.receipt, 'changed');
  assert.equal(old.signal.aborted, false);
  assert.equal((await send('freefall', typed)).result.receipt, 'freefallStarted');
  assert.equal(old.signal.aborted, true);
  old.resolve('迟到的语音');
  assert.equal((await pending).ok, false);
  assert.deepEqual(requests.filter(r => r.op === 'run_task').map(r => r.text), ['向下滚动']);
});

test('Mac accepts typed text after two lost cancellations without submitting late audio', async t => {
  let old;
  const { send, gate, observed, requests } = setup(t, (_, signal) =>
    new Promise(resolve => { old = { signal, resolve }; }));
  gate.mode = observed.mode;
  gate.whisper = true;
  const voice = (await send('begin')).result.freefall;
  const pending = send('freefallDictate', utterance(voice.speechToken));
  await new Promise(done => setImmediate(done));
  const typed = { text: '向下滚动', cancelFrom: 1, cancelThrough: 2 };
  assert.equal((await send('freefall', { ...typed, cancelFrom: 2 })).result.receipt, 'changed');
  assert.equal(old.signal.aborted, false);
  assert.equal((await send('freefall', typed)).result.receipt, 'freefallStarted');
  assert.equal(old.signal.aborted, true);
  old.resolve('旧指令');
  assert.equal((await pending).ok, false);
  assert.equal((await send('freefallDictate', { ...utterance(voice.speechToken, 2), cancelThrough: 1 })).ok, false);
  assert.deepEqual(requests.filter(r => r.op === 'run_task').map(r => r.text), ['向下滚动']);
});

test('Mac drops late transcripts on cancel, lock, desktop task change and disconnect', async t => {
  for (const cause of ['cancel', 'lock', 'busy', 'end']) {
    let resolve, signal;
    const { send, gate, observed } = setup(t, async (_, abort) => {
      signal = abort;
      return new Promise(done => { resolve = done; });
    });
    gate.mode = 'dry-run';
    gate.whisper = true;
    const { speechToken } = (await send('begin')).result.freefall;
    const pending = send('freefallDictate', utterance(speechToken));
    await new Promise(done => setImmediate(done));
    assert.ok(signal);
    assert.equal((await send('freefall', { text: 'while transcribing' })).result.receipt, 'changed');
    if (cause === 'cancel') {
      await send('freefallDictateCancel', { n: 2, freefallToken: speechToken });
      assert.equal(signal.aborted, false);
      await send('freefallDictateCancel', { n: 1, freefallToken: speechToken });
      assert.equal((await send('freefallDictate', utterance(speechToken, 2))).ok, false);
    } else if (cause === 'lock') {
      gate.closed = true;
      gate.onClose();
    } else if (cause === 'busy') {
      observed.tasks.push({ task_id: 7, origin: 'user', state: 'active' });
      assert.equal((await send('frame')).result.freefall.whisper, undefined);
    } else await send('end');
    assert.equal(signal.aborted, true, cause);
    resolve('late');
    assert.notEqual((await pending)?.ok, true, cause);
  }
});

test('Unix socket discovery rejects public, symlinked, replaced and ambiguous sockets before capture',
  { skip: process.platform === 'win32' }, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-'));
    const dir = path.join(home, '.freefall');
    fs.mkdirSync(dir, { mode: 0o700 });
    const seen = [];
    const servers = [];
    t.after(async () => {
      for (const s of servers) await new Promise(resolve => s.close(resolve));
      fs.rmSync(home, { recursive: true, force: true });
    });
    async function serve(port) {
      const server = net.createServer(socket => socket.once('data', data => {
        const { op } = JSON.parse(data);
        seen.push(op);
        socket.end(JSON.stringify({ value: op === 'tasks' ? [] : { mode: 'dry-run' } }) + '\n');
      }));
      servers.push(server);
      server.listen(path.join(dir, 'control-' + port + '.sock'));
      await once(server, 'listening');
    }
    await serve(8768);
    fs.chmodSync(dir, 0o755);
    await assert.rejects(discover(home, () => true));
    fs.chmodSync(dir, 0o700);
    const file = path.join(dir, 'control-8768.sock');
    const alias = path.join(dir, 'control-8765.sock');
    fs.symlinkSync(file, alias);
    await assert.rejects(discover(home, () => true));
    fs.unlinkSync(alias);
    assert.deepEqual(seen, []);
    const session = await discover(home, () => true);
    assert.deepEqual(seen, ['tasks', 'observe']);
    fs.renameSync(file, file + '.old');
    await serve(8768);
    assert.throws(() => session.call('run_task', {}, () => true));
    await serve(8769);
    await assert.rejects(discover(home, () => true), /多个/);
    assert.deepEqual(seen, ['tasks', 'observe', 'tasks', 'tasks']);
  });

test('a dropped command before Mac delivery keeps the share and requires another user confirmation', async t => {
  const { send, gate, observed, requests } = setup(t);
  gate.mode = observed.mode;
  const first = (await send('begin')).result;
  const refreshed = await send('frame', { seq: 2, frame: undefined, base: undefined, freefallToken: undefined,
    receiptFor: 1, receiptFrame: first.frame });
  assert.equal(refreshed.result?.receipt, 'freefallNotReceived');
  assert.equal(refreshed.result.receiptFrame, first.frame);
  const late = await send('freefall', { seq: 1, frame: first.frame, freefallToken: first.freefall.token, text: 'scroll down' });
  assert.equal(late.ok, false);
  assert.equal(requests.filter(r => r.op === 'run_task').length, 0);
  const confirmed = await send('freefall', { text: 'scroll down' });
  assert.equal(confirmed.result.receipt, 'freefallStarted');
  assert.equal(requests.filter(r => r.op === 'run_task').length, 1);
});
