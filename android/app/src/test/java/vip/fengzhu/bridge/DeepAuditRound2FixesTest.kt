package vip.fengzhu.bridge

import androidx.lifecycle.Lifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.AEADBadTagException

class DeepAuditRound2FixesTest {

    // ---- A-1: WeChat Markdown HTML allowlist sanitizer & CSP nonce ----

    @Test
    fun wechatSanitizerBlocksBypassPayloadsAndPreservesSafeMarkup() {
        val evil = """
            <scr<script>ipt>alert(1)</scr</script>ipt>
            <svg/onload=alert(2)><script>alert(3)</script></svg>
            <iframe srcdoc="<script>alert(4)</script>">hidden</iframe>
            <math><mtext><script>alert(5)</script></mtext></math>
            <a href="&#106;avascript:alert(6)">dec</a>
            <a href="&#x6a;avascript:alert(7)">hex</a>
            <a href="java&#x09;script:alert(8)">tab</a>
            <a href="&#0000106avascript:alert(9)">nosemi</a>
            <a href="vbscript:msgbox(1)">vb</a>
            <a href="data:text/html,<script>alert(10)</script>">datahtml</a>
            <a href="//evil.example/phish">proto-rel</a>
            <img src="data:image/svg+xml;base64,PHN2Zz4=" onerror="alert(11)" data-orig-src="local:/secret">
            <div style="background:url(javascript:alert(12)); color: #0078d4; width: expression(alert(13))" align="center">safe text</div>
            <a href="https://khsci.vip/docs" title="Docs">ok-https</a>
            <a href="mailto:test@example.com">ok-mail</a>
            <a href="#section-2">ok-frag</a>
            <a href="notes/guide.md">ok-rel</a>
            <img src="data:image/png;base64,iVBORw0KGgo=" alt="pixel">
            <details open><summary>展开</summary><mark>重点</mark></details>
        """.trimIndent()

        val cleaned = sanitizeWechatHtml(evil)

        assertFalse(cleaned.contains("<script", ignoreCase = true))
        assertFalse(cleaned.contains("<svg", ignoreCase = true))
        assertFalse(cleaned.contains("<iframe", ignoreCase = true))
        assertFalse(cleaned.contains("<math", ignoreCase = true))
        assertFalse(cleaned.contains("onload", ignoreCase = true))
        assertFalse(cleaned.contains("onerror", ignoreCase = true))
        assertFalse(cleaned.contains("srcdoc", ignoreCase = true))
        assertFalse(cleaned.contains("data-orig-src", ignoreCase = true))
        assertFalse(cleaned.contains("javascript:", ignoreCase = true))
        assertFalse(cleaned.contains("vbscript:", ignoreCase = true))
        assertFalse(cleaned.contains("data:text/html", ignoreCase = true))
        assertFalse(cleaned.contains("data:image/svg+xml", ignoreCase = true))
        assertFalse(cleaned.contains("//evil.example", ignoreCase = true))
        assertFalse(cleaned.contains("expression(", ignoreCase = true))
        assertFalse(cleaned.contains("url(", ignoreCase = true))

        assertTrue(cleaned.contains("""<div style="color: #0078d4" align="center">safe text</div>"""))
        assertTrue(cleaned.contains("""<a href="https://khsci.vip/docs" title="Docs">ok-https</a>"""))
        assertTrue(cleaned.contains("""<a href="mailto:test@example.com">ok-mail</a>"""))
        assertTrue(cleaned.contains("""<a href="#section-2">ok-frag</a>"""))
        assertTrue(cleaned.contains("""<a href="notes/guide.md">ok-rel</a>"""))
        assertTrue(cleaned.contains("""<img src="data:image/png;base64,iVBORw0KGgo=" alt="pixel">"""))
        assertTrue(cleaned.contains("""<details open><summary>展开</summary><mark>重点</mark></details>"""))
    }

