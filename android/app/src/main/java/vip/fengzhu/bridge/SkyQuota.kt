package vip.fengzhu.bridge

import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// Only a reference for the same plan/account. Neither session expiry nor
// the reset time is an estimate of minutes available to Skydive.
internal data class SkyQuota(val pc: String, val at: Long, val windows: List<Window>) {
    data class Window(val label: String, val remaining: Double, val reset: Long)

    fun label(now: Long): String? {
        if (now - at !in -30_000L..180_000L) return null
        return windows.filter { it.reset == 0L || it.reset > now }.joinToString("  ·  ") {
            val reset = if (it.reset == 0L) "" else {
                val pattern = if (it.label == "周") "MM/dd HH:mm" else "HH:mm"
                "（" + SimpleDateFormat(pattern, Locale.CHINA).format(Date(it.reset)) + " 重置）"
            }
            val pct = String.format(Locale.ROOT, "%.1f", it.remaining).removeSuffix(".0")
            "${it.label}剩余 $pct%$reset"
        }.ifEmpty { null }
    }
}

internal fun skyQuotaFrom(pc: String, payload: JSONObject): SkyQuota? {
    if (pc.isBlank() || pc == "null" || payload.optString("accountState") != "ready" ||
        !payload.isNull("error")) return null
    val at = payload.optLong("snapshotAt")
    val limits = payload.optJSONObject("rateLimitsByLimitId")?.optJSONObject("codex")
        ?: payload.optJSONObject("rateLimits") ?: return null
    val windows = listOf("primary", "secondary").mapNotNull { name ->
        val window = limits.optJSONObject(name) ?: return@mapNotNull null
        val label = when (window.optInt("windowDurationMins")) {
            300 -> "5 小时"
            10080 -> "周"
            else -> return@mapNotNull null
        }
        val used = window.optDouble("usedPercent")
        if (used !in 0.0..100.0) return@mapNotNull null
        val reset = window.optLong("resetsAt").let { if (it in 1..9_999_999_999L) it * 1000 else it }
        SkyQuota.Window(label, 100.0 - used, reset)
    }.distinctBy { it.label }
    return if (windows.isEmpty() || at <= 0) null else SkyQuota(pc, at, windows)
}
