'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { SkydiveShare, startPanel } = require('../src/skydive-share');

const pcm = Buffer.alloc(1920).toString('base64');

test('an explicit mic tap needs the signed-in lease and a fresh desktop offer, can cancel, and never sends draft text', async t => {
  for (const account of [false, true]) {
    const seen = [];
    const share = new SkydiveShare({ start: () => ({
      read: async cmd => {
        seen.push(cmd);
        if (cmd.op === 'begin') return { state: 'pending' };
        return { state: 'sharing', jpeg: 'fixture', voice: 'input',
          allowed: cmd.op === 'listen' ? ['cancelListen'] : ['listen'] };
      }, close() {},
    }) });
    t.after(() => share.close());
    const { lease } = await share.handle({ op: 'begin', attempt: 1 }, account ? 'a'.repeat(64) : undefined);
    const frame = await share.handle({ op: 'frame', seq: 1, lease });
    const start = { op: 'listen', lease, seq: 2, frame: frame.frame, text: 'do not forward' };
    await assert.rejects(share.handle({ ...start, frame: 'old' }));
    if (!account) {
      assert.deepEqual(frame.allowed, []);
      await assert.rejects(share.handle(start));
      continue;
    }
    const reply = await share.handle(start);
    assert.equal(seen.at(-1).text, undefined);
    assert.equal(seen.at(-1).listen, false);
    assert.deepEqual(reply.allowed, ['cancelListen']);
    await assert.rejects(share.handle({ ...start, seq: 3, frame: reply.frame }));
    await share.handle({ op: 'cancelListen', lease, seq: 3, frame: reply.frame });
    assert.deepEqual(seen.map(cmd => cmd.op), ['begin', 'frame', 'listen', 'cancelListen']);
  }
});

test('Retry requires an authenticated, fresh, explicit tap on the same unavailable panel', async t => {
  const token = 'b'.repeat(32);
  for (const mode of ['account', 'direct', 'malformed', 'ready']) {
    let now = 1000;
    const seen = [];
    const share = new SkydiveShare({ now: () => now, start: () => ({
      async read(cmd) {
        seen.push(cmd);
        if (cmd.op === 'begin') return { state: 'pending' };
        return { state: 'sharing', jpeg: 'fixture', voice: mode === 'ready' ? 'ready' : 'input',
          allowed: ['listen', 'retry'], retryToken: mode === 'malformed' ? 'bad' : token,
          receipt: cmd.op === 'retry' ? 'retried' : undefined };
      }, close() {},
    }) });
    t.after(() => share.close());
    const { lease } = await share.handle({ op: 'begin', attempt: 1 }, mode === 'direct' ? undefined : 'a'.repeat(64));
    const first = await share.handle({ op: 'frame', seq: 1, lease, listen: true });
    const tap = { op: 'retry', lease, seq: 2, frame: first.frame, retryToken: token, text: 'never send' };
    if (mode !== 'account') {
      assert.equal(first.retryToken, undefined);
      assert.ok(!first.allowed.includes('retry'));
      await assert.rejects(share.handle(tap));
      continue;
    }
    assert.deepEqual(first.allowed, ['retry']);
    assert.equal(first.retryToken, token);
    await assert.rejects(share.handle({ ...tap, frame: 'old' }));
    const changed = await share.handle({ ...tap, retryToken: 'c'.repeat(32) });
    assert.equal(changed.receipt, 'changed');
    now += 3000;
    const late = await share.handle({ ...tap, seq: 3, frame: changed.frame });
    assert.equal(late.receipt, 'changed');
    const correct = { ...tap, seq: 4, frame: late.frame };
    const reply = await share.handle(correct);
    assert.equal(reply.receipt, 'retried');
    assert.equal(reply.retryToken, undefined);
    assert.equal(seen.at(-1).text, undefined);
    assert.equal(seen.at(-1).retryToken, token);
    await assert.rejects(share.handle(correct));
    assert.deepEqual(seen.map(cmd => cmd.op), ['begin', 'frame', 'frame', 'frame', 'retry']);
  }
});

