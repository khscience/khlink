package vip.fengzhu.bridge

import android.app.Application
import android.content.Intent
import androidx.core.content.ContextCompat
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.Job
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.ensureActive
import org.json.JSONObject
import java.net.SocketTimeoutException

internal fun userFacingUiError(cause: Throwable, fallback: String): String {
    val message = cause.message?.trim().orEmpty()
    return when {
        isRetryableCodexAgentLoopError(message) -> "Codex 后台正在恢复，消息和图片已保存，稍后会自动重试"
        cause is SocketTimeoutException ||
            message.equals("timeout", ignoreCase = true) ||
            message.contains("timed out", ignoreCase = true) -> "连接超时，请稍后重试"
        message.isBlank() -> fallback
        else -> message
    }
}

class BridgeViewModel(application: Application) : AndroidViewModel(application) {
    val repository = (application as FengzhuApplication).repository
    val connection = repository.connection
    val threads = repository.threads
    val threadsLoaded = repository.threadsLoaded
    val executionStatuses = repository.liveStatuses
    val stoppingThreads = repository.stoppingThreads
    val stopConfirmedThreads = repository.stopConfirmedThreads
    val codexQuestionStates = repository.codexQuestionStates
    val liveStatuses = combine(executionStatuses, codexQuestionStates, repository.threads) { statuses, questions, threads ->
        statuses + questions.filterValues { it.pending }.mapValues { (id, question) ->
            codexQuestionDisplayStatus(statuses[id] ?: threads.firstOrNull { it.id == id }?.status.orEmpty(), question)
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyMap())
    val agentOpenStates = repository.agentOpenStates
    val agentOpenStatesByConnector = repository.agentOpenStatesByConnector
    val agentInstalledByConnector = repository.agentInstalledByConnector
    val computerSystemByConnector = repository.computerSystemByConnector
    internal val connectorCompatibility = repository.connectorCompatibility
    private val _visibleAgents = MutableStateFlow(repository.visibleAgents())
    val visibleAgents: StateFlow<Set<String>> = _visibleAgents
    private val _agentOrder = MutableStateFlow(repository.visibleAgentOrder())
    val agentOrder: StateFlow<List<String>> = _agentOrder
    val customThreadOrders: StateFlow<Map<String, CustomThreadOrder>> = repository.customThreadOrders
    val queuedInstructions = repository.queuedInstructions
    val openHistory = repository.openHistory
    val historyLoadState = repository.historyLoadState
    val approval = repository.approval
    val statusText = repository.statusText
    val computerScreens = repository.computerScreens
    fun setComputerKeepAwake(enabled: Boolean) {
        runCatching { repository.setComputerKeepAwake(enabled) }.onFailure { _uiError.value = userFacingUiError(it, "无法修改电脑屏幕唤醒设置") }
    }
    val phoneNetworkAvailable = repository.phoneNetworkAvailable
    val capabilities = repository.capabilities
    val claudeConsent = repository.claudeConsent
    val accountsAvailable = repository.accountsAvailable
    val agentAccounts = repository.agentAccounts
    val accountRequestPending = repository.accountRequestPending
    val accountReadErrors = repository.accountReadErrors
    fun setClaudeConsent(enabled: Boolean) = repository.setClaudeConsent(enabled)
    fun refreshAgentAccounts(backend: String) = viewModelScope.launch { runCatching { repository.refreshAgentAccounts(backend) } }
    fun switchAgentAccount(target: String, operation: String) = viewModelScope.launch {
        runCatching { repository.switchAgentAccount(target, operation) }.onFailure { _uiError.value = userFacingUiError(it, "账号切换暂时不可用") }
    }
    val claudeModels = repository.claudeModels
    /** Conversations whose model / mode switch has not been answered yet. */
    val switchingSettings = repository.switchingSettings
    val historySyncing = repository.historySyncing
    val threadSettings = repository.threadSettings
    val conversationUsage = repository.conversationUsage
    val completionTimes = repository.completionTimes
    fun preparePinnedCompletionSort(threads: List<ThreadSummary>) = repository.preparePinnedCompletionSort(threads)
    fun cancelPinnedCompletionSort() = repository.cancelPinnedCompletionSort()
    val agentUsage = repository.agentUsage
    fun loadAgentUsage(backend: String) = repository.loadAgentUsage(backend)
    fun dismissAgentUsage() = repository.dismissAgentUsage()
    val tokenDashboard = repository.tokenDashboard
    fun loadTokenDashboard(range: TokenDashboardRange = TokenDashboardRange.TODAY, refresh: Boolean = false) =
        repository.loadTokenDashboard(range, refresh)
    val tokenDisplayUnit = repository.tokenDisplayUnit
    fun saveTokenDisplayUnit(unit: TokenDisplayUnit) = repository.saveTokenDisplayUnit(unit)
    val lightMode = repository.lightMode
    fun saveLightMode(enabled: Boolean) = repository.saveLightMode(enabled)
    val mutedThreadIds: StateFlow<Set<String>> = repository.mutedThreadIds
    fun setThreadMuted(threadId: String, muted: Boolean) = repository.setThreadMuted(threadId, muted)
    val showPcLoad = repository.showPcLoad
    val hideGroupedThreads = repository.hideGroupedThreads
    val autoDownloadUpdates = repository.autoDownloadUpdates
    fun saveAutoDownloadUpdates(enabled: Boolean) = repository.saveAutoDownloadUpdates(enabled)
    fun saveShowPcLoad(enabled: Boolean) = repository.saveShowPcLoad(enabled)
    fun saveHideGroupedThreads(enabled: Boolean) = repository.saveHideGroupedThreads(enabled)
    val lightDetails = repository.lightDetails
    val lightFetching = repository.lightFetching
    val lightProgress = repository.lightProgress
    private val lightFetchJobs = LightDetailFetchJobs()
    fun loadLightDetails(threadId: String) = viewModelScope.launch { runCatching { repository.loadLightDetails(threadId) } }
    fun fetchLightDetails(threadId: String, placeholders: List<HistoryItem>): Job {
        val job = viewModelScope.launch(start = CoroutineStart.LAZY) {
            repository.fetchLightDetails(threadId, placeholders)?.let { _uiError.value = "详细过程没有取回：$it" }
        }
        lightFetchJobs.add(threadId, job)
        job.start()
        return job
    }
    fun cancelLightDetails(threadId: String) {
        lightFetchJobs.cancel(threadId)
    }
    val usageLoading = repository.usageLoading
    val turnDurations = repository.turnDurations
    val attachments = repository.attachments
    val message = repository.message
    val files = repository.files
    val filePath = repository.filePath
    val devices = repository.devices
    val selectedConnectorId = repository.selectedConnectorId
    val agentConnectorIds = repository.agentConnectorIds
    val updateAvailable = repository.updateAvailable
    val updateDownload = repository.updateDownload
    val pairingLogin = repository.pairingLogin
    val account = repository.account
    val createdThreadId = repository.createdThreadId
    val claudeWorkspaceTrust = repository.claudeWorkspaceTrust
    private var updateJob: Job? = null
    private var pairingJob: Job? = null
    private var pairingGeneration = 0
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy
    private val _authenticated = MutableStateFlow(false)
    val authenticated: StateFlow<Boolean> = _authenticated
    private val _authReady = MutableStateFlow(false)
    val authReady: StateFlow<Boolean> = _authReady
    private val _legalAccepted = MutableStateFlow(BuildConfig.DEMO || repository.legalAccepted())
    private val _onboardingPending = MutableStateFlow(!BuildConfig.DEMO && repository.onboardingState() == OnboardingState.Pending)
    val onboardingPending: StateFlow<Boolean> = _onboardingPending
    val legalAccepted: StateFlow<Boolean> = _legalAccepted
    private val _uiError = MutableStateFlow<String?>(null)
    val uiError: StateFlow<String?> = _uiError
    private val _claudeTrustWorking = MutableStateFlow(false)
    val claudeTrustWorking: StateFlow<Boolean> = _claudeTrustWorking
    private val _threadModes = MutableStateFlow<Map<String, String>>(emptyMap())
    val threadModes: StateFlow<Map<String, String>> = _threadModes

    init {
        // A mode the phone set is shown until the computer reports a change of
        // its own: "Allow and switch to Auto", or a switch made on the computer,
        // used to stay hidden behind the phone's last choice.
        viewModelScope.launch {
            var previous: Map<String, String> = emptyMap()
            repository.threadSettings.collect { settings ->
                val modes = settings.mapValues { it.value.permissionMode }
                val changed = modes.filter { (id, mode) -> previous.containsKey(id) && previous[id] != mode }.keys
                previous = modes
                if (changed.isNotEmpty() && _threadModes.value.keys.any { it in changed }) _threadModes.value = _threadModes.value - changed
            }
        }
        viewModelScope.launch {
            val restored = repository.recoverSessionOnStartup()
            _authenticated.value = restored
            if (restored) startService()
            _authReady.value = true
        }
        if (!BuildConfig.DEMO && !repository.directMode()) {
            checkForUpdate()
            viewModelScope.launch {
                while (true) {
                    kotlinx.coroutines.delay(10 * 60_000)
                    // Found while the app is open: downloaded in the background too.
                    runCatching { repository.checkForUpdate() }.getOrNull()?.let { repository.prepareUpdateInBackground(it) }
                }
            }
        }
        viewModelScope.launch {
            repository.sessionExpired.collect { expired ->
                if (expired) {
                    _authenticated.value = false
                    _uiError.value = "登录已失效，请重新登录"
                    getApplication<Application>().stopService(Intent(getApplication(), BridgeService::class.java))
                }
            }
        }
    }

    fun login(server: String, password: String) = viewModelScope.launch {
        _busy.value = true
        runCatching { repository.login(server.trim(), password.toCharArray()); _authenticated.value = true; startService() }
            .onFailure { repository.disconnect(); error(it.message ?: "登录失败") }
        _busy.value = false
    }
    private fun startPairing(imageSource: Boolean = false, operation: suspend () -> Unit): Job {
        val generation = ++pairingGeneration
        pairingJob?.cancel(); repository.resetPairing()
        _busy.value = true
        return viewModelScope.launch {
            try {
                operation()
                currentCoroutineContext().ensureActive()
                if (generation == pairingGeneration) { _authenticated.value = true; startService() }
            } catch (error: Exception) {
                if (generation == pairingGeneration && (error !is kotlinx.coroutines.CancellationException || error is kotlinx.coroutines.TimeoutCancellationException))
                    repository.pairingFailed(PairingErrorMessage.from(error, imageSource))
            } finally { if (generation == pairingGeneration) _busy.value = false }
        }.also { pairingJob = it }
    }
    fun pairFromQr(payload: String) = startPairing { repository.pairFromQr(payload) }
    fun pairFromQrImage(uri: android.net.Uri) = startPairing(imageSource = true) {
            val payload = withContext(Dispatchers.IO) { QrImageDecoder.decode(getApplication(), uri) }
            repository.pairFromQr(payload)
    }
    // khsci.com account login (no QR). beginKhsciLogin returns the authorization
    // URL to open in the browser; the khlink://oauth/callback deep link then calls
    // completeKhsciLogin.
    private val _khsciAuthUrl = MutableStateFlow<String?>(null)
    val khsciAuthUrl: StateFlow<String?> = _khsciAuthUrl
    fun consumeKhsciAuthUrl() { _khsciAuthUrl.value = null }

    fun beginKhsciLogin() = viewModelScope.launch {
        _busy.value = true
        runCatching { repository.beginKhsciLogin() }
            .onSuccess { _khsciAuthUrl.value = it }
            .onFailure { repository.pairingFailed(PairingErrorMessage.fromAccountLogin(it)) }
        _busy.value = false
    }
    fun completeKhsciLogin(code: String, state: String) = viewModelScope.launch {
        _busy.value = true
        runCatching { repository.completeKhsciLogin(code, state) }
            .onSuccess { _authenticated.value = true; startService() }
            .onFailure { repository.pairingFailed(PairingErrorMessage.fromAccountLogin(it)) }
        _busy.value = false
    }
    fun resetPairing() {
        pairingGeneration++; pairingJob?.cancel(); pairingJob = null
        repository.resetPairing(); _busy.value = false
    }
    fun directMode(): Boolean = repository.directMode()
    fun enterDirectPairing() {
        resetPairing(); repository.disconnect()
        _authenticated.value = false
        getApplication<Application>().stopService(Intent(getApplication(), BridgeService::class.java))
    }
    val suggestAccountLogin = repository.suggestAccountLogin
    fun dismissAccountSuggestion() = repository.dismissAccountSuggestion()
    /** Leaves the failing direct link for the official relay: the saved account session, else a new login. */
    fun switchToAccountLogin() {
        repository.dismissAccountSuggestion()
        if (repository.hasSavedAccountSession()) restoreServerConnection()
        else { enterDirectPairing(); beginKhsciLogin() }
    }
    fun restoreServerConnection() = viewModelScope.launch {
        runCatching { check(repository.restoreServerConnection()) { "没有保存的账户会话，请登录 khLink 账号" } }
            .onSuccess { _authenticated.value = true; startService() }
            .onFailure { error(it.message ?: "恢复账户连接失败") }
    }
    fun refreshAccount(showError: Boolean = true) = viewModelScope.launch {
        runCatching { repository.refreshAccount() }
            .onFailure { reportFailure(it, "账户信息读取失败", showError) }
    }
    fun logout() {
        repository.logout()
        _computerFileView.value = null
        _computerFile.value = null
        clearBackgroundFileTasks()
        _fetchedFiles.value = emptyList()
        _codexAnswerDrafts.value = emptyMap()
        _threadModes.value = emptyMap()
        _answered.value = emptyMap()
        _answering.value = emptySet()
        _skipping.value = emptySet()
        _pendingNewTask.value = null
        _webVideo.value = null
        synchronized(requestedInlineVideos) { requestedInlineVideos.clear() }
        _authenticated.value = false
        getApplication<Application>().stopService(Intent(getApplication(), BridgeService::class.java))
    }
    fun usingV2(): Boolean = repository.usingV2()
    fun resumeConnection() = repository.resumeConnection()
    fun noteAppBackgrounded() = repository.noteAppBackgrounded()
    fun lastViewedThreadId(): String? = repository.lastViewedThreadId()
    fun saveLastViewedThreadId(threadId: String) = repository.saveLastViewedThreadId(threadId)
    fun homeBackend(): String = repository.homeBackend()
    fun saveHomeBackend(value: String) = repository.saveHomeBackend(value)
    fun saveVisibleAgents(values: Set<String>) {
        repository.saveVisibleAgents(values)
        _visibleAgents.value = repository.visibleAgents()
        _agentOrder.value = repository.visibleAgentOrder()
    }
    fun saveAgentOrder(order: List<String>) {
        repository.saveAgentOrder(order)
        _visibleAgents.value = repository.visibleAgents()
        _agentOrder.value = repository.visibleAgentOrder()
    }
    fun saveCustomThreadOrder(connectorId: String?, tab: String, ids: List<String>) =
        repository.saveCustomThreadOrder(connectorId, tab, ids)
    fun clearCustomThreadOrder(connectorId: String?, tab: String) =
        repository.clearCustomThreadOrder(connectorId, tab)
    fun forgetCustomThreadOrderForThread(connectorId: String?, tab: String, threadId: String) =
        repository.forgetCustomThreadOrderForThread(connectorId, tab, threadId)
    fun forgetCustomThreadOrderForThreads(connectorId: String?, tab: String, threadIds: Collection<String>) =
        repository.forgetCustomThreadOrderForThreads(connectorId, tab, threadIds)
    fun clearLastViewedThreadId() = repository.clearLastViewedThreadId()
    fun finishOnboarding() { repository.finishOnboarding(); _onboardingPending.value = false }
    fun restartOnboarding() { repository.restartOnboarding(); _onboardingPending.value = true }
    fun acceptLegal(agreement: Boolean, privacy: Boolean, diagnostics: Boolean, analytics: Boolean) {
        if (agreement && privacy) {
            repository.acceptLegal(diagnostics, analytics)
            _legalAccepted.value = true
            _onboardingPending.value = repository.onboardingState() == OnboardingState.Pending
        }
    }

    fun refresh(showError: Boolean = true, full: Boolean = false): Job = viewModelScope.launch {
        runCatching { repository.refreshThreads(full) }
            .onFailure { reportFailure(it, "刷新失败", showError) }
    }
    private val _pendingNewTask = kotlinx.coroutines.flow.MutableStateFlow<PendingNewTask?>(null)
    /** A task the phone asked the computer to create and is waiting for. */
    val pendingNewTask: kotlinx.coroutines.flow.StateFlow<PendingNewTask?> = _pendingNewTask
    fun newTask(cwd: String, prompt: String, mode: String, collaborationMode: String = "default", backend: String = "codex", model: String = "", effort: String = "", projectId: String = "") = viewModelScope.launch {
        val displayCwd = if (backend == "antigravity" && cwd.isBlank()) "不绑定项目（临时对话）" else cwd
        val pending = PendingNewTask(backend, displayCwd, prompt, System.currentTimeMillis())
        _pendingNewTask.value = pending
        runCatching { repository.createTask(cwd, prompt, mode, collaborationMode, backend, model, effort, projectId) }
            // Blank: the computer asks to trust the folder first; its dialog takes over.
            .onSuccess { id -> if (id.isBlank() && _pendingNewTask.value == pending) _pendingNewTask.value = null }
            .onFailure { failure ->
                if (_pendingNewTask.value == pending) _pendingNewTask.value = pending.copy(error = failure.message ?: "新建任务失败")
                else error(failure.message ?: "新建任务失败")
            }
    }
    fun dismissPendingNewTask() { _pendingNewTask.value = null }
    fun confirmClaudeWorkspaceTrust() = viewModelScope.launch {
        if (_claudeTrustWorking.value) return@launch
        _claudeTrustWorking.value = true
        runCatching { repository.confirmClaudeWorkspaceTrust() }
            .onFailure { error(it.message ?: "电脑端没能完成工作区确认") }
        _claudeTrustWorking.value = false
    }
    fun cancelClaudeWorkspaceTrust() = viewModelScope.launch {
        if (_claudeTrustWorking.value) return@launch
        _claudeTrustWorking.value = true
        repository.cancelClaudeWorkspaceTrust()
        _claudeTrustWorking.value = false
    }
    fun clearCreatedThreadId() = repository.clearCreatedThreadId()
    fun currentThreadId(): String? = repository.currentThreadId()
    internal suspend fun preloadHistoryPreviews(keys: List<HistoryPreviewKey>) = repository.preloadHistoryPreviews(keys)
    private var historyOpenJob: Job? = null
    private var olderHistoryJob: Job? = null
    fun open(threadId: String) {
        historyOpenJob?.cancel()
        olderHistoryJob?.cancel()
        repository.watchThread(threadId)
        repository.markThreadRead(threadId)
        historyOpenJob = viewModelScope.launch {
            try {
                repository.loadThread(threadId)
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                reportFailure(error, "加载失败", showError = false)
            }
        }
    }
    fun closeTask() {
        historyOpenJob?.cancel()
        olderHistoryJob?.cancel()
        historyOpenJob = null
        repository.markActiveThreadRead()
        repository.watchThread(null)
    }
    fun markAllThreadsRead() = repository.markAllThreadsRead()
    fun older(threadId: String) {
        if (olderHistoryJob?.isActive == true) return
        val state = historyLoadState.value
        if (state.threadId != threadId || state.loading || (!state.hasMore && state.error == null)) return
        val before = state.beforeOrder(openHistory.value.items) ?: return
        olderHistoryJob = viewModelScope.launch {
            try {
                repository.loadOlderThread(threadId, before)
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                reportFailure(error, "更早内容加载失败")
            }
        }
    }
    fun send(threadId: String, title: String, text: String, attachments: List<AttachmentUpload> = emptyList()): Boolean = runCatching {
        repository.sendInstruction(threadId, title, text, attachments)
    }.onFailure { error(it.message ?: "发送失败") }.isSuccess
    fun queue(threadId: String, title: String, text: String, attachments: List<AttachmentUpload> = emptyList()): Boolean = runCatching {
        repository.queueInstruction(threadId, title, text, attachments)
    }.onFailure { error(it.message ?: "加入待发送失败") }.isSuccess
    val retryingQueuedIds = repository.retryingQueuedIds
    fun removeQueued(threadId: String, instructionId: String) {
        if (instructionId in _steeringQueuedIds.value) return
        runCatching { repository.removeQueuedInstruction(threadId, instructionId) }
            .onFailure { error(it.message ?: "取消待发送失败") }
    }
    fun shellRunner(threadId: String, cwd: String?): ShellRunner = ShellRunner(
        threadId = threadId,
        cwd = cwd,
        computerName = repository.computerNameForThread(threadId),
        status = { parseShellStatus(repository.shellCommand("shell.status", threadId, JSONObject().put("ask", true))) },
        check = { command, language ->
            val result = repository.shellCommand("shell.check", threadId, JSONObject().put("command", command).put("shell", language ?: ""))
            val list = result.optJSONArray("dangers")
            (0 until (list?.length() ?: 0)).map { list!!.optString(it) }
        },
        run = { requestId, command, language, confirmDanger ->
            parseShellRun(repository.shellCommand("shell.run", threadId, JSONObject().put("requestId", requestId).put("command", command)
                .put("shell", language ?: "").put("cwd", cwd ?: "").put("issuedAt", System.currentTimeMillis()).put("confirmDanger", confirmDanger)))
        },
        poll = { runId, offset -> parseShellRun(repository.shellCommand("shell.poll", threadId, JSONObject().put("runId", runId).put("offset", offset))) },
        cancel = { runId -> parseShellRun(repository.shellCommand("shell.cancel", threadId, JSONObject().put("runId", runId))) },
    )

    fun retryQueued(
        threadId: String,
        title: String,
        instruction: QueuedInstruction,
        preferQueue: Boolean,
        onDispatched: () -> Unit = {},
        replaceDesktopDraft: Boolean = false,
    ) = viewModelScope.launch {
        runCatching { repository.retryQueuedInstruction(threadId, title, instruction, preferQueue, replaceDesktopDraft) }
            .onSuccess { sent ->
                if (sent) onDispatched()
                else if (instruction.id !in repository.retryingQueuedIds.value) showToast("消息状态已变化，请查看最新队列")
            }
            .onFailure { reportFailure(it, "重新发送失败") }
    }
    private val _steeringQueuedIds = MutableStateFlow<Set<String>>(emptySet())
    val steeringQueuedIds: StateFlow<Set<String>> = _steeringQueuedIds

    fun steerQueued(threadId: String, ids: List<String>, viaCodexWindow: Boolean = false) {
        val selected = ids.distinct()
        if (selected.isEmpty() || selected.any { it in _steeringQueuedIds.value }) return
        _steeringQueuedIds.value += selected
        viewModelScope.launch {
            try {
                showToast(repository.steerQueuedInstructions(threadId, selected, viaCodexWindow))
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                showToast(userFacingUiError(error, "未收到发送确认，请查看原对话"))
            } finally {
                _steeringQueuedIds.value -= selected.toSet()
            }
        }
    }

    fun steer(threadId: String, title: String, text: String, attachments: List<AttachmentUpload> = emptyList()): Boolean = runCatching {
        repository.steerInstruction(threadId, title, text, attachments)
    }.onFailure { error(it.message ?: "调整方向失败") }.isSuccess
    private val _codexAnswerDrafts = MutableStateFlow<Map<String, Map<String, String>>>(emptyMap())
    val codexAnswerDrafts: StateFlow<Map<String, Map<String, String>>> = _codexAnswerDrafts
    fun setCodexAnswerDraft(threadId: String, questionId: String, value: String) {
        _codexAnswerDrafts.value = _codexAnswerDrafts.value + (threadId to (_codexAnswerDrafts.value[threadId].orEmpty() + (questionId to value)))
    }
    val skippedQuestionRevision = repository.skippedQuestionRevision
    fun skippedQuestionIds(threadId: String) = repository.skippedQuestionIds(threadId)
    private val _skipping = MutableStateFlow<Set<String>>(emptySet())
    val skipping: StateFlow<Set<String>> = _skipping

    fun submitQuestionSkips(thread: ThreadSummary, questions: List<CodexQuestion>, decisions: Map<String, String>) {
        val ids = questions.map { it.id }.toSet()
        if (ids.any { it in _skipping.value } || questions.any { it.id !in decisions }) return
        _skipping.value += ids
        viewModelScope.launch {
            try {
                repository.submitQuestionSkips(thread.id, questions, decisions)
                _codexAnswerDrafts.value += thread.id to (_codexAnswerDrafts.value[thread.id].orEmpty() - ids)
            } catch (e: Exception) {
                error(e.message ?: "跳过失败，请检查电脑")
            } finally {
                _skipping.value -= ids
            }
        }
    }
    fun answerCodexQuestions(thread: ThreadSummary, questions: List<CodexQuestion>): Boolean {
        val drafts = _codexAnswerDrafts.value[thread.id].orEmpty()
        if (questions.any { drafts[it.id] == "" }) {
            submitQuestionSkips(thread, questions, drafts)
            return true
        }
        val submitted = submitCodexQuestionAnswers(questions, drafts, repository.queuedInstructions.value[thread.id].orEmpty()) {
            steer(thread.id, thread.title, it)
        }
        if (submitted) _codexAnswerDrafts.value = _codexAnswerDrafts.value + (thread.id to (drafts - questions.map { it.id }.toSet()))
        return submitted
    }
    /** Native questions always use send-now, including cards reopened after a
     * turn ends. The connector starts a new turn if the old one already ended. */
    fun answerCodexQuestion(thread: ThreadSummary, question: CodexQuestion, answer: String): Boolean =
        submitCodexQuestionAnswer(question, answer, repository.queuedInstructions.value[thread.id].orEmpty()) {
            steer(thread.id, thread.title, it)
        }
    private val _answering = kotlinx.coroutines.flow.MutableStateFlow<Set<String>>(emptySet())
    /** Threads whose desktop prompt is being answered from the phone right now. */
    val answering: kotlinx.coroutines.flow.StateFlow<Set<String>> = _answering
    private val _answered = kotlinx.coroutines.flow.MutableStateFlow<Map<String, String>>(emptyMap())
    /** Thread → the desktop prompt answered from the phone. Its banner closes at
     * once; the computer works on the answer in the background, and the banner
     * comes back only if that fails. */
    val answered: kotlinx.coroutines.flow.StateFlow<Map<String, String>> = _answered
    fun forgetAnswered(threadId: String) { _answered.value = _answered.value - threadId }
    fun answerOnDesktop(threadId: String, requestId: String, choice: String? = null, answers: List<QuestionAnswer>? = null, feedback: String? = null) = viewModelScope.launch {
        if (threadId in _answering.value || _answered.value[threadId] == requestId) return@launch
        _answering.value = _answering.value + threadId
        _answered.value = _answered.value + (threadId to requestId)
        runCatching { repository.answerDesktopPrompt(threadId, requestId, choice, answers, feedback) }
            .onFailure {
                forgetAnswered(threadId)
                error(it.message ?: "电脑端没能处理")
            }
        _answering.value = _answering.value - threadId
    }
    fun answerDshQuestion(threadId: String, choice: String?, answers: List<QuestionAnswer>?, requestId: String? = null) {
        val option = choice?.takeIf { it.isNotBlank() } ?: answers?.firstOrNull()?.labels?.firstOrNull()
        if (option.isNullOrBlank()) {
            error("DSH 的自定义文字答案需要在桌面输入")
            return
        }
        // An approval folds away at once; it comes back if the computer did
        // not take the answer (the failure itself is reported as usual).
        if (requestId != null && requestId.startsWith("ap:")) {
            _answered.value = _answered.value + (threadId to requestId)
            // A timeout is not a refusal: the click may still land, and the
            // card goes once the computer reports the approval decided.
            viewModelScope.launch { runCatching { repository.answerDshAwait(threadId, option) }.onFailure { if (it !is CommandTimeoutException) forgetAnswered(threadId) } }
            return
        }
        repository.answerDsh(threadId, option)
    }
    /** Reads the choices of a prompt in a session the desktop is not showing (it switches there and back). */
    fun readDesktopPrompt(threadId: String) = viewModelScope.launch {
        runCatching { repository.command("claude.desktop.read", threadId, JSONObject().put("threadId", threadId)) }
            .onFailure { error(it.message ?: "没能读取电脑上的选项") }
    }
    fun openOnDesktop(threadId: String) = runCatching { repository.command("claude.desktop.open", threadId, JSONObject().put("threadId", threadId)) }.onFailure { error(it.message ?: "没能在电脑上打开") }
    fun stop(threadId: String) = runCatching { repository.stop(threadId) }.onFailure { error(it.message ?: "停止失败") }
    fun compact(threadId: String) = runCatching { repository.compact(threadId) }.onFailure { error(it.message ?: "操作失败") }
    fun fork(threadId: String) = action("thread.fork", threadId).onSuccess { showToast("正在分叉…") }
    fun rename(threadId: String, name: String) = runCatching { repository.command("thread.rename", threadId, JSONObject().put("threadId", threadId).put("name", name)) }.onFailure { error(it.message ?: "重命名失败") }
    fun pin(threadId: String, pinned: Boolean) = runCatching { repository.command("thread.pin", threadId, JSONObject().put("threadId", threadId).put("pinned", pinned)) }.onFailure { error(it.message ?: if (pinned) "置顶失败" else "取消置顶失败") }
    fun reorderPinnedThreads(connectorId: String?, tab: String, move: PinReorderMove) =
        runCatching { repository.reorderPinnedThreads(connectorId, tab, move) }
            .onFailure { repository.showMessage("仅保存了手机端顺序：${it.message ?: "电脑端未连接"}") }
    fun pinSelection(changes: List<Pair<String, Boolean>>) {
        changes.forEach { (threadId, pinned) ->
            runCatching { repository.command("thread.pin", threadId, JSONObject().put("threadId", threadId).put("pinned", pinned)) }
        }
    }
    val phoneArchivedIds = repository.phoneArchivedIds
    val archivingIds = repository.archivingIds
    /** Archive (or bring back) one or several sessions and say how it went. */
    fun archiveThreads(items: List<ThreadSummary>, archived: Boolean) = viewModelScope.launch {
        if (items.isEmpty()) return@launch
        val verb = if (archived) "归档" else "取消归档"
        repository.showToast("正在${verb} ${items.size} 个会话…")
        val failed = runCatching { repository.archiveThreads(items, archived) }.getOrElse { listOf(it.message ?: "操作失败") }
        if (failed.isEmpty()) repository.showToast("已${verb} ${items.size} 个会话")
        else repository.showMessage("${failed.size} 个没能${verb}：${failed.take(3).joinToString("、")}")
    }
    fun archive(threadId: String, archived: Boolean, title: String = "") = runCatching { repository.command("thread.archive", threadId, JSONObject().put("threadId", threadId).put("archived", archived).put("title", title)) }.onFailure { error(it.message ?: "操作失败") }
    internal fun settings(threadId: String, title: String, changes: CodexSettingsChanges, driverMode: String? = null) {
        if (changes.isEmpty()) return
        val value = JSONObject()
        changes.permissionMode?.let { value.put("permissionMode", it) }
        changes.collaborationMode?.let { value.put("collaborationMode", it) }
        // "默认" means leave the desktop-owned value unchanged. Sending an
        // explicit JSON null makes Codex reject the protocol request with
        // `invalid type: null` instead of applying the mode selection.
        changes.model?.let { value.put("model", it) }
        changes.effort?.let { value.put("effort", it) }
        changes.serviceTier?.let { value.put("serviceTier", it) }
        // Back to standard speed from fast: the connector turns a null tier into Codex's "default".
        if (changes.clearTier) value.put("serviceTier", JSONObject.NULL)
        val args = JSONObject().put("threadId", threadId).put("title", title).put("settings", value)
        driverMode?.let { args.put("driverMode", it) }
        runCatching { repository.switchSettings(threadId, args) }.onFailure { error(it.message ?: "设置失败") }
            .onSuccess { changes.permissionMode?.let { _threadModes.value = _threadModes.value + (threadId to it) } }
    }
    // Claude Code: model / effort are always sent; "" means the CLI default.
    fun claudeSettings(threadId: String, title: String, model: String, effort: String, permissionMode: String, driverMode: String? = null) {
        val value = JSONObject().put("permissionMode", permissionMode).put("model", model).put("effort", effort)
        val args = JSONObject().put("threadId", threadId).put("title", title).put("settings", value)
        driverMode?.let { args.put("driverMode", it) }
        runCatching { repository.switchSettings(threadId, args) }.onFailure { error(it.message ?: "设置失败") }
            .onSuccess { _threadModes.value = _threadModes.value + (threadId to permissionMode) }
    }
    suspend fun newTaskModels(backend: String) = repository.newTaskModels(backend)
    suspend fun antigravityProjects() = repository.antigravityProjects()
    suspend fun antigravityNewTaskModels(refresh: Boolean = false) = repository.antigravityNewTaskModels(refresh)

    suspend fun piModels(threadId: String): PiModelChoice = repository.piModels(threadId)
    suspend fun loadClaudeImage(threadId: String, ref: HistoryImageRef): HistoryImage = repository.loadClaudeImage(threadId, ref)
    suspend fun diskCachedImage(threadId: String, ref: HistoryImageRef): HistoryImage? = repository.diskCachedImage(threadId, ref)

    // A computer file (text, image, video …) a reply links to, fetched only
    // after the user confirms, then opened with the phone's app for it.
    private val _computerFile = MutableStateFlow<ComputerFileLoad?>(null)
    val computerFile: StateFlow<ComputerFileLoad?> = _computerFile
    private var computerFileJob: Job? = null
    private var computerFileGeneration = 0L
    private val _backgroundFileTasks = MutableStateFlow<List<BackgroundComputerFileTask>>(emptyList())
    internal val backgroundFileTasks: StateFlow<List<BackgroundComputerFileTask>> = _backgroundFileTasks
    private val backgroundFileJobs = java.util.concurrent.ConcurrentHashMap<String, Job>()
    internal val computerFileTransfers = repository.computerFileTransfers
    internal fun computerFileTransferKey(path: String, threadId: String?): String? = repository.computerFileTransferKey(path, threadId)
    private val requestedInlineVideos = LinkedHashSet<String>()

    internal fun rememberInlineVideo(path: String, threadId: String?) {
        val key = computerFileTransferKey(path, threadId) ?: return
        synchronized(requestedInlineVideos) {
            requestedInlineVideos.remove(key); requestedInlineVideos.add(key)
            while (requestedInlineVideos.size > 100) requestedInlineVideos.remove(requestedInlineVideos.first())
        }
    }

    internal fun wasInlineVideoRequested(path: String, threadId: String?): Boolean {
        val key = computerFileTransferKey(path, threadId) ?: return false
        return synchronized(requestedInlineVideos) { key in requestedInlineVideos }
    }

    internal fun forgetInlineVideo(path: String, threadId: String?) {
        val key = computerFileTransferKey(path, threadId) ?: return
        synchronized(requestedInlineVideos) { requestedInlineVideos.remove(key) }
    }

    fun askComputerFile(path: String, threadId: String? = currentThreadId()) {
        val transferKey = computerFileTransferKey(path, threadId)
        if (transferKey != null && _backgroundFileTasks.value.any { it.key == transferKey }) {
            activateBackgroundFileTask(transferKey)
            return
        }
        // Tapping the link again while its 省流量 copy comes over in the background shows that progress.
        if (transferKey != null && _backgroundFileTasks.value.any { it.key == backgroundPreviewKey(transferKey) }) {
            activateBackgroundFileTask(backgroundPreviewKey(transferKey))
            return
        }
        if (transferKey?.let { it in computerFileTransfers.value } == true) {
            openComputerFile(path, threadId)
            return
        }
        val generation = ++computerFileGeneration
        computerFileJob?.cancel()
        computerFileJob = viewModelScope.launch {
            val cached = withContext(Dispatchers.IO) { repository.cachedComputerFile(path, threadId) }
            if (generation != computerFileGeneration) return@launch
            // A copy fetched before an agent edited the file is fetched again.
            var gone = false
            val current = cached?.let { repository.currentCachedComputerFile(path, threadId) { gone = true } }
            if (generation != computerFileGeneration) return@launch
            if (cached != null && current == null) {
                openComputerFile(path, threadId, force = true)
            } else if (current != null) {
                _computerFile.value = null
                _computerFileView.value = ComputerFileView(path, current, threadId)
                if (gone) android.widget.Toast.makeText(getApplication<Application>(), "电脑上已经没有这个文件，打开的是手机里存的旧副本", android.widget.Toast.LENGTH_LONG).show()
            } else {
                val legacy = withContext(Dispatchers.IO) { repository.legacyComputerFile(path) }
                if (generation != computerFileGeneration) return@launch
                _computerFile.value = ComputerFileLoad(path, confirmed = false, threadId = threadId, legacyFile = legacy)
            }
        }
    }

    fun openComputerFile(path: String, threadId: String? = currentThreadId(), force: Boolean = false) {
        computerFileTransferKey(path, threadId)?.let { key ->
            backgroundFileJobs.remove(key)?.cancel()
            _backgroundFileTasks.value = removeBackgroundFileTask(_backgroundFileTasks.value, key)
        }
        val generation = ++computerFileGeneration
        computerFileJob?.cancel()
        _computerFile.value = ComputerFileLoad(path, confirmed = true, threadId = threadId, force = force)
        computerFileJob = viewModelScope.launch {
            var baseline = -1L
            var startedAt = 0L
            runCatching {
                repository.fetchComputerFile(path, threadId, force) { received, total ->
                    val now = android.os.SystemClock.elapsedRealtime()
                    if (baseline < 0) { baseline = received; startedAt = now }
                    val elapsed = now - startedAt
                    val newBytes = (received - baseline).coerceAtLeast(0)
                    if (generation == computerFileGeneration)
                        _computerFile.value = ComputerFileLoad(path, true, received, total, bytesPerSecond = if (elapsed >= 1_000) newBytes * 1_000 / elapsed else 0, threadId = threadId, force = force)
                }
            }.onSuccess { file ->
                if (generation == computerFileGeneration) {
                    _computerFile.value = null
                    _computerFileView.value = ComputerFileView(path, file, threadId)
                }
                refreshFetchedFiles()
            }.onFailure { failure ->
                if (generation == computerFileGeneration)
                    _computerFile.value = ComputerFileLoad(path, true, error = if (failure is kotlinx.coroutines.CancellationException) "取回已取消" else failure.message ?: "打开失败", threadId = threadId, force = force)
            }
        }
    }

    fun openLegacyComputerFile(load: ComputerFileLoad) {
        val legacy = load.legacyFile ?: return
        val generation = ++computerFileGeneration
        computerFileJob?.cancel()
        computerFileJob = viewModelScope.launch {
            runCatching { repository.adoptLegacyComputerFile(load.path, legacy, load.threadId) }
                .onSuccess { file ->
                    if (generation == computerFileGeneration) { _computerFile.value = null; _computerFileView.value = ComputerFileView(load.path, file, load.threadId) }
                    refreshFetchedFiles()
                }
                .onFailure { error -> if (generation == computerFileGeneration && error !is kotlinx.coroutines.CancellationException) _computerFile.value = load.copy(error = error.message ?: "打开本机副本失败") }
        }
    }

    /** Hide the dialog; the repository continues the user's file transfer. */
    fun dismissComputerFile() { ++computerFileGeneration; computerFileJob?.cancel(); _computerFile.value = null }

    /**
     * Fold the active file download into the corner circular progress bubble.
     * Multiple files can run concurrently; each gets its own background observer
     * attached to the shared repository transfer.
     */
    fun minimizeComputerFileToBackground() {
        val load = _computerFile.value
        if (load == null || !load.confirmed || load.error != null) {
            dismissComputerFile()
            return
        }
        val base = computerFileTransferKey(load.path, load.threadId) ?: load.path
        val key = if (load.preview) backgroundPreviewKey(base) else base
        val title = load.threadId?.let { id -> threads.value.firstOrNull { it.id == id }?.title }
        val initial = BackgroundComputerFileTask(
            key = key,
            path = load.path,
            name = computerFileName(load.path),
            threadId = load.threadId,
            threadTitle = title,
            force = load.force,
            preview = load.preview,
            preparing = load.preparing,
            received = load.received,
            total = load.total,
            bytesPerSecond = load.bytesPerSecond,
            status = BackgroundFileTaskStatus.DOWNLOADING,
        )
        _backgroundFileTasks.value = upsertBackgroundFileTask(_backgroundFileTasks.value, initial)
        backgroundFileJobs.remove(key)?.cancel()
        val job = viewModelScope.launch {
            var baseline = -1L
            var startedAt = 0L
            val onProgress: (Long, Long) -> Unit = { received, total ->
                val now = android.os.SystemClock.elapsedRealtime()
                if (baseline < 0L) {
                    baseline = received
                    startedAt = now
                }
                val elapsed = now - startedAt
                val newBytes = (received - baseline).coerceAtLeast(0L)
                val speed = if (elapsed >= 1_000L) newBytes * 1_000L / elapsed else 0L
                _backgroundFileTasks.value = updateBackgroundFileProgress(
                    _backgroundFileTasks.value,
                    key = key,
                    received = received,
                    total = total,
                    bytesPerSecond = speed,
                )
            }
            runCatching {
                if (load.preview) {
                    // The 720p copy: keep asking the computer until it is made, then fetch it.
                    loadPlayableComputerVideo(load.path, load.threadId,
                        preparing = { fraction -> _backgroundFileTasks.value = updateBackgroundFilePreparing(_backgroundFileTasks.value, key, fraction) },
                        progress = onProgress)
                } else {
                    // force = false attaches to the already-running SharedFileTransfers task
                    // (or returns immediately from cache if it completed just as the user clicked).
                    repository.fetchComputerFile(load.path, load.threadId, force = false, progress = onProgress)
                }
            }.onSuccess { file ->
                _backgroundFileTasks.value = completeBackgroundFileTask(_backgroundFileTasks.value, key, file)
                refreshFetchedFiles()
                repository.showToast("「${initial.name}」已取回，点屏幕边上的绿色圆圈打开")
            }.onFailure { failure ->
                if (failure !is kotlinx.coroutines.CancellationException) {
                    _backgroundFileTasks.value = failBackgroundFileTask(
                        _backgroundFileTasks.value,
                        key,
                        failure.message ?: "取回失败",
                    )
                }
            }
        }
        backgroundFileJobs[key] = job
        job.invokeOnCompletion { backgroundFileJobs.remove(key, job) }
        dismissComputerFile()
    }

    /** Re-open a background file task: show live progress if downloading, open the file if completed, or show error+retry if failed. */
    internal fun activateBackgroundFileTask(key: String) {
        val task = _backgroundFileTasks.value.firstOrNull { it.key == key } ?: return
        when (task.status) {
            BackgroundFileTaskStatus.COMPLETED -> {
                backgroundFileJobs.remove(key)?.cancel()
                _backgroundFileTasks.value = removeBackgroundFileTask(_backgroundFileTasks.value, key)
                val localFile = task.file?.takeIf { it.isFile }
                if (localFile != null) {
                    _computerFile.value = null
                    _computerFileView.value = ComputerFileView(task.path, localFile, task.threadId)
                } else if (task.preview) {
                    openComputerVideoPreview(task.path, task.threadId)
                } else {
                    openComputerFile(task.path, task.threadId, force = false)
                }
            }
            BackgroundFileTaskStatus.FAILED -> {
                backgroundFileJobs.remove(key)?.cancel()
                _backgroundFileTasks.value = removeBackgroundFileTask(_backgroundFileTasks.value, key)
                ++computerFileGeneration
                computerFileJob?.cancel()
                _computerFile.value = ComputerFileLoad(
                    path = task.path,
                    confirmed = true,
                    received = task.received,
                    total = task.total,
                    error = task.error ?: "取回失败",
                    threadId = task.threadId,
                    force = task.force,
                    preview = task.preview,
                )
            }
            BackgroundFileTaskStatus.DOWNLOADING -> {
                backgroundFileJobs.remove(key)?.cancel()
                _backgroundFileTasks.value = removeBackgroundFileTask(_backgroundFileTasks.value, key)
                if (task.preview) openComputerVideoPreview(task.path, task.threadId)
                else openComputerFile(task.path, task.threadId, force = false)
            }
        }
    }

    private val activePreviewPaths = java.util.concurrent.ConcurrentHashMap<String, String>()

    /** Cancel an active background download or dismiss a completed/failed corner entry. */
    internal fun dismissOrCancelBackgroundFileTask(key: String) {
        val task = _backgroundFileTasks.value.firstOrNull { it.key == key }
        backgroundFileJobs.remove(key)?.cancel()
        val baseKey = task?.let { computerFileTransferKey(it.path, it.threadId) } ?: key
        val previewPath = resolveCancelPreviewPath(activePreviewPaths, baseKey, preview = task?.preview != false)
        if (task?.status == BackgroundFileTaskStatus.DOWNLOADING) {
            repository.cancelComputerFileTransfer(previewPath ?: task.path, task.threadId)
        }
        _backgroundFileTasks.value = removeBackgroundFileTask(_backgroundFileTasks.value, key)
    }

    private fun clearBackgroundFileTasks() {
        backgroundFileJobs.values.forEach { it.cancel() }
        backgroundFileJobs.clear()
        activePreviewPaths.clear()
        _backgroundFileTasks.value = emptyList()
    }

    fun cancelComputerFile() {
        _computerFile.value?.let {
            val key = computerFileTransferKey(it.path, it.threadId)
            val previewPath = resolveCancelPreviewPath(activePreviewPaths, key, preview = it.preview)
            repository.cancelComputerFileTransfer(previewPath ?: it.path, it.threadId)
            key?.let { k ->
                val bgKey = backgroundTaskKeyForTransfer(k, it.preview)
                backgroundFileJobs.remove(bgKey)?.cancel()
                _backgroundFileTasks.value = removeBackgroundFileTask(_backgroundFileTasks.value, bgKey)
            }
        }
        dismissComputerFile()
    }

    // Inline media follows the same account/computer-scoped cache as links.
    /** A picture in a reply: the copy on this phone while the computer's file is unchanged, else the new one. */
    suspend fun loadChatPicture(path: String, threadId: String?): java.io.File {
        val file = withContext(Dispatchers.IO) {
            repository.currentCachedComputerFile(path, threadId)
                ?: repository.fetchComputerFile(path, threadId, force = true, maxBytes = ChatPictureMemory.AUTO_LOAD_BYTES)
        }
        refreshFetchedFiles()
        return file
    }

    suspend fun loadInlineComputerFile(path: String, threadId: String? = currentThreadId(), progress: (Long, Long) -> Unit = { _, _ -> }): java.io.File {
        val file = withContext(Dispatchers.IO) { repository.fetchComputerFile(path, threadId, progress = progress) }
        refreshFetchedFiles()
        return file
    }

    /**
     * What to play for a video on the computer: the original if it is already
     * on the phone, else the computer's 720p copy (made on request, a tenth of
     * the size), else the original. Watching 1080p renders whole cost 2.4 GB
     * and 4.8 GB on 2026-11-23/24.
     */
    internal suspend fun loadPlayableComputerVideo(path: String, threadId: String? = currentThreadId(),
        preparing: (Float) -> Unit = {}, progress: (Long, Long) -> Unit = { _, _ -> }): java.io.File {
        withContext(Dispatchers.IO) { repository.cachedComputerFile(path, threadId) }?.let { return it }
        val key = computerFileTransferKey(path, threadId)
        val previewPath = waitForVideoPreview(path, threadId, preparing)
        val targetPath = previewPath ?: path
        if (key != null && previewPath != null) activePreviewPaths[key] = previewPath
        val file = try {
            withContext(Dispatchers.IO) { repository.fetchComputerFile(targetPath, threadId, progress = progress) }
        } finally {
            if (key != null) activePreviewPaths.remove(key, previewPath)
        }
        refreshFetchedFiles()
        return file
    }

    /**
     * The copy's path, or null when the computer says to fetch the original
     * (small file, no saving, conversion failed, or a connector without
     * previews). A slow answer or a dropped line is asked again, never taken
     * as "fetch the original": on 2026-11-25 one 20-second timeout while the
     * computer was busy converting sent a whole 83 MB render instead.
     */
    private suspend fun waitForVideoPreview(path: String, threadId: String?, preparing: (Float) -> Unit): String? {
        val deadline = android.os.SystemClock.elapsedRealtime() + VIDEO_PREVIEW_WAIT_MS
        var failures = 0
        while (true) {
            val reply = try { repository.videoPreviewStatus(path, threadId) }
            catch (error: kotlinx.coroutines.CancellationException) { throw error }
            catch (error: Exception) {
                if (videoPreviewFailureMeansOriginal(error)) {
                    android.util.Log.i("KhLink", "computer offers no video preview, fetching the original: ${error.message}")
                    return null
                }
                failures += 1
                if (failures >= VIDEO_PREVIEW_MAX_TRANSIENT_FAILURES || android.os.SystemClock.elapsedRealtime() > deadline) throw error
                kotlinx.coroutines.delay(3_000)
                continue
            }
            failures = 0
            when (reply) {
                is VideoPreviewReply.Ready -> return reply.path
                VideoPreviewReply.Original -> return null
                is VideoPreviewReply.Pending -> {
                    preparing(reply.progress)
                    check(android.os.SystemClock.elapsedRealtime() <= deadline) { "电脑压缩视频太久了，可以稍后再试，或选「下载并打开」" }
                    kotlinx.coroutines.delay(1_500)
                }
            }
        }
    }

    /** The 省流量播放 choice in the open-file dialog: play the small copy in the viewer. */
    fun openComputerVideoPreview(path: String, threadId: String? = currentThreadId()) {
        computerFileTransferKey(path, threadId)?.let { backgroundPreviewKey(it) }?.let { key ->
            backgroundFileJobs.remove(key)?.cancel()
            _backgroundFileTasks.value = removeBackgroundFileTask(_backgroundFileTasks.value, key)
        }
        val generation = ++computerFileGeneration
        computerFileJob?.cancel()
        _computerFile.value = ComputerFileLoad(path, confirmed = true, threadId = threadId, preview = true, preparing = 0f)
        computerFileJob = viewModelScope.launch {
            runCatching {
                loadPlayableComputerVideo(path, threadId,
                    preparing = { fraction -> if (generation == computerFileGeneration) _computerFile.value = ComputerFileLoad(path, true, threadId = threadId, preview = true, preparing = fraction) },
                    progress = { received, total -> if (generation == computerFileGeneration) _computerFile.value = ComputerFileLoad(path, true, received, total, threadId = threadId, preview = true) })
            }.onSuccess { file ->
                if (generation == computerFileGeneration) { _computerFile.value = null; _computerFileView.value = ComputerFileView(path, file, threadId) }
            }.onFailure { failure ->
                if (generation == computerFileGeneration)
                    _computerFile.value = ComputerFileLoad(path, true, error = if (failure is kotlinx.coroutines.CancellationException) "取回已取消" else failure.message ?: "打开失败", threadId = threadId, preview = true)
            }
        }
    }

    internal suspend fun cachedInlineComputerFile(path: String, threadId: String?): java.io.File? =
        withContext(Dispatchers.IO) { repository.cachedComputerFile(path, threadId) }

    internal suspend fun loadDocumentResource(document: java.io.File, path: String, threadId: String?): java.io.File =
        withContext(Dispatchers.IO) { repository.fetchDocumentResource(document, path, threadId) }

    // A fetched computer file shown inside the app (Markdown, HTML, text …).
    private val _computerFileView = MutableStateFlow<ComputerFileView?>(null)
    val computerFileView: StateFlow<ComputerFileView?> = _computerFileView
    fun closeComputerFileView() { _computerFileView.value = null }

    // Every file fetched from the computer, on the 电脑取回的文件 page.
    private val _fetchedFiles = MutableStateFlow<List<FetchedFile>>(emptyList())
    val fetchedFiles: StateFlow<List<FetchedFile>> = _fetchedFiles
    fun refreshFetchedFiles() { viewModelScope.launch { _fetchedFiles.value = withContext(Dispatchers.IO) { repository.fetchedFiles() } } }
    fun showFetchedFile(item: FetchedFile) { _computerFileView.value = ComputerFileView(item.path, item.file, item.threadId) }
    fun deleteFetchedFile(item: FetchedFile) {
        viewModelScope.launch { withContext(Dispatchers.IO) { repository.deleteFetched(item.file) }; refreshFetchedFiles() }
    }
    fun clearFetchedFiles() {
        viewModelScope.launch { withContext(Dispatchers.IO) { repository.clearFetched() }; refreshFetchedFiles() }
    }
    fun installApk(file: java.io.File) { if (!repository.installApk(file)) repository.showMessage("请先在系统设置里允许 khLink 安装应用，再点一次安装") }
    fun openWithOtherApp(file: java.io.File) { if (!repository.openFetchedFile(file)) error("手机上没有能打开这类文件的应用") }
    private val _savingFile = MutableStateFlow(false)
    val savingFile: StateFlow<Boolean> = _savingFile
    fun saveToDownloads(file: java.io.File) {
        if (_savingFile.value) return
        _savingFile.value = true
        viewModelScope.launch {
            runCatching { repository.saveToDownloads(file) }
                .onSuccess { repository.showToast("已保存到 $it") }
                .onFailure { error(it.message ?: "保存失败") }
            _savingFile.value = false
        }
    }

    // A web link straight to a video: download it or open it in the browser.
    private val _webVideo = MutableStateFlow<String?>(null)
    val webVideo: StateFlow<String?> = _webVideo
    fun askWebVideo(url: String) { _webVideo.value = url }
    fun dismissWebVideo() { _webVideo.value = null }
    fun downloadWebVideo(url: String) {
        _webVideo.value = null
        runCatching { repository.downloadWebFile(url) }
            .onSuccess { repository.showToast("开始下载，完成后在 $it") }
            .onFailure { error(it.message ?: "下载失败") }
    }
    fun cachedClaudeImage(threadId: String, ref: String): HistoryImage? = repository.cachedClaudeImage(threadId, ref)
    fun piSettings(threadId: String, model: String, thinkingLevel: String) {
        val value = JSONObject().put("model", model).put("thinkingLevel", thinkingLevel)
        runCatching { repository.switchSettings(threadId, JSONObject().put("threadId", threadId).put("settings", value)) }.onFailure { error(it.message ?: "设置失败") }
    }
    suspend fun piProviders(): List<PiProvider> = repository.piProviders()
    suspend fun savePiProvider(provider: PiProvider, apiKey: String) = repository.savePiProvider(provider, apiKey)
    fun startPiWeb() { runCatching { repository.command("pi.start") }.onFailure { error(it.message ?: "启动失败") } }
    fun loadSettings(threadId: String, refresh: Boolean = false) = viewModelScope.launch {
        runCatching { repository.loadThreadSettings(threadId, refresh) }
            .onFailure { reportFailure(it, "设置读取失败", showError = false) }
    }
    fun loadConversationUsage(threadId: String, historyFrom: Long = 0L) = repository.loadConversationUsage(threadId, historyFrom)
    fun backendCapabilities(threadId: String? = null) { runCatching { repository.command("backends.capabilities", threadId) } }
    val claudeUsage = repository.claudeUsage
    val dshUsage = repository.dshUsage
    val antigravityUsage = repository.antigravityUsage
    val dshCatalog = repository.dshCatalog
    val hermesCatalog = repository.hermesCatalog
    val antigravityCatalog = repository.antigravityCatalog
    val dshPending = repository.dshPending
    val dshPendingLoading = repository.dshPendingLoading
    val pcLoad = repository.pcLoad
    val uploadIssue = repository.uploadIssue
    fun claudeUsage() { runCatching { repository.command("claude.usage") } }
    fun refreshClaudeUsage() { runCatching { repository.command("claude.usage.refresh") } }
    fun setClaudeStatusline(enabled: Boolean) { runCatching { repository.command("claude.statusline.set", args = org.json.JSONObject().put("enabled", enabled)) } }
    fun dshUsage() { runCatching { repository.command("dsh.usage") } }
    fun antigravityUsage() { runCatching { repository.command("antigravity.usage") } }
    fun refreshAntigravityUsage() { runCatching { repository.command("antigravity.usage.refresh") } }
    fun loadDshSettings(threadId: String) {
        runCatching { repository.command("thread.settings.read", threadId, JSONObject().put("threadId", threadId)) }
    }
    fun loadDshPending(threadId: String) = repository.loadDshPending(threadId)
    fun answerDsh(threadId: String, option: String) = repository.answerDsh(threadId, option)
    val modelRoute: StateFlow<ModelRouteState> = repository.modelRoute
    fun readModelRoute(threadId: String) { viewModelScope.launch { repository.readModelRoute(threadId) } }
    fun checkModelRoute(threadId: String, model: String?, effort: String?) {
        viewModelScope.launch { repository.checkModelRoute(threadId, model, effort) }
    }
    fun dshSettings(threadId: String, model: String, effort: String, permissionMode: String = "") {
        runCatching {
            val args = JSONObject().put("threadId", threadId).put("model", model).put("effort", effort)
            if (permissionMode.isNotBlank()) args.put("permissionMode", permissionMode)
            repository.switchSettings(threadId, args)
        }.onFailure { error(it.message ?: "设置失败") }
    }
    fun capabilities(showError: Boolean = true) {
        runCatching { repository.command("capabilities") }
            .onFailure { if (showError) error(it.message ?: "能力读取失败") }
    }
    fun listFiles(path: String = "") = repository.listFiles(path)
    fun download(path: String) = viewModelScope.launch { runCatching { repository.download(path) }.onFailure { error(it.message ?: "下载失败") } }
    fun upload(uri: android.net.Uri, threadId: String) = viewModelScope.launch {
        runCatching { repository.upload(uri, threadId) }
            .onFailure { if (it !is kotlinx.coroutines.CancellationException) error(it.message ?: "附件上传失败") }
    }
    fun uploadImages(uris: List<android.net.Uri>, threadId: String) = viewModelScope.launch {
        uris.forEach { uri ->
            runCatching { repository.upload(repository.compressImage(uri), threadId) }
                .onFailure { if (it !is kotlinx.coroutines.CancellationException) error(it.message ?: "图片上传失败") }
        }
    }
    fun removeAttachment(threadId: String, id: String) = repository.removeAttachment(threadId, id)
    fun clearAttachments(threadId: String) = repository.clearAttachments(threadId)
    suspend fun loadDraft(threadId: String): String = repository.loadDraft(threadId)
    fun saveDraft(threadId: String, text: String) = repository.saveDraft(threadId, text)
    fun clearDraft(threadId: String) = repository.clearDraft(threadId)
    fun refreshDevices() = viewModelScope.launch { runCatching { repository.refreshDevices() }.onFailure { error(it.message ?: "设备读取失败") } }
    fun selectConnector(deviceId: String) = repository.selectConnector(deviceId)
    fun selectConnectorForAgent(agent: String, deviceId: String, otherAgents: Collection<String>) = repository.selectConnectorForAgent(agent, deviceId, otherAgents)
    fun showAgentConnector(agent: String, available: Set<String>) = repository.showAgentConnector(agent, available)
    val connectorSeenAt = repository.connectorSeenAt
    fun currentDeviceId(): String = repository.currentDeviceId()
    fun revokeDevice(id: String) = viewModelScope.launch { runCatching { repository.revokeDevice(id) }.onFailure { error(it.message ?: "撤销失败") } }
    fun changePassword(value: String) = viewModelScope.launch { runCatching { repository.changePassword(value.toCharArray()) }.onFailure { error(it.message ?: "修改密码失败") } }
    fun approve(value: Boolean, rpcId: String? = null, threadId: String? = null, forSession: Boolean = false, always: Boolean = false) = repository.resolveApproval(value, rpcId, threadId, forSession, always)
    fun approve(answers: Map<String, UserInputAnswer>, rpcId: String? = null, threadId: String? = null) = repository.resolveApproval(answers, rpcId, threadId)
    fun clearMessage() = repository.clearMessage()
    fun showMessage(value: String) = repository.showMessage(value)
    val toast = repository.toast
    fun showToast(value: String) = repository.showToast(value)
    fun clearToast(id: Long) = repository.clearToast(id)
    fun dismissUpdate() = repository.dismissUpdate()
    fun postponeUpdate() = repository.postponeUpdate()
    fun skipUpdate() = repository.skipUpdate()
    fun downloadUpdate(update: UpdateInfo) {
        if (updateJob?.isActive == true) return
        // Already downloaded in the background: install it.
        if (repository.updateReadyFor(update)) { installDownloadedUpdate(update); return }
        // Being downloaded in the background: show it and install when done.
        if (repository.promoteBackgroundDownload(update)) {
            updateJob = viewModelScope.launch {
                val end = repository.updateDownload.first { state -> state !is UpdateDownloadState.Downloading }
                if (end is UpdateDownloadState.Ready) repository.installDownloadedUpdate(update)
            }
            return
        }
        updateJob = viewModelScope.launch {
            runCatching { repository.downloadUpdate(update) }
                .onSuccess { repository.installDownloadedUpdate(update) }
        }
    }
    fun cancelUpdateDownload() {
        updateJob?.cancel()
        updateJob = null
        repository.resetUpdateDownload()
    }
    fun installDownloadedUpdate(update: UpdateInfo) {
        if (updateJob?.isActive == true) return
        updateJob = viewModelScope.launch { repository.installDownloadedUpdate(update) }
    }
    fun checkForUpdate(manual: Boolean = false) = viewModelScope.launch {
        runCatching { repository.checkForUpdate(manual = manual) }
            .onSuccess { if (manual && it == null) repository.showToast("当前已是最新版") }
            .onSuccess { found -> if (!manual && found != null) repository.prepareUpdateInBackground(found) }
            .onFailure { if (manual) error(it.message ?: "检查更新失败") }
    }
    private fun action(name: String, threadId: String) = runCatching { repository.command(name, threadId, JSONObject().put("threadId", threadId)) }.onFailure { error(it.message ?: "操作失败") }
    fun clearError() { _uiError.value = null }
    private fun error(value: String) { _uiError.value = value }
    private fun reportFailure(cause: Throwable, fallback: String, showError: Boolean = true) {
        if (repository.sessionExpired.value) {
            _authenticated.value = false
            _uiError.value = "登录已失效，请重新登录"
        } else if (showError) {
            error(userFacingUiError(cause, fallback))
        }
    }
    fun ensureReminderService() {
        if (_authenticated.value && repository.threadNotificationSink == null) startService()
    }

    private fun startService() {
        // A scripted demo is "authenticated" to show Home, but has no real
        // connection to keep alive. Notification tests start the service explicitly.
        if (BuildConfig.DEMO) return
        // Session restoration can finish after Home, when Android may deny
        // starting a foreground service. Retry on resume without losing login.
        try {
            ContextCompat.startForegroundService(getApplication(), Intent(getApplication(), BridgeService::class.java))
        } catch (e: IllegalStateException) {
            android.util.Log.w("FengzhuBridge", "Reminder service start deferred until foreground", e)
        }
    }
}
