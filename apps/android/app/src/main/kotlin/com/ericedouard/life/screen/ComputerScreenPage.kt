package com.ericedouard.life.screen

import android.content.ClipData
import android.content.ClipboardManager
import android.view.Window
import android.view.WindowManager
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.OnComputer
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.ComputerStepSheet
import com.ericedouard.life.shell.Page
import com.ericedouard.life.signin.OutOfRecents
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.SecureWindow
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.unlock.UnlockState
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

/**
 * Full-screen live view and remote control of his computer over the Mac link (`ComputerScreenPage.swift`, C1a + C1b).
 * - Enforces `FLAG_SECURE` + `OutOfRecents()` while visible so nothing reaches screenshots or recent apps.
 * - Keeps the phone awake (`FLAG_KEEP_SCREEN_ON`) while live (B123).
 * - Ends on Close, background `ON_STOP` (B124), or pairing change, clearing the decoder surface immediately.
 * - Supports tap/double/triple click, long-press drag, two-finger scroll/right-click/pinch-zoom (B115–B118),
 *   `InputConnection` keyboard + platform-aware modifier row (B119–B121), bidirectional clipboard (#5333),
 *   and macOS phone-shaped display mode (#5335).
 * - Opened for a card (`launch`), it frames what the card points at and ends with the card (`ComputerScreenCard.kt`).
 */
data class ComputerScreenPage(val launch: ComputerScreenLaunch? = null) : Page {
    override val hidesTabs: Boolean get() = true

    @Composable override fun Content(app: App) {
        val activity = LocalActivity.current
        val context = LocalContext.current
        val lifecycleOwner = LocalLifecycleOwner.current
        val scope = rememberCoroutineScope()
        val pairingStatus by app.store.pairing.status.collectAsStateWithLifecycle()
        val originPairingId = remember { app.store.api()?.pairingId }

        fun activeApi() = app.store.api()?.takeIf { it.pairingId == originPairingId }
            ?: throw LifeError.NotPaired

        val view = remember(originPairingId) {
            ComputerScreenView(
                scope = scope,
                watch = { hear -> activeApi().viewComputerScreen(hear) },
                give = { batch -> activeApi().sendComputerScreenInput(batch) },
                readClipboard = { viewId -> activeApi().readComputerClipboard(viewId) },
                writeClipboard = { write -> activeApi().writeComputerClipboard(write) },
            )
        }
        val hands = remember(view) { ComputerScreenHands(view) }
        val framing = remember(view, launch) { ScreenFraming(launch?.focus) }
        val cardHost = remember(app) { cardHostOf(app) }
        val card = launch?.let { rememberComputerScreenCard(cardHost, it) }
        val decoder = remember(view) {
            ScreenDecoder(
                askWhole = { scope.launch { view.askWhole() } },
                failed = { scope.launch { view.lose("This phone couldn’t decode your computer’s screen.") } },
            )
        }

        // Security: never allow screenshots/recordings or recent-apps snapshots of the live computer screen.
        OutOfRecents()
        DisposableEffect(activity) {
            val releaseWindow = SecureWindow.hold(activity?.window)
            onDispose { releaseWindow() }
        }

        // B123: keep phone screen awake while live.
        val isLive = view.phase == ComputerScreenView.Phase.Live
        DisposableEffect(activity, isLive) {
            val window: Window? = activity?.window
            if (isLive) window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            onDispose { window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
        }

        LaunchedEffect(isLive) {
            if (!isLive) {
                hands.isTyping = false
                hands.clearModifiers()
            }
        }

        // Strict pairing isolation: unpairing or re-pairing ends the stream and drops frames at once.
        LaunchedEffect(pairingStatus, originPairingId) {
            if (originPairingId == null || app.store.api()?.pairingId != originPairingId) {
                view.resetForPairingChange()
            }
        }

        // Surface non-fatal computer notices (frame 10) via app toasts without interrupting video.
        LaunchedEffect(view.notice?.id) {
            view.notice?.message?.let { message ->
                app.toasts.post(Toast(message, tone = Toast.Tone.Quiet), about = "computerDisplay", millis = 4_000L)
            }
        }

        // Open on launch; close cleanly on ON_STOP (B124) or page exit.
        DisposableEffect(view, decoder, lifecycleOwner) {
            view.draw = decoder::draw
            if (originPairingId != null) view.open()
            val observer = LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_STOP &&
                    (view.phase == ComputerScreenView.Phase.Live || view.phase == ComputerScreenView.Phase.Connecting)
                ) {
                    hands.isTyping = false
                    app.store.scope.launch { view.close() }
                }
            }
            lifecycleOwner.lifecycle.addObserver(observer)
            onDispose {
                lifecycleOwner.lifecycle.removeObserver(observer)
                hands.isTyping = false
                app.store.scope.launch { view.close() }
                decoder.close()
            }
        }

