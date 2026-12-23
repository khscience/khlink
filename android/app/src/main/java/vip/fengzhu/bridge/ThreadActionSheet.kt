package vip.fengzhu.bridge

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Sort
import androidx.compose.material.icons.filled.Archive
import androidx.compose.material.icons.filled.Checklist
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Face
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private data class PrimaryActionTile(
    val icon: ImageVector,
    val label: String,
    val sublabel: String? = null,
    val highlighted: Boolean = false,
    val onClick: () -> Unit,
)

private data class SecondaryActionRow(
    val icon: ImageVector,
    val title: String,
    val subtitle: String,
    val tint: Color? = null,
    val onClick: () -> Unit,
)

/**
 * Refined bottom-sheet action menu triggered by Stage-2 long-press on a
 * conversation row (or long-press on an archived row). Adapts to all khLink
 * themes using active palette tokens.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ThreadActionSheet(
    thread: ThreadSummary,
    status: String,
    hasCustomOrder: Boolean,
    close: () -> Unit,
    rename: () -> Unit,
    choosePins: (() -> Unit)? = null,
    changeAvatar: (() -> Unit)? = null,
    archive: (() -> Unit)? = null,
    multiSelect: (() -> Unit)? = null,
    resetOrder: (() -> Unit)? = null,
    togglePin: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val haptics = rememberHaptics()
    val p = LocalKhLinkSkin.current.palette
    val tab = backendTab(thread.backend)
    val desktopActions = tab in setOf("codex", "claude", "dsh", "hermes", "antigravity")

    val primaryTiles = buildList {
        if (desktopActions && !thread.archived) {
            add(
                PrimaryActionTile(
                    icon = Icons.Default.PushPin,
                    label = if (thread.pinned) "取消置顶" else "置顶对话",
                    highlighted = thread.pinned,
                    onClick = { haptics.tick(); togglePin() },
                ),
            )
        }
        if (desktopActions) {
            add(
                PrimaryActionTile(
                    icon = Icons.Default.Edit,
                    label = "重命名",
                    onClick = { haptics.tick(); rename() },
                ),
            )
        }
        if (archive != null) {
            add(
                PrimaryActionTile(
                    icon = Icons.Default.Archive,
                    label = if (thread.archived) "取消归档" else "归档",
                    sublabel = if (!thread.archived && tab == "antigravity") "仅本机" else null,
                    onClick = { haptics.tick(); archive() },
                ),
            )
        }
    }

    val secondaryRows = buildList {
        choosePins?.let {
            add(
                SecondaryActionRow(
                    icon = Icons.Default.PushPin,
                    title = "选择要置顶的会话",
                    subtitle = "批量管理桌面置顶列表",
                    onClick = { haptics.tick(); it() },
                ),
            )
        }
        changeAvatar?.let {
            add(
                SecondaryActionRow(
                    icon = Icons.Default.Face,
                    title = "更换会话头像",
                    subtitle = "仅在这台手机上显示",
                    onClick = { haptics.tick(); it() },
                ),
            )
        }
        multiSelect?.let {
            add(
                SecondaryActionRow(
                    icon = Icons.Default.Checklist,
                    title = "多选管理",
                    subtitle = "批量归档或整理多个对话",
                    onClick = { haptics.tick(); it() },
                ),
            )
        }
        if (hasCustomOrder && resetOrder != null) {
            add(
                SecondaryActionRow(
                    icon = Icons.AutoMirrored.Filled.Sort,
                    title = "恢复默认排序",
                    subtitle = "清除当前列表的手动拖动顺序",
                    tint = p.accent,
                    onClick = { haptics.tick(); resetOrder() },
                ),
            )
        }
    }

    val statusChip = remember(thread, status, p) { threadActionStatusBadge(thread, status, p) }
    val folderName = remember(thread.cwd) {
        thread.cwd.trimEnd('\\', '/').substringAfterLast('\\').substringAfterLast('/').ifBlank { thread.cwd }
    }

    ModalBottomSheet(
        onDismissRequest = close,
        sheetState = sheetState,
        containerColor = p.paper,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
        dragHandle = {
            BottomSheetDefaults.DragHandle(
                width = 36.dp,
                height = 4.dp,
                color = p.divider,
            )
        },
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .navigationBarsPadding()
                .padding(bottom = 14.dp),
        ) {
            // Identity preview header
            Surface(
                Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
                color = p.surface,
                border = BorderStroke(0.75.dp, p.divider),
            ) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        SessionAvatar(thread.id, thread.title, 42.dp)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(
                                text = thread.title.ifBlank { "未命名任务" },
                                color = p.ink,
                                fontSize = 15.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                                lineHeight = 20.sp,
                            )
                            Spacer(Modifier.height(4.dp))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (statusChip != null) {
                                    Surface(
                                        shape = RoundedCornerShape(6.dp),
                                        color = statusChip.second.copy(alpha = 0.12f),
                                    ) {
                                        Text(
                                            statusChip.first,
                                            Modifier.padding(horizontal = 6.dp, vertical = 1.5.dp),
                                            color = statusChip.second,
                                            fontSize = 11.sp,
                                            fontWeight = FontWeight.Medium,
                                            maxLines = 1,
                                        )
                                    }
                                    Spacer(Modifier.width(6.dp))
                                }
                                if (folderName.isNotBlank()) {
                                    Text(
                                        folderName,
                                        Modifier.weight(1f, fill = false),
                                        color = p.muted,
                                        fontSize = 12.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Spacer(Modifier.width(6.dp))
                                    Text("·", color = p.muted.copy(alpha = 0.6f), fontSize = 12.sp)
                                    Spacer(Modifier.width(6.dp))
                                }
                                Text(
                                    wechatListTime(thread.updatedAt),
                                    color = p.muted.copy(alpha = 0.85f),
                                    fontSize = 11.5.sp,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                    if (desktopActions) {
                        Spacer(Modifier.height(10.dp))
                        HorizontalDivider(color = p.divider.copy(alpha = 0.7f), thickness = 0.5.dp)
                        Spacer(Modifier.height(8.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                Icons.Outlined.Devices,
                                contentDescription = null,
                                modifier = Modifier.size(13.dp),
                                tint = p.muted,
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(
                                text = when (tab) {
                                    "dsh" -> "重命名与置顶会同步到 DSH 桌面端"
                                    "hermes" -> "重命名与置顶会同步到 Hermes"
                                    else -> "重命名与置顶会同步到电脑端（窗口将短暂切到前台）"
                                },
                                color = p.muted,
                                fontSize = 11.5.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }

            if (primaryTiles.isNotEmpty()) {
                Spacer(Modifier.height(12.dp))
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    primaryTiles.forEach { tile ->
                        key(tile.label) {
                        val interaction = remember { MutableInteractionSource() }
                        Surface(
                            Modifier
                                .weight(1f)
                                .pressScale(interaction, 0.96f),
                            shape = RoundedCornerShape(16.dp),
                            color = if (tile.highlighted) p.accent.copy(alpha = 0.10f) else p.surface,
                            border = BorderStroke(
                                0.75.dp,
                                if (tile.highlighted) p.accent.copy(alpha = 0.35f) else p.divider,
                            ),
                        ) {
                            Column(
                                Modifier
                                    .clickable(
                                        interactionSource = interaction,
                                        indication = androidx.compose.foundation.LocalIndication.current,
                                        onClick = tile.onClick,
                                    )
                                    .padding(horizontal = 8.dp, vertical = 14.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.Center,
                            ) {
                                Box(
                                    Modifier
                                        .size(36.dp)
                                        .clip(CircleShape)
                                        .background(
                                            if (tile.highlighted) p.accent.copy(alpha = 0.18f)
                                            else p.ink.copy(alpha = 0.06f),
                                        ),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        tile.icon,
                                        contentDescription = null,
                                        modifier = Modifier.size(18.dp),
                                        tint = if (tile.highlighted) p.accent else p.ink,
                                    )
                                }
                                Spacer(Modifier.height(8.dp))
                                Text(
                                    tile.label,
                                    color = if (tile.highlighted) p.accent else p.ink,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (tile.sublabel != null) {
                                    Spacer(Modifier.height(1.dp))
                                    Text(
                                        tile.sublabel,
                                        color = p.muted,
                                        fontSize = 10.5.sp,
                                        maxLines = 1,
                                    )
                                }
                            }
                        }
                        }
                    }
                }
            }

            if (secondaryRows.isNotEmpty()) {
                Spacer(Modifier.height(12.dp))
                Surface(
                    Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                    color = p.surface,
                    border = BorderStroke(0.75.dp, p.divider),
                ) {
                    Column {
                        secondaryRows.forEachIndexed { idx, row ->
                            if (idx > 0) {
                                HorizontalDivider(
                                    Modifier.padding(start = 56.dp),
                                    color = p.divider.copy(alpha = 0.75f),
                                    thickness = 0.5.dp,
                                )
                            }
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .clickable(onClick = row.onClick)
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                val iconTint = row.tint ?: p.ink
                                Box(
                                    Modifier
                                        .size(32.dp)
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(iconTint.copy(alpha = 0.08f)),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        row.icon,
                                        contentDescription = null,
                                        modifier = Modifier.size(17.dp),
                                        tint = iconTint,
                                    )
                                }
                                Spacer(Modifier.width(12.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(
                                        row.title,
                                        color = row.tint ?: p.ink,
                                        fontSize = 14.5.sp,
                                        fontWeight = FontWeight.Medium,
                                        maxLines = 1,
                                    )
                                    Spacer(Modifier.height(1.dp))
                                    Text(
                                        row.subtitle,
                                        color = p.muted,
                                        fontSize = 12.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                Icon(
                                    Icons.Default.ChevronRight,
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp),
                                    tint = p.muted.copy(alpha = 0.65f),
                                )
                            }
                        }
                    }
                }
            }

            Spacer(Modifier.height(12.dp))
            Surface(
                Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(14.dp),
                color = p.surface,
                border = BorderStroke(0.75.dp, p.divider),
            ) {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .clickable { haptics.tick(); close() }
                        .padding(vertical = 13.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        "取消",
                        color = p.muted,
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
        }
    }
}

private fun threadActionStatusBadge(thread: ThreadSummary, status: String, p: KhPalette): Pair<String, Color>? = when {
    thread.archived -> "已归档" to p.muted
    isWaitingThreadStatus(status) -> "等待回复" to p.warm
    isRunningThreadStatus(status) || status.contains("mobile_running", true) -> "运行中" to p.warm
    isBackgroundTaskStatus(status) -> "后台运行中" to Color(0xFF0284C7)
    thread.pinned -> "已置顶" to p.accent
    else -> null
}