    @Test
    fun wechatDocumentInjectsUniquePerRenderCspNonceOnlyOnReaderScript() {
        val docA = renderWechatMarkdownDocument("hello <script>alert(1)</script>", "/docs/a.md", "host-a.invalid")
        val docB = renderWechatMarkdownDocument("hello", "/docs/a.md", "host-a.invalid")

        assertTrue(docA.scriptNonce.length >= 24)
        assertNotEquals(docA.scriptNonce, docB.scriptNonce)
        assertTrue(docA.html.contains("""<script nonce="${docA.scriptNonce}">"""))
        assertEquals(1, Regex("""<script\b""", RegexOption.IGNORE_CASE).findAll(docA.html).count())

        val csp = wechatArticleCspHeader("host-a.invalid", docA.scriptNonce)
        assertEquals(
            "default-src 'none'; img-src https://host-a.invalid https: data:; style-src 'unsafe-inline'; script-src 'nonce-${docA.scriptNonce}'",
            csp,
        )
    }

    // ---- A-2: Trusted bridge server URL validation ----

    @Test
    fun trustedBridgeServerRejectsHostSuffixUserInfoPortAndPathPrefixTricks() {
        val trusted = listOf("https://khsci.vip/fengzhu-bridge", "https://45.59.131.115/")

        assertTrue(isTrustedBridgeServer("https://khsci.vip/fengzhu-bridge", trusted))
        assertTrue(isTrustedBridgeServer("https://KHSCI.VIP:443/fengzhu-bridge/v2", trusted))
        assertTrue(isTrustedBridgeServer("https://45.59.131.115/fengzhu-bridge", trusted))

        // Spoofing vectors must all be rejected
        assertFalse(isTrustedBridgeServer("https://khsci.vip.evil.com/fengzhu-bridge", trusted))
        assertFalse(isTrustedBridgeServer("https://khsci.vip@evil.com/fengzhu-bridge", trusted))
        assertFalse(isTrustedBridgeServer("https://user:pass@khsci.vip/fengzhu-bridge", trusted))
        assertFalse(isTrustedBridgeServer("https://khsci.vip:8443/fengzhu-bridge", trusted))
        assertFalse(isTrustedBridgeServer("https://khsci.vip/fengzhu-bridge-evil", trusted))
        assertFalse(isTrustedBridgeServer("https://khsci.vip/fengzhu-bridge/../other", trusted))
        assertFalse(isTrustedBridgeServer("https://khsci.vip/", trusted))
        assertFalse(isTrustedBridgeServer("http://khsci.vip/fengzhu-bridge", trusted))

        // Open-source mode (empty trusted list) still requires clean https without userinfo
        assertTrue(isTrustedBridgeServer("https://self-hosted.example.test/bridge", emptyList()))
        assertFalse(isTrustedBridgeServer("https://user:pass@self-hosted.example.test/bridge", emptyList()))
        assertFalse(isTrustedBridgeServer("http://self-hosted.example.test/bridge", emptyList()))
        assertFalse(isTrustedBridgeServer("https://", emptyList()))
    }

    // ---- A-3: Do not wipe lastViewedThreadId before threads finish loading ----

    @Test
    fun autoCloseMissingThreadWaitsUntilThreadsLoaded() {
        assertFalse(shouldAutoCloseMissingThread(threadsLoaded = false, selectedId = "t-1", shownId = "t-1", targetFound = false))
        assertTrue(shouldAutoCloseMissingThread(threadsLoaded = true, selectedId = "t-1", shownId = "t-1", targetFound = false))
        assertFalse(shouldAutoCloseMissingThread(threadsLoaded = true, selectedId = "t-1", shownId = "t-1", targetFound = true))
        assertFalse(shouldAutoCloseMissingThread(threadsLoaded = true, selectedId = "t-2", shownId = "t-1", targetFound = false))
    }

    // ---- A-4: Preview background key lookup & cancel path resolution ----

