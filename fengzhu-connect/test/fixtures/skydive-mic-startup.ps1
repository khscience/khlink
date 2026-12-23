# Windows PowerShell, STA. Isolated preferences and grants. No real UAC,
# scheduled task, program directory, desktop capture or microphone.
$ErrorActionPreference='Stop'
$scripts=Resolve-Path "$PSScriptRoot\..\..\scripts"
$fx=[Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
$refs=@('System','System.Core','System.Management','System.Drawing','System.Windows.Forms','System.Web.Extensions',
    "$fx\WPF\UIAutomationClient.dll","$fx\WPF\UIAutomationTypes.dll","$fx\WPF\WindowsBase.dll")
$settings='Software\khLink\SkyTest'+[guid]::NewGuid().ToString('N')
$folder=Join-Path ([IO.Path]::GetTempPath()) ('khlink-mic-test-'+[guid]::NewGuid().ToString('N'))
function Read-Source($parts) {
    $text=($parts|ForEach-Object {Get-Content -Raw -Encoding UTF8 -LiteralPath "$scripts\$_"}) -join [Environment]::NewLine
    $text=$text.Replace('Software\khLink\Skydive',$settings).Replace('khLink.Skydive.Mic','khLink.SkyTest.Mic')
    $a='Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"khLink Skydive")'
    if(!$text.Contains($a)){throw 'cannot isolate folder'}
    $text.Replace($a,'@"'+$folder+'","")')
}
function Set-Part($text,$from,$to,$with) {
    $a=$text.IndexOf($from); $z=$text.IndexOf($to,[Math]::Max(0,$a))
    if($a -lt 0 -or $z -le $a){throw "cannot isolate $from"}
    $text.Substring(0,$a)+$with+$text.Substring($z)
}

# 1. The normal side: when does Windows get asked?
$share=Read-Source @('SkydiveShare.cs','SkydiveMic.cs','SkydiveTrust.cs','SkydivePanel.cs','SkydiveAudio.cs')
$share=Set-Part $share 'static Process Launch(' 'static bool AwaitMic(' @'
public static int prompts, starts;
public static bool cancel;
public static string lastArgs;
static EventWaitHandle service, build;
public static void StopService() {
    if(service!=null) service.Dispose();
    if(build!=null) build.Dispose();
    service=build=null;
}
static void Run(string digest) {
    StopService();
    service=new EventWaitHandle(true,EventResetMode.ManualReset,MicService.Signal());
    build=new EventWaitHandle(true,EventResetMode.ManualReset,MicService.Signal(digest));
}
static Process Launch(string host,string args) {
    prompts++; lastArgs=args;
    if(cancel) throw new System.ComponentModel.Win32Exception(1223);
    var digest=args.Split(' ')[2];
    Directory.CreateDirectory(MicService.VersionFolder(digest));
    File.WriteAllText(Path.Combine(MicService.VersionFolder(digest),"khLink-SkydiveMic.exe"),"");
    File.WriteAllText(MicService.Record(UserSid()),digest);
    Run(digest);
    return Process.Start(new ProcessStartInfo("cmd.exe","/d /c exit 0") {UseShellExecute=false,CreateNoWindow=true});
}
static bool StartInstalled() { starts++; Run(InstalledMic()); return true; }
public static string State(string host) { return MicState(host); }
public static bool Enable(string host) {
    string digest;
    using(var file=File.OpenRead(host)) digest=Digest(file);
    return EnableMic(host,digest);
}
public static void Disable() { MicService.SetDisabled(true); }
public static void OptInLegacy() {
    using(var key=Microsoft.Win32.Registry.CurrentUser.CreateSubKey(Settings)) key.SetValue(StartupKey,"x|y|z");
}
'@
$xmlTest=@'
namespace KhLink { public static class MicTaskTest {
    public static string Xml(string sid,string path) { return MicService.TaskXml(sid,path); }
} }
'@
if($share.Contains('Verb="runas"') -or $share.Contains('Software\khLink\Skydive')){throw 'fixture not isolated'}
Add-Type -ReferencedAssemblies $refs -TypeDefinition ($share+$xmlTest)
$trust=[KhLink.SkydiveTrust]
$checks=0
function Assert-Mic($ok,$name) { if(!$ok){throw $name}; $script:checks++; "PASS $name" }
$next="$scripts\SkydiveTrust.cs"
$screen=[Windows.Forms.Screen]::PrimaryScreen
$one='a'*64; $two='b'*64
try {
    Assert-Mic ($trust::OnDesktopStart($PSCommandPath) -eq 'off') 'nothing happens by default'
    $trust::OptInLegacy()
    Assert-Mic ($trust::OnDesktopStart($PSCommandPath) -eq 'revoked') 'older opt-in without a phone stays quiet'
    [void]$trust::Remember($one,$screen,$true,$true)
    Assert-Mic ($trust::OnDesktopStart($PSCommandPath) -eq 'changed' -and $trust::prompts -eq 0) 'older opt-in is offered the setup, never prompted'
    Assert-Mic ($trust::State($PSCommandPath) -eq 'missing') 'not installed'
    $trust::cancel=$true
    $cancelled=$false
    try{[void]$trust::Enable($PSCommandPath)}catch{$cancelled=$_.Exception.InnerException.NativeErrorCode -eq 1223}
    Assert-Mic ($cancelled -and $trust::State($PSCommandPath) -eq 'missing') 'cancelled prompt leaves it uninstalled'
    $trust::cancel=$false
    Assert-Mic ($trust::Enable($PSCommandPath) -and $trust::prompts -eq 2 -and $trust::State($PSCommandPath) -eq 'ready') 'one consent makes it ready'
    Assert-Mic ($trust::lastArgs -cmatch '^install S-1-5-[0-9-]+ [A-Za-z0-9+/=]{44}$') 'installer gets only the user and digest'
    Assert-Mic ($trust::OnDesktopStart($PSCommandPath) -eq 'off') 'older opt-in is cleared by the setup'
    [void]$trust::Remember($two,$screen,$true,$true)
    Assert-Mic ($trust::Enable($PSCommandPath) -and $trust::prompts -eq 2) 'second phone needs no consent'
    $trust::StopService()
    Assert-Mic ($trust::State($PSCommandPath) -eq 'stopped' -and $trust::Enable($PSCommandPath) -and
        $trust::prompts -eq 2 -and $trust::starts -eq 1) 'start again without consent'
    $trust::Disable()
    Assert-Mic ($trust::State($PSCommandPath) -eq 'off' -and $trust::Enable($PSCommandPath) -and
        $trust::prompts -eq 2 -and $trust::State($PSCommandPath) -eq 'ready') 'switch off and on without consent'
    Assert-Mic ($trust::State($next) -eq 'update') 'new helper build is noticed'
    $trust::Disable(); $trust::cancel=$true
    try{[void]$trust::Enable($next)}catch{}
    Assert-Mic ($trust::State($next) -eq 'off') 'cancelled update stays switched off'
    $trust::cancel=$false
    Assert-Mic ($trust::Enable($next) -and $trust::prompts -eq 4 -and $trust::State($next) -eq 'ready') 'update asks once'
    $trust::StopService()

    # Task Scheduler checks the definition without registering it.
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $scheduler=New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $xml=[KhLink.MicTaskTest]::Xml($sid,'C:\Program Files\khLink Skydive\0011223344556677\khLink-SkydiveMicStart.exe')
    $definition=$scheduler.NewTask(0); $definition.XmlText=$xml
    Assert-Mic ($definition.Principal.RunLevel -eq 1 -and $definition.Principal.LogonType -eq 3 -and
        $definition.Triggers.Count -eq 1 -and $definition.Triggers.Item(1).Type -eq 9 -and
        $definition.Triggers.Item(1).UserId -and $definition.Actions.Count -eq 1 -and !$definition.Actions.Item(1).Arguments) 'task: this user, at logon, one fixed program'
    [void]$scheduler.GetFolder('\').RegisterTask('khLink mic test',$xml,1,$null,$null,3)
    Assert-Mic $true 'task definition is valid'

    # 2. The elevated side, run here without elevation on synthetic grants.
    foreach($id in $one,$two) { if(!$trust::Load($id).Forget()) {throw 'cannot clear phones'} }
    $helper=Read-Source @('SkydiveMicHost.cs','SkydiveMic.cs','SkydiveTrust.cs','SkydiveAudio.cs')
    $helper=$helper.Replace('namespace KhLink','namespace KhMicTest').Replace('[STAThread] static int Main(','static int Main(')
    $helper=[regex]::Replace($helper,'(?m)^\[assembly:.*$','')
    $helper=Set-Part $helper 'static DirectorySecurity ProtectedFolder()' 'static void WriteProtected(' 'static DirectorySecurity ProtectedFolder() {return new DirectorySecurity();}
'
    $helper=Set-Part $helper 'static bool Schedule(' 'static void SignalRetire(' 'public static List<string> tasks=new List<string>();
static bool Schedule(string arguments) {tasks.Add(arguments); return true;}
'
    $helper=$helper.Replace('GetManifestResourceStream("launch.exe")','GetManifestResourceStream("launch.exe") ?? new MemoryStream(new byte[] {77,90})').Replace('Application.ExecutablePath','testExe').Replace('var stream=System','Stream stream=System')
    $helper+=@'
namespace KhMicTest {
    public static class T { public static void Go(string file) { SkydiveShare.Test(file); } }
    public sealed partial class SkydiveShare {
        static string testExe;
        static void Ok(bool pass,string name) {
            if(!pass) throw new Exception(name);
            Console.WriteLine("PASS "+name);
        }
        static bool Live(string id) {
            try { using(var e=EventWaitHandle.OpenExisting(@"Local\"+MicChannel(id))) return e.WaitOne(0); }
            catch(WaitHandleCannotBeOpenedException) { return false; }
        }
        static void Put(SkydiveTrust g) {
            using(var key=Microsoft.Win32.Registry.CurrentUser.CreateSubKey(@"SETTINGS\TrustedPhones"))
                key.SetValue(g.Identity,new JavaScriptSerializer().Serialize(g));
        }
        static void Drop(string identity) {
            using(var key=Microsoft.Win32.Registry.CurrentUser.CreateSubKey(@"SETTINGS\TrustedPhones")) key.DeleteValue(identity,false);
        }
        static SkydiveTrust New(char c,bool voice) {
            var g=new SkydiveTrust {Identity=new String(c,64),Id=Guid.NewGuid().ToString("D"),Monitor="primary",
                Control=true,Voice=voice,FollowPrimary=voice,Hardware="x",Created="now"};
            Put(g); return g;
        }
        sealed class Hang : IDisposable {
            public readonly NamedPipeServerStream far;
            public readonly NamedPipeClientStream near;
            public Hang() {
                var name="khlink-end-test-"+Guid.NewGuid().ToString("N");
                far=new NamedPipeServerStream(name,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous,128,128);
                near=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.Asynchronous);
                near.Connect(1000); far.WaitForConnection();
            }
            public void Say(params byte[] b) { far.Write(b,0,b.Length); }
            public void Dispose() { far.Dispose(); }
        }
        static void TestEnd() {
            string[] none={"",""};
            Ok(StopButton(new[] {"Expand voice input","Stop Skydive"},new[] {"Expand","Stop"},true)==1 &&
                StopButton(new[] {"停止 Skydive"},new[] {"Stop"},false)==0,"Stop is found by name or by its own id");
            Ok(StopButton(new[] {"Stop","Send"},new[] {"Stop","Send"},true)==-1 &&
                StopButton(new[] {"Stop Skydive","Stop Skydive"},none,true)==-1 &&
                StopButton(new[] {"Allow","Delete"},none,true)==-1,"unknown or ambiguous buttons are left alone");
            Ok(StopButton(new[] {"Mute microphone","Send"},none,true)==0 &&
                StopButton(new[] {"Mute microphone","Send"},none,false)==-1 &&
                StopButton(new[] {"Unmute microphone","Send"},none,true)==-1,"a live microphone is only ever switched off");
            long clock=0; int steps=0; bool result=true;
            Func<ShareEnd> make=()=>{ clock=0; steps=0; result=true; return new ShareEnd(()=>{steps++; return result;},()=>clock); };
            Action<ShareEnd> settle=e=>{ for(int i=0;i<10;i++) { Thread.Sleep(15); e.Tick(); } };
            using(var e=make()) using(var h=new Hang()) {
                e.Add(h.near); h.Say(0,2,0); settle(e);
                Ok(steps==0,"a running share is left alone");
                h.Say(1); settle(e);
                Ok(steps==1,"hanging up stops Skydive at once, one time");
            }
            using(var e=make()) using(var h=new Hang()) {
                e.Add(h.near); h.Say(0,1); settle(e); clock=60000; settle(e);
                Ok(steps==0,"a phone that only watched changes nothing");
            }
            using(var e=make()) using(var h=new Hang()) {
                e.Add(h.near); h.Say(2); settle(e); h.Dispose(); settle(e);
                clock=19000; settle(e);
                Ok(steps==0,"a broken line may come back");
                clock=20001; settle(e);
                Ok(steps==1,"and stops Skydive if it does not");
            }
            using(var e=make()) using(var h=new Hang()) using(var back=new Hang()) {
                e.Add(h.near); h.Say(2); settle(e); h.Dispose(); settle(e);
                e.Add(back.near); back.Say(0); clock=60000; settle(e);
                Ok(steps==0,"reconnecting keeps Skydive running");
                back.Say(1); settle(e);
                Ok(steps==1,"what the earlier share started is stopped with the next");
            }
            using(var e=make()) using(var h=new Hang()) {
                result=false;
                e.Add(h.near); h.Say(2,1); settle(e);
                string last=null;
                for(int i=0;i<40;i++) { clock+=500; last=e.Tick() ?? last; }
                Ok(steps>5 && steps<30 && last.Contains("手动"),"gives up after a while and says so");
            }
        }
        internal static void Test(string file) {
            testExe=file;
            string digest;
            using(var f=File.OpenRead(file)) digest=BinaryDigest(f);
            var phones=new List<MicPhone>();
            var a=New('c',true); var b=New('d',true); var viewer=New('e',false);
            var stray=new SkydiveTrust {Identity=new String('f',64),PhoneKey=a.Identity,ParentId=Guid.NewGuid().ToString("D"),
                Id=Guid.NewGuid().ToString("D"),Control=true,Voice=true,FollowPrimary=true};
            Put(stray);
            SyncPhones(phones,digest);
            Ok(Live(a.Id) && Live(b.Id),"one helper arms every voice phone");
            Ok(!Live(viewer.Id) && !Live(stray.Id),"view-only and orphaned grants get no channel");
            Ok(phones.All(p=>p.Serve()==null),"idle phones have nothing to do");
            // This process is not a real share, whatever pipe it offers.
            using(var fake=new NamedPipeServerStream(MicChannel(b.Id),PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous)) {
                Ok(phones.First(p=>p.Grant.Id==a.Id).Serve()==null,"a request reaches only its own phone");
                Ok(phones.First(p=>p.Grant.Id==b.Id).Serve()=="permission","a program that is not the share is refused");
            }
            Drop(b.Identity);
            Ok(!CurrentGrant(b),"revocation is checked on each request");
            SyncPhones(phones,digest);
            Ok(!Live(b.Id) && Live(a.Id) && phones.Count==1,"revoking one phone leaves the other");
            a.Voice=a.FollowPrimary=false; Put(a);
            SyncPhones(phones,digest);
            Ok(phones.Count==0,"withdrawn voice closes the channel");
            var again=New('d',true);
            using(var older=new EventWaitHandle(true,EventResetMode.ManualReset,@"Local\"+MicChannel(again.Id))) {
                SyncPhones(phones,digest);
                Ok(phones.Count==0,"an older helper keeps its phone until it leaves");
            }
            SyncPhones(phones,digest);
            Ok(phones.Count==1 && Live(again.Id),"then takes over by itself");
            foreach(var p in phones) p.Dispose();
            Ok(Serve()==8,"refuses to stay resident outside the program directory");
            if(Directory.Exists(MicService.Folder)) Directory.Delete(MicService.Folder,true);
            TestEnd();
            const string sid="S-1-5-21-1-2-3-1001";
            Ok(Install("AAAA"+digest.Substring(4),sid)==7 && !Directory.Exists(MicService.Folder),"a swapped file is refused before any change");
            Directory.CreateDirectory(Path.Combine(MicService.Folder,"0000000000000000"));
            Ok(Install(digest,sid)==0 && Install(digest,sid)==0,"install, and again over itself");
            var version=MicService.VersionFolder(digest);
            Ok(File.ReadAllBytes(Path.Combine(version,"khLink-SkydiveMic.exe")).SequenceEqual(File.ReadAllBytes(file)) &&
                File.Exists(Path.Combine(version,"khLink-SkydiveMicStart.exe")) && File.ReadAllText(MicService.Record(sid))==digest,"exact copy, launcher and record");
            Ok(Directory.GetDirectories(MicService.Folder).Length==1,"unused older copies are removed");
            Ok(tasks[0].StartsWith("/create /f /tn \"khLink Skydive Mic "+sid) && tasks[1].StartsWith("/run ") &&
                File.ReadAllText(Path.Combine(version,"task-"+sid+".xml")).Contains(version),"task points at the protected copy");
            Uninstall(sid);
            Ok(!Directory.Exists(MicService.Folder) && tasks.Last().StartsWith("/delete /f"),"uninstall removes everything");
        }
    }
}
'@.Replace('SETTINGS',$settings)
    $parameters=New-Object CodeDom.Compiler.CompilerParameters
    $parameters.CompilerOptions='/define:KHLINK_MIC'; $parameters.GenerateInMemory=$true
    $full=@('System.dll','System.Core.dll','System.Management.dll','System.Drawing.dll','System.Windows.Forms.dll','System.Web.Extensions.dll')+$refs[6..8]
    $parameters.ReferencedAssemblies.AddRange([string[]]$full)
    Add-Type -CompilerParameters $parameters -TypeDefinition $helper
    [KhMicTest.T]::Go("$scripts\SkydiveAudio.cs")
    if($checks -ne 16){throw "missing checks: $checks"}
} finally {
    $trust::StopService()
    if($settings -cmatch '^Software\\khLink\\SkyTest[0-9a-f]{32}$') {
        [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($settings,$false)
    }
    if($folder -match 'khlink-mic-test-[0-9a-f]{32}$' -and (Test-Path -LiteralPath $folder)) {Remove-Item -Recurse -LiteralPath $folder}
}
