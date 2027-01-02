using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

namespace KhLink {
    // Each sharing session gets a new process and a visible local stop control.
    public sealed partial class SkydiveShare : Form {
        [ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] class ActivationManager {}
        [ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IActivate {
            void ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id,
                [MarshalAs(UnmanagedType.LPWStr)] string args, uint flags, out uint pid);
        }

        const long ConsentMs=60000;
        readonly Stopwatch life = Stopwatch.StartNew();
        readonly Screen[] displays = Screen.AllScreens;
        readonly SkySwitch enable = new SkySwitch { Text = "允许操作 Skydive（可能开启听音）" };
        readonly SkySwitch mic = new SkySwitch { Text = "允许将手机语音传给 Skydive" };
        readonly SkySwitch remember = new SkySwitch();
        readonly SkySwitch keepScreens = new SkySwitch { Text="同时保留这台手机之前的屏幕授权", Visible=false };
        string priorGrant;
        readonly SkyButton forget = new SkyButton { Text = "撤销并断开", Visible=false };
        readonly string identity;
        readonly SkydiveTrust[] consentProfiles;
        bool consentChanged;
        SkydiveTrust trust;
        bool checkedTrust;
        readonly Label route = new Label();
        readonly SkyButton allow = new SkyButton { Text = "允许共享" };
        readonly SkyButton cancel = new SkyButton { Text = "拒绝" };
        readonly Label info = new Label();
        readonly TextBox draft = new TextBox { Multiline = true, ReadOnly = true, Visible = false };
        readonly System.Windows.Forms.Timer watchdog = new System.Windows.Forms.Timer { Interval = 400 };
        long last, frameAt;
        Rectangle bounds;
        string monitor;
        bool granted, control;
        volatile bool voiceAllowed, transmitting;
        volatile int panelPid;
        bool listenRequested, invokedMic, helperMissing;
        System.IO.Pipes.NamedPipeServerStream micRequest;
        // The local helper stops Skydive once a share that used it is over.
        System.IO.Pipes.NamedPipeServerStream endLink;
        System.Threading.Tasks.Task endWrite;
        long endAt;
        volatile bool ended, usedSkydive;
        long listenUntil;
        string listen;
        Target previous;
        string targetToken;
        string filled;
        string filledId;

        bool Valid() {
            long ms = life.ElapsedMilliseconds;
            return !IsDisposed && (granted || ms < ConsentMs) && ms - last < 10000 && (askingWindows || Unlocked())
                && (!granted || Screen.AllScreens.Any(d => d.DeviceName == monitor && d.Bounds == bounds &&
                    (trust==null || !trust.FollowPrimary || d.Primary)))
                && (trust==null || trust.Bound());
        }
        void Place(Control item, int x, int y, int w, int h) {
            Position(item,x,y,w,h);
            Controls.Add(item);
        }
        SkydiveShare(string code, string device) {
            identity = SkydiveTrust.Eligible(device) ? device : null;
            if(identity!=null) consentProfiles=SkydiveTrust.Profiles(identity);
            Text = "khLink  ·  Skydive";
            SetupCard(code);
            forget.Click += delegate {
                if (trust==null || trust.Forget()) { ended=true; Close(); }
                else MessageBox.Show(this,"撤销失败，请检查本机权限。");
            };
            cancel.Click += delegate { ended=true; Close(); };
            allow.Click += delegate { ConfirmDisplay(); };
            watchdog.Tick += delegate {
                if (!Valid()) Close();
                else if (granted) UpdateBanner();
                else UpdateCountdown(life.ElapsedMilliseconds);
            };
            Microsoft.Win32.SystemEvents.SessionSwitch += SessionChanged;
            Microsoft.Win32.SystemEvents.DisplaySettingsChanged += EndSession;
            Microsoft.Win32.SystemEvents.PowerModeChanged += EndSession;
        }
        bool ConsentCurrent() {
            if(consentChanged) return false;
            if(identity==null || SkydiveTrust.SameProfiles(consentProfiles,SkydiveTrust.Profiles(identity))) return true;
            consentChanged=true;
            allow.Enabled=false;
            allow.Text="授权已变化";
            cancel.Text="关闭";
            info.Text="手机授权已更新，请从手机重新连接。\n此窗口不会更改新设置。";
            return false;
        }
        void ConfirmDisplay() {
            if (!allow.Enabled) return;
            if (granted || !Valid()) { Close(); return; }
            if (!ConsentCurrent()) return;
            allow.Enabled=false;
            allow.Text="正在连接…";
            allow.Refresh();
            var selected = displays[selectedScreen];
            if (remember.Checked) {
                trust=SkydiveTrust.SaveDisplay(identity,selected,enable.Checked,mic.Checked,
                    keepScreens.Visible && keepScreens.Checked ? priorGrant : null,consentProfiles);
                if (trust==null) {
                    if (!ConsentCurrent()) return;
                    remember.Checked=false;
                    allow.Text="允许共享";
                    allow.Enabled=true;
                    info.Text="无法记住当前屏幕或保存权限。\n如需仅允许本次，请再次点击允许共享。";
                    return;
                }
            }
            if (trust!=null && trust.Control && trust.Voice && SkydiveTrust.OffersMic(MicHost)) {
                EnableHelperThenGrant(selected);
                return;
            }
            Grant(selected,enable.Checked,mic.Checked);
        }
        // The owner just allowed a phone to use voice here. Set up the shared
        // helper in the same step, so that nobody has to look for the manager.
        // Reached only from the local button, never when a phone reconnects.
        // Windows shows its prompt on the secure desktop, which looks locked.
        // Nothing is shared until it is answered, so only the wait is excused.
        // Locking the PC still closes this window.
        static readonly string MicHost=Path.Combine(Environment.GetFolderPath(
            Environment.SpecialFolder.LocalApplicationData),"khLink","connector","scripts","khLink-SkydiveMic.exe");
        bool askingWindows;
        void EnableHelperThenGrant(Screen selected) {
            askingWindows=true;
            picker.Enabled=enable.Enabled=mic.Enabled=remember.Enabled=keepScreens.Enabled=false;
            allow.Text="等待 Windows 确认";
            info.Text="请在 Windows 确认框中点「是」，以后不再询问。\n选「否」也会共享，但要在电脑上手动开麦。";
            var worker=new Thread(new ThreadStart(delegate {
                // A refusal or failure only leaves the microphone manual.
                try { SkydiveTrust.EnableOffered(MicHost); } catch {}
                for (int i=0; i<20 && !Unlocked(); i++) Thread.Sleep(50);
                try { BeginInvoke(new Action(delegate {
                    askingWindows=false;
                    if (IsDisposed || granted) return;
                    if (!Valid()) { Close(); return; }
                    picker.Enabled=enable.Enabled=mic.Enabled=remember.Enabled=keepScreens.Enabled=true;
                    Grant(selected,enable.Checked,mic.Checked);
                })); } catch (InvalidOperationException) {}
            }));
            worker.IsBackground=true;
            worker.SetApartmentState(ApartmentState.STA);
            worker.Start();
        }
        void Grant(Screen display, bool allowControl, bool allowVoice) {
            monitor = display.DeviceName;
            bounds = display.Bounds;
            control = allowControl;
            granted = true;
            mic.Checked = voiceAllowed = allowVoice;
            ShowSharedCard(display,allowVoice);
        }
        void ResumeTrusted(string code) {
            checkedTrust=true;
            if(!ConsentCurrent() || identity==null || consentProfiles.Length==0) return;
            var root=consentProfiles[0];
            Screen display;
            var saved=SkydiveTrust.SelectProfile(identity,displays,out display);
            if(!ConsentCurrent()) return;
            if (display!=null && saved!=null) {
                trust=saved;
                Grant(display,saved.Control,saved.Voice);
            } else {
                priorGrant=root.Id;
                info.Text="屏幕已变，请核对 "+code+"。如需跟随主屏，\n在电脑「手机授权管理」中选择「全部授权这台手机」。";
                RefreshRetention();
            }
        }
        void SessionChanged(object sender, Microsoft.Win32.SessionSwitchEventArgs e) {
            if (e.Reason != Microsoft.Win32.SessionSwitchReason.SessionUnlock) EndSession(sender,e);
        }
        void EndSession(object sender, EventArgs e) {
            if (IsHandleCreated && !IsDisposed) BeginInvoke(new Action(Close));
        }
        protected override void OnFormClosed(FormClosedEventArgs e) {
            voiceAllowed=false;
            CancelMicRequest();
            FinishEndLink();
            watchdog.Dispose();
            Microsoft.Win32.SystemEvents.SessionSwitch -= SessionChanged;
            Microsoft.Win32.SystemEvents.DisplaySettingsChanged -= EndSession;
            Microsoft.Win32.SystemEvents.PowerModeChanged -= EndSession;
            base.OnFormClosed(e);
        }