    @Test
    fun cancelPreviewTaskUsesBaseKeyForPreviewPathAndPrefixedKeyForBackgroundTasks() {
        val baseKey = "scope-1|I:/vid/demo.mp4"
        val previewBgKey = backgroundTaskKeyForTransfer(baseKey, preview = true)
        val originalBgKey = backgroundTaskKeyForTransfer(baseKey, preview = false)

        assertEquals(backgroundPreviewKey(baseKey), previewBgKey)
        assertEquals(baseKey, originalBgKey)

        val activePreviews = mutableMapOf(baseKey to "I:/vid/.cache/demo-720p.mp4")

        // Cancelling the original download must NOT steal/remove the concurrent preview path.
        assertNull(resolveCancelPreviewPath(activePreviews, baseKey, preview = false))
        assertEquals("I:/vid/.cache/demo-720p.mp4", activePreviews[baseKey])

        // Cancelling the preview task resolves via baseKey and removes the entry.
        assertEquals("I:/vid/.cache/demo-720p.mp4", resolveCancelPreviewPath(activePreviews, baseKey, preview = true))
        assertTrue(activePreviews.isEmpty())
    }

    // ---- A-5: Account data isolation & logout generation guard & workbenchScope ----

    @Test
    fun accountCleanupCoordinatorSkipsStaleLogoutWipeAfterFastRelogin() = runBlocking {
        val coordinator = AccountCleanupCoordinator()
        val wipeCount = AtomicInteger(0)

        val logoutGen = coordinator.nextGeneration()
        val loginGen = coordinator.nextGeneration()

        // New login runs its cleanup first.
        assertTrue(coordinator.runCleanup(loginGen) { wipeCount.incrementAndGet() })
        assertEquals(1, wipeCount.get())

        // Delayed async logout wipe from earlier generation MUST be ignored.
        assertFalse(coordinator.runCleanup(logoutGen) { wipeCount.incrementAndGet() })
        assertEquals(1, wipeCount.get())
    }

    @Test
    fun workbenchScopeChangesAcrossDirectModeAndAccountKeyRotation() {
        val keyA = ByteArray(32) { 1 }
        val keyB = ByteArray(32) { 2 }

        val cloudA = workbenchScopeDigestInput("https://khsci.vip", "acc-1", "pc-1", true, directMode = false, accountKey = keyA)
        val directA = workbenchScopeDigestInput("https://khsci.vip", "acc-1", "pc-1", true, directMode = true, accountKey = keyA)
        val cloudB = workbenchScopeDigestInput("https://khsci.vip", "acc-1", "pc-1", true, directMode = false, accountKey = keyB)

        assertNotEquals(cloudA, directA)
        assertNotEquals(cloudA, cloudB)
        assertNotEquals(directA, cloudB)
    }

    // ---- A-6: Stale 401 token race guard ----

    @Test
    fun staleAccessToken401IsIgnoredWhenTokenWasAlreadyRefreshed() {
        assertTrue(shouldIgnoreStaleAccessTokenRejection(rejectedToken = "tok-old", currentAccessToken = "tok-new"))
        assertFalse(shouldIgnoreStaleAccessTokenRejection(rejectedToken = "tok-cur", currentAccessToken = "tok-cur"))
        assertFalse(shouldIgnoreStaleAccessTokenRejection(rejectedToken = "tok-cur", currentAccessToken = null))
        assertFalse(shouldIgnoreStaleAccessTokenRejection(rejectedToken = null, currentAccessToken = "tok-new"))
    }

    // ---- A-7: Reconnect exponential backoff cap raised to 30s ----

    @Test
    fun reconnectBackoffScalesExponentiallyUpToThirtySeconds() {
        assertEquals(500L, reconnectBackoffDelayMs(0))
        assertEquals(1_000L, reconnectBackoffDelayMs(1))
        assertEquals(2_000L, reconnectBackoffDelayMs(2))
        assertEquals(4_000L, reconnectBackoffDelayMs(3))
        assertEquals(8_000L, reconnectBackoffDelayMs(4))
        assertEquals(16_000L, reconnectBackoffDelayMs(5))
        assertEquals(30_000L, reconnectBackoffDelayMs(6))
        assertEquals(30_000L, reconnectBackoffDelayMs(20))
    }

    // ---- A-8: Config-change & history intent replay guard ----