test('Windows pairs one Retry with an unavailable label and consumes its exact target only once', {
  skip: process.platform !== 'win32',
}, () => {
  const result = execFileSync('powershell.exe', ['-NonInteractive', '-NoProfile', '-Command', [
    '$ErrorActionPreference="Stop"',
    '& ./skydive-share.ps1 -CompileOnly',
    ...[['Skydive is unavailable', 'Retry'], ['Skydive 暂不可用。', '重试'], ['Other error', 'Retry'],
      ['Skydive is unavailable', 'Retry later'], ['Skydive is unavailable', 'Retry', 'Retry'],
      ['Skydive is unavailable', 'Allow', 'Retry']].map(([label, ...buttons]) =>
      '[KhLink.SkydiveShare]::RetryOnly(@("' + label + '"),@(' + buttons.map(b => JSON.stringify(b)).join(',') + '))'),
    '$type=[KhLink.SkydiveShare].GetNestedType("RetryOffer","NonPublic")',
    '$offer=[Activator]::CreateInstance($type,$true)',
    '$token=$offer.Update("A")', '$token -eq $offer.Update("A")',
    '$offer.Consume($token,"A")', '$offer.Consume($token,"A")',
    '$token=$offer.Update("A")', '$offer.Consume($token,"B")', '$offer.Consume($token,"A")',
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 40000 });
  assert.deepEqual(result.trim().split(/\s+/),
    ['True', 'True', 'False', 'False', 'False', 'False', 'True', 'True', 'False', 'False', 'False']);
});

test('Continue only accepts the paused offer and never sends a draft or starts listening', async t => {
  for (const state of ['paused', 'invalid', 'ambiguous', 'direct']) {
    const token = 'c'.repeat(32);
    const seen = [];
    const share = new SkydiveShare({ start: () => ({
      async read(cmd) {
        seen.push(cmd);
        if (cmd.op === 'begin') return { state: 'pending' };
        return { state: 'sharing', jpeg: 'fixture', voice: 'input', retryToken: token,
          pausedQuota: state === 'invalid' ? 101 : 50, receipt: cmd.op === 'resume' ? 'resumed' : undefined,
          allowed: state === 'ambiguous' ? ['resume', 'retry'] : ['listen', 'resume'] };
      }, close() {},
    }) });
    t.after(() => share.close());
    const { lease } = await share.handle({ op: 'begin', attempt: 1 }, state === 'direct' ? undefined : 'd'.repeat(64));
    const first = await share.handle({ op: 'frame', seq: 1, lease });
    const tap = { op: 'resume', seq: 2, lease, frame: first.frame, retryToken: token, text: 'private', listen: true };
    if (state !== 'paused') {
      assert.equal(first.pausedQuota, undefined);
      assert.equal(first.retryToken, undefined);
      await assert.rejects(share.handle(tap));
      continue;
    }
    assert.equal(first.pausedQuota, 50);
    assert.deepEqual(first.allowed, ['resume']);
    await assert.rejects(share.handle({ ...tap, op: 'retry' }));
    const stale = await share.handle({ ...tap, retryToken: 'old' });
    assert.equal(stale.receipt, 'changed');
    const result = await share.handle({ ...tap, seq: 3, frame: stale.frame });
    assert.equal(result.receipt, 'resumed');
    assert.equal(result.retryToken, undefined);
    assert.equal(seen.at(-1).text, undefined);
    assert.equal(seen.at(-1).listen, false);
    await assert.rejects(share.handle({ ...tap, seq: 4, frame: result.frame }));
    assert.deepEqual(seen.map(item => item.op), ['begin', 'frame', 'frame', 'resume']);
  }
});

test('Windows accepts the weekly pause caption only with one matching Continue', {
  skip: process.platform !== 'win32',
}, () => {
  const caption = 'Paused · 50% of weekly limit left';
  const cases = [
    [[caption], ['Continue'], 50], [['Paused', '·', '50% of weekly limit left'], ['Continue'], 50],
    [['已暂停 · 本周剩余 100%'], ['继续'], 100], [['Paused'], ['Continue'], 0],
    [[caption], ['Continue', 'Use credits'], 0], [[caption], ['Continue', 'Continue'], 0],
    [[caption], ['Retry'], 0], [[caption, 'Purchase credits'], ['Continue'], 0],
    [[caption.replace('50', '150')], ['Continue'], 0], [[caption], ['Allow', 'Continue'], 0],
  ];
  const result = execFileSync('powershell.exe', ['-NonInteractive', '-NoProfile', '-Command', [
    '$ErrorActionPreference="Stop"', '& ./skydive-share.ps1 -CompileOnly',
    ...cases.map(([labels, buttons]) => '[KhLink.SkydiveShare]::PausedQuota(@(' +
      labels.map(l => JSON.stringify(l)).join(',') + '),@(' + buttons.map(b => JSON.stringify(b)).join(',') + '))'),
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 40000 });
  assert.deepEqual(result.trim().split(/\s+/).map(Number), cases.map(c => c[2]));
});

test('a late microphone tap only refreshes the frame and preserves the next sequence', async t => {
  let now = 1000;
  const seen = [];
  const share = new SkydiveShare({ now: () => now, start: () => ({
    async read(cmd) {
      seen.push(cmd);
      if (cmd.op === 'begin') return { state: 'pending' };
      return { state: 'sharing', jpeg: 'fixture', voice: 'input', allowed: ['listen', 'open'] };
    }, close() {},
  }) });
  t.after(() => share.close());
  const { lease } = await share.handle({ op: 'begin', attempt: 1 }, 'a'.repeat(64));
  const { frame } = await share.handle({ op: 'frame', seq: 1, lease });
  now += 3544;
  await assert.rejects(share.handle({ op: 'open', seq: 2, lease, frame }), /画面已过期/);
  const stale = { op: 'listen', seq: 2, lease, frame, listen: true };
  const fresh = await share.handle(stale);
  assert.equal(fresh.receipt, 'changed');
  assert.notEqual(fresh.frame, frame);
  assert.equal(seen.at(-1).listen, false);
  await assert.rejects(share.handle(stale));
  const next = await share.handle({ op: 'frame', seq: 3, lease });
  assert.deepEqual(seen.map(cmd => cmd.op), ['begin', 'frame', 'frame', 'frame']);
  await share.handle({ op: 'listen', lease, seq: 4, frame: next.frame });
  assert.equal(seen.at(-1).op, 'listen');
});

test('only the first leased account frame can ask for automatic listening', async t => {
  for (const account of [true, false]) {
    const flags = [];
    const share = new SkydiveShare({ start: () => ({
      read: async ({ listen }) => { flags.push(listen); return { state: 'pending' }; }, close() {},
    }) });
    t.after(() => share.close());
    const { lease } = await share.handle({ op: 'begin', attempt: 1, listen: true }, account ? 'a'.repeat(64) : undefined);
    for (const seq of [1, 2]) await share.handle({ op: 'frame', seq, lease, listen: true });
    assert.deepEqual(flags, [false, account, false]);
  }
});

test('Windows recognises an explicit unmute only, never a prompt or ambiguous controls', {
  skip: process.platform !== 'win32',
}, () => {
  const result = execFileSync('powershell.exe', ['-NonInteractive', '-NoProfile', '-Command', [
    '$ErrorActionPreference="Stop"',
    '& ./skydive-share.ps1 -CompileOnly',
    ...[['Unmute'], ['开始听音'], ['Microphone'], ['Unmute', 'Retry'], ['继续', '打开麦克风'],
      ['Unmute', 'Start listening'], ['Mute'], ['Stop'], ['Unmute', 'Use credits'],
      ['Speak to Skydive, Share your screen'], ['Expand voice input'],
      ['Speak to Skydive, Share your screen', 'Retry'], ['Speak to Skydive', 'Share your screen']].map(names =>
      '[KhLink.SkydiveShare]::ListenAction(@(' + names.map(n => JSON.stringify(n)).join(',') + '))'),
    ...['Mic', 'Send', ''].map(id =>
      '[KhLink.SkydiveShare]::ListenButton("Speak to Skydive, Share your screen","' + id + '")'),
    ...['Mic', 'Send', ''].map(id =>
      '[KhLink.SkydiveShare]::ListenButton("Speak to Skydive","' + id + '")'),
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 40000 });
  assert.deepEqual(result.trim().split(/\s+/),
    ['invoke', 'invoke', 'manual', 'confirm', 'confirm', 'manual', 'manual', 'manual', 'confirm',
      'invoke', 'manual', 'confirm', 'manual', 'True', 'False', 'False', 'True', 'False', 'False']);
});

test('a blocked WinUI microphone stays unavailable until an audio session is reported', async t => {
  let ready = false;
  const share = new SkydiveShare({ start: () => ({
    read: async ({ op }) => op === 'begin' ? { state: 'pending' } : {
      state: 'sharing', jpeg: 'AAAA', allowed: [], status: 'visible',
      voice: ready ? 'ready' : 'input', listen: ready ? undefined : 'restricted', helperMissing: true,
    }, close() {},
  }) });
  t.after(() => share.close());
  const { lease } = await share.handle({ op: 'begin', attempt: 1 }, 'a'.repeat(64));
  const blocked = await share.handle({ op: 'frame', lease, seq: 1, listen: true });
  assert.equal(blocked.listen, 'restricted');
  assert.equal(blocked.helperMissing, true);
  assert.equal(blocked.voice, 'input');
  ready = true;
  const next = await share.handle({ op: 'frame', lease, seq: 2 });
  assert.equal(next.voice, 'ready');
  assert.equal(next.listen, undefined);
  assert.equal(next.helperMissing, undefined);
});

test('dense 4K text is transmitted at source resolution in bounded pieces', {
  skip: process.platform !== 'win32',
}, () => {
  const output = execFileSync('powershell.exe', ['-NonInteractive', '-NoProfile', '-Command', [
    '$ErrorActionPreference="Stop"', '& ./skydive-share.ps1 -CompileOnly',
    '$enc=[KhLink.SkydiveShare+PreviewEncoder]::new()',
    '$bmp=[Drawing.Bitmap]::new(3840,2160)',
    '$g=[Drawing.Graphics]::FromImage($bmp)', '$g.Clear([Drawing.Color]::White)',
    'for($i=0;$i -lt 106;$i++){ $g.DrawString(("Project "+$i+"  code  12345   ")*36,[Drawing.SystemFonts]::DefaultFont,[Drawing.Brushes]::Black,0,($i*20)) }',
    '$g.Dispose()',
    'foreach($edge in 2560,3840){',
    '$enc.MaxEdge=$edge', '$frame=$enc.Encode($bmp,$true,$true)',
    'if($frame.patch -or $frame.unchanged -or $frame.parts -gt 6 -or $frame.parts -lt 2){throw "bad full frame"}',
    '$data=$frame.jpeg', 'for($n=1;$n -lt $frame.parts;$n++){ $block=$enc.TakePiece($n);if ($block.Length -gt 360000){throw "piece"}; $data+=$block }',
    '$stream=[IO.MemoryStream]::new([Convert]::FromBase64String($data))',
    '$img=[Drawing.Bitmap]::new($stream)', '"$($img.Width)x$($img.Height)"',
    '$img.Dispose(); $stream.Dispose()',
    'if(!$enc.Encode($bmp,$true,$true).unchanged){throw "lost base"}','}',
    '$bmp.SetPixel(3,4,[Drawing.Color]::Blue)', '$patch=$enc.Encode($bmp,$true,$true)',
    'if (!$patch.patch -or $patch.parts -ne 1){throw "unexpected patch"}',
    // Abandon the rest of a 4K image and recover with a fresh one-part frame.
    '$partial=$enc.Encode($bmp,$true,$false)',
    'if($partial.parts -lt 2){throw "expected parts"}',
    '$enc.MaxEdge=1920', '$replacement=$enc.Encode($bmp,$true,$false)',
    'if($replacement.parts -ne 1 -or $replacement.patch -or $replacement.unchanged){throw "invalid replacement"}',
    '$stream=[IO.MemoryStream]::new([Convert]::FromBase64String($replacement.jpeg))', '$img=[Drawing.Bitmap]::new($stream)',
    'if($img.Width -ne 1920 -or $img.Height -ne 1080){throw "invalid replacement dimensions"}', '$img.Dispose(); $stream.Dispose()',
    '$old=$false', 'try { $null=$enc.TakePiece(1); $old=$true } catch { if($_.Exception.GetBaseException().Message -ne "Stale image piece"){throw} }',
    'if($old){throw "old piece was retained"}',
    '$enc.MaxEdge=3840', '$restored=$enc.Encode($bmp,$true,$false)',
    'if($restored.parts -lt 2 -or $restored.patch -or $restored.unchanged){throw "did not restore 4K"}',
    '$bmp.Dispose()',
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 55000 });
  assert.deepEqual(output.trim().split(/\s+/), ['2560x1440', '3840x2160']);
});

test('switching stream size replaces the full frame then permits deltas again', {
  skip: process.platform !== 'win32',
}, () => {
  const output = execFileSync('powershell.exe', ['-NonInteractive', '-NoProfile', '-Command', [
    '$ErrorActionPreference="Stop"', '& ./skydive-share.ps1 -CompileOnly',
    '$enc=[KhLink.SkydiveShare+PreviewEncoder]::new()',
    '$bmp=[Drawing.Bitmap]::new(2560,1440)',
    'foreach($edge in 1280,1920,960,9999){',
    '$enc.MaxEdge=$edge', '$frame=$enc.Encode($bmp,$true,$true)',
    'if($frame.patch -or $frame.unchanged){throw "not a key frame"}',
    '$stream=[IO.MemoryStream]::new([Convert]::FromBase64String($frame.jpeg))',
    '$img=[Drawing.Bitmap]::new($stream)', '"$($img.Width)x$($img.Height)"',
    '$img.Dispose();$stream.Dispose()',
    'if(!$enc.Encode($bmp,$true,$true).unchanged){throw "lost base"}', '}',
    '$bmp.Dispose()',
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 40000 });
  assert.deepEqual(output.trim().split(/\s+/), ['1280x720', '1920x1080', '960x540', '1280x720']);
});

test('compact frames reduce large redraws without resizing or invalidating the delta reference', {
  skip: process.platform !== 'win32',
}, () => {
  const output = execFileSync('powershell.exe', ['-NonInteractive', '-NoProfile', '-Command', [
    '$ErrorActionPreference="Stop"',
    '& ./skydive-share.ps1 -CompileOnly',
    '$enc=[KhLink.SkydiveShare+PreviewEncoder]::new()',
    '$bmp=[Drawing.Bitmap]::new(1280,720)',
    '$g=[Drawing.Graphics]::FromImage($bmp)',
    '$g.Clear([Drawing.Color]::White)',
    'for($i=0;$i -lt 38;$i++){ $g.DrawString(("Project "+$i+"  output line  12345   ")*8,[Drawing.SystemFonts]::DefaultFont,[Drawing.Brushes]::Black,0,($i*19)) }',
    '$g.Dispose()',
    '$normal=$enc.Encode($bmp,$true,$false).jpeg',
    '$enc.Compact=$true',
    '$small=$enc.Encode($bmp,$true,$false).jpeg',
    '$stream=[IO.MemoryStream]::new([Convert]::FromBase64String($small))',
    '$img=[Drawing.Bitmap]::new($stream)',
    '$enc.Compact=$false',
    '@($normal.Length,$small.Length,$img.Width,$img.Height,$enc.Encode($bmp,$true,$true).unchanged) | ConvertTo-Json -Compress',
    '$img.Dispose(); $stream.Dispose(); $bmp.Dispose()',
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 40000 });
  const [full, small, w, h, unchanged] = JSON.parse(output);
  assert.ok(small < full, [full, small].join('/'));
  assert.deepEqual([w,h,unchanged], [1280,720,true]);
});

test('audio can follow a single process across monitors, never ambiguous processes or foreign pixels', {
  skip: process.platform !== 'win32',
}, () => {
  const result = execFileSync('powershell.exe', ['-NonInteractive', '-NoProfile', '-Command', [
    '$ErrorActionPreference="Stop"',
    '& ./skydive-share.ps1 -CompileOnly',
    '$type=[KhLink.SkydiveShare].GetNestedType("PanelState", [Reflection.BindingFlags]::NonPublic)',
    '$panel=[Activator]::CreateInstance($type,$true)',
    '$screen=[Drawing.Rectangle]::new(0,0,3840,2160)',
    '$panel.ObserveAudioTarget(55)',
    '$panel.ObserveAudioTarget(55)',
    '$one=$panel.voicePid',
    '$panel.ObserveAudioTarget(67)',
    '$panel.ObserveAudioTarget(55)',
    '@($one,$panel.voicePid,($null -eq $panel.Region($screen))) | ConvertTo-Json -Compress',
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 40000 });
  assert.deepEqual(JSON.parse(result), [55, -1, true]);
});

async function fixture(t, status = 'ready') {
  let now = 10000;
  const calls = [];
  const reports = [];
  const panel = {
    status,
    async read({ op }) {
      if (op === 'begin') return { state: 'pending' };
      return { state: 'sharing', voice: this.status, jpeg: 'AAAA', allowed: [] };
    },
    async audio({ op }) { calls.push(op); return true; },
    close() { calls.push('closed'); },
  };
  const share = new SkydiveShare({ start: () => panel, now: () => now, voiceReport: stats => reports.push(stats) });
  t.after(() => share.close());
  const { lease } = await share.handle({ op: 'begin', attempt: 1, preview: 2 });
  const stream = randomUUID();
  const send = (op, n, more = {}) => share.handle({ lease, stream, op, n, ...more });
  const open = () => send('voiceOpen', 0);
  const frame = seq => send('frame', 0, { seq });
  const chunk = (n, more = {}) => send('voice', n, { pcm, ...more });
  return { calls, reports, panel, open, frame, chunk, send, stream, tick: ms => { now += ms; } };
}

test('after a drop only a fresh audio stream can resume, old packets and closes are harmless', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await f.open();
  f.tick(4700);
  await f.chunk(1);
  f.tick(4000);
  await assert.rejects(f.chunk(2), /持续中断/);
  const stream = randomUUID();
  await f.send('voiceOpen', 0, { stream });
  await f.send('voiceClose', 0);
  await assert.rejects(f.chunk(3), /已断开/);
  assert.equal((await f.chunk(1, { stream })).stream, stream);
  assert.deepEqual(f.calls, ['voiceOpen', 'voice', 'voiceClose', 'voiceOpen', 'voice']);
});

test('view approval alone never enables audio, including older PCs', async t => {
  for (const state of ['denied', 'input', 'missing', 'busy', 'panel', 'error', null]) {
    const f = await fixture(t, state);
    await assert.rejects(f.open());
    await f.frame(1);
    await assert.rejects(f.open());
    await assert.rejects(f.chunk(1));
    assert.deepEqual(f.calls, []);
  }
});

test('only ordered fixed-duration packets for this lease, no replay after stop', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await assert.rejects(f.chunk(1));
  await f.open();
  await assert.rejects(f.chunk(1, { stream: randomUUID() }));
  await assert.rejects(f.chunk(1, { lease: randomUUID() }));
  await assert.rejects(f.chunk(1, { pcm: 'a' }));
  await assert.rejects(f.chunk(1, { pcm: '.'.repeat(2560) }));
  await assert.rejects(f.chunk(2));
  assert.deepEqual(await f.chunk(1), { stream: f.stream, n: 1 });
  await assert.rejects(f.chunk(1));
  await f.send('voiceClose');
  await assert.rejects(f.open());
  await assert.rejects(f.chunk(2));
  assert.deepEqual(f.calls, ['voiceOpen', 'voice', 'voiceClose']);
  assert.equal((await f.frame(2)).state, 'sharing');
});

test('image outstanding does not stall voice, loss of input revokes stream', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await f.open();
  let finish;
  f.panel.read = () => new Promise(r => { finish = r; });
  const image = f.frame(2);
  await f.chunk(1);
  f.tick(60);
  await f.chunk(2);
  finish({ state: 'sharing', voice: 'busy', jpeg: 'AAAA' });
  await image;
  await assert.rejects(f.chunk(3));
  assert.deepEqual(f.calls, ['voiceOpen', 'voice', 'voice', 'voiceClose']);
});

test('a lost poll reply can be replaced without opening or interrupting a live voice stream', async t => {
  const f = await fixture(t);
  const first = await f.frame(1);
  await f.open();
  await f.send('frame', 0, { seq: 2, base: first.frame });
  for (let n = 1; n <= 93; n++) {
    await f.chunk(n);
    f.tick(60);
  }
  const read = { seq: 2, maxEdge: 1280, refreshAfter: first.frame, stream: undefined };
  await assert.rejects(f.send('frame', 94, { ...read, pcm }));
  const fresh = await f.send('frame', undefined, read);
  assert.equal(fresh.refreshedAfter, first.frame);
  assert.equal(fresh.voice, 'ready');
  assert.equal((await f.chunk(94)).stream, f.stream);
  assert.deepEqual(f.calls, ['voiceOpen', ...Array(94).fill('voice')]);
  f.panel.status = 'busy';
  await f.send('frame', undefined, { ...read, seq: 3, refreshAfter: fresh.frame });
  await assert.rejects(f.chunk(95));
  assert.equal(f.calls.at(-1), 'voiceClose');
});

test('a slow picture and delayed opening receipt cannot stall healthy audio or extend the lease', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await f.open();
  f.tick(2200);
  for (let i = 1; i <= 60; i++) {
    await f.chunk(i);
    f.tick(60);
  }
  assert.equal(f.calls.filter(op => op === 'voice').length, 60);
  f.tick(4200);
  await assert.rejects(f.chunk(61), /共享已过期/);
  assert.equal(f.calls.at(-1), 'closed');
});

test('brief stalls, catch-up bursts and a changing clock offset never tear down audio', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await f.open();
  await f.chunk(1);
  f.tick(1120);
  assert.equal((await f.chunk(2)).skipped, true);
  for (let i = 3; i <= 11; i++) await f.chunk(i);
  assert.equal(f.calls.filter(x => x === 'voice').length, 10);
  f.tick(60);
  assert.equal((await f.chunk(12)).skipped, undefined);
  f.tick(850);
  for (let i = 13; i <= 16; i++) {
    assert.equal(!!(await f.chunk(i)).skipped, i < 15);
    f.tick(60);
  }
  assert.ok(!f.calls.includes('voiceClose'));
});

test('a seven-packet burst preserves speech if the next packet arrives a millisecond early', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await f.open();
  await f.chunk(1);
  f.tick(421);
  for (let i = 2; i < 9; i++) await f.chunk(i);
  f.tick(59);
  await f.chunk(9);
  assert.equal(f.calls.filter(x => x === 'voice').length, 9);
});

test('a slow relay that delivers up to a second of speech at once loses none of it', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await f.open();
  let n = 1, at = 0;
  const packet = () => f.chunk(n, { sentAt: 50000 + 60 * n++ });
  await packet();
  for (const stall of [500, 660, 960]) {
    f.tick(stall); at += stall;
    while (60 * n <= at) assert.equal((await packet()).skipped, undefined, `packet ${n} after ${stall} ms`);
    for (let i = 0; i < 20; i++) { f.tick(60); at += 60; assert.equal((await packet()).skipped, undefined); }
  }
  await f.send('voiceClose');
  assert.equal(f.reports[0].written, f.reports[0].packets);
});

