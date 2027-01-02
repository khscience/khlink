package vip.fengzhu.bridge

import android.content.Intent
import android.net.Uri
import android.provider.Settings as AndroidSettings
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Autorenew
import androidx.compose.material.icons.filled.Memory
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.DesktopWindows
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Devices
import androidx.compose.material.icons.filled.DoneAll
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Feedback
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.Logout
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.Psychology
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.SystemUpdate
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Button
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

/** Global settings have their own page, with a fixed back button and grouped
 * controls. Thread model/permission settings remain in the thread itself. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AppSettingsScreen(
    account: AccountUiState?, v2: Boolean, scrollState: ScrollState,
    visibleAgents: Set<String>, agentOrder: List<String>, unit: TokenDisplayUnit, unitChanged: (TokenDisplayUnit) -> Unit,
    close: () -> Unit, agentSettings: () -> Unit, devices: () -> Unit, fetchedFiles: () -> Unit,
    update: () -> Unit, password: () -> Unit, markAllRead: () -> Unit, logout: () -> Unit,
    direct: () -> Unit, restoreServer: () -> Unit, piSettings: (() -> Unit)?,
    theme: () -> Unit, legal: () -> Unit, replayGuide: () -> Unit = {},
    claudeEnabled: Boolean = false, claudeNotice: () -> Unit = {}, disableClaude: () -> Unit = {},
    lightMode: Boolean = false, lightModeChanged: (Boolean) -> Unit = {},
    showPcLoad: Boolean = false, showPcLoadChanged: (Boolean) -> Unit = {},
    hideGroupedThreads: Boolean = false, hideGroupedThreadsChanged: (Boolean) -> Unit = {},
    claudeStatusline: ClaudeStatuslineState? = null, claudeStatuslineChanged: (Boolean) -> Unit = {},
    autoDownloadUpdates: Boolean = true, autoDownloadUpdatesChanged: (Boolean) -> Unit = {},
    computerScreen: ComputerScreenState? = null, computerOnline: Boolean = false, computerKeepAwakeChanged: (Boolean) -> Unit = {},
    tokenDashboard: () -> Unit = {}, appDrivers: () -> Unit = {},
    skyListen: Boolean = false, skyListenChanged: ((Boolean) -> Unit)? = null,
    preferFreefall: Boolean = false, changeFreefall: ((Boolean) -> Unit)? = null,
    skyCapture: Boolean = false, skyCaptureChanged: (Boolean) -> Unit = {},
) {
    val context = LocalContext.current
    var membershipDetails by rememberSaveable { mutableStateOf(false) }
    var feedbackOpen by rememberSaveable { mutableStateOf(false) }
    val directMode = account?.effectiveSource == "direct"
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    fun restricted() = android.os.Build.VERSION.SDK_INT >= 28 &&
        context.getSystemService(android.app.ActivityManager::class.java)?.isBackgroundRestricted == true
    fun optimized() = context.getSystemService(android.os.PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == false
    var alerts by remember { mutableStateOf(context.eventAlerts()) }
    var backgroundRestricted by remember { mutableStateOf(restricted()) }
    var batteryOptimized by remember { mutableStateOf(optimized()) }
    androidx.compose.runtime.DisposableEffect(lifecycle) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) {
                alerts = context.eventAlerts()
                backgroundRestricted = restricted()
                batteryOptimized = optimized()
            }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    Dialog(close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surfaceContainerLow) {
            Scaffold(topBar = {
                TopAppBar(title = { Column {
                    Text("设置", fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.titleLarge)
                    Text("账户、偏好与支持", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                } }, colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow), navigationIcon = {
                    IconButton(close) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回首页") }
                })
            }, containerColor = MaterialTheme.colorScheme.surfaceContainerLow) { padding ->
                Box(Modifier.fillMaxSize().padding(padding)) {
                    Column(Modifier.align(Alignment.TopCenter).widthIn(max = 640.dp).fillMaxSize()
                        .verticalScroll(scrollState).padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(22.dp)) {
                        Surface(color = MaterialTheme.colorScheme.surface, shape = RoundedCornerShape(22.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.35f))) {
                            Column(Modifier.fillMaxWidth().animateContentSize().padding(18.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    UserAvatar(account?.displayName ?: "KH", account?.avatarUrl, 48)
                                    Spacer(Modifier.width(14.dp))
                                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text(account?.displayName ?: if (v2) "正在读取账户" else "自己的服务器", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                                        Text(when {
                                            directMode -> "二维码直连 · 数据不经服务器"; account == null -> "正在同步账户"
                                            account.traffic?.exhausted == true && account.effectiveSource == "free" -> "账户连接 · 本月免费流量已用完"
                                            account.canWrite && account.effectiveSource == "free" -> "账户连接 · 免费额度"
                                            account.canWrite -> "账户连接 · 远程操作可用"; else -> "账户连接 · 当前为只读模式" },
                                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                }
                                // Traffic through the official server this month; direct
                                // links and self-hosted servers are never counted.
                                val traffic = account?.traffic
                                if (v2 && !directMode && traffic != null) TrafficCard(traffic, member = account.effectiveSource != "free")
                                val khlinkMembership = account?.memberships?.firstOrNull { it.product == "kh_link" }
                                if (v2 && !directMode && khlinkMembership != null) {
                                    TextButton({ membershipDetails = !membershipDetails }, Modifier.fillMaxWidth()) {
                                        Text(if (membershipDetails) "收起会员详情" else "查看会员详情", Modifier.weight(1f))
                                        Icon(if (membershipDetails) Icons.Default.ExpandLess else Icons.Default.ExpandMore, null)
                                    }
                                    if (membershipDetails) MembershipLine("khLink VIP", membershipStateLabel(khlinkMembership.state), membershipExpiry(khlinkMembership.expiresAt))
                                }
                            }
                        }
                        SettingsGroup("显示与统计") {
                            SettingsEntry(
                                Icons.Default.BarChart,
                                "全机 Token 用量总览",
                                "查看电脑全部智能体趋势、构成、排行、额度与热力图",
                                tokenDashboard,
                            )
                            SettingsDivider()
                            Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                    SettingsIcon(Icons.Default.BarChart)
                                    Column {
                                        Text("Token 显示单位", fontWeight = FontWeight.Medium)
                                        Text("适用于所有对话的用量统计", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                }
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    listOf(TokenDisplayUnit.TenThousands, TokenDisplayUnit.Millions).forEach { option ->
                                        val chosen = unit == option
                                        Surface(Modifier.weight(1f).heightIn(min = 52.dp).selectable(chosen, role = Role.RadioButton) { unitChanged(option) },
                                            shape = MaterialTheme.shapes.medium,
                                            color = if (chosen) MaterialTheme.colorScheme.primary.copy(alpha = 0.13f) else MaterialTheme.colorScheme.surfaceContainerHigh) {
                                            Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                                RadioButton(chosen, onClick = null)
                                                Column {
                                                    Text(option.label, fontWeight = FontWeight.SemiBold)
                                                    Text(if (option == TokenDisplayUnit.Millions) "百万 tokens" else "一万 tokens", style = MaterialTheme.typography.labelSmall)
                                                }
                                            }
                                        }
                                    }
                                }
                                Text("预览：${formatTokenDisplay(57_937_285, unit)} · 详情保留精确总数", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            SettingsDivider()
                            SettingsSwitch(Icons.Default.Memory, "显示电脑负载",
                                if (showPcLoad) "已开启 · 列表顶部再下拉时显示 CPU、GPU 和内存占用" else "未开启 · 列表顶部再下拉时只显示电脑和额度",
                                showPcLoad, showPcLoadChanged)
                            SettingsDivider()
                            SettingsSwitch(Icons.Default.Groups, "隐藏已入群的单独对话",
                                if (hideGroupedThreads) "已开启 · 已加入协作群组的对话不再单独显示在对话列表中" else "未开启 · 已加入协作群组的对话仍同时显示在对话列表中",
                                hideGroupedThreads, hideGroupedThreadsChanged)
                            SettingsDivider()
                            SettingsEntry(Icons.Default.Palette, "主题", KhThemeState.current.name, theme)
                            SettingsDivider()
                            SettingsEntry(Icons.Default.Autorenew, "重新查看新手引导", "主题、智能体、提醒和后台运行", replayGuide)
                            SettingsDivider()
                            SettingsEntry(Icons.Default.Psychology, if (KhThemeState.current.chatLayout) "显示与排序" else "显示的 Agent", visibleHomeAgents(visibleAgents, agentOrder).joinToString(" · ") { homeTabLabel(it, 4) }, agentSettings)
                        }
                        SettingsGroup("连接与账号") {
                            SettingsEntry(Icons.Default.Devices, "应用运行方式", "管理这台电脑上各应用的前台与后台调度", appDrivers)
                            SettingsDivider()
                            SettingsEntry(Icons.Default.Psychology, "Claude 远程控制", if (claudeEnabled) "已开启 · 查看使用提示" else "未开启 · 阅读提示后开启", claudeNotice)
                            if (claudeEnabled) TextButton(disableClaude, Modifier.padding(horizontal = 12.dp)) { Text("关闭 Claude 远程控制") }
                            // Only offered by connectors that have the option.
                            if (claudeStatusline != null) {
                                SettingsDivider()
                                SettingsSwitch(Icons.Default.Speed, "终端 Claude Code 实时额度", claudeStatuslineSummary(claudeStatusline),
                                    claudeStatusline.enabled, claudeStatuslineChanged)
                            }
                            SettingsDivider()
                            SettingsEntry(Icons.Default.Devices, "已绑定设备", "管理当前电脑与手机", devices)
                            SettingsDivider()
                            SettingsEntry(Icons.Default.QrCodeScanner, "二维码直连", "扫描电脑连接码，不经过业务服务器", direct)
                            if (directMode) { SettingsDivider(); SettingsEntry(Icons.Default.Autorenew, "返回账户连接", "恢复之前保存的账户会话", restoreServer) }
                            if (v2 && !directMode) {
                                SettingsDivider()
                                SettingsEntry(Icons.Default.Autorenew, "流量说明", "查看官方服务器的流量规则") {
                                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(PairingErrorMessage.MEMBERSHIP_URL)))
                                }
                            }
                            if (!v2) { SettingsDivider(); SettingsEntry(Icons.Default.Build, "服务器密码", "修改登录这台服务器的密码", password) }
                        }
                        SettingsGroup("电脑屏幕") {
                            if (!directMode) RemoteEntrySettings(preferFreefall, changeFreefall, skyListen, skyListenChanged)
                            SettingsSwitch(Icons.Default.Videocam, "允许录屏 Skydive 画面", SKY_CAPTURE_SUMMARY,
                                skyCapture, skyCaptureChanged)
                            SettingsDivider()
                            SettingsSwitch(Icons.Default.Devices, "保持电脑屏幕唤醒", computerScreenSettingText(computerScreen, computerOnline),
                                computerScreen?.keepAwake == true, computerKeepAwakeChanged,
                                enabled = computerOnline && computerScreen?.supported == true)
                        }
                        SettingsGroup("任务与文件") {
                            SettingsEntry(Icons.Default.NotificationsActive, "任务通知", when (alerts) {
                                EventAlerts.APP_DISABLED -> "应用通知已关闭，点此开启"
                                EventAlerts.CHANNEL_DISABLED -> "「任务与审批」通知已关闭，点此开启"
                                EventAlerts.SILENT -> "系统已设为静默，点此调整提醒方式"
                                EventAlerts.ENABLED -> "已开启 · 任务完成、提问和审批"
                            }) { runCatching { context.startActivity(context.eventSettingsIntent(alerts)) } }
                            SettingsDivider()
                            SettingsEntry(Icons.Default.Autorenew, "后台收消息", when {
                                showPowerGuide && !batteryOptimized -> POWER_GUIDE
                                backgroundRestricted -> "系统限制了后台运行，请在耗电管理中允许后台行为"
                                batteryOptimized -> "电池优化可能延迟提醒，点此检查后台运行权限"
                                else -> "已免电池优化 · 若仍有延迟，请检查自启动和后台行为"
                            }) {
                                val app = Uri.parse("package:${context.packageName}")
                                val details = Intent(AndroidSettings.ACTION_APPLICATION_DETAILS_SETTINGS, app)
                                runCatching {
                                    @Suppress("BatteryLife")
                                    context.startActivity(if (batteryOptimized && !backgroundRestricted)
                                        Intent(AndroidSettings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, app) else details)
                                }.onFailure { runCatching { context.startActivity(details) } }
                            }
                            SettingsDivider()
                            SettingsSwitch(Icons.Default.Speed, "轻量模式",
                                if (lightMode) "已开启 · 命令、工具输出和截图留在电脑上，点开时再取回" else "未开启 · 执行过程连同截图全部同步",
                                lightMode, lightModeChanged)
                            SettingsDivider()
                            SettingsEntry(Icons.Default.DoneAll, "全部标记为已读", "清除当前任务的未读标记", markAllRead)
                            SettingsDivider()
                            SettingsEntry(Icons.Default.Folder, "电脑取回的文件", "查看、保存或删除手机上的取回文件", fetchedFiles)
                            if (piSettings != null) { SettingsDivider(); SettingsEntry(Icons.Default.Settings, "Pi 设置", "中转服务商、接口地址与模型", piSettings) }
                        }
                        SettingsGroup("关于与支持") {
                            SettingsEntry(Icons.Default.Feedback, "问题反馈", "提交问题或建议，可附上图片") { feedbackOpen = true }
                            SettingsDivider()
                            SettingsEntry(Icons.Default.SystemUpdate, "检查更新", "当前版本 ${BuildConfig.VERSION_NAME}", update)
                            SettingsDivider()
                            SettingsSwitch(Icons.Default.Autorenew, "后台下载更新",
                                if (autoDownloadUpdates) "已开启 · 收到新版本后静默后台下载，不弹下载界面，下好后再提醒你安装" else "未开启 · 发现新版本时只提醒，打开后再下载",
                                autoDownloadUpdates, autoDownloadUpdatesChanged)
                            SettingsDivider()
                            SettingsEntry(Icons.Default.Settings, "隐私、协议与支持", "协议、数据权利与连接帮助", legal)
                        }
                        TextButton(logout, Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                            Icon(Icons.Default.Logout, null, tint = MaterialTheme.colorScheme.error)
                            Spacer(Modifier.width(8.dp))
                            Text("退出登录", color = MaterialTheme.colorScheme.error)
                        }
                        Spacer(Modifier.height(8.dp))
                    }
                }
            }
        }
    }
    if (feedbackOpen) FeedbackScreen { feedbackOpen = false }
}

@Composable
private fun SettingsGroup(title: String, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            Box(Modifier.size(width = 3.dp, height = 14.dp).clip(RoundedCornerShape(2.dp)).background(MaterialTheme.colorScheme.primary.copy(alpha = 0.7f)))
            Text(title, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.3f))) { Column(content = content) }
    }
}

@Composable
private fun SettingsDivider() = HorizontalDivider(Modifier.padding(start = 68.dp, end = 14.dp), color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.35f))

@Composable
private fun SettingsIcon(icon: ImageVector) {
    Box(Modifier.size(38.dp).clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.primary.copy(alpha = 0.11f)),
        contentAlignment = Alignment.Center) {
        Icon(icon, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(20.dp))
    }
}

@Composable
private fun SettingsSwitch(icon: ImageVector, title: String, subtitle: String, checked: Boolean, changed: (Boolean) -> Unit, enabled: Boolean = true) {
    Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).clickable(enabled = enabled) { changed(!checked) }.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
        SettingsIcon(icon)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Spacer(Modifier.width(8.dp))
        Switch(checked, onCheckedChange = changed, enabled = enabled)
    }
}

@Composable
internal fun RemoteEntrySettings(preferFreefall: Boolean, changeFreefall: ((Boolean) -> Unit)?,
    skyListen: Boolean, skyListenChanged: ((Boolean) -> Unit)?) {
    if (changeFreefall != null) {
        SettingsSwitch(Icons.Default.DesktopWindows, "默认打开 Freefall",
            "仅对这台电脑生效。也可以长按列表里的远程桌面入口切换。", preferFreefall, changeFreefall)
        SettingsDivider()
    }
    if (skyListenChanged != null) {
        SettingsSwitch(Icons.Default.Mic, "连接时自动开启电脑听音",
            if (preferFreefall) "连接 Freefall 时不会启动 Skydive 听音。切回 Skydive 后恢复原设置。"
            else "仅限已授权的电脑。Skydive 会听音、查看屏幕并消耗额度，断开共享后，已启用开麦助手的电脑会自动停止它。",
            skyListen && !preferFreefall, skyListenChanged, enabled = !preferFreefall)
        SettingsDivider()
    }
}

internal fun computerScreenSettingText(state: ComputerScreenState?, online: Boolean): String = when {
    !online -> "电脑未连接，连接后可以设置"
    state == null -> "等待电脑报告屏幕状态"
    !state.supported -> "当前电脑暂不支持此功能"
    state.wakeError -> "电脑未能应用设置，请检查电脑连接"
    state.locked == null -> "电脑锁屏状态暂不可用，正在重新检测"
    state.keepAwake && state.wakeActive == true -> "已开启 · 防止自动熄屏和休眠，系统仍可锁屏"
    state.keepAwake -> "正在开启，等待电脑确认"
    state.wakeActive == true -> "正在关闭，等待电脑确认"
    else -> "未开启 · 开启后防止电脑自动熄屏和休眠"
}

@Composable
private fun SettingsEntry(icon: ImageVector, title: String, subtitle: String, action: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).clickable(onClick = action).padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
        SettingsIcon(icon)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Spacer(Modifier.width(8.dp))
        Icon(Icons.Default.ChevronRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
    }
}

/** What the terminal quota option does, as the settings row's second line. */
internal fun claudeStatuslineSummary(state: ClaudeStatuslineState): String = when {
    state.error != null -> "无法修改电脑上的 Claude Code 设置：${state.error}"
    state.enabled && state.chained -> "已开启 · 终端里每聊一轮就更新额度，原来的状态栏照常显示"
    state.enabled -> "已开启 · 终端里每聊一轮就更新额度"
    else -> "未开启 · 只对终端里的 Claude Code 生效；桌面端约 15 分钟更新一次"
}

