package vip.fengzhu.bridge

import org.junit.Assert.*
import org.junit.Test

class AccountUsageSyncTest {
    private fun claude(id: String?, stamp: Long, observed: Long, state: String = "ready") =
        ClaudeUsage(ClaudeUsageWindow(20, resetsAt = observed + 1000, observedAt = observed),
            accountFingerprint = id, snapshotAt = stamp, accountState = state)

    @Test fun latePreviousAccountCannotReplaceCurrentAccountEvenWhenItsObservationIsNewer() {
        val b = claude("B", 200, 10)
        assertEquals(b, mergeClaudeUsage(b, claude("A", 100, 50)))
        assertEquals(b, mergeClaudeUsage(claude("A", 100, 50), b))
    }

    @Test fun switchingClearsOldWindowsAndLateSwitchingCannotClearTheNewAccount() {
        val a = claude("A", 100, 50)
        val changing = ClaudeUsage(snapshotAt = 150, accountState = "switching")
        val cleared = mergeClaudeUsage(a, changing)
        assertNull(cleared.fiveHour.remainingPercent)
        assertEquals("正在切换账号", cleared.freshnessLabel())
        val b = claude("B", 200, 10)
        assertEquals(b, mergeClaudeUsage(cleared, b))
        assertEquals(b, mergeClaudeUsage(b, changing))
    }

    @Test fun unknownAccountClearsQuotaAndUnstampedReplayCannotRestoreIt() {
        val empty = ClaudeUsage(snapshotAt = 200, accountState = "unavailable")
        assertEquals(empty, mergeClaudeUsage(claude("A", 100, 50), empty))
        assertEquals(empty, mergeClaudeUsage(empty, claude("A", 0, 70)))
    }

    @Test fun codexSwitchReplacesBothQuotaAndResetAndRetainsModels() {
        val a = CapabilityState(models = listOf("model"), weeklyRemainingPercent = 89, weeklyResetAt = 10, quotaSnapshotAt = 100, quotaAccountFingerprint = "A")
        val b = a.withCodexQuota(CodexQuotaUpdate(QuotaSnapshot(95, 20), 200, "B", "ready"))
        assertEquals("周额度", codexQuotaTitle(b.quotaWindowMins))
        assertEquals("月额度", codexQuotaTitle(a.withCodexQuota(CodexQuotaUpdate(QuotaSnapshot(91, 20, 43200), 200)).quotaWindowMins))
        assertEquals(95, b.weeklyRemainingPercent); assertEquals(20L, b.weeklyResetAt)
        assertEquals(a.models, b.models)
        assertEquals(b, b.withCodexQuota(CodexQuotaUpdate(QuotaSnapshot(89, 10), 100, "A")))
    }

    @Test fun codexLogoutFailureAndNoWindowAllClearPreviousQuota() {
        val a = CapabilityState(weeklyRemainingPercent = 89, weeklyResetAt = 10, quotaSnapshotAt = 100)
        for (state in listOf("signed_out", "unavailable", "ready")) {
            val cleared = a.withCodexQuota(CodexQuotaUpdate(null, 200, accountState = state))
            assertNull(cleared.weeklyRemainingPercent); assertNull(cleared.weeklyResetAt)
            assertEquals("unavailable", cleared.quotaState)
            assertEquals(cleared, cleared.withCodexQuota(CodexQuotaUpdate(QuotaSnapshot(89, 10))))
        }
    }

    private val now = 1_798_800_000_000L
    private fun limits(vararg windows: Triple<String, Int, Int>) = org.json.JSONObject().apply {
        for ((name, used, mins) in windows) put(name, org.json.JSONObject().put("usedPercent", used).put("windowDurationMins", mins).put("resetsAt", now / 1000 + 7_920))
    }
    private fun lines(limits: org.json.JSONObject, at: Long = now): List<CodexQuotaLine> {
        val (short, long) = codexQuotaWindows(limits)
        return CapabilityState().withCodexQuota(CodexQuotaUpdate(long, 200, short = short)).codexQuotaLines(at) { "R" }
    }

    @Test fun aPlusAccountShowsItsFiveHourAndWeeklyQuota() {
        val both = limits(Triple("primary", 38, 300), Triple("secondary", 22, 10080))
        assertEquals(listOf(
            CodexQuotaLine("5小时", 62, "2小时12分后重置", true),
            CodexQuotaLine("周额度", 78, "重置 R", false),
        ), lines(both))
        // The 5 hours ran out while the screen stayed open.
        assertEquals(100, lines(both, now + 3 * 3_600_000L).first().remaining)
    }

    @Test fun accountsWithOneQuotaShowOnlyThatOne() {
        assertEquals(listOf("月额度" to 84), lines(limits(Triple("primary", 16, 43200))).map { it.title to it.remaining })
        assertEquals(listOf("周额度" to 78), lines(limits(Triple("secondary", 22, 10080))).map { it.title to it.remaining })
        // A 5-hour quota alone is not called the weekly one.
        assertEquals(listOf("5小时" to 62), lines(limits(Triple("primary", 38, 300))).map { it.title to it.remaining })
        assertEquals(listOf("周额度" to null), CapabilityState().codexQuotaLines(now) { "R" }.map { it.title to it.remaining })
    }

    @Test fun switchingToAnAccountWithoutAFiveHourQuotaClearsIt() {
        val plus = CapabilityState().withCodexQuota(CodexQuotaUpdate(QuotaSnapshot(78, 20, 10080), 100, short = QuotaSnapshot(62, 10, 300)))
        assertNull(plus.withCodexQuota(CodexQuotaUpdate(QuotaSnapshot(84, 20, 43200), 200)).quotaShort)
    }
}
