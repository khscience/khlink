package vip.fengzhu.bridge

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Test

class FreefallDictationTest {
    @Test fun undoRestoresWarningsAndRetiresThePostSpeechEditor() {
        val original = FreefallDraft("请不要", "第 2 段没听清", interrupted = true)
        val editor = FreefallEditor(original)
        val old = editor.session
        val result = FreefallDraft("请不要切换页面")
        assertTrue(editor.finishDictation(editor.beginDictation(), result))
        val current = editor.session
        editor.draft = result.copy() // a normal redraw
        assertTrue(editor.canUndo)
        assertNull(editor.undoDictation(old, result))
        assertNull(editor.undoDictation(current, original))
        assertEquals(original, editor.undoDictation(current, result))
        assertFalse(editor.accepts(current))
        assertEquals(original, editor.draft)
        assertNull(editor.undoDictation(editor.session, original))
        assertFalse(editor.canUndo)
    }

    @Test fun undoOnlyCoversTheLastSuccessfulCaptureIncludingAnEmptyStart() {
        val empty = FreefallDraft()
        val editor = FreefallEditor(empty)
        val first = FreefallDraft("第一页")
        val second = FreefallDraft("第一页第二页", interrupted = true)
        assertTrue(editor.finishDictation(editor.beginDictation(), first))
        assertFalse(editor.finishDictation(editor.beginDictation(), first))
        assertEquals(empty, editor.undoDictation(editor.session, first))
        assertTrue(editor.finishDictation(editor.beginDictation(), first))
        assertTrue(editor.finishDictation(editor.beginDictation(), second))
        assertEquals(first, editor.undoDictation(editor.session, second))
        assertFalse(editor.canUndo)
    }

    @Test fun editingEvenBackToTheSameTextDiscardsTheSpokenBackup() {
        val editor = FreefallEditor(FreefallDraft("请"))
        val initial = editor.beginDictation()
        val result = FreefallDraft("请翻页")
        assertTrue(editor.finishDictation(initial, result))
        editor.draft = FreefallDraft("请勿翻页")
        assertFalse(editor.finishDictation(initial, result))
        assertEquals("请勿翻页", editor.draft.text)
        editor.draft = result
        assertNull(editor.undoDictation(editor.session, result))
    }

    @Test fun eachDictationKeepsTheCurrentDraftAndRetiresEveryPreviousEditor() {
        val editor = FreefallEditor(FreefallDraft("请"))
        val first = editor.session
        editor.draft = FreefallDraft("请不要", gap = "需要核对")
        val initial = editor.beginDictation()
        assertFalse(editor.accepts(first))
        assertEquals("请不要切换页面", appendSpeech(initial.text, "切换页面"))
        assertEquals("需要核对", initial.gap)
        val second = editor.session
        assertTrue(editor.accepts(second))
        editor.draft = initial.recognized("请不要切换页面", "")
        assertEquals(editor.draft, editor.beginDictation())
        assertFalse(editor.accepts(first))
        assertFalse(editor.accepts(second))
        val last = editor.session
        assertTrue(editor.accepts(last))
        editor.retireInput()
        assertFalse(editor.accepts(last))
    }

    @Test fun freefallConfirmationPinsTheDraftSelectionAndDictationWarning() {
        val draft = FreefallDraft("请向下滚动", gap = "第 2 段没听清", interrupted = true)
        for (selection in listOf(null, draft.text, "向下")) {
            val review = FreefallReview(draft, selection)
            assertEquals(selection ?: draft.text, review.text)
            assertEquals(draft.copy(text = review.text), review.sentDraft)
            assertNull(review.commandFor(draft.copy(text = "请向上滚动")))
            assertNull(review.commandFor(draft.copy(gap = "")))
            assertNull(review.commandFor(draft.copy(interrupted = false)))
            assertEquals(if (selection == null) draft.text else freefallTypeCommand(selection),
                review.commandFor(draft))
        }
        assertNull(FreefallReview(draft, "不支持\n换行").commandFor(draft))
    }

    @Test fun tabSwitchOnlyCancelsAStillPendingDesktopRequest() {
        val pending = setOf("draft", "freefall", "cancelListen")
        val cancel = checkNotNull(cancelListenOnFreefallSwitch("one", "input", pending))
        assertEquals(SkyAction("cancelListen", "two"), cancel.onFrame("two", pending, ""))
        assertNull(cancel.onFrame("two", setOf("draft", "freefall", "stop"), ""))
        assertNull(cancelListenOnFreefallSwitch("one", "ready", pending))
        assertNull(cancelListenOnFreefallSwitch("one", "input", setOf("listen")))
    }

