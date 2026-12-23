package vip.fengzhu.bridge

import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch

internal data class ComputerTransferProgress(val received: Long = 0, val total: Long = 0)

/** A page observes a transfer; it does not own the transfer's lifetime. */
internal class SharedFileTransfers(private val scope: CoroutineScope) {
    private data class Entry(val task: Deferred<File>, val updates: MutableStateFlow<ComputerTransferProgress>)
    private val lock = Any()
    private val entries = mutableMapOf<String, Entry>()
    private val _progress = MutableStateFlow<Map<String, ComputerTransferProgress>>(emptyMap())
    val progress: StateFlow<Map<String, ComputerTransferProgress>> = _progress

    suspend fun await(key: String, listener: (Long, Long) -> Unit,
        fetch: suspend ((Long, Long) -> Unit) -> File): File = coroutineScope {
        val entry = synchronized(lock) {
            entries[key] ?: run {
                val updates = MutableStateFlow(ComputerTransferProgress())
                lateinit var created: Entry
                val task = scope.async(start = CoroutineStart.LAZY) {
                    fetch { received, total ->
                        synchronized(lock) {
                            if (entries[key] === created) {
                                val next = ComputerTransferProgress(received, total)
                                updates.value = next
                                _progress.value = _progress.value + (key to next)
                            }
                        }
                    }
                }
                created = Entry(task, updates)
                entries[key] = created
                _progress.value = _progress.value + (key to updates.value)
                task.invokeOnCompletion {
                    synchronized(lock) {
                        if (entries[key] === created) {
                            entries.remove(key)
                            _progress.value = _progress.value - key
                        }
                    }
                }
                created
            }
        }
        entry.task.start()
        val observer = launch { entry.updates.collect { listener(it.received, it.total) } }
        try { entry.task.await() } finally { observer.cancel() }
    }

    fun cancel(key: String) {
        val task = synchronized(lock) {
            val removed = entries.remove(key)
            if (removed != null) _progress.value = _progress.value - key
            removed?.task
        }
        task?.cancel()
    }

    fun cancelAll() {
        val tasks = synchronized(lock) {
            val old = entries.values.map { it.task }
            entries.clear(); _progress.value = emptyMap()
            old
        }
        tasks.forEach { it.cancel() }
    }
}

/** Keep the old three-chunk limit on slow links; widen only when the last batch was fast. */
internal fun computerFetchParallelism(bytes: Long, elapsedMs: Long): Int {
    if (bytes <= 0) return 3
    val bytesPerSecond = bytes.toDouble() * 1_000 / elapsedMs.coerceAtLeast(1)
    return when {
        bytesPerSecond >= 2 * 1024 * 1024 -> 8
        bytesPerSecond >= 768 * 1024 -> 6
        else -> 3
    }
}

/**
 * The computer's file changed while it was coming over (size or chunk length
 * no longer adds up): the partial copy is useless and is thrown away.
 */
internal class ComputerFileChangedException(message: String) : IllegalStateException(message)

/**
 * What a kept `.part` download records so a later attempt continues it.
 * [received] is the contiguous prefix already on the phone. Traffic on
 * 2026-11-23/24 showed a 471 MB video sent twice and a 138 MB one three
 * times: every failed attempt used to start again from byte 0.
 */
internal data class PartialFetchRecord(val path: String, val scope: String, val name: String,
    val total: Long, val modifiedAt: Long, val received: Long, val updatedAt: Long = 0)

internal fun partialFetchRecordJson(record: PartialFetchRecord): String = org.json.JSONObject()
    .put("path", record.path).put("scope", record.scope).put("name", record.name).put("total", record.total)
    .put("modifiedAt", record.modifiedAt).put("received", record.received).put("updatedAt", record.updatedAt).toString()

internal fun parsePartialFetchRecord(text: String): PartialFetchRecord? = runCatching {
    val json = org.json.JSONObject(text)
    PartialFetchRecord(json.getString("path"), json.getString("scope"), json.getString("name"),
        json.getLong("total"), json.getLong("modifiedAt"), json.getLong("received"), json.optLong("updatedAt", 0))
}.getOrNull()

