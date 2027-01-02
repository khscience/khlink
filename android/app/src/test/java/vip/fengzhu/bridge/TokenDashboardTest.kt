package vip.fengzhu.bridge

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TokenDashboardTest {

    @Test
    fun formatsChineseGroupedAndCompactTokens() {
        val grouped = formatChineseGroupedTokens(766_888_342L)
        assertEquals(
            listOf(
                TokenGroupedPart("7", "亿"),
                TokenGroupedPart("6688", "万"),
                TokenGroupedPart("8342", ""),
            ),
            grouped,
        )
        assertEquals(
            listOf(TokenGroupedPart("2145", "万"), TokenGroupedPart("0012", "")),
            formatChineseGroupedTokens(21_450_012L),
        )
        assertEquals("7.67亿", formatCompactChineseTokens(766_888_342L))
        assertEquals("2145万", formatCompactChineseTokens(21_450_000L))
        assertEquals("12.5万", formatCompactChineseTokens(125_000L))
        assertEquals("980", formatCompactChineseTokens(980L))
        assertEquals("亿级", tokenScaleTier(766_888_342L))
        assertEquals("千万级", tokenScaleTier(21_450_000L))
        assertEquals("", tokenScaleTier(980L))
    }

    @Test
    fun parsesFullDashboardPayloadAndNonOverlappingComposition() {
        val payload = JSONObject().apply {
            put("range", "today")
            put("scanning", false)
            put("updatedAt", 1_795_920_000_000L)
            put("computerName", "DESKTOP-KH")
            put("yesterdaySameTime", 500_000L)
            put("nowIndex", 15)
            put("otherProjects", 12_000L)
            put("totals", JSONObject().put("today", JSONObject().apply {
                put("input", 40_000L)
                put("cached", 900_000L)
                put("output", 60_000L)
                put("reasoning", 15_000L)
                put("total", 1_000_000L)
            }))
            put("composition", JSONObject().apply {
                put("input", 40_000L)
                put("cached", 900_000L)
                put("output", 60_000L)
                put("reasoning", 15_000L)
                put("total", 1_000_000L)
            })
            put("series", JSONArray().put(JSONObject().put("label", "15").put("claude", 700_000L).put("codex", 300_000L)))
            put("projects", JSONArray().put(JSONObject().put("name", "khLink").put("total", 988_000L).put("agent", "claude")))
            put("models", JSONArray().put(JSONObject().put("model", "claude-opus-4-6").put("agg", JSONObject().put("total", 700_000L))))
            put("heat", JSONArray(listOf(0L, 100L, 500L, 1000L)))
            put("live", JSONObject().put("perMinute", 55_000L).put("running", JSONArray(listOf("claude"))))
            put("agents", JSONArray(listOf("codex", "claude")))
            put("agentTotals", JSONObject().put("claude", 700_000L).put("codex", 300_000L))
            put("quotas", JSONObject().apply {
                put("claude", JSONObject().apply {
                    put("fiveHour", JSONObject().put("remainingPercent", 94.0).put("resetsAt", 1_795_930_000_000L))
                    put("sevenDay", JSONObject().put("remainingPercent", 86.0))
                })
                put("codex", JSONObject().apply {
                    put("plan", "pro")
                    put("sevenDay", JSONObject().put("remainingPercent", 7.0))
                })
                put("antigravity", JSONObject().put("groups", JSONArray().put(
                    JSONObject()
                        .put("name", "Claude / GPT")
                        .put("fiveHour", JSONObject().put("remainingPercent", 93.0))
                        .put("sevenDay", JSONObject().put("remainingPercent", 73.0))
                )))
                put("dsh", JSONObject().put("balance", 32.23).put("currency", "CNY").put("today", 0.06))
            })
        }

        val snap = parseTokenDashboard(payload)
        assertEquals("DESKTOP-KH", snap.computerName)
        assertEquals(1_000_000L, snap.totalFor("today").total)
        assertEquals(96, snap.totalFor("today").cacheHitPercent)
        assertEquals(100, yesterdayDeltaPercent(1_000_000L, snap.yesterdaySameTime))
        assertEquals("Claude·GPT", snap.quotas.antigravityGroups[0].label)
        assertEquals(93.0, snap.quotas.antigravityGroups[0].remainingPercent ?: 0.0, 0.001)
        assertEquals(73.0, snap.quotas.antigravityGroups[0].sevenDayRemainingPercent ?: 0.0, 0.001)
        assertEquals(32.23, snap.quotas.dsh?.balance ?: 0.0, 0.001)
        assertEquals(700_000L, snap.agentTotals["claude"])

        val buckets = computeCompositionBuckets(snap.composition)
        assertEquals(4, buckets.size)
        // Fresh 40k + Cached 900k + Visible Output (60k-15k=45k) + Reasoning 15k == 1,000,000
        assertEquals(1_000_000L, buckets.sumOf { it.value })
        assertEquals(45_000L, buckets[2].value)
        assertEquals(15_000L, buckets[3].value)

        val stats = computeHeatStats(snap.heat)
        assertEquals(3, stats.streak)
        assertEquals(3, stats.activeDays)
        assertEquals(1000L, stats.bestDay)
        assertTrue(stats.activeAverage > 500L)
    }

    @Test
    fun resetTimeAndYesterdayDeltaHandleNullAndEdgeCases() {
        val now = 1_795_920_000_000L
        assertEquals("待刷新", formatQuotaResetShort(null, now))
        assertEquals("即将重置", formatQuotaResetShort(now - 1000L, now))
        assertEquals("45m 后重置", formatQuotaResetShort(now + 45 * 60_000L, now))
        assertEquals("3h59m 后", formatQuotaResetShort(now + (3 * 60 + 59) * 60_000L, now))
        assertNull(yesterdayDeltaPercent(1000L, 0L))
    }

    @Test
    fun quotaTileNamesMonthlyAndOutdatedReadings() {
        fun quota(json: String) = parseTokenDashboard(JSONObject("""{"quotas":{"codex":$json}}""")).quotas.codex!!
        assertEquals("每月剩余 91%", dashboardQuotaLabel(quota("""{"sevenDay":{"remainingPercent":91,"windowMinutes":43200}}""")))
        assertEquals("每周剩余 40%", dashboardQuotaLabel(quota("""{"sevenDay":{"remainingPercent":40,"windowMinutes":10080}}""")))
        assertEquals("上次 周 34%", dashboardQuotaLabel(quota("""{"fiveHour":{"resetsAt":1795930000000},"sevenDay":{"lastKnownRemainingPercent":34,"resetsAt":1795930000000}}""")))
        assertEquals("暂无最新额度", dashboardQuotaLabel(quota("""{"sevenDay":{"resetsAt":1795930000000}}""")))
    }

    @Test
    fun aSliverOfTheTotalReadsAsLessThanOnePercent() {
        assertEquals("<1%", agentShareText(103_000L, 256_000_000L))
        assertEquals("100%", agentShareText(255_900_000L, 256_000_000L))
        assertEquals("1%", agentShareText(1L, 100L))
        assertEquals(null, agentShareText(0L, 100L))
    }
}