        // Only use explicit accessibility controls in the foreground Skydive package.
        // Never use keyboard emulation, fixed coordinates, OCR, or the clipboard.
        sealed class Target {
            public IntPtr window;
            public string editId, sendId, stopId;
            public ValuePattern edit;
            public InvokePattern send, stop;
            public string value;
        }
        static bool Within(AutomationElement root, AutomationElement edit) {
            for (int i=0; edit!=null && i<32; i++) {
                if (Automation.Compare(root,edit)) return true;
                edit = TreeWalker.RawViewWalker.GetParent(edit);
            }
            return false;
        }
        bool OnScreen(AutomationElement el, int pid, IntPtr window) { return OnScreen(el,pid,window,bounds); }
        Target Inspect() {
            if (!control) return null;
            try {
                var hwnd = GetForegroundWindow();
                int pid;
                uint affinity;
                if (hwnd == IntPtr.Zero || GetWindowThreadProcessId(hwnd,out pid)==0) return null;
                if (!GetWindowDisplayAffinity(hwnd,out affinity) || affinity != 0) return null;
                if (!SkydiveProcess(pid)) return null;
                var root = AutomationElement.FromHandle(hwnd);
                var t = new Target { window=hwnd };
                var edit = AutomationElement.FocusedElement;
                object pattern;
                if (edit != null && edit.Current.ControlType==ControlType.Edit && !edit.Current.IsPassword &&
                    edit.Current.HasKeyboardFocus && OnScreen(edit,pid,hwnd) && Within(root,edit) &&
                    new []{"Control computer","控制电脑","控制计算机"}.Contains(edit.Current.Name) &&
                    edit.TryGetCurrentPattern(ValuePattern.Pattern,out pattern) && !((ValuePattern)pattern).Current.IsReadOnly) {
                    t.edit = (ValuePattern)pattern;
                    t.editId = Identity(edit);
                    t.value = t.edit.Current.Value;
                }
                int sends = 0, stops = 0;
                foreach (AutomationElement button in root.FindAll(TreeScope.Descendants,
                    new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button))) {
                    if (!OnScreen(button,pid,hwnd) || !button.TryGetCurrentPattern(InvokePattern.Pattern,out pattern)) continue;
                    switch (button.Current.Name) {
                        case "发送": case "Send": sends++; t.sendId = Identity(button); t.send = (InvokePattern)pattern; break;
                        case "停止": case "Stop": case "停止 Skydive": case "Stop Skydive":
                            stops++; t.stopId = Identity(button); t.stop = (InvokePattern)pattern; break;
                    }
                }
                if (sends!=1) t.send=null;
                if (stops!=1) t.stop=null;
                return hwnd == GetForegroundWindow() ? t : null;
            } catch { return null; }
        }
        string Apply(string op, string text) {
            if (op=="frame" || op=="begin") return null;
            if (op=="cancelListen") {
                listenRequested=false; listen=null;
                CancelMicRequest();
                return "cancelled";
            }
            if (!control || (op!="draft" && life.ElapsedMilliseconds-frameAt>2500) || !Valid()) return "changed";
            try {
                if (op=="listen") {
                    if (!CanRequestListen()) return "changed";
                    // A second tap must never toggle an already live microphone.
                    // StartListening checks the current audio consumer and panel again.
                    if (!listenRequested) {
                        listenUntil=0; invokedMic=false; listenRequested=true;
                    }
                    return "listening_requested";
                }
                if (op=="open") {
                    if (FindPanel(bounds).present) return "present";
                    uint pid;
                    ((IActivate)new ActivationManager()).ActivateApplication(Family+"!Skydive",null,0,out pid);
                    usedSkydive=true;
                    return "activated";
                }
                if (op=="draft") { draft.Text=text; if (!expanded) Expand(true); return "draft"; }
                Target t = Inspect();
                if (t==null || previous==null || t.window!=previous.window || !Valid() ||
                    t.window!=GetForegroundWindow() || life.ElapsedMilliseconds-frameAt>2500) return "changed";
                if (op=="stop" && t.stop!=null && t.stopId==previous.stopId) {
                    t.stop.Invoke(); return "stop_requested";
                }
                if (t.edit==null || t.editId!=previous.editId || t.value!=previous.value) return "changed";
                if (op=="fill" && t.value=="" && !String.IsNullOrWhiteSpace(text)) {
                    t.edit.SetValue(text);
                    if (t.edit.Current.Value!=text) return "unavailable";
                    filledId=t.editId; filled=text;
                    return "filled";
                }
                if (op=="submit" && t.send!=null && t.sendId==previous.sendId
                    && filledId==t.editId && text==filled && text==t.value && !String.IsNullOrWhiteSpace(text)) {
                    filled=null; filledId=null;
                    t.send.Invoke(); usedSkydive=true; return "submitted";
                }
            } catch { return "unavailable"; }
            return "changed";
        }

