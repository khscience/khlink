namespace KhLink {
    // HKCU is local to this Windows user. Only a local click can create a
    // grant. Its key is the connector's authenticated endpoint/account/PC/phone
    // digest, never a phone-supplied name, command or display index.
    public sealed class SkydiveTrust {
        const string Settings = @"Software\khLink\Skydive";
        const string Store = Settings+@"\TrustedPhones";
        public string Identity, Monitor, Hardware, Created, Id;
        public int Left, Top, Width, Height;
        public bool Control, Voice, FollowPrimary;

        [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
        struct DisplayDevice {
            public int size;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string name;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string description;
            public int flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string id;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string key;
        }
        [DllImport("user32.dll", CharSet=CharSet.Unicode)]
        static extern bool EnumDisplayDevices(string name, uint index, ref DisplayDevice device, uint flags);

        public static string HardwareId(string monitor) {
            var device = new DisplayDevice { size=Marshal.SizeOf(typeof(DisplayDevice)) };
            string active = null;
            for (uint i=0; EnumDisplayDevices(monitor, i, ref device, 1); ++i) {
                if ((device.flags & 1)==0) continue;
                if (active!=null || String.IsNullOrWhiteSpace(device.id)) return null;
                active=device.id;
            }
            return active;
        }
        public static bool Eligible(string identity) {
            return identity!=null && System.Text.RegularExpressions.Regex.IsMatch(identity, @"\A[0-9a-f]{64}\z");
        }
        public bool Matches(string identity, string monitor, Rectangle bounds, string hardware) {
            return Eligible(identity) && Identity==identity && Monitor==monitor && !String.IsNullOrEmpty(hardware)
                && Hardware==hardware && Left==bounds.X && Top==bounds.Y && Width==bounds.Width && Height==bounds.Height;
        }
        public static SkydiveTrust Load(string identity) {
            if (!Eligible(identity)) return null;
            try {
                using (var key=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(Store)) {
                    if (key==null) return null;
                    var raw=key.GetValue(identity) as string;
                    if (String.IsNullOrEmpty(raw)) return null;
                    var grant=new JavaScriptSerializer().Deserialize<SkydiveTrust>(raw);
                    Guid id;
                    return grant.Identity==identity && Guid.TryParse(grant.Id,out id) ? grant : null;
                }
            } catch { return null; }
        }
        public bool Current() {
            var current=Load(Identity);
            return current!=null && current.Id==Id && SameScope(current);
        }
        internal bool SameScope(SkydiveTrust other) {
            return other!=null && Identity==other.Identity && FollowPrimary==other.FollowPrimary &&
                Control==other.Control && Voice==other.Voice &&
                (FollowPrimary ? Control && Voice : Matches(other.Identity,other.Monitor,
                    new Rectangle(other.Left,other.Top,other.Width,other.Height),other.Hardware));
        }
        // Both ends of the local helper channel use the OS primary display.
        // There is no monitor selector in the phone protocol.
        internal Screen ResolveScreen(Screen[] displays) {
            if(FollowPrimary) {
                if(!Control || !Voice || !Eligible(Identity)) return null;
                var primary=displays.Where(d=>d.Primary).ToArray();
                return primary.Length==1 ? primary[0] : null;
            }
            return displays.FirstOrDefault(d=>Matches(Identity,d.DeviceName,d.Bounds,HardwareId(d.DeviceName)));
        }
        // Additional screens have separate local records and helper channels.
        // Only the authenticated phone key can look up a set of grants. Never
        // accept a profile's random storage key as a remote device identity.
        public string PhoneKey, ParentId;
        internal string Phone { get { return PhoneKey ?? Identity; } }
        internal bool Bound() {
            if(PhoneKey==null) return Current();
            var root=Load(PhoneKey);
            return root!=null && root.PhoneKey==null && root.Id==ParentId && Current();
        }
        internal static SkydiveTrust[] Recorded() {
            var rows=new List<SkydiveTrust>();
            using(var key=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(Store)) {
                if(key!=null) foreach(var name in key.GetValueNames()) {
                    var grant=Load(name);
                    if(grant!=null && grant.Bound()) rows.Add(grant);
                }
            }
            return rows.ToArray();
        }
        // The phones the microphone helper may serve.
        internal static SkydiveTrust[] VoiceGrants() {
            return Recorded().Where(g=>g.Control && g.Voice).ToArray();
        }
#if !KHLINK_MIC
        internal static SkydiveTrust[] Profiles(string phone) {
            var root=Load(phone);
            if(root==null || root.PhoneKey!=null) return new SkydiveTrust[0];
            var profiles=new List<SkydiveTrust> {root};
            using(var key=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(Store)) {
                if(key!=null) foreach(var name in key.GetValueNames()) {
                    if(name==phone) continue;
                    var grant=Load(name);
                    if(grant!=null && grant.PhoneKey==phone && grant.ParentId==root.Id)
                        profiles.Add(grant);
                }
            }
            return profiles.ToArray();
        }
        // The owner can change or revoke a phone in a second window. Check
        // all of its screen profiles, even if the root grant was not rotated.
        internal static bool SameProfiles(SkydiveTrust[] before, SkydiveTrust[] now) {
            return before.Length==now.Length && before.All(p=>now.Any(q=>
                p.Id==q.Id && p.PhoneKey==q.PhoneKey && p.ParentId==q.ParentId && p.SameScope(q)));
        }
        internal static SkydiveTrust SelectProfile(string phone,Screen[] displays,out Screen selected) {
            selected=null;
            SkydiveTrust choice=null;
            var profiles=Profiles(phone);
            foreach(var p in profiles) {
                var screen=p.ResolveScreen(displays);
                if(screen==null) continue;
                if(choice!=null) { selected=null; return null; }
                selected=screen; choice=p;
            }
            return choice!=null && choice.Bound() ? choice : null;
        }
        // Older versions asked Windows again at each logon for one chosen
        // phone. Only read to offer the one-time setup to those owners.
        const string StartupKey="MicAtStartup";
        static string StartupPreference() {
            using (var key=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(Settings)) {
                return key==null ? "" : key.GetValue(StartupKey) as string ?? "";
            }
        }
        static void ClearStartupPreference() {
            using(var key=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(Settings,true))
                if(key!=null) key.DeleteValue(StartupKey,false);
        }
        static string Digest(FileStream file) {
            return SkydiveShare.BinaryDigest(file);
        }
        // Serialize local writes with revoke and re-pair. The mutex is never
        // held across a dialog, a UAC request or an IPC wait.
        static T WriteTrust<T>(Func<T> action) {
            using(var guard=new Mutex(false,@"Local\khLink.Skydive.TrustWrite")) {
                try { if(!guard.WaitOne(1500)) throw new TimeoutException(); }
                catch(AbandonedMutexException) {}
                try {return action();} finally {guard.ReleaseMutex();}
            }
        }
#endif
        internal static bool Sharing() {
            int session;
            using(var current=Process.GetCurrentProcess()) session=current.SessionId;
            foreach(var process in Process.GetProcessesByName("powershell")) {
                using(process) {
                    try {if(process.SessionId==session &&
                        process.MainWindowTitle=="khLink  ·  Skydive") return true;}
                    catch(InvalidOperationException) {}
                }
            }
            return false;
        }
#if !KHLINK_MIC
        // Never prompts. An owner who had opted in to the older per-logon
        // prompt gets the manager once per logon until the setup is done.
        public static string OnDesktopStart(string host) {
            try {
                if(StartupPreference().Length==0) return "off";
                if(InstalledMic()!=null) { ClearStartupPreference(); return "installed"; }
                return VoiceGrants().Length==0 ? "revoked" : "changed";
            } catch { return "failed"; }
        }
        static string UserSid() {
            using(var user=System.Security.Principal.WindowsIdentity.GetCurrent()) return user.User.Value;
        }
        static string InstalledMic() {
            try {
                var digest=File.ReadAllText(MicService.Record(UserSid())).Trim();
                return File.Exists(Path.Combine(MicService.VersionFolder(digest),"khLink-SkydiveMic.exe")) ? digest : null;
            }
            catch(IOException) {return null;}
            catch(UnauthorizedAccessException) {return null;}
            catch(FormatException) {return null;}
        }
        internal static string MicState(string host) {
            string digest;
            using(var file=File.OpenRead(host)) digest=Digest(file);
            var installed=InstalledMic();
            if(installed==null) return "missing";
            if(MicService.Disabled()) return "off";
            if(installed!=digest) return "update";
            return SkydiveShare.MicServiceRunning(digest) ? "ready" : "stopped";
        }
        // A standard account has no elevated token of its own, so the helper
        // could not reach Skydive there even with an administrator's password.
        internal static bool CanElevate() {
            using(var user=System.Security.Principal.WindowsIdentity.GetCurrent())
                return SkydiveShare.CanElevate(user);
        }
        static Process Launch(string host,string args) {
            return Process.Start(new ProcessStartInfo(host,args) {
                UseShellExecute=true,Verb="runas",WorkingDirectory=Environment.SystemDirectory });
        }
        static bool StartInstalled() {
            using(var p=Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"schtasks.exe"),
                "/run /tn \""+MicService.TaskName(UserSid())+"\"") {
                UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Environment.SystemDirectory }))
                return p.WaitForExit(8000) && p.ExitCode==0;
        }
        static bool AwaitMic(string digest) {
            for(int i=0;i<80;++i) {
                if(SkydiveShare.MicServiceRunning(digest)) return true;
                Thread.Sleep(100);
            }
            return false;
        }
        // Windows asks only if this build is not installed yet. Keep the file
        // pinned across the prompt. The installer checks the same digest.
        static bool EnableMic(string host,string expected) {
            using(var binary=File.OpenRead(host)) {
                var digest=Digest(binary);
                if(digest!=expected) return false;
                bool wasOff=MicService.Disabled();
                if(InstalledMic()==digest) {
                    MicService.SetDisabled(false);
                    if(SkydiveShare.MicServiceRunning(digest) || (StartInstalled() && AwaitMic(digest))) return true;
                    // The task was removed or damaged. Set it up again.
                }
                MicService.SetDisabled(false);
                try {
                    using(var process=Launch(host,"install "+UserSid()+" "+digest))
                        if(!process.WaitForExit(60000) || process.ExitCode!=0) return false;
                } catch(System.ComponentModel.Win32Exception) {
                    if(wasOff) MicService.SetDisabled(true);
                    throw;
                }
                ClearStartupPreference();
                return AwaitMic(digest);
            }
        }
        // The consent dialog offers the setup only when it was never done. An
        // owner who switched the helper off, or has an update waiting, decides
        // in the manager.
        internal static bool OffersMic(string host) {
            try { return File.Exists(host) && MicState(host)=="missing" && CanElevate(); }
            catch { return false; }
        }
        internal static bool EnableOffered(string host) {
            string digest;
            using(var file=File.OpenRead(host)) digest=Digest(file);
            return EnableMic(host,digest);
        }
        // For the uninstaller. Does nothing if the helper was never set up.
        // The helper also stops by itself once khLink is gone.
        public static void RemoveMic(string host) {
            if(InstalledMic()==null) return;
            MicService.SetDisabled(true);
            try { using(var process=Launch(host,"uninstall "+UserSid())) process.WaitForExit(30000); }
            catch(System.ComponentModel.Win32Exception) {}
        }
        // Only reached from the local manager after the owner confirms the
        // selected phone. Re-read under the same lock used for revocations.
        internal SkydiveTrust AuthorizePrimary() {
            return WriteTrust(delegate {
                if(!Bound()) return null;
                if(FollowPrimary) return this;
                var profiles=Profiles(Phone);
                if(!profiles.Any(p=>p.Id==Id && p.Identity==Identity)) return null;
                var grant=new SkydiveTrust {Identity=Phone, Id=Guid.NewGuid().ToString("D"),
                    Monitor="primary", Created=DateTime.Now.ToString("yyyy-MM-dd HH:mm"),
                    Control=true, Voice=true, FollowPrimary=true};
                using(var key=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(Store,true)) {
                    if(key==null) return null;
                    foreach(var extra in profiles.Skip(1)) key.DeleteValue(extra.Identity,false);
                    key.SetValue(Phone,new JavaScriptSerializer().Serialize(grant));
                }
                return grant.Bound() ? grant : null;
            });
        }
        public static SkydiveTrust Remember(string identity, Screen screen, bool control, bool voice) {
            return SaveDisplay(identity,screen,control,voice,null);
        }
        internal static SkydiveTrust SaveDisplay(string identity, Screen screen, bool control, bool voice, string retainId,
            SkydiveTrust[] expected=null) {
            if (!Eligible(identity)) return null;
            var hardware=HardwareId(screen.DeviceName);
            if (String.IsNullOrEmpty(hardware)) return null;
            var bounds=screen.Bounds;
            var grant=new SkydiveTrust { Identity=identity, Monitor=screen.DeviceName, Hardware=hardware,
                Left=bounds.X, Top=bounds.Y, Width=bounds.Width, Height=bounds.Height,
                Control=control, Voice=voice, Created=DateTime.Now.ToString("yyyy-MM-dd HH:mm"), Id=Guid.NewGuid().ToString() };
            try {
                return WriteTrust(delegate {
                    var profiles=Profiles(identity);
                    // Check under the write lock, including the first-time
                    // case where the dialog originally saw no grants at all.
                    if(expected!=null && !SameProfiles(expected,profiles)) return null;
                    using (var key=Microsoft.Win32.Registry.CurrentUser.CreateSubKey(Store)) {
                        if(retainId!=null) {
                            if(profiles.Length==0 || profiles[0].FollowPrimary || profiles[0].Id!=retainId ||
                                profiles.Any(p=>p.Matches(p.Identity,screen.DeviceName,bounds,hardware))) return null;
                            grant.PhoneKey=identity;
                            grant.ParentId=retainId;
                            // Keep the same short label in existing helper trays.
                            grant.Identity=identity.Substring(0,8)+Guid.NewGuid().ToString("N")+Guid.NewGuid().ToString("N").Substring(8);
                            if(key.GetValue(grant.Identity)!=null) return null;
                        } else {
                            if(Load(identity)!=null && profiles.Length==0) return null;
                            foreach(var prior in profiles.Skip(1)) {
                                key.DeleteValue(prior.Identity,false);
                            }
                        }
                        key.SetValue(grant.Identity,new JavaScriptSerializer().Serialize(grant));
                    }
                    return grant.Bound() ? grant : null;
                });
            } catch { return null; }
        }
        public bool Forget() {
            try {
                return WriteTrust(delegate {
                    if(!Bound()) return Load(Identity)==null;
                    var all=Profiles(Phone);
                    using (var key=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(Store,true)) {
                        if (key!=null) foreach(var p in all.Reverse()) {
                            key.DeleteValue(p.Identity,false);
                        }
                    }
                    return all.All(p=>Load(p.Identity)==null);
                });
            } catch { return false; }
        }
        internal static SkydiveTrust[] ListedGrants(string selectedGrant) {
            return Recorded().Where(g=>String.IsNullOrEmpty(selectedGrant) || g.Id==selectedGrant).OrderByDescending(g=>g.Created).ThenBy(g=>g.Identity).ToArray();
        }
        // A shortcut from an active share lists only that phone, even if its
        // grant was revoked while the window was opening.
        public static void Manage(string micHost, string selectedGrant = null) {
            SkydiveShare.ShowManager(micHost,selectedGrant);
        }
