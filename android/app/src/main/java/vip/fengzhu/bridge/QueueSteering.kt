package vip.fengzhu.bridge

import org.json.JSONObject

internal fun QueuedInstruction.codexQueueStatus(): String? = when {
    state == "desktop_queued" && queuedInOriginalCodex -> "已在原 Codex 对话排队"
    state == "pending" && waitingForCodexWriter -> "等待 Codex 释放对话"
    else -> null
}

// Codex on the computer holds the conversation, so only its own window can put
// a message into the running task. One tap lets khLink do that for one message
// (connector 0.4.36+); otherwise background sending never touches the window.
internal fun QueuedInstruction.canSendViaCodexWindow(backend: String, connectorVersion: String?) =
    backend == "codex" && codexQueueStatus() != null && origin != "desktop" && attachments.isEmpty() && text.isNotBlank() &&
        connectorVersion != null && compareVersionNames(connectorVersion, "0.4.36") >= 0

internal fun QueuedInstruction.queueHint(viaWindow: Boolean = false): String? = when {
    viaWindow && state == "desktop_queued" ->
        "当前任务结束后自动发送。点「直接发送」会借用电脑上的 Codex 窗口，现在就发进去。"
    viaWindow ->
        "电脑上的 Codex 正在使用这个对话，释放后自动发送。点「直接发送」会借用 Codex 窗口，现在就发进去。"
    state == "desktop_queued" && queuedInOriginalCodex ->
        "当前任务结束后自动发送。如需中途补充，请在电脑的原对话里点「引导」。"
    state == "pending" && waitingForCodexWriter ->
        "电脑上的 Codex 正在使用这个对话，释放后会自动发送。"
    else -> visibleQueuedInstructionReason(state, reason)
}

internal fun QueuedInstruction.canSteer(backend: String, turnBusy: Boolean) =
    codexQueueStatus() == null && canSteerQueuedInstruction(backend, state, origin, turnBusy)

// Only the IDs positively acknowledged by this command may leave the queue.
// A batch can stop after the first deferred item; accepted=true is not enough.
internal class QueueSteerReceipt(result: JSONObject, threadId: String, ids: List<String>) {
    private val batch = ids.size > 1
    private val wanted = ids.toSet()
    private val item = result.optJSONObject("item")
    val rows = buildList<JSONObject> {
        item?.let { add(it) }
        for (key in listOf("items", "remaining")) {
            val entries = result.optJSONArray(key) ?: continue
            for (i in 0 until entries.length()) entries.optJSONObject(i)?.let { add(it) }
        }
    }.filter { it.optString("threadId") == threadId && it.optString("id") in wanted }

    val missing = result.optBoolean("missing") || result.optInt("missingCount") > 0
    private val uncertain = result.optBoolean("uncertain") || result.optBoolean("failed")
    private val deferred = result.optBoolean("deferred") || result.optBoolean("scheduled") ||
        result.optBoolean("dispatching") || result.optBoolean("queued") || result.optInt("scheduledCount") > 0
    private val reason = sequenceOf(result, rows.firstOrNull()).mapNotNull { it?.optString("reason") }
        .firstOrNull { it.isNotBlank() && it != "null" }
    val confirmed = buildSet {
        if (batch) {
            val accepted = result.optJSONArray("requestIds")
            if (accepted != null) for (i in 0 until accepted.length()) {
                accepted.optString(i).takeIf { it in wanted }?.let { add(it) }
            }
        } else if (!uncertain && !deferred && !missing && !result.optBoolean("unavailable") &&
            (item == null || rows.contains(item)) &&
            (result.optBoolean("accepted") || result.optBoolean("delivered") || result.optBoolean("steered"))) {
            add(ids.single())
        }
    }
    val feedback = when {
        uncertain -> reason ?: "发送结果待确认，请先查看原对话"
        missing -> "队列已变化，正在同步最新状态"
        deferred -> reason ?: "电脑已收到请求，消息仍在排队"
        result.optBoolean("unavailable") || result.optBoolean("busy") -> reason ?: "暂时不能立即发送，请查看队列"
        confirmed.size == wanted.size -> if (batch) "已发送 ${confirmed.size} 条" else "已发送"
        result.optInt("count") > 0 -> "已发送 ${result.optInt("count")} 条"
        else -> reason ?: "正在核对发送状态"
    }
}
