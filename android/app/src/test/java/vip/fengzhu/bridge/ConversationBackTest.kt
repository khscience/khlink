package vip.fengzhu.bridge

import org.junit.Assert.assertEquals
import org.junit.Test

class ConversationBackTest {
    private fun route(selected: String? = null, restoring: String? = null, opening: String? = null,
                      leaving: Boolean = false, guard: Boolean = false) =
        conversationBack(selected, restoring, opening, leaving, guard)

    @Test fun onlyTheSettledListDelegatesBackToAndroid() {
        assertEquals(ConversationBack.Close, route(selected = "chat"))
        assertEquals(ConversationBack.Consume, route(leaving = true, guard = true))
        assertEquals(ConversationBack.Consume, route(leaving = true))
        assertEquals(ConversationBack.Consume, route(guard = true))
        assertEquals(ConversationBack.System, route())
    }

    @Test fun notificationOrStartupCanBeCancelledBeforeHistoryArrives() {
        assertEquals(ConversationBack.CancelRestore, route(opening = "notification"))
        assertEquals(ConversationBack.CancelRestore, route(restoring = "last"))
        assertEquals(ConversationBack.CancelRestore, route(restoring = "last", guard = true))
    }

    @Test fun anImmediateReopenCanStillGoBack() {
        assertEquals(ConversationBack.Close, route(selected = "new", guard = true))
        assertEquals(ConversationBack.Close, route(selected = "new", leaving = true))
    }
}
