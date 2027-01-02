const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { SkydiveShare, startPanel } = require('../src/skydive-share');

test('the packaged panel loads with Windows PowerShell even under a PowerShell 7 parent', {
  skip: process.platform !== 'win32',
}, () => {
  const intercepted = Error('compile only');
  assert.throws(() => startPanel((exe, args, opts) => {
    assert.equal(opts.windowsHide, true);
    assert.equal(args[args.indexOf('-ExecutionPolicy') + 1], 'RemoteSigned');
    assert.equal(args.at(-2), '-File');
    assert.equal(args.at(-1), path.resolve(__dirname, '../scripts/skydive-share.ps1'));
    execFileSync(exe, [...args, '-CompileOnly'], { windowsHide: true, timeout: 40000 });
    throw intercepted; // Never open a consent panel on the development desktop.
  }), error => error === intercepted);
});

// Opt in on an unlocked test desktop. Exercise the same hidden PowerShell
// startup as the connector and verify the actual top-level consent window.
if (process.platform === 'win32' && process.env.KHLINK_TEST_SKY_WINDOW === '1') {
  test('Freefall literal commands require a writable Windows editor on the shared display', () => {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', `
      $ErrorActionPreference='Stop'
      & ./skydive-share.ps1 -CompileOnly
      $type = [KhLink.SkydiveShare]
      $method = $type.GetMethod('FreefallEditor',[Reflection.BindingFlags]'Static,NonPublic')
      $area = [Windows.Forms.Screen]::PrimaryScreen.Bounds
      $app = (Get-Process -Id $PID).ProcessName
      $form = [Windows.Forms.Form]::new()
      $edit = [Windows.Forms.TextBox]::new()
      $button = [Windows.Forms.Button]::new()
      $button.Top = 45
      $form.Controls.AddRange(@($edit,$button))
      function Check-Editor([bool]$expected,[string]$label) {
          [Windows.Forms.Application]::DoEvents()
          $actual = $method.Invoke($null,@($app,$area))
          if ($actual -ne $expected) { throw "$label returned $actual" }
      }
      try {
          $form.StartPosition = 'CenterScreen'
          $form.Show()
          $form.Activate()
          if (!$edit.Focus()) { throw 'Could not focus test field' }
          Check-Editor $true 'editable'
          if ($method.Invoke($null,@($app,[Drawing.Rectangle]::Empty))) { throw 'outside share' }
          if ($method.Invoke($null,@('KhLinkNonexistentTarget',$area))) { throw 'other app' }
          $edit.ReadOnly=$true
          Check-Editor $false 'read only'
          $edit.ReadOnly=$false
          $edit.PasswordChar='*'
          Check-Editor $false 'password'
          $edit.PasswordChar=[char]0
          Check-Editor $true 'editable again'
          if (!$button.Focus()) { throw 'Could not focus test button' }
          Check-Editor $false 'button'
          $form.Hide()
          Check-Editor $false 'hidden'
      } finally { $form.Dispose() }
    `], { cwd: path.resolve(__dirname, '../scripts'), windowsHide: true, timeout: 40000 });
  });

  test('hidden console still displays the Windows consent form before pending', async t => {
    const share = new SkydiveShare();
    t.after(() => share.close());
    const pending = await share.handle({ op: 'begin', attempt: 1, preview: 2 });
    assert.equal(pending.state, 'pending');
    assert.equal(pending.jpeg, undefined);
    const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
      $helpers = Get-CimInstance Win32_Process -Filter "Name='powershell.exe' AND ParentProcessId=${process.pid}" |
        Where-Object { $_.CommandLine -like '*skydive-share.ps1*' -and $_.ProcessId -ne $PID }
      $forms = @(foreach ($proc in $helpers) {
        Get-Process -Id $proc.ProcessId | Where-Object {
          $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -like 'khLink*Skydive'
        }
      })
      Write-Output $forms.Count
    `], { windowsHide: true, encoding: 'utf8', timeout: 7000 });
    assert.equal(result.trim(), '1');
  });
}

