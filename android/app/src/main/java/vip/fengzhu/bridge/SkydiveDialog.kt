package vip.fengzhu.bridge

import android.graphics.Bitmap
import android.content.pm.ActivityInfo
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Rect
import android.os.SystemClock
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LifecycleStartEffect
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.selects.onTimeout
import kotlinx.coroutines.selects.select
import org.json.JSONObject

private data class SkyView(val id: String, val image: ImageBitmap, val buttons: Set<String>, val panel: SkyPanel?,
    val status: String, val seconds: Int, val elapsed: Long, val target: String, val voice: String,
    val listen: String, val retryToken: String, val pausedQuota: Int) {
    fun targetFor(op: String) = if (op == "retry" || op == "resume") retryToken else target
}

/** Screen capture of the shared desktop stays blocked unless the user opts in (e.g. to record a demo). */
internal fun skySecurePolicy(allowCapture: Boolean): SecureFlagPolicy =
    if (allowCapture) SecureFlagPolicy.SecureOff else SecureFlagPolicy.SecureOn

internal const val SKY_ALLOW_CAPTURE_KEY = "allowCapture"

internal fun skyListenCause(reply: JSONObject): String {
    val cause = reply.optString("listen")
    return if (cause == "restricted" && reply.optBoolean("helperMissing")) "helper" else cause
}

internal fun skyConsentNote(returning: Boolean, canRemember: Boolean): String = when {
    returning -> "原授权未能复用。请检查电脑是否切换了显示器或分辨率，核对数字后重新选择共享屏幕和权限。"
    canRemember -> "请在电脑核对数字并选择屏幕和权限。「记住手机」仅对这台手机和当前屏幕配置生效。请求一分钟内有效。"
    else -> "请在电脑上核对上方数字并选择屏幕，无需输入数字。请求一分钟内有效。"
}

internal fun skyVoiceNote(voice: String, listen: String, visible: Boolean, status: String): String = when (voice) {
    "ready" -> "电脑已就绪"
    "denied" -> "电脑未授权传音。请在电脑撤销旧授权，重连并允许手机传音。"
    "missing" -> "电脑需要安装 VB-CABLE 才能传音。"
    "busy" -> "虚拟麦克风被其他应用占用。"
    "panel", "input" -> when {
        status == "elsewhere" && !visible && listen in listOf("starting", "manual", "restricted") ->
            "Skydive 在其他屏幕或被遮挡。请把小窗移到共享屏幕，点麦克风开启听音。"
        listen == "starting" -> "正在唤起电脑听音…"
        listen == "confirm" -> "请先处理 Skydive 的确认提示。"
        listen == "route" -> "请把电脑默认输入设为 CABLE Output。"
        listen == "permission" -> "请在电脑上允许操作和传音。"
        listen == "helper" -> "这台手机的开麦助手未运行。请在电脑展开共享详情，点「开麦助手」启用。"
        listen == "restricted" -> "自动开麦未就绪。请在 Windows 检查这台手机的开麦助手，或手动点 Skydive 麦克风。"
        listen == "manual" -> when {
            voice == "panel" -> "电脑未能打开 Skydive，请先在电脑启动它。"
            visible -> "Skydive 小窗已打开，请点小窗的麦克风开启听音，无需重连。"
            else -> "未找到开麦按钮，请在电脑上展开 Skydive 并开启麦克风。"
        }
        else -> if (voice == "panel") "请先打开 Skydive。"
            else "等待 Skydive 使用 CABLE Output 听音。"
    }
    "error" -> "请检查电脑上的 VB-CABLE。"
    else -> "更新电脑连接器后即可使用。"
}

// The dock hides its normal instructions while the start button is enabled.
// A failed desktop request can re-enable the button on that very same frame.
internal fun skyListenFeedback(voice: String, listen: String, canStart: Boolean, pending: Boolean,
    visible: Boolean, status: String): String {
    if (!canStart || pending || voice !in listOf("input", "panel")) return ""
    return when (listen) {
        "manual", "restricted", "helper", "route", "confirm", "permission" -> skyVoiceNote(voice, listen, visible, status)
        else -> ""
    }
}

