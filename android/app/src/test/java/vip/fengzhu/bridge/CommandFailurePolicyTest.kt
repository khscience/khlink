package vip.fengzhu.bridge

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertEquals
import org.junit.Test

class CommandFailurePolicyTest {
    @Test
    fun workbenchRetryStaysOnTheOwningComputerAndRequiresConfirmedFailure() {
        val failed = QueuedInstruction("id1", "测试", 1L, state = "failed")
        assertTrue(canRetryWorkbenchInstruction("computer-a", "computer-a", failed, null))
        assertTrue(canRetryWorkbenchInstruction("computer-a", null, failed, failed))
        assertFalse(canRetryWorkbenchInstruction("computer-b", "computer-a", failed, null))
        assertFalse(canRetryWorkbenchInstruction(null, null, failed, null))
        assertFalse(canRetryWorkbenchInstruction("computer-a", "computer-a", failed.copy(state = "uncertain"), null))
        assertFalse(canRetryWorkbenchInstruction("computer-a", "computer-a", failed, failed.copy(state = "uncertain")))
        assertFalse(canRetryWorkbenchInstruction("computer-a", "computer-a", failed.copy(origin = "desktop"), null))
    }

    @Test
    fun onlyKnownUnsentCodexQueueItemsCanBePromotedDuringATurn() {
        assertTrue(canSteerQueuedInstruction("codex", "pending", "mobile", true))
        assertFalse(canSteerQueuedInstruction("codex", "pending", "mobile", false))
        listOf("uncertain", "dispatching", "started", "failed").forEach {
            assertFalse(it, canSteerQueuedInstruction("codex", it, "mobile", true))
        }
        assertFalse(canSteerQueuedInstruction("codex", "pending", "desktop", true))
        assertFalse(canSteerQueuedInstruction("claude", "pending", "mobile", true))
        assertTrue(canSteerQueuedInstruction("antigravity", "desktop_queued", "mobile", true))
        assertTrue(canSteerQueuedInstruction("antigravity", "desktop_queued", "desktop", false))
        assertTrue(canSteerQueuedInstruction("antigravity", "pending", "mobile", true))
        assertFalse(canSteerQueuedInstruction("antigravity", "started", "mobile", true))
        assertTrue(canSteerQueuedInstruction("claude", "desktop_queued", "mobile", true))
    }

    @Test
    fun onlyFailedMobileInstructionsWithContentCanBeRetried() {
        val textFailed = QueuedInstruction("r1", "帮我改一下", 1L, state = "failed", origin = "mobile")
        val attachmentOnlyFailed = QueuedInstruction("r2", "", 1L, state = "failed", origin = "mobile", attachments = listOf(QueuedAttachment("a.png", mimeType = "image/png")))
        val emptyFailed = QueuedInstruction("r3", "   ", 1L, state = "failed", origin = "mobile")
        val desktopFailed = textFailed.copy(origin = "desktop")
        assertTrue(canRetryQueuedInstruction(textFailed))
        assertTrue(canRetryQueuedInstruction(attachmentOnlyFailed))
        assertFalse(canRetryQueuedInstruction(emptyFailed))
        assertFalse(canRetryQueuedInstruction(desktopFailed))
        listOf("uncertain", "pending", "sending", "dispatching", "desktop_queued", "started", "steered", "cancelled").forEach { state ->
            assertFalse(state, canRetryQueuedInstruction(textFailed.copy(state = state)))
        }
    }
    @Test
    fun pausedQueueExplanationIsVisibleWithoutMarkingTheMessageFailed() {
        val paused = "电脑端队列因中断而暂停，请在电脑上处理；消息仍在队列中"
        assertEquals(paused, visibleQueuedInstructionReason("desktop_queued", paused))
        assertEquals(null, visibleQueuedInstructionReason("desktop_queued", "等当前这一轮结束后发送"))
        assertEquals("请检查", visibleQueuedInstructionReason("uncertain", "请检查"))
        assertEquals(null, visibleQueuedInstructionReason("failed", ""))
    }
    @Test
    fun missingAcknowledgementDoesNotProveAMessageFailedForAnyAgent() {
        listOf("turn.start", "turn.steer", "followup.enqueue").forEach {
            assertEquals(it, "uncertain", instructionAckTimeoutState(it))
        }
        assertEquals("failed", instructionAckTimeoutState("thread.settings.read"))
        assertEquals("failed", instructionAckTimeoutState(null))
    }
    @Test
    fun backgroundReadsNeverRaiseTheDialog() {
        listOf("thread.settings.read", "history.sync", "followup.list", "capabilities", "backends.capabilities", "claude.usage", "thread.ownership.read", "file.upload.chunk", "accounts.read")
            .forEach { assertFalse(it, shouldShowCommandFailure(it)) }
    }

