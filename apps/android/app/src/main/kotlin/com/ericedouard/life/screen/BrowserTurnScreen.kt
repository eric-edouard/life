package com.ericedouard.life.screen

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.lifecycleScope
import com.ericedouard.life.R
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.browserCheckoutUrl
import com.ericedouard.life.answers.browserPageDone
import com.ericedouard.life.answers.hasInAppCheckout
import com.ericedouard.life.browserturn.BrowserTurnAnswer
import com.ericedouard.life.browserturn.BrowserTurnCardWrite
import com.ericedouard.life.browserturn.BrowserTurnFlow
import com.ericedouard.life.browserturn.BrowserTurnLooks
import com.ericedouard.life.browserturn.BrowserTurnView
import com.ericedouard.life.browserturn.browserTurn
import com.ericedouard.life.browserturn.browserTurnViewport
import com.ericedouard.life.browserturn.fillBrowserTurnCard
import com.ericedouard.life.browserturn.streamBrowserTurn
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.shell.Page
import com.ericedouard.life.signin.OutOfRecents
import com.ericedouard.life.signin.SavedLogins
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietChip
import com.ericedouard.life.ui.SecureWindow
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The page handed over on a card (`kind: "browser", mode: "page"`): a checkout, his bank's check. */
data class BrowserTurnLaunch(
    val card: RequestForOwner,
    val site: String,
    val startInApp: Boolean = false,
) {
    /** The page's own address, when his own browser can open it. */
    val checkoutUrl: String? get() = card.browserCheckoutUrl

    /** Whether this page can open in Life's clean in-app checkout (`inAppCheckout: true` without `checkoutUrl`). */
    val inAppCheckout: Boolean get() = card.hasInAppCheckout

    /** His answer over the page, given as every answer over his computer's screen is. */
    internal val answer: ComputerScreenLaunch
        get() {
            val done = card.browserPageDone
            return ComputerScreenLaunch(
                card.ref, card.cardVersion, card.title,
                doneOptionId = done?.id,
                doneLabel = done?.label?.let(::markedAs) ?: "Done",
                doneButtonLabel = done?.label ?: "Done",
                doneWhy = "The browser is closed.",
            )
        }
}

/** What his answer did, in its own words and never as a fact about the site: "I paid" reads "Marked as paid". */
internal fun markedAs(label: String): String {
    val words = label.trim().split(" ").filter { it.isNotEmpty() }.dropWhile { it == "I" }
    val first = words.firstOrNull() ?: return "Done"
    return (listOf("Marked as", first.lowercase()) + words.drop(1)).joinToString(" ")
}

/** What the page needs of the app, so it never imports root `App`. */
internal class BrowserTurnHost(
    val card: ComputerScreenCardHost,
    /** The Life the page was opened for; throws once another is paired. */
    val life: () -> LifeAPI,
    val savedLogins: SavedLogins,
    val scope: CoroutineScope,
)

/**
 * A page of Life's browser he finishes himself (`BrowserTurnPage.swift`), even while his computer is locked. The page
 * stands between two bars, never under them. Leaving, by Close, Back or with the app, keeps the browser open: only his
 * answer closes it.
 */