    @Test fun launchSendsOnlyTheRequestedSkydiveListeningCommand() = runBlocking {
        for (account in listOf(false, true)) for (mac in listOf(false, true))
            for (prefer in listOf(false, true)) for (listen in listOf(false, true)) {
                val launchMode = SkyLaunch(account, mac, prefer, listen)
                assertEquals(account && (mac || prefer), launchMode.freefall)
                val requests = mutableListOf<org.json.JSONObject>()
                val link = SkydiveLink { packet ->
                    requests += packet
                    org.json.JSONObject().put("lease", "test").apply {
                        if (requests.size < 3) put("state", "pending").put("code", "123456")
                        else put("state", "sharing").put("allowed", org.json.JSONArray()).put("frame", requests.size.toString())
                    }
                }
                repeat(4) { link.next(listenOnConnect = launchMode.autoListen) }
                val expected = account && !mac && !prefer && listen
                assertEquals(listOf(false, expected, false, false), requests.map { it.has("listen") })
                if (expected) assertTrue(requests[1].getBoolean("listen"))
            }
    }

    @Test fun recoverCommandsOnlyForTheSameFailedWindowsTask() {
        val draft = FreefallDraft("下一页", "有一段没听清")
        for (mode in listOf("dry-run", "background")) {
            val start = FreefallTarget("editor", mode, "before", "idle", false, "", draftScope = "A")
            val accepted = start.copy(token = "after", state = "running")
            fun keep(target: FreefallTarget?) = FreefallDraftCopy.keep(start, target, draft, literal = false)
            val kept = requireNotNull(keep(accepted))
            assertFalse(kept.literal)
            assertTrue(kept.matches(accepted))
            for (state in listOf("offline", "setup", "consent", "timeout", "failed")) {
                val failed = accepted.copy(state = state, reason = "inputFocus")
                assertTrue(kept.matches(failed))
                assertFalse(kept.blocked(failed))
                assertEquals(draft, requireNotNull(keep(failed)).draft)
            }
            for (state in listOf("finished", "planned", "stopping", "stopped", "stopFailed", "waitingClient", "idle")) {
                assertFalse(kept.matches(accepted.copy(state = state)))
                assertNull(keep(accepted.copy(state = state)))
            }
            val late = accepted.copy(state = "offline")
            for (other in listOf(null, late.copy(token = "other"), late.copy(draftScope = "B"), late.copy(app = "other"),
                    late.copy(mode = "other"), late.copy(mac = true))) assertFalse(kept.matches(other))
            assertNull(keep(late.copy(token = start.token)))
            assertNull(keep(late.copy(draftScope = "B")))
            assertNull(FreefallDraftCopy.keep(start.copy(mac = true), late.copy(mac = true), draft, literal = false))
            for (reason in listOf("inputUnverified", "partial", "unknown")) {
                val result = accepted.copy(state = "failed", reason = reason)
                assertEquals(!result.preview, result.confirmation.contains("避免重复执行"))
            }
        }
    }

    @Test fun watchdogCanRotateTicketsOnlyForTheSameCommandAndGrant() {
        val before = FreefallTarget("editor", "background", "old", "idle", false, "", draftScope = "A")
        val running = before.copy(token = "new", state = "running", commandRef = "1")
        val draft = FreefallDraft("翻页")
        val kept = requireNotNull(FreefallDraftCopy.keep(before, running, draft, literal = false))
        val timeout = running.copy(token = "exited", state = "timeout")
        assertTrue(kept.matches(running.copy(token = "end", state = "stopping")))
        assertTrue(kept.matches(running.copy(token = "retry", state = "stopFailed")))
        assertTrue(kept.matches(timeout))
        assertFalse(kept.matches(timeout.copy(state = "stopped")))
        assertFalse(kept.matches(timeout.copy(commandRef = "2")))
        assertFalse(kept.matches(timeout.copy(commandRef = null)))
        assertFalse(kept.matches(timeout.copy(draftScope = "B")))
        assertFalse(kept.matches(running.copy(token = "different")))
        assertNull(FreefallDraftCopy.keep(before.copy(commandRef = "1"), running, draft, literal = false))
    }

    @Test fun windowsLiteralCopyFollowsOnlyOneApprovalAndTask() {
        val draft = FreefallDraft("海风 🐘", "有一段没听清")
        val start = FreefallTarget("editor", "background", "before", "idle", false, "", draftScope = "A")
        val accepted = start.copy(token = "after", state = "running")
        val kept = requireNotNull(FreefallDraftCopy.keep(start, accepted, draft, literal = true))
        assertTrue(kept.matches(accepted.copy(state = "finished")))
        assertTrue(kept.matches(accepted.copy(state = "timeout")))
        assertEquals(draft, kept.draft)
        assertFalse(kept.matches(null))
        for (different in listOf(accepted.copy(token = "other"), accepted.copy(draftScope = "B"),
                accepted.copy(app = "elsewhere"), accepted.copy(mode = "dry-run"), accepted.copy(mac = true),
                accepted.copy(state = "stopped"), accepted.copy(state = "idle"))) {
            assertFalse(kept.matches(different))
        }
        assertNull(FreefallDraftCopy.keep(start, accepted.copy(draftScope = "B"), draft, literal = true))
        assertNull(FreefallDraftCopy.keep(start, accepted.copy(token = start.token), draft, literal = true))
        assertNull(FreefallDraftCopy.keep(start.copy(mac = true), accepted.copy(mac = true), draft, literal = true))
        val preview = accepted.copy(mode = "dry-run")
        val simulated = requireNotNull(FreefallDraftCopy.keep(start.copy(mode = "dry-run"), preview, draft, literal = true))
        assertTrue(simulated.matches(preview.copy(state = "offline")))
        assertFalse(simulated.matches(preview.copy(state = "planned")))
        assertFalse(simulated.matches(preview.copy(state = "finished")))
        for (reason in listOf("inputFocus", "inputBlocked", "inputUnverified", "partial", "unknown")) {
            val failed = accepted.copy(state = "failed", reason = reason)
            assertEquals(reason in listOf("inputFocus", "inputBlocked"), kept.blocked(failed))
            if (reason.startsWith("input")) assertTrue(failed.status.contains("Freefall"))
        }
    }

