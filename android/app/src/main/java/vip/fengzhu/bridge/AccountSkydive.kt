package vip.fengzhu.bridge

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CompletableDeferred
import org.json.JSONObject

// Only an error from the matched PC, phone, request and session can be
// shown alongside an interrupted action. Never display raw socket errors.
internal class SkyComputerError(message: String) : IllegalStateException(message)

// These replies are ephemeral. They never enter the conversation queue, disk cache or retry path.
internal class AccountSkydive(private val onLiveReply: () -> Unit = {}) {
    private class Pending(val pc: String, val phone: String, val session: String, val traffic: AtomicLong) {
        val reply = CompletableDeferred<JSONObject>()
    }
    private val pending = ConcurrentHashMap<String, Pending>()
    private val disconnects = AtomicLong()
    private val openings = mutableMapOf<Pair<String, String>, SkyOpeningWindow>()

    @Synchronized private fun openingFor(pc: String, phone: String): SkyOpeningWindow {
        val key = pc to phone
        openings.entries.removeAll { it.key != key && it.value.remaining() == 0L }
        return openings.getOrPut(key) { SkyOpeningWindow() }
    }

    fun link(
        pc: String, phone: String, current: () -> Boolean,
        selected: () -> Boolean = { true }, send: (JSONObject) -> Unit,
    ): SkydiveLink {
        val generation = disconnects.get()
        val session = UUID.randomUUID().toString()
        val started = AtomicBoolean()
        val cancelled = AtomicBoolean()
        val traffic = AtomicLong()
        fun envelope(id: String, packet: JSONObject) = JSONObject()
            .put("action", "skydive.preview").put("requestId", id)
            .put("args", packet.put("sessionId", session).put("phoneId", phone)
                .put("pcId", pc).put("sentAt", System.currentTimeMillis()))
        fun retire() {
            cancelled.set(true)
            // Do not decode a late JPEG or refresh the PC heartbeat after closing.
            // A new share can already be using the same account socket.
            pending.forEach { (id, read) ->
                if (read.session == session && pending.remove(id, read))
                    read.reply.completeExceptionally(IllegalStateException("共享已结束"))
            }
        }
        return SkydiveLink(opening = {
            if (generation != disconnects.get() || !current() || !selected()) throw SkyActionNotice("电脑连接已切换，请重新申请共享")
            openingFor(pc, phone)
        }, relayed = traffic, cancelOpening = {
            retire()
            if (started.get() && current()) send(envelope("sky-" + UUID.randomUUID(), JSONObject().put("op", "cancel")))
        }) { packet ->
            val op = packet.getString("op")
            if (op == "end") retire()
            val id = "sky-" + UUID.randomUUID()
            val read = Pending(pc, phone, session, traffic)
            pending[id] = read
            try {
                // Selection can change while the original account socket is still live.
                // Only tear down the original lease through that socket. Never reroute
                // a frame, microphone packet, or command to the newly selected PC.
                fun allowed() = current() && (op == "end" ||
                    (!cancelled.get() && (op != "begin" || generation == disconnects.get()) && selected()))
                // This check precedes send. A selection change after sending
                // is different: the command may have reached the original PC.
                if (!allowed()) throw SkyActionNotice("电脑连接已切换，请重新申请共享")
                val request = envelope(id, packet)
                if (op == "begin") {
                    started.set(true)
                    check(!cancelled.get()) { "共享已结束" }
                }
                send(request)
                traffic.addAndGet(skyRelayBytes(request.toString().toByteArray().size))
                val value = read.reply.await()
                check(allowed()) { "电脑连接已切换，请重新申请共享" }
                // Only a reply matched to this live device, request and session
                // proves the PC is reachable. Ignore late and unrelated frames.
                if (op != "end" || selected()) onLiveReply()
                value
            } finally { pending.remove(id, read) }
        }
    }

    fun receive(frame: JSONObject, payload: JSONObject, decrypt: (String, String, String) -> ByteArray): Boolean {
        val id = payload.optString("requestId")
        if (!id.startsWith("sky-")) return false
        // The waiter removes itself in finally, which may run after another
        // socket callback. Don't decode a duplicate frame or a closed request.
        val read = pending[id]?.takeIf { it.reply.isActive } ?: return true
        if (frame.optLong("sequence") != 0L || !frame.isNull("threadId")) return true
        if (frame.optString("sourceDeviceId") != read.pc || frame.optString("targetDeviceId") != read.phone) return true
        read.traffic.addAndGet(2L * (frame.optString("ciphertext").length + frame.optString("blob").length + 330))
        if (payload.optString("sessionId") != read.session) {
            // Old connectors return a normal unknown-command error without the session id.
            if (!payload.has("sessionId") && !payload.optBoolean("ok"))
                read.reply.completeExceptionally(IllegalStateException("请更新电脑上的 khLink 连接器后再试"))
            return true
        }
        runCatching {
            if (!payload.optBoolean("ok"))
                throw SkyComputerError(payload.optString("error").take(120).ifBlank { "电脑已结束共享" })
            payload.getJSONObject("result").also { unpackSkyImage(it, frame, decrypt) }
        }.onSuccess { read.reply.complete(it) }.onFailure { read.reply.completeExceptionally(it) }
        return true
    }

    fun disconnect(error: Throwable) {
        disconnects.incrementAndGet()
        pending.values.forEach { it.reply.completeExceptionally(error) }
    }
}
