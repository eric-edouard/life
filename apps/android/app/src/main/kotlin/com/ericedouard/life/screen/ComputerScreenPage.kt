package com.ericedouard.life.screen

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.SurfaceTexture
import android.os.SystemClock
import android.text.InputType
import android.view.KeyEvent
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.Window
import android.view.WindowManager
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.cards.cardToAnswer
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.OnComputer
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.shell.Page
import com.ericedouard.life.signin.OutOfRecents
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.SecureWindow
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import com.ericedouard.life.unlock.UnlockState
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.abs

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
        val cardHost = remember(app) {
            ComputerScreenCardHost(
                answers = app.store.answers,
                pages = app.pages,
                toasts = app.toasts,
                threadCard = { ref -> app.thread.page?.card(ref) },
                cardToAnswer = { ref -> app.thread.page.cardToAnswer(ref) },
                checkCard = app::check,
                refresh = app::refresh,
            )
        }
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

        val liveAlpha by animateFloatAsState(
            targetValue = if (finish == null) 1f else 0f,
            animationSpec = tween(ComputerScreenOutcomeTiming.LEAVE_DELAY_MILLIS.toInt()),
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

        Box(
            Modifier
                .fillMaxSize()
                .background(Brand.current.page)
                .onSizeChanged { pageHeightPx = it.height },
        ) {
            if (showLiveSurface && shownScreen != null) {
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
                    ComputerScreenScrim(
                        edge = ScrimEdge.Bottom,
                        height = bottomScrimDp,
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .imePadding(),
                    )
                }
            } else if (finish == null) {
                ComputerScreenNoticeView(
                    app = app,
                    phase = view.phase,
                    onOpen = view::open,
                )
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
                        // Bottom bar: banners, modifier/key strip while typing, display/phone-screen picker, clipboard, Type/Done.
                        if (shownScreen != null) {
                            ComputerScreenBottomBar(
                                view = view,
                                hands = hands,
                                screen = shownScreen,
                                onPasteFromPhone = ::pasteFromPhone,
                                onCopyFromComputer = ::copyFromComputer,
                                card = card,
                                onRefocus = if (framing.canRefocus) framing::refocus else null,
                                modifier = Modifier.fillMaxWidth(),
                            )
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

/**
 * Interactive zoom/pan + touch/drag/scroll surface over the hardware-decoded `TextureView` (B115–B118).
 * - 1-finger tap: click (single/double/triple).
 * - 1-finger long press + drag: left button drag (guaranteed release on up or cancel).
 * - 1-finger drag while zoomed: pan the zoomed viewport.
 * - 2-finger tap: right click.
 * - 2-finger pinch: zoom 1x..12x; 2-finger parallel drag: scroll on computer.
 */
@Composable
private fun InteractiveScreenSurface(
    screen: ComputerScreen.Screen,
    decoder: ScreenDecoder,
    hands: ComputerScreenHands,
    framing: ScreenFraming,
    room: Dp,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current.density.coerceAtLeast(1f)
    val haptics = LocalHapticFeedback.current
    // What floats over each end of the screen, status bar included.
    val roomPx = if (room == 0.dp) 0f else with(LocalDensity.current) { WindowInsets.statusBars.getTop(this) + room.toPx() }

    BoxWithConstraints(
        modifier
            .clipToBounds()
            .semantics { contentDescription = "Your computer’s screen" },
        contentAlignment = Alignment.Center,
    ) {
        val containerW = constraints.maxWidth.toFloat().coerceAtLeast(1f)
        val containerH = constraints.maxHeight.toFloat().coerceAtLeast(1f)
        val fit = remember(containerW, containerH, screen.width, screen.height) {
            ScreenViewport.fittedRect(containerW, containerH, screen.width, screen.height)
        }
        val framed = remember(framing.focus, containerW, containerH, screen.width, screen.height, roomPx) {
            framing.framed(containerW, containerH, screen.width, screen.height, roomPx)
        }
        val viewport = framing.moved ?: framed
        val fitWidthDp = with(LocalDensity.current) { fit.width.toDp() }
        val fitHeightDp = with(LocalDensity.current) { fit.height.toDp() }

        Box(
            Modifier
                .fillMaxSize()
                .pointerInput(screen.display, screen.width, screen.height, screen.canControl, containerW, containerH, framed) {
                    val slop = viewConfiguration.touchSlop
                    val longPressMs = viewConfiguration.longPressTimeoutMillis

                    fun toNorm(pos: Offset): Pair<Double, Double> =
                        (framing.moved ?: framed).toNormalized(pos.x, pos.y, containerW, containerH, screen.width, screen.height)

                    awaitEachGesture {
                        val firstDown = awaitFirstDown(requireUnconsumed = false)
                        val startPos = firstDown.position
                        val startTime = SystemClock.uptimeMillis()
                        var lastSinglePos = startPos
                        var isDragging = false
                        var isPanning = false
                        var inTwoFinger = false
                        var twoStartTime = 0L
                        var twoStartCentroid = Offset.Zero
                        var twoStartSpan = 0f
                        var prevCentroid = Offset.Zero
                        var prevSpan = 0f
                        var isPinching = false
                        var isScrolling = false

                        try {
                            while (true) {
                                val event = if (!inTwoFinger && !isDragging && !isPanning && screen.canControl) {
                                    val remaining = (longPressMs - (SystemClock.uptimeMillis() - startTime)).coerceAtLeast(1L)
                                    withTimeoutOrNull(remaining) { awaitPointerEvent(PointerEventPass.Main) }
                                } else {
                                    awaitPointerEvent(PointerEventPass.Main)
                                }
                                if (event == null) {
                                    isDragging = true
                                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                    val (nx, ny) = toNorm(lastSinglePos)
                                    hands.press(nx, ny)
                                    continue
                                }
                                val pressed = event.changes.filter { it.pressed }
                                val now = SystemClock.uptimeMillis()

                                if (pressed.isEmpty()) {
                                    if (inTwoFinger) {
                                        if (!isPinching && !isScrolling && now - twoStartTime < 400L) {
                                            val (nx, ny) = toNorm(twoStartCentroid)
                                            hands.secondaryTap(nx, ny)
                                        }
                                    } else if (isDragging) {
                                        val (nx, ny) = toNorm(lastSinglePos)
                                        hands.release(nx, ny)
                                        isDragging = false
                                    } else if (!isPanning) {
                                        val (nx, ny) = toNorm(lastSinglePos)
                                        hands.tap(nx, ny, now)
                                    }
                                    break
                                }

                                if (pressed.size >= 2) {
                                    if (isDragging) {
                                        val (nx, ny) = toNorm(lastSinglePos)
                                        hands.release(nx, ny)
                                        isDragging = false
                                    }
                                    val p0 = pressed[0].position
                                    val p1 = pressed[1].position
                                    val centroid = Offset((p0.x + p1.x) / 2f, (p0.y + p1.y) / 2f)
                                    val span = (p0 - p1).getDistance()
                                    if (!inTwoFinger) {
                                        inTwoFinger = true
                                        twoStartTime = now
                                        twoStartCentroid = centroid
                                        twoStartSpan = span
                                        prevCentroid = centroid
                                        prevSpan = span
                                    } else {
                                        val panDelta = centroid - prevCentroid
                                        val zoomChange = if (prevSpan > 12f && span > 12f) span / prevSpan else 1f
                                        if (!isPinching && !isScrolling) {
                                            when {
                                                abs(span - twoStartSpan) > slop * 1.5f -> isPinching = true
                                                (centroid - twoStartCentroid).getDistance() > slop -> isScrolling = true
                                            }
                                        }
                                        if (isPinching) {
                                            framing.moved = (framing.moved ?: framed).transform(
                                                zoomChange = zoomChange,
                                                panDeltaX = panDelta.x,
                                                panDeltaY = panDelta.y,
                                                focusX = centroid.x,
                                                focusY = centroid.y,
                                                containerW = containerW,
                                                containerH = containerH,
                                                videoW = screen.width,
                                                videoH = screen.height,
                                                room = roomPx,
                                            )
                                        } else if (isScrolling) {
                                            val (nx, ny) = toNorm(centroid)
                                            hands.scroll(
                                                dx = (panDelta.x / density).toDouble(),
                                                dy = (panDelta.y / density).toDouble(),
                                                x = nx,
                                                y = ny,
                                            )
                                        }
                                        prevCentroid = centroid
                                        prevSpan = span
                                    }
                                    pressed.forEach { it.consume() }
                                } else if (!inTwoFinger) {
                                    val change = pressed[0]
                                    val pos = change.position
                                    val delta = pos - lastSinglePos
                                    val movedFromStart = (pos - startPos).getDistance()

                                    if (!isDragging && !isPanning) {
                                        if (movedFromStart > slop) {
                                            isPanning = true
                                        } else if (screen.canControl && now - startTime >= longPressMs) {
                                            isDragging = true
                                            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                            val (nx, ny) = toNorm(pos)
                                            hands.press(nx, ny)
                                        }
                                    }
                                    if (isDragging && delta != Offset.Zero) {
                                        val (nx, ny) = toNorm(pos)
                                        hands.drag(nx, ny)
                                        change.consume()
                                    } else if (isPanning && (framing.moved ?: framed).isZoomed && delta != Offset.Zero) {
                                        framing.moved = (framing.moved ?: framed).transform(
                                            zoomChange = 1f,
                                            panDeltaX = delta.x,
                                            panDeltaY = delta.y,
                                            focusX = pos.x,
                                            focusY = pos.y,
                                            containerW = containerW,
                                            containerH = containerH,
                                            videoW = screen.width,
                                            videoH = screen.height,
                                            room = roomPx,
                                        )
                                        change.consume()
                                    }
                                    lastSinglePos = pos
                                }
                            }
                        } finally {
                            // Never leave a mouse button held on the computer if the gesture is cancelled.
                            if (isDragging) {
                                val (nx, ny) = toNorm(lastSinglePos)
                                hands.release(nx, ny)
                            }
                        }
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            AndroidView(
                modifier = Modifier
                    .size(width = fitWidthDp, height = fitHeightDp)
                    .graphicsLayer(
                        scaleX = viewport.scale,
                        scaleY = viewport.scale,
                        translationX = viewport.panX,
                        translationY = viewport.panY,
                    ),
                factory = { ctx ->
                    TextureView(ctx).apply {
                        isOpaque = true
                        surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                            private var surface: Surface? = null
                            override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
                                val s = Surface(texture)
                                surface = s
                                decoder.drawOn(s)
                            }
                            override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) = Unit
                            override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit
                            override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
                                val held = surface
                                surface = null
                                decoder.leave {
                                    held?.release()
                                    texture.release()
                                }
                                return false
                            }
                        }
                    }
                },
            )
        }
    }
}

/**
 * Stateless Android `InputConnection` view (`TypedView` in `ComputerScreenSurface.swift`, B119):
 * forwards each software or hardware keystroke straight to the computer without keeping text in memory.
 */
@Composable
private fun ScreenInputBridge(
    isTyping: Boolean,
    onType: (String) -> Unit,
    onKey: (String) -> Unit,
) {
    AndroidView(
        modifier = Modifier.size(1.dp),
        factory = { ctx -> ScreenInputView(ctx, onType, onKey) },
        update = { inputView ->
            inputView.onType = onType
            inputView.onKey = onKey
            inputView.setTyping(isTyping)
        },
    )
}

private class ScreenInputView(
    context: Context,
    var onType: (String) -> Unit,
    var onKey: (String) -> Unit,
) : View(context) {
    private var wantsTyping = false

    init {
        isFocusable = true
        isFocusableInTouchMode = true
    }

    override fun onCheckIsTextEditor(): Boolean = true

    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection {
        outAttrs.inputType = InputType.TYPE_CLASS_TEXT or
            InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or
            InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
        outAttrs.imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI or
            EditorInfo.IME_FLAG_NO_FULLSCREEN or
            EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING or
            EditorInfo.IME_ACTION_NONE
        return object : BaseInputConnection(this, false) {
            override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean {
                val words = text?.toString().orEmpty()
                if (words.isNotEmpty()) onType(words)
                return true
            }

            override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean {
                if (beforeLength > 0) repeat(beforeLength.coerceAtMost(ComputerScreenView.MOST_INPUTS)) { onKey("delete") }
                return true
            }

            override fun sendKeyEvent(event: KeyEvent): Boolean {
                if (event.action == KeyEvent.ACTION_DOWN) {
                    val named = namedKeyOf(event.keyCode)
                    if (named != null) {
                        onKey(named)
                        return true
                    }
                    val unicode = event.unicodeChar
                    if (unicode != 0) {
                        onType(unicode.toChar().toString())
                        return true
                    }
                }
                return super.sendKeyEvent(event)
            }
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val named = namedKeyOf(keyCode)
        if (named != null) {
            onKey(named)
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    fun setTyping(typing: Boolean) {
        if (typing == wantsTyping) return
        wantsTyping = typing
        val imm = context.getSystemService(InputMethodManager::class.java) ?: return
        post {
            if (wantsTyping) {
                requestFocus()
                imm.showSoftInput(this, InputMethodManager.SHOW_IMPLICIT)
            } else {
                imm.hideSoftInputFromWindow(windowToken, 0)
                clearFocus()
            }
        }
    }

    private fun namedKeyOf(keyCode: Int): String? = when (keyCode) {
        KeyEvent.KEYCODE_DEL -> "delete"
        KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> "return"
        KeyEvent.KEYCODE_TAB -> "tab"
        KeyEvent.KEYCODE_ESCAPE -> "escape"
        KeyEvent.KEYCODE_DPAD_LEFT -> "left"
        KeyEvent.KEYCODE_DPAD_RIGHT -> "right"
        KeyEvent.KEYCODE_DPAD_UP -> "up"
        KeyEvent.KEYCODE_DPAD_DOWN -> "down"
        else -> null
    }
}

@Composable
private fun ComputerScreenBottomBar(
    view: ComputerScreenView,
    hands: ComputerScreenHands,
    screen: ComputerScreen.Screen,
    onPasteFromPhone: () -> Unit,
    onCopyFromComputer: () -> Unit,
    card: ComputerScreenCard?,
    onRefocus: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val config = LocalConfiguration.current

    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!screen.canControl) {
            Row(
                Modifier
                    .align(Alignment.CenterHorizontally)
                    .widthIn(max = 520.dp)
                    .overScreen(RoundedCornerShape(Brand.panel))
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(
                    "To tap and type here, open System Settings on your computer, then Privacy & Security, then Accessibility, and turn on Life.",
                    Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
                    style = small(brand.ink),
                )
                Pill("Try again", primary = false, onClick = view::open)
            }
        }
        if (view.isOutOfReach) {
            BasicText(
                "What’s in front runs as administrator. Windows lets it be used only at the computer itself.",
                Modifier
                    .align(Alignment.CenterHorizontally)
                    .widthIn(max = 520.dp)
                    .overScreen(RoundedCornerShape(Brand.panel))
                    .padding(horizontal = 14.dp, vertical = 10.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite },
                style = small(brand.ink),
            )
        }

        if (onRefocus != null) {
            Pill("Refocus", primary = false, Modifier.align(Alignment.CenterHorizontally).overScreen(), onClick = onRefocus)
        }
        // A card's Done keeps its place while he types: the keys stand over it.
        if (card != null && hands.isTyping) {
            ModifierKeyStrip(isWindows = screen.isWindows, hands = hands, onPasteFromPhone = onPasteFromPhone)
        }

        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (card != null) {
                Unit
            } else if (hands.isTyping) {
                ModifierKeyStrip(
                    isWindows = screen.isWindows,
                    hands = hands,
                    onPasteFromPhone = onPasteFromPhone,
                    modifier = Modifier.weight(1f),
                )
            } else {
                Spacer(Modifier.weight(1f))
            }

            if (screen.displays.size > 1 || screen.supportsPhoneScreen) {
                DisplayAndPhoneScreenMenu(
                    screen = screen,
                    onPickDisplay = view::showDisplay,
                    onPickPhoneScreen = {
                        view.showPhoneScreen(
                            width = config.screenWidthDp.toDouble(),
                            height = config.screenHeightDp.toDouble(),
                        )
                    },
                )
            }

            ClipboardMenu(
                preview = view.clipboardPreview,
                onPasteToComputer = onPasteFromPhone,
                onCopyFromComputer = onCopyFromComputer,
            )

            if (screen.canControl) {
                Pill(
                    text = if (!hands.isTyping) "Type" else if (card != null) "Hide" else "Done",
                    primary = false,
                    modifier = Modifier.overScreen(),
                ) { hands.isTyping = !hands.isTyping }
            }

            if (card != null && !isLargeText) {
                Spacer(Modifier.weight(1f))
                ComputerScreenDone(card)
            }
        }
        if (card != null && isLargeText) ComputerScreenDone(card, Modifier.fillMaxWidth())
    }
}

private data class ModifierKey(val modifier: ComputerScreen.Modifier, val mark: String, val label: String)
private data class NamedKey(val id: String, val mark: String, val label: String)

private val MAC_MODIFIERS = listOf(
    ModifierKey(ComputerScreen.Modifier.Command, "⌘", "Command"),
    ModifierKey(ComputerScreen.Modifier.Option, "⌥", "Option"),
    ModifierKey(ComputerScreen.Modifier.Control, "⌃", "Control"),
    ModifierKey(ComputerScreen.Modifier.Shift, "⇧", "Shift"),
)

private val WINDOWS_MODIFIERS = listOf(
    ModifierKey(ComputerScreen.Modifier.Control, "Ctrl", "Control"),
    ModifierKey(ComputerScreen.Modifier.Option, "Alt", "Alt"),
    ModifierKey(ComputerScreen.Modifier.Shift, "Shift", "Shift"),
    ModifierKey(ComputerScreen.Modifier.Command, "⊞", "Windows"),
)

private val NAMED_KEYS = listOf(
    NamedKey("escape", "esc", "Escape"),
    NamedKey("tab", "tab", "Tab"),
    NamedKey("left", "←", "Left"),
    NamedKey("down", "↓", "Down"),
    NamedKey("up", "↑", "Up"),
    NamedKey("right", "→", "Right"),
)

@Composable
private fun ModifierKeyStrip(
    isWindows: Boolean,
    hands: ComputerScreenHands,
    onPasteFromPhone: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    Row(
        modifier
            .overScreen(RoundedCornerShape(Brand.panel))
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 6.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        KeyChip(mark = "Paste", label = "Paste from phone", isHeld = false, onClick = onPasteFromPhone)
        val mods = if (isWindows) WINDOWS_MODIFIERS else MAC_MODIFIERS
        for (mod in mods) {
            val isHeld = mod.modifier in hands.modifiers
            KeyChip(mark = mod.mark, label = mod.label, isHeld = isHeld) { hands.toggle(mod.modifier) }
        }
        for (key in NAMED_KEYS) {
            KeyChip(mark = key.mark, label = key.label, isHeld = false) { hands.pressKey(key.id) }
        }
    }
}

@Composable
private fun KeyChip(
    mark: String,
    label: String,
    isHeld: Boolean,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Box(
        Modifier
            .heightIn(min = 44.dp)
            .widthIn(min = 36.dp)
            .clip(RoundedCornerShape(Brand.control))
            .background(if (isHeld) brand.ink else Color.Transparent)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics {
                contentDescription = label
                selected = isHeld
            }
            .padding(horizontal = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(mark, style = body(if (isHeld) brand.page else brand.ink))
    }
}

@Composable
private fun DisplayAndPhoneScreenMenu(
    screen: ComputerScreen.Screen,
    onPickDisplay: (Long) -> Unit,
    onPickPhoneScreen: () -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        ScreenIconButton(
            icon = if (screen.isPhoneScreen) R.drawable.ic_phone else R.drawable.ic_full,
            label = if (screen.isPhoneScreen) "Phone screen" else "Display",
        ) { expanded = true }

        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            for (display in screen.displays) {
                val isSelected = !screen.isPhoneScreen && display.id == screen.display
                DropdownMenuItem(
                    text = { Text(if (isSelected) "✓ ${display.name}" else display.name) },
                    onClick = {
                        expanded = false
                        onPickDisplay(display.id)
                    },
                )
            }
            if (screen.supportsPhoneScreen) {
                if (screen.displays.isNotEmpty()) HorizontalDivider()
                DropdownMenuItem(
                    text = {
                        Column {
                            Text(if (screen.isPhoneScreen) "✓ Phone screen" else "Phone screen")
                            Text(
                                "Fits your phone, closes when you leave",
                                style = small(Brand.current.muted),
                            )
                        }
                    },
                    onClick = {
                        expanded = false
                        onPickPhoneScreen()
                    },
                )
            }
        }
    }
}

