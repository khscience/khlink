package vip.fengzhu.bridge

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.inputmethod.InputMethodManager
import android.webkit.*
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

// A wrapped WebView can report a zero CSS viewport before its content has intrinsic height.
private fun WebView.fitWorkbenchToWindow() {
    if (width <= 0 || height <= 0) return
    evaluateJavascript(
        "document.documentElement.style.height = Math.round(window.innerWidth * $height / $width) + 'px'",
        null,
    )
}

private const val ASSETS = "https://workbench.khlink.invalid/"

private data class WorkbenchUsageThread(
    val id: String, val backend: String, val busy: Boolean, val items: List<HistoryItem>, val lengths: Map<String, Int>,
) {
    val historyFrom = items.mapNotNull(::historyItemTimestamp).minOrNull() ?: 0L
}

private data class WorkbenchUsageContext(val revision: Int, val threads: List<WorkbenchUsageThread>)

private fun parseWorkbenchUsageContext(json: String): WorkbenchUsageContext {
    val payload = JSONObject(json)
    val threads = payload.getJSONArray("threads")
    return WorkbenchUsageContext(payload.getInt("revision"), List(threads.length()) { index ->
        val thread = threads.getJSONObject(index)
        val rows = thread.getJSONArray("rows")
        val lengths = mutableMapOf<String, Int>()
        val items = List(rows.length()) { i ->
            val row = rows.getJSONObject(i)
            val id = row.getString("id")
            lengths[id] = row.optInt("length")
            HistoryItem(id, row.optLong("order"), row.getString("type"), "", row.optString("status"),
                row.optBoolean("truncated"), createdAt = row.optLong("at"),
                sourceMessageId = row.optString("sourceId").takeIf { it.isNotBlank() })
        }
        WorkbenchUsageThread(thread.getString("id"), thread.getString("backend"), thread.optBoolean("busy"), items, lengths)
    })
}

@Composable
private fun WorkbenchUsageFooters(vm: BridgeViewModel, web: WebView?, computer: String?, context: WorkbenchUsageContext) {
    val usage by vm.conversationUsage.collectAsState()
    val unit by vm.tokenDisplayUnit.collectAsState()
    val connection by vm.connection.collectAsState()
    val selected by vm.selectedConnectorId.collectAsState()
    val threads by vm.threads.collectAsState()
    // The ordinary usage API routes by the native thread owner, then by selected computer.
    val visible = context.threads.filter { thread ->
        val owner = threads.firstOrNull { it.id == thread.id }?.connectorId?.takeIf(String::isNotBlank) ?: selected
        computer == null || owner == null || owner == computer
    }
    for (thread in visible) key(thread.id) {
        LaunchedEffect(computer, connection, thread.historyFrom, thread.busy, thread.items.lastOrNull()?.id) {
            vm.loadConversationUsage(thread.id, thread.historyFrom)
            if (connection == ConnectionState.Online) {
                repeat(2) { delay(2_000); vm.loadConversationUsage(thread.id, thread.historyFrom) }
                while (thread.busy) { delay(8_000); vm.loadConversationUsage(thread.id, thread.historyFrom) }
            }
        }
    }
    val recorded = visible.associate { it.id to usage[it.id] }
    LaunchedEffect(web, context, recorded, unit) {
        val summaries = withContext(Dispatchers.Default) {
            JSONObject().apply {
                for (thread in visible) {
                    val footers = messageUsageFooters(thread.items, recorded[thread.id], thread.busy, thread.backend, thread.lengths)
                    put(thread.id, JSONObject().apply {
                        for ((id, footer) in footers) footer.summary(unit).takeIf(String::isNotBlank)?.let { put(id, it) }
                    })
                }
            }.toString()
        }
        web?.evaluateJavascript("window.KhWorkbench?.acceptUsageFooters(${context.revision}, $summaries)", null)
    }
}

private fun Color.cssHex(): String = "#" + (toArgb() and 0xffffff).toString(16).padStart(6, '0')

