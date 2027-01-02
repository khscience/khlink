package vip.fengzhu.bridge

import android.content.ContextWrapper
import android.os.Build
import android.os.Process
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Two separate instrument invocations. Real encrypted Room outbox, no external service. */
@RunWith(AndroidJUnit4::class)
class OutboxReconnectTest {
    private val app: FengzhuApplication get() = ApplicationProvider.getApplicationContext()
    // An interrupted run must not switch the other demo tests to the fixture account.
    private val context by lazy {
        object : ContextWrapper(app) {
            override fun getSharedPreferences(name: String, mode: Int) =
                super.getSharedPreferences("qa-outbox-" + name, mode)
        }
    }
    private val options get() = InstrumentationRegistry.getArguments()
    private val server = "https://127.0.0.1:1"
    private val thread = "qa-thread"
    private val pc = "qa-original"
    private val other = "qa-selected"

    private fun isolated() {
        assumeTrue(BuildConfig.DEMO && Build.HARDWARE == "ranchu" && app.packageName == "vip.fengzhu.bridge.demo" &&
            options.getString("isolatedOutbox") == "yes")
    }

    @Test fun stageOfflineMessages() = runBlocking {
        isolated()
        val crypto = CryptoStore(context)
        val dao = BridgeDatabase.get(app).cache()
        val rows = dao.pendingCommands()
        check(rows.all { it.threadId == thread })
        for (row in rows) dao.deletePendingCommand(row.id)
        crypto.saveV2Session(server, "qa-only", "qa-phone", "fixture", "fixture", System.currentTimeMillis() + 60_000)
        crypto.saveAccountKey(ByteArray(32).also { java.security.SecureRandom().nextBytes(it) })
        crypto.saveSelectedConnectorId(pc)
        val repo = BridgeRepository(context)
        assertEquals(pc, repo.selectedConnector())
        val type = BridgeRepository::class.java.declaredClasses.single { it.simpleName == "PendingAction" }
        val constructor = type.declaredConstructors.single { it.parameterCount == 5 }.apply { isAccessible = true }
        val persist = BridgeRepository::class.java.getDeclaredMethod("persistPendingAction", String::class.java, type)
            .apply { isAccessible = true }
        for ((index, id) in listOf("qa-seen", "qa-wait-1", "qa-wait-2").withIndex()) {
            val args = JSONObject().put("threadId", thread).put("text", id)
            val pending = constructor.newInstance("followup.enqueue", thread, args,
                System.currentTimeMillis() - 20_000L + index * 50, pc)
            persist.invoke(repo, id, pending)
        }
        assertEquals(3, dao.pendingCommands().size)
        crypto.saveSelectedConnectorId(other)
        // Instrumentation can kill the process before the last apply() reaches disk.
        check(context.getSharedPreferences("secure", 0).edit().commit())
        check(context.getSharedPreferences("qa-outbox", 0).edit().putInt("pid", Process.myPid()).commit())
    }

    private class Capture(private val crypto: CryptoStore) : WebSocket {
        val sent = CopyOnWriteArrayList<Pair<String, String>>()
        override fun request() = Request.Builder().url("https://127.0.0.1:1").build()
        override fun queueSize() = 0L
        override fun send(bytes: ByteString) = error("Unexpected binary send")
        override fun close(code: Int, reason: String?) = true
        override fun cancel() = Unit
        override fun send(text: String): Boolean {
            val frame = JSONObject(text)
            val message = crypto.decrypt(frame.getString("kind"), frame.optString("threadId").ifEmpty { null },
                frame.getString("id"), frame.getString("nonce"), frame.getString("ciphertext"))
            if (message.optString("action") == "followup.enqueue") {
                val id = message.getString("requestId")
                assertEquals(id, message.getJSONObject("args").getString("text"))
                assertFalse(message.getJSONObject("args").has("_khlinkTargetConnector"))
                sent.add(frame.getString("targetDeviceId") to id)
            }
            return true
        }
    }

