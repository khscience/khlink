package vip.fengzhu.bridge

import androidx.compose.ui.graphics.Color
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong

enum class TokenDashboardRange(
    val wire: String,
    val label: String,
    val heroTitle: String,
    val riverTitle: String,
) {
    TODAY("today", "今天", "今日 Token", "今天 24 小时"),
    SEVEN_DAYS("7d", "7 天", "近 7 天 Token", "近 7 天"),
    THIRTY_DAYS("30d", "30 天", "近 30 天 Token", "近 30 天"),
    ALL("all", "全部", "累计 Token", "按月汇总"),
}

data class TokenDashboardAgentSpec(
    val key: String,
    val name: String,
    val shortName: String,
    val color: Color,
)

internal val TOKEN_DASHBOARD_AGENTS = listOf(
    TokenDashboardAgentSpec("codex", "Codex", "Codex", Color(0xFF2A78D6)),
    TokenDashboardAgentSpec("claude", "Claude Code", "Claude", Color(0xFFD9773A)),
    TokenDashboardAgentSpec("antigravity", "反重力", "反重力", Color(0xFF1BAF7A)),
    TokenDashboardAgentSpec("pi", "Pi", "Pi", Color(0xFF0E9AA7)),
    TokenDashboardAgentSpec("hermes", "Hermes", "Hermes", Color(0xFFB862C7)),
    TokenDashboardAgentSpec("dsh", "DeepSeek", "DSH", Color(0xFF6250D6)),
)

internal val TOKEN_DASHBOARD_AGENT_MAP = TOKEN_DASHBOARD_AGENTS.associateBy { it.key }

data class TokenDashboardAgg(
    val input: Long = 0L,
    val cached: Long = 0L,
    val output: Long = 0L,
    val reasoning: Long = 0L,
    val total: Long = 0L,
) {
    val cacheHitPercent: Int?
        get() {
            val denom = input + cached
            return if (denom > 0L) ((cached * 100.0) / denom).roundToInt().coerceIn(0, 100) else null
        }
}

data class TokenDashboardSeriesPoint(
    val label: String,
    val values: Map<String, Long>,
) {
    fun totalFor(agents: List<String>): Long = agents.sumOf { values[it] ?: 0L }
}

data class TokenDashboardProject(
    val name: String,
    val total: Long,
    val agent: String,
)

data class TokenDashboardModel(
    val model: String,
    val agg: TokenDashboardAgg,
)

data class TokenDashboardQuotaWindow(
    val remainingPercent: Double?,
    val resetsAt: Long?,
    val observedAt: Long?,
    /** 0 when the connector does not say. */
    val windowMinutes: Int = 0,
    /** An outdated reading: named as such, never drawn as the current quota. */
    val lastKnownPercent: Double? = null,
)

data class TokenDashboardDualQuota(
    val fiveHour: TokenDashboardQuotaWindow?,
    val sevenDay: TokenDashboardQuotaWindow?,
    val plan: String?,
    val at: Long?,
)

data class TokenDashboardAntigravityGroup(
    val label: String,
    val remainingPercent: Double?,
    val sevenDayRemainingPercent: Double? = null,
    val resetsAt: Long? = null,
)

data class TokenDashboardDshQuota(
    val balance: Double?,
    val currency: String,
    val today: Double?,
    val at: Long?,
)

data class TokenDashboardQuotas(
    val claude: TokenDashboardDualQuota? = null,
    val codex: TokenDashboardDualQuota? = null,
    val antigravityGroups: List<TokenDashboardAntigravityGroup> = emptyList(),
    val dsh: TokenDashboardDshQuota? = null,
) {
    val isEmpty: Boolean
        get() = claude == null && codex == null && antigravityGroups.isEmpty() && dsh?.balance == null
}

data class TokenDashboardLive(
    val perMinute: Long = 0L,
    val spark: List<Long> = emptyList(),
    val running: List<String> = emptyList(),
)

data class TokenDashboardSnapshot(
    val range: String,
    val scanning: Boolean,
    val progressDone: Int,
    val progressTotal: Int,
    val updatedAt: Long,
    val computerName: String,
    val totals: Map<String, TokenDashboardAgg>,
    val yesterdaySameTime: Long,
    val series: List<TokenDashboardSeriesPoint>,
    val nowIndex: Int,
    val projects: List<TokenDashboardProject>,
    val otherProjects: Long,
    val models: List<TokenDashboardModel>,
    val composition: TokenDashboardAgg,
    val heat: List<Long>,
    val live: TokenDashboardLive,
    val quotas: TokenDashboardQuotas,
    val agents: List<String>,
    val agentTotals: Map<String, Long>,
) {
    fun totalFor(rangeKey: String): TokenDashboardAgg = totals[rangeKey] ?: TokenDashboardAgg()
}

