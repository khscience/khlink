'use strict';

const { createHash, randomInt, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { FILE_BLOB } = require('./crypto');
const { FreefallSession } = require('./freefall');
const { extendedDictationSeconds } = require('./freefall-voice');
const { unpackVoice } = require('./skydive-adpcm');

function refuse(publicReason) {
  throw Object.assign(new Error(publicReason), { publicReason });
}

// Single outstanding read. No actions are queued for replay and neither the
// Windows helper nor the connector writes screen frames or text to disk.
function startPanel(launch = spawn) {
  const child = launch(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-STA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File',
      path.resolve(__dirname, '../scripts/skydive-share.ps1')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let pending, buffer = '', closed = false, tag = 0;
  const audio = new Map();
  function close(ended) {
    if (closed) return;
    closed = true;
    // Say goodbye first when the phone hung up, so the desktop can stop
    // Skydive at once. A killed share only looks like a lost connection.
    if (ended === true && child.stdin?.writable) {
      child.stdin.end('{"op":"end"}\n');
      const late = setTimeout(() => child.kill(), 2500);
      child.once('exit', () => clearTimeout(late));
    } else child.kill();
    buffer = '';
    pending?.reject(new Error('panel closed'));
    pending = null;
    for (const request of audio.values()) request.reject(new Error('panel closed'));
    audio.clear();
  }
  const lost = () => close();
  child.once('exit', lost);
  child.once('error', lost);
  child.stdin.on('error', lost);
  child.stdout.on('error', lost);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    if (closed) return;
    buffer += chunk;
    try {
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        if (end > 395000) return close();
        const result = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (result.tag) {
          const task = audio.get(result.tag);
          if (!task) return close();
          audio.delete(result.tag);
          task.resolve(result.ok === true && result.skipped ? 'skipped' : result.ok === true);
        } else {
          pending.resolve(result);
          pending = null;
        }
      }
      if (buffer.length > 395000) close();
    } catch { close(); }
  });
  return {
    windowsConsent: true,
    close,
    audio(command) {
      // A slow native write must not prevent the matching close from
      // reaching the pipe. Reserve one control slot even across streams.
      if (closed) refuse('语音连接不可用');
      if (command.op === 'voice' && audio.size >= 20) return Promise.resolve('skipped');
      if (audio.size >= (command.op === 'voiceClose' ? 25 : 24)) refuse('语音连接不可用');
      return new Promise((resolve, reject) => {
        audio.set(++tag, { resolve, reject });
        child.stdin.write(JSON.stringify({ ...command, tag }) + '\n');
      });
    },
    read(command) {
      if (pending || closed) refuse('共享窗口已关闭');
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
        child.stdin.write(JSON.stringify(command) + '\n');
      });
    },
  };
}

const mutations = new Set(['open', 'draft', 'fill', 'submit', 'stop', 'listen', 'cancelListen', 'retry', 'resume']);
const voiceStates = new Set(['denied', 'panel', 'input', 'ready', 'busy', 'missing', 'error']);

const AUDIO_START_MS = 6000;
const AUDIO_IDLE_MS = 4000; // Below the phone's five-second acknowledgement timeout.
const AUDIO_RESYNC_MS = 1200;
// Spoken commands need every word more than the last half second. A relay
// round trip of 250 ms regularly delivers half a second of speech at once.
const AUDIO_LAG_MS = 1000;
const AUDIO_BURST_MS = 1080;

function stopAudio(s, reason) {
  const a = s.audio;
  if (!a) return;
  clearTimeout(a.timer);
  s.audio = null;
  if (reason !== 'share-end') {
    try { Promise.resolve(s.panel.audio({ op: 'voiceClose' })).catch(() => {}); } catch {}
  }
  // Never log PCM, device/stream IDs or user input. Summarize once, off the
  // packet hot path, so a receiver stall can be told apart from uplink jitter.
  try {
    s.voiceReport({ reason, packets: a.n, ...(a.slot ? { quiet: a.quiet, seconds: Math.round(a.slot * 0.06) } : {}), written: a.written, gaps: a.gaps, maxGapMs: a.maxGap,
      stale: a.stale, pressure: a.pressure, maxWriteMs: a.maxWrite });
  } catch { /* A diagnostic sink cannot block revocation or shutdown. */ }
}

