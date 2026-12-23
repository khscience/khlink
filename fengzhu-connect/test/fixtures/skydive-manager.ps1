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
    if(checks!=18) throw new Exception("missing checks "+checks);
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