    @Test fun interruptedWordsStayMarkedThroughMoreSpeechUntilAnEdit() {
        val original = FreefallDraft("原稿", "缺一段")
        val hidden = original.recognized("原稿下一页", "", stopped = true)
        assertTrue(hidden.warning.contains("缺一段"))
        assertTrue(hidden.warning.contains("听写已中断"))
        assertEquals("原稿下一页", hidden.text)
        assertEquals("原稿", original.text)
        assertFalse(original.interrupted)
        val more = hidden.recognized("原稿下一页暂停", "缺两段")
        assertTrue(more.warning.contains("缺两段"))
        assertTrue(more.warning.contains("听写已中断"))
        assertTrue(FreefallDraft(more.text).warning.isEmpty())
    }

    @Test fun windowsLiteralUsesOnlyTheReviewedRangeAndNeverFallsBackToTheWholeDraft() {
        val text = "请点击输入框，输入数字28。"
        fun part(start: Int, end: Int, mac: Boolean = false, source: String = text) =
            freefallLiteralText(androidx.compose.ui.text.input.TextFieldValue(source,
                androidx.compose.ui.text.TextRange(start, end)), mac)
        val start = text.indexOf("28")
        assertEquals("type \"28\"", freefallTypeCommand(part(start, start + 2)))
        assertEquals("28", part(start + 2, start))
        assertEquals(text, part(start, start))
        assertEquals(text, part(0, text.length))
        assertEquals(text, part(start, start + 2, mac = true))
        assertNull(freefallTypeCommand(part(1, 2, source = "a b")))
        assertNull(freefallTypeCommand(part(1, 2, source = "a🐘b")))
        assertEquals("🐘", part(1, 3, source = "a🐘b"))
    }

    @Test fun literalTypeRejectsPlannerFallbackAndLeavesRawTextForFreefallToQuote() {
        val plain = " 开始 \"word\"  C:\\新建\\资料  #1 🐘 "
        assertEquals("type \"$plain\"", freefallTypeCommand(plain))
        assertEquals("type \"按回车并滚动\"", freefallTypeCommand("按回车并滚动"))
        assertEquals(1200, freefallTypeCommand("a".repeat(1193))?.length)
        for (unsafe in listOf("x".repeat(1194), " ", "a\nb", "\tx", "\r", "a\u00a0b",
                "x\uD800", "a\u0000", "x\u2028", "x\u200d", "it’s")) {
            assertNull(freefallTypeCommand(unsafe))
        }
    }

    @Test fun stopOnlyAppliesToTheRunningTaskShownOnTheButton() {
        val old = FreefallTarget("Fixture", "background", "one", "running", false, "",
            draftScope = "grant", commandRef = "first")
        assertTrue(old.copy(lastReply = "progress").acceptsStopFrom(old))
        val retry = old.copy(state = "stopFailed", token = "retry")
        assertTrue(retry.acceptsStopFrom(retry))
        assertFalse(retry.acceptsStopFrom(old))
        assertFalse(old.copy(commandRef = "second").acceptsStopFrom(old))
        assertFalse(old.copy(draftScope = "replacement").acceptsStopFrom(old))
        assertFalse(old.copy(state = "stopping").acceptsStopFrom(old))
        assertFalse(old.copy(mac = true).acceptsStopFrom(old))
        val legacy = old.copy(commandRef = null)
        assertTrue(legacy.acceptsStopFrom(legacy))
        assertFalse(legacy.copy(token = "two").acceptsStopFrom(legacy))
    }

    @Test fun windowsExitIsDistinctFromStoppingOrLosingControlOfAnOlderClient() {
        val stop = FreefallTarget("Fixture", "background", "t", "stopping", false, "")
        assertTrue(stop.running && !stop.canStop && stop.status.contains("等待"))
        val failure = stop.copy(state = "stopFailed")
        assertTrue(failure.running && failure.canStop && failure.status.contains("可能仍在运行"))
        val old = stop.copy(state = "waitingClient")
        assertTrue(old.running && !old.canStop && old.status.contains("上一个"))
        assertFalse(failure.copy(mac = true).canStop)
        assertFalse(stop.copy(state = "stopped").running)
    }

