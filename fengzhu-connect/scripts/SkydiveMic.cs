namespace KhLink {
    public sealed partial class SkydiveShare {
        const string Family = "OpenAI.Codex_2p2nqsd0c76g0";
        [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(IntPtr mode);
        [DllImport("user32")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32")] static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("user32", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int i, StringBuilder name, int len, out int needed);
        [DllImport("user32")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32")] static extern IntPtr WindowFromPoint(Point point);
        [DllImport("user32")] static extern bool GetCursorPos(out Point point);
        [DllImport("user32")] static extern bool SetCursorPos(int x, int y);
        [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr window, uint mode);
        [DllImport("user32")] static extern bool GetWindowDisplayAffinity(IntPtr window, out uint affinity);
        delegate bool WindowVisitor(IntPtr hwnd, IntPtr arg);
        [DllImport("user32")] static extern bool EnumWindows(WindowVisitor visit, IntPtr arg);
        [DllImport("user32")] static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32")] static extern bool ShowWindow(IntPtr hwnd, int command);
        [DllImport("user32")] static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);
        [DllImport("user32", EntryPoint="GetClassLongPtrW")] static extern IntPtr GetClassLongPtr(IntPtr hwnd, int index);
        [StructLayout(LayoutKind.Sequential)] struct WindowBounds { public int left, top, right, bottom; }
        [DllImport("user32")] static extern bool GetWindowRect(IntPtr hwnd, out WindowBounds rect);
        [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
        [DllImport("kernel32")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
        [DllImport("advapi32", SetLastError=true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32", SetLastError=true)] static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr data, int size, out int needed);
        [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32", CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref int size);
        [DllImport("kernel32", CharSet=CharSet.Unicode)] static extern int GetPackageFamilyName(IntPtr process, ref uint length, StringBuilder name);
        static bool Unlocked() {
            var desktop = OpenInputDesktop(0, false, 1);
            if (desktop == IntPtr.Zero) return false;
            try {
                var name = new StringBuilder(64);
                int needed;
                return GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out needed)
                    && String.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
            } finally { CloseDesktop(desktop); }
        }
        static string Identity(AutomationElement el) { return String.Join(".",el.GetRuntimeId()); }
        static bool OnScreen(AutomationElement el, int pid, IntPtr window, Rectangle bounds) {
            var p = el.Current;
            var r = p.BoundingRectangle;
            return p.IsEnabled && !p.IsOffscreen && p.ProcessId == pid && !r.IsEmpty && r.Width > 0 && r.Height > 0
                && r.Left >= bounds.Left && r.Top >= bounds.Top && r.Right <= bounds.Right && r.Bottom <= bounds.Bottom
                && GetAncestor(WindowFromPoint(new Point((int)(r.Left+r.Width/2), (int)(r.Top+r.Height/2))), 2) == window;
        }
        static bool SkydiveProcess(int pid) {
            // Process.Handle requests more access than a packaged UI process
            // typically grants. Both checks only require QUERY_LIMITED_INFORMATION.
            var handle=OpenProcess(0x1000,false,pid);
            if (handle==IntPtr.Zero) return false;
            try {
                uint size = 128;
                var name = new StringBuilder((int)size);
                if (GetPackageFamilyName(handle,ref size,name)!=0 || name.ToString()!=Family) return false;
                int length=1024;
                var file=new StringBuilder(length);
                return QueryFullProcessImageName(handle,0,file,ref length) &&
                    String.Equals(Path.GetFileName(file.ToString()),"Skydive.exe",StringComparison.OrdinalIgnoreCase);
            } finally { CloseHandle(handle); }
        }
        public static Rectangle VisibleRegion(Rectangle screen, Rectangle panel) {
            if (panel.Width<=0 || panel.Height<=0) return Rectangle.Empty;
            // A top-docked overlay may put its shadow outside the monitor.
            // Never project those pixels, or a panel centred on another screen.
            var center = new Point(panel.Left+panel.Width/2,panel.Top+panel.Height/2);
            if (!screen.Contains(center)) return Rectangle.Empty;
            return Rectangle.Intersect(screen,panel);
        }
        sealed class PanelState {
            public IntPtr window;
            public int voicePid;
            public void ObserveAudioTarget(int pid) {
                if (voicePid==0) voicePid=pid;
                else if (voicePid!=pid) voicePid=-1;
            }
            public bool present;
            public Rectangle area;
            public bool ambiguous;
            bool separate;
            int layers;
            public readonly HashSet<IntPtr> hosts=new HashSet<IntPtr>();
            public bool CanCheckPair {
                get { return ambiguous && !separate && layers==2 && voicePid>0 &&
                    hosts.Count==2 && !hosts.Contains(IntPtr.Zero); }
            }
            public bool SameHosts(PanelState other) {
                return other.voicePid==voicePid && (ambiguous
                    ? CanCheckPair && other.CanCheckPair && hosts.SetEquals(other.hosts)
                    : !other.ambiguous && other.window==window);
            }
            public void ObserveRegion(IntPtr hwnd, Rectangle region) {
                layers++;
                // WinUI can draw a second, overlapping panel for the same app.
                // Preview the combined area but never choose a control by geometry.
                if (area.IsEmpty) { area=region; window=hwnd; return; }
                ambiguous=true;
                // A pause banner may be docked just below the input, with a
                // narrow gap. Geometry alone never authorizes a microphone tap.
                var gap=Math.Max(area.Top,region.Top)-Math.Min(area.Bottom,region.Bottom);
                var overlap=Math.Min(area.Right,region.Right)-Math.Max(area.Left,region.Left);
                bool stacked=gap>=0 && gap<=Math.Min(32,Math.Min(area.Height,region.Height)/2) &&
                    overlap*4>=Math.Max(area.Width,region.Width)*3;
                if (!area.IntersectsWith(region) && !stacked) separate=true;
                else area=Rectangle.Union(area,region);
            }
            public object Region(Rectangle screen) {
                if (area.IsEmpty || separate || voicePid<=0) return null;
                return new { x=area.Left-screen.Left, y=area.Top-screen.Top, w=area.Width, h=area.Height,
                    screenWidth=screen.Width, screenHeight=screen.Height };
            }
        }
        // A visible overlay is only a status signal. It does not prove there
        // is a writable edit, a running task, or a microphone in use.
        static PanelState FindPanel(Rectangle screen) {
            var result = new PanelState();
            var name = new StringBuilder(128);
            EnumWindows(delegate(IntPtr hwnd, IntPtr arg) {
                try {
                    if (!IsWindowVisible(hwnd) || IsIconic(hwnd) || GetClassName(hwnd,name,name.Capacity)==0 ||
                        name.ToString()!="OpenAI.Skydive.Overlay") return true;
                    WindowBounds r;
                    uint affinity;
                    int pid, hitPid;
                    if (!GetWindowRect(hwnd,out r) || r.right<=r.left || r.bottom<=r.top ||
                        GetWindowThreadProcessId(hwnd,out pid)==0 || !SkydiveProcess(pid)) return true;
                    result.present=true;
                    if (!GetWindowDisplayAffinity(hwnd,out affinity) || affinity!=0) return true;
                    // Audio belongs to the unique verified app, independent of
                    // which display was shared. No geometry, pixels or native
                    // controls from a different monitor leave this helper.
                    result.ObserveAudioTarget(pid);
                    var region=VisibleRegion(screen,Rectangle.FromLTRB(r.left,r.top,r.right,r.bottom));
                    if (region.IsEmpty) return true;
                    var hit=WindowFromPoint(new Point(region.Left+region.Width/2,region.Top+region.Height/2));
                    if (GetWindowThreadProcessId(hit,out hitPid)!=0 && hitPid==pid) {
                        result.ObserveRegion(hwnd,region);
                        result.hosts.Add(GetAncestor(hit,2));
                    }
                } catch { }
                return true;
            }, IntPtr.Zero);
            return result;
        }
        // Diagnostic uses the exact production identity and clipping rules.
        // Does not open a window, read an edit or capture the screen.
        public static string ProbePanel() {
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            bool present=false;
            int matches=0;
            foreach (var display in Screen.AllScreens) {
                var p=FindPanel(display.Bounds);
                present |= p.present;
                if (p.Region(display.Bounds)!=null) matches++;
            }
            return new JavaScriptSerializer().Serialize(new {present, matches});
        }
        static string VoiceStatus(int pid) {
            try {
                using (var audio=new SkydiveAudio(p=>p==pid && SkydiveProcess(p))) {
                    return audio.Status();
                }
            } catch { return "error"; }
        }
        public static string ProbeVoice() {
            return new JavaScriptSerializer().Serialize(new {
                input=SkydiveAudio.DefaultInput(), status=VoiceStatus(FindPanel(Screen.PrimaryScreen.Bounds).voicePid)
            });
        }
        // UIA can return an empty tree rather than E_ACCESSDENIED for a WinUI
        // process at higher integrity. Query the label only, never adjust a token.
        static int Integrity(int pid) {
            var process=OpenProcess(0x1000,false,pid);
            if (process==IntPtr.Zero) return -1;
            try {
                IntPtr token;
                if (!OpenProcessToken(process,8,out token)) return -1;
                try {
                    int needed;
                    GetTokenInformation(token,25,IntPtr.Zero,0,out needed); // TokenIntegrityLevel
                    if (needed<=0 || needed>1024) return -1;
                    var data=Marshal.AllocHGlobal(needed);
                    try {
                        if (!GetTokenInformation(token,25,data,needed,out needed)) return -1;
                        var sid=new System.Security.Principal.SecurityIdentifier(Marshal.ReadIntPtr(data));
                        var parts=sid.Value.Split('-');
                        int level;
                        return parts.Length==4 && parts[2]=="16" && Int32.TryParse(parts[3],out level) ? level : -1;
                    } finally { Marshal.FreeHGlobal(data); }
                } finally { CloseHandle(token); }
            } finally { CloseHandle(process); }
        }
        static bool HigherIntegrity(int pid) {
            using (var self=Process.GetCurrentProcess()) {
                int level=Integrity(self.Id);
                return level>=0 && Integrity(pid)>level;
            }
        }
        const string ShortSpeakLabel="speak to skydive";
        const string SpeakLabel="speak to skydive, share your screen";
        // Only explicit actions, never a generic microphone toggle, Retry,
        // Continue, or any choice on a usage/permission prompt.
        public static string ListenAction(string[] names) {
            int candidates=0;
            foreach (var label in names) {
                switch ((label ?? "").Trim().ToLowerInvariant()) {
                    case "share your screen": case "共享屏幕": return "manual";
                    case "continue": case "retry": case "resume": case "继续": case "重试":
                    case "恢复": case "继续使用": case "使用点数": case "use credits":
                    case "allow": case "允许": case "confirm": case "确认":
                        return "confirm";
                    case ShortSpeakLabel: case SpeakLabel:
                    case "unmute": case "unmute microphone": case "start listening": case "turn on microphone":
                    case "取消静音": case "麦克风取消静音": case "开始听音": case "开始聆听":
                    case "开启麦克风": case "打开麦克风": case "开始监听":
                        candidates++;
                        break;
                }
            }
            return candidates==1 ? "invoke" : "manual";
        }
        public static bool ListenButton(string name, string automationId) {
            return ListenAction(new[]{name})=="invoke" &&
                (automationId=="Mic" || (!String.Equals(name.Trim(),SpeakLabel,StringComparison.OrdinalIgnoreCase) &&
                    !String.Equals(name.Trim(),ShortSpeakLabel,StringComparison.OrdinalIgnoreCase)));
        }
        // The passive weekly meter may be a second top-level WinUI window.
        // UIA may expose the title and percentage separately, or only the title.
        // Never treat a pause, exhausted quota or an action as a passive meter.
        static string Caption(string value) {
            return System.Text.RegularExpressions.Regex.Replace((value??"").Replace('％','%'),@"\p{Cf}","").Trim();
        }
        // WinUI's accessible Title may announce "Usage, ... , Resets 27 Dec
        // at 12:19 AM" even when only the percentage is drawn. Match the
        // entire announcement, including the narrow space before AM/PM.
        const string Month=@"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
        const string Day=@"(?:0?[1-9]|[12][0-9]|3[01])";
        // The same reset switches from a calendar date to a weekday as it
        // gets closer. A day is a fixed label, never an arbitrary action.
        const string Weekday=@"(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)";
        const string ResetDate=@"(?:today|tomorrow|"+Weekday+@"|(?:"+Day+@"\s+"+Month+"|"+Month+@"\s+"+Day+@")(?:,?\s+[0-9]{4})?)";
        const string ResetTime=@"(?:(?:[01]?[0-9]|2[0-3]):[0-5][0-9]|(?:0?[1-9]|1[0-2]):[0-5][0-9]\s*[ap]\.?m\.?)";
        const string ResetSuffix=@"(?:,\s*Resets\s+"+ResetDate+@"\s+(?:at\s+)?"+ResetTime+@")?";
        const string Percent=@"(?:100|[1-9][0-9]?)\s*%";
        const string MeterSeparator=@"\s*[·•∙⋅,:：|–—-]?\s*";
        static readonly System.Text.RegularExpressions.Regex MeterCaption=new System.Text.RegularExpressions.Regex(
            @"\A(?:(?:Usage,\s*)?Weekly\s+limit"+MeterSeparator+Percent+@"\s*(?:left|remaining)"+ResetSuffix+
            @"|(?:本周|每周)(?:额度|限额)"+MeterSeparator+@"剩余\s*"+Percent+@")\z",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase |
            System.Text.RegularExpressions.RegexOptions.CultureInvariant);
        public static bool PassiveWeeklyMeter(string[] text) {
            string caption=Caption(String.Join(" ",text));
            return caption.Length<=160 && MeterCaption.IsMatch(caption);
        }
        const string MicCapability=".RestMicV2";
        static bool RestCaption(string name) {
            return String.Equals(Caption(name),"Control computer",StringComparison.OrdinalIgnoreCase) ||
                Caption(name)=="控制电脑";
        }
        // Classify one host at a time. Rest is a button in the current WinUI
        // tree, even though it looks like an input placeholder. Never invoke it.
        public static string ListenHost(string[] text,string[] textIds,int edits,string[] names,string[] ids) {
            if (text.Length!=textIds.Length || names.Length!=ids.Length || edits<0 || edits>1) return "manual";
            if (names.Any(n=>ListenAction(new[]{n})=="confirm")) return "confirm";
            if (names.Length==0 && edits==0) {
                bool title=text.Length==1 && textIds[0]=="Title" &&
                    System.Text.RegularExpressions.Regex.IsMatch(Caption(text[0]),
                        @"^(?:weekly\s+limit|(?:本周|每周)(?:额度|限额))$",
                        System.Text.RegularExpressions.RegexOptions.IgnoreCase |
                        System.Text.RegularExpressions.RegexOptions.CultureInvariant);
                return title || PassiveWeeklyMeter(text) ? "meter" : "manual";
            }
            if (text.Any(t=>!String.IsNullOrWhiteSpace(t) && !RestCaption(t))) return "manual";
            int mic=0,rest=0;
            for(int i=0;i<names.Length;i++) {
                if (ids[i]=="Rest" && RestCaption(names[i])) rest++;
                else if (ListenButton(names[i],ids[i])) mic++;
                else return "manual";
            }
            return mic==1 && rest<=1 ? "input" : "manual";
        }
        static string InspectPair(PanelState panel,out AutomationElement candidate,out IntPtr host) {
            candidate=null;
            host=IntPtr.Zero;
            if (!panel.CanCheckPair) return "manual";
            if (HigherIntegrity(panel.voicePid)) return "restricted";
            var controls=new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button),
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Edit),
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Text),
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Hyperlink),
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.CheckBox));
            int meters=0;
            foreach(var window in panel.hosts) {
                uint affinity;
                int pid;
                if (!IsWindowVisible(window) || IsIconic(window) || GetWindowThreadProcessId(window,out pid)==0 ||
                    pid!=panel.voicePid || !GetWindowDisplayAffinity(window,out affinity) || affinity!=0) return "manual";
                var root=AutomationElement.FromHandle(window);
                if (root==null || root.Current.ProcessId!=pid || root.Current.IsOffscreen ||
                    root.Current.ClassName!="WinUIDesktopWin32WindowClass") return "manual";
                var labels=new List<string>();
                var textIds=new List<string>();
                var names=new List<string>();
                var ids=new List<string>();
                int edits=0;
                AutomationElement mic=null;
                foreach (AutomationElement el in root.FindAll(TreeScope.Descendants,controls)) {
                    var p=el.Current;
                    if (p.IsOffscreen) continue;
                    var box=p.BoundingRectangle;
                    if (p.ProcessId!=pid || box.IsEmpty ||
                        !panel.area.Contains((int)(box.Left+box.Width/2),(int)(box.Top+box.Height/2))) return "manual";
                    if (p.ControlType==ControlType.Text) { labels.Add(p.Name); textIds.Add(p.AutomationId); continue; }
                    if (p.ControlType==ControlType.Edit) { edits++; continue; }
                    if (p.ControlType!=ControlType.Button) return "manual";
                    names.Add(p.Name);
                    ids.Add(p.AutomationId);
                    if (ListenButton(p.Name,p.AutomationId)) mic=el;
                }
                string role=ListenHost(labels.ToArray(),textIds.ToArray(),edits,names.ToArray(),ids.ToArray());
                if (role=="meter") { meters++; continue; }
                if (role!="input") return role;
                if (candidate!=null || mic==null) return "manual";
                candidate=mic;
                host=window;
            }
            return meters==1 && candidate!=null ? "invoke" : "manual";
        }
        // The Windows app leaves an empty OpenAI.Skydive.Overlay around
        // after Stop. Its actual controls can live in a sibling WinUI host.
        // Filter native handles before entering UI Automation. A process
        // condition on RootElement.FindAll still waits for unrelated apps.
        // If a selected provider changes under us, fail the entire check.
        // Input methods draw their status bar and candidates from inside the
        // focused app, so they show up as Skydive windows once its edit has
        // focus. Windows marks them with CS_IME. Every other unknown window
        // still blocks the tap.
        static bool InputMethodWindow(IntPtr hwnd) {
            return (GetClassLongPtr(hwnd,-26).ToInt64() & 0x10000)!=0;
        }
        static List<AutomationElement> SkydiveRoots(int pid) {
            var windows=new List<IntPtr>();
            if (pid<=0 || !EnumWindows(delegate(IntPtr hwnd,IntPtr arg) {
                int owner;
                if (IsWindowVisible(hwnd) && !IsIconic(hwnd) &&
                    GetWindowThreadProcessId(hwnd,out owner)!=0 && owner==pid &&
                    !InputMethodWindow(hwnd)) windows.Add(hwnd);
                return true;
            },IntPtr.Zero)) return null;
            var roots=new List<AutomationElement>();
            foreach (var hwnd in windows) {
                int owner;
                if (GetWindowThreadProcessId(hwnd,out owner)==0 || owner!=pid) return null;
                var root=AutomationElement.FromHandle(hwnd);
                if (root==null || root.Current.ProcessId!=pid ||
                    new IntPtr(root.Current.NativeWindowHandle)!=hwnd) return null;
                roots.Add(root);
            }
            return roots;
        }
        // Do not treat a resident window as a live microphone.
        static string InspectListen(PanelState panel, out AutomationElement candidate, out IntPtr host) {
            candidate=null;
            host=IntPtr.Zero;
            if (!panel.present) return "activate";
            if (panel.ambiguous) return InspectPair(panel,out candidate,out host);
            if (panel.window==IntPtr.Zero || panel.voicePid<=0) return "manual";
            var names=new List<string>();
            bool found=false, content=false;
            var controls=new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button),
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Edit),
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Text));
            var roots=SkydiveRoots(panel.voicePid);
            if (roots==null) return "manual";
            foreach (AutomationElement root in roots) {
                var window=new IntPtr(root.Current.NativeWindowHandle);
                if (window==IntPtr.Zero || !IsWindowVisible(window) || IsIconic(window) ||
                    root.Current.IsOffscreen || root.Current.BoundingRectangle.IsEmpty) continue;
                if (window==panel.window) found=true;
                else if (root.Current.ClassName!="WinUIDesktopWin32WindowClass" &&
                    root.Current.ClassName!="OpenAI.Skydive.Overlay") return "manual";
                uint affinity;
                if (!GetWindowDisplayAffinity(window,out affinity) || affinity!=0) return "manual";
                foreach (AutomationElement el in root.FindAll(TreeScope.Descendants,controls)) {
                    if (el.Current.ProcessId!=panel.voicePid || el.Current.IsOffscreen) continue;
                    // A full-screen empty decoration can accompany the small
                    // overlay. Never select controls from a second overlay.
                    if (window!=panel.window && root.Current.ClassName=="OpenAI.Skydive.Overlay") return "manual";
                    content=true;
                    if (el.Current.ControlType!=ControlType.Button) continue;
                    var label=el.Current.Name;
                    names.Add(label);
                    if (ListenButton(label,el.Current.AutomationId)) { candidate=el; host=window; }
                }
            }
            if (!found) return "manual";
            if (!content) return HigherIntegrity(panel.voicePid) ? "restricted" : "activate";
            var action=ListenAction(names.ToArray());
            return action=="invoke" && candidate==null ? "manual" : action;
        }
        public static string ProbeListen() {
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            AutomationElement candidate;
            IntPtr host;
            var panels=Screen.AllScreens.Select(s=>FindPanel(s.Bounds)).Where(p=>p.present).ToArray();
            if (panels.Length==0) return "activate";
            var visible=panels.Where(p=>p.window!=IntPtr.Zero).ToArray();
            if (visible.Length!=1) return "manual";
            return InspectListen(visible[0],out candidate,out host);
        }

        // Retry is deliberately separate from all automatic listen paths.
        // Only a fresh, explicit tap can consume an offer for this exact error.
        static bool RetryLabel(string name) {
            return String.Equals((name??"").Trim(),"Retry",StringComparison.OrdinalIgnoreCase)
                || (name??"").Trim()=="重试";
        }
        static bool UnavailableLabel(string name) {
            switch ((name??"").Trim().TrimEnd('.','。').ToLowerInvariant()) {
                case "skydive is unavailable": case "skydive is temporarily unavailable":
                case "skydive is not available": case "skydive 暂不可用": case "skydive 不可用":
                case "skydive 暂时不可用": case "skydive 当前不可用": return true;
                default: return false;
            }
        }
        public static bool RetryOnly(string[] labels,string[] buttons) {
            return labels.Any(UnavailableLabel) && buttons.Count(RetryLabel)==1 &&
                !buttons.Any(n=>!RetryLabel(n) && ListenAction(new[]{n})=="confirm");
        }
        static bool ContinueLabel(string text) {
            var label=(text??"").Trim();
            return String.Equals(label,"Continue",StringComparison.OrdinalIgnoreCase) || label=="继续";
        }
        // A bare Continue (e.g. permission or billing) is not a paused session.
        // WinUI can expose the caption as one text run or adjacent fragments.
        public static int PausedQuota(string[] labels,string[] buttons) {
            if (buttons.Count(ContinueLabel)!=1 ||
                buttons.Any(n=>!ContinueLabel(n) && ListenAction(new[]{n})=="confirm") ||
                labels.Any(UnavailableLabel)) return 0;
            var text=String.Join(" ",labels.Select(n=>(n??"").Trim())).Replace('％','%');
            var options=System.Text.RegularExpressions.RegexOptions.IgnoreCase |
                System.Text.RegularExpressions.RegexOptions.CultureInvariant;
            if (System.Text.RegularExpressions.Regex.IsMatch(text,
                @"\b(credits?|pay|purchase|upgrade|allow|permission|confirm)\b|购买|付费|点数|授权|确认|允许",options)) return 0;
            var matches=System.Text.RegularExpressions.Regex.Matches(text,
                @"(?:\bPaused\s*[·•∙⋅\-]?\s*(100|[1-9][0-9]?)\s*%\s*of\s+weekly\s+limit\s+left\b|已暂停\s*[·•∙⋅\-]?\s*本周(?:额度|限额)?剩余\s*(100|[1-9][0-9]?)\s*%)",options);
            if (matches.Count!=1) return 0;
            var fields=matches[0].Groups;
            return Int32.Parse(fields[1].Success ? fields[1].Value : fields[2].Value);
        }
        sealed class RetryTarget {
            public int quota;
            public string key;
            public InvokePattern button;
        }
        static RetryTarget FindRetry(Rectangle bounds,bool allowResume) {
            var panel=FindPanel(bounds);
            if (panel.voicePid<=0 || panel.Region(bounds)==null || !Unlocked() ||
                VoiceStatus(panel.voicePid)!="input") return null;
            var roots=SkydiveRoots(panel.voicePid);
            if (roots==null) return null;
            var labels=new List<string>();
            var buttons=new List<string>();
            RetryTarget match=null;
            var controls=new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button),
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Text));
            foreach (AutomationElement root in roots) {
                var window=new IntPtr(root.Current.NativeWindowHandle);
                if (window==IntPtr.Zero || !IsWindowVisible(window) || IsIconic(window) ||
                    root.Current.IsOffscreen || (root.Current.ClassName!="WinUIDesktopWin32WindowClass" &&
                    root.Current.ClassName!="OpenAI.Skydive.Overlay")) continue;
                uint affinity;
                if (!GetWindowDisplayAffinity(window,out affinity) || affinity!=0) continue;
                // The unavailable message and action can be in overlapping
                // WinUI hosts. Both must be inside the one shared panel.
                foreach (AutomationElement el in root.FindAll(TreeScope.Descendants,controls)) {
                    var p=el.Current;
                    var box=p.BoundingRectangle;
                    if (p.ProcessId!=panel.voicePid || p.IsOffscreen || box.IsEmpty ||
                        !panel.area.Contains((int)(box.Left+box.Width/2),(int)(box.Top+box.Height/2))) continue;
                    if (p.ControlType==ControlType.Text) { labels.Add(p.Name); continue; }
                    buttons.Add(p.Name);
                    if (!RetryLabel(p.Name) && !(allowResume && ContinueLabel(p.Name))) continue;
                    object pattern;
                    if (!OnScreen(el,panel.voicePid,window,bounds) ||
                        !el.TryGetCurrentPattern(InvokePattern.Pattern,out pattern)) return null;
                    match=new RetryTarget { key=panel.voicePid+"."+window+"."+Identity(el), button=(InvokePattern)pattern };
                }
            }
            if (match==null) return null;
            if (RetryOnly(labels.ToArray(),buttons.ToArray())) return match;
            if (!allowResume) return null;
            match.quota=PausedQuota(labels.ToArray(),buttons.ToArray());
            if (match.quota==0) return null;
            match.key+=".resume."+match.quota;
            return match;
        }

        sealed class RetryOffer {
            string target;
            public int quota;
            Guid token;
            readonly Stopwatch age=Stopwatch.StartNew();
            public Guid Update(string current) {
                if (current==null) { target=null; token=Guid.Empty; quota=0; }
                else if (target!=current || age.ElapsedMilliseconds>10000) {
                    token=Guid.NewGuid(); target=current;
                }
                age.Restart();
                return token;
            }
            public bool Consume(Guid requested,string current) {
                bool valid=requested!=Guid.Empty && requested==token && current!=null &&
                    current==target && age.ElapsedMilliseconds<=10000;
                Update(null);
                return valid;
            }
        }
        static Guid CheckRetry(RetryOffer offer,Rectangle bounds,Guid request,Func<bool> confirm,bool allowResume=false) {
            var match=FindRetry(bounds,allowResume);
            if (request==Guid.Empty) {
                offer.quota=match==null ? 0 : match.quota;
                return offer.Update(match==null ? null : match.key);
            }
            if (!offer.Consume(request,match==null ? null : match.key) || !confirm()) return Guid.Empty;
            var fresh=FindRetry(bounds,allowResume);
            if (fresh==null || fresh.key!=match.key || !Unlocked()) return Guid.Empty;
            fresh.button.Invoke();
            return request;
        }
        static byte[] ReadRetryBytes(Stream pipe,int size,int timeoutMs=1200) {
            var bytes=new byte[size];
            int offset=0;
            var age=Stopwatch.StartNew();
            while (offset<size) {
                var read=pipe.ReadAsync(bytes,offset,size-offset);
                if (!read.Wait(Math.Max(0,timeoutMs-(int)age.ElapsedMilliseconds)) || read.Result==0)
                    throw new IOException("Retry unavailable");
                offset+=read.Result;
            }
            return bytes;
        }
        static string MicChannel(string grantId) {
            return "khLink.Skydive.Mic." + Process.GetCurrentProcess().SessionId + "." + Guid.Parse(grantId).ToString("N");
        }
        // The manager can tell whether an already running helper is the
        // approved build. These signals never grant control or open a mic.
        internal static string BuildSignal(string grantId,string digest) {
            return @"Local\"+MicChannel(grantId)+".Build."+digest.Replace('/','_');
        }
        internal static string RetireSignal(string grantId) {
            return @"Local\"+MicChannel(grantId)+".Retire";
        }
        internal static string BinaryDigest(FileStream file) {
            using(var sha=System.Security.Cryptography.SHA256.Create()) {
                return Convert.ToBase64String(sha.ComputeHash(file));
            }
        }
        // Both the regular UI and the opt-in local companion use these checks.
        // Never let the caller specify a window, name, coordinates or action.
        // The app opens on the display with the pointer and then stays there,
        // so the next share may find it on another one. Its microphone may be
        // used there too. Nothing about that display goes to the phone.
        static PanelState MicPanel(ref Rectangle bounds) {
            var shared=FindPanel(bounds);
            if (!shared.present || shared.window!=IntPtr.Zero || shared.ambiguous || shared.voicePid<=0) return shared;
            PanelState found=null;
            var area=bounds;
            foreach (var display in Screen.AllScreens) {
                if (display.Bounds==bounds) continue;
                var other=FindPanel(display.Bounds);
                if (other.window==IntPtr.Zero && !other.ambiguous) continue;
                if (found!=null || other.voicePid!=shared.voicePid) return shared;
                found=other;
                area=display.Bounds;
            }
            if (found==null) return shared;
            bounds=area;
            return found;
        }
        // Where to put the pointer so the app opens on the shared display.
        public static Point? PointerTo(Rectangle shared, Point pointer) {
            if (shared.IsEmpty || shared.Contains(pointer)) return null;
            return new Point(shared.Left+shared.Width/2,shared.Top+shared.Height/2);
        }
        static void BringPointer(Rectangle shared) {
            Point pointer;
            if (!GetCursorPos(out pointer)) return;
            var to=PointerTo(shared,pointer);
            if (to!=null) SetCursorPos(to.Value.X,to.Value.Y);
        }
        static string TryUnmute(Rectangle bounds, PanelState panel, Func<bool> confirm, bool checkOnly, Rectangle shared=default(Rectangle)) {
            AutomationElement candidate;
            IntPtr hwnd;
            var action=InspectListen(panel,out candidate,out hwnd);
            if (action!="invoke") return action;
            if (candidate==null || !OnScreen(candidate,panel.voicePid,hwnd,bounds)) return "manual";
            var id=Identity(candidate);
            var current=FindPanel(bounds);
            if (!panel.SameHosts(current) ||
                VoiceStatus(panel.voicePid)!="input" || !SkydiveAudio.DefaultInput()) return "manual";
            IntPtr verified;
            object pattern;
            action=InspectListen(current,out candidate,out verified);
            if (action!="invoke" || candidate==null || verified!=hwnd || id!=Identity(candidate) ||
                !OnScreen(candidate,panel.voicePid,hwnd,bounds) || !candidate.TryGetCurrentPattern(InvokePattern.Pattern,out pattern) ||
                !ListenButton(candidate.Current.Name,candidate.Current.AutomationId) ||
                !Unlocked() || !confirm()) return "manual";
            if (checkOnly) return "verified";
            BringPointer(shared);
            ((InvokePattern)pattern).Invoke();
            return "invoked";
        }
    }
    // One helper per Windows user serves every phone allowed to use voice. It
    // is installed once, after a Windows confirmation, into a directory that
    // normal programs cannot change, and started by a logon task.
    internal static class MicService {
        const string Settings=@"Software\khLink\Skydive";
        internal static readonly string Folder=Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"khLink Skydive");
        internal static string VersionFolder(string digest) {
            return Path.Combine(Folder,BitConverter.ToString(Convert.FromBase64String(digest),0,8).Replace("-","").ToLowerInvariant());
        }
        internal static string Record(string user) { return Path.Combine(Folder,user+".txt"); }
        internal static string TaskName(string user) { return "khLink Skydive Mic "+user; }
        static string Name(string part) {
            using(var current=Process.GetCurrentProcess())
                return @"Local\khLink.Skydive.MicService."+current.SessionId+part;
        }
        internal static string Signal() { return Name(""); }
        internal static string Signal(string digest) { return Name(".Build."+digest.Replace('/','_')); }
        internal static string Retire() { return Name(".Retire"); }
        // The owner's off switch. It needs no elevation in either direction,
        // because turning the installed helper back on grants nothing new.
        internal static bool Disabled() {
            using(var key=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(Settings))
                return key!=null && key.GetValue("MicService") as string=="off";
        }
        internal static void SetDisabled(bool off) {
            using(var key=Microsoft.Win32.Registry.CurrentUser.CreateSubKey(Settings)) {
                if(off) key.SetValue("MicService","off"); else key.DeleteValue("MicService",false);
            }
        }
        internal static string TaskXml(string user,string launcher) {
            return "<?xml version=\"1.0\" encoding=\"UTF-16\"?>\r\n"+
                "<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">"+
                "<RegistrationInfo><Description>khLink Skydive 开麦助手。只为已授权的手机打开 Skydive 听音、重试或继续任务。</Description></RegistrationInfo>"+
                "<Triggers><LogonTrigger><Enabled>true</Enabled><UserId>"+user+"</UserId></LogonTrigger></Triggers>"+
                "<Principals><Principal id=\"Author\"><UserId>"+user+"</UserId><LogonType>InteractiveToken</LogonType>"+
                "<RunLevel>HighestAvailable</RunLevel></Principal></Principals>"+
                "<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>"+
                "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>"+
                "<AllowHardTerminate>true</AllowHardTerminate><StartWhenAvailable>true</StartWhenAvailable>"+
                "<IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>"+
                "<AllowStartOnDemand>true</AllowStartOnDemand><Enabled>true</Enabled><ExecutionTimeLimit>PT0S</ExecutionTimeLimit>"+
                "<Priority>5</Priority><RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure></Settings>"+
                "<Actions Context=\"Author\"><Exec><Command>\""+System.Security.SecurityElement.Escape(launcher)+"\"</Command></Exec></Actions></Task>";
        }
    }
}
