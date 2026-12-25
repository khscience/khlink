package vip.fengzhu.bridge

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// Pictures in a conversation stand on their own: rounded corners, their own
// proportions, no card, border or letterbox. Opened, one fills the screen.

private val P: KhPalette get() = KhThemeState.current.palette
private val SurfaceAlt: Color get() = P.surfaceAlt
private val Muted: Color get() = P.muted
private const val PICTURE_MAX_HEIGHT = 340f
private const val PICTURE_ROW_HEIGHT = 200f
private const val TOOL_PICTURE_AUTO_BYTES = 5L * 1024 * 1024
internal val PictureShape = RoundedCornerShape(10.dp)

/** Pictures in a reply always load; tool screenshots do too unless light mode saves data or one is very large. */
internal fun showsImageRefAtOnce(autoLoad: Boolean, lightMode: Boolean, bytes: Long): Boolean =
    autoLoad || !lightMode && bytes <= TOOL_PICTURE_AUTO_BYTES

/** Width in dp and width/height of a picture: its own shape, never enlarged past its pixels, long ones cropped. */
internal fun pictureBox(width: Int, height: Int, maxHeight: Float = PICTURE_MAX_HEIGHT): Pair<Float, Float> {
    val ratio = (width.toFloat() / height.coerceAtLeast(1)).coerceAtLeast(0.42f)
    return minOf(width.toFloat(), maxHeight * ratio).coerceAtLeast(40f) to ratio
}

internal fun Modifier.pictureSize(width: Int, height: Int, maxHeight: Float = PICTURE_MAX_HEIGHT): Modifier {
    val (wide, ratio) = pictureBox(width, height, maxHeight)
    return widthIn(max = wide.dp).aspectRatio(ratio)
}

@Composable
internal fun PictureTile(bitmap: ImageBitmap, description: String, maxHeight: Float = PICTURE_MAX_HEIGHT, open: () -> Unit) {
    Image(
        bitmap, description,
        Modifier.pictureSize(bitmap.width, bitmap.height, maxHeight).clip(PictureShape).clickable(onClick = open),
        contentScale = ContentScale.Crop,
    )
}

/** One picture stands alone; several sit side by side at one height and scroll sideways. */
@Composable
internal fun <T> PictureRow(items: List<T>, picture: @Composable (Int, T, Float) -> Unit) {
    if (items.isEmpty()) return
    if (items.size == 1) { picture(0, items[0], PICTURE_MAX_HEIGHT); return }
    Row(Modifier.clip(PictureShape).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        items.forEachIndexed { index, item -> picture(index, item, PICTURE_ROW_HEIGHT) }
    }
}

@Composable
internal fun HistoryImageStrip(images: List<HistoryImage>, onImageClick: (HistoryImage) -> Unit) {
    Box(Modifier.padding(top = 8.dp)) {
        PictureRow(images) { index, image, height -> ChatPictureTile(image, index, height, null, onImageClick) }
    }
}

@Composable
internal fun ChatPictureTile(image: HistoryImage, index: Int, maxHeight: Float, ref: String?, onClick: (HistoryImage) -> Unit) {
    val key = remember(image.data) { "tile|${image.data.length}|${image.data.hashCode()}" }
    var bitmap by remember(key) { mutableStateOf(PictureTiles.get(key)) }
    var failed by remember(key) { mutableStateOf(false) }
    LaunchedEffect(key) {
        if (bitmap == null) {
            bitmap = withContext(Dispatchers.Default) { decodeDataUri(image.data, 1280) }?.also { PictureTiles.keep(key, ref, it) }
            failed = bitmap == null
        }
    }
    val shown = bitmap
    if (shown != null) PictureTile(shown, "电脑端图像 ${index + 1}，点击查看", maxHeight) { onClick(image) }
    else if (failed) Text("这张图片无法显示", Modifier.padding(vertical = 8.dp), color = Muted, style = MaterialTheme.typography.bodySmall)
    else PicturePlaceholder(ref ?: key, maxHeight)
}

/** Holds a picture's place while it loads: its real shape when it was shown before. */
@Composable
internal fun PicturePlaceholder(id: String, maxHeight: Float) {
    val known = PictureTiles.shape(id)
    Box(
        (if (known != null) Modifier.pictureSize(known.first, known.second, maxHeight) else Modifier.size(150.dp, minOf(maxHeight, PICTURE_ROW_HEIGHT).dp))
            .clip(PictureShape).background(SurfaceAlt).semantics { contentDescription = "正在加载图片" },
        contentAlignment = Alignment.Center,
    ) { CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 1.5.dp, color = Muted) }
}

