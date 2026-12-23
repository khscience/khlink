# Read-only diagnostic. Never activate, type, capture a screenshot or read field values.
# A process or a focused pane alone does not mean a remote instruction can be sent.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$element = [System.Windows.Automation.AutomationElement]
$condition = [System.Windows.Automation.Condition]::TrueCondition
$scope = [System.Windows.Automation.TreeScope]
$target = @(Get-Process -Name Skydive -ErrorAction SilentlyContinue)
$registered = @(Get-StartApps | Where-Object AppID -Match '^OpenAI\.Codex(Beta)?_[a-z0-9]+!Skydive$')
$panel = $null
try {
    $helper = Join-Path $PSScriptRoot '..\fengzhu-connect\scripts\skydive-share.ps1'
    $panel = & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -File $helper -ProbeOnly | ConvertFrom-Json
} catch { $panel = $null }
$report = [ordered]@{
    registered = $registered.Count
    overlay = $panel
    processes = $target.Count
    windows = 0
    editable = 0
    focusedEditable = 0
    sendButtons = 0
    stopButtons = 0
    probeErrors = [int]($null -eq $panel)
    result = 'not_running'
}
foreach ($process in $target) {
    try {
        $sameProcess = [System.Windows.Automation.PropertyCondition]::new($element::ProcessIdProperty, [int]$process.Id)
        $windows = $element::RootElement.FindAll($scope::Children, $sameProcess)
        $report.windows += $windows.Count
        foreach ($window in $windows) {
            foreach ($item in $window.FindAll($scope::Descendants, $condition)) {
                $props = $item.Current
                if ($props.ProcessId -ne $process.Id -or $props.IsOffscreen -or !$props.IsEnabled -or $props.IsPassword) { continue }
                $pattern = $null
                if ($props.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and
                    $item.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern) -and
                    !$pattern.Current.IsReadOnly) {
                    $report.editable++
                    if ($props.HasKeyboardFocus) { $report.focusedEditable++ }
                }
                if ($props.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
                    $item.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
                    if ($props.Name -match '^(Send|发送)$') { $report.sendButtons++ }
                    if ($props.Name -match '^(Stop|Stop Skydive|停止|停止 Skydive)$') { $report.stopButtons++ }
                }
            }
        }
    } catch { $report.probeErrors++ }
}
if ($report.probeErrors) { $report.result = 'probe_failed' }
elseif ($target.Count -gt 1) { $report.result = 'ambiguous_process' }
elseif ($target.Count -eq 1) {
    $report.result = if ($panel.matches -eq 1) { 'visible_controls_unconfirmed' } else { 'controls_unconfirmed' }
    if ($report.focusedEditable -eq 1 -and $report.editable -eq 1 -and $report.sendButtons -eq 1 -and $report.stopButtons -eq 1) {
        # Counts do not establish a common window or conversation. Still require manual validation.
        $report.result = 'candidates_require_review'
    }
}
$report | ConvertTo-Json -Compress
