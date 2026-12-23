package vip.fengzhu.bridge

import android.os.SystemClock
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.lazy.LazyListItemInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlin.math.abs

/** Hold time before a row lifts for drag-reordering (longer than a tap or a slow scroll start). */
internal const val THREAD_STAGE_1_HOLD_MS = 550L

/** Movement threshold after Stage 1 that cancels Stage 2 and enters active drag-reorder. */
internal const val THREAD_DRAG_ACTIVATE_DP = 5f

internal fun clampThreadDragCornerDp(dp: androidx.compose.ui.unit.Dp): androidx.compose.ui.unit.Dp =
    dp.coerceAtLeast(0.dp)

internal fun clampThreadDragElevationDp(dp: androidx.compose.ui.unit.Dp): androidx.compose.ui.unit.Dp =
    dp.coerceAtLeast(0.dp)

internal fun clampThreadDragBorderAlpha(alpha: Float): Float = alpha.coerceIn(0f, 1f)

/**
 * Ensures layout-based swap direction still matches the logical order so a
 * second pointer event arriving before LazyColumn finishes re-laying out
 * cannot double-swap using stale item indices.
 */
internal fun isSwapDirectionConsistent(
    currentLayoutIndex: Int,
    targetLayoutIndex: Int,
    fromOrderIndex: Int,
    toOrderIndex: Int,
): Boolean = (targetLayoutIndex > currentLayoutIndex) == (toOrderIndex > fromOrderIndex)

/** Identifies a hit-tested row inside the home conversation LazyColumn. */
internal data class DragItemDescriptor(
    val itemKey: Any,
    val thread: ThreadSummary,
    /** Reorderable section id (e.g. "flat", "pinned", "chats"), or null if menu-only (archived). */
    val sectionId: String?,
)

