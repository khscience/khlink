package vip.fengzhu.bridge

import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.selects.select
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

// A matched account reply may arrive without its separate image attachment.
// Retain only the correlation fields. Never treat a decode error as a lost frame.
private class MissingSkyImage(result: JSONObject) : IllegalStateException("电脑画面缺失，请重新连接") {
    private val lease = result.optString("lease").takeIf { result.optString("state") == "sharing" }
    val frame = result.optString("frame")
    val piece = if (result.has("piece")) result.optInt("piece", -1) else null
    val receipt = result.optString("receipt")
    val receiptFor = result.optLong("receiptFor", -1)
    val receiptFrame = result.optString("receiptFrame")
    val singleImage = piece == null && result.optInt("parts", 1) == 1 && !result.optBoolean("unchanged") &&
        !result.has("base") && !result.has("patch")

    fun belongsTo(current: String?) =
        !current.isNullOrBlank() && lease == current && frame.isNotBlank() && frame != "null"
}

internal fun unpackSkyImage(result: JSONObject?, frame: JSONObject, decrypt: (String, String, String) -> ByteArray) {
    if (result == null || !result.optBoolean("binaryJpeg")) return
    if (frame.isNull("blob") || frame.opt("blob") == "") throw MissingSkyImage(result)
    val blob = frame.getString("blob")
    check(blob.length <= 360032) { "共享画面过大" }
    result.put("jpegBytes", decrypt(frame.getString("id"), frame.getString("blobNonce"), blob))
}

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

internal class SkyPacketNotSent : IllegalStateException("电脑连接当前不可用")

// An operation-specific notice takes precedence over the last displayed
// frame, which necessarily predates the interrupted operation.
internal class SkyActionNotice(message: String, cause: Exception? = null) : IllegalStateException(message, cause)

// A command may already have been accepted before receiving or decoding
// the whole image. Don't tell the user to retry that command.
internal fun skyImageFailure(op: String?, receipt: String, cause: Exception): Exception {
    if (cause is CancellationException) return cause
    val confirmed = when (op) {
        "freefall" -> if (receipt == "freefallStarted") "电脑已接收 Freefall 请求" else null
        "freefallStop" -> if (receipt == "freefallStopped") "电脑已接收停止请求" else null
        "submit" -> if (receipt == "submitted") "电脑已点击发送" else null
        else -> null
    } ?: return cause
    return SkyActionNotice("$confirmed，画面中断，请先核对任务状态，避免重复操作", cause)
}

// Older desktop builds join local Whisper segments with spaces. Only
// all-marker replies are silence. A literal label in a sentence is text.
private val legacySilence = Regex("""\[BLANK_AUDIO\](?: +\[BLANK_AUDIO\])*""")

internal const val SKY_TEXT_TOO_LONG = "指令最多 1200 字，已保留原文"

// Normalize copied Windows line breaks in the editor. The preview and the
// transmitted command must match, and lone controls still require review.
internal fun skyEditorText(value: String): String? =
    value.replace("\r\n", "\n").takeIf { it.length <= 1200 }

// Match the connector before consuming a sequence number. Android keyboards
// and pasted spreadsheets can include tabs that end the desktop session.
internal fun validSkyText(text: String): Boolean = text.isNotBlank() && text.length <= 1200 &&
    text.none { it.code in 0..9 || it.code in 11..31 || it.code == 127 }

// Windows binds dictation to its application grant. On Mac the approval and
// the voice draft survive picture updates, while control confirmations expire.
internal fun freefallSpeechKey(value: JSONObject?): String {
    if (value == null || !value.optBoolean("whisper")) return ""
    val control = value.optString("token")
    if (control.isBlank() || control == "null") return ""
    if (!value.optBoolean("mac")) return control
    val key = value.opt("speechToken") as? String ?: return ""
    return key.takeUnless { it.isBlank() || it == "null" || it == control }.orEmpty()
}

// A desktop auto-listen can still be pending even when the phone never
// started recording. Never send "stop" or toggle an existing listener.
internal fun cancelListenOnFreefallSwitch(frame: String, voice: String, buttons: Set<String>): SkyAction? =
    if ("cancelListen" in buttons && voice != "ready") SkyAction("cancelListen", frame) else null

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

