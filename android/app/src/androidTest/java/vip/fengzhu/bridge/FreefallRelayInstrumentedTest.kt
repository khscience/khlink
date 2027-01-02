package vip.fengzhu.bridge

import android.os.Build
import android.os.SystemClock
import android.util.Base64
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

// Loopback only: never select an account, connect to a real PC, or access the microphone.
@RunWith(AndroidJUnit4::class)
class FreefallRelayInstrumentedTest {
    @Test fun cancellationAndLargeVoiceOnEncryptedShare() = runBlocking {
        val app: FengzhuApplication = ApplicationProvider.getApplicationContext()
        assumeTrue(BuildConfig.DEMO && app.packageName == "vip.fengzhu.bridge.demo" &&
            Build.HARDWARE == "ranchu" && InstrumentationRegistry.getArguments().getString("isolatedRelay") == "yes")
        val args = InstrumentationRegistry.getArguments()
        val synthetic = args.getString("syntheticWhisper") == "yes"
        val timeoutReceipt = args.getString("timeoutReceipt") == "yes"
        check(!timeoutReceipt || !synthetic)
        val needsSample = if (args.getString("macDryRun") == "yes") args.getString("macWhisper") == "yes" else synthetic
        if (needsSample) {
            // The editor deliberately turns capture exceptions into user-facing
            // errors. Fail here before opening the relay if the fixture is absent.
            val sample = java.io.File(app.getExternalFilesDir(null), "speech.pcm")
            check(sample.isFile && sample.canRead() && sample.length() >= 5 * 1920) {
                "Missing or short speech.pcm in demo files. Push 16 kHz mono PCM16 to the test emulator first."
            }
        }
        val relayPort = args.getString("relayPort", "38762").toInt()
        require(relayPort in 1024..65535)
        val pem = args.getString("relayCert")!!
        val cert = Base64.decode(pem, Base64.DEFAULT).inputStream().use {
            CertificateFactory.getInstance("X.509").generateCertificate(it)
        }
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null)
            setCertificateEntry("fixture", cert)
        }
        val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply {
            init(store)
        }.trustManagers.filterIsInstance<X509TrustManager>().single()
        val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
        val client = OkHttpClient.Builder().sslSocketFactory(tls.socketFactory, trust).build()
        val crypto = CryptoStore(app)
        val key = ByteArray(32) { 7 }
        val beats = AtomicInteger()
        val sky = AccountSkydive { beats.incrementAndGet() }
        val ready = CompletableDeferred<Unit>()
        val closed = CompletableDeferred<Unit>()
        val inputs = AtomicInteger()
        val ws = client.newWebSocket(Request.Builder()
            .url("wss://127.0.0.1:$relayPort/bridge/v2/ws")
            .header("Authorization", "Bearer fixture-phone").build(), object : WebSocketListener() {
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                ready.completeExceptionally(t)
                closed.completeExceptionally(t)
                sky.disconnect(t)
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                closed.complete(Unit)
            }
            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    val frame = JSONObject(text)
                    when (frame.optString("type")) {
                        "ready" -> { ready.complete(Unit); return }
                        "ack" -> return
                    }
                    check(frame.getString("kind") == "file.result" && frame.getLong("sequence") == 0L)
                    val reply = crypto.decryptWithKey(key, "file.result", null, frame.getString("id"),
                        frame.getString("nonce"), frame.getString("ciphertext"))
                    check(sky.receive(frame, reply) { id, nonce, blob -> crypto.decryptBlobWithKey(key, id, nonce, blob) })
                } catch (e: Exception) {
                    sky.disconnect(e)
                    closed.completeExceptionally(e)
                }
            }
        })
        try {
            withTimeout(15000) { ready.await() }
            val link = sky.link("fixture-pc", "fixture-phone", { !closed.isCompleted }) { payload ->
                val id = UUID.randomUUID().toString()
                val (nonce, ciphertext) = crypto.encryptWithKey(key, "file.command", null, id, payload)
                if (payload.getJSONObject("args").getString("op") == "freefallDictate") inputs.incrementAndGet()
                check(ws.send(JSONObject().put("id", id).put("kind", "file.command").put("targetDeviceId", "fixture-pc")
                    .put("nonce", nonce).put("ciphertext", ciphertext).put("createdAt", System.currentTimeMillis()).toString()))
            }
            if (args.getString("macDryRun") == "yes") {
                try {
                    val repeatVoice = args.getString("loseCancel") == "yes"
                    check(!repeatVoice || args.getString("macWhisper") == "yes")
                    SkydiveInstrumentedTest().exerciseMacFreefall(link, if (repeatVoice) inputs else null)
                    val expected = if (repeatVoice) 2 else if (args.getString("macWhisper") == "yes") 1 else 0
                    assertEquals(expected, inputs.get())
                } finally { link.close() }
            } else try {
                val began = SystemClock.elapsedRealtime()
                if (args.getString("losePiece") == "yes") {
                    val recovered = link.next(quality = SkyQuality.Uhd)
                    assertTrue(recovered.has("replacedFrame"))
                    assertArrayEquals(byteArrayOf(7, 8), recovered.get("jpegBytes") as ByteArray)
                    assertFalse(recovered.has("parts"))
                }
                val start = link.next(quality = SkyQuality.Uhd)
                val image = start.get("jpegBytes") as ByteArray
                assertEquals(270031, image.size)
                assertEquals(1, image.first().toInt())
                assertEquals(2, image.last().toInt())
                val token = start.getJSONObject("freefall").getString("token")
                fun sample() = List(166) { ByteArray(1920) { 9 } }
                val first = async { link.dictate(token, sample()) }
                withTimeout(9000) {
                    while (link.next(quality = SkyQuality.Uhd).getString("status") != "recognizing") delay(150)
                }
                first.cancelAndJoin()
                assertTrue(first.isCancelled)
                val next = async {
                    val blocks = if (!synthetic) sample() else {
                        val pcm = java.io.File(app.getExternalFilesDir(null), "speech.pcm").readBytes().copyOf(166 * 1920)
                        List(166) { pcm.copyOfRange(it * 1920, (it + 1) * 1920) }
                    }
                    if (!timeoutReceipt) link.dictate(token, blocks)
                    else try {
                        link.dictate(token, blocks)
                        error("expected the recovered timeout receipt")
                    } catch (e: IllegalStateException) {
                        if (e.message?.contains("电脑听写超时") != true) throw e
                        ""
                    }
                }
                while (!next.isCompleted) {
                    link.next(quality = SkyQuality.Uhd)
                    delay(250)
                }
                when {
                    timeoutReceipt -> assertEquals("", next.await())
                    synthetic -> assertTrue(next.await().contains("向下"))
                    else -> assertEquals("第二句", next.await())
                }
                assertEquals(2, inputs.get())
                assertEquals("cancelled-once", link.next(quality = SkyQuality.Uhd).getString("status"))
                assertTrue(beats.get() >= 6)
                if (timeoutReceipt) {
                    // Keep the existing lease. Never resubmit the expired clip.
                    assertEquals("下一段", link.dictate(token, sample()))
                    assertEquals(3, inputs.get())
                }
                if (synthetic) {
                    // Simulate one missing grant read on the PC after transcription.
                    var hidden = false
                    var restored = false
                    while (SystemClock.elapsedRealtime() - began < 35000L) {
                        val reply = link.next(quality = SkyQuality.Uhd)
                        val target = reply.optJSONObject("freefall")
                        if (target == null) hidden = true
                        else if (hidden) {
                            assertNotEquals(token, target.getString("token"))
                            restored = true
                        }
                        delay(600)
                    }
                    assertTrue("grant not recovered", restored)
                    assertTrue(runCatching { link.dictate(token, sample()) }.exceptionOrNull() is IllegalStateException)
                    assertEquals(2, inputs.get())
                }
            } finally {
                link.close()
            }
            ws.close(1000, "done")
            withTimeout(5000) { closed.await() }
        } finally {
            ws.cancel()
            key.fill(0)
            client.connectionPool.evictAll()
            client.dispatcher.executorService.shutdown()
        }
    }
}
