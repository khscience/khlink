package vip.fengzhu.bridge

import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private const val ANTIGRAVITY_USAGE_STALE_MS = 30 * 60_000L

data class AntigravityQuotaWindow(
    val remainingPercent: Int? = null,
    val resetsAt: Long? = null,
    val observedAt: Long? = null,
    val stale: Boolean = false,
    val lastKnownRemainingPercent: Int? = null,
)

data class AntigravityQuotaGroup(
    val id: String,
    val name: String,
    val fiveHour: AntigravityQuotaWindow? = null,
    val sevenDay: AntigravityQuotaWindow? = null,
)

data class AntigravityUsage(
    val groups: List<AntigravityQuotaGroup> = emptyList(),
    val plan: String? = null,
    val credits: Int? = null,
    val observedAt: Long = 0L,
    val updatedAt: Long = 0L,
    val refreshResultAt: Long = 0L,
    val refreshUnavailableReason: String? = null,
)

fun AntigravityQuotaWindow.displayAt(now: Long): AntigravityQuotaWindow {
    val resetPassed = resetsAt != null && observedAt != null && observedAt < resetsAt && now >= resetsAt
    val expired = observedAt != null && now - observedAt > ANTIGRAVITY_USAGE_STALE_MS
    val effectiveStale = stale || resetPassed || expired
    val fallback = lastKnownRemainingPercent ?: remainingPercent
    return copy(
        remainingPercent = if (effectiveStale) null else remainingPercent,
        lastKnownRemainingPercent = if (effectiveStale) fallback else lastKnownRemainingPercent,
        resetsAt = resetsAt?.takeIf { it > now },
        stale = effectiveStale,
    )
}

fun AntigravityQuotaWindow?.remainingLabel(now: Long = System.currentTimeMillis()): String {
    val window = this?.displayAt(now) ?: return "暂无"
    window.remainingPercent?.let { return "剩余 $it%" }
    window.lastKnownRemainingPercent?.let { return "上次 $it%" }
    return "暂无"
}

fun AntigravityUsage.displayAt(now: Long): AntigravityUsage = copy(
    groups = groups.map { group ->
        group.copy(
            fiveHour = group.fiveHour?.displayAt(now),
            sevenDay = group.sevenDay?.displayAt(now),
        )
    }
)

fun AntigravityUsage.freshnessLabel(now: Long = System.currentTimeMillis()): String {
    if (observedAt <= 0L) return "点右侧刷新获取反重力用量"
    val diff = (now - observedAt).coerceAtLeast(0L)
    val clock = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(observedAt))
    val relative = when {
        diff < 60_000L -> "刚刚更新"
        diff < 3_600_000L -> "${diff / 60_000L} 分钟前更新"
        diff < 86_400_000L -> "${diff / 3_600_000L} 小时前更新"
        else -> "${diff / 86_400_000L} 天前更新"
    }
    return "$relative ($clock)"
}

fun AntigravityUsage.refreshHelp(): String =
    refreshUnavailableReason?.takeIf { it.isNotBlank() }
        ?: "暂时无法从电脑读取反重力剩余用量，请确认电脑上的反重力已打开且未锁屏。"

internal fun parseAntigravityUsage(value: JSONObject?): AntigravityUsage? {
    value ?: return null
    fun window(obj: JSONObject?): AntigravityQuotaWindow? {
        obj ?: return null
        val rem = obj.opt("remainingPercent").let { if (it is Number) it.toInt().coerceIn(0, 100) else null }
        val last = obj.opt("lastKnownRemainingPercent").let { if (it is Number) it.toInt().coerceIn(0, 100) else null }
        val reset = obj.opt("resetsAt").let { if (it is Number && it.toLong() > 0) it.toLong() else null }
        val obs = obj.opt("observedAt").let { if (it is Number && it.toLong() > 0) it.toLong() else null }
        return AntigravityQuotaWindow(
            remainingPercent = rem,
            resetsAt = reset,
            observedAt = obs,
            stale = obj.optBoolean("stale"),
            lastKnownRemainingPercent = last,
        )
    }
    val groupsArr = value.optJSONArray("groups")
    val groups = buildList {
        if (groupsArr != null) {
            for (i in 0 until groupsArr.length()) {
                val g = groupsArr.optJSONObject(i) ?: continue
                val id = g.optString("id").trim()
                if (id.isEmpty()) continue
                val name = g.optString("name").trim().ifEmpty { id }
                val fh = window(g.optJSONObject("fiveHour"))
                val sd = window(g.optJSONObject("sevenDay"))
                if (fh != null || sd != null) add(AntigravityQuotaGroup(id, name, fh, sd))
            }
        }
    }
    val observedAt = value.optLong("observedAt", 0L).takeIf { it > 0 } ?: value.optLong("updatedAt", 0L).coerceAtLeast(0L)
    val credits = value.opt("credits").let { if (it is Number) it.toInt() else null }
    return AntigravityUsage(
        groups = groups,
        plan = value.optString("plan").takeIf { it.isNotBlank() && it != "null" },
        credits = credits,
        observedAt = observedAt,
        updatedAt = value.optLong("updatedAt", observedAt).coerceAtLeast(0L),
        refreshResultAt = value.optLong("refreshResultAt", 0L).coerceAtLeast(0L),
        refreshUnavailableReason = value.optString("refreshUnavailableReason").takeIf { it.isNotBlank() && it != "null" },
    )
}

internal fun mergeAntigravityUsage(current: AntigravityUsage?, incoming: AntigravityUsage): AntigravityUsage {
    if (current == null) return incoming
    val keepOldGroups = incoming.groups.isEmpty() && current.groups.isNotEmpty()
    val useOldData = keepOldGroups || (incoming.observedAt in 1 until current.observedAt)
    val groups = if (useOldData) current.groups else incoming.groups
    val observedAt = if (useOldData) current.observedAt else maxOf(current.observedAt, incoming.observedAt)
    return AntigravityUsage(
        groups = groups,
        plan = incoming.plan ?: current.plan,
        credits = incoming.credits ?: current.credits,
        observedAt = observedAt,
        updatedAt = maxOf(current.updatedAt, incoming.updatedAt),
        refreshResultAt = maxOf(current.refreshResultAt, incoming.refreshResultAt),
        refreshUnavailableReason = if (incoming.refreshResultAt >= current.refreshResultAt) incoming.refreshUnavailableReason else current.refreshUnavailableReason,
    )
}

internal fun preferredAntigravityGroup(usage: AntigravityUsage?, model: String?): AntigravityQuotaGroup? {
    val groups = usage?.groups.orEmpty()
    if (groups.isEmpty()) return null
    val lower = model.orEmpty().lowercase(Locale.ROOT)
    if (lower.contains("claude") || lower.contains("gpt") || lower.contains("opus") || lower.contains("sonnet") || lower.contains("haiku")) {
        groups.firstOrNull { it.id == "claude_gpt" || it.name.contains("Claude", true) }?.let { return it }
    }
    return groups.firstOrNull { it.id == "gemini" || it.name.contains("Gemini", true) } ?: groups.first()
}
