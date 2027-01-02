package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveStatusSnapshotTest {
    @Test
    fun heartbeatOmissionKeepsBusyStatusesUntilExplicitTerminalEvent() {
        val existing = mapOf(
            "finished" to "desktop_running",
            "waiting" to "desktop_waiting_input",
            "failed" to "failed",
            "mobile-queued" to "queued",
        )

        assertEquals(
            mapOf("finished" to "desktop_running", "waiting" to "desktop_waiting_input", "failed" to "failed", "mobile-queued" to "queued"),
            reconcileLiveStatusSnapshot(existing, mapOf("waiting" to "desktop_waiting_input")),
        )
    }

    @Test
    fun emptyHeartbeatDoesNotCompleteMobileBusyStatusOrQueuedRows() {
        assertEquals(
            mapOf("mobile" to "mobile_running", "queued" to "queued"),
            reconcileLiveStatusSnapshot(
                mapOf("mobile" to "mobile_running", "queued" to "queued"),
                emptyMap(),
            ),
        )
    }

    @Test
    fun durableRunningStatusIsNotTerminalizedByAnEmptyHeartbeat() {
        assertEquals(
            emptyMap<String, String>(),
            reconcileLiveStatusSnapshot(
                emptyMap(),
                emptyMap(),
                mapOf("finished" to "running"),
            ),
        )
    }

    @Test
    fun snapshotCanRefreshAnExistingBusyStatus() {
        assertEquals(
            mapOf("task" to "desktop_waiting_input"),
            reconcileLiveStatusSnapshot(mapOf("task" to "desktop_running"), mapOf("task" to "desktop_waiting_input")),
        )
    }

    @Test
    fun aBusyTaskMissingFromHeartbeatsFor90SecondsIsRetired() {
        val absent = mutableMapOf<String, Long>()
        val current = mapOf("stuck" to "desktop_running", "live" to "desktop_running", "done" to "completed")
        val lastEvent = mapOf("stuck" to 1_000L, "live" to 1_000L)
        // A brief omission is not a completion.
        assertEquals(emptySet<String>(), retireLongAbsentBusyStatuses(current, setOf("live"), absent, 10_000L, lastEvent))
        assertEquals(emptySet<String>(), retireLongAbsentBusyStatuses(current, setOf("live"), absent, 60_000L, lastEvent))
        // Reappearing restarts the clock.
        assertEquals(emptySet<String>(), retireLongAbsentBusyStatuses(current, setOf("live", "stuck"), absent, 70_000L, lastEvent))
        assertEquals(emptySet<String>(), retireLongAbsentBusyStatuses(current, setOf("live"), absent, 80_000L, lastEvent))
        // Missing from every fresh heartbeat for 90 s: its end event was missed.
        assertEquals(setOf("stuck"), retireLongAbsentBusyStatuses(current, setOf("live"), absent, 170_000L, lastEvent))
        assertEquals(emptyMap<String, Long>(), absent)
    }

    @Test
    fun aHeartbeatOlderThanTheTasksLastEventDoesNotCount() {
        val absent = mutableMapOf<String, Long>()
        val current = mapOf("new" to "mobile_running")
        val lastEvent = mapOf("new" to 500_000L)
        assertEquals(emptySet<String>(), retireLongAbsentBusyStatuses(current, emptySet(), absent, 100_000L, lastEvent))
        assertEquals(emptySet<String>(), retireLongAbsentBusyStatuses(current, emptySet(), absent, 400_000L, lastEvent))
        assertEquals(emptyMap<String, Long>(), absent)
    }

    @Test
    fun missingCodexHeartbeatsBecomeUnknownAndCanResumeWithoutFakeCompletion() {
        val absent = mutableMapOf<String, Long>()
        val running = mapOf("codex" to "desktop_running", "claude" to "desktop_running")
        val backends = mapOf("codex" to "codex", "claude" to "claude")
        assertEquals(emptySet<String>(), retireLongAbsentBusyStatuses(running, emptySet(), absent, 1_000L, emptyMap()))
        val retired = retireLongAbsentBusyStatuses(running, emptySet(), absent, 91_000L, emptyMap())
        val uncertain = applyAbsentStatusRetirement(running, retired, backends)
        assertEquals("unknown", uncertain["codex"])
        assertFalse(isCompletedThreadStatus(uncertain.getValue("codex")))
        assertEquals("completed", uncertain["claude"])
        assertEquals("desktop_running", reconcileLiveStatusSnapshot(uncertain, mapOf("codex" to "desktop_running"))["codex"])
    }

    @Test fun aStoredRunningRowIsFinishedOnceThisPhoneSawTheTurnEnd() {
        assertEquals("completed", storedThreadStatus("mobile_running", activityAt = 1_000, completedAt = 1_200))
        // Never seen to end, or started again since.
        assertEquals("mobile_running", storedThreadStatus("mobile_running", activityAt = 1_000, completedAt = 0))
        assertEquals("desktop_running", storedThreadStatus("desktop_running", activityAt = 2_000, completedAt = 1_200))
        // Failed or stopped turns end the row as well; the later end wins.
        assertEquals("failed", storedThreadStatus("active", 1_000, completedAt = 500, stoppedAt = 1_200))
        assertEquals("cancelled", storedThreadStatus("active", 1_000, 0, 1_200, "cancelled"))
        assertEquals("completed", storedThreadStatus("active", 1_000, completedAt = 1_300, stoppedAt = 1_200))
        assertEquals("active", storedThreadStatus("active", 2_000, 0, stoppedAt = 1_200))
        assertTrue(isConfirmedTurnStop("failed", quiet = false, eventAt = 1))
        assertFalse(isConfirmedTurnStop("completed", quiet = false, eventAt = 1))
        assertFalse(isConfirmedTurnStop("failed", quiet = true, eventAt = 1))
        // An approval that is still open is not a running turn to close.
        assertEquals("desktop_waiting_approval", storedThreadStatus("desktop_waiting_approval", 1_000, 1_200))
    }
}