    @Test fun failedActionsRequireCheckingTheScreenBeforeSendingAgain() {
        val target = FreefallTarget("Fixture", "background", "t", "failed", false, "partial")
        assertTrue(target.status.contains("部分动作已执行"))
        assertTrue(target.confirmation.contains("指定的应用"))
        assertTrue(target.confirmation.contains("请勿包含密码"))
        assertFalse(target.confirmation.contains("Mac"))
        for (result in listOf(target, target.copy(state = "timeout"), target.copy(state = "stopped"),
                target.copy(reason = "turnLimit"), target.copy(reason = "repeatInput"))) {
            assertTrue(result.confirmation.contains("避免重复执行"))
            assertFalse(result.copy(mode = "dry-run").confirmation.contains("避免重复执行"))
        }
        assertFalse(target.copy(state = "finished").confirmation.contains("避免重复执行"))
        assertTrue(target.copy(mode = "dry-run", state = "timeout").status.contains("演练超时"))
    }

    @Test fun macTracksSharedSessionWithoutClaimingAnAppOrDesktopWhisper() {
        val data = org.json.JSONObject().put("app", "Freefall").put("mode", "background")
            .put("mac", true).put("token", "tag").put("whisper", true)
        val target = requireNotNull(FreefallTarget.parse(data))
        assertTrue(target.mac)
        assertFalse(target.whisper)
        assertTrue(target.confirmation.contains("整个屏幕"))
        assertTrue(target.confirmation.contains("不会停止"))
        assertTrue(target.copy(mode = "dry-run").confirmation.contains("不会点击"))
        assertTrue(target.copy(state = "needsInput").status.contains("补充"))
        assertTrue(target.copy(state = "busy").status.contains("其他任务"))
    }

    @Test fun windowsSpokenTextIsNotAMacQuestionOrAnActionResult() {
        val data = org.json.JSONObject().put("app", "notepad").put("mode", "background")
            .put("token", "t").put("state", "finished").put("lastReply", "继续？")
        val target = requireNotNull(FreefallTarget.parse(data))
        assertEquals("继续？", target.lastReply)
        assertNull(target.question)
        assertTrue(target.status.contains("核对"))
        assertNull(FreefallTarget.parse(data.put("mac", true))?.lastReply)
        for (state in listOf("idle", "running", "stopped", "failed", "needsInput"))
            assertNull(FreefallTarget.parse(data.put("mac", false).put("state", state))?.lastReply)
        assertNull(FreefallTarget.parse(data.put("state", "planned").put("lastReply", "x".repeat(1201)))?.lastReply)
    }

    @Test fun windowsReplyPreviewIsOnlyForAVisibleReply() {
        val data = org.json.JSONObject().put("app", "notepad").put("mode", "dry-run")
            .put("token", "t").put("state", "planned").put("lastReply", "检查结果")
        fun preview() = requireNotNull(FreefallTarget.parse(data)).replyPreview
        assertFalse(preview())
        data.put("replyPreview", "true")
        assertFalse(preview())
        data.put("replyPreview", true)
        assertTrue(preview())
        data.put("state", "failed")
        assertFalse(preview())
        data.put("state", "finished").put("mac", true)
        assertFalse(preview())
        data.put("mac", false).put("lastReply", "")
        assertFalse(preview())
    }

    @Test fun onlyCurrentMacQuestionsAreShownAndTheAnswerIsASeparateRequest() {
        val data = org.json.JSONObject().put("app", "Freefall").put("mode", "dry-run")
            .put("token", "t").put("state", "needsInput").put("question", "向哪个方向？")
        assertNull(FreefallTarget.parse(data)?.question)
        val target = requireNotNull(FreefallTarget.parse(data.put("mac", true)))
        assertEquals("向哪个方向？", target.question)
        assertTrue(target.confirmation.contains("新请求"))
        assertTrue(target.confirmation.contains("不会点击"))
        assertNull(FreefallTarget.parse(data.put("state", "busy"))?.question)
        data.put("state", "needsInput")
        for (hidden in listOf("  ", "x".repeat(1201), org.json.JSONArray().put("private"))) {
            val missing = requireNotNull(FreefallTarget.parse(data.put("question", hidden)))
            assertNull(missing.question)
            assertTrue(missing.status.contains("请查看 Mac"))
        }
    }

    @Test fun dryRunFailuresDescribePlansInsteadOfWarningThatActionsWereExecuted() {
        val value = org.json.JSONObject().put("app", "notepad").put("token", "abc")
            .put("mode", "dry-run").put("state", "failed")
        for ((reason, hint) in mapOf("repeatInput" to "重复输入", "turnLimit" to "轮次", "stuck" to "无进展",
                "partial" to "未完成", "private details" to "未完成")) {
            val target = requireNotNull(FreefallTarget.parse(value.put("reason", reason)))
            assertTrue(target.status, target.status.contains("演练") && target.status.contains(hint))
            assertTrue(target.status, target.status.contains("没有点击或输入"))
            assertFalse(target.status.contains("private details"))
            assertFalse(target.status.contains("已执行") || target.status.contains("可能已"))
            assertFalse(target.confirmation.contains("避免重复执行"))
        }
    }