        // Back from it, this page opens the screen once more; what he tapped is his to tap again.
        fun openUpdates() = app.openSettings(SettingsOpening(listOf(SettingsPath.Updates)))

        fun postClipboardToast(title: String, isDone: Boolean) {
            app.toasts.post(
                Toast(title, tone = if (isDone) Toast.Tone.Done else Toast.Tone.Quiet),
                about = "computerClipboard",
                millis = 3_000L,
            )
        }

        // Reads Android ClipboardManager ONLY on explicit owner tap; never logs clipboard text.
        fun pasteFromPhone() {
            val manager = context.getSystemService(ClipboardManager::class.java)
            val text = manager?.primaryClip
                ?.takeIf { it.itemCount > 0 }
                ?.getItemAt(0)
                ?.coerceToText(context)
                ?.toString()
            if (text.isNullOrEmpty()) {
                postClipboardToast("Phone clipboard is empty", isDone = false)
                return
            }
            scope.launch {
                when (val outcome = view.pasteToComputer(text)) {
                    ComputerScreenView.ClipboardPasteOutcome.Pasted -> postClipboardToast("Pasted to computer", isDone = true)
                    ComputerScreenView.ClipboardPasteOutcome.CopiedOnly -> postClipboardToast("Copied to computer", isDone = true)
                    ComputerScreenView.ClipboardPasteOutcome.Empty -> postClipboardToast("Phone clipboard is empty", isDone = false)
                    ComputerScreenView.ClipboardPasteOutcome.TooLarge -> postClipboardToast("Clipboard text is too large (64 KB max)", isDone = false)
                    // Said over the keys, with Open Updates.
                    ComputerScreenView.ClipboardPasteOutcome.NeedsUpdate -> Unit
                    is ComputerScreenView.ClipboardPasteOutcome.Failed -> postClipboardToast(outcome.why, isDone = false)
                }
            }
        }

        fun copyFromComputer() {
            scope.launch {
                when (val outcome = view.copyFromComputer()) {
                    is ComputerScreenView.ClipboardCopyOutcome.Text -> {
                        val manager = context.getSystemService(ClipboardManager::class.java)
                        manager?.setPrimaryClip(ClipData.newPlainText("Life", outcome.text))
                        postClipboardToast("Copied to phone", isDone = true)
                    }
                    ComputerScreenView.ClipboardCopyOutcome.Empty -> postClipboardToast("Computer clipboard is empty", isDone = false)
                    ComputerScreenView.ClipboardCopyOutcome.Image -> postClipboardToast("Computer clipboard has an image, not text", isDone = false)
                    ComputerScreenView.ClipboardCopyOutcome.TooLarge -> postClipboardToast("Computer clipboard is too large (64 KB max)", isDone = false)
                    // Said over the keys, with Open Updates.
                    ComputerScreenView.ClipboardCopyOutcome.NeedsUpdate -> Unit
                    is ComputerScreenView.ClipboardCopyOutcome.Failed -> postClipboardToast(outcome.why, isDone = false)
                }
            }
        }

        val screen = view.screen
        var lastScreen by remember { mutableStateOf<ComputerScreen.Screen?>(null) }
        LaunchedEffect(screen) {
            if (screen != null) {
                lastScreen = screen
                framing.shown(screen)
            }
        }

        fun close() {
            hands.isTyping = false
            app.store.scope.launch { view.close() }
        }

        // The card is over: stop input and close the stream immediately while the last frame fades out over 200 ms.
        val finish = card?.finish
        LaunchedEffect(finish) {
            if (finish == null) return@LaunchedEffect
            close()
        }

