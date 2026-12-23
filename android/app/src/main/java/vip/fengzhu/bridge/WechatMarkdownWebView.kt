package vip.fengzhu.bridge

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.rememberAsyncImagePainter
import coil.request.ImageRequest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

private val WECHAT_IMAGE_MIMES = mapOf(
    "png" to "image/png",
    "jpg" to "image/jpeg",
    "jpeg" to "image/jpeg",
    "webp" to "image/webp",
    "gif" to "image/gif",
    "svg" to "image/svg+xml",
    "bmp" to "image/bmp",
    "avif" to "image/avif",
    "heic" to "image/heic",
    "heif" to "image/heif",
)

internal const val WECHAT_RESOURCE_FETCH_TIMEOUT_MS = 30_000L

internal fun <T> runWechatResourceFetch(
    parentJob: Job,
    timeoutMs: Long = WECHAT_RESOURCE_FETCH_TIMEOUT_MS,
    block: suspend () -> T,
): T = runBlocking(Dispatchers.IO + parentJob) {
    withTimeout(timeoutMs) {
        block()
    }
}

private fun wechatImageMime(path: String): String =
    WECHAT_IMAGE_MIMES[path.substringAfterLast('.', "").lowercase(Locale.ROOT)] ?: "application/octet-stream"

internal class WechatMarkdownJsBridge(
    private val context: Context,
    private val codeBlocks: List<String>,
    private val fetchedFiles: ConcurrentHashMap<String, File>,
    private val onOpenImage: (Any) -> Unit,
    private val onOpenLink: (String) -> Unit,
) {
    private val mainHandler = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun copyCode(index: Int) {
        val code = codeBlocks.getOrNull(index) ?: return
        mainHandler.post {
            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            clipboard?.setPrimaryClip(ClipData.newPlainText("code", code))
            Toast.makeText(context, "已复制代码", Toast.LENGTH_SHORT).show()
        }
    }

    @JavascriptInterface
    fun openImage(token: String) {
        val trimmed = token.trim()
        if (trimmed.isEmpty()) return
        val data: Any = when {
            trimmed.startsWith("local:") -> fetchedFiles[trimmed.removePrefix("local:")] ?: return
            trimmed.startsWith("http://", ignoreCase = true) || trimmed.startsWith("https://", ignoreCase = true) -> trimmed
            else -> return
        }
        mainHandler.post { onOpenImage(data) }
    }

    @JavascriptInterface
    fun openLink(href: String) {
        val trimmed = href.trim()
        if (trimmed.isEmpty() || trimmed.startsWith("#")) return
        mainHandler.post { onOpenLink(trimmed) }
    }
}