    @Test fun stepReceiptIsNotTaskCompletionAndOnlyAppliesToInterruptedWindowsActions() {
        fun message(ack: Any?, mode: String = "background", mac: Boolean = false,
                    state: String = "failed", reason: String = "turnLimit") =
            FreefallTarget.parse(org.json.JSONObject()
                .put("app", "notepad").put("token", "abc").put("mode", mode).put("mac", mac)
                .put("reason", reason).put("state", state).put("stepAcknowledged", ack))!!.status
        val notice = message(true)
        assertTrue(notice.contains("部分步骤成功") && notice.contains("轮次上限") && notice.contains("勿直接重发"))
        assertFalse(notice.contains("已完成"))
        assertTrue(message(true, reason = "offTarget").contains("窗口"))
        assertFalse(message(null).contains("部分步骤成功"))
        assertEquals(message(null), message("true"))
        for (state in listOf("timeout", "stopped")) {
            assertTrue(message(true, state = state).contains("部分步骤成功"))
            assertFalse(message(null, state = state).contains("部分步骤成功"))
        }
        assertEquals(message(null, mac = true), message(true, mac = true))
        assertEquals(message(null, "dry-run"), message(true, "dry-run"))
        for (state in listOf("running", "idle", "finished", "planned"))
            assertEquals(message(null, state = state), message(true, state = state))
    }

    @Test fun repeatProtectionExplainsItsScopeAndKeepsPartialResultsVisible() {
        val obj = org.json.JSONObject().put("app", "notepad").put("token", "x")
            .put("mode", "background").put("state", "failed").put("reason", "repeatBlocked")
        assertFalse(FreefallTarget.parse(obj)!!.confirmation.contains("不同输入框"))
        val guarded = FreefallTarget.parse(obj.put("guardTyping", true))!!
        assertTrue(guarded.confirmation.contains("不同输入框"))
        assertTrue(guarded.confirmation.contains("避免重复执行"))
        assertTrue(guarded.status.contains("已拦截重复输入"))
        val partial = FreefallTarget.parse(obj.put("stepAcknowledged", true))!!
        assertTrue(partial.status.contains("部分步骤成功，已拦截重复输入"))
        assertFalse(FreefallTarget.parse(obj.put("mode", "dry-run"))!!.confirmation.contains("不同输入框"))
        assertFalse(FreefallTarget.parse(obj.put("mode", "background").put("mac", true))!!.confirmation.contains("不同输入框"))
    }

    @Test fun failedTaskExplainsModelAndWindowErrorsWithoutDisplayingRawDetails() {
        fun status(reason: String, state: String = "failed") = FreefallTarget.parse(org.json.JSONObject()
            .put("app", "notepad").put("token", "abc").put("mode", "background")
            .put("state", state).put("reason", reason))!!.status
        assertTrue(status("turnLimit").contains("轮次"))
        assertTrue(status("repeatInput").contains("重复输入"))
        assertTrue(status("stuck").contains("无进展"))
        assertTrue(status("offTarget").contains("窗口"))
        assertEquals(status(""), status("private details"))
        assertEquals("正在处理", status("repeatInput", "running"))
    }

    private fun audio() = ByteArray(SkyVoicePacker.BLOCK) { 11 }

    @Test fun pausesKeepSoftOnsetsAndWhisperReceivesClipsInOrder() = runBlocking {
        val text = mutableListOf<String>()
        val recorded = mutableListOf<List<ByteArray>>()
        val recordingDone = CompletableDeferred<Unit>()
        continuousDictation({ _, push ->
            val pcm = audio()
            repeat(200) { push(pcm, 0f) }
            repeat(4) { push(pcm, .4f) }
            repeat(12) { push(pcm, 0f) }
            pcm.fill(19)
            repeat(2) { push(pcm, .5f) }
            pcm.fill(0)
        }, { false }, {}, { recordingDone.complete(Unit) }, { batch ->
            withTimeout(3000) { recordingDone.await() }
            recorded.add(batch)
            batch.first().first().toString()
        }, { text.add(it) })
        assertEquals(listOf("11", "19"), text)
        assertEquals(listOf(21, 5), recorded.map { it.size })
        assertTrue(recorded.flatten().all { pcm -> pcm.all { it == 0.toByte() } })
    }

    @Test fun emptyMiddlePhraseDoesNotStopTheNextSentence() = runBlocking {
        val missing = mutableListOf<Int>()
        val heard = mutableListOf<String>()
        val source = List(3) { CompletableDeferred<Unit>() }
        var calls = 0
        withTimeout(5000) {
            continuousDictation({ _, push ->
                repeat(3) { i ->
                    repeat(6) { push(audio(), .5f) }
                    repeat(12) { push(audio(), 0f) }
                    source[i].await()
                }
            }, { false }, {}, {}, {
                val i = calls++
                source[i].complete(Unit)
                if (i == 1) throw EmptyDictation()
                if (i == 0) "第一页" else "第三页"
            }, { heard.add(it) }, { missing.add(it) })
        }
        assertEquals(listOf(2), missing)
        assertEquals(listOf("第一页", "第三页"), heard)
    }

