package vip.fengzhu.bridge

import org.junit.Assert.*
import org.junit.Test

class OlderHistoryPagesTest {
    private val owner = OlderHistoryOwner(1, "computer", "chat")
    private fun page(vararg orders: Long, hasMore: Boolean = true, oldest: Long? = orders.minOrNull()) =
        OlderHistoryPage(orders.map { HistoryItem("id$it", it, "agentMessage", "reply", null, false) },
            emptySet(), oldest, hasMore, null)

    @Test fun anOlderBatchUsesTheRawCursorAndOnlyContinuesForSparseNewContent() {
        val state = HistoryLoadState("chat", hasMore = true, oldestFetchedOrder = 80)
        val old = (81L..99L).map { HistoryItem("id$it", it, "reasoning", "thinking", null, false) }
        val alreadyShown = (100L..130L).map { HistoryItem("id$it", it, "agentMessage", "reply", null, false) }
        assertEquals(80L, olderHistoryContinuation(100, state, old + alreadyShown, false))
        // The same reasoning items appear separately in a Claude conversation.
        assertNull(olderHistoryContinuation(100, state, old + alreadyShown, true))
        assertEquals(80L, olderHistoryContinuation(100, state, alreadyShown, false))
        for (unavailable in listOf(state.copy(hasMore = false), state.copy(loading = true), state.copy(error = "offline"))) {
            assertNull(olderHistoryContinuation(100, unavailable, old, false))
        }
        assertNull(olderHistoryContinuation(80, state, alreadyShown, false))
    }

    @Test fun samePageAndShiftedBoundaryReuseDecodedItemsIncludingHiddenBoundary() {
        val pages = OlderHistoryPages()
        val original = page(70, 85, 90, oldest = 65)
        pages.put(owner, 100, original)
        assertSame(original, pages.get(owner, 100))
        assertEquals(listOf(70L, 85L), pages.get(owner, 90)?.items?.map { it.order })
        assertEquals(65L, pages.get(owner, 69)?.oldestOrder)
        assertNull(pages.get(owner, 65))
        assertNull(pages.get(owner, 101))
        assertNull(pages.get(owner.copy(session = 2), 100))
        assertNull(pages.get(owner.copy(connector = "other"), 100))
    }

    @Test fun appendingKeepsOldPagesButBackfillMoveTrimAndRemovalInvalidateThem() {
        val pages = OlderHistoryPages()
        val first = page(75, 90)
        val last = page(30, 55, hasMore = false)
        pages.put(owner, 100, first)
        pages.put(owner, 75, last)
        pages.changed(owner, mapOf("new" to 101L), 20)
        assertSame(first, pages.get(owner, 100))
        assertSame(last, pages.get(owner, 75))
        pages.changed(owner, mapOf("backfill" to 15L), null)
        assertNull(pages.get(owner, 75))
        assertSame(first, pages.get(owner, 100))
        pages.changed(owner, mapOf("id90" to 120L), null)
        assertNull(pages.get(owner, 100))
        pages.put(owner, 100, first)
        pages.changed(owner, emptyMap(), 80)
        assertNull(pages.get(owner, 100))
        pages.put(owner, 75, last)
        pages.forget(owner.threadId)
        assertNull(pages.get(owner, 75))
    }

    @Test fun boundsKeepRecentlyUsedPagesAndSkipOversizePayloads() {
        val pages = OlderHistoryPages(maxChars = 1500, maxPages = 2)
        val first = page(75, 90)
        pages.put(owner, 100, first)
        pages.put(owner, 75, page(55))
        assertSame(first, pages.get(owner, 100))
        pages.put(owner, 55, page(35))
        assertNull(pages.get(owner, 75))
        assertSame(first, pages.get(owner, 100))
        val big = first.copy(items = listOf(first.items.first().copy(images = listOf(HistoryImage("a".repeat(1800))))))
        pages.put(owner, 120, big)
        assertNull(pages.get(owner, 120))
        pages.clear()
        assertNull(pages.get(owner, 100))
    }
}