test('late initial packet and native buffer pressure recover on the same stream', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await f.open();
  for (let i = 1; i <= 5; i++) await f.chunk(i);
  f.panel.audio = async () => 'skipped';
  assert.equal((await f.chunk(6)).skipped, true);
  f.tick(60);
  f.panel.audio = async () => true;
  assert.deepEqual(await f.chunk(7), { stream: f.stream, n: 7 });
});

test('native skip receipts cannot hide a stuck sink, a real write clears the stall', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await f.open();
  let blocked = true;
  f.panel.audio = async ({ op }) => op === 'voice' && blocked ? 'skipped' : true;
  let n = 0;
  async function send() { f.tick(60); return f.chunk(++n); }
  for (let i = 0; i < 60; i++) assert.equal((await send()).skipped, true);
  blocked = false;
  assert.equal((await send()).skipped, undefined);
  blocked = true;
  for (let i = 0; i < 67; i++) assert.equal((await send()).skipped, true);
  await assert.rejects(send(), /电脑语音输入已中断/);
  assert.equal(f.reports[0].reason, 'sink-stalled');
  assert.equal(f.reports[0].written, 1);
  assert.equal((await f.frame(2)).state, 'sharing');
});

// Exercise the Windows pipe protocol on Unix too. The stub never launches
// PowerShell; the path is needed only while constructing the panel.
function pipePanel(child) {
  if (process.env.SystemRoot !== undefined) return startPanel(() => child);
  process.env.SystemRoot = '/mock-windows';
  try { return startPanel(() => child); }
  finally { delete process.env.SystemRoot; }
}

