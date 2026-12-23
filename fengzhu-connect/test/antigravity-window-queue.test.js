const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('Windows queue controls associate a button with its full message and exclude unrelated text', { skip: process.platform !== 'win32' }, () => {
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $ae = [System.Windows.Automation.AutomationElement]
    $scope = [System.Windows.Automation.TreeScope]::Descendants
    $source = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path 'scripts/antigravity-send.ps1'), [ref]$null, [ref]$null)
    foreach ($fn in $source.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in @('Normalize-QueuedText','Test-QueuePreview','Get-QueuedRows','Find-QueuedRowButton')}, $true)) { . ([ScriptBlock]::Create($fn.Extent.Text)) }
    function Ctrl($type, $name) { @{ Current = @{ ControlType = [System.Windows.Automation.ControlType]::$type; Name = $name; IsEnabled = $true } } }
    $full = 'An actual long message'
    $literal = 'Waiting on 1 background task: actual user text'
    $controls = @((Ctrl Text 'Queued Messages'), (Ctrl Text '2'), (Ctrl Text 'Waiting on 1 background task: system status'),
      (Ctrl Text $full), (Ctrl Button 'Send now: An actual...'), (Ctrl Button 'Edit: An actual...'), (Ctrl Button 'Delete: An actual...'),
      (Ctrl Text $literal), (Ctrl Button "Send now: $literal"), (Ctrl Button "Delete: $literal"))
    $container = New-Object PSObject
    $container | Add-Member ScriptMethod FindAll { return $controls }
    $rows = @(Get-QueuedRows $container)
    $target = Find-QueuedRowButton $rows $literal 'steer'
    $ambiguous = Find-QueuedRowButton @($rows[0],$rows[0]) $full 'steer'
    @{ texts = @($rows | ForEach-Object { $_.text }); target = $target.button.Current.Name; ambiguous = $ambiguous.status } | ConvertTo-Json -Compress
  `;
  const cmd = Buffer.from(script, 'utf16le').toString('base64');
  const result = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', cmd], {
    cwd: path.resolve(__dirname, '..'), encoding: 'utf8', windowsHide: true,
  }));
  assert.deepEqual(result, {
    texts: ['An actual long message', 'Waiting on 1 background task: actual user text'],
    target: 'Send now: Waiting on 1 background task: actual user text', ambiguous: 'steer_button_not_found',
  });
});
