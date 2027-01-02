package vip.fengzhu.bridge

import android.util.Base64
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.*
import org.json.JSONObject

// ADB command-line probe. Synthetic input only. No app, account or device permissions.
// Serialize stdio, but let frame polls continue while a direct reply is missing.
fun main(args: Array<String>) = runBlocking {
    val lateDirect = args.single() == "late-direct"
    val mode = if (lateDirect) "speech" else args.single()
    val screen = mode.startsWith("screen-")
    var selected = true
    val useSpeech = mode == "speech" || mode == "native"
    val saturate = mode == "backlog-full"
    val backlog = mode == "backlog" || saturate
    val typed = mode in setOf("lost-upload", "typed", "lost-command", "lost-reply")
    val input = System.`in`.bufferedReader()
    val firstStarted = CompletableDeferred<Unit>()
    val secondDropped = CompletableDeferred<Unit>()
    val framePending = CompletableDeferred<Unit>()
    val cancelInEncoder = AtomicReference<Job?>()
    fun exchange(request: JSONObject): JSONObject? {
        val response = synchronized(input) {
            println(request)
            JSONObject(checkNotNull(input.readLine()))
        }
        val packet = request.optJSONObject("args") ?: request
        check(!response.has("failed")) { "Connector refused " + packet.getString("op") }
        if (!response.optBoolean("pending")) return response
        if (mode == "pause" && packet.getString("op") == "frame") framePending.complete(Unit)
        else if (packet.optLong("n") == 2L) secondDropped.complete(Unit) else firstStarted.complete(Unit)
        return null // Intentionally lost. Leave the original waiter open until cancellation.
    }
    val account = AccountSkydive()
    fun newLink(): SkydiveLink = if (mode == "encode") {
        // Only this case needs to intercept the encoder itself.
        SkydiveLink(encode = {
            cancelInEncoder.getAndSet(null)?.cancel()
            Base64.encodeToString(it, Base64.NO_WRAP)
        }) { exchange(it) ?: awaitCancellation() }
    } else {
        account.link("test-pc", "test-phone", { true }, { selected }) { request ->
            val payload = exchange(request) ?: return@link
            if (mode == "result-disconnect" && request.getJSONObject("args").getString("op") == "freefall") {
                check(payload.getJSONObject("result").getString("receipt") == "freefallStarted")
                account.disconnect(java.io.IOException("broken pipe"))
                return@link
            }
            if (mode == "screen-switch" && request.getJSONObject("args").getString("op") == "piece")
                selected = false
            val frame = JSONObject().put("sequence", 0).put("sourceDeviceId", "test-pc")
                .put("targetDeviceId", "test-phone")
            if (lateDirect && request.getJSONObject("args").getString("op") == "freefallDictateRead") {
                check(payload.getString("requestId") != request.getString("requestId"))
                launch {
                    delay(125)
                    check(account.receive(frame, payload) { _, _, _ -> error("unexpected blob") })
                }
                throw java.io.IOException("text-only lookup dropped")
            }
            // The fixture passes only the fixed test image over ADB. It has
            // no real envelope keys, so use a decoder restricted to those bytes.
            if (payload.has("testBlob")) {
                frame.put("id", "fixture").put("blobNonce", "test").put("blob", payload.remove("testBlob"))
            }
            check(account.receive(frame, payload) { id, nonce, blob ->
                check(id == "fixture" && nonce == "test")
                check(blob == "ZmFrZQ==" || (screen && blob.length == 360000 && blob.all { it == 'A' }))
                Base64.decode(blob, Base64.NO_WRAP)
            })
            if (frame.has("blob")) {
                val image = payload.getJSONObject("result").get("jpegBytes") as ByteArray
                check(image.contentEquals("fake".toByteArray()) || (screen && image.size == 270000))
            }
        }
    }
    val link = newLink()
    if (mode.startsWith("reopen-")) {
        check(link.next().getString("state") == "sharing")
        if (mode == "reopen-partial") delay(1750)
        if (mode == "reopen-ready") delay(3250)
        link.close()
        val next = newLink()
        try {
            val pending = async { runCatching { next.next() } }
            delay(150)
            when (mode) {
                "reopen-cancel" -> next.close()
                "reopen-switch" -> selected = false
                "reopen-offline" -> account.disconnect(java.io.IOException("offline"))
            }
            val result = withTimeout(if (mode == "reopen-cancel") 1000L else 4500L) { pending.await() }
            when (mode) {
                "reopen-cancel" -> check(result.isFailure)
                "reopen-switch", "reopen-offline" -> check(result.exceptionOrNull() is SkyActionNotice)
                else -> check(result.getOrThrow().getString("state") == "sharing")
            }
        } finally { next.close() }
        println("ok")
        return@runBlocking
    }
    if (mode == "stop" || mode == "stop-disconnect") {
        fun target(frame: JSONObject, state: String): FreefallTarget {
            val target = requireNotNull(FreefallTarget.parse(frame.getJSONObject("freefall")))
            check(target.state == state && target.preview)
            val list = frame.getJSONArray("allowed")
            val buttons = (0 until list.length()).map { list.getString(it) }
            check(("freefall" in buttons) == !target.running)
            check(("freefallStop" in buttons) == target.canStop)
            check(!target.running || !target.whisper)
            return target
        }
        try {
            val start = link.next()
            val idle = target(start, "idle")
            val running = link.next(SkyAction("freefall", start.getString("frame"), "翻一页", idle.token))
            val task = target(running, "running")
            val first = link.next(SkyAction("freefallStop", running.getString("frame"), target = task.token))
            check(!target(first, "stopping").canStop)
            if (mode == "stop-disconnect") {
                link.close()
                val next = newLink()
                try {
                    var current = next.next()
                    val waiting = target(current, "waitingClient")
                    check(!waiting.canStop && waiting.commandRef == null && waiting.draftOwner != task.draftOwner)
                    withTimeout(8500) {
                        while (current.getJSONObject("freefall").getString("state") == "waitingClient") {
                            check(!target(current, "waitingClient").whisper)
                            delay(150)
                            current = next.next()
                        }
                    }
                    val ready = target(current, "idle")
                    check(ready.whisper && ready.draftOwner == waiting.draftOwner && ready.token != task.token)
                } finally { next.close() }
                println("ok")
                return@runBlocking
            }
            var poll = link.next()
            withTimeout(10000) {
                while (poll.getJSONObject("freefall").getString("state") == "stopping") {
                    check(!target(poll, "stopping").canStop)
                    delay(200)
                    poll = link.next()
                }
            }
            val retry = target(poll, "stopFailed")
            check(retry.canStop && retry.token != task.token)
            val second = link.next(SkyAction("freefallStop", poll.getString("frame"), target = retry.token))
            check(!target(second, "stopping").canStop)
            check(!target(link.next(), "stopped").running)
        } finally { link.close() }
        println("ok")
        return@runBlocking
    }
    if (mode.startsWith("result-")) {
        fun target(frame: JSONObject) = requireNotNull(FreefallTarget.parse(frame.getJSONObject("freefall")))
        try {
            val frame = link.next()
            val start = target(frame)
            check(start.preview && !start.whisper && !start.mac)
            val action = SkyAction("freefall", frame.getString("frame"), "Test KHLINK SAMPLE", start.token)
            if (mode == "result-disconnect") {
                val failure = runCatching { link.next(action) }.exceptionOrNull()
                check(failure is SkyActionNotice && failure.cause is java.io.IOException)
                check(failure.message.orEmpty().contains("未自动重发"))
                println("ok")
                return@runBlocking
            }
            val receipt = link.next(action)
            check(receipt.getString("receipt") == "freefallStarted")
            withTimeout(12000) {
                var result = target(receipt)
                while (result.running) {
                    delay(100)
                    result = target(link.next())
                }
                val reason = when (mode) {
                    "result-limit" -> "turnLimit"
                    "result-repeat" -> "repeatInput"
                    "result-stuck" -> "stuck"
                    else -> ""
                }
                check(result.state == (if (reason.isEmpty()) "planned" else "failed"))
                check(result.reason == reason)
                check(result.lastReply == if (mode == "result-question") "下一步往哪里滚动？" else null)
                check(result.preview && result.status.contains("演练") && result.status.contains("没有点击或输入"))
                check(!result.status.contains("可能已") && !result.confirmation.contains("避免重复执行"))
            }
        } finally { link.close() }
        println("ok")
        return@runBlocking
    }
    if (mode.startsWith("switch-")) {
        fun buttons(frame: JSONObject): Set<String> = frame.getJSONArray("allowed").let { list ->
            (0 until list.length()).map { list.getString(it) }.toSet()
        }
        try {
            check(link.next().getString("state") == "pending")
            val start = link.next(listenOnConnect = true)
            val tap = cancelListenOnFreefallSwitch(start.getString("frame"), start.getString("voice"), buttons(start))
            check((tap != null) == (mode != "switch-ready"))
            val newer = link.next()
            val action = tap?.onFrame(newer.getString("frame"), buttons(newer), "")
            check((action != null) == (mode == "switch-pending"))
            val result = link.next(action)
            check((result.optString("receipt") == "cancelled") == (action != null))
            check("freefall" in buttons(result) && "cancelListen" !in buttons(result))
        } finally { link.close() }
        println("ok")
        return@runBlocking
    }
    if (mode.startsWith("launch-")) {
        val launch = SkyLaunch(viaAccount = true, mac = false, startFreefall = mode == "launch-freefall",
            listenOnConnect = mode != "launch-quiet")
        try {
            for (state in listOf("pending", "pending", "sharing", "sharing")) {
                check(link.next(listenOnConnect = launch.autoListen).getString("state") == state)
            }
        } finally { link.close() }
        println("ok")
        return@runBlocking
    }
    if (screen) {
        try {
            val first = link.next()
            val quality = if (mode == "screen-request") SkyQuality.Qhd else SkyQuality.Uhd
            val action = SkyAction("draft", first.getString("frame"), "向下")
            val result = runCatching { link.next(action, quality = quality) }
            if (mode == "screen-full") {
                val restored = result.getOrThrow()
                check(restored.getString("receipt") == "drafted" && !restored.has("replacedFrame"))
                val bytes = restored.get("jpegBytes") as ByteArray
                check(bytes.size == 270004 && bytes.copyOfRange(270000, bytes.size).contentEquals("fake".toByteArray()))
                check(link.next(quality = quality).getString("lease") == first.getString("lease"))
            } else if (mode == "screen-legacy-loss") {
                check(result.exceptionOrNull()?.message?.contains("画面接收超时") == true)
            } else if (mode == "screen-switch") {
                check(result.exceptionOrNull()?.message?.contains("电脑连接已切换") == true)
            } else {
                val restored = result.getOrThrow()
                check(restored.getString("receipt") == "drafted")
                check(restored.getString("replacedFrame").isNotBlank())
                check(!restored.has("parts") && restored.getJSONArray("allowed").length() == 0)
                check((restored.get("jpegBytes") as ByteArray).contentEquals("fake".toByteArray()))
                val next = link.next(quality = quality)
                check(next.getString("lease") == first.getString("lease"))
                check(next.getString("frame") != restored.getString("frame"))
            }
        } finally { link.close() }
        println("ok")
        return@runBlocking
    }
    try {
        fun readSample(): List<ByteArray> {
            val pcm = Base64.decode(input.readLine(), Base64.DEFAULT)
            val size = SkyVoicePacker.BLOCK
            check(pcm.size in 5 * size..166 * size)
            val padded = pcm.copyOf((pcm.size + size - 1) / size * size)
            return List(padded.size / size) { padded.copyOfRange(it * size, (it + 1) * size) }
        }
        val sentences = if (backlog) List(4) { readSample() } else emptyList()
        val audio = if (useSpeech) readSample() else List(12) { ByteArray(SkyVoicePacker.BLOCK) { 11 } }
        // The production codec erases each consumed PCM block. Every attempt
        // gets fresh blocks, just like separate captures on the phone.
        fun capture() = audio.map { it.copyOf() }
        val token = freefallSpeechKey(link.next().getJSONObject("freefall"))
        check(token.isNotEmpty())
        if (mode == "pause") {
            // A paused share must retire both waiters without a reply, and a
            // second cleanup (the frame loop's finally) must not end it twice.
            val speech = async { runCatching { link.dictate(token, capture()) } }
            withTimeout(5000) { firstStarted.await() }
            val frame = async { runCatching { link.next() } }
            withTimeout(5000) { framePending.await() }
            link.close()
            withTimeout(2500) {
                check(speech.await().isFailure && frame.await().isFailure)
            }
            check(runCatching { link.dictate(token, capture()) }.isFailure)
            check(runCatching { link.next() }.isFailure)
            println("ok")
            return@runBlocking
        }
        val pending = launch { link.dictate(token, capture()) }
        withTimeout(5000) { firstStarted.await() }
        pending.cancelAndJoin()
        if (mode == "lost-upload") {
            // Both cancellations and the second upload disappear in transit.
            val second = launch { link.dictate(token, capture()) }
            withTimeout(5000) { secondDropped.await() }
            second.cancelAndJoin()
        }
        if (mode == "encode") {
            // Cancel attempt 2 inside compression, after the user cancelled attempt 1.
            val cancelled = launch {
                cancelInEncoder.set(coroutineContext[Job])
                link.dictate(token, capture())
            }
            cancelled.join()
            check(cancelled.isCancelled)
        }
        val current = freefallSpeechKey(link.next().getJSONObject("freefall"))
        if (mode == "switch") {
            check(token != current && current.isNotEmpty())
            check(runCatching { link.dictate(token, capture()) }.exceptionOrNull() is IllegalStateException)
        } else check(current == token)
        var draft = ""
        if (backlog) {
            val stopped = CompletableDeferred<Unit>()
            val heard = mutableListOf<String>()
            val task = async {
                continuousDictation({ stop, send ->
                    for ((index, pcm) in sentences.withIndex()) {
                        check(!stop())
                        pcm.forEach { if (!stop()) send(it, skyVoiceLevel(it)) }
                        repeat(12) { if (!stop()) send(ByteArray(SkyVoicePacker.BLOCK), 0f) }
                        // The first real take is in flight. Hold the receipt
                        // lookup until all four utterances have been recorded.
                        if (index == 0) secondDropped.await()
                    }
                    // Four short phrases fit when the last two share a clip.
                    // Long utterances must still release a saturated recorder.
                    check(stop() == saturate)
                }, { false }, {}, { early ->
                    check(early == saturate)
                    stopped.complete(Unit)
                }, { link.dictate(current, it) }, { heard.add(it) })
            }
            withTimeout(5000) { stopped.await() }
            while (!task.isCompleted) {
                link.next()
                delay(250)
            }
            task.await()
            val expected = if (saturate) listOf("北京", "上海", "南京", "深圳")
                else listOf("北京", "上海", "南京深圳")
            val city = Regex("北京|上海|南京|深圳")
            check(heard.map { text -> city.findAll(text).joinToString("") { it.value } } == expected) {
                "Missing, repeated or out-of-order city"
            }
        } else if (mode == "silence" || mode == "silence-clicks") {
            // A blank result lost in transit must remain a gap on text-only
            // lookup, with both the current and a pre-fix desktop connector.
            val missed = mutableListOf<Int>()
            val task = async {
                continuousDictation({ _, send ->
                    repeat(2) { part ->
                        if (part == 0 && mode == "silence-clicks") {
                            // Fifteen single-sample impulses, no speech. Exercise
                            // the real phone codec and the PC's local Whisper.
                            val clicks = ByteArray(63 * SkyVoicePacker.BLOCK)
                            repeat(15) {
                                clicks[8000 * (it + 1) - 2] = -1
                                clicks[8000 * (it + 1) - 1] = 0x47
                            }
                            for (offset in clicks.indices step SkyVoicePacker.BLOCK) {
                                val block = clicks.copyOfRange(offset, offset + SkyVoicePacker.BLOCK)
                                send(block, skyVoiceLevel(block))
                            }
                        } else capture().forEach { send(it, skyVoiceLevel(it)) }
                        repeat(12) { send(ByteArray(SkyVoicePacker.BLOCK), 0f) }
                        if (part == 0) secondDropped.await()
                    }
                }, { false }, {}, {}, { link.dictate(current, it) },
                    { draft = appendSpeech(draft, it) }, { missed.add(it) })
            }
            withTimeout(5000) {
                while (!task.isCompleted) {
                    link.next()
                    delay(100)
                }
                task.await()
            }
            check(missed == listOf(1) && draft == "翻一页") { "Silence leaked into draft or lost next phrase" }
        } else if (mode == "stream") {
            continuousDictation({ _, send ->
                repeat(2) {
                    audio.forEach { send(it, skyVoiceLevel(it)) }
                    repeat(12) { send(ByteArray(SkyVoicePacker.BLOCK), 0f) }
                }
            }, { false }, {}, {}, { link.dictate(current, it) }, { draft = appendSpeech(draft, it) })
            check(draft == "向下滚动")
        } else {
            draft = when {
                typed -> "向下滚动"
                useSpeech || mode == "slow" || mode == "timeout" -> {
                    // The real dialog keeps polling during recognition. Drop
                    // just the direct reply and recover text on the same lease.
                    val task = async { runCatching { link.dictate(current, capture()) } }
                    withTimeout(5000) { secondDropped.await() }
                    while (!task.isCompleted) {
                        link.next()
                        delay(250)
                    }
                    val result = task.await()
                    if (mode == "timeout") {
                        check(result.exceptionOrNull()?.message == "电脑听写超时，请缩短录音或稍后重试")
                        check(freefallSpeechKey(link.next().getJSONObject("freefall")) == current)
                        link.dictate(current, capture()) // New explicit take on the original grant.
                    } else result.getOrThrow()
                }
                else -> link.dictate(current, capture())
            }
            if (useSpeech || typed) check(draft.contains("向下")) else check(draft == "向下")
            if (mode == "native" || typed) {
                // Explicit confirmation against the fixture only. Replay the same
                // tap after the frame changed and require rejection on the phone.
                val frame = link.next()
                val ff = frame.getJSONObject("freefall")
                check(ff.getString("mode") == "dry-run" && ff.getString("token") == current)
                val action = SkyAction("freefall", frame.getString("frame"), draft, current)
                val answer = link.next(action)
                check(runCatching { link.next(action) }.exceptionOrNull() is IllegalStateException)
                val accepted = if (mode == "lost-command") {
                    check(answer.getString("receipt") == "freefallNotReceived")
                    check(answer.getString("receiptFrame") == action.frame)
                    // Simulate a NEW explicit confirmation after reviewing the current frame.
                    val fresh = link.next()
                    check(fresh.getJSONObject("freefall").getString("token") == current)
                    link.next(SkyAction("freefall", fresh.getString("frame"), draft, current))
                } else answer
                check(accepted.getString("receipt") == "freefallStarted") { "unexpected receipt: " + accepted.optString("receipt") }
                withTimeout(10000) {
                    var result = accepted
                    while (result.getJSONObject("freefall").getString("state") == "running") {
                        delay(150)
                        result = link.next()
                    }
                    val finished = result.getJSONObject("freefall")
                    check(finished.getString("state") == "planned")
                    val expected = when (mode) {
                        "typed" -> "文字已核对"
                        "lost-reply" -> "补查成功"
                        "lost-upload" -> null // The desktop withheld reply sharing.
                        else -> "已完成演练"
                    }
                    check(finished.opt("lastReply") == expected)
                    check(finished.optBoolean("replyPreview") == (mode == "typed" || mode == "lost-reply"))
                }
            }
        }
    } finally {
        link.close()
    }
    if (mode != "encode") check(checkNotNull(link.relayedBytes()) > 0L)
    println("ok")
}
