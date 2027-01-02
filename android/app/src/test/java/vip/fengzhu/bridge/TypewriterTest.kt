package vip.fengzhu.bridge

import androidx.compose.animation.core.AnimationVector2D
import androidx.compose.animation.core.VectorConverter
import androidx.compose.ui.unit.IntOffset
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Test

class TypewriterTest {
    // Two "上下文已压缩" lines in a row are equally tall: the second one stayed at no height.
    @Test
    fun aNewBlockAsTallAsTheOneBeforeItIsStillReported() = kotlinx.coroutines.runBlocking {
        fun frame(change: () -> Unit) {
            androidx.compose.runtime.snapshots.Snapshot.withMutableSnapshot(change)
            androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
        }
        val growth = ReplyGrowth()
        frame { growth.reset("first", false); growth.measured = 63 }
        val seen = mutableListOf<Int>()
        val watching = launch(kotlinx.coroutines.Dispatchers.Unconfined) { growth.measurements.collect { seen += it.second } }
        // Started over and measured in the same frame, as the list does it.
        frame { growth.reset("second", true); growth.measured = 63 }
        kotlinx.coroutines.yield()
        frame { growth.reset("second", true) }
        kotlinx.coroutines.yield()
        watching.cancel()
        assertEquals(listOf(63, 63), seen)
        assertEquals(0, growth.shown)
    }

    @Test
    fun heldViewportNeverAnimatesCompensatedRows() {
        val growth = ReplyGrowth()
        var holding = false
        val placement = GrowthAwarePlacement(growth, androidx.compose.animation.core.spring()) { !holding }
        growth.reset("answer", true)
        for (height in listOf(77, 154, 231, 308, 620)) {
            growth.measured = height
            org.junit.Assert.assertNull(placement.forViewport(false))
            // The list measures old rows after hold() consumes the height delta.
            growth.shown = height
            org.junit.Assert.assertFalse(growth.growing)
            org.junit.Assert.assertNull(placement.forViewport(false))
            org.junit.Assert.assertSame(placement, placement.forViewport(true))
        }
        // Even before recomposition swaps rowPlacement to null, live hold detection forces snap (duration 0).
        holding = true
        val vectorized = placement.vectorize(IntOffset.VectorConverter)
        val zero = AnimationVector2D(0f, 0f)
        val target = AnimationVector2D(0f, 77f)
        assertEquals(0L, vectorized.getDurationNanos(zero, target, zero))
    }

    @Test
    fun viewportFollowingPausesImmediatelyOnPointerHoldOrManualScroll() {
        // Idle at bottom -> follows.
        org.junit.Assert.assertTrue(
            isViewportFollowing(followLatest = true, pointerHolding = false, isScrollInProgress = false, automaticScroll = false),
        )
        // Finger touching/holding at bottom (even before drag slop) -> pauses immediately.
        org.junit.Assert.assertFalse(
            isViewportFollowing(followLatest = true, pointerHolding = true, isScrollInProgress = false, automaticScroll = false),
        )
        // Manual drag in progress -> pauses immediately.
        org.junit.Assert.assertFalse(
            isViewportFollowing(followLatest = true, pointerHolding = false, isScrollInProgress = true, automaticScroll = false),
        )
        // Programmatic jump-to-latest without finger touching -> still follows.
        org.junit.Assert.assertTrue(
            isViewportFollowing(followLatest = true, pointerHolding = false, isScrollInProgress = true, automaticScroll = true),
        )
        // Finger touching cancels even programmatic follow.
        org.junit.Assert.assertFalse(
            isViewportFollowing(followLatest = true, pointerHolding = true, isScrollInProgress = true, automaticScroll = true),
        )
        // Scrolled up (followLatest = false) -> never follows.
        org.junit.Assert.assertFalse(
            isViewportFollowing(followLatest = false, pointerHolding = false, isScrollInProgress = false, automaticScroll = false),
        )
    }

    @Test
    fun replyGrowthCompensatesOnlyWhenAtOrAboveScrollAnchor() {
        // Anchored on the growing block itself (index 0 == firstVisible 0): must compensate.
        org.junit.Assert.assertTrue(shouldCompensateReplyGrowth(growthItemIndex = 0, firstVisibleItemIndex = 0))
        // Anchored on compaction banner at 0 while reply is at 1: reply sits above anchor, compensate.
        org.junit.Assert.assertTrue(shouldCompensateReplyGrowth(growthItemIndex = 1, firstVisibleItemIndex = 0))
        // Anchored on older message (index 1) while growing block at index 0 peeks into bottom padding:
        // growing item expands downward without moving index 1 -> must NOT shove earlier text downward.
        org.junit.Assert.assertFalse(shouldCompensateReplyGrowth(growthItemIndex = 0, firstVisibleItemIndex = 1))
        org.junit.Assert.assertFalse(shouldCompensateReplyGrowth(growthItemIndex = 0, firstVisibleItemIndex = 3))
        // Growing block off-screen completely -> must NOT compensate.
        org.junit.Assert.assertFalse(shouldCompensateReplyGrowth(growthItemIndex = null, firstVisibleItemIndex = 2))
    }