test('a slow native pipe drops excess packets but still accepts the close', async t => {
  const { PassThrough } = require('node:stream');
  const { EventEmitter } = require('node:events');
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), kill() {},
  });
  const requests = [];
  child.stdin.on('data', data => requests.push(JSON.parse(data)));
  const panel = pipePanel(child);
  t.after(() => panel.close());
  const pending = Array.from({ length: 20 }, () => panel.audio({ op: 'voice', pcm }));
  for (let i = 0; i < 30; i++) assert.equal(await panel.audio({ op: 'voice', pcm }), 'skipped');
  pending.push(panel.audio({ op: 'voiceClose' }));
  assert.equal(requests.length, 21);
  assert.equal(requests.at(-1).op, 'voiceClose');
  for (const { tag } of requests) child.stdout.write(JSON.stringify({ tag, ok: true }) + '\n');
  assert.ok((await Promise.all(pending)).every(Boolean));
});

test('a phone that hangs up says so before the panel ends, a lost one is just closed', async () => {
  const { PassThrough } = require('node:stream');
  const { EventEmitter } = require('node:events');
  const start = () => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
      kills: 0, kill() { child.kills++; }, said: '' });
    child.stdin.on('data', data => { child.said += data; });
    const share = new SkydiveShare({ start: () => pipePanel(child) });
    const begun = share.handle({ op: 'begin', attempt: 1 });
    child.stdout.write(JSON.stringify({ state: 'pending' }) + '\n');
    return begun.then(({ lease }) => ({ child, share, lease }));
  };
  const f = await start();
  assert.equal((await f.share.handle({ op: 'end', lease: f.lease })).state, 'closed');
  await new Promise(setImmediate);
  assert.equal(f.child.said.trim().split('\n').at(-1), '{"op":"end"}');
  assert.equal(f.child.kills, 0);
  f.child.stdout.write('{"state":"sharing"}\n'); // a late frame is ignored
  await new Promise(resolve => setTimeout(resolve, 2700));
  assert.equal(f.child.kills, 1); // a stuck panel is still ended
  const g = await start();
  g.share.close();
  await new Promise(setImmediate);
  assert.ok(!g.child.said.includes('end'));
  assert.equal(g.child.kills, 1);
  const h = await start();
  await h.share.handle({ op: 'end', lease: h.lease });
  h.child.emit('exit');
  assert.equal(h.child.kills, 0);
});