        readonly PreviewEncoder encoder = new PreviewEncoder();
        long previousDelivery, compactUntil;
        Preview EncodeScreen(Rectangle rect, bool regions, bool delta) {
            using (var full = new Bitmap(rect.Width,rect.Height,PixelFormat.Format24bppRgb)) {
                using (var g = Graphics.FromImage(full)) g.CopyFromScreen(rect.Location,Point.Empty,rect.Size);
                return encoder.Encode(full, regions, delta);
            }
        }
        public static string EncodePreview(Bitmap full) {
            return new PreviewEncoder().Encode(full, false, false).jpeg;
        }
        public sealed class Preview {
            public string jpeg;
            public int parts;
            public object patch;
            public bool unchanged;
        }
        // One instance per approved monitor. The comparison surface never
        // leaves this process and cannot be reused by a subsequent phone.
        public sealed class PreviewEncoder {
            int[] pixels, prior;
            int width, height;
            public bool Compact { get; set; }
            public int MaxEdge { get; set; }
            // Split the compressed frame, never the pixel plane. Consent and
            // screen state are checked again before each subsequent piece.
            const int PieceChars=360000;
            string remaining;
            int nextPiece;
            public string TakePiece(int index) {
                if (remaining==null || index!=nextPiece) throw new InvalidOperationException("Stale image piece");
                int start=index*PieceChars;
                string part=remaining.Substring(start,Math.Min(PieceChars,remaining.Length-start));
                if (start+part.Length==remaining.Length) remaining=null;
                nextPiece++;
                return part;
            }
            Preview Jpeg(Bitmap image,object patch=null) {
                // Keep text in small patches sharp. Preserve pixel dimensions
                // and the delta reference across all quality changes.
                var data=Compress(image, Compact && image.Width * image.Height >= 180000,
                    MaxEdge==2560 || MaxEdge==3840);
                if (data.Length<=PieceChars) return new Preview { jpeg=data, patch=patch, parts=1 };
                remaining=data;
                nextPiece=0;
                return new Preview { jpeg=TakePiece(0), patch=patch, parts=(data.Length+PieceChars-1)/PieceChars };
            }

