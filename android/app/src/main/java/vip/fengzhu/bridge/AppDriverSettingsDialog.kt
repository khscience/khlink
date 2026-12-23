package vip.fengzhu.bridge

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

private data class AppDriverRow(
    val id: String, val name: String, val mode: String, val detail: String,
    val foreground: Boolean, val background: Boolean,
)

@Composable
internal fun AppDriverSettingsDialog(repository: BridgeRepository, computer: String?, computerName: String?,
    online: Boolean, claudeEnabled: Boolean, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    var rows by remember { mutableStateOf(emptyList<AppDriverRow>()) }
    var saving by remember { mutableStateOf(false) }
    var generation by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf("") }
    suspend fun sync(app: String? = null, mode: String = "") {
        val ticket = ++generation
        try {
            val body = JSONObject()
            if (app != null) body.put("backend", app).put("mode", mode)
            val result = repository.mobileWorkbench(computer, if (app == null) "GET" else "POST", "/workbench/driver-settings", body)
            val data = JSONObject(result).getJSONObject("value").getJSONArray("apps")
            val fresh = List(data.length()) { index ->
                val r = data.getJSONObject(index)
                AppDriverRow(r.getString("id"), r.getString("name"), r.getString("preferred"), r.optString("detail"),
                    r.getBoolean("foreground"), r.getBoolean("background"))
            }
            if (generation == ticket) { rows = fresh; error = "" }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            if (generation == ticket) {
                val message = failure.localizedMessage.orEmpty()
                error = if ("仅支持在桌面端" in message || "404" in message) "请更新这台电脑的 khLink 连接器。" else message.ifBlank { "无法读取电脑设置" }
            }
        }
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(computer, online, claudeEnabled, lifecycle) {
        if (online && computer != null) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                if (!saving) sync()
                delay(8000)
            }
        }
    }
    AlertDialog(onDismissRequest = close, title = { Text("应用运行方式") }, text = {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(computerName?.takeIf(String::isNotBlank) ?: "当前电脑", style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.primary)
            Text("前台通过电脑窗口操作。后台发送时可继续使用桌面。", style = MaterialTheme.typography.bodySmall)
            when {
                computer == null -> Text("请先在设备列表选择一台电脑。")
                !online -> Text("电脑未连接，重新连接后可修改。")
                rows.isEmpty() && error.isEmpty() -> Text("正在读取电脑设置…")
            }
            rows.forEach { row ->
                HorizontalDivider()
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text(row.name, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    if (row.foreground) {
                        listOf("foreground" to "前台", "background" to "后台").forEach { (mode, label) ->
                            FilterChip(selected = row.mode == mode, enabled = online && !saving && (mode == "foreground" || row.background),
                                onClick = { if (mode != row.mode && !saving) {
                                    saving = true
                                    scope.launch { try { sync(row.id, mode) } finally { saving = false } }
                                } }, label = { Text(label) })
                        }
                    } else {
                        Text(if (row.mode == "background") "仅后台" else "仅前台", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                if (row.detail.isNotBlank()) Text(row.detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (!claudeEnabled) Text("在设置中开启 Claude 远程控制后，可管理 Claude Code。", style = MaterialTheme.typography.bodySmall)
            if (online && error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error)
        }
    }, confirmButton = { TextButton(onClick = close) { Text(if (saving) "正在保存…" else "关闭") } })
}