@Stable
internal class ThreadListDragController(
    private val scope: CoroutineScope,
    private val haptics: KhHaptics,
) {
    var heldItemKey by mutableStateOf<Any?>(null)
        private set
    var heldThreadId by mutableStateOf<String?>(null)
        private set
    var heldSectionId by mutableStateOf<String?>(null)
        private set
    var isDragging by mutableStateOf(false)
        private set
    var dragOffsetY by mutableFloatStateOf(0f)
        private set
    var pointerYInViewport by mutableFloatStateOf(Float.NaN)
        private set
    var didReorder by mutableStateOf(false)
        private set

    /** Live visual order of the active section while dragging (null when idle). */
    var liveSectionOrder by mutableStateOf<Pair<String, List<String>>?>(null)
        private set

    /** Settling animation after finger lift so the dropped card glides into its slot. */
    var settlingItemKey by mutableStateOf<Any?>(null)
        private set
    private val settleOffset = Animatable(0f)

    fun isItemHeld(itemKey: Any): Boolean = heldItemKey == itemKey
    fun isItemActivelyDragging(itemKey: Any): Boolean = isDragging && heldItemKey == itemKey
    fun isItemSettling(itemKey: Any): Boolean = settlingItemKey == itemKey

    fun visualOffsetY(itemKey: Any): Float = when {
        heldItemKey == itemKey -> dragOffsetY
        settlingItemKey == itemKey -> settleOffset.value
        else -> 0f
    }

    fun startHold(
        descriptor: DragItemDescriptor,
        initialSectionIds: List<String>,
        pointerY: Float,
    ) {
        settlingItemKey = null
        heldItemKey = descriptor.itemKey
        heldThreadId = descriptor.thread.id
        heldSectionId = descriptor.sectionId
        isDragging = false
        dragOffsetY = 0f
        didReorder = false
        pointerYInViewport = pointerY
        liveSectionOrder = descriptor.sectionId?.let { it to initialSectionIds }
        haptics.lift()
    }

    fun beginDragging(
        initialDeltaY: Float,
        pointerY: Float,
        listState: LazyListState,
        resolveItem: (Any) -> DragItemDescriptor?,
    ) {
        if (heldItemKey == null) return
        isDragging = true
        dragOffsetY = initialDeltaY
        pointerYInViewport = pointerY
        checkAndSwap(listState, resolveItem)
    }

    fun onDragBy(
        deltaY: Float,
        pointerY: Float,
        listState: LazyListState,
        resolveItem: (Any) -> DragItemDescriptor?,
    ) {
        if (!isDragging || heldItemKey == null) return
        dragOffsetY += deltaY
        pointerYInViewport = pointerY
        checkAndSwap(listState, resolveItem)
    }

    fun onAutoScrolled(
        consumedY: Float,
        listState: LazyListState,
        resolveItem: (Any) -> DragItemDescriptor?,
    ) {
        if (!isDragging || heldItemKey == null || consumedY == 0f) return
        dragOffsetY += consumedY
        checkAndSwap(listState, resolveItem)
    }

    private fun checkAndSwap(
        listState: LazyListState,
        resolveItem: (Any) -> DragItemDescriptor?,
    ) {
        val activeKey = heldItemKey ?: return
        val activeSection = heldSectionId ?: return
        val currentOrder = liveSectionOrder?.takeIf { it.first == activeSection }?.second ?: return
        val visible = listState.layoutInfo.visibleItemsInfo
        val currentInfo = visible.firstOrNull { it.key == activeKey } ?: return
        val draggedCenterY = currentInfo.offset + currentInfo.size * 0.5f + dragOffsetY

        // Find the immediate neighbor in the same section whose midpoint we crossed.
        val targetInfo: LazyListItemInfo = (if (dragOffsetY > 0f) {
            visible
                .filter { it.index > currentInfo.index && resolveItem(it.key)?.sectionId == activeSection }
                .firstOrNull { draggedCenterY > it.offset + it.size * 0.5f }
        } else if (dragOffsetY < 0f) {
            visible
                .filter { it.index < currentInfo.index && resolveItem(it.key)?.sectionId == activeSection }
                .lastOrNull { draggedCenterY < it.offset + it.size * 0.5f }
        } else {
            null
        }) ?: return

        val fromThreadId = heldThreadId ?: return
        val targetThreadId = resolveItem(targetInfo.key)?.thread?.id ?: return
        val fromIdx = currentOrder.indexOf(fromThreadId)
        val toIdx = currentOrder.indexOf(targetThreadId)
        if (fromIdx < 0 || toIdx < 0 || fromIdx == toIdx) return
        if (!isSwapDirectionConsistent(currentInfo.index, targetInfo.index, fromIdx, toIdx)) return

        val updated = moveThreadId(currentOrder, fromIdx, toIdx)
        val heightCompensation = if (targetInfo.index > currentInfo.index) -targetInfo.size.toFloat() else targetInfo.size.toFloat()
        val pinTopViewport = listState.firstVisibleItemIndex == 0 && (currentInfo.index == 0 || targetInfo.index == 0)
        val savedTopOffset = listState.firstVisibleItemScrollOffset

        liveSectionOrder = activeSection to updated
        dragOffsetY += heightCompensation
        didReorder = true
        haptics.dragSwap()
        if (pinTopViewport) {
            listState.requestScrollToItem(0, savedTopOffset)
        }
    }

    var lastDraggedThreadId: String? = null
        private set

    fun finishDrag(onCommit: (sectionId: String, orderedIds: List<String>) -> Unit) {
        val key = heldItemKey
        val draggedThread = heldThreadId
        val section = heldSectionId
        val committed = liveSectionOrder?.takeIf { it.first == section }?.second
        val wasReordered = didReorder
        val remainingOffset = dragOffsetY

        lastDraggedThreadId = draggedThread
        heldItemKey = null
        heldThreadId = null
        heldSectionId = null
        isDragging = false
        dragOffsetY = 0f
        pointerYInViewport = Float.NaN
        didReorder = false
        liveSectionOrder = null

        if (wasReordered && section != null && committed != null) {
            onCommit(section, committed)
        }
        if (key != null && abs(remainingOffset) > 0.5f) {
            settlingItemKey = key
            scope.launch {
                try {
                    settleOffset.snapTo(remainingOffset)
                    settleOffset.animateTo(
                        0f,
                        spring(dampingRatio = 0.82f, stiffness = 540f),
                    )
                } finally {
                    if (settlingItemKey == key) settlingItemKey = null
                }
            }
        } else {
            settlingItemKey = null
        }
    }

    fun cancelForMenu() {
        heldItemKey = null
        heldThreadId = null
        heldSectionId = null
        isDragging = false
        dragOffsetY = 0f
        pointerYInViewport = Float.NaN
        didReorder = false
        liveSectionOrder = null
        settlingItemKey = null
    }
}

@Composable
internal fun rememberThreadListDragController(haptics: KhHaptics): ThreadListDragController {
    val scope = rememberCoroutineScope()
    return remember(scope, haptics) { ThreadListDragController(scope, haptics) }
}

