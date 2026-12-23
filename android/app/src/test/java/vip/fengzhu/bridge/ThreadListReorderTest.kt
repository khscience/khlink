package vip.fengzhu.bridge

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import org.junit.Assert.*
import org.junit.Test

class ThreadListReorderTest {
    private fun thread(id: String, updatedAt: Long = 100L, pinned: Boolean = false) = ThreadSummary(
        id = id,
        title = "对话 $id",
        cwd = "I:\\work",
        status = "completed",
        updatedAt = updatedAt,
        archived = false,
        unread = false,
        connectorId = "pc-1",
        pinned = pinned,
        pinOrder = if (pinned) 0 else -1,
        backend = "antigravity",
    )

    @Test fun applyCustomOrderPreservesDraggedOrderAndKeepsNewThreadsAtNaturalSlot() {
        val base = listOf(thread("a"), thread("b"), thread("c"), thread("d"), thread("e"))
        val custom = CustomThreadOrder(ids = listOf("a", "d", "b", "c", "e"), updatedAt = 1_000L)

        assertEquals(
            listOf("a", "d", "b", "c", "e"),
            applyCustomThreadOrder(base, custom).map { it.id },
        )

        // A brand-new thread "f" arrives at index 0: it stays at index 0 while known items keep their dragged order.
        val withNew = listOf(thread("f")) + base
        assertEquals(
            listOf("f", "a", "d", "b", "c", "e"),
            applyCustomThreadOrder(withNew, custom).map { it.id },
        )
    }

    @Test fun freshUrgentFailureStillRisesAboveCustomOrder() {
        val base = listOf(thread("c"), thread("a"), thread("b"), thread("d"))
        val custom = CustomThreadOrder(ids = listOf("a", "b", "c", "d"), updatedAt = 1_000L)

        assertEquals(
            listOf("c", "a", "b", "d"),
            applyCustomThreadOrder(base, custom, freshUrgentIds = setOf("c")).map { it.id },
        )
    }

    @Test fun moveAndRemoveAndJsonRoundTripAreStable() {
        assertEquals(listOf("b", "c", "a", "d"), moveThreadId(listOf("a", "b", "c", "d"), 0, 2))
        assertEquals(listOf("a", "d", "b", "c"), moveThreadId(listOf("a", "b", "c", "d"), 3, 1))
        assertEquals(listOf("a", "b"), moveThreadId(listOf("a", "b"), 0, 5))

        val initial = CustomThreadOrder(ids = listOf("a", "b", "c"), updatedAt = 2_000L)
        assertEquals(listOf("a", "c"), removeThreadFromCustomOrder(initial, "b")?.ids)
        assertNull(removeThreadFromCustomOrder(CustomThreadOrder(ids = listOf("a", "b"), updatedAt = 2_000L), "b"))

        val map = mapOf(
            customThreadOrderKey("pc-1", "antigravity") to CustomThreadOrder(listOf("x", "y", "z"), 12345L),
            customThreadOrderKey(null, "codex") to CustomThreadOrder(listOf("m", "n"), 67890L),
        )
        val encoded = encodeCustomThreadOrdersJson(map)
        assertEquals(map, parseCustomThreadOrdersJson(encoded))
        assertEquals(emptyMap<String, CustomThreadOrder>(), parseCustomThreadOrdersJson("not-json"))
    }

    @Test fun dragHoldTimingAndVisualClamping() {
        // One stage only: a hold clearly longer than a tap lifts the row for dragging.
        assertTrue(THREAD_STAGE_1_HOLD_MS in 500L..700L)

        // Clamping guards RoundedCornerShape.createOutline against negative spring undershoot.
        val clampedCorner = clampThreadDragCornerDp((-2.5f).dp)
        assertEquals(0.dp, clampedCorner)
        assertEquals(14.dp, clampThreadDragCornerDp(14.dp))
        assertEquals(0.dp, clampThreadDragElevationDp((-1.2f).dp))
        assertEquals(0f, clampThreadDragBorderAlpha(-0.08f), 0.0001f)
        assertEquals(1f, clampThreadDragBorderAlpha(1.2f), 0.0001f)

        // Proves RoundedCornerShape outline creation succeeds with clamped corner even from negative input.
        val outline = RoundedCornerShape(clampedCorner).createOutline(
            size = Size(300f, 120f),
            layoutDirection = LayoutDirection.Ltr,
            density = Density(3f),
        )
        assertNotNull(outline)
    }

    @Test fun swapDirectionGuardBlocksStaleLayoutDoubleSwap() {
        assertTrue(isSwapDirectionConsistent(currentLayoutIndex = 0, targetLayoutIndex = 1, fromOrderIndex = 0, toOrderIndex = 1))
        assertTrue(isSwapDirectionConsistent(currentLayoutIndex = 2, targetLayoutIndex = 1, fromOrderIndex = 2, toOrderIndex = 1))
        // Immediately after swapping 0 <-> 1, liveSectionOrder has from=1, to=0 while layoutInfo still reports 0 and 1.
        assertFalse(isSwapDirectionConsistent(currentLayoutIndex = 0, targetLayoutIndex = 1, fromOrderIndex = 1, toOrderIndex = 0))
        assertFalse(isSwapDirectionConsistent(currentLayoutIndex = 2, targetLayoutIndex = 1, fromOrderIndex = 1, toOrderIndex = 2))
    }

