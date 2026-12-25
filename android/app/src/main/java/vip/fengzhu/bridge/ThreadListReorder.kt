package vip.fengzhu.bridge

import org.json.JSONArray
import org.json.JSONObject

/**
 * User-defined manual order for a single `(connectorId, agentTab)` list on this
 * phone, saved after dragging a conversation row to a new position.
 */
data class CustomThreadOrder(
    val ids: List<String> = emptyList(),
    val updatedAt: Long = 0L,
)

fun customThreadOrderKey(connectorId: String?, tab: String): String =
    "${connectorId.orEmpty()}|$tab"

/**
 * Merges a user's manual drag order into [base] using slot-preserving ordering:
 * - Threads in [freshUrgentIds] (such as a failed send that happened AFTER the
 *   user's last drag) always rise to the very top in [base] order so critical
 *   alerts are never hidden.
 * - Brand-new threads not present in [custom] stay at their natural [base] slot
 *   instead of being pushed to the bottom.
 * - All remaining threads present in [custom] keep their exact dragged order.
 */
fun applyCustomThreadOrder(
    base: List<ThreadSummary>,
    custom: CustomThreadOrder?,
    freshUrgentIds: Set<String> = emptySet(),
): List<ThreadSummary> {
    if (custom == null || custom.ids.isEmpty() || base.size <= 1) return base
    val rank = HashMap<String, Int>(custom.ids.size)
    custom.ids.forEachIndexed { idx, id -> rank.putIfAbsent(id, idx) }

    val freshUrgent = if (freshUrgentIds.isEmpty()) emptyList() else base.filter { it.id in freshUrgentIds }
    val rest = if (freshUrgent.isEmpty()) base else base.filterNot { it.id in freshUrgentIds }

    val knownSorted = rest
        .filter { it.id in rank }
        .sortedBy { rank[it.id] ?: Int.MAX_VALUE }
    if (knownSorted.isEmpty()) return base

    val result = ArrayList<ThreadSummary>(base.size)
    result.addAll(freshUrgent)
    var knownCursor = 0
    for (item in rest) {
        if (item.id in rank) {
            result.add(knownSorted[knownCursor++])
        } else {
            result.add(item)
        }
    }
    return result
}

/**
 * Three-band result of ordering a flat chat list (WeChat / Codex):
 * - [top]: active / attention-worthy highlights (failed, sending, waiting,
 *   just-completed unread, running/background) — ALWAYS rendered first.
 * - [pinned]: remaining pinned chats, preserving the user's manual drag order.
 * - [unpinned]: remaining unpinned chats, with freshly active chats rising to
 *   the top of this band and older manually-dragged chats keeping their order.
 */
data class FlatOrderedBands(
    val top: List<ThreadSummary>,
    val pinned: List<ThreadSummary>,
    val unpinned: List<ThreadSummary>,
) {
    val all: List<ThreadSummary> get() = top + pinned + unpinned
}

/**
 * Computes thread IDs that had new activity after [custom]'s last manual drag,
 * so they rise to their natural priority/recency position instead of staying
 * pinned to a stale pre-drag slot.
 */
fun freshActivityThreadIds(
    threads: List<ThreadSummary>,
    custom: CustomThreadOrder?,
    sendingAt: Map<String, Long> = emptyMap(),
    failedAt: Map<String, Long> = emptyMap(),
): Set<String> {
    if (custom == null) return emptySet()
    val cutoff = custom.updatedAt
    val out = HashSet<String>()
    for (thread in threads) {
        if (threadActivityTime(thread) > cutoff ||
            (sendingAt[thread.id] ?: 0L) > cutoff ||
            (failedAt[thread.id] ?: 0L) > cutoff
        ) {
            out.add(thread.id)
        }
    }
    return out
}

/**
 * Splits [threads] into the three WeChat/Codex bands ([top], [pinned], [unpinned])
 * and applies [custom] independently within each band. Highlights ([highlights])
 * are never pulled down below pinned or older conversations by an earlier drag.
 */
