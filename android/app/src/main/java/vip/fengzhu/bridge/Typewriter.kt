package vip.fengzhu.bridge

import androidx.compose.animation.core.AnimationVector
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.TwoWayConverter
import androidx.compose.animation.core.VectorizedFiniteAnimationSpec
import androidx.compose.animation.core.snap
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.Flow

/**
 * Replies arrive whole: the desktop agents write a message only once it is
 * finished, so a long answer used to appear all at once (user 2026-11-29). A
 * reply that just arrived is unrolled like typing instead; one already read,
 * or older than [FRESH_MS], shows whole at once. Code blocks and tables come
 * in as one piece so the layout does not jump. 2026-12-09: about 250 characters
 * a second, at most 3 s (2 s made long replies burst in; 50 and then 100 a
 * second still read as slow).
 */
private const val FRESH_MS = 90_000L
private const val MIN_MS = 350L
private const val MAX_MS = 3_000L
private const val MS_PER_CHAR = 4L

/**
 * The newest characters fade in rather than popping up a few at a time: the
 * last [FADE_CHARS] shown rise from clear to full ink (2026-12-13, "动效不太好").
 * At 250 a second each one takes about 0.1 s; once all are shown, the ones
 * still fading finish over [FADE_OUT_MS].
 */
internal const val FADE_CHARS = 28
private const val FADE_OUT_MS = 180f

/** Characters of each reply already on screen, kept across reopening the conversation. */
private object TypewriterSeen {
    private val shown = HashMap<String, Int>()
    fun get(id: String): Int? = synchronized(shown) { shown[id] }
    fun put(id: String, length: Int) = synchronized(shown) {
        if (shown.size > 2_000) shown.clear()
        shown[id] = length
    }
}

/** How long unrolling [chars] new characters takes: brisk for short replies, at most 3 s. */
internal fun typewriterDurationMs(chars: Int): Long = (chars * MS_PER_CHAR).coerceIn(MIN_MS, MAX_MS)

/**
 * Where to cut [text] after about [count] characters without leaving a code
 * fence or a table half drawn, nor a surrogate pair split.
 */
internal fun typewriterCut(text: String, count: Int): Int {
    if (count >= text.length) return text.length
    var cut = count.coerceAtLeast(0)
    if (cut > 0 && Character.isHighSurrogate(text[cut - 1])) cut++
    // Inside a ``` fence: show the whole block.
    var fences = 0
    var i = text.indexOf("```")
    while (i in 0 until cut) { fences++; i = text.indexOf("```", i + 3) }
    if (fences % 2 == 1) {
        val close = text.indexOf("```", cut)
        if (close < 0) return text.length
        val end = text.indexOf('\n', close + 3)
        return if (end < 0) text.length else end
    }
    // Inside a table (lines starting with |): show the whole table.
    val lineStart = text.lastIndexOf('\n', (cut - 1).coerceAtLeast(0)).let { if (it < 0) 0 else it + 1 }
    if (text.startsWith("|", lineStart) || text.getOrNull(lineStart) == '|') {
        var end = text.indexOf('\n', cut)
        while (end >= 0 && text.getOrNull(end + 1) == '|') end = text.indexOf('\n', end + 1)
        return if (end < 0) text.length else end
    }
    // Within a line's leading marks (a heading's #s, a quote, a list bullet):
    // show them with the first character after. Cut at "#", the line drew as
    // an empty top-level heading, a frame later "##" as a smaller one, and the
    // reply shrank by the difference (a 9 px dip, 2026-12-13).
    BlockMark.find(text.substring(lineStart, minOf(text.length, lineStart + 12)))?.let { mark ->
        val first = lineStart + mark.value.length + 1
        if (cut < first) cut = minOf(text.length, first).let { if (it < text.length && Character.isLowSurrogate(text[it])) it + 1 else it }
    }
    // Inside **bold** or `code` on this line: show up to its closing mark, so
    // the marks never show as text and then turn into bold a moment later.
    for (mark in arrayOf("**", "`")) {
        var count = 0
        var j = text.indexOf(mark, lineStart)
        while (j in 0 until cut) { count++; j = text.indexOf(mark, j + mark.length) }
        if (count % 2 == 1) {
            val close = text.indexOf(mark, cut)
            val lineEnd = text.indexOf('\n', cut).let { if (it < 0) text.length else it }
            if (close in 0 until lineEnd) cut = close + mark.length
        }
    }
    codexDirectiveEndIfInside(text, lineStart, cut)?.let { cut = maxOf(cut, it) }
    return cut.coerceAtMost(text.length)
}

