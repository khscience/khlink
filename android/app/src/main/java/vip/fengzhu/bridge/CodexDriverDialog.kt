package vip.fengzhu.bridge

import android.net.Uri
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject

@Composable
internal fun CodexDriverDialog(repository: BridgeRepository, thread: ThreadSummary, close: () -> Unit) {
    val choices = listOf("auto" to "跟随电脑设置", "background" to "后台运行", "foreground" to "使用 Codex 桌面窗口")
    var selected by remember { mutableStateOf("") }
    var effective by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    suspend fun sync(mode: String? = null): Boolean {
        val route = "/workbench/threads/${Uri.encode(thread.id)}/settings"
        return try {
            val raw = if (mode == null) {
                repository.mobileWorkbench(thread.connectorId, "GET", "$route?driver=1", JSONObject())
            } else {
                repository.mobileWorkbench(thread.connectorId, "POST", route, JSONObject().put("driverMode", mode))
            }
            val result = JSONObject(raw).getJSONObject("value")
            val stored = result.optString("driverMode")
            val resolved = result.optString("effectiveDriverMode")
            check(choices.any { it.first == stored } && resolved in setOf("foreground", "background")) {
                "请更新电脑端 khLink 后再设置运行方式。"
            }
            check(mode == null || mode == stored) { "电脑尚未确认此次切换，请重新打开查看。" }
            selected = stored
            effective = resolved
            true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            error = failure.localizedMessage ?: "暂时无法读取电脑设置"
            false
        }
    }

    LaunchedEffect(thread.connectorId, thread.id) { sync() }
    AlertDialog(
        onDismissRequest = { if (!saving) close() },
        title = { Text("Codex 运行方式") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (selected.isEmpty() && error.isEmpty()) Text("正在读取电脑设置…")
                if (selected.isNotEmpty()) {
                    Text("当前对话使用" + if (effective == "background") "后台运行。" else "桌面窗口。")
                    Column(Modifier.selectableGroup()) {
                        choices.forEach { (mode, label) ->
                            Row(Modifier.fillMaxWidth().selectable(selected == mode, enabled = !saving,
                                role = Role.RadioButton, onClick = {
                                    if (mode == selected) close() else {
                                        saving = true
                                        error = ""
                                        scope.launch {
                                            try { if (sync(mode)) close() } finally { saving = false }
                                        }
                                    }
                                }).padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                                RadioButton(selected == mode, onClick = null, enabled = !saving)
                                Text(label, Modifier.padding(start = 12.dp))
                            }
                        }
                    }
                }
                if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error)
            }
        },
        confirmButton = { TextButton(onClick = close, enabled = !saving) { Text(if (saving) "正在保存…" else "关闭") } },
    )
}