fun buildFlatOrderedBands(
    threads: List<ThreadSummary>,
    highlights: List<ThreadSummary>,
    custom: CustomThreadOrder?,
    completionSortEnabled: Boolean = false,
    knownCompletions: Map<String, Long> = emptyMap(),
    freshFailedIds: Set<String> = emptySet(),
    freshActivityIds: Set<String> = emptySet(),
): FlatOrderedBands {
    val ids = threads.mapTo(HashSet()) { it.id }
    val baseTop = highlights.filter { it.id in ids }.distinctBy { it.id }
    val topIds = baseTop.mapTo(HashSet()) { it.id }
    val remaining = threads.filterNot { it.id in topIds }
    val basePinned = if (completionSortEnabled) {
        sortPinsByCompletion(sortPinnedThreadSummaries(remaining), knownCompletions)
    } else {
        remaining
            .filter { it.pinned }
            .sortedWith(
                compareBy<ThreadSummary> { if (it.pinOrder >= 0) it.pinOrder else Int.MAX_VALUE }
                    .thenByDescending(::threadActivityTime),
            )
    }
    val baseUnpinned = remaining
        .filterNot { it.pinned }
        .sortedWith(newestMinuteFirst(::threadActivityTime))

    if (completionSortEnabled || custom == null || custom.ids.isEmpty()) {
        return FlatOrderedBands(baseTop, basePinned, baseUnpinned)
    }
    val freshRecent = freshFailedIds + freshActivityIds
    return FlatOrderedBands(
        top = applyCustomThreadOrder(baseTop, custom, freshRecent),
        pinned = applyCustomThreadOrder(basePinned, custom, freshFailedIds),
        unpinned = applyCustomThreadOrder(baseUnpinned, custom, freshRecent),
    )
}

/** Moves the element at [fromIndex] to [toIndex], returning a new list (or unchanged if out of bounds). */
fun moveThreadId(ids: List<String>, fromIndex: Int, toIndex: Int): List<String> {
    if (fromIndex == toIndex || fromIndex !in ids.indices || toIndex !in ids.indices) return ids
    val mutable = ids.toMutableList()
    val moved = mutable.removeAt(fromIndex)
    mutable.add(toIndex, moved)
    return mutable
}

/** Drops a single [threadId] from [custom] (e.g. after pinning/unpinning so its new pin slot applies). */
fun removeThreadFromCustomOrder(custom: CustomThreadOrder?, threadId: String): CustomThreadOrder? {
    if (custom == null || threadId !in custom.ids) return custom
    val remaining = custom.ids.filterNot { it == threadId }
    return if (remaining.size <= 1) null else custom.copy(ids = remaining)
}

/** Drops multiple [threadIds] from [custom] (e.g. once desktop pin order has synced cleanly). */
fun removeThreadsFromCustomOrder(custom: CustomThreadOrder?, threadIds: Collection<String>): CustomThreadOrder? {
    if (custom == null || threadIds.isEmpty()) return custom
    val drop = threadIds.toHashSet()
    if (custom.ids.none { it in drop }) return custom
    val remaining = custom.ids.filterNot { it in drop }
    return if (remaining.size <= 1) null else custom.copy(ids = remaining)
}

/**
 * Builds the thread IDs to store in [CustomThreadOrder] after a drag in [draggedSection].
 *
 * On desktop-mirrored pin tabs (`codex`, `claude`, `antigravity`, `hermes`, `dsh`),
 * dragging an unpinned or recent row must not snapshot pinned IDs into local
 * [CustomThreadOrder]; otherwise those pinned IDs remain frozen locally and override
 * later pin reorders performed on the desktop.
 */
fun buildCommittedCustomOrderIds(
    tab: String,
    draggedSection: String,
    pinnedSection: String,
    topIds: List<String>,
    pinnedIds: List<String>,
    unpinnedIds: List<String>,
    allPinnedIds: Set<String> = pinnedIds.toSet(),
): List<String> {
    val includePinned = draggedSection == pinnedSection || tab !in DESKTOP_MIRRORED_PIN_TABS
    return buildList {
        if (includePinned) {
            addAll(topIds)
            addAll(pinnedIds)
            addAll(unpinnedIds)
        } else {
            addAll(topIds.filterNot { it in allPinnedIds })
            addAll(unpinnedIds.filterNot { it in allPinnedIds })
        }
    }.distinct()
}

/**
 * Returns the pinned thread IDs to drop from local [CustomThreadOrder] when an
 * authoritative desktop pin snapshot ([nextPins]) arrives.
 *
 * - Keeps the optimistic phone drag order while a phone-initiated
 *   `thread.pin.reorder` is in flight ([hasPendingReorder]).
 * - On the initial desktop snapshot ([previousPins] == null) or any desktop
 *   membership/order change ([previousPins] != [nextPins]), clears pinned IDs
 *   so desktop's authoritative pin order wins immediately while keeping
 *   unpinned manual order intact.
 */
