package vip.fengzhu.bridge

import java.util.concurrent.atomic.AtomicLong
import java.util.UUID
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

internal data class SkyScale(val scale: Float, val panX: Float, val panY: Float)

// Image uses Fit. Only zoom the fitted bitmap, and pan within its actual pixels.
internal fun skyScale(w: Int, h: Int, iw: Int, ih: Int, fullWidth: Boolean, zoom: Float, cover: Boolean = false): SkyScale {
    if (minOf(w, h, iw, ih) <= 0) return SkyScale(1f, 0f, 0f)
    val fit = minOf(w.toFloat() / iw, h.toFloat() / ih)
    val ratio = when {
        !fullWidth -> fit
        cover -> maxOf(w.toFloat() / iw, h.toFloat() / ih)
        else -> w.toFloat() / iw
    } * zoom
    return SkyScale(ratio / fit, maxOf(0f, (iw * ratio - w) / 2), maxOf(0f, (ih * ratio - h) / 2))
}

internal data class SkyPanel(val x: Int, val y: Int, val width: Int, val height: Int) {
    companion object {
        fun parse(box: JSONObject?, imageWidth: Int, imageHeight: Int): SkyPanel? {
            if (box == null || imageWidth <= 0 || imageHeight <= 0) return null
            val sw = box.optInt("screenWidth")
            val sh = box.optInt("screenHeight")
            val w = box.optInt("w")
            val h = box.optInt("h")
            val x = box.optInt("x", -1)
            val y = box.optInt("y", -1)
            if (sw !in 1..65536 || sh !in 1..65536 || w !in 1..sw || h !in 1..sh ||
                x !in 0..(sw - w) || y !in 0..(sh - h)) return null
            // Round outward so a panel clipped by the top edge remains legible.
            val left = x * imageWidth / sw
            val top = y * imageHeight / sh
            val right = ((x + w) * imageWidth + sw - 1) / sw
            val bottom = ((y + h) * imageHeight + sh - 1) / sh
            return SkyPanel(left, top, right - left, bottom - top)
        }
    }
}

internal enum class SkyQuality(val label: String, val edge: Int) {
    Auto("自动", 0), Low("流畅", 960), Standard("标准", 1280), High("高清", 1920),
    Qhd("2K", 2560), Uhd("4K", 3840)
}

internal data class SkyAction(val op: String, val frame: String, val text: String = "", val target: String = "") {
    // A tap can arrive during a pull. Drafts and activation belong to the
    // approved session. Native controls must still refer to the exact panel.
    fun onFrame(id: String, buttons: Set<String>, token: String): SkyAction? {
        if (op !in buttons) return null
        if (op !in setOf("draft", "open", "listen", "cancelListen") && (target.isBlank() || token != target)) return null
        return copy(frame = id)
    }
}

// The intent belongs to one visible, authorized lease. Never resend an unmute
// on a poll, and never interpret "app opened" as "audio is being consumed".
internal enum class SkyMicIntent {
    Idle, Start, Waiting, Cancel;

    val pending get() = this == Start || this == Waiting

    fun step(voice: String, buttons: Set<String>, permitted: Boolean): SkyMicStep = when {
        this == Idle -> SkyMicStep(Idle)
        this == Cancel || !permitted -> SkyMicStep(Idle, "cancelListen".takeIf { it in buttons })
        voice == "ready" -> SkyMicStep(Idle, capture = true)
        voice != "input" && voice != "panel" -> SkyMicStep(Idle)
        "cancelListen" in buttons -> SkyMicStep(Waiting)
        this == Start && "listen" in buttons -> SkyMicStep(Waiting, "listen")
        else -> SkyMicStep(Idle)
    }
}

internal data class SkyMicStep(val next: SkyMicIntent, val op: String? = null, val capture: Boolean = false)

