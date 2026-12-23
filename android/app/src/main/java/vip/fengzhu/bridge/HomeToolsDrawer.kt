package vip.fengzhu.bridge

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Velocity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

/** Progress is always the visible fraction, for both the title and the tools. */
@Stable
internal class HomeHeaderPanel(initial: Float) {
    var fraction by mutableFloatStateOf(initial)
        private set
    private var turnPoint = initial
    private var direction = 0
    private var animation: Job? = null

    fun takeOver() {
        animation?.cancel()
        turnPoint = fraction
        direction = 0
    }

    fun drag(dy: Float, height: Float, intentPx: Float): Float {
        if (height <= 0f || dy == 0f) return 0f
        val before = fraction
        fraction = (before + dy / height).coerceIn(0f, 1f)
        // Keep the last deliberate direction through a few pixels of release jitter.
        val travel = fraction - turnPoint
        if (abs(travel) >= minOf(intentPx / height, 0.18f)) direction = if (travel > 0) 1 else -1
        if (direction * travel > 0f) turnPoint = fraction
        return (fraction - before) * height
    }

    fun snapTarget(velocity: Float, flickPx: Float): Float = when {
        fraction == 0f || fraction == 1f -> fraction
        abs(velocity) >= flickPx -> if (velocity > 0f) 1f else 0f
        direction != 0 -> if (direction > 0) 1f else 0f
        else -> if (fraction >= 0.5f) 1f else 0f
    }

    fun animateTo(scope: CoroutineScope, target: Float, velocity: Float = 0f) {
        animation?.cancel()
        if (fraction == target) return
        val speed = if (velocity * (target - fraction) > 0f) velocity.coerceIn(-8f, 8f) else 0f
        animation = scope.launch {
            animate(fraction, target, initialVelocity = speed, animationSpec = spring(dampingRatio = 1f, stiffness = 1100f)) { v, _ ->
                fraction = v.coerceIn(0f, 1f)
            }
            fraction = target
        }
    }
}

