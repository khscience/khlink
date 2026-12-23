package vip.fengzhu.bridge

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import java.io.File
import java.nio.charset.Charset
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal fun decodeHtmlSource(bytes: ByteArray): String {
    if (bytes.size >= 2) {
        val bom = ((bytes[0].toInt() and 255) shl 8) or (bytes[1].toInt() and 255)
        if (bom == 0xfffe || bom == 0xfeff) return String(bytes, Charsets.UTF_16).removePrefix("\uFEFF")
    }
    val head = String(bytes, 0, minOf(1024, bytes.size), Charsets.ISO_8859_1)
    val declared = Regex("""(?i)<meta\b[^>]*?\bcharset\s*=\s*["']?\s*([A-Za-z0-9._-]+)""").find(head)?.groupValues?.get(1)
    val charset = when {
        bytes.size >= 3 && bytes[0] == 0xef.toByte() && bytes[1] == 0xbb.toByte() && bytes[2] == 0xbf.toByte() -> Charsets.UTF_8
        declared.equals("gb2312", true) -> Charset.forName("GBK")
        else -> declared?.let { runCatching { Charset.forName(it) }.getOrNull() } ?: Charsets.UTF_8
    }
    return String(bytes, charset).removePrefix("\uFEFF")
}

private val resourceTypes = mapOf(
    "css" to "text/css", "js" to "application/javascript", "mjs" to "application/javascript", "json" to "application/json",
    "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "webp" to "image/webp", "gif" to "image/gif",
    "svg" to "image/svg+xml", "avif" to "image/avif", "ico" to "image/x-icon", "woff2" to "font/woff2",
    "woff" to "font/woff", "ttf" to "font/ttf", "otf" to "font/otf", "wasm" to "application/wasm",
)

internal fun htmlResourcePath(document: String, parts: List<String>): String? {
    if (parts.isEmpty() || parts.size > 32 || parts.any { part ->
        part.isBlank() || part.startsWith('.') || part.endsWith('.') || part.endsWith(' ') ||
            part.any { it < ' ' || it in "<>:\"/\\|?*" }
    } || parts.last().substringAfterLast('.', "").lowercase() !in resourceTypes) return null
    val split = document.indexOfLast { it == '/' || it == '\\' }
    if (split < 0) return null
    return document.substring(0, split + 1) + parts.joinToString(document[split].toString())
}

/** Stream the original file so Chromium sees the complete bytes and detects its encoding.
 * Each opening gets its own origin. Only named companions the reader confirms are served. */
@SuppressLint("SetJavaScriptEnabled")
@Composable
internal fun HtmlFilePreview(view: ComputerFileView, fetch: suspend (File, String, String?) -> File) {
    key(view) {
        val host = remember { "${UUID.randomUUID()}.invalid" }
        val url = remember { Uri.Builder().scheme("https").authority(host).appendPath(view.file.name).build() }
        val approved = remember { ConcurrentHashMap<String, File>() }
        val missing = remember { mutableStateMapOf<String, String>() }
        var confirm by remember { mutableStateOf<List<Pair<String, String>>>(emptyList()) }
        var busy by remember { mutableStateOf(false) }
        var error by remember { mutableStateOf("") }
        var revision by remember { mutableIntStateOf(0) }
        val scope = rememberCoroutineScope()
        Column(Modifier.fillMaxSize()) {
            if (missing.isNotEmpty()) {
                TextButton(onClick = { confirm = missing.toList(); error = "" }, enabled = !busy) {
                    Text(if (busy) "正在加载配套文件…" else "加载页面引用的文件（${missing.size}）")
                }
            }
            if (error.isNotEmpty()) Text(error)
            AndroidView(
                factory = { context ->
                    WebView(context).apply {
                        settings.javaScriptEnabled = true
                        settings.domStorageEnabled = true
                        settings.allowFileAccess = false
                        settings.allowContentAccess = false
                        settings.builtInZoomControls = true
                        settings.displayZoomControls = false
                        settings.useWideViewPort = true
                        settings.loadWithOverviewMode = true
                        settings.defaultTextEncodingName = "UTF-8"
                        webViewClient = object : WebViewClient() {
                            override fun shouldInterceptRequest(web: WebView, request: WebResourceRequest): WebResourceResponse? {
                                val uri = request.url
                                if (uri.host != host) return super.shouldInterceptRequest(web, request)
                                fun unavailable() = WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), null)
                                if (uri.scheme != "https" || uri.port != -1 || request.method != "GET") return unavailable()
                                val main = uri.encodedPath == url.encodedPath
                                val path = if (main) view.path else htmlResourcePath(view.path, uri.pathSegments) ?: return unavailable()
                                val file = if (main) view.file else approved[path]
                                if (file == null) {
                                    if (uri.encodedPath == "/favicon.ico") return unavailable()
                                    web.post { if (!approved.containsKey(path) && missing.size < 128) missing[path] = uri.pathSegments.joinToString("/") }
                                    return unavailable()
                                }
                                val mime = if (main) "text/html" else resourceTypes[uri.lastPathSegment.orEmpty().substringAfterLast('.').lowercase()]
                                return try {
                                    WebResourceResponse(mime, null, 200, "OK", mapOf("Cache-Control" to "no-store"), file.inputStream())
                                } catch (_: java.io.IOException) { unavailable() }
                            }

                            override fun shouldOverrideUrlLoading(web: WebView, request: WebResourceRequest): Boolean {
                                val dest = request.url
                                if (dest.scheme == "https" && dest.host == host && dest.encodedPath == url.encodedPath) return false
                                if (!request.isForMainFrame) return dest.scheme !in setOf("http", "https", "about")
                                if (request.hasGesture() && dest.host != host && dest.scheme in setOf("https", "http")) {
                                    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, dest)) }
                                }
                                return true
                            }
                        }
                    }
                },
                update = { web -> if (web.tag != revision) { web.tag = revision; web.loadUrl(url.toString()) } },
                onRelease = { it.stopLoading(); it.destroy() },
                modifier = Modifier.fillMaxSize(),
            )
        }
        if (confirm.isNotEmpty()) AlertDialog(
            onDismissRequest = { confirm = emptyList() },
            title = { Text("从这台电脑加载配套文件？") },
            text = { Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) { confirm.forEach { Text(it.second) } } },
            confirmButton = { TextButton(onClick = {
                val requested = confirm
                confirm = emptyList()
                busy = true
                scope.launch {
                    var loaded = false
                    try {
                        for ((path, name) in requested) {
                            try {
                                approved[path] = fetch(view.file, path, view.threadId)
                                missing.remove(path)
                                loaded = true
                            } catch (e: CancellationException) { throw e }
                            catch (_: Exception) { error = "未能取回 $name，可重新加载。" }
                        }
                        if (loaded) revision++
                    } finally { busy = false }
                }
            }) { Text("加载") } },
            dismissButton = { TextButton(onClick = { confirm = emptyList() }) { Text("取消") } },
        )
    }
}