/** This month's traffic through the official server, and what happens at the limit. */
@Composable
private fun TrafficCard(traffic: TrafficUsage, member: Boolean) {
    // The quota month is a Beijing-time calendar month: format the reset in
    // that zone, or a phone set to UTC shows the 30th instead of the 1st.
    val resets = java.text.SimpleDateFormat("M 月 d 日", java.util.Locale.CHINA)
        .apply { timeZone = java.util.TimeZone.getTimeZone("Asia/Shanghai") }.format(java.util.Date(traffic.resetsAt))
    Column(Modifier.fillMaxWidth().padding(top = 14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("本月流量", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
            Text(if (member || !traffic.free) "已用 ${formatTraffic(traffic.usedBytes)}" else "${formatTraffic(traffic.usedBytes)} / ${formatTraffic(traffic.limitBytes)}",
                style = MaterialTheme.typography.bodyMedium,
                color = if (!member && traffic.exhausted) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
        }
        if (!member && traffic.free) LinearProgressIndicator(progress = { traffic.fraction }, Modifier.fillMaxWidth(),
            color = if (traffic.exhausted || traffic.fraction >= 0.8f) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
        Text(trafficExplanation(traffic, member, resets), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

internal fun trafficExplanation(traffic: TrafficUsage, hasUnlimitedAccess: Boolean, resets: String): String = when {
    hasUnlimitedAccess -> "只统计经官方服务器的数据，直连和自建服务器不计。"
    traffic.exhausted -> "本月免费流量已用完，远程操作已暂停，$resets 恢复。直连和自建服务器不受影响。"
    else -> "官方服务器每月免费 ${formatTraffic(traffic.limitBytes)}，$resets 重新计算；直连和自建服务器不计流量。"
}

internal const val SKY_CAPTURE_SUMMARY =
    "默认关闭。打开后，手机录屏、截图和投屏能拍到共享的电脑屏幕，录完建议关掉。"