// The first control request precedes the PC's list of granted controls.
// Decide the destination independently of any later tab or permission changes.
internal class SkyLaunch(viaAccount: Boolean, mac: Boolean, startFreefall: Boolean, listenOnConnect: Boolean) {
    val freefall = viaAccount && (mac || startFreefall)
    val autoListen = viaAccount && !freefall && listenOnConnect
}

// The desktop rate-limits opening requests for three seconds. Wait locally,
// before constructing any request or starting the PC consent timeout. Only
// the current account device pair (or one direct session) shares this slot.
internal class SkyOpeningWindow(private val nowMs: () -> Long = { System.nanoTime() / 1_000_000 }) {
    private var nextAt: Long? = null

    @Synchronized fun remaining(): Long = nextAt?.let { (it - nowMs()).coerceAtLeast(0L) } ?: 0L

    // Reserve before dispatch, even if the socket loses the first reply.
    // If two requests woke together only one may proceed.
    @Synchronized fun start(): () -> Unit {
        if (remaining() > 0L) throw SkyActionNotice("已申请共享，请稍后再试")
        val reservedUntil = nowMs() + 3000L
        nextAt = reservedUntil
        // No matched response on early close. The first request may have
        // spent time in transit before the desktop started its own clock.
        // Keep a small margin even when closing immediately after dispatch.
        return {
            synchronized(this) {
                val now = nowMs()
                if (nextAt == reservedUntil && now < reservedUntil)
                    nextAt = maxOf(reservedUntil + 250L, now + 3000L)
            }
        }
    }

    @Synchronized fun record() {
        nextAt = nowMs() + 3000L
    }
}