        val reducedMotion = isReducedMotion
        val leaveMillis = if (reducedMotion) 0 else ComputerScreenOutcomeTiming.LEAVE_DELAY_MILLIS.toInt()
        val phaseMillis = if (reducedMotion) 0 else PHASE_TRANSITION_MILLIS
        val liveAlpha by animateFloatAsState(
            targetValue = if (finish == null) 1f else 0f,
            animationSpec = tween(leaveMillis),
            label = "computerScreenLeave",
        )
        val shownScreen = if (finish != null) lastScreen else screen
        val showLiveSurface = (isLive || (finish != null && liveAlpha > 0f)) && shownScreen != null
        val density = LocalDensity.current
        var pageHeightPx by remember { mutableStateOf(0) }
        var topBarHeightPx by remember { mutableStateOf(0) }
        var bottomBarHeightPx by remember { mutableStateOf(0) }
        val maxScrimDp = with(density) { (pageHeightPx * MAX_SCRIM_FRACTION).toDp() }
        val topScrimDp = with(density) { (topBarHeightPx.toDp() + SCRIM_EXTRA_DP).coerceAtMost(maxScrimDp) }
        val bottomScrimDp = with(density) { (bottomBarHeightPx.toDp() + SCRIM_EXTRA_DP).coerceAtMost(maxScrimDp) }

        // Seen but not in his hands: whether the computer still waits for Accessibility, read as the screen shows it.
        val controlStep = app.store.settingsModel.view?.accessibilityStepToDo
        val isLookOnly = screen?.canControl == false
        LaunchedEffect(isLookOnly) { if (isLookOnly) app.store.settingsModel.refresh() }
        var settingUp by remember { mutableStateOf<MacStep?>(null) }
        settingUp?.let { step ->
            ComputerStepSheet(app, step.id, isRepair = step.status == MacStep.Status.Broken) {
                settingUp = null
                scope.launch { app.store.settingsModel.refresh() }
            }
        }

        val canUnlock = view.phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Locked) &&
            app.store.unlockStore.state(app.store.settingsModel.view).let { it is UnlockState.Ready || it.needsPassword }

        Box(
            Modifier
                .fillMaxSize()
                .background(Brand.current.page)
                .onSizeChanged { pageHeightPx = it.height },
        ) {
            if (finish == null || liveAlpha > 0f) {
                AnimatedContent(
                    targetState = showLiveSurface,
                    transitionSpec = {
                        fadeIn(tween(phaseMillis)) togetherWith fadeOut(tween(phaseMillis))
                    },
                    label = "computerScreenStage",
                ) { showingLive ->
                    if (showingLive && shownScreen != null) {
                        Box(Modifier.fillMaxSize().graphicsLayer { alpha = liveAlpha }) {
                            if (finish == null) {
                                ScreenInputBridge(
                                    isTyping = hands.isTyping,
                                    onType = hands::type,
                                    onKey = hands::pressKey,
                                )
                            }
                            InteractiveScreenSurface(
                                screen = shownScreen,
                                decoder = decoder,
                                hands = hands,
                                framing = framing,
                                room = if (launch == null) 0.dp else CARD_BAR_ROOM,
                                modifier = Modifier
                                    .fillMaxSize()
                                    .then(if (hands.isTyping) Modifier.imePadding() else Modifier),
                            )
                            ComputerScreenScrim(
                                edge = ScrimEdge.Top,
                                height = topScrimDp,
                                modifier = Modifier.align(Alignment.TopCenter),
                            )
                            if (!hands.isTyping) {
                                ComputerScreenScrim(
                                    edge = ScrimEdge.Bottom,
                                    height = bottomScrimDp,
                                    modifier = Modifier.align(Alignment.BottomCenter),
                                )
                            }
                        }
                    } else if (finish == null) {
                        ComputerScreenNoticeView(
                            phase = view.phase,
                            canUnlock = canUnlock,
                            unlockCaption = app.store.unlockStore.phase.caption,
                            macStepId = app.store.settingsModel.view?.macStep("computer_screen")?.id,
                            onRefreshSettingsIfNeeded = {
                                if (app.store.settingsModel.view == null) app.store.settingsModel.refresh()
                            },
                            onTurnOnScreenOnPhone = {
                                val model = app.store.settingsModel
                                val setting = model.view?.setting(SettingsMap.SCREEN_ON_PHONE)
                                if (setting == null) {
                                    "Open Settings → Computer on your computer to turn it on."
                                } else {
                                    when (val save = model.sent(setting, JsonPrimitive(true), confirmed = true)) {
                                        SettingSave.Saved -> null
                                        SettingSave.Passed -> "Open Settings → Computer on your computer to turn it on."
                                        is SettingSave.Refused -> save.why
                                        is SettingSave.Unknown -> save.why
                                    }
                                }
                            },
                            onUnlockHost = app::unlockHost,
                            onOpen = view::open,
                            // Back from it, this page opens the screen once more.
                            onPair = { app.openHostMoveScanner(autoScan = false) },
                            onOpenUpdates = ::openUpdates,
                            computerStepButton = { stepId ->
                                OnComputer(app, stepId, "Set up on your computer", isPrimary = true)
                            },
                        )
                    }
                }
            }

            if (finish == null || liveAlpha > 0f) {
                Box(Modifier.fillMaxSize().graphicsLayer { alpha = liveAlpha }) {
                    // Top bar: the card's title over what he does here, and Close (matching iOS top safe-area bar).
                    Row(
                        Modifier
                            .align(Alignment.TopCenter)
                            .fillMaxWidth()
                            .onSizeChanged { topBarHeightPx = it.height }
                            .statusBarsPadding()
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (card != null) {
                            ComputerScreenCardTitle(card.launch.title, Modifier.weight(1f)) {
                                if (finish == null) {
                                    close()
                                    card.open(this@ComputerScreenPage)
                                }
                            }
                        }
                        ScreenIconButton(
                            icon = R.drawable.ic_close,
                            label = "Close",
                        ) {
                            if (finish == null) {
                                close()
                                app.pages.back()
                            }
                        }
                    }

                    Column(
                        Modifier
                            .align(Alignment.BottomCenter)
                            .fillMaxWidth()
                            .imePadding()
                            .onSizeChanged { bottomBarHeightPx = it.height }
                            .navigationBarsPadding()
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        card?.problem?.let { problem ->
                            ComputerScreenCardProblem(
                                problem,
                                onAgain = card::done,
                                onCheck = card::check,
                                onViewCard = {
                                    close()
                                    card.open(this@ComputerScreenPage)
                                },
                                Modifier.align(Alignment.CenterHorizontally),
                            )
                        }
                        // Bottom bar: full controls while live, or Done pill alone if the stream ended while answering/failing.
                        if (showLiveSurface && shownScreen != null) {
                            ComputerScreenBottomBar(
                                view = view,
                                hands = hands,
                                screen = shownScreen,
                                onPasteFromPhone = ::pasteFromPhone,
                                onCopyFromComputer = ::copyFromComputer,
                                onOpenUpdates = ::openUpdates,
                                card = card,
                                isDoneNext = true,
                                onRefocus = if (framing.canRefocus) framing::refocus else null,
                                modifier = Modifier.fillMaxWidth(),
                                onSetUpControl = controlStep?.let { step -> { settingUp = step } },
                            )
                        } else if (card != null && (card.isRunning || card.problem != null)) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                                ComputerScreenDone(card)
                            }
                        }
                    }
                }
            }

            if (finish != null && card != null) {
                ComputerScreenFinishView(finish) {
                    card.moveOn(this@ComputerScreenPage, finish)
                }
            }
        }
    }
}

