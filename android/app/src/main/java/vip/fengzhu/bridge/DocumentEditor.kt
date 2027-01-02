package vip.fengzhu.bridge

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun DocumentEditButton(view: ComputerFileView, tint: Color, open: () -> Unit) {
    if (!editableDocument(view.file.name)) return
    val pending by produceState(false, view) {
        value = withContext(Dispatchers.IO) { documentOriginal(view.file).isFile }
    }
    TextButton(open, contentPadding = PaddingValues(horizontal = 6.dp), modifier = Modifier.height(40.dp)) {
        Icon(Icons.Default.Edit, null, Modifier.size(16.dp), tint = tint)
        Spacer(Modifier.width(4.dp))
        Text(if (pending) "待回传" else "编辑", color = tint, fontSize = 14.sp)
    }
}

private enum class EditPrompt { LEAVE, RETURN, DISCARD }

@Composable
internal fun DocumentEditor(
    view: ComputerFileView, computer: String,
    load: suspend () -> DocumentEdit,
    save: suspend (DocumentEdit, String) -> DocumentEdit,
    upload: suspend (DocumentEdit) -> DocumentEdit,
    discard: suspend (DocumentEdit) -> Unit,
    close: () -> Unit,
) {
    val colors = KhThemeState.current.palette
    val scope = rememberCoroutineScope()
    var saved by remember { mutableStateOf<DocumentEdit?>(null) }
    var text by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf("正在打开") }
    var status by remember { mutableStateOf("") }
    var failure by remember { mutableStateOf<String?>(null) }
    var prompt by remember { mutableStateOf<EditPrompt?>(null) }
    val dirty = saved?.let { text != it.text } == true
    val pending = saved?.pending == true
    val canWrite = busy.isEmpty() && saved != null
    fun leave() {
        if (busy.isNotEmpty()) return
        if (dirty) prompt = EditPrompt.LEAVE else close()
    }
    suspend fun perform(label: String, action: suspend () -> Unit) {
        busy = label
        try { action() }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            failure = e.message?.takeIf { it.isNotBlank() } ?: "未能完成，请稍后重试"
        } finally { busy = "" }
    }
    fun store(leaveAfter: Boolean) {
        val previous = saved ?: return
        if (!dirty || !canWrite) return
        scope.launch {
            perform("正在保存") {
                val result = save(previous, text)
                saved = result
                text = result.text
                status = "已保存到手机"
                if (leaveAfter) close()
            }
        }
    }
    LaunchedEffect(view) {
        perform("正在打开") {
            saved = load()
            text = saved!!.text
        }
    }
    Dialog(onDismissRequest = ::leave, properties = DialogProperties(
        usePlatformDefaultWidth = false, decorFitsSystemWindows = false, dismissOnClickOutside = false,
    )) {
        Column(Modifier.fillMaxSize().background(colors.paper).statusBarsPadding().navigationBarsPadding().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(end = 6.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically) {
                IconButton(::leave, enabled = busy.isEmpty()) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回阅读", tint = colors.ink)
                }
                Column(Modifier.weight(1f)) {
                    Text(view.file.name, color = colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(when {
                        busy.isNotEmpty() -> busy
                        dirty -> "有未保存的修改"
                        pending -> "已存手机 · 待回传"
                        status.isNotEmpty() -> status
                        else -> "编辑手机副本"
                    }, color = if (pending || dirty) colors.accent else colors.muted, fontSize = 12.sp)
                }
                TextButton({ store(false) }, enabled = canWrite && dirty) {
                    Text("保存", color = if (canWrite && dirty) colors.accent else colors.muted)
                }
            }
            HorizontalDivider(color = colors.divider)
            Box(Modifier.fillMaxWidth().weight(1f).padding(horizontal = 18.dp, vertical = 14.dp)) {
                if (saved == null) {
                    if (busy.isNotEmpty()) CircularProgressIndicator(Modifier.align(Alignment.Center), color = colors.accent)
                } else BasicTextField(
                    value = text, onValueChange = { text = it; status = "" },
                    modifier = Modifier.fillMaxSize(), readOnly = busy.isNotEmpty(),
                    textStyle = MaterialTheme.typography.bodyLarge.copy(
                        fontSize = 16.sp, lineHeight = 25.sp, color = colors.ink,
                        fontFamily = if (computerFileKind(view.file.name) == ComputerFileKind.TEXT &&
                            !view.file.name.endsWith(".txt", true)) FontFamily.Monospace else FontFamily.Default),
                    cursorBrush = SolidColor(colors.accent),
                )
            }
            HorizontalDivider(color = colors.divider)
            Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically) {
                if (pending && !dirty) TextButton({ prompt = EditPrompt.DISCARD }, enabled = canWrite) {
                    Text("放弃手机修改", color = colors.muted, fontSize = 13.sp)
                } else Text("${text.length} 字符", color = colors.muted, fontSize = 13.sp)
                Spacer(Modifier.weight(1f))
                if (busy.isNotEmpty()) CircularProgressIndicator(Modifier.padding(end = 10.dp).size(16.dp), strokeWidth = 2.dp)
                Button({ prompt = EditPrompt.RETURN }, enabled = canWrite && pending && !dirty,
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent)) {
                    Text("回传电脑")
                }
            }
        }
    }
    failure?.let { message ->
        val dismiss = { failure = null; if (saved == null) close() }
        AlertDialog(onDismissRequest = dismiss, title = { Text("文档提示") }, text = { Text(message) },
            confirmButton = { TextButton(dismiss) { Text("知道了") } })
    }
    prompt?.let { choice ->
        val cancel = { prompt = null }
        AlertDialog(onDismissRequest = cancel,
            title = { Text(when (choice) {
                EditPrompt.RETURN -> "覆盖电脑上的原文件？"
                EditPrompt.DISCARD -> "放弃手机修改？"
                EditPrompt.LEAVE -> "保存本次修改？"
            }) },
            text = { Text(when (choice) {
                EditPrompt.RETURN -> "$computer\n${view.path}\n\n将用已保存的手机副本替换原文件。电脑上有新改动时会停止回传。"
                EditPrompt.DISCARD -> "恢复编辑前的手机副本，电脑文件不会被改动。"
                EditPrompt.LEAVE -> "保存到手机后，可随时再打开文档回传电脑。"
            }) },
            confirmButton = {
                TextButton({
                    prompt = null
                    val snapshot = saved ?: return@TextButton
                    when (choice) {
                        EditPrompt.LEAVE -> store(true)
                        EditPrompt.DISCARD -> scope.launch { perform("正在恢复") { discard(snapshot); close() } }
                        EditPrompt.RETURN -> scope.launch {
                            perform("正在回传") {
                                saved = upload(snapshot)
                                status = "已回传电脑"
                            }
                        }
                    }
                }) { Text(when (choice) {
                    EditPrompt.LEAVE -> "保存到手机"
                    EditPrompt.DISCARD -> "放弃修改"
                    EditPrompt.RETURN -> "确认覆盖"
                }) }
            },
            dismissButton = {
                Row {
                    if (choice == EditPrompt.LEAVE) TextButton(close) { Text("不保存") }
                    TextButton(cancel) { Text("取消") }
                }
            })
    }
}