@Composable
internal fun BrowserTurnScreen(launch: BrowserTurnLaunch, host: BrowserTurnHost, page: Page) {
    val brand = Brand.current
    val activity = LocalActivity.current
    val scope = rememberCoroutineScope()
    val ref = launch.card.ref
    val cardVersion = launch.card.cardVersion
    val looks = remember(host) {
        BrowserTurnLooks(host.scope) { action, viewport -> host.life().browserTurn(ref, cardVersion, action, viewport) }
    }
    val cardFill = remember(host) {
        BrowserTurnCardFill { parts, isTapped ->
            try {
                val filled = host.life().fillBrowserTurnCard(BrowserTurnCardWrite(ref, cardVersion, parts, isTapped.takeIf { it }))
                BrowserTurnCardFillOutcome.Filled(filled)
            } catch (e: LifeError) {
                BrowserTurnCardFillOutcome.Failed(e.reason)
            } finally {
                looks.lookNow()
            }
        }
    }
    val card = rememberComputerScreenCard(host.card, launch.answer, isFollowed = false)
    val say: (String) -> Unit = { host.card.toasts.post(Toast(it), about = "browserCardFill", millis = 4_000L) }

    // His payment page reaches no screenshot, recording or recent app; his bank's app still finds its way back here.
    OutOfRecents()
    DisposableEffect(activity) {
        val releaseWindow = SecureWindow.hold(activity?.window)
        onDispose { releaseWindow() }
    }
    LifecycleStartEffect(cardFill) { onStopOrDispose { cardFill.letGo() } }

    val finish = card.finish
    val isFollowing = finish == null && !card.isRunning && looks.viewport != null
    LifecycleStartEffect(looks, isFollowing) {
        val following = if (isFollowing) lifecycleScope.launch { looks.follow() } else null
        onStopOrDispose { following?.cancel() }
    }
    // Closed with the page or the app, and opened again with it: the browser on his computer stays as it is.
    LifecycleStartEffect(looks, isFollowing, looks.viewport) {
        val viewport = looks.viewport
        val streaming = if (!isFollowing) null else lifecycleScope.launch {
            looks.stream { hear -> host.life().streamBrowserTurn(ref, cardVersion, viewport, hear) }
        }
        onStopOrDispose { streaming?.cancel() }
    }

    Box(Modifier.fillMaxSize().background(brand.page), contentAlignment = Alignment.Center) {
        val ended = looks.flow.ended
        when {
            finish != null -> ComputerScreenFinishView(finish) { card.moveOn(page, finish) }
            ended != null && !card.isRunning -> BrowserTurnOver(ended) { host.card.pages.back() }
            else -> BrowserTurnOpen(launch, host, looks, cardFill, card, scope, say)
        }
    }
}

/** The browser closed before he answered: what Life knows, and never whether he paid. */
@Composable
internal fun BrowserTurnOver(ended: BrowserTurnAnswer.Outcome, onBack: () -> Unit) {
    val brand = Brand.current
    Column(
        Modifier.widthIn(max = WIDEST).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        BasicText(
            if (ended == BrowserTurnAnswer.Outcome.TimedOut) "Checkout timed out" else "Checkout closed",
            Modifier.semantics { heading() },
            style = heading(brand.ink).copy(textAlign = TextAlign.Center),
        )
        BasicText(
            "If you pressed Pay, check your bank before trying again.",
            style = body(brand.muted).copy(textAlign = TextAlign.Center),
        )
        Pill("Back to card", primary = true, Modifier.padding(top = 16.dp), onClick = onBack)
    }
}