    @Test fun blankLimitResetsOnlyAfterAValidPhraseAndFinallyStopsRecording() = runBlocking {
        val processed = List(6) { CompletableDeferred<Unit>() }
        val recorded = mutableListOf<List<ByteArray>>()
        val missing = mutableListOf<Int>()
        val heard = mutableListOf<String>()
        val ended = CompletableDeferred<Unit>()
        val failure = runCatching {
            withTimeout(5000) {
                continuousDictation({ _, push ->
                    try {
                        for (ack in processed) {
                            repeat(6) { push(audio(), .5f) }
                            repeat(12) { push(audio(), 0f) }
                            ack.await()
                        }
                        awaitCancellation()
                    } finally { ended.complete(Unit) }
                }, { false }, {}, {}, { batch ->
                    recorded.add(batch)
                    processed[recorded.lastIndex].complete(Unit)
                    if (recorded.size != 3) throw EmptyDictation()
                    "下一页"
                }, { heard.add(it) }, { missing.add(it) })
            }
        }.exceptionOrNull()
        assertTrue(failure?.message.orEmpty().contains("连续三段"))
        assertEquals(listOf(1, 2, 4, 5, 6), missing)
        assertEquals(listOf("下一页"), heard)
        assertTrue(ended.isCompleted)
        assertTrue(recorded.flatten().all { b -> b.all { it == 0.toByte() } })
    }

    @Test fun silenceAndOneIsolatedClickDoNotSendAnything() = runBlocking {
        val pcm = audio()
        continuousDictation({ _, push ->
            repeat(900) { push(pcm, if (it == 8) .9f else 0f) }
        }, { false }, {}, {}, { error("unexpected audio") }, { fail() })
    }

    @Test fun longSentenceUsesThePreviousPauseWithoutLosingOrRepeatingSamples() = runBlocking {
        // A 240 ms gap ends just before the normal early cut at 8.1 s.
        // Both neighbouring words would otherwise land in the 10 s packet.
        val expected = (0 until 205).map { it.toByte() }
        val sizes = mutableListOf<Int>()
        val frames = mutableListOf<Byte>()
        val retained = mutableListOf<ByteArray>()
        continuousDictation({ _, push ->
            for (i in expected.indices) {
                val pcm = audio().also { it[0] = expected[i] }
                push(pcm, if (i in 129..132) 0f else .7f)
            }
        }, { false }, {}, {}, { batch ->
            sizes.add(batch.size)
            retained.addAll(batch)
            frames.addAll(batch.map { it[0] })
            "ok"
        }, {})
        assertEquals(listOf(131, 74), sizes)
        assertEquals(expected, frames)
        assertTrue(retained.all { pcm -> pcm.all { it == 0.toByte() } })
    }

    @Test fun shorterTakeAndBriefHesitationDoNotForceAnEarlyCut() = runBlocking {
        for (size in listOf(142, 166)) {
            val sizes = mutableListOf<Int>()
            continuousDictation({ _, push ->
                repeat(size) { push(audio(), if (it in 126..129 || it in 134..136) 0f else .6f) }
            }, { false }, {}, {}, { batch -> sizes.add(batch.size); "ok" }, {})
            if (size == 142) assertEquals(listOf(size), sizes)
            else assertEquals(listOf(128, 38), sizes)
        }
    }

    @Test fun fullQueueKeepsAllAudioWhenAForcedCutFindsAnEarlierPause() = runBlocking {
        val receiving = CompletableDeferred<Unit>()
        val drained = CompletableDeferred<Unit>()
        val captured = mutableListOf<Int>()
        val retained = mutableListOf<ByteArray>()
        withTimeout(5000) {
            continuousDictation({ stop, push ->
                // One being transcribed, two queued. The next split cannot
                // hand over its prefix, so retain both halves as one clip.
                repeat(3) { n ->
                    // Long phrases must still force a hand-off under load.
                    repeat(88) { push(audio(), .5f) }
                    repeat(12) { push(audio(), 0f) }
                    if (n == 0) receiving.await()
                }
                repeat(166) { i ->
                    assertFalse(stop())
                    push(audio().also { it[0] = i.toByte() }, if (i in 120..125) 0f else .6f)
                }
                assertTrue(stop())
            }, { false }, {}, { early ->
                assertTrue(early)
                drained.complete(Unit)
            }, { batch ->
                receiving.complete(Unit)
                drained.await()
                captured.add(batch.size)
                retained.addAll(batch)
                if (captured.size == 4) assertEquals((0..165).map { it.toByte() }, batch.map { it[0] })
                "ok"
            }, {})
        }
        assertEquals(listOf(100, 100, 100, 166), captured)
        assertTrue(retained.all { pcm -> pcm.all { it == 0.toByte() } })
    }