            Rectangle Changes(Bitmap image, bool delta) {
                int w=image.Width, h=image.Height;
                var all = new Rectangle(0,0,w,h);
                if (pixels==null || w!=width || h!=height) {
                    pixels = new int[w*h];
                    prior = new int[w*h];
                    width=w; height=h;
                    delta=false;
                }
                var swap=prior; prior=pixels; pixels=swap;
                int l=w, t=h, r=0, b=0;
                var data = image.LockBits(all, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                try {
                    for (int y=0; y<h; y++) {
                        var start = IntPtr.Add(data.Scan0, y*data.Stride);
                        int offset=y*w;
                        Marshal.Copy(start,pixels,offset,w);
                        if (!delta) continue;
                        int x=0;
                        while (x<w && pixels[offset+x]==prior[offset+x]) x++;
                        if (x==w) continue;
                        int last=w-1;
                        while (last>x && pixels[offset+last]==prior[offset+last]) last--;
                        l=Math.Min(l,x); t=Math.Min(t,y);
                        r=Math.Max(r,last+1); b=y+1;
                    }
                } finally { image.UnlockBits(data); }
                if (!delta) return all;
                if (r==0) return Rectangle.Empty;
                // Align to JPEG chroma blocks to keep edges stable.
                return Rectangle.FromLTRB(l & ~15, t & ~15, Math.Min(w,(r+15)&~15), Math.Min(h,(b+15)&~15));
            }

            // Positive dy moves a strip down. Accept a scroll only when all
            // overlapping pixels match; mixed motion falls back to a crop.
            const int Edge = 16;
            int Scroll(Rectangle box) {
                if (box.Height < 128 || box.Width < 128) return 0;
                int anchor=-1;
                for (int y=box.Top+box.Height/3; y<box.Bottom-box.Height/3; y++) {
                    int offset=y*width+box.Left;
                    for (int x=0; x<box.Width; x++) {
                        if (pixels[offset+x]!=prior[offset+x] && pixels[offset+x]!=pixels[offset]) {
                            anchor=offset; break;
                        }
                    }
                    if (anchor>=0) break;
                }
                if (anchor<0) return 0;
                int budget=4*box.Width*box.Height;
                for (int n=1; n<=Math.Min(240,box.Height/3); n++) {
                    for (int dy=-n; dy<=n; dy+=2*n) {
                        int shift=dy*width;
                        if (!SameRow(anchor,shift,box.Width)) continue;
                        int end=box.Bottom+Math.Min(0,dy)-Edge;
                        int row=box.Top+Math.Max(0,dy)+Edge;
                        for (;row<end;row++) {
                            budget-=box.Width;
                            if (budget<0) return 0;
                            if (!SameRow(row*width+box.Left,shift,box.Width)) break;
                        }
                        if (row==end) return dy;
                    }
                }
                return 0;
            }
            bool SameRow(int start,int shift,int count) {
                for (int x=start; x<start+count; x++) if (pixels[x]!=prior[x-shift]) return false;
                return true;
            }

            public Preview Encode(Bitmap full, bool regions, bool delta) {
                remaining=null;
                int edge=MaxEdge==960 || MaxEdge==1920 || MaxEdge==2560 || MaxEdge==3840 ? MaxEdge : 1280;
                double scale = Math.Min(1.0,(double)edge/Math.Max(full.Width,full.Height));
                scale=Math.Min(scale,Math.Sqrt(8294400.0/((double)full.Width*full.Height)));
                // Capture at native size without allocating a second 4K bitmap.
                if (scale==1.0) return EncodeScaled(full,regions,delta);
                using (var small = new Bitmap(Math.Max(1,(int)(full.Width*scale)),Math.Max(1,(int)(full.Height*scale)),PixelFormat.Format24bppRgb)) {
                    using (var g = Graphics.FromImage(small)) {
                        g.InterpolationMode=InterpolationMode.Bilinear;
                        g.DrawImage(full,0,0,small.Width,small.Height);
                    }
                    return EncodeScaled(small,regions,delta);
                }
            }
            Preview EncodeScaled(Bitmap small,bool regions,bool delta) {
                if (regions) {
                    if (width!=small.Width || height!=small.Height) delta=false;
                    var box = Changes(small,delta);
                    if (box.IsEmpty) return new Preview { unchanged=true };
                    int dy=delta ? Scroll(box) : 0;
                    if (dy!=0) {
                        // Repaint clipped glyphs along BOTH edges. Only the
                        // fully verified middle rows are copied by the phone.
                        int top=Edge+Math.Max(0,dy), bottom=Edge+Math.Max(0,-dy);
                        using (var part=new Bitmap(box.Width,top+bottom,small.PixelFormat)) {
                            using (var g=Graphics.FromImage(part)) {
                                g.DrawImage(small,new Rectangle(0,0,box.Width,top),box.X,box.Top,box.Width,top,GraphicsUnit.Pixel);
                                g.DrawImage(small,new Rectangle(0,top,box.Width,bottom),box.X,box.Bottom-bottom,box.Width,bottom,GraphicsUnit.Pixel);
                            }
                            return Jpeg(part,new { x=box.X, y=box.Y, w=box.Width, h=box.Height, dy, edge=Edge });
                        }
                    }
                    if (box.Width*box.Height*4 < small.Width*small.Height*3) {
                        using (var part=small.Clone(box,small.PixelFormat)) {
                            return Jpeg(part,new { x=box.X, y=box.Y, w=box.Width, h=box.Height });
                        }
                    }
                }
                return Jpeg(small);
            }
        }
        static string Compress(Bitmap small, bool compact, bool highResolution) {
            using (var buffer = new MemoryStream()) {
                var codec = ImageCodecInfo.GetImageEncoders().First(v=>v.MimeType=="image/jpeg");
                int limit=highResolution ? 1620000 : 270000;
                var qualities=highResolution
                    ? (compact ? new long[]{58,33,18,8,1} : new long[]{82,65,44,24,12,5,1})
                    : (compact ? new long[]{46,30,22,10,5,1} : new long[]{72,48,30,16,10,5,1});
                foreach (long quality in qualities) {
                    buffer.SetLength(0);
                    buffer.Position=0;
                    using (var settings = new EncoderParameters(1)) {
                        settings.Param[0]=new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                        small.Save(buffer,codec,settings);
                    }
                    if (buffer.Length<=limit && (!compact || buffer.Length<=(highResolution ? 540000 : 88000) || quality<=22))
                        return Convert.ToBase64String(buffer.GetBuffer(),0,(int)buffer.Length);
                }
                throw new InvalidOperationException();
            }
        }
        bool CanRequestListen() {
            return identity!=null && trust!=null && trust.Control && trust.Voice && control && voiceAllowed;
        }
        void CancelMicRequest() {
            var pipe=micRequest;
            micRequest=null;
            if (pipe!=null) pipe.Dispose();
        }
        static System.IO.Pipes.NamedPipeServerStream NewMicPipe(string id) {
            var acl=new System.IO.Pipes.PipeSecurity();
            acl.AddAccessRule(new System.IO.Pipes.PipeAccessRule(
                new System.Security.Principal.SecurityIdentifier(System.Security.Principal.WellKnownSidType.NetworkSid,null),
                System.IO.Pipes.PipeAccessRights.FullControl,System.Security.AccessControl.AccessControlType.Deny));
            using (var user=System.Security.Principal.WindowsIdentity.GetCurrent()) {
                acl.AddAccessRule(new System.IO.Pipes.PipeAccessRule(user.User,
                    System.IO.Pipes.PipeAccessRights.FullControl,System.Security.AccessControl.AccessControlType.Allow));
            }
            return new System.IO.Pipes.NamedPipeServerStream(id,System.IO.Pipes.PipeDirection.InOut,1,
                System.IO.Pipes.PipeTransmissionMode.Byte,System.IO.Pipes.PipeOptions.Asynchronous,128,128,acl);
        }
        bool AskLocalMic() {
            // Only a locally enabled companion can respond. A mobile action
            // never launches an executable or triggers an elevation prompt.
            if (!CanRequestListen() || !Valid() || !IsHandleCreated || !Visible) return false;
            var id=MicChannel(trust.Id);
            try {
                using (var armed=EventWaitHandle.OpenExisting(@"Local\"+id,
                    System.Security.AccessControl.EventWaitHandleRights.Synchronize)) {
                    if (!armed.WaitOne(0)) return false;
                }
                micRequest=NewMicPipe(id);
                AnswerLocalMic(micRequest);
                return true;
            } catch { CancelMicRequest(); return false; }
        }
        // 0 keeps the line alive, 2 says the phone used Skydive here, 1 ends it.
        // A line that breaks without a 1 is a lost connection to the helper.
        void KeepEndLink() {
            try {
                if (endLink==null) {
                    if (!CanRequestListen()) return;
                    endLink=NewMicPipe(MicChannel(trust.Id)+".EndV1");
                    endWrite=endLink.WaitForConnectionAsync();
                    return;
                }
                if (!endWrite.IsCompleted || life.ElapsedMilliseconds<endAt) return;
                if (endWrite.IsFaulted || endWrite.IsCanceled) { DropEndLink(); return; }
                endAt=life.ElapsedMilliseconds+1000;
                endWrite=endLink.WriteAsync(new[] {EndByte()},0,1);
            } catch { DropEndLink(); }
        }
        byte EndByte() { return (byte)(usedSkydive || invokedMic || transmitting ? 2 : 0); }
        void DropEndLink() {
            var pipe=endLink;
            endLink=null;
            // Observe the result, an abandoned write must not end this process.
            if (endWrite!=null) endWrite.ContinueWith(t=>{ var ignored=t.Exception; });
            if (pipe!=null) pipe.Dispose();
        }
        void FinishEndLink() {
            try {
                if (endLink!=null && endWrite.Wait(300)) {
                    if (EndByte()==2) endLink.WriteAsync(new byte[] {2},0,1).Wait(600);
                    if (ended) endLink.WriteAsync(new byte[] {1},0,1).Wait(600);
                }
            } catch { }
            DropEndLink();
        }
        async void AnswerLocalMic(System.IO.Pipes.NamedPipeServerStream pipe) {
            var b=new byte[1];
            try {
                await pipe.WaitForConnectionAsync().ConfigureAwait(false);
                if (await pipe.ReadAsync(b,0,1).ConfigureAwait(false)!=1) b[0]=0;
            } catch { b[0]=0; }
            // PowerShell hosts need not install a WinForms synchronization
            // context. Serialize the decision with Cancel, mute and revocation.
            try { BeginInvoke(new Action(delegate { ConfirmLocalMic(pipe,b); })); }
            catch (InvalidOperationException) { pipe.Dispose(); }
        }
        async void ConfirmLocalMic(System.IO.Pipes.NamedPipeServerStream pipe,byte[] b) {
            if (micRequest!=pipe) return;
            try {
                if (b[0]==2) { listen="confirm"; listenRequested=false; return; }
                if (b[0]!=1 || !listenRequested || invokedMic || !Visible || !Valid() ||
                    !CanRequestListen() || life.ElapsedMilliseconds>=listenUntil ||
                    life.ElapsedMilliseconds-last>2500 || VoiceStatus(panelPid)!="input") {
                    listen="manual"; listenRequested=false; return;
                }
                invokedMic=usedSkydive=true;
                pipe.WriteByte(1);
                // A disconnect after permission was granted is not a receipt.
                b[0]=0;
                if (await pipe.ReadAsync(b,0,1).ConfigureAwait(false)!=1 || b[0]!=1) b[0]=0;
            } catch {
                b[0]=0;
            } finally {
                try { BeginInvoke(new Action(delegate {
                    if (micRequest!=pipe) return;
                    if (b[0]!=1 && b[0]!=2) { listen="manual"; listenRequested=false; }
                    CancelMicRequest();
                })); } catch (InvalidOperationException) { pipe.Dispose(); }
            }
        }
        void CheckHelper() {
            // A running companion for another phone is not a fallback.
            // A later local startup clears the hint, never replays a tap.
            bool wasMissing=helperMissing;
            helperMissing=listen=="restricted" && CanRequestListen() && !MicIsRunning(trust.Id);
            if(wasMissing && !helperMissing && listen=="restricted") listen=null;
        }
        void StartListening(PanelState panel, string voice) {
            if (voice=="ready") { listenRequested=false; listen=null; return; }
            if (!listenRequested) return;
            bool first=listenUntil==0;
            if (first) listenUntil=life.ElapsedMilliseconds+8000;
            try {
                if (!CanRequestListen() || !Valid()) {
                    listen="permission"; listenRequested=false; return;
                }
                if (life.ElapsedMilliseconds>=listenUntil || (voice!="input" && voice!="panel")) {
                    listen="manual"; listenRequested=false; return;
                }
                if (!SkydiveAudio.DefaultInput()) { listen="route"; listenRequested=false; return; }
                // The overlay can move to another monitor between two pulls.
                // Only its own microphone may be used there, nothing else.
                var area=bounds;
                if (panel.present && panel.window==IntPtr.Zero) panel=MicPanel(ref area);
                if (panel.present && (panel.window==IntPtr.Zero || (panel.ambiguous && !panel.CanCheckPair))) {
                    listen="manual"; listenRequested=false; return;
                }
                listen="starting";
                if (invokedMic) return;
                if (micRequest!=null) return;
                // An elevated overlay cannot be driven by this process. UIA may
                // wait 15 s just to discover that, blocking the first frame.
                // Let the already enabled per-phone helper inspect it instead.
                var action=panel.present && panel.voicePid>0 && HigherIntegrity(panel.voicePid)
                    ? "restricted" : TryUnmute(area,panel,delegate {
                    return Valid() && CanRequestListen() && life.ElapsedMilliseconds<listenUntil;
                },false,bounds);
                if (action=="invoked") { invokedMic=usedSkydive=true; return; }
                if (action=="restricted" && AskLocalMic()) return;
                if (action=="restricted" && panel.present) {
                    // Re-activating a visible elevated overlay cannot raise the
                    // share process's access, and may interrupt another app.
                    listen="restricted"; listenRequested=false; return;
                }
                if (panel.ambiguous) {
                    // A panel pair can only use a verified mic. Never relaunch
                    // the app as a fallback for a prompt or a stale companion.
                    listen=action=="confirm" || action=="restricted" ? action : "manual";
                    listenRequested=false;
                    return;
                }
                if (action=="activate" || action=="restricted") {
                    // A stopped app may leave an empty overlay. Give activation
                    // one chance, then stop probing an inaccessible window.
                    if (first && VoiceStatus(0)=="input" && Valid() && voiceAllowed &&
                        life.ElapsedMilliseconds<listenUntil && SkydiveAudio.DefaultInput()) {
                        uint pid;
                        ((IActivate)new ActivationManager()).ActivateApplication(Family+"!Skydive",null,0,out pid);
                    } else if (action=="restricted") {
                        listen="restricted"; listenRequested=false;
                    }
                    return;
                }
                if (action=="confirm") { listen="confirm"; listenRequested=false; return; }
            } catch (UnauthorizedAccessException) { listen="restricted"; listenRequested=false; }
            catch (COMException e) { listen=e.ErrorCode==unchecked((int)0x80070005) ? "restricted" : "manual"; listenRequested=false; }
            catch { listen="manual"; listenRequested=false; }
        }
        readonly RetryOffer localRetry=new RetryOffer();
        sealed class PanelOffer {
            public Guid token;
            public int quota;
            public string channel;
        }
        System.Threading.Tasks.Task<PanelOffer> retryProbe;
        int pausedQuota;
        string retryChannel;
        Guid retryToken;
        long retryPoll;
        bool RetryAuthorized() {
            return CanRequestListen() && Visible && Valid() && !listenRequested && !transmitting &&
                panelPid>0 && VoiceStatus(panelPid)=="input";
        }
        // The frame must be fresh at tap time. After that, only the exact
        // target bound to the consumed token may be confirmed. Use a separate
        // deadline for the native checks and keep time for a final receipt.
        bool retryAcknowledged;
        Guid RemoteRetry(string id,Guid request,Stopwatch tap=null,PanelOffer sample=null) {
            using (var pipe=NewMicPipe(id)) {
                bool probe=request==Guid.Empty;
                if (!probe && (tap==null || tap.ElapsedMilliseconds>=4300)) return Guid.Empty;
                if (!pipe.WaitForConnectionAsync().Wait(probe ? 1600 : 1000)) return Guid.Empty;
                pipe.Write(request.ToByteArray(),0,16);
                // A read-only probe can span a slow WinUI tree walk. It runs
                // off the frame path and cannot authorize a button press.
                byte b=ReadRetryBytes(pipe,1,probe ? 6000 : Math.Max(1,4300-(int)tap.ElapsedMilliseconds))[0];
                if (b==1) {
                    if (probe || !RetryAuthorized() || tap.ElapsedMilliseconds>=4300)
                        return Guid.Empty;
                    retryAcknowledged=true;
                    pipe.WriteByte(1);
                    b=ReadRetryBytes(pipe,1,Math.Max(1,6750-(int)tap.ElapsedMilliseconds))[0];
                }
                if (!probe && !retryAcknowledged) return Guid.Empty;
                if (b!=0) return Guid.Empty;
                var token=new Guid(ReadRetryBytes(pipe,16));
                if (probe && id.EndsWith(".PanelV2",StringComparison.Ordinal)) {
                    if (sample==null) return Guid.Empty;
                    sample.quota=ReadRetryBytes(pipe,1)[0];
                    if (sample.quota>100) return Guid.Empty;
                }
                return token;
            }
        }
        // Availability checks never block screen delivery on the companion.
        // An empty GUID can only query, never invoke. Recheck at tap time.
        void PollRetry(PanelState panel,string voice) {
            if (voice!="input" || panel.Region(bounds)==null || !CanRequestListen() ||
                listenRequested || transmitting || !Visible) {
                retryToken=Guid.Empty;
                retryProbe=null;
                localRetry.Update(null);
                return;
            }
            try {
                if (retryProbe!=null && retryProbe.IsCompleted) {
                    var ready=retryProbe.Result;
                    retryToken=ready.token;
                    pausedQuota=ready.quota;
                    retryChannel=ready.channel;
                    retryProbe=null;
                }
                if (life.ElapsedMilliseconds-retryPoll>9000) retryToken=Guid.Empty;
                if (retryProbe!=null || (retryPoll>0 && life.ElapsedMilliseconds-retryPoll<(retryToken==Guid.Empty ? 1000 : 4000))) return;
                retryPoll=life.ElapsedMilliseconds;
                if (!HigherIntegrity(panel.voicePid)) {
                    retryToken=CheckRetry(localRetry,bounds,Guid.Empty,null,true);
                    pausedQuota=localRetry.quota;
                    retryChannel=null;
                    return;
                }
                var id=MicChannel(trust.Id)+".PanelV2";
                EventWaitHandle version;
                if (!EventWaitHandle.TryOpenExisting(@"Local\"+id,
                    System.Security.AccessControl.EventWaitHandleRights.Synchronize,out version))
                    id=MicChannel(trust.Id)+".RetryV1";
                else version.Dispose();
                using(var enabled=EventWaitHandle.OpenExisting(@"Local\"+id,
                    System.Security.AccessControl.EventWaitHandleRights.Synchronize)) {
                    if (!enabled.WaitOne(0)) {retryToken=Guid.Empty;return;}
                }
                retryProbe=System.Threading.Tasks.Task.Run(delegate {
                    var sample=new PanelOffer { channel=id };
                    try { sample.token=RemoteRetry(id,Guid.Empty,null,sample); } catch { sample.token=Guid.Empty; }
                    return sample;
                });
            } catch { retryProbe=null; retryToken=Guid.Empty; }
        }
        string Retry(string token,bool resume) {
            var tap=Stopwatch.StartNew();
            retryAcknowledged=false;
            var requested=retryToken;
            retryToken=Guid.Empty;
            var probe=retryProbe;
            retryProbe=null;
            retryPoll=life.ElapsedMilliseconds;
            try {
                if (resume!=(pausedQuota>0) || requested==Guid.Empty || token!=requested.ToString("N") || !RetryAuthorized() ||
                    life.ElapsedMilliseconds-frameAt>2500 || !SkydiveAudio.DefaultInput()) return "changed";
                if (probe!=null && (!probe.Wait(2000) || probe.Result.token!=requested || probe.Result.quota!=pausedQuota)) return "changed";
                if (HigherIntegrity(panelPid)!=(retryChannel!=null)) return "changed";
                var result=retryChannel!=null ? RemoteRetry(retryChannel,requested,tap) :
                    CheckRetry(localRetry,bounds,requested,delegate {
                        if (!RetryAuthorized() || tap.ElapsedMilliseconds>=4300) return false;
                        retryAcknowledged=true;
                        return true;
                    },true);
                return result!=requested ? "changed" : resume ? "resumed" : "retried";
            } catch { return retryAcknowledged ? "unavailable" : "retryUnavailable"; }
        }
        [StructLayout(LayoutKind.Sequential)]
        struct GuiThread {
            public uint size, flags;
            public IntPtr active, focus, capture, menu, move, caret;
            public WindowBounds caretRect;
        }
        [DllImport("user32")] static extern bool GetGUIThreadInfo(uint thread, ref GuiThread info);
        [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr window);
        [DllImport("user32", EntryPoint="GetWindowLongW")] static extern int WindowStyle(IntPtr window, int index);

