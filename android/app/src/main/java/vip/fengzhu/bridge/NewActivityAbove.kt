package vip.fengzhu.bridge

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Conversations that want a look (failed send, waiting for you, finished and
 * not seen) lead the list. Scrolled down, e.g. back from a conversation opened
 * further down, they sat above the screen and were easy to miss (2026-11-29).
 * Counts those rows that are not on screen while the list is scrolled.
 */
internal fun attentionRowsAbove(attentionKeys: List<Any>, visibleKeys: Set<Any>, firstVisibleIndex: Int, firstVisibleOffset: Int): Int {
    if (firstVisibleIndex == 0 && firstVisibleOffset == 0) return 0
    return attentionKeys.count { it !in visibleKeys }
}

/** The attention rows of a list section: failed sends, waiting for you, finished and unseen. */
internal fun attentionThreadIds(
    rows: List<ThreadSummary>,
    failedIds: Set<String>,
    statusOf: (ThreadSummary) -> String,
    now: Long = System.currentTimeMillis(),
    mutedIds: Set<String> = emptySet(),
): List<String> = rows.filter { thread ->
    val status = statusOf(thread)
    val muted = thread.id in mutedIds
    thread.id in failedIds || (!muted && (isWaitingThreadStatus(status) || isFinishedHighlight(thread, status, now)))
}.map { it.id }

/**
 * A pill at the top of the list, "↑ 2 个对话有新进展", while such rows are
 * above the screen; tapping it scrolls up. Coming back from a conversation
 * ([returnedKey] set) with such rows above scrolls up by itself, unless a
 * send is being revealed instead ([revealing]).
 */
@Composable
fun NewActivityAbove(
    listState: LazyListState,
    attentionKeys: List<Any>,
    returnedKey: Any?,
    revealing: Boolean,
    accent: Color,
    modifier: Modifier = Modifier,
) {
    val keys by rememberUpdatedState(attentionKeys)
    val above by remember(listState) {
        derivedStateOf {
            val visible = listState.layoutInfo.visibleItemsInfo.mapTo(HashSet()) { it.key }
            attentionRowsAbove(keys, visible, listState.firstVisibleItemIndex, listState.firstVisibleItemScrollOffset)
        }
    }
    val scope = rememberCoroutineScope()
    val stillRevealing by rememberUpdatedState(revealing)
    LaunchedEffect(returnedKey) {
        if (returnedKey == null) return@LaunchedEffect
        // Let the list restore its place first, then look.
        delay(350)
        if (!stillRevealing && above > 0 && !listState.isScrollInProgress) listState.animateScrollToItem(0)
    }
    Box(modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
        AnimatedVisibility(
            visible = above > 0,
            enter = fadeIn(tween(160)) + slideInVertically(tween(200)) { -it },
            exit = fadeOut(tween(140)) + slideOutVertically(tween(160)) { -it },
        ) {
            val label = "$above 个对话有新进展"
            Surface(
                Modifier.padding(top = 6.dp).semantics { contentDescription = "$label，点按回到顶部" }
                    .clickable { scope.launch { listState.animateScrollToItem(0) } },
                shape = RoundedCornerShape(50),
                color = accent,
                shadowElevation = 3.dp,
            ) {
                Row(Modifier.padding(start = 10.dp, end = 14.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Default.KeyboardArrowUp, null, Modifier.size(16.dp), tint = Color.White)
                    Spacer(Modifier.width(4.dp))
                    Text(label, color = Color.White, fontSize = 12.5.sp)
                }
            }
        }
    }
}
