package vip.fengzhu.bridge

import android.util.AtomicFile
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.URLDecoder
import java.security.MessageDigest

/** Older pages only. A current question, queue or permission must always come from the computer. */
internal fun workbenchHistoryFields(route: String): List<String>? = when {
    threadPage.matches(route) -> listOf("items", "hasMore", "oldestOrder", "latestOrder")
    groupPage.matches(route) -> listOf("historyPage", "members", "entries", "limitPerMember", "hasMore")
    else -> null
}

// Historical cursors may use any page size supported by the connector.
private val threadPage = Regex("""/workbench/threads/[^/?#]+/items\?limit=([1-9]\d?|[12]\d{2}|300)&before=(-?\d+)""")
private val groupPage = Regex("""/workbench/groups/[^/?#]+/timeline\?limit=([2-9]\d|[12]\d{2}|300)&detail=1&before=%7B[^&#]+%7D""", RegexOption.IGNORE_CASE)

private fun memberPageKey(base: String, id: String, before: Long) = base + "|" + JSONArray().put(id).put(before)

/** A busy member can move its boundary without invalidating every other member's page. */
internal fun workbenchMemberPageKeys(route: String): Map<String, String> {
    if (!groupPage.matches(route)) return emptyMap()
    val cursors = runCatching { JSONObject(URLDecoder.decode(route.substringAfter("&before="), "UTF-8")) }.getOrNull() ?: return emptyMap()
    val base = route.substringBefore("&before=")
    return cursors.keys().asSequence().filter { cursors.get(it) is Number }.associateWith { id ->
        memberPageKey(base, id, cursors.getLong(id))
    }
}

/** Follow the cursors saved by older app versions. Hidden rows make it unsafe to infer
 * an order from the number of visible messages. An incomplete chain is a cache miss. */
internal fun joinWorkbenchHistoryChunks(
    threadId: String?, before: Long, requested: Int, chunkSize: Int,
    readChunk: (Long) -> JSONObject?,
): JSONObject? {
    if (requested <= chunkSize) return null
    val rowsKey = if (threadId == null) "items" else "entries"
    val chunks = mutableListOf<JSONArray>()
    var cursor = before
    var latest: Any? = null
    var covered = 0
    while (true) {
        val chunk = readChunk(cursor) ?: return null
        val meta = if (threadId == null) chunk else chunk.optJSONObject("member") ?: return null
        if (threadId != null && meta.optString("threadId") != threadId) return null
        val rows = chunk.optJSONArray(rowsKey) ?: return null
        val hasMore = meta.opt("hasMore") as? Boolean ?: return null
        val oldest = (meta.opt("oldestOrder") as? Number)?.toLong()
        if ((oldest != null && oldest >= cursor) || (hasMore && oldest == null)) return null
        if (chunks.isEmpty()) latest = meta.opt("latestOrder")
        chunks.add(rows)
        covered += chunkSize
        if (!hasMore || covered >= requested) {
            val merged = JSONArray()
            for (part in chunks.asReversed()) for (index in 0 until part.length()) merged.put(part.get(index))
            val bounds = JSONObject().put("hasMore", hasMore)
                .put("oldestOrder", oldest ?: if (chunks.size > 1) cursor else JSONObject.NULL).put("latestOrder", latest)
            return if (threadId == null) bounds.put(rowsKey, merged)
                else JSONObject().put("member", bounds.put("threadId", threadId)).put(rowsKey, merged)
        }
        cursor = oldest ?: return null
    }
}

internal data class WorkbenchHistoryRead(val response: String, val fromMemory: Boolean)

internal fun workbenchHistoryPageKeys(route: String, revisionOf: (String) -> Long): Map<String, String> {
    val keys = if (threadPage.matches(route)) {
        val id = URLDecoder.decode(route.substringAfter("/workbench/threads/").substringBefore('/'), "UTF-8")
        mapOf(id to route)
    } else workbenchMemberPageKeys(route)
    return keys.mapValues { (id, key) ->
        val revision = revisionOf(id)
        if (revision == 0L) key else "$key|revision=$revision"
    }
}

