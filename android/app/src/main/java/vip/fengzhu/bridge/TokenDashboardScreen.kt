package vip.fengzhu.bridge

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.delay
import java.util.Calendar
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlin.math.sqrt

@Composable
internal fun TokenDashboardScreen(
    vm: BridgeViewModel,
    connectorId: String?,
    dismiss: () -> Unit,
) {
    val palette = KhThemeState.current.palette
    val state by vm.tokenDashboard.collectAsState()
    val devices by vm.devices.collectAsState()
    var range by rememberSaveable { mutableStateOf(TokenDashboardRange.TODAY) }
    var hiddenAgents by remember { mutableStateOf(emptySet<String>()) }

    val computerName = remember(connectorId, devices, state.snapshot?.computerName) {
        state.snapshot?.computerName?.takeIf { it.isNotBlank() }
            ?: devices.firstOrNull { it.id == connectorId }?.name
            ?: "当前电脑"
    }

    LaunchedEffect(connectorId, range) {
        vm.loadTokenDashboard(range, refresh = false)
    }
    // Auto-poll while computer is doing its initial history scan
    LaunchedEffect(connectorId, range, state.snapshot?.scanning) {
        while (state.snapshot?.scanning == true) {
            delay(3_000)
            vm.loadTokenDashboard(range, refresh = false)
        }
    }

    Dialog(
        onDismissRequest = dismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        Surface(Modifier.fillMaxSize(), color = palette.paper) {
            Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
                // Top App Bar
                Row(
                    Modifier.fillMaxWidth().padding(start = 4.dp, end = 8.dp, top = 4.dp, bottom = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(dismiss) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回", tint = palette.ink)
                    }
                    Column(Modifier.weight(1f)) {
                        Text(
                            "Token 用量总览",
                            color = palette.ink,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            buildString {
                                append(computerName)
                                state.snapshot?.let { snap ->
                                    if (snap.scanning) append(" · 整理历史 ${snap.progressDone}/${snap.progressTotal}")
                                    else append(" · 全智能体汇总")
                                }
                            },
                            color = palette.muted,
                            style = MaterialTheme.typography.labelSmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    IconButton(
                        onClick = { vm.loadTokenDashboard(range, refresh = true) },
                        enabled = !state.refreshing,
                    ) {
                        if (state.refreshing || state.loading) {
                            CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = palette.accent)
                        } else {
                            Icon(Icons.Default.Refresh, "刷新用量", tint = palette.ink)
                        }
                    }
                }
                HorizontalDivider(color = palette.divider)

                LazyColumn(
                    Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    // Range selector pills
                    item(key = "ranges") {
                        TokenRangeBar(range = range, palette = palette) { chosen ->
                            if (chosen != range) range = chosen
                        }
                    }

                    // Error banner (still shows cached snapshot if present)
                    if (state.error != null && state.snapshot == null) {
                        item(key = "error") {
                            TokenDashboardCard(palette) {
                                Column(
                                    Modifier.fillMaxWidth().padding(vertical = 12.dp),
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Text(
                                        state.error ?: "暂时无法读取 Token 用量",
                                        color = palette.ink,
                                        style = MaterialTheme.typography.bodyMedium,
                                    )
                                    Button(onClick = { vm.loadTokenDashboard(range, refresh = true) }) {
                                        Text("重试")
                                    }
                                }
                            }
                        }
                    }

                    if (state.loading && state.snapshot == null) {
                        item(key = "loading") {
                            TokenDashboardCard(palette) {
                                Row(
                                    Modifier.fillMaxWidth().padding(vertical = 26.dp),
                                    horizontalArrangement = Arrangement.Center,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = palette.accent)
                                    Spacer(Modifier.width(10.dp))
                                    Text("正在从电脑读取全机 Token 统计…", color = palette.muted, style = MaterialTheme.typography.bodyMedium)
                                }
                            }
                        }
                    }

                    state.snapshot?.let { snap ->
                        if (state.error != null) {
                            item(key = "inline-err") {
                                Surface(
                                    color = palette.warm.copy(alpha = 0.12f),
                                    shape = RoundedCornerShape(10.dp),
                                ) {
                                    Text(
                                        "刷新失败（显示上次缓存）：${state.error}",
                                        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                                        color = palette.warm,
                                        style = MaterialTheme.typography.labelMedium,
                                    )
                                }
                            }
                        }

                        // 1. Hero card
                        item(key = "hero") {
                            TokenHeroCard(snap = snap, range = range, palette = palette)
                        }

                        // 2. Remaining quotas
                        item(key = "quotas") {
                            TokenQuotasCard(quotas = snap.quotas, palette = palette)
                        }

                        // 3. Stacked smooth river chart
                        item(key = "river") {
                            TokenRiverCard(
                                snap = snap,
                                range = range,
                                hiddenAgents = hiddenAgents,
                                onToggleAgent = { key ->
                                    val present = presentAgentsOf(snap)
                                    hiddenAgents = when {
                                        key in hiddenAgents -> hiddenAgents - key
                                        present.size - hiddenAgents.size > 1 -> hiddenAgents + key
                                        else -> emptySet()
                                    }
                                },
                                palette = palette,
                            )
                        }

                        // 4. Token composition
                        item(key = "composition") {
                            TokenCompositionCard(agg = snap.composition, palette = palette)
                        }

                        // 5. Projects ranking
                        item(key = "projects") {
                            TokenProjectsCard(
                                projects = snap.projects,
                                otherProjects = snap.otherProjects,
                                palette = palette,
                            )
                        }

                        // 6. Models ranking
                        item(key = "models") {
                            TokenModelsCard(models = snap.models, palette = palette)
                        }

                        // 7. Past-year heatmap
                        item(key = "heat") {
                            TokenHeatmapCard(heat = snap.heat, palette = palette)
                        }

                        // Footnote
                        item(key = "footnote") {
                            Text(
                                "数据来自 $computerName 本机的 Codex、Claude Code、反重力、Pi、Hermes 与 DeepSeek Harness 会话记录；仅读取用量数字、模型与目录名，不读消息内容，不等于账单。",
                                Modifier.padding(horizontal = 4.dp, vertical = 6.dp),
                                color = palette.muted,
                                style = MaterialTheme.typography.labelSmall,
                                lineHeight = 16.sp,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TokenDashboardCard(
    palette: KhPalette,
    content: @Composable () -> Unit,
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = palette.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, palette.divider.copy(alpha = 0.75f)),
    ) {
        Box(Modifier.fillMaxWidth().padding(14.dp)) {
            content()
        }
    }
}

@Composable
private fun TokenRangeBar(
    range: TokenDashboardRange,
    palette: KhPalette,
    onSelect: (TokenDashboardRange) -> Unit,
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = palette.surfaceAlt,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, palette.divider.copy(alpha = 0.6f)),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(3.dp),
            horizontalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            TokenDashboardRange.entries.forEach { item ->
                val selected = item == range
                Surface(
                    modifier = Modifier.weight(1f).clip(RoundedCornerShape(9.dp)).clickable { onSelect(item) },
                    color = if (selected) palette.surface else Color.Transparent,
                    shape = RoundedCornerShape(9.dp),
                    shadowElevation = if (selected) 1.dp else 0.dp,
                ) {
                    Box(Modifier.padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                        Text(
                            item.label,
                            color = if (selected) palette.ink else palette.muted,
                            fontSize = 13.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TokenHeroCard(
    snap: TokenDashboardSnapshot,
    range: TokenDashboardRange,
    palette: KhPalette,
) {
    val agg = snap.totalFor(range.wire)
    val targetTotal = agg.total
    val anim = remember { Animatable(0f) }
    LaunchedEffect(targetTotal, range) {
        anim.snapTo(0f)
        anim.animateTo(1f, animationSpec = tween(durationMillis = 680, easing = FastOutSlowInEasing))
    }
    val displayedTotal = (targetTotal * anim.value).roundToLong()
    val parts = remember(displayedTotal) { formatChineseGroupedTokens(displayedTotal) }
    val tier = remember(targetTotal) { tokenScaleTier(targetTotal) }
    val isLive = snap.live.running.isNotEmpty() || snap.live.perMinute > 0L

    val pulseAlpha by rememberInfiniteTransition(label = "live-pulse").animateFloat(
        initialValue = 1f,
        targetValue = 0.3f,
        animationSpec = infiniteRepeatable(tween(900), RepeatMode.Reverse),
        label = "pulse-alpha",
    )

    TokenDashboardCard(palette) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(range.heroTitle, color = palette.muted, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                if (tier.isNotEmpty()) {
                    Spacer(Modifier.width(8.dp))
                    Surface(color = palette.info.copy(alpha = 0.12f), shape = RoundedCornerShape(999.dp)) {
                        Text(
                            tier,
                            Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                            color = palette.info,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
                Spacer(Modifier.weight(1f))
                if (isLive) {
                    Surface(color = Color(0xFF0F8A4F).copy(alpha = 0.11f), shape = RoundedCornerShape(999.dp)) {
                        Row(
                            Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            Box(Modifier.size(6.dp).background(Color(0xFF12A15A).copy(alpha = pulseAlpha), CircleShape))
                            Text("运行中", color = Color(0xFF0F8A4F), fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }

            // Editorial Chinese-grouped large numeral
            Text(
                text = buildAnnotatedString {
                    parts.forEachIndexed { idx, part ->
                        withStyle(
                            SpanStyle(
                                fontFamily = FontFamily.Serif,
                                fontSize = 34.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = palette.ink,
                                fontFeatureSettings = "tnum",
                            )
                        ) {
                            append(part.digits)
                        }
                        if (part.unit.isNotEmpty()) {
                            withStyle(
                                SpanStyle(
                                    fontFamily = FontFamily.SansSerif,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = palette.muted,
                                )
                            ) {
                                append(" ${part.unit}")
                                if (idx < parts.lastIndex) append(" ")
                            }
                        }
                    }
                },
                maxLines = 1,
                softWrap = false,
                overflow = TextOverflow.Ellipsis,
            )

            // Key sub metrics row
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("缓存命中 ", color = palette.muted, fontSize = 12.sp)
                    Text(
                        agg.cacheHitPercent?.let { "$it%" } ?: "—",
                        color = palette.ink,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                    )
                }
                if (range == TokenDashboardRange.TODAY) {
                    yesterdayDeltaPercent(targetTotal, snap.yesterdaySameTime)?.let { pct ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("比昨天同时刻 ", color = palette.muted, fontSize = 12.sp)
                            Text(
                                "${if (pct >= 0) "+" else ""}$pct%",
                                color = if (pct >= 0) Color(0xFF0F8A4F) else Color(0xFFD94B41),
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                            )
                        }
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("实时 ", color = palette.muted, fontSize = 12.sp)
                    Text(
                        "${formatCompactChineseTokens(snap.live.perMinute)}/分",
                        color = palette.ink,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                    )
                }
            }

            // Per-agent breakdown chips
            val activeEntries = remember(snap.agentTotals, snap.live.running) {
                val runningSet = snap.live.running.toSet()
                TOKEN_DASHBOARD_AGENTS
                    .map { spec -> Triple(spec, snap.agentTotals[spec.key] ?: 0L, spec.key in runningSet) }
                    .filter { it.second > 0L || it.third }
                    .sortedByDescending { it.second }
            }
            if (activeEntries.isNotEmpty()) {
                HorizontalDivider(Modifier.padding(top = 4.dp), color = palette.divider.copy(alpha = 0.55f))
                FlowRow(
                    modifier = Modifier.fillMaxWidth().padding(top = 2.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    activeEntries.forEach { (spec, amount, live) ->
                        val share = if (targetTotal > 0L && amount > 0L) max(1, ((amount * 100.0) / targetTotal).roundToInt()) else 0
                        Surface(
                            color = if (live) Color(0xFF0F8A4F).copy(alpha = 0.08f) else palette.surfaceAlt,
                            shape = RoundedCornerShape(999.dp),
                            border = if (live) BorderStroke(1.dp, Color(0xFF0F8A4F).copy(alpha = 0.3f)) else null,
                        ) {
                            Row(
                                Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                Box(Modifier.size(7.dp).background(spec.color, CircleShape))
                                Text(spec.shortName, color = palette.ink, fontSize = 11.5.sp)
                                Text(
                                    if (amount > 0L) formatCompactChineseTokens(amount) else "运行中",
                                    color = palette.ink,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                if (share > 0) {
                                    Text("$share%", color = palette.muted, fontSize = 10.5.sp)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TokenQuotasCard(
    quotas: TokenDashboardQuotas,
    palette: KhPalette,
) {
    TokenDashboardCard(palette) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("剩余额度", color = palette.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                Text("外环 5h · 内环周", color = palette.muted, fontSize = 11.sp)
            }
            if (quotas.isEmpty) {
                Text("连接器读取到 Claude、GPT、反重力或 DeepSeek 额度后会显示在这里。", color = palette.muted, fontSize = 12.sp)
            } else {
                val tiles = buildList<@Composable (Modifier) -> Unit> {
                    quotas.claude?.let { c ->
                        add { mod ->
                            val h5 = c.fiveHour?.remainingPercent
                            val d7 = c.sevenDay?.remainingPercent
                            val reset = c.fiveHour?.resetsAt ?: c.sevenDay?.resetsAt
                            val sub = when {
                                h5 != null && d7 != null -> "5h ${h5.roundToInt()}% · 周 ${d7.roundToInt()}%"
                                h5 != null -> "5h 剩余 ${h5.roundToInt()}%"
                                d7 != null -> "周剩余 ${d7.roundToInt()}%"
                                else -> "—"
                            }
                            DualQuotaTile(
                                modifier = mod,
                                title = "Claude",
                                badge = null,
                                dotColor = Color(0xFFD9773A),
                                outer = h5,
                                inner = d7,
                                sub = sub,
                                reset = formatQuotaResetShort(reset),
                                palette = palette,
                            )
                        }
                    }
                    quotas.codex?.let { g ->
                        add { mod ->
                            val h5 = g.fiveHour?.remainingPercent
                            val d7 = g.sevenDay?.remainingPercent
                            val reset = g.fiveHour?.resetsAt ?: g.sevenDay?.resetsAt
                            val sub = when {
                                h5 != null && d7 != null -> "5h ${h5.roundToInt()}% · 周 ${d7.roundToInt()}%"
                                d7 != null -> "每周剩余 ${d7.roundToInt()}%"
                                h5 != null -> "5h 剩余 ${h5.roundToInt()}%"
                                else -> "—"
                            }
                            DualQuotaTile(
                                modifier = mod,
                                title = "GPT",
                                badge = g.plan,
                                dotColor = Color(0xFF2A78D6),
                                outer = h5 ?: d7,
                                inner = if (h5 != null) d7 else null,
                                sub = sub,
                                reset = formatQuotaResetShort(reset),
                                palette = palette,
                            )
                        }
                    }
                    quotas.antigravityGroups.take(2).forEach { ag ->
                        add { mod ->
                            val h5 = ag.remainingPercent
                            val d7 = ag.sevenDayRemainingPercent
                            val sub = when {
                                h5 != null && d7 != null -> "5h ${h5.roundToInt()}% · 周 ${d7.roundToInt()}%"
                                h5 != null -> "5h 剩余 ${h5.roundToInt()}%"
                                d7 != null -> "周剩余 ${d7.roundToInt()}%"
                                else -> ag.label.ifBlank { "模型配额" }
                            }
                            DualQuotaTile(
                                modifier = mod,
                                title = "反重力",
                                badge = ag.label.ifBlank { null },
                                dotColor = Color(0xFF1BAF7A),
                                outer = h5 ?: d7,
                                inner = if (h5 != null) d7 else null,
                                sub = sub,
                                reset = formatQuotaResetShort(ag.resetsAt),
                                palette = palette,
                            )
                        }
                    }
                    quotas.dsh?.takeIf { it.balance != null }?.let { dsh ->
                        add { mod ->
                            DshQuotaTile(modifier = mod, dsh = dsh, palette = palette)
                        }
                    }
                }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    tiles.chunked(2).forEach { row ->
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            row[0](Modifier.weight(1f))
                            if (row.size > 1) row[1](Modifier.weight(1f)) else Spacer(Modifier.weight(1f))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DualQuotaTile(
    modifier: Modifier,
    title: String,
    badge: String?,
    dotColor: Color,
    outer: Double?,
    inner: Double?,
    sub: String,
    reset: String,
    palette: KhPalette,
) {
    val sweepAnim = remember { Animatable(0f) }
    LaunchedEffect(outer, inner) {
        sweepAnim.snapTo(0f)
        sweepAnim.animateTo(1f, tween(700, easing = FastOutSlowInEasing))
    }
    Surface(
        modifier = modifier,
        color = palette.surfaceAlt,
        shape = RoundedCornerShape(12.dp),
    ) {
        Column(
            Modifier.fillMaxWidth().padding(10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    Box(Modifier.size(7.dp).background(dotColor, CircleShape))
                    Text(title, color = palette.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                }
                if (!badge.isNullOrBlank()) {
                    Surface(color = palette.surface, shape = RoundedCornerShape(6.dp)) {
                        Text(
                            badge,
                            Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                            color = palette.muted,
                            fontSize = 10.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
            val primary = outer ?: inner
            Box(Modifier.size(64.dp), contentAlignment = Alignment.Center) {
                Canvas(Modifier.fillMaxSize()) {
                    val outerStroke = 5.dp.toPx()
                    val innerStroke = 4.dp.toPx()
                    val trackColor = palette.muted.copy(alpha = 0.16f)
                    val outerSize = Size(size.width - outerStroke, size.height - outerStroke)
                    drawArc(trackColor, -90f, 360f, false, Offset(outerStroke / 2f, outerStroke / 2f), outerSize, style = Stroke(outerStroke))
                    if (outer != null && outer > 0.0) {
                        val sweep = (outer / 100.0 * 360.0 * sweepAnim.value).toFloat().coerceIn(1f, 360f)
                        drawArc(
                            dashboardRingColor(outer, palette.muted),
                            -90f,
                            sweep,
                            false,
                            Offset(outerStroke / 2f, outerStroke / 2f),
                            outerSize,
                            style = Stroke(outerStroke, cap = StrokeCap.Round),
                        )
                    }
                    if (inner != null) {
                        val inset = outerStroke + 4.dp.toPx()
                        val innerSize = Size(size.width - inset * 2, size.height - inset * 2)
                        drawArc(trackColor.copy(alpha = 0.12f), -90f, 360f, false, Offset(inset, inset), innerSize, style = Stroke(innerStroke))
                        if (inner > 0.0) {
                            val sweep = (inner / 100.0 * 360.0 * sweepAnim.value).toFloat().coerceIn(1f, 360f)
                            drawArc(
                                dashboardRingColor(inner, palette.muted),
                                -90f,
                                sweep,
                                false,
                                Offset(inset, inset),
                                innerSize,
                                style = Stroke(innerStroke, cap = StrokeCap.Round),
                            )
                        }
                    }
                }
                Text(
                    primary?.let { "${it.roundToInt()}%" } ?: "—",
                    color = palette.ink,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                    style = MaterialTheme.typography.labelLarge.copy(fontFeatureSettings = "tnum"),
                )
            }
            Text(sub, color = palette.ink, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(reset, color = palette.muted, fontSize = 10.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun DshQuotaTile(
    modifier: Modifier,
    dsh: TokenDashboardDshQuota,
    palette: KhPalette,
) {
    val balance = dsh.balance ?: 0.0
    val symbol = if (dsh.currency == "USD") "$" else "¥"
    val isLow = balance < 10.0
    Surface(
        modifier = modifier,
        color = palette.surfaceAlt,
        shape = RoundedCornerShape(12.dp),
    ) {
        Column(
            Modifier.fillMaxWidth().padding(10.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                Box(Modifier.size(7.dp).background(Color(0xFF6250D6), CircleShape))
                Text("DeepSeek", color = palette.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
            Spacer(Modifier.height(4.dp))
            Text(
                String.format(Locale.US, "%s%.2f", symbol, balance),
                color = palette.ink,
                fontFamily = FontFamily.Serif,
                fontSize = 24.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
            )
            Text(
                dsh.today?.let { String.format(Locale.US, "今日消耗 %s%.2f", symbol, it) } ?: "按量计费",
                color = palette.muted,
                fontSize = 11.sp,
                maxLines = 1,
            )
            Surface(
                color = if (isLow) Color(0xFFD94B41).copy(alpha = 0.12f) else Color(0xFF6250D6).copy(alpha = 0.12f),
                shape = RoundedCornerShape(999.dp),
            ) {
                Text(
                    if (isLow) "余额偏低" else "余额充足",
                    Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                    color = if (isLow) Color(0xFFC83C32) else Color(0xFF5A47CC),
                    fontSize = 10.5.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
    }
}

private fun presentAgentsOf(snap: TokenDashboardSnapshot): List<TokenDashboardAgentSpec> {
    val found = TOKEN_DASHBOARD_AGENTS.filter { spec ->
        spec.key in snap.agents || snap.series.any { (it.values[spec.key] ?: 0L) > 0L }
    }
    return found.ifEmpty { TOKEN_DASHBOARD_AGENTS.take(2) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TokenRiverCard(
    snap: TokenDashboardSnapshot,
    range: TokenDashboardRange,
    hiddenAgents: Set<String>,
    onToggleAgent: (String) -> Unit,
    palette: KhPalette,
) {
    val present = remember(snap) { presentAgentsOf(snap) }
    val drawAgents = remember(present, hiddenAgents) {
        present.filter { it.key !in hiddenAgents }.ifEmpty { present }
    }
    val series = snap.series
    val n = max(1, series.size)
    val lim = min(n - 1, snap.nowIndex)
    var selectedIdx by remember(snap.range, series.size) { mutableIntStateOf(-1) }

    TokenDashboardCard(palette) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(range.riverTitle, color = palette.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                Text(
                    if (selectedIdx in series.indices) {
                        val pt = series[selectedIdx]
                        val title = if (range == TokenDashboardRange.TODAY) "${pt.label}时" else pt.label
                        val sum = drawAgents.sumOf { pt.values[it.key] ?: 0L }
                        "$title · ${formatCompactChineseTokens(sum)}"
                    } else {
                        "滑动查看各时段"
                    },
                    color = palette.muted,
                    fontSize = 11.5.sp,
                )
            }

            // Interactive filter chips
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                present.forEach { spec ->
                    val off = spec.key in hiddenAgents
                    Row(
                        Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(if (off) Color.Transparent else palette.surfaceAlt)
                            .clickable { onToggleAgent(spec.key) }
                            .padding(horizontal = 8.dp, vertical = 3.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Box(Modifier.size(7.dp).background(spec.color.copy(alpha = if (off) 0.3f else 1f), RoundedCornerShape(2.dp)))
                        Text(
                            spec.shortName,
                            color = palette.ink.copy(alpha = if (off) 0.4f else 1f),
                            fontSize = 11.sp,
                            textDecoration = if (off) TextDecoration.LineThrough else TextDecoration.None,
                        )
                    }
                }
            }

            // Selected scrub readout detail pill
            if (selectedIdx in series.indices) {
                val pt = series[selectedIdx]
                val parts = drawAgents.mapNotNull { spec ->
                    val v = pt.values[spec.key] ?: 0L
                    if (v > 0L) spec to v else null
                }
                Surface(color = palette.surfaceAlt, shape = RoundedCornerShape(10.dp)) {
                    FlowRow(
                        Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        if (parts.isEmpty()) {
                            Text("该时段无 Token 记录", color = palette.muted, fontSize = 11.5.sp)
                        } else {
                            parts.forEach { (spec, v) ->
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Box(Modifier.size(7.dp).background(spec.color, CircleShape))
                                    Text("${spec.shortName} ${formatCompactChineseTokens(v)}", color = palette.ink, fontSize = 11.5.sp, fontWeight = FontWeight.Medium)
                                }
                            }
                        }
                    }
                }
            }

            val totals = remember(series, drawAgents) {
                series.map { pt -> drawAgents.sumOf { pt.values[it.key] ?: 0L } }
            }
            val maxVal = remember(totals) { max(1L, totals.maxOrNull() ?: 1L) }

            Box(Modifier.fillMaxWidth().height(168.dp)) {
                val padLeftPx = with(LocalDensity.current) { 38.dp.toPx() }
                val padRightPx = with(LocalDensity.current) { 8.dp.toPx() }
                Canvas(
                    Modifier
                        .fillMaxSize()
                        .pointerInput(series.size) {
                            detectTapGestures { offset ->
                                val plotW = max(1f, size.width - padLeftPx - padRightPx)
                                val frac = ((offset.x - padLeftPx) / plotW).coerceIn(0f, 1f)
                                val idx = (frac * max(0, series.size - 1)).roundToInt()
                                selectedIdx = if (selectedIdx == idx) -1 else idx
                            }
                        }
                        .pointerInput(series.size) {
                            detectHorizontalDragGestures(
                                onHorizontalDrag = { change, _ ->
                                    val plotW = max(1f, size.width - padLeftPx - padRightPx)
                                    val frac = ((change.position.x - padLeftPx) / plotW).coerceIn(0f, 1f)
                                    selectedIdx = (frac * max(0, series.size - 1)).roundToInt()
                                },
                            )
                        }
                ) {
                    val padT = 10.dp.toPx()
                    val padB = 8.dp.toPx()
                    val plotW = max(1f, size.width - padLeftPx - padRightPx)
                    val plotH = max(1f, size.height - padT - padB)
                    fun xOf(i: Int) = padLeftPx + if (n <= 1) plotW / 2f else (i.toFloat() / (n - 1)) * plotW
                    fun yOf(v: Long) = padT + plotH - (v.toFloat() / maxVal.toFloat()) * plotH

                    // Gridlines
                    val dash = PathEffect.dashPathEffect(floatArrayOf(6f, 6f))
                    listOf(0f, 0.5f, 1f).forEach { f ->
                        val yy = padT + plotH * (1f - f)
                        drawLine(
                            color = palette.divider.copy(alpha = 0.7f),
                            start = Offset(padLeftPx, yy),
                            end = Offset(size.width - padRightPx, yy),
                            strokeWidth = 1f,
                            pathEffect = if (f == 0f) null else dash,
                        )
                    }

                    if (series.isNotEmpty()) {
                        val base = LongArray(n)
                        val smooth = range == TokenDashboardRange.TODAY || n <= 31
                        val activeDraw = drawAgents.filter { spec -> series.any { (it.values[spec.key] ?: 0L) > 0L } }
                        activeDraw.forEach { spec ->
                            val top = LongArray(n) { i -> base[i] + (series[i].values[spec.key] ?: 0L) }
                            val up = (0..lim).map { i -> Offset(xOf(i), yOf(top[i])) }
                            val dn = (lim downTo 0).map { i -> Offset(xOf(i), yOf(base[i])) }
                            val areaPath = buildSmoothAreaPath(up, dn, smooth)
                            val strokePath = buildSmoothLinePath(up, smooth)
                            drawPath(
                                path = areaPath,
                                brush = Brush.verticalGradient(
                                    colors = listOf(spec.color.copy(alpha = 0.50f), spec.color.copy(alpha = 0.06f)),
                                    startY = padT,
                                    endY = padT + plotH,
                                ),
                            )
                            drawPath(
                                path = strokePath,
                                color = spec.color.copy(alpha = 0.85f),
                                style = Stroke(width = 1.8.dp.toPx(), cap = StrokeCap.Round),
                            )
                            for (i in 0 until n) base[i] = top[i]
                        }

                        // Pulsing current-hour marker in today mode
                        if (range == TokenDashboardRange.TODAY && lim in series.indices && activeDraw.isNotEmpty()) {
                            val dom = activeDraw.maxByOrNull { series[lim].values[it.key] ?: 0L } ?: activeDraw.first()
                            val pt = Offset(xOf(lim), yOf(base[lim]))
                            drawCircle(dom.color.copy(alpha = 0.22f), 7.dp.toPx(), pt)
                            drawCircle(dom.color, 3.6.dp.toPx(), pt)
                        }

                        // Touch scrub vertical guide
                        if (selectedIdx in series.indices) {
                            val sx = xOf(selectedIdx)
                            drawLine(
                                color = palette.ink.copy(alpha = 0.4f),
                                start = Offset(sx, padT),
                                end = Offset(sx, padT + plotH),
                                strokeWidth = 1.5f,
                                pathEffect = dash,
                            )
                            drawCircle(palette.ink, 4.dp.toPx(), Offset(sx, yOf(totals[selectedIdx])))
                        }
                    }
                }

                // Y-axis tick labels overlaid cleanly on the left
                Column(
                    Modifier.width(34.dp).height(168.dp).padding(top = 4.dp, bottom = 2.dp),
                    verticalArrangement = Arrangement.SpaceBetween,
                    horizontalAlignment = Alignment.End,
                ) {
                    Text(formatCompactChineseTokens(maxVal), color = palette.muted, fontSize = 9.5.sp, maxLines = 1)
                    Text(formatCompactChineseTokens(maxVal / 2L), color = palette.muted, fontSize = 9.5.sp, maxLines = 1)
                    Text("0", color = palette.muted, fontSize = 9.5.sp)
                }
            }

            // X-axis labels
            if (series.isNotEmpty()) {
                val step = max(1, series.size / 5)
                Row(Modifier.fillMaxWidth().padding(start = 38.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                    series.forEachIndexed { idx, pt ->
                        if (idx % step == 0 || idx == series.lastIndex) {
                            Text(
                                if (range == TokenDashboardRange.TODAY) "${pt.label}时" else pt.label,
                                color = palette.muted,
                                fontSize = 10.sp,
                            )
                        }
                    }
                }
            }
        }
    }
}

private fun buildSmoothLinePath(pts: List<Offset>, smooth: Boolean): Path {
    val path = Path()
    if (pts.isEmpty()) return path
    path.moveTo(pts[0].x, pts[0].y)
    if (pts.size == 1) return path
    if (!smooth || pts.size == 2) {
        for (i in 1 until pts.size) path.lineTo(pts[i].x, pts[i].y)
        return path
    }
    val n = pts.size
    val dx = FloatArray(n - 1) { i -> max(1f, pts[i + 1].x - pts[i].x) }
    val m = FloatArray(n - 1) { i -> (pts[i + 1].y - pts[i].y) / dx[i] }
    val t = FloatArray(n)
    t[0] = m[0]
    t[n - 1] = m[n - 2]
    for (i in 1 until n - 1) t[i] = if (m[i - 1] * m[i] <= 0f) 0f else (m[i - 1] + m[i]) / 2f
    for (i in 0 until n - 1) {
        if (abs(m[i]) < 1e-6f) {
            t[i] = 0f; t[i + 1] = 0f; continue
        }
        val a = t[i] / m[i]
        val b = t[i + 1] / m[i]
        val s = a * a + b * b
        if (s > 9f) {
            val k = 3f / sqrt(s)
            t[i] = k * a * m[i]
            t[i + 1] = k * b * m[i]
        }
    }
    for (i in 0 until n - 1) {
        val h = dx[i] / 3f
        path.cubicTo(
            pts[i].x + h, pts[i].y + t[i] * h,
            pts[i + 1].x - h, pts[i + 1].y - t[i + 1] * h,
            pts[i + 1].x, pts[i + 1].y,
        )
    }
    return path
}

private fun buildSmoothAreaPath(up: List<Offset>, dn: List<Offset>, smooth: Boolean): Path {
    val path = buildSmoothLinePath(up, smooth)
    if (dn.isEmpty()) return path
    path.lineTo(dn[0].x, dn[0].y)
    if (!smooth || dn.size <= 2) {
        for (i in 1 until dn.size) path.lineTo(dn[i].x, dn[i].y)
    } else {
        // Connect reversed lower curve smoothly
        val rev = dn.reversed()
        val n = rev.size
        val dx = FloatArray(n - 1) { i -> max(1f, rev[i + 1].x - rev[i].x) }
        val m = FloatArray(n - 1) { i -> (rev[i + 1].y - rev[i].y) / dx[i] }
        val t = FloatArray(n)
        t[0] = m[0]; t[n - 1] = m[n - 2]
        for (i in 1 until n - 1) t[i] = if (m[i - 1] * m[i] <= 0f) 0f else (m[i - 1] + m[i]) / 2f
        for (i in 0 until n - 1) {
            if (abs(m[i]) < 1e-6f) { t[i] = 0f; t[i + 1] = 0f; continue }
            val a = t[i] / m[i]; val b = t[i + 1] / m[i]; val s = a * a + b * b
            if (s > 9f) { val k = 3f / sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i] }
        }
        for (i in n - 2 downTo 0) {
            val h = dx[i] / 3f
            path.cubicTo(
                rev[i + 1].x - h, rev[i + 1].y - t[i + 1] * h,
                rev[i].x + h, rev[i].y + t[i] * h,
                rev[i].x, rev[i].y,
            )
        }
    }
    path.close()
    return path
}

@Composable
private fun TokenCompositionCard(
    agg: TokenDashboardAgg,
    palette: KhPalette,
) {
    val buckets = remember(agg) { computeCompositionBuckets(agg) }
    val total = buckets.sumOf { it.value }
    TokenDashboardCard(palette) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("Token 构成", color = palette.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                if (total > 0L) Text("共 ${formatCompactChineseTokens(total)}", color = palette.muted, fontSize = 11.5.sp)
            }
            Row(
                Modifier.fillMaxWidth().height(12.dp).clip(RoundedCornerShape(6.dp)).background(palette.surfaceAlt),
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                buckets.filter { it.value > 0L }.forEach { b ->
                    Box(
                        Modifier
                            .weight(max(0.01f, b.fraction))
                            .height(12.dp)
                            .clip(RoundedCornerShape(3.dp))
                            .background(b.color),
                    )
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                buckets.chunked(2).forEach { pair ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        pair.forEach { b ->
                            Row(
                                Modifier.weight(1f),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Box(Modifier.size(8.dp).background(b.color, RoundedCornerShape(2.dp)))
                                Text(b.name, color = palette.muted, fontSize = 12.sp)
                                Text(b.percentText, color = palette.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                Text(formatCompactChineseTokens(b.value), color = palette.muted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TokenProjectsCard(
    projects: List<TokenDashboardProject>,
    otherProjects: Long,
    palette: KhPalette,
) {
    val rows = remember(projects, otherProjects) {
        buildList {
            addAll(projects.take(6))
            if (otherProjects > 0L) add(TokenDashboardProject("其他项目", otherProjects, ""))
        }
    }
    val maxVal = remember(rows) { max(1L, rows.maxOfOrNull { it.total } ?: 1L) }
    TokenDashboardCard(palette) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("花在哪个项目", color = palette.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            if (rows.isEmpty()) {
                Text("该时段暂无项目记录。", color = palette.muted, fontSize = 12.sp)
            } else {
                rows.forEach { item ->
                    val color = TOKEN_DASHBOARD_AGENT_MAP[item.agent]?.color ?: palette.muted.copy(alpha = 0.65f)
                    RankedProgressRow(
                        label = item.name,
                        valueText = formatCompactChineseTokens(item.total),
                        fraction = (item.total.toDouble() / maxVal).toFloat().coerceIn(0.02f, 1f),
                        color = color,
                        palette = palette,
                    )
                }
            }
        }
    }
}

@Composable
private fun TokenModelsCard(
    models: List<TokenDashboardModel>,
    palette: KhPalette,
) {
    val rows = remember(models) { models.take(6) }
    val maxVal = remember(rows) { max(1L, rows.maxOfOrNull { it.agg.total } ?: 1L) }
    TokenDashboardCard(palette) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("按模型", color = palette.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            if (rows.isEmpty()) {
                Text("该时段暂无模型记录。", color = palette.muted, fontSize = 12.sp)
            } else {
                rows.forEach { item ->
                    RankedProgressRow(
                        label = item.model,
                        valueText = formatCompactChineseTokens(item.agg.total),
                        fraction = (item.agg.total.toDouble() / maxVal).toFloat().coerceIn(0.02f, 1f),
                        color = dashboardModelColor(item.model),
                        palette = palette,
                    )
                }
            }
        }
    }
}

@Composable
private fun RankedProgressRow(
    label: String,
    valueText: String,
    fraction: Float,
    color: Color,
    palette: KhPalette,
) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text(label, Modifier.weight(1f), color = palette.ink, fontSize = 12.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.width(8.dp))
            Text(
                valueText,
                color = palette.muted,
                fontSize = 12.sp,
                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
            )
        }
        Box(Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)).background(palette.surfaceAlt)) {
            Box(Modifier.fillMaxWidth(fraction).height(6.dp).clip(RoundedCornerShape(3.dp)).background(color))
        }
    }
}

@Composable
private fun TokenHeatmapCard(
    heat: List<Long>,
    palette: KhPalette,
) {
    val cuts = remember(heat) { computeHeatCuts(heat) }
    val stats = remember(heat) { computeHeatStats(heat) }
    val ramp = remember(palette) {
        listOf(
            palette.surfaceAlt,
            Color(0xFFF4D9C0),
            Color(0xFFECA978),
            Color(0xFFD9773A),
            Color(0xFF8C3B15),
        )
    }
    var selectedDayIdx by remember(heat.size) { mutableIntStateOf(-1) }
    val scroll = rememberScrollState()
    LaunchedEffect(heat.size) {
        // Scroll to the rightmost (most recent) week by default
        scroll.scrollTo(scroll.maxValue)
    }

    val cellDp = 11.dp
    val gapDp = 2.5.dp
    val stepDp = cellDp + gapDp
    val cols = max(1, ceil(heat.size / 7.0).toInt())
    val totalWidthDp = stepDp * cols + 4.dp
    val totalHeightDp = stepDp * 7 + 4.dp
    val stepPx = with(LocalDensity.current) { stepDp.toPx() }

    val selectedLabel = remember(selectedDayIdx, heat) {
        if (selectedDayIdx !in heat.indices) null else {
            val cal = Calendar.getInstance()
            cal.add(Calendar.DAY_OF_YEAR, -(heat.size - 1 - selectedDayIdx))
            val ds = String.format(
                Locale.US,
                "%d-%02d-%02d",
                cal.get(Calendar.YEAR),
                cal.get(Calendar.MONTH) + 1,
                cal.get(Calendar.DAY_OF_MONTH),
            )
            val v = heat[selectedDayIdx]
            "$ds · ${if (v > 0L) formatCompactChineseTokens(v) + " Token" else "无记录"}"
        }
    }

    TokenDashboardCard(palette) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("过去一年", color = palette.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                Text(
                    selectedLabel ?: "点按任意一天查看",
                    color = palette.muted,
                    fontSize = 11.5.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            Box(Modifier.fillMaxWidth().horizontalScroll(scroll)) {
                Canvas(
                    Modifier
                        .width(totalWidthDp)
                        .height(totalHeightDp)
                        .pointerInput(heat.size) {
                            detectTapGestures { offset ->
                                val col = (offset.x / stepPx).toInt().coerceIn(0, cols - 1)
                                val row = (offset.y / stepPx).toInt().coerceIn(0, 6)
                                val idx = col * 7 + row
                                if (idx in heat.indices) selectedDayIdx = idx
                            }
                        }
                ) {
                    val cellPx = cellDp.toPx()
                    val rad = CornerRadius(2.5.dp.toPx(), 2.5.dp.toPx())
                    heat.forEachIndexed { i, v ->
                        val col = i / 7
                        val row = i % 7
                        val x = col * stepPx
                        val y = row * stepPx
                        val level = computeHeatLevel(v, cuts)
                        drawRoundRect(
                            color = ramp[level],
                            topLeft = Offset(x, y),
                            size = Size(cellPx, cellPx),
                            cornerRadius = rad,
                        )
                        if (i == selectedDayIdx) {
                            drawRoundRect(
                                color = palette.ink,
                                topLeft = Offset(x, y),
                                size = Size(cellPx, cellPx),
                                cornerRadius = rad,
                                style = Stroke(width = 1.5.dp.toPx()),
                            )
                        }
                    }
                }
            }

            // 4 summary stat tiles
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf(
                    "连续活跃" to "${stats.streak} 天",
                    "活跃天数" to "${stats.activeDays} 天",
                    "最忙一天" to formatCompactChineseTokens(stats.bestDay),
                    "活跃日均" to formatCompactChineseTokens(stats.activeAverage),
                ).forEach { (k, v) ->
                    Surface(Modifier.weight(1f), color = palette.surfaceAlt, shape = RoundedCornerShape(10.dp)) {
                        Column(Modifier.padding(horizontal = 8.dp, vertical = 7.dp)) {
                            Text(
                                v,
                                color = palette.ink,
                                fontFamily = FontFamily.Serif,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(k, color = palette.muted, fontSize = 10.sp, maxLines = 1)
                        }
                    }
                }
            }
        }
    }
}
