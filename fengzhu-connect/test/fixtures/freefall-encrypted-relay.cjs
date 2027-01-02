'use strict';

// Companion for FreefallRelayInstrumentedTest. No live account, desktop,
// microphone or external network. Optional --synthetic uses local Whisper
// for the second Windows clip, or the one Mac clip when --mac-dry-run
// --mac-question with -e macDryRun yes -e macQuestion yes tests a separate
// confirmed answer in dry-run mode instead of a voice clip.
// --lose-poll-request drops a poll during Windows transcription or a Mac
// question. --lose-poll-reply holds that response until after the fresh
// image is sent. Log only the event timings, never payloads or identifiers.
// --lose-dictation withholds a successful Whisper reply until one
// transcript-only read, also usable alongside poll or task reply loss.
// --lose-cancel drops the first dictation cancel before delivery. For Mac
// use --mac-dry-run --mac-whisper and add -e loseCancel yes on Android.
// The second upload must still transcribe, without retrying the first one.
// --drop-piece loses the first UHD continuation before the encrypted reply.
// --omit-piece-blob delivers that matched receipt without the companion image.
// Both cases require -e losePiece yes on Android.
// --omit-poll-blob omits the picture from one ordinary refresh during dictation.
// --slow-whisper with --synthetic queues local inference past both legacy deadlines.
// --timeout-receipt with --lose-dictation and Android -e timeoutReceipt yes
// drops the timeout reply, then accepts a fresh clip on the same lease.
// --late-reconnect injects the held reply only after the same phone is back.
// The probe must receive exactly this live packet, and no history replay.
// --mac-drop-command delays the first command until its read-only gap
// receipt has invalidated the original frame. With --mac-question it holds
// the answer instead. Only a new confirmation runs.
// --mac-slow-action holds each simulated task acknowledgement until Android
// has issued its status query. Deliver the original late response as well.
// --mac-drop-replies drops every completed freefall command reply before
// encryption, requiring a separate read-only request for each response.
// Add --omit-receipt-blob to keep the matched receipt but lose its image.
// Only one fresh read without the command should follow each missing image.
// --mac-whisper is paired with -e macDryRun yes -e macWhisper yes on Android.
// Only trust the test's loopback CA.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const WebSocket = require('ws');

