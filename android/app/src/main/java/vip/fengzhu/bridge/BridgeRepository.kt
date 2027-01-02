package vip.fengzhu.bridge

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Environment
import android.provider.OpenableColumns
import android.provider.Settings
import android.net.Uri
import android.util.Base64
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.Job
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.TimeUnit
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.SocketTimeoutException
import java.security.MessageDigest

internal enum class AuthFailureAction { REFRESH_ACCESS, REQUIRE_REAUTH, KEEP_SESSION }

internal fun websocketAuthFailureAction(statusCode: Int?): AuthFailureAction = when (statusCode) {
    401 -> AuthFailureAction.REFRESH_ACCESS
    else -> AuthFailureAction.KEEP_SESSION
}

internal fun refreshAuthFailureAction(statusCode: Int?): AuthFailureAction = when (statusCode) {
    401, 403 -> AuthFailureAction.REQUIRE_REAUTH
    else -> AuthFailureAction.KEEP_SESSION
}

internal fun shouldIgnoreStaleAccessTokenRejection(rejectedToken: String?, currentAccessToken: String?): Boolean =
    rejectedToken != null && currentAccessToken != null && currentAccessToken != rejectedToken

internal fun reconnectBackoffDelayMs(attempt: Int): Long =
    (500L shl attempt.coerceIn(0, 6)).coerceAtMost(30_000L)

internal enum class UpdateRange416Action { COMPLETE, RESTART_FROM_ZERO, FAIL }

internal fun resolveUpdateRange416(
    existingBytes: Long,
    actualSha256: () -> String,
    expectedSha256: String,
): UpdateRange416Action = when {
    existingBytes <= 0L -> UpdateRange416Action.FAIL
    actualSha256().equals(expectedSha256, ignoreCase = true) -> UpdateRange416Action.COMPLETE
    else -> UpdateRange416Action.RESTART_FROM_ZERO
}

internal fun workbenchScopeDigestInput(
    server: String,
    accountOrDeviceId: String,
    connector: String,
    claudeEnabled: Boolean,
    directMode: Boolean,
    accountKey: ByteArray,
): String {
    val keyFingerprint = sha256Hex(accountKey)
    return JSONArray(listOf(server, accountOrDeviceId, connector, claudeEnabled, directMode, keyFingerprint)).toString()
}

internal fun enforceAttachmentChunkLimit(offset: Long, count: Int, maxBytes: Long) {
    require(count >= 0 && offset <= maxBytes - count) { "附件超过 25 MB 限制" }
}

internal class AccountCleanupCoordinator {
    private val mutex = Mutex()
    private val generation = AtomicLong(0L)

    fun nextGeneration(): Long = generation.incrementAndGet()

    suspend fun runCleanup(expectedGeneration: Long? = null, action: suspend () -> Unit): Boolean = mutex.withLock {
        if (expectedGeneration != null && generation.get() != expectedGeneration) return@withLock false
        action()
        true
    }
}

internal suspend fun <T> readStreamWithTimeout(
    input: java.io.InputStream,
    timeoutMs: Long,
    readOp: () -> T,
): T = withTimeout(timeoutMs) {
    suspendCancellableCoroutine { continuation ->
        val closedOnCancel = AtomicBoolean(false)
        continuation.invokeOnCancellation {
            if (closedOnCancel.compareAndSet(false, true)) {
                runCatching { input.close() }
            }
        }
        Dispatchers.IO.dispatch(EmptyCoroutineContext) {
            try {
                val value = readOp()
                if (continuation.isActive) continuation.resume(value)
            } catch (error: Throwable) {
                if (continuation.isActive) continuation.resumeWithException(error)
            }
        }
    }
}

internal fun shouldRetryPairingPoll(statusCode: Int?): Boolean = statusCode == null || statusCode >= 500

internal fun cacheableWorkbenchRead(route: String) = workbenchHeadKey(route) != null

/** The computer did not answer a command in time; the action may still finish there. */
internal class CommandTimeoutException(timeoutMs: Long) :
    IOException("电脑端 ${timeoutMs / 1000} 秒内没有回应，操作可能还在进行。请先看看电脑或这条对话，再决定要不要重试")

internal fun isRetryableTransferFailure(cause: Throwable): Boolean {
    if (cause is CancellationException) return false
    val message = cause.message.orEmpty()
    return cause is IOException ||
        message.contains("timeout", ignoreCase = true) ||
        message.contains("timed out", ignoreCase = true) ||
        message.contains("连接", ignoreCase = true) ||
        message.contains("socket", ignoreCase = true)
}

internal fun isRetryableCodexAgentLoopError(message: String): Boolean =
    message.contains("failed to submit turn input", ignoreCase = true) ||
        message.contains("agent loop died", ignoreCase = true) ||
        message.contains("agent loop exited", ignoreCase = true) ||
        message.contains("agent loop crashed", ignoreCase = true)

private class HttpStatusException(val statusCode: Int, message: String) : IllegalStateException(message)

/** The ongoing service notification's line while the computer is connected. */
const val CONNECTED_NOTICE = "后台保持与电脑的连接"

// A session can connect once it has the account key and a way in (a refresh
// token, or a direct link). Account login (v2) also needs its account; a
// self-hosted relay's password login (v1) has none.
internal fun sessionConfigured(protocolVersion: Int, hasAccountKey: Boolean, directMode: Boolean, hasRefresh: Boolean, accountId: String?): Boolean =
    hasAccountKey && (directMode || hasRefresh) && (protocolVersion != 2 || !accountId.isNullOrBlank())

class BridgeRepository(private val context: Context) {
    private val crypto = CryptoStore(context)
    private val database = BridgeDatabase.get(context)
    private val historyCachePrefs = context.getSharedPreferences("history-cache-state", Context.MODE_PRIVATE)
    private val tokenUsagePrefs = context.getSharedPreferences("conversation-token-usage", Context.MODE_PRIVATE)
    private val displayPrefs = context.getSharedPreferences("display-preferences", Context.MODE_PRIVATE)
    private val _claudeConsent = MutableStateFlow(ClaudeConsent.fromStored(displayPrefs.getString("claude_remote_consent_v1", null)))
    val claudeConsent: StateFlow<ClaudeConsent> = _claudeConsent
    fun setClaudeConsent(enabled: Boolean) {
        val value = if (enabled) ClaudeConsent.Enabled else ClaudeConsent.Disabled
        displayPrefs.edit().putString("claude_remote_consent_v1", value.stored).apply()
        _claudeConsent.value = value
    }
    private val _accountsAvailable = MutableStateFlow(false)
    val accountsAvailable: StateFlow<Boolean> = _accountsAvailable
    private val _agentAccounts = MutableStateFlow<Map<String, AgentAccountsState>>(emptyMap())
    val agentAccounts: StateFlow<Map<String, AgentAccountsState>> = _agentAccounts
    private val _accountRequestPending = MutableStateFlow(false)
    val accountRequestPending: StateFlow<Boolean> = _accountRequestPending
    private val _accountReadErrors = MutableStateFlow<Map<String, String>>(emptyMap())
    val accountReadErrors: StateFlow<Map<String, String>> = _accountReadErrors
    private val _customThreadOrders = MutableStateFlow(crypto.customThreadOrders())
    val customThreadOrders: StateFlow<Map<String, CustomThreadOrder>> = _customThreadOrders
    private fun applyAgentAccounts(payload: JSONObject) {
        val next = parseAgentAccounts(payload) ?: return
        val previous = _agentAccounts.value[next.backend]
        val merged = mergeAgentAccounts(previous, next).withClaudeUsage(_claudeUsage.value)
        _agentAccounts.value = _agentAccounts.value + (next.backend to merged)
        if (previous != null && (previous.active?.id != merged.active?.id || previous.switching && !merged.switching)) refreshAfterAgentAccountChange(next.backend)
        val key = "account-switch:${selectedConnector().orEmpty()}"
        val pending = displayPrefs.getString(key, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        if (pending?.optString("requestId") == merged.operation?.requestId && merged.operation?.busy == false) displayPrefs.edit().remove(key).apply()
    }
    suspend fun refreshAgentAccounts(backend: String) {
        if (!_accountsAvailable.value || backend !in setOf("claude", "codex") || backend == "claude" && !_claudeConsent.value.enabled) return
        val sessionTicket = sessionSnapshotGuard.capture()
        val connector = selectedConnector()
        try {
            val response = commandResult(requestCommand("accounts.read", null, JSONObject().put("backend", backend), 25_000))
            sessionSnapshotGuard.publish(sessionTicket) {
                if (connector == selectedConnector()) { applyAgentAccounts(response); _accountReadErrors.value = _accountReadErrors.value - backend }
            }
        } catch (e: Exception) {
            sessionSnapshotGuard.publish(sessionTicket) {
                if (connector == selectedConnector()) _accountReadErrors.value = _accountReadErrors.value + (backend to "暂时无法读取电脑账号，请检查连接后刷新")
            }
            throw e
        }
    }
    suspend fun switchAgentAccount(target: String, operation: String = "switch") {
        check(_claudeConsent.value.enabled) { "请先确认开启 Claude 远程控制" }
        check(!usingV2() || _account.value?.canWrite == true) { "当前账户为只读，不能切换电脑账号" }
        check(!_accountRequestPending.value) { "正在确认上一次请求" }
        val key = "account-switch:${selectedConnector().orEmpty()}"
        val old = displayPrefs.getString(key, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        val id = if (old?.optString("to") == target && old.optString("operation") == operation) old.optString("requestId") else UUID.randomUUID().toString()
        val args = JSONObject().put("backend", "claude").put("to", target).put("operation", operation).put("requestId", id)
        displayPrefs.edit().putString(key, args.toString()).apply()
        _accountRequestPending.value = true
        try {
            val response = commandResult(requestCommand("accounts.switch", null, args, 30_000))
            if (!response.optBoolean("accepted")) {
                displayPrefs.edit().remove(key).apply()
                val reasons = response.optJSONArray("blockers")
                error((0 until (reasons?.length() ?: 0)).mapNotNull { reasons?.optJSONObject(it)?.optString("message") }.joinToString("；").ifBlank { "电脑暂时不能切换账号" })
            }
            refreshAgentAccounts("claude")
        } finally { _accountRequestPending.value = false }
    }
    private val _tokenDisplayUnit = MutableStateFlow(TokenDisplayUnit.fromStored(displayPrefs.getString("token_unit", null)))
    val tokenDisplayUnit: StateFlow<TokenDisplayUnit> = _tokenDisplayUnit
    fun saveTokenDisplayUnit(unit: TokenDisplayUnit) {
        displayPrefs.edit().putString("token_unit", unit.id).apply()
        _tokenDisplayUnit.value = unit
    }
    // This phone's own choice: the computer's CPU, GPU and memory at the top of the list.
    private val _showPcLoad = MutableStateFlow(displayPrefs.getBoolean("show_pc_load", false))
    val showPcLoad: StateFlow<Boolean> = _showPcLoad
    fun saveShowPcLoad(enabled: Boolean) {
        displayPrefs.edit().putBoolean("show_pc_load", enabled).apply()
        _showPcLoad.value = enabled
    }
    // Hide standalone conversation rows that already belong to an active collaboration group.
    private val _hideGroupedThreads = MutableStateFlow(displayPrefs.getBoolean("hide_grouped_threads", false))
    val hideGroupedThreads: StateFlow<Boolean> = _hideGroupedThreads
    fun saveHideGroupedThreads(enabled: Boolean) {
        displayPrefs.edit().putBoolean("hide_grouped_threads", enabled).apply()
        _hideGroupedThreads.value = enabled
    }
    // 后台下载更新 (on by default): a new version found in the background is
    // downloaded on any network (not only on Wi-Fi), so the
    // notification only asks to install it.
    private val _autoDownloadUpdates = MutableStateFlow(displayPrefs.getBoolean("auto_download_updates", true))
    val autoDownloadUpdates: StateFlow<Boolean> = _autoDownloadUpdates
    fun saveAutoDownloadUpdates(enabled: Boolean) {
        displayPrefs.edit().putBoolean("auto_download_updates", enabled).apply()
        _autoDownloadUpdates.value = enabled
        if (!enabled) {
            val call = synchronized(updateDownloadLock) {
                if (quietDownloadGeneration != updateDownloadGeneration) null
                else {
                    updateDownloadGeneration++
                    quietDownloadGeneration = -1L
                    backgroundDownloadUpdate = null
                    updateDownloadCall.also { updateDownloadCall = null }
                }
            }
            call?.cancel()
        }
    }

    /**
     * The package of [update] already downloaded and checked (by the
     * background, or before the app was restarted): ready to install at once.
     */
    fun restoreDownloadedUpdate(update: UpdateInfo): Boolean {
        val target = File(File(context.cacheDir, "updates"), "fengzhu-codex-${update.versionCode}.apk")
        val generation = synchronized(updateDownloadLock) {
            if (_updateDownload.value is UpdateDownloadState.Downloading || quietDownloadGeneration == updateDownloadGeneration) return false
            if (_updateDownload.value is UpdateDownloadState.Ready) return updateReadyFor(update)
            updateDownloadGeneration
        }
        if (!target.isFile) return false
        val verified = runCatching { fileSha256(target).equals(update.sha256, ignoreCase = true) }.getOrDefault(false)
        synchronized(updateDownloadLock) {
            // Hashing is off-lock. A new download or another restore may now own the file.
            if (generation != updateDownloadGeneration || _updateDownload.value is UpdateDownloadState.Ready) return updateReadyFor(update)
            if (!verified) { target.delete(); return false }
            downloadedUpdate = target
            _updateDownload.value = UpdateDownloadState.Ready(update)
        }
        return true
    }

    // Light mode (轻量模式) is the account's: every connector keeps it, and the
    // newest change wins, so two phones never undo each other in a loop.
    private val _lightMode = MutableStateFlow(displayPrefs.getBoolean("light_mode", false))
    val lightMode: StateFlow<Boolean> = _lightMode
    private var lightModeAt = displayPrefs.getLong("light_mode_at", 0L)
    private val lightModeSentAt = mutableMapOf<String, Long>()
    fun saveLightMode(enabled: Boolean) {
        lightModeAt = System.currentTimeMillis()
        displayPrefs.edit().putBoolean("light_mode", enabled).putLong("light_mode_at", lightModeAt).apply()
        _lightMode.value = enabled
        lightModeSentAt.clear()
        val connectors = _devices.value.filter { !it.revoked && it.type.equals("connector", true) }.map { it.id }
        if (connectors.isEmpty()) sendLightMode(null) else connectors.forEach(::sendLightMode)
    }
    private fun sendLightMode(target: String?) {
        runCatching {
            val args = JSONObject().put("enabled", _lightMode.value).put("changedAt", lightModeAt)
            sendFrame("command", null, JSONObject().put("requestId", UUID.randomUUID().toString()).put("action", "connector.lightMode").put("args", args), target)
        }.onFailure { Log.w(LOG_TAG, "light mode not sent: " + it.message) }
    }
    /** A connector reports its light mode with each heartbeat: adopt a newer choice, or send ours. */
    private fun reconcileLightMode(source: String?, payload: JSONObject) {
        if (source == null || !payload.has("lightMode")) return
        val theirs = payload.optBoolean("lightMode"); val theirAt = payload.optLong("lightModeAt")
        if (theirs == _lightMode.value) return
        if (theirAt > lightModeAt) {
            lightModeAt = theirAt; _lightMode.value = theirs
            displayPrefs.edit().putBoolean("light_mode", theirs).putLong("light_mode_at", theirAt).apply()
            return
        }
        val now = System.currentTimeMillis()
        if (now - (lightModeSentAt[source] ?: 0L) < 30_000L) return
        lightModeSentAt[source] = now
        sendLightMode(source)
    }

    // Per-conversation mute reminders ("不再提醒更新"): account-scoped LWW state
    // synced bidirectionally across phone and connectors (and desktop via connector).
    private val mutedThreadsLock = Any()
    private var mutedThreadEntriesMap: Map<String, MutedThreadEntry> = crypto.mutedThreadEntries()
    private val _mutedThreadIds = MutableStateFlow(mutedThreadEntriesMap.filterValues { it.muted }.keys)
    val mutedThreadIds: StateFlow<Set<String>> = _mutedThreadIds
    private val mutedThreadSentAt = java.util.concurrent.ConcurrentHashMap<String, Long>()

    fun isThreadMuted(threadId: String?): Boolean = !threadId.isNullOrBlank() && threadId in _mutedThreadIds.value

    fun setThreadMuted(threadId: String, muted: Boolean) {
        val id = threadId.trim()
        if (id.isEmpty()) return
        val now = System.currentTimeMillis()
        val (entry, nextIds) = synchronized(mutedThreadsLock) {
            val previous = mutedThreadEntriesMap[id]
            val effectiveAt = maxOf(now, (previous?.changedAt ?: 0L) + 1L)
            val nextEntry = MutedThreadEntry(muted, effectiveAt)
            val updated = pruneMutedThreadEntries(mutedThreadEntriesMap + (id to nextEntry), now)
            mutedThreadEntriesMap = updated
            crypto.saveMutedThreadEntries(updated)
            nextEntry to updated.filterValues { it.muted }.keys
        }
        _mutedThreadIds.value = nextIds
        // Dismiss any active notifications and clear unread highlights on mute;
        // also advance read watermark on unmute so updates during mute do not burst.
        pendingTurnEnds.remove(id)?.second?.cancel()
        clearAllThreadNotices(context, id)
        markThreadRead(id)
        mutedThreadSentAt.keys.removeIf { it.endsWith(":$id") }
        val connectors = _devices.value.filter { !it.revoked && it.type.equals("connector", true) }.map { it.id }
        if (connectors.isEmpty()) sendThreadMute(null, id, entry)
        else connectors.forEach { sendThreadMute(it, id, entry) }
    }

    private fun sendThreadMute(target: String?, threadId: String, entry: MutedThreadEntry) {
        runCatching {
            val args = JSONObject()
                .put("threadId", threadId)
                .put("muted", entry.muted)
                .put("changedAt", entry.changedAt)
            sendFrame(
                "command",
                threadId,
                JSONObject()
                    .put("requestId", UUID.randomUUID().toString())
                    .put("action", "thread.mute")
                    .put("args", args),
                target,
            )
        }.onFailure { Log.w(LOG_TAG, "thread mute not sent: " + it.message) }
    }

    /** Reconcile muted-thread LWW map carried in connector presence frames. */
    private fun reconcileMutedThreads(source: String?, payload: JSONObject) {
        if (source.isNullOrBlank()) return
        val remoteObj = payload.optJSONObject("mutedThreads") ?: return
        val remoteEntriesObj = remoteObj.optJSONObject("entries") ?: return
        val remoteEntries = LinkedHashMap<String, MutedThreadEntry>()
        remoteEntriesObj.keys().forEach { key ->
            val id = key.trim()
            if (id.isEmpty()) return@forEach
            val value = remoteEntriesObj.optJSONObject(key) ?: return@forEach
            remoteEntries[id] = MutedThreadEntry(
                value.optBoolean("muted", false),
                value.optLong("changedAt", 0L).coerceAtLeast(0L),
            )
        }
        val now = System.currentTimeMillis()
        val result = synchronized(mutedThreadsLock) {
            val merged = mergeMutedThreadEntries(mutedThreadEntriesMap, remoteEntries, now)
            if (merged.changed) {
                mutedThreadEntriesMap = merged.merged
                crypto.saveMutedThreadEntries(merged.merged)
            }
            merged
        }
        if (result.changed) {
            _mutedThreadIds.value = result.merged.filterValues { it.muted }.keys
        }
        result.newlyMuted.forEach { id ->
            pendingTurnEnds.remove(id)?.second?.cancel()
            clearAllThreadNotices(context, id)
            markThreadRead(id)
        }
        for ((id, entry) in result.toPushBack) {
            val key = "$source:$id"
            val last = mutedThreadSentAt[key] ?: 0L
            if (now - last < 30_000L) continue
            mutedThreadSentAt[key] = now
            sendThreadMute(source, id, entry)
        }
    }

    // Details of light-mode placeholders for the open conversation, by item id.
    private val _lightDetails = MutableStateFlow<Map<String, HistoryItem>>(emptyMap())
    val lightDetails: StateFlow<Map<String, HistoryItem>> = _lightDetails
    private val _lightFetching = MutableStateFlow<Set<String>>(emptySet())
    val lightFetching: StateFlow<Set<String>> = _lightFetching
    private val _lightProgress = MutableStateFlow<Map<String, Int>>(emptyMap())
    val lightProgress: StateFlow<Map<String, Int>> = _lightProgress
    private var lightDetailsThread: String? = null

    suspend fun loadLightDetails(threadId: String) = withContext(Dispatchers.IO) {
        val sessionTicket = sessionSnapshotGuard.capture()
        val rows = database.cache().completeLightDetails(threadId)
        val decoded = rows.mapNotNull { row -> decodeLightDetail(threadId, row.id, row.itemOrder, row.nonce, row.ciphertext) }
        sessionSnapshotGuard.publish(sessionTicket) {
            lightDetailsThread = threadId
            _lightDetails.value = decoded.associateBy { it.id }
        }
        Unit
    }

    private fun decodeLightDetail(threadId: String, id: String, order: Long, nonce: String, ciphertext: String): HistoryItem? =
        decodeItem(threadId, JSONObject().put("id", id).put("itemOrder", order).put("nonce", nonce).put("ciphertext", ciphertext))

    /** Fetch the full rows of these placeholders from the computer and keep them. Null when done, else why not. */
    suspend fun fetchLightDetails(threadId: String, placeholders: List<HistoryItem>): String? = withContext(Dispatchers.IO) {
        val key = placeholders.firstOrNull()?.id ?: return@withContext null
        if (key in _lightFetching.value) return@withContext null
        _lightFetching.update { it + key }
        try {
            val now = System.currentTimeMillis()
            var legacyConnector = false
            val saved = mutableListOf<LightDetail>()
            val decoded = mutableListOf<HistoryItem>()
            val requested = placeholders.distinctBy { it.id }.take(200)
            for ((itemIndex, placeholder) in requested.withIndex()) {
                var first: JSONObject? = null
                if (!legacyConnector) {
                    val response = retryPendingLightDetail {
                        val reply = requestCommand("file.historyDetailPart", threadId,
                            JSONObject().put("threadId", threadId).put("id", placeholder.id).put("offset", 0).put("resumeSearch", true)
                                .put("maxChunkChars", REQUESTED_LIGHT_DETAIL_PART_CHARS), 90_000)
                        val part = if (reply.optBoolean("ok", true)) commandResult(reply) else null
                        val pending = part?.optBoolean("pending") == true
                        if (pending) check(part?.optString("id") == placeholder.id && part?.optBoolean("found") == false) { "电脑返回的检索状态无效" }
                        pending to reply
                    }
                    if (!response.optBoolean("ok", true) && unsupportedLightDetailParts(response.optString("error"))) legacyConnector = true
                    else first = commandResult(response)
                }
                val detail = if (legacyConnector) {
                    // Older connectors can send a single small text row safely,
                    // but an image can exceed the relay's frame limit.
                    check(legacyLightDetailSafe(placeholder)) { "电脑连接器版本较旧，请更新后再取回图片" }
                    val result = commandResult(requestCommand("history.details", threadId,
                        JSONObject().put("threadId", threadId).put("ids", JSONArray().put(placeholder.id)), 45_000))
                    val row = result.optJSONArray("items")?.optJSONObject(0)
                    if (row == null || row.optString("id") != placeholder.id) null
                    else LightDetail(threadId, placeholder.id, placeholder.order, row.optString("nonce"), row.optString("ciphertext"), now)
                } else {
                    var result = requireNotNull(first)
                    check(result.has("found")) { "电脑返回的详细过程不完整" }
                    if (!result.optBoolean("found")) null else {
                        val assembler = LightDetailAssembler(placeholder.id)
                        while (true) {
                            assembler.add(LightDetailPart(
                                id = result.optString("id"), offset = result.optInt("offset", -1), total = result.optInt("total", -1),
                                nonce = result.optString("nonce"), transferId = result.optString("transferId").takeIf { it.isNotBlank() && it != "null" },
                                chunk = result.optString("chunk"), eof = result.optBoolean("eof"),
                            ))
                            val total = result.optInt("total", 0)
                            if (total > 0) {
                                val percent = ((itemIndex * 100L + assembler.offset.toLong() * 100 / total) / requested.size).toInt().coerceIn(0, 99)
                                _lightProgress.update { it + (key to percent) }
                            }
                            if (assembler.complete) break
                            result = commandResult(requestCommand("file.historyDetailPart", threadId,
                                JSONObject().put("threadId", threadId).put("id", placeholder.id)
                                    .put("transferId", assembler.transferId).put("offset", assembler.offset), 90_000))
                        }
                        LightDetail(threadId, placeholder.id, placeholder.order, assembler.nonce, assembler.ciphertext, now)
                    }
                }
                if (detail != null) {
                    val value = decodeLightDetail(threadId, detail.id, detail.itemOrder, detail.nonce, detail.ciphertext)
                        ?: error("详细过程校验失败，请重试")
                    saved += detail
                    decoded += value
                }
            }
            if (saved.isEmpty()) return@withContext "电脑上没有找到这些详细过程"
            database.cache().saveLightDetails(saved)
            if (lightDetailsThread == threadId) {
                _lightDetails.value = _lightDetails.value + decoded.associateBy { it.id }
            }
            null
        } catch (error: CommandTimeoutException) {
            "电脑离线或没有响应，暂时取不回"
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            error.message ?: "取回失败"
        } finally {
            _lightFetching.update { it - key }
            _lightProgress.update { it - key }
        }
    }

    private val tokenUsageLock = Any()
    private val _conversationUsage = MutableStateFlow<Map<String, ConversationTokenUsage>>(emptyMap())
    val conversationUsage: StateFlow<Map<String, ConversationTokenUsage>> = _conversationUsage
    private val _completionTimes = MutableStateFlow<Map<String, Long>>(emptyMap())
    val completionTimes: StateFlow<Map<String, Long>> = _completionTimes
    private val usageFinishedSequence = MutableStateFlow<Map<String, Long>>(emptyMap())
    private var pinnedCompletionJob: Job? = null
    private val _usageLoading = MutableStateFlow<Set<String>>(emptySet())
    val usageLoading: StateFlow<Set<String>> = _usageLoading
    private val followupNoticePrefs = context.getSharedPreferences("followup-failure-notices", Context.MODE_PRIVATE)
    private val followupFailureNotices = FollowupFailureNotices(followupNoticePrefs.getStringSet("seen", emptySet()).orEmpty())
    private val startFeedbackPrefs = context.getSharedPreferences("message-start-feedback", Context.MODE_PRIVATE)
    private val startFeedback = MessageStartFeedback(runCatching {
        val saved = JSONObject(startFeedbackPrefs.getString("pending", "{}").orEmpty())
        saved.keys().asSequence().associateWith { saved.optLong(it) }
    }.getOrDefault(emptyMap()))
    private val desktopCodexPins = java.util.concurrent.ConcurrentHashMap<String, List<String>>()
    private val desktopCodexPinsAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val desktopClaudePins = java.util.concurrent.ConcurrentHashMap<String, List<String>>()
    private val desktopClaudePinsAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val desktopAntigravityPins = java.util.concurrent.ConcurrentHashMap<String, List<String>>()
    private val desktopAntigravityPinsAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private var desktopPinOwnershipRefresh: Job? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val fileTransfers = SharedFileTransfers(scope)
    private val fileChunkSlots = kotlinx.coroutines.sync.Semaphore(8)
    internal val computerFileTransfers: StateFlow<Map<String, ComputerTransferProgress>> = fileTransfers.progress
    // The default OkHttp read timeout is only 10 seconds.  History/event replay can
    // legitimately take longer while the relay is catching up after a phone resume.
    // Keep the WebSocket alive and give those idempotent reads enough time to finish.
    private val client = OkHttpClient.Builder()
        // Do not leave a foreground resume stuck on a dead network route,
        // while still allowing slow history reads to finish after the socket is up.
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        // Falls back to Alibaba DNS when the network's resolver cannot find the relay.
        .dns(FallbackDns())
        .build()

    // APK downloads run for over a minute on a slow overseas VPN. Over HTTP/2
    // the long-lived stream was being reset mid-transfer ("stream was reset:
    // PROTOCOL_ERROR"), truncating the file. Force HTTP/1.1 (which downloads the
    // full file reliably on the same network) and allow generous idle gaps; the
    // per-attempt Range resume in downloadUpdate handles any drop that still happens.
    private val downloadClient = client.newBuilder()
        .protocols(listOf(Protocol.HTTP_1_1))
        .readTimeout(60, TimeUnit.SECONDS)
        .callTimeout(0, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(true)
        .build()
    // GitHub Releases is tried first for updates but may be slow or blocked:
    // give up on it quickly so the relay takes over.
    private val updateCheckClient = client.newBuilder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(10, TimeUnit.SECONDS)
        .callTimeout(15, TimeUnit.SECONDS)
        .build()
    private val mirrorDownloadClient = downloadClient.newBuilder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()
    private val authClient = client.newBuilder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(12, TimeUnit.SECONDS)
        .writeTimeout(12, TimeUnit.SECONDS)
        .callTimeout(15, TimeUnit.SECONDS)
        .build()
    @Volatile private var socket: WebSocket? = null
    private val accountSky = AccountSkydive {
        // A dedicated relay worker can be delivering previews while the
        // main connector is busy. These results return before the file handler.
        if (connectorHeartbeatAt > 0L) connectorHeartbeatAt = System.currentTimeMillis()
    }
    private var reconnect = true
    @Volatile private var relayConnected = false
    private val connectInFlight = java.util.concurrent.atomic.AtomicBoolean(false)
    @Volatile private var connectorHeartbeatAt = 0L
    @Volatile private var connectorConnectedAt = 0L
    private var connectorWatchdogJob: Job? = null
    private var connectWatchdogJob: Job? = null
    private var offlineTimerJob: Job? = null
    private var reconnectJob: Job? = null
    @Volatile private var socketStartedAt = 0L
    @Volatile private var activityBackgrounded = false
    private var reconnectAttempt = 0
    private var lastSequence = crypto.sequence()
    private data class PendingAction(
        val action: String,
        val threadId: String?,
        val args: JSONObject,
        val createdAt: Long = System.currentTimeMillis(),
        val targetConnector: String? = null,
    )
    private val pendingActions = java.util.concurrent.ConcurrentHashMap<String, PendingAction>()
    private val pendingInstructionRetries = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    // Held under sessionSnapshotGuard. Presence remains live during replay,
    // but must not resend a command ahead of its buffered receipt.
    private var retryAfterReplay: MutableSet<String?>? = null
    private val pendingInstructionRetryAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val pendingInstructionTimeouts = java.util.concurrent.ConcurrentHashMap<String, Job>()
    private val pendingRequests = java.util.concurrent.ConcurrentHashMap<String, CompletableDeferred<JSONObject>>()
    // A rollout file is initially uploaded from its tail for fast startup.
    // Keep the last request time instead of a process-lifetime boolean.  A
    // connector restart, a queued/failed request, or a later desktop update
    // must be able to request the missing history again without flooding the
    // relay on every Compose recomposition.
    private val historyBackfillRequestedAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    // Threads whose history the computer is still preparing (history.sync sent,
    // no history.updated yet). Drives the conversation loading animation.
    private val _historySyncing = MutableStateFlow<Set<String>>(emptySet())
    val historySyncing: StateFlow<Set<String>> = _historySyncing
    private fun markHistorySyncing(threadId: String, syncing: Boolean) {
        _historySyncing.value = if (syncing) _historySyncing.value + threadId else _historySyncing.value - threadId
        if (syncing) scope.launch {
            delay(HISTORY_SYNC_INDICATOR_TIMEOUT_MS)
            _historySyncing.value = _historySyncing.value - threadId
        }
    }
    @Volatile private var activeThreadId: String? = null
    /** The conversation currently watched by the repository, if any. */
    fun currentThreadId(): String? = activeThreadId
    /** Whether the app is on screen (a session open there needs no reminder). */
    @Volatile var appVisible: Boolean = false
    private fun onScreen(threadId: String) = appVisible && threadId == activeThreadId
    // A load can outlive the screen that started it (especially while Room
    // decrypts a large cached conversation).  Incrementing this generation on
    // every watchThread call prevents that stale coroutine from writing its
    // result into a newly opened conversation, including a quick close/reopen
    // of the same thread.
    @Volatile private var historyLoadGeneration = 0L
    private val historyPreviews = HistoryPreviews()
    private val olderHistoryPages = OlderHistoryPages()
    private fun olderHistoryOwner(threadId: String) = OlderHistoryOwner(
        sessionSnapshotGuard.capture(), targetConnectorForThread(threadId).orEmpty(), threadId)
    private val historyScreenLock = Any()

    private var historyRefreshJob: Job? = null
    // history.updated can arrive in bursts while a desktop rollout is being
    // replayed.  Cancelling the in-flight HTTP read for every event leaves the
    // UI permanently on the old Room snapshot.  Coalesce the burst instead:
    // keep one refresh alive and run one more pass when an event arrived while
    // that pass was fetching.
    private val historyRefreshPending = AtomicBoolean(false)
    private val historyRefreshLock = Any()
    private var historyRefreshGeneration = 0L
    private var capabilitiesRetryJob: Job? = null
    private var capabilitiesRetryCount = 0
    private val tokenMutex = Mutex()
    private val historyMutex = Mutex()
    private val draftMutex = Mutex()
    private val accountCleanup = AccountCleanupCoordinator()
    private val activeUploadJobs = java.util.concurrent.ConcurrentHashMap<Pair<String, String>, Job>()
    private val cancelledAttachmentIds = java.util.concurrent.ConcurrentHashMap.newKeySet<Pair<String, String>>()
    // One list refresh at a time: with a cursor, an older copy merged last
    // would stay until that conversation changes again.
    private val threadsMutex = Mutex()
    private val sessionSnapshotGuard = SessionSnapshotGuard()
    // The relay's change stamp of the conversation rows this phone has; later
    // refreshes fetch only rows stored after it. Null until a relay that
    // stamps rows answers (older relays and direct links send whole pages).
    @Volatile private var threadsCursor: Long? = null
    private val draftVersions = java.util.concurrent.ConcurrentHashMap<String, AtomicLong>()

    // A configured session is expected to reconnect during startup. Show that
    // transitional state instead of briefly claiming that the computer is offline.
    private val _connection = MutableStateFlow(if (configured()) ConnectionState.Connecting else ConnectionState.Offline)
    val connection: StateFlow<ConnectionState> = _connection
    private val _threads = MutableStateFlow<List<ThreadSummary>>(emptyList())
    val threads: StateFlow<List<ThreadSummary>> = _threads
    private val _threadsLoaded = MutableStateFlow(false)
    val threadsLoaded: StateFlow<Boolean> = _threadsLoaded
    private val _liveStatuses = MutableStateFlow<Map<String, String>>(emptyMap())
    private val stopFeedback = StopFeedback()
    val stoppingThreads = stopFeedback.stopping
    val stopConfirmedThreads = stopFeedback.confirmed
    val liveStatuses: StateFlow<Map<String, String>> = _liveStatuses
    private val _agentOpenStates = MutableStateFlow<Map<String, Boolean>>(emptyMap())
    val agentOpenStates: StateFlow<Map<String, Boolean>> = _agentOpenStates
    private val agentSnapshots = java.util.concurrent.ConcurrentHashMap<String, Pair<Long, Map<String, Boolean>>>()
    private val _agentOpenStatesByConnector = MutableStateFlow<Map<String, Map<String, Boolean>>>(emptyMap())
    val agentOpenStatesByConnector: StateFlow<Map<String, Map<String, Boolean>>> = _agentOpenStatesByConnector
    // Which agents each computer has installed at all (connector 0.2.148+);
    // missing for an older connector, which then shows the old empty list.
    private val _agentInstalledByConnector = MutableStateFlow<Map<String, Map<String, Boolean>>>(emptyMap())
    val agentInstalledByConnector: StateFlow<Map<String, Map<String, Boolean>>> = _agentInstalledByConnector
    // Each computer's system ("win32", "darwin" ...) and home folder, from its presence.
    private val _computerSystemByConnector = MutableStateFlow<Map<String, ComputerSystem>>(emptyMap())
    val computerSystemByConnector: StateFlow<Map<String, ComputerSystem>> = _computerSystemByConnector
    private val _connectorCompatibility = MutableStateFlow<Map<String, ConnectorCompatibility>>(emptyMap())
    internal val connectorCompatibility: StateFlow<Map<String, ConnectorCompatibility>> = _connectorCompatibility

    private fun noteCompatibility(source: String?, change: (ConnectorCompatibility) -> ConnectorCompatibility) {
        val id = source?.takeIf { it.isNotBlank() && it != "null" } ?: return
        _connectorCompatibility.update { current ->
            val prior = current[id] ?: ConnectorCompatibility()
            val next = change(prior)
            if (next == prior) current else current + (id to next)
        }
    }
    // One account may have several computers. Each connector's last heartbeat,
    // so the PC switcher can show which computer is online.
    private val _connectorSeenAt = MutableStateFlow<Map<String, Long>>(emptyMap())
    val connectorSeenAt: StateFlow<Map<String, Long>> = _connectorSeenAt
    private val _threadOwners = MutableStateFlow<Map<String, String>>(emptyMap())
    val threadOwners: StateFlow<Map<String, String>> = _threadOwners
    // Durable events can be replayed after a fresh realtime snapshot. Keep
    // per-thread ordering so an old completion cannot replace a newer active state.
    private val liveStatusUpdatedAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    // First fresh heartbeat that left out a still-busy task (see retireLongAbsentBusyStatuses).
    private val liveAbsentSince = java.util.concurrent.ConcurrentHashMap<String, Long>()
    // The phone owns the user-facing latency measurement. Keep the start in
    // memory while a turn is live and persist the completed value below so it
    // survives leaving the conversation or restarting the app.
    private val turnStartedAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val turnStartedTurnId = java.util.concurrent.ConcurrentHashMap<String, String>()
    private val lastCompletedTurnId = java.util.concurrent.ConcurrentHashMap<String, String>()
    // A turn's end is announced after a pause: the computer's view of a long
    // turn can flip to "done" for a moment (a quiet stretch, a reconnect) and
    // back, which rang "已完成" again and again. Running again within the pause
    // means it was the same turn: no reminder, and it keeps its first start.
    private val pendingTurnEnds = java.util.concurrent.ConcurrentHashMap<String, Pair<Long?, kotlinx.coroutines.Job>>()
    // Threads whose last word was a completion read from silence (isSilentCompletion).
    // The turn may still be running: its timer is kept, and a different turn
    // starting after it is timed from its own start.
    private val silentlyEnded = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    // Settings notifications may be replayed after a reconnect. Keep their
    // source timestamp so an older model/effort snapshot cannot replace the
    // effective value currently shown in the conversation header.
    private val threadSettingsUpdatedAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val _queuedInstructions = MutableStateFlow<Map<String, List<QueuedInstruction>>>(emptyMap())
    val queuedInstructions: StateFlow<Map<String, List<QueuedInstruction>>> = _queuedInstructions
    private val _retryingQueuedIds = MutableStateFlow<Set<String>>(emptySet())
    val retryingQueuedIds: StateFlow<Set<String>> = _retryingQueuedIds
    // The rows and the conversation they belong to change together: while one
    // conversation replaces another, both of their screens are composed, and
    // neither may show (or fetch pictures for) the other's rows.
    private val _openHistory = MutableStateFlow(OpenHistory())
    val openHistory: StateFlow<OpenHistory> = _openHistory
    private val _items = object {
        var value: List<HistoryItem>
            get() = _openHistory.value.items
            set(items) { _openHistory.value = OpenHistory(activeThreadId, items) }
    }
    private val _historyLoadState = MutableStateFlow(HistoryLoadState())
    val historyLoadState: StateFlow<HistoryLoadState> = _historyLoadState
    private val _approval = MutableStateFlow<ApprovalRequest?>(null)
    val approval: StateFlow<ApprovalRequest?> = _approval
    private val _statusText = MutableStateFlow(if (configured()) "正在连接电脑" else "电脑离线")
    val statusText: StateFlow<String> = _statusText
    private val _capabilities = MutableStateFlow(
        crypto.quotaSnapshot()?.let { (long, short) ->
            val cached = long?.current(System.currentTimeMillis())
            CapabilityState(
                weeklyRemainingPercent = cached?.remainingPercent,
                weeklyResetAt = cached?.resetAt,
                quotaWindowMins = cached?.windowMins ?: 0,
                quotaShort = short?.current(System.currentTimeMillis()),
                quotaState = "cached",
            )
        } ?: CapabilityState()
    )
    val capabilities: StateFlow<CapabilityState> = _capabilities
    internal val skyQuota = MutableStateFlow<SkyQuota?>(null)
    private val _claudeUsage = MutableStateFlow<ClaudeUsage?>(null)
    val claudeUsage: StateFlow<ClaudeUsage?> = _claudeUsage
    private val _dshUsage = MutableStateFlow<DshUsage?>(null)
    val dshUsage: StateFlow<DshUsage?> = _dshUsage
    private val _antigravityUsage = MutableStateFlow<AntigravityUsage?>(null)
    val antigravityUsage: StateFlow<AntigravityUsage?> = _antigravityUsage
    private val _dshCatalog = MutableStateFlow<DshCatalog?>(null)
    val dshCatalog: StateFlow<DshCatalog?> = _dshCatalog
    private val _hermesCatalog = MutableStateFlow<DshCatalog?>(null)
    val hermesCatalog: StateFlow<DshCatalog?> = _hermesCatalog
    private val _antigravityCatalog = MutableStateFlow<DshCatalog?>(null)
    val antigravityCatalog: StateFlow<DshCatalog?> = _antigravityCatalog
    private val _dshPending = MutableStateFlow<DshPending?>(null)
    val dshPending: StateFlow<DshPending?> = _dshPending
    private val _dshPendingLoading = MutableStateFlow(false)
    val dshPendingLoading: StateFlow<Boolean> = _dshPendingLoading
    // The computer's CPU / GPU / memory load, from each presence heartbeat.
    private val _uploadIssue = MutableStateFlow<UploadIssue?>(null)
    val uploadIssue: StateFlow<UploadIssue?> = _uploadIssue
    private val _pcLoad = MutableStateFlow<PcLoad?>(null)
    val pcLoad: StateFlow<PcLoad?> = _pcLoad
    private val _computerScreens = MutableStateFlow<Map<String, ComputerScreenState>>(emptyMap())
    val computerScreens: StateFlow<Map<String, ComputerScreenState>> = _computerScreens
    private val computerScreenLock = Any()
    private val computerScreenOrder = ComputerScreenOrder()
    private val computerScreenNames = mutableMapOf<String, String>()

    fun setComputerKeepAwake(enabled: Boolean) {
        val source = selectedConnector() ?: error("请先选择在线电脑")
        if (_computerScreens.value[source]?.supported != true) error("这台电脑暂不支持保持屏幕唤醒")
        command("screen.keepAwake", args = JSONObject().put("enabled", enabled))
    }

    private fun computerLockNoticeKey(source: String): String {
        val scope = "${crypto.server()}|${crypto.accountId() ?: "v1"}|$source"
        val digest = MessageDigest.getInstance("SHA-256").digest(scope.toByteArray()).joinToString("") { "%02x".format(it) }
        return "computer-lock-notice-$digest"
    }

    private fun notifyComputerScreen(source: String, state: ComputerScreenState) = synchronized(computerScreenLock) {
        val sink = computerLockNotificationSink ?: return@synchronized
        val name = computerScreenNames[source].orEmpty().ifBlank { "电脑" }.take(50)
        if (state.locked == false) { runCatching { sink(source, name, false) }; return@synchronized }
        val key = computerLockNoticeKey(source)
        if (shouldNotifyComputerLock(state, displayPrefs.getString(key, null))) {
            if (runCatching { sink(source, name, true) }.isSuccess) displayPrefs.edit().putString(key, state.lockId).apply()
        }
    }

    private fun reconcileComputerScreen(frame: JSONObject, payload: JSONObject) {
        val source = frame.optString("sourceDeviceId").takeIf { it.isNotBlank() && it != "null" }
            ?: payload.optString("connectorId").takeIf { it.isNotBlank() && it != "null" } ?: return
        val state = parseComputerScreen(payload.optJSONObject("screen")) ?: return
        synchronized(computerScreenLock) {
            if (!computerScreenOrder.accept(source, payload.optLong("sentAt"), android.os.SystemClock.elapsedRealtime())) return
            val name = payload.optString("deviceName").takeIf { it.isNotBlank() && it != "null" }
                ?: _devices.value.firstOrNull { it.id == source }?.name
            if (!name.isNullOrBlank()) computerScreenNames[source] = name
            val previous = _computerScreens.value[source]
            if (previous != state) _computerScreens.value = _computerScreens.value + (source to state)
            // Repeat locked samples can retry a previously denied notification.
            // Don't cancel an already cleared notification on every slim beat.
            if (state.locked != false || previous?.locked != false || payload.has("agents")) {
                notifyComputerScreen(source, state)
            }
        }
    }
    private fun parseClaudeUsage(value: JSONObject?) {
        value ?: return
        fun window(key: String): ClaudeUsageWindow {
            val row = value.optJSONObject(key) ?: return ClaudeUsageWindow()
            return ClaudeUsageWindow(
                row.opt("remainingPercent").let { if (it is Number) it.toInt() else null },
                row.opt("resetsAt").let { if (it is Number && it.toLong() > 0) it.toLong() else null },
                row.optBoolean("resetEstimated"),
                row.opt("observedAt").let { if (it is Number && it.toLong() > 0) it.toLong() else null },
                row.optBoolean("stale") || row.optBoolean("staleWhileActive"),
                row.optBoolean("atMost"),
                row.opt("lastKnownRemainingPercent").let { if (it is Number && it.toInt() in 0..100) it.toInt() else null },
            )
        }
        val before = _claudeUsage.value
        val next = mergeClaudeUsage(before, ClaudeUsage(
            window("fiveHour"), window("sevenDay"), value.optLong("updatedAt", 0), value.optLong("refreshResultAt", 0),
            value.optString("refreshUnavailableReason").takeIf { it.isNotBlank() && it != "null" },
            value.optString("accountFingerprint").takeIf { it.isNotBlank() && it != "null" },
            value.optLong("snapshotAt", 0), value.optString("accountState").takeIf { it.isNotBlank() && it != "null" },
            value.optJSONObject("statusline")?.let { ClaudeStatuslineState(it.optBoolean("enabled"), it.optBoolean("chained"), it.optString("error").takeIf { e -> e.isNotBlank() && e != "null" }) },
        ))
        _claudeUsage.value = next
        _agentAccounts.value["claude"]?.let { state ->
            _agentAccounts.value = _agentAccounts.value + ("claude" to state.withClaudeUsage(next))
        }
        if (next.accountState == "ready" && next.accountFingerprint != null && before?.accountFingerprint != next.accountFingerprint) {
            refreshAfterAgentAccountChange("claude")
        }
    }
    private fun applyDshUsage(value: JSONObject?) {
        parseDshUsage(value)?.let { _dshUsage.value = it }
    }
    private fun applyAntigravityUsage(value: JSONObject?) {
        parseAntigravityUsage(value)?.let { next ->
            _antigravityUsage.value = mergeAntigravityUsage(_antigravityUsage.value, next)
        }
    }
    private fun applyDshCatalog(value: JSONObject?) {
        // Hermes and Antigravity answer in the same catalog shape; their models are their own lists.
        val target = when (value?.optString("backend")) { "hermes" -> _hermesCatalog; "antigravity" -> _antigravityCatalog; else -> _dshCatalog }
        parseDshCatalog(value?.optJSONObject("catalog"), value?.optJSONObject("permissionCatalog"))?.let { target.value = it }
    }

    fun loadDshPending(threadId: String) {
        _dshPending.value = null
        _dshPendingLoading.value = true
        runCatching {
            command("dsh.pending", threadId, JSONObject().put("threadId", threadId))
        }.onFailure {
            _dshPendingLoading.value = false
            _message.value = it.message ?: "读取 DSH 等待项失败"
        }
    }

    /** Answers a DSH card and waits for the computer: throws when it did not take it. */
    suspend fun answerDshAwait(threadId: String, option: String): JSONObject =
        commandResult(requestCommand("dsh.answer", threadId, JSONObject().put("threadId", threadId).put("option", option), 45_000))

    fun answerDsh(threadId: String, option: String) {
        runCatching {
            command("dsh.answer", threadId, JSONObject().put("threadId", threadId).put("option", option))
        }.onFailure { _message.value = it.message ?: "提交到 DSH 失败" }
    }

    // ---- Codex model route (user 2026-12-18) ----
    private val _modelRoute = MutableStateFlow(ModelRouteState())
    val modelRoute: StateFlow<ModelRouteState> = _modelRoute

    private fun modelRouteConnector(threadId: String): String? {
        val connector = targetConnectorForThread(threadId)
        val version = connector?.let { _connectorCompatibility.value[it]?.version }
        if (version != null && compareVersionNames(version, MODEL_ROUTE_CONNECTOR_VERSION) < 0) {
            error("检测实际模型需要电脑连接器 $MODEL_ROUTE_CONNECTOR_VERSION 或更高版本，请先更新电脑端")
        }
        return connector
    }

    /** Last check and this conversation's reroute notices; quiet when the computer is older. */
    suspend fun readModelRoute(threadId: String) {
        val connector = runCatching { modelRouteConnector(threadId) }.getOrElse { return }
        val result = runCatching {
            commandResult(requestCommand("codex.route.read", threadId, JSONObject().put("threadId", threadId).put("backend", "codex"), 20_000, connector))
        }.getOrNull() ?: return
        val notices = result.optJSONArray("notices")
        val list = (0 until (notices?.length() ?: 0)).mapNotNull { parseModelRouteNotice(notices!!.optJSONObject(it), threadId) }
        _modelRoute.value = _modelRoute.value.let { state ->
            state.copy(last = parseModelRouteCheck(result.optJSONObject("lastCheck")) ?: state.last,
                notices = state.notices + (threadId to list.takeLast(10)))
        }
    }

    /** Runs one probe on the computer (about 20 seconds; spends a tiny request). */
    suspend fun checkModelRoute(threadId: String, model: String?, effort: String?) {
        if (_modelRoute.value.running) return
        _modelRoute.value = _modelRoute.value.copy(running = true, error = null)
        val outcome = runCatching {
            if (usingV2() && _account.value?.canWrite != true) error(readOnlyReason())
            val connector = modelRouteConnector(threadId)
            val args = JSONObject().put("threadId", threadId).put("backend", "codex")
            model?.takeIf { it.isNotBlank() }?.let { args.put("model", it) }
            effort?.takeIf { it.isNotBlank() }?.let { args.put("effort", it) }
            parseModelRouteCheck(commandResult(requestCommand("codex.route.check", threadId, args, 240_000, connector)))
        }
        _modelRoute.value = outcome.fold(
            onSuccess = { _modelRoute.value.copy(running = false, last = it ?: _modelRoute.value.last, error = if (it == null) "电脑端没有返回检测结果" else null) },
            onFailure = { _modelRoute.value.copy(running = false, error = (it as? CommandTimeoutException)?.let { "检测超时，请稍后再试" } ?: it.message ?: "检测失败") },
        )
    }
    private val _claudeModels = MutableStateFlow<List<ClaudeModel>>(emptyList())
    val claudeModels: StateFlow<List<ClaudeModel>> = _claudeModels
    private var claudeModelSnapshotAt = 0L
    private val _threadSettings = MutableStateFlow<Map<String, ThreadSettings>>(emptyMap())
    val threadSettings: StateFlow<Map<String, ThreadSettings>> = _threadSettings
    private val _turnDurations = MutableStateFlow<Map<String, TurnDuration>>(emptyMap())
    val turnDurations: StateFlow<Map<String, TurnDuration>> = _turnDurations
    private val _attachments = MutableStateFlow<Map<String, List<AttachmentUpload>>>(emptyMap())
    val attachments: StateFlow<Map<String, List<AttachmentUpload>>> = _attachments
    private val _message = MutableStateFlow<String?>(null)
    val message: StateFlow<String?> = _message
    // Notices that only report success float in and leave by themselves (AppToast.kt).
    private val _toast = MutableStateFlow<AppToast?>(null)
    val toast: StateFlow<AppToast?> = _toast
    private val _files = MutableStateFlow<List<FileEntry>>(emptyList())
    val files: StateFlow<List<FileEntry>> = _files
    private val _filePath = MutableStateFlow("")
    val filePath: StateFlow<String> = _filePath
    private val _devices = MutableStateFlow<List<DeviceEntry>>(emptyList())
    val devices: StateFlow<List<DeviceEntry>> = _devices
    private val _selectedConnectorId = MutableStateFlow(crypto.selectedConnectorId())
    val selectedConnectorId: StateFlow<String?> = _selectedConnectorId
    private fun savedAgentConnectorIds(): Map<String, String> = HOME_AGENT_IDS.mapNotNull { agent ->
        crypto.agentConnectorId(agent)?.takeIf(String::isNotBlank)?.let { agent to it }
    }.toMap()
    private val _agentConnectorIds = MutableStateFlow(savedAgentConnectorIds())
    val agentConnectorIds: StateFlow<Map<String, String>> = _agentConnectorIds
    private fun reloadAccountScopedState() {
        refreshAgentConnectorIds()
        _phoneArchivedIds.value = crypto.phoneArchivedIds()
        _customThreadOrders.value = crypto.customThreadOrders()
        synchronized(mutedThreadsLock) {
            mutedThreadEntriesMap = crypto.mutedThreadEntries()
            mutedThreadSentAt.clear()
            _mutedThreadIds.value = mutedThreadEntriesMap.filterValues { it.muted }.keys
        }
    }

    private suspend fun clearAccountLocalData(expectedGeneration: Long? = null) = withContext(Dispatchers.IO) {
        accountCleanup.runCleanup(expectedGeneration) {
            synchronized(tokenUsageLock) { tokenUsagePrefs.edit().clear().commit() }
            synchronized(claudeImages) { claudeImages.clear() }
            historyCachePrefs.edit().clear().commit()
            startFeedbackPrefs.edit().clear().commit()
            followupNoticePrefs.edit().clear().commit()
            workbenchReads.evictAll()
            runCatching { database.clearAllTables() }
            runCatching { historyImageDir.deleteRecursively() }
            runCatching { workbenchHistory.clear() }
        }
    }

    private fun refreshAgentConnectorIds() { _agentConnectorIds.value = savedAgentConnectorIds() }
    private fun saveAgentConnectorId(agent: String, deviceId: String) {
        crypto.saveAgentConnectorId(agent, deviceId)
        _agentConnectorIds.update { it + (agent to deviceId) }
    }
    private val _sessionExpired = MutableStateFlow(false)
    // A direct link that keeps failing: suggest the account login (see DirectAccountSuggestion).
    private val _suggestAccountLogin = MutableStateFlow(false)
    val suggestAccountLogin: StateFlow<Boolean> = _suggestAccountLogin
    @Volatile private var accountSuggestionShown = false
    fun dismissAccountSuggestion() { _suggestAccountLogin.value = false }
    fun hasSavedAccountSession(): Boolean = crypto.hasCloudSessionBackup()
    val sessionExpired: StateFlow<Boolean> = _sessionExpired
    private val _updateAvailable = MutableStateFlow<UpdateInfo?>(null)
    val updateAvailable: StateFlow<UpdateInfo?> = _updateAvailable
    private val postponedUpdates = mutableSetOf<Int>()
    private val _updateDownload = MutableStateFlow<UpdateDownloadState>(UpdateDownloadState.Idle)
    val updateDownload: StateFlow<UpdateDownloadState> = _updateDownload
    private val updateDownloadLock = Any()
    private var updateDownloadGeneration = 0L
    private var updateDownloadCall: okhttp3.Call? = null
    private val _pairingLogin = MutableStateFlow<PairingLoginState>(PairingLoginState.Idle)
    val pairingLogin: StateFlow<PairingLoginState> = _pairingLogin
    private val _account = MutableStateFlow<AccountUiState?>(null)
    val account: StateFlow<AccountUiState?> = _account
    private val _createdThreadId = MutableStateFlow<String?>(null)
    val createdThreadId: StateFlow<String?> = _createdThreadId
    private val _claudeWorkspaceTrust = MutableStateFlow<ClaudeWorkspaceTrustRequest?>(null)
    val claudeWorkspaceTrust: StateFlow<ClaudeWorkspaceTrustRequest?> = _claudeWorkspaceTrust
    @Volatile private var downloadedUpdate: File? = null

    private fun serverUrl(value: String = crypto.server()): String = normalizeBridgeServer(value)

    var notificationSink: ((String, String, Boolean) -> Unit)? = null
    var computerLockNotificationSink: ((String, String, Boolean) -> Unit)? = null
        set(value) {
            synchronized(computerScreenLock) {
                field = value
                if (value != null) _computerScreens.value.forEach { (source, state) -> notifyComputerScreen(source, state) }
            }
        }
    // A question Codex just asked without stopping, offered on the phone right away.
    private val _codexQuestionStates = MutableStateFlow<Map<String, CodexQuestionState>>(emptyMap())
    val codexQuestionStates: StateFlow<Map<String, CodexQuestionState>> = _codexQuestionStates
    private val codexQuestionLock = Any()
    private val _skippedQuestionRevision = MutableStateFlow(0L)
    val skippedQuestionRevision: StateFlow<Long> = _skippedQuestionRevision
    fun skippedQuestionIds(threadId: String): Set<String> =
        historyCachePrefs.getStringSet("codex-skipped:${usageCacheKey(threadId)}", null).orEmpty()

    private fun rememberSkippedQuestions(threadId: String, ids: List<String>) = synchronized(codexQuestionLock) {
        if (ids.isEmpty()) return@synchronized
        val previous = skippedQuestionIds(threadId)
        if (previous.containsAll(ids)) return@synchronized
        historyCachePrefs.edit().putStringSet("codex-skipped:${usageCacheKey(threadId)}", previous + ids).apply()
        _skippedQuestionRevision.value++
    }

    suspend fun submitQuestionSkips(threadId: String, questions: List<CodexQuestion>, decisions: Map<String, String>) {
        val rows = org.json.JSONArray()
        for (q in questions) {
            val value = requireNotNull(decisions[q.id])
            val row = JSONObject().put("id", q.id).put("question", q.question)
            rows.put(if (value.isEmpty()) row.put("skip", true) else row.put("answer", value))
        }
        val expected = questions.map { it.id }.filter { decisions[it] == "" }
        require(expected.isNotEmpty())
        val owner = usageCacheKey(threadId)
        val result = commandResult(requestCommand("codex.question.skip", threadId, JSONObject().put("threadId", threadId).put("rows", rows), 90_000))
        val skipped = result.optJSONArray("skipped")
        check(skipped != null && (0 until skipped.length()).map { skipped.optString(it) } == expected) { "电脑尚未确认跳过" }
        if (owner == usageCacheKey(threadId)) rememberSkippedQuestions(threadId, expected)
    }
    private val questionLiveSince = System.currentTimeMillis()

    private fun applyCodexQuestionState(next: CodexQuestionState, notify: Boolean = true) = synchronized(codexQuestionLock) {
        val old = _codexQuestionStates.value[next.threadId]
        val skipped = skippedQuestionIds(next.threadId)
        val incoming = if (next.questions.any { it.id in skipped }) next.copy(questions = next.questions.filterNot { it.id in skipped }) else next
        val state = mergeCodexQuestionState(old, incoming)
        if (state !== incoming) return@synchronized
        _codexQuestionStates.value = (_codexQuestionStates.value + (state.threadId to state)).entries.toList().takeLast(256).associate { it.toPair() }
        if (!state.pending) {
            codexQuestionNotificationSink?.invoke(state.threadId, null, null, false)
            return@synchronized
        }
        val namespace = usageCacheKey(state.threadId)
        val unseen = unannouncedCodexQuestions(state, namespace) { historyCachePrefs.getBoolean(it, false) }
        val title = _threads.value.firstOrNull { it.id == state.threadId }?.title.orEmpty()
        val noticeTitle = "Codex 等待你回答${if (title.isBlank()) "" else " · $title"}"
        val muted = isThreadMuted(state.threadId)
        if (unseen.isEmpty()) {
            if (muted) codexQuestionNotificationSink?.invoke(state.threadId, null, null, false)
            else if (old?.pending == true && old.questions != state.questions)
                codexQuestionNotificationSink?.invoke(state.threadId, noticeTitle, state.questions.first().question, false)
            return@synchronized
        }
        val edit = historyCachePrefs.edit()
        unseen.forEach { edit.putBoolean(codexQuestionNoticeKey(namespace, it.id), true) }
        historyCachePrefs.all.keys.filter { it.startsWith("codexQuestionNotice:") }.dropLast(511).forEach(edit::remove)
        edit.apply()
        if (muted) {
            codexQuestionNotificationSink?.invoke(state.threadId, null, null, false)
            return@synchronized
        }
        if (onScreen(state.threadId) || !shouldAlertCodexQuestion(state.askedAt, questionLiveSince, notify)) return@synchronized
        codexQuestionNotificationSink?.invoke(state.threadId, noticeTitle, unseen.first().question, true)
            ?: threadNotificationSink?.invoke(state.threadId, noticeTitle, unseen.first().question, true, ThreadNoticeKind.PROMPT)
            ?: notificationSink?.invoke("Codex 等待你回答", unseen.first().question, true)
    }
    /** (threadId, title, text, urgent, kind): a reminder about one session. */
    @Volatile internal var threadNotificationSink: ((String, String, String, Boolean, ThreadNoticeKind) -> Unit)? = null
    /** Null title dismisses only this question reminder, preserving task completion notices. */
    var codexQuestionNotificationSink: ((String, String?, String?, Boolean) -> Unit)? = null
    // Desktop prompts already announced (by request id), so each rings once.
    private val announcedPrompts = java.util.Collections.synchronizedSet(LinkedHashSet<String>())
    private var promptsSeeded = false

    // The phone's own network: with none, the problem is here, not on the
    // computer, and there is nothing to retry until one comes back.
    private val connectivity = context.getSystemService(android.net.ConnectivityManager::class.java)
    @Volatile private var networkCallbackFailed = false
    private fun phoneHasNetwork(): Boolean = runCatching {
        connectivity?.getNetworkCapabilities(connectivity.activeNetwork)
            ?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
    }.getOrDefault(true)
    private val _phoneNetworkAvailable = MutableStateFlow(phoneHasNetwork())
    val phoneNetworkAvailable: StateFlow<Boolean> = _phoneNetworkAvailable
    private fun offlineText() = if (phoneHasNetwork()) "电脑离线" else "手机没有网络"
    private fun reconnectingText() = if (phoneHasNetwork()) "正在重连电脑" else "手机没有网络，联网后自动重连"

    init {
        // A network coming back (Wi-Fi rejoined, airplane mode off) reconnects
        // at once instead of at the next back-off step.
        // Registered once construction is over: the first onAvailable arrives at once.
        scope.launch { delay(1_000); runCatching {
            connectivity?.registerDefaultNetworkCallback(object : android.net.ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: android.net.Network) {
                    _phoneNetworkAvailable.value = phoneHasNetwork()
                    scope.launch {
                        if (directMode()) { if (directPeer == null && !directPairing) { directResumeJob?.cancel(); directResumeJob = null; connect() } }
                        else if (!relayConnected && configured()) {
                            reconnectAttempt = 0
                            scheduleReconnect(0L)
                        }
                    }
                }
                override fun onLost(network: android.net.Network) {
                    _phoneNetworkAvailable.value = phoneHasNetwork()
                    scope.launch {
                        delay(100)
                        val hasNet = phoneHasNetwork()
                        _phoneNetworkAvailable.value = hasNet
                        if (!relayConnected) {
                            if (!hasNet) {
                                offlineTimerJob?.cancel(); offlineTimerJob = null
                                reconnectJob?.cancel(); reconnectJob = null
                                _connection.value = ConnectionState.Offline
                                _statusText.value = offlineText()
                            } else {
                                _statusText.value = if (_connection.value == ConnectionState.Offline) offlineText() else reconnectingText()
                            }
                        }
                    }
                }
                override fun onCapabilitiesChanged(network: android.net.Network, caps: android.net.NetworkCapabilities) {
                    _phoneNetworkAvailable.value = phoneHasNetwork()
                }
            })
        }.onFailure {
            networkCallbackFailed = true
            Log.w(LOG_TAG, "network callback unavailable", it)
        } }
        // Hydrate the last known thread index immediately. The network refresh
        // still wins shortly afterwards, but a cold process can show the home
        // screen and reopen the last conversation from encrypted local state
        // instead of making the user wait for the first HTTPS round trip.
        scope.launch { restoreCachedThreads() }
    }

    private fun isDurableInstructionAction(action: String): Boolean =
        action in setOf("turn.start", "turn.steer", "followup.enqueue")

    private fun persistPendingAction(id: String, pending: PendingAction) {
        if (!isDurableInstructionAction(pending.action) || !configured()) return
        runCatching {
            val encrypted = crypto.encrypt("outbound.command", pending.threadId, id,
                pendingInstructionPayload(pending.args, pending.targetConnector))
            runBlocking(Dispatchers.IO) {
                database.cache().putPendingCommand(
                    PendingCommandEntry(id, pending.action, pending.threadId, encrypted.first, encrypted.second, pending.createdAt),
                )
            }
        }.onFailure { Log.w(LOG_TAG, "pending command persistence failed", it) }
    }

    private fun deletePendingAction(id: String) {
        scope.launch { runCatching { database.cache().deletePendingCommand(id) } }
    }

    private suspend fun restorePendingCommands() {
        if (!configured()) return
        val sessionTicket = sessionSnapshotGuard.capture()
        runCatching {
            database.cache().pendingCommands().forEach { row ->
                if (!sessionSnapshotGuard.isCurrent(sessionTicket)) return@forEach
                // Rows from a different account remain encrypted in the local
                // cache. Skip them individually, so they cannot be retried or
                // prevent this account's later rows from being restored.
                val args = runCatching { crypto.decrypt("outbound.command", row.threadId, row.id, row.nonce, row.ciphertext) }.getOrNull() ?: return@forEach
                val pending = PendingAction(row.action, row.threadId, args, row.createdAt, takePendingInstructionTarget(args))
                val threadId = row.threadId ?: args.optString("threadId").takeIf { it.isNotBlank() }
                sessionSnapshotGuard.publish(sessionTicket) {
                    if (threadId != null) {
                        val text = args.optString("text").trim()
                        val attachments = queuedAttachments(args.optJSONArray("attachments"), local = true)
                        upsertOptimisticFollowup(
                            threadId,
                            QueuedInstruction(row.id, text.ifBlank { "图片附件" }, row.createdAt, if (row.action == "followup.enqueue") "pending" else "sending", attachments = attachments, blocking = row.action == "followup.enqueue", historyAfterOrder = if (args.has("historyAfterOrder")) args.optLong("historyAfterOrder") else null, queueRequested = row.action == "followup.enqueue", awaitingEnqueueAck = row.action == "followup.enqueue"),
                        )
                    }
                    if (pendingActions.putIfAbsent(row.id, pending) == null) pendingInstructionRetries += row.id
                }
            }
        }.onFailure { Log.w(LOG_TAG, "pending command restore failed", it) }
    }

    fun configured(): Boolean = sessionConfigured(crypto.protocolVersion(), crypto.accountKey() != null, crypto.directMode(), crypto.refresh() != null, crypto.accountId())
    fun directMode(): Boolean = crypto.directMode()
    @Volatile private var directPeer: DirectTransport? = null
    @Volatile private var directSky: DirectSkydive? = null

    internal fun temporarySkydive(payload: String): SkydiveLink =
        TemporarySkydive(context.applicationContext, crypto, payload).link()

    internal fun skydiveTarget(): String? = selectedConnector()?.takeIf { it.isNotBlank() }
        ?: _devices.value.filter { !it.revoked && it.type.equals("connector", true) }.singleOrNull()?.id

    internal fun accountSkydiveLink(target: String?): SkydiveLink {
        check(!target.isNullOrBlank()) { "请在设备列表中选择要连接的电脑" }
        val bound = checkNotNull(socket) { "请先连接电脑，再申请共享屏幕" }
        val phone = crypto.deviceId()
        check(!usingV2() || _account.value?.canWrite == true) { readOnlyReason() }
        return accountSky.link(target, phone, current = {
            !directMode() && socket === bound && relayConnected &&
                (!usingV2() || _account.value?.canWrite == true)
        }, selected = { skydiveTarget() == target }) { request ->
            sendFrame("file.command", null, request, target, bound)
        }
    }

    internal fun skydiveLink(): SkydiveLink {
        val peer = directPeer
        check(directMode() && peer != null) { "请先通过二维码直连 Windows 电脑" }
        val channel = checkNotNull(directSky) { "这台电脑未提供 Skydive 直连预览，请检查连接器版本" }
        return channel.link(peer, directReads, crypto::encrypt) {
            directPeer === peer && directSky === channel && directMode()
        }
    }
    @Volatile private var directPairing = false
    private var directWelcome: kotlinx.coroutines.CompletableDeferred<Unit>? = null
    private var directHeartbeat: kotlinx.coroutines.Job? = null
    private val directReads = java.util.concurrent.ConcurrentHashMap<String, kotlinx.coroutines.CompletableDeferred<JSONObject>>()
    fun usingV2(): Boolean = crypto.protocolVersion() == 2
    fun lastViewedThreadId(): String? = crypto.lastViewedThreadId()
    fun saveLastViewedThreadId(threadId: String) = crypto.saveLastViewedThreadId(threadId)
    fun homeBackend(): String = crypto.homeBackend()
    fun saveHomeBackend(value: String) = crypto.saveHomeBackend(value)
    fun visibleAgents(): Set<String> = crypto.visibleAgents()
    fun visibleAgentOrder(): List<String> = crypto.visibleAgentOrder()
    fun saveVisibleAgents(values: Set<String>) = crypto.saveVisibleAgents(values)
    fun saveAgentOrder(order: List<String>) = crypto.saveAgentOrder(order)
    fun saveCustomThreadOrder(connectorId: String?, tab: String, ids: List<String>, now: Long = System.currentTimeMillis()) {
        val clean = ids.filter { it.isNotBlank() }.distinct()
        if (clean.isEmpty()) return
        val key = customThreadOrderKey(connectorId, tab)
        val next = _customThreadOrders.value + (key to CustomThreadOrder(ids = clean, updatedAt = now))
        _customThreadOrders.value = next
        crypto.saveCustomThreadOrders(next)
    }
    fun clearCustomThreadOrder(connectorId: String?, tab: String) {
        val key = customThreadOrderKey(connectorId, tab)
        if (key !in _customThreadOrders.value) return
        val next = _customThreadOrders.value - key
        _customThreadOrders.value = next
        crypto.saveCustomThreadOrders(next)
    }
    fun forgetCustomThreadOrderForThread(connectorId: String?, tab: String, threadId: String) {
        val key = customThreadOrderKey(connectorId, tab)
        val existing = _customThreadOrders.value[key] ?: return
        val updated = removeThreadFromCustomOrder(existing, threadId)
        val next = if (updated == null) _customThreadOrders.value - key else _customThreadOrders.value + (key to updated)
        if (next != _customThreadOrders.value) {
            _customThreadOrders.value = next
            crypto.saveCustomThreadOrders(next)
        }
    }
    fun forgetCustomThreadOrderForThreads(connectorId: String?, tab: String, threadIds: Collection<String>) {
        if (threadIds.isEmpty()) return
        val key = customThreadOrderKey(connectorId, tab)
        val existing = _customThreadOrders.value[key] ?: return
        val updated = removeThreadsFromCustomOrder(existing, threadIds)
        val next = if (updated == null) _customThreadOrders.value - key else _customThreadOrders.value + (key to updated)
        if (next != _customThreadOrders.value) {
            _customThreadOrders.value = next
            crypto.saveCustomThreadOrders(next)
        }
    }
    fun reloadCustomThreadOrders() { _customThreadOrders.value = crypto.customThreadOrders() }
    fun clearLastViewedThreadId() = crypto.clearLastViewedThreadId()
    fun selectedConnector(): String? = _selectedConnectorId.value
    /** A frame sent by a computer other than the one this phone is looking at. */
    private fun fromOtherConnector(frame: JSONObject): Boolean {
        val source = frame.optString("sourceDeviceId").takeIf { it.isNotBlank() && it != "null" } ?: return false
        val selected = _selectedConnectorId.value?.takeIf { it.isNotBlank() } ?: return false
        // The account device list is populated after reconnect replay. An
        // explicit source on a connector event is already sufficient here.
        return source != selected
    }
    fun selectConnector(deviceId: String) {
        if (deviceId.isBlank()) return
        if (deviceId != _selectedConnectorId.value) { _claudeModels.value = emptyList(); claudeModelSnapshotAt = 0L }
        crypto.saveSelectedConnectorId(deviceId)
        _selectedConnectorId.value = deviceId
        pinnedCompletionJob?.cancel()
        _completionTimes.value = emptyMap()
        _conversationUsage.value = emptyMap()
        // The warning was about the previous computer; the new one's presence says its own.
        _uploadIssue.value = null
        _agentAccounts.value = emptyMap(); _accountReadErrors.value = emptyMap(); _accountsAvailable.value = false
        _agentOpenStates.value = agentSnapshots[deviceId]?.second.orEmpty()
        // Per-computer readings belong to the computer they came from.
        _pcLoad.value = null
        _dshUsage.value = null; _antigravityUsage.value = null; _dshCatalog.value = null; _hermesCatalog.value = null; _antigravityCatalog.value = null
        runCatching { command("capabilities", null, capabilitiesArgs()) }
        runCatching { command("backends.capabilities") }
        runCatching { command("followup.list") }
    }
    private val _phoneArchivedIds = MutableStateFlow(crypto.phoneArchivedIds())
    /** Archived on this phone only: Antigravity has no archive on the computer. */
    val phoneArchivedIds: StateFlow<Set<String>> = _phoneArchivedIds
    private val _archivingIds = MutableStateFlow<Map<String, Boolean>>(emptyMap())
    /** Sessions being archived (true) or brought back (false): shown that way right away. */
    val archivingIds: StateFlow<Map<String, Boolean>> = _archivingIds

    /**
     * Archive or bring back sessions, one at a time: on Claude each one drives
     * the desktop's sidebar, so two at once would collide. Agents without an
     * archive on the computer (Antigravity) are archived on this phone only.
     * Returns the titles that did not go through.
     */
    suspend fun archiveThreads(items: List<ThreadSummary>, archived: Boolean): List<String> {
        if (usingV2() && _account.value?.canWrite != true) error(readOnlyReason())
        _archivingIds.value = _archivingIds.value + items.associate { it.id to archived }
        val failed = mutableListOf<String>()
        try {
            for (thread in items) {
                if (backendTab(thread.backend) == "antigravity") {
                    val next = if (archived) _phoneArchivedIds.value + thread.id else _phoneArchivedIds.value - thread.id
                    crypto.savePhoneArchivedIds(next); _phoneArchivedIds.value = next
                    _archivingIds.value = _archivingIds.value - thread.id
                    continue
                }
                try {
                    val response = requestCommand("thread.archive", thread.id,
                        JSONObject().put("threadId", thread.id).put("archived", archived).put("title", thread.title), 120_000)
                    check(response.optBoolean("ok")) { response.optString("error", "操作失败") }
                    // The computer has applied it and synced the list: follow the list again.
                    delay(1_500); _archivingIds.value = _archivingIds.value - thread.id
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    Log.w(LOG_TAG, "archive failed thread=${thread.id}: ${e.message}")
                    failed += thread.title.ifBlank { "未命名任务" }
                    _archivingIds.value = _archivingIds.value - thread.id
                }
            }
        } finally {
            _archivingIds.value = _archivingIds.value - items.map { it.id }.toSet()
        }
        return failed
    }

    /**
     * A computer picked on one agent tab: remembered for that tab only. The
     * other tabs that never picked one keep the computer shown until now.
     */
    fun selectConnectorForAgent(agent: String, deviceId: String, otherAgents: Collection<String> = emptyList()) {
        if (deviceId.isBlank()) return
        _selectedConnectorId.value?.takeIf(String::isNotBlank)?.let { current ->
            otherAgents.filter { it != agent && crypto.agentConnectorId(it) == null }.forEach { saveAgentConnectorId(it, current) }
        }
        saveAgentConnectorId(agent, deviceId)
        if (deviceId != _selectedConnectorId.value) selectConnector(deviceId)
    }

    /**
     * Opening an agent tab: look at the computer that tab last used. A tab
     * without one keeps the current computer and remembers it from now on,
     * so nothing moves when this arrives as an update.
     */
    fun showAgentConnector(agent: String, available: Set<String>) {
        val current = _selectedConnectorId.value ?: return
        val remembered = crypto.agentConnectorId(agent)?.takeIf { it in available }
        if (remembered == null) { saveAgentConnectorId(agent, current); return }
        if (remembered != current) selectConnector(remembered)
    }
    fun clearCreatedThreadId() { _createdThreadId.value = null }

    /** The computer made the copy: open it as a new conversation, as soon as its row is here. */
    private fun openForkedThread(id: String?) {
        if (id == null) { showToast("已分叉，新对话会出现在列表里"); return }
        showToast("已分叉，正在打开新对话")
        scope.launch {
            // An older connector lists the copy at its next look, some seconds later.
            for (attempt in 0 until 10) {
                runCatching { refreshThreads() }
                if (_threads.value.any { it.id == id }) { _createdThreadId.value = id; return@launch }
                delay(1_500)
            }
            showToast("新对话还没同步过来，稍后在列表里查看")
        }
    }

    private suspend fun restoreCachedThreads() {
        val sessionTicket = sessionSnapshotGuard.capture()
        runCatching {
            val readSnapshot = crypto.threadReadSnapshot()
            val cachedRows = database.cache().threads()
            val decoded = cachedRows.mapNotNull { cached ->
                decodeThread(
                    JSONObject()
                        .put("id", cached.id)
                        .put("updatedAt", cached.updatedAt)
                        .put("nonce", cached.nonce)
                        .put("ciphertext", cached.ciphertext),
                    readSnapshot,
                )
            }
            sessionSnapshotGuard.publish(sessionTicket) {
                if (decoded.isNotEmpty() && _threads.value.isEmpty()) {
                    _threads.value = sortThreadSummaries(withDesktopPinSnapshots(withSavedDesktopPins(decoded, savedDesktopPins())))
                    decoded.mapNotNull { it.codexQuestions }.forEach { applyCodexQuestionState(it, notify = false) }
                }
                if (decoded.isNotEmpty() || (cachedRows.isEmpty() && configured())) {
                    _threadsLoaded.value = true
                }
            }
        }.onFailure { error ->
            Log.d(LOG_TAG, "cached thread index unavailable during startup", error)
        }
    }

    suspend fun createTask(cwd: String, prompt: String, mode: String, collaborationMode: String = "default", backend: String = "codex", model: String = "", effort: String = "", projectId: String = ""): String = withContext(Dispatchers.IO) {
        val args = JSONObject().put("cwd", cwd).put("text", prompt).put("mode", mode)
            .put("collaborationMode", if (collaborationMode.equals("plan", true)) "plan" else "default")
        if (backend.isNotBlank() && backend != "codex") args.put("backend", backend)
        if (model.isNotBlank()) args.put("model", model.trim())
        if ((backend == "claude" || backend == "antigravity") && effort.isNotBlank()) args.put("effort", effort)
        if (backend == "antigravity") {
            if (projectId.isNotBlank()) args.put("projectId", projectId.trim())
            if (mode.isNotBlank()) args.put("permissionMode", mode.trim())
        }
        val payload = requestCommand("thread.newWithTurn", null, args, 120_000)
        // A refusal carries the computer's own reason (e.g. a draft left in the new-task box); show that.
        val result = commandResult(payload).takeIf { payload.has("result") } ?: error("电脑没有返回新任务信息")
        val confirmation = result.optJSONObject("requiresConfirmation")
        if (confirmation?.optString("kind") == "workspaceTrust") {
            val threadId = result.optString("threadId").takeIf { it.isNotBlank() }
                ?: error("电脑没有返回待确认任务 ID")
            val folder = confirmation.optString("folder").trim()
            check(folder.isNotBlank()) { "电脑没有返回待确认目录" }
            _claudeWorkspaceTrust.value = ClaudeWorkspaceTrustRequest(threadId, folder)
            return@withContext ""
        }
        val threadId = result.optString("threadId").takeIf { it.isNotBlank() }
            ?: error("电脑没有返回新任务 ID")
        // This suspending request completes once; replayed frames have no
        // waiter. A trust prompt or queue-only receipt must not claim a start.
        if (prompt.isNotBlank() && confirmsNewTaskStart(result)) KhVibration.started(context, appVisible)
        // The conversation opens with the first message already in it; the real
        // history row replaces this one as soon as it is read.
        if (prompt.isNotBlank()) {
            val started = confirmsNewTaskStart(result)
            // A new conversation has no earlier message: its first stored user
            // row is this one, even when the agent wrote it before this reply
            // arrived (Hermes does), so match by order, not by time.
            upsertOptimisticFollowup(threadId, QueuedInstruction("newtask:$threadId", prompt.trim(), System.currentTimeMillis(),
                if (started) "started" else "desktop_queued", blocking = !started, startedAt = if (started) System.currentTimeMillis() else null,
                historyAfterOrder = -1L))
        }
        refreshThreads()
        _createdThreadId.value = threadId
        threadId
    }

    suspend fun confirmClaudeWorkspaceTrust(): String = withContext(Dispatchers.IO) {
        val request = _claudeWorkspaceTrust.value ?: error("没有待确认的 Claude 工作目录")
        val payload = requestCommand(
            "claude.desktop.trust",
            request.threadId,
            JSONObject().put("threadId", request.threadId),
            120_000,
        )
        val result = payload.optJSONObject("result") ?: error("电脑没有返回确认结果")
        val threadId = result.optString("threadId").takeIf { it.isNotBlank() }
            ?: error("电脑没有返回新任务 ID")
        _claudeWorkspaceTrust.value = null
        refreshThreads()
        _createdThreadId.value = threadId
        threadId
    }

    suspend fun cancelClaudeWorkspaceTrust() = withContext(Dispatchers.IO) {
        val request = _claudeWorkspaceTrust.value ?: return@withContext
        runCatching {
            requestCommand(
                "claude.desktop.trust.cancel",
                request.threadId,
                JSONObject().put("threadId", request.threadId),
                30_000,
            )
        }.onFailure { Log.w(LOG_TAG, "Claude workspace trust cancellation could not reach connector", it) }
        _claudeWorkspaceTrust.value = null
        showToast("已取消 Claude 工作区信任，新任务没有发送")
    }

    /** Demo build only: show the made-up sessions as an online computer, offline. */
    private fun startDemo() {
        if (!crypto.legalAccepted(LEGAL_VERSION)) crypto.saveLegalConsent(LEGAL_VERSION, false, false)
        finishOnboarding()
        // Once per process: a recreated screen keeps the scripted state.
        if (demoStarted) return
        demoStarted = true
        if (!_claudeConsent.value.enabled) setClaudeConsent(true)
        val now = System.currentTimeMillis()
        relayConnected = true; reconnect = false
        connectorHeartbeatAt = now; connectorConnectedAt = now
        // Every start opens on 家里的电脑, so a recording starts from the same screen.
        crypto.saveSelectedConnectorId(DemoData.PC)
        crypto.clearLastViewedThreadId()
        crypto.saveHomeBackend("codex")
        HOME_AGENT_IDS.forEach { saveAgentConnectorId(it, DemoData.PC) }
        _selectedConnectorId.value = DemoData.PC
        _devices.value = DemoData.COMPUTERS
        _connectorSeenAt.value = DemoData.COMPUTERS.associate { it.id to now }
        val open = HOME_AGENT_IDS.associateWith { true }
        DemoData.COMPUTERS.forEach { agentSnapshots[it.id] = now to open }
        _agentOpenStates.value = open
        _agentOpenStatesByConnector.value = DemoData.COMPUTERS.associate { it.id to open }
        _agentInstalledByConnector.value = DemoData.COMPUTERS.associate { it.id to open }
        _threads.value = DemoData.threads(now)
        _threadsLoaded.value = true
        _capabilities.value = CapabilityState(questionSkip = true, weeklyRemainingPercent = 68, weeklyResetAt = now + 3 * 86_400_000L, quotaState = "live", quotaSnapshotAt = now)
        _connection.value = ConnectionState.Online
        _statusText.value = "电脑在线 · 实时同步"
        demo.start()
    }

    @Volatile private var demoStarted = false

    /** The demo script's handle on this repository's state (demo build only). */
    private val demo: DemoScript by lazy {
        DemoScript(scope, object : DemoScript.Host {
            override fun emit(kind: String, threadId: String?, payload: JSONObject) {
                val source = targetConnectorForThread(threadId)
                val frame = JSONObject().put("id", UUID.randomUUID().toString()).put("kind", kind).put("threadId", threadId)
                    .put("createdAt", System.currentTimeMillis()).put("sourceDeviceId", source)
                runCatching { applyFrame(frame, kind, threadId, payload, allowRecovery = false) }.onFailure { Log.w(LOG_TAG, "demo frame $kind failed", it) }
            }
            override fun thread(id: String): ThreadSummary? = _threads.value.firstOrNull { it.id == id }
            override fun addThread(thread: ThreadSummary) { _threads.value = sortThreadSummaries(_threads.value + thread) }
            override fun updateThread(id: String, change: (ThreadSummary) -> ThreadSummary) {
                _threads.update { threads -> sortThreadSummaries(threads.map { if (it.id == id) change(it) else it }) }
            }
            override fun showItems(threadId: String, items: List<HistoryItem>) {
                if (activeThreadId == threadId) {
                    _items.value = items
                    _historyLoadState.value = _historyLoadState.value.copy(threadId = threadId, loading = false, error = null)
                }
                reconcileDeliveredInstructions(threadId, items)
            }
            override fun heartbeat() {
                val now = System.currentTimeMillis()
                connectorHeartbeatAt = now
                _connectorSeenAt.value = DemoData.COMPUTERS.associate { it.id to now }
            }
        })
    }

    suspend fun recoverSessionOnStartup(): Boolean = withContext(Dispatchers.IO) {
        if (BuildConfig.DEMO) { startDemo(); return@withContext true }
        if (directMode()) {
            // A paired computer is found again on the LAN: open the cached
            // home screen and reconnect in the background, no new scan.
            if (crypto.directPcId() != null && crypto.directResume() != null && crypto.accountKey() != null) {
                connect()
                return@withContext true
            }
            _pairingLogin.value = PairingLoginState.Failed("上次直连已结束，请重新扫描电脑连接码")
            return@withContext false
        }
        repeat(4) { attempt ->
            if (configured()) {
                connect()
                return@withContext true
            }
            if (attempt < 3) delay(250)
        }
        false
    }

    fun legalAccepted(): Boolean = crypto.legalAccepted(LEGAL_VERSION)

    fun acceptLegal(diagnostics: Boolean, analytics: Boolean) {
        // A first consent on a fresh install queues the first-run guide.
        if (onboardingState() == null) displayPrefs.edit().putString(ONBOARDING_KEY, OnboardingState.Pending.stored).apply()
        crypto.saveLegalConsent(LEGAL_VERSION, diagnostics, analytics)
    }

    fun onboardingState(): OnboardingState? = OnboardingState.resolve(displayPrefs.getString(ONBOARDING_KEY, null),
        crypto.legalConsentedBefore() || context.getSharedPreferences("ui-preferences", Context.MODE_PRIVATE).contains("theme"))

    fun finishOnboarding() { displayPrefs.edit().putString(ONBOARDING_KEY, OnboardingState.Done.stored).apply() }

    fun restartOnboarding() { displayPrefs.edit().putString(ONBOARDING_KEY, OnboardingState.Pending.stored).apply() }

    suspend fun login(server: String, password: CharArray) = withContext(Dispatchers.IO) {
        val base = serverUrl(server)
        val challenge = post("$base/api/v1/auth/challenge", JSONObject(), null)
        val key = crypto.derive(password, CryptoStore.unb64(challenge.getString("salt")), challenge.getInt("iterations"))
        password.fill('\u0000')
        val body = JSONObject().put("challengeId", challenge.getString("challengeId"))
            .put("proof", crypto.proof(key, challenge.getString("challengeId"), challenge.getString("nonce")))
            .put("deviceId", crypto.deviceId()).put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("deviceType", "android")
        val result = post("$base/api/v1/auth/login", body, null)
        val accountKey = crypto.unwrapAccountKey(key, result.getJSONObject("keyEnvelope"))
        try {
            val transitionGeneration = accountCleanup.nextGeneration()
            disconnect(); resetSessionView()
            clearAccountLocalData(expectedGeneration = transitionGeneration)
            crypto.saveAccountKey(accountKey)
        } finally { accountKey.fill(0) }
        crypto.saveSession(base, result.getString("deviceId"), result.getString("accessToken"),
            result.getString("refreshToken"), result.getLong("expiresAt"))
        crypto.saveSequence(0L)
        reloadAccountScopedState()
        _sessionExpired.value = false
        connect()
    }

    suspend fun pairFromQr(payload: String) = withContext(Dispatchers.IO) {
        if (DirectQr.isDirect(payload.trim())) {
            pairDirect(payload.trim())
            return@withContext
        }
        val uri = Uri.parse(payload.trim())
        check(uri.scheme == "khlink" && uri.host == "pair" && uri.getQueryParameter("v") == "2") { "这不是有效的 khLink 配对二维码" }
        val server = uri.getQueryParameter("server")?.let(::normalizeBridgeServer) ?: error("二维码缺少服务器地址")
        check(isTrustedBridgeServer(server)) { "二维码里的服务器不受信任" }
        val id = uri.getQueryParameter("id") ?: error("二维码缺少配对编号")
        val secret = uri.getQueryParameter("secret") ?: error("二维码缺少配对密钥")
        // The desktop includes the server-issued deadline in v2 links. Use it
        // to keep polling aligned with the actual one-time credential instead
        // of ending at a client-side hard-coded 90 seconds.
        val pairingDeadline = uri.getQueryParameter("expiresAt")?.toLongOrNull()
            ?.takeIf { it > System.currentTimeMillis() }
            ?: (System.currentTimeMillis() + PAIRING_FALLBACK_TIMEOUT_MS)
        val deviceName = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
        _pairingLogin.value = PairingLoginState.Claiming(deviceName)
        post("$server/api/v2/pairing/claim", JSONObject()
            .put("id", id).put("secret", secret).put("deviceId", crypto.deviceId())
            .put("deviceName", deviceName).put("publicKey", crypto.devicePublicKey()), null)
        _pairingLogin.value = PairingLoginState.WaitingForDesktop(deviceName)
        while (System.currentTimeMillis() < pairingDeadline) {
            delay(900)
            val result = try {
                post("$server/api/v2/pairing/$id/poll", JSONObject().put("secret", secret), null)
            } catch (error: Exception) {
                if (!shouldRetryPairingPoll((error as? HttpStatusException)?.statusCode)) throw error
                Log.w(LOG_TAG, "pairing poll temporarily unavailable; retrying", error)
                continue
            }
            if (result.optString("status") != "confirmed") continue
            val session = result.getJSONObject("session")
            val accountKey = crypto.unwrapPairingEnvelope(id, result.getString("keyEnvelope"))
            try {
                val transitionGeneration = accountCleanup.nextGeneration()
                disconnect(); resetSessionView()
                clearAccountLocalData(expectedGeneration = transitionGeneration)
                crypto.saveAccountKey(accountKey)
            } finally { accountKey.fill(0) }
            crypto.saveV2Session(server, session.getString("accountId"), session.getString("deviceId"),
                session.getString("accessToken"), session.getString("refreshToken"), session.getLong("expiresAt"))
            reloadAccountScopedState()
            _sessionExpired.value = false
            val profile = result.optJSONObject("profile")
            _pairingLogin.value = PairingLoginState.Complete(profile?.optString("displayName").orEmpty().ifBlank { "khLink 用户" })
            connect()
            refreshAccount()
            return@withContext
        }
        error("配对二维码已过期，请在电脑端重新生成")
    }

    // ---- khsci.com account login (no QR) ----
    // The phone logs in with its khQuant account via OAuth 2.1 + PKCE. The relay
    // registers this phone's public key; the always-online connector then wraps
    // the account key to it (device-key v3), which we fetch and unwrap below.
    @Volatile private var pendingKhsciLogin: PendingKhsciLogin? = null
    private val khsciRedirectUri = "khlink://oauth/callback"

    // Step 1: ask the relay for a PKCE authorization URL to open in the browser.
    suspend fun beginKhsciLogin(server: String = crypto.server()): String = withContext(Dispatchers.IO) {
        val base = serverUrl(server)
        check(isTrustedBridgeServer(base)) { "这个服务器不受信任" }
        val verifier = pkceVerifier()
        val challenge = CryptoStore.b64Url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))
        val deviceName = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
        _pairingLogin.value = PairingLoginState.Claiming(deviceName)
        val result = post("$base/api/v2/session/oauth/authorization",
            JSONObject().put("codeChallenge", challenge).put("redirectUri", khsciRedirectUri), null)
        val login = PendingKhsciLogin(base, result.getString("state"), verifier, khsciRedirectUri, System.currentTimeMillis())
        pendingKhsciLogin = login
        runCatching { crypto.savePendingKhsciLogin(login) }
            .onFailure { Log.w(LOG_TAG, "unable to persist pending khsci login", it) }
        result.getString("authorizationUrl")
    }

    // Step 2: the khlink://oauth/callback deep link returns here with code+state.
    suspend fun completeKhsciLogin(code: String, state: String) = withContext(Dispatchers.IO) {
        val now = System.currentTimeMillis()
        val login = pendingKhsciLogin
            ?.takeIf { now - it.createdAt in -60_000L..PENDING_KHSCI_LOGIN_TTL_MS }
            ?: crypto.loadPendingKhsciLogin(now)
            ?: error("没有正在进行的登录，请重新开始")
        check(state == login.state) { "登录状态校验失败，请重试" }
        check(isTrustedBridgeServer(login.server)) { "这个服务器不受信任" }
        val deviceName = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
        _pairingLogin.value = PairingLoginState.WaitingForDesktop(deviceName)
        val body = JSONObject().put("state", state).put("code", code).put("codeVerifier", login.codeVerifier)
            .put("deviceId", crypto.deviceId()).put("deviceName", deviceName)
            .put("publicKey", crypto.devicePublicKey()).put("deviceType", "android")
        val result = post("${login.server}/api/v2/session/oauth/complete", body, null)
        val session = result.getJSONObject("session")
        val accountId = session.getString("accountId")
        val deviceId = session.getString("deviceId")
        // Wait for the connector to seal the account key to this phone.
        // Use the pending login's token without replacing the saved session:
        // an unsuccessful key handoff must not leave tokens with an old key.
        val deadline = System.currentTimeMillis() + KEY_WAIT_TIMEOUT_MS
        while (System.currentTimeMillis() < deadline) {
            val envelope = try {
                val request = Request.Builder().url("${login.server}/api/v2/session/key-envelope")
                    .header("Authorization", "Bearer ${session.getString("accessToken")}").build()
                client.newCall(request).execute().use(::parse)
            } catch (error: Exception) {
                if (!shouldRetryPairingPoll((error as? HttpStatusException)?.statusCode)) throw error
                delay(1500); continue
            }
            if (envelope.optBoolean("pending") || !envelope.has("keyEnvelope")) { delay(1500); continue }
            val accountKey = crypto.unwrapDeviceKeyEnvelope(accountId, deviceId, envelope.getString("keyEnvelope"))
            try {
                val transitionGeneration = accountCleanup.nextGeneration()
                disconnect(); resetSessionView()
                clearAccountLocalData(expectedGeneration = transitionGeneration)
                crypto.saveAccountKey(accountKey)
            } finally { accountKey.fill(0) }
            crypto.saveV2Session(login.server, accountId, deviceId, session.getString("accessToken"),
                session.getString("refreshToken"), session.getLong("expiresAt"))
            reloadAccountScopedState()
            pendingKhsciLogin = null
            crypto.clearPendingKhsciLogin()
            _sessionExpired.value = false
            val profile = result.optJSONObject("profile")
            _pairingLogin.value = PairingLoginState.Complete(profile?.optString("displayName").orEmpty().ifBlank { "khLink 用户" })
            connect()
            refreshAccount()
            return@withContext
        }
        error("电脑端连接器未在线，未能完成登录。请确认电脑上的 khLink 连接器正在运行后重试")
    }

    private fun pkceVerifier(): String {
        val bytes = ByteArray(48).also(java.security.SecureRandom()::nextBytes)
        return CryptoStore.b64Url(bytes)
    }

    fun pairingFailed(message: String) { _pairingLogin.value = PairingLoginState.Failed(message) }
    fun resetPairing() {
        pendingKhsciLogin = null
        crypto.clearPendingKhsciLogin()
        if (directPairing) {
            directPairing = false; directWelcome?.cancel(); directWelcome = null
            val previous = directPeer; directPeer = null; previous?.close()
        }
        _pairingLogin.value = PairingLoginState.Idle
    }

    private suspend fun pairDirect(payload: String) {
        val offer = DirectQr.decode(payload)
        disconnect()
        val key = CryptoStore.unb64(offer.getString("key"))
        val tunnel = offer.optString("tunnel").takeIf { validDirectTunnel(it) }
        // Not on the computer's network (mobile data, another Wi-Fi): WebRTC
        // cannot get through, so go straight to the cross-network tunnel.
        if (tunnel != null && !onComputerNetwork(offer)) { joinDirect(offer, key, resumed = false, via = DirectVia.Tunnel); return }
        try {
            joinDirect(offer, key, resumed = false)
        } catch (error: Exception) {
            if (tunnel == null || error is kotlinx.coroutines.CancellationException) throw error
            Log.i(LOG_TAG, "direct WebRTC failed, trying the tunnel: ${error.message}")
            joinDirect(offer, key, resumed = false, via = DirectVia.Tunnel)
        }
    }

    private enum class DirectVia { WebRtc, Tunnel, TunnelResume }

    /** Whether this phone shares a LAN with one of the computer's addresses in the QR. */
    private fun onComputerNetwork(offer: JSONObject): Boolean {
        val hosts = runCatching { DirectSignaling.endpoints(offer).map { it.host } }.getOrDefault(emptyList())
        return phoneLinks().any { (address, prefix) -> hosts.any { sameIpv4Network(it, address, prefix) } }
    }

    /** IPv4 addresses on Wi-Fi or Ethernet, never mobile data, with their prefix length. */
    private fun phoneLinks(): List<Pair<String, Int>> = runCatching {
        val cm = connectivity ?: return emptyList()
        cm.allNetworks.filter { network ->
            val caps = cm.getNetworkCapabilities(network) ?: return@filter false
            caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET)
        }.mapNotNull { cm.getLinkProperties(it) }.flatMap { it.linkAddresses }
            .filter { it.address is java.net.Inet4Address && !it.address.isLoopbackAddress }
            .map { (it.address.hostAddress ?: "") to it.prefixLength }
    }.getOrDefault(emptyList())

    /**
     * One handshake with a computer: WebRTC from a scanned QR or a LAN
     * reconnect, or the cross-network tunnel. Reconnects reuse the pairing
     * key and keep the cached view.
     */
    private suspend fun joinDirect(offer: JSONObject, key: ByteArray, resumed: Boolean, via: DirectVia = DirectVia.WebRtc) {
        directSky = null
        if (resumed) offer.put("key", CryptoStore.b64(key))
        directPairing = true
        val pcId = offer.getString("pcId"); val pcName = offer.optString("pcName", "电脑")
        val welcome = kotlinx.coroutines.CompletableDeferred<Unit>(); directWelcome = welcome
        val phoneId = crypto.deviceId(); val phoneName = "${Build.MANUFACTURER} ${Build.MODEL}".take(120)
        if (!resumed) _pairingLogin.value = PairingLoginState.DirectConnecting(pcName)
        var established = false
        val channelOpened = java.util.concurrent.atomic.AtomicBoolean(false)
        val answerAcknowledged = java.util.concurrent.atomic.AtomicBoolean(false)
        fun lanFailure() = when {
            channelOpened.get() -> DirectSignaling.NO_WELCOME
            answerAcknowledged.get() -> DirectSignaling.NO_CHANNEL
            else -> DirectSignaling.NO_ACK
        }
        val onReceive = fun(raw: String) {
            if (welcome.isCancelled || directWelcome !== welcome) return
            runCatching {
                val frame = JSONObject(raw)
                val kind = frame.optString("kind")
                if (!established) {
                    check(kind == "direct.welcome") { "直连握手顺序错误" }
                    val value = crypto.decryptWithKey(key, kind, null, frame.getString("id"), frame.getString("nonce"), frame.getString("ciphertext"))
                    check(value.getString("pcId") == pcId) { "电脑身份与连接码不匹配" }
                    directSky = value.optString("skyNonce").takeIf { it.isNotBlank() }?.let {
                        DirectSkydive(it, value.opt("skyCancelOpening") == true)
                    }
                    if (!resumed) {
                        val transitionGeneration = accountCleanup.nextGeneration()
                        resetSessionView()
                        runBlocking(Dispatchers.IO) { clearAccountLocalData(expectedGeneration = transitionGeneration) }
                        crypto.saveDirectSession(pcId, pcName, key)
                        reloadAccountScopedState()
                        lastSequence = 0L
                        _threads.value = emptyList(); _account.value = null; _items.value = emptyList(); threadsCursor = null; itemsCursors.clear()
                    }
                    _selectedConnectorId.value = pcId
                    // Remember where this computer listens (LAN port, cross-network
                    // tunnel), so a restart or an app kill needs no new scan.
                    val port = value.optJSONObject("resume")?.optInt("port")?.takeIf { it in 1024..65535 }
                    val hosts = if (offer.has("signaling")) runCatching { DirectSignaling.endpoints(offer).map { it.host } }.getOrDefault(emptyList()) else emptyList()
                    crypto.saveDirectResume(hosts, port, value.optString("tunnel").takeIf { validDirectTunnel(it) })
                    directResumeAttempt = 0
                    accountSuggestionShown = false; _suggestAccountLogin.value = false
                    relayConnected = true; reconnect = false; established = true
                    directPairing = false; _message.value = null
                    connectorHeartbeatAt = System.currentTimeMillis(); connectorConnectedAt = connectorHeartbeatAt
                    _sessionExpired.value = false
                    if (!resumed) _pairingLogin.value = PairingLoginState.Complete(pcName)
                    _connection.value = ConnectionState.Online
                    _statusText.value = if (via == DirectVia.WebRtc) "已直连电脑" else "已跨网络直连电脑"
                    startConnectorWatchdog()
                    directHeartbeat?.cancel()
                    directHeartbeat = scope.launch {
                        // An Agent can briefly go offline while the peer transport stays open.
                        while (directPeer != null && directMode()) {
                            runCatching { sendFrame("direct.ping", null, JSONObject().put("sentAt", System.currentTimeMillis())) }
                                .onFailure { directFailed("直连心跳发送失败") }
                            delay(5_000)
                        }
                    }
                    scope.launch { runCatching { refreshAccount(); refreshThreads(full = true); command("followup.list") } }
                    welcome.complete(Unit)
                } else if (kind == "direct.response") {
                    val value = crypto.decrypt(kind, null, frame.getString("id"), frame.getString("nonce"), frame.getString("ciphertext"))
                    completeDirectReply(directReads, value, frame, "直连读取失败", crypto::decryptBlob)
                } else if (kind != "direct.pong") handleFrameSafely(raw, "direct")
            }.onFailure { error -> welcome.completeExceptionally(error); directFailed(error.message ?: "直连数据验证失败") }
        }
        val onOpened = fun() {
            if (welcome.isCancelled || directWelcome !== welcome) return
            channelOpened.set(true)
            val id = UUID.randomUUID().toString()
            val raw = if (via == DirectVia.TunnelResume) {
                // A paired phone asks again on the tunnel, sealed with the pairing key.
                val encrypted = crypto.encryptWithKey(key, "direct.resume", null, id,
                    JSONObject().put("pcId", pcId).put("deviceId", phoneId).put("sentAt", System.currentTimeMillis()))
                JSONObject().put("v", 1).put("kind", "direct.resume").put("id", id).put("deviceId", phoneId)
                    .put("nonce", encrypted.first).put("ciphertext", encrypted.second).toString()
            } else {
                val encrypted = crypto.encryptWithKey(key, "direct.hello", null, id,
                    JSONObject().put("id", offer.getString("id")).put("deviceId", phoneId).put("name", phoneName))
                JSONObject().put("id", id).put("kind", "direct.hello").put("nonce", encrypted.first).put("ciphertext", encrypted.second).toString()
            }
            directPeer?.send(raw)
        }
        val onFailed = fun(reason: String) {
            if (!welcome.isCancelled && directWelcome === welcome) {
                val detail = if (!established && via == DirectVia.WebRtc && reason in setOf(DirectPeer.ICE_FAILED, DirectPeer.CHANNEL_CLOSED)) lanFailure() else reason
                welcome.completeExceptionally(IllegalStateException(detail))
                directFailed(detail)
            }
        }
        val peer: DirectTransport = if (via == DirectVia.WebRtc) DirectPeer(context, onReceive, onOpened, onFailed) else {
            val target = if (via == DirectVia.TunnelResume) "resume" else offer.getString("id")
            DirectTunnelPeer(client, directTunnelUrl(offer.getString("tunnel"), target), onReceive, onOpened, onFailed)
        }
        directPeer = peer
        try {
            if (peer is DirectPeer) {
                val sdp = peer.answer(offer)
                try {
                    DirectSignaling.submit(offer, DirectQr.answer(offer, phoneId, phoneName, sdp), crypto) { directPeer !== peer || welcome.isCancelled }
                    answerAcknowledged.set(true)
                } catch (error: java.net.SocketTimeoutException) {
                    if (welcome.isCompleted) welcome.await()
                    else if (!channelOpened.get()) throw error
                } catch (error: Exception) { if (!established) throw error }
            } else (peer as DirectTunnelPeer).connect()
            kotlinx.coroutines.withTimeout(if (via == DirectVia.WebRtc) 20_000 else 30_000) { welcome.await() }
        } catch (error: Exception) {
            if (directPeer === peer) { directPairing = false; directPeer = null }
            welcome.cancel(); peer.close()
            if (error is kotlinx.coroutines.TimeoutCancellationException) throw IllegalStateException(
                if (via == DirectVia.WebRtc) lanFailure() else "跨网络直连超时，请稍后重试或换用账户连接", error)
            throw error
        }
    }

    @Volatile private var directResumeJob: kotlinx.coroutines.Job? = null
    @Volatile private var directResumeAttempt = 0

    /** Phone and computer were paired before: find the computer on the LAN and reconnect without a scan. */
    private fun startDirectResume(delayMs: Long = 0L): Boolean {
        if (!directMode() || directPeer != null || directPairing) return directResumeJob?.isActive == true
        val pcId = crypto.directPcId() ?: return false
        if (crypto.directResume() == null) return false
        val key = crypto.accountKey() ?: return false
        if (directResumeJob?.isActive == true) return true
        directResumeJob = scope.launch {
            delay(delayMs)
            while (directMode() && directPeer == null && !directPairing) {
                _connection.value = ConnectionState.Connecting
                _statusText.value = if (phoneHasNetwork()) "正在重新直连电脑" else "手机没有网络，联网后自动重连"
                // A welcome may have updated where the computer listens.
                val info = crypto.directResume() ?: break
                val failure = runCatching {
                    // On Wi-Fi the computer is usually on the same LAN; on mobile data it never is.
                    val lan = if (info.port in 1024..65535 && phoneLinks().isNotEmpty()) runCatching {
                        val offer = DirectSignaling.resume(pcId, crypto.deviceId(), key, directResumeTargets(info.hosts, info.port, lanBroadcasts()), crypto)
                        joinDirect(offer, key, resumed = true)
                    } else Result.failure(IllegalStateException("不在电脑所在的局域网"))
                    lan.exceptionOrNull()?.let { error ->
                        if (error is kotlinx.coroutines.CancellationException) throw error
                        val tunnel = info.tunnel ?: throw error
                        joinDirect(JSONObject().put("pcId", pcId).put("pcName", crypto.directPcName() ?: "电脑").put("tunnel", tunnel),
                            key, resumed = true, via = DirectVia.TunnelResume)
                    }
                }.exceptionOrNull() ?: return@launch
                if (failure is kotlinx.coroutines.CancellationException) throw failure
                directResumeAttempt++
                Log.i(LOG_TAG, "direct resume attempt $directResumeAttempt failed: ${failure.message}")
                if (shouldSuggestAccountLogin(directResumeAttempt, phoneHasNetwork(), accountSuggestionShown, BuildConfig.ACCOUNT_LOGIN)) {
                    accountSuggestionShown = true; _suggestAccountLogin.value = true
                }
                _connection.value = ConnectionState.Offline
                _statusText.value = if (directResumeAttempt >= 3) "直连电脑暂时连不上，自动重试中；电脑重启过请重新扫码" else "电脑离线，正在重试直连"
                delay(listOf(2_000L, 4_000L, 8_000L, 15_000L, 30_000L)[(directResumeAttempt - 1).coerceIn(0, 4)])
            }
        }
        return true
    }

    private fun lanBroadcasts(): List<String> = runCatching {
        val cm = connectivity ?: return emptyList()
        cm.allNetworks.mapNotNull { cm.getLinkProperties(it) }.flatMap { it.linkAddresses }
            .filter { it.address is java.net.Inet4Address && !it.address.isLoopbackAddress }
            .mapNotNull { ipv4Broadcast(it.address.hostAddress ?: "", it.prefixLength) }.distinct()
    }.getOrDefault(emptyList())

    private fun directFailed(reason: String) {
        directPairing = false
        directHeartbeat?.cancel(); directHeartbeat = null
        relayConnected = false; reconnect = false; connectorWatchdogJob?.cancel()
        _connection.value = ConnectionState.Offline; _statusText.value = "直连已断开，重新扫码连接"
        _message.value = reason
        directReads.values.forEach { it.completeExceptionally(IllegalStateException(reason)) }; directReads.clear()
        val previous = directPeer; directPeer = null
        scope.launch { previous?.close() }
        // A paired computer is retried on the LAN instead of asking for a new scan.
        if (startDirectResume(1_000L)) _message.value = null
    }

    suspend fun restoreServerConnection(): Boolean = withContext(Dispatchers.IO) {
        disconnect()
        val transitionGeneration = accountCleanup.nextGeneration()
        if (!crypto.restoreCloudSession()) return@withContext false
        resetSessionView()
        clearAccountLocalData(expectedGeneration = transitionGeneration)
        reloadAccountScopedState()
        _message.value = null; _sessionExpired.value = false
        _pairingLogin.value = PairingLoginState.Idle
        lastSequence = crypto.sequence()
        _threads.value = emptyList(); _items.value = emptyList(); _account.value = null; threadsCursor = null; itemsCursors.clear()
        _selectedConnectorId.value = crypto.selectedConnectorId()
        connect(); true
    }

    fun connect() {
        if (BuildConfig.DEMO) return
        if (directPairing) return
        if (directMode()) { if (directPeer == null && !startDirectResume()) directFailed("请重新扫描电脑连接码"); return }
        if (!configured() || relayConnected || socket != null) return
        if (!phoneHasNetwork()) {
            reconnect = true
            reconnectJob?.cancel(); reconnectJob = null
            offlineTimerJob?.cancel(); offlineTimerJob = null
            _connection.value = ConnectionState.Offline
            _statusText.value = offlineText()
            if (connectivity == null || networkCallbackFailed) scheduleReconnect(OFFLINE_NO_CALLBACK_RETRY_MS)
            return
        }
        if (!connectInFlight.compareAndSet(false, true)) { reconnect = true; return }
        val sessionTicket = sessionSnapshotGuard.capture()
        reconnect = true
        if (_connection.value != ConnectionState.Offline || reconnectAttempt == 0) {
            _connection.value = ConnectionState.Connecting
            _statusText.value = "正在连接"
        }
        scope.launch {
            try {
                val token = token()
                if (!sessionSnapshotGuard.isCurrent(sessionTicket)) return@launch
                val wsPath = if (usingV2()) "/bridge/v2/ws" else "/bridge/ws"
                val request = Request.Builder().url(serverUrl().replaceFirst("https://", "wss://").replaceFirst("http://", "ws://") + wsPath)
                    .header("Authorization", "Bearer $token").build()
                val startedAt = System.currentTimeMillis()
                sessionSnapshotGuard.publish(sessionTicket) {
                    socketStartedAt = startedAt
                    socket = client.newWebSocket(request, Listener(token))
                    startConnectWatchdog(startedAt)
                }
            } catch (error: Exception) {
                sessionSnapshotGuard.publish(sessionTicket) {
                    socket = null
                    socketStartedAt = 0L
                    onOffline(error.message ?: "连接失败")
                }
            }
            finally {
                connectInFlight.set(false)
                if (!sessionSnapshotGuard.isCurrent(sessionTicket) && reconnect && configured() && socket == null) scheduleReconnect(0L)
            }
        }
    }

    /** Called when the app returns to the foreground or the sticky service is restarted. */
    fun resumeConnection() {
        if (BuildConfig.DEMO) return
        if (directPairing) return
        if (directMode()) { if (directPeer == null && !startDirectResume()) directFailed("请重新扫描电脑连接码"); return }
        if (!configured()) return
        reconnect = true
        val now = System.currentTimeMillis()
        val resumedFromBackground = activityBackgrounded
        activityBackgrounded = false
        if (resumedFromBackground) {
            val heartbeatAt = connectorHeartbeatAt.takeIf { it > 0L } ?: connectorConnectedAt
            val heartbeatAge = if (heartbeatAt > 0L) now - heartbeatAt else Long.MAX_VALUE
            // The foreground service keeps the WebSocket and one-second connector
            // heartbeat alive while the Activity is backgrounded. Reusing a fresh
            // transport makes a normal app switch return immediately. ColorOS can
            // still invalidate the socket without notifying OkHttp; in that case
            // the short grace window below detects the stale heartbeat and replaces
            // the transport without waiting for the 12-second watchdog.
            if (relayConnected && socket != null && heartbeatAge < RESUME_HEARTBEAT_GRACE_MS) {
                return
            }
            // The activity can resume while OkHttp is still completing the
            // existing handshake. Do not cancel that socket and start another
            // one; repeated ON_START callbacks otherwise create a handshake
            // timeout loop and leave the phone in "正在连接" for a long time.
            if (!relayConnected && socket != null && socketStartedAt > 0L && now - socketStartedAt < CONNECT_ATTEMPT_TIMEOUT_MS) {
                return
            }
            if (relayConnected || socket != null) {
                restartTransport("从后台返回，刷新连接通道")
            } else {
                reconnectAttempt = 0
                scheduleReconnect(0L)
            }
            return
        }
        val heartbeatAt = connectorHeartbeatAt.takeIf { it > 0L } ?: connectorConnectedAt
        val heartbeatAge = if (heartbeatAt > 0L) now - heartbeatAt else Long.MAX_VALUE
        // ON_START is also delivered after opening a task. Never tear down a
        // live or still-handshaking socket merely because the UI resumed.
        if (relayConnected && socket != null && heartbeatAge < CONNECTOR_HEARTBEAT_TIMEOUT_MS) {
            return
        }
        if (socket != null && !relayConnected && socketStartedAt > 0L && now - socketStartedAt < CONNECT_ATTEMPT_TIMEOUT_MS) return
        if (relayConnected && socket != null) {
            // A stale presence must not leave the old socket in place. connect()
            // deliberately refuses to create a second socket while this field is
            // non-null, so merely changing the UI to Offline would permanently
            // strand the session after a short radio/network pause.
            restartTransport("电脑连接器心跳超时")
            return
        }
        if (socket != null) restartTransport("连接通道已失效")
        reconnectAttempt = 0
        scheduleReconnect(0L)
    }

    // A retry can be lost when connectivity changes while token renewal or
    // pairing is still in flight. Repair an orphaned transport independently
    // of Activity.onStart, without polling a healthy connection or logging in.
    internal fun recoverBackgroundConnection() {
        if (BuildConfig.DEMO || appVisible || directPairing || !phoneHasNetwork() || !configured()) return
        if (directMode()) {
            if (directPeer == null && directResumeJob?.isActive != true) startDirectResume()
        } else if (reconnect && !relayConnected && socket == null && !connectInFlight.get() && reconnectJob?.isActive != true) {
            connect()
        }
    }

    fun noteAppBackgrounded() {
        activityBackgrounded = true
    }

    fun disconnect() {
        agentSnapshots.clear()
        _agentOpenStates.value = emptyMap()
        _agentOpenStatesByConnector.value = emptyMap(); _agentInstalledByConnector.value = emptyMap()
        directPairing = false
        directResumeJob?.cancel(); directResumeJob = null; directResumeAttempt = 0
        directHeartbeat?.cancel(); directHeartbeat = null
        directWelcome?.cancel(); directWelcome = null
        directPeer?.close(); directPeer = null
        directReads.values.forEach { it.cancel() }; directReads.clear()
        reconnect = false
        reconnectAttempt = 0
        reconnectJob?.cancel(); reconnectJob = null
        connectWatchdogJob?.cancel(); connectWatchdogJob = null
        offlineTimerJob?.cancel(); offlineTimerJob = null
        socketStartedAt = 0L
        relayConnected = false
        connectorWatchdogJob?.cancel()
        socket?.close(1000, "user")
        socket = null
        _connection.value = ConnectionState.Offline
    }

    fun clearMessage() { _message.value = null }
    fun showMessage(value: String) { _message.value = value }
    fun showToast(value: String) { _toast.value = AppToast(System.nanoTime(), value) }
    fun clearToast(id: Long) { if (_toast.value?.id == id) _toast.value = null }
    fun dismissUpdate() { _updateAvailable.value = null }
    /** Silence automatic prompts for this run; manual checks can still show this version. */
    fun postponeUpdate() {
        _updateAvailable.value?.let { postponedUpdates += it.versionCode; stopBackgroundDownload(it.versionCode) }
        _updateAvailable.value = null
    }
    /** Persistently silence automatic prompts for this version, without blocking manual checks. */
    fun skipUpdate() {
        _updateAvailable.value?.let { crypto.saveSkippedUpdateVersion(it.versionCode); stopBackgroundDownload(it.versionCode) }
        _updateAvailable.value = null
    }

    // Versions whose download the user cancelled: not downloaded again in the
    // background during this run.
    private val cancelledBackgroundVersions = java.util.Collections.synchronizedSet(mutableSetOf<Int>())

    /** The user said no to this version: stop its background download, if one runs. */
    private fun stopBackgroundDownload(versionCode: Int) {
        cancelledBackgroundVersions += versionCode
        val call = synchronized(updateDownloadLock) {
            if (quietDownloadGeneration != updateDownloadGeneration || (backgroundDownloadUpdate?.versionCode ?: -1) > versionCode) return
            updateDownloadGeneration++
            quietDownloadGeneration = -1L
            updateDownloadCall.also { updateDownloadCall = null }
        }
        call?.cancel()
    }
    fun resetUpdateDownload() {
        _updateAvailable.value?.let { cancelledBackgroundVersions += it.versionCode }
        val call = synchronized(updateDownloadLock) {
            updateDownloadGeneration++
            val previous = updateDownloadCall
            updateDownloadCall = null
            downloadedUpdate?.delete()
            downloadedUpdate = null
            _updateDownload.value = UpdateDownloadState.Idle
            File(context.cacheDir, "updates").listFiles()?.filter { it.name.endsWith(".part") }?.forEach(File::delete)
            previous
        }
        call?.cancel()
    }

    // A background download (后台下载更新) shows nothing until its package is
    // ready: progress, failure and cancellation stay out of the update dialog,
    // which would otherwise turn into an undismissable "downloading" modal.
    private var quietDownloadGeneration = -1L
    private var backgroundDownloadUpdate: UpdateInfo? = null
    private val backgroundUpdateMutex = Mutex()
    private fun publishUpdateDownload(generation: Long, state: UpdateDownloadState): Boolean = synchronized(updateDownloadLock) {
        if (generation != updateDownloadGeneration) false
        else { if (generation != quietDownloadGeneration || state is UpdateDownloadState.Ready) _updateDownload.value = state; true }
    }

    /**
     * A download ended without a package: a shown one says so; a quiet one says
     * nothing, and stops counting as running under the same lock, so a tap on
     * download in between never joins a download that has already ended.
     */
    private fun endUpdateDownload(generation: Long, state: UpdateDownloadState) = synchronized(updateDownloadLock) {
        if (generation != updateDownloadGeneration) return@synchronized
        if (quietDownloadGeneration == generation) quietDownloadGeneration = -1L
        else _updateDownload.value = state
    }

    // A failed background download is not retried for an hour: every attempt
    // starts from zero, and it may be on mobile data.
    private val backgroundFailedAt = java.util.concurrent.ConcurrentHashMap<Int, Long>()

    /** The package of [update] is downloaded, checked and ready to install. */
    fun updateReadyFor(update: UpdateInfo): Boolean = synchronized(updateDownloadLock) {
        (_updateDownload.value as? UpdateDownloadState.Ready)?.update?.samePackageAs(update) == true && downloadedUpdate?.isFile == true
    }

    /**
     * A background download of this version is running: show it from here on
     * (the user tapped download) instead of starting again from zero.
     */
    fun promoteBackgroundDownload(update: UpdateInfo): Boolean = synchronized(updateDownloadLock) {
        if (quietDownloadGeneration != updateDownloadGeneration || backgroundDownloadUpdate?.samePackageAs(update) != true) return@synchronized false
        quietDownloadGeneration = -1L
        _updateDownload.value = UpdateDownloadState.Downloading(0, 0, "", connecting = true)
        true
    }

    /**
     * 后台下载更新: download [update] quietly when the setting is on and the
     * user is not downloading it themselves. True
     * when its package is ready to install.
     */
    suspend fun prepareUpdateInBackground(update: UpdateInfo): Boolean {
        if (updateReadyFor(update)) {
            if (shouldOfferUpdate(update.versionCode, BuildConfig.VERSION_CODE, crypto.skippedUpdateVersion(), postponedUpdates, manual = false)) {
                _updateAvailable.value = update
            }
            return true
        }
        if (!_autoDownloadUpdates.value || update.versionCode in cancelledBackgroundVersions) return false
        if (System.currentTimeMillis() - (backgroundFailedAt[update.versionCode] ?: 0L) < 60 * 60_000L) return false
        if (_updateDownload.value is UpdateDownloadState.Downloading) return false
        return backgroundUpdateMutex.withLock {
            if (updateReadyFor(update)) {
                if (shouldOfferUpdate(update.versionCode, BuildConfig.VERSION_CODE, crypto.skippedUpdateVersion(), postponedUpdates, manual = false)) {
                    _updateAvailable.value = update
                }
                return@withLock true
            }
            if (!_autoDownloadUpdates.value || update.versionCode in cancelledBackgroundVersions) return@withLock false
            if (System.currentTimeMillis() - (backgroundFailedAt[update.versionCode] ?: 0L) < 60 * 60_000L) return@withLock false
            if (_updateDownload.value is UpdateDownloadState.Downloading) return@withLock false
            try {
                downloadUpdate(update, quiet = true)
                val ready = updateReadyFor(update)
                if (ready && shouldOfferUpdate(update.versionCode, BuildConfig.VERSION_CODE, crypto.skippedUpdateVersion(), postponedUpdates, manual = false)) {
                    _updateAvailable.value = update
                }
                ready
            } catch (cancelled: CancellationException) {
                // The service stopping is a real cancellation; a newer download
                // replacing this one is not.
                currentCoroutineContext().ensureActive()
                false
            } catch (error: Exception) {
                Log.w(LOG_TAG, "background update download failed: ${error.message}")
                false
            }
        }
    }

    /** Keeps only the package that may still be installed, and downloads still being written. */
    private fun pruneUpdateFiles(keep: UpdateInfo?) = synchronized(updateDownloadLock) {
        // A download (shown or quiet) is still writing or renaming its file.
        if (_updateDownload.value is UpdateDownloadState.Downloading || quietDownloadGeneration == updateDownloadGeneration) return@synchronized
        val keepName = keep?.let { "fengzhu-codex-${it.versionCode}.apk" }
        val now = System.currentTimeMillis()
        File(context.cacheDir, "updates").listFiles()?.forEach { file ->
            val stale = if (file.name.endsWith(".part")) now - file.lastModified() > 30 * 60_000L else file.name != keepName
            if (stale && file != downloadedUpdate) file.delete()
        }
    }
    internal suspend fun preloadHistoryPreviews(keys: List<HistoryPreviewKey>, ticket: Long = sessionSnapshotGuard.capture()) = withContext(Dispatchers.IO) {
        for (key in keys.distinct().take(HISTORY_PREVIEW_THREADS)) launch {
            if (!sessionSnapshotGuard.isCurrent(ticket) || _threads.value.none { it.id == key.threadId && it.historyPreviewKey(_selectedConnectorId.value) == key }) return@launch
            try {
                database.cache().observeLatestItems(key.threadId, HISTORY_PREVIEW_ROWS, HISTORY_CACHE_ITEM_MAX_CHARS)
                    .distinctUntilChanged().collect { rows ->
                        val items = decodeCachedHistory(key.threadId, rows)
                        if (!sessionSnapshotGuard.publish(ticket) { historyPreviews.put(key, items) }) return@collect
                        if (rows.isEmpty() && _connection.value == ConnectionState.Online && connectivity?.isActiveNetworkMetered == false &&
                            historyPreviews.reserveMissing(key.threadId, android.os.SystemClock.elapsedRealtime())) {
                            try {
                                prefetchThread(key.threadId, ticket, onlyWhenEmpty = true)
                            } catch (cancelled: CancellationException) {
                                throw cancelled
                            } catch (error: Exception) {
                                Log.d(LOG_TAG, "Visible conversation prefetch unavailable", error)
                            }
                        }
                    }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Log.w(LOG_TAG, "Unable to prepare local history preview", error)
            } finally {
                sessionSnapshotGuard.publish(ticket) { historyPreviews.remove(key) }
            }
        }
    }

    fun watchThread(threadId: String?) = synchronized(historyScreenLock) {
        historyLoadGeneration++
        val previousThread = activeThreadId
        activeThreadId = threadId
        if (threadId != null && previousThread != threadId) {
            synchronized(historyRefreshLock) {
                historyRefreshGeneration++
                historyRefreshPending.set(false)
                historyRefreshJob?.cancel()
                historyRefreshJob = null
            }
            val key = _threads.value.firstOrNull { it.id == threadId }?.historyPreviewKey(_selectedConnectorId.value)
            val preview = key?.let(historyPreviews::get).orEmpty()
            _items.value = preview
            _historyLoadState.value = HistoryLoadState(threadId = threadId, loading = true,
                loadedCount = preview.size, loadedPages = if (preview.isEmpty()) 0 else 1)
            Log.d(LOG_TAG, "history open thread=$threadId previewRows=${preview.size}")
        }
        if (threadId == null) {
            synchronized(historyRefreshLock) {
                historyRefreshGeneration++
                historyRefreshPending.set(false)
                historyRefreshJob?.cancel()
                historyRefreshJob = null
            }
        }
    }

    fun markThreadRead(threadId: String) {
        if (threadId.isBlank()) return
        val thread = _threads.value.firstOrNull { it.id == threadId }
        pendingTurnEnds.remove(threadId)?.second?.cancel()
        clearReadTerminalNotice(context, threadId, thread?.title, thread?.let { agentName(it.backend) })
        val readAt = maxOf(
            thread?.updatedAt ?: System.currentTimeMillis(),
            liveStatusUpdatedAt[threadId] ?: 0L,
            _completionTimes.value[threadId] ?: 0L,
        )
        crypto.markThreadRead(threadId, readAt)
        if (thread == null) return
        _threads.update { threads -> sortThreadSummaries(threads.map { item ->
            if (item.id == threadId) item.copy(unread = false, phoneReadAt = maxOf(item.phoneReadAt, readAt)) else item
        }) }
    }

    fun markActiveThreadRead() {
        activeThreadId?.let(::markThreadRead)
    }

    fun markAllThreadsRead() {
        _threads.value.forEach { clearReadTerminalNotice(context, it.id, it.title, agentName(it.backend)) }
        val readAt = maxOf(System.currentTimeMillis(), _threads.value.maxOfOrNull { it.updatedAt } ?: 0)
        crypto.markAllThreadsRead(readAt)
        _threads.update { threads -> withAllThreadsRead(threads, readAt) }
    }

    suspend fun checkForUpdate(manual: Boolean = false): UpdateInfo? = withContext(Dispatchers.IO) {
        // The demo build never offers an update: it would cover recordings.
        if (BuildConfig.DEMO) return@withContext null
        // A build without an update key (open source) has no update channel.
        if (BuildConfig.UPDATE_PUBLIC_KEY.isBlank()) {
            check(!manual) { "这个版本没有配置更新渠道" }
            return@withContext null
        }
        val relay = (if (directMode()) DEFAULT_BRIDGE_SERVER else serverUrl()) + "/downloads"
        // Ask the mirrors (GitHub, jsDelivr) and the relay at once; a mirror that
        // lags behind loses. Once the relay has answered, a slow or blocked
        // mirror (often the case in mainland China) gets only a short grace.
        val pending = updateManifestSources(BuildConfig.UPDATE_MIRRORS, relay).map { base ->
            base to scope.async(Dispatchers.IO) { runCatching { fetchVerifiedManifest(base) } }
        }
        val (relayBase, relayJob) = pending.last()
        val relayResult = relayJob.await()
        val results = pending.dropLast(1).map { (base, job) ->
            base to (withTimeoutOrNull(if (relayResult.isSuccess) 2_500L else 16_000L) { job.await() }
                ?: Result.failure(IllegalStateException("超时")))
        } + (relayBase to relayResult)
        results.forEach { (base, result) -> result.exceptionOrNull()?.let { Log.w(LOG_TAG, "update manifest from $base: ${it.message}") } }
        val manifest = newestAndroidManifest(results.mapNotNull { it.second.getOrNull() })
            ?: throw (results.lastOrNull()?.second?.exceptionOrNull() ?: IllegalStateException("更新清单读取失败"))
        val android = manifest.getJSONObject("android")
        val urls = updateDownloadUrls(android, ::rehomeBridgeUrl)
        check(urls.isNotEmpty()) { "更新清单里没有下载地址" }
        val latestNotes = updateNotes(android.optString("notes"))
        val history = android.optJSONArray("history")?.let { list ->
            (0 until list.length()).mapNotNull { index -> list.optJSONObject(index)?.let { it.optString("version") to it.optString("notes") } }
        }.orEmpty()
        val update = UpdateInfo(android.getString("versionName"), android.getInt("versionCode"), urls.first(), android.getString("sha256"),
            latestNotes, urls, updateNoteGroups(android.getString("versionName"), latestNotes, history, BuildConfig.VERSION_NAME))
        val skipped = crypto.skippedUpdateVersion()
        val offered = update.takeIf {
            shouldOfferUpdate(it.versionCode, BuildConfig.VERSION_CODE, skipped, postponedUpdates, manual)
        }
        // A suppressed background check must not close a prompt opened by a
        // manual check, or report that visible prompt as a new automatic alert.
        // A lagging mirror's older manifest, while a newer package is already
        // downloaded: keep that package and its prompt, and change nothing.
        if (offered != null) {
            synchronized(updateDownloadLock) {
                val ready = _updateDownload.value as? UpdateDownloadState.Ready
                if (ready != null) {
                    if (ready.update.versionCode > offered.versionCode) return@withContext null
                    if (!ready.update.samePackageAs(offered) || downloadedUpdate?.isFile != true) {
                        downloadedUpdate?.delete()
                        downloadedUpdate = null
                        _updateDownload.value = UpdateDownloadState.Idle
                    }
                }
            }
            if (!updateReadyFor(offered)) restoreDownloadedUpdate(offered)
            if (shouldPromptUpdateImmediately(_autoDownloadUpdates.value, manual, updateReadyFor(offered))) {
                _updateAvailable.value = offered
            } else if (_updateDownload.value !is UpdateDownloadState.Downloading &&
                _updateAvailable.value?.let { it.versionCode < offered.versionCode } == true
            ) {
                // The older ready package was just replaced by a newer version downloading quietly;
                // do not leave the stale version's dialog open in Idle/download state.
                _updateAvailable.value = null
            }
        }
        // Installed, skipped or replaced packages do not stay in the cache.
        pruneUpdateFiles(offered ?: _updateAvailable.value)
        offered
    }

    private fun fetchVerifiedManifest(base: String): JSONObject {
        val manifestBytes = updateCheckClient.newCall(Request.Builder().url("$base/update-manifest.json").build()).execute().use {
            check(it.isSuccessful) { "更新清单读取失败: ${it.code}" }
            it.body?.bytes() ?: error("更新清单为空")
        }
        val signature = updateCheckClient.newCall(Request.Builder().url("$base/update-manifest.sig").build()).execute().use {
            check(it.isSuccessful) { "更新签名读取失败: ${it.code}" }
            it.body?.bytes() ?: error("更新签名为空")
        }
        check(crypto.verifyUpdateSignature(manifestBytes, signature)) { "更新签名验证失败" }
        return JSONObject(String(manifestBytes, Charsets.UTF_8))
    }

    suspend fun downloadUpdate(update: UpdateInfo, quiet: Boolean = false) = withContext(Dispatchers.IO) {
        val directory = File(context.cacheDir, "updates").apply { mkdirs() }
        // Each run owns its partial file: a cancelled run cannot remove a new retry.
        val name = "fengzhu-codex-${update.versionCode}.apk"
        val temporary = File(directory, "$name.${UUID.randomUUID()}.part")
        val target = File(directory, name)
        val (generation, previousCall) = synchronized(updateDownloadLock) {
            // A delayed check must not evict a newer package or join a different build.
            val ready = _updateDownload.value as? UpdateDownloadState.Ready
            if (ready != null && ready.update.versionCode > update.versionCode) throw CancellationException("已下载更高版本")
            // The user's own download (shown) is never replaced by a background one.
            if (quiet && _updateDownload.value is UpdateDownloadState.Downloading) throw CancellationException("用户正在下载")
            updateDownloadGeneration++
            quietDownloadGeneration = if (quiet) updateDownloadGeneration else -1L
            backgroundDownloadUpdate = if (quiet) update else null
            val previous = updateDownloadGeneration to updateDownloadCall
            updateDownloadCall = null
            downloadedUpdate?.delete()
            downloadedUpdate = null
            // The package it replaces is gone: the dialog must not offer it.
            if (quiet && _updateDownload.value !is UpdateDownloadState.Downloading) _updateDownload.value = UpdateDownloadState.Idle
            previous
        }
        previousCall?.cancel()
        val maxAttempts = 5
        try {
            var lastError: Exception? = null
            val sources = update.urls.ifEmpty { listOf(update.url) }
            for (attempt in 1..maxAttempts) {
                currentCoroutineContext().ensureActive()
                // Take turns between the sources (GitHub, then the relay). The
                // same bytes sit at each, so a partial file resumes across them.
                val url = sources[(attempt - 1) % sources.size]
                if (!publishUpdateDownload(generation, UpdateDownloadState.Downloading(
                    temporary.length(), 0, updateDownloadChannel(url), connecting = true,
                ))) throw CancellationException("下载已取消")
                try {
                    downloadUpdateAttempt(url, temporary, generation, update.sha256)
                    lastError = null
                    break
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    currentCoroutineContext().ensureActive()
                    // Keep the partial file so the next attempt resumes from where the
                    // stream dropped instead of restarting the whole 7 MB transfer.
                    lastError = error
                    Log.w(LOG_TAG, "update download attempt $attempt/$maxAttempts from ${updateDownloadChannel(url)} failed at ${temporary.length()} bytes: ${error.javaClass.simpleName}")
                    // Moving on to another source needs no back-off.
                    if (attempt < maxAttempts && sources.size == 1) delay(2000L * attempt)
                }
            }
            if (lastError != null) throw lastError
            currentCoroutineContext().ensureActive()
            check(fileSha256(temporary).equals(update.sha256, ignoreCase = true)) { "更新包校验失败，文件已删除" }
            currentCoroutineContext().ensureActive()
            synchronized(updateDownloadLock) {
                if (generation != updateDownloadGeneration) throw CancellationException("下载已取消")
                check(temporary.renameTo(target)) { "无法保存更新包" }
                downloadedUpdate = target
                _updateDownload.value = UpdateDownloadState.Ready(update)
                // Under the same lock: a tap on download now installs, never joins it.
                if (quietDownloadGeneration == generation) quietDownloadGeneration = -1L
            }
        } catch (cancelled: CancellationException) {
            temporary.delete()
            endUpdateDownload(generation, UpdateDownloadState.Idle)
            throw cancelled
        } catch (error: Exception) {
            temporary.delete()
            if (quiet) backgroundFailedAt[update.versionCode] = System.currentTimeMillis()
            endUpdateDownload(generation, UpdateDownloadState.Failed(error.message ?: "更新下载失败"))
            throw error
        } finally {
            // Ended: a tap on download now starts or installs, never joins it.
            synchronized(updateDownloadLock) {
                if (quietDownloadGeneration == generation) quietDownloadGeneration = -1L
                if (quiet && generation == updateDownloadGeneration) backgroundDownloadUpdate = null
            }
        }
    }

    // One download attempt that appends to `temporary`, resuming with a Range
    // header when a partial file already exists. Progress is reported against the
    // total (existing bytes + Content-Length of this response).
    private suspend fun downloadUpdateAttempt(
        url: String,
        temporary: File,
        generation: Long,
        expectedSha256: String,
        allowRange: Boolean = true,
    ) {
        val coroutine = currentCoroutineContext()
        coroutine.ensureActive()
        val existing = if (allowRange && temporary.isFile) temporary.length() else 0L
        val request = Request.Builder().url(url)
            .apply { if (existing > 0) header("Range", "bytes=$existing-") }
            .build()
        val call = (if (isUpdateMirrorUrl(url)) mirrorDownloadClient else downloadClient).newCall(request)
        synchronized(updateDownloadLock) {
            if (generation != updateDownloadGeneration) throw CancellationException("下载已取消")
            updateDownloadCall = call
        }
        var retryFromZero = false
        try {
            coroutine.ensureActive()
            call.execute().use { response ->
                coroutine.ensureActive()
                if (response.code == 416 && existing > 0) {
                    when (resolveUpdateRange416(existing, { fileSha256(temporary) }, expectedSha256)) {
                        UpdateRange416Action.COMPLETE -> return
                        UpdateRange416Action.RESTART_FROM_ZERO -> {
                            temporary.delete()
                            retryFromZero = true
                            return@use
                        }
                        UpdateRange416Action.FAIL -> Unit
                    }
                }
                check(response.isSuccessful) { "更新包下载失败: ${response.code}" }
                // 206 = resumed; 200 = server ignored Range, so restart from zero.
                val resuming = response.code == 206
                if (existing > 0 && !resuming) temporary.delete()
                val body = response.body ?: error("更新包为空")
                val startAt = if (resuming) existing else 0L
                val total = (body.contentLength().coerceAtLeast(0)).let { if (it > 0) startAt + it else 0L }
                // OkHttp follows redirects; show the host actually serving bytes.
                val channel = updateDownloadChannel(response.request.url.toString())
                if (!publishUpdateDownload(generation, UpdateDownloadState.Downloading(startAt, total, channel))) throw CancellationException("下载已取消")
                var downloaded = startAt
                var lastReported = -1L
                body.byteStream().use { input ->
                    FileOutputStream(temporary, resuming).use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            coroutine.ensureActive()
                            val count = input.read(buffer)
                            if (count < 0) break
                            coroutine.ensureActive()
                            output.write(buffer, 0, count)
                            downloaded += count
                            if (lastReported < 0 || downloaded - lastReported >= 128 * 1024) {
                                if (!publishUpdateDownload(generation, UpdateDownloadState.Downloading(downloaded, total, channel))) throw CancellationException("下载已取消")
                                lastReported = downloaded
                            }
                        }
                        output.flush()
                    }
                }
            }
        } finally {
            synchronized(updateDownloadLock) { if (updateDownloadCall === call) updateDownloadCall = null }
        }
        if (retryFromZero) {
            downloadUpdateAttempt(url, temporary, generation, expectedSha256, allowRange = false)
        }
    }

    private fun fileSha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    suspend fun installDownloadedUpdate(update: UpdateInfo): Boolean {
        val (file, generation) = synchronized(updateDownloadLock) {
            val ready = _updateDownload.value as? UpdateDownloadState.Ready
            val target = downloadedUpdate
            if (ready == null || !ready.update.samePackageAs(update) || target == null) {
                showToast("更新包已变化，请重新检查更新")
                return false
            }
            target to updateDownloadGeneration
        }
        val verified = withContext(Dispatchers.IO) {
            runCatching { fileSha256(file).equals(update.sha256, ignoreCase = true) }.getOrDefault(false)
        }
        return synchronized(updateDownloadLock) {
            if (generation != updateDownloadGeneration || downloadedUpdate != file ||
                (_updateDownload.value as? UpdateDownloadState.Ready)?.update?.samePackageAs(update) != true) return false
            if (!verified) {
                file.delete()
                downloadedUpdate = null
                _updateDownload.value = UpdateDownloadState.Failed("更新包校验失败，请重新下载")
                return false
            }
            openUpdateInstaller(file)
        }
    }

    private fun openUpdateInstaller(file: File): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            runCatching {
                context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            return false
        }
        return runCatching {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", file)
            context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
        }.isSuccess
    }

    /**
     * Hands an app package fetched from the computer to the system installer
     * (no app chooser). False when khLink may not install apps yet: the
     * system page to allow it is opened instead, for the user to decide.
     */
    fun installApk(file: File): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            runCatching {
                context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            return false
        }
        return runCatching {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", file)
            context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
        }.isSuccess
    }

    /** Opens a fetched computer file with the app for its type; false when none can. */
    /**
     * Copies a fetched computer file into the phone's public Download/KH Link
     * folder (visible in the Files app), and returns where it went.
     */
    private fun officeOrSystemMime(extension: String, fallback: String): String = when (extension) {
        "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        "xlsm" -> "application/vnd.ms-excel.sheet.macroEnabled.12"
        "xls" -> "application/vnd.ms-excel"
        "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        "doc" -> "application/msword"
        "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        "ppt" -> "application/vnd.ms-powerpoint"
        "csv" -> "text/csv"
        "pdf" -> "application/pdf"
        else -> android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: fallback
    }

    suspend fun saveToDownloads(file: File): String = withContext(Dispatchers.IO) {
        val mime = officeOrSystemMime(file.extension.lowercase(), "application/octet-stream")
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
            val resolver = context.contentResolver
            val values = android.content.ContentValues().apply {
                put(android.provider.MediaStore.Downloads.DISPLAY_NAME, file.name)
                put(android.provider.MediaStore.Downloads.MIME_TYPE, mime)
                put(android.provider.MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/khLink")
                put(android.provider.MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = resolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: error("无法在下载文件夹里新建文件")
            try {
                resolver.openOutputStream(uri).use { output -> file.inputStream().use { it.copyTo(requireNotNull(output)) } }
                resolver.update(uri, android.content.ContentValues().apply { put(android.provider.MediaStore.Downloads.IS_PENDING, 0) }, null, null)
            } catch (failure: Throwable) {
                resolver.delete(uri, null, null); throw failure
            }
            "下载/khLink/${file.name}"
        } else {
            val directory = File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir, "khLink")
            val target = uniqueFile(directory, file.name)
            file.copyTo(target)
            target.absolutePath
        }
    }

    /** Hands a web video link to the system downloader (with its own notification). */
    fun downloadWebFile(url: String): String {
        val name = runCatching { java.net.URLDecoder.decode(Uri.parse(url).lastPathSegment.orEmpty(), "UTF-8") }.getOrNull()
            ?.replace(Regex("[\\\\/:*?\"<>|]"), "_")?.ifBlank { null } ?: "video.mp4"
        val request = android.app.DownloadManager.Request(Uri.parse(url))
            .setTitle(name)
            .setNotificationVisibility(android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        val where = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "khLink/$name"); "下载/khLink/$name"
        } else {
            request.setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, "khLink/$name"); name
        }
        context.getSystemService(android.app.DownloadManager::class.java).enqueue(request)
        return where
    }

    fun openFetchedFile(file: File): Boolean {
        val extension = file.extension.lowercase()
        val mime = when (extension) {
            "html", "htm" -> "text/html"
            in TEXT_EXTENSIONS -> "text/plain"
            else -> officeOrSystemMime(extension, "*/*")
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", file)
        val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        return runCatching {
            context.startActivity(Intent.createChooser(view, "打开 ${file.name}").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
        }.isSuccess
    }

    // A single page is the server's newest-100-by-updatedAt threads, with no
    // concept of "pinned" at all (that status is decoded client-side from
    // ciphertext). Routine event-triggered refreshes only need this one
    // cheap page: whatever changed is, almost by definition, recent enough
    // to be in it, and the merge below keeps every already-known thread
    // visible either way. [full] pages through the `before` cursor until the
    // server runs out of threads (or the safety cap), for the cases where the
    // single most-recent page genuinely is not enough — a fresh install with
    // no local cache yet, or the user explicitly asking to find something
    // that a light refresh cannot reach: a pinned thread nobody has touched
    // in a long time can otherwise never be discovered on a new device, since
    // it may never be new enough to land in the newest-100 page.
    // Events from the computer can arrive many per second; fetch the thread
    // list once for a burst of them instead of once per event.
    private var threadsRefreshJob: Job? = null
    private fun requestThreadsRefresh() {
        synchronized(this) {
            if (threadsRefreshJob?.isActive == true) return
            threadsRefreshJob = scope.launch { delay(1_500); runCatching { refreshThreads() } }
        }
    }

    suspend fun refreshThreads(full: Boolean = false) = withContext(Dispatchers.IO) { if (BuildConfig.DEMO) return@withContext; threadsMutex.withLock {
        val sessionTicket = sessionSnapshotGuard.capture()
        val readSnapshot = crypto.threadReadSnapshot()
        val cache = mutableListOf<CachedThread>(); val decoded = mutableListOf<ThreadSummary>()
        var page = 0
        var deleted = emptyMap<String, Long>()
        fun take(rows: org.json.JSONArray) {
            for (i in 0 until rows.length()) {
                val row = rows.getJSONObject(i); val id = row.getString("id")
                cache += CachedThread(id, row.getLong("updatedAt"), row.getString("nonce"), row.getString("ciphertext"))
                decodeThread(row, readSnapshot)?.let(decoded::add)
            }
        }
        val v2 = usingV2()
        val since = threadsCursor.takeIf { !full && v2 }
        var nextCursor: Long? = null
        if (since != null) {
            // Only the rows changed since the last look: one active
            // conversation no longer re-downloads the newest hundred rows.
            var at: Long = since
            while (true) {
                val response = get("/api/v2/history/threads?since=$at&limit=$FULL_THREAD_SYNC_PAGE_SIZE")
                deleted = deleted + parseDeletedThreads(response.optJSONArray("deleted"))
                take(response.getJSONArray("items"))
                // A relay that no longer filters sent its newest page instead.
                if (!response.has("cursor")) { nextCursor = null; break }
                at = response.getLong("cursor"); nextCursor = at; page += 1
                if (!response.optBoolean("more") || page >= FULL_THREAD_SYNC_MAX_PAGES) break
            }
        } else {
            var before: Long? = null
            while (true) {
                val query = "/api/${if (v2) "v2" else "v1"}/history/threads?limit=100" +
                    (before?.let { "&before=$it" } ?: "")
                val response = get(query)
                if (before == null) {
                    deleted = parseDeletedThreads(response.optJSONArray("deleted"))
                    if (response.has("cursor")) nextCursor = response.getLong("cursor")
                }
                val rows = response.getJSONArray("items")
                take(rows)
                page += 1
                if (!full || rows.length() < FULL_THREAD_SYNC_PAGE_SIZE || page >= FULL_THREAD_SYNC_MAX_PAGES) break
                before = rows.getJSONObject(rows.length() - 1).getLong("updatedAt")
            }
        }
        if (!sessionSnapshotGuard.isCurrent(sessionTicket)) return@withLock
        Log.d(LOG_TAG, "threads refresh ${if (since != null) "since" else if (full) "full" else "page"} rows=${cache.size} pages=$page cursor=${nextCursor != null}")
        database.cache().putThreads(cache)
        if (!sessionSnapshotGuard.isCurrent(sessionTicket)) return@withLock
        // Merge instead of replace so an already-visible thread never
        // disappears just because this particular page didn't include it.
        // What the phone has seen since (newer activity, a later read mark,
        // read state) wins over the relay's older copy; otherwise every
        // refresh flipped those fields back and the next event flipped them
        // forward again, redrawing the list and the open conversation.
        var removed: Set<String> = emptySet()
        val published = sessionSnapshotGuard.publish(sessionTicket) {
            val latestReads = crypto.threadReadSnapshot()
            // A live event may change the list at the same moment. Reading it and
            // writing it back as two steps let either side undo the other: an
            // approval request just fetched vanished until its row changed again.
            lateinit var merged: List<ThreadSummary>
            _threads.update { current ->
                merged = mergeRefreshedThreads(current, decoded, latestReads)
                // Conversations deleted on the relay leave this phone too, with their
                // cached history; one active again since then is kept.
                removed = threadsDeletedOnRelay(deleted, merged)
                sortThreadSummaries(withDesktopPinSnapshots(merged.filterNot { it.id in removed }))
            }
            _threadsLoaded.value = true
            decoded.filter { it.backend == "codex" }.mapNotNull { it.codexQuestions }.forEach { applyCodexQuestionState(it) }
            announceWaitingPrompts(merged)
        }
        if (!published) return@withLock
        removed.forEach { id ->
            if (!sessionSnapshotGuard.isCurrent(sessionTicket)) return@withLock
            olderHistoryPages.forget(id)
            database.cache().deleteThread(id); database.cache().deleteItems(id); dropItemsCursor(id)
        }
        sessionSnapshotGuard.publish(sessionTicket) {
            // Only acknowledge the change cursor after all cache deletions
            // succeed, so a failed local write can be retried next time.
            threadsCursor = if (v2) nextCursor else null
            if (full) historyCachePrefs.edit().putBoolean(FULL_THREAD_SYNC_DONE_KEY, true).apply()
        }
        schedulePrefetch()
    } }

    private fun agentName(backend: String) = when (backend) { "claude" -> "Claude"; "pi" -> "Pi"; "antigravity" -> "反重力"; "dsh" -> "DeepSeek"; "hermes" -> "Hermes"; else -> "Codex" }

    // One reminder per finished turn, naming the session and how it ended.
    private fun announceTurnEnd(threadId: String, status: String, durationMs: Long?) {
        if (onScreen(threadId) || isThreadMuted(threadId)) return
        val thread = _threads.value.firstOrNull { it.id == threadId } ?: return
        if (thread.backend == "claude" && !_claudeConsent.value.enabled) return
        val agent = agentName(thread.backend)
        val outcome = when (status) {
            "failed" -> "运行失败"
            "cancelled", "canceled" -> "已停止"
            else -> "已完成"
        }
        if (thread.archived) return
        val body = if (durationMs == null) "本轮已结束，点按查看回复" else "本轮用时 ${formatTurnDuration(durationMs)}，点按查看"
        threadNotificationSink?.invoke(threadId, "$agent $outcome · ${thread.title}", body, status == "failed", ThreadNoticeKind.TERMINAL)
    }

    // A Claude session that starts waiting on a desktop prompt rings once per
    // prompt. Prompts already waiting when the app starts are not announced.
    private fun announceWaitingPrompts(threads: List<ThreadSummary>) {
        val waiting = threads.filter { !it.archived && it.waiting != null && it.waiting.requestId.isNotBlank() }
        if (!promptsSeeded) { promptsSeeded = true; waiting.forEach { announcedPrompts += it.waiting!!.requestId }; return }
        for (thread in waiting) {
            val prompt = thread.waiting!!
            if (!announcedPrompts.add(prompt.requestId)) continue
            if (isThreadMuted(thread.id)) continue
            if (thread.backend == "claude" && !_claudeConsent.value.enabled) continue
            Log.i(LOG_TAG, "desktop prompt reminder thread=${thread.id} onScreen=${onScreen(thread.id)} sink=${threadNotificationSink != null}")
            if (onScreen(thread.id)) continue
            val who = agentName(thread.backend)
            threadNotificationSink?.invoke(thread.id, "$who 在等你 · ${thread.title}", waitingPreview(prompt) ?: thread.note.ifBlank { "打开看看要处理什么" }, true, ThreadNoticeKind.PROMPT)
        }
        while (announcedPrompts.size > 200) announcedPrompts.remove(announcedPrompts.first())
    }

    private data class DecodedHistoryPage(
        val items: List<HistoryItem>,
        val cache: List<CachedItem>,
        val hasMore: Boolean,
        // Rows the server now holds as not shown (a live reply replaced by the
        // stored one): any copy already on screen goes too.
        val removed: Set<String> = emptySet(),
        // Items below this order were cleared on the relay.
        val trimmedBefore: Long? = null,
        // The relay's item stamp at this read (newer relays): the next refresh
        // asks only for what was stored after it.
        val cursor: Long? = null,
    )

    // Per conversation, the relay's item stamp when this phone last had all of
    // its newest items on screen or in its cache.
    private val itemsCursors = java.util.concurrent.ConcurrentHashMap<String, Long>()

    // The same stamp kept with the cache, per account: reopening a conversation
    // (also after the app restarts) asks only for what changed since, instead
    // of downloading its newest page again (2026-11-15: phones re-read pages
    // with large images on every open).
    private fun savedItemsCursorKey(threadId: String): String? =
        if (usingV2()) crypto.accountId()?.let { "itemsCursor:$it:$threadId" } else null

    private fun savedItemsCursor(threadId: String): Long? {
        val key = savedItemsCursorKey(threadId) ?: return null
        return historyCachePrefs.getLong(key, -1L).takeIf { it >= 0L }
    }

    private fun setItemsCursor(threadId: String, cursor: Long) {
        itemsCursors[threadId] = cursor
        savedItemsCursorKey(threadId)?.let { historyCachePrefs.edit().putLong(it, cursor).apply() }
    }

    private fun dropItemsCursor(threadId: String) {
        itemsCursors.remove(threadId)
        savedItemsCursorKey(threadId)?.let { historyCachePrefs.edit().remove(it).apply() }
    }

    /**
     * The open conversation's changes since its cursor, merged into the screen
     * and the cache. False when there is no cursor yet, the relay is older, or
     * so much changed that the newest page is the better read.
     */
    private suspend fun mergeChangedItems(threadId: String, loadGeneration: Long): Boolean {
        val since = itemsCursors[threadId] ?: return false
        if (_historyLoadState.value.threadId != threadId) return false
        val page = fetchHistoryPage(threadId, 100, "&changedSince=$since")
        val cursor = page.cursor ?: return false
        if (page.hasMore) { dropItemsCursor(threadId); return false }
        if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return true
        val cut = page.trimmedBefore
        if (cut != null) database.cache().deleteItemsBefore(threadId, cut)
        val before = _items.value.filterNot { cut != null && it.order < cut }
        if (before.isEmpty()) { dropItemsCursor(threadId); return false }
        // Items older than the screen (a backfill of old history) go to the
        // cache only: on screen they would sit above a gap that scrolling up
        // then skips, because older pages start below the lowest item shown.
        val lowest = before.minOf { it.order }
        val merged = mergeChangedHistoryItems(before, page.items.filter { it.order >= lowest }, page.removed)
        val dropped = (before.map { it.id }.toSet() - merged.map { it.id }.toSet()) + page.removed
        database.cache().putItems(page.cache)
        if (dropped.isNotEmpty()) database.cache().deleteItemIds(threadId, dropped.toList())
        // An older change replacing another item at its position: the cache
        // must not show both when scrolling up later.
        page.items.filter { it.order < lowest }.forEach { database.cache().deleteItemsAtOrder(threadId, it.order, it.id) }
        setItemsCursor(threadId, cursor)
        if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return true
        _items.value = merged
        if (turnStartedAt[threadId] == null && isTurnBusyStatus(_liveStatuses.value[threadId].orEmpty())) {
            merged.asSequence().filter { it.type == "userMessage" }.mapNotNull(::historyItemTimestamp).maxOrNull()?.let { turnStartedAt.putIfAbsent(threadId, it) }
        }
        reconcileDeliveredInstructions(threadId, merged)
        _historyLoadState.value = _historyLoadState.value.copy(loadedCount = merged.size, error = null,
            trimmed = _historyLoadState.value.trimmed || cut != null)
        Log.d(LOG_TAG, "history changes merged thread=$threadId changed=${page.items.size} removed=${page.removed.size + dropped.size}")
        return true
    }

    private suspend fun fetchHistoryPage(threadId: String, limit: Int, cursorQuery: String = ""): DecodedHistoryPage {
        val owner = olderHistoryOwner(threadId)
        val response = get("/api/${if (usingV2()) "v2" else "v1"}/history/threads/${java.net.URLEncoder.encode(threadId, "UTF-8")}/items?limit=$limit$cursorQuery")
        val rows = response.getJSONArray("items")
        val cache = mutableListOf<CachedItem>()
        val decoded = mutableListOf<HistoryItem>()
        val removed = mutableSetOf<String>()
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i); val id = row.getString("id")
            cache += CachedItem(threadId, id, row.getLong("itemOrder"), row.getString("nonce"), row.getString("ciphertext"), System.currentTimeMillis(), row.optLong("createdAt"))
            decodeItem(threadId, row)?.let(decoded::add) ?: removed.add(id)
        }
        val trim = if (response.has("trimmedBefore")) response.optLong("trimmedBefore") else null
        val hasMore = when {
            response.has("hasMore") -> response.optBoolean("hasMore")
            response.has("more") -> response.optBoolean("more")
            else -> rows.length() >= limit
        }
        if ("changedSince=" in cursorQuery && (hasMore || !response.has("cursor"))) olderHistoryPages.forget(threadId)
        else olderHistoryPages.changed(owner, cache.associate { it.id to it.itemOrder }, trim)
        return DecodedHistoryPage(
            items = decoded.distinctBy { it.id }.sortedBy { it.order },
            cache = cache,
            hasMore = hasMore,
            removed = removed,
            trimmedBefore = trim,
            cursor = if (response.has("cursor")) response.optLong("cursor") else null,
        )
    }

    // Conversations with new activity are fetched into the local cache while
    // the list is open, and in the background while the service keeps the
    // socket: opening one then shows its newest messages at once. One at a
    // time, never the open conversation, never a history.sync to the computer.
    private val prefetchMutex = Mutex()
    private val prefetchQueue = java.util.concurrent.ConcurrentLinkedDeque<String>()
    private var prefetchJob: Job? = null

    private fun historyPrefetchedAtKey(threadId: String) = "prefetchedAt:$threadId"

    private fun schedulePrefetch() {
        val candidates = prefetchCandidates(_threads.value, activeThreadId,
            { historyCachePrefs.getLong(historyPrefetchedAtKey(it), 0L) }, HISTORY_PREFETCH_THREADS)
        if (candidates.isEmpty()) return
        candidates.forEach { if (it !in prefetchQueue) prefetchQueue.add(it) }
        synchronized(this) {
            if (prefetchJob?.isActive == true) return
            prefetchJob = scope.launch(Dispatchers.IO) {
                while (true) {
                    val id = prefetchQueue.poll() ?: break
                    if (_connection.value != ConnectionState.Online) { prefetchQueue.clear(); break }
                    runCatching { prefetchThread(id) }.onFailure { Log.w(LOG_TAG, "history prefetch failed thread=$id", it) }
                }
            }
        }
    }

    private suspend fun prefetchThread(threadId: String, sessionTicket: Long = sessionSnapshotGuard.capture(), onlyWhenEmpty: Boolean = false) = prefetchMutex.withLock {
        if (threadId == activeThreadId || !sessionSnapshotGuard.isCurrent(sessionTicket)) return@withLock
        val startedAt = System.currentTimeMillis()
        val cachedMax = database.cache().maxItemOrder(threadId)
        if (cachedMax != null) {
            if (onlyWhenEmpty) return@withLock
            val updated = _threads.value.firstOrNull { it.id == threadId }?.updatedAt ?: return@withLock
            if (updated <= historyCachePrefs.getLong(historyPrefetchedAtKey(threadId), 0L)) return@withLock
        }
        // A cached conversation with a known relay stamp: only its changes.
        val saved = if (cachedMax != null) savedItemsCursor(threadId) else null
        if (saved != null) {
            val changes = fetchHistoryPage(threadId, 100, "&changedSince=$saved")
            val next = changes.cursor
            if (next != null && !changes.hasMore) {
                if (!sessionSnapshotGuard.isCurrent(sessionTicket) || threadId == activeThreadId) return@withLock
                changes.trimmedBefore?.let { database.cache().deleteItemsBefore(threadId, it) }
                changes.items.forEach { database.cache().deleteItemsAtOrder(threadId, it.order, it.id) }
                if (changes.removed.isNotEmpty()) database.cache().deleteItemIds(threadId, changes.removed.toList())
                database.cache().putItems(changes.cache)
                setItemsCursor(threadId, next)
                historyCachePrefs.edit().putLong(historyPrefetchedAtKey(threadId), startedAt).apply()
                Log.d(LOG_TAG, "history prefetched changes thread=$threadId changed=${changes.items.size}")
                return@withLock
            }
        }
        val latest = fetchHistoryPage(threadId, HISTORY_PAGE_SIZE)
        // A cache that stops short of the newest page would otherwise keep a
        // hole the open screen cannot see: fill the middle as opening does.
        val recovered = if (cachedMax != null && latest.items.isNotEmpty() && latest.items.minOf { it.order } > cachedMax) {
            recoverForwardHistory(threadId, cachedMax, latest.items.maxOf { it.order }, 0)
        } else null
        if (!sessionSnapshotGuard.isCurrent(sessionTicket) || threadId == activeThreadId) return@withLock
        latest.trimmedBefore?.let { database.cache().deleteItemsBefore(threadId, it) }
        database.cache().putItems(latest.cache + (recovered?.cache ?: emptyList()))
        // The cache now ends with the newest page (and no hole before it):
        // later opens and prefetches ask only for changes.
        val cursor = latest.cursor
        if (cursor != null && recovered?.hasMore != true) setItemsCursor(threadId, cursor) else dropItemsCursor(threadId)
        historyCachePrefs.edit().putLong(historyPrefetchedAtKey(threadId), startedAt).apply()
        Log.d(LOG_TAG, "history prefetched thread=$threadId latest=${latest.items.size} recovered=${recovered?.items?.size ?: 0}")
    }

    private suspend fun recoverForwardHistory(threadId: String, startAfter: Long, targetOrder: Long, baseCount: Int): DecodedHistoryPage {
        var cursor = startAfter
        val recovered = mutableListOf<HistoryItem>()
        val cache = mutableListOf<CachedItem>()
        val removed = mutableSetOf<String>()
        var hasMore = true
        var loadedPages = 0
        // A stalled cursor must not trap reconnect in an endless request loop.
        repeat(128) {
            if (!hasMore || cursor >= targetOrder) return@repeat
            val page = fetchHistoryPage(threadId, 100, "&after=$cursor")
            loadedPages += 1
            val forward = page.items.filter { it.order > cursor }
            if (forward.isEmpty()) {
                hasMore = false
                return@repeat
            }
            recovered += forward
            removed += page.removed
            cache += page.cache.filter { it.itemOrder > cursor }
            val nextCursor = forward.maxOf { it.order }
            if (nextCursor <= cursor) {
                hasMore = false
                return@repeat
            }
            cursor = nextCursor
            hasMore = page.hasMore
            if (activeThreadId == threadId) {
                _historyLoadState.value = _historyLoadState.value.copy(
                    threadId = threadId,
                    loading = true,
                    loadedCount = baseCount + recovered.distinctBy { it.id }.size,
                    loadedPages = loadedPages,
                    hasMore = hasMore,
                    recovering = true,
                    error = null,
                )
            }
        }
        return DecodedHistoryPage(recovered.distinctBy { it.id }.sortedBy { it.order }, cache, hasMore, removed)
    }

    suspend fun loadOlderThread(threadId: String, before: Long) = withContext(Dispatchers.IO) {
        val generation = historyLoadGeneration
        loadThread(threadId, before, loadGeneration = generation)
        if (activeThreadId != threadId || historyLoadGeneration != generation) return@withContext
        val inlineReasoning = _threads.value.firstOrNull { it.id == threadId }?.backend == "claude"
        val next = olderHistoryContinuation(before, _historyLoadState.value, _items.value, inlineReasoning) ?: return@withContext
        loadThread(threadId, next, loadGeneration = generation)
    }

    suspend fun loadThread(threadId: String, before: Long? = null, mergeLatest: Boolean = false, loadGeneration: Long = historyLoadGeneration) = withContext(Dispatchers.IO) {
        if (BuildConfig.DEMO) {
            _items.value = demo.items(threadId)
            _historyLoadState.value = _historyLoadState.value.copy(threadId = threadId, loading = false, error = null)
            return@withContext
        }
        val initialOpen = before == null && !mergeLatest
        if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return@withContext
        // A notification, cold start or quick tap can beat the list preloader.
        // Prioritize the first screen even if another history request owns the lock.
        if (initialOpen && _items.value.isEmpty()) {
            val preview = decodeCachedHistory(threadId, database.cache().items(threadId, HISTORY_PREVIEW_ROWS, HISTORY_CACHE_ITEM_MAX_CHARS))
            synchronized(historyScreenLock) {
                if (preview.isNotEmpty() && activeThreadId == threadId && historyLoadGeneration == loadGeneration && _items.value.isEmpty()) {
                    _items.value = preview
                    _historyLoadState.value = HistoryLoadState(threadId, loading = true, loadedCount = preview.size, loadedPages = 1)
                    Log.d(LOG_TAG, "history disk preview thread=$threadId count=${preview.size}")
                }
            }
        }
        historyMutex.withLock {
            val previousState = _historyLoadState.value
            if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return@withLock
            val olderOwner = if (before != null) olderHistoryOwner(threadId) else null
            if (before != null && olderOwner != null) {
                if (previousState.beforeOrder(_items.value) != before) return@withLock
                val lookupStarted = android.os.SystemClock.elapsedRealtime()
                val warm = olderHistoryPages.get(olderOwner, before)
                if (warm != null) {
                    synchronized(historyScreenLock) {
                        if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return@withLock
                        val merged = mergeChangedHistoryItems(_items.value, warm.items, warm.removed)
                        _items.value = merged
                        _historyLoadState.value = previousState.copy(loading = false, loadedCount = merged.size,
                            loadedPages = previousState.loadedPages + 1, hasMore = warm.hasMore,
                            oldestFetchedOrder = warm.oldestOrder, trimmed = previousState.trimmed || warm.trimmedBefore != null,
                            error = null)
                    }
                    Log.d(LOG_TAG, "older history memory before=$before rows=${warm.items.size} ms=${android.os.SystemClock.elapsedRealtime() - lookupStarted}")
                    return@withLock
                }
            }
            if (!mergeLatest) _historyLoadState.value = previousState.copy(threadId = threadId, loading = true, error = null)
            restoreTurnDuration(threadId)
            var visibleState = _historyLoadState.value
            // A fresh open (also one that falls back to the cache) reads the
            // newest page, which sets the cursor again.
            if (initialOpen) itemsCursors.remove(threadId)
            // Show what this phone already has at once (prefetch keeps it
            // current); the newest page from the relay merges in after.
            val initialCache = if (initialOpen) readCachedWindow(threadId) else CachedHistoryWindow()
            val early = initialCache.items
            if (early.isNotEmpty() && activeThreadId == threadId && historyLoadGeneration == loadGeneration) {
                _items.value = early
                reconcileDeliveredInstructions(threadId, early)
                visibleState = HistoryLoadState(threadId, loading = true, loadedCount = early.size, loadedPages = 1,
                    hasMore = initialCache.hasOlder || historyCachePrefs.getBoolean(historyCacheHasMoreKey(threadId), early.size >= HISTORY_PAGE_SIZE))
                _historyLoadState.value = visibleState
                Log.d(LOG_TAG, "history cache displayed thread=$threadId count=${early.size}")
            }
            // The cache already holds this conversation up to a known relay
            // stamp: ask only for what changed since, not the newest page again.
            if (initialOpen && early.isNotEmpty() && !historyCachePrefs.getBoolean(historyCacheForceRefreshKey(threadId), false) &&
                activeThreadId == threadId && historyLoadGeneration == loadGeneration) {
                val saved = savedItemsCursor(threadId)
                if (saved != null) {
                    itemsCursors[threadId] = saved
                    val changed = try { mergeChangedItems(threadId, loadGeneration) }
                        catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
                        catch (error: Exception) { Log.w(LOG_TAG, "history changes on open failed thread=$threadId", error); false }
                    if (changed) {
                        if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return@withLock
                        val hasMore = historyCachePrefs.getBoolean(historyCacheHasMoreKey(threadId), _items.value.size >= HISTORY_PAGE_SIZE)
                        if (shouldRequestHistoryBackfill(threadId, early, _items.value)) requestHistoryBackfill(threadId)
                        saveHistoryCacheState(threadId, hasMore)
                        _historyLoadState.value = _historyLoadState.value.copy(threadId = threadId, loading = false, loadedCount = _items.value.size,
                            loadedPages = maxOf(_historyLoadState.value.loadedPages, 1), hasMore = initialCache.hasOlder || hasMore, recovering = false, error = null)
                        Log.d(LOG_TAG, "history opened from cache with changes thread=$threadId total=${_items.value.size}")
                        trimCache()
                        return@withLock
                    }
                    itemsCursors.remove(threadId)
                }
            }
            try {
                // A refresh of the open conversation asks only for the items
                // stored since the last look; the newest page again on every
                // update was most of a phone's history traffic (2026-11-05).
                if (mergeLatest && before == null && mergeChangedItems(threadId, loadGeneration)) return@withLock
                // On a normal conversation open, fetch the newest page first and
                // expose it immediately. Older cached rows are merged only after
                // the latest server state has had a chance to render.
                val pageStarted = android.os.SystemClock.elapsedRealtime()
                val olderPreview = if (before == null) CachedHistoryWindow() else readCachedWindow(threadId, before, OLDER_HISTORY_PAGE_SIZE)
                if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return@withLock
                if (olderPreview.items.isNotEmpty()) {
                    val merged = mergeChangedHistoryItems(_items.value, olderPreview.items, emptySet())
                    val online = _connection.value == ConnectionState.Online
                    synchronized(historyScreenLock) {
                        if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return@withLock
                        _items.value = merged
                        visibleState = visibleState.copy(loading = online, loadedCount = merged.size,
                            loadedPages = visibleState.loadedPages + 1, hasMore = olderPreview.hasOlder ||
                                historyCachePrefs.getBoolean(historyCacheHasMoreKey(threadId), false), error = null)
                        _historyLoadState.value = visibleState
                    }
                    Log.d(LOG_TAG, "older history Room preview rows=${olderPreview.items.size} ms=${android.os.SystemClock.elapsedRealtime() - pageStarted}")
                    if (!online) return@withLock
                }
                val latestPage = try {
                    if (before == null) fetchHistoryPage(threadId, HISTORY_PAGE_SIZE)
                    else fetchHistoryPage(threadId, OLDER_HISTORY_PAGE_SIZE, "&before=$before")
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    if (olderPreview.items.isNotEmpty() && (error is IOException || (error is HttpStatusException && error.statusCode >= 500))) {
                        if (activeThreadId == threadId && historyLoadGeneration == loadGeneration)
                            _historyLoadState.value = visibleState.copy(loading = false)
                        return@withLock
                    }
                    if (before != null && olderPreview.items.isNotEmpty()) synchronized(historyScreenLock) {
                        if (activeThreadId == threadId && historyLoadGeneration == loadGeneration) {
                            _items.value = _items.value.filter { it.order >= before }
                            visibleState = previousState
                        }
                    }
                    // A transient offline/timeout open still gets a useful local
                    // view instead of an empty conversation.
                    if (initialOpen && activeThreadId == threadId && historyLoadGeneration == loadGeneration) {
                        val fallback = early
                        if (fallback.isNotEmpty()) {
                            val hasMore = initialCache.hasOlder || historyCachePrefs.getBoolean(historyCacheHasMoreKey(threadId), fallback.size >= HISTORY_PAGE_SIZE)
                            _items.value = fallback
                            reconcileDeliveredInstructions(threadId, fallback)
                            visibleState = HistoryLoadState(threadId, loading = false, loadedCount = fallback.size, loadedPages = 1, hasMore = hasMore)
                            _historyLoadState.value = visibleState
                            Log.d(LOG_TAG, "history latest unavailable; cache fallback thread=$threadId count=${fallback.size}")
                            trimCache()
                            return@withLock
                        }
                    }
                    throw error
                }
                var cached = emptyList<HistoryItem>()
                if (initialOpen && early.isNotEmpty()) {
                    cached = early
                } else if (initialOpen && activeThreadId == threadId && historyLoadGeneration == loadGeneration) {
                    _items.value = latestPage.items
                    visibleState = HistoryLoadState(
                        threadId = threadId,
                        loading = true,
                        loadedCount = latestPage.items.size,
                        loadedPages = 1,
                        hasMore = latestPage.hasMore,
                        error = null,
                    )
                    _historyLoadState.value = visibleState
                    Log.d(LOG_TAG, "history latest displayed thread=$threadId count=${latestPage.items.size}")
                    // The opening Room window above was empty. Paint the relay
                    // response now and reuse that result without a second disk read.
                    yield()
                    if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return@withLock
                }
                val latestPreview = if (before == null && !mergeLatest) {
                    (cached + latestPage.items).distinctBy { it.id }.size
                } else {
                    (_items.value + latestPage.items).distinctBy { it.id }.size
                }
                if (activeThreadId == threadId && before == null) {
                    _historyLoadState.value = _historyLoadState.value.copy(
                        threadId = threadId,
                        // A background refresh of the open conversation (each new
                        // message of a running turn) is not a load: showing the
                        // progress bar for it made the screen blink.
                        loading = if (mergeLatest) _historyLoadState.value.loading else true,
                        loadedCount = maxOf(_historyLoadState.value.loadedCount, latestPreview),
                        loadedPages = maxOf(_historyLoadState.value.loadedPages, 1),
                        hasMore = latestPage.hasMore,
                        error = null,
                    )
                }
                if (before == null && !mergeLatest && shouldRequestHistoryBackfill(threadId, cached, latestPage.items)) {
                    requestHistoryBackfill(threadId)
                }
                // Older history cleared on the relay leaves this phone too.
                val cut = latestPage.trimmedBefore
                if (cut != null) database.cache().deleteItemsBefore(threadId, cut)
                // The relay can hold fewer pages than this phone. Preserve earlier
                // local messages after its last page, subject to its explicit trim.
                val olderLocal = if (before != null && !latestPage.hasMore) {
                    val boundary = latestPage.cache.minOfOrNull { it.itemOrder }
                    if (boundary == null) olderPreview else readCachedWindow(threadId, boundary, OLDER_HISTORY_PAGE_SIZE)
                } else CachedHistoryWindow()
                if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return@withLock
                // A sparse Room window may extend below the actual page. Leave that range
                // for the next cursor, otherwise one large/uncached row can hide a whole page.
                val existing = if (before != null) _items.value.filter { it.order >= before } else _items.value
                val base = (if (initialOpen) cached else olderLocal.items + existing)
                    .filterNot { it.id in latestPage.removed || (cut != null && it.order < cut) }
                val recoveredPage = if (before == null && historyNeedsForwardRecovery(base, latestPage.items)) {
                    if (activeThreadId == threadId) {
                        _historyLoadState.value = HistoryLoadState(threadId, loading = true, loadedCount = base.size, loadedPages = 1, hasMore = true, recovering = true)
                    }
                    recoverForwardHistory(threadId, base.maxOf { it.order }, latestPage.items.maxOf { it.order }, base.size)
                } else null
                if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return@withLock
                val allCacheRows = latestPage.cache + (recoveredPage?.cache ?: emptyList())
                database.cache().replaceHistoryPage(allCacheRows)
                if (before == null) latestPage.cursor?.let { setItemsCursor(threadId, it) }
                val decoded = latestPage.items + (recoveredPage?.items ?: emptyList())
                val gone = recoveredPage?.removed.orEmpty()
                val latestMerge = if (before == null) mergeLatestHistoryPage(base.filterNot { it.id in gone }, decoded) else null
                val merged = latestMerge?.items ?: mergeChangedHistoryItems(base, decoded, latestPage.removed)
                if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return@withLock
                _items.value = merged
                if (turnStartedAt[threadId] == null && isTurnBusyStatus(_liveStatuses.value[threadId].orEmpty())) {
                    merged.asSequence().filter { it.type == "userMessage" }.mapNotNull(::historyItemTimestamp).maxOrNull()?.let { turnStartedAt.putIfAbsent(threadId, it) }
                }
                if (initialOpen) Log.d(LOG_TAG, "history latest merged thread=$threadId latest=${latestPage.items.size} cache=${cached.size} total=${merged.size}")
                reconcileDeliveredInstructions(threadId, merged)
                val pageHasMore = latestPage.hasMore
                val hasMore = if (latestMerge?.resetToLatest == true) pageHasMore
                else if (mergeLatest && previousState.threadId == threadId && previousState.loadedCount > 30)
                    previousState.hasMore else pageHasMore
                if (before == null) saveHistoryCacheState(threadId, hasMore)
                else historyCachePrefs.edit().putBoolean(historyCacheHasMoreKey(threadId), hasMore).apply()
                if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return@withLock
                val loaded = HistoryLoadState(threadId, loading = false, loadedCount = merged.size, loadedPages = maxOf(previousState.loadedPages, 1) + (if (before == null) 0 else 1), hasMore = hasMore ||
                        initialCache.hasOlderAfter(cut) || olderLocal.hasOlderAfter(cut), recovering = false,
                    trimmed = cut != null || (previousState.threadId == threadId && previousState.trimmed),
                    oldestFetchedOrder = (if (mergeLatest && latestMerge?.resetToLatest != true) previousState.oldestFetchedOrder
                        else latestPage.cache.minOfOrNull { it.itemOrder })?.takeIf { cut == null || it >= cut })
                _historyLoadState.value = loaded
                if (before != null && olderOwner != null) {
                    val oldItems = merged.takeWhile { it.order < before }
                    olderHistoryPages.put(olderOwner, before, OlderHistoryPage(oldItems, latestPage.removed,
                        loaded.beforeOrder(oldItems), loaded.hasMore, cut))
                    Log.d(LOG_TAG, "older history verified before=$before rows=${oldItems.size} ms=${android.os.SystemClock.elapsedRealtime() - pageStarted}")
                }
                trimCache()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (activeThreadId != threadId || historyLoadGeneration != loadGeneration) return@withLock
                if (!mergeLatest || visibleState.loadedCount > 0) {
                    val message = if (error is SocketTimeoutException || error.message.orEmpty().contains("timeout", ignoreCase = true) || error.message.orEmpty().contains("timed out", ignoreCase = true))
                        "连接超时，请稍后重试"
                    else error.message ?: "历史同步失败，保留已加载内容"
                    _historyLoadState.value = visibleState.copy(threadId = threadId, loading = false, recovering = false, error = message)
                }
                throw error
            }
        }
    }

    // Conversations whose model / mode switch was sent and has no answer yet:
    // the header shows "切换中", and the result (or a timeout) is said in a dialog.
    private val _switchingSettings = MutableStateFlow<Set<String>>(emptySet())
    val switchingSettings: StateFlow<Set<String>> = _switchingSettings
    private val settingsSwitchTimeouts = java.util.concurrent.ConcurrentHashMap<String, kotlinx.coroutines.Job>()

    fun switchSettings(threadId: String, args: JSONObject): String {
        val requestId = command("settings.set", threadId, args)
        _switchingSettings.value = _switchingSettings.value + threadId
        settingsSwitchTimeouts.remove(threadId)?.cancel()
        settingsSwitchTimeouts[threadId] = scope.launch {
            delay(SETTINGS_SWITCH_TIMEOUT_MS)
            if (threadId in _switchingSettings.value) {
                _switchingSettings.value = _switchingSettings.value - threadId
                _message.value = "电脑还没回复切换结果，可能在等当前这一轮结束；请稍后在电脑上确认是否已经切换"
            }
        }
        return requestId
    }

    private fun finishSettingsSwitch(threadId: String) {
        settingsSwitchTimeouts.remove(threadId)?.cancel()
        _switchingSettings.value = _switchingSettings.value - threadId
    }

    /** What this phone can do, sent with each capabilities request (connector 0.2.187+ keeps large images on the computer once every phone can load them). */
    private fun capabilitiesArgs() = JSONObject().put("imageRefs", true)

    fun command(action: String, threadId: String? = null, args: JSONObject = JSONObject()): String {
        // Every capabilities request carries the flag, whichever screen sends
        // it: one request without it marks this phone as unable to load images
        // kept on the computer, and the connector then inlines them again.
        if (action == "capabilities" && !args.has("imageRefs")) args.put("imageRefs", true)
        val readOnlyAllowed = action in setOf("accounts.read", "capabilities", "backends.capabilities", "claude.usage", "claude.usage.refresh", "antigravity.usage", "antigravity.usage.refresh", "dsh.usage", "dsh.pending", "followup.list", "thread.list", "thread.read", "thread.settings.read", "thread.usage.read", "thread.ownership.read", "history.sync", "usage.dashboard")
        if (usingV2() && _account.value?.canWrite != true && !readOnlyAllowed) error(readOnlyReason())
        if (action in setOf("thread.rename", "thread.pin") && _threads.value.any { it.id == threadId && it.backend == "antigravity" }) {
            val version = targetConnectorForThread(threadId)?.let { _connectorCompatibility.value[it]?.version }
            if (version != null && compareVersionNames(version, "0.2.205") < 0) error("反重力改名和置顶需要电脑连接器 0.2.205 或更高版本，请先更新电脑端。")
        }
        if (action == "thread.pin.reorder") {
            val version = targetConnectorForThread(threadId)?.let { _connectorCompatibility.value[it]?.version }
            if (version != null && compareVersionNames(version, "0.3.7") < 0) error("电脑端同步拖拽排序需要电脑连接器 0.3.7 或更高版本")
        }
        val requestId = UUID.randomUUID().toString()
        // Freeze the destination so a late reply from an old computer cannot
        // replace the model list after the user switches computers.
        val target = when (action) {
            "followup.cancel" -> pendingActions[args.optString("id")]?.takeIf { it.threadId == threadId }?.targetConnector
                ?: targetConnectorForThread(threadId)
            "backends.capabilities", "screen.keepAwake" -> targetConnectorForThread(threadId)
            else -> null
        }
        sendCommand(requestId, action, threadId, args, targetConnector = target)
        return requestId
    }

    fun reorderPinnedThreads(connectorId: String?, tab: String, move: PinReorderMove): String {
        val args = JSONObject()
            .put("threadId", move.threadId)
            .put("targetId", move.targetId)
            .put("position", move.position)
            .put("orderedIds", org.json.JSONArray(move.orderedIds))
            .put("tab", tab)
            .put("connectorId", connectorId.orEmpty())
        return command("thread.pin.reorder", move.threadId, args)
    }

    /** Hide Stop immediately, but wait for the turn's terminal status before confirming it. */
    fun stop(threadId: String) {
        if (usingV2() && _account.value?.canWrite != true) error(readOnlyReason())
        val requestId = UUID.randomUUID().toString()
        if (!stopFeedback.begin(threadId, requestId)) return
        try {
            sendCommand(requestId, "turn.stop", threadId, JSONObject().put("threadId", threadId))
        } catch (failure: Exception) {
            stopFeedback.rejected(threadId, requestId)
            throw failure
        }
        scope.launch {
            delay(30_000)
            if (stopFeedback.uncertain(threadId, requestId)) {
                _message.value = "电脑还没有确认任务已停止，请检查运行状态后再决定是否重试"
            }
        }
    }

    fun queueInstruction(threadId: String, title: String, text: String, attachments: List<AttachmentUpload> = emptyList()) {
        val value = text.trim()
        if (value.isBlank() && attachments.none { it.state == "uploaded" }) return
        sendInstructionWithOptimisticState(
            action = "followup.enqueue",
            threadId = threadId,
            title = title,
            value = value,
            attachments = attachments,
            state = "pending",
        )
    }

    fun sendInstruction(threadId: String, title: String, text: String, attachments: List<AttachmentUpload> = emptyList(), replaceDesktopDraft: Boolean = false) {
        val value = text.trim(); if (value.isBlank() && attachments.none { it.state == "uploaded" }) return
        // A turn short enough to end before any "running" status arrives (or one
        // whose status is missed in the background) still gets its reminder.
        markTurnStarted(threadId)
        sendInstructionWithOptimisticState(
            action = "turn.start",
            threadId = threadId,
            title = title,
            value = value,
            attachments = attachments,
            state = "sending",
            replaceDesktopDraft = replaceDesktopDraft,
        )
    }

    fun steerInstruction(threadId: String, title: String, text: String, attachments: List<AttachmentUpload> = emptyList()) {
        val value = text.trim(); if (value.isBlank() && attachments.none { it.state == "uploaded" }) return
        sendInstructionWithOptimisticState(
            action = "turn.steer",
            threadId = threadId,
            title = title,
            value = value,
            attachments = attachments,
            state = "sending",
        )
    }

    private fun sendInstructionWithOptimisticState(
        action: String,
        threadId: String,
        title: String,
        value: String,
        attachments: List<AttachmentUpload>,
        state: String,
        replaceDesktopDraft: Boolean = false,
        targetConnector: String? = targetConnectorForThread(threadId),
    ) {
        // Persist the local row before sending the frame. A fast connector
        // response can otherwise arrive before the optimistic row exists,
        // leaving the message stuck in "发送中" forever.
        val requestId = UUID.randomUUID().toString()
        val attachmentsPreview = attachments.map { QueuedAttachment(it.name, it.size, it.mimeType, it.attachmentId, it.localUri) }
        synchronized(startFeedback) {
            startFeedback.register(startFeedbackKey(threadId, requestId), System.currentTimeMillis())
            persistStartFeedback()
        }
        val boundary = if (activeThreadId == threadId) queuedInstructionHistoryBoundary(
            threadId, _items.value, _historyLoadState.value, syncing = threadId in _historySyncing.value,
        ) else null
        upsertOptimisticFollowup(threadId, QueuedInstruction(requestId, value.ifBlank { "图片附件" }, System.currentTimeMillis(), state, attachments = attachmentsPreview, blocking = state != "sending", historyAfterOrder = boundary, queueRequested = action == "followup.enqueue", sentAt = System.currentTimeMillis(), awaitingEnqueueAck = action == "followup.enqueue"))
        if (state == "sending") markTurnStarted(threadId, System.currentTimeMillis())
        val args = JSONObject().put("threadId", threadId).put("title", title).put("text", value).put("attachments", attachmentJson(attachments))
        if (boundary != null) args.put("historyAfterOrder", boundary)
        // The user chose to clear the draft left in the Claude desktop composer.
        if (replaceDesktopDraft) args.put("replaceDesktopDraft", true)
        try {
            sendCommand(requestId, action, threadId, args, targetConnector)
            scheduleInstructionAckTimeout(requestId, threadId)
        } catch (error: Exception) {
            if (isTransientTransportError(error)) {
                // Keep the optimistic row and pending action alive while the
                // websocket reconnects. A temporary transport gap should not
                // force the user to retype the message.
                pendingInstructionRetries += requestId
                showToast("电脑连接恢复后将自动重试发送")
            } else {
                pendingInstructionRetries.remove(requestId)
                pendingActions.remove(requestId)
                deletePendingAction(requestId)
                markFollowupState(threadId, requestId, "failed", error.message ?: "发送失败")
                _message.value = error.message ?: "发送失败"
            }
        }
    }

    /** [refresh]: Antigravity's settings are read from its window, so only when its dialog opens. */
    fun loadThreadSettings(threadId: String, refresh: Boolean = false) {
        if (!backendHasThreadSettings(_threads.value.firstOrNull { it.id == threadId }?.backend)) return
        val args = JSONObject().put("threadId", threadId)
        if (refresh) args.put("refresh", true)
        command("thread.settings.read", threadId, args)
    }

    private fun usageCacheKey(threadId: String, connector: String? = targetConnectorForThread(threadId)): String {
        val namespace = "${crypto.server()}|${crypto.accountId() ?: "v1"}|${connector.orEmpty()}|$threadId"
        return MessageDigest.getInstance("SHA-256").digest(namespace.toByteArray()).joinToString("") { "%02x".format(it) }
    }

    private fun turnStopKey(cacheKey: String) = "turn-stop:$cacheKey"

    private fun completionTimeKey(threadId: String) = "completion-sort:${usageCacheKey(threadId)}"

    /** Read only known terminal records, on demand, with at most two scans running. */
    fun preparePinnedCompletionSort(threads: List<ThreadSummary>) {
        pinnedCompletionJob?.cancel()
        val rows = threads.distinctBy { it.id }
        val cached = rows.mapNotNull { row ->
            historyCachePrefs.getLong(completionTimeKey(row.id), 0L).takeIf { it > 0L }?.let { row.id to it }
        }.toMap()
        _completionTimes.update { it + cached }
        if (BuildConfig.DEMO) {
            val now = System.currentTimeMillis()
            _completionTimes.update { it + mapOf("demo-2" to now - 1_000L, "demo-3" to now - 2_000L, "demo-4" to now - 3_000L) }
            return
        }
        pinnedCompletionJob = scope.launch {
            val gate = kotlinx.coroutines.sync.Semaphore(2)
            kotlinx.coroutines.coroutineScope {
                rows.filter { backendTab(it.backend) in setOf("codex", "claude", "pi") }.map { thread -> async {
                    gate.withPermit {
                        val key = usageCacheKey(thread.id)
                        synchronized(tokenUsageLock) {
                            if (_conversationUsage.value[thread.id] == null) runCatching {
                                tokenUsagePrefs.getString(key, null)?.let { cachedUsage ->
                                    _conversationUsage.value += thread.id to ConversationTokenUsage.fromJson(JSONObject(cachedUsage)).copy(fromCache = true)
                                }
                            }
                        }
                        if (_connection.value != ConnectionState.Online) return@withPermit
                        val before = usageFinishedSequence.value[thread.id] ?: 0L
                        try {
                            val result = commandResult(requestCommand("thread.usage.read", thread.id,
                                JSONObject().put("threadId", thread.id).put("historyFrom", 0L), 25_000))
                            if (key != usageCacheKey(thread.id)) return@withPermit
                            applyConversationUsage(thread.id, result)
                            if (result.optString("status") == "scanning") {
                                withTimeoutOrNull(180_000) { usageFinishedSequence.first { (it[thread.id] ?: 0L) > before } }
                            }
                        } catch (cancelled: CancellationException) { throw cancelled }
                        catch (_: Exception) { /* Keep the known cached completion and original order. */ }
                    }
                } }.awaitAll()
            }
        }
    }

    fun cancelPinnedCompletionSort() { pinnedCompletionJob?.cancel(); pinnedCompletionJob = null }

    fun loadConversationUsage(threadId: String, historyFrom: Long = 0L) {
        val key = usageCacheKey(threadId)
        synchronized(tokenUsageLock) {
            if (_conversationUsage.value[threadId] == null) runCatching {
                tokenUsagePrefs.getString(key, null)?.let { cached ->
                    _conversationUsage.value += threadId to ConversationTokenUsage.fromJson(JSONObject(cached)).copy(fromCache = true)
                }
            }
            if (_connection.value != ConnectionState.Online || threadId in _usageLoading.value) return
            _usageLoading.value += threadId
        }
        scope.launch {
            try {
                val response = requestCommand("thread.usage.read", threadId,
                    JSONObject().put("threadId", threadId).put("historyFrom", historyFrom), timeoutMs = 20_000)
                check(response.optBoolean("ok")) { response.optString("error", "暂时无法读取用量") }
                val result = response.optJSONObject("result") ?: error("电脑尚未提供用量数据，请更新连接器")
                if (key == usageCacheKey(threadId)) applyConversationUsage(threadId, result)
            } catch (error: Exception) {
                if (key == usageCacheKey(threadId)) synchronized(tokenUsageLock) {
                    val old = _conversationUsage.value[threadId]
                    _conversationUsage.value += threadId to (old?.copy(fromCache = true, reason = "暂时无法更新用量，请稍后重试")
                        ?: ConversationTokenUsage(_threads.value.firstOrNull { it.id == threadId }?.backend.orEmpty(), "unavailable", reason = "暂时无法读取用量，请稍后重试"))
                }
            } finally {
                synchronized(tokenUsageLock) { _usageLoading.value -= threadId }
            }
        }
    }

    private fun applyConversationUsage(threadId: String, result: JSONObject) {
        val source = result.optString("connectorId").takeIf { it.isNotBlank() && it != "null" }
        val expected = targetConnectorForThread(threadId)
        if (source != null && expected != null && source != expected) return
        val next = ConversationTokenUsage.fromJson(result)
        if (next.status != "scanning") usageFinishedSequence.update { it + (threadId to ((it[threadId] ?: 0L) + 1L)) }
        synchronized(tokenUsageLock) {
            val old = _conversationUsage.value[threadId]
            val merged = mergeConversationUsage(old, next)
            _conversationUsage.value = (_conversationUsage.value + (threadId to merged)).entries.toList().takeLast(100).associate { it.toPair() }
            if (next.status == "ready" && merged.updatedAt == next.updatedAt && merged.usageUpdatedAt == next.usageUpdatedAt) {
                val key = usageCacheKey(threadId)
                val cached = JSONObject(result.toString()).put("completedTurns", org.json.JSONArray().apply {
                    merged.completedTurns.forEach { put(JSONObject(it.toFields())) }
                })
                val edit = tokenUsagePrefs.edit().putString(key, cached.toString())
                // Small metadata only, bounded independently of chat history.
                tokenUsagePrefs.all.keys.filter { it != key }.dropLast(59).forEach(edit::remove)
                edit.apply()
            }
        }
    }

    private val _agentUsage = MutableStateFlow<AgentUsageSnapshot?>(null)
    val agentUsage: StateFlow<AgentUsageSnapshot?> = _agentUsage
    private var agentUsageJob: Job? = null

    private val _tokenDashboard = MutableStateFlow(TokenDashboardUiState())
    val tokenDashboard: StateFlow<TokenDashboardUiState> = _tokenDashboard
    private val tokenDashboardCache = java.util.concurrent.ConcurrentHashMap<String, TokenDashboardSnapshot>()
    private var tokenDashboardJob: Job? = null

    fun loadTokenDashboard(range: TokenDashboardRange = TokenDashboardRange.TODAY, refresh: Boolean = false) {
        tokenDashboardJob?.cancel()
        val connector = targetConnectorForThread(null)
            ?: _devices.value.filter { !it.revoked && it.type.equals("connector", true) }.singleOrNull()?.id
        val cacheKey = "${connector.orEmpty()}|${range.wire}"
        val cached = tokenDashboardCache[cacheKey]
        _tokenDashboard.value = TokenDashboardUiState(
            connectorId = connector,
            range = range,
            snapshot = cached,
            loading = cached == null,
            refreshing = cached != null || refresh,
            error = null,
        )
        val ticket = sessionSnapshotGuard.capture()
        tokenDashboardJob = scope.launch {
            if (_connection.value != ConnectionState.Online) {
                _tokenDashboard.update { it.copy(loading = false, refreshing = false, error = "电脑未连接，暂时无法读取全机 Token 用量") }
                return@launch
            }
            val version = connector?.let { _connectorCompatibility.value[it]?.version }
            if (version != null && compareVersionNames(version, "0.3.26") < 0) {
                _tokenDashboard.update {
                    it.copy(
                        loading = false,
                        refreshing = false,
                        error = "全机 Token 用量总览需要电脑端连接器 0.3.26 或更高版本（当前 $version），请先更新电脑端连接器。",
                    )
                }
                return@launch
            }
            val tzOffsetMin = java.util.TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60_000
            val args = JSONObject()
                .put("range", range.wire)
                .put("tzOffsetMin", tzOffsetMin)
                .put("refresh", refresh)
            val result = runCatching {
                commandResult(requestCommand("usage.dashboard", null, args, timeoutMs = 15_000, targetConnector = connector))
            }
            if (!sessionSnapshotGuard.isCurrent(ticket)) return@launch
            result.onSuccess { payload ->
                val snapshot = parseTokenDashboard(payload)
                tokenDashboardCache[cacheKey] = snapshot
                _tokenDashboard.value = TokenDashboardUiState(
                    connectorId = connector,
                    range = range,
                    snapshot = snapshot,
                    loading = false,
                    refreshing = false,
                    error = null,
                )
            }.onFailure { err ->
                val rawMsg = err.message.orEmpty()
                val friendly = when {
                    rawMsg.contains("Unknown", ignoreCase = true) || rawMsg.contains("unsupported", ignoreCase = true) ->
                        "当前电脑连接器版本较旧，更新电脑端连接器后即可查看全机 Token 用量总览。"
                    rawMsg.isNotBlank() -> rawMsg
                    else -> "读取全机 Token 用量失败，请稍后重试。"
                }
                _tokenDashboard.update { it.copy(loading = false, refreshing = false, error = friendly) }
            }
        }
    }

    /** On demand only; two scans at a time so ordinary live sync stays responsive. */
    fun loadAgentUsage(backend: String) {
        agentUsageJob?.cancel()
        val (today, month) = agentUsageBoundaries()
        val connector = targetConnectorForThread(null)
            ?: _devices.value.filter { !it.revoked && it.type.equals("connector", true) }.singleOrNull()?.id
        val requestKey = UUID.randomUUID().toString()
        _agentUsage.value = AgentUsageSnapshot(backend, connector, today, month, requestKey)
        val ticket = sessionSnapshotGuard.capture()
        agentUsageJob = scope.launch {
            if (BuildConfig.DEMO) {
                val threads = agentUsageThreads(_threads.value, backend, connector, 1, _phoneArchivedIds.value, _archivingIds.value)
                val entries = threads.mapIndexed { index, thread ->
                    val base = (threads.size - index).toLong() * 147_000L
                    thread.id to AgentUsageEntry("ready", AgentUsageAmount(base, false), AgentUsageAmount(base * 3, false), AgentUsageAmount(base * 7, false))
                }.toMap()
                _agentUsage.update { if (it?.requestKey == requestKey) it.copy(threads = threads, entries = entries, loading = false, reason = "演示数据") else it }
                return@launch
            }
            if (_connection.value != ConnectionState.Online) {
                _agentUsage.update { if (it?.requestKey == requestKey) it.copy(loading = false, reason = "电脑未连接，暂时无法读取用量") else it }
                return@launch
            }
            fun listed(): List<ThreadSummary> {
                val computers = _devices.value.count { !it.revoked && it.type.equals("connector", true) }
                return agentUsageThreads(_threads.value, backend, connector, computers, _phoneArchivedIds.value, _archivingIds.value)
            }
            val gate = kotlinx.coroutines.sync.Semaphore(2)
            suspend fun read(thread: ThreadSummary) {
                gate.withPermit {
                    if (_agentUsage.value?.requestKey != requestKey) return@withPermit
                    val live = _threads.value.firstOrNull { it.id == thread.id && it.connectorId == thread.connectorId }
                    if (live == null || agentUsageIsArchived(live, _phoneArchivedIds.value, _archivingIds.value)) return@withPermit
                    val args = JSONObject().put("threadId", thread.id).put("periods", JSONObject()
                        .put("todayFrom", today).put("monthFrom", month).put("requestKey", requestKey))
                    try {
                        val response = requestCommand("thread.usage.read", thread.id, args, 25_000, connector)
                        val value = commandResult(response)
                        // An old connector ignores periods and cannot deliver this statistic.
                        if (value.optString("requestKey") != requestKey) {
                            setAgentUsageEntry(requestKey, thread.id, AgentUsageEntry("unavailable", reason = "请更新这台电脑的连接器"))
                        } else {
                            applyAgentUsage(thread.id, value)
                            if (value.optString("status") == "scanning") {
                                val finished = withTimeoutOrNull(180_000) {
                                    _agentUsage.first { state -> state?.requestKey != requestKey || state.entries[thread.id]?.status != "scanning" }
                                }
                                if (finished == null) setAgentUsageEntry(requestKey, thread.id, AgentUsageEntry("unavailable", reason = "读取用量超时，请稍后重试"))
                            }
                        }
                    } catch (cancelled: CancellationException) { throw cancelled }
                    catch (error: Exception) {
                        setAgentUsageEntry(requestKey, thread.id, AgentUsageEntry("unavailable", reason = "暂时无法读取此对话的用量"))
                    }
                }
            }
            // The full list can take half a minute: count what the phone already
            // lists at once, and add what only the full list brings when it is in.
            kotlinx.coroutines.coroutineScope {
                // Newest first: today's and this month's totals settle early.
                val known = listed().sortedByDescending { it.updatedAt }
                _agentUsage.update { if (it?.requestKey == requestKey) it.copy(threads = known) else it }
                known.forEach { thread -> launch { read(thread) } }
                val refreshError = runCatching { refreshThreads(full = true) }.exceptionOrNull()
                if (refreshError is CancellationException) throw refreshError
                if (!sessionSnapshotGuard.isCurrent(ticket)) return@coroutineScope
                val threads = agentUsageWithKnown(known, listed())
                _agentUsage.update { if (it?.requestKey == requestKey) it.copy(threads = threads,
                    reason = if (refreshError != null) "对话列表暂未更新，以下为已同步的记录" else null) else it }
                threads.drop(known.size).forEach { thread -> launch { read(thread) } }
            }
            _agentUsage.update { if (it?.requestKey == requestKey) it.copy(loading = false) else it }
        }
    }

    fun dismissAgentUsage() { agentUsageJob?.cancel(); agentUsageJob = null; _agentUsage.value = null }

    private fun setAgentUsageEntry(requestKey: String, threadId: String, next: AgentUsageEntry) {
        _agentUsage.update { current ->
            if (current?.requestKey != requestKey || current.threads.none { it.id == threadId }) current
            else {
                val old = current.entries[threadId]
                if (old?.status == "ready" && next.status == "scanning") current
                else current.copy(entries = current.entries + (threadId to next))
            }
        }
    }

    private fun applyAgentUsage(threadId: String, result: JSONObject) {
        val state = _agentUsage.value ?: return
        if (result.optString("requestKey") != state.requestKey || result.optString("backend") != state.backend ||
            result.optLong("todayFrom") != state.todayFrom || result.optLong("monthFrom") != state.monthFrom) return
        val source = result.optString("connectorId").takeIf { it.isNotBlank() && it != "null" }
        if (source != null && state.connectorId != null && source != state.connectorId) return
        setAgentUsageEntry(state.requestKey, threadId, parseAgentUsageEntry(result, state.todayFrom, state.monthFrom))
    }

    private fun attachmentJson(items: List<AttachmentUpload>): org.json.JSONArray {
        val result = org.json.JSONArray()
        items.filter { it.state == "uploaded" && (!it.path.isNullOrBlank() || !it.attachmentId.isNullOrBlank()) }.forEach { item ->
            result.put(JSONObject().put("name", item.name).put("path", item.path).put("attachmentId", item.attachmentId).put("size", item.size).put("mimeType", item.mimeType))
        }
        return result
    }

    private fun queuedAttachments(items: org.json.JSONArray?, local: Boolean = false): List<QueuedAttachment> {
        if (items == null) return emptyList()
        val result = mutableListOf<QueuedAttachment>()
        for (index in 0 until items.length()) {
            val item = items.optJSONObject(index) ?: continue
            result += QueuedAttachment(
                name = item.optString("name", "附件"),
                size = item.optLong("size"),
                mimeType = item.optString("mimeType").takeIf { it.isNotBlank() && it != "null" },
                attachmentId = item.optString("attachmentId").takeIf { it.isNotBlank() && it != "null" },
                localUri = if (local) item.optString("localUri").takeIf { it.isNotBlank() && it != "null" } else null,
            )
        }
        return result
    }

    private fun dismissedFailureKey(threadId: String, id: String, connector: String? = targetConnectorForThread(threadId)) =
        "dismissed-send:${usageCacheKey(threadId, connector)}:$id"

    private fun isDismissedFailure(threadId: String, item: QueuedInstruction, connector: String? = targetConnectorForThread(threadId)) =
        item.state !in setOf("started", "steered") && historyCachePrefs.contains(dismissedFailureKey(threadId, item.id, connector))

    private val closeNoticeAttempts = android.util.LruCache<String, Long>(256)

    // A reconnect may bring back a failure the user closed offline. Address the
    // reporting computer explicitly. It checks the receipt again before removal.
    private fun syncClosedFailure(threadId: String, item: QueuedInstruction, connector: String?) {
        if (connector.isNullOrBlank() || item.state != "failed" || usingV2() && _account.value?.canWrite != true) return
        val version = _connectorCompatibility.value[connector]?.version ?: return
        if (compareVersionNames(version, "0.3.60") < 0) return
        val key = dismissedFailureKey(threadId, item.id, connector)
        val now = android.os.SystemClock.elapsedRealtime()
        synchronized(closeNoticeAttempts) {
            if (closeNoticeAttempts.get(key)?.let { now - it < 15_000L } == true) return
            closeNoticeAttempts.put(key, now)
        }
        val args = JSONObject().put("threadId", threadId).put("id", item.id)
        val payload = JSONObject().put("action", "followup.dismissFailed").put("requestId", UUID.randomUUID().toString()).put("args", args)
        runCatching { sendFrame("command", threadId, payload, connector) }.onFailure { closeNoticeAttempts.remove(key) }
    }

    fun removeQueuedInstruction(threadId: String, instructionId: String) {
        val local = _queuedInstructions.value[threadId].orEmpty().firstOrNull { it.id == instructionId }
        if (local?.state in setOf("failed", "uncertain")) {
            val connector = targetConnectorForThread(threadId)
            if (local?.state == "failed") rememberClosedInstruction(threadId, instructionId)
            if (local?.state == "failed" && _threads.value.any { it.id == threadId && it.backend == "codex" } &&
                connector?.let { _connectorCompatibility.value[it]?.version }?.let { compareVersionNames(it, "0.3.60") >= 0 } == true) {
                syncClosedFailure(threadId, local, connector)
            } else {
                runCatching { command("followup.cancel", threadId, JSONObject().put("threadId", threadId).put("id", instructionId)) }
            }
            removeFollowup(threadId, instructionId)
            return
        }
        command("followup.cancel", threadId, JSONObject().put("threadId", threadId).put("id", instructionId))
    }

    suspend fun retryQueuedInstruction(
        threadId: String,
        title: String,
        instruction: QueuedInstruction,
        preferQueue: Boolean,
        replaceDesktopDraft: Boolean = false,
    ): Boolean {
        return retryFailure(threadId, title, instruction.id, preferQueue, replaceDesktopDraft, original = instruction)
    }

    private suspend fun retryFailure(
        threadId: String, title: String, id: String, preferQueue: Boolean, replaceDesktopDraft: Boolean,
        original: QueuedInstruction? = null, workbenchConnector: String? = null,
    ): Boolean {
        val ticket = sessionSnapshotGuard.capture()
        val connector = workbenchConnector ?: targetConnectorForThread(threadId)
        fun localRow() = _queuedInstructions.value[threadId].orEmpty().firstOrNull { it.id == id }
        fun validRoute(): Boolean {
            val target = targetConnectorForThread(threadId)
            return sessionSnapshotGuard.isCurrent(ticket) &&
                (target == connector || (workbenchConnector != null && target == null))
        }
        val initial = localRow()
        if (original != null && !sameRetryableFailure(original, initial)) return false
        var acquired = false
        sessionSnapshotGuard.publish(ticket) {
            acquired = id !in _retryingQueuedIds.getAndUpdate { it + id }
        }
        if (!acquired) return false
        return try {
            if (!validRoute()) return false
            // A workbench member may not be present in the native thread list.
            // Only the owning computer can attest to a remote-only failure.
            val remote = workbenchConnector?.let { readWorkbenchFailure(it, threadId, id) }
            if (remote != null && !canRetryWorkbenchInstruction(connector, targetConnectorForThread(threadId), remote, initial)) return false
            val current = initial ?: remote ?: return false
            fun stillFailed(): Boolean {
                if (!validRoute() || isDismissedFailure(threadId, current, connector)) return false
                val latest = localRow()
                return if (initial == null && latest == null) remote != null
                else sameRetryableFailure(current, latest)
            }
            if (!stillFailed()) return false
            if (usingV2() && _account.value?.canWrite != true) error(readOnlyReason())
            if (_threads.value.any { it.id == threadId && it.backend == "claude" }) {
                check(_claudeConsent.value.enabled) { "请先确认开启 Claude 远程控制" }
                check(_agentAccounts.value["claude"]?.switching != true) { "电脑正在切换 Claude 账号，请稍后发送" }
            }
            var reuploaded = false
            val resolved = withContext(Dispatchers.IO) {
                resolveRetryAttachments(
                    attachments = current.attachments,
                    canReadLocal = { raw ->
                        !BuildConfig.DEMO && runCatching { canOpenLocalAttachment(Uri.parse(raw)) }.getOrDefault(false)
                    },
                    reupload = { attachment, raw ->
                        reuploaded = true
                        uploadAttachmentDirect(
                            uri = Uri.parse(raw),
                            threadId = threadId,
                            fallbackName = attachment.name,
                            fallbackMimeType = attachment.mimeType,
                            targetConnector = connector,
                            isCurrent = ::stillFailed,
                        )
                    },
                )
            }
            if (reuploaded && workbenchConnector != null && remote != null) {
                if (!stillFailed() || !sameRetryableFailure(remote, readWorkbenchFailure(workbenchConnector, threadId, id))) return false
            }
            currentCoroutineContext().ensureActive()
            val value = retryInstructionText(current).trim()
            check(value.isNotBlank() || resolved.attachments.any { it.state == "uploaded" }) { "没有可重新发送的内容" }
            val queue = preferQueue && !replaceDesktopDraft
            var dispatched = false
            sessionSnapshotGuard.publish(ticket) {
                if (!stillFailed()) return@publish
                if (usingV2() && _account.value?.canWrite != true) error(readOnlyReason())
                sendInstructionWithOptimisticState(
                    if (queue) "followup.enqueue" else "turn.start", threadId, title, value, resolved.attachments,
                    if (queue) "pending" else "sending", replaceDesktopDraft, connector,
                )
                rememberClosedInstruction(threadId, id, connector)
                removeFollowup(threadId, id)
                dispatched = true
            }
            if (!dispatched) return false
            fun cancelOldRow() {
                sessionSnapshotGuard.publish(ticket) {
                    if (!validRoute() || (usingV2() && _account.value?.canWrite != true)) return@publish
                    val args = JSONObject().put("threadId", threadId).put("id", id)
                    runCatching { sendCommand(UUID.randomUUID().toString(), "followup.cancel", threadId, args, connector) }
                }
            }
            // Give the new request time to claim a reused attachment before cancel releases it.
            if (resolved.reusedExistingAttachmentId) scope.launch { delay(800L); cancelOldRow() }
            else cancelOldRow()
            true
        } finally {
            sessionSnapshotGuard.publish(ticket) { _retryingQueuedIds.update { it - id } }
        }
    }

    /** Reuse the native resend policy and attachment recovery for a workbench member. */
    suspend fun retryWorkbenchQueuedInstruction(
        connector: String?, threadId: String, title: String, instructionId: String, preferQueue: Boolean,
    ): Boolean {
        require(!connector.isNullOrBlank() && threadId.isNotBlank() && instructionId.isNotBlank()) { "会话信息不完整，请刷新后重试" }
        val expected = targetConnectorForThread(threadId)
        check(expected == null || expected == connector) { "该会话属于另一台电脑，请刷新后重试" }
        return retryFailure(threadId, title, instructionId, preferQueue, false, workbenchConnector = connector)
    }

    private suspend fun readWorkbenchFailure(connector: String, threadId: String, instructionId: String): QueuedInstruction {
        val route = "/workbench/threads/${Uri.encode(threadId)}/items?limit=1"
        val value = JSONObject(mobileWorkbench(connector, "GET", route, JSONObject())).getJSONObject("value")
        val followups = value.optJSONArray("followups") ?: throw IllegalStateException("暂时无法核对待发送消息")
        var snapshot: QueuedInstruction? = null
        for (index in 0 until followups.length()) {
            val entry = followups.optJSONObject(index) ?: continue
            if (entry.optString("id") == instructionId) { snapshot = parseFollowup(entry); break }
        }
        return snapshot ?: throw IllegalStateException("消息已不在队列中，请刷新后查看")
    }

    /** Batch steering uses the same connector command as the single-agent screen. */
    suspend fun steerWorkbenchQueueAll(connector: String?, threadId: String, backend: String, ids: List<String>): JSONObject {
        if (usingV2() && _account.value?.canWrite != true) error(readOnlyReason())
        require(!connector.isNullOrBlank() && threadId.isNotBlank() && ids.isNotEmpty() && ids.size <= 100 && ids.all { it.isNotBlank() }) {
            "待发送消息信息不完整，请刷新后重试"
        }
        val expected = targetConnectorForThread(threadId)
        check(expected == null || expected == connector) { "该会话属于另一台电脑，请刷新后重试" }
        val selectedIds = org.json.JSONArray().also { array -> ids.distinct().forEach(array::put) }
        val args = JSONObject().put("threadId", threadId).put("backend", backend).put("ids", selectedIds)
        return commandResult(requestCommand("followup.steer_all", threadId, args, targetConnector = connector))
    }

    /** [viaCodexWindow]: the person asked to hand this one message to the computer's Codex window. */
    suspend fun steerQueuedInstructions(threadId: String, ids: List<String>, viaCodexWindow: Boolean = false): String {
        if (usingV2() && _account.value?.canWrite != true) error(readOnlyReason())
        require(ids.isNotEmpty() && ids.all { it.isNotBlank() } && (!viaCodexWindow || ids.size == 1))
        val connector = targetConnectorForThread(threadId)
        val ticket = sessionSnapshotGuard.capture()
        // A tap can beat the original enqueue ACK. Wait briefly for that row,
        // never create a second message with the same text.
        withTimeoutOrNull(1_500) {
            while (ids.any { pendingActions[it]?.action == "followup.enqueue" }) delay(50)
        }
        check(sessionSnapshotGuard.isCurrent(ticket) && connector == targetConnectorForThread(threadId)) {
            "连接已切换，请重新查看队列"
        }
        val rows = _queuedInstructions.value[threadId].orEmpty().associateBy { it.id }
        if (ids.any { rows[it]?.state !in setOf("pending", "desktop_queued") || (rows[it]?.codexQueueStatus() != null) != viaCodexWindow }) {
            return "队列已更新，请查看当前状态"
        }
        val args = JSONObject().put("threadId", threadId)
        val action = if (ids.size == 1) {
            args.put("id", ids.single())
            if (viaCodexWindow) args.put("sendViaWindowOnce", true)
            "followup.steer"
        } else {
            args.put("ids", org.json.JSONArray(ids))
            "followup.steer_all"
        }
        try {
            val response = requestCommand(action, threadId, args,
                // Opening the task in the window and checking it can take 40 seconds.
                timeoutMs = if (viaCodexWindow) 60_000 else 30_000, targetConnector = connector)
            val receipt = QueueSteerReceipt(commandResult(response), threadId, ids)
            if (receipt.needsRefresh && sessionSnapshotGuard.isCurrent(ticket)) refreshQueue(connector)
            return receipt.feedback
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            // Failing to promote an item says nothing about the original send.
            if (sessionSnapshotGuard.isCurrent(ticket)) refreshQueue(connector)
            throw e
        }
    }

    private fun refreshQueue(connector: String?) {
        runCatching { sendCommand(UUID.randomUUID().toString(), "followup.list", null, JSONObject(), connector) }
    }

    private fun sendCommand(requestId: String, action: String, threadId: String?, args: JSONObject, targetConnector: String? = null) {
        val pending = PendingAction(action, threadId, JSONObject(args.toString()), targetConnector = targetConnector)
        pendingActions[requestId] = pending
        // Demo build: no computer; the script answers like a connector would.
        if (BuildConfig.DEMO) { demo.handle(requestId, action, threadId, pending.args); return }
        persistPendingAction(requestId, pending)
        sendPendingAction(requestId, pending)
    }

    private fun sendPendingAction(requestId: String, pending: PendingAction) {
        val claude = pending.args.optString("backend") == "claude" || _threads.value.any { it.id == pending.threadId && it.backend == "claude" }
        val writes = pending.action.startsWith("turn.") || pending.action.startsWith("followup.") && pending.action != "followup.list" || pending.action in setOf("thread.new", "thread.newWithTurn", "settings.set")
        if (claude && writes) {
            check(_claudeConsent.value.enabled) { "请先确认开启 Claude 远程控制" }
            check(_agentAccounts.value["claude"]?.switching != true) { "电脑正在切换 Claude 账号，请稍后发送" }
        }
        val controlled = pending.action.startsWith("turn.") || pending.action in setOf("thread.compact", "thread.fork", "thread.rollback", "thread.archive", "thread.rename", "thread.pin", "thread.pin.reorder")
        // Statistics are read-only and do not need durable relay history.
        // shell.* too: the relay never stores file.command frames, so a reconnect cannot replay a command.
        val kind = if (pending.action.startsWith("file.") || pending.action.startsWith("shell.") || (pending.action == "thread.usage.read" && pending.args.has("periods"))) "file.command" else if (controlled) "command.control" else "command"
        sendFrame(kind, pending.threadId, JSONObject().put("requestId", requestId).put("action", pending.action).put("args", pending.args),
            pending.targetConnector ?: targetConnectorForThread(pending.threadId))
    }

    private fun retryPendingInstructionActions(onlineConnector: String?) {
        val now = System.currentTimeMillis()
        pendingActions.entries
            .filter { pendingInstructionRetries.contains(it.key) && isDurableInstructionAction(it.value.action) }
            .filter {
                val target = it.value.targetConnector ?: targetConnectorForThread(it.value.threadId)
                target == null || target == onlineConnector
            }
            .filter { now - (pendingInstructionRetryAt[it.key] ?: 0L) >= 1_000L }
            .sortedBy { it.value.createdAt }
            .forEach { (requestId, pending) ->
                if (pendingActions[requestId] !== pending || requestId !in pendingInstructionRetries) return@forEach
                pendingInstructionRetryAt[requestId] = now
                runCatching { sendPendingAction(requestId, pending) }
                    .onSuccess {
                        pendingInstructionRetries.remove(requestId)
                        pendingInstructionRetryAt.remove(requestId)
                        pending.threadId?.let { scheduleInstructionAckTimeout(requestId, it) }
                    }
                    .onFailure { pendingInstructionRetryAt.remove(requestId) }
            }
    }

    private fun matchesPendingRoute(id: String, source: String?, thread: String?, reported: String? = null): Boolean {
        val pending = pendingActions[id] ?: return true
        if (!isDurableInstructionAction(pending.action) && pending.action !in setOf("followup.cancel", "followup.steer", "followup.steer_all")) return true
        return matchesInstructionReceipt(pending.targetConnector, pending.threadId, source, thread, reported)
    }

    private fun acknowledgePendingInstruction(requestId: String) {
        val pending = pendingActions[requestId] ?: return
        if (pending.action !in setOf("turn.start", "turn.steer", "followup.enqueue")) return
        pendingInstructionRetries.remove(requestId)
        pendingInstructionRetryAt.remove(requestId)
        pendingInstructionTimeouts.remove(requestId)?.cancel()
        pendingActions.remove(requestId)
        deletePendingAction(requestId)
    }

    private fun scheduleInstructionAckTimeout(requestId: String, threadId: String) {
        val ticket = sessionSnapshotGuard.capture()
        val pending = pendingActions[requestId] ?: return
        pendingInstructionTimeouts.remove(requestId)?.cancel()
        pendingInstructionTimeouts[requestId] = scope.launch {
            val antigravity = _threads.value.firstOrNull { it.id == threadId }?.backend == "antigravity"
            delay(if (antigravity) 90_000L else SEND_ACK_TIMEOUT_MS)
            val timer = checkNotNull(coroutineContext[Job])
            sessionSnapshotGuard.publish(ticket) {
                // A replacement timer starts at the actual retry, not at the
                // original tap. Never expire an offline send or an accepted ID.
                if (!pendingInstructionTimeouts.remove(requestId, timer) ||
                    requestId in pendingInstructionRetries || pendingActions[requestId] !== pending) return@publish
                // The link and the ACK can expire on the same tick. A paused
                // dispatcher may run this timer before the socket watchdog.
                if (!relayConnected || connectorHeartbeatExpired()) {
                    pendingInstructionRetries += requestId
                    pendingInstructionRetryAt.remove(requestId)
                    return@publish
                }
                if (!pendingActions.remove(requestId, pending)) return@publish
                deletePendingAction(requestId)
                val state = instructionAckTimeoutState(pending.action)
                val reason = if (state == "uncertain") "发送回执尚未确认，正在核对对话；请勿重复发送" else "电脑端响应超时"
                markFollowupState(threadId, requestId, state, reason)
                notifyFollowupFailure(threadId, requestId, reason)
            }
        }
    }

    private fun markPendingInstructionRetries(offlineConnector: String? = null) {
        pendingActions.entries
            .filter { isDurableInstructionAction(it.value.action) }
            .filter { offlineConnector == null || it.value.targetConnector == offlineConnector }
            .forEach {
                pendingInstructionRetries += it.key
                pendingInstructionRetryAt.remove(it.key)
            }
    }

    private fun isTransientTransportError(error: Throwable): Boolean {
        val message = error.message.orEmpty()
        return message.contains("连接当前不可用", true) ||
            message.contains("连接已中断", true) ||
            message.contains("socket", true) ||
            message.contains("websocket", true)
    }

    internal suspend fun refreshSearchThreads() = refreshThreads(full = !usingV2() || threadsCursor == null ||
        !historyCachePrefs.getBoolean(FULL_THREAD_SYNC_DONE_KEY, false))

    // Search is an ephemeral read. Never select a conversation, mark it read,
    // backfill its transcript, or put the query into the durable send queue.
    internal suspend fun searchConversationText(
        connector: String?, backend: String, ids: List<String>, query: String,
        publish: suspend (ConversationSearchPage) -> Unit,
    ) = withContext(Dispatchers.IO) {
        val ticket = sessionSnapshotGuard.capture()
        fun current() = sessionSnapshotGuard.isCurrent(ticket) &&
            (directMode() || _selectedConnectorId.value.isNullOrBlank() || _selectedConnectorId.value == connector)
        var useComputer = !BuildConfig.DEMO && _connection.value == ConnectionState.Online &&
            (directMode() || !connector.isNullOrBlank())
        var fallback = if (useComputer) null else "电脑未连接，正文仅查手机缓存"
        val dao = database.cache()
        val context = currentCoroutineContext()
        var done = 0
        var withoutText = 0
        val hits = mutableMapOf<String, ConversationTextHit>()
        // A single old thread may be hundreds of MB. Show the most recent
        // results without waiting for a full batch of such conversations.
        val batches = if (ids.size > 8) listOf(ids.take(3)) + ids.drop(3).chunked(32) else ids.chunked(32)
        for (batch in batches) {
            context.ensureActive()
            if (!current()) return@withContext
            var missing = batch.toSet()
            if (useComputer) {
                try {
                    val args = JSONObject().put("backend", backend).put("ids", org.json.JSONArray(batch)).put("query", query)
                    val reply = commandResult(requestCommand("file.historySearch", null, args, 60_000, connector))
                    if (!current()) return@withContext
                    val partial = reply.getJSONArray("missing")
                    missing = (0 until partial.length()).map { partial.getString(it) }.intersect(missing)
                    val matches = reply.getJSONArray("hits")
                    for (i in 0 until matches.length()) {
                        val hit = matches.getJSONObject(i)
                        val id = hit.getString("id")
                        if (id in batch) hits[id] = ConversationTextHit(hit.getString("snippet"),
                            hit.optBoolean("user"), hit.optInt("count", 1).coerceAtLeast(1))
                    }
                    withoutText += missing.size
                } catch (error: Exception) {
                    context.ensureActive()
                    if (!current()) return@withContext
                    useComputer = false
                    missing = batch.toSet()
                    fallback = if (error.message?.contains("Unsupported", true) == true)
                        "更新电脑连接器可搜索完整历史，当前仅查手机缓存"
                    else "电脑搜索暂不可用，已补查手机缓存"
                }
            }
            for (id in missing) {
                var before: Long? = null
                var hit: ConversationTextHit? = null
                while (true) {
                    context.ensureActive()
                    if (!current()) return@withContext
                    val rows = if (before == null) dao.items(id, 64, HISTORY_CACHE_ITEM_MAX_CHARS)
                        else dao.itemsBefore(id, before, 64, HISTORY_CACHE_ITEM_MAX_CHARS)
                    for (row in rows) {
                        context.ensureActive()
                        val item = decodeCachedItem(id, row) ?: continue
                        hit = addSearchMatch(hit, item.type, item.text, query)
                    }
                    if (rows.size < 64) break
                    before = rows.last().itemOrder
                }
                if (hit != null && hit.count > (hits[id]?.count ?: 0)) hits[id] = hit
            }
            if (!current()) return@withContext
            done += batch.size
            publish(ConversationSearchPage(hits.toMap(), done, fallback ?: searchWithoutTextNote(withoutText), canRetry = fallback != null))
        }
    }

    /** The command's own result; throws with the computer's error when it failed. */
    private fun commandResult(response: JSONObject): JSONObject {
        check(response.optBoolean("ok", true)) { response.optString("error").takeIf { it.isNotBlank() && it != "null" } ?: "电脑端没能处理" }
        return response.optJSONObject("result") ?: response
    }

    private val workbenchReads = object : android.util.LruCache<String, String>(12 * 1024 * 1024) {
        override fun sizeOf(key: String, value: String) = key.length * 2 + value.length * 2
    }
    private val workbenchHistory = WorkbenchHistoryPages(File(context.cacheDir, "workbench-history"), crypto,
        context.getSharedPreferences("workbench-history-revisions", Context.MODE_PRIVATE))

    fun workbenchScope(connector: String?): String {
        if (connector.isNullOrBlank() || !configured() || (usingV2() && _account.value?.canWrite != true)) return ""
        val key = crypto.accountKey() ?: return ""
        val input = workbenchScopeDigestInput(
            server = crypto.server(),
            accountOrDeviceId = crypto.accountId() ?: crypto.deviceId(),
            connector = connector,
            claudeEnabled = _claudeConsent.value.enabled,
            directMode = directMode(),
            accountKey = key,
        )
        return CryptoStore.b64Url(MessageDigest.getInstance("SHA-256").digest(input.toByteArray()))
    }

    fun peekWorkbenchRead(connector: String?, route: String): String? {
        val head = workbenchHeadKey(route) ?: return null
        val scope = workbenchScope(connector).takeIf { it.isNotEmpty() } ?: return null
        val key = "$scope|$head"
        return workbenchReads.get(key) ?: workbenchHistory.readHead(scope, head)?.also { saved ->
            // A fresh page may have arrived while this one was being decrypted.
            synchronized(workbenchReads) { if (workbenchReads.get(key) == null) workbenchReads.put(key, saved) }
        }
    }

    // A running conversation refreshes many times a minute; keep one copy of the latest.
    private val workbenchHeadSaves = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    private fun keepWorkbenchHead(connector: String?, scopeId: String, head: String, value: String) {
        val key = "$scopeId|$head"
        workbenchReads.put(key, value)
        if (!workbenchHeadSaves.add(key)) return
        scope.launch {
            delay(3_000)
            workbenchHeadSaves.remove(key)
            // Signing out or changing access clears the memory copy first.
            val latest = workbenchReads.get(key) ?: return@launch
            if (workbenchScope(connector) != scopeId) return@launch
            runCatching { workbenchHistory.saveHead(scopeId, head, latest) }
                .onFailure { Log.w(LOG_TAG, "Unable to keep the workbench page", it) }
        }
    }

    /** Bound to the computer selected when the workbench opened, including every transfer chunk. */
    suspend fun mobileWorkbench(connector: String?, method: String, route: String, body: JSONObject): String = withContext(Dispatchers.IO) {
        require(!connector.isNullOrBlank()) { "请先选择工作台所在的电脑" }
        // Opened while the app is still starting: wait for the connection instead of reporting it as lost.
        if (method == "GET" && cacheableWorkbenchRead(route)) withTimeoutOrNull(8_000) {
            if (usingV2()) _account.first { it != null }
            _connection.first { it == ConnectionState.Online }
        }
        if (usingV2() && _account.value?.canWrite != true) error(readOnlyReason())
        val historical = (method == "GET" || method == "CACHE") && workbenchHistoryFields(route) != null
        val historyScope = if (historical) workbenchScope(connector) else ""
        val historyKeys = if (historyScope.isNotEmpty()) workbenchHistory.pageKeys(connector, route) else emptyMap()
        val pageStarted = android.os.SystemClock.elapsedRealtime()
        if (method == "CACHE") {
            val preview = workbenchHistory.read(historyScope, route, historyKeys)
            if (preview != null && historyScope == workbenchScope(connector) && historyKeys == workbenchHistory.pageKeys(connector, route)) {
                val source = if (preview.fromMemory) "memory" else "disk"
                Log.d(LOG_TAG, "older workbench history $source ms=${android.os.SystemClock.elapsedRealtime() - pageStarted}")
                return@withContext preview.response
            }
            if (historical) Log.d(LOG_TAG, "older workbench history cache miss")
            return@withContext "{\"value\":null}"
        }
        check(_connection.value == ConnectionState.Online) { "电脑未连接" }
        suspend fun call(args: JSONObject): JSONObject {
            args.put("claudeEnabled", _claudeConsent.value.enabled)
            return commandResult(requestCommand("file.workbench", null, args, 90_000, connector))
        }
        val readScope = if (method == "GET" && cacheableWorkbenchRead(route)) workbenchScope(connector) else ""
        fun rememberRead(value: String): String {
            if (route.startsWith("/workbench/events?") && value.contains("\"fullHistory\"")) {
                val events = JSONObject(value).optJSONObject("value")?.optJSONArray("events")
                for (i in 0 until (events?.length() ?: 0)) {
                    val event = events?.optJSONObject(i) ?: continue
                    val details = event.optJSONObject("payload") ?: continue
                    val id = event.optString("threadId").ifBlank { details.optString("threadId") }
                    if (event.optString("type") == "history.updated" && details.optBoolean("fullHistory") && id.isNotBlank()) {
                        workbenchHistory.invalidate(connector, id, details.optLong("updatedAt"))
                    }
                }
            }
            if (readScope.isNotEmpty() && value.length <= 1_500_000 && workbenchScope(connector) == readScope) {
                keepWorkbenchHead(connector, readScope, workbenchHeadKey(route)!!, value)
            }
            if (historyScope.isNotEmpty() && workbenchScope(connector) == historyScope) {
                check(historyKeys == workbenchHistory.pageKeys(connector, route)) { "对话历史已更新，请重新加载" }
                Log.d(LOG_TAG, "older workbench history computer ms=${android.os.SystemClock.elapsedRealtime() - pageStarted}")
                try { workbenchHistory.save(historyScope, route, value, historyKeys) }
                catch (failure: Exception) { Log.w(LOG_TAG, "Unable to cache workbench history", failure) }
            }
            return value
        }
        val args = JSONObject().put("method", method).put("route", route)
        val result = if (route == "/workbench/attachments" && body.optString("dataUrl").length > 98304) {
            val bytes = body.toString().toByteArray()
            val transfer = call(JSONObject().put("part","upload").put("size",bytes.size)).getString("id")
            var offset = 0
            while (offset < bytes.size) {
                val count = minOf(98304, bytes.size - offset)
                val chunk = android.util.Base64.encodeToString(bytes, offset, count, android.util.Base64.NO_WRAP)
                offset = call(JSONObject().put("id",transfer).put("part","append").put("offset",offset).put("chunk",chunk)).getInt("offset")
            }
            call(JSONObject().put("part","finish").put("id",transfer))
        } else call(args.put("body", body))
        // Wrap all JSON types for the WebView, including null and arrays.
        if (result.has("value")) return@withContext rememberRead(result.toString())
        val size = result.getInt("size")
        require(size in 1..32*1024*1024)
        val packed = java.io.ByteArrayOutputStream(size)
        packed.write(android.util.Base64.decode(result.getString("gzip"), android.util.Base64.DEFAULT))
        while (packed.size() < size) {
            val next = call(JSONObject().put("part","read").put("id",result.getString("id")).put("offset",packed.size()))
            val bytes = android.util.Base64.decode(next.getString("chunk"), android.util.Base64.DEFAULT)
            require(bytes.isNotEmpty() && bytes.size <= size - packed.size())
            packed.write(bytes)
        }
        java.util.zip.GZIPInputStream(packed.toByteArray().inputStream()).bufferedReader().use { rememberRead("{\"value\":" + it.readText() + "}") }
    }

    /** Only the owning computer can resolve the image in this thread's live queue. */
    suspend fun loadQueuedImage(threadId: String, queueId: String, attachmentIndex: Int): HistoryImage = withContext(Dispatchers.IO) {
        val ref = "queue-image:${Uri.encode(queueId)}:$attachmentIndex"
        val route = Uri.Builder().path("/workbench/image").appendQueryParameter("threadId", threadId)
            .appendQueryParameter("ref", ref).build().toString()
        val response = JSONObject(mobileWorkbench(targetConnectorForThread(threadId), "GET", route, JSONObject())).getJSONObject("value")
        val data = response.getString("dataUrl")
        require(data.startsWith("data:image/", ignoreCase = true)) { "图片预览不可用" }
        HistoryImage(data, response.optString("mimeType"))
    }

    /** Phone command line (phone-shell-2026-11.md): the computer decides whether this phone may. */
    suspend fun shellCommand(action: String, threadId: String, args: JSONObject): JSONObject {
        if (usingV2() && _account.value?.canWrite != true) error(readOnlyReason())
        val connector = targetConnectorForThread(threadId)
        val version = connector?.let { _connectorCompatibility.value[it]?.version }
        if (version != null && compareVersionNames(version, "0.3.14") < 0) error("在电脑上运行命令需要电脑连接器 0.3.14 或更高版本，请先更新电脑端")
        args.put("threadId", threadId).put("phoneName", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
        return commandResult(requestCommand(action, threadId, args, timeoutMs = 20_000, targetConnector = connector))
    }

    fun computerNameForThread(threadId: String): String =
        targetConnectorForThread(threadId)?.let { id -> _devices.value.firstOrNull { it.id == id }?.name } ?: "这台电脑"

    private suspend fun requestCommand(action: String, threadId: String?, args: JSONObject, timeoutMs: Long = 60_000, targetConnector: String? = null): JSONObject {
        // A superseded search may receive a late error after its pending entry is gone.
        val id = (if (action == "file.historySearch") "search-" else "") + UUID.randomUUID()
        val deferred = CompletableDeferred<JSONObject>(); pendingRequests[id] = deferred
        // withTimeoutOrNull, not catching the timeout: an outer timeout or a
        // cancellation still has to cancel the caller.
        try { sendCommand(id, action, threadId, args, targetConnector); return withTimeoutOrNull(timeoutMs) { deferred.await() } ?: throw CommandTimeoutException(timeoutMs) }
        finally { pendingRequests.remove(id); pendingActions.remove(id) }
    }

    private fun failPendingRequests(reason: String) {
        val failure = IOException(reason.ifBlank { "连接已中断" })
        accountSky.disconnect(failure)
        pendingRequests.entries.forEach { (id, deferred) ->
            if (pendingRequests.remove(id, deferred)) {
                pendingActions.remove(id)
                deferred.completeExceptionally(failure)
            }
        }
    }

    // Images kept on the computer instead of inside history rows: Claude tool
    // screenshots (claude.image) and, from connector 0.2.187, Codex screenshots
    // and generated pictures stored by content hash (history.image). Fetched
    // only when shown or tapped; the last few stay in memory and content-hash
    // images also on disk, so reopening a conversation does not fetch them again.
    private val claudeImages = object : LinkedHashMap<String, HistoryImage>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, HistoryImage>) = size > 24
    }
    private val historyImageDir by lazy { File(context.cacheDir, "history-images") }

    private fun imageCacheKey(threadId: String, ref: String) = if (isStoredImageRef(ref)) ref else "$threadId|$ref"

    fun cachedClaudeImage(threadId: String, ref: String): HistoryImage? = synchronized(claudeImages) { claudeImages[imageCacheKey(threadId, ref)] }

    /** A content-hash image already on this phone's disk, without asking the computer. */
    suspend fun diskCachedImage(threadId: String, ref: HistoryImageRef): HistoryImage? = withContext(Dispatchers.IO) {
        cachedClaudeImage(threadId, ref.ref)?.let { return@withContext it }
        if (!isStoredImageRef(ref.ref)) return@withContext null
        val file = File(historyImageDir, ref.ref)
        if (!file.isFile) return@withContext null
        val bytes = runCatching { file.readBytes() }.getOrNull() ?: return@withContext null
        // A damaged or partial file is fetched again.
        if (sha256Hex(bytes) != ref.ref) { file.delete(); return@withContext null }
        file.setLastModified(System.currentTimeMillis())
        val image = HistoryImage("data:${ref.mimeType};base64," + Base64.encodeToString(bytes, Base64.NO_WRAP), ref.mimeType)
        synchronized(claudeImages) { claudeImages[ref.ref] = image }
        image
    }

    suspend fun loadClaudeImage(threadId: String, ref: HistoryImageRef): HistoryImage = withContext(Dispatchers.IO) {
        diskCachedImage(threadId, ref)?.let { return@withContext it }
        val stored = isStoredImageRef(ref.ref)
        val bytes = java.io.ByteArrayOutputStream()
        var offset = 0L; var mimeType = ref.mimeType
        do {
            val response = requestCommand(if (stored) "history.image" else "claude.image", threadId,
                JSONObject().put("threadId", threadId).put("ref", ref.ref).put("offset", offset).put("size", 512 * 1024))
            check(response.optBoolean("ok")) { response.optString("error", "图片加载失败") }
            val result = commandResult(response)
            val chunk = Base64.decode(result.getString("data"), Base64.DEFAULT)
            bytes.write(chunk); offset += chunk.size
            mimeType = result.optString("mimeType", mimeType).takeIf { it.startsWith("image/") } ?: mimeType
            val done = result.optBoolean("eof") || chunk.isEmpty()
        } while (!done)
        val raw = bytes.toByteArray()
        if (stored) {
            check(sha256Hex(raw) == ref.ref) { "图片传输不完整，请重试" }
            runCatching { saveHistoryImage(ref.ref, raw) }.onFailure { Log.w(LOG_TAG, "history image not cached: " + it.message) }
        }
        val image = HistoryImage("data:$mimeType;base64," + Base64.encodeToString(raw, Base64.NO_WRAP), mimeType)
        synchronized(claudeImages) { claudeImages[imageCacheKey(threadId, ref.ref)] = image }
        image
    }

    private fun saveHistoryImage(ref: String, bytes: ByteArray) {
        historyImageDir.mkdirs()
        val temp = File(historyImageDir, "$ref.part")
        temp.writeBytes(bytes)
        if (!temp.renameTo(File(historyImageDir, ref))) { temp.delete(); return }
        // Keep the cache under HISTORY_IMAGE_CACHE_BYTES, dropping the least recently used.
        val files = historyImageDir.listFiles()?.filter { it.isFile && !it.name.endsWith(".part") } ?: return
        var total = files.sumOf { it.length() }
        if (total <= HISTORY_IMAGE_CACHE_BYTES) return
        for (file in files.sortedBy { it.lastModified() }) {
            if (total <= HISTORY_IMAGE_CACHE_BYTES * 3 / 4) break
            if (file.name == ref) continue
            total -= file.length(); file.delete()
        }
    }

    fun listFiles(path: String = "") { runCatching { command("file.list", null, JSONObject().put("path", path).put("limit", 100)) }.onFailure { _message.value = it.message } }

    private fun fetchedAccountScope(): String = fetchedAccountScope(crypto.server(), crypto.accountId())

    // A cached path is only reusable within the same account and computer.
    // Old downloads lacked that identity; they remain in the files list but
    // are never silently attributed to whichever computer happens to be selected.
    private fun fetchedConnector(threadId: String?): String? = targetConnectorForThread(threadId)
        ?: _devices.value.filter { !it.revoked && it.type.equals("connector", true) }.singleOrNull()?.id

    private fun fetchedScope(threadId: String?): String? = fetchedFileScope(fetchedAccountScope(), fetchedConnector(threadId))

    fun cachedComputerFile(path: String, threadId: String? = null): File? {
        return findFetchedCopy(fetchedRoot(), path, fetchedScope(threadId), FETCHED_META)
    }

    /**
     * The cached copy if the computer's file has not changed since it was
     * fetched, or if the computer cannot be asked right now (the copy is still
     * readable offline); null when it has changed and must be fetched again.
     * One 1-byte read reports the file's size and modification time. [onGone]:
     * the computer answered that the file is no longer there; the copy is all that is left.
     */
    suspend fun currentCachedComputerFile(path: String, threadId: String? = null, onGone: () -> Unit = {}): File? = withContext(Dispatchers.IO) {
        val cached = cachedComputerFile(path, threadId) ?: return@withContext null
        if (editableDocument(cached.name) && documentOriginal(cached).isFile) return@withContext cached
        val meta = runCatching { JSONObject(File(cached.parentFile, FETCHED_META).readText()) }.getOrNull()
        val remote = runCatching {
            val response = requestCommand("file.read", threadId, JSONObject().put("path", path).put("offset", 0).put("size", 1).put("binary", true),
                FRESHNESS_TIMEOUT_MS, fetchedConnector(threadId))
            commandResult(response)
        }.getOrElse { error ->
            Log.i(LOG_TAG, "cached file kept, computer not asked: ${error.message}")
            if (computerFileGone(error.message)) onGone()
            return@withContext cached
        }
        val current = fetchedCopyIsCurrent(
            cached.length(),
            meta?.optLong("total", -1)?.takeIf { it >= 0 },
            meta?.optLong("modifiedAt", 0)?.takeIf { it > 0 },
            meta?.optLong("fetchedAt", 0)?.takeIf { it > 0 },
            remote.optLong("total", -1),
            remote.optLong("modifiedAt", 0).takeIf { it > 0 },
        )
        if (!current) Log.i(LOG_TAG, "cached file changed on the computer, fetching again")
        cached.takeIf { current }
    }

    private val fetchedLocks = Array(32) { Mutex() }

    internal fun computerFileTransferKey(path: String, threadId: String?): String? =
        fetchedScope(threadId)?.let { fetchedFileKey(it, path) }

    internal fun cancelComputerFileTransfer(path: String, threadId: String?) {
        computerFileTransferKey(path, threadId)?.let(fileTransfers::cancel)
    }

    /** Page observers can come and go while one account/computer/path fetch continues. */
    suspend fun fetchComputerFile(path: String, threadId: String? = null, force: Boolean = false, maxBytes: Long = Long.MAX_VALUE,
        expectedScope: String? = null, progress: (Long, Long) -> Unit = { _, _ -> }): File {
        val key = computerFileTransferKey(path, threadId) ?: error("暂时无法确认文件来自哪台电脑")
        if (expectedScope != null) check(fetchedScope(threadId) == expectedScope) { "请切回文档所属电脑以加载文件" }
        // A size-limited image request must not change the outcome of a user-initiated file download.
        val transferKey = if (maxBytes == Long.MAX_VALUE) key else "$key:bounded:$maxBytes"
        val file = fileTransfers.await(transferKey, progress) { update ->
            check(computerFileTransferKey(path, threadId) == key) { "电脑或账号已切换，请重新打开文件" }
            fetchComputerFileOnce(path, threadId, force, maxBytes, expectedScope, update)
        }
        check(file.length() <= maxBytes) { "图片过大，无法在文档中预览" }
        return file
    }

    /** Fetch once per account/computer/path; explicit refresh replaces the local copy. */
    private suspend fun fetchComputerFileOnce(path: String, threadId: String?, force: Boolean, maxBytes: Long, expectedScope: String?, progress: (Long, Long) -> Unit): File = withContext(Dispatchers.IO) {
        val connector = fetchedConnector(threadId) ?: error("暂时无法确认文件来自哪台电脑")
        val scope = fetchedScope(threadId) ?: error("暂时无法确认文件来自哪台电脑")
        if (expectedScope != null) check(scope == expectedScope) { "请切回文档所属电脑以加载文件" }
        val accountScope = fetchedAccountScope()
        val key = fetchedFileKey(scope, path)
        val lock = fetchedLocks[(key.hashCode() and Int.MAX_VALUE) % fetchedLocks.size]
        lock.withLock {
            check(fetchedScope(threadId) == scope && fetchedAccountScope() == accountScope) { "电脑或账号已切换，请重新打开文件" }
            if (force && editableDocument(path)) check(!documentBackup(File(fetchedRoot(), key)).isFile) {
                "手机有未回传的修改，请先回传或在编辑页放弃手机修改"
            }
            if (!force) cachedComputerFile(path, threadId)?.let {
                check(it.length() <= maxBytes) { "图片过大，无法在文档中预览" }
                return@withLock it
            }
            val rawName = computerFileName(path).ifBlank { "file" }
            check(rawName !in setOf(".", "..", FETCHED_META)) { "文件名不可用" }
            val name = clampCacheFileName(rawName, 240)
            val folder = File(fetchedRoot(), key).apply { mkdirs() }
            val target = File(folder, name); val partial = File(folder, "$name.part"); val record = File(folder, PARTIAL_META)
            // A download that stopped earlier (timeout, lost connection, cancel,
            // app closed) continues from its last complete batch instead of byte 0.
            val saved = if (partial.isFile) runCatching { parsePartialFetchRecord(record.readText()) }.getOrNull() else null
            var keepPartial = true
            try {
                val firstStarted = System.nanoTime()
                var start = saved?.received?.takeIf { it > 0 && it <= partial.length() } ?: 0L
                var first = readComputerChunkRetrying(path, start, threadId, scope, connector)
                if (start > 0 && partialResumeOffset(saved, path, scope, name, partial.length(), first.total, first.modifiedAt) != start) {
                    Log.i(LOG_TAG, "partial download no longer matches the computer's file, starting over")
                    start = 0
                    first = readComputerChunkRetrying(path, 0, threadId, scope, connector)
                }
                if (start == 0L) { partial.delete(); record.delete() }
                else Log.i(LOG_TAG, "continuing partial download at ${start / 1024} KB of ${first.total / 1024} KB")
                val firstMillis = ((System.nanoTime() - firstStarted) / 1_000_000).coerceAtLeast(1)
                val total = first.total
                check(total >= 0 && start + first.bytes.size.toLong() <= total) { "电脑返回的文件长度不正确" }
                check(total <= maxBytes) { "图片过大，无法在文档中预览" }
                var received = start + first.bytes.size.toLong()
                val resumable = first.modifiedAt > 0
                fun remember(done: Long) {
                    if (resumable) runCatching { record.writeText(partialFetchRecordJson(
                        PartialFetchRecord(path, scope, name, total, first.modifiedAt, done, System.currentTimeMillis()))) }
                }
                java.io.RandomAccessFile(partial, "rw").use { output ->
                    output.seek(start); output.write(first.bytes); progress(received, total)
                    remember(received)
                    val step = first.bytes.size.toLong()
                    if (!first.eof && step > 0) {
                        val writeLock = Mutex()
                        var nextOffset = start + step
                        var parallel = computerFetchParallelism(step, firstMillis)
                        while (nextOffset < total) {
                            val offsets = computerChunkOffsets(nextOffset, total, step, parallel)
                            val batchStarted = System.nanoTime()
                            var batchBytes = 0L
                            kotlinx.coroutines.coroutineScope {
                                offsets.map { offset -> async {
                                    val chunk = readComputerChunkRetrying(path, offset, threadId, scope, connector)
                                    if (chunk.total != total || (chunk.modifiedAt > 0 && chunk.modifiedAt != first.modifiedAt))
                                        throw ComputerFileChangedException("文件在取回过程中被修改了，请重试")
                                    if (chunk.bytes.size.toLong() != minOf(step, total - offset)) throw ComputerFileChangedException("文件分片不完整，请重试")
                                    writeLock.withLock { output.seek(offset); output.write(chunk.bytes); received += chunk.bytes.size; batchBytes += chunk.bytes.size; progress(received, total) }
                                } }.awaitAll()
                            }
                            nextOffset = offsets.last() + minOf(step, total - offsets.last())
                            // Every chunk below nextOffset is written: a later attempt starts here.
                            remember(nextOffset)
                            val elapsed = ((System.nanoTime() - batchStarted) / 1_000_000).coerceAtLeast(1)
                            parallel = computerFetchParallelism(batchBytes, elapsed)
                        }
                    }
                }
                check(fetchedScope(threadId) == scope && fetchedAccountScope() == accountScope) { "电脑或账号已切换，请重新打开文件" }
                if (received != total) throw ComputerFileChangedException("文件没有完整取回，请重试")
                // Do not remove the old cached copy until the replacement is complete.
                runCatching { android.system.Os.rename(partial.absolutePath, target.absolutePath) }
                    .getOrElse { error("保存文件失败：${it.message.orEmpty()}") }
                File(folder, FETCHED_META).writeText(JSONObject().put("path", path).put("name", name)
                    .put("scope", scope).put("accountScope", accountScope).put("threadId", threadId)
                    .put("fetchedAt", System.currentTimeMillis()).put("total", total)
                    .apply { if (first.modifiedAt > 0) put("modifiedAt", first.modifiedAt) }.toString())
                keepPartial = false
                target
            } catch (error: ComputerFileChangedException) {
                keepPartial = false
                throw error
            } finally {
                if (!keepPartial || !record.isFile) { partial.delete(); record.delete() }
            }
        }
    }

    private suspend fun <T> withDocument(
        view: ComputerFileView, block: suspend (String, JSONObject) -> T,
    ): T = withContext(Dispatchers.IO) {
        val connector = fetchedConnector(view.threadId) ?: error("请切回文档所属电脑")
        val scope = fetchedScope(view.threadId) ?: error("无法确认文档所属电脑")
        val key = fetchedFileKey(scope, view.path)
        fetchedLocks[(key.hashCode() and Int.MAX_VALUE) % fetchedLocks.size].withLock {
            val file = view.file
            check(file.parentFile == File(fetchedRoot(), key) && editableDocument(file.name) &&
                connector == fetchedConnector(view.threadId) && scope == fetchedScope(view.threadId)) {
                "请切回文档所属账号和电脑，或重新从电脑取回"
            }
            val meta = JSONObject(File(file.parentFile, FETCHED_META).readText())
            check(meta.optString("accountScope") == fetchedAccountScope() && meta.optString("name") == file.name &&
                fetchedFileMatches(view.path, scope, meta.optString("path"), meta.optString("scope"))) {
                "无法确认文档来源，请重新取回"
            }
            block(connector, meta)
        }
    }

    internal suspend fun openDocumentEdit(view: ComputerFileView) =
        withDocument(view) { _, _ -> readDocumentEdit(view.file) }

    internal suspend fun saveDocumentEdit(view: ComputerFileView, edit: DocumentEdit, text: String) =
        withDocument(view) { _, _ -> saveLocalDocument(view.file, edit, text) }

    internal suspend fun discardDocumentEdit(view: ComputerFileView, edit: DocumentEdit) =
        withDocument(view) { _, _ -> restoreDocument(view.file, edit) }

    internal suspend fun uploadDocumentEdit(view: ComputerFileView, edit: DocumentEdit) =
        withDocument(view) { connector, meta ->
            fun checkOwner() {
                check(fetchedAccountScope() == meta.optString("accountScope") &&
                    fetchedFileScope(fetchedAccountScope(), connector) == meta.optString("scope") &&
                    fetchedConnector(view.threadId) == connector &&
                    _selectedConnectorId.value?.takeIf { it.isNotBlank() }?.let { it == connector } != false) {
                    "请切回文档所属账号和电脑再回传"
                }
            }
            val reply = returnDocument(view.file, view.path, connector, edit) { packet ->
                checkOwner()
                check(_connection.value == ConnectionState.Online) { "电脑未连接，修改已保存在手机，连接后再回传" }
                val response = requestCommand("file.document.save", null, packet, 30_000, connector)
                val error = response.optString("error")
                if (!response.optBoolean("ok", true) && (error.contains("unsupported", true) ||
                        error.contains("不支持的操作") || error.contains("file.document.save"))) {
                    error("电脑连接器暂不支持回传，请更新电脑端。手机副本已保留")
                }
                commandResult(response)
            }
            checkOwner()
            finishDocumentReturn(view.file, edit, File(view.file.parentFile, FETCHED_META), meta, reply)
        }

    /** Reuse only the document's own account/computer cache, even after the selected computer changes. */
    suspend fun fetchDocumentResource(document: File, path: String, threadId: String?): File = withContext(Dispatchers.IO) {
        check(document.isFile && document.parentFile?.parentFile == fetchedRoot()) { "文档来源无法确认，请重新取回文档" }
        val meta = runCatching { JSONObject(File(document.parentFile, FETCHED_META).readText()) }.getOrNull()
            ?: error("文档来源无法确认，请重新取回文档")
        val scope = trustedMarkdownDocumentScope(meta.optString("scope"), meta.optString("accountScope"), fetchedAccountScope())
            ?: error("文档来源无法确认，请重新取回文档")
        findFetchedCopy(fetchedRoot(), path, scope, FETCHED_META)?.let {
            check(it.length() <= MAX_MARKDOWN_IMAGE_BYTES) { "图片过大，无法在文档中预览" }
            return@withContext it
        }
        check(canFetchMarkdownCompanion(scope, fetchedScope(threadId))) { "请切回文档所属电脑以加载文件" }
        fetchComputerFile(path, threadId, maxBytes = MAX_MARKDOWN_IMAGE_BYTES, expectedScope = scope)
    }

    private class ComputerChunk(val bytes: ByteArray, val total: Long, val eof: Boolean, val modifiedAt: Long = 0)

    /** Ask the computer for (or about) a small copy of a big video; see the connector's video-previews.js. */
    internal suspend fun videoPreviewStatus(path: String, threadId: String?): VideoPreviewReply = withContext(Dispatchers.IO) {
        val connector = fetchedConnector(threadId) ?: error("暂时无法确认文件来自哪台电脑")
        parseVideoPreviewReply(commandResult(requestCommand("file.videoPreview", threadId, JSONObject().put("path", path), 20_000, connector)))
    }

    /** A chunk that times out or hits a dropped connection is asked for again before the download stops. */
    private suspend fun readComputerChunkRetrying(path: String, offset: Long, threadId: String?, expectedScope: String?, connector: String?): ComputerChunk {
        var attempt = 1
        while (true) {
            try { return readComputerChunk(path, offset, threadId, expectedScope, connector) }
            catch (error: Exception) {
                if (!shouldRetryComputerChunk(error, attempt)) throw error
                Log.i(LOG_TAG, "file chunk at ${offset / 1024} KB failed (attempt $attempt): ${error.message}")
                kotlinx.coroutines.delay(computerChunkRetryDelayMs(attempt))
                attempt += 1
            }
        }
    }

    private suspend fun readComputerChunk(path: String, offset: Long, threadId: String? = null, expectedScope: String? = null, connector: String? = null): ComputerChunk = fileChunkSlots.withPermit {
        if (expectedScope != null) check(fetchedScope(threadId) == expectedScope) { "电脑或账号已切换，请重新打开文件" }
        val response = requestCommand("file.read", threadId, JSONObject().put("path", path).put("offset", offset).put("size", FETCH_CHUNK).put("binary", true), FETCH_CHUNK_TIMEOUT_MS, connector)
        val result = commandResult(response)
        val bytes = response.opt(FILE_BLOB_FIELD) as? ByteArray ?: Base64.decode(result.optString("data"), Base64.DEFAULT)
        ComputerChunk(bytes, result.optLong("total", offset + bytes.size), result.optBoolean("eof") || bytes.isEmpty(), result.optLong("modifiedAt", 0))
    }

    private fun fetchedRoot() = File(context.filesDir, "fetched")

    /** A partial download nobody came back for in a week is removed so it does not hold phone storage. */
    private fun sweepStalePartials(now: Long = System.currentTimeMillis()) {
        fetchedRoot().listFiles().orEmpty().forEach { folder ->
            val record = File(folder, PARTIAL_META).takeIf { it.isFile } ?: return@forEach
            if (now - record.lastModified() < PARTIAL_FETCH_MAX_AGE_MS) return@forEach
            folder.listFiles().orEmpty().filter { it.name.endsWith(".part") }.forEach { it.delete() }
            record.delete()
            if (folder.listFiles().isNullOrEmpty()) folder.delete()
        }
    }

    /** Keep pre-upgrade downloads visible; only scoped entries are auto-reused. */
    fun fetchedFiles(): List<FetchedFile> = fetchedRoot().also { runCatching { sweepStalePartials() } }.listFiles().orEmpty().mapNotNull { folder ->
        val meta = runCatching { JSONObject(File(folder, FETCHED_META).readText()) }.getOrNull() ?: return@mapNotNull null
        val accountScope = meta.optString("accountScope")
        if (accountScope.isNotEmpty() && accountScope != fetchedAccountScope()) return@mapNotNull null
        val name = meta.optString("name")
        if (name.isBlank() || name in setOf(".", "..", FETCHED_META) || name != computerFileName(name)) return@mapNotNull null
        val file = File(folder, name).takeIf { it.isFile } ?: return@mapNotNull null
        FetchedFile(file, meta.optString("path"), meta.optLong("fetchedAt", file.lastModified()),
            meta.optString("threadId").takeIf { it.isNotBlank() && it != "null" }, meta.optString("scope").isBlank(),
            editableDocument(name) && documentOriginal(file).isFile)
    }.sortedByDescending { it.fetchedAt }

    fun legacyComputerFile(path: String): File? = fetchedFiles().firstOrNull { it.legacy && it.path == path }?.file

    /** Adopt a legacy copy only after the user confirms its source computer. */
    suspend fun adoptLegacyComputerFile(path: String, oldFile: File, threadId: String?): File = withContext(Dispatchers.IO) {
        val scope = fetchedScope(threadId) ?: error("暂时无法确认文件来自哪台电脑")
        val account = fetchedAccountScope()
        val key = fetchedFileKey(scope, path)
        fetchedLocks[(key.hashCode() and Int.MAX_VALUE) % fetchedLocks.size].withLock {
            cachedComputerFile(path, threadId)?.let { return@withLock it }
            check(fetchedScope(threadId) == scope && oldFile.isFile && oldFile.parentFile?.parentFile == fetchedRoot()) { "本机副本已不存在，请重新取回" }
            val oldFolder = oldFile.parentFile ?: error("本机副本不可用")
            val meta = runCatching { JSONObject(File(oldFolder, FETCHED_META).readText()) }.getOrNull() ?: error("本机副本记录不可用")
            check(meta.optString("scope").isBlank() && meta.optString("path") == path && meta.optString("name") == oldFile.name) { "本机副本来源不匹配" }
            val target = File(fetchedRoot(), key)
            check(!target.exists() && oldFolder.renameTo(target)) { "无法整理本机副本，请从已取回文件中打开" }
            val updated = meta.put("scope", scope).put("accountScope", account).put("threadId", threadId)
            val temporary = File(target, "$FETCHED_META.tmp")
            temporary.writeText(updated.toString())
            android.system.Os.rename(temporary.absolutePath, File(target, FETCHED_META).absolutePath)
            check(fetchedScope(threadId) == scope && fetchedAccountScope() == account) { "电脑或账号已切换，请重新打开文件" }
            File(target, oldFile.name)
        }
    }

    fun deleteFetched(file: File) { file.parentFile?.takeIf { it.parentFile == fetchedRoot() }?.deleteRecursively() }

    fun clearFetched() {
        // Saved local changes are user data, not disposable downloads.
        fetchedRoot().listFiles().orEmpty().filterNot { documentBackup(it).isFile }.forEach { it.deleteRecursively() }
        File(context.cacheDir, "opened").deleteRecursively()
    }

    suspend fun download(path: String) = withContext(Dispatchers.IO) {
        val directory = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir
        val rawName = computerFileName(path).takeIf { it.isNotBlank() && it !in setOf(".", "..") } ?: "download.bin"
        val target = uniqueFile(directory, clampCacheFileName(rawName, 240))
        try {
            FileOutputStream(target).use { output ->
                var offset = 0L
                do {
                    val chunk = readComputerChunk(path, offset)
                    output.write(chunk.bytes); offset += chunk.bytes.size
                } while (!chunk.eof)
            }
        } catch (error: Throwable) {
            runCatching { target.delete() }
            throw error
        }
        showToast("已下载到 ${target.absolutePath}")
    }

    /**
     * A picked photo is shrunk before upload (long edge 2048 px, JPEG), so it
     * stays well under Claude's per-image limit and uploads quickly over the
     * relay. Falls back to the original file when it cannot be decoded.
     */
    suspend fun compressImage(uri: Uri): Uri = withContext(Dispatchers.IO) {
        runCatching {
            val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
            context.contentResolver.openInputStream(uri).use { android.graphics.BitmapFactory.decodeStream(it, null, bounds) }
            val longEdge = maxOf(bounds.outWidth, bounds.outHeight)
            require(longEdge > 0)
            var sample = 1; while (longEdge / (sample * 2) >= 2048) sample *= 2
            val decoded = context.contentResolver.openInputStream(uri).use {
                android.graphics.BitmapFactory.decodeStream(it, null, android.graphics.BitmapFactory.Options().apply { inSampleSize = sample })
            } ?: error("decode failed")
            val rotation = context.contentResolver.openInputStream(uri).use { input ->
                when (androidx.exifinterface.media.ExifInterface(requireNotNull(input)).getAttributeInt(androidx.exifinterface.media.ExifInterface.TAG_ORIENTATION, 1)) {
                    androidx.exifinterface.media.ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                    androidx.exifinterface.media.ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                    androidx.exifinterface.media.ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                    else -> 0f
                }
            }
            val scale = minOf(1f, 2048f / maxOf(decoded.width, decoded.height))
            val matrix = android.graphics.Matrix().apply { postScale(scale, scale); postRotate(rotation) }
            val bitmap = if (scale < 1f || rotation != 0f) android.graphics.Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true) else decoded
            val dir = java.io.File(context.cacheDir, "upload-images").apply { mkdirs() }
            dir.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86_400_000L }?.forEach { it.delete() }
            val out = java.io.File(dir, "image-" + java.text.SimpleDateFormat("MMdd-HHmmss", java.util.Locale.US).format(java.util.Date()) + "-" + UUID.randomUUID().toString().take(4) + ".jpg")
            out.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 85, it) }
            Uri.fromFile(out)
        }.getOrElse { uri }
    }

    private fun readAttachmentMetadata(uri: Uri, fallbackName: String? = null, fallbackMimeType: String? = null): Triple<String, Long, String?> {
        val metadata = if (uri.scheme == "file") uri.path?.let { java.io.File(it) }?.let { it.name to it.length() } ?: ((fallbackName ?: "attachment.bin") to 0L)
        else runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) (if (cursor.isNull(0)) "" else cursor.getString(0).orEmpty()) to if (cursor.isNull(1)) 0L else cursor.getLong(1) else null
            }
        }.getOrNull() ?: ((fallbackName ?: "attachment.bin") to 0L)
        val name = metadata.first.ifBlank { fallbackName?.takeIf { it.isNotBlank() } ?: "attachment.bin" }
        val mimeType = (if (uri.scheme == "file" && name.endsWith(".jpg", ignoreCase = true)) "image/jpeg"
            else runCatching { context.contentResolver.getType(uri) }.getOrNull())
            ?.takeIf { it.isNotBlank() } ?: fallbackMimeType
        return Triple(name, metadata.second, mimeType)
    }

    private fun canOpenLocalAttachment(uri: Uri): Boolean = runCatching {
        if (uri.scheme == "file") {
            val file = uri.path?.let { java.io.File(it) } ?: return@runCatching false
            file.isFile && file.canRead() && file.length() > 0L
        } else {
            context.contentResolver.openInputStream(uri)?.use { true } ?: false
        }
    }.getOrDefault(false)

    private suspend fun uploadAttachmentDirect(
        uri: Uri,
        threadId: String,
        id: String = UUID.randomUUID().toString(),
        fallbackName: String? = null,
        fallbackMimeType: String? = null,
        targetConnector: String? = targetConnectorForThread(threadId),
        isCurrent: () -> Boolean = { true },
    ): AttachmentUpload = withContext(Dispatchers.IO) {
        val ticket = sessionSnapshotGuard.capture()
        suspend fun uploadCommand(action: String, args: JSONObject, timeout: Long): JSONObject {
            check(sessionSnapshotGuard.isCurrent(ticket)) { "账号已切换，请重新上传附件" }
            if (action != "file.upload.abort") check(isCurrent()) { "消息状态已变化，已停止上传" }
            return requestCommand(action, threadId, args, timeout, targetConnector)
        }
        val (name, size, mimeType) = readAttachmentMetadata(uri, fallbackName, fallbackMimeType)
        require(size <= MAX_ATTACHMENT_BYTES) { "附件超过 25 MB 限制" }
        Log.i(LOG_TAG, "attachment upload start name=$name size=$size thread=$threadId")
        withTimeout(UPLOAD_OPERATION_TIMEOUT_MS) {
            var lastError: Exception? = null
            repeat(2) { attempt ->
                val uploadId = UUID.randomUUID().toString()
                try {
                    val begun = uploadCommand("file.upload.begin", JSONObject().put("uploadId", uploadId)
                        .put("threadId", threadId).put("name", name).put("mimeType", mimeType), 20_000)
                    Log.i(LOG_TAG, "attachment upload session accepted thread=$threadId")
                    check(begun.optBoolean("ok")) { begun.optString("error", "上传失败") }
                    check(begun.getJSONObject("result").getString("uploadId") == uploadId) { "上传会话不匹配" }
                    var offset = 0L
                    context.contentResolver.openInputStream(uri).use { input ->
                        requireNotNull(input)
                        val buffer = ByteArray(UPLOAD_CHUNK_BYTES)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            var count = try {
                                readStreamWithTimeout(input, UPLOAD_READ_TIMEOUT_MS) { input.read(buffer) }
                            } catch (timeout: TimeoutCancellationException) {
                                currentCoroutineContext().ensureActive()
                                throw IOException("读取附件超时", timeout)
                            }
                            // Some vendor ContentProviders legally return 0
                            // without EOF. Fall back to a one-byte read so a
                            // provider cannot leave the UI in “上传中” forever.
                            if (count == 0) {
                                val single = try {
                                    readStreamWithTimeout(input, UPLOAD_READ_TIMEOUT_MS) { input.read() }
                                } catch (timeout: TimeoutCancellationException) {
                                    currentCoroutineContext().ensureActive()
                                    throw IOException("读取附件超时", timeout)
                                }
                                if (single < 0) break
                                buffer[0] = single.toByte(); count = 1
                            }
                            if (count < 0) break
                            enforceAttachmentChunkLimit(offset, count, MAX_ATTACHMENT_BYTES)
                            val data = Base64.encodeToString(buffer.copyOf(count), Base64.NO_WRAP)
                            val chunk = uploadCommand("file.upload.chunk",
                                JSONObject().put("uploadId", uploadId).put("offset", offset).put("data", data), 20_000)
                            check(chunk.optBoolean("ok")) { chunk.optString("error", "上传失败") }
                            offset += count
                        }
                    }
                    check(offset > 0) { "附件内容为空" }
                    val done = uploadCommand("file.upload.finish", JSONObject().put("uploadId", uploadId).put("omitLocalPath", true), 20_000)
                    check(done.optBoolean("ok")) { done.optString("error", "上传失败") }
                    val result = done.optJSONObject("result") ?: JSONObject()
                    val uploaded = AttachmentUpload(
                        id = id,
                        name = name,
                        localUri = uri.toString(),
                        path = result.optString("path").takeIf { it.isNotBlank() },
                        size = result.optLong("size", size),
                        mimeType = mimeType,
                        state = "uploaded",
                        attachmentId = result.optString("attachmentId").takeIf { it.isNotBlank() },
                    )
                    Log.i(LOG_TAG, "attachment upload complete name=$name size=${uploaded.size}")
                    return@withTimeout uploaded
                } catch (cancelled: CancellationException) {
                    if (relayConnected && _connection.value == ConnectionState.Online) {
                        scope.launch {
                            runCatching { uploadCommand("file.upload.abort", JSONObject().put("uploadId", uploadId), 5_000) }
                        }
                    }
                    throw cancelled
                } catch (error: Exception) {
                    lastError = error
                    if (attempt == 0 && isRetryableTransferFailure(error)) {
                        runCatching { uploadCommand("file.upload.abort", JSONObject().put("uploadId", uploadId), 10_000) }
                        reconnectForTransfer()
                    } else {
                        if (relayConnected && _connection.value == ConnectionState.Online) {
                            runCatching { uploadCommand("file.upload.abort", JSONObject().put("uploadId", uploadId), 5_000) }
                        }
                        throw error
                    }
                }
            }
            throw lastError ?: IOException("上传失败")
        }
    }

    suspend fun upload(uri: Uri, threadId: String) = withContext(Dispatchers.IO) {
        val (name, size, mimeType) = readAttachmentMetadata(uri)
        require(size <= MAX_ATTACHMENT_BYTES) { "附件超过 25 MB 限制" }
        val id = UUID.randomUUID().toString()
        val key = threadId to id
        val task = async(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            uploadAttachmentDirect(uri, threadId, id = id, fallbackName = name, fallbackMimeType = mimeType)
        }
        activeUploadJobs[key] = task
        updateAttachment(threadId, AttachmentUpload(id, name, uri.toString(), size = size, mimeType = mimeType, state = "uploading"))
        try {
            if (key in cancelledAttachmentIds) {
                task.cancel()
                return@withContext
            }
            val uploaded = task.await()
            updateAttachment(threadId, uploaded)
        } catch (cancelled: CancellationException) {
            currentCoroutineContext().ensureActive()
            if (key !in cancelledAttachmentIds) throw cancelled
        } catch (error: Exception) {
            if (key in cancelledAttachmentIds) return@withContext
            Log.e(LOG_TAG, "attachment upload failed name=$name", error)
            updateAttachment(threadId, AttachmentUpload(id, name, uri.toString(), size = size, mimeType = mimeType, state = "failed", error = userFacingUiError(error, "上传失败")))
            throw error
        } finally {
            activeUploadJobs.remove(key, task)
            cancelledAttachmentIds.remove(key)
        }
    }

    private suspend fun waitForConnectorOnline() {
        withTimeout(30_000) {
            while (!relayConnected || _connection.value != ConnectionState.Online) delay(250)
        }
    }

    private suspend fun reconnectForTransfer() {
        if (directMode()) {
            directHeartbeat?.cancel(); directHeartbeat = null
            directWelcome?.cancel(); directWelcome = null
            val stalePeer = directPeer
            directPeer = null
            stalePeer?.close()
            relayConnected = false
            _connection.value = ConnectionState.Offline
            connect()
            waitForConnectorOnline()
            return
        }
        val staleSocket = socket
        socket = null
        relayConnected = false
        connectorWatchdogJob?.cancel()
        _connection.value = ConnectionState.Offline
        staleSocket?.cancel()
        connect()
        waitForConnectorOnline()
    }

    fun removeAttachment(threadId: String, id: String) {
        val key = threadId to id
        val running = activeUploadJobs.remove(key)
        if (running != null) {
            cancelledAttachmentIds.add(key)
            running.cancel()
        }
        _attachments.update { map ->
            val remaining = map[threadId].orEmpty().filterNot { it.id == id }
            if (remaining.isEmpty()) map - threadId else map + (threadId to remaining)
        }
    }

    fun clearAttachments(threadId: String) {
        val keysToCancel = activeUploadJobs.keys.filter { it.first == threadId }
        for (key in keysToCancel) {
            val running = activeUploadJobs.remove(key)
            if (running != null) {
                cancelledAttachmentIds.add(key)
                running.cancel()
            }
        }
        _attachments.update { it - threadId }
    }

    suspend fun loadDraft(threadId: String): String = withContext(Dispatchers.IO) {
        draftMutex.withLock {
            // The emulator can't type Chinese; demo threads start with a ready draft.
            val row = database.cache().draft(threadId) ?: return@withLock if (BuildConfig.DEMO) DemoData.draft(threadId) else ""
            runCatching {
                crypto.decrypt("draft", threadId, threadId, row.nonce, row.ciphertext).optString("text")
            }.getOrDefault("")
        }
    }

    fun saveDraft(threadId: String, text: String) {
        val version = draftVersions.computeIfAbsent(threadId) { AtomicLong() }.incrementAndGet()
        scope.launch {
            draftMutex.withLock {
                if (draftVersions[threadId]?.get() != version) return@withLock
                runCatching {
                    if (text.isEmpty()) {
                        database.cache().deleteDraft(threadId)
                    } else {
                        val encrypted = crypto.encrypt("draft", threadId, threadId, JSONObject().put("text", text))
                        database.cache().putDraft(DraftEntry(threadId, encrypted.first, encrypted.second, System.currentTimeMillis()))
                    }
                }.onFailure { Log.w(LOG_TAG, "draft persistence failed", it) }
            }
        }
    }

    fun clearDraft(threadId: String) = saveDraft(threadId, "")

    private fun updateAttachment(threadId: String, item: AttachmentUpload) {
        val key = threadId to item.id
        _attachments.update { map ->
            if (key in cancelledAttachmentIds) return@update map
            val current = map[threadId].orEmpty().filterNot { it.id == item.id } + item
            map + (threadId to current)
        }
    }

    suspend fun refreshDevices() = withContext(Dispatchers.IO) {
        if (BuildConfig.DEMO) return@withContext
        val sessionTicket = sessionSnapshotGuard.capture()
        val v2 = usingV2()
        val response = if (v2) get("/api/v2/account") else get("/api/v1/devices")
        val rows = response.getJSONArray(if (v2) "devices" else "items"); val result = mutableListOf<DeviceEntry>()
        for (i in 0 until rows.length()) rows.getJSONObject(i).let { result += DeviceEntry(it.getString("id"), it.getString("name"), it.getString("type"), !it.isNull("revokedAt")) }
        sessionSnapshotGuard.publish(sessionTicket) { _devices.value = result; ensureSelectedConnector(result) }
        Unit
    }

    fun currentDeviceId(): String = crypto.deviceId()

    suspend fun revokeDevice(id: String) = withContext(Dispatchers.IO) {
        if (directMode()) { check(id == crypto.deviceId()) { "直连设备请在电脑端断开" }; disconnect(); return@withContext }
        val path = if (usingV2()) "/api/v2/devices/revoke" else "/api/v1/devices/revoke"
        post("${serverUrl()}$path", JSONObject().put("deviceId", id), token()); refreshDevices(); if (usingV2()) refreshAccount()
    }

    suspend fun refreshAccount() = withContext(Dispatchers.IO) {
        if (BuildConfig.DEMO) return@withContext
        val sessionTicket = sessionSnapshotGuard.capture()
        if (!usingV2()) return@withContext
        val response = get("/api/v2/account")
        val profile = response.optJSONObject("profile") ?: JSONObject()
        val entitlements = response.optJSONArray("entitlements")
        val memberships = mutableListOf<MembershipEntry>()
        if (entitlements != null) for (i in 0 until entitlements.length()) entitlements.getJSONObject(i).let { item ->
            memberships += MembershipEntry(item.optString("product"), item.optString("state"),
                item.optString("plan").takeIf(String::isNotBlank), item.optLong("expiresAt").takeIf { value -> value > 0 })
        }
        val devices = response.optJSONArray("devices"); val deviceEntries = mutableListOf<DeviceEntry>()
        if (devices != null) for (i in 0 until devices.length()) devices.getJSONObject(i).let { item ->
            deviceEntries += DeviceEntry(item.getString("id"), item.getString("name"), item.getString("type"), !item.isNull("revokedAt"))
        }
        val effective = response.optJSONObject("effectiveEntitlement") ?: JSONObject()
        sessionSnapshotGuard.publish(sessionTicket) {
            _devices.value = deviceEntries
            ensureSelectedConnector(deviceEntries)
            _account.value = AccountUiState(profile.optString("displayName").ifBlank { "khLink 用户" },
                profile.optString("avatarUrl").takeIf(String::isNotBlank), profile.optString("khQuantSubject"),
                memberships, effective.optString("source", "none"), effective.optBoolean("canWrite"), deviceEntries,
                parseTrafficUsage(effective.optJSONObject("traffic")))
        }
        noteTrafficThresholds(effective.optString("source", "none"), parseTrafficUsage(effective.optJSONObject("traffic")))
        Unit
    }

    /** Tells a free account once a month at 80% and again when its allowance is used up. */
    private fun noteTrafficThresholds(source: String, traffic: TrafficUsage?) {
        if (source != "free" || traffic == null || !traffic.free || traffic.month.isBlank()) return
        val level = when { traffic.exhausted -> 100; traffic.fraction >= 0.8f -> 80; else -> return }
        val key = "traffic_notice_${traffic.month}"
        if (displayPrefs.getInt(key, 0) >= level) return
        displayPrefs.edit().putInt(key, level).apply()
        _message.value = if (level == 100) "本月免费流量（${formatTraffic(traffic.limitBytes)}）已用完，远程操作暂停到下月 1 日；直连和自建服务器不受影响"
            else "本月免费流量已用 ${formatTraffic(traffic.usedBytes)}，共 ${formatTraffic(traffic.limitBytes)}；用完后远程操作暂停到下月 1 日"
    }

    /** Why remote actions are read-only: a used-up free month, or no membership. */
    private fun readOnlyReason(): String = if (_account.value?.traffic?.exhausted == true && _account.value?.effectiveSource == "free")
        "本月免费流量已用完，远程操作暂停到下月 1 日。扫码直连不计流量，可以改用直连"
        else "账户当前不能远程操作，已切换为只读。可以在“我 → 流量说明”查看原因，或改用扫码直连"

    private fun ensureSelectedConnector(items: List<DeviceEntry>) {
        val connectors = items.filter { !it.revoked && it.type.equals("connector", true) }
        if (connectors.isEmpty()) return
        val current = _selectedConnectorId.value
        if (current.isNullOrBlank() || connectors.none { it.id == current }) {
            val next = connectors.first().id
            crypto.saveSelectedConnectorId(next)
            _selectedConnectorId.value = next
            _agentOpenStates.value = agentSnapshots[next]?.second.orEmpty()
        }
    }

    private fun resetSessionView(withdrawAlerts: Boolean = true) {
        fileTransfers.cancelAll()
        activeUploadJobs.entries.forEach { (key, job) ->
            if (activeUploadJobs.remove(key, job)) {
                cancelledAttachmentIds.add(key)
                job.cancel()
            }
        }
        dismissAgentUsage()
        watchThread(null)
        sessionSnapshotGuard.invalidate {
            historyPreviews.clear()
            olderHistoryPages.clear()
            workbenchReads.evictAll()
            _archivingIds.value = emptyMap()
            _threads.value = emptyList(); _threadsLoaded.value = false; _items.value = emptyList(); _historyLoadState.value = HistoryLoadState()
            _liveStatuses.value = emptyMap(); _queuedInstructions.value = emptyMap(); _retryingQueuedIds.value = emptySet(); _historySyncing.value = emptySet(); stopFeedback.clear()
            _threadOwners.value = emptyMap(); _connectorSeenAt.value = emptyMap(); _selectedConnectorId.value = null
            _approval.value = null; _claudeUsage.value = null; _dshUsage.value = null; _antigravityUsage.value = null; _pcLoad.value = null; _account.value = null
            synchronized(computerScreenLock) {
                _computerScreens.value = emptyMap()
                computerScreenNames.clear()
                computerScreenOrder.clear()
            }
            _agentAccounts.value = emptyMap(); _accountReadErrors.value = emptyMap(); _accountsAvailable.value = false; _accountRequestPending.value = false
            _agentOpenStates.value = emptyMap(); _agentOpenStatesByConnector.value = emptyMap(); _agentInstalledByConnector.value = emptyMap(); agentSnapshots.clear()
            _dshCatalog.value = null; _hermesCatalog.value = null; _antigravityCatalog.value = null; _dshPending.value = null; _dshPendingLoading.value = false
            _claudeModels.value = emptyList(); claudeModelSnapshotAt = 0L; _threadSettings.value = emptyMap(); _turnDurations.value = emptyMap()
            _lightDetails.value = emptyMap(); _lightFetching.value = emptySet(); _lightProgress.value = emptyMap(); lightDetailsThread = null
            _attachments.value = emptyMap(); _usageLoading.value = emptySet(); _devices.value = emptyList()
            _connectorCompatibility.value = emptyMap()
            _files.value = emptyList(); _filePath.value = ""; _createdThreadId.value = null; _claudeWorkspaceTrust.value = null
            waitingSeenAt.clear(); lightModeSentAt.clear()
            _capabilities.value = CapabilityState(); threadsCursor = null; itemsCursors.clear(); lastSequence = 0L
            retryAfterReplay = null
            pendingActions.clear(); pendingInstructionRetries.clear(); pendingInstructionRetryAt.clear()
            pendingInstructionTimeouts.values.forEach { it.cancel() }; pendingInstructionTimeouts.clear()
            pendingRequests.values.forEach { it.cancel() }; pendingRequests.clear()
            historyBackfillRequestedAt.clear()
            pendingTurnEnds.values.forEach { it.second.cancel() }; pendingTurnEnds.clear()
            liveStatusUpdatedAt.clear(); liveAbsentSince.clear(); turnStartedAt.clear(); turnStartedTurnId.clear()
            lastCompletedTurnId.clear(); silentlyEnded.clear(); threadSettingsUpdatedAt.clear()
        }
        synchronized(tokenUsageLock) {
            _conversationUsage.value = emptyMap()
            _completionTimes.value = emptyMap(); pinnedCompletionJob?.cancel(); usageFinishedSequence.value = emptyMap()
            _codexQuestionStates.value = emptyMap()
        }
        desktopCodexPins.clear()
        desktopCodexPinsAt.clear()
        desktopClaudePins.clear()
        desktopClaudePinsAt.clear()
        desktopAntigravityPins.clear()
        desktopAntigravityPinsAt.clear()
        desktopPinOwnershipRefresh?.cancel()
        desktopPinOwnershipRefresh = null
        if (withdrawAlerts) clearSessionNotices(context)
        historyCachePrefs.edit().remove(FULL_THREAD_SYNC_DONE_KEY).apply()
    }

    fun logout() {
        val wipeGeneration = accountCleanup.nextGeneration()
        resetSessionView()
        disconnect()
        crypto.clearSession()
        crypto.saveSequence(0L)
        reloadAccountScopedState()
        _account.value = null
        _pairingLogin.value = PairingLoginState.Idle
        scope.launch(Dispatchers.IO) {
            clearAccountLocalData(expectedGeneration = wipeGeneration)
        }
    }

    suspend fun changePassword(password: CharArray) = withContext(Dispatchers.IO) {
        val salt = ByteArray(16).also(java.security.SecureRandom()::nextBytes); val iterations = 310_000
        val verifier = crypto.derive(password, salt, iterations); password.fill('\u0000'); val envelope = crypto.wrapAccountKey(verifier)
        post("${serverUrl()}/api/v1/auth/change-password", JSONObject().put("salt", CryptoStore.b64(salt))
            .put("verifier", CryptoStore.b64(verifier)).put("iterations", iterations)
            .put("keyEnvelope", JSONObject().put("nonce", envelope.first).put("ciphertext", envelope.second)), token())
        showToast("密码已修改，历史主密钥保持不变")
    }

    fun resolveApproval(accept: Boolean, expectedRpcId: String? = null, expectedThreadId: String? = null, forSession: Boolean = false, always: Boolean = false) {
        val value = _approval.value ?: return
        if (value.submitting) return
        if ((expectedRpcId != null && value.rpcId != expectedRpcId) ||
            (expectedThreadId != null && value.threadId != expectedThreadId) ||
            (value.expiresAt > 0 && value.expiresAt < System.currentTimeMillis())) {
            _message.value = "这个审批请求已过期或已由其他设备处理"
            _approval.value = null
            return
        }
        val decision = when {
            !accept -> "decline"
            always -> "acceptAlways"
            forSession -> "acceptForSession"
            else -> "accept"
        }
        submitApproval(value, JSONObject().put("rpcId", value.rpcId).put("requestId", value.rpcId).put("threadId", value.threadId).put("decision", decision))
    }

    fun resolveApproval(answers: Map<String, UserInputAnswer>) {
        val value = _approval.value ?: return
        resolveApproval(answers, value.rpcId, value.threadId)
    }

    fun resolveApproval(answers: Map<String, UserInputAnswer>, expectedRpcId: String?, expectedThreadId: String?) {
        val value = _approval.value ?: return
        if (value.submitting) return
        if ((expectedRpcId != null && value.rpcId != expectedRpcId) ||
            (expectedThreadId != null && value.threadId != expectedThreadId)) {
            _message.value = "这个审批请求已过期或已由其他设备处理"
            return
        }
        val mapped = JSONObject()
        answers.forEach { (question, answer) ->
            val selected = org.json.JSONArray()
            answer.selected.forEach(selected::put)
            mapped.put(question, JSONObject().put("selected", selected).put("customText", answer.customText))
        }
        submitApproval(value, JSONObject().put("rpcId", value.rpcId).put("requestId", value.rpcId).put("threadId", value.threadId)
            .put("semanticAnswer", JSONObject().put("answers", mapped)))
    }

    private fun submitApproval(value: ApprovalRequest, payload: JSONObject) {
        _approval.value = value.copy(submitting = true)
        runCatching { sendFrame("approval.resolve", value.threadId, payload) }.onFailure {
            if (_approval.value?.rpcId == value.rpcId && _approval.value?.threadId == value.threadId) _approval.value = value
            _message.value = it.message ?: "电脑连接当前不可用，回答尚未提交"
            return
        }
        // Keep the question and selection until the original server confirms.
        // Sending an encrypted frame does not prove the tool accepted a reply.
        scope.launch {
            delay(15_000)
            val current = _approval.value
            if (current?.rpcId == value.rpcId && current.threadId == value.threadId && current.submitting) {
                _approval.value = current.copy(submitting = false)
                _message.value = "电脑端尚未确认回答，请检查连接后重试；已保留选择"
            }
        }
    }

    private fun sendFrame(kind: String, threadId: String?, payload: JSONObject, target: String? = targetConnectorForThread(threadId), bound: WebSocket? = null) {
        val id = UUID.randomUUID().toString(); val encrypted = crypto.encrypt(kind, threadId, id, payload)
        val frame = JSONObject().put("id", id).put("kind", kind).put("threadId", threadId)
            .put("nonce", encrypted.first).put("ciphertext", encrypted.second).put("createdAt", System.currentTimeMillis())
        target?.let { frame.put("targetDeviceId", it) }
        val sent = if (bound != null) socket === bound && !directMode() && bound.send(frame.toString())
            else if (directMode()) directPeer?.send(frame.toString()) else socket?.send(frame.toString())
        if (sent != true && bound != null) throw SkyPacketNotSent()
        check(sent == true) { "电脑连接当前不可用" }
    }

    private fun targetConnectorForThread(threadId: String?): String? =
        threadId?.let { id -> _threads.value.firstOrNull { it.id == id }?.connectorId?.takeIf(String::isNotBlank) }
            ?: _selectedConnectorId.value?.takeIf(String::isNotBlank)

    private inner class Listener(private val accessToken: String) : WebSocketListener() {
        private val replayBuffer = OrderedReplayBuffer<JSONObject>()
        private val readySequence = CompletableDeferred<Long?>()
        private val sessionTicket = sessionSnapshotGuard.capture()

        override fun onOpen(webSocket: WebSocket, response: Response) {
            val online = mutableSetOf<String?>()
            val currentSession = sessionSnapshotGuard.publish(sessionTicket) {
                if (socket === webSocket) retryAfterReplay = online
            }
            if (!currentSession || socket !== webSocket) { webSocket.cancel(); return }
            Log.i(LOG_TAG, "websocket open")
            connectWatchdogJob?.cancel(); connectWatchdogJob = null
            offlineTimerJob?.cancel(); offlineTimerJob = null
            socketStartedAt = 0L
            relayConnected = true
            val openedAt = System.currentTimeMillis()
            connectorHeartbeatAt = openedAt
            connectorConnectedAt = openedAt
            reconnectAttempt = 0
            // Relay authentication only proves that the phone reached the
            // server. The computer is online only after connector.online or a
            // connector.presence frame arrives.
            _connection.value = ConnectionState.Connecting
            _statusText.value = "正在同步电脑"
            startConnectorWatchdog()
            scope.launch {
                restorePendingCommands()
                // Buffer durable live frames until all older pages have been
                // replayed. Presence and other ephemeral frames stay live.
                val snapshotSequence = withTimeoutOrNull(3_000L) { readySequence.await() }
                if (socket !== webSocket || !sessionSnapshotGuard.isCurrent(sessionTicket)) return@launch
                val failures = mutableListOf<Throwable>()
                try {
                    val current = sessionSnapshotGuard.publish(sessionTicket) {
                        if (socket === webSocket && snapshotSequence != null && snapshotSequence < lastSequence) {
                            // A restored relay database can legitimately rewind its
                            // sequence. Start again rather than dropping all events.
                            lastSequence = 0L; crypto.saveSequence(0L)
                        }
                    }
                    if (!current || socket !== webSocket) return@launch
                    val replaySource = if (lastSequence > 0L) "replay" else "initial-replay"
                    replayEvents(snapshotSequence, replayBuffer, webSocket) { applyCurrentFrame(webSocket, it, replaySource) }
                    if (!replayBuffer.finish { applyCurrentFrame(webSocket, it, "websocket") }) return@launch
                    sessionSnapshotGuard.publish(sessionTicket) {
                        if (socket !== webSocket || retryAfterReplay !== online) return@publish
                        retryAfterReplay = null
                        online.forEach(::retryPendingInstructionActions)
                    }
                } catch (error: Exception) {
                    replayBuffer.abort()
                    if (socket === webSocket) {
                        Log.w(LOG_TAG, "event replay interrupted; reconnecting", error)
                        webSocket.cancel()
                    }
                    return@launch
                }
                // A page a light refresh can't reach (e.g. an old pinned
                // thread on a new device) would otherwise never surface at
                // all. Page through the full history once per install; every
                // later reconnect stays on the cheap single-page refresh.
                val needsFullSync = !historyCachePrefs.getBoolean(FULL_THREAD_SYNC_DONE_KEY, false)
                runCatching { refreshThreads(full = needsFullSync) }.onFailure { failures += it }
                if (usingV2()) runCatching { refreshAccount() }.onFailure { failures += it }
                runCatching { command("followup.list") }.onFailure { failures += it }
                if (socket === webSocket && relayConnected) {
                    if (failures.isNotEmpty()) Log.w(LOG_TAG, "initial sync deferred: ${failures.first().message}")
                }
            }
        }
        override fun onMessage(webSocket: WebSocket, text: String) {
            if (socket !== webSocket || !sessionSnapshotGuard.isCurrent(sessionTicket)) return
            val frame = runCatching { JSONObject(text) }.getOrElse { handleFrameSafely(text, "websocket"); return }
            if (frame.optString("type") == "ready") {
                readySequence.complete(if (frame.has("latestSequence") && !frame.isNull("latestSequence")) frame.optLong("latestSequence").coerceAtLeast(0L) else null)
            }
            // The relay limits a frame to 2 MiB. Bound the whole backlog too;
            // reconnecting leaves the last replayed cursor intact.
            if (!replayBuffer.offer(frame.optLong("sequence"), frame, text.length * 2) { applyCurrentFrame(webSocket, it, "websocket") }) {
                replayBuffer.abort()
                webSocket.cancel()
            }
        }
        private fun applyCurrentFrame(webSocket: WebSocket, frame: JSONObject, source: String) {
            sessionSnapshotGuard.publish(sessionTicket) {
                if (socket === webSocket) handleFrameSafely(frame, source)
            }
        }
        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            replayBuffer.abort()
            if (socket !== webSocket) return
            connectWatchdogJob?.cancel(); connectWatchdogJob = null
            socketStartedAt = 0L
            socket = null
            relayConnected = false; onOffline(reason)
        }
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            replayBuffer.abort()
            if (socket !== webSocket) return
            connectWatchdogJob?.cancel(); connectWatchdogJob = null
            socketStartedAt = 0L
            socket = null
            relayConnected = false
            when (websocketAuthFailureAction(response?.code)) {
                AuthFailureAction.REFRESH_ACCESS -> onAccessTokenRejected("401: 访问令牌已失效", accessToken)
                AuthFailureAction.REQUIRE_REAUTH -> onRefreshTokenRejected("登录需要重新验证")
                AuthFailureAction.KEEP_SESSION -> {
                    if (response?.code == 403) onPermissionDenied("当前账户暂时无权连接")
                    else onOffline(t.message ?: "连接中断")
                }
            }
        }
    }

    private fun onOffline(reason: String) {
        connectWatchdogJob?.cancel(); connectWatchdogJob = null
        socketStartedAt = 0L
        connectorWatchdogJob?.cancel()
        markPendingInstructionRetries()
        failPendingRequests(reason)
        if (!phoneHasNetwork()) {
            offlineTimerJob?.cancel(); offlineTimerJob = null
            _connection.value = ConnectionState.Offline
            _statusText.value = offlineText()
            scheduleReconnect()
            return
        }
        // Once we have already transitioned to Offline after sustained failures,
        // stay Offline instead of bouncing back to Connecting on every retry.
        if (_connection.value == ConnectionState.Offline) {
            _statusText.value = offlineText()
            scheduleReconnect()
            return
        }
        // Most transport failures are transient while Android resumes the
        // radio or the relay completes a new handshake. Keep the UI in a
        // reconnecting state during the scheduled recovery instead of
        // flashing "电脑离线" on an otherwise idle screen. Expose Offline
        // only when recovery remains unsuccessful for a meaningful interval.
        _connection.value = ConnectionState.Connecting
        _statusText.value = reconnectingText()
        if (offlineTimerJob?.isActive != true) {
            offlineTimerJob = scope.launch {
                delay(CONNECT_ATTEMPT_TIMEOUT_MS)
                if (!relayConnected && _connection.value == ConnectionState.Connecting) {
                    _connection.value = ConnectionState.Offline
                    _statusText.value = offlineText()
                    // No notification for the phone's own missing network: the user can see that.
                    if (phoneHasNetwork()) notificationSink?.invoke("电脑离线", reason, false)
                }
            }
        }
        scheduleReconnect()
    }

    /**
     * Drop a transport that no longer represents a live connector and start a
     * fresh handshake. This is intentionally a Connecting state, rather than
     * an Offline blip, because the relay socket may still be recoverable and
     * the user is usually just opening a conversation or resuming the app.
     */
    private fun restartTransport(reason: String) {
        if (directMode()) { directFailed(reason); return }
        connectorWatchdogJob?.cancel(); connectorWatchdogJob = null
        connectWatchdogJob?.cancel(); connectWatchdogJob = null
        socketStartedAt = 0L
        relayConnected = false
        connectorHeartbeatAt = 0L
        connectorConnectedAt = 0L
        val staleSocket = socket
        socket = null
        staleSocket?.cancel()
        markPendingInstructionRetries()
        failPendingRequests(reason)
        _connection.value = ConnectionState.Connecting
        _statusText.value = reconnectingText()
        scheduleReconnect(0L)
    }

    private fun scheduleReconnect(delayMs: Long? = null) {
        if (directMode()) return
        if (!reconnect || !configured()) return
        if (!phoneHasNetwork()) {
            reconnectJob?.cancel(); reconnectJob = null
            offlineTimerJob?.cancel(); offlineTimerJob = null
            _connection.value = ConnectionState.Offline
            _statusText.value = offlineText()
            if (connectivity == null || networkCallbackFailed) {
                reconnectJob = scope.launch {
                    delay(OFFLINE_NO_CALLBACK_RETRY_MS)
                    reconnectJob = null
                    connect()
                }
            }
            return
        }
        if (reconnectJob?.isActive == true && delayMs == null) return
        reconnectJob?.cancel()
        val wait = delayMs ?: reconnectBackoffDelayMs(reconnectAttempt).also { reconnectAttempt++ }
        reconnectJob = scope.launch {
            delay(wait)
            reconnectJob = null
            connect()
        }
    }

    private fun onAccessTokenRejected(reason: String, rejectedToken: String? = null) {
        if (shouldIgnoreStaleAccessTokenRejection(rejectedToken, crypto.access())) {
            Log.d(LOG_TAG, "ignored stale 401 for replaced access token")
            return
        }
        connectorWatchdogJob?.cancel()
        failPendingRequests(reason)
        relayConnected = false
        socket?.cancel()
        socket = null
        crypto.invalidateAccessToken()
        _connection.value = ConnectionState.Offline
        _statusText.value = "正在刷新登录状态"
        Log.w(LOG_TAG, reason)
        scheduleReconnect()
    }

    private fun onRefreshTokenRejected(reason: String) {
        if (BuildConfig.DEMO) return
        connectorWatchdogJob?.cancel()
        failPendingRequests(reason)
        reconnect = false
        socket?.cancel()
        socket = null
        _sessionExpired.value = true
        _connection.value = ConnectionState.Offline
        _statusText.value = "登录需要重新验证"
        Log.w(LOG_TAG, reason)
    }

    private fun onPermissionDenied(reason: String) {
        connectorWatchdogJob?.cancel()
        failPendingRequests(reason)
        _connection.value = ConnectionState.Offline
        _statusText.value = "账户权限暂时不可用"
        Log.w(LOG_TAG, reason)
        scheduleReconnect(10_000L)
    }

    private fun connectorHeartbeatExpired(): Boolean {
        val lastSeen = connectorHeartbeatAt.takeIf { it > 0L } ?: connectorConnectedAt
        return lastSeen > 0L && System.currentTimeMillis() - lastSeen >= CONNECTOR_HEARTBEAT_TIMEOUT_MS
    }

    private fun startConnectorWatchdog() {
        connectorWatchdogJob?.cancel()
        connectorWatchdogJob = scope.launch {
            while (relayConnected) {
                delay(1_000)
                if (connectorHeartbeatExpired()) {
                    Log.w(LOG_TAG, "connector heartbeat timed out; restarting websocket")
                    restartTransport("电脑连接器心跳已中断")
                }
            }
        }
    }

    private fun startConnectWatchdog(startedAt: Long) {
        connectWatchdogJob?.cancel()
        connectWatchdogJob = scope.launch {
            delay(CONNECT_ATTEMPT_TIMEOUT_MS)
            if (socketStartedAt == startedAt && socket != null && !relayConnected) {
                Log.w(LOG_TAG, "websocket handshake timed out after ${CONNECT_ATTEMPT_TIMEOUT_MS}ms")
                socket?.cancel()
                socket = null
                onOffline("连接握手超时")
            }
        }
    }

    private fun noteConnectorOnline(sentAt: Long, livePresence: Boolean = false) {
        // A presence frame arrived on the authenticated live socket. Its relay timestamp
        // may be older than the device clock after resume, so transport liveness wins here.
        if (!livePresence && !isFreshConnectorPresence(sentAt)) return
        if (directMode() && directPeer != null) {
            relayConnected = true
            if (connectorWatchdogJob?.isActive != true) startConnectorWatchdog()
        }
        connectorHeartbeatAt = System.currentTimeMillis()
        val wasOnline = _connection.value == ConnectionState.Online
        _connection.value = ConnectionState.Online
        _statusText.value = "电脑在线 · 实时同步"
        // Being connected is the normal state: no "connected" notice. This only
        // puts the ongoing service notification back from a "电脑离线" text.
        if (!wasOnline) notificationSink?.invoke("khLink", CONNECTED_NOTICE, false)
        if (!wasOnline) {
            // A history.sync command is intentionally fire-and-forget. If the
            // socket dropped immediately after it was sent, no command.result
            // or history.updated frame is guaranteed to arrive. Probe the
            // currently open thread once after the transport is usable again;
            // the same per-thread cooldown used by initialOpen prevents a
            // reconnect storm.
            scope.launch {
                delay(HISTORY_SYNC_RECONNECT_PROBE_DELAY_MS)
                val id = activeThreadId ?: return@launch
                if (_connection.value == ConnectionState.Online &&
                    System.currentTimeMillis() - (historyBackfillRequestedAt[id] ?: 0L) >= HISTORY_BACKFILL_REQUEST_INTERVAL_MS) {
                    requestHistoryBackfill(id)
                }
            }
        }
    }

    private fun markConnectorOffline(notify: Boolean = true) {
        val changed = _connection.value != ConnectionState.Offline
        // Offline says it all; the next presence reports the line again.
        _uploadIssue.value = null
        connectorWatchdogJob?.cancel(); connectorWatchdogJob = null
        connectWatchdogJob?.cancel(); connectWatchdogJob = null
        socketStartedAt = 0L
        relayConnected = false
        markPendingInstructionRetries()
        activeThreadId?.let { historyBackfillRequestedAt.remove(it) }
        val staleSocket = socket
        socket = null
        staleSocket?.cancel()
        _connection.value = ConnectionState.Offline
        _statusText.value = offlineText()
        if (changed && notify && phoneHasNetwork()) notificationSink?.invoke("电脑离线", "电脑连接器心跳已中断", false)
        scheduleReconnect()
    }

    private fun handleFrameSafely(text: String, source: String) {
        try {
            handleFrame(JSONObject(text), source != "replay")
        } catch (error: Exception) {
            Log.e(LOG_TAG, "ignored invalid $source frame", error)
            noteFrameDecryptFailure(error)
        }
    }

    // The account key moved to another computer (every older computer was
    // unbound and a new one took over), so frames from it no longer decrypt.
    // The relay dropped this phone's wrapped key and the new computer's
    // connector wraps its key within seconds: fetch it and switch over,
    // instead of showing "connecting to the computer" forever.
    @Volatile private var accountKeyRefreshAt = 0L
    @Volatile private var readOnlyNoticeAt = 0L
    private fun noteFrameDecryptFailure(error: Exception) {
        val decryptFailed = error is javax.crypto.AEADBadTagException || error.message?.contains("Authentication failed") == true
        if (!decryptFailed || BuildConfig.DEMO || directMode()) return
        val accountId = crypto.accountId() ?: return
        val now = System.currentTimeMillis()
        if (now - accountKeyRefreshAt < ACCOUNT_KEY_REFRESH_INTERVAL_MS) return
        accountKeyRefreshAt = now
        scope.launch {
            try {
                val sealed = get("/api/v2/session/key-envelope").optString("keyEnvelope").takeIf { it.isNotBlank() } ?: return@launch
                val fresh = crypto.unwrapDeviceKeyEnvelope(accountId, crypto.deviceId(), sealed)
                val current = crypto.accountKey()
                if (current != null && MessageDigest.isEqual(current, fresh)) { fresh.fill(0); return@launch }
                Log.i(LOG_TAG, "the computer uses a new account key; switching to it")
                try {
                    val transitionGeneration = accountCleanup.nextGeneration()
                    // This is still the same account. Keep its pending prompts.
                    disconnect(); resetSessionView(withdrawAlerts = false)
                    clearAccountLocalData(expectedGeneration = transitionGeneration)
                    crypto.saveAccountKey(fresh)
                    crypto.saveSequence(0L)
                } finally { fresh.fill(0) }
                reloadAccountScopedState()
                connect()
            } catch (refreshError: Exception) {
                if (refreshError is CancellationException) throw refreshError
                Log.w(LOG_TAG, "account key refresh failed", refreshError)
            }
        }
    }

    private fun handleFrameSafely(frame: JSONObject, source: String) {
        try {
            handleFrame(frame, source != "replay" && source != "initial-replay", source != "initial-replay")
        } catch (error: Exception) {
            Log.e(
                LOG_TAG,
                "ignored invalid $source frame kind=${frame.optString("kind", "-")} sequence=${frame.optLong("sequence")}",
                error,
            )
            noteFrameDecryptFailure(error)
        }
    }

    private fun handleFrame(frame: JSONObject, logFrame: Boolean = true, allowRecovery: Boolean = true) {
        if (frame.has("type")) {
            if (frame.optString("type") == "error") {
                if (frame.optString("code") == "membership_read_only") {
                    // No file.result follows a relay refusal. Wake the current
                    // share immediately even if its account notice is throttled.
                    accountSky.disconnect(IllegalStateException(readOnlyReason()))
                    // The relay refused a remote action (a used-up free month):
                    // refresh the account so the usage card and read-only state
                    // catch up, say why in Chinese, and only once a minute.
                    val now = System.currentTimeMillis()
                    if (now - readOnlyNoticeAt < 60_000) return
                    readOnlyNoticeAt = now
                    scope.launch {
                        runCatching { refreshAccount() }
                        _message.value = readOnlyReason()
                    }
                } else _message.value = frame.optString("message", "请求失败")
            }
            return
        }
        // Direct connections start a fresh, ordered channel on every QR pair.
        // Their counters must never be compared with the cloud replay cursor.
        val sequence = if (directMode()) 0L else frame.optLong("sequence")
        // WebSocket delivery and event replay can overlap when the app
        // resumes.  A replayed frame that has already been acknowledged must
        // never be applied a second time: an older thread.settings event can
        // otherwise overwrite the current model/effort and make the label
        // appear to alternate between high and low.
        if (sequence > 0L && sequence <= lastSequence) {
            if (logFrame) Log.d(LOG_TAG, "ignored duplicate/stale frame sequence=$sequence latest=$lastSequence")
            return
        }
        val kind = frame.getString("kind"); val threadId = frame.optString("threadId").takeIf { it.isNotBlank() && it != "null" }
        val payload = crypto.decrypt(kind, threadId, frame.getString("id"), frame.getString("nonce"), frame.getString("ciphertext"))
        if (kind == "file.result" && accountSky.receive(frame, payload, crypto::decryptBlob)) return
        if (kind == "file.result" && frame.has("blob")) payload.put(FILE_BLOB_FIELD, crypto.decryptBlob(frame.getString("id"), frame.getString("blobNonce"), frame.getString("blob")))
        // Invalid or undecryptable frames must not move the durable cursor and
        // cause later authenticated messages to be skipped on reconnect.
        if (sequence > lastSequence) { lastSequence = sequence; crypto.saveSequence(lastSequence) }
        if (logFrame) Log.d(LOG_TAG, "frame kind=$kind thread=${threadId ?: "-"} status=${payload.optString("status", "-")}")
        // A reply from the connector proves it is alive as much as a presence beat does.
        // Fetching a large file fills the socket with chunks, and the beats queued behind
        // them can arrive later than CONNECTOR_HEARTBEAT_TIMEOUT_MS on a slow network.
        if ((kind == "file.result" || kind == "command.result") && connectorHeartbeatAt > 0L) connectorHeartbeatAt = System.currentTimeMillis()
        applyFrame(frame, kind, threadId, payload, allowRecovery)
    }

    /** The decrypted part of [handleFrame]; the demo build feeds it made-up frames too. */
    private fun applyFrame(frame: JSONObject, kind: String, threadId: String?, payload: JSONObject, allowRecovery: Boolean = true) {
        // Request IDs alone are insufficient when several computers replay
        // their own queues. A foreign receipt must not retire our local row.
        val receiptId = when (kind) {
            "command.result", "file.result" -> payload.optString("requestId")
            "followup.queued", "followup.started", "followup.failed", "followup.cancelled" -> payload.optString("id")
            "steer.accepted" -> payload.optString("queuedItemId").ifBlank { payload.optString("requestId") }
            "steer.deferred" -> payload.optJSONObject("item")?.optString("id")
            else -> null
        }
        if (!receiptId.isNullOrBlank()) {
            if (kind == "file.result" && pendingActions[receiptId]?.let { isDurableInstructionAction(it.action) } == true) return
            if (!matchesPendingRoute(receiptId, frame.optString("sourceDeviceId"), threadId, payload.optString("threadId"))) return
        }
        when (kind) {
            "approval.request" -> {
                if (!_claudeConsent.value.enabled && (payload.optString("backend") == "claude" || _threads.value.any { it.id == threadId && it.backend == "claude" })) return
                val request = payload.optJSONObject("request")
                val params = payload.optJSONObject("params")
                val questions = mutableListOf<ApprovalQuestion>(); val source = request?.optJSONArray("questions") ?: params?.optJSONArray("questions")
                if (source != null) for (i in 0 until source.length()) {
                    val question = source.optJSONObject(i) ?: continue
                    val options = mutableListOf<ApprovalChoice>(); val rawOptions = question.optJSONArray("options")
                    if (rawOptions != null) for (j in 0 until rawOptions.length()) {
                        when (val raw = rawOptions.opt(j)) {
                            is JSONObject -> options += ApprovalChoice(
                                raw.optString("value", raw.optString("id", raw.optString("label"))),
                                raw.optString("label", raw.optString("value", raw.optString("id"))),
                                raw.optString("description", raw.optString("detail")),
                                raw.optBoolean("custom") || raw.optBoolean("isOther"),
                            )
                            is String -> options += ApprovalChoice(raw, raw)
                        }
                    }
                    questions += ApprovalQuestion(
                        question.optString("id", "question-$i"),
                        question.optString("title", question.optString("question", question.optString("header"))),
                        question.optString("description", question.optString("detail")),
                        options,
                        question.optBoolean("required", true),
                        question.optBoolean("multiple") || question.optBoolean("multiSelect"),
                        question.optBoolean("allowCustomInput") || question.optBoolean("customInput"),
                        question.optBoolean("secret") || question.optBoolean("isSecret"),
                    )
                }
                val expiresAt = payload.optLong("expiresAt")
                // A replayed request that has already expired is not shown again.
                if (expiresAt > 0 && expiresAt < System.currentTimeMillis()) return
                // Codex requests carry an rpcId; connector-run Claude ones a requestId.
                val approval = ApprovalRequest(payload.optString("rpcId").ifBlank { payload.optString("requestId") }, payload.optString("method"), threadId,
                    request?.optString("title")?.takeIf { it.isNotBlank() }
                        ?: params?.optString("reason")?.takeIf { it.isNotBlank() }
                        ?: "需要确认",
                    request?.optString("detail", "") ?: "",
                    expiresAt, questions, request?.optString("kind", "approval") ?: "approval",
                    request?.optBoolean("allowSession") == true,
                    request?.optBoolean("blocking", true) ?: params?.optBoolean("isBlocking", true) ?: true,
                    allowAlways = request?.optBoolean("allowAlways") == true,
                    acceptLabel = request?.optString("acceptLabel", "").orEmpty(),
                    sessionLabel = request?.optString("sessionLabel", "").orEmpty(),
                    alwaysLabel = request?.optString("alwaysLabel", "").orEmpty(),
                    declineLabel = request?.optString("declineLabel", "").orEmpty())
                val repeat = matchesApproval(_approval.value, approval.rpcId, approval.threadId)
                _approval.value = mergeApprovalReplay(_approval.value, approval)
                if (approval.blocking) threadId?.let { setLiveStatus(it, "waiting_input", frame.optLong("createdAt")) }
                if (!repeat && !isThreadMuted(threadId)) {
                    val owner = _threads.value.firstOrNull { it.id == threadId }
                    val title = owner?.title
                    val who = agentName(owner?.backend.orEmpty())
                    if (threadId != null && threadNotificationSink != null) {
                        if (!onScreen(threadId)) threadNotificationSink?.invoke(threadId, "$who 在等你 · ${title ?: "任务"}", approval.detail.lineSequence().firstOrNull()?.takeIf { it.isNotBlank() } ?: approval.title, true, ThreadNoticeKind.PROMPT)
                    } else notificationSink?.invoke("khLink 等待输入", approval.title, true)
                }
            }
            "approval.result" -> {
                val current = _approval.value
                if (current?.rpcId == payload.optString("rpcId") && current.threadId == threadId && !payload.optBoolean("accepted")) {
                    _approval.value = if (payload.optBoolean("expired")) null else current.copy(submitting = false)
                    _message.value = payload.optString("message").ifBlank { "回答未被接受，已保留选择" }
                }
            }
            "approval.resolved" -> {
                // Answered elsewhere (desktop, another phone) or its turn ended.
                val rpcId = payload.optString("rpcId").takeIf { it.isNotBlank() && it != "null" }
                val current = _approval.value
                if (matchesApproval(current, rpcId, threadId)) _approval.value = null
            }
            "connector.online", "connector.presence" -> {
                val source = frame.optString("sourceDeviceId").takeIf { it.isNotBlank() && it != "null" }
                    ?: payload.optString("connectorId").takeIf { it.isNotBlank() && it != "null" }
                if (source != null) _connectorSeenAt.value = _connectorSeenAt.value + (source to System.currentTimeMillis())
                noteConnectorOnline(
                    frame.optLong("createdAt", payload.optLong("sentAt")),
                    livePresence = kind == "connector.presence",
                )
                if (kind == "connector.presence") {
                    if (payload.has("agents") && isFreshConnectorPresence(payload.optLong("sentAt"))) {
                        val version = connectorPackageVersion(payload)
                        noteCompatibility(source) { prior ->
                            if (version == prior.version) prior else ConnectorCompatibility(version = version)
                        }
                    }
                    reconcileAgentOpenStates(payload)
                    reconcileLiveStatusSnapshot(payload)
                    reconcileDesktopCodexPins(payload)
                    reconcileDesktopClaudePins(payload)
                    reconcileDesktopAntigravityPins(payload)
                    reconcileComputerScreen(frame, payload)
                    reconcileLightMode(source, payload)
                    reconcileMutedThreads(source, payload)
                    if (!fromOtherConnector(frame)) parsePcLoad(payload.optJSONObject("pcLoad"), System.currentTimeMillis())?.let { _pcLoad.value = it }
                    // Only a full presence (with agents) carries it; null there clears it.
                    if (!fromOtherConnector(frame) && payload.has("agents")) {
                        _uploadIssue.value = payload.optJSONObject("uploadIssue")?.let { issue ->
                            issue.optString("reason").takeIf { it.isNotBlank() && it != "null" }?.let { UploadIssue(it, issue.optLong("since")) }
                        }
                    }
                    val ownerRows = payload.optJSONArray("threadOwners")
                    if (ownerRows != null) {
                        val owners = _threadOwners.value.toMutableMap()
                        for (index in 0 until ownerRows.length()) {
                            val row = ownerRows.optJSONObject(index) ?: continue
                            val ownerThreadId = row.optString("threadId").takeIf { it.isNotBlank() } ?: continue
                            val owner = row.optString("owner", "unknown").ifBlank { "unknown" }
                            owners[ownerThreadId] = owner
                        }
                        _threadOwners.value = owners
                    }
                } else {
                    // Refresh the queue once when the authenticated connector
                    // session comes online. Do not issue a request for every
                    // presence heartbeat; at a 1s heartbeat that would flood
                    // the relay and delay real command acknowledgements.
                    runCatching { command("followup.list") }
                    // A worker upgrade does not reconnect the phone's relay
                    // socket. Refresh capabilities once on connector online.
                    runCatching { command("capabilities", null, capabilitiesArgs()) }
                    runCatching { command("backends.capabilities") }
                }
                if (kind == "connector.presence" || isFreshConnectorPresence(frame.optLong("createdAt", payload.optLong("sentAt")))) {
                    val ready = source ?: _selectedConnectorId.value
                    val waiting = retryAfterReplay.takeUnless { directMode() || socket == null }
                    if (waiting == null) retryPendingInstructionActions(ready) else waiting.add(ready)
                }
            }
            // Another computer's agent going down must not take this phone's
            // socket (and the selected computer) offline.
            "connector.offline" -> {
                val selected = _selectedConnectorId.value
                val source = frame.optString("sourceDeviceId").takeIf { it.isNotBlank() && it != "null" }
                    ?: payload.optString("connectorId").takeIf { it.isNotBlank() && it != "null" } ?: selected
                retryAfterReplay?.remove(source)
                if (selected.isNullOrBlank() || source == selected) {
                    markConnectorOffline()
                } else if (source != null) {
                    // A send can still be in flight on the computer we left.
                    // Keep that outbox alive without disconnecting this socket.
                    markPendingInstructionRetries(source)
                }
            }
            "history.updated" -> {
                threadId?.let { markHistorySyncing(it, false) }
                if (threadId != null && payload.optBoolean("fullHistory")) {
                    val source = frame.optString("sourceDeviceId").takeIf { it.isNotBlank() && it != "null" } ?: targetConnectorForThread(threadId)
                    if (source != null) workbenchHistory.invalidate(source, threadId, payload.optLong("updatedAt"))
                }
                if (threadId != null && (payload.optBoolean("fullHistory") || payload.optBoolean("older") ||
                        itemsCursors[threadId] == null)) olderHistoryPages.forget(threadId)
                val updatedAt = payload.optLong("updatedAt", System.currentTimeMillis())
                scope.launch {
                    if (payload.optBoolean("fullHistory", false) && threadId != null) {
                        // Keep the durable cache visible across reconnects and
                        // app upgrades. A full-history event marks it stale;
                        // the active conversation refreshes in the background
                        // instead of blanking the screen and downloading again.
                        historyCachePrefs.edit().putBoolean(historyCacheForceRefreshKey(threadId), true).apply()
                        // A rebuilt Claude conversation gained items in its
                        // middle (images from tools). Only the newest page is
                        // ever re-fetched, so drop the cached copy and reopen.
                        if (payload.optString("backend") == "claude") {
                            dropItemsCursor(threadId)
                            database.cache().deleteItems(threadId)
                            if (activeThreadId == threadId) runCatching { loadThread(threadId) }
                        }
                    }
                    requestThreadsRefresh()
                    // Backfill progress (re-reading old history) is not new
                    // activity: it must not move an old task into "最近".
                    val backfill = payload.optBoolean("recentHistory") || payload.optBoolean("fullHistory") || payload.optBoolean("older") ||
                        payload.optBoolean("historyDeferred") || payload.optInt("itemCount", 1) == 0
                    if (!backfill) updateThreadActivity(threadId, updatedAt)
                }
                if (threadId != null && activeThreadId == threadId) {
                    scheduleActiveHistoryRefresh(threadId)
                }
            }
            "history.sync.failed" -> {
                threadId?.let { id -> historyBackfillRequestedAt.remove(id); markHistorySyncing(id, false) }
                val reason = payload.optString("reason", "历史同步失败，请稍后重试")
                // Shown inline in the thread; a history sync is never asked for by the user.
                if (threadId == activeThreadId) {
                    _historyLoadState.value = _historyLoadState.value.copy(error = reason, loading = false)
                }
            }
            "threads.updated" -> {
                requestThreadsRefresh()
                if (payload.optBoolean("accountChanged")) refreshAfterAgentAccountChange(payload.optString("backend"))
            }
            "thread.usage" -> threadId?.let { applyConversationUsage(it, payload) }
            "codex.route.check" -> parseModelRouteCheck(payload)?.let { check ->
                _modelRoute.value = _modelRoute.value.copy(last = check)
            }
            "codex.model.route" -> parseModelRouteNotice(payload, threadId)?.let { notice ->
                _modelRoute.value = _modelRoute.value.withNotice(notice)
                // Rare and worth knowing: say it while that conversation is open.
                if (notice.threadId == activeThreadId) _message.value = notice.text
            }
            "thread.settings" -> threadId?.let { id ->
                val settings = payload.optJSONObject("settings") ?: payload
                applyThreadSettings(id, settings, payload.optLong("updatedAt", frame.optLong("createdAt")))
                // A setting kept for the next turn that could not be applied is said once, in the connector's words.
                if (payload.has("applied") && !payload.optBoolean("applied", true)) {
                    payload.optString("reason").takeIf { it.isNotBlank() && it != "null" }?.let { _message.value = it }
                }
            }
            "thread.ownership" -> threadId?.let { id ->
                val owner = payload.optString("owner", "unknown").ifBlank { "unknown" }
                _threadOwners.value = _threadOwners.value + (id to owner)
            }
            "thread.status", "thread.status.snapshot" -> threadId?.let { id ->
                val status = payload.optString("status", "idle")
                val updatedAt = payload.optLong("updatedAt", frame.optLong("createdAt"))
                val turnId = payload.optString("turnId").takeIf { it.isNotBlank() && it != "null" }
                val previous = _liveStatuses.value[id] ?: _threads.value.firstOrNull { it.id == id }?.status.orEmpty()
                setLiveStatus(id, status, updatedAt, turnId, quiet = payload.optBoolean("quiet", false),
                    fromEvent = allowRecovery && kind == "thread.status")
                val owner = _threads.value.firstOrNull { it.id == id }
                val approvalNoticeKey = "desktopApprovalNotice:${owner?.connectorId.orEmpty()}:$id"
                val lastApprovalNotice = historyCachePrefs.getLong(approvalNoticeKey, 0L)
                if (shouldNotifyDesktopApproval(previous, status, kind, _liveStatuses.value[id] == status, updatedAt, lastApprovalNotice, System.currentTimeMillis())) {
                    historyCachePrefs.edit().putLong(approvalNoticeKey, updatedAt).apply()
                    val detail = owner?.waiting?.takeIf { it.kind == "permission" }?.summary?.takeIf { it.isNotBlank() } ?: "点按查看并处理"
                    if (!onScreen(id) && !isThreadMuted(id)) threadNotificationSink?.invoke(id, "Codex 等待批准 · ${owner?.title ?: "任务"}", detail, true, ThreadNoticeKind.PROMPT)
                }
                noteWaiting(id, status, updatedAt)
                // A heartbeat for an existing turn does not acknowledge a
                // new message. Only the request's own receipt may do that.
                // New activity is a turn starting, running or waiting, or one that
                // was running ending now. The computer re-announces "completed"
                // for old finished tasks when it re-reads them; that must not
                // make them look just finished.
                if (kind == "thread.status" && updatedAt > 0 && isStatusActivity(previous, status)) _threads.update { threads -> sortThreadSummaries(threads.map { item ->
                    if (item.id == id && backendTab(item.backend) !in setOf("codex", "antigravity")) item.copy(updatedAt = maxOf(item.updatedAt, updatedAt)) else item
                }) }
            }
            "codex.event" -> {
                val method = payload.optString("method")
                val params = payload.optJSONObject("params")
                val rawStatus = params?.optJSONObject("turn")?.opt("status") ?: params?.opt("status")
                val turnStatus = if (rawStatus is JSONObject) rawStatus.optString("type", rawStatus.optString("kind")) else (rawStatus as? String).orEmpty()
                val status = codexEventStatus(method, turnStatus)
                val turnId = params?.optJSONObject("turn")?.optString("id")?.takeIf { it.isNotBlank() }
                    ?: params?.optString("turnId")?.takeIf { it.isNotBlank() }
                threadId?.let { id -> status?.let { setLiveStatus(id, it, frame.optLong("createdAt"), turnId, fromEvent = allowRecovery) } }
                // Turn ends are announced once, with the session, by updateTurnDuration.
            }
            "codex.question.skipped" -> {
                val ids = payload.optJSONArray("ids")
                if (threadId != null && ids != null) rememberSkippedQuestions(threadId, (0 until ids.length()).map { ids.optString(it) }.filter { it.isNotBlank() })
            }
            "codex.question", "codex.question.state" -> {
                val id = threadId ?: payload.optString("threadId").takeIf { it.isNotBlank() }
                if (id != null) parseCodexQuestionState(id, payload)?.let { applyCodexQuestionState(it, notify = !payload.optBoolean("silent")) }
            }
            "context.compaction" -> {
                val status = payload.optString("status", "started")
                threadId?.let { id ->
                    if (status == "completed" || status == "failed") requestedCompactions.remove(id)
                    // A failed compaction lifts the line but does not fail the turn:
                    // the turn's own terminal event says how it ended.
                    compactionLiveStatus(status)?.let { live ->
                        setLiveStatus(id, live, payload.optLong("updatedAt", frame.optLong("createdAt")), payload.optString("turnId").takeIf { it.isNotBlank() })
                    }
                }
                // Only a compaction the phone asked for rings; one Codex runs by itself shows its line and no reminder.
                if (status == "started" && !isThreadMuted(threadId)) notificationSink?.invoke("上下文整理", "正在整理当前任务上下文", false)
            }
            "codex.error" -> {
                val terminal = payload.optBoolean("terminal", false)
                val willRetry = payload.optBoolean("willRetry", false) || payload.optBoolean("will_retry", false)
                if (!terminal || willRetry) return
                val error = payload.optString("error", "任务执行失败")
                threadId?.let { id ->
                    setLiveStatus(id, "failed", payload.optLong("updatedAt", frame.optLong("createdAt")))
                    if (activeThreadId == id) {
                        scheduleActiveHistoryRefresh(id)
                    }
                }
                if (!isThreadMuted(threadId) && shouldShowGlobalErrorDialogForEvent(threadId, terminal, willRetry, threadId?.let { _liveStatuses.value[it] })) {
                    _message.value = error
                    notificationSink?.invoke("任务失败", error, false)
                }
            }
            // A second backend (Claude Code) reuses the Codex item/status
            // vocabulary via the neutral agent.* frames. Live status arrives on
            // thread.status and content on history.updated (the connector
            // persists each item), so agent.event only drives notifications and
            // keeps the active thread fresh.
            "claude.usage" -> if (!fromOtherConnector(frame)) parseClaudeUsage(payload)
            "claude.models" -> {
                val at = payload.optLong("snapshotAt", 0L)
                if (acceptsClaudeModelSnapshot(_selectedConnectorId.value, null, frame.optString("sourceDeviceId"), at, claudeModelSnapshotAt)) {
                    applyClaudeModelRows(payload.optJSONArray("models"), at)
                }
            }
            "dsh.usage" -> if (!fromOtherConnector(frame)) applyDshUsage(payload)
            "antigravity.usage" -> if (!fromOtherConnector(frame)) applyAntigravityUsage(payload)
            "accounts.state" -> if (!fromOtherConnector(frame)) applyAgentAccounts(payload)
            "codex.usage" -> if (!fromOtherConnector(frame)) {
                applyCodexUsage(payload)
                val source = frame.optString("sourceDeviceId")
                if (source == skydiveTarget()) skyQuota.value = skyQuotaFrom(source, payload)
            }
            "agent.event" -> {
                val item = payload.optJSONObject("item")
                val itemType = item?.optString("type").orEmpty()
                threadId?.let { id ->
                    if (activeThreadId == id) scheduleActiveHistoryRefresh(id)
                }
                // Replies are not announced one by one; the end of the turn is.
            }
            "agent.error" -> {
                val terminal = payload.optBoolean("terminal", false)
                val willRetry = payload.optBoolean("willRetry", false) || payload.optBoolean("will_retry", false)
                if (!terminal || willRetry) return
                val error = payload.optString("error", "任务执行失败")
                threadId?.let { id ->
                    setLiveStatus(id, "failed", payload.optLong("updatedAt", frame.optLong("createdAt")))
                    // The message this turn was for never ran: say so on it, not "已发送",
                    // so it can be copied and sent again.
                    _queuedInstructions.value[id].orEmpty()
                        .filter { it.state == "started" || it.state == "sending" }
                        .forEach { markFollowupState(id, it.id, "failed", error, forceTerminalFailure = true) }
                    if (activeThreadId == id) scheduleActiveHistoryRefresh(id)
                }
                if (!isThreadMuted(threadId) && shouldShowGlobalErrorDialogForEvent(threadId, terminal, willRetry, threadId?.let { _liveStatuses.value[it] })) {
                    _message.value = error
                    notificationSink?.invoke("任务失败", error, false)
                }
            }
            "command.result", "file.result" -> {
                if (payload.optString("event") == "thread.usage.stats") {
                    if (threadId != null) payload.optJSONObject("result")?.let { applyAgentUsage(threadId, it) }
                    return
                }
                val requestId = payload.optString("requestId")
                pendingInstructionRetries.remove(requestId)
                pendingInstructionRetryAt.remove(requestId)
                pendingInstructionTimeouts.remove(requestId)?.cancel()
                val pending = pendingActions.remove(requestId)
                // File replies are ephemeral; they never had a durable command row to delete.
                if (kind != "file.result") deletePendingAction(requestId)
                pendingRequests.remove(requestId)?.complete(payload)
                if (pending?.threadId != null && pending.action in setOf("followup.steer", "followup.steer_all")) {
                    // A failed upgrade is not a failed send. The caller shows its
                    // result. Apply only evidence about the original queue IDs.
                    if (payload.optBoolean("ok")) {
                        val receipt = QueueSteerReceipt(commandResult(payload), pending.threadId, targetFollowupIds(requestId, pending))
                        val current = _queuedInstructions.value[pending.threadId].orEmpty()
                        receipt.rows.filter { row -> current.any { it.id == row.optString("id") } }.forEach(::upsertFollowup)
                        for (id in receipt.confirmed) {
                            markFollowupState(pending.threadId, id, "steered", confirmedAt = frame.optLong("createdAt"))
                        }
                    }
                    return
                }
                // Statistics results/failures are handled inline in the panel;
                // background reads must never open a global alert.
                if (pending?.action == "thread.usage.read" || pending?.action == "file.workbench" ||
                    (kind == "file.result" && requestId.startsWith("search-"))) return
                if (!payload.optBoolean("ok")) {
                    val error = payload.optString("error", "操作失败")
                    if (pending != null && pending.action in requiredForMobileAction && error == "Unsupported action: ${pending.action}") {
                        noteCompatibility(frame.optString("sourceDeviceId").ifBlank { pending.targetConnector.orEmpty() }) {
                            it.copy(unsupportedAction = pending.action)
                        }
                    }
                    if (pending?.action == "thread.compact") pending.threadId?.let(requestedCompactions::remove)
                    if (pending?.action == "turn.stop" && pending.threadId != null && !stopFeedback.rejected(pending.threadId, requestId)) return
                    if (pending?.action == "thread.pin.reorder") {
                        val reason = if (error.startsWith("Unsupported action")) "电脑连接器需升级到 0.3.7 及以上" else error
                        _message.value = "仅保存了手机端顺序：$reason"
                        return
                    }
                    if (pending?.action in setOf("dsh.pending", "dsh.answer")) _dshPendingLoading.value = false
                    val retryableAgentLoop = isRetryableCodexAgentLoopError(error)
                    if (pending?.action == "capabilities") {
                        _capabilities.value = _capabilities.value.copy(quotaState = "unavailable", quotaError = error)
                    }
                    if (pending?.threadId != null && pending.action in setOf("turn.start", "turn.steer", "followup.enqueue")) {
                        val targetIds = targetFollowupIds(requestId, pending)
                        for (targetId in targetIds) {
                            markFollowupState(
                                pending.threadId,
                                targetId,
                                if (retryableAgentLoop) "pending" else "failed",
                                if (retryableAgentLoop) "Codex 后台正在恢复，消息和图片已保存，连接器会自动重试" else error,
                            )
                        }
                    }
                    // A fresh read is one the user asked for by opening the settings dialog.
                    if (shouldShowCommandFailure(pending?.action) || (pending?.action == "thread.settings.read" && pending.args.optBoolean("refresh"))) {
                        _message.value = if (retryableAgentLoop)
                            "Codex 后台正在恢复，消息和图片已保存，稍后会自动重试"
                        else if (error.contains("thread not found", true))
                            "这个任务已不在电脑的任务索引中，请返回任务列表并刷新后重试。"
                        else commandFailureText(error)
                    }
                    if (pending?.action == "history.sync" && pending.threadId != null) {
                        historyBackfillRequestedAt.remove(pending.threadId)
                        markHistorySyncing(pending.threadId, false)
                    }
                    if (pending?.action == "settings.set" && pending.threadId != null) {
                        finishSettingsSwitch(pending.threadId)
                        _message.value = "切换失败：$error"
                    }
                    return
                }
                val result = payload.opt("result")
                if (pending != null && _connectorCompatibility.value.values.any { it.unsupportedAction == pending.action }) {
                    noteCompatibility(frame.optString("sourceDeviceId").ifBlank { pending.targetConnector.orEmpty() }) {
                        if (it.unsupportedAction == pending.action) it.copy(unsupportedAction = null) else it
                    }
                }
                if (pending?.action == "thread.fork") openForkedThread(forkedThreadId(result as? JSONObject, pending.threadId))
                if (pending?.action == "thread.archive") showToast(archiveDoneMessage(pending.args.optBoolean("archived"), pending.args.optString("title"), (result as? JSONObject)?.optString("reason")))
                if (result is JSONObject && pending?.action == "followup.list") {
                    val sourceConnector = frame.optString("sourceDeviceId").takeIf { it.isNotBlank() && it != "null" }
                        ?: pending.targetConnector?.takeIf { it.isNotBlank() }
                    replaceFollowups(result.optJSONArray("items") ?: org.json.JSONArray(), sourceConnector)
                }
                if (result is JSONObject && result.optBoolean("cancelled")) {
                    val row = result.optJSONObject("item")
                    val target = pending?.threadId ?: threadId
                    val closedId = when (pending?.action) {
                        "followup.cancel" -> pending.args.optString("id")
                        "turn.start", "turn.steer", "followup.enqueue" -> requestId
                        else -> row?.takeIf { it.optString("state") == "cancelled" }?.optString("id")
                    }
                    if (target != null && !closedId.isNullOrBlank()) {
                        val source = frame.optString("sourceDeviceId").takeIf { it.isNotBlank() && it != "null" }
                            ?: pending?.targetConnector
                        if (!matchesPendingRoute(closedId, source, target, row?.optString("threadId"))) return
                        // The separate followup.cancelled event may never arrive.
                        if (pendingActions[closedId]?.threadId == target) acknowledgePendingInstruction(closedId)
                        rememberClosedInstruction(target, closedId, source ?: targetConnectorForThread(target))
                        removeFollowup(target, closedId)
                        return
                    }
                }
                if (result is JSONObject && (result.optBoolean("queued") || result.optBoolean("uncertain") || result.optBoolean("failed") ||
                    (result.optBoolean("accepted") && result.has("item")))) {
                    result.optJSONObject("item")?.let(::upsertFollowup)
                    if (result.optBoolean("uncertain") || result.optBoolean("failed")) {
                        val row = result.optJSONObject("item")
                        val target = row?.optString("threadId")?.takeIf { it.isNotBlank() } ?: pending?.threadId
                        if (target != null && row != null) notifyFollowupFailure(target, row.optString("id"),
                            row.optString("reason").takeIf { it.isNotBlank() } ?: "发送结果需要确认，请检查电脑上的对话")
                    }
                } else if (result is JSONObject && result.optBoolean("delivered") && pending?.threadId != null &&
                    pending.action in setOf("turn.start", "turn.steer", "followup.enqueue")) {
                    // History reconciliation can remove the connector row
                    // while the command response is still in flight. Keep the
                    // optimistic bubble as started/steered until history
                    // catches up, but never leave it in the waiting queue or
                    // create a second synthetic queue row on the phone.
                    val targetState = if (pending.action == "turn.steer") "steered" else "started"
                    for (targetId in targetFollowupIds(requestId, pending)) {
                        markFollowupState(
                            pending.threadId,
                            targetId,
                            targetState,
                            confirmedAt = frame.optLong("createdAt"),
                        )
                    }
                } else if (pending?.threadId != null && pending.action in setOf("turn.start", "turn.steer", "followup.enqueue")) {
                    val targetState = if (pending.action == "turn.steer") "steered" else "started"
                    markFollowupState(pending.threadId, requestId, targetState, confirmedAt = frame.optLong("createdAt"))
                }
                if (result is JSONObject && pending?.threadId != null && pending.action in setOf("thread.settings.read", "settings.set")) {
                    applyThreadSettings(
                        pending.threadId,
                        result,
                        result.optLong("updatedAt", payload.optLong("updatedAt", System.currentTimeMillis())),
                    )
                    if (pending.action == "settings.set") {
                        finishSettingsSwitch(pending.threadId)
                        // The connector says in Chinese what waits for a running turn or what did not change.
                        val reason = result.optString("reason").takeIf { it.isNotBlank() && it != "null" }
                        showToast(if (result.optString("backend") == "pi") {
                            // PI WEB applies the change at once; a level the new model does not offer is explained here.
                            result.optString("note").ifBlank { "Pi 设置已保存" }
                        } else if (result.optString("backend") == "claude") {
                            // A desktop-run session is switched there at once; a model or effort waits while a turn runs.
                            reason ?: if (result.optBoolean("desktop")) "已在电脑上的会话里切换设置" else "Claude 设置已保存，下一轮生效"
                        } else if (reason != null) {
                            reason
                        } else if (result.optString("backend") == "dsh") {
                            // DSH applies a model or permission at once; say what it is now.
                            val model = result.optString("model").substringAfter('/').takeIf { it.isNotBlank() && it != "null" }
                            val permission = mapOf("read-only" to "只读", "workspace-write" to "工作区可写", "danger-full-access" to "完全权限")[result.optString("permissionMode")]
                                ?: result.optString("permissionMode").takeIf { it.isNotBlank() && it != "null" }
                            "DSH 已切换，立即生效" + listOfNotNull(model, permission).joinToString(" · ").let { if (it.isBlank()) "" else "：$it" }
                        } else if (result.optBoolean("queued")) "设置已排队，当前轮完成后通过后台协议生效" else "设置已同步到桌面，下一轮生效")
                    }
                }
                if (result is org.json.JSONArray && result.length() >= 2) {
                    if (pending?.action == "capabilities") result.optJSONObject(2)?.let { meta ->
                        noteCompatibility(frame.optString("sourceDeviceId").ifBlank { pending.targetConnector.orEmpty() }) { it.withCapabilities(meta) }
                    }
                    parseCapabilities(result)
                }
                if (result is JSONObject && pending?.action == "backends.capabilities") {
                    val caps = result.optJSONObject("backends")?.optJSONObject("claude")?.optJSONObject("capabilities")
                    val source = frame.optString("sourceDeviceId")
                    if (acceptsClaudeModelSnapshot(_selectedConnectorId.value, pending.targetConnector, source, 0L, 0L)) {
                        // Usage and the model catalogue have separate freshness; an
                        // older model snapshot must not discard newer usage data.
                        parseClaudeUsage(caps?.optJSONObject("usage"))
                        val at = caps?.optLong("modelsSnapshotAt", 0L) ?: 0L
                        if (acceptsClaudeModelSnapshot(_selectedConnectorId.value, pending.targetConnector, source, at, claudeModelSnapshotAt)) parseBackendCapabilities(result)
                    }
                }
                if (result is JSONObject && pending?.action in setOf("claude.usage", "claude.usage.refresh", "claude.statusline.set")) parseClaudeUsage(result)
                if (result is JSONObject && pending?.action == "dsh.usage") applyDshUsage(result)
                if (result is JSONObject && pending?.action in setOf("antigravity.usage", "antigravity.usage.refresh")) applyAntigravityUsage(result)
                if (result is JSONObject && result.optBoolean("readOnly") && result.optString("backend") == "antigravity" &&
                    pending?.action in setOf("thread.pin", "thread.rename")) {
                    _message.value = "请更新电脑连接器后再修改反重力对话。"
                } else if (result is JSONObject && pending?.action == "thread.rename" && result.optString("backend") == "antigravity" &&
                    result.optString("threadId") == pending.threadId && result.optString("title").isNotBlank()) {
                    _threads.update { threads -> threads.map { if (it.id == pending.threadId) it.copy(title = result.getString("title")) else it } }
                } else if (result is JSONObject && pending?.action == "thread.pin" && pending.threadId != null) {
                    val pinned = result.optBoolean("pinned", pending.args.optBoolean("pinned"))
                    val order = result.optInt("pinOrder", -1)
                    _threads.update { threads -> sortThreadSummaries(threads.map { thread ->
                        if (thread.id == pending.threadId) thread.copy(pinned = pinned, pinOrder = order) else thread
                    }) }
                } else if (result is JSONObject && pending?.action == "thread.pin.reorder") {
                    if (result.optBoolean("synced", false)) {
                        val rankById = LinkedHashMap<String, Int>()
                        val mapObj = result.optJSONObject("pinOrderById")
                        if (mapObj != null) {
                            val keys = mapObj.keys()
                            while (keys.hasNext()) {
                                val id = keys.next()
                                val rank = mapObj.optInt(id, -1)
                                if (id.isNotBlank() && rank >= 0) rankById[id] = rank
                            }
                        }
                        if (rankById.isEmpty()) {
                            val ordered = result.optJSONArray("orderedIds")
                            if (ordered != null) {
                                for (i in 0 until ordered.length()) {
                                    val id = ordered.optString(i)
                                    if (id.isNotBlank()) rankById[id] = i
                                }
                            }
                        }
                        if (rankById.isNotEmpty()) {
                            _threads.update { threads -> sortThreadSummaries(threads.map { thread ->
                                rankById[thread.id]?.let { rank -> thread.copy(pinned = true, pinOrder = rank) } ?: thread
                            }) }
                        }
                        val tab = pending.args.optString("tab").ifBlank { backendTab(result.optString("backend")) }
                        val connId = pending.args.optString("connectorId").takeIf { it.isNotBlank() } ?: _selectedConnectorId.value
                        val syncedIds = if (rankById.isNotEmpty()) rankById.keys else buildList {
                            val arr = pending.args.optJSONArray("orderedIds")
                            if (arr != null) for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotBlank() }?.let(::add)
                        }
                        forgetCustomThreadOrderForThreads(connId, tab, syncedIds)
                        if (result.optBoolean("changed", true)) {
                            showToast("已同步到电脑端排序")
                        }
                    } else {
                        val reason = result.optString("reason").takeIf { it.isNotBlank() && it != "null" }
                        if (reason != null) _message.value = reason
                    }
                }
                if (pending?.action == "dsh.pending") {
                    _dshPending.value = parseDshPending(result as? JSONObject)
                    _dshPendingLoading.value = false
                }
                if (pending?.action == "dsh.answer") {
                    _dshPending.value = null
                    _dshPendingLoading.value = false
                    showToast((result as? JSONObject)?.optString("clicked")?.takeIf { it.isNotBlank() }?.let { "已在 DSH 桌面端选择：$it" } ?: "已提交到 DSH 桌面端")
                }
                if (result is JSONObject && pending?.action == "thread.settings.read") applyDshCatalog(result)
                if (pending?.action == "history.sync" && pending.threadId != null && (result as? JSONObject)?.optBoolean("queued", false) != true) {
                    val id = pending.threadId
                    scope.launch { delay(1_500); markHistorySyncing(id, false) }
                }
                if (pending?.action == "history.sync" && pending.threadId != null) {
                    val queued = (result as? JSONObject)?.optBoolean("queued", false) == true
                    // Merge the newest page into the visible cache. A normal
                    // reload here could display the stale Room snapshot again
                    // when the connector has just completed a backfill.
                    val id = pending.threadId
                    val generation = historyLoadGeneration
                    scope.launch {
                        runCatching { loadThread(id, mergeLatest = true) }
                        if (queued) {
                            // `queued=true` is only an acceptance receipt; the
                            // connector may still be replaying a large JSONL
                            // file. Give it a few bounded chances even when a
                            // realtime history.updated event is lost. This is
                            // deliberately finite so a broken relay cannot
                            // turn one open into a polling loop.
                            for (waitMs in HISTORY_SYNC_MERGE_RETRY_DELAYS_MS) {
                                delay(waitMs)
                                if (activeThreadId != id || historyLoadGeneration != generation || _connection.value != ConnectionState.Online) break
                                runCatching { loadThread(id, mergeLatest = true) }
                            }
                        }
                    }
                }
                if (pending?.action == "file.list" && result is JSONObject) {
                    _filePath.value = result.optString("path", pending.args.optString("path")); val rows = result.optJSONArray("items") ?: org.json.JSONArray(); val entries = mutableListOf<FileEntry>()
                    for (i in 0 until rows.length()) rows.optJSONObject(i)?.let { entries += FileEntry(it.optString("name"), it.optString("path"), it.optBoolean("directory"), it.optLong("size"), it.optLong("modifiedAt")) }
                    _files.value = entries
                }
            }
            "followup.snapshot" -> replaceFollowups(payload.optJSONArray("items") ?: org.json.JSONArray(), frame.optString("sourceDeviceId").takeIf { it.isNotBlank() && it != "null" })
            "followup.queued" -> upsertFollowup(payload)
            "followup.started" -> {
                threadId?.let { id ->
                    val item = parseFollowup(payload)
                    if (item != null) upsertFollowup(id, item.copy(state = "started", startedAt = payload.optLong("startedAt", frame.optLong("createdAt"))))
                    markTurnStarted(id)
                    setLiveStatus(id, "desktop_running")
                    reconcileDeliveredInstructions(id, _items.value)
                }
            }
            "followup.cancelled" -> {
                val target = threadId ?: payload.optString("threadId")
                val id = payload.optString("id")
                if (target.isNotBlank() && id.isNotBlank()) {
                    rememberClosedInstruction(target, id, frame.optString("sourceDeviceId").takeIf { it.isNotBlank() && it != "null" } ?: targetConnectorForThread(target))
                    if (pendingActions[id]?.threadId == target) acknowledgePendingInstruction(id)
                    removeFollowup(target, id)
                }
            }
            "followup.failed" -> {
                upsertFollowup(payload)
                val target = payload.optString("threadId").ifBlank { threadId.orEmpty() }
                notifyFollowupFailure(target, payload.optString("id"),
                    if (payload.optBoolean("needsConfirmation")) "发送结果尚未确认，请检查这条对话；系统不会自动重发"
                    else payload.optString("reason", "待发送指令失败"))
            }
            "steer.accepted" -> {
                threadId?.let { id ->
                    val requestId = payload.optString("requestId")
                    val queuedId = payload.optString("queuedItemId").ifBlank { requestId }
                    confirmStartFeedback(id, queuedId, "steered", frame.optLong("createdAt"))
                    markFollowupState(id, queuedId, "steered", confirmedAt = frame.optLong("createdAt"))
                    setLiveStatus(id, "desktop_running")
                }
                _message.value = null
            }
            "steer.deferred" -> {
                payload.optJSONObject("item")?.let(::upsertFollowup)
                val requestId = payload.optString("requestId")
                if (pendingActions[requestId]?.action == "turn.steer") {
                    // The answer card already shows its actual queue state.
                    // A delayed Desktop repaint is not a failed answer and
                    // must not open a contradictory global error dialog.
                    val text = pendingActions[requestId]?.args?.optString("text").orEmpty()
                    if (parseQuestionReplies(text).isEmpty()) showToast("当前阶段不能调整方向，已改为同一任务的下一条指令")
                }
            }
            "steer.uncertain" -> {
                val requestId = payload.optString("requestId")
                if (pendingActions[requestId]?.action == "turn.steer") {
                    _message.value = "调整方向是否送达无法确认，请在电脑端确认"
                }
            }
        }
    }

    private fun parseBackendCapabilities(result: JSONObject) {
        val caps = result.optJSONObject("backends")?.optJSONObject("claude")?.optJSONObject("capabilities") ?: return
        applyClaudeModelRows(caps.optJSONArray("models"), caps.optLong("modelsSnapshotAt", 0L))
    }

    private fun applyClaudeModelRows(rows: JSONArray?, snapshotAt: Long) {
        val models = parseClaudeModelRows(rows)
        if (models.isNotEmpty() || rows != null && snapshotAt > 0) {
            _claudeModels.value = models
            if (snapshotAt > 0) claudeModelSnapshotAt = snapshotAt
        }
    }

    // Pushed by the connector whenever Codex's quota changes (also from turns
    // run on the desktop), so the bar follows use instead of the last app open.
    private fun applyCodexUsage(payload: JSONObject) {
        val limits = payload.optJSONObject("rateLimitsByLimitId")?.optJSONObject("codex") ?: payload.optJSONObject("rateLimits")
        val (short, quota) = codexQuotaWindows(limits)
        val at = payload.optLong("snapshotAt", 0)
        // Old connectors may omit a window on a transient error. New snapshots
        // explicitly clear it, including logout/no-quota/account-read failure.
        if (at == 0L && quota == null && short == null) return
        val before = _capabilities.value
        val next = before.withCodexQuota(CodexQuotaUpdate(quota, at,
            payload.optString("accountFingerprint").takeIf { it.isNotBlank() && it != "null" },
            payload.optString("accountState").takeIf { it.isNotBlank() && it != "null" },
            payload.optString("error").takeIf { it.isNotBlank() && it != "null" },
            limits?.optString("planType")?.uppercase().orEmpty(), short))
        if (next == before) return
        _capabilities.value = next
        crypto.saveQuotaSnapshot(quota, short)
        if (next.quotaAccountFingerprint != before.quotaAccountFingerprint) refreshAfterAgentAccountChange("codex")
    }

    private fun parseCapabilities(result: org.json.JSONArray) {
        _accountsAvailable.value = result.optJSONObject(2)?.optString("accounts") == "accounts.v1"
        val modelRoot = result.optJSONObject(0) ?: JSONObject()
        val rows = modelRoot.optJSONArray("data") ?: modelRoot.optJSONArray("models") ?: org.json.JSONArray()
        val models = mutableListOf<String>(); val efforts = linkedSetOf<String>(); val tiers = linkedSetOf<String>()
        val effortsByModel = linkedMapOf<String, List<String>>()
        var defaultModel: String? = null
        val defaultEffortByModel = linkedMapOf<String, String>(); val tiersByModel = linkedMapOf<String, List<String>>()
        for (i in 0 until rows.length()) {
            val row = rows.optJSONObject(i) ?: continue
            val modelId = row.optString("id", row.optString("model")).takeIf(String::isNotBlank)
            modelId?.let(models::add)
            val modelEfforts = mutableListOf<String>()
            val effortRows = row.optJSONArray("supportedReasoningEfforts")
            if (effortRows != null) for (j in 0 until effortRows.length()) {
                val value = effortRows.opt(j)
                val effort = if (value is JSONObject) value.optString("reasoningEffort") else value.toString()
                efforts += effort
                modelEfforts += effort
            }
            if (modelId != null) effortsByModel[modelId] = orderedReasoningEfforts(modelEfforts)
            if (modelId != null && row.optBoolean("isDefault")) defaultModel = modelId
            row.optString("defaultReasoningEffort").takeIf { it.isNotBlank() && it != "null" }?.let { if (modelId != null) defaultEffortByModel[modelId] = it }
            // Newer Codex lists fast mode in additionalSpeedTiers; older ones used serviceTiers.
            // Some list it in both, as "fast" and "priority": that is one choice.
            val modelTiers = linkedSetOf<String>()
            for (key in listOf("additionalSpeedTiers", "serviceTiers")) {
                val tierRows = row.optJSONArray(key) ?: continue
                for (j in 0 until tierRows.length()) {
                    val value = tierRows.opt(j)
                    (if (value is JSONObject) value.optString("id") else value.toString()).takeIf { it.isNotBlank() }?.let(modelTiers::add)
                }
            }
            if ("fast" in modelTiers) modelTiers -= "priority"
            tiers += modelTiers
            if (modelId != null) tiersByModel[modelId] = modelTiers.toList()
        }
        val limitsRoot = result.optJSONObject(1)
        val limits = limitsRoot?.optJSONObject("rateLimits")
        val quotaError = limitsRoot?.optString("error")?.takeIf { it.isNotBlank() }
        val (shortQuota, longQuota) = codexQuotaWindows(limits)
        if (shortQuota != null || longQuota != null || quotaError == null) {
            capabilitiesRetryCount = 0
            capabilitiesRetryJob?.cancel()
        } else if (capabilitiesRetryCount < 3) {
            val attempt = capabilitiesRetryCount++
            capabilitiesRetryJob?.cancel()
            capabilitiesRetryJob = scope.launch {
                delay(2_000L shl attempt)
                if (relayConnected && _connection.value == ConnectionState.Online) runCatching { command("capabilities", null, capabilitiesArgs()) }
            }
        }
        val collaborationRows = result.optJSONObject(3)?.optJSONArray("data") ?: org.json.JSONArray()
        val collaborationModes = buildList {
            for (i in 0 until collaborationRows.length()) {
                val row = collaborationRows.optJSONObject(i)
                val mode = row?.optString("mode")?.ifBlank { row.optString("name") }
                    ?: collaborationRows.optString(i)
                if (mode.equals("plan", true) || mode.equals("default", true)) add(mode.lowercase())
            }
        }.distinct()
        _capabilities.value = _capabilities.value.copy(
            models = models.distinct(),
            efforts = orderedReasoningEfforts(efforts),
            tiers = tiers.distinct(),
            effortsByModel = effortsByModel,
            collaborationModes = collaborationModes,
            questionSkip = result.optJSONObject(2)?.optBoolean("questionSkip") == true,
            codexSandboxBlocked = result.optJSONObject(2)?.optBoolean("sandboxShellBlocked") == true,
            defaultModel = defaultModel,
            defaultEffortByModel = defaultEffortByModel,
            tiersByModel = tiersByModel,
        )
        limitsRoot?.let(::applyCodexUsage)
    }

    private fun parseThreadSettings(value: JSONObject): ThreadSettings {
        fun text(vararg keys: String): String? = keys.asSequence()
            .map { value.optString(it) }
            .firstOrNull { it.isNotBlank() && it != "null" }
        val approval = text("approvalPolicy", "approval_policy")
        val sandboxValue = value.opt("sandboxPolicy").takeUnless { it == null || it == JSONObject.NULL }
            ?: value.opt("sandbox_policy")
        val sandbox = when (sandboxValue) {
            is JSONObject -> sandboxValue.optString("type").takeIf { it.isNotBlank() }
            else -> sandboxValue?.toString()?.takeIf { it.isNotBlank() && it != "null" }
        }
        val permission = text("permissionMode", "permission_mode", "mode") ?: when {
            approval == "never" || sandbox?.contains("danger", true) == true -> "yolo"
            approval == "on-request" -> "auto"
            else -> "manual"
        }
        fun collaborationMode(key: String): String? {
            val collaborationValue = value.opt(key)
            return when (collaborationValue) {
            is JSONObject -> collaborationValue.optString("mode")
            else -> collaborationValue?.toString().orEmpty()
            }.takeIf { it.isNotBlank() && it != "null" }
                ?.let { if (it.equals("plan", true)) "plan" else "default" }
        }
        val collaboration = collaborationMode("effectiveCollaborationMode")
            ?: collaborationMode("collaborationMode")
            ?: "default"
        val desiredCollaboration = collaborationMode("desiredCollaborationMode") ?: collaboration
        return ThreadSettings(
            model = text("model"),
            effort = text("effort", "reasoningEffort", "reasoning_effort"),
            serviceTier = text("serviceTier", "service_tier"),
            approvalPolicy = approval,
            approvalsReviewer = text("approvalsReviewer", "approvals_reviewer"),
            sandboxPolicy = sandbox,
            permissionMode = permission,
            collaborationMode = collaboration,
            effectiveCollaborationMode = collaboration,
            desiredCollaborationMode = desiredCollaboration,
            modeSyncState = text("modeSyncState", "mode_sync_state") ?: "applied",
            modeSyncReason = text("reason", "modeSyncReason", "mode_sync_reason"),
            nextTurn = value.optBoolean("nextTurn"),
            pendingDesktop = value.optBoolean("pendingDesktop"),
        )
    }

    private fun applyThreadSettings(threadId: String, value: JSONObject, updatedAt: Long) {
        val eventAt = updatedAt.takeIf { it > 0L } ?: System.currentTimeMillis()
        val previousAt = threadSettingsUpdatedAt[threadId] ?: Long.MIN_VALUE
        if (eventAt < previousAt) {
            Log.d(LOG_TAG, "ignored stale settings thread=$threadId at=$eventAt latest=$previousAt")
            return
        }
        val incoming = parseThreadSettings(value)
        val current = _threadSettings.value[threadId]
        // While either mode switch is queued behind a Desktop-owned turn,
        // rollout polling can replay the previous mode with a newer timestamp.
        // Do not let that observer snapshot erase the user's pending choice;
        // an explicit pending/failed event or a matching confirmed event may
        // still replace it.
        val desired = current?.desiredCollaborationMode
        val incomingMode = incoming.effectiveCollaborationMode
        if (current?.modeSyncState == "pending" &&
            !desired.isNullOrBlank() &&
            incoming.modeSyncState == "applied" &&
            incomingMode != desired &&
            incoming.desiredCollaborationMode != desired) {
            Log.d(LOG_TAG, "ignored stale settings while $desired is pending thread=$threadId incoming=$incomingMode")
            return
        }
        threadSettingsUpdatedAt[threadId] = eventAt
        _threadSettings.value = _threadSettings.value + (threadId to incoming)
    }

    private suspend fun trimCache() {
        val file = context.getDatabasePath("fengzhu-cache.db")
        if (file.exists() && file.length() > 500L * 1024 * 1024) {
            database.cache().trimItems(300)
            // Trimming drops the least recently used rows of any conversation,
            // so a cache may now miss rows its saved stamp says it has: the
            // next open of each reads the newest page again.
            val stale = historyCachePrefs.all.keys.filter { it.startsWith("itemsCursor:") }
            if (stale.isNotEmpty()) historyCachePrefs.edit().apply { stale.forEach { remove(it) } }.apply()
        }
    }

    private fun historyCacheTimestampKey(threadId: String) = "syncedAt:$threadId"
    private fun historyCacheHasMoreKey(threadId: String) = "hasMore:$threadId"
    private fun historyCacheForceRefreshKey(threadId: String) = "forceRefresh:$threadId"

    private fun refreshAfterAgentAccountChange(backend: String) {
        requestThreadsRefresh()
        val id = activeThreadId ?: return
        if (_threads.value.firstOrNull { it.id == id }?.backend != backend) return
        Log.d(LOG_TAG, "agent account changed: refreshing current $backend conversation")
        // Read the computer again, not only its already-cached relay page.
        // These commands preserve the draft, scrollback and pending messages.
        requestHistoryBackfill(id)
        runCatching { loadThreadSettings(id) }
        scheduleActiveHistoryRefresh(id)
    }

    /**
     * Refresh the active conversation without cancelling an in-flight read.
     *
     * The connector may emit several history.updated frames while it is
     * tailing a large rollout.  The old implementation cancelled the current
     * HTTP request for every frame; on a busy thread that meant no request ever
     * reached the merge step and the phone stayed on its old cache forever.
     * Coalescing keeps one read alive and schedules a second pass when a frame
     * arrives during that read.
     */
    private fun scheduleActiveHistoryRefresh(threadId: String) {
        synchronized(historyRefreshLock) {
            if (activeThreadId != threadId) return
            historyRefreshPending.set(true)
            if (historyRefreshJob?.isActive == true) return
            val generation = ++historyRefreshGeneration
            historyRefreshJob = scope.launch {
                try {
                    while (isActive && activeThreadId == threadId) {
                        if (!historyRefreshPending.compareAndSet(true, false)) break
                        delay(250)
                        if (!isActive || activeThreadId != threadId) break
                        try {
                            loadThread(threadId, mergeLatest = true)
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (error: Exception) {
                            Log.w(LOG_TAG, "active history refresh failed thread=$threadId", error)
                        }
                    }
                } finally {
                    val restart = synchronized(historyRefreshLock) {
                        val current = historyRefreshGeneration == generation
                        if (current) historyRefreshJob = null
                        current && activeThreadId == threadId && historyRefreshPending.get()
                    }
                    if (restart) scheduleActiveHistoryRefresh(threadId)
                }
            }
        }
    }

    private fun shouldRequestHistoryBackfill(
        threadId: String,
        cached: List<HistoryItem>,
        latest: List<HistoryItem>,
    ): Boolean {
        val now = System.currentTimeMillis()
        val lastRequested = historyBackfillRequestedAt[threadId] ?: 0L
        if (now - lastRequested < HISTORY_BACKFILL_REQUEST_INTERVAL_MS) return false
        val cacheSyncedAt = historyCachePrefs.getLong(historyCacheTimestampKey(threadId), 0L)
        val cacheExpired = now - cacheSyncedAt >= HISTORY_CACHE_REFRESH_INTERVAL_MS
        val forced = historyCachePrefs.getBoolean(historyCacheForceRefreshKey(threadId), false)
        val cachedLatestAt = cached.maxOfOrNull { historyItemTimestamp(it) ?: 0L } ?: 0L
        val serverLatestAt = latest.maxOfOrNull { historyItemTimestamp(it) ?: 0L } ?: 0L
        val serverHasNewerItem = serverLatestAt > cachedLatestAt + 1_000L
        // The relay's thread summary and the history page are eventually
        // consistent.  A thread can therefore look fresh in Room while the
        // connector has appended newer rollout records that have not emitted
        // a history.updated event (for example after a phone resume).  The
        // first open while the socket is online is a cheap, idempotent probe:
        // the connector de-duplicates unchanged digests and only tails a file
        // that actually grew.  The per-thread cooldown above prevents a
        // Compose re-entry or a burst of lifecycle callbacks from flooding
        // history.sync.
        val onlineProbe = _connection.value == ConnectionState.Online
        return onlineProbe || forced || cacheExpired || cached.isEmpty() || latest.isEmpty() || serverHasNewerItem || historyCacheNeedsLatest(threadId, cached)
    }

    private fun requestHistoryBackfill(threadId: String) {
        val requestedAt = System.currentTimeMillis()
        historyBackfillRequestedAt[threadId] = requestedAt
        markHistorySyncing(threadId, true)
        runCatching {
            command("history.sync", threadId, JSONObject().put("threadId", threadId))
        }.onFailure {
            markHistorySyncing(threadId, false)
            historyBackfillRequestedAt.remove(threadId, requestedAt)
            Log.w(LOG_TAG, "history backfill request failed thread=$threadId", it)
        }
    }

    private fun historyCacheNeedsLatest(threadId: String, cached: List<HistoryItem>): Boolean {
        val threadUpdatedAt = _threads.value.firstOrNull { it.id == threadId }?.updatedAt ?: return false
        val cachedLatestAt = cached.maxOfOrNull { historyItemTimestamp(it) ?: 0L } ?: return false
        return threadUpdatedAt > cachedLatestAt + 1_000L
    }

    private fun saveHistoryCacheState(threadId: String, hasMore: Boolean) {
        historyCachePrefs.edit()
            .putLong(historyCacheTimestampKey(threadId), System.currentTimeMillis())
            .putBoolean(historyCacheHasMoreKey(threadId), hasMore)
            .putBoolean(historyCacheForceRefreshKey(threadId), false)
            .apply()
    }

    private suspend fun replayEvents(snapshotSequence: Long?, buffer: OrderedReplayBuffer<JSONObject>, webSocket: WebSocket, apply: (JSONObject) -> Unit) {
        val pageLimit = 500
        // A fresh install (or a reset sequence) used to replay every event the
        // relay still keeps, days of them, before anything new or any command
        // result could show. History and the thread list come from their own
        // APIs; only recent events (pending approvals, questions, live state)
        // matter here.
        var cursor = freshReplayStart(lastSequence, snapshotSequence, FRESH_REPLAY_EVENTS)
        if (cursor != lastSequence) Log.i(LOG_TAG, "event replay starts near the snapshot after=$cursor snapshot=$snapshotSequence")
        var pages = 0
        var processed = 0
        val startedAt = android.os.SystemClock.elapsedRealtime()
        fun completed() = Log.i(LOG_TAG, "event replay completed pages=$pages frames=$processed elapsedMs=${android.os.SystemClock.elapsedRealtime() - startedAt}")
        if (snapshotSequence != null && cursor >= snapshotSequence) return
        while (true) {
            if (socket !== webSocket) throw CancellationException("连接已切换")
            val response = get("/api/${if (usingV2()) "v2" else "v1"}/events?after=$cursor&limit=$pageLimit")
            pages += 1
            val array = response.getJSONArray("items")
            for (i in 0 until array.length()) {
                val frame = array.getJSONObject(i)
                val sequence = frame.optLong("sequence")
                check(sequence > cursor) { "事件回放顺序无效" }
                if (snapshotSequence != null && sequence > snapshotSequence) { completed(); return }
                if (!buffer.replay(frame, apply)) throw CancellationException("连接已切换")
                cursor = sequence
                processed += 1
            }
            val hasMore = response.opt("hasMore") as? Boolean
            if (replayPageFinished(array.length(), pageLimit, cursor, snapshotSequence, hasMore)) { completed(); return }
            yield()
        }
    }

    private fun decodeThread(row: JSONObject, readSnapshot: ThreadReadSnapshot): ThreadSummary? = runCatching {
        val id = row.getString("id"); val value = crypto.decrypt("history.thread", id, id, row.getString("nonce"), row.getString("ciphertext"))
        // 0: nothing said in it yet (a fresh fork); it still began at a known time.
        val activityAt = if (value.has("activityAt") && !value.isNull("activityAt"))
            value.optLong("activityAt").takeIf { it > 0L } ?: value.optLong("createdAt").coerceAtLeast(0L) else null
        val updatedAt = activityAt ?: value.optLong("updatedAt")
        ThreadSummary(id, value.optString("title", "Codex task"), value.optString("cwd"), value.opt("status")?.toString() ?: "idle",
            updatedAt, value.optBoolean("archived"), row.optString("connectorId"),
            value.optBoolean("pinned"), value.optInt("pinOrder", -1),
            effectiveUnread(value.optBoolean("unread"), updatedAt, readSnapshot.readAt(id)),
            value.optString("backend", "codex").ifBlank { "codex" },
            value.optString("note").takeIf { it != "null" }.orEmpty(),
            value.optBoolean("desktopLive"),
            parseDesktopWaiting(value.optJSONObject("waiting")),
            value.optString("model").takeIf { it != "null" }.orEmpty(),
            readSnapshot.readAt(id),
            activityAt, codexQuestions = parseCodexQuestionState(id, value.optJSONObject("codexQuestions")),
            desktopId = value.optString("desktopId").takeIf { it != "null" }.orEmpty())
            .let { if (isRunningThreadStatus(it.status)) it.copy(status = settledStatus(it)) else it }
    }.getOrNull()

    /** Rows stored on the phone carry no computer: those were seen on the selected one. */
    private fun settledStatus(thread: ThreadSummary): String {
        val cacheKey = usageCacheKey(thread.id, thread.connectorId.ifBlank { _selectedConnectorId.value.orEmpty() })
        val stopKey = turnStopKey(cacheKey)
        return storedThreadStatus(thread.status, thread.updatedAt,
            completedAt = historyCachePrefs.getLong("completion-sort:$cacheKey", 0L),
            stoppedAt = historyCachePrefs.getLong(stopKey, 0L),
            stoppedStatus = historyCachePrefs.getString("$stopKey:status", null) ?: "failed")
    }

    private fun parseDesktopWaiting(value: JSONObject?): DesktopWaiting? = value?.let { w ->
        fun JSONObject.text(key: String) = optString(key).takeIf { it != "null" }.orEmpty()
        val questions = w.optJSONArray("questions")?.let { array ->
            (0 until array.length()).mapNotNull { array.optJSONObject(it) }.map { q ->
                val options = q.optJSONArray("options")?.let { opts ->
                    (0 until opts.length()).mapNotNull { opts.optJSONObject(it) }.map { WaitingOption(it.text("label"), it.text("description")) }
                }.orEmpty()
                WaitingQuestion(q.text("question"), q.text("header"), q.optBoolean("multiSelect"), options, q.optBoolean("allowOther", true))
            }
        }.orEmpty()
        val choices = w.optJSONArray("choices")?.let { array ->
            (0 until array.length()).mapNotNull { array.optString(it).trim().takeIf { value -> value.isNotBlank() && value != "null" } }
        }.orEmpty()
        DesktopWaiting(w.text("kind"), w.text("tool"), w.text("requestId"), w.text("summary"), w.text("description"), questions,
            phoneCanAnswer = w.optBoolean("answerable", true), autoOption = w.optBoolean("autoOption", true), canSkip = w.optBoolean("canSkip"),
            choices = choices)
    }

    /** Pi: the models PI WEB offers for this session, and its current model / thinking level. */
    suspend fun newTaskModels(backend: String): List<Pair<String, String>> = withContext(Dispatchers.IO) {
        require(backend in setOf("pi", "hermes", "dsh"))
        val result = commandResult(requestCommand("$backend.models.list", null, JSONObject(), 30_000))
        val rows = result.optJSONArray("models") ?: error("请确认电脑端 Agent 已连接，并更新连接器")
        (0 until rows.length()).mapNotNull { index ->
            val row = rows.optJSONObject(index) ?: return@mapNotNull null
            val id = row.optString("id").trim().takeIf(String::isNotBlank) ?: return@mapNotNull null
            id to row.optString("label").ifBlank { id }
        }.distinctBy { it.first }
    }

    suspend fun antigravityProjects(): List<AntigravityProject> = withContext(Dispatchers.IO) {
        val result = commandResult(requestCommand("antigravity.projects.list", null, JSONObject(), 20_000))
        parseAntigravityProjects(result)
    }

    suspend fun antigravityNewTaskModels(refresh: Boolean = false): List<AntigravityNewTaskModel> = withContext(Dispatchers.IO) {
        val result = commandResult(
            requestCommand("antigravity.models.list", null, JSONObject().put("refresh", refresh), if (refresh) 60_000 else 20_000),
        )
        parseAntigravityNewTaskModels(result)
    }

    suspend fun piModels(threadId: String): PiModelChoice = withContext(Dispatchers.IO) {
        val result = commandResult(requestCommand("pi.models", threadId, JSONObject().put("threadId", threadId), 75_000))
        val models = result.optJSONObject("catalog")?.optJSONArray("models")?.let { array ->
            (0 until array.length()).mapNotNull { array.optJSONObject(it) }.filter { it.optBoolean("enabled", true) }.map {
                PiModel(it.optString("provider"), it.optString("id"), it.optString("name").ifBlank { it.optString("id") }, it.optLong("contextWindow"), it.optBoolean("reasoning"))
            }
        }.orEmpty()
        val levels = result.optJSONObject("thinkingLevels")?.optJSONArray("levels")?.let { array -> (0 until array.length()).map { array.optString(it) } }.orEmpty()
        val status = result.optJSONObject("status")
        val model = status?.optJSONObject("model")
        PiModelChoice(models, levels, model?.let { "${it.optString("provider")}/${it.optString("id")}" }.orEmpty(), status?.optString("thinkingLevel").orEmpty())
    }

    /** Pi relay providers from PI WEB (no API keys, only whether one is saved). */
    suspend fun piProviders(): List<PiProvider> = withContext(Dispatchers.IO) {
        val array = commandResult(requestCommand("pi.providers.list", null, JSONObject(), 30_000)).optJSONArray("providers") ?: return@withContext emptyList()
        (0 until array.length()).mapNotNull { array.optJSONObject(it) }.map { p ->
            val models = p.optJSONArray("models")?.let { m -> (0 until m.length()).mapNotNull { m.optJSONObject(it) } }.orEmpty().map { m ->
                val cost = m.optJSONObject("cost")
                fun price(key: String) = cost?.opt(key)?.takeIf { it is Number }?.toString()?.removeSuffix(".0").orEmpty()
                PiProviderModel(m.optString("id"), price("input"), price("output"), m.optLong("contextWindow").takeIf { it > 0 }?.toString().orEmpty())
            }
            PiProvider(p.optString("id"), p.optString("name"), p.optString("baseUrl"), p.optString("api"), p.optBoolean("hasKey"), models, p.optString("revision"))
        }
    }

    /**
     * Save a Pi relay provider. [apiKey] blank keeps the saved key; it is sent
     * end-to-end encrypted to the computer, which hands it to PI WEB only.
     */
    suspend fun savePiProvider(provider: PiProvider, apiKey: String) = withContext(Dispatchers.IO) {
        val models = org.json.JSONArray()
        provider.models.filter { it.id.isNotBlank() }.forEach { m ->
            val cost = JSONObject()
            m.inputCost.toDoubleOrNull()?.let { cost.put("input", it) }
            m.outputCost.toDoubleOrNull()?.let { cost.put("output", it) }
            models.put(JSONObject().put("id", m.id.trim()).apply {
                if (cost.length() > 0) put("cost", cost)
                m.contextWindow.toLongOrNull()?.takeIf { it > 0 }?.let { put("contextWindow", it) }
            })
        }
        val body = JSONObject().put("id", provider.id).put("name", provider.name.trim()).put("baseUrl", provider.baseUrl.trim())
            .put("api", provider.api).put("models", models)
        if (provider.revision.isNotBlank()) body.put("revision", provider.revision)
        if (apiKey.isNotBlank()) body.put("apiKey", apiKey)
        val result = commandResult(requestCommand("pi.providers.save", null, JSONObject().put("provider", body), 30_000))
        check(result.optBoolean("saved")) { result.optString("error").ifBlank { "保存失败" } }
    }

    /** Fetch what the computer waits for; throws with the computer's reason when it could not. */
    suspend fun readDesktopPrompt(threadId: String) {
        val result = requestCommand("claude.desktop.read", threadId, JSONObject().put("threadId", threadId), 60_000)
        check(result.optBoolean("ok")) { result.optString("error").takeIf { it.isNotBlank() && it != "null" } ?: "没能读取电脑上的选项" }
    }

    /** Answer a desktop prompt; throws with the computer's reason when it could not. */
    suspend fun answerDesktopPrompt(threadId: String, requestId: String, choice: String?, answers: List<QuestionAnswer>?, feedback: String?) {
        val args = JSONObject().put("threadId", threadId).put("requestId", requestId)
        if (choice != null) args.put("choice", choice)
        if (answers != null) args.put("answers", org.json.JSONArray(answers.map { JSONObject().put("labels", org.json.JSONArray(it.labels)).put("other", it.other) }))
        if (!feedback.isNullOrBlank()) args.put("feedback", feedback)
        val result = requestCommand("claude.desktop.answer", threadId, args, 60_000)
        check(result.optBoolean("ok")) { result.optString("error").takeIf { it.isNotBlank() && it != "null" } ?: "电脑端没能处理" }
    }

    // updatedAt is the computer's time for the change. null = the phone's own
    // optimistic guess (it just sent something): shown at once, but it does
    // not move the watermark. The phone clock can run seconds ahead of the
    // computer's (seen: 6 s), and a guess stamped with it made the computer's
    // own "completed" for a quick turn look stale: the task stayed "running"
    // and no reminder came.
    private val requestedCompactions = java.util.concurrent.ConcurrentHashMap<String, Long>()

    fun compact(threadId: String) {
        command("thread.compact", threadId, JSONObject().put("threadId", threadId))
        requestedCompactions[threadId] = System.currentTimeMillis()
    }

    private fun setLiveStatus(threadId: String, reportedStatus: String, updatedAt: Long? = null, turnId: String? = null, quiet: Boolean = false, fromEvent: Boolean = false) {
        if (!isTurnBusyStatus(reportedStatus) && !isCompactingThreadStatus(reportedStatus)) requestedCompactions.remove(threadId)
        val status = statusDuringRequestedCompaction(reportedStatus, requestedCompactions[threadId], System.currentTimeMillis())
        if (updatedAt == null) {
            updateTurnDuration(threadId, status, System.currentTimeMillis(), turnId, quiet)
            if (_liveStatuses.value[threadId] != status) _liveStatuses.value = _liveStatuses.value + (threadId to status)
            return
        }
        val eventAt = updatedAt.takeIf { it > 0 } ?: System.currentTimeMillis()
        val previousAt = liveStatusUpdatedAt[threadId] ?: Long.MIN_VALUE
        if (eventAt < previousAt) {
            Log.d(LOG_TAG, "ignored stale status thread=$threadId status=$status at=$eventAt latest=$previousAt")
            return
        }
        if (shouldIgnoreBusyStatusReplay(status, lastCompletedTurnId[threadId], turnId)) {
            // The connector may finish a turn, then an older watcher slice
            // arrives with that same turn's progress records. Keep the
            // terminal state and do not schedule a second reminder.
            Log.d(LOG_TAG, "ignored terminal-turn replay thread=$threadId turn=$turnId status=$status")
            return
        }
        val sawStart = turnStartedAt.containsKey(threadId)
        val observedRunning = isTurnBusyStatus(_liveStatuses.value[threadId].orEmpty())
        var newCompletion = false
        // Keep the terminal identity even when the phone did not observe the
        // matching start (for example, it was backgrounded). This still lets
        // a same-turn running replay be discarded without manufacturing a
        // second duration or completion reminder.
        // A silent completion is not a terminal identity: the same turn may still resume.
        if (!quiet && status.lowercase() in setOf("completed", "failed", "cancelled", "canceled", "aborted", "interrupted") &&
            turnStartedAt[threadId] == null && !turnId.isNullOrBlank()) {
            lastCompletedTurnId[threadId] = turnId
        }
        liveStatusUpdatedAt[threadId] = eventAt
        if (isTurnBusyStatus(status) && !isTurnBusyStatus(_liveStatuses.value[threadId].orEmpty())) stopFeedback.newTurn(threadId)
        if (stopFeedback.terminal(threadId, status, quiet)) KhVibration.stopped(context, appVisible)
        // A replay is harmless: keep the actual source timestamp, never the phone's receipt time.
        // Quiet/inferred endings are not proof. Older agents may omit a turn ID,
        // so accept their terminal event only if this phone observed the start.
        if (isConfirmedCompletionForSort(status, quiet, updatedAt, turnId, turnStartedAt.containsKey(threadId))) {
            val key = completionTimeKey(threadId)
            synchronized(tokenUsageLock) {
                val priorAt = historyCachePrefs.getLong(key, 0L)
                val priorTurnId = historyCachePrefs.getString("$key:turn", null)
                // Some connector status refreshes carry a new publication time
                // for the same turn. They must not make an old task look new.
                if (isNewCompletionForSort(eventAt, turnId, priorAt, priorTurnId)) {
                    newCompletion = !turnId.isNullOrBlank()
                    historyCachePrefs.edit().putLong(key, eventAt).putString("$key:turn", turnId.orEmpty()).apply()
                    _completionTimes.update { it + (threadId to maxOf(eventAt, it[threadId] ?: 0L)) }
                }
            }
        }
        if (isConfirmedTurnStop(status, quiet, updatedAt)) {
            val key = turnStopKey(usageCacheKey(threadId))
            if (eventAt > historyCachePrefs.getLong(key, 0L)) {
                historyCachePrefs.edit().putLong(key, eventAt).putString("$key:status", status.lowercase()).apply()
            }
        }
        if (!quiet && status.lowercase() in setOf("completed", "failed", "cancelled", "canceled", "aborted", "interrupted")) {
            _codexQuestionStates.value[threadId]?.takeIf { question ->
                question.pending && eventAt >= question.askedAt && (turnId.isNullOrBlank() || question.turnId == null || question.turnId == turnId)
            }?.let { applyCodexQuestionState(it.copy(questions = emptyList(), updatedAt = maxOf(it.updatedAt, eventAt)), notify = false) }
        }
        if (!sawStart && (newCompletion || observedRunning && turnId.isNullOrBlank()) &&
            recoverCompletionNotice(status, quiet, fromEvent, updatedAt, System.currentTimeMillis(),
                newCompletion, observedRunning, _threads.value.firstOrNull { it.id == threadId }?.phoneReadAt ?: 0L)) {
            // A heartbeat may be the only evidence of the running phase. Do
            // not invent a start time or write a fake duration in that case.
            scheduleTurnNotice(threadId, "completed", null, null, confirmed = true)
        }
        updateTurnDuration(threadId, status, eventAt, turnId, quiet, fromEvent)
        if (_liveStatuses.value[threadId] == status) return
        Log.d(LOG_TAG, "live status thread=$threadId status=$status at=$eventAt")
        _liveStatuses.value = _liveStatuses.value + (threadId to status)
    }

    private fun withDesktopPinSnapshots(items: List<ThreadSummary>): List<ThreadSummary> =
        withDesktopPins(
            withDesktopPins(withDesktopCodexPins(items, desktopCodexPins), desktopClaudePins, "claude"),
            desktopAntigravityPins,
            "antigravity",
        )

    private fun reconcileDesktopCodexPins(payload: JSONObject) =
        reconcileDesktopPins(payload, "codexPins", "codex", desktopCodexPins, desktopCodexPinsAt)

    private fun reconcileDesktopClaudePins(payload: JSONObject) =
        reconcileDesktopPins(payload, "claudePins", "claude", desktopClaudePins, desktopClaudePinsAt)

    private fun reconcileDesktopAntigravityPins(payload: JSONObject) =
        reconcileDesktopPins(payload, "antigravityPins", "antigravity", desktopAntigravityPins, desktopAntigravityPinsAt)

    private fun hasPendingPinReorder(connectorId: String, backend: String): Boolean =
        pendingActions.values.any { pending ->
            if (pending.action != "thread.pin.reorder") return@any false
            val pendingTab = pending.args.optString("tab").ifBlank {
                pending.threadId?.let { id -> _threads.value.firstOrNull { it.id == id }?.backend }?.let(::backendTab).orEmpty()
            }
            val pendingConn = pending.args.optString("connectorId").takeIf { it.isNotBlank() }
                ?: pending.targetConnector?.takeIf { it.isNotBlank() }
                ?: _selectedConnectorId.value
            pendingTab == backend && (pendingConn.isNullOrBlank() || pendingConn == connectorId)
        }

    private fun savedDesktopPins(): Map<String, List<List<String>>> =
        historyCachePrefs.all.entries.filter { it.key.startsWith(SAVED_PINS_PREFIX) }
            .groupBy({ it.key.removePrefix(SAVED_PINS_PREFIX).substringBefore(':') }) { entry ->
                runCatching { JSONArray(entry.value as String).let { list -> (0 until list.length()).map(list::getString) } }.getOrDefault(emptyList())
            }

    private fun reconcileDesktopPins(
        payload: JSONObject,
        key: String,
        backend: String,
        pins: MutableMap<String, List<String>>,
        pinsAt: MutableMap<String, Long>,
    ) {
        // Missing means an older/offline connector; an explicit empty list
        // means Desktop has no pins. Do not turn missing data into an unpin.
        val snapshot = payload.optJSONObject(key) ?: return
        val connectorId = snapshot.optString("connectorId").takeIf { it.isNotBlank() && it != "null" } ?: return
        val array = snapshot.optJSONArray("ids") ?: return
        val at = payload.optLong("sentAt")
        if (at <= 0 || at < (pinsAt[connectorId] ?: 0)) return
        val ids = (0 until array.length()).map { array.opt(it) }
        if (ids.any { it !is String || it.isBlank() }) return
        val next = ids.filterIsInstance<String>().distinct()
        pinsAt[connectorId] = at
        // Legacy CachedThread rows omit connectorId. Fetch their ownership
        // once after startup so an old page's pins can be reconciled too,
        // without guessing that another computer's tasks belong to this one.
        if (desktopPinOwnershipRefresh == null && _threads.value.any { backendTab(it.backend) == backend && it.connectorId.isBlank() }) {
            desktopPinOwnershipRefresh = scope.launch {
                runCatching { refreshThreads(full = true) }
                    .onFailure { desktopPinOwnershipRefresh = null }
            }
        }
        val previous = pins.put(connectorId, next)
        if (previous != next) historyCachePrefs.edit().putString("$SAVED_PINS_PREFIX$backend:$connectorId", JSONArray(next).toString()).apply()
        val knownPinnedIds = _threads.value
            .filter { it.connectorId == connectorId && backendTab(it.backend) == backend && it.pinned }
            .map { it.id }
        val toClear = desktopPinCustomOrderIdsToClear(
            previousPins = previous,
            nextPins = next,
            knownPinnedIds = knownPinnedIds,
            hasPendingReorder = hasPendingPinReorder(connectorId, backend),
        )
        if (toClear.isNotEmpty()) {
            forgetCustomThreadOrderForThreads(connectorId, backend, toClear)
            if (_selectedConnectorId.value.isNullOrBlank() || _selectedConnectorId.value == connectorId) {
                forgetCustomThreadOrderForThreads(null, backend, toClear)
            }
        }
        if (previous == next) return
        _threads.update { threads -> sortThreadSummaries(withDesktopPinSnapshots(threads)) }
        requestThreadsRefresh()
    }

    private fun reconcileAgentOpenStates(payload: JSONObject) {
        val agents = payload.optJSONObject("agents") ?: return
        val connectorId = payload.optString("connectorId").takeIf { it.isNotBlank() && it != "null" } ?: return
        payload.optJSONObject("installed")?.let { installed ->
            val map = installed.keys().asSequence().mapNotNull { id -> (installed.opt(id) as? Boolean)?.let { id to it } }.toMap()
            _agentInstalledByConnector.update { it + (connectorId to map) }
        }
        payload.optJSONObject("system")?.let { system ->
            val platform = system.optString("platform").takeIf { it.isNotBlank() && it != "null" } ?: return@let
            val home = system.optString("home").takeIf { it.isNotBlank() && it != "null" }
            val hermes = system.optString("hermes").takeIf { it.isNotBlank() && it != "null" }
            // A Mac connector from 0.3.15 on starts new Antigravity tasks too.
            // A Mac connector from 0.3.21 on drives Claude desktop through khLink.app.
            val next = ComputerSystem(platform, home, hermes, system.optBoolean("antigravityNew", false), system.optBoolean("claudeDesktop", false))
            if (_computerSystemByConnector.value[connectorId] != next) _computerSystemByConnector.update { it + (connectorId to next) }
        }
        val at = payload.optLong("sentAt")
        if (at <= 0 || at < (agentSnapshots[connectorId]?.first ?: 0)) return
        val states = HOME_AGENT_IDS.mapNotNull { id -> (agents.opt(id) as? Boolean)?.let { id to it } }.toMap()
        agentSnapshots[connectorId] = at to states
        _agentOpenStatesByConnector.update { it + (connectorId to states) }
        if (_selectedConnectorId.value.isNullOrBlank() || _selectedConnectorId.value == connectorId) _agentOpenStates.value = states
    }

    private fun reconcileLiveStatusSnapshot(payload: JSONObject) {
        val rows = payload.optJSONArray("activeThreads") ?: return
        val active = buildMap {
            for (index in 0 until rows.length()) {
                val row = rows.optJSONObject(index) ?: continue
                val threadId = row.optString("threadId").takeIf { it.isNotBlank() } ?: continue
                val status = row.optString("status").takeIf { it.isNotBlank() } ?: continue
                put(threadId, status)
            }
        }
        val snapshotAt = payload.optLong("sentAt", 0L)
        val activeAt = buildMap {
            for (index in 0 until rows.length()) {
                val row = rows.optJSONObject(index) ?: continue
                val threadId = row.optString("threadId").takeIf { it.isNotBlank() } ?: continue
                val updatedAt = row.optLong("updatedAt", snapshotAt)
                if (updatedAt > 0L) put(threadId, updatedAt)
            }
        }
        val current = _liveStatuses.value
        // A delayed heartbeat must not roll a newer event back. Preserve any
        // currently-live row that is absent from an older snapshot; it can be
        // retired only by a snapshot observed at/after its last event time.
        val effectiveActive = buildMap {
            active.forEach { (threadId, status) ->
                val eventAt = activeAt[threadId] ?: snapshotAt
                val previousAt = liveStatusUpdatedAt[threadId]
                if (previousAt == null || eventAt <= 0L || eventAt >= previousAt) {
                    put(threadId, status)
                } else {
                    // Keep a newer local status, if one exists; otherwise the
                    // stale snapshot is ignored rather than resurrecting it.
                    current[threadId]?.let { put(threadId, it) }
                }
            }
        }.toMutableMap()
        current.forEach { (threadId, status) ->
            if (threadId in active || !(isTurnBusyStatus(status) || isBackgroundTaskStatus(status))) return@forEach
            val previousAt = liveStatusUpdatedAt[threadId]
            val canRetire = snapshotAt <= 0L || previousAt == null || snapshotAt >= previousAt
            if (!canRetire) effectiveActive[threadId] = status
        }
        val knownThreads = _threads.value.associate { it.id to it.status }
        var next = reconcileLiveStatusSnapshot(current, effectiveActive, knownThreads)
        // Only this computer's tasks: other computers have their own snapshot.
        // A missing Codex row is not proof its turn finished; show unknown
        // until an explicit terminal event or a later live snapshot arrives.
        val connectorId = payload.optString("connectorId").takeIf { it.isNotBlank() && it != "null" }
        if (connectorId != null) {
            val ownThreads = _threads.value.filter { it.connectorId == connectorId }
            val ownIds = ownThreads.mapTo(HashSet()) { it.id }
            val retired = retireLongAbsentBusyStatuses(next.filterKeys { it in ownIds }, active.keys, liveAbsentSince, snapshotAt, liveStatusUpdatedAt, scopeIds = ownIds)
            if (retired.isNotEmpty()) {
                Log.d(LOG_TAG, "retired stale running statuses ${retired.joinToString()}")
                next = applyAbsentStatusRetirement(next, retired, ownThreads.associate { it.id to it.backend })
            }
        }
        // Do not stamp snapshots with the phone receive time. A heartbeat can
        // be delivered after a newer status event, and that local timestamp
        // would make the event look stale forever. Keep the desktop's
        // observation time as the ordering source instead.
        activeAt.forEach { (threadId, updatedAt) ->
            val previousAt = liveStatusUpdatedAt[threadId] ?: Long.MIN_VALUE
            if (updatedAt >= previousAt) liveStatusUpdatedAt[threadId] = updatedAt
        }
        // Absence from a heartbeat is intentionally not a terminal event. The
        // connector may be between polls, may send a partial snapshot while it
        // is recovering, or may have raced a status frame. Only an explicit
        // thread.status/codex terminal event should announce completion and
        // close the duration; otherwise a running task briefly looked finished
        // and then reappeared on the next heartbeat.
        if (next != current) _liveStatuses.value = next
        active.forEach { (id, status) -> noteWaiting(id, status, activeAt[id] ?: 0L) }
    }

    // A waiting status newer than the last look (the connector stamps it with
    // the time the prompt appeared): fetch what the prompt asks, which also
    // raises the reminder (announceWaitingPrompts). Once per prompt.
    private val waitingSeenAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    @Volatile private var waitingFetch: kotlinx.coroutines.Job? = null
    private fun noteWaiting(threadId: String, status: String, updatedAt: Long) {
        if (!isWaitingThreadStatus(status) || updatedAt <= 0L) return
        if (updatedAt <= (waitingSeenAt[threadId] ?: 0L)) return
        waitingSeenAt[threadId] = updatedAt
        if (waitingFetch?.isActive == true) return
        waitingFetch = scope.launch { delay(1_500); runCatching { refreshThreads() } }
    }

    private fun turnDurationStartedKey(threadId: String) = "turnStarted:$threadId"
    private fun turnDurationCompletedKey(threadId: String) = "turnCompleted:$threadId"
    private fun turnDurationMsKey(threadId: String) = "turnDurationMs:$threadId"
    private fun turnDurationStatusKey(threadId: String) = "turnDurationStatus:$threadId"

    private fun restoreTurnDuration(threadId: String) {
        if (_turnDurations.value.containsKey(threadId)) return
        val duration = historyCachePrefs.getLong(turnDurationMsKey(threadId), 0L)
        if (duration <= 0L) return
        _turnDurations.value = _turnDurations.value + (threadId to TurnDuration(
            startedAt = historyCachePrefs.getLong(turnDurationStartedKey(threadId), 0L),
            completedAt = historyCachePrefs.getLong(turnDurationCompletedKey(threadId), 0L),
            durationMs = duration,
            terminalStatus = historyCachePrefs.getString(turnDurationStatusKey(threadId), "completed") ?: "completed",
        ))
    }

    private fun markTurnStarted(threadId: String, at: Long = System.currentTimeMillis(), turnId: String? = null) {
        if (threadId.isBlank() || at <= 0L) return
        if (isSameTurnStatusReplay(lastCompletedTurnId[threadId], turnId)) return
        val afterSilence = silentlyEnded.remove(threadId)
        pendingTurnEnds.remove(threadId)?.let { (start, job) ->
            job.cancel()
            Log.d(LOG_TAG, "turn end withdrawn thread=$threadId (running again)")
            turnStartedAt[threadId] = start ?: at
            if (!turnId.isNullOrBlank()) turnStartedTurnId[threadId] = turnId
            return
        }
        // After a silent end, a different turn id is a new turn: time it from now,
        // not from the older turn whose end was never seen.
        val timed = turnStartedTurnId[threadId]
        if (afterSilence && !turnId.isNullOrBlank() && timed != null && timed != turnId) {
            turnStartedAt.remove(threadId)
            turnStartedTurnId.remove(threadId)
        }
        turnStartedAt.putIfAbsent(threadId, at)
        if (!turnId.isNullOrBlank()) turnStartedTurnId.putIfAbsent(threadId, turnId)
    }

    private fun updateTurnDuration(threadId: String, status: String, eventAt: Long, turnId: String? = null, quiet: Boolean = false, fromEvent: Boolean = false) {
        if (threadId.isBlank()) return
        val normalized = status.lowercase()
        if (shouldClearUnknownTurnTracking(normalized, quiet)) {
            // A turn abandoned before the computer reboot has no proven end.
            // Drop its old timer and any delayed notice; a later real turn
            // starts a fresh timer and can still announce its actual end.
            pendingTurnEnds.remove(threadId)?.second?.cancel()
            turnStartedAt.remove(threadId)
            turnStartedTurnId.remove(threadId)
            silentlyEnded.remove(threadId)
            return
        }
        // After a reconnect the relay replays old status events (seen: days
        // old, a "running" then a "completed" for every pinned task). Timed on
        // arrival they looked like one-second turns and rang a false
        // "已完成" for each. An old "running" must not start a turn; an old
        // end still closes a turn the phone saw start live (it may have
        // finished while the phone was away).
        if ((isTurnBusyStatus(status) || normalized == "compacting") && isStaleStatusEvent(eventAt, System.currentTimeMillis())) return
        // Both ends are timed on the phone's clock, when the status arrives: the
        // computer's clock can differ by seconds, and a start and an end from
        // different clocks gave zero or negative turns (no reminder at all).
        if (isTurnBusyStatus(status) || normalized == "compacting") {
            if (shouldIgnoreBusyStatusReplay(status, lastCompletedTurnId[threadId], turnId)) return
            markTurnStarted(threadId, turnId = turnId)
            return
        }
        if (isBackgroundTaskStatus(status)) {
            val pendingEnd = pendingTurnEnds.remove(threadId)
            pendingEnd?.second?.cancel()
            if (pendingEnd != null) {
                pendingEnd.first?.let { turnStartedAt.putIfAbsent(threadId, it) }
            }
            return
        }
        if (normalized !in setOf("completed", "failed", "cancelled", "canceled", "idle")) return
        // A completion read from silence (no end event: a long command or a quiet
        // model step) only clears the badge. The turn may still be running, so its
        // start is kept, nothing is timed, and no reminder is made. Its real end,
        // when it comes, is announced as usual.
        if (isSilentCompletion(normalized, quiet)) { silentlyEnded.add(threadId); return }
        silentlyEnded.remove(threadId)
        // The persisted turnDurationStartedKey only ever holds the start time
        // of the LAST turn this function already computed a duration for — it
        // is written here, not when a turn starts. Falling back to it for a
        // stray/duplicate terminal event (no in-memory turnStartedAt entry,
        // e.g. a status replay after a connector reconnect) recomputed a
        // larger and larger bogus duration against that same old start time
        // every time, without ever converging. Only a live-tracked start
        // (markTurnStarted, or the busy-inference above) is trustworthy here.
        val started = turnStartedAt[threadId] ?: return
        val completedTurnId = turnId?.takeIf { it.isNotBlank() } ?: turnStartedTurnId[threadId]
        if (isSameTurnStatusReplay(lastCompletedTurnId[threadId], completedTurnId)) return
        val completed = maxOf(System.currentTimeMillis(), started)
        val duration = (completed - started).coerceAtLeast(1L)
        turnStartedAt.remove(threadId)
        turnStartedTurnId.remove(threadId)
        if (!completedTurnId.isNullOrBlank()) lastCompletedTurnId[threadId] = completedTurnId
        historyCachePrefs.edit()
            .putLong(turnDurationStartedKey(threadId), started)
            .putLong(turnDurationCompletedKey(threadId), completed)
            .putLong(turnDurationMsKey(threadId), duration)
            .putString(turnDurationStatusKey(threadId), normalized)
            .apply()
        _turnDurations.value = _turnDurations.value + (threadId to TurnDuration(started, completed, duration, normalized))
        val confirmed = fromEvent && eventAt > 0 && !isStaleStatusEvent(eventAt, completed)
        scheduleTurnNotice(threadId, normalized, started, duration, confirmed)
    }

    private fun scheduleTurnNotice(threadId: String, status: String, started: Long?, duration: Long?, confirmed: Boolean) {
        val wait = reminderDelayMs(status, duration ?: 0L, confirmed) ?: return
        val ticket = sessionSnapshotGuard.capture()
        val job = scope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            delay(wait)
            if (_threads.value.none { it.id == threadId } && sessionSnapshotGuard.isCurrent(ticket)) {
                // A new desktop conversation can finish before the index sync.
                runCatching { kotlinx.coroutines.withTimeoutOrNull(4_000) { refreshThreads() } }
            }
            sessionSnapshotGuard.publish(ticket) {
                val pending = pendingTurnEnds[threadId] ?: return@publish
                if (pending.second !== coroutineContext[Job] || !pendingTurnEnds.remove(threadId, pending)) return@publish
                if (shouldAnnounceSettledTurnEnd(status, _liveStatuses.value[threadId])) {
                    announceTurnEnd(threadId, status, duration)
                }
            }
        }
        pendingTurnEnds.put(threadId, started to job)?.second?.cancel()
        job.start()
    }

    private companion object {
        const val LOG_TAG = "FengzhuBridge"
        // A file.read chunk's bytes, put on the decrypted payload (never serialised).
        private const val FILE_BLOB_FIELD = "_blob"
        private const val FETCH_CHUNK = 512 * 1024
        // Fast links may use up to eight chunks; slow uploads retain the old limit of three.
        // Long enough for a chunk queued behind the others on such an upload.
        private const val FETCH_CHUNK_TIMEOUT_MS = 120_000L
        private const val FETCHED_META = ".khlink-fetched.json"
        private const val PARTIAL_META = ".khlink-partial.json"
        private const val FRESHNESS_TIMEOUT_MS = 8_000L
        const val MAX_ATTACHMENT_BYTES = 25L * 1024L * 1024L
        const val UPLOAD_CHUNK_BYTES = 64 * 1024
        const val UPLOAD_READ_TIMEOUT_MS = 30_000L
        const val UPLOAD_OPERATION_TIMEOUT_MS = 180_000L
        const val HISTORY_PAGE_SIZE = 30
        // Recently active conversations kept warm in the local cache.
        const val HISTORY_PREFETCH_THREADS = 8
        const val HISTORY_IMAGE_CACHE_BYTES = 200L * 1024 * 1024
        const val ONBOARDING_KEY = "onboarding_v1"
        // Events a fresh install replays before going live.
        const val FRESH_REPLAY_EVENTS = 500L
        // Opened as plain text: phones rarely have a viewer registered for these.
        val TEXT_EXTENSIONS = setOf("txt", "md", "markdown", "log", "csv", "tsv", "json", "jsonl", "yaml", "yml", "toml", "ini", "cfg", "conf",
            "xml", "html", "htm", "css", "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "kt", "kts", "java", "rs", "go", "c", "h", "cpp", "hpp",
            "cs", "sh", "ps1", "bat", "cmd", "sql", "gradle", "properties", "vue", "svelte", "rb", "php", "swift", "dart", "lua", "r", "tex")
        const val FULL_THREAD_SYNC_PAGE_SIZE = 100
        // 50 pages * 100 threads = 5000, comfortably above any real account's
        // thread count while still bounding a full paginated refresh's worst
        // case (a broken/never-ending `before` cursor) to a fixed number of
        // requests instead of looping forever.
        const val FULL_THREAD_SYNC_MAX_PAGES = 50
        const val FULL_THREAD_SYNC_DONE_KEY = "fullThreadSyncDone"
        const val SAVED_PINS_PREFIX = "desktopPins:"
        // Keep the Room cursor well below Android's per-window limit. Large
        // assistant/tool records remain available through the online history
        // API and are deliberately not used as startup cache rows.
        // Keep a 6000-row cache bounded in memory; very large tool blobs are
        // still available from the online history endpoint when opened.
        const val HISTORY_CACHE_ITEM_MAX_CHARS = 64 * 1024
        const val HISTORY_CACHE_REFRESH_INTERVAL_MS = 30_000L
        const val HISTORY_BACKFILL_REQUEST_INTERVAL_MS = 10_000L
        const val HISTORY_SYNC_INDICATOR_TIMEOUT_MS = 45_000L
        const val HISTORY_SYNC_RECONNECT_PROBE_DELAY_MS = 250L
        val HISTORY_SYNC_MERGE_RETRY_DELAYS_MS = longArrayOf(1_500L, 5_000L, 12_000L)
        const val LEGAL_VERSION = LegalCopy.VERSION
        // A Claude desktop switch drives its window and can take 20-30 s; allow some room.
        const val SETTINGS_SWITCH_TIMEOUT_MS = 90_000L
        // The connector publishes a one-second presence heartbeat. Allow a
        // longer grace window because Android can suspend an IO dispatcher or
        // briefly pause the radio while an idle screen is open; a real dead
        // connection is still detected promptly enough for automatic recovery.
        const val CONNECTOR_HEARTBEAT_TIMEOUT_MS = 30_000L
        // Mobile radio resume and relay TLS handshakes can legitimately take
        // longer than twelve seconds. Allow one slow handshake to complete
        // before declaring a transport outage and starting another socket.
        const val CONNECT_ATTEMPT_TIMEOUT_MS = 20_000L
        // ColorOS can pause delivery of the one-second heartbeat for several
        // seconds while an activity is backgrounded, even though the
        // foreground service keeps the same socket alive. Do not tear down a
        // healthy transport on every short app switch; the 30s watchdog still
        // replaces a genuinely dead socket.
        const val RESUME_HEARTBEAT_GRACE_MS = 15_000L
        const val SEND_ACK_TIMEOUT_MS = 30_000L
        const val PAIRING_FALLBACK_TIMEOUT_MS = 10 * 60_000L
        const val KEY_WAIT_TIMEOUT_MS = 3 * 60_000L
        const val ACCOUNT_KEY_REFRESH_INTERVAL_MS = 15_000L
        const val OFFLINE_NO_CALLBACK_RETRY_MS = 60_000L
    }

    private fun targetFollowupIds(requestId: String, pending: PendingAction): List<String> = when (pending.action) {
        "followup.steer" -> listOfNotNull(pending.args.optString("id").takeIf { it.isNotBlank() })
        "followup.steer_all" -> pending.args.optJSONArray("ids")?.let { arr ->
            (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { id -> id.isNotBlank() } }
        }.orEmpty()
        else -> listOf(requestId)
    }

    private fun replaceFollowups(rows: org.json.JSONArray, sourceConnector: String? = null) {
        val grouped = mutableMapOf<String, MutableList<QueuedInstruction>>()
        val owners = _threads.value.associate { it.id to it.connectorId }
        // Each computer sends its own whole queue; another computer's rows stay.
        if (sourceConnector != null) {
            _queuedInstructions.value.forEach { (threadId, values) ->
                val owner = owners[threadId]
                if (!owner.isNullOrBlank() && owner != sourceConnector) grouped.getOrPut(threadId) { mutableListOf() }.addAll(values)
            }
        }
        val snapshotIdsByThread = mutableMapOf<String, MutableSet<String>>()
        for (i in 0 until rows.length()) rows.optJSONObject(i)?.let { row ->
            parseFollowup(row)?.let { item ->
                val tid = row.optString("threadId")
                if (tid.isBlank() || tid == "null" || !matchesPendingRoute(item.id, sourceConnector, tid)) return@let
                // A positive match in the owning computer's persisted queue
                // is also a receipt. An omitted ID proves nothing.
                if (item.origin != "desktop" && pendingActions[item.id]?.threadId == tid) acknowledgePendingInstruction(item.id)
                val connector = sourceConnector ?: targetConnectorForThread(tid)
                if (isDismissedFailure(tid, item, connector)) {
                    if (row.optString("backend") == "codex" || _threads.value.any { it.id == tid && it.backend == "codex" }) {
                        syncClosedFailure(tid, item, connector)
                    }
                    return@let
                }
                grouped.getOrPut(tid) { mutableListOf() }.add(item)
                snapshotIdsByThread.getOrPut(tid) { mutableSetOf() }.add(item.id)
            }
        }
        val now = System.currentTimeMillis()
        // Keep locally-created rows that have not reached terminal state when
        // the connector refreshes its snapshot, except stale pending/desktop_queued
        // rows omitted from the owning connector's snapshot (e.g. cancelled on desktop).
        val transient = _queuedInstructions.value.flatMap { (threadId, values) ->
            val owner = owners[threadId]
            val authoritativeForThread = sourceConnector == null || owner.isNullOrBlank() || owner == sourceConnector
            val seenInSnapshot = snapshotIdsByThread[threadId].orEmpty()
            values.filter { item ->
                if (item.origin == "desktop" || isDismissedFailure(threadId, item)) return@filter false
                if (authoritativeForThread && item.connectorReportedFailure && item.state == "failed" && item.id !in seenInSnapshot) return@filter false
                if (item.state !in setOf("pending", "dispatching", "desktop_queued", "sending", "started", "steered", "failed", "uncertain")) return@filter false
                val staleOmittedQueued = authoritativeForThread &&
                    item.state in setOf("pending", "desktop_queued") &&
                    item.id !in seenInSnapshot &&
                    !item.awaitingEnqueueAck &&
                    item.id !in pendingInstructionRetries &&
                    now - item.createdAt >= 15_000L
                !staleOmittedQueued
            }.map { item ->
                val antigravity = _threads.value.firstOrNull { it.id == threadId }?.backend == "antigravity"
                val expired = item.state == "sending" &&
                    item.id !in pendingInstructionRetries &&
                    now - item.createdAt >= if (antigravity) 90_000L else SEND_ACK_TIMEOUT_MS
                threadId to if (expired) item.copy(
                    state = "uncertain",
                    reason = "发送结果尚未确认，请检查电脑上的对话；请勿重复发送",
                ) else item
            }
        }
        transient.forEach { (threadId, item) -> grouped.getOrPut(threadId) { mutableListOf() }.add(item) }
        _queuedInstructions.value = grouped.mapValues { (_, value) ->
            value.groupBy { it.id }.values.map { variants -> variants.reduce(::mergeQueuedInstruction) }
                .sortedBy { it.createdAt }
        }
        // A reconnect can deliver the follow-up snapshot after history.updated.
        // Reconcile once more so an already visible user message cannot be
        // reintroduced as a stale pending queue row.
        activeThreadId?.let { threadId -> reconcileDeliveredInstructions(threadId, _items.value) }
    }

    private fun upsertFollowup(row: JSONObject) {
        val item = parseFollowup(row) ?: return; val threadId = row.optString("threadId")
        upsertFollowup(threadId, item)
    }

    private fun upsertFollowup(threadId: String, item: QueuedInstruction, acknowledge: Boolean = true) {
        if (isDismissedFailure(threadId, item)) return
        confirmStartFeedback(threadId, item.id, item.state, item.startedAt)
        // The queued event is emitted at the desktop persistence boundary,
        // before UI dispatch. It is therefore a valid acknowledgement even
        // when the command.result frame is delayed or lost during reconnect.
        if (acknowledge) acknowledgePendingInstruction(item.id)
        val previous = _queuedInstructions.value[threadId].orEmpty().firstOrNull { it.id == item.id }
        val merged = previous?.let { mergeQueuedInstruction(it, item) } ?: item
        val current = _queuedInstructions.value[threadId].orEmpty().filterNot { it.id == item.id } + merged
        _queuedInstructions.value = _queuedInstructions.value + (threadId to current.sortedBy { it.createdAt })
    }

    private fun upsertOptimisticFollowup(threadId: String, item: QueuedInstruction) {
        if (_queuedInstructions.value[threadId].orEmpty().any { it.id == item.id }) return
        upsertFollowup(threadId, item, acknowledge = false)
    }

    private fun markFollowupState(
        threadId: String,
        id: String,
        state: String,
        reason: String? = null,
        confirmedAt: Long? = null,
        forceTerminalFailure: Boolean = false,
    ) {
        if (id.isBlank()) return
        // History can retire the optimistic row before its receipt arrives.
        // Feedback is keyed by the submitted request, not by the visible row.
        val startedAt = confirmedAt ?: System.currentTimeMillis()
        confirmStartFeedback(threadId, id, state, startedAt)
        val item = _queuedInstructions.value[threadId].orEmpty().firstOrNull { it.id == id } ?: return
        val updated = item.copy(
            state = state,
            reason = reason,
            awaitingEnqueueAck = item.awaitingEnqueueAck && state == "uncertain",
            blocking = if (state in setOf("started", "steered")) false else item.blocking,
            startedAt = if (state in setOf("started", "steered")) startedAt else item.startedAt,
        )
        if (forceTerminalFailure && state == "failed") {
            val current = _queuedInstructions.value[threadId].orEmpty().filterNot { it.id == id } + updated
            _queuedInstructions.value = _queuedInstructions.value + (threadId to current.sortedBy { it.createdAt })
            return
        }
        upsertFollowup(threadId, updated)
    }

    private fun startFeedbackKey(threadId: String, requestId: String) = "${usageCacheKey(threadId)}:$requestId"

    private fun persistStartFeedback() {
        // Identifiers/times only: no message, account identity or local path.
        startFeedbackPrefs.edit().putString("pending", JSONObject(startFeedback.snapshot()).toString()).apply()
    }

    private fun confirmStartFeedback(threadId: String, requestId: String, state: String, startedAt: Long?) {
        if (requestId.isBlank() || state !in setOf("started", "steered")) return
        val shouldPlay = synchronized(startFeedback) {
            val confirmed = startFeedback.confirm(startFeedbackKey(threadId, requestId), state, startedAt, System.currentTimeMillis())
            persistStartFeedback()
            confirmed
        }
        if (shouldPlay) KhVibration.started(context, appVisible)
    }

    private fun notifyFollowupFailure(threadId: String, id: String, reason: String) {
        val item = _queuedInstructions.value[threadId].orEmpty().firstOrNull { it.id == id } ?: return
        if (activeThreadId == threadId && isQueuedInstructionDelivered(item, _items.value)) {
            reconcileDeliveredInstructions(threadId, _items.value)
            return
        }
        val backend = _threads.value.firstOrNull { it.id == threadId }?.backend
        val show = followupFailureNotices.claim(threadId, item, activeThreadId, backend)
        followupNoticePrefs.edit().putStringSet("seen", followupFailureNotices.snapshot()).apply()
        if (show) _message.value = reason
    }

    private fun rememberClosedInstruction(threadId: String, id: String, connector: String? = targetConnectorForThread(threadId)) {
        historyCachePrefs.edit().putBoolean(dismissedFailureKey(threadId, id, connector), true).apply()
    }

    private fun removeFollowup(threadId: String, id: String) {
        _queuedInstructions.update { queues ->
            val rows = queues[threadId] ?: return@update queues
            val remaining = rows.filterNot { it.id == id }
            if (remaining.isEmpty()) queues - threadId else queues + (threadId to remaining)
        }
    }

    private fun parseFollowup(row: JSONObject): QueuedInstruction? {
        val id = row.optString("id"); val text = row.optString("text"); val attachments = queuedAttachments(row.optJSONArray("attachments"))
        if (id.isBlank() || (text.isBlank() && attachments.isEmpty())) return null
        return QueuedInstruction(id, text, row.optLong("createdAt", System.currentTimeMillis()), row.optString("state", "pending"),
            row.optString("reason").takeIf { it.isNotBlank() && it != "null" }, row.optLong("startedAt").takeIf { it > 0 },
            row.optString("origin", "mobile"), attachments, row.optLong("stateVersion"),
            row.optBoolean("blocking", true), row.optLong("historyAfterOrder").takeIf { row.has("historyAfterOrder") && !row.isNull("historyAfterOrder") }, row.optBoolean("queueRequested", false),
            connectorReportedFailure = row.optString("state") == "failed",
            queuedInOriginalCodex = row.optBoolean("queuedInOriginalCodex"),
            waitingForCodexWriter = row.optBoolean("waitingForCodexWriter"))
    }

    private fun reconcileDeliveredInstructions(threadId: String, history: List<HistoryItem>) {
        // A page of replies and tool rows alone can still retire an old started message.
        if (_queuedInstructions.value[threadId].isNullOrEmpty() || history.isEmpty()) return
        // A matching history row can retire a queued message even if the phone
        // missed its started receipt during a reconnect.
        _queuedInstructions.update { queues ->
            val pending = queues[threadId] ?: return@update queues
            val remaining = pending.filterNot { isQueuedInstructionDelivered(it, history) }
            when {
                remaining.size == pending.size -> queues
                remaining.isEmpty() -> queues - threadId
                else -> queues + (threadId to remaining)
            }
        }
    }

    private fun updateThreadActivity(threadId: String?, updatedAt: Long) {
        if (threadId == null) return
        _threads.update { threads -> sortThreadSummaries(threads.map { item ->
            if (item.id == threadId) item.copy(updatedAt = maxOf(item.updatedAt, updatedAt),
                activityAt = item.activityAt?.let { maxOf(it, updatedAt) }) else item
        }) }
    }

    private fun decodeItem(threadId: String, row: JSONObject): HistoryItem? = runCatching {
        val value = crypto.decrypt("history.item", threadId, row.getString("id"), row.getString("nonce"), row.getString("ciphertext"))
        if (isInternalContextMessage(value.optString("text")) ||
            isLegacyClaudeCompactionSummary(value.optString("type"), value.optString("text"),
                _threads.value.firstOrNull { it.id == threadId }?.backend)) return@runCatching null
        // Items an older connector uploaded that should never have been shown.
        if (value.optString("type") == "hidden") return@runCatching null
        // Connector 0.1.14 mislabeled normal rollout event messages as errors.
        if (isLegacyMisclassifiedRolloutError(value.optString("type"), row.getLong("itemOrder"))) return@runCatching null
        val images = mutableListOf<HistoryImage>()
        value.optJSONArray("images")?.let { array ->
            for (index in 0 until array.length()) {
                val image = array.optJSONObject(index) ?: continue
                val data = image.optString("data").takeIf { it.startsWith("data:image/", true) } ?: continue
                images += HistoryImage(data, image.optString("mimeType").takeIf { it.isNotBlank() && it != "null" })
            }
        }
        value.optString("imageData").takeIf { it.startsWith("data:image/", true) }?.let {
            if (images.none { image -> image.data == it }) images += HistoryImage(it, value.optString("mimeType").takeIf(String::isNotBlank))
        }
        val rawText = value.optString("text")
        val type = value.optString("type")
        val text = sanitizeHistoryText(rawText).ifBlank {
            if (containsLocalImageMarkup(rawText) && type.contains("user", true)) "图片附件" else ""
        }
        val imageRefs = mutableListOf<HistoryImageRef>()
        value.optJSONArray("imageRefs")?.let { array ->
            for (index in 0 until array.length()) {
                val ref = array.optJSONObject(index) ?: continue
                val id = ref.optString("ref").takeIf { it.isNotBlank() } ?: continue
                imageRefs += HistoryImageRef(id, ref.optString("mimeType", "image/png"), ref.optLong("bytes"))
            }
        }
        val questions = parseCodexQuestions(value.optJSONArray("questions"))
        HistoryItem(row.getString("id"), row.getLong("itemOrder"), type, text,
            value.optString("status").takeIf { it.isNotBlank() && it != "null" }, value.optBoolean("truncated"), images,
            value.optLong("createdAt", 0L).takeIf { it > 0L } ?: row.optLong("createdAt", 0L),
            imageRefs = imageRefs, questions = questions, durationMs = value.optLong("durationMs"),
            sourceMessageId = value.optString("sourceMessageId").takeIf { it.isNotBlank() && it != "null" },
            nextStep = if (type == "claudeWrapUp") parseClaudeNextStep(value.optJSONObject("nextStep")) else null,
            taskList = if (type == "claudeTaskList") parseClaudeTaskList(value.optJSONObject("taskList")) else null,
            files = if (type == "sentFiles") parseSentFiles(value.optJSONArray("files")) else emptyList(),
            light = value.optBoolean("light"))
    }.getOrNull()

    private fun decodeCachedItem(threadId: String, row: CachedItem): HistoryItem? = decodeItem(threadId,
        JSONObject().put("id", row.id).put("itemOrder", row.itemOrder).put("nonce", row.nonce).put("ciphertext", row.ciphertext).put("createdAt", row.createdAt))

    private suspend fun decodeCachedHistory(threadId: String, rows: List<CachedItem>): List<HistoryItem> {
        val context = currentCoroutineContext()
        return rows.asReversed().mapNotNull { row ->
            context.ensureActive()
            decodeCachedItem(threadId, row)
        }
    }

    private data class CachedHistoryWindow(val items: List<HistoryItem> = emptyList(), val hasOlder: Boolean = false) {
        fun hasOlderAfter(trimmedBefore: Long?): Boolean =
            hasOlder && (trimmedBefore == null || (items.firstOrNull()?.order ?: Long.MIN_VALUE) > trimmedBefore)
    }

    /** Leave old rows on disk until the reader scrolls, including on an offline phone. */
    private suspend fun readCachedWindow(threadId: String, before: Long? = null, size: Int = HISTORY_PAGE_SIZE * 2): CachedHistoryWindow {
        val dao = database.cache()
        var cursor = before
        while (true) {
            val rows = if (cursor == null) dao.items(threadId, size + 1, HISTORY_CACHE_ITEM_MAX_CHARS)
                else dao.itemsBefore(threadId, cursor, size + 1, HISTORY_CACHE_ITEM_MAX_CHARS)
            val visible = decodeCachedHistory(threadId, rows.take(size))
            val hasOlder = rows.size > size
            if (visible.isNotEmpty() || !hasOlder) return CachedHistoryWindow(visible, hasOlder)
            // A whole window may contain only hidden system items. Progress by
            // raw order so it cannot strand older readable messages.
            cursor = rows[size - 1].itemOrder
        }
    }

    // The demo build has no session: every request fails quietly instead of
    // reaching a server or marking a login as expired.
    private suspend fun token(): String = if (BuildConfig.DEMO) throw kotlinx.coroutines.CancellationException("demo") else tokenMutex.withLock {
        val sessionTicket = sessionSnapshotGuard.capture()
        crypto.access()?.takeIf { crypto.expires() > System.currentTimeMillis() + 30_000 }?.let { return@withLock it }
        val body = JSONObject().put("deviceId", crypto.deviceId()).put("refreshToken", crypto.refresh())
        if (usingV2()) body.put("accountId", crypto.accountId())
        val refreshPath = if (usingV2()) "/api/v2/session/refresh" else "/api/v1/auth/refresh"
        val result = try {
            post("${serverUrl()}$refreshPath", body, null, authClient)
        } catch (error: Exception) {
            if (refreshAuthFailureAction((error as? HttpStatusException)?.statusCode) == AuthFailureAction.REQUIRE_REAUTH) {
                sessionSnapshotGuard.publish(sessionTicket) { onRefreshTokenRejected(error.message ?: "登录需要重新验证") }
            }
            throw error
        }
        val saved = sessionSnapshotGuard.publish(sessionTicket) {
            if (usingV2()) crypto.saveV2Session(crypto.server(), requireNotNull(crypto.accountId()), crypto.deviceId(),
                result.getString("accessToken"), result.getString("refreshToken"), result.getLong("expiresAt"), resetSequence = false)
            else crypto.saveSession(crypto.server(), crypto.deviceId(), result.getString("accessToken"), result.getString("refreshToken"), result.getLong("expiresAt"))
        }
        if (!saved) throw CancellationException("会话已切换")
        result.getString("accessToken")
    }

    private suspend fun invalidateMatchingAccessToken(rejectedToken: String) = tokenMutex.withLock {
        if (crypto.access() == rejectedToken) crypto.invalidateAccessToken()
    }

    private suspend fun get(path: String): JSONObject = withContext(Dispatchers.IO) {
        val sessionTicket = sessionSnapshotGuard.capture()
        if (directMode()) {
            val id = UUID.randomUUID().toString(); val result = kotlinx.coroutines.CompletableDeferred<JSONObject>()
            directReads[id] = result
            try {
                sendFrame("direct.request", null, JSONObject().put("requestId", id).put("path", path))
                return@withContext kotlinx.coroutines.withTimeout(45_000) { result.await() }
            } finally { directReads.remove(id) }
        }
        var lastError: IOException? = null
        repeat(2) { attempt ->
            try {
                val server = serverUrl()
                val access = token()
                if (!sessionSnapshotGuard.isCurrent(sessionTicket)) throw CancellationException("会话已切换")
                val request = Request.Builder().url(server + path).header("Authorization", "Bearer $access").build()
                val retryAfterAuth = client.newCall(request).execute().use { response ->
                    if (!sessionSnapshotGuard.isCurrent(sessionTicket)) throw CancellationException("会话已切换")
                    if (response.code == 401) {
                        if (attempt == 0) {
                            return@use true
                        }
                        sessionSnapshotGuard.publish(sessionTicket) { onAccessTokenRejected("401: 访问令牌已失效", access) }
                    }
                    return@withContext parse(response)
                }
                if (retryAfterAuth) {
                    invalidateMatchingAccessToken(access)
                    return@repeat
                }
            } catch (error: IOException) {
                lastError = error
                if (attempt < 1) delay(600L) else throw error
            }
        }
        throw lastError ?: IOException("网络读取失败")
    }

    private fun post(url: String, body: JSONObject, token: String?, httpClient: OkHttpClient = client): JSONObject {
        val sessionTicket = sessionSnapshotGuard.capture()
        val builder = Request.Builder().url(normalizeRequestUrl(url)).post(body.toString().toRequestBody("application/json".toMediaType()))
        token?.let { builder.header("Authorization", "Bearer $it") }
        httpClient.newCall(builder.build()).execute().use {
            if (token != null && it.code == 401 && sessionSnapshotGuard.isCurrent(sessionTicket)) {
                onAccessTokenRejected("401: 访问令牌已失效", token)
            }
            return parse(it)
        }
    }

    private fun normalizeRequestUrl(value: String): String {
        val scheme = when {
            value.startsWith("https://", ignoreCase = true) -> "https://"
            value.startsWith("http://", ignoreCase = true) -> "http://"
            else -> return value
        }
        val remainder = value.substring(scheme.length).replace(Regex("/+"), "/")
        return scheme + remainder
    }

    private fun parse(response: Response): JSONObject {
        val text = response.body?.string().orEmpty()
        if (!response.isSuccessful) throw HttpStatusException(response.code, "${response.code}: $text")
        return if (text.isBlank()) JSONObject() else JSONObject(text)
    }

    private fun clampCacheFileName(name: String, maxBytes: Int = 240): String {
        if (name.toByteArray(Charsets.UTF_8).size <= maxBytes) return name
        val dot = name.lastIndexOf('.')
        val ext = if (dot in 1 until name.length - 1 && name.length - dot <= 20) name.substring(dot) else ""
        val extBytes = ext.toByteArray(Charsets.UTF_8).size
        val stemBudget = (maxBytes - extBytes).coerceAtLeast(16)
        val stem = if (ext.isEmpty()) name else name.substring(0, dot)
        val out = StringBuilder()
        var used = 0
        var i = 0
        while (i < stem.length) {
            val cp = stem.codePointAt(i)
            val ch = String(Character.toChars(cp))
            val len = ch.toByteArray(Charsets.UTF_8).size
            if (used + len > stemBudget) break
            out.append(ch)
            used += len
            i += Character.charCount(cp)
        }
        return (if (out.isEmpty()) "file" else out.toString()) + ext
    }

    private fun uniqueFile(directory: File, name: String): File {
        directory.mkdirs(); val safe = name.ifBlank { "download.bin" }; var target = File(directory, safe); var index = 1
        while (target.exists()) { val stem = safe.substringBeforeLast('.', safe); val ext = safe.substringAfterLast('.', ""); target = File(directory, "$stem-${index++}${if (ext.isBlank()) "" else ".$ext"}") }
        return target
    }
}