internal class SkydiveLink(
    private val release: (() -> Unit)? = null,
    private val cancelOpening: (() -> Unit)? = null,
    private val relayed: AtomicLong? = null,
    private val encode: (ByteArray) -> String = { android.util.Base64.encodeToString(it, android.util.Base64.NO_WRAP) },
    private val exchange: suspend (JSONObject) -> JSONObject,
) {
    private companion object { val attempts = AtomicLong() }
    @Volatile private var lease: String? = null
    private var seq = 0L
    private var lastFrame = ""
    private var allowed = emptySet<String>()
    private var retryToken = ""
    @Volatile private var ended = false
    @Volatile private var voiceReady = false
    @Volatile private var lastSkip = 0L
    /** Account traffic of this share so far, or null when nothing passes the relay. */
    fun relayedBytes() = relayed?.get()
    fun recentlySkipped() = lastSkip != 0L && System.nanoTime() - lastSkip < 2_500_000_000L

    private class InterruptedVoice(message: String) : IllegalStateException(message)

    // An interruption never starts a new sharing session or replays a packet.
    // Each attempt closes the old recorder first and negotiates a fresh stream.
    suspend fun streamVoiceRecovering(
        enabled: () -> Boolean,
        retrying: suspend (Int) -> Unit,
        onDelivered: suspend () -> Unit = {},
        capture: suspend (send: (ByteArray) -> Unit) -> Unit,
    ) {
        val grant = checkNotNull(lease)
        val backoff = longArrayOf(450, 1200, 2500)
        var failures = 0
        while (true) {
            currentCoroutineContext().ensureActive()
            if (ended || !voiceReady || grant != lease || !enabled()) return
            val started = System.nanoTime()
            try {
                streamVoice(onDelivered = onDelivered) { send ->
                    currentCoroutineContext().ensureActive()
                    if (!ended && voiceReady && enabled()) capture(send)
                }
                return
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                currentCoroutineContext().ensureActive()
                if (ended || !voiceReady || grant != lease || !enabled()) return
                // Older connectors report transient failures as text.
                val transient = e is InterruptedVoice || e is java.io.IOException ||
                    (e is IllegalStateException && e.message in setOf(
                        "语音已断开", "语音数据持续中断，已关闭麦克风，请重新开启",
                        "电脑语音输入已中断，请核对 Skydive 和虚拟麦克风",
                        "请重新开启手机语音", "语音包无效或顺序已变化"
                    ))
                if (!transient) throw e
                if (System.nanoTime() - started >= 15_000_000_000L) failures = 0
                if (failures == backoff.size) throw IllegalStateException("语音重连失败，请重新开启语音", e)
                retrying(failures + 1)
                delay(backoff[failures++])
            }
        }
    }

    // Voice has its own nonce and ordered clock. Never make capture wait for a
    // screen refresh or buffer speech for later delivery after a network stall.
    suspend fun streamVoice(
        onDelivered: suspend () -> Unit = {},
        capture: suspend (send: (ByteArray) -> Unit) -> Unit
    ) = withContext(Dispatchers.IO) {
        val grant = checkNotNull(lease)
        check(!ended && voiceReady) { "电脑未准备好接收语音" }
        val stream = UUID.randomUUID().toString()
        lastSkip = 0L
        fun packet(op: String) = JSONObject().put("op", op).put("lease", grant).put("stream", stream)
        // The receiver only accepts consecutive packets on one stream. A later
        // confirmed write covers a missing receipt, never a missing audio packet.
        val confirmed = AtomicLong(0)
        val delivered = java.util.concurrent.atomic.AtomicBoolean(false)
        suspend fun acknowledged(msg: JSONObject): JSONObject? {
            val index = msg.getLong("n")
            val result = withTimeoutOrNull(5000L) { exchange(msg) }
            if (result == null) {
                if (index > 0 && confirmed.get() > index) return null
                throw InterruptedVoice("语音响应超时，已关闭麦克风")
            }
            check(result.optString("stream") == stream && result.optLong("n", -1) == index) {
                "语音连接已切换，已关闭麦克风"
            }
            confirmed.updateAndGet { maxOf(it, index) }
            // Opening a stream and dropping stale packets both generate receipts.
            // Only a confirmed write to the live Windows sink is evidence of delivery.
            if (result.optBoolean("skipped")) lastSkip = System.nanoTime()
            else if (index > 0 && !result.optBoolean("quiet") && !ended && voiceReady &&
                delivered.compareAndSet(false, true)) onDelivered()
            return result
        }
        try {
            // Older connectors do not offer the packed form and get plain PCM.
            val packed = acknowledged(packet("voiceOpen").put("n", 0))?.optInt("packed") == 1
            check(!ended && voiceReady)
            coroutineScope {
                // Only outstanding receipts, never an audio queue. A large JPEG on
                // the downlink may delay ACKs even while uplink audio arrives on time.
                // The computer still rejects stale audio against its own clock.
                val slots = Semaphore(96)
                var n = 0L
                fun deliver(frame: JSONObject) {
                    if (!slots.tryAcquire()) throw InterruptedVoice("网络延迟过大，语音已停止，请重试")
                    launch(start = CoroutineStart.UNDISPATCHED) {
                        try { acknowledged(frame) } finally { slots.release() }
                    }
                }
                val packer = SkyVoicePacker { slot, data ->
                    deliver(packet("voice").put("n", ++n).put("slot", slot).put("adpcm", if (data.isEmpty()) "" else encode(data)))
                }
                capture { audio ->
                    ensureActive()
                    check(!ended && voiceReady) { "电脑已停止接收语音" }
                    if (packed) packer.push(audio)
                    else deliver(packet("voice").put("n", ++n).put("pcm", encode(audio)))
                }
            }
        } finally {
            if (!ended) withContext(NonCancellable) {
                runCatching { withTimeoutOrNull(450) { exchange(packet("voiceClose")) } }
            }
        }
    }

    // Each encrypted reply stays within the existing blob budget. Extra
    // pulls are strictly sequential reads of one image, never control taps.
    private suspend fun finishImage(reply: JSONObject, current: String, frame: String, quality: SkyQuality) {
        val count = reply.optInt("parts", 1)
        if (count == 1) return
        check(count in 2..6 && quality.edge > 1920 && reply.optBoolean("binaryJpeg") && !reply.optBoolean("unchanged"))
        val bytes = ByteArray(count * 270000)
        var offset = 0
        for (index in 0 until count) {
            check(!ended && current == lease)
            val part = if (index == 0) reply else {
                val request = JSONObject().put("op", "piece").put("lease", current).put("frame", frame)
                    .put("seq", ++seq).put("piece", index)
                val result = withTimeoutOrNull(8500L) { exchange(request) } ?: error("画面接收超时，请重新连接")
                check(result.getString("lease") == current && result.getString("frame") == frame &&
                    result.getString("state") == "sharing" && result.getInt("piece") == index &&
                    result.optBoolean("binaryJpeg")) { "共享画面已切换，请重新连接" }
                result
            }
            val block = part.get("jpegBytes") as ByteArray
            check(block.size in 1..270000 && (index == count - 1 || block.size == 270000))
            block.copyInto(bytes, offset)
            offset += block.size
        }
        reply.put("jpegBytes", bytes.copyOf(offset))
    }

    // One caller serializes frame pulls and controls. Never retain or replay a command.
    suspend fun next(action: SkyAction? = null, listenOnConnect: Boolean = false, quality: SkyQuality = SkyQuality.Auto): JSONObject = withContext(Dispatchers.IO) {
        check(!ended) { "共享已结束" }
        val start = lease == null
        val packet = JSONObject()
        if (quality.edge != 0) packet.put("maxEdge", quality.edge)
        if (action != null) {
            check(!start && action.frame == lastFrame && action.op in allowed) { "画面已刷新，请重新确认" }
            packet.put("op", action.op).put("frame", action.frame)
            if (action.op == "retry" || action.op == "resume") {
                check(retryToken.isNotBlank() && action.target == retryToken) { "电脑按钮已变化，请重新确认" }
                packet.put("retryToken", retryToken)
                retryToken = ""
            }
            if (action.op in setOf("fill", "draft", "submit")) packet.put("text", action.text)
        } else packet.put("op", if (start) "begin" else "frame")
        if (start) packet.put("attempt", attempts.incrementAndGet()).put("preview", 2)
        else packet.put("lease", lease).put("seq", ++seq)
        if (listenOnConnect && !start && seq == 1L && action == null && lastFrame.isEmpty())
            packet.put("listen", true)
        if (lastFrame.isNotEmpty()) packet.put("base", lastFrame)
        val timeout = when {
            start && release != null -> 35000L
            start -> 9500L
            // Retry revalidates the original control twice on Windows. A short
            // timeout can lose its receipt after a successful invocation.
            action == null || action.op == "retry" || action.op == "resume" -> 8500L // Below the computer's ten-second watchdog.
            else -> 4000L
        }
        val reply = withTimeoutOrNull(timeout) { exchange(packet) }
            ?: error(if (action == null) "未收到电脑画面，共享已断开" else "未收到操作回执，请检查电脑，未自动重发")
        val received = reply.getString("lease")
        check(received.isNotBlank() && (start || received == lease)) { "共享会话已切换" }
        lease = received
        when (reply.optString("state")) {
            "pending" -> check(lastFrame.isEmpty() && reply.getString("code").matches(Regex("[0-9]{6}")))
            "sharing" -> {
                if (reply.has("patch") || reply.has("base")) {
                    check(lastFrame.isNotEmpty() && reply.getString("base") == lastFrame) { "共享画面已切换，请重新连接" }
                }
                val frame = reply.getString("frame").also { check(it.isNotBlank() && it != lastFrame) }
                finishImage(reply, received, frame, quality)
                lastFrame = frame
                voiceReady = reply.optString("voice") == "ready"
                retryToken = reply.optString("retryToken")
                val buttons = reply.getJSONArray("allowed")
                allowed = (0 until buttons.length()).map { buttons.getString(it) }.toSet()
            }
            else -> error("电脑已结束共享")
        }
        reply
    }

    suspend fun close() {
        if (ended) return
        ended = true
        withContext(NonCancellable + Dispatchers.IO) {
            try {
                // If the link has already died, the PC watchdog revokes local consent.
                if (lease == null) runCatching { cancelOpening?.invoke() }
                else lease?.let { id -> runCatching { withTimeoutOrNull(900) { exchange(JSONObject().put("op", "end").put("lease", id)) } } }
            } finally { release?.invoke() }
        }
    }
}
