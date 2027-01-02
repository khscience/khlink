'use strict';

const { cleanupProbe } = require('../cleanup-adb.cjs');

// Run the app's Kotlin voice/link code on a named ADB device. The only desktop
// endpoint is an in-process fixture. Never use the installed app or its data.
const { execFileSync, spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { readFileSync, statSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const path = require('node:path');
const assert = require('node:assert/strict');
// Exercise the unpacked installer when specified. Do not let a missing
// packaged module fall back to the development copy on the same machine.
const bundle = process.env.KHLINK_QA_CONNECTOR_DIR;
const connector = bundle ? path.resolve(bundle) : path.resolve(__dirname, '../../../fengzhu-connect');
if (bundle) {
  require('../../../ops/verify-connector-payload.cjs').verifyPayload(connector);
  const pkg = JSON.parse(readFileSync(path.join(connector, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'fengzhu-connect');
  console.log('Testing packaged connector', pkg.version);
}
const fromConnector = require('node:module').createRequire(path.join(connector, 'package.json'));
const { FILE_BLOB } = fromConnector('./src/crypto');
const { AccountSkydive } = fromConnector('./src/skydive-account');

const [serial, arg, companion, pcm] = process.argv.slice(2);
const legacy = arg === '--legacy-frames';
const switching = arg === '--switch';
const pause = arg === '--pause';
const disconnectStop = arg === '--stop-disconnect';
const stop = disconnectStop || arg === '--stop';
const clicks = arg === '--silence-clicks';
const silence = clicks || arg === '--silence';
const busy = arg === '--busy';
const lateDirect = arg === '--late-direct';
const reopen = arg === '--reopen';
const screenOnly = reopen || legacy || arg === '--frames' || arg === '--launch' || switching;
const { FreefallSession } = screenOnly && !switching ? {} : fromConnector('./src/freefall');
const { localWhisper } = screenOnly ? {} : fromConnector('./src/freefall-voice');
const offlineResults = arg === '--results';
const saturate = arg === '--backlog-full';
const backlog = arg === '--backlog' || saturate;
const windowsClient = backlog || busy || lateDirect ? undefined : companion;
const sample = busy || lateDirect ? companion : offlineResults ? pcm : screenOnly || backlog || pause || stop || silence ? undefined : arg;
assert.match(serial || '', /^[a-zA-Z0-9._-]+$/, 'Specify the test device serial');
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { timeout: 15000, encoding: 'utf8' });
const folder = '/data/local/tmp/khlink-voice-' + randomUUID();
const remote = folder + '/voice.jar';
const local = path.resolve(__dirname, '../../app/build/qa/freefall-adb/voice.jar');

async function run(mode, resultCase) {
  const dropCommand = mode === 'lost-command', dropReply = mode === 'lost-reply';
  const lostUpload = mode === 'lost-upload';
  const recoverDraft = silence || backlog || ['slow', 'timeout', 'speech', 'native'].includes(mode);
  let originalReceipt, draftReply, draftSeconds, draftReads = 0, frames = 0, ends = 0;
  const typed = lostUpload || mode === 'typed' || dropCommand || dropReply;
  // The Windows client writes raw newlines inside say. Its exit status
  // must survive continuation text that looks like an error diagnostic.
  const spoken = ['第一条', dropReply ? '补查成功\nkey is not set' :
    mode === 'typed' ? '文字已核对\nok=false' : '已完成演练'];
  const resultOnly = mode.startsWith('result-');
  if (disconnectStop) assert.ok(windowsClient, 'Supply the test Freefall binary to verify OS exit');
  const stopClient = stop && !!windowsClient;
  const native = (typed || mode === 'native' || resultCase || stopClient)
    ? await require('./native.cjs')(windowsClient, spoken, fromConnector('ws'), resultCase, stopClient) : null;
  let delayed, offlineExit, pulls = 0, submissions = 0;
  const grant = { app: 'notepad', exe: 'fixture', mode: 'dry-run', whisper: !resultOnly, replies: !lostUpload && mode !== 'result-hidden' };
  let uploads = 0, aborted = 0, commands = 0, lost = 0, ended = false;
  const ids = [], retired = [];
  const screen = screenOnly && !reopen ? require('./screen.cjs')(mode) : null;
  const socket = {};
  let client, terminate, stopped = 0, time = 0, firstSignal, elapsed;
  const states = [], operations = [], openings = [], slot = {};
  const account = new AccountSkydive({
    platform: 'win32',
    start: () => ({
      async read(cmd) { return screen ? screen.read(cmd) : { state: 'sharing', allowed: ['draft'], jpeg: 'ZmFrZQ==', status: 'unknown' }; },
      close() { ended = true; },
      freefallSession: screenOnly && !switching ? undefined : new FreefallSession({
        slot,
        now: stop && !native ? () => time : Date.now,
        read: async () => ({ ...grant }),
        run(g, text) {
          commands++;
          if (stop) {
            const { EventEmitter } = require('node:events');
            assert.equal(text, '翻一页');
            assert.equal(commands, 1);
            if (native) {
              client = native.run(g, text);
              offlineExit = once(client, 'close');
              terminate = client.kill.bind(client);
              client.kill = () => {
                if (++stopped === 1) {
                  firstSignal = Date.now();
                  return true; // Inject a lost signal exactly once on this owned test child.
                }
                elapsed = Date.now() - firstSignal;
                return terminate();
              };
              return client;
            }
            client = Object.assign(new EventEmitter(), {
              stdout: new EventEmitter(), stderr: new EventEmitter(),
              kill() { ++stopped; return true; },
            });
            return client;
          }
          if (!native) throw Error('unexpected execution');
          assert.equal(text, transcript);
          const child = native.run(g, text);
          // Simulate losing the socket after even the offline desktop
          // client has finished. No subsequent lease may replay the task.
          if (mode === 'result-disconnect') offlineExit = once(child, 'close');
          return child;
        },
        transcribe: async (wave, signal) => {
          uploads++;
          if (uploads === 1) {
            await once(signal, 'abort');
            aborted++;
            throw Error('cancelled');
          }
          if (silence) {
            if (uploads !== 2) return '翻一页';
            return clicks ? localWhisper(wave, signal) : '[BLANK_AUDIO]   [BLANK_AUDIO]';
          }
          if (mode === 'timeout') {
            if (uploads === 3) return '向下';
            await once(signal, 'abort');
            throw Error('test timeout');
          }
          if (busy || mode === 'slow') {
            // Keep polling for longer than both legacy speech deadlines.
            const wait = busy ? 21000 : 10500;
            await require('node:timers/promises').setTimeout(wait, undefined, { signal });
          }
          if (backlog) return await localWhisper(wave, signal);
          if (sample && (mode === 'speech' || native)) {
            transcript = (await localWhisper(wave, signal)).trim();
            return transcript;
          }
          return uploads === 2 ? '向下' : '滚动';
        },
      }),
    }),
  });
  if (screen) account.share.freefall = () => undefined;
  const child = spawn('adb', ['-s', serial, 'shell', '-T', 'dalvikvm', '-cp', remote,
    'vip.fengzhu.bridge.VoiceProbeKt', lateDirect ? 'late-direct' : mode], { stdio: ['pipe', 'pipe', 'inherit'] });
  const done = once(child, 'close');
  const timer = setTimeout(() => child.kill(), 45000);
  let held, transcript = resultOnly ? 'Test KHLINK SAMPLE' : typed ? '向下滚动' : undefined, ok = false;
  try {
    if (backlog) {
      for (let i = 1; i <= 4; i++) {
        const file = path.join(companion, i + '.pcm');
        const size = statSync(file).size;
        const [min, max] = saturate ? [101, 130] : [5, 69];
        assert.ok(size >= min * 1920 && size <= max * 1920 && size % 2 === 0,
          'Use the matching short or long synthetic recording set');
        const clip = readFileSync(file);
        child.stdin.write(clip.toString('base64') + '\n');
      }
    }
    if (mode === 'speech' || mode === 'native') child.stdin.write(readFileSync(sample).toString('base64') + '\n');
    for await (const line of createInterface({ input: child.stdout })) {
      if (line === 'ok') { ok = true; continue; }
      // ADB replaces the network only. Both account handlers check addressing
      // and correlate real session/request IDs. No production socket or login.
      const payload = JSON.parse(line);
      const direct = mode === 'encode';
      const packet = direct ? payload : payload.args;
      const keys = () => Object.keys(packet).filter(k =>
        !['sessionId', 'pcId', 'phoneId', 'sentAt'].includes(k)).sort();
      let receipt;
      const dispatch = async () => {
        if (direct) return account.share.handle(packet, 'a'.repeat(64));
        assert.equal(payload.action, 'skydive.preview');
        await account.receive({
          socket, pc: 'test-pc', accountId: 'test-account', serverUrl: 'https://fixture.invalid',
          frame: { kind: 'file.command', sourceDeviceId: 'test-phone', targetDeviceId: 'test-pc', sequence: 0 },
          payload, reply: value => { receipt = value; },
        });
        assert.equal(receipt?.requestId, payload.requestId);
        assert.equal(receipt.sessionId, packet.sessionId);
        if (!receipt.ok) throw Error('Account refused ' + packet.op);
        return receipt.result;
      };
      const reply = value => {
        if (!direct && !value.pending && !value.failed) {
          // Cancellations get a synthetic acknowledgement but never reach the PC.
          if (packet.op === 'freefallDictateCancel') {
            value = { requestId: payload.requestId, sessionId: packet.sessionId, ok: true, result: value };
          } else {
            assert.equal(receipt.result, value);
            if (value.binaryJpeg) {
              if (!screen) assert.deepEqual(value[FILE_BLOB], Buffer.from('fake'));
              // Keep the matched, successful receipt but omit just the image.
              const missing = (mode === 'result-image' && packet.op === 'freefall') ||
                (mode === 'screen-image' && packet.op === 'piece');
              if (!missing) receipt.testBlob = value[FILE_BLOB].toString('base64');
            }
            value = receipt;
          }
        }
        child.stdin.write(JSON.stringify(value) + '\n');
      };
      if (packet.op === 'cancel' && !direct) {
        // A failed opening sends an unacknowledged cancellation on close.
        reply({ pending: true });
        continue;
      }
      if (reopen) {
        assert.ok(['begin', 'end'].includes(packet.op));
        operations.push(packet.op);
        if (packet.op === 'begin') openings.push(Date.now());
        const result = await dispatch();
        if (packet.op === 'begin') assert.equal(result.state, 'sharing');
        reply(result);
        continue;
      }
      if (stop) {
        operations.push(packet.op);
        if (packet.op === 'begin') openings.push(Date.now());
        assert.ok(['begin', 'frame', 'freefall', 'freefallStop', 'end'].includes(packet.op));
        if (!disconnectStop && packet.op === 'frame') {
          if (stopped === 1 && !native) time += 5100;
          if (stopped === 2) {
            if (native) assert.equal((await offlineExit)[1], 'SIGTERM');
            else client.emit('exit', null, 'SIGTERM');
          }
        }
        const result = await dispatch();
        if (packet.op === 'freefall' && native) {
          await Promise.race([native.received, offlineExit.then(() => { throw Error('client exited before input'); })]);
        }
        if (result.freefall && states.at(-1) !== result.freefall.state) states.push(result.freefall.state);
        reply(result);
        continue;
      }
      if (screen) {
        await screen.route(packet, dispatch, reply);
        continue;
      }
      if (packet.op === 'freefallDictateCancel') {
        lost++;
        if (mode === 'switch') grant.app = 'other';
        reply({ state: 'cancelled' }); // swallow the cancellation
        continue;
      }
      if (packet.op === 'freefallDictate') {
        ids.push(packet.n);
        if (lostUpload && packet.n === 2) {
          assert.equal(packet.cancelThrough, 1);
          delayed = dispatch;
          reply({ pending: true });
          continue;
        }
        if (packet.cancelThrough) retired.push(packet.cancelThrough);
        if (!held) {
          held = dispatch().then(() => 'unexpected', () => 'cancelled');
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(uploads, 1);
          reply({ pending: true });
          continue;
        }
        if (recoverDraft && packet.n === 2) {
          assert.equal(packet.wantReceipt, 1);
          draftSeconds = packet.dictationSeconds;
          const started = Date.now();
          draftReply = dispatch().then(result => {
            if (lateDirect) originalReceipt = receipt;
            console.log('transcription', { ms: Date.now() - started, frames, status: result.error || 'ok' });
            return result;
          }, () => ({ failed: true }));
          reply({ pending: true });
          continue;
        }
      }
      if (pause && packet.op === 'frame') {
        assert.equal(++frames, 1);
        // Deliver the poll but not its reply. Keep recognition in flight too.
        await dispatch();
        reply({ pending: true });
        continue;
      }
      if (packet.op === 'end') ends++;
      if (draftReply && packet.op === 'frame') frames++;
      if (packet.op === 'freefallDictateRead') {
        assert.ok(draftReply);
        assert.deepEqual(keys(), ['freefallToken', 'lease', 'n', 'op']);
        assert.equal(++draftReads, 1);
        assert.equal(packet.n, 2);
        const restored = await dispatch();
        assert.deepEqual(restored, await draftReply);
        if (lateDirect) {
          // Hold the actual first receipt until the text-only request fails.
          assert.notEqual(originalReceipt.requestId, receipt.requestId);
          assert.equal(originalReceipt.sessionId, receipt.sessionId);
          child.stdin.write(JSON.stringify(originalReceipt) + '\n');
        } else reply(restored);
        continue;
      }
      if (native && packet.op === 'freefall') {
        assert.equal(packet.text, transcript);
        submissions++;
        if (dropCommand && submissions === 1) {
          delayed = dispatch;
          reply({ pending: true });
          continue;
        }
        if (packet.cancelThrough) retired.push(packet.cancelThrough);
        assert.equal(commands, 0);
      } else assert.ok(['begin', 'frame', 'freefallDictate', 'end'].includes(packet.op), packet.op);
      const response = await dispatch();
      if (lostUpload && packet.op === 'freefall') {
        console.log('lost-upload', { receipt: response.receipt, uploads, commands });
        assert.equal(response.receipt, 'freefallStarted');
        assert.equal(packet.cancelFrom, 1);
        await assert.rejects(delayed(), /Account refused/);
      }
      if (mode === 'result-disconnect' && packet.op === 'freefall') {
        assert.equal(response.receipt, 'freefallStarted');
        assert.equal((await offlineExit)[0], 0);
      }
      if (dropReply && packet.op === 'freefall') {
        assert.equal(response.receipt, 'freefallStarted');
        reply({ pending: true });
        continue;
      }
      if (packet.receiptFor !== undefined) {
        pulls++;
        assert.deepEqual(keys(), ['lease', 'op', 'receiptFor', 'receiptFrame', 'seq']);
        assert.equal(packet.op, 'frame');
        assert.equal(response.receiptFrame, packet.receiptFrame);
        assert.equal(response.receiptFor, packet.receiptFor);
        assert.equal(response.receipt, dropCommand ? 'freefallNotReceived' : 'freefallStarted');
        if (dropCommand) {
          await assert.rejects(delayed(), /Account refused/);
          assert.equal(commands, 0);
        }
      }
      reply(response);
    }
    if (reopen) {
      assert.equal((await done)[0], 0);
      assert.ok(ended && ok);
      const sent = ['reopen-immediate', 'reopen-partial', 'reopen-ready'].includes(mode);
      assert.deepEqual(operations, sent ? ['begin', 'end', 'begin', 'end'] : ['begin', 'end']);
      const gap = sent ? openings[1] - openings[0] : null;
      console.log(mode, { openingGapMs: gap, operations });
      if (sent) assert.ok(gap >= 3000 && gap < 4700);
      return;
    }
    if (stop) {
      assert.equal((await done)[0], 0);
      assert.ok(ended && ok);
      if (disconnectStop) {
        assert.deepEqual(operations.filter(op => op !== 'frame'), ['begin', 'freefall', 'freefallStop', 'end', 'begin', 'end']);
        assert.deepEqual(states, ['idle', 'running', 'stopping', 'waitingClient', 'idle']);
        assert.equal(slot.child, null);
        const gap = openings[1] - openings[0];
        console.log({ openingGapMs: gap });
        assert.ok(gap >= 3000);
        assert.equal((await offlineExit)[1], 'SIGTERM');
      }
      assert.deepEqual([commands, stopped, uploads], [1, 2, 0]);
      if (!disconnectStop) assert.deepEqual(states, ['idle', 'running', 'stopping', 'stopFailed', 'stopping', 'stopped']);
      if (native) {
        assert.ok(elapsed >= 5000 && elapsed < 12000);
        native.verify();
      }
      console.log({ commands, stopped, uploads, states, elapsed });
      return;
    }
    if (screen) {
      assert.equal((await done)[0], 0);
      assert.ok(ended && ok);
      assert.equal(commands, 0);
      assert.equal(uploads, 0);
      screen.verify();
      return;
    }
    assert.equal(draftReads, recoverDraft ? 1 : 0);
    if (recoverDraft) assert.ok(frames > 0);
    assert.equal(pulls, dropCommand || dropReply || mode === 'result-image' ? 1 : 0);
    assert.equal(submissions, dropCommand ? 2 : native ? 1 : 0);
    const [code] = await done;
    console.log(lateDirect ? 'late-direct' : mode, { code, ids, retired, uploads, aborted, draftReads, submissions, pulls, commands, lost, ends, ended });
    assert.equal(code, 0);
    if (busy) assert.equal(draftSeconds, 30);
    assert.ok(ended && ok);
    if (resultOnly) {
      assert.equal(uploads, 0);
      assert.equal(commands, 1);
      native.verify();
      return;
    }
    assert.equal(await held, 'cancelled');
    assert.equal(aborted, 1);
    assert.equal(commands, native ? 1 : 0);
    native?.verify();
    if (pause) {
      assert.equal(frames, 1);
      assert.equal(ends, 1);
      assert.equal(lost, 0);
      assert.deepEqual(ids, [1]);
      assert.equal(uploads, 1);
      assert.ok(!account.share.active);
      return;
    }
    assert.equal(lost, lostUpload ? 2 : 1);
    const expected = backlog ? (saturate ? 5 : 4) : lostUpload ? 2 : typed ? 1 : (silence || ['stream', 'timeout'].includes(mode)) ? 3 : 2;
    assert.deepEqual(ids, Array.from({ length: expected }, (_, i) => i + 1));
    assert.deepEqual(retired, mode === 'switch' ? [] : lostUpload ? [2] : [1]);
    assert.equal(uploads, lostUpload ? 1 : ids.length);
  } finally {
    clearTimeout(timer);
    if (terminate) client.kill = terminate;
    account.close();
    if (child.exitCode == null && child.signalCode == null) child.kill();
    await native?.close();
  }
}

async function main() {
  assert.ok(statSync(local).isFile());
  if (sample) assert.ok(statSync(sample).size <= 166 * 1920);
  adb('shell', 'mkdir', '-m', '700', folder);
  try {
    adb('push', local, remote);
    adb('shell', 'chmod', '400', remote);
    if (lateDirect) {
      assert.ok(sample, 'Supply the synthetic speech PCM fixture');
      return await run('speech');
    }
    if (busy) return await run(sample ? 'speech' : 'slow');
    if (silence) return await run(clicks ? 'silence-clicks' : 'silence');
    if (pause) return await run('pause');
    if (stop) return await run(disconnectStop ? 'stop-disconnect' : 'stop');
    if (backlog) return await run(saturate ? 'backlog-full' : 'backlog');
    if (offlineResults) {
      if (sample) await run('native', { script: 'say "已完成演练"', code: 0 });
      const question = 'say "下一步往哪里滚动？"';
      for (const [name, script, code] of [
        ['question', question, 0], ['hidden', question, 0], ['done', 'done "ok"', 0],
        ['image', 'done "ok"', 0], ['disconnect', 'done "ok"', 0],
        ['repeat', 'type "abcd"', 1], ['limit', '??? command', 1], ['stuck', 'click 30 60', 1],
      ]) await run('result-' + name, { script, code });
      return;
    }
    if (reopen) {
      for (const mode of ['immediate', 'partial', 'ready', 'cancel', 'switch', 'offline']) await run('reopen-' + mode);
      return;
    }
    if (screenOnly) {
      const modes = switching ? ['switch-pending', 'switch-late', 'switch-ready']
        : arg === '--launch' ? ['launch-freefall', 'launch-quiet', 'launch-listen']
        : legacy ? ['screen-full', 'screen-legacy-loss', 'screen-switch']
        : ['screen-full', 'screen-request', 'screen-last', 'screen-reply', 'screen-image', 'screen-slow', 'screen-switch'];
      for (const mode of modes)
        await run(mode);
      return;
    }
    for (const mode of ['basic', 'encode', 'switch', 'stream', 'slow', 'timeout']) await run(mode);
    if (sample) await run(windowsClient ? 'native' : 'speech');
    if (windowsClient) for (const mode of ['typed', 'lost-upload', 'lost-command', 'lost-reply']) await run(mode);
  } finally {
    // A cleanup failure must not replace the original transfer/test error.
    try { await cleanupProbe(adb, folder, ['voice.jar']); }
    catch (error) {
      process.exitCode = 1;
      console.error('Check test cleanup:', folder, error.message);
    }
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