private val BlockMark = Regex("^ {0,3}(?:#{1,6} +|> ?|[-*+] +|\\d{1,3}[.)] +)")

/** Whether a reply should unroll: new to this phone and sent within [FRESH_MS]. */
internal fun typewriterStart(seen: Int?, length: Int, sentAt: Long?, now: Long): Int = when {
    seen != null -> seen.coerceAtMost(length)
    sentAt == null || now - sentAt > FRESH_MS || now - sentAt < -FRESH_MS -> length
    else -> 0
}

/**
 * A reply as it shows now: [text] so far and, while its newest characters are
 * still fading in, [fade] (0 while typing, rising to 1 as they finish); null
 * once the whole reply is in full ink.
 */
class TypedReply(val text: String, val fade: Float?)

/** Ink of a character [fromEnd] places from the end of what is shown (1 = newest), at [fade]. */
internal fun typingAlpha(fromEnd: Int, fade: Float): Float =
    ((fromEnd - 1).toFloat() / FADE_CHARS + fade).coerceIn(0f, 1f)

/** The part of a reply to show now; grows to the whole text over at most 3 s. */
@Composable
fun rememberTypedText(id: String, text: String, sentAt: Long?): TypedReply {
    val start = remember(id) { typewriterStart(TypewriterSeen.get(id), text.length, sentAt, System.currentTimeMillis()) }
    var shown by remember(id) { mutableIntStateOf(start) }
    var fade by remember(id) { mutableFloatStateOf(if (start >= text.length) 1f else 0f) }
    LaunchedEffect(id, text) {
        val from = shown.coerceAtMost(text.length)
        if (from < text.length) {
            fade = 0f
            val duration = typewriterDurationMs(text.length - from)
            val t0 = withFrameMillis { it }
            while (true) {
                val now = withFrameMillis { it }
                val p = ((now - t0).toFloat() / duration).coerceIn(0f, 1f)
                shown = typewriterCut(text, from + ((text.length - from) * p).toInt())
                if (p >= 1f || shown >= text.length) break
            }
        }
        shown = text.length
        TypewriterSeen.put(id, text.length)
        if (fade < 1f) {
            val start0 = fade
            val t1 = withFrameMillis { it }
            while (fade < 1f) {
                val now = withFrameMillis { it }
                fade = (start0 + (now - t1) / FADE_OUT_MS).coerceAtMost(1f)
            }
        }
    }
    return TypedReply(if (shown >= text.length) text else text.substring(0, shown), fade.takeIf { it < 1f })
}

/**
 * Whether [item]'s footer should still wait: its text is being typed, or it is
 * a fresh reply that came in empty and is about to be. Shown for the empty
 * block, the footer was taken away again when the text arrived, and the page
 * dipped by its height (2026-12-13).
 */
@Composable
fun replyTyping(item: HistoryItem, typed: TypedReply?): Boolean =
    typed?.fade != null || (item.type == "agentMessage" && item.text.isBlank() && remember(item.id) { typewriterUnrollsFromStart(item) })

/**
 * Whether [item] is a reply that will be typed out from its first character.
 * A fresh reply can first arrive empty and get its text a moment later; it
 * counts too, or it would show at full height before the text comes.
 */
internal fun typewriterUnrollsFromStart(item: HistoryItem): Boolean =
    item.type == "agentMessage" &&
        typewriterStart(TypewriterSeen.get(item.id), item.text.length.coerceAtLeast(1), historyItemTimestamp(item), System.currentTimeMillis()) == 0

