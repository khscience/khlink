package vip.fengzhu.bridge

import org.junit.Assert.*
import org.junit.Test

class HomeListScrollStateTest {
    @Test fun captureBeforeOpenReplacesLazyListStateAtExactPreOpenSlot() {
        val store = HomeListScrollStore()
        val key = "pc-1" to "antigravity"
        val original = store.stateFor(key)
        original.requestScrollToItem(index = 7, scrollOffset = 148)

        store.captureBeforeOpen(key)

        val replacement = store.stateFor(key)
        assertNotSame(
            "Opening a thread must install a fresh LazyListState so Compose drops lastKnownFirstItemKey",
            original,
            replacement,
        )
        assertEquals(7, replacement.firstVisibleItemIndex)
        assertEquals(148, replacement.firstVisibleItemScrollOffset)
        assertEquals(HomeListScrollPosition(7, 148), store.preOpenSnapshotForTest(key))
    }

    @Test fun cancelledPredictiveBackRestoresFreshStateAtPreOpenSlot() {
        val store = HomeListScrollStore()
        val key = "pc-1" to "codex"
        val initial = store.stateFor(key)
        initial.requestScrollToItem(index = 3, scrollOffset = 42)

        store.captureBeforeOpen(key)
        val duringPreview = store.stateFor(key)
        // Simulate a cancelled predictive-back preview where the list shifted transiently.
        duringPreview.requestScrollToItem(index = 19, scrollOffset = 0)

        store.restorePreOpenSnapshot(key)

        val afterCancel = store.stateFor(key)
        assertNotSame(duringPreview, afterCancel)
        assertEquals(3, afterCancel.firstVisibleItemIndex)
        assertEquals(42, afterCancel.firstVisibleItemScrollOffset)

        store.clearPreOpenSnapshot(key)
        assertNull(store.preOpenSnapshotForTest(key))
    }

    @Test fun captureBeforeOpenIsNoOpForUnmountedTabAndNormalizesNegativeInputs() {
        val store = HomeListScrollStore()
        val key = "pc-2" to "claude"
        store.captureBeforeOpen(key)
        assertNull(store.currentOrNull(key))
        assertNull(store.preOpenSnapshotForTest(key))

        val fresh = HomeListScrollPosition(index = -4, offset = -12).toFreshLazyListState()
        assertEquals(0, fresh.firstVisibleItemIndex)
        assertEquals(0, fresh.firstVisibleItemScrollOffset)
    }
}
