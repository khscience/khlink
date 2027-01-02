package vip.fengzhu.bridge

import android.content.Context
import android.content.ContextWrapper
import android.os.Looper
import android.content.SharedPreferences
import android.util.Base64
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.system.exitProcess
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.webrtc.NetworkChangeDetector

/** adb shell only. Runs production direct networking with in-memory fixture keys; never records audio. */
object DirectProbe {
    // app_process supplies no Activity. Use the ADB shell's own package and
    // services for the native WebRTC data channel (network state, CPU lock).
    private fun shellContext(): Context {
        if (Looper.getMainLooper() == null) Looper.prepareMainLooper()
        val thread = Class.forName("android.app.ActivityThread")
        val instance = thread.getMethod("systemMain").invoke(null)
        val base = thread.getMethod("getSystemContext").invoke(instance) as Context
        val shell = base.createPackageContext("com.android.shell", 0)
        check(shell.applicationInfo.uid == android.os.Process.myUid())
        // app_process has no installed app to register network-change callbacks.
        // Read the phone's current Wi-Fi once, with no synthetic candidates.
        val manager = checkNotNull(shell.getSystemService(android.net.ConnectivityManager::class.java))
        val network = checkNotNull(manager.activeNetwork)
        val properties = checkNotNull(manager.getLinkProperties(network))
        check(properties.interfaceName?.startsWith("wlan") == true) { "Connect the test phone to Wi-Fi" }
        val wifi = NetworkChangeDetector.NetworkInformation(
            checkNotNull(properties.interfaceName), NetworkChangeDetector.ConnectionType.CONNECTION_WIFI,
            NetworkChangeDetector.ConnectionType.CONNECTION_UNKNOWN, network.networkHandle,
            properties.linkAddresses.map { NetworkChangeDetector.IPAddress(it.address.address) }.toTypedArray(),
            NetworkChangeDetector.NetworkSlice.NO_SLICE
        )
        org.webrtc.NetworkMonitor.getInstance().setNetworkChangeDetectorFactory { _, _ ->
            object : NetworkChangeDetector {
                override fun supportNetworkCallback() = false
                override fun getCurrentConnectionType() = wifi.type
                override fun getActiveNetworkList() = listOf(wifi)
                override fun destroy() = Unit
            }
        }
        return object : ContextWrapper(shell) {
            override fun getApplicationContext(): Context = this
        }
    }