/**
 * Gently auto-scrolls [listState] when the user drags a lifted conversation row
 * into the top or bottom edge band of the viewport.
 */
@Composable
internal fun ThreadListDragAutoScroll(
    controller: ThreadListDragController,
    listState: LazyListState,
    resolveItem: (Any) -> DragItemDescriptor?,
) {
    val latestResolve by rememberUpdatedState(resolveItem)
    val density = LocalDensity.current
    LaunchedEffect(controller.isDragging, listState) {
        if (!controller.isDragging) return@LaunchedEffect
        val edgePx = with(density) { 76.dp.toPx() }
        val maxSpeedPxPerFrame = with(density) { 16.dp.toPx() }
        while (controller.isDragging) {
            withFrameNanos { }
            val pointerY = controller.pointerYInViewport
            if (pointerY.isNaN()) continue
            val viewportHeight = listState.layoutInfo.viewportSize.height.toFloat()
            if (viewportHeight <= 0f) continue
            val speed = when {
                pointerY < edgePx -> {
                    val ratio = ((edgePx - pointerY) / edgePx).coerceIn(0f, 1f)
                    -maxSpeedPxPerFrame * ratio * ratio
                }
                pointerY > viewportHeight - edgePx -> {
                    val ratio = ((pointerY - (viewportHeight - edgePx)) / edgePx).coerceIn(0f, 1f)
                    maxSpeedPxPerFrame * ratio * ratio
                }
                else -> 0f
            }
            if (speed != 0f) {
                val consumed = listState.scrollBy(speed)
                if (consumed != 0f) {
                    controller.onAutoScrolled(consumed, listState, latestResolve)
                }
            }
        }
    }
}

/**
 * Container-level two-stage long-press & drag-reorder gesture attached directly
 * to the LazyColumn (or its immediate wrapper) so pointer coordinates never
 * oscillate with item scale/translation transforms.
 *
 * - Normal tap (< 550 ms), vertical scroll and a sideways swipe pass through untouched.
 * - Hold >= 550 ms -> haptic + row lifts & enlarges for dragging.
 * - Move >= 5 dp -> smooth 1:1 drag-reorder with micro-tick swaps & auto-scroll.
 * Row actions (pin, rename, archive) are on a left swipe, not on a long press.
 */
internal fun Modifier.twoStageThreadListGesture(
    enabled: Boolean,
    listState: LazyListState,
    controller: ThreadListDragController,
    haptics: KhHaptics,
    resolveItem: (Any) -> DragItemDescriptor?,
    sectionIds: (String) -> List<String>,
    onCommitOrder: (sectionId: String, orderedIds: List<String>) -> Unit,
): Modifier = composed {
    val latestEnabled by rememberUpdatedState(enabled)
    val latestListState by rememberUpdatedState(listState)
    val latestResolve by rememberUpdatedState(resolveItem)
    val latestSectionIds by rememberUpdatedState(sectionIds)
    val latestCommit by rememberUpdatedState(onCommitOrder)
    val density = LocalDensity.current

    pointerInput(controller, density) {
        val dragActivatePx = with(density) { THREAD_DRAG_ACTIVATE_DP.dp.toPx() }
        val touchSlop = viewConfiguration.touchSlop
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            if (!latestEnabled) return@awaitEachGesture
            val touchY = down.position.y - latestListState.layoutInfo.beforeContentPadding
            val hitInfo = latestListState.layoutInfo.visibleItemsInfo.firstOrNull { item ->
                val top = item.offset.toFloat()
                val bottom = (item.offset + item.size).toFloat()
                touchY in top..bottom
            } ?: return@awaitEachGesture
            val descriptor = latestResolve(hitInfo.key) ?: return@awaitEachGesture

            // Phase 0: wait for Stage-1 hold without consuming taps or scroll drags.
            val stage1Deadline = SystemClock.uptimeMillis() + THREAD_STAGE_1_HOLD_MS
            var abortedBeforeStage1 = false
            var lastPosition = down.position
            while (true) {
                val remaining = (stage1Deadline - SystemClock.uptimeMillis())
                if (remaining <= 0L) break
                val event = withTimeoutOrNull(remaining) {
                    awaitPointerEvent(PointerEventPass.Initial)
                } ?: break
                val change = event.changes.firstOrNull { it.id == down.id }
                if (change == null || !change.pressed) {
                    abortedBeforeStage1 = true
                    break
                }
                lastPosition = change.position
                if ((change.position - down.position).getDistance() > touchSlop) {
                    abortedBeforeStage1 = true
                    break
                }
            }
            if (abortedBeforeStage1) return@awaitEachGesture

            // Non-reorderable rows (e.g. archived) have nothing to drag.
            val sectionId = descriptor.sectionId ?: return@awaitEachGesture

            // Phase 1: Stage-1 triggered! Lift row + crisp pickup vibration.
            val initialIds = latestSectionIds(sectionId)
            controller.startHold(descriptor, initialIds, lastPosition.y)

            // Phase 2: drag on movement; lifting without moving just drops the row back.
            var dragged = false
            var completed = false
            var cumulative = Offset.Zero
            var lastDragPosition = lastPosition
            try {
                while (true) {
                    val event = awaitPointerEvent(PointerEventPass.Initial)
                    val change = event.changes.firstOrNull { it.id == down.id }
                    if (change == null) break
                    // Compute finger displacement BEFORE consuming: Compose's
                    // positionChange() returns Offset.Zero once a change is consumed.
                    val delta = change.position - lastDragPosition
                    lastDragPosition = change.position
                    event.changes.forEach { it.consume() }
                    if (!change.pressed) break
                    if (!dragged) {
                        cumulative += delta
                        if (cumulative.getDistance() >= dragActivatePx) {
                            dragged = true
                            controller.beginDragging(cumulative.y, change.position.y, latestListState, latestResolve)
                        }
                    } else if (delta.y != 0f) {
                        controller.onDragBy(delta.y, change.position.y, latestListState, latestResolve)
                    }
                }
                completed = true
                controller.finishDrag(latestCommit)
            } finally {
                if (!completed) {
                    controller.cancelForMenu()
                }
            }
        }
    }
}

