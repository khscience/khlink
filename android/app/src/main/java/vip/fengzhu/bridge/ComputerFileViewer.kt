package vip.fengzhu.bridge

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.SurfaceTexture
import android.media.MediaPlayer
import android.net.Uri
import android.util.Base64
import android.view.Surface
import android.view.TextureView
import android.webkit.WebView
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image as ComposeImage
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.InsertDriveFile
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AudioFile
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.FolderZip
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Movie
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.TableChart
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.foundation.clickable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

// Colors come from the chosen theme, as in MainActivity.
private val ViewerPalette: KhPalette get() = KhThemeState.current.palette

/** The most of a text file the viewer reads (a preview; the whole file can still be saved). */
private const val VIEWER_TEXT_LIMIT = 2L * 1024 * 1024

private class ViewerText(val text: String, val truncated: Boolean)

/**
 * A computer file fetched to the phone, shown inside KH Link: Markdown is
 * rendered, HTML is shown as a page, both with their source a tap away;
 * other text shows as source. Anything can be saved to the phone's
 * Download folder or handed to another app (a video player, for example).
 */
@Composable
internal fun ComputerFileViewer(vm: BridgeViewModel) {
    val view by vm.computerFileView.collectAsState()
    val current = view ?: return
    var editing by remember(current) { mutableStateOf(false) }
    if (editing) {
        val devices by vm.devices.collectAsState()
        val selected by vm.selectedConnectorId.collectAsState()
        val name = devices.firstOrNull { it.id == selected }?.name?.takeIf { it.isNotBlank() } ?: "原电脑"
        DocumentEditor(current, name,
            load = { vm.repository.openDocumentEdit(current) },
            save = { snapshot, text -> vm.repository.saveDocumentEdit(current, snapshot, text) },
            upload = { vm.repository.uploadDocumentEdit(current, it) },
            discard = { vm.repository.discardDocumentEdit(current, it) },
            close = { editing = false; vm.refreshFetchedFiles() })
        return
    }
    val saving by vm.savingFile.collectAsState()
    val kind = remember(current.file) { computerFileKind(current.file.name) }
    val context = LocalContext.current
    val readerPrefs = remember(context) { context.getSharedPreferences("markdown-reader", Context.MODE_PRIVATE) }
    var readerTheme by remember { mutableStateOf(MarkdownReaderTheme.fromId(readerPrefs.getString("theme", null))) }
    var themePicker by remember { mutableStateOf(false) }
    val readerStyle = markdownReaderStyle(readerTheme)
    val images = if (kind == ComputerFileKind.MARKDOWN) remember(current.file, current.path, current.threadId, readerTheme == MarkdownReaderTheme.NIGHT) {
        MarkdownDocumentImageTransformer(context, vm, current, readerTheme == MarkdownReaderTheme.NIGHT)
    } else null
    var source by rememberSaveable(current.path) { mutableStateOf(false) }
    var actionsExpanded by remember(current.path) { mutableStateOf(false) }
    var chromeVisible by remember(current.path) { mutableStateOf(true) }
    val chromeTracker = remember(current.path) { MarkdownChromeScrollTracker() }
    val setChromeVisible: (Boolean) -> Unit = { visible ->
        chromeVisible = visible
        chromeTracker.reset(visible, android.os.SystemClock.uptimeMillis())
    }
    val onMarkdownScroll: (Float, Float) -> Unit = { scrollYDp, dyDp ->
        val next = chromeTracker.onScroll(scrollYDp, dyDp, android.os.SystemClock.uptimeMillis())
        if (next != chromeVisible) chromeVisible = next
    }
    val content by androidx.compose.runtime.key(current.file, kind == ComputerFileKind.HTML && source) {
        produceState<ViewerText?>(null, current.file) {
            value = if (kind == ComputerFileKind.MARKDOWN || (kind == ComputerFileKind.HTML && source) || kind == ComputerFileKind.TEXT) {
                withContext(Dispatchers.IO) { readViewerText(current.file, kind == ComputerFileKind.HTML) }
            } else null
        }
    }
    val preparedMarkdown by androidx.compose.runtime.key(current.file, content) {
        produceState<String?>(null, content, kind) {
            val original = content
            value = if (kind == ComputerFileKind.MARKDOWN && original != null) withContext(Dispatchers.Default) {
                runCatching { normalizeMarkdownDocumentImages(original.text) }.getOrDefault(original.text)
            } else null
        }
    }
    val isMarkdown = kind == ComputerFileKind.MARKDOWN
    val isMarkdownPreview = isMarkdown && !source
    val chromePaper = if (isMarkdownPreview) readerStyle.paper else ViewerPalette.paper
    val chromeInk = if (isMarkdownPreview) readerStyle.ink else ViewerPalette.ink
    val chromeMuted = if (isMarkdownPreview) readerStyle.muted else ViewerPalette.muted
    val chromeAccent = if (isMarkdownPreview) readerStyle.accent else ViewerPalette.accent
    val chromeDivider = if (isMarkdownPreview) readerStyle.divider else ViewerPalette.divider
    val chromeInsetDp = 96
    val density = androidx.compose.ui.platform.LocalDensity.current
    var headerHeightPx by remember(current.path) { androidx.compose.runtime.mutableIntStateOf(with(density) { chromeInsetDp.dp.roundToPx() }) }
    val chromeProgress by animateFloatAsState(
        targetValue = if (!isMarkdown || chromeVisible) 1f else 0f,
        animationSpec = tween(durationMillis = 220, easing = FastOutSlowInEasing),
        label = "markdown-chrome",
    )
    Dialog(onDismissRequest = vm::closeComputerFileView, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Surface(Modifier.fillMaxSize(), color = chromePaper) {
            if (kind == ComputerFileKind.IMAGE) Box(Modifier.fillMaxSize()) {
                DarkViewerBars()
                if (current.file.extension.equals("svg", true)) SvgBody(current.file, saving, { vm.saveToDownloads(current.file) }, { vm.openWithOtherApp(current.file) })
                else ImageBody(current.file, saving, { vm.saveToDownloads(current.file) }, { vm.openWithOtherApp(current.file) }, vm::closeComputerFileView)
                Row(Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    ViewerButton(Icons.Default.Download, "保存到手机", busy = saving) { vm.saveToDownloads(current.file) }
                    Box {
                        ViewerButton(Icons.Default.MoreVert, "更多文件操作") { actionsExpanded = true }
                        DropdownMenu(expanded = actionsExpanded, onDismissRequest = { actionsExpanded = false }) {
                            DropdownMenuItem(text = { Text("重新从电脑取回") }, leadingIcon = { Icon(Icons.Default.Refresh, null) }, onClick = {
                                actionsExpanded = false
                                vm.closeComputerFileView()
                                vm.openComputerFile(current.path, current.threadId, force = true)
                            })
                            DropdownMenuItem(text = { Text("用其他应用打开") }, leadingIcon = { Icon(Icons.Default.OpenInNew, null) }, onClick = {
                                actionsExpanded = false
                                vm.openWithOtherApp(current.file)
                            })
                        }
                    }
                    ViewerButton(Icons.Default.Close, "关闭", onClick = vm::closeComputerFileView)
                }
            } else if (isMarkdown) {
                // Overlay layout: document size and scroll origin never change while the
                // header slides away or returns, completely eliminating WebView/Compose jitter.
                Box(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().clipToBounds()) {
                    val text = content
                    when {
                        text == null -> CircularProgressIndicator(Modifier.align(Alignment.Center), color = chromeAccent)
                        source -> SourceBody(text, topInset = chromeInsetDp.dp, onScrollDelta = onMarkdownScroll)
                        images != null -> Surface(Modifier.fillMaxSize(), color = readerStyle.paper) {
                            Box(Modifier.fillMaxSize()) {
                                val markdown = preparedMarkdown
                                if (markdown == null) CircularProgressIndicator(Modifier.align(Alignment.Center), color = readerStyle.accent)
                                else if (readerTheme == MarkdownReaderTheme.WECHAT) WechatMarkdownWebView(
                                    current, vm, markdown, Modifier.fillMaxSize(),
                                    topInsetDp = chromeInsetDp,
                                    onScrollDelta = onMarkdownScroll,
                                )
                                else KhLinkMarkdown(
                                    markdown,
                                    modifier = Modifier.fillMaxSize(),
                                    reader = MarkdownReaderConfig(current, vm, readerStyle, images, topInsetDp = chromeInsetDp, onScrollDelta = onMarkdownScroll),
                                )
                                if (text.truncated && chromeProgress > 0.5f) {
                                    Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(readerStyle.paper.copy(alpha = 0.94f)).padding(horizontal = 20.dp, vertical = 6.dp)) {
                                        TruncatedNote(readerStyle.muted)
                                    }
                                }
                            }
                        }
                        else -> SourceBody(text, topInset = chromeInsetDp.dp, onScrollDelta = onMarkdownScroll)
                    }
                    if (chromeProgress > 0.01f) {
                        Column(
                            Modifier
                                .align(Alignment.TopCenter)
                                .fillMaxWidth()
                                .onSizeChanged { if (it.height > 0) headerHeightPx = it.height }
                                .graphicsLayer {
                                    translationY = -headerHeightPx * (1f - chromeProgress)
                                    alpha = chromeProgress
                                }
                                .background(chromePaper),
                        ) {
                            Row(
                                Modifier.fillMaxWidth().padding(start = 18.dp, end = 6.dp, top = 8.dp, bottom = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(
                                        current.file.name,
                                        color = chromeInk,
                                        fontWeight = FontWeight.SemiBold,
                                        fontSize = 15.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        imageSizeLabel(current.file.length()),
                                        color = chromeMuted,
                                        fontSize = 11.5.sp,
                                        maxLines = 1,
                                    )
                                }
                                DocumentEditButton(current, chromeInk) { editing = true }
                                IconButton({ vm.saveToDownloads(current.file) }, Modifier.size(38.dp), enabled = !saving) {
                                    if (saving) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = chromeAccent)
                                    else Icon(Icons.Default.Download, "保存到手机", Modifier.size(20.dp), tint = chromeInk.copy(alpha = 0.78f))
                                }
                                Box {
                                    IconButton({ actionsExpanded = true }, Modifier.size(38.dp)) {
                                        Icon(Icons.Default.MoreVert, "更多文件操作", Modifier.size(20.dp), tint = chromeInk.copy(alpha = 0.78f))
                                    }
                                    DropdownMenu(expanded = actionsExpanded, onDismissRequest = { actionsExpanded = false }) {
                                        DropdownMenuItem(text = { Text("重新从电脑取回") }, leadingIcon = { Icon(Icons.Default.Refresh, null) }, onClick = {
                                            actionsExpanded = false
                                            vm.closeComputerFileView()
                                            vm.openComputerFile(current.path, current.threadId, force = true)
                                        })
                                        DropdownMenuItem(text = { Text("用其他应用打开") }, leadingIcon = { Icon(Icons.Default.OpenInNew, null) }, onClick = {
                                            actionsExpanded = false
                                            vm.openWithOtherApp(current.file)
                                        })
                                    }
                                }
                                IconButton(vm::closeComputerFileView, Modifier.size(38.dp)) {
                                    Icon(Icons.Default.Close, "关闭", Modifier.size(20.dp), tint = chromeInk.copy(alpha = 0.78f))
                                }
                            }
                            Row(
                                Modifier.fillMaxWidth().padding(start = 18.dp, end = 16.dp, top = 2.dp, bottom = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                val trackBg = chromeInk.copy(alpha = 0.06f)
                                val pillBg = if (isMarkdownPreview && readerTheme == MarkdownReaderTheme.NIGHT) Color(0xFF2B323D) else Color.White
                                Row(
                                    Modifier.clip(RoundedCornerShape(10.dp)).background(trackBg).padding(3.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    listOf(false to "预览", true to "源码").forEach { (isSrc, label) ->
                                        val selected = source == isSrc
                                        Box(
                                            Modifier
                                                .clip(RoundedCornerShape(8.dp))
                                                .then(
                                                    if (selected) Modifier.background(pillBg).border(0.75.dp, chromeDivider.copy(alpha = 0.75f), RoundedCornerShape(8.dp))
                                                    else Modifier
                                                )
                                                .clickable { source = isSrc; setChromeVisible(true) }
                                                .padding(horizontal = 16.dp, vertical = 5.dp),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            Text(
                                                label,
                                                color = if (selected) chromeInk else chromeMuted,
                                                fontSize = 13.sp,
                                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                            )
                                        }
                                    }
                                }
                                Spacer(Modifier.weight(1f))
                                Row(
                                    Modifier
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(chromeInk.copy(alpha = if (source) 0.03f else 0.055f))
                                        .border(0.75.dp, chromeDivider.copy(alpha = if (source) 0.35f else 0.75f), RoundedCornerShape(10.dp))
                                        .clickable(enabled = !source) { setChromeVisible(true); themePicker = true }
                                        .semantics { contentDescription = "主题" }
                                        .padding(horizontal = 11.dp, vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Box(
                                        Modifier.size(8.dp).clip(CircleShape).background(
                                            chromeAccent.copy(alpha = if (source) 0.35f else 1f),
                                        ),
                                    )
                                    Spacer(Modifier.width(6.dp))
                                    Text(
                                        readerTheme.title,
                                        color = if (source) chromeMuted.copy(alpha = 0.55f) else chromeInk,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.Medium,
                                    )
                                    Spacer(Modifier.width(2.dp))
                                    Icon(
                                        Icons.Default.KeyboardArrowDown,
                                        null,
                                        Modifier.size(16.dp),
                                        tint = chromeMuted.copy(alpha = if (source) 0.4f else 0.85f),
                                    )
                                }
                            }
                            HorizontalDivider(color = chromeDivider.copy(alpha = 0.65f), thickness = 0.5.dp)
                        }
                    }
                }
            } else Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
                Column(Modifier.fillMaxWidth().background(chromePaper)) {
                    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        val headerTint = if (kind == ComputerFileKind.SPREADSHEET) Color(0xFF1D6F42) else ViewerPalette.accent
                        Box(Modifier.size(38.dp).background(headerTint.copy(alpha = 0.10f), RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                            Icon(when (kind) { ComputerFileKind.VIDEO -> Icons.Default.Movie; ComputerFileKind.AUDIO -> Icons.Default.AudioFile; ComputerFileKind.SPREADSHEET -> Icons.Default.TableChart; else -> Icons.Default.Description }, null, Modifier.size(20.dp), tint = headerTint)
                        }
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(current.file.name, color = ViewerPalette.ink, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("手机上的副本 · ${imageSizeLabel(current.file.length())}", color = ViewerPalette.muted, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                        }
                        DocumentEditButton(current, ViewerPalette.accent) { editing = true }
                        IconButton({ vm.saveToDownloads(current.file) }, enabled = !saving) {
                            if (saving) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = ViewerPalette.accent)
                            else Icon(Icons.Default.Download, "保存到手机", tint = ViewerPalette.ink)
                        }
                        Box {
                            IconButton({ actionsExpanded = true }) { Icon(Icons.Default.MoreVert, "更多文件操作", tint = ViewerPalette.ink) }
                            DropdownMenu(expanded = actionsExpanded, onDismissRequest = { actionsExpanded = false }) {
                                DropdownMenuItem(text = { Text("重新从电脑取回") }, leadingIcon = { Icon(Icons.Default.Refresh, null) }, onClick = {
                                    actionsExpanded = false
                                    vm.closeComputerFileView()
                                    vm.openComputerFile(current.path, current.threadId, force = true)
                                })
                                DropdownMenuItem(text = { Text("用其他应用打开") }, leadingIcon = { Icon(Icons.Default.OpenInNew, null) }, onClick = {
                                    actionsExpanded = false
                                    vm.openWithOtherApp(current.file)
                                })
                            }
                        }
                        IconButton(vm::closeComputerFileView) { Icon(Icons.Default.Close, "关闭", tint = ViewerPalette.ink) }
                    }
                    if (kind == ComputerFileKind.HTML) {
                        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)) {
                            SegmentedButton(!source, { source = false }, SegmentedButtonDefaults.itemShape(0, 2)) { Text("预览") }
                            SegmentedButton(source, { source = true }, SegmentedButtonDefaults.itemShape(1, 2)) { Text("源码") }
                        }
                    }
                    HorizontalDivider(color = ViewerPalette.divider)
                }
                Box(Modifier.fillMaxSize().weight(1f)) {
                    val text = content
                    when {
                        kind == ComputerFileKind.OTHER -> OtherFileBody(current.file, saving, { vm.saveToDownloads(current.file) }, { vm.openWithOtherApp(current.file) }, { vm.installApk(current.file) })
                        kind == ComputerFileKind.VIDEO -> VideoBody(current.file, saving, { vm.saveToDownloads(current.file) }, { vm.openWithOtherApp(current.file) })
                        kind == ComputerFileKind.AUDIO -> AudioBody(current.file, saving, { vm.saveToDownloads(current.file) }, { vm.openWithOtherApp(current.file) })
                        kind == ComputerFileKind.PDF -> PdfBody(current.file, saving, { vm.saveToDownloads(current.file) }, { vm.openWithOtherApp(current.file) })
                        kind == ComputerFileKind.SPREADSHEET -> SpreadsheetBody(current.file, saving, { vm.saveToDownloads(current.file) }, { vm.openWithOtherApp(current.file) })
                        kind == ComputerFileKind.HTML && !source -> HtmlFilePreview(current, vm::loadDocumentResource)
                        text == null -> CircularProgressIndicator(Modifier.align(Alignment.Center), color = chromeAccent)
                        else -> SourceBody(text)
                    }
                }
            }
        }
    }
    if (themePicker) AlertDialog(
        onDismissRequest = { themePicker = false },
        title = { Text("Markdown 阅读主题") },
        text = {
            Column {
                MarkdownReaderTheme.entries.forEach { option ->
                    val colors = markdownReaderStyle(option)
                    Row(
                        Modifier.fillMaxWidth().clickable {
                            readerTheme = option
                            readerPrefs.edit().putString("theme", option.name).apply()
                        }.padding(vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            Modifier.size(32.dp)
                                .background(colors.paper, RoundedCornerShape(8.dp))
                                .border(0.75.dp, colors.divider.copy(alpha = 0.8f), RoundedCornerShape(8.dp)),
                            contentAlignment = Alignment.Center,
                        ) {
                            if (option == MarkdownReaderTheme.WECHAT) {
                                Box(Modifier.align(Alignment.CenterStart).padding(start = 4.dp).width(3.dp).height(16.dp).background(colors.accent, RoundedCornerShape(2.dp)))
                                Text("文", color = colors.accent, fontFamily = colors.font, fontWeight = FontWeight.Bold)
                            } else {
                                Text("文", color = colors.ink, fontFamily = colors.font, fontWeight = FontWeight.Bold)
                            }
                        }
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(option.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                            Text(option.description, color = ViewerPalette.muted, style = MaterialTheme.typography.bodySmall)
                        }
                        RadioButton(selected = readerTheme == option, onClick = {
                            readerTheme = option
                            readerPrefs.edit().putString("theme", option.name).apply()
                        })
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { themePicker = false }) { Text("完成") } },
    )
}

private fun readViewerText(file: File, html: Boolean): ViewerText = runCatching {
    val length = file.length().coerceAtLeast(0L)
    val bytes = file.inputStream().use { input -> ByteArray(minOf(length, VIEWER_TEXT_LIMIT).toInt()).also { var read = 0; while (read < it.size) { val n = input.read(it, read, it.size - read); if (n < 0) break; read += n } } }
    // A UTF-8 byte-order mark would show up as a stray character.
    val start = if (bytes.size >= 3 && bytes[0] == 0xEF.toByte() && bytes[1] == 0xBB.toByte() && bytes[2] == 0xBF.toByte()) 3 else 0
    ViewerText(if (html) decodeHtmlSource(bytes) else String(bytes, start, bytes.size - start, Charsets.UTF_8), length > VIEWER_TEXT_LIMIT)
}.getOrElse { ViewerText("无法读取文件内容：${it.message ?: "文件已失效"}", false) }

@Composable
private fun TruncatedNote(color: Color = ViewerPalette.muted) {
    Text("文件较大，这里只显示前 2 MB；完整内容可以保存到手机后查看。", color = color, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(bottom = 8.dp))
}

/** Keep selected text mounted while its handles scroll out of view. Add new
 * blocks as the reader approaches the end, including during selection drags. */
@Composable
internal fun SelectableDocument(
    modifier: Modifier,
    count: Int,
    batch: Int,
    padding: androidx.compose.ui.unit.Dp,
    topInset: androidx.compose.ui.unit.Dp = 0.dp,
    onScrollDelta: ((scrollYDp: Float, dyDp: Float) -> Unit)? = null,
    content: @Composable (Int, Int) -> Unit,
) {
    val scroll = rememberScrollState()
    var visible by remember(count, batch) { androidx.compose.runtime.mutableIntStateOf(minOf(batch, count)) }
    val densityObj = androidx.compose.ui.platform.LocalDensity.current
    val threshold = with(densityObj) { 400.dp.roundToPx() }
    androidx.compose.runtime.LaunchedEffect(visible, count, threshold) {
        if (visible < count) {
            androidx.compose.runtime.withFrameNanos { }
            androidx.compose.runtime.snapshotFlow { scroll.maxValue - scroll.value }.first { it <= threshold }
            visible = minOf(count, visible + batch)
        }
    }
    if (onScrollDelta != null) {
        val density = densityObj.density.coerceAtLeast(1f)
        val latestOnScrollDelta by androidx.compose.runtime.rememberUpdatedState(onScrollDelta)
        androidx.compose.runtime.LaunchedEffect(scroll, density) {
            var last = scroll.value
            androidx.compose.runtime.snapshotFlow { scroll.value }.collect { current ->
                val dy = current - last
                last = current
                if (dy != 0 || current == 0) latestOnScrollDelta(current / density, dy / density)
            }
        }
    }
    Column(modifier.verticalScroll(scroll).padding(start = padding, end = padding, top = padding + topInset, bottom = padding)) {
        SelectionContainer {
            Column { for (first in 0 until visible step batch) content(first, minOf(first + batch, visible)) }
        }
    }
}

@Composable
private fun SourceBody(
    text: ViewerText,
    topInset: androidx.compose.ui.unit.Dp = 0.dp,
    onScrollDelta: ((scrollYDp: Float, dyDp: Float) -> Unit)? = null,
) {
    val lines = remember(text) { text.text.split('\n') }
    Column(Modifier.fillMaxSize()) {
        if (text.truncated && topInset == 0.dp) TruncatedNote()
        SelectableDocument(Modifier.fillMaxSize(), lines.size, 48, 12.dp, topInset = topInset, onScrollDelta = onScrollDelta) { first, end ->
            for (index in first until end) Row {
                androidx.compose.foundation.text.selection.DisableSelection {
                    Text("${index + 1}", Modifier.width(40.dp).padding(end = 8.dp), color = ViewerPalette.muted, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                }
                Text(lines[index].trimEnd('\r'), color = ViewerPalette.ink, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
private fun ImageBody(file: File, saving: Boolean, save: () -> Unit, openElsewhere: () -> Unit, close: () -> Unit) {
    var failed by remember(file) { mutableStateOf(false) }
    val bitmap by produceState<Bitmap?>(null, file) {
        value = withContext(Dispatchers.IO) { decodeViewerBitmap(file) }
        if (value == null) failed = true
    }
    val image = bitmap
    when {
        image != null -> Box(Modifier.fillMaxSize().background(Color.Black)) {
            ZoomableImage(remember(image) { image.asImageBitmap() }, file.name, close)
        }
        failed -> MediaErrorBody(file, "无法解码这张图片（格式可能不受手机支持）。", saving, save, openElsewhere)
        else -> Box(Modifier.fillMaxSize().background(Color.Black), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = Color.White)
        }
    }
}

@Composable
private fun SvgBody(file: File, saving: Boolean, save: () -> Unit, openElsewhere: () -> Unit) {
    var failed by remember(file) { mutableStateOf(false) }
    val html by produceState<String?>(null, file) {
        val loaded = withContext(Dispatchers.IO) {
            runCatching {
                check(file.isFile && file.length() <= 5L * 1024L * 1024L) { "SVG 过大" }
                val encoded = Base64.encodeToString(file.readBytes(), Base64.NO_WRAP)
                "<html><body style='margin:0;background:#000;display:flex;align-items:center;justify-content:center;height:100%'>" +
                    "<img style='max-width:100%;max-height:100%' src='data:image/svg+xml;base64,$encoded'></body></html>"
            }.getOrNull()
        }
        value = loaded
        if (loaded == null) failed = true
    }
    val currentHtml = html
    when {
        currentHtml != null -> {
            androidx.compose.runtime.key(file) {
                AndroidView(
                    factory = { context ->
                        WebView(context).apply {
                            setBackgroundColor(android.graphics.Color.BLACK)
                            settings.allowFileAccess = false
                            settings.allowContentAccess = false
                            settings.builtInZoomControls = true
                            settings.displayZoomControls = false
                            loadDataWithBaseURL(null, currentHtml, "text/html", "UTF-8", null)
                        }
                    },
                    modifier = Modifier.fillMaxSize(),
                    onRelease = { it.destroy() },
                )
            }
        }
        failed -> MediaErrorBody(file, "无法读取这张 SVG 图片（文件损坏或超过 5 MB）。", saving, save, openElsewhere)
        else -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = ViewerPalette.accent)
        }
    }
}

/**
 * H.264 High 4:4:4 (yuv444p, what ffmpeg makes from PNG frames unless told
 * otherwise): most phone decoders play it with wrong colors, mostly green.
 */
internal fun isAvc444(file: File): Boolean = runCatching {
    val extractor = android.media.MediaExtractor()
    try {
        extractor.setDataSource(file.absolutePath)
        (0 until extractor.trackCount).any { index ->
            val format = extractor.getTrackFormat(index)
            format.getString(android.media.MediaFormat.KEY_MIME) == "video/avc" &&
                format.containsKey(android.media.MediaFormat.KEY_PROFILE) &&
                format.getInteger(android.media.MediaFormat.KEY_PROFILE) == android.media.MediaCodecInfo.CodecProfileLevel.AVCProfileHigh444
        }
    } finally { extractor.release() }
}.getOrDefault(false)

@Composable
internal fun VideoBody(file: File, saving: Boolean, save: () -> Unit, openElsewhere: () -> Unit) {
    var failed by remember(file) { mutableStateOf(false) }
    val colorWarning by androidx.compose.runtime.produceState(false, file) {
        value = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { isAvc444(file) }
    }
    if (failed) {
        MediaErrorBody(file, "这个视频的编码手机播放器不支持，可以保存后用其他播放器打开。", saving, save, openElsewhere)
    } else Box(Modifier.fillMaxSize()) {
        KhVideoPlayer(file, Modifier.fillMaxSize(), autoPlay = true, onFailed = { failed = true })
        if (colorWarning) Text(
            "4:4:4 编码，手机上会偏色；请用 yuv420p 导出",
            Modifier.align(Alignment.TopCenter).fillMaxWidth().background(Color.Black.copy(alpha = 0.55f)).padding(horizontal = 8.dp, vertical = 3.dp),
            color = Color.White, fontSize = 11.sp, maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
internal fun MediaErrorBody(file: File, message: String, saving: Boolean, save: () -> Unit, openElsewhere: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(when (computerFileKind(file.name)) { ComputerFileKind.VIDEO -> Icons.Default.Movie; ComputerFileKind.AUDIO -> Icons.Default.AudioFile; ComputerFileKind.PDF -> Icons.Default.Description; ComputerFileKind.SPREADSHEET -> Icons.Default.TableChart; else -> Icons.Default.Image }, null, Modifier.size(48.dp), tint = ViewerPalette.muted)
        Spacer(Modifier.height(12.dp))
        Text(file.name, color = ViewerPalette.ink, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(imageSizeLabel(file.length()), color = ViewerPalette.muted, style = MaterialTheme.typography.bodySmall)
        Spacer(Modifier.height(8.dp))
        Text(message, color = ViewerPalette.muted, style = MaterialTheme.typography.bodySmall)
        Spacer(Modifier.height(20.dp))
        Button(save, enabled = !saving) { Text(if (saving) "正在保存…" else "保存到手机") }
        Spacer(Modifier.height(8.dp))
        OutlinedButton(openElsewhere) { Text("用其他应用打开") }
    }
}

private fun decodeViewerBitmap(file: File): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.absolutePath, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 4096) sample *= 2
    return runCatching {
        BitmapFactory.decodeFile(file.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample })
    }.getOrNull()
}

@Composable
private fun OtherFileBody(file: File, saving: Boolean, save: () -> Unit, openElsewhere: () -> Unit, install: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(Icons.Default.InsertDriveFile, null, Modifier.size(48.dp), tint = ViewerPalette.muted)
        Spacer(Modifier.height(12.dp))
        Text(file.name, color = ViewerPalette.ink, fontWeight = FontWeight.SemiBold)
        Text(imageSizeLabel(file.length()), color = ViewerPalette.muted, style = MaterialTheme.typography.bodySmall)
        Spacer(Modifier.height(8.dp))
        // An Android app package: installing it is what it was fetched for.
        if (file.extension.equals("apk", true)) {
            Text("这是一个安卓安装包，点安装交给系统安装器。", color = ViewerPalette.muted, style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.height(20.dp))
            Button(install) { Text("安装") }
            Spacer(Modifier.height(8.dp))
            OutlinedButton(save, enabled = !saving) { Text(if (saving) "正在保存…" else "保存到手机") }
            return@Column
        }
        Text("这类文件不能在 khLink 里预览。", color = ViewerPalette.muted, style = MaterialTheme.typography.bodySmall)
        Spacer(Modifier.height(20.dp))
        Button(save, enabled = !saving) { Text(if (saving) "正在保存…" else "保存到手机") }
        Spacer(Modifier.height(8.dp))
        OutlinedButton(openElsewhere) { Text("用其他应用打开") }
    }
}

/** A web link straight to a video: download it to the phone or play it in the browser. */
@Composable
internal fun WebVideoDialog(vm: BridgeViewModel) {
    val state by vm.webVideo.collectAsState()
    val url = state ?: return
    val context = androidx.compose.ui.platform.LocalContext.current
    val name = remember(url) { runCatching { java.net.URLDecoder.decode(Uri.parse(url).lastPathSegment.orEmpty(), "UTF-8") }.getOrDefault(url) }
    AlertDialog(
        onDismissRequest = vm::dismissWebVideo,
        title = { Text("下载这个视频？") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(name, fontWeight = FontWeight.SemiBold)
                Text(url, color = ViewerPalette.muted, style = MaterialTheme.typography.bodySmall, maxLines = 3, overflow = TextOverflow.Ellipsis)
                Text("下载会保存到手机的「下载/khLink」文件夹，进度显示在通知栏。", color = ViewerPalette.muted, style = MaterialTheme.typography.bodySmall)
            }
        },
        confirmButton = { TextButton({ vm.downloadWebVideo(url) }) { Text("下载到手机") } },
        dismissButton = {
            TextButton({
                vm.dismissWebVideo()
                runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
            }) { Text("在浏览器打开") }
        },
    )
}

/**
 * Every file fetched from the computer, newest first: tap to open it in KH Link,
 * or from its menu save it to the phone, hand it to another app, fetch it again
 * (the computer's copy may have changed) or delete it. The header shows how much
 * space they take, with a way to clear them all.
 */
@Composable
internal fun FetchedFilesPage(vm: BridgeViewModel, close: () -> Unit) {
    val items by vm.fetchedFiles.collectAsState()
    var clearAll by remember { mutableStateOf(false) }
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Surface(Modifier.fillMaxSize(), color = ViewerPalette.paper) {
            Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
                Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 8.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(close) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回", tint = ViewerPalette.ink) }
                    Column(Modifier.weight(1f)) {
                        Text("电脑取回的文件", color = ViewerPalette.ink, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.titleMedium)
                        Text(if (items.isEmpty()) "还没有取回过文件" else "${items.size} 个文件 · 共 ${imageSizeLabel(items.sumOf { it.file.length() }).ifBlank { "0 KB" }}",
                            color = ViewerPalette.muted, style = MaterialTheme.typography.labelSmall)
                    }
                    if (items.isNotEmpty()) TextButton({ clearAll = true }) { Text("全部清除", color = ViewerPalette.danger) }
                }
                HorizontalDivider(color = ViewerPalette.divider)
                if (items.isEmpty()) {
                    Column(Modifier.fillMaxSize().padding(32.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                        Icon(Icons.Default.InsertDriveFile, null, Modifier.size(48.dp), tint = ViewerPalette.muted)
                        Spacer(Modifier.height(12.dp))
                        Text("在对话里点电脑上的文件链接，取回后会出现在这里。", color = ViewerPalette.muted, style = MaterialTheme.typography.bodySmall)
                    }
                } else LazyColumn(Modifier.fillMaxSize()) {
                    itemsIndexed(items, key = { _, item -> item.file.absolutePath }) { index, item ->
                        if (index > 0) HorizontalDivider(Modifier.padding(start = 60.dp), color = ViewerPalette.divider)
                        FetchedFileRow(item, vm)
                    }
                }
            }
        }
    }
    if (clearAll) AlertDialog(
        onDismissRequest = { clearAll = false },
        title = { Text("清理已取回的文件？") },
        text = { Text("保留待回传的修改和「下载」里的文件，清除其余手机副本。电脑上的文件不受影响。") },
        confirmButton = { TextButton({ clearAll = false; vm.clearFetchedFiles() }) { Text("清除", color = ViewerPalette.danger) } },
        dismissButton = { TextButton({ clearAll = false }) { Text("取消") } },
    )
}