internal fun decodeSkyScreen(value: JSONObject, previous: ImageBitmap?): ImageBitmap {
    if (value.optBoolean("unchanged")) return checkNotNull(previous)
    val raw = if (value.optBoolean("binaryJpeg")) value.get("jpegBytes") as ByteArray
    else {
        val data = value.getString("jpeg")
        check(data.length in 1..360000)
        Base64.decode(data, Base64.NO_WRAP)
    }
    val pieces = value.optInt("parts", 1)
    check(pieces in 1..6 && raw.size in 1..(270000 * pieces))
    val info = BitmapFactory.Options().also { it.inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(raw, 0, raw.size, info)
    check(info.outMimeType == "image/jpeg" && info.outWidth in 1..3840 && info.outHeight in 1..3840 &&
        info.outWidth * info.outHeight <= 3840 * 2160)
    val pixels = checkNotNull(BitmapFactory.decodeByteArray(raw, 0, raw.size))
    if (!value.has("patch")) return pixels.asImageBitmap()
    val box = value.getJSONObject("patch")
    val prior = checkNotNull(previous).asAndroidBitmap()
    val x = box.getInt("x")
    val y = box.getInt("y")
    val w = box.getInt("w")
    val h = box.getInt("h")
    val dy = box.optInt("dy", 0)
    check(w in 1..prior.width && h in 1..prior.height)
    check(x in 0..(prior.width - w) && y in 0..(prior.height - h))
    check(dy > -h && dy < h && w == pixels.width)
    val edge = box.optInt("edge", 0)
    check(edge in 0..(h / 2))
    val top = edge + maxOf(0, dy)
    val bottom = edge + maxOf(0, -dy)
    if (dy != 0) check(top + bottom < h && pixels.height == top + bottom)
    else check(pixels.height == h)
    // Never mutate the frame Compose may still be displaying.
    val next = checkNotNull(prior.copy(Bitmap.Config.ARGB_8888, true))
    val canvas = Canvas(next)
    if (dy != 0) {
        val dest = Rect(x, y + top, x + w, y + h - bottom)
        canvas.drawBitmap(prior, Rect(dest).apply { offset(0, -dy) }, dest, null)
        if (top > 0) canvas.drawBitmap(pixels, Rect(0, 0, w, top), Rect(x, y, x + w, y + top), null)
        if (bottom > 0) canvas.drawBitmap(pixels, Rect(0, top, w, top + bottom), Rect(x, y + h - bottom, x + w, y + h), null)
    } else canvas.drawBitmap(pixels, null, Rect(x, y, x + w, y + h), null)
    return next.asImageBitmap()
}

private fun skyView(value: JSONObject, started: Long, previous: ImageBitmap?): SkyView {
    val image = decodeSkyScreen(value, previous)
    val list = value.getJSONArray("allowed")
    return SkyView(value.getString("frame"), image, (0 until list.length()).map { list.getString(it) }.toSet(),
        SkyPanel.parse(value.optJSONObject("region"), image.width, image.height),
        value.optString("status"), value.optInt("remaining"), SystemClock.elapsedRealtime() - started,
        value.optString("targetToken"), value.optString("voice"), skyListenCause(value), value.optString("retryToken"),
        value.optInt("pausedQuota"))
}

@Composable
private fun SkyQualityMenu(quality: SkyQuality, change: (SkyQuality) -> Unit, modifier: Modifier = Modifier,
    overlay: Boolean = false) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        TextButton({ open = true }, colors = if (overlay) ButtonDefaults.textButtonColors(
            containerColor = Color(0xB8162435), contentColor = Color.White) else ButtonDefaults.textButtonColors()) {
            Text("画质 · " + quality.label, fontSize = 13.sp)
            Icon(Icons.Default.KeyboardArrowDown, null, Modifier.size(17.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            SkyQuality.values().forEach { option ->
                DropdownMenuItem(text = { Text(option.label) },
                    trailingIcon = { Text(if (option.edge == 0) "随网络调整" else "长边 ≤ " + option.edge + " px") },
                    leadingIcon = {
                        if (quality == option) Icon(Icons.Default.Check, null, tint = MaterialTheme.colorScheme.primary)
                        else Spacer(Modifier.size(24.dp))
                    },
                    onClick = { open = false; change(option) })
            }
        }
    }
}

@Composable
private fun SkyPanelAction(sending: Boolean, quota: Int, modifier: Modifier, onClick: () -> Unit) {
    val paused = quota in 1..100
    val colors = MaterialTheme.colorScheme
    Surface(modifier = modifier, shape = RoundedCornerShape(20.dp),
        color = colors.surfaceContainerHigh, shadowElevation = 3.dp) {
        Row(Modifier.padding(start = 16.dp, end = 10.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Column(Modifier.weight(1f)) {
                Text(if (paused) "已暂停 · 本周剩余 $quota%" else "Skydive 暂不可用", style = MaterialTheme.typography.titleSmall)
                Text(if (sending) "正在确认电脑上的按钮…" else if (paused) "继续可能恢复听音并消耗额度" else "重试可能恢复任务和听音",
                    style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
            }
            Button(onClick, enabled = !sending, contentPadding = PaddingValues(horizontal = 14.dp)) {
                if (sending) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                else Icon(if (paused) Icons.Default.PlayArrow else Icons.Default.Refresh, null, Modifier.size(18.dp))
                Spacer(Modifier.width(5.dp))
                Text(if (sending) "请稍候" else if (paused) "继续" else "重试")
            }
        }
    }
}

private val skyReceipts = mapOf(
    "activated" to "已请求 Windows 打开 Skydive，请核对画面",
    "visible" to "已看到 Skydive 面板，未重复打开",
    "present" to "Skydive 面板已经打开，未重复启动",
    "draft" to "草稿已送到电脑共享窗，尚未交给 Skydive",
    "filled" to "已填入输入框，请核对内容再发送",
    "submitted" to "已点击发送，请在画面中核对回复",
    "stop_requested" to "已请求停止，请核对电脑上的任务和麦克风",
    "retried" to "已点击电脑上的重试，请查看 Skydive 状态",
    "resumed" to "已点击电脑上的继续，请核对当前状态",
    "retryUnavailable" to "未确认电脑按钮，没有执行点击",
    "changed" to "面板或输入内容已变化，未执行操作",
    "unavailable" to "无法确认操作结果，请查看电脑，未自动重发"
)

@OptIn(ExperimentalCoroutinesApi::class)
@Composable
internal fun SkydiveDialog(computer: String, direct: Boolean, connect: () -> SkydiveLink,
    temporary: (String) -> SkydiveLink, dismiss: () -> Unit, autoStart: Boolean = false,
    listenOnConnect: Boolean = false, quota: SkyQuota? = null, openRequest: Int = 0,
    allowCapture: Boolean = false) {
    var minimized by remember { mutableStateOf(false) }
    val bubblePosition = remember { mutableStateOf(androidx.compose.ui.geometry.Offset(1f, .62f)) }
    LaunchedEffect(openRequest) { minimized = false }
    var manual by remember { mutableStateOf(false) }
    var offer by remember { mutableStateOf("") }
    var enterCode by remember { mutableStateOf(false) }
    var targetName by remember { mutableStateOf("") }
    val viaAccount = !direct && targetName.isEmpty()
    var attempt by remember { mutableStateOf(if (autoStart) 1 else 0) }
    var screen by remember { mutableStateOf<SkyView?>(null) }
    var code by remember { mutableStateOf("") }
    var canRemember by remember { mutableStateOf(false) }
    var returningPhone by remember(attempt) { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    var draft by remember { mutableStateOf("") }
    var filledText by remember { mutableStateOf<String?>(null) }
    var confirm by remember { mutableStateOf("") }
    var confirmTarget by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var quality by remember { mutableStateOf(SkyQuality.Auto) }
    var details by remember(attempt) { mutableStateOf(false) }
    var expanded by remember { mutableStateOf(false) }
    val context = LocalContext.current
    var connection by remember { mutableStateOf<SkydiveLink?>(null) }
    var askingMic by remember { mutableStateOf(false) }
    var permissionLink by remember { mutableStateOf<SkydiveLink?>(null) }
    var micIntent by remember { mutableStateOf(SkyMicIntent.Idle) }
    var talking by remember { mutableStateOf(false) }
    var reconnecting by remember { mutableIntStateOf(0) }
    var voiceMessage by remember { mutableStateOf("") }
    val microphone = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        askingMic = false
        if (permissionLink != null && permissionLink === connection && screen != null) {
            if (granted) micIntent = SkyMicIntent.Start
            else voiceMessage = "未授权麦克风，仍可键入文字"
        }
        permissionLink = null
    }
    val voiceReady = screen?.voice == "ready"
    val meter = remember(connection, talking, voiceReady) { SkyMeter() }
    var live by remember(meter) { mutableStateOf(false) }
    fun toggleVoice() {
        voiceMessage = ""
        if (talking) talking = false
        else if (micIntent.pending) micIntent = SkyMicIntent.Cancel
        else if (!askingMic && connection != null && micIntent == SkyMicIntent.Idle) {
            if (context.hasSkyMicrophone()) micIntent = SkyMicIntent.Start
            else {
                permissionLink = connection
                askingMic = true
                microphone.launch(android.Manifest.permission.RECORD_AUDIO)
            }
        }
    }
    LaunchedEffect(connection, micIntent.pending) {
        if (micIntent.pending) {
            delay(12000)
            if (micIntent.pending) {
                micIntent = SkyMicIntent.Cancel
                voiceMessage = "未能确认电脑听音，手机麦克风未开启"
            }
        }
    }
    LaunchedEffect(connection, talking, voiceReady) {
        val link = connection
        reconnecting = 0
        if (link == null || !voiceReady || !talking) {
            talking = false
            live = false
            return@LaunchedEffect
        }
        try {
            link.streamVoiceRecovering(
                enabled = { connection === link && talking && screen?.voice == "ready" && context.hasSkyMicrophone() },
                retrying = { count ->
                    live = false
                    reconnecting = count
                },
                onDelivered = {
                    withContext(Dispatchers.Main.immediate) {
                        if (connection === link && talking && screen?.voice == "ready") {
                            live = true
                            reconnecting = 0
                            voiceMessage = ""
                        }
                    }
                }
            ) { send ->
                context.captureSkyVoice { packet, level ->
                    send(packet)
                    meter.push(level)
                }
            }
            if (connection === link) talking = false
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            if (connection === link) {
                voiceMessage = e.message?.take(100) ?: "语音已断开，请重试"
                talking = false
            }
        }
    }
    val actions = remember(attempt) { Channel<SkyAction>(1) }

    fun request(raw: String) {
        message = ""
        offer = ""
        targetName = ""
        if (!direct && raw.isNotBlank()) {
            val value = raw.trim()
            val decoded = runCatching { DirectQr.decode(value) }.getOrNull()
            if (decoded == null) {
                message = "请使用有效的电脑直连码，过期后需重新生成"
                return
            }
            try { checkSkyOffer(decoded) } catch (e: IllegalStateException) {
                message = e.message.orEmpty()
                return
            }
            offer = value
            targetName = decoded.optString("pcName").take(60).ifBlank { "Windows · 临时直连" }
        }
        attempt = 1
    }
    val scan = rememberLauncherForActivityResult(ScanContract()) { result ->
        result.contents?.let { if (!direct && attempt == 0) request(it) }
    }

    fun leave(reason: String) {
        connection = null
        permissionLink = null
        micIntent = SkyMicIntent.Idle
        talking = false
        voiceMessage = ""
        offer = ""
        targetName = ""
        attempt = 0
        screen = null
        code = ""
        filledText = null
        confirm = ""
        expanded = false
        sending = false
        message = reason
    }

    LifecycleResumeEffect(Unit) {
        onPauseOrDispose {
            if (!askingMic && attempt != 0) leave("手机离开了共享页，已断开。电脑启用了开麦助手时，会自动停止 Skydive。")
        }
    }
    LifecycleStartEffect(Unit) {
        onStopOrDispose {
            if (attempt != 0) leave("手机离开了共享页，已断开。电脑启用了开麦助手时，会自动停止 Skydive。")
        }
    }
    LaunchedEffect(attempt) {
        if (attempt == 0) return@LaunchedEffect
        var link: SkydiveLink? = null
        var action: SkyAction? = null
        try {
            val active = if (offer.isBlank()) connect() else temporary(offer)
            link = active
            connection = active
            offer = ""
            while (isActive && connection === active) {
                val started = SystemClock.elapsedRealtime()
                val reply = active.next(action, listenOnConnect && viaAccount, if (minimized) SkyQuality.Low else quality)
                if (connection !== active) break
                if (reply.getString("state") == "pending") {
                    canRemember = reply.optBoolean("canRemember")
                    val resuming = reply.optBoolean("resuming")
                    if (resuming) returningPhone = true
                    code = if (resuming) "" else reply.getString("code")
                }
                else {
                    val previous = screen?.image
                    val view = withContext(Dispatchers.Default) { skyView(reply, started, previous) }
                    // A disconnect clears the lease before Compose disposes this effect.
                    // Never put an in-flight frame back into the disconnected UI.
                    if (connection !== active) break
                    screen = view
                    // A late tap may have been consumed as a read-only refresh.
                    // Even a concurrent "ready" must not start phone capture.
                    if (action?.op == "listen" && reply.optString("receipt") == "changed" &&
                        micIntent == SkyMicIntent.Waiting) {
                        micIntent = SkyMicIntent.Idle
                        voiceMessage = "画面已刷新，请重新点「开启语音」"
                    }
                    if (action != null && action.op != "listen" && action.op != "cancelListen") {
                        if (action.op == "fill") filledText = action.text.takeIf { reply.optString("receipt") == "filled" }
                        if (action.op == "submit") filledText = null
                        message = skyReceipts[reply.optString("receipt")] ?: "未能确认操作结果"
                        sending = false
                    }
                    if (confirm == "submit" && (view.target != confirmTarget || "submit" !in view.buttons)) {
                        confirm = ""
                        message = "输入目标已改变，请重新核对"
                    }
                    if (confirm == "open" && "open" !in view.buttons) confirm = ""
                }
                val interval = when {
                    micIntent == SkyMicIntent.Start || micIntent == SkyMicIntent.Cancel -> 0L
                    screen == null && reply.optBoolean("resuming") -> 0L
                    screen == null -> 600L
                    minimized -> 1000L
                    reply.optBoolean("unchanged") -> 420L
                    else -> 180L
                }
                // Atomically choose a tap or a poll. A timeout cancelling a
                // receive after dequeue could otherwise strand the busy state.
                val click = select<SkyAction?> {
                    actions.onReceive { it }
                    onTimeout(interval) { null }
                }
                if (connection !== active) break
                action = click?.let { tap -> screen?.let { tap.onFrame(it.id, it.buttons, it.targetFor(tap.op)) } }
                if (click != null && action == null) {
                    sending = false
                    message = "操作目标已改变，请重新核对"
                }
                // Resolve the tap against the newest acknowledged frame. A cancel
                // during the desktop request suppresses capture even if ready wins.
                val current = screen
                if (current != null && action == null && micIntent != SkyMicIntent.Idle) {
                    val step = micIntent.step(current.voice, current.buttons, context.hasSkyMicrophone())
                    micIntent = step.next
                    action = step.op?.let { SkyAction(it, current.id) }
                    if (step.capture) talking = true
                }
            }
        } catch (e: CancellationException) {
            ensureActive()
            if (connection === link) leave("连接已断开，请在电脑上核对任务状态")
        }
        catch (e: Exception) {
            if (connection === link) leave(e.message?.take(120) ?: "共享连接中断")
        } finally { link?.close() }
    }
    fun send(op: String) {
        confirm = ""
        val current = screen ?: return
        if (op == "submit" && (draft != filledText || confirmTarget != current.target)) {
            message = "内容或目标已改变，未发送"
            return
        }
        if (!sending && op in current.buttons) {
            sending = actions.trySend(SkyAction(op, current.id, if (op == "retry" || op == "resume") "" else draft, current.targetFor(op))).isSuccess
            if (sending) message = "正在等待电脑确认…"
        }
    }
    // Keep polling, voice and the original lease above the presentation branch.
    // Never interrupt a different chat by reopening a dropped minimized session.
    if (minimized) {
        if (screen == null) {
            LaunchedEffect(Unit) {
                android.widget.Toast.makeText(context, message, android.widget.Toast.LENGTH_SHORT).show()
                dismiss()
            }
        } else {
            KeepSkyScreenOn()
            SkyRestoreButton(bubblePosition, talking, talking && live) { minimized = false }
        }
        return
    }
    fun collapseOrClose() {
        if (expanded) expanded = false
        else if (screen != null) minimized = true
        else dismiss()
    }
    Dialog(onDismissRequest = ::collapseOrClose,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false,
            securePolicy = skySecurePolicy(allowCapture))) {
        SkyOrientation(expanded)
        val colors = MaterialTheme.colorScheme
        val view = screen
        if (view != null) KeepSkyScreenOn()
        Surface(Modifier.fillMaxSize(), color = colors.surface) {
            Column(if (expanded) Modifier.fillMaxSize() else Modifier.safeDrawingPadding().imePadding()) {
                if (!expanded) SkyHeader(targetName.ifBlank { computer }, view != null, attempt != 0, ::collapseOrClose) {
                    leave("已断开共享。电脑启用了开麦助手时，会自动停止 Skydive")
                }
                if (view == null) {
                    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 30.dp),
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(15.dp)) {
                        Spacer(Modifier.height(14.dp))
                        Box(Modifier.size(96.dp).background(colors.primary.copy(alpha = .05f), CircleShape),
                            contentAlignment = Alignment.Center) {
                            Box(Modifier.size(72.dp).background(colors.primary.copy(alpha = .10f), CircleShape),
                                contentAlignment = Alignment.Center) {
                                Icon(Icons.Default.DesktopWindows, null, Modifier.size(35.dp), tint = colors.primary)
                            }
                        }
                        Text(when {
                            code.isNotEmpty() -> "等待电脑允许共享"
                            attempt != 0 -> "正在连接电脑…"
                            else -> "远程桌面已断开"
                        }, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                        if (code.isNotEmpty()) Text(code.chunked(3).joinToString("  "), style = MaterialTheme.typography.displaySmall, color = colors.primary)
                        Text(when {
                            code.isNotEmpty() -> skyConsentNote(returningPhone, canRemember)
                            attempt != 0 && listenOnConnect && viaAccount -> "正在连接已授权的电脑，并尝试开启 Skydive 听音。"
                            attempt != 0 -> "正在向当前电脑申请共享屏幕。"
                            else -> if (listenOnConnect && viaAccount) "重连后会尝试开启电脑听音。手机麦克风由你手动开启。"
                                else "请保持电脑解锁。共享时手机保持亮屏，麦克风默认关闭。"
                        }, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
                        if (message.isNotEmpty()) Text(message, color = colors.primary, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium)
                        if (attempt != 0) LinearProgressIndicator(Modifier.width(132.dp))
                        else Button(onClick = { request("") }, modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp)) {
                            Text(if (direct) "申请共享屏幕" else "重新连接当前电脑")
                        }
                        if (viaAccount && attempt == 0) Text("账号连接会使用中转流量。",
                            style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                        if (attempt == 0 && !direct) TextButton({ manual = !manual }) {
                            Text(if (manual) "收起其他连接方式" else "其他连接方式")
                        }
                        if (attempt == 0 && !direct && manual) {
                            Text("仅限同一局域网内的临时直连。不会更换账号或绑定设备。")
                            Button(onClick = {
                                offer = ""
                                scan.launch(ScanOptions().setPrompt("扫描自己电脑上的 khLink 直连码").setBeepEnabled(false).setOrientationLocked(false))
                            }, modifier = Modifier.fillMaxWidth()) { Text("扫码申请共享") }
                            if (enterCode) {
                                OutlinedTextField(value = offer, onValueChange = { if (it.length <= 3000) offer = it.trim() },
                                    label = { Text("电脑直连码") }, modifier = Modifier.fillMaxWidth(), singleLine = true,
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                                    visualTransformation = PasswordVisualTransformation())
                                OutlinedButton({ request(offer) }, Modifier.fillMaxWidth(), enabled = offer.isNotBlank()) { Text("申请共享屏幕") }
                            } else TextButton({ enterCode = true }, Modifier.align(Alignment.CenterHorizontally)) { Text("输入直连码") }
                        }
                        if (manual) Text("语音需要在电脑上允许传音，并将 Skydive 输入设为 CABLE Output。",
                            style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                    }
                } else {
                    val region = view.panel
                    val preview = view.image
                    val panelAction = when {
                        !viaAccount || view.retryToken.isBlank() -> null
                        "resume" in view.buttons && view.pausedQuota in 1..100 -> "resume"
                        "retry" in view.buttons -> "retry"
                        else -> null
                    }
                    val remaining = if (panelAction == "resume") view.pausedQuota else 0
                    val canStart = voiceReady || "listen" in view.buttons || "cancelListen" in view.buttons
                    val connecting = micIntent.pending || askingMic
                    val voiceFeedback = voiceMessage.ifBlank {
                        skyListenFeedback(view.voice, view.listen, canStart, connecting || talking, region != null, view.status)
                    }
                    val voiceNote = when {
                        connecting -> if (askingMic) "等待手机麦克风授权…" else "正在确认电脑听音…"
                        !voiceReady && canStart && view.listen.isBlank() -> "同时开启电脑听音和手机传音"
                        else -> skyVoiceNote(view.voice, view.listen, region != null, view.status)
                    }
                    val keyboard = WindowInsets.ime.asPaddingValues().calculateBottomPadding() > 0.dp
                    val previewSize = when {
                        expanded -> Modifier.weight(1f)
                        keyboard -> Modifier.height(0.dp)
                        else -> Modifier.layout { child, bounds ->
                            val fit = (bounds.maxWidth.toLong() * preview.height + preview.width - 1) / preview.width
                            val cap = minOf((bounds.maxHeight * .44f).toInt(), 400.dp.roundToPx())
                            val height = fit.coerceAtMost(cap.toLong()).toInt().coerceAtLeast(1)
                            val placeable = child.measure(bounds.copy(minHeight = height, maxHeight = height))
                            layout(placeable.width, height) { placeable.place(0, 0) }
                        }
                    }
                    Box(previewSize.fillMaxWidth()) {
                        SkyPreview(preview, expanded) { expanded = !expanded }
                        if (expanded && (panelAction != null || canStart || talking || connecting || voiceFeedback.isNotBlank() || message.isNotEmpty())) {
                            Column(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 10.dp),
                                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                if (panelAction == null && voiceFeedback.isNotBlank()) Text(voiceFeedback, Modifier
                                    .background(Color.Black.copy(alpha = .78f), RoundedCornerShape(14.dp))
                                    .padding(horizontal = 12.dp, vertical = 6.dp),
                                    color = Color.White, style = MaterialTheme.typography.bodySmall)
                                if (message.isNotEmpty()) Text(message, Modifier.background(Color.Black.copy(alpha = .78f),
                                    RoundedCornerShape(14.dp)).padding(horizontal = 12.dp, vertical = 6.dp),
                                    color = Color.White, style = MaterialTheme.typography.bodySmall)
                                if (panelAction != null) SkyPanelAction(sending, remaining, Modifier.widthIn(max = 382.dp)) { send(panelAction) }
                                if (panelAction == null || talking) SkyVoiceDock(canStart, talking || connecting, talking && live, meter, voiceNote, ::toggleVoice,
                                    Modifier.width(262.dp), compact = true, retry = reconnecting)
                            }
                        }
                        if (expanded) SkyQualityMenu(quality, { quality = it },
                            Modifier.align(Alignment.TopStart).displayCutoutPadding().padding(8.dp), overlay = true)
                    }
                    if (!expanded) {
                        if (!keyboard) Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            SkyQualityMenu(quality, { quality = it })
                            val used = connection?.relayedBytes()
                            Text("${preview.width} × ${preview.height}" + if (used == null) "" else " · 流量 " + skyTraffic(used), Modifier.weight(1f),
                                color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, maxLines = 1)
                            IconButton({ details = !details }) {
                                Icon(if (details) Icons.Default.KeyboardArrowUp else Icons.Default.Info,
                                    if (details) "收起连接详情" else "连接详情", Modifier.size(19.dp), tint = colors.onSurfaceVariant)
                            }
                        }
                        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())
                            .padding(start = 14.dp, end = 14.dp, bottom = 14.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            if (panelAction != null) SkyPanelAction(sending, remaining, Modifier.fillMaxWidth()) { send(panelAction) }
                            if ((panelAction == null && !keyboard) || talking || connecting)
                                SkyVoiceDock(canStart, talking || connecting, talking && live, meter, voiceNote, ::toggleVoice,
                                    Modifier.fillMaxWidth(), retry = reconnecting)
                            if (panelAction == null && voiceFeedback.isNotBlank()) Text(voiceFeedback, style = MaterialTheme.typography.bodySmall)
                            if (talking && connection?.recentlySkipped() == true)
                                Text("网络波动，传音继续", style = MaterialTheme.typography.bodySmall)
                            val canType = view.buttons.any { it in setOf("draft", "fill", "submit") }
                            if (canType) {
                                Surface(shape = skyPanelShape, color = colors.surfaceContainerLow,
                                    border = androidx.compose.foundation.BorderStroke(1.dp, colors.outlineVariant.copy(alpha = .65f))) {
                                    Column(Modifier.fillMaxWidth().padding(6.dp)) {
                                        TextField(value = draft, onValueChange = { if (it.length <= 1200) draft = it },
                                            modifier = Modifier.fillMaxWidth(), minLines = 1, maxLines = 4, enabled = !sending,
                                            textStyle = MaterialTheme.typography.bodyMedium,
                                            colors = TextFieldDefaults.colors(focusedContainerColor = Color.Transparent,
                                                unfocusedContainerColor = Color.Transparent, disabledContainerColor = Color.Transparent,
                                                focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
                                                disabledIndicatorColor = Color.Transparent),
                                            placeholder = { Text("输入文字…", style = MaterialTheme.typography.bodyMedium) })
                                        if (draft.isNotEmpty() || "submit" in view.buttons)
                                            Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                                            if ("draft" in view.buttons) TextButton({ send("draft") }, enabled = !sending && draft.isNotBlank()) {
                                                Icon(Icons.Default.ContentPaste, null, Modifier.size(16.dp))
                                                Spacer(Modifier.width(5.dp))
                                                Text("发到电脑草稿", fontSize = 13.sp)
                                            }
                                            Spacer(Modifier.weight(1f))
                                            if ("fill" in view.buttons) Button({ send("fill") }, enabled = !sending && draft.isNotBlank()) { Text("填入") }
                                            if ("submit" in view.buttons) Button({ confirmTarget = view.target; confirm = "submit" }, enabled = !sending && draft == filledText) { Text("发送") }
                                        }
                                    }
                                }
                                if ("submit" in view.buttons && draft != filledText)
                                    Text("文字与电脑输入框不同，请核对后再发送。", style = MaterialTheme.typography.bodySmall)
                            }
                            if (message.isNotEmpty()) Text(message, style = MaterialTheme.typography.bodySmall, color = colors.primary)
                            if ("open" in view.buttons || "stop" in view.buttons) {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if ("open" in view.buttons) FilledTonalButton({ confirm = "open" }, enabled = !sending) { Text("打开 Skydive") }
                                    if ("stop" in view.buttons) OutlinedButton({ send("stop") }, enabled = !sending) { Text("请求停止", color = colors.error) }
                                }
                            }
                            if (!keyboard && details) {
                                SkyMetrics(viaAccount, view.elapsed, view.seconds)
                                val reference = if (viaAccount) quota?.label(System.currentTimeMillis()) else null
                                Column(Modifier.padding(horizontal = 5.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    if (reference != null) {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Icon(Icons.Default.PieChartOutline, null, Modifier.size(16.dp), tint = colors.primary)
                                            Spacer(Modifier.width(6.dp))
                                            Text("同账号 Codex 额度参考", style = MaterialTheme.typography.labelMedium,
                                                fontWeight = FontWeight.SemiBold, color = colors.primary)
                                        }
                                        Text(reference, style = MaterialTheme.typography.bodySmall)
                                    } else Text("暂无额度数据，Skydive 未提供剩余分钟数。", style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                                    if (viaAccount) Text("本次共享的画面和语音约用 ${skyTraffic(connection?.relayedBytes() ?: 0)} 中转流量。说话停顿时不传声音，把画质调低更省流量。",
                                        style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                                    HorizontalDivider(color = colors.outlineVariant.copy(alpha = .55f))
                                    if (panelAction == null) Text(when (view.status) {
                                        "ready" -> "已识别输入框，填入后请核对内容。"
                                        "visible" -> "已看到 Skydive 面板，等待输入框就绪。"
                                        "elsewhere" -> "Skydive 在其他屏幕或被遮挡。"
                                        "view" -> "当前仅可查看屏幕。"
                                        else -> "电脑草稿需要在电脑上手动使用。"
                                    }, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                                    Text("断开共享后，已启用开麦助手的电脑会停止 Skydive 的任务和听音。", style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                                }
                            }
                        }
                    }
                }
            }
        }
        if (confirm.isNotEmpty()) AlertDialog(onDismissRequest = { confirm = "" },
            properties = DialogProperties(securePolicy = skySecurePolicy(allowCapture)),
            title = { Text(if (confirm == "open") "打开电脑上的 Skydive？" else "发送给 Skydive？") },
            text = { Text(if (confirm == "open") "可能开始读取屏幕、使用电脑麦克风并消耗额度。断开共享后，已启用开麦助手的电脑会自动停止它。" else draft, Modifier.verticalScroll(rememberScrollState())) },
            confirmButton = { TextButton({ send(confirm) }, enabled = confirm in screen?.buttons.orEmpty()) { Text("确认") } },
            dismissButton = { TextButton({ confirm = "" }) { Text("取消") } })
    }
}

@Composable
private fun KeepSkyScreenOn() {
    val view = LocalView.current
    DisposableEffect(view) {
        val previous = view.keepScreenOn
        view.keepScreenOn = true
        onDispose { view.keepScreenOn = previous }
    }
}

@Composable
private fun SkyOrientation(expanded: Boolean) {
    val activity = LocalActivity.current ?: return
    val view = LocalView.current
    val window = (view.parent as? DialogWindowProvider)?.window ?: return
    val configuration = androidx.compose.ui.platform.LocalConfiguration.current
    val original = remember(activity) { activity.requestedOrientation }
    val portrait = remember(activity) { configuration.orientation == android.content.res.Configuration.ORIENTATION_PORTRAIT }
    var rotated by remember { mutableStateOf(false) }
    DisposableEffect(activity, window) {
        onDispose { if (rotated) activity.requestedOrientation = original }
    }
    LaunchedEffect(expanded) {
        if (expanded) {
            rotated = true
            activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else if (rotated) {
            // Flat phones may have no sensor proposal and otherwise stay in
            // landscape indefinitely. Release this override with the dialog.
            activity.requestedOrientation = if (portrait) ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT else original
        }
    }
    if (!expanded) return
    DisposableEffect(window) {
        val controller = WindowCompat.getInsetsController(window, view)
        val behavior = controller.systemBarsBehavior
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
        onDispose {
            controller.systemBarsBehavior = behavior
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
    }
}

@Composable
private fun SkyPreview(image: ImageBitmap, expanded: Boolean, toggle: () -> Unit) {
    var widthMode by remember(expanded) { mutableStateOf(true) }
    BoxWithConstraints(Modifier.fillMaxSize().clipToBounds().background(Color(0xff111822))) {
        val w = constraints.maxWidth
        val h = constraints.maxHeight
        val iw = image.width
        val ih = image.height
        var zoom by remember(w, h, iw, ih, widthMode) { mutableFloatStateOf(1f) }
        var offset by remember(w, h, iw, ih, widthMode) { mutableStateOf(Offset.Zero) }
        val gestures = rememberTransformableState { _, scale, delta, _ ->
            zoom = (zoom * scale).coerceIn(1f, 5f)
            val limits = skyScale(w, h, iw, ih, widthMode, zoom, expanded)
            offset = Offset((offset.x + delta.x).coerceIn(-limits.panX, limits.panX),
                (offset.y + delta.y).coerceIn(-limits.panY, limits.panY))
        }
        Image(image, "电脑共享画面", Modifier.fillMaxSize().transformable(gestures)
            .pointerInput(expanded) { detectTapGestures { toggle() } }.graphicsLayer {
            val scale = skyScale(w, h, iw, ih, widthMode, zoom, expanded).scale
            scaleX = scale; scaleY = scale; translationX = offset.x; translationY = offset.y
        })
        if (expanded || w.toLong() * ih > (h + 1L) * iw || zoom > 1f)
            TextButton(onClick = { widthMode = !widthMode }, modifier = Modifier.align(Alignment.TopEnd).displayCutoutPadding().padding(8.dp),
                colors = ButtonDefaults.textButtonColors(containerColor = Color(0xB8162435), contentColor = Color.White)) {
                Icon(Icons.Default.AspectRatio, null, Modifier.size(16.dp))
                Spacer(Modifier.width(5.dp))
                Text(if (widthMode) "完整画面" else if (expanded) "铺满屏幕" else "铺满宽度", fontSize = 12.sp)
            }
        IconButton(onClick = toggle, modifier = Modifier.align(Alignment.BottomEnd).displayCutoutPadding().padding(8.dp).background(Color.Black.copy(alpha = .48f), RoundedCornerShape(16.dp))) {
            Icon(if (expanded) Icons.Default.FullscreenExit else Icons.Default.Fullscreen, "切换全屏", tint = Color.White)
        }
    }
}
