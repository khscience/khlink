package vip.fengzhu.bridge

import org.json.JSONObject

// The local Windows grant can change without changing the app or mode.
// Mac controls rotate with picture updates, within a single authorized link.
internal data class FreefallDraftOwner(val app: String, val mode: String, val mac: Boolean, val scope: String?)

internal data class FreefallTarget(val app: String, val mode: String, val token: String, val state: String, val whisper: Boolean, val reason: String,
    val mac: Boolean = false, val speechToken: String = token, val question: String? = null,
    val lastReply: String? = null, private val draftScope: String? = null, val replyPreview: Boolean = false,
    val commandRef: String? = null, private val stepAcknowledged: Boolean = false,
    private val guardTyping: Boolean = false) {
    val draftOwner = FreefallDraftOwner(app, mode, mac, if (mac) null else draftScope ?: token)

    // A recognition result can race disposal of the previous editor. A fresh
    // picture alone does not invalidate an answer to the same Mac question.
    fun acceptsEditFrom(old: FreefallTarget) = draftOwner == old.draftOwner &&
        question == old.question && state == old.state && speechToken == old.speechToken

    // A delayed tap must not acquire the next task's stop ticket. Older
    // connectors may omit commandRef, but still rotate the ticket per run.
    fun acceptsStopFrom(shown: FreefallTarget) = canStop && shown.canStop &&
        token == shown.token && commandRef == shown.commandRef && draftOwner == shown.draftOwner

    val confirmation get() = buildString {
        if (!preview && (state == "timeout" || state == "stopped" ||
                (state == "failed" && reason !in setOf("inputFocus", "inputBlocked")))) {
            append("上次操作可能已生效，请核对电脑画面，避免重复执行。\n\n")
        }
        if (mac) {
            if (question != null) append("回答会作为新请求提交。请写清要执行的操作。不会自动附加问题或上条指令。\n\n")
            append(if (preview) "仅演练，不会点击或输入。" else "将在 Mac 上实际操作。")
            append("范围由 Freefall 决定，可能覆盖整个屏幕。指令和画面可能发给配置的模型。断开共享不会停止已提交的任务。")
        } else {
            append(if (preview) "仅演练。" else "将后台操作电脑指定的应用。")
            if (guardTyping && !preview) append("同一任务中再次输入相同文字会停止，包含不同输入框。")
            append("指令和应用画面可能发给电脑配置的模型。指令会作为本机进程参数，请勿包含密码。")
        }
    }
    val running get() = state == "running" || state == "stopping" || state == "stopFailed" || state == "waitingClient"
    val canStop get() = !mac && (state == "running" || state == "stopFailed")
    val preview get() = mode == "dry-run"
    val status: String get() {
        if (stepAcknowledged && !preview && !mac) {
            val detail = when (state) {
                "timeout" -> "等待结果超时"
                "stopped" -> "任务已停止"
                "failed" -> when (reason) {
                    "turnLimit" -> "模型达到轮次上限"
                    "offTarget" -> "后续点击未命中目标窗口"
                    "stuck" -> "后续操作无进展"
                    "repeatBlocked" -> "已拦截重复输入"
                    "repeatInput" -> "可能已重复输入"
                    else -> "任务未确认完成"
                }
                else -> null
            }
            if (detail != null) return "部分步骤成功，$detail。请先核对画面，勿直接重发"
        }
        return defaultStatus
    }
    private val defaultStatus get() = when (state) {
        "busy" -> "Mac 上有其他任务，请等待它结束"
        "needsInput" -> if (question == null) "Freefall 正在等你补充信息，请查看 Mac 上的提问"
            else "Freefall 等你回答"
        "running" -> if (preview) "正在演练，不会点击或输入" else "正在处理"
        "stopping" -> "正在等待电脑确认 Freefall 已退出"
        "waitingClient" -> "上一个客户端还未退出，请先在电脑上核对"
        "stopFailed" -> "未能停止，任务可能仍在运行。请重试停止或在电脑上核对"
        "stopped" -> "已停止，请核对电脑画面"
        "finished" -> "客户端已结束，请核对电脑上的结果"
        "planned" -> "演练结束，没有点击或输入"
        "consent" -> "请先在电脑上确认 Freefall 使用的模型服务"
        "offline" -> "请检查电脑上的 freefall-brain.cmd 是否已启动、端口是否一致"
        "setup" -> "请先在电脑上配置 Freefall 的模型"
        "timeout" -> if (preview) "演练超时，请查看电脑上的 Freefall" else "等待结果超时，操作可能已生效。请先核对画面，勿直接重发"
        "failed" -> if (preview) {
            val detail = when (reason) {
                "repeatInput" -> "演练计划重复输入相同文字，已停止"
                "turnLimit" -> "演练达到轮次上限，已停止"
                "stuck" -> "演练无进展，已停止"
                else -> "演练未完成"
            }
            "$detail，没有点击或输入"
        } else when (reason) {
            "partial" -> "部分动作已执行，任务未确认完成。请先核对画面，勿直接重发"
            "repeatBlocked" -> "已拦截重复输入，任务已停止。请核对电脑内容，勿直接重发"
            "repeatInput" -> "已停止，可能已重复输入。请先核对电脑内容，勿直接重发"
            "stuck" -> "操作无进展，已停止。请先核对电脑画面"
            "turnLimit" -> "模型达到轮次上限，操作可能已生效。请先核对画面，勿直接重发"
            "offTarget" -> "点击未命中目标窗口。请检查窗口位置和遮挡"
            "inputFocus" -> "Freefall 无法确认当前输入框，已拦截输入。请先在电脑上选中普通文本框"
            "inputBlocked" -> "Freefall 已拦截输入，请在电脑上核对目标和权限"
            "inputUnverified" -> "Freefall 未检测到文字变化。请先核对输入框，避免重复输入"
            else -> "未能完成，请检查电脑上的 Freefall 和目标应用"
        }
        else -> if (preview) "仅演练，不会点击或输入"
            else if (mac) "后台操作范围由 Mac 上的 Freefall 决定"
            else "仅后台操作电脑指定的应用"
    }
    companion object {
        fun parse(value: JSONObject?): FreefallTarget? {
            if (value == null) return null
            val app = value.optString("app")
            val mode = value.optString("mode")
            val token = value.optString("token")
            if (!app.matches(Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,54}")) ||
                mode !in setOf("background", "dry-run") || token.isBlank() || token == "null") return null
            val speech = freefallSpeechKey(value)
            val state = value.optString("state")
            val mac = value.optBoolean("mac")
            val question = (value.opt("question") as? String)?.takeIf {
                mac && state == "needsInput" && it.isNotBlank() && it.length <= 1200
            }
            val lastReply = (value.opt("lastReply") as? String)?.takeIf {
                !mac && (state == "planned" || state == "finished") && it.isNotBlank() && it.length <= 1200
            }
            return FreefallTarget(app, mode, token, state, speech.isNotBlank(),
                value.optString("reason"), mac, speech, question, lastReply,
                (value.opt("draftScope") as? String)?.takeIf { it.isNotBlank() && it != "null" && it.length <= 128 },
                replyPreview = lastReply != null && value.opt("replyPreview") == true,
                guardTyping = !mac && mode == "background" && value.opt("guardTyping") == true,
                stepAcknowledged = value.opt("stepAcknowledged") == true,
                commandRef = (value.opt("commandRef") as? String)?.takeIf {
                    !mac && it.isNotBlank() && it != "null" && it.length <= 128
                })
        }
    }
}
