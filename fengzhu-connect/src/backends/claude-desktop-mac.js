// macOS: Claude desktop is driven by khLink.app (Accessibility) instead of the
// Windows UI Automation scripts. The Claude code builds the same PowerShell
// argument lists on both systems; on a Mac this execFile stand-in reads them,
// asks the helper to do the same thing ({action: 'claude', mode, ...}) and
// hands back the one-line JSON result the script would have printed. Files
// named in the arguments are read here, before the caller removes them.
const fs = require('node:fs');
const path = require('node:path');

const SWITCHES = new Set(['NoProfile', 'NonInteractive', 'STA', 'ReplaceDraft', 'ConfirmTrust', 'NoNavigate', 'ViaToolbar', 'DryRun', 'MinimizeAfter']);

function parseScriptArgs(args = []) {
  const out = { script: '', params: {}, switches: new Set() };
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i]);
    if (arg === '-File') { out.script = path.basename(String(args[++i] || '')); continue; }
    if (arg === '-Command') { out.command = String(args[++i] || ''); continue; }
    if (!arg.startsWith('-')) continue;
    const name = arg.slice(1);
    if (SWITCHES.has(name)) { out.switches.add(name); continue; }
    out.params[name] = String(args[++i] ?? '');
  }
  return out;
}

function readText(file) {
  if (!file) return '';
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function attachments(list) {
  return String(list || '').split('|').filter(Boolean).map((file) => ({ name: path.basename(file), path: file }));
}

// The helper request for one script call, or null for a call the Mac does not make.
function helperRequest(parsed) {
  const { script, params: p, switches } = parsed;
  if (script === 'claude-desktop-send.ps1') {
    const mode = p.Mode || 'send';
    return {
      action: 'claude', mode, threadId: p.SessionId || null,
      title: p.TitleB64 ? Buffer.from(p.TitleB64, 'base64').toString('utf8') : '',
      // permission: the text is the mode's label in the desktop's menu.
      text: readText(p.TextFile), attachments: attachments(p.ImageFiles),
      steerNow: switches.has('ReplaceDraft'), target: p.RestoreId || '',
    };
  }
  if (script === 'claude-desktop-new.ps1') {
    return {
      action: 'claude', mode: 'new', attachments: attachments(p.ImageFiles), target: p.RestoreId || '',
      text: JSON.stringify({ text: readText(p.TextFile), folder: p.Folder || '', confirmTrust: switches.has('ConfirmTrust') }),
    };
  }
  if (script === 'claude-desktop-answer.ps1') {
    const kind = p.Kind || 'permission';
    // A question's choice is a JSON file; the others name the choice itself.
    let choice = p.Choice || '';
    if (kind === 'question' && choice) { try { choice = JSON.parse(readText(choice)); } catch { choice = null; } }
    let prompt = null;
    if (p.PromptFile) { try { prompt = JSON.parse(readText(p.PromptFile)); } catch { prompt = null; } }
    return {
      action: 'claude', mode: 'answer', threadId: p.SessionId || null, target: p.RestoreId || '',
      text: JSON.stringify({ kind, choice, expect: readText(p.ExpectFile), prompt, requestId: p.RequestId || '',
        feedback: readText(p.FeedbackFile), noNavigate: switches.has('NoNavigate') }),
    };
  }
  if (script === 'claude-desktop-trust.ps1') {
    return { action: 'claude', mode: 'trust', text: JSON.stringify({ action: p.Action || '', expect: readText(p.ExpectFile) }) };
  }
  if (script === 'desktop-sidebar.ps1' && p.App === 'claude') {
    return {
      action: 'claude', mode: 'sidebar', threadId: p.SessionId || null,
      text: JSON.stringify({ action: p.Action || '', title: readText(p.TitleFile), name: readText(p.NameFile),
        targetTitle: readText(p.TargetTitleFile), position: p.Position || '' }),
    };
  }
  return null;
}

// What the helper said, as the script's result line.
function resultFromHelper(response) {
  if (response?.payload) { try { return JSON.parse(response.payload); } catch { /* fall through */ } }
  if (response?.code === 'ax_permission_required') return { ok: false, reason: 'ax_permission_required', delivery: 'not_sent' };
  return { ok: Boolean(response?.ok), reason: response?.ok ? null : (response?.code || 'adapter_failed'), delivery: response?.delivery || 'uncertain' };
}

function resultFromError(error) {
  if (error?.response) return resultFromHelper(error.response);
  // No answer at all: the helper is not running (nothing was touched) or it
  // timed out mid-way (unknown).
  if (error?.delivery === 'not_sent') return { ok: false, reason: 'adapter_start_failed', delivery: 'not_sent' };
  return { ok: false, reason: 'adapter_timeout', delivery: 'uncertain' };
}

// One window operation at a time, like the Windows scripts' callers expect.
let chain = Promise.resolve();

function macClaudeExecFile(getAdapter) {
  return function execFileOnMac(_command, args, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    const parsed = parseScriptArgs(args);
    const request = helperRequest(parsed);
    const done = (result) => setImmediate(() => callback?.(null, `${JSON.stringify(result)}\n`, ''));
    if (!request) {
      // e.g. the sidebar pin reader: nothing to read on a Mac.
      setImmediate(() => callback?.(Object.assign(new Error('unsupported_on_mac'), { code: 'unsupported_on_mac' }), '', ''));
      return;
    }
    // Reading the open permission card from the window (polled every few
    // seconds) is not done on a Mac: the transcript's card is used instead.
    if (parsed.script === 'claude-desktop-answer.ps1' && parsed.params.Kind === 'inspect') { done({ ok: false, reason: 'unsupported_on_mac' }); return; }
    const timeout = Math.max(5_000, Number(options?.timeout) || 45_000);
    const run = () => {
      const adapter = getAdapter?.();
      if (!adapter?.call) return Promise.resolve({ ok: false, reason: 'adapter_missing', delivery: 'not_sent' });
      return adapter.call(request, timeout).then(resultFromHelper, resultFromError);
    };
    const next = chain.then(run, run);
    chain = next.catch(() => {});
    next.then(done, () => done({ ok: false, reason: 'adapter_failed', delivery: 'uncertain' }));
  };
}

module.exports = { macClaudeExecFile, parseScriptArgs, helperRequest, resultFromHelper };
