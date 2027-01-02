# Isolated WinForms handler tests, no windows, real grants, UAC or input.
$ErrorActionPreference='Stop'
$scripts=Resolve-Path "$PSScriptRoot\..\..\scripts"
$wpf=Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'WPF'
$refs=@('System','System.Core','System.Drawing','System.Windows.Forms','System.Web.Extensions',
    "$wpf\UIAutomationClient.dll","$wpf\UIAutomationTypes.dll","$wpf\WindowsBase.dll")
$parts='SkydiveShare.cs','SkydiveMic.cs','SkydiveTrust.cs','SkydivePanel.cs','SkydiveAudio.cs'
$source=($parts|ForEach-Object {Get-Content -Raw -Encoding UTF8 -LiteralPath "$scripts\$_"}) -join [Environment]::NewLine
$settings='Software\khLink\SkyTest'+[guid]::NewGuid().ToString('N')
$source=$source.Replace('Software\khLink\Skydive',$settings)
# Independent of the checkout's line endings.
$source=$source.Replace("`r`n","`n")
function Set-One($from,$to) {
    $from=$from.Replace("`r`n","`n")
    if(($source.Length-$source.Replace($from,'').Length) -ne $from.Length){throw "cannot isolate $from"}
    $script:source=$source.Replace($from,$to)
}
$begin=$source.IndexOf('public static string OnDesktopStart(')
$end=$source.IndexOf('internal SkydiveTrust AuthorizePrimary()')
if($begin -le 0 -or $end -le $begin){throw 'cannot isolate launcher'}
$source=$source.Substring(0,$begin)+@'
internal static string micState="missing";
internal static int helpers;
internal static bool elevate=true, uacCancel;
internal static string MicState(string host) {return MicService.Disabled() ? "off" : micState;}
internal static bool CanElevate() {return elevate;}
internal static bool OffersMic(string host) {return false;}
internal static bool EnableOffered(string host) {
    if(uacCancel) throw new System.ComponentModel.Win32Exception(1223);
    helpers++; MicService.SetDisabled(false); micState="ready"; return true;
}
internal static bool Sharing() {return sharing;}
internal static bool sharing;
'@ + $source.Substring($end)
Set-One 'internal static bool Sharing() {
            int session;' 'static bool UnusedSharing() {
            int session;'
Set-One 'public static bool Ask(IWin32Window owner,string title,string body,string ok,bool danger) {' 'public static int asked; public static bool reply; public static string last;
public static bool Ask(IWin32Window owner,string title,string body,string ok,bool danger) {
    using(var dialog=new SkyDialog(title,body,ok,danger)) {
        foreach(Control c in dialog.Controls) if(c.Right>dialog.ClientSize.Width || c.Bottom>dialog.ClientSize.Height) throw new Exception("clipped "+title);
        if(danger && (dialog.AcceptButton!=null || dialog.ActiveControl.Text!="取消")) throw new Exception("unsafe default");
    }
    asked++; last=title; return reply;
}
static bool UnusedAsk(IWin32Window owner,string title,string body,string ok,bool danger) {'
Set-One 'Clipboard.SetText(SingleTurnCommand((int)port.Value));' 'LastCommand=SingleTurnCommand((int)port.Value);'
Set-One 'static string SingleTurnCommand(int number) {' 'internal static string LastCommand;
            static string SingleTurnCommand(int number) {'
Set-One 'Application.Run(form);' 'form.Test();'
Set-One 'internal void Sync() {' @'
int checks;
void Check(bool ok,string name) { if(!ok) throw new Exception(name); checks++; Console.WriteLine("PASS "+name); }
SkyButton Button(string phone,string text) {
    foreach(Control row in list.Controls) if(row.Controls.OfType<Label>().Any(l=>l.Text=="手机 "+phone.Substring(0,8)))
        return row.Controls.OfType<SkyButton>().FirstOrDefault(b=>b.Text==text);
    return null;
}
// The real click handler, without a visible window or mouse.
static void Press(Control button) { typeof(Control).GetMethod("OnClick",System.Reflection.BindingFlags.NonPublic|System.Reflection.BindingFlags.Instance).Invoke(button,new object[]{EventArgs.Empty}); }
void Settle() { for(int i=0;i<300 && working;i++) { Application.DoEvents(); Thread.Sleep(10); } if(working) throw new Exception("stuck"); }
internal void Test() {
    var handle=Handle;
    var a=new string('a',64); var b=new string('b',64); var d=Screen.PrimaryScreen;
    Check(list.Controls.Count==1 && add.Bottom<ClientSize.Height && list.Bottom<=add.Top,"empty list explains what to do");
    Check(add.Right<freefall.Left && add.Top==freefall.Top && freefall.Right<ClientSize.Width,"Freefall settings share one row");
    var file=Path.Combine(Path.GetTempPath(),Guid.NewGuid().ToString("N")+".json");
    try {
        using(var settings=new SkyFreefall(file,()=>true)) {
            var mode=settings.Controls.OfType<ComboBox>().Single();
            var name=settings.Controls.OfType<TextBox>().Single();
            var save=settings.Controls.OfType<SkyButton>().Single(x=>x.Text=="保存");
            var port=settings.Controls.OfType<NumericUpDown>().Single();
            Check(port.Value==8765 && !port.Enabled && port.Minimum==1024 && port.Maximum==65535,"Freefall local brain port defaults to 8765");
            Check(mode.SelectedIndex==0 && !name.Enabled && !File.Exists(file),"Freefall defaults off");
            var dictation=settings.Controls.OfType<CheckBox>().Single(c=>c.Text.Contains("Whisper"));
            var replies=settings.Controls.OfType<CheckBox>().Single(c=>c.Text.Contains("回复"));
            Check(!replies.Enabled && !replies.Checked,"Freefall reply sharing defaults off");
            Check(!dictation.Enabled && !dictation.Checked,"Freefall local transcription defaults off");
            mode.SelectedIndex=1; name.Text="../other"; Press(save);
            Check(dictation.Enabled && dictation.Bottom < save.Top,"Freefall local transcription fits");
            Check(replies.Enabled && replies.Top>dictation.Bottom && replies.Bottom<save.Top,"reply sharing fits");
            replies.Checked=true;
            dictation.Checked=true;
            Check(!File.Exists(file),"Freefall rejects paths");
            Check(port.Enabled && name.Bottom < port.Top && port.Bottom < dictation.Top,"Freefall local port enabled and fits");
            name.Text="notepad"; port.Value=8178; Press(save);
            Check(!File.Exists(file),"Freefall brain cannot share a port with active dictation");
            var single=settings.Controls.OfType<SkyButton>().Single(x=>x.Text=="复制单轮启动命令");
            Press(single);
            Check(SkyFreefall.LastCommand==null,"single turn command refuses conflicting transcription port");
            port.Value=28769;
            Press(single);
            Check(!File.Exists(file) && single.Enabled && port.Right<single.Left && single.Bottom<dictation.Top &&
                SkyFreefall.LastCommand.Contains("FREEFALL_MAX_TURNS='1'") && SkyFreefall.LastCommand.Contains("--host 127.0.0.1 --port 28769 ") &&
                SkyFreefall.LastCommand.EndsWith("finally { $env:FREEFALL_MAX_TURNS=$prior } }"),"single turn command is local and restores environment");
            Press(save);
            Check(File.ReadAllText(file).Contains("dry-run"),"Freefall simulation saved");
            var priorPolicy=File.ReadAllText(file);
            Press(save);
            Check(File.ReadAllText(file)==priorPolicy,"Freefall unchanged save preserves active grant");
            mode.SelectedIndex=0; Press(save);
            Check(!File.Exists(file),"Freefall disabled before re-approval");
            mode.SelectedIndex=1; Press(save);
            var nextPolicy=File.ReadAllText(file);
            Check(nextPolicy!=priorPolicy && nextPolicy.Contains("approval"),"Freefall re-approval renews an identical policy");
            var json=new JavaScriptSerializer();
            var legacy=json.Deserialize<Dictionary<string,object>>(nextPolicy);
            legacy.Remove("approval");
            string oldPolicy=json.Serialize(legacy);
            File.WriteAllText(file,oldPolicy);
            Press(save);
            Check(File.ReadAllText(file)==oldPolicy,"unchanged legacy Freefall settings do not interrupt a task");
            mode.SelectedIndex=0; Press(save);
            mode.SelectedIndex=1; Press(save);
            Check(File.ReadAllText(file)!=oldPolicy && File.ReadAllText(file).Contains("approval"),"new approval after legacy revocation");
        }
        using(var settings=new SkyFreefall(file,()=>true)) {
            var mode=settings.Controls.OfType<ComboBox>().Single();
            Check(settings.Controls.OfType<NumericUpDown>().Single().Value==28769,"Freefall port reloads");
            Check(mode.SelectedIndex==1 && settings.Controls.OfType<TextBox>().Single().Text=="notepad","Freefall setting reloads");
            Check(settings.Controls.OfType<CheckBox>().Single(c=>c.Text.Contains("Whisper")).Checked,"Freefall local transcription reloads");
            Check(settings.Controls.OfType<CheckBox>().Single(c=>c.Text.Contains("回复")).Checked,"Freefall sharing reloads");
            settings.Controls.OfType<CheckBox>().Single(c=>c.Text.Contains("Whisper")).Checked=false;
            mode.SelectedIndex=2;
            Press(settings.Controls.OfType<SkyButton>().Single(x=>x.Text=="保存"));
            Check(File.ReadAllText(file).Contains("background"),"Freefall background saved");
            Check(!File.ReadAllText(file).Contains("whisper-local"),"Freefall local transcription revocable separately");
            Check(File.ReadAllText(file).Contains("last-say"),"reply setting independent of transcription");
            settings.Controls.OfType<CheckBox>().Single(c=>c.Text.Contains("回复")).Checked=false;
            Press(settings.Controls.OfType<SkyButton>().Single(x=>x.Text=="保存"));
            Check(!File.ReadAllText(file).Contains("last-say"),"Freefall replies revocable separately");
        }
        bool guardPresent=true;
        using(var settings=new SkyFreefall(file,()=>true,()=>guardPresent)) {
            var mode=settings.Controls.OfType<ComboBox>().Single();
            var save=settings.Controls.OfType<SkyButton>().Single(x=>x.Text=="保存");
            var prior=File.ReadAllText(file);
            Check(mode.SelectedIndex==2,"protection requires separate PC selection");
            mode.SelectedIndex=3;
            guardPresent=false;
            Press(save);
            Check(File.ReadAllText(file)==prior,"missing guard fails closed at save");
            guardPresent=true; Press(save);
            var profile=File.ReadAllText(file);
            Check(profile.Contains("guarded") && profile!=prior,"protected background is a distinct grant");
        }
        using(var settings=new SkyFreefall(file,()=>true,()=>false)) {
            var mode=settings.Controls.OfType<ComboBox>().Single();
            var save=settings.Controls.OfType<SkyButton>().Single(x=>x.Text=="保存");
            Check(mode.SelectedIndex==3,"protected grant never falls back");
            mode.SelectedIndex=2; Press(save);
            Check(File.ReadAllText(file).Contains("background"),"explicitly restoring ordinary background");
        }
        using(var settings=new SkyFreefall(file,()=>false)) {
            var mode=settings.Controls.OfType<ComboBox>().Single();
            var save=settings.Controls.OfType<SkyButton>().Single(x=>x.Text=="保存");
            Check(mode.Enabled && !save.Enabled && !settings.Controls.OfType<TextBox>().Single().Enabled,
                "missing client permits turning off but cannot save an enabled grant");
            mode.SelectedIndex=0;
            Check(save.Enabled,"revocation is available after uninstall");
            Press(save);
            Check(!File.Exists(file),"Freefall revocable even when program is absent");
        }
        using(var settings=new SkyFreefall(file,()=>false)) {
            Check(!settings.Controls.OfType<ComboBox>().Single().Enabled,"missing client cannot appear to enable Freefall");
        }
        bool clientStillInstalled=true;
        using(var settings=new SkyFreefall(file,()=>clientStillInstalled)) {
            settings.Controls.OfType<ComboBox>().Single().SelectedIndex=1;
            clientStillInstalled=false;
            Press(settings.Controls.OfType<SkyButton>().Single(x=>x.Text=="保存"));
            Check(!File.Exists(file) && settings.DialogResult!=DialogResult.OK,"client removal before save cannot publish a new grant");
        }
        using(var editor=new SkyFreefall(file,()=>true)) {
            editor.Controls.OfType<ComboBox>().Single().SelectedIndex=1;
            using(var otherWriter=new FileStream(file+".lock",FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None,1,FileOptions.DeleteOnClose)) {
                Press(editor.Controls.OfType<SkyButton>().Single(x=>x.Text=="保存"));
                Check(!File.Exists(file) && editor.DialogResult!=DialogResult.OK,"concurrent writer cannot be overwritten");
            }
        }
        string originalProfile="{\"app\":\"notepad\",\"mode\":\"dry-run\"}";
        File.WriteAllText(file,originalProfile);
        using(var settings=new SkyFreefall(file,()=>true)) {
            Press(settings.Controls.OfType<SkyButton>().Single(x=>x.Text=="保存"));
            Check(File.ReadAllText(file)==originalProfile,"legacy Freefall defaults keep the current grant");
        }
        using(var oldWindow=new SkyFreefall(file,()=>true))
        using(var revoke=new SkyFreefall(file,()=>true)) {
            revoke.Controls.OfType<ComboBox>().Single().SelectedIndex=0;
            Press(revoke.Controls.OfType<SkyButton>().Single(x=>x.Text=="保存"));
            oldWindow.Controls.OfType<ComboBox>().Single().SelectedIndex=2;
            Press(oldWindow.Controls.OfType<SkyButton>().Single(x=>x.Text=="保存"));
            Check(!File.Exists(file) && oldWindow.DialogResult!=DialogResult.OK &&
                oldWindow.Controls.OfType<ComboBox>().Single().SelectedIndex==0,"stale settings cannot restore revoked access");
        }
        using(var oldWindow=new SkyFreefall(file,()=>true)) {
            File.WriteAllText(file,originalProfile);
            oldWindow.Controls.OfType<ComboBox>().Single().SelectedIndex=2;
            Press(oldWindow.Controls.OfType<SkyButton>().Single(x=>x.Text=="保存"));
            Check(File.ReadAllText(file)==originalProfile && oldWindow.DialogResult!=DialogResult.OK &&
                oldWindow.Controls.OfType<ComboBox>().Single().SelectedIndex==1,"stale settings cannot replace another grant");
        }
        foreach(var invalid in new[] {
            "{\"app\":\"notepad.exe\",\"mode\":\"background\"}",
            "{\"app\":\"WindowsTerminal\",\"mode\":\"dry-run\"}",
            "{\"app\":\"applicationFrameHost\",\"mode\":\"background\"}",
            "{\"app\":\"notepad\",\"mode\":\"background\",\"approval\":\"bad\"}",
            "{\"app\":\"notepad\",\"mode\":\"dry-run\",\"port\":\"8765\"}",
            "{\"app\":\"notepad\",\"mode\":\"background\",\"dictation\":\"whisper-local\",\"port\":8178}" }) {
            File.WriteAllText(file,invalid);
            using(var settings=new SkyFreefall(file,()=>true)) {
                Check(settings.Controls.OfType<ComboBox>().Single().SelectedIndex==0 &&
                    settings.Controls.OfType<Label>().Any(x=>x.Text.Contains("配置")) && File.ReadAllText(file)==invalid,
                    "unusable profile does not appear enabled or change on open");
            }
        }
    } finally { if(File.Exists(file)) File.Delete(file); }
    Press(add);
    Check(SkyDialog.asked==1 && SkyDialog.last=="添加手机","pairing steps");
    var first=SkydiveTrust.Remember(a,d,false,false); var other=SkydiveTrust.Remember(b,d,true,true);
    RefreshPhones();
    Check(list.Controls.Count==2 && Button(a,"撤销")!=null && Button(b,"撤销")!=null && count.Text=="2 台","each phone has its own actions");
    foreach(Control row in list.Controls) { var all=row.Controls.Cast<Control>().ToArray();
        if(all.Any(x=>x.Right>row.Width || x.Bottom>row.Height) || all.SelectMany(x=>all.Where(y=>y!=x && x.Bounds.IntersectsWith(y.Bounds))).Any()) throw new Exception("overlap in row"); }
    Press(Button(a,"全部授权"));
    Check(first.Bound() && SkydiveTrust.helpers==0,"cancel keeps original rights");
    SkyDialog.reply=true;
    Press(Button(a,"全部授权")); Settle();
    var updated=SkydiveTrust.Load(a);
    Check(updated.FollowPrimary && other.Bound() && SkydiveTrust.helpers==1,"extend only the phone on that row, then set up the helper");
    Check(Button(a,"全部授权")==null && note.Text.StartsWith("正在运行") && action.Text=="停用","complete phone and running helper");
    Press(Button(b,"全部授权")); Settle();
    Check(SkydiveTrust.Load(b).FollowPrimary && SkydiveTrust.helpers==1,"another phone needs no second Windows consent");
    var stale=Button(b,"撤销");
    var renewed=SkydiveTrust.Remember(b,d,true,true);
    Press(stale);
    Check(renewed.Bound() && updated.Bound() && SkyDialog.last=="授权已变更","a stale button cannot revoke a renewed grant");
    SkyDialog.reply=false; Press(Button(a,"撤销"));
    Check(updated.Bound(),"cancel revoke keeps the phone");
    SkyDialog.reply=true; Press(Button(a,"撤销"));
    Check(!updated.Bound() && renewed.Bound() && list.Controls.Count==1,"revoke only that phone");
    int before=SkyDialog.asked;
    Press(action);
    Check(MicService.Disabled() && action.Text=="启用" && SkyDialog.asked==before,"switch off at once");
    Press(action); Settle();
    Check(!MicService.Disabled() && SkydiveTrust.helpers==2 && SkyDialog.asked==before,"switch on again");
    SkydiveTrust.micState="missing"; RefreshHelper();
    SkydiveTrust.uacCancel=true; Press(action);
    Check(!action.Enabled && note.Text.Contains("「是」"),"window stays responsive while Windows asks");
    Settle();
    Check(SkydiveTrust.helpers==2 && note.Text.StartsWith("已取消") && action.Enabled,"cancelled Windows prompt is reported");
    SkydiveTrust.uacCancel=false; SkydiveTrust.elevate=false; Press(action);
    Check(SkydiveTrust.helpers==2 && SkyDialog.last=="这个账户不能启用","standard account is told why");
    SkydiveTrust.elevate=true; SkydiveTrust.micState="update"; SkydiveTrust.sharing=true; RefreshHelper(); Press(action);
    Check(SkydiveTrust.helpers==2 && SkyDialog.last=="请先结束共享","update never interrupts a share");
    for(int i=0;i<7;i++) SkydiveTrust.Remember(new string("0123456"[i],64),d,true,true);
    RefreshPhones();
    Check(list.Controls.Count==8 && list.VerticalScroll.Visible && ClientSize.Height<Px(720),"many phones scroll");
    Check(SkydiveTrust.ListedGrants(updated.Id).Length==0,"focused window never falls through to another phone");
    if(checks!=64) throw new Exception("missing checks "+checks);
}
internal void Sync() {
'@
if($source.Contains('Verb="runas"') -or $source.Contains('Software\khLink\Skydive') -or $source.Contains('Application.Run(form);')){throw 'fixture not isolated'}
try {
    Add-Type -ReferencedAssemblies $refs -TypeDefinition $source
    [KhLink.SkydiveTrust]::Manage($PSCommandPath)
} finally {
    if($settings -cmatch '^Software\\khLink\\SkyTest[0-9a-f]{32}$') {
        [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($settings,$false)
    }
}
