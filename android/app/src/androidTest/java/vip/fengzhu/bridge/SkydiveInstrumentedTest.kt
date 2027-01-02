package vip.fengzhu.bridge

import android.accessibilityservice.AccessibilityServiceInfo
import android.graphics.Bitmap
import android.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.io.ByteArrayOutputStream
import org.json.JSONObject
import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.MaterialTheme
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.net.Socket

/** Explicit tests only. Never attach synthetic fixtures to the user's live account. */
@RunWith(AndroidJUnit4::class)
class SkydiveInstrumentedTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app: FengzhuApplication get() = ApplicationProvider.getApplicationContext()
    private val args = InstrumentationRegistry.getArguments()
    private val display = args.getString("displayId")?.toInt() ?: -1
    private val ui get() = inst.uiAutomation

    private fun nodes(node: AccessibilityNodeInfo): Sequence<AccessibilityNodeInfo> = sequence {
        yield(node)
        for (i in 0 until node.childCount) node.getChild(i)?.let { yieldAll(nodes(it)) }
    }

    private fun items(): Sequence<AccessibilityNodeInfo> {
        if (android.os.Build.VERSION.SDK_INT >= 33) ui.clearCache()
        return ui.windowsOnAllDisplays[display].orEmpty().mapNotNull { it.root }
            .filter { it.packageName == app.packageName }.asSequence().flatMap { nodes(it) }
    }

    private fun lookup(label: String) = items().firstOrNull { it.text?.toString() == label || it.contentDescription?.toString() == label }
    private fun waitFor(label: String, timeoutMs: Long = 14000L, condition: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + timeoutMs
        do {
            if (condition()) return
            SystemClock.sleep(100)
        } while (SystemClock.elapsedRealtime() < end)
        fail("missing $label, demo controls: " + items().mapNotNull { it.text?.toString()?.take(45) }.take(15).toList())
    }

    private fun paste(text: String) {
        // Dismissing the review dialog can temporarily remove both roots.
        // Locate the live editor first. Set text only once.
        var editor: AccessibilityNodeInfo? = null
        waitFor("enabled draft editor") {
            editor = items().firstOrNull { it.isEditable && it.isEnabled }
            editor != null
        }
        assertTrue(checkNotNull(editor).performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,
            Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }))
    }

    private fun tap(label: String) {
        // The title and the provider tab can both say "Skydive".
        var control: AccessibilityNodeInfo? = null
        waitFor(label) {
            control = items().filter { it.text?.toString() == label || it.contentDescription?.toString() == label }
                .mapNotNull { node -> generateSequence(node) { it.parent }.firstOrNull { it.isClickable && it.isEnabled } }
                .firstOrNull()
            control != null
        }
        assertTrue(label, control?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true)
    }

    private fun checkRegionDecode() {
        val prior = Bitmap.createBitmap(128, 64, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.BLUE) }.asImageBitmap()
        val jpeg = ByteArrayOutputStream().also {
            Bitmap.createBitmap(32, 16, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.RED) }
                .compress(Bitmap.CompressFormat.JPEG, 85, it)
        }.toByteArray()
        val patch = JSONObject().put("x", 96).put("y", 48).put("w", 32).put("h", 16)
        val value = JSONObject().put("patch", patch).put("binaryJpeg", true).put("jpegBytes", jpeg)
        val updated = decodeSkyScreen(value, prior).asAndroidBitmap()
        assertTrue(Color.red(updated.getPixel(127, 63)) > 240)
        assertEquals(Color.BLUE, updated.getPixel(95, 63))
        assertEquals(Color.BLUE, prior.asAndroidBitmap().getPixel(127, 63))
        patch.put("y", 0).put("h", 64).put("dy", -16)
        val up = decodeSkyScreen(value, updated.asImageBitmap()).asAndroidBitmap()
        assertTrue(Color.red(up.getPixel(110, 33)) > 240)
        assertEquals(Color.BLUE, up.getPixel(110, 31))
        patch.put("dy", 16)
        val down = decodeSkyScreen(value, up.asImageBitmap()).asAndroidBitmap()
        assertTrue(Color.red(down.getPixel(110, 0)) > 240)
        assertTrue(Color.red(down.getPixel(110, 60)) > 240)
        assertEquals(Color.BLUE, down.getPixel(110, 33))
        assertEquals(Color.BLUE, down.getPixel(95, 0))
        patch.put("dy", -8).put("edge", 4)
        val edges = decodeSkyScreen(value, prior).asAndroidBitmap()
        assertTrue(Color.red(edges.getPixel(100, 3)) > 240)
        assertEquals(Color.BLUE, edges.getPixel(100, 4))
        assertEquals(Color.BLUE, edges.getPixel(100, 51))
        assertTrue(Color.red(edges.getPixel(100, 52)) > 240)
        patch.remove("edge")
        patch.put("dy", -64)
        assertTrue(runCatching { decodeSkyScreen(value, prior) }.isFailure)
        patch.put("dy", 16)
        patch.put("x", 97)
        assertTrue(runCatching { decodeSkyScreen(value, prior) }.isFailure)
        assertTrue(runCatching { decodeSkyScreen(value, null) }.isFailure)
    }

    // Only the isolated demo package may use this loopback fixture (adb reverse).
    @Test fun freefallDryRun() {
        assumeTrue(BuildConfig.DEMO && app.packageName == "vip.fengzhu.bridge.demo" &&
            display == 0 && args.getString("freefallFixture") == "yes")
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val window = args.getString("isolatedWindow") == "yes"
        val speech = args.getString("syntheticWhisper") == "yes"
        val continuous = speech && args.getString("continuousWhisper") == "yes"
        val gap = continuous && args.getString("speechGap") == "yes"
        if (gap) assumeTrue(!window && android.os.Build.HARDWARE == "ranchu")
        val literal = args.getString("literalType") == "yes"
        val spoken = args.getString("windowsReply") == "yes"
        val loseReply = args.getString("loseFreefallReply") == "yes"
        var lateReply: JSONObject? = null
        val recovered = java.util.concurrent.atomic.AtomicInteger()
        if (spoken) assumeTrue(!window && !speech && android.os.Build.HARDWARE == "ranchu")
        if (literal) assumeTrue(window && !speech)
        if (window) assumeTrue((continuous || literal) && android.os.Build.HARDWARE == "ranchu")
        val header = if (window) "KhLinkTest2609 · 后台" else "notepad · 演练"
        val review = if (literal) "输入原文" else if (window) "核对指令" else "核对演练"
        val completed = when {
            window && args.getString("expectAcknowledgedLimit") == "yes" ->
                "部分步骤成功，模型达到轮次上限。请先核对画面，勿直接重发"
            window && args.getString("expectTurnLimit") == "yes" ->
                "模型达到轮次上限，操作可能已生效。请先核对画面，勿直接重发"
            window -> "客户端已结束，请核对电脑上的结果"
            else -> "演练结束，没有点击或输入"
        }
        val firstPhrase = if (window) Regex("点[击擊]|點擊") else Regex("向下")
        val whole = if (window) Regex("(点[击擊]|點擊).*(二十八|28)") else Regex("向下.*打[开開]")
        val second = if (continuous) java.io.File(app.getExternalFilesDir(null), "second.pcm").readBytes() else null
        val phrases = if (gap) 3 else if (continuous) 2 else 1
        val samples = if (speech) java.io.File(app.getExternalFilesDir(null), "speech.pcm").readBytes() else null
        val ready = java.util.concurrent.atomic.AtomicInteger()
        val dictated = java.util.concurrent.atomic.AtomicInteger()
        val input: DictationSource? = if (samples == null) null else { stop, push ->
            for (off in 0..(samples.size - 1920) step 1920) {
                if (stop()) break
                val block = samples.copyOfRange(off, off + 1920)
                push(block, skyVoiceLevel(block))
            }
            if (second != null && ready.get() == 1) {
                repeat(14) { push(ByteArray(1920), 0f) }
                if (gap) {
                    // Short clicks cross the level threshold without spoken words.
                    repeat(6) {
                        val click = ByteArray(1920).also { it[37] = 100 }
                        push(click, skyVoiceLevel(click))
                    }
                    repeat(12) { push(ByteArray(1920), 0f) }
                    // Let the consumer take its first clip before the third arrives.
                    while (dictated.get() == 0 && !stop()) kotlinx.coroutines.delay(20)
                }
                for (off in 0..(second.size - 1920) step 1920) {
                    if (stop()) break
                    val block = second.copyOfRange(off, off + 1920)
                    push(block, skyVoiceLevel(block))
                }
            }
            ready.incrementAndGet()
            while (!stop()) kotlinx.coroutines.delay(20)
        }
        val submitted = java.util.concurrent.atomic.AtomicInteger()
        val ended = java.util.concurrent.atomic.AtomicBoolean()
        val jpeg = ByteArrayOutputStream().use {
            val bitmap = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
            bitmap.eraseColor(Color.BLUE)
            bitmap.compress(Bitmap.CompressFormat.JPEG, 80, it)
            bitmap.recycle()
            it.toByteArray()
        }
        val channel = AccountSkydive()
        val selected = java.util.concurrent.atomic.AtomicBoolean(true)
        val link = channel.link("test-pc", "test-phone", { true }, selected = { selected.get() }) { request ->
            val packet = request.getJSONObject("args")
            val op = packet.getString("op")
            check(op in setOf("begin", "frame", "freefall", "end") || (speech && op == "freefallDictate"))
            if (op == "freefallDictate") check(dictated.incrementAndGet() <= phrases)
            if (op == "freefall") {
                val text = packet.getString("text")
                check(submitted.incrementAndGet() == 1 && when {
                    literal -> text == "type \"28\""
                    continuous -> text.contains(whole)
                    speech -> text.contains(firstPhrase)
                    spoken -> text == "滚动前先问我方向"
                    else -> text == "scroll down"
                })
            }
            val response = Socket("127.0.0.1", 38761).use { socket ->
                socket.soTimeout = if (op == "freefallDictate") 20000 else 3000
                socket.getOutputStream().bufferedWriter().apply { write(request.toString()); newLine(); flush() }
                JSONObject(socket.getInputStream().bufferedReader().readLine())
            }
            if (op == "end") ended.set(true)
            val frame = JSONObject().put("sourceDeviceId", "test-pc").put("targetDeviceId", "test-phone")
                .put("id", "fixture").put("blobNonce", "fixture").put("blob", "fixture")
            if (loseReply && op == "freefall") {
                check(response.getJSONObject("result").getString("receipt") == "freefallStarted")
                lateReply = response
            } else {
                if (packet.has("receiptFor")) {
                    check(loseReply && op == "frame" && recovered.incrementAndGet() == 1)
                    check(listOf("base", "text", "listen", "freefallToken", "clips").none { packet.has(it) })
                    check(response.getJSONObject("result").getLong("receiptFor") == packet.getLong("seq") - 1)
                    // A delayed first reply must not satisfy the new request.
                    check(channel.receive(frame, checkNotNull(lateReply)) { _, _, _ -> error("expired reply") })
                    lateReply = null
                }
                check(channel.receive(frame, response) { _, _, _ -> jpeg })
            }
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Test", false, { link }, { error("Unexpected pairing") }, {}, autoStart = true, dictationSource = input) }
                }
            }
            tap("Freefall")
            waitFor("Freefall field") { lookup(header) != null && items().any { it.isEditable } }
            if (speech) {
                tap("电脑听写")
                waitFor("first synthetic recording ready") { ready.get() == 1 }
                tap("取消听写")
                waitFor("cancellation restores field") { lookup("电脑听写") != null }
                assertEquals(0, dictated.get())
                tap(if (continuous) "连续听写" else "电脑听写")
                waitFor("second synthetic recording ready") { ready.get() == 2 }
                if (continuous) {
                    waitFor("first phrase shown while still recording") {
                        lookup("结束听写") != null && items().any { it.text?.contains(firstPhrase) == true }
                    }
                    assertEquals(0, submitted.get())
                }
                tap(if (continuous) "结束听写" else "转文字")
                waitFor("Whisper draft") { items().any {
                    val content = it.text?.toString().orEmpty()
                    it.isEditable && it.isEnabled && content.contains(firstPhrase) &&
                        (!continuous || content.contains(whole))
                } }
                assertEquals(phrases, dictated.get())
                if (gap) assertTrue(items().any { it.text?.toString()?.contains("第 2 段没听清") == true })
                assertEquals(0, submitted.get())
            } else {
                if (literal) {
                    paste("28\n29")
                    tap(review)
                    waitFor("multiline retained") {
                        lookup(TYPE_UNSUPPORTED) != null && items().any { it.isEditable && it.text?.toString() == "28\n29" }
                    }
                    assertNull(lookup("确认"))
                    assertEquals(0, submitted.get())
                    paste("28")
                    waitFor("single line") { items().any { it.isEditable && it.text?.toString() == "28" } }
                } else paste(if (spoken) "滚动前先问我方向" else "scroll down")
            }
            tap(review)
            if (literal) waitFor("check focus before typing") {
                items().any { it.text?.toString()?.contains("核对光标位置") == true }
            }
            tap("取消")
            waitFor("review dismissed") { lookup("确认") == null && lookup(review)?.isEnabled == true }
            assertEquals(0, submitted.get())
            tap(review)
            tap("确认")
            waitFor("one command submitted") { submitted.get() == 1 }
            // A real Windows client may take longer than an ordinary UI transition.
            waitFor("native result", if (window || spoken) 80000L else 14000L) { lookup(completed) != null }
            if (spoken) {
                waitFor("Windows reply") { lookup("Freefall 回复") != null && lookup("下一步往哪里滚动？") != null }
                assertNull(lookup("核对回答"))
                assertTrue(items().any { it.isEditable && it.text?.toString().orEmpty().isEmpty() })
            }
            assertEquals(1, submitted.get())
            assertEquals(if (loseReply) 1 else 0, recovered.get())
            assertNull(lateReply)
            if (args.getString("switchComputer") == "yes") {
                // MainActivity removes the pinned share when the list selects a different PC.
                inst.runOnMainSync {
                    selected.set(false)
                    activity.setContent {}
                }
            } else tap("断开共享")
            waitFor("closed") { ended.get() }
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun stopFreefallDuringRecognitionAndSwitchTarget() = exerciseDictation(false)

    @Test fun continuousDictationKeepsTalkingAfterNoise() = exerciseDictation(true)

    @Test fun hideDuringDictationPreservesOnlyRecognizedWords() = exerciseDictation(true, hide = true)

    @Test fun pauseReleasesFreefallEvenWhenNoNextFrameIsDrawn() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu" && android.os.Build.MODEL.startsWith("sdk_gphone"))
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val captures = java.util.concurrent.atomic.AtomicInteger()
        val uploads = java.util.concurrent.atomic.AtomicInteger()
        val closed = java.util.concurrent.atomic.AtomicInteger()
        val opens = java.util.concurrent.atomic.AtomicInteger()
        val reading = java.util.concurrent.atomic.AtomicBoolean()
        val released = java.util.concurrent.CountDownLatch(4)
        val paused = java.util.concurrent.CountDownLatch(1)
        val beforeDraw = java.util.concurrent.atomic.AtomicReference<String>()
        val bitmap = Bitmap.createBitmap(180, 120, Bitmap.Config.ARGB_8888)
        val jpeg = ByteArrayOutputStream().use { out ->
            bitmap.compress(Bitmap.CompressFormat.JPEG, 70, out)
            bitmap.recycle()
            out.toByteArray()
        }
        fun open(): SkydiveLink {
            val index = opens.incrementAndGet()
            var frame = 0
            return SkydiveLink { packet ->
                when (packet.getString("op")) {
                    "begin" -> Unit
                    "frame" -> if (index == 1 && uploads.get() != 0) {
                        reading.set(true)
                        try { kotlinx.coroutines.awaitCancellation() } finally { released.countDown() }
                    }
                    "freefallDictate" -> {
                        uploads.incrementAndGet()
                        try { kotlinx.coroutines.awaitCancellation() } finally { released.countDown() }
                    }
                    "freefallDictateCancel" -> Unit
                    "end" -> { closed.incrementAndGet(); released.countDown() }
                    else -> error("unexpected action while paused")
                }
                JSONObject().put("state", "sharing").put("lease", "demo-$index").put("frame", (++frame).toString())
                    .put("binaryJpeg", true).put("jpegBytes", jpeg).put("allowed", org.json.JSONArray().put("freefall"))
                    .put("freefall", JSONObject().put("app", "notepad").put("mode", "dry-run").put("token", "same")
                        .put("draftScope", "same").put("state", "idle").put("whisper", true))
            }
        }
        val source: DictationSource = { stop, push ->
            captures.incrementAndGet()
            try {
                repeat(6) { push(ByteArray(1920) { 6 }, .7f) }
                repeat(12) { push(ByteArray(1920), 0f) }
                while (!stop()) kotlinx.coroutines.delay(20)
            } finally { captures.decrementAndGet(); released.countDown() }
        }
        try {
            inst.runOnMainSync {
                // Register first so this observer runs after the UI pause handlers.
                // Hold back the next composition while the IO tasks wind down.
                activity.lifecycle.addObserver(androidx.lifecycle.LifecycleEventObserver { _, event ->
                    if (event == androidx.lifecycle.Lifecycle.Event.ON_PAUSE && reading.get() && paused.count != 0L) {
                        released.await(750, java.util.concurrent.TimeUnit.MILLISECONDS)
                        beforeDraw.set("mic=${captures.get()} closed=${closed.get()} pending=${released.count}")
                        paused.countDown()
                    }
                })
                activity.setContent {
                    MaterialTheme {
                        SkydiveDialog("Test", false, ::open, { error("unexpected pairing") }, {},
                            autoStart = true, startFreefall = true, dictationSource = source)
                    }
                }
            }
            tap("连续听写")
            waitFor("recording, dictation and frame pending") {
                captures.get() == 1 && uploads.get() == 1 && reading.get()
            }
            assertTrue(ui.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_HOME))
            assertTrue(paused.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertEquals("mic=0 closed=1 pending=0", beforeDraw.get())
            waitFor("activity stopped") {
                var stopped = false
                inst.runOnMainSync {
                    stopped = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.STOPPED).contains(activity)
                }
                stopped
            }
            val command = "am start --display 0 -n " + app.packageName + "/vip.fengzhu.bridge.MainActivity"
            android.os.ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command)).use { it.readBytes() }
            tap("重新连接当前电脑")
            waitFor("reconnected with no recording or draft") {
                opens.get() == 2 && lookup("连续听写") != null &&
                    items().any { it.isEditable && it.isEnabled && it.text.isNullOrEmpty() }
            }
            assertEquals(0, captures.get())
            assertEquals(1, uploads.get())
            assertEquals(1, closed.get())
            tap("断开共享")
            waitFor("second lease closed") { closed.get() == 2 }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun reconnectNeverReusesAnEarlierScreenDraft() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu" && android.os.Build.MODEL.startsWith("sdk_gphone"))
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val opened = java.util.concurrent.atomic.AtomicInteger()
        val ended = java.util.concurrent.atomic.AtomicInteger()
        val offline = java.util.concurrent.atomic.AtomicBoolean()
        val jpeg = ByteArrayOutputStream().use {
            val image = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
            image.compress(Bitmap.CompressFormat.JPEG, 75, it)
            image.recycle()
            it.toByteArray()
        }
        fun connect(): SkydiveLink {
            val index = opened.incrementAndGet()
            var frame = 0
            return SkydiveLink { packet ->
                when (packet.getString("op")) {
                    "begin" -> Unit
                    "frame" -> check(!offline.get()) { "测试断网" }
                    "end" -> ended.incrementAndGet()
                    else -> error("unexpected action on reconnect")
                }
                JSONObject().put("state", "sharing").put("lease", "test-" + index).put("frame", (++frame).toString())
                    .put("binaryJpeg", true).put("jpegBytes", jpeg).put("allowed", org.json.JSONArray().put("draft").put("freefall"))
                    .put("freefall", JSONObject().put("app", "notepad").put("mode", "dry-run").put("token", "same-name")
                        .put("draftScope", "same-profile").put("state", "idle"))
            }
        }
        fun editor() = items().firstOrNull { it.isEditable && it.isEnabled }
        fun expectEmpty() {
            waitFor("next editor") { editor() != null }
            assertEquals("previous lease still in editor", "", editor()?.text?.toString().orEmpty())
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Demo", false, ::connect, { error("no QR") }, {}, autoStart = true) }
                }
            }
            for (exit in listOf("offline", "disconnect", "background")) {
                paste("skydive only")
                waitFor("skydive draft") { lookup("skydive only") != null }
                tap("Freefall")
                waitFor("freefall editor") { lookup("notepad · 演练") != null }
                expectEmpty()
                paste("freefall only")
                waitFor("freefall draft") { lookup("freefall only") != null }
                tap("Skydive")
                waitFor("separate same-lease draft") { lookup("skydive only") != null }
                when (exit) {
                    "offline" -> offline.set(true)
                    "disconnect" -> {
                        tap("最小化远程桌面")
                        tap("恢复 Skydive 远程桌面")
                        waitFor("same screen, same draft") { lookup("skydive only") != null }
                        tap("断开共享")
                    }
                    "background" -> {
                        assertTrue(ui.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_HOME))
                        waitFor("background closes lease") {
                            var stopped = false
                            inst.runOnMainSync {
                                stopped = ActivityLifecycleMonitorRegistry.getInstance()
                                    .getActivitiesInStage(Stage.STOPPED).contains(activity)
                            }
                            stopped && ended.get() == opened.get()
                        }
                        val command = "am start --display 0 -n " + app.packageName + "/vip.fengzhu.bridge.MainActivity"
                        android.os.ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command)).use { it.readBytes() }
                    }
                }
                waitFor("share stopped") { lookup("重新连接当前电脑") != null && ended.get() == opened.get() }
                offline.set(false)
                tap("重新连接当前电脑")
                expectEmpty()
                tap("Freefall")
                waitFor("new freefall editor") { lookup("notepad · 演练") != null }
                expectEmpty()
                tap("Skydive")
                waitFor("skydive editor") { lookup("notepad · 演练") == null && editor() != null }
            }
            tap("断开共享")
            waitFor("all four leases closed") { ended.get() == 4 && opened.get() == 4 }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun literalCopyAfterWindowsRefusalOrUnverifiedFinish() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu" && android.os.Build.MODEL.startsWith("sdk_gphone"))
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val jpeg = ByteArrayOutputStream().also {
            val image = Bitmap.createBitmap(128, 64, Bitmap.Config.ARGB_8888)
            image.compress(Bitmap.CompressFormat.JPEG, 75, it)
            image.recycle()
        }.toByteArray()
        val sent = java.util.concurrent.atomic.AtomicInteger()
        val renewed = java.util.concurrent.atomic.AtomicBoolean()
        fun connect(): SkydiveLink {
            var frame = 0
            return SkydiveLink { packet ->
                val submission = packet.getString("op") == "freefall"
                if (submission) {
                    assertEquals("type \"海风 🐘\"", packet.getString("text"))
                    sent.incrementAndGet()
                } else check(packet.getString("op") in setOf("begin", "frame", "end"))
                val count = sent.get()
                val scope = if (renewed.get()) "B" else "A"
                val state = when {
                    count == 1 -> "failed" // Rejected before starting the client.
                    submission -> "running"
                    count == 0 || renewed.get() -> "idle"
                    count == 2 -> "failed" // The client blocked the second attempt.
                    else -> "finished"
                }
                JSONObject().put("state", "sharing").put("lease", "test").put("frame", (++frame).toString())
                    .put("binaryJpeg", true).put("jpegBytes", jpeg)
                    .put("receipt", if (submission && count == 1) "freefallFailed" else if (submission) "freefallStarted" else "")
                    .put("allowed", org.json.JSONArray().put("draft").put(if (state == "running") "freefallStop" else "freefall"))
                    .put("freefall", JSONObject().put("app", "editor").put("mode", "background")
                        .put("token", scope + count).put("draftScope", scope).put("state", state)
                        .put("reason", if (state == "failed") "inputFocus" else ""))
            }
        }
        fun editor() = items().firstOrNull { it.isEditable && it.isEnabled }
        fun submit() {
            tap("输入原文")
            waitFor("check literal") { lookup("在 editor 输入原文？") != null }
            tap("确认")
        }
        val spoken = "请在这里输入海风 🐘，不要按回车"
        fun reviewSelection() {
            waitFor("spoken draft") { editor()?.text?.toString() == spoken }
            val pos = spoken.indexOf("海风")
            val end = pos + "海风 🐘".length
            val node = checkNotNull(editor())
            // Compose returns false for a selection that is already set.
            if (node.textSelectionStart != pos || node.textSelectionEnd != end) {
                assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, Bundle().apply {
                    putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, pos)
                    putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, end)
                }))
            }
            tap("输入选区")
            waitFor("literal selection") {
                lookup("仅在 editor 输入选中文字？") != null &&
                    items().any { it.text?.toString()?.startsWith("海风 🐘\n") == true }
            }
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Demo", false, ::connect, { error("no QR") }, {}, autoStart = true) }
                }
            }
            tap("Freefall")
            waitFor("Windows editor") { lookup("editor · 后台") != null && editor() != null }
            paste(spoken)
            reviewSelection()
            tap("取消")
            waitFor("cancel retains whole draft") { editor()?.text?.toString() == spoken }
            assertEquals(0, sent.get())
            reviewSelection()
            tap("确认")
            waitFor("blocked input kept") {
                lookup("Freefall 无法确认当前输入框，已拦截输入。请先在电脑上选中普通文本框") != null &&
                    editor()?.text?.toString() == spoken
            }
            assertNull(lookup("已请求 Freefall 处理，请查看任务状态"))
            assertNull(lookup("未能启动 Freefall，请检查电脑上的安装"))
            assertEquals(1, sent.get())
            reviewSelection()
            tap("确认")
            waitFor("blocked by client") {
                sent.get() == 2 && lookup("Freefall 无法确认当前输入框，已拦截输入。请先在电脑上选中普通文本框") != null &&
                    editor()?.text?.toString() == "海风 🐘"
            }
            submit()
            waitFor("unverified input") { lookup("找回原文") != null && editor()?.text.isNullOrEmpty() }
            val beforeRecovery = captureEditorCommit()
            tap("找回原文")
            waitFor("restored exact text") { editor()?.text?.toString() == "海风 🐘" && lookup("找回原文") == null }
            inst.runOnMainSync { beforeRecovery(androidx.compose.ui.text.AnnotatedString("找回之前的文字")) }
            inst.waitForIdleSync()
            ui.waitForIdle(200, 3000)
            assertEquals("海风 🐘", editor()?.text?.toString())
            paste("改过的原文")
            waitFor("edit restored text") { editor()?.text?.toString() == "改过的原文" }
            paste("海风 🐘")
            waitFor("review exact text again") { editor()?.text?.toString() == "海风 🐘" }
            assertEquals(3, sent.get())
            submit()
            waitFor("recovery before new grant") { lookup("找回原文") != null }
            renewed.set(true)
            waitFor("no recovery on reapproval") {
                lookup("仅后台操作电脑指定的应用") != null && editor()?.text.isNullOrEmpty() && lookup("找回原文") == null
            }
            assertEquals(4, sent.get())
            tap("断开共享")
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun busyComputerFinishesRecordedSpeechUnlessCancelled() = exerciseDictation(true, busy = true)

    @Test fun floatingButtonUsesReleasePositionWhenDragMovesAreCoalesced() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu" && android.os.Build.MODEL.startsWith("sdk_gphone"))
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val restores = java.util.concurrent.atomic.AtomicInteger()
        val position = androidx.compose.runtime.mutableStateOf(androidx.compose.ui.geometry.Offset(.85f, .6f))
        fun bubble() = android.graphics.Rect().also { lookup("恢复 Skydive 远程桌面")?.getBoundsInScreen(it) }
        fun touch(from: android.graphics.Rect, dx: Float, withMove: Boolean = false) {
            val start = SystemClock.uptimeMillis()
            fun send(action: Int, delta: Float) {
                val event = android.view.MotionEvent.obtain(start, SystemClock.uptimeMillis(), action,
                    from.exactCenterX() + delta, from.exactCenterY(), 0)
                event.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                try { assertTrue(ui.injectInputEvent(event, true)) } finally { event.recycle() }
            }
            send(android.view.MotionEvent.ACTION_DOWN, 0f)
            if (withMove) send(android.view.MotionEvent.ACTION_MOVE, dx / 2)
            send(android.view.MotionEvent.ACTION_UP, dx)
            inst.waitForIdleSync()
        }
        try {
            inst.runOnMainSync { activity.setContent {
                MaterialTheme { SkyRestoreButton(position, false, false) { restores.incrementAndGet() } }
            } }
            waitFor("visible focused bubble") {
                lookup("恢复 Skydive 远程桌面")?.window?.isFocused == true && bubble().centerX() > 200
            }
            val start = bubble()
            val dx = -start.centerX() / 2f
            touch(start, dx)
            assertEquals("drag opened the desktop", 0, restores.get())
            waitFor("release-only drag", 3000) { kotlin.math.abs(bubble().centerX() - start.centerX() - dx) < 3 }
            touch(bubble(), -dx, withMove = true)
            waitFor("last drag delta", 3000) { kotlin.math.abs(bubble().centerX() - start.centerX()) < 3 }
            assertEquals(0, restores.get())
            touch(bubble(), 1f)
            waitFor("small movement counts as tap") { restores.get() == 1 }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun lateTranscriptAfterReadFailureKeepsEarlierWordsAndGapWarning() =
        exerciseDictation(true, lateTranscript = true)

    private fun exerciseDictation(
        noise: Boolean, hide: Boolean = false, busy: Boolean = false, lateTranscript: Boolean = false
    ) {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu" && android.os.Build.MODEL.startsWith("sdk_gphone"))
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val frame = java.util.concurrent.atomic.AtomicInteger()
        val uploads = java.util.concurrent.atomic.AtomicInteger()
        val cancels = java.util.concurrent.atomic.AtomicInteger()
        val captures = java.util.concurrent.atomic.AtomicInteger()
        val other = java.util.concurrent.atomic.AtomicBoolean()
        val submitted = java.util.concurrent.atomic.AtomicInteger()
        val service = java.util.concurrent.atomic.AtomicInteger(1)
        val resumeRecognition = kotlinx.coroutines.CompletableDeferred<Unit>()
        val lookupFailed = kotlinx.coroutines.CompletableDeferred<Unit>()
        val ended = java.util.concurrent.atomic.AtomicBoolean()
        val jpeg = ByteArrayOutputStream().use {
            val image = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
            image.compress(Bitmap.CompressFormat.JPEG, 75, it)
            image.recycle()
            it.toByteArray()
        }
        val link = SkydiveLink { packet ->
            val submit = packet.getString("op") == "freefall"
            when (packet.getString("op")) {
                "freefall" -> {
                    check(noise && !hide && packet.getString("text") == "翻到下一页")
                    check(submitted.incrementAndGet() == 1)
                }
                "freefallDictate" -> {
                    val part = uploads.incrementAndGet()
                    if (busy) {
                        check(packet.getLong("n") == part.toLong())
                        if (part == 1) kotlinx.coroutines.awaitCancellation()
                        resumeRecognition.await()
                        val text = listOf("翻到", "第三页", "然后", "停下")[part - 2]
                        return@SkydiveLink JSONObject().put("state", "dictation").put("n", part).put("text", text)
                    }
                    if (!noise) kotlinx.coroutines.awaitCancellation()
                    if (lateTranscript && part == 3) {
                        check(packet.getInt("wantReceipt") == 1)
                        lookupFailed.await()
                        kotlinx.coroutines.delay(125)
                    }
                    if (hide && part > 3) {
                        if (part == 5 || part == 7) kotlinx.coroutines.awaitCancellation()
                        check(part == 4 || part == 6)
                        return@SkydiveLink JSONObject().put("state", "dictation").put("n", part).put("text", "暂停")
                    }
                    check(packet.getLong("n") == part.toLong() && part <= 3)
                    return@SkydiveLink JSONObject().put("state", "dictation").put("n", part).apply {
                        if (part == 2) put("error", "empty")
                        else put("text", if (part == 1) "翻到" else "下一页")
                    }
                }
                "freefallDictateRead" -> {
                    check(lateTranscript && packet.getLong("n") == 3L && !packet.has("clips"))
                    check(lookupFailed.complete(Unit))
                    throw SkyPacketNotSent()
                }
                "freefallDictateCancel" -> {
                    check(packet.getLong("n") in if (hide) listOf(5L, 7L) else listOf(1L))
                    cancels.incrementAndGet()
                }
                "begin", "frame" -> Unit
                "end" -> ended.set(true)
                else -> error("Unexpected command")
            }
            val name = if (other.get()) "other" else "notepad"
            val version = service.get()
            val count = submitted.get()
            val state = if (submit) "running" else if (count == 1) "offline" else "idle"
            JSONObject().put("state", "sharing").put("lease", "demo").put("frame", frame.incrementAndGet().toString())
                .put("binaryJpeg", true).put("jpegBytes", jpeg)
                .put("receipt", if (submit) "freefallStarted" else "")
                .apply {
                    if (lateTranscript) {
                        put("dictationRecovery", 1)
                        if (uploads.get() == 3 && !lookupFailed.isCompleted) put("dictationReady", 3)
                    }
                }
                .put("allowed", org.json.JSONArray().put(if (submit) "freefallStop" else "freefall"))
                .put("freefall", JSONObject().put("app", name).put("mode", "dry-run").put("token", "$name-$version-$count")
                    .put("draftScope", if (version == 1) "first-service" else "second-service")
                    .put("state", state).put("whisper", !submit))
        }
        val input: DictationSource = { stop, push ->
            try {
                if (captures.incrementAndGet() == 1) {
                    val before = uploads.get()
                    repeat(if (busy) 4 else if (noise) 3 else 1) { phrase ->
                        // Short phrases can now share a request when the PC is busy.
                        // Exercise real saturation with four long phrases.
                        repeat(if (busy) 88 else 6) { push(ByteArray(1920) { 6 }, .7f) }
                        repeat(12) { push(ByteArray(1920), 0f) }
                        if (busy && phrase == 0) {
                            while (uploads.get() == before && !stop()) kotlinx.coroutines.delay(10)
                        } else if (noise && !busy) kotlinx.coroutines.delay(250)
                    }
                }
                while (!stop()) kotlinx.coroutines.delay(20)
            } finally { captures.decrementAndGet() }
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Test", false, { link }, { error("Unexpected pairing") }, {}, autoStart = true, dictationSource = input) }
                }
            }
            tap("Freefall")
            waitFor("editor") { items().any { it.isEditable } }
            if (busy) {
                fun fillQueue() {
                    tap("连续听写")
                    waitFor("mic released while recognition still pending") {
                        captures.get() == 0 && lookup("电脑繁忙，已停录，正在处理已录内容") != null &&
                            lookup("结束听写") == null && lookup("取消听写") != null
                    }
                }
                fillQueue()
                tap("取消听写")
                waitFor("cancelled before second upload") {
                    cancels.get() == 1 && lookup("连续听写") != null &&
                        items().any { it.isEditable && it.isEnabled && it.text.isNullOrEmpty() }
                }
                assertEquals(1, uploads.get())
                fillQueue()
                resumeRecognition.complete(Unit)
                waitFor("all recorded words in order") {
                    items().any { it.isEditable && it.isEnabled && it.text?.toString() == "翻到第三页然后停下" } &&
                        lookup("电脑繁忙，已提前停录，请核对末尾") != null
                }
                assertEquals(5, uploads.get())
                assertEquals(0, submitted.get())
                tap("断开共享")
                waitFor("end") { ended.get() }
                return
            }
            if (noise) {
                tap("连续听写")
                waitFor("third phrase after empty audio", 7000) {
                    uploads.get() == 3 && captures.get() == 1 && lookup("结束听写") != null &&
                        items().any { it.text?.toString() == "翻到下一页" }
                }
                if (lateTranscript) {
                    assertTrue(lookupFailed.isCompleted)
                    assertEquals(0, submitted.get())
                    assertEquals(0, cancels.get())
                }
                if (hide) {
                    tap("最小化远程桌面")
                    waitFor("capture stopped when minimized") { captures.get() == 0 && lookup("恢复 Freefall 远程桌面") != null }
                    tap("恢复 Freefall 远程桌面")
                    waitFor("restored editor") { lookup("连续听写") != null && items().any { it.isEditable && it.isEnabled } }
                    assertEquals("lost recognized words", "翻到下一页", items().first { it.isEditable }.text?.toString())
                    assertEquals(0, captures.get())
                    assertEquals(3, uploads.get())
                } else tap("结束听写")
                fun warning() = items().any { it.text?.toString()?.contains("第 2 段没听清") == true }
                waitFor("review warning") { captures.get() == 0 && warning() && lookup("核对演练") != null }
                fun interrupted() = items().any { it.text?.toString()?.contains("听写已中断") == true }
                assertEquals(hide, interrupted())
                tap("Skydive")
                waitFor("card hidden") { lookup("核对演练") == null }
                tap("Freefall")
                waitFor("warning with preserved draft") { warning() && lookup("翻到下一页") != null }
                tap("核对演练")
                waitFor("warning in confirmation") {
                    items().any { it.text?.toString()?.let { s -> s.contains("第 2 段没听清") && s.contains("翻到下一页") } == true }
                }
                assertEquals(hide, interrupted())
                tap("取消")
                waitFor("back from review") { lookup("确认") == null }
                if (hide) {
                    // Explicitly cancelling rolls back the current recording, even
                    // after the first words arrived. Tab changes preserve them.
                    tap("连续听写")
                    waitFor("partial before cancel") { uploads.get() == 5 && lookup("翻到下一页暂停") != null }
                    tap("取消听写")
                    waitFor("rollback") {
                        cancels.get() == 1 && captures.get() == 0 && lookup("翻到下一页") != null && interrupted()
                    }
                    tap("连续听写")
                    waitFor("partial before tab change") { uploads.get() == 7 && lookup("翻到下一页暂停") != null }
                    tap("Skydive")
                    waitFor("hidden upload stopped") { cancels.get() == 2 && captures.get() == 0 }
                    tap("Freefall")
                    waitFor("restored after tab change") {
                        lookup("翻到下一页暂停") != null && interrupted() && warning() && lookup("连续听写") != null
                    }
                } else {
                    // The client can start before learning its local brain is offline.
                    tap("核对演练")
                    tap("确认")
                    waitFor("offline after accepted dictation") {
                        submitted.get() == 1 && items().any { it.text?.toString()?.contains("freefall-brain.cmd") == true }
                    }
                    waitFor("recover command after offline", 4000) {
                        lookup("找回指令") != null && items().any { it.isEditable && it.text.isNullOrEmpty() }
                    }
                    tap("找回指令")
                    waitFor("review the recovered gap") {
                        warning() && lookup("翻到下一页") != null && lookup("找回指令") == null
                    }
                    tap("核对演练")
                    waitFor("recovered warning before any retry") {
                        items().any { it.text?.toString()?.let { s -> s.contains("第 2 段没听清") && s.contains("翻到下一页") } == true }
                    }
                    tap("取消")
                    assertEquals(1, submitted.get())
                }
                paste("翻到第二页")
                waitFor("edited draft clears warning") { !warning() && lookup("翻到第二页") != null }
                assertFalse(interrupted())
                assertEquals(if (hide) 7 else 3, uploads.get())
                assertEquals(if (hide) 2 else 0, cancels.get())
                tap("断开共享")
                waitFor("end") { ended.get() }
                return
            }
            paste("page 1\r\npage 2")
            waitFor("Windows paste") { items().any { it.isEditable && it.text?.toString() == "page 1\npage 2" } }
            paste("字".repeat(1201))
            waitFor("length feedback preserves draft") {
                lookup(SKY_TEXT_TOO_LONG) != null && items().any { it.isEditable && it.text?.toString() == "page 1\npage 2" }
            }
            paste("original")
            waitFor("old draft") { lookup(SKY_TEXT_TOO_LONG) == null && items().any { it.text?.toString() == "original" } }
            tap("连续听写")
            waitFor("recognizing") { uploads.get() == 1 && captures.get() == 1 }
            tap("结束听写")
            val firstFrame = frame.get()
            waitFor("the recording ends while the slow PC keeps working", 16000) {
                captures.get() == 0 && frame.get() > firstFrame &&
                    lookup("电脑仍在识别，已停止录音，可继续等待或取消") != null &&
                    lookup("取消听写") != null && uploads.get() == 1
            }
            tap("取消听写")
            waitFor("cancel without replacing draft") {
                cancels.get() == 1 && captures.get() == 0 && items().any { it.isEnabled && it.text?.toString() == "original" }
            }
            tap("连续听写")
            waitFor("second recording") { captures.get() == 1 && uploads.get() == 2 }
            other.set(true)
            waitFor("new owner, no old draft or recording") {
                captures.get() == 0 && lookup("other · 演练") != null && lookup("连续听写") != null &&
                    items().any { it.isEditable && it.isEnabled && it.text?.toString().orEmpty().isEmpty() }
            }
            assertEquals(1, cancels.get())
            paste("old service only")
            waitFor("draft before port switch") { lookup("old service only") != null }
            tap("核对演练")
            waitFor("open confirmation") { lookup("确认") != null }
            service.set(2)
            waitFor("new service cancels confirmation") { lookup("确认") == null && lookup("other · 演练") != null }
            assertTrue("draft leaked to a different service for the same app",
                items().any { it.isEditable && it.isEnabled && it.text?.toString().orEmpty().isEmpty() })
            paste("new service only")
            waitFor("new draft") { lookup("new service only") != null }
            val before = frame.get()
            service.set(3)
            waitFor("control refresh preserves same owner draft") {
                frame.get() >= before + 3 && lookup("new service only") != null
            }
            assertEquals(2, uploads.get())
            tap("断开共享")
            waitFor("end") { ended.get() }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    // Called by the encrypted loopback test only. The peer is an isolated
    // dry-run session showing generated pixels, never an actual user's app.
    internal fun exerciseMacFreefall(link: SkydiveLink, retryUploads: java.util.concurrent.atomic.AtomicInteger?) {
        check(BuildConfig.DEMO && display == 0 && args.getString("isolatedRelay") == "yes" &&
            android.os.Build.HARDWARE == "ranchu")
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val voice = args.getString("macWhisper") == "yes"
        val input: DictationSource? = if (!voice) null else { stop, push ->
            val samples = java.io.File(app.getExternalFilesDir(null), "speech.pcm").readBytes()
            for (off in 0..(samples.size - 1920) step 1920) {
                if (stop()) break
                val block = samples.copyOfRange(off, off + 1920)
                push(block, skyVoiceLevel(block))
            }
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme {
                        SkydiveDialog("Mac demo", false, { link }, { error("Unexpected pairing") },
                            {}, autoStart = true, mac = true, dictationSource = input)
                    }
                }
            }
            waitFor("Mac editor") { lookup("Freefall · 演练") != null && items().any { it.isEditable && it.isEnabled } }
            assertNull(lookup("Skydive"))
            assertNull(lookup("开启语音"))
            if (voice) {
                tap("电脑听写")
                if (retryUploads != null) {
                    waitFor("first upload") { retryUploads.get() == 1 && lookup("取消听写") != null }
                    tap("取消听写")
                    waitFor("cancelled without draft") {
                        lookup("电脑听写") != null && items().any { it.isEditable && it.isEnabled && it.text.isNullOrEmpty() }
                    }
                    tap("电脑听写")
                    waitFor("re-recording uploaded once") { retryUploads.get() == 2 }
                }
                waitFor("Mac voice returned an editable Chinese draft") {
                    items().any { it.isEditable && it.isEnabled && it.text?.toString()?.contains("向下") == true }
                }
                assertNull(lookup("确认"))
                assertNull(lookup("已请求 Freefall 处理，请查看任务状态"))
            } else assertNull(lookup("电脑听写"))
            val spokenDraft = if (voice) items().first { it.isEditable }.text.toString() else null
            tap("最小化远程桌面")
            tap("恢复 Freefall 远程桌面")
            tap("连接详情")
            waitFor("Mac details") { items().any { it.text?.toString()?.startsWith("画面来自 Mac") == true } }
            assertNull(lookup("同账号 Codex 额度参考"))
            tap("收起连接详情")
            if (args.getString("macUhd") == "yes") {
                tap("画质 · 自动")
                tap("4K")
                waitFor("4K from the test peer") { items().any { it.text?.toString()?.startsWith("3840 × 2160") == true } }
            }
            waitFor("same Mac editor") { lookup("Freefall · 演练") != null && items().any { it.isEditable && it.isEnabled } }
            if (voice) assertEquals(spokenDraft, items().first { it.isEditable }.text.toString())
            fun setDraft(text: String) {
                assertTrue(items().first { it.isEditable }.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,
                    Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }))
                waitFor("dry-run draft") { items().any { it.isEditable && it.text?.toString() == text } }
            }
            val question = args.getString("macQuestion") == "yes"
            // Leave the transcript untouched. The receiving end also checks its exact value.
            if (!voice) setDraft(if (question) "Ask which direction I want before scrolling" else "scroll down")
            tap("核对演练")
            waitFor("scope notice") {
                items().any {
                    val message = it.text?.toString().orEmpty()
                    message.contains("不会停止已提交的任务") && (spokenDraft == null || message.startsWith(spokenDraft + "\n\n"))
                }
            }
            tap("确认")
            val missing = args.getString("macDropCommand") == "yes"
            fun confirmMissing(button: String) {
                waitFor("missing command receipt and editable draft") {
                    lookup("电脑未收到指令，未自动重发。请核对后重新提交") != null &&
                        items().any { it.isEditable && it.isEnabled && it.text?.toString() == (spokenDraft ?: "scroll down") }
                }
                assertNull(lookup("已请求 Freefall 处理，请查看任务状态"))
                tap(button)
                waitFor("second review") { lookup("确认") != null }
                tap("确认")
            }
            if (missing && !question) confirmMissing("核对演练")
            val prompt = "Which way should I scroll?"
            if (question) {
                waitFor("Mac question") { lookup(prompt) != null && items().any { it.isEditable && it.isEnabled } }
                setDraft("scroll down")
                waitFor("answer") { lookup("核对回答") != null }
                assertNull(lookup("输入原文"))
                tap("核对回答")
                waitFor("new request notice") { items().any { it.text?.toString()?.contains("新请求") == true } }
                tap("取消")
                waitFor("retained draft") { lookup("确认") == null && items().any { it.isEditable && it.text?.toString() == "scroll down" } }
                tap("核对回答")
                tap("确认")
                if (missing) confirmMissing("核对回答")
            }
            // The result can arrive in the recovered frame itself. Check the
            // terminal state and cleared editor, not a transient sending label.
            waitFor("Mac receipt and dry run completed") {
                lookup("演练结束，没有点击或输入") != null &&
                    items().any { it.isEditable && it.isEnabled && it.text.isNullOrEmpty() }
            }
            assertNull(lookup("已请求 Freefall 处理，请查看任务状态"))
            assertNull(lookup("找回原文"))
            assertNull(lookup(prompt))
            assertNull(lookup("停止 Freefall"))
            tap("断开共享")
            waitFor("disconnected") { lookup("远程桌面已断开") != null }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    private fun captureEditorCommit(): (androidx.compose.ui.text.AnnotatedString) -> Boolean {
        lateinit var commit: (androidx.compose.ui.text.AnnotatedString) -> Boolean
        inst.runOnMainSync {
            fun root(view: android.view.View): androidx.compose.ui.node.RootForTest? {
                if (view is androidx.compose.ui.node.RootForTest) return view
                if (view is android.view.ViewGroup) for (i in 0 until view.childCount)
                    root(view.getChildAt(i))?.let { return it }
                return null
            }
            fun find(node: androidx.compose.ui.semantics.SemanticsNode): Boolean {
                val key = androidx.compose.ui.semantics.SemanticsActions.SetText
                if (key !in node.config) return node.children.any(::find)
                commit = checkNotNull(node.config[key].action)
                return true
            }
            check(android.view.inspector.WindowInspector.getGlobalWindowViews().any { view ->
                root(view)?.let { find(it.semanticsOwner.rootSemanticsNode) } == true
            })
        }
        return commit
    }

    @Test fun lateEditorCannotOverwritePhoneDictation() = exerciseDictationEdits(false)

    @Test fun phoneDictationAppendsToLastEditInSameFrame() = exerciseDictationEdits(true)

    @Test fun computerDictationKeepsTheLastEdit() = exerciseDictationEdits(true, "电脑听写")

    @Test fun continuousDictationKeepsTheLastEdit() = exerciseDictationEdits(true, "连续听写")

    @Test fun undoPhoneSpeechRestoresTheLastTypedWords() = exerciseDictationEdits(true, undo = true)

    @Test fun undoComputerSpeechRestoresTheLastTypedWords() = exerciseDictationEdits(true, "电脑听写", undo = true)

    @Test fun undoContinuousSpeechRestoresTheLastTypedWords() = exerciseDictationEdits(true, "连续听写", undo = true)

    private fun exerciseDictationEdits(editBeforeTap: Boolean, button: String = "听写", undo: Boolean = false) {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu")
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        lateinit var callbacks: android.speech.RecognitionListener
        val source = object : PhoneSpeech {
            override fun start(listener: android.speech.RecognitionListener) { callbacks = listener }
            override fun finish() {}
            override fun close() {}
        }
        val saved = androidx.compose.runtime.mutableStateOf(FreefallDraft("请"))
        val computer = button != "听写"
        val target = FreefallTarget("editor", "dry-run", "one", "idle", computer, "")
        val release = kotlinx.coroutines.CompletableDeferred<Unit>()
        val link = if (!computer) null else SkydiveLink { packet ->
            when (packet.getString("op")) {
                "begin" -> JSONObject().put("state", "sharing").put("frame", "1").put("lease", "test")
                    .put("allowed", org.json.JSONArray().put("freefall"))
                    .put("freefall", JSONObject().put("token", "one").put("whisper", true))
                "freefallDictate" -> JSONObject().put("state", "dictation")
                    .put("n", packet.getLong("n")).put("text", "切换页面")
                "end" -> JSONObject()
                else -> error("unexpected command")
            }
        }
        val capture: DictationSource = { _, push ->
            repeat(6) { push(ByteArray(1920) { 12 }, .7f) }
            release.await()
        }
        try {
            kotlinx.coroutines.runBlocking { link?.next() }
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme {
                        FreefallCard(target, false, true, saved.value, { saved.value = it }, { error("hidden draft") },
                            { error("unexpected confirmation") }, { error("unexpected stop") }, link, capture, {},
                            phoneSource = { source }) { error("no microphone in this test") }
                    }
                }
            }
            waitFor("initial editor") { lookup(button) != null && items().any { it.isEnabled && it.isEditable } }
            val bounds = android.graphics.Rect()
            checkNotNull(lookup(button)).getBoundsInScreen(bounds)
            val prefix = if (editBeforeTap) "请不要" else "请"
            val old = captureEditorCommit()
            inst.runOnMainSync {
                if (editBeforeTap) assertTrue(old(androidx.compose.ui.text.AnnotatedString(prefix)))
                assertEquals(prefix, saved.value.text)
                val origin = IntArray(2)
                activity.window.decorView.getLocationOnScreen(origin)
                val now = SystemClock.uptimeMillis()
                for (action in listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP)) {
                    val e = android.view.MotionEvent.obtain(now, now, action, bounds.exactCenterX() - origin[0],
                        bounds.exactCenterY() - origin[1], 0)
                    try { check(activity.dispatchTouchEvent(e)) } finally { e.recycle() }
                }
            }
            waitFor("listening") { lookup("取消听写") != null }
            inst.runOnMainSync {
                old(androidx.compose.ui.text.AnnotatedString("旧键盘"))
                assertEquals(prefix, saved.value.text)
            }
            if (computer) release.complete(Unit) else inst.runOnMainSync {
                callbacks.onResults(Bundle().apply {
                    putStringArrayList(android.speech.SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("切换页面"))
                })
                assertEquals(prefix + "切换页面", saved.value.text)
            }
            waitFor("dictated editor") { items().any { it.isEditable && it.isEnabled && it.text?.toString() == prefix + "切换页面" } }
            inst.runOnMainSync {
                old(androidx.compose.ui.text.AnnotatedString("延迟输入"))
                assertEquals(prefix + "切换页面", saved.value.text)
            }
            if (undo) {
                val afterSpeech = captureEditorCommit()
                assertNotNull(lookup("撤销本次听写"))
                tap("撤销本次听写")
                waitFor("restore the actual draft from before recognition") {
                    lookup("撤销本次听写") == null && items().any {
                        it.isEditable && it.isEnabled && it.text?.toString() == prefix
                    }
                }
                inst.runOnMainSync {
                    afterSpeech(androidx.compose.ui.text.AnnotatedString("延迟输入"))
                    assertEquals(FreefallDraft(prefix), saved.value)
                }
            }
            val fresh = captureEditorCommit()
            inst.runOnMainSync {
                assertTrue(fresh(androidx.compose.ui.text.AnnotatedString("保留修改")))
                assertEquals("保留修改", saved.value.text)
            }
            waitFor("manual changes retire undo") { lookup("撤销本次听写") == null }
        } finally {
            release.cancel()
            kotlinx.coroutines.runBlocking { link?.close() }
            inst.runOnMainSync { activity.finishAndRemoveTask() }
        }
    }

    @Test fun macQuestionChangesWithOpenConfirmation() = exerciseFreefallReview(false)

    @Test fun lateEditorCommitCannotChangeAnOpenFreefallReview() = exerciseFreefallReview(true)

    private fun exerciseFreefallReview(lateEdit: Boolean) {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu")
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val changed = java.util.concurrent.atomic.AtomicBoolean()
        val ended = java.util.concurrent.atomic.AtomicBoolean()
        val submits = java.util.concurrent.atomic.AtomicInteger()
        val jpeg = ByteArrayOutputStream().use {
            val image = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
            image.compress(Bitmap.CompressFormat.JPEG, 75, it)
            image.recycle()
            it.toByteArray()
        }
        var frame = 0
        val link = SkydiveLink { packet ->
            when (packet.getString("op")) {
                "begin", "frame" -> Unit
                "end" -> ended.set(true)
                else -> submits.incrementAndGet()
            }
            val updated = changed.get()
            JSONObject().put("state", "sharing").put("lease", "demo").put("frame", (++frame).toString())
                .put("binaryJpeg", true).put("jpegBytes", jpeg).put("allowed", org.json.JSONArray().put("freefall"))
                .put("freefall", JSONObject().put("app", "Freefall").put("mode", "dry-run").put("mac", true)
                    .put("token", if (updated) "b" else "a").put("state", "needsInput")
                    .put("question", if (updated) "切换到哪一页？" else "往哪个方向滚动？"))
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Mac", false, { link }, { error("Unexpected pairing") },
                        {}, autoStart = true, mac = true) }
                }
            }
            waitFor("first question") { lookup("往哪个方向滚动？") != null && items().any { it.isEditable && it.isEnabled } }
            assertTrue(items().first { it.isEditable }.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,
                Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "向下滚动") }))
            waitFor("draft") { items().any { it.isEditable && it.text?.toString() == "向下滚动" } }
            // Hold the live editor callback, as if an edit was queued before the
            // review took focus. New accessibility requests would be blocked.
            val commit = captureEditorCommit()
            tap("核对回答")
            waitFor("old confirmation") { lookup("确认") != null }
            if (lateEdit) {
                inst.runOnMainSync { assertTrue(commit(androidx.compose.ui.text.AnnotatedString("向上滚动"))) }
                waitFor("late edit closes the old review", 3500) {
                    lookup("确认") == null && items().any { it.isEditable && it.text?.toString() == "向上滚动" }
                }
                tap("核对回答")
                waitFor("fresh review") { lookup("确认") != null && items().any {
                    !it.isEditable && it.text?.toString()?.startsWith("向上滚动") == true
                } }
                tap("取消")
                waitFor("fresh review dismissed") { lookup("确认") == null }
            } else {
                changed.set(true)
                waitFor("new question, old dialog dismissed") {
                    lookup("切换到哪一页？") != null && lookup("确认") == null && lookup("往哪个方向滚动？") == null
                }
                inst.runOnMainSync { commit(androidx.compose.ui.text.AnnotatedString("旧问题下的编辑")) }
                inst.waitForIdleSync()
                assertEquals("向下滚动", items().first { it.isEditable }.text?.toString())
                val fresh = captureEditorCommit()
                inst.runOnMainSync { assertTrue(fresh(androidx.compose.ui.text.AnnotatedString("切到第二页"))) }
                waitFor("new question accepts a fresh edit") {
                    items().any { it.isEditable && it.text?.toString() == "切到第二页" }
                }
            }
            tap("断开共享")
            waitFor("closed") { ended.get() }
            assertEquals(0, submits.get())
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun freefallDefaultStaysWithTheChosenComputerAcrossListStyles() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu")
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val name = "remote-entry-test-" + java.util.UUID.randomUUID()
        val prefs = app.getSharedPreferences(name, android.content.Context.MODE_PRIVATE)
        prefs.edit().putBoolean("listen.test-A", true).apply()
        val computer = androidx.compose.runtime.mutableStateOf("test-A")
        val style = androidx.compose.runtime.mutableStateOf(SkyEntryStyle.Rail)
        val active = androidx.compose.runtime.mutableStateOf(false)
        val opened = java.util.concurrent.atomic.AtomicInteger()
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme {
                        val pc = computer.value
                        val defaults = androidx.compose.runtime.remember(pc) { SkyRemoteDefaults(prefs, pc) }
                        androidx.compose.foundation.layout.Column(androidx.compose.ui.Modifier.safeDrawingPadding()) {
                            SkyListEntry(style.value, active = active.value, enabled = true, freefall = defaults.freefall,
                                chooseDefault = defaults::chooseFreefall) { opened.incrementAndGet() }
                            RemoteEntrySettings(defaults.freefall, defaults::chooseFreefall, defaults.listen, defaults::changeListen)
                        }
                    }
                }
            }
            for (layout in SkyEntryStyle.values()) {
                inst.runOnMainSync { style.value = layout }
                // All three styles expose the same accessible name. The old
                // Chat center is already outside the compact 48dp hit area.
                val wide = layout == SkyEntryStyle.Chat && activity.resources.configuration.fontScale <= 1.15f
                val bounds = android.graphics.Rect()
                waitFor("default $layout bounds") {
                    val button = lookup("Skydive 远程桌面") ?: return@waitFor false
                    button.getBoundsInScreen(bounds)
                    !bounds.isEmpty && (bounds.width() > bounds.height() * 1.5) == wide
                }
                val start = SystemClock.uptimeMillis()
                for (action in listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP)) {
                    if (action == android.view.MotionEvent.ACTION_UP)
                        SystemClock.sleep(android.view.ViewConfiguration.getLongPressTimeout().toLong() + 250)
                    val event = android.view.MotionEvent.obtain(start, SystemClock.uptimeMillis(), action,
                        bounds.exactCenterX(), bounds.exactCenterY(), 0)
                    event.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                    try { assertTrue(ui.injectInputEvent(event, true)) } finally { event.recycle() }
                }
                waitFor("default menu $layout") { lookup("这台电脑的默认入口") != null }
                tap("Freefall")
                waitFor("Freefall entry $layout") {
                    lookup("Freefall 远程桌面") != null && lookup("这台电脑的默认入口") == null &&
                        items().any { it.isCheckable && !it.isEnabled && !it.isChecked }
                }
                assertTrue(prefs.getBoolean("listen.test-A", false))
                assertTrue(prefs.getBoolean("freefall.test-A", false))
                inst.runOnMainSync { computer.value = "test-B" }
                waitFor("separate default") { lookup("Skydive 远程桌面") != null }
                assertFalse(prefs.contains("freefall.test-B"))
                inst.runOnMainSync { computer.value = "test-A" }
                waitFor("restored selection") { lookup("Freefall 远程桌面") != null }
                tap("默认打开 Freefall")
                waitFor("restore listening preference") {
                    lookup("Skydive 远程桌面") != null && items().any { it.isCheckable && it.isEnabled && it.isChecked }
                }
                assertTrue(prefs.getBoolean("listen.test-A", false))
            }
            assertEquals(0, opened.get())
            tap("Skydive 远程桌面")
            waitFor("single tap opens once") { opened.get() == 1 }
            inst.runOnMainSync { active.value = true }
            waitFor("restore label") { lookup("恢复当前远程桌面") != null }
            tap("默认打开 Freefall")
            waitFor("changing the next default preserves the existing session") {
                prefs.getBoolean("freefall.test-A", false) && lookup("恢复当前远程桌面") != null &&
                    lookup("Freefall 远程桌面") == null
            }
            tap("恢复当前远程桌面")
            waitFor("restore opens once") { opened.get() == 2 }
            inst.runOnMainSync { active.value = false }
            waitFor("next connection") { lookup("Freefall 远程桌面") != null }
        } finally {
            inst.runOnMainSync { activity.finish() }
            app.deleteSharedPreferences(name)
        }
    }

    @Test fun switchToFreefallCancelsPendingSkydiveListeningOnly() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu")
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val starts = java.util.concurrent.atomic.AtomicInteger()
        val cancels = java.util.concurrent.atomic.AtomicInteger()
        val unexpected = java.util.concurrent.atomic.AtomicInteger()
        val ready = java.util.concurrent.atomic.AtomicBoolean()
        val image = ByteArrayOutputStream().use {
            val bitmap = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
            bitmap.compress(Bitmap.CompressFormat.JPEG, 75, it)
            bitmap.recycle()
            it.toByteArray()
        }
        var frame = 0
        val release = kotlinx.coroutines.CompletableDeferred<Unit>()
        val connections = java.util.concurrent.atomic.AtomicInteger()
        fun connection() = SkydiveLink { packet ->
            val op = packet.getString("op")
            if (packet.optBoolean("listen")) starts.incrementAndGet()
            if (op == "cancelListen") {
                cancels.incrementAndGet()
                release.await()
            } else if (op !in setOf("begin", "frame", "end")) unexpected.incrementAndGet()
            JSONObject().put("lease", "switch").apply {
                if (op == "begin") {
                    connections.incrementAndGet()
                    put("state", "pending").put("code", "123456")
                } else {
                    val pending = starts.get() > cancels.get() && !ready.get()
                    val allowed = org.json.JSONArray().put("draft").put("freefall")
                    if (pending) {
                        allowed.put("cancelListen")
                        put("listen", "starting")
                    }
                    if (op == "cancelListen") put("receipt", "cancelled")
                    put("voice", if (ready.get()) "ready" else "input")
                    put("state", "sharing").put("frame", (++frame).toString())
                        .put("binaryJpeg", true).put("jpegBytes", image).put("allowed", allowed)
                    put("freefall", JSONObject().put("app", "editor").put("mode", "dry-run")
                        .put("token", "a").put("state", "idle"))
                }
            }
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Test", false, { connection() }, { error("Unexpected pairing") }, {},
                        autoStart = true, listenOnConnect = true) }
                }
            }
            waitFor("auto listen") { starts.get() == 1 && lookup("Freefall") != null }
            paste("给 Skydive 的草稿")
            tap("Freefall")
            waitFor("cancel pending desktop listening", 4000) { cancels.get() == 1 }
            waitFor("hold until cancellation receipt", 2000) {
                lookup("正在取消 Skydive 的听音请求…") != null && items().none { it.isEditable }
            }
            release.complete(Unit)
            waitFor("Freefall editor") { lookup("editor · 演练") != null }
            assertNull(lookup("给 Skydive 的草稿"))
            paste("给 Freefall 的草稿")
            ready.set(true)
            waitFor("desktop already listening") { lookup("Skydive 仍在听音，手机未向它传音") != null }
            tap("Skydive")
            waitFor("separate drafts") {
                lookup("给 Skydive 的草稿") != null && lookup("给 Freefall 的草稿") == null
            }
            tap("Freefall")
            waitFor("preserve existing listener") { lookup("给 Freefall 的草稿") != null }
            ready.set(false)
            waitFor("listener stopped") { lookup("Skydive 仍在听音，手机未向它传音") == null }
            tap("断开共享")
            tap("重新连接当前电脑")
            waitFor("second connection") { connections.get() == 2 && lookup("Freefall") != null }
            assertEquals("Freefall reconnect requested a new Skydive listener", 1, starts.get())
            waitFor("reconnect stays on the chosen tab") { lookup("editor · 演练") != null }
            assertNull(lookup("给 Freefall 的草稿"))
            assertNull(lookup("给 Skydive 的草稿"))
            tap("断开共享")
            assertEquals(1, starts.get())
            assertEquals(1, cancels.get())
            assertEquals(0, unexpected.get())
        } finally {
            release.complete(Unit)
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun freefallLaunchDoesNotStartSkydiveWhileWaitingForWindows() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu")
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val requests = java.util.concurrent.atomic.AtomicInteger()
        val begins = java.util.concurrent.atomic.AtomicInteger()
        val grant = java.util.concurrent.atomic.AtomicBoolean()
        val image = ByteArrayOutputStream().use {
            val bitmap = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
            bitmap.compress(Bitmap.CompressFormat.JPEG, 75, it)
            bitmap.recycle()
            it.toByteArray()
        }
        fun connect(): SkydiveLink {
            var frame = 0
            return SkydiveLink { packet ->
                val op = packet.getString("op")
                if (packet.has("listen") || op !in setOf("begin", "frame", "end")) requests.incrementAndGet()
                val lease = "session-" + if (op == "begin") begins.incrementAndGet() else begins.get()
                JSONObject().put("lease", lease).apply {
                    if (op == "begin") {
                        put("state", "pending").put("code", "123456")
                    } else {
                        val allowed = org.json.JSONArray().put("draft").put("listen")
                        put("state", "sharing").put("frame", (++frame).toString())
                            .put("binaryJpeg", true).put("jpegBytes", image).put("allowed", allowed)
                        if (grant.get()) {
                            allowed.put("freefall")
                            put("freefall", JSONObject().put("app", "editor").put("mode", "dry-run")
                                .put("token", "a").put("state", "idle"))
                        }
                    }
                }
            }
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Test", false, ::connect, { error("Unexpected pairing") }, {},
                        autoStart = true, listenOnConnect = true, startFreefall = true) }
                }
            }
            waitFor("first desktop frame") { lookup("电脑共享画面") != null }
            assertEquals("unexpected Skydive listening request", 0, requests.get())
            waitFor("missing grant") { lookup("电脑尚未提供 Freefall") != null && items().none { it.isEditable } }
            grant.set(true)
            waitFor("late approval") { lookup("editor · 演练") != null }
            paste("仅在演练里输入")
            waitFor("draft visible") { lookup("仅在演练里输入") != null }
            tap("最小化远程桌面")
            tap("恢复 Freefall 远程桌面")
            waitFor("restore without new session") { lookup("仅在演练里输入") != null }
            assertEquals(1, begins.get())
            grant.set(false)
            waitFor("explicit fallback") {
                lookup("电脑尚未提供 Freefall") != null && lookup("仅在演练里输入") == null && items().none { it.isEditable }
            }
            tap("Skydive")
            waitFor("Skydive selected intentionally") { items().any { it.isEditable && it.text.isNullOrEmpty() } }
            tap("断开共享")
            grant.set(true)
            tap("重新连接当前电脑")
            waitFor("reconnect stays in Freefall") { begins.get() == 2 && lookup("editor · 演练") != null }
            assertEquals(0, requests.get())
            tap("断开共享")
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun windowsReplyPreviewClearsOnCompleteReplyAndRevocation() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu")
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val phase = java.util.concurrent.atomic.AtomicInteger()
        val jpeg = ByteArrayOutputStream().use {
            val image = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
            image.compress(Bitmap.CompressFormat.JPEG, 75, it)
            image.recycle()
            it.toByteArray()
        }
        var frame = 0
        val link = SkydiveLink { packet ->
            check(packet.getString("op") in listOf("begin", "frame", "end"))
            val current = phase.get()
            val target = JSONObject().put("app", "test").put("mode", "dry-run")
                .put("token", "reply-$current").put("state", if (current == 2) "idle" else "planned")
            if (current == 0) target.put("lastReply", "检查结果").put("replyPreview", true)
            if (current == 1) target.put("lastReply", "检查结束")
            if (current >= 3) target.put("state", "failed").put("reason", "repeatInput")
            if (current == 4) target.put("mode", "background")
            JSONObject().put("state", "sharing").put("lease", "demo").put("frame", (++frame).toString())
                .put("binaryJpeg", true).put("jpegBytes", jpeg).put("allowed", org.json.JSONArray().put("freefall"))
                .put("freefall", target)
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Test", false, { link }, { error("Unexpected pairing") }, {}, autoStart = true) }
                }
            }
            tap("Freefall")
            val preview = "Freefall 回复 · 仅显示首行"
            waitFor("first line") { lookup(preview) != null && lookup("检查结果") != null }
            phase.set(1)
            waitFor("full reply") { lookup("Freefall 回复") != null && lookup("检查结束") != null && lookup(preview) == null }
            phase.set(2)
            waitFor("cleared") { lookup("检查结束") == null && lookup("Freefall 回复") == null && items().any { it.isEditable } }
            assertTrue(items().filter { it.isEditable }.all { it.text?.toString().orEmpty().isEmpty() })
            phase.set(3)
            waitFor("dry-run did not type") { lookup("演练计划重复输入相同文字，已停止，没有点击或输入") != null }
            phase.set(4)
            waitFor("background may have typed") { lookup("已停止，可能已重复输入。请先核对电脑内容，勿直接重发") != null }
            tap("断开共享")
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun interruptedFreefallShowsOnlyConfirmedProgressAfterReconnect() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu")
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val image = ByteArrayOutputStream().use {
            val bitmap = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
            bitmap.compress(Bitmap.CompressFormat.JPEG, 75, it)
            bitmap.recycle()
            it.toByteArray()
        }
        val sessions = java.util.concurrent.atomic.AtomicInteger()
        val controls = java.util.concurrent.ConcurrentLinkedQueue<String>()
        val polling = kotlinx.coroutines.CompletableDeferred<Unit>()
        val disconnect = kotlinx.coroutines.CompletableDeferred<Unit>()
        fun connection(): SkydiveLink {
            val attempt = sessions.incrementAndGet()
            var frame = 0
            val stopping = attempt == 2
            return SkydiveLink { packet ->
                val op = packet.getString("op")
                if (op !in setOf("begin", "frame", "end")) controls.add(op)
                if (attempt == 3 && op == "frame") {
                    polling.complete(Unit)
                    disconnect.await()
                    throw java.io.IOException("broken pipe")
                }
                if (op == "freefall") throw java.io.IOException("broken pipe")
                val stopped = op == "freefallStop"
                JSONObject().put("state", "sharing").put("lease", "test-$attempt").put("frame", (++frame).toString())
                    .put("binaryJpeg", true).put("jpegBytes", if (stopped) byteArrayOf(1) else image)
                    .put("receipt", if (stopped) "freefallStopped" else "")
                    .put("allowed", org.json.JSONArray().put(if (stopping) "freefallStop" else "freefall"))
                    .put("freefall", JSONObject().put("app", "editor").put("mode", "background")
                        .put("token", "control").put("state", if (stopping) "running" else "idle"))
            }
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Test", false, { connection() }, { error("Unexpected pairing") },
                        {}, autoStart = true, startFreefall = true) }
                }
            }
            waitFor("editor") { items().any { it.isEditable && it.isEnabled } }
            paste("翻一页")
            tap("核对指令")
            tap("确认")
            waitFor("disconnected during command") { lookup("重新连接当前电脑") != null }
            val first = items().joinToString { it.text?.toString().orEmpty() }
            tap("重新连接当前电脑")
            tap("停止 Freefall")
            waitFor("lost stop image") { lookup("重新连接当前电脑") != null }
            val second = items().joinToString { it.text?.toString().orEmpty() }
            tap("重新连接当前电脑")
            waitFor("blank after reconnect") { items().any { it.isEditable && it.isEnabled } && lookup("翻一页") == null }
            // A tap while the previous poll is outstanding never reached the socket.
            waitFor("poll in flight") { polling.isCompleted }
            paste("打开目录")
            tap("核对指令")
            tap("确认")
            waitFor("queued") { lookup("正在等待电脑确认…") != null }
            disconnect.complete(Unit)
            waitFor("dropped poll") { lookup("重新连接当前电脑") != null }
            assertTrue(items().any { it.text?.toString()?.contains("指令尚未发出") == true })
            assertEquals(listOf("freefall", "freefallStop"), controls.toList())
            assertTrue(first, "未能确认" in first && "未自动重发" in first && "broken pipe" !in first)
            assertTrue(second, "已接收停止请求" in second && "已停止" !in second)
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun activeFreefallDisconnectExplainsOutstandingWorkWithoutRestartingIt() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu")
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val image = ByteArrayOutputStream().use {
            val bitmap = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
            bitmap.compress(Bitmap.CompressFormat.JPEG, 75, it)
            bitmap.recycle()
            it.toByteArray()
        }
        val sessions = java.util.concurrent.atomic.AtomicInteger()
        val interrupt = java.util.concurrent.atomic.AtomicInteger()
        val unexpected = java.util.concurrent.atomic.AtomicInteger()
        fun connection(): SkydiveLink {
            val attempt = sessions.incrementAndGet()
            var frame = 0
            return SkydiveLink { packet ->
                val op = packet.getString("op")
                if (op !in setOf("begin", "frame", "end") || packet.optBoolean("listen")) unexpected.incrementAndGet()
                if (op == "frame" && interrupt.get() == attempt) throw java.io.IOException("test disconnect")
                JSONObject().put("state", "sharing").put("lease", "test-$attempt").put("frame", (++frame).toString())
                    .put("binaryJpeg", true).put("jpegBytes", image).put("allowed", org.json.JSONArray())
                    .put("freefall", JSONObject().put("app", "editor").put("token", "control").put("state", "running")
                        .put("mac", attempt == 4).put("mode", if (attempt == 3) "dry-run" else "background"))
            }
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Test", false, { connection() }, { error("Unexpected pairing") },
                        {}, autoStart = true, startFreefall = true, listenOnConnect = true) }
                }
            }
            val notices = listOf("Windows 会尝试停止本次 Freefall 任务", "未能确认 Freefall 任务是否已停止",
                "演练不会点击或输入", "已提交的 Freefall 任务可能继续运行")
            for ((index, notice) in notices.withIndex()) {
                if (index != 0) tap("重新连接当前电脑")
                waitFor("running") { lookup(if (index == 2) "正在演练，不会点击或输入" else "正在处理") != null }
                if (index == 0) tap("断开共享") else interrupt.set(index + 1)
                waitFor("disconnect: $notice") {
                    lookup("重新连接当前电脑") != null && items().any { it.text?.toString()?.contains(notice) == true }
                }
            }
            assertEquals(4, sessions.get())
            assertEquals(0, unexpected.get())
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun waitForFreefallExitBeforeOfferingAnotherCommand() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu")
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val stops = java.util.concurrent.atomic.AtomicInteger()
        val replaced = java.util.concurrent.atomic.AtomicBoolean()
        val replacementFrames = java.util.concurrent.atomic.AtomicInteger()
        val exited = java.util.concurrent.atomic.AtomicBoolean()
        val submitted = java.util.concurrent.atomic.AtomicBoolean()
        val timedOut = java.util.concurrent.atomic.AtomicBoolean()
        val ended = java.util.concurrent.atomic.AtomicBoolean()
        val jpeg = ByteArrayOutputStream().use {
            val image = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
            image.compress(Bitmap.CompressFormat.JPEG, 75, it)
            image.recycle()
            it.toByteArray()
        }
        var frame = 0
        val link = SkydiveLink { packet ->
            val receipt = when (packet.getString("op")) {
                "begin", "frame" -> ""
                "end" -> { ended.set(true); "" }
                "freefall" -> {
                    check(exited.get() && packet.getString("text") == "翻一页")
                    check(submitted.compareAndSet(false, true))
                    "freefallStarted"
                }
                "freefallStop" -> {
                    check(packet.getString("freefallToken") == "command-" + stops.get())
                    if (stops.incrementAndGet() == 1) "freefallStopFailed" else "freefallStopped"
                }
                else -> error("Unexpected submission")
            }
            val state = when {
                receipt == "freefallStarted" -> "running"
                timedOut.get() -> "timeout"
                submitted.get() -> "stopping"
                exited.get() -> "stopped"
                stops.get() == 0 -> "running"
                stops.get() == 1 -> "stopFailed"
                else -> "stopping"
            }
            val buttons = org.json.JSONArray()
            if (state == "stopped" || state == "timeout") buttons.put("freefall")
            else if (state != "stopping") buttons.put("freefallStop")
            JSONObject().put("state", "sharing").put("lease", "demo").put("frame", (++frame).toString())
                .put("binaryJpeg", true).put("jpegBytes", jpeg).put("allowed", buttons).put("receipt", receipt)
                .put("freefall", JSONObject().put("app", "test").put("mode", "background")
                    .put("draftScope", "same-approval").put("commandRef", if (submitted.get()) "new" else "old")
                    .put("token", when {
                        !replaced.get() -> "previous"
                        submitted.get() -> "new-$state"
                        else -> "command-" + stops.get()
                    }).put("state", state)).also {
                    if (it.getJSONObject("freefall").getString("token") == "command-0") replacementFrames.incrementAndGet()
                }
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Test", false, { link }, { error("Unexpected pairing") }, {}, autoStart = true) }
                }
            }
            tap("Freefall")
            waitFor("first stop button") { lookup("停止 Freefall") != null }
            val button = android.graphics.Rect().also { lookup("停止 Freefall")!!.getBoundsInScreen(it) }
            val down = SystemClock.uptimeMillis()
            fun touch(action: Int) {
                val event = android.view.MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                    button.exactCenterX(), button.exactCenterY(), 0)
                event.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                try { assertTrue(ui.injectInputEvent(event, true)) } finally { event.recycle() }
            }
            // The visible label stays identical while a new task takes the old one's place.
            touch(android.view.MotionEvent.ACTION_DOWN)
            try {
                replaced.set(true)
                waitFor("new task while pressed") { replacementFrames.get() >= 2 }
            } finally {
                touch(android.view.MotionEvent.ACTION_UP)
            }
            val afterUp = replacementFrames.get()
            waitFor("no stop sent to replacement") { stops.get() > 0 || replacementFrames.get() > afterUp }
            assertEquals(0, stops.get())
            tap("停止 Freefall")
            waitFor("stop rejected") { lookup("重试停止") != null }
            assertFalse(items().any { it.isEditable })
            tap("重试停止")
            waitFor("pending exit") { lookup("正在等待电脑确认 Freefall 已退出") != null }
            assertFalse(items().any { it.isEditable })
            assertNull(lookup("重试停止"))
            exited.set(true)
            waitFor("editor after exit") {
                lookup("已停止，请核对电脑画面") != null && items().any { it.isEditable && it.isEnabled }
            }
            assertEquals(2, stops.get())
            paste("翻一页")
            tap("核对指令")
            tap("确认")
            waitFor("watchdog stopping") {
                submitted.get() && lookup("正在等待电脑确认 Freefall 已退出") != null && lookup("找回指令") == null
            }
            timedOut.set(true)
            waitFor("can recover after watchdog") { lookup("找回指令") != null }
            val beforeRecovery = captureEditorCommit()
            tap("找回指令")
            waitFor("recovered after watchdog") { lookup("翻一页") != null }
            inst.runOnMainSync { beforeRecovery(androidx.compose.ui.text.AnnotatedString("找回之前的指令")) }
            inst.waitForIdleSync()
            ui.waitForIdle(200, 3000)
            assertTrue(items().any { it.isEditable && it.text?.toString() == "翻一页" })
            paste("向下翻一页")
            waitFor("edit restored command") { lookup("向下翻一页") != null }
            paste("翻一页")
            waitFor("original command") { lookup("翻一页") != null }
            tap("核对指令")
            waitFor("caution for uncertain result") {
                items().any { it.text?.toString()?.contains("避免重复执行") == true }
            }
            tap("取消")
            tap("断开共享")
            waitFor("closed") { ended.get() }
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun screenOffDisposesPhoneDictationAndIgnoresLateResult() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu" && android.os.Build.MODEL.startsWith("sdk_gphone"))
        assumeTrue(!app.getSystemService(android.app.KeyguardManager::class.java).isDeviceSecure)
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val power = app.getSystemService(android.os.PowerManager::class.java)
        val paused = java.util.concurrent.CountDownLatch(1)
        val saved = androidx.compose.runtime.mutableStateOf(FreefallDraft("原文"))
        val engine = object : PhoneSpeech {
            lateinit var callback: android.speech.RecognitionListener
            var starts = 0
            var closes = 0
            override fun start(listener: android.speech.RecognitionListener) {
                callback = listener
                starts++
                listener.onReadyForSpeech(null)
            }
            override fun finish() = error("not asked to finish")
            override fun close() { closes++ }
        }
        fun key(name: String) {
            android.os.ParcelFileDescriptor.AutoCloseInputStream(
                ui.executeShellCommand("input keyevent $name")
            ).use { it.readBytes() }
        }
        try {
            inst.runOnMainSync {
                activity.lifecycle.addObserver(androidx.lifecycle.LifecycleEventObserver { _, event ->
                    if (event == androidx.lifecycle.Lifecycle.Event.ON_PAUSE && engine.starts == 1) {
                        // Deliver a queued result before a new composition can hide the editor.
                        engine.callback.onResults(Bundle().apply {
                            putStringArrayList(android.speech.SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("迟到的回答"))
                        })
                        paused.countDown()
                    }
                })
                activity.setContent {
                    MaterialTheme {
                        FreefallCard(FreefallTarget("notepad", "dry-run", "one", "idle", false, ""),
                            false, true, saved.value, { saved.value = it }, { error("hidden draft") },
                            { error("unexpected confirmation") }, { error("unexpected stop") }, null, null, {},
                            phoneSource = { engine }) { error("no microphone in this test") }
                    }
                }
            }
            tap("听写")
            waitFor("phone recognizer listening") { lookup("转文字") != null }
            key("KEYCODE_SLEEP")
            assertTrue(paused.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertFalse(power.isInteractive)
            assertEquals(1, engine.closes)
            assertEquals("原文", saved.value.text)
            key("KEYCODE_WAKEUP")
            waitFor("wake with original draft") {
                power.isInteractive && lookup("听写") != null && items().any { it.isEditable && it.text?.toString() == "原文" }
            }
            assertEquals(1, engine.starts)
            assertEquals(1, engine.closes)
        } finally {
            if (!power.isInteractive) key("KEYCODE_WAKEUP")
            inst.runOnMainSync { activity.finishAndRemoveTask() }
        }
    }

    @Test fun stalledPhoneDictationReleasesTheEditorAndRejectsLateWords() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu" && android.os.Build.MODEL.startsWith("sdk_gphone"))
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        class FakePhone : PhoneSpeech {
            lateinit var callbacks: android.speech.RecognitionListener
            var finishes = 0
            var closes = 0
            override fun start(listener: android.speech.RecognitionListener) { callbacks = listener }
            override fun finish() { finishes++ }
            override fun close() { closes++ }
            fun words(text: String) = callbacks.onResults(Bundle().apply {
                putStringArrayList(android.speech.SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf(text))
            })
        }
        val engines = mutableListOf<FakePhone>()
        val saved = androidx.compose.runtime.mutableStateOf(FreefallDraft("保留原文"))
        val target = androidx.compose.runtime.mutableStateOf(FreefallTarget("notepad", "dry-run", "one", "idle", false, ""))
        fun editor(text: String) = items().any { it.isEditable && it.isEnabled && it.text?.toString() == text }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme {
                        FreefallCard(target.value, false, true, saved.value, { saved.value = it }, { error("hidden draft") },
                            { error("unexpected confirmation") }, { error("unexpected stop") }, null, null, {},
                            phoneSource = { FakePhone().also { engines.add(it) } }) { error("no microphone in this test") }
                    }
                }
            }
            tap("听写")
            waitFor("phone started") { lookup("取消听写") != null }
            waitFor("silent recognizer released editor", 15000L) { editor("保留原文") && lookup("听写") != null }
            inst.runOnMainSync {
                assertEquals(1, engines.single().closes)
                engines.first().words("过期回答")
                assertEquals("保留原文", saved.value.text)
            }
            waitFor("startup timeout") { lookup("手机听写超时，原稿已保留。请重试或改用打字") != null }
            // A late callback from the old recognizer must not finish the retry.
            tap("听写")
            waitFor("retry") { lookup("取消听写") != null }
            inst.runOnMainSync {
                engines.first().callbacks.onEndOfSpeech()
                engines.first().callbacks.onError(android.speech.SpeechRecognizer.ERROR_NO_MATCH)
                engines.first().words("过期回答")
                engines.last().callbacks.onReadyForSpeech(null)
            }
            tap("转文字")
            waitFor("processing") { lookup("手机正在转文字…") != null }
            inst.runOnMainSync {
                val second = engines.last()
                assertEquals(1, second.finishes)
                second.callbacks.onBeginningOfSpeech()
                second.words("下一页")
                second.words("重复")
                assertEquals(1, second.closes)
            }
            waitFor("one result") { editor("保留原文下一页") }
            tap("听写")
            waitFor("third attempt") { lookup("取消听写") != null }
            inst.runOnMainSync { engines.last().callbacks.onEndOfSpeech() }
            waitFor("natural end with no result", 11000L) {
                editor("保留原文下一页") && lookup("手机听写超时，原稿已保留。请重试或改用打字") != null
            }
            tap("听写")
            tap("取消听写")
            waitFor("cancelled") { editor("保留原文下一页") }
            inst.runOnMainSync { engines.last().words("已取消") }
            tap("听写")
            waitFor("new phone attempt") { lookup("取消听写") != null }
            inst.runOnMainSync {
                target.value = target.value.copy(token = "two")
                saved.value = FreefallDraft("新目标")
            }
            waitFor("target changed") { editor("新目标") && lookup("听写") != null }
            inst.runOnMainSync {
                engines.last().words("旧内容")
                assertEquals(5, engines.size)
                assertTrue(engines.all { it.closes == 1 })
                assertEquals("新目标", saved.value.text)
            }
            // Two complete taps in the same UI turn, before Compose replaces the button.
            val bounds = android.graphics.Rect()
            checkNotNull(lookup("听写")).getBoundsInScreen(bounds)
            inst.runOnMainSync {
                val origin = IntArray(2)
                activity.window.decorView.getLocationOnScreen(origin)
                repeat(2) {
                    val now = SystemClock.uptimeMillis()
                    for (action in listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP)) {
                        val event = android.view.MotionEvent.obtain(now, now, action,
                            bounds.exactCenterX() - origin[0], bounds.exactCenterY() - origin[1], 0)
                        try { check(activity.dispatchTouchEvent(event)) } finally { event.recycle() }
                    }
                }
            }
            waitFor("fast taps started recognition") { lookup("取消听写") != null }
            inst.runOnMainSync {
                assertEquals("one recognizer per tap burst", 6, engines.size)
                engines.last().callbacks.onBeginningOfSpeech()
            }
            waitFor("listening") { lookup("转文字") != null }
            waitFor("listening with no end callback", 39000L) {
                editor("新目标") && lookup("手机听写超时，原稿已保留。请重试或改用打字") != null
            }
            inst.runOnMainSync { assertTrue(engines.all { it.closes == 1 }) }
        } finally { inst.runOnMainSync { activity.finishAndRemoveTask() } }
    }

    @Test fun declineFreefallMicKeepsShare() {
        assumeTrue(BuildConfig.DEMO && display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu" && android.os.Build.MODEL.startsWith("sdk_gphone"))
        assertFalse(app.hasSkyMicrophone())
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity = inst.startActivitySync(android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val frames = java.util.concurrent.atomic.AtomicInteger()
        val starts = java.util.concurrent.atomic.AtomicInteger()
        val ends = java.util.concurrent.atomic.AtomicInteger()
        val jpeg = ByteArrayOutputStream().use {
            val image = Bitmap.createBitmap(320, 180, Bitmap.Config.ARGB_8888)
            image.compress(Bitmap.CompressFormat.JPEG, 75, it)
            image.recycle()
            it.toByteArray()
        }
        val link = SkydiveLink { packet ->
            when (packet.getString("op")) {
                "begin" -> starts.incrementAndGet()
                "frame" -> Unit
                "end" -> ends.incrementAndGet()
                else -> error("Unexpected command")
            }
            JSONObject().put("state", "sharing").put("lease", "demo").put("frame", frames.incrementAndGet().toString())
                .put("binaryJpeg", true).put("jpegBytes", jpeg).put("allowed", org.json.JSONArray().put("freefall"))
                .put("freefall", JSONObject().put("app","notepad").put("mode","dry-run").put("token","demo")
                    .put("state","idle").put("whisper",true))
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Test", false, { link }, { error("Unexpected pairing") }, {}, autoStart = true) }
                }
            }
            tap("Freefall")
            tap("电脑听写")
            waitFor("system mic permission dialog") {
                ui.windows.any { it.root?.packageName?.toString()?.endsWith(".permissioncontroller") == true }
            }
            assertTrue(ui.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK))
            val denied = "未授权麦克风，仍可打字"
            waitFor("denial feedback") { lookup(denied)?.isVisibleToUser == true }
            val feedback = android.graphics.Rect().also { lookup(denied)!!.getBoundsInScreen(it) }
            val controls = android.graphics.Rect().also { lookup("电脑听写")!!.getBoundsInScreen(it) }
            assertTrue("Feedback must be visible above the controls", feedback.bottom <= controls.top)
            val before = frames.get()
            waitFor("same live share") { frames.get() > before && lookup("电脑听写") != null }
            assertFalse(app.hasSkyMicrophone())
            assertEquals(1, starts.get())
            assertEquals(0, ends.get())
            tap("断开共享")
            waitFor("end") { ends.get() == 1 }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun fullWidthAndVoiceGates() {
        assumeTrue(display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu" && android.os.Build.MODEL.startsWith("sdk_gphone"))
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val intent = android.content.Intent(app, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        val activity = inst.startActivitySync(intent) as MainActivity
        val status = java.util.concurrent.atomic.AtomicReference("denied")
        val starts = java.util.concurrent.atomic.AtomicInteger()
        val cancelled = java.util.concurrent.atomic.AtomicInteger()
        val starting = java.util.concurrent.atomic.AtomicBoolean()
        val staleTap = java.util.concurrent.atomic.AtomicBoolean(true)
        val refreshedPoll = java.util.concurrent.atomic.AtomicBoolean()
        val dropping = java.util.concurrent.atomic.AtomicBoolean(true)
        val interruptOnce = java.util.concurrent.atomic.AtomicBoolean(false)
        val streams = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
        val silentMic = BuildConfig.DEMO && args.getString("silentMic") == "yes"
        val audio = java.util.concurrent.atomic.AtomicInteger()
        val stops = java.util.concurrent.atomic.AtomicInteger()
        val begins = java.util.concurrent.atomic.AtomicInteger()
        val visited = androidx.compose.runtime.mutableStateOf(false)
        val lowFrames = java.util.concurrent.atomic.AtomicInteger()
        val retries = java.util.concurrent.atomic.AtomicInteger()
        val unavailable = java.util.concurrent.atomic.AtomicBoolean()
        val buttonId = "abcd".repeat(8)
        val paused = java.util.concurrent.atomic.AtomicBoolean()
        val resumed = java.util.concurrent.atomic.AtomicInteger()
        val frames = listOf(960, 1280, 1920, 2560, 3840).associateWith { width ->
            ByteArrayOutputStream().use {
                val bitmap = Bitmap.createBitmap(width, width*9/16, Bitmap.Config.ARGB_8888)
                bitmap.eraseColor(Color.BLUE)
                if (width == 3840) {
                    val canvas = android.graphics.Canvas(bitmap)
                    val ink = android.graphics.Paint().apply { color = Color.WHITE; textSize = 26f }
                    canvas.drawText("Skydive 4K", 10f, 40f, ink)
                    // Noise in just one tile forces chunking on both software and hardware codecs.
                    val random = java.util.Random(42)
                    val tile = IntArray(1024 * 512) { Color.rgb(random.nextInt(256), random.nextInt(256), random.nextInt(256)) }
                    bitmap.setPixels(tile, 0, 1024, 0, 80, 1024, 512)
                }
                bitmap.compress(Bitmap.CompressFormat.JPEG, 86, it)
                bitmap.recycle()
                it.toByteArray()
            }
        }
        check(frames.getValue(3840).size in 270001..1620000) { "4K fixture size ${frames.getValue(3840).size}" }
        var index = 0
        var previousEdge = 0
        val link = SkydiveLink { packet ->
            when (packet.getString("op")) {
                "begin", "frame", "end", "listen", "cancelListen", "retry", "resume" -> {
                    if (packet.getString("op") == "begin") begins.incrementAndGet()
                    if (packet.optInt("maxEdge") == 960) lowFrames.incrementAndGet()
                    if (packet.getString("op") == "resume") {
                        check(paused.compareAndSet(true, false))
                        check(packet.getString("retryToken") == buttonId && !packet.has("text") && !packet.has("listen"))
                        resumed.incrementAndGet()
                    }
                    if (packet.getString("op") == "retry") {
                        check(unavailable.compareAndSet(true, false))
                        check(packet.getString("retryToken") == buttonId && !packet.has("text") && !packet.has("listen"))
                        retries.incrementAndGet()
                    }
                    val refreshed = packet.getString("op") == "listen" && staleTap.getAndSet(false)
                    when (packet.getString("op")) {
                        "listen" -> if (!refreshed) { check(starting.compareAndSet(false, true)); starts.incrementAndGet() }
                        "cancelListen" -> { starting.set(false); cancelled.incrementAndGet() }
                    }
                    val canRetry = unavailable.get()
                    val canResume = paused.get()
                    val voice = if (canRetry || canResume) "input" else if (refreshed) "ready" else status.get()
                    if (!staleTap.get() && packet.getString("op") == "frame") refreshedPoll.set(true)
                    val allowed = org.json.JSONArray()
                    if (canResume) allowed.put("resume")
                    else if (canRetry) allowed.put("retry")
                    else if (voice == "input") allowed.put(if (starting.get()) "cancelListen" else "listen")
                    val edge = packet.optInt("maxEdge",1280)
                    val jpeg = frames.getValue(edge)
                    val same = previousEdge == edge
                    previousEdge = edge
                    JSONObject().put("state","sharing").put("lease","fixture").put("voice",voice)
                        .put("retryToken", if (canRetry || canResume) buttonId else "")
                        .put("pausedQuota", if (canResume) 50 else 0)
                        .put("receipt", if (refreshed) "changed" else "")
                        .put("frame", (++index).toString()).put("allowed",allowed)
                        .apply {
                            if (same) put("unchanged", true)
                            else put("binaryJpeg",true).put("parts", (jpeg.size+269999)/270000)
                                .put("jpegBytes", jpeg.copyOfRange(0, minOf(jpeg.size,270000)))
                        }
                }
                "piece" -> {
                    check(!packet.has("text") && !packet.has("listen") && !packet.has("retryToken"))
                    val part = packet.getInt("piece")
                    val jpeg = frames.getValue(previousEdge)
                    JSONObject().put("state","sharing").put("lease","fixture").put("frame",index.toString())
                        .put("piece",part).put("binaryJpeg",true)
                        .put("jpegBytes",jpeg.copyOfRange(270000*part,minOf(jpeg.size,270000*(part+1))))
                }
                "voiceClose" -> { stops.incrementAndGet(); JSONObject() }
                "voiceOpen", "voice" -> {
                    check(silentMic)
                    val opening = packet.getString("op") == "voiceOpen"
                    if (opening) check(streams.add(packet.getString("stream")))
                    if (packet.getString("op") == "voice") {
                        check(packet.getString("pcm").length == 2560)
                        if (interruptOnce.compareAndSet(true, false)) error("语音已断开")
                        audio.incrementAndGet()
                    }
                    JSONObject().put("stream",packet.getString("stream")).put("n",packet.getLong("n"))
                        .put("skipped", !opening && dropping.get())
                }
                else -> error("Unexpected packet")
            }
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme {
                        androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.fillMaxSize(),
                            contentAlignment = androidx.compose.ui.Alignment.Center) {
                            androidx.compose.material3.Button(onClick = { visited.value = true }) {
                                androidx.compose.material3.Text(if (visited.value) "测试对话" else "测试列表")
                            }
                            SkydiveDialog("Test",false,{ link },{ error("Unexpected pairing") },{},autoStart=true)
                        }
                    }
                }
            }
            waitFor("preview") { lookup("电脑共享画面") != null }
            fun bounds(): android.graphics.Rect {
                val rect = android.graphics.Rect()
                checkNotNull(lookup("电脑共享画面")).getBoundsInScreen(rect)
                return rect
            }
            val normal = bounds()
            assertEquals(0, normal.left)
            assertEquals(activity.windowManager.currentWindowMetrics.bounds.width(), normal.width())
            if (normal.width() < activity.windowManager.currentWindowMetrics.bounds.height() / 2)
                assertTrue(kotlin.math.abs(normal.height() - normal.width() * 9 / 16) <= 1)
            assertNull(lookup("开启语音"))
            fun checkRetry(count: Int) {
                unavailable.set(true)
                waitFor("unavailable panel") { lookup("重试") != null }
                assertNull(lookup("开启语音"))
                assertEquals(count - 1, retries.get())
                tap("重试")
                waitFor("explicit retry") { retries.get() == count && lookup("重试") == null }
                assertEquals(0, starts.get())
                assertEquals(0, audio.get())
            }
            assertNull(lookup("放大面板"))
            assertNull(lookup("手机常亮"))
            tap("最小化远程桌面")
            waitFor("floating window") { lookup("恢复 Skydive 远程桌面") != null && lookup("断开共享") == null }
            fun bubble() = android.graphics.Rect().also { lookup("恢复 Skydive 远程桌面")?.getBoundsInScreen(it) }
            if (display == 0 && args.getString("isolatedAvd") == "yes") {
                // Accessibility can see the new node before the old dialog has
                // released input, or before the first layout has placed it.
                // Require a focused window and stable non-empty bounds before
                // injecting the one drag. Never retry an ignored gesture.
                val origin = android.graphics.Rect()
                waitFor("focused, positioned floating button") {
                    val node = lookup("恢复 Skydive 远程桌面") ?: return@waitFor false
                    val bounds = android.graphics.Rect().also { node.getBoundsInScreen(it) }
                    val ready = node.isVisibleToUser && node.window?.isFocused == true &&
                        !bounds.isEmpty && bounds == origin && bounds.centerX() > normal.width() / 2
                    origin.set(bounds)
                    ready
                }
                val x = origin.centerX()
                val y = origin.centerY()
                ui.executeShellCommand("input swipe $x $y ${x / 3} $y 420").use {
                    java.io.FileInputStream(it.fileDescriptor).readBytes()
                }
                waitFor("floating button drag from $origin") { val b = bubble(); !b.isEmpty && b.centerX() < x * .75 }
                assertNull(lookup("断开共享"))
            }
            tap("测试列表")
            waitFor("chat behind floating window") { lookup("测试对话") != null }
            tap("恢复 Skydive 远程桌面")
            waitFor("same desktop") { lookup("断开共享") != null }
            assertEquals(1, begins.get())
            tap("连接详情")
            waitFor("details") { lookup("收起连接详情") != null }
            tap("收起连接详情")
            for ((selected, option, size) in listOf(
                Triple("自动","高清","1920 × 1080"), Triple("高清","流畅","960 × 540"),
                Triple("流畅","标准","1280 × 720"), Triple("标准","2K","2560 × 1440"),
                Triple("2K","4K","3840 × 2160"), Triple("4K","自动","1280 × 720")
            )) {
                tap("画质 · $selected")
                tap(option)
                waitFor("quality $option") { lookup(size) != null && lookup("画质 · $option") != null }
            }
            paused.set(true)
            waitFor("paused") { lookup("已暂停 · 本周剩余 50%") != null && lookup("继续") != null }
            assertNull(lookup("重试"))
            assertNull(lookup("开启语音"))
            assertEquals(0, resumed.get())
            tap("继续")
            waitFor("resume") { resumed.get() == 1 && lookup("继续") == null }
            checkRetry(1)
            assertEquals(1, resumed.get())
            status.set(if (silentMic) "input" else "ready")
            waitFor("voice") { lookup("开启语音") != null }
            tap("切换全屏")
            waitFor("fullscreen") {
                val window = activity.windowManager.currentWindowMetrics.bounds
                lookup("断开共享") == null && lookup("电脑共享画面") != null &&
                    window.width() > window.height() && bounds() == window
            }
            assertNotNull(lookup("开启语音"))
            checkRetry(2)
            waitFor("voice after retry") { lookup("开启语音") != null }
            if (activity.resources.displayMetrics.widthPixels > activity.resources.displayMetrics.heightPixels * 2) {
                tap("完整画面")
                tap("铺满屏幕")
            }
            if (silentMic) {
                assertTrue(activity.hasSkyMicrophone())
                tap("开启语音")
                waitFor("stale mic request refreshed without capture") { lookup("画面已刷新，请重新点「开启语音」") != null }
                waitFor("input status returned") { refreshedPoll.get() && lookup("开启语音") != null }
                assertEquals(0, starts.get())
                assertEquals(0, audio.get())
                tap("开启语音")
                waitFor("desktop start") { starts.get() == 1 && lookup("连接中 · 取消") != null }
                assertEquals(0, audio.get())
                tap("连接中 · 取消")
                waitFor("cancelled") { cancelled.get() == 1 && lookup("开启语音") != null }
                assertEquals(0, audio.get())
                tap("开启语音")
                waitFor("second desktop start") { starts.get() == 2 }
                assertNull(lookup("正在听音"))
                assertEquals(0, audio.get())
                status.set("ready")
                waitFor("skipped audio") { audio.get() >= 3 }
                assertNull(lookup("正在听音"))
                dropping.set(false)
                waitFor("audio capture") { audio.get() >= 5 && lookup("正在听音") != null }
                tap("切换全屏")
                waitFor("portrait listening") { lookup("断开共享") != null && lookup("正在听音") != null &&
                    activity.windowManager.currentWindowMetrics.bounds.width() == normal.width() }
                val beforeSwitch = audio.get()
                tap("画质 · 自动")
                tap("4K")
                waitFor("4K while streaming") {
                    lookup("3840 × 2160") != null && lookup("正在听音") != null && audio.get() > beforeSwitch
                }
                val samples = audio.get()
                val polls = lowFrames.get()
                tap("最小化远程桌面")
                waitFor("minimized voice") {
                    lookup("恢复 Skydive 远程桌面") != null && audio.get() > samples && lowFrames.get() > polls
                }
                tap("恢复 Skydive 远程桌面")
                waitFor("restored 4K voice") { lookup("3840 × 2160") != null && lookup("正在听音") != null }
                assertEquals(1, begins.get())
                assertEquals(1, streams.size)
                assertEquals(0, stops.get())
                tap("传音中 · 关闭")
                waitFor("stop") { stops.get() == 1 && lookup("正在听音") == null }
                val halted = audio.get()
                SystemClock.sleep(250)
                assertEquals(halted,audio.get())
                tap("开启语音")
                waitFor("second capture") { audio.get() > halted }
                assertEquals(2, starts.get())
                interruptOnce.set(true)
                waitFor("automatic retry") { streams.size == 3 && stops.get() == 2 && lookup("正在听音") != null }
                assertEquals(2, starts.get())
                tap("切换全屏")
                waitFor("landscape listening") { lookup("断开共享") == null && lookup("正在听音") != null }
            }
            status.set("busy")
            waitFor("mic blocked") { lookup("开启语音") == null }
            if (silentMic) waitFor("revoked") { stops.get() == 3 }
            waitFor("no false listening after revoke") { lookup("正在听音") == null }
            tap("切换全屏")
            waitFor("return") { lookup("断开共享") != null }
            tap("断开共享")
            waitFor("end") { lookup("电脑共享画面") == null && lookup("远程桌面已断开") != null }
            SystemClock.sleep(450)
            assertNull(lookup("电脑共享画面"))
            assertNull(lookup("正在听音"))
        } finally { inst.runOnMainSync { activity.finishAndRemoveTask() } }
    }

    // Run with skydive-phone.cjs --temporary --view-only over an isolated
    // emulator reverse port. Never pair the demo or send a control action.
    @Test fun temporaryDirectPreviewLeavesPairingAlone() {
        val port = args.getString("skyFixturePort")?.toIntOrNull()
        assumeTrue(BuildConfig.DEMO && app.packageName == "vip.fengzhu.bridge.demo" &&
            display == 0 && args.getString("isolatedAvd") == "yes" && port != null &&
            android.os.Build.HARDWARE == "ranchu" && android.os.Build.MODEL.startsWith("sdk_gphone"))
        val offer = Socket("127.0.0.1", requireNotNull(port)).use { sock ->
            sock.soTimeout = 12000
            sock.getInputStream().bufferedReader().readLine()
        }
        assertEquals("Skydive test", DirectQr.decode(offer).getString("pcName"))
        val repo = app.repository
        val pairedBefore = repo.directMode()
        val link = repo.temporarySkydive(offer)
        runBlocking {
            try {
                assertEquals("pending", link.next().getString("state"))
                var screen: androidx.compose.ui.graphics.ImageBitmap? = null
                var patches = 0
                var unchanged = 0
                repeat(13) {
                    val frame = link.next()
                    assertEquals("sharing", frame.getString("state"))
                    assertEquals(0, frame.getJSONArray("allowed").length())
                    if (frame.has("patch")) patches++
                    if (frame.optBoolean("unchanged")) unchanged++
                    val image = decodeSkyScreen(frame, screen)
                    assertEquals(1280, image.width)
                    assertEquals(720, image.height)
                    screen = image
                    kotlinx.coroutines.delay(220)
                }
                assertEquals(1, patches)
                assertTrue(unchanged > 0)
            } finally { link.close() }
        }
        assertEquals(pairedBefore, repo.directMode())
    }

    @Test fun directScreenAndDraft() {
        val port = args.getString("skyFixturePort")?.toIntOrNull()
        val isolatedAvd = display == 0 && args.getString("isolatedAvd") == "yes" &&
            android.os.Build.HARDWARE == "ranchu" && android.os.Build.MODEL.startsWith("sdk_gphone")
        assumeTrue(BuildConfig.DEMO && app.packageName == "vip.fengzhu.bridge.demo" &&
            (display > 0 || isolatedAvd) && port != null)
        checkRegionDecode()
        val repo = app.repository
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        runBlocking { repo.recoverSessionOnStartup() }
        val command = "am start --display $display -n ${app.packageName}/vip.fengzhu.bridge.MainActivity"
        android.os.ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command)).use { it.readBytes() }
        var current: MainActivity? = null
        waitFor("activity") {
            inst.runOnMainSync {
                current = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED)
                    .filterIsInstance<MainActivity>().firstOrNull { it.display?.displayId == display }
            }
            current != null
        }
        val activity = requireNotNull(current)
        try {
            val offer = Socket("127.0.0.1", requireNotNull(port)).use { sock ->
                sock.soTimeout = 12000
                sock.getInputStream().bufferedReader().readLine()
            }
            assertEquals("Skydive test", DirectQr.decode(offer).getString("pcName"))
            runBlocking { repo.pairFromQr(offer) }
            inst.runOnMainSync {
                activity.setContent {
                    MaterialTheme { SkydiveDialog("Skydive test", repo.directMode(), repo::skydiveLink, { error("Unexpected pairing") }, {}) }
                }
            }
            tap("申请共享屏幕")
            waitFor("consent") { lookup("等待电脑允许共享") != null }
            waitFor("frame") { lookup("电脑共享画面") != null }
            assertNull("Offline demo must not auto-start the reminder service", repo.threadNotificationSink)
            assertNull(lookup("发送"))
            assertNull(lookup("请求停止"))
            tap("切换全屏")
            tap("切换全屏")
            tap("打开 Skydive")
            waitFor("confirm") { lookup("打开电脑上的 Skydive？") != null }
            tap("取消")
            waitFor("edit") { items().any { it.isEditable } }
            val input = items().first { it.isEditable }
            assertTrue(input.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "帮我看一下这张表")
            }))
            waitFor("draft text") { lookup("帮我看一下这张表") != null }
            tap("发到电脑草稿")
            waitFor("draft ack") { lookup("草稿已送到电脑共享窗，尚未交给 Skydive") != null }
            assertNull(lookup("打开 Skydive"))
            assertNull(lookup("放大面板"))
            assertNull(lookup("查看桌面"))
            // The loopback fixture has no native panel. It records synthetic
            // transitions in order, and fails on extra or out-of-order actions.
            if (args.getString("skyControls") == "synthetic") {
                tap("填入")
                waitFor("fill ack") { lookup("已填入输入框，请核对内容再发送") != null }
                tap("发送")
                waitFor("confirm send") { lookup("发送给 Skydive？") != null }
                tap("取消")
                waitFor("cancel send") { lookup("发送给 Skydive？") == null }
                assertNull(lookup("请求停止"))
                tap("发送")
                tap("确认")
                waitFor("send ack") { lookup("已点击发送，请在画面中核对回复") != null }
                tap("请求停止")
                waitFor("stop ack") { lookup("已请求停止，请核对电脑上的任务和麦克风") != null }
                assertNull(lookup("请求停止"))
            }
            SystemClock.sleep(10500)
            assertNotNull(lookup("电脑共享画面"))
            tap("断开共享")
            waitFor("end") { lookup("申请共享屏幕") != null && lookup("电脑共享画面") == null }
            SystemClock.sleep(700)
            assertNull("Returning to the demo must not start the reminder service", repo.threadNotificationSink)
        } finally {
            inst.runOnMainSync { activity.finishAndRemoveTask() }
            repo.disconnect()
        }
    }
}