internal class SkydiveLink(
    private val opening: (() -> SkyOpeningWindow)? = null,
    private val release: (() -> Unit)? = null,
    private val cancelOpening: (() -> Unit)? = null,
    private val coldOpening: Boolean = release != null || cancelOpening != null,
    private val relayed: AtomicLong? = null,
    private val encode: (ByteArray) -> String = { android.util.Base64.encodeToString(it, android.util.Base64.NO_WRAP) },
    private val exchange: suspend (JSONObject) -> JSONObject,
) {
    private companion object {
        val attempts = AtomicLong()
        const val STANDARD_SECONDS = 15
        const val EXTENDED_SECONDS = 30
        const val REPLY_GRACE_MS = 4_000L
    }
    @Volatile private var lease: String? = null
    @Volatile private var paceCancelledOpening: (() -> Unit)? = null
    private var seq = 0L
    private var lastFrame = ""
    private var pendingFrame = ""
    private var allowed = emptySet<String>()
    private var retryToken = ""
    @Volatile private var freefallToken = ""
    private var freefallReceipts = false
    private var freefallReceiptFrame = false
    private var pollRecovery = false
    @Volatile private var dictationTarget = ""
    private val utterances = AtomicLong()
    private data class CancelledClip(val target: String, val id: Long, val first: Long = id)
    private val cancelledClip = AtomicReference<CancelledClip?>(null)
    // Zero means no receipt support. One snapshot per upload keeps the
    // phone deadline and the opt-in sent to the PC consistent across frames.
    @Volatile private var dictationSeconds = 0
    private val readyDictation = MutableStateFlow(0L)

    // A draft is independent of the frame sequence and never goes to the
    // Skydive audio sink. Never retry audio or execute a transcript.
    suspend fun dictate(target: String, blocks: List<ByteArray>): String = withContext(Dispatchers.IO) {
        val grant = lease
        fun current() = !ended && grant != null && grant == lease && target.isNotEmpty() &&
            target == dictationTarget
        check(current()) { "电脑听写不可用，请检查授权" }
        val clips = SkyVoicePacker.utterance(blocks, encode)
        currentCoroutineContext().ensureActive()
        check(current()) { "共享已改变，未发送录音" }
        // A take abandoned during encoding never reaches the connector. Do not
        // spend its upload number or strand the previous cancellation.
        val id = utterances.incrementAndGet()
        val request = JSONObject().put("op", "freefallDictate").put("lease", grant)
            .put("n", id).put("freefallToken", target).put("clips", clips)
        // The standalone cancel may be delayed or lost. Only the next upload
        // on this link and speech grant may retire the abandoned clip.
        cancelledClip.get()?.takeIf { it.id == id - 1 && it.target == target }?.let {
            request.put("cancelThrough", it.id)
        }
        var answered = false
        val reply = try {
            val seconds = dictationSeconds
            val deadline = maxOf(STANDARD_SECONDS, seconds) * 1_000L + REPLY_GRACE_MS
            withTimeoutOrNull(deadline) {
                if (seconds == 0) return@withTimeoutOrNull exchange(request).also { answered = true }
                request.put("wantReceipt", 1)
                if (seconds == EXTENDED_SECONDS) request.put("dictationSeconds", seconds)
                // A matching frame proves the PC finished. Give the direct
                // reply a head start, then race it against one text-only read.
                // Both waiters share the original deadline and cancellation.
                coroutineScope {
                    val direct = async(start = CoroutineStart.UNDISPATCHED) { exchange(request) }
                    val recovered = async {
                        readyDictation.first { it == id }
                        delay(250)
                        val ready = readyDictation.value
                        check(current() && dictationSeconds != 0 && (ready == 0L || ready == id)) {
                            "听写目标已改变，请重试"
                        }
                        // The short-lived receipt can expire while the original
                        // result is still in flight. A missing receipt or a local
                        // transport failure must not cancel that waiter. Explicit
                        // PC rejections and changes of grant still fail closed.
                        if (ready == 0L) return@async null
                        try {
                            exchange(JSONObject().put("op", "freefallDictateRead").put("lease", grant)
                                .put("n", id).put("freefallToken", target))
                        } catch (_: SkyPacketNotSent) {
                            null
                        } catch (_: java.io.IOException) {
                            null
                        } catch (_: CancellationException) {
                            currentCoroutineContext().ensureActive()
                            null
                        }
                    }
                    try {
                        select<JSONObject> {
                            direct.onAwait { it }
                            recovered.onAwait { it ?: direct.await() }
                        }
                    } finally {
                        direct.cancel()
                        recovered.cancel()
                    }
                }.also { answered = true }
            }
                ?: error("电脑听写超时，未提交指令")
        } finally {
            if (!answered && current()) withContext(NonCancellable) {
                cancelledClip.updateAndGet { prior ->
                    // If the most recent upload itself never reached the PC,
                    // an earlier abandoned take can still be transcribing.
                    when {
                        prior == null -> CancelledClip(target, id)
                        prior.id >= id -> prior
                        prior.id == id - 1 && prior.target == target -> prior.copy(id = id)
                        else -> CancelledClip(target, id)
                    }
                }
                // Best effort only. No audio, frame sequence or command in a cancel.
                val cancel = JSONObject().put("op", "freefallDictateCancel").put("lease", grant)
                    .put("n", id).put("freefallToken", target)
                runCatching { withTimeoutOrNull(600) { exchange(cancel) } }
            }
        }
        check(current() && reply.optString("state") == "dictation" && reply.optLong("n") == id) {
            "听写目标已改变，请重试"
        }
        if (reply.optString("error") == "timeout") error("电脑听写超时，请缩短录音或稍后重试")
        if (reply.optString("error") == "unavailable") error("请检查电脑上的 Whisper 本地服务（8178）")
        // Only the matching request can report silence. A stale reply, a
        // malformed transcript or a service failure must stop the recorder.
        if (reply.optString("error") == "empty" && !reply.has("text")) throw EmptyDictation()
        val text = (reply.opt("text") as? String)?.trim().orEmpty()
        // Previous connectors passed through the whisper.cpp silence label.
        if (!reply.has("error") && text.length <= 1200 && legacySilence.matches(text)) throw EmptyDictation()
        check(!reply.has("error") && validSkyText(text) && !text.contains('\n')) { "未识别到有效语音" }
        text
    }
    private val closing = CompletableDeferred<Unit>()
    private val ended get() = closing.isCompleted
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

    // A missed poll and a missed piece both require a fresh, self-contained
    // frame. Never mix its pixels, grants or targets with the missing image.
    private suspend fun fullFrame(read: JSONObject, current: String, echo: String, frame: String): JSONObject {
        currentCoroutineContext().ensureActive()
        check(!ended && current == lease)
        val fresh = withTimeoutOrNull(8500L) { exchange(read) } ?: error("画面接收超时，请重新连接")
        check(!ended && current == lease && fresh.optString("lease") == current &&
            fresh.optString(echo) == frame) { "共享画面已切换，请重新连接" }
        // A replacement of the first plain pull may still require consent.
        // A pending marker is only a read anchor, never a controllable frame.
        if (lastFrame.isEmpty() && frame == pendingFrame && fresh.optString("state") == "pending") {
            check(!fresh.has("frame") && !fresh.has("jpegBytes") && !fresh.has("allowed") &&
                !fresh.has("binaryJpeg") && !fresh.has("jpeg") && !fresh.has("voice") &&
                fresh.opt("pendingFrame") is String && fresh.optString("pendingFrame") != frame) {
                "共享画面已切换，请重新连接"
            }
            return fresh
        }
        check(fresh.optString("state") == "sharing" &&
            fresh.getString("frame").let { it.isNotBlank() && it != frame && it != lastFrame } &&
            !fresh.has("base") && !fresh.has("patch") && !fresh.optBoolean("unchanged") &&
            fresh.optInt("parts", 1) == 1 && fresh.optBoolean("binaryJpeg") &&
            (fresh.get("jpegBytes") as ByteArray).size in 1..270000) { "共享画面已切换，请重新连接" }
        return fresh
    }

    // A lost poll reuses its own slot. An acknowledged receipt consumes
    // its slot first, so its missing image needs the next sequence number.
    private suspend fun refreshImage(quality: SkyQuality, after: String = lastFrame.ifEmpty { pendingFrame }): JSONObject {
        val current = checkNotNull(lease)
        val edge = if (quality == SkyQuality.Low) quality.edge else SkyQuality.Standard.edge
        val read = JSONObject().put("op", "frame").put("lease", current).put("seq", seq)
            .put("refreshAfter", after).put("maxEdge", edge)
        return fullFrame(read, current, "refreshedAfter", after).also {
            check(!it.has("receipt") && !it.has("receiptFor") && !it.has("receiptFrame")) {
                "画面回执不匹配，请重新连接"
            }
        }
    }

    private suspend fun replaceImage(first: JSONObject, current: String, frame: String): JSONObject {
        val read = JSONObject().put("op", "frame").put("lease", current).put("seq", ++seq)
            .put("replaceFrame", frame).put("maxEdge", SkyQuality.High.edge)
        val fresh = fullFrame(read, current, "replacedFrame", frame)
        fresh.put("receipt", first.opt("receipt"))
        fresh.put("receiptFor", first.opt("receiptFor"))
        return fresh
    }

    // Each encrypted reply stays within the existing blob budget. Extra
    // pulls are strictly sequential reads of one image, never control taps.
    private suspend fun finishImage(reply: JSONObject, current: String, frame: String, quality: SkyQuality): JSONObject {
        val count = reply.optInt("parts", 1)
        if (count == 1) return reply
        val replaceable = reply.optInt("replaceable") == 1
        check(count in 2..6 && quality.edge > 1920 && reply.optBoolean("binaryJpeg") && !reply.optBoolean("unchanged"))
        val bytes = ByteArray(count * 270000)
        var offset = 0
        for (index in 0 until count) {
            check(!ended && current == lease)
            val part = if (index == 0) reply else {
                val request = JSONObject().put("op", "piece").put("lease", current).put("frame", frame)
                    .put("seq", ++seq).put("piece", index)
                val result = try {
                    withTimeoutOrNull(if (replaceable) 6500L else 8500L) { exchange(request) }
                } catch (missing: MissingSkyImage) {
                    if (!replaceable || !missing.belongsTo(current) || missing.frame != frame ||
                        missing.piece != index || missing.receipt.isNotEmpty()) throw missing
                    null
                }
                if (result == null) {
                    if (replaceable) return replaceImage(reply, current, frame)
                    error("画面接收超时，请重新连接")
                }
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
        return reply.put("jpegBytes", bytes.copyOf(offset))
    }

    // A lost reply doesn't mean the task failed. Only the same live account
    // lease can return its last receipt, on the very next read-only frame.
    private suspend fun readFreefallReceipt(
        op: String, quality: SkyQuality, prior: MissingSkyImage? = null,
    ): JSONObject {
        val expected = seq
        val current = checkNotNull(lease)
        val read = JSONObject().put("op", "frame").put("lease", current)
            .put("seq", ++seq).put("receiptFor", expected)
        // Newer computers can also fence off a lost request. Never include
        // the command, its target, audio or cancellation in this read.
        val anchor = lastFrame.takeIf { freefallReceiptFrame && it.isNotBlank() }
        if (anchor != null) read.put("receiptFrame", anchor)
        // A receipt is a status check. Avoid a multi-part image on an already
        // lossy link. The next ordinary frame uses the selected quality again.
        val canRefresh = anchor != null && pollRecovery
        if (quality.edge != 0) read.put("maxEdge", if (canRefresh) minOf(quality.edge, SkyQuality.High.edge) else quality.edge)
        val unknown = "未能确认 Freefall 操作，请先在电脑核对，未自动重发"
        currentCoroutineContext().ensureActive()
        check(!ended) { unknown }
        fun matches(receipt: String) = when (receipt) {
            "freefallNotReceived" -> anchor != null && op == "freefall"
            "freefallStopNotReceived" -> anchor != null && op == "freefallStop"
            "freefallStarted", "freefallFailed" -> op == "freefall"
            "freefallStopped", "freefallStopFailed" -> op == "freefallStop"
            "changed" -> true
            else -> false
        }
        val result = try {
            withTimeoutOrNull(8500L) { exchange(read) }
        } catch (missing: MissingSkyImage) {
            // The encrypted receipt survived but its separate attachment did
            // not. Never request the command or receipt again. Only a matched
            // full frame can anchor one more read, with no old controls.
            check(!ended && current == lease && canRefresh && missing.belongsTo(current) &&
                missing.singleImage && missing.frame != lastFrame && missing.receiptFor == expected &&
                missing.receiptFrame == anchor && matches(missing.receipt) &&
                (prior == null || (missing.receipt == prior.receipt && missing.frame != prior.frame))) { unknown }
            seq++
            return try {
                refreshImage(quality, missing.frame).also {
                    check(it.optString("frame") != prior?.frame) { unknown }
                    it.put("receipt", missing.receipt).put("receiptFor", expected).put("receiptFrame", anchor)
                }
            } catch (e: Exception) {
                throw skyImageFailure(op, missing.receipt, e)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) { null }
        check(result != null && !ended && current == lease &&
            result.optString("lease") == current && result.optString("state") == "sharing" &&
            result.optLong("receiptFor", -1) == expected && !result.optBoolean("unchanged") &&
            (anchor == null || result.optString("receiptFrame") == anchor) &&
            !result.has("patch") && !result.has("base") && matches(result.optString("receipt"))) { unknown }
        return result
    }

    // The PC may have already executed the operation. Recover only by
    // reading the original receipt or replacing a plain poll, at most once.
    private suspend fun recoverMissingImage(
        missing: MissingSkyImage, action: SkyAction?, plainPoll: Boolean, quality: SkyQuality,
    ): JSONObject {
        currentCoroutineContext().ensureActive()
        if (ended || !missing.belongsTo(lease) || missing.piece != null || missing.frame == lastFrame) throw missing
        if (plainPoll && missing.receipt.isEmpty()) return refreshImage(quality)
        val op = action?.op
        if ((op != "freefall" && op != "freefallStop") || !freefallReceipts)
            throw skyImageFailure(op, missing.receipt, missing)
        return try {
            readFreefallReceipt(op, quality, missing).also {
                check(it.optString("receipt") == missing.receipt && it.optString("frame") != missing.frame) {
                    "电脑回执不一致，请先核对任务状态，未自动重发"
                }
            }
        } catch (e: Exception) {
            throw skyImageFailure(op, missing.receipt, e)
        }
    }

    private val SkyAction.isFreefall get() = op == "freefall" || op == "freefallStop"

    // One caller serializes frame pulls and controls. Never retain or replay a command.
    suspend fun next(action: SkyAction? = null, listenOnConnect: Boolean = false, quality: SkyQuality = SkyQuality.Auto): JSONObject = withContext(Dispatchers.IO) {
        check(!ended) { "共享已结束" }
        val start = lease == null
        val window = if (start && action == null && opening != null) {
            val wait = opening().remaining()
            if (wait > 0L) withTimeoutOrNull(wait) { closing.await() }
            currentCoroutineContext().ensureActive()
            check(!ended) { "共享已结束" }
            // Look up the route again in case selection or the socket changed.
            opening().also { paceCancelledOpening = it.start() }
        } else null
        val packet = JSONObject()
        if (quality.edge != 0) packet.put("maxEdge", quality.edge)
        if (action != null) {
            check(!start && action.frame == lastFrame && action.op in allowed) { "画面已刷新，请重新确认" }
            if (action.op in setOf("fill", "draft", "submit", "freefall")) {
                check(validSkyText(action.text)) { "请核对指令长度，移除制表符和控制字符" }
                packet.put("text", action.text)
            }
            packet.put("op", action.op).put("frame", action.frame)
            if (action.op == "retry" || action.op == "resume") {
                check(retryToken.isNotBlank() && action.target == retryToken) { "电脑按钮已变化，请重新确认" }
                packet.put("retryToken", retryToken)
                retryToken = ""
            }
            if (action.isFreefall) {
                check(freefallToken.isNotBlank() && action.target == freefallToken) { "Freefall 目标已变化，请重新确认" }
                packet.put("freefallToken", freefallToken)
                // A user may type instead of recording again. Carry the lost
                // cancellation only on that explicitly confirmed command.
                if (action.op == "freefall") cancelledClip.get()?.let { clip ->
                    if (clip.id == utterances.get() && clip.target == dictationTarget) {
                        packet.put("cancelThrough", clip.id)
                        if (clip.first < clip.id) packet.put("cancelFrom", clip.first)
                    }
                }
                freefallToken = ""
            }
        } else packet.put("op", if (start) "begin" else "frame")
        if (start) packet.put("attempt", attempts.incrementAndGet()).put("preview", 2).put("freefall", 1).put("freefallMac", 1)
        else packet.put("lease", lease).put("seq", ++seq)
        if (listenOnConnect && !start && seq == 1L && action == null && lastFrame.isEmpty())
            packet.put("listen", true)
        if (lastFrame.isNotEmpty()) packet.put("base", lastFrame)
        val freefallAction = action?.isFreefall == true
        val plainPoll = action == null && !start && !packet.has("listen") &&
            (pendingFrame.isNotEmpty() || (lastFrame.isNotEmpty() && pollRecovery))
        val timeout = when {
            // Leave room for a replacement before the 10 s lease expires.
            plainPoll -> 5500L
            // Cancellable openings can wait for the Windows consent process. Its cold
            // launch has a 30 s limit. Subsequent pulls still use the idle lease.
            start && coldOpening -> 35000L
            start -> 9500L
            // Allow capture, grant checks and the Mac task call to finish.
            // Keep time for a status pull before the 10 s desktop watchdog.
            freefallAction -> if (freefallReceipts) 6500L else 8500L
            // Retry revalidates the original control twice on Windows. A short
            // timeout can lose its receipt after a successful invocation.
            action == null || action.op == "retry" || action.op == "resume" -> 8500L // Below the computer's ten-second watchdog.
            else -> 4000L
        }
        try {
            receiveFrame(packet, action, timeout, plainPoll, quality).also {
                // Use the first matched response as the upper bound for the PC's
                // opening time. Never prolong the wait for frames or commands.
                window?.record()
            }
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            if (!freefallAction || e is SkyActionNotice) throw e
            // The socket can fail after the PC has already started the command.
            // A replacement connection cannot query the original lease.
            val request = if (action.op == "freefallStop") "停止请求" else "指令"
            val detail = if (e is SkyComputerError) e.message.orEmpty().take(60) + "。"
                else "未能确认电脑是否收到 Freefall$request。"
            throw SkyActionNotice(detail + "请先核对电脑，未自动重发。", e)
        }
    }

    private suspend fun receiveFrame(
        packet: JSONObject, action: SkyAction?, timeout: Long, plainPoll: Boolean, quality: SkyQuality,
    ): JSONObject {
        var reply = try {
            withTimeoutOrNull(timeout) { exchange(packet) }
        } catch (missing: MissingSkyImage) {
            recoverMissingImage(missing, action, plainPoll, quality)
        } ?: if (plainPoll) refreshImage(quality)
            else if (action != null && action.isFreefall && freefallReceipts) readFreefallReceipt(action.op, quality)
            else error(if (action == null) "未收到电脑画面，共享已断开" else "未收到操作回执，请检查电脑，未自动重发")
        // A direct transport may finish a read after the user has disconnected.
        check(!ended) { "共享已结束" }
        val received = reply.getString("lease")
        check(received.isNotBlank() && (lease == null || received == lease)) { "共享会话已切换" }
        lease = received
        when (reply.optString("state")) {
            "pending" -> {
                check(lastFrame.isEmpty() && reply.getString("code").matches(Regex("[0-9]{6}")))
                pendingFrame = (reply.opt("pendingFrame") as? String)?.takeIf { it.isNotBlank() && it.length <= 64 }.orEmpty()
            }
            "sharing" -> {
                if (reply.has("patch") || reply.has("base")) {
                    check(lastFrame.isNotEmpty() && reply.getString("base") == lastFrame) { "共享画面已切换，请重新连接" }
                }
                val frame = reply.getString("frame").also { check(it.isNotBlank() && it != lastFrame) }
                reply = try {
                    finishImage(reply, received, frame, quality)
                } catch (e: Exception) {
                    throw skyImageFailure(action?.op, reply.optString("receipt"), e)
                }
                // The last piece can also arrive after close while assembling a 4K frame.
                check(!ended) { "共享已结束" }
                pendingFrame = ""
                lastFrame = reply.getString("frame")
                pollRecovery = reply.optInt("pollRecovery") == 1
                voiceReady = reply.optString("voice") == "ready"
                retryToken = reply.optString("retryToken")
                freefallToken = reply.optJSONObject("freefall")?.optString("token").orEmpty()
                freefallReceipts = freefallToken.isNotEmpty() && reply.optInt("freefallReceipts") == 1
                freefallReceiptFrame = freefallReceipts && reply.optInt("freefallReceiptFrame") == 1
                val buttons = reply.getJSONArray("allowed")
                allowed = (0 until buttons.length()).map { buttons.getString(it) }.toSet()
                dictationTarget = if ("freefall" in allowed) freefallSpeechKey(reply.optJSONObject("freefall")) else ""
                dictationSeconds = when {
                    dictationTarget.isEmpty() || reply.optInt("dictationRecovery") != 1 -> 0
                    reply.opt("dictationSeconds") == EXTENDED_SECONDS -> EXTENDED_SECONDS
                    else -> STANDARD_SECONDS
                }
                readyDictation.value = if (dictationSeconds != 0) reply.optLong("dictationReady", 0) else 0L
            }
            else -> error("电脑已结束共享")
        }
        return reply
    }

    suspend fun close() {
        if (!closing.complete(Unit)) return
        withContext(NonCancellable + Dispatchers.IO) {
            try {
                // If the link has already died, the PC watchdog revokes local consent.
                if (lease == null) {
                    paceCancelledOpening?.invoke()
                    runCatching { cancelOpening?.invoke() }
                }
                else lease?.let { id -> runCatching { withTimeoutOrNull(900) { exchange(JSONObject().put("op", "end").put("lease", id)) } } }
            } finally { release?.invoke() }
        }
    }
}
