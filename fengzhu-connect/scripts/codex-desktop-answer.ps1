# Answers one exact Codex Desktop request_user_input through its own controls.
# No input is sent unless the thread, question, choices and empty custom draft
# are all verified. The Node caller checks the original call_id in the rollout.
param([Parameter(Mandatory = $true)][string]$InputFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$AE = [System.Windows.Automation.AutomationElement]
$Scope = [System.Windows.Automation.TreeScope]::Descendants
$data = [IO.File]::ReadAllText($InputFile, [Text.Encoding]::UTF8) | ConvertFrom-Json

function Result($code, $delivery, $message) {
  [Console]::Out.WriteLine((@{ code = $code; delivery = $delivery; message = $message } | ConvertTo-Json -Compress))
  exit 0
}
if ($data.threadId -notmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' -or
    -not $data.title -or -not $data.question -or (-not $data.answer -and -not $data.skipStep) -or (-not $data.withSkips -and @($data.labels).Count -lt 2)) {
  Result 'invalid_input' 'not_sent' 'The question is not supported'
}
$steps = @($data)
if ($data.group) { $steps = @($data.group) }
if ($steps.Count -gt 8 -or ($steps.Count -gt 1 -and -not $data.asynchronous)) { Result 'invalid_input' 'not_sent' 'The question group is not supported' }
foreach ($step in $steps) {
  if (-not $step.question -or (-not $step.answer -and -not $step.skipStep) -or (-not $data.withSkips -and @($step.labels).Count -lt 2) -or @($step.labels).Count -gt 8) {
    Result 'invalid_input' 'not_sent' 'The question group is incomplete'
  }
}
function Get-Window {
  $best = $null; $area = -1
  foreach ($p in Get-Process -Name ChatGPT -ErrorAction SilentlyContinue) {
    if ($p.MainWindowHandle -eq 0 -or $p.MainWindowTitle -ne 'ChatGPT') { continue }
    try { if ($p.Path -notlike '*\OpenAI.Codex_*' -and $p.Path -notlike '*\OpenAI.CodexBeta_*') { continue } } catch { continue }
    $w = $AE::FromHandle($p.MainWindowHandle); $r = $w.Current.BoundingRectangle
    $n = if ($r.IsEmpty) { 0 } else { $r.Width * $r.Height }
    if ($n -gt $area) { $best = $w; $area = $n }
  }
  return $best
}
. (Join-Path $PSScriptRoot 'codex-desktop-steer-logic.ps1')
function Get-Title($window) {
  $doc = $window.FindFirst($Scope, (New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)))
  if (-not $doc) { return }
  $shown = $doc.Current.Name.Trim()
  # The window cuts long titles; the caller refuses active look-alikes.
  if (Test-CodexTitle $shown $data.title) { return $data.title }
  return $shown
}
function Elements($parent, $type) {
  return @($parent.FindAll($Scope, (New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $type))) |
    Where-Object { -not $_.Current.IsOffscreen })
}
function Matches-Heading($panel) {
  $texts = @(Elements $panel ([System.Windows.Automation.ControlType]::Text) | Where-Object { $_.Current.Name -ceq $data.question })
  if ($texts.Count) { return $texts.Count -eq 1 }
  if (-not $data.heading -or ($panel.Current.ClassName -split ' ') -cnotcontains '@container/request-card') { return $false }
  # Inline code splits the heading into adjacent Text siblings. Match a whole
  # run on the active card, never text from the transcript, options or editor.
  $children = $panel.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  $run = ''; $count = 0
  foreach ($child in $children) {
    if ($child.Current.ControlType -eq [System.Windows.Automation.ControlType]::Text -and -not $child.Current.IsOffscreen) {
      $run += $child.Current.Name
    } else {
      if ($run -ceq $data.heading) { $count++ }
      $run = ''
    }
  }
  if ($run -ceq $data.heading) { $count++ }
  return $count -eq 1
}
function Get-Card($window) {
  if (-not $window -or (Get-Title $window) -cne $data.title) { return $null }
  # When an archived namesake may already be open, the heading alone cannot
  # confirm navigation. Only a current, active sidebar row can identify it.
  if ($requireSelectedRow) {
    $rows = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
    $selected = @($window.FindAll($Scope, $rows) | Where-Object {
      $_.Current.ClassName -like '*app-action-sidebar-thread-selected*' -and
      ($_.Current.ClassName -split ' ') -ccontains 'bg-secondary-ghost-hover' -and
      (Test-CodexTitle $_.Current.Name $data.title)
    })
    if ($selected.Count -ne 1) { return $null }
  }
  if ($data.asynchronous) {
    # Nonblocking questions can have a nested heading and an older copy of
    # the same question in the transcript. Find the smallest visible panel
    # around Skip containing exactly this heading and every expected radio.
    # Starting from Skip avoids repeatedly walking the entire transcript.
    $panels = @()
    $skipButtons = @(Elements $window ([System.Windows.Automation.ControlType]::Button) | Where-Object { $_.Current.IsEnabled -and $data.skip -ccontains $_.Current.Name })
    foreach ($button in $skipButtons) {
      $node = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($button)
      for ($depth = 0; $node -and $depth -lt 12; $depth++) {
        $radios = @(Elements $node ([System.Windows.Automation.ControlType]::RadioButton))
        if ($radios.Count -eq @($data.labels).Count) {
          $valid = Matches-Heading $node
          foreach ($label in $data.labels) {
            if (@($radios | Where-Object { $_.Current.Name -ceq $label -and $_.Current.IsEnabled }).Count -ne 1) { $valid = $false }
          }
          if ($valid -and $radios.Count -eq 0) {
            $valid = @(Elements $node ([System.Windows.Automation.ControlType]::Edit) | Where-Object { $_.Current.ClassName -like 'ProseMirror*' }).Count -eq 1
          }
          if ($valid) { $panels += $node; break }
        }
        if (($node.Current.ClassName -split ' ') -ccontains '@container/request-card') { break }
        $node = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($node)
      }
    }
    if ($panels.Count -ne 1) { return $null }
    return $panels[0]
  }
  $texts = @(Elements $window ([System.Windows.Automation.ControlType]::Text) | Where-Object { $_.Current.Name -ceq $data.question })
  if ($texts.Count -ne 1) { return $null }
  $card = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($texts[0])
  if (-not $card) { return $null }
  $radios = @(Elements $card ([System.Windows.Automation.ControlType]::RadioButton))
  if ($radios.Count -ne @($data.labels).Count) { return $null }
  foreach ($label in $data.labels) {
    if (@($radios | Where-Object { $_.Current.Name -ceq $label -and $_.Current.IsEnabled }).Count -ne 1) { return $null }
  }
  return $card
}
function Buttons($card, $names) {
  return @(Elements $card ([System.Windows.Automation.ControlType]::Button) | Where-Object { $_.Current.IsEnabled -and $names -ccontains $_.Current.Name })
}
function Empty-Draft($card) {
  # In Codex Desktop an empty custom reply shows Skip, an edited one Submit.
  # Do not infer emptiness from the UIA Value, which contains placeholder text.
  $skip = @(Buttons $card $data.skip); $submit = @(Buttons $card $data.submit)
  if ($skip.Count -ne 1 -or $submit.Count -ne 0) { return $false }
  # Desktop may mark its suggested radio as selected on opening even though
  # no answer was submitted; a real text draft changes Skip to Submit.
  return $true
}

