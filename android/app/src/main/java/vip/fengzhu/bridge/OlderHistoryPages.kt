package vip.fengzhu.bridge

internal data class OlderHistoryOwner(val session: Long, val connector: String, val threadId: String)

internal data class OlderHistoryPage(
    val items: List<HistoryItem>,
    val removed: Set<String>,
    val oldestOrder: Long?,
    val hasMore: Boolean,
    val trimmedBefore: Long?,
)

// Both the relay and a directly connected computer serve at most 100 rows per request.
internal const val OLDER_HISTORY_PAGE_SIZE = 100

/** A page of commands can collapse to a single card. Fetch one additional page in that case. */
internal fun olderHistoryContinuation(before: Long, state: HistoryLoadState, items: List<HistoryItem>, inlineReasoning: Boolean): Long? {
    if (!state.hasMore || state.loading || state.error != null) return null
    val next = state.beforeOrder(items)?.takeIf { it < before } ?: return null
    val added = items.takeWhile { it.order < before }
    return next.takeIf { groupHistoryItems(added, inlineReasoning).size < 12 }
}

/** Decoded older pages already verified by the relay. Room can contain holes and is only a preview. */
internal class OlderHistoryPages(private val maxChars: Long = 4L * 1024 * 1024, private val maxPages: Int = 80) {
    private data class Key(val owner: OlderHistoryOwner, val before: Long)
    private data class Entry(val page: OlderHistoryPage, val chars: Long)
    private val pages = LinkedHashMap<Key, Entry>(16, 0.75f, true)
    private var chars = 0L

    @Synchronized fun get(owner: OlderHistoryOwner, before: Long): OlderHistoryPage? {
        val exact = Key(owner, before)
        pages[exact]?.let { return it.page }
        // The latest window can grow between opens. Reuse its overlap with a verified page.
        val key = pages.entries.lastOrNull { (key, entry) ->
            key.owner == owner && before < key.before && entry.page.oldestOrder?.let { before > it } == true
        }?.key ?: return null
        val page = pages.getValue(key).page
        return page.copy(items = page.items.filter { it.order < before })
    }

    @Synchronized fun put(owner: OlderHistoryOwner, before: Long, page: OlderHistoryPage) {
        val key = Key(owner, before)
        pages.remove(key)?.let { chars -= it.chars }
        val cost = page.items.sumOf { item ->
            256L + item.text.length + item.images.sumOf { it.data.length.toLong() } +
                item.generatedImages.sumOf { it.data.length.toLong() }
        }
        if (cost > maxChars) return
        pages[key] = Entry(page, cost)
        chars += cost
        val iterator = pages.entries.iterator()
        while ((chars > maxChars || pages.size > maxPages) && iterator.hasNext()) {
            chars -= iterator.next().value.chars
            iterator.remove()
        }
    }

    /** A new tail item does not invalidate old pages. Backfill, replacement and pruning do. */
    @Synchronized fun changed(owner: OlderHistoryOwner, rows: Map<String, Long>, trim: Long?) {
        if (rows.isEmpty() && trim == null) return
        removeWhere { key, page ->
            if (key.owner != owner) return@removeWhere false
            val oldest = page.oldestOrder ?: Long.MIN_VALUE
            (trim != null && trim > oldest) || rows.values.any { it < key.before && (!page.hasMore || it >= oldest) } ||
                page.items.any { it.id in rows } || page.removed.any { it in rows }
        }
    }

    @Synchronized fun forget(threadId: String) = removeWhere { key, _ -> key.owner.threadId == threadId }

    @Synchronized fun clear() {
        pages.clear()
        chars = 0
    }

    private fun removeWhere(predicate: (Key, OlderHistoryPage) -> Boolean) {
        val iterator = pages.entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            if (predicate(entry.key, entry.value.page)) {
                chars -= entry.value.chars
                iterator.remove()
            }
        }
    }
}
