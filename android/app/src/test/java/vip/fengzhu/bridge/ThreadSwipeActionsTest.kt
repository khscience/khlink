package vip.fengzhu.bridge

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ThreadSwipeActionsTest {
    @Test
    fun aSwipeOpensPastHalfOrOnAFlick() {
        assertTrue(swipeSettleOpen(-130f, 216f))
        assertFalse(swipeSettleOpen(-90f, 216f))
        assertTrue(swipeSettleOpen(-30f, 216f, velocityPx = -1500f))
        assertFalse(swipeSettleOpen(-200f, 216f, velocityPx = 1500f))
    }
}
