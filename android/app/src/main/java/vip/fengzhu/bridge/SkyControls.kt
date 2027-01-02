package vip.fengzhu.bridge

import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ScreenShare
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.zIndex
import kotlin.math.roundToInt
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.PI
import kotlin.math.cos

// Only the draw phase subscribes to these amplitudes. A new stream starts
// with a new envelope. Screen decoding and the rest of the UI stay independent.
internal class SkyMeter {
    var levels by mutableStateOf(FloatArray(21))
        private set
    fun push(level: Float) {
        val old = levels
        val next = FloatArray(old.size)
        old.copyInto(next, endIndex = old.lastIndex, startIndex = 0, destinationOffset = 1)
        next[0] = maxOf(level.coerceIn(0f, 1f), old[0] * .72f)
        levels = next
    }
}

private val sea = Color(0xFF67E5CD)
private val night = Color(0xFF11273B)
internal val skyPanelShape = RoundedCornerShape(22.dp)

internal enum class SkyEntryStyle { Rail, Chat, Compact }

// Only store the preferred UI, never a grant. Keep the original Skydive
// switch even when the user wants to open Freefall instead.
internal class SkyRemoteDefaults(private val prefs: android.content.SharedPreferences, pc: String) {
    private val listenKey = "listen.$pc"
    private val freefallKey = "freefall.$pc"
    var listen by mutableStateOf(prefs.getBoolean(listenKey, false))
        private set
    var freefall by mutableStateOf(prefs.getBoolean(freefallKey, false))
        private set

    fun changeListen(enabled: Boolean) {
        if (freefall) return
        listen = enabled
        prefs.edit().putBoolean(listenKey, enabled).apply()
    }

    fun chooseFreefall(enabled: Boolean) {
        freefall = enabled
        prefs.edit().putBoolean(freefallKey, enabled).apply()
    }
}

@Composable
internal fun SkyListEntry(style: SkyEntryStyle, active: Boolean, enabled: Boolean, freefall: Boolean = false,
    chooseDefault: ((Boolean) -> Unit)? = null, open: () -> Unit) {
    // An active entry restores the existing session, which may now
    // show a different tab than the next connection's default.
    val name = when {
        active -> "恢复"
        freefall -> "Freefall"
        else -> "Skydive"
    }
    val switchable = chooseDefault != null && !active && enabled
    var menu by remember(switchable) { mutableStateOf(false) }
    val palette = KhThemeState.current.palette
    val rail = style == SkyEntryStyle.Rail
    val fontScale = androidx.compose.ui.platform.LocalDensity.current.fontScale
    val label = style == SkyEntryStyle.Chat && fontScale <= 1.15f
    val tint = if (active) palette.accent else if (rail) palette.muted else palette.ink
    Box(Modifier.size(if (label) 96.dp else 48.dp, 48.dp)
        .clip(RoundedCornerShape(12.dp))
        .combinedClickable(enabled = enabled, role = Role.Button, onClick = open,
            onLongClickLabel = if (switchable) "选择这台电脑的默认入口" else null,
            onLongClick = if (switchable) ({ menu = true }) else null)
        .semantics {
            contentDescription = if (active) "恢复当前远程桌面" else "$name 远程桌面"
            if (active) stateDescription = "共享中，点击恢复"
        }, contentAlignment = Alignment.Center) {
        val glyph: @Composable () -> Unit = {
            Icon(Icons.AutoMirrored.Filled.ScreenShare, null, Modifier.size(if (label) 18.dp else 21.dp), tint = tint)
        }
        if (rail || style == SkyEntryStyle.Compact) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                glyph()
                if (fontScale <= 1.15f) Text(name, color = tint, fontSize = 10.sp, lineHeight = 13.sp,
                    fontWeight = FontWeight.Medium, maxLines = 1)
            }
        } else {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                glyph()
                if (label) Text(name, color = tint, fontSize = 13.sp, lineHeight = 18.sp,
                    fontWeight = FontWeight.Medium, maxLines = 1)
            }
        }
        if (menu && chooseDefault != null) DropdownMenu(true, { menu = false }) {
            Text("这台电脑的默认入口", Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            for (useFreefall in listOf(false, true)) {
                DropdownMenuItem(text = { Text(if (useFreefall) "Freefall" else "Skydive") },
                    trailingIcon = { if (useFreefall == freefall) Icon(Icons.Default.Check, "已选") },
                    onClick = { menu = false; chooseDefault(useFreefall) })
            }
        }
        if (active) Box(Modifier.align(Alignment.TopEnd).padding(top = 6.dp, end = 5.dp)
            .size(7.dp).background(Color(0xFF16AD86), CircleShape))
    }
}

