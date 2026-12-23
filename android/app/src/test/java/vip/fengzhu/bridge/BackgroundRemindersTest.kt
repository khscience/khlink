package vip.fengzhu.bridge

import org.junit.Assert.*
import org.junit.Test

class BackgroundRemindersTest {
    private val now = 1_800_000_000_000L
    private fun recover(status: String = "completed", quiet: Boolean = false, event: Boolean = true,
        at: Long = now, fresh: Boolean = true, observed: Boolean = false, read: Long = 0L) =
        recoverCompletionNotice(status, quiet, event, at, now, fresh, observed, read)

    @Test fun quickReplyStillNotifies() {
        assertEquals(1500L, reminderDelayMs("completed", 1L, true))
        assertEquals(1500L, reminderDelayMs("completed", 60_000L, true))
        assertNull(reminderDelayMs("idle", 120, true))
        assertEquals(20_000L, reminderDelayMs("failed", 120, true))
        assertFalse(shouldAnnounceSettledTurnEnd("completed", "desktop_running"))
        assertFalse(shouldAnnounceSettledTurnEnd("completed", "desktop_waiting_approval"))
        assertTrue(shouldAnnounceSettledTurnEnd("completed", "completed"))
    }

    @Test fun missedStartUsesNewIdentityOrRunningHeartbeat() {
        assertTrue(recover())
        assertTrue(recover(fresh = false, observed = true))
        assertFalse(recover(fresh = false))
        assertFalse(recover(read = now))
        assertFalse(recover(quiet = true))
        assertFalse(recover(status = "idle"))
        assertFalse(recover(event = false))
        assertFalse(recover(at = now - STALE_STATUS_EVENT_MS - 1))
        assertFalse(recover(at = 0))
        assertFalse(recover(at = now + 61_000))
        assertFalse(isNewCompletionForSort(now, "a", now - 50, "a"))
    }

    @Test fun vendorGuideDoesNotRelyOnStockExemption() {
        assertTrue(needsPowerGuide("OnePlus", "other"))
        assertTrue(needsPowerGuide("other", "OPPO"))
        assertFalse(needsPowerGuide("google", "Google"))
    }

    @Test fun channelIsIndependentOfAppPermission() {
        assertEquals(EventAlerts.APP_DISABLED, eventAlerts(false, 4))
        assertEquals(EventAlerts.CHANNEL_DISABLED, eventAlerts(true, 0))
        assertEquals(EventAlerts.SILENT, eventAlerts(true, 2))
        assertEquals(EventAlerts.ENABLED, eventAlerts(true, 4))
        assertEquals(EventAlerts.ENABLED, eventAlerts(true, null))
    }
}
