package vip.fengzhu.bridge

import org.junit.Assert.*
import org.junit.Test

class ConversationSearchTest {
    private fun thread(id: String, title: String, time: Long, agent: String = "codex", pc: String = "a", archive: Boolean = false) =
        ThreadSummary(id, title, "", "idle", time, archive, pc, backend = agent)

    @Test fun filtersByComputerAndAgentButKeepsArchivedAndOlderConversations() {
        val rows = (1..300).map { thread("id" + it, "计划", it.toLong()) } +
            thread("other", "计划", 397L, agent = "claude") +
            thread("away", "计划", 397L, pc = "b") +
            thread("archive", "已完成", 1L, archive = true)
        val scoped = searchableThreads(rows, "codex", "a")
        assertEquals(301, scoped.size)
        assertEquals("id300", scoped.first().id)
        assertEquals("archive", scoped.last().id)
        assertEquals(1, searchableThreads(rows, "claude", "a").size)
        assertEquals(1, searchableThreads(rows, "codex", "b").size)
    }

    @Test fun titleFirstWithNoDuplicatesAndNoForeignHits() {
        val rows = listOf(thread("1","其他",33),thread("2","khLink 一期",17),thread("3","Khlink 二期",12))
        val hits = listOf("1","3","4").associateWith { ConversationTextHit("khLink",false,1) }
        assertEquals(listOf("2","3","1"), matchingConversations(rows,"KHLINK",hits).map { it.id })
        assertTrue(matchingConversations(rows,"  ",hits).isEmpty())
    }

    @Test fun userAndAgentMessagesOnlyKeepLatestContextAndLiteralText() {
        var hit = addSearchMatch(null, "agentMessage", "甲".repeat(170) + "蓝湖.a[0]" + "乙".repeat(220), "蓝湖.A[0]")
        hit = addSearchMatch(hit, "userMessage", "蓝湖.a[0]", "蓝湖.A[0]")
        assertEquals(2,hit?.count)
        assertFalse(hit!!.user)
        assertTrue(hit.snippet.contains("蓝湖.a[0]"))
        assertTrue(hit.snippet.length < 150)
        assertNull(addSearchMatch(null,"commandExecution","蓝湖","蓝湖"))
        assertNull(addSearchMatch(null,"hidden","蓝湖","蓝湖"))
        assertNull(addSearchMatch(null,"userMessage","蓝湖"," "))
    }
}
