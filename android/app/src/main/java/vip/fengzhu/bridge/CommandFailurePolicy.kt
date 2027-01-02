package vip.fengzhu.bridge

import org.json.JSONObject

// Requests the app sends by itself (opening a thread, reconnecting, the home
// screen's periodic reads). Their failure has no one waiting for it, so it must
// never raise the blocking message dialog: a backend that is down would
// otherwise pop the same dialog up again every few seconds.
private val BACKGROUND_ACTIONS = setOf(
    "capabilities", "backends.capabilities", "claude.usage", "claude.usage.refresh", "dsh.usage",
    "followup.list", "thread.list", "thread.read", "thread.settings.read", "thread.ownership.read",
    "history.sync", "accounts.read",
)

/**
 * Whether a failed command result should be shown to the user. `action` is
 * null for a result this app does not know it asked for (another device's, or
 * one replayed after the request was forgotten): nobody here is waiting for it.
 */
internal fun shouldShowCommandFailure(action: String?): Boolean =
    action != null && action !in BACKGROUND_ACTIONS && !action.startsWith("file.upload.") && action !in SHOWN_BY_CALLER

// Requests whose screen shows the failure itself (the computer-file dialog
// says why a file could not be opened); a second, global dialog repeated it.
private val SHOWN_BY_CALLER = setOf("file.read", "file.document.save", "file.historyDetailPart", "history.details", "pi.models.list", "dsh.models.list", "hermes.models.list")

/** Pi has no per-thread settings to read (its dialog asks PI WEB); DSH has its own dialog. */
internal fun backendHasThreadSettings(backend: String?): Boolean = backend != "pi"

// These commands may have reached the computer before their ACK was lost.
// A timeout provides no proof of rejection for any agent; showing "failed,
// retry" encouraged a second message with a new request ID.
internal fun instructionAckTimeoutState(action: String?): String =
    if (action in setOf("turn.start", "turn.steer", "followup.enqueue")) "uncertain" else "failed"

internal fun canSteerQueuedInstruction(backend: String, state: String, origin: String?, turnBusy: Boolean): Boolean =
    when (backend) {
        "antigravity" -> state in setOf("desktop_queued", "pending")
        else -> origin != "desktop" &&
            (state == "desktop_queued" || (backend == "codex" && state == "pending" && turnBusy))
    }

/** Only proven-failed mobile sends (`state == "failed"`) offer one-tap resend; `uncertain` stays guarded against duplicates. */
internal fun canRetryQueuedInstruction(item: QueuedInstruction): Boolean =
    item.origin != "desktop" &&
        item.state == "failed" &&
        (item.text.isNotBlank() || item.attachments.isNotEmpty())

// Only in the encrypted local outbox. Never send this bookkeeping field on the wire.
private const val OUTBOX_TARGET = "_khlinkTargetConnector"

internal fun pendingInstructionPayload(args: JSONObject, connector: String?): JSONObject =
    JSONObject(args.toString()).put(OUTBOX_TARGET, connector)

internal fun takePendingInstructionTarget(args: JSONObject): String? =
    (args.remove(OUTBOX_TARGET) as? String)?.takeIf { it.isNotBlank() }

/** Older direct links omit the source and some command results omit the thread. */
internal fun matchesInstructionReceipt(
    target: String?, thread: String?, source: String?, frameThread: String?, reportedThread: String?,
): Boolean {
    fun matches(expected: String?, actual: String?) = expected.isNullOrBlank() ||
        actual.isNullOrBlank() || actual == "null" || actual == expected
    return matches(target, source) && matches(thread, frameThread) && matches(thread, reportedThread)
}

/** Match the failed payload, not volatile status labels or timestamps. */
internal fun sameRetryableFailure(before: QueuedInstruction, after: QueuedInstruction?): Boolean =
    after != null && canRetryQueuedInstruction(before) && canRetryQueuedInstruction(after) &&
        before.id == after.id && before.text == after.text && before.attachments == after.attachments

