package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HistoryImageRefTest {
    private val hash = "a".repeat(64)
    private val ref = HistoryImageRef(hash, "image/png", 300_000)

    @Test
    fun contentHashReferencesAreToldApartFromClaudeTranscriptReferences() {
        assertTrue(isStoredImageRef(hash))
        assertFalse(isStoredImageRef("A".repeat(64)))
        assertFalse(isStoredImageRef("msg_01:0"))
        assertFalse(isStoredImageRef("a".repeat(63)))
    }

    @Test
    fun sha256MatchesTheConnectorsContentHash() {
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sha256Hex("abc".toByteArray()))
    }

    @Test
    fun toolScreenshotsWaitForATapWhileRepliesAndGeneratedPicturesLoadWhenShown() {
        assertFalse(autoLoadsImageRefs(HistoryItem("v", 1, "imageView", "查看图片", "completed", false, imageRefs = listOf(ref))))
        assertFalse(autoLoadsImageRefs(HistoryItem("t", 1, "toolImages", "", "completed", false, imageRefs = listOf(ref))))
        assertTrue(autoLoadsImageRefs(HistoryItem("a", 1, "agentMessage", "看图", "completed", false, imageRefs = listOf(ref))))
        assertTrue(autoLoadsImageRefs(HistoryItem("g", 1, "imageGeneration", "图片已生成", "completed", false, imageRefs = listOf(ref))))
    }

    @Test
    fun referencedGeneratedPicturesMoveToTheEndOfTheAnswerOnce() {
        val result = deferGeneratedImagesToAnswerEnd(listOf(
            HistoryItem("u", 1, "userMessage", "画一张图", null, false),
            HistoryItem("g1", 2, "imageGeneration", "图片已生成", "completed", false, imageRefs = listOf(ref)),
            HistoryItem("a", 3, "agentMessage", "画好了", "completed", false),
            // Codex can report the same picture twice.
            HistoryItem("g2", 4, "imageGeneration", "图片已生成", "completed", false, imageRefs = listOf(ref)),
        ))
        assertEquals(listOf("u", "a"), result.map { it.id })
        assertEquals(listOf(ref), result.last().generatedImageRefs)
    }

    @Test
    fun referencedScreenshotsStayInTheirToolStep() {
        val view = HistoryItem("v", 1, "imageView", "查看图片", "completed", false, imageRefs = listOf(ref))
        assertEquals(listOf(view), deferGeneratedImagesToAnswerEnd(listOf(view)))
    }
}
