package vip.fengzhu.bridge

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner

// Starting the Windows client is not a result. Retain one draft in memory,
// tied to its command and grant, and never retry automatically. Only a
// literal input may also need recovery after an unverified normal exit.
internal class FreefallDraftCopy private constructor(
    private val owner: FreefallDraftOwner, private val ticket: String, private val commandRef: String?,
    val draft: FreefallDraft, val literal: Boolean
) {
    fun matches(current: FreefallTarget?): Boolean {
        if (current == null || current.draftOwner != owner || current.commandRef != commandRef) return false
        // Older connectors can only associate a result while its ticket stays unchanged.
        val timedStop = current.state == "stopping" || current.state == "stopFailed" || current.state == "timeout"
        if (current.token != ticket && !(timedStop && commandRef != null)) return false
        return when (current.state) {
            "running", "failed", "timeout", "offline", "consent", "setup" -> true
            "stopping", "stopFailed" -> commandRef != null
            "finished" -> literal && !current.preview
            else -> false
        }
    }

    fun blocked(current: FreefallTarget) = literal && matches(current) && current.state == "failed" &&
        current.reason in setOf("inputBlocked", "inputFocus")

    companion object {
        fun keep(previous: FreefallTarget?, accepted: FreefallTarget?, draft: FreefallDraft, literal: Boolean): FreefallDraftCopy? {
            if (accepted == null || accepted.mac || (accepted.commandRef != null && accepted.commandRef == previous?.commandRef) ||
                previous?.draftOwner != accepted.draftOwner || draft.text.isBlank() || accepted.token == previous.token) return null
            return FreefallDraftCopy(accepted.draftOwner, accepted.token, accepted.commandRef, draft, literal).takeIf { it.matches(accepted) }
        }
    }
}

// Freefall 0.3.1 strips only the outer quotes, then escapes the body
// itself. Control characters can fall through to the model instead of type.
// Reject typographic apostrophes too: its parser silently folds them to ASCII.
internal fun freefallTypeCommand(value: String): String? {
    if (value.isBlank() || value.length > 1193 || '’' in value) return null
    var at = 0
    while (at < value.length) {
        val code = Character.codePointAt(value, at)
        if (code != 32 && when (Character.getType(code).toByte()) {
            Character.CONTROL, Character.FORMAT, Character.SURROGATE, Character.PRIVATE_USE,
            Character.UNASSIGNED, Character.SPACE_SEPARATOR, Character.LINE_SEPARATOR,
            Character.PARAGRAPH_SEPARATOR -> true
            else -> false
        }) return null
        at += Character.charCount(code)
    }
    return "type \"$value\""
}

internal const val TYPE_UNSUPPORTED = "原文限单行 1193 字以内，不支持弯单引号或特殊空白。请修改后再试。"

private enum class PhoneSpeechStage(val label: String, val timeoutMs: Long) {
    Starting("正在启动手机听写…", 8_000),
    Listening("手机正在听写，说完可点「转文字」", 30_000),
    Finishing("手机正在转文字…", 6_000),
}

// Android delivers these callbacks on the UI thread. Each attempt owns
// exactly one recognizer, including the attempt whose startup fails.
internal interface PhoneSpeech {
    fun start(listener: RecognitionListener)
    fun finish()
    fun close()
}

@androidx.annotation.RequiresApi(31)
private class OnDeviceSpeech(context: android.content.Context) : PhoneSpeech {
    private val engine = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
    override fun start(listener: RecognitionListener) {
        engine.setRecognitionListener(listener)
        engine.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true))
    }
    override fun finish() = engine.stopListening()
    override fun close() = engine.destroy()
}

// A selection affects only the explicit literal action. Keep the complete
// draft for cancellation and never infer a command or a selection from speech.
internal class FreefallReview(val source: FreefallDraft, val literal: String? = null) {
    val text = literal ?: source.text
    val sentDraft = if (literal == null) source else source.copy(text = literal)

    // Never substitute a later IME or speech result for what was reviewed.
    fun commandFor(current: FreefallDraft): String? = when {
        source != current -> null
        literal != null -> freefallTypeCommand(literal)
        else -> source.text
    }
}