/** A workbench retry must still belong to its selected computer and be confirmed failed. */
internal fun canRetryWorkbenchInstruction(
    connector: String?, target: String?, remote: QueuedInstruction, local: QueuedInstruction?,
): Boolean = !connector.isNullOrBlank() && (target.isNullOrBlank() || target == connector) &&
    canRetryQueuedInstruction(remote) && (local == null || (local.id == remote.id && canRetryQueuedInstruction(local)))

/** Show actionable queue explanations even when the message is safely queued. */
internal fun visibleQueuedInstructionReason(state: String, reason: String?): String? {
    val text = reason?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    return text.takeIf {
        state in setOf("uncertain", "failed") ||
            it.startsWith("电脑端队列因中断而暂停")
    }
}

/** The copy's id from a fork reply: `threadId`, or Codex's own `thread.id` from an older connector. */
internal fun forkedThreadId(result: org.json.JSONObject?, sourceId: String?): String? =
    listOf(result?.optString("threadId"), result?.optJSONObject("thread")?.optString("id"))
        .firstOrNull { !it.isNullOrBlank() && it != "null" && it != sourceId }

/** Codex answers a request it no longer has with a page-long list of those it knows. */
internal fun commandFailureText(error: String): String = when {
    error.contains("unknown variant `thread/rollback`", true) -> "电脑上这个版本的 Codex 已经取消了回滚功能，可以改用“分叉任务”"
    error.contains("unknown variant `", true) && error.contains("expected one of", true) -> "电脑上这个版本的 Codex 不支持这个操作"
    else -> error
}

/** What to say once the computer has archived (or unarchived) a task; `note` is the computer's remark, if any. */
internal fun archiveDoneMessage(archived: Boolean, title: String, note: String?): String {
    val name = title.trim().take(20).let { if (it.isEmpty()) "" else "「$it」" }
    val text = if (archived) "已归档$name，要恢复请在电脑端的归档里取消归档" else "已取消归档$name"
    val remark = note?.trim().orEmpty().takeUnless { it == "null" }.orEmpty()
    return if (remark.isEmpty()) text else "$text（$remark）"
}

/**
 * A turn-end reminder fires only after the status settles without the agent
 * resuming work. Mid-run errors that the agent continues handling stay silent.
 */
internal fun shouldAnnounceSettledTurnEnd(pendingStatus: String, currentLiveStatus: String?): Boolean {
    if (currentLiveStatus != null && (isTurnBusyStatus(currentLiveStatus) || isBackgroundTaskStatus(currentLiveStatus))) return false
    val current = currentLiveStatus?.lowercase()
    return when (pendingStatus.lowercase()) {
        "failed" -> current == null || current == "failed"
        "cancelled", "canceled" -> current == null || current in setOf("cancelled", "canceled", "interrupted")
        else -> current == null || current in setOf("completed", "idle")
    }
}

/**
 * Show the "排队 / 立即发送" composer mode toggle whenever a turn is running,
 * a background task is active (e.g. Antigravity `desktop_background` where new
 * messages naturally queue), or Antigravity already holds queued messages.
 */
internal fun shouldOfferQueueSendToggle(
    backend: String,
    executionStatus: String,
    hasAntigravityQueue: Boolean,
): Boolean = isTurnBusyStatus(executionStatus) ||
    isBackgroundTaskStatus(executionStatus) ||
    (backend == "antigravity" && hasAntigravityQueue)

/**
 * Thread-scoped runtime errors (codex.error / agent.error) must not pop up a
 * global modal dialog or unthrottled notification while a workflow can still
 * recover; only connector-level terminal errors without a thread do.
 */
internal fun shouldShowGlobalErrorDialogForEvent(
    threadId: String?,
    terminal: Boolean,
    willRetry: Boolean,
    currentLiveStatus: String?,
): Boolean = threadId.isNullOrBlank() && terminal && !willRetry && (currentLiveStatus == null || !isTurnBusyStatus(currentLiveStatus))

/** A send the Claude desktop refused because its composer held a draft; the phone can offer to clear it and send. */
internal fun isDesktopDraftBlocked(item: QueuedInstruction): Boolean =
    canRetryQueuedInstruction(item) && item.reason?.contains("输入框里有未发送的草稿") == true
