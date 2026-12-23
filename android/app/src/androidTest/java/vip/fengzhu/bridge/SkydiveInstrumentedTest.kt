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
    private fun waitFor(label: String, condition: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + 14000
        do {
            if (condition()) return
            SystemClock.sleep(100)
        } while (SystemClock.elapsedRealtime() < end)
        fail("missing $label, demo controls: " + items().mapNotNull { it.text?.toString()?.take(45) }.take(15).toList())
    }

    private fun tap(label: String) {
        waitFor(label) { lookup(label) != null }
        var node = lookup(label)
        while (node != null && !node.isClickable) node = node.parent
        assertTrue(label, node?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true)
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
            val origin = bubble()
            if (display == 0 && args.getString("isolatedAvd") == "yes") {
                val x = origin.centerX()
                val y = origin.centerY()
                ui.executeShellCommand("input swipe $x $y ${x / 3} $y 420").use {
                    java.io.FileInputStream(it.fileDescriptor).readBytes()
                }
                waitFor("floating button drag") { val b = bubble(); !b.isEmpty && b.centerX() < x * .75 }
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