    @Test fun reconnectAfterProcessExit() = runBlocking {
        isolated()
        val scenario = options.getString("outboxCase")!!
        assertNotEquals(context.getSharedPreferences("qa-outbox", 0).getInt("pid", -1), Process.myPid())
        val repo = BridgeRepository(context)
        val crypto = CryptoStore(context)
        assertEquals(other, repo.selectedConnector())
        val socket = Capture(crypto)
        val type = BridgeRepository::class.java
        type.getDeclaredField("socket").apply { isAccessible = true }.set(repo, socket)
        val listener = type.declaredClasses.single { it.simpleName == "Listener" }.declaredConstructors.single()
            .apply { isAccessible = true }.newInstance(repo, "fixture") as WebSocketListener
        val response = Response.Builder().request(socket.request()).protocol(Protocol.HTTP_1_1).code(101).message("ok").build()
        listener.onOpen(socket, response)
        val dao = BridgeDatabase.get(app).cache()
        withTimeout(2400L) { while (repo.queuedInstructions.value[thread].orEmpty().size != 3) delay(5L) }
        fun receive(source: String, kind: String, seq: Long, payload: JSONObject, tid: String? = thread) {
            val id = java.util.UUID.randomUUID().toString()
            val encrypted = crypto.encrypt(kind, tid, id, payload)
            val frame = JSONObject().put("id", id).put("sourceDeviceId", source).put("sequence", seq)
                .put("kind", kind).put("threadId", tid).put("createdAt", System.currentTimeMillis())
                .put("nonce", encrypted.first).put("ciphertext", encrypted.second)
            listener.onMessage(socket, frame.toString())
        }
        fun heartbeat(source: String) = receive(source, "connector.presence", 0L,
            JSONObject().put("connectorId", source).put("sentAt", System.currentTimeMillis()), null)
        fun queued(id: String) = JSONObject().put("threadId", thread).put("id", id).put("text", id).put("state", "pending")
        val seen = queued("qa-seen")
        when (scenario) {
            "buffered" -> receive(pc, "followup.queued", 1L, seen)
            "snapshot" -> receive(pc, "followup.snapshot", 1L, JSONObject().put("items", JSONArray().put(seen)), null)
            "foreign" -> receive(other, "command.result", 1L,
                JSONObject().put("requestId", "qa-seen").put("ok", true).put("result", JSONObject()))
            "otherThread" -> receive(pc, "followup.queued", 1L, seen.put("threadId", "qa-different"), "qa-different")
            "otherSnapshot" -> receive(other, "followup.snapshot", 1L, JSONObject().put("items", JSONArray().put(seen)), null)
            "switch", "lostAck", "cancelAck", "ownerOffline", "silentLink" -> heartbeat(other)
            "offline" -> {
                heartbeat(pc)
                receive(pc, "connector.offline", 1L, JSONObject(), null)
            }
            else -> error("unknown scenario")
        }
        if (scenario == "buffered") heartbeat(pc)
        listener.onMessage(socket, JSONObject().put("type", "ready").put("latestSequence", 0L).toString())
        // ready at cursor 0 means the pending live event is drained without an HTTP history request.
        withTimeout(3000L) {
            val buffer = checkNotNull(listener.javaClass.getDeclaredField("replayBuffer").apply {
                isAccessible = true
            }.get(listener))
            val waiting = buffer.javaClass.getDeclaredField("buffering").apply { isAccessible = true }
            while (synchronized(buffer) { waiting.getBoolean(buffer) }) delay(5)
        }
        assertSame("A different computer going offline disconnected the selected one", socket,
            type.getDeclaredField("socket").apply { isAccessible = true }.get(repo))
        if (scenario == "switch" || scenario == "offline") {
            assertTrue("No signal from an online owner: " + socket.sent, socket.sent.isEmpty())
        }
        val ids = if (scenario == "buffered" || scenario == "snapshot") listOf("qa-wait-1", "qa-wait-2")
            else listOf("qa-seen", "qa-wait-1", "qa-wait-2")
        if (scenario != "buffered") heartbeat(pc)
        // The one early heartbeat must be sufficient even if there is no next beat.
        withTimeout(2000L) { while (socket.sent.size < ids.size) delay(10) }
        heartbeat(pc)
        assertEquals(ids.map { pc to it }, socket.sent.toList())
        if (scenario == "ownerOffline") {
            // The phone is now viewing "other". Losing only the original PC
            // must not detach the socket or let the old enqueue timer expire.
            receive(pc, "connector.offline", 2L, JSONObject(), null)
            assertSame(socket, type.getDeclaredField("socket").apply { isAccessible = true }.get(repo))
            heartbeat(other)
            assertEquals(ids.map { pc to it }, socket.sent.toList())
            receive(pc, "followup.queued", 3L, queued(ids.first()))
            heartbeat(pc)
            assertEquals("Only unconfirmed IDs should return to the original PC",
                (ids + ids.drop(1)).map { pc to it }, socket.sent.toList())
            ids.drop(1).forEachIndexed { index, id -> receive(pc, "followup.queued", 4L + index, queued(id)) }
            withTimeout(3000L) { while (dao.pendingCommands().isNotEmpty()) delay(20) }
            heartbeat(pc)
            assertEquals(5, socket.sent.size)
            return@runBlocking
        }
        if (scenario == "cancelAck") {
            // Successful cancel command with no followup.cancelled event.
            val cancelId = "qa-cancel"
            val actionType = type.declaredClasses.single { it.simpleName == "PendingAction" }
            val constructor = actionType.declaredConstructors.single { it.parameterCount == 5 }.apply { isAccessible = true }
            val args = JSONObject().put("threadId", thread).put("id", ids.first())
            @Suppress("UNCHECKED_CAST")
            val actions = type.getDeclaredField("pendingActions").apply { isAccessible = true }.get(repo) as MutableMap<String, Any>
            actions[cancelId] = constructor.newInstance("followup.cancel", thread, args, System.currentTimeMillis(), pc)
            val receipt = JSONObject().put("requestId", cancelId).put("ok", true)
                .put("result", JSONObject().put("cancelled", true))
            receive(other, "command.result", 2L, receipt)
            assertTrue("A different computer consumed the cancel", actions.containsKey(cancelId))
            receive(pc, "command.result", 3L, receipt)
            assertFalse(actions.containsKey(cancelId))
            assertFalse("Cancelled ID is still eligible for replay", actions.containsKey(ids.first()))
            assertEquals(ids.drop(1), repo.queuedInstructions.value[thread].orEmpty().map { it.id })
            ids.drop(1).forEachIndexed { index, id -> receive(pc, "followup.queued", 4L + index, queued(id)) }
            withTimeout(3000L) { while (dao.pendingCommands().isNotEmpty()) delay(20) }
            type.getDeclaredMethod("markPendingInstructionRetries", String::class.java)
                .apply { isAccessible = true }.invoke(repo, null)
            heartbeat(pc)
            assertEquals(ids.map { pc to it }, socket.sent.toList())
            return@runBlocking
        }
        if (scenario == "silentLink") {
            // Both clocks expire at 30s. Reproduce the ACK timer running
            // first after a radio pause, before the connection watchdog.
            val watchdog = type.getDeclaredField("connectorWatchdogJob").apply { isAccessible = true }
                .get(repo) as kotlinx.coroutines.Job
            watchdog.cancel()
            watchdog.join()
            type.getDeclaredField("connectorHeartbeatAt").apply { isAccessible = true }
                .setLong(repo, System.currentTimeMillis() - 2_000L)
            val timers = type.getDeclaredField("pendingInstructionTimeouts").apply { isAccessible = true }
                .get(repo) as Map<*, *>
            val jobs = ids.map { timers[it] as kotlinx.coroutines.Job }
            withTimeout(40_000L) { jobs.forEach { it.join() } }
            assertEquals("Expired link must retain the outbox", ids, dao.pendingCommands().map { it.id })
            assertEquals(ids, repo.queuedInstructions.value[thread].orEmpty().filter { it.state == "pending" }.map { it.id })
            receive(pc, "followup.queued", 2L, queued(ids.first()))
            heartbeat(pc)
            assertEquals((ids + ids.drop(1)).map { pc to it }, socket.sent.toList())
            ids.drop(1).forEachIndexed { index, id -> receive(pc, "followup.queued", 3L + index, queued(id)) }
            withTimeout(3000L) { while (dao.pendingCommands().isNotEmpty()) delay(20) }
            return@runBlocking
        }
        if (scenario == "lostAck") {
            // These requests were created offline more than 15s ago, but sent only now.
            // The desktop may publish a snapshot before it persists the queue.
            fun states() = repo.queuedInstructions.value[thread].orEmpty().associate { it.id to it.state }
            receive(pc, "followup.snapshot", 2L, JSONObject().put("items", JSONArray()), null)
            assertEquals("An empty snapshot hid an unacknowledged send", ids.associateWith { "pending" }, states())
            receive(pc, "followup.queued", 3L, queued(ids.first()))
            receive(pc, "followup.snapshot", 4L, JSONObject().put("items", JSONArray()), null)
            assertEquals("Only the acknowledged row may expire", ids.drop(1).associateWith { "pending" }, states())
            withTimeout(40_000L) {
                // Only the receipts were lost. Keep the real socket watchdog active.
                while (dao.pendingCommands().isNotEmpty() || states().values.any { it != "uncertain" }) {
                    heartbeat(pc)
                    delay(1_000L)
                }
            }
            assertEquals(ids.drop(1).associateWith { "uncertain" }, states())
            receive(pc, "followup.queued", 5L, queued(ids.last()))
            assertEquals("A late receipt must restore the confirmed queue", "pending", states()[ids.last()])
            type.getDeclaredMethod("markPendingInstructionRetries", String::class.java)
                .apply { isAccessible = true }.invoke(repo, null)
            heartbeat(pc)
            assertEquals(ids.map { pc to it }, socket.sent.toList())
            return@runBlocking
        }
        ids.forEachIndexed { index, id -> receive(pc, "followup.queued", 2L + index, queued(id)) }
        withTimeout(3000L) { while (dao.pendingCommands().isNotEmpty()) delay(20) }
        heartbeat(pc)
        assertEquals(ids.size, socket.sent.size)
    }
}