function staleVoice(a, n, gap, now, sentAt) {
  // Use the cadence for unstamped senders and the relative transit time
  // for account packets. Absolute clocks can differ between devices.
  const offset = now - (n - 1) * 60;
  a.origin = Math.min(a.origin ?? offset, offset);
  const lag = offset - a.origin;
  const transit = Number.isSafeInteger(sentAt) ? now - sentAt : undefined;
  if (transit !== undefined) a.bestTransit = Math.min(a.bestTransit ?? transit, transit);
  const delay = transit === undefined ? lag : transit - a.bestTransit;
  if (n > 1 && gap >= AUDIO_RESYNC_MS) {
    a.gaps++;
    a.resync = true;
    a.lateSince = null;
  }
  // A delayed first batch has no earlier sample, but voiceOpen supplies a
  // baseline. Never rebase onto a stale queue draining at ordinary speed.
  if (a.resync || a.lastFresh === undefined) {
    if (delay > AUDIO_LAG_MS) return true;
    a.resync = false;
    a.origin = offset;
  } else if (lag > AUDIO_LAG_MS) {
    // Allow small clock drift and a change of route after paced arrivals.
    a.lateSince ??= now;
    if (now - a.lateSince < 120 || gap < 30 || gap > 100) return true;
    a.origin = offset;
  }
  a.lateSince = null;
  return false;
}

// `slot` counts the 60 ms blocks since the microphone opened, sent or not. A
// phone that skips pauses still tells the clock with it; on the plain form
// every block is its own packet and slot equals n.
async function voice(s, op, { stream, n, pcm, adpcm, slot, sentAt }, now) {
  if (typeof stream !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(stream))
    refuse('无效的语音连接');
  if (op === 'voiceClose') {
    if (stream === s.audio?.stream) stopAudio(s, 'client-close');
    return { stream };
  }
  // Audio is bound to the live lease, not the age of a screenshot. The
  // native sink rechecks consent, the unlocked desktop and recipient on
  // each write. Visual control still requires a fresh frame below.
  if (s.voice !== 'ready' || !s.granted || !s.panel.audio)
    refuse('电脑尚未准备好接收手机语音');
  if (op === 'voiceOpen') {
    s.streams ||= new Set();
    if (n !== 0 || s.audio || s.streams.has(stream) || s.streams.size >= 300) refuse('请重新开启手机语音');
    s.streams.add(stream);
    s.audio = { stream, n: 0, slot: 0, quiet: 0, opened: false, budget: AUDIO_BURST_MS, lateSince: null,
      openedAt: now, bestTransit: Number.isSafeInteger(sentAt) ? now - sentAt : undefined,
      written: 0, gaps: 0, maxGap: 0, stale: 0, pressure: 0, maxWrite: 0 };
  }
  const a = s.audio;
  if (!a || a.stream !== stream) refuse('语音已断开');
  let skip = false;
  let timeout = AUDIO_START_MS;
  let blocks = [];
  if (op === 'voice') {
    if (!a.opened || n !== a.n + 1) refuse('语音包无效或顺序已变化');
    const packed = adpcm !== undefined;
    if (packed) {
      // An empty packet only says that the phone is listening to a pause.
      blocks = adpcm === '' ? [] : unpackVoice(adpcm);
      if (!blocks || !Number.isSafeInteger(slot) || slot <= a.slot || slot - a.slot > 1000 || (n > 1 && !a.slot))
        refuse('语音包无效或顺序已变化');
    } else {
      if (a.slot || typeof pcm !== 'string' || pcm.length !== 2560 || !/^[A-Za-z0-9+/]+$/.test(pcm))
        refuse('语音包无效或顺序已变化');
      blocks = [pcm];
    }
    // Only the wait beyond the expected one is jitter.
    const gap = now - a.last - (packed && n > 1 ? (slot - a.slot - 1) * 60 : 0);
    const real = Math.max(0, now - a.last);
    if (packed) a.slot = slot;
    if (n > 1) a.maxGap = Math.max(a.maxGap, gap);
    const deadline = a.lastFresh === undefined ? a.openedAt + AUDIO_START_MS : a.lastFresh + AUDIO_IDLE_MS;
    if (now >= deadline) {
      stopAudio(s, 'idle');
      refuse('语音数据持续中断，已关闭麦克风，请重新开启');
    }
    // Old packets still need acknowledgements but cannot keep the stream alive.
    skip = staleVoice(a, packed ? slot : n, n > 1 ? gap : 0, now, sentAt);
    if (skip) {
      a.stale++;
      timeout = deadline - now;
    } else {
      a.lastFresh = now;
      timeout = AUDIO_IDLE_MS;
    }
    // Limit bursts independently of clock rebasing. Never queue a retry.
    a.budget = Math.min(AUDIO_BURST_MS, a.budget + real);
    if (!skip && a.budget < blocks.length * 60) { skip = true; a.pressure++; }
    if (!skip) a.budget -= blocks.length * 60;
    a.n = n;
  }
  a.last = now;
  clearTimeout(a.timer);
  a.timer = setTimeout(() => { if (s.audio === a) stopAudio(s, 'idle'); }, timeout).unref();
  try {
    if (skip) return { stream, n, skipped: true };
    if (op === 'voice' && !blocks.length) {
      a.quiet++;
      return { stream, n, quiet: true };
    }
    const started = performance.now();
    // Hand over all blocks at once: they are written in order, and waiting
    // for each would let a slow Windows sink delay the next packet.
    const written = await Promise.all(op === 'voice'
      ? blocks.map(block => s.panel.audio({ op, pcm: block })) : [s.panel.audio({ op })]);
    if (!written.every(Boolean) || s.audio !== a) throw new Error();
    const ok = written.every(result => result === 'skipped') ? 'skipped' : true;
    a.opened = true;
    if (op === 'voice') {
      a.maxWrite = Math.max(a.maxWrite, Math.round(performance.now() - started));
      if (ok === 'skipped') {
        a.pressure++;
        // A skip is a transport receipt, not a write. A stalled Windows
        // sink must not leave the phone transmitting into silence forever.
        a.blockedSince ??= now;
        if (now - a.blockedSince >= AUDIO_IDLE_MS) {
          stopAudio(s, 'sink-stalled');
          throw new Error('audio sink stalled');
        }
      } else {
        a.blockedSince = null;
        a.written++;
      }
    }
    if (op === 'voiceOpen') return { stream, n, packed: 1 };
    return ok === 'skipped' ? { stream, n, skipped: true } : { stream, n };
  } catch {
    if (s.audio === a) stopAudio(s, 'sink-error');
    refuse('电脑语音输入已中断，请核对 Skydive 和虚拟麦克风');
  }
}
// Loading Windows PowerShell and showing the first consent form can take
// longer than an idle lease. No extension for images, controls or audio.
const WINDOWS_OPEN_MS = 30000;
function armWatchdog(share, session, ms = 10000) {
  clearTimeout(session.timeout);
  session.timeout = setTimeout(() => { if (share.active === session) share.close(); }, ms).unref();
}