internal fun clipboardMenuHeader(preview: ComputerScreen.ClipboardPreview?): String = when (preview?.kind) {
    ComputerScreen.ClipboardKind.Text ->
        preview.preview?.takeIf { it.isNotEmpty() }?.let { "On computer: $it" } ?: "Computer clipboard is empty"
    ComputerScreen.ClipboardKind.Image -> "On computer: image"
    ComputerScreen.ClipboardKind.TooLarge -> "On computer: text over 64 KB"
    ComputerScreen.ClipboardKind.Empty -> "Computer clipboard is empty"
    null -> "Computer clipboard"
}

@Composable
private fun ClipboardMenu(
    preview: ComputerScreen.ClipboardPreview?,
    onPasteToComputer: () -> Unit,
    onCopyFromComputer: () -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val brand = Brand.current
    Box {
        ScreenIconButton(icon = R.drawable.ic_copy, label = "Clipboard") { expanded = true }

        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            BasicText(
                clipboardMenuHeader(preview),
                Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                style = small(brand.muted),
            )
            HorizontalDivider()
            DropdownMenuItem(
                text = {
                    Column {
                        Text("Paste to computer")
                        Text("Sends your phone clipboard", style = small(brand.muted))
                    }
                },
                onClick = {
                    expanded = false
                    onPasteToComputer()
                },
            )
            DropdownMenuItem(
                text = {
                    Column {
                        Text("Copy from computer")
                        Text("Puts it on this phone", style = small(brand.muted))
                    }
                },
                onClick = {
                    expanded = false
                    onCopyFromComputer()
                },
            )
        }
    }
}