    @Test
    fun aFileTheDialogAlreadyExplainsIsNotRepeated() {
        assertFalse(shouldShowCommandFailure("file.read"))
        assertFalse(shouldShowCommandFailure("file.historyDetailPart"))
        assertFalse(shouldShowCommandFailure("history.details"))
    }

    @Test
    fun aResultThisPhoneDidNotAskForIsNotShown() {
        assertFalse(shouldShowCommandFailure(null))
    }

    @Test
    fun whatTheUserAskedForStillSaysWhyItFailed() {
        listOf("turn.start", "turn.steer", "settings.set", "pi.start", "thread.rename", "turn.stop", "file.list")
            .forEach { assertTrue(it, shouldShowCommandFailure(it)) }
    }

    @Test
    fun piThreadsHaveNoSettingsToRead() {
        assertFalse(backendHasThreadSettings("pi"))
        assertTrue(backendHasThreadSettings("antigravity"))
        assertTrue(backendHasThreadSettings("codex"))
        assertTrue(backendHasThreadSettings("claude"))
        assertTrue(backendHasThreadSettings(null))
    }

    @Test
    fun archiveIsReportedOnlyOnceTheComputerDidIt() {
        assertEquals("已归档「Acknowledgment」，要恢复请在电脑端的归档里取消归档", archiveDoneMessage(true, " Acknowledgment ", null))
        assertEquals("已取消归档「Acknowledgment」", archiveDoneMessage(false, "Acknowledgment", ""))
        assertEquals("已取消归档（电脑端侧边栏的筛选停在了「已归档」，请在电脑上切回）", archiveDoneMessage(false, "", "电脑端侧边栏的筛选停在了「已归档」，请在电脑上切回"))
        assertEquals("已取消归档", archiveDoneMessage(false, "", "null"))
    }

    @Test
    fun midRunErrorDoesNotAnnounceWhenAgentContinuesRunningOrRecovers() {
        assertFalse(shouldAnnounceSettledTurnEnd("failed", "desktop_running"))
        assertFalse(shouldAnnounceSettledTurnEnd("failed", "mobile_running"))
        assertFalse(shouldAnnounceSettledTurnEnd("failed", "running"))
        assertFalse(shouldAnnounceSettledTurnEnd("failed", "completed"))
        assertTrue(shouldAnnounceSettledTurnEnd("failed", "failed"))
        assertTrue(shouldAnnounceSettledTurnEnd("failed", null))
        assertTrue(shouldAnnounceSettledTurnEnd("completed", "completed"))
        assertFalse(shouldAnnounceSettledTurnEnd("completed", "desktop_running"))
    }

    @Test
    fun threadScopedRuntimeErrorEventsNeverPopGlobalDialog() {
        assertFalse(shouldShowGlobalErrorDialogForEvent("thread-1", terminal = true, willRetry = false, currentLiveStatus = "failed"))
        assertFalse(shouldShowGlobalErrorDialogForEvent("thread-1", terminal = true, willRetry = false, currentLiveStatus = "desktop_running"))
        assertFalse(shouldShowGlobalErrorDialogForEvent(null, terminal = false, willRetry = false, currentLiveStatus = null))
        assertFalse(shouldShowGlobalErrorDialogForEvent(null, terminal = true, willRetry = true, currentLiveStatus = null))
        assertTrue(shouldShowGlobalErrorDialogForEvent(null, terminal = true, willRetry = false, currentLiveStatus = null))
    }

    @Test
    fun antigravityBackgroundTaskStatusIsDistinctFromCompletedAndEnablesQueueOrSteerToggle() {
        assertTrue(isBackgroundTaskStatus("desktop_background"))
        assertFalse(isCompletedThreadStatus("desktop_background"))
        assertFalse(isRunningThreadStatus("desktop_background"))
        assertFalse(isTurnBusyStatus("desktop_background"))
        assertFalse(shouldAnnounceSettledTurnEnd("completed", "desktop_background"))
        assertTrue(shouldOfferQueueSendToggle("antigravity", "desktop_background", hasAntigravityQueue = false))
        assertTrue(shouldOfferQueueSendToggle("antigravity", "completed", hasAntigravityQueue = true))
        assertFalse(shouldOfferQueueSendToggle("antigravity", "completed", hasAntigravityQueue = false))
        val now = 1_800_000_000_000L
        val bgThread = ThreadSummary("t1", "小海", "I:\\xiaohai", "desktop_background", now - 10_000L, false, "pc", unread = true, backend = "antigravity")
        assertFalse(isFinishedHighlight(bgThread, "desktop_background", now))
        assertFalse(wantsRedDot(bgThread, "desktop_background", now))
        assertEquals(listOf("t1"), recentThreadHighlights(listOf(bgThread), now).map { it.id })
    }
}