private fun KhLinkSkin.workbenchTheme(): String = JSONObject().apply {
    put("id", id)
    put("tokens", JSONObject().apply {
        with(palette) {
            put("--ink", ink.cssHex())
            put("--muted", muted.cssHex())
            put("--line", divider.cssHex())
            put("--canvas", paper.cssHex())
            put("--surface", surface.cssHex())
            put("--surface-strong", surfaceAlt.cssHex())
            put("--mobile-surface-high", surfaceHigh.cssHex())
            put("--accent", accent.cssHex())
            put("--accent-soft", selected.cssHex())
            put("--info", info.cssHex())
            put("--warm", warm.cssHex())
            put("--wb-running-dot", runningDot.cssHex())
            put("--coral", danger.cssHex())
            put("--mobile-danger-bg", dangerContainer.cssHex())
            put("--mobile-success", success.cssHex())
            put("--mobile-bubble", userBubble.cssHex())
            put("--mobile-user-border", userBorder.cssHex())
            put("--mobile-code", codeBlock.cssHex())
            put("--mobile-collapsible", collapsible.cssHex())
            put("--mobile-activity", activity.cssHex())
            put("--mobile-running", runningInk.cssHex())
            put("--wb-anchor-surface", composerRunning.cssHex())
            put("--wb-anchor-border", composerRunningBorder.cssHex())
            put("--wb-anchor-ink", composerRunningInk.cssHex())
            put("--wb-anchor-track", scrollTrack.cssHex())
            put("--wb-anchor-thumb", scrollThumb.cssHex())
            put("--mobile-waiting", waitingInk.cssHex())
            put("--mobile-waiting-bg", waitingPanel.cssHex())
            put("--mobile-waiting-border", waitingBorder.cssHex())
        }
        put("--mobile-radius", "${messageRadius.value}px")
    })
}.toString()

internal enum class WorkbenchListAction(val wireName: String) {
    Search("search"), Refresh("refresh"), DismissMenu("dismissMenu"),
    NewTask("open-new-task"), NewGroup("open-new-group"), PlanGroup("open-group-plan"), Compare("open-compare")
}
internal enum class WorkbenchOverlay(val wireName: String) { None("none"), Sheet("sheet"), Menu("menu"), Page("page") }

private data class WorkbenchRail(val backend: String, val model: String, val center: Float)

