package com.ericedouard.life.browserturn

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.lifecycleScope
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

fun browserTurnCaption(site: String) = "Your taps go to $site, open in Life’s browser on your computer."

/** Its picture; null when it can't be read. */
internal fun BrowserTurnView.image(): ImageBitmap? = runCatching {
    pageImage(Base64.decode(picture, Base64.DEFAULT))
}.getOrNull()

internal fun pageImage(jpeg: ByteArray): ImageBitmap? = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size)?.asImageBitmap()

/** Pure UI state for an active browser turn so `browserturn` stays decoupled from feature stores. */
data class BrowserTurnSnapshot(
    val view: BrowserTurnView? = null,
    val actions: List<BrowserTurnAction> = emptyList(),
    val isChecking: Boolean = false,
    val isDone: Boolean = false,
    val isActive: Boolean = false,
    val said: String? = null,
    val cardVersion: String? = null,
    val notLanded: String? = null,
)

/** The step's line, whose place a tap that didn't land takes: both keep their room, so the picture never moves and nothing
 * covers it. One is gone before the other comes. */
@Composable
fun CaptchaHeading(notLanded: String?) {
    val brand = Brand.current
    val shown by animateFloatAsState(if (notLanded == null) -1f else 1f, tween(HEADING_MS), label = "captchaNotLanded")
    // Kept while it fades, and its room before the first.
    var last by remember { mutableStateOf("That drag didn’t land. Try again.") }
    LaunchedEffect(notLanded) { if (notLanded != null) last = notLanded }
    Box {
        BasicText(
            "Solve the CAPTCHA to continue",
            Modifier.graphicsLayer { alpha = (-shown).coerceAtLeast(0f) }.then(
                if (notLanded != null) Modifier.clearAndSetSemantics {} else Modifier.semantics { heading() },
            ),
            style = heading(brand.ink),
        )
        BasicText(
            notLanded ?: last,
            Modifier.graphicsLayer { alpha = shown.coerceAtLeast(0f) }.then(
                if (notLanded == null) Modifier.clearAndSetSemantics {} else Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            ),
            style = heading(brand.flag),
        )
    }
}

/** One shared inline browser-turn step on a card (`BrowserTurnStep.swift`): used by both sign-in CAPTCHAs and public
 * page CAPTCHAs. Supports taps and drags (slider CAPTCHAs) without layout shifts. */
@Composable
fun BrowserTurnStep(
    ref: String,
    site: String,
    snapshot: BrowserTurnSnapshot,
    onFollow: suspend () -> Unit,
    onPress: (Double, Double) -> Unit,
    onDrag: (Double, Double, Double, Double) -> Unit,
    under: @Composable () -> Unit = {},
) {
    val follow by rememberUpdatedState(onFollow)
    LifecycleStartEffect(ref) {
        val following = lifecycleScope.launch { follow() }
        onStopOrDispose { following.cancel() }
    }
    // Whole on his screen, above the field, as its picture lands or grows.
    val whole = remember { BringIntoViewRequester() }
    LaunchedEffect(snapshot.view?.height) { if (snapshot.view != null) whole.bringIntoView() }
    Column(Modifier.bringIntoViewRequester(whole), Arrangement.spacedBy(10.dp)) {
        BrowserTurnSurface(
            snapshot = snapshot,
            words = "CAPTCHA from $site",
            onPress = onPress,
            onDrag = onDrag,
        )
        under()
    }
}

/** A public page's browser turn on the card of the agent that reads it (`PageBrowserTurn` on iOS): solved, Life closes
 * the card and the agent goes on; ended, why, and another look for as long as the card is open. */
@Composable
fun PageBrowserTurn(
    ref: String,
    cardVersion: String,
    site: String,
    snapshot: BrowserTurnSnapshot?,
    onOpen: () -> Unit,
    onLeave: () -> Unit,
    onFollow: suspend () -> Unit,
    onPress: (Double, Double) -> Unit,
    onDrag: (Double, Double, Double, Double) -> Unit,
    refresh: () -> Unit,
) {
    val brand = Brand.current
    val spoken = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
    // The card as he sees it now: a changed one is looked at afresh.
    LaunchedEffect(ref, cardVersion) {
        if (snapshot?.cardVersion != cardVersion) onOpen()
    }
    DisposableEffect(ref) { onDispose { onLeave() } }
    val active = snapshot ?: return
    val isOver = active.isDone || !active.isActive
    LaunchedEffect(isOver) { if (isOver) refresh() }
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
        if (active.isDone) {
            BasicText("Done. Life is reading the site again.", spoken, style = body(brand.ink))
            return@Column
        }
        if (!isOver) CaptchaHeading(active.notLanded)
        active.said?.let { BasicText(it, spoken, style = small(brand.flag)) }
        if (isOver) {
            Pill("Try again", primary = false) { onOpen() }
        } else {
            BrowserTurnStep(ref, site, active, onFollow, onPress, onDrag)
        }
    }
}

/** Interactive picture surface (`BrowserTurnSurface.swift`), reserving its box until the first picture lands and
 * forwarding taps and drags in the picture's own points, each marked at once. Only the first picture is waited for: he
 * goes on tapping while his computer still answers. */