test('a silent sender is closed by the watchdog even without another packet', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await f.open();
  await f.chunk(1);
  await new Promise(resolve => setTimeout(resolve, 1450));
  assert.ok(!f.calls.includes('voiceClose'));
  await new Promise(resolve => setTimeout(resolve, 2800));
  assert.equal(f.reports[0].reason, 'idle');
  assert.equal(f.calls.at(-1), 'voiceClose');
  await assert.rejects(f.chunk(2));
});

test('a delayed first batch skips old speech and cannot extend the first-write deadline', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await f.send('voiceOpen', 0, { sentAt: 30000 });
  f.tick(2400);
  for (let i = 1; i <= 23; i++) assert.equal((await f.chunk(i, { sentAt: 30000 + i * 60 })).skipped, true);
  assert.deepEqual(f.calls, ['voiceOpen']);
  f.tick(200);
  assert.equal((await f.chunk(24, { sentAt: 32550 })).skipped, undefined);
  assert.deepEqual(f.calls, ['voiceOpen', 'voice']);

  const g = await fixture(t);
  await g.frame(1);
  await g.send('voiceOpen', 0, { sentAt: 30000 });
  g.tick(5100);
  assert.equal((await g.chunk(1, { sentAt: 30060 })).skipped, true);
  g.tick(900);
  await assert.rejects(g.chunk(2, { sentAt: 36000 }), /持续中断/);
  assert.deepEqual(g.calls, ['voiceOpen', 'voiceClose']);
});

