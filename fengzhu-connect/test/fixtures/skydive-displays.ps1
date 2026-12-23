# Synthetic grants only. Never show a consent window, pull a frame or open voice.
$ErrorActionPreference='Stop'
$scripts=Resolve-Path "$PSScriptRoot\..\..\scripts"
$wpf=Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'WPF'
$refs=@('System','System.Core','System.Drawing','System.Windows.Forms','System.Web.Extensions',
    "$wpf\UIAutomationClient.dll","$wpf\UIAutomationTypes.dll","$wpf\WindowsBase.dll")
$parts='SkydiveShare.cs','SkydiveMic.cs','SkydiveTrust.cs','SkydivePanel.cs','SkydiveAudio.cs'
$source=($parts|ForEach-Object {Get-Content -Raw -Encoding UTF8 -LiteralPath "$scripts\$_"}) -join [Environment]::NewLine
$settings='Software\khLink\SkyTest'+[guid]::NewGuid().ToString('N')
$source=$source.Replace('Software\khLink\Skydive',$settings)
if($source.Contains('Software\khLink\Skydive')){throw 'fixture not isolated'}
# Never reach the real helper setup or its Windows prompt from here.
$source=$source.Replace('SkydiveTrust.OffersMic(MicHost)','offerHelper').Replace('SkydiveTrust.EnableOffered(MicHost);','FixtureEnable();').Replace('(askingWindows || Unlocked())','(askingWindows || desktopVisible)').Replace('i<20 && !Unlocked()','i<20 && !desktopVisible')
if($source.Contains('EnableOffered(MicHost)') -or !$source.Contains('FixtureEnable()')){throw 'helper setup not isolated'}
$source+=@'
namespace KhLink {
    public sealed partial class SkydiveShare {
        static void Expect(bool pass,string test) {
            if(!pass) throw new Exception("failed: "+test);
            Console.WriteLine("PASS "+test);
        }
        static bool offerHelper, refuse;
        static volatile bool desktopVisible=true;
        static int setups;
        static readonly ManualResetEvent answer=new ManualResetEvent(false);
        static void FixtureEnable() {
            setups++;
            desktopVisible=false;
            answer.WaitOne(5000);
            desktopVisible=true;
            if(refuse) throw new System.ComponentModel.Win32Exception(1223);
        }
        static void Pump(Func<bool> done) {
            for(int i=0;i<300 && !done();i++) { Application.DoEvents(); Thread.Sleep(10); }
        }
        static void VerifyHelperOffer() {
            offerHelper=true;
            foreach(var decline in new[] {false,true}) {
                refuse=decline; setups=0; answer.Reset();
                using(var card=new SkydiveShare("000000",new String(decline ? '1' : '2',64))) {
                    var handle=card.Handle;
                    card.enable.Checked=card.mic.Checked=true;
                    Expect(card.route.Text.Contains("记住手机"),"voice without remembering explains what is missing");
                    card.remember.Checked=true;
                    Expect(card.route.Text.Contains("一次确认"),"the Windows prompt is announced before it appears");
                    card.ConfirmDisplay();
                    Pump(()=>setups==1 && !desktopVisible);
                    Expect(setups==1 && !card.granted && card.Valid() && !card.mic.Enabled,"nothing is shared while Windows asks");
                    card.ConfirmDisplay();
                    answer.Set();
                    Pump(()=>card.granted);
                    Expect(card.granted && setups==1 && card.voiceAllowed && card.mic.Enabled && card.CanRequestListen(),
                        decline ? "declining still shares" : "one click shares after the answer");
                    desktopVisible=false;
                    Expect(!card.Valid(),"a locked desktop still ends the share");
                    desktopVisible=true;
                    card.trust.Forget();
                }
            }
            setups=0;
            using(var once=new SkydiveShare("000000",new String('3',64))) {
                once.enable.Checked=once.mic.Checked=true;
                once.ConfirmDisplay();
                Expect(once.granted && setups==0,"a one-time share never installs anything");
            }
            using(var view=new SkydiveShare("000000",new String('4',64))) {
                view.mic.Checked=view.remember.Checked=true;
                view.ConfirmDisplay();
                Expect(view.granted && setups==0,"a phone without control needs no helper");
                view.trust.Forget();
            }
            offerHelper=false;
        }
        static void SimulateOtherScreen(SkydiveTrust grant, bool changed) {
            var d=Screen.PrimaryScreen;
            grant.Hardware=changed ? "test-virtual-monitor" : SkydiveTrust.HardwareId(d.DeviceName);
            grant.Monitor=changed ? "test-monitor" : d.DeviceName;
            using(var k=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\khLink\SkyTestROOT\TrustedPhones",true)) {
                k.SetValue(grant.Identity,new JavaScriptSerializer().Serialize(grant));
            }
        }
        public static void VerifyDisplays() {
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            VerifyHelperOffer();
            var d=Screen.PrimaryScreen;
            var key=new String('a',64);
            var other=new String('b',64);
            // Local test instance only. No window is shown, no connector is
            // attached, and the store is replaced with a temporary registry key.
            var testKey=new String('c',64);
            using(var pending=new SkydiveShare("000000",testKey)) {
                Expect(pending.countdown.Text.Contains(" 60 ") &&
                    !pending.countdown.Bounds.IntersectsWith(pending.badge.Bounds),"countdown keeps verification code clear");
                pending.UpdateCountdown(50999);
                Expect(pending.countdown.Text.Contains(" 10 ") && pending.countdown.ForeColor==Coral,
                    "last ten seconds are visible");
                Expect(!pending.granted && !pending.enable.Checked && !pending.mic.Checked && !pending.remember.Checked &&
                    pending.AcceptButton==null,"no implicit consent or default submit");
                Expect(pending.allow.Enabled && pending.ClientRectangle.Contains(pending.allow.Bounds) &&
                    !pending.cancel.Bounds.IntersectsWith(pending.allow.Bounds) &&
                    pending.enable.TabIndex<pending.mic.TabIndex && pending.mic.TabIndex<pending.remember.TabIndex &&
                    pending.remember.TabIndex<pending.allow.TabIndex,"pointer targets and tab order");
                pending.enable.Checked=pending.mic.Checked=pending.remember.Checked=true;
                pending.ConfirmDisplay();
                var saved=SkydiveTrust.Load(testKey);
                Expect(pending.granted && !pending.allow.Enabled && saved!=null && saved.Control && saved.Voice &&
                    !saved.FollowPrimary && pending.CanRequestListen(),"isolated button handler remembers only selected scope");
                pending.ConfirmDisplay();
                Expect(!pending.IsDisposed && saved.Bound() && !pending.listenRequested &&
                    !pending.transmitting,"second event does not repeat or disconnect");
            }
            // A request can be waiting while the owner uses the manager on
            // the same desktop. The older dialog must never undo that choice.
            var phone=new String('d',64);
            var fixedScreen=SkydiveTrust.Remember(phone,d,true,true);
            SimulateOtherScreen(fixedScreen,true);
            using(var stale=new SkydiveShare("000000",phone)) {
                stale.ResumeTrusted("000000");
                stale.remember.Checked=true;
                var full=fixedScreen.AuthorizePrimary();
                stale.ConfirmDisplay();
                Expect(full!=null && full.Bound() && !stale.granted && !stale.allow.Enabled,
                    "pending fixed consent cannot downgrade a newer follow-primary grant");
                Expect(stale.info.Text.Contains("\u91cd\u65b0\u8fde\u63a5"),"obsolete consent explains how to reconnect");
                Expect(full.Forget(),"remove isolated full grant");
            }
            using(var first=new SkydiveShare("000000",phone)) {
                first.ResumeTrusted("000000");
                first.remember.Checked=true;
                var concurrent=SkydiveTrust.Remember(phone,d,true,true);
                first.ConfirmDisplay();
                Expect(!first.granted && concurrent.Bound(),"older first-time prompt cannot replace a new grant");
                SimulateOtherScreen(concurrent,true);
                using(var pending=new SkydiveShare("000000",phone)) {
                    pending.ResumeTrusted("000000");
                    pending.remember.Checked=true;
                    Expect(concurrent.Forget(),"revoke while consent is open");
                    pending.ConfirmDisplay();
                    Expect(!pending.granted && SkydiveTrust.Load(phone)==null,"pending consent cannot restore revoked rights");
                }
            }
            using(var delayed=new SkydiveShare("000000",phone)) {
                var later=SkydiveTrust.Remember(phone,d,true,true);
                delayed.ResumeTrusted("000000");
                Expect(!delayed.granted && delayed.consentChanged && later.Bound(),
                    "a grant added between begin and first pull requires a fresh request");
                later.Forget();
            }
            var root=SkydiveTrust.Remember(key,d,true,true);
            if(root==null) throw new Exception("test display unavailable");
            SimulateOtherScreen(root,true);
            using(var form=new SkydiveShare("000000",key)) {
                form.ResumeTrusted("000000");
                Expect(!form.granted && form.priorGrant==root.Id && !form.keepScreens.Checked,"different display requires explicit permission");
                Expect(form.remember.Text.Contains(key.Substring(0,8)) && !form.remember.Text.Contains(key),
                    "screen change keeps the short phone id for checking against the local manager");
                form.remember.Checked=true;
                Expect(form.ClientRectangle.Contains(form.allow.Bounds) && form.keepScreens.Bottom<form.allow.Top,"additional opt-in fits");
                form.keepScreens.Checked=true;
                form.remember.Checked=false;
                Expect(!form.keepScreens.Checked,"cancellation resets retention");
            }
            Expect(SkydiveTrust.SaveDisplay(other,d,true,true,root.Id)==null,"another phone cannot reuse approval");
            var beforeAdd=SkydiveTrust.Profiles(key);
            var second=SkydiveTrust.SaveDisplay(key,d,false,false,root.Id,beforeAdd);
            Expect(second!=null && second.Id!=root.Id && second.Phone==key && second.Bound() && root.Bound(),"two independently authorized screens");
            Expect(SkydiveTrust.SaveDisplay(key,d,true,true,null,beforeAdd)==null && root.Bound() && second.Bound(),
                "a concurrent second display survives a stale replacement under the write lock");
            Expect(SkydiveTrust.Profiles(second.Identity).Length==0,"local profile key is not a phone");
            Expect(SkydiveTrust.SaveDisplay(key,d,true,true,root.Id)==null,"no duplicate or silent scope upgrade");
            using(var form=new SkydiveShare("000000",key)) {
                form.ResumeTrusted("000000");
                Expect(form.granted && !form.control && !form.voiceAllowed && form.trust.Id==second.Id,"second display restores only its own rights");
            }
            SimulateOtherScreen(root,false);
            using(var form=new SkydiveShare("000000",key)) {
                form.ResumeTrusted("000000");
                Expect(!form.granted,"ambiguous profile rejected");
            }
            SimulateOtherScreen(second,true);
            using(var form=new SkydiveShare("000000",key)) {
                form.ResumeTrusted("000000");
                Expect(form.granted && form.control && form.voiceAllowed && form.trust.Id==root.Id,"original display keeps original rights");
                Expect(second.Forget() && !root.Bound() && !second.Bound() && !form.Valid(),"revoking from second profile ends both");
            }
            var third=SkydiveTrust.Remember(key,d,true,true);
            SimulateOtherScreen(third,true);
            var fourth=SkydiveTrust.SaveDisplay(key,d,true,true,third.Id);
            var replacement=SkydiveTrust.Remember(key,d,false,false);
            Expect(replacement.Bound() && !third.Bound() && !fourth.Bound(),"replacement discards previous grants");
            Expect(SkydiveTrust.SaveDisplay(key,d,true,true,third.Id)==null && fourth.Forget() && replacement.Bound(),"stale dialog cannot overwrite replacement");
            var neighbor=SkydiveTrust.Remember(other,d,false,false);
            SimulateOtherScreen(replacement,true);
            Expect(!replacement.FollowPrimary && replacement.ResolveScreen(Screen.AllScreens)==null,"fixed grants keep their screen restriction");
            var any=replacement.AuthorizePrimary();
            Expect(any!=null && any.FollowPrimary && any.Control && any.Voice && any.Bound() &&
                any.Phone==key && any.Id!=replacement.Id,"explicit full scope rotates the selected grant");
            Expect(neighbor.Bound() && !neighbor.FollowPrimary && !neighbor.Voice && !neighbor.Control,"another phone is unchanged");
            Expect(replacement.AuthorizePrimary()==null && !replacement.Bound(),"stale selection cannot grant full scope");
            Expect(any.ResolveScreen(new Screen[0])==null && any.ResolveScreen(new[]{d,d})==null,"requires one primary screen");
            Expect(any.ResolveScreen(Screen.AllScreens).DeviceName==d.DeviceName,"follows the actual primary display after switching");
            var tampered=SkydiveTrust.Load(key);
            tampered.FollowPrimary=false;
            Expect(!tampered.Current() && !tampered.SameScope(any),"same id cannot change screen scope");
            Expect(SkydiveTrust.SaveDisplay(key,d,true,true,any.Id)==null,"cannot add ambiguous fixed profile to follow mode");
            using(var form=new SkydiveShare("000000",key)) {
                Expect(!form.granted && !form.CanRequestListen(),"full grant still requires a fresh authenticated request");
                form.ResumeTrusted("000000");
                Expect(form.granted && form.CanRequestListen() && form.monitor==d.DeviceName &&
                    !form.listenRequested && !form.transmitting,"restoring a full grant does not start the microphone");
                Expect(any.Forget() && !form.Valid() && neighbor.Bound(),"revocation ends only this phone's access");
            }
        }
    }
}
'@.Replace('Software\khLink\SkyTestROOT',$settings)
try {
    Add-Type -ReferencedAssemblies $refs -TypeDefinition $source
    [KhLink.SkydiveShare]::VerifyDisplays()
} finally {
    if($settings -cmatch '^Software\\khLink\\SkyTest[0-9a-f]{32}$') {
        [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($settings,$false)
    }
}