data class TokenDashboardUiState(
    val connectorId: String? = null,
    val range: TokenDashboardRange = TokenDashboardRange.TODAY,
    val snapshot: TokenDashboardSnapshot? = null,
    val loading: Boolean = false,
    val refreshing: Boolean = false,
    val error: String? = null,
)

data class TokenGroupedPart(val digits: String, val unit: String)

data class CompositionBucket(
    val name: String,
    val value: Long,
    val fraction: Float,
    val percentText: String,
    val color: Color,
)

data class TokenHeatStats(
    val streak: Int,
    val activeDays: Int,
    val bestDay: Long,
    val activeAverage: Long,
)

internal fun parseTokenDashboardAgg(obj: JSONObject?): TokenDashboardAgg {
    if (obj == null) return TokenDashboardAgg()
    return TokenDashboardAgg(
        input = obj.optLong("input", 0L).coerceAtLeast(0L),
        cached = obj.optLong("cached", 0L).coerceAtLeast(0L),
        output = obj.optLong("output", 0L).coerceAtLeast(0L),
        reasoning = obj.optLong("reasoning", 0L).coerceAtLeast(0L),
        total = obj.optLong("total", 0L).coerceAtLeast(0L),
    )
}

private fun optDoubleOrNull(obj: JSONObject?, key: String): Double? {
    if (obj == null || !obj.has(key) || obj.isNull(key)) return null
    val v = obj.optDouble(key, Double.NaN)
    return if (v.isFinite()) v else null
}

private fun optLongOrNull(obj: JSONObject?, key: String): Long? {
    if (obj == null || !obj.has(key) || obj.isNull(key)) return null
    val v = obj.optLong(key, Long.MIN_VALUE)
    return if (v == Long.MIN_VALUE || v <= 0L) null else v
}

private fun parseQuotaWindow(obj: JSONObject?): TokenDashboardQuotaWindow? {
    if (obj == null) return null
    val rem = optDoubleOrNull(obj, "remainingPercent")
        ?: optDoubleOrNull(obj, "used")?.let { (100.0 - it).coerceIn(0.0, 100.0) }
    val resets = optLongOrNull(obj, "resetsAt")
    val obs = optLongOrNull(obj, "observedAt")
    if (rem == null && resets == null) return null
    return TokenDashboardQuotaWindow(
        remainingPercent = rem?.coerceIn(0.0, 100.0),
        resetsAt = resets,
        observedAt = obs,
        windowMinutes = obj.optInt("windowMinutes", 0),
        lastKnownPercent = optDoubleOrNull(obj, "lastKnownRemainingPercent")?.coerceIn(0.0, 100.0),
    )
}

private fun parseDualQuota(obj: JSONObject?): TokenDashboardDualQuota? {
    if (obj == null) return null
    val h5 = parseQuotaWindow(obj.optJSONObject("fiveHour"))
    val d7 = parseQuotaWindow(obj.optJSONObject("sevenDay"))
    if (h5 == null && d7 == null) return null
    val plan = obj.optString("plan", "").takeIf { it.isNotBlank() && it != "null" }
    return TokenDashboardDualQuota(
        fiveHour = h5,
        sevenDay = d7,
        plan = plan,
        at = optLongOrNull(obj, "at"),
    )
}

/** What a quota tile says under its ring. */
internal fun dashboardQuotaLabel(quota: TokenDashboardDualQuota): String {
    val h5 = quota.fiveHour?.remainingPercent
    val d7 = quota.sevenDay?.remainingPercent
    // A free ChatGPT account has one 30-day window instead of a week.
    val long = if ((quota.sevenDay?.windowMinutes ?: 0) >= 28 * 1440) "月" else "周"
    if (h5 != null && d7 != null) return "5h ${h5.roundToInt()}% · $long ${d7.roundToInt()}%"
    if (h5 != null) return "5h 剩余 ${h5.roundToInt()}%"
    if (d7 != null) return "每${long}剩余 ${d7.roundToInt()}%"
    val last = listOfNotNull(
        quota.fiveHour?.lastKnownPercent?.let { "5h ${it.roundToInt()}%" },
        quota.sevenDay?.lastKnownPercent?.let { "$long ${it.roundToInt()}%" },
    )
    return if (last.isEmpty()) "暂无最新额度" else "上次 " + last.joinToString(" · ")
}