@Stable
internal class HomeListHeaderState(
    private val scope: CoroutineScope,
    density: Float,
    private val onToolsLockCrossed: () -> Unit = {},
    private val isListAtTop: () -> Boolean,
) {
    val title = HomeHeaderPanel(1f)
    val tools = HomeHeaderPanel(0f)
    val heights = mutableMapOf<String, Int>()
    var toolsHeight = 0
    private val titleHeight get() = heights.values.sum().toFloat()
    private val intentPx = 12f * density
    private val flickPx = 250f * density
    // Strong magnetic snap-back for the pull-down utility drawer: peeking/expanding
    // retracts back closed unless the user pulls firmly past the lock threshold.
    private val toolsMinLockPullPx = 115f * density
    private val toolsStrongFlickPx = 1600f * density
    private val toolsStrongFlickMinPullPx = 60f * density
    private var inGesture = false
    private var canOpenTools = false
    private var toolsStartedOpen = false
    private var toolsPullPx = 0f
    private var toolsLockArmed = false
    private var settlingOnRelease = false
    private var touchReleaseVelocity = 0f

    private fun toolsLockThresholdPx(): Float = maxOf(toolsHeight * 1.25f, toolsMinLockPullPx)

    fun begin() {
        title.takeOver()
        tools.takeOver()
        toolsStartedOpen = tools.fraction >= 0.5f
        toolsPullPx = if (toolsStartedOpen) toolsLockThresholdPx() else 0f
        toolsLockArmed = toolsStartedOpen
        canOpenTools = tools.fraction > 0f || (isListAtTop() && title.fraction == 1f)
        settlingOnRelease = false
        touchReleaseVelocity = 0f
        inGesture = true
    }

    fun drag(dy: Float): Float {
        if (dy == 0f) return 0f
        if (!inGesture) begin()
        if (dy < 0f) {
            if (!toolsStartedOpen && toolsPullPx > 0f) {
                toolsPullPx = (toolsPullPx + dy).coerceAtLeast(0f)
                if (toolsPullPx < toolsLockThresholdPx() * 0.85f) toolsLockArmed = false
            }
            val used = tools.drag(dy, toolsHeight.toFloat(), intentPx)
            return used + title.drag(dy - used, titleHeight, intentPx)
        }
        val used = title.drag(dy, titleHeight, intentPx)
        val remaining = dy - used
        if (!canOpenTools || remaining <= 0f || toolsHeight <= 0) return used
        val toolsUsed = tools.drag(remaining, toolsHeight.toFloat(), intentPx)
        if (!toolsStartedOpen) {
            val threshold = toolsLockThresholdPx()
            val prevArmed = toolsLockArmed
            toolsPullPx = (toolsPullPx + remaining).coerceAtMost(threshold * 1.5f)
            val nowArmed = tools.fraction >= 0.9f && toolsPullPx >= threshold
            toolsLockArmed = nowArmed
            if (nowArmed && !prevArmed) onToolsLockCrossed()
        }
        return used + toolsUsed
    }

    fun noteTouchRelease(tracked: Float, shortSwipeAverage: Float) {
        touchReleaseVelocity = if (abs(tracked) >= flickPx) tracked else shortSwipeAverage
    }

    internal fun toolsSnapTarget(velocity: Float): Float {
        if (toolsStartedOpen) {
            // Once locked open, a normal upward swipe or flick closes cleanly.
            return tools.snapTarget(velocity, flickPx)
        }
        if (tools.fraction <= 0f) return 0f
        if (velocity <= -flickPx) return 0f
        val threshold = toolsLockThresholdPx()
        val lockedByDistance = toolsLockArmed && tools.fraction >= 0.9f && toolsPullPx >= threshold
        val lockedByStrongFlick = velocity >= toolsStrongFlickPx && toolsPullPx >= toolsStrongFlickMinPullPx && tools.fraction >= 0.45f
        return if (lockedByDistance || lockedByStrongFlick) 1f else 0f
    }

    fun release(reportedVelocity: Float) {
        if (!inGesture) return
        inGesture = false
        val velocity = if (abs(reportedVelocity) < flickPx && abs(touchReleaseVelocity) >= flickPx) touchReleaseVelocity else reportedVelocity
        val titleTarget = title.snapTarget(velocity, flickPx)
        val toolsTarget = toolsSnapTarget(velocity)
        settlingOnRelease = (title.fraction > 0f && title.fraction < 1f) ||
            (tools.fraction > 0f && tools.fraction < 1f) ||
            toolsTarget != tools.fraction
        title.animateTo(scope, titleTarget, velocity / titleHeight.coerceAtLeast(1f))
        tools.animateTo(scope, toolsTarget, velocity / toolsHeight.coerceAtLeast(1))
    }

    fun expandTitle() {
        release(0f)
        title.animateTo(scope, 1f)
    }

    fun toggleTools() {
        release(0f)
        tools.animateTo(scope, if (tools.fraction >= 0.5f) 0f else 1f)
    }

    val connection = object : NestedScrollConnection {
        override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset =
            if (source == NestedScrollSource.UserInput) Offset(0f, drag(available.y)) else Offset.Zero

        override suspend fun onPreFling(available: Velocity): Velocity {
            release(available.y)
            // The list only inherits a fling once the drag has cleared the panel.
            return if (settlingOnRelease) Velocity(0f, available.y) else Velocity.Zero
        }
    }
}

/** Observe touch without consuming it. A stationary finger also catches a moving header. */
internal fun Modifier.trackHomeHeader(state: HomeListHeaderState): Modifier = pointerInput(state) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        val tracker = VelocityTracker()
        tracker.addPointerInputChange(down)
        state.begin()
        try {
            do {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                tracker.addPointerInputChange(change)
                if (!change.pressed) {
                    val elapsed = change.uptimeMillis - down.uptimeMillis
                    val distance = change.position - down.position
                    // Very short flicks can reach UP with only one delivered MOVE.
                    val average = if (elapsed in 1..90 && abs(distance.y) > maxOf(viewConfiguration.touchSlop, abs(distance.x))) {
                        distance.y * 1000f / elapsed
                    } else 0f
                    state.noteTouchRelease(tracker.calculateVelocity().y, average)
                    awaitPointerEvent(PointerEventPass.Final)
                }
            } while (change.pressed)
            state.release(tracker.calculateVelocity().y)
        } finally {
            state.release(0f)
        }
    }
}

@Composable
internal fun ToolsDrawerContainer(state: HomeListHeaderState, content: @Composable () -> Unit) {
    Box(
        Modifier.fillMaxWidth().clipToBounds().layout { measurable, constraints ->
            val placeable = measurable.measure(constraints.copy(minHeight = 0))
            state.toolsHeight = placeable.height
            val f = state.tools.fraction
            val height = (placeable.height * f).roundToInt()
            layout(placeable.width, height) {
                if (height > 0) placeable.placeWithLayer(0, height - placeable.height) { alpha = (f * 1.35f).coerceIn(0f, 1f) }
            }
        },
    ) { content() }
}