        // Freefall 0.3.2 may fall back to posting characters to the outer
        // window. Only accept a focused editor (or its caret), never that
        // fallback. Do not activate windows or read any text.
        static bool FreefallEditor(string app, Rectangle area) {
            if (String.IsNullOrEmpty(app)) return false;
            try {
                var ids = new HashSet<int>();
                foreach (var process in Process.GetProcessesByName(app)) {
                    using (process) ids.Add(process.Id);
                }
                if (ids.Count==0) return false;
                IntPtr top=IntPtr.Zero;
                uint thread=0;
                int owner=0;
                // Keep the topmost visible window, refuse ambiguous instances.
                if (!EnumWindows(delegate(IntPtr hwnd, IntPtr arg) {
                    int pid;
                    uint t=GetWindowThreadProcessId(hwnd,out pid);
                    if (!ids.Contains(pid) || !IsWindowVisible(hwnd) || IsIconic(hwnd)) return true;
                    if (top!=IntPtr.Zero) return owner==pid;
                    top=hwnd; thread=t; owner=pid;
                    return true;
                },IntPtr.Zero) || thread==0) return false;
                var gui=new GuiThread { size=(uint)Marshal.SizeOf(typeof(GuiThread)) };
                if (!GetGUIThreadInfo(thread,ref gui) || gui.menu!=IntPtr.Zero || gui.move!=IntPtr.Zero) return false;
                var edit=gui.focus!=IntPtr.Zero ? gui.focus : gui.caret;
                int id;
                WindowBounds r;
                if (edit==IntPtr.Zero || edit==top || GetAncestor(edit,2)!=top ||
                    GetWindowThreadProcessId(edit,out id)==0 || id!=owner ||
                    !IsWindowVisible(edit) || !IsWindowEnabled(edit) || !GetWindowRect(edit,out r) ||
                    r.right<=r.left || r.bottom<=r.top || !area.IntersectsWith(Rectangle.FromLTRB(r.left,r.top,r.right,r.bottom)))
                    return false;
                var name=new StringBuilder(128);
                if (GetClassName(edit,name,name.Capacity)==0) return false;
                var cls=name.ToString().ToUpperInvariant();
                if (cls=="EDIT" || cls.StartsWith("RICHEDIT") || cls.StartsWith("WINDOWSFORMS10.EDIT.")) {
                    int style=WindowStyle(edit,-16); // GWL_STYLE, ES_READONLY | ES_PASSWORD
                    return style!=0 && (style & (0x800 | 0x20))==0;
                }
                // Custom controls need an explicit writable editor on this HWND.
                var field=AutomationElement.FromHandle(edit);
                var info=field.Current;
                object pattern;
                return info.ProcessId==owner && info.HasKeyboardFocus && info.IsEnabled &&
                    !info.IsPassword && !info.IsOffscreen &&
                    (info.ControlType==ControlType.Edit || info.ControlType==ControlType.Document) &&
                    field.TryGetCurrentPattern(ValuePattern.Pattern,out pattern) && !((ValuePattern)pattern).Current.IsReadOnly;
            } catch { return false; }
        }

