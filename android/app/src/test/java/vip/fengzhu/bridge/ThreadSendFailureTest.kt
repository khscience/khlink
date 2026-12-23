package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ThreadSendFailureTest {
    private fun thread(
        id: String,
        title: String = id,
        status: String = "completed",
        updatedAt: Long = 1_000L,
        pinned: Boolean = false,
        pinOrder: Int = -1,
        unread: Boolean = false,
    ) = ThreadSummary(
        id = id,
        title = title,
        cwd = "I:\\work",
        model = "gpt-5",
        updatedAt = updatedAt,
        status = status,
        archived = false,
        connectorId = "pc-1",
        unread = unread,
        pinned = pinned,
        pinOrder = pinOrder,
    )

    @Test
    fun latestSendFailureDetectsFailedAndUncertainMobileSendsAndIgnoresDesktopOrNormalRows() {
        assertNull(latestSendFailure(emptyList()))
        assertNull(
            latestSendFailure(
                listOf(
                    QueuedInstruction("q1", "排队中", 1_000L, state = "pending"),
                    QueuedInstruction("q2", "发送中", 2_000L, state = "sending"),
                    QueuedInstruction("q3", "桌面排队", 3_000L, state = "failed", origin = "desktop"),
                )
            )
        )

        val uncertain = latestSendFailure(
            listOf(
                QueuedInstruction("u1", "你好", 1_500L, state = "uncertain", reason = "发送回执尚未确认，正在核对对话；请勿重复发送"),
            )
        )!!
        assertEquals("uncertain", uncertain.state)
        assertEquals("发送待确认", uncertain.label)
        assertEquals("发送回执尚未确认，正在核对对话；请勿重复发送", uncertain.detail)
        assertEquals(1_500L, uncertain.at)
        assertEquals(1, uncertain.count)

        val failedWithFallback = latestSendFailure(
            listOf(
                QueuedInstruction("u1", "旧待确认", 1_500L, state = "uncertain", reason = "待核对"),
                QueuedInstruction("f1", "帮我看一下日志", 2_000L, state = "failed", reason = null, sentAt = 2_500L),
            )
        )!!
        assertEquals("failed", failedWithFallback.state)
        assertEquals("2 条发送失败", failedWithFallback.label)
        assertEquals("帮我看一下日志", failedWithFallback.detail)
        assertEquals(2_500L, failedWithFallback.at)
        assertEquals(2, failedWithFallback.count)
    }

    @Test
    fun failedSendConversationPinsAboveSendingWaitingUnreadRunningAndPinnedInAllOrders() {
        val now = 10_000L
        val olderFailed = thread("failed-old", updatedAt = 100L)
        val newerFailed = thread("failed-new", updatedAt = 50L)
        val sending = thread("sending", updatedAt = 9_000L)
        val waiting = thread("waiting", status = "desktop_waiting", updatedAt = 9_500L)
        val unread = thread("unread", updatedAt = 9_600L, unread = true)
        val running = thread("running", status = "running", updatedAt = 9_800L)
        val pinned = thread("pinned", updatedAt = 9_900L, pinned = true, pinOrder = 0).copy(phoneReadAt = now)
        val normal = thread("normal", updatedAt = 9_950L).copy(phoneReadAt = now)

        val all = listOf(normal, pinned, running, unread, waiting, sending, olderFailed, newerFailed)
        val highlights = recentThreadHighlights(
            items = all,
            now = now,
            sendingAt = mapOf(sending.id to 8_000L),
            failedAt = mapOf(olderFailed.id to 5_000L, newerFailed.id to 7_000L),
        )
        assertEquals(
            listOf("failed-new", "failed-old", "sending", "waiting", "unread", "running"),
            highlights.map { it.id },
        )

        val flat = wechatListOrder(all, highlights)
        assertEquals(
            listOf("failed-new", "failed-old", "sending", "waiting", "unread", "running", "pinned", "normal"),
            flat.map { it.id },
        )

        val byCompletion = wechatListOrderByCompletion(all, highlights, mapOf("pinned" to 9_900L))
        assertEquals(
            listOf("failed-new", "failed-old", "sending", "waiting", "unread", "running", "pinned", "normal"),
            byCompletion.map { it.id },
        )
    }
}
