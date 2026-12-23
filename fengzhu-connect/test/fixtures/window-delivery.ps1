param([Parameter(Mandatory = $true)][string]$ScriptDirectory)
$ErrorActionPreference = 'Stop'
$fixturePath = Join-Path $PSScriptRoot 'window-delivery.cs'
Microsoft.PowerShell.Utility\Add-Type -Path $fixturePath
# Run the production entry point unmodified. All window/process access in
# this private PowerShell process belongs to the fixture.
function Add-Type { param($TypeDefinition, $AssemblyName, $Namespace, $Name, $MemberDefinition) }
function Get-Process {
  param($Name)
  if ($Name -notin @('Antigravity', 'ChatGPT')) { throw "Unexpected process $Name" }
  [pscustomobject]@{ MainWindowHandle = [IntPtr]1; MainWindowTitle = 'ChatGPT'; Path = 'C:\Fixture\OpenAI.Codex_test\ChatGPT.exe' }
}
function Start-Process { throw 'Unexpected navigation outside the fixture' }
function Start-Sleep { param($Milliseconds) }

foreach ($scenario in @('hidden', 'visible', 'wrong-page', 'draft', 'cannot-restore')) {
  [FixtureWindow]::WindowCommands.Clear()
  [FixtureWindow]::EditorReads = 0
  [FixtureWindow]::LinkClicks = 0
  [FixtureWindow]::Codex = $scenario -in @('draft', 'cannot-restore')
  [FixtureWindow]::Minimized = $scenario -notin @('visible', 'wrong-page')
  [FixtureWindow]::WrongPage = $scenario -eq 'wrong-page'
  [FixtureWindow]::CannotRestore = $scenario -eq 'cannot-restore'
  if ([FixtureWindow]::Codex) {
    $title = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([FixtureWindow]::Title))
    $message = [IO.Path]::GetTempFileName()
    try {
      [IO.File]::WriteAllText($message, 'Can we meet at three?')
      & (Join-Path $ScriptDirectory 'codex-desktop-steer.ps1') -ThreadId ([FixtureWindow]::Target) -TitleB64 $title -TextFile $message
    } finally { [IO.File]::Delete($message) }
  } else {
    & (Join-Path $ScriptDirectory 'antigravity-send.ps1') -Mode open -ConversationId ([FixtureWindow]::Target)
  }
  @{ scenario = $scenario; minimized = [FixtureWindow]::Minimized; commands = [FixtureWindow]::WindowCommands.ToArray()
     editorReads = [FixtureWindow]::EditorReads; linkClicks = [FixtureWindow]::LinkClicks } | ConvertTo-Json -Compress
}
