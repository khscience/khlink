package vip.fengzhu.bridge

import android.content.ClipData
import android.content.ClipboardManager
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/*
 * Running a command block from a reply on the computer
 * (docs/zh-CN/phone-shell-2026-11.md). The computer decides whether this
 * phone may: the switch and the allow list are set on the computer only.
 */

private val SHELL_LANGUAGES = setOf("powershell", "pwsh", "ps1", "ps", "cmd", "bat", "batch", "bash", "sh", "shell", "zsh", "console", "shell-session")

/** Fence languages that get the run button; untagged blocks never do. */
fun isShellLanguage(language: String?): Boolean = language?.trim()?.lowercase() in SHELL_LANGUAGES

/** `console` / `shell-session` blocks show prompts; run only the commands. */
fun shellCommandFromBlock(code: String, language: String?): String {
    val lang = language?.trim()?.lowercase()
    if (lang != "console" && lang != "shell-session") return code.trim()
    val prompt = Regex("^\\s*(PS [^>]*> |PS> |\\$ |> |# )")
    val lines = code.lines()
    val commands = lines.filter { prompt.containsMatchIn(it) }.map { it.replaceFirst(prompt, "") }
    return (if (commands.isEmpty()) lines else commands).joinToString("\n").trim()
}

data class ShellStatus(val enabled: Boolean, val allowed: Boolean, val platform: String, val timeoutSec: Int)

fun parseShellStatus(json: JSONObject): ShellStatus = ShellStatus(
    enabled = json.optBoolean("enabled", false),
    allowed = json.optBoolean("allowed", false),
    platform = json.optString("platform", ""),
    timeoutSec = json.optInt("timeoutSec", 120),
)

data class ShellRunView(
    val runId: String,
    val state: String,
    val output: String,
    val offset: Long,
    val exitCode: Int?,
    val truncated: Boolean,
    val error: String?,
    val cwd: String,
    val shell: String,
    val startedAt: Long,
    val endedAt: Long?,
)

fun parseShellRun(json: JSONObject): ShellRunView = ShellRunView(
    runId = json.optString("runId"),
    state = json.optString("state", "running"),
    output = json.optString("output", ""),
    offset = json.optLong("offset", 0L),
    exitCode = if (json.isNull("exitCode") || !json.has("exitCode")) null else json.optInt("exitCode"),
    truncated = json.optBoolean("truncated", false),
    error = json.optString("error").takeIf { it.isNotBlank() && it != "null" },
    cwd = json.optString("cwd", ""),
    shell = json.optString("shell", ""),
    startedAt = json.optLong("startedAt", 0L),
    endedAt = if (json.isNull("endedAt") || !json.has("endedAt")) null else json.optLong("endedAt"),
)

fun shellStateText(view: ShellRunView): String = when (view.state) {
    "running" -> "运行中"
    "exited" -> if (view.exitCode == 0) "已完成" else "已结束 · 退出码 ${view.exitCode}"
    "timeout" -> "超时已停止"
    "cancelled" -> "已停止"
    "failed" -> view.error ?: "没能启动"
    else -> view.state
}

/** What a code block needs to offer "run on the computer". */
class ShellRunner(
    val threadId: String,
    val cwd: String?,
    val computerName: String,
    val status: suspend () -> ShellStatus,
    val check: suspend (String, String?) -> List<String>,
    val run: suspend (requestId: String, command: String, language: String?, confirmDanger: Boolean) -> ShellRunView,
    val poll: suspend (runId: String, offset: Long) -> ShellRunView,
    val cancel: suspend (runId: String) -> ShellRunView,
)

val LocalShellRunner = staticCompositionLocalOf<ShellRunner?> { null }

private val P: KhPalette get() = KhThemeState.current.palette
private val Ink: Color get() = P.ink
private val Accent: Color get() = P.accent
private val Muted: Color get() = P.muted
private val Danger: Color get() = P.danger

private sealed interface ShellStep {
    data object Checking : ShellStep
    data class Blocked(val message: String) : ShellStep
    data class Confirm(val status: ShellStatus, val dangers: List<String>) : ShellStep
    data class Running(val requestId: String) : ShellStep
    data class Failed(val message: String) : ShellStep
}

/**
 * The whole flow for one tap: check the computer's switch, confirm (twice for
 * risky commands), run, then show output live with a stop button.
 */
