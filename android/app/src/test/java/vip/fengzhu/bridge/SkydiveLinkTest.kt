package vip.fengzhu.bridge

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SkydiveLinkTest {
    @Test fun coldWindowsConsentCanTakeLongerThanAnIdleLease() = runBlocking {
        val phone = AccountSkydive()
        val replies = kotlinx.coroutines.channels.Channel<JSONObject>(2)
        val link = phone.link("pc", "phone", { true }) { replies.trySend(it) }
        val start = async { link.next() }
        try {
            val request = withTimeout(3000) { replies.receive() }
            val args = request.getJSONObject("args")
            assertEquals("begin", args.getString("op"))
            kotlinx.coroutines.delay(10500)
            val reply = JSONObject().put("requestId", request.getString("requestId"))
                .put("sessionId", args.getString("sessionId")).put("ok", true)
                .put("result", JSONObject().put("state", "pending").put("lease", "cold").put("code", "123456"))
            phone.receive(JSONObject().put("sourceDeviceId", "pc").put("targetDeviceId", "phone"), reply) { _, _, _ -> error("no image") }
            assertEquals("pending", withTimeout(3000) { start.await() }.getString("state"))
            assertTrue(replies.tryReceive().isFailure)
        } finally {
            start.cancelAndJoin()
            phone.disconnect(java.io.IOException("closing"))
            link.close()
        }
    }

    private fun pendingReply(marker: String) = JSONObject().put("state", "pending")
        .put("lease", "test").put("code", "123456").put("pendingFrame", marker)

    @Test fun missingFirstImageUsesOneReadBeforeEnablingAnyControls() = runBlocking {
        val calls = mutableListOf<JSONObject>()
        val link = SkydiveLink { packet ->
            calls.add(packet)
            when (calls.size) {
                1 -> pendingReply("waiting")
                2 -> awaitCancellation()
                3 -> readyReply().put("refreshedAfter", "waiting").put("binaryJpeg", true)
                    .put("jpegBytes", byteArrayOf(7)).put("allowed", JSONArray().put("draft"))
                else -> readyReply().put("frame", "next")
            }
        }
        link.next()
        assertTrue(runCatching { link.next(SkyAction("draft", "waiting", "bad")) }.isFailure)
        assertEquals("one", link.next(quality = SkyQuality.Uhd).getString("frame"))
        val refresh = calls[2]
        assertEquals(setOf("op", "lease", "seq", "refreshAfter", "maxEdge"), refresh.keys().asSequence().toSet())
        assertEquals("waiting", refresh.getString("refreshAfter"))
        assertEquals(1280, refresh.getInt("maxEdge"))
        assertEquals(1L, refresh.getLong("seq"))
        link.next(SkyAction("draft", "one", "test"), quality = SkyQuality.Uhd)
        assertEquals(3840, calls.last().getInt("maxEdge"))
        assertEquals(2L, calls.last().getLong("seq"))
        assertEquals("one", calls.last().getString("base"))
        assertEquals(1, calls.count { it.has("text") })
    }

    @Test fun aPendingReplacementStaysPendingAndRotatesTheAnchor() = runBlocking {
        val calls = mutableListOf<JSONObject>()
        val link = SkydiveLink { packet ->
            calls.add(packet)
            when (calls.size) {
                1 -> pendingReply("a")
                2, 4 -> unpackMissingImage()
                3 -> pendingReply("b").put("refreshedAfter", "a")
                else -> pendingReply("c").put("refreshedAfter", "a")
            }
        }
        link.next()
        assertEquals("pending", link.next().getString("state"))
        assertTrue(runCatching { link.next() }.isFailure)
        assertEquals(5, calls.size)
        assertEquals("a", calls[2].getString("refreshAfter"))
        assertEquals("b", calls[4].getString("refreshAfter"))
        assertEquals(2L, calls[4].getLong("seq"))
    }

    private fun unpackMissingImage(): Nothing {
        unpackSkyImage(readyReply().put("binaryJpeg", true), JSONObject()) { _, _, _ -> error("no blob") }
        error("expected missing attachment")
    }

    @Test fun aMicRequestOrLegacyPendingReplyCannotBeRetried() = runBlocking {
        for (listen in listOf(true, false)) {
            val calls = mutableListOf<JSONObject>()
            val link = SkydiveLink { packet ->
                calls.add(packet)
                if (calls.size == 1) pendingReply("a").also { if (!listen) it.remove("pendingFrame") }
                else unpackMissingImage()
            }
            link.next()
            assertTrue(runCatching { link.next(listenOnConnect = listen) }.isFailure)
            assertEquals(2, calls.size)
            assertEquals(listen, calls.last().has("listen"))
        }
    }

    @Test fun lostPollRequestsOneBoundedReadThenRestoresOriginalQuality() = runBlocking {
        val calls = mutableListOf<JSONObject>()
        val link = SkydiveLink { packet ->
            calls.add(packet)
            when (calls.size) {
                1 -> readyReply().put("pollRecovery", 1)
                2 -> awaitCancellation()
                3 -> readyReply().put("frame", "fresh").put("refreshedAfter", "one")
                    .put("binaryJpeg", true).put("jpegBytes", byteArrayOf(7)).put("allowed", JSONArray().put("draft"))
                else -> readyReply().put("frame", "next")
            }
        }
        link.next()
        assertEquals("fresh", link.next(quality = SkyQuality.Uhd).getString("frame"))
        val recovery = calls[2]
        assertEquals(setOf("op", "lease", "seq", "refreshAfter", "maxEdge"), recovery.keys().asSequence().toSet())
        assertEquals("frame", recovery.getString("op"))
        assertEquals("one", recovery.getString("refreshAfter"))
        assertEquals(1L, recovery.getLong("seq"))
        assertEquals(1280, recovery.getInt("maxEdge"))
        link.next(SkyAction("draft", "fresh", "向下"), quality = SkyQuality.Uhd)
        assertEquals(3840, calls.last().getInt("maxEdge"))
        assertEquals(2L, calls.last().getLong("seq"))
        assertEquals("fresh", calls.last().getString("base"))
        assertEquals(1, calls.count { it.has("text") })
    }

    @Test fun pollRecoveryRejectsWrongAnchorWithoutAnyFurtherAttempts() = runBlocking {
        var n = 0
        val link = SkydiveLink {
            when (++n) {
                1 -> readyReply().put("pollRecovery", 1)
                2 -> awaitCancellation()
                else -> readyReply().put("frame", "new").put("refreshedAfter", "unrelated")
                    .put("binaryJpeg", true).put("jpegBytes", byteArrayOf(5))
            }
        }
        assertEquals("one", link.next().getString("frame"))
        assertTrue(runCatching { link.next() }.isFailure)
        assertEquals(3, n)
    }

    @Test fun aLostFreefallRequestCanOnlyBeRetiredAgainstTheExactActiveFrame() = runBlocking {
        for (op in listOf("freefall", "freefallStop", "wrongFrame")) {
            val calls = mutableListOf<JSONObject>()
            val action = if (op == "wrongFrame") "freefall" else op
            val receipt = if (action == "freefall") "freefallNotReceived" else "freefallStopNotReceived"
            val link = SkydiveLink { packet ->
                calls += packet
                when (calls.size) {
                    1 -> readyReply().put("allowed", JSONArray().put(action)).put("freefallReceipts", 1)
                        .put("freefallReceiptFrame", 1).put("freefall", JSONObject().put("token", "target"))
                    2 -> awaitCancellation()
                    3 -> readyReply().put("frame", "new").put("receiptFor", 1).put("receipt", receipt)
                        .put("receiptFrame", if (op == "wrongFrame") "other" else "one")
                    else -> readyReply().put("frame", "last")
                }
            }
            link.next()
            val sent = runCatching { link.next(SkyAction(action, "one", "演练", "target")) }
            val read = calls[2]
            assertEquals(setOf("op", "seq", "lease", "receiptFor", "receiptFrame"), read.keys().asSequence().toSet())
            assertEquals("one", read.getString("receiptFrame"))
            assertEquals(1L, read.getLong("receiptFor"))
            assertEquals(2L, read.getLong("seq"))
            assertEquals("frame", read.getString("op"))
            if (op == "wrongFrame") {
                assertTrue(sent.exceptionOrNull()?.message.orEmpty().contains("未自动重发"))
            } else {
                assertEquals(receipt, sent.getOrThrow().getString("receipt"))
                link.next()
                assertEquals(3L, calls.last().getLong("seq"))
                assertEquals("new", calls.last().getString("base"))
                assertFalse(calls.last().has("receiptFrame"))
            }
            assertEquals(1, calls.count { it.optString("op") == action })
        }
    }

    @Test fun lostReceiptImageOnlyRefreshesTheMatchedActionOnce() = runBlocking {
        for (fault in listOf("timeout", "stop", "lease", "seq", "anchor", "operation", "same", "split", "delta",
            "legacy", "badCipher", "disabled", "wrongRefresh", "extraReceipt", "lostAgain")) {
            val calls = mutableListOf<JSONObject>()
            val op = if (fault == "timeout") "freefall" else "freefallStop"
            val receipt = if (op == "freefall") "freefallStarted" else "freefallStopped"
            fun missing(id: String) = readyReply().put("frame", id).put("binaryJpeg", true).put("receipt", receipt)
            fun omit(reply: JSONObject) = unpackSkyImage(reply, JSONObject()) { _, _, _ -> error("absent") }
            val link = SkydiveLink { packet ->
                calls += packet
                when (calls.size) {
                    1 -> readyReply().put("pollRecovery", if (fault == "disabled") 0 else 1).put("freefallReceipts", 1)
                        .put("freefallReceiptFrame", if (fault == "legacy") 0 else 1)
                        .put("allowed", JSONArray().put(op)).put("freefall", JSONObject().put("token", "original"))
                    2 -> if (fault == "timeout") awaitCancellation() else missing("first").also(::omit)
                    3 -> missing("second").put("receiptFor", 1).put("receiptFrame", "one").also {
                        when (fault) {
                            "lease" -> it.put("lease", "old")
                            "seq" -> it.put("receiptFor", 9)
                            "anchor" -> it.put("receiptFrame", "other")
                            "operation" -> it.put("receipt", "freefallStarted")
                            "same" -> it.put("frame", "first")
                            "split" -> it.put("parts", 2)
                            "delta" -> it.put("base", "one")
                            "badCipher" -> error("invalid ciphertext")
                        }
                        omit(it)
                    }
                    4 -> readyReply().put("frame", "fresh").put("binaryJpeg", true)
                        .put("freefall", JSONObject().put("token", "rotated"))
                        .put("refreshedAfter", if (fault == "wrongRefresh") "old" else "second").also {
                            if (fault == "extraReceipt") it.put("receipt", "freefallStarted")
                            if (fault == "lostAgain") omit(it)
                            it.put("jpegBytes", byteArrayOf(9))
                        }
                    5 -> readyReply().put("frame", "next")
                    else -> error("unexpected retry")
                }
            }
            link.next()
            val tap = SkyAction(op, "one", "type \"28\"", "original")
            val result = runCatching { link.next(tap, quality = SkyQuality.Uhd) }
            val success = fault == "timeout" || fault == "stop"
            assertEquals(fault, success, result.isSuccess)
            assertEquals(fault, if (success || fault in setOf("wrongRefresh", "extraReceipt", "lostAgain")) 4 else 3, calls.size)
            if (success) {
                val fresh = result.getOrThrow()
                assertEquals(receipt, fresh.getString("receipt"))
                assertEquals("rotated", fresh.getJSONObject("freefall").getString("token"))
                assertEquals(1920, calls[2].getInt("maxEdge"))
                assertEquals(setOf("op", "lease", "seq", "refreshAfter", "maxEdge"), calls[3].keys().asSequence().toSet())
                assertEquals(3L, calls[3].getLong("seq"))
                assertEquals("second", calls[3].getString("refreshAfter"))
                assertEquals(1280, calls[3].getInt("maxEdge"))
                assertTrue(runCatching { link.next(tap) }.isFailure)
                link.next(quality = SkyQuality.Uhd)
                assertEquals(3840, calls[4].getInt("maxEdge"))
                assertEquals("fresh", calls[4].getString("base"))
                assertEquals(4L, calls[4].getLong("seq"))
            } else assertTrue(fault, result.exceptionOrNull()?.message.orEmpty().contains("已接收停止请求"))
            assertEquals(1, calls.count { it.getString("op") == op })
        }
    }

    @Test fun lostFreefallReplyReadsOneFreshFrameWithoutReplayingText() = runBlocking {
        val calls = mutableListOf<JSONObject>()
        val link = SkydiveLink { packet ->
            calls.add(packet)
            when (packet.getString("op")) {
                "begin" -> readyReply().put("allowed", JSONArray().put("freefall"))
                    .put("freefall", JSONObject().put("token", "start")).put("freefallReceipts", 1)
                "freefall" -> awaitCancellation() // PC accepted, response was lost
                "frame" -> readyReply().put("frame", calls.size.toString()).apply {
                    if (packet.has("receiptFor")) put("receiptFor", 1).put("receipt", "freefallStarted")
                }
                else -> error("unexpected request")
            }
        }
        link.next()
        val result = link.next(SkyAction("freefall", "one", "向下滚动", "start"))
        assertEquals("freefallStarted", result.getString("receipt"))
        link.next()
        assertEquals(listOf("begin", "freefall", "frame", "frame"), calls.map { it.getString("op") })
        val read = calls[2]
        assertEquals(setOf("op", "seq", "lease", "receiptFor"), read.keys().asSequence().toSet())
        assertEquals(1L, read.getLong("receiptFor"))
        assertEquals(2L, read.getLong("seq"))
        assertEquals(3L, calls[3].getLong("seq"))
        assertEquals("3", calls[3].getString("base"))
        assertFalse(calls[3].has("receiptFor"))
    }

    @Test fun stopReceiptMustMatchTheOriginalRequestAndCannotBeRecoveredTwice() = runBlocking {
        val calls = mutableListOf<JSONObject>()
        val link = SkydiveLink { packet ->
            calls.add(packet)
            when (packet.getString("op")) {
                "begin" -> readyReply().put("allowed", JSONArray().put("freefallStop"))
                    .put("freefall", JSONObject().put("token", "stop")).put("freefallReceipts", 1)
                "freefallStop" -> awaitCancellation()
                "frame" -> readyReply().put("frame", "two").put("receiptFor", 42).put("receipt", "freefallStopped")
                else -> error("unexpected request")
            }
        }
        link.next()
        val result = runCatching { link.next(SkyAction("freefallStop", "one", target = "stop"), quality = SkyQuality.Uhd) }
        assertTrue(result.exceptionOrNull()?.message.orEmpty().contains("未自动重发"))
        assertEquals(listOf("begin", "freefallStop", "frame"), calls.map { it.getString("op") })
        assertEquals(3840, calls.last().getInt("maxEdge"))
        assertFalse(calls.any { it.has("text") })
    }

    @Test fun closingWhileWaitingForReceiptNeverSendsAStatusPull() = runBlocking {
        val sent = CompletableDeferred<Unit>()
        val calls = mutableListOf<String>()
        val link = SkydiveLink { packet ->
            val op = packet.getString("op")
            calls.add(op)
            when (op) {
                "begin" -> readyReply().put("allowed", JSONArray().put("freefall"))
                    .put("freefall", JSONObject().put("token", "first")).put("freefallReceipts", 1)
                "freefall" -> { sent.complete(Unit); awaitCancellation() }
                "end" -> JSONObject()
                else -> error("unexpected request")
            }
        }
        link.next()
        val task = launch { link.next(SkyAction("freefall", "one", "scroll", "first")) }
        sent.await()
        task.cancelAndJoin()
        link.close()
        assertEquals(listOf("begin", "freefall", "end"), calls)
    }

    @Test fun longerDictationWaitRequiresMatchingSupportAndResetsWithTheNextFrame() = runBlocking {
        val uploads = mutableListOf<JSONObject>()
        var frame = 0
        val link = SkydiveLink(encode = { java.util.Base64.getEncoder().encodeToString(it) }) { request ->
            when (request.getString("op")) {
                "begin", "frame" -> readyReply().put("frame", "frame-" + ++frame)
                    .put("allowed", JSONArray().put("freefall"))
                    .put("freefall", JSONObject().put("token", "same").put("whisper", true)).apply {
                        if (frame != 3) put("dictationRecovery", 1)
                        if (frame != 2) put("dictationSeconds", if (frame == 4) 3600 else 30)
                    }
                "freefallDictate" -> {
                    uploads.add(request)
                    JSONObject().put("state", "dictation").put("n", uploads.size).put("text", "向下")
                }
                else -> error("unexpected request")
            }
        }
        repeat(4) {
            link.next()
            assertEquals("向下", link.dictate("same", List(8) { ByteArray(SkyVoicePacker.BLOCK) }))
        }
        assertEquals(listOf(30, 0, 0, 0), uploads.map { it.optInt("dictationSeconds") })
        assertEquals(listOf(1, 1, 0, 1), uploads.map { it.optInt("wantReceipt") })
    }

    @Test fun missingDictationReplyRecoversOnlyTheMatchingDraftAndNeverRetriesAudio() = runBlocking {
        for (scenario in listOf("lost", "stale", "cancel", "direct", "changed")) {
            val calls = java.util.concurrent.CopyOnWriteArrayList<JSONObject>()
            val sent = CompletableDeferred<Unit>()
            val direct = CompletableDeferred<JSONObject>()
            fun frame(key: String) = readyReply().put("frame", "frame-" + calls.size)
                .put("allowed", JSONArray().put("freefall")).put("dictationRecovery", 1)
                .put("freefall", JSONObject().put("token", key).put("whisper", true))
            fun result(n: Long) = JSONObject().put("state", "dictation").put("text", "下一页").put("n", n)
            val link = SkydiveLink(encode = { java.util.Base64.getEncoder().encodeToString(it) }) { request ->
                calls.add(request)
                when (request.getString("op")) {
                    "begin" -> frame("original").put("dictationReady", 42)
                    "frame" -> frame(if (scenario == "changed") "new" else "original").put("dictationReady", 1)
                    "freefallDictate" -> { sent.complete(Unit); direct.await() }
                    "freefallDictateRead" -> result(if (scenario == "stale") 0 else 1)
                    else -> JSONObject()
                }
            }
            withTimeout(3500) {
                link.next()
                val job = async { runCatching { link.dictate("original", List(8) { ByteArray(SkyVoicePacker.BLOCK) }) } }
                sent.await()
                link.next()
                if (scenario == "direct") direct.complete(result(1))
                if (scenario == "cancel") job.cancelAndJoin()
                else if (scenario in listOf("changed", "stale")) assertTrue(job.await().isFailure)
                else assertEquals("下一页", job.await().getOrThrow())
            }
            val upload = calls.single { it.getString("op") == "freefallDictate" }
            assertEquals(1, upload.getInt("wantReceipt"))
            val reads = calls.filter { it.getString("op") == "freefallDictateRead" }
            assertEquals(if (scenario in listOf("lost", "stale")) 1 else 0, reads.size)
            for (read in reads) {
                assertEquals(setOf("op", "lease", "n", "freefallToken"), read.keys().asSequence().toSet())
                for (name in listOf("lease", "n", "freefallToken")) assertEquals(upload.get(name), read.get(name))
            }
            assertFalse(calls.any { it.getString("op") == "freefall" })
        }
    }

    @Test fun aLostTextLookupDoesNotDiscardADelayedOriginalTranscript() = runBlocking {
        for (scenario in listOf("io", "notSent", "cancelledRead", "expired", "denied", "cancel", "changed", "wrongClip")) {
            val sent = CompletableDeferred<Unit>()
            val lookedUp = CompletableDeferred<Unit>()
            val direct = CompletableDeferred<JSONObject>()
            val calls = java.util.concurrent.CopyOnWriteArrayList<String>()
            var ready = 1
            var key = "original"
            fun frame() = readyReply().put("frame", "frame-" + calls.size)
                .put("allowed", JSONArray().put("freefall")).put("dictationRecovery", 1)
                .put("freefall", JSONObject().put("token", key).put("whisper", true))
            val link = SkydiveLink(encode = { java.util.Base64.getEncoder().encodeToString(it) }) { request ->
                val op = request.getString("op")
                calls.add(op)
                when (op) {
                    "begin" -> frame()
                    "frame" -> frame().put("dictationReady", ready)
                    "freefallDictate" -> { sent.complete(Unit); direct.await() }
                    "freefallDictateRead" -> {
                        lookedUp.complete(Unit)
                        when (scenario) {
                            "notSent" -> throw SkyPacketNotSent()
                            "denied" -> throw SkyComputerError("共享已结束")
                            "cancelledRead" -> throw kotlinx.coroutines.CancellationException("read closed")
                            else -> throw java.io.IOException("lookup dropped")
                        }
                    }
                    else -> JSONObject()
                }
            }
            withTimeout(3500) {
                link.next()
                val task = async { runCatching { link.dictate("original", List(8) { ByteArray(SkyVoicePacker.BLOCK) }) } }
                sent.await()
                link.next()
                if (scenario == "expired") {
                    kotlinx.coroutines.delay(75)
                    ready = 0
                    link.next()
                    kotlinx.coroutines.delay(300)
                } else {
                    lookedUp.await()
                    kotlinx.coroutines.delay(35)
                }
                if (scenario == "denied") assertTrue(task.await().exceptionOrNull() is SkyComputerError)
                if (scenario == "changed") { key = "new"; link.next() }
                if (scenario == "cancel") task.cancelAndJoin()
                direct.complete(JSONObject().put("state", "dictation").put("text", "向下滚动")
                    .put("n", if (scenario == "wrongClip") 0 else 1))
                when (scenario) {
                    "cancel" -> assertTrue(task.isCancelled)
                    "changed", "wrongClip", "denied" -> assertTrue(task.await().isFailure)
                    else -> {
                        assertEquals("向下滚动", task.await().getOrThrow())
                        assertFalse("freefallDictateCancel" in calls)
                    }
                }
            }
            assertEquals(1, calls.count { it == "freefallDictate" })
            assertEquals(if (scenario == "expired") 0 else 1, calls.count { it == "freefallDictateRead" })
            assertFalse("freefall" in calls)
        }
    }

    @Test fun cancellingAnUploadRetiresOnlyThatRecordingWithoutReplayingAudio() = runBlocking {
        val started = CompletableDeferred<JSONObject>()
        val calls = mutableListOf<JSONObject>()
        val link = SkydiveLink(encode = { java.util.Base64.getEncoder().encodeToString(it) }) { request ->
            calls.add(request)
            when (request.getString("op")) {
                "begin" -> readyReply().put("allowed", JSONArray().put("freefall"))
                    .put("freefall", JSONObject().put("token", "abc").put("whisper", true))
                "freefallDictate" -> {
                    started.complete(request)
                    awaitCancellation()
                }
                else -> JSONObject()
            }
        }
        link.next()
        val job = launch { link.dictate("abc", List(8) { ByteArray(SkyVoicePacker.BLOCK) }) }
        val packet = started.await()
        job.cancelAndJoin()
        assertEquals(3, calls.size)
        val cancel = calls.last()
        assertEquals("freefallDictateCancel", cancel.getString("op"))
        assertFalse(cancel.has("seq") || cancel.has("text") || cancel.has("clips"))
        listOf("n", "freefallToken", "lease").forEach { assertEquals(packet.get(it), cancel.get(it)) }
    }

    @Test fun typingAfterLostUploadsNamesOnlyConsecutiveCancellationsOnThisGrant() = runBlocking {
        for (change in listOf(false, true)) {
            val sent = java.util.concurrent.CopyOnWriteArrayList<JSONObject>()
            val started = kotlinx.coroutines.channels.Channel<Unit>(1)
            var key = "first"
            var frame = 0
            val link = SkydiveLink(encode = { java.util.Base64.getEncoder().encodeToString(it) }) { packet ->
                sent.add(packet)
                when (packet.getString("op")) {
                    "freefallDictate" -> { started.send(Unit); awaitCancellation() }
                    "freefallDictateCancel" -> JSONObject()
                    else -> readyReply().put("frame", (++frame).toString()).put("allowed", JSONArray().put("freefall"))
                        .put("freefall", JSONObject().put("token", key).put("whisper", true))
                }
            }
            withTimeout(5000) {
                link.next()
                repeat(3) { index ->
                    if (index == 2 && change) {
                        key = "new"
                        link.next()
                    }
                    val attempt = launch { link.dictate(key, List(8) { ByteArray(SkyVoicePacker.BLOCK) }) }
                    started.receive()
                    attempt.cancelAndJoin()
                }
                link.next(SkyAction("freefall", frame.toString(), "下一页", key))
            }
            assertTrue(sent.dropLast(1).none { it.has("cancelFrom") })
            val action = sent.last()
            assertEquals(3L, action.getLong("cancelThrough"))
            if (change) assertFalse(action.has("cancelFrom")) else assertEquals(1L, action.getLong("cancelFrom"))
            assertFalse(action.has("clips"))
        }
    }

    @Test fun confirmedTextRetiresOnlyTheCancelledRecordingOnTheSameSpeechGrant() = runBlocking {
        for (mac in listOf(false, true)) for (change in listOf(false, true)) {
            val started = CompletableDeferred<Unit>()
            val sent = mutableListOf<JSONObject>()
            val target = if (change || mac) "new" else "old"
            val speech = if (mac) "mic" else "old"
            fun frame(name: String, token: String) = readyReply().put("frame", name)
                .put("allowed", JSONArray().put("freefall")).put("freefall", JSONObject()
                    .put("mac", mac).put("whisper", true).put("token", token)
                    .put("speechToken", if (change && name == "two") "other" else speech))
            val link = SkydiveLink(encode = { java.util.Base64.getEncoder().encodeToString(it) }) { packet ->
                sent.add(packet)
                when (packet.getString("op")) {
                    "begin" -> frame("one", "old")
                    "freefallDictate" -> { started.complete(Unit); awaitCancellation() }
                    "freefallDictateCancel" -> JSONObject()
                    "frame" -> frame("two", target)
                    "freefall" -> frame("three", "done")
                    else -> error("unexpected request")
                }
            }
            withTimeout(3000) {
                link.next()
                val first = launch { link.dictate(speech, List(8) { ByteArray(SkyVoicePacker.BLOCK) }) }
                started.await()
                first.cancelAndJoin()
                link.next()
                link.next(SkyAction("freefall", "two", "向下滚动", target))
            }
            assertTrue(sent.dropLast(1).none { it.has("cancelThrough") })
            val action = sent.last()
            if (change) assertFalse(action.has("cancelThrough")) else assertEquals(1L, action.getLong("cancelThrough"))
            assertFalse(action.has("clips"))
        }
    }

    @Test fun abandonedEncodingDoesNotConsumeTheNextUploadOrLoseCancellation() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val cancel = java.util.concurrent.atomic.AtomicReference<kotlinx.coroutines.Job?>()
        val ids = mutableListOf<Long>()
        val sent = mutableListOf<JSONObject>()
        val link = SkydiveLink(encode = {
            cancel.getAndSet(null)?.cancel()
            java.util.Base64.getEncoder().encodeToString(it)
        }) { packet ->
            when (packet.getString("op")) {
                "begin" -> readyReply().put("allowed", JSONArray().put("freefall"))
                    .put("freefall", JSONObject().put("token", "same").put("whisper", true))
                "freefallDictateCancel" -> { ids.add(packet.getLong("n")); JSONObject() }
                "freefallDictate" -> {
                    sent.add(packet)
                    if (sent.size == 1) { started.complete(Unit); awaitCancellation() }
                    JSONObject().put("state", "dictation").put("n", packet.getLong("n")).put("text", "下一页")
                }
                else -> error("unexpected request")
            }
        }
        withTimeout(3000) {
            link.next()
            val pcm = List(12) { ByteArray(SkyVoicePacker.BLOCK) }
            val first = launch { link.dictate("same", pcm) }
            started.await()
            first.cancelAndJoin()
            val second = launch {
                cancel.set(coroutineContext[kotlinx.coroutines.Job])
                link.dictate("same", pcm)
            }
            second.join()
            assertTrue(second.isCancelled)
            assertEquals("下一页", link.dictate("same", pcm))
        }
        assertEquals(listOf(1L), ids)
        assertEquals(listOf(1L, 2L), sent.map { it.getLong("n") })
        assertEquals(1L, sent.last().getLong("cancelThrough"))
    }

    @Test fun reRecordingWhileCancellationIsInFlightOnlyRetiresTheLastClipOnTheSameGrant() = runBlocking {
        for (change in listOf(false, true)) {
            val uploaded = CompletableDeferred<Unit>()
            val cancelling = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            val sent = java.util.concurrent.CopyOnWriteArrayList<JSONObject>()
            fun frame(token: String) = readyReply().put("frame", "frame-" + token)
                .put("allowed", JSONArray().put("freefall"))
                .put("freefall", JSONObject().put("token", token).put("whisper", true))
            val link = SkydiveLink(encode = { java.util.Base64.getEncoder().encodeToString(it) }) { request ->
                sent.add(request)
                when (request.getString("op")) {
                    "begin" -> frame("old")
                    "frame" -> frame("new")
                    "freefallDictate" -> {
                        val id = request.getLong("n")
                        if (id == 1L) { uploaded.complete(Unit); awaitCancellation() }
                        JSONObject().put("state", "dictation").put("n", id).put("text", "第二句")
                    }
                    "freefallDictateCancel" -> {
                        cancelling.complete(Unit)
                        release.await()
                        JSONObject().put("state", "cancelled")
                    }
                    else -> error("unexpected request")
                }
            }
            fun audio() = List(8) { ByteArray(SkyVoicePacker.BLOCK) }
            withTimeout(3500) {
                link.next()
                val job = launch { link.dictate("old", audio()) }
                uploaded.await()
                job.cancel()
                cancelling.await()
                try {
                    if (change) link.next()
                    val token = if (change) "new" else "old"
                    repeat(2) { assertEquals("第二句", link.dictate(token, audio())) }
                } finally {
                    release.complete(Unit)
                    job.join()
                }
            }
            val uploads = sent.filter { it.getString("op") == "freefallDictate" }
            assertEquals(listOf(1L, 2L, 3L), uploads.map { it.getLong("n") })
            assertFalse(uploads.first().has("cancelThrough"))
            if (change) assertFalse(uploads[1].has("cancelThrough"))
            else assertEquals(1L, uploads[1].optLong("cancelThrough"))
            assertFalse(uploads.last().has("cancelThrough"))
            assertEquals(1, sent.count { it.getString("op") == "freefallDictateCancel" })
        }
    }

    @Test fun dictationUsesASeparateRequestAndDropsLateOrInvalidReplies() = runBlocking {
        val calls = mutableListOf<JSONObject>()
        fun sample() = List(7) { ByteArray(SkyVoicePacker.BLOCK) { 5 } }
        val link = SkydiveLink(encode = { java.util.Base64.getEncoder().encodeToString(it) }) { packet ->
            calls.add(packet)
            when (packet.getString("op")) {
                "freefallDictate" -> JSONObject().put("state", "dictation").put("n", 1).put("text", "下一页")
                "begin" -> readyReply().put("allowed", JSONArray().put("freefall"))
                    .put("freefall", JSONObject().put("token", "abc").put("whisper", true))
                else -> readyReply().put("frame", "two")
            }
        }
        link.next()
        assertTrue(runCatching { link.dictate("other", sample()) }.isFailure)
        val voice = sample()
        assertEquals("下一页", link.dictate("abc", voice))
        assertTrue(voice.all { b -> b.all { it == 0.toByte() } })
        assertTrue(runCatching { link.dictate("abc", sample()) }.isFailure)
        link.next()
        assertTrue(runCatching { link.dictate("abc", sample()) }.isFailure)
        assertEquals(listOf("begin", "freefallDictate", "freefallDictate", "frame"), calls.map { it.getString("op") })
        assertEquals(3, calls[1].getJSONArray("clips").length())
        assertFalse(calls[1].has("seq"))
        assertEquals(1L, calls.last().getLong("seq"))
        assertFalse(calls.last().has("clips"))
        assertFalse(calls.last().has("text"))
    }

    @Test fun onlyAnExplicitBlankForThisClipCanContinueListening() = runBlocking {
        var legacy = " [BLANK_AUDIO]\n"
        var status = "empty"
        var stale = false
        var includeText = false
        val link = SkydiveLink(encode = { java.util.Base64.getEncoder().encodeToString(it) }) { packet ->
            if (packet.getString("op") == "begin") readyReply().put("allowed", JSONArray().put("freefall"))
                .put("freefall", JSONObject().put("token", "target").put("whisper", true))
            else JSONObject().put("state", "dictation").put("error", status)
                .put("n", if (stale) 1L else packet.getLong("n")).apply {
                    if (status == "legacy") {
                        remove("error")
                        put("text", legacy)
                    }
                    if (includeText) put("text", "not silence")
                }
        }
        link.next()
        suspend fun failure() = runCatching {
            link.dictate("target", List(8) { ByteArray(SkyVoicePacker.BLOCK) })
        }.exceptionOrNull() ?: error("accepted an invalid reply")
        assertTrue(failure() is EmptyDictation)
        stale = true
        assertFalse(failure() is EmptyDictation)
        stale = false
        includeText = true
        assertFalse(failure() is EmptyDictation)
        includeText = false
        status = "legacy"
        assertTrue(failure() is EmptyDictation)
        legacy = " [BLANK_AUDIO]   [BLANK_AUDIO] "
        assertTrue(failure() is EmptyDictation)
        legacy = "[BLANK_AUDIO]\t[BLANK_AUDIO]"
        assertFalse(failure() is EmptyDictation)
        legacy = "请原样写 [BLANK_AUDIO] 这个标签"
        assertEquals(legacy, link.dictate("target", List(8) { ByteArray(SkyVoicePacker.BLOCK) }))
        status = "timeout"
        assertEquals("电脑听写超时，请缩短录音或稍后重试", failure().message)
        for (code in listOf("invalid", "unavailable", "unknown")) {
            status = code
            assertFalse(failure() is EmptyDictation)
        }
    }

    @Test fun macSpeechAndCommandTokensNeverSubstituteForEachOther() = runBlocking {
        val session = JSONObject().put("mac", true).put("app", "Freefall").put("mode", "dry-run")
            .put("token", "frame-one").put("whisper", true)
        assertFalse(FreefallTarget.parse(session)!!.whisper)
        assertEquals("", freefallSpeechKey(session.put("speechToken", "frame-one")))
        assertTrue(FreefallTarget.parse(session.put("speechToken", "voice-only"))!!.whisper)
        var frames = 0
        fun sample() = List(7) { ByteArray(SkyVoicePacker.BLOCK) { 5 } }
        val link = SkydiveLink(encode = { java.util.Base64.getEncoder().encodeToString(it) }) { packet ->
            if (packet.getString("op") == "freefallDictate") {
                assertEquals("voice-only", packet.getString("freefallToken"))
                JSONObject().put("state", "dictation").put("n", packet.getLong("n")).put("text", "下一页")
            } else readyReply().put("allowed", JSONArray().put("freefall")).put("frame", (++frames).toString())
                .put("freefall", session)
        }
        link.next()
        assertTrue(runCatching { link.dictate("frame-one", sample()) }.isFailure)
        session.put("token", "frame-two")
        link.next()
        assertEquals("下一页", link.dictate("voice-only", sample()))
        assertTrue(runCatching { link.next(SkyAction("freefall", "2", "test", "voice-only")) }.isFailure)
        assertNull(SkyAction("freefall", "1", "test", "frame-one").onFrame("2", setOf("freefall"), "frame-two"))
        session.remove("whisper")
        link.next()
        assertTrue(runCatching { link.dictate("voice-only", sample()) }.isFailure)
    }

    @Test fun sameAppDraftCannotCrossGrantsOrAcceptLateSpeech() {
        val frame = JSONObject().put("app", "notepad").put("mode", "dry-run").put("state", "idle")
            .put("token", "control-1").put("whisper", true)
        fun target() = requireNotNull(FreefallTarget.parse(frame))
        val legacy = target()
        frame.put("token", "control-2")
        assertNotEquals(legacy.draftOwner, target().draftOwner)
        frame.put("draftScope", "first")
        val first = target()
        frame.put("token", "control-3")
        assertEquals(first.draftOwner, target().draftOwner)
        assertFalse(target().acceptsEditFrom(first))
        frame.put("draftScope", "second")
        assertNotEquals(first.draftOwner, target().draftOwner)
        assertFalse(target().acceptsEditFrom(first))
        frame.put("draftScope", "first").put("mode", "background")
        assertNotEquals(first.draftOwner, target().draftOwner)
    }

    @Test fun macDraftSurvivesPictureUpdatesButLateSpeechCannotAnswerADifferentQuestion() {
        val frame = JSONObject().put("app", "Freefall").put("mode", "dry-run").put("mac", true)
            .put("token", "image-1").put("state", "needsInput").put("question", "Go where?")
        fun target() = requireNotNull(FreefallTarget.parse(frame))
        val before = target()
        frame.put("token", "image-2")
        assertTrue(target().acceptsEditFrom(before))
        frame.put("question", "What next?")
        assertFalse(target().acceptsEditFrom(before))
        assertEquals(before.draftOwner, target().draftOwner)
    }

    @Test fun freefallOfflineShowsTheLocalServiceToStart() {
        val target = JSONObject().put("app", "notepad").put("mode", "dry-run").put("token", "first")
            .put("state", "offline")
        val status = requireNotNull(FreefallTarget.parse(target))
        assertFalse(status.running)
        assertTrue(status.status.contains("freefall-brain.cmd"))
    }

    @Test fun freefallTargetMustMatchAndCommandsStayOutOfSubsequentFrames() = runBlocking {
        val packets = mutableListOf<JSONObject>()
        val target = JSONObject().put("app", "notepad").put("mode", "dry-run").put("token", "first")
        assertTrue(FreefallTarget.parse(target)!!.preview)
        assertNull(FreefallTarget.parse(JSONObject(target.toString()).put("app", "../other")))
        assertNull(FreefallTarget.parse(JSONObject(target.toString()).put("mode", "drive")))
        val link = SkydiveLink { packet ->
            packets.add(packet)
            val started = packets.size > 1
            readyReply().put("frame", packets.size.toString()).put("voice", "input")
                .put("allowed", JSONArray().put(if (started) "freefallStop" else "freefall"))
                .put("freefall", JSONObject(target.toString()).put("token", if (started) "next" else "first"))
        }
        link.next()
        val tap = SkyAction("freefall", "1", "向下滚动", "first")
        assertNull(tap.onFrame("2", setOf("freefall"), "newApp"))
        assertTrue(runCatching { link.next(tap.copy(target = "wrong")) }.isFailure)
        assertTrue(runCatching { link.next(tap.copy(text = "a\tb")) }.isFailure)
        link.next(tap)
        link.next(quality = SkyQuality.Low)
        link.next(SkyAction("freefallStop", "3", "private", "next"))
        assertEquals(listOf("begin", "freefall", "frame", "freefallStop"), packets.map { it.getString("op") })
        assertEquals(1, packets.first().getInt("freefall"))
        assertEquals("first", packets[1].getString("freefallToken"))
        assertEquals("next", packets.last().getString("freefallToken"))
        assertEquals(listOf("向下滚动"), packets.filter { it.has("text") }.map { it.getString("text") })
        assertFalse(packets.any { it.has("listen") || it.has("app") || it.has("mode") })
    }

    @Test fun pasteWindowsTextBeforePreviewAndLengthCheck() {
        assertEquals("向下\n翻页\n", skyEditorText("向下\r\n翻页\n"))
        assertEquals("a\nb", skyEditorText("a\nb"))
        assertEquals(1200, skyEditorText("字".repeat(1199) + "\r\n")?.length)
        assertNull(skyEditorText("字".repeat(1200) + "\r\n"))
        for (unsupported in listOf("a\tb", "a\rb", "a\u0000b"))
            assertFalse(validSkyText(requireNotNull(skyEditorText(unsupported))))
    }

    @Test fun pastedTableRequiresReviewWithoutDroppingTheShare() {
        for (bad in listOf("a\tb", "\r", "a\r\nb", "a\u007fb", "a".repeat(1201))) {
            assertFalse(validSkyText(bad))
        }
        assertTrue(validSkyText("多行\n语音输入"))
        assertTrue(validSkyText("字".repeat(1200)))
    }

    @Test fun sharedDesktopBlocksCaptureUnlessUserAllowsRecording() {
        assertEquals(androidx.compose.ui.window.SecureFlagPolicy.SecureOn, skySecurePolicy(false))
        assertEquals(androidx.compose.ui.window.SecureFlagPolicy.SecureOff, skySecurePolicy(true))
        assertEquals("allowCapture", SKY_ALLOW_CAPTURE_KEY)
    }

    @Test fun micTapWaitsForDesktopAndCannotToggleItTwice() {
        val tap = SkyMicIntent.Start.step("panel", setOf("listen"), true)
        assertEquals("listen", tap.op)
        assertFalse(tap.capture)
        val poll = tap.next.step("input", setOf("cancelListen"), true)
        assertEquals(SkyMicIntent.Waiting, poll.next)
        assertNull(poll.op)
        assertFalse(poll.capture)
        val start = poll.next.step("ready", emptySet(), true)
        assertTrue(start.capture)
        assertNull(start.op)
        assertFalse(start.next.step("ready", emptySet(), true).capture)
        assertTrue(SkyMicIntent.Start.step("ready", emptySet(), true).capture)
        assertEquals(poll, SkyMicIntent.Start.step("input", setOf("cancelListen"), true))
    }

    @Test fun micStopsOnCancelBlockedDesktopOrRevokedPermission() {
        assertEquals("cancelListen", SkyMicIntent.Cancel.step("input", setOf("cancelListen"), true).op)
        assertFalse(SkyMicIntent.Cancel.step("ready", emptySet(), true).capture)
        assertFalse(SkyMicIntent.Waiting.step("ready", emptySet(), false).capture)
        assertNull(SkyMicIntent.Start.step("input", setOf("listen"), false).op)
        for (voice in listOf("denied", "busy", "missing", "input", "error")) {
            assertEquals(SkyMicStep(SkyMicIntent.Idle), SkyMicIntent.Waiting.step(voice, setOf("listen"), true))
        }
        assertNull(SkyMicIntent.Start.step("panel", emptySet(), true).op)
    }

    @Test fun anEnabledRetryMustNotHideDesktopListenFailures() {
        for (cause in listOf("manual", "restricted", "helper", "route", "permission", "confirm")) {
            val feedback = skyListenFeedback("input", cause, true, false, true, "visible")
            assertTrue(feedback.isNotBlank())
            assertEquals(skyVoiceNote("input", cause, true, "visible"), feedback)
            assertEquals("", skyListenFeedback("input", cause, true, true, true, "visible"))
            assertEquals("", skyListenFeedback("ready", cause, true, false, true, "visible"))
            assertEquals("", skyListenFeedback("input", cause, false, false, true, "visible"))
        }
        assertEquals("", skyListenFeedback("input", "", true, false, true, "visible"))
        assertEquals("", skyListenFeedback("input", "starting", true, false, true, "visible"))
    }

    @Test fun lostMiddlePieceReplacesOnlyImageKeepsReceiptAndResumesUhd() = runBlocking {
        val calls = mutableListOf<JSONObject>()
        val link = SkydiveLink { packet ->
            calls.add(packet)
            when (packet.getString("op")) {
                "begin" -> readyReply().put("allowed", JSONArray().put("freefall"))
                    .put("freefall", JSONObject().put("token", "before"))
                "freefall" -> readyReply().put("frame", "broken").put("binaryJpeg", true)
                    .put("parts", 3).put("replaceable", 1).put("jpegBytes", ByteArray(270000))
                    .put("receipt", "freefallStarted").put("retryToken", "stale")
                "piece" -> awaitCancellation()
                "frame" -> if (packet.has("replaceFrame")) readyReply().put("frame", "new")
                    .put("replacedFrame", "broken").put("binaryJpeg", true).put("jpegBytes", byteArrayOf(10))
                    .put("allowed", JSONArray().put("draft"))
                else readyReply().put("frame", "next")
                else -> error("unexpected control")
            }
        }
        link.next()
        val image = link.next(SkyAction("freefall", "one", "下一页", "before"), quality = SkyQuality.Uhd)
        assertEquals("freefallStarted", image.getString("receipt"))
        assertArrayEquals(byteArrayOf(10), image.get("jpegBytes") as ByteArray)
        assertFalse(image.has("retryToken"))
        assertEquals("draft", image.getJSONArray("allowed").getString(0))
        link.next(quality = SkyQuality.Uhd)
        assertEquals(listOf("begin","freefall","piece","frame","frame"), calls.map { it.getString("op") })
        assertEquals(setOf("op","lease","seq","maxEdge","replaceFrame"), calls[3].keys().asSequence().toSet())
        assertEquals("broken", calls[3].getString("replaceFrame"))
        assertEquals(1920, calls[3].getInt("maxEdge"))
        assertEquals("new", calls[4].getString("base"))
        assertEquals(3840, calls[4].getInt("maxEdge"))
    }

    @Test fun lostPieceRejectsAnUnrelatedImageButPreservesStopAcknowledgement() = runBlocking {
        var replacements = 0
        val link = SkydiveLink { packet ->
            when (packet.getString("op")) {
                "begin" -> readyReply().put("allowed", JSONArray().put("freefallStop"))
                    .put("freefall", JSONObject().put("token", "stop"))
                "freefallStop" -> readyReply().put("frame", "big").put("binaryJpeg", true)
                    .put("parts", 2).put("replaceable", 1).put("jpegBytes", ByteArray(270000))
                    .put("receipt", "freefallStopped")
                "piece" -> awaitCancellation()
                "frame" -> {
                    replacements++
                    readyReply().put("frame", "new").put("replacedFrame", "old")
                        .put("binaryJpeg", true).put("jpegBytes", byteArrayOf(1))
                }
                else -> error("unexpected control")
            }
        }
        link.next()
        val result = runCatching { link.next(SkyAction("freefallStop", "one", target = "stop"), quality = SkyQuality.Qhd) }
        assertTrue(result.exceptionOrNull()?.message.orEmpty().contains("已接收停止请求"))
        assertEquals(1, replacements)
    }

    @Test fun imageFailureNeverInfersAcceptanceOrHidesCancellation() {
        val cancel = kotlinx.coroutines.CancellationException("cancelled")
        assertSame(cancel, skyImageFailure("freefall", "freefallStarted", cancel))
        val error = IllegalArgumentException()
        assertSame(error, skyImageFailure("freefall", "changed", error))
        assertSame(error, skyImageFailure("freefallStop", "freefallStarted", error))
        assertSame(error, skyImageFailure(null, "freefallStarted", error))
        assertTrue(skyImageFailure("submit", "submitted", error).message.orEmpty().contains("已点击发送"))
        assertTrue(skyImageFailure("freefall", "freefallStarted", error).message.orEmpty().contains("避免重复操作"))
    }

    @Test fun uhdFramePartsCannotResendControlsOrMixFrames() = runBlocking {
        for (fault in listOf("ok", "id", "index", "short", "large", "count", "lease")) {
            val packets = mutableListOf<JSONObject>()
            val link = SkydiveLink { packet ->
                packets.add(packet)
                when (packet.getString("op")) {
                    "begin" -> readyReply().put("allowed", JSONArray().put("draft"))
                    "draft" -> readyReply().put("frame", "big").put("binaryJpeg", true)
                        .put("parts", if (fault == "count") 7 else 2)
                        .put("jpegBytes", ByteArray(if (fault == "short") 10 else 270000))
                        .put("receipt", "draft")
                    "piece" -> readyReply().put("binaryJpeg", true)
                        .put("lease", if (fault == "lease") "other" else "test")
                        .put("frame", if (fault == "id") "other" else "big")
                        .put("piece", if (fault == "index") 2 else 1)
                        .put("jpegBytes", if (fault == "large") ByteArray(270001) else byteArrayOf(9, 8))
                    else -> readyReply().put("frame", "next")
                }
            }
            link.next(quality = SkyQuality.Qhd)
            val result = runCatching { link.next(SkyAction("draft", "one", "private"), quality = SkyQuality.Uhd) }
            assertEquals(fault, fault == "ok", result.isSuccess)
            assertEquals(2560, packets[0].getInt("maxEdge"))
            assertEquals(3840, packets[1].getInt("maxEdge"))
            assertEquals(1, packets.count { it.optString("op") == "draft" })
            if (fault == "ok") {
                val bytes = result.getOrThrow().get("jpegBytes") as ByteArray
                assertEquals(270002, bytes.size)
                assertEquals(9, bytes[270000].toInt())
                assertEquals("draft", result.getOrThrow().getString("receipt"))
                assertEquals("piece", packets[2].getString("op"))
                assertTrue(listOf("text","listen","retryToken").none { packets[2].has(it) })
                link.next()
                assertEquals("big", packets[3].getString("base"))
                assertEquals(3, packets[3].getInt("seq"))
            }
        }
    }

    @Test fun pausedActionDoesNotReplayOnQualityChanges() = runBlocking {
        val packets = mutableListOf<JSONObject>()
        val link = SkydiveLink { packet ->
            packets.add(packet)
            readyReply().put("frame", packets.size.toString()).put("voice", "input")
                .put("allowed", JSONArray().put("resume")).put("retryToken", "paused")
        }
        link.next()
        val tap = SkyAction("resume", "1", "private", "paused")
        assertNull(tap.onFrame("2", setOf("retry"), "paused"))
        assertTrue(runCatching { link.next(tap.copy(target = "stale")) }.isFailure)
        link.next(tap, listenOnConnect = true, quality = SkyQuality.High)
        link.next(quality = SkyQuality.Low)
        link.next(quality = SkyQuality.Standard)
        link.next()
        assertEquals(listOf("begin", "resume", "frame", "frame", "frame"), packets.map { it.getString("op") })
        assertEquals(listOf(0, 1920, 960, 1280, 0), packets.map { it.optInt("maxEdge", 0) })
        assertEquals("paused", packets[1].getString("retryToken"))
        assertTrue(packets.none { it.has("listen") || it.has("text") })
        assertTrue(packets.drop(2).none { it.has("retryToken") })
    }

    @Test fun retryRequiresSameOfferAndNeverCarriesTextOrListen() = runBlocking {
        val packets = mutableListOf<JSONObject>()
        val link = SkydiveLink { packet ->
            packets.add(packet)
            if (packets.size == 1) readyReply().put("voice","input").put("allowed",JSONArray().put("retry")).put("retryToken","offer")
            else readyReply().put("frame","two")
        }
        link.next()
        val tap = SkyAction("retry", "one", "private", "offer")
        assertNull(tap.onFrame("new", setOf("retry"), "changed"))
        assertNull(tap.onFrame("new", emptySet(), "offer"))
        assertTrue(runCatching { link.next(tap.copy(target = "other")) }.isFailure)
        link.next(tap, listenOnConnect = true)
        assertEquals("retry", packets.last().getString("op"))
        assertEquals("offer", packets.last().getString("retryToken"))
        assertFalse(packets.last().has("text"))
        assertFalse(packets.last().has("listen"))
        assertTrue(runCatching { link.next(tap.copy(frame = "two")) }.isFailure)
        assertEquals(2, packets.size)
    }

    @Test fun microphoneControlUsesCurrentLeaseAndDoesNotSendDraft() = runBlocking {
        val requests = mutableListOf<JSONObject>()
        val link = SkydiveLink { packet ->
            requests.add(packet)
            if (requests.size == 1) readyReply().put("voice","input").put("allowed",JSONArray().put("listen"))
            else readyReply().put("frame","two")
        }
        link.next()
        link.next(SkyAction("listen", "one", "private"))
        val action = requests.last()
        assertEquals("one", action.getString("frame"))
        assertEquals("listen", action.getString("op"))
        assertEquals("test", action.getString("lease"))
        assertFalse(action.has("text"))
        assertFalse(action.has("listen"))
        assertTrue(runCatching { link.next(SkyAction("listen", "two")) }.isFailure)
        assertEquals(2, requests.size)
    }

    private fun readyReply() = JSONObject().put("state", "sharing").put("lease", "test")
        .put("voice", "ready").put("frame", "one").put("allowed", JSONArray())

    @Test fun listeningIndicationNeedsANonSkippedAudioReceiptForEachStream() = runBlocking {
        val calls = java.util.concurrent.atomic.AtomicInteger()
        val link = SkydiveLink(encode = { String(it) }) { packet ->
            when (packet.getString("op")) {
                "begin" -> readyReply()
                "voice" -> packet.put("skipped", packet.getLong("n") == 1L)
                else -> packet
            }
        }
        link.next()
        link.streamVoice(onDelivered = { calls.incrementAndGet() }) { it("skipped".toByteArray()) }
        assertEquals(0, calls.get())
        repeat(2) {
            link.streamVoice(onDelivered = { calls.incrementAndGet() }) { send ->
                send("skipped".toByteArray())
                send("ok".toByteArray())
                send("ok".toByteArray())
            }
        }
        assertEquals(2, calls.get())
    }

    @Test fun aDroppedStreamRestartsOnlyWithFreshPackets() = runBlocking {
        val ops = mutableListOf<String>()
        val ids = mutableSetOf<String>()
        var recordings = 0
        val link = SkydiveLink(encode = { String(it) }) { packet ->
            val op = packet.getString("op")
            ops.add(op)
            when (op) {
                "begin" -> readyReply()
                "voiceOpen" -> { assertTrue(ids.add(packet.getString("stream"))); packet }
                "voice" -> {
                    assertEquals(1, packet.getInt("n"))
                    assertEquals("sample$recordings", packet.getString("pcm"))
                    if (recordings == 1) error("语音已断开")
                    packet
                }
                else -> packet
            }
        }
        link.next()
        link.streamVoiceRecovering({ true }, { assertEquals(1, it) }) { send ->
            recordings++
            send("sample$recordings".toByteArray())
        }
        assertEquals(listOf("begin", "voiceOpen", "voice", "voiceClose", "voiceOpen", "voice", "voiceClose"), ops)
        assertEquals(2, ids.size)
        link.close()
    }

    @Test fun muteOrLostReadinessDuringBackoffNeverReopensTheMic() = runBlocking {
        for (mute in listOf(true, false)) {
            var enabled = true
            var opens = 0
            val link = SkydiveLink { p ->
                when (p.getString("op")) {
                    "begin" -> readyReply()
                    "frame" -> readyReply().put("frame", "two").put("voice", "input")
                    "voiceOpen" -> { opens++; error("语音已断开") }
                    else -> p
                }
            }
            link.next()
            link.streamVoiceRecovering({ enabled }, {
                if (mute) enabled = false else link.next()
            }) { fail("not safe to record") }
            assertEquals(1, opens)
            link.close()
        }
    }

    @Test fun onlyTransientFailuresRetryAndPersistentLossIsBounded() = runBlocking {
        for (retry in listOf(true, false)) {
            var attempts = 0
            val reason = if (retry) "语音已断开" else "电脑连接已切换，请重新申请共享"
            val link = SkydiveLink { p ->
                when (p.getString("op")) {
                    "begin" -> readyReply()
                    "voiceOpen" -> { attempts++; error(reason) }
                    else -> p
                }
            }
            link.next()
            val failure = runCatching { link.streamVoiceRecovering({ true }, {}) { fail() } }.exceptionOrNull()
            assertEquals(if (retry) 4 else 1, attempts)
            assertEquals(if (retry) "语音重连失败，请重新开启语音" else reason, failure?.message)
            link.close()
        }
    }

    @Test fun missingCompanionIsSpecificToThisPhoneAndClearsWhenReady() {
        val frame = JSONObject().put("listen", "restricted")
        assertEquals("restricted", skyListenCause(frame))
        assertFalse(skyVoiceNote("input", "restricted", true, "visible").contains("Windows 限制"))
        frame.put("helperMissing", true)
        assertEquals("helper", skyListenCause(frame))
        val hint = skyListenFeedback("input", skyListenCause(frame), true, false, true, "visible")
        assertTrue(hint.contains("这台手机") && hint.contains("开麦助手"))
        assertEquals("电脑已就绪", skyVoiceNote("ready", "helper", true, "visible"))
        assertEquals("route", skyListenCause(frame.put("listen", "route")))
    }

    @Test fun screenChangesDoNotPromiseAutomaticAccess() {
        assertTrue(skyConsentNote(true, true).contains("分辨率"))
        assertTrue(skyConsentNote(false, true).contains("这台手机"))
        assertFalse(skyConsentNote(false, false).contains("记住"))
    }

    @Test fun listenStatusDistinguishesOpenPanelFromAudioAndClearsWhenReady() {
        assertTrue(skyVoiceNote("input", "restricted", true, "visible").contains("Windows"))
        assertTrue(skyVoiceNote("input", "manual", true, "visible").contains("小窗已打开"))
        assertTrue(skyVoiceNote("panel", "manual", false, "unknown").contains("启动"))
        assertTrue(skyVoiceNote("input", "manual", false, "elsewhere").contains("其他屏幕"))
        assertTrue(skyVoiceNote("input", "starting", false, "elsewhere").contains("其他屏幕"))
        assertTrue(skyVoiceNote("input", "confirm", true, "visible").contains("确认"))
        assertTrue(skyVoiceNote("busy", "restricted", true, "visible").contains("占用"))
        assertEquals("电脑已就绪", skyVoiceNote("ready", "restricted", false, "elsewhere"))
    }

    @Test fun voiceMeterTracksActualSignedPcmWithoutChangingIt() {
        fun pcm(value: Int) = ByteArray(1920) { if (it % 2 == 0) value.toByte() else (value shr 8).toByte() }
        assertEquals(0f, skyVoiceLevel(pcm(0)), 0f)
        assertEquals(0f, skyVoiceLevel(pcm(12)), 0f)
        val voice = pcm(-2500)
        val level = skyVoiceLevel(voice)
        assertTrue(level in .5f.. .9f)
        assertTrue(level > skyVoiceLevel(pcm(400)))
        assertEquals(level, skyVoiceLevel(pcm(2500)), .0001f)
        assertEquals(1f, skyVoiceLevel(pcm(-32768)), 0f)
        assertArrayEquals(pcm(-2500), voice)
    }
    @Test fun autoListenRequiresAnExplicitFreshFrameAndIsNotReplayed() = runBlocking {
        val packets = mutableListOf<JSONObject>()
        val link = SkydiveLink { msg ->
            packets += msg
            val reply = JSONObject().put("lease", "lease")
            if (packets.size < 3) reply.put("state", "pending").put("code", "012345")
            else reply.put("state", "sharing").put("allowed", JSONArray()).put("frame", packets.size.toString())
        }
        repeat(4) { link.next(listenOnConnect = true) }
        assertEquals(listOf(false, true, false, false), packets.map { it.optBoolean("listen") })
        assertEquals("lease", packets[1].getString("lease"))
    }

    @Test fun sharedQuotaIsBoundedFreshAndNeverTurnsAResetTimeIntoMinutes() {
        val at = 1_800_000_000_000L
        val limits = JSONObject().put("primary", JSONObject().put("windowDurationMins", 300)
            .put("usedPercent", 100).put("resetsAt", at / 1000 + 60))
            .put("secondary", JSONObject().put("windowDurationMins", 10080).put("usedPercent", 37.5))
        val data = JSONObject().put("accountState", "ready").put("snapshotAt", at).put("rateLimits", limits)
        val q = checkNotNull(skyQuotaFrom("pc", data))
        assertTrue(q.label(at)!!.contains("5 小时剩余 0%"))
        assertEquals("周剩余 62.5%", q.label(at + 60_000))
        assertNull(q.label(at + 181_000))
        assertNull(skyQuotaFrom("pc", data.put("accountState", "signed_out")))
    }

    @Test fun desktopUsesWholeWidthWithoutStretchingAndCanPanToBothEdges() {
        assertEquals(SkyScale(1f, 0f, 0f), skyScale(1080, 1200, 1440, 810, true, 1f))
        val wide = skyScale(2400, 1080, 1280, 720, true, 1f)
        assertEquals(1.25f, wide.scale, .001f)
        assertEquals(135f, wide.panY, .001f)
        assertEquals(0f, wide.panX, .001f)
        val ultra = skyScale(2400, 1080, 3200, 1080, true, 1f, cover = true)
        assertEquals(400f, ultra.panX, .001f)
        assertEquals(0f, ultra.panY, .001f)
        assertEquals(SkyScale(1f, 0f, 0f), skyScale(2400, 1080, 1280, 720, false, 1f))
        assertEquals(0f, skyScale(1080, 1600, 1440, 810, true, 2f).panY, .001f)
    }

    @Test fun voiceIsExplicitBoundedAndIndependentOfImageSequence() = runBlocking {
        val packets = java.util.concurrent.CopyOnWriteArrayList<JSONObject>()
        val link = SkydiveLink(encode = { String(it) }) { msg ->
            packets.add(msg)
            val reply = JSONObject().put("lease", "lease")
            if (msg.has("stream")) reply.put("stream", msg.getString("stream")).put("n", msg.optLong("n"))
            else reply.put("voice", "ready").put("state", "sharing").put("allowed", JSONArray())
                .put("frame", packets.size.toString())
        }
        assertTrue(runCatching { link.streamVoice { fail() } }.isFailure)
        link.next()
        link.streamVoice { send -> send("first".toByteArray()); link.next(); send("second".toByteArray()) }
        link.close()
        assertEquals(listOf("begin", "voiceOpen", "voice", "frame", "voice", "voiceClose", "end"),
            packets.map { it.getString("op") })
        assertEquals(1, packets[3].getInt("seq"))
        assertEquals(2, packets[4].getInt("n"))
        assertEquals(packets[1].getString("stream"), packets[5].getString("stream"))
        assertTrue(runCatching { link.streamVoice { fail() } }.isFailure)
    }

    @Test fun delayedReceiptsDoNotBlockLiveVoiceOrCreateAnUnboundedQueue() = runBlocking {
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        var sent = 0
        var stopped = 0
        val link = SkydiveLink(encode = { String(it) }) { packet ->
            when (packet.getString("op")) {
                "begin" -> JSONObject().put("state","sharing").put("lease","test").put("voice","ready")
                    .put("frame","1").put("allowed",JSONArray())
                "voice" -> { sent++; gate.await(); packet }
                "voiceClose" -> { stopped++; packet }
                else -> packet
            }
        }
        link.next()
        val err = runCatching { link.streamVoice { send -> repeat(97) { send("synthetic".toByteArray()) } } }.exceptionOrNull()
        assertEquals(96, sent)
        assertTrue(err?.message.orEmpty().contains("网络延迟"))
        assertEquals(1, stopped)
        gate.complete(Unit)
        link.close()
    }

    @Test fun missingReceiptNeedsALaterConfirmedWriteOnThisStream() = runBlocking {
        suspend fun probe(count: Int, wrongStream: Boolean = false): Throwable? {
            val link = SkydiveLink(encode = { String(it) }) { packet ->
                when (packet.getString("op")) {
                    "begin" -> JSONObject().put("state","sharing").put("lease","test").put("voice","ready")
                        .put("frame","1").put("allowed",JSONArray())
                    "voice" -> if (packet.getInt("n") == 1) kotlinx.coroutines.awaitCancellation()
                        else if (wrongStream) packet.put("stream", "other") else packet
                    else -> packet
                }
            }
            link.next()
            return runCatching { link.streamVoice { send -> repeat(count) { send("fixture".toByteArray()) } } }.exceptionOrNull()
        }
        assertNull(probe(3))
        assertNotNull(probe(1))
        assertNotNull(probe(2, wrongStream = true))
    }

    @Test fun onlyLiveMatchingResponsesKeepTheConnectionAlive() = runBlocking {
        var clock = 1L
        var heartbeat = clock
        var count = 0
        val sky = AccountSkydive { heartbeat = clock; count++ }
        var owner = true
        var refusal = false
        var late: () -> Unit = {}
        val link = sky.link("pc", "phone", { owner }) { request ->
            val args = request.getJSONObject("args")
            val frame = JSONObject().put("sourceDeviceId", "pc").put("targetDeviceId", "phone")
            val result = readyReply().put("frame", "preview-$clock")
            val payload = JSONObject().put("requestId", request.getString("requestId")).put("ok", true)
                .put("sessionId", args.getString("sessionId")).put("result", result)
            fun deliver() { sky.receive(frame, payload) { _, _, _ -> error("no image") } }
            frame.put("sequence", 42)
            payload.put("ok", false)
            deliver()
            frame.put("sequence", 0).put("threadId", "unrelated")
            deliver()
            frame.remove("threadId")
            payload.put("ok", true)
            if (refusal) sky.disconnect(IllegalStateException("只读"))
            deliver()
            late = { deliver() }
        }
        // Sixty seconds without a separate presence packet. The ordinary
        // connector watchdog would otherwise expire at thirty seconds.
        repeat(15) {
            clock += 4000
            val view = link.next()
            assertEquals("preview-$clock", view.getString("frame"))
            assertEquals(clock, heartbeat)
            assertEquals(it + 1, count)
        }
        clock += 1000
        late()
        assertEquals(15, count)
        refusal = true
        assertEquals("只读", runCatching { link.next() }.exceptionOrNull()?.message)
        assertEquals(15, count)
        owner = false
        link.close()
    }

    @Test fun missingFrameAttachmentReadsTheResultOnceWithoutResendingACommandOrStop() = runBlocking {
        for (op in listOf("freefall", "freefallStop", "frame")) {
            val calls = mutableListOf<JSONObject>()
            val receipt = if (op == "freefall") "freefallStarted" else "freefallStopped"
            val link = SkydiveLink { request ->
                calls.add(request)
                when (calls.size) {
                    1 -> readyReply().put("pollRecovery", 1).put("freefallReceipts", 1).put("freefallReceiptFrame", 1)
                        .put("allowed", JSONArray().put(op)).put("freefall", JSONObject().put("token", "target"))
                    2 -> readyReply().put("frame", "lost").put("binaryJpeg", true).also {
                        if (op != "frame") it.put("receipt", receipt)
                        unpackSkyImage(it, JSONObject()) { _, _, _ -> error("nothing to decode") }
                    }
                    3 -> readyReply().put("frame", "fresh").put("binaryJpeg", true).put("jpegBytes", byteArrayOf(2)).also {
                        if (op == "frame") it.put("refreshedAfter", "one")
                        else it.put("receipt", receipt).put("receiptFor", 1).put("receiptFrame", "one")
                    }
                    else -> error("unexpected retry")
                }
            }
            link.next()
            val action = if (op == "frame") null else SkyAction(op, "one", if (op == "freefall") "next" else "", "target")
            val fresh = link.next(action)
            assertEquals("fresh", fresh.getString("frame"))
            assertEquals(listOf("begin", op, "frame"), calls.map { it.getString("op") })
            assertFalse(calls.last().has("freefallToken") || calls.last().has("text"))
            if (op != "frame") assertEquals(receipt, fresh.getString("receipt"))
        }
    }

    @Test fun lostConnectionAfterDispatchNeverConfirmsOrReplaysFreefall() = runBlocking {
        for (op in listOf("freefall", "freefallStop")) {
            for (fault in listOf("offline", "cancelledSocket", "wrongLease", "changedAfterSend", "pcError")) {
                val account = AccountSkydive()
                val sent = mutableListOf<String>()
                var selected = true
                val link = account.link("pc", "phone", { true }, selected = { selected }) { request ->
                    val args = request.getJSONObject("args")
                    val action = args.getString("op")
                    sent += action
                    val result = readyReply().put("allowed", JSONArray().put(op))
                        .put("freefall", JSONObject().put("token", "button"))
                    if (action == op) {
                        result.put("frame", "next").put("receipt", if (op == "freefall") "freefallStarted" else "freefallStopped")
                        when (fault) {
                            "offline" -> account.disconnect(java.io.IOException("broken pipe"))
                            "cancelledSocket" -> account.disconnect(kotlinx.coroutines.CancellationException("socket gone"))
                            "wrongLease" -> result.put("lease", "other")
                            "changedAfterSend" -> selected = false
                        }
                    }
                    // A late reply after disconnect is stale, even if it looks successful.
                    val reply = JSONObject().put("requestId", request.getString("requestId")).put("ok", true)
                        .put("sessionId", args.getString("sessionId")).put("result", result)
                    if (action == op && fault == "pcError") {
                        reply.remove("result")
                        reply.put("ok", false).put("error", "画面已过期，未执行操作")
                    }
                    account.receive(JSONObject().put("sourceDeviceId", "pc").put("targetDeviceId", "phone"), reply) { _, _, _ -> error("image") }
                }
                link.next()
                val failure = runCatching { link.next(SkyAction(op, "one", "翻一页", "button")) }.exceptionOrNull()
                assertTrue("$op: $fault", failure is SkyActionNotice)
                val notice = failure?.message.orEmpty()
                assertTrue(notice, "未自动重发" in notice && "已接收" !in notice)
                if (fault == "pcError") assertTrue(notice, "画面已过期，未执行操作" in notice)
                else {
                    assertTrue(notice, "未能确认" in notice)
                    assertEquals(op == "freefallStop", "停止请求" in notice)
                }
                link.close()
                assertEquals(listOf("begin", op, "end"), sent)
            }
        }
    }

    @Test fun incompleteActionReplyDoesNotAuthorizeAnotherLeaseOrAnUnboundedRead() = runBlocking {
        for (fault in listOf("legacy", "other", "twoLosses", "wrongReceipt", "transport", "denied")) {
            val ops = mutableListOf<String>()
            val link = SkydiveLink { packet ->
                ops.add(packet.getString("op"))
                when (ops.size) {
                    1 -> readyReply().put("freefallReceipts", if (fault == "legacy") 0 else 1)
                        .put("allowed", JSONArray().put("freefall")).put("freefall", JSONObject().put("token", "target"))
                    2 -> {
                        if (fault == "transport") throw java.io.IOException("offline")
                        if (fault == "denied") error("denied")
                        val reply = readyReply().put("receipt", "freefallStarted").put("binaryJpeg", true).put("frame", "lost")
                        if (fault == "other") reply.put("lease", "other")
                        unpackSkyImage(reply, JSONObject()) { _, _, _ -> error("nothing to decode") }
                        reply
                    }
                    3 -> readyReply().put("frame", "fresh").put("binaryJpeg", true).put("receiptFor", 1)
                        .put("receipt", "freefallFailed").also {
                            if (fault == "twoLosses") unpackSkyImage(it, JSONObject()) { _, _, _ -> error("nothing to decode") }
                            else it.put("jpegBytes", byteArrayOf(9))
                        }
                    else -> error("unexpected retry")
                }
            }
            link.next()
            val error = runCatching { link.next(SkyAction("freefall", "one", "next", "target")) }.exceptionOrNull()
            assertNotNull(fault, error)
            val recheck = fault == "twoLosses" || fault == "wrongReceipt"
            assertEquals(if (recheck) listOf("begin", "freefall", "frame") else listOf("begin", "freefall"), ops)
            assertEquals(fault, recheck || fault == "legacy", error!!.message.orEmpty().contains("避免重复操作"))
        }
    }

    @Test fun missingContinuationImageReplacesOnceButNeverRetriesInvalidDataOrAnotherLease() = runBlocking {
        for (fault in listOf("missing", "wrongLease", "wrongFrame", "wrongIndex", "badBlob", "cancelled")) {
            val calls = mutableListOf<JSONObject>()
            val link = SkydiveLink { packet ->
                calls.add(packet)
                when (packet.getString("op")) {
                    "begin" -> readyReply().put("parts", 2).put("replaceable", 1).put("binaryJpeg", true)
                        .put("jpegBytes", ByteArray(270000))
                    "piece" -> readyReply().put("binaryJpeg", true).put("piece", 1).also {
                        if (fault == "wrongLease") it.put("lease", "other")
                        if (fault == "wrongFrame") it.put("frame", "late")
                        if (fault == "wrongIndex") it.put("piece", 2)
                        val frame = JSONObject().put("id", "id").put("blobNonce", "nonce")
                        if (fault == "badBlob" || fault == "cancelled") frame.put("blob", "bytes")
                        unpackSkyImage(it, frame) { _, _, _ ->
                            if (fault == "cancelled") throw kotlinx.coroutines.CancellationException()
                            error("invalid attachment")
                        }
                    }
                    "frame" -> readyReply().put("frame", "new").put("binaryJpeg", true)
                        .put("jpegBytes", byteArrayOf(8)).put("replacedFrame", "one")
                    else -> error("unexpected retry")
                }
            }
            val result = runCatching { link.next(quality = SkyQuality.Uhd) }
            assertEquals(fault, fault == "missing", result.isSuccess)
            assertEquals(if (fault == "missing") 3 else 2, calls.size)
            if (fault == "missing") assertEquals("new", result.getOrThrow().getString("frame"))
        }
    }

    @Test fun duplicateAndDisconnectedRepliesCannotDecodeAnOldDesktopFrameAgain() = runBlocking {
        for (disconnect in listOf(false, true)) {
            var beats = 0
            var decoded = 0
            val sky = AccountSkydive { beats++ }
            val link = sky.link("pc", "phone", { true }) { request ->
                val args = request.getJSONObject("args")
                val frame = JSONObject().put("sourceDeviceId", "pc").put("targetDeviceId", "phone")
                    .put("id", "id").put("blobNonce", "nonce").put("blob", "blob")
                fun deliver() {
                    val payload = JSONObject().put("requestId", request.getString("requestId")).put("ok", true)
                        .put("sessionId", args.getString("sessionId"))
                        .put("result", readyReply().put("binaryJpeg", true))
                    sky.receive(frame, payload) { _, _, _ -> decoded++; byteArrayOf(1) }
                }
                // The reader is still inside send and has not removed its pending entry.
                if (disconnect) sky.disconnect(java.io.IOException("offline")) else deliver()
                deliver()
            }
            val result = runCatching { link.next() }
            assertEquals(!disconnect, result.isSuccess)
            assertEquals(if (disconnect) 0 else 1, decoded)
            assertEquals(if (disconnect) 0 else 1, beats)
        }
    }

    @Test fun closedAccountShareIgnoresLateFramesWhileAnotherShareIsLive() = runBlocking {
        var heartbeats = 0
        var decoded = 0
        val sky = AccountSkydive { heartbeats++ }
        fun deliver(request: JSONObject, result: JSONObject) {
            val args = request.getJSONObject("args")
            val frame = JSONObject().put("sourceDeviceId", "pc").put("targetDeviceId", "phone")
                .put("id", "id").put("blobNonce", "nonce").put("blob", "blob")
            val payload = JSONObject().put("requestId", request.getString("requestId")).put("ok", true)
                .put("sessionId", args.getString("sessionId")).put("result", result)
            sky.receive(frame, payload) { _, _, _ -> decoded++; byteArrayOf(1) }
        }
        fun open(waiting: CompletableDeferred<JSONObject>) = sky.link("pc", "phone", { true }) { request ->
            when (request.getJSONObject("args").getString("op")) {
                "begin" -> deliver(request, readyReply())
                "frame" -> waiting.complete(request)
                "end" -> deliver(request, JSONObject().put("state", "closed"))
            }
        }
        val first = CompletableDeferred<JSONObject>()
        val second = CompletableDeferred<JSONObject>()
        val old = open(first)
        val current = open(second)
        old.next()
        current.next()
        val late = async { runCatching { old.next() } }
        val live = async { current.next() }
        withTimeout(3000) { first.await(); second.await() }
        old.close()
        val before = heartbeats
        deliver(first.await(), readyReply().put("frame", "late").put("binaryJpeg", true))
        deliver(second.await(), readyReply().put("frame", "live"))
        assertEquals("live", live.await().getString("frame"))
        assertTrue("closed link returned a late frame", late.await().isFailure)
        assertEquals(0, decoded)
        assertEquals(before + 1, heartbeats)
        current.close()
    }

    @Test fun directReplyDecodesOnlyTheLiveMatchingImage() = runBlocking {
        val waiting = CompletableDeferred<JSONObject>()
        val rejected = CompletableDeferred<JSONObject>()
        val reads = mapOf("live" to waiting, "rejected" to rejected)
        var decoded = 0
        fun deliver(id: String, valid: Boolean, ok: Boolean = true) {
            val value = JSONObject().put("requestId", id).put("ok", ok)
                .put("result", JSONObject().put("binaryJpeg", true))
            val frame = JSONObject()
            if (valid) frame.put("blob", "image").put("id", id).put("blobNonce", "nonce")
            completeDirectReply(reads, value, frame, "读取失败") { _, _, _ -> decoded++; byteArrayOf(3) }
        }
        // Expired and failed requests have no blob. They must not tear down
        // another pending read or turn a duplicate into a transport failure.
        deliver("expired", false)
        deliver("rejected", false, ok = false)
        assertEquals("读取失败", runCatching { rejected.await() }.exceptionOrNull()?.message)
        assertTrue(waiting.isActive)
        deliver("live", true)
        deliver("live", false)
        assertArrayEquals(byteArrayOf(3), waiting.await().get("jpegBytes") as ByteArray)
        assertEquals(1, decoded)
    }

    @Test fun closedDirectLinkDiscardsLateReplyAndFinalImagePiece() = runBlocking {
        for (split in listOf(false, true)) {
            val waiting = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            val link = SkydiveLink { request ->
                when (request.getString("op")) {
                    "begin" -> readyReply()
                    "end" -> JSONObject()
                    "frame" -> if (split) readyReply().put("frame", "two").put("parts", 2)
                        .put("binaryJpeg", true).put("jpegBytes", ByteArray(270000))
                    else {
                        waiting.complete(Unit)
                        release.await()
                        readyReply().put("frame", "two")
                    }
                    "piece" -> {
                        waiting.complete(Unit)
                        release.await()
                        readyReply().put("frame", "two").put("piece", 1)
                            .put("binaryJpeg", true).put("jpegBytes", byteArrayOf(1))
                    }
                    else -> error("unexpected request")
                }
            }
            link.next()
            val frame = async { runCatching { link.next(quality = SkyQuality.Uhd) } }
            withTimeout(3000) { waiting.await() }
            link.close()
            release.complete(Unit)
            assertTrue("closed link returned a late image, split=$split", frame.await().isFailure)
        }
    }

    @Test fun switchingComputersOnlyClosesTheOriginalShare() = runBlocking {
        for (bound in listOf(true, false)) {
            var heartbeats = 0
            val sky = AccountSkydive { heartbeats++ }
            val packets = mutableListOf<JSONObject>()
            var selected = true
            var sameSocket = true
            val link = sky.link("old-pc", "phone", { sameSocket }, selected = { selected }) { request ->
                val args = request.getJSONObject("args")
                packets.add(args)
                val reply = JSONObject().put("requestId", request.getString("requestId")).put("ok", true)
                    .put("sessionId", args.getString("sessionId"))
                    .put("result", if (args.getString("op") == "end") JSONObject().put("state", "closed")
                        else readyReply().put("lease", "original").put("allowed", JSONArray().put("freefall"))
                            .put("freefall", JSONObject().put("token", "original-target")))
                sky.receive(JSONObject().put("sourceDeviceId", "old-pc").put("targetDeviceId", "phone"), reply) { _, _, _ -> error("image") }
            }
            link.next()
            sameSocket = bound
            selected = false
            val oldAction = SkyAction("freefall", "one", "不要发送", "original-target")
            assertEquals("电脑连接已切换，请重新申请共享", runCatching { link.next(oldAction) }.exceptionOrNull()?.message)
            assertTrue(runCatching { link.next() }.isFailure)
            link.close()
            link.close()
            assertEquals("old end must not extend another PC's heartbeat", 1, heartbeats)
            assertEquals(if (bound) listOf("begin", "end") else listOf("begin"), packets.map { it.getString("op") })
            assertTrue(packets.all { it.getString("pcId") == "old-pc" })
            if (bound) {
                assertEquals("original", packets.last().getString("lease"))
                assertEquals(packets.first().getString("sessionId"), packets.last().getString("sessionId"))
            }
        }
    }

    @Test fun switchingDuringAnOpeningCancelsOnlyOnTheOriginalSocket() = runBlocking {
        for (bound in listOf(true, false)) {
            val sky = AccountSkydive()
            val ops = mutableListOf<String>()
            var selected = true
            var sameSocket = true
            val link = sky.link("old-pc", "phone", { sameSocket }, selected = { selected }) { request ->
                ops.add(request.getJSONObject("args").getString("op"))
                selected = false
                sameSocket = bound
                sky.disconnect(java.io.IOException("no reply"))
            }
            assertTrue(runCatching { link.next() }.isFailure)
            link.close()
            assertEquals(if (bound) listOf("begin", "cancel") else listOf("begin"), ops)
        }
    }

    @Test fun accountOnlyAcceptsBoundComputerPhoneAndSession() = runBlocking {
        val sky = AccountSkydive()
        val ops = mutableListOf<String>()
        val link = sky.link("windows", "phone", { true }) { request ->
            val args = request.getJSONObject("args")
            assertEquals("skydive.preview", request.getString("action"))
            assertEquals("phone", args.getString("phoneId"))
            assertEquals("windows", args.getString("pcId"))
            val op = args.getString("op")
            ops.add(op)
            val frame = JSONObject().put("sourceDeviceId", "wrong").put("targetDeviceId", "phone")
            val payload = JSONObject().put("requestId", request.getString("requestId")).put("ok", true)
                .put("sessionId", args.getString("sessionId"))
            fun deliver() = sky.receive(frame, payload) { _, _, _ -> byteArrayOf(4, 5) }
            assertTrue(deliver())
            frame.put("sourceDeviceId", "windows").put("targetDeviceId", "wrong")
            assertTrue(deliver())
            frame.put("targetDeviceId", "phone")
            payload.put("sessionId", "other")
            assertTrue(deliver())
            val result = JSONObject().put("lease", "lease")
            if (op == "begin") result.put("state", "pending").put("code", "123456")
            if (op == "frame") {
                frame.put("id", "1").put("blobNonce", "n").put("blob", "encrypted")
                result.put("state", "sharing").put("allowed", JSONArray()).put("frame", "img").put("binaryJpeg", true)
            }
            payload.put("sessionId", args.getString("sessionId")).put("result", result)
            assertTrue(deliver())
        }
        assertEquals("pending", link.next().getString("state"))
        assertArrayEquals(byteArrayOf(4, 5), link.next().get("jpegBytes") as ByteArray)
        link.close()
        assertEquals(listOf("begin", "frame", "end"), ops)
        assertFalse(sky.receive(JSONObject(), JSONObject().put("requestId", "normal")) { _, _, _ -> error("not sky") })
    }

    @Test fun accountClosesLostOpeningAndNeverSendsOnAnotherSocket() = runBlocking {
        val sky = AccountSkydive()
        val ops = mutableListOf<String>()
        val link = sky.link("pc", "phone", { true }) { request ->
            ops.add(request.getJSONObject("args").getString("op"))
            sky.disconnect(java.io.IOException("disconnected"))
        }
        assertTrue(runCatching { link.next() }.isFailure)
        link.close()
        link.close()
        assertEquals(listOf("begin", "cancel"), ops)
        var sends = 0
        val other = sky.link("pc", "phone", { false }) { sends++ }
        assertTrue(runCatching { other.next() }.isFailure)
        other.close()
        assertEquals(0, sends)
    }

    @Test fun temporaryPreviewNeedsExplicitSupportAndLocalCandidates() {
        val offer = JSONObject().put("pcId", "test").put("sdp", "a=candidate:1 typ host")
        assertTrue(runCatching { checkSkyOffer(offer) }.isFailure)
        assertTrue(runCatching { checkSkyOffer(offer.put("skyPreview", "true")) }.isFailure)
        checkSkyOffer(offer.put("skyPreview", true))
        assertTrue(runCatching { checkSkyOffer(offer.put("stun", true)) }.isFailure)
        assertTrue(runCatching { checkSkyOffer(offer.put("stun", false).put("sdp", "a=candidate:1 typ srflx")) }.isFailure)
    }

    @Test fun transientPeerReleasedEvenBeforeConsentAndOnlyOnce() = runBlocking {
        var releases = 0
        val link = SkydiveLink(release = { releases++ }) { error("handshake failed") }
        assertTrue(runCatching { link.next() }.isFailure)
        link.close()
        link.close()
        assertEquals(1, releases)
    }

    @Test fun temporaryPreviewClosesTransportAfterAttemptingEnd() = runBlocking {
        val ops = mutableListOf<String>()
        val link = SkydiveLink(release = { ops.add("release") }) {
            ops.add(it.getString("op"))
            if (it.getString("op") == "end") error("peer disconnected")
            JSONObject().put("state","pending").put("lease","temp").put("code","012345")
        }
        link.next()
        link.close()
        assertEquals(listOf("begin", "end", "release"), ops)
    }

    @Test fun unpackPreviewWithOnlyItsOwnKeyAndSizeLimit() {
        val result = JSONObject().put("binaryJpeg", true)
        val frame = JSONObject().put("id", "id").put("blobNonce", "n").put("blob", "sealed")
        unpackSkyImage(result, frame) { id, nonce, blob ->
            assertEquals("id:n:sealed", "$id:$nonce:$blob")
            byteArrayOf(1, 2, 3)
        }
        assertArrayEquals(byteArrayOf(1, 2, 3), result.get("jpegBytes") as ByteArray)
        frame.put("blob", "x".repeat(360033))
        var called = false
        assertTrue(runCatching { unpackSkyImage(result, frame) { _, _, _ -> called = true; byteArrayOf() } }.isFailure)
        assertFalse(called)
    }

    @Test fun topDockedPanelMapsToPreviewWithoutLosingEdgePixels() {
        val box = JSONObject().put("screenWidth", 1920).put("screenHeight", 1080)
            .put("x", 817).put("y", 0).put("w", 286).put("h", 77)
        assertEquals(SkyPanel(544, 0, 192, 52), SkyPanel.parse(box, 1280, 720))
        assertNull(SkyPanel.parse(box.put("y", -5), 1280, 720))
        assertNull(SkyPanel.parse(box.put("y", 0).put("x", 1919), 1280, 720))
        assertNull(SkyPanel.parse(box.put("w", Int.MAX_VALUE), 1280, 720))
    }

    @Test fun deltaMustMatchTheLastAcknowledgedFrame() = runBlocking {
        var id = 0
        val link = SkydiveLink { packet ->
            id++
            if (id == 1) assertEquals(2, packet.getInt("preview"))
            else assertEquals((id - 1).toString(), packet.getString("base"))
            JSONObject().put("lease", "lease").put("state", "sharing").put("allowed", JSONArray())
                .put("frame", id.toString()).apply {
                    if (id > 1) put("base", "1").put("patch", JSONObject())
                }
        }
        link.next()
        link.next()
        assertTrue(runCatching { link.next() }.isFailure)
    }

    @Test fun sameSessionClickSurvivesFrameRefreshButDoesNotChangeNativeTargets() {
        val buttons = setOf("draft", "open", "fill", "submit", "stop")
        for (op in buttons) {
            val click = SkyAction(op, "old", "继续", "window")
            assertEquals("new", click.onFrame("new", buttons, "window")?.frame)
            assertNull(click.onFrame("new", emptySet(), "window"))
            if (op == "open" || op == "draft") assertNotNull(click.onFrame("new", buttons, "other"))
            else {
                assertNull(click.onFrame("new", buttons, "other"))
                assertNull(click.copy(target = "").onFrame("new", buttons, ""))
            }
        }
    }

    @Test fun unknownControlsAndOldFramesNeverGoOverTheWire() = runBlocking {
        val requests = mutableListOf<JSONObject>()
        val link = SkydiveLink {
            requests += it
            JSONObject().put("lease", "test").put("state", "sharing").put("frame", requests.size.toString())
                .put("allowed", JSONArray().put("draft"))
        }
        link.next()
        link.next()
        assertTrue(runCatching { link.next(SkyAction("draft", "1")) }.isFailure)
        assertTrue(runCatching { link.next(SkyAction("submit", "2")) }.isFailure)
        link.next(SkyAction("draft", "2", "查看表格"))
        link.close()
        link.close()
        assertTrue(runCatching { link.next() }.isFailure)
        assertEquals(listOf("begin", "frame", "draft", "end"), requests.map { it.getString("op") })
        assertEquals(2, requests[2].getInt("seq"))
        assertEquals("查看表格", requests[2].getString("text"))
    }

    @Test fun switchedLeaseFailsClosed() = runBlocking {
        var id = 0
        val link = SkydiveLink {
            JSONObject().put("lease", (++id).toString()).put("state", "pending").put("code", "123456")
        }
        link.next()
        assertTrue(runCatching { link.next() }.isFailure)
    }
}