#endif
    }
#if !KHLINK_MIC
    public sealed partial class SkydiveShare {
        internal static bool MicIsRunning(string grantId) {
            return MicSignal(@"Local\"+MicChannel(grantId));
        }
        // Informational only. A version signal never authorizes a voice request.
        internal static bool MicSupportsRest(string grantId) {
            return MicSignal(@"Local\"+MicChannel(grantId)+MicCapability);
        }
        internal static bool MicServiceRunning(string digest) {
            return MicSignal(MicService.Signal()) && MicSignal(MicService.Signal(digest));
        }
        internal static bool CanElevate(System.Security.Principal.WindowsIdentity user) {
            if(new System.Security.Principal.WindowsPrincipal(user).IsInRole(
                System.Security.Principal.WindowsBuiltInRole.Administrator)) return true;
            var data=Marshal.AllocHGlobal(4);
            try {
                int size;
                // TokenElevationType: 3 is the filtered token of an administrator.
                return GetTokenInformation(user.Token,18,data,4,out size) && Marshal.ReadInt32(data)==3;
            } finally { Marshal.FreeHGlobal(data); }
        }
        static bool MicSignal(string name) {
            try {
                using(var armed=EventWaitHandle.OpenExisting(name,
                    System.Security.AccessControl.EventWaitHandleRights.Synchronize)) return armed.WaitOne(0);
            } catch(WaitHandleCannotBeOpenedException) {return false;}
        }
        public static bool FirstMicStart() {
            // TokenStatistics.AuthenticationId identifies a logon, unlike a
            // terminal session number which Windows can reuse after sign-out.
            string id;
            using(var user=System.Security.Principal.WindowsIdentity.GetCurrent()) {
                int size;
                GetTokenInformation(user.Token,10,IntPtr.Zero,0,out size);
                if(size<16 || size>4096) return false;
                var data=Marshal.AllocHGlobal(size);
                try {
                    if(!GetTokenInformation(user.Token,10,data,size,out size)) return false;
                    id=Marshal.ReadInt64(data,8).ToString("X16");
                } finally { Marshal.FreeHGlobal(data); }
            }
            using(var guard=new Mutex(false,@"Local\khLink.Skydive.MicStartup."+id)) {
                try { if(!guard.WaitOne(0)) return false; }
                catch(AbandonedMutexException) { }
                try {
                    using(var seen=Microsoft.Win32.Registry.CurrentUser.CreateSubKey(
                        @"Software\khLink\Skydive\MicLogons",Microsoft.Win32.RegistryKeyPermissionCheck.Default,
                        Microsoft.Win32.RegistryOptions.Volatile)) {
                        if(seen.GetValue(id)!=null) return false;
                        seen.SetValue(id,1);
                        return true;
                    }
                } finally { guard.ReleaseMutex(); }
            }
        }
    }
#endif
}
