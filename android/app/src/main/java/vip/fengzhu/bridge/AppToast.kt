package vip.fengzhu.bridge

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.compose.ui.platform.LocalView
import androidx.compose.runtime.SideEffect
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import kotlinx.coroutines.delay

/**
 * A notice that only tells the user something went through (archived, model
 * switched, saved …) floats in low on the screen and leaves by itself, instead of a
 * dialog that has to be tapped away (user 2026-11-29). Failures and anything
 * the user must act on stay in the dialog.
 */
data class AppToast(val id: Long, val text: String)

private val P: KhPalette get() = KhThemeState.current.palette

/** Something still under way ("正在归档…") shows a spinner and waits for its result. */
internal fun isProgressToast(text: String): Boolean = text.startsWith("正在")

/** How long a notice stays: long enough to read, at most 5 s; one under way waits up to 12 s. */
internal fun toastDurationMs(text: String): Long =
    if (isProgressToast(text)) 12_000L else (1_800L + text.length * 55L).coerceAtMost(5_000L)

@Composable
fun AppToastHost(toast: AppToast?, dismiss: (Long) -> Unit) {
    var shown by remember { mutableStateOf<AppToast?>(null) }
    val visible = remember { MutableTransitionState(false) }
    LaunchedEffect(toast) {
        if (toast == null) { visible.targetState = false; return@LaunchedEffect }
        shown = toast
        visible.targetState = true
        delay(toastDurationMs(toast.text))
        dismiss(toast.id)
    }
    val current = shown ?: return
    if (!visible.currentState && !visible.targetState && visible.isIdle) return
    // Lower half of the screen (user 2026-11-29), above the input box and the 新建会话 button.
    val bottomPx = with(LocalDensity.current) { 132.dp.roundToPx() }
    // Its own small window rather than a Popup: settings and sheets are dialog
    // windows, and a Popup of the activity would sit underneath them. It takes
    // neither focus nor touches outside the notice itself.
    Dialog(
        onDismissRequest = {},
        properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false, usePlatformDefaultWidth = false),
    ) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        SideEffect {
            window?.run {
                clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
                addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
                setGravity(Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL)
                setLayout(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                setWindowAnimations(0)
                if (attributes.y != bottomPx) attributes = attributes.apply { y = bottomPx }
            }
        }
        AnimatedVisibility(
            visible,
            enter = slideInVertically(spring(dampingRatio = 0.72f, stiffness = 520f)) { it / 2 } +
                fadeIn(tween(160)) + scaleIn(spring(dampingRatio = 0.72f, stiffness = 520f), initialScale = 0.9f),
            exit = slideOutVertically(tween(220)) { it / 2 } + fadeOut(tween(180)),
        ) {
            AnimatedContent(
                current,
                transitionSpec = { fadeIn(tween(160)) togetherWith fadeOut(tween(120)) },
                contentKey = { it.id },
                label = "toast",
            ) { item -> ToastPill(item.text) { dismiss(item.id) } }
        }
    }
}

@Composable
private fun ToastPill(text: String, dismiss: () -> Unit) {
    val progress = isProgressToast(text)
    Surface(
        modifier = Modifier
            .padding(horizontal = 20.dp, vertical = 6.dp)
            .widthIn(max = 440.dp)
            .clickable(remember { MutableInteractionSource() }, indication = null, onClick = dismiss)
            .semantics { liveRegion = LiveRegionMode.Polite },
        shape = RoundedCornerShape(22.dp),
        color = P.paper,
        shadowElevation = 12.dp,
        tonalElevation = 0.dp,
        border = BorderStroke(0.5.dp, P.divider),
    ) {
        Row(
            Modifier.padding(start = 10.dp, end = 18.dp, top = 9.dp, bottom = 9.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(26.dp).background(P.accent.copy(alpha = 0.13f), CircleShape), contentAlignment = Alignment.Center) {
                if (progress) CircularProgressIndicator(Modifier.size(14.dp), color = P.accent, strokeWidth = 2.dp, trackColor = Color.Transparent)
                else Icon(Icons.Default.Check, null, Modifier.size(16.dp), tint = P.accent)
            }
            Text(text, color = P.ink, fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium, maxLines = 3)
        }
    }
}