@Composable
private fun ScreenIconButton(
    icon: Int,
    label: String,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Box(
        Modifier
            .size(44.dp)
            .overScreen(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(icon),
            contentDescription = null,
            modifier = Modifier.size(18.dp),
            tint = brand.ink,
        )
    }
}

/** Pure copy table for every `ComputerScreenView.Phase` (ported from `ComputerScreenNotice.swift`, B127). */
internal object ComputerScreenNotice {
    data class Words(val title: String, val line: String? = null)

    fun words(phase: ComputerScreenView.Phase): Words = when (phase) {
        ComputerScreenView.Phase.Connecting, ComputerScreenView.Phase.Live -> Words("")
        is ComputerScreenView.Phase.Lost -> Words("Your computer’s screen is gone", phase.why)
        is ComputerScreenView.Phase.Ended -> when (phase.why) {
            ComputerScreen.Ending.Another ->
                Words("Open on another phone", "Your computer shows its screen on one phone at a time.")
            ComputerScreen.Ending.Closed, ComputerScreen.Ending.Expired ->
                Words("Closed while you were away")
            ComputerScreen.Ending.Failed ->
                Words("Your computer couldn’t show its screen")
            ComputerScreen.Ending.Locked ->
                Words("Your computer is locked", "Unlock it at the computer to see its screen.")
            ComputerScreen.Ending.NoDisplay ->
                Words("Your computer has no display on", "Open its lid or connect a display.")
            ComputerScreen.Ending.Off ->
                Words("See my computer is off", "Turn it on to see its screen and use it from here.")
            ComputerScreen.Ending.Permission ->
                Words(
                    "Let Life see your computer’s screen",
                    "On your computer, open System Settings, then Privacy & Security, then Screen & System Audio Recording, and turn on Life.",
                )
            ComputerScreen.Ending.Revoked ->
                Words("This phone is no longer paired", "Pair it again from your computer.")
            ComputerScreen.Ending.Stopped ->
                Words("Stopped on your computer")
            ComputerScreen.Ending.Unsupported ->
                Words(
                    "This computer can’t show its screen",
                    "A Windows computer needs graphics that can make HEVC video. Try its newest graphics driver.",
                )
        }
    }
}

