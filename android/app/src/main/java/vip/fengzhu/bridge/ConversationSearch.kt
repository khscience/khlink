package vip.fengzhu.bridge

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

internal data class ConversationTextHit(val snippet: String, val user: Boolean, val count: Int)
internal data class ConversationSearchPage(
    val hits: Map<String, ConversationTextHit> = emptyMap(),
    val scanned: Int = 0,
    val note: String? = null,
    /** Searching again could find more (the computer was away), rather than give the same answer. */
    val canRetry: Boolean = true,
)

/** Conversations whose messages the computer does not have; trying again would not change that. */
internal fun searchWithoutTextNote(count: Int): String? =
    if (count <= 0) null else "$count 个对话的正文不在电脑上，只查了手机缓存"

internal fun addSearchMatch(hit: ConversationTextHit?, type: String, text: String, query: String): ConversationTextHit? {
    if (query.isBlank() || (type != "userMessage" && type != "agentMessage")) return hit
    val i = text.indexOf(query, ignoreCase = true)
    if (i < 0) return hit
    if (hit != null) return hit.copy(count = hit.count + 1)
    val start = (i - 42).coerceAtLeast(0)
    val end = (i + query.length + 74).coerceAtMost(text.length)
    val snippet = (if (start > 0) "…" else "") +
        text.substring(start, end).replace('\n', ' ').replace('\r', ' ').replace('\t', ' ') +
        (if (end < text.length) "…" else "")
    return ConversationTextHit(snippet, type == "userMessage", 1)
}

internal fun searchableThreads(threads: List<ThreadSummary>, backend: String, computer: String?) =
    threads.filter { backendTab(it.backend) == backend &&
        (it.connectorId.isBlank() || computer.isNullOrBlank() || it.connectorId == computer) }
        .distinctBy { it.id }.sortedByDescending { it.updatedAt }

internal fun matchingConversations(threads: List<ThreadSummary>, query: String, hits: Map<String, ConversationTextHit>) =
    if (query.isBlank()) emptyList() else threads.filter { it.id in hits || it.title.contains(query, true) }
        .sortedByDescending { it.title.contains(query, true) }

private fun highlighted(text: String, query: String, accent: Color) = buildAnnotatedString {
    append(text)
    if (query.isBlank()) return@buildAnnotatedString
    var from = 0
    while (from < text.length) {
        val at = text.indexOf(query, from, ignoreCase = true)
        if (at < 0) break
        from = at + query.length
        addStyle(SpanStyle(color = accent, fontWeight = FontWeight.Bold, background = accent.copy(alpha = .11f)), at, from)
    }
}

