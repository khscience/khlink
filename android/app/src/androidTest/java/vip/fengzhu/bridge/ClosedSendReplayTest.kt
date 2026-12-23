package vip.fengzhu.bridge

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class ClosedSendReplayTest {
    @Test fun closedFailureRejectsLateSnapshotsAndEventsOnlyInItsThread() {
        assumeTrue(BuildConfig.DEMO)
        val app = ApplicationProvider.getApplicationContext<FengzhuApplication>()
        val repo = app.repository
        val apply = BridgeRepository::class.java.getDeclaredMethod(
            "applyFrame", JSONObject::class.java, String::class.java, String::class.java, JSONObject::class.java
        ).apply { isAccessible = true }
        val id = UUID.randomUUID().toString()
        val left = "qa-left-$id"
        val right = "qa-right-$id"
        fun frame(kind: String, thread: String?, payload: JSONObject) {
            apply.invoke(repo, JSONObject().put("createdAt", System.currentTimeMillis()), kind, thread, payload)
        }
        fun failed(thread: String) = JSONObject().put("threadId", thread).put("id", id).put("text", "继续测试")
            .put("state", "failed").put("reason", "发送失败")
        fun state(thread: String) = repo.queuedInstructions.value[thread]?.firstOrNull { it.id == id }?.state
        frame("followup.failed", left, failed(left))
        frame("followup.failed", right, failed(right))
        assertEquals("failed", state(left))
        frame("followup.cancelled", left, JSONObject().put("id", id))
        assertNull(state(left))
        assertEquals("failed", state(right))
        frame("followup.snapshot", null, JSONObject().put("items", JSONArray().put(failed(left)).put(failed(right))))
        frame("followup.failed", left, failed(left))
        frame("followup.queued", left, failed(left).put("state", "pending"))
        assertNull(state(left))
        assertEquals("failed", state(right))
        frame("command.result", right, JSONObject().put("requestId", id).put("ok", true)
            .put("result", JSONObject().put("cancelled", true).put("item", failed(right).put("state", "cancelled"))))
        assertNull(state(right))
        frame("followup.failed", right, failed(right))
        assertNull(state(right))

        // An archived send has only its request ID and cancelled outcome.
        val third = "qa-offline-$id"
        frame("followup.queued", third, failed(third).put("state", "sending"))
        val pendingType = BridgeRepository::class.java.declaredClasses.single { it.simpleName == "PendingAction" }
        val constructor = pendingType.declaredConstructors.single { it.parameterCount == 5 }.apply { isAccessible = true }
        val field = BridgeRepository::class.java.getDeclaredField("pendingActions").apply { isAccessible = true }
        @Suppress("UNCHECKED_CAST")
        val pending = field.get(repo) as MutableMap<String, Any>
        pending[id] = constructor.newInstance("turn.start", third, JSONObject(), System.currentTimeMillis(), null)
        frame("command.result", third, JSONObject().put("requestId", id).put("ok", true)
            .put("result", JSONObject().put("duplicate", true).put("cancelled", true).put("accepted", false)))
        assertNull(state(third))
    }
}