/** Decoded tiles, so a picture scrolled back into view neither flashes nor moves the page. */
private object PictureTiles {
    private val bitmaps = object : android.util.LruCache<String, ImageBitmap>(32 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ImageBitmap) = value.width * value.height * 4
    }
    private val shapes = android.util.LruCache<String, Pair<Int, Int>>(2000)
    fun get(key: String): ImageBitmap? = bitmaps.get(key)
    fun shape(id: String): Pair<Int, Int>? = shapes.get(id)
    fun keep(key: String, ref: String?, bitmap: ImageBitmap) {
        bitmaps.put(key, bitmap); shapes.put(ref ?: key, bitmap.width to bitmap.height)
    }
}

/** A picture edge to edge on black. A tap or Back closes it; pinch or double-tap zooms. */
@Composable
internal fun PictureViewer(bitmap: ImageBitmap?, description: String, closeLabel: String, close: () -> Unit) {
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        DarkViewerBars()
        Box(Modifier.fillMaxSize().background(Color.Black), contentAlignment = Alignment.Center) {
            if (bitmap != null) ZoomableImage(bitmap, description, close)
            else CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.dp, color = Color.White)
            Row(Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(12.dp)) {
                ViewerButton(Icons.Default.Close, closeLabel, onClick = close)
            }
        }
    }
}

/** White status icons over the black viewer. */
@Composable
internal fun DarkViewerBars() {
    val view = LocalView.current
    SideEffect {
        val window = (view.parent as? DialogWindowProvider)?.window ?: return@SideEffect
        WindowCompat.getInsetsController(window, view).apply {
            isAppearanceLightStatusBars = false; isAppearanceLightNavigationBars = false
        }
    }
}

@Composable
internal fun ViewerButton(icon: ImageVector, label: String, busy: Boolean = false, onClick: () -> Unit) {
    IconButton(onClick, Modifier.size(40.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.42f)), enabled = !busy) {
        if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Color.White)
        else Icon(icon, label, Modifier.size(20.dp), tint = Color.White)
    }
}

/**
 * A full-screen image you can pinch to zoom (1× to 6×), drag around while
 * zoomed, and double-tap to zoom in or back out. [onTap] is a single tap. Panning stops at the edges.
 */
@Composable
internal fun ZoomableImage(bitmap: ImageBitmap, description: String, onTap: (() -> Unit)? = null) {
    var scale by remember(bitmap) { mutableStateOf(1f) }
    var offset by remember(bitmap) { mutableStateOf(androidx.compose.ui.geometry.Offset.Zero) }
    var size by remember { mutableStateOf(androidx.compose.ui.unit.IntSize.Zero) }
    fun clamp(value: androidx.compose.ui.geometry.Offset, zoom: Float): androidx.compose.ui.geometry.Offset {
        val maxX = size.width * (zoom - 1f) / 2f; val maxY = size.height * (zoom - 1f) / 2f
        return androidx.compose.ui.geometry.Offset(value.x.coerceIn(-maxX, maxX), value.y.coerceIn(-maxY, maxY))
    }
    Image(
        bitmap, description,
        Modifier.fillMaxSize()
            .onSizeChanged { size = it }
            .pointerInput(bitmap) {
                detectTapGestures(onTap = onTap?.let { close -> { _ -> close() } }, onDoubleTap = { tap ->
                    if (scale > 1.05f) { scale = 1f; offset = androidx.compose.ui.geometry.Offset.Zero }
                    else {
                        // Zoom toward the tapped point.
                        val zoom = 2.5f
                        val center = androidx.compose.ui.geometry.Offset(size.width / 2f, size.height / 2f)
                        offset = clamp((center - tap) * (zoom - 1f), zoom); scale = zoom
                    }
                })
            }
            .pointerInput(bitmap) {
                detectTransformGestures { centroid, pan, zoomChange, _ ->
                    val zoom = (scale * zoomChange).coerceIn(1f, 6f)
                    val center = androidx.compose.ui.geometry.Offset(size.width / 2f, size.height / 2f)
                    // Keep the point under the fingers where it is while zooming.
                    val next = (offset + center - centroid) * (zoom / scale) - center + centroid + pan
                    scale = zoom
                    offset = if (zoom <= 1f) androidx.compose.ui.geometry.Offset.Zero else clamp(next, zoom)
                }
            }
            .graphicsLayer { scaleX = scale; scaleY = scale; translationX = offset.x; translationY = offset.y },
        contentScale = ContentScale.Fit,
    )
}
