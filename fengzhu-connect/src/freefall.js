'use strict';

const { watch } = require('node:fs');
const { spawn } = require('node:child_process');
const { readFile, access, stat } = require('node:fs/promises');
const { randomUUID, createHash } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const path = require('node:path');
const { LocalDictation } = require('./freefall-voice');

function sameGrant(a, b) {
  return !!a && !!b && a.app === b.app && a.mode === b.mode && a.exe === b.exe && a.port === b.port &&
    a.guardTyping === b.guardTyping && a.whisper === b.whisper && a.replies === b.replies && a.approval === b.approval;
}

// Local opt-in is separate from Skydive. Never look up a program on PATH,
// accept executable/URL/mode from a phone, or agree to a model on its behalf.
const guardExe = path.join(__dirname, '..', 'scripts', 'khLink-Freefall.exe');
// SDK and installed client must agree on the local protocol and consent flow.
// Check metadata on each read, not 1.5 MB of executable on every video frame.
let verifiedClient;
async function guardSupported(file) {
  await access(guardExe);
  const { dev, ino, size, ctimeNs, mtimeNs } = await stat(file, { bigint: true });
  const id = [file, dev, ino, size, ctimeNs, mtimeNs].join(':');
  if (verifiedClient === id) return true;
  const hash = createHash('sha256').update(await readFile(file)).digest('hex');
  if (hash !== '5308cdafce85d15c7cdef486bf3134d7ef2f769bc09b1e47ae3832f1e3cad79a') return false;
  verifiedClient = id;
  return true;
}

function grantPath() {
  return path.join(process.env.LOCALAPPDATA, 'khLink', 'freefall.json');
}

async function readGrant() {
  if (process.platform !== 'win32') return null;
  const exe = path.join(process.env.ProgramW6432 || process.env.ProgramFiles, 'Freefall', 'bin', 'freefall-windows.exe');
  const grant = JSON.parse(await readFile(grantPath(), 'utf8'));
  if (!grant || !['dry-run', 'background', 'guarded'].includes(grant.mode) ||
      typeof grant.app !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,54}$/.test(grant.app) ||
      /\.exe$/i.test(grant.app) || /^(WindowsTerminal|ApplicationFrameHost)$/i.test(grant.app)) return null;
  // A busy default port must never trigger endpoint discovery or fallback.
  // Old grants have no port. Only a PC-selected loopback port is allowed.
  const port = grant.port === undefined ? 8765 : grant.port;
  const whisper = grant.dictation === 'whisper-local';
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || (whisper && port === 8178)) return null;
  // Older profiles have no approval ID. A new local approval invalidates
  // pending speech and commands even if the visible settings are identical.
  const approval = grant.approval;
  if (approval !== undefined && (typeof approval !== 'string' || !/^[a-f0-9]{32}$/i.test(approval))) return null;
  // A distinct saved mode also fails closed in older connectors.
  const guardTyping = grant.mode === 'guarded';
  if (guardTyping) {
    if (!await guardSupported(exe)) return null;
  } else await access(exe);
  return { exe: guardTyping ? guardExe : exe, app: grant.app, mode: guardTyping ? 'background' : grant.mode,
    guardTyping, port, whisper, replies: grant.replies === 'last-say', approval };
}

// The Windows editor check must also cover instant typing from dictation
// or the ordinary command field. Match Freefall 0.3.x input forms only for
// choosing the check. The original string is always passed to the client.
function needsEditor(text) {
  if (typeof text !== 'string') return false;
  const line = text.trim();
  if (/[\r\n]/.test(line)) return false;
  const request = line
    .replace(/^(?:(?:please|can you|could you)\s+|(?:hey\s+)?freefall[,\s]+)+/i, '')
    .replace(/,?\s+please[.!]*$/i, '').trimEnd();
  const match = /^type\s+(.+)$/iu.exec(request.replace(/[ .!]+$/, ''));
  if (!match) return false;
  const value = match[1].replace(/’/g, "'").trim();
  if (/^(?:".*"|'.*'|“.*[“”])$/u.test(value)) return true;
  // Unquoted tasks such as "type a reply to Anna" may need to find
  // the field first. Use Unicode word boundaries for mixed-language text.
  if (/^(?:a|an|the|my|some|this|that|new)(?![\p{L}\p{N}_])/iu.test(value)) return false;
  return !/[,;:!?]|(?<![\p{L}\p{N}_])(?:and|then|in|into|on|onto|to|with|for|from|at|about|after|before|until|so|that|which|if)(?![\p{L}\p{N}_])/iu.test(value);
}

