package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CodexCuaApprovalTest {
    @Test
    fun approvalRequestPreservesComputerUseLabelsAndAlwaysOption() {
        val req = ApprovalRequest(
            rpcId = "42",
            method = "mcpServer/elicitation/request",
            threadId = "01a28225-6f11-7c30-9613-250a10c3bfb1",
            title = "允许 ChatGPT 使用 MiniMax Code？",
            detail = "Computer Use",
            expiresAt = 0L,
            kind = "computer_use",
            allowSession = false,
            allowAlways = true,
            acceptLabel = "允许此对话",
            alwaysLabel = "始终允许",
            declineLabel = "拒绝",
        )
        assertTrue(req.allowAlways)
        assertFalse(req.allowSession)
        assertEquals("允许此对话", req.acceptLabel)
        assertEquals("始终允许", req.alwaysLabel)
        assertEquals("拒绝", req.declineLabel)
        val merged = mergeApprovalReplay(req.copy(submitting = true), req)
        assertTrue(merged.submitting)
        assertEquals("始终允许", merged.alwaysLabel)
    }

    @Test
    fun desktopWaitingPermissionWithChoicesIsAnswerableAndClassifiesButtons() {
        val waiting = DesktopWaiting(
            kind = "permission",
            tool = "Computer Use",
            requestId = "codex-ap:deadbeef0001",
            summary = "允许 ChatGPT 使用 MiniMax Code?",
            choices = listOf("允许此对话", "始终允许", "拒绝"),
            phoneCanAnswer = true,
            autoOption = false,
        )
        assertTrue(waiting.answerable)
        assertTrue(isDenyApprovalChoice("拒绝"))
        assertTrue(isDenyApprovalChoice("Deny"))
        assertFalse(isDenyApprovalChoice("允许此对话"))
        assertTrue(isAlwaysApprovalChoice("始终允许"))
        assertTrue(isAlwaysApprovalChoice("Always allow"))
        assertFalse(isAlwaysApprovalChoice("允许一次"))
    }
}