    @Test
    fun onlyFreshUnseenRepliesUnroll() {
        val now = 1_000_000_000L
        assertEquals(0, typewriterStart(null, 50, now - 5_000, now))
        assertEquals(50, typewriterStart(null, 50, now - 200_000, now))
        assertEquals(50, typewriterStart(null, 50, null, now))
        assertEquals(30, typewriterStart(30, 50, now - 5_000, now))
        assertEquals(50, typewriterStart(80, 50, now - 5_000, now))
    }

    @Test
    fun durationIsBriskAndCapped() {
        assertEquals(350L, typewriterDurationMs(10))
        assertEquals(400L, typewriterDurationMs(100))
        assertEquals(3_000L, typewriterDurationMs(5_000))
    }

    @Test
    fun cutsNeverLeaveACodeBlockOrTableHalfDrawn() {
        val text = "前言\n```kotlin\nval a = 1\nval b = 2\n```\n后记"
        assertEquals(text.indexOf("```\n后记") + 3, typewriterCut(text, text.indexOf("val b")))
        assertEquals(2, typewriterCut(text, 2))
        val table = "说明\n| a | b |\n|---|---|\n| 1 | 2 |\n结束"
        assertEquals(table.indexOf("\n结束"), typewriterCut(table, table.indexOf("| 1")))
        assertEquals(text.length, typewriterCut(text, text.length + 5))
        val emoji = "好😀好"
        assertEquals(3, typewriterCut(emoji, 2))
    }

    @Test
    fun followerMovesSteadilyWhileLinesArrive() {
        // A line of 77 px every 4 frames at 60 fps for 3 s, then nothing.
        val dt = 1f / 60
        val follower = ReplyFollower(1_000f)
        var measured = 1_000
        var shown = 1_000
        val steps = mutableListOf<Int>()
        var frame = 0
        var done = false
        while (frame < 60 * 14) {
            if (frame < 60 * 3 && frame % 4 == 0) measured += 77
            val next = follower.step(measured, dt)
            if (next == null) { done = true; break }
            org.junit.Assert.assertTrue("never shows more than measured", next <= measured)
            steps += next - shown
            shown = next
            frame++
        }
        org.junit.Assert.assertTrue("stops once caught up", done)
        assertEquals(measured, shown + (measured - shown).coerceAtMost(1))
        // Once under way (after 0.5 s) and while lines arrive, every frame moves,
        // at an even pace: no stop, and no step far above the average (77/4 ≈ 19).
        val steady = steps.subList(30, 60 * 3)
        org.junit.Assert.assertTrue("moves every frame: ${steady.min()}", steady.min() >= 10)
        org.junit.Assert.assertTrue("even pace: ${steady.max()}", steady.max() <= 30)
        // It slows down into the end rather than stopping dead.
        val last = steps.filter { it > 0 }.takeLast(5)
        org.junit.Assert.assertTrue("eases out: $last", last.last() <= 3 && last == last.sortedDescending())
    }

    @Test
    fun cutsNeverLeaveBoldOrInlineCodeMarksOpen() {
        val text = "**河流**\n每一条河流都有 `cd src` 的样子"
        assertEquals(6, typewriterCut(text, 3))
        assertEquals(6, typewriterCut(text, 1))
        val code = text.indexOf('`')
        assertEquals(text.indexOf('`', code + 1) + 1, typewriterCut(text, code + 2))
        // An unclosed mark on the line is left as it is.
        assertEquals(4, typewriterCut("**河流还没写完", 4))
    }

    @Test
    fun newestCharactersFadeInAndFinishInFullInk() {
        // While typing: the newest is clear, ink rises over FADE_CHARS, older ones are full.
        assertEquals(0f, typingAlpha(1, 0f), 0.001f)
        assertEquals(0.5f, typingAlpha(1 + FADE_CHARS / 2, 0f), 0.001f)
        assertEquals(1f, typingAlpha(FADE_CHARS + 1, 0f), 0.001f)
        assertEquals(1f, typingAlpha(500, 0f), 0.001f)
        // Once all are shown, the fading ones finish together.
        assertEquals(0.5f, typingAlpha(1, 0.5f), 0.001f)
        assertEquals(1f, typingAlpha(1, 1f), 0.001f)
        // Ink never goes down as a character ages.
        val ramp = (1..FADE_CHARS + 3).map { typingAlpha(it, 0.2f) }
        org.junit.Assert.assertEquals(ramp.sorted(), ramp)
    }

    @Test
    fun statusPillShowsPlainWords() {
        assertEquals("月色 当日的喧嚣", plainPreviewText("## **月色**\n当日的喧嚣"))
        assertEquals("看 文档 和 x", plainPreviewText("看 [文档](https://a.b) 和 `x`"))
        assertEquals("一 二", plainPreviewText("- 一\n1. 二"))
    }

    @Test
    fun cutsNeverStopInsideALinesLeadingMarks() {
        val text = "## 老火车站\n- 站台\n1. 钟声"
        // "#" alone would draw as an empty top-level heading.
        assertEquals(4, typewriterCut(text, 1))
        assertEquals(4, typewriterCut(text, 0))
        assertEquals(5, typewriterCut(text, 5))
        val bullet = text.indexOf("- ")
        assertEquals(bullet + 3, typewriterCut(text, bullet + 1))
        val numbered = text.indexOf("1. ")
        assertEquals(numbered + 4, typewriterCut(text, numbered + 2))
        // Plain lines are cut where asked.
        assertEquals(2, typewriterCut("老火车站", 2))
    }
}
