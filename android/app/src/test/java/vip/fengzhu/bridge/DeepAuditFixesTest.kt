package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DeepAuditFixesTest {
    @Test
    fun multiPcHeartbeatsDoNotWipeOtherComputerAbsentTimers() {
        val absentSince = mutableMapOf<String, Long>()
        val lastEventAt = mapOf("pcA-t1" to 1_000L, "pcB-t1" to 1_000L)
        val live = mapOf("pcA-t1" to "desktop_running", "pcB-t1" to "desktop_running")
        val ownA = setOf("pcA-t1")
        val ownB = setOf("pcB-t1")

        // Heartbeat from PC A at t=10s misses pcA-t1 -> starts pcA-t1 timer.
        assertTrue(
            retireLongAbsentBusyStatuses(
                current = live.filterKeys { it in ownA },
                active = emptySet(),
                absentSince = absentSince,
                snapshotAt = 10_000L,
                lastEventAt = lastEventAt,
                graceMs = 90_000L,
                scopeIds = ownA,
            ).isEmpty(),
        )
        assertEquals(10_000L, absentSince["pcA-t1"])

        // Heartbeat from PC B at t=11s misses pcB-t1 -> MUST preserve pcA-t1 timer!
        assertTrue(
            retireLongAbsentBusyStatuses(
                current = live.filterKeys { it in ownB },
                active = emptySet(),
                absentSince = absentSince,
                snapshotAt = 11_000L,
                lastEventAt = lastEventAt,
                graceMs = 90_000L,
                scopeIds = ownB,
            ).isEmpty(),
        )
        assertEquals(10_000L, absentSince["pcA-t1"])
        assertEquals(11_000L, absentSince["pcB-t1"])

        // At t=100s, PC A's missing thread retires cleanly without being reset by PC B.
        val retiredA = retireLongAbsentBusyStatuses(
            current = live.filterKeys { it in ownA },
            active = emptySet(),
            absentSince = absentSince,
            snapshotAt = 100_000L,
            lastEventAt = lastEventAt,
            graceMs = 90_000L,
            scopeIds = ownA,
        )
        assertEquals(setOf("pcA-t1"), retiredA)
        assertEquals(11_000L, absentSince["pcB-t1"])

        // At t=101s, PC B's missing thread also retires cleanly.
        val retiredB = retireLongAbsentBusyStatuses(
            current = live.filterKeys { it in ownB },
            active = emptySet(),
            absentSince = absentSince,
            snapshotAt = 101_000L,
            lastEventAt = lastEventAt,
            graceMs = 90_000L,
            scopeIds = ownB,
        )
        assertEquals(setOf("pcB-t1"), retiredB)
    }
}
