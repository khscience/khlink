package vip.fengzhu.bridge

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneShellTest {
    @Test
    fun onlyTaggedShellBlocksGetTheRunButton() {
        for (lang in listOf("powershell", "PowerShell", "pwsh", "cmd", "bat", "bash", "sh", "console")) assertTrue(lang, isShellLanguage(lang))
        for (lang in listOf(null, "", "kotlin", "json", "python", "text")) assertFalse(lang.toString(), isShellLanguage(lang))
    }

    @Test
    fun consoleBlocksRunOnlyThePromptedLines() {
        val block = "PS C:\\repo> git status\nOn branch main\n$ npm test\nok"
        assertEquals("git status\nnpm test", shellCommandFromBlock(block, "console"))
        assertEquals("git status", shellCommandFromBlock("  git status \n", "powershell"))
    }

    @Test
    fun runViewsParseStatesAndExitCodes() {
        val running = parseShellRun(JSONObject("""{"runId":"r","state":"running","output":"a","offset":1,"exitCode":null,"endedAt":null}"""))
        assertNull(running.exitCode)
        assertEquals("运行中", shellStateText(running))
        val done = parseShellRun(JSONObject("""{"runId":"r","state":"exited","output":"","offset":5,"exitCode":3,"endedAt":9}"""))
        assertEquals("已结束 · 退出码 3", shellStateText(done))
        assertEquals("已完成", shellStateText(done.copy(exitCode = 0)))
        assertEquals("超时已停止", shellStateText(done.copy(state = "timeout")))
        val status = parseShellStatus(JSONObject("""{"enabled":true,"allowed":false,"platform":"win32","timeoutSec":300}"""))
        assertTrue(status.enabled); assertFalse(status.allowed); assertEquals(300, status.timeoutSec)
    }

    @Test
    fun draftBlockedSendsOfferClearing() {
        val failed = QueuedInstruction("q", "v5明天", 1L, "failed", reason = "电脑端这个会话的输入框里有未发送的草稿，为避免一起发出已取消。请先在电脑上处理草稿。")
        assertTrue(isDesktopDraftBlocked(failed))
        assertFalse(isDesktopDraftBlocked(failed.copy(reason = "发送到电脑端失败")))
        assertFalse(isDesktopDraftBlocked(failed.copy(state = "uncertain")))
    }
}