function launch(grant, text) {
  // The v0.3.1 native client only accepts --text. Pass one argument, never a
  // command line through cmd.exe, and leave the consent gate closed on stdin.
  return spawn(grant.exe, ['--brain', 'ws://127.0.0.1:' + grant.port + '/v1/session',
    '--mode', grant.mode, '--private', grant.app, '--seconds', '60', '--text', text], {
    windowsHide: true, shell: false, cwd: path.dirname(grant.exe), stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// One Windows connector may span several account shares. A disconnected
// share still owns its client until the OS reports that the process exited.
const nativeClient = {};
const OUTPUT_DRAIN_MS = 2000;
const STOP_CONFIRM_MS = 5000;

class FreefallSession {
  constructor({ read = readGrant, run = launch, transcribe, now = Date.now,
    slot = run === launch ? nativeClient : {} } = {}) {
    this.slot = slot;
    this.now = now;
    this.speech = new LocalDictation(transcribe, now);
    this.read = read;
    this.run = run;
    this.ticket = randomUUID();
    this.state = 'idle';
    this.resultRevision = 0;
  }

  replaceGrant(grant) {
    // No pending result, control ticket or draft survives a local policy change.
    this.reply = this.reason = this.commandRef = undefined;
    this.stepAcknowledged = false;
    if (!this.detached) {
      this.detached = !!this.child;
      this.stop();
    }
    this.grant = grant;
    this.draftScope = grant ? randomUUID() : undefined;
    this.ticket = randomUUID();
    if (!this.detached) this.state = 'idle';
  }

  // Network loss or a slow capture must not delay PC revocation until the
  // next phone frame. The settings dialog atomically replaces the file, so
  // watch its directory, with an independent check for missed notifications.
  watchGrant(active) {
    const scope = this.draftScope;
    let watcher, timer, closed = false, reading = false, changedAgain = false;
    const close = () => {
      closed = true;
      clearInterval(timer);
      watcher?.close();
    };
    const current = () => !closed && !this.closed && scope === this.draftScope && active();
    const check = async () => {
      if (!current()) return close();
      if (reading) {
        changedAgain = true;
        return;
      }
      reading = true;
      do {
        changedAgain = false;
        const grant = await this.read().catch(() => null);
        if (!current()) return close();
        if (!sameGrant(this.grant, grant)) {
          close();
          this.replaceGrant(null);
          this.checked = false;
          return;
        }
      } while (changedAgain);
      reading = false;
    };
    timer = setInterval(check, 300).unref();
    if (this.read === readGrant) {
      try {
        watcher = watch(path.dirname(grantPath()), { persistent: false }, (_, name) => {
          if (!name || name.toLowerCase() === 'freefall.json') void check();
        });
        watcher.on('error', () => watcher.close());
      } catch { /* The timer still enforces revocation. */ }
    }
    return close;
  }

  cancelDictation(token, n) {
    if (token === this.ticket && this.grant?.whisper) this.speech.cancel(n);
  }

  async dictate(token, n, clips, current, recovery, cancelThrough) {
    const allowed = () => !this.closed && this.grant?.whisper && !this.slot.child && token === this.ticket && current();
    if (!allowed()) throw Error('invalid dictation');
    const pending = this.speech.recognize(n, clips, async () => {
      const grant = await this.read().catch(() => null);
      return allowed() && sameGrant(grant, this.grant);
    }, recovery, cancelThrough);
    if (recovery === 'read') return pending;
    const close = this.watchGrant(() => allowed() && this.speech.active?.n === n);
    return pending.finally(close);
  }

  // Only the locally approved app may be probed. The grant is read again
  // by update before any action, including after an editor check.
  literalTarget(token, text) {
    if (!this.closed && !this.slot.child && token === this.ticket && this.grant?.mode === 'background' &&
        needsEditor(text)) return this.grant.app;
  }

  // Called after the desktop panel rechecks the screen and its permission.
  async update(op, token, text, fresh, { cancelThrough, cancelFrom, inputRefused } = {}) {
    if (this.closed) return 'changed';
    if (op === 'freefallStop' && this.child && !this.detached && token === this.ticket) {
      if (this.draining) return 'changed'; // It exited while the tap was in flight.
      this.stop();
      return this.state === 'stopFailed' ? 'freefallStopFailed' : 'freefallStopped';
    }
    // Also recheck before publishing a frame or committing any new command.
    if (!this.checked || this.child || this.speech.active || op === 'freefall' || this.now() >= this.recheckAt) {
      const scope = this.draftScope;
      const grant = await this.read().catch(() => null);
      // A slower frame read cannot restore a grant revoked by the monitor.
      if (this.closed || scope !== this.draftScope) return 'changed';
      const changed = !!(grant || this.grant) && !sameGrant(grant, this.grant);
      if (!fresh()) {
        if (changed) { this.replaceGrant(null); this.checked = false; }
        return 'changed';
      }
      this.checked = true;
      this.recheckAt = this.now() + (grant ? 1500 : 5000);
      if (changed) {
        this.replaceGrant(grant);
        return 'changed';
      }
    }
    if (op !== 'freefall' || this.slot.child || !this.grant || token !== this.ticket || !fresh() ||
        !this.speech.retireForCommand(cancelThrough, cancelFrom)) return 'changed';
    this.speech.clearReceipt();
    this.ticket = randomUUID();
    // A watchdog stop rotates the control ticket both before and after
    // termination. This independent result ID never authorizes an action.
    this.commandRef = randomUUID();
    this.reason = this.reply = undefined;
    this.stepAcknowledged = false;
    if (inputRefused) {
      this.reason = 'inputFocus';
      this.state = 'failed';
      return 'freefallFailed';
    }
    this.state = 'running';
    try {
      const child = this.run(this.grant, text);
      this.child = this.slot.child = child;
      this.stopRetries = 0;
      // A stop can still be awaiting confirmation when the PC revokes access.
      const unwatch = this.watchGrant(() => this.child === child && !this.detached);
      let acted = false, timedOut = false, startupHint = false;
      let unknownField = false, typingFailure;
      let refused = false, consent = false, missing = false, offline = false, reason;
      // The CLI prints the same "say:" prefix for questions and statements.
      // Only the final spoken line can be shared, with explicit PC opt-in.
      const shareReply = this.grant.replies === true;
      let spoken, preview = false, userStopped = false;
      let section = 'results';
      const tails = ['', ''];
      const decoders = [new StringDecoder('utf8'), new StringDecoder('utf8')];
      const inspect = (line, stream) => {
        // In 0.3.x the client prints action results, then say records, then
        // stop/release notices, refusal hints and logs. A say can contain
        // unprefixed newlines. Never interpret those as action diagnostics
        // or forward arbitrary following lines from stdout to the phone.
        if (!stream && /^stopped: Esc pressed twice\r?$/.test(line)) {
          userStopped = true;
          return;
        }
        if (!stream && /^(?:log:|released:|c_\d{1,22}:)/.test(line)) section = 'diagnostics';
        if (!stream && section === 'diagnostics') {
          // Logs can contain quoted messages and even additional "say:" lines.
          // The client never prints action acknowledgements after this point.
          if (/^log: release failed:/.test(line)) refused = true;
          if (!/^log: (?:brain error |confirm false:|capture stopped:|no frame:)/.test(line)) return;
        }
        if (!stream && /^say:/i.test(line)) {
          section = 'say';
          preview = false;
          const value = shareReply && line.startsWith('say: ') ? line.slice(5).replace(/\r$/, '') : '';
          spoken = value.length <= 1200 && !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ufffd]/u.test(value)
            ? value.trim() || undefined : undefined;
          return;
        }
        if (!stream && section === 'say') {
          preview = true;
          return;
        }
        if (!stream && /^Missing model key\. Set /i.test(line)) {
          // The client also prints this before keyless instant commands.
          startupHint = true;
          return;
        }
        if (!stream && /^c_\d{1,22} ok=true\b/.test(line)) acted = true;
        // A confirmation prompt alone does not tell us whether typing was denied.
        // Only classify the CLI's result lines. Never retain text from the logs.
        if (!stream && /^log: confirm false: type \[typed \d+ chars\] \(the focused element is unknown\)\r?$/.test(line))
          unknownField = true;
        if (!stream && /^log: brain error instant: “type \[typed \d+ chars\]” did not run: blocked by the safety gate\r?$/.test(line))
          typingFailure = unknownField ? 'inputFocus' : 'inputBlocked';
        if (!stream && /^c_\d{1,22} ok=false type_not_delivered\b/.test(line))
          typingFailure = 'inputUnverified';
        if (stream && /^error: timed out before the task ended\b/i.test(line)) timedOut = true;
        if (/brain error stuck: [^\r\n]{0,35}same text was typed/i.test(line)) reason = 'repeatInput';
        else if (/brain error stuck:/i.test(line)) reason ||= 'stuck';
        else if (/ok=false off_target_window\b/i.test(line)) reason ||= 'offTarget';
        else if (/brain error max_turns:/i.test(line)) reason ||= 'turnLimit';
        refused ||= /ok=false|task stopped|stopped:|no frame|command failed/i.test(line);
        consent ||= /consent required|consent declined|Freefall needs your yes|did not accept|not accepted|not granted|did not consent|permission denied/i.test(line);
        offline ||= /cannot reach the brain:|start the brain first:/i.test(line);
        missing ||= /key is not set|missing.*key|key.*missing|needs .*API_KEY/i.test(line);
      };
      const readLines = stream => chunk => {
        const lines = decoders[stream].write(chunk).split('\n');
        for (let i = 0; i < lines.length; i++) {
          // Keep a sentinel beyond "say: " + 1200 + CR to discard truncated replies.
          tails[stream] += lines[i].slice(0, 1207 - tails[stream].length);
          if (i + 1 < lines.length) {
            inspect(tails[stream], stream);
            tails[stream] = '';
          }
        }
      };
      child.stdout.on('data', readLines(0));
      child.stderr.on('data', readLines(1));
      const finish = (code, incomplete = false) => {
        if (this.child !== child) return;
        unwatch();
        clearTimeout(this.watchdog);
        clearTimeout(this.draining);
        clearTimeout(this.retryStop);
        this.draining = this.retryStop = undefined;
        this.child = null;
        // The last edit may have happened during desktop capture. A
        // subsequent capture may legitimately be a no-change delta.
        if (this.grant?.mode === 'background') this.resultRevision++;
        if (this.slot.child === child) this.slot.child = null;
        // A completed action is not a completed task. Preserve this distinction
        // even when the client is stopped after acting or the output pipe stalls.
        this.stepAcknowledged = acted && !this.detached && !this.closed && this.grant?.mode === 'background';
        if (this.stopReason || this.detached || this.closed) {
          this.state = this.detached || this.closed ? 'idle' : this.stopReason;
          this.stopReason = undefined;
          this.detached = false;
          this.ticket = randomUUID();
          return;
        }
        if (incomplete) {
          // The client exited, but we cannot assert what it did or forward
          // a possibly truncated answer. Do not resubmit the command.
          this.state = 'timeout';
          return;
        }
        tails.forEach((tail, i) => {
          const last = tail + decoders[i].end();
          if (last) inspect(last, i);
        });
        const dry = this.grant.mode === 'dry-run';
        this.stepAcknowledged = acted && !dry; // Include a final line without a newline.
        // A command acknowledgement does not certify the task. In particular,
        // retrying after a timeout or a lost reply may repeat an actual input.
        // Only the dedicated client returns 42 on a blocked write. Never
        // infer protection from a model response or a normal CLI failure.
        if (this.grant.guardTyping && code === 42) {
          this.state = 'failed';
          this.reason = 'repeatBlocked';
        } else if (userStopped) this.state = 'stopped';
        else if (timedOut && code !== 0) this.state = 'timeout';
        else if (typingFailure) {
          this.state = 'failed';
          this.reason = acted && !dry ? 'partial' : typingFailure;
        } else if (acted && !dry && (code !== 0 || refused || reason || offline || missing || consent)) {
          this.state = 'failed';
          this.reason = reason || 'partial';
        } else {
          this.state = offline ? 'offline' : missing || (startupHint && !acted && code !== 0) ? 'setup' :
            consent ? 'consent' : code !== 0 || refused || reason ? 'failed' : dry ? 'planned' : 'finished';
          if (this.state === 'failed') this.reason = reason;
          if (spoken && (this.state === 'planned' || this.state === 'finished')) {
            this.reply = { lastReply: spoken, ...(preview ? { replyPreview: true } : {}) };
            // Recheck the PC opt-in before delivering even a very fast reply.
            this.recheckAt = 0;
          }
        }
      };
      // A failed kill also emits "error". Only failed spawn (no pid) or
      // confirmed process termination releases the native client.
      child.on('error', () => {
        if (this.child !== child) return;
        if (this.stopReason) {
          if (this.state === 'stopFailed') return;
          this.state = 'stopFailed';
          // An asynchronous failure supersedes the longer exit deadline.
          clearTimeout(this.retryStop);
          this.retryStop = undefined;
          this.scheduleStopRetry(child);
        } else if (child.pid == null) finish(-1);
        else refused = true;
      });
      child.once('exit', code => {
        if (this.child !== child) return;
        const releasePipes = () => {
          child.stdout.destroy?.();
          child.stderr.destroy?.();
        };
        if (this.stopReason || this.closed || this.detached) {
          finish(code);
          releasePipes();
          return;
        }
        // A helper may inherit stdout/stderr. Wait briefly for final output,
        // but only after the OS has confirmed this exact client's exit.
        clearTimeout(this.watchdog);
        this.draining = setTimeout(() => {
          if (this.child !== child) return;
          finish(code, true);
          releasePipes();
        }, OUTPUT_DRAIN_MS).unref();
      });
      child.once('close', code => finish(code));
      this.watchdog = setTimeout(() => this.stop('timeout'), 75000).unref();
      return 'freefallStarted';
    } catch {
      if (this.child) this.stop('failed');
      else this.state = 'failed';
      return 'freefallFailed';
    }
  }

  // A successful signal is not proof of exit. Expose a retry only to
  // the original controller and keep the client reserved until exit.
  stopUnconfirmed() {
    return this.state === 'stopping' && this.now() - this.stopAt >= STOP_CONFIRM_MS;
  }

  describe(capturedRevision = this.resultRevision) {
    if (!this.grant || this.closed) return;
    const waiting = this.slot.child && (this.slot.child !== this.child || this.detached);
    // Keep the receipt and command identity, but withhold results and
    // command controls on a picture that could predate the final action.
    const pendingFrame = !!this.commandRef && capturedRevision !== this.resultRevision;
    const state = waiting ? 'waitingClient' : this.draining || pendingFrame ? 'stopping' :
      this.stopUnconfirmed() ? 'stopFailed' : this.state;
    return { app: this.grant.app, mode: this.grant.mode, token: this.ticket, draftScope: this.draftScope, state,
      ...(this.grant.guardTyping ? { guardTyping: true } : {}),
      ...(this.commandRef && !waiting ? { commandRef: this.commandRef } : {}),
      ...(state === 'failed' && this.reason ? { reason: this.reason } : {}),
      ...(this.stepAcknowledged && ['failed', 'timeout', 'stopped'].includes(state)
        ? { stepAcknowledged: true } : {}),
      ...(this.grant.replies && this.reply && (state === 'planned' || state === 'finished')
        ? this.reply : {}),
      ...(this.grant.whisper && !this.slot.child && !pendingFrame ? { whisper: true } : {}) };
  }

  // Only a disconnected or revoked controller loses the ability to retry.
  // Keep one budget for this client, including if the grant changes again.
  scheduleStopRetry(child) {
    if (this.child !== child || !(this.detached || this.closed)) return;
    clearTimeout(this.watchdog);
    if (this.retryStop || this.stopRetries >= 2 || child.exitCode != null || child.signalCode != null) return;
    const elapsed = Math.max(0, this.now() - this.stopAt);
    const delay = this.state === 'stopFailed' ? (this.stopRetries ? 750 : 300) : Math.max(0, STOP_CONFIRM_MS - elapsed);
    this.retryStop = setTimeout(() => {
      if (this.child !== child) return;
      this.retryStop = undefined;
      this.stopRetries++;
      this.stop(this.stopReason, true);
    }, delay).unref();
  }

  stop(reason = 'stopped', retry = false) {
    this.speech.abort();
    const child = this.child;
    if (!child || this.draining) return;
    // A stop may have been sent just before the phone disconnected.
    // Preserve its deadline instead of signalling twice or giving up.
    if (!retry && this.stopReason && (this.detached || this.closed)) {
      this.scheduleStopRetry(child);
      return;
    }
    if (!retry && this.state === 'stopping' && !this.stopUnconfirmed()) return;
    this.stopAt = this.now();
    this.ticket = randomUUID();
    this.stopReason ||= reason;
    this.state = 'stopping';
    if (child.exitCode != null || child.signalCode != null) return;
    try {
      if (child.kill() === false && this.child === child) this.state = 'stopFailed';
    } catch {
      if (this.child === child) this.state = 'stopFailed';
    }
    this.scheduleStopRetry(child);
  }

  close() {
    this.closed = true;
    this.reply = undefined;
    this.stop();
  }
}

module.exports = { FreefallSession };
