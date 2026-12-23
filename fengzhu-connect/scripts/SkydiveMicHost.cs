// Compiled offline as a separate WinExe. No script engine, remote transport,
// desktop capture, arbitrary UI operation or application launcher in this host.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("khLink · Skydive 开麦助手")]
[assembly: System.Reflection.AssemblyDescription("khLink · 已授权手机可请求 Skydive 听音，手动重试不可用的会话")]
namespace KhLink {
    public sealed partial class SkydiveShare {
        [DllImport("kernel32")] static extern bool GetNamedPipeServerProcessId(
            Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out int pid);
        [DllImport("kernel32",CharSet=CharSet.Unicode)] static extern bool WaitNamedPipe(string name, uint timeout);
        static readonly string Scripts=Path.Combine(Environment.GetFolderPath(
            Environment.SpecialFolder.LocalApplicationData),"khLink","connector","scripts");
        static bool SamePath(string a,string b) {
            return String.Equals(a,b,StringComparison.OrdinalIgnoreCase);
        }
        static bool LocalShare(NamedPipeClientStream pipe, out Process share) {
            share=null;
            int pid;
            if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid) || pid<=0) return false;
            share=Process.GetProcessById(pid);
            if (share.SessionId!=Process.GetCurrentProcess().SessionId || !IsWindowVisible(share.MainWindowHandle) ||
                share.MainWindowTitle!="khLink  ·  Skydive" ||
                !SamePath(share.MainModule.FileName,Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe"))) return false;
            using (var info=new ManagementObject("Win32_Process.Handle='"+pid+"'")) {
                var args=(string)info["CommandLine"];
                if (args==null || !args.TrimEnd().TrimEnd('"').EndsWith(Path.Combine(Scripts,"skydive-share.ps1"),
                    StringComparison.OrdinalIgnoreCase)) return false;
                using(var parent=Process.GetProcessById(Convert.ToInt32(info["ParentProcessId"]))) {
                    return parent.SessionId==share.SessionId && parent.StartTime<=share.StartTime &&
                        SamePath(parent.MainModule.FileName,Path.GetFullPath(Path.Combine(Scripts,"..","node.exe")));
                }
            }
        }
        static bool CurrentGrant(SkydiveTrust saved) {
            var now=SkydiveTrust.Load(saved.Identity);
            return now!=null && now.Id==saved.Id && now.Control && now.Voice && now.SameScope(saved) && now.Bound();
        }
        static string CheckMic(SkydiveTrust saved,Func<bool> confirm,bool checkOnly) {
            if(!Unlocked() || !CurrentGrant(saved)) return "permission";
            var display=saved.ResolveScreen(Screen.AllScreens);
            if(display==null || !SkydiveAudio.DefaultInput()) return "route";
            var area=display.Bounds;
            var panel=MicPanel(ref area);
            if(panel.voicePid<=0 || VoiceStatus(panel.voicePid)!="input") return "inactive";
            return TryUnmute(area,panel,confirm,checkOnly,display.Bounds);
        }
        // The elevated side is an anonymous local client. It accepts a single
        // yes/no response, only after the real share has checked cancellation
        // again. It never supplies an impersonation token to the server.
        static string HandleMic(string name,SkydiveTrust saved) {
            using (var pipe=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.Asynchronous,
                TokenImpersonationLevel.Anonymous)) {
                pipe.Connect(200);
                Process share=null;
                try {
                    if(!LocalShare(pipe,out share)) return "permission";
                    var result=CheckMic(saved,delegate {
                        pipe.WriteByte(1);
                        var ack=new byte[1];
                        var read=pipe.ReadAsync(ack,0,1);
                        return read.Wait(750) && read.Result==1 && ack[0]==1 &&
                            !share.HasExited && IsWindowVisible(share.MainWindowHandle) &&
                            Unlocked() && CurrentGrant(saved);
                    },false);
                    pipe.WriteByte(result=="invoked" ? (byte)1 : result=="confirm" ? (byte)2 : (byte)0);
                    return result;
                } finally { if(share!=null) share.Dispose(); }
            }
        }
        // Separate versioned channel. The original listen exchange can
        // never consume a Retry offer, even with an older local connector.
        static void HandleRetry(string name,SkydiveTrust saved,RetryOffer offer,bool panelV2=false) {
            using (var pipe=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.Asynchronous,
                TokenImpersonationLevel.Anonymous)) {
                pipe.Connect(200);
                Process share=null;
                try {
                    if(!LocalShare(pipe,out share) || !Unlocked() || !CurrentGrant(saved)) return;
                    var display=saved.ResolveScreen(Screen.AllScreens);
                    if(display==null) return;
                    var token=new Guid(ReadRetryBytes(pipe,16));
                    var result=CheckRetry(offer,display.Bounds,token,delegate {
                        if(!SkydiveAudio.DefaultInput() || share.HasExited || !CurrentGrant(saved)) return false;
                        pipe.WriteByte(1);
                        return ReadRetryBytes(pipe,1)[0]==1 && !share.HasExited &&
                            IsWindowVisible(share.MainWindowHandle) && Unlocked() && CurrentGrant(saved);
                    },panelV2);
                    pipe.WriteByte(0);
                    pipe.Write(result.ToByteArray(),0,16);
                    if(panelV2 && token==Guid.Empty) pipe.WriteByte((byte)offer.quota);
                } finally { if(share!=null) share.Dispose(); }
            }
        }
        // One phone's grant. Its channel names, offers and checks are its own,
        // so one phone can never consume another phone's request.
        sealed class MicPhone : IDisposable {
            public readonly SkydiveTrust Grant;
            readonly string name;
            readonly RetryOffer retry=new RetryOffer(), panel=new RetryOffer();
            readonly List<EventWaitHandle> signals=new List<EventWaitHandle>();
            MicPhone(SkydiveTrust grant) { Grant=grant; name=MicChannel(grant.Id); }
            // An older per-phone helper keeps its phone until it has left.
            public static MicPhone Open(SkydiveTrust grant,string digest) {
                var phone=new MicPhone(grant);
                try {
                    bool created;
                    var armed=new EventWaitHandle(false,EventResetMode.ManualReset,@"Local\"+phone.name,out created);
                    phone.signals.Add(armed);
                    if(!created) { phone.Dispose(); return null; }
                    foreach(var signal in new[] {@"Local\"+phone.name+".RetryV1",@"Local\"+phone.name+".PanelV2",
                        @"Local\"+phone.name+MicCapability,BuildSignal(grant.Id,digest)})
                        phone.signals.Add(new EventWaitHandle(true,EventResetMode.ManualReset,signal));
                    armed.Set();
                    return phone;
                } catch { phone.Dispose(); throw; }
            }
            // Returns null if this phone has nothing waiting.
            public string Serve() {
                if(WaitNamedPipe(@"\\.\pipe\"+name,1)) return HandleMic(name,Grant);
                if(WaitNamedPipe(@"\\.\pipe\"+name+".PanelV2",1)) HandleRetry(name+".PanelV2",Grant,panel,true);
                else if(WaitNamedPipe(@"\\.\pipe\"+name+".RetryV1",1)) HandleRetry(name+".RetryV1",Grant,retry);
                return null;
            }
            public void Dispose() {
                foreach(var signal in signals) {
                    try { signal.Reset(); } catch(ObjectDisposedException) {}
                    signal.Dispose();
                }
                signals.Clear();
            }
        }
        // Which visible button ends what the phone started. Stop ends a task and
        // its listening. Without one, only a live microphone is switched off.
        // An unknown or ambiguous window is never touched.
        internal static int StopButton(string[] names,string[] ids,bool listening) {
            var stop=Enumerable.Range(0,names.Length).Where(i=>(names[i]??"").Trim().Equals("Stop Skydive",
                StringComparison.OrdinalIgnoreCase) || ids[i]=="Stop" &&
                (names[i]??"").IndexOf("Skydive",StringComparison.OrdinalIgnoreCase)>=0).ToArray();
            if(stop.Length>0) return stop.Length==1 ? stop[0] : -1;
            if(!listening) return -1;
            var mute=Enumerable.Range(0,names.Length).Where(i=>{
                switch((names[i]??"").Trim().ToLowerInvariant()) {
                    case "mute microphone": case "stop voice": case "麦克风静音": case "将麦克风静音": case "停止语音": return true;
                    default: return false;
                }
            }).ToArray();
            return mute.Length==1 ? mute[0] : -1;
        }
        // One step. Returns true once nothing is listening and no Stop is left.
        static bool StopStep() {
            bool quiet=true;
            int session;
            using(var self=Process.GetCurrentProcess()) session=self.SessionId;
            foreach(var app in Process.GetProcessesByName("Skydive")) using(app) {
                if(app.SessionId!=session || !SkydiveProcess(app.Id)) continue;
                bool listening=VoiceStatus(app.Id)=="ready";
                var roots=SkydiveRoots(app.Id);
                if(roots==null) { quiet=false; continue; }
                var buttons=new List<AutomationElement>();
                foreach(var root in roots) foreach(AutomationElement el in root.FindAll(TreeScope.Descendants,
                    new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button))) {
                    var p=el.Current;
                    if(p.ProcessId==app.Id && !p.IsOffscreen && p.IsEnabled) buttons.Add(el);
                }
                int at=StopButton(buttons.Select(b=>b.Current.Name).ToArray(),
                    buttons.Select(b=>b.Current.AutomationId).ToArray(),listening);
                if(listening || at>=0) quiet=false;
                if(at>=0) ((InvokePattern)buttons[at].GetCurrentPattern(InvokePattern.Pattern)).Invoke();
            }
            return quiet;
        }
        // Follows running shares and stops Skydive after one that used it. A
        // phone that hung up is final. A line that only broke may come back.
        internal sealed class ShareEnd : IDisposable {
            const int Grace=20000, Give=15000;
            sealed class Line {
                public Stream pipe;
                public readonly byte[] b=new byte[1];
                public System.Threading.Tasks.Task<int> read;
                public bool used;
            }
            readonly List<Line> lines=new List<Line>();
            readonly Func<bool> step;
            readonly Func<long> now;
            long stopAt=-1, stepAt;
            public ShareEnd(Func<bool> step,Func<long> now) { this.step=step; this.now=now; }
            public void Add(Stream pipe) {
                // Back in time. What the earlier share started still counts.
                var line=new Line { pipe=pipe,used=stopAt>=0 };
                stopAt=-1;
                line.read=pipe.ReadAsync(line.b,0,1);
                lines.Add(line);
            }
            // Returns a status text when something changed.
            public string Tick() {
                foreach(var line in lines.ToArray()) {
                    bool ended=false, gone=false;
                    while(!ended && !gone && line.read.IsCompleted) {
                        if(line.read.IsFaulted) { var ignored=line.read.Exception; gone=true; }
                        else if(line.read.IsCanceled || line.read.Result!=1) gone=true;
                        else if(line.b[0]==1) ended=true;
                        else {
                            line.used|=line.b[0]==2;
                            try { line.read=line.pipe.ReadAsync(line.b,0,1); } catch { gone=true; }
                        }
                    }
                    if(!ended && !gone) continue;
                    lines.Remove(line);
                    line.pipe.Dispose();
                    if(line.used) stepAt=stopAt=now()+(ended ? 0 : Grace);
                }
                if(stopAt<0 || lines.Count>0 || now()<stepAt) return null;
                bool done=false;
                try { done=step(); } catch(ElementNotAvailableException) {} catch(COMException) {} catch(InvalidOperationException) {}
                if(done) { stopAt=-1; return "手机已断开，Skydive 已停止"; }
                if(now()-stopAt>=Give) { stopAt=-1; return "手机已断开，请手动停止 Skydive"; }
                stepAt=now()+800;
                return null;
            }
            public void Dispose() { foreach(var line in lines) line.pipe.Dispose(); lines.Clear(); }
        }
        static void WatchShare(MicPhone phone,ShareEnd end) {
            var name=MicChannel(phone.Grant.Id)+".EndV1";
            if(!WaitNamedPipe(@"\\.\pipe\"+name,1)) return;
            var pipe=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.Asynchronous,
                TokenImpersonationLevel.Anonymous);
            Process share=null;
            try {
                pipe.Connect(200);
                if(LocalShare(pipe,out share) && CurrentGrant(phone.Grant)) { end.Add(pipe); pipe=null; }
            } finally {
                if(share!=null) share.Dispose();
                if(pipe!=null) pipe.Dispose();
            }
        }
        // Follow the local list of phones. A revoked or changed grant loses
        // its channel here, and every request checks the grant again.
        static void SyncPhones(List<MicPhone> phones,string digest) {
            var grants=SkydiveTrust.VoiceGrants();
            foreach(var gone in phones.Where(p=>!grants.Any(g=>g.Id==p.Grant.Id && g.SameScope(p.Grant))).ToArray()) {
                phones.Remove(gone);
                gone.Dispose();
            }
            foreach(var grant in grants) {
                if(phones.Any(p=>p.Grant.Id==grant.Id)) continue;
                var phone=MicPhone.Open(grant,digest);
                if(phone!=null) phones.Add(phone);
            }
        }
        static Icon TrayIcon() {
            using(var stream=System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream("tray.ico"))
                return stream==null ? (Icon)SystemIcons.Application.Clone() : new Icon(stream,SystemInformation.SmallIconSize);
        }
        static int Serve() {
            // Only the copy in the protected program directory may stay
            // elevated. Everything under the user profile can be replaced.
            if(!SamePath(Path.GetDirectoryName(Path.GetDirectoryName(Application.ExecutablePath)),MicService.Folder)) return 8;
            if(MicService.Disabled() || !File.Exists(Path.Combine(Scripts,"skydive-share.ps1"))) return 0;
            string digest;
            using(var file=File.OpenRead(Application.ExecutablePath)) digest=BinaryDigest(file);
            bool created;
            using(var ready=new EventWaitHandle(false,EventResetMode.ManualReset,MicService.Signal(),out created))
            using(var build=new EventWaitHandle(false,EventResetMode.ManualReset,MicService.Signal(digest)))
            using(var retire=new EventWaitHandle(false,EventResetMode.ManualReset,MicService.Retire()))
            using(var icon=TrayIcon())
            using(var menu=new ContextMenuStrip { ShowImageMargin=false,Font=new Font("Microsoft YaHei UI",9f) })
            using(var tray=new NotifyIcon { Icon=icon,Text="khLink · Skydive 开麦助手",ContextMenuStrip=menu })
            using(var timer=new System.Windows.Forms.Timer { Interval=400 }) {
                // A second start for this logon has nothing to do.
                if(!created) return 0;
                var phones=new List<MicPhone>();
                var clock=Stopwatch.StartNew();
                var end=new ShareEnd(StopStep,()=>clock.ElapsedMilliseconds);
                var listed=menu.Items.Add("尚无已授权传音的手机");
                listed.Enabled=false;
                var status=menu.Items.Add("等待手机连接");
                status.Enabled=false;
                menu.Items.Add(new ToolStripSeparator());
                menu.Items.Add("退出开麦助手（下次登录自动运行）",null,delegate {Application.Exit();});
                tray.Visible=true;
                timer.Tick+=delegate {
                    timer.Stop();
                    try {
                        if(retire.WaitOne(0) || MicService.Disabled()) {Application.Exit(); return;}
                        SyncPhones(phones,digest);
                        listed.Text=phones.Count==0 ? "尚无已授权传音的手机" : "已授权手机  "+
                            String.Join("、",phones.Select(p=>p.Grant.Phone.Substring(0,8)).Distinct());
                        foreach(var phone in phones) {
                            try { WatchShare(phone,end); } catch(IOException) {} catch(TimeoutException) {}
                        }
                        // Also behind the lock screen, where a share just ended.
                        var over=end.Tick();
                        if(over!=null) { status.Text=over; tray.Text="khLink · Skydive 开麦助手 · "+over; }
                        if(!Unlocked()) return;
                        foreach(var phone in phones.ToArray()) {
                            string result;
                            try { result=phone.Serve(); }
                            catch { status.Text="未能确认开麦状态"; continue; }
                            if(result==null) continue;
                            status.Text=result=="invoked" ? "已请求开启听音" :
                                result=="confirm" ? "请在 Skydive 中确认" : result=="permission" ? "未通过授权检查" :
                                result=="route" ? "请检查屏幕和默认输入" : result=="inactive" ? "等待空闲小窗" : "未识别到可用的开麦按钮";
                            tray.Text="khLink · Skydive 开麦助手 · "+status.Text;
                        }
                    } catch { status.Text="暂时无法读取手机授权"; }
                    finally {timer.Start();}
                };
                SyncPhones(phones,digest);
                build.Set();
                ready.Set();
                timer.Start();
                Application.Run();
                ready.Reset();
                end.Dispose();
                foreach(var phone in phones) phone.Dispose();
                tray.Visible=false;
            }
            return 0;
        }
        static DirectorySecurity ProtectedFolder() {
            var acl=new DirectorySecurity();
            var admins=new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid,null);
            var inherit=InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit;
            acl.SetAccessRuleProtection(true,false);
            acl.SetOwner(admins);
            foreach(var full in new[] {admins,new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null)})
                acl.AddAccessRule(new FileSystemAccessRule(full,FileSystemRights.FullControl,inherit,
                    PropagationFlags.None,AccessControlType.Allow));
            acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid,null),
                FileSystemRights.ReadAndExecute,inherit,PropagationFlags.None,AccessControlType.Allow));
            return acl;
        }
        static void WriteProtected(string path,byte[] data) {
            if(File.Exists(path)) {
                if(File.ReadAllBytes(path).SequenceEqual(data)) return;
                File.Delete(path);
            }
            using(var file=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None)) file.Write(data,0,data.Length);
        }
        static bool Schedule(string arguments) {
            using(var p=Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"schtasks.exe"),arguments) {
                UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Environment.SystemDirectory })) {
                return p.WaitForExit(15000) && p.ExitCode==0;
            }
        }
        static void SignalRetire(string name) {
            try { using(var retire=EventWaitHandle.OpenExisting(name)) retire.Set(); }
            catch(WaitHandleCannotBeOpenedException) {}
        }
        static bool Gone(string name) {
            for(int i=0;i<120;i++) {
                try { using(var old=EventWaitHandle.OpenExisting(name)) {} }
                catch(WaitHandleCannotBeOpenedException) { return true; }
                Thread.Sleep(50);
            }
            return false;
        }
        // Copies nobody's record refers to. One in use stays for the next run.
        static void Prune() {
            var keep=Directory.GetFiles(MicService.Folder,"*.txt").Select(f=>
                MicService.VersionFolder(File.ReadAllText(f).Trim())).ToArray();
            foreach(var folder in Directory.GetDirectories(MicService.Folder)) {
                if(keep.Any(k=>SamePath(k,folder))) continue;
                try { Directory.Delete(folder,true); } catch(IOException) {} catch(UnauthorizedAccessException) {}
            }
        }
        // Runs once, from the local manager, after the Windows confirmation.
        // The digest argument was read through a handle the manager still
        // holds, so a file swapped during the prompt is refused here.
        static int Install(string expected,string user) {
            byte[] self;
            using(var file=new FileStream(Application.ExecutablePath,FileMode.Open,FileAccess.Read,FileShare.Read)) {
                if(BinaryDigest(file)!=expected) return 7;
                file.Position=0;
                self=new byte[file.Length];
                for(int at=0,n;at<self.Length;at+=n)
                    if((n=file.Read(self,at,self.Length-at))<=0) return 7;
            }
            byte[] launcher;
            using(var stream=System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream("launch.exe"))
            using(var copy=new MemoryStream()) { stream.CopyTo(copy); launcher=copy.ToArray(); }
            Directory.CreateDirectory(MicService.Folder,ProtectedFolder());
            if((File.GetAttributes(MicService.Folder)&FileAttributes.ReparsePoint)!=0) return 9;
            Directory.SetAccessControl(MicService.Folder,ProtectedFolder());
            var version=MicService.VersionFolder(expected);
            Directory.CreateDirectory(version);
            WriteProtected(Path.Combine(version,"khLink-SkydiveMic.exe"),self);
            WriteProtected(Path.Combine(version,"khLink-SkydiveMicStart.exe"),launcher);
            var xml=Path.Combine(version,"task-"+user+".xml");
            WriteProtected(xml,Encoding.Unicode.GetPreamble().Concat(Encoding.Unicode.GetBytes(
                MicService.TaskXml(user,Path.Combine(version,"khLink-SkydiveMicStart.exe")))).ToArray());
            // The running helper leaves only once its replacement is in place.
            if(!Schedule("/create /f /tn \""+MicService.TaskName(user)+"\" /xml \""+xml+"\"")) return 10;
            WriteProtected(MicService.Record(user),Encoding.ASCII.GetBytes(expected));
            SignalRetire(MicService.Retire());
            foreach(var grant in SkydiveTrust.VoiceGrants()) SignalRetire(RetireSignal(grant.Id));
            if(!Gone(MicService.Signal())) return 6;
            foreach(var grant in SkydiveTrust.VoiceGrants()) if(!Gone(@"Local\"+MicChannel(grant.Id))) return 6;
            Prune();
            return Schedule("/run /tn \""+MicService.TaskName(user)+"\"") ? 0 : 11;
        }
        static int Uninstall(string user) {
            Schedule("/delete /f /tn \""+MicService.TaskName(user)+"\"");
            SignalRetire(MicService.Retire());
            Gone(MicService.Signal());
            if(!Directory.Exists(MicService.Folder)) return 0;
            File.Delete(MicService.Record(user));
            // The launcher ends just after the helper it waits for.
            Thread.Sleep(300);
            Prune();
            if(!Directory.EnumerateFileSystemEntries(MicService.Folder).Any()) Directory.Delete(MicService.Folder);
            return 0;
        }
        [STAThread] static int Main(string[] args) {
            if(args.Length==0) return 2;
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            string sid;
            using(var user=WindowsIdentity.GetCurrent()) {
                if (!new WindowsPrincipal(user).IsInRole(WindowsBuiltInRole.Administrator)) return 3;
                sid=user.User.Value;
            }
            try {
                if(args[0]=="serve" && args.Length==1) return Serve();
                // Another account's administrator password must not install a
                // helper that would then run for that account instead.
                if(args.Length<2 || args[1]!=sid) return 4;
                if(args[0]=="install" && args.Length==3) return Install(args[2],sid);
                if(args[0]=="uninstall" && args.Length==2) return Uninstall(sid);
            } catch { return 1; }
            return 2;
        }
    }
}
