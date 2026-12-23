# Exercise the real share side of the local handshake with a random grant
# and a non-elevated test peer. Never invoke a control, read a frame or record.
$ErrorActionPreference='Stop'
$scripts=Resolve-Path "$PSScriptRoot\..\..\scripts"
$wpf=Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'WPF'
$refs=@('System','System.Core','System.Drawing','System.Windows.Forms','System.Web.Extensions',
    "$wpf\UIAutomationClient.dll","$wpf\UIAutomationTypes.dll","$wpf\WindowsBase.dll")
$parts='SkydiveShare.cs','SkydiveMic.cs','SkydiveTrust.cs','SkydivePanel.cs','SkydiveAudio.cs'
$source=($parts|ForEach-Object {Get-Content -Raw -Encoding UTF8 -LiteralPath "$scripts\$_"}) -join [Environment]::NewLine
if ($source -match 'AutomationElement\.RootElement\.FindAll') {throw 'do not enumerate desktop UIA providers'}
$settings='Software\khLink\SkyTest'+[guid]::NewGuid().ToString('N')
$source=$source.Replace('Software\khLink\Skydive',$settings)
if($source.Contains('Software\khLink\Skydive')){throw 'fixture not isolated'}
$source=$source.Replace('VoiceStatus(panelPid)!="input"','fixtureBusy').Replace('((InvokePattern)pattern).Invoke();','if (pattern!=null) throw new Exception("unexpected invoke");')
$source=$source.Replace('VoiceStatus(panelPid)=="input"','!fixtureBusy').Replace('fresh.button.Invoke();','if (fresh.button!=null) throw new Exception("unexpected retry");')
$source=$source.Replace('HigherIntegrity(panel.voicePid)','(panel.voicePid==123456)')
$source=$source.Replace('SkydiveAudio.DefaultInput()','fixtureInput()')
$source=$source.Replace('TryUnmute(area,panel,delegate','FixtureUnmute(area,panel,delegate')
$source+=@'
namespace KhLink {
  public sealed partial class SkydiveShare {
    bool fixtureBusy;
    // Stands in for an input method status bar inside the Skydive process.
    sealed class ImeBar : Form {
      readonly bool ime;
      public ImeBar(bool ime) { this.ime=ime; ShowInTaskbar=false; StartPosition=FormStartPosition.Manual;
        FormBorderStyle=FormBorderStyle.None; Bounds=new Rectangle(0,0,40,20); }
      protected override bool ShowWithoutActivation { get { return true; } }
      protected override CreateParams CreateParams { get { var p=base.CreateParams; if(ime) p.ClassStyle|=0x10000; return p; } }
    }
    void CheckInputMethodRoots() {
      int pid=Process.GetCurrentProcess().Id;
      using(var bar=new ImeBar(true)) using(var other=new ImeBar(false)) {
        bar.Show(); other.Show();
        IntPtr ime=bar.Handle, plain=other.Handle;
        if(!IsWindowVisible(ime) || !InputMethodWindow(ime) || InputMethodWindow(plain)) throw new Exception("input method class not recognised");
        var check=System.Threading.Tasks.Task.Run(delegate {
          var roots=SkydiveRoots(pid);
          if(roots==null) return false;
          var handles=roots.Select(r=>new IntPtr(r.Current.NativeWindowHandle)).ToArray();
          return !handles.Contains(ime) && handles.Contains(plain);
        });
        var timer=Stopwatch.StartNew();
        while(!check.IsCompleted && timer.ElapsedMilliseconds<5000) { Application.DoEvents(); Thread.Sleep(10); }
        if(!check.IsCompleted || !check.Result) throw new Exception("input method window must be skipped, others kept");
      }
      Console.WriteLine("PASS input method windows skipped, unknown windows kept");
    }
    void CheckNativeRoots() {
      CheckInputMethodRoots();
      int pid=Process.GetCurrentProcess().Id;
      IntPtr target=Handle;
      var check=System.Threading.Tasks.Task.Run(delegate {
        var roots=SkydiveRoots(pid);
        return roots!=null && roots.Count>0 && roots.All(r=>r.Current.ProcessId==pid) &&
          roots.Any(r=>new IntPtr(r.Current.NativeWindowHandle)==target) &&
          SkydiveRoots(0)==null && SkydiveRoots(Int32.MaxValue).Count==0;
      });
      var timer=Stopwatch.StartNew();
      while(!check.IsCompleted && timer.ElapsedMilliseconds<5000) {
        Application.DoEvents(); Thread.Sleep(10);
      }
      if(!check.IsCompleted || !check.Result) throw new Exception("unexpected automation root");
      Console.WriteLine("PASS native roots: scoped to test process, "+timer.ElapsedMilliseconds+" ms");
    }
    static bool fixtureInput() {return true;}
    int localProbes;
    string FixtureUnmute(Rectangle bounds,PanelState panel,Func<bool> confirm,bool checkOnly,Rectangle shared) {
      localProbes++;
      return "confirm";
    }
    void CheckFastListen(string name) {
      var elevated=new PanelState {present=true,voicePid=123456,window=new IntPtr(1)};
      last=life.ElapsedMilliseconds;
      listenRequested=true;
      StartListening(elevated,"input");
      if(localProbes!=0 || listen!="restricted" || listenRequested || micRequest!=null)
        throw new Exception("elevated overlay must skip local UIA even without helper");
      using(var armed=new EventWaitHandle(true,EventResetMode.ManualReset,@"Local\"+name)){
        listenRequested=true;
        StartListening(elevated,"input");
        if(localProbes!=0 || micRequest==null || !listenRequested || invokedMic)
          throw new Exception("must offer only the existing local helper an asynchronous request");
        CancelMicRequest();
        elevated.voicePid=123457;
        StartListening(elevated,"input");
        if(localProbes!=1 || listen!="confirm" || micRequest!=null || listenRequested)
          throw new Exception("normal overlay must retain local inspection and confirmation");
      }
      listenUntil=0; listen=null;
      Console.WriteLine("PASS elevated first frame: no local UIA, no self-elevation, normal panel still checked");
    }
    void CheckRetryHandshake(string name) {
      var token=Guid.NewGuid();
      panelPid=1;
      bool panel=name.EndsWith(".PanelV2");
      foreach(var mode in panel ? new[]{"probe","accept","invalid-receipt"} : new[]{"probe","probe-slow","accept","accept-slow","busy","stale","listen","stream","disconnected","probe-ack","invalid-receipt"}) {
        last=frameAt=life.ElapsedMilliseconds;
        retryAcknowledged=false;
        fixtureBusy=mode=="busy"; listenRequested=mode=="listen"; transmitting=mode=="stream";
        var request=mode.StartsWith("probe") ? Guid.Empty : token;
        var peer=System.Threading.Tasks.Task.Run(delegate {
          using(var client=new System.IO.Pipes.NamedPipeClientStream(".",name,System.IO.Pipes.PipeDirection.InOut,
              System.IO.Pipes.PipeOptions.Asynchronous,System.Security.Principal.TokenImpersonationLevel.Anonymous)){
            client.Connect(1500);
            if(new Guid(ReadRetryBytes(client,16))!=request)throw new Exception("wrong request");
            if(mode=="disconnected")return;
            if(mode=="probe-slow")Thread.Sleep(1650);
            if(mode=="accept-slow")Thread.Sleep(2650);
            if(mode=="stale")Thread.Sleep(4450);
            if(mode!="probe" && mode!="probe-slow" && mode!="invalid-receipt") {
              client.WriteByte(1);
              if(!mode.StartsWith("accept")) {
                try { if(client.ReadByte()!=-1)throw new Exception("unexpected permission "+mode); }
                catch(IOException) {}
                return;
              }
              if(ReadRetryBytes(client,1)[0]!=1)throw new Exception("no retry ack");
              if(mode=="accept-slow")Thread.Sleep(1900);
            }
            if(mode=="invalid-receipt") {
              // The other end rejects byte zero immediately without an ACK.
              // Send the malformed receipt in a single write so its tail
              // cannot race the expected close of the server pipe.
              client.Write((new byte[]{0}).Concat(token.ToByteArray()).ToArray(),0,17);
              return;
            }
            client.WriteByte(0);
            client.Write(token.ToByteArray(),0,16);
            if(panel && request==Guid.Empty)client.WriteByte(50);
          }
        });
        Guid result;
        var sample=new PanelOffer();
        try { result=RemoteRetry(name,request,Stopwatch.StartNew(),sample); }
        catch(IOException){if(mode!="disconnected" && mode!="stale")throw; result=Guid.Empty;}
        try { if(!peer.Wait(2500))throw new Exception("retry peer timeout"); }
        catch(AggregateException ex){ if(mode!="stale" || !(ex.InnerException is IOException))throw; }
        if(retryAcknowledged!=mode.StartsWith("accept"))throw new Exception("bad ack "+mode);
        if(result!=((mode=="probe" || mode=="probe-slow" || mode.StartsWith("accept")) ? token : Guid.Empty))throw new Exception("bad retry "+mode);
        if(sample.quota != (panel && mode=="probe" ? 50 : 0))throw new Exception("wrong quota");
        Console.WriteLine((panel ? "PASS paused: " : "PASS local retry: ")+mode);
      }
      panelPid=0;
    }
    static void PumpUntil(Func<bool> done) {
      var start=Stopwatch.StartNew();
      while(!done()) {
        if(start.ElapsedMilliseconds>2500) throw new Exception("handshake stalled");
        Application.DoEvents(); Thread.Sleep(10);
      }
    }
    // The line that tells the local helper when a share is over.
    static void CheckEndLine() {
      foreach(var mode in new[]{"watched","used","lost"}) {
        var key=Guid.NewGuid().ToString("N")+Guid.NewGuid().ToString("N");
        var grant=SkydiveTrust.Remember(key,Screen.PrimaryScreen,true,true);
        try {
          using(var f=new SkydiveShare("012345",key)) {
            f.Opacity=0; f.ShowInTaskbar=false;
            f.ResumeTrusted("012345"); f.Show();
            f.KeepEndLink();
            using(var peer=new System.IO.Pipes.NamedPipeClientStream(".",MicChannel(grant.Id)+".EndV1",
                System.IO.Pipes.PipeDirection.InOut,System.IO.Pipes.PipeOptions.Asynchronous,
                System.Security.Principal.TokenImpersonationLevel.Anonymous)) {
              peer.Connect(800);
              PumpUntil(delegate{return f.endWrite.IsCompleted;});
              if(mode!="watched") f.usedSkydive=true;
              f.KeepEndLink();
              var b=new byte[8]; var got=new List<byte>();
              if(peer.Read(b,0,1)!=1) throw new Exception("no heartbeat");
              got.Add(b[0]);
              if(mode=="lost") f.Close();
              else f.cancel.PerformClick();
              int n;
              while((n=peer.Read(b,0,8))>0) got.AddRange(b.Take(n));
              var want=mode=="watched" ? "0,1" : mode=="used" ? "2,2,1" : "2,2";
              if(String.Join(",",got)!=want) throw new Exception("end line "+mode+": "+String.Join(",",got));
              Console.WriteLine("PASS end line: "+mode);
            }
          }
        } finally { grant.Forget(); }
      }
    }
    public static void CheckHandshake() {
      CheckEndLine();
      var soft=new byte[1920]; soft[10]=200;
      var word=new byte[1920]; word[1000]=0; word[1001]=0xf0;
      if(!SkydiveAudio.Quiet(soft) || SkydiveAudio.Quiet(word)) throw new Exception("pause detection");
      Console.WriteLine("PASS only a pause may shorten a late queue");
      var home=new Rectangle(0,0,1920,1080);
      if(PointerTo(home,new Point(5,5))!=null || PointerTo(Rectangle.Empty,new Point(5,5))!=null ||
          PointerTo(home,new Point(-300,40))!=new Point(960,540)) throw new Exception("pointer");
      Console.WriteLine("PASS pointer only comes over from another display");
      var key=Guid.NewGuid().ToString("N")+Guid.NewGuid().ToString("N");
      var grant=SkydiveTrust.Remember(key,Screen.PrimaryScreen,true,true);
      if(grant==null)throw new Exception("cannot store fixture");
      try {
        var name=MicChannel(grant.Id);
        using(var f=new SkydiveShare("012345",key)) {
          f.Opacity=0; f.ShowInTaskbar=false;
          f.ResumeTrusted("012345"); f.Show();
          f.CheckNativeRoots();
          if(f.AskLocalMic())throw new Exception("started without local opt-in");
          f.CheckFastListen(name);
          using(var other=new EventWaitHandle(true,EventResetMode.ManualReset,@"Local\"+MicChannel(Guid.NewGuid().ToString("D")))){
            f.listen="restricted";
            f.CheckHelper();
            if(!f.helperMissing || f.AskLocalMic()) throw new Exception("wrong phone accepted");
            f.Expand(true);
            if(!f.micSettings.Visible || f.micSettings.Bounds.IntersectsWith(f.mic.Bounds) ||
                !f.ClientRectangle.Contains(f.micSettings.Bounds)) throw new Exception("helper button layout");
            var manager=ManagerStartInfo(grant.Id);
            if(manager.UseShellExecute || manager.Verb!="" || !manager.Arguments.EndsWith("-ManageTrust -SelectedGrant "+grant.Id))
                throw new Exception("wrong grant or privileged launch");
            f.Expand(false);
            if(f.micSettings.Visible) throw new Exception("helper visible in compact mode");
            using(var own=new EventWaitHandle(true,EventResetMode.ManualReset,@"Local\"+name)){
              f.CheckHelper();
              if(f.helperMissing || f.listen!=null || f.invokedMic || f.listenRequested || f.micRequest!=null)
                throw new Exception("helper arrival must clear hint without opening mic");
            }
            f.listen="route"; f.CheckHelper();
            if(f.helperMissing || f.listen!="route") throw new Exception("overwrote route failure");
            f.listen=null;
            Console.WriteLine("PASS second phone: separate helper, local-only settings, no automatic replay");
          }
          f.CheckRetryHandshake(name+".RetryV1");
          f.CheckRetryHandshake(name+".PanelV2");
          using(var armed=new EventWaitHandle(true,EventResetMode.ManualReset,@"Local\"+name)){
            foreach(var mode in new[]{"accept","cancel","busy","expired","stale","confirm","mute","disconnect","revoke"}) {
              f.last=f.life.ElapsedMilliseconds; f.listenUntil=f.last+8000;
              f.listenRequested=true; f.invokedMic=false; f.listen="starting";
              f.fixtureBusy=mode=="busy"; f.mic.Checked=true;
              if(!f.AskLocalMic())throw new Exception("cannot offer "+mode);
              using(var peer=new System.IO.Pipes.NamedPipeClientStream(".",name,System.IO.Pipes.PipeDirection.InOut,
                  System.IO.Pipes.PipeOptions.Asynchronous,System.Security.Principal.TokenImpersonationLevel.Anonymous)){
                peer.Connect(800);
                if(mode=="stale") f.last-=3000;
                if(mode=="expired") f.listenUntil=f.life.ElapsedMilliseconds;
                if(mode=="revoke")grant.Forget();
                peer.WriteByte((byte)(mode=="confirm" ? 2 : 1));
                if(mode=="mute") f.mic.Checked=false;
                if(mode=="cancel") f.Apply("cancelListen",null);
                var allowed=mode=="accept" || mode=="disconnect";
                if(allowed) {
                  var ack=new byte[1]; var task=peer.ReadAsync(ack,0,1);
                  PumpUntil(delegate{return task.IsCompleted;});
                  if(task.Result!=1 || ack[0]!=1) throw new Exception("no receipt");
                  if(mode=="disconnect") peer.Close(); else peer.WriteByte(1);
                }
                PumpUntil(delegate{return f.micRequest==null;});
                if(f.invokedMic!=allowed)throw new Exception("incorrect gate in "+mode);
                if(mode=="disconnect" && (f.listen!="manual" || f.listenRequested))throw new Exception("missing receipt treated as success");
                if(mode=="confirm" && f.listen!="confirm")throw new Exception("lost prompt");
                Console.WriteLine("PASS local mic: "+mode);
              }
            }
          }
          f.Close();
        }
      }finally{if(grant.Current())grant.Forget();}
    }
  }
}
'@
try {
    Add-Type -ReferencedAssemblies $refs -TypeDefinition $source
    [KhLink.SkydiveShare]::CheckHandshake()
} finally {
    if($settings -cmatch '^Software\\khLink\\SkyTest[0-9a-f]{32}$') {
        [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($settings,$false)
    }
}