/** A reply's text as it should show now; other items are shown whole. */
@Composable
fun typedReply(item: HistoryItem): TypedReply =
    if (item.type == "agentMessage" && item.text.isNotBlank()) rememberTypedText(item.id, item.text, historyItemTimestamp(item)) else TypedReply(item.text, null)

/**
 * The height the newest reply shows to the message list while it is typed out.
 *
 * The list is reversed, so a reply that grows a line pushes everything above
 * it up by that line. Correcting that afterwards by scrolling lands a frame
 * late: the page jumped a line and back each time the text wrapped (user
 * 2026-12-09, "一闪一闪"). Instead the reply reports [shown] and the list is
 * moved in the same frame as that changes: following the bottom, [shown]
 * slides to the new height, so lines glide up; scrolled up, it is set at once
 * together with a scroll of the same amount, so nothing on screen moves.
 */
class ReplyGrowth {
    /** The reply this applies to; another key starts over. */
    var key: Any? = null
    /** Height the reply's content measured, -1 before it has been. */
    var measured by mutableIntStateOf(-1)
    /** Height reported to the list, -1 to report [measured] as is. */
    var shown by mutableIntStateOf(-1)
    /** Counts the blocks this has started over for. */
    var arrival by mutableIntStateOf(0)
        private set
    // Counted apart from the state: reset runs in composition, which must not read what it then changes.
    private var arrivals = 0

    /**
     * Each measured height with the block it belongs to. The height alone is
     * not enough: a new block exactly as tall as the one before it (two
     * "上下文已压缩" lines in a row) changed nothing, so it stayed at no height
     * and was not seen until the conversation was opened again (2026-12-31).
     */
    val measurements: Flow<Pair<Int, Int>> get() = snapshotFlow { arrival to measured }

    /** Whether part of the reply is still held back below its shown height. */
    val growing: Boolean get() = shown >= 0 && shown < measured

    /** Starts over for [newKey]; a reply that has [justArrived] starts at no height and rises in. */
    fun reset(newKey: Any?, justArrived: Boolean) {
        if (newKey == key) return
        key = newKey
        arrival = ++arrivals
        measured = -1
        shown = if (justArrived) 0 else -1
    }
}

/**
 * Whether the message list is actively following the newest content at the
 * bottom. Touching or holding the list pauses following immediately — even
 * before crossing drag slop or while still inside the bottom threshold — so
 * incoming lines neither push content out from under the reader's finger nor
 * replay placement springs on older rows.
 */
internal fun isViewportFollowing(
    followLatest: Boolean,
    pointerHolding: Boolean,
    isScrollInProgress: Boolean,
    automaticScroll: Boolean,
): Boolean = followLatest && !pointerHolding && (automaticScroll || !isScrollInProgress)

/**
 * Whether a height change on the newest reply at [growthItemIndex] shifts
 * earlier rows in a reversed LazyColumn anchored at [firstVisibleItemIndex].
 * When [growthItemIndex] is strictly smaller than [firstVisibleItemIndex], the
 * growing block sits below the scroll anchor (inside bottom content padding)
 * and expands downward without moving the anchored row or anything above it.
 */
internal fun shouldCompensateReplyGrowth(
    growthItemIndex: Int?,
    firstVisibleItemIndex: Int,
): Boolean = growthItemIndex != null && growthItemIndex >= firstVisibleItemIndex

/**
 * Placement motion for the rows of a conversation: [spec] normally, none while
 * the newest reply grows or while the viewport is held/scrolled up, so the rows
 * above move with it in the same frame instead of trailing behind on a spring.
 * Decided when each move starts: switching the rows' spec in composition
 * recomposed every visible row each time a reply started or stopped growing,
 * and that frame was dropped (2026-12-13).
 */
class GrowthAwarePlacement(
    private val growth: ReplyGrowth,
    private val spec: FiniteAnimationSpec<IntOffset>,
    private val allowAnimation: () -> Boolean = { true },
) : FiniteAnimationSpec<IntOffset> {
    // hold() has already matched the scroll offset to the new height.
    // At that point growing is false. A placement spring would replay the
    // compensated line height on older rows only, even though they did not move.
    fun forViewport(followLatest: Boolean): FiniteAnimationSpec<IntOffset>? =
        if (followLatest) this else null

    override fun <V : AnimationVector> vectorize(converter: TwoWayConverter<IntOffset, V>): VectorizedFiniteAnimationSpec<V> =
        if (growth.growing || !allowAnimation()) snap<IntOffset>().vectorize(converter) else spec.vectorize(converter)
}