@Composable
private fun BrowserTurnOpen(
    launch: BrowserTurnLaunch,
    host: BrowserTurnHost,
    looks: BrowserTurnLooks,
    cardFill: BrowserTurnCardFill,
    card: ComputerScreenCard,
    scope: CoroutineScope,
    say: (String) -> Unit,
) {
    val density = LocalDensity.current
    val flow = looks.flow
    val view = flow.view.takeIf { looks.isOpen }
    val isPopup = view?.isPopup == true
    val field = flow.field.takeIf { !card.isRunning }
    val keyboardPx = WindowInsets.ime.getBottom(density)
    var pagePx by remember { mutableIntStateOf(0) }
    var zoneBottomPx by remember { mutableIntStateOf(0) }
    var zonePx by remember { mutableIntStateOf(0) }
    var overKeysPx by remember { mutableIntStateOf(0) }
    var noticesPx by remember { mutableIntStateOf(0) }

    // Back puts the keyboard away first, by itself or through the keyboard's own; then it leaves, never the site's Back.
    BackHandler(enabled = field != null) { looks.act(BrowserTurnFlow::putInputAway) }
    val isKeyboardUp = keyboardPx > 0
    var wasKeyboardUp by remember { mutableStateOf(false) }
    LaunchedEffect(isKeyboardUp) {
        if (wasKeyboardUp && !isKeyboardUp && field != null) looks.act(BrowserTurnFlow::putInputAway)
        wasKeyboardUp = isKeyboardUp
    }

    ScreenInputBridge(
        isTyping = field != null,
        onType = { words -> looks.act { if (words == "\n") it.key("Enter") else it.text(words) } },
        onKey = { name -> looks.act { it.key(name) } },
        inputType = browserInputTypeOf(field?.inputType),
        keyNameOf = ::browserKeyOf,
    )
    Box(Modifier.fillMaxSize().onSizeChanged { pagePx = it.height }, contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = WIDEST).fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
            BrowserTurnTop(view, onBack = { looks.act(BrowserTurnFlow::back) }, onClose = { host.card.pages.back() })
            val coveredPx = if (keyboardPx == 0) 0 else (keyboardPx + overKeysPx - (pagePx - zoneBottomPx)).coerceAtLeast(0)
            val scale = if (view == null || zonePx == 0) 1.0 else zonePx / view.height.coerceAtLeast(1.0)
            val slide by animateFloatAsState(
                (flow.slide((coveredPx + noticesPx) / scale) * scale).toFloat(),
                if (isReducedMotion) snap() else spring(stiffness = SLIDE_STIFFNESS),
                label = "browserTurnSlide",
            )
            // Only the space between the bars is the page's: the keyboard covers it and never changes its size, or the
            // site would lay itself out again under his fingers.
            Box(
                Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .onSizeChanged {
                        zonePx = it.height
                        with(density) { looks.fits(browserTurnViewport(it.width.toDp().value, it.height.toDp().value)) }
                    }
                    .onGloballyPositioned { zoneBottomPx = it.boundsInRoot().bottom.toInt() }
                    .clipToBounds(),
                contentAlignment = Alignment.Center,
            ) {
                if (view != null) {
                    BrowserTurnPicture(view, looks.frame, { slide }, isOn = !flow.isLost && !card.isRunning, looks::act, Modifier.fillMaxSize())
                }
                BrowserTurnVeil(looks)
                // Over the foot of the page, above the keyboard; neither takes room from the page.
                Column(
                    Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = with(density) { coveredPx.toDp() })
                        .onSizeChanged { noticesPx = if (cardFill.byHand.isEmpty()) 0 else it.height }
                        .padding(horizontal = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    if (!isPopup) BrowserTurnCardParts(cardFill, scope, say, Modifier.padding(bottom = 8.dp))
                    (card.problem?.words ?: flow.notLanded)?.let { BrowserTurnRefusal(it) }
                }
            }
            BrowserTurnControls(
                isOpen = view != null,
                isStacked = isLargeText,
                fill = { modifier ->
                    if (isPopup) {
                        Pill("Close window", primary = false, modifier) { looks.act(BrowserTurnFlow::closeTab) }
                    } else {
                        BrowserTurnFillCard(
                            cardFill, host.savedLogins, scope,
                            isReady = view?.canFillCard == true && !flow.isLost && !card.isRunning, say, modifier,
                        )
                    }
                },
                answer = { modifier ->
                    // Never ink: Life doesn't know that he paid. In the site's own window it is too early to say.
                    if (card.launch.doneOptionId != null) {
                        Pill(
                            card.launch.doneButtonLabel, primary = false,
                            if (isPopup) modifier.alpha(0f).clearAndSetSemantics { } else modifier,
                            enabled = !isPopup, isBusy = card.isRunning, onClick = card::done,
                        )
                    }
                },
            )
        }
        if (field != null && isKeyboardUp) {
            Row(
                Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = with(density) { keyboardPx.toDp() })
                    .onSizeChanged { overKeysPx = it.height }
                    .fillMaxWidth()
                    .background(Brand.current.page)
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                QuietChip("Next") { looks.act { it.key(BrowserTurnFlow.TAB) } }
                QuietChip("Hide") { looks.act(BrowserTurnFlow::putInputAway) }
            }
        }
    }
    if (!card.isRunning) {
        flow.list?.let { BrowserTurnList(it, looks::act) }
        val dialog = view?.dialog
        if (dialog != null) BrowserTurnDialogPanel(dialog, view.host ?: launch.site, looks::act)
    }
}

/** Equal halves, or one over the other with larger text. Their room is kept while the page opens, so nothing moves when
 * it does. */