@Composable
fun ShellRunDialog(runner: ShellRunner, code: String, language: String?, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val command = remember(code, language) { shellCommandFromBlock(code, language) }
    var step by remember { mutableStateOf<ShellStep>(ShellStep.Checking) }
    var dangerAck by remember { mutableStateOf(false) }
    var view by remember { mutableStateOf<ShellRunView?>(null) }
    var output by remember { mutableStateOf("") }
    var stopping by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        step = try {
            val status = runner.status()
            when {
                !status.enabled -> ShellStep.Blocked("电脑上没有开启「手机命令行」。\n\n在电脑上打开 khLink →「账号」→「手机命令行」开启，并允许这台手机。")
                !status.allowed -> ShellStep.Blocked("这台手机还没有获得授权。\n\n请在电脑上打开 khLink →「账号」→「手机命令行」，在「请求授权的手机」里允许它。")
                else -> ShellStep.Confirm(status, runner.check(command, language))
            }
        } catch (error: Exception) {
            ShellStep.Failed(error.message ?: "电脑端没能处理")
        }
    }

    LaunchedEffect(step) {
        val running = step as? ShellStep.Running ?: return@LaunchedEffect
        try {
            var current = view
            while (current == null || current.state == "running") {
                delay(if (current == null) 0 else 700)
                current = if (current == null) runner.run(running.requestId, command, language, dangerAck)
                else runner.poll(current.runId, current.offset)
                output = (output + current.output).takeLast(200_000)
                view = current
            }
        } catch (error: Exception) {
            step = ShellStep.Failed(error.message ?: "电脑端没能处理")
        }
    }

    val done = view?.state?.let { it != "running" } == true
    AlertDialog(
        onDismissRequest = { if (step !is ShellStep.Running || done) onClose() },
        title = {
            Text(
                when (step) {
                    is ShellStep.Running -> if (done) shellStateText(view!!) else "正在电脑上运行"
                    is ShellStep.Confirm -> "在电脑上运行？"
                    else -> "在电脑上运行"
                },
                fontWeight = FontWeight.SemiBold,
            )
        },
        text = {
            when (val s = step) {
                ShellStep.Checking -> Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                    Spacer(Modifier.width(10.dp))
                    Text("正在询问电脑…")
                }
                is ShellStep.Blocked -> Text(s.message)
                is ShellStep.Failed -> Text(s.message, color = Danger)
                is ShellStep.Confirm -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("电脑：${runner.computerName}", style = MaterialTheme.typography.bodySmall, color = Muted)
                    runner.cwd?.takeIf { it.isNotBlank() }?.let { Text("目录：$it", style = MaterialTheme.typography.bodySmall, color = Muted) }
                    Text(
                        "用 ${if (s.status.platform == "win32") (if (language?.lowercase() in setOf("cmd", "bat", "batch")) "cmd" else "PowerShell") else "zsh"} 运行，最长 ${s.status.timeoutSec / 60} 分钟",
                        style = MaterialTheme.typography.bodySmall, color = Muted,
                    )
                    if (s.status.platform == "win32" && language?.lowercase() in setOf("bash", "sh", "zsh")) {
                        Text("这是 ${language} 命令，电脑上会用 PowerShell 运行，可能不兼容。", style = MaterialTheme.typography.bodySmall, color = Danger)
                    }
                    Box(
                        Modifier.fillMaxWidth().heightIn(max = 220.dp).background(P.codeBlock, RoundedCornerShape(6.dp))
                            .verticalScroll(rememberScrollState()).padding(8.dp),
                    ) { Text(command, fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = Ink) }
                    if (s.dangers.isNotEmpty()) {
                        Text("高风险：${s.dangers.joinToString("、")}", color = Danger, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodySmall)
                        Row(Modifier.clickable { dangerAck = !dangerAck }, verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(dangerAck, { dangerAck = it })
                            Text("我看过这条命令，确定要运行", style = MaterialTheme.typography.bodySmall)
                        }
                    } else {
                        Text("请确认这正是你想在电脑上运行的命令。", style = MaterialTheme.typography.bodySmall, color = Muted)
                    }
                }
                is ShellStep.Running -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (view?.truncated == true) Text("输出较长，只保留了最后一部分", style = MaterialTheme.typography.labelSmall, color = Muted)
                    Box(
                        Modifier.fillMaxWidth().heightIn(min = 80.dp, max = 360.dp).background(Color(0xFF1E1E1E), RoundedCornerShape(6.dp))
                            .verticalScroll(rememberScrollState(), reverseScrolling = true).horizontalScroll(rememberScrollState()).padding(8.dp),
                    ) {
                        SelectionContainer {
                            Text(output.ifEmpty { if (done) "（没有输出）" else "等待输出…" }, fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = Color(0xFFE6E6E6), softWrap = false)
                        }
                    }
                    if (!done) Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
                        Spacer(Modifier.width(8.dp))
                        Text(if (stopping) "正在停止…" else "运行中", style = MaterialTheme.typography.labelSmall, color = Muted)
                    }
                }
            }
        },
        confirmButton = {
            when (val s = step) {
                is ShellStep.Confirm -> TextButton(
                    onClick = { step = ShellStep.Running(java.util.UUID.randomUUID().toString()) },
                    enabled = s.dangers.isEmpty() || dangerAck,
                ) { Text("运行", color = if (s.dangers.isEmpty()) Accent else Danger, fontWeight = FontWeight.SemiBold) }
                is ShellStep.Running -> if (!done) TextButton(
                    onClick = {
                        val runId = view?.runId ?: return@TextButton
                        stopping = true
                        scope.launch { runCatching { runner.cancel(runId) } }
                    },
                    enabled = view != null && !stopping,
                ) { Text("停止", color = Danger) } else TextButton(onClick = {
                    val clipboard = context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    clipboard?.setPrimaryClip(ClipData.newPlainText("khLink 命令输出", output))
                    Toast.makeText(context, "已复制输出", Toast.LENGTH_SHORT).show()
                }) { Text("复制输出") }
                else -> TextButton(onClick = onClose) { Text("知道了") }
            }
        },
        dismissButton = {
            when (step) {
                is ShellStep.Confirm -> TextButton(onClick = onClose) { Text("取消") }
                is ShellStep.Running -> if (done) TextButton(onClick = onClose) { Text("关闭") }
                else -> {}
            }
        },
    )
}
