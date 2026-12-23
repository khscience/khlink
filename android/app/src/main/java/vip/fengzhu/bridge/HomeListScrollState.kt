package vip.fengzhu.bridge

import androidx.compose.foundation.lazy.LazyListState

/**
 * Pure `(index, offset)` scroll slot for a home conversation list tab, stored
 * without Compose's internal `lastKnownFirstItemKey`.
 */
data class HomeListScrollPosition(
    val index: Int = 0,
    val offset: Int = 0,
) {
    fun normalized(): HomeListScrollPosition = HomeListScrollPosition(
        index = index.coerceAtLeast(0),
        offset = offset.coerceAtLeast(0),
    )

    /** Creates a fresh [LazyListState] with no key anchor so Compose will not chase moved items. */
    fun toFreshLazyListState(): LazyListState {
        val pos = normalized()
        return LazyListState(
            firstVisibleItemIndex = pos.index,
            firstVisibleItemScrollOffset = pos.offset,
        )
    }
}

/**
 * Maintains one [LazyListState] per `(connectorId, agentTab)` while decoupling
 * list return position from item-key anchoring.
 *
 * When a user opens a conversation (for example an unread highlight at index 0,
 * or a row halfway down the list), marking it read or changing its status can
 * move that thread to a very different index in the sorted list. Reusing the
 * same [LazyListState] causes Compose's `updateScrollPositionIfTheFirstItemWasMoved`
 * to jump the list to the thread's new index upon return. Snapshotting the
 * pre-open `(index, offset)` into a fresh [LazyListState] (whose internal key
 * anchor is null) guarantees exiting returns to the exact pre-open slot.
 */
internal class HomeListScrollStore {
    private val states = HashMap<Pair<String?, String>, LazyListState>()
    private val preOpenSnapshots = HashMap<Pair<String?, String>, HomeListScrollPosition>()

    fun stateFor(key: Pair<String?, String>): LazyListState =
        states.getOrPut(key) { LazyListState() }

    fun currentOrNull(key: Pair<String?, String>): LazyListState? = states[key]

    /**
     * Captures the list's current `(index, offset)` BEFORE opening a thread and
     * installs a fresh [LazyListState] at that slot. The outgoing list pane
     * keeps its remembered old state while fading out; the incoming list pane
     * (on back or predictive-back drag) mounts the fresh state at the exact
     * pre-open position without chasing moved keys.
     */
    fun captureBeforeOpen(key: Pair<String?, String>) {
        val current = states[key] ?: return
        val snapshot = HomeListScrollPosition(
            index = current.firstVisibleItemIndex,
            offset = current.firstVisibleItemScrollOffset,
        ).normalized()
        preOpenSnapshots[key] = snapshot
        states[key] = snapshot.toFreshLazyListState()
    }

    /**
     * Re-installs a fresh [LazyListState] from the pre-open snapshot if a
     * predictive-back drag previewed the list and was then cancelled.
     */
    fun restorePreOpenSnapshot(key: Pair<String?, String>) {
        val snapshot = preOpenSnapshots[key] ?: return
        states[key] = snapshot.toFreshLazyListState()
    }

    /** Clears the saved snapshot once the conversation has finished closing. */
    fun clearPreOpenSnapshot(key: Pair<String?, String>) {
        preOpenSnapshots.remove(key)
    }

    internal fun preOpenSnapshotForTest(key: Pair<String?, String>): HomeListScrollPosition? =
        preOpenSnapshots[key]
}