class SkydiveShare {
  constructor({ start = startPanel, now = Date.now, freefall = () => new FreefallSession(), onActivity,
    voiceReport = stats => console.log('[fengzhu-connect] skydive voice ' + JSON.stringify(stats)) } = {}) {
    this.freefall = freefall;
    this.onActivity = onActivity;
    this.start = start;
    this.now = now;
    this.voiceReport = voiceReport;
    this.lastBegin = -Infinity;
    this.attempt = 0;
  }

  close(ended = false) {
    const old = this.active;
    this.active = null;
    if (!old) return;
    this.onActivity?.(false);
    clearTimeout(old.timeout);
    old.resumeRead?.();
    stopAudio(old, 'share-end');
    if (old.freefall !== old.panel) old.freefall?.close();
    old.panel.close(ended);
  }

  // Only DirectHub has this id. Once the phone has used its lease it must
  // close with that lease, even if the same channel starts another preview.
  cancelOpening(id) {
    const s = this.active;
    if (id && s?.openingId === id && s.seq === 0) this.close(true);
  }

  async handle(packet, identity, openingId) {
    let { lease, seq } = packet;
    const { op, attempt, frame, text, preview, base, stream, n, pcm, adpcm, slot, listen, sentAt, retryToken, maxEdge, piece, freefall, freefallToken, clips, receiptFor, receiptFrame, replaceFrame, refreshAfter } = packet;
    // Reject mixed packets before an opening can allocate a panel or lease.
    if (packet.cancelFrom !== undefined && op !== 'freefall') refuse('仅确认指令可结束多段听写');
    const recovery = receiptFor !== undefined;
    if (receiptFrame !== undefined && (!recovery || typeof receiptFrame !== 'string' || !receiptFrame ||
        frame !== undefined || packet.cancelThrough !== undefined))
      refuse('仅支持单独查询画面或回执');
    const replacing = replaceFrame !== undefined;
    const refreshing = refreshAfter !== undefined;
    const recoveries = Number(recovery) + Number(replacing) + Number(refreshing);
    if (recoveries && (op !== 'frame' || recoveries !== 1 ||
        text !== undefined || freefallToken !== undefined || listen !== undefined ||
        base !== undefined || retryToken !== undefined || piece !== undefined || clips !== undefined ||
        stream !== undefined || n !== undefined || pcm !== undefined || adpcm !== undefined ||
        slot !== undefined || packet.cancelThrough !== undefined))
      refuse('仅支持单独查询画面或回执');
    const time = this.now();
    if (op === 'begin') {
      if (this.active) refuse('已有共享请求，请先断开');
      if (!Number.isSafeInteger(attempt) || attempt <= this.attempt || time - this.lastBegin < 3000) refuse('请稍后重新申请共享');
      this.lastBegin = time;
      this.attempt = attempt;
      const code = String(randomInt(100000, 1000000));
      const panel = this.start();
      this.active = { panel, code, openingId, lease: randomUUID(), seq: 0, consentUntil: time + 60000, lastAt: time,
        account: !!identity, regions: preview === 2, voiceReport: this.voiceReport,
        freefall: identity && preview === 2 && freefall === 1 ? (panel.freefallSession || this.freefall()) : undefined };
      this.onActivity?.(true);
      lease = this.active.lease;
      seq = 0;
    }
    const s = this.active;
    if (!s || lease !== s.lease) refuse('请重新申请共享');
    if (op === 'end') { this.close(true); return { state: 'closed' }; }
    if ((!s.granted && time >= s.consentUntil) || time - s.lastAt >= 10000) { this.close(); refuse('共享已过期'); }
    // Speech-to-text is independent of the desktop frame loop. A slow or
    // unavailable recognizer must not pause the preview or renew its lease.
    if (op === 'freefallDictateCancel') {
      s.freefall?.cancelDictation(freefallToken, n);
      return { state: 'cancelled' };
    }
    if (op === 'freefallDictate' || op === 'freefallDictateRead') {
      const read = op === 'freefallDictateRead';
      if (read && Object.keys(packet).some(key =>
        !['op', 'lease', 'freefallToken', 'n', 'pcId', 'phoneId', 'sessionId', 'sentAt'].includes(key)))
        refuse('仅支持单独查询听写结果');
      const current = () => this.active === s && s.account && s.granted && !s.audio &&
        s.allowed.includes('freefall') && this.now() - s.frameAt < 10000;
      if (!s.freefall || !current()) refuse('当前共享不支持 Freefall 听写');
      let mode;
      if (read) mode = 'read';
      else if (packet.wantReceipt === 1)
        mode = packet.dictationSeconds === extendedDictationSeconds ? 'retainExtended' : 'retain';
      try { return await s.freefall.dictate(freefallToken, n, clips, current, mode, packet.cancelThrough); }
      catch { refuse('听写未完成，请检查电脑端授权和连接'); }
    }
    if (op === 'voiceOpen' || op === 'voice' || op === 'voiceClose') return voice(s, op, { stream, n, pcm, adpcm, slot, sentAt }, time);
    // A timed-out poll may have been lost in either direction. Consume its
    // original slot if it never arrived. If it did, only that plain read can
    // be superseded once, anchored to the phone's last acknowledged image.
    const repeatedPoll = refreshing && seq === s.seq && refreshAfter === s.pollBase;
    // Before the first image, only a pending reply can anchor a read.
    // It never grants permission: the panel still checks consent below.
    const anchor = s.granted ? s.frame : s.pendingFrame;
    if (refreshing && (!s.regions || !refreshAfter || frame !== undefined ||
        ![960, 1280].includes(maxEdge) || (!repeatedPoll && (s.nextPiece || refreshAfter !== anchor))))
      refuse('无法恢复旧画面');
    // Once the first part reached the phone, the only legal next operation
    // on an unfinished frame is a piece read. A replacement can retire exactly
    // one missing read, or wait for a read which is still in the panel.
    if (replacing && (!s.granted || !s.regions || !replaceFrame || replaceFrame !== s.frame ||
        maxEdge !== 1920 || frame !== undefined)) refuse('无法替换旧画面');
    const missedPiece = replacing && s.nextPiece && seq === s.seq + 2;
    const awaitingPiece = replacing && s.nextPiece && seq === s.seq + 1;
    // Android can request the receipt before the desktop finishes the action.
    // Only the next read for this exact in-flight command or stop can wait.
    // Do not extend the watchdog. On release, recheck the lease, sequence and
    // receipt as for a slow poll, never redispatch the original operation.
    const awaitingReceipt = recovery && s.account && s.granted &&
      receiptFor === s.pendingFreefall && Number.isSafeInteger(seq) && seq === s.seq + 1;
    if ((repeatedPoll || awaitingReceipt || awaitingPiece) && s.busy && !s.resumeRead) {
      await new Promise(resolve => { s.resumeRead = resolve; });
      if (s !== this.active) refuse('共享已结束');
      return this.handle(packet, identity);
    }
    // The outbound command can be lost too. Only an account phone holding
    // the exact last displayed frame can retire ONE missing Freefall action.
    // Reserve both sequence numbers below before awaiting another screenshot:
    // a delayed command must never run after we report it wasn't received.
    const gap = recovery && s.granted && s.account && s.regions && s.freefall &&
      !s.nextPiece && receiptFrame && receiptFrame === s.frame &&
      receiptFor === s.seq + 1 && seq === receiptFor + 1;
    const missed = gap && (s.allowed.includes('freefall') ? 'freefallNotReceived' :
      s.allowed.includes('freefallStop') ? 'freefallStopNotReceived' : undefined);
    if (s.busy || !Number.isSafeInteger(seq) || (op !== 'begin' && seq !== s.seq + 1 && !repeatedPoll && !missed && !missedPiece))
      refuse('操作已失效，请重新连接');
    // A phone that missed the action response can ask *once* on its next
    // sequential pull. Never keep the command, frame contents or target token.
    // Recheck permissions and capture a new full image, even if the lost
    // response had more 4K pieces. No old pixels or controls may be replayed.
    const prior = s.lastFreefall;
    if (recovery && !missed && (!s.granted || !s.account || !prior ||
        receiptFor !== s.seq || prior.seq !== receiptFor ||
        (receiptFrame !== undefined && prior.frame !== receiptFrame)))
      refuse('未能核对上一次 Freefall 操作');
    // Never skip an action or replace an ordinary single-part frame.
    if (replacing && !s.sentPiece && !missedPiece) refuse('无法替换旧画面');
    const isPiece = op === 'piece';
    if (isPiece && (!s.granted || !s.nextPiece || frame !== s.frame || piece !== s.nextPiece))
      refuse('画面分段已过期');
    if (!isPiece && s.nextPiece && !recoveries) refuse('请先收完本帧');
    const panelAction = op === 'retry' || op === 'resume';
    let refreshOnly = false;
    const external = op === 'freefall' || op === 'freefallStop';
    if (mutations.has(op) || external) {
      if (!s.frame || frame !== s.frame || !s.allowed.includes(op)) refuse('当前画面不支持此操作');
      if (panelAction && (!s.account || !s.retryToken || retryToken !== s.retryToken)) refreshOnly = true;
      // A local draft never interacts with a remote control. Only native
      // operations require a recent visual target as well as a live lease.
      if (op !== 'draft' && op !== 'cancelListen' && op !== 'freefallStop' && time - s.frameAt > 2500) {
        if (!s.regions && op !== 'listen' && !panelAction) refuse('画面已过期，未执行操作');
        // Consume this sequence as a read only. A rejection would put the
        // phone one request ahead and tear down an otherwise healthy share.
        refreshOnly = true;
      }
      if (['draft', 'fill', 'submit', 'freefall'].includes(op) &&
          (typeof text !== 'string' || !text.trim() || text.length > 1200 || /[\u0000-\u0009\u000b-\u001f\u007f]/.test(text))) refuse('请检查输入，最多 1200 字');
    } else if (op !== 'begin' && op !== 'frame' && !isPiece) refuse('不支持此操作');
    const edge = [960, 1280, 1920].includes(maxEdge) || (s.regions && [2560, 3840].includes(maxEdge))
      ? maxEdge : undefined;
    const delta = Boolean(s.regions && edge === s.edge && s.frame && base === s.frame && time - s.fullAt < 30000);
    if (recoveries) s.nextPiece = 0;
    s.pollBase = op === 'frame' && !recoveries && s.regions && base === (s.granted ? s.frame : undefined) &&
      listen === undefined && text === undefined && freefallToken === undefined && retryToken === undefined
      ? anchor : undefined;
    s.pendingFrame = undefined;
    s.sentPiece = false;
    s.lastFreefall = undefined;
    if (!isPiece) s.frame = null;
    s.seq = seq;
    s.pendingFreefall = external ? seq : undefined;
    s.busy = true;
    s.lastAt = time;
    const opening = op === 'begin' && s.account && s.panel.windowsConsent === true;
    armWatchdog(this, s, opening ? WINDOWS_OPEN_MS : 10000);
    try {
      if (isPiece) {
        // A piece can only finish the current authorized image, never repeat
        // the operation on the first request or advance its control deadline.
        const part = await s.panel.read({ op, piece, code: s.code });
        if (s !== this.active || this.now() - time >= 10000 || part.state !== 'sharing' ||
            part.piece !== piece || !part.jpeg || part.jpeg.length > 360000)
          refuse('电脑已停止传输画面');
        s.nextPiece = piece + 1 < s.parts ? piece + 1 : 0;
        s.sentPiece = true;
        return { state: 'sharing', lease, frame, piece, binaryJpeg: true, [FILE_BLOB]: Buffer.from(part.jpeg, 'base64') };
      }
      const typingApp = s.panel.windowsConsent && op === 'freefall' && !refreshOnly
        ? s.freefall?.literalTarget(freefallToken, text) : undefined;
      const capturedRevision = s.freefall?.resultRevision;
      const result = await s.panel.read({ op: refreshOnly || external ? 'frame' : op, code: s.code, regions: s.regions, delta,
        ...(typingApp ? { typingApp } : {}),
        maxEdge: edge, retryToken: panelAction && !refreshOnly ? s.retryToken : undefined,
        listen: s.account && op === 'frame' && seq === 1 && !s.granted && listen === true,
        identity: op === 'begin' ? identity : undefined,
        text: !refreshOnly && ['draft', 'fill', 'submit'].includes(op) ? text : undefined });
      const returnedAt = this.now();
      const coldConsent = opening && result.state === 'pending' && !s.granted;
      if (s !== this.active || (!s.granted && returnedAt >= s.consentUntil) ||
          returnedAt - time >= (coldConsent ? WINDOWS_OPEN_MS : 10000)) refuse('共享已结束');
      if (opening) {
        if (coldConsent) s.lastAt = returnedAt;
        armWatchdog(this, s, Math.min(10000, 10000 - (returnedAt - s.lastAt)));
      }
      if (result.state === 'consentChanged' && s.account && !s.granted)
        refuse('电脑上的手机授权已更新，请重新连接当前电脑');
      if (result.state === 'pending' && !s.granted) {
        const pending = { state: 'pending', code: s.code, lease };
        if (s.regions) {
          s.pendingFrame = randomUUID();
          pending.pendingFrame = s.pendingFrame;
          if (refreshing) pending.refreshedAfter = refreshAfter;
        }
        if (result.canRemember) pending.canRemember = true;
        if (result.resuming) pending.resuming = true;
        return pending;
      }
      if (result.state !== 'sharing' || (!delta && (result.patch || result.unchanged)) ||
          (!result.unchanged && (!result.jpeg || result.jpeg.length > 360000))) refuse('电脑未授权、已锁屏或共享已结束');
      s.granted = true;
      s.frame = randomUUID();
      s.frameAt = time;
      s.voice = voiceStates.has(result.voice) ? result.voice : undefined;
      if (s.voice !== 'ready') stopAudio(s, 'input-lost');
      s.edge = edge;
      const canResume = result.allowed?.includes('resume') && Number.isInteger(result.pausedQuota) &&
        result.pausedQuota >= 1 && result.pausedQuota <= 100;
      const offered = result.allowed?.filter(name => name === 'retry' || name === 'resume') ?? [];
      s.retryToken = s.account && result.voice === 'input' && offered.length === 1 &&
        (offered[0] === 'retry' || canResume) &&
        typeof result.retryToken === 'string' && /^[0-9a-f]{32}$/.test(result.retryToken) &&
        (!panelAction || refreshOnly || result.retryToken !== s.retryToken) ? result.retryToken : undefined;
      // Publish one complete set. Re-reading a local grant is asynchronous;
      // a parallel dictation still checks that grant before and after recognition.
      const allowed = [...mutations].filter(name => result.allowed?.includes(name) &&
        (!['retry', 'resume'].includes(name) || s.retryToken) && (!s.retryToken || name !== 'listen') &&
        (s.account || (name !== 'listen' && name !== 'cancelListen')));
      // Revalidate desktop control on this very frame. A read-only grant,
      // QR link or legacy phone never enables the optional Freefall client.
      let freefallState, externalReceipt = 'changed';
      if (s.freefall && (allowed.includes('draft') || result.freefallOnly === true)) {
        const current = () => s === this.active && this.now() - time < 2500;
        externalReceipt = await s.freefall.update(refreshOnly ? 'frame' : op, freefallToken, text, current,
          op === 'freefall' && !refreshOnly ? {
            cancelThrough: packet.cancelThrough, cancelFrom: packet.cancelFrom,
            inputRefused: !!typingApp && result.typingReady !== true,
          } : undefined);
        if (s !== this.active || this.now() - time >= 10000) refuse('共享已结束');
        freefallState = s.freefall.describe(capturedRevision);
        if (freefallState?.mac) {
          if (!['running', 'busy'].includes(freefallState.state)) allowed.push('freefall');
        } else if (freefallState && !['stopping', 'waitingClient'].includes(freefallState.state)) {
          allowed.push(['running', 'stopFailed'].includes(freefallState.state) ? 'freefallStop' : 'freefall');
        }
      } else if (s.freefall) {
        s.freefall.close();
        s.freefall = undefined;
      }
      s.allowed = allowed;
      let pixels;
      if (s.regions) {
        // Bind deltas to the exact acknowledged frame. Use the existing
        // encrypted attachment path to avoid nesting Base64 in JSON.
        if (result.unchanged) pixels = { unchanged: true, base };
        else {
          pixels = { binaryJpeg: true, [FILE_BLOB]: Buffer.from(result.jpeg, 'base64') };
          if (result.parts > 1) {
            if (!Number.isInteger(result.parts) || result.parts > 6 || ![2560, 3840].includes(edge) ||
                result.jpeg.length !== 360000) refuse('画面分段无效');
            pixels.parts = s.parts = result.parts;
            pixels.replaceable = 1;
            s.nextPiece = 1;
          }
          if (result.patch) Object.assign(pixels, { patch: result.patch, base });
          else s.fullAt = time;
        }
      } else {
        const digest = createHash('sha256').update(result.jpeg).digest('hex');
        const unchanged = digest === s.digest && time - s.fullAt < 5000;
        if (!unchanged) { s.fullAt = time; s.digest = digest; }
        pixels = unchanged ? { unchanged: true } : { jpeg: result.jpeg };
      }
      const receipt = refreshOnly ? 'changed' : external ? externalReceipt : result.receipt;
      if (external) s.lastFreefall = { seq, receipt, frame };
      return { state: 'sharing', lease, frame: s.frame, ...pixels, allowed: s.allowed,
        voice: s.voice,
        listen: ['starting', 'permission', 'confirm', 'route', 'manual', 'restricted'].includes(result.listen) ? result.listen : undefined,
        helperMissing: s.account && result.listen === 'restricted' && result.helperMissing === true ? true : undefined,
        status: result.status, region: result.region || undefined,
        ...(s.regions ? { pollRecovery: 1 } : {}),
        ...(refreshing ? { refreshedAfter: refreshAfter } : {}),
        ...(replacing ? { replacedFrame: replaceFrame } : {}),
        receipt: recovery ? (missed || prior.receipt) : refreshing ? undefined : receipt,
        ...(recovery ? { receiptFor } : {}), ...(receiptFrame ? { receiptFrame } : {}),
        ...(freefallState ? { freefall: freefallState, freefallReceipts: 1, freefallReceiptFrame: 1 } : {}),
        ...(freefallState?.whisper && s.allowed.includes('freefall')
          ? { dictationRecovery: 1, dictationSeconds: extendedDictationSeconds, dictationReady: s.freefall.speech?.ready } : {}),
        retryToken: s.retryToken, pausedQuota: s.retryToken && canResume ? result.pausedQuota : undefined,
        targetToken: result.targetToken || undefined };
    } catch (error) {
      if (s === this.active) this.close();
      throw error;
    } finally {
      s.pendingFreefall = undefined;
      s.busy = false;
      s.resumeRead?.();
      s.resumeRead = undefined;
    }
  }
}
module.exports = { SkydiveShare, startPanel };