        public sealed class Request {
            public string typingApp;
            public string retryToken;
            public int maxEdge, piece;
            public bool listen;
            public string op; public string text; public string code; public string identity; public bool regions; public bool delta;
            public int tag; public string pcm;
        }
        object Read(Request request) {
            if (!Valid()) return new {state="closed"};
            last = life.ElapsedMilliseconds;
            // Require the first authenticated frame pull with the fresh lease.
            // A replay of begin alone can never obtain a desktop image.
            if (request.op=="frame" && request.listen && identity!=null) listenRequested=true;
            if (!granted && !checkedTrust && request.op=="frame") ResumeTrusted(request.code);
            if (!granted && !ConsentCurrent()) return new {state="consentChanged"};
            if (!granted) return new {state="pending",canRemember=identity!=null,
                resuming=!checkedTrust && SkydiveTrust.Load(identity)!=null};
            if (request.op=="piece") {
                var jpeg=encoder.TakePiece(request.piece);
                if (!Valid()) return new {state="closed"};
                previousDelivery=life.ElapsedMilliseconds;
                return new {state="sharing",jpeg,piece=request.piece};
            }
            if (request.op!="frame" && request.op!="begin" && request.op!="listen") { listenRequested=false; listen=null; }
            var receipt = request.op=="retry" || request.op=="resume" ?
                Retry(request.retryToken,request.op=="resume") : Apply(request.op,request.text);
            var target = Inspect();
            // Preserve the control identity over consecutive pulls without
            // exporting any window handles, edit contents or accessibility IDs.
            if (target==null || previous==null || target.window!=previous.window ||
                target.editId!=previous.editId || target.sendId!=previous.sendId ||
                target.stopId!=previous.stopId || target.value!=previous.value) {
                targetToken = target==null ? null : Guid.NewGuid().ToString();
            }
            previous = target;
            var panel = FindPanel(bounds);
            var region = panel.Region(bounds);
            panelPid = panel.voicePid>0 ? panel.voicePid : 0;
            var voice = !voiceAllowed ? "denied" : panelPid==0 ? "panel" : VoiceStatus(panelPid);
            StartListening(panel,voice);
            CheckHelper();
            KeepEndLink();
            if (!listenRequested) CancelMicRequest();
            PollRetry(panel,voice);
            var allowed = new List<string>();
            if (control) {
                if (CanRequestListen()) {
                    if (retryToken!=Guid.Empty) allowed.Add(pausedQuota>0 ? "resume" : "retry");
                    else if (listenRequested) allowed.Add("cancelListen");
                    else if (voice=="input" || voice=="panel") allowed.Add("listen");
                }
                if (!panel.present && (previous==null || (previous.edit==null && previous.stop==null))) allowed.Add("open");
                allowed.Add("draft");
                if (previous!=null) {
                    if (previous.stop!=null) allowed.Add("stop");
                    if (previous.edit!=null && previous.value=="") allowed.Add("fill");
                    if (previous.send!=null && previous.editId==filledId && filled!=null && previous.value==filled) allowed.Add("submit");
                }
            }
            if (!Valid()) return new {state="closed"};
            frameAt = life.ElapsedMilliseconds;
            // The phone acknowledges a frame by requesting the next one.
            // Avoid large downlink bursts when the return path is slow or
            // voice receipts share the same socket. Do not extend the lease.
            if (previousDelivery!=0 && request.delta && last-previousDelivery>950) compactUntil=last+8000;
            encoder.Compact = transmitting || last < compactUntil;
            encoder.MaxEdge = request.maxEdge==0 && last<compactUntil ? 960 : request.maxEdge;
            var preview = EncodeScreen(bounds,request.regions,request.delta);
            previousDelivery = life.ElapsedMilliseconds;
            if (!Valid()) return new {state="closed"};
            var status = !control ? "view" : previous!=null && previous.edit!=null ? "ready" :
                region!=null ? "visible" : panel.present ? "elsewhere" : "unknown";
            return new {state="sharing", preview.jpeg, preview.parts, preview.patch, preview.unchanged, allowed, receipt, targetToken,
                typingReady=control && request.op=="frame" && FreefallEditor(request.typingApp,bounds),
                helperMissing, pausedQuota=retryToken==Guid.Empty ? 0 : pausedQuota,
                retryToken=retryToken==Guid.Empty ? null : retryToken.ToString("N"), status, region, voice, listen};
        }

