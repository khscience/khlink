package vip.fengzhu.bridge

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class BackgroundFileDownloadsTest {
    @Test
    fun multipleTasksTrackProgressCompletionFailureAndSummaryAccurately() {
        val empty = summarizeBackgroundFileTasks(emptyList())
        assertEquals(0, empty.totalCount)
        assertNull(empty.aggregateProgress)
        assertFalse(empty.allCompleted)
        assertFalse(empty.hasReadyToOpen)

        val taskA = BackgroundComputerFileTask(
            key = "k-a",
            path = "I:\\docs\\report.pdf",
            name = "report.pdf",
            threadId = "t-1",
            threadTitle = "传习录",
        )
        val taskB = BackgroundComputerFileTask(
            key = "k-b",
            path = "I:\\video\\demo.mp4",
            name = "demo.mp4",
            threadId = "t-2",
            threadTitle = "03 khQuant",
        )

        var tasks = upsertBackgroundFileTask(emptyList(), taskA)
        tasks = upsertBackgroundFileTask(tasks, taskB)
        assertEquals(2, tasks.size)

        // Both indeterminate at start -> aggregateProgress is null (triggers rotating ring).
        val initialSummary = summarizeBackgroundFileTasks(tasks)
        assertEquals(2, initialSummary.downloadingCount)
        assertNull(initialSummary.aggregateProgress)
        assertFalse(initialSummary.allCompleted)

        // Progress updates happen independently per key.
        tasks = updateBackgroundFileProgress(tasks, "k-a", received = 500L, total = 1000L, bytesPerSecond = 250_000L)
        tasks = updateBackgroundFileProgress(tasks, "k-b", received = 250L, total = 1000L, bytesPerSecond = 120_000L)
        val midSummary = summarizeBackgroundFileTasks(tasks)
        assertEquals(0.375f, midSummary.aggregateProgress!!, 0.001f)
        assertEquals(50, tasks[0].percent())
        assertEquals(25, tasks[1].percent())
        assertTrue(backgroundFileTaskSubtitle(tasks[0]).contains("传习录"))
        assertTrue(backgroundFileTaskSubtitle(tasks[0]).contains("50%"))

        // Task A completes while Task B is still downloading.
        val doneFileA = File("report.pdf")
        tasks = completeBackgroundFileTask(tasks, "k-a", doneFileA, completedAt = 2_000L)
        val mixedSummary = summarizeBackgroundFileTasks(tasks)
        assertEquals(1, mixedSummary.completedCount)
        assertEquals(1, mixedSummary.downloadingCount)
        assertTrue(mixedSummary.hasReadyToOpen)
        assertFalse(mixedSummary.allCompleted)
        assertEquals(0.625f, mixedSummary.aggregateProgress!!, 0.001f)
        assertEquals("传习录 · 已取回，点击打开", backgroundFileTaskSubtitle(tasks[0]))

        // Task B fails -> failure state preserved cleanly alongside completed Task A.
        tasks = failBackgroundFileTask(tasks, "k-b", "网络中断")
        val failMix = summarizeBackgroundFileTasks(tasks)
        assertEquals(1, failMix.completedCount)
        assertEquals(1, failMix.failedCount)
        assertFalse(failMix.allFailed)
        assertEquals("03 khQuant · 网络中断", backgroundFileTaskSubtitle(tasks[1]))

        // Removing Task A leaves only failed Task B.
        tasks = removeBackgroundFileTask(tasks, "k-a")
        val onlyFailed = summarizeBackgroundFileTasks(tasks)
        assertEquals(1, onlyFailed.totalCount)
        assertTrue(onlyFailed.allFailed)
        assertFalse(onlyFailed.hasReadyToOpen)

        // Re-upserting Task B resets it cleanly for retry, then completing makes allCompleted = true.
        tasks = upsertBackgroundFileTask(tasks, taskB.copy(received = 100L, total = 1000L))
        tasks = completeBackgroundFileTask(tasks, "k-b", File("demo.mp4"), completedAt = 3_000L)
        val doneAll = summarizeBackgroundFileTasks(tasks)
        assertTrue(doneAll.allCompleted)
        assertTrue(doneAll.hasReadyToOpen)
        assertEquals(1f, doneAll.aggregateProgress!!, 0.0001f)
    }

    @Test
    fun sharedFileTransfersSupportsConcurrentDownloadsAndSurvivesDialogDismissal() = runBlocking {
        val transfers = SharedFileTransfers(this)
        val gateA = CompletableDeferred<Unit>()
        val gateB = CompletableDeferred<Unit>()
        val startedA = CompletableDeferred<Unit>()
        val startedB = CompletableDeferred<Unit>()

        // Start Transfer A from a foreground dialog observer, then cancel the dialog observer
        // (simulating clicking "后台取回") while attaching a background observer.
        val dialogObserverA = async {
            transfers.await("file-a", { _, _ -> }) { update ->
                update(100L, 1000L)
                startedA.complete(Unit)
                gateA.await()
                update(1000L, 1000L)
                File("a.bin")
            }
        }
        startedA.await()

        val bgProgressA = mutableListOf<Pair<Long, Long>>()
        val bgObserverA = async {
            transfers.await("file-a", { r, t -> bgProgressA += r to t }) { error("should attach to existing task") }
        }
        dialogObserverA.cancel()

        // Simultaneously start Transfer B while Transfer A is still running in the background.
        val bgProgressB = mutableListOf<Pair<Long, Long>>()
        val bgObserverB = async {
            transfers.await("file-b", { r, t -> bgProgressB += r to t }) { update ->
                update(200L, 800L)
                startedB.complete(Unit)
                gateB.await()
                update(800L, 800L)
                File("b.bin")
            }
        }
        startedB.await()

        // Both transfers are active simultaneously in SharedFileTransfers.progress.
        assertEquals(setOf("file-a", "file-b"), transfers.progress.value.keys)
        assertEquals(ComputerTransferProgress(100L, 1000L), transfers.progress.value["file-a"])
        assertEquals(ComputerTransferProgress(200L, 800L), transfers.progress.value["file-b"])

        // Complete B first, then A — verifying independent concurrent completion.
        gateB.complete(Unit)
        assertEquals(File("b.bin"), bgObserverB.await())
        delay(20)
        assertEquals(setOf("file-a"), transfers.progress.value.keys)

        gateA.complete(Unit)
        assertEquals(File("a.bin"), bgObserverA.await())
        awaitAll(bgObserverA, bgObserverB)
        assertTrue(transfers.progress.value.isEmpty())
        assertTrue(bgProgressA.any { it == 1000L to 1000L })
        assertTrue(bgProgressB.any { it == 800L to 800L })
    }

    @Test
    fun previewTaskShowsCompressionThenBytesAndKeepsItsOwnKey() {
        val key = backgroundPreviewKey("c1|t-1|I:/vid/a.mp4")
        assertTrue(key != "c1|t-1|I:/vid/a.mp4")
        var tasks = upsertBackgroundFileTask(emptyList(), BackgroundComputerFileTask(
            key = key, path = "I:/vid/a.mp4", name = "a.mp4", threadTitle = "成片", preview = true, preparing = 0f,
        ))
        tasks = updateBackgroundFilePreparing(tasks, key, 0.4f)
        assertTrue(backgroundFileTaskSubtitle(tasks[0]).contains("压缩省流量版本 40%"))
        assertNull(tasks[0].fraction())
        tasks = updateBackgroundFileProgress(tasks, key, received = 300L, total = 1000L, bytesPerSecond = 0L)
        assertNull(tasks[0].preparing)
        assertTrue(backgroundFileTaskSubtitle(tasks[0]).contains("30%"))
        tasks = completeBackgroundFileTask(tasks, key, File("a-720p预览.mp4"))
        assertTrue(backgroundFileTaskSubtitle(tasks[0]).contains("点击打开"))
    }
}
