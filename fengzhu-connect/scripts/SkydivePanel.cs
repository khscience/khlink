namespace KhLink {
    // Keep the consent and stop actions native keyboard-accessible controls.
    // Only their surfaces are custom drawn. Coordinates below are 96-DPI units.
    public sealed partial class SkydiveShare {
        static readonly Color Ink=Color.FromArgb(18,32,48), Slate=Color.FromArgb(34,51,70),
            Mint=Color.FromArgb(108,232,206), Muted=Color.FromArgb(176,194,213),
            Raised=Color.FromArgb(52,72,94), White=Color.FromArgb(244,248,253), Coral=Color.FromArgb(255,161,166);
        readonly SkyButton details = new SkyButton { Visible=false, AccessibleName="展开共享详情" };
        readonly SkyButton micSettings = new SkyButton { Visible=false, Text="开麦助手", AccessibleName="当前手机的开麦助手" };
        Process micManager;
        readonly SkyButton picker = new SkyButton { ScreenChoice=true };
        readonly ContextMenuStrip monitors = new ContextMenuStrip { BackColor=Slate, ForeColor=White, ShowImageMargin=false, ShowCheckMargin=true, Renderer=new ToolStripProfessionalRenderer(new DarkMenu()) };
        // The stock hover color is pale blue, unreadable under white text.
        sealed class DarkMenu : ProfessionalColorTable {
            public override Color MenuItemSelected { get { return Raised; } }
            public override Color MenuItemBorder { get { return Raised; } }
            public override Color MenuBorder { get { return Raised; } }
            public override Color ToolStripDropDownBackground { get { return Slate; } }
            public override Color ImageMarginGradientBegin { get { return Slate; } }
            public override Color ImageMarginGradientMiddle { get { return Slate; } }
            public override Color ImageMarginGradientEnd { get { return Slate; } }
            public override Color CheckBackground { get { return Mint; } }
            public override Color CheckSelectedBackground { get { return Mint; } }
        }
        int selectedScreen;
        readonly Label badge = new Label { TextAlign=ContentAlignment.MiddleCenter };
        readonly Label note = new Label();
        readonly Label countdown = new Label { TextAlign=ContentAlignment.MiddleCenter, ForeColor=Muted };
        void UpdateCountdown(long elapsed) {
            if(granted) return;
            long seconds=Math.Max(0L,(ConsentMs-elapsed+999)/1000);
            string remaining="剩余 "+seconds+" 秒";
            if(countdown.Text==remaining) return;
            countdown.ForeColor=seconds<=10 ? Coral : Muted;
            countdown.Text=remaining;
        }
        float density=1;
        bool expanded, canSpeak, activeVoice;
        int inputPeak;
        readonly int[] trail=new int[12];
        // Only expose a quantized peak to the UI. No audio buffers or extra
        // animation timers on the captured desktop.
        void Meter(byte[] block) {
            int peak=0;
            for(int i=0;i<block.Length;i+=2)
                peak=Math.Max(peak,Math.Abs((int)BitConverter.ToInt16(block,i)));
            int value=Math.Min(9,(int)Math.Sqrt(peak/210.0));
            if(value>Volatile.Read(ref inputPeak)) Interlocked.Exchange(ref inputPeak,value);
        }
        int displayNumber;
        Rectangle work;
        Point? drag;
        int Px(int value) { return (int)Math.Round(value*density); }

        static GraphicsPath RoundBox(Rectangle rect, int radius) {
            var p=new GraphicsPath();
            int d=2*radius;
            p.AddArc(rect.Left,rect.Top,d,d,180,90);
            p.AddArc(rect.Right-d,rect.Top,d,d,270,90);
            p.AddArc(rect.Right-d,rect.Bottom-d,d,d,0,90);
            p.AddArc(rect.Left,rect.Bottom-d,d,d,90,90);
            p.CloseFigure();
            return p;
        }
        static void Tile(Graphics g, Rectangle rect, int radius, Color color) {
            using(var path=RoundBox(rect,radius))
            using(var brush=new SolidBrush(color)) g.FillPath(brush,path);
        }
        sealed class SkyButton : Button {
            public bool Arrow, Open, Stop, ScreenChoice, IconOnly;
            public Color Around=Ink;
            public SkyButton() {
                DoubleBuffered=true; Cursor=Cursors.Hand;
                FlatStyle=FlatStyle.Flat; FlatAppearance.BorderSize=0;
                UseVisualStyleBackColor=false;
                BackColor=Slate; ForeColor=White;
            }
            protected override void OnPaint(PaintEventArgs e) {
                var g=e.Graphics;
                g.Clear(Around);
                g.SmoothingMode=SmoothingMode.AntiAlias;
                if(!Enabled && !Arrow && !ScreenChoice && !IconOnly) {
                    // Waiting or unavailable, clearly not the thing to press.
                    Tile(g,ClientRectangle,Math.Max(6,Height/3),Around==Ink ? Slate : Raised);
                    TextRenderer.DrawText(g,Text,Font,ClientRectangle,Muted,TextFormatFlags.HorizontalCenter|
                        TextFormatFlags.VerticalCenter|TextFormatFlags.NoPrefix|TextFormatFlags.SingleLine);
                    return;
                }
                bool hot=ClientRectangle.Contains(PointToClient(Cursor.Position));
                int r=Math.Max(6,Height/3);
                var fill=hot && Capture ? ControlPaint.Dark(BackColor,.12f) :
                    hot ? ControlPaint.Light(BackColor,.12f) : BackColor;
                Tile(g,ClientRectangle,r,fill);
                var rect=ClientRectangle;
                if (Arrow || ScreenChoice) {
                    if(ScreenChoice) {
                        rect.Inflate(-Height/3,0);
                        rect.Width-=Height;
                        TextRenderer.DrawText(g,Text,Font,rect,ForeColor,
                            TextFormatFlags.VerticalCenter|TextFormatFlags.NoPrefix|TextFormatFlags.SingleLine|TextFormatFlags.EndEllipsis);
                    }
                    float centerX=ScreenChoice ? Width-Height*.55f : Width*.5f;
                    float y=Height*.50f, h=Height*.07f*(Open ? -1 : 1);
                    using(var pen=new Pen(ForeColor,Math.Max(1.6f,Height*.05f))) {
                        pen.StartCap=pen.EndCap=LineCap.Round;
                        g.DrawLines(pen,new[]{new PointF(centerX-Height*.14f,y-h),new PointF(centerX,y+h),new PointF(centerX+Height*.14f,y-h)});
                    }
                } else {
                    if (Stop) {
                        int side=IconOnly ? Height*2/5 : Height/4;
                        Tile(g,new Rectangle(IconOnly ? (Width-side)/2 : Height/3,(Height-side)/2,side,side),Math.Max(1,side/4),ForeColor);
                        rect.X+=Height/2; rect.Width-=Height/2;
                    }
                    if(!IconOnly) TextRenderer.DrawText(g,Text,Font,rect,ForeColor,
                        TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPrefix|TextFormatFlags.SingleLine);
                }
                if(Focused && ShowFocusCues) ControlPaint.DrawFocusRectangle(g,Rectangle.Inflate(ClientRectangle,-4,-4),ForeColor,BackColor);
            }
        }

        sealed class SkySwitch : CheckBox {
            public SkySwitch() {
                SetStyle(ControlStyles.UserPaint|ControlStyles.OptimizedDoubleBuffer,true);
                AutoSize=false; Cursor=Cursors.Hand; ForeColor=White;
            }
            protected override void OnCheckedChanged(EventArgs e) { base.OnCheckedChanged(e); Invalidate(); }
            protected override void OnPaint(PaintEventArgs e) {
                var g=e.Graphics;
                g.Clear(Ink); g.SmoothingMode=SmoothingMode.AntiAlias;
                int h=Height*5/9, w=h*9/5, top=(Height-h)/2;
                Tile(g,new Rectangle(Width-w,top,w,h),h/2,Checked ? Mint : Color.FromArgb(72,91,110));
                int pad=Math.Max(2,h/8);
                using(var brush=new SolidBrush(Checked ? Ink : White))
                    g.FillEllipse(brush,Width-(Checked ? h : w)+pad,top+pad,h-2*pad,h-2*pad);
                int status=Math.Min(Height,Width/6);
                TextRenderer.DrawText(g,Text,Font,new Rectangle(0,0,Width-w-pad*3-status,Height),ForeColor,
                    TextFormatFlags.NoPadding|TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis|TextFormatFlags.SingleLine);
                TextRenderer.DrawText(g,Checked ? "开" : "关",Font,
                    new Rectangle(Width-w-pad*2-status,0,status,Height),Checked ? Mint : Muted,
                    TextFormatFlags.HorizontalCenter|TextFormatFlags.NoPadding|TextFormatFlags.VerticalCenter|TextFormatFlags.SingleLine);
                if(Focused && ShowFocusCues) ControlPaint.DrawFocusRectangle(g,ClientRectangle,White,Ink);
            }
        }

        void Card(int w,int h) {
            ClientSize = new Size(Px(w),Px(h));
            var old=Region;
            using(var path=RoundBox(ClientRectangle,Px(granted && !expanded ? 14 : 18))) Region=new Region(path);
            if(old!=null) old.Dispose();
            Invalidate();
        }
        protected override void OnPaint(PaintEventArgs e) {
            base.OnPaint(e);
            var g=e.Graphics;
            g.SmoothingMode=SmoothingMode.AntiAlias;
            using(var edge=new Pen(Color.FromArgb(57,78,97),Math.Max(1,density)))
            using(var path=RoundBox(new Rectangle(0,0,Width-1,Height-1),Px(granted && !expanded ? 14 : 18))) g.DrawPath(edge,path);
            g.ScaleTransform(density,density);
            if(granted && !expanded) {
                using(var pen=new Pen(Mint,1.7f)) {
                    pen.StartCap=pen.EndCap=LineCap.Round;
                    if(activeVoice) {
                        for(int i=0;i<5;i++) {
                            float h=1+trail[trail.Length-5+i]*.85f;
                            g.DrawLine(pen,12+4*i,17-h,12+4*i,17+h);
                        }
                    } else {
                        using(var outline=RoundBox(new Rectangle(11,10,17,11),2)) g.DrawPath(pen,outline);
                        g.DrawLine(pen,19,21,19,24);
                        g.DrawLine(pen,15,24,23,24);
                    }
                }
                return;
            }
            // A screen mark and a live connection light remain visible even
            // when the user collapses the permission and draft controls.
            int x=granted ? 16 : 22, y=granted ? 14 : 20;
            Tile(g,new Rectangle(x,y,36,36),12,Color.FromArgb(25,61,74));
            using(var pen=new Pen(Mint,1.75f)) {
                using(var outline=RoundBox(new Rectangle(x+8,y+10,20,13),3)) g.DrawPath(pen,outline);
                g.DrawLine(pen,x+18,y+23,x+18,y+26);
                g.DrawLine(pen,x+13,y+26,x+23,y+26);
            }
            if (granted && expanded) {
                using(var line=new Pen(Slate)) g.DrawLine(line,16,84,354,84);
                if(control) Tile(g,new Rectangle(18,(canSpeak ? 136 : 94)+29,334,70),11,Slate);
            }
            if(granted && activeVoice) {
                using(var pen=new Pen(Mint,2.6f)) {
                    pen.StartCap=pen.EndCap=LineCap.Round;
                    for(int i=0;i<trail.Length;i++) {
                        int left=294+i*5;
                        g.DrawLine(pen,left,62-trail[i],left,63+trail[i]);
                    }
                }
            }
            g.ResetTransform();
            using(var font=new Font("Segoe UI",Px(17),FontStyle.Bold,GraphicsUnit.Pixel))
                TextRenderer.DrawText(g,"Skydive",font,new Rectangle(Px(x+46),Px(y),Px(80),Px(36)),White,
                    TextFormatFlags.NoPadding|TextFormatFlags.VerticalCenter|TextFormatFlags.SingleLine);
            if(granted) {
                using(var dot=new SolidBrush(Mint)) g.FillEllipse(dot,Px(139),Px(29),Px(6),Px(6));
                TextRenderer.DrawText(g,"共享中",Font,new Rectangle(Px(151),Px(14),Px(56),Px(36)),Mint,
                    TextFormatFlags.NoPadding|TextFormatFlags.VerticalCenter|TextFormatFlags.SingleLine);
            }
        }

        void SetupCard(string code) {
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            TopMost = true;
            MaximizeBox = MinimizeBox = false;
            DoubleBuffered = true;
            BackColor=Ink; ForeColor=White;
            using(var g=CreateGraphics()) density=Math.Max(1f, g.DpiX/96f);
            Font=new Font("Microsoft YaHei UI",Px(13),GraphicsUnit.Pixel);
            int extra=identity==null ? 0 : 46;
            Card(430,391+extra);
            foreach(var label in new[]{ info, route, note }) {
                label.ForeColor=Muted; label.BackColor=Ink;
                label.TextAlign=ContentAlignment.MiddleLeft;
            }
            badge.Text=code.Substring(0,3)+" "+code.Substring(3);
            badge.ForeColor=Mint; badge.BackColor=Slate;
            badge.Font=new Font("Consolas",Px(19),FontStyle.Bold,GraphicsUnit.Pixel);
            Place(badge,285,20,121,36);
            Place(countdown,160,20,118,36);
            UpdateCountdown(0);
            using(var path=RoundBox(badge.ClientRectangle,Px(10))) badge.Region=new Region(path);
            info.Text="请核对手机上的数字。共享持续至断开。\n手机可看到所选屏幕上的窗口和通知。";
            Place(info,22,66,384,48);
            var choices=displays.Select((d,i) => "屏幕 "+(i+1)+"     "+d.Bounds.Width+" × "+d.Bounds.Height+
                (d.Primary ? "     主屏幕" : "")).ToArray();
            selectedScreen=Math.Max(0,Array.FindIndex(displays,d=>d.Primary));
            picker.Text=choices[selectedScreen];
            monitors.Font=Font;
            for(int i=0;i<choices.Length;i++) {
                int index=i;
                var option=new ToolStripMenuItem(choices[i]) { Checked=i==selectedScreen, ForeColor=White };
                option.Click += delegate {
                    ((ToolStripMenuItem)monitors.Items[selectedScreen]).Checked=false;
                    selectedScreen=index;
                    option.Checked=true;
                    picker.Text=choices[index];
                    RefreshRetention();
                };
                monitors.Items.Add(option);
            }
            picker.Click += delegate { monitors.Show(picker,0,picker.Height); };
            picker.Disposed += delegate { monitors.Dispose(); };
            Place(picker,24,118,382,38);
            Place(enable,24,165,382,38);
            Place(mic,24,208,382,38);
            const string cable="传音需要将 Skydive 输入设为 CABLE Output。\n请勿让其他应用同时监听虚拟麦克风。";
            route.Text=cable;
            bool offer=identity!=null && SkydiveTrust.OffersMic(MicHost);
            EventHandler hint=delegate {
                if(!granted) route.Text=!offer || !enable.Checked || !mic.Checked ? cable : remember.Checked ?
                    "点允许后，Windows 会弹出一次确认，请点「是」。\n传音需要将 Skydive 输入设为 CABLE Output。" :
                    "打开「记住手机」后，手机可以直接开麦。\n传音需要将 Skydive 输入设为 CABLE Output。";
            };
            enable.CheckedChanged+=hint; mic.CheckedChanged+=hint; remember.CheckedChanged+=hint;
            Place(route,22,250,386,54);
            if(identity!=null) {
                remember.Text="记住手机 "+identity.Substring(0,8)+" · 仅此屏幕和分辨率";
                Place(remember,24,251,382,38);
                Place(keepScreens,24,294,382,38);
                Position(route,22,298,386,54);
                remember.CheckedChanged+=delegate { RefreshRetention(); };
            }
            Place(cancel,128,327+extra,120,42);
            Place(allow,260,327+extra,146,42);
            picker.TabIndex=0; enable.TabIndex=1; mic.TabIndex=2; remember.TabIndex=3;
            keepScreens.TabIndex=4; cancel.TabIndex=5; allow.TabIndex=6;
            allow.AccessibleName="允许共享";
            allow.BackColor=Mint; allow.ForeColor=Ink;
            Place(forget,0,0,110,36);
            forget.ForeColor=Coral;
            Place(details,0,0,36,36);
            Place(micSettings,0,0,0,0);
            micSettings.Click+=delegate {
                if(!expanded || !Valid() || !CanRequestListen()) return;
                try {
                    if(micManager!=null && !micManager.HasExited) {
                        micManager.Refresh();
                        if(micManager.MainWindowHandle!=IntPtr.Zero) {
                            ShowWindow(micManager.MainWindowHandle,9); // SW_RESTORE
                            SetForegroundWindow(micManager.MainWindowHandle);
                        }
                        return;
                    }
                    // Only this local button opens the normal, non-elevated
                    // manager. Never launch it in response to a phone request.
                    if(micManager!=null) micManager.Dispose();
                    micManager=Process.Start(ManagerStartInfo(trust.Id));
                } catch { note.Text="未能打开开麦助手，请检查连接器安装。"; }
            };
            Disposed+=delegate {if(micManager!=null) micManager.Dispose();};
            details.Arrow=true;
            details.Click += delegate { Expand(!expanded); };
            draft.BorderStyle=BorderStyle.None;
            draft.Font=Font; draft.BackColor=Slate; draft.ForeColor=White;
            draft.TextChanged += delegate {
                if(control && draft.Width>0) draft.ScrollBars=TextRenderer.MeasureText(draft.Text,draft.Font,
                    new Size(draft.Width,Int32.MaxValue),TextFormatFlags.WordBreak|TextFormatFlags.NoPrefix).Height > draft.Height
                    ? ScrollBars.Vertical : ScrollBars.None;
            };
            Place(draft,0,0,0,0);
            note.Visible=false; Place(note,0,0,0,0);
            CancelButton=cancel;
        }

        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
        void RefreshRetention() {
            if(priorGrant==null || granted) return;
            var d=displays[selectedScreen];
            bool add=remember.Checked && !SkydiveTrust.Profiles(identity).Any(p=>
                p.Matches(p.Identity,d.DeviceName,d.Bounds,SkydiveTrust.HardwareId(d.DeviceName)));
            keepScreens.Checked=false;
            keepScreens.Visible=add;
            int more=add ? 40 : 0;
            Position(route,22,298+more,386,54);
            Position(cancel,128,373+more,120,42);
            Position(allow,260,373+more,146,42);
            Card(430,437+more);
        }
        static ProcessStartInfo ManagerStartInfo(string grantId) {
            var script=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "khLink","connector","scripts","skydive-share.ps1");
            return new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe"),
                "-NoProfile -NonInteractive -STA -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File \""+script+"\" -ManageTrust -SelectedGrant "+Guid.Parse(grantId).ToString("D")) {
                UseShellExecute=false, CreateNoWindow=true, WorkingDirectory=Environment.SystemDirectory };
        }
        void Position(Control item,int x,int y,int w,int h) {
            item.SetBounds(Px(x),Px(y),Px(w),Px(h));
        }
        void MoveCard(int x,int y) {
            Location=new Point(Math.Max(work.Left,Math.Min(work.Right-Width,x)),
                Math.Max(work.Top,Math.Min(work.Bottom-Height,y)));
        }
        protected override void OnMouseDown(MouseEventArgs e) {
            base.OnMouseDown(e);
            if(granted && e.Button==MouseButtons.Left && e.Y<Px(84)) {
                drag=e.Location; Capture=true;
            }
        }
        protected override void OnMouseMove(MouseEventArgs e) {
            base.OnMouseMove(e);
            if(drag.HasValue && Capture && e.Button==MouseButtons.Left) {
                var p=Cursor.Position;
                MoveCard(p.X-drag.Value.X,p.Y-drag.Value.Y);
            }
        }
        protected override void OnMouseUp(MouseEventArgs e) {
            drag=null; Capture=false;
            base.OnMouseUp(e);
        }
        void ShowSharedCard(Screen display, bool allowVoice) {
            SuspendLayout();
            countdown.Visible=false;
            work=display.WorkingArea;
            displayNumber=Array.FindIndex(displays,d => d.DeviceName==display.DeviceName)+1;
            density=Math.Min(density,Math.Min(work.Width/370f,work.Height/340f));
            badge.Visible=keepScreens.Visible=remember.Visible=route.Visible=picker.Visible=enable.Visible=allow.Visible=false;
            cancel.Text="结束共享"; cancel.Stop=true;
            cancel.BackColor=Color.FromArgb(66,43,58); cancel.ForeColor=Coral;
            cancel.AccessibleName="结束共享";
            var hints=new ToolTip();
            hints.SetToolTip(cancel,"结束共享");
            hints.SetToolTip(details,"共享详情");
            Disposed+=delegate { hints.Dispose(); };
            details.Visible=true;
            Position(info,15,49,274,27);
            info.Font=new Font("Microsoft YaHei UI",Px(12),GraphicsUnit.Pixel);
            canSpeak=allowVoice;
            mic.Text="允许手机传音";
            mic.CheckedChanged += delegate {
                voiceAllowed=mic.Checked;
                if (!voiceAllowed) { listenRequested=false; listen=null; CancelMicRequest(); }
                UpdateBanner();
            };
            draft.Text="";
            note.Font=info.Font;
            note.Text="结束共享后，手机用过的 Skydive 会自动停止。";
            Expand(false);
            // Reserve all three maximized-window caption buttons at this DPI.
            // Manual dragging still uses the entire work area.
            int inset=Math.Max(Px(150),3*SystemInformation.CaptionButtonSize.Width+Px(10));
            MoveCard(work.Right-Width-inset,work.Top+Px(8));
            ResumeLayout(false);
            UpdateBanner();
        }
        void Expand(bool show) {
            int right=Right;
            expanded=show;
            info.Visible=show;
            cancel.IconOnly=!show;
            if (show) {
                Position(cancel,213,14,98,36);
                Position(details,319,14,36,36);
            } else {
                Position(details,36,3,28,28);
                Position(cancel,67,3,28,28);
            }
            details.Open=show;
            details.AccessibleName=show ? "收起共享详情" : "展开共享详情";
            details.Invalidate();
            int top=94;
            mic.Visible=show && canSpeak;
            bool manage=trust!=null && control && canSpeak && trust.Control && trust.Voice;
            micSettings.Visible=show && manage;
            if(canSpeak) {
                Position(mic,18,top,manage ? 210 : 332,36);
                if(manage) Position(micSettings,238,top,114,36);
                top+=42;
            }
            route.Visible=draft.Visible=show && control;
            if(control) {
                route.Text="手机草稿"; route.ForeColor=White;
                Position(route,16,top,330,26);
                Position(draft,28,top+38,314,52);
                top+=105;
            }
            note.Visible=show;
            Position(note,15,top,340,28);
            top+=30;
            forget.Visible=show && trust!=null;
            badge.Visible=show && trust!=null;
            if(trust!=null) {
                badge.Region=null;
                badge.BackColor=Ink; badge.ForeColor=Muted; badge.Font=info.Font;
                badge.TextAlign=ContentAlignment.MiddleLeft;
                badge.Text="已记住手机   "+identity.Substring(0,8);
                Position(badge,15,top,210,36);
                Position(forget,238,top,114,36);
                top+=39;
            }
            Card(show ? 370 : 99,show ? top+13 : 34);
            MoveCard(right-Width,Top);
        }
        void UpdateBanner() {
            bool wasActive=activeVoice;
            activeVoice=transmitting && voiceAllowed;
            int peak=Interlocked.Exchange(ref inputPeak,0);
            if(activeVoice || wasActive) {
                bool changed=wasActive!=activeVoice;
                for(int i=0;i<trail.Length;i++) {
                    int next=!activeVoice ? 0 : i==trail.Length-1 ? peak : trail[i+1];
                    if(trail[i]!=next) changed=true;
                    trail[i]=next;
                }
                if(changed) Invalidate(expanded ? new Rectangle(Px(290),Px(50),Px(65),Px(26)) : new Rectangle(0,0,Px(35),Height));
            }
            micSettings.Enabled=voiceAllowed;
            string voice=activeVoice ? "手机传音中" : !voiceAllowed ? "传音关闭" :
                helperMissing ? "请启用开麦助手" :
                listen=="restricted" ? "开麦受限" : listen=="confirm" ? "等待确认" :
                listen=="manual" ? "尚未听音" : listen=="starting" ? "正在唤起" : "传音待机";
            string line="屏幕 "+displayNumber+"  ·  "+(control ? "可操作" : "仅查看")+"  ·  "+voice;
            // Don't create screen deltas on idle timer ticks.
            if (info.Text!=line) {
                info.ForeColor=activeVoice ? Mint : Muted;
                info.Text=line;
                AccessibleDescription="正在共享，"+line;
            }
        }

        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window,int attribute,ref int value,int size);
        [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern int SetCurrentProcessExplicitAppUserModelID(string id);
        [DllImport("uxtheme.dll",CharSet=CharSet.Unicode)] static extern int SetWindowTheme(IntPtr window,string app,string ids);

        // A normal window with the same surfaces as the consent card.
        class SkyWindow : Form {
            protected readonly float density;
            protected int Px(int value) { return (int)Math.Round(value*density); }
            protected SkyWindow(string title) {
                AutoScaleMode=AutoScaleMode.None;
                Text=title; BackColor=Ink; ForeColor=White;
                FormBorderStyle=FormBorderStyle.FixedSingle;
                MaximizeBox=false; DoubleBuffered=true;
                using(var g=CreateGraphics()) density=Math.Max(1f,g.DpiX/96f);
                Font=new Font("Microsoft YaHei UI",Px(13),GraphicsUnit.Pixel);
                try {
                    Icon=Icon.ExtractAssociatedIcon(Path.Combine(Environment.GetFolderPath(
                        Environment.SpecialFolder.LocalApplicationData),"khLink","kh-link-desktop.exe"));
                } catch(IOException) {} catch(ArgumentException) {}
            }
            protected override void OnHandleCreated(EventArgs e) {
                base.OnHandleCreated(e);
                // Older Windows versions ignore these and keep a light caption.
                int dark=1, caption=ColorTranslator.ToWin32(Ink);
                try {
                    DwmSetWindowAttribute(Handle,20,ref dark,4);
                    DwmSetWindowAttribute(Handle,35,ref caption,4);
                } catch(DllNotFoundException) {}
            }
            protected T Put<T>(Control parent,T item,int x,int y,int w,int h) where T : Control {
                item.SetBounds(Px(x),Px(y),Px(w),Px(h));
                parent.Controls.Add(item);
                return item;
            }
            protected Label Say(Control parent,string text,int size,Color color,int x,int y,int w,int h) {
                return Put(parent,new Label {Text=text,ForeColor=color,BackColor=parent.BackColor,UseMnemonic=false,
                    Font=new Font("Microsoft YaHei UI",Px(size),size>=16 ? FontStyle.Bold : FontStyle.Regular,GraphicsUnit.Pixel),
                    TextAlign=ContentAlignment.MiddleLeft},x,y,w,h);
            }
        }
        sealed class SkyTile : Panel {
            public bool Phone;
            public SkyTile() { DoubleBuffered=true; BackColor=Slate; }
            protected override void OnPaintBackground(PaintEventArgs e) {
                var g=e.Graphics;
                g.Clear(Ink); g.SmoothingMode=SmoothingMode.AntiAlias;
                float unit=Font.Size/13f;
                Tile(g,new Rectangle(0,0,Width-1,Height-1),(int)(12*unit),Slate);
                if(!Phone) return;
                g.ScaleTransform(unit,unit);
                using(var pen=new Pen(Mint,1.6f)) {
                    pen.StartCap=pen.EndCap=LineCap.Round;
                    using(var outline=RoundBox(new Rectangle(18,19,14,24),4)) g.DrawPath(pen,outline);
                    g.DrawLine(pen,23,38,27,38);
                }
                g.ResetTransform();
            }
        }
        sealed class SkyDot : Control {
            Color fill=Muted;
            public Color Fill { set { if(fill!=value) { fill=value; Invalidate(); } } }
            public SkyDot() { DoubleBuffered=true; TabStop=false; }
            protected override void OnPaint(PaintEventArgs e) {
                e.Graphics.Clear(Slate); e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
                using(var brush=new SolidBrush(fill)) e.Graphics.FillEllipse(brush,0,0,Width-1,Height-1);
            }
        }
        // Replaces the stock message boxes. Closing it is always "no".
        sealed class SkyDialog : SkyWindow {
            SkyDialog(string title,string body,string ok,bool danger) : base("khLink") {
                ShowInTaskbar=MinimizeBox=false;
                StartPosition=FormStartPosition.CenterParent;
                int width=Px(352);
                var text=Say(this,body,13,Muted,24,56,352,20);
                text.TextAlign=ContentAlignment.TopLeft;
                text.Height=TextRenderer.MeasureText(body,text.Font,new Size(width,Int32.MaxValue),TextFormatFlags.WordBreak|TextFormatFlags.NoPrefix).Height+Px(4);
                Say(this,title,16,White,24,20,352,28);
                int top=text.Bottom+Px(20);
                var yes=Put(this,new SkyButton {Text=ok,DialogResult=DialogResult.OK},264,0,112,38);
                yes.Top=top;
                if(danger) { yes.BackColor=Color.FromArgb(94,48,62); yes.ForeColor=Coral; }
                else { yes.BackColor=Mint; yes.ForeColor=Ink; }
                if(danger || ok!="知道了") {
                    var no=Put(this,new SkyButton {Text="取消",DialogResult=DialogResult.Cancel},144,0,108,38);
                    no.Top=top; CancelButton=no; ActiveControl=no;
                } else CancelButton=yes;
                ClientSize=new Size(Px(400),top+Px(38+24));
            }
            public static bool Ask(IWin32Window owner,string title,string body,string ok,bool danger) {
                using(var dialog=new SkyDialog(title,body,ok,danger)) return dialog.ShowDialog(owner)==DialogResult.OK;
            }
        }
        const string PairingSteps="1. 在手机上打开 Skydive，点「重新连接当前电脑」。\n"+
            "2. 电脑弹出共享框后，核对两边的数字。\n"+
            "3. 打开「记住手机」，点「允许共享」。";

        // The local place to see, extend and revoke phones, and to switch the
        // shared helper. Every action sits on the phone it applies to, so a
        // changed list can never redirect a click to a different phone.
        // This policy belongs to the PC. There is deliberately no mobile
        // command that can set the mode, change the executable or pick an app.
        sealed class SkyFreefall : SkyWindow {
            readonly string file;
            readonly bool installed;
            readonly Func<bool> clientAvailable, guardAvailable;
            string loadedProfile;
            Dictionary<string,object> loadedPolicy;
            readonly ComboBox mode;
            readonly TextBox app;
            readonly NumericUpDown port;
            readonly SkySwitch whisper, replies;
            readonly Label note;
            internal SkyFreefall(string config,Func<bool> available,Func<bool> guard=null) : base("khLink · Freefall") {
                file=config; clientAvailable=available; installed=available(); guardAvailable=guard ?? (()=>false);
                StartPosition=FormStartPosition.CenterParent;
                MinimizeBox=ShowInTaskbar=false;
                Say(this,"Freefall 远程指令",18,White,24,18,412,32);
                Say(this,"适用于同账号下已获桌面操作权限的手机。",13,Muted,24,54,412,24);
                Say(this,"允许的操作",13,White,24,94,96,28);
                mode=Put(this,new ComboBox {DropDownStyle=ComboBoxStyle.DropDownList,AccessibleName="允许的操作",
                    FlatStyle=FlatStyle.Flat,BackColor=Slate,ForeColor=White},126,94,310,28);
                mode.Items.AddRange(new object[]{"关闭","仅演练，不点击或输入","后台操作指定应用","后台操作 · 拦截重复输入"});
                Say(this,"应用进程名",13,White,24,140,96,28);
                app=Put(this,new TextBox {Text="notepad",AccessibleName="应用进程名",BorderStyle=BorderStyle.FixedSingle,
                    BackColor=Slate,ForeColor=White,MaxLength=55},126,140,310,28);
                Say(this,"例如 notepad。不含路径和 .exe，同名窗口只选最前一个。",12,Muted,24,170,412,24);
                Say(this,"本机端口",13,White,24,201,96,28);
                port=Put(this,new NumericUpDown {Minimum=1024,Maximum=65535,Value=8765,AccessibleName="Freefall 本机端口",
                    BorderStyle=BorderStyle.FixedSingle,BackColor=Slate,ForeColor=White},126,201,106,28);
                var single=Put(this,new SkyButton {Text="复制单轮启动命令",BackColor=Slate},246,199,190,32);
                single.Click+=delegate {
                    if(whisper.Checked && port.Value==8178) {
                        note.Text="电脑听写已使用 8178。请给 Freefall 服务选择其他端口。"; return;
                    }
                    try {
                        Clipboard.SetText(SingleTurnCommand((int)port.Value));
                        note.Text="请保存设置，在新的 PowerShell 窗口核对并运行命令。每条指令限一轮，可能包含多步操作。已有服务不会自动切换。";
                    } catch(Exception) { note.Text="无法复制，请检查剪贴板后重试。"; }
                };
                whisper=Put(this,new SkySwitch {Text="电脑听写 · 本机 Whisper（8178）",AccessibleName="使用电脑本机 Whisper 听写"},24,241,412,34);
                replies=Put(this,new SkySwitch {Text="向手机显示 Freefall 最后一条回复",AccessibleName="向手机显示 Freefall 最后一条回复"},24,278,412,34);
                note=Say(this,"",13,Muted,24,319,412,76);
                note.TextAlign=ContentAlignment.TopLeft;
                var save=Put(this,new SkyButton {Text="保存"},326,405,110,38);
                mode.SelectedIndexChanged+=delegate {
                    app.Enabled=installed && mode.SelectedIndex>0;
                    save.Enabled=installed || mode.SelectedIndex==0;
                    single.Enabled=port.Enabled=whisper.Enabled=replies.Enabled=app.Enabled;
                    note.Text=!installed ? "未检测到 Freefall Windows 客户端。请先安装官方版本，在电脑上配置模型并完成首次确认。" :
                        !app.Enabled ? "保存后将禁止新指令。进行中的指令将在下次刷新时停止，已执行的操作无法撤回。" :
                        mode.SelectedIndex==3 ? (guardAvailable()
                            ? "同一任务中再次输入相同文字会停止，包含不同输入框。指令和应用画面可能发给配置的模型。每次发送前需在手机确认。"
                            : "此模式需要 Freefall Windows 0.3.2 官方版和 khLink 防重复组件。当前不可用，请检查安装或选择其他模式。") :
                        "演练和后台模式均可能把指令与应用画面发给 Freefall 配置的模型。手机每次发送前都需要确认。保存后手机会在约 5 秒内刷新。";
                };
                mode.SelectedIndex=0;
                try { LoadProfile(ReadProfile()); }
                catch(Exception) {
                    note.Text="配置无法读取，请检查当前用户的文件权限。";
                    mode.Enabled=save.Enabled=false;
                }
                var cancel=Put(this,new SkyButton {Text="取消",BackColor=Slate,DialogResult=DialogResult.Cancel},200,405,110,38);
                CancelButton=cancel;
                save.Click+=delegate { SaveAccess(); };
                ClientSize=new Size(Px(460),Px(465));
            }
            // Only copy on a local click. No launch, persistent environment
            // change, or path supplied by a remote user or grant file.
            static string SingleTurnCommand(int number) {
                return @"& { $prior=$env:FREEFALL_MAX_TURNS; try { $env:FREEFALL_MAX_TURNS='1'; & ""$env:ProgramW6432\Freefall\freefall-brain.cmd"" --host 127.0.0.1 --port "
                    + number.ToString(System.Globalization.CultureInfo.InvariantCulture)
                    + " } finally { $env:FREEFALL_MAX_TURNS=$prior } }";
            }
            static bool SupportedApp(string name) {
                return name!=null && System.Text.RegularExpressions.Regex.IsMatch(name,@"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,54}\z") &&
                    !name.EndsWith(".exe",StringComparison.OrdinalIgnoreCase) &&
                    !new[]{"WindowsTerminal","ApplicationFrameHost"}.Contains(name,StringComparer.OrdinalIgnoreCase);
            }
            static bool ValidApproval(object value) {
                return System.Text.RegularExpressions.Regex.IsMatch(value as string ?? "",@"^[a-fA-F0-9]{32}\z");
            }
            string ReadProfile() {
                try { return Encoding.UTF8.GetString(File.ReadAllBytes(file)); }
                catch(FileNotFoundException) { return null; }
                catch(DirectoryNotFoundException) { return null; }
            }
            // Match the connector's field types. A string port or invalid approval
            // must not be displayed as an active grant.
            void LoadProfile(string text) {
                loadedProfile=text;
                loadedPolicy=null;
                mode.SelectedIndex=0;
                mode.Enabled=installed;
                app.Text="notepad"; port.Value=8765; whisper.Checked=replies.Checked=false;
                if(text==null) return;
                try {
                    var grant=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(text);
                    var name=grant["app"] as string;
                    var access=grant["mode"] as string;
                    object raw;
                    if(!grant.TryGetValue("port",out raw)) raw=8765;
                    if(!(raw is int || raw is decimal || raw is double)) throw new FormatException();
                    int number=Convert.ToInt32(raw);
                    if(Convert.ToDouble(raw)!=number) throw new FormatException();
                    bool speech=grant.TryGetValue("dictation",out raw) && (raw as string)=="whisper-local";
                    if(!SupportedApp(name) || (access!="dry-run" && access!="background" && access!="guarded") ||
                        number<1024 || number>65535 || (speech && number==8178) ||
                        (grant.TryGetValue("approval",out raw) && !ValidApproval(raw))) throw new FormatException();
                    port.Value=number;
                    app.Text=name;
                    whisper.Checked=speech;
                    replies.Checked=grant.TryGetValue("replies",out raw) && (raw as string)=="last-say";
                    // An existing grant must remain revocable after uninstall.
                    mode.Enabled=true;
                    mode.SelectedIndex=access=="guarded" ? 3 : access=="background" ? 2 : 1;
                    loadedPolicy=Policy(name);
                } catch(Exception) { note.Text="配置无效，已按关闭显示。请重新核对设置后保存。"; }
            }
            void SaveAccess() {
                try {
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    // The desktop settings and the standalone manager can be open
                    // simultaneously. Serialize comparison and replacement across both.
                    using(var guard=new FileStream(file+".lock",FileMode.OpenOrCreate,FileAccess.ReadWrite,
                                                   FileShare.None,1,FileOptions.DeleteOnClose)) {
                        string current=ReadProfile();
                        if(current!=loadedProfile) {
                            LoadProfile(current);
                            note.Text="授权已在其他窗口更改。本次未保存，已载入最新设置，请重新核对。";
                            return;
                        }
                        SaveCurrentProfile();
                    }
                } catch(Exception) { note.Text="无法保存。请稍后重试，或检查当前用户的文件权限。"; }
            }
            Dictionary<string,object> Policy(string name) {
                return new Dictionary<string,object> {
                    {"app",name},{"port",(int)port.Value},{"mode",mode.SelectedIndex==1 ? "dry-run" : mode.SelectedIndex==3 ? "guarded" : "background"},
                    {"dictation",whisper.Checked ? "whisper-local" : "off"},{"replies",replies.Checked ? "last-say" : "off"}
                };
            }
            void SaveCurrentProfile() {
                if(mode.SelectedIndex<=0) {
                    if(loadedProfile!=null) File.Delete(file);
                    loadedProfile=null;
                    loadedPolicy=null;
                } else {
                    if(!installed || !clientAvailable()) {
                        note.Text="未检测到 Freefall Windows 客户端。未保存授权，请安装后重新打开设置。"; return;
                    }
                    if(whisper.Checked && port.Value==8178) {
                        note.Text="电脑听写已使用 8178。请给 Freefall 服务选择其他端口。"; return;
                    }
                    if(mode.SelectedIndex==3 && !guardAvailable()) {
                        note.Text="未保存。请检查 Freefall Windows 0.3.2 官方版和 khLink 防重复组件。"; return;
                    }
                    var name=app.Text.Trim();
                    if(!SupportedApp(name)) {
                        note.Text="请输入支持的应用进程名，例如 notepad。不能填写路径、WindowsTerminal 或 ApplicationFrameHost。"; return;
                    }
                    var policy=Policy(name);
                    // A disable/re-enable may happen between two reads by the
                    // connector. Only a genuine no-op preserves the approval.
                    if(loadedPolicy!=null && policy.All(p=>Object.Equals(loadedPolicy[p.Key],p.Value))) {
                        DialogResult=DialogResult.OK;
                        return;
                    }
                    policy["approval"]=Guid.NewGuid().ToString("N");
                    // The connector can read while the dialog saves. Publish
                    // the complete grant in one rename, never a truncated file.
                    var temp=file+"."+Guid.NewGuid().ToString("N")+".tmp";
                    try {
                        var updated=new JavaScriptSerializer().Serialize(policy);
                        File.WriteAllText(temp,updated,new UTF8Encoding(false));
                        if(loadedProfile!=null) File.Replace(temp,file,null);
                        else File.Move(temp,file);
                        loadedProfile=updated;
                        loadedPolicy=policy;
                    } finally {
                        if(File.Exists(temp)) File.Delete(temp);
                    }
                }
                DialogResult=DialogResult.OK;
            }
        }

        sealed class SkyManager : SkyWindow {
            readonly string host, only;
            readonly SkyDot dot=new SkyDot();
            readonly SkyTile helper=new SkyTile();
            readonly Label state, note, count;
            readonly SkyButton action=new SkyButton {Around=Slate};
            readonly Panel list=new Panel {AutoScroll=true};
            readonly SkyButton add=new SkyButton {Text="添加手机"};
            readonly SkyButton freefall=new SkyButton {Text="Freefall 设置",BackColor=Slate};
            SkydiveTrust[] rows;
            bool working;
            static bool SupportsGuard(string exe,string guard) {
                try {
                    if(!File.Exists(guard)) return false;
                    using(var sha=System.Security.Cryptography.SHA256.Create())
                    using(var stream=File.OpenRead(exe)) {
                        return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","")==
                            "5308CDAFCE85D15C7CDEF486BF3134D7EF2F769BC09B1E47AE3832F1E3CAD79A";
                    }
                } catch(Exception) { return false; }
            }
            internal SkyManager(string micHost,string selected) : base("khLink · Skydive 手机授权") {
                host=micHost; only=selected;
                StartPosition=FormStartPosition.CenterScreen;
                Say(this,"手机授权",18,White,24,20,300,28);
                Say(this,"管理哪些手机可以使用这台电脑上的 Skydive",12,Muted,24,48,412,20);
                helper.Font=Font;
                Put(this,helper,24,84,412,84);
                Put(helper,dot,18,24,9,9);
                state=Say(helper,"开麦助手",14,White,36,15,250,26);
                note=Say(helper,"",12,Muted,36,42,272,28);
                note.TextAlign=ContentAlignment.TopLeft;
                Put(helper,action,316,25,80,34);
                Say(this,String.IsNullOrEmpty(only) ? "已授权的手机" : "当前共享的手机",13,White,24,184,240,28);
                count=Say(this,"",12,Muted,336,184,100,28);
                count.TextAlign=ContentAlignment.MiddleRight;
                Put(this,list,24,216,412,64);
                Put(this,add,24,0,200,40);
                Put(this,freefall,236,0,200,40);
                freefall.Click+=delegate {
                    var file=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"khLink","freefall.json");
                    var programFiles=Environment.GetEnvironmentVariable("ProgramW6432") ?? Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
                    var exe=Path.Combine(programFiles,"Freefall","bin","freefall-windows.exe");
                    var guard=Path.Combine(Path.GetDirectoryName(host),"khLink-Freefall.exe");
                    using(var settings=new SkyFreefall(file,()=>File.Exists(exe),()=>SupportsGuard(exe,guard)))
                        settings.ShowDialog(this);
                };
                action.Click+=delegate { SwitchHelper(); };
                add.Click+=delegate { SkyDialog.Ask(this,"添加手机",PairingSteps,"知道了",false); };
                RefreshHelper();
                RefreshPhones();
            }
            protected override void OnHandleCreated(EventArgs e) {
                base.OnHandleCreated(e);
                try { SetWindowTheme(list.Handle,"DarkMode_Explorer",null); } catch(DllNotFoundException) {}
            }
            string HelperState() { try { return SkydiveTrust.MicState(host); } catch { return ""; } }
            void Helper(Color light,string text,string button,bool primary) {
                dot.Fill=light; note.Text=text;
                action.Visible=button!=null;
                action.Enabled=!working;
                action.Text=button ?? "";
                action.AccessibleName=button+"开麦助手";
                action.BackColor=primary ? Mint : Raised;
                action.ForeColor=primary ? Ink : White;
            }
            void RefreshHelper() {
                if(working) return;
                switch(HelperState()) {
                    case "ready": Helper(Mint,"正在运行，允许传音的手机可以直接开麦",SwitchOffText,false); break;
                    case "stopped": Helper(Muted,"已安装，这次登录还没有运行","启动",true); break;
                    case "off": Helper(Muted,"已停用，需要在电脑上手动开麦","启用",true); break;
                    case "update": Helper(Mint,"有新版本，Windows 会确认一次","更新",true); break;
                    case "missing": Helper(Muted,"手机可以直接开麦，使用时可能消耗额度。\n启用时 Windows 会确认一次。","启用",true); break;
                    default: Helper(Coral,"没有找到开麦助手，请更新 khLink",null,false); break;
                }
                note.Height=Px(note.Text.Contains("\n") ? 36 : 20);
            }
            const string SwitchOffText="停用";
            void SwitchHelper() {
                if(working) return;
                var now=HelperState();
                if(now=="ready") {
                    try { MicService.SetDisabled(true); } catch { note.Text="停用失败，请重试"; return; }
                    RefreshHelper();
                    return;
                }
                EnableHelper(now);
            }
            void EnableHelper(string now) {
                bool asks=now=="missing" || now=="update";
                if(now=="update" && SkydiveTrust.Sharing()) {
                    SkyDialog.Ask(this,"请先结束共享","手机正在使用 Skydive。断开后再更新，当前连接不受影响。","知道了",false); return;
                }
                if(asks && !SkydiveTrust.CanElevate()) {
                    SkyDialog.Ask(this,"这个账户不能启用","开麦助手需要管理员账户。当前是 Windows 标准账户，请在电脑上手动点 Skydive 的麦克风。","知道了",false); return;
                }
                working=true;
                Helper(Muted,asks ? "请在 Windows 确认框中点「是」" : "正在启动",asks ? "等待确认" : "启动中",false);
                // The prompt and the installer take a while. Keep the window alive.
                var worker=new Thread(new ThreadStart(delegate {
                    string failure=null;
                    try { if(!SkydiveTrust.EnableOffered(host)) failure="没有启动成功，请退出托盘里的旧助手后重试"; }
                    catch(System.ComponentModel.Win32Exception e) {
                        failure=e.NativeErrorCode==1223 ? "已取消，没有做任何改动" : "启动失败，请重试";
                    } catch { failure="启动失败，请重试"; }
                    try { BeginInvoke(new Action(delegate {
                        working=false;
                        RefreshHelper();
                        if(failure!=null) { dot.Fill=Coral; note.Text=failure; held=DateTime.UtcNow.AddSeconds(8); }
                    })); } catch(InvalidOperationException) {}
                }));
                worker.IsBackground=true;
                worker.SetApartmentState(ApartmentState.STA);
                worker.Start();
            }
            DateTime held;
            static string Describe(SkydiveTrust grant) {
                var rights=(grant.Control ? grant.Voice ? "可操作和传音" : "可操作" : grant.Voice ? "可查看和传音" : "仅查看");
                return grant.FollowPrimary ? rights+" · 跟随主屏 · "+grant.Created : rights+" · "+grant.Width+"×"+grant.Height;
            }
            internal void RefreshPhones() {
                var now=SkydiveTrust.ListedGrants(only);
                if(rows!=null && rows.Length==now.Length && rows.Zip(now,(a,b)=>a.Id==b.Id && a.SameScope(b)).All(same=>same)) return;
                rows=now;
                SuspendLayout(); list.SuspendLayout();
                foreach(var old in list.Controls.Cast<Control>().ToArray()) old.Dispose();
                list.AutoScrollPosition=Point.Empty;
                const int step=70;
                int shown=Math.Min(5,Math.Max(1,rows.Length)), width=rows.Length>5 ? 392 : 412;
                for(int i=0;i<rows.Length;i++) {
                    var grant=rows[i];
                    var row=Put(list,new SkyTile {Phone=true,Font=Font},0,i*step,width,62);
                    bool more=!grant.FollowPrimary;
                    Say(row,"手机 "+grant.Phone.Substring(0,8),13,White,48,10,180,22);
                    Say(row,Describe(grant),12,Muted,48,32,more ? width-48-180 : width-48-90,20).AutoEllipsis=true;
                    if(more) Put(row,new SkyButton {Text="全部授权",Around=Slate,BackColor=Raised},width-172,14,80,34)
                        .Click+=delegate { Extend(grant); };
                    var revoke=Put(row,new SkyButton {Text="撤销",Around=Slate,ForeColor=Coral,BackColor=Raised,
                        AccessibleName="撤销手机 "+grant.Phone.Substring(0,8)},width-84,14,68,34);
                    revoke.Click+=delegate { Revoke(grant); };
                }
                if(rows.Length==0) {
                    var empty=Put(list,new SkyTile {Font=Font},0,0,412,62);
                    Say(empty,String.IsNullOrEmpty(only) ? "还没有记住的手机，点下方「添加手机」查看步骤" :
                        "这台手机的授权已失效，请在手机上重新连接",13,Muted,18,10,376,42);
                }
                count.Text=rows.Length>1 ? rows.Length+" 台" : "";
                list.Height=Px(shown*step-8);
                freefall.Top=add.Top=list.Bottom+Px(16);
                ClientSize=new Size(Px(460),add.Bottom+Px(24));
                list.ResumeLayout(); ResumeLayout();
            }
            void Changed() {
                RefreshPhones();
                SkyDialog.Ask(this,"授权已变更","这台手机的授权刚刚改过，请核对更新后的列表。","知道了",false);
            }
            void Revoke(SkydiveTrust grant) {
                if(!SkyDialog.Ask(this,"撤销手机 "+grant.Phone.Substring(0,8)+"？",
                    "这台手机会立即断开，再次连接要在电脑上同意。","撤销",true)) return;
                if(!grant.Forget()) { Changed(); return; }
                RefreshPhones();
            }
            void Extend(SkydiveTrust grant) {
                if(!grant.Bound()) { Changed(); return; }
                if(!SkyDialog.Ask(this,"全部授权手机 "+grant.Phone.Substring(0,8)+"？",
                    "电脑解锁时，这台手机可以：\n\n"+
                    "·  查看主屏幕，包括以后更换的显示器\n"+
                    "·  操作 Skydive、传送语音和直接开麦\n"+
                    "·  重试或继续任务，可能消耗额度\n\n"+
                    "原来的屏幕设置会被替换，可以随时撤销。","全部授权",false)) return;
                SkydiveTrust next=null;
                try { next=grant.AuthorizePrimary(); } catch(TimeoutException) {}
                if(next==null) { Changed(); return; }
                RefreshPhones();
                var now=HelperState();
                if(now=="missing" || now=="stopped") EnableHelper(now);
            }
            internal void Sync() {
                if(!Visible || WindowState==FormWindowState.Minimized || !Enabled || Form.ActiveForm!=this) return;
                try { RefreshPhones(); if(DateTime.UtcNow>held) RefreshHelper(); }
                catch(IOException) {} catch(UnauthorizedAccessException) {}
            }
        }
        internal static void ShowManager(string micHost,string selected) {
            SetProcessDpiAwarenessContext(new IntPtr(-2));
            SetCurrentProcessExplicitAppUserModelID("vip.khlink.skydive");
            Application.EnableVisualStyles();
            using(var form=new SkyManager(micHost,selected))
            using(var refresh=new System.Windows.Forms.Timer { Interval=1800 }) {
                form.Activated+=delegate { form.Sync(); };
                refresh.Tick+=delegate { form.Sync(); };
                refresh.Start();
                Application.Run(form);
            }
        }
    }
}
