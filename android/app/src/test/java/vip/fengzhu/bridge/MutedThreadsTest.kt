package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MutedThreadsTest {
    private fun thread(
        id: String,
        status: String = "completed",
        updatedAt: Long = 10_000L,
        unread: Boolean = true,
        phoneReadAt: Long = 0L,
    ) = ThreadSummary(
        id = id,
        title = "Task $id",
        cwd = "C:\\repo",
        status = status,
        updatedAt = updatedAt,
        archived = false,
        connectorId = "pc-1",
        unread = unread,
        phoneReadAt = phoneReadAt,
    )

    @Test
    fun mutedJsonRoundTripAndPruningKeepActiveMutesAndRecentTombstones() {
        val now = 100_000_000_000L
        val entries = mapOf(
            "t-muted" to MutedThreadEntry(true, now - 1_000L),
            "t-recent-unmute" to MutedThreadEntry(false, now - 1_000L),
            "t-old-unmute" to MutedThreadEntry(false, now - UNMUTE_TOMBSTONE_TTL_MS - 1_000L),
        )
        val encoded = encodeMutedThreadEntriesJson(entries, now)
        val decoded = parseMutedThreadEntriesJson(encoded, now)
        assertEquals(true, decoded["t-muted"]?.muted)
        assertEquals(false, decoded["t-recent-unmute"]?.muted)
        assertFalse("expired unmute tombstone should be pruned", decoded.containsKey("t-old-unmute"))
    }

    @Test
    fun lwwMergeAdoptsNewerRemoteAndPushesBackNewerLocal() {
        val now = 200_000L
        val local = mapOf(
            "t-phone-muted" to MutedThreadEntry(true, 100_000L),
            "t-desktop-unmuted" to MutedThreadEntry(true, 100_000L),
            "t-phone-unmuted" to MutedThreadEntry(false, 150_000L),
        )
        val remote = mapOf(
            "t-desktop-muted" to MutedThreadEntry(true, 120_000L),
            "t-desktop-unmuted" to MutedThreadEntry(false, 140_000L),
            "t-phone-unmuted" to MutedThreadEntry(true, 110_000L),
        )
        val result = mergeMutedThreadEntries(local, remote, now)
        assertTrue(result.changed)
        assertEquals(setOf("t-desktop-muted"), result.newlyMuted)
        assertEquals(true, result.merged["t-desktop-muted"]?.muted)
        assertEquals(false, result.merged["t-desktop-unmuted"]?.muted)
        assertEquals(true, result.merged["t-phone-muted"]?.muted)
        assertEquals(false, result.merged["t-phone-unmuted"]?.muted)
        val pushIds = result.toPushBack.associate { it.first to it.second.muted }
        assertEquals(mapOf("t-phone-muted" to true, "t-phone-unmuted" to false), pushIds)
    }

    @Test
    fun mutedThreadSuppressesFinishedHighlightRedDotRecentPromotionAndAttentionIds() {
        val now = 20_000L
        val finishedMuted = thread("t-done", status = "completed", updatedAt = now - 5_000L, unread = true)
        val waitingMuted = thread("t-wait", status = "waiting_input", updatedAt = now - 3_000L, unread = false)
        val runningMuted = thread("t-run", status = "running", updatedAt = now - 2_000L, unread = false)
        val failedMuted = thread("t-fail", status = "completed", updatedAt = now - 1_000L, unread = false)
        val activeNormal = thread("t-normal", status = "completed", updatedAt = now - 4_000L, unread = true)
        val muted = setOf("t-done", "t-wait", "t-run", "t-fail")

        assertTrue(isFinishedHighlight(finishedMuted, "completed", now, muted = false))
        assertFalse(isFinishedHighlight(finishedMuted, "completed", now, muted = true))
        assertTrue(wantsRedDot(finishedMuted, "completed", now, muted = false))
        assertFalse(wantsRedDot(finishedMuted, "completed", now, muted = true))

        val rows = listOf(finishedMuted, waitingMuted, runningMuted, failedMuted, activeNormal)
        val highlights = recentThreadHighlights(
            rows,
            now = now,
            failedAt = mapOf("t-fail" to now - 500L),
            mutedIds = muted,
        )
        // User's own failed send still surfaces, normal unread completion surfaces,
        // while muted waiting/done/running conversations stay calm and unpromoted.
        assertEquals(listOf("t-fail", "t-normal"), highlights.map { it.id })

        val attention = attentionThreadIds(
            rows,
            failedIds = setOf("t-fail"),
            statusOf = { it.status },
            now = now,
            mutedIds = muted,
        )
        assertEquals(listOf("t-fail", "t-normal"), attention)
    }
}