internal fun parseTokenDashboard(json: JSONObject): TokenDashboardSnapshot {
    val totalsObj = json.optJSONObject("totals")
    val totals = buildMap {
        for (k in listOf("today", "7d", "30d", "all")) {
            put(k, parseTokenDashboardAgg(totalsObj?.optJSONObject(k)))
        }
    }
    val seriesArr = json.optJSONArray("series") ?: JSONArray()
    val series = buildList(seriesArr.length()) {
        for (i in 0 until seriesArr.length()) {
            val row = seriesArr.optJSONObject(i) ?: continue
            val values = buildMap {
                for (a in TOKEN_DASHBOARD_AGENTS) {
                    val v = row.optLong(a.key, 0L)
                    if (v > 0L) put(a.key, v)
                }
            }
            add(TokenDashboardSeriesPoint(row.optString("label", ""), values))
        }
    }
    val projectsArr = json.optJSONArray("projects") ?: JSONArray()
    val projects = buildList(projectsArr.length()) {
        for (i in 0 until projectsArr.length()) {
            val p = projectsArr.optJSONObject(i) ?: continue
            add(
                TokenDashboardProject(
                    name = p.optString("name", "（未知目录）"),
                    total = p.optLong("total", 0L).coerceAtLeast(0L),
                    agent = p.optString("agent", ""),
                )
            )
        }
    }
    val modelsArr = json.optJSONArray("models") ?: JSONArray()
    val models = buildList(modelsArr.length()) {
        for (i in 0 until modelsArr.length()) {
            val m = modelsArr.optJSONObject(i) ?: continue
            add(
                TokenDashboardModel(
                    model = m.optString("model", "（未知模型）"),
                    agg = parseTokenDashboardAgg(m.optJSONObject("agg")),
                )
            )
        }
    }
    val heatArr = json.optJSONArray("heat") ?: JSONArray()
    val heat = List(heatArr.length()) { i -> heatArr.optLong(i, 0L).coerceAtLeast(0L) }
    val liveObj = json.optJSONObject("live")
    val sparkArr = liveObj?.optJSONArray("spark") ?: JSONArray()
    val runningArr = liveObj?.optJSONArray("running") ?: JSONArray()
    val live = TokenDashboardLive(
        perMinute = liveObj?.optLong("perMinute", 0L)?.coerceAtLeast(0L) ?: 0L,
        spark = List(sparkArr.length()) { i -> sparkArr.optLong(i, 0L).coerceAtLeast(0L) },
        running = buildList(runningArr.length()) {
            for (i in 0 until runningArr.length()) {
                val s = runningArr.optString(i, "")
                if (s.isNotBlank()) add(s)
            }
        },
    )
    val qObj = json.optJSONObject("quotas")
    val agGroupsArr = qObj?.optJSONObject("antigravity")?.optJSONArray("groups") ?: JSONArray()
    val agGroups = buildList(agGroupsArr.length()) {
        for (i in 0 until agGroupsArr.length()) {
            val g = agGroupsArr.optJSONObject(i) ?: continue
            val rawName = g.optString("name", "").ifBlank { g.optString("label", "") }
            val h5 = parseQuotaWindow(g.optJSONObject("fiveHour"))
            val d7 = parseQuotaWindow(g.optJSONObject("sevenDay"))
            val rem5 = h5?.remainingPercent ?: optDoubleOrNull(g, "remainingPercent")?.coerceIn(0.0, 100.0)
            val rem7 = d7?.remainingPercent
            val resets = h5?.resetsAt ?: d7?.resetsAt ?: optLongOrNull(g, "resetsAt")
            add(
                TokenDashboardAntigravityGroup(
                    label = rawName.replace(Regex("\\s*/\\s*"), "·"),
                    remainingPercent = rem5,
                    sevenDayRemainingPercent = rem7,
                    resetsAt = resets,
                )
            )
        }
    }
    val dshObj = qObj?.optJSONObject("dsh")
    val dsh = dshObj?.let {
        val bal = optDoubleOrNull(it, "balance")
        if (bal == null) null else TokenDashboardDshQuota(
            balance = bal,
            currency = it.optString("currency", "CNY").ifBlank { "CNY" },
            today = optDoubleOrNull(it, "today"),
            at = optLongOrNull(it, "at"),
        )
    }
    val quotas = TokenDashboardQuotas(
        claude = parseDualQuota(qObj?.optJSONObject("claude")),
        codex = parseDualQuota(qObj?.optJSONObject("codex")),
        antigravityGroups = agGroups,
        dsh = dsh,
    )
    val agentsArr = json.optJSONArray("agents") ?: JSONArray()
    val agents = buildList(agentsArr.length()) {
        for (i in 0 until agentsArr.length()) {
            val a = agentsArr.optString(i, "")
            if (a.isNotBlank()) add(a)
        }
    }
    val agentTotalsObj = json.optJSONObject("agentTotals")
    val agentTotals = buildMap {
        if (agentTotalsObj != null) {
            val keys = agentTotalsObj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = agentTotalsObj.optLong(k, 0L)
                if (v > 0L) put(k, v)
            }
        } else {
            for (a in TOKEN_DASHBOARD_AGENTS) {
                val sum = series.sumOf { it.values[a.key] ?: 0L }
                if (sum > 0L) put(a.key, sum)
            }
        }
    }
    val progressObj = json.optJSONObject("progress")
    return TokenDashboardSnapshot(
        range = json.optString("range", "today"),
        scanning = json.optBoolean("scanning", false),
        progressDone = progressObj?.optInt("done", 0) ?: 0,
        progressTotal = progressObj?.optInt("total", 0) ?: 0,
        updatedAt = json.optLong("updatedAt", System.currentTimeMillis()),
        computerName = json.optString("computerName", ""),
        totals = totals,
        yesterdaySameTime = json.optLong("yesterdaySameTime", 0L).coerceAtLeast(0L),
        series = series,
        nowIndex = json.optInt("nowIndex", max(0, series.size - 1)),
        projects = projects,
        otherProjects = json.optLong("otherProjects", 0L).coerceAtLeast(0L),
        models = models,
        composition = parseTokenDashboardAgg(json.optJSONObject("composition")),
        heat = heat,
        live = live,
        quotas = quotas,
        agents = agents,
        agentTotals = agentTotals,
    )
}