/** A page of Life's browser he finishes himself (`CheckoutWebViewScreen` or `BrowserTurnScreen`), opened from its card. */
data class BrowserTurnPage(val launch: BrowserTurnLaunch) : Page {
    override val hidesTabs: Boolean get() = true

    @Composable override fun Content(app: App) {
        val host = remember(app) {
            // Every look and every part of his card goes to the Life the page was opened for, or nowhere.
            val pairingId = app.store.api()?.pairingId
            BrowserTurnHost(
                card = cardHostOf(app),
                life = { app.store.api()?.takeIf { it.pairingId == pairingId } ?: throw LifeError.NotPaired },
                savedLogins = app.store.savedLogins,
                scope = app.store.scope,
            )
        }
        var useComputer by remember(launch.card.ref, launch.startInApp) {
            mutableStateOf(!launch.startInApp)
        }
        if (useComputer) {
            BrowserTurnScreen(launch, host, this)
        } else {
            CheckoutWebViewScreen(
                launch = launch,
                host = host,
                gate = app.store.siteSignInGate,
                page = this,
                onOpenOnComputer = { useComputer = true },
            )
        }
    }
}

private fun cardHostOf(app: App) = ComputerScreenCardHost(
    answers = app.store.answers,
    pages = app.pages,
    toasts = app.toasts,
    threadCard = { ref -> app.thread.page?.card(ref) ?: app.matters.askOnAMatter(ref) },
    cardToAnswer = { ref -> app.cardToAnswerFor(ref) },
    checkCard = app::check,
    refresh = app::refresh,
    openCard = app::openCardExact,
    cardPageRef = app::cardPageRef,
)
