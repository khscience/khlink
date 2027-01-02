# Run against the same trusted, unpacked Windows installer used by run.cjs.
# No device identity, screen capture, audio, helper or visible form.
$ErrorActionPreference='Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or !$env:KHLINK_QA_CONNECTOR_DIR) {
    throw 'Set KHLINK_QA_CONNECTOR_DIR and run with Windows PowerShell -STA.'
}
$base=Join-Path (Resolve-Path -LiteralPath $env:KHLINK_QA_CONNECTOR_DIR).Path 'scripts'
. "$base/skydive-share.ps1" -CompileOnly
if (!$loaded -or [KhLink.SkydiveShare].Assembly -ne $panelAssembly){ throw 'expected verified package assembly' }
$t=[KhLink.SkydiveShare]
$flags=[Reflection.BindingFlags]'Instance,NonPublic'
$ctor=$t.GetConstructor($flags,$null,[type[]]@([string],[string]),$null)
$form=$ctor.Invoke(@('123456',$null))
try {
 if ($form.Visible -or $null -ne $t.GetField('identity',$flags).GetValue($form)){throw 'expected empty isolated panel'}
 $pending=$t.GetField('listenRequested',$flags)
 $pipeField=$t.GetField('micRequest',$flags)
 $op=$t.GetMethod('Apply',$flags)
 $hint=$t.GetField('listen',$flags)
 $invoked=$t.GetField('invokedMic',$flags)
 $pipe=[System.IO.Pipes.NamedPipeServerStream]::new('khlink-test-'+[guid]::NewGuid().ToString('N'),[System.IO.Pipes.PipeDirection]::InOut,1,[System.IO.Pipes.PipeTransmissionMode]::Byte,[System.IO.Pipes.PipeOptions]::Asynchronous)
 try {
  $pipeField.SetValue($form,$pipe)
  $pending.SetValue($form,$true)
  $hint.SetValue($form,'starting')
  $handle=$pipe.SafePipeHandle
  if ($op.Invoke($form,@('cancelListen',$null)) -ne 'cancelled'){ throw 'wrong receipt' }
  if ($pending.GetValue($form) -or $null -ne $hint.GetValue($form) -or $null -ne $pipeField.GetValue($form) -or !$handle.IsClosed){throw 'stale cancellation'}
  'PASS hidden Windows panel cancelled pending request and closed the test pipe'
  # Deliver the old helper's simulated acknowledgement after the cancel.
  $t.GetMethod('ConfirmLocalMic',$flags).Invoke($form,@($pipe,[byte[]]@(1)))
  if ($invoked.GetValue($form) -or $pending.GetValue($form) -or $null -ne $hint.GetValue($form)){throw 'late response'}
  'PASS late test acknowledgement ignored without any activation'
  if ($op.Invoke($form,@('cancelListen',$null)) -ne 'cancelled'){ throw 'duplicate cancel' }
  if ($form.Visible -or $pending.GetValue($form) -or $invoked.GetValue($form)){throw 'unexpected activation'}
  'PASS repeated cancellation never invoked the microphone'
 }finally{$pipe.Dispose()}
}finally{$form.Dispose()}