    @Test
    fun launchIntentOnlyConsumedOnFreshNonHistoryStart() {
        val historyFlag = 0x00100000
        assertTrue(shouldConsumeLaunchIntent(savedInstanceStatePresent = false, intentFlags = 0, launchedFromHistoryFlag = historyFlag))
        assertFalse(shouldConsumeLaunchIntent(savedInstanceStatePresent = true, intentFlags = 0, launchedFromHistoryFlag = historyFlag))
        assertFalse(shouldConsumeLaunchIntent(savedInstanceStatePresent = false, intentFlags = historyFlag, launchedFromHistoryFlag = historyFlag))
    }

    // ---- A-9: Persisted OAuth PendingKhsciLogin TTL ----

    @Test
    fun pendingKhsciLoginRoundTripsWithinTtlAndRejectsExpiredEntries() {
        val createdAt = 1_700_000_000_000L
        val login = PendingKhsciLogin(
            server = "https://khsci.vip/fengzhu-bridge",
            state = "state-abc",
            codeVerifier = "verifier-xyz",
            redirectUri = "khlink://oauth/callback",
            createdAt = createdAt,
        )
        val encoded = encodePendingKhsciLogin(login)

        assertEquals(login, decodePendingKhsciLogin(encoded, now = createdAt + 60_000L))
        assertEquals(login, decodePendingKhsciLogin(encoded, now = createdAt + PENDING_KHSCI_LOGIN_TTL_MS))
        assertNull(decodePendingKhsciLogin(encoded, now = createdAt + PENDING_KHSCI_LOGIN_TTL_MS + 1L))
        assertNull(decodePendingKhsciLogin("{invalid"))
        assertNull(decodePendingKhsciLogin("""{"server":"","state":"s","codeVerifier":"v","createdAt":1000}"""))
    }

    // ---- A-10: Corrupt device private key recovery ----

    @Test
    fun corruptDevicePrivateKeyIsClearedAndRegeneratedCleanly() {
        val freshKey = ByteArray(32) { 7 }
        var cleared = false
        val recoveredAfterAead = unwrapOrRegenerateDeviceKey(
            stored = "bad-blob",
            unwrap = { throw AEADBadTagException("Tag mismatch") },
            clearCorrupt = { cleared = true },
            generateAndSave = { freshKey },
        )
        assertTrue(cleared)
        assertArrayEquals(freshKey, recoveredAfterAead)

        cleared = false
        val recoveredAfterBadBase64 = unwrapOrRegenerateDeviceKey(
            stored = "!!!",
            unwrap = { throw IllegalArgumentException("bad base64") },
            clearCorrupt = { cleared = true },
            generateAndSave = { freshKey },
        )
        assertTrue(cleared)
        assertArrayEquals(freshKey, recoveredAfterBadBase64)

        val validKey = ByteArray(32) { 9 }
        cleared = false
        val restored = unwrapOrRegenerateDeviceKey(
            stored = "good-blob",
            unwrap = { validKey },
            clearCorrupt = { cleared = true },
            generateAndSave = { error("should not regenerate valid key") },
        )
        assertFalse(cleared)
        assertArrayEquals(validKey, restored)
    }

    // ---- A-11: WebRTC dispose gate against in-flight answer() ----

    @Test
    fun directPeerDisposeGateDefersFactoryDisposeUntilInFlightAnswerExits() {
        val gate = DirectPeerDisposeGate()
        assertTrue(gate.tryEnterAnswer())

        // close() while answer() is in flight: factory MUST NOT dispose yet.
        assertFalse(gate.markClosed())
        assertFalse(gate.claimFactoryDispose())
        assertFalse(gate.tryEnterAnswer())

        // Once answer() exits, deferred disposal is signalled and claimed exactly once.
        assertTrue(gate.exitAnswer())
        assertTrue(gate.claimFactoryDispose())
        assertFalse(gate.claimFactoryDispose())
    }

    @Test
    fun directPeerDisposeGateDisposesImmediatelyWhenIdle() {
        val gate = DirectPeerDisposeGate()
        assertTrue(gate.markClosed())
        assertTrue(gate.claimFactoryDispose())
        assertFalse(gate.tryEnterAnswer())
    }

    // ---- A-12: Attachment size enforcement & cancellable stream read ----