test('a two-second burst drops expired speech and resumes without reopening the microphone', async t => {
  for (const stamped of [true, false]) {
    const f = await fixture(t);
    const packet = i => f.chunk(i, stamped ? { sentAt: 50000 + 60 * i } : {});
    await f.frame(1);
    await f.open();
    await packet(1);
    f.tick(2100);
    for (let i = 2; i <= 36; i++) {
      const reply = await packet(i);
      assert.equal(!!reply.skipped, i <= 19);
    }
    f.tick(60);
    assert.equal((await packet(37)).skipped, undefined);
    assert.equal((await f.frame(2)).state, 'sharing');
    assert.equal(f.calls.filter(op => op === 'voiceOpen').length, 1);
    assert.ok(!f.calls.includes('voiceClose'));
    await f.send('voiceClose');
    assert.deepEqual(f.reports, [{ reason: 'client-close', packets: 37, written: 19, stale: 18,
      pressure: 0, maxWriteMs: f.reports[0].maxWriteMs, gaps: 1, maxGapMs: 2100 }]);
  }
});

test('even a paced stale backlog cannot rebase itself or refresh the idle deadline', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await f.open();
  await f.chunk(1, { sentAt: 100 });
  f.tick(2200);
  for (let i = 2; i < 32; i++) {
    assert.equal((await f.chunk(i, { sentAt: 100 + 60 * (i - 1) })).skipped, true);
    f.tick(60);
  }
  await assert.rejects(f.chunk(32, { sentAt: 4100 }), /持续中断/);
  assert.deepEqual(f.calls, ['voiceOpen', 'voice', 'voiceClose']);
  assert.equal(f.reports[0].reason, 'idle');
  assert.equal((await f.frame(2)).state, 'sharing');
});

