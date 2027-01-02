# Read and drive a Claude Code Project in the Claude desktop window, as if done
# by hand. A project's conversation and its threads live in Anthropic's cloud:
# nothing of them is on this disk, so the window is the only place to see them.
# It reads no cookie, token or cache and calls no Claude API.
#
#   -Mode peek    dump what the window shows now; never navigates
#   -Mode list    open the Projects page and dump it
#   -Mode read    open the project (its Threads list) or one thread and dump it
#   -Mode open    the same, and leave the window there
#   -Mode send    the same, after typing -TextFile into that conversation's box
#   -Mode answer  press Allow once / Deny on the thread's permission request,
#                 only while it still reads exactly as in -ExpectFile
#   -IdleSeconds N  do nothing (user_active) when the keyboard or mouse was used
#                 in the last N seconds and the window would have to navigate
#   -ExpectCard   a request is known to wait there: give its card time to load
# The page goes to -OutFile, one element per line: depth, control type, its
# localized kind, name, value, separated by tabs. The window returns to what it showed.
param(
  [ValidateSet('peek', 'list', 'read', 'open', 'send', 'answer')][string]$Mode = 'peek',
  [string]$ProjectId = '',
  [string]$ThreadId = '',
  [string]$TextFile = '',
  [string]$ExpectFile = '',
  [ValidateSet('', 'allow', 'deny')][string]$Choice = '',
  [int]$IdleSeconds = 0,
  [switch]$ExpectCard,
  [string]$OutFile = ''
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'claude-desktop-native.ps1')
if (-not (Initialize-KhClaudeDesktopNative)) { [Console]::Out.WriteLine('{"ok":false,"reason":"adapter_init_failed","delivery":"not_sent"}'); exit 0 }
$script:delivery = 'not_sent'
$script:detail = @{}
function Out-Result($ok, $reason) {
  $out = @{ ok = $ok; reason = $reason; delivery = $script:delivery }
  foreach ($key in $script:detail.Keys) { $out[$key] = $script:detail[$key] }
  [Console]::Out.WriteLine(($out | ConvertTo-Json -Depth 4 -Compress)); exit 0
}
if ($ProjectId -and $ProjectId -notmatch '^chan_[A-Za-z0-9]{8,64}$') { Out-Result $false 'bad_project_id' }
if ($ThreadId -and $ThreadId -notmatch '^cmsg_[A-Za-z0-9]{8,120}$') { Out-Result $false 'bad_thread_id' }
if ($Mode -in @('read', 'open', 'send', 'answer') -and -not $ProjectId) { Out-Result $false 'bad_project_id' }
if ($Mode -eq 'answer' -and (-not $ThreadId -or -not $Choice)) { Out-Result $false 'bad_thread_id' }
$text = if ($TextFile) { [IO.File]::ReadAllText($TextFile, [Text.Encoding]::UTF8) } else { '' }
if ($Mode -eq 'send' -and -not $text.Trim()) { Out-Result $false 'empty_text' }

