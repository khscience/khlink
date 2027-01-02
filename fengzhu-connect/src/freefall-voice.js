'use strict';

const { randomUUID } = require('node:crypto');
const http = require('node:http');
const { unpackVoice } = require('./skydive-adpcm');

// One short, explicitly submitted utterance. Don't accept a phone-supplied WAV
// header, file name, URL, model, or language argument. No temporary files.
function voiceWave(clips) {
  if (!Array.isArray(clips) || !clips.length || clips.length > 56) throw Error('invalid audio');
  const chunks = [];
  for (const encoded of clips) {
    const part = unpackVoice(encoded);
    if (!part) throw Error('invalid audio');
    chunks.push(...part);
  }
  if (chunks.length < 5 || chunks.length > 166) throw Error('invalid duration');
  const size = chunks.length * 1920;
  const wave = Buffer.alloc(44 + size);
  wave.write('RIFF');
  wave.writeUInt32LE(size + 36, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(16000, 24);
  wave.writeUInt32LE(32000, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(size, 40);
  chunks.forEach((chunk, i) => wave.write(chunk, 44 + i * 1920, 1920, 'base64'));
  return wave;
}

// Match whole segments before joining them. Keep the literal label in
// ordinary sentences, including when the speaker asks to type the label.
const blankAudio = /^ *\[BLANK_AUDIO\](?: +\[BLANK_AUDIO\])* *$/;

// Same whisper-local endpoint as Freefall. Fixed loopback, dedicated socket,
// no credential forwarding, proxy agent, redirects or retries.
function localWhisper(wave, signal) {
  const boundary = 'khlink-' + randomUUID();
  const field = (k, v) => '--' + boundary + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + v + '\r\n';
  const first = Buffer.from(field('model', 'whisper-1') + field('response_format', 'json') +
    '--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n');
  const last = Buffer.from('\r\n--' + boundary + '--\r\n');
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error('dictation unavailable'));
    const req = http.request({
      hostname: '127.0.0.1', port: 8178, path: '/v1/audio/transcriptions', method: 'POST', agent: false, signal,
      headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': first.length + wave.length + last.length },
    }, resp => {
      if (resp.statusCode !== 200) { resp.destroy(); return fail(); }
      let size = 0;
      const parts = [];
      resp.on('error', fail);
      resp.on('data', part => {
        size += part.length;
        if (size > 16384) { resp.destroy(); return fail(); }
        parts.push(part);
      });
      resp.on('end', () => {
        try {
          const text = JSON.parse(Buffer.concat(parts).toString()).text;
          // whisper.cpp uses LF or CRLF between decoded segments. Keep a
          // word boundary (including between numbers) in the single draft.
          // Only normalize the local API, never arbitrary relay responses.
          resolve(typeof text === 'string' ? text.split(/\r?\n/).filter(line => !blankAudio.test(line)).join(' ') : text);
        } catch { fail(); }
      });
    });
    req.on('error', fail);
    req.write(first);
    req.write(wave);
    req.end(last);
  });
}

// One explicitly recorded utterance at a time. The platform owns the
// permission checks. Never retain audio or submit the returned draft.
const receiptMs = 8000;
// Only a phone that advertised enough time for the response can opt in.
// The PC owns this deadline. Never use an arbitrary duration from the wire.
const extendedDictationSeconds = 30;

class LocalDictation {
  constructor(transcribe = localWhisper, now = Date.now) {
    this.now = now;
    this.transcribe = transcribe;
    this.last = 0;
  }

  // Session-local, opt-in, one-use. Keep the timer outside recognize so it
  // cannot retain a recording, an authorization callback or the request.
  clearReceipt() {
    clearTimeout(this.expiry);
    this.expiry = this.receipt = undefined;
  }

  remember(result) {
    this.clearReceipt();
    this.receipt = { ...result };
    this.until = this.now() + receiptMs;
    this.expiry = setTimeout(() => this.clearReceipt(), receiptMs).unref();
  }

