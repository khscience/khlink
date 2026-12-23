package vip.fengzhu.bridge

// Cover the 300 ms exit transition and a second system dispatch during the
// same return. A newly opened conversation always takes priority.
internal const val LIST_RETURN_GUARD_MS = 650L

internal enum class ConversationBack { Close, CancelRestore, Consume, System }

internal fun conversationBack(
    selected: String?,
    restoring: String?,
    opening: String?,
    leaving: Boolean,
    returningToList: Boolean,
): ConversationBack = when {
    selected != null -> ConversationBack.Close
    restoring != null || opening != null -> ConversationBack.CancelRestore
    leaving || returningToList -> ConversationBack.Consume
    else -> ConversationBack.System
}
