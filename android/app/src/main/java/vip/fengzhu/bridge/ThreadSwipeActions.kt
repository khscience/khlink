package vip.fengzhu.bridge

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/** One button revealed by swiping a conversation row to the left. */
data class SwipeAction(val label: String, val icon: ImageVector, val color: Color, val onClick: () -> Unit)

private val SWIPE_BUTTON_WIDTH = 72.dp

/** Where a released swipe settles: open when dragged past half of the buttons. */
internal fun swipeSettleOpen(offsetPx: Float, actionsWidthPx: Float, velocityPx: Float = 0f): Boolean = when {
    velocityPx < -800f -> true
    velocityPx > 800f -> false
    else -> -offsetPx > actionsWidthPx / 2f
}

/**
 * A conversation row that slides left to show its actions. Only one row is
 * open at a time ([openKey]); tapping an open row closes it instead of
 * opening the conversation. Vertical scrolling and the long-press drag are
 * left to the list.
 */
@Composable
fun SwipeActionRow(
    key: String,
    openKey: String?,
    setOpenKey: (String?) -> Unit,
    enabled: Boolean,
    actions: List<SwipeAction>,
    content: @Composable () -> Unit,
) {
    val density = LocalDensity.current
    val widthPx = with(density) { (SWIPE_BUTTON_WIDTH * actions.size).toPx() }
    val offset = remember(key) { Animatable(0f) }
    val scope = rememberCoroutineScope()
    val isOpen = openKey == key
    val latestOpen by rememberUpdatedState(isOpen)
    LaunchedEffect(isOpen, widthPx) { offset.animateTo(if (isOpen) -widthPx else 0f, spring(stiffness = 700f)) }
    if (!enabled || actions.isEmpty()) { content(); return }
    Box(Modifier.clipToBounds()) {
        // Drawn only while the row is slid open: rows with rounded, padded cards
        // would otherwise show the buttons through their gaps.
        if (offset.value < -1f) Row(Modifier.matchParentSize().padding(vertical = 4.dp).clip(RoundedCornerShape(16.dp)), horizontalArrangement = Arrangement.End) {
            actions.forEach { action ->
                Column(
                    Modifier.width(SWIPE_BUTTON_WIDTH).fillMaxHeight().background(action.color)
                        .clickable { setOpenKey(null); action.onClick() }
                        .semantics { contentDescription = action.label },
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(action.icon, null, Modifier.size(20.dp), tint = Color.White)
                    Spacer(Modifier.height(3.dp))
                    Text(action.label, color = Color.White, fontSize = 12.sp)
                }
            }
        }
        Box(
            Modifier
                .offset { IntOffset(offset.value.roundToInt(), 0) }
                .pointerInput(key, widthPx) {
                    var velocity = 0f
                    detectHorizontalDragGestures(
                        onDragStart = { velocity = 0f },
                        onDragEnd = {
                            val open = swipeSettleOpen(offset.value, widthPx, velocity)
                            setOpenKey(if (open) key else null)
                            scope.launch { offset.animateTo(if (open) -widthPx else 0f, spring(stiffness = 700f)) }
                        },
                        onDragCancel = { scope.launch { offset.animateTo(if (latestOpen) -widthPx else 0f) } },
                    ) { change, amount ->
                        change.consume()
                        velocity = amount * 60f
                        scope.launch { offset.snapTo((offset.value + amount).coerceIn(-widthPx * 1.15f, 0f)) }
                    }
                },
        ) {
            content()
            // An open row closes on tap rather than opening the conversation.
            if (isOpen) Box(Modifier.matchParentSize().clickable { setOpenKey(null) })
        }
    }
}