internal class WorkbenchHistoryPages(
    private val directory: File,
    private val crypto: CryptoStore,
    private val revisions: SharedPreferences,
) {
    private val maxBytes = 48L * 1024 * 1024
    private val maxAge = 7L * 24 * 60 * 60 * 1000

    // Keep the actual older pages when Android recreates the workbench WebView.
    // Store compact JSON rather than retaining the whole deserialized conversation.
    private data class SavedPage(val json: String, val savedAt: Long)
    private val recent = object : android.util.LruCache<String, SavedPage>(8 * 1024 * 1024) {
        override fun sizeOf(key: String, value: SavedPage) = (key.length + value.json.length) * 2 + 64
    }

    private fun digest(value: String) = CryptoStore.b64Url(MessageDigest.getInstance("SHA-256").digest(value.toByteArray()))
    private fun file(scope: String, route: String) = File(directory, digest("$scope|$route"))

    private fun revisionKey(connector: String, threadId: String) = digest(JSONArray().put(connector).put(threadId).toString())

    @Synchronized
    fun pageKeys(connector: String, route: String): Map<String, String> =
        workbenchHistoryPageKeys(route) { revisions.getLong(revisionKey(connector, it), 0) }

    // A rebuilt log can reuse the same order numbers for different messages.
    // An old request holds its original version even if it finishes after the rebuild.
    @Synchronized
    fun invalidate(connector: String, threadId: String, changedAt: Long) {
        val key = revisionKey(connector, threadId)
        if (changedAt > 0 && revisions.getLong("$key:at", 0) == changedAt) return
        revisions.edit().putLong(key, revisions.getLong(key, 0) + 1).putLong("$key:at", changedAt).apply()
    }

    @Synchronized
    fun read(scope: String, route: String, keys: Map<String, String>): WorkbenchHistoryRead? {
        if (scope.isEmpty() || workbenchHistoryFields(route) == null) return null
        var fromMemory = true
        fun get(key: String) = readPage(scope, key) { fromMemory = false }
        if (keys.isEmpty()) return null
        val group = groupPage.matchEntire(route)
        val page = if (group != null) {
            val limit = group.groupValues[1].toInt()
            val base = route.substringBefore("&before=")
            val legacyBase = base.substringBefore("?limit=") + "?limit=40&detail=1"
            val cursors = JSONObject(URLDecoder.decode(route.substringAfter("&before="), "UTF-8"))
            val members = JSONArray()
            val entries = JSONArray()
            var hasMore = false
            for ((id, key) in keys) {
                val saved = get(key) ?: run {
                    val before = cursors.getLong(id)
                    val revision = key.removePrefix(memberPageKey(base, id, before))
                    joinWorkbenchHistoryChunks(id, before, limit, 40) { cursor ->
                        get(memberPageKey(legacyBase, id, cursor) + revision)
                    }
                } ?: continue
                val member = saved.optJSONObject("member") ?: continue
                val rows = saved.optJSONArray("entries") ?: continue
                if (member.optString("threadId") != id) continue
                members.put(member)
                hasMore = hasMore || member.optBoolean("hasMore")
                for (i in 0 until rows.length()) entries.put(rows.get(i))
            }
            if (members.length() == 0) return null
            JSONObject().put("historyPage", true).put("members", members).put("entries", entries)
                .put("limitPerMember", limit).put("hasMore", hasMore).put("cachePartial", members.length() != keys.size)
        } else {
            val key = keys.values.single()
            get(key) ?: run {
                val match = threadPage.matchEntire(route) ?: return null
                val before = match.groupValues[2].toLongOrNull() ?: return null
                val legacyBase = route.substringBefore("?limit=") + "?limit=80&before="
                val revision = key.removePrefix(route)
                joinWorkbenchHistoryChunks(null, before, match.groupValues[1].toInt(), 80) { cursor ->
                    get(legacyBase + cursor + revision)
                }
            } ?: return null
        }
        return WorkbenchHistoryRead(JSONObject().put("value", page).toString(), fromMemory)
    }

    private fun readPage(scope: String, key: String, onDiskRead: () -> Unit): JSONObject? {
        val memoryKey = "$scope|$key"
        val cached = recent.get(memoryKey)
        if (cached != null) {
            if (System.currentTimeMillis() - cached.savedAt in 0..maxAge) return JSONObject(cached.json)
            recent.remove(memoryKey)
        }
        val file = file(scope, key)
        if (!file.isFile || System.currentTimeMillis() - file.lastModified() !in 0..maxAge) return null
        onDiskRead()
        return try {
            val encoded = AtomicFile(file).openRead().bufferedReader().use { it.readText() }
            val separator = encoded.indexOf('\n')
            require(separator > 0)
            crypto.decrypt("workbench.history", scope, file.name, encoded.substring(0, separator), encoded.substring(separator + 1)).also {
                recent.put(memoryKey, SavedPage(it.toString(), file.lastModified()))
            }
        } catch (_: Exception) {
            AtomicFile(file).delete()
            null
        }
    }

    @Synchronized
    fun save(scope: String, route: String, response: String, keys: Map<String, String>) {
        val fields = workbenchHistoryFields(route) ?: return
        if (scope.isEmpty() || response.length > 3 * 1024 * 1024) return
        val value = JSONObject(response).optJSONObject("value") ?: return
        if (!value.has("hasMore")) return
        if (!directory.isDirectory && !directory.mkdirs()) throw IOException("历史缓存目录不可用")
        if (groupPage.matches(route)) {
            if (!value.optBoolean("historyPage")) return
            val members = value.optJSONArray("members") ?: return
            val entries = value.optJSONArray("entries") ?: return
            val byMember = HashMap<String, JSONArray>()
            for (i in 0 until entries.length()) {
                val row = entries.optJSONObject(i) ?: continue
                byMember.getOrPut(row.optString("threadId")) { JSONArray() }.put(row)
            }
            for (i in 0 until members.length()) {
                val member = members.optJSONObject(i) ?: continue
                val id = member.optString("threadId")
                val key = keys[id] ?: continue
                writePage(scope, key, JSONObject().put("member", member).put("entries", byMember[id] ?: JSONArray()))
            }
        } else {
            if (value.optJSONArray("items") == null) return
            writePage(scope, keys.values.single(), JSONObject().apply {
                for (key in fields) if (value.has(key)) put(key, value.get(key))
            })
        }
        val now = System.currentTimeMillis()
        var bytes = 0L
        for (entry in directory.listFiles().orEmpty().sortedByDescending { it.lastModified() }) {
            if (now - entry.lastModified() > maxAge || bytes + entry.length() > maxBytes) entry.delete()
            else bytes += entry.length()
        }
    }

    private fun writePage(scope: String, key: String, page: JSONObject) {
        val file = file(scope, key)
        recent.put("$scope|$key", SavedPage(page.toString(), System.currentTimeMillis()))
        val (nonce, ciphertext) = crypto.encrypt("workbench.history", scope, file.name, page)
        val atomic = AtomicFile(file)
        val output = atomic.startWrite()
        try {
            output.write(nonce.toByteArray())
            output.write(10)
            output.write(ciphertext.toByteArray())
            atomic.finishWrite(output)
        } catch (e: Exception) {
            atomic.failWrite(output)
            throw e
        }
    }

    @Synchronized
    fun clear() {
        recent.evictAll()
        if (directory.exists()) {
            directory.listFiles().orEmpty().forEach { it.deleteRecursively() }
            directory.deleteRecursively()
        }
        revisions.edit().clear().commit()
    }
}
