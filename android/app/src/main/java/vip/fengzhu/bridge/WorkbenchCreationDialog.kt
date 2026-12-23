package vip.fengzhu.bridge

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.outlined.AccountTree
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Group
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

private data class CreationChoice(
    val action: WorkbenchListAction,
    val label: String,
    val detail: String,
    val icon: ImageVector,
)

private val creationChoices = listOf(
    CreationChoice(WorkbenchListAction.NewTask, "新任务", "与一位 Agent 开始对话", Icons.Outlined.ChatBubbleOutline),
    CreationChoice(WorkbenchListAction.NewGroup, "创建协作群", "自己选择成员和会话", Icons.Outlined.Group),
    CreationChoice(WorkbenchListAction.PlanGroup, "AI 建群", "描述需求，让 AI 安排分工", Icons.Outlined.AccountTree),

)

@Composable
internal fun WorkbenchCreationDialog(onDismiss: () -> Unit, onChoose: (WorkbenchListAction) -> Unit) {
    val skin = LocalKhLinkSkin.current
    val colors = skin.palette
    // Center in the activity window, including the space occupied by the Codex rail.
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Spacer(
                Modifier.matchParentSize().clearAndSetSemantics {}
                    .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onDismiss),
            )
            Box(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 24.dp, vertical = 16.dp),
                contentAlignment = Alignment.Center) {
                Surface(
                    modifier = Modifier.widthIn(max = 360.dp).fillMaxWidth().semantics { paneTitle = "新建" },
                    shape = skin.shapes.extraLarge,
                    color = colors.surface,
                    border = if (skin.chatLayout) null else BorderStroke(0.7.dp, colors.divider),
                    shadowElevation = if (skin.codexLayout) 10.dp else 3.dp,
                ) {
                    Column(Modifier.padding(bottom = 8.dp)) {
                        Row(
                            Modifier.fillMaxWidth().padding(start = 22.dp, end = 8.dp, top = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("新建", Modifier.weight(1f).semantics { heading() }, color = colors.ink,
                                style = skin.typography.titleLarge, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                            IconButton(onClick = onDismiss) {
                                Icon(Icons.Default.Close, "关闭", Modifier.size(20.dp), tint = colors.muted)
                            }
                        }
                        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                            creationChoices.forEachIndexed { index, choice ->
                                if (index > 0 && !skin.codexLayout) {
                                    HorizontalDivider(Modifier.padding(start = 68.dp, end = 20.dp),
                                        thickness = 0.5.dp, color = colors.divider)
                                }
                                CreationRow(choice, onChoose)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CreationRow(choice: CreationChoice, onChoose: (WorkbenchListAction) -> Unit) {
    val skin = LocalKhLinkSkin.current
    val colors = skin.palette
    val plan = choice.action == WorkbenchListAction.PlanGroup
    val tint = if (plan) colors.accent else colors.ink
    val iconBackground = when {
        skin.flatLayout -> Color.Transparent
        plan -> colors.accent.copy(alpha = 0.1f)
        else -> colors.surfaceHigh
    }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp)
            .clip(if (skin.codexLayout) skin.shapes.medium else skin.shapes.extraSmall)
            .clickable(role = Role.Button, onClickLabel = choice.detail) { onChoose(choice.action) }
            .heightIn(min = 64.dp).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(36.dp).background(iconBackground, if (skin.chatLayout) RoundedCornerShape(6.dp) else CircleShape),
            contentAlignment = Alignment.Center) {
            Icon(choice.icon, null, Modifier.size(21.dp), tint = tint)
        }
        Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
            Text(choice.label, style = skin.typography.titleMedium, fontSize = 16.sp,
                fontWeight = FontWeight.Medium, color = colors.ink)
            Text(choice.detail, Modifier.clearAndSetSemantics {}, style = skin.typography.bodySmall,
                fontSize = 13.sp, lineHeight = 18.sp, color = colors.muted)
        }
        Icon(Icons.Default.ChevronRight, null, Modifier.size(17.dp), tint = colors.muted)
    }
}
