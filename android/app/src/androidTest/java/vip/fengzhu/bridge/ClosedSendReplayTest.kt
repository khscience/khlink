package vip.fengzhu.bridge

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

// Keep the instrumentation entry point in one place when applyFrame evolves.
private val applyFrameMethod by lazy {
    BridgeRepository::class.java.getDeclaredMethod(
        "applyFrame", JSONObject::class.java, String::class.java, String::class.java,
        JSONObject::class.java, Boolean::class.javaPrimitiveType!!
    ).apply { isAccessible = true }
}

internal fun BridgeRepository.applyDemoFrame(frame: JSONObject, kind: String, thread: String?, payload: JSONObject) {
    check(BuildConfig.DEMO)
    applyFrameMethod.invoke(this, frame, kind, thread, payload, true)
}

@RunWith(AndroidJUnit4::class)
class ClosedSendReplayTest {
    private fun checkRetry(removeBeforeTap: Boolean) {
        assumeTrue(BuildConfig.DEMO)
        val repo = ApplicationProvider.getApplicationContext<FengzhuApplication>().repository
        val id = UUID.randomUUID().toString()
        val thread = "qa-retry-$id"
        val failure = JSONObject().put("threadId", thread).put("id", id).put("text", "重试测试")
            .put("state", "failed").put("reason", "发送失败")
        repo.applyDemoFrame(JSONObject().put("createdAt", System.currentTimeMillis()), "followup.failed", thread, failure)
        fun rows() = repo.queuedInstructions.value[thread].orEmpty()
        val stale = rows().single { it.id == id }
        assertEquals("failed", stale.state)
        fun tap() = runBlocking { repo.retryQueuedInstruction(thread, "测试", stale, preferQueue = true) }
        if (removeBeforeTap) repo.removeQueuedInstruction(thread, id) else assertTrue(tap())
        assertFalse(rows().any { it.id == id })
        assertFalse("A retired button must not enqueue another copy", tap())
        assertFalse(id in repo.retryingQueuedIds.value)
    }

    @Test fun removedFailureCannotBeResentFromAnOldButton() = checkRetry(removeBeforeTap = true)
    @Test fun sameFailedInstructionCanOnlyBeRetriedOnce() = checkRetry(removeBeforeTap = false)

    // The first tap enters attachment preparation on IO, then returns to this
    // event loop. Change the queue before yielding to its continuation.
    private fun changeWhileRetrying(switchComputer: Boolean) {
        assumeTrue(BuildConfig.DEMO)
        val repo = ApplicationProvider.getApplicationContext<FengzhuApplication>().repository
        val id = UUID.randomUUID().toString()
        val thread = "qa-attachment-$id"
        val frame = JSONObject().put("createdAt", System.currentTimeMillis())
        val image = JSONObject().put("name", "photo.png").put("attachmentId", "test-$id").put("mimeType", "image/png")
        val failure = JSONObject().put("threadId", thread).put("id", id).put("text", "请看图片")
            .put("attachments", JSONArray().put(image)).put("state", "failed").put("reason", "测试")
        repo.applyDemoFrame(frame, "followup.failed", thread, failure)
        fun rows() = repo.queuedInstructions.value[thread].orEmpty()
        val stale = rows().single()
        assertEquals("photo.png", stale.attachments.single().name)
        val selected = repo.selectedConnectorId as MutableStateFlow<String?>
        val original = selected.value
        try {
            runBlocking {
                val first = async(start = CoroutineStart.UNDISPATCHED) {
                    repo.retryQueuedInstruction(thread, "测试", stale, preferQueue = true)
                }
                assertTrue(id in repo.retryingQueuedIds.value)
                assertFalse(repo.retryQueuedInstruction(thread, "测试", stale, preferQueue = true))
                if (switchComputer) selected.value = "qa-computer-two"
                else repo.applyDemoFrame(frame, "followup.cancelled", thread, JSONObject().put("id", id))
                assertFalse(first.await())
            }
            assertFalse(id in repo.retryingQueuedIds.value)
            if (switchComputer) assertEquals(stale, rows().single()) else assertTrue(rows().isEmpty())
        } finally {
            selected.value = original
        }
    }

    @Test fun cancelWhilePreparingAttachmentPreventsResend() = changeWhileRetrying(switchComputer = false)
    @Test fun switchingComputerDuringRetryKeepsOriginalFailure() = changeWhileRetrying(switchComputer = true)

    @Test fun closedFailureRejectsLateSnapshotsAndEventsOnlyInItsThread() {
        assumeTrue(BuildConfig.DEMO)
        val app = ApplicationProvider.getApplicationContext<FengzhuApplication>()
        val repo = app.repository
        val id = UUID.randomUUID().toString()
        val left = "qa-left-$id"
        val right = "qa-right-$id"
        fun frame(kind: String, thread: String?, payload: JSONObject) {
            repo.applyDemoFrame(JSONObject().put("createdAt", System.currentTimeMillis()), kind, thread, payload)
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