test('a pause in capture can resume with fresh timestamps until the hard cutoff', async t => {
  const f = await fixture(t);
  await f.frame(1);
  await f.open();
  await f.chunk(1, { sentAt: 50000 });
  f.tick(1200);
  assert.equal((await f.chunk(2, { sentAt: 51200 })).skipped, undefined);
  f.tick(3999);
  assert.equal((await f.chunk(3, { sentAt: 55199 })).skipped, undefined);
  await f.send('voiceClose');
  assert.equal(f.reports[0].gaps, 2);
  assert.equal(f.reports[0].written, 3);
});

test('stop and permission loss while catching up revoke voice immediately', async t => {
  for (const reason of ['client-close', 'input-lost', 'share-end']) {
    const f = await fixture(t);
    await f.frame(1);
    await f.open();
    await f.chunk(1);
    f.tick(1800);
    assert.equal((await f.chunk(2)).skipped, true);
    if (reason === 'client-close') await f.send('voiceClose');
    if (reason === 'share-end') await f.send('end');
    if (reason === 'input-lost') {
      f.panel.status = 'denied';
      await f.frame(2);
    }
    await assert.rejects(f.chunk(3));
    assert.equal(f.reports[0].reason, reason);
    assert.equal(f.calls.at(-1), reason === 'share-end' ? 'closed' : 'voiceClose');
  }
});

test('stalled network or closed native sink stops audio without closing the screen', async t => {
  for (const offline of [true, false]) {
    const f = await fixture(t);
    await f.frame(1);
    await f.open();
    await f.chunk(1);
    if (offline) f.tick(4001);
    else f.panel.audio = async () => false;
    await assert.rejects(f.chunk(2));
    await assert.rejects(f.chunk(3));
    assert.equal(f.reports[0].reason, offline ? 'idle' : 'sink-error');
    assert.equal((await f.frame(2)).state, 'sharing');
  }
});
