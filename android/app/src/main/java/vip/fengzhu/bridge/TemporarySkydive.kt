package vip.fengzhu.bridge

import android.content.Context
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.channels.Channel
import org.json.JSONObject

// Both direct transports authenticate the envelope before reaching here.
// A timeout can remove a waiter while the PC is still sending a large JPEG.
// Ignore unmatched and duplicate replies before decoding their optional blob.
internal fun completeDirectReply(
    requests: Map<String, CompletableDeferred<JSONObject>>, value: JSONObject, frame: JSONObject,
    fallback: String, decrypt: (String, String, String) -> ByteArray,
) {
    val request = requests[value.getString("requestId")]?.takeIf { it.isActive } ?: return
    if (!value.optBoolean("ok")) {
        request.completeExceptionally(IllegalStateException(value.optString("error", fallback).take(120)))
        return
    }
    val result = value.getJSONObject("result")
    unpackSkyImage(result, frame, decrypt)
    request.complete(result)
}

internal fun checkSkyOffer(offer: JSONObject) {
    check(offer.opt("skyPreview") == true) { "此连接码不支持临时共享，请更新 Windows 连接器后重新生成" }
    check(!offer.optBoolean("stun") && !offer.getString("sdp").contains(" typ srflx")) { "临时共享只支持本地网络" }
    check(offer.getString("pcId").isNotBlank()) { "连接码缺少电脑信息" }
}

// A one-shot peer belongs to the dialog. Never use the account transport,
// identity, caches or saved direct pairing, even when the handshake fails.
internal class TemporarySkydive(
    private val context: Context,
    private val crypto: CryptoStore,
    private val payload: String,
) {
    private val inbox = Channel<String>(16)
    private val reader = CoroutineScope(Dispatchers.IO)
    private val replies = ConcurrentHashMap<String, CompletableDeferred<JSONObject>>()
    private val device = UUID.randomUUID().toString()
    @Volatile private var received = false
    @Volatile private var failed = false
    private var peer: DirectPeer? = null
    private lateinit var key: ByteArray
    private lateinit var nonce: String

    fun link() = SkydiveLink(release = {
        reader.cancel()
        inbox.cancel()
        peer?.close()
        peer = null
    }) { request ->
        if (peer == null) open()
        val id = UUID.randomUUID().toString()
        val reply = CompletableDeferred<JSONObject>()
        replies[id] = reply
        try {
            check(!failed) { "临时直连已断开" }
            send("direct.skydive", request.put("nonce", nonce).put("requestId", id), id)
            reply.await()
        } finally { replies.remove(id) }
    }

    private suspend fun open() {
        val offer = DirectQr.decode(payload)
        checkSkyOffer(offer)
        key = CryptoStore.unb64(offer.getString("key"))
        val name = "khLink · 临时预览"
        val connection = DirectPeer(context, { raw ->
            received = true
            if (inbox.trySend(raw).isFailure) inbox.close(IllegalStateException("异常的共享响应"))
        }, {
            runCatching {
                send("direct.hello", JSONObject().put("id", offer.getString("id"))
                    .put("deviceId", device).put("name", name).put("previewOnly", true))
            }.onFailure { inbox.close(it) }
        }, { failed = true; inbox.close(IllegalStateException("临时直连已断开，请确认电脑和手机在同一网络")) })
        peer = connection
        val sdp = connection.answer(offer)
        try {
            DirectSignaling.submit(offer, DirectQr.answer(offer, device, name, sdp), crypto, previewOnly = true) { failed && !received }
        } catch (timeout: java.net.SocketTimeoutException) {
            // A valid welcome can still arrive if the last UDP acknowledgement was lost.
            check(received) { "未连接到电脑，请确认电脑和手机在同一网络" }
        }
        val (welcome, _) = read("direct.welcome")
        check(welcome.getString("pcId") == offer.getString("pcId") && welcome.opt("previewOnly") == true) {
            "电脑未确认临时共享，已断开"
        }
        nonce = welcome.getString("skyNonce").also { check(it.isNotBlank()) }
        // Voice acknowledgements can arrive before a pending JPEG.
        reader.launch {
            try {
                while (true) {
                    val (value, frame) = read("direct.response")
                    completeDirectReply(replies, value, frame, "电脑已停止共享") { id, blobNonce, blob ->
                        crypto.decryptBlobWithKey(key, id, blobNonce, blob)
                    }
                }
            } catch (e: Exception) {
                failed = true
                replies.values.forEach { it.completeExceptionally(e) }
            }
        }
    }

    private fun send(kind: String, value: JSONObject, id: String = UUID.randomUUID().toString()) {
        val encrypted = crypto.encryptWithKey(key, kind, null, id, value)
        val raw = JSONObject().put("id", id).put("kind", kind)
            .put("nonce", encrypted.first).put("ciphertext", encrypted.second)
        check(peer?.send(raw.toString()) == true) { "临时直连已关闭" }
    }

    private suspend fun read(kind: String): Pair<JSONObject, JSONObject> {
        val frame = JSONObject(inbox.receive())
        check(frame.getString("kind") == kind && frame.getString("targetDeviceId") == device) { "共享通道响应异常" }
        val value = crypto.decryptWithKey(key, kind, null, frame.getString("id"), frame.getString("nonce"), frame.getString("ciphertext"))
        return value to frame
    }
}