    @JvmStatic fun main(args: Array<String>) {
        try {
            check(android.os.Process.myUid() == 2000)
            val app = object : ContextWrapper(null) {
                override fun getSharedPreferences(name: String, mode: Int) =
                    java.lang.reflect.Proxy.newProxyInstance(javaClass.classLoader,
                        arrayOf(SharedPreferences::class.java)) { _, _, _ -> error("no preferences") } as SharedPreferences
            }
            val config = JSONObject(File(args[0]).readText())
            val initial = if (config.has("offer")) DirectQr.decode(config.getString("offer")) else null
            val context = initial?.let { shellContext() }
            val key = Base64.decode((initial ?: config).getString("key"), Base64.DEFAULT)
            val phone = config.getString("deviceId")
            val pc = config.getString("pcId")
            val crypto = CryptoStore(app)
            val client = OkHttpClient()
            val url = "ws://127.0.0.1:${args[1].toInt()}/khlink/resume"
            val firstPending = CompletableDeferred<Unit>()
            var resumePort = 0
            class Connection(private val offer: JSONObject? = null) {
                private val current = AtomicBoolean(true)
                val closed = CompletableDeferred<Long>()
                val reads = ConcurrentHashMap<String, CompletableDeferred<JSONObject>>()
                val welcome = CompletableDeferred<DirectSkydive>()
                val peer: DirectTransport = if (offer == null)
                    DirectTunnelPeer(client, url, ::receive, ::open, ::failed)
                else DirectPeer(checkNotNull(context), ::receive, ::open, ::failed)
                suspend fun connect() {
                    if (peer is DirectTunnelPeer) return peer.connect()
                    val source = checkNotNull(offer)
                    val sdp = (peer as DirectPeer).answer(source)
                    println("LAN answer candidates=" + sdp.lineSequence().count { it.startsWith("a=candidate:") })
                    DirectSignaling.submit(source, DirectQr.answer(source, phone, "fixture", sdp), crypto) { closed.isCompleted }
                }
                fun failed(message: String) {
                    current.set(false)
                    val failure = IllegalStateException(message)
                    welcome.completeExceptionally(failure)
                    reads.values.forEach { read -> read.completeExceptionally(failure) }
                    closed.complete(android.os.SystemClock.elapsedRealtime())
                }
                fun open() {
                    val id = UUID.randomUUID().toString()
                    if (offer != null) {
                        val hello = JSONObject().put("id", offer.getString("id")).put("deviceId", phone)
                        val auth = crypto.encryptWithKey(key, "direct.hello", null, id, hello)
                        check(peer.send(JSONObject().put("kind", "direct.hello").put("id", id)
                            .put("nonce", auth.first).put("ciphertext", auth.second).toString()))
                        return
                    }
                    val encoded = crypto.encryptWithKey(key, "direct.resume", null, id,
                        JSONObject().put("pcId", pc).put("deviceId", phone).put("sentAt", System.currentTimeMillis()))
                    check(peer.send(JSONObject().put("v", 1).put("kind", "direct.resume").put("id", id)
                        .put("deviceId", phone).put("nonce", encoded.first).put("ciphertext", encoded.second).toString()))
                }
                fun receive(raw: String) {
                    val frame = JSONObject(raw)
                    val kind = frame.getString("kind")
                    val value = crypto.decryptWithKey(key, kind, null, frame.getString("id"),
                        frame.getString("nonce"), frame.getString("ciphertext"))
                    when (kind) {
                        "direct.welcome" -> {
                            check(value.getString("pcId") == pc && value.opt("skyCancelOpening") == true)
                            if (offer != null) resumePort = value.getJSONObject("resume").getInt("port")
                            check(welcome.complete(DirectSkydive(value.getString("skyNonce"), true)))
                        }
                        "direct.pong" -> if (value.optBoolean("fixtureOpening")) firstPending.complete(Unit)
                        "direct.response" -> completeDirectReply(reads, value, frame, "direct read failed") { id, nonce, data ->
                            crypto.decryptBlobWithKey(key, id, nonce, data)
                        }
                    }
                }
                suspend fun history(marker: String) {
                    val id = UUID.randomUUID().toString()
                    val read = CompletableDeferred<JSONObject>()
                    reads[id] = read
                    try {
                        val body = JSONObject().put("requestId", id).put("path", "/api/v2/threads")
                        val encoded = crypto.encryptWithKey(key, "direct.request", null, id, body)
                        check(peer.send(JSONObject().put("kind", "direct.request").put("id", id)
                            .put("nonce", encoded.first).put("ciphertext", encoded.second).toString()))
                        val row = read.await().getJSONArray("items").getJSONObject(0)
                        check(row.getString("title") == marker.repeat(8192))
                    } finally {
                        reads.remove(id)
                    }
                }
                suspend fun link() = welcome.await().link(peer, reads, { kind, thread, id, body ->
                    crypto.encryptWithKey(key, kind, thread, id, body)
                }) { current.get() }
            }
            runBlocking {
                withTimeout(30000) {
                    val one = Connection(initial)
                    one.connect()
                    val slow = one.link()
                    one.history("首次")
                    val delayed = async { runCatching { slow.next() } }
                    firstPending.await()
                    slow.close()
                    check(delayed.await().isFailure && one.reads.isEmpty())
                    val second = one.link()
                    check(second.next().getString("state") == "pending")
                    val image = second.next()
                    val bytes = image.get("jpegBytes") as ByteArray
                    check(bytes.size == 96000 && bytes.all { it == 2.toByte() })
                    val stale = config.optBoolean("staleFill")
                    if (stale) delay(2800)
                    val sent = second.next(SkyAction("fill", image.getString("frame"), "test-only"))
                    val receipt = sent.getString("receipt")
                    if (stale) {
                        check(receipt == "changed" && sent.getString("frame") != image.getString("frame"))
                        // A separate, explicitly simulated user confirmation on the new frame.
                        val fresh = sent.get("jpegBytes") as ByteArray
                        check(fresh.size == 96000 && fresh.all { it == 2.toByte() })
                        val checked = second.next(SkyAction("fill", sent.getString("frame"), "confirmed-test"))
                        check(checked.getString("receipt") == "filled")
                        println("Stale fill refused, new confirmed input accepted")
                    } else check(receipt == "filled") { "Unexpected fill receipt: $receipt" }
                    var delivered = false
                    second.streamVoice({ delivered = true }) { send ->
                        repeat(6) {
                            send(ByteArray(1920) { i -> ((i * 31) % 127).toByte() })
                            delay(60)
                        }
                    }
                    check(delivered && one.reads.isEmpty())
                    val resumingAt = android.os.SystemClock.elapsedRealtime()
                    val next = initial?.let { offer ->
                        check(resumePort in 1024..65535)
                        val target = DirectSignaling.endpoints(offer).single().copy(port = resumePort)
                        val fresh = DirectSignaling.resume(pc, phone, key, listOf(target), crypto)
                        println("LAN resume offer ms=" + (android.os.SystemClock.elapsedRealtime() - resumingAt))
                        fresh.put("key", CryptoStore.b64(key))
                    }
                    val two = Connection(next)
                    two.connect()
                    val fresh = two.link()
                    println("New connection ready ms=" + (android.os.SystemClock.elapsedRealtime() - resumingAt))
                    two.history("重连")
                    val closedAt = one.closed.await()
                    println("Old connection closed ms=" + (closedAt - resumingAt))
                    one.peer.close()
                    check(runCatching { second.next() }.isFailure)
                    second.close()
                    check(fresh.next().getString("state") == "pending")
                    val latest = fresh.next().get("jpegBytes") as ByteArray
                    check(latest.size == 96000 && latest.all { it == 3.toByte() })
                    fresh.close()
                    check(one.reads.isEmpty() && two.reads.isEmpty())
                    two.peer.close()
                    println("PASS direct ${if (initial != null) "LAN pair + resume" else "tunnel resume x2"}, early cancel, late reply, 96KB x2, fill, voice, revoked channel, end")
                }
            }
            exitProcess(0)
        } catch (e: Throwable) {
            e.printStackTrace()
            exitProcess(1)
        }
    }
}