  get ready() {
    if (this.receipt && this.now() >= this.until) this.clearReceipt();
    return this.receipt?.n;
  }

  async take(n, authorized) {
    if (!Number.isSafeInteger(n) || n !== this.ready) throw Error('no dictation');
    const saved = this.receipt;
    // Consume even on a denied read, and recheck after asynchronous grant
    // lookup in case of cancellation, a newer clip or another reader.
    try {
      if (!(await authorized()) || n !== this.ready || saved !== this.receipt)
        throw Error('invalid dictation');
      return saved;
    } finally {
      if (saved === this.receipt) this.clearReceipt();
    }
  }

  cancel(n) {
    if (!Number.isSafeInteger(n) || n <= 0) return;
    // A cancellation may arrive before the upload or during an older clip.
    this.last = Math.max(this.last, n);
    if (this.receipt && this.receipt.n <= n) this.clearReceipt();
    if (this.active?.n === n) this.abort();
  }

  // A confirmed command names either one abandoned upload or a contiguous
  // run on this speech grant. A later upload may never have reached the PC.
  retireForCommand(through, from = through) {
    if (through === undefined && from === undefined) return !this.active;
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(through) ||
        from < 1 || from > through) return false;
    if (this.active && (this.active.n < from || this.active.n > through)) return false;
    // Fence delayed uploads before the next asynchronous desktop check.
    if (this.active) this.abort();
    this.cancel(through); // Also discard a completed but unread draft.
    return true;
  }

  abort() {
    this.clearReceipt();
    this.active?.controller.abort();
    this.active = null;
  }

  async recognize(n, clips, authorized, recovery, cancelThrough) {
    if (recovery === 'read') return this.take(n, authorized);
    if (!Number.isSafeInteger(n) || n <= this.last ||
        (cancelThrough !== undefined && (n <= 1 || cancelThrough !== n - 1))) throw Error('invalid dictation');
    let wave;
    if (this.active) {
      // The phone can start another take before its best-effort cancel arrives.
      // Validate the replacement first. A second upload or a stale grant alone
      // must never interrupt a live recording.
      const prior = this.active;
      if (cancelThrough === undefined || !(await authorized()) || n <= this.last ||
          (this.active && this.active !== prior)) throw Error('invalid dictation');
      wave = voiceWave(clips);
      if (this.active === prior) this.abort();
    }
    this.clearReceipt();
    this.last = n;
    const controller = new AbortController();
    const job = this.active = { n, controller };
    // No asynchronous gap between observing cancellation and saving a result.
    const check = allowed => {
      // Disconnect, replacement and user cancellation detach the job.
      // The local deadline only stops its request and keeps its identity.
      if (!allowed || this.active !== job) throw Error('dictation cancelled');
    };
    const extended = recovery === 'retainExtended';
    const timer = setTimeout(() => controller.abort(), extended ? extendedDictationSeconds * 1000 : 15000).unref();
    try {
      check(await authorized());
      wave ??= voiceWave(clips);
      const result = { state: 'dictation', n };
      try {
        controller.signal.throwIfAborted();
        const raw = await this.transcribe(wave, controller.signal);
        const text = typeof raw === 'string' ? raw.trim() : '';
        // whisper.cpp may return an explicit marker even for digital silence.
        // Do not strip it from a longer utterance mentioning the label.
        if (typeof raw === 'string' && (!text || blankAudio.test(text))) result.error = 'empty';
        else if (text && text.length <= 1200 && !/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(text)) result.text = text;
        else result.error = 'invalid';
      } catch {
        result.error = 'unavailable';
      }
      check(await authorized());
      if (controller.signal.aborted) {
        delete result.text;
        result.error = 'timeout';
      }
      if ((recovery === 'retain' || extended) && n === this.last) this.remember(result);
      return result;
    } finally {
      clearTimeout(timer);
      wave?.fill(0);
      if (this.active === job) this.active = null;
    }
  }
}

module.exports = { localWhisper, voiceWave, LocalDictation, extendedDictationSeconds };
