package vip.fengzhu.bridge

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.io.File
import kotlin.math.roundToInt

internal enum class BackgroundFileTaskStatus { DOWNLOADING, COMPLETED, FAILED }

internal data class BackgroundComputerFileTask(
    val key: String,
    val path: String,
    val name: String,
    val threadId: String? = null,
    val threadTitle: String? = null,
    val force: Boolean = false,
    /** The 省流量播放 720p copy rather than the file itself. */
    val preview: Boolean = false,
    /** While the computer is still making the 720p copy: how far along it is. */
    val preparing: Float? = null,
    val received: Long = 0L,
    val total: Long = 0L,
    val bytesPerSecond: Long = 0L,
    val status: BackgroundFileTaskStatus = BackgroundFileTaskStatus.DOWNLOADING,
    val file: File? = null,
    val error: String? = null,
    val minimizedAt: Long = System.currentTimeMillis(),
    val completedAt: Long? = null,
) {
    fun fraction(): Float? = when (status) {
        BackgroundFileTaskStatus.COMPLETED -> 1f
        BackgroundFileTaskStatus.DOWNLOADING -> if (total > 0L) (received.toFloat() / total.toFloat()).coerceIn(0f, 1f) else null
        BackgroundFileTaskStatus.FAILED -> if (total > 0L) (received.toFloat() / total.toFloat()).coerceIn(0f, 1f) else 0f
    }

    fun percent(): Int? = fraction()?.let { (it * 100f).roundToInt().coerceIn(0, 100) }
}

internal data class BackgroundFileSummary(
    val totalCount: Int,
    val downloadingCount: Int,
    val completedCount: Int,
    val failedCount: Int,
    val aggregateProgress: Float?,
    val allCompleted: Boolean,
    val hasReadyToOpen: Boolean,
    val allFailed: Boolean,
)

internal fun summarizeBackgroundFileTasks(tasks: List<BackgroundComputerFileTask>): BackgroundFileSummary {
    if (tasks.isEmpty()) {
        return BackgroundFileSummary(
            totalCount = 0,
            downloadingCount = 0,
            completedCount = 0,
            failedCount = 0,
            aggregateProgress = null,
            allCompleted = false,
            hasReadyToOpen = false,
            allFailed = false,
        )
    }
    var downloading = 0
    var completed = 0
    var failed = 0
    var knownCount = 0
    var progressSum = 0f
    for (task in tasks) {
        when (task.status) {
            BackgroundFileTaskStatus.DOWNLOADING -> {
                downloading++
                val frac = task.fraction()
                if (frac != null) {
                    knownCount++
                    progressSum += frac
                }
            }
            BackgroundFileTaskStatus.COMPLETED -> {
                completed++
                knownCount++
                progressSum += 1f
            }
            BackgroundFileTaskStatus.FAILED -> {
                failed++
            }
        }
    }
    val denominator = (downloading + completed).coerceAtLeast(1)
    val aggregate = when {
        completed == tasks.size -> 1f
        downloading == 0 && failed == tasks.size -> 0f
        knownCount == 0 -> null
        else -> (progressSum / denominator).coerceIn(0f, 1f)
    }
    return BackgroundFileSummary(
        totalCount = tasks.size,
        downloadingCount = downloading,
        completedCount = completed,
        failedCount = failed,
        aggregateProgress = aggregate,
        allCompleted = completed == tasks.size,
        hasReadyToOpen = completed > 0,
        allFailed = failed == tasks.size,
    )
}

/** A 省流量播放 transfer is kept apart from fetching the file itself. */
internal fun backgroundPreviewKey(transferKey: String): String = "preview:$transferKey"

internal fun backgroundTaskKeyForTransfer(transferKey: String, preview: Boolean): String =
    if (preview) backgroundPreviewKey(transferKey) else transferKey

internal fun resolveCancelPreviewPath(
    activePreviewPaths: MutableMap<String, String>,
    baseKey: String?,
    preview: Boolean,
): String? = if (preview && baseKey != null) activePreviewPaths.remove(baseKey) else null

internal fun upsertBackgroundFileTask(
    tasks: List<BackgroundComputerFileTask>,
    incoming: BackgroundComputerFileTask,
): List<BackgroundComputerFileTask> {
    val idx = tasks.indexOfFirst { it.key == incoming.key }
    return if (idx >= 0) {
        tasks.toMutableList().apply { this[idx] = incoming }
    } else {
        tasks + incoming
    }
}