    @Test
    fun attachmentChunkLimitRejectsOversizedStreamEvenWhenSizeMetadataWasZero() {
        val max = 25L * 1024L * 1024L
        enforceAttachmentChunkLimit(max - 1024L, 1024, max)
        try {
            enforceAttachmentChunkLimit(max - 1024L, 1025, max)
            fail("Expected oversized chunk to throw")
        } catch (expected: IllegalArgumentException) {
            assertTrue(expected.message.orEmpty().contains("25 MB"))
        }
    }

    @Test
    fun readStreamWithTimeoutClosesStalledStreamOnTimeoutAndCancellation() = runBlocking {
        class BlockingStream : InputStream() {
            val closed = AtomicBoolean(false)
            val enteredRead = CountDownLatch(1)
            private val release = CountDownLatch(1)
            override fun read(): Int {
                enteredRead.countDown()
                release.await(5, TimeUnit.SECONDS)
                throw IOException("stream closed")
            }
            override fun close() {
                closed.set(true)
                release.countDown()
            }
        }

        // 1. Timeout closes stream and throws TimeoutCancellationException.
        val timeoutStream = BlockingStream()
        try {
            readStreamWithTimeout(timeoutStream, timeoutMs = 120L) { timeoutStream.read() }
            fail("Expected TimeoutCancellationException")
        } catch (_: TimeoutCancellationException) {
            assertTrue(timeoutStream.closed.get())
        }

        // 2. External coroutine cancellation closes stream immediately.
        val cancelStream = BlockingStream()
        val job = launch(kotlinx.coroutines.Dispatchers.Default) {
            readStreamWithTimeout(cancelStream, timeoutMs = 10_000L) { cancelStream.read() }
        }
        assertTrue(cancelStream.enteredRead.await(2, TimeUnit.SECONDS))
        job.cancel()
        job.join()
        assertTrue(cancelStream.closed.get())
    }

    // ---- A-13: WebView resource fetch SupervisorJob cancellation & timeout ----

    @Test
    fun wechatResourceFetchCancelsOnParentDisposeAndIsolatesSiblingFailures() = runBlocking {
        val fetchJob = SupervisorJob()

        // One timed-out fetch must NOT break sibling fetches under SupervisorJob.
        try {
            runWechatResourceFetch(fetchJob, timeoutMs = 80L) { delay(5_000L) }
            fail("Expected timeout")
        } catch (_: TimeoutCancellationException) {
            assertTrue(fetchJob.isActive)
        }
        assertEquals("ok", runWechatResourceFetch(fetchJob, timeoutMs = 1_000L) { "ok" })

        // Cancelling fetchJob (onDispose) immediately aborts an in-flight blocking fetch.
        val started = CompletableDeferred<Unit>()
        val worker = async(kotlinx.coroutines.Dispatchers.IO) {
            runWechatResourceFetch(fetchJob, timeoutMs = 30_000L) {
                started.complete(Unit)
                delay(30_000L)
                "never"
            }
        }
        started.await()
        fetchJob.cancel()
        try {
            worker.await()
            fail("Expected CancellationException on parent dispose")
        } catch (_: CancellationException) {
            // Expected
        }
    }

    // ---- A-14: APK download HTTP 416 handling ----

    @Test
    fun updateRange416CompletesWhenShaMatchesAndRestartsWhenMismatched() {
        assertEquals(
            UpdateRange416Action.COMPLETE,
            resolveUpdateRange416(existingBytes = 1024L, actualSha256 = { "ABCDEF" }, expectedSha256 = "abcdef"),
        )
        assertEquals(
            UpdateRange416Action.RESTART_FROM_ZERO,
            resolveUpdateRange416(existingBytes = 1024L, actualSha256 = { "000000" }, expectedSha256 = "abcdef"),
        )
        assertEquals(
            UpdateRange416Action.FAIL,
            resolveUpdateRange416(existingBytes = 0L, actualSha256 = { "abcdef" }, expectedSha256 = "abcdef"),
        )
    }

    // ---- A-15: Video player background audio guard ----