for ($stepIndex = 0; $stepIndex -lt $steps.Count; $stepIndex++) {
$step = $steps[$stepIndex]
$data.question = $step.question; $data.labels = $step.labels; $data.answer = $step.answer; $data.custom = $step.custom
if ($step.heading) { $data.heading = $step.heading }
$intermediate = $stepIndex -lt ($steps.Count - 1)
if ($data.asynchronous) {
  $data.submit = if ($intermediate) { @($data.nextSubmit) } else { @($data.finalSubmit) }
}
$w = Get-Window
if (-not $w) { Result 'desktop_not_ready' 'not_sent' 'Codex Desktop was not found' }
if ($stepIndex -eq 0) { $requireSelectedRow = $data.archivedNamesake -and (Get-Title $w) -ceq $data.title }
if ((Get-Title $w) -cne $data.title -or ($stepIndex -eq 0 -and $data.archivedNamesake)) {
  Start-Process "codex://threads/$($data.threadId)"
  for ($i = 0; $i -lt 40; $i++) { Start-Sleep -Milliseconds 200; $w = Get-Window; if ($w -and (Get-Title $w) -ceq $data.title) { break } }
}
$card = $null
for ($i = 0; $i -lt 25 -and -not $card; $i++) { $w = Get-Window; $card = Get-Card $w; if (-not $card) { Start-Sleep -Milliseconds 200 } }
if (-not $card) {
  $titleMatches = [bool]($w -and (Get-Title $w) -ceq $data.title)
  $visibleQuestions = 0; $allQuestions = 0; $visibleRadios = 0; $allRadios = 0
  if ($w) {
    $qCondition = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)
    $rCondition = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::RadioButton)
    $allQuestions = @($w.FindAll($Scope, $qCondition) | Where-Object { $_.Current.Name -ceq $data.question }).Count
    $visibleQuestions = @(Elements $w ([System.Windows.Automation.ControlType]::Text) | Where-Object { $_.Current.Name -ceq $data.question }).Count
    $allRadios = @($w.FindAll($Scope, $rCondition)).Count
    $visibleRadios = @(Elements $w ([System.Windows.Automation.ControlType]::RadioButton)).Count
  }
  Result 'question_unavailable' 'not_sent' "title=$titleMatches visibleQuestions=$visibleQuestions allQuestions=$allQuestions visibleRadios=$visibleRadios allRadios=$allRadios"
}
if (-not (Empty-Draft $card)) { Result 'draft_present' 'not_sent' 'The Desktop question already has a reply in progress' }