internal fun updateBackgroundFileProgress(
    tasks: List<BackgroundComputerFileTask>,
    key: String,
    received: Long,
    total: Long,
    bytesPerSecond: Long,
): List<BackgroundComputerFileTask> = tasks.map { task ->
    if (task.key != key || task.status != BackgroundFileTaskStatus.DOWNLOADING) task
    else task.copy(
        preparing = null,
        received = received.coerceAtLeast(0L),
        total = total.coerceAtLeast(0L),
        bytesPerSecond = bytesPerSecond.coerceAtLeast(0L),
    )
}

internal fun updateBackgroundFilePreparing(
    tasks: List<BackgroundComputerFileTask>,
    key: String,
    fraction: Float,
): List<BackgroundComputerFileTask> = tasks.map { task ->
    if (task.key != key || task.status != BackgroundFileTaskStatus.DOWNLOADING) task
    else task.copy(preparing = fraction.coerceIn(0f, 1f))
}

internal fun completeBackgroundFileTask(
    tasks: List<BackgroundComputerFileTask>,
    key: String,
    file: File,
    completedAt: Long = System.currentTimeMillis(),
): List<BackgroundComputerFileTask> = tasks.map { task ->
    if (task.key != key) task
    else {
        val size = task.total.takeIf { it > 0L } ?: file.length().coerceAtLeast(0L)
        task.copy(
            status = BackgroundFileTaskStatus.COMPLETED,
            file = file,
            received = size,
            total = size,
            bytesPerSecond = 0L,
            error = null,
            completedAt = completedAt,
        )
    }
}

internal fun failBackgroundFileTask(
    tasks: List<BackgroundComputerFileTask>,
    key: String,
    error: String,
): List<BackgroundComputerFileTask> = tasks.map { task ->
    if (task.key != key) task
    else task.copy(
        status = BackgroundFileTaskStatus.FAILED,
        bytesPerSecond = 0L,
        error = error,
    )
}

internal fun removeBackgroundFileTask(
    tasks: List<BackgroundComputerFileTask>,
    key: String,
): List<BackgroundComputerFileTask> = tasks.filterNot { it.key == key }

internal fun backgroundFileTaskSubtitle(task: BackgroundComputerFileTask): String {
    val prefix = task.threadTitle?.trim()?.takeIf { it.isNotEmpty() }?.let { "$it · " }.orEmpty()
    return when (task.status) {
        BackgroundFileTaskStatus.DOWNLOADING -> {
            val pct = task.percent()
            val progressText = when {
                task.preparing != null -> "电脑正在压缩省流量版本 ${(task.preparing * 100f).roundToInt()}%"
                pct != null && task.total > 0L -> {
                    val speed = if (task.bytesPerSecond > 0L) " · ${imageSizeLabel(task.bytesPerSecond)}/s" else ""
                    "$pct% (${imageSizeLabel(task.received)}/${imageSizeLabel(task.total)})$speed"
                }
                else -> "连接中…"
            }
            "$prefix$progressText"
        }
        BackgroundFileTaskStatus.COMPLETED -> "${prefix}已取回，点击打开"
        BackgroundFileTaskStatus.FAILED -> "${prefix}${task.error?.takeIf { it.isNotBlank() } ?: "取回失败，点击查看"}"
    }
}

/**
 * Corner-docked circular progress indicator for background computer file fetches.
 *
 * Stays visible across both the conversation screen and the home list. Supports
 * multiple concurrent transfers, vertical/horizontal drag with smooth edge snap,
 * one-tap jump-and-open for a single transfer, and a compact expandable tray when
 * several transfers are active or completed.
 */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
