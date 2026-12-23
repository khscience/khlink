package vip.fengzhu.bridge

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.json.JSONArray
import org.json.JSONObject

class WorkbenchReadCacheTest {
    private val timeline = "/workbench/groups/grp-1/timeline"

    @Test fun initialGroupTimelinesCanWarmBothClientVersions() {
        assertTrue(cacheableWorkbenchRead("/workbench/bootstrap"))
        assertTrue(cacheableWorkbenchRead("$timeline?limit=40"))
        assertTrue(cacheableWorkbenchRead("$timeline?limit=40&detail=1"))
    }

    @Test fun otherViewsAndSubresourcesAreNotFirstPageSnapshots() {
        assertFalse(cacheableWorkbenchRead("$timeline?limit=40&detail=0"))
        assertFalse(cacheableWorkbenchRead("$timeline?limit=40&detail=2"))
        assertFalse(cacheableWorkbenchRead("$timeline?limit=80&detail=1"))
        assertFalse(cacheableWorkbenchRead("$timeline?limit=40&detail=1&before=20"))
        assertFalse(cacheableWorkbenchRead("/workbench/groups/grp-1/extra/timeline?limit=40"))
    }

    @Test fun olderPageSnapshotsContainOnlyHistoryFields() {
        val group = "$timeline?limit=40&detail=1&before=%7B%22thread%22%3A99%7D"
        assertEquals(listOf("historyPage", "members", "entries", "limitPerMember", "hasMore"), workbenchHistoryFields(group))
        assertEquals(listOf("items", "hasMore", "oldestOrder", "latestOrder"),
            workbenchHistoryFields("/workbench/threads/a/items?limit=80&before=99"))
        assertNull(workbenchHistoryFields("$timeline?limit=40&detail=1"))
        assertNull(workbenchHistoryFields("/workbench/threads/a/items?limit=120"))
        assertNull(workbenchHistoryFields("$group&events=1"))
        assertNull(workbenchHistoryFields("/workbench/events?before=99"))
    }

    @Test fun expandedPagesKeepDistinctKeysAndOnlyCacheClosedHistory() {
        val cursor = "&detail=1&before=%7B%22thread%22%3A750%7D"
        val limits = listOf(40, 60, 80, 120, 160)
        val keys = limits.map { limit ->
            val route = "$timeline?limit=$limit$cursor"
            assertTrue(workbenchHistoryFields(route) != null)
            workbenchHistoryPageKeys(route) { 2L }.getValue("thread")
        }
        assertEquals(limits.size, keys.distinct().size)
        assertTrue(workbenchHistoryFields("/workbench/threads/a/items?limit=160&before=750") != null)
        assertNull(workbenchHistoryFields("$timeline?limit=301$cursor"))
        assertNull(workbenchHistoryFields("$timeline?limit=160&detail=1"))
    }

    @Test fun oldPagesCanFillALargerPageAcrossGapsAndFoldedEvents() {
        fun page(oldest: Int, latest: Int, more: Boolean, vararg orders: Int) =
            JSONObject().put("items", JSONArray(orders.toList())).put("hasMore", more)
                .put("oldestOrder", oldest).put("latestOrder", latest)
        val old = mapOf(900L to page(650, 899, true, 720, 800), 650L to page(410, 649, true, 500))
        val merged = joinWorkbenchHistoryChunks(null, 900, 160, 80, old::get)!!
        assertEquals("[500,720,800]", merged.getJSONArray("items").toString())
        assertEquals(410L, merged.getLong("oldestOrder"))
        assertEquals(899L, merged.getLong("latestOrder"))
        assertTrue(merged.getBoolean("hasMore"))
        assertNull(joinWorkbenchHistoryChunks(null, 900, 160, 80, mapOf(900L to old.getValue(900L))::get))
        assertNull(joinWorkbenchHistoryChunks(null, 900, 160, 80) { page(900, 999, true) })
        val group = JSONObject().put("member", JSONObject().put("threadId", "b").put("oldestOrder", 24)
            .put("latestOrder", 50).put("hasMore", false)).put("entries", JSONArray().put("last"))
        assertNull(joinWorkbenchHistoryChunks("a", 60, 160, 40) { group })
        val tail = joinWorkbenchHistoryChunks("b", 60, 160, 40) { group }!!
        assertEquals("last", tail.getJSONArray("entries").getString(0))
        assertFalse(tail.getJSONObject("member").getBoolean("hasMore"))
    }

    @Test fun hiddenRowsAdvanceTheVerifiedBoundary() {
        val visible = listOf(HistoryItem("m", 80, "agentMessage", "正文", null, false))
        assertEquals(70L, HistoryLoadState(oldestFetchedOrder = 70).beforeOrder(visible))
        assertEquals(80L, HistoryLoadState(oldestFetchedOrder = 90).beforeOrder(visible))
        assertNull(HistoryLoadState().beforeOrder(emptyList()))
    }

    @Test fun aRunningMemberDoesNotInvalidateAnIdleMembersPage() {
        val page = "$timeline?limit=40&detail=1&before="
        val first = workbenchMemberPageKeys(page + "%7B%22a%22%3A400%2C%22b%22%3A82%7D")
        val later = workbenchMemberPageKeys(page + "%7B%22b%22%3A84%2C%22a%22%3A400%7D")
        assertEquals(first["a"], later["a"])
        assertTrue(first.getValue("b") != later.getValue("b"))
        assertEquals(first["a"], workbenchMemberPageKeys(page + "%7B%22a%22%3A400%7D")["a"])
    }

    @Test fun rebuildInvalidatesTheSameThreadInEveryReaderAndKeepsOtherMembers() {
        val thread = "/workbench/threads/a%2Fb/items?limit=80&before=99"
        val group = "$timeline?limit=40&detail=1&before=%7B%22a%2Fb%22%3A99%2C%22c%22%3A44%7D"
        val original = workbenchHistoryPageKeys(group) { 0 }
        assertEquals(workbenchMemberPageKeys(group), original)
        assertEquals(mapOf("a/b" to thread), workbenchHistoryPageKeys(thread) { 0 })
        val revisions = mapOf("a/b" to 1L)
        val after = workbenchHistoryPageKeys(group) { revisions[it] ?: 0 }
        assertEquals(original.getValue("c"), after.getValue("c"))
        assertTrue(original.getValue("a/b") != after.getValue("a/b"))
        assertTrue(workbenchHistoryPageKeys(thread) { revisions[it] ?: 0 }.getValue("a/b") != thread)
    }
}