if ($step.skipStep) {
  $w = Get-Window; $card = Get-Card $w
  if (-not $card -or -not (Empty-Draft $card)) { Result 'question_changed' 'not_sent' 'The question changed before skipping' }
  $buttons = @(Buttons $card $data.skip)
  if ($buttons.Count -ne 1) { Result 'skip_unavailable' 'not_sent' 'The question cannot be skipped' }
  [Console]::Out.WriteLine('{"phase":"write"}')
  try { $buttons[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
  catch { Result 'delivery_uncertain' 'uncertain' 'The skip may have been submitted' }
  if ($intermediate) { continue }
  # An all-skipped async group writes no reply to the rollout. Verify the
  # exact panel disappeared while still showing this same conversation.
  for ($i = 0; $i -lt 25; $i++) {
    Start-Sleep -Milliseconds 200
    $w = Get-Window
    if ($w -and (Get-Title $w) -ceq $data.title -and -not (Get-Card $w)) {
      Result 'skipped' 'confirmed' 'Desktop dismissed the question'
    }
  }
  Result 'delivery_uncertain' 'uncertain' 'Desktop has not confirmed dismissal'
}
if (-not $data.custom) {
  if (-not (@($data.labels) -ccontains $data.answer)) { Result 'choice_mismatch' 'not_sent' 'The selected choice no longer exists' }
  $w = Get-Window
  if (-not $w -or (Get-Title $w) -cne $data.title) { Result 'question_changed_title' 'not_sent' 'The Desktop thread changed' }
  try {
    if (-not (Empty-Draft $card)) { Result 'question_changed_draft' 'not_sent' 'The Desktop question changed' }
    $sameQuestion = Matches-Heading $card
    if (-not $sameQuestion) { Result 'question_changed_text' 'not_sent' 'The Desktop question changed' }
  } catch { Result 'question_changed_stale' 'not_sent' 'The Desktop question changed' }
  $radio = @(Elements $card ([System.Windows.Automation.ControlType]::RadioButton) | Where-Object { $_.Current.Name -ceq $data.answer })
  if ($radio.Count -ne 1) { Result 'choice_mismatch' 'not_sent' 'The choice could not be identified' }
  $inactiveSubmit = @(Elements $card ([System.Windows.Automation.ControlType]::Button) | Where-Object { -not $_.Current.IsEnabled -and $data.submit -ccontains $_.Current.Name })
  if ($intermediate) { [Console]::Out.WriteLine('{"phase":"editing"}') } else { [Console]::Out.WriteLine('{"phase":"write"}') }
  try { $radio[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
  catch { Result 'delivery_uncertain' 'uncertain' 'The choice may have been submitted' }
  # Some versions select the radio and enable Send; others submit the choice
  # immediately. Only finish a selection on the same still-open request card.
  if ($data.asynchronous -and $inactiveSubmit.Count -eq 1) {
    Start-Sleep -Milliseconds 200
    $current = Get-Card (Get-Window)
    if ($current -and [System.Windows.Automation.Automation]::Compare($current, $card)) {
      $buttons = @(Buttons $current $data.submit)
      if ($buttons.Count -eq 1) {
        $selected = @(Elements $current ([System.Windows.Automation.ControlType]::RadioButton) | Where-Object {
          $_.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected
        })
        $editor = @(Elements $current ([System.Windows.Automation.ControlType]::Edit) | Where-Object { $_.Current.ClassName -like 'ProseMirror*' })
        if ($selected.Count -ne 1 -or $selected[0].Current.Name -cne $data.answer -or $editor.Count -ne 1 -or
            -not [string]::IsNullOrWhiteSpace($editor[0].GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value)) {
          Result 'delivery_uncertain' 'uncertain' 'The selected reply could not be verified'
        }
        try { $buttons[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
        catch { Result 'delivery_uncertain' 'uncertain' 'The selected reply may have been submitted' }
      }
    }
  }
  if ($intermediate) { continue }
  Result 'invoked' 'confirmed' 'Desktop choice invoked; checking the original result'
}

$edit = @(Elements $card ([System.Windows.Automation.ControlType]::Edit) | Where-Object { $_.Current.ClassName -like 'ProseMirror*' })
if ($edit.Count -ne 1) { Result 'editor_unavailable' 'not_sent' 'The custom reply field was not found' }
[Console]::Out.WriteLine('{"phase":"editing"}')
try { $edit[0].GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue([string]$data.answer) } catch {}
$written = $false
for ($i = 0; $i -lt 25; $i++) {
  Start-Sleep -Milliseconds 120; $w = Get-Window; $card = Get-Card $w
  if (-not $card) { break }
  $edit = @(Elements $card ([System.Windows.Automation.ControlType]::Edit) | Where-Object { $_.Current.ClassName -like 'ProseMirror*' })
  if ($edit.Count -eq 1) { try { if ($edit[0].GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -ceq $data.answer) { $written = $true; break } } catch {} }
}
if (-not $written) { Result 'draft_uncertain' 'uncertain' 'The reply may remain in the Desktop field' }
$submit = @(Buttons $card $data.submit)
if ($submit.Count -ne 1) { Result 'submit_unavailable' 'uncertain' 'The Desktop reply needs checking' }
$w = Get-Window; $card = Get-Card $w
if (-not $card) { Result 'question_changed' 'uncertain' 'The Desktop question changed after editing' }
$edit = @(Elements $card ([System.Windows.Automation.ControlType]::Edit) | Where-Object { $_.Current.ClassName -like 'ProseMirror*' })
$submit = @(Buttons $card $data.submit)
try { $same = $edit.Count -eq 1 -and $edit[0].GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -ceq $data.answer } catch { $same = $false }
if (-not $same -or $submit.Count -ne 1) { Result 'draft_uncertain' 'uncertain' 'The Desktop reply changed before submission' }
if ($intermediate) { [Console]::Out.WriteLine('{"phase":"editing"}') } else { [Console]::Out.WriteLine('{"phase":"write"}') }
try { $submit[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
catch { Result 'delivery_uncertain' 'uncertain' 'The reply may have been submitted' }
if ($intermediate) { continue }
Result 'invoked' 'confirmed' 'Desktop reply invoked; checking the original result'
}
