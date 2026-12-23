# An isolated, random identity only. Never calls Read, captures pixels, opens
# an audio device or grants rights to a connected khLink phone.
$ErrorActionPreference='Stop'
& "$PSScriptRoot\..\..\scripts\skydive-share.ps1" -CompileOnly
$key=[guid]::NewGuid().ToString('N')+[guid]::NewGuid().ToString('N')
$other=[guid]::NewGuid().ToString('N')+[guid]::NewGuid().ToString('N')
$screen=[Windows.Forms.Screen]::PrimaryScreen
$type=[KhLink.SkydiveShare]
$flags=[Reflection.BindingFlags]'NonPublic,Instance'
function Assert-SkyTest($value,$what) { if(!$value) {throw $what} }
$static=[Reflection.BindingFlags]'NonPublic,Static'
$id=[guid]::NewGuid().ToString('N')
$channel='Local\'+$type.GetMethod('MicChannel',$static).Invoke($null,@($id))
$running=$type.GetMethod('MicIsRunning',$static)
$compatible=$type.GetMethod('MicSupportsRest',$static)
$armed=[Threading.EventWaitHandle]::new($true,'ManualReset',$channel)
try {
    Assert-SkyTest ($running.Invoke($null,@($id)) -and !$compatible.Invoke($null,@($id))) 'old helper misidentified'
    $version=[Threading.EventWaitHandle]::new($true,'ManualReset',$channel+'.RestMicV2')
    try {
        $otherId=[guid]::NewGuid().ToString('N')
        Assert-SkyTest ($compatible.Invoke($null,@($id)) -and !$compatible.Invoke($null,@($otherId))) 'wrong helper version or phone'
    } finally { $version.Dispose() }
} finally { $armed.Dispose() }
Assert-SkyTest (!$running.Invoke($null,@($id))) 'stale helper still running'
function New-SkyTestForm($id) { [Activator]::CreateInstance($type,$flags,$null,@('012345',$id),$null) }
function Read-SkyTestField($form,$name) { $type.GetField($name,$flags).GetValue($form) }
function Invoke-SkyResume($form) { $type.GetMethod('ResumeTrusted',$flags).Invoke($form,@('012345')) }
$grant=$form=$null
try {
    Assert-SkyTest (!$([KhLink.SkydiveTrust]::Load($key))) 'unexpected grant'
    $form=New-SkyTestForm $key
    Assert-SkyTest (!(Read-SkyTestField $form 'remember').Checked) 'default opt-in'
    $items=(Read-SkyTestField $form 'monitors').Items
    $primary=[Array]::IndexOf([Windows.Forms.Screen]::AllScreens,$screen)
    Assert-SkyTest ($items.Count -eq [Windows.Forms.Screen]::AllScreens.Length -and $primary -ge 0 -and
        $items[$primary].Checked -and (Read-SkyTestField $form 'selectedScreen') -eq $primary -and
        (Read-SkyTestField $form 'picker').Text -eq $items[$primary].Text) 'primary monitor missing or not selected'
    $picked=($primary+1)%$items.Count
    $items[$picked].PerformClick()
    Assert-SkyTest ((Read-SkyTestField $form 'selectedScreen') -eq $picked -and $items[$picked].Checked -and
        ($primary -eq $picked -or !$items[$primary].Checked) -and
        (Read-SkyTestField $form 'picker').Text -eq $items[$picked].Text) 'monitor selection ignored'
    Assert-SkyTest (!(Read-SkyTestField $form 'granted')) 'monitor choice granted access'
    Invoke-SkyResume $form
    Assert-SkyTest (!(Read-SkyTestField $form 'granted')) 'unapproved device'
    $form.Dispose()
    $grant=[KhLink.SkydiveTrust]::Remember($key,$screen,$false,$true)
    Assert-SkyTest ($grant -and $grant.Current()) 'save record'
    Assert-SkyTest (!$grant.Matches($other,$screen.DeviceName,$screen.Bounds,$grant.Hardware)) 'foreign phone'
    Assert-SkyTest (!$grant.Matches($key,$screen.DeviceName,$screen.Bounds,'different')) 'wrong monitor'
    Assert-SkyTest (!$grant.Matches($key,$screen.DeviceName,[Drawing.Rectangle]::Empty,$grant.Hardware)) 'changed geometry'
    $form=New-SkyTestForm $other
    Invoke-SkyResume $form
    Assert-SkyTest (!(Read-SkyTestField $form 'granted')) 'unapproved phone'
    $form.Dispose()
    $form=New-SkyTestForm $key
    Assert-SkyTest (!(Read-SkyTestField $form 'granted')) 'auto-grant before lease'
    Invoke-SkyResume $form
    Assert-SkyTest ((Read-SkyTestField $form 'granted') -and (Read-SkyTestField $form 'voiceAllowed')) 'voice not restored'
    Assert-SkyTest (!(Read-SkyTestField $form 'control')) 'control escalated'
    Assert-SkyTest (!$type.GetMethod('CanRequestListen',$flags).Invoke($form,@())) 'voice-only grant allowed desktop control'
    $short=$form.Height
    $edge=$form.Right
    $density=Read-SkyTestField $form 'density'
    $room=$screen.WorkingArea.Right-$edge
    Assert-SkyTest ($room -ge [Math]::Min([Math]::Floor(150*$density),$screen.WorkingArea.Width-$form.Width)) 'overlaps caption buttons'
    Assert-SkyTest ($form.Width -le [Math]::Ceiling(99*$density) -and $short -le [Math]::Ceiling(34*$density)) 'large collapsed bar'
    $stop=Read-SkyTestField $form 'cancel'
    $expand=Read-SkyTestField $form 'details'
    Assert-SkyTest ($stop.IconOnly -and $stop.AccessibleName.Length -gt 0) 'stop action unavailable'
    Assert-SkyTest (!$stop.Bounds.IntersectsWith($expand.Bounds) -and $form.ClientRectangle.Contains($stop.Bounds) -and $form.ClientRectangle.Contains($expand.Bounds)) 'clipped actions'
    Assert-SkyTest (!(Read-SkyTestField $form 'expanded')) 'unexpected detail panel'
    $type.GetMethod('Expand',$flags).Invoke($form,@($true))
    Assert-SkyTest ($form.Height -gt $short -and !(Read-SkyTestField $form 'control')) 'expanding changed access'
    # No pending request after a denial. A later genuine input session
    # should still clear that old error without another activation.
    $type.GetField('listen',$flags).SetValue($form,'restricted')
    $type.GetMethod('UpdateBanner',$flags).Invoke($form,@())
    $blocked=(Read-SkyTestField $form 'info').Text
    $type.GetMethod('StartListening',$flags).Invoke($form,@($null,'ready'))
    $type.GetMethod('UpdateBanner',$flags).Invoke($form,@())
    Assert-SkyTest ($null -eq (Read-SkyTestField $form 'listen')) 'stale restriction after microphone opened'
    Assert-SkyTest ((Read-SkyTestField $form 'info').Text -ne $blocked) 'stale desktop hint'
    Assert-SkyTest (!(Read-SkyTestField $form 'activeVoice')) 'ready must not imply phone transmitting'
    $type.GetField('transmitting',$flags).SetValue($form,$true)
    $pcm=[byte[]]::new(1920)
    $pcm[1]=128
    $type.GetMethod('Meter',$flags).Invoke($form,(,$pcm))
    $type.GetMethod('UpdateBanner',$flags).Invoke($form,@())
    Assert-SkyTest ((Read-SkyTestField $form 'trail')[-1] -eq 9) 'signed peak not shown'
    (Read-SkyTestField $form 'mic').Checked=$false
    Assert-SkyTest (!(Read-SkyTestField $form 'activeVoice') -and !(Read-SkyTestField $form 'voiceAllowed')) 'voice still enabled'
    Assert-SkyTest (!((Read-SkyTestField $form 'trail') -contains 9)) 'stale peak after muting'
    $type.GetMethod('Expand',$flags).Invoke($form,@($false))
    Assert-SkyTest ($form.Height -eq $short -and $form.Right -eq $edge) 'panel did not collapse in place'
    Assert-SkyTest ($grant.Forget() -and !$grant.Current()) 'revoke failed'
    Assert-SkyTest (!$type.GetMethod('Valid',$flags).Invoke($form,@())) 'stale lease survived revocation'
    $form.Dispose()
    $form=New-SkyTestForm $key
    Invoke-SkyResume $form
    Assert-SkyTest (!(Read-SkyTestField $form 'granted')) 'revoked phone accepted'
    $form.Dispose()
    $grant=[KhLink.SkydiveTrust]::Remember($key,$screen,$true,$true)
    $form=New-SkyTestForm $key
    Invoke-SkyResume $form
    # Only test the intent, never invoke a desktop control. A synthetic
    # ready state clears the request without entering accessibility code.
    $apply=$type.GetMethod('Apply',$flags)
    Assert-SkyTest ($type.GetMethod('CanRequestListen',$flags).Invoke($form,@())) 'bidirectional grant not visible'
    Assert-SkyTest ($apply.Invoke($form,@('listen',$null)) -eq 'listening_requested') 'missing request'
    Assert-SkyTest (Read-SkyTestField $form 'listenRequested') 'tap not armed'
    Assert-SkyTest ($apply.Invoke($form,@('cancelListen',$null)) -eq 'cancelled') 'missing cancel'
    Assert-SkyTest (!(Read-SkyTestField $form 'listenRequested')) 'cancel left auto-start armed'
    Assert-SkyTest ($apply.Invoke($form,@('listen',$null)) -eq 'listening_requested') 'retry not armed'
    $type.GetMethod('StartListening',$flags).Invoke($form,@($null,'ready'))
    Assert-SkyTest (!(Read-SkyTestField $form 'listenRequested')) 'ready state did not disarm'
    (Read-SkyTestField $form 'mic').Checked=$false
    Assert-SkyTest ($apply.Invoke($form,@('listen',$null)) -eq 'changed') 'muted PC accepted a desktop tap'
    Assert-SkyTest (!(Read-SkyTestField $form 'listenRequested')) 'muted PC armed'
    Write-Output 'PASS explicit listen / cancel / retry / ready / local mute'
    Write-Output 'PASS grant / reopen / monitor / scope / panel / voice meter / mute / revoke / reopen'
} finally {
    if ($form) { $form.Dispose() }
    if ($grant -and $grant.Current()) { [void]$grant.Forget() }
}