internal fun freefallLiteralText(value: TextFieldValue, mac: Boolean): String {
    val range = value.selection
    if (mac || range.collapsed) return value.text
    return value.text.substring(range.min, range.max)
}

// A tap can follow a keyboard commit in the same UI frame. Keep the
// accepted text here until Compose has redrawn, and retire the former
// editor before starting recognition (even on an immediate result).
internal class FreefallEditor(initial: FreefallDraft) {
    // One in-memory undo per live editor. Keep the original warnings too.
    private var beforeSpeech by mutableStateOf<FreefallDraft?>(null)
    val canUndo get() = beforeSpeech != null
    var draft = initial
        set(value) {
            if (field != value) beforeSpeech = null
            field = value
        }
    var session by mutableStateOf(Any())
        private set

    fun retireInput() { session = Any() }

    fun beginDictation(): FreefallDraft {
        retireInput()
        return draft
    }

    fun finishDictation(initial: FreefallDraft, result: FreefallDraft): Boolean {
        if (draft != initial || result == initial) return false
        draft = result
        beforeSpeech = initial
        return true
    }

    fun undoDictation(source: Any, displayed: FreefallDraft): FreefallDraft? {
        val previous = beforeSpeech ?: return null
        if (!accepts(source) || displayed != draft) return null
        retireInput()
        draft = previous
        return previous
    }

    fun accepts(source: Any) = source === session
}