@Composable
private fun FetchedFileRow(item: FetchedFile, vm: BridgeViewModel) {
    var menu by remember { mutableStateOf(false) }
    var confirmDelete by remember(item) { mutableStateOf(false) }
    if (confirmDelete) AlertDialog(
        onDismissRequest = { confirmDelete = false },
        title = { Text("删除待回传的修改？") },
        text = { Text("删除手机副本后，尚未回传的修改会丢失。电脑上的文件不受影响。") },
        confirmButton = { TextButton({ confirmDelete = false; vm.deleteFetchedFile(item) }) { Text("删除", color = ViewerPalette.danger) } },
        dismissButton = { TextButton({ confirmDelete = false }) { Text("取消") } },
    )
    val time = remember(item.fetchedAt) { java.text.SimpleDateFormat("MM-dd HH:mm", java.util.Locale.ROOT).format(java.util.Date(item.fetchedAt)) }
    Row(
        Modifier.fillMaxWidth().clickable { vm.showFetchedFile(item) }.padding(start = 16.dp, end = 4.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(fetchedFileIcon(item.file.name), null, Modifier.size(28.dp), tint = ViewerPalette.muted)
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(item.file.name, color = ViewerPalette.ink, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("${imageSizeLabel(item.file.length()).ifBlank { "0 KB" }} · $time ${if (item.pendingEdit) "待回传" else "取回"}", color = if (item.pendingEdit) ViewerPalette.accent else ViewerPalette.muted, style = MaterialTheme.typography.labelSmall)
            Text(item.path, color = ViewerPalette.muted, style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
        }
        Box {
            IconButton({ menu = true }) { Icon(Icons.Default.MoreVert, "更多", tint = ViewerPalette.muted) }
            DropdownMenu(menu, { menu = false }) {
                DropdownMenuItem({ Text("保存到手机") }, { menu = false; vm.saveToDownloads(item.file) }, leadingIcon = { Icon(Icons.Default.Download, null) })
                DropdownMenuItem({ Text("用其他应用打开") }, { menu = false; vm.openWithOtherApp(item.file) }, leadingIcon = { Icon(Icons.Default.OpenInNew, null) })
                DropdownMenuItem({ Text("重新从电脑取回") }, { menu = false; vm.openComputerFile(item.path, item.threadId, force = true) }, leadingIcon = { Icon(Icons.Default.Refresh, null) })
                DropdownMenuItem({ Text("删除", color = ViewerPalette.danger) }, { menu = false; if (item.pendingEdit) confirmDelete = true else vm.deleteFetchedFile(item) }, leadingIcon = { Icon(Icons.Default.Delete, null, tint = ViewerPalette.danger) })
            }
        }
    }
}

@Composable
private fun SpreadsheetBody(file: File, saving: Boolean, save: () -> Unit, openElsewhere: () -> Unit) {
    val excelAccent = Color(0xFF1D6F42)
    val sheetBg = Color(0xFFFFFFFF)
    val sheetInk = Color(0xFF1F2937)
    val sheetGridLine = Color(0xFFE5E7EB)
    val negativeRed = Color(0xFFC62828)

    val loaded by produceState<Result<XlsxWorkbook>?>(null, file) {
        value = withContext(Dispatchers.IO) { runCatching { parseXlsxWorkbook(file) } }
    }
    val result = loaded
    if (result == null) {
        Column(
            Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            CircularProgressIndicator(color = excelAccent)
            Spacer(Modifier.height(10.dp))
            Text("正在解析表格…", color = ViewerPalette.muted, style = MaterialTheme.typography.bodySmall)
        }
        return
    }
    val workbook = result.getOrElse { error ->
        MediaErrorBody(
            file,
            "无法在 khLink 里预览这个表格（${error.message ?: "格式不受支持"}），可以保存到手机或用其他应用打开。",
            saving,
            save,
            openElsewhere,
        )
        return
    }
    var activeSheetIndex by rememberSaveable(file.absolutePath) { mutableIntStateOf(0) }
    val safeIndex = activeSheetIndex.coerceIn(0, (workbook.sheets.lastIndex).coerceAtLeast(0))
    val sheet = workbook.sheets.getOrNull(safeIndex)

    Column(Modifier.fillMaxSize().background(sheetBg)) {
        if (workbook.sheets.size > 1) {
            Surface(color = ViewerPalette.paper) {
                Column {
                    LazyRow(
                        Modifier.fillMaxWidth(),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        itemsIndexed(workbook.sheets) { index, tab ->
                            val selected = index == safeIndex
                            val shape = RoundedCornerShape(8.dp)
                            Box(
                                Modifier
                                    .clip(shape)
                                    .background(if (selected) excelAccent.copy(alpha = 0.12f) else Color.Transparent)
                                    .border(
                                        width = if (selected) 1.dp else 0.75.dp,
                                        color = if (selected) excelAccent.copy(alpha = 0.55f) else ViewerPalette.divider,
                                        shape = shape,
                                    )
                                    .clickable { activeSheetIndex = index }
                                    .padding(horizontal = 12.dp, vertical = 6.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    tab.name,
                                    color = if (selected) excelAccent else ViewerPalette.muted,
                                    fontSize = 13.sp,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                    HorizontalDivider(color = ViewerPalette.divider, thickness = 0.5.dp)
                }
            }
        }
        if (sheet == null || sheet.rows.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("当前工作表没有可显示的数据。", color = ViewerPalette.muted, style = MaterialTheme.typography.bodyMedium)
            }
            return
        }
        if (sheet.truncatedRows || sheet.truncatedCols) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .background(Color(0xFFF3F6F9))
                    .padding(horizontal = 14.dp, vertical = 6.dp),
            ) {
                Text(
                    "表格较大，当前显示前 ${sheet.rows.size} 行 × ${sheet.colCount} 列；完整内容可保存到手机后查看。",
                    color = Color(0xFF4B5563),
                    style = MaterialTheme.typography.labelSmall,
                )
            }
            HorizontalDivider(color = sheetGridLine, thickness = 0.5.dp)
        }
        androidx.compose.runtime.key(safeIndex) {
            BoxWithConstraints(Modifier.fillMaxSize().weight(1f)) {
                val viewportWidthDp = maxWidth
                val (baseColWidths, colIsNumeric) = remember(sheet) {
                    val colCount = sheet.colCount.coerceAtLeast(1)
                    val measured = FloatArray(colCount) { 4.5f }
                    val numCount = IntArray(colCount)
                    val txtCount = IntArray(colCount)
                    for (row in sheet.rows) {
                        if (row.isSpacer) continue
                        for (c in 0 until minOf(row.cells.size, colCount)) {
                            val cell = row.cells[c]
                            if (cell.hiddenByMerge || cell.colSpan > 1 || cell.text.isEmpty()) continue
                            var units = 0f
                            for (ch in cell.text) {
                                units += if (ch.code > 0x7F) 1.72f else 0.98f
                            }
                            val effective = units.coerceAtMost(24f)
                            if (effective > measured[c]) measured[c] = effective
                            if (cell.isNumber) numCount[c]++ else if (!cell.isBold) txtCount[c]++
                        }
                    }
                    val widths = (0 until colCount).map { c -> (measured[c] * 7.2f + 20f).coerceIn(56f, 196f) }
                    val numeric = BooleanArray(colCount) { c -> numCount[c] >= 2 && numCount[c] > txtCount[c] }
                    widths to numeric
                }
                val rawTotal = remember(baseColWidths) { baseColWidths.sum().coerceAtLeast(1f) }
                val scale = if (rawTotal < viewportWidthDp.value) viewportWidthDp.value / rawTotal else 1f
                val colWidthsDp = remember(baseColWidths, scale) { baseColWidths.map { (it * scale).dp } }
                val totalWidthDp = remember(colWidthsDp) { colWidthsDp.fold(0.dp) { acc, w -> acc + w } }
                val hScroll = rememberScrollState(0)

                Box(Modifier.fillMaxSize().horizontalScroll(hScroll)) {
                    LazyColumn(
                        Modifier.width(totalWidthDp).fillMaxHeight(),
                        contentPadding = PaddingValues(bottom = 24.dp),
                    ) {
                        itemsIndexed(sheet.rows, key = { idx, row -> "${sheet.name}-${row.rowNumber}-$idx" }) { _, row ->
                            if (row.isSpacer) {
                                Spacer(
                                    Modifier
                                        .width(totalWidthDp)
                                        .height(10.dp)
                                        .background(sheetBg),
                                )
                            } else {
                                SelectionContainer {
                                    Row(Modifier.width(totalWidthDp).height(IntrinsicSize.Min)) {
                                        var colIdx = 0
                                        while (colIdx < row.cells.size && colIdx < colWidthsDp.size) {
                                            val cell = row.cells[colIdx]
                                            if (cell.hiddenByMerge) {
                                                colIdx++
                                                continue
                                            }
                                            val span = cell.colSpan.coerceIn(1, colWidthsDp.size - colIdx)
                                            var spanWidth = 0.dp
                                            for (k in 0 until span) spanWidth += colWidthsDp[colIdx + k]
                                            val bgColor = cell.bgColorArgb?.let { Color(it) } ?: sheetBg
                                            val darkBg = cell.bgColorArgb?.let { argb ->
                                                val r = (argb ushr 16) and 0xFF
                                                val g = (argb ushr 8) and 0xFF
                                                val b = argb and 0xFF
                                                (0.299 * r + 0.587 * g + 0.114 * b) < 128.0
                                            } == true
                                            val fgColor = when {
                                                cell.isNegativeRed && !darkBg -> negativeRed
                                                cell.textColorArgb != null -> Color(cell.textColorArgb)
                                                darkBg -> Color.White
                                                else -> sheetInk
                                            }
                                            val fontSize = ((cell.fontSizeSp ?: 10f) + 1.2f).coerceIn(11f, 16.5f).sp
                                            val isBanner = span >= 3 && (cell.isBold || cell.bgColorArgb != null)
                                            val alignRight = cell.alignRight || (!isBanner && span == 1 && cell.isBold && !cell.isNumber && colIsNumeric.getOrElse(colIdx) { false })
                                            Box(
                                                Modifier
                                                    .width(spanWidth)
                                                    .fillMaxHeight()
                                                    .background(bgColor)
                                                    .drawBehind {
                                                        val stroke = 0.5.dp.toPx()
                                                        val lineColor = if (darkBg) Color.White.copy(alpha = 0.16f) else sheetGridLine
                                                        drawLine(
                                                            color = lineColor,
                                                            start = Offset(0f, size.height - stroke / 2f),
                                                            end = Offset(size.width, size.height - stroke / 2f),
                                                            strokeWidth = stroke,
                                                        )
                                                        if (!isBanner) {
                                                            drawLine(
                                                                color = lineColor,
                                                                start = Offset(size.width - stroke / 2f, 0f),
                                                                end = Offset(size.width - stroke / 2f, size.height),
                                                                strokeWidth = stroke,
                                                            )
                                                        }
                                                    }
                                                    .padding(
                                                        horizontal = if (isBanner) 10.dp else 7.dp,
                                                        vertical = if (isBanner) 8.dp else 6.dp,
                                                    ),
                                                contentAlignment = if (alignRight) Alignment.CenterEnd else Alignment.CenterStart,
                                            ) {
                                                Text(
                                                    text = cell.text,
                                                    color = fgColor,
                                                    fontSize = fontSize,
                                                    lineHeight = (fontSize.value * 1.35f).sp,
                                                    fontWeight = if (cell.isBold) FontWeight.SemiBold else FontWeight.Normal,
                                                    style = if (cell.isNumber) MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum") else MaterialTheme.typography.bodySmall,
                                                    textAlign = if (alignRight) TextAlign.End else TextAlign.Start,
                                                    maxLines = if (isBanner) 4 else 5,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                            colIdx += span
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun fetchedFileIcon(name: String) = when (name.substringAfterLast('.', "").lowercase()) {
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "heic" -> Icons.Default.Image
    "mp4", "mov", "mkv", "avi", "webm", "m4v" -> Icons.Default.Movie
    "mp3", "wav", "m4a", "flac", "aac", "ogg" -> Icons.Default.AudioFile
    "zip", "rar", "7z", "gz", "tgz", "tar" -> Icons.Default.FolderZip
    "xlsx", "xlsm", "xls" -> Icons.Default.TableChart
    else -> if (computerFileKind(name) == ComputerFileKind.OTHER) Icons.Default.InsertDriveFile else Icons.Default.Description
}
