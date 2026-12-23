package vip.fengzhu.bridge

import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.unit.Velocity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Test

class HomeToolsDrawerTest {
    @Test fun returningToTopNeedsAnotherPullAndTheDrawerTracksTheFirstPixel() = runBlocking {
        var atTop = false
        val header = HomeListHeaderState(this, 2f) { atTop }
        header.heights["title"] = 100
        header.toolsHeight = 70
        header.begin()
        assertEquals(-100f, header.drag(-180f), 0.01f)
        header.release(0f)
        header.begin()
        atTop = true
        assertEquals(100f, header.drag(150f), 0.01f)
        assertEquals(0f, header.tools.fraction, 0.001f)
        header.release(0f)
        header.begin()
        assertEquals(1f, header.drag(1f), 0.001f)
        assertEquals(1f / 70, header.tools.fraction, 0.001f)
        assertEquals(69f, header.drag(100f), 0.01f)
        assertEquals(-85f, header.drag(-85f), 0.01f)
        assertEquals(0f, header.tools.fraction, 0.001f)
        assertEquals(0.85f, header.title.fraction, 0.001f)
    }

    @Test fun kineticScrollingAndEmptyToolsDoNotConsumeListMovement() = runBlocking {
        val header = HomeListHeaderState(this, 1f) { true }
        header.heights["title"] = 100
        header.heights["compact"] = -40
        assertEquals(Offset.Zero, header.connection.onPreScroll(Offset(0f, -150f), NestedScrollSource.SideEffect))
        assertEquals(0f, header.drag(200f), 0f)
        assertEquals(-60f, header.drag(-200f), 0f)
    }

    @Test fun deliberateDragSurvivesReleaseJitterAndCanBeReversed() {
        val panel = HomeHeaderPanel(0f)
        panel.takeOver()
        panel.drag(21f, 300f, 12f)
        panel.drag(-2f, 300f, 12f)
        assertEquals(1f, panel.snapTarget(0f, 250f), 0f)
        panel.drag(-13f, 300f, 12f)
        assertEquals(0f, panel.snapTarget(0f, 250f), 0f)
    }

    @Test fun onlyThePanelUsesFlingMomentumWhenReleasedPartway() = runBlocking {
        val clock = BroadcastFrameClock()
        val header = HomeListHeaderState(CoroutineScope(coroutineContext + clock), 1f) { true }
        header.heights["title"] = 100
        header.drag(-30f)
        val fling = Velocity(100f, -350f)
        // The root touch observer may receive the release before nested scrolling.
        header.release(fling.y)
        assertEquals(Velocity(0f, fling.y), header.connection.onPreFling(fling))
        header.begin()
        header.drag(-120f)
        assertEquals(Velocity.Zero, header.connection.onPreFling(fling))
    }

    @Test fun aShortFlickUsesReleaseVelocityWhileATinySlowDragReturns() {
        val panel = HomeHeaderPanel(1f)
        panel.drag(-4f, 150f, 12f)
        assertEquals(1f, panel.snapTarget(0f, 250f), 0f)
        assertEquals(0f, panel.snapTarget(-500f, 250f), 0f)
    }

    @Test fun grabbingAMovingPanelStopsTheOldAnimation() = runBlocking {
        val clock = BroadcastFrameClock()
        val scope = CoroutineScope(coroutineContext + clock)
        val panel = HomeHeaderPanel(0f)
        panel.animateTo(scope, 1f)
        yield()
        clock.sendFrame(1_000_000_000L); yield()
        clock.sendFrame(1_032_000_000L); yield()
        val caught = panel.fraction
        org.junit.Assert.assertTrue(caught > 0f && caught < 1f)
        panel.takeOver()
        panel.drag(-2f, 200f, 12f)
        clock.sendFrame(1_300_000_000L); yield()
        assertEquals(caught - 0.01f, panel.fraction, 0.001f)
    }

    @Test fun aQuickSwipeStillSnapsWhenNestedScrollReportsZeroVelocity() = runBlocking {
        val clock = BroadcastFrameClock()
        val header = HomeListHeaderState(CoroutineScope(coroutineContext + clock), 1f) { true }
        header.heights["title"] = 100
        header.drag(-4f)
        header.noteTouchRelease(0f, -410f)
        header.connection.onPreFling(Velocity.Zero)
        yield()
        clock.sendFrame(1_000_000_000L)
        yield()
        clock.sendFrame(2_000_000_000L)
        yield()
        assertEquals(0f, header.title.fraction, 0f)
    }

    @Test fun toolsDrawerSnapsBackClosedOnLightOrMediumPullAndLocksOnlyOnFirmPull() = runBlocking {
        val clock = BroadcastFrameClock()
        var lockTicks = 0
        val header = HomeListHeaderState(
            scope = CoroutineScope(coroutineContext + clock),
            density = 2f,
            onToolsLockCrossed = { lockTicks += 1 },
        ) { true }
        header.heights["title"] = 100
        header.toolsHeight = 104 // ~52dp quota bar

        // 1. Light/medium pull that expands the drawer to 100% height (104px < 230px lock threshold)
        //    MUST snap right back closed on release (strong magnetic snap-back).
        header.begin()
        header.drag(110f)
        assertEquals(1f, header.tools.fraction, 0.001f)
        assertEquals(0, lockTicks)
        assertEquals(0f, header.toolsSnapTarget(0f), 0f)
        assertEquals(0f, header.toolsSnapTarget(900f), 0f) // casual downward flick still snaps back
        header.release(0f)
        yield(); clock.sendFrame(1_000_000_000L); yield(); clock.sendFrame(2_000_000_000L); yield()
        assertEquals(0f, header.tools.fraction, 0.001f)

        // 2. Firm deliberate pull past lock threshold (230px = 115dp at density 2f) fires haptic tick and locks open.
        header.begin()
        header.drag(240f)
        assertEquals(1, lockTicks)
        assertEquals(1f, header.toolsSnapTarget(0f), 0f)
        header.release(0f)
        yield(); clock.sendFrame(3_000_000_000L); yield()
        assertEquals(1f, header.tools.fraction, 0.001f)

        // 3. Once locked open, a normal upward drag cleanly closes it.
        header.begin()
        header.drag(-35f)
        assertEquals(0f, header.toolsSnapTarget(0f), 0f)
        header.release(0f)
        yield(); clock.sendFrame(4_000_000_000L); yield(); clock.sendFrame(5_000_000_000L); yield()
        assertEquals(0f, header.tools.fraction, 0.001f)

        // 4. Pulling past threshold and then pushing back up before release cancels the lock.
        header.begin()
        header.drag(240f)
        assertEquals(2, lockTicks)
        header.drag(-60f)
        assertEquals(0f, header.toolsSnapTarget(0f), 0f)
    }
}
