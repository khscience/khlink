package vip.fengzhu.bridge

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ComputerScreenStateTest {
    @Test fun delayedSamplesCannotReverseNewerStateAcrossTransports() {
        val order = ComputerScreenOrder()
        assertTrue(order.accept("pc", 80_000, 20))
        assertTrue(order.accept("mac", 2, 22))
        assertFalse(order.accept("pc", 79_000, 23))
        assertFalse(order.accept("pc", 0, 24))
        assertTrue(order.accept("pc", 80_000, 25))
        assertTrue(order.accept("pc", 80_001, 26))
        assertFalse(order.accept("pc", 80_000, 60_030))
    }

    @Test fun oldClientsAndCorrectedClocksCanResynchronize() {
        val order = ComputerScreenOrder()
        assertTrue(order.accept("pc", 0, 0))
        assertTrue(order.accept("pc", 0, 1))
        assertTrue(order.accept("pc", 900_000, 2))
        assertFalse(order.accept("pc", 1, 80_000))
        assertTrue(order.accept("pc", 2, 91_000))
        assertFalse(order.accept("pc", 1, 91_001))
        order.clear()
        assertTrue(order.accept("pc", 1, 91_002))
    }

    @Test fun lockAlertsArePerLockAndUnknownIsNeverAnUnlock() {
        val first = parseComputerScreen(JSONObject().put("supported", true).put("locked", true).put("keepAwake", false)
            .put("wakeActive", false).put("lockId", "lock-one"))!!
        assertTrue(shouldNotifyComputerLock(first, null))
        assertFalse(shouldNotifyComputerLock(first, "lock-one"))
        assertTrue(shouldNotifyComputerLock(first.copy(lockId = "lock-two"), "lock-one"))
        assertFalse(shouldNotifyComputerLock(first.copy(locked = null), null))
        assertFalse(shouldNotifyComputerLock(first.copy(supported = false), null))
    }

    @Test fun distinguishesComputersAndShowsPendingOrFailedWakeState() {
        val state = ComputerScreenState(true, false, true, null, false, null)
        val screens = mapOf("one" to state, "two" to state.copy(locked = true, lockId = "other"))
        assertEquals(false, selectedComputerScreen("one", screens)?.locked)
        assertEquals(true, selectedComputerScreen("two", screens)?.locked)
        assertNull(selectedComputerScreen("unknown", screens))
        assertTrue(computerScreenSettingText(state, true).contains("等待电脑确认"))
        assertTrue(computerScreenSettingText(state.copy(wakeError = true), true).contains("未能应用"))
        assertTrue(computerScreenSettingText(state.copy(wakeActive = true), true).contains("已开启"))
        assertTrue(computerScreenSettingText(state, false).contains("未连接"))
    }
}
