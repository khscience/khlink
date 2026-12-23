package vip.fengzhu.bridge

import kotlin.math.abs

/**
 * Hysteresis scroll tracker for the Markdown reader's floating top chrome.
 *
 * All distances are in dp (density-independent pixels) so high-DPI phones do
 * not feel overly twitchy. Collapsing takes a clear downward-reading scroll;
 * revealing while mid-article requires a deliberate pull so small reading
 * adjustments or thumb tremors never pop the header back out.
 */
internal class MarkdownChromeScrollTracker(
    private val collapseThresholdDp: Float = 72f,
    private val revealThresholdDp: Float = 150f,
    private val minScrollForCollapseDp: Float = 96f,
    private val topPinThresholdDp: Float = 12f,
    private val noiseDeadzoneDp: Float = 2f,
    private val reversalResetDp: Float = 12f,
    private val cooldownMs: Long = 350L,
) {
    var visible: Boolean = true
        private set

    private var downAccumDp: Float = 0f
    private var upAccumDp: Float = 0f
    private var opposeDp: Float = 0f
    private var suppressUntilMs: Long = 0L

    fun reset(visible: Boolean = true, nowMs: Long = 0L) {
        this.visible = visible
        downAccumDp = 0f
        upAccumDp = 0f
        opposeDp = 0f
        suppressUntilMs = if (nowMs > 0L) nowMs + cooldownMs else 0L
    }

    /**
     * Feed a scroll observation in dp.
     * - [scrollYDp]: current vertical scroll offset from top (>= 0).
     * - [dyDp]: signed change since the previous sample (`> 0` reading down /
     *   pushing content up; `< 0` scrolling back toward top / pulling content down).
     */
    fun onScroll(scrollYDp: Float, dyDp: Float, nowMs: Long): Boolean {
        val clampedY = scrollYDp.coerceAtLeast(0f)
        if (clampedY <= topPinThresholdDp) {
            downAccumDp = 0f
            upAccumDp = 0f
            opposeDp = 0f
            if (!visible) {
                visible = true
                suppressUntilMs = nowMs + cooldownMs
            }
            return visible
        }
        if (nowMs < suppressUntilMs) return visible
        if (abs(dyDp) < noiseDeadzoneDp) return visible

        if (dyDp > 0f) {
            // Reading downward (pushing the article up).
            if (upAccumDp > 0f) {
                opposeDp += dyDp
                if (opposeDp >= reversalResetDp) {
                    upAccumDp = 0f
                    opposeDp = 0f
                }
            }
            if (visible && clampedY >= minScrollForCollapseDp) {
                downAccumDp += dyDp
                if (downAccumDp >= collapseThresholdDp) {
                    visible = false
                    downAccumDp = 0f
                    upAccumDp = 0f
                    opposeDp = 0f
                    suppressUntilMs = nowMs + cooldownMs
                }
            }
        } else {
            // Scrolling back up (pulling the article down).
            val pull = -dyDp
            if (downAccumDp > 0f) {
                opposeDp += pull
                if (opposeDp >= reversalResetDp) {
                    downAccumDp = 0f
                    opposeDp = 0f
                }
            }
            if (!visible) {
                upAccumDp += pull
                if (upAccumDp >= revealThresholdDp) {
                    visible = true
                    downAccumDp = 0f
                    upAccumDp = 0f
                    opposeDp = 0f
                    suppressUntilMs = nowMs + cooldownMs
                }
            }
        }
        return visible
    }
}
