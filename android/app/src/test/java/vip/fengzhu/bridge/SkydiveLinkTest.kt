package vip.fengzhu.bridge

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SkydiveLinkTest {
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
