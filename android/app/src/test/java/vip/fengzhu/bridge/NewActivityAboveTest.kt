package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Test

class NewActivityAboveTest {
    @Test
    fun countsAttentionRowsOffScreenOnlyWhenScrolled() {
        val keys = listOf<Any>("a", "b", "c")
        assertEquals(0, attentionRowsAbove(keys, setOf("x"), 0, 0))
        assertEquals(2, attentionRowsAbove(keys, setOf("c", "x"), 3, 0))
        assertEquals(3, attentionRowsAbove(keys, emptySet(), 0, 40))
        assertEquals(0, attentionRowsAbove(emptyList(), emptySet(), 5, 0))
    }

    @Test
    fun attentionMeansFailedWaitingOrFinishedUnseen() {
        val now = 10_000_000L
        val done = ThreadSummary("done", "", "", "completed", now - 1_000L, false, "pc", phoneReadAt = now - 5_000L)
        val running = done.copy(id = "run", status = "running", unread = true)
        val waiting = done.copy(id = "wait", status = "waiting_input")
        val failed = done.copy(id = "fail", status = "idle", phoneReadAt = now)
        val seen = done.copy(id = "seen", phoneReadAt = now)
        val ids = attentionThreadIds(listOf(done, running, waiting, failed, seen), setOf("fail"), { it.status }, now)
        assertEquals(listOf("done", "wait", "fail"), ids)
    }
}