/**
 * Reports [growth]'s shown height for this content, drawn from the top. What
 * is below that height is not drawn: it used to run on past the item into the
 * room under the list, where it showed through the floating status pill
 * (2026-12-13). Instead the last [fadeEdge] above the cut fade out while more
 * is still to come, so each new line rises out of a soft edge.
 */
fun Modifier.showingReplyGrowth(growth: ReplyGrowth, fadeEdge: androidx.compose.ui.unit.Dp = 28.dp): Modifier = this
    .graphicsLayer {
        // Only while some of the reply is held back; whole, it draws as usual.
        val growing = growth.growing
        compositingStrategy = if (growing) CompositingStrategy.Offscreen else CompositingStrategy.Auto
        clip = growing
    }
    .drawWithContent {
        drawContent()
        val hidden = growth.measured - size.height
        if (hidden <= 0.5f) return@drawWithContent
        val edge = fadeEdge.toPx().coerceAtMost(size.height)
        // Fully soft only once a whole edge's worth is still hidden.
        val depth = (hidden / edge).coerceIn(0f, 1f)
        drawRect(
            Brush.verticalGradient(
                0f to Color.Black,
                1f to Color.Black.copy(alpha = 1f - depth),
                startY = size.height - edge,
                endY = size.height,
            ),
            topLeft = androidx.compose.ui.geometry.Offset(0f, size.height - edge),
            size = androidx.compose.ui.geometry.Size(size.width, edge),
            blendMode = BlendMode.DstIn,
        )
    }
    .layout { measurable, constraints ->
        val placeable = measurable.measure(constraints)
        if (growth.measured != placeable.height) growth.measured = placeable.height
        val shown = growth.shown
        val height = if (shown < 0) placeable.height else shown.coerceAtMost(placeable.height)
        layout(placeable.width, height) { placeable.place(0, 0) }
    }

/**
 * Moves a reply's shown height towards its measured height at a steady speed.
 *
 * The text grows a line (about 70 px) at a time, a few times a second. Going
 * to each new height in its own animation made the page push and stop once a
 * line. Here the speed follows the average rate of growth, and the shown
 * height trails the measured one by about [LEAD_S] of that, so there is
 * always a little left to show and the motion does not stop between lines.
 */
class ReplyFollower(start: Float) {
    private var pos = start
    private var lastMeasured = start
    private var velocity = 0f
    /** Average growth, px a second. */
    var rate = 0f
        private set

    /** The height to show after [dt] seconds, or null once it has caught up and growth has stopped. */
    fun step(measured: Int, dt: Float): Int? {
        val m = measured.toFloat()
        if (m < pos) pos = m
        val grown = (m - lastMeasured).coerceAtLeast(0f)
        lastMeasured = m
        rate += (grown / dt - rate) * (dt / RATE_S).coerceAtMost(1f)
        val behind = m - pos
        if (behind < 0.5f && rate < STOP_RATE) return null
        val target = (rate + (behind - rate * LEAD_S) / CATCH_UP_S).coerceAtLeast(0f)
        velocity += (target - velocity) * (dt / SMOOTH_S).coerceAtMost(1f)
        // Ease in to the last line instead of running into it: at 20+ px a
        // frame, stopping dead read as a jolt (2026-12-09).
        velocity = velocity.coerceAtMost(behind / BRAKE_S)
        pos = (pos + velocity * dt).coerceAtMost(m)
        return pos.toInt()
    }

    private companion object {
        const val RATE_S = 0.3f
        const val LEAD_S = 0.08f
        const val CATCH_UP_S = 0.25f
        const val SMOOTH_S = 0.15f
        const val STOP_RATE = 20f
        const val BRAKE_S = 0.1f
    }
}