@Composable
private fun ComputerScreenNoticeView(
    app: App,
    phase: ComputerScreenView.Phase,
    onOpen: () -> Unit,
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    var isTurningOn by remember { mutableStateOf(false) }
    var isUnlocking by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(phase) {
        failure = null
        if ((phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Off) ||
                phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Permission) ||
                phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Locked)) &&
            app.store.settingsModel.view == null
        ) {
            app.store.settingsModel.refresh()
        }
    }

    val canUnlock = phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Locked) &&
        app.store.unlockStore.state(app.store.settingsModel.view) is UnlockState.Ready

    Box(
        Modifier
            .fillMaxSize()
            .background(brand.page)
            .safeDrawingPadding()
            .padding(horizontal = 24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier.widthIn(max = 360.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (phase == ComputerScreenView.Phase.Connecting) {
                CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = brand.muted)
                BasicText("Getting your computer ready…", style = body(brand.muted))
            } else {
                val words = ComputerScreenNotice.words(phase)
                val subtitle = failure
                    ?: if (canUnlock) app.store.unlockStore.phase.caption ?: "Unlock it to see its screen."
                    else words.line
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    BasicText(words.title, style = heading(brand.ink).copy(textAlign = TextAlign.Center))
                    subtitle?.let { line ->
                        BasicText(line, style = body(brand.muted).copy(textAlign = TextAlign.Center))
                    }
                }
                when {
                    phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Off) -> {
                        Pill(if (isTurningOn) "Turning on…" else "Turn it on", primary = true) {
                            if (isTurningOn) return@Pill
                            val model = app.store.settingsModel
                            val setting = model.view?.setting(SettingsMap.SCREEN_ON_PHONE)
                            if (setting == null) {
                                failure = "Open Settings → Computer on your computer to turn it on."
                                return@Pill
                            }
                            isTurningOn = true
                            failure = null
                            scope.launch {
                                when (val save = model.sent(setting, JsonPrimitive(true), confirmed = true)) {
                                    SettingSave.Saved -> onOpen()
                                    SettingSave.Passed -> failure = "Open Settings → Computer on your computer to turn it on."
                                    is SettingSave.Refused -> failure = save.why
                                    is SettingSave.Unknown -> failure = save.why
                                }
                                isTurningOn = false
                            }
                        }
                    }
                    canUnlock -> {
                        Pill(if (isUnlocking) "Unlocking…" else "Unlock", primary = true) {
                            if (isUnlocking) return@Pill
                            isUnlocking = true
                            failure = null
                            scope.launch {
                                try {
                                    when (val outcome = app.unlockHost()) {
                                        is HostUnlock.Outcome.Unlocked -> onOpen()
                                        HostUnlock.Outcome.Cancelled -> Unit
                                        is HostUnlock.Outcome.Failed -> failure = outcome.why
                                    }
                                } finally {
                                    isUnlocking = false
                                }
                            }
                        }
                    }
                    phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Unsupported) -> Unit
                    else -> {
                        val step = if (phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Permission)) {
                            app.store.settingsModel.view?.macStep("computer_screen")
                        } else null
                        if (step != null) {
                            OnComputer(app, step.id, "Set up on your computer", isPrimary = true)
                        }
                        Pill("Try again", primary = step == null, onClick = onOpen)
                    }
                }
            }
        }
    }
}