    @Test fun flatBandsKeepRunningCompletedAndRecentChatsAtTopDespiteSavedCustomOrder() {
        val now = 10_000L
        val dragTime = 5_000L
        val p1 = thread("p1", updatedAt = 1_000L, pinned = true).copy(backend = "claude", pinOrder = 0, phoneReadAt = 1_000L)
        val p2 = thread("p2", updatedAt = 2_000L, pinned = true).copy(backend = "claude", pinOrder = 1, phoneReadAt = 2_000L)
        val p3Finished = thread("p3", updatedAt = 8_000L, pinned = true).copy(backend = "claude", pinOrder = 2, unread = true, phoneReadAt = 1_000L)
        val u1Old = thread("u1", updatedAt = 3_000L, pinned = false).copy(backend = "claude", phoneReadAt = 3_000L)
        val u2RecentRead = thread("u2", updatedAt = 7_000L, pinned = false).copy(backend = "claude", phoneReadAt = 7_000L)
        val u3Running = thread("u3", updatedAt = 4_000L, pinned = false).copy(backend = "claude", status = "desktop_running", phoneReadAt = 4_000L)
        val all = listOf(p1, p2, p3Finished, u1Old, u2RecentRead, u3Running)

        // User previously dragged p2 above p1 (saving all threads in a flat customOrder at t=5000).
        val custom = CustomThreadOrder(
            ids = listOf("p2", "p1", "p3", "u1", "u2", "u3"),
            updatedAt = dragTime,
        )
        val highlights = recentThreadHighlights(all, now = now) { it.status }
        assertEquals(listOf("p3", "u3"), highlights.map { it.id })

        val freshActivity = freshActivityThreadIds(all, custom)
        assertEquals(setOf("p3", "u2"), freshActivity)

        val bands = buildFlatOrderedBands(
            threads = all,
            highlights = highlights,
            custom = custom,
            freshActivityIds = freshActivity,
        )
        // Top band: completed-unread (p3) and running (u3) ALWAYS lead the list, even though u3 had an older updatedAt.
        assertEquals(listOf("p3", "u3"), bands.top.map { it.id })
        // Pinned band: preserves dragged pin order (p2 before p1).
        assertEquals(listOf("p2", "p1"), bands.pinned.map { it.id })
        // Unpinned band: freshly active u2 rises above older u1 even though custom order had u1 before u2.
        assertEquals(listOf("u2", "u1"), bands.unpinned.map { it.id })
        assertEquals(listOf("p3", "u3", "p2", "p1", "u2", "u1"), bands.all.map { it.id })
    }

    @Test fun computePinReorderMoveAndRemoveThreadsHandleUpDownAdjacentAndEdgeCases() {
        // Drag upward: d moves before b.
        val up = computePinReorderMove(listOf("a", "b", "c", "d"), listOf("a", "d", "b", "c"))
        assertEquals(PinReorderMove("d", "b", "before", listOf("a", "d", "b", "c")), up)

        // Drag downward: a moves after c.
        val down = computePinReorderMove(listOf("a", "b", "c", "d"), listOf("b", "c", "a", "d"))
        assertEquals(PinReorderMove("a", "c", "after", listOf("b", "c", "a", "d")), down)

        // Adjacent swap respects preferredMovedId when supplied.
        assertEquals(
            PinReorderMove("a", "b", "after", listOf("b", "a")),
            computePinReorderMove(listOf("a", "b"), listOf("b", "a"), preferredMovedId = "a"),
        )
        assertEquals(
            PinReorderMove("b", "a", "before", listOf("b", "a")),
            computePinReorderMove(listOf("a", "b"), listOf("b", "a"), preferredMovedId = "b"),
        )
        assertEquals(
            PinReorderMove("b", "a", "before", listOf("b", "a")),
            computePinReorderMove(listOf("a", "b"), listOf("b", "a")),
        )

        // No-op, single item, or mismatched sets return null.
        assertNull(computePinReorderMove(listOf("a", "b"), listOf("a", "b")))
        assertNull(computePinReorderMove(listOf("a"), listOf("a")))
        assertNull(computePinReorderMove(listOf("a", "b"), listOf("a", "c")))

        // Clearing synced pinned IDs preserves remaining unpinned custom order.
        val custom = CustomThreadOrder(ids = listOf("p2", "p1", "u2", "u1"), updatedAt = 5_000L)
        assertEquals(listOf("u2", "u1"), removeThreadsFromCustomOrder(custom, listOf("p1", "p2"))?.ids)
        assertNull(removeThreadsFromCustomOrder(CustomThreadOrder(ids = listOf("p1", "p2", "u1"), updatedAt = 5_000L), listOf("p1", "p2")))
    }