internal fun BackgroundFileCornerOverlay(
    tasks: List<BackgroundComputerFileTask>,
    visible: Boolean,
    inConversation: Boolean,
    onOpenTask: (BackgroundComputerFileTask) -> Unit,
    onCancelOrDismissTask: (BackgroundComputerFileTask) -> Unit,
    modifier: Modifier = Modifier,
) {
    var expanded by remember { mutableStateOf(false) }
    LaunchedEffect(tasks.size) {
        if (tasks.isEmpty()) expanded = false
    }
    if (!visible || tasks.isEmpty()) return

    val p = LocalKhLinkSkin.current.palette
    val summary = remember(tasks) { summarizeBackgroundFileTasks(tasks) }
    val density = LocalDensity.current
    val bubbleSize = 54.dp
    val edgeMargin = 14.dp
    val bottomClearance = if (inConversation) 88.dp else 96.dp

    var dockedRight by remember { mutableStateOf(true) }
    var initialized by remember { mutableStateOf(false) }
    var dragging by remember { mutableStateOf(false) }
    var targetX by remember { mutableFloatStateOf(0f) }
    var targetY by remember { mutableFloatStateOf(0f) }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding(),
    ) {
        val bubblePx = with(density) { bubbleSize.toPx() }
        val marginPx = with(density) { edgeMargin.toPx() }
        val topMinPx = with(density) { 64.dp.toPx() }
        val bottomClearPx = with(density) { bottomClearance.toPx() }
        val maxX = (constraints.maxWidth.toFloat() - bubblePx - marginPx).coerceAtLeast(marginPx)
        val maxY = (constraints.maxHeight.toFloat() - bubblePx - bottomClearPx).coerceAtLeast(topMinPx)

        LaunchedEffect(maxX, maxY) {
            if (!initialized) {
                targetX = maxX
                targetY = maxY
                dockedRight = true
                initialized = true
            } else if (!dragging) {
                targetX = if (dockedRight) maxX else marginPx
                targetY = targetY.coerceIn(topMinPx, maxY)
            }
        }

        val animatedX by animateFloatAsState(
            targetValue = targetX.coerceIn(marginPx, maxX),
            animationSpec = if (dragging) spring(stiffness = Spring.StiffnessHigh) else spring(dampingRatio = 0.78f, stiffness = 460f),
            label = "bg-file-bubble-x",
        )
        val animatedY by animateFloatAsState(
            targetValue = targetY.coerceIn(topMinPx, maxY),
            animationSpec = if (dragging) spring(stiffness = Spring.StiffnessHigh) else spring(dampingRatio = 0.82f, stiffness = 460f),
            label = "bg-file-bubble-y",
        )

        // Tap outside the expanded transfer tray to fold it back into the corner circle.
        if (expanded) {
            Box(
                Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.14f))
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                    ) { expanded = false },
            )
        }

        // Expanded floating popover listing all background file downloads.
        AnimatedVisibility(
            visible = expanded,
            enter = fadeIn(tween(150)) + scaleIn(KhMotion.pop(), initialScale = 0.88f),
            exit = fadeOut(tween(120)) + scaleOut(tween(120), targetScale = 0.92f),
            modifier = Modifier
                .align(if (dockedRight) Alignment.BottomEnd else Alignment.BottomStart)
                .padding(horizontal = edgeMargin, vertical = bottomClearance + 4.dp),
        ) {
            Surface(
                modifier = Modifier.widthIn(min = 250.dp, max = 320.dp),
                shape = RoundedCornerShape(18.dp),
                color = p.surface,
                shadowElevation = 10.dp,
                border = BorderStroke(1.dp, p.divider.copy(alpha = 0.75f)),
            ) {
                Column {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .padding(start = 14.dp, end = 6.dp, top = 8.dp, bottom = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                "后台取回（${summary.totalCount}）",
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                                color = p.ink,
                            )
                            val detail = buildList {
                                if (summary.downloadingCount > 0) add("${summary.downloadingCount} 个取回中")
                                if (summary.completedCount > 0) add("${summary.completedCount} 个可打开")
                                if (summary.failedCount > 0) add("${summary.failedCount} 个失败")
                            }.joinToString(" · ")
                            if (detail.isNotEmpty()) {
                                Text(detail, style = MaterialTheme.typography.labelSmall, color = p.muted)
                            }
                        }
                        IconButton(
                            onClick = { expanded = false },
                            modifier = Modifier.size(32.dp).semantics { contentDescription = "折叠后台取回列表" },
                        ) {
                            Icon(Icons.Default.ExpandLess, "折叠", Modifier.size(18.dp), tint = p.muted)
                        }
                    }
                    HorizontalDivider(color = p.divider.copy(alpha = 0.55f))
                    Column(
                        Modifier
                            .heightIn(max = 260.dp)
                            .verticalScroll(rememberScrollState()),
                    ) {
                        tasks.forEachIndexed { index, task ->
                            if (index > 0) HorizontalDivider(color = p.divider.copy(alpha = 0.35f))
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        expanded = false
                                        onOpenTask(task)
                                    }
                                    .padding(start = 12.dp, end = 4.dp, top = 9.dp, bottom = 9.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                BackgroundFileRing(
                                    progress = task.fraction(),
                                    status = task.status,
                                    size = 34.dp,
                                    strokeWidth = 2.8.dp,
                                    compactLabel = task.percent()?.let { "$it%" },
                                )
                                Spacer(Modifier.width(10.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(
                                        task.name,
                                        style = MaterialTheme.typography.bodySmall,
                                        fontWeight = FontWeight.Medium,
                                        color = p.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        backgroundFileTaskSubtitle(task),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = when (task.status) {
                                            BackgroundFileTaskStatus.COMPLETED -> p.success
                                            BackgroundFileTaskStatus.FAILED -> p.danger
                                            BackgroundFileTaskStatus.DOWNLOADING -> p.muted
                                        },
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                IconButton(
                                    onClick = { onCancelOrDismissTask(task) },
                                    modifier = Modifier.size(32.dp).semantics {
                                        contentDescription = if (task.status == BackgroundFileTaskStatus.DOWNLOADING) "取消取回 ${task.name}" else "移除 ${task.name}"
                                    },
                                ) {
                                    Icon(Icons.Default.Close, null, Modifier.size(15.dp), tint = p.muted)
                                }
                            }
                        }
                    }
                }
            }
        }

        // Corner-docked circular progress bubble.
        AnimatedVisibility(
            visible = !expanded,
            enter = fadeIn(tween(180)) + scaleIn(KhMotion.pop(), initialScale = 0.65f),
            exit = fadeOut(tween(120)) + scaleOut(tween(120), targetScale = 0.75f),
            modifier = Modifier.offset { IntOffset(animatedX.roundToInt(), animatedY.roundToInt()) },
        ) {
            val bubbleStatus = when {
                summary.allCompleted -> BackgroundFileTaskStatus.COMPLETED
                summary.allFailed -> BackgroundFileTaskStatus.FAILED
                else -> BackgroundFileTaskStatus.DOWNLOADING
            }
            val singleTask = tasks.singleOrNull()
            val bubbleDesc = when {
                singleTask != null && singleTask.status == BackgroundFileTaskStatus.COMPLETED ->
                    "文件已取回：${singleTask.name}，点击跳转并打开"
                singleTask != null && singleTask.status == BackgroundFileTaskStatus.FAILED ->
                    "文件取回失败：${singleTask.name}，点击查看"
                singleTask != null ->
                    "后台取回中：${singleTask.name} ${singleTask.percent()?.let { "$it%" }.orEmpty()}"
                else ->
                    "后台取回 ${summary.totalCount} 个文件，点击展开"
            }
            Box(
                modifier = Modifier
                    .size(bubbleSize)
                    .pointerInput(maxX, maxY) {
                        detectDragGestures(
                            onDragStart = { dragging = true },
                            onDragCancel = {
                                dragging = false
                                dockedRight = targetX >= (marginPx + maxX) / 2f
                                targetX = if (dockedRight) maxX else marginPx
                            },
                            onDragEnd = {
                                dragging = false
                                dockedRight = targetX >= (marginPx + maxX) / 2f
                                targetX = if (dockedRight) maxX else marginPx
                            },
                            onDrag = { change, dragAmount ->
                                change.consume()
                                targetX = (targetX + dragAmount.x).coerceIn(marginPx, maxX)
                                targetY = (targetY + dragAmount.y).coerceIn(topMinPx, maxY)
                            },
                        )
                    }
                    .semantics { contentDescription = bubbleDesc },
                contentAlignment = Alignment.Center,
            ) {
                Surface(
                    modifier = Modifier
                        .size(bubbleSize)
                        .clip(CircleShape)
                        .combinedClickable(
                            onClick = {
                                if (singleTask != null) onOpenTask(singleTask) else expanded = true
                            },
                            onLongClick = { expanded = true },
                        ),
                    shape = CircleShape,
                    color = p.surface,
                    shadowElevation = 7.dp,
                    border = BorderStroke(
                        1.dp,
                        when (bubbleStatus) {
                            BackgroundFileTaskStatus.COMPLETED -> p.success.copy(alpha = 0.45f)
                            BackgroundFileTaskStatus.FAILED -> p.danger.copy(alpha = 0.45f)
                            BackgroundFileTaskStatus.DOWNLOADING -> p.divider.copy(alpha = 0.7f)
                        },
                    ),
                ) {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        val centerText = when {
                            bubbleStatus == BackgroundFileTaskStatus.COMPLETED || bubbleStatus == BackgroundFileTaskStatus.FAILED -> null
                            summary.aggregateProgress != null -> "${(summary.aggregateProgress * 100f).roundToInt().coerceIn(0, 99)}%"
                            else -> null
                        }
                        BackgroundFileRing(
                            progress = summary.aggregateProgress,
                            status = bubbleStatus,
                            size = bubbleSize - 6.dp,
                            strokeWidth = 3.2.dp,
                            compactLabel = centerText,
                        )
                    }
                }
                if (summary.totalCount > 1) {
                    val badgeColor = when {
                        summary.allCompleted -> p.success
                        summary.hasReadyToOpen -> p.success
                        summary.allFailed -> p.danger
                        else -> p.accent
                    }
                    Surface(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .offset(x = 2.dp, y = (-2).dp),
                        shape = CircleShape,
                        color = badgeColor,
                        shadowElevation = 2.dp,
                    ) {
                        Text(
                            text = "${summary.totalCount}",
                            color = Color.White,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun BackgroundFileRing(
    progress: Float?,
    status: BackgroundFileTaskStatus,
    size: Dp,
    strokeWidth: Dp,
    compactLabel: String?,
) {
    val p = LocalKhLinkSkin.current.palette
    val activeColor = when (status) {
        BackgroundFileTaskStatus.COMPLETED -> p.success
        BackgroundFileTaskStatus.FAILED -> p.danger
        BackgroundFileTaskStatus.DOWNLOADING -> p.accent
    }
    val trackColor = activeColor.copy(alpha = 0.16f)
    val animatedSweep by animateFloatAsState(
        targetValue = (progress ?: 0f).coerceIn(0f, 1f) * 360f,
        animationSpec = tween(220),
        label = "bg-file-ring-sweep",
    )
    val indeterminate = status == BackgroundFileTaskStatus.DOWNLOADING && progress == null
    val spinAngle = if (indeterminate) {
        val transition = rememberInfiniteTransition(label = "bg-file-ring-spin")
        val angle by transition.animateFloat(
            initialValue = 0f,
            targetValue = 360f,
            animationSpec = infiniteRepeatable(tween(950, easing = LinearEasing), RepeatMode.Restart),
            label = "bg-file-ring-angle",
        )
        angle
    } else 0f

    Box(Modifier.size(size), contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val stroke = strokeWidth.toPx()
            val inset = stroke / 2f
            val arcSize = Size(this.size.width - stroke, this.size.height - stroke)
            val topLeft = Offset(inset, inset)
            drawArc(
                color = trackColor,
                startAngle = 0f,
                sweepAngle = 360f,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = stroke, cap = StrokeCap.Round),
            )
            when {
                status == BackgroundFileTaskStatus.COMPLETED || status == BackgroundFileTaskStatus.FAILED -> {
                    drawArc(
                        color = activeColor,
                        startAngle = -90f,
                        sweepAngle = 360f,
                        useCenter = false,
                        topLeft = topLeft,
                        size = arcSize,
                        style = Stroke(width = stroke, cap = StrokeCap.Round),
                    )
                }
                indeterminate -> {
                    drawArc(
                        color = activeColor,
                        startAngle = spinAngle - 90f,
                        sweepAngle = 110f,
                        useCenter = false,
                        topLeft = topLeft,
                        size = arcSize,
                        style = Stroke(width = stroke, cap = StrokeCap.Round),
                    )
                }
                else -> {
                    drawArc(
                        color = activeColor,
                        startAngle = -90f,
                        sweepAngle = animatedSweep.coerceAtLeast(10f),
                        useCenter = false,
                        topLeft = topLeft,
                        size = arcSize,
                        style = Stroke(width = stroke, cap = StrokeCap.Round),
                    )
                }
            }
        }
        when {
            status == BackgroundFileTaskStatus.COMPLETED ->
                Icon(Icons.Default.Check, null, Modifier.size(size * 0.44f), tint = p.success)
            status == BackgroundFileTaskStatus.FAILED ->
                Icon(Icons.Default.ErrorOutline, null, Modifier.size(size * 0.44f), tint = p.danger)
            !compactLabel.isNullOrBlank() ->
                Text(
                    compactLabel,
                    fontSize = if (size >= 44.dp) 10.5.sp else 8.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = p.ink,
                    maxLines = 1,
                )
            else ->
                Icon(Icons.Default.ArrowDownward, null, Modifier.size(size * 0.40f), tint = p.accent)
        }
    }
}
