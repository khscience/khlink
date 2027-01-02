package vip.fengzhu.qa;

import android.content.Context;
import android.content.ContextWrapper;
import android.os.Looper;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.Collections;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.webrtc.*;

/**
 * ADB-only check of the JNI bindings that survived R8. No app data, account,
 * STUN/TURN service, audio tracks or desktop. Both peers run in this process.
 * The probe jar must not contain any of the production libraries.
 */
public final class ReleaseRuntime {
    private static <T> T await(CompletableFuture<T> result) throws Exception {
        return result.get(8, TimeUnit.SECONDS);
    }

    private static Context context() throws Exception {
        if (android.os.Process.myUid() != 2000) throw new IllegalStateException("ADB shell only");
        if (Looper.getMainLooper() == null) Looper.prepareMainLooper();
        Class<?> thread = Class.forName("android.app.ActivityThread");
        Object instance = thread.getMethod("systemMain").invoke(null);
        Context base = (Context) thread.getMethod("getSystemContext").invoke(instance);
        Context shell = base.createPackageContext("com.android.shell", 0);
        if (shell.getApplicationInfo().uid != android.os.Process.myUid()) throw new IllegalStateException();
        return new ContextWrapper(shell) {
            @Override public Context getApplicationContext() { return this; }
        };
    }

    private static final class Sdp implements SdpObserver {
        final CompletableFuture<SessionDescription> done = new CompletableFuture<>();
        public void onCreateSuccess(SessionDescription description) { done.complete(description); }
        public void onSetSuccess() { done.complete(null); }
        public void onCreateFailure(String error) { done.completeExceptionally(new IllegalStateException(error)); }
        public void onSetFailure(String error) { onCreateFailure(error); }
    }

    private static final class Peer implements PeerConnection.Observer, AutoCloseable {
        private final PeerConnection pc;
        private final CompletableFuture<Void> gathered = new CompletableFuture<>();
        private final CompletableFuture<DataChannel> open = new CompletableFuture<>();
        private final CompletableFuture<byte[]> received = new CompletableFuture<>();
        private volatile DataChannel channel;

        Peer(PeerConnectionFactory factory) {
            PeerConnection.RTCConfiguration config = new PeerConnection.RTCConfiguration(Collections.emptyList());
            pc = factory.createPeerConnection(config, this);
            if (pc == null) throw new IllegalStateException("createPeerConnection");
        }

        public void onDataChannel(DataChannel data) {
            channel = data;
            data.registerObserver(new DataChannel.Observer() {
                public void onStateChange() {
                    if (data.state() == DataChannel.State.OPEN) open.complete(data);
                }
                public void onBufferedAmountChange(long previous) {}
                public void onMessage(DataChannel.Buffer buffer) {
                    byte[] copy = new byte[buffer.data.remaining()];
                    buffer.data.get(copy);
                    received.complete(copy);
                }
            });
            if (data.state() == DataChannel.State.OPEN) open.complete(data);
        }

        public void onIceGatheringChange(PeerConnection.IceGatheringState state) {
            if (state == PeerConnection.IceGatheringState.COMPLETE) gathered.complete(null);
        }
        public void onIceCandidate(IceCandidate c) {}
        public void onIceCandidatesRemoved(IceCandidate[] c) {}
        public void onIceConnectionChange(PeerConnection.IceConnectionState state) {}
        public void onIceConnectionReceivingChange(boolean receiving) {}
        public void onSignalingChange(PeerConnection.SignalingState state) {}
        public void onAddStream(MediaStream stream) {}
        public void onRemoveStream(MediaStream stream) {}
        public void onRenegotiationNeeded() {}

        void negotiate(Peer other, boolean offer) throws Exception {
            Sdp create = new Sdp(), local = new Sdp(), remote = new Sdp();
            if (offer) {
                onDataChannel(pc.createDataChannel("khlink-check", new DataChannel.Init()));
                pc.createOffer(create, new MediaConstraints());
            } else {
                pc.createAnswer(create, new MediaConstraints());
            }
            pc.setLocalDescription(local, await(create.done));
            await(local.done);
            await(gathered);
            other.pc.setRemoteDescription(remote, pc.getLocalDescription());
            await(remote.done);
        }

        void sendTo(Peer other, int sequence) throws Exception {
            byte[] payload = new byte[96 * 1024];
            for (int i = 0; i < payload.length; ++i) payload[i] = (byte) (i * 37 + sequence);
            if (!await(open).send(new DataChannel.Buffer(ByteBuffer.wrap(payload), true))
                    || !Arrays.equals(payload, await(other.received))) throw new AssertionError("transfer");
        }

        public void close() {
            pc.close();
            if (channel != null) {
                channel.unregisterObserver();
                channel.dispose();
            }
            pc.dispose();
        }
    }

    public static void main(String[] args) {
        try {
            Context shell = context();
            Class<?> sodium = Class.forName("com.goterl.lazysodium.SodiumAndroid");
            Object instance = sodium.getConstructor().newInstance();
            if ((int) sodium.getMethod("sodium_init").invoke(instance) < 0) throw new AssertionError("sodium_init");
            Class.forName("com.goterl.lazysodium.LazySodiumAndroid").getConstructor(sodium).newInstance(instance);
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(shell)
                    .createInitializationOptions());
            PeerConnectionFactory.Options options = new PeerConnectionFactory.Options();
            options.disableNetworkMonitor = true; // app_process has no installed application
            PeerConnectionFactory factory = PeerConnectionFactory.builder().setOptions(options)
                    .createPeerConnectionFactory();
            try (Peer a = new Peer(factory); Peer b = new Peer(factory)) {
                a.negotiate(b, true);
                b.negotiate(a, false);
                a.sendTo(b, 1);
                b.sendTo(a, 2);
            } finally {
                factory.dispose();
            }
            System.out.println("PASS APK native runtime: sodium, WebRTC data 96 KiB x2");
            System.exit(0);
        } catch (Throwable error) {
            error.printStackTrace();
            System.exit(1);
        }
    }
}