function connector() {
  const account = require('../../src/skydive-account');
  function loseCancel(args, totals) {
    if (!workerData.loseCancel || args.op !== 'freefallDictateCancel' || args.n !== 1) return false;
    assert.ok(!totals.lostCancel);
    totals.lostCancel = 1;
    tracePoll('lost-cancel');
    return true;
  }
  let draft;
  function receiveDictation(input, receive, totals) {
    const { args, requestId } = input.payload;
    return receive({ ...input, reply: payload => {
      if (args.op === 'freefallDictate') {
        if (!payload.ok) return input.reply(payload); // cancelled first clip
        assert.equal(args.wantReceipt, 1);
        if (workerData.timeoutReceipt && args.n === 3) {
          assert.equal(payload.result.text, '下一段');
          return input.reply(payload);
        }
        assert.ok(!draft);
        if (workerData.timeoutReceipt) {
          assert.equal(args.n, 2);
          assert.equal(payload.result.error, 'timeout');
          assert.ok(!('text' in payload.result));
        } else assert.ok(payload.result.text, payload.result.error || 'missing transcript');
        totals.lostDraft = (totals.lostDraft || 0) + 1;
        draft = { requestId, result: payload.result, late: () => input.reply(payload) };
        tracePoll('hold-draft');
        return;
      }
      assert.equal(args.op, 'freefallDictateRead');
      assert.notEqual(requestId, draft.requestId);
      assert.ok(!('text' in args || 'clips' in args || 'seq' in args));
      assert.deepEqual(payload.result, draft.result);
      totals.readDraft = (totals.readDraft || 0) + 1;
      tracePoll('recover-draft');
      input.reply(payload);
      function release() {
        draft.late();
        parentPort.postMessage({ event: 'lateSent', data: { id: draft.requestId, session: payload.sessionId } });
      }
      if (workerData.lateReconnect) {
        const resume = ({ op }) => {
          if (op !== 'releaseLate') return;
          parentPort.off('message', resume);
          release();
        };
        parentPort.on('message', resume);
      } else setTimeout(release, 400).unref();
    } });
  }
  let missing;
  let pollStart;
  const tracePoll = event => {
    const now = performance.now();
    pollStart ??= now;
    console.log('poll-test', event, Math.round(now - pollStart), 'ms');
  };
  function replyWithoutImage(input, payload) {
    const { FILE_BLOB } = require('../../src/crypto');
    assert.equal(payload.result.binaryJpeg, true);
    assert.ok(Buffer.isBuffer(payload.result[FILE_BLOB]));
    delete payload.result[FILE_BLOB];
    return input.reply(payload);
  }
  function receiveWithPollLoss(input, receive, totals) {
    const inFlight = workerData.mac ? totals.actions === 1 : totals.uploads === 1 && !totals.cancelled;
    const checkStatus = result => workerData.mac ? assert.equal(result.freefall.question, 'Which way should I scroll?')
      : assert.equal(result.status, 'recognizing');
    const { args, requestId } = input.payload;
    if (args.op === 'begin' || args.op === 'freefallDictate' || args.op === 'freefall') tracePoll(args.op);
    if (!missing && args.op === 'frame' && args.base && inFlight) {
      tracePoll('lose-' + workerData.losePoll);
      missing = { requestId, seq: args.seq, frame: args.base };
      totals.missedPoll++;
      if (workerData.losePoll === 'request') return;
      return receive({ ...input, reply: payload => {
        checkStatus(payload.result);
        if (workerData.losePoll === 'attachment') return replyWithoutImage(input, payload);
        // Deliver the late original after the replacement, under its old transport ID.
        missing.late = () => input.reply(payload);
      } });
    }
    if (args.refreshAfter !== undefined) {
      tracePoll('refresh-request');
      assert.equal(args.op, 'frame');
      assert.equal(args.refreshAfter, missing.frame);
      assert.equal(args.seq, missing.seq);
      assert.notEqual(requestId, missing.requestId);
      assert.ok(!('text' in args || 'listen' in args || 'base' in args || 'clips' in args || 'freefallToken' in args));
      return receive({ ...input, reply: payload => {
        assert.equal(payload.ok, true, payload.error);
        assert.equal(payload.result.refreshedAfter, missing.frame);
        assert.notEqual(payload.result.frame, missing.frame);
        checkStatus(payload.result);
        tracePoll('refresh-reply');
        totals.refreshed++;
        input.reply(payload);
        missing.late?.();
      } });
    }
    return receive(input);
  }
  if (workerData.mac) {
    const { MacFreefallPanel } = require('../../src/freefall-mac');
    const totals = { actions: 0, drafts: 0 };
    let releaseAction, spokenDraft, delayedCommand, missingReceiptFrame;
    if (workerData.omitReceiptBlob) totals.freshAfterReceipt = 0;
    if (workerData.slowAction) Object.assign(totals, { overlapped: 0, recovered: 0 });
    if (workerData.losePoll) Object.assign(totals, { missedPoll: 0, refreshed: 0 });
    if (workerData.dropReplies) Object.assign(totals, { dropped: 0, recovered: 0 });
    const start = () => new MacFreefallPanel({
      consent: () => ({
        mode: 'dry-run', questions: workerData.macQuestion, whisper: workerData.macVoice, async open() {},
        async exchange(data) { return data === 'check' ? 'ok' : data.split(' ')[1]; },
        close() { parentPort.postMessage({ event: 'totals', data: totals }); },
      }),
      transcribe: async (wave, signal) => {
        assert.ok(workerData.macVoice);
        assert.equal(totals.actions, 0);
        assert.equal(wave.toString('ascii', 0, 4), 'RIFF');
        assert.ok(wave.length > 44);
        if (workerData.loseCancel && !totals.firstClip) {
          totals.firstClip = 1;
          await once(signal, 'abort');
          totals.cancelled = 1;
          await sleep(80);
          return '上一段旧草稿';
        }
        const text = workerData.synthetic
          ? await require('../../src/freefall-voice').localWhisper(wave, signal) : '向下滚动';
        assert.match(text, /向下/);
        spokenDraft = text.trim();
        totals.drafts++;
        return text;
      },
      find: async () => {
        const value = { mode: 'dry-run', seq: 1, jpeg: workerData.jpeg, tasks: [] };
        const call = async (op, fields) => {
          if (op === 'observe') {
            const current = value.tasks.at(-1);
            if (current) Object.assign(current, workerData.macQuestion && totals.actions === 1
              ? { state: 'done', outcome: 'needs_input', notes: ['private', 'Which way should I scroll?'] }
              : { state: 'done', outcome: 'completed' });
            return value;
          }
          assert.equal(op, 'run_task');
          assert.equal(totals.drafts, Number(workerData.macVoice));
          if (workerData.macVoice) {
            assert.equal(fields.mode, 'dry-run');
            assert.ok(spokenDraft && fields.text === spokenDraft, 'command differed from recognized voice');
            totals.matchedVoice = true;
          } else {
            const text = workerData.macQuestion && !totals.actions
              ? 'Ask which direction I want before scrolling' : 'scroll down';
            assert.deepEqual(fields, { mode: 'dry-run', text });
          }
          totals.actions++;
          const task = { task_id: 72 + totals.actions, origin: 'model', state: 'active' };
          value.tasks.push(task);
          if (workerData.slowAction) {
            tracePoll('accepted');
            await new Promise(resolve => { releaseAction = resolve; });
            tracePoll('late-ack');
          }
          return task;
        };
        return { value, call };
      },
    });
    account.AccountSkydive = class extends account.AccountSkydive {
      constructor(opts) { super({ ...opts, platform: 'darwin', start }); }
      async receive(input) {
        if (loseCancel(input.payload.args, totals)) return;
        if (workerData.loseDictation && ['freefallDictate', 'freefallDictateRead'].includes(input.payload.args.op))
          return receiveDictation(input, next => super.receive(next), totals);
        if (workerData.losePoll) return receiveWithPollLoss(input, next => super.receive(next), totals);
        if (missingReceiptFrame) {
          const { args } = input.payload;
          return super.receive({ ...input, reply: payload => {
            assert.equal(args.op, 'frame');
            assert.equal(args.refreshAfter, missingReceiptFrame);
            assert.equal(args.maxEdge, 1280);
            assert.ok(!('text' in args || 'freefallToken' in args || 'base' in args || 'clips' in args || 'receiptFor' in args));
            assert.equal(payload.result.refreshedAfter, missingReceiptFrame);
            assert.ok(!payload.result.receipt);
            totals.freshAfterReceipt++;
            missingReceiptFrame = undefined;
            return input.reply(payload);
          } });
        }
        if (workerData.dropCommand && !totals.lateRejected && totals.actions === Number(workerData.macQuestion)) {
          const { args } = input.payload;
          if (args.op === 'freefall') {
            assert.ok(!delayedCommand, 'the phone automatically resent the command');
            delayedCommand = input;
            return;
          }
          if (args.receiptFor !== undefined) {
            assert.ok(delayedCommand);
            assert.equal(args.op, 'frame');
            assert.equal(args.receiptFrame, delayedCommand.payload.args.frame);
            assert.equal(args.receiptFor, delayedCommand.payload.args.seq);
            assert.ok(!('text' in args || 'freefallToken' in args || 'clips' in args || 'base' in args));
            let recovered, late;
            await super.receive({ ...input, reply: value => { recovered = value; } });
            assert.equal(recovered.result.receipt, 'freefallNotReceived');
            assert.equal(recovered.result.receiptFrame, args.receiptFrame);
            await super.receive({ ...delayedCommand, reply: value => { late = value; } });
            assert.equal(late.ok, false);
            assert.equal(totals.actions, Number(workerData.macQuestion));
            delayedCommand = undefined;
            totals.lateRejected = 1;
            if (workerData.omitReceiptBlob) {
              missingReceiptFrame = recovered.result.frame;
              return replyWithoutImage(input, recovered);
            }
            return input.reply(recovered);
          }
        }
        if (workerData.slowAction && input.payload.args.receiptFor !== undefined) {
          const { args } = input.payload;
          assert.equal(args.op, 'frame');
          assert.ok(!('text' in args || 'freefallToken' in args || 'base' in args));
          assert.ok(releaseAction);
          totals.overlapped++;
          tracePoll('overlap');
          const result = super.receive({ ...input, reply: payload => {
            if (!payload.ok) return input.reply(payload);
            assert.equal(payload.result.receiptFor, args.seq - 1);
            assert.equal(payload.result.receipt, 'freefallStarted');
            totals.recovered++;
            return input.reply(payload);
          } });
          releaseAction();
          releaseAction = undefined;
          return result;
        }
        if (!workerData.dropReplies) return super.receive(input);
        const { args } = input.payload;
        return super.receive({ ...input, reply: payload => {
          if (args.op === 'freefall') {
            assert.equal(payload.result.receipt, 'freefallStarted');
            totals.dropped++;
            return;
          }
          if (args.receiptFor !== undefined) {
            assert.equal(args.op, 'frame');
            assert.ok(!('text' in args || 'freefallToken' in args || 'base' in args || 'clips' in args));
            assert.equal(payload.result.receiptFor, args.seq - 1);
            assert.equal(payload.result.receipt, 'freefallStarted');
            totals.recovered++;
            if (workerData.omitReceiptBlob) {
              missingReceiptFrame = payload.result.frame;
              return replyWithoutImage(input, payload);
            }
          }
          return input.reply(payload);
        } });
      }
    };
    require('../../src/skydive-relay');
    return;
  }
  const { FreefallSession } = require('../../src/freefall');
  const totals = { uploads: 0, cancelled: 0, actions: 0, sizes: [] };
  if (workerData.dropPiece) Object.assign(totals, { dropped: 0, replaced: 0 });
  if (workerData.losePoll) Object.assign(totals, { missedPoll: 0, refreshed: 0, resumedUhd: false });
  let missOnceAt = Infinity;
  const start = () => ({
    async read({ op, delta, maxEdge }) {
      if (op === 'piece') return { state: 'sharing', piece: 1, jpeg: Buffer.alloc(31, 2).toString('base64') };
      if (workerData.dropPiece && maxEdge === 1920) {
        assert.equal(op, 'frame');
        assert.equal(delta, false);
        return { state: 'sharing', allowed: ['draft'], jpeg: Buffer.from([7, 8]).toString('base64') };
      }
      if (workerData.losePoll && maxEdge === 1280) {
        assert.equal(op, 'frame');
        assert.equal(delta, false);
        assert.equal(totals.uploads, 1);
        assert.equal(totals.cancelled, 0);
        return { state: 'sharing', allowed: ['draft'], jpeg: 'AQID', status: 'recognizing' };
      }
      if (totals.refreshed) totals.resumedUhd = true;
      assert.equal(maxEdge, 3840);
      assert.ok(['begin', 'frame'].includes(op));
      const status = totals.cancelled === 1 ? 'cancelled-once' : totals.uploads ? 'recognizing' : 'idle';
      if (workerData.losePoll === 'attachment' && totals.missedPoll && !totals.refreshed)
        return { state: 'sharing', allowed: ['draft'], status, jpeg: 'AQID' };
      return { state: 'sharing', allowed: ['draft'], status, ...(delta ? { unchanged: true } :
        { jpeg: Buffer.alloc(270000, 1).toString('base64'), parts: 2 }) };
    },
    close(ended) { parentPort.postMessage({ event: 'totals', data: { ...totals, ended } }); },
  });
  account.AccountSkydive = class extends account.AccountSkydive {
    constructor(opts) {
      super({ ...opts, start, platform: 'win32' });
      this.share.freefall = () => new FreefallSession({
        read: async () => {
          if (Date.now() >= missOnceAt) {
            missOnceAt = Infinity;
            throw Error('settings temporarily unavailable');
          }
          return { app: 'notepad', mode: 'dry-run', exe: 'fixture', whisper: true };
        },
        run: () => { totals.actions++; throw Error('execution not allowed'); },
        transcribe: async (wave, signal) => {
          totals.sizes.push(wave.length);
          if (workerData.losePoll) tracePoll('recognizing');
          if (++totals.uploads === 1) {
            await once(signal, 'abort');
            totals.cancelled++;
            await sleep(50);
            return 'stale text';
          }
          if (workerData.timeoutReceipt) {
            if (totals.uploads === 3) return '下一段';
            await once(signal, 'abort');
            return 'stale text after timeout';
          }
          if (workerData.synthetic) {
            if (workerData.slowWhisper) {
              tracePoll('queued');
              await sleep(19000, undefined, { signal });
              tracePoll('inference');
            }
            const text = await require('../../src/freefall-voice').localWhisper(wave, signal);
            assert.match(text, /向下/);
            missOnceAt = Date.now() + 2000;
            return text;
          }
          await sleep(100);
          return '第二句';
        },
      });
    }
    async receive(input) {
      if (loseCancel(input.payload.args, totals)) return;
      if (workerData.loseDictation && ['freefallDictate', 'freefallDictateRead'].includes(input.payload.args.op))
        return receiveDictation(input, next => super.receive(next), totals);
      if (workerData.losePoll) return receiveWithPollLoss(input, next => super.receive(next), totals);
      if (!workerData.dropPiece) return super.receive(input);
      const { args } = input.payload;
      if (workerData.dropPiece === 'request' && args.op === 'piece' && !totals.dropped) {
        totals.dropped++;
        this.delayedPiece = input;
        return;
      }
      await super.receive({ ...input, reply: payload => {
        if (args.op === 'piece' && !totals.dropped) {
          assert.equal(payload.result.piece, 1);
          totals.dropped++;
          if (workerData.dropPiece === 'attachment') return replyWithoutImage(input, payload);
          return;
        }
        if (args.replaceFrame !== undefined) {
          assert.equal(args.op, 'frame');
          assert.ok(!('text' in args || 'freefallToken' in args || 'base' in args || 'listen' in args));
          assert.equal(payload.result.replacedFrame, args.replaceFrame);
          totals.replaced++;
        }
        return input.reply(payload);
      } });
      if (args.replaceFrame && this.delayedPiece) {
        // Redeliver only after the replacement. No old pixels may escape.
        await super.receive({ ...this.delayedPiece, reply: payload => {
          assert.equal(payload.ok, false);
          assert.equal(payload.result, undefined);
          totals.lateRefused = 1;
        } });
        this.delayedPiece = undefined;
      }
    }
  };
  require('../../src/skydive-relay');
}

