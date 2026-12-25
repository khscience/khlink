package vip.fengzhu.bridge

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class QueueSteeringTest {
    private val pending = QueuedInstruction("a", "刚才的进度如何？", 10, state = "pending")
    private fun receipt(json: String, vararg ids: String) =
        QueueSteerReceipt(JSONObject(json), "t", ids.toList())

    @Test fun ownerQueueSurvivesMergeAndDoesNotOfferImpossibleAction() {
        val owner = pending.copy(state = "desktop_queued", queuedInOriginalCodex = true, stateVersion = 4)
        val row = mergeQueuedInstruction(mergeQueuedInstruction(pending, owner), pending.copy(stateVersion = 2))
        assertFalse(row.canSteer("codex", true))
        assertTrue(row.queueHint()!!.contains("自动发送"))
        assertNull(row.copy(state = "started").codexQueueStatus())
        assertTrue(owner.copy(queuedInOriginalCodex = false).canSteer("codex", true))
    }

    @Test fun oneTapWindowSendCoversOnlyMessagesHeldByTheComputersCodex() {
        val owner = pending.copy(state = "desktop_queued", queuedInOriginalCodex = true)
        for (row in listOf(owner, pending.copy(waitingForCodexWriter = true))) {
            assertTrue(row.canSendViaCodexWindow("codex", "0.4.36"))
            assertTrue(row.queueHint(viaWindow = true)!!.contains("直接发送"))
            assertFalse(row.queueHint()!!.contains("直接发送"))
            for (old in listOf("0.4.35", null)) assertFalse(row.canSendViaCodexWindow("codex", old))
            assertFalse(row.canSendViaCodexWindow("claude", "0.4.36"))
            assertFalse(row.copy(text = "").canSendViaCodexWindow("codex", "0.4.36"))
        }
        assertFalse(pending.canSendViaCodexWindow("codex", "0.4.36"))
        assertFalse(owner.copy(state = "started").canSendViaCodexWindow("codex", "0.4.36"))
    }

    @Test fun waitingForWriterIsDistinctFromAnOwnedRunningTurn() {
        assertTrue(pending.canSteer("codex", true))
        val waiting = pending.copy(waitingForCodexWriter = true)
        assertFalse(waiting.canSteer("codex", true))
        assertNotNull(waiting.queueHint())
        assertNull(pending.copy(reason = "等当前这一轮结束后发送").queueHint())
    }

    @Test fun deferredCarriesTheOriginalQueueReason() {
        val deferred = receipt("""{"accepted":false,"deferred":true,"item":{"id":"a","threadId":"t","reason":"还在排队"}}""", "a")
        assertEquals("还在排队", deferred.feedback)
        assertTrue(deferred.confirmed.isEmpty())
        assertEquals(1, deferred.rows.size)
    }

    @Test fun missingOrUncertainIsNotSuccess() {
        for (flag in listOf("uncertain", "failed", "unavailable", "missing", "scheduled", "dispatching", "queued", "deferred")) {
            val result = QueueSteerReceipt(JSONObject().put(flag, true).put("accepted", true), "t", listOf("a"))
            assertTrue(flag, result.confirmed.isEmpty())
            assertFalse(flag, result.feedback.startsWith("已发送"))
        }
    }

    @Test fun positiveSingleAckCanRetireQueueWhenTheEventIsLate() {
        for (key in listOf("accepted", "delivered", "steered")) {
            assertEquals(setOf("a"), QueueSteerReceipt(JSONObject().put(key, true), "t", listOf("a")).confirmed)
        }
    }

    @Test fun batchRetiresOnlyConfirmedIdsAndKeepsTheRest() {
        val partial = receipt("""{"accepted":true,"acceptedCount":1,"requestIds":["a","other"],"deferred":true,
            "remaining":[{"id":"b","threadId":"t"},{"id":"a","threadId":"other"},{"id":"other","threadId":"t"}]}""","a","b")
        assertEquals(setOf("a"), partial.confirmed)
        assertEquals("b", partial.rows.single().getString("id"))
        assertFalse(partial.feedback.startsWith("已发送 2"))
        assertTrue(receipt("""{"accepted":true}""", "a", "b").confirmed.isEmpty())
    }

    @Test fun wrongThreadRowCannotConfirmSend() {
        val wrong = receipt("""{"accepted":true,"item":{"threadId":"other","id":"a"}}""", "a")
        assertTrue(wrong.rows.isEmpty())
        assertTrue(wrong.confirmed.isEmpty())
    }
}