internal fun formatChineseGroupedTokens(raw: Long): List<TokenGroupedPart> {
    val n = raw.coerceAtLeast(0L)
    val yi = n / 100_000_000L
    val wan = (n % 100_000_000L) / 10_000L
    val rem = n % 10_000L
    return when {
        yi > 0L -> listOf(
            TokenGroupedPart(yi.toString(), "亿"),
            TokenGroupedPart(wan.toString().padStart(4, '0'), "万"),
            TokenGroupedPart(rem.toString().padStart(4, '0'), ""),
        )
        wan > 0L -> listOf(
            TokenGroupedPart(wan.toString(), "万"),
            TokenGroupedPart(rem.toString().padStart(4, '0'), ""),
        )
        else -> listOf(TokenGroupedPart(String.format(Locale.US, "%,d", n), ""))
    }
}

internal fun formatCompactChineseTokens(raw: Long): String {
    val n = raw.coerceAtLeast(0L)
    return when {
        n >= 1_000_000_000L -> String.format(Locale.US, "%.1f亿", n / 1e8)
        n >= 100_000_000L -> String.format(Locale.US, "%.2f亿", n / 1e8)
        n >= 1_000_000L -> String.format(Locale.US, "%.0f万", n / 1e4)
        n >= 10_000L -> String.format(Locale.US, "%.1f万", n / 1e4)
        else -> String.format(Locale.US, "%,d", n)
    }
}

internal fun tokenScaleTier(raw: Long): String = when {
    raw >= 1_000_000_000L -> "十亿级"
    raw >= 100_000_000L -> "亿级"
    raw >= 10_000_000L -> "千万级"
    raw >= 1_000_000L -> "百万级"
    else -> ""
}