@Composable
private fun BrowserTurnControls(
    isOpen: Boolean,
    isStacked: Boolean,
    fill: @Composable (Modifier) -> Unit,
    answer: @Composable (Modifier) -> Unit,
) {
    val seen by animateFloatAsState(if (isOpen) 1f else 0f, label = "browserTurnControls")
    val room = Modifier.alpha(seen).then(if (isOpen) Modifier else Modifier.clearAndSetSemantics { }).fillMaxWidth().padding(12.dp)
    if (isStacked) {
        Column(room, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            fill(Modifier.fillMaxWidth())
            answer(Modifier.fillMaxWidth())
        }
    } else {
        Row(room, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            fill(Modifier.weight(1f))
            answer(Modifier.weight(1f))
        }
    }
}

@Composable
private fun BrowserTurnTop(view: BrowserTurnView?, onBack: () -> Unit, onClose: () -> Unit) {
    val brand = Brand.current
    val site = view?.host.orEmpty()
    val isPopup = view?.isPopup == true
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(44.dp)) { if (view?.canGoBack == true) ScreenIconButton(R.drawable.ic_back, "Back", onBack) }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            // The page's real address, never the title it gives itself. A long one loses its start: its end says whose it is.
            if (site.isNotEmpty()) {
                Column(
                    Modifier
                        .heightIn(min = 44.dp)
                        .clip(RoundedCornerShape(22.dp))
                        .background(brand.card)
                        .clearAndSetSemantics { contentDescription = if (isPopup) "$site, new window" else site }
                        .padding(horizontal = 14.dp, vertical = 6.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (view?.isSecure == true) {
                            Icon(painterResource(R.drawable.ic_lock), contentDescription = null, Modifier.size(12.dp), tint = brand.muted)
                        }
                        // Compose cuts only a single line at its start, so what two lines can't hold goes here.
                        var hidden by remember(site, view?.width) { mutableIntStateOf(0) }
                        BasicText(
                            if (hidden == 0) site else "…" + site.drop(hidden),
                            style = body(brand.ink).copy(textAlign = TextAlign.Center),
                            maxLines = 2,
                            onTextLayout = {
                                if (it.hasVisualOverflow) {
                                    val left = it.layoutInput.text.length - it.getLineEnd(it.lineCount - 1)
                                    hidden = (hidden + left.coerceAtLeast(1)).coerceAtMost(site.length)
                                }
                            },
                        )
                    }
                    if (isPopup) BasicText("New window", style = small(brand.muted))
                }
            }
        }
        ScreenIconButton(R.drawable.ic_close, "Close", onClose)
    }
}

/** Over the last picture, which stays: out of reach, or still opening, or longer than usual. */
@Composable
private fun BrowserTurnVeil(looks: BrowserTurnLooks) {
    val brand = Brand.current
    when {
        looks.flow.isLost -> Column(
            Modifier.fillMaxSize().background(brand.page.copy(alpha = 0.85f)).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        ) {
            BasicText(
                "Can’t reach your computer",
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                style = body(brand.ink).copy(textAlign = TextAlign.Center),
            )
            Pill("Try again", primary = false, isBusy = looks.isTryingAgain, onClick = looks::tryAgain)
        }
        !looks.isOpen -> {
            // A page that comes at once shows no spinner.
            var isWaiting by remember { mutableStateOf(false) }
            LaunchedEffect(Unit) {
                delay(SPINNER_AFTER_MS)
                isWaiting = true
            }
            if (isWaiting) {
                Column(
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = brand.ink)
                    BasicText("Opening checkout", style = small(brand.muted))
                }
            }
        }
        looks.isSlow -> Box(Modifier.fillMaxSize().background(brand.page.copy(alpha = 0.35f)), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = brand.ink)
        }
    }
}

/** Why his answer was refused, word for word: the buttons are his again. Or what he did that never reached the page. */
@Composable
private fun BrowserTurnRefusal(why: String) {
    val brand = Brand.current
    BasicText(
        why,
        Modifier
            .padding(bottom = 8.dp)
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.card)
            .semantics { liveRegion = LiveRegionMode.Polite }
            .padding(horizontal = 16.dp, vertical = 12.dp),
        style = small(brand.ink).copy(textAlign = TextAlign.Center),
    )
}

/** A page made for a phone stays one on a wide screen. */
internal val WIDEST = 430.dp
private const val SPINNER_AFTER_MS = 300L
private const val SLIDE_STIFFNESS = 800f