    @Test fun successiveLongCutsRetainEachSampleOnlyOnce() = runBlocking {
        val received = mutableListOf<Int>()
        val sizes = mutableListOf<Int>()
        val source = (0 until 355).toList()
        continuousDictation({ _, push ->
            for (i in source) {
                val pcm = audio()
                pcm[0] = i.toByte()
                pcm[1] = (i / 256).toByte()
                push(pcm, if (i in 116..121 || i in 235..240) 0f else .6f)
            }
        }, { false }, {}, {}, { batch ->
            sizes.add(batch.size)
            received.addAll(batch.map { 256 * it[1] + (it[0].toInt() and 255) })
            "ok"
        }, {})
        assertEquals(listOf(119, 119, 117), sizes)
        assertEquals(source, received)
    }

    @Test fun continuousSpeechStaysWithinTheWireLimit() = runBlocking {
        val sizes = mutableListOf<Int>()
        val pcm = audio()
        continuousDictation({ _, push ->
            repeat(330) { push(pcm, .6f) }
        }, { false }, {}, {}, { it.size.toString() }, { sizes.add(it.toInt()) })
        assertEquals(listOf(166, 164), sizes)
    }

    @Test fun cancellationDoesNotLeakPartialTextAndReleasesRecorder() = runBlocking {
        val stop = CompletableDeferred<Unit>()
        val started = CompletableDeferred<List<ByteArray>>()
        val job = launch {
            continuousDictation({ _, push ->
                try {
                    repeat(4) { push(audio(), .6f) }
                    repeat(12) { push(audio(), 0f) }
                    awaitCancellation()
                } finally { stop.complete(Unit) }
            }, { false }, {}, {}, { started.complete(it); awaitCancellation() }, { fail() })
        }
        val pcm = withTimeout(3000) { started.await() }
        job.cancelAndJoin()
        assertTrue(stop.isCompleted)
        assertTrue(pcm.all { b -> b.all { it == 0.toByte() } })
    }

    @Test fun slowRecognitionKeepsEightPacedPhrasesIncludingTheFinalNegation() = runBlocking {
        val receiving = CompletableDeferred<Unit>()
        val released = CompletableDeferred<Unit>()
        val delivered = mutableListOf<ByteArray>()
        val chunks = mutableListOf<Int>()
        val sent = mutableListOf<Byte>()
        var early = false
        withTimeout(5000) {
            continuousDictation({ stop, push ->
                for ((index, length) in listOf(26, 30, 34, 30, 32, 29, 30, 31).withIndex()) {
                    if (stop()) break
                    repeat(length) { i ->
                        val tag = sent.size.toByte()
                        sent.add(tag)
                        push(audio().also { it[0] = tag }, if (i >= length - 12) 0f else .6f)
                    }
                    if (index == 0) receiving.await()
                }
            }, { false }, {}, { stopped ->
                early = stopped
                released.complete(Unit)
            }, { batch ->
                receiving.complete(Unit)
                released.await()
                chunks.add(batch.size)
                for (frame in batch) {
                    assertEquals(sent[delivered.size], frame[0])
                    delivered.add(frame)
                }
                "ok"
            }, {})
        }
        assertEquals(242, delivered.size)
        assertFalse(early)
        assertTrue(chunks.size <= 4 && chunks.all { it in 5..166 })
        assertTrue(delivered.all { b -> b.all { it == 0.toByte() } })
    }

    @Test fun queuedShortPhraseStillProvidesABoundaryBeforeALongSentence() = runBlocking {
        for (silence in listOf(12, 2000)) {
            val first = CompletableDeferred<Unit>()
            val released = CompletableDeferred<Unit>()
            val seen = mutableListOf<List<Int>>()
            withTimeout(5000) {
                continuousDictation({ stop, push ->
                    fun frames(n: Int, tag: Int, volume: Float) {
                        repeat(n) {
                            assertFalse(stop())
                            push(audio().also { it[0] = tag.toByte() }, volume)
                        }
                    }
                    repeat(2) { n ->
                        frames(6, n + 1, .5f)
                        frames(12, 0, 0f)
                        if (n == 0) first.await()
                    }
                    frames(6, 3, .5f)
                    frames(silence - 5, 0, 0f)
                    frames(5, 4, .05f) // quiet onset of the next word
                    frames(152, 5, .5f)
                }, { false }, {}, { early ->
                    assertFalse(early)
                    released.complete(Unit)
                }, { batch ->
                    first.complete(Unit)
                    released.await()
                    seen.add(batch.map { it[0].toInt() })
                    "ok"
                }, {})
            }
            assertEquals(4, seen.size)
            assertEquals(List(6) { 3 }, seen[2].filter { it != 0 })
            assertEquals(List(5) { 4 } + List(152) { 5 }, seen[3].filter { it != 0 })
            assertTrue(seen.all { it.size in 5..166 })
        }
    }

