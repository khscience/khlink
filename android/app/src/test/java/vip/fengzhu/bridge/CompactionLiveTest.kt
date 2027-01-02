package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CompactionLiveTest {
    @Test
    fun aRunningCompactionHasItsLineAndAFinishedOneDoesNot() {
        assertTrue(isCompactingThreadStatus("mobile_compacting"))
        assertTrue(isCompactingThreadStatus("compacting"))
        assertFalse(isCompactingThreadStatus("mobile_running"))
        assertFalse(isCompactingThreadStatus("completed"))
    }

    @Test
    fun aFailedCompactionLiftsTheLineButDoesNotFailTheTurn() {
        assertEquals("compacting", compactionLiveStatus("started"))
        assertEquals("mobile_running", compactionLiveStatus("completed"))
        assertEquals("mobile_running", compactionLiveStatus("failed"))
        assertNull(compactionLiveStatus("something-else"))
    }

    @Test
    fun aCompactionThatHeartbeatsStopMentioningIsRetired() {
        val absentSince = mutableMapOf<String, Long>()
        val current = mapOf("thread-1" to "mobile_compacting")
        assertTrue(retireLongAbsentBusyStatuses(current, emptySet(), absentSince, 1_000L, emptyMap(), graceMs = 90_000L).isEmpty())
        assertEquals(setOf("thread-1"), retireLongAbsentBusyStatuses(current, emptySet(), absentSince, 91_000L, emptyMap(), graceMs = 90_000L))
    }

    @Test fun aRequestedCompactionIsNotShownAsANewReply() {
        assertEquals("compacting", statusDuringRequestedCompaction("mobile_running", 1_000L, 5_000L))
        assertEquals("completed", statusDuringRequestedCompaction("completed", 1_000L, 5_000L))
        // Codex compacting by itself in the middle of a turn, or a request long over.
        assertEquals("mobile_running", statusDuringRequestedCompaction("mobile_running", null, 5_000L))
        assertEquals("mobile_running", statusDuringRequestedCompaction("mobile_running", 1_000L, 1_001L + REQUESTED_COMPACTION_MS))
    }

    @Test fun conversationsWithoutTextAreCounted() {
        assertNull(searchWithoutTextNote(0))
        assertEquals("3 个对话的正文不在电脑上，只查了手机缓存", searchWithoutTextNote(3))
    }
}
