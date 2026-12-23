package vip.fengzhu.bridge

import org.json.JSONObject

/** Older connectors report their protocol features but omit their package version. */
internal data class ConnectorCompatibility(
    val version: String? = null,
    val lacksQuestionProtocol: Boolean = false,
    val unsupportedAction: String? = null,
) {
    fun updateReason(platform: String?): String? {
        // Windows 0.2.188 fixes native question targeting. Other platforms
        // don't use that driver; warn there only for a known missing feature.
        val minimum = if (platform == "win32") "0.2.188" else null
        val missing = requiredForMobileAction[unsupportedAction]
        return when {
            version != null && minimum != null && compareVersionNames(version, minimum) < 0 -> "电脑连接器为 $version，本版手机的部分功能需要 $minimum 或更高版本。"
            lacksQuestionProtocol && platform == "win32" -> "这台电脑使用较早的提问协议，无法配合本版手机处理跳过选项。"
            missing != null && (version == null || compareVersionNames(version, missing.second) < 0) ->
                "这台电脑尚不支持${missing.first}。请将连接器更新到 ${missing.second} 或更高版本。"
            else -> null
        }
    }

    fun withCapabilities(meta: JSONObject): ConnectorCompatibility {
        if (!meta.has("dangerousOperationsEnabled") && !meta.has("codexVersion") && !meta.has("connectorVersion")) return this
        val reported = connectorPackageVersion(meta)
        return copy(version = reported ?: version, lacksQuestionProtocol = reported == null && version == null && !meta.has("questionSkip"))
    }
}

private val releaseVersion = Regex("""[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}""")
internal val requiredForMobileAction = mapOf(
    "codex.question.skip" to ("跳过提问" to "0.2.183"),
    "history.image" to ("按需读取历史图片" to "0.2.187"),
    "connector.lightMode" to ("轻量模式" to "0.2.102"),
)
internal fun connectorPackageVersion(report: JSONObject): String? =
    report.optString("connectorVersion").takeIf { releaseVersion.matches(it) }
