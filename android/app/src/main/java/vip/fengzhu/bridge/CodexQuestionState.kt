package vip.fengzhu.bridge

import org.json.JSONObject

/** Attention to an unanswered question, independent of whether Codex is executing tools. */
data class CodexQuestionState(
    val threadId: String, val questions: List<CodexQuestion>, val itemId: String,
    val askedAt: Long, val updatedAt: Long, val turnId: String? = null,
) {
    val pending: Boolean get() = questions.isNotEmpty()
}

/** The state event may precede the matching history row, including after reconnect. */
internal fun withPendingQuestion(history: List<HistoryItem>, state: CodexQuestionState?): List<HistoryItem> {
    if (state == null || !state.pending) return history
    val shown = history.filter { it.type == "codexQuestion" }.flatMap { it.questions }.map { it.id }.toSet()
    val missing = state.questions.filterNot { it.id in shown }
    if (missing.isEmpty()) return history
    val same = history.indexOfLast { it.type == "codexQuestion" && it.id == state.itemId }
    if (same >= 0) return history.toMutableList().apply {
        this[same] = this[same].copy(questions = this[same].questions + missing)
    }
    val id = state.itemId.takeIf { it.isNotBlank() && history.none { row -> row.id == it } } ?: "pending-question:${missing.first().id}"
    return history + HistoryItem(id, state.askedAt, "codexQuestion", "", null, false, createdAt = state.askedAt, questions = missing)
}

internal fun parseCodexQuestionState(threadId: String, payload: JSONObject?): CodexQuestionState? {
    payload ?: return null
    val at = payload.optLong("updatedAt", payload.optLong("askedAt"))
    if (at <= 0) return null
    val questions = if (payload.optBoolean("pending", true)) parseCodexQuestions(payload.optJSONArray("questions")) else emptyList()
    return CodexQuestionState(threadId, questions, payload.optString("itemId"), payload.optLong("askedAt"), at,
        payload.optString("turnId").takeIf { it.isNotBlank() && it != "null" })
}

internal fun mergeCodexQuestionState(previous: CodexQuestionState?, next: CodexQuestionState): CodexQuestionState {
    if (next.updatedAt <= 0) return previous ?: next.copy(questions = emptyList())
    if (previous != null && (next.updatedAt < previous.updatedAt ||
        next.updatedAt == previous.updatedAt && !previous.pending && next.pending)) return previous
    return next
}

internal fun codexQuestionDisplayStatus(executionStatus: String, question: CodexQuestionState?): String =
    if (question?.pending == true && (isTurnBusyStatus(executionStatus) || isCompactingThreadStatus(executionStatus))) "waiting_answer" else executionStatus

internal fun shouldAlertCodexQuestion(askedAt: Long, liveSince: Long, notify: Boolean) = notify && askedAt >= liveSince

internal fun codexQuestionNoticeKey(namespace: String, id: String): String = "codexQuestionNotice:" +
    java.security.MessageDigest.getInstance("SHA-256").digest("$namespace|$id".toByteArray()).joinToString("") { "%02x".format(it) }

internal fun unannouncedCodexQuestions(state: CodexQuestionState, namespace: String, wasAnnounced: (String) -> Boolean): List<CodexQuestion> =
    state.questions.filter { !wasAnnounced(codexQuestionNoticeKey(namespace, it.id)) }

/** Queue acceptance is not an answer receipt. Only real history or a successful
 * steer/start can turn the question into "已回答". Keep uncertain rows blocked
 * until the user checks or removes the existing send, avoiding duplicate replies. */
internal fun confirmedCodexAnswers(history: List<HistoryItem>, outgoing: List<QueuedInstruction>): Map<String, String> =
    (outgoing.filter { it.state in setOf("started", "steered") }.map { it.text } + history.map { it.text })
        .flatMap(::parseQuestionReplies).associate { it.id to it.answer }

internal data class PendingCodexAnswer(val label: String, val failedIds: List<String> = emptyList())

internal fun pendingCodexAnswers(outgoing: List<QueuedInstruction>): Map<String, PendingCodexAnswer> = buildMap {
    for (item in outgoing) {
        if (item.state in setOf("started", "steered", "cancelled")) continue
        val label = when (item.state) {
            "uncertain" -> "回答是否送达尚未确认，请检查对话；不会自动重发"
            "failed" -> "上次回答未送达"
            "pending", "desktop_queued" -> "回答仍在电脑队列中，尚未送达当前任务"
            else -> "正在发送回答…"
        }
        for (reply in parseQuestionReplies(item.text)) {
            val previous = get(reply.id)
            if (item.state != "failed") put(reply.id, PendingCodexAnswer(label))
            else if (previous == null || previous.failedIds.isNotEmpty()) {
                put(reply.id, PendingCodexAnswer(label, previous?.failedIds.orEmpty() + item.id))
            }
        }
    }
}

/** An option answer is an explicit send-now action, independent of stale
 * running badges or a live-question snapshot cleared at turn completion. */
internal fun submitCodexQuestionAnswer(question: CodexQuestion, answer: String,
    outgoing: List<QueuedInstruction>, sendNow: (String) -> Boolean): Boolean {
    if (answer.isBlank() || question.id in pendingCodexAnswers(outgoing) ||
        question.id in confirmedCodexAnswers(emptyList(), outgoing)) return false
    return sendNow(questionReplyText(question, answer))
}

// Group only questions from the same native async call; unrelated calls must
// never be bundled together just because they arrived in the same snapshot.
private val asyncQuestionId = Regex("""^\[\s*"request_user_input_async"\s*,\s*("(?:\\.|[^"\\])*")\s*,\s*(\d+)\s*]$""")
internal fun codexQuestionGroups(questions: List<CodexQuestion>): List<List<CodexQuestion>> =
    questions.groupBy { q -> asyncQuestionId.matchEntire(q.id)?.groupValues?.get(1) ?: "single:${q.id}" }.values.toList()

internal fun submitCodexQuestionAnswers(questions: List<CodexQuestion>, answers: Map<String, String>,
    outgoing: List<QueuedInstruction>, sendNow: (String) -> Boolean): Boolean {
    if (questions.size < 2 || questions.size > 8 || codexQuestionGroups(questions).size != 1 ||
        questions.map { it.id }.distinct().size != questions.size || questions.any { answers[it.id].isNullOrBlank() }) return false
    val matches = questions.map { asyncQuestionId.matchEntire(it.id) ?: return false }
    if (matches.map { it.groupValues[2].toIntOrNull() } != questions.indices.toList()) return false
    val blocked = pendingCodexAnswers(outgoing).keys + confirmedCodexAnswers(emptyList(), outgoing).keys
    if (questions.any { it.id in blocked }) return false
    return sendNow(questionRepliesText(questions, answers.mapValues { it.value.trim() }))
}

/** A desktop prompt answered from the phone stays closed while the computer
 * handles the answer; a different question (another request id) shows again. */
internal fun desktopPromptAnswered(answeredRequestId: String?, waitingRequestId: String?): Boolean =
    answeredRequestId != null && (waitingRequestId == null || waitingRequestId == answeredRequestId)