private class MobileWorkbenchBridge(
    private val request: (Int, String, String, String) -> Unit,
    private val exit: () -> Unit,
    private val detailChanged: (Boolean) -> Unit,
    private val listSearchChanged: (Boolean) -> Unit,
    private val refreshingChanged: (Boolean) -> Unit,
    private val overlayChanged: (WorkbenchOverlay) -> Unit,
    private val showSearchKeyboard: () -> Unit,
    private val quotaRailChanged: (WorkbenchRail?) -> Unit,
    private val usageChanged: (WorkbenchUsageContext) -> Unit,
    private val storageScope: () -> String,
    private val cachedRead: (String) -> String?,
    private val copy: (String) -> Unit,
    private val openExternalUrl: (String) -> Unit,
    private val openComputerFile: (String, String) -> Unit,
    private val openThreadSettings: (String, String?) -> Unit,
    private val setThreadMutedAction: (String, Boolean) -> Unit,
) {
    @JavascriptInterface fun send(id: Int, method: String, route: String, json: String) = request(id, method, route, json)
    @JavascriptInterface fun workbenchScope(): String = storageScope()
    @JavascriptInterface fun peekRead(route: String): String? = cachedRead(route)
    @JavascriptInterface fun close() = exit()
    @JavascriptInterface fun setDetail(inDetail: Boolean) = detailChanged(inDetail)
    @JavascriptInterface fun setListSearchActive(active: Boolean) = listSearchChanged(active)
    @JavascriptInterface fun setListRefreshing(active: Boolean) = refreshingChanged(active)
    @JavascriptInterface fun setWorkbenchOverlay(name: String) =
        overlayChanged(WorkbenchOverlay.entries.firstOrNull { it.wireName == name } ?: WorkbenchOverlay.None)
    @JavascriptInterface fun showListSearchKeyboard() = showSearchKeyboard()
    @JavascriptInterface fun setQuotaRail(backend: String, model: String, center: Float) =
        quotaRailChanged(if (backend in setOf("codex", "claude", "antigravity") && center in 0f..1f)
            WorkbenchRail(backend, model, center) else null)
    @JavascriptInterface fun setUsageContext(json: String) {
        runCatching { parseWorkbenchUsageContext(json) }.getOrNull()?.let(usageChanged)
    }
    @JavascriptInterface fun copyText(text: String) = copy(text)
    @JavascriptInterface fun openUrl(url: String) = openExternalUrl(url)
    /** Files open in the same viewer as a single conversation's links. */
    @JavascriptInterface fun openFile(path: String, threadId: String) = openComputerFile(path, threadId)
    @JavascriptInterface fun openSettings(threadId: String) = openThreadSettings(threadId, null)
    @JavascriptInterface fun openMemberSettings(threadId: String, mode: String) =
        openThreadSettings(threadId, mode.takeIf { it == "foreground" || it == "background" })
    @JavascriptInterface fun setThreadMuted(threadId: String, muted: Boolean) =
        setThreadMutedAction(threadId, muted)
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
internal fun MobileWorkbenchScreen(
    vm: BridgeViewModel,
    computer: String?,
    selfName: String = "我",
    selfAvatarUrl: String? = null,
    onDetailChange: (Boolean) -> Unit = {},
    onListSearchChange: (Boolean) -> Unit = {},
    onRefreshingChange: (Boolean) -> Unit = {},
    onOverlayChange: (WorkbenchOverlay) -> Unit = {},
    listAction: WorkbenchListAction? = null,
    onListActionConsumed: (WorkbenchListAction) -> Unit = {},
    close: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var web by remember { mutableStateOf<WebView?>(null) }
    var detail by remember { mutableStateOf(false) }
    var pageReady by remember { mutableStateOf(false) }
    var quotaRail by remember { mutableStateOf<WorkbenchRail?>(null) }
    var usageContext by remember { mutableStateOf<WorkbenchUsageContext?>(null) }
    var settingsTarget by remember { mutableStateOf<Pair<String, String?>?>(null) }
    if (detail) usageContext?.let { WorkbenchUsageFooters(vm, web, computer, it) }
    var pendingFile by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        pendingFile?.onReceiveValue(uris.takeIf { it.isNotEmpty() }?.toTypedArray())
        pendingFile = null
    }
    val exit by rememberUpdatedState(close)
    val latestSelf by rememberUpdatedState(selfName to selfAvatarUrl)
    val latestDetailChange by rememberUpdatedState(onDetailChange)
    val latestSearchChange by rememberUpdatedState(onListSearchChange)
    val latestRefreshingChange by rememberUpdatedState(onRefreshingChange)
    val latestOverlayChange by rememberUpdatedState(onOverlayChange)
    LaunchedEffect(pageReady, web, listAction) {
        val view = web ?: return@LaunchedEffect
        val action = listAction ?: return@LaunchedEffect
        if (!pageReady) return@LaunchedEffect
        if (action == WorkbenchListAction.DismissMenu) {
            view.evaluateJavascript("window.KhMobileWorkbench?.dismissMenu()", null)
        } else if (!detail) {
            if (action == WorkbenchListAction.Search) view.requestFocus()
            view.evaluateJavascript("window.KhMobileWorkbench?.openListAction('${action.wireName}')") { accepted ->
                if (action == WorkbenchListAction.Refresh && accepted != "true") latestRefreshingChange(false)
            }
        } else if (action == WorkbenchListAction.Refresh) {
            latestRefreshingChange(false)
        }
        onListActionConsumed(action)
    }
    val skin = LocalKhLinkSkin.current
    val theme = remember(skin) { skin.workbenchTheme() }
    val latestTheme by rememberUpdatedState(theme)
    val hideGroupedThreads by vm.hideGroupedThreads.collectAsState()
    val latestHideGroupedThreads by rememberUpdatedState(hideGroupedThreads)
    val mutedThreadIds by vm.mutedThreadIds.collectAsState()
    val latestMutedThreadIds by rememberUpdatedState(mutedThreadIds)
    val applyTheme: (WebView) -> Unit = { view ->
        view.evaluateJavascript("window.applyWorkbenchTheme?.($latestTheme)", null)
    }
    val applyHideGroupedThreads: (WebView) -> Unit = { view ->
        view.evaluateJavascript("window.KhWorkbench?.setHideGroupedThreads?.($latestHideGroupedThreads)", null)
    }
    val applyMutedThreadIds: (WebView) -> Unit = { view ->
        val json = org.json.JSONArray(latestMutedThreadIds.toList()).toString()
        view.evaluateJavascript("window.KhWorkbench?.setMutedThreads?.($json)", null)
    }
    LaunchedEffect(web, theme) { web?.let(applyTheme) }
    LaunchedEffect(web, hideGroupedThreads) { web?.let(applyHideGroupedThreads) }
    LaunchedEffect(web, mutedThreadIds) { web?.let(applyMutedThreadIds) }
    // With the app in the background the page must report itself hidden, so the
    // workbench stops its event polling and list reads over the relay
    // (2026-12-02: about 1 GB a day of thread-list reads).
    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner, web) {
        val view = web
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            when (event) {
                androidx.lifecycle.Lifecycle.Event.ON_STOP -> view?.onPause()
                androidx.lifecycle.Lifecycle.Event.ON_START -> view?.onResume()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    DisposableEffect(Unit) {
        onDispose {
            latestDetailChange(false)
            latestSearchChange(false)
            latestRefreshingChange(false)
            latestOverlayChange(WorkbenchOverlay.None)
            pendingFile?.onReceiveValue(null)
            web?.run { removeJavascriptInterface("KhAndroid"); stopLoading(); destroy() }
            web = null
        }
    }
    BackHandler { web?.evaluateJavascript("window.mobileBack ? mobileBack() : KhAndroid.close()", null) ?: exit() }
    Surface(Modifier.fillMaxSize(), color = skin.palette.paper) {
        AndroidView(modifier = Modifier.fillMaxSize(), factory = { context ->
            val openExternal: (String) -> Unit = { rawUrl ->
                val uri = runCatching { Uri.parse(rawUrl.trim()) }.getOrNull()
                if (uri != null && (uri.scheme == "http" || uri.scheme == "https") && uri.host != "workbench.khlink.invalid") {
                    runCatching {
                        context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    }
                }
            }
            WebView(context).apply {
                layoutParams = android.view.ViewGroup.LayoutParams(
                    android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                    android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                )
                addOnLayoutChangeListener { view, _, _, _, _, _, _, _, _ ->
                    (view as WebView).fitWorkbenchToWindow()
                }
                setBackgroundColor(skin.palette.paper.toArgb())
                web = this
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String) {
                        if (url == ASSETS + "mobile.html") {
                            applyTheme(view)
                            applyHideGroupedThreads(view)
                            applyMutedThreadIds(view)
                            view.fitWorkbenchToWindow()
                            pageReady = true
                        }
                    }
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        openExternal(request.url.toString())
                        return true
                    }
                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                        val uri = request.url
                        val name = uri.path.orEmpty().removePrefix("/")
                        // The chat theme draws the same pictures as the native chat:
                        // each session's photo, and your account picture.
                        if (uri.scheme == "https" && uri.host == "workbench.khlink.invalid" && request.method == "GET") {
                            if (name.startsWith("session-avatar/")) {
                                val id = Uri.decode(name.removePrefix("session-avatar/"))
                                val photo = SessionAvatarStore.peek(context, id)
                                runCatching { context.resources.openRawResource(AVATAR_PHOTOS[photo]) }.getOrNull()?.let {
                                    return WebResourceResponse("image/webp", null, it)
                                }
                            }
                            if (name == "self-avatar") {
                                val (who, url) = latestSelf
                                val cached = url?.takeIf { it.startsWith("https://") }?.let { avatarCacheFile(context, it) }
                                if (cached != null && cached.isFile && cached.length() > 0) {
                                    return WebResourceResponse("image/*", null, cached.inputStream())
                                }
                                val initials = accountInitials(who).replace("&", "&amp;").replace("<", "&lt;")
                                val svg = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'><rect width='40' height='40' fill='#C7C7CC'/>" +
                                    "<text x='20' y='25.5' text-anchor='middle' font-family='sans-serif' font-weight='700' font-size='13' fill='#fff'>$initials</text></svg>"
                                return WebResourceResponse("image/svg+xml", "UTF-8", svg.byteInputStream())
                            }
                        }
                        if (uri.scheme == "https" && uri.host == "workbench.khlink.invalid" && request.method == "GET" &&
                            name.matches(Regex("[a-zA-Z0-9_./-]+")) && ".." !in name) {
                            val mime = when (name.substringAfterLast('.')) {
                                "html" -> "text/html"; "js" -> "application/javascript"; "css" -> "text/css"; "png" -> "image/png"
                                else -> "application/octet-stream"
                            }
                            runCatching { context.assets.open("workbench/" + name) }.getOrNull()?.let {
                                return WebResourceResponse(mime, "UTF-8", it)
                            }
                        }
                        return WebResourceResponse("text/plain", "UTF-8", 404, "Not found", emptyMap(), null)
                    }
                }
                webChromeClient = object : WebChromeClient() {
                    override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                        pendingFile?.onReceiveValue(null)
                        pendingFile = callback
                        picker.launch(params.acceptTypes.filter { it.contains('/') }.toTypedArray().ifEmpty { arrayOf("*/*") })
                        return true
                    }
                }
                addJavascriptInterface(MobileWorkbenchBridge(
                    storageScope = { vm.repository.workbenchScope(computer) },
                    cachedRead = { route -> vm.repository.peekWorkbenchRead(computer, route) },
                    request = { id, method, route, json ->
                        scope.launch {
                            try {
                                val body = JSONObject(json)
                                val result = when {
                                    method == "POST" && route == "/workbench/native/retry-queue" -> {
                                        val accepted = vm.repository.retryWorkbenchQueuedInstruction(
                                            computer, body.optString("threadId"), body.optString("title"),
                                            body.optString("id"), body.optBoolean("preferQueue"),
                                        )
                                        JSONObject().put("value", JSONObject().put("accepted", accepted)).toString()
                                    }
                                    method == "POST" && route == "/workbench/native/steer-all" -> {
                                        val source = body.optJSONArray("ids") ?: org.json.JSONArray()
                                        val ids = (0 until source.length()).map { source.optString(it) }
                                        val value = vm.repository.steerWorkbenchQueueAll(computer, body.optString("threadId"), body.optString("backend"), ids)
                                        JSONObject().put("value", JSONObject().put("result", value)).toString()
                                    }
                                    else -> vm.repository.mobileWorkbench(computer, method, route, body)
                                }
                                web?.evaluateJavascript("window.acceptWorkbench($id,true," + JSONObject.quote(result) + ")", null)
                            } catch (e: CancellationException) { throw e }
                            catch (e: Exception) {
                                web?.evaluateJavascript("window.acceptWorkbench($id,false," + JSONObject.quote(e.message ?: "工作台暂时不可用") + ")", null)
                            }
                        }
                        Unit
                    },
                    exit = { scope.launch { exit() }; Unit },
                    detailChanged = { inDetail -> scope.launch { detail = inDetail; latestDetailChange(inDetail) }; Unit },
                    listSearchChanged = { active -> scope.launch { latestSearchChange(active) }; Unit },
                    refreshingChanged = { active -> scope.launch { latestRefreshingChange(active) }; Unit },
                    overlayChanged = { overlay -> scope.launch { latestOverlayChange(overlay) }; Unit },
                    showSearchKeyboard = {
                        scope.launch {
                            web?.takeIf { !detail && it.isAttachedToWindow }?.let { view ->
                                view.requestFocus()
                                (view.context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager)
                                    .showSoftInput(view, InputMethodManager.SHOW_IMPLICIT)
                            }
                        }
                        Unit
                    },
                    quotaRailChanged = { next -> scope.launch { quotaRail = next }; Unit },
                    usageChanged = { next -> scope.launch { usageContext = next }; Unit },
                    copy = { text ->
                        scope.launch {
                            runCatching {
                                val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                cm?.setPrimaryClip(ClipData.newPlainText("khLink", text))
                            }
                        }
                        Unit
                    },
                    openExternalUrl = { url -> scope.launch { openExternal(url) }; Unit },
                    openComputerFile = { path, threadId ->
                        scope.launch { if (path.isNotBlank()) vm.askComputerFile(path, threadId.ifBlank { null }) }
                        Unit
                    },
                    openThreadSettings = { threadId, driverMode ->
                        scope.launch { if (threadId.isNotBlank()) settingsTarget = threadId to driverMode }
                        Unit
                    },
                    setThreadMutedAction = { threadId, muted ->
                        scope.launch { if (threadId.isNotBlank()) vm.setThreadMuted(threadId, muted) }
                        Unit
                    },
                ), "KhAndroid")
                loadUrl(ASSETS + "mobile.html")
            }
        })
        if (detail) quotaRail?.let { rail ->
            val caps by vm.capabilities.collectAsState()
            BoxWithConstraints(Modifier.fillMaxSize()) {
                val width = if (rail.backend == "codex") 16.dp else 20.dp
                key(rail.backend) {
                    QuotaRail(vm, rail.backend, caps, width,
                        Modifier.align(Alignment.CenterStart).offset(y = maxHeight * (rail.center - 0.5f)),
                        model = rail.model.ifBlank { null })
                }
            }
        }
        settingsTarget?.let { (threadId, driverMode) ->
            key(threadId, driverMode) { WorkbenchThreadSettings(vm, threadId, driverMode) { settingsTarget = null } }
        }
    }
}