$AE = [System.Windows.Automation.AutomationElement]; $CT = [System.Windows.Automation.ControlType]
$VP = [System.Windows.Automation.ValuePattern]; $tree = [System.Windows.Automation.TreeScope]
$window = Get-KhClaudeDesktopWindow
if (-not $window) { Out-Result $false 'desktop_not_running' }
$hwnd = $window.MainWindowHandle
function Norm($t) { ([string]$t -replace "`r", '' -replace '\s+', ' ').Trim() }
function Page {
  # The Code page, not the window's own shell or a preview pane beside it.
  $cond = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $CT::Document)
  foreach ($doc in $AE::FromHandle($hwnd).FindAll($tree::Descendants, $cond)) {
    $url = ''; try { $url = [string]$doc.GetCurrentPattern($VP::Pattern).Current.Value } catch { }
    if ($url -match '^https://claude\.ai/(epitaxy|code|claude-code-desktop)(/|$|\?)') { return @{ doc = $doc; url = $url } }
  }
  return $null
}
$request = New-Object System.Windows.Automation.CacheRequest
$request.TreeScope = $tree::Subtree
$request.TreeFilter = [System.Windows.Automation.Automation]::RawViewCondition
foreach ($property in $AE::NameProperty, $AE::ControlTypeProperty, $AE::LocalizedControlTypeProperty, $AE::IsEnabledProperty, $VP::ValueProperty) { $request.Add($property) }
$request.Add([System.Windows.Automation.InvokePattern]::Pattern)
# Every element of the page in order, read in one call.
function Snapshot {
  $page = Page
  if (-not $page) { return $null }
  $rows = New-Object System.Collections.Generic.List[object]
  $stack = New-Object System.Collections.Stack
  $stack.Push(@($page.doc.GetUpdatedCache($request), 0))
  while ($stack.Count) {
    $entry = $stack.Pop(); $el = $entry[0]; $depth = $entry[1]
    $rows.Add([pscustomobject]@{ depth = $depth; type = ($el.Cached.ControlType.ProgrammaticName -replace '^ControlType\.', ''); role = [string]$el.Cached.LocalizedControlType; name = [string]$el.Cached.Name; value = [string]$el.GetCachedPropertyValue($VP::ValueProperty); el = $el })
    $children = $el.CachedChildren
    for ($i = $children.Count - 1; $i -ge 0; $i--) { $stack.Push(@($children[$i], ($depth + 1))) }
  }
  return @{ url = $page.url; rows = $rows }
}
function Save($snap) {
  if (-not $snap -or -not $OutFile) { return }
  $clean = { param($t) ([string]$t).Replace('\', '\\').Replace("`t", '\t').Replace("`r", '').Replace("`n", '\n') }
  $lines = New-Object System.Collections.Generic.List[string]
  foreach ($row in $snap.rows) { $lines.Add(("{0}`t{1}`t{2}`t{3}`t{4}" -f $row.depth, $row.type, $row.role, (& $clean $row.name), (& $clean $row.value))) }
  [IO.File]::WriteAllLines($OutFile, $lines, (New-Object System.Text.UTF8Encoding($false)))
  $script:detail.url = $snap.url
}
function On-Target([string]$url) {
  if ($Mode -eq 'list') { return $url -match '/projects/browse(?:[?#]|$)' }
  if ($url -notmatch "/project/$ProjectId(?:[/?#]|`$)") { return $false }
  if ($ThreadId) { return $url -match "[?&]thread=$ThreadId(?:[&#]|`$)" }
  return $url -notmatch '[?&]thread='
}
function Row-Index($rows, $test, $from = 0) { for ($i = $from; $i -lt $rows.Count; $i++) { if (& $test $rows[$i]) { return $i } }; return -1 }
# The messages of this conversation: the thread's pane, or the project's own.
function Messages-At($rows) {
  $name = if ($ThreadId) { 'Thread messages' } else { 'Chat messages' }
  Row-Index $rows { param($r) $r.type -eq 'Group' -and $r.name -eq $name }
}
function Composer-At($rows) {
  $name = if ($ThreadId) { 'Write your reply to Claude' } else { 'Write your prompt to Claude' }
  Row-Index $rows { param($r) $r.type -eq 'Edit' -and $r.name -eq $name }
}

$before = Page
if ($Mode -eq 'peek') { if (-not $before) { Out-Result $false 'page_not_found' }; Save (Snapshot); Out-Result $true $null }

$wasMinimized = [KhClaudeNative]::IsIconic($hwnd)
$previous = [KhClaudeNative]::GetForegroundWindow()
$moved = $false
function Return-Window {
  if ($moved -and $before) {
    # Wait until it is really back: the next step starts right after this one and
    # would take a page still on its way out for the one the user had open.
    $home_ = ($before.url -split '[?#]')[0]; $until = (Get-Date).AddSeconds(8)
    Start-Process ('claude://' + ($before.url -replace '^https://', ''))
    do { Start-Sleep -Milliseconds 300; $now = try { Page } catch { $null } } while ((Get-Date) -lt $until -and (-not $now -or ($now.url -split '[?#]')[0] -ne $home_))
    Start-Sleep -Milliseconds 300
  }
  if ($wasMinimized) { [KhClaudeNative]::ShowWindow($hwnd, 6) | Out-Null }
  elseif ($moved -and $previous -ne [IntPtr]::Zero -and $previous -ne $hwnd) {
    [KhClaudeNative]::keybd_event(0x87, 0, 0, [UIntPtr]::Zero); [KhClaudeNative]::SetForegroundWindow($previous) | Out-Null; [KhClaudeNative]::keybd_event(0x87, 0, 2, [UIntPtr]::Zero)
  }
}
function Finish($ok, $reason) { try { Return-Window } catch { }; Out-Result $ok $reason }

if (-not $before -or -not (On-Target $before.url)) {
  if ($IdleSeconds -gt 0) {
    Add-Type 'using System; using System.Runtime.InteropServices; public static class KhIdle { [StructLayout(LayoutKind.Sequential)] struct LII { public uint cbSize; public uint dwTime; } [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LII i); public static long Seconds() { LII i = new LII(); i.cbSize = 8; return GetLastInputInfo(ref i) ? unchecked((uint)Environment.TickCount - i.dwTime) / 1000 : 0; } }'
    if ([KhIdle]::Seconds() -lt $IdleSeconds) { Out-Result $false 'user_active' }
  }
  if ($wasMinimized) { [KhClaudeNative]::ShowWindow($hwnd, 9) | Out-Null; Start-Sleep -Milliseconds 400 }
  $moved = $true
  $path = if ($Mode -eq 'list') { 'projects/browse' } else { "project/$ProjectId" }
  if (-not $before -or $Mode -eq 'list' -or $before.url -notmatch "/project/$ProjectId(?:[/?#]|`$)") { Start-Process "claude://claude.ai/epitaxy/$path" }
}
elseif ($wasMinimized) { [KhClaudeNative]::ShowWindow($hwnd, 9) | Out-Null; Start-Sleep -Milliseconds 400 }

# The link opens the project with its side pane as last left: one thread, the
# list of threads, or closed. A thread has no working link of its own, so the
# pane is brought to the list first and the thread's row pressed there.
$script:steps = 0; $script:unfolded = $false
function Press($row) { if (-not $row) { return }; $script:steps++; try { $row.el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch { try { $row.el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand() } catch { } }; Start-Sleep -Milliseconds 500 }
function Arrange-Pane($now) {
  if ($Mode -eq 'list' -or $script:steps -ge 6 -or $now.url -notmatch "/project/$ProjectId(?:[/?#]|`$)" -or (Row-Index $now.rows { param($r) $r.type -eq 'Group' -and $r.name -eq 'Chat messages' }) -lt 0) { return $false }
  $tab = Row-Index $now.rows { param($r) $r.type -eq 'TabItem' -and $r.name -eq 'Threads' }
  if ($tab -lt 0) {
    $toggle = Row-Index $now.rows { param($r) $r.type -eq 'Button' -and $r.name -match '^(Toggle side panel|Side panel|Overview)\b' }
    if ($toggle -lt 0) { return $false }
    Press $now.rows[$toggle]; return $true
  }
  if (On-Target $now.url) {
    if ($ThreadId -or (Row-Index $now.rows { param($r) $r.type -eq 'Edit' -and $r.name -eq 'Search threads' } $tab) -ge 0) { return $false }
    Press $now.rows[$tab]; return $true
  }
  if ($now.url -match '[?&]thread=') {
    $back = Row-Index $now.rows { param($r) $r.type -eq 'Button' -and $r.name -eq 'Back' } $tab
    if ($back -lt 0) { return $false }
    Press $now.rows[$back]; return $true
  }
  $link = Row-Index $now.rows { param($r) $r.type -eq 'Hyperlink' -and $r.value -match "[?&]thread=$ThreadId(?:[&#]|`$)" } $tab
  if ($link -lt 0) {
    # A finished thread sits in the folded Resolved group: unfold it once.
    if ($script:unfolded) { return $false }
    $group = Row-Index $now.rows { param($r) $r.type -eq 'Button' -and $r.name -match '^Resolved\b' } $tab
    if ($group -lt 0) { return $false }
    $script:unfolded = $true; Press $now.rows[$group]; return $true
  }
  Press $now.rows[$link]; return $true
}
# Loaded once the page is the wanted one and two reads in a row agree. A
# thread's permission card comes in after its messages: without one, look longer
# before saying there is none.
$needCard = $ExpectCard -or $Mode -eq 'answer'; $agree = 0; $settled = $null
$started = Get-Date; $reopened = $false
$snap = $null; $last = -1; $deadline = (Get-Date).AddSeconds($(if ($needCard) { 24 } else { 18 }))
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 350
  $now = try { Snapshot } catch { $null }
  if (-not $now) { continue }
  if (Arrange-Pane $now) { $last = -1; continue }
  # Something else took the window to another page: open the link once more, but
  # not on a background look, where it may be the user who went there.
  if (-not $reopened -and $IdleSeconds -eq 0 -and $Mode -ne 'list' -and $now.url -notmatch "/project/$ProjectId(?:[/?#]|`$)" -and ((Get-Date) - $started).TotalSeconds -gt 4) {
    $reopened = $true; $moved = $true; $last = -1; Start-Process "claude://claude.ai/epitaxy/project/$ProjectId"; continue
  }
  if (-not (On-Target $now.url)) { continue }
  $ready = if ($Mode -eq 'list') { (Row-Index $now.rows { param($r) $r.type -eq 'Hyperlink' -and $r.value -match '/project/chan_' }) -ge 0 } else { (Messages-At $now.rows) -ge 0 -and (Composer-At $now.rows) -ge 0 }
  if ($ready -and $now.rows.Count -eq $last) {
    $agree++
    if (-not $settled) { $settled = Get-Date }
    $card = -not $ThreadId -or (Row-Index $now.rows { param($r) $r.type -eq 'Group' -and $r.name -match '^Permission request\b' } (Messages-At $now.rows)) -ge 0
    if ($card -or (-not $needCard -and $agree -ge 3) -or ($needCard -and ((Get-Date) - $settled).TotalSeconds -ge 8)) { $snap = $now; break }
  }
  elseif ($ready) { $agree = 0 }
  $last = if ($ready) { $now.rows.Count } else { -1 }
}
if (-not $snap) {
  $seen = Page; $script:detail.url = if ($seen) { $seen.url } else { '' }
  Finish $false 'project_not_shown'
}

if ($Mode -eq 'open') { [KhClaudeNative]::SetForegroundWindow($hwnd) | Out-Null; Out-Result $true $null }

if ($Mode -eq 'send') {
  $at = Composer-At $snap.rows
  $box = $snap.rows[$at].el
  $read = { try { $box.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1) } catch { '' } }
  if (Norm (& $read)) { Finish $false 'desktop_draft_present' }
  $want = Norm $text; $typed = $false
  for ($try = 0; $try -lt 3 -and -not $typed; $try++) {
    try { $box.GetCurrentPattern($VP::Pattern).SetValue($text) } catch { Start-Sleep -Milliseconds 300; continue }
    for ($i = 0; $i -lt 6 -and -not $typed; $i++) { Start-Sleep -Milliseconds 200; $typed = (Norm (& $read)) -eq $want }
    if (-not $typed -and (Norm (& $read))) { break }
  }
  $clear = { if ((Norm (& $read)) -eq $want) { try { $box.GetCurrentPattern($VP::Pattern).SetValue('') } catch { } } }
  if (-not $typed) { & $clear; Finish $false 'paste_failed' }
  # The Send button of this box: the first one after it, before any other box.
  $sent = $false
  for ($try = 0; $try -lt 4 -and -not $sent; $try++) {
    $now = Snapshot
    if (-not $now -or -not (On-Target $now.url)) { break }
    $from = (Composer-At $now.rows) + 1
    if ($from -lt 1) { break }
    $box = $now.rows[$from - 1].el
    $send = Row-Index $now.rows { param($r) ($r.type -eq 'Button' -and $r.name -in @('Send', 'Send message')) -or $r.type -eq 'Edit' } $from
    if ($send -lt 0 -or $now.rows[$send].type -eq 'Edit' -or -not $now.rows[$send].el.Current.IsEnabled) { Start-Sleep -Milliseconds 400; continue }
    $script:delivery = 'uncertain'
    try { $now.rows[$send].el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch { $script:delivery = 'not_sent'; Start-Sleep -Milliseconds 300; continue }
    for ($i = 0; $i -lt 10 -and -not $sent; $i++) { Start-Sleep -Milliseconds 250; $sent = -not (Norm (& $read)) }
  }
  if (-not $sent) { if ((Norm (& $read)) -eq $want) { $script:delivery = 'not_sent' }; & $clear; Finish $false 'not_sent' }
  $script:delivery = 'sent'
  Start-Sleep -Milliseconds 1200
  $after = try { Snapshot } catch { $null }
  if ($after -and (On-Target $after.url)) { $snap = $after }
}

if ($Mode -eq 'answer') {
  # Only inside this thread's own pane: the project's conversation shows a copy
  # of the request, which may belong to another thread.
  $at = Row-Index $snap.rows { param($r) $r.type -eq 'Group' -and $r.name -match '^Permission request\b' } (Messages-At $snap.rows)
  if ($at -lt 0) { Save $snap; Finish $false 'prompt_gone' }
  $depth = $snap.rows[$at].depth; $seen = @($snap.rows[$at].name); $button = $null
  for ($i = $at + 1; $i -lt $snap.rows.Count -and $snap.rows[$i].depth -gt $depth; $i++) {
    $row = $snap.rows[$i]
    if ($row.type -eq 'Text' -and $row.name) { $seen += $row.name }
    if ($row.type -eq 'Button' -and $row.name -eq $(if ($Choice -eq 'allow') { 'Allow once' } else { 'Deny' })) { $button = $row.el }
  }
  $expected = Norm ([IO.File]::ReadAllText($ExpectFile, [Text.Encoding]::UTF8))
  if ((Norm ($seen -join ' ')) -cne $expected) { Save $snap; Finish $false 'prompt_changed' }
  if (-not $button -or -not $button.Current.IsEnabled) { Finish $false 'button_not_found' }
  $script:delivery = 'uncertain'
  $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Milliseconds 400
    $after = try { Snapshot } catch { $null }
    if (-not $after -or -not (On-Target $after.url)) { continue }
    $snap = $after
    if ((Row-Index $after.rows { param($r) $r.type -eq 'Group' -and $r.name -ceq $seen[0] } (Messages-At $after.rows)) -lt 0) { $script:delivery = 'sent'; break }
  }
  if ($script:delivery -ne 'sent') { Save $snap; Finish $false 'answer_not_confirmed' }
}
Save $snap
Finish $true $null