        [STAThread]
        public static void Run() {
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            var json = new JavaScriptSerializer();
            var first = json.Deserialize<Request>(Console.ReadLine());
            if (first.op!="begin" || !Unlocked()) return;
            Application.EnableVisualStyles();
            using (var panel = new SkydiveShare(first.code,first.identity)) {
                panel.Shown += delegate {
                    // The connector hides the PowerShell console. Windows can also apply
                    // that startup flag to the first WinForms show, despite Shown firing.
                    // Reveal only the consent form without taking keyboard focus.
                    const int SW_SHOWNOACTIVATE = 4;
                    if (!IsWindowVisible(panel.Handle)) ShowWindow(panel.Handle, SW_SHOWNOACTIVATE);
                    if (!IsWindowVisible(panel.Handle)) { panel.Close(); return; }
                    // Startup is not idle time. Keep the original consent deadline
                    // and start the idle check when the visible form can take reads.
                    panel.last = panel.life.ElapsedMilliseconds;
                    panel.watchdog.Start();
                    var pipe = new Thread(delegate() {
                        SkydiveAudio audio=null;
                        int recipient=0;
                        var writer = new JavaScriptSerializer();
                        try {
                            var req=first;
                            while (req!=null && !panel.IsDisposed) {
                                // Keep microphone packets off the WinForms thread. A
                                // capture/UIA lookup must not block audio or vice versa.
                                if (req.tag>0) {
                                    bool ok=false, skipped=false;
                                    try {
                                        if (req.op=="voiceClose") {
                                            ok=true;
                                        } else if (panel.voiceAllowed && panel.Valid() && panel.panelPid!=0) {
                                            if (req.op=="voiceOpen" && audio==null) {
                                                recipient=panel.panelPid;
                                                audio=new SkydiveAudio(pid=>pid==recipient && SkydiveProcess(pid));
                                                audio.Open();
                                                ok=true;
                                            } else if (req.op=="voice" && audio!=null && recipient==panel.panelPid) {
                                                byte[] block=Convert.FromBase64String(req.pcm);
                                                skipped=!audio.Write(block);
                                                if (!skipped) panel.Meter(block);
                                                panel.transmitting=panel.usedSkydive=true;
                                                ok=true;
                                            }
                                        }
                                    } catch { ok=false; }
                                    if (!ok || req.op=="voiceClose") {
                                        panel.transmitting=false;
                                        if (audio!=null) audio.Dispose();
                                        audio=null;
                                    }
                                    Console.WriteLine(writer.Serialize(new { tag=req.tag, ok, skipped }));
                                } else if (req.op=="end") {
                                    // The phone hung up. The window closes below.
                                    panel.ended=true;
                                    break;
                                } else {
                                    var snapshot=req;
                                    panel.BeginInvoke(new Action(delegate {
                                        try {
                                            var result=panel.Read(snapshot);
                                            Console.WriteLine(new JavaScriptSerializer().Serialize(result));
                                        } catch { panel.Close(); }
                                    }));
                                }
                                var line=Console.ReadLine();
                                if (line==null) break;
                                req=json.Deserialize<Request>(line);
                            }
                        } catch { }
                        finally {
                            if (audio!=null) audio.Dispose();
                            try { panel.BeginInvoke(new Action(panel.Close)); } catch (InvalidOperationException) {}
                        }
                    });
                    pipe.IsBackground=true;
                    pipe.Start();
                };
                Application.Run(panel);
            }
        }
    }
}