    @Test
    fun videoAutoStartRequiresStartedLifecycleState() {
        assertTrue(shouldAutoStartPreparedVideo(autoPlay = true, suspended = false, lifecycleState = Lifecycle.State.STARTED))
        assertTrue(shouldAutoStartPreparedVideo(autoPlay = true, suspended = false, lifecycleState = Lifecycle.State.RESUMED))
        assertFalse(shouldAutoStartPreparedVideo(autoPlay = true, suspended = false, lifecycleState = Lifecycle.State.CREATED))
        assertFalse(shouldAutoStartPreparedVideo(autoPlay = true, suspended = false, lifecycleState = Lifecycle.State.INITIALIZED))
        assertFalse(shouldAutoStartPreparedVideo(autoPlay = true, suspended = false, lifecycleState = Lifecycle.State.DESTROYED))
        assertFalse(shouldAutoStartPreparedVideo(autoPlay = true, suspended = true, lifecycleState = Lifecycle.State.RESUMED))
        assertFalse(shouldAutoStartPreparedVideo(autoPlay = false, suspended = false, lifecycleState = Lifecycle.State.RESUMED))
    }

    // ---- A-16: Unread merge race during refreshThreads ----

    @Test
    fun mergeRefreshedThreadsAppliesLatestReadSnapshotToNewAndExistingEntries() {
        val existing = ThreadSummary(
            id = "t-old", title = "Old", cwd = "", status = "completed",
            updatedAt = 1_000L, archived = false, connectorId = "pc-1", unread = true, phoneReadAt = 0L,
        )
        val freshOld = existing.copy(updatedAt = 1_000L, unread = true, phoneReadAt = 0L)
        val freshBrandNew = ThreadSummary(
            id = "t-new", title = "New", cwd = "", status = "completed",
            updatedAt = 2_000L, archived = false, connectorId = "pc-1", unread = true, phoneReadAt = 0L,
        )
        val freshStillUnread = ThreadSummary(
            id = "t-unread", title = "Unread", cwd = "", status = "completed",
            updatedAt = 3_000L, archived = false, connectorId = "pc-1", unread = true, phoneReadAt = 0L,
        )
        // User marked t-new (even before it was in _threads!) and t-old as read while refresh was in flight.
        val latestReads = ThreadReadSnapshot(
            allReadAt = 0L,
            byThread = mapOf("t-old" to 1_000L, "t-new" to 2_500L),
        )

        val merged = mergeRefreshedThreads(
            current = listOf(existing),
            decoded = listOf(freshOld, freshBrandNew, freshStillUnread),
            latestReads = latestReads,
        ).associateBy { it.id }

        assertFalse(merged.getValue("t-old").unread)
        assertEquals(1_000L, merged.getValue("t-old").phoneReadAt)
        assertFalse(merged.getValue("t-new").unread)
        assertEquals(2_500L, merged.getValue("t-new").phoneReadAt)
        assertTrue(merged.getValue("t-unread").unread)

        // Mark-all-read during refresh also clears preserved entries not in decoded.
        val afterMarkAll = mergeRefreshedThreads(
            current = listOf(freshStillUnread),
            decoded = emptyList(),
            latestReads = ThreadReadSnapshot(allReadAt = 5_000L),
        ).associateBy { it.id }
        assertFalse(afterMarkAll.getValue("t-unread").unread)
        assertEquals(5_000L, afterMarkAll.getValue("t-unread").phoneReadAt)
    }

    // ---- Bonus: mobile.js visibilitychange resume sync + pollGeneration ----

    @Test
    fun mobileJsContainsPollGenerationAndVisibilityChangeResumeSync() {
        val jsFile = java.io.File("src/main/assets/workbench/mobile.js")
        assertTrue("mobile.js should exist at ${jsFile.absolutePath}", jsFile.isFile)
        val text = jsFile.readText()
        assertTrue(text.contains("pollGeneration"))
        assertTrue(text.contains("resumeSyncPending"))
        assertTrue(text.contains("visibilitychange"))
        assertTrue(text.contains("gen === pollGeneration"))
        assertTrue(text.contains("needsResumeSync"))
    }
}