    @Test fun pendingPhraseIsSentDuringSilenceAsSoonAsTheComputerCatchesUp() = runBlocking {
        val first = CompletableDeferred<Unit>()
        val allowNext = CompletableDeferred<Unit>()
        val second = CompletableDeferred<Unit>()
        val third = CompletableDeferred<Unit>()
        val sizes = mutableListOf<Int>()
        withTimeout(5000) {
            continuousDictation({ _, push ->
                repeat(3) { i ->
                    repeat(6) { push(audio(), .5f) }
                    repeat(12) { push(audio(), 0f) }
                    if (i == 0) first.await()
                }
                repeat(300) { push(audio(), 0f) }
                allowNext.complete(Unit)
                second.await()
                push(audio(), 0f)
                // No next word or tap on Finish needed to see this result.
                third.await()
            }, { false }, {}, { assertFalse(it) }, { clip ->
                sizes.add(clip.size)
                when (sizes.size) {
                    1 -> { first.complete(Unit); allowNext.await() }
                    2 -> second.complete(Unit)
                    3 -> third.complete(Unit)
                }
                "ok"
            }, {})
        }
        assertEquals(listOf(18, 18, 23), sizes)
    }

    @Test fun busyComputerKeepsAllCapturedSentencesInOrderAfterReleasingTheMicrophone() = runBlocking {
        for (endInSpeech in listOf(false, true)) {
            val first = CompletableDeferred<Unit>()
            val released = CompletableDeferred<Unit>()
            val ended = CompletableDeferred<Unit>()
            val audioReceived = mutableListOf<List<ByteArray>>()
            val words = mutableListOf<String>()
            var phrases = 0
            withTimeout(5000) {
                continuousDictation({ stop, push ->
                    try {
                        for (i in 1..5) {
                            if (stop()) break
                            phrases++
                            val pcm = audio().also { it.fill(i.toByte()) }
                            repeat(88) { push(pcm, .6f) }
                            if (i == 4 && endInSpeech) break
                            repeat(12) { push(pcm, 0f) }
                            if (i == 1) first.await()
                        }
                    } finally { released.complete(Unit) }
                }, { false }, {}, {
                    assertTrue(released.isCompleted)
                    assertEquals(!endInSpeech, it)
                    ended.complete(Unit)
                }, { batch ->
                    audioReceived.add(batch)
                    first.complete(Unit)
                    ended.await()
                    batch.first()[0].toString()
                }, { words.add(it) })
            }
            assertEquals(4, phrases)
            assertEquals(listOf("1", "2", "3", "4"), words)
            assertTrue(audioReceived.flatten().all { pcm -> pcm.all { it == 0.toByte() } })
        }
    }

    @Test fun cancelWhileBusyDoesNotSendQueuedSpeechOrAppendLateWords() = runBlocking {
        val first = CompletableDeferred<List<ByteArray>>()
        val ended = CompletableDeferred<Unit>()
        var deliveries = 0
        val job = launch {
            continuousDictation({ stop, push ->
                while (!stop()) {
                    repeat(4) { push(audio(), .6f) }
                    repeat(12) { push(audio(), 0f) }
                    first.await()
                }
            }, { false }, {}, { ended.complete(Unit) }, { batch ->
                deliveries++
                first.complete(batch)
                awaitCancellation()
            }, { fail("cancelled text") })
        }
        withTimeout(5000) { ended.await() }
        job.cancelAndJoin()
        assertEquals(1, deliveries)
        assertTrue(first.await().all { b -> b.all { it == 0.toByte() } })
    }

    @Test fun captureIgnoringStopCannotGrowTheQueue() = runBlocking {
        val result = runCatching {
            withTimeout(3000) {
                continuousDictation({ _, push ->
                    val pcm = audio()
                    repeat(10) {
                        repeat(88) { push(pcm, .6f) }
                        repeat(12) { push(pcm, 0f) }
                    }
                }, { false }, {}, {}, { awaitCancellation() }, { fail() })
            }
        }
        assertTrue(result.exceptionOrNull()?.message.orEmpty().contains("跟不上"))
    }

    @Test fun speechAfterTypingHonorsSpacesAndRejectsBlankResults() {
        assertEquals("page 2", appendSpeech("page", "2"))
        assertEquals("go home", appendSpeech("go ", "home"))
        assertEquals("第2页", appendSpeech("第2", "页"))
        assertTrue(runCatching { appendSpeech("keep", "") }.isFailure)
        assertTrue(runCatching { appendSpeech("keep", "   ") }.isFailure)
        assertTrue(runCatching { appendSpeech("a".repeat(1199), "b") }.isFailure)
    }

    @Test fun draftBoundariesAreValidated() {
        assertEquals("scroll down", appendSpeech("scroll", "down"))
        assertEquals("向下滚动", appendSpeech("向下", "滚动"))
        assertTrue(runCatching { appendSpeech("a".repeat(1200), "b") }.isFailure)
    }
}
