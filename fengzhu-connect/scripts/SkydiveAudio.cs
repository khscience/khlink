namespace KhLink {
    // Shared-mode WASAPI, explicitly bound to the VB-CABLE pair. Never open the
    // default renderer, speakers, or a physical recording device. The capture
    // endpoint is queried for its active consumers only.
    internal sealed class SkydiveAudio : IDisposable {
        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Devices {}
        [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface Enumerator {
            void EnumAudioEndpoints(int flow, int mask, out Collection devices);
            void GetDefaultAudioEndpoint(int flow, int role, out Device device);
        }
        [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface Collection {
            void GetCount(out int count);
            void Item(int index, out Device device);
        }
        [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface Device {
            void Activate(ref Guid iid, int ctx, IntPtr options, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
            void OpenPropertyStore(int access, out Properties props);
            void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
            void GetState(out int state);
        }
        [StructLayout(LayoutKind.Sequential)] struct Key { public Guid guid; public int id; }
        [StructLayout(LayoutKind.Explicit, Size=24)] struct Variant {
            [FieldOffset(0)] public ushort type;
            [FieldOffset(8)] public IntPtr data;
        }
        [DllImport("ole32.dll")] static extern int PropVariantClear(ref Variant value);
        [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface Properties {
            void GetCount(); void GetAt();
            void GetValue(ref Key key, out Variant value);
        }
        [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface Manager {
            void GetAudioSessionControl(); void GetSimpleAudioVolume();
            void GetSessionEnumerator(out Sessions sessions);
        }
        [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface Sessions {
            void GetCount(out int count);
            void GetSession(int i, [MarshalAs(UnmanagedType.IUnknown)] out object control);
        }
        [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface Session {
            void GetState(out int state);
            void GetDisplayName(); void SetDisplayName(); void GetIconPath(); void SetIconPath();
            void GetGroupingParam(); void SetGroupingParam(); void Register(); void Unregister();
            void GetSessionIdentifier(); void GetSessionInstanceIdentifier();
            [PreserveSig] int GetProcessId(out int pid);
        }
        [StructLayout(LayoutKind.Sequential, Pack=2)]
        struct Wave {
            public ushort tag, channels;
            public int rate, bytes;
            public ushort align, bits, extra;
        }
        [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface Client {
            void Initialize(int mode, uint flags, long duration, long period, ref Wave format, IntPtr session);
            void GetBufferSize(out int frames);
            void GetStreamLatency();
            void GetCurrentPadding(out int frames);
            void IsFormatSupported(); void GetMixFormat(); void GetDevicePeriod();
            void Start(); void Stop(); void Reset(); void SetEventHandle();
            void GetService(ref Guid service, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
        }
        [ComImport, Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface Render {
            void GetBuffer(int frames, out IntPtr samples);
            void ReleaseBuffer(int frames, int flags);
        }
        static void Release(object o) { if (o!=null) Marshal.ReleaseComObject(o); }
        static T Activate<T>(Device d) {
            object o;
            var iid = typeof(T).GUID;
            d.Activate(ref iid, 23, IntPtr.Zero, out o);
            return (T)o;
        }
        static string Name(Device device) {
            var key = new Key { guid = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"), id = 14 };
            Properties props;
            device.OpenPropertyStore(0, out props);
            try {
                Variant value;
                props.GetValue(ref key, out value);
                try { return value.type==31 ? Marshal.PtrToStringUni(value.data) : ""; }
                finally { PropVariantClear(ref value); }
            } finally { Release(props); }
        }
        static Device Cable(int flow) {
            var devices = (Enumerator)new Devices();
            Collection list=null;
            Device found=null;
            try {
                devices.EnumAudioEndpoints(flow, 1, out list);
                int count;
                list.GetCount(out count);
                string target = (flow==0 ? "CABLE Input" : "CABLE Output") + " (VB-Audio Virtual Cable)";
                for (int i=0;i<count;i++) {
                    Device d;
                    list.Item(i,out d);
                    try {
                        if (Name(d)!=target) continue;
                        if (found!=null) throw new InvalidOperationException("Duplicate cable endpoint");
                        found=d;
                        d=null;
                    } finally { Release(d); }
                }
                return found;
            } catch { Release(found); throw; }
            finally { Release(list); Release(devices); }
        }

        readonly Func<int,bool> accepts;
        internal static bool DefaultInput() {
            var devices = (Enumerator)new Devices();
            Device d=null;
            try {
                devices.GetDefaultAudioEndpoint(1,1,out d);
                return Name(d)=="CABLE Output (VB-Audio Virtual Cable)";
            } finally { Release(d); Release(devices); }
        }
        Device source, sink;
        Manager manager;
        Client client;
        Render render;
        int capacity;
        bool playing;
        public SkydiveAudio(Func<int,bool> allows) {
            accepts=allows;
            try {
                source=Cable(1);
                sink=Cable(0);
                if (source!=null && sink!=null) manager=Activate<Manager>(source);
            } catch { Dispose(); throw; }
        }
        public string Status() {
            if (manager==null) return "missing";
            int state;
            sink.GetState(out state);
            if (state!=1) return "missing";
            source.GetState(out state);
            if (state!=1) return "missing";
            Sessions sessions;
            manager.GetSessionEnumerator(out sessions);
            try {
                int count;
                sessions.GetCount(out count);
                bool ready=false;
                for (int i=0;i<count;i++) {
                    object obj;
                    sessions.GetSession(i,out obj);
                    try {
                        var session=(Session)obj;
                        int pid;
                        session.GetState(out state);
                        if (state!=1) continue;
                        if (session.GetProcessId(out pid)!=0 || pid<=0 || !accepts(pid)) return "busy";
                        ready=true;
                    } finally { Release(obj); }
                }
                return ready ? "ready" : "input";
            } finally { Release(sessions); }
        }
        public void Open() {
            if (client!=null || Status()!="ready") throw new InvalidOperationException();
            client=Activate<Client>(sink);
            var format=new Wave {tag=1,channels=1,rate=16000,bytes=32000,align=2,bits=16};
            // AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | SRC_DEFAULT_QUALITY
            // Reserve headroom for the allowed second of network jitter and
            // two 60 ms packets. Capacity does not set the playout delay.
#if KHLINK_MIC
            client.Initialize(0,0x88000000u,5400000,0,ref format,IntPtr.Zero);
#else
            client.Initialize(0,0x88000000u,11400000,0,ref format,IntPtr.Zero);
#endif
            client.GetBufferSize(out capacity);
            object output;
            var iid=typeof(Render).GUID;
            client.GetService(ref iid,out output);
            render=(Render)output;
        }
        // The elevated helper only reads the status and never plays audio. Its
        // branch keeps the old bytes, so it needs no new Windows confirmation.
#if !KHLINK_MIC
        internal static bool Quiet(byte[] data) {
            for (int i=0;i+1<data.Length;i+=2) {
                int sample=BitConverter.ToInt16(data,i);
                if (sample>300 || sample<-300) return false;
            }
            return true;
        }
#endif
        public bool Write(byte[] data) {
            if (render==null || data.Length!=1920 || Status()!="ready") throw new InvalidOperationException("Input unavailable");
            int padding;
            client.GetCurrentPadding(out padding);
            // Phone packets may arrive in a burst after a desktop update.
            // Still start with just 80 ms of silence. Never queue a packet
            // behind more than a second or wait for buffer space.
#if KHLINK_MIC
            if (padding>7680 || capacity-padding<960) return false;
#else
            if (padding>16000 || capacity-padding<960) return false;
            // After a burst, catch up in the pauses instead of in the words.
            if (padding>7680 && Quiet(data)) return true;
#endif
            IntPtr buffer;
            if (!playing && capacity>=2240) {
                render.GetBuffer(1280,out buffer);
                render.ReleaseBuffer(1280,2);
            }
            render.GetBuffer(960,out buffer);
            Marshal.Copy(data,0,buffer,data.Length);
            render.ReleaseBuffer(960,0);
            if (!playing) { client.Start(); playing=true; }
            return true;
        }
        public void Dispose() {
            if (playing) { try { client.Stop(); client.Reset(); } catch (COMException) {} }
            playing=false;
            Release(render); render=null;
            Release(client); client=null;
            Release(manager); manager=null;
            Release(source); source=null;
            Release(sink); sink=null;
        }
    }
}