/**
 * Silky lift, enlargement, floating shadow, and vertical tracking modifier for
 * each conversation row participating in two-stage drag-reordering.
 */
internal fun Modifier.draggableThreadRowEffect(
    itemKey: Any,
    controller: ThreadListDragController,
    accentColor: Color,
    shadowTint: Color,
): Modifier = composed {
    val held = controller.isItemHeld(itemKey)
    val dragging = controller.isItemActivelyDragging(itemKey)
    val settling = controller.isItemSettling(itemKey)
    val scale by animateFloatAsState(
        targetValue = when {
            dragging -> 1.042f
            held -> 1.032f
            else -> 1f
        },
        animationSpec = spring(dampingRatio = 0.72f, stiffness = 520f),
        label = "thread-drag-scale",
    )
    val elevation by animateDpAsState(
        targetValue = when {
            dragging -> 14.dp
            held -> 10.dp
            else -> 0.dp
        },
        animationSpec = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 500f),
        label = "thread-drag-elevation",
    )
    val corner by animateDpAsState(
        targetValue = if (held || dragging) 14.dp else 0.dp,
        animationSpec = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMedium),
        label = "thread-drag-corner",
    )
    val borderAlpha by animateFloatAsState(
        targetValue = if (held || dragging) 0.36f else 0f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 500f),
        label = "thread-drag-border",
    )
    // Always clamp non-negative visual properties: RoundedCornerShape.createOutline
    // throws IllegalArgumentException if an animating Dp ever dips below 0.dp.
    val safeElevation = clampThreadDragElevationDp(elevation)
    val safeCorner = clampThreadDragCornerDp(corner)
    val safeBorderAlpha = clampThreadDragBorderAlpha(borderAlpha)
    val safeScale = scale.coerceAtLeast(0.5f)
    val z = when {
        held || dragging -> 20f
        settling -> 10f
        else -> 0f
    }
    this
        .zIndex(z)
        .graphicsLayer {
            translationY = controller.visualOffsetY(itemKey)
            scaleX = safeScale
            scaleY = safeScale
            shadowElevation = safeElevation.toPx()
            shape = RoundedCornerShape(safeCorner)
            clip = (held || dragging) && safeCorner > 0.dp
            ambientShadowColor = shadowTint
            spotShadowColor = shadowTint
        }
        .then(
            if (safeBorderAlpha > 0.01f) {
                Modifier.border(1.dp, accentColor.copy(alpha = safeBorderAlpha), RoundedCornerShape(safeCorner))
            } else {
                Modifier
            },
        )
}