fun desktopPinCustomOrderIdsToClear(
    previousPins: List<String>?,
    nextPins: List<String>,
    knownPinnedIds: Collection<String>,
    hasPendingReorder: Boolean,
): Set<String> {
    if (hasPendingReorder) return emptySet()
    if (previousPins != null && previousPins == nextPins) return emptySet()
    return buildSet {
        addAll(nextPins)
        previousPins?.let(::addAll)
        addAll(knownPinnedIds)
    }
}

/**
 * Relative move needed to reproduce a single-item drag in a desktop pinned list.
 * [position] is `"before"` when [threadId] moved above [targetId] and `"after"`
 * when [threadId] moved below [targetId].
 */
data class PinReorderMove(
    val threadId: String,
    val targetId: String,
    val position: String,
    val orderedIds: List<String>,
)

/**
 * Computes the single-item desktop pin reorder command for dragging a row from
 * [beforeIds] into [afterIds]. Returns `null` when fewer than 2 items exist,
 * the order did not change, or the lists do not contain the same thread set.
 */
fun computePinReorderMove(
    beforeIds: List<String>,
    afterIds: List<String>,
    preferredMovedId: String? = null,
): PinReorderMove? {
    if (beforeIds.size < 2 || beforeIds.size != afterIds.size || beforeIds == afterIds) return null
    val beforeUnique = beforeIds.distinct()
    val afterUnique = afterIds.distinct()
    if (beforeUnique.size != beforeIds.size || afterUnique.size != afterIds.size) return null
    if (beforeUnique.toSet() != afterUnique.toSet()) return null

    fun isSingleMoveCandidate(id: String): Boolean {
        val oldIdx = beforeIds.indexOf(id)
        val newIdx = afterIds.indexOf(id)
        if (oldIdx < 0 || newIdx < 0 || oldIdx == newIdx) return false
        return beforeIds.filterNot { it == id } == afterIds.filterNot { it == id }
    }

    val movedId = when {
        preferredMovedId != null && isSingleMoveCandidate(preferredMovedId) -> preferredMovedId
        else -> {
            val candidates = afterIds.filter(::isSingleMoveCandidate)
            // For an adjacent 2-item swap (A, B -> B, A) both items qualify;
            // prefer the one that moved upward ("before") so the target is unambiguous.
            candidates.firstOrNull { afterIds.indexOf(it) < beforeIds.indexOf(it) }
                ?: candidates.firstOrNull()
                ?: return null
        }
    }

    val beforeIdx = beforeIds.indexOf(movedId)
    val afterIdx = afterIds.indexOf(movedId)
    val (position, targetId) = if (afterIdx < beforeIdx) {
        "before" to (afterIds.getOrNull(afterIdx + 1) ?: return null)
    } else {
        "after" to (afterIds.getOrNull(afterIdx - 1) ?: return null)
    }
    return PinReorderMove(
        threadId = movedId,
        targetId = targetId,
        position = position,
        orderedIds = afterIds,
    )
}

internal fun parseCustomThreadOrdersJson(raw: String?): Map<String, CustomThreadOrder> {
    if (raw.isNullOrBlank()) return emptyMap()
    return runCatching {
        val root = JSONObject(raw)
        val out = LinkedHashMap<String, CustomThreadOrder>()
        val keys = root.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val obj = root.optJSONObject(key) ?: continue
            val arr = obj.optJSONArray("ids") ?: continue
            val ids = ArrayList<String>(arr.length())
            val seen = HashSet<String>(arr.length())
            for (i in 0 until arr.length()) {
                val id = arr.optString(i).trim()
                if (id.isNotEmpty() && seen.add(id)) ids.add(id)
            }
            if (ids.isNotEmpty()) {
                out[key] = CustomThreadOrder(ids = ids, updatedAt = obj.optLong("updatedAt", 0L).coerceAtLeast(0L))
            }
        }
        out
    }.getOrDefault(emptyMap())
}

internal fun encodeCustomThreadOrdersJson(orders: Map<String, CustomThreadOrder>): String {
    val root = JSONObject()
    for ((key, value) in orders) {
        if (value.ids.isEmpty()) continue
        val arr = JSONArray()
        value.ids.distinct().take(400).forEach { arr.put(it) }
        root.put(key, JSONObject().put("ids", arr).put("updatedAt", value.updatedAt))
    }
    return root.toString()
}