test('a passive weekly meter is distinct from pause, permission and a second controller', {
  skip: process.platform !== 'win32',
}, () => {
  const out = execFileSync('powershell.exe', ['-NonInteractive','-NoProfile','-Command', [
    '$ErrorActionPreference="Stop"', '& ./skydive-share.ps1 -CompileOnly',
    '[KhLink.SkydiveShare]::PassiveWeeklyMeter(@("Weekly limit · 50% left"))',
    '[KhLink.SkydiveShare]::PassiveWeeklyMeter(@("Weekly limit", "·", "100% left"))',
    '[KhLink.SkydiveShare]::PassiveWeeklyMeter(@("Weekly limit · 0% left"))',
    '[KhLink.SkydiveShare]::PassiveWeeklyMeter(@("Paused · 50% of weekly limit left"))',
    '[KhLink.SkydiveShare]::PassiveWeeklyMeter(@("Weekly limit · 50% left","Continue"))',
    '[KhLink.SkydiveShare]::PassiveWeeklyMeter(@("Weekly limit · 50% left","Use credits"))',
    '$t=[KhLink.SkydiveShare].GetNestedType("PanelState",[Reflection.BindingFlags]::NonPublic)',
    '$p=[Activator]::CreateInstance($t,$true)', '$p.ObserveAudioTarget(123)',
    '$p.ObserveRegion([IntPtr]1,[Drawing.Rectangle]::new(50,60,291,130))',
    '$p.ObserveRegion([IntPtr]2,[Drawing.Rectangle]::new(0,0,428,115))',
    '$p.CanCheckPair', '[void]$p.hosts.Add([IntPtr]3)', '[void]$p.hosts.Add([IntPtr]4)', '$p.CanCheckPair',
    '$p.ObserveRegion([IntPtr]5,[Drawing.Rectangle]::new(4,0,428,115))', '$p.CanCheckPair',
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 40000 });
  assert.deepEqual(out.trim().split(/\s+/), ['True','True','False','False','False','False','False','True','False']);
});

test('the WinUI usage announcement includes reset time but cannot carry a prompt', {
  skip: process.platform !== 'win32',
}, () => {
  const out = execFileSync('powershell.exe', ['-NonInteractive','-NoProfile','-Command', [
    '$ErrorActionPreference="Stop"', '& ./skydive-share.ps1 -CompileOnly',
    '$s=[KhLink.SkydiveShare]',
    '$label="Usage, Weekly limit · 50% left, Resets 27 Dec at 12:19"+[char]0x202f+"AM"',
    '$s::ListenHost(@($label),@("Title"),0,@(),@())',
    '$s::PassiveWeeklyMeter(@("Usage, Weekly limit · 1% left, Resets December 27 at 23:59"))',
    '$s::PassiveWeeklyMeter(@("Usage,","Weekly limit · 100% left,","Resets tomorrow at 3:07 PM"))',
    '$s::PassiveWeeklyMeter(@($label.Replace("50%","0%")))',
    '$s::PassiveWeeklyMeter(@($label.Replace("50%","101%")))',
    '$s::PassiveWeeklyMeter(@($label.Replace("Usage","Paused")))',
    '$s::PassiveWeeklyMeter(@($label.Replace("27 Dec","Allow access")))',
    '$s::PassiveWeeklyMeter(@($label.Replace("12:19","55:89")))',
    '$s::PassiveWeeklyMeter(@(($label+", Use credits")))',
    '$s::ListenHost(@($label),@("Title"),0,@("Continue"),@("Continue"))',
    '$s::ListenHost(@($label),@("Title"),1,@(),@())',
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 40000 });
  assert.deepEqual(out.trim().split(/\s+/), ['meter','True','True','False','False','False',
    'False','False','False','confirm','manual']);
});

test('a relative weekday reset is passive only with a valid time, quota and no action', {
  skip: process.platform !== 'win32',
}, () => {
  const out = execFileSync('powershell.exe', ['-NonInteractive','-NoProfile','-Command', [
    '$ErrorActionPreference="Stop"', '& ./skydive-share.ps1 -CompileOnly',
    '$s=[KhLink.SkydiveShare]',
    '$label="Usage, Weekly limit · 50% left, Resets Sunday 12:19"+[char]0x202f+"AM"',
    '$s::ListenHost(@($label),@("Title"),0,@(),@())',
    '$days=[Globalization.CultureInfo]::InvariantCulture.DateTimeFormat',
    'foreach($day in ($days.DayNames+$days.AbbreviatedDayNames)) { if(!$s::PassiveWeeklyMeter(@($label.Replace("Sunday",$day)))){throw $day} }',
    '$s::PassiveWeeklyMeter(@($label.Replace("Sunday","Wed at")))',
    '$s::PassiveWeeklyMeter(@($label.Replace("Sunday","Retry")))',
    '$s::PassiveWeeklyMeter(@($label.Replace("Sunday","Sunday Continue")))',
    '$s::PassiveWeeklyMeter(@($label.Replace("12:19","25:01")))',
    '$s::PassiveWeeklyMeter(@($label.Replace("50%","0%")))',
    '$s::ListenHost(@($label),@("Title"),0,@("Continue"),@("Continue"))',
    '$s::ListenHost(@($label),@("Title"),0,@("Retry"),@("Retry"))',
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 40000 });
  assert.deepEqual(out.trim().split(/\s+/), ['meter','True','False','False','False','False','confirm','confirm']);
});

test('the WinUI Rest and Mic pair is one input and a separate read-only Title is a meter', {
  skip: process.platform !== 'win32',
}, () => {
  const out = execFileSync('powershell.exe', ['-NonInteractive','-NoProfile','-Command', [
    '$ErrorActionPreference="Stop"', '& ./skydive-share.ps1 -CompileOnly',
    '$s=[KhLink.SkydiveShare]', '$mic="Speak to Skydive"', '$title="Control computer"',
    '$s::ListenHost(@("Weekly limit"),@("Title"),0,@(),@())',
    '$s::ListenHost(@("Weekly limit, 50% left"),@("Title"),0,@(),@())',
    '$s::ListenHost(@(("Weekly limit · "+[char]0x200e+"50% left")),@("Title"),0,@(),@())',
    '$s::ListenHost(@(),@(),0,@($title,$mic),@("Rest","Mic"))',
    '$s::ListenHost(@(),@(),0,@($mic,$title),@("Mic","Rest"))',
    '$s::ListenHost(@("Control computer"),@(""),1,@($mic),@("Mic"))',
    '$s::ListenHost(@("Weekly limit"),@("Unknown"),0,@(),@())',
    '$s::ListenHost(@("Weekly limit"),@("Title"),0,@("Continue"),@("Continue"))',
    '$s::ListenHost(@("Weekly limit · 0% left"),@("Title"),0,@(),@())',
    '$s::ListenHost(@("Weekly limit reached"),@("Title"),0,@(),@())',
    '$s::ListenHost(@(),@(),0,@($title,$mic),@("Unknown","Mic"))',
    '$s::ListenHost(@(),@(),0,@("Retry",$mic),@("Rest","Mic"))',
    '$s::ListenHost(@(),@(),0,@($mic,$mic),@("Mic","Mic"))',
    '$s::ListenHost(@(),@(),0,@($title),@("Rest"))',
    '$s::ListenHost(@(),@(),0,@($title,$mic),@("Rest","Other"))',
    '$s::ListenHost(@(),@(),0,@($title,$mic,"Allow"),@("Rest","Mic","Allow"))',
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 40000 });
  assert.deepEqual(out.trim().split(/\s+/), ['meter','meter','meter','input','input','input',
    'manual','confirm','manual','manual','manual','confirm','manual','manual','manual','confirm']);
});

test('overlapping windows on the same desktop share one preview, never one control target', {
  skip: process.platform !== 'win32',
}, () => {
  const output = execFileSync('powershell.exe', ['-NonInteractive', '-NoProfile', '-Command', [
    '$ErrorActionPreference="Stop"',
    '& ./skydive-share.ps1 -CompileOnly',
    '$t=[KhLink.SkydiveShare].GetNestedType("PanelState",[Reflection.BindingFlags]::NonPublic)',
    '$p=[Activator]::CreateInstance($t,$true)',
    '$main=[Drawing.Rectangle]::new(0,0,3840,2160)',
    '$p.ObserveAudioTarget(123)',
    '$p.ObserveRegion([IntPtr]1,[Drawing.Rectangle]::new(1747,56,346,110))',
    '$p.ObserveRegion([IntPtr]2,[Drawing.Rectangle]::new(1706,0,428,115))',
    '$box=$p.Region($main)',
    '$p.ObserveRegion([IntPtr]3,[Drawing.Rectangle]::new(30,200,230,30))',
    '$split=$null -eq $p.Region($main)',
    '$p=[Activator]::CreateInstance($t,$true)',
    '$p.ObserveAudioTarget(123)',
    '$p.ObserveRegion([IntPtr]1,[Drawing.Rectangle]::new(54,22,358,52))',
    '$p.ObserveRegion([IntPtr]2,[Drawing.Rectangle]::new(31,85,404,60))',
    '$docked=$p.Region($main)',
    '@($box.x,$box.y,$box.w,$box.h,$p.ambiguous,$split,$docked.w,$docked.h) | ConvertTo-Json -Compress',
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 40000 });
  assert.deepEqual(JSON.parse(output), [1706, 0, 428, 166, true, true, 404, 123]);
});

test('panel position follows each frame without granting control or persisting after loss', async t => {
  const region = { x: 817, y: 0, w: 286, h: 77, screenWidth: 1920, screenHeight: 1080 };
  const responses = [
    { state: 'pending', region },
    { state: 'sharing', status: 'visible', allowed: ['draft'], jpeg: 'YWJj', region },
    { state: 'sharing', status: 'elsewhere', allowed: ['draft'], unchanged: true },
  ];
  const share = new SkydiveShare({ start: () => ({ read: () => responses.shift(), close() {} }) });
  t.after(() => share.close());
  const pending = await share.handle({ op: 'begin', attempt: 1, preview: 2 });
  assert.equal(pending.region, undefined);
  const { lease } = pending;
  const first = await share.handle({ op: 'frame', lease, seq: 1 });
  assert.deepEqual(first.region, region);
  for (const op of ['open', 'fill', 'submit', 'stop']) {
    await assert.rejects(share.handle({ op, lease, seq: 2, frame: first.frame, text: '示例' }), /当前画面不支持/);
  }
  const second = await share.handle({ op: 'frame', lease, seq: 2, base: first.frame });
  assert.equal(second.unchanged, true);
  assert.equal(second.status, 'elsewhere');
  assert.equal(second.region, undefined);
});

test('Skydive presentation clips docked shadows only on the correct monitor', {
  skip: process.platform !== 'win32',
}, () => {
  // Compile the production helper without running it. No UI automation, screen
  // capture or real desktop state is required for these geometry regressions.
  const output = execFileSync('powershell.exe', ['-NonInteractive', '-NoProfile', '-Command', [
    '$ErrorActionPreference="Stop"',
    '& ./skydive-share.ps1 -CompileOnly',
    '$main=[Drawing.Rectangle]::new(0,0,1920,1080)',
    '$left=[Drawing.Rectangle]::new(-1920,0,1920,1080)',
    '$top=[Drawing.Rectangle]::new(817,-5,286,82)',
    '$moved=[Drawing.Rectangle]::new(-1120,-5,286,82)',
    '$visible=[KhLink.SkydiveShare]::VisibleRegion($main,$top)',
    '$wrong=[KhLink.SkydiveShare]::VisibleRegion($left,$top)',
    '$other=[KhLink.SkydiveShare]::VisibleRegion($left,$moved)',
    '$sliver=[KhLink.SkydiveShare]::VisibleRegion($main,[Drawing.Rectangle]::new(-285,0,286,82))',
    '@($visible.X,$visible.Y,$visible.Width,$visible.Height,$wrong.IsEmpty,$other.X,$other.Height,$sliver.IsEmpty) | ConvertTo-Json -Compress',
  ].join(';')], { cwd: path.resolve(__dirname, '../scripts'), encoding: 'utf8', windowsHide: true, timeout: 40000 });
  assert.deepEqual(JSON.parse(output), [817, 0, 286, 77, true, -1120, 77, true]);
});
