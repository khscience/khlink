package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppToastTest {
    @Test fun progressNoticesWaitForTheirResult() {
        assertTrue(isProgressToast("正在归档「秋天」…"))
        assertFalse(isProgressToast("已归档「秋天」"))
        assertEquals(12_000L, toastDurationMs("正在归档 3 个会话…"))
    }

    @Test fun durationGrowsWithLengthButStaysShort() {
        assertEquals(1_800L + 6 * 55L, toastDurationMs("当前已是最新版".take(6)))
        assertEquals(5_000L, toastDurationMs("设".repeat(200)))
    }
}
