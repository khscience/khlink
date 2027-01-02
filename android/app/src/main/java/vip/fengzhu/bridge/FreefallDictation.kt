package vip.fengzhu.bridge

import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

internal typealias DictationSource = suspend (stop: () -> Boolean, send: (ByteArray, Float) -> Unit) -> Unit

internal fun appendSpeech(draft: String, phrase: String): String {
    check(phrase.isNotBlank()) { "未识别到有效语音" }
    fun Char?.word() = this != null && this.code < 128 && this.isLetterOrDigit()
    val gap = if (draft.lastOrNull().word() && phrase.firstOrNull().word()) " " else ""
    val result = draft + gap + phrase
    check(validSkyText(result)) { "请检查听写内容，指令最多 1200 字" }
    return result
}

internal class EmptyDictation : IllegalStateException("未识别到有效语音")

// A gap belongs to the draft, not to the card. Keep it through tab changes
// and show it again in review, never include it in the command itself.
internal data class FreefallDraft(val text: String = "", val gap: String = "", val interrupted: Boolean = false) {
    val warning: String get() = if (!interrupted) gap else
        listOf(gap, "听写已中断，仅保留已识别的文字，请核对").filter { it.isNotEmpty() }.joinToString("\n")

    fun recognized(words: String, missed: String, stopped: Boolean = false) =
        copy(text = words, gap = missed.ifEmpty { gap }, interrupted = interrupted || stopped)
}

private fun List<ByteArray>.wipe() = forEach { it.fill(0) }

// One AudioRecord session, one ordered consumer. Never block the recorder
// on Whisper or allow unbounded buffering when the computer is slow.
internal suspend fun continuousDictation(
    capture: DictationSource,
    stop: () -> Boolean,
    level: (Float) -> Unit,
    recordingEnded: (stoppedEarly: Boolean) -> Unit,
    recognize: suspend (List<ByteArray>) -> String,
    append: (String) -> Unit,
    missed: (Int) -> Unit = { throw EmptyDictation() },
) = coroutineScope {
    val pending = Channel<List<ByteArray>>(2, onUndeliveredElement = { it.wipe() })
    // Keep the first clip responsive. If another clip is already waiting
    // behind the one being recognized, let short phrases share a request.
    // This counter is only a batching hint. The channel enforces the limit.
    val waiting = AtomicInteger()
    fun offer(clip: List<ByteArray>): Boolean {
        waiting.incrementAndGet()
        if (pending.trySend(clip).isSuccess) return true
        waiting.decrementAndGet()
        return false
    }
    val recorder = launch(Dispatchers.IO) {
        var batch = mutableListOf<ByteArray>()
        var voiced = 0
        var quiet = 0
        var pauseAt = 0
        var voicedBeforePause = 0
        // A full queue leaves ownership of this last batch with the recorder.
        // Release AudioRecord before ever suspending on a slow recognizer.
        var full = false
        fun flush() {
            if (voiced >= 2) {
                while (batch.size < 5) batch.add(ByteArray(SkyVoicePacker.BLOCK))
                // Only look back at the wire limit. A shorter take still travels
                // as one request. Never leave an isolated sound in the tail.
                if (batch.size == 166 && quiet < 4 && pauseAt > 0 && voiced - voicedBeforePause >= 2) {
                    if (!offer(batch.take(pauseAt))) {
                        // Backpressure: keep the complete, still legal last batch.
                        full = true
                        return
                    }
                    batch = batch.drop(pauseAt).toMutableList()
                    voiced -= voicedBeforePause
                    pauseAt = 0
                    return
                }
                if (!offer(batch)) {
                    full = true
                    return
                }
            } else batch.wipe()
            batch = mutableListOf()
            voiced = 0
            quiet = 0
            pauseAt = 0
        }
        try {
            capture({ full || stop() }) { pcm, strength ->
                ensureActive()
                // Do not keep buffering even if a source ignores its stop signal.
                check(!full) { "电脑识别跟不上，已停止听写，请核对草稿" }
                level(strength)
                if (strength > .1f) {
                    voiced++
                    quiet = 0
                } else {
                    quiet++
                    // Retain 300 ms of soft lead-in, skip pauses and isolated clicks.
                    if (voiced == 0 && batch.size >= 5) batch.removeAt(0).fill(0)
                }
                batch.add(pcm.copyOf())
                if (voiced >= 2 && quiet > 17) {
                    batch.removeAt(batch.size - 6).fill(0)
                    quiet--
                }
                // A deferred sentence boundary may be the only safe cut
                // before a long phrase. Keep it even in the first half.
                if (voiced >= 2 && (quiet >= 12 || (quiet >= 4 && batch.size >= 85))) {
                    pauseAt = batch.size - quiet / 2
                    voicedBeforePause = voiced
                }
                // Give a busy PC up to six seconds of short phrases per
                // normal pause. Keep the existing early cut near ten seconds.
                // During a long pause, keep both the trailing silence and
                // 300 ms of soft onset without filling a clip with silence.
                if (batch.size == 166 || (batch.size >= 135 && quiet >= 4) ||
                    (voiced > 0 && quiet >= 12 && (voiced < 2 || batch.size >= 100 || waiting.get() == 0))) {
                    flush()
                }
            }
            ensureActive()
            val stoppedEarly = full && !stop()
            if (!full) flush()
            recordingEnded(stoppedEarly)
            if (full) {
                // Transfer ownership before send. The channel wipes an
                // undelivered tail on cancellation, the reader wipes it otherwise.
                val tail = batch
                batch = mutableListOf()
                waiting.incrementAndGet()
                pending.send(tail)
            }
        } finally {
            batch.wipe()
            pending.close()
        }
    }
    var part = 0
    var consecutiveMisses = 0
    try {
        for (sentence in pending) {
            waiting.decrementAndGet()
            part++
            try {
                val text = try {
                    recognize(sentence)
                } catch (_: EmptyDictation) {
                    currentCoroutineContext().ensureActive()
                    missed(part)
                    check(++consecutiveMisses < 3) { "连续三段没听清，已停止听写" }
                    continue
                }
                currentCoroutineContext().ensureActive()
                consecutiveMisses = 0
                append(text)
            } finally {
                sentence.wipe()
            }
        }
    } finally {
        recorder.cancel()
        pending.cancel()
    }
}
