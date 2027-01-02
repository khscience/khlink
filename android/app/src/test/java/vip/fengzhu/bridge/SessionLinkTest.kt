package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SessionLinkTest {
    private val id = "local_39fe6718-66e3-42e8-9f94-6181ef625230"

    @Test
    fun readsTheSessionFromDesktopLinks() {
        assertEquals(id, sessionLinkId("#$id"))
        assertEquals(id, sessionLinkId("claude://claude.ai/epitaxy/$id"))
        assertEquals(id, sessionLinkId(id))
        assertEquals(id, sessionLinkId("#" + id.uppercase().replace("LOCAL_", "local_")))
    }

    @Test
    fun leavesOtherLinksAlone() {
        assertNull(sessionLinkId("https://example.com/page"))
        assertNull(sessionLinkId("src/local_file.kt"))
        assertNull(sessionLinkId("#$id-extra"))
        val project = "claude-project:chan_01Ab:cmsg_01AbC"
        assertEquals(project, sessionLinkId("#$project"))
        assertNull(sessionLinkId("#$project/x"))
    }

    @Test
    fun aProjectListsItsOwnWaitingThreads() {
        val main = "claude-project:chan_01Ab"
        fun thread(id: String, status: String, waiting: DesktopWaiting? = null, archived: Boolean = false) =
            ThreadSummary(id, "t", "", status, 0, archived, "pc", backend = "claude", waiting = waiting)
        val reply = thread("$main:cmsg_1", "needs_reply")
        val permission = thread("$main:cmsg_2", "desktop_waiting", DesktopWaiting("permission", "Bash", "r"))
        val threads = listOf(thread(main, "needs_reply"), reply, permission, thread("$main:cmsg_3", "completed"),
            thread("$main:cmsg_4", "needs_reply", archived = true), thread("claude-project:chan_01Abc:cmsg_5", "needs_reply"))
        assertEquals(listOf(permission, reply), waitingProjectThreads(main, threads))
        assertEquals(listOf(reply), waitingProjectThreads(main, threads, mapOf(permission.id to "desktop_running")))
        assertEquals(emptyList<ThreadSummary>(), waitingProjectThreads(reply.id, threads))
        assertEquals(true, isClaudeProjectThread(reply.id)); assertEquals(false, isClaudeProjectThread(main))
        assertEquals(listOf("Project", "线程", null), listOf(main, reply.id, id).map(::claudeProjectLabel))
    }

    @Test
    fun findsTheConversationByItsIdOrTheDesktopId() {
        fun thread(threadId: String, desktopId: String = "") = ThreadSummary(threadId, "t", "", "idle", 0, false, "pc", backend = "claude", desktopId = desktopId)
        val desktopMade = thread(id)
        val phoneMade = thread("claude-abc", desktopId = "local_00000000-0000-0000-0000-000000000001")
        val threads = listOf(phoneMade, desktopMade)
        assertEquals(desktopMade, linkedThread(threads, id))
        assertEquals(phoneMade, linkedThread(threads, "local_00000000-0000-0000-0000-000000000001"))
        assertNull(linkedThread(threads, "local_00000000-0000-0000-0000-000000000002"))
    }
}