/**
 * Isolated WebView renderer for the "公众号" (Tech Blue) Markdown reading theme.
 * Uses a per-opening random `.invalid` origin, fetches relative computer images
 * automatically over the existing protected document channel, and supports
 * tap-to-zoom image preview and one-tap code copying.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
internal fun WechatMarkdownWebView(
    view: ComputerFileView,
    vm: BridgeViewModel,
    markdown: String,
    modifier: Modifier = Modifier,
    topInsetDp: Int = 0,
    onScrollDelta: (scrollYDp: Float, dyDp: Float) -> Unit = { _, _ -> },
) {
    val context = LocalContext.current
    val host = remember(view.file, view.path) { "${UUID.randomUUID()}.invalid" }
    val articleUrl = remember(host) { "https://$host/article.html" }
    val fetchedFiles = remember(view.file, view.path) { ConcurrentHashMap<String, File>() }
    val localSlots = remember(view.file, view.path) { Semaphore(3) }
    val fetchJob = remember(view.file, view.path) { SupervisorJob() }
    DisposableEffect(fetchJob) {
        onDispose { fetchJob.cancel() }
    }
    var zoomData by remember(view.file, view.path) { mutableStateOf<Any?>(null) }
    val latestOnScrollDelta by rememberUpdatedState(onScrollDelta)

    val document by produceState<WechatMarkdownDocument?>(null, markdown, view.path, host, topInsetDp) {
        value = withContext(Dispatchers.Default) {
            renderWechatMarkdownDocument(
                markdown = markdown,
                documentPath = view.path,
                originHost = host,
                topPaddingPx = if (topInsetDp > 0) topInsetDp + 16 else 20,
                scriptNonce = generateWechatScriptNonce(),
            )
        }
    }

    val rendered = document
    if (rendered == null) {
        Box(modifier.fillMaxSize().background(Color.White), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = Color(0xFF0078D4))
        }
        return
    }

    key(view.file, host, rendered) {
        AndroidView(
            factory = { ctx ->
                val density = ctx.resources.displayMetrics.density.coerceAtLeast(1f)
                object : WebView(ctx) {
                    override fun onScrollChanged(l: Int, t: Int, oldl: Int, oldt: Int) {
                        super.onScrollChanged(l, t, oldl, oldt)
                        latestOnScrollDelta(t / density, (t - oldt) / density)
                    }
                }.apply {
                    setBackgroundColor(android.graphics.Color.WHITE)
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = false
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.builtInZoomControls = false
                    settings.displayZoomControls = false
                    settings.useWideViewPort = true
                    settings.loadWithOverviewMode = false
                    settings.defaultTextEncodingName = "UTF-8"
                    if (Build.VERSION.SDK_INT >= 33) {
                        settings.isAlgorithmicDarkeningAllowed = false
                    }
                    val handleRawLink: (String) -> Unit = { rawHref ->
                        val lower = rawHref.lowercase(Locale.ROOT)
                        when {
                            lower.startsWith("http://") || lower.startsWith("https://") || lower.startsWith("mailto:") -> {
                                runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(rawHref))) }
                            }
                            lower.startsWith("file:") -> {
                                val target = resolveMarkdownComputerPath(rawHref, view.path) ?: computerPathFromLink(rawHref, "")
                                if (target != null) vm.askComputerFile(target, view.threadId)
                            }
                            else -> {
                                val target = resolveMarkdownComputerPath(rawHref, view.path)
                                if (target != null) vm.askComputerFile(target, view.threadId)
                            }
                        }
                    }
                    addJavascriptInterface(
                        WechatMarkdownJsBridge(
                            context = ctx.applicationContext,
                            codeBlocks = rendered.codeBlocks,
                            fetchedFiles = fetchedFiles,
                            onOpenImage = { zoomData = it },
                            onOpenLink = handleRawLink,
                        ),
                        "KhWechatReader",
                    )
                    webViewClient = object : WebViewClient() {
                        override fun shouldInterceptRequest(web: WebView, request: WebResourceRequest): WebResourceResponse? {
                            val uri = request.url
                            if (uri.host != host) return super.shouldInterceptRequest(web, request)
                            fun notFound() = WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), null)
                            if (uri.scheme != "https" || uri.port != -1 || request.method != "GET") return notFound()
                            val reqPath = uri.path ?: return notFound()
                            if (reqPath == "/article.html") {
                                return WebResourceResponse(
                                    "text/html",
                                    "UTF-8",
                                    200,
                                    "OK",
                                    mapOf(
                                        "Cache-Control" to "no-store",
                                        "Content-Security-Policy" to wechatArticleCspHeader(host, rendered.scriptNonce),
                                    ),
                                    rendered.html.byteInputStream(Charsets.UTF_8),
                                )
                            }
                            val computerPath = rendered.localImages[reqPath] ?: return notFound()
                            val forceRetry = !uri.getQueryParameter("_r").isNullOrBlank() || !uri.getQueryParameter("r").isNullOrBlank()
                            val file = try {
                                val cached = if (forceRetry) null else fetchedFiles[reqPath]?.takeIf { it.isFile }
                                cached ?: runWechatResourceFetch(fetchJob, WECHAT_RESOURCE_FETCH_TIMEOUT_MS) {
                                    localSlots.withPermit {
                                        vm.loadDocumentResource(view.file, computerPath, view.threadId)
                                    }
                                }.also { fetchedFiles[reqPath] = it }
                            } catch (_: Throwable) {
                                return notFound()
                            }
                            return try {
                                WebResourceResponse(
                                    wechatImageMime(reqPath),
                                    null,
                                    200,
                                    "OK",
                                    mapOf("Cache-Control" to "no-store"),
                                    file.inputStream(),
                                )
                            } catch (_: java.io.IOException) {
                                notFound()
                            }
                        }

                        override fun shouldOverrideUrlLoading(web: WebView, request: WebResourceRequest): Boolean {
                            val dest = request.url
                            if (!request.isForMainFrame) return true
                            if (dest.scheme == "https" && dest.host == host && dest.path == "/article.html") return false
                            if (request.hasGesture()) {
                                if (dest.host == host) {
                                    val rel = dest.encodedPath.orEmpty().removePrefix("/")
                                    val target = resolveMarkdownComputerPath(rel, view.path)
                                    if (target != null) vm.askComputerFile(target, view.threadId)
                                } else if (dest.scheme == "file") {
                                    val target = resolveMarkdownComputerPath(dest.toString(), view.path) ?: computerPathFromLink(dest.toString(), "")
                                    if (target != null) vm.askComputerFile(target, view.threadId)
                                } else if (dest.scheme in setOf("https", "http", "mailto")) {
                                    runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, dest)) }
                                }
                            }
                            return true
                        }
                    }
                    loadUrl(articleUrl)
                }
            },
            modifier = modifier.fillMaxSize(),
            onRelease = {
                it.stopLoading()
                it.removeJavascriptInterface("KhWechatReader")
                it.destroy()
            },
        )
    }

    val activeZoom = zoomData
    if (activeZoom != null) {
        Dialog(
            onDismissRequest = { zoomData = null },
            properties = DialogProperties(usePlatformDefaultWidth = false),
        ) {
            var scale by remember(activeZoom) { mutableFloatStateOf(1f) }
            var offset by remember(activeZoom) { mutableStateOf(Offset.Zero) }
            val imageLoader = remember(context) { sharedMarkdownImageLoader(context) }
            val request = remember(activeZoom) {
                ImageRequest.Builder(context.applicationContext).data(activeZoom).size(2048).build()
            }
            val painter = rememberAsyncImagePainter(model = request, imageLoader = imageLoader)
            Box(Modifier.fillMaxSize().background(Color.Black), contentAlignment = Alignment.Center) {
                Image(
                    painter = painter,
                    contentDescription = "文档图片",
                    modifier = Modifier.fillMaxSize()
                        .pointerInput(activeZoom) {
                            detectTransformGestures { _, pan, zoom, _ ->
                                scale = (scale * zoom).coerceIn(1f, 6f)
                                offset = if (scale == 1f) Offset.Zero else offset + pan
                            }
                        }
                        .graphicsLayer {
                            scaleX = scale
                            scaleY = scale
                            translationX = offset.x
                            translationY = offset.y
                        },
                    contentScale = ContentScale.Fit,
                )
                IconButton(
                    onClick = { zoomData = null },
                    modifier = Modifier.align(Alignment.TopEnd).padding(8.dp),
                ) {
                    Icon(Icons.Default.Close, "关闭图片", tint = Color.White)
                }
            }
        }
    }
}
