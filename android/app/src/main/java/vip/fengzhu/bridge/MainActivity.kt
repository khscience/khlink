@file:Suppress("DEPRECATION")

package vip.fengzhu.bridge

import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.animation.SharedTransitionLayout
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.SeekableTransitionState
import androidx.compose.animation.core.rememberTransition
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.ui.composed
import androidx.compose.runtime.SideEffect
import androidx.compose.animation.ExperimentalSharedTransitionApi
import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings as AndroidSettings
import android.util.Base64
import android.widget.Toast
import java.io.File
import java.io.FileOutputStream
import androidx.activity.compose.BackHandler
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.DisposableEffect
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.automirrored.filled.Reply
import androidx.compose.material.icons.automirrored.filled.Sort
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.Calculate
import androidx.compose.material.icons.outlined.Explore
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.RocketLaunch
import androidx.compose.material.icons.outlined.AddCircleOutline
import androidx.compose.material.icons.filled.Group
import androidx.compose.material.icons.filled.ChatBubble
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.MoreHoriz
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.automirrored.filled.ArrowBackIos
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Archive
import androidx.compose.material.icons.filled.Forum
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.UnfoldMore
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.PieChart
import androidx.compose.material.icons.filled.CheckBox
import androidx.compose.material.icons.filled.CheckBoxOutlineBlank
import androidx.compose.material.icons.filled.RadioButtonChecked
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material.icons.filled.CallSplit
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Checklist
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Compress
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.automirrored.filled.HelpOutline
import androidx.compose.material.icons.filled.Devices
import androidx.compose.material.icons.filled.DoneAll
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.InsertDriveFile
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.filled.Slideshow
import androidx.compose.material.icons.filled.TableChart
import androidx.compose.material.icons.filled.Fullscreen
import androidx.compose.material.icons.filled.Face
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Movie
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Autorenew
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.outlined.AccountTree
import androidx.compose.material.icons.outlined.NotificationsOff
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.ScheduleSend
import androidx.compose.material.icons.filled.AltRoute
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.StopCircle
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.filled.SystemUpdate
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Psychology
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Logout
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Shapes
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedIconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Switch
import androidx.compose.material3.TextButton
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.semantics.Role
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeOut
import androidx.compose.animation.expandVertically
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.LocalIndication
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.BorderStroke
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownTypography
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.roundToInt
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.layout
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import kotlin.math.sin

// Colors come from the chosen theme (KhThemeState), read as Compose state.
private val P: KhPalette get() = KhThemeState.current.palette
/** The chat-app layout (bottom tabs, avatar rows, bubbles) of the chosen theme. */
private val ChatLayout: Boolean get() = KhThemeState.current.chatLayout
private val CodexLayout: Boolean get() = KhThemeState.current.codexLayout
// Flat rows and document-like messages: the Codex theme and the minimal one.
private val FlatLayout: Boolean get() = KhThemeState.current.codexLayout || KhThemeState.current.flatLayout
private val Ink: Color get() = P.ink
private val Accent: Color get() = P.accent
private val Warm: Color get() = P.warm
private val Info: Color get() = P.info
private val Paper: Color get() = P.paper
private val SurfaceBase: Color get() = P.surface
private val SurfaceAlt: Color get() = P.surfaceAlt
private val Divider: Color get() = P.divider
private val Muted: Color get() = P.muted
private val Danger: Color get() = P.danger
private const val HISTORY_PAGING_KEY = "history-paging"
private const val HISTORY_PREFETCH_DISTANCE = 8
private const val MESSAGE_RAIL_LIMIT = 20

private data class UserMessageAnchor(
    val key: String,
    val renderedIndex: Int,
    val ordinal: Int,
)

internal fun shouldConsumeLaunchIntent(
    savedInstanceStatePresent: Boolean,
    intentFlags: Int,
    launchedFromHistoryFlag: Int = Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY,
): Boolean = !savedInstanceStatePresent && (intentFlags and launchedFromHistoryFlag) == 0

class MainActivity : ComponentActivity() {
    private val deepLink = mutableStateOf<Uri?>(null)
    override fun onCreate(savedInstanceState: Bundle?) {
        // Light bars with dark icons, as the app's surfaces are light in every theme.
        enableEdgeToEdge(
            statusBarStyle = androidx.activity.SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT),
            navigationBarStyle = androidx.activity.SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)
        KhThemeState.load(this)
        if (shouldConsumeLaunchIntent(savedInstanceState != null, intent?.flags ?: 0)) {
            consumeLaunchIntent(intent)
        }
        setContent {
            GentleHapticProvider { KhLinkTheme { BridgeApp(deepLink = deepLink.value, onDeepLinkHandled = { deepLink.value = null }) } }
        }
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        consumeLaunchIntent(intent)
    }
    private fun consumeLaunchIntent(target: Intent?) {
        if (target == null) return
        if (target.action == Intent.ACTION_VIEW && target.data != null) {
            deepLink.value = target.data
            target.action = null
            target.data = null
        }
        target.getStringExtra(EXTRA_OPEN_THREAD)?.let {
            OpenThreadRequests.pending.value = it
            target.removeExtra(EXTRA_OPEN_THREAD)
        }
    }
    override fun onResume() { super.onResume(); (application as FengzhuApplication).repository.appVisible = true }
    override fun onPause() { (application as FengzhuApplication).repository.appVisible = false; super.onPause() }
    companion object { const val EXTRA_OPEN_THREAD = "openThreadId" }
}

private enum class AppSurface { Legal, Recovering, Login, Onboarding, Home }

@Composable
private fun BridgeApp(vm: BridgeViewModel = viewModel(), deepLink: Uri? = null, onDeepLinkHandled: () -> Unit = {}) {
    // The khlink://oauth/callback deep link returns from the khsci.com login page.
    LaunchedEffect(deepLink) {
        val uri = deepLink ?: return@LaunchedEffect
        if (uri.scheme == "khlink" && uri.host == "oauth") {
            val code = uri.getQueryParameter("code")
            val state = uri.getQueryParameter("state")
            if (!code.isNullOrBlank() && !state.isNullOrBlank()) vm.completeKhsciLogin(code, state)
        }
        onDeepLinkHandled()
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    val authenticated by vm.authenticated.collectAsState()
    val authReady by vm.authReady.collectAsState()
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner, vm) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) vm.ensureReminderService()
        }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer) }
    }
    val legalAccepted by vm.legalAccepted.collectAsState()
    val onboardingPending by vm.onboardingPending.collectAsState()
    // A new install asks for notifications inside the first-run guide, after
    // saying what they are for, not before the first screen.
    LaunchedEffect(Unit) {
        if (!BuildConfig.DEMO && Build.VERSION.SDK_INT >= 33 && !vm.onboardingPending.value && vm.legalAccepted.value) {
            permission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
    val update by vm.updateAvailable.collectAsState()
    val updateDownload by vm.updateDownload.collectAsState()
    val surface = when {
        !legalAccepted -> AppSurface.Legal
        !authReady -> AppSurface.Recovering
        !authenticated -> AppSurface.Login
        onboardingPending -> AppSurface.Onboarding
        else -> AppSurface.Home
    }
    AnimatedContent(
        targetState = surface,
        transitionSpec = {
            (fadeIn(animationSpec = tween(260)) + slideInVertically(animationSpec = tween(320), initialOffsetY = { it / 24 })) togetherWith
                (fadeOut(animationSpec = tween(180)) + slideOutVertically(animationSpec = tween(220), targetOffsetY = { -it / 32 }))
        },
        label = "kh-link-surface-transition",
    ) { current ->
        when (current) {
            AppSurface.Legal -> LegalConsentScreen(vm)
            AppSurface.Recovering -> StartupRecoveryScreen()
            AppSurface.Login -> LoginScreen(vm)
            AppSurface.Onboarding -> OnboardingScreen(vm)
            AppSurface.Home -> HomeScreen(vm)
        }
    }
    update?.let { UpdateDialog(it, updateDownload, vm::downloadUpdate, vm::cancelUpdateDownload, vm::installDownloadedUpdate, vm::postponeUpdate, vm::skipUpdate) }
    val suggestAccount by vm.suggestAccountLogin.collectAsState()
    if (suggestAccount && surface == AppSurface.Home) DirectAccountSuggestionDialog(vm::switchToAccountLogin, vm::dismissAccountSuggestion)
}

@Composable
private fun DirectAccountSuggestionDialog(useAccount: () -> Unit, keepWaiting: () -> Unit) {
    AlertDialog(
        onDismissRequest = keepWaiting,
        title = { Text("直连一直连不上") },
        text = {
            Text("已经重试了好几次，还是连不上电脑。可能是电脑重启过、换了网络，或者当前网络不支持直连。\n\n" +
                "建议改用 khLink 账号登录，通过官方服务器中继连接，在哪儿都能连上，更稳定。每月有免费流量。")
        },
        confirmButton = { TextButton(useAccount) { Text("用账号登录", color = Accent, fontWeight = FontWeight.SemiBold) } },
        dismissButton = { TextButton(keepWaiting) { Text("继续等待直连") } },
    )
}

// "KH Link" wordmark drawn as text (sharp at any size), using the logo's
// deep and light blues.
private val BrandBlue: Color get() = P.brand
private val BrandBlueLight: Color get() = P.brandLight

@Composable
private fun KhLinkWordmark(size: androidx.compose.ui.unit.TextUnit) {
    Text(
        androidx.compose.ui.text.buildAnnotatedString {
            pushStyle(androidx.compose.ui.text.SpanStyle(color = BrandBlue, fontWeight = FontWeight.ExtraBold)); append("kh"); pop()
            pushStyle(androidx.compose.ui.text.SpanStyle(color = BrandBlueLight, fontWeight = FontWeight.SemiBold)); append("Link"); pop()
        },
        fontSize = size,
        letterSpacing = (-0.3).sp,
        maxLines = 1,
        modifier = Modifier.semantics { contentDescription = "khLink" },
    )
}

@Composable
private fun StartupRecoveryScreen() {
    Box(Modifier.fillMaxSize().background(Paper).systemBarsPadding(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Image(
                painter = painterResource(R.drawable.khlink_logo),
                contentDescription = "khLink",
                modifier = Modifier.size(84.dp),
                contentScale = ContentScale.Fit,
            )
            CircularProgressIndicator(color = Accent)
            Text("正在恢复 khLink 连接", style = MaterialTheme.typography.titleMedium)
            Text("正在验证本机安全密钥，请稍候", color = Muted, style = MaterialTheme.typography.bodySmall)
        }
    }
}

// First-run guide for a fresh install, between login and the home screen.
// Every choice is the same setting the "我" page changes later; skipping keeps
// the defaults.
@Composable
private fun OnboardingScreen(vm: BridgeViewModel) {
    var step by rememberSaveable { mutableStateOf(OnboardingStep.Theme) }
    var trying by rememberSaveable { mutableStateOf(false) }
    if (trying) { ThemeTryOut(vm) { trying = false }; return }
    Column(Modifier.fillMaxSize().background(Paper).systemBarsPadding().padding(horizontal = 20.dp)) {
        Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                OnboardingStep.entries.forEach {
                    Box(Modifier.height(4.dp).width(if (it == step) 22.dp else 8.dp).background(if (it.ordinal <= step.ordinal) Accent else Divider, CircleShape))
                }
            }
            // Kept in place (invisible) on the last step so the title does not jump.
            val last = step == OnboardingStep.Finish
            TextButton({ vm.finishOnboarding() }, Modifier.alpha(if (last) 0f else 1f), enabled = !last) { Text("跳过", color = Muted) }
        }
        Text(step.title, Modifier.padding(top = 16.dp, bottom = 6.dp), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = Ink)
        Box(Modifier.weight(1f).fillMaxWidth()) {
            AnimatedContent(step, label = "onboarding-step") { current ->
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    when (current) {
                        OnboardingStep.Theme -> OnboardingTheme { trying = true }
                        OnboardingStep.Agents -> OnboardingAgents(vm)
                        OnboardingStep.Alerts -> OnboardingAlerts(vm)
                        OnboardingStep.Finish -> OnboardingFinish()
                    }
                    Spacer(Modifier.height(8.dp))
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            step.previous?.let { back ->
                OutlinedButton({ step = back }, Modifier.weight(1f).height(48.dp), shape = RoundedCornerShape(12.dp)) { Text("上一步", color = Ink) }
            }
            Button({ step.next?.let { step = it } ?: vm.finishOnboarding() }, Modifier.weight(1f).height(48.dp), shape = RoundedCornerShape(12.dp)) {
                Text(if (step.next == null) "开始使用" else "下一步", fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun OnboardingTheme(tryIt: () -> Unit) {
    val context = LocalContext.current
    Text("点一下就能看到效果，之后也可以在“我 → 主题”里换。", color = Muted, style = MaterialTheme.typography.bodyMedium)
    KhLinkSkinCatalog.all.chunked(2).forEach { pair ->
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            pair.forEach { skin ->
                val chosen = skin.id == KhThemeState.current.id
                Surface(Modifier.weight(1f).clickable { KhThemeState.select(context, skin) }, shape = RoundedCornerShape(14.dp),
                    color = if (chosen) P.selected else SurfaceBase, border = BorderStroke(if (chosen) 1.5.dp else 1.dp, if (chosen) Accent else Divider)) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                            listOf(skin.palette.paper, skin.palette.userBubble, skin.palette.accent, skin.palette.runningBorder).forEach {
                                Box(Modifier.size(14.dp).background(it, CircleShape).border(0.5.dp, skin.palette.divider, CircleShape))
                            }
                        }
                        Text(skin.name, fontWeight = FontWeight.SemiBold, color = Ink, style = MaterialTheme.typography.bodyMedium)
                        Text(skin.description, color = Muted, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            if (pair.size == 1) Spacer(Modifier.weight(1f))
        }
    }
    // A sample conversation in the picked theme, so the choice shows at once
    // (a new account has no conversations of its own to look at yet).
    ThemePreviewChat()
    // The real app, not a drawing of it: the home list and any conversation,
    // in whichever theme is picked on the bar at the bottom.
    OutlinedButton(tryIt, Modifier.fillMaxWidth().height(48.dp), shape = RoundedCornerShape(12.dp), border = BorderStroke(1.dp, Accent)) {
        Text("看看实际效果", color = Accent, fontWeight = FontWeight.SemiBold)
    }
    Text("会打开真实的首页，也可以点进对话看看；底部可以切换主题，看完点“完成”。", color = Muted, style = MaterialTheme.typography.bodySmall)
}

@Composable
private fun ThemePreviewChat() {
    Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(16.dp), color = P.paper, border = BorderStroke(1.dp, P.divider)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("效果预览", color = P.muted, style = MaterialTheme.typography.labelMedium)
            // A row of the conversation list, with a running task.
            Surface(shape = RoundedCornerShape(12.dp), color = P.runningContainer, border = BorderStroke(1.dp, P.runningBorder)) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("整理周末出游计划", color = P.ink, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                        Text("正在查看天气和路线…", color = P.muted, style = MaterialTheme.typography.bodySmall)
                    }
                    Surface(shape = RoundedCornerShape(50), color = P.runningChip) {
                        Text("运行中", Modifier.padding(horizontal = 8.dp, vertical = 3.dp), color = P.runningInk, style = MaterialTheme.typography.labelSmall)
                    }
                }
            }
            // A short exchange inside a conversation.
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                Surface(shape = RoundedCornerShape(14.dp, 4.dp, 14.dp, 14.dp), color = P.userBubble) {
                    Text("周六想去爬山，帮我看看天气", Modifier.padding(horizontal = 12.dp, vertical = 8.dp), color = P.ink, style = MaterialTheme.typography.bodyMedium)
                }
            }
            Row(Modifier.fillMaxWidth()) {
                Surface(Modifier.fillMaxWidth(0.85f), shape = RoundedCornerShape(4.dp, 14.dp, 14.dp, 14.dp), color = P.surface, border = BorderStroke(0.5.dp, P.divider)) {
                    Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                        Text("周六晴，最高 22℃，适合爬山。", color = P.ink, style = MaterialTheme.typography.bodyMedium)
                        Text("建议早上八点前出发，带一件薄外套。", color = P.ink, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                Surface(shape = RoundedCornerShape(14.dp, 4.dp, 14.dp, 14.dp), color = P.userBubble) {
                    Text("好，那就定周六", Modifier.padding(horizontal = 12.dp, vertical = 8.dp), color = P.ink, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }
}

// Theme try-out from the guide: the real home screen (and any conversation
// opened from it), with a floating bar to switch themes and go back.
@Composable
private fun ThemeTryOut(vm: BridgeViewModel, back: () -> Unit) {
    val context = LocalContext.current
    // Back from the home screen returns to the guide; inside a conversation
    // the home screen's own back handling comes first.
    BackHandler(onBack = back)
    Box(Modifier.fillMaxSize()) {
        CompositionLocalProvider(LocalThemePreview provides true) { HomeScreen(vm) }
        // A new account has no conversations yet: lay the sample over the
        // empty list so the theme still shows on the real screen.
        val threads by vm.threads.collectAsState()
        if (threads.isEmpty()) {
            Box(Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(start = 12.dp, end = 12.dp, top = 120.dp)) { ThemePreviewChat() }
        }
        Surface(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(start = 12.dp, end = 12.dp, bottom = 84.dp).fillMaxWidth(),
            shape = RoundedCornerShape(16.dp), color = SurfaceBase, shadowElevation = 10.dp, border = BorderStroke(1.dp, Divider)) {
            // One row, so it covers as little of the real screen as possible.
            Row(Modifier.padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    KhLinkSkinCatalog.all.forEach { skin ->
                        val on = skin.id == KhThemeState.current.id
                        Surface(Modifier.clickable { KhThemeState.select(context, skin) }, shape = RoundedCornerShape(10.dp),
                            color = if (on) P.selected else SurfaceBase, border = BorderStroke(if (on) 1.5.dp else 1.dp, if (on) Accent else Divider)) {
                            Text(skin.name.removeSuffix("主题").removeSuffix(" 风格"), Modifier.padding(horizontal = 10.dp, vertical = 7.dp), color = Ink, style = MaterialTheme.typography.labelLarge)
                        }
                    }
                }
                Spacer(Modifier.width(6.dp))
                Button(back, Modifier.height(38.dp), shape = RoundedCornerShape(10.dp), contentPadding = PaddingValues(horizontal = 14.dp)) { Text("完成", fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

@Composable
private fun OnboardingAgents(vm: BridgeViewModel) {
    val consent by vm.claudeConsent.collectAsState()
    val visible by vm.visibleAgents.collectAsState()
    Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp), color = SurfaceBase, border = BorderStroke(1.dp, Divider)) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Claude 远程控制", Modifier.weight(1f), fontWeight = FontWeight.SemiBold, color = Ink)
                Switch(consent.enabled, { vm.setClaudeConsent(it) })
            }
            Text(CLAUDE_REMOTE_NOTICE, color = Muted, style = MaterialTheme.typography.bodySmall)
            Text(if (consent.enabled) "已开启：可以在手机上查看和操作电脑上的 Claude。" else "未开启：不显示也不操作 Claude，其他智能体不受影响。",
                color = if (consent.enabled) Accent else Muted, style = MaterialTheme.typography.bodySmall)
        }
    }
    Text("首页显示的智能体", Modifier.padding(top = 4.dp), fontWeight = FontWeight.SemiBold, color = Ink)
    Text("只留你在用的，切换更快；最多 $MAX_HOME_AGENTS 个，至少 1 个。", color = Muted, style = MaterialTheme.typography.bodySmall)
    HOME_AGENT_IDS.forEach { id ->
        val on = id in visible
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable {
            val next = if (on) visible - id else visible + id
            if (next.isNotEmpty() && next.size <= MAX_HOME_AGENTS) vm.saveVisibleAgents(next)
        }.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Checkbox(on, null)
            Text(onboardingAgentName(id), color = Ink)
        }
    }
}

private fun onboardingAgentName(id: String) = when (id) {
    "codex" -> "Codex"; "claude" -> "Claude"; "dsh" -> "DeepSeek Harness"; "hermes" -> "Hermes"; "pi" -> "Pi"; "antigravity" -> "反重力"; else -> id
}

@Composable
private fun OnboardingAlerts(vm: BridgeViewModel) {
    val context = LocalContext.current
    val power = remember { context.getSystemService(android.os.PowerManager::class.java) }
    fun notificationsOn() = context.eventAlerts() in setOf(EventAlerts.ENABLED, EventAlerts.SILENT)
    fun backgroundOn() = runCatching { power?.isIgnoringBatteryOptimizations(context.packageName) == true }.getOrDefault(true)
    var notifications by remember { mutableStateOf(notificationsOn()) }
    var background by remember { mutableStateOf(backgroundOn()) }
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME) { notifications = notificationsOn(); background = backgroundOn() } }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { notifications = notificationsOn() }
    val light by vm.lightMode.collectAsState()
    OnboardingSettingRow("任务提醒", "智能体请求批准、向你提问或跑完一轮时通知你。", if (notifications) "已开启" else null, "开启") {
        if (Build.VERSION.SDK_INT >= 33 && context.eventAlerts() == EventAlerts.APP_DISABLED) permission.launch(Manifest.permission.POST_NOTIFICATIONS)
        else runCatching { context.startActivity(context.eventSettingsIntent(context.eventAlerts())) }
    }
    val vendorStep = background && showPowerGuide
    OnboardingSettingRow("后台运行", if (vendorStep) POWER_GUIDE else "离开 khLink 后仍能收到提醒、发出排队的消息。",
        if (background && !vendorStep) "已允许" else null, if (vendorStep) "去检查" else "允许") {
        if (vendorStep) {
            runCatching { context.startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))) }
            return@OnboardingSettingRow
        }
        runCatching {
            @Suppress("BatteryLife")
            context.startActivity(Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }.onFailure { runCatching { context.startActivity(Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }
    }
    Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp), color = SurfaceBase, border = BorderStroke(1.dp, Divider)) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text("轻量模式", fontWeight = FontWeight.SemiBold, color = Ink)
                Text("命令、工具输出和截图留在电脑上，点开时再取回，省流量。", color = Muted, style = MaterialTheme.typography.bodySmall)
            }
            Spacer(Modifier.width(10.dp))
            Switch(light, { vm.saveLightMode(it) })
        }
    }
    val autoUpdate by vm.autoDownloadUpdates.collectAsState()
    Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp), color = SurfaceBase, border = BorderStroke(1.dp, Divider)) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text("后台下载更新", fontWeight = FontWeight.SemiBold, color = Ink)
                Text("发现新版本时在后台自动下载，下好后提醒你安装。", color = Muted, style = MaterialTheme.typography.bodySmall)
            }
            Spacer(Modifier.width(10.dp))
            Switch(autoUpdate, { vm.saveAutoDownloadUpdates(it) })
        }
    }
}

@Composable
private fun OnboardingSettingRow(title: String, text: String, doneLabel: String?, action: String, onAction: () -> Unit) {
    Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp), color = SurfaceBase, border = BorderStroke(1.dp, Divider)) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(title, fontWeight = FontWeight.SemiBold, color = Ink)
                Text(text, color = Muted, style = MaterialTheme.typography.bodySmall)
            }
            Spacer(Modifier.width(10.dp))
            if (doneLabel != null) Text(doneLabel, color = Accent, style = MaterialTheme.typography.labelLarge)
            else FilledTonalButton(onAction, colors = ButtonDefaults.filledTonalButtonColors(containerColor = P.selected, contentColor = Accent)) { Text(action, fontWeight = FontWeight.SemiBold) }
        }
    }
}

@Composable
private fun OnboardingFinish() {
    Image(painterResource(R.drawable.khlink_logo), "khLink", Modifier.size(72.dp).padding(top = 8.dp), contentScale = ContentScale.Fit)
    Text("设置好了。电脑上正在跑的会话会出现在首页，点开就能接着聊、批准操作、回答问题。", color = Ink, style = MaterialTheme.typography.bodyLarge)
    Text("主题、智能体、提醒、轻量模式和后台下载更新以后都能在“我”页面里改。", color = Muted, style = MaterialTheme.typography.bodyMedium)
}

@Composable
private fun LegalConsentScreen(vm: BridgeViewModel) {
    var agreement by rememberSaveable { mutableStateOf(false) }
    var privacy by rememberSaveable { mutableStateOf(false) }
    var diagnostics by rememberSaveable { mutableStateOf(false) }
    var analytics by rememberSaveable { mutableStateOf(false) }
    var document by rememberSaveable { mutableStateOf<String?>(null) }
    Column(
        Modifier.fillMaxSize().background(Paper).systemBarsPadding().verticalScroll(rememberScrollState()).padding(28.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Image(
                    painter = painterResource(R.drawable.khlink_logo),
                    contentDescription = "khLink",
                    modifier = Modifier.size(52.dp),
                    contentScale = ContentScale.Fit,
                )
                Spacer(Modifier.width(12.dp))
                KhLinkWordmark(30.sp)
            }
            Text("使用前请阅读并同意以下文件。诊断与产品分析可单独选择，默认不会启用。", color = Muted)
            ConsentRow("我已阅读并同意《khLink 用户协议》", agreement, change = { agreement = it }, open = { document = "agreement" })
            ConsentRow("我已阅读并同意《khLink 隐私政策》", privacy, change = { privacy = it }, open = { document = "privacy" })
            ConsentRow("允许发送脱敏崩溃诊断", diagnostics, change = { diagnostics = it }, open = {})
            ConsentRow("允许匿名产品分析", analytics, change = { analytics = it }, open = {})
            Text("协议和隐私政策已内置在 App 中，版本更新时会在启动阶段提示重新确认。", color = Muted, style = MaterialTheme.typography.bodySmall)
            Button(
                onClick = { vm.acceptLegal(agreement, privacy, diagnostics, analytics) },
                modifier = Modifier.fillMaxWidth().height(48.dp),
                enabled = agreement && privacy,
                shape = RoundedCornerShape(12.dp),
            ) { Text("继续") }
        }
    }
    document?.let { LegalDocumentDialog(it) { document = null } }
}

@Composable
private fun ConsentRow(text: String, checked: Boolean, change: (Boolean) -> Unit, open: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { change(!checked) }.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        androidx.compose.material3.Checkbox(checked = checked, onCheckedChange = change)
        Spacer(Modifier.width(8.dp)); Text(text, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        TextButton(open) { Text("查看") }
    }
}

@Composable
private fun LegalDocumentDialog(kind: String, close: () -> Unit) {
    val title = when {
        kind == "agreement" -> "khLink 用户协议"
        kind == "privacy" -> "khLink 隐私政策"
        else -> "隐私、协议与支持"
    }
    val text = when (kind) {
        "agreement" -> LegalCopy.agreement
        "privacy" -> LegalCopy.privacy
        else -> LegalCopy.support
    }
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            Modifier.fillMaxWidth(0.92f).heightIn(max = 620.dp),
            shape = RoundedCornerShape(18.dp),
            color = SurfaceBase,
            border = BorderStroke(1.dp, Divider.copy(alpha = 0.7f)),
        ) {
            Column(Modifier.padding(22.dp)) {
                Text(title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = Ink)
                Spacer(Modifier.height(12.dp))
                Text(text, Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), style = MaterialTheme.typography.bodySmall, lineHeight = 19.sp, color = Ink)
                Spacer(Modifier.height(10.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) { TextButton(close) { Text("关闭") } }
            }
        }
    }
}

private fun formatPercent(value: Float) = "${(value.coerceIn(0f, 1f) * 100).toInt()}%"

@Composable
private fun LoginScreen(vm: BridgeViewModel) {
    var ownServer by rememberSaveable { mutableStateOf(!BuildConfig.ACCOUNT_LOGIN) }
    var pasteMode by rememberSaveable { mutableStateOf(false) }
    var pairingLink by rememberSaveable { mutableStateOf("") }
    var server by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    val busy by vm.busy.collectAsState()
    val error by vm.uiError.collectAsState()
    val pairing by vm.pairingLogin.collectAsState()
    val scanner = rememberLauncherForActivityResult(ScanContract()) { result -> result.contents?.let(vm::pairFromQr) }
    val imageScanner = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let(vm::pairFromQrImage)
    }
    (pairing as? PairingLoginState.DirectConnecting)?.let { connecting ->
        Dialog(onDismissRequest = vm::resetPairing) {
            Surface(shape = RoundedCornerShape(16.dp), color = SurfaceBase) {
                Column(Modifier.padding(24.dp).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    CircularProgressIndicator(Modifier.size(32.dp), color = Accent)
                    Text("正在直连 ${connecting.pcName}", color = Ink, fontWeight = FontWeight.SemiBold)
                    Text("扫码已完成，手机正在自动连接电脑。", color = Muted, style = MaterialTheme.typography.bodySmall)
                    TextButton(vm::resetPairing) { Text("取消连接") }
                }
            }
        }
    }
    // The developer fallback adds two extra fields and is taller than the
    // smallest supported phone viewport. Keeping this column centered with a
    // fixed height made AnimatedVisibility place the server and password
    // fields on top of each other; a bad server value then produced paths
    // such as /api/v1/auth/api/v1/history/... and looked like a relay error.
    // Let the whole login surface scroll instead, while retaining a compact
    // top-aligned layout that behaves predictably with the IME open.
    Box(Modifier.fillMaxSize().background(Paper).systemBarsPadding().imePadding().padding(horizontal = 28.dp), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(vertical = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Surface(
                    Modifier.size(52.dp),
                    shape = RoundedCornerShape(14.dp),
                    color = Color.Transparent,
                    shadowElevation = 0.dp,
                ) {
                    Image(
                        painter = painterResource(R.drawable.khlink_logo),
                        contentDescription = "khLink",
                        modifier = Modifier.fillMaxSize(),
                        contentScale = ContentScale.Fit,
                    )
                }
                Spacer(Modifier.width(14.dp))
                Column {
                    KhLinkWordmark(28.sp)
                    Text("连接你的桌面工作区", color = Muted, style = MaterialTheme.typography.bodyMedium)
                }
            }
            Spacer(Modifier.height(12.dp))
            Text(
                if (BuildConfig.ACCOUNT_LOGIN) "登录 khLink 账号即可使用官方服务（免费，每月有免费流量），也可以使用自己的服务器。电脑端 khLink 连接器需保持运行。"
                else "用自己的服务器地址和密码登录，或扫描电脑上的二维码。电脑端 khLink 连接器需保持运行。",
                color = Muted,
                lineHeight = MaterialTheme.typography.bodyMedium.lineHeight,
                style = MaterialTheme.typography.bodyMedium,
            )
            // Open the authorization page in the browser when the URL is ready.
            val loginContext = LocalContext.current
            val khsciAuthUrl by vm.khsciAuthUrl.collectAsState()
            LaunchedEffect(khsciAuthUrl) {
                khsciAuthUrl?.let { url ->
                    runCatching { loginContext.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                    vm.consumeKhsciAuthUrl()
                }
            }
            if (BuildConfig.ACCOUNT_LOGIN) Button(
                onClick = { vm.resetPairing(); vm.beginKhsciLogin() },
                modifier = Modifier.fillMaxWidth().height(52.dp),
                enabled = !busy,
                shape = RoundedCornerShape(12.dp),
            ) {
                Text("登录 khLink 账号", fontWeight = FontWeight.SemiBold)
            }
            OutlinedButton(
                onClick = {
                    vm.resetPairing()
                    scanner.launch(ScanOptions().setPrompt("扫描电脑上的 khLink 二维码").setBeepEnabled(false).setOrientationLocked(false))
                },
                modifier = Modifier.fillMaxWidth().height(52.dp),
                enabled = !busy,
                shape = RoundedCornerShape(12.dp),
                border = BorderStroke(1.dp, Divider),
            ) {
                Icon(Icons.Default.QrCodeScanner, null, tint = Accent, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(10.dp))
                Text("扫描电脑二维码（账户／直连）", color = Ink, fontWeight = FontWeight.SemiBold)
            }
            OutlinedButton(
                onClick = {
                    vm.resetPairing()
                    imageScanner.launch(arrayOf("image/*"))
                },
                modifier = Modifier.fillMaxWidth().height(52.dp),
                enabled = !busy,
                shape = RoundedCornerShape(12.dp),
                border = BorderStroke(1.dp, Divider),
            ) {
                Icon(Icons.Default.PhotoLibrary, null, tint = Accent, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(10.dp))
                Text("从相册选择二维码", color = Ink, fontWeight = FontWeight.SemiBold)
            }
            AnimatedContent(targetState = pairing, label = "pairing-state") { state ->
                when (state) {
                    is PairingLoginState.Claiming -> Text("正在准备登录…", color = Accent, fontWeight = FontWeight.Medium)
                    is PairingLoginState.WaitingForDesktop -> Text("登录成功，正在从电脑接收密钥…", color = Accent, fontWeight = FontWeight.Medium)
                    is PairingLoginState.DirectConnecting -> Text("扫码已完成，正在自动连接电脑…", color = Accent)
                    is PairingLoginState.Complete -> Text("已连接 ${state.displayName}", color = Accent, fontWeight = FontWeight.Medium)
                    is PairingLoginState.Failed -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(state.message, color = Danger, style = MaterialTheme.typography.bodySmall)
                        if (PairingErrorMessage.needsMembership(state.message)) TextButton({
                            runCatching { loginContext.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(PairingErrorMessage.MEMBERSHIP_URL)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                        }) { Text("查看流量说明", color = Accent, fontWeight = FontWeight.SemiBold) }
                    }
                    PairingLoginState.Idle -> Text("账户主密钥只在你的设备之间加密传递。", color = Muted, style = MaterialTheme.typography.bodySmall)
                }
            }
            if (vm.directMode()) TextButton({ vm.restoreServerConnection() }, Modifier.align(Alignment.CenterHorizontally)) {
                Text("返回原账户连接", color = Accent)
            }
            TextButton({ pasteMode = !pasteMode }, Modifier.align(Alignment.CenterHorizontally)) {
                Text(if (pasteMode) "收起配对链接" else "无法扫码？粘贴配对链接", color = Accent)
            }
            AnimatedVisibility(
                visible = pasteMode,
                enter = fadeIn(tween(180)) + expandVertically(tween(220)),
                exit = fadeOut(tween(120)) + shrinkVertically(tween(160)),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        pairingLink,
                        { pairingLink = it },
                        Modifier.fillMaxWidth(),
                        label = { Text("配对链接") },
                        shape = RoundedCornerShape(10.dp),
                        minLines = 2,
                        maxLines = 3,
                    )
                    OutlinedButton(
                        { vm.pairFromQr(pairingLink) },
                        Modifier.fillMaxWidth(),
                        enabled = pairingLink.isNotBlank() && !busy,
                        shape = RoundedCornerShape(10.dp),
                    ) { Text("继续配对") }
                }
            }
            // A self-hosted relay's password login (v1). Without account login it is the way in, so it is always shown.
            if (BuildConfig.ACCOUNT_LOGIN) TextButton({ ownServer = !ownServer }, Modifier.align(Alignment.CenterHorizontally)) {
                Text(if (ownServer) "收起自己的服务器" else "使用自己的服务器", color = Muted)
            }
            AnimatedVisibility(
                visible = ownServer,
                enter = fadeIn(tween(180)) + expandVertically(tween(220)),
                exit = fadeOut(tween(120)) + shrinkVertically(tween(160)),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    HorizontalDivider(color = Divider.copy(alpha = 0.5f))
                    OutlinedTextField(
                        server,
                        { server = it },
                        Modifier.fillMaxWidth(),
                        label = { Text("服务器地址") },
                        shape = RoundedCornerShape(10.dp),
                        singleLine = true,
                    )
                    OutlinedTextField(
                        password,
                        { password = it },
                        Modifier.fillMaxWidth(),
                        label = { Text("服务器密码") },
                        shape = RoundedCornerShape(10.dp),
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        keyboardActions = KeyboardActions(onDone = { vm.login(server, password) }),
                    )
                    OutlinedButton(
                        { vm.login(server, password) },
                        Modifier.fillMaxWidth().height(48.dp),
                        enabled = !busy && password.isNotBlank() && server.isNotBlank(),
                        shape = RoundedCornerShape(10.dp),
                    ) {
                        if (busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                        else Text("登录")
                    }
                }
            }
            AnimatedVisibility(visible = error != null, enter = fadeIn(tween(180)) + expandVertically(), exit = fadeOut(tween(120)) + shrinkVertically()) {
                error?.let { Text(it, color = Danger, style = MaterialTheme.typography.bodySmall) }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalSharedTransitionApi::class)
@Composable
private fun HomeScreen(vm: BridgeViewModel) {
    val rawThreads by vm.threads.collectAsState(); val threadsLoaded by vm.threadsLoaded.collectAsState(); val connection by vm.connection.collectAsState(); val status by vm.statusText.collectAsState()
    val claudeConsent by vm.claudeConsent.collectAsState()
    val connectorId by vm.selectedConnectorId.collectAsState()
    // With several computers on the account the list shows the chosen one's
    // sessions; each computer's sessions stay with it.
    // Archived on this phone (Antigravity), or being archived / brought back
    // right now: shown in its new place at once, before the computer confirms.
    val phoneArchived by vm.phoneArchivedIds.collectAsState(); val archiving by vm.archivingIds.collectAsState()
    val allThreads = remember(rawThreads, phoneArchived, archiving) {
        rawThreads.map { thread ->
            val target = archiving[thread.id] ?: if (thread.id in phoneArchived) true else null
            if (target != null && target != thread.archived) thread.copy(archived = target) else thread
        }
    }
    val accountDevices by vm.devices.collectAsState()
    val computers = accountDevices.filter { !it.revoked && it.type.equals("connector", true) }
    val computerIds = computers.map { it.id }.toSet()
    val multiPc = computers.size > 1
    val consented = if (claudeConsent.enabled) allThreads else allThreads.filter { it.backend != "claude" }
    val threads = consented.filter { !multiPc || it.connectorId.isBlank() || it.connectorId == connectorId }
    val agentConnectorIds by vm.agentConnectorIds.collectAsState()
    val tabThreads = remember(consented, connectorId, agentConnectorIds, computerIds) {
        threadsForHomeAgentTabs(consented.filterNot { it.archived }, connectorId, agentConnectorIds, computerIds)
    }
    var claudeNotice by rememberSaveable { mutableStateOf(false) }
    val accountsAvailable by vm.accountsAvailable.collectAsState()
    val liveStatuses by vm.liveStatuses.collectAsState()
    val conversationUsage by vm.conversationUsage.collectAsState()
    val completionTimes by vm.completionTimes.collectAsState()
    val outgoingByThread by vm.queuedInstructions.collectAsState()
    val failedSendByThread = remember(outgoingByThread) {
        buildMap {
            for ((threadId, items) in outgoingByThread) {
                latestSendFailure(items)?.let { put(threadId, it) }
            }
        }
    }
    val failedThreadIds = failedSendByThread.keys
    val homeQueueClock = rememberQueueClock(remember(outgoingByThread) { outgoingByThread.values.flatten() })
    val knownCompletions = remember(completionTimes, conversationUsage) { knownCompletionTimes(completionTimes, conversationUsage) }
    val visibleAgents by vm.visibleAgents.collectAsState()
    val agentOpenStates by vm.agentOpenStates.collectAsState()
    val agentSnapshots by vm.agentOpenStatesByConnector.collectAsState()
    val agentInstalled by vm.agentInstalledByConnector.collectAsState()
    // Known to be missing on the selected computer (not merely closed).
    // With one computer no connector may be selected: use its report.
    val notInstalled: (String) -> Boolean = { agent ->
        (connectorId?.let { agentInstalled[it] } ?: agentInstalled.values.singleOrNull())?.get(agent) == false
    }
    val computerSystems by vm.computerSystemByConnector.collectAsState()
    val compatibility by vm.connectorCompatibility.collectAsState()
    val noticePc = connectorId?.takeIf { it.isNotBlank() } ?: computers.singleOrNull()?.id
        ?: if (computers.isEmpty()) compatibility.keys.singleOrNull() else null
    // Never borrow another computer's report: an older connector sends none,
    // and a Windows computer must not get a Mac's folders.
    val selectedSystem = if (connectorId.isNullOrBlank()) computerSystems.values.singleOrNull() else computerSystems[connectorId]
    val connectorSeenAt = vm.connectorSeenAt.collectAsState()
    val agentOrder by vm.agentOrder.collectAsState()
    val agentTabs = normalizeHomeAgentOrder(agentOrder)
    val agentStates by remember(connectorId, agentConnectorIds, computerIds, agentOpenStates, agentSnapshots, connection) {
        derivedStateOf { homeAgentStatesByConnector(connectorId, agentConnectorIds, computerIds, agentOpenStates, agentSnapshots, connectorSeenAt.value, connection) }
    }
    val capabilities by vm.capabilities.collectAsState()
    var selectedId by rememberSaveable { mutableStateOf<String?>(null) }
    // A process death (or "don't keep activities") restores selectedId from
    // rememberSaveable but creates a new repository. Re-open that one
    // conversation once so its watcher and history load start again.
    LaunchedEffect(Unit) {
        val id = selectedId ?: return@LaunchedEffect
        if (vm.currentThreadId() != id) vm.open(id)
    }
    var restoreId by remember { mutableStateOf<String?>(vm.lastViewedThreadId()) }
    var create by remember { mutableStateOf(false) }
    var homeBackend by rememberSaveable { mutableStateOf(vm.homeBackend()) }
    // Each agent tab looks at its own computer (2026-10-25): switching tabs
    // switches to the computer last picked on that tab.
    LaunchedEffect(homeBackend, multiPc, computerIds) { if (multiPc) vm.showAgentConnector(homeBackend, computerIds) }
    val lifecycleOwner = LocalLifecycleOwner.current
    var accountSheet by remember { mutableStateOf(false) }
    var skyRequest by remember { mutableIntStateOf(0) }
    val skyTarget = connectorId?.takeIf { it.isNotBlank() } ?: computers.singleOrNull()?.id
    val skyPrefs = LocalContext.current.getSharedPreferences("skydive", android.content.Context.MODE_PRIVATE)
    val skyMac = !vm.repository.directMode() && selectedSystem?.platform == "darwin"
    val accountPC = skyTarget?.takeUnless { vm.repository.directMode() || skyMac }
    val remoteDefaults = remember(accountPC) { accountPC?.let { SkyRemoteDefaults(skyPrefs, it) } }
    // Honor a previous choice while the PC platform is refreshing.
    val preferFreefall = remoteDefaults?.freefall == true
    val changeFreefall = remoteDefaults?.takeIf { selectedSystem?.platform == "win32" || preferFreefall }
        ?.let { it::chooseFreefall }
    var skyCapture by remember { mutableStateOf(skyPrefs.getBoolean(SKY_ALLOW_CAPTURE_KEY, false)) }
    val skyEntry: @Composable (SkyEntryStyle) -> Unit = { style ->
        key(skyTarget) {
            SkyListEntry(style, active = skyRequest != 0, enabled = !LocalThemePreview.current,
                freefall = skyMac || preferFreefall, chooseDefault = changeFreefall) { skyRequest++ }
        }
    }
    val accountScroll = rememberScrollState()
    val tokenDisplayUnit by vm.tokenDisplayUnit.collectAsState()
    val lightMode by vm.lightMode.collectAsState()
    val showPcLoad by vm.showPcLoad.collectAsState()
    val hideGroupedThreads by vm.hideGroupedThreads.collectAsState()
    var agentSettings by remember { mutableStateOf(false) }
    var agentSettingsReturnAccount by remember { mutableStateOf(false) }
    var devices by remember { mutableStateOf(false) }
    var devicesReturnAccount by remember { mutableStateOf(false) }
    var password by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    val refreshScope = rememberCoroutineScope()
    val account by vm.account.collectAsState()
    val createdThreadId by vm.createdThreadId.collectAsState()
    val pendingNewTask by vm.pendingNewTask.collectAsState()
    val claudeWorkspaceTrust by vm.claudeWorkspaceTrust.collectAsState()
    val claudeTrustWorking by vm.claudeTrustWorking.collectAsState()
    val backgroundFileTasks by vm.backgroundFileTasks.collectAsState()
    val activeComputerFile by vm.computerFile.collectAsState()
    val activeComputerFileView by vm.computerFileView.collectAsState()
    var fetchedFiles by rememberSaveable { mutableStateOf(false) }
    var usageBackend by rememberSaveable { mutableStateOf<String?>(null) }
    var showTokenDashboard by rememberSaveable { mutableStateOf(false) }
    var tokenDashboardReturnAccount by rememberSaveable { mutableStateOf(false) }
    // Keep each computer's agent lists at their own pre-open scroll positions
    // without letting LazyListState chase a moved conversation key on return.
    val listScrollStore = remember { HomeListScrollStore() }
    LaunchedEffect(homeBackend, claudeConsent) {
        if (homeBackend == "claude" && claudeConsent.promptOnFirstUse) claudeNotice = true
        if (!claudeConsent.enabled && allThreads.any { it.id == selectedId && it.backend == "claude" }) { vm.closeTask(); selectedId = null; homeBackend = "claude" }
    }
    LaunchedEffect(accountsAvailable, homeBackend, connection, connectorId) {
        // Keep detecting Codex account changes made on the computer so the
        // phone refreshes the conversation and quota after a switch.
        if (accountsAvailable && connection == ConnectionState.Online && homeBackend == "codex") {
            while (true) {
                if (lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) vm.refreshAgentAccounts(homeBackend).join()
                delay(3_000)
            }
        }
    }
    LaunchedEffect(visibleAgents, agentOrder) {
        if (homeBackend !in agentTabs) {
            homeBackend = agentTabs.firstOrNull { agentStates[it] == HomeAgentState.Open } ?: agentTabs.first()
            vm.saveHomeBackend(homeBackend)
        }
    }
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> vm.resumeConnection()
                Lifecycle.Event.ON_STOP -> vm.noteAppBackgrounded()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(Unit) {
        vm.refresh(showError = false)
        if (vm.usingV2()) vm.refreshAccount(showError = false)
    }
    // A tapped notification names the session to open.
    val openRequest by OpenThreadRequests.pending.collectAsState()
    LaunchedEffect(allThreads, claudeConsent, restoreId, connectorId) {
        val id = restoreId ?: return@LaunchedEffect
        if (allThreads.any { it.id == id && it.backend == "claude" } && !claudeConsent.enabled) {
            homeBackend = "claude"; claudeNotice = true; return@LaunchedEffect
        }
        // A notification can name another computer's session. Remember that
        // computer for its agent before navigating, so its tab and badge agree.
        allThreads.firstOrNull { it.id == id }?.let { thread ->
            val owner = thread.connectorId.takeIf { multiPc && it.isNotBlank() }
            val agent = backendTab(thread.backend)
            if (owner != null && (owner != connectorId || agentConnectorIds[agent] != owner)) {
                vm.selectConnectorForAgent(agent, owner, agentTabs)
                if (owner != connectorId) return@LaunchedEffect
            }
        }
        if (threads.any { it.id == id }) {
            val targetTab = threads.firstOrNull { it.id == id }?.backend?.let(::backendTab) ?: homeBackend
            listScrollStore.captureBeforeOpen(connectorId to targetTab)
            threads.firstOrNull { it.id == id }?.backend?.let { homeBackend = it }
            selectedId = id
            restoreId = null
            vm.open(id)
        }
    }
    LaunchedEffect(createdThreadId, threads) {
        val id = createdThreadId ?: return@LaunchedEffect
        allThreads.firstOrNull { it.id == id }?.let { thread ->
            val owner = thread.connectorId.takeIf { multiPc && it.isNotBlank() }
            val agent = backendTab(thread.backend)
            if (owner != null && (owner != connectorId || agentConnectorIds[agent] != owner)) {
                vm.selectConnectorForAgent(agent, owner, agentTabs)
                if (owner != connectorId) return@LaunchedEffect
            }
        }
        if (threads.any { it.id == id }) {
            val targetTab = threads.firstOrNull { it.id == id }?.backend?.let(::backendTab) ?: homeBackend
            listScrollStore.captureBeforeOpen(connectorId to targetTab)
            threads.firstOrNull { it.id == id }?.backend?.let { homeBackend = it }
            selectedId = id
            vm.saveLastViewedThreadId(id)
            vm.open(id)
            vm.clearCreatedThreadId()
            vm.dismissPendingNewTask()
        }
    }
    LaunchedEffect(connection) { if (connection == ConnectionState.Online) { vm.capabilities(showError = false); vm.backendCapabilities() } }
    LaunchedEffect(create, connectorId) { if (create && connection == ConnectionState.Online) vm.backendCapabilities() }
    // The open conversation's computer is the chosen one, so going back lands
    // in its list and new work goes to the same computer.
    LaunchedEffect(selectedId, allThreads, multiPc) {
        val thread = allThreads.firstOrNull { it.id == selectedId }
        val owner = thread?.connectorId
        if (multiPc && thread != null && !owner.isNullOrBlank() && owner != connectorId) vm.selectConnectorForAgent(backendTab(thread.backend), owner, agentTabs)
    }
    val claudeModels by vm.claudeModels.collectAsState()
    val customThreadOrders by vm.customThreadOrders.collectAsState()
    val mutedThreadIds by vm.mutedThreadIds.collectAsState()
    // The conversation just closed: its card flashes once when the list is back.
    var returnedId by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(returnedId) { if (returnedId != null) { delay(1600); returnedId = null } }
    val haptics = rememberHaptics()
    var completionSortEnabled by rememberSaveable { mutableStateOf(false) }
    val pinsToRead = threads.filter { !it.archived && it.pinned && backendTab(it.backend) == homeBackend }
    val pinReadIds = pinsToRead.map { it.id }.sorted()
    LaunchedEffect(completionSortEnabled, homeBackend, connectorId, connection, pinReadIds, selectedId) {
        if (completionSortEnabled && selectedId == null) vm.preparePinnedCompletionSort(pinsToRead)
        else vm.cancelPinnedCompletionSort()
    }
    val activeListAtTop = rememberUpdatedState {
        val list = listScrollStore.currentOrNull(connectorId to homeBackend)
        list == null || !list.canScrollBackward
    }
    val headerScope = rememberCoroutineScope()
    val headerDensity = LocalDensity.current.density
    val header = remember(headerScope, headerDensity) {
        HomeListHeaderState(headerScope, headerDensity, onToolsLockCrossed = { haptics.tick() }) { activeListAtTop.value() }
    }
    var revealSendingId by remember(connectorId, homeBackend) { mutableStateOf<String?>(null) }
    var returningToList by remember { mutableStateOf(false) }
    LaunchedEffect(returningToList, selectedId) {
        if (returningToList) {
            if (selectedId == null) delay(LIST_RETURN_GUARD_MS)
            returningToList = false
        }
    }
    val closeThread = {
        returningToList = true
        restoreId = null
        returnedId = selectedId
        listScrollStore.clearPreOpenSnapshot(connectorId to homeBackend)
        revealSendingId = threads.firstOrNull { it.id == selectedId && !it.archived }?.let { thread ->
            val items = vm.queuedInstructions.value[thread.id].orEmpty()
            thread.id.takeIf {
                latestSendFailure(items) != null ||
                    latestInlineSendAt(items, thread.backend,
                        vm.liveStatuses.value[thread.id] ?: thread.status, System.currentTimeMillis()) != null
            }
        }
        vm.closeTask(); vm.clearLastViewedThreadId(); selectedId = null
    }
    // Swipe a conversation left: pin, rename, archive (done on the desktop too).
    var swipeOpenKey by remember { mutableStateOf<String?>(null) }
    var renameThread by remember { mutableStateOf<ThreadSummary?>(null) }
    var pinPicker by remember { mutableStateOf(false) }
    var avatarThread by remember { mutableStateOf<ThreadSummary?>(null) }
    var showWorkbench by rememberSaveable { mutableStateOf(false) }
    var workbenchInDetail by remember(showWorkbench, connectorId, claudeConsent.enabled) { mutableStateOf(false) }
    var workbenchSearching by remember(showWorkbench, connectorId, claudeConsent.enabled) { mutableStateOf(false) }
    var workbenchRefreshing by remember(showWorkbench, connectorId, claudeConsent.enabled) { mutableStateOf(false) }
    var workbenchOverlay by remember(showWorkbench, connectorId, claudeConsent.enabled) { mutableStateOf(WorkbenchOverlay.None) }
    var listAction by remember(showWorkbench, connectorId, claudeConsent.enabled) { mutableStateOf<WorkbenchListAction?>(null) }
    val workbenchList = selectedId == null && showWorkbench && !workbenchInDetail
    val canOpenWorkbenchCreation = workbenchList && !workbenchSearching && workbenchOverlay == WorkbenchOverlay.None
    var showWorkbenchCreation by rememberSaveable(canOpenWorkbenchCreation, connectorId, claudeConsent.enabled) { mutableStateOf(false) }
    LaunchedEffect(openRequest) {
        val id = openRequest ?: return@LaunchedEffect
        OpenThreadRequests.pending.value = null
        showTokenDashboard = false
        usageBackend = null
        fetchedFiles = false
        accountSheet = false
        agentSettings = false
        devices = false
        password = false
        create = false
        showWorkbenchCreation = false
        renameThread = null
        pinPicker = false
        avatarThread = null
        showWorkbench = false
        workbenchInDetail = false
        vm.closeComputerFileView()
        vm.dismissComputerFile()
        if (selectedId != null && selectedId != id) vm.closeTask()
        selectedId = null
        restoreId = id
    }
    val editorPage = showWorkbench && workbenchOverlay == WorkbenchOverlay.Page
    val dismissWorkbenchSheet = { listAction = WorkbenchListAction.DismissMenu }
    val destinations = agentTabs + WORKBENCH_TAB
    val selectedTab = if (showWorkbench) WORKBENCH_TAB else homeBackend
    var searchingChats by remember(selectedTab, connectorId, account?.khQuantSubject, claudeConsent.enabled) { mutableStateOf(false) }
    val openChatSearch: () -> Unit = {
        if (homeBackend == "claude" && !claudeConsent.enabled) claudeNotice = true
        else { swipeOpenKey = null; searchingChats = true }
    }
    if (searchingChats && !showWorkbench) {
        ConversationSearch(vm, homeBackend, skyTarget, threads, visible = selectedId == null,
            dismiss = { searchingChats = false }) { thread ->
            listScrollStore.captureBeforeOpen(connectorId to homeBackend)
            selectedId = thread.id
            vm.saveLastViewedThreadId(thread.id)
            vm.open(thread.id)
        }
    }
    val chooseTab: (String) -> Unit = { tab ->
        showWorkbench = tab == WORKBENCH_TAB
        if (!showWorkbench) {
            workbenchInDetail = false
            homeBackend = tab
            vm.saveHomeBackend(tab)
        }
    }
    LaunchedEffect(selectedId) { if (selectedId != null) { showWorkbench = false; workbenchInDetail = false } }
    usageBackend?.let { backend ->
        AgentUsageDialog(
            vm = vm,
            backend = backend,
            connectorId = connectorId,
            unit = tokenDisplayUnit,
            openFullDashboard = { usageBackend = null; tokenDashboardReturnAccount = false; showTokenDashboard = true },
        ) { usageBackend = null }
    }
    if (showTokenDashboard) TokenDashboardScreen(vm, connectorId) { showTokenDashboard = false; if (tokenDashboardReturnAccount) accountSheet = true }
    val openUsage: () -> Unit = {
        if (homeBackend == "claude" && !claudeConsent.enabled) claudeNotice = true else usageBackend = homeBackend
    }
    // Multi-select in the chat list: tick several sessions, then archive them together.
    var selecting by remember { mutableStateOf(false) }
    var selectedIds by remember { mutableStateOf(emptySet<String>()) }
    // The archived sessions of the open tab, listed at the end, to bring one back.
    var showArchived by remember { mutableStateOf(false) }
    LaunchedEffect(selectedTab) { selecting = false; selectedIds = emptySet(); showArchived = false }
    BackHandler(enabled = selecting) { selecting = false; selectedIds = emptySet() }
    val homeContext = LocalContext.current
    val swipeActionsFor: (ThreadSummary) -> List<SwipeAction> = { thread ->
        val tabForThread = backendTab(thread.backend)
        listOfNotNull(
            if (thread.archived) null else SwipeAction(if (thread.pinned) "取消置顶" else "置顶", Icons.Default.PushPin, Color(0xFF8A8F98)) {
                haptics.tick()
                vm.forgetCustomThreadOrderForThread(connectorId, tabForThread, thread.id)
                vm.pin(thread.id, !thread.pinned)
                Toast.makeText(homeContext, if (thread.pinned) "正在电脑端取消置顶…" else "正在电脑端置顶…", Toast.LENGTH_SHORT).show()
            },
            SwipeAction("重命名", Icons.Default.Edit, Color(0xFF3D7BF7)) { haptics.tick(); renameThread = thread },
            SwipeAction(if (thread.archived) "取消归档" else "归档", Icons.Default.Archive, Color(0xFFE0663A)) {
                haptics.tick(); vm.archiveThreads(listOf(thread), !thread.archived)
            },
        )
    }
    val swipeRow: @Composable (String, ThreadSummary, @Composable () -> Unit) -> Unit = { key, thread, row ->
        SwipeActionRow(key, swipeOpenKey, { swipeOpenKey = it }, enabled = !selecting, actions = swipeActionsFor(thread), content = row)
    }
    val agentNavigation: @Composable () -> Unit = {
        BackendTabs(selectedTab, destinations, agentStates, tabThreads, liveStatuses, failedThreadIds,
            settings = { agentSettingsReturnAccount = false; agentSettings = true }, choose = chooseTab)
    }
    val listPane: @Composable () -> Unit = { Scaffold(modifier = if (showWorkbench) Modifier else Modifier.trackHomeHeader(header), containerColor = if (ChatLayout) SurfaceBase else Paper, bottomBar = {
        if (showWorkbench && (workbenchInDetail || workbenchSearching || editorPage || WindowInsets.ime.getBottom(LocalDensity.current) > 0)) {
            // Give the detail conversation / keyboard the full available height.
        } else if (!showWorkbench && (ChatLayout || CodexLayout) && selecting) {
            val chosen = allThreads.filter { it.id in selectedIds }
            val bringBack = chosen.isNotEmpty() && chosen.all { it.archived }
            ChatSelectionBar(chosen.size, if (bringBack) "取消归档" else "归档",
                cancel = { selecting = false; selectedIds = emptySet() }) {
                vm.archiveThreads(chosen.filter { it.archived == bringBack }, !bringBack)
                selecting = false; selectedIds = emptySet()
            }
        } else if (ChatLayout) WorkbenchChromeGuard(workbenchOverlay, dismissWorkbenchSheet) {
            ChatBottomTabs(selectedTab, destinations, agentStates, tabThreads, liveStatuses, failedThreadIds, mutedThreadIds, chooseTab) { accountSheet = true }
        }

    }, topBar = {
        if (showWorkbench) {
            WorkbenchChromeGuard(workbenchOverlay, dismissWorkbenchSheet) {
                Column(Modifier.fillMaxWidth().background(if (ChatLayout) Paper else SurfaceBase).statusBarsPadding()) {
                    if (!workbenchInDetail && !workbenchSearching && !editorPage) {
                        if (ChatLayout) {
                            Box(Modifier.fillMaxWidth().height(48.dp), contentAlignment = Alignment.Center) {
                                Box(Modifier.align(Alignment.CenterStart)) { skyEntry(SkyEntryStyle.Chat) }
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Image(painterResource(R.drawable.khlink_logo), null, Modifier.size(24.dp))
                                    Spacer(Modifier.width(5.dp))
                                    KhLinkWordmark(18.sp)
                                }
                                Row(Modifier.align(Alignment.CenterEnd)) {
                                    IconButton({ listAction = WorkbenchListAction.Search }) { Icon(Icons.Default.Search, "搜索会话", tint = Ink) }
                                    IconButton({ showWorkbenchCreation = true }) { Icon(Icons.Outlined.AddCircleOutline, "新建", tint = Ink) }
                                }
                            }
                        } else {
                            HomeTitleBar(
                                status = status,
                                connection = connection,
                                refreshing = workbenchRefreshing,
                                refresh = {
                                    if (!workbenchRefreshing) {
                                        workbenchRefreshing = true
                                        listAction = WorkbenchListAction.Refresh
                                    }
                                },
                                actions = {
                                    if (!CodexLayout) {
                                        skyEntry(SkyEntryStyle.Compact)
                                        IconButton({ listAction = WorkbenchListAction.Search }, Modifier.size(38.dp)) { Icon(Icons.Default.Search, "搜索会话", Modifier.size(20.dp), tint = Ink) }
                                    }
                                    IconButton({ showWorkbenchCreation = true }, Modifier.size(38.dp)) { Icon(Icons.Default.Add, "新建", Modifier.size(22.dp), tint = Ink) }
                                },
                                avatar = { UserAvatar(account?.displayName ?: "KH", account?.avatarUrl, 30) },
                            ) { accountSheet = true }
                            agentNavigation()
                            HorizontalDivider(color = Divider.copy(alpha = 0.6f), thickness = 0.5.dp)
                        }
                    }
                }
            }
            return@Scaffold
        }
        Column(Modifier.background(if (ChatLayout) Paper else SurfaceBase).statusBarsPadding().draggable(
        state = rememberDraggableState { header.drag(it) },
        orientation = Orientation.Vertical,
        onDragStopped = { header.release(it) },
    )) {
        if (ChatLayout) {
            // A centered title with the waiting count, and "(未连接)" while the
            // computer is away, as a chat app shows its own connection state.
            // The title folds away while the list scrolls up, as on the other themes (2026-11-01).
            Column(Modifier.fillMaxWidth().background(Paper)) {
                FoldAway(header, "chat-title") {
                    var homeMenu by remember { mutableStateOf(false) }
                    // A clean title bar, as WeChat has: quota and the computer's load
                    // stay hidden until the title is tapped (tap again to hide).
                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 4.dp)
                        .clickable(interactionSource = null, indication = null) { haptics.tick(); header.toggleTools() }
                        .semantics { contentDescription = if (header.tools.fraction >= 0.5f) "收起额度和电脑负载" else "显示额度和电脑负载" },
                        verticalAlignment = Alignment.CenterVertically) {
                        val attention = attentionCount(threads, liveStatuses, homeBackend, failedThreadIds, mutedThreadIds)
                        val suffix = when (connection) {
                            ConnectionState.Online -> if (attention > 0) "($attention)" else ""
                            ConnectionState.Connecting -> "(连接中…)"
                            ConnectionState.Offline -> "(未连接)"
                        }
                        // Keep the title centered even when pinned conversations need a sort control.
                        Row(Modifier.width(96.dp), verticalAlignment = Alignment.CenterVertically) {
                            skyEntry(if (pinsToRead.isEmpty()) SkyEntryStyle.Chat else SkyEntryStyle.Compact)
                            if (pinsToRead.isNotEmpty()) {
                                IconButton(
                                    onClick = { haptics.tick(); completionSortEnabled = !completionSortEnabled },
                                ) {
                                    Icon(Icons.AutoMirrored.Filled.Sort,
                                        if (completionSortEnabled) "恢复置顶原顺序" else "置顶按完成时间排序",
                                        Modifier.size(20.dp), tint = if (completionSortEnabled) Accent else Muted)
                                }
                            }
                        }
                        Text(homeTabLabel(homeBackend, 3) + suffix, Modifier.weight(1f), textAlign = TextAlign.Center, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            color = Ink, fontSize = 17.sp, fontWeight = FontWeight.Medium)
                        Row {
                            // No refresh button, as WeChat has none: the list updates live.
                            IconButton(openChatSearch, Modifier.size(38.dp)) { Icon(Icons.Default.Search, "搜索对话", tint = Ink) }
                            IconButton({ create = true }, Modifier.size(38.dp)) { Icon(Icons.Outlined.AddCircleOutline, "新任务", tint = Ink) }
                            Box {
                                IconButton({ homeMenu = true }, Modifier.size(38.dp)) { Icon(Icons.Default.MoreHoriz, "列表更多", tint = Ink) }
                                DropdownMenu(homeMenu, { homeMenu = false }) {
                                    DropdownMenuItem({ Text("全机 Token 总览") }, { homeMenu = false; tokenDashboardReturnAccount = false; showTokenDashboard = true },
                                        leadingIcon = { Icon(Icons.Default.BarChart, null) })
                                    DropdownMenuItem({ Text("对话 Token 用量") }, { homeMenu = false; openUsage() },
                                        leadingIcon = { Icon(Icons.Default.PieChart, null) })
                                }
                            }
                        }
                    }
                }
                ToolsDrawerContainer(header) {
                    ChatStatsCard(vm, computers, connectorId, homeBackend, agentTabs, connection, showPcLoad, capabilities, claudeConsent.enabled)
                }
                ComputerLockedBar(vm, connectorId)
            }
            return@Scaffold
        }
        // Primary header (title + tabs) folds away while scrolling up. Utility tools
        // (computer switcher, hardware load, remaining quota) stay hidden even at the
        // top of the list and only reveal on a fresh pull down while already at top.
        Column(Modifier.fillMaxWidth().background(SurfaceBase)) {
            FoldIn(header, "folded-bar") {
                FoldedHomeBar(
                    agent = homeBackend,
                    count = tabThreads.count { backendTab(it.backend) == homeBackend },
                    computer = if (multiPc) computers.firstOrNull { it.id == connectorId }?.let(::computerLabel) else null,
                    connection = connection,
                    expand = header::expandTitle,
                    skydive = { if (!CodexLayout) skyEntry(SkyEntryStyle.Compact) },
                ) { create = true }
            }
            FoldAway(header, "title") {
                val toastContext = LocalContext.current
                HomeTitleBar(
                    status = status,
                    connection = connection,
                    refreshing = refreshing,
                    refresh = {
                        if (!refreshing) {
                            refreshing = true
                            refreshScope.launch {
                                // A manual tap is the user's explicit "find it for
                                // me" signal — page through full thread history so
                                // an old pinned thread that a light refresh cannot
                                // reach has a way to surface.
                                vm.refresh(full = true).join()
                                delay(350)
                                refreshing = false
                            }
                        }
                    },
                    actions = {
                        if (!CodexLayout) skyEntry(SkyEntryStyle.Compact)
                        if (!CodexLayout) IconButton(openChatSearch, Modifier.size(38.dp)) {
                            Icon(Icons.Default.Search, "搜索对话", Modifier.size(20.dp), tint = Ink)
                        }
                        IconButton(openUsage, Modifier.size(38.dp)) { Icon(Icons.Default.PieChart, "对话 Token 用量", Modifier.size(20.dp), tint = Ink) }
                        IconButton({ create = true }, Modifier.size(38.dp)) { Icon(Icons.Default.Add, "新任务", Modifier.size(22.dp), tint = Ink) }
                    },
                    pinnedSortActive = if (CodexLayout && pinsToRead.isNotEmpty()) completionSortEnabled else null,
                    onTogglePinnedSort = {
                        haptics.tick()
                        val next = !completionSortEnabled
                        completionSortEnabled = next
                        android.widget.Toast.makeText(
                            toastContext,
                            if (next) "置顶已按完成时间排序" else "已恢复置顶原顺序",
                            android.widget.Toast.LENGTH_SHORT,
                        ).show()
                    },
                    avatar = { UserAvatar(account?.displayName ?: "KH", account?.avatarUrl, 30) },
                ) { accountSheet = true }
            }
            FoldAway(header, "tabs") {
                agentNavigation()
            }
            UploadIssueBar(vm)
            ComputerLockedBar(vm, connectorId)
            ToolsDrawerContainer(header) {
                Column(Modifier.fillMaxWidth()) {
                    if (multiPc) PcSwitcher(vm, computers, connectorId, homeBackend, agentTabs)
                    if (showPcLoad) PcLoadBar(vm, connection)
                    if (!notInstalled(homeBackend)) {
                        when {
                            homeBackend == "codex" -> CodexQuotaStrip(capabilities)
                            homeBackend == "claude" && claudeConsent.enabled -> ClaudeQuotaStrip(vm)
                            homeBackend == "dsh" -> DshQuotaStrip(vm)
                            homeBackend == "antigravity" -> AntigravityQuotaStrip(vm)
                        }
                    }
                }
            }
            HorizontalDivider(color = Divider.copy(alpha = 0.6f), thickness = 0.5.dp)
        }
        if (connection == ConnectionState.Online && noticePc != null && isFreshConnectorPresence(connectorSeenAt.value[noticePc] ?: 0L)) {
            val platform = computerSystems[noticePc]?.platform
            compatibility[noticePc]?.updateReason(platform)?.let { reason ->
                key(noticePc, reason) { ComputerUpdateNotice(computers.find { it.id == noticePc }?.name, reason, platform) }
            }
        }
    } }) { pad ->
        if (showWorkbench) {
            Box(Modifier.fillMaxSize().padding(pad).consumeWindowInsets(pad).imePadding()) {
                key(connectorId, claudeConsent.enabled) {
                    MobileWorkbenchScreen(
                        vm = vm,
                        computer = connectorId ?: computers.singleOrNull()?.id,
                        selfName = account?.displayName ?: "我",
                        selfAvatarUrl = account?.avatarUrl,
                        onDetailChange = { workbenchInDetail = it },
                        onListSearchChange = { workbenchSearching = it },
                        onRefreshingChange = { workbenchRefreshing = it },
                        onOverlayChange = { workbenchOverlay = it },
                        listAction = listAction,
                        onListActionConsumed = { if (listAction == it) listAction = null },
                    ) {
                        workbenchInDetail = false
                        showWorkbench = false
                    }
                }
            }
            // The page ends above the system navigation bar. A floating sheet dims that strip
            // as well; one that stands on the bottom edge goes on into it.
            val strip = if (CodexLayout || workbenchOverlay != WorkbenchOverlay.Sheet) workbenchScrim(workbenchOverlay) else SurfaceBase
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
                Box(Modifier.fillMaxWidth().height(pad.calculateBottomPadding()).background(strip))
            }
            return@Scaffold
        }
        // Do not depend on the server response order. The connector persists
        // the exact Desktop sidebar ordinal as pinOrder; render that order
        // explicitly so a pin removal/addition cannot reshuffle the section.
        // Archived sessions (e.g. archived in the desktop app) leave the list.
        // Swiping left/right on the list moves between tabs, like tapping them.
        val tabOrder = destinations
        fun switchTab(step: Int) {
            val next = nextHomeAgent(homeBackend, step, tabOrder, agentStates) ?: return
            haptics.tick(); chooseTab(next)
        }
        Box(Modifier.fillMaxSize().padding(pad).nestedScroll(header.connection).pointerInput(homeBackend, agentTabs, agentStates) {
            var dragged = 0f
            detectHorizontalDragGestures(
                onDragStart = { dragged = 0f },
                onHorizontalDrag = { _, amount -> dragged += amount },
                onDragEnd = { if (dragged < -140f) switchTab(1) else if (dragged > 140f) switchTab(-1) },
            )
        }) {
        AnimatedContent(
            targetState = homeBackend,
            transitionSpec = {
                val forward = tabOrder.indexOf(targetState) > tabOrder.indexOf(initialState)
                (slideInHorizontally(KhMotion.offsetSpring) { if (forward) it / 5 else -it / 5 } + fadeIn(tween(200))) togetherWith
                    (slideOutHorizontally(KhMotion.offsetSpring) { if (forward) -it / 5 else it / 5 } + fadeOut(tween(140)))
            },
            label = "home-tab",
        ) { tab ->
        if (tab == "claude" && !claudeConsent.enabled) {
            ClaudeDisabledPanel { claudeNotice = true }
            return@AnimatedContent
        }
        val scoped = threads.filter { !it.archived && backendTab(it.backend) == tab }
        // Recent highlights stay available without changing Codex's or
        // Claude's Desktop pinned membership or ordering when a chat starts or finishes.
        val sendingAt = remember(scoped, outgoingByThread, liveStatuses, homeQueueClock) {
            buildMap {
                for (thread in scoped) {
                    val items = outgoingByThread[thread.id] ?: continue
                    latestInlineSendAt(items, thread.backend, liveStatuses[thread.id] ?: thread.status, homeQueueClock)
                        ?.let { put(thread.id, it) }
                }
            }
        }
        val failedAt = remember(scoped, failedSendByThread) {
            buildMap {
                for (thread in scoped) {
                    failedSendByThread[thread.id]?.let { put(thread.id, it.at) }
                }
            }
        }
        val recentHighlights = recentThreadHighlights(scoped, sendingAt = sendingAt, failedAt = failedAt, mutedIds = mutedThreadIds) { thread -> liveStatuses[thread.id] ?: thread.status }
        // DSH can have many unopened finished sessions; keep failed sends and live work
        // at the top of Recent so they are never buried. The other tabs keep their
        // established failure/attention-first order.
        val recentRows = if (tab == "dsh") {
            recentHighlights.sortedByDescending { thread ->
                when {
                    thread.id in failedAt -> 3
                    thread.id in sendingAt -> 2
                    isRunningThreadStatus(liveStatuses[thread.id] ?: thread.status) -> 1
                    else -> 0
                }
            }
        } else recentHighlights
        val recentIds = recentHighlights.mapTo(HashSet()) { it.id }
        val attentionIds = attentionThreadIds(recentHighlights, failedAt.keys, statusOf = { thread -> liveStatuses[thread.id] ?: thread.status }, mutedIds = mutedThreadIds)
        val customOrder = customThreadOrders[customThreadOrderKey(connectorId, tab)]
        val freshFailedIds = if (customOrder == null) emptySet()
        else failedAt.filterValues { it > customOrder.updatedAt }.keys
        val freshActivityIds = freshActivityThreadIds(scoped, customOrder, sendingAt, failedAt)
        val dragController = rememberThreadListDragController(haptics)
        fun applyLiveOrder(sectionId: String, items: List<ThreadSummary>): List<ThreadSummary> {
            val liveIds = dragController.liveSectionOrder?.takeIf { it.first == sectionId }?.second ?: return items
            val byId = items.associateBy { it.id }
            val orderedLive = liveIds.mapNotNull(byId::get)
            val liveSet = orderedLive.mapTo(HashSet()) { it.id }
            return orderedLive + items.filterNot { it.id in liveSet }
        }
        val persistedRecentRows = applyCustomThreadOrder(recentRows, customOrder, freshActivityIds)
        val displayedRecentRows = applyLiveOrder("recent", persistedRecentRows)
        val defaultPinned = homePinnedThreads(scoped, recentIds, tab)
        val basePinned = if (completionSortEnabled) sortPinsByCompletion(defaultPinned, knownCompletions) else defaultPinned
        val persistedPinned = if (completionSortEnabled) basePinned else applyCustomThreadOrder(basePinned, customOrder, freshFailedIds)
        val displayedPinned = applyLiveOrder("pinned", persistedPinned)
        val baseRecentChats = scoped.filterNot { it.pinned }
        val persistedRecentChats = applyCustomThreadOrder(baseRecentChats, customOrder, freshActivityIds)
        val displayedRecentChats = applyLiveOrder("chats", persistedRecentChats)
        val archivedHere = threads.filter { it.archived && backendTab(it.backend) == tab }.sortedWith(newestMinuteFirst(::threadActivityTime))
        val listState = remember(connectorId, tab) { listScrollStore.stateFor(connectorId to tab) }
        if (tab == homeBackend && selectedId == null && !accountSheet && !devices && !create) {
            val previewRows by rememberUpdatedState(remember(threads, tab, connectorId) {
                threads.filter { backendTab(it.backend) == tab }.associate { it.id to it.historyPreviewKey(connectorId) }
            })
            LaunchedEffect(listState, connectorId, lifecycleOwner) {
                lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                    snapshotFlow {
                        if (listState.isScrollInProgress || dragController.isDragging) emptyList()
                        else visibleHistoryPreviews(listState.layoutInfo.visibleItemsInfo.map { it.key }, previewRows)
                    }.collectLatest { keys ->
                        if (keys.isNotEmpty()) {
                            delay(120)
                            vm.preloadHistoryPreviews(keys)
                        }
                    }
                }
            }
        }
        val flatChats = ChatLayout || CodexLayout
        // A list left at its top comes back at its top. The saved place still
        // names the row that led it then: after a conversation, the search or
        // another tab, newer rows landed above the screen, and a theme with
        // another order opened in the middle of the list.
        remember(listState, flatChats) {
            androidx.compose.runtime.snapshots.Snapshot.withoutReadObservation {
                if (listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset == 0) listState.requestScrollToItem(0)
            }
        }
        if (revealSendingId != null && selectedId == null && tab == homeBackend) {
            val recentIndex = (if (flatChats) recentHighlights else displayedRecentRows).indexOfFirst { it.id == revealSendingId }
            val headerCount = (if (agentStates[tab] == HomeAgentState.Closed) 1 else 0) + when {
                flatChats && !ChatLayout && completionSortEnabled && scoped.any { it.pinned } ->
                    1 + if (scoped.any { it.pinned && it.id !in knownCompletions }) 1 else 0
                flatChats -> 0
                archivedHere.isEmpty() -> 1 // Recent section heading.
                else -> 2 + if (showArchived) archivedHere.size else 0
            }
            LaunchedEffect(listState, revealSendingId, recentIndex, headerCount) {
                if (recentIndex >= 0) listState.requestScrollToItem(headerCount + recentIndex)
                revealSendingId = null
            }
        }
        if (flatChats) {
            // One flat list, as a chat app has: what is going on now first
            // (running, waiting for you, just finished and unseen), then the
            // pinned chats (gray rows) and the rest, each by latest activity.
            // Manual drag-reordering is applied per band so active/completed/
            // recent highlights can never be buried below older dragged rows.
            val flatBands = buildFlatOrderedBands(
                threads = scoped,
                highlights = recentHighlights,
                custom = customOrder,
                completionSortEnabled = completionSortEnabled,
                knownCompletions = knownCompletions,
                freshFailedIds = freshFailedIds,
                freshActivityIds = freshActivityIds,
            )
            val displayedFlatTop = applyLiveOrder("flat-top", flatBands.top)
            val displayedFlatPinned = applyLiveOrder("flat-pinned", flatBands.pinned)
            val displayedFlatUnpinned = applyLiveOrder("flat-chats", flatBands.unpinned)
            val ordered = displayedFlatTop + displayedFlatPinned + displayedFlatUnpinned
            val flatTopById = remember(displayedFlatTop) { displayedFlatTop.associateBy { it.id } }
            val flatPinnedById = remember(displayedFlatPinned) { displayedFlatPinned.associateBy { it.id } }
            val flatUnpinnedById = remember(displayedFlatUnpinned) { displayedFlatUnpinned.associateBy { it.id } }
            val archivedById = remember(archivedHere) { archivedHere.associateBy { it.id } }
            val resolveFlatItem: (Any) -> DragItemDescriptor? = { key ->
                val raw = key as? String
                when {
                    raw == null -> null
                    raw.startsWith("archived-") -> archivedById[raw.removePrefix("archived-")]?.let { DragItemDescriptor(key, it, null) }
                    raw in flatTopById -> flatTopById[raw]?.let { DragItemDescriptor(key, it, "flat-top") }
                    raw in flatPinnedById -> flatPinnedById[raw]?.let { DragItemDescriptor(key, it, "flat-pinned") }
                    raw in flatUnpinnedById -> flatUnpinnedById[raw]?.let { DragItemDescriptor(key, it, "flat-chats") }
                    else -> null
                }
            }
            ThreadListDragAutoScroll(dragController, listState, resolveFlatItem)
            // A chat moving to the top of a list shown from its top stays in
            // view: the list otherwise keeps its old first row in place and
            // the new one lands just above the screen. Read during this
            // composition, the position is still the one before the change.
            val firstId = ordered.firstOrNull()?.id
            val shownFirst = remember(tab) { arrayOf(firstId) }
            if (!dragController.isDragging && firstId != shownFirst[0]) {
                shownFirst[0] = firstId
                val atTop = androidx.compose.runtime.snapshots.Snapshot.withoutReadObservation {
                    listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset == 0
                }
                if (atTop) listState.requestScrollToItem(0)
            }
            // No stretch at the ends: pulled past the top it only showed the
            // blank page behind the list.
            androidx.compose.runtime.CompositionLocalProvider(androidx.compose.foundation.LocalOverscrollFactory provides null) {
            Column(Modifier.fillMaxSize()) {
            // Outside the list: as its first item, usually empty (zero height),
            // a pull at the top flipped the first visible item every frame and
            // every row's placement animation chased it, sliding the list down.
            Box(Modifier.padding(horizontal = 12.dp)) { BackgroundRunNote() }
            Box(Modifier.weight(1f)) {
            LazyColumn(
                Modifier
                    .fillMaxSize()
                    .twoStageThreadListGesture(
                        enabled = !selecting,
                        listState = listState,
                        controller = dragController,
                        haptics = haptics,
                        resolveItem = resolveFlatItem,
                        sectionIds = { section ->
                            when (section) {
                                "flat-top" -> displayedFlatTop.map { it.id }
                                "flat-pinned" -> displayedFlatPinned.map { it.id }
                                "flat-chats" -> displayedFlatUnpinned.map { it.id }
                                else -> emptyList()
                            }
                        },
                        onCommitOrder = { section, ids ->
                            val beforePinnedIds = flatBands.pinned.map { it.id }
                            if (section == "flat-pinned") completionSortEnabled = false
                            val allPinnedIds = scoped.filter { it.pinned }.mapTo(HashSet()) { it.id }
                            val merged = buildCommittedCustomOrderIds(
                                tab = tab,
                                draggedSection = section,
                                pinnedSection = "flat-pinned",
                                topIds = if (section == "flat-top") ids else displayedFlatTop.map { it.id },
                                pinnedIds = if (section == "flat-pinned") ids else displayedFlatPinned.map { it.id },
                                unpinnedIds = if (section == "flat-chats") ids else displayedFlatUnpinned.map { it.id },
                                allPinnedIds = allPinnedIds,
                            )
                            if (merged.isNotEmpty()) vm.saveCustomThreadOrder(connectorId, tab, merged)
                            else if (section != "flat-pinned" && tab in DESKTOP_MIRRORED_PIN_TABS) vm.forgetCustomThreadOrderForThreads(connectorId, tab, allPinnedIds)
                            if (section == "flat-pinned" && tab in setOf("codex", "claude", "antigravity", "hermes", "dsh")) {
                                val move = computePinReorderMove(beforePinnedIds, ids, dragController.lastDraggedThreadId)
                                if (move != null) {
                                    vm.reorderPinnedThreads(connectorId, tab, move)
                                    if (tab != "dsh") {
                                        Toast.makeText(homeContext, "正在同步排序到电脑端…", Toast.LENGTH_SHORT).show()
                                    }
                                }
                            }
                        },
                    ),
                state = listState,
                userScrollEnabled = dragController.heldItemKey == null,
                overscrollEffect = null,
            ) {
                if (agentStates[tab] == HomeAgentState.Closed) item { Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) { AgentClosedNote(tab, selectedSystem?.hermesLocal == true) } }
                if (scoped.isEmpty() && notInstalled(tab)) item { AgentNotInstalledState(tab) }
                else if (scoped.isEmpty() && tab == "pi") item { PiEmptyState(connection, vm::startPiWeb) }
                else if (scoped.isEmpty() && tab == "claude") item { ClaudeEmptyState(connection) { create = true } }
                else if (scoped.isEmpty() && tab == "dsh") item { DshEmptyState(connection) }
                else if (scoped.isEmpty()) item { EmptyState(connection) }
                val toggleSelected: (ThreadSummary) -> Unit = { thread ->
                    haptics.tick(); selectedIds = if (thread.id in selectedIds) selectedIds - thread.id else selectedIds + thread.id
                }
                val chatRow: @Composable (ThreadSummary) -> Unit = { thread ->
                    SelectableChatRow(selecting, thread.id in selectedIds, dim = thread.archived, toggle = { toggleSelected(thread) }) {
                        // Only the pinned block is gray; a pin that leads the list with what is
                        // going on would stripe the top rows.
                        val open: () -> Unit = {
                            if (selecting) toggleSelected(thread)
                            else { listScrollStore.captureBeforeOpen(connectorId to tab); selectedId = thread.id; vm.saveLastViewedThreadId(thread.id); vm.open(thread.id) }
                        }
                        swipeRow("flat-${thread.id}", thread) {
                            val isMuted = thread.id in mutedThreadIds
                            if (CodexLayout) ThreadRow(thread, liveStatuses[thread.id] ?: thread.status, sending = thread.id in sendingAt, sendFailure = failedSendByThread[thread.id], muted = isMuted, shared = false, onLongPress = null, open = open)
                            else ChatThreadRow(thread, liveStatuses[thread.id] ?: thread.status, onLongPress = null, gray = thread.pinned && thread.id !in recentIds, sending = thread.id in sendingAt, sendFailure = failedSendByThread[thread.id], muted = isMuted, open = open)
                        }
                    }
                }
                if (!ChatLayout && completionSortEnabled && scoped.any { it.pinned }) item(key = "pinned-sort-header") {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.AutoMirrored.Filled.Sort, null, Modifier.size(13.dp), tint = Accent)
                        Spacer(Modifier.width(5.dp))
                        Text("置顶已按完成时间排序", color = Accent, fontSize = 11.5.sp, fontWeight = FontWeight.Medium)
                        Spacer(Modifier.weight(1f))
                        PinnedSortButton(active = true, describePins = false) { haptics.tick(); completionSortEnabled = false }
                    }
                }
                if (!ChatLayout && completionSortEnabled && scoped.any { it.pinned && it.id !in knownCompletions }) item(key = "pinned-sort-hint") { PinnedSortHint() }
                items(ordered, key = { it.id }) { thread ->
                    val draggingSelf = dragController.isItemActivelyDragging(thread.id) || dragController.isItemSettling(thread.id)
                    Box(
                        Modifier
                            .draggableThreadRowEffect(thread.id, dragController, Accent, Ink)
                            .animateItem(
                                fadeInSpec = tween(180),
                                placementSpec = if (draggingSelf) null else KhMotion.offsetSpring,
                                fadeOutSpec = tween(120),
                            )
                            .sharedThreadCard(thread.id),
                    ) { chatRow(thread) }
                }
                if (archivedHere.isNotEmpty()) {
                    item(key = "archived-header") {
                        ArchivedThreadsHeader(archivedHere.size, showArchived) { haptics.tick(); showArchived = !showArchived }
                    }
                    if (showArchived) items(archivedHere, key = { "archived-${it.id}" }) { thread ->
                        Box(Modifier.animateItem(fadeInSpec = tween(180), placementSpec = KhMotion.offsetSpring, fadeOutSpec = tween(120))) { chatRow(thread) }
                    }
                }
            }
            if (tab == homeBackend && !selecting) NewActivityAbove(listState, attentionIds, returnedId, revealSendingId != null, Accent)
            }
            }
            }
            return@AnimatedContent
        }
        val recentById = remember(displayedRecentRows) { displayedRecentRows.associateBy { it.id } }
        val pinnedById = remember(displayedPinned) { displayedPinned.associateBy { it.id } }
        val chatsById = remember(displayedRecentChats) { displayedRecentChats.associateBy { it.id } }
        val archivedGroupedById = remember(archivedHere) { archivedHere.associateBy { it.id } }
        val resolveGroupedItem: (Any) -> DragItemDescriptor? = { key ->
            val raw = key as? String
            when {
                raw == null -> null
                raw.startsWith("archived-") -> archivedGroupedById[raw.removePrefix("archived-")]?.let { DragItemDescriptor(key, it, null) }
                raw.startsWith("recent-") -> recentById[raw.removePrefix("recent-")]?.let { DragItemDescriptor(key, it, "recent") }
                raw in pinnedById -> pinnedById[raw]?.let { DragItemDescriptor(key, it, "pinned") }
                raw in chatsById -> chatsById[raw]?.let { DragItemDescriptor(key, it, "chats") }
                else -> null
            }
        }
        ThreadListDragAutoScroll(dragController, listState, resolveGroupedItem)
        // The background note sits outside the list: as a usually empty first
        // item it made the rows slide when pulled at the top (see the chat layout).
        Column(Modifier.fillMaxSize()) {
        Box(Modifier.padding(start = 12.dp, end = 12.dp, top = 6.dp)) { BackgroundRunNote() }
        // Each section is one rounded group of slim rows (2026-11-01: denser
        // than a card per session, so about twice as many fit on a screen).
        Box(Modifier.weight(1f)) {
        LazyColumn(
            Modifier
                .fillMaxSize()
                .twoStageThreadListGesture(
                    enabled = !selecting,
                    listState = listState,
                    controller = dragController,
                    haptics = haptics,
                    resolveItem = resolveGroupedItem,
                    sectionIds = { section ->
                        when (section) {
                            "recent" -> displayedRecentRows.map { it.id }
                            "pinned" -> displayedPinned.map { it.id }
                            "chats" -> displayedRecentChats.map { it.id }
                            else -> emptyList()
                        }
                    },
                    onCommitOrder = { section, ids ->
                        val beforePinnedIds = persistedPinned.map { it.id }
                        if (section == "pinned") completionSortEnabled = false
                        val allPinnedIds = scoped.filter { it.pinned }.mapTo(HashSet()) { it.id }
                        val merged = buildCommittedCustomOrderIds(
                            tab = tab,
                            draggedSection = section,
                            pinnedSection = "pinned",
                            topIds = if (section == "recent") ids else displayedRecentRows.map { it.id },
                            pinnedIds = if (section == "pinned") ids else displayedPinned.map { it.id },
                            unpinnedIds = if (section == "chats") ids else displayedRecentChats.map { it.id },
                            allPinnedIds = allPinnedIds,
                        )
                        if (merged.isNotEmpty()) vm.saveCustomThreadOrder(connectorId, tab, merged)
                        else if (section != "pinned" && tab in DESKTOP_MIRRORED_PIN_TABS) vm.forgetCustomThreadOrderForThreads(connectorId, tab, allPinnedIds)
                        if (section == "pinned" && tab in setOf("codex", "claude", "antigravity", "hermes", "dsh")) {
                            val move = computePinReorderMove(beforePinnedIds, ids, dragController.lastDraggedThreadId)
                            if (move != null) {
                                vm.reorderPinnedThreads(connectorId, tab, move)
                                if (tab != "dsh") {
                                    Toast.makeText(homeContext, "正在同步排序到电脑端…", Toast.LENGTH_SHORT).show()
                                }
                            }
                        }
                    },
                ),
            state = listState,
            userScrollEnabled = dragController.heldItemKey == null,
            contentPadding = androidx.compose.foundation.layout.PaddingValues(start = 12.dp, end = 12.dp, top = 2.dp, bottom = 16.dp),
        ) {
            if (agentStates[tab] == HomeAgentState.Closed) item { AgentClosedNote(tab, selectedSystem?.hermesLocal == true) }
            if (scoped.isEmpty() && notInstalled(tab)) item { AgentNotInstalledState(tab) }
            else if (scoped.isEmpty() && tab == "pi") item { PiEmptyState(connection, vm::startPiWeb) }
            else if (scoped.isEmpty() && tab == "claude") item { ClaudeEmptyState(connection) { create = true } }
            else if (scoped.isEmpty() && tab == "dsh") item { DshEmptyState(connection) }
            else if (scoped.isEmpty()) item { EmptyState(connection) }
            val openThread: (ThreadSummary) -> Unit = { thread -> listScrollStore.captureBeforeOpen(connectorId to tab); selectedId = thread.id; vm.saveLastViewedThreadId(thread.id); vm.open(thread.id) }
            if (archivedHere.isNotEmpty()) {
                item(key = "archived-header") {
                    ArchivedThreadsHeader(archivedHere.size, showArchived) { haptics.tick(); showArchived = !showArchived }
                }
                if (showArchived) itemsIndexed(archivedHere, key = { _, thread -> "archived-${thread.id}" }) { index, thread ->
                    swipeRow("archived-${thread.id}", thread) {
                        ThreadRow(thread, liveStatuses[thread.id] ?: thread.status, groupPosition(index, archivedHere.size),
                            muted = thread.id in mutedThreadIds, onLongPress = null) { openThread(thread) }
                    }
                }
            }
            if (displayedRecentRows.isNotEmpty()) {
                item { ThreadSection("最近", Icons.Default.Schedule, displayedRecentRows.size) }
                itemsIndexed(displayedRecentRows, key = { _, thread -> "recent-${thread.id}" }) { index, thread ->
                    val itemKey = "recent-${thread.id}"
                    val draggingSelf = dragController.isItemActivelyDragging(itemKey) || dragController.isItemSettling(itemKey)
                    Box(
                        Modifier
                            .draggableThreadRowEffect(itemKey, dragController, Accent, Ink)
                            .animateItem(
                                fadeInSpec = tween(180),
                                placementSpec = if (draggingSelf) null else KhMotion.offsetSpring,
                                fadeOutSpec = tween(120),
                            ),
                    ) {
                        swipeRow(itemKey, thread) { ThreadRow(thread, liveStatuses[thread.id] ?: thread.status, groupPosition(index, displayedRecentRows.size), sending = thread.id in sendingAt, sendFailure = failedSendByThread[thread.id], muted = thread.id in mutedThreadIds, shared = tab !in DESKTOP_MIRRORED_PIN_TABS || !thread.pinned, onLongPress = null) { openThread(thread) } }
                    }
                }
            }
            if (displayedPinned.isNotEmpty()) {
                item {
                    ThreadSection("置顶", Icons.Default.PushPin, displayedPinned.size) {
                        PinnedSortButton(completionSortEnabled) { haptics.tick(); completionSortEnabled = !completionSortEnabled }
                    }
                }
                if (completionSortEnabled && displayedPinned.any { it.id !in knownCompletions }) item { PinnedSortHint() }
                itemsIndexed(displayedPinned, key = { _, thread -> thread.id }) { index, thread ->
                    val draggingSelf = dragController.isItemActivelyDragging(thread.id) || dragController.isItemSettling(thread.id)
                    Box(
                        Modifier
                            .draggableThreadRowEffect(thread.id, dragController, Accent, Ink)
                            .animateItem(
                                fadeInSpec = tween(180),
                                placementSpec = if (draggingSelf) null else KhMotion.offsetSpring,
                                fadeOutSpec = tween(120),
                            ),
                    ) {
                        swipeRow("pinned-${thread.id}", thread) { ThreadRow(thread, liveStatuses[thread.id] ?: thread.status, groupPosition(index, displayedPinned.size), sending = thread.id in sendingAt, sendFailure = failedSendByThread[thread.id], muted = thread.id in mutedThreadIds, showPin = false, onLongPress = null) { openThread(thread) } }
                    }
                }
            }
            if (displayedRecentChats.isNotEmpty()) {
                item { ThreadSection("最近对话", Icons.Default.Forum, displayedRecentChats.size) }
                itemsIndexed(displayedRecentChats, key = { _, thread -> thread.id }) { index, thread ->
                    val draggingSelf = dragController.isItemActivelyDragging(thread.id) || dragController.isItemSettling(thread.id)
                    Box(
                        Modifier
                            .draggableThreadRowEffect(thread.id, dragController, Accent, Ink)
                            .animateItem(
                                fadeInSpec = tween(180),
                                placementSpec = if (draggingSelf) null else KhMotion.offsetSpring,
                                fadeOutSpec = tween(120),
                            ),
                    ) {
                        // Already shown under "最近": that card is the one that grows into the conversation.
                        swipeRow("chats-${thread.id}", thread) { ThreadRow(thread, liveStatuses[thread.id] ?: thread.status, groupPosition(index, displayedRecentChats.size), sending = thread.id in sendingAt, sendFailure = failedSendByThread[thread.id], muted = thread.id in mutedThreadIds, shared = thread.id !in recentIds, onLongPress = null) { openThread(thread) } }
                    }
                }
            }
        }
        if (tab == homeBackend && !selecting) NewActivityAbove(listState, attentionIds.map { "recent-$it" }, returnedId, revealSendingId != null, Accent)
        }
        }
        }
        }
    } }

    // List <-> conversation. The transition is seekable so the predictive back
    // gesture can drag it: the conversation shrinks toward its card while the
    // finger moves, and springs back if the gesture is cancelled.
    val navState = remember { SeekableTransitionState(selectedId) }
    val navTransition = rememberTransition(navState, label = "list-conversation")
    LaunchedEffect(selectedId) { if (navState.targetState != selectedId || navState.currentState != selectedId) navState.animateTo(selectedId) }
    // Keep a regular callback registered across restore, enter, drag and exit.
    // During the fade selectedId is already null but the reader is still on screen.
    val backRoute = conversationBack(selectedId, restoreId, openRequest,
        leaving = navState.currentState != null || navState.targetState != null,
        returningToList = returningToList)
    BackHandler(enabled = backRoute != ConversationBack.System) {
        when (backRoute) {
            ConversationBack.Close -> closeThread()
            ConversationBack.CancelRestore -> {
                OpenThreadRequests.pending.value = null
                restoreId = null
                vm.clearLastViewedThreadId()
                returningToList = true
            }
            ConversationBack.Consume, ConversationBack.System -> Unit
        }
    }
    // Seek only a fully opened conversation. A back press while opening
    // uses the regular handler instead of racing animateTo.
    PredictiveBackHandler(enabled = selectedId != null && navState.currentState == selectedId) { progress ->
        val open = selectedId
        try {
            progress.collect { event -> navState.seekTo(event.progress * 0.92f, targetState = null) }
            if (open != null && selectedId == open) closeThread()
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            if (open != null && selectedId == open) {
                listScrollStore.restorePreOpenSnapshot(connectorId to homeBackend)
                navState.animateTo(open)
            }
            throw cancelled
        }
    }
    Row(Modifier.fillMaxSize()) {
    if (CodexLayout && !editorPage) WorkbenchChromeGuard(workbenchOverlay, dismissWorkbenchSheet) {
        CodexNavigationRail(
            home = { if (selectedId != null) closeThread(); showWorkbench = false },
            create = if (showWorkbench) null else {
                { if (selectedId != null) closeThread(); create = true }
            },
            showSearch = workbenchList || (!showWorkbench && selectedId == null && !selecting),
            searching = (workbenchSearching && workbenchList) || searchingChats,
            search = { if (showWorkbench) listAction = WorkbenchListAction.Search else openChatSearch() },
            devices = { if (selectedId != null) closeThread(); devicesReturnAccount = false; devices = true; vm.refreshDevices() },
            skydive = { skyEntry(SkyEntryStyle.Rail) },
            settings = { if (selectedId != null) closeThread(); accountSheet = true },
            avatar = { UserAvatar(account?.displayName ?: "KH", account?.avatarUrl, 28) },
        )
    }
    Box(Modifier.weight(1f).fillMaxHeight()) {
    SharedTransitionLayout {
        navTransition.AnimatedContent(
            transitionSpec = {
                when {
                    initialState == null && targetState != null ->
                        fadeIn(tween(260, delayMillis = 40)) togetherWith (fadeOut(tween(260)) + scaleOut(tween(300), targetScale = 0.94f))
                    targetState == null ->
                        (fadeIn(tween(260)) + scaleIn(tween(300), initialScale = 0.94f)) togetherWith fadeOut(tween(200))
                    else -> fadeIn(tween(220)) togetherWith fadeOut(tween(150))
                }.using(SizeTransform(clip = false))
            },
        ) { shownId ->
            androidx.compose.runtime.CompositionLocalProvider(
                LocalSharedScope provides this@SharedTransitionLayout,
                LocalNavVisibilityScope provides this,
                LocalReturnedThreadId provides returnedId,
            ) {
                if (shownId == null) listPane()
                // An open conversation stays open whichever computer is chosen
                // (its computer can change while it is open).
                else {
                    val target = consented.firstOrNull { it.id == shownId }
                    if (target == null) {
                        LaunchedEffect(shownId, threadsLoaded) {
                            if (shouldAutoCloseMissingThread(threadsLoaded, selectedId, shownId, targetFound = false)) {
                                vm.closeTask()
                                vm.clearLastViewedThreadId()
                                selectedId = null
                            }
                        }
                        listPane()
                    } else androidx.compose.runtime.CompositionLocalProvider(
                        LocalAgentBackend provides target.backend,
                        LocalAgentName provides when (target.backend) { "claude" -> "Claude"; "pi" -> "Pi"; "antigravity" -> "反重力"; "dsh" -> "DeepSeek"; "hermes" -> "Hermes"; else -> "Codex" },
                        // Kept per session: a new instance each time the thread list
                        // changed made every part of the open conversation recompose.
                        LocalToolImages provides remember(target.id) { ToolImageSource(target.id, vm) },
                        LocalSelfAvatar provides ((account?.displayName ?: "我") to account?.avatarUrl),
                        LocalChatPeer provides (target.id to target.title),
                        LocalComputerFiles provides remember(target.id, target.cwd) { ComputerFileSource(target.id, target.cwd, vm) },
                        LocalShellRunner provides remember(target.id, target.cwd, target.connectorId) { vm.shellRunner(target.id, target.cwd) },
                    ) {
                        ThreadScreen(vm, target, closeThread)
                        ComputerFileDialog(vm)
                        ComputerFileViewer(vm)
                        WebVideoDialog(vm)
                    }
                }
            }
        }
    }
    BackgroundFileCornerOverlay(
        tasks = backgroundFileTasks,
        visible = activeComputerFileView == null && activeComputerFile == null,
        inConversation = selectedId != null,
        onOpenTask = { task ->
            fetchedFiles = false
            accountSheet = false
            devices = false
            val targetId = task.threadId
            if (!targetId.isNullOrBlank()) {
                val targetThread = allThreads.firstOrNull { it.id == targetId }
                if (targetThread != null) {
                    val agent = backendTab(targetThread.backend)
                    if (agent == "claude" && !claudeConsent.enabled) {
                        homeBackend = "claude"
                        claudeNotice = true
                    } else {
                        val owner = targetThread.connectorId.takeIf { multiPc && it.isNotBlank() }
                        if (owner != null && (owner != connectorId || agentConnectorIds[agent] != owner)) {
                            vm.selectConnectorForAgent(agent, owner, agentTabs)
                        }
                        if (selectedId != targetId) {
                            if (selectedId == null) listScrollStore.captureBeforeOpen(connectorId to agent)
                            homeBackend = agent
                            vm.saveHomeBackend(agent)
                            selectedId = targetId
                            vm.saveLastViewedThreadId(targetId)
                            vm.open(targetId)
                        }
                    }
                }
            }
            vm.activateBackgroundFileTask(task.key)
        },
        onCancelOrDismissTask = { task -> vm.dismissOrCancelBackgroundFileTask(task.key) },
    )
    }
    }
    if (canOpenWorkbenchCreation && showWorkbenchCreation) {
        WorkbenchCreationDialog(
            onDismiss = { showWorkbenchCreation = false },
            onChoose = { action ->
                showWorkbenchCreation = false
                listAction = action
            },
        )
    }
    // Started from the phone: the conversation shows at once, with the first
    // message, while the computer creates it (it used to wait on the list).
    AnimatedVisibility(
        selectedId == null && pendingNewTask != null,
        enter = fadeIn(tween(180)) + slideInHorizontally(tween(240)) { it / 6 },
        exit = fadeOut(tween(180)),
    ) {
        pendingNewTask?.let { pending -> PendingNewTaskScreen(pending, back = vm::dismissPendingNewTask) }
    }
    // Kept above the return below: conversations show the same entry, and opening
    // one must not end a minimized session. Reopening restores the same lease,
    // without replaying the initial mic request.
    if (skyRequest != 0) {
        val repo = vm.repository
        val pinned = remember { skyTarget }
        val skyAutoListen = remember { remoteDefaults?.listen == true }
        val skyFreefall = remember { preferFreefall }
        val wasDirect = remember { repo.directMode() }
        val quota by repo.skyQuota.collectAsState()
        if (skyTarget != pinned || wasDirect != repo.directMode() ||
            (!wasDirect && pinned != null && pinned !in computerIds)) {
            LaunchedEffect(Unit) { skyRequest = 0 }
        } else SkydiveDialog(computers.firstOrNull { it.id == pinned }?.name ?: "当前电脑",
            wasDirect, { if (wasDirect) repo.skydiveLink() else repo.accountSkydiveLink(pinned) },
            temporary = repo::temporarySkydive, dismiss = { skyRequest = 0 }, autoStart = true,
            mac = skyMac, startFreefall = skyFreefall, listenOnConnect = skyAutoListen && !wasDirect && !skyMac, quota = quota?.takeIf { !wasDirect && it.pc == pinned },
            openRequest = skyRequest, allowCapture = skyCapture)
    }
    if (selectedId != null) {
        GlobalMessage(vm)
        GlobalToast(vm)
        claudeWorkspaceTrust?.let { request -> ClaudeWorkspaceTrustDialog(request, claudeTrustWorking, vm::confirmClaudeWorkspaceTrust, vm::cancelClaudeWorkspaceTrust) }
        return
    }
    if (create) key(connectorId) { NewTaskDialog(homeBackend, capabilities.models, vm::newTaskModels, claudeModels, recentWorkdirs(threads), capabilities.codexSandboxBlocked, claudeConsent.enabled, selectedSystem,
        listOf("dsh", "claude", "hermes", "pi", "antigravity").filter(notInstalled).toSet(),
        antigravityProjectsFromThreads(threads), vm::antigravityProjects, vm::antigravityNewTaskModels,
        { claudeNotice = true }, { create = false }) { cwd, prompt, mode, collaborationMode, backend, model, effort, projectId ->
        vm.newTask(cwd, prompt, mode, collaborationMode, backend, model, effort, projectId)
        // Show the tab the new task lands in.
        if (backend in visibleAgents && backend != homeBackend) { homeBackend = backend; vm.saveHomeBackend(backend) }
        create = false
    } }
    var piProviders by remember { mutableStateOf(false) }
    val settingsClaudeUsage by vm.claudeUsage.collectAsState()
    LaunchedEffect(accountSheet) { if (accountSheet) vm.claudeUsage() }
    if (accountSheet) AccountDialog(account, vm.usingV2(), close = { accountSheet = false },
        preferFreefall = preferFreefall, changeFreefall = changeFreefall,
        skyListen = remoteDefaults?.listen == true, skyListenChanged = remoteDefaults?.let { it::changeListen },
        skyCapture = skyCapture, skyCaptureChanged = { enabled: Boolean ->
            skyCapture = enabled; skyPrefs.edit().putBoolean(SKY_ALLOW_CAPTURE_KEY, enabled).apply()
        },
        claudeEnabled = claudeConsent.enabled, claudeNotice = { claudeNotice = true }, disableClaude = { vm.setClaudeConsent(false) },
        unit = tokenDisplayUnit, unitChanged = vm::saveTokenDisplayUnit, scrollState = accountScroll,
        lightMode = lightMode, lightModeChanged = vm::saveLightMode,
        showPcLoad = showPcLoad, showPcLoadChanged = vm::saveShowPcLoad,
        hideGroupedThreads = hideGroupedThreads, hideGroupedThreadsChanged = vm::saveHideGroupedThreads,
        claudeStatusline = settingsClaudeUsage?.statusline, claudeStatuslineChanged = vm::setClaudeStatusline,
        fetchedFiles = { accountSheet = false; fetchedFiles = true; vm.refreshFetchedFiles() },
        visibleAgents = visibleAgents, agentOrder = agentOrder, agentSettings = { agentSettingsReturnAccount = true; accountSheet = false; agentSettings = true },
        devices = { accountSheet = false; devicesReturnAccount = true; devices = true; vm.refreshDevices() },
        update = { vm.checkForUpdate(true) }, password = { accountSheet = false; password = true },
        markAllRead = { vm.markAllThreadsRead(); accountSheet = false },
        logout = { accountSheet = false; vm.logout() },
        direct = { accountSheet = false; vm.enterDirectPairing() },
        restoreServer = { accountSheet = false; vm.restoreServerConnection() },
        piSettings = if (threads.any { it.backend == "pi" }) ({ accountSheet = false; piProviders = true }) else null,
        tokenDashboard = { accountSheet = false; tokenDashboardReturnAccount = true; showTokenDashboard = true })
    if (agentSettings) AgentVisibilityDialog(visibleAgents, agentOrder, agentStates, notInstalled, {
        agentSettings = false
        if (agentSettingsReturnAccount) accountSheet = true
    }) {
        vm.saveAgentOrder(it)
        agentSettings = false
        if (agentSettingsReturnAccount) accountSheet = true
    }
    if (piProviders) PiProvidersDialog(vm) { piProviders = false; accountSheet = true }
    if (devices) DevicesDialog(vm, homeBackend, agentTabs) { devices = false; if (devicesReturnAccount) accountSheet = true }
    if (fetchedFiles) { FetchedFilesPage(vm) { fetchedFiles = false; accountSheet = true }; ComputerFileDialog(vm); ComputerFileViewer(vm) }
    else { ComputerFileDialog(vm); ComputerFileViewer(vm) }
    claudeWorkspaceTrust?.let { request -> ClaudeWorkspaceTrustDialog(request, claudeTrustWorking, vm::confirmClaudeWorkspaceTrust, vm::cancelClaudeWorkspaceTrust) }
    avatarThread?.let { thread -> AvatarPickerDialog(thread.id, thread.title) { avatarThread = null } }
    if (pinPicker) {
        val dshThreads = threads.filter { backendTab(it.backend) == "dsh" && !it.archived }
        PinSelectionDialog(dshThreads, close = { pinPicker = false }) { selected ->
            pinPicker = false
            val changes = dshThreads.mapNotNull { thread ->
                val want = thread.id in selected
                if (thread.pinned == want) null else thread.id to want
            }
            if (changes.isNotEmpty()) {
                vm.pinSelection(changes)
                Toast.makeText(homeContext, "正在把置顶选择同步到 DSH 桌面端…", Toast.LENGTH_SHORT).show()
            }
        }
    }
    renameThread?.let { thread ->
        RenameDialog(thread.title, { renameThread = null }) { name ->
            renameThread = null
            if (name != thread.title) {
                vm.rename(thread.id, name)
                Toast.makeText(homeContext, "正在电脑端改名…", Toast.LENGTH_SHORT).show()
            }
        }
    }
    if (password) PasswordDialog({ password = false; accountSheet = true }) { vm.changePassword(it); password = false; accountSheet = true }
    if (claudeNotice) ClaudeConsentDialog(
        accept = { vm.setClaudeConsent(true); claudeNotice = false },
        decline = { vm.setClaudeConsent(false); claudeNotice = false; restoreId = null },
    )
    GlobalMessage(vm)
    GlobalToast(vm)
}

/** The reference's narrow workspace rail, with only real khLink actions. */
@Composable
private fun CodexNavigationRail(
    home: () -> Unit,
    create: (() -> Unit)?,
    showSearch: Boolean,
    searching: Boolean,
    search: () -> Unit,
    devices: () -> Unit,
    skydive: @Composable () -> Unit,
    settings: () -> Unit,
    avatar: @Composable () -> Unit,
) {
    Column(
        Modifier.width(50.dp).fillMaxHeight().background(P.surfaceAlt)
            .statusBarsPadding().navigationBarsPadding().padding(vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        IconButton(home, Modifier.size(48.dp).background(P.selected, RoundedCornerShape(12.dp))) {
            Icon(Icons.Default.Home, "会话列表", Modifier.size(21.dp), tint = Ink)
        }
        Spacer(Modifier.height(8.dp))
        if (showSearch) {
            IconButton(search, Modifier.size(48.dp).background(if (searching) P.selected else Color.Transparent, RoundedCornerShape(12.dp))) {
                Icon(Icons.Default.Search, "搜索会话", Modifier.size(20.dp), tint = if (searching) Ink else Muted)
            }
        }
        if (create != null) {
            IconButton(create, Modifier.size(48.dp)) { Icon(Icons.Outlined.Edit, "新建对话", Modifier.size(20.dp), tint = Muted) }
        }
        IconButton(devices, Modifier.size(48.dp)) { Icon(Icons.Outlined.Devices, "电脑和设备", Modifier.size(20.dp), tint = Muted) }
        skydive()
        // Account and settings: only the avatar at the bottom (2026-11-05:
        // a gear here and an avatar at the top right did the same).
        Spacer(Modifier.weight(1f))
        IconButton(settings, Modifier.size(48.dp).semantics { contentDescription = "账户和设置" }) { avatar() }
    }
}

/** Codex's quota lines, kept counting down while a 5-hour one is shown. */
@Composable
private fun rememberCodexQuotaLines(caps: CapabilityState): List<CodexQuotaLine> {
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(caps.quotaShort) {
        now = System.currentTimeMillis()
        while (caps.quotaShort != null) { delay(30_000); now = System.currentTimeMillis() }
    }
    return remember(caps, now) { caps.codexQuotaLines(now, ::formatTime) }
}

private fun codexQuotaLabel(caps: CapabilityState, remaining: Int?): String = when {
    caps.quotaAccountState == "signed_out" -> "未登录"
    remaining == null && caps.quotaState == "loading" -> "读取中"
    remaining == null -> "暂不可用"
    caps.quotaState == "cached" -> "缓存 $remaining%"
    else -> "剩余 $remaining%"
}

@Composable
private fun codexQuotaColor(caps: CapabilityState, remaining: Int?): Color = when {
    remaining == null -> Muted
    remaining < 20 -> Danger
    caps.quotaState == "cached" -> Warm
    else -> Accent
}

@Composable
private fun CodexQuotaStrip(caps: CapabilityState) {
    val lines = rememberCodexQuotaLines(caps)
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 12.dp, end = 12.dp, bottom = 6.dp),
        color = SurfaceAlt.copy(alpha = 0.62f),
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(0.5.dp, Divider.copy(alpha = 0.8f)),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            lines.forEach { line ->
                val color = codexQuotaColor(caps, line.remaining)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (lines.size > 1) {
                        // Two quotas: the same row as Claude's, a short bar so the reset time fits in full.
                        Text(line.title, Modifier.width(42.dp), style = MaterialTheme.typography.labelMedium, color = Ink, fontWeight = FontWeight.SemiBold, maxLines = 1)
                        QuotaBar(line.remaining, caps.quotaState == "loading", Modifier.width(36.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(codexQuotaLabel(caps, line.remaining), Modifier.widthIn(min = 54.dp), style = MaterialTheme.typography.labelSmall, color = color, fontWeight = FontWeight.SemiBold, maxLines = 1)
                        Spacer(Modifier.width(6.dp))
                        Text(line.reset.orEmpty(), Modifier.weight(1f), style = MaterialTheme.typography.labelSmall, color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    } else {
                        // One alone keeps its bar as long as it can be.
                        Text(line.title, style = MaterialTheme.typography.labelMedium, color = Ink, fontWeight = FontWeight.SemiBold, maxLines = 1)
                        line.reset?.let {
                            Spacer(Modifier.width(6.dp))
                            Text(it, style = MaterialTheme.typography.labelSmall, color = Muted, maxLines = 1)
                        }
                        Spacer(Modifier.width(10.dp))
                        QuotaBar(line.remaining, caps.quotaState == "loading", Modifier.weight(1f))
                        Spacer(Modifier.width(10.dp))
                        Surface(shape = RoundedCornerShape(50), color = color.copy(alpha = 0.11f)) {
                            Text(
                                codexQuotaLabel(caps, line.remaining),
                                modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                                color = color,
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
    }
}

// DeepSeek Harness is pay-as-you-go, not a subscription: show the Platform
// wallet balance and today's token usage instead of a weekly percentage.
@Composable
private fun DshQuotaStrip(vm: BridgeViewModel, inCard: Boolean = false) {
    val observed by vm.dshUsage.collectAsState()
    val connection by vm.connection.collectAsState()
    LaunchedEffect(connection) { if (connection == ConnectionState.Online) vm.dshUsage() }
    LaunchedEffect(Unit) {
        while (true) {
            delay(300_000)
            if (vm.connection.value == ConnectionState.Online) vm.dshUsage()
        }
    }
    val usage = observed
    val online = connection == ConnectionState.Online
    Surface(
        modifier = Modifier.fillMaxWidth().padding(horizontal = if (inCard) 4.dp else 12.dp).padding(top = if (inCard) 4.dp else 0.dp, bottom = if (inCard) 4.dp else 6.dp),
        color = if (inCard) Color.Transparent else SurfaceAlt.copy(alpha = 0.46f),
        shape = RoundedCornerShape(12.dp),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("余额", style = MaterialTheme.typography.labelSmall, color = Muted, maxLines = 1)
            Spacer(Modifier.width(4.dp))
            Text(
                if (online) dshBalanceText(usage) else "—",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = if (usage?.balance?.isNotEmpty() == true) Accent else Muted,
                maxLines = 1,
            )
            Spacer(Modifier.width(10.dp))
            Box(Modifier.width(1.dp).height(13.dp).background(Divider))
            Spacer(Modifier.width(10.dp))
            Text("今日", style = MaterialTheme.typography.labelSmall, color = Muted, maxLines = 1)
            Spacer(Modifier.width(4.dp))
            Text(
                if (online) dshSpentText(usage) else "—",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = Ink,
                maxLines = 1,
            )
            Spacer(Modifier.weight(1f))
            Text(
                if (online) dshSpentLabel(usage) else "离线",
                style = MaterialTheme.typography.labelSmall,
                color = Muted,
                maxLines = 1,
            )
        }
    }
}

// Claude plan usage: five-hour and weekly windows, remaining share + reset.
@Composable
private fun ClaudeQuotaStrip(vm: BridgeViewModel, inCard: Boolean = false) {
    val observedUsage by vm.claudeUsage.collectAsState()
    val connection by vm.connection.collectAsState()
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    var refreshingSince by remember { mutableStateOf(0L) }
    var refreshHelp by remember { mutableStateOf(false) }
    var refreshResultBefore by remember { mutableStateOf(0L) }
    val usage = observedUsage?.displayAt(now)
    LaunchedEffect(connection) { if (connection == ConnectionState.Online) vm.claudeUsage() }
    // Keep the strip filled: re-read the connector's cached usage (no model
    // request) until it arrives, then every five minutes.
    LaunchedEffect(Unit) {
        var lastRead = 0L
        while (true) {
            delay(30_000); now = System.currentTimeMillis()
            if (vm.connection.value == ConnectionState.Online && (vm.claudeUsage.value == null || now - lastRead > 300_000)) { vm.claudeUsage(); lastRead = now }
        }
    }
    LaunchedEffect(usage?.updatedAt) { if (refreshingSince > 0 && (usage?.updatedAt ?: 0L) >= refreshingSince) refreshingSince = 0L }
    LaunchedEffect(usage?.refreshResultAt) {
        if (refreshingSince > 0 && (usage?.refreshResultAt ?: 0L) != refreshResultBefore) {
            refreshHelp = usage?.refreshUnavailableReason != null
            refreshingSince = 0L
        }
    }
    if (refreshHelp) AlertDialog(
        onDismissRequest = { refreshHelp = false },
        title = { Text("额度没有更新") },
        text = { Text(usage?.refreshHelp(now) ?: "暂时无法获取新的 Claude 额度。") },
        confirmButton = { TextButton(onClick = { refreshHelp = false }) { Text("知道了") } },
    )
    LaunchedEffect(refreshingSince) { if (refreshingSince > 0) { delay(60_000); refreshingSince = 0L } }
    val refreshing = refreshingSince > 0
    Surface(
        modifier = Modifier.fillMaxWidth().padding(horizontal = if (inCard) 4.dp else 12.dp).padding(top = if (inCard) 6.dp else 0.dp, bottom = 6.dp),
        color = if (inCard) Color.Transparent else SurfaceAlt.copy(alpha = 0.62f),
        shape = RoundedCornerShape(12.dp),
        border = if (inCard) null else BorderStroke(0.5.dp, Divider.copy(alpha = 0.8f)),
    ) {
        Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(
                    usage?.freshnessLabel(now) ?: "暂时无法获取",
                    style = MaterialTheme.typography.labelSmall,
                    // An old figure kept as an upper bound is still useful: only
                    // flag red when a stale window has no figure at all.
                    color = if (listOfNotNull(usage?.fiveHour, usage?.sevenDay).any { it.stale && it.remainingPercent == null }) Danger else Muted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.semantics { contentDescription = usage?.freshnessLabel(now) ?: "暂时无法获取" },
                )
                ClaudeQuotaRow("5小时", usage?.fiveHour, fiveHourResetLabel(usage?.fiveHour?.resetsAt, now, usage?.fiveHour?.remainingPercent, usage?.fiveHour?.resetEstimated == true), usage == null, now)
                ClaudeQuotaRow("本周", usage?.sevenDay, weeklyResetLabel(usage?.sevenDay?.resetsAt, now, usage?.sevenDay?.resetEstimated == true), usage == null, now)
            }
            IconButton(
                onClick = { if (!refreshing) { refreshResultBefore = usage?.refreshResultAt ?: 0L; refreshingSince = System.currentTimeMillis(); vm.refreshClaudeUsage() } },
                enabled = connection == ConnectionState.Online && !refreshing && usage?.accountState != "switching",
                modifier = Modifier.size(40.dp).semantics { contentDescription = "刷新 Claude 额度" },
            ) {
                if (refreshing) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Accent)
                else Icon(Icons.Default.Refresh, null, Modifier.size(18.dp), tint = Accent)
            }
        }
    }
}

@Composable
private fun AntigravityQuotaStrip(vm: BridgeViewModel, inCard: Boolean = false) {
    val observedUsage by vm.antigravityUsage.collectAsState()
    val connection by vm.connection.collectAsState()
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    var refreshingSince by remember { mutableStateOf(0L) }
    var refreshHelp by remember { mutableStateOf(false) }
    var refreshResultBefore by remember { mutableStateOf(0L) }
    val usage = observedUsage?.displayAt(now)
    LaunchedEffect(connection) { if (connection == ConnectionState.Online) vm.antigravityUsage() }
    LaunchedEffect(Unit) {
        var lastRead = 0L
        while (true) {
            delay(30_000); now = System.currentTimeMillis()
            if (vm.connection.value == ConnectionState.Online && (vm.antigravityUsage.value == null || now - lastRead > 120_000)) {
                vm.antigravityUsage(); lastRead = now
            }
        }
    }
    LaunchedEffect(usage?.updatedAt) { if (refreshingSince > 0 && (usage?.updatedAt ?: 0L) >= refreshingSince) refreshingSince = 0L }
    LaunchedEffect(usage?.refreshResultAt) {
        if (refreshingSince > 0 && (usage?.refreshResultAt ?: 0L) != refreshResultBefore) {
            refreshHelp = usage?.refreshUnavailableReason != null
            refreshingSince = 0L
        }
    }
    if (refreshHelp) AlertDialog(
        onDismissRequest = { refreshHelp = false },
        title = { Text("反重力用量未更新") },
        text = { Text(usage?.refreshHelp() ?: "暂时无法读取反重力剩余用量。") },
        confirmButton = { TextButton(onClick = { refreshHelp = false }) { Text("知道了") } },
    )
    LaunchedEffect(refreshingSince) { if (refreshingSince > 0) { delay(60_000); refreshingSince = 0L } }
    val refreshing = refreshingSince > 0
    val groups = usage?.groups.orEmpty()
    val anyExpired = groups.any { g ->
        listOfNotNull(g.fiveHour, g.sevenDay).any { it.stale && it.remainingPercent == null }
    }
    Surface(
        modifier = Modifier.fillMaxWidth().padding(horizontal = if (inCard) 4.dp else 12.dp).padding(top = if (inCard) 6.dp else 0.dp, bottom = 6.dp),
        color = if (inCard) Color.Transparent else SurfaceAlt.copy(alpha = 0.62f),
        shape = RoundedCornerShape(12.dp),
        border = if (inCard) null else BorderStroke(0.5.dp, Divider.copy(alpha = 0.8f)),
    ) {
        Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                val freshness = usage?.freshnessLabel(now) ?: "点右侧刷新获取反重力用量"
                val headerText = buildString {
                    append(freshness)
                    val credits = usage?.credits
                    if (credits != null && credits > 0) append(" · 积分 $credits")
                }
                Text(
                    headerText,
                    style = MaterialTheme.typography.labelSmall,
                    color = if (anyExpired) Danger else Muted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.semantics { contentDescription = headerText },
                )
                if (groups.isEmpty()) {
                    Text(
                        if (refreshing) "正在从电脑反重力窗口读取剩余用量…" else "Gemini 与 Claude / GPT 剩余用量",
                        style = MaterialTheme.typography.bodySmall,
                        color = Muted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                } else {
                    groups.forEachIndexed { idx, group ->
                        if (idx > 0) HorizontalDivider(color = Divider.copy(alpha = 0.45f), thickness = 0.5.dp)
                        Text(
                            group.name,
                            style = MaterialTheme.typography.labelSmall,
                            color = Muted,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        group.fiveHour?.let { fh ->
                            AntigravityQuotaRow("5小时", fh, fiveHourResetLabel(fh.resetsAt, now, fh.remainingPercent, false), now)
                        }
                        group.sevenDay?.let { sd ->
                            AntigravityQuotaRow("本周", sd, weeklyResetLabel(sd.resetsAt, now, false), now)
                        }
                    }
                }
            }
            IconButton(
                onClick = {
                    if (!refreshing) {
                        refreshResultBefore = usage?.refreshResultAt ?: 0L
                        refreshingSince = System.currentTimeMillis()
                        vm.refreshAntigravityUsage()
                    }
                },
                enabled = connection == ConnectionState.Online && !refreshing,
                modifier = Modifier.size(40.dp).semantics { contentDescription = "刷新反重力用量" },
            ) {
                if (refreshing) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Accent)
                else Icon(Icons.Default.Refresh, null, Modifier.size(18.dp), tint = Accent)
            }
        }
    }
}

@Composable
private fun AntigravityQuotaRow(label: String, window: AntigravityQuotaWindow, reset: String, now: Long) {
    val remaining = window.remainingPercent
    val color = when { remaining == null -> Muted; remaining < 20 -> Danger; else -> P.claudeInk }
    // A short bar: the reset time next to it has to fit in full.
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.width(34.dp), style = MaterialTheme.typography.labelMedium, color = Ink, fontWeight = FontWeight.SemiBold)
        QuotaBar(remaining, false, Modifier.width(36.dp))
        Spacer(Modifier.width(6.dp))
        Text(window.remainingLabel(now), style = MaterialTheme.typography.labelSmall, color = color, fontWeight = FontWeight.SemiBold, maxLines = 1)
        Spacer(Modifier.width(6.dp))
        Text(reset, Modifier.weight(1f), style = MaterialTheme.typography.labelSmall, color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * The opposite of [FoldAway]: grows in while the rest folds. Its height counts
 * negatively, so the list still moves exactly with the finger.
 */
@Composable
private fun FoldIn(state: HomeListHeaderState, key: String, content: @Composable () -> Unit) {
    DisposableEffect(key) { onDispose { state.heights.remove(key) } }
    Box(
        Modifier.fillMaxWidth().clipToBounds().layout { measurable, constraints ->
            val placeable = measurable.measure(constraints.copy(minHeight = 0))
            state.heights[key] = -placeable.height
            val f = 1f - state.title.fraction
            val height = (placeable.height * f).roundToInt()
            layout(placeable.width, height) {
                placeable.placeWithLayer(0, height - placeable.height) { alpha = ((f - 0.35f) / 0.65f).coerceIn(0f, 1f) }
            }
        },
    ) { content() }
}

/** A computer's name without the "后台连接器" the connector adds to it. */
private fun computerLabel(pc: DeviceEntry): String =
    pc.name.removeSuffix(" 后台连接器").removeSuffix(" Connector").ifBlank { pc.name }

private fun connectionColor(connection: ConnectionState): Color = when (connection) {
    ConnectionState.Online -> P.success
    ConnectionState.Connecting -> P.warm
    ConnectionState.Offline -> P.danger
}

private fun workbenchScrim(overlay: WorkbenchOverlay): Color = when {
    overlay != WorkbenchOverlay.Sheet -> Color.Transparent
    ChatLayout -> Color.Black.copy(alpha = .4f)
    CodexLayout -> Color(0x7A0F1420)
    else -> Color.Black.copy(alpha = 1f / 3)
}

/** Keep native navigation behind the workbench's modal touch and accessibility boundary. */
@Composable
private fun WorkbenchChromeGuard(overlay: WorkbenchOverlay, dismiss: () -> Unit, content: @Composable () -> Unit) {
    val blocked = overlay == WorkbenchOverlay.Sheet || overlay == WorkbenchOverlay.Menu
    Box(if (blocked) Modifier.clearAndSetSemantics {} else Modifier) {
        content()
        if (blocked) {
            Box(Modifier.matchParentSize().background(workbenchScrim(overlay))
                .clickable(interactionSource = null, indication = null, onClickLabel = "收起菜单", onClick = dismiss))
        }
    }
}

/** The home header's first line: logo, connection, refresh, new task and the account. */
@Composable
private fun HomeTitleBar(
    status: String,
    connection: ConnectionState,
    refreshing: Boolean,
    refresh: () -> Unit,
    actions: @Composable () -> Unit,
    pinnedSortActive: Boolean? = null,
    onTogglePinnedSort: (() -> Unit)? = null,
    avatar: @Composable () -> Unit,
    openAccount: () -> Unit,
) {
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Image(painterResource(R.drawable.khlink_logo), null, Modifier.size(24.dp), contentScale = ContentScale.Fit)
        Spacer(Modifier.width(5.dp))
        Column(Modifier.weight(1f)) {
            KhLinkWordmark(18.sp)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(6.dp).background(connectionColor(connection), CircleShape))
                Spacer(Modifier.width(5.dp))
                Text(status, style = MaterialTheme.typography.labelSmall, color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (pinnedSortActive != null && onTogglePinnedSort != null) {
            val active = pinnedSortActive
            IconButton(
                onClick = onTogglePinnedSort,
                modifier = Modifier.size(38.dp),
            ) {
                Box(
                    Modifier
                        .size(30.dp)
                        .clip(CircleShape)
                        .background(if (active) Accent.copy(alpha = 0.14f) else Color.Transparent),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.AutoMirrored.Filled.Sort,
                        contentDescription = if (active) "恢复置顶原顺序" else "置顶按完成时间排序",
                        modifier = Modifier.size(19.dp),
                        tint = if (active) Accent else Ink,
                    )
                }
            }
        }
        IconButton(refresh, Modifier.size(38.dp), enabled = !refreshing) {
            val rotation = if (refreshing) {
                val spin = rememberInfiniteTransition(label = "home-refresh")
                spin.animateFloat(0f, 360f, infiniteRepeatable(tween(800), RepeatMode.Restart), label = "rotation")
            } else null
            Icon(Icons.Default.Refresh, if (refreshing) "正在刷新" else "刷新",
                Modifier.size(20.dp).graphicsLayer { rotationZ = rotation?.value ?: 0f }, tint = Ink)
        }
        actions()
        // The Codex theme has the avatar at the bottom of its rail instead.
        if (!CodexLayout) IconButton(openAccount, Modifier.size(44.dp)) { avatar() }
    }
}

/** What is left of the header when it is folded: where you are, and "+". Tap to open it again. */
@Composable
private fun FoldedHomeBar(agent: String, count: Int, computer: String?, connection: ConnectionState, expand: () -> Unit,
    skydive: @Composable () -> Unit, create: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().height(44.dp).clickable(onClickLabel = "展开顶部") { expand() }.padding(start = 14.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // The computer's name gets all the room left of the buttons, not half of it.
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            AgentLogo(agent, 18.dp)
            Spacer(Modifier.width(7.dp))
            Text(homeTabLabel(agent, 3), color = Ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
            if (count > 0) Text(" $count", color = Muted, style = MaterialTheme.typography.labelMedium, maxLines = 1)
            if (computer != null) {
                Text("  ·  ", color = Muted.copy(alpha = 0.6f), style = MaterialTheme.typography.labelMedium)
                Text(computer, Modifier.weight(1f, fill = false), color = Muted, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Spacer(Modifier.width(8.dp))
            Box(Modifier.size(6.dp).background(connectionColor(connection), CircleShape))
        }
        Icon(Icons.Default.UnfoldMore, null, Modifier.size(18.dp), tint = Muted)
        skydive()
        IconButton(create, Modifier.size(40.dp)) { Icon(Icons.Default.Add, "新任务", Modifier.size(22.dp), tint = Ink) }
    }
}

/** Where a row sits in its rounded group: its corners and whether a divider follows it. */
private enum class GroupPos { Single, First, Middle, Last }

private fun groupPosition(index: Int, size: Int): GroupPos = when {
    size <= 1 -> GroupPos.Single
    index == 0 -> GroupPos.First
    index == size - 1 -> GroupPos.Last
    else -> GroupPos.Middle
}

private val GroupRadius = 14.dp

private fun groupShape(pos: GroupPos): androidx.compose.ui.graphics.Shape = when (pos) {
    GroupPos.Single -> RoundedCornerShape(GroupRadius)
    GroupPos.First -> RoundedCornerShape(topStart = GroupRadius, topEnd = GroupRadius)
    GroupPos.Last -> RoundedCornerShape(bottomStart = GroupRadius, bottomEnd = GroupRadius)
    GroupPos.Middle -> androidx.compose.ui.graphics.RectangleShape
}

/**
 * The group's hairline outline, drawn row by row: the rounded outline of a
 * taller box, clipped to this row, so only its own edges and corners show.
 */
private fun Modifier.groupOutline(pos: GroupPos, color: Color): Modifier = drawWithContent {
    drawContent()
    val stroke = 0.75.dp.toPx()
    val radius = GroupRadius.toPx()
    val top = if (pos == GroupPos.First || pos == GroupPos.Single) 0f else -radius * 2
    val bottom = if (pos == GroupPos.Last || pos == GroupPos.Single) size.height else size.height + radius * 2
    clipRect {
        drawRoundRect(
            color,
            topLeft = Offset(stroke / 2, top + stroke / 2),
            size = androidx.compose.ui.geometry.Size(size.width - stroke, bottom - top - stroke),
            cornerRadius = androidx.compose.ui.geometry.CornerRadius(radius - stroke / 2),
            style = androidx.compose.ui.graphics.drawscope.Stroke(stroke),
        )
    }
}

@Composable
private fun FoldAway(state: HomeListHeaderState, key: String, content: @Composable () -> Unit) {
    DisposableEffect(key) { onDispose { state.heights.remove(key) } }
    Box(
        Modifier.fillMaxWidth().clipToBounds().layout { measurable, constraints ->
            val placeable = measurable.measure(constraints.copy(minHeight = 0))
            state.heights[key] = placeable.height
            val f = 1f - state.title.fraction
            val height = (placeable.height * (1f - f)).roundToInt()
            // Slides up under the part above while fading, rather than being cut off.
            layout(placeable.width, height) {
                placeable.placeWithLayer(0, height - placeable.height) { alpha = (1f - f * 1.3f).coerceIn(0f, 1f) }
            }
        },
    ) { content() }
}

private data class RailQuota(val label: String, val remaining: Int?, val reset: String?, val color: Color, val remainingText: String? = null) {
    val displayRemaining: String get() = remainingText ?: "剩余 ${remaining?.let { "$it%" } ?: "—"}"
}

/** Conversation quota at the left edge. Every theme opens the same quota details. */
@Composable
internal fun QuotaRail(vm: BridgeViewModel, tab: String, caps: CapabilityState, railWidth: Dp, modifier: Modifier = Modifier, model: String? = null) {
    val connection by vm.connection.collectAsState()
    val observedUsage by vm.claudeUsage.collectAsState()
    val observedAgUsage by vm.antigravityUsage.collectAsState()
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    val usage = observedUsage?.displayAt(now)
    val agUsage = observedAgUsage?.displayAt(now)
    LaunchedEffect(Unit) { while (true) { delay(30_000); now = System.currentTimeMillis() } }
    LaunchedEffect(connection, tab) {
        if (tab == "claude" && connection == ConnectionState.Online && vm.claudeUsage.value == null) vm.claudeUsage()
        if (tab == "antigravity" && connection == ConnectionState.Online && vm.antigravityUsage.value == null) vm.antigravityUsage()
    }
    val agPrimary = if (tab == "antigravity") preferredAntigravityGroup(agUsage, model) else null
    val bars = when (tab) {
        "claude" -> listOf(
            RailQuota("5小时", usage?.fiveHour?.remainingPercent, fiveHourResetLabel(usage?.fiveHour?.resetsAt, now, usage?.fiveHour?.remainingPercent, usage?.fiveHour?.resetEstimated == true), Warm, usage?.fiveHour.remainingLabel(now)),
            RailQuota("本周", usage?.sevenDay?.remainingPercent, weeklyResetLabel(usage?.sevenDay?.resetsAt, now, usage?.sevenDay?.resetEstimated == true), P.info, usage?.sevenDay.remainingLabel(now)),
        )
        "antigravity" -> listOf(
            RailQuota("5小时", agPrimary?.fiveHour?.remainingPercent, fiveHourResetLabel(agPrimary?.fiveHour?.resetsAt, now, agPrimary?.fiveHour?.remainingPercent, false), Warm, agPrimary?.fiveHour.remainingLabel(now)),
            RailQuota("本周", agPrimary?.sevenDay?.remainingPercent, weeklyResetLabel(agPrimary?.sevenDay?.resetsAt, now, false), P.info, agPrimary?.sevenDay.remainingLabel(now)),
        )
        "codex" -> caps.codexQuotaLines(now, ::formatTime).map { line ->
            RailQuota(if (line.short) line.title else "本" + line.title.take(1), line.remaining, line.reset, if (line.short) Warm else P.info)
        }
        else -> return
    }
    val popupBars = if (tab == "antigravity" && !agUsage?.groups.isNullOrEmpty()) {
        agUsage!!.groups.flatMap { group ->
            buildList {
                group.fiveHour?.let { fh ->
                    add(RailQuota("${group.name} 5小时", fh.remainingPercent, fiveHourResetLabel(fh.resetsAt, now, fh.remainingPercent, false), Warm, fh.remainingLabel(now)))
                }
                group.sevenDay?.let { sd ->
                    add(RailQuota("${group.name} 本周", sd.remainingPercent, weeklyResetLabel(sd.resetsAt, now, false), P.info, sd.remainingLabel(now)))
                }
            }
        }
    } else bars
    val skin = LocalKhLinkSkin.current
    val density = androidx.compose.ui.platform.LocalDensity.current
    var details by remember { mutableStateOf(false) }
    Box(modifier.width(railWidth).heightIn(min = 48.dp)
        .clickable(interactionSource = null, indication = null, role = Role.Button, onClickLabel = "查看剩余额度") { details = !details }
        .semantics { contentDescription = bars.joinToString("，") { "${it.label}额度 ${it.displayRemaining}" } },
        contentAlignment = Alignment.Center,
    ) {
        val gauges: @Composable () -> Unit = {
            bars.forEach { bar ->
                QuotaGauge(bar.remaining, if (bar.remaining != null && bar.remaining < 20) Danger else bar.color, skin)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) { gauges() }
        if (details) {
            Popup(
                alignment = Alignment.CenterStart,
                offset = androidx.compose.ui.unit.IntOffset(with(density) { (railWidth + 4.dp).roundToPx() }, 0),
                onDismissRequest = { details = false },
                properties = PopupProperties(focusable = true),
            ) {
                Surface(shape = RoundedCornerShape(14.dp), color = Paper, shadowElevation = 6.dp, border = BorderStroke(0.5.dp, Divider)) {
                    Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (tab == "claude") Text(usage?.freshnessLabel(now) ?: "暂时无法获取", style = MaterialTheme.typography.labelSmall, color = Muted)
                        if (tab == "antigravity") Text(agUsage?.freshnessLabel(now) ?: "暂未读取", style = MaterialTheme.typography.labelSmall, color = Muted)
                        popupBars.forEach { bar ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(Modifier.size(8.dp).background(bar.color, CircleShape))
                                Spacer(Modifier.width(8.dp))
                                Text("${bar.label}  ${bar.displayRemaining}", style = MaterialTheme.typography.labelMedium, color = Ink, fontWeight = FontWeight.SemiBold)
                                bar.reset?.let { Spacer(Modifier.width(8.dp)); Text(it, style = MaterialTheme.typography.labelSmall, color = Muted) }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun QuotaGauge(remaining: Int?, color: Color, skin: KhLinkSkin) {
    val level by animateFloatAsState((remaining ?: 0).coerceIn(0, 100) / 100f, tween(700), label = "quota-gauge")
    val track = Divider
    val gaugeSize = when {

        skin.chatLayout -> Modifier.size(4.dp, 55.dp)
        skin.codexLayout -> Modifier.size(4.dp, 64.dp)
        skin.flatLayout -> Modifier.size(5.dp, 45.dp)
        else -> Modifier.size(4.dp, 70.dp)
    }
    androidx.compose.foundation.Canvas(gaugeSize) {
        val fill = if (remaining == null) 0f else level
        when {
            skin.chatLayout || skin.codexLayout -> {
                val steps = if (skin.chatLayout) 8 else 10
                val spacing = size.height / steps
                repeat(steps) { index ->
                    val part = (fill * steps - index).coerceIn(0f, 1f)
                    val ink = androidx.compose.ui.graphics.lerp(track, color, part)
                    val y = size.height - spacing * (index + 0.5f)
                    if (skin.chatLayout) drawCircle(ink, size.width / 2, Offset(center.x, y))
                    else drawRect(ink, Offset(0f, y - size.width / 2), Size(size.width, size.width))
                }
            }
            skin.flatLayout -> {
                val top = Offset(center.x, size.width / 2)
                val bottom = Offset(center.x, size.height - size.width / 2)
                val marker = Offset(center.x, bottom.y - (bottom.y - top.y) * fill)
                val line = 1.dp.toPx()
                drawLine(track, top, bottom, line)
                if (remaining != null) {
                    drawLine(color, marker, bottom, line)
                    drawCircle(color, size.width / 2, marker)
                }
            }
            else -> {
                val radius = CornerRadius(size.width / 2)
                drawRoundRect(track, cornerRadius = radius)
                if (fill > 0f) {
                    val height = (size.height * fill).coerceAtLeast(size.width)
                    drawRoundRect(color, topLeft = Offset(0f, size.height - height), size = Size(size.width, height), cornerRadius = radius)
                }
            }
        }
    }
}

/** The computer's load samples, null while offline or stale (no sample for 20 s). */
@Composable
private fun freshPcLoad(vm: BridgeViewModel, connection: ConnectionState): PcLoad? {
    val load by vm.pcLoad.collectAsState()
    // Re-check freshness when no new sample arrives (computer gone quiet).
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(load) { now = System.currentTimeMillis(); delay(21_000); now = System.currentTimeMillis() }
    // A new sample arrives before the effect below refreshes `now`: judge it
    // against whichever is later, or every sample blinks grey for a frame.
    return load.takeIf { connection == ConnectionState.Online && it != null && it.isFresh(maxOf(now, it.receivedAt)) }
}

private val PcLoadColors = listOf(Color(0xFF3B82F6), Color(0xFF16A34A), Color(0xFFF59E0B))

/** The computer's new content cannot reach the relay: say so (home list and conversation). */
@Composable
private fun UploadIssueBar(vm: BridgeViewModel) {
    val issue by vm.uploadIssue.collectAsState()
    AnimatedVisibility(issue != null, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
        val shown = issue ?: return@AnimatedVisibility
        Surface(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), color = P.waitingContainer, shape = RoundedCornerShape(10.dp), border = BorderStroke(1.dp, P.waitingBorder)) {
            Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.CloudOff, null, Modifier.size(18.dp), tint = WaitingInk)
                Spacer(Modifier.width(8.dp))
                Text(uploadIssueText(shown), color = WaitingInk, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
private fun ComputerLockedBar(vm: BridgeViewModel, connectorId: String? = null) {
    val screens by vm.computerScreens.collectAsState()
    val selected by vm.selectedConnectorId.collectAsState()
    val connection by vm.connection.collectAsState()
    val locked = connection == ConnectionState.Online && selectedComputerScreen(connectorId?.takeIf { it.isNotBlank() } ?: selected, screens)?.locked == true
    AnimatedVisibility(locked, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
        Surface(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), color = P.waitingContainer, shape = RoundedCornerShape(10.dp), border = BorderStroke(1.dp, P.waitingBorder)) {
            Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.NotificationsActive, null, Modifier.size(18.dp), tint = WaitingInk)
                Spacer(Modifier.width(8.dp))
                Text("电脑已锁屏 · 部分桌面操作需要解锁", color = WaitingInk, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

/** Home row under the header: CPU, GPU and memory, each a small ring and its percentage. */
@Composable
private fun PcLoadBar(vm: BridgeViewModel, connection: ConnectionState) {
    val load = freshPcLoad(vm, connection)
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 2.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        listOf("CPU" to load?.cpu, "GPU" to load?.gpu, "内存" to load?.mem).forEachIndexed { index, (label, value) ->
            Row(
                Modifier.weight(1f).semantics(mergeDescendants = true) { contentDescription = "电脑$label 占用 ${value?.let { "$it%" } ?: "未知"}" },
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                LoadArc(value, PcLoadColors[index], Modifier.size(16.dp), 2.5.dp)
                Spacer(Modifier.width(6.dp))
                Text(label, style = MaterialTheme.typography.labelMedium, color = Muted, maxLines = 1)
                Spacer(Modifier.width(4.dp))
                Text(value?.let { "$it%" } ?: "—", style = MaterialTheme.typography.labelMedium, color = if (value != null) Ink else Muted, fontWeight = FontWeight.SemiBold, maxLines = 1)
            }
        }
    }
}

@Composable
private fun LoadArc(value: Int?, color: Color, modifier: Modifier, strokeWidth: androidx.compose.ui.unit.Dp) {
    val sweep by animateFloatAsState((value ?: 0) / 100f, tween(600), label = "load-ring")
    val track = Divider.copy(alpha = 0.8f)
    val stroke = with(androidx.compose.ui.platform.LocalDensity.current) { strokeWidth.toPx() }
    androidx.compose.foundation.Canvas(modifier) {
        val inset = stroke / 2
        val topLeft = androidx.compose.ui.geometry.Offset(inset, inset)
        val arcSize = androidx.compose.ui.geometry.Size(size.width - stroke, size.height - stroke)
        drawArc(track, 0f, 360f, false, topLeft, arcSize, style = androidx.compose.ui.graphics.drawscope.Stroke(stroke))
        if (value != null) drawArc(color, -90f, 360f * sweep, false, topLeft, arcSize,
            style = androidx.compose.ui.graphics.drawscope.Stroke(stroke, cap = androidx.compose.ui.graphics.StrokeCap.Round))
    }
}

// iOS system colours for the load columns: blue, green, orange.
private val StatsLoadColors = listOf(Color(0xFF007AFF), Color(0xFF34C759), Color(0xFFFF9500))

/**
 * What the list title folds out, as a compact iOS inset grouped card: the
 * computer, its load (only when turned on in the settings) and the quota,
 * each one short row divided by a hairline.
 */
@Composable
private fun ChatStatsCard(
    vm: BridgeViewModel, computers: List<DeviceEntry>, selectedId: String?, agent: String, agents: List<String>,
    connection: ConnectionState, showLoad: Boolean, caps: CapabilityState, claudeEnabled: Boolean,
) {
    Surface(
        Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 8.dp),
        shape = RoundedCornerShape(12.dp),
        color = SurfaceBase,
    ) {
        Column {
            if (computers.size > 1) StatsComputerPicker(vm, computers, selectedId, agent, agents)
            else StatsComputerRow(computers.firstOrNull()?.name, connection)
            if (showLoad) {
                StatsHairline()
                StatsLoadRow(freshPcLoad(vm, connection))
            }
            val quota: (@Composable () -> Unit)? = when {
                agent == "codex" -> { { StatsCodexQuota(caps) } }
                agent == "claude" && claudeEnabled -> { { ClaudeQuotaStrip(vm, inCard = true) } }
                agent == "dsh" -> { { DshQuotaStrip(vm, inCard = true) } }
                agent == "antigravity" -> { { AntigravityQuotaStrip(vm, inCard = true) } }
                else -> null
            }
            quota?.let { StatsHairline(); it() }
        }
    }
}

@Composable
private fun StatsHairline() = HorizontalDivider(Modifier.padding(start = 12.dp), thickness = 0.5.dp, color = Divider)

/** One computer: an icon, its name and whether it is online, on one short line. */
@Composable
private fun StatsComputerRow(name: String?, connection: ConnectionState) {
    val (label, color) = when (connection) {
        ConnectionState.Online -> "在线" to P.success
        ConnectionState.Connecting -> "连接中" to P.warm
        ConnectionState.Offline -> "离线" to Muted
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 38.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(22.dp).clip(RoundedCornerShape(6.dp)).background(Accent), contentAlignment = Alignment.Center) {
            Icon(Icons.Default.Computer, null, Modifier.size(14.dp), tint = Color.White)
        }
        Spacer(Modifier.width(8.dp))
        Text(computerLabel(name) ?: "这台电脑", Modifier.weight(1f), color = Ink, fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Box(Modifier.size(6.dp).clip(CircleShape).background(color))
        Spacer(Modifier.width(5.dp))
        Text(label, color = Muted, fontSize = 12.sp, maxLines = 1)
    }
}

private fun computerLabel(name: String?) = name?.removeSuffix(" 后台连接器")?.removeSuffix(" Connector")?.takeIf(String::isNotBlank)

/** Several computers: a slim iOS segmented control, a dot on each telling whether it is online. */
@Composable
private fun StatsComputerPicker(vm: BridgeViewModel, computers: List<DeviceEntry>, selectedId: String?, agent: String, agents: List<String>) {
    val seenAt by vm.connectorSeenAt.collectAsState()
    val phoneNetworkAvailable by vm.phoneNetworkAvailable.collectAsState()
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(5_000); now = System.currentTimeMillis() } }
    val haptics = rememberHaptics()
    val scroll = computers.size > 3
    Box(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp)) {
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(Ink.copy(alpha = 0.06f)).padding(2.dp)
                .then(if (scroll) Modifier.horizontalScroll(rememberScrollState()) else Modifier),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            computers.forEach { pc ->
                val chosen = pc.id == selectedId
                val presence = computerPresence(phoneNetworkAvailable, seenAt[pc.id], now)
                val online = presence == ComputerPresence.Online
                Surface(
                    (if (scroll) Modifier else Modifier.weight(1f)).heightIn(min = 26.dp).clip(RoundedCornerShape(6.dp))
                        .clickable { if (!chosen) { haptics.tick(); vm.selectConnectorForAgent(agent, pc.id, agents) } }
                        .semantics { contentDescription = "电脑 ${pc.name} ${computerPresenceLabel(presence)}${if (chosen) "，当前" else ""}" },
                    shape = RoundedCornerShape(6.dp),
                    color = if (chosen) SurfaceBase else Color.Transparent,
                    shadowElevation = if (chosen) 1.dp else 0.dp,
                ) {
                    Row(Modifier.padding(horizontal = 8.dp, vertical = 4.dp), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(6.dp).clip(CircleShape).background(if (online) P.success else Muted.copy(alpha = 0.5f)))
                        Spacer(Modifier.width(5.dp))
                        Text(computerLabel(pc.name) ?: pc.name, color = Ink, fontSize = 12.sp, fontWeight = if (chosen) FontWeight.SemiBold else FontWeight.Normal,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}

/** CPU, GPU and memory side by side: label and figure on one line, a thin capsule under it. */
@Composable
private fun StatsLoadRow(load: PcLoad?) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 7.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        listOf("CPU" to load?.cpu, "GPU" to load?.gpu, "内存" to load?.mem).forEachIndexed { index, (label, value) ->
            Column(Modifier.weight(1f).semantics(mergeDescendants = true) { contentDescription = "电脑$label 占用 ${value?.let { "$it%" } ?: "未知"}" }) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(label, Modifier.weight(1f), color = Muted, fontSize = 12.sp, maxLines = 1)
                    Text(value?.let { "$it%" } ?: "—", color = if (value != null) Ink else Muted, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                }
                Spacer(Modifier.height(4.dp))
                StatsCapsule(value, StatsLoadColors[index], 3.dp)
            }
        }
    }
}

/** A thin rounded bar filled to [value] percent. */
@Composable
private fun StatsCapsule(value: Int?, color: Color, height: androidx.compose.ui.unit.Dp, loading: Boolean = false) {
    val fraction by animateFloatAsState((value ?: 0).coerceIn(0, 100) / 100f, tween(600), label = "stats-capsule")
    Box(Modifier.fillMaxWidth().height(height).clip(RoundedCornerShape(50)).background(Ink.copy(alpha = 0.07f))) {
        if (loading) LinearProgressIndicator(Modifier.fillMaxSize(), color = Muted.copy(alpha = 0.6f), trackColor = Color.Transparent)
        else if (value != null && fraction > 0f) Box(Modifier.fillMaxWidth(fraction).fillMaxHeight().clip(RoundedCornerShape(50)).background(color))
    }
}

/** Codex's quotas, each with its title and reset time on the left, what is left on the right, a capsule under them. */
@Composable
private fun StatsCodexQuota(caps: CapabilityState) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 7.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        rememberCodexQuotaLines(caps).forEach { line ->
            val color = codexQuotaColor(caps, line.remaining)
            Column(Modifier.fillMaxWidth()) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(if (line.short) "5小时额度" else "本" + line.title, color = Ink, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1)
                    Text(line.reset?.let { " · $it" }.orEmpty(), Modifier.weight(1f), color = Muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(codexQuotaLabel(caps, line.remaining), color = color, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                }
                Spacer(Modifier.height(5.dp))
                StatsCapsule(line.remaining, color, 4.dp, loading = line.remaining == null && caps.quotaState == "loading")
            }
        }
    }
}

@Composable
private fun ClaudeQuotaRow(label: String, window: ClaudeUsageWindow?, reset: String, loading: Boolean, now: Long) {
    val remaining = window?.remainingPercent
    val color = when { remaining == null -> Muted; remaining < 20 -> Danger; else -> P.claudeInk }
    // A short bar: the reset time next to it has to fit in full.
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.width(34.dp), style = MaterialTheme.typography.labelMedium, color = Ink, fontWeight = FontWeight.SemiBold)
        QuotaBar(remaining, loading, Modifier.width(36.dp))
        Spacer(Modifier.width(6.dp))
        Text(window.remainingLabel(now), style = MaterialTheme.typography.labelSmall, color = color, fontWeight = FontWeight.SemiBold, maxLines = 1)
        Spacer(Modifier.width(6.dp))
        Text(reset, Modifier.weight(1f), style = MaterialTheme.typography.labelSmall, color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun QuotaBar(remaining: Int?, loading: Boolean, modifier: Modifier = Modifier) {
    val trackColor = Divider.copy(alpha = 0.48f)
    if (loading) {
        LinearProgressIndicator(
            modifier = modifier.height(8.dp),
            color = Muted.copy(alpha = 0.8f),
            trackColor = trackColor,
            strokeCap = StrokeCap.Butt,
        )
        return
    }
    val fraction = (remaining ?: 0).coerceIn(0, 100) / 100f
    val fillColor = when {
        remaining == null -> Muted.copy(alpha = 0.65f)
        remaining < 20 -> Danger
        else -> Accent
    }
    Box(
        modifier
            .height(8.dp)
            .clip(RoundedCornerShape(50))
            .background(trackColor),
    ) {
        if (fraction > 0f) {
            Box(
                Modifier
                    .fillMaxWidth(fraction)
                    .fillMaxSize()
                    .background(fillColor),
            )
        }
    }
}


@Composable
private fun ThreadSection(label: String, image: ImageVector, count: Int, trailing: @Composable (() -> Unit)? = null) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(
                start = 6.dp,
                end = 6.dp,
                top = 12.dp,
                bottom = 6.dp,
            ),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(image, null, Modifier.size(13.dp), tint = Muted)
        Spacer(Modifier.width(5.dp))
        Text(label, fontSize = 12.sp, color = Muted, fontWeight = FontWeight.SemiBold, letterSpacing = 0.5.sp)
        Spacer(Modifier.width(6.dp))
        Text("$count", fontSize = 11.sp, color = Muted.copy(alpha = 0.7f))
        if (trailing != null) { Spacer(Modifier.weight(1f)); trailing() }
    }
}

@Composable
private fun PinnedSortButton(active: Boolean, describePins: Boolean = false, onClick: () -> Unit) {
    val label = when {
        active && describePins -> "恢复置顶原顺序"
        active -> "恢复原顺序"
        describePins -> "置顶按完成时间"
        else -> "按完成时间"
    }
    Row(
        Modifier
            .clip(RoundedCornerShape(50))
            .background(if (active) Accent.copy(alpha = 0.10f) else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.AutoMirrored.Filled.Sort, null, Modifier.size(13.dp), tint = if (active) Accent else Muted)
        Spacer(Modifier.width(4.dp))
        Text(label, fontSize = 11.5.sp, color = if (active) Accent else Muted, fontWeight = if (active) FontWeight.Medium else FontWeight.Normal)
    }
}

@Composable
private fun PinnedSortHint() {
    Text("没有完成时间的对话暂排在后面", Modifier.padding(start = 12.dp, bottom = 6.dp), fontSize = 11.sp, color = Muted)
}

@Composable
private fun NewTaskDialog(
    initialBackend: String,
    codexModels: List<String>,
    loadModels: suspend (String) -> List<Pair<String, String>>,
    claudeModels: List<ClaudeModel>,
    allRecentDirs: List<String>,
    codexSandboxBlocked: Boolean,
    claudeEnabled: Boolean,
    system: ComputerSystem?,
    hiddenAgents: Set<String>,
    fallbackAntigravityProjects: List<AntigravityProject> = emptyList(),
    loadAntigravityProjects: suspend () -> List<AntigravityProject> = { emptyList() },
    loadAntigravityModels: suspend (Boolean) -> List<AntigravityNewTaskModel> = { emptyList() },
    claudeNotice: () -> Unit,
    close: () -> Unit,
    create: (String, String, String, String, String, String, String, String) -> Unit,
) {
    // The permission mode chosen last time, per agent, is where the next task starts.
    val modePrefs = LocalContext.current.getSharedPreferences("new-task", android.content.Context.MODE_PRIVATE)
    // On a computer where Codex's sandbox cannot start PowerShell, every mode
    // but full access hangs, so a new Codex task starts in full access.
    fun lastMode(agent: String) = when {
        agent == "codex" && codexSandboxBlocked -> "yolo"
        agent == "antigravity" -> modePrefs.getString("mode.$agent", null) ?: ""
        else -> modePrefs.getString("mode.$agent", null) ?: if (agent == "claude") "default" else "manual"
    }
    // A Mac (or Linux) computer: /Users/... folders for every agent. A new
    // Antigravity task is offered there only when its connector can start one.
    val unixComputer = system?.unix == true
    val recentDirs = if (unixComputer) allRecentDirs.filter { it.startsWith("/") } else allRecentDirs
    val unixHome = if (unixComputer) system?.home else null
    // Hermes in WSL works in Linux folders; Hermes's Windows install in Windows ones.
    val hermesLocal = system?.hermesLocal == true
    fun unixPaths(agent: String) = unixComputer || (agent == "hermes" && !hermesLocal)
    val agents = listOf("codex" to "Codex", "dsh" to "DSH", "claude" to "Claude", "hermes" to "Hermes", "pi" to "Pi", "antigravity" to "反重力")
        .filter { (id, _) -> id !in hiddenAgents && !(unixComputer && id == "antigravity" && system?.antigravityNew != true) &&
            !(unixComputer && id == "claude" && system?.claudeDesktop != true) }
    val initialTab = backendTab(initialBackend)
    val firstBackend = agents.firstOrNull { (id, _) -> id == initialTab && (id != "claude" || claudeEnabled) }?.first ?: "codex"
    var cwd by remember { mutableStateOf(defaultNewTaskDir(recentDirs, unixPaths(firstBackend), unixHome)) }; var prompt by remember { mutableStateOf("") }; var collaborationMode by remember { mutableStateOf("default") }
    var backend by remember { mutableStateOf(firstBackend) }
    var mode by remember { mutableStateOf(lastMode(firstBackend)) }
    var model by remember(backend) { mutableStateOf("") }
    var claudeEffort by remember(backend) { mutableStateOf("") }
    var agEffort by remember(backend) { mutableStateOf("") }
    var models by remember(backend) { mutableStateOf<List<Pair<String, String>>?>(null) }
    var catalogError by remember(backend) { mutableStateOf(false) }
    var customModel by remember(backend) { mutableStateOf(false) }
    var retry by remember(backend) { mutableIntStateOf(0) }
    var agProjects by remember { mutableStateOf<List<AntigravityProject>?>(null) }
    var agProjectsError by remember { mutableStateOf(false) }
    var agProjectsRetry by remember { mutableIntStateOf(0) }
    var agSelectedProjectId by remember { mutableStateOf("") }
    var agSelectedCwd by remember { mutableStateOf("") }
    var agModels by remember { mutableStateOf<List<AntigravityNewTaskModel>?>(null) }
    var agModelsLoading by remember { mutableStateOf(false) }
    var agModelsError by remember { mutableStateOf(false) }
    var agModelsRefreshReq by remember { mutableIntStateOf(0) }

    val effectiveAgProjects = remember(agProjects, fallbackAntigravityProjects) {
        val loaded = agProjects
        if (!loaded.isNullOrEmpty()) loaded else fallbackAntigravityProjects
    }
    fun selectAgProject(project: AntigravityProject) {
        agSelectedProjectId = project.id
        agSelectedCwd = project.cwd
    }
    LaunchedEffect(backend, agProjectsRetry) {
        if (backend == "antigravity") {
            agProjectsError = false
            try {
                val loaded = loadAntigravityProjects()
                agProjects = loaded
                val list = loaded.ifEmpty { fallbackAntigravityProjects }
                if (agSelectedProjectId.isBlank() && agSelectedCwd.isBlank()) {
                    val first = list.firstOrNull()
                    if (first != null) selectAgProject(first)
                    else { agSelectedProjectId = ANTIGRAVITY_STANDALONE_PROJECT_ID; agSelectedCwd = "" }
                } else if (agSelectedProjectId.isBlank() && agSelectedCwd.isNotBlank()) {
                    list.firstOrNull { it.cwd.equals(agSelectedCwd, ignoreCase = true) }?.let(::selectAgProject)
                }
            } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (_: Exception) {
                agProjectsError = true
                if (agSelectedProjectId.isBlank() && agSelectedCwd.isBlank()) {
                    val first = fallbackAntigravityProjects.firstOrNull()
                    if (first != null) selectAgProject(first)
                    else { agSelectedProjectId = ANTIGRAVITY_STANDALONE_PROJECT_ID; agSelectedCwd = "" }
                }
            }
        }
    }
    LaunchedEffect(backend, agModelsRefreshReq) {
        if (backend == "antigravity") {
            agModelsLoading = true
            agModelsError = false
            try {
                agModels = loadAntigravityModels(agModelsRefreshReq > 0)
            } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (_: Exception) { agModelsError = true }
            finally { agModelsLoading = false }
        }
    }
    LaunchedEffect(backend, retry) {
        if (backend in setOf("pi", "dsh", "hermes")) {
            catalogError = false
            try { models = loadModels(backend) }
            catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (_: Exception) { catalogError = true }
        }
    }
    LaunchedEffect(backend) {
        if (backend != "antigravity") {
            val linux = unixPaths(backend)
            if (linux != cwd.startsWith("/")) cwd = defaultNewTaskDir(recentDirs, linux, unixHome)
        } else if (agSelectedProjectId.isBlank() && agSelectedCwd.isBlank()) {
            val first = effectiveAgProjects.firstOrNull()
            if (first != null) selectAgProject(first)
            else { agSelectedProjectId = ANTIGRAVITY_STANDALONE_PROJECT_ID; agSelectedCwd = "" }
        }
    }
    AlertDialog(
        onDismissRequest = close,
        modifier = Modifier.aboveKeyboard(),
        properties = AboveKeyboardDialog,
        title = { Text("新建任务", fontWeight = FontWeight.Bold, color = Ink) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("智能体", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = Ink)
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    agents.chunked(3).forEach { row ->
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            row.forEach { (id, label) ->
                                val isSelected = backend == id
                                OutlinedButton(
                                    onClick = { if (id == "claude" && !claudeEnabled) claudeNotice() else { backend = id; mode = lastMode(id); if (id == "claude") collaborationMode = "default" } },
                                    modifier = Modifier.weight(1f).heightIn(min = 72.dp),
                                    contentPadding = PaddingValues(horizontal = 4.dp, vertical = 8.dp),
                                    shape = RoundedCornerShape(10.dp),
                                    border = BorderStroke(1.dp, if (isSelected) Accent else Divider),
                                    colors = ButtonDefaults.outlinedButtonColors(containerColor = if (isSelected) P.selected else Color.Transparent),
                                ) {
                                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        AgentLogo(id, 24.dp)
                                        Text(label, color = if (isSelected) Accent else Ink, fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal)
                                    }
                                }
                            }
                            if (agents.size > 3) repeat(3 - row.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
                if (backend == "antigravity") {
                    val standaloneSelected = agSelectedProjectId == ANTIGRAVITY_STANDALONE_PROJECT_ID
                    val selectedProject = effectiveAgProjects.firstOrNull {
                        (agSelectedProjectId.isNotBlank() && it.id.equals(agSelectedProjectId, ignoreCase = true)) ||
                            (agSelectedCwd.isNotBlank() && it.cwd.equals(agSelectedCwd, ignoreCase = true))
                    }
                    val projectOptions = effectiveAgProjects.map { project ->
                        val key = project.id.ifBlank { "cwd:${project.cwd}" }
                        SettingOption(key, project.name)
                    } + SettingOption(ANTIGRAVITY_STANDALONE_PROJECT_ID, "不绑定项目（临时对话）")
                    val selectedLabel = when {
                        standaloneSelected -> "不绑定项目（临时对话）"
                        selectedProject != null -> selectedProject.name
                        agSelectedCwd.isNotBlank() -> folderName(agSelectedCwd)
                        else -> "选择反重力项目"
                    }
                    Choice("反重力项目", selectedLabel, projectOptions) { key ->
                        if (key == ANTIGRAVITY_STANDALONE_PROJECT_ID) {
                            agSelectedProjectId = ANTIGRAVITY_STANDALONE_PROJECT_ID
                            agSelectedCwd = ""
                        } else {
                            val hit = effectiveAgProjects.firstOrNull { it.id == key || "cwd:${it.cwd}" == key }
                            if (hit != null) selectAgProject(hit)
                        }
                    }
                    if (!standaloneSelected && (selectedProject?.cwd ?: agSelectedCwd).isNotBlank()) {
                        Text(selectedProject?.cwd ?: agSelectedCwd, color = Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    if (effectiveAgProjects.isNotEmpty()) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        effectiveAgProjects.take(10).forEach { project ->
                            val chosen = !standaloneSelected && (
                                (project.id.isNotBlank() && project.id.equals(agSelectedProjectId, ignoreCase = true)) ||
                                    project.cwd.equals(agSelectedCwd, ignoreCase = true)
                            )
                            Surface(
                                Modifier.clickable { selectAgProject(project) },
                                shape = RoundedCornerShape(50),
                                color = if (chosen) P.selected else Color.Transparent,
                                border = BorderStroke(0.5.dp, if (chosen) Accent else Divider),
                            ) {
                                Text(project.name, Modifier.padding(horizontal = 10.dp, vertical = 5.dp), color = if (chosen) Accent else Ink, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                            }
                        }
                        Surface(
                            Modifier.clickable { agSelectedProjectId = ANTIGRAVITY_STANDALONE_PROJECT_ID; agSelectedCwd = "" },
                            shape = RoundedCornerShape(50),
                            color = if (standaloneSelected) P.selected else Color.Transparent,
                            border = BorderStroke(0.5.dp, if (standaloneSelected) Accent else Divider),
                        ) {
                            Text("临时对话", Modifier.padding(horizontal = 10.dp, vertical = 5.dp), color = if (standaloneSelected) Accent else Ink, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                        }
                    }
                    if (agProjectsError) {
                        TextButton({ agProjectsRetry++ }) { Text("重新读取反重力项目") }
                    }
                } else {
                    OutlinedTextField(
                        cwd,
                        { cwd = it },
                        Modifier.fillMaxWidth(),
                        label = { Text("工作目录") },
                        shape = RoundedCornerShape(10.dp),
                        singleLine = true,
                    )
                    // Folders used recently on this computer, newest first.
                    if (recentDirs.isNotEmpty()) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        recentDirs.take(12).forEach { dir ->
                            val chosen = dir.equals(cwd, ignoreCase = true)
                            Surface(
                                Modifier.clickable { cwd = dir },
                                shape = RoundedCornerShape(50),
                                color = if (chosen) P.selected else Color.Transparent,
                                border = BorderStroke(0.5.dp, if (chosen) Accent else Divider),
                            ) {
                                Text(folderName(dir), Modifier.padding(horizontal = 10.dp, vertical = 5.dp), color = if (chosen) Accent else Ink, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                            }
                        }
                    }
                }
                OutlinedTextField(
                    prompt,
                    { prompt = it },
                    Modifier.fillMaxWidth(),
                    label = { Text("第一条指令") },
                    shape = RoundedCornerShape(10.dp),
                    minLines = 3,
                    maxLines = 7,
                )
                if (backend == "claude") {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.weight(1f)) { Choice("模型", claudeModelLabel(model, claudeModels), claudeModelOptions(claudeModels).map { it.copy(label = claudeDefaultModelShort(it.label)) }) { model = it; if (claudeEffort.isNotBlank() && claudeEffort !in claudeEffortsFor(it, claudeModels)) claudeEffort = "" } }
                        Box(Modifier.weight(1f)) { Choice("强度", claudeEffortLabel(claudeEffort), claudeEffortOptions(model, claudeModels)) { claudeEffort = it } }
                    }
                    if (claudeModels.any { it.source == "desktop-session" }) Text("“桌面会话”表示最近在电脑用过，实际可用性以 Claude 桌面端为准。", color = Muted, style = MaterialTheme.typography.bodySmall)
                } else if (backend == "antigravity") {
                    val list = agModels.orEmpty()
                    val chosenModel = list.firstOrNull { it.id == model }
                    if (list.isNotEmpty()) {
                        val modelChoices = listOf(SettingOption("", "使用电脑默认模型")) + list.map { SettingOption(it.id, it.label) }
                        val effortChoices = chosenModel?.efforts.orEmpty()
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Box(Modifier.weight(1f)) {
                                Choice("模型", modelChoices.firstOrNull { it.id == model }?.label ?: "使用电脑默认模型", modelChoices) { picked ->
                                    model = picked
                                    val nextModel = list.firstOrNull { it.id == picked }
                                    agEffort = if (nextModel != null && nextModel.efforts.any { it.first == agEffort }) agEffort else (nextModel?.defaultEffort ?: "")
                                }
                            }
                            if (effortChoices.isNotEmpty()) {
                                val eOpts = listOf(SettingOption("", "默认")) + effortChoices.map { SettingOption(it.first, it.second) }
                                Box(Modifier.weight(1f)) {
                                    Choice("思考强度", eOpts.firstOrNull { it.id == agEffort }?.label ?: "默认", eOpts) { agEffort = it }
                                }
                            }
                        }
                    } else if (agModelsLoading) {
                        Text("正在读取模型 · 可直接使用电脑默认模型开始", color = Muted, style = MaterialTheme.typography.bodySmall)
                    } else {
                        TextButton({ agModelsRefreshReq++ }) { Text(if (agModelsError) "使用电脑默认模型 · 重试读取模型" else "使用电脑默认模型 · 从电脑读取模型") }
                    }
                } else {
                    val options = if (backend == "codex") codexModels.map { it to it } else models.orEmpty()
                    val canChoose = backend == "codex" || models != null
                    if (canChoose) {
                        val custom = "__custom__"
                        val choices = listOf(SettingOption("", "使用电脑默认模型")) + options.distinctBy { it.first }.filter { it.first.isNotBlank() && it.first != custom }.map { SettingOption(it.first, it.second) } + SettingOption(custom, "输入模型 ID…")
                        NewTaskModelChoice(if (customModel) "输入模型 ID…" else choices.firstOrNull { it.id == model }?.label ?: model, choices) {
                            customModel = it == custom
                            model = if (customModel) "" else it
                        }
                        if (customModel) OutlinedTextField(model, { model = it.trim() }, Modifier.fillMaxWidth(),
                            label = { Text(if (backend == "dsh" || backend == "pi") "供应商/模型 ID" else "模型 ID") }, singleLine = true)
                    } else if (catalogError) {
                        TextButton({ retry++ }) { Text("使用电脑默认模型 · 重新读取模型") }
                    } else Text("正在读取模型 · 可使用电脑默认模型开始", color = Muted, style = MaterialTheme.typography.bodySmall)
                }
                if (backend == "hermes" && !hermesLocal) Text("Hermes 使用 Linux 工作目录。", color = Muted, style = MaterialTheme.typography.bodySmall)
                if (backend == "codex" || backend == "claude" || backend == "antigravity") PermissionModePicker(backend, mode) { mode = it; modePrefs.edit().putString("mode.$backend", it).apply() }
                if (backend == "antigravity") {
                    Text(
                        "新对话按设置中的反重力运行方式启动。前台模式需要电脑窗口可用。",
                        color = Muted,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                if (backend == "codex" && codexSandboxBlocked && mode != "yolo") Text(
                    "这台电脑的 PowerShell 是微软商店版，Codex 在沙箱里启动不了它：选这个模式时命令会一直卡住。请选「完全访问权限」，或在电脑上安装 PowerShell 的安装包版（msi）。",
                    color = Danger, style = MaterialTheme.typography.bodySmall,
                )
                // Claude Code has no plan/execute collaboration mode; only Codex exposes it.
                if (backend == "codex") {
                    Text("工作模式", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = Ink)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("default" to "执行", "plan" to "计划").forEach { (id, label) ->
                            val isSelected = collaborationMode == id
                            OutlinedButton(
                                onClick = { collaborationMode = id },
                                shape = RoundedCornerShape(10.dp),
                                border = BorderStroke(1.dp, if (isSelected) Accent else Divider),
                                colors = ButtonDefaults.outlinedButtonColors(containerColor = if (isSelected) P.selected else Color.Transparent),
                            ) {
                                Text(label, color = if (isSelected) Accent else Ink, fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal)
                            }
                        }
                    }
                    if (collaborationMode == "plan") Text("计划模式会先整理方案，确认后再执行。", color = Accent, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        dismissButton = { TextButton(close) { Text("取消", color = Muted) } },
        confirmButton = {
            val canStart = if (backend == "antigravity") {
                prompt.isNotBlank() && (agSelectedProjectId == ANTIGRAVITY_STANDALONE_PROJECT_ID || agSelectedProjectId.isNotBlank() || agSelectedCwd.isNotBlank())
            } else {
                cwd.isNotBlank() && prompt.isNotBlank() && (!customModel || model.isNotBlank() &&
                    (backend !in setOf("pi", "dsh") || (model.substringBefore('/').isNotBlank() && model.substringAfter('/', "").isNotBlank())))
            }
            Button(
                onClick = {
                    val effectiveCwd = if (backend == "antigravity") agSelectedCwd else cwd
                    val effectiveEffort = when (backend) { "claude" -> claudeEffort; "antigravity" -> agEffort; else -> "" }
                    val effectiveProjectId = if (backend == "antigravity") agSelectedProjectId else ""
                    create(effectiveCwd, prompt, mode, collaborationMode, backend, model, effectiveEffort, effectiveProjectId)
                },
                enabled = canStart,
                shape = RoundedCornerShape(10.dp),
            ) { Text("开始") }
        },
    )
}

// The selected computer does not have this agent at all (a new user's PC):
// say so instead of "no tasks yet" and a quota that can never load.
@Composable
private fun AgentNotInstalledState(agent: String) {
    val name = homeTabLabel(agent, 4)
    Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 80.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text("这台电脑还没有安装 $name", fontWeight = FontWeight.SemiBold)
        Text("在电脑上装好 $name 后，khLink 会自动接上；也可以在设置里换成别的 Agent。",
            color = Color.Gray, style = MaterialTheme.typography.bodySmall, textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            modifier = Modifier.padding(top = 4.dp))
    }
}

@Composable
private fun EmptyState(connection: ConnectionState) {
    Column(Modifier.fillMaxWidth().padding(vertical = 80.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        val connecting = connection == ConnectionState.Connecting
        Text(when (connection) {
            ConnectionState.Online -> "还没有同步到任务"
            ConnectionState.Connecting -> "正在连接电脑"
            ConnectionState.Offline -> "电脑当前离线"
        }, fontWeight = FontWeight.SemiBold)
        Text(when (connection) {
            ConnectionState.Online -> "桌面任务会在这里出现"
            ConnectionState.Connecting -> "正在恢复实时同步，请稍候"
            ConnectionState.Offline -> "唤醒电脑后会自动重连"
        }, color = Color.Gray, style = MaterialTheme.typography.bodySmall)
        if (connecting) CircularProgressIndicator(Modifier.padding(top = 12.dp).size(20.dp), strokeWidth = 2.dp, color = Accent)
    }
}

@Composable
private fun ArchivedThreadsHeader(count: Int, expanded: Boolean, toggle: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(onClick = toggle)
        .semantics { contentDescription = if (expanded) "收起已归档的会话" else "显示已归档的会话" }
        .padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Default.Archive, null, Modifier.size(18.dp), tint = Muted)
        Spacer(Modifier.width(8.dp))
        Text("已归档（$count）", Modifier.weight(1f), color = Muted, fontSize = 14.sp)
        Icon(if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore, null, Modifier.size(18.dp), tint = Muted)
    }
}

@Composable
private fun rememberQueueClock(items: List<QueuedInstruction>): Long {
    var now by remember(items) { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(items) {
        val deadlines = items.filter { isSettlingInQueue(it, now) }.map { it.sentAt + QUEUE_SETTLE_MS }.distinct().sorted()
        for (deadline in deadlines) {
            delay((deadline - System.currentTimeMillis()).coerceAtLeast(0L))
            now = System.currentTimeMillis()
        }
        // A started message whose own history row is above the loaded page is
        // retired by age (CONFIRMED_OUTBOUND_MAX_AGE_MS); the clock must move
        // for that, or its bubble stays until the page is opened again.
        while (items.any { it.state in setOf("started", "steered") }) {
            delay(30_000L)
            now = System.currentTimeMillis()
        }
    }
    return now
}

@Composable
private fun ThreadRow(thread: ThreadSummary, status: String, position: GroupPos = GroupPos.Single, shared: Boolean = true, showPin: Boolean = true, sending: Boolean = false, sendFailure: ThreadSendFailure? = null, muted: Boolean = false, onLongPress: (() -> Unit)? = null, open: () -> Unit) {
    val running = isRunningStatus(status)
    val waiting = isWaitingThreadStatus(status)
    val background = !running && !waiting && isBackgroundTaskStatus(status)
    val unknown = isUnknownThreadStatus(status)
    val hasSendFailure = sendFailure != null
    val alertRunning = running && !muted
    val alertWaiting = waiting && !muted
    val alertBackground = background && !muted
    val alertUnknown = unknown && !muted
    // Finished and not yet seen: unread on the computer, or new since opened on the phone.
    val finished = !muted && !hasSendFailure && !sending && !running && !waiting && !background && isFinishedHighlight(thread, status)
    // Coming back from this conversation: a soft flash says "you were here".
    val returned = LocalReturnedThreadId.current == thread.id
    val flash by animateColorAsState(if (returned) Accent.copy(alpha = 0.10f) else Color.Transparent, tween(if (returned) 260 else 900), label = "thread-row-return")
    val containerColor = when {
        hasSendFailure -> Danger.copy(alpha = 0.06f)
        alertRunning || sending -> P.runningContainer
        alertWaiting -> P.waitingContainer
        else -> SurfaceBase
    }
    val animatedContainerColor by animateColorAsState(containerColor, tween(220), label = "thread-row-background")
    // Failed send, waiting, running or background task: a short colored edge on the left.
    val edge by animateColorAsState(
        when {
            hasSendFailure -> Danger
            alertWaiting -> P.waitingDot
            alertRunning || sending -> P.runningDot
            alertBackground -> BackgroundTaskColor
            else -> Color.Transparent
        },
        tween(220),
        label = "thread-row-edge",
    )
    val rowInteraction = remember { androidx.compose.foundation.interaction.MutableInteractionSource() }

    // One row of a rounded group (2026-11-01): no card of its own, a hairline
    // divider under it, the group's outline drawn around the whole section.
    Box(
        Modifier
            .fillMaxWidth()

            .then(if (shared) Modifier.sharedThreadCard(thread.id) else Modifier)

            .clip(if (FlatLayout) RoundedCornerShape(0.dp) else groupShape(position))
            .background(animatedContainerColor)
            .then(if (FlatLayout) Modifier else Modifier.groupOutline(position, Divider))
            .combinedClickable(interactionSource = rowInteraction, indication = LocalIndication.current, onLongClick = onLongPress, onClick = open),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .background(flash)
                .animateContentSize(KhMotion.sizeSpring)
                .padding(
                    start = 14.dp,
                    end = 12.dp,
                    top = if (FlatLayout) 8.dp else 9.dp,
                    bottom = if (FlatLayout) 8.dp else 9.dp,
                )
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        thread.title.ifBlank { "未命名任务" },
                        Modifier.weight(1f, fill = false).then(if (shared) Modifier.sharedThreadTitle(thread.id) else Modifier),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        fontSize = if (FlatLayout) 14.sp else 15.sp,
                        fontWeight = if (FlatLayout) FontWeight.Medium else FontWeight.SemiBold,
                        color = Ink,
                    )
                    ProjectTag(thread.id)
                }
                Spacer(Modifier.width(8.dp))
                Text(formatTime(thread.updatedAt), color = Muted.copy(alpha = 0.8f), fontSize = 11.sp, maxLines = 1)
            }
            Spacer(Modifier.height(2.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                // Failed mobile sends take priority so they are never missed.
                val waitingLine = if (alertWaiting) waitingPreview(thread.waiting) ?: thread.note else ""
                val showFailure = sendFailure != null
                val showNote = !showFailure && alertWaiting && waitingLine.isNotBlank()
                if (showFailure) {
                    Icon(Icons.Default.Error, sendFailure!!.label, Modifier.size(13.dp), tint = Danger)
                    Spacer(Modifier.width(4.dp))
                }
                Text(
                    when {
                        showFailure -> sendFailure!!.detail
                        showNote -> waitingLine
                        else -> thread.cwd
                    },
                    Modifier.weight(1f),
                    maxLines = if (showFailure || showNote) 2 else 1,
                    overflow = TextOverflow.Ellipsis,
                    color = when {
                        showFailure -> Danger
                        showNote -> P.waitingInk
                        else -> Muted
                    },
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                )
                if (showFailure) {
                    Spacer(Modifier.width(8.dp))
                    Text(sendFailure!!.label, color = Danger, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                } else if (sending) {
                    Spacer(Modifier.width(8.dp))
                    Text("发送中", color = Accent, fontSize = 11.sp, fontWeight = FontWeight.Medium, maxLines = 1)
                } else if (!muted && !running && !waiting && (background || unknown || status.contains("failed", true) || status.contains("stopped", true))) {
                    Spacer(Modifier.width(8.dp))
                    Text(statusLabel(status), color = statusColor(status), fontSize = 11.sp, fontWeight = FontWeight.Medium, maxLines = 1)
                }
                if (muted) {
                    Spacer(Modifier.width(6.dp))
                    Icon(Icons.Outlined.NotificationsOff, "已关闭更新提醒", Modifier.size(13.dp), tint = Muted.copy(alpha = 0.72f))
                }
                // Not in the pinned section itself, where every row would carry one.
                if (thread.pinned && showPin) {
                    Spacer(Modifier.width(6.dp))
                    Icon(Icons.Default.PushPin, "置顶", Modifier.size(12.dp), tint = Muted.copy(alpha = 0.7f))
                }
                // Status as a light only, no words: running, background task and waiting breathe,
                // finished-and-unseen stays lit (green, as the desktop shows it).
                AnimatedVisibility(
                    visible = alertRunning || alertWaiting || alertBackground || finished || alertUnknown,
                    enter = fadeIn(tween(160)) + scaleIn(KhMotion.pop(), initialScale = 0.4f),
                    exit = fadeOut(tween(120)) + scaleOut(tween(160)),
                ) {
                    Row { Spacer(Modifier.width(8.dp)); ThreadStatusLight(alertRunning, alertWaiting, unknown = alertUnknown, background = alertBackground) }
                }
                AnimatedVisibility(
                    visible = !muted && !sending && !running && !waiting && !background && !finished && thread.unread,
                    enter = fadeIn(tween(140)) + scaleIn(KhMotion.pop(), initialScale = 0.2f),
                    exit = fadeOut(tween(100)) + scaleOut(tween(140)),
                ) {
                    Row {
                        Spacer(Modifier.width(8.dp))
                        Box(
                            Modifier
                                .size(8.dp)
                                // Same colour as the desktop app's dot: Claude amber, Codex blue.
                                .background(if (thread.backend == "claude") P.unreadClaude else P.unreadCodex, CircleShape)
                                .semantics { contentDescription = "未读" }
                        )
                    }
                }
            }
        }
        Box(Modifier.matchParentSize()) {
            Box(Modifier.align(Alignment.CenterStart).padding(start = 1.5.dp).width(3.dp).fillMaxHeight(0.56f).background(edge, RoundedCornerShape(50)))
            if (CodexLayout || position == GroupPos.First || position == GroupPos.Middle) {
                Box(Modifier.align(Alignment.BottomStart).padding(start = 14.dp).fillMaxWidth().height(0.5.dp).background(Divider))
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ThreadScreen(vm: BridgeViewModel, thread: ThreadSummary, back: () -> Unit) {
    // Back (including the predictive gesture) is handled by HomeScreen.
    val haptics = rememberHaptics()
    // WeChat layout: the connection and model line, shown by tapping the title.
    var headerDetails by rememberSaveable { mutableStateOf(false) }
    val context = LocalContext.current
    val openHistory by vm.openHistory.collectAsState()
    val threadRows = remember(thread.id) { ThreadRows(thread.id) }
    val messages = threadRows.from(openHistory)
    val approval by vm.approval.collectAsState(); val caps by vm.capabilities.collectAsState()
    val claudeModels by vm.claudeModels.collectAsState()
    val connection by vm.connection.collectAsState(); val connectionStatus by vm.statusText.collectAsState()
    val settingsState by vm.threadSettings.collectAsState(); val currentSettings = settingsState[thread.id] ?: ThreadSettings()
    val dshCatalog by vm.dshCatalog.collectAsState()
    val hermesCatalog by vm.hermesCatalog.collectAsState()
    val antigravityCatalog by vm.antigravityCatalog.collectAsState()
    val dshPending by vm.dshPending.collectAsState()
    val dshPendingLoading by vm.dshPendingLoading.collectAsState()
    var dshAnswerOpen by remember { mutableStateOf(false) }
    val usageState by vm.conversationUsage.collectAsState()
    val tokenDisplayUnit by vm.tokenDisplayUnit.collectAsState()
    val usageLoading by vm.usageLoading.collectAsState()
    var showTokenUsage by remember(thread.id) { mutableStateOf(false) }
    var showCodexDriver by rememberSaveable(thread.connectorId, thread.id) { mutableStateOf(false) }
    val attachments by vm.attachments.collectAsState(); val threadAttachments = attachments[thread.id].orEmpty()
    val answering by vm.answering.collectAsState()
    val answeredPrompts by vm.answered.collectAsState()
    val historyState by vm.historyLoadState.collectAsState()
    val historyLoading = historyState.threadId == thread.id && historyState.loading
    val historySyncing by vm.historySyncing.collectAsState()
    val syncingFromComputer = thread.id in historySyncing
    val liveStatuses by vm.liveStatuses.collectAsState(); val taskStatus = liveStatuses[thread.id] ?: thread.status
    val mutedThreadIds by vm.mutedThreadIds.collectAsState(); val isMuted = thread.id in mutedThreadIds
    val promptAnswered = desktopPromptAnswered(answeredPrompts[thread.id], thread.waiting?.requestId)
    // Once the computer has moved on, a new question must show again.
    LaunchedEffect(thread.id, thread.waiting?.requestId, isWaitingThreadStatus(taskStatus)) {
        if (answeredPrompts[thread.id] != null && !promptAnswered) vm.forgetAnswered(thread.id)
        if (thread.waiting == null && !isWaitingThreadStatus(taskStatus)) vm.forgetAnswered(thread.id)
    }
    val executionStatuses by vm.executionStatuses.collectAsState(); val executionStatus = executionStatuses[thread.id] ?: thread.status
    val stoppingThreads by vm.stoppingThreads.collectAsState()
    val stopConfirmedThreads by vm.stopConfirmedThreads.collectAsState()
    val stopping = thread.id in stoppingThreads
    val codexQuestionStates by vm.codexQuestionStates.collectAsState()
    val allCodexAnswerDrafts by vm.codexAnswerDrafts.collectAsState()
    val codexAnswerDrafts = allCodexAnswerDrafts[thread.id].orEmpty()
    var editingQuestionId by rememberSaveable(thread.id) { mutableStateOf<String?>(null) }
    var editingGroupedAnswer by rememberSaveable(thread.id) { mutableStateOf(false) }
    val skippedRevision by vm.skippedQuestionRevision.collectAsState()
    val questionConnector by vm.selectedConnectorId.collectAsState()
    val skippedIds = remember(thread.id, skippedRevision, questionConnector) { vm.skippedQuestionIds(thread.id) }
    val skippingIds by vm.skipping.collectAsState()
    val pendingCodexQuestion = codexQuestionStates[thread.id]?.let { state -> state.copy(questions = state.questions.filterNot { it.id in skippedIds }) }?.takeIf { it.pending }
    val turnDurations by vm.turnDurations.collectAsState(); val turnDuration = turnDurations[thread.id]
    val queuedInstructions by vm.queuedInstructions.collectAsState(); val allOutgoing = queuedInstructions[thread.id].orEmpty()
    val retryingQueuedIds by vm.retryingQueuedIds.collectAsState()
    val queueClock = rememberQueueClock(allOutgoing)
    val queued = allOutgoing.filter { showInstructionInQueue(it, queueClock, thread.backend, taskStatus) }
    val modes by vm.threadModes.collectAsState(); val activeMode = modes[thread.id] ?: currentSettings.permissionMode
    val switchingIds by vm.switchingSettings.collectAsState(); val switching = thread.id in switchingIds
    var text by remember(thread.id) { mutableStateOf("") }; var draftLoaded by remember(thread.id) { mutableStateOf(false) }
    // While a turn runs: false = queue for after it (default), true = hand it to the running turn.
    var steerMode by remember(thread.id) { mutableStateOf(false) }
    var settings by remember { mutableStateOf(false) }; var more by remember { mutableStateOf(false) }; var rename by remember { mutableStateOf(false) }
    var previewAttachment by remember { mutableStateOf<AttachmentUpload?>(null) }
    var previewHistoryImage by remember { mutableStateOf<HistoryImage?>(null) }
    val messageListState = rememberLazyListState()
    val scrollScope = rememberCoroutineScope()
    var jumpJob by remember(thread.id) { mutableStateOf<Job?>(null) }
    var followLatest by rememberSaveable(thread.id) { mutableStateOf(true) }
    var automaticScroll by remember(thread.id) { mutableStateOf(false) }
    var pointerHolding by remember(thread.id) { mutableStateOf(false) }
    // Height the newest reply shows the list while it is typed out (see below).
    val replyGrowth = remember(thread.id) { ReplyGrowth() }
    val replyGrowing by remember(replyGrowth) { derivedStateOf { replyGrowth.growing } }
    val viewportFollowing = isViewportFollowing(
        followLatest = followLatest,
        pointerHolding = pointerHolding,
        isScrollInProgress = messageListState.isScrollInProgress,
        automaticScroll = automaticScroll,
    )
    val placement = remember(replyGrowth, messageListState) {
        GrowthAwarePlacement(replyGrowth, KhMotion.offsetSpring) {
            isViewportFollowing(
                followLatest = followLatest,
                pointerHolding = pointerHolding,
                isScrollInProgress = messageListState.isScrollInProgress,
                automaticScroll = automaticScroll,
            )
        }
    }
    val rowPlacement = placement.forViewport(viewportFollowing)
    val lightDetails by vm.lightDetails.collectAsState()
    val lightFetching by vm.lightFetching.collectAsState()
    val lightProgress by vm.lightProgress.collectAsState()
    LaunchedEffect(thread.id) { vm.loadLightDetails(thread.id) }
    DisposableEffect(vm, thread.id) { onDispose { vm.cancelLightDetails(thread.id) } }
    val outgoingInline = remember(allOutgoing, queueClock, thread.backend, taskStatus) {
        allOutgoing.filterNot { showInstructionInQueue(it, queueClock, thread.backend, taskStatus) }.map { it.id }.toSet()
    }
    val displayMessages = remember(messages, allOutgoing, lightDetails, outgoingInline, queueClock) {
        // An answer to a Codex question shows as the choice, not the reply block Codex reads.
        // Light mode: a tool step fetched from the computer replaces its placeholder.
        val visible = mergeTransientUserInstructions(messages, allOutgoing, queueClock, thread.backend, taskStatus).map { item ->
            if (item.type.contains("user", true)) {
                val text = displayUploadReferences(questionReplyDisplay(item.text) ?: item.text)
                if (text != item.text) item.copy(text = text) else item
            } else item
        }
        hydrateLightDetailsAndPlaceImages(visible, lightDetails)
    }
    val questionAnswers = remember(messages, allOutgoing) { confirmedCodexAnswers(messages, allOutgoing) }
    val pendingAnswers = remember(allOutgoing) { pendingCodexAnswers(allOutgoing) }
    val activeNextSteps = remember(displayMessages, thread.backend) {
        if (thread.backend == "claude") activeClaudeNextSteps(displayMessages).map { it.id }.toSet() else emptySet()
    }
    val historyBlocks = remember(displayMessages, thread.backend, pendingCodexQuestion) { groupHistoryItems(withPendingQuestion(displayMessages, pendingCodexQuestion), inlineReasoning = thread.backend == "claude") }
    LaunchedEffect(thread.id, historyBlocks.isNotEmpty()) {
        if (historyBlocks.isNotEmpty()) androidx.compose.runtime.withFrameNanos {
            android.util.Log.d("FengzhuBridge", "history content frame thread=${thread.id}")
        }
    }
    // Only confirmed history defines turn boundaries; a locally queued draft
    // must not make images from the running turn appear prematurely.
    val previousTurnIds = remember(messages) { historyIdsBeforeLatestUserMessage(messages) }
    val chatMarks = remember(displayMessages) { chatTimeMarks(displayMessages, ::historyItemTimestamp) }
    val latestUserAt = remember(messages) { messages.asSequence().filter { it.type == "userMessage" }.mapNotNull(::historyItemTimestamp).maxOrNull() }
    val outputSpeed = liveOutputSpeed(usageState[thread.id], connection == ConnectionState.Online, isTurnBusyStatus(taskStatus), latestUserAt)
    val streamingReply = if (connection == ConnectionState.Online && isTurnBusyStatus(taskStatus))
        messages.lastOrNull { it.type == "agentMessage" || it.type == "userMessage" }?.takeIf { it.type == "agentMessage" } else null
    val liveMeter = remember(thread.id, latestUserAt, streamingReply?.id) { LiveTextSpeed() }
    var liveTextRate by remember(liveMeter) { mutableStateOf<String?>(null) }
    LaunchedEffect(liveMeter, streamingReply?.text) {
        liveTextRate = streamingReply?.let { liveMeter.observe(it.text, android.os.SystemClock.elapsedRealtime()) }
        if (liveTextRate != null) { delay(5_000); liveTextRate = null }
    }
    val usageHistoryFrom = remember(displayMessages) { displayMessages.mapNotNull(::historyItemTimestamp).minOrNull() ?: 0L }
    LaunchedEffect(thread.id, connection, taskStatus, usageHistoryFrom, showTokenUsage) {
        vm.loadConversationUsage(thread.id, usageHistoryFrom)
        if (connection != ConnectionState.Online) return@LaunchedEffect
        // A terminal status can arrive a little before the last transcript row.
        // Refresh twice to settle it, then poll only while a turn/panel is active.
        repeat(2) { delay(2_000); vm.loadConversationUsage(thread.id, usageHistoryFrom) }
        while (isTurnBusyStatus(taskStatus) || showTokenUsage) {
            delay(8_000); vm.loadConversationUsage(thread.id, usageHistoryFrom)
        }
    }
    // Blocks on screen when the history first arrived do not animate; later ones rise in.
    val seenHistoryKeys = remember(thread.id) { HashSet<String>() }
    SideEffect { historyBlocks.forEach { seenHistoryKeys += it.key } }
    val latestPreview = remember(displayMessages, taskStatus) { if (isCompactingThreadStatus(taskStatus)) "正在压缩上下文" else latestExecutionPreview(displayMessages) }
    // The task list of the turn now running (none once a newer message follows it).
    val liveTaskListId = remember(displayMessages) {
        val index = displayMessages.indexOfLast { it.type == "claudeTaskList" }
        displayMessages.getOrNull(index)?.takeIf { displayMessages.drop(index + 1).none { later -> later.type.contains("user", true) } }?.id
    }
    val userMessageAnchors = remember(historyBlocks) {
        historyBlocks.reversed().mapIndexedNotNull { renderedIndex, block ->
            (block as? HistoryBlock.Single)
                ?.takeIf { it.item.type.contains("user", true) }
                ?.let { UserMessageAnchor(it.key, renderedIndex, 0) }
        // The conversation uses reverseLayout, so rendered index 0 is the
        // newest message at the bottom. The rail is laid out top-to-bottom;
        // keep the oldest anchor at the top and the newest at the bottom.
        }.reversed().mapIndexed { ordinal, anchor -> anchor.copy(ordinal = ordinal) }
    }
    val activeUserMessageIndex by remember(userMessageAnchors) {
        derivedStateOf {
            if (userMessageAnchors.isEmpty()) {
                -1
            } else {
                val firstVisible = messageListState.firstVisibleItemIndex
                val visible = messageListState.layoutInfo.visibleItemsInfo.map { it.index }.toSet()
                userMessageAnchors.indexOfFirst { it.renderedIndex in visible }.takeIf { it >= 0 }
                    ?: userMessageAnchors.minByOrNull { abs(it.renderedIndex - firstVisible) }?.ordinal
                    ?: 0
            }
        }
    }
    val atLatestContent by remember {
        derivedStateOf {
            isAtLatestContent(messageListState.firstVisibleItemIndex, messageListState.firstVisibleItemScrollOffset)
        }
    }
    suspend fun jumpToLatest(smooth: Boolean = true) {
        followLatest = true
        automaticScroll = true
        try {
            if (smooth) messageListState.animateScrollToItem(0) else messageListState.scrollToItem(0)
        } finally {
            automaticScroll = false
        }
    }
    fun requestJumpToLatest(smooth: Boolean = true) {
        // Keep all programmatic scrolling in the same scope. A new request
        // cancels the previous one instead of letting several scroll jobs race
        // while streamed history is being appended.
        jumpJob?.cancel()
        jumpJob = scrollScope.launch { jumpToLatest(smooth) }
    }
    fun requestJumpToMessage(renderedIndex: Int) {
        jumpJob?.cancel()
        jumpJob = scrollScope.launch {
            followLatest = false
            automaticScroll = true
            try {
                messageListState.animateScrollToItem(renderedIndex)
            } finally {
                automaticScroll = false
            }
        }
    }
    // Anything new at the bottom: another block, or the newest one growing
    // (a streamed reply, one more step in a tool group).
    // Only the newest content: older pages arriving at the top must not move
    // the view (counting all blocks made each such page re-jump to the bottom).
    fun showQuestionCard() {
        val ids = pendingCodexQuestion?.questions?.map { it.id }?.toSet() ?: return
        val index = historyBlocks.indexOfLast { block ->
            block is HistoryBlock.Single && block.item.questions.any { it.id in ids }
        }
        if (index >= 0) requestJumpToMessage(historyBlocks.lastIndex - index + if (isCompactingThreadStatus(taskStatus)) 1 else 0)
    }
    val latestSignature = historyBlocks.lastOrNull()?.key to displayMessages.lastOrNull()?.let { it.id to it.text.length }
    LaunchedEffect(latestSignature) {
        if (
            historyBlocks.isNotEmpty() &&
            followLatest &&
            !pointerHolding &&
            !messageListState.isScrollInProgress
        ) {
            // Route through the single cancellable job so rapid live updates
            // cannot stack competing scroll operations.
            // A block that has just arrived starts with no height (replyGrowth),
            // so the list stays anchored on the one above it, the new block a
            // gap below. Snapping to it moved the page that gap in one frame
            // (49 px), and animating to an item the list cannot see overshoots
            // by a guessed size and comes back. Right at the bottom, scroll by
            // the gap itself, smoothly.
            val arriving = replyGrowth.key == historyBlocks.lastOrNull()?.key && replyGrowth.shown in 0..8 &&
                messageListState.firstVisibleItemIndex == 1 && messageListState.firstVisibleItemScrollOffset == 0
            if (arriving) {
                jumpJob?.cancel()
                jumpJob = scrollScope.launch {
                    followLatest = true
                    automaticScroll = true
                    try {
                        // The distance left is measured again each frame: the new block
                        // grows while this runs, and a gap fixed at the start stopped a
                        // few px short; the next update's snap to the bottom then moved
                        // the page back 8 px in one frame (2026-12-13).
                        fun left(): Float? {
                            val index = messageListState.firstVisibleItemIndex
                            val offset = messageListState.firstVisibleItemScrollOffset
                            return when (index) {
                                0 -> offset.toFloat()
                                1 -> {
                                    val newest = messageListState.layoutInfo.visibleItemsInfo.firstOrNull { it.index == 0 }?.size
                                        ?: replyGrowth.shown.coerceAtLeast(0)
                                    (offset + messageListState.layoutInfo.mainAxisItemSpacing + newest).toFloat()
                                }
                                else -> null
                            }
                        }
                        val easing = androidx.compose.animation.core.FastOutSlowInEasing
                        val total = 220f
                        val start = androidx.compose.runtime.withFrameNanos { it }
                        var done = 0f
                        while (true) {
                            val now = androidx.compose.runtime.withFrameNanos { it }
                            if (pointerHolding || !followLatest) break
                            val t = ((now - start) / 1e6f / total).coerceIn(0f, 1f)
                            val remaining = left() ?: break
                            val eased = easing.transform(t)
                            // Of what is left, the share the curve covers from here to now.
                            val share = if (t >= 1f || done >= 1f) 1f else ((eased - done) / (1f - done)).coerceIn(0f, 1f)
                            done = eased
                            if (remaining > 0.5f) messageListState.scroll { scrollBy(-remaining * share) }
                            if (t >= 1f) break
                        }
                    } finally {
                        automaticScroll = false
                    }
                }
            } else {
                if (messageListState.firstVisibleItemIndex != 0 || messageListState.firstVisibleItemScrollOffset != 0) {
                    android.util.Log.d("FengzhuBridge", "follow snap index=${messageListState.firstVisibleItemIndex} offset=${messageListState.firstVisibleItemScrollOffset} shown=${replyGrowth.shown}")
                }
                requestJumpToLatest(smooth = false)
            }
        }
    }
    LaunchedEffect(messageListState, thread.id) {
        snapshotFlow {
            listOf(
                messageListState.firstVisibleItemIndex,
                messageListState.firstVisibleItemScrollOffset,
                if (messageListState.isScrollInProgress) 1 else 0,
                if (pointerHolding) 1 else 0,
            )
        }.distinctUntilChanged().collect { (index, offset, scrollingInt, holdingInt) ->
            if (automaticScroll) return@collect
            val scrolling = scrollingInt != 0
            val holding = holdingInt != 0
            // Scrolled up or held by hand: stay put. Back at the bottom and released: follow again.
            if (isAtLatestContent(index, offset)) { if (!scrolling && !holding) followLatest = true }
            else if (scrolling || holding) followLatest = false
        }
    }
    // The newest reply grows a line at a time while it is typed out. It shows
    // the list the height in [replyGrowth] (see ReplyGrowth). Scrolled up or
    // held by hand, that height is set at once with a scroll of the same amount
    // (only when the growing block sits at or above the scroll anchor), so what
    // is being read stays put without triggering placement springs on older rows.
    LaunchedEffect(replyGrowth, messageListState) {
        var follower: Job? = null
        fun hold() {
            follower?.cancel()
            follower = null
            val shown = replyGrowth.shown
            val measured = replyGrowth.measured
            if (measured < 0) return
            if (shown < 0) {
                replyGrowth.shown = measured
                return
            }
            val delta = measured - shown
            replyGrowth.shown = measured
            if (delta != 0) {
                val growthItem = messageListState.layoutInfo.visibleItemsInfo.firstOrNull { it.key == replyGrowth.key }
                if (shouldCompensateReplyGrowth(growthItem?.index, messageListState.firstVisibleItemIndex)) {
                    androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
                    val consumed = messageListState.dispatchRawDelta(delta.toFloat())
                    if (pointerHolding && delta > 0 && consumed > 0f) followLatest = false
                }
            }
        }
        var arrival = -1
        replyGrowth.measurements.collect { (block, measured) ->
            if (block != arrival) {
                // The motion of the block before this one ends with it.
                arrival = block
                follower?.cancel()
                follower = null
            }
            val shown = replyGrowth.shown
            if (measured < 0) return@collect
            if (shown < 0) {
                replyGrowth.shown = measured
                return@collect
            }
            if (measured == shown) return@collect
            val following = isViewportFollowing(
                followLatest = followLatest,
                pointerHolding = pointerHolding,
                isScrollInProgress = messageListState.isScrollInProgress,
                automaticScroll = automaticScroll,
            )
            if (!following) { hold(); return@collect }
            if (measured < shown) {
                replyGrowth.shown = measured
                return@collect
            }
            if (follower?.isActive == true) return@collect
            follower = launch {
                val motion = ReplyFollower(replyGrowth.shown.toFloat())
                var last = androidx.compose.runtime.withFrameNanos { it }
                while (true) {
                    val now = androidx.compose.runtime.withFrameNanos { it }
                    val dt = ((now - last) / 1e9f).coerceIn(0.001f, 0.05f)
                    last = now
                    if (!isViewportFollowing(followLatest, pointerHolding, messageListState.isScrollInProgress, automaticScroll)) {
                        follower = null
                        hold()
                        break
                    }
                    val shownNow = motion.step(replyGrowth.measured, dt) ?: run {
                        replyGrowth.shown = replyGrowth.measured
                        null
                    } ?: break
                    replyGrowth.shown = shownNow
                }
            }
        }
    }
    // Older history arrives ahead of the reader: scrolling up to within a few
    // items of the oldest one loaded fetches the next page, so it is there by
    // the time it is reached. Pages go on at the top, out of view, and the
    // list keeps its place, so what is on screen does not move.
    LaunchedEffect(thread.id, historyState.hasMore, historyState.error, historyState.loading, historyState.loadedPages) {
        snapshotFlow {
            val info = messageListState.layoutInfo
            val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: -1
            val nearOldest = info.totalItemsCount > 0 && lastVisible >= info.totalItemsCount - HISTORY_PREFETCH_DISTANCE
            val pagingVisible = info.visibleItemsInfo.any { it.key == HISTORY_PAGING_KEY }
            nearOldest to pagingVisible
        }.distinctUntilChanged().collect { (nearOldest, pagingVisible) ->
            if (historyState.loading) return@collect
            if ((nearOldest && historyState.hasMore) || (pagingVisible && historyState.error != null)) vm.older(thread.id)
        }
    }
    // Older history loads only when scrolled up to it (the effect above); a
    // conversation opened at the bottom keeps just its newest page, instead of
    // fetching page after page in the background and redrawing each time.
    val attachment = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let {
            runCatching {
                context.contentResolver.takePersistableUriPermission(it, android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            vm.upload(it, thread.id)
        }
    }
    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(6)) { uris ->
        if (uris.isNotEmpty()) vm.uploadImages(uris, thread.id)
    }
    LaunchedEffect(thread.id) {
        text = vm.loadDraft(thread.id)
        draftLoaded = true
    }
    LaunchedEffect(thread.id, connection) {
        if (connection == ConnectionState.Online && backendHasThreadSettings(thread.backend)) vm.loadSettings(thread.id)
    }
    val mobileRunning = isMobileRunningStatus(executionStatus); val turnBusy = isTurnBusyStatus(executionStatus)
    val messageFooters = remember(displayMessages, usageState[thread.id], turnBusy) {
        messageUsageFooters(displayMessages, usageState[thread.id], turnBusy, thread.backend)
    }
    val agentAccountStates by vm.agentAccounts.collectAsState()
    val accountSwitching = thread.backend == "claude" && agentAccountStates["claude"]?.switching == true
    val taskExecuting = isRunningStatus(executionStatus) || mobileRunning
    val hasUploadingAttachment = threadAttachments.any { it.state == "uploading" }
    val uploadedAttachments = threadAttachments.filter { it.state == "uploaded" }
    val hasAntigravityQueue = thread.backend == "antigravity" && queued.any { it.state in setOf("desktop_queued", "pending") }
    val queueModeActive = shouldOfferQueueSendToggle(thread.backend, executionStatus, hasAntigravityQueue)
    val codexOpenAnswer = pendingCodexQuestion?.questions?.singleOrNull()?.takeIf { thread.backend == "codex" }
    val submitInstruction: (Boolean) -> Boolean = { sendNow ->
        if (hermesImageCannotSteer(thread.backend, turnBusy, sendNow, uploadedAttachments)) {
            android.widget.Toast.makeText(context, "Hermes 运行中请使用排队发送图片", android.widget.Toast.LENGTH_LONG).show()
            false
        } else when {
            // Codex waiting on one question: what is typed is the answer. As a
            // queued message it waited for the turn, which waits on the answer,
            // and never went (reported 2026-12-10).
            codexOpenAnswer != null && uploadedAttachments.isEmpty() && text.isNotBlank() ->
                vm.answerCodexQuestion(thread, codexOpenAnswer, text.trim())
            !queueModeActive -> vm.send(thread.id, thread.title, text, uploadedAttachments)
            sendNow -> vm.steer(thread.id, thread.title, text, uploadedAttachments)
            else -> vm.queue(thread.id, thread.title, text, uploadedAttachments)
        }
    }
    val openThreadSettings: () -> Unit = {
        settings = true
        if (thread.backend == "codex") vm.capabilities()
        if (backendHasThreadSettings(thread.backend)) vm.loadSettings(thread.id, refresh = thread.backend == "antigravity")
    }
    val shownDurationMs = (if (thread.backend == "claude" || thread.backend == "pi") lastTurnDurationFromHistory(displayMessages) else null) ?: turnDuration?.durationMs ?: 0L
    val studioSpeedText = outputSpeed?.let { "最近请求${outputSpeedLabel(it)}" } ?: liveTextRate
    Scaffold(Modifier.sharedThreadCard(thread.id), containerColor = Paper, topBar = {
        Column(Modifier.fillMaxWidth().background(if (ChatLayout) Paper else SurfaceBase).statusBarsPadding()) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (!CodexLayout) IconButton(back, Modifier.size(48.dp)) {
                    if (ChatLayout) Icon(Icons.AutoMirrored.Filled.ArrowBackIos, "返回", Modifier.size(20.dp), tint = Ink)
                    else Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回", tint = Ink)
                }
                // WeChat's title bar is the name alone, centered. The line with
                // the connection and the model stays folded until the title is
                // tapped; a small light after the title tells the state meanwhile.
                if (CodexLayout) {
                    Spacer(Modifier.width(10.dp))
                    Icon(Icons.Outlined.Folder, null, Modifier.size(19.dp), tint = Ink)
                    Spacer(Modifier.width(10.dp))
                } else if (!ChatLayout) { AgentLogo(thread.backend, 24.dp); Spacer(Modifier.width(8.dp)) }
                Box(
                    Modifier.weight(1f).then(
                        if (ChatLayout || CodexLayout) Modifier.clickable(interactionSource = null, indication = null) { haptics.tick(); headerDetails = !headerDetails }
                            .semantics { contentDescription = if (headerDetails) "收起连接和模型" else "显示连接和模型" }
                        else Modifier
                    ),
                    contentAlignment = if (ChatLayout) Alignment.Center else Alignment.CenterStart,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            thread.title,
                            Modifier.weight(1f, fill = false).sharedThreadTitle(thread.id),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            style = if (ChatLayout) MaterialTheme.typography.titleMedium.copy(fontSize = 17.sp) else MaterialTheme.typography.titleMedium,
                            fontWeight = if (ChatLayout || CodexLayout) FontWeight.Medium else FontWeight.SemiBold,
                            color = Ink,
                        )
                        ProjectTag(thread.id)
                        if (isMuted) {
                            Spacer(Modifier.width(5.dp))
                            Icon(Icons.Outlined.NotificationsOff, "已关闭更新提醒", Modifier.size(15.dp), tint = Muted.copy(alpha = 0.75f))
                        }
                        if (ChatLayout || CodexLayout) { Spacer(Modifier.width(6.dp)); HeaderLight(connection, taskStatus) }
                    }
                }
                val collaborationLabel = when (currentSettings.modeSyncState) {
                    "pending" -> if (currentSettings.desiredCollaborationMode == "plan") "计划待同步" else "执行待同步"
                    "failed" -> "模式同步失败"
                    else -> if (currentSettings.effectiveCollaborationMode == "plan") "计划" else null
                }
                if (collaborationLabel != null) {
                    Spacer(Modifier.width(6.dp))
                    Text(
                        collaborationLabel,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.Bold,
                        color = when (currentSettings.modeSyncState) { "pending" -> Warm; "failed" -> Danger; else -> Accent },
                    )
                }

                Box {
                    IconButton({ more = true }, Modifier.size(48.dp)) { Icon(if (ChatLayout || CodexLayout) Icons.Default.MoreHoriz else Icons.Default.MoreVert, "更多", tint = Ink) }
                    DropdownMenu(more, { more = false }) {
                    DropdownMenuItem(
                        { Text(if (isMuted) "开启更新提醒" else "不再提醒更新") },
                        {
                            val nextMuted = !isMuted
                            vm.setThreadMuted(thread.id, nextMuted)
                            more = false
                            vm.showToast(if (nextMuted) "已关闭此对话的更新提醒" else "已开启此对话的更新提醒")
                        },
                        leadingIcon = {
                            Icon(if (isMuted) Icons.Filled.NotificationsActive else Icons.Outlined.NotificationsOff, null)
                        },
                    )
                    DropdownMenuItem({ Text("Token 用量") }, { showTokenUsage = true; more = false }, leadingIcon = { Icon(Icons.Default.BarChart, null) })
                    if (thread.backend == "codex" || thread.backend == "claude") {
                        val mode = if (thread.backend == "claude") claudePermissionValue(activeMode) else activeMode.ifBlank { "manual" }
                        val label = permissionModeOptions(thread.backend).firstOrNull { it.id == mode }?.label
                        DropdownMenuItem({ Text(label?.let { "权限 · $it" } ?: "权限模式") },
                            { more = false; openThreadSettings() }, leadingIcon = { Icon(Icons.Default.Security, null) })
                    }
                    if (thread.backend == "antigravity") {
                        DropdownMenuItem({ Text("重新同步对话") }, { vm.open(thread.id); more = false }, leadingIcon = { Icon(Icons.Default.Refresh, null) })
                    }
                    // Claude Code and Antigravity expose none of Codex's context/fork ops.
                    if (thread.backend == "codex") {
                        DropdownMenuItem({ Text("Codex 运行方式") }, { more = false; showCodexDriver = true },
                            leadingIcon = { Icon(Icons.Default.Devices, null) })
                        DropdownMenuItem({ Text("整理上下文") }, { vm.compact(thread.id); more = false }, leadingIcon = { Icon(Icons.Default.Compress, null) })
                        DropdownMenuItem({ Text("分叉任务") }, { vm.fork(thread.id); more = false }, leadingIcon = { Icon(Icons.Default.CallSplit, null) })
                    }
                    if (thread.backend != "antigravity") {
                    DropdownMenuItem({ Text("重命名") }, { rename = true; more = false }, leadingIcon = { Icon(Icons.Default.Edit, null) })
                    DropdownMenuItem({ Text(if (thread.archived) "取消归档" else "归档") }, {
                        val archiving = !thread.archived
                        vm.archive(thread.id, archiving, thread.title); more = false
                        // The computer confirms (or says why not) a moment later; go back to the list meanwhile.
                        if (archiving) { vm.showToast("正在归档「${thread.title.take(20)}」…"); back() }
                    }, leadingIcon = { Icon(Icons.Default.Archive, null) })
                    }
                    }
                }
            }
            // Felt, not only seen: a turn ends, fails, or the computer needs you.
            var lastStatus by remember(thread.id) { mutableStateOf(taskStatus) }
            LaunchedEffect(taskStatus) {
                val before = lastStatus; lastStatus = taskStatus
                if (before == taskStatus || isMuted) return@LaunchedEffect
                when {
                    isWaitingStatus(taskStatus) && !isWaitingStatus(before) -> haptics.attention()
                    isRunningStatus(before) && (taskStatus.contains("fail", true) || taskStatus.contains("error", true)) -> haptics.reject()
                    isRunningStatus(before) && isCompletedThreadStatus(taskStatus) && thread.id !in stopConfirmedThreads -> haptics.confirm()
                }
            }
            AnimatedVisibility(
                visible = !(ChatLayout || CodexLayout) || headerDetails,
                enter = expandVertically(KhMotion.sizeSpring, expandFrom = Alignment.Top) + fadeIn(tween(160)),
                exit = shrinkVertically(tween(180), shrinkTowards = Alignment.Top) + fadeOut(tween(120)),
            ) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 34.dp)
                    .clickable(onClick = openThreadSettings)
                    .padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ConnectionBadge(connection, connectionStatus)
                Spacer(Modifier.width(10.dp))
                Text(
                    when (thread.backend) {
                        "claude" -> claudeSettingsSummary(currentSettings, claudeModels)
                        "pi" -> "Pi · " + shortModelName(thread.model.substringAfter('/')).ifBlank { "默认模型" }
                        "antigravity" -> "反重力 · " + antigravityModelLabel(currentSettings, thread.model).ifBlank { "电脑上的模型设置" }
                        "dsh" -> "DeepSeek · " + shortModelName(thread.model.substringAfter('/')).ifBlank { "电脑上的模型设置" }
                        "hermes" -> "Hermes · " + hermesModelLabel(currentSettings.model ?: thread.model)
                        else -> taskSettingsSummary(currentSettings, caps)
                    },
                    Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    color = if (ChatLayout) Muted else Accent,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = if (ChatLayout) FontWeight.Normal else FontWeight.SemiBold,
                )
                if (thread.backend == "dsh") {
                    TextButton(
                        onClick = { dshAnswerOpen = true; vm.loadDshPending(thread.id) },
                        contentPadding = PaddingValues(horizontal = 6.dp),
                        modifier = Modifier.height(30.dp),
                    ) { Text("回答", color = if (ChatLayout) Muted else Accent, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold) }
                }
                // Sent, not yet answered by the computer: say so until the result dialog.
                if (switching) {
                    CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = Accent)
                    Spacer(Modifier.width(6.dp))
                    Text("切换中…", color = Accent, style = MaterialTheme.typography.labelMedium, maxLines = 1)
                    Spacer(Modifier.width(4.dp))
                }
                Icon(Icons.Default.ExpandMore, "设置模型、强度和速度", Modifier.size(20.dp), tint = if (ChatLayout) Muted else Accent)
                AnimatedVisibility(
                    visible = showTaskStatusInToolbar(taskStatus),
                    enter = fadeIn(tween(160)) + scaleIn(KhMotion.pop(), initialScale = 0.7f),
                    exit = fadeOut(tween(140)),
                ) {
                    Row { Spacer(Modifier.width(10.dp)); StatusBadge(taskStatus) }
                }
                if (!taskExecuting && shownDurationMs > 0L) {
                    Spacer(Modifier.width(8.dp))
                    Text(
                        "本轮 ${formatTurnDuration(shownDurationMs)}",
                        color = Muted,
                        style = MaterialTheme.typography.labelSmall,
                        maxLines = 1,
                    )
                }
            }
            }
            studioSpeedText?.let { speed ->
                Text(speed, Modifier.fillMaxWidth().clickable { showTokenUsage = true }.padding(horizontal = 14.dp, vertical = 3.dp),
                    color = Muted, style = MaterialTheme.typography.labelSmall, maxLines = 1)
            }
            // Cached messages are already usable. Keep the background latest
            // page refresh invisible instead of making the header look like a
            // blocking reload every time the user re-enters a task.
            // No banner while opening: the empty conversation already shows one loading state.
            // Kept up while the prompt is known, so a brief status flicker cannot drop
            // the answer being typed.
            UploadIssueBar(vm)
            ComputerLockedBar(vm, thread.connectorId)
            // Drops in from the top when the computer starts waiting for you.
            pendingCodexQuestion?.let { pending ->
                Surface(color = P.waitingChip, modifier = Modifier.fillMaxWidth()) {
                    Row(Modifier.padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.NotificationsActive, null, Modifier.size(20.dp), tint = Warm)
                        Spacer(Modifier.width(8.dp))
                        Column(Modifier.weight(1f)) {
                            Text("等待你回答${if (pending.questions.size > 1) " · ${pending.questions.size} 个问题" else ""}", style = MaterialTheme.typography.labelMedium, color = Ink)
                            Text(pending.questions.first().question, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = Muted)
                        }
                        TextButton({ showQuestionCard() }) { Text("回答") }
                    }
                }
            }
            AnimatedVisibility(
                // A DSH or Codex Desktop approval answered here folds away at once (promptAnswered).
                visible = (isDesktopApprovalStatus(taskStatus) && !((thread.backend == "dsh" || thread.backend == "codex") && thread.waiting?.kind == "permission" && promptAnswered))
                    || (((thread.backend == "claude" && isWaitingThreadStatus(taskStatus)) || thread.waiting != null) && !promptAnswered),
                enter = expandVertically(KhMotion.sizeSpring, expandFrom = Alignment.Top) + fadeIn(tween(180)) + slideInVertically(KhMotion.offsetSpring) { -it / 3 },
                exit = shrinkVertically(tween(200), shrinkTowards = Alignment.Top) + fadeOut(tween(150)),
            ) {
                // DSH and Codex Desktop approvals carry their tool, title and
                // decision buttons so the user can approve/deny from the phone;
                // fallback stays clear when no live card details are attached.
                val phoneApproval = thread.waiting?.takeIf { (thread.backend == "dsh" || thread.backend == "codex") && it.kind == "permission" }
                val projectThreads by vm.threads.collectAsState()
                val waitingProject = waitingProjectThreads(thread.id, projectThreads, liveStatuses)
                DesktopWaitingBanner(
                    if (isDesktopApprovalStatus(taskStatus)) {
                        when {
                            phoneApproval != null && thread.backend == "dsh" -> "DeepSeek 正在等待批准"
                            phoneApproval != null -> "${phoneApproval.tool.ifBlank { "Codex" }} 正在等待批准"
                            else -> "电脑端正在等待批准，请在电脑上处理。"
                        }
                    } else thread.note,
                    if (isDesktopApprovalStatus(taskStatus)) phoneApproval else thread.waiting, thread.id in answering,
                    backend = thread.backend,
                    threads = waitingProject,
                    // Codex Desktop has no link to open one task; the banner says to answer there.
                    open = if (thread.backend == "claude") ({ vm.openOnDesktop(thread.id) }) else null,
                    readOptions = if (thread.backend == "claude" && (taskStatus.equals("desktop_waiting", true) || isClaudeProjectThread(thread.id) && thread.note != "PR 等你查看")) ({ vm.readDesktopPrompt(thread.id).join() }) else null,
                    // A Project thread may just as well wait for a plain reply.
                    readHint = if (isClaudeProjectThread(thread.id)) "可以直接回复。要批准的话，先读取内容" else "选项在电脑上，读过来就能在手机上选",
                    answer = { choice, answers, feedback ->
                        // A DSH question (uq:<call>) is answered through DSH's own API with
                        // every page's answer; clicking the desktop card took only the
                        // first option and failed on cards with several questions.
                        val waiting = thread.waiting
                        if (thread.backend == "dsh" && (waiting == null || !waiting.requestId.startsWith("uq:") || answers.isNullOrEmpty())) vm.answerDshQuestion(thread.id, choice, answers, waiting?.requestId)
                        else waiting?.let { vm.answerOnDesktop(thread.id, it.requestId, choice, answers, feedback) }
                    },
                )
            }
            HorizontalDivider(color = Divider.copy(alpha = 0.5f))
        }
    }, bottomBar = {
        Column(Modifier.fillMaxWidth().background(if (ChatLayout) P.surfaceAlt else SurfaceBase).windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))) {
            HorizontalDivider(color = Divider.copy(alpha = 0.5f))
            Column(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 5.dp)) {
            // Hermes commands run by its gateway: a plain one is sent at once,
            // one that takes words asks for them first.
            if (thread.backend == "hermes" && text.isBlank()) HermesCommandChips { command ->
                vm.send(thread.id, thread.title, command, emptyList())
                requestJumpToLatest()
            }
            if (threadAttachments.isNotEmpty()) {
                Column(Modifier.fillMaxWidth().padding(bottom = 6.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    threadAttachments.forEach { item ->
                        AttachmentChip(
                            item = item,
                            remove = { vm.removeAttachment(thread.id, item.id) },
                            open = { previewAttachment = item },
                        )
                    }
                }
            }
            queued.firstOrNull()?.let { first ->
                val steering by vm.steeringQueuedIds.collectAsState()
                val steerableQueued = queued.filter { it.canSteer(thread.backend, turnBusy) }
                val steeringHere = queued.any { it.id in steering }
                val steer: (List<QueuedInstruction>) -> Unit = { items ->
                    haptics.tick()
                    vm.steerQueued(thread.id, items.map { it.id })
                }
                val compatibility by vm.connectorCompatibility.collectAsState()
                val selectedComputer by vm.selectedConnectorId.collectAsState()
                val connectorVersion = (thread.connectorId?.takeIf(String::isNotBlank) ?: selectedComputer)?.let { compatibility[it]?.version }
                val sendViaWindow: (QueuedInstruction) -> Unit = { item ->
                    haptics.tick()
                    vm.steerQueued(thread.id, listOf(item.id), viaCodexWindow = true)
                }
                var queuedExpanded by rememberSaveable(thread.id) { mutableStateOf(false) }
                val retryFailedInstruction: (QueuedInstruction) -> Unit = { item ->
                    haptics.tick()
                    vm.retryQueued(
                        threadId = thread.id,
                        title = thread.title,
                        instruction = item,
                        preferQueue = queueModeActive,
                        onDispatched = { requestJumpToLatest() },
                    )
                }
                val antigravity = thread.backend == "antigravity"
                val failure = first.state in setOf("uncertain", "failed")
                val label = when {
                    first.state == "uncertain" -> "需确认"
                    failure -> "发送失败"
                    steeringHere -> "正在发送…"
                    first.codexQueueStatus() != null -> first.codexQueueStatus().orEmpty()
                    first.origin == "desktop" -> "电脑待发"
                    else -> "待发送"
                }
                Surface(
                    Modifier.fillMaxWidth().padding(bottom = 6.dp),
                    color = if (CodexLayout) P.paper else P.surfaceHigh,
                    shape = MaterialTheme.shapes.medium,
                    border = BorderStroke(0.5.dp, Divider),
                ) {
                    Column {
                        Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                            Row(
                                Modifier.weight(1f).heightIn(min = 36.dp).clickable { queuedExpanded = !queuedExpanded },
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(if (failure) Icons.Default.Error else Icons.Default.ScheduleSend, null, Modifier.size(15.dp), tint = if (failure) Danger else Accent)
                                Spacer(Modifier.width(6.dp))
                                Text(label + if (queued.size > 1) " · ${queued.size} 条" else "", style = MaterialTheme.typography.labelMedium, color = if (failure) Danger else Muted)
                            }
                            if (steeringHere) {
                                CircularProgressIndicator(Modifier.padding(horizontal = 10.dp).size(16.dp), color = Accent, strokeWidth = 2.dp)
                            } else if (showQueueSteerAction(queued.size, steerableQueued.size,
                                    firstEligible = first in steerableQueued, expanded = queuedExpanded)) {
                                val action = if (antigravity) "立即发送" else "立即引导"
                                QueueActionIcon(if (antigravity) Icons.AutoMirrored.Filled.Send else Icons.Default.AltRoute,
                                    if (steerableQueued.size > 1) "全部$action" else action) { steer(steerableQueued) }
                            } else if (!queuedExpanded && first.canSendViaCodexWindow(thread.backend, connectorVersion)) {
                                QueueActionText("直接发送") { sendViaWindow(first) }
                            }
                            // A message queued while Codex waits on a question can go as its answer.
                            val answerText = queuedInstructionBody(first).trim()
                            if (codexOpenAnswer != null && !failure && !steeringHere && first.attachments.isEmpty() && answerText.isNotBlank()) {
                                QueueActionIcon(Icons.AutoMirrored.Filled.Reply, "作为回答发送") {
                                    haptics.tick()
                                    if (vm.answerCodexQuestion(thread, codexOpenAnswer, answerText)) vm.removeQueued(thread.id, first.id)
                                }
                            }
                            if (!queuedExpanded && canRetryQueuedInstruction(first)) {
                                QueueActionIcon(Icons.Default.Refresh, "重新发送", first.id !in retryingQueuedIds && !accountSwitching) { retryFailedInstruction(first) }
                            }
                            if (!queuedExpanded && first.state == "failed") {
                                QueueActionIcon(Icons.Default.Close, "关闭发送提示", first.id !in retryingQueuedIds) {
                                    vm.removeQueued(thread.id, first.id)
                                }
                            }
                            QueueActionIcon(if (queuedExpanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                                if (queuedExpanded) "收起待发送" else "展开待发送") { queuedExpanded = !queuedExpanded }
                        }
                        val maxQueueHeight = (androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp.dp * 0.32f).coerceAtMost(300.dp)
                        LazyColumn(Modifier.fillMaxWidth().heightIn(max = maxQueueHeight)) {
                            items(if (queuedExpanded) queued.size else 1, key = { queued[it].id }) { index ->
                                val instruction = queued[index]
                                val viaWindow = instruction.canSendViaCodexWindow(thread.backend, connectorVersion)
                                val reason = instruction.queueHint(viaWindow)
                                val displayText = queuedInstructionBody(instruction)
                                Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp).padding(bottom = 7.dp)) {
                                    if (queuedExpanded) HorizontalDivider(color = Divider.copy(alpha = 0.55f), modifier = Modifier.padding(bottom = 5.dp))
                                    val fullText = Modifier.fillMaxWidth().then(if (queuedExpanded) Modifier else Modifier.clickable { queuedExpanded = true })
                                    if (displayText.isNotBlank()) Text(
                                        displayText, fullText, maxLines = if (queuedExpanded) Int.MAX_VALUE else 2,
                                        overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium, color = Ink,
                                    )
                                    if (instruction.attachments.isNotEmpty()) {
                                        QueuedAttachmentStrip(instruction, queuedExpanded, vm, thread.id,
                                            onLocal = { previewAttachment = it }, onRemote = { previewHistoryImage = it })
                                    }
                                    if (reason != null) Text(reason, Modifier.padding(top = 3.dp),
                                        color = if (instruction.state in setOf("uncertain", "failed")) Danger else Muted,
                                        style = MaterialTheme.typography.bodySmall, maxLines = if (queuedExpanded) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis)
                                    if (queuedExpanded) Row(Modifier.align(Alignment.End), verticalAlignment = Alignment.CenterVertically) {
                                        QueueActionIcon(Icons.Default.ContentCopy, "复制待发送 ${index + 1}") {
                                            copyQueuedText(context, displayText.ifBlank { queuedInstructionDisplay(instruction) })
                                        }
                                        val retrying = instruction.id in retryingQueuedIds || instruction.id in steering
                                        if (canRetryQueuedInstruction(instruction)) {
                                            QueueActionIcon(Icons.Default.Refresh, if (retrying) "重新发送中" else "重新发送 ${index + 1}", !retrying && !accountSwitching) {
                                                retryFailedInstruction(instruction)
                                            }
                                        }
                                        if (instruction in steerableQueued) {
                                            QueueActionIcon(if (antigravity) Icons.AutoMirrored.Filled.Send else Icons.Default.AltRoute,
                                                if (antigravity) "立即发送 ${index + 1}" else "立即引导 ${index + 1}", !steeringHere) {
                                                steer(listOf(instruction))
                                            }
                                        } else if (viaWindow) {
                                            QueueActionText("直接发送", !steeringHere) { sendViaWindow(instruction) }
                                        }
                                        if (instruction.origin != "desktop" || antigravity || instruction.state in setOf("failed", "uncertain")) {
                                            QueueActionIcon(Icons.Default.Close, if (instruction.state in setOf("failed", "uncertain")) "关闭发送提示 ${index + 1}" else "取消待发送 ${index + 1}",
                                                !retrying && instruction.id !in steering) {
                                                vm.removeQueued(thread.id, instruction.id)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        // The Claude desktop refused because its composer held a draft:
                        // offer to clear that draft and send, after a confirmation.
                        val draftBlocked = queued.firstOrNull { thread.backend == "claude" && isDesktopDraftBlocked(it) }
                        var draftClearTarget by remember { mutableStateOf<QueuedInstruction?>(null) }
                        if (draftBlocked != null) {
                            TextButton(
                                onClick = { haptics.tick(); draftClearTarget = draftBlocked },
                                enabled = draftBlocked.id !in retryingQueuedIds && !accountSwitching,
                                contentPadding = PaddingValues(horizontal = 12.dp),
                                modifier = Modifier.padding(bottom = 4.dp).semantics { contentDescription = "清除电脑草稿并发送" },
                            ) {
                                Icon(Icons.AutoMirrored.Filled.Send, null, Modifier.size(15.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("清除电脑草稿并发送", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Medium)
                            }
                        }
                        draftClearTarget?.let { target ->
                            AlertDialog(
                                onDismissRequest = { draftClearTarget = null },
                                title = { Text("清除电脑上的草稿？") },
                                text = { Text("电脑上这个会话的输入框里还有没发出的内容。清除后那段草稿会丢失，然后发送你这条消息。") },
                                confirmButton = {
                                    TextButton({
                                        draftClearTarget = null
                                        vm.retryQueued(
                                            threadId = thread.id,
                                            title = thread.title,
                                            instruction = target,
                                            preferQueue = false,
                                            onDispatched = { requestJumpToLatest() },
                                            replaceDesktopDraft = true,
                                        )
                                    }) { Text("清除并发送", color = Danger) }
                                },
                                dismissButton = { TextButton({ draftClearTarget = null }) { Text("取消") } },
                            )
                        }
                    }
                }
            }
            val canSend = (text.isNotBlank() || uploadedAttachments.isNotEmpty()) && !hasUploadingAttachment && !accountSwitching
            if (stopping) Text("正在停止…", color = Muted, style = MaterialTheme.typography.labelMedium)
            if (accountSwitching) Text("电脑正在切换 Claude 账号，草稿已保留", color = Muted, style = MaterialTheme.typography.labelMedium)
            // Running (or Antigravity has queued messages) and something to send: choose how it goes.
            AnimatedVisibility(
                visible = queueModeActive && canSend,
                enter = expandVertically(KhMotion.sizeSpring) + fadeIn(tween(160)),
                exit = shrinkVertically(tween(160)) + fadeOut(tween(120)),
            ) {
                SendModeToggle(steerMode, Modifier.padding(start = 44.dp, top = 2.dp)) { haptics.tick(); steerMode = it }
            }
            if (CodexLayout) {
                val sendNow = queueModeActive && steerMode
                val modelLabel = when (thread.backend) {
                    "claude" -> claudeSettingsSummary(currentSettings, claudeModels)
                    "pi" -> shortModelName(thread.model.substringAfter('/')).ifBlank { "默认模型" }
                    "antigravity" -> antigravityModelLabel(currentSettings, thread.model).ifBlank { "电脑上的模型" }
                    "dsh" -> shortModelName(thread.model.substringAfter('/')).ifBlank { "电脑上的模型" }
                    "hermes" -> hermesModelLabel(currentSettings.model ?: thread.model)
                    else -> taskSettingsSummary(currentSettings, caps).split(" · ").take(2).joinToString(" · ")
                }
                CodexComposer(
                    text = text,
                    onTextChange = { value -> text = value; if (draftLoaded) vm.saveDraft(thread.id, value) },
                    hint = if (activeNextSteps.isNotEmpty() && !turnBusy) "输入你的反馈…" else "和 ${LocalAgentName.current} 一起工作",
                    model = modelLabel,
                    modelEnabled = true,
                    openModel = openThreadSettings,
                    attachmentEnabled = !hasUploadingAttachment,
                    canAttach = true,
                    chooseImage = { imagePicker.launch(androidx.activity.result.PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                    chooseFile = { attachment.launch(arrayOf("*/*")) },
                    busy = queueModeActive,
                    showStop = turnBusy && !stopping,
                    queue = queueModeActive && !sendNow,
                    canSend = canSend,
                    stop = { haptics.tick(); vm.stop(thread.id) },
                    send = {
                        val accepted = submitInstruction(sendNow)
                        if (accepted) {
                            vm.clearAttachments(thread.id); vm.clearDraft(thread.id); text = ""; requestJumpToLatest()
                        }
                    },
                )
            } else Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.Bottom) {
                // One compact "+" for pictures and files, leaving the width to the text.
                // The chat layout puts it at the end, where a chat app has it.
                var attachMenu by remember { mutableStateOf(false) }
                val attachButton: @Composable () -> Unit = { Box {
                    IconButton({ attachMenu = true }, enabled = !hasUploadingAttachment, modifier = Modifier.size(40.dp)) {
                        if (ChatLayout) Icon(Icons.Outlined.AddCircleOutline, "添加图片或文件", Modifier.size(28.dp), tint = Ink)
                        else Icon(Icons.Default.Add, "添加图片或文件", tint = Accent)
                    }
                    DropdownMenu(attachMenu, { attachMenu = false }) {
                        DropdownMenuItem(
                            { Text("图片") },
                            { attachMenu = false; imagePicker.launch(androidx.activity.result.PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                            leadingIcon = { Icon(Icons.Outlined.Image, null, tint = Accent) },
                        )
                        DropdownMenuItem(
                            { Text("文件") },
                            { attachMenu = false; attachment.launch(arrayOf("*/*")) },
                            leadingIcon = { Icon(Icons.Default.AttachFile, null, tint = Accent) },
                        )
                    }
                } }
                if (!ChatLayout) { attachButton(); Spacer(Modifier.width(2.dp)) }
                // WeChat's input is a low white box, about 40 dp. The Material
                // field cannot go below 56 dp, so the chat layout draws its own.
                if (ChatLayout) androidx.compose.foundation.text.BasicTextField(
                    value = text,
                    onValueChange = {
                        text = it
                        if (draftLoaded) vm.saveDraft(thread.id, it)
                    },
                    modifier = Modifier.weight(1f).semantics { contentDescription = "输入消息" },
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = Ink, lineHeight = 22.sp),
                    cursorBrush = androidx.compose.ui.graphics.SolidColor(Accent),
                    minLines = 1,
                    maxLines = 4,
                    decorationBox = { field ->
                        Box(
                            Modifier.fillMaxWidth().heightIn(min = 40.dp).background(Color.White, RoundedCornerShape(4.dp)).padding(horizontal = 10.dp, vertical = 9.dp),
                            contentAlignment = Alignment.CenterStart,
                        ) { field() }
                    },
                ) else OutlinedTextField(
                    value = text,
                    onValueChange = {
                        text = it
                        if (draftLoaded) vm.saveDraft(thread.id, it)
                    },
                    modifier = Modifier.weight(1f).heightIn(min = 44.dp),
                    shape = RoundedCornerShape(if (ChatLayout) 4.dp else 20.dp),
                    placeholder = { if (!ChatLayout) Text(if (activeNextSteps.isNotEmpty() && !turnBusy) "直接输入你的反馈…" else if (turnBusy) "输入下一条指令…" else "输入消息…", color = Muted.copy(alpha = 0.7f), style = MaterialTheme.typography.bodyMedium) },
                    minLines = 1,
                    maxLines = 4,
                    colors = if (ChatLayout) OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = Color.White, unfocusedContainerColor = Color.White,
                        focusedBorderColor = Color.Transparent, unfocusedBorderColor = Color.Transparent, cursorColor = Accent,
                    ) else OutlinedTextFieldDefaults.colors(),
                )
                Spacer(Modifier.width(6.dp))
                // While a turn runs, one send button does what the mode above
                // the input says: queue it for after this turn (default), or
                // hand it to the current turn right away.
                val sendNow = queueModeActive && steerMode
                val sendPress = remember { androidx.compose.foundation.interaction.MutableInteractionSource() }
                val sendPressed by sendPress.collectIsPressedAsState()
                val sendScale by animateFloatAsState(if (sendPressed) 0.86f else 1f, KhMotion.pop(), label = "send-press")
                val sendColor by animateColorAsState(if (queueModeActive && !sendNow) Warm else Accent, tween(220), label = "send-color")
                val submit = {
                    if (canSend) {
                        val accepted = submitInstruction(sendNow)
                        if (accepted) {
                            vm.clearAttachments(thread.id)
                            vm.clearDraft(thread.id)
                            text = ""
                            requestJumpToLatest()
                        }
                    }
                }
                // Keep Send at the right edge when a running status arrives.
                // Appending Stop there could turn a tap on Send into Stop.
                AnimatedVisibility(
                    visible = turnBusy && !stopping,
                    enter = fadeIn(tween(160)) + scaleIn(KhMotion.pop(), initialScale = 0.5f),
                    exit = if (stopping) androidx.compose.animation.ExitTransition.None else fadeOut(tween(120)) + scaleOut(tween(160), targetScale = 0.6f),
                ) {
                    Row {
                        OutlinedIconButton(
                            onClick = { haptics.tick(); vm.stop(thread.id) },
                            shape = CircleShape,
                            border = BorderStroke(1.dp, Danger.copy(alpha = 0.6f)),
                            modifier = Modifier.size(36.dp),
                        ) { Icon(Icons.Default.Stop, "停止", Modifier.size(17.dp), tint = Danger) }
                        Spacer(Modifier.width(4.dp))
                    }
                }
                if (ChatLayout) {
                    // Keep attachments available after typing, including while
                    // another turn is running and the send action queues a message.
                    attachButton()
                    if (canSend) Button(
                        onClick = submit,
                        shape = RoundedCornerShape(4.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Accent, contentColor = Color.White),
                        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 14.dp),
                        modifier = Modifier.height(36.dp).padding(bottom = 2.dp),
                    ) { Text(if (queueModeActive && !sendNow) "排队" else "发送", fontSize = 15.sp) }
                } else FilledIconButton(
                    interactionSource = sendPress,
                    onClick = {
                        if (canSend) {
                            val accepted = submitInstruction(sendNow)
                            if (accepted) {
                                vm.clearAttachments(thread.id)
                                vm.clearDraft(thread.id)
                                text = ""
                                // A new instruction always brings the latest into view.
                                requestJumpToLatest()
                            }
                        }
                    },
                    enabled = canSend,
                    shape = CircleShape,
                    colors = IconButtonDefaults.filledIconButtonColors(
                        containerColor = sendColor,
                        contentColor = Color.White,
                    ),
                    modifier = Modifier.size(42.dp).graphicsLayer { scaleX = sendScale; scaleY = sendScale },
                ) {
                    AnimatedContent(
                        targetState = turnBusy && !sendNow,
                        transitionSpec = { (fadeIn(tween(160)) + scaleIn(KhMotion.pop(), initialScale = 0.6f)) togetherWith fadeOut(tween(100)) },
                        label = "send-icon",
                    ) { queued ->
                        Icon(
                            if (queued) Icons.Default.ScheduleSend else Icons.Default.Send,
                            when { !turnBusy -> "发送"; sendNow -> "立即发送"; else -> "排队" },
                            Modifier.size(19.dp),
                        )
                    }
                }
            }
            }
        }
    }) { pad ->
        Box(Modifier.fillMaxSize().padding(pad)) {
            // Room under the list for the running-turn indicator. When the turn
            // ends it is kept until the reply arrives (or 1.5 s), then given
            // back slowly: dropping it at once slid the page down just before
            // the reply pushed it up again (2026-12-09). A reply already in when
            // the turn ends (antigravity writes it first) gives the room back
            // when it has finished rising in, in one eased move.
            val latestBlockKey by androidx.compose.runtime.rememberUpdatedState(historyBlocks.lastOrNull()?.key)
            val latestIsReply by androidx.compose.runtime.rememberUpdatedState((historyBlocks.lastOrNull() as? HistoryBlock.Single)?.item?.type == "agentMessage")
            val keepExecutingRoom by androidx.compose.runtime.produceState(taskExecuting, taskExecuting) {
                if (taskExecuting) { value = true; return@produceState }
                // A reply still rising in keeps the room until it is all shown,
                // then the page settles once: given back while the text still
                // pushed the page up, the two met and the text slid back a
                // little (2026-12-13).
                suspend fun untilReplyShown() {
                    kotlinx.coroutines.withTimeoutOrNull(300) { snapshotFlow { replyGrowing }.first { it } }
                    kotlinx.coroutines.withTimeoutOrNull(4_000) { snapshotFlow { replyGrowing }.first { !it } }
                }
                if (latestIsReply) {
                    untilReplyShown()
                    value = false
                    return@produceState
                }
                val keyAtEnd = latestBlockKey
                kotlinx.coroutines.withTimeoutOrNull(1_500) {
                    snapshotFlow { latestBlockKey }.first { it != keyAtEnd }
                }
                if (latestIsReply) untilReplyShown()
                value = false
            }
            // The room is the list's bottom padding, so changing it moves the
            // whole page. Scrolled up, the page sank by it when the turn ended
            // (user 2026-12-10, "生成时控制住位置…还是会抖动"): each frame of the
            // change is now matched by a scroll of the same amount, in the same
            // frame, so what is being read stays put.
            val roomDensity = LocalDensity.current
            val roomTarget = with(roomDensity) { (if (keepExecutingRoom) 66.dp else 10.dp).toPx() }
            var roomPx by remember { mutableFloatStateOf(roomTarget) }
            LaunchedEffect(keepExecutingRoom) {
                val spec: androidx.compose.animation.core.AnimationSpec<Float> =
                    if (keepExecutingRoom) KhMotion.element() else tween(420, easing = androidx.compose.animation.core.FastOutSlowInEasing)
                androidx.compose.animation.core.Animatable(roomPx).animateTo(roomTarget, spec) {
                    val delta = value - roomPx
                    roomPx = value
                    if (delta != 0f && !isViewportFollowing(followLatest, pointerHolding, messageListState.isScrollInProgress, automaticScroll)) {
                        androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
                        messageListState.dispatchRawDelta(delta)
                    }
                }
            }
            val executingRoom = with(roomDensity) { roomPx.toDp() }
            val railTab = backendTab(thread.backend)
            val railWidth = when (railTab) { "claude", "antigravity" -> 20.dp; "codex" -> 16.dp; else -> 0.dp }
            // Centred over a fixed room: following the running-turn room made
            // it slide down each time a turn ended (2026-12-10).
            if (railWidth > 0.dp) QuotaRail(vm, railTab, caps, railWidth, Modifier.align(Alignment.CenterStart).padding(bottom = 66.dp), model = currentSettings.model ?: thread.model)
            run {
                // The newest block, of any kind, shows its height through replyGrowth.
                // One that has just arrived (a key not seen before in this
                // conversation, or a fresh reply about to be typed out) starts with
                // no height and rises in. A reply can first come as an empty block
                // and get its text a moment later; at full height at once, that
                // empty block was a 49 px jump (2026-12-09).
                // What the user sends is shown whole at once: rising in at the
                // reply's pace made sending feel slow (user 2026-12-09, "不跟手").
                val newest = historyBlocks.lastOrNull()
                val ownMessage = (newest as? HistoryBlock.Single)?.item?.type.let { it == "userMessage" || it == "queuedInstruction" }
                val justArrived = newest != null && !ownMessage && (
                    (seenHistoryKeys.isNotEmpty() && newest.key !in seenHistoryKeys) ||
                        (newest as? HistoryBlock.Single)?.item?.let(::typewriterUnrollsFromStart) == true
                    )
                replyGrowth.reset(newest?.key, justArrived)
            }
            LazyColumn(
                Modifier
                    .fillMaxSize()
                    .padding(start = railWidth)
                    .pointerInput(thread.id) {
                        awaitPointerEventScope {
                            try {
                                while (true) {
                                    val event = awaitPointerEvent(androidx.compose.ui.input.pointer.PointerEventPass.Initial)
                                    val holding = event.changes.any { it.pressed }
                                    if (pointerHolding != holding) {
                                        pointerHolding = holding
                                        if (holding) jumpJob?.cancel()
                                    }
                                }
                            } finally {
                                pointerHolding = false
                            }
                        }
                    },
                state = messageListState,
                reverseLayout = true,
                contentPadding = androidx.compose.foundation.layout.PaddingValues(
                    start = if (CodexLayout) 12.dp else if (ChatLayout) (if (railWidth > 0.dp) 0.dp else 10.dp) else if (railWidth > 0.dp) 4.dp else 12.dp,
                    top = 10.dp,
                    end = if (CodexLayout) 16.dp else if (ChatLayout) 10.dp else 12.dp,
                    bottom = executingRoom,
                ),
                verticalArrangement = Arrangement.spacedBy(if (CodexLayout) 14.dp else 8.dp),
            ) {
                // In this reversed list the first item sits at the bottom: the line for a compaction now running.
                if (isCompactingThreadStatus(taskStatus)) item(key = "live-compaction") { LiveCompactionNotice() }
                items(historyBlocks.reversed(), key = { it.key }) { block ->
                    // A reply is typed out (typedReply) and grows a line at a time: no
                    // size spring for it, which made each new chunk swell in. The
                    // newest one reports its height through replyGrowth instead.
                    val replyBlock = (block as? HistoryBlock.Single)?.item?.type == "agentMessage"
                    val sized = when {
                        block.key == replyGrowth.key -> Modifier.showingReplyGrowth(replyGrowth)
                        replyBlock -> Modifier
                        else -> Modifier.animateContentSize(KhMotion.sizeSpring)
                    }
                    // While the newest reply grows, everything above moves with it in
                    // the same frame: a placement spring made those rows trail behind,
                    // and the reply's first lines were drawn over them ("秋雨过程",
                    // 2026-12-13).
                    Box(Modifier.animateItem(fadeInSpec = null, placementSpec = rowPlacement, fadeOutSpec = tween(120)).riseInIfNew(block.key, seenHistoryKeys).then(sized)) {
                    androidx.compose.runtime.CompositionLocalProvider(LocalChatTimeMarks provides chatMarks) {
                    when (block) {
                        is HistoryBlock.Single -> when (block.item.type) {
                            "contextCompaction" -> CompactionNotice(block.item)
                            "modelReroute" -> ModelRerouteNotice(block.item)
                            "claudeWrapUp" -> ClaudeNextStepCard(
                                item = block.item,
                                active = block.item.id in activeNextSteps && !turnBusy,
                                hasDraft = text.isNotBlank(),
                                accountSwitching = accountSwitching,
                            ) { action ->
                                val reply = claudeNextStepReply(text, action, accountSwitching) ?: return@ClaudeNextStepCard false
                                haptics.tick()
                                val accepted = vm.send(thread.id, thread.title, reply, emptyList())
                                if (accepted) requestJumpToLatest()
                                accepted
                            }
                            "sentFiles" -> SentFilesBlock(block.item)
                            "toolImages" -> if (block.item.light) LightDetailsNotice("工具返回的图片留在电脑上", block.item.id in lightFetching, lightProgress[block.item.id]) {
                                vm.fetchLightDetails(thread.id, listOf(block.item))
                            } else MessageBlock(block.item, showGeneratedImages = showGeneratedImagesForItem(block.item.id, previousTurnIds, taskExecuting), tokenUnit = tokenDisplayUnit) { previewHistoryImage = it }
                            "claudeTaskList" -> block.item.taskList?.let {
                                val taskListLive = (taskExecuting || isBackgroundTaskStatus(executionStatus) || isWaitingThreadStatus(taskStatus)) && block.item.id == liveTaskListId
                                ClaudeTaskListCard(block.item, it, taskListLive)
                            }
                            "codexQuestion" -> CodexQuestionCard(block.item.questions, questionAnswers, pendingAnswers, codexAnswerDrafts,
                                skippedIds, skippingIds,
                                if (caps.questionSkip) ({ question, grouped ->
                                    if (grouped) vm.setCodexAnswerDraft(thread.id, question.id, "")
                                    else vm.submitQuestionSkips(thread, listOf(question), mapOf(question.id to ""))
                                }) else null,
                                { question, answer -> vm.answerCodexQuestion(thread, question, answer) },
                                { question, answer -> vm.setCodexAnswerDraft(thread.id, question.id, answer) },
                                { questions -> vm.answerCodexQuestions(thread, questions) },
                                { id -> vm.removeQueued(thread.id, id) },
                                { question, grouped -> editingGroupedAnswer = grouped; editingQuestionId = question.id })
                            else -> MessageBlock(
                                block.item,
                                showGeneratedImages = showGeneratedImagesForItem(block.item.id, previousTurnIds, taskExecuting),
                                usageFooter = messageFooters[block.item.id],
                                tokenUnit = tokenDisplayUnit,
                            ) { previewHistoryImage = it }
                        }
                        is HistoryBlock.ActivityGroup -> ActivityGroupBlock(
                            block.items,
                            active = taskExecuting && block.key == latestActivityGroupKey(historyBlocks),
                            showGeneratedImages = showGeneratedImagesForItem(block.items.first().id, previousTurnIds, taskExecuting),
                            onImageClick = { previewHistoryImage = it },
                            fetchingDetails = block.items.firstOrNull { it.light }?.id in lightFetching,
                            progressPercent = block.items.firstOrNull { it.light }?.id?.let { lightProgress[it] },
                            onFetchDetails = { vm.fetchLightDetails(thread.id, block.items.filter { it.light }) },
                        )
                    }
                    }
                    }
                }
                // Only for older pages above content already shown; a first load has the centre indicator.
                if (historyBlocks.isNotEmpty() || (historyState.threadId == thread.id && historyState.trimmed)) item(key = HISTORY_PAGING_KEY) { HistoryPagingIndicator(historyState) }
            }
            if (taskExecuting || !atLatestContent) {
                LatestContentAnchor(
                    running = taskExecuting && pendingCodexQuestion == null,
                    preview = pendingCodexQuestion?.let { "等待你回答 · ${it.questions.size} 个问题" } ?: latestPreview,
                    onClick = { if (pendingCodexQuestion != null) showQuestionCard() else requestJumpToLatest() },
                    modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 14.dp).semantics {
                        contentDescription = if (pendingCodexQuestion != null) "回答 Codex 的问题" else if (taskExecuting) "跳至最新执行内容并跟随" else "跳至最新内容"
                    },
                )
            }
            // Opening a conversation: animate until the first content arrives,
            // then keep a slim bar while newer content is still being pulled.
            val waitingForFirstContent = historyBlocks.isEmpty() &&
                (historyLoading || syncingFromComputer || historyState.threadId != thread.id)
            AnimatedVisibility(
                visible = waitingForFirstContent,
                modifier = Modifier.fillMaxSize(),
                enter = fadeIn(tween(160)),
                exit = fadeOut(tween(220)),
            ) {
                ConversationLoading(
                    when {
                        connection != ConnectionState.Online -> "正在连接电脑…"
                        syncingFromComputer && !historyLoading -> "电脑正在准备对话记录…"
                        else -> "正在加载对话…"
                    },
                )
            }
            AnimatedVisibility(
                // Only a first load (nothing shown yet) or a sync from the computer;
                // loading older pages has its own indicator at the top of the list.
                visible = !waitingForFirstContent && (syncingFromComputer || (historyLoading && historyState.loadedCount == 0)),
                modifier = Modifier.align(Alignment.TopCenter),
                enter = fadeIn(tween(160)),
                exit = fadeOut(tween(300)),
            ) {
                LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp), color = Accent, trackColor = Color.Transparent, strokeCap = StrokeCap.Round)
            }
            // The rail lies over the messages: it shows only while scrolling (and
            // briefly after), like a chat app's fast scroller, or it hides their text.
            val scrolling = messageListState.isScrollInProgress
            var railShown by remember { mutableStateOf(false) }
            LaunchedEffect(scrolling) { if (scrolling) railShown = true else { delay(2000); railShown = false } }
            AnimatedVisibility(
                visible = userMessageAnchors.isNotEmpty() && railShown,
                modifier = Modifier.align(Alignment.CenterEnd),
                enter = fadeIn(tween(160)),
                exit = fadeOut(tween(400)),
            ) {
                ConversationMessageRail(
                    // At most the newest MESSAGE_RAIL_LIMIT dots, so they stay
                    // far enough apart to tap; older messages are reached by scrolling.
                    anchors = userMessageAnchors.takeLast(MESSAGE_RAIL_LIMIT),
                    activeIndex = activeUserMessageIndex,
                    onSelect = { requestJumpToMessage(it.renderedIndex) },
                    modifier = Modifier.padding(end = 2.dp, top = 12.dp, bottom = 12.dp),
                )
            }
        }
    }
    editingQuestionId?.let { id ->
        val question = historyBlocks.asSequence().filterIsInstance<HistoryBlock.Single>()
            .flatMap { it.item.questions.asSequence() }.firstOrNull { it.id == id }
        if (question == null || id in questionAnswers || id in pendingAnswers) {
            LaunchedEffect(id) { editingQuestionId = null }
        } else CustomCodexAnswer(question, codexAnswerDrafts[id], editingGroupedAnswer, { editingQuestionId = null }) { value ->
            if (editingGroupedAnswer) vm.setCodexAnswerDraft(thread.id, id, value) else vm.answerCodexQuestion(thread, question, value)
            editingQuestionId = null
        }
    }
    // Only this conversation's request; another task's shows as a notification.
    // Closed as soon as it is answered; it comes back only if the computer does not confirm.
    approval?.takeIf { (it.threadId == null || it.threadId == thread.id) && !it.submitting }?.let { request ->
        ApprovalDialog(
            request,
            { vm.approve(false, request.rpcId, request.threadId) },
            { vm.approve(true, request.rpcId, request.threadId) },
            { answers -> vm.approve(answers, request.rpcId, request.threadId) },
            { vm.approve(true, request.rpcId, request.threadId, forSession = true) },
            { vm.approve(true, request.rpcId, request.threadId, always = true) },
        )
    }
    if (settings && thread.backend == "claude") ClaudeSettingsDialog(currentSettings, claudeModels, thread.desktopLive, { settings = false }) { model, effort, permissionMode -> vm.claudeSettings(thread.id, thread.title, model, effort, permissionMode); settings = false }
    else if (settings && thread.backend == "dsh") DshSettingsDialog(currentSettings, dshCatalog, { settings = false }) { model, effort, permission -> vm.dshSettings(thread.id, model, effort, permission); settings = false }
    else if (settings && thread.backend == "hermes") DshSettingsDialog(currentSettings, hermesCatalog, { settings = false }, title = "Hermes 模型与专家会诊", loading = "正在读取 Hermes 模型…") { model, effort, _ -> vm.dshSettings(thread.id, model, effort); settings = false }
    else if (settings && thread.backend == "antigravity") DshSettingsDialog(
        currentSettings, antigravityCatalog, { settings = false }, title = "反重力模型与权限", loading = "正在读取电脑上反重力的设置…",
        riskyPermission = "Turbo", note = "在电脑上的反重力里切换，下一条消息起生效；权限只改这个对话。",
    ) { model, effort, permission -> vm.dshSettings(thread.id, model, effort, permission); settings = false }
    else if (settings && thread.backend == "pi") PiSettingsDialog(vm, thread.id) { settings = false }
    else if (settings) SettingsDialog(caps, currentSettings, { settings = false },
        routeCheck = { model, effort -> ModelRouteSection(vm, thread.id, model, effort) }) { changes -> vm.settings(thread.id, thread.title, changes); settings = false }
    if (dshAnswerOpen) DshAnswerDialog(dshPending, dshPendingLoading, close = { dshAnswerOpen = false }) { option ->
        dshAnswerOpen = false
        vm.answerDsh(thread.id, option)
    }
    LaunchedEffect(thread.id, thread.backend) { if (thread.backend == "claude") { vm.loadSettings(thread.id); if (claudeModels.isEmpty()) vm.backendCapabilities() } }
    LaunchedEffect(settings, thread.id, thread.backend) { if (settings && thread.backend == "claude" && connection == ConnectionState.Online) vm.backendCapabilities(thread.id) }
    if (rename) RenameDialog(thread.title, { rename = false }) { vm.rename(thread.id, it); rename = false }
    if (showCodexDriver && thread.backend == "codex") {
        key(thread.connectorId, thread.id) {
            CodexDriverDialog(vm.repository, thread, close = { showCodexDriver = false })
        }
    }
    if (showTokenUsage) ConversationUsageDialog(thread.id, usageState[thread.id], thread.id in usageLoading, connection == ConnectionState.Online, tokenDisplayUnit,
        textSpeed = liveTextRate ?: messageFooters.values.lastOrNull { it.latestReply }?.textSpeed,
        refresh = { vm.loadConversationUsage(thread.id) }, dismiss = { showTokenUsage = false })
    previewAttachment?.let { AttachmentPreviewDialog(it) { previewAttachment = null } }
    previewHistoryImage?.let { HistoryImagePreviewDialog(it) { previewHistoryImage = null } }
    GlobalMessage(vm)
}

@Composable
private fun QueueActionIcon(icon: ImageVector, label: String, enabled: Boolean = true, onClick: () -> Unit) {
    IconButton(onClick, Modifier.size(36.dp), enabled = enabled) {
        Icon(icon, label, Modifier.size(17.dp), tint = Muted.copy(alpha = if (enabled) 1f else 0.5f))
    }
}

@Composable
private fun QueueActionText(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    TextButton(onClick, Modifier.height(36.dp), enabled = enabled, contentPadding = PaddingValues(horizontal = 10.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = Accent.copy(alpha = if (enabled) 1f else 0.5f))
    }
}

@Composable
private fun QueuedAttachmentStrip(
    item: QueuedInstruction, expanded: Boolean, vm: BridgeViewModel, threadId: String,
    onLocal: (AttachmentUpload) -> Unit, onRemote: (HistoryImage) -> Unit,
) {
    val pictures = item.attachments.withIndex().filter { isQueuedImageAttachment(it.value) }
    if (pictures.isNotEmpty()) {
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(top = 5.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically,
        ) {
            (if (expanded) pictures else pictures.take(1)).forEach { (index, attachment) ->
                key(threadId, item.id, index, attachment) {
                    QueuedPicture(attachment, threadId, item.id, index, expanded, vm, onLocal, onRemote)
                }
            }
            if (!expanded && item.attachments.size > 1) {
                Text(queuedInstructionAttachmentsSummary(item.attachments).orEmpty(), color = Muted, style = MaterialTheme.typography.labelSmall)
            }
        }
    }
    val files = item.attachments.filterNot(::isQueuedImageAttachment)
    if (files.isNotEmpty() && (expanded || pictures.isEmpty())) {
        Text(files.joinToString("、") { it.name.ifBlank { "附件" } }, Modifier.padding(top = 3.dp), color = Muted,
            style = MaterialTheme.typography.bodySmall, maxLines = if (expanded) Int.MAX_VALUE else 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun QueuedPicture(
    attachment: QueuedAttachment, threadId: String, queueId: String, index: Int, expanded: Boolean, vm: BridgeViewModel,
    onLocal: (AttachmentUpload) -> Unit, onRemote: (HistoryImage) -> Unit,
) {
    data class Preview(val bitmap: ImageBitmap? = null, val remote: HistoryImage? = null, val loading: Boolean = true)
    val context = LocalContext.current
    var attempt by remember { mutableIntStateOf(0) }
    val preview by produceState(Preview(), attempt) {
        value = Preview()
        val local = attachment.localUri?.let { withContext(Dispatchers.IO) { decodePreview(context.contentResolver, it, 256) } }
        value = if (local != null) Preview(local, loading = false) else try {
            val remote = vm.repository.loadQueuedImage(threadId, queueId, index)
            Preview(withContext(Dispatchers.Default) { decodeDataUri(remote.data, 256) }, remote, loading = false)
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            Preview(loading = false)
        }
    }
    val bitmap = preview.bitmap
    val name = attachment.name.ifBlank { "图片 ${index + 1}" }
    val label = if (!preview.loading && bitmap == null) "$name，点按重试" else "$name，点击查看"
    Surface(
        Modifier.size(if (expanded) 68.dp else 42.dp).clip(MaterialTheme.shapes.small)
            .clickable(enabled = !preview.loading, onClickLabel = label) {
                val remote = preview.remote
                when {
                    bitmap == null -> attempt++
                    remote != null -> onRemote(remote)
                    else -> onLocal(AttachmentUpload(queueId, name, attachment.localUri.orEmpty(), mimeType = attachment.mimeType, state = "uploaded"))
                }
            },
        shape = MaterialTheme.shapes.small, color = P.thumb,
    ) {
        Box(contentAlignment = Alignment.Center) {
            if (bitmap != null) Image(bitmap, label, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            else if (preview.loading) CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = Muted)
            else Text(name, Modifier.padding(3.dp), color = Muted, maxLines = 2,
                overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelSmall)
        }
    }
}

private fun copyQueuedText(context: android.content.Context, text: String) {
    val clipboard = context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    clipboard.setPrimaryClip(ClipData.newPlainText("khLink 待发送消息", text))
    Toast.makeText(context, "已复制待发送内容", Toast.LENGTH_SHORT).show()
}

@Composable
private fun LatestContentAnchor(
    running: Boolean,
    preview: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val interactionSource = remember { MutableInteractionSource() }
    Surface(
        modifier = modifier.clickable(
            interactionSource = interactionSource,
            indication = null,
            onClick = onClick,
        ).animateContentSize(tween(240)),
        color = (if (running) P.composerRunning else SurfaceBase).copy(alpha = 0.86f),
        shape = if (running) RoundedCornerShape(23.dp) else CircleShape,
        border = BorderStroke(1.dp, if (running) P.composerRunningBorder else Divider.copy(alpha = 0.7f)),
        shadowElevation = if (running) 0.dp else 1.dp,
    ) {
        AnimatedContent(
            targetState = running,
            transitionSpec = { fadeIn(tween(160)) + scaleIn(tween(180)) togetherWith fadeOut(tween(100)) + scaleOut(tween(120)) },
            label = "latest-content-anchor",
        ) { isRunning ->
            if (isRunning) {
                Row(
                    Modifier
                        .widthIn(min = 144.dp, max = 210.dp)
                        .padding(horizontal = 11.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    RunningScanBand()
                    Text(
                        preview,
                        Modifier.weight(1f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        color = P.composerRunningInk,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            } else {
                Box(Modifier.size(40.dp), contentAlignment = Alignment.Center) {
                    Icon(Icons.Default.ArrowDownward, "跳至最新内容", tint = Accent, modifier = Modifier.size(20.dp))
                }
            }
        }
    }
}

/**
 * One line of a reply or command as plain words, for the status pill: Markdown
 * marks showed there as they are ("回复 · **月色** 当日…", 2026-12-13).
 */
internal fun plainPreviewText(text: String): String = stripCodexDirectivesForPreview(text)
    .replace(Regex("!?\\[([^\\]]*)]\\([^)]*\\)"), "$1")
    .replace(Regex("(?m)^\\s{0,3}(?:#{1,6}\\s+|>\\s?|[-*+]\\s+|\\d+[.)]\\s+)"), "")
    .replace(Regex("\\*\\*|__|~~|`+"), "")
    .replace(Regex("\\s+"), " ")
    .trim()

private fun latestExecutionPreview(items: List<HistoryItem>): String {
    // Only what this turn has produced: before its first output, the previous
    // turn's reply is not what is happening now.
    val turn = items.drop(items.indexOfLast { it.type.contains("user", true) } + 1)
    val candidates = turn.filter { it.type !in setOf("userMessage", "queuedInstruction", "claudeTaskList", "contextCompaction") }
    val item = candidates.lastOrNull { it.text.isNotBlank() } ?: candidates.lastOrNull()
    if (item == null) return "正在思考"
    val prefix = when (item.type) {
        "reasoning" -> "思考"
        "plan" -> "计划"
        "commandExecution" -> "命令"
        "fileChange" -> "变更"
        "imageGeneration" -> "生图"
        "imageView" -> "图片"
        "agentMessage" -> "回复"
        "mcpToolCall", "webSearch", "collabAgentToolCall" -> "操作"
        "workflow" -> "Workflow"
        else -> "处理中"
    }
    // Commands and paths keep their characters; prose loses its Markdown marks.
    val detail = if (item.type in setOf("agentMessage", "reasoning", "plan")) plainPreviewText(item.text)
        else item.text.replace(Regex("\\s+"), " ").trim()
    return if (detail.isBlank()) prefix else "$prefix · ${detail.take(18)}"
}

@Composable
private fun ConversationMessageRail(
    anchors: List<UserMessageAnchor>,
    activeIndex: Int,
    onSelect: (UserMessageAnchor) -> Unit,
    modifier: Modifier = Modifier,
) {
    val railHeight = (anchors.size * 24).coerceIn(64, 360).dp
    var lastDragIndex by remember(anchors) { mutableStateOf(-1) }
    fun selectByPosition(y: Float, height: Float) {
        if (anchors.isEmpty() || height <= 0f) return
        val padding = (height * 0.08f).coerceAtMost(18f)
        val fraction = ((y - padding) / (height - padding * 2f)).coerceIn(0f, 1f)
        val index = (fraction * anchors.lastIndex).roundToInt().coerceIn(0, anchors.lastIndex)
        if (index != lastDragIndex) {
            lastDragIndex = index
            onSelect(anchors[index])
        }
    }
    Surface(
        modifier = modifier
            .width(30.dp)
            .height(railHeight)
            .semantics { contentDescription = "对话用户消息导航，共 ${anchors.size} 条" }
            .pointerInput(anchors) {
                detectDragGestures(
                    onDragStart = { position ->
                        lastDragIndex = -1
                        selectByPosition(position.y, size.height.toFloat())
                    },
                    onDrag = { change, _ ->
                        selectByPosition(change.position.y, size.height.toFloat())
                    },
                    onDragEnd = { lastDragIndex = -1 },
                    onDragCancel = { lastDragIndex = -1 },
                )
            },
        color = SurfaceBase.copy(alpha = 0.9f),
        shape = RoundedCornerShape(15.dp),
        border = BorderStroke(1.dp, Divider.copy(alpha = 0.72f)),
        shadowElevation = 2.dp,
    ) {
        Box(Modifier.fillMaxSize().padding(vertical = 5.dp)) {
            Box(
                Modifier
                    .align(Alignment.Center)
                    .width(1.dp)
                    .fillMaxHeight()
                    .background(Divider.copy(alpha = 0.9f)),
            )
            Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.SpaceEvenly) {
                anchors.forEach { anchor ->
                    val selected = anchor.ordinal == activeIndex
                    val scale by animateFloatAsState(if (selected) 1.65f else 1f, tween(180), label = "message-rail-dot")
                    val color by animateColorAsState(if (selected) Accent else Muted.copy(alpha = 0.56f), tween(180), label = "message-rail-color")
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .weight(1f)
                            .clickable { onSelect(anchor) }
                            .semantics { contentDescription = "跳转到第 ${anchor.ordinal + 1} 条用户消息" },
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(
                            Modifier
                                .size(6.dp)
                                .graphicsLayer { scaleX = scale; scaleY = scale }
                                .background(color, CircleShape),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun RunningScanBand() {
    val clock = rememberLowRateClock()
    Box(
        Modifier
            .width(26.dp)
            .height(4.dp)
            .clip(RoundedCornerShape(4.dp))
            .background(P.scrollTrack),
    ) {
        Box(
            Modifier
                .graphicsLayer { translationX = (androidx.compose.animation.core.FastOutSlowInEasing.transform(loopPhase(clock.value, 1100)) * 2f - 1f) * 17.dp.toPx() }
                .width(9.dp)
                .fillMaxHeight()
                .background(P.scrollThumb, RoundedCornerShape(4.dp)),
        )
    }
}

// Placeholder conversation that breathes while the first page loads.
@Composable
private fun ConversationLoading(label: String) {
    val transition = rememberInfiniteTransition(label = "conversation-loading")
    val pulse by transition.animateFloat(
        initialValue = 0.35f,
        targetValue = 0.85f,
        animationSpec = infiniteRepeatable(tween(900), RepeatMode.Reverse),
        label = "conversation-loading-pulse",
    )
    Column(
        Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        listOf(0.62f to true, 0.86f to false, 0.48f to true, 0.74f to false).forEachIndexed { index, (width, mine) ->
            val alpha = (pulse - index * 0.08f).coerceIn(0.2f, 0.9f)
            Box(Modifier.fillMaxWidth(), contentAlignment = if (mine) Alignment.CenterEnd else Alignment.CenterStart) {
                Surface(
                    Modifier.fillMaxWidth(width).height(if (mine) 44.dp else 76.dp).graphicsLayer { this.alpha = alpha },
                    shape = RoundedCornerShape(14.dp),
                    color = if (mine) P.userBubble else SurfaceAlt,
                ) {}
            }
        }
        Spacer(Modifier.height(8.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Accent)
            Spacer(Modifier.width(10.dp))
            Text(label, color = Muted, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun HistoryPagingIndicator(state: HistoryLoadState) {
    // Nothing older to load because the relay cleared it: say so, quietly.
    if (!state.loading && state.error == null && state.trimmed && !state.hasMore) {
        Text("更早的记录已清理", Modifier.fillMaxWidth().padding(vertical = 10.dp), color = Muted,
            style = MaterialTheme.typography.labelMedium, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        return
    }
    AnimatedVisibility(
        visible = state.loading || state.error != null,
        enter = fadeIn(tween(180)) + expandVertically(tween(220)),
        exit = fadeOut(tween(120)) + shrinkVertically(tween(160)),
    ) {
        Surface(
            Modifier.fillMaxWidth().padding(vertical = 4.dp).animateContentSize(tween(180)),
            color = P.surfaceHigh,
            shape = RoundedCornerShape(10.dp),
            border = BorderStroke(0.5.dp, Divider.copy(alpha = 0.6f)),
        ) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
                if (state.loading) {
                    CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Accent)
                    Spacer(Modifier.width(10.dp))
                    Text(if (state.recovering) "正在补齐中间内容…" else "正在同步历史…", Modifier.weight(1f), color = Muted, style = MaterialTheme.typography.bodySmall)
                } else {
                    Icon(Icons.Default.Error, null, Modifier.size(16.dp), tint = Danger)
                    Spacer(Modifier.width(10.dp))
                    Text("继续上拉以重试历史加载", Modifier.weight(1f), color = Danger, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}

/** Long-press menu of a task: rename, and pin / unpin, mirrored on the desktop. */
@Composable
private fun ThreadActionDialog(thread: ThreadSummary, close: () -> Unit, rename: () -> Unit, choosePins: (() -> Unit)? = null, changeAvatar: (() -> Unit)? = null,
    archive: (() -> Unit)? = null, multiSelect: (() -> Unit)? = null, togglePin: () -> Unit) {
    AlertDialog(
        onDismissRequest = close,
        title = { Text(thread.title.ifBlank { "未命名任务" }, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column {
                // Rename and pin are done on the desktop, which only some agents have.
                val desktopActions = backendTab(thread.backend) in setOf("codex", "claude", "dsh", "hermes", "antigravity")
                if (desktopActions) Text(
                    if (thread.backend == "dsh") "会同步到 DSH 桌面端。" else if (thread.backend == "hermes") "会同步到 Hermes。" else "会同步到电脑端；电脑端窗口会短暂切到前台。",
                    style = MaterialTheme.typography.bodySmall, color = Muted,
                )
                Spacer(Modifier.height(12.dp))
                if (desktopActions) ThreadActionItem(Icons.Default.Edit, "重命名", rename)
                changeAvatar?.let { ThreadActionItem(Icons.Default.Face, "更换头像（只在这台手机上）", it) }
                if (desktopActions && !thread.archived) ThreadActionItem(Icons.Default.PushPin, if (thread.pinned) "取消置顶" else "置顶", togglePin)
                choosePins?.let { ThreadActionItem(Icons.Default.PushPin, "选择要置顶的会话…", it) }
                // Antigravity has no archive on the computer: there it only leaves this phone's list.
                archive?.let { ThreadActionItem(Icons.Default.Archive, if (thread.archived) "取消归档" else if (backendTab(thread.backend) == "antigravity") "归档（只在这台手机上）" else "归档", it) }
                multiSelect?.let { ThreadActionItem(Icons.Default.Checklist, "多选", it) }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(close) { Text("取消") } },
    )
}

@Composable
private fun PinSelectionDialog(threads: List<ThreadSummary>, close: () -> Unit, save: (Set<String>) -> Unit) {
    var selected by remember(threads) { mutableStateOf(threads.filter { it.pinned }.map { it.id }.toSet()) }
    AlertDialog(
        onDismissRequest = close,
        title = { Text("选择要置顶的会话", fontWeight = FontWeight.Bold, color = Ink) },
        text = {
            if (threads.isEmpty()) Text("还没有 DeepSeek Harness 会话", color = Muted)
            else Column(Modifier.heightIn(max = 480.dp).verticalScroll(rememberScrollState())) {
                threads.sortedWith(compareByDescending<ThreadSummary> { it.pinned }.thenByDescending { it.updatedAt }).forEach { thread ->
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable {
                            selected = if (thread.id in selected) selected - thread.id else selected + thread.id
                        }.padding(horizontal = 4.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(checked = thread.id in selected, onCheckedChange = null)
                        Column(Modifier.weight(1f)) {
                            Text(thread.title.ifBlank { "未命名任务" }, color = Ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(thread.cwd, color = Muted, style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton({ save(selected) }, enabled = threads.isNotEmpty()) { Text("保存") } },
        dismissButton = { TextButton(close) { Text("取消", color = Muted) } },
    )
}

@Composable
private fun ThreadActionItem(icon: ImageVector, label: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(onClick = onClick).padding(horizontal = 8.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, Modifier.size(20.dp), tint = Ink)
        Spacer(Modifier.width(14.dp))
        Text(label, style = MaterialTheme.typography.bodyLarge, color = Ink)
    }
}

@Composable
private fun RenameDialog(current: String, close: () -> Unit, save: (String) -> Unit) {
    var value by remember { mutableStateOf(current) }
    AlertDialog(onDismissRequest = close, title = { Text("重命名任务") }, text = { OutlinedTextField(value, { value = it }, Modifier.fillMaxWidth(), singleLine = true) },
        dismissButton = { TextButton(close) { Text("取消") } }, confirmButton = { Button({ save(value.trim()) }, enabled = value.isNotBlank()) { Text("保存") } })
}

@Composable
internal fun UserAvatar(name: String, avatarUrl: String?, size: Int, shape: androidx.compose.ui.graphics.Shape = CircleShape) {
    val context = LocalContext.current
    val bitmap by produceState<ImageBitmap?>(initialValue = null, avatarUrl) {
        val url = avatarUrl?.takeIf { it.startsWith("https://") } ?: return@produceState
        val cached = withContext(Dispatchers.IO) { avatarCacheFile(context, url) }
        value = withContext(Dispatchers.IO) { decodeAvatarFile(cached) }
        val stale = !cached.exists() || System.currentTimeMillis() - cached.lastModified() > AVATAR_REFRESH_INTERVAL_MS
        if (stale) {
            withContext(Dispatchers.IO) { refreshAvatarCache(url, cached) }
            value = withContext(Dispatchers.IO) { decodeAvatarFile(cached) }
        }
    }
    Surface(Modifier.size(size.dp).clip(shape), shape = shape, color = if (shape == CircleShape) Accent else Color(0xFFC7C7CC)) {
        if (bitmap != null) Image(requireNotNull(bitmap), "账户头像", Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        else Box(contentAlignment = Alignment.Center) { Text(accountInitials(name), color = Color.White, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelMedium) }
    }
}

private const val AVATAR_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000L

internal fun avatarCacheFile(context: android.content.Context, url: String): File {
    val digest = java.security.MessageDigest.getInstance("SHA-256")
        .digest(url.toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it) }
    return File(context.cacheDir, "avatars/$digest.img")
}

private fun decodeAvatarFile(file: File): ImageBitmap? = runCatching {
    if (!file.isFile) return@runCatching null
    file.inputStream().use { BitmapFactory.decodeStream(it)?.asImageBitmap() }
}.getOrNull()

private val avatarDownloadLocks = java.util.concurrent.ConcurrentHashMap<String, Any>()

private fun refreshAvatarCache(url: String, target: File) {
    val lock = avatarDownloadLocks.computeIfAbsent(target.absolutePath) { Any() }
    synchronized(lock) {
        runCatching {
            target.parentFile?.mkdirs()
            val connection = java.net.URL(url).openConnection().apply {
                connectTimeout = 5_000
                readTimeout = 8_000
                useCaches = true
            }
            val temporary = File(target.parentFile, "${target.name}.${java.util.UUID.randomUUID()}.tmp")
            try {
                connection.getInputStream().use { input -> FileOutputStream(temporary).use { output -> input.copyTo(output) } }
                if (temporary.length() > 0L) {
                    if (!temporary.renameTo(target)) {
                        target.delete()
                        temporary.renameTo(target)
                    }
                } else temporary.delete()
            } finally {
                if (temporary.exists()) temporary.delete()
            }
        }.onFailure { target.parentFile?.mkdirs() }
    }
}

internal fun accountInitials(value: String): String {
    val name = value.trim().ifBlank { "KH" }
    return if (name.all { it.code < 128 }) name.take(2).uppercase() else name.takeLast(2)
}

internal fun membershipStateLabel(value: String): String = when (value) {
    "active" -> "有效"
    "expiring" -> "即将到期"
    "expired" -> "已到期"
    "payment_pending" -> "支付处理中"
    "account_exception" -> "账户异常"
    "unavailable" -> "暂不可用"
    else -> "未开通"
}

internal fun membershipExpiry(value: Long?): String = value?.takeIf { it > 0 }?.let {
    "有效期至 ${SimpleDateFormat("yyyy-MM-dd", Locale.CHINA).format(Date(it))}"
} ?: "暂无到期信息"

@Composable
private fun AccountDialog(
    account: AccountUiState?, v2: Boolean, close: () -> Unit,
    skyListen: Boolean, skyListenChanged: ((Boolean) -> Unit)?,
    preferFreefall: Boolean, changeFreefall: ((Boolean) -> Unit)?,
    skyCapture: Boolean, skyCaptureChanged: (Boolean) -> Unit,
    visibleAgents: Set<String>, agentOrder: List<String>, agentSettings: () -> Unit, devices: () -> Unit,
    fetchedFiles: () -> Unit, update: () -> Unit, password: () -> Unit, markAllRead: () -> Unit,
    logout: () -> Unit, direct: () -> Unit, restoreServer: () -> Unit, piSettings: (() -> Unit)? = null,
    unit: TokenDisplayUnit, unitChanged: (TokenDisplayUnit) -> Unit,
    scrollState: androidx.compose.foundation.ScrollState,
    claudeEnabled: Boolean, claudeNotice: () -> Unit, disableClaude: () -> Unit,
    lightMode: Boolean = false, lightModeChanged: (Boolean) -> Unit = {},
    showPcLoad: Boolean = false, showPcLoadChanged: (Boolean) -> Unit = {},
    hideGroupedThreads: Boolean = false, hideGroupedThreadsChanged: (Boolean) -> Unit = {},
    claudeStatusline: ClaudeStatuslineState? = null, claudeStatuslineChanged: (Boolean) -> Unit = {},
    tokenDashboard: () -> Unit = {},
) {
    var themeOpen by remember { mutableStateOf(false) }
    var legalDocument by rememberSaveable { mutableStateOf<String?>(null) }
    val guideVm: BridgeViewModel = viewModel()
    var driverSettingsOpen by rememberSaveable { mutableStateOf(false) }
    val boundDevices by guideVm.devices.collectAsState()
    val autoDownloadUpdates by guideVm.autoDownloadUpdates.collectAsState()
    val computers by guideVm.computerScreens.collectAsState()
    val selectedComputer by guideVm.selectedConnectorId.collectAsState()
    val computerConnection by guideVm.connection.collectAsState()
    AppSettingsScreen(account, v2, scrollState, visibleAgents, agentOrder, unit, unitChanged, close,
        agentSettings, devices, fetchedFiles, update, password, markAllRead, logout,
        direct, restoreServer, piSettings, theme = { themeOpen = true }, legal = { legalDocument = "support" },
        replayGuide = { close(); guideVm.restartOnboarding() },
        claudeEnabled = claudeEnabled, claudeNotice = claudeNotice, disableClaude = disableClaude,
        lightMode = lightMode, lightModeChanged = lightModeChanged,
        showPcLoad = showPcLoad, showPcLoadChanged = showPcLoadChanged,
        hideGroupedThreads = hideGroupedThreads, hideGroupedThreadsChanged = hideGroupedThreadsChanged,
        claudeStatusline = claudeStatusline, claudeStatuslineChanged = claudeStatuslineChanged,
        autoDownloadUpdates = autoDownloadUpdates, autoDownloadUpdatesChanged = guideVm::saveAutoDownloadUpdates,
        computerScreen = selectedComputerScreen(selectedComputer, computers), computerOnline = computerConnection == ConnectionState.Online,
        computerKeepAwakeChanged = guideVm::setComputerKeepAwake,
        skyListen = skyListen, skyListenChanged = skyListenChanged,
        preferFreefall = preferFreefall, changeFreefall = changeFreefall,
        skyCapture = skyCapture, skyCaptureChanged = skyCaptureChanged,
        tokenDashboard = tokenDashboard, appDrivers = { driverSettingsOpen = true })
    if (driverSettingsOpen) {
        val target = selectedComputer ?: boundDevices.filter { it.type == "connector" && !it.revoked }.singleOrNull()?.id
        key(target) { AppDriverSettingsDialog(guideVm.repository, target, boundDevices.firstOrNull { it.id == target }?.name,
            computerConnection == ConnectionState.Online, claudeEnabled, close = { driverSettingsOpen = false }) }
    }
    if (themeOpen) ThemeDialog { themeOpen = false }
    legalDocument?.let { LegalDocumentDialog(it) { legalDocument = null } }
}

@Composable
internal fun MembershipLine(title: String, state: String, detail: String) {
    val positive = state == "有效" || state == "即将到期"
    val badgeColor = when {
        state == "即将到期" -> Warm
        positive -> Accent
        state == "已到期" || state == "账户异常" -> Danger
        else -> Muted
    }
    Surface(
        Modifier.fillMaxWidth().padding(vertical = 5.dp),
        shape = RoundedCornerShape(14.dp),
        color = SurfaceAlt.copy(alpha = 0.42f),
        border = BorderStroke(0.5.dp, Divider.copy(alpha = 0.65f)),
    ) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier.size(32.dp).clip(RoundedCornerShape(10.dp)).background(badgeColor.copy(alpha = 0.12f)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    if (positive) Icons.Default.CheckCircle else Icons.Default.Error,
                    contentDescription = null,
                    tint = badgeColor,
                    modifier = Modifier.size(17.dp),
                )
            }
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(title, fontWeight = FontWeight.SemiBold, color = Ink)
                Text(detail, color = Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Spacer(Modifier.width(8.dp))
            Surface(shape = RoundedCornerShape(50), color = badgeColor.copy(alpha = 0.12f)) {
                Text(
                    state,
                    modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                    color = badgeColor,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }
}

@Composable
private fun ThemeDialog(close: () -> Unit) {
    val context = LocalContext.current
    AlertDialog(
        onDismissRequest = close,
        title = { Text("主题") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                KhLinkSkinCatalog.all.forEach { skin ->
                    val chosen = skin.id == KhThemeState.current.id
                    Surface(
                        Modifier.fillMaxWidth().clickable { KhThemeState.select(context, skin) },
                        shape = RoundedCornerShape(12.dp),
                        color = if (chosen) P.selected else SurfaceBase,
                        border = BorderStroke(if (chosen) 1.5.dp else 1.dp, if (chosen) Accent else Divider),
                    ) {
                        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                            RadioButton(selected = chosen, onClick = { KhThemeState.select(context, skin) })
                            Column(Modifier.weight(1f)) {
                                Text(skin.name, fontWeight = FontWeight.SemiBold, color = Ink)
                                Text(skin.description, color = Muted, style = MaterialTheme.typography.bodySmall)
                            }
                            // A few of the theme's own colors as a preview.
                            Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                                listOf(skin.palette.paper, skin.palette.userBubble, skin.palette.accent, skin.palette.runningBorder).forEach {
                                    Box(Modifier.size(14.dp).background(it, CircleShape).border(0.5.dp, skin.palette.divider, CircleShape))
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(close) { Text("完成") } },
    )
}

@Composable
private fun SettingsRow(icon: ImageVector, title: String, subtitle: String, action: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = action)
            .padding(vertical = 10.dp, horizontal = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, Modifier.size(20.dp), tint = Accent)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.SemiBold, color = Ink, style = MaterialTheme.typography.bodyMedium)
            Text(subtitle, color = Muted, style = MaterialTheme.typography.bodySmall)
        }
        Icon(Icons.Default.ChevronRight, null, Modifier.size(18.dp), tint = Muted)
    }
}

@Composable
private fun DevicesDialog(vm: BridgeViewModel, agent: String, agents: List<String>, close: () -> Unit) {
    val devices by vm.devices.collectAsState()
    val selectedConnectorId by vm.selectedConnectorId.collectAsState()
    AlertDialog(
        onDismissRequest = close,
        title = { Text("已绑定设备", fontWeight = FontWeight.Bold) },
        text = {
            val selfId = remember { vm.currentDeviceId() }
            // Revoking signs a phone out of the account for good: ask first.
            var revoking by remember { mutableStateOf<DeviceEntry?>(null) }
            revoking?.let { target ->
                AlertDialog(
                    onDismissRequest = { revoking = null },
                    title = { Text("撤销这台手机？") },
                    text = { Text("「${target.name}」会退出 khLink，要再用需要重新扫码绑定。") },
                    dismissButton = { TextButton({ revoking = null }) { Text("取消") } },
                    confirmButton = { TextButton({ vm.revokeDevice(target.id); revoking = null }) { Text("撤销", color = Danger) } },
                )
            }
            Column(
                modifier = Modifier.heightIn(max = 480.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                // This phone first: further down, an older entry with the same name was taken for it.
                devices.filterNot { it.revoked }.sortedByDescending { it.id == selfId }.forEach { device ->
                    val type = device.type.lowercase()
                    val isConnector = type == "connector"
                    val isSelected = isConnector && selectedConnectorId == device.id
                    Surface(
                        Modifier.fillMaxWidth().then(if (isConnector) Modifier.clickable { vm.selectConnectorForAgent(agent, device.id, agents) } else Modifier),
                        color = P.surfaceHigh,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, if (isSelected) Accent.copy(alpha = 0.65f) else Divider.copy(alpha = 0.6f)),
                    ) {
                        Row(
                            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text(device.name, fontWeight = FontWeight.SemiBold, color = Ink)
                                Text(
                                    when (type) {
                                        "connector" -> "电脑连接器 · ${device.id.removeSuffix(".connector").takeLast(6)}"
                                        "desktop" -> "桌面客户端 · ${device.id.takeLast(6)}"
                                        "android" -> (if (device.id == selfId) "本机 · " else "") + "Android 手机 · ${device.id.takeLast(6)}"
                                        else -> device.type
                                    },
                                    color = Muted,
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            }
                            if (isConnector) {
                                Surface(
                                    color = if (isSelected) P.selectedGreen else P.selected,
                                    shape = RoundedCornerShape(12.dp),
                                ) {
                                    Text(
                                        if (isSelected) "当前新对话电脑" else "设为新对话电脑",
                                        color = if (isSelected) P.selectedGreenInk else Accent,
                                        style = MaterialTheme.typography.labelSmall,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                    )
                                }
                            } else if (type == "android" && device.id != selfId) {
                                TextButton({ revoking = device }) {
                                    Text("撤销", color = Danger, style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(close) { Text("关闭") } },
    )
}

@Composable
private fun PasswordDialog(close: () -> Unit, save: (String) -> Unit) {
    var first by remember { mutableStateOf("") }; var second by remember { mutableStateOf("") }
    AlertDialog(onDismissRequest = close, title = { Text("更新开发环境访问密钥") }, text = { Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
        OutlinedTextField(first, { first = it }, Modifier.fillMaxWidth(), label = { Text("新密码（至少 16 位）") }, visualTransformation = PasswordVisualTransformation())
        OutlinedTextField(second, { second = it }, Modifier.fillMaxWidth(), label = { Text("再次输入") }, visualTransformation = PasswordVisualTransformation())
        Text("主密钥只会重新包装，已有加密历史无需迁移。", color = Color.Gray, style = MaterialTheme.typography.bodySmall)
    } }, dismissButton = { TextButton(close) { Text("取消") } }, confirmButton = { Button({ save(first) }, enabled = first.length >= 16 && first == second) { Text("修改") } })
}

@Composable
private fun GlobalToast(vm: BridgeViewModel) {
    val toast by vm.toast.collectAsState(); val message by vm.message.collectAsState(); val error by vm.uiError.collectAsState()
    // A failure dialog replaces a notice that was still waiting for the result.
    LaunchedEffect(message, error) { if (message != null || error != null) toast?.takeIf { isProgressToast(it.text) }?.let { vm.clearToast(it.id) } }
    AppToastHost(toast, vm::clearToast)
}

@Composable
private fun GlobalMessage(vm: BridgeViewModel) {
    val message by vm.message.collectAsState(); val error by vm.uiError.collectAsState(); val value = error ?: message
    value?.let { AlertDialog(onDismissRequest = { vm.clearError(); vm.clearMessage() }, text = { Text(it) }, confirmButton = { TextButton({ vm.clearError(); vm.clearMessage() }) { Text("知道了") } }) }
}

@Composable
private fun ClaudeWorkspaceTrustDialog(
    request: ClaudeWorkspaceTrustRequest,
    working: Boolean,
    confirm: () -> Unit,
    cancel: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = { if (!working) cancel() },
        title = { Text("Claude 需要确认工作区") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
                Text("电脑上的 Claude 请求信任这个目录：", color = Ink)
                Text(request.folder, color = Accent, style = MaterialTheme.typography.bodySmall)
                Text(
                    "信任后，Claude 可能读取并执行该目录中的项目配置、脚本和钩子。只有你确认后，khLink 才会继续发送这次新任务；本次选择不会被记住。",
                    color = Muted,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        },
        dismissButton = { TextButton(onClick = cancel, enabled = !working) { Text("取消") } },
        confirmButton = { Button(onClick = confirm, enabled = !working) { if (working) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text("信任并继续") } },
    )
}

@Composable
private fun MessageBlock(
    item: HistoryItem,
    showGeneratedImages: Boolean = true,
    usageFooter: MessageUsageFooter? = null,
    tokenUnit: TokenDisplayUnit = TokenDisplayUnit.TenThousands,
    onImageClick: (HistoryImage) -> Unit,
) {
    if (item.type == "toolImages") { Box(Modifier.padding(start = if (ChatLayout) ChatIndent else 0.dp)) { ToolImagesCard(item, onImageClick) }; return }
    val user = item.type.contains("user", true)
    // Claude threads show thinking inline (as the desktop does), not folded.
    val inlineThinking = item.type == "reasoning" && LocalAgentName.current == "Claude"
    val collapsible = (item.type == "reasoning" && !inlineThinking) || isActivityItem(item)
    if (FlatLayout && !collapsible) {
        CodexMessage(item, user, inlineThinking, showGeneratedImages, usageFooter, tokenUnit, onImageClick)
        return
    }
    if (ChatLayout && !collapsible && !inlineThinking) { ChatBubble(item, user, showGeneratedImages, usageFooter, tokenUnit, onImageClick); return }
    var expanded by rememberSaveable(item.id) { mutableStateOf(false) }
    // A reply's footer waits until it is typed out (see CodexMessage).
    val typed = if (!user && !inlineThinking && !isActivityItem(item)) typedReply(item) else null
    val typing = replyTyping(item, typed)
    val footerAlpha by androidx.compose.animation.core.animateFloatAsState(if (typing) 0f else 1f, tween(220), label = "replyFooter")
    val label = itemLabel(item, LocalAgentName.current)
    val panelColor = when {
        user -> P.userBubble
        inlineThinking -> P.thinking
        collapsible -> P.collapsible
        else -> SurfaceBase
    }
    val contentColor = if (user) Ink else Ink
    val borderColor = if (user) P.userBorder else Divider.copy(alpha = 0.6f)

    Row(
        Modifier
            .fillMaxWidth()
            .padding(start = if (ChatLayout) ChatIndent else 2.dp, end = 2.dp, top = 3.dp, bottom = 3.dp),
        horizontalArrangement = if (user) Arrangement.End else Arrangement.Start,
    ) {
        Surface(
            modifier = Modifier.fillMaxWidth(if (user) 0.86f else 0.94f),
            color = panelColor,
            shape = if (user) {
                RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomEnd = 4.dp, bottomStart = 16.dp)
            } else {
                RoundedCornerShape(topStart = 4.dp, topEnd = 16.dp, bottomEnd = 16.dp, bottomStart = 16.dp)
            },
            border = BorderStroke(1.dp, borderColor),
            tonalElevation = 0.dp,
            shadowElevation = 0.dp,
        ) {
            Column(Modifier.padding(horizontal = 14.dp, vertical = if (collapsible) 7.dp else 8.dp)) {
                if (!user) {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .then(if (collapsible) Modifier.clickable { expanded = !expanded } else Modifier)
                            .padding(vertical = if (collapsible) 4.dp else 0.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (collapsible) Icon(if (expanded) Icons.Default.ExpandMore else Icons.Default.ChevronRight, if (expanded) "收起" else "展开", Modifier.size(18.dp), tint = Muted)
                        if (collapsible || inlineThinking) Icon(itemIcon(item), null, Modifier.padding(start = if (inlineThinking) 0.dp else 4.dp).size(16.dp), tint = if (inlineThinking) Muted else itemAccent(item))
                        if (collapsible || inlineThinking) Spacer(Modifier.width(6.dp))
                        if (!collapsible && !inlineThinking) {
                            AgentLogo(LocalAgentBackend.current, 18.dp)
                            Spacer(Modifier.width(6.dp))
                        }
                        Text(
                            label,
                            fontWeight = FontWeight.Bold,
                            style = MaterialTheme.typography.labelMedium,
                            color = if (inlineThinking) Muted else if (collapsible) itemAccent(item) else Accent,
                        )
                        Spacer(Modifier.weight(1f))
                        item.status?.let { Text(itemStatusLabel(it), style = MaterialTheme.typography.labelSmall, color = statusColor(it), maxLines = 1) }
                    }
                }
                if (!collapsible || expanded) {
                    if (!user) Spacer(Modifier.height(6.dp))
                    SelectionContainer {
                        if (inlineThinking) {
                            Text(
                                item.text,
                                color = Muted,
                                style = MaterialTheme.typography.bodySmall,
                                fontStyle = androidx.compose.ui.text.font.FontStyle.Italic,
                                lineHeight = 19.sp,
                            )
                        } else if (isActivityItem(item)) {
                            Surface(
                                color = P.codeBlock,
                                shape = RoundedCornerShape(8.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    item.text.ifBlank { "（无可见内容）" },
                                    Modifier.padding(8.dp),
                                    fontFamily = FontFamily.Monospace,
                                    style = MaterialTheme.typography.bodySmall,
                                    lineHeight = MaterialTheme.typography.bodySmall.lineHeight,
                                    color = Ink,
                                )
                            }
                        } else if (user) {
                            Text(
                                item.text,
                                color = contentColor,
                                style = MaterialTheme.typography.bodyMedium,
                                lineHeight = 20.sp,
                            )
                        } else if (typed != null) {
                            KhLinkMarkdown(typed.text.ifBlank { "（无可见内容）" }, modifier = Modifier.fillMaxWidth(), fade = typed.fade)
                        }
                    }
                    if (user) UserMessagePictures(item, onImageClick)
                    else {
                        if (item.images.isNotEmpty()) HistoryImageStrip(item.images, onImageClick)
                        if (item.imageRefs.isNotEmpty()) ImageRefsCard(item.id, item.imageRefs, autoLoadsImageRefs(item), onImageClick)
                    }
                    if (showGeneratedImages && item.generatedImages.isNotEmpty()) {
                        HistoryImageStrip(item.generatedImages, onImageClick)
                    }
                    if (showGeneratedImages && item.generatedImageRefs.isNotEmpty()) ImageRefsCard(item.id + ":generated", item.generatedImageRefs, true, onImageClick)
                    if (item.truncated) Text("内容较长，已保留摘要与首尾片段", color = Warm, style = MaterialTheme.typography.labelSmall)
                } else {
                    Text(itemPreview(item), maxLines = 2, overflow = TextOverflow.Ellipsis, color = Muted, style = MaterialTheme.typography.bodySmall)
                }
                val timestamp = historyItemTimestamp(item)
                if (!typing && (timestamp != null || usageFooter != null)) {
                    Row(
                        Modifier.fillMaxWidth().padding(top = 4.dp).graphicsLayer { alpha = footerAlpha },
                        horizontalArrangement = if (user) Arrangement.End else Arrangement.Start,
                    ) {
                        if (user && item.status in setOf("sending", "waiting", "sent", "steered")) {
                            Text(
                                itemStatusLabel(item.status!!),
                                color = if (isOutboundInFlight(item.status)) Muted else statusColor(item.status!!),
                                style = MaterialTheme.typography.labelSmall,
                            )
                            Spacer(Modifier.width(6.dp))
                        }
                        if (user && item.text.isNotBlank()) { CopyMessageButton(item.text); Spacer(Modifier.width(4.dp)) }
                        if (user && timestamp != null) Text(formatMessageTime(timestamp), color = Muted, style = MaterialTheme.typography.labelSmall)
                        else MessageTimeAndUsage(timestamp, usageFooter, tokenUnit, Modifier.weight(1f, fill = false))
                    }
                }
                // On its way: a thin bar under the text until the computer has it.
                if (user) OutboundProgress(isOutboundInFlight(item.status), Modifier.padding(top = 6.dp).fillMaxWidth())
            }
        }
    }
}

/** Codex-like conversation: blue outgoing bubbles and unboxed, selectable replies. */
@Composable
private fun CodexMessage(
    item: HistoryItem,
    user: Boolean,
    inlineThinking: Boolean,
    showGeneratedImages: Boolean,
    usageFooter: MessageUsageFooter?,
    tokenUnit: TokenDisplayUnit,
    onImageClick: (HistoryImage) -> Unit,
) {
    if (user) {
        androidx.compose.foundation.layout.BoxWithConstraints(Modifier.fillMaxWidth().padding(vertical = 3.dp)) {
            val bubbleWidth = maxWidth * (0.87f)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                Column(Modifier.widthIn(max = bubbleWidth), horizontalAlignment = Alignment.End) {
                    Surface(
                        color = P.userBubble,
                        shape = RoundedCornerShape(14.dp),
                        border = null,
                    ) {
                        Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                            if (item.text.isNotBlank()) SelectionContainer {
                                Text(item.text, color = Ink, style = MaterialTheme.typography.bodyMedium)
                            }
                            UserMessagePictures(item, onImageClick)
                            if (item.truncated) Text("内容较长，已保留摘要与首尾片段", color = Warm, style = MaterialTheme.typography.labelSmall)
                        }
                    }
                    Row(Modifier.padding(top = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (item.status in setOf("sending", "waiting", "sent", "steered")) {
                            Text(itemStatusLabel(item.status!!), color = Muted, style = MaterialTheme.typography.labelSmall)
                            Spacer(Modifier.width(4.dp))
                        }
                        if (item.text.isNotBlank()) CopyMessageButton(item.text)
                        historyItemTimestamp(item)?.let { Text(formatMessageTime(it), color = Muted, style = MaterialTheme.typography.labelSmall) }
                    }
                    OutboundProgress(isOutboundInFlight(item.status), Modifier.padding(top = 2.dp).fillMaxWidth())
                }
            }
        }
        return
    }
    // While a reply is typed out its footer waits, then fades in: shown at
    // once it rode along under the half-typed text and then changed to the
    // turn's totals a moment later (2026-12-13).
    val typed = if (!inlineThinking && item.text.isNotBlank()) typedReply(item) else null
    val typing = replyTyping(item, typed)
    val footerAlpha by androidx.compose.animation.core.animateFloatAsState(if (typing) 0f else 1f, tween(220), label = "replyFooter")
    Column(Modifier.fillMaxWidth().padding(top = 3.dp, bottom = 3.dp)) {

        SelectionContainer {
            if (inlineThinking) Text(item.text, color = Muted, style = MaterialTheme.typography.bodySmall, fontStyle = androidx.compose.ui.text.font.FontStyle.Italic)
            else if (typed != null) KhLinkMarkdown(typed.text, Modifier.fillMaxWidth(), fade = typed.fade)
        }
        if (item.images.isNotEmpty()) HistoryImageStrip(item.images, onImageClick)
        if (item.imageRefs.isNotEmpty()) ImageRefsCard(item.id, item.imageRefs, autoLoadsImageRefs(item), onImageClick)
        if (showGeneratedImages && item.generatedImages.isNotEmpty()) HistoryImageStrip(item.generatedImages, onImageClick)
        if (showGeneratedImages && item.generatedImageRefs.isNotEmpty()) ImageRefsCard(item.id + ":generated", item.generatedImageRefs, true, onImageClick)
        if (item.truncated) Text("内容较长，已保留摘要与首尾片段", color = Warm, style = MaterialTheme.typography.labelSmall)
        item.status?.takeIf { it.contains("fail", true) || it.contains("error", true) || it.contains("cancel", true) }?.let {
            Text(itemStatusLabel(it), color = statusColor(it), style = MaterialTheme.typography.labelSmall)
        }
        val timestamp = historyItemTimestamp(item)
        if (!typing && (item.text.isNotBlank() || timestamp != null || usageFooter != null)) {
            Row(Modifier.padding(top = 5.dp).graphicsLayer { alpha = footerAlpha }, verticalAlignment = Alignment.CenterVertically) {
                if (item.text.isNotBlank()) { CopyMessageButton(item.text); Spacer(Modifier.width(4.dp)) }
                MessageTimeAndUsage(timestamp, usageFooter, tokenUnit)
            }
        }
    }
}

@Composable
private fun CodexComposer(
    text: String,
    onTextChange: (String) -> Unit,
    hint: String,
    model: String,
    modelEnabled: Boolean,
    openModel: () -> Unit,
    attachmentEnabled: Boolean,
    canAttach: Boolean,
    chooseImage: () -> Unit,
    chooseFile: () -> Unit,
    busy: Boolean,
    showStop: Boolean,
    queue: Boolean,
    canSend: Boolean,
    stop: () -> Unit,
    send: () -> Unit,
) {
    var attachMenu by remember { mutableStateOf(false) }
    Surface(
        modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp),
        color = SurfaceBase,
        shape = RoundedCornerShape(20.dp),
        border = BorderStroke(1.dp, Divider),
        shadowElevation = 1.dp,
    ) {
        Column(Modifier.fillMaxWidth().padding(start = 6.dp, end = 6.dp, top = 3.dp, bottom = 4.dp)) {
            androidx.compose.foundation.text.BasicTextField(
                value = text,
                onValueChange = onTextChange,
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = "输入消息" },
                textStyle = (MaterialTheme.typography.bodyMedium).copy(color = Ink),
                cursorBrush = androidx.compose.ui.graphics.SolidColor(Accent),
                minLines = 1,
                maxLines = 5,
                decorationBox = { field ->
                    Box(Modifier.fillMaxWidth().heightIn(min = 50.dp).padding(horizontal = 10.dp, vertical = 10.dp)) {
                        if (text.isEmpty()) Text(hint, color = Muted.copy(alpha = 1f), style = MaterialTheme.typography.bodyMedium)
                        field()
                    }
                },
            )
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Box {
                    IconButton({ attachMenu = true }, Modifier.size(42.dp), enabled = attachmentEnabled) {
                        Icon(Icons.Default.Add, "添加图片或文件", Modifier.size(22.dp), tint = Ink)
                    }
                    DropdownMenu(attachMenu, { attachMenu = false }) {
                        if (!canAttach) DropdownMenuItem({ Text("图片与文件请在电脑端操作") }, {}, enabled = false)
                        else {
                            DropdownMenuItem({ Text("图片") }, { attachMenu = false; chooseImage() }, leadingIcon = { Icon(Icons.Outlined.Image, null) })
                            DropdownMenuItem({ Text("文件") }, { attachMenu = false; chooseFile() }, leadingIcon = { Icon(Icons.Default.AttachFile, null) })
                        }
                    }
                }
                Row(
                    Modifier.weight(1f).heightIn(min = 42.dp).clip(RoundedCornerShape(9.dp))
                        .then(if (modelEnabled) Modifier.clickable(onClick = openModel).semantics { contentDescription = "设置模型、强度和速度" } else Modifier)
                        .padding(horizontal = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.End,
                ) {
                    Text(model, Modifier.weight(1f, fill = false), color = Ink, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (modelEnabled) Icon(Icons.Default.ExpandMore, null, Modifier.size(16.dp), tint = Muted)
                }
                if (showStop) {
                    OutlinedIconButton(stop, Modifier.size(38.dp), shape = CircleShape, border = BorderStroke(1.dp, Danger.copy(alpha = 0.6f))) {
                        Icon(Icons.Default.Stop, "停止", Modifier.size(17.dp), tint = Danger)
                    }
                    Spacer(Modifier.width(6.dp))
                }
                FilledIconButton(
                    onClick = send,
                    enabled = canSend,
                    modifier = Modifier.size(40.dp),
                    colors = IconButtonDefaults.filledIconButtonColors(
                        containerColor = Accent,
                        contentColor = Color.White,
                        disabledContainerColor = Accent.copy(alpha = 0.32f),
                        disabledContentColor = Color.White.copy(alpha = 0.7f),
                    ),
                ) {
                    Icon(if (queue) Icons.Default.ScheduleSend else Icons.Default.ArrowUpward,
                        if (queue) "排队" else if (busy) "立即发送" else "发送", Modifier.size(19.dp))
                }
            }
        }
    }
}

@Composable
private fun PendingNewTaskScreen(pending: PendingNewTask, back: () -> Unit) {
    BackHandler(onBack = back)
    val context = LocalContext.current
    val agent = when (pending.backend) { "claude" -> "Claude"; "pi" -> "Pi"; "antigravity" -> "反重力"; "dsh" -> "DeepSeek"; "hermes" -> "Hermes"; else -> "Codex" }
    var elapsed by remember(pending.startedAt) { mutableStateOf(0L) }
    LaunchedEffect(pending.startedAt, pending.error) {
        while (pending.error == null) { elapsed = System.currentTimeMillis() - pending.startedAt; delay(1_000) }
    }
    Surface(Modifier.fillMaxSize(), color = Paper) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).background(if (ChatLayout) Paper else SurfaceBase).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(back, Modifier.size(48.dp)) {
                    if (ChatLayout) Icon(Icons.AutoMirrored.Filled.ArrowBackIos, "返回", Modifier.size(20.dp), tint = Ink)
                    else Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回")
                }
                if (!ChatLayout) { AgentLogo(pending.backend, 24.dp); Spacer(Modifier.width(8.dp)) }
                Text(pending.prompt.lineSequence().firstOrNull().orEmpty().ifBlank { "新任务" }, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
                    textAlign = if (ChatLayout) TextAlign.Center else TextAlign.Start,
                    style = if (ChatLayout) MaterialTheme.typography.titleMedium.copy(fontSize = 17.sp) else MaterialTheme.typography.titleMedium,
                    fontWeight = if (ChatLayout) FontWeight.Medium else FontWeight.SemiBold, color = Ink)
                Spacer(Modifier.width(if (ChatLayout) 48.dp else 12.dp))
            }
            if (pending.error == null) LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp), color = Accent, trackColor = Divider.copy(alpha = 0.3f))
            else HorizontalDivider(color = Divider.copy(alpha = 0.5f))
            Text(
                pending.error?.let { "没有建成：$it" }
                    ?: ("正在电脑上新建 $agent 任务" + if (elapsed >= 3_000) " · ${elapsed / 1000} 秒" else ""),
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                color = if (pending.error != null) Danger else Muted, style = MaterialTheme.typography.labelMedium,
            )
            Column(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), horizontalAlignment = Alignment.End) {
                Surface(
                    color = if (ChatLayout || CodexLayout) P.userBubble else P.surfaceHigh,
                    shape = if (CodexLayout) RoundedCornerShape(18.dp) else if (ChatLayout) RoundedCornerShape(4.dp) else RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomEnd = 4.dp, bottomStart = 16.dp),
                    border = if (ChatLayout || CodexLayout) null else BorderStroke(1.dp, Divider.copy(alpha = 0.6f)),
                    modifier = Modifier.widthIn(max = 320.dp),
                ) {
                    Text(pending.prompt, Modifier.padding(horizontal = 14.dp, vertical = 10.dp), color = Ink, style = MaterialTheme.typography.bodyMedium, lineHeight = 20.sp)
                }
                Text(pending.cwd, Modifier.padding(top = 6.dp), color = Muted, style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (pending.error != null) Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.End) {
                TextButton({ copyQueuedText(context, pending.prompt) }) { Text("复制内容") }
                Spacer(Modifier.width(8.dp))
                Button(back) { Text("返回") }
            }
        }
    }
}

@Composable
private fun OutboundSpinner(active: Boolean, modifier: Modifier = Modifier) {
    var shown by remember { mutableStateOf(false) }
    LaunchedEffect(active) { if (active) { delay(250); shown = true } else shown = false }
    Box(modifier.size(16.dp), contentAlignment = Alignment.Center) {
        AnimatedVisibility(shown && active, enter = fadeIn(tween(160)), exit = fadeOut(tween(160))) {
            CircularProgressIndicator(Modifier.size(14.dp), color = Color(0xFFB2B2B2), strokeWidth = 1.6.dp)
        }
    }
}

/** A thin indeterminate bar that fades in only if sending takes a moment, so
 * a fast acknowledgement never flashes it. */
@Composable
private fun OutboundProgress(active: Boolean, modifier: Modifier = Modifier) {
    var shown by remember { mutableStateOf(false) }
    LaunchedEffect(active) { if (active) { delay(250); shown = true } else shown = false }
    AnimatedVisibility(shown && active, enter = fadeIn(tween(160)), exit = fadeOut(tween(160))) {
        LinearProgressIndicator(modifier.height(2.dp).clip(RoundedCornerShape(1.dp)), color = Accent.copy(alpha = 0.7f), trackColor = Divider.copy(alpha = 0.35f))
    }
}

/**
 * A message as a chat bubble, as WeChat draws it: yours green on the right,
 * the agent's white on the left, each with a small tail toward its avatar; a
 * centered time only when five minutes have passed since the last one.
 */
@Composable
private fun ChatBubble(item: HistoryItem, user: Boolean, showGeneratedImages: Boolean, usageFooter: MessageUsageFooter?, tokenUnit: TokenDisplayUnit, onImageClick: (HistoryImage) -> Unit) {
    val backend = LocalAgentBackend.current
    val showTime = item.id in LocalChatTimeMarks.current
    // Its usage line waits until the reply is typed out (see CodexMessage).
    val typed = if (!user) typedReply(item) else null
    val typing = replyTyping(item, typed)
    val footerAlpha by androidx.compose.animation.core.animateFloatAsState(if (typing) 0f else 1f, tween(220), label = "replyFooter")
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
        if (showTime) historyItemTimestamp(item)?.let { at ->
            Text(wechatTimeLabel(at), Modifier.align(Alignment.CenterHorizontally).padding(top = 4.dp, bottom = 12.dp), color = Color(0xFFB2B2B2), fontSize = 12.sp)
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = if (user) Arrangement.End else Arrangement.Start, verticalAlignment = Alignment.Top) {
            if (!user) { ChatPeerAvatar(ChatAvatarSize); Spacer(Modifier.width(ChatAvatarGap)) } else Spacer(Modifier.width(ChatIndent))
            // WeChat shows a small spinner beside a message still on its way.
            if (user) OutboundSpinner(isOutboundInFlight(item.status), Modifier.align(Alignment.CenterVertically).padding(end = 4.dp))
            Column(Modifier.weight(1f, fill = false), horizontalAlignment = if (user) Alignment.End else Alignment.Start) {
                val shape = remember(user) { WeChatBubbleShape(tailOnRight = user) }
                // Pictures sent alone show as pictures, without a bubble, as in WeChat.
                if (user && isPictureOnlyText(item.text) && item.hasMessagePictures) UserMessagePictures(item, onImageClick)
                else Surface(color = if (user) P.userBubble else Color.White, shape = shape) {
                    // A one-line bubble is as tall as the avatar beside it, as in WeChat.
                    Column(Modifier.padding(start = if (user) 11.dp else 11.dp + WeChatTail, end = if (user) 11.dp + WeChatTail else 11.dp, top = 7.dp, bottom = 7.dp)) {
                        SelectionContainer {
                            if (user) Text(item.text, color = Color(0xFF191919), fontSize = 16.sp, lineHeight = 22.sp)
                            else if (typed != null) KhLinkMarkdown(typed.text.ifBlank { "（无可见内容）" }, fade = typed.fade)
                        }
                        if (user) UserMessagePictures(item, onImageClick)
                        else {
                            if (item.images.isNotEmpty()) HistoryImageStrip(item.images, onImageClick)
                            if (item.imageRefs.isNotEmpty()) ImageRefsCard(item.id, item.imageRefs, autoLoadsImageRefs(item), onImageClick)
                        }
                        if (showGeneratedImages && item.generatedImages.isNotEmpty()) HistoryImageStrip(item.generatedImages, onImageClick)
                        if (showGeneratedImages && item.generatedImageRefs.isNotEmpty()) ImageRefsCard(item.id + ":generated", item.generatedImageRefs, true, onImageClick)
                        if (item.truncated) Text("内容较长，已保留摘要与首尾片段", color = Warm, style = MaterialTheme.typography.labelSmall)
                    }
                }
                // Keep Codex's in-flight state readable alongside the small spinner.
                if (user && (item.status in setOf("waiting", "steered") || (backend == "codex" && item.status == "sending"))) {
                    Text(itemStatusLabel(item.status!!), Modifier.padding(top = 3.dp, end = WeChatTail), color = Color(0xFFB2B2B2), fontSize = 11.sp)
                }
                if (!user && usageFooter != null && !typing) {
                    MessageTimeAndUsage(null, usageFooter, tokenUnit, Modifier.padding(top = 3.dp, start = WeChatTail + 2.dp).graphicsLayer { alpha = footerAlpha })
                }
            }
            if (user) { Spacer(Modifier.width(ChatAvatarGap)); ChatSelfAvatar() } else Spacer(Modifier.width(ChatIndent))
        }
    }
}

/** A caption and its pictures share a bubble. History takes over from the local upload. */
@Composable
private fun UserMessagePictures(item: HistoryItem, onImageClick: (HistoryImage) -> Unit) {
    if (!item.hasMessagePictures) return
    val context = LocalContext.current
    Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (!ChatLayout && item.images.isNotEmpty()) HistoryImageStrip(item.images, onImageClick)
        else item.images.forEachIndexed { index, image ->
            ChatPicture(image.data, "你发的图片 ${index + 1}，点击查看", { onImageClick(image) }) {
                withContext(Dispatchers.Default) { decodeDataUri(image.data, 720) }
            }
        }
        if (item.imageRefs.isNotEmpty()) ImageRefsCard(item.id, item.imageRefs, true, onImageClick)
        if (item.images.isEmpty() && item.imageRefs.isEmpty()) item.localImages.forEachIndexed { index, uri ->
            ChatPicture(uri, "你发的图片 ${index + 1}", null) {
                withContext(Dispatchers.IO) { decodePreview(context.contentResolver, uri, 720) }
            }
        }
    }
}

@Composable
private fun ChatPicture(source: String, description: String, open: (() -> Unit)?, decode: suspend () -> ImageBitmap?) {
    var decoded by remember(source) { mutableStateOf<ImageBitmap?>(null) }
    var loading by remember(source) { mutableStateOf(true) }
    LaunchedEffect(source) { decoded = decode(); loading = false }
    val bitmap = decoded
    val shape = RoundedCornerShape(4.dp)
    if (bitmap == null) {
        Box(Modifier.size(120.dp).clip(shape).background(P.chipAlt).semantics { contentDescription = description }, contentAlignment = Alignment.Center) {
            if (loading) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = Accent)
            else Text("图像加载失败", color = Muted, style = MaterialTheme.typography.labelSmall)
        }
        return
    }
    val aspect = (bitmap.width.toFloat() / bitmap.height.coerceAtLeast(1)).coerceIn(0.4f, 2.5f)
    val width = if (aspect >= 150f / 200f) 150.dp else 200.dp * aspect
    Image(
        bitmap, description,
        Modifier.width(width).aspectRatio(aspect).clip(shape).then(if (open != null) Modifier.clickable(onClick = open) else Modifier),
        contentScale = ContentScale.Crop,
    )
}

/** How far the bubble's tail reaches out toward the avatar. */
private val WeChatTail = 6.dp

// WeChat's measures (test phone, 2026-10-22): a 36 dp avatar about 10 dp from the
// screen edge, the bubble's body 10 dp past it (tail included), and cards
// without an avatar lined up with the bubbles' body.
private const val ChatAvatarSize = 36
private val ChatAvatarGap = 4.dp
private val ChatIndent = ChatAvatarSize.dp + ChatAvatarGap + WeChatTail

/** WeChat's bubble: a 4dp rounded box with a small triangle pointing at the avatar, near the top. */
private class WeChatBubbleShape(private val tailOnRight: Boolean) : androidx.compose.ui.graphics.Shape {
    override fun createOutline(size: androidx.compose.ui.geometry.Size, layoutDirection: androidx.compose.ui.unit.LayoutDirection, density: androidx.compose.ui.unit.Density): androidx.compose.ui.graphics.Outline {
        val tail = with(density) { WeChatTail.toPx() }
        val radius = with(density) { 4.dp.toPx() }
        val tipY = with(density) { (ChatAvatarSize / 2).dp.toPx() }.coerceAtMost(size.height / 2)
        val half = with(density) { 6.dp.toPx() }
        val path = androidx.compose.ui.graphics.Path()
        val left = if (tailOnRight) 0f else tail
        val right = if (tailOnRight) size.width - tail else size.width
        path.addRoundRect(androidx.compose.ui.geometry.RoundRect(left, 0f, right, size.height, androidx.compose.ui.geometry.CornerRadius(radius)))
        val tailPath = androidx.compose.ui.graphics.Path().apply {
            if (tailOnRight) { moveTo(right - 1f, tipY - half); lineTo(size.width, tipY); lineTo(right - 1f, tipY + half) }
            else { moveTo(left + 1f, tipY - half); lineTo(0f, tipY); lineTo(left + 1f, tipY + half) }
            close()
        }
        return androidx.compose.ui.graphics.Outline.Generic(androidx.compose.ui.graphics.Path.combine(androidx.compose.ui.graphics.PathOperation.Union, path, tailPath))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MessageTimeAndUsage(timestamp: Long?, footer: MessageUsageFooter?, unit: TokenDisplayUnit, modifier: Modifier = Modifier) {
    var detailsOpen by remember(footer?.turn?.turnId) { mutableStateOf(false) }
    val turn = footer?.turn
    if (detailsOpen && turn != null) TurnUsageDialog(turn) { detailsOpen = false }
    val style = MaterialTheme.typography.labelSmall
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        timestamp?.let { Text(formatMessageTime(it), color = Muted.copy(alpha = 0.65f), style = style) }
        footer?.let {
            val summary = it.summary(unit)
            if (summary.isNotEmpty()) Text(unbrokenFooterParts(summary), color = Muted, style = style,
                modifier = Modifier.then(if (turn != null) Modifier.clickable(role = Role.Button, onClickLabel = "查看本轮统计") {
                    detailsOpen = true
                }.padding(vertical = 4.dp) else Modifier).semantics { contentDescription = it.summary(unit, exact = true) })
        }
    }
}

/** A small copy button under one of your messages: copies its text. */
@Composable
private fun CopyMessageButton(text: String) {
    val context = LocalContext.current
    Icon(
        Icons.Default.ContentCopy, "复制这条消息",
        Modifier.size(22.dp).clip(CircleShape).clickable {
            val clipboard = context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return@clickable
            clipboard.setPrimaryClip(ClipData.newPlainText("khLink 消息", text))
            Toast.makeText(context, "已复制", Toast.LENGTH_SHORT).show()
        }.padding(4.dp),
        tint = Muted,
    )
}

/** Your own square avatar in the chat layout: your account picture, as WeChat shows yours. */
@Composable
private fun ChatSelfAvatar() {
    val (name, url) = LocalSelfAvatar.current
    UserAvatar(name, url, ChatAvatarSize, RoundedCornerShape(4.dp))
}

@Composable
private fun ActivityGroupBlock(
    items: List<HistoryItem>,
    active: Boolean = false,
    showGeneratedImages: Boolean = true,
    onImageClick: (HistoryImage) -> Unit,
    fetchingDetails: Boolean = false,
    progressPercent: Int? = null,
    onFetchDetails: () -> Unit = {},
) {
    // Images in thinking/tool activity are details, not generated answers.
    // Keep the activity group collapsed until the user explicitly opens it.
    var expanded by rememberSaveable("activity-group-v2:${items.first().id}") { mutableStateOf(false) }
    val groupStatus = aggregateStatus(items, forceRunning = active)
    val entries = remember(items) { activityEntries(items) }
    val isRunning = groupStatus?.let { isRunningStatus(it) } ?: active

    if (CodexLayout) {
        Column(Modifier.fillMaxWidth().padding(vertical = 3.dp)) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 40.dp).clickable { expanded = !expanded },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val reason = if (isRunning) null else turnErrorReason(items)
                val summary = reason ?: activityGroupSummary(entries)
                val title = when {
                    isRunning -> "正在处理"
                    groupStatus?.contains("fail", true) == true -> "运行错误"
                    groupStatus == "declined" -> "已拒绝"
                    else -> "执行过程"
                }
                Text(if (summary.isBlank()) title else "$title · $summary", Modifier.weight(1f),
                    color = if (isRunning) P.runningInk else if (reason != null) Danger else Muted, style = MaterialTheme.typography.bodySmall,
                    maxLines = if (reason != null) 3 else 1, overflow = TextOverflow.Ellipsis)
                Icon(if (expanded) Icons.Default.ExpandMore else Icons.Default.ChevronRight,
                    if (expanded) "收起操作" else "展开操作", Modifier.size(20.dp), tint = Muted)
            }
            HorizontalDivider(color = Divider)
            if (expanded) {
                val waiting = items.count { it.light }
                if (waiting > 0) LightDetailsNotice("$waiting 项操作的详细过程留在电脑上", fetchingDetails, progressPercent, onFetchDetails)
                val shown = entries.filterNot { it.primary.light }
                shown.forEachIndexed { index, entry ->
                    ActivityRow(entry, showGeneratedImages, onImageClick)
                    if (index != shown.lastIndex) HorizontalDivider(Modifier.padding(start = 24.dp), color = Divider.copy(alpha = 0.6f))
                }
            }
        }
        return
    }

    Surface(
        modifier = Modifier.fillMaxWidth(0.94f).padding(start = if (ChatLayout) ChatIndent else 2.dp, end = 12.dp, top = 1.dp, bottom = 1.dp),
        color = if (isRunning) P.runningContainer else P.activity,
        shape = RoundedCornerShape(if (ChatLayout) 4.dp else 12.dp),
        border = if (ChatLayout) null else BorderStroke(1.dp, if (isRunning) P.runningBorder else Divider.copy(alpha = 0.5f)),
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 3.dp)) {
            Row(
                Modifier.fillMaxWidth().clickable { expanded = !expanded }.padding(vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(if (expanded) Icons.Default.ExpandMore else Icons.Default.ChevronRight, if (expanded) "收起操作" else "展开操作", Modifier.size(18.dp), tint = Muted)
                Spacer(Modifier.width(6.dp))
                Icon(Icons.Default.Build, null, Modifier.size(16.dp), tint = Accent)
                Spacer(Modifier.width(8.dp))
                val reason = if (isRunning) null else turnErrorReason(items)
                Column(Modifier.weight(1f)) {
                    Text(activityGroupTitle(entries), fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.labelMedium, color = Ink)
                    Text(reason ?: activityGroupSummary(entries), color = if (reason != null) Danger else Muted, style = MaterialTheme.typography.bodySmall,
                        maxLines = if (reason != null) 3 else 1, overflow = TextOverflow.Ellipsis)
                }
                // The red reason already says it failed; the badge would cut it short.
                if (reason == null) groupStatus?.let {
                    StatusBadge(it)
                }
            }
            if (expanded) {
                HorizontalDivider(Modifier.padding(vertical = 2.dp), color = Divider.copy(alpha = 0.7f))
                // Light mode: steps whose details stayed on the computer.
                val waiting = items.count { it.light }
                if (waiting > 0) LightDetailsNotice("$waiting 项操作的详细过程留在电脑上", fetchingDetails, progressPercent, onFetchDetails)
                val shown = entries.filterNot { it.primary.light }
                shown.forEachIndexed { index, entry ->
                    ActivityRow(entry, showGeneratedImages, onImageClick)
                    if (index != shown.lastIndex) HorizontalDivider(Modifier.padding(start = 28.dp, top = 2.dp, bottom = 2.dp), color = Divider.copy(alpha = 0.4f))
                }
            }
        }
    }
}

/** Light mode: details left on the computer, fetched (and kept on the phone) on request. */
@Composable
private fun LightDetailsNotice(text: String, fetching: Boolean, progressPercent: Int? = null, fetch: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(start = 28.dp, top = 2.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(if (fetching) progressPercent?.let { "正在取回 $it%" } ?: "正在查找详情…" else text, Modifier.weight(1f), color = Muted, style = MaterialTheme.typography.bodySmall)
        if (fetching) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Accent)
        else TextButton(fetch, contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 8.dp)) {
            Text("从电脑取回", style = MaterialTheme.typography.labelMedium)
        }
    }
}

@Composable
internal fun KhLinkMarkdown(content: String, modifier: Modifier = Modifier, reader: MarkdownReaderConfig? = null, fade: Float? = null) {
    val chatFiles = LocalComputerFiles.current
    if (reader == null) {
        // Light mode keeps pictures on the computer: each stays a link to tap.
        val showPictures = chatFiles != null && !chatFiles.vm.lightMode.collectAsState().value
        val parts = remember(content, chatFiles != null, showPictures) {
            splitChatMarkdownWithCitations(content, linkifyInline = chatFiles != null).flatMap { part ->
                if (part is ChatMarkdownPart.Markdown) splitChatPictures(part.text, showPictures) else listOf(part)
            }
        }
        val hasCards = remember(parts) { parts.any { it !is ChatMarkdownPart.Markdown } }
        if (hasCards) {
            Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val lastIdx = parts.lastIndex
                parts.forEachIndexed { index, part ->
                    when (part) {
                        is ChatMarkdownPart.Markdown -> KhLinkMarkdownBlock(
                            content = part.text,
                            modifier = Modifier.fillMaxWidth(),
                            reader = null,
                            fade = if (index == lastIdx) fade else null,
                        )
                        is ChatMarkdownPart.FileCard -> CodexFileCitationCard(
                            citation = part.citation,
                            files = chatFiles,
                        )
                        is ChatMarkdownPart.Picture -> if (chatFiles != null) androidx.compose.runtime.key(part.url) { ChatPicturePart(part, chatFiles) }
                    }
                }
            }
            return
        }
        val singleText = (parts.firstOrNull() as? ChatMarkdownPart.Markdown)?.text ?: content
        KhLinkMarkdownBlock(content = singleText, modifier = modifier, reader = null, fade = fade)
        return
    }
    KhLinkMarkdownBlock(content = content, modifier = modifier, reader = reader, fade = fade)
}

@Composable
private fun CodexFileCitationCard(citation: CodexFileCitation, files: ComputerFileSource?) {
    val (badgeIcon, badgeColor) = when {
        citation.isSpreadsheet -> Icons.Default.TableChart to Color(0xFF1D6F42)
        citation.isWordDocument -> Icons.Default.Description to Color(0xFF2B579A)
        citation.isPresentation -> Icons.Default.Slideshow to Color(0xFFD24726)
        citation.isPdf -> Icons.Default.PictureAsPdf to Color(0xFFC62828)
        else -> Icons.Default.InsertDriveFile to Accent
    }
    val shape = RoundedCornerShape(if (ChatLayout) 8.dp else 12.dp)
    val resolvedPath = remember(citation.path, files?.cwd) {
        resolveCitationComputerPath(citation.path, files?.cwd.orEmpty())
    }
    androidx.compose.foundation.text.selection.DisableSelection {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .clip(shape)
                .then(
                    if (files != null) Modifier.clickable {
                        files.vm.askComputerFile(resolvedPath, files.threadId)
                    } else Modifier,
                ),
            color = if (ChatLayout) SurfaceAlt else SurfaceBase,
            shape = shape,
            border = BorderStroke(1.dp, Divider),
        ) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    Modifier
                        .size(38.dp)
                        .background(badgeColor.copy(alpha = 0.12f), RoundedCornerShape(10.dp)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(badgeIcon, null, Modifier.size(21.dp), tint = badgeColor)
                }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(
                        citation.displayName,
                        color = Ink,
                        fontWeight = FontWeight.SemiBold,
                        style = MaterialTheme.typography.bodyMedium,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        citation.detailSubtitle,
                        color = Muted,
                        style = MaterialTheme.typography.labelSmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (files != null) {
                    Spacer(Modifier.width(10.dp))
                    Surface(
                        color = if (ChatLayout) SurfaceBase else SurfaceAlt,
                        shape = RoundedCornerShape(8.dp),
                        border = BorderStroke(0.75.dp, Divider),
                    ) {
                        Text(
                            "打开",
                            Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                            color = Ink,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun KhLinkMarkdownBlock(content: String, modifier: Modifier = Modifier, reader: MarkdownReaderConfig? = null, fade: Float? = null) {
    val reading = reader?.style
    val body = if (reading == null) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.bodyLarge.copy(
        color = reading.ink, fontFamily = reading.font, fontSize = 16.sp, lineHeight = 26.sp,
    )
    val bodySmall = if (reading == null) MaterialTheme.typography.bodySmall else body.copy(fontSize = 14.sp, lineHeight = 22.sp)
    val heading1 = if (reading == null) MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold) else body.copy(fontSize = 26.sp, lineHeight = 34.sp, fontWeight = FontWeight.Bold)
    val heading2 = if (reading == null) MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold) else body.copy(fontSize = 21.sp, lineHeight = 29.sp, fontWeight = FontWeight.Bold)
    val heading3 = if (reading == null) MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold) else body.copy(fontSize = 18.sp, lineHeight = 26.sp, fontWeight = FontWeight.Bold)
    val heading4 = body.copy(fontWeight = FontWeight.Bold)
    val code = bodySmall.copy(fontFamily = FontFamily.Monospace)
    // A link to a file on the computer asks before fetching it; web links open as before.
    val chatFiles = LocalComputerFiles.current
    val files = if (reader == null) chatFiles else remember(reader.view.path, reader.view.threadId, reader.vm) {
        ComputerFileSource(reader.view.threadId, "", reader.vm)
    }
    val web = androidx.compose.ui.platform.LocalUriHandler.current
    val context = LocalContext.current
    val uriHandler = remember(files, web, context, reader?.view?.path) {
        object : androidx.compose.ui.platform.UriHandler {
            override fun openUri(uri: String) {
                // A link to another desktop session ("#local_…") opens that conversation here.
                val session = sessionLinkId(uri)
                if (session != null) {
                    val target = files?.vm?.threads?.value?.let { linkedThread(it, session) }
                    if (target != null) OpenThreadRequests.pending.value = target.id
                    else android.widget.Toast.makeText(context, "这个对话还没同步到手机", android.widget.Toast.LENGTH_SHORT).show()
                    return
                }
                val path = if (reader != null) resolveMarkdownComputerPath(uri, reader.view.path)
                    else files?.let { computerPathFromLink(uri, it.cwd) }
                when {
                    path != null && files != null -> {
                        if (reader != null || isChatFileTarget(uri)) files.vm.askComputerFile(path, files.threadId)
                    }
                    files != null && isWebVideoLink(uri) -> files.vm.askWebVideo(uri)
                    else -> runCatching { web.openUri(uri) }
                }
            }
        }
    }
    // Parse synchronously, with one flavour and parser kept for the app's
    // life. The library's defaults build a new parser on every recomposition,
    // which re-created the parsed state: each bubble went blank for a frame
    // (the blink every few seconds) and, blank, lost its height, so the list
    // shifted by itself.
    // Paths written as inline code, local links the renderer cannot read and a
    // code block holding one path become tappable file links in a conversation.
    // Windows line endings (a .md file fetched from the computer) stop the parser from seeing tables.
    val shown = remember(content, files != null, reader != null) {
        val text = content.replace("\r\n", "\n")
        if (reader != null) fixCjkEmphasis(linkifyWebUrls(text))
        else {
            val compact = compactLocalMarkdownImages(text)
            fixCjkEmphasis(linkifyWebUrls(if (files != null) linkifyComputerPaths(linkifyLocalFileLinks(compact)) else compact))
        }
    }
    val markdownState = com.mikepenz.markdown.model.rememberMarkdownState(
        content = shown,
        flavour = MarkdownFlavour,
        parser = MarkdownParserShared,
        immediate = reader == null,
    )
    val colors = if (reading == null) com.mikepenz.markdown.m3.markdownColor() else com.mikepenz.markdown.m3.markdownColor(
        text = reading.ink, codeBackground = reading.code, inlineCodeBackground = reading.code,
        dividerColor = reading.divider, tableBackground = reading.table,
    )
    // A reply being typed out: its newest characters fade in (typingAlpha).
    val ink = colors.text.takeIf { it != Color.Unspecified } ?: androidx.compose.material3.LocalContentColor.current
    val annotator = remember(fade, ink) { khLinkMarkdownAnnotator(fade, ink) }
    androidx.compose.runtime.CompositionLocalProvider(
        androidx.compose.ui.platform.LocalUriHandler provides uriHandler,
        LocalMarkdownReaderStyle provides reading,
    ) {
    Markdown(
        markdownState,
        annotator = annotator,
        // The library animates each paragraph's size by default: a reply being
        // typed out grew behind its text, so the newest line showed cut in half
        // under the footer (2026-12-09). Text takes its size at once.
        animations = com.mikepenz.markdown.model.markdownAnimations(animateTextSize = { this }),
        colors = colors,
        typography = markdownTypography(
            text = body,
            code = code,
            inlineCode = code,
            h1 = heading1,
            h2 = heading2,
            h3 = heading3,
            h4 = heading4,
            h5 = heading4,
            h6 = heading4,
            quote = body,
            paragraph = body,
            ordered = body,
            bullet = body,
            list = body,
            table = body,
            textLink = if (reading == null) androidx.compose.ui.text.TextLinkStyles(
                style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold, textDecoration = androidx.compose.ui.text.style.TextDecoration.Underline).toSpanStyle(),
            ) else androidx.compose.ui.text.TextLinkStyles(style = androidx.compose.ui.text.SpanStyle(color = reading.accent, textDecoration = androidx.compose.ui.text.style.TextDecoration.Underline)),
        ),
        imageTransformer = reader?.images ?: com.mikepenz.markdown.model.NoOpImageTransformerImpl(),
        components = KhLinkMarkdownComponents,
        modifier = modifier,
        success = { state, components, innerModifier ->
            if (reader == null) com.mikepenz.markdown.compose.MarkdownSuccess(state, components, innerModifier)
            else SelectableDocument(innerModifier, state.node.children.size, 24, 20.dp, topInset = reader.topInsetDp.dp, onScrollDelta = reader.onScrollDelta) { first, end ->
                val part = remember(state, first, end) {
                    val nodes = state.node.children.subList(first, end)
                    state.copy(node = object : org.intellij.markdown.ast.ASTNode by state.node {
                        override val children = nodes
                    })
                }
                com.mikepenz.markdown.compose.MarkdownSuccess(part, components, Modifier.fillMaxWidth())
            }
        },
    )
    }
}

// Tables: the library's default gives every column the same width and cuts each
// cell to one line, so long text was elided while short columns left wide gaps.
// Here columns are laid out like a browser's auto table layout: each column is
// at least as wide as its longest unbreakable word, the remaining width goes to
// the columns with more text, and cells wrap instead of eliding. A table only
// scrolls sideways when it has too many columns to fit even at 64 dp each.
// 64 dp keeps three or four characters a line; narrower, a cell in a chat
// bubble read one character per line ("预/计/）", 2026-10-22), so a table that
// needs more room scrolls sideways instead.
private val TableMinColumn = 64.dp
private val TableMaxWord = 72.dp
private val TableMaxHeader = 96.dp
private val TableCellPadding = 8.dp

private enum class TableCellKind(val margin: Float) { Plain(1.03f), Bold(1.08f), Link(1.22f) }

private fun tableRows(table: org.intellij.markdown.ast.ASTNode): List<List<org.intellij.markdown.ast.ASTNode>> =
    table.children
        .filter { it.type == org.intellij.markdown.flavours.gfm.GFMElementTypes.HEADER || it.type == org.intellij.markdown.flavours.gfm.GFMElementTypes.ROW }
        .map { row -> row.children.filter { it.type == org.intellij.markdown.flavours.gfm.GFMTokenTypes.CELL } }

// Plain text of a cell, for measuring its natural width.
private fun tableCellPlainText(content: String, cell: org.intellij.markdown.ast.ASTNode): String =
    content.substring(cell.startOffset, cell.endOffset)
        .replace(Regex("\\[([^\\]]*)]\\([^)]*\\)"), "$1")
        .replace(Regex("[*_`~]"), "")
        .trim()

// Runs that a line break can't split: Latin words and numbers. CJK text breaks between any two characters.
private val TableWord = Regex("[^\\s\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]+")

/**
 * Column widths from each column's minimum (longest word) and natural (unwrapped) width.
 * Natural widths that fit are stretched to fill [available]; otherwise columns are raised from
 * their minimum towards one common width, so short columns are shown whole. When even
 * the minimums overflow, they shrink towards [floor] (long words then break mid-word); only when
 * every column at [floor] still overflows are the minimums returned and the table scrolls.
 */
internal fun tableColumnWidths(min: List<Float>, natural: List<Float>, available: Float, floor: Float = 0f): List<Float> {
    if (min.isEmpty()) return min
    val max = natural.mapIndexed { index, width -> maxOf(width, min[index]) }
    val maxTotal = max.sum()
    if (maxTotal <= available) {
        if (maxTotal <= 0f) return max
        val extra = available - maxTotal
        return max.map { it + extra * (it / maxTotal) }
    }
    val minTotal = min.sum()
    if (minTotal >= available) {
        // Cap the widest columns at one common width so short columns (ids, dates) keep theirs.
        if (floor * min.size >= available) return min
        val sorted = min.sorted()
        var below = 0f
        for ((index, width) in sorted.withIndex()) {
            val cap = (available - below) / (sorted.size - index)
            if (cap <= width) return min.map { minOf(it, maxOf(cap, floor)) }
            below += width
        }
        return min
    }
    // Raise every column towards one common width (never past its natural width), so short
    // columns are shown whole and the long ones share what's left.
    var low = 0f
    var high = max.max()
    repeat(30) {
        val level = (low + high) / 2
        if (min.indices.sumOf { minOf(max[it], maxOf(min[it], level)).toDouble() } > available) high = level else low = level
    }
    return min.indices.map { minOf(max[it], maxOf(min[it], low)) }
}

@Composable
private fun KhLinkMarkdownTable(model: com.mikepenz.markdown.compose.components.MarkdownComponentModel) {
    val readerStyle = LocalMarkdownReaderStyle.current
    val borderColor = readerStyle?.divider ?: Divider
    val headerColor = readerStyle?.table ?: SurfaceAlt
    val content = model.content
    val rows = remember(content, model.node) { tableRows(model.node) }
    if (rows.isEmpty()) return
    val columns = rows.maxOf { it.size }
    val style = model.typography.table
    val headerStyle = style.copy(fontWeight = FontWeight.Bold)
    val measurer = androidx.compose.ui.text.rememberTextMeasurer()
    val density = androidx.compose.ui.platform.LocalDensity.current
    val annotator = com.mikepenz.markdown.annotator.annotatorSettings()
    val (minWidths, naturalWidths) = remember(content, model.node, style) {
        with(density) {
            val padding = (TableCellPadding * 2).toPx()
            val floor = TableMinColumn.toPx()
            val wordCap = TableMaxWord.toPx()
            val headerCap = TableMaxHeader.toPx()
            val texts = rows.map { row -> row.map { tableCellPlainText(content, it) } }
            // Headers, emphasis and links render bold. Links also render wider than plain bold text
            // measures, so they get a bigger margin, which keeps short ids like "#212" on one line.
            val kind = rows.mapIndexed { index, row ->
                row.map { cell ->
                    val raw = content.substring(cell.startOffset, cell.endOffset)
                    when {
                        "](" in raw -> TableCellKind.Link
                        index == 0 || "**" in raw || "__" in raw -> TableCellKind.Bold
                        else -> TableCellKind.Plain
                    }
                }
            }
            fun width(text: String, kind: TableCellKind) =
                measurer.measure(text, if (kind == TableCellKind.Plain) style else headerStyle, softWrap = false).size.width * kind.margin
            // Widest value of [measure] over the cells of one column.
            fun widest(column: Int, measure: (String, TableCellKind) -> Float) =
                texts.indices.maxOfOrNull { row -> texts[row].getOrNull(column)?.let { measure(it, kind[row][column]) } ?: 0f } ?: 0f
            val min = (0 until columns).map { column ->
                val word = widest(column) { text, cellKind -> TableWord.findAll(text).maxOfOrNull { width(it.value, cellKind) } ?: 0f }
                // Keep a short header on one line, e.g. "实际转发量" rather than "实际转发" / "量".
                val header = texts.firstOrNull()?.getOrNull(column)?.let { width(it, TableCellKind.Bold) }?.takeIf { it <= headerCap } ?: 0f
                maxOf(floor, maxOf(minOf(word, wordCap), header) + padding + 1f)
            }
            val natural = (0 until columns).map { column -> widest(column, ::width) + padding + 1f }
            min to natural
        }
    }
    androidx.compose.foundation.layout.BoxWithConstraints(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        // Leave room for the outer border and the column dividers so a stretched table doesn't clip its right edge.
        val available = with(density) { (maxWidth - 1.dp - 0.5.dp * (columns - 1)).toPx() }
        val widths = tableColumnWidths(minWidths, naturalWidths, available, with(density) { TableMinColumn.toPx() }).map { with(density) { it.toDp() } }
        Surface(
            Modifier.horizontalScroll(rememberScrollState()),
            shape = RoundedCornerShape(6.dp),
            border = BorderStroke(0.5.dp, borderColor),
            color = Color.Transparent,
        ) {
            Column {
                rows.forEachIndexed { index, row ->
                    if (index > 0) HorizontalDivider(Modifier.width(widths.fold(0.5.dp * (columns - 1)) { sum, width -> sum + width }), color = borderColor.copy(alpha = 0.6f))
                    Row(Modifier.then(if (index == 0) Modifier.background(headerColor) else Modifier).height(androidx.compose.foundation.layout.IntrinsicSize.Min)) {
                        for (column in 0 until columns) {
                            if (column > 0) Box(Modifier.width(0.5.dp).fillMaxHeight().background(borderColor.copy(alpha = 0.6f)))
                            Box(Modifier.width(widths[column]).padding(horizontal = TableCellPadding, vertical = 6.dp)) {
                                row.getOrNull(column)?.let { cell ->
                                    com.mikepenz.markdown.compose.elements.MarkdownTableBasicText(
                                        content, cell, if (index == 0) headerStyle else style, Int.MAX_VALUE, TextOverflow.Clip, annotator,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** A picture or video in a reply, shown where the agent put it. */
@Composable
private fun ChatPicturePart(part: ChatMarkdownPart.Picture, files: ComputerFileSource) {
    val path = remember(part.url, files.cwd) { computerPathFromLink(part.url, files.cwd) }
    when {
        path == null -> Text("🖼 ${part.alt.ifBlank { part.url }}", color = Muted, style = MaterialTheme.typography.bodySmall)
        computerFileKind(path) == ComputerFileKind.VIDEO -> InlineComputerVideo(files, path, part.alt)
        else -> InlineComputerImage(files, path, part.alt)
    }
}

@Composable
private fun InlineComputerImage(source: ComputerFileSource, path: String, alt: String) {
    val id = remember(path, source.threadId) { source.vm.computerFileTransferKey(path, source.threadId) ?: "${source.threadId}|$path" }
    var attempt by remember(id) { mutableStateOf(0) }
    var failed by remember(id) { mutableStateOf<String?>(null) }
    var shown by remember(id) { mutableStateOf<Pair<java.io.File, Bitmap>?>(null) }
    LaunchedEffect(id, attempt) {
        failed = null
        suspend fun show(file: java.io.File) {
            val bitmap = ChatPictureMemory.bitmap(file) ?: withContext(Dispatchers.IO) { decodeInlineBitmap(file) } ?: error("这张图片无法在这里显示")
            ChatPictureMemory.keep(id, file, bitmap); shown = file to bitmap
        }
        try {
            val cached = source.vm.cachedInlineComputerFile(path, source.threadId)
            if (cached != null) runCatching { show(cached) }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it }
            if (cached == null || attempt > 0 || ChatPictureMemory.shouldRecheck(id)) show(source.vm.loadChatPicture(path, source.threadId))
            else if (shown == null) error("这张图片无法在这里显示")
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (error: Exception) {
            if (shown == null) failed = error.message?.let { if ("真实路径" in it) "电脑上没有找到这张图片" else it } ?: "图片加载失败"
        }
    }
    val current = shown
    if (current != null) {
        val bitmap = remember(current.second) { current.second.asImageBitmap() }
        PictureTile(bitmap, alt.ifBlank { "对话图片" }) { source.vm.showFetchedFile(FetchedFile(current.first, path, System.currentTimeMillis())) }
        return
    }
    val known = ChatPictureMemory.shape(id)
    val shape = PictureShape
    val room = if (known == null) Modifier.fillMaxWidth().height(140.dp) else Modifier.pictureSize(known.first, known.second)
    val problem = failed
    Row(
        room.clip(shape).background(SurfaceAlt).then(if (problem != null) Modifier.clickable { attempt++ } else Modifier).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center,
    ) {
        if (problem == null) {
            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Accent)
            Spacer(Modifier.width(8.dp))
            Text("正在加载图片…", color = Muted, style = MaterialTheme.typography.bodySmall)
        } else Column(Modifier.weight(1f, fill = false), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(alt.ifBlank { computerFileName(path) }, color = Ink, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("$problem，点按重试", color = Muted, style = MaterialTheme.typography.labelSmall)
            Text("打开文件", Modifier.clip(RoundedCornerShape(6.dp)).clickable { source.vm.askComputerFile(path, source.threadId) }.padding(horizontal = 10.dp, vertical = 6.dp),
                color = Accent, style = MaterialTheme.typography.labelMedium)
        }
    }
}

@Composable
private fun InlineComputerVideo(source: ComputerFileSource, path: String, alt: String) {
    var expanded by rememberSaveable(path, source.threadId) { mutableStateOf(source.vm.wasInlineVideoRequested(path, source.threadId)) }
    var failed by remember(path, source.threadId) { mutableStateOf<String?>(null) }
    val transfers by source.vm.computerFileTransfers.collectAsState()
    val shared = source.vm.computerFileTransferKey(path, source.threadId)?.let { transfers[it] }
    val cached by produceState<java.io.File?>(null, path, source.threadId, shared == null) {
        value = source.vm.cachedInlineComputerFile(path, source.threadId)
    }
    if (!expanded) {
        Surface(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable {
                failed = null; source.vm.rememberInlineVideo(path, source.threadId); expanded = true
            },
            color = SurfaceAlt,
            shape = RoundedCornerShape(12.dp),
            border = BorderStroke(0.5.dp, Divider),
        ) {
            Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("🎬", style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(alt.ifBlank { "视频" }, color = Ink, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    val label = failed ?: when {
                        shared != null && shared.total > 0 -> "正在取回 ${formatBytes(shared.received)} / ${formatBytes(shared.total)}"
                        shared != null -> "正在取回视频…"
                        cached != null -> "点击播放"
                        else -> "点击加载视频"
                    }
                    Text(label, color = if (failed == null) Muted else Danger, style = MaterialTheme.typography.labelSmall)
                }
            }
        }
        return
    }
    var preparing by remember(path, source.threadId) { mutableStateOf<Float?>(null) }
    var progress by remember(path, source.threadId) { mutableStateOf(0L to 0L) }
    val file by produceState<java.io.File?>(null, path, source.threadId) {
        try { value = source.vm.loadPlayableComputerVideo(path, source.threadId, { preparing = it }) { got, total -> preparing = null; progress = got to total } }
        catch (error: kotlinx.coroutines.CancellationException) {
            if (kotlinx.coroutines.currentCoroutineContext()[Job]?.isActive != true) throw error
            source.vm.forgetInlineVideo(path, source.threadId); failed = "已取消取回，点击重试"; expanded = false
        } catch (error: Exception) {
            source.vm.forgetInlineVideo(path, source.threadId); failed = error.message ?: "视频取回失败，点击重试"; expanded = false
        }
    }
    val loaded = file
    if (loaded == null) {
        Row(Modifier.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Accent)
            Spacer(Modifier.width(8.dp))
            val (got, total) = shared?.let { it.received to it.total } ?: progress
            Text(when {
                preparing != null -> "电脑正在压缩省流量版本 ${((preparing ?: 0f) * 100).toInt()}%"
                total > 0 -> "正在取回 ${formatBytes(got)} / ${formatBytes(total)}"
                else -> "正在加载视频…"
            }, color = Muted, style = MaterialTheme.typography.bodySmall)
        }
    } else {
        InlineVideo(source, loaded, path, RoundedCornerShape(12.dp))
    }
}

/**
 * Files the agent sent (Claude's SendUserFile), as the desktop shows them on
 * the reply: pictures straight away, a video as a still card that loads and
 * plays only when tapped (with 放大 for full screen), other files as a row.
 */
@Composable
private fun SentFilesBlock(item: HistoryItem) {
    val source = LocalComputerFiles.current
    val backend = LocalAgentBackend.current
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp, horizontal = if (ChatLayout) 0.dp else 2.dp), verticalAlignment = Alignment.Top) {
        if (ChatLayout) { ChatPeerAvatar(ChatAvatarSize); Spacer(Modifier.width(ChatAvatarGap + WeChatTail)) }
        Column(Modifier.widthIn(max = 300.dp).weight(1f, fill = false), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (item.text.isNotBlank()) Text(item.text, color = if (ChatLayout) Color(0xFF7F7F7F) else Muted, style = MaterialTheme.typography.bodySmall)
            item.files.forEach { file ->
                when {
                    source == null -> SentFileRow(file, null)
                    file.kind == "image" -> InlineComputerImage(source, file.path, file.name)
                    file.kind == "video" -> SentVideoCard(source, file)
                    else -> SentFileRow(file, source)
                }
            }
            if (item.status == "failed") Text("电脑端没有发出这些文件", color = Danger, style = MaterialTheme.typography.labelSmall)
        }
        if (ChatLayout) Spacer(Modifier.width(48.dp))
    }
}

@Composable
private fun SentFileRow(file: SentFile, source: ComputerFileSource?) {
    Surface(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(if (ChatLayout) 4.dp else 12.dp)).then(if (source != null) Modifier.clickable { source.vm.askComputerFile(file.path, source.threadId) } else Modifier),
        color = if (ChatLayout) Color.White else SurfaceAlt, shape = RoundedCornerShape(if (ChatLayout) 4.dp else 12.dp),
        border = if (ChatLayout) null else BorderStroke(0.5.dp, Divider),
    ) {
        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(file.name, color = Ink, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                if (file.size > 0) Text(formatBytes(file.size), color = Muted, style = MaterialTheme.typography.labelSmall)
            }
            Spacer(Modifier.width(10.dp))
            val ext = file.name.substringAfterLast('.', "").lowercase()
            val (fileIcon, fileTint) = when (ext) {
                "xlsx", "xlsm", "xls" -> Icons.Default.TableChart to Color(0xFF1D6F42)
                "docx", "doc" -> Icons.Default.Description to Color(0xFF2B579A)
                "pptx", "ppt" -> Icons.Default.Slideshow to Color(0xFFD24726)
                "pdf" -> Icons.Default.PictureAsPdf to Color(0xFFC62828)
                else -> Icons.Default.InsertDriveFile to Accent.copy(alpha = 0.8f)
            }
            Icon(fileIcon, null, Modifier.size(36.dp), tint = fileTint)
        }
    }
}

/** A video: nothing is fetched until tapped; then it comes over with progress and plays here, with a full-screen button. */
@Composable
private fun SentVideoCard(source: ComputerFileSource, file: SentFile) {
    var requested by rememberSaveable(file.path, source.threadId) { mutableStateOf(source.vm.wasInlineVideoRequested(file.path, source.threadId)) }
    var progress by remember(file.path, source.threadId) { mutableStateOf(0L to file.size) }
    var loaded by remember(file.path, source.threadId) { mutableStateOf<java.io.File?>(null) }
    var failed by remember(file.path, source.threadId) { mutableStateOf<String?>(null) }
    var preparing by remember(file.path, source.threadId) { mutableStateOf<Float?>(null) }
    val transfers by source.vm.computerFileTransfers.collectAsState()
    val shared = source.vm.computerFileTransferKey(file.path, source.threadId)?.let { transfers[it] }
    val cached by produceState<java.io.File?>(null, file.path, source.threadId, shared == null) {
        value = source.vm.cachedInlineComputerFile(file.path, source.threadId)
    }
    LaunchedEffect(requested, file.path, source.threadId) {
        if (!requested || loaded != null) return@LaunchedEffect
        failed = null
        try { loaded = source.vm.loadPlayableComputerVideo(file.path, source.threadId, { preparing = it }) { got, total -> preparing = null; progress = got to total } }
        catch (error: kotlinx.coroutines.CancellationException) {
            if (kotlinx.coroutines.currentCoroutineContext()[Job]?.isActive != true) throw error
            source.vm.forgetInlineVideo(file.path, source.threadId); failed = "已取消取回"; requested = false
        } catch (error: Exception) {
            source.vm.forgetInlineVideo(file.path, source.threadId); failed = error.message ?: "视频取回失败"; requested = false
        }
    }
    val shape = RoundedCornerShape(if (ChatLayout) 4.dp else 12.dp)
    // Loaded: the player takes the video's own shape (a portrait clip stands taller).
    loaded?.let { video -> InlineVideo(source, video, file.path, shape); return }
    Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f).clip(shape).background(Color.Black)) {
        run {
            Column(Modifier.fillMaxSize().clickable(enabled = !requested && shared == null) {
                source.vm.rememberInlineVideo(file.path, source.threadId); requested = true
            }, verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                if (requested || shared != null) {
                    val (got, total) = shared?.let { it.received to it.total } ?: progress
                    if (total > 0) CircularProgressIndicator({ (got.toFloat() / total).coerceIn(0f, 1f) }, Modifier.size(44.dp), color = Color.White, trackColor = Color.White.copy(alpha = 0.25f), strokeWidth = 3.dp)
                    else CircularProgressIndicator(Modifier.size(44.dp), color = Color.White, strokeWidth = 3.dp)
                    Spacer(Modifier.height(8.dp))
                    Text(when {
                        preparing != null -> "电脑正在压缩省流量版本 ${((preparing ?: 0f) * 100).toInt()}%"
                        total > 0 -> "正在取回 ${formatBytes(got)} / ${formatBytes(total)}"
                        else -> "正在取回视频…"
                    }, color = Color.White.copy(alpha = 0.85f), style = MaterialTheme.typography.labelSmall)
                } else {
                    Box(Modifier.size(56.dp).background(Color.White.copy(alpha = 0.18f), CircleShape).border(1.5.dp, Color.White.copy(alpha = 0.85f), CircleShape), contentAlignment = Alignment.Center) {
                        Icon(Icons.Default.PlayArrow, "加载并播放", Modifier.size(34.dp), tint = Color.White)
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(failed ?: if (cached != null) "点击播放" else if (file.size >= 20L * 1024 * 1024) "点击播放（省流量版）" else "点击加载播放", color = if (failed != null) Color(0xFFFF8A80) else Color.White.copy(alpha = 0.85f), style = MaterialTheme.typography.labelSmall)
                }
            }
            Row(Modifier.align(Alignment.BottomStart).fillMaxWidth().background(Color.Black.copy(alpha = 0.35f)).padding(horizontal = 10.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.Movie, null, Modifier.size(14.dp), tint = Color.White.copy(alpha = 0.9f))
                Spacer(Modifier.width(6.dp))
                Text(file.name, Modifier.weight(1f), color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelSmall)
                if (file.size > 0) Text(formatBytes(file.size), color = Color.White.copy(alpha = 0.8f), style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}

/**
 * A video playing inside the conversation, with a full-screen button. While
 * the full-screen viewer shows the same video this one is paused, and it
 * continues from where the viewer stopped once that closes.
 */
@Composable
private fun InlineVideo(source: ComputerFileSource, file: java.io.File, path: String, shape: androidx.compose.ui.graphics.Shape, modifier: Modifier = Modifier) {
    val viewing by source.vm.computerFileView.collectAsState()
    var aspect by remember(file) { mutableFloatStateOf(16f / 9f) }
    Column(modifier.fillMaxWidth()) {
        KhVideoPlayer(
            file,
            Modifier.fillMaxWidth().aspectRatio(aspect.coerceIn(0.75f, 2.4f)).clip(shape),
            autoPlay = true,
            suspended = viewing?.file?.absolutePath == file.absolutePath,
            onFullscreen = { source.vm.showFetchedFile(FetchedFile(file, path, System.currentTimeMillis())) },
            onAspect = { aspect = it },
        )
        // The small copy plays here; the full render is one tap away.
        if (isComputerVideoPreview(file.name)) Row(Modifier.fillMaxWidth().padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("省流量版 720p · ${formatBytes(file.length())}", Modifier.weight(1f), color = Muted, style = MaterialTheme.typography.labelSmall)
            Text("看原片", Modifier.clip(RoundedCornerShape(6.dp)).clickable { source.vm.askComputerFile(path, source.threadId) }.padding(horizontal = 8.dp, vertical = 4.dp),
                color = Accent, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Medium)
        }
    }
}

private fun decodeInlineBitmap(file: java.io.File): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.absolutePath, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    // Wide enough for the conversation; a tap opens the file itself.
    while (minOf(bounds.outWidth, bounds.outHeight) / sample > 1600 || maxOf(bounds.outWidth, bounds.outHeight) / sample > 3600) sample *= 2
    return runCatching { BitmapFactory.decodeFile(file.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample }) }.getOrNull()
}

private val KhLinkMarkdownComponents = com.mikepenz.markdown.compose.components.markdownComponents(
    table = { model -> KhLinkMarkdownTable(model) },
    codeFence = { model -> KhLinkCodeBlock(markdownCodeText(model.node, model.content), model.typography.code, markdownFenceLanguage(model.node, model.content)) },
    codeBlock = { model -> KhLinkCodeBlock(markdownCodeText(model.node, model.content), model.typography.code) },
)

/**
 * A code block in a reply: long lines wrap instead of scrolling sideways (a
 * command could not be read whole on the phone), and the button at the top
 * right copies the code alone, without the fences.
 */
@Composable
private fun KhLinkCodeBlock(code: String, style: androidx.compose.ui.text.TextStyle, language: String? = null) {
    val context = LocalContext.current
    // Shell blocks in a reply can be run on the computer (phone-shell-2026-11.md).
    val shellRunner = LocalShellRunner.current?.takeIf { isShellLanguage(language) && code.isNotBlank() }
    var shellDialog by remember { mutableStateOf(false) }
    val readerStyle = LocalMarkdownReaderStyle.current
    val ink = readerStyle?.ink ?: Ink
    val shape = RoundedCornerShape(8.dp)
    Box(
        Modifier.fillMaxWidth().padding(vertical = 4.dp).clip(shape)
            .background(readerStyle?.code ?: P.codeBlock)
            .then(Modifier),
    ) {
        Text(code, Modifier.fillMaxWidth().padding(start = 10.dp, top = 8.dp, bottom = 8.dp, end = if (shellRunner != null) 68.dp else 36.dp), style = style, color = ink, softWrap = true)
        if (shellRunner != null) Icon(
            Icons.Default.PlayArrow, "在电脑上运行",
            Modifier.align(Alignment.TopEnd).padding(top = 2.dp, end = 32.dp).size(30.dp).clip(CircleShape).clickable { shellDialog = true }.padding(5.dp),
            tint = readerStyle?.muted ?: Accent,
        )
        Icon(
            Icons.Default.ContentCopy, "复制代码",
            Modifier.align(Alignment.TopEnd).padding(2.dp).size(30.dp).clip(CircleShape).clickable {
                val clipboard = context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return@clickable
                clipboard.setPrimaryClip(ClipData.newPlainText("khLink 代码", code))
                Toast.makeText(context, "已复制", Toast.LENGTH_SHORT).show()
            }.padding(7.dp),
            tint = readerStyle?.muted ?: Muted,
        )
    }
    if (shellDialog && shellRunner != null) ShellRunDialog(shellRunner, code, language) { shellDialog = false }
}

private val MarkdownFlavour = org.intellij.markdown.flavours.gfm.GFMFlavourDescriptor()
private val MarkdownParserShared = org.intellij.markdown.parser.MarkdownParser(MarkdownFlavour)

@Composable
private fun ActivityRow(
    entry: ActivityEntry,
    showGeneratedImages: Boolean = true,
    onImageClick: (HistoryImage) -> Unit,
) {
    val item = entry.primary
    var expanded by rememberSaveable("activity-detail-v2:${item.id}") { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().clickable { expanded = !expanded }.padding(vertical = 5.dp), verticalAlignment = Alignment.Top) {
            Icon(if (expanded) Icons.Default.ExpandMore else Icons.Default.ChevronRight, if (expanded) "收起详情" else "展开详情", Modifier.size(16.dp), tint = Muted)
            Spacer(Modifier.width(4.dp))
            Icon(itemIcon(item), null, Modifier.padding(top = 1.dp).size(15.dp), tint = itemAccent(item))
            Spacer(Modifier.width(8.dp))
            Column(Modifier.weight(1f)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(itemLabel(item, LocalAgentName.current), fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.labelMedium, color = Ink)
                    Spacer(Modifier.weight(1f))
                    entry.status?.let { Text(itemStatusLabel(it), color = statusColor(it), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Medium) }
                }
                Text(itemPreview(item), maxLines = if (expanded) 1 else 2, overflow = TextOverflow.Ellipsis, color = Muted, style = MaterialTheme.typography.bodySmall)
            }
        }
        if (expanded) {
            Surface(
                Modifier.fillMaxWidth().padding(start = 26.dp, bottom = 6.dp),
                color = SurfaceBase,
                shape = RoundedCornerShape(8.dp),
                border = BorderStroke(0.5.dp, Divider.copy(alpha = 0.6f)),
            ) {
                Column(Modifier.padding(8.dp)) {
                    SelectionContainer {
                        if (item.type == "reasoning" || item.type == "plan") {
                            KhLinkMarkdown(activityDetailText(item), modifier = Modifier.fillMaxWidth())
                        } else {
                            Surface(
                                color = P.detail,
                                shape = RoundedCornerShape(6.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    activityDetailText(item),
                                    Modifier.padding(8.dp),
                                    fontFamily = FontFamily.Monospace,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = Ink,
                                )
                            }
                        }
                    }
                    entry.outputs.forEach { output ->
                        HorizontalDivider(Modifier.padding(vertical = 8.dp), color = Divider.copy(alpha = 0.6f))
                        Text("执行结果", fontWeight = FontWeight.SemiBold, color = Muted, style = MaterialTheme.typography.labelSmall)
                        Spacer(Modifier.height(4.dp))
                        SelectionContainer {
                            Surface(
                                color = P.detail,
                                shape = RoundedCornerShape(6.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    output.text.ifBlank { "（无可见输出）" },
                                    Modifier.padding(8.dp),
                                    fontFamily = FontFamily.Monospace,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = Ink,
                                )
                            }
                        }
                        if (output.images.isNotEmpty()) HistoryImageStrip(output.images, onImageClick)
                    }
                    if (item.images.isNotEmpty()) HistoryImageStrip(item.images, onImageClick)
                    if (item.imageRefs.isNotEmpty()) ImageRefsCard(item.id, item.imageRefs, autoLoadsImageRefs(item), onImageClick)
                    if (showGeneratedImages && item.generatedImages.isNotEmpty()) {
                        HistoryImageStrip(item.generatedImages, onImageClick)
                    }
                    if (showGeneratedImages && item.generatedImageRefs.isNotEmpty()) ImageRefsCard(item.id + ":generated", item.generatedImageRefs, true, onImageClick)
                    if (item.truncated) Text("内容较长，已保留摘要与首尾片段", color = Warm, style = MaterialTheme.typography.labelSmall)
                }
            }
        }
    }
}

@Composable
private fun HistoryImagePreviewDialog(image: HistoryImage, close: () -> Unit) {
    val bitmap by produceState<ImageBitmap?>(initialValue = null, image.data) {
        value = withContext(Dispatchers.Default) { decodeDataUri(image.data, 4096) }
    }
    PictureViewer(bitmap, "电脑端图像", "关闭图像", close)
}

private fun isActivityItem(item: HistoryItem) = item.type in setOf("commandExecution", "fileChange", "mcpToolCall", "webSearch", "imageView", "imageGeneration", "collabAgentToolCall", "error", "turnError")

/** A context compaction, shown as a line across the conversation as Codex Desktop does. */
@Composable
private fun CompactionNotice(item: HistoryItem) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        HorizontalDivider(Modifier.weight(1f), color = Divider.copy(alpha = 0.7f))
        Icon(Icons.Default.Compress, null, Modifier.padding(horizontal = 6.dp).size(14.dp), tint = Muted)
        Text(item.text.ifBlank { "上下文已压缩" }.replace("自动压缩", "压缩") + (if (item.durationMs > 0) " · 用时 ${formatTurnDuration(item.durationMs)}" else ""),
            color = Muted, style = MaterialTheme.typography.labelSmall)
        Spacer(Modifier.width(6.dp))
        HorizontalDivider(Modifier.weight(1f), color = Divider.copy(alpha = 0.7f))
    }
}

/** Codex's official notice that the server answered this turn with another model. */
@Composable
private fun ModelRerouteNotice(item: HistoryItem) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Default.SwapHoriz, null, Modifier.padding(end = 6.dp).size(14.dp), tint = Danger)
        Text(item.text.ifBlank { "本轮由其他模型回答" }, color = Danger, style = MaterialTheme.typography.labelSmall)
    }
}

/** A context compaction running now: the line a finished one leaves, with a spinner until it ends. */
@Composable
private fun LiveCompactionNotice() {
    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        HorizontalDivider(Modifier.weight(1f), color = Divider.copy(alpha = 0.7f))
        CircularProgressIndicator(Modifier.padding(horizontal = 6.dp).size(12.dp), strokeWidth = 1.5.dp, color = Muted)
        Text("正在压缩上下文…", color = Muted, style = MaterialTheme.typography.labelSmall)
        Spacer(Modifier.width(6.dp))
        HorizontalDivider(Modifier.weight(1f), color = Divider.copy(alpha = 0.7f))
    }
}

/** Claude's next-step box: tapping an option sends its reply directly. */
@Composable
private fun ClaudeNextStepCard(
    item: HistoryItem,
    active: Boolean,
    hasDraft: Boolean,
    accountSwitching: Boolean,
    choose: (ClaudeNextStepAction) -> Boolean,
) {
    val step = item.nextStep
    var submitting by remember(item.id, active) { mutableStateOf(false) }
    val canChoose = active && !hasDraft && !accountSwitching && !submitting
    Surface(
        Modifier.fillMaxWidth().padding(start = if (ChatLayout) ChatIndent else 2.dp, end = 2.dp, top = 3.dp, bottom = 3.dp),
        shape = RoundedCornerShape(14.dp), color = SurfaceBase,
        border = BorderStroke(1.dp, if (active) Accent.copy(alpha = 0.55f) else Divider),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(claudeNextStepHeading(step, active), color = if (active) Accent else Muted,
                fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.labelLarge)
            if (step == null) Text(item.text, color = Ink, style = MaterialTheme.typography.bodyMedium)
            else {
                if (step.recap.isNotBlank()) Text(step.recap, color = Muted, style = MaterialTheme.typography.bodyMedium)
                if (step.ask.isNotBlank()) Text(step.ask, color = Ink, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyLarge)
                step.actions.forEach { action ->
                    OutlinedButton(
                        onClick = {
                            if (active && !hasDraft && !accountSwitching && !submitting) {
                                submitting = true
                                if (!choose(action)) submitting = false
                            }
                        },
                        enabled = canChoose,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(action.label)
                    }
                }
                if (active) Text(
                    claudeNextStepHint(step, hasDraft, accountSwitching),
                    color = Muted, style = MaterialTheme.typography.labelMedium,
                )
                else if (item.status == "failed") Text("卡片未显示成功，可在输入框继续对话。", color = Muted, style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}

/**
 * Desktop task list for a turn (Claude Code / Antigravity). Open while that
 * turn runs, folded to one line (progress and the step now running) otherwise;
 * a tap toggles it.
 */
@Composable
private fun ClaudeTaskListCard(item: HistoryItem, list: ClaudeTaskList, running: Boolean) {
    var expanded by rememberSaveable(item.id, running) { mutableStateOf(running) }
    val progress by animateFloatAsState(list.done.toFloat() / list.steps.size, KhMotion.element(), label = "task-progress")
    val headerSummary = when {
        expanded && running && list.currentNumber != null -> "正在执行第 ${list.currentNumber} 步"
        expanded && !running && list.hasFailed -> "有步骤失败"
        expanded && list.finished -> "全部完成"
        expanded -> ""
        list.current != null && list.currentNumber != null -> "第${list.currentNumber}步 · ${list.current!!.content}"
        list.hasFailed -> "有步骤失败"
        list.finished -> "全部完成"
        else -> ""
    }
    val headerSummaryColor = when {
        expanded && running && list.currentNumber != null -> Warm
        list.hasFailed && !running -> Danger
        list.finished -> Accent
        else -> Muted
    }
    Surface(
        Modifier.fillMaxWidth().padding(start = if (ChatLayout) ChatIndent else 2.dp, end = 2.dp, top = 2.dp, bottom = 2.dp),
        shape = RoundedCornerShape(14.dp), color = SurfaceBase,
        border = BorderStroke(
            if (running) 1.dp else 0.5.dp,
            when {
                running -> Accent.copy(alpha = 0.35f)
                list.hasFailed -> Danger.copy(alpha = 0.35f)
                else -> Divider
            },
        ),
    ) {
        Column(Modifier.clickable { expanded = !expanded }.padding(horizontal = 12.dp, vertical = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(18.dp), contentAlignment = Alignment.Center) {
                    when {
                        list.finished -> Icon(Icons.Default.CheckCircle, null, Modifier.size(18.dp), tint = Accent)
                        !running && list.hasFailed -> Icon(Icons.Default.Error, null, Modifier.size(18.dp), tint = Danger)
                        else -> CircularProgressIndicator(progress = { progress }, modifier = Modifier.size(15.dp), color = Accent, trackColor = Divider, strokeWidth = 2.dp)
                    }
                }
                Spacer(Modifier.width(8.dp))
                Text("任务清单", color = Ink, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.labelLarge)
                Spacer(Modifier.width(6.dp))
                Text("${list.done}/${list.steps.size}", color = Muted, style = MaterialTheme.typography.labelMedium)
                Spacer(Modifier.width(10.dp))
                Text(
                    headerSummary,
                    Modifier.weight(1f), color = headerSummaryColor, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelMedium,
                )
                Icon(if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore, if (expanded) "收起任务清单" else "展开任务清单", Modifier.size(18.dp), tint = Muted)
            }
            AnimatedVisibility(expanded, enter = expandVertically(KhMotion.element()) + fadeIn(), exit = shrinkVertically(KhMotion.element()) + fadeOut()) {
                Column(Modifier.padding(top = 10.dp, start = 1.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    list.steps.forEach { step -> ClaudeTaskStepRow(step, running) }
                }
            }
        }
    }
}

@Composable
private fun ClaudeTaskStepRow(step: ClaudeTaskStep, running: Boolean) {
    Row(verticalAlignment = Alignment.Top) {
        Box(Modifier.padding(top = 2.dp).size(16.dp), contentAlignment = Alignment.Center) {
            when (step.status) {
                "completed" -> Icon(Icons.Default.CheckCircle, null, Modifier.size(15.dp), tint = Accent.copy(alpha = 0.8f))
                "in_progress" -> if (running) {
                    val clock = rememberLowRateClock()
                    Box(Modifier.size(9.dp).graphicsLayer { alpha = 0.35f + 0.65f * breathPhase(clock.value, 800) }.background(Warm, CircleShape))
                } else Icon(Icons.Default.RadioButtonChecked, null, Modifier.size(15.dp), tint = Warm)
                "failed" -> Icon(Icons.Default.Error, null, Modifier.size(15.dp), tint = Danger)
                "skipped" -> Icon(Icons.Default.Close, null, Modifier.size(14.dp), tint = Muted.copy(alpha = 0.55f))
                else -> Icon(Icons.Default.RadioButtonUnchecked, null, Modifier.size(15.dp), tint = Muted.copy(alpha = 0.45f))
            }
        }
        Spacer(Modifier.width(8.dp))
        Text(
            step.content,
            Modifier.weight(1f),
            color = when (step.status) {
                "in_progress" -> Ink
                "failed" -> Danger
                "completed", "skipped" -> Muted
                else -> Muted.copy(alpha = 0.85f)
            },
            fontWeight = if (step.status == "in_progress") FontWeight.SemiBold else FontWeight.Normal,
            textDecoration = if (step.status == "skipped") TextDecoration.LineThrough else TextDecoration.None,
            style = MaterialTheme.typography.bodySmall,
        )
        if (step.status == "in_progress") {
            Spacer(Modifier.width(6.dp))
            Text(
                if (running) "进行中" else "当前",
                color = Warm,
                fontWeight = FontWeight.Medium,
                style = MaterialTheme.typography.labelSmall,
            )
        }
    }
}

/** A non-blocking Codex question, answered with the desktop's original reply format. */
@Composable
private fun CodexQuestionCard(questions: List<CodexQuestion>, answers: Map<String, String>, pending: Map<String, PendingCodexAnswer>,
    drafts: Map<String, String>, skipped: Set<String>, skipping: Set<String>, skip: ((CodexQuestion, Boolean) -> Unit)?, answer: (CodexQuestion, String) -> Unit, draft: (CodexQuestion, String) -> Unit,
    submit: (List<CodexQuestion>) -> Unit, clearFailed: (String) -> Unit, write: (CodexQuestion, Boolean) -> Unit) {
    if (questions.isEmpty()) return
    Surface(
        Modifier.fillMaxWidth().padding(start = if (ChatLayout) ChatIndent else 2.dp, end = 2.dp, top = 3.dp, bottom = 3.dp),
        shape = RoundedCornerShape(14.dp),
        color = SurfaceBase,
        border = BorderStroke(1.dp, if (questions.all { answers.containsKey(it.id) }) Divider.copy(alpha = 0.6f) else Accent.copy(alpha = 0.55f)),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.AutoMirrored.Filled.HelpOutline, null, Modifier.size(18.dp), tint = Accent)
                Spacer(Modifier.width(6.dp))
                Text("Codex 在问你", fontWeight = FontWeight.SemiBold, color = Ink, style = MaterialTheme.typography.labelLarge)
                Spacer(Modifier.weight(1f))
                Text("不影响任务继续执行", color = Muted, style = MaterialTheme.typography.labelSmall)
            }
            CodexQuestionGroups(questions, answers, pending, drafts, skipped, skipping, skip, answer, draft, submit, clearFailed, write)
        }
    }
}

@Composable
private fun CodexQuestionGroups(questions: List<CodexQuestion>, answers: Map<String, String>, pending: Map<String, PendingCodexAnswer>,
    drafts: Map<String, String>, skipped: Set<String>, skipping: Set<String>, skip: ((CodexQuestion, Boolean) -> Unit)?, answer: (CodexQuestion, String) -> Unit, draft: (CodexQuestion, String) -> Unit,
    submit: (List<CodexQuestion>) -> Unit, clearFailed: (String) -> Unit, write: (CodexQuestion, Boolean) -> Unit) {
    codexQuestionGroups(questions).forEach { group ->
        val grouped = group.size > 1
        val blocked = group.any { it.id in answers || it.id in pending || it.id in skipped || it.id in skipping }
        group.forEach { question ->
            val progress = when {
                question.id in skipped -> "已跳过"
                question.id in skipping -> "正在提交…"
                else -> pending[question.id]?.label
            }
            CodexQuestionBody(question, answers[question.id], progress, skip?.takeUnless { blocked }?.let { { it(question, grouped) } }, if (grouped) drafts[question.id] else null, grouped, { write(question, grouped) }) {
                if (grouped) draft(question, it) else answer(question, it)
            }
        }
        val waiting = group.mapNotNull { pending[it.id] }
        if (group.none { it.id in answers } && waiting.isNotEmpty() && waiting.all { it.failedIds.isNotEmpty() }) {
            TextButton({ waiting.flatMap { it.failedIds }.distinct().forEach(clearFailed) }) { Text("重新选择") }
        }
        if (grouped && !blocked) {
            val count = group.count { it.id in drafts }
            Text("已处理 $count / ${group.size}", color = Muted, style = MaterialTheme.typography.bodySmall)
            Button(onClick = { submit(group) }, enabled = count == group.size, modifier = Modifier.fillMaxWidth()) {
                Text("提交全部回答")
            }
        }
    }
}

@Composable
private fun CodexQuestionBody(question: CodexQuestion, answered: String?, pending: String? = null,
    skip: (() -> Unit)?, selected: String? = null, draftMode: Boolean, write: () -> Unit, answer: (String) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(question.question, color = Ink, style = MaterialTheme.typography.bodyMedium)
        if (answered != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.CheckCircle, null, Modifier.size(16.dp), tint = Accent)
                Spacer(Modifier.width(6.dp))
                Text("已回答：$answered", color = Muted, style = MaterialTheme.typography.bodySmall)
            }
        } else if (pending != null) {
            Text(pending, color = Muted, style = MaterialTheme.typography.bodySmall)
        } else {
            if (draftMode && selected != null) Text(if (selected.isEmpty()) "提交时跳过" else "已选择：$selected", color = Accent, style = MaterialTheme.typography.bodySmall)
            question.options.forEach { option ->
                OutlinedButton({ answer(option) }, Modifier.fillMaxWidth(), shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, if (selected == option) Accent else Divider)) {
                    Text(option, Modifier.fillMaxWidth(), color = Ink, style = MaterialTheme.typography.bodyMedium)
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(write) { Text(if (question.options.isEmpty()) "回答" else "其他回答…") }
                if (skip != null) TextButton(skip) { Text("跳过", color = Muted) }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CustomCodexAnswer(question: CodexQuestion, selected: String?, draftMode: Boolean, dismiss: () -> Unit, answer: (String) -> Unit) {
    var text by rememberSaveable(question.id) { mutableStateOf(selected.orEmpty().takeUnless { it in question.options }.orEmpty()) }
    val density = LocalDensity.current
    var liftPx by remember(question.id) { mutableFloatStateOf(0f) }
    val maxLiftPx = with(density) { 144.dp.toPx() }
    val drag = rememberDraggableState { delta -> liftPx = (liftPx - delta).coerceIn(0f, maxLiftPx) }
    // Opened to type: the keyboard comes up by itself.
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { delay(250); runCatching { focus.requestFocus() } }
    androidx.compose.material3.ModalBottomSheet(
        onDismissRequest = dismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        dragHandle = {
            Box(Modifier.fillMaxWidth().draggable(drag, Orientation.Vertical)
                .semantics { contentDescription = "上下拖动回复框" }, contentAlignment = Alignment.Center) {
                BottomSheetDefaults.DragHandle()
            }
        },
        contentWindowInsets = { WindowInsets.ime.union(WindowInsets.navigationBars) },
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp).padding(bottom = with(density) { liftPx.toDp() })) {
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("回答 Codex", style = MaterialTheme.typography.titleLarge)
                Text(question.question, color = Muted, style = MaterialTheme.typography.bodySmall)
                OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth().focusRequester(focus), placeholder = { Text("你的回答") }, minLines = 2, maxLines = 5)
            }
            Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), horizontalArrangement = Arrangement.End) {
                TextButton(dismiss) { Text("取消") }
                Button({ answer(text.trim()) }, enabled = text.isNotBlank()) { Text(if (draftMode) "确定" else "发送") }
            }
        }
    }
}

// Name of the agent that owns the open thread ("Codex" / "Claude"), for message labels.
// Use the backend identity for artwork; translated display names are not IDs.
private val LocalAgentBackend = androidx.compose.runtime.staticCompositionLocalOf { "codex" }
private val LocalAgentName = androidx.compose.runtime.staticCompositionLocalOf { "Codex" }

private const val BACKGROUND_FETCH_HINT = "取完会自动打开。不想等可以点「后台取回」，屏幕边上的小圆圈会显示进度，变成绿色对勾后点它就能打开。"

/** Links in the conversation on screen that point at computer files, relative to its folder. */
private class ComputerFileSource(val threadId: String?, val cwd: String, val vm: BridgeViewModel)
private val LocalComputerFiles = androidx.compose.runtime.staticCompositionLocalOf<ComputerFileSource?> { null }

/**
 * Asks before fetching a linked computer file (nothing is downloaded until
 * then), shows progress while it comes over, and hands it to the phone's app.
 */
@Composable
internal fun ComputerFileDialog(vm: BridgeViewModel) {
    val state by vm.computerFile.collectAsState()
    val load = state ?: return
    val name = computerFileName(load.path)
    val loading = load.confirmed && load.error == null
    // A video can be watched as the computer's small 720p copy instead of fetching the whole render.
    val video = computerFileKind(name) == ComputerFileKind.VIDEO && !isComputerVideoPreview(name)
    val asking = !load.confirmed && load.legacyFile == null && load.error == null
    AlertDialog(
        onDismissRequest = { if (loading) vm.minimizeComputerFileToBackground() else vm.dismissComputerFile() },
        // A stray tap outside must not throw away a long download (a video).
        properties = DialogProperties(dismissOnClickOutside = !loading),
        title = { Text(if (load.error != null) "没能打开" else if (load.confirmed) "正在从电脑取回" else if (load.legacyFile != null) "找到以前取回的文件" else "打开电脑上的文件？") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(name, fontWeight = FontWeight.SemiBold)
                Text(load.path, color = Muted, style = MaterialTheme.typography.bodySmall)
                when {
                    load.error != null -> Text(load.error, color = Danger, style = MaterialTheme.typography.bodySmall)
                    load.confirmed && load.preparing != null -> {
                        LinearProgressIndicator({ load.preparing.coerceIn(0f, 1f) }, Modifier.fillMaxWidth())
                        Text("电脑正在压缩省流量版本 ${(load.preparing * 100).toInt()}%", color = Muted, style = MaterialTheme.typography.labelSmall)
                        Text(BACKGROUND_FETCH_HINT, color = Muted, style = MaterialTheme.typography.bodySmall)
                    }
                    load.confirmed -> {
                        if (load.total > 0) LinearProgressIndicator({ (load.received.toFloat() / load.total).coerceIn(0f, 1f) }, Modifier.fillMaxWidth())
                        else LinearProgressIndicator(Modifier.fillMaxWidth())
                        Text(if (load.total > 0) "${imageSizeLabel(load.received)} / ${imageSizeLabel(load.total)}" + (if (load.bytesPerSecond > 0) " · ${imageSizeLabel(load.bytesPerSecond)}/s" else "") else "连接中…", color = Muted, style = MaterialTheme.typography.labelSmall)
                        Text(BACKGROUND_FETCH_HINT, color = Muted, style = MaterialTheme.typography.bodySmall)
                    }
                    load.legacyFile != null -> Text("旧版本没有记录文件来自哪台电脑。确认是当前电脑的文件后，可以直接打开本机副本；以后会自动打开。", color = Muted, style = MaterialTheme.typography.bodySmall)
                    video -> Text("省流量播放：电脑先压成 720p 小视频再传过来，通常只有原片的几分之一。要看原画质，选「下载并打开」：原片取回手机后在 khLink 里打开，也可以再保存到手机或用其他应用打开。", color = Muted, style = MaterialTheme.typography.bodySmall)
                    else -> Text("文件会从电脑取回到手机，在 khLink 里打开；也可以保存到手机或用其他应用打开。", color = Muted, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            if (load.legacyFile != null && !load.confirmed && load.error == null) TextButton({ vm.openLegacyComputerFile(load) }) { Text("打开本机副本") }
            else if (asking && video) TextButton({ vm.openComputerVideoPreview(load.path, load.threadId) }) { Text("省流量播放") }
            else if (load.error != null && load.preview) TextButton({ vm.openComputerVideoPreview(load.path, load.threadId) }) { Text("重试") }
            else if (!load.confirmed || load.error != null) TextButton({ vm.openComputerFile(load.path, load.threadId, load.force) }) { Text(if (load.error != null) "重试" else "下载并打开") }
        },
        dismissButton = { Row {
            if (load.legacyFile != null && !load.confirmed && load.error == null) TextButton({ vm.openComputerFile(load.path, load.threadId, force = true) }) { Text("重新取回") }
            if (asking && video) TextButton({ vm.openComputerFile(load.path, load.threadId, load.force) }) { Text("下载并打开") }
            if (loading) {
                TextButton(vm::minimizeComputerFileToBackground) { Text("后台取回") }
                TextButton(vm::cancelComputerFile) { Text(if (load.preview) "取消" else "取消取回") }
            } else TextButton(vm::dismissComputerFile) { Text("关闭") }
        } },
    )
}

/** Where the conversation on screen loads images a tool returned. */
private class ToolImageSource(val threadId: String, val vm: BridgeViewModel)
private val LocalToolImages = androidx.compose.runtime.staticCompositionLocalOf<ToolImageSource?> { null }

internal fun imageSizeLabel(bytes: Long): String = when {
    bytes >= 1024 * 1024 -> String.format(java.util.Locale.ROOT, "%.1f MB", bytes / 1024.0 / 1024.0)
    bytes > 0 -> "${(bytes + 1023) / 1024} KB"
    else -> ""
}

/**
 * Screenshots and other images a Claude tool returned. Each loads when its row
 * comes on screen; in light mode it waits for a tap.
 */
@Composable
private fun ToolImagesCard(item: HistoryItem, onImageClick: (HistoryImage) -> Unit) =
    ImageRefsCard(item.id, item.imageRefs, autoLoadsImageRefs(item), onImageClick)

/**
 * Images kept on the computer (Claude tool screenshots, Codex screenshots and
 * generated pictures from connector 0.2.187). Ones already on this phone show
 * at once; the rest load when their row comes on screen. Light mode loads only
 * [autoLoad] ones (generated pictures, images in a reply) and leaves tool
 * screenshots to a tap. Syncing never downloads pictures nobody looks at.
 */
@Composable
private fun ImageRefsCard(key: String, refs: List<HistoryImageRef>, autoLoad: Boolean, onImageClick: (HistoryImage) -> Unit) {
    val source = LocalToolImages.current
    val lightMode = source?.vm?.lightMode?.collectAsState()?.value ?: true
    val scope = rememberCoroutineScope()
    val loaded = remember(key) { androidx.compose.runtime.mutableStateMapOf<String, HistoryImage>() }
    val loading = remember(key) { androidx.compose.runtime.mutableStateMapOf<String, Boolean>() }
    var error by remember(key) { mutableStateOf<String?>(null) }
    fun load(targets: List<HistoryImageRef>) {
        val target = source ?: return
        targets.filter { it.ref !in loaded && loading[it.ref] != true }.forEach { ref ->
            loading[ref.ref] = true; error = null
            scope.launch {
                runCatching { target.vm.loadClaudeImage(target.threadId, ref) }
                    .onSuccess { loaded[ref.ref] = it }
                    .onFailure { error = it.message ?: "图片加载失败" }
                loading.remove(ref.ref)
            }
        }
    }
    LaunchedEffect(key, refs, source, lightMode) {
        if (source == null) return@LaunchedEffect
        refs.forEach { ref -> source.vm.diskCachedImage(source.threadId, ref)?.let { loaded[ref.ref] = it } }
        load(refs.filter { showsImageRefAtOnce(autoLoad, lightMode, it.bytes) })
    }
    val waiting = refs.filter { it.ref !in loaded && loading[it.ref] != true }
    val visible = refs.filter { it.ref in loaded || loading[it.ref] == true }
    Column(Modifier.padding(top = 6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        PictureRow(visible) { index, ref, height ->
            loaded[ref.ref]?.let { ChatPictureTile(it, index, height, ref.ref, onImageClick) } ?: PicturePlaceholder(ref.ref, height)
        }
        if (waiting.isNotEmpty() && source != null) Text(
            (error ?: "${waiting.size} 张图片" + imageSizeLabel(waiting.sumOf { it.bytes }).takeIf { it.isNotEmpty() }?.let { " · $it" }.orEmpty()) +
                if (error != null) "，点按重试" else " · 点按显示",
            Modifier.clip(RoundedCornerShape(6.dp)).clickable { load(waiting) }.padding(vertical = 8.dp),
            color = if (error != null) Muted else Accent, style = MaterialTheme.typography.labelMedium,
        )
    }
}

private fun itemLabel(item: HistoryItem, agent: String = "Codex") = when (item.type) {
    "userMessage" -> "你"
    "agentMessage" -> agent
    "plan" -> "计划"
    "reasoning" -> "思考过程"
    "commandExecution" -> "命令执行"
    "fileChange" -> "文件变更"
    "mcpToolCall" -> "MCP 工具"
    "webSearch" -> "网页搜索"
    "imageView" -> "查看图片"
    "imageGeneration" -> "生成图片"
    "collabAgentToolCall" -> "协作任务"
    "contextCompaction" -> "上下文整理"
    "error", "turnError" -> "运行错误"
    // A Claude Code workflow: many sub-agents in phases, progress kept updated.
    "workflow" -> "Workflow 进度"
    else -> item.type.ifBlank { agent }
}

private fun itemIcon(item: HistoryItem): ImageVector = when (item.type) {
    "reasoning" -> Icons.Default.Psychology
    "commandExecution" -> Icons.Default.Terminal
    "fileChange" -> Icons.Default.InsertDriveFile
    "webSearch" -> Icons.Default.Search
    "imageView", "imageGeneration" -> Icons.Default.AttachFile
    "error", "turnError" -> Icons.Default.Error
    "collabAgentToolCall" -> Icons.Default.Devices
    "contextCompaction" -> Icons.Default.Compress
    "workflow" -> Icons.Default.Devices
    else -> Icons.Default.Build
}

private fun itemAccent(item: HistoryItem) = when (item.type) {
    "reasoning" -> P.reasoning
    "fileChange" -> Accent
    "commandExecution" -> P.command
    "error", "turnError" -> Danger
    "webSearch" -> P.webSearch
    "contextCompaction" -> P.compaction
    else -> P.itemOther
}

private fun itemPreview(item: HistoryItem): String {
    val raw = item.text.lineSequence().map { it.trim() }.firstOrNull { it.isNotBlank() }.orEmpty()
    return when {
        raw.isBlank() || raw == "[]" || raw == "{}" -> "暂无可见摘要"
        raw.startsWith("{") || raw.startsWith("[") -> when (item.type) {
            "fileChange" -> "文件变更详情"
            "commandExecution" -> "命令与执行结果"
            else -> "结构化执行详情"
        }
        else -> raw.removePrefix("$ ").removePrefix("> ")
    }
}

private fun activityDetailText(item: HistoryItem): String {
    val value = item.text.trim()
    return if ((item.type == "reasoning" || item.type == "plan") && value in setOf("[]", "{}")) {
        "（无可见内容）"
    } else {
        item.text.ifBlank { "（无可见内容）" }
    }
}

/** The reply never came: say why without opening the steps. */
private fun turnErrorReason(items: List<HistoryItem>): String? =
    items.lastOrNull { it.type == "turnError" }?.let { knownTurnError(it.text) }

private fun activityGroupTitle(entries: List<ActivityEntry>): String = when {
    entries.any { it.primary.type == "error" || it.primary.type == "turnError" } -> "运行错误"
    entries.any { it.primary.type == "reasoning" || it.primary.type == "plan" } -> "思考与操作"
    else -> "执行了 ${entries.size} 项操作"
}

private fun activityGroupSummary(entries: List<ActivityEntry>): String {
    val labels = listOf(
        "reasoning" to "次思考",
        "plan" to "项计划",
        "commandExecution" to "条命令",
        "fileChange" to "次文件变更",
        "mcpToolCall" to "次 MCP 调用",
        "webSearch" to "次网页搜索",
        "imageView" to "次图片查看",
        "imageGeneration" to "次图片生成",
        "collabAgentToolCall" to "个协作任务",
        "error" to "条错误",
        "turnError" to "条错误",
    )
    return labels.mapNotNull { (type, label) -> entries.count { it.primary.type == type }.takeIf { it > 0 }?.let { "$it $label" } }.joinToString(" · ")
}

/** A step the user turned down on an approval card: neither an error nor done. */
private fun isDeclinedStep(status: String) = status.contains("declin", true)

internal fun aggregateStatus(items: List<HistoryItem>, forceRunning: Boolean = false): String? {
    val statuses = items.mapNotNull { it.status }
    val failed = { status: String -> !isDeclinedStep(status) && (status.contains("fail", true) || status.contains("error", true)) }
    return when {
        // Red only when the group ended on a failure; a call that failed midway
        // and was worked around is still noted, in amber.
        statuses.lastOrNull()?.let(failed) == true -> "failed"
        forceRunning -> "running"
        statuses.any { isRunningStatus(it) } -> "running"
        statuses.any(failed) -> "partial"
        statuses.any(::isDeclinedStep) -> "declined"
        statuses.any { it.contains("cancel", true) || it.contains("abort", true) || it.contains("interrupt", true) } -> "cancelled"
        statuses.isNotEmpty() -> "completed"
        else -> null
    }
}

internal fun itemStatusLabel(status: String) = when {
    isDeclinedStep(status) -> "已拒绝"
    status.contains("fail", true) || status.contains("error", true) -> "失败"
    status.equals("unknown", true) -> "状态未知"
    status.equals("sent", true) -> "已发送"
    status.contains("sending", true) -> "发送中"
    status.equals("waiting", true) -> "等这一轮接收"
    status.contains("steered", true) -> "已调整方向"
    status.contains("compact", true) -> "整理中"
    isRunningStatus(status) -> "执行中"
    status.contains("cancel", true) || status.contains("abort", true) || status.contains("interrupt", true) -> "已停止"
    else -> "已完成"
}

@Composable
private fun ApprovalDialog(
    request: ApprovalRequest,
    decline: () -> Unit,
    accept: () -> Unit,
    answer: (Map<String, UserInputAnswer>) -> Unit,
    acceptForSession: () -> Unit = {},
    acceptAlways: () -> Unit = {},
) {
    var answers by remember(request.threadId, request.rpcId) { mutableStateOf<Map<String, UserInputAnswer>>(emptyMap()) }
    val dynamic = request.questions.isNotEmpty()
    fun update(questionId: String, transform: (UserInputAnswer) -> UserInputAnswer) {
        answers = answers + (questionId to transform(answers[questionId] ?: UserInputAnswer()))
    }
    fun valid(question: ApprovalQuestion): Boolean {
        val value = answers[question.id] ?: UserInputAnswer()
        if (!question.required) return true
        val customSelected = value.selected.any { selected -> question.options.any { it.id == selected && it.custom } }
        return when {
            question.options.isEmpty() -> value.customText.isNotBlank()
            customSelected -> value.customText.isNotBlank()
            else -> value.selected.isNotEmpty()
        }
    }
    AlertDialog(
        onDismissRequest = {},
        modifier = Modifier.aboveKeyboard(),
        properties = AboveKeyboardDialog,
        title = { Text(request.title.ifBlank { if (dynamic) "需要你的输入" else "需要你的确认" }) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (request.detail.isNotBlank()) {
                    if (dynamic) Text(request.detail, color = Muted, style = MaterialTheme.typography.bodySmall)
                    // The command or the files being approved, as Codex will run them.
                    else Surface(Modifier.fillMaxWidth(), color = P.codeBlock, shape = RoundedCornerShape(8.dp)) {
                        Text(request.detail, Modifier.padding(10.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = Ink)
                    }
                }
                if (!dynamic && request.allowSession) TextButton(acceptForSession, Modifier.fillMaxWidth(), enabled = !request.submitting) {
                    Text(request.sessionLabel.ifBlank { if (request.kind == "file") "本会话内修改文件都允许" else "本会话内同类命令都允许" })
                }
                if (!dynamic && request.allowAlways) OutlinedButton(acceptAlways, Modifier.fillMaxWidth(), enabled = !request.submitting) {
                    Text(request.alwaysLabel.ifBlank { "始终允许" })
                }
                if (dynamic) request.questions.forEach { question ->
                    val value = answers[question.id] ?: UserInputAnswer()
                    val customSelected = value.selected.any { selected -> question.options.any { it.id == selected && it.custom } }
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(question.text, fontWeight = FontWeight.SemiBold)
                        if (question.detail.isNotBlank()) Text(question.detail, color = Muted, style = MaterialTheme.typography.bodySmall)
                        question.options.forEach { option ->
                            val selected = option.id in value.selected
                            OutlinedButton(
                                {
                                    val next = if (question.multiple) {
                                        if (selected) value.selected - option.id else value.selected + option.id
                                    } else setOf(option.id)
                                    update(question.id) { it.copy(selected = next, customText = if (option.custom && !selected) it.customText else if (!option.custom) "" else it.customText) }
                                },
                                Modifier.fillMaxWidth(),
                                colors = ButtonDefaults.outlinedButtonColors(containerColor = if (selected) P.selectedMuted else Color.Transparent),
                                enabled = !request.submitting,
                            ) {
                                Column(Modifier.fillMaxWidth()) {
                                    Text(option.label)
                                    if (option.detail.isNotBlank()) Text(option.detail, color = Muted, style = MaterialTheme.typography.bodySmall)
                                }
                            }
                        }
                        if (question.options.isEmpty() || customSelected) {
                            OutlinedTextField(
                                value = value.customText,
                                onValueChange = { text -> update(question.id) { it.copy(customText = text) } },
                                modifier = Modifier.fillMaxWidth(),
                                label = { Text(if (question.options.isEmpty()) "请输入回复" else "请输入自定义内容") },
                                minLines = 2,
                                enabled = !request.submitting,
                                visualTransformation = if (question.secret) androidx.compose.ui.text.input.PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
                            )
                        }
                    }
                } else if (request.detail.isBlank()) Text(request.method, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
            }
        },
        dismissButton = {
            OutlinedButton(decline, enabled = !request.submitting) {
                Text(if (dynamic && request.method == "item/tool/requestUserInput") "跳过" else request.declineLabel.ifBlank { "拒绝" })
            }
        },
        confirmButton = {
            Button(
                { if (dynamic) answer(answers) else accept() },
                enabled = !request.submitting && (!dynamic || request.questions.all(::valid)),
            ) { Text(if (request.submitting) "提交中…" else if (dynamic) "提交" else request.acceptLabel.ifBlank { "允许" }) }
        },
    )
}

@Composable
internal fun WorkbenchThreadSettings(vm: BridgeViewModel, threadId: String, driverMode: String?, close: () -> Unit) {
    val threads by vm.threads.collectAsState()
    val settings by vm.threadSettings.collectAsState()
    val caps by vm.capabilities.collectAsState()
    val claudeModels by vm.claudeModels.collectAsState()
    val dshCatalog by vm.dshCatalog.collectAsState()
    val hermesCatalog by vm.hermesCatalog.collectAsState()
    val antigravityCatalog by vm.antigravityCatalog.collectAsState()
    val thread = threads.firstOrNull { it.id == threadId }
    var loadTimedOut by remember(threadId) { mutableStateOf(false) }
    var retryTick by remember(threadId) { mutableStateOf(0) }
    LaunchedEffect(threadId, thread?.backend, retryTick) {
        loadTimedOut = false
        if (thread != null) {
            if (thread.backend == "codex") vm.capabilities(showError = false)
            if (thread.backend == "claude") vm.backendCapabilities(threadId)
            if (backendHasThreadSettings(thread.backend)) {
                vm.loadSettings(threadId, refresh = thread.backend == "antigravity" || retryTick > 0)
                delay(12_000)
                if (vm.threadSettings.value[threadId] == null) loadTimedOut = true
            }
        }
    }
    val current = settings[threadId]
    if (thread == null) {
        AlertDialog(onDismissRequest = close, title = { Text("无法打开会话设置") },
            text = { Text("请刷新对话列表后重试。") }, confirmButton = { TextButton(onClick = close) { Text("关闭") } })
    } else if (thread.backend != "pi" && !backendHasThreadSettings(thread.backend)) {
        AlertDialog(onDismissRequest = close, title = { Text("暂不支持会话设置") },
            text = { Text("当前智能体暂不提供单独的会话设置。") }, confirmButton = { TextButton(onClick = close) { Text("关闭") } })
    } else if (thread.backend != "pi" && current == null) {
        if (loadTimedOut) {
            AlertDialog(onDismissRequest = close, title = { Text("读取会话设置超时") },
                text = { Text("电脑端暂未返回该会话的设置，请确认连接在线后重试。") },
                confirmButton = { TextButton(onClick = { retryTick++ }) { Text("重试") } },
                dismissButton = { TextButton(onClick = close) { Text("关闭") } })
        } else {
            AlertDialog(onDismissRequest = close, title = { Text("正在读取会话设置") },
                confirmButton = { TextButton(onClick = close) { Text("取消") } })
        }
    } else if (thread.backend == "claude") {
        ClaudeSettingsDialog(current!!, claudeModels, thread.desktopLive, close) { model, effort, permission ->
            vm.claudeSettings(thread.id, thread.title, model, effort, permission, driverMode); close()
        }
    } else if (thread.backend == "dsh") {
        DshSettingsDialog(current!!, dshCatalog, close) { model, effort, permission ->
            vm.dshSettings(thread.id, model, effort, permission); close()
        }
    } else if (thread.backend == "hermes") {
        DshSettingsDialog(current!!, hermesCatalog, close, title = "Hermes 模型与专家会诊", loading = "正在读取 Hermes 模型…") { model, effort, _ ->
            vm.dshSettings(thread.id, model, effort); close()
        }
    } else if (thread.backend == "antigravity") {
        DshSettingsDialog(current!!, antigravityCatalog, close, title = "反重力模型与权限",
            loading = "正在读取电脑上反重力的设置…", riskyPermission = "Turbo",
            note = "在电脑上的反重力里切换，下一条消息起生效；权限只改这个对话。") { model, effort, permission ->
            vm.dshSettings(thread.id, model, effort, permission); close()
        }
    } else if (thread.backend == "pi") {
        PiSettingsDialog(vm, thread.id, close)
    } else {
        SettingsDialog(caps, current!!, close, routeCheck = { model, effort -> ModelRouteSection(vm, thread.id, model, effort) }) { changes ->
            vm.settings(thread.id, thread.title, changes, driverMode); close()
        }
    }
}

/** 实际模型: one tiny read-only probe on the computer, and this conversation's reroute notices. */
@Composable
private fun ModelRouteSection(vm: BridgeViewModel, threadId: String, model: String?, effort: String?) {
    val route by vm.modelRoute.collectAsState()
    LaunchedEffect(threadId) { vm.readModelRoute(threadId) }
    SheetSection("实际模型") {
        val last = route.last
        SheetActionRow(
            label = if (route.running) "检测中" else "路由检测",
            busy = route.running,
            text = modelRouteLine(route),
            tone = if (!route.running && (route.error != null || last?.verdict == "rerouted")) SheetTone.Danger else SheetTone.Info,
            positive = !route.running && route.error == null && last?.verdict == "ok",
        ) { vm.checkModelRoute(threadId, model, effort) }
        route.notices[threadId]?.lastOrNull()?.let { notice ->
            Spacer(Modifier.height(8.dp))
            SheetNote("${notice.text} · ${routeAgo(notice.at, System.currentTimeMillis())}", SheetTone.Waiting)
        }
    }
}

@Composable
private fun SettingsDialog(
    caps: CapabilityState, current: ThreadSettings, close: () -> Unit,
    // Shown under 推理强度 with the model and effort picked in this sheet.
    routeCheck: @Composable (model: String?, effort: String?) -> Unit = { _, _ -> },
    save: (CodexSettingsChanges) -> Unit,
) {
    var model by remember(current.model) { mutableStateOf(current.model) }
    var effort by remember(current.effort) { mutableStateOf(current.effort) }
    // Codex records fast mode as "priority"; the model list calls it "fast".
    val currentTier = current.serviceTier?.lowercase()?.takeUnless { it in setOf("", "default", "standard", "auto") }?.let { if (it == "priority") "fast" else it }
    var tier by remember(current.serviceTier) { mutableStateOf(currentTier) }
    var permissionMode by remember(current.permissionMode) { mutableStateOf(current.permissionMode) }
    var permissionPicked by remember { mutableStateOf(false) }
    var collaborationMode by remember(current.desiredCollaborationMode) { mutableStateOf(current.desiredCollaborationMode) }
    SettingsSheet(
        title = "Codex 设置",
        subtitle = taskSettingsSummary(current, caps),
        close = close,
        saveEnabled = true,
        save = { save(codexSettingsChanges(current, model, effort, tier, permissionMode, collaborationMode, permissionPicked)) },
    ) {
        if (caps.rateLimit.isNotBlank()) SheetNote("额度：${caps.rateLimit}")
        val availableEfforts = caps.effortsByModel[model ?: caps.codexDefaultModel()] ?: caps.efforts
        // "默认" says what it is, so the task's real model and effort are always visible.
        val defaultModel = caps.codexDefaultModel()
        val defaultEffort = caps.codexEffectiveEffort(model, null)?.let(::reasoningEffortLabel)
        // Codex model ids are short: chips that wrap keep the whole sheet in view.
        SheetSection("模型", defaultModel?.let { "默认为 $it" }) {
            SheetSegments(
                listOf(SheetOption("", "默认")) + caps.models.map { SheetOption(it, it) },
                model.orEmpty(),
            ) {
                val selected = it.ifBlank { null }
                effort = caps.effortAfterModelChange(model, selected, effort)
                if (tier != null && tier !in caps.codexSpeedTiers(selected)) tier = null
                model = selected
            }
            // The account can lose a model that a conversation still asks for.
            model?.takeIf { caps.models.isNotEmpty() && it !in caps.models }?.let {
                Spacer(Modifier.height(8.dp))
                SheetNote("这个对话用的是 $it，当前账号的模型列表里没有它，发送可能失败。请换一个模型。", SheetTone.Waiting)
            }
        }
        SheetSection("推理强度", defaultEffort?.let { "默认为$it" }) {
            SheetSegments(listOf(SheetOption("", "默认")) + availableEfforts.map { SheetOption(it, reasoningEffortLabel(it)) }, effort.orEmpty()) { effort = it.ifBlank { null } }
        }
        routeCheck(model ?: defaultModel, effort ?: caps.codexEffectiveEffort(model, null))
        val speeds = caps.codexSpeedTiers(model)
        if (speeds.isNotEmpty() || tier != null) SheetSection("速度") {
            SheetSegments(listOf(SheetOption("", "标准")) + speeds.map { SheetOption(it, serviceTierLabel(it)) }, tier.orEmpty()) { tier = it.ifBlank { null } }
        }
        SheetSection("权限模式") {
            SheetOptionList(permissionModeOptions("codex").map { SheetOption(it.id, it.label, it.detail, it.risky) }, permissionMode) { permissionMode = it; permissionPicked = true }
        }
        if (permissionMode == "yolo") SheetNote("完全访问只对当前任务生效，异常或重启后恢复为请求批准。", SheetTone.Danger)
        val availableModes = caps.collaborationModes.toSet()
        SheetSection("工作模式") {
            if (availableModes.isEmpty()) SheetNote("当前 Codex 版本未提供计划模式")
            else SheetSegments(
                listOf(SheetOption("default", "执行"), SheetOption("plan", "计划")).filter { it.key in availableModes },
                collaborationMode,
            ) { collaborationMode = it }
        }
        when (current.modeSyncState) {
            "pending" -> SheetNote("${if (current.desiredCollaborationMode == "plan") "计划" else "执行"}模式正在等待桌面确认", SheetTone.Waiting)
            "failed" -> SheetNote(current.modeSyncReason ?: "工作模式同步失败，桌面仍保持原模式", SheetTone.Danger)
        }
        SheetNote("设置与桌面端同步；正在执行的这一轮不变，下一轮生效。" + (codexApprovalPolicyLabel(current.approvalPolicy)?.let { "\n桌面审批策略：$it" } ?: ""))
    }
}

@Composable
private fun AttachmentChip(item: AttachmentUpload, remove: () -> Unit, open: () -> Unit) {
    val (label, color, icon) = when (item.state) {
        "uploaded" -> Triple("已上传", P.success, Icons.Default.CheckCircle)
        "failed" -> Triple("上传失败", Danger, Icons.Default.Error)
        else -> Triple("上传中", Warm, Icons.Default.Schedule)
    }
    val image = isImageAttachment(item)
    Surface(
        Modifier
            .fillMaxWidth()
            .clickable(enabled = image && item.state == "uploaded", onClick = open),
        color = P.surfaceHigh,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, Divider.copy(alpha = 0.6f)),
    ) {
        Row(Modifier.padding(start = 8.dp, end = 4.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (image) AttachmentThumbnail(item) else Icon(icon, null, Modifier.size(22.dp), tint = color)
            Spacer(Modifier.width(10.dp))
            Text(item.name, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, color = Ink, fontWeight = FontWeight.Medium)
            Text(label, color = color, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Medium)
            IconButton(remove, Modifier.size(32.dp)) { Icon(Icons.Default.Close, "移除 ${item.name}", Modifier.size(16.dp), tint = Muted) }
        }
        if (item.state == "failed" && !item.error.isNullOrBlank()) {
            Text(
                item.error!!,
                Modifier.fillMaxWidth().padding(start = 40.dp, end = 8.dp, bottom = 6.dp),
                color = Danger,
                style = MaterialTheme.typography.labelSmall,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun AttachmentThumbnail(item: AttachmentUpload) {
    val context = LocalContext.current
    val preview by produceState<ImageBitmap?>(null, item.localUri) {
        value = withContext(Dispatchers.IO) { decodePreview(context.contentResolver, item.localUri, 256) }
    }
    Surface(Modifier.size(40.dp), shape = RoundedCornerShape(8.dp), color = P.thumb) {
        if (preview != null) {
            Image(preview!!, item.name, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        } else {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Icon(Icons.Default.InsertDriveFile, null, Modifier.size(20.dp), tint = Muted)
            }
        }
    }
}

@Composable
private fun AttachmentPreviewDialog(item: AttachmentUpload, close: () -> Unit) {
    val context = LocalContext.current
    val preview by produceState<ImageBitmap?>(null, item.localUri) {
        value = withContext(Dispatchers.IO) { decodePreview(context.contentResolver, item.localUri, 2560) }
    }
    PictureViewer(preview, item.name, "关闭图片", close)
}

private fun isImageAttachment(item: AttachmentUpload): Boolean {
    if (item.mimeType?.startsWith("image/") == true) return true
    return item.name.substringAfterLast('.', "").lowercase() in setOf("png", "jpg", "jpeg", "webp", "gif", "bmp", "heic", "heif")
}

private fun decodePreview(resolver: android.content.ContentResolver, rawUri: String, maxSide: Int): ImageBitmap? = runCatching {
    val uri = Uri.parse(rawUri)
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (bounds.outWidth / sample > maxSide || bounds.outHeight / sample > maxSide) sample *= 2
    val options = BitmapFactory.Options().apply { inSampleSize = sample.coerceAtLeast(1) }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options)?.asImageBitmap() }
}.getOrNull()

internal fun decodeDataUri(raw: String, maxSide: Int): ImageBitmap? = runCatching {
    val comma = raw.indexOf(',')
    if (comma <= 0 || !raw.startsWith("data:image/", true)) return@runCatching null
    val bytes = Base64.decode(raw.substring(comma + 1), Base64.DEFAULT)
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    var sample = 1
    while (bounds.outWidth / sample > maxSide || bounds.outHeight / sample > maxSide) sample *= 2
    val options = BitmapFactory.Options().apply { inSampleSize = sample.coerceAtLeast(1) }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)?.asImageBitmap()
}.getOrNull()

private data class SettingOption(val id: String, val label: String)

// ---- Permission modes, named exactly as each desktop app names them ----
private data class PermissionModeOption(val id: String, val label: String, val detail: String, val risky: Boolean = false)

private fun permissionModeOptions(backend: String): List<PermissionModeOption> = when (backend) {
    "claude" -> listOf(
        // Claude desktop (Code tab) permission modes.
        PermissionModeOption("default", "Manual", "每次改文件、跑命令前都先问你"),
        PermissionModeOption("acceptEdits", "Accept edits", "自动接受文件修改，其他操作仍然询问"),
        PermissionModeOption("plan", "Plan", "只调研和出方案，不改动任何东西"),
        PermissionModeOption("auto", "Auto", "由 Claude 判断哪些操作需要你确认"),
        PermissionModeOption("bypassPermissions", "Bypass permissions", "跳过所有确认，完全放手执行", risky = true),
    )
    "antigravity" -> listOf(
        // Antigravity per-conversation permission presets.
        PermissionModeOption("", "使用电脑默认", "沿用反重力新建对话的默认权限"),
        PermissionModeOption("Request Review", "逐条审批", "每条命令都要你批准"),
        PermissionModeOption("Default", "默认", "敏感操作前先问你"),
        PermissionModeOption("Auto", "自动", "由反重力判断命令能否直接执行"),
        PermissionModeOption("Turbo", "全自动", "所有命令直接执行，不做限制", risky = true),
    )
    else -> listOf(
        // Codex desktop approval modes.
        PermissionModeOption("manual", "请求批准", "每次操作前都先问你"),
        PermissionModeOption("auto", "帮我批准", "常规操作自动批准，敏感操作仍询问"),
        PermissionModeOption("yolo", "完全访问权限", "不再询问，完全信任 Codex", risky = true),
    )
}

// Older KH Link values for Claude threads (manual / yolo) -> desktop modes.
private fun claudePermissionValue(value: String?): String = when (value) {
    null, "", "manual" -> "default"
    "yolo" -> "bypassPermissions"
    else -> value
}

@Composable
private fun PermissionModePicker(backend: String, selected: String, choose: (String) -> Unit) {
    val options = permissionModeOptions(backend)
    val current = if (backend == "claude") claudePermissionValue(selected) else selected
    Text("权限模式", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = Ink)
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        options.forEach { option ->
            val isSelected = current == option.id
            val tint = if (option.risky) Danger else Accent
            Surface(
                Modifier.fillMaxWidth().clickable { choose(option.id) },
                shape = RoundedCornerShape(10.dp),
                color = if (isSelected) (if (option.risky) P.dangerContainer else P.selected) else Color.Transparent,
                border = BorderStroke(1.dp, if (isSelected) tint else Divider),
            ) {
                Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(option.label, color = if (option.risky || isSelected) tint else Ink, fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium, style = MaterialTheme.typography.bodyMedium)
                        Text(option.detail, color = Muted, style = MaterialTheme.typography.bodySmall)
                    }
                    if (isSelected) Icon(Icons.Default.CheckCircle, null, Modifier.size(18.dp), tint = tint)
                }
            }
        }
    }
}

private val WaitingInk: Color get() = P.waitingInk

// The desktop is waiting on the user for this session — a tool permission, a
// question (single / multiple choice, or free "other" text) or a plan — with
// what it asks and the answer controls.
@Composable
private fun DesktopWaitingBanner(
    note: String,
    waiting: DesktopWaiting?,
    busy: Boolean,
    backend: String,
    open: (() -> Unit)?,
    answer: (choice: String?, answers: List<QuestionAnswer>?, feedback: String?) -> Unit,
    readOptions: (suspend () -> Unit)? = null,
    readHint: String = "",
    threads: List<ThreadSummary> = emptyList(),
) {
    var confirm by remember(waiting?.requestId) { mutableStateOf<String?>(null) }
    var reading by remember(waiting?.requestId) { mutableStateOf(false) }
    val readScope = rememberCoroutineScope()
    // Per question: picked labels, whether "other" is picked, and its text.
    val picked = remember(waiting?.requestId) { mutableStateMapOf<Int, Set<String>>() }
    val otherOn = remember(waiting?.requestId) { mutableStateMapOf<Int, Boolean>() }
    val otherText = remember(waiting?.requestId) { mutableStateMapOf<Int, String>() }
    var revising by remember(waiting?.requestId) { mutableStateOf(false) }
    var collapsed by remember(waiting?.requestId) { mutableStateOf(false) }
    // At most about half the screen, so the conversation stays visible.
    val bodyMaxHeight = (androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp * 0.42f).dp
    var feedback by remember(waiting?.requestId) { mutableStateOf("") }
    fun answerOf(index: Int) = QuestionAnswer(picked[index].orEmpty().toList(), if (otherOn[index] == true) otherText[index].orEmpty().trim() else "")
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
        color = P.waitingContainer,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, P.waitingBorder),
    ) {
        Column(Modifier.padding(start = 12.dp, end = 2.dp, top = 2.dp, bottom = if (collapsed) 2.dp else 8.dp)) {
            // The header stays put; tapping it (or the chevron) folds the
            // prompt away so the conversation above can be read.
            Row(Modifier.fillMaxWidth().clickable { collapsed = !collapsed }, verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(8.dp).background(P.waitingDot, CircleShape))
                Spacer(Modifier.width(8.dp))
                Text(
                    if (collapsed) waitingPreview(waiting) ?: note.ifBlank { "电脑端在等你处理" } else note.ifBlank { "电脑端在等你处理" },
                    Modifier.weight(1f), color = WaitingInk, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium,
                    maxLines = if (collapsed) 1 else 2, overflow = TextOverflow.Ellipsis,
                )
                if (!collapsed && open != null) TextButton(open) { Text("在电脑上打开", color = WaitingInk, style = MaterialTheme.typography.labelMedium) }
                IconButton({ collapsed = !collapsed }, Modifier.size(36.dp)) {
                    Icon(if (collapsed) Icons.Default.ExpandMore else Icons.Default.ExpandLess, if (collapsed) "展开提示" else "收起提示", tint = WaitingInk)
                }
            }
            if (!collapsed) Column(Modifier.padding(end = 4.dp).heightIn(max = bodyMaxHeight).verticalScroll(rememberScrollState())) {
            // A Project's conversation only reports that threads wait: each one opens from here.
            threads.forEach { item ->
                Surface({ OpenThreadRequests.pending.value = item.id }, Modifier.fillMaxWidth().padding(end = 6.dp, top = 2.dp, bottom = 4.dp), color = P.waitingPanel, shape = RoundedCornerShape(8.dp)) {
                    Row(Modifier.heightIn(min = 48.dp).padding(horizontal = 10.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(item.title, color = Ink, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(waitingPreview(item.waiting) ?: item.note.ifBlank { "等你处理" }, color = Muted, style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        Spacer(Modifier.width(8.dp))
                        Text("去处理", color = WaitingInk, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
            when (waiting?.kind) {
                "permission" -> {
                    Surface(Modifier.fillMaxWidth().padding(end = 6.dp, top = 2.dp), color = P.waitingPanel, shape = RoundedCornerShape(8.dp)) {
                        Column(Modifier.padding(10.dp)) {
                            Text(waiting.tool, color = WaitingInk, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold)
                            Text(waiting.summary, color = Ink, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace, maxLines = 8, overflow = TextOverflow.Ellipsis)
                            if (waiting.description.isNotBlank() && waiting.description != waiting.summary) Text(waiting.description, color = Muted, style = MaterialTheme.typography.labelSmall)
                        }
                    }
                    if (waiting.answerable) {
                        val dynamicChoices = waiting.choices.filter { it.isNotBlank() }
                        if (dynamicChoices.isNotEmpty()) {
                            val denyChoice = dynamicChoices.firstOrNull(::isDenyApprovalChoice)
                            val allowChoices = dynamicChoices.filterNot(::isDenyApprovalChoice)
                            val primaryAllow = allowChoices.firstOrNull { !isAlwaysApprovalChoice(it) } ?: allowChoices.firstOrNull()
                            val secondaryAllows = allowChoices.filter { it != primaryAllow }
                            WaitingActions(busy) {
                                if (denyChoice != null) {
                                    OutlinedButton({ answer(denyChoice, null, null) }, enabled = !busy, shape = RoundedCornerShape(10.dp)) { Text(denyChoice) }
                                }
                                if (primaryAllow != null) {
                                    Button({ confirm = primaryAllow }, enabled = !busy, shape = RoundedCornerShape(10.dp)) { Text(primaryAllow) }
                                }
                            }
                            secondaryAllows.forEach { extraChoice ->
                                TextButton({ confirm = extraChoice }, Modifier.align(Alignment.End), enabled = !busy) {
                                    Text(extraChoice, color = WaitingInk, style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        } else {
                            WaitingActions(busy) {
                                OutlinedButton({ answer("deny", null, null) }, enabled = !busy, shape = RoundedCornerShape(10.dp)) { Text("拒绝") }
                                Button({ confirm = "allow" }, enabled = !busy, shape = RoundedCornerShape(10.dp)) { Text("允许一次") }
                            }
                            if (waiting.autoOption) TextButton({ confirm = "allow_auto" }, Modifier.align(Alignment.End), enabled = !busy) {
                                Text("允许并切到自动模式", color = WaitingInk, style = MaterialTheme.typography.labelMedium)
                            }
                        }
                    }
                }
                "question" -> {
                    fun tapSubmits() = waiting.submitOnOptionTap(backend, otherOn.values.any { it })
                    waiting.questions.forEachIndexed { index, question ->
                        Text(question.question, Modifier.padding(top = 6.dp, end = 6.dp), color = Ink, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                        if (question.multiSelect) Text("可多选", color = Muted, style = MaterialTheme.typography.labelSmall)
                        question.options.forEach { option ->
                            val selected = option.label in picked[index].orEmpty()
                            // "Choose <label>" is the desktop's filler, not a real description.
                            WaitingChoice(option.label, option.description.takeUnless { it.equals("Choose ${option.label}", ignoreCase = true) }.orEmpty(), selected, question.multiSelect, enabled = waiting.answerable && !busy) {
                                if (question.multiSelect) picked[index] = if (selected) picked[index].orEmpty() - option.label else picked[index].orEmpty() + option.label
                                else {
                                    picked[index] = setOf(option.label)
                                    otherOn[index] = false
                                    if (tapSubmits()) {
                                        val answers = waiting.questions.indices.map(::answerOf)
                                        if (waiting.questions.indices.all { isCompleteAnswer(waiting.questions[it], answers[it]) }) {
                                            answer(null, answers, null)
                                        }
                                    }
                                }
                            }
                        }
                        val otherSelected = otherOn[index] == true
                        if (question.allowOther) WaitingChoice("其他", "自己写答案", otherSelected, question.multiSelect, enabled = waiting.answerable && !busy) {
                            otherOn[index] = !otherSelected || !question.multiSelect
                            if (!question.multiSelect) picked[index] = emptySet()
                        }
                        if (otherSelected) OutlinedTextField(
                            otherText[index].orEmpty(), { otherText[index] = it },
                            Modifier.fillMaxWidth().padding(end = 6.dp, top = 6.dp),
                            placeholder = { Text("写下你的回答") }, shape = RoundedCornerShape(8.dp), enabled = !busy,
                        )
                    }
                    if (waiting.answerable) WaitingActions(busy) {
                        if (waiting.canSkip) TextButton({ answer("skip", null, null) }, enabled = !busy) { Text("跳过") }
                        if (!tapSubmits()) Button(
                            { answer(null, waiting.questions.indices.map(::answerOf), null) },
                            enabled = !busy && waiting.questions.indices.all { isCompleteAnswer(waiting.questions[it], answerOf(it)) },
                            shape = RoundedCornerShape(10.dp),
                        ) { Text("提交回答") }
                    }
                }
                "plan" -> {
                    if (waiting.summary.isNotBlank()) Surface(Modifier.fillMaxWidth().padding(end = 6.dp, top = 2.dp), color = SurfaceBase, shape = RoundedCornerShape(8.dp), border = BorderStroke(0.5.dp, Divider)) {
                        Box(Modifier.heightIn(max = 240.dp).verticalScroll(rememberScrollState()).padding(10.dp)) { KhLinkMarkdown(waiting.summary, modifier = Modifier.fillMaxWidth()) }
                    }
                    if (revising) OutlinedTextField(
                        feedback, { feedback = it },
                        Modifier.fillMaxWidth().padding(end = 6.dp, top = 6.dp),
                        placeholder = { Text("告诉 Claude 计划要怎么改") }, shape = RoundedCornerShape(8.dp), enabled = !busy, minLines = 2,
                    )
                    if (waiting.answerable) WaitingActions(busy) {
                        if (revising) {
                            TextButton({ revising = false }, enabled = !busy) { Text("取消") }
                            Button({ answer("revise", null, feedback.trim()) }, enabled = !busy && feedback.isNotBlank(), shape = RoundedCornerShape(10.dp)) { Text("发送修改意见") }
                        } else {
                            TextButton({ answer("reject", null, null) }, enabled = !busy) { Text("拒绝") }
                            OutlinedButton({ revising = true }, enabled = !busy, shape = RoundedCornerShape(10.dp)) { Text("修改") }
                            Button({ confirm = "accept" }, enabled = !busy, shape = RoundedCornerShape(10.dp)) { Text("接受") }
                        }
                    }
                    if (waiting.answerable && !revising) TextButton({ confirm = "accept_auto" }, Modifier.align(Alignment.End), enabled = !busy) {
                        Text("接受并切到自动模式", color = WaitingInk, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
            // The computer is waiting but its choices are not known here yet (a
            // card in a session the desktop is not showing): read them from it.
            if (waiting == null && readOptions != null) Row(Modifier.padding(top = 4.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(readHint, Modifier.weight(1f), color = Muted, style = MaterialTheme.typography.labelSmall)
                if (reading) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = WaitingInk)
                else TextButton({ reading = true; readScope.launch { try { readOptions() } finally { reading = false } } }) { Text("读取选项", color = WaitingInk, style = MaterialTheme.typography.labelMedium) }
            }
            // Answering switches the desktop to this session for a moment.
            if (waiting?.answerable == true && open != null) Text(
                "回答时电脑上会短暂切到这个会话，点完自动切回你原来在看的会话",
                Modifier.padding(top = 6.dp, end = 6.dp),
                color = Muted,
                style = MaterialTheme.typography.labelSmall,
            ) else if (waiting?.phoneCanAnswer == false) Text(
                "这个问题在电脑上的 Codex 里，需要到电脑上回答",
                Modifier.padding(top = 6.dp, end = 6.dp),
                color = Muted,
                style = MaterialTheme.typography.labelSmall,
            )
            }
        }
    }
    if (confirm != null && waiting != null) {
        val choice = confirm!!
        val (title, body) = when {
            choice == "allow" -> "在电脑上允许执行？" to "只允许这一次：\n${waiting.tool}\n${waiting.summary}"
            choice == "allow_auto" -> "允许并切到自动模式？" to "允许这一次：\n${waiting.tool}\n${waiting.summary}\n\n之后这个会话切到自动模式，由自动审核决定，不再逐个问你。"
            choice == "accept_auto" -> "接受计划并切到自动模式？" to "Claude 会按计划开始执行，之后的操作不再逐个询问你。"
            choice == "accept" -> "接受这个计划？" to "Claude 会按计划开始执行，需要批准的操作仍会先问你。"
            isAlwaysApprovalChoice(choice) -> "在电脑上始终允许？" to "将在电脑上点击「$choice」，之后同类请求自动允许：\n${waiting.tool}\n${waiting.summary}"
            else -> "在电脑上确认批准？" to "将在电脑上点击「$choice」：\n${waiting.tool}\n${waiting.summary}"
        }
        AlertDialog(
            onDismissRequest = { confirm = null },
            title = { Text(title) },
            text = {
                Surface(Modifier.fillMaxWidth(), color = P.planBody, shape = RoundedCornerShape(8.dp)) {
                    Text(body, Modifier.padding(10.dp).heightIn(max = 240.dp).verticalScroll(rememberScrollState()), style = MaterialTheme.typography.bodySmall, fontFamily = if (choice.startsWith("allow") || waiting.kind == "permission") FontFamily.Monospace else FontFamily.Default)
                }
            },
            confirmButton = {
                Button({ confirm = null; answer(choice, null, null) }, shape = RoundedCornerShape(10.dp)) {
                    Text(when (choice) {
                        "allow" -> "允许一次"
                        "allow_auto" -> "允许并切换"
                        "accept", "accept_auto" -> "接受"
                        else -> choice
                    })
                }
            },
            dismissButton = { TextButton({ confirm = null }) { Text("取消") } },
        )
    }
}

@Composable
private fun WaitingActions(busy: Boolean, content: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth().padding(end = 6.dp, top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalAlignment = Alignment.CenterVertically) {
        if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = WaitingInk)
        content()
    }
}

@Composable
private fun WaitingChoice(label: String, description: String, selected: Boolean, multi: Boolean, enabled: Boolean, toggle: () -> Unit) {
    Surface(
        Modifier.fillMaxWidth().padding(end = 6.dp, top = 6.dp).clickable(enabled = enabled, onClick = toggle),
        color = if (selected) P.waitingSelected else SurfaceBase,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(if (selected) 1.5.dp else 0.5.dp, if (selected) P.waitingDot else Divider),
    ) {
        Row(Modifier.padding(horizontal = 10.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(
                if (multi) (if (selected) Icons.Default.CheckBox else Icons.Default.CheckBoxOutlineBlank)
                else (if (selected) Icons.Default.RadioButtonChecked else Icons.Default.RadioButtonUnchecked),
                null, Modifier.size(18.dp), tint = if (selected) P.waitingDot else Muted,
            )
            Spacer(Modifier.width(8.dp))
            Column {
                Text(label, color = Ink, style = MaterialTheme.typography.bodySmall, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)
                if (description.isNotBlank()) Text(description, color = Muted, style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}

// ---- Claude Code (second agent backend) ----
// Fallback when the computer has not reported its catalogue yet.
private val ClaudeFallbackModels = listOf(ClaudeModel("opus", "Opus", AllClaudeEfforts), ClaudeModel("sonnet", "Sonnet", AllClaudeEfforts), ClaudeModel("haiku", "Haiku", emptyList()))
private val AllClaudeEfforts get() = listOf("low", "medium", "high", "xhigh", "max")
private fun catalogue(models: List<ClaudeModel>) = models.ifEmpty { ClaudeFallbackModels }
// "" = the desktop default (the catalogue's "default" row describes it).
private fun claudeModelOptions(models: List<ClaudeModel>): List<SettingOption> {
    val list = catalogue(models)
    val defaultLabel = list.firstOrNull { it.value == "default" }?.label ?: "默认"
    return listOf(SettingOption("", defaultLabel)) + list.filter { it.value != "default" }.map { SettingOption(it.value, it.label) }
}
// "claude-opus-5-5" -> "Opus 5.5" for ids the desktop stored that are not catalogue aliases.
private fun prettyClaudeModel(value: String): String {
    val m = Regex("^claude-([a-z]+)-(\\d+)(?:-(\\d+))?", RegexOption.IGNORE_CASE).find(value) ?: return value
    val family = m.groupValues[1].replaceFirstChar { it.uppercase() }
    return family + " " + m.groupValues[2] + (m.groupValues[3].takeIf { it.isNotBlank() }?.let { "." + it } ?: "") + (if (value.contains("[1m]", true)) " (1M)" else "")
}
private fun claudeModelLabel(value: String?, models: List<ClaudeModel>): String {
    val v = value.orEmpty()
    return claudeModelOptions(models).firstOrNull { it.id == v }?.label?.let(::claudeDefaultModelShort) ?: prettyClaudeModel(v)
}
private fun claudeEffortsFor(model: String, models: List<ClaudeModel>): List<String> {
    val list = catalogue(models)
    return (list.firstOrNull { it.value == model.ifBlank { "default" } } ?: list.firstOrNull { it.value == "default" })?.efforts
        ?: if (models.isEmpty()) AllClaudeEfforts else emptyList()
}
private fun claudeEffortOptions(model: String, models: List<ClaudeModel>): List<SettingOption> =
    listOf(SettingOption("", "默认")) + claudeEffortsFor(model, models).map { SettingOption(it, reasoningEffortLabel(it)) }
private fun claudeEffortLabel(value: String?): String = if (value.isNullOrBlank()) "默认" else reasoningEffortLabel(value)
private fun claudeSettingsSummary(settings: ThreadSettings, models: List<ClaudeModel>): String {
    val model = settings.model?.ifBlank { null }?.let { shortModelName(claudeModelLabel(it, models)) } ?: "默认模型"
    val effort = settings.effort?.ifBlank { null }?.let(::reasoningEffortLabel) ?: "默认强度"
    val mode = permissionModeOptions("claude").firstOrNull { it.id == claudePermissionValue(settings.permissionMode) }?.label ?: "Manual"
    return "Claude · $model · $effort · $mode"
}

internal fun homeTabLabel(id: String, tabCount: Int) = when (id) {
    WORKBENCH_TAB -> "协作工作台"
    "claude" -> if (tabCount > 2) "Claude" else "Claude Code"
    "pi" -> "Pi"
    "antigravity" -> "反重力"
    "dsh" -> "DSH"
    "hermes" -> "Hermes"
    else -> "Codex"
}

private fun homeAgentStateLabel(state: HomeAgentState) = when (state) {
    HomeAgentState.Open -> "已开启"
    HomeAgentState.Closed -> "未开启"
    HomeAgentState.Unknown -> "检测中"
    HomeAgentState.Offline -> "电脑离线"
}

@Composable
private fun AgentVisibilityDialog(visible: Set<String>, order: List<String>, states: Map<String, HomeAgentState>, notInstalled: (String) -> Boolean, close: () -> Unit, save: (List<String>) -> Unit) {
    var chosen by remember(visible, order) {
        mutableStateOf(normalizeHomeAgentOrder(order.filter { it in visible } + HOME_AGENT_IDS.filter { it in visible && it !in order }))
    }
    fun move(id: String, step: Int) {
        val index = chosen.indexOf(id)
        val target = index + step
        if (index < 0 || target !in chosen.indices) return
        chosen = chosen.toMutableList().apply { add(target, removeAt(index)) }
    }
    AlertDialog(
        onDismissRequest = close,
        title = { Text("显示与排序", fontWeight = FontWeight.Bold) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val defaults = DEFAULT_HOME_AGENT_ORDER.joinToString(" · ") { homeTabLabel(it, DEFAULT_HOME_AGENT_ORDER.size) }
                Text("最多显示 $MAX_HOME_AGENTS 个。勾选后可用 ↑ ↓ 调整标签顺序；默认 $defaults。", color = Muted, style = MaterialTheme.typography.bodySmall)
                (chosen + HOME_AGENT_IDS.filter { it !in chosen }).forEach { id ->
                    val checked = id in chosen
                    val canToggle = (checked && chosen.size > 1) || (!checked && chosen.size < MAX_HOME_AGENTS)
                    val state = states[id] ?: HomeAgentState.Unknown
                    Surface(
                        Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        color = if (checked) P.selected else SurfaceBase,
                        border = BorderStroke(1.dp, if (checked) Accent.copy(alpha = 0.45f) else Divider),
                    ) {
                        Row(Modifier.padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                            AgentLogo(id, 28.dp, dimmed = state == HomeAgentState.Closed || state == HomeAgentState.Offline)
                            Spacer(Modifier.width(10.dp))
                            Column(Modifier.weight(1f)) {
                                Text(homeTabLabel(id, 4), color = Ink, fontWeight = FontWeight.Medium)
                                // The computer reports it is not installed: say so instead of a "checking" that never ends.
                                Text(if (state != HomeAgentState.Open && notInstalled(id)) "未安装" else homeAgentStateLabel(state), color = if (state == HomeAgentState.Open) P.success else Muted, style = MaterialTheme.typography.labelSmall)
                            }
                            if (checked) {
                                Box(Modifier.size(30.dp).clip(RoundedCornerShape(8.dp)).clickable(enabled = chosen.indexOf(id) > 0) { move(id, -1) }, contentAlignment = Alignment.Center) {
                                    Text("↑", color = if (chosen.indexOf(id) > 0) Ink else Divider, fontWeight = FontWeight.Bold)
                                }
                                Box(Modifier.size(30.dp).clip(RoundedCornerShape(8.dp)).clickable(enabled = chosen.indexOf(id) < chosen.lastIndex) { move(id, 1) }, contentAlignment = Alignment.Center) {
                                    Text("↓", color = if (chosen.indexOf(id) < chosen.lastIndex) Ink else Divider, fontWeight = FontWeight.Bold)
                                }
                            }
                            Checkbox(
                                checked,
                                onCheckedChange = { enabled ->
                                    if (enabled && chosen.size < MAX_HOME_AGENTS) chosen = chosen + id
                                    else if (!enabled && chosen.size > 1) chosen = chosen - id
                                },
                                enabled = canToggle,
                            )
                        }
                    }
                }
                Text("至少保留一个 Agent。隐藏不会关闭电脑上的程序。", color = Muted, style = MaterialTheme.typography.bodySmall)
            }
        },
        dismissButton = { TextButton(close) { Text("取消") } },
        confirmButton = { Button({ save(chosen) }) { Text("保存") } },
    )
}

@Composable
private fun AgentClosedNote(id: String, hermesLocal: Boolean = false) {
    Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(10.dp), color = SurfaceAlt) {
        Text(if (id == "hermes") "这台电脑上的 Hermes 没有响应（${if (hermesLocal) "hermes 没装好或运行出错" else "WSL 未启动或 hermes-gateway 没运行"}）。可查看已同步的历史，恢复后状态会自动更新。" else "电脑上的 ${homeTabLabel(id, 2)} 未开启。可查看已同步的历史，打开后状态会自动恢复。", Modifier.padding(12.dp), color = Muted, style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun BackendTabs(selected: String, tabs: List<String>, states: Map<String, HomeAgentState>, threads: List<ThreadSummary>, liveStatuses: Map<String, String>, failedThreadIds: Set<String> = emptySet(), settings: () -> Unit, choose: (String) -> Unit) {
    // Per tab: how many have failed sends, wait for you, or have something new.
    fun ofTab(id: String) = threads.filter { backendTab(it.backend) == id }
    fun failedIn(id: String) = ofTab(id).count { it.id in failedThreadIds }
    fun waitingIn(id: String) = ofTab(id).count { isWaitingThreadStatus(liveStatuses[it.id] ?: it.status) }
    fun unreadIn(id: String) = ofTab(id).count { homeTabHasUnread(it, liveStatuses[it.id] ?: it.status) }
    fun unavailable(id: String) = states[id] in setOf(HomeAgentState.Closed, HomeAgentState.Offline)
    val haptics = rememberHaptics()
    val selectedIndex = tabs.indexOf(selected).coerceAtLeast(0)
    // Logos only (asked 2026-11-01): the logo says which agent it is. One
    // segmented track; a raised thumb slides to the chosen agent, and the
    // red (failed send), amber (waiting for you), or unread dot sits on the logo's corner.
    Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp, top = 2.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
    androidx.compose.foundation.layout.BoxWithConstraints(
        Modifier.weight(1f).height(36.dp).background(SurfaceAlt.copy(alpha = 0.75f), RoundedCornerShape(11.dp)).padding(3.dp),
    ) {
        val tabWidth = maxWidth / tabs.size
        val slide by androidx.compose.animation.core.animateDpAsState(tabWidth * selectedIndex, KhMotion.slide(), label = "tab-slide")
        Box(
            Modifier.offset(x = slide).width(tabWidth).fillMaxHeight()
                .shadow(1.dp, RoundedCornerShape(8.dp), clip = false)
                .background(SurfaceBase, RoundedCornerShape(8.dp))
                .border(0.5.dp, Divider, RoundedCornerShape(8.dp)),
        )
        Row(Modifier.fillMaxSize()) {
            tabs.forEach { id ->
                val isSelected = selected == id
                val failedCount = failedIn(id); val waitingCount = waitingIn(id); val unreadCount = unreadIn(id)
                val count = if (id == WORKBENCH_TAB) threads.size else ofTab(id).size
                val logoScale by animateFloatAsState(if (isSelected) 1f else 0.88f, KhMotion.pop(), label = "tab-logo")
                Box(
                    Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(8.dp))
                        .clickable(role = Role.Tab) { if (!isSelected) { haptics.tick(); choose(id) } }
                        .semantics {
                            contentDescription = buildString {
                                append(homeTabLabel(id, 3)); append("，$count 个会话")
                                if (failedCount > 0) append("，$failedCount 个发送失败")
                                if (waitingCount > 0) append("，$waitingCount 个等你处理")
                                if (unreadCount > 0) append("，$unreadCount 个未读")
                                if (unavailable(id)) append("，电脑上未开启")
                                if (isSelected) append("，当前")
                            }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    // The dot sits outside the faded logo's layer: a layer with
                    // alpha is drawn offscreen at the logo's size, which cut the
                    // corner dot of every unselected tab in half.
                    Box {
                        Box(Modifier.graphicsLayer { scaleX = logoScale; scaleY = logoScale; alpha = if (isSelected || unavailable(id)) 1f else 0.82f }) {
                            if (id == WORKBENCH_TAB) Icon(Icons.Default.Group, null, Modifier.size(20.dp), tint = if (isSelected) Accent else Muted)
                            else AgentLogo(id, 20.dp, dimmed = unavailable(id))
                        }
                        val dot = when { failedCount > 0 -> P.danger; waitingCount > 0 -> P.waitingDot; unreadCount > 0 -> if (id == "claude") P.unreadClaude else P.unreadCodex; else -> null }
                        androidx.compose.animation.AnimatedVisibility(dot != null, Modifier.align(Alignment.TopEnd).offset(x = 4.dp, y = (-4).dp), enter = fadeIn(tween(140)) + scaleIn(KhMotion.pop(), initialScale = 0.5f), exit = fadeOut(tween(120))) {
                            Box(Modifier.size(10.dp).background(SurfaceBase, CircleShape).padding(1.5.dp).background(dot ?: Color.Transparent, CircleShape))
                        }
                    }
                }
            }
        }
    }
        IconButton(settings, Modifier.size(40.dp)) {
            Icon(Icons.Default.Settings, "选择显示的 Agent", Modifier.size(18.dp), tint = Muted)
        }
    }
}

// ---- Chat-app layout (the WeChat-like theme) ----

/** Sessions of a tab that want attention: failed send, waiting for you, unread, or just finished. */
private fun attentionCount(threads: List<ThreadSummary>, liveStatuses: Map<String, String>, tab: String, failedThreadIds: Set<String> = emptySet(), mutedIds: Set<String> = emptySet()): Int =
    threads.count { thread ->
        val status = liveStatuses[thread.id] ?: thread.status
        val muted = thread.id in mutedIds
        backendTab(thread.backend) == tab && !thread.archived &&
            (thread.id in failedThreadIds || (!muted && (isWaitingThreadStatus(status) || wantsRedDot(thread, status))))
    }

/** A red count badge (a dot when there is no number to show). */
@Composable
private fun ChatBadge(count: Int, modifier: Modifier = Modifier) {
    if (count <= 0) return
    Box(
        modifier.heightIn(min = 17.dp).widthIn(min = 17.dp).background(P.danger, RoundedCornerShape(50)).padding(horizontal = 4.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(if (count > 99) "···" else count.toString(), color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Medium, maxLines = 1, lineHeight = 12.sp)
    }
}

/** Square avatar standing for an agent: its logo. */
@Composable
private fun ChatAvatar(backend: String, size: Int = 48) = AgentLogo(backend, size.dp)

/** The other side of the open conversation, as a contact: this session's own avatar. */
@Composable
private fun ChatPeerAvatar(size: Int = 40) {
    val peer = LocalChatPeer.current
    if (peer == null) ChatAvatar(LocalAgentBackend.current, size)
    else SessionAvatar(peer.first, peer.second, size.dp)
}

/** An agent's logo as a rounded tile (Codex, Claude Code, Pi, Antigravity). */
@Composable
private fun AgentLogo(backend: String, size: androidx.compose.ui.unit.Dp, dimmed: Boolean = false, dimAlpha: Float = 0.45f) {
    val (image, name) = when (backendTab(backend)) {
        "claude" -> R.drawable.agent_claude to "Claude"
        "pi" -> R.drawable.agent_pi to "Pi"
        "antigravity" -> R.drawable.agent_antigravity to "反重力"
        "dsh" -> R.drawable.agent_dsh to "DeepSeek"
        "hermes" -> R.drawable.agent_hermes to "Hermes"
        else -> R.drawable.agent_codex to "Codex"
    }
    val shape = RoundedCornerShape(size * 0.22f)
    Image(
        painterResource(image), name,
        // A hairline keeps a white tile (Antigravity) apart from a white card.
        Modifier.size(size).clip(shape).border(0.5.dp, Divider, shape),
        contentScale = ContentScale.Fit,
        colorFilter = if (dimmed) ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(0f) }) else null,
        alpha = if (dimmed) dimAlpha else 1f,
    )
}

/** A chat-list row with a round tick in front while choosing several. */
@Composable
private fun SelectableChatRow(selecting: Boolean, selected: Boolean, dim: Boolean = false, toggle: () -> Unit, row: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().background(SurfaceBase), verticalAlignment = Alignment.CenterVertically) {
        AnimatedVisibility(selecting, enter = expandHorizontally() + fadeIn(), exit = shrinkHorizontally() + fadeOut()) {
            Box(Modifier.padding(start = 14.dp).size(24.dp).clip(CircleShape).clickable(onClick = toggle)
                .background(if (selected) Accent else Color.Transparent, CircleShape)
                .border(1.5.dp, if (selected) Accent else Muted.copy(alpha = 0.6f), CircleShape)
                .semantics { contentDescription = if (selected) "已选" else "未选" },
                contentAlignment = Alignment.Center) {
                if (selected) Icon(Icons.Default.Check, null, Modifier.size(16.dp), tint = Color.White)
            }
        }
        // An archived session is dimmed; its tick stays clear.
        Box(Modifier.weight(1f).graphicsLayer { alpha = if (dim) 0.6f else 1f }) { row() }
    }
}

/** The bar that replaces the bottom tabs while choosing: cancel, the count, and the action. */
@Composable
private fun ChatSelectionBar(count: Int, action: String, cancel: () -> Unit, act: () -> Unit) {
    Column(Modifier.fillMaxWidth().background(P.surfaceAlt).navigationBarsPadding()) {
        HorizontalDivider(color = Divider)
        Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(cancel) { Text("取消", color = Ink) }
            Text("已选 $count 个", Modifier.weight(1f), textAlign = TextAlign.Center, color = Muted, fontSize = 14.sp)
            Button(act, enabled = count > 0, shape = RoundedCornerShape(4.dp), colors = ButtonDefaults.buttonColors(containerColor = Accent)) {
                Icon(Icons.Default.Archive, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text(action)
            }
        }
    }
}

/** Chinese labels are kept short enough to fit even when every agent is visible. */
internal fun chatAgentTabLabel(id: String): String = when (id) {
    WORKBENCH_TAB -> "协作"
    "codex" -> "代码"
    "claude" -> "克劳德"
    "pi" -> "派"
    "antigravity" -> "反重力"
    "dsh" -> "深度求索"
    "hermes" -> "赫尔墨斯"
    "me" -> "我"
    else -> homeTabLabel(id, 4)
}

private val ChatTabIconSize = 23.dp

/** Bottom navigation: one entry per agent, plus "我" for the account. */
@Composable
private fun ChatBottomTabs(selected: String, tabs: List<String>, states: Map<String, HomeAgentState>, threads: List<ThreadSummary>, liveStatuses: Map<String, String>, failedThreadIds: Set<String> = emptySet(), mutedIds: Set<String> = emptySet(), choose: (String) -> Unit, openMe: () -> Unit) {
    val haptics = rememberHaptics()
    Column(Modifier.fillMaxWidth().background(P.surfaceAlt).navigationBarsPadding()) {
        HorizontalDivider(color = Divider)
        // Equal-width tabs retain their height when an agent goes offline.
        Row(Modifier.fillMaxWidth().height(60.dp)) {
            (tabs + "me").forEach { id ->
                val active = id == selected
                val state = states[id] ?: HomeAgentState.Unknown
                val unavailable = id != "me" && state in setOf(HomeAgentState.Closed, HomeAgentState.Offline)
                val tint = if (unavailable) Muted.copy(alpha = 0.6f) else if (active) Accent else Muted
                val icon = when (id) {
                    WORKBENCH_TAB -> Icons.Default.Group
                    "codex" -> Icons.Outlined.Code
                    "claude" -> Icons.Outlined.Forum
                    "pi" -> Icons.Outlined.Calculate
                    "antigravity" -> Icons.Outlined.RocketLaunch
                    "dsh" -> Icons.Outlined.Psychology
                    "hermes" -> Icons.Outlined.Explore
                    else -> Icons.Outlined.Person
                }
                Column(
                    Modifier.weight(1f).fillMaxHeight().semantics(mergeDescendants = true) {
                        contentDescription = if (id == "me") "我" else homeTabLabel(id, 3) + (if (active) "，当前" else "") + (if (unavailable) "，未开启" else "")
                    }.clickable(role = Role.Tab) {
                        haptics.tick()
                        if (id == "me") openMe() else if (!active) choose(id)
                    },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Box {
                        Icon(icon, null, Modifier.size(ChatTabIconSize), tint = tint)
                        if (id != "me") ChatBadge(attentionCount(threads, liveStatuses, id, failedThreadIds, mutedIds), Modifier.align(Alignment.TopEnd).offset(x = 8.dp, y = (-5).dp))
                    }
                    Spacer(Modifier.height(3.dp))
                    Text(chatAgentTabLabel(id), color = tint, fontSize = 10.sp, lineHeight = 12.sp,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = if (active) FontWeight.Medium else FontWeight.Normal)
                }
            }
        }
    }
}

/**
 * A session as a chat-list row: avatar, title and time, then one gray line
 * with the state in brackets, as a chat app shows "[草稿]".
 */
/** The thread list's status light: breathing while running, background task or waiting, lit when finished. */
private val DoneDotGreen = Color(0xFF22D35E)
private val BackgroundTaskColor = Color(0xFF0284C7)

/** Marks a Claude Code Project's conversation, or one of its threads, after the title. */
@Composable
private fun ProjectTag(threadId: String) {
    val label = claudeProjectLabel(threadId) ?: return
    Row(
        Modifier.padding(start = 6.dp).border(0.5.dp, Divider, RoundedCornerShape(4.dp)).background(P.surfaceAlt, RoundedCornerShape(4.dp)).padding(horizontal = 4.dp, vertical = 1.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.AccountTree, null, Modifier.size(10.dp), tint = Muted)
        Spacer(Modifier.width(3.dp))
        Text(label, color = Muted, fontSize = 10.sp, lineHeight = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1)
    }
}

@Composable
private fun ThreadStatusLight(running: Boolean, waiting: Boolean, failed: Boolean = false, unknown: Boolean = false, background: Boolean = false) {
    val label = when { waiting -> "等你处理"; running -> "运行中"; background -> "后台运行中"; failed -> "运行失败"; unknown -> "状态待确认"; else -> "已完成" }
    Box(Modifier.semantics { contentDescription = label }) {
        when {
            waiting -> BreathingDot(P.waitingDot, 9.dp)
            running -> BreathingDot(P.runningDot, 9.dp)
            background -> BreathingDot(BackgroundTaskColor, 9.dp)
            failed -> Box(Modifier.size(9.dp).background(P.danger, CircleShape))
            unknown -> Box(Modifier.size(9.dp).background(Muted, CircleShape))
            // Done: a vivid green, brighter than the theme's text green.
            else -> Box(Modifier.size(9.dp).background(DoneDotGreen, CircleShape))
        }
    }
}

@Composable
private fun ChatThreadRow(thread: ThreadSummary, status: String, onLongPress: (() -> Unit)? = null, gray: Boolean = thread.pinned, sending: Boolean = false, sendFailure: ThreadSendFailure? = null, muted: Boolean = false, open: () -> Unit) {
    val running = isRunningStatus(status)
    val waiting = isWaitingThreadStatus(status)
    val backgroundTask = !running && !waiting && isBackgroundTaskStatus(status)
    val unknown = isUnknownThreadStatus(status)
    val hasSendFailure = sendFailure != null
    val finished = !muted && !hasSendFailure && !sending && !running && !waiting && !backgroundTask && isFinishedHighlight(thread, status)
    val returned = LocalReturnedThreadId.current == thread.id
    val flash by animateColorAsState(if (returned) Color(0x14000000) else Color.Transparent, tween(if (returned) 260 else 900), label = "chat-row-return")
    val background = if (hasSendFailure) P.danger.copy(alpha = 0.06f) else if (gray) P.surfaceAlt else SurfaceBase
    val rowInteraction = remember { androidx.compose.foundation.interaction.MutableInteractionSource() }
    Column(Modifier.fillMaxWidth().pressScale(rowInteraction, 0.985f).background(background).background(flash)
        .combinedClickable(interactionSource = rowInteraction, indication = LocalIndication.current, onLongClick = onLongPress, onClick = open)) {
        // Modeled on WeChat's list (measured 2026-10-22: 42 dp avatar, rows
        // about 63 dp apart), made tighter on 2026-11-01: a 38 dp avatar and
        // rows about 55 dp apart, the divider still starting under the title.
        Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 14.dp, top = 8.5.dp, bottom = 8.5.dp), verticalAlignment = Alignment.CenterVertically) {
            Box {
                SessionAvatar(thread.id, thread.title, 38.dp)
                when {
                    hasSendFailure -> Box(
                        Modifier.align(Alignment.TopEnd).offset(x = 6.dp, y = (-6).dp).size(17.dp).background(P.danger, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text("!", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold, lineHeight = 12.sp)
                    }
                    !muted && waiting -> ChatBadge(1, Modifier.align(Alignment.TopEnd).offset(x = 6.dp, y = (-6).dp))
                    !muted && !sending && wantsRedDot(thread, status) -> Box(Modifier.align(Alignment.TopEnd).offset(x = 4.dp, y = (-4).dp).size(10.dp).background(P.danger, CircleShape))
                }
            }
            Spacer(Modifier.width(11.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    // WeChat marks a pinned chat by its shaded row, not an icon.
                    Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                        Text(thread.title.ifBlank { "未命名任务" }, Modifier.weight(1f, fill = false).semantics { if (thread.pinned) contentDescription = "${thread.title} 已置顶" }, color = Ink, fontSize = 15.5.sp, lineHeight = 19.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        ProjectTag(thread.id)
                    }
                    Spacer(Modifier.width(8.dp))
                    Text(wechatListTime(thread.updatedAt), color = Color(0xFFB2B2B2), fontSize = 12.sp, maxLines = 1)
                }
                Spacer(Modifier.height(1.dp))
                val waitingLine = if (!muted && waiting) waitingPreview(thread.waiting) ?: thread.note else ""
                val failed = status.contains("failed", true)
                // The folder by its name, as a chat app shows a short preview line.
                val line = when {
                    hasSendFailure -> sendFailure!!.detail
                    !muted && unknown -> "状态待确认"
                    else -> waitingLine.ifBlank { thread.cwd.trimEnd('\\', '/').substringAfterLast('\\').substringAfterLast('/').ifBlank { thread.cwd } }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (hasSendFailure) {
                        Text("[${sendFailure!!.label}]", color = P.danger, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1)
                        Spacer(Modifier.width(4.dp))
                    } else if (sending) {
                        Text("发送中", color = Accent, fontSize = 13.sp, maxLines = 1)
                        Spacer(Modifier.width(6.dp))
                    }
                    if (!muted && !hasSendFailure && (waiting || running || backgroundTask || finished || (!sending && (failed || unknown)))) {
                        ThreadStatusLight(running, waiting, failed, unknown, backgroundTask)
                        Spacer(Modifier.width(6.dp))
                    }
                    if (!muted && !hasSendFailure && backgroundTask && !sending) {
                        Text("后台运行中", color = BackgroundTaskColor, fontSize = 12.sp, maxLines = 1)
                        Spacer(Modifier.width(6.dp))
                    }
                    Text(line, Modifier.weight(1f), color = if (hasSendFailure) P.danger.copy(alpha = 0.85f) else Color(0xFF999999), fontSize = 13.sp, lineHeight = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (muted) {
                        Spacer(Modifier.width(6.dp))
                        Icon(Icons.Outlined.NotificationsOff, "已关闭更新提醒", Modifier.size(14.dp), tint = Color(0xFFB2B2B2))
                    }
                }
            }
        }
        HorizontalDivider(Modifier.padding(start = 63.dp), color = Divider, thickness = 0.5.dp)
    }
}

// Measured on ColorOS: once KH Link leaves the screen the whole process is
// paused (no thread runs, the connection's heartbeat stops) unless the app may
// run in the background. Then no "done" reminder comes and queued messages
// wait until the app is opened again. Say so, with the two settings to change;
// the card goes away once the phone lets KH Link run.
// True inside the guide's theme preview: notes that ask for something (here
// background running) belong to a later guide step, not to choosing colors.
internal val LocalThemePreview = staticCompositionLocalOf { false }

@Composable
private fun ComputerUpdateNotice(computer: String?, reason: String, platform: String?) {
    var details by rememberSaveable { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().background(Accent.copy(alpha = 0.09f)).clickable { details = true }
        .padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Default.SystemUpdate, contentDescription = null, modifier = Modifier.size(20.dp), tint = Accent)
        Text("请更新电脑连接器", Modifier.weight(1f).padding(horizontal = 10.dp), color = Ink, style = MaterialTheme.typography.bodyMedium)
        Text("查看方法", color = Accent, style = MaterialTheme.typography.labelLarge)
    }
    if (details) {
        val steps = when (platform) {
            "win32" -> "在这台电脑打开 khLink 控制台，点击「检查更新」，再点「更新」。"
            "darwin" -> "在这台 Mac 上使用 khLink 安装脚本的 update 命令更新连接器。"
            else -> "请在这台电脑上按原安装方式更新 khLink 连接器。Windows 一体安装包用户可以在 khLink 控制台点击「检查更新」。"
        }
        AlertDialog(onDismissRequest = { details = false }, title = { Text(computer?.takeIf { it.isNotBlank() } ?: "更新电脑连接器") },
            text = { Text("$reason\n\n$steps") },
            confirmButton = { TextButton({ details = false }) { Text("知道了") } })
    }
}

@Composable
private fun BackgroundRunNote() {
    if (LocalThemePreview.current) return
    // The demo build has no computer to keep a connection to.
    if (BuildConfig.DEMO) return
    val context = LocalContext.current
    val prefs = remember { context.getSharedPreferences("background-note", android.content.Context.MODE_PRIVATE) }
    val power = remember { context.getSystemService(android.os.PowerManager::class.java) }
    fun allowed() = runCatching { power?.isIgnoringBatteryOptimizations(context.packageName) == true }.getOrDefault(true)
    var ok by remember { mutableStateOf(allowed()) }
    val vendorStep = ok && showPowerGuide
    val key = if (vendorStep) "powerGuideHidden" else "hidden"
    var hidden by remember(key) { mutableStateOf(prefs.getBoolean(key, false)) }
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME) ok = allowed() }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    if ((ok && !vendorStep) || hidden) return
    Surface(Modifier.fillMaxWidth().padding(bottom = 8.dp), color = P.surfaceHigh, shape = RoundedCornerShape(12.dp), border = BorderStroke(0.5.dp, Warm.copy(alpha = 0.6f))) {
        Column(Modifier.padding(12.dp)) {
            Text(if (vendorStep) "锁屏消息提醒" else "后台运行可能受限", fontWeight = FontWeight.SemiBold, color = Ink, style = MaterialTheme.typography.bodyMedium)
            Text(if (vendorStep) POWER_GUIDE else "允许 khLink 在后台运行，以便离开应用后及时收到任务提醒和发送排队消息。",
                color = Muted, style = MaterialTheme.typography.bodySmall)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton({ prefs.edit().putBoolean(key, true).apply(); hidden = true }) { Text("不再提示", color = Muted) }
                TextButton({
                    runCatching { context.startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                }) { Text("应用设置") }
                if (!ok) TextButton({
                    runCatching {
                        @Suppress("BatteryLife")
                        context.startActivity(Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    }.onFailure { runCatching { context.startActivity(Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }
                }) { Text("允许后台运行") }
            }
        }
    }
}

@Composable
private fun DshEmptyState(connection: ConnectionState) {
    Column(Modifier.fillMaxWidth().padding(vertical = 80.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("还没有 DeepSeek Harness 会话", fontWeight = FontWeight.SemiBold)
        Text("已有会话会自动同步到这里", color = Muted, style = MaterialTheme.typography.bodySmall)
        if (connection == ConnectionState.Online) Text("也可以在右下角新建一个会话", color = Muted, style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun PiEmptyState(connection: ConnectionState, start: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(vertical = 80.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("还没有 Pi 会话", fontWeight = FontWeight.SemiBold)
        Text("Pi 会话来自电脑上的 PI WEB；它没运行时可以在这里启动", color = Muted, style = MaterialTheme.typography.bodySmall)
        if (connection == ConnectionState.Online) Button(start, shape = RoundedCornerShape(10.dp)) { Text("启动 PI WEB") }
    }
}

// Pi: model (grouped by provider, as PI WEB offers them) and thinking level.
@Composable
private fun PiSettingsDialog(vm: BridgeViewModel, threadId: String, close: () -> Unit) {
    var choice by remember { mutableStateOf<PiModelChoice?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }
    var model by remember { mutableStateOf("") }
    var level by remember { mutableStateOf("") }
    LaunchedEffect(threadId) {
        runCatching { vm.piModels(threadId) }
            .onSuccess { choice = it; model = it.current; level = it.thinkingLevel }
            .onFailure { failure = it.message ?: "读取失败" }
    }
    val loaded = choice
    SettingsSheet(
        title = "Pi 模型与思考强度",
        subtitle = loaded?.let { l -> l.models.firstOrNull { it.key == l.current }?.name?.let { "当前：$it · ${piThinkingLabel(l.thinkingLevel)}" } },
        close = close,
        saveEnabled = loaded != null && model.isNotBlank(),
        save = { vm.piSettings(threadId, model, level); close() },
    ) {
        // Picking a model keeps the thinking level only when the model can use it; a model that
        // does not reason is set to "off", and an unknown level stays unknown.
        val choose: (PiModel) -> Unit = { picked ->
            model = picked.key
            level = when {
                !picked.reasoning -> "off"
                level.isBlank() -> level
                else -> piNearestThinkingLevel(level, piThinkingLevelsFor(picked, choice?.thinkingLevels.orEmpty()))
            }
        }
        when {
            failure != null -> SheetNote(failure.orEmpty(), SheetTone.Danger)
            loaded == null -> SheetLoading("正在读取 PI WEB 的模型…")
            else -> {
                // Only the levels the chosen model can use: a model that does not reason has just "off".
                val chosenModel = loaded.models.firstOrNull { it.key == model }
                val levels = piThinkingLevelsFor(chosenModel, loaded.thinkingLevels)
                if (levels.isNotEmpty()) SheetSection("思考强度") {
                    SheetSegments(levels.map { SheetOption(it, piThinkingLabel(it)) }, level) { level = it }
                    if (chosenModel?.reasoning == false) { Spacer(Modifier.height(6.dp)); SheetNote("这个模型不支持思考，强度固定为关闭") }
                }
                // The provider of the model in use first, so the choice is in view without scrolling.
                val current = loaded.models.firstOrNull { it.key == loaded.current }?.provider
                loaded.models.groupBy { it.provider }.entries.sortedBy { if (it.key == current) 0 else 1 }.forEach { (provider, models) ->
                    SheetSection(provider, "${models.size} 个模型") {
                        SheetOptionList(
                            models.map { item -> SheetOption(item.key, item.name, if (item.contextWindow > 0) "上下文 ${item.contextWindow / 1000}K" + if (item.reasoning) " · 支持思考" else "" else "") },
                            model,
                        ) { key -> models.firstOrNull { it.key == key }?.let(choose) }
                    }
                }
            }
        }
    }
}

// Pi relay providers: PI WEB's own provider manager, driven from the phone.
@Composable
private fun PiProvidersDialog(vm: BridgeViewModel, close: () -> Unit) {
    var providers by remember { mutableStateOf<List<PiProvider>?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf<PiProvider?>(null) }
    var reload by remember { mutableStateOf(0) }
    LaunchedEffect(reload) {
        failure = null
        runCatching { vm.piProviders() }.onSuccess { providers = it }.onFailure { failure = it.message ?: "读取失败" }
    }
    editing?.let { current -> PiProviderEditDialog(vm, current, { editing = null }) { editing = null; reload++ } }
    AlertDialog(
        onDismissRequest = close,
        title = { Text("Pi 设置", fontWeight = FontWeight.Bold, color = Ink) },
        text = {
            Column(Modifier.heightIn(max = 480.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("中转服务商保存在电脑上的 Pi 配置里。API Key 只能写入，手机上看不到已保存的 Key。", color = Muted, style = MaterialTheme.typography.bodySmall)
                val list = providers
                when {
                    failure != null -> Text(failure.orEmpty(), color = Danger, style = MaterialTheme.typography.bodySmall)
                    list == null -> Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp); Spacer(Modifier.width(8.dp)); Text("正在读取…", color = Muted) }
                    else -> list.forEach { provider ->
                        Surface(Modifier.fillMaxWidth().clickable { editing = provider }, shape = RoundedCornerShape(12.dp), color = SurfaceBase, border = BorderStroke(0.5.dp, Divider)) {
                            Column(Modifier.padding(12.dp)) {
                                Text(provider.name.ifBlank { provider.id }, fontWeight = FontWeight.SemiBold, color = Ink)
                                Text(provider.baseUrl, color = Muted, style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text("${PI_API_TYPES.firstOrNull { it.first == provider.api }?.second ?: provider.api} · ${provider.models.size} 个模型 · " + if (provider.hasKey) "已保存 Key" else "未填 Key",
                                    color = if (provider.hasKey) Muted else Danger, style = MaterialTheme.typography.labelSmall)
                            }
                        }
                    }
                }
                TextButton({ editing = PiProvider("", "", "https://", "openai-completions", false, listOf(PiProviderModel("")), "") }) { Text("＋ 新增中转服务商") }
            }
        },
        confirmButton = { TextButton(close) { Text("完成") } },
    )
}

@Composable
private fun PiProviderEditDialog(vm: BridgeViewModel, original: PiProvider, close: () -> Unit, saved: () -> Unit) {
    val isNew = original.revision.isBlank()
    var name by remember { mutableStateOf(original.name) }
    var baseUrl by remember { mutableStateOf(original.baseUrl) }
    var api by remember { mutableStateOf(original.api.ifBlank { "openai-completions" }) }
    var apiKey by remember { mutableStateOf("") }
    var models by remember { mutableStateOf(original.models.ifEmpty { listOf(PiProviderModel("")) }) }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = { if (!busy) close() },
        modifier = Modifier.aboveKeyboard(),
        properties = AboveKeyboardDialog,
        title = { Text(if (isNew) "新增中转服务商" else "编辑 ${original.name.ifBlank { original.id }}", fontWeight = FontWeight.Bold, color = Ink) },
        text = {
            Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth(), label = { Text("名称") }, singleLine = true, shape = RoundedCornerShape(10.dp))
                OutlinedTextField(baseUrl, { baseUrl = it }, Modifier.fillMaxWidth(), label = { Text("Base URL") }, singleLine = true, shape = RoundedCornerShape(10.dp))
                Text("接口类型", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = Ink)
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    PI_API_TYPES.forEach { (id, label) ->
                        val chosen = api == id
                        Surface(Modifier.clickable { api = id }, shape = RoundedCornerShape(50), color = if (chosen) P.selected else Color.Transparent, border = BorderStroke(0.5.dp, if (chosen) Accent else Divider)) {
                            Text(label, Modifier.padding(horizontal = 10.dp, vertical = 5.dp), color = if (chosen) Accent else Ink, style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }
                OutlinedTextField(apiKey, { apiKey = it }, Modifier.fillMaxWidth(), singleLine = true, shape = RoundedCornerShape(10.dp),
                    label = { Text(if (original.hasKey) "API Key（已保存，留空保持原值）" else "API Key") },
                    visualTransformation = androidx.compose.ui.text.input.PasswordVisualTransformation())
                Text("模型（价格单位：美元 / 百万 token）", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = Ink)
                models.forEachIndexed { index, model ->
                    fun update(next: PiProviderModel) { models = models.toMutableList().also { it[index] = next } }
                    Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(10.dp), color = P.surfaceHigh) {
                        Column(Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                OutlinedTextField(model.id, { update(model.copy(id = it)) }, Modifier.weight(1f), label = { Text("模型标识") }, singleLine = true)
                                if (models.size > 1) IconButton({ models = models.toMutableList().also { it.removeAt(index) } }) { Icon(Icons.Default.Close, "删除模型", tint = Muted) }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                OutlinedTextField(model.inputCost, { update(model.copy(inputCost = it)) }, Modifier.weight(1f), label = { Text("输入价") }, singleLine = true)
                                OutlinedTextField(model.outputCost, { update(model.copy(outputCost = it)) }, Modifier.weight(1f), label = { Text("输出价") }, singleLine = true)
                                OutlinedTextField(model.contextWindow, { update(model.copy(contextWindow = it)) }, Modifier.weight(1f), label = { Text("上下文") }, singleLine = true)
                            }
                        }
                    }
                }
                TextButton({ models = models + PiProviderModel("") }) { Text("＋ 添加模型") }
                failure?.let { Text(it, color = Danger, style = MaterialTheme.typography.bodySmall) }
            }
        },
        dismissButton = { TextButton(close, enabled = !busy) { Text("取消", color = Muted) } },
        confirmButton = {
            Button({
                busy = true; failure = null
                val provider = original.copy(id = if (isNew) piProviderId(name) else original.id, name = name, baseUrl = baseUrl, api = api, models = models)
                scope.launch {
                    runCatching { vm.savePiProvider(provider, apiKey) }
                        .onSuccess { apiKey = ""; saved() }
                        .onFailure { failure = it.message ?: "保存失败"; busy = false }
                }
            }, enabled = !busy && name.isNotBlank() && baseUrl.isNotBlank() && models.any { it.id.isNotBlank() } && (!isNew || apiKey.isNotBlank()),
                shape = RoundedCornerShape(10.dp)) { Text(if (busy) "保存中…" else "保存") }
        },
    )
}

private fun piThinkingLabel(level: String): String = when (level) {
    "off" -> "关闭"; "minimal" -> "最低"; "low" -> "低"; "medium" -> "中"; "high" -> "高"; "xhigh" -> "极高"; "max" -> "最高"; else -> level
}

@Composable
private fun ClaudeEmptyState(connection: ConnectionState, create: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(vertical = 80.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("还没有 Claude Code 任务", fontWeight = FontWeight.SemiBold)
        Text(if (connection == ConnectionState.Online) "在电脑上用本机已登录的 Claude Code 执行" else "电脑离线，连接后才能新建", color = Color.Gray, style = MaterialTheme.typography.bodySmall)
        if (connection == ConnectionState.Online) Button(create, shape = RoundedCornerShape(10.dp)) { Text("新建 Claude 任务") }
    }
}

@Composable
private fun DshAnswerDialog(pending: DshPending?, loading: Boolean, close: () -> Unit, answer: (String) -> Unit) {
    AlertDialog(
        onDismissRequest = close,
        title = {
            Text(
                if (pending?.kind == "approval") "DSH 桌面端等待审批" else "DSH 桌面端等待回答",
                fontWeight = FontWeight.Bold, color = Ink,
            )
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                when {
                    loading -> Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        Spacer(Modifier.width(8.dp))
                        Text("正在读取 DSH 桌面端…", color = Muted, style = MaterialTheme.typography.bodySmall)
                    }
                    pending == null -> Text("桌面端现在没有等待回答的问题或审批。", color = Muted, style = MaterialTheme.typography.bodySmall)
                    else -> {
                        if (pending.prompt.isNotBlank()) Text(pending.prompt, color = Ink, style = MaterialTheme.typography.bodyMedium)
                        pending.options.forEach { option ->
                            OutlinedButton(
                                onClick = { answer(option) },
                                modifier = Modifier.fillMaxWidth(),
                            ) { Text(option, color = Ink) }
                        }
                        Text("会直接点按已经打开的 DSH 桌面窗口；请保持 DSH 在最前。", color = Muted, style = MaterialTheme.typography.labelSmall)
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(close) { Text("关闭", color = Muted) } },
    )
}

@Composable
private fun DshSettingsDialog(
    current: ThreadSettings, catalog: DshCatalog?, close: () -> Unit, title: String = "DeepSeek Harness 设置", loading: String = "正在读取 DSH 模型…",
    riskyPermission: String = "danger-full-access", note: String? = null, save: (String, String, String) -> Unit,
) {
    var model by remember(current.model, catalog) {
        mutableStateOf(current.model?.takeIf { catalog?.model(it) != null } ?: catalog?.defaultKey ?: catalog?.models?.firstOrNull()?.key ?: "")
    }
    val selected = catalog?.model(model)
    val efforts = selected?.efforts.orEmpty()
    var effort by remember(current.effort, model, catalog) {
        mutableStateOf(current.effort?.takeIf { value -> efforts.any { it.id == value } }
            ?: selected?.defaultEffort?.takeIf { value -> efforts.any { it.id == value } }
            ?: efforts.firstOrNull()?.id.orEmpty())
    }
    val permissionOptions = catalog?.permissions.orEmpty()
    var permission by remember(current.permissionMode, catalog) {
        mutableStateOf(current.permissionMode.takeIf { value -> permissionOptions.any { it.value == value } }
            ?: catalog?.defaultPermission?.takeIf { value -> permissionOptions.any { it.value == value } }
            ?: permissionOptions.firstOrNull()?.value.orEmpty())
    }
    LaunchedEffect(model, catalog) {
        if (efforts.isNotEmpty() && efforts.none { it.id == effort }) {
            effort = selected?.defaultEffort?.takeIf { value -> efforts.any { it.id == value } } ?: efforts.first().id
        }
    }
    val currentModel = current.model?.let { raw -> catalog?.model(raw) ?: catalog?.models?.firstOrNull { it.id == raw } }
    val currentEffort = currentModel?.efforts?.firstOrNull { it.id == current.effort }?.name ?: current.effort?.ifBlank { null }
    val currentLabel = listOfNotNull(
        currentModel?.name ?: current.model?.ifBlank { null },
        currentEffort,
        permissionOptions.firstOrNull { o -> o.value == current.permissionMode }?.let(::dshPermissionLabel),
    )
    SettingsSheet(
        title = title,
        subtitle = currentLabel.takeIf { it.isNotEmpty() }?.joinToString(" · ", prefix = "当前："),
        close = close,
        saveEnabled = catalog != null && model.isNotBlank(),
        save = { save(model, effort, permission) },
    ) {
        if (catalog == null) {
            SheetLoading(loading)
        } else {
            // The short choices first: the model list can be long.
            if (efforts.isNotEmpty()) SheetSection("思考强度") {
                SheetSegments(efforts.map { SheetOption(it.id, it.name) }, effort) { effort = it }
            }
            if (permissionOptions.isNotEmpty()) SheetSection("权限模式") {
                SheetOptionList(
                    permissionOptions.map { SheetOption(it.value, dshPermissionLabel(it), dshPermissionDetail(it), risky = it.value == riskyPermission) },
                    permission,
                ) { permission = it }
            }
            catalog.models.groupBy { it.providerName }.forEach { (provider, models) ->
                SheetSection(provider.ifBlank { "模型" }, if (models.size > 1) "${models.size} 个模型" else null) {
                    SheetOptionList(models.map { SheetOption(it.key, it.name, it.id.takeIf { id -> id != it.name }.orEmpty()) }, model) { model = it }
                }
            }
            SheetNote(
                note ?: if (permissionOptions.isNotEmpty()) "权限切换立即生效，正在执行的操作由 DSH 按新权限继续或拦截；模型和强度下一轮生效。"
                else "模型和强度下一轮生效；正在运行的这一轮不受影响。",
            )
        }
    }
}

/** "Gemini 3.8 Flash 高" from the connector's "antigravity/Gemini 3.8 Flash" and "High". */
internal fun antigravityModelLabel(settings: ThreadSettings, fallback: String): String {
    val model = settings.model?.removePrefix("antigravity/")?.takeIf { it.isNotBlank() } ?: return shortModelName(fallback)
    val level = mapOf("Minimal" to "最低", "Low" to "低", "Medium" to "中", "High" to "高", "Max" to "最高")[settings.effort] ?: settings.effort.orEmpty()
    return listOf(model, level).filter { it.isNotBlank() }.joinToString(" ")
}

private fun dshPermissionLabel(option: DshPermissionOption): String = when (option.value) {
    "read-only" -> "只读"
    "workspace-write" -> "工作区可写"
    "danger-full-access" -> "完全权限"
    "auto" -> "自动审查"
    else -> option.name
}

private fun dshPermissionDetail(option: DshPermissionOption): String = when (option.value) {
    "read-only" -> "只能读取，不能修改文件或执行有副作用的操作"
    "workspace-write" -> "可以修改工作区文件，敏感操作先询问"
    "danger-full-access" -> "不再询问，完全信任 DSH；风险最高"
    "auto" -> "由 DSH 自动审查按策略决定"
    else -> option.description.ifBlank { option.value }
}

@Composable
private fun ClaudeSettingsDialog(current: ThreadSettings, claudeModels: List<ClaudeModel>, desktopLive: Boolean, close: () -> Unit, save: (String, String, String) -> Unit) {
    var model by remember(current.model) { mutableStateOf(current.model.orEmpty()) }
    var effort by remember(current.effort) { mutableStateOf(current.effort.orEmpty()) }
    var permissionMode by remember(current.permissionMode) { mutableStateOf(claudePermissionValue(current.permissionMode)) }
    SettingsSheet(
        title = "Claude Code 设置",
        subtitle = "当前：" + claudeSettingsSummary(current, claudeModels).removePrefix("Claude · "),
        close = close,
        saveEnabled = true,
        save = { save(model, effort, permissionMode) },
    ) {
        // A model or effort chosen while the desktop runs a turn is kept until that turn ends.
        if (current.pendingDesktop) SheetNote("待生效：电脑上正在运行，模型和强度会在下一条消息发出前切换", SheetTone.Waiting)
        val modelOptions = claudeModelOptions(claudeModels).distinctBy { it.id }
        // The desktop may store a full id ("claude-opus-5-5") where the list has its alias.
        val shownModel = modelOptions.firstOrNull { it.id == model }?.id
            ?: modelOptions.firstOrNull { it.id.isNotBlank() && it.label == prettyClaudeModel(model) }?.id
            ?: model
        SheetSection("模型") {
            SheetOptionList(modelOptions.map { option ->
                // "默认 · Use the default model (currently …)" -> title and detail.
                val title = option.label.substringBefore(" · ")
                SheetOption(option.id, title, claudeDefaultModelNote(option.label.substringAfter(" · ", "")))
            }, shownModel) {
                model = it; if (effort.isNotBlank() && effort !in claudeEffortsFor(it, claudeModels)) effort = ""
            }
            if (claudeModels.any { it.source == "desktop-session" }) {
                Spacer(Modifier.height(8.dp))
                SheetNote("“桌面会话”表示最近在电脑用过，实际可用性以 Claude 桌面端为准。")
            }
        }
        val efforts = claudeEffortsFor(model, claudeModels)
        val observedModel = claudeModels.firstOrNull { it.value == model }?.source == "desktop-session"
        SheetSection("思考强度") {
            if (efforts.isEmpty()) SheetNote(if (observedModel) "暂未获取这个模型的思考强度选项" else "这个模型不支持调节思考强度")
            else {
                SheetSegments(claudeEffortOptions(model, claudeModels).map { SheetOption(it.id, it.label) }, effort) { effort = it }
                if (observedModel) {
                    Spacer(Modifier.height(8.dp))
                    SheetNote("这里只列出近期桌面会话记录过的强度。")
                }
            }
        }
        // For a session the desktop runs, the connector picks the mode in the desktop's own mode menu.
        SheetSection("权限模式") {
            SheetOptionList(permissionModeOptions("claude").map { SheetOption(it.id, it.label, it.detail, it.risky) }, permissionMode) { permissionMode = it }
        }
        SheetNote(
            if (desktopLive) "这个会话在电脑端运行，保存后在电脑上同一会话里切换：权限立即生效；模型和强度空闲时立即生效，运行中则从下一轮开始。"
            else "下一轮生效；运行中的这一轮不受影响。切换后会自动接续原会话。",
        )
    }
}

// The top bar already says which agent it is: "Claude Opus 5.5" -> "Opus 5.5",
// "gpt-5.5" -> "5.5", "gpt-6-sol" -> "6 Sol".
/** The account's computers as chips: tap one to see its sessions; a dot shows it is online. */
@Composable
private fun PcSwitcher(vm: BridgeViewModel, computers: List<DeviceEntry>, selectedId: String?, agent: String, agents: List<String>) {
    val seenAt by vm.connectorSeenAt.collectAsState()
    val phoneNetworkAvailable by vm.phoneNetworkAvailable.collectAsState()
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(5_000); now = System.currentTimeMillis() } }
    val haptics = rememberHaptics()
    // Slim chips (2026-11-01): the chosen computer filled with ink, the others outlined.
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 14.dp, end = 12.dp, top = 0.dp, bottom = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Default.Computer, null, Modifier.size(14.dp), tint = Muted)
        computers.forEach { pc ->
            val chosen = pc.id == selectedId
            val presence = computerPresence(phoneNetworkAvailable, seenAt[pc.id], now)
            val online = presence == ComputerPresence.Online
            val fill by animateColorAsState(if (chosen) Ink else Color.Transparent, tween(200), label = "pc-chip")
            Surface(
                Modifier.height(26.dp).clip(RoundedCornerShape(50)).clickable { if (!chosen) { haptics.tick(); vm.selectConnectorForAgent(agent, pc.id, agents) } }
                    .semantics { contentDescription = "电脑 ${pc.name} ${computerPresenceLabel(presence)}${if (chosen) "，当前" else ""}" },
                shape = RoundedCornerShape(50),
                color = fill,
                border = if (chosen) null else BorderStroke(0.5.dp, Divider),
            ) {
                Row(Modifier.padding(horizontal = 9.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(6.dp).clip(CircleShape).background(if (online) P.success else Muted.copy(alpha = 0.5f)))
                    Spacer(Modifier.width(5.dp))
                    Text(computerLabel(pc), color = if (chosen) SurfaceBase else Ink, fontSize = 12.sp, fontWeight = if (chosen) FontWeight.SemiBold else FontWeight.Normal, maxLines = 1)
                }
            }
        }
    }
}

/** A Hermes slash command: no [hint] means it is sent as is; else a dialog asks for its words. */
private data class HermesCommand(val command: String, val label: String, val hint: String? = null, val quick: List<Pair<String, String>> = emptyList())

private val HermesCommands = listOf(
    HermesCommand("/goal", "目标", "要 Hermes 一直做到完成的目标", listOf("status" to "查看", "pause" to "暂停", "resume" to "继续", "clear" to "清除")),
    HermesCommand("/loop", "循环", "间隔和要重复做的事，例如：30m 看看内存", listOf("status" to "查看", "pause" to "暂停", "resume" to "继续", "stop" to "停止")),
    HermesCommand("/kanban", "看板", "看板子命令，例如：list，或 create 标题", listOf("list" to "任务列表", "stats" to "统计", "boards" to "看板")),
    HermesCommand("/moa", "会诊", "请专家会诊（MoA）回答的问题"),
    HermesCommand("/status", "状态"), HermesCommand("/usage", "用量"), HermesCommand("/compress", "压缩"),
)

/** Hermes slash commands as chips; /goal, /loop, /kanban and /moa run on the Hermes gateway. */
@Composable
private fun HermesCommandChips(send: (String) -> Unit) {
    var asking by remember { mutableStateOf<HermesCommand?>(null) }
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(bottom = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        HermesCommands.forEach { command ->
            Surface(Modifier.clip(RoundedCornerShape(50)).clickable { if (command.hint == null) send(command.command) else asking = command },
                shape = RoundedCornerShape(50), color = Color.Transparent, border = BorderStroke(0.5.dp, Divider)) {
                Text("${command.label} ${command.command}", Modifier.padding(horizontal = 10.dp, vertical = 5.dp), color = Ink, style = MaterialTheme.typography.labelSmall, maxLines = 1)
            }
        }
    }
    asking?.let { command ->
        var words by remember(command) { mutableStateOf("") }
        val go = { value: String -> asking = null; send("${command.command} ${value.trim()}".trim()) }
        AlertDialog(
            onDismissRequest = { asking = null },
            title = { Text("${command.label} ${command.command}", fontWeight = FontWeight.Bold, color = Ink) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(words, { words = it }, Modifier.fillMaxWidth(), label = { Text(command.hint.orEmpty()) }, shape = RoundedCornerShape(10.dp), minLines = 2, maxLines = 5)
                    if (command.quick.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        command.quick.forEach { (arg, label) ->
                            OutlinedButton({ go(arg) }, shape = RoundedCornerShape(10.dp), contentPadding = PaddingValues(horizontal = 10.dp)) { Text(label) }
                        }
                    }
                }
            },
            dismissButton = { TextButton({ asking = null }) { Text("取消") } },
            confirmButton = { TextButton({ go(words) }, enabled = words.isNotBlank()) { Text("发送") } },
        )
    }
}

/** A Hermes model as the header shows it: "专家会诊 · panel" for a MoA preset, else the model's short name. */
internal fun hermesModelLabel(model: String?): String {
    val raw = model.orEmpty().trim()
    if (raw.isBlank()) return "默认模型"
    val bare = raw.substringAfterLast('/').substringAfterLast(':')
    if (raw.startsWith("moa/") || raw.startsWith("moa:") || bare in setOf("panel", "quick")) return "专家会诊 · $bare"
    return shortModelName(bare)
}

internal fun shortModelName(name: String): String {
    val short = name.replaceFirst(Regex("^(claude|gpt|gemini)[ _-]+", RegexOption.IGNORE_CASE), "").ifBlank { return name }
    val versioned = Regex("^(\\d[\\d.]*)-([a-z][a-z0-9-]*)$", RegexOption.IGNORE_CASE).find(short) ?: return short
    val words = versioned.groupValues[2].split('-').joinToString(" ") { it.replaceFirstChar(Char::uppercaseChar) }
    return versioned.groupValues[1] + " " + words
}

// Codex's service tier ids, in the words the header uses.
private fun serviceTierLabel(id: String) = when (id.lowercase()) {
    "priority", "fast" -> "快速"
    "flex" -> "经济"
    "default", "standard", "auto" -> "标准速度"
    else -> id
}

private fun taskSettingsSummary(settings: ThreadSettings, caps: CapabilityState = CapabilityState()): String {
    // A setting left at "默认" is shown as what Codex really uses.
    val model = (settings.model ?: caps.codexDefaultModel())?.substringAfterLast('/')?.let(::shortModelName)?.ifBlank { null } ?: "默认模型"
    val effort = caps.codexEffectiveEffort(settings.model, settings.effort)?.let(::reasoningEffortLabel) ?: "默认强度"
    val speed = when (settings.serviceTier?.lowercase()) {
        "priority", "fast" -> "快速"
        "flex" -> "经济"
        null, "", "default", "standard" -> "标准速度"
        else -> settings.serviceTier
    }
    return "$model · $effort · $speed"
}

// For tall dialogs with a text field: the keyboard shrinks them instead of
// pushing the title under the status bar and the buttons behind the keys.
private val AboveKeyboardDialog = DialogProperties(decorFitsSystemWindows = false)

@Composable
private fun Modifier.aboveKeyboard(): Modifier =
    windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.ime)).padding(vertical = 8.dp)

@Composable
private fun NewTaskModelChoice(value: String, options: List<SettingOption>, choose: (String) -> Unit) {
    if (options.size <= 20) {
        Choice("模型", value, options, choose)
        return
    }
    var open by remember { mutableStateOf(false) }
    Column {
        Text("模型", style = MaterialTheme.typography.labelMedium)
        OutlinedButton({ open = true }, Modifier.fillMaxWidth()) { Text(value, maxLines = 1, overflow = TextOverflow.Ellipsis) }
    }
    if (open) {
        var search by remember { mutableStateOf("") }
        val matching = options.filter { search.isBlank() || it.label.contains(search.trim(), true) || it.id.contains(search.trim(), true) }
        AlertDialog(onDismissRequest = { open = false }, modifier = Modifier.aboveKeyboard(), properties = AboveKeyboardDialog, title = { Text("选择模型") }, text = {
            Column {
                OutlinedTextField(search, { search = it }, Modifier.fillMaxWidth(), singleLine = true, label = { Text("搜索模型或供应商") })
                if (matching.isEmpty()) Text("没有匹配的模型", Modifier.padding(vertical = 12.dp))
                LazyColumn(Modifier.heightIn(max = 360.dp)) {
                    items(matching, key = { it.id }) { row ->
                        TextButton({ choose(row.id); open = false }, Modifier.fillMaxWidth()) {
                            Text(row.label, Modifier.fillMaxWidth(), maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }, confirmButton = { TextButton({ open = false }) { Text("关闭") } })
    }
}

@Composable
private fun Choice(label: String, value: String, options: List<SettingOption>, choose: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Column { Text(label, style = MaterialTheme.typography.labelMedium); Box { OutlinedButton({ open = true }, Modifier.fillMaxWidth(), contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)) { Text(value, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis) }; DropdownMenu(open, { open = false }) { options.distinctBy { it.id }.forEach { option -> DropdownMenuItem({ Text(option.label) }, { choose(option.id); open = false }) } } } }
}

@Composable
private fun TaskStatusIcon(status: String, modifier: Modifier = Modifier, tintOverride: Color? = null) {
    val image = when {
        isUnknownThreadStatus(status) -> Icons.Default.MoreHoriz
        status.contains("queued", true) -> Icons.Default.ScheduleSend
        isBackgroundTaskStatus(status) -> Icons.Default.Autorenew
        isRunningStatus(status) -> Icons.Default.Autorenew
        isWaitingStatus(status) -> Icons.Default.NotificationsActive
        status.contains("fail", true) || status.contains("error", true) -> Icons.Default.Error
        status.contains("cancel", true) || status.contains("abort", true) || status.contains("interrupt", true) -> Icons.Default.StopCircle
        else -> Icons.Default.CheckCircle
    }
    Icon(image, statusLabel(status), modifier, tint = tintOverride ?: statusColor(status))
}

@Composable
private fun StatusBadge(status: String) {
    val color = statusColor(status)
    val container = when {
        isUnknownThreadStatus(status) -> P.surfaceAlt
        isWaitingStatus(status) || status.contains("queued", true) -> P.waitingChip
        isBackgroundTaskStatus(status) -> BackgroundTaskColor.copy(alpha = 0.14f)
        isRunningStatus(status) -> P.runningChip
        status.contains("fail", true) || status.contains("error", true) -> P.dangerContainer
        status.contains("cancel", true) || status.contains("abort", true) || status.contains("interrupt", true) -> P.stoppedContainer
        else -> P.selected
    }
    val failed = status.contains("fail", true) || status.contains("error", true)
    val done = !failed && isCompletedThreadStatus(status)
    val shake = remember { androidx.compose.animation.core.Animatable(0f) }
    var shown by remember { mutableStateOf(status) }
    // Drawn only when it changes here, not when a finished task is opened.
    val drawCheck = remember { androidx.compose.animation.core.Animatable(1f) }
    LaunchedEffect(status) {
        if (shown == status) return@LaunchedEffect
        shown = status
        if (failed) shake.animateTo(0f, androidx.compose.animation.core.keyframes { durationMillis = 360; 6f at 50; -6f at 110; 4f at 170; -3f at 230; 0f at 360 })
        if (done) { drawCheck.snapTo(0f); drawCheck.animateTo(1f, tween(420, easing = androidx.compose.animation.core.FastOutSlowInEasing)) }
    }
    val containerColor by animateColorAsState(container, tween(220), label = "status-badge")
    Surface(Modifier.graphicsLayer { translationX = shake.value.dp.toPx() }, color = containerColor, shape = RoundedCornerShape(12.dp)) {
        Row(
            Modifier.padding(horizontal = 8.dp, vertical = 3.dp).animateContentSize(KhMotion.sizeSpring),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (isRunningStatus(status) || isBackgroundTaskStatus(status)) {
                BreathingDot(if (isBackgroundTaskStatus(status)) BackgroundTaskColor else P.runningDot, 8.dp)
            } else if (done) {
                DrawnCheck(color, drawCheck.value, Modifier.size(12.dp))
            } else {
                TaskStatusIcon(status, Modifier.size(12.dp))
            }
            Spacer(Modifier.width(5.dp))
            Text(statusLabel(status), color = color, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, maxLines = 1)
        }
    }
}

/**
 * The light after a conversation's title in the WeChat layout, while the line
 * with the connection and the model is folded: orange and breathing while a
 * turn runs, sky blue while a background task runs, red when the computer waits
 * for you or is offline, amber while connecting, green when all is well.
 */
@Composable
private fun HeaderLight(connection: ConnectionState, status: String) {
    val (color, label) = when {
        connection == ConnectionState.Offline -> Danger to "电脑离线"
        isWaitingStatus(status) -> Danger to "等你回复"
        isRunningStatus(status) || isMobileRunningStatus(status) -> P.runningDot to "正在运行"
        isBackgroundTaskStatus(status) -> BackgroundTaskColor to "后台运行中"
        connection == ConnectionState.Connecting -> P.warm to "连接中"
        else -> P.success to "电脑在线"
    }
    Box(Modifier.semantics { contentDescription = label }) {
        if (isRunningStatus(status) || isMobileRunningStatus(status) || isBackgroundTaskStatus(status)) BreathingDot(color, 7.dp)
        else Box(Modifier.size(7.dp).background(color, CircleShape))
    }
}

@Composable
private fun ConnectionBadge(connection: ConnectionState, statusText: String) {
    val (label, color) = when (connection) {
        ConnectionState.Online -> "电脑在线" to P.success
        ConnectionState.Connecting -> "连接中" to P.warm
        ConnectionState.Offline -> when (statusText) { "登录已失效" -> "登录失效" to Danger; "手机没有网络" -> "手机没网" to Danger; else -> "电脑离线" to Danger }
    }
    Row(
        Modifier.semantics { contentDescription = statusText },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(7.dp).background(color, CircleShape))
        Spacer(Modifier.width(5.dp))
        Text(label, color = color, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

private fun isRunningStatus(status: String) = isRunningThreadStatus(status)
private fun isMobileRunningStatus(status: String) = status.contains("mobile_running", true)
private fun isWaitingStatus(status: String) = isNeedsReplyStatus(status) || status.contains("waiting", true) || status.contains("input", true) || status.contains("approval", true)
private fun showTaskStatusInToolbar(status: String) =
    isUnknownThreadStatus(status) ||
        status.contains("compact", true) ||
        status.contains("queued", true) ||
        isWaitingStatus(status) ||
        isBackgroundTaskStatus(status) ||
        isRunningStatus(status) ||
        status.contains("fail", true) ||
        status.contains("error", true) ||
        status.contains("cancel", true) ||
        status.contains("abort", true) ||
        status.contains("interrupt", true)
private fun statusLabel(status: String) = when {
    isDeclinedStep(status) -> "已拒绝"
    isUnknownThreadStatus(status) -> "状态待确认"
    isDesktopApprovalStatus(status) -> "电脑端等待审批"
    status == "desktop_waiting_answer" -> "电脑端等待回答"
    status == "waiting_answer" -> "等待你回答"
    isNeedsReplyStatus(status) -> "等你回复"
    status == "partial" -> "完成（部分失败）"
    status.contains("compact", true) -> "上下文整理中"
    status.contains("queued", true) -> "待发送"
    status.contains("desktop_waiting", true) || status.contains("desktop_input", true) -> "电脑端需要输入"
    status.contains("mobile_waiting", true) || status.contains("mobile_input", true) -> "手机端需要输入"
    isBackgroundTaskStatus(status) -> "后台运行中"
    status.contains("desktop_running", true) -> "电脑端运行中"
    status.contains("mobile_running", true) -> "手机端运行中"
    isWaitingStatus(status) -> "需要输入"
    isRunningStatus(status) -> "正在运行"
    status.contains("fail", true) || status.contains("error", true) -> "运行失败"
    status.contains("cancel", true) || status.contains("abort", true) || status.contains("interrupt", true) -> "已停止"
    else -> "运行完成"
}
private fun statusColor(status: String) = when {
    isDeclinedStep(status) -> Muted
    isUnknownThreadStatus(status) -> Muted
    status == "partial" -> P.queued
    status.contains("compact", true) -> P.compaction
    status.contains("queued", true) -> P.queued
    isWaitingStatus(status) -> P.queued
    isBackgroundTaskStatus(status) -> BackgroundTaskColor
    isRunningStatus(status) -> Warm
    status.contains("fail", true) || status.contains("error", true) -> Danger
    status.contains("cancel", true) || status.contains("abort", true) || status.contains("interrupt", true) -> Color.Gray
    else -> Accent
}
private fun formatTime(epoch: Long): String = SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(epoch))

internal fun formatTurnDuration(durationMs: Long): String {
    val totalSeconds = (durationMs.coerceAtLeast(0L) + 999L) / 1_000L
    val seconds = totalSeconds % 60L
    val minutes = (totalSeconds / 60L) % 60L
    val hours = totalSeconds / 3_600L
    return when {
        hours > 0L -> "${hours}小时${minutes.toString().padStart(2, '0')}分"
        minutes > 0L -> "${minutes}分${seconds.toString().padStart(2, '0')}秒"
        else -> "${seconds}秒"
    }
}
private fun formatMessageTime(epoch: Long): String = SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(epoch))
internal fun formatBytes(value: Long): String = when { value >= 1024 * 1024 -> "%.1f MB".format(value / 1024.0 / 1024.0); value >= 1024 -> "%.1f KB".format(value / 1024.0); else -> "$value B" }

// A small two-line toggle for how a message goes while a turn is running.
@Composable
private fun SendModeChip(label: String, hint: String, selected: Boolean, tint: Color, choose: () -> Unit) {
    Surface(
        Modifier.clickable(onClick = choose),
        shape = RoundedCornerShape(10.dp),
        color = if (selected) tint.copy(alpha = 0.12f) else Color.Transparent,
        border = BorderStroke(if (selected) 1.dp else 0.5.dp, if (selected) tint else Divider),
    ) {
        Row(Modifier.padding(horizontal = 10.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(label, color = if (selected) tint else Ink, style = MaterialTheme.typography.labelMedium, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)
            Spacer(Modifier.width(4.dp))
            Text(hint, color = Muted, style = MaterialTheme.typography.labelSmall, maxLines = 1)
        }
    }
}

// Running: a soft pulse instead of a spinner.
@Composable
private fun BreathingDot(color: Color, size: androidx.compose.ui.unit.Dp) {
    val clock = rememberLowRateClock()
    Box(Modifier.size(size), contentAlignment = Alignment.Center) {
        Box(Modifier.size(size).graphicsLayer { val p = breathPhase(clock.value, 900); scaleX = (0.7f + 0.45f * p) * 1.6f; scaleY = scaleX; alpha = 0.27f * (1f - p) }.background(color.copy(alpha = 0.35f), CircleShape))
        Box(Modifier.size(size).graphicsLayer { val p = breathPhase(clock.value, 900); scaleX = 0.7f + 0.45f * p; scaleY = scaleX; alpha = 0.55f + 0.45f * p }.background(color, CircleShape))
    }
}

// Done: a ring and a check drawn in one stroke.
@Composable
private fun DrawnCheck(color: Color, progress: Float, modifier: Modifier = Modifier) {
    androidx.compose.foundation.Canvas(modifier) {
        val stroke = size.minDimension * 0.14f
        val ring = (progress / 0.5f).coerceIn(0f, 1f)
        val tick = ((progress - 0.45f) / 0.55f).coerceIn(0f, 1f)
        drawArc(color, -90f, 360f * ring, useCenter = false, style = androidx.compose.ui.graphics.drawscope.Stroke(stroke))
        if (tick > 0f) {
            val w = size.width; val h = size.height
            val a = androidx.compose.ui.geometry.Offset(w * 0.28f, h * 0.52f)
            val b = androidx.compose.ui.geometry.Offset(w * 0.44f, h * 0.68f)
            val c = androidx.compose.ui.geometry.Offset(w * 0.73f, h * 0.36f)
            val path = androidx.compose.ui.graphics.Path().apply {
                moveTo(a.x, a.y)
                if (tick < 0.4f) lineTo(a.x + (b.x - a.x) * tick / 0.4f, a.y + (b.y - a.y) * tick / 0.4f)
                else { lineTo(b.x, b.y); val t = (tick - 0.4f) / 0.6f; lineTo(b.x + (c.x - b.x) * t, b.y + (c.y - b.y) * t) }
            }
            drawPath(path, color, style = androidx.compose.ui.graphics.drawscope.Stroke(stroke, cap = androidx.compose.ui.graphics.StrokeCap.Round, join = androidx.compose.ui.graphics.StrokeJoin.Round))
        }
    }
}

// How a message goes while a turn runs: queue it, or send it into this turn.
// One control with a selection that slides between the two halves.
@Composable
private fun SendModeToggle(steer: Boolean, modifier: Modifier = Modifier, choose: (Boolean) -> Unit) {
    val options = listOf(false to ("排队" to "本轮结束后发"), true to ("立即发送" to "插入本轮"))
    val tint by animateColorAsState(if (steer) Accent else Warm, tween(220), label = "send-mode-tint")
    androidx.compose.foundation.layout.BoxWithConstraints(modifier.fillMaxWidth()) {
        val half = (maxWidth - 4.dp) / 2
        val offset by androidx.compose.animation.core.animateDpAsState(if (steer) half + 2.dp else 0.dp, KhMotion.slide(), label = "send-mode-slide")
        Surface(shape = RoundedCornerShape(11.dp), color = Color.Transparent, border = BorderStroke(0.5.dp, Divider)) {
            Box(Modifier.fillMaxWidth().padding(2.dp)) {
                Box(Modifier.offset(x = offset).width(half).height(30.dp).background(tint.copy(alpha = 0.13f), RoundedCornerShape(9.dp)).border(1.dp, tint.copy(alpha = 0.7f), RoundedCornerShape(9.dp)))
                Row(Modifier.fillMaxWidth()) {
                    options.forEach { (value, text) ->
                        val selected = value == steer
                        Row(
                            Modifier.width(half).height(30.dp).clip(RoundedCornerShape(9.dp)).clickable { if (!selected) choose(value) },
                            horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(text.first, color = if (selected) tint else Ink, style = MaterialTheme.typography.labelMedium, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)
                            Spacer(Modifier.width(4.dp))
                            Text(text.second, color = Muted, style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        if (!value) Spacer(Modifier.width(4.dp))
                    }
                }
            }
        }
    }
}

// A block that arrives while the conversation is open fades in and rises a
// little; blocks already there when it opened stay still.
private fun Modifier.riseInIfNew(key: String, seen: Set<String>): Modifier = composed {
    val fresh = remember(key) { seen.isNotEmpty() && key !in seen }
    if (!fresh) return@composed this
    val progress = remember(key) { androidx.compose.animation.core.Animatable(0f) }
    LaunchedEffect(key) { progress.animateTo(1f, KhMotion.element()) }
    this.graphicsLayer {
        alpha = progress.value.coerceIn(0f, 1f)
        translationY = (1f - progress.value) * 18.dp.toPx()
    }
}