@Composable
private fun BrowserTurnSurface(
    snapshot: BrowserTurnSnapshot,
    words: String,
    onPress: (Double, Double) -> Unit,
    onDrag: (Double, Double, Double, Double) -> Unit,
) {
    val brand = Brand.current
    val view = snapshot.view
    val image = remember(view?.picture) {
        view?.image()
    }
    // The room a CAPTCHA's first box takes, until its picture is here.
    val width = view?.width ?: 304.0
    val height = view?.height ?: 78.0
    val isWaiting = image == null
    val pressed by rememberUpdatedState(onPress)
    val dragged by rememberUpdatedState(onDrag)
    var liveDrag by remember { mutableStateOf<Pair<Offset, Offset>?>(null) }
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    // A tap taken, seen past his finger as it lifts, however soon his computer answers.
    var lastTap by remember { mutableStateOf(Offset.Zero) }
    val pulse = remember { Animatable(1f) }
    Box(
        Modifier.widthIn(max = width.dp).fillMaxWidth().aspectRatio((width / height).toFloat())
            .clip(RoundedCornerShape(Brand.control)).background(brand.card)
            .semantics {
                contentDescription = words
                if (snapshot.isChecking) stateDescription = "Your computer is still answering"
            }
            .pointerInput(width, height, isWaiting) {
                if (isWaiting) return@pointerInput
                val dragThresholdPx = 8.dp.toPx()
                awaitEachGesture {
                    val down = awaitFirstDown()
                    val start = down.position
                    var last = start
                    var isDragging = false
                    val clampRoom: (Offset) -> Offset = { offset ->
                        Offset(
                            offset.x.coerceIn(0f, size.width.toFloat()),
                            offset.y.coerceIn(0f, size.height.toFloat()),
                        )
                    }
                    val maxX = (width - 0.01).coerceAtLeast(0.0)
                    val maxY = (height - 0.01).coerceAtLeast(0.0)
                    while (true) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        last = change.position
                        if (!isDragging && hypot((last.x - start.x).toDouble(), (last.y - start.y).toDouble()) >= dragThresholdPx) {
                            isDragging = true
                        }
                        if (isDragging) {
                            liveDrag = clampRoom(start) to clampRoom(last)
                            change.consume()
                        }
                        if (!change.pressed) break
                    }
                    liveDrag = null
                    haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                    val scaleToView = width / size.width
                    val clampX: (Float) -> Double = { (it * scaleToView).coerceIn(0.0, maxX) }
                    val clampY: (Float) -> Double = { (it * scaleToView).coerceIn(0.0, maxY) }
                    if (isDragging) {
                        dragged(
                            clampX(start.x),
                            clampY(start.y),
                            clampX(last.x),
                            clampY(last.y),
                        )
                    } else {
                        lastTap = clampRoom(last)
                        scope.launch {
                            pulse.snapTo(0f)
                            pulse.animateTo(1f, tween(PULSE_MS))
                        }
                        pressed(clampX(last.x), clampY(last.y))
                    }
                }
            }
            .drawWithContent {
                image?.let { drawImage(it, dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt())) }
                val scale = size.width / width
                snapshot.actions.forEach { action ->
                    when (action) {
                        is BrowserTurnAction.Press ->
                            drawCircle(
                                brand.ai.copy(alpha = 0.5f),
                                12.dp.toPx(),
                                Offset((action.x * scale).toFloat(), (action.y * scale).toFloat()),
                            )
                        is BrowserTurnAction.Drag ->
                            drawLine(
                                color = brand.ai.copy(alpha = 0.5f),
                                start = Offset((action.fromX * scale).toFloat(), (action.fromY * scale).toFloat()),
                                end = Offset((action.toX * scale).toFloat(), (action.toY * scale).toFloat()),
                                strokeWidth = 4.dp.toPx(),
                                cap = StrokeCap.Round,
                            )
                        else -> Unit
                    }
                }
                liveDrag?.let { (from, to) ->
                    drawLine(
                        color = brand.ai.copy(alpha = 0.5f),
                        start = from,
                        end = to,
                        strokeWidth = 4.dp.toPx(),
                        cap = StrokeCap.Round,
                    )
                }
                if (pulse.value < 1f) {
                    drawCircle(brand.ai.copy(alpha = 0.5f * (1f - pulse.value)), 12.dp.toPx() * (1f + pulse.value), lastTap)
                }
                drawContent()
            },
        contentAlignment = Alignment.Center,
    ) {
        if (isWaiting) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = brand.ink)
        AnimatedVisibility(snapshot.isChecking && !isWaiting, Modifier.align(Alignment.TopEnd), enter = fadeIn(), exit = fadeOut()) {
            CircularProgressIndicator(
                Modifier.padding(4.dp).background(brand.card, CircleShape).padding(6.dp).size(14.dp),
                strokeWidth = 2.dp, color = brand.ink,
            )
        }
    }
}

private const val PULSE_MS = 300
private const val HEADING_MS = 400