@Composable
internal fun ConversationSearch(
    vm: BridgeViewModel, backend: String, connector: String?, threads: List<ThreadSummary>,
    visible: Boolean, dismiss: () -> Unit, open: (ThreadSummary) -> Unit,
) {
    val palette = KhThemeState.current.palette
    val agent = homeTabLabel(backend, 3)
    val online by vm.connection.collectAsState()
    val scoped = remember(threads, backend, connector) { searchableThreads(threads, backend, connector) }
    // Live statuses and sorting change frequently. Only membership changes
    // should restart the history scan, not each streaming response or badge.
    val ids = remember(scoped) { scoped.mapTo(linkedSetOf()) { it.id } }
    var input by remember { mutableStateOf("") }
    val query = input.trim()
    val scroll = rememberLazyListState()
    var focus by remember { mutableStateOf(true) }
    var retry by remember { mutableIntStateOf(0) }
    var page by remember(query, ids, online, retry) { mutableStateOf(ConversationSearchPage()) }
    var loading by remember(query, ids, online, retry) { mutableStateOf(query.isNotEmpty() && ids.isNotEmpty()) }
    var refreshing by remember { mutableStateOf(false) }
    var incomplete by remember { mutableStateOf(false) }
    LaunchedEffect(online, retry) {
        if (online != ConnectionState.Online || BuildConfig.DEMO) return@LaunchedEffect
        refreshing = true
        try {
            vm.repository.refreshSearchThreads()
            incomplete = false
        } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { incomplete = true }
        finally { refreshing = false }
    }
    LaunchedEffect(query, ids, online, retry) {
        if (query.isBlank() || ids.isEmpty()) return@LaunchedEffect
        delay(330)
        try {
            vm.repository.searchConversationText(connector, backend, ids.toList(), query) {
                withContext(Dispatchers.Main) { page = it }
            }
        } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { page = page.copy(note = "未能查完所有正文", canRetry = true) }
        finally { loading = false }
    }
    if (!visible) return
    val result = remember(scoped, query, page.hits) { matchingConversations(scoped, query, page.hits) }
    val busy = loading || refreshing
    val note = when {
        incomplete -> "会话列表可能不完整"
        else -> page.note
    }
    Dialog(onDismissRequest = dismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val focusManager = LocalFocusManager.current
        val requester = remember { FocusRequester() }
        LaunchedEffect(Unit) { if (focus) { requester.requestFocus(); focus = false } }
        Column(Modifier.fillMaxSize().background(palette.paper).systemBarsPadding().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(end = 12.dp, top = 8.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(dismiss) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "退出搜索", tint = palette.ink) }
                val field = palette.surfaceAlt
                TextField(input, { value ->
                    if (value.length <= 128) {
                        input = value
                        scroll.requestScrollToItem(0)
                    }
                }, Modifier.weight(1f).focusRequester(requester), singleLine = true,
                    placeholder = { Text("搜索标题和对话内容", fontSize = 15.sp, color = palette.muted) },
                    trailingIcon = {
                        if (input.isNotEmpty()) IconButton({ input = ""; requester.requestFocus() }) {
                            Icon(Icons.Default.Close, "清空搜索", tint = palette.muted)
                        }
                    },
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
                    colors = TextFieldDefaults.colors(focusedContainerColor = field, unfocusedContainerColor = field,
                        focusedTextColor = palette.ink, unfocusedTextColor = palette.ink, cursorColor = palette.accent,
                        focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent),
                    shape = RoundedCornerShape(16.dp))
            }
            Row(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(agent, color = palette.accent, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                val summary = if (query.isBlank()) "共 " + ids.size + " 个对话，含归档" else "找到 " + result.size + " 个对话"
                Text("  ·  " + summary, Modifier.weight(1f), fontSize = 13.sp, color = palette.muted)
                if (busy) {
                    CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 1.5.dp, color = palette.accent)
                    Text(if (loading) " 正文 " + page.scanned + "/" + ids.size else " 更新列表", color = palette.muted, fontSize = 12.sp)
                }
            }
            if (note != null) Row(Modifier.padding(horizontal = 18.dp).heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(note, Modifier.weight(1f).padding(bottom = 8.dp), color = palette.muted, fontSize = 13.sp)
                if (incomplete || page.canRetry) TextButton({ retry++ }) { Text("重试", color = palette.accent) }
            }
            HorizontalDivider(color = palette.divider, thickness = .5.dp)
            if (result.isEmpty()) {
                Column(Modifier.fillMaxWidth().padding(top = 76.dp, start = 24.dp, end = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(Icons.Default.Search, null, Modifier.size(36.dp), tint = palette.muted)
                    Spacer(Modifier.height(12.dp))
                    Text(when {
                        query.isBlank() -> "可以搜你说过的话，也可以搜 " + agent + " 的回复"
                        busy -> "正在搜索对话内容…"
                        note != null -> "已搜索的内容里没有匹配结果"
                        else -> "没有匹配的对话，换个关键词试试"
                    }, color = palette.muted, fontSize = 14.sp)
                }
            } else LazyColumn(Modifier.fillMaxSize(), state = scroll) {
                items(result, key = { it.id }) { thread ->
                    val hit = page.hits[thread.id]
                    val date = remember(thread.updatedAt) {
                        if (thread.updatedAt <= 0) "" else SimpleDateFormat("yy/MM/dd", Locale.getDefault()).format(Date(thread.updatedAt))
                    }
                    Column(Modifier.fillMaxWidth().clickable { focusManager.clearFocus(); open(thread) }
                        .padding(horizontal = 18.dp, vertical = 14.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(highlighted(thread.title.ifBlank { "未命名对话" }, query, palette.accent), Modifier.weight(1f),
                                fontSize = 16.sp, color = palette.ink, fontWeight = FontWeight.SemiBold,
                                maxLines = 2, overflow = TextOverflow.Ellipsis)
                            if (thread.archived) Text("已归档", Modifier.padding(start = 6.dp), color = palette.muted, fontSize = 12.sp)
                            Text(date, Modifier.padding(start = 8.dp), color = palette.muted, fontSize = 12.sp)
                        }
                        if (hit != null) {
                            Spacer(Modifier.height(6.dp))
                            Text(highlighted(hit.snippet, query, palette.accent), color = palette.ink, fontSize = 14.sp, lineHeight = 22.sp)
                            Text((if (hit.user) "我" else agent) + "  ·  " + hit.count + " 条相关消息",
                                Modifier.padding(top = 6.dp), color = palette.muted, fontSize = 12.sp)
                        }
                    }
                    HorizontalDivider(Modifier.padding(start = 18.dp), thickness = .5.dp, color = palette.divider)
                }
            }
        }
    }
}
