package vip.fengzhu.bridge

import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Test

class ComputerFileTransfersTest {
    @Test fun leavingAndReopeningJoinsTheSameTransferAndReceivesProgress() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val transfers = SharedFileTransfers(scope)
            val started = CompletableDeferred<Unit>()
            val finish = CompletableDeferred<Unit>()
            val observed = CompletableDeferred<Long>()
            val starts = AtomicInteger()
            val load: suspend ((Long, Long) -> Unit) -> File = { progress ->
                starts.incrementAndGet(); progress(512, 2048); started.complete(Unit); finish.await(); File("finished.bin")
            }
            val first = async { transfers.await("same-file", { _, _ -> }, load) }
            withTimeout(2_000) { started.await() }
            first.cancelAndJoin() // Leaving the page does not cancel the repository task.
            assertEquals(512L, transfers.progress.value["same-file"]?.received)
            val reopened = async {
                transfers.await("same-file", { received, _ -> if (received > 0) observed.complete(received) }, load)
            }
            assertEquals(512L, withTimeout(2_000) { observed.await() })
            finish.complete(Unit)
            assertEquals("finished.bin", withTimeout(2_000) { reopened.await() }.name)
            assertEquals(1, starts.get())
        } finally { scope.cancel() }
    }

    @Test fun explicitCancelStopsTheSharedTransfer() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val transfers = SharedFileTransfers(scope)
            val started = CompletableDeferred<Unit>()
            val wait = CompletableDeferred<Unit>()
            val result = async {
                try {
                    transfers.await("file", { _, _ -> }) { started.complete(Unit); wait.await(); File("unused") }
                    false
                } catch (_: CancellationException) { true }
            }
            withTimeout(2_000) { started.await() }
            transfers.cancel("file")
            assertTrue(withTimeout(2_000) { result.await() })
        } finally { scope.cancel() }
    }

    @Test fun immediateRetryDoesNotJoinTheCancelledTransfer() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val transfers = SharedFileTransfers(scope)
            val started = CompletableDeferred<Unit>(); val cleanup = CompletableDeferred<Unit>(); val waiting = CompletableDeferred<Unit>()
            val old = async {
                try {
                    transfers.await("file", { _, _ -> }) {
                        started.complete(Unit)
                        try { waiting.await() } finally { withContext(NonCancellable) { cleanup.await() } }
                        File("old")
                    }
                    false
                } catch (_: CancellationException) { true }
            }
            withTimeout(2_000) { started.await() }
            transfers.cancel("file")
            val newStarted = CompletableDeferred<Unit>(); val finishNew = CompletableDeferred<Unit>()
            val retry = async { transfers.await("file", { _, _ -> }) { newStarted.complete(Unit); finishNew.await(); File("new") } }
            withTimeout(2_000) { newStarted.await() }
            cleanup.complete(Unit)
            assertTrue(withTimeout(2_000) { old.await() })
            assertTrue("the old completion must not erase the new transfer", transfers.progress.value.containsKey("file"))
            finishNew.complete(Unit)
            assertEquals("new", withTimeout(2_000) { retry.await() }.name)
        } finally { scope.cancel() }
    }

    @Test fun separateComputerScopesNeverShareAnActiveTransfer() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val transfers = SharedFileTransfers(scope)
            val firstStarted = CompletableDeferred<Unit>(); val secondStarted = CompletableDeferred<Unit>(); val finish = CompletableDeferred<Unit>()
            val account = fetchedAccountScope("server", "account")
            val one = fetchedFileKey(fetchedFileScope(account, "pc-one")!!, "/video.mp4")
            val two = fetchedFileKey(fetchedFileScope(account, "pc-two")!!, "/video.mp4")
            val a = async { transfers.await(one, { _, _ -> }) { firstStarted.complete(Unit); finish.await(); File("one") } }
            val b = async { transfers.await(two, { _, _ -> }) { secondStarted.complete(Unit); finish.await(); File("two") } }
            withTimeout(2_000) { firstStarted.await(); secondStarted.await() }
            assertEquals(2, transfers.progress.value.size)
            finish.complete(Unit)
            assertEquals("one", a.await().name); assertEquals("two", b.await().name)
        } finally { scope.cancel() }
    }

    @Test fun endingTheAccountSessionCancelsEveryTransfer() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val transfers = SharedFileTransfers(scope)
            val firstStarted = CompletableDeferred<Unit>()
            val secondStarted = CompletableDeferred<Unit>()
            val wait = CompletableDeferred<Unit>()
            suspend fun observe(key: String, started: CompletableDeferred<Unit>): Boolean = try {
                transfers.await(key, { _, _ -> }) { started.complete(Unit); wait.await(); File("unused") }
                false
            } catch (_: CancellationException) { true }
            val first = async { observe("account-one", firstStarted) }
            val second = async { observe("account-two", secondStarted) }
            withTimeout(2_000) { firstStarted.await(); secondStarted.await() }
            transfers.cancelAll()
            assertTrue(withTimeout(2_000) { first.await() })
            assertTrue(withTimeout(2_000) { second.await() })
            assertTrue(transfers.progress.value.isEmpty())
        } finally { scope.cancel() }
    }

    @Test fun adaptiveWindowProtectsSlowLinksAndUsesFasterLinks() {
        assertEquals(3, computerFetchParallelism(512 * 1024L, 7_000))
        assertEquals(3, computerFetchParallelism(512 * 1024L, 1_000))
        assertEquals(6, computerFetchParallelism(512 * 1024L, 500))
        assertEquals(8, computerFetchParallelism(512 * 1024L, 200))
        assertEquals(3, computerFetchParallelism(0, 1))
    }

    @Test fun chunkSchedulerIsBoundedAndHandlesLargeOffsets() {
        assertEquals(listOf(512L, 1024L, 1536L), computerChunkOffsets(512, 2200, 512, 3))
        assertEquals(listOf(2048L), computerChunkOffsets(2048, 2200, 512, 8))
        assertEquals(listOf(Long.MAX_VALUE - 1), computerChunkOffsets(Long.MAX_VALUE - 1, Long.MAX_VALUE, 512, 8))
        assertTrue(computerChunkOffsets(0, Long.MAX_VALUE, 512 * 1024, 8).size <= 8)
    }

    private val record = PartialFetchRecord("D:/v/a.mp4", "scope", "a.mp4", total = 10_000, modifiedAt = 1_700, received = 4_096)

    @Test fun aPartialDownloadContinuesOnlyForTheSameUnchangedFile() {
        assertEquals(4_096L, partialResumeOffset(record, record.path, "scope", "a.mp4", 4_096, 10_000, 1_700))
        assertEquals(4_096L, partialResumeOffset(record, record.path, "scope", "a.mp4", 8_192, 10_000, 1_700))
        assertEquals(0L, partialResumeOffset(null, record.path, "scope", "a.mp4", 4_096, 10_000, 1_700))
        assertEquals("edited on the computer", 0L, partialResumeOffset(record, record.path, "scope", "a.mp4", 4_096, 10_000, 1_701))
        assertEquals("size changed", 0L, partialResumeOffset(record, record.path, "scope", "a.mp4", 4_096, 10_001, 1_700))
        assertEquals("other computer", 0L, partialResumeOffset(record, record.path, "other", "a.mp4", 4_096, 10_000, 1_700))
        assertEquals("other file", 0L, partialResumeOffset(record, "D:/v/b.mp4", "scope", "a.mp4", 4_096, 10_000, 1_700))
        assertEquals("part shorter than recorded", 0L, partialResumeOffset(record, record.path, "scope", "a.mp4", 4_095, 10_000, 1_700))
        assertEquals("older connector without a time", 0L, partialResumeOffset(record.copy(modifiedAt = 0), record.path, "scope", "a.mp4", 4_096, 10_000, 0))
        assertEquals(0L, partialResumeOffset(record.copy(received = 0), record.path, "scope", "a.mp4", 4_096, 10_000, 1_700))
        assertEquals(0L, partialResumeOffset(record.copy(received = 10_001), record.path, "scope", "a.mp4", 20_000, 10_000, 1_700))
    }

    @Test fun partialRecordSurvivesARoundTripAndRejectsGarbage() {
        val saved = record.copy(updatedAt = 42)
        assertEquals(saved, parsePartialFetchRecord(partialFetchRecordJson(saved)))
        assertNull(parsePartialFetchRecord("not json"))
        assertNull(parsePartialFetchRecord("{\"path\":\"x\"}"))
    }

    @Test fun aSlowChunkIsRetriedButAChangedFileOrCancelIsNot() {
        val timeout = CommandTimeoutException(120_000)
        assertTrue(shouldRetryComputerChunk(timeout, 1))
        assertTrue(shouldRetryComputerChunk(IllegalStateException("device offline"), 2))
        assertFalse("gives up after the last attempt", shouldRetryComputerChunk(timeout, COMPUTER_CHUNK_ATTEMPTS))
        assertFalse(shouldRetryComputerChunk(ComputerFileChangedException("changed"), 1))
        assertFalse(shouldRetryComputerChunk(CancellationException("left"), 1))
        assertTrue(computerChunkRetryDelayMs(1) < computerChunkRetryDelayMs(2))
    }

    @Test fun videoPreviewRepliesFallBackToTheOriginalWhenUnclear() {
        assertEquals(VideoPreviewReply.Ready("C:/t/x-720p预览.mp4", 100, 1000),
            parseVideoPreviewReply(org.json.JSONObject("""{"status":"ready","path":"C:/t/x-720p预览.mp4","total":100,"sourceTotal":1000}""")))
        assertEquals(VideoPreviewReply.Pending(0.25f), parseVideoPreviewReply(org.json.JSONObject("""{"status":"pending","progress":0.25}""")))
        assertEquals(VideoPreviewReply.Pending(1f), parseVideoPreviewReply(org.json.JSONObject("""{"status":"pending","progress":7}""")))
        assertEquals(VideoPreviewReply.Pending(0f), parseVideoPreviewReply(org.json.JSONObject("""{"status":"pending"}""")))
        assertEquals(VideoPreviewReply.Original, parseVideoPreviewReply(org.json.JSONObject("""{"status":"original","reason":"small"}""")))
        assertEquals(VideoPreviewReply.Original, parseVideoPreviewReply(org.json.JSONObject("""{"status":"ready"}""")))
        assertEquals(VideoPreviewReply.Original, parseVideoPreviewReply(org.json.JSONObject("{}")))
        assertTrue(isComputerVideoPreview("AI将平等地撞飞每一个人-第一趴-1080p-720p预览.mp4"))
        assertFalse(isComputerVideoPreview("AI将平等地撞飞每一个人-第一趴-1080p.mp4"))
    }

    @Test fun aSlowPreviewAnswerIsAskedAgainNotTakenAsFetchTheOriginal() {
        assertFalse(videoPreviewFailureMeansOriginal(CommandTimeoutException(20_000)))
        assertFalse(videoPreviewFailureMeansOriginal(java.io.IOException("连接已中断")))
        assertFalse(videoPreviewFailureMeansOriginal(CancellationException("left")))
        assertTrue("an older connector refuses the action", videoPreviewFailureMeansOriginal(IllegalStateException("Unsupported action: file.videoPreview")))
    }
}
