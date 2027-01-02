package vip.fengzhu.bridge

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AttachmentDisplayTest {
    private val id = "3c1c407c-2155-4b43-a761-ed68203b1b0f"
    private val windowsPath = "C:\\Users\\test\\Temp\\FengzhuAgentBridge\\uploads\\thread\\$id-说明.txt"
    private val linuxPath = "/tmp/FengzhuAgentBridge/uploads/thread/$id-说明.txt"

    @Test fun hidesGeneratedPathsAndOpaqueIdsButKeepsTheFilename() {
        val heading = "[风筑附件] 说明.txt (27 bytes)"
        val label = "附件：说明.txt（27 B）"
        assertEquals("请处理\n\n$label", displayUploadReferences("请处理\n\n$heading\n路径：$windowsPath"))
        assertEquals(label, displayUploadReferences("$heading\r\n路径：$linuxPath"))
        assertEquals(label, displayUploadReferences("$heading\n附件编号：$id"))
        assertEquals("$label\n\n$label", displayUploadReferences("$heading\n路径：$windowsPath\n\n$heading\n附件编号：$id"))
        assertEquals("附件：说明 (2).txt", displayUploadReferences("[附件] 说明 (2).txt\n附件编号：$id"))
        assertEquals("图片：截图.jpg", displayUploadReferences("[khLink 图片附件] 截图.jpg\n附件编号：$id"))
    }

    @Test fun preservesUserTextAndUnrelatedPaths() {
        val inputs = listOf(
            "我的路径：$windowsPath",
            "[风筑附件] 说明.txt\n路径：C:\\Users\\test\\说明.txt",
            "[附件] 说明.txt\n路径：/tmp/其他目录/说明.txt",
            "[附件] 说明.txt\n附件编号：not-an-id",
            "[附件] 说明.txt\n附件编号：$id-自定义后缀",
        )
        inputs.forEach { assertEquals(it, displayUploadReferences(it)) }
    }

    @Test fun attachmentOnlyQueueRowsRemainIdentifiable() {
        val item = QueuedInstruction("q", "", 1, attachments = listOf(QueuedAttachment("说明.txt")))
        assertEquals("附件：说明.txt", queuedInstructionDisplay(item))
        assertEquals("附件：说明.txt", queuedInstructionDisplay(item.copy(text = "[风筑附件] 说明.txt\n路径：$windowsPath")))
    }

    @Test fun opaqueIdStillReconcilesAttachmentOnlyQueueWithoutMatchingAnotherFile() {
        val item = QueuedInstruction("q", "", 100, attachments = listOf(QueuedAttachment("说明.txt", attachmentId = id)), historyAfterOrder = 10)
        val history = HistoryItem("real", 20, "userMessage", "[风筑附件] 说明.txt\n附件编号：$id", null, false)
        assertTrue(isQueuedInstructionDelivered(item, listOf(history)))
        assertFalse(isQueuedInstructionDelivered(item, listOf(history.copy(text = history.text.replace(id, "other-id")))))
    }

    @Test fun queueBodyShowsOnlyTheTypedTextWhenAttachmentsHaveTheirOwnPreview() {
        val photo = QueuedAttachment("截图.jpg", mimeType = "image/jpeg", attachmentId = id)
        val queued = QueuedInstruction("q", "图片附件", 100, attachments = listOf(photo), queueRequested = true)
        assertEquals("", queuedInstructionBody(queued))
        assertEquals("查看这张图", queuedInstructionBody(queued.copy(text = "查看这张图\n\n[风筑附件] 截图.jpg\n附件编号：$id")))
        assertEquals("我自己的路径：/tmp/a.jpg", queuedInstructionBody(queued.copy(text = "我自己的路径：/tmp/a.jpg")))
        assertTrue(mergeTransientUserInstructions(emptyList(), listOf(queued)).isEmpty())
        val previous = HistoryItem("prior", 2, "userMessage", "相同的文字", "completed", false)
        val queueEvent = previous.copy(id = "waiting", type = "queuedInstruction", order = 3)
        assertEquals(listOf(previous), mergeTransientUserInstructions(listOf(previous, queueEvent), listOf(queued)))
    }

    @Test fun queueSnapshotKeepsSameNamedPicturesPairedWithTheirOwnLocalPreview() {
        val one = QueuedAttachment("截图.png", attachmentId = "first", localUri = "content://photos/1")
        val two = one.copy(attachmentId = "second", localUri = "content://photos/2")
        val sent = QueuedInstruction("q", "比较", 100, attachments = listOf(one, two))
        val snapshot = listOf(two.copy(localUri = null), one.copy(localUri = null), one.copy(attachmentId = "third", localUri = null))
        assertEquals(listOf(two.localUri, one.localUri, null), mergeQueuedInstruction(sent, sent.copy(attachments = snapshot)).attachments.map { it.localUri })
    }

    @Test fun retryInstructionTextRecoversCleanTextWithoutDuplicatingAttachmentBlocks() {
        val image = QueuedAttachment("shot.jpg", 1024L, "image/jpeg", id, "file:///cache/shot.jpg")
        val doc = QueuedAttachment("说明.txt", 27L, "text/plain", id, "content://doc/1")

        assertEquals("图片附件", retryInstructionText(QueuedInstruction("q1", "图片附件", 1L, state = "failed")))
        assertEquals("", retryInstructionText(QueuedInstruction("q2", "图片附件", 1L, state = "failed", attachments = listOf(image))))
        assertEquals("", retryInstructionText(QueuedInstruction("q3", "[khLink 图片附件] shot.jpg (1024 bytes)\n附件编号：$id", 1L, state = "failed", attachments = listOf(image))))
        assertEquals("", retryInstructionText(QueuedInstruction("q4", "[风筑附件] 说明.txt (27 bytes)\n附件编号：$id", 1L, state = "failed", attachments = listOf(doc))))
        assertEquals("", retryInstructionText(QueuedInstruction("q5", "[风筑附件] 说明.txt (27 bytes)\n路径：$windowsPath", 1L, state = "failed", attachments = listOf(doc))))
        assertEquals(
            "帮我看这张图",
            retryInstructionText(QueuedInstruction("q6", "帮我看这张图\n\n[khLink 图片附件] shot.jpg (1024 bytes)\n附件编号：$id", 1L, state = "failed", attachments = listOf(image))),
        )
        val userPathText = "[风筑附件] 说明.txt\n路径：C:\\Users\\test\\说明.txt"
        assertEquals(
            userPathText,
            retryInstructionText(QueuedInstruction("q7", userPathText, 1L, state = "failed", attachments = listOf(doc))),
        )
    }

    @Test fun queuedAttachmentSummaryDescribesImagesAndFiles() {
        assertNull(queuedInstructionAttachmentsSummary(emptyList()))
        assertEquals("含 1 张图片", queuedInstructionAttachmentsSummary(listOf(QueuedAttachment("a.jpg", mimeType = "image/jpeg"))))
        assertEquals("含 2 张图片", queuedInstructionAttachmentsSummary(listOf(QueuedAttachment("a.png"), QueuedAttachment("b.webp"))))
        assertEquals("含附件：报告.pdf", queuedInstructionAttachmentsSummary(listOf(QueuedAttachment("报告.pdf", mimeType = "application/pdf"))))
        assertEquals("含 2 个附件", queuedInstructionAttachmentsSummary(listOf(QueuedAttachment("a.pdf"), QueuedAttachment("b.txt"))))
        assertEquals(
            "含 1 张图片、2 个附件",
            queuedInstructionAttachmentsSummary(listOf(QueuedAttachment("a.jpg", mimeType = "image/jpeg"), QueuedAttachment("b.pdf"), QueuedAttachment("c.txt"))),
        )
    }

    @Test fun resolveRetryAttachmentsReuploadsReadableLocalUriAndFallsBackToAttachmentId() = runBlocking {
        val localImage = QueuedAttachment("shot.jpg", 1200L, "image/jpeg", "old-img-id", "file:///cache/shot.jpg")
        val remoteDoc = QueuedAttachment("spec.pdf", 8800L, "application/pdf", "remote-doc-id", "content://expired/1")
        val uploaded = mutableListOf<String>()
        val result = resolveRetryAttachments(
            attachments = listOf(localImage, remoteDoc),
            canReadLocal = { it == "file:///cache/shot.jpg" },
            reupload = { attachment, uri ->
                uploaded += uri
                AttachmentUpload(
                    id = "fresh-local",
                    name = attachment.name,
                    localUri = uri,
                    size = attachment.size,
                    mimeType = attachment.mimeType,
                    state = "uploaded",
                    attachmentId = "fresh-img-id",
                )
            },
            newLocalId = { "fallback-local" },
        )
        assertEquals(listOf("file:///cache/shot.jpg"), uploaded)
        assertTrue(result.reusedExistingAttachmentId)
        assertEquals(2, result.attachments.size)
        assertEquals("fresh-img-id", result.attachments[0].attachmentId)
        assertEquals("file:///cache/shot.jpg", result.attachments[0].localUri)
        assertEquals("remote-doc-id", result.attachments[1].attachmentId)
        assertEquals("uploaded", result.attachments[1].state)
    }

    @Test fun resolveRetryAttachmentsThrowsClearErrorWhenNeitherLocalNorRemoteIdExists() = runBlocking {
        val missing = QueuedAttachment("lost.pdf", 100L, "application/pdf", attachmentId = null, localUri = "content://gone")
        var message: String? = null
        try {
            resolveRetryAttachments(
                attachments = listOf(missing),
                canReadLocal = { false },
                reupload = { _, _ -> error("should not upload") },
            )
        } catch (error: IllegalStateException) {
            message = error.message
        }
        assertEquals("附件「lost.pdf」已无法读取，请重新选择后发送", message)
    }

    @Test fun mergeQueuedInstructionPreservesLocalUriAcrossStateVersionAndRankWins() {
        val remote = QueuedInstruction(
            id = "m1",
            text = "看看图",
            createdAt = 100L,
            state = "failed",
            stateVersion = 200L,
            attachments = listOf(QueuedAttachment("shot.jpg", 1200L, "image/jpeg", attachmentId = id, localUri = null)),
        )
        val local = QueuedInstruction(
            id = "m1",
            text = "看看图",
            createdAt = 100L,
            state = "sending",
            stateVersion = 100L,
            attachments = listOf(QueuedAttachment("shot.jpg", 1200L, "image/jpeg", attachmentId = id, localUri = "file:///cache/shot.jpg")),
        )
        val mergedVersionWin = mergeQueuedInstruction(remote, local)
        assertEquals("file:///cache/shot.jpg", mergedVersionWin.attachments.single().localUri)

        val mergedRankWin = mergeQueuedInstruction(remote.copy(stateVersion = 0L), local.copy(stateVersion = 0L))
        assertEquals("file:///cache/shot.jpg", mergedRankWin.attachments.single().localUri)
    }
}