// Only the button handles input. Everything around it belongs to the current
// chat or list. Store fractions so moving the keyboard can't strand it offscreen.
@Composable
internal fun SkyRestoreButton(position: MutableState<Offset>, microphone: Boolean,
    streaming: Boolean, freefall: Boolean = false, restore: () -> Unit) {
    var current by position
    BoxWithConstraints(Modifier.fillMaxSize().zIndex(10f).safeDrawingPadding().imePadding().padding(10.dp)) {
        val size = 52.dp
        val pixels = with(androidx.compose.ui.platform.LocalDensity.current) { size.roundToPx() }
        val width = (constraints.maxWidth - pixels).coerceAtLeast(1)
        val height = (constraints.maxHeight - pixels).coerceAtLeast(1)
        Box(Modifier.offset { IntOffset((current.x * width).roundToInt(), (current.y * height).roundToInt()) }
            .size(size).shadow(6.dp, CircleShape).clip(CircleShape).background(night)
            .pointerInput(width, height) {
                // A busy display can deliver only DOWN and a distant UP. Check
                // the final displacement before clickable can restore the window.
                awaitEachGesture {
                    val down = awaitFirstDown(pass = PointerEventPass.Initial)
                    var dragging = false
                    var delta = Offset.Zero
                    do {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        val change = event.changes.singleOrNull() ?: break
                        if (change.id != down.id || change.isConsumed) break
                        delta += change.position - change.previousPosition
                        if (dragging || delta.getDistance() > viewConfiguration.touchSlop) {
                            dragging = true
                            change.consume()
                            current = Offset((current.x + delta.x / width).coerceIn(0f, 1f),
                                (current.y + delta.y / height).coerceIn(0f, 1f))
                            delta = Offset.Zero
                        }
                    } while (change.pressed)
                }
            }
            .clickable(role = Role.Button, onClick = restore)
            .semantics {
                contentDescription = if (freefall) "恢复 Freefall 远程桌面" else "恢复 Skydive 远程桌面"
                stateDescription = when {
                    streaming -> "正在传音"
                    microphone -> "语音连接中"
                    else -> "共享中"
                }
            }, contentAlignment = Alignment.Center) {
            Icon(Icons.Default.DesktopWindows, null, Modifier.size(24.dp), tint = Color.White)
            Box(Modifier.align(Alignment.BottomEnd).padding(5.dp)
                .size(if (microphone) 19.dp else 11.dp).background(night, CircleShape)
                .padding(1.5.dp).background(if (microphone && !streaming) Color(0xFFFFC365) else sea, CircleShape),
                contentAlignment = Alignment.Center) {
                if (microphone) Icon(Icons.Default.Mic, null, Modifier.size(13.dp), tint = night)
            }
        }
    }
}

@Composable
internal fun SkyHeader(name: String, connected: Boolean, pending: Boolean, close: () -> Unit, freefall: Boolean = false, end: () -> Unit) {
    val c = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().padding(start = 3.dp, end = 12.dp, top = 4.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = close) {
            if (connected) Icon(Icons.Default.RadioButtonChecked, "最小化远程桌面", Modifier.size(23.dp))
            else Icon(Icons.Default.Close, "关闭远程桌面", Modifier.size(22.dp))
        }
        Column(Modifier.weight(1f).padding(end = 6.dp)) {
            Text(if (freefall) "Freefall" else "Skydive", fontSize = 19.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-.45).sp)
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (connected) {
                    Box(Modifier.size(6.dp).background(if (c.surface.luminance() < .4f) sea else Color(0xFF0C946E), CircleShape))
                    Spacer(Modifier.width(6.dp))
                }
                Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis, color = c.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall)
            }
        }
        if (connected || pending) TextButton(end, colors = ButtonDefaults.textButtonColors(contentColor = c.error),
            contentPadding = PaddingValues(horizontal = 10.dp)) {
            Icon(Icons.Default.StopCircle, null, Modifier.size(17.dp))
            Spacer(Modifier.width(5.dp))
            Text(if (connected) "断开共享" else "取消连接", fontSize = 13.sp)
        }
    }
}

@Composable
internal fun SkyMetrics(viaAccount: Boolean, frameMs: Long, seconds: Int) {
    val c = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
        @Composable fun Stat(icon: ImageVector, text: String) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(icon, null, Modifier.size(14.dp), tint = c.onSurfaceVariant)
                Spacer(Modifier.width(5.dp))
                Text(text, fontSize = 12.sp, color = c.onSurfaceVariant, maxLines = 1)
            }
        }
        Stat(Icons.Default.SignalCellularAlt, if (viaAccount) "账号中转" else "直连")
        Stat(Icons.Default.Image, "画面 $frameMs ms")
        if (seconds > 0) Stat(Icons.Default.Timer, "共享剩余 ${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}")
        else Stat(Icons.Default.LightMode, "手机常亮")
    }
}