/**
 * Where a kept partial download continues, or 0 to start over. It continues
 * only when it is the same file on the same computer, the computer reports
 * the same size and modification time it had (older connectors report no
 * time, so they always start over), and the part on the phone really holds
 * the recorded bytes.
 */
internal fun partialResumeOffset(record: PartialFetchRecord?, path: String, scope: String, name: String,
    partLength: Long, remoteTotal: Long, remoteModifiedAt: Long): Long {
    record ?: return 0
    if (record.path != path || record.scope != scope || record.name != name) return 0
    if (record.modifiedAt <= 0 || remoteModifiedAt != record.modifiedAt || remoteTotal != record.total) return 0
    if (record.received <= 0 || record.received > partLength || record.received > remoteTotal) return 0
    return record.received
}

/** A kept partial download nobody came back for within this long is deleted. */
internal const val PARTIAL_FETCH_MAX_AGE_MS = 7L * 24 * 60 * 60 * 1000

/** One chunk is tried this many times before the download stops (and can be continued later). */
internal const val COMPUTER_CHUNK_ATTEMPTS = 3

internal fun shouldRetryComputerChunk(error: Throwable, attempt: Int): Boolean =
    attempt < COMPUTER_CHUNK_ATTEMPTS && error !is kotlinx.coroutines.CancellationException && error !is ComputerFileChangedException

internal fun computerChunkRetryDelayMs(attempt: Int): Long = if (attempt <= 1) 1_000 else 3_000

/**
 * The computer's answer to `file.videoPreview`: a 720p copy to fetch instead
 * of a big render, one still being made, or fetch the original (small file,
 * no saving, conversion failed, or an older connector that does not know it).
 */
internal sealed interface VideoPreviewReply {
    data class Ready(val path: String, val total: Long, val sourceTotal: Long) : VideoPreviewReply
    data class Pending(val progress: Float) : VideoPreviewReply
    data object Original : VideoPreviewReply
}

internal fun parseVideoPreviewReply(result: org.json.JSONObject): VideoPreviewReply = when (result.optString("status")) {
    "ready" -> result.optString("path").takeIf { it.isNotBlank() }
        ?.let { VideoPreviewReply.Ready(it, result.optLong("total"), result.optLong("sourceTotal")) } ?: VideoPreviewReply.Original
    "pending" -> VideoPreviewReply.Pending(result.optDouble("progress", 0.0).toFloat().takeIf { !it.isNaN() }?.coerceIn(0f, 1f) ?: 0f)
    else -> VideoPreviewReply.Original
}

/** The connector names its copies `<render>-720p预览.mp4`. */
internal fun isComputerVideoPreview(name: String): Boolean = name.endsWith("-720p预览.mp4")

/** How long the phone waits for the computer to make a copy before giving up (it never falls back to the original by itself). */
internal const val VIDEO_PREVIEW_WAIT_MS = 15L * 60 * 1000

/** Consecutive slow or lost status answers before the phone stops waiting and shows an error. */
internal const val VIDEO_PREVIEW_MAX_TRANSIENT_FAILURES = 5

/**
 * Whether a failed `file.videoPreview` request means "fetch the original":
 * the computer answered with a refusal (an older connector without previews,
 * a file it cannot read). A timeout or a dropped line (IOException) only
 * means the answer did not come yet.
 */
internal fun videoPreviewFailureMeansOriginal(error: Throwable): Boolean =
    error !is java.io.IOException && error !is kotlinx.coroutines.CancellationException

/** Only allocate one small batch, even for multi-gigabyte files. */
internal fun computerChunkOffsets(start: Long, total: Long, step: Long, count: Int): List<Long> {
    require(start >= 0 && total >= start && step > 0 && count in 1..8)
    val result = ArrayList<Long>(count)
    var next = start
    while (next < total && result.size < count) {
        result.add(next)
        next += minOf(step, total - next)
    }
    return result
}
