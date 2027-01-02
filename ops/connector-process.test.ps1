# Test the real process selectors with synthetic CIM/Task Scheduler responses.
# Never register/stop a task or enumerate/stop a real process.
$ErrorActionPreference = 'Stop'
$ConnectorDir = 'C:\QA [a]+\khLink\connector'
$TaskName = 'Isolated'
$node = Join-Path $ConnectorDir 'node.exe'
$cli = Join-Path $ConnectorDir 'src\cli.js'
$legacy = 'D:\Other folder\fengzhu-connect\src\cli.js'
$failures = @()
$envBefore = $env:KHLINK_ENGINE_DIR
$source = Get-Content (Join-Path $PSScriptRoot '..\kh-link-desktop\src-tauri\src\embedded_engine.rs') -Raw -Encoding UTF8
$body = [regex]::Match($source, '(?s)const NODE_ALIVE_SCRIPT: &str = r#"(.*?)"#;')
if (!$body.Success) { throw 'Missing desktop probe' }
$probe = [scriptblock]::Create($body.Groups[1].Value)
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'connector-task.ps1'), [ref]$tokens, [ref]$errors)
if ($errors) { throw $errors[0] }
$ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and
    $n.Name -in @('Get-NodeProcesses','Stop-Legacy','Get-ConnectorEntry','Get-ConnectorProcesses') }, $false) |
    ForEach-Object { . ([scriptblock]::Create($_.Extent.Text)) }
function Get-CimInstance { $script:fixtures }
function Get-ScheduledTask { @{Actions = @(@{Arguments=$script:taskArgs})} }
function Stop-ScheduledTask { $script:stops++ }
function Stop-Processes($processes) { $script:chosen = @($processes | ForEach-Object { $_.ProcessId }) }
function Stop-Process { throw 'Process operations are forbidden in this test' }
function Start-Sleep {}
function Write-Log {}
function Check-Result($condition,$name) {
    if (!$condition) { $script:failures += $name; Write-Output "FAIL $name" }
}
try {
    $env:KHLINK_ENGINE_DIR = $ConnectorDir
    # The helper can outlive its parent, even when it uses the bundled node.exe.
    $i = 0
    foreach ($case in @(
        @('supervisor', """$node"" ""$cli"" start --codex-host", $true),
        @('worker', "node.exe ""$cli"" start", $true),
        @('no command', "node ""$cli""", $true),
        @('mixed slash', ('node "'+$cli.ToUpperInvariant().Replace('\','/')+'" "start"'), $true),
        @('helper', """$node"" ""$ConnectorDir\src\codex-host.js""", $false),
        @('tool', "node ""$cli"" mcp-install", $false),
        @('same prefix', "node ""$ConnectorDir-old\src\cli.js"" start", $false),
        @('data parameter', "node tool.js ""$cli"" start", $false),
        @('different script', "node ""$cli.backup"" start", $false),
        @('start prefix', "node ""$cli"" startup", $false),
        @('empty', $null, $false)
    )) {
        $i++
        $script:fixtures = @([pscustomobject]@{CommandLine=$case[1];ProcessId=$i;ExecutablePath=$node})
        $alive = (& $probe) -eq 'alive'
        Check-Result ([bool]$alive -eq $case[2]) "desktop $($case[0])"
        Check-Result ((@(Get-NodeProcesses).Count -gt 0) -eq $case[2]) "installer $($case[0])"
    }
    $script:fixtures = @(
        @{ProcessId=1;CommandLine="node ""$legacy"" start"},
        @{ProcessId=2;CommandLine="node ""$legacy"" mcp"},
        @{ProcessId=3;CommandLine='node "D:\Other folder\fengzhu-connect-old\src\cli.js" start'},
        @{ProcessId=4;CommandLine="node build.js ""$legacy"""},
        @{ProcessId=5;CommandLine='node "D:\Other folder\fengzhu-connect\test.js"'},
        @{ProcessId=6;CommandLine='node D:\plain\src\cli.js start --codex-host'}
    )
    foreach ($row in @(
        @("""$legacy"" start", '1'),
        @("--headless ""C:\node.exe"" ""$legacy"" start --codex-host", '1'),
        @("""D:\folder\run-program-hidden.vbs"" ""D:\folder"" ""D:\node.exe"" ""$legacy"" start", '1'),
        @('D:\plain\src\cli.js start', '6'),
        @("""$legacy"" status", ''),
        @("""$legacy.backup"" start", '')
    )) {
        $script:chosen = @()
        $script:taskArgs = $row[0]
        $script:stops = 0
        Stop-Legacy
        Check-Result (($script:chosen -join ',') -eq $row[1]) "legacy $($row[0]) picked $script:chosen"
        Check-Result ($script:stops -eq [int]($row[1] -ne '')) "legacy ownership $($row[0])"
    }
    if ($failures.Count) { throw "$($failures.Count) failed checks" }
    Write-Output 'PASS desktop, installer and legacy task process selection'
} finally { $env:KHLINK_ENGINE_DIR = $envBefore }