internal fun formatQuotaResetShort(resetsAt: Long?, nowMs: Long = System.currentTimeMillis()): String {
    if (resetsAt == null || resetsAt <= 0L) return "待刷新"
    val diff = resetsAt - nowMs
    if (diff <= 0L) return "即将重置"
    val mins = (diff / 60_000.0).roundToLong()
    if (mins < 60L) return "${max(1L, mins)}m 后重置"
    val hours = mins / 60L
    val rem = mins % 60L
    if (hours < 24L) return if (rem > 0L) "${hours}h${rem}m 后" else "${hours}h 后重置"
    val cal = java.util.Calendar.getInstance().apply { timeInMillis = resetsAt }
    val month = cal.get(java.util.Calendar.MONTH) + 1
    val day = cal.get(java.util.Calendar.DAY_OF_MONTH)
    val hour = cal.get(java.util.Calendar.HOUR_OF_DAY)
    val minute = cal.get(java.util.Calendar.MINUTE)
    return String.format(Locale.US, "%d/%d %02d:%02d", month, day, hour, minute)
}

internal fun computeCompositionBuckets(agg: TokenDashboardAgg): List<CompositionBucket> {
    val fresh = agg.input.coerceAtLeast(0L)
    val cached = agg.cached.coerceAtLeast(0L)
    val reasoning = min(agg.output.coerceAtLeast(0L), agg.reasoning.coerceAtLeast(0L))
    val visibleOutput = (agg.output.coerceAtLeast(0L) - reasoning).coerceAtLeast(0L)
    val total = max(1L, fresh + cached + visibleOutput + reasoning)
    val raw = listOf(
        Triple("新输入", fresh, Color(0xFF2A78D6)),
        Triple("缓存命中", cached, Color(0xFF1BAF7A)),
        Triple("输出", visibleOutput, Color(0xFFD9773A)),
        Triple("推理", reasoning, Color(0xFF7B5CD6)),
    )
    return raw.map { (name, value, color) ->
        val pct = value * 100.0 / total
        val text = when {
            value == 0L -> "0%"
            pct < 1.0 -> String.format(Locale.US, "%.1f%%", pct)
            else -> "${pct.roundToInt()}%"
        }
        CompositionBucket(name, value, (value.toDouble() / total).toFloat(), text, color)
    }
}

internal fun computeHeatStats(heat: List<Long>): TokenHeatStats {
    var streak = 0
    for (i in heat.indices.reversed()) {
        if (heat[i] > 0L) streak++ else break
    }
    val activeDays = heat.count { it > 0L }
    val best = heat.maxOrNull() ?: 0L
    val sum = heat.sum()
    val avg = if (activeDays > 0) (sum.toDouble() / activeDays).roundToLong() else 0L
    return TokenHeatStats(streak, activeDays, best, avg)
}

internal fun dashboardModelColor(name: String): Color {
    val s = name.lowercase(Locale.US)
    return when {
        "claude" in s -> Color(0xFFD9773A)
        "gemini" in s -> Color(0xFF1BAF7A)
        "deepseek" in s -> Color(0xFF6250D6)
        "gpt" in s || "codex" in s || Regex("\\bo[134]\\b").containsMatchIn(s) -> Color(0xFF2A78D6)
        "glm" in s || "minimax" in s || "qwen" in s -> Color(0xFF0E9AA7)
        else -> Color(0xFF7B8794)
    }
}

internal fun dashboardRingColor(value: Double?, muted: Color): Color = when {
    value == null -> muted.copy(alpha = 0.35f)
    value < 15.0 -> Color(0xFFD94B41)
    value < 35.0 -> Color(0xFFD4821A)
    else -> Color(0xFF158F55)
}

internal fun computeHeatLevel(value: Long, cuts: List<Long>): Int = when {
    value <= 0L -> 0
    cuts.size < 3 -> 1
    value <= cuts[0] -> 1
    value <= cuts[1] -> 2
    value <= cuts[2] -> 3
    else -> 4
}

internal fun computeHeatCuts(heat: List<Long>): List<Long> {
    val positive = heat.filter { it > 0L }.sorted()
    if (positive.isEmpty()) return listOf(1L, 1L, 1L)
    fun q(p: Double) = positive[min(positive.lastIndex, floor(positive.size * p).toInt())]
    return listOf(q(0.25), q(0.50), q(0.75))
}

internal fun yesterdayDeltaPercent(today: Long, yesterdaySameTime: Long): Int? {
    if (yesterdaySameTime <= 0L) return null
    return (((today - yesterdaySameTime) * 100.0) / yesterdaySameTime).roundToInt()
}

// "<1%" for a sliver, so 0.04% next to 100% no longer reads as 1%.
internal fun agentShareText(amount: Long, total: Long): String? {
    if (amount <= 0L || total <= 0L) return null
    val pct = amount * 100.0 / total
    return if (pct < 1.0) "<1%" else "${pct.roundToInt()}%"
}