// Speech is a draft. Never route audio to Skydive or submit a partial transcript.
@Composable
internal fun FreefallCard(target: FreefallTarget, busy: Boolean, allowed: Boolean,
    saved: FreefallDraft, edit: (FreefallDraft) -> Unit, onHideDraft: (FreefallDraft) -> Unit,
    confirm: (FreefallReview) -> Unit, stop: () -> Unit,
    link: SkydiveLink?, source: DictationSource?, onListen: () -> Unit,
    phoneSource: (() -> PhoneSpeech)? = null, recovery: FreefallDraftCopy? = null,
    recover: (FreefallDraftCopy) -> Unit = {}, askMic: () -> Unit) {
    val draft = saved.text
    // Mac picture tokens may change on every frame. Scope the editor to
    // the speech grant and question so only a real target change retires it.
    val editToken = if (target.mac) target.speechToken else target.token
    val editor = remember(link, editToken, target.state, target.question, allowed, busy) {
        FreefallEditor(saved)
    }
    val session = editor.session
    SideEffect { editor.draft = saved }
    fun applySpeech(initial: FreefallDraft, result: FreefallDraft) {
        if (editor.finishDictation(initial, result)) edit(result)
    }
    val context = LocalContext.current
    val canDictate = phoneSource != null || remember(context) {
        Build.VERSION.SDK_INT >= 31 && runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }.getOrDefault(false)
    }
    var recognizer by remember { mutableStateOf<PhoneSpeech?>(null) }
    var phoneStage by remember { mutableStateOf(PhoneSpeechStage.Starting) }
    var note by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    var job by remember { mutableStateOf<Job?>(null) }
    var finish by remember { mutableStateOf<AtomicBoolean?>(null) }
    var progress by remember { mutableFloatStateOf(0f) }
    var continuous by remember { mutableStateOf(false) }
    var draining by remember { mutableStateOf(false) }
    var interim by remember { mutableStateOf("") }
    var gap by remember { mutableStateOf("") }
    // Two taps can arrive before the buttons recompose. Check live ownership
    // in each action so neither a second capture nor confirmation can slip in.
    fun recording() = recognizer != null || job != null
    val active = recording()
    val waiting = job?.takeIf { finish == null }
    var longWait by remember(waiting) { mutableStateOf(false) }
    LaunchedEffect(waiting) {
        if (waiting != null) {
            delay(10_000)
            longWait = true
        }
    }
    fun cancel() {
        val current = recognizer
        recognizer = null
        if (current != null) runCatching { current.close() }
        job?.cancel()
        job = null
        interim = ""
        gap = ""
        finish = null
    }
    // Some recognition services never signal readiness, or stop after
    // onEndOfSpeech without returning a result. Scope the timeout to this
    // engine and phase so it cannot tear down a later attempt.
    val phone = recognizer
    val stage = phoneStage
    LaunchedEffect(phone, stage) {
        if (phone == null) return@LaunchedEffect
        delay(stage.timeoutMs)
        if (recognizer === phone && phoneStage == stage) {
            cancel()
            note = "手机听写超时，原稿已保留。请重试或改用打字"
        }
    }
    fun finishPhone() {
        val current = recognizer ?: return
        if (phoneStage != PhoneSpeechStage.Listening) return
        phoneStage = PhoneSpeechStage.Finishing
        runCatching { current.finish() }.onFailure {
            if (recognizer === current) {
                cancel()
                note = "手机听写未能完成，原稿已保留"
            }
        }
    }

    // A paused window may never draw the frame that removes this card.
    // Cancel both recording paths in the lifecycle callback. Do not treat
    // switching tabs as a pause: disposal can still preserve visible words.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) cancel()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }

    // A phone recognizer can remain active even without a desktop speech token.
    // Keep it through Mac picture refreshes, never through a different question.
    DisposableEffect(editor) {
        onDispose {
            editor.retireInput()
            // Hiding stops capture. Only offer words already on screen to the
            // same live editor. Explicit cancellation clears interim first.
            if (interim.isNotEmpty()) onHideDraft(editor.draft.recognized(interim, gap, stopped = true))
            cancel()
        }
    }

    fun dictateOnComputer(stream: Boolean) {
        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        if (!editor.accepts(session) || !target.whisper || link == null || recording() || busy || !allowed) return
        if (source == null && !context.hasSkyMicrophone()) return askMic()
        val initial = editor.beginDictation()
        onListen()
        val done = AtomicBoolean()
        finish = done
        continuous = stream
        draining = false
        gap = ""
        interim = ""
        note = ""
        progress = 0f
        job = scope.launch {
            val blocks = mutableListOf<ByteArray>()
            try {
                val capture: DictationSource = source ?: context::captureSkyVoice
                if (stream) {
                    continuousDictation(capture, done::get, { progress = it },
                        { stoppedEarly ->
                            if (finish === done) {
                                finish = null
                                draining = stoppedEarly
                            }
                        },
                        { link.dictate(target.speechToken, it) },
                        { interim = appendSpeech(interim.ifEmpty { initial.text }, it) },
                        { part ->
                            gap = if (gap.isEmpty() && initial.gap.isEmpty()) "第 $part 段没听清，请核对草稿"
                            else "有多段没听清，请核对草稿"
                        })
                    ensureActive()
                    if (interim.isEmpty()) note = "没有听清，请再说一次"
                    else {
                        if (draining) note = "电脑繁忙，已提前停录，请核对末尾"
                        applySpeech(initial, initial.recognized(interim, gap, stopped = draining))
                    }
                    return@launch
                }
                withContext(Dispatchers.IO) {
                    capture({ done.get() || blocks.size >= 166 }) { pcm, _ ->
                        if (blocks.size < 166) blocks.add(pcm.copyOf())
                        progress = blocks.size / 166f
                    }
                }
                ensureActive()
                finish = null
                if (blocks.size < 5 || blocks.none { skyVoiceLevel(it) > 0.1f }) {
                    note = "没有听清，请再说一次"
                    return@launch
                }
                val said = link.dictate(target.speechToken, blocks)
                ensureActive()
                applySpeech(initial, initial.copy(text = appendSpeech(initial.text, said)))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (e: Exception) {
                ensureActive()
                if (interim.isNotEmpty()) applySpeech(initial, initial.recognized(interim, gap, stopped = true))
                note = (e as? IllegalStateException)?.message?.take(100) ?: "电脑听写失败，可改用打字"
                if (interim.isNotEmpty()) note += "，已保留识别到的部分，请核对"
            } finally {
                blocks.forEach { it.fill(0) }
                if (job === coroutineContext[Job]) {
                    interim = ""
                    gap = ""
                    job = null
                    finish = null
                }
            }
        }
    }
    fun dictate() {
        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        if (!editor.accepts(session) || !canDictate || recording() || busy || !allowed) return
        val initial = editor.beginDictation()
        onListen()
        note = ""
        runCatching {
            val engine = phoneSource?.invoke() ?: if (Build.VERSION.SDK_INT >= 31) OnDeviceSpeech(context) else return
            phoneStage = PhoneSpeechStage.Starting
            recognizer = engine
            engine.start(object : RecognitionListener {
                private fun listening() {
                    if (recognizer === engine && phoneStage == PhoneSpeechStage.Starting)
                        phoneStage = PhoneSpeechStage.Listening
                }
                override fun onReadyForSpeech(params: Bundle?) = listening()
                override fun onBeginningOfSpeech() = listening()
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {
                    if (recognizer === engine) phoneStage = PhoneSpeechStage.Finishing
                }
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
                override fun onError(error: Int) {
                    if (recognizer === engine) {
                        cancel()
                        note = when (error) {
                            SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                                "没有听清，请再说一次"
                            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "请允许使用手机麦克风"
                            SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "手机听写正忙，请稍后重试"
                            SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE, SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED ->
                                "当前语言无法离线识别，请检查手机语音包或改用打字"
                            else -> "未能识别，可改用输入法语音或打字"
                        }
                    }
                }
                override fun onResults(results: Bundle?) {
                    if (recognizer !== engine) return
                    cancel()
                    val said = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty().trim()
                    val updated = runCatching { appendSpeech(initial.text, said) }.getOrNull()
                    if (updated != null) applySpeech(initial, initial.copy(text = updated))
                    else note = "未识别到有效指令或超过 1200 字"
                }
            })
        }.onFailure { cancel(); note = "本机听写不可用，可改用输入法语音" }
    }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(target.app + if (target.preview) " · 演练" else " · 后台",
                    Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                if (!active && !busy && allowed && editor.canUndo) {
                    TextButton({
                        if (!recording()) editor.undoDictation(session, saved)?.let {
                            note = ""
                            edit(it)
                        }
                    }, contentPadding = PaddingValues(horizontal = 6.dp)) { Text("撤销本次听写") }
                }
            }
            val recoverable = recovery?.takeIf { !target.running && !active && draft.isEmpty() && it.matches(target) }
            Text(if (recoverable != null && target.state == "finished") "客户端已结束，文字是否写入请核对电脑画面" else target.status,
                style = MaterialTheme.typography.bodySmall)
            if (recoverable != null) TextButton({
                // A delayed edit from the empty field must not replace a
                // recovered draft. Wait for the restored text before listening.
                if (editor.accepts(session) && editor.draft == saved && !recording()) {
                    editor.retireInput()
                    recover(recoverable)
                }
            }, enabled = !busy && allowed) {
                Text(if (recoverable.literal) "找回原文" else "找回指令")
            }
            (target.question ?: target.lastReply)?.let { prompt ->
                if (target.lastReply != null) Text(
                    if (target.replyPreview) "Freefall 回复 · 仅显示首行" else "Freefall 回复",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary)
                key(prompt) {
                    Text(prompt, Modifier.heightIn(max = 104.dp).verticalScroll(rememberScrollState()),
                        style = MaterialTheme.typography.bodyMedium)
                }
            }
            if (target.running) {
                LinearProgressIndicator(Modifier.fillMaxWidth())
                if (target.mac) Text("断开共享不会停止任务。请在 Mac 上的 Freefall 中停止。", style = MaterialTheme.typography.bodySmall)
                else if (target.canStop) key(target.token, target.commandRef) {
                    // Cancel a press that began on a different running task.
                    OutlinedButton(stop, enabled = !busy) {
                        Text(if (target.state == "stopFailed") "重试停止" else "停止 Freefall")
                    }
                }
            } else {
                // Preserve IME composition on ordinary edits. Replacing the
                // draft (recognition, recovery, cancellation) clears any range.
                val displayed = interim.ifEmpty { draft }
                var field by remember(editor) { mutableStateOf(TextFieldValue(displayed, TextRange(displayed.length))) }
                val visible = if (field.text == displayed && !active) field
                    else TextFieldValue(displayed, TextRange(displayed.length))
                SideEffect { if (field != visible) field = visible }
                val literal = freefallLiteralText(visible, target.mac)
                // Detach the old input connection. A delayed callback may still
                // arrive after the speech result enabled editing again.
                key(session) {
                    OutlinedTextField(visible, { value ->
                        if (!editor.accepts(session) || active || recording() || busy || !allowed) return@OutlinedTextField
                        val updated = skyEditorText(value.text)
                        if (updated == null) note = SKY_TEXT_TOO_LONG
                        else {
                            field = if (updated == value.text) value else TextFieldValue(updated, TextRange(updated.length))
                            note = ""
                            if (updated != editor.draft.text) {
                                editor.draft = FreefallDraft(updated)
                                edit(editor.draft)
                            }
                        }
                    }, modifier = Modifier.fillMaxWidth(),
                        enabled = !active && !busy && allowed, maxLines = 4,
                        placeholder = { Text(when {
                            active -> "正在听写…"
                            target.question != null -> "写清你的选择和下一步操作"
                            else -> "用输入法说话或打字"
                        }) })
                }
                val warning = gap.ifEmpty { saved.warning }
                if (warning.isNotEmpty()) Text(warning, style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error)
                if (draft.isNotBlank() && !validSkyText(draft)) {
                    Text("请移除制表符或其他控制字符", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                } else if (note.isNotEmpty()) Text(note, style = MaterialTheme.typography.bodySmall)
                if (phone != null) {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                    Text(stage.label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else if (target.whisper) {
                    if (finish != null) LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
                    if (job != null && finish == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                    Text(when {
                        finish != null && continuous -> "正在听写 · 停顿时分段发到电脑识别，结束后可编辑"
                        finish != null -> "正在录音 · 说完点「转文字」，最长约 10 秒"
                        job != null && draining -> "电脑繁忙，已停录，正在处理已录内容"
                        job != null && longWait -> "电脑仍在识别，已停止录音，可继续等待或取消"
                        job != null -> "正在电脑上识别，完成后可编辑"
                        else -> "电脑听写和连续听写会将语音发到这台电脑，识别后仅填入草稿"
                    }, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (target.whisper && !active) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton({ dictateOnComputer(false) }, Modifier.weight(1f), enabled = allowed && !busy,
                            contentPadding = PaddingValues(horizontal = 6.dp)) { Text("电脑听写") }
                        OutlinedButton({ dictateOnComputer(true) }, Modifier.weight(1f), enabled = allowed && !busy,
                            contentPadding = PaddingValues(horizontal = 6.dp)) { Text("连续听写") }
                    }
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    if (job != null) {
                        TextButton({ cancel() }) { Text("取消听写") }
                        Spacer(Modifier.weight(1f))
                        if (finish != null) Button({ finish?.set(true) }) { Text(if (continuous) "结束听写" else "转文字") }
                        return@Row
                    }
                    if (phone != null) {
                        TextButton({ cancel() }) { Text("取消听写") }
                        Spacer(Modifier.weight(1f))
                        if (stage == PhoneSpeechStage.Listening) Button({ finishPhone() }) { Text("转文字") }
                        return@Row
                    }
                    if (canDictate) TextButton({
                        if (phoneSource != null || context.hasSkyMicrophone()) dictate()
                        else askMic()
                    }, enabled = allowed && !busy) { Text(if (target.whisper) "手机听写" else "听写") }
                    Spacer(Modifier.weight(1f))
                    if (!active && target.question == null && draft.isNotBlank()) {
                        TextButton({
                            if (freefallTypeCommand(literal) == null) note = TYPE_UNSUPPORTED
                            else if (!recording() && editor.draft == saved && field == visible)
                                confirm(FreefallReview(saved, literal))
                        }, enabled = !busy && allowed, contentPadding = PaddingValues(horizontal = 6.dp)) {
                            Text(if (literal == draft) "输入原文" else "输入选区")
                        }
                    }
                    Button({
                        if (!recording() && editor.draft == saved && field.text == draft)
                            confirm(FreefallReview(saved))
                    }, enabled = !busy && !active && allowed && validSkyText(draft)) {
                        Text(when {
                            target.question != null -> "核对回答"
                            target.preview -> "核对演练"
                            else -> "核对指令"
                        })
                    }
                }
            }
        }
    }
}
