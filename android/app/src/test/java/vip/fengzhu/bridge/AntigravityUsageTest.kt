package vip.fengzhu.bridge

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AntigravityUsageTest {
    @Test
    fun parsesAndMergesGroupsAndPreservesOldDataOnFailure() {
        val now = 1_795_220_000_000L
        val payload = JSONObject()
            .put("plan", "Google AI Ultra")
            .put("credits", 0)
            .put("observedAt", now)
            .put("updatedAt", now)
            .put("refreshResultAt", now)
            .put("groups", JSONArray()
                .put(JSONObject()
                    .put("id", "gemini")
                    .put("name", "Gemini")
                    .put("fiveHour", JSONObject().put("remainingPercent", 88).put("resetsAt", now + 4 * 3_600_000L).put("observedAt", now))
                    .put("sevenDay", JSONObject().put("remainingPercent", 84).put("resetsAt", now + 6 * 86_400_000L).put("observedAt", now)))
                .put(JSONObject()
                    .put("id", "claude_gpt")
                    .put("name", "Claude / GPT")
                    .put("fiveHour", JSONObject().put("remainingPercent", 100).put("observedAt", now))
                    .put("sevenDay", JSONObject().put("remainingPercent", 100).put("observedAt", now))))

        val parsed = parseAntigravityUsage(payload)
        assertNotNull(parsed)
        assertEquals(2, parsed!!.groups.size)
        assertEquals("Gemini", parsed.groups[0].name)
        assertEquals(88, parsed.groups[0].fiveHour?.remainingPercent)
        assertEquals("剩余 88%", parsed.groups[0].fiveHour.remainingLabel(now + 60_000L))
        assertEquals("Claude / GPT", preferredAntigravityGroup(parsed, "antigravity/Claude Opus 5.5")?.name)
        assertEquals("Gemini", preferredAntigravityGroup(parsed, "antigravity/Gemini 4 Neon")?.name)

        // Stale after 30 minutes keeps lastKnownRemainingPercent
        val staleView = parsed.displayAt(now + 45 * 60_000L)
        assertTrue(staleView.groups[0].fiveHour!!.stale)
        assertNull(staleView.groups[0].fiveHour!!.remainingPercent)
        assertEquals("上次 88%", staleView.groups[0].fiveHour.remainingLabel(now + 45 * 60_000L))

        // Failed refresh without groups keeps previously observed groups
        val failed = parseAntigravityUsage(JSONObject()
            .put("groups", JSONArray())
            .put("refreshResultAt", now + 10_000L)
            .put("refreshUnavailableReason", "电脑上的反重力没有打开。"))!!
        val merged = mergeAntigravityUsage(parsed, failed)
        assertEquals(2, merged.groups.size)
        assertEquals("电脑上的反重力没有打开。", merged.refreshUnavailableReason)
        assertFalse(merged.freshnessLabel(now + 120_000L).contains("点右侧刷新"))
    }

    @Test
    fun antigravityRoutineQueueReasonStaysQuietWhileItemRemainsVisible() {
        val reason = "已进入反重力等待队列，当前任务完成后自动发送"
        assertNull(visibleQueuedInstructionReason("desktop_queued", reason))
        assertNull(visibleQueuedInstructionReason("pending", "等待反重力当前任务完成"))
        val item = QueuedInstruction(
            id = "req-1",
            text = "继续",
            createdAt = 1000L,
            state = "desktop_queued",
            reason = reason,
            origin = "mobile",
            blocking = true,
            sentAt = 1000L,
        )
        assertTrue(showInstructionInQueue(item, now = 1500L, backend = "antigravity", threadStatus = "completed"))
    }
}
