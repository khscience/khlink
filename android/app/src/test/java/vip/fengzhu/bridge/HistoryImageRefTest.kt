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
    fun toolScreenshotsMayWaitForATapWhileRepliesAndGeneratedPicturesLoadWhenShown() {
        assertFalse(autoLoadsImageRefs(HistoryItem("v", 1, "imageView", "查看图片", "completed", false, imageRefs = listOf(ref))))
        assertFalse(autoLoadsImageRefs(HistoryItem("t", 1, "toolImages", "", "completed", false, imageRefs = listOf(ref))))
        assertTrue(autoLoadsImageRefs(HistoryItem("a", 1, "agentMessage", "看图", "completed", false, imageRefs = listOf(ref))))
        assertTrue(autoLoadsImageRefs(HistoryItem("g", 1, "imageGeneration", "图片已生成", "completed", false, imageRefs = listOf(ref))))
    }

    @Test
    fun toolScreenshotsLoadByThemselvesExceptInLightModeOrWhenVeryLarge() {
        assertTrue(showsImageRefAtOnce(autoLoad = false, lightMode = false, bytes = 59 * 1024))
        assertFalse(showsImageRefAtOnce(autoLoad = false, lightMode = true, bytes = 59 * 1024))
        assertFalse(showsImageRefAtOnce(autoLoad = false, lightMode = false, bytes = 6L * 1024 * 1024))
        assertTrue(showsImageRefAtOnce(autoLoad = true, lightMode = true, bytes = 6L * 1024 * 1024))
    }

    @Test
    fun picturesKeepTheirShapeWithoutBeingEnlarged() {
        assertEquals(340f * 2, pictureBox(2000, 1000).first, 0.1f)
        assertEquals(2f, pictureBox(2000, 1000).second, 0.001f)
        assertEquals(120f, pictureBox(120, 60).first, 0.1f)
        assertEquals(0.42f, pictureBox(500, 5000).second, 0.001f)
        assertEquals(100f, pictureBox(1000, 2000, 200f).first, 0.1f)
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