    @Test fun unpinnedDragDoesNotFreezeDesktopMirroredPinsInCustomOrder() {
        // Dragging unpinned rows on Codex must not snapshot pinned IDs (even a running pinned row in flat-top).
        val committed = buildCommittedCustomOrderIds(
            tab = "codex",
            draggedSection = "flat-chats",
            pinnedSection = "flat-pinned",
            topIds = listOf("p-running", "u-running"),
            pinnedIds = listOf("p1", "p2", "p3"),
            unpinnedIds = listOf("u2", "u1"),
            allPinnedIds = setOf("p-running", "p1", "p2", "p3"),
        )
        assertEquals(listOf("u-running", "u2", "u1"), committed)

        // Dragging inside the pinned section keeps the optimistic pinned order until desktop confirms.
        val pinDrag = buildCommittedCustomOrderIds(
            tab = "codex",
            draggedSection = "flat-pinned",
            pinnedSection = "flat-pinned",
            topIds = listOf("u-running"),
            pinnedIds = listOf("p2", "p1", "p3"),
            unpinnedIds = listOf("u2", "u1"),
            allPinnedIds = setOf("p1", "p2", "p3"),
        )
        assertEquals(listOf("u-running", "p2", "p1", "p3", "u2", "u1"), pinDrag)

        // Non-mirrored tab (pi) still saves all sections together.
        val piDrag = buildCommittedCustomOrderIds(
            tab = "pi",
            draggedSection = "flat-chats",
            pinnedSection = "flat-pinned",
            topIds = emptyList(),
            pinnedIds = listOf("p2", "p1"),
            unpinnedIds = listOf("u2", "u1"),
        )
        assertEquals(listOf("p2", "p1", "u2", "u1"), piDrag)
    }

    @Test fun desktopPinSnapshotClearsStaleLocalPinOrderWhilePreservingInFlightDragAndUnpinnedOrder() {
        // Initial desktop snapshot after startup heals stale persisted pin order while keeping unpinned custom order.
        val initialClear = desktopPinCustomOrderIdsToClear(
            previousPins = null,
            nextPins = listOf("p1", "p2", "p3"),
            knownPinnedIds = listOf("p-old"),
            hasPendingReorder = false,
        )
        assertEquals(setOf("p1", "p2", "p3", "p-old"), initialClear)

        val staleCustom = CustomThreadOrder(ids = listOf("p3", "p1", "p2", "u2", "u1"), updatedAt = 5_000L)
        val healed = removeThreadsFromCustomOrder(staleCustom, initialClear)
        assertEquals(listOf("u2", "u1"), healed?.ids)

        // With stale pins cleared, buildFlatOrderedBands renders exact desktop pinOrder while preserving unpinned order.
        val threads = listOf(
            thread("p1", updatedAt = 100L, pinned = true).copy(backend = "codex", pinOrder = 0),
            thread("p2", updatedAt = 200L, pinned = true).copy(backend = "codex", pinOrder = 1),
            thread("p3", updatedAt = 300L, pinned = true).copy(backend = "codex", pinOrder = 2),
            thread("u1", updatedAt = 400L, pinned = false).copy(backend = "codex"),
            thread("u2", updatedAt = 350L, pinned = false).copy(backend = "codex"),
        )
        val bands = buildFlatOrderedBands(threads = threads, highlights = emptyList(), custom = healed)
        assertEquals(listOf("p1", "p2", "p3"), bands.pinned.map { it.id })
        assertEquals(listOf("u2", "u1"), bands.unpinned.map { it.id })

        // Unchanged desktop snapshot does not clear a phone-only fallback order.
        assertEquals(
            emptySet<String>(),
            desktopPinCustomOrderIdsToClear(
                previousPins = listOf("p1", "p2"),
                nextPins = listOf("p1", "p2"),
                knownPinnedIds = listOf("p1", "p2"),
                hasPendingReorder = false,
            ),
        )

        // Desktop reorder clears stale local order so the computer's new order wins.
        assertEquals(
            setOf("p1", "p2", "p3"),
            desktopPinCustomOrderIdsToClear(
                previousPins = listOf("p1", "p2", "p3"),
                nextPins = listOf("p2", "p1", "p3"),
                knownPinnedIds = listOf("p1", "p2", "p3"),
                hasPendingReorder = false,
            ),
        )

        // In-flight phone reorder is protected until the command finishes.
        assertEquals(
            emptySet<String>(),
            desktopPinCustomOrderIdsToClear(
                previousPins = listOf("p1", "p2"),
                nextPins = listOf("p2", "p1"),
                knownPinnedIds = listOf("p1", "p2"),
                hasPendingReorder = true,
            ),
        )
    }
}