async function main() {
  const mac = process.argv.includes('--mac-dry-run');
  const macVoice = process.argv.includes('--mac-whisper');
  const macQuestion = process.argv.includes('--mac-question');
  const dropReplies = process.argv.includes('--mac-drop-replies');
  const omitReceiptBlob = process.argv.includes('--omit-receipt-blob');
  const dropCommand = process.argv.includes('--mac-drop-command');
  assert.ok(!omitReceiptBlob || dropReplies || dropCommand,
    '--omit-receipt-blob requires --mac-drop-replies or --mac-drop-command');
  const slowAction = process.argv.includes('--mac-slow-action');
  // Pair either option with the instrumented test's -e losePiece yes.
  const dropPiece = process.argv.includes('--drop-piece-request') ? 'request' :
    process.argv.includes('--omit-piece-blob') ? 'attachment' :
    process.argv.includes('--drop-piece') ? 'reply' : null;
  const loseDictation = process.argv.includes('--lose-dictation');
  const slowWhisper = process.argv.includes('--slow-whisper');
  assert.ok(!slowWhisper || (!mac && process.argv.includes('--synthetic')),
    '--slow-whisper requires the synthetic Windows fixture');
  const timeoutReceipt = process.argv.includes('--timeout-receipt');
  assert.ok(!timeoutReceipt || (loseDictation && !mac && !process.argv.includes('--synthetic')),
    '--timeout-receipt requires Windows fixture with --lose-dictation and no Whisper');
  const lateReconnect = process.argv.includes('--late-reconnect');
  assert.ok(!lateReconnect || loseDictation, '--late-reconnect requires --lose-dictation');
  const loseCancel = process.argv.includes('--lose-cancel');
  assert.ok(!loseCancel || !mac || macVoice, 'Mac cancel loss requires --mac-whisper');
  assert.ok(!loseDictation || !mac || macVoice, 'Mac dictation loss requires --mac-whisper');
  const losePoll = process.argv.includes('--lose-poll-request') ? 'request' :
    process.argv.includes('--omit-poll-blob') ? 'attachment' :
    process.argv.includes('--lose-poll-reply') ? 'reply' : null;
  assert.ok(losePoll !== 'attachment' || !mac, '--omit-poll-blob requires Windows fixture');
  assert.ok(!losePoll || (!dropReplies && !dropPiece && (!mac || macQuestion)), 'choose either poll loss, piece loss or action loss; Mac poll loss requires --mac-question');
  assert.ok(!slowAction || (mac && !dropReplies && !losePoll), '--mac-slow-action requires a Mac fixture without other action or poll loss');
  assert.ok(!dropCommand || (mac && !slowAction && !dropReplies && !losePoll),
    '--mac-drop-command requires a Mac fixture without other action or poll loss');
  assert.ok(!dropPiece || !mac, '--drop-piece requires Windows fixture');
  assert.ok(!dropReplies || mac, '--mac-drop-replies requires --mac-dry-run');
  assert.ok(!macQuestion || (mac && !macVoice), '--mac-question requires --mac-dry-run without --mac-whisper');
  assert.ok(mac || !macVoice, '--mac-whisper requires --mac-dry-run');
  const ts = require('typescript');
  require.extensions['.ts'] = (mod, fileName) => mod._compile(ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
    fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      experimentalDecorators: true, emitDecoratorMetadata: true, esModuleInterop: true },
  }).outputText, fileName);
  const { DatabaseService } = require('../../../fengzhu-server/src/database.service');
  const { TrafficService } = require('../../../fengzhu-server/src/traffic.service');
  const { RelayGateway } = require('../../../fengzhu-server/src/relay.gateway');
  const cert = fs.readFileSync('.build/relay-test.crt', 'utf8');
  const server = require('node:https').createServer({ cert, key: fs.readFileSync('.build/relay-test.key') });
  process.env.SQLITE_PATH = ':memory:';
  process.env.KH_LINK_TRAFFIC_SUMMARY_FILE = '';
  process.env.KH_LINK_FREE_MONTHLY_BYTES = '10000000';
  process.env.TOKEN_SIGNING_KEY = Buffer.alloc(32, 7).toString('base64');
  const database = new DatabaseService();
  database.onModuleInit();
  const accountId = database.upsertAccount({ subject: '501', displayName: 'test', disabled: false });
  const types = { 'fixture-pc': 'connector', 'fixture-phone': 'android', 'fixture-other': 'connector' };
  for (const [id, type] of Object.entries(types)) database.upsertAccountDevice({ accountId, id, name: id, type });
  const traffic = new TrafficService(database);
  const gateway = new RelayGateway({ verifyAccess() { throw Error('no legacy'); } }, {
    verify(token) {
      assert.ok(Object.hasOwn(types, token));
      return { sub: accountId, deviceId: token, type: types[token], exp: Date.now() + 180000, version: 2 };
    },
  }, { forAccount: () => ({ canWrite: true, source: 'khquant' }) }, database, traffic);
  gateway.attach(server);
  const packets = [];
  const done = new Promise(resolve => gateway.accountWss.on('connection', socket => {
    if (socket.accountClaims?.deviceId !== 'fixture-phone') return;
    socket.once('close', resolve);
    socket.on('message', raw => {
      const frame = JSON.parse(raw);
      assert.equal(frame.targetDeviceId, 'fixture-pc');
      assert.equal(frame.kind, 'file.command');
      assert.ok(frame.ciphertext && frame.nonce && !frame.args && !frame.clips && !frame.action);
      packets.push(raw.length);
    });
  }));
  const url = 'wss://127.0.0.1:38762/bridge/v2/ws';
  const options = id => ({ ca: cert, headers: { Authorization: 'Bearer ' + id } });
  const observers = [];
  async function observe(id) {
    const socket = new WebSocket(url, options(id));
    observers.push(socket);
    const frames = [];
    socket.on('message', raw => frames.push(JSON.parse(raw)));
    await once(socket, 'message');
    assert.equal(frames[0].type, 'ready');
    return frames;
  }
  let worker;
  try {
    server.listen(38762, '127.0.0.1');
    await once(server, 'listening');
    const other = await observe('fixture-other');
    worker = new Worker(__filename, { workerData: { mode: 'relay', url, options: options('fixture-pc'),
      mac, macVoice, macQuestion, dropReplies, omitReceiptBlob, dropCommand, slowAction, dropPiece, losePoll, loseDictation, loseCancel, lateReconnect, timeoutReceipt, slowWhisper, jpeg: mac ? fs.readFileSync('.build/relay-test.jpg').toString('base64') : undefined,
      accountId, synthetic: process.argv.includes('--synthetic'), deviceId: 'fixture-pc', serverUrl: url, accountKey: Buffer.alloc(32, 7) } });
    let totals, noteLate;
    const sentLate = new Promise(resolve => { noteLate = resolve; });
    await new Promise(resolve => worker.on('message', ({ event, data }) => {
      if (event === 'error') throw Error(data);
      if (event === 'totals') totals = data;
      if (event === 'lateSent') noteLate(data);
      if (event === 'message' && JSON.parse(data).type === 'ready') resolve();
    }));
    console.log('fixture-ready');
    await done;
    if (loseDictation && totals?.readDraft === 1) {
      // Before checking replay, account separately for the live reply that
      // this fixture deliberately delays until after the read-back.
      const early = lateReconnect ? await observe('fixture-phone') : null;
      if (early) worker.postMessage({ op: 'releaseLate' });
      const delayed = await Promise.race([sentLate, sleep(2000, null, { ref: false })]);
      assert.ok(delayed);
      if (early) {
        const { ready, decryptJson } = require('../../src/crypto');
        await ready();
        for (let i = 0; early.length < 2 && i < 100; i++) await sleep(10);
        assert.equal(early.length, 2);
        const frame = early[1];
        assert.equal(frame.kind, 'file.result');
        assert.equal(frame.sequence, 0);
        assert.equal(frame.sourceDeviceId, 'fixture-pc');
        assert.equal(frame.targetDeviceId, 'fixture-phone');
        const actual = decryptJson(Buffer.alloc(32, 7), frame);
        assert.ok(actual.requestId === delayed.id && actual.sessionId === delayed.session);
        assert.equal(actual.result.state, 'dictation');
        const probe = observers.at(-1);
        const closed = once(probe, 'close');
        probe.close();
        await closed;
        assert.equal(early.length, 2);
        console.log('confirmed-late-live-draft');
      }
    }
    const reconnected = await observe('fixture-phone');
    await sleep(400);
    const big = packets.filter(size => size > 130000);
    const stored = database.latestAccountEventSequence(accountId);
    console.log(JSON.stringify({ totals, big, stored, packets: packets.length, other: other.length - 1, replay: reconnected.length - 1 }));
    if (mac) {
      const actions = macQuestion ? 2 : 1;
      assert.deepEqual(totals, { actions, drafts: Number(macVoice),
        ...(macVoice ? { matchedVoice: true } : {}),
        ...(loseCancel ? { firstClip: 1, lostCancel: 1, cancelled: 1 } : {}),
        ...(loseDictation ? { lostDraft: 1, readDraft: 1 } : {}),
        ...(losePoll ? { missedPoll: 1, refreshed: 1 } : {}),
        ...(slowAction ? { overlapped: actions, recovered: actions } : {}),
        ...(dropCommand ? { lateRejected: 1 } : {}),
        ...(omitReceiptBlob ? { freshAfterReceipt: dropCommand ? 1 : actions } : {}),
        ...(dropReplies ? { dropped: actions, recovered: actions } : {}) });
      assert.equal(big.length, 0);
    } else {
      const uploads = timeoutReceipt ? 3 : 2;
      assert.deepEqual(totals, { uploads, cancelled: 1, actions: 0, sizes: Array(uploads).fill(318764), ended: true,
        ...(loseDictation ? { lostDraft: 1, readDraft: 1 } : {}),
        ...(loseCancel ? { lostCancel: 1 } : {}),
        ...(dropPiece ? { dropped: 1, replaced: 1 } : {}),
        ...(dropPiece === 'request' ? { lateRefused: 1 } : {}),
        ...(losePoll ? { missedPoll: 1, refreshed: 1, resumedUhd: true } : {}) });
      assert.equal(big.length, uploads);
    }
    assert.equal(stored, 0);
    assert.equal(other.length, 1);
    assert.equal(reconnected.length, 1);
    assert.deepEqual(database.listAccountEvents(accountId, 'fixture-pc', 0, 100, true), []);
    console.log('relay-test-ok');
  } finally {
    worker?.postMessage({ op: 'terminate' });
    for (const client of observers) client.terminate();
    gateway.onModuleDestroy();
    traffic.onModuleDestroy();
    database.onModuleDestroy();
    server.close();
  }
}

if (!isMainThread) connector();
else if (require.main === module) {
  setTimeout(() => { console.error('fixture timeout'); process.exit(1); }, 180000).unref();
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