@Composable
private fun VoiceGlyph(meter: SkyMeter, live: Boolean, pending: Boolean, enabled: Boolean) {
    val c = MaterialTheme.colorScheme
    val pulse = if (live) rememberInfiniteTransition(label = "麦克风").animateFloat(
        0f, 1f, infiniteRepeatable(tween(1650, easing = FastOutSlowInEasing)), label = "呼吸") else null
    Box(Modifier.size(50.dp), contentAlignment = Alignment.Center) {
        if (live) Canvas(Modifier.fillMaxSize()) {
            val phase = pulse?.value ?: 0f
            val amp = meter.levels[0]
            drawCircle(sea.copy(alpha = .32f * (1f - phase)), radius = size.width * (.34f + phase * .16f))
            drawCircle(sea.copy(alpha = .20f), radius = size.width * (.36f + .11f * amp))
        }
        if (pending) CircularProgressIndicator(Modifier.size(38.dp), color = c.primary, strokeWidth = 2.dp)
        Box(Modifier.size(34.dp).background(when {
            live -> sea
            enabled -> c.primary.copy(alpha = .12f)
            else -> c.onSurface.copy(alpha = .06f)
        }, CircleShape), contentAlignment = Alignment.Center) {
            Icon(if (enabled) Icons.Default.Mic else Icons.Default.MicOff, null, Modifier.size(20.dp),
                tint = when { live -> night; enabled -> c.primary; else -> c.onSurfaceVariant })
        }
    }
}

@Composable
private fun VoiceWave(meter: SkyMeter, modifier: Modifier) {
    val transition = rememberInfiniteTransition(label = "实时音量")
    val phase = transition.animateFloat(0f, 1f,
        infiniteRepeatable(tween(2100, easing = LinearEasing)), label = "听音")
    Canvas(modifier) {
        val levels = meter.levels
        val width = size.width / levels.size
        val brush = Brush.horizontalGradient(listOf(Color(0xFF7BCBFF), sea))
        for (i in levels.indices) {
            val x = size.width - (i + .5f) * width
            val idle = .5f + .5f * cos((phase.value * 2 * PI - i * .42)).toFloat()
            val bar = size.height * (.035f + .054f * idle + levels[i] * .37f)
            drawLine(brush, Offset(x, center.y - bar), Offset(x, center.y + bar),
                width.coerceAtMost(6.dp.toPx()) * .58f, StrokeCap.Round, alpha = 1f - .025f * i)
        }
    }
}

@Composable
internal fun SkyVoiceDock(ready: Boolean, talking: Boolean, live: Boolean, meter: SkyMeter,
    note: String, onToggle: () -> Unit, modifier: Modifier = Modifier, compact: Boolean = false, retry: Int = 0) {
    val c = MaterialTheme.colorScheme
    val active = talking && live
    val ink = if (active) Color.White else c.onSurface
    val shape = if (compact) RoundedCornerShape(30.dp) else skyPanelShape
    val base = if (active) Modifier.background(Brush.horizontalGradient(listOf(night, Color(0xFF103B48))))
        else Modifier.background(if (ready) c.primary.copy(alpha = .085f).compositeOver(c.surface) else c.surfaceContainer)
    Row(modifier.clip(shape).then(base).padding(start = 6.dp, end = 12.dp, top = if (compact) 4.dp else 10.dp,
        bottom = if (compact) 4.dp else 10.dp), verticalAlignment = Alignment.CenterVertically) {
        VoiceGlyph(meter, active, talking && !live, ready || talking)
        Spacer(Modifier.width(4.dp))
        Column(Modifier.weight(1f).padding(end = 8.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(when {
                active -> "正在听音"
                talking && retry > 0 -> "正在重连 · $retry/3"
                talking -> "正在连接"
                ready -> "语音"
                else -> "语音未连接"
            }, color = ink, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            if (active) VoiceWave(meter, Modifier.fillMaxWidth().height(if (compact) 15.dp else 23.dp))
            else if (!compact && (!ready || retry > 0 || talking)) Text(if (retry > 0) "连接恢复后请重说刚才的话" else note,
                color = c.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
        if (ready || talking) {
            val label = when { active -> "传音中 · 关闭"; retry > 0 -> "取消重连"; talking -> "连接中 · 取消"; else -> "开启语音" }
            Box(Modifier.heightIn(min = 46.dp).semantics { contentDescription = label }
                .clip(CircleShape).clickable(role = Role.Button, onClick = onToggle), contentAlignment = Alignment.Center) {
                Row(Modifier.background(if (active) Color.White.copy(alpha = .13f) else c.primary, CircleShape)
                    .padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (active) {
                        Icon(Icons.Default.MicOff, null, Modifier.size(16.dp), tint = Color.White)
                        Spacer(Modifier.width(5.dp))
                    }
                    Text(if (active) "关闭" else if (talking) "取消" else "开启语音",
                        fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = if (active) Color.White else c.onPrimary)
                }
            }
        }
    }
}
