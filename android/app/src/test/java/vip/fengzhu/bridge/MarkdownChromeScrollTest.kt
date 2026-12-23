package vip.fengzhu.bridge

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownChromeScrollTest {

    @Test
    fun staysVisibleNearTopAndCollapsesAfterDeliberatePush() {
        val tracker = MarkdownChromeScrollTracker()
        // Scrolling within the top zone does not collapse immediately.
        assertTrue(tracker.onScroll(scrollYDp = 40f, dyDp = 40f, nowMs = 100L))
        assertTrue(tracker.onScroll(scrollYDp = 85f, dyDp = 45f, nowMs = 120L))

        // Past minScrollForCollapseDp, reading down >= 72dp collapses.
        assertTrue(tracker.onScroll(scrollYDp = 130f, dyDp = 45f, nowMs = 140L))
        assertFalse(tracker.onScroll(scrollYDp = 170f, dyDp = 40f, nowMs = 160L))
    }

    @Test
    fun lightPullDoesNotRevealCollapsedChrome() {
        val tracker = MarkdownChromeScrollTracker()
        tracker.reset(visible = false, nowMs = 100L)

        // Small downward pulls (30dp, 50dp, 40dp = 120dp < 150dp) keep chrome folded.
        assertFalse(tracker.onScroll(scrollYDp = 600f, dyDp = -30f, nowMs = 600L))
        assertFalse(tracker.onScroll(scrollYDp = 550f, dyDp = -50f, nowMs = 630L))
        assertFalse(tracker.onScroll(scrollYDp = 510f, dyDp = -40f, nowMs = 660L))

        // Pushing back down resets the pull accumulator so subsequent light pulls also stay folded.
        assertFalse(tracker.onScroll(scrollYDp = 540f, dyDp = 30f, nowMs = 700L))
        assertFalse(tracker.onScroll(scrollYDp = 460f, dyDp = -80f, nowMs = 740L))
    }

    @Test
    fun deliberatePullOrReachingTopRevealsChromeWithoutOscillation() {
        val tracker = MarkdownChromeScrollTracker()
        tracker.reset(visible = false, nowMs = 100L)

        // Deliberate pull >= 150dp reveals cleanly.
        assertFalse(tracker.onScroll(scrollYDp = 700f, dyDp = -90f, nowMs = 600L))
        assertTrue(tracker.onScroll(scrollYDp = 630f, dyDp = -70f, nowMs = 640L))

        // Immediately bouncing during cooldown does not re-collapse.
        assertTrue(tracker.onScroll(scrollYDp = 750f, dyDp = 120f, nowMs = 700L))

        // Collapse again after cooldown, then return all the way to the top.
        assertFalse(tracker.onScroll(scrollYDp = 860f, dyDp = 90f, nowMs = 1200L))
        assertTrue(tracker.onScroll(scrollYDp = 8f, dyDp = -20f, nowMs = 1250L))
    }
}
