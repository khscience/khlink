package vip.fengzhu.bridge

import org.json.JSONObject

/**
 * Codex model route (user 2026-12-18): the PC connector asks the server which
 * model really answers (one tiny read-only request), and keeps Codex's
 * official per-turn notices when a turn was answered by another model.
 */
data class ModelRouteCheck(
    val requested: String,
    val servedModel: String?,
    val verdict: String,
    val note: String?,
    val checkedAt: Long,
)

data class ModelRouteNotice(val threadId: String, val turnId: String?, val text: String, val at: Long)

data class ModelRouteState(
    val running: Boolean = false,
    val last: ModelRouteCheck? = null,
    val error: String? = null,
    val notices: Map<String, List<ModelRouteNotice>> = emptyMap(),
)

/** The connector version that first understands codex.route.check / codex.route.read. */
const val MODEL_ROUTE_CONNECTOR_VERSION = "0.4.18"

internal fun parseModelRouteCheck(json: JSONObject?): ModelRouteCheck? {
    if (json == null || !json.has("verdict")) return null
    return ModelRouteCheck(
        requested = json.optString("requested"),
        servedModel = json.optString("servedModel").takeIf { it.isNotBlank() && it != "null" },
        verdict = json.optString("verdict", "unknown"),
        note = json.optString("note").takeIf { it.isNotBlank() && it != "null" },
        checkedAt = json.optLong("checkedAt"),
    )
}

internal fun parseModelRouteNotice(json: JSONObject?, fallbackThreadId: String? = null): ModelRouteNotice? {
    val text = json?.optString("text").orEmpty()
    val threadId = json?.optString("threadId")?.takeIf { it.isNotBlank() } ?: fallbackThreadId
    if (text.isBlank() || threadId.isNullOrBlank()) return null
    return ModelRouteNotice(threadId, json?.optString("turnId")?.takeIf { it.isNotBlank() && it != "null" }, text, json?.optLong("at") ?: 0L)
}

internal fun ModelRouteState.withNotice(notice: ModelRouteNotice): ModelRouteState {
    val list = notices[notice.threadId].orEmpty()
    if (list.any { it.turnId == notice.turnId && it.text == notice.text }) return this
    return copy(notices = notices + (notice.threadId to (list + notice).takeLast(10)))
}

/** One line under the 检测 button. */
internal fun modelRouteLine(state: ModelRouteState, now: Long = System.currentTimeMillis()): String {
    if (state.running) return "正在检测，大约 20 秒…"
    state.error?.let { return it }
    val last = state.last ?: return "发一条只读的小请求，看服务器实际用哪个模型回答"
    val ago = routeAgo(last.checkedAt, now)
    return when (last.verdict) {
        "ok" -> "正常 · 请求 ${last.requested} → 实际 ${last.servedModel ?: last.requested} · $ago"
        "rerouted" -> "被改道 · 请求 ${last.requested} → 实际 ${last.servedModel ?: "其他模型"} · $ago"
        else -> "无法确认 · ${last.note ?: "没有读到模型名称"} · $ago"
    }
}

internal fun routeAgo(at: Long, now: Long): String {
    if (at <= 0) return ""
    val diff = (now - at).coerceAtLeast(0)
    return when {
        diff < 60_000 -> "刚刚"
        diff < 3_600_000 -> "${diff / 60_000} 分钟前"
        diff < 86_400_000 -> "${diff / 3_600_000} 小时前"
        else -> "${diff / 86_400_000} 天前"
    }
}
