package com.ericedouard.life.toasts

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

/** Floating toast overlay under the top bar (or above the foot when `atBottom`), newest first: never pushes page content down,
 * and a touch beside a toast reaches the page. `saidOnPage`: the subject the page in front says itself; what stands about it waits, undrawn, for another page. */
@Composable
fun ToastHost(
    toasts: Toasts,
    modifier: Modifier = Modifier,
    saidOnPage: String? = null,
    atBottom: Boolean = false,
    standingNotice: @Composable () -> Unit = {},
) {
    val reducedMotion = isReducedMotion
    val slidePx = with(LocalDensity.current) { TOAST_TRAVEL.roundToPx() }
    val travel = if (atBottom) slidePx else -slidePx
    val origin = TransformOrigin(0.5f, if (atBottom) 1f else 0f)
    val active = toasts.stack.drawn.filterNot { it.millis == null && it.subject == saidOnPage }
    val states = remember { mutableStateMapOf<Int, MutableTransitionState<Boolean>>() }
    var entries by remember { mutableStateOf<List<ToastStack.Entry<Toast>>>(emptyList()) }

    LaunchedEffect(active) {
        val activeIds = active.mapTo(HashSet()) { it.id }
        val updated = entries.map { old -> active.firstOrNull { it.id == old.id } ?: old }
        val added = active.filter { a -> updated.none { it.id == a.id } }
        entries = added + updated
        for (entry in active) {
            states.getOrPut(entry.id) { MutableTransitionState(false) }.targetState = true
        }
        for (entry in entries) {
            if (entry.id !in activeIds) states[entry.id]?.targetState = false
        }
    }

    val anyDeparting = entries.any { entry -> states[entry.id]?.let { !it.targetState } == true }
    LaunchedEffect(entries, anyDeparting) {
        if (!anyDeparting) return@LaunchedEffect
        val finished = snapshotFlow {
            entries.filter { entry -> states[entry.id]?.let { !it.targetState && it.isIdle } == true }.map { it.id }
        }.first { it.isNotEmpty() }
        entries = entries.filterNot { it.id in finished }
        finished.forEach(states::remove)
    }

    val enter = if (reducedMotion) {
        fadeIn(Motion.Standard)
    } else {
        slideInVertically(Motion.toastSpec<IntOffset>()) { travel } +
            scaleIn(Motion.Toast, initialScale = TOAST_SCALE, transformOrigin = origin) +
            fadeIn(Motion.Toast)
    }
    val exit = if (reducedMotion) {
        fadeOut(Motion.Standard)
    } else {
        slideOutVertically(Motion.toastSpec<IntOffset>()) { travel } +
            scaleOut(Motion.Toast, targetScale = TOAST_SCALE, transformOrigin = origin) +
            fadeOut(Motion.Toast)
    }

    Column(
        modifier.padding(horizontal = 16.dp), horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        entries.forEach { entry ->
            key(entry.id) {
                val visibleState = states[entry.id]
                if (visibleState != null) {
                    AnimatedVisibility(visibleState = visibleState, enter = enter, exit = exit) {
                        Box(Modifier.onSizeChanged {
                            if (entry.millis == null) toasts.drawn(entry.subject, it.height)
                        }.padding(bottom = 8.dp)) { ToastView(entry, toasts, reducedMotion) }
                    }
                }
            }
        }
        standingNotice()
    }
}

/** Pure swipe-exit rule matching Swift `ToastSwipe` (`#5384`): upward clears transient toasts together; sideways clears one. */
internal object ToastSwipe {
    enum class Exit { UP, SIDEWAYS }

    fun exit(dx: Float, dy: Float, threshold: Float, isTransient: Boolean): Exit? = when {
        abs(dx) > abs(dy) -> if (abs(dx) > threshold) Exit.SIDEWAYS else null
        isTransient && dy < -threshold -> Exit.UP
        else -> null
    }
}

internal fun Modifier.toastSurface(brand: Brand): Modifier =
    widthIn(max = 560.dp).clip(RoundedCornerShape(Brand.panel)).background(brand.page)

/** One toast: a tap opens its second line; a swipe up clears temporary toasts together, sideways puts one away; news goes by
 * itself, its time stopped while he holds it or reads its second line, and longer when his accessibility settings ask for more. */
@Composable
private fun ToastView(entry: ToastStack.Entry<Toast>, toasts: Toasts, reducedMotion: Boolean) {
    val brand = Brand.inverse
    val toast = entry.content
    val haptics = LocalHapticFeedback.current
    val accessibility = LocalAccessibilityManager.current
    val scope = rememberCoroutineScope()
    val offset = remember { Animatable(Offset.Zero, Offset.VectorConverter) }
    var isHeld by remember { mutableStateOf(false) }
    var isOpen by remember(toast.title) { mutableStateOf(false) }

    LaunchedEffect(toast.title) {
        haptics.performHapticFeedback(if (toast.tone == Toast.Tone.Done) HapticFeedbackType.Confirm else HapticFeedbackType.ContextClick)
    }
    LaunchedEffect(entry.posting, isHeld, isOpen) {
        val millis = entry.millis ?: return@LaunchedEffect
        if (isHeld || isOpen) return@LaunchedEffect
        val action = toast.action != null || toast.more != null
        delay(accessibility?.calculateRecommendedTimeoutMillis(millis, containsText = true, containsControls = action) ?: millis)
        toasts.expire(entry.posting)
    }
    Column(
        Modifier
            .offset { IntOffset(offset.value.x.roundToInt(), offset.value.y.roundToInt()) }
            .pointerInput(entry.subject, entry.posting, entry.isTransient) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    isHeld = true
                    var moved = Offset.Zero
                    do {
                        val event = awaitPointerEvent()
                        event.changes.forEach { change ->
                            moved += change.positionChange()
                            // Past a small move it is a swipe: the tap under it is off.
                            if (moved.getDistance() > viewConfiguration.touchSlop) change.consume()
                        }
                        // It follows the finger, but down it does not go.
                        scope.launch { offset.snapTo(moved.copy(y = moved.y.coerceAtMost(0f))) }
                    } while (event.changes.any { it.pressed })
                    isHeld = false
                    when (ToastSwipe.exit(moved.x, moved.y, SWIPE.toPx(), entry.isTransient)) {
                        ToastSwipe.Exit.UP -> toasts.dismissAllTransient()
                        ToastSwipe.Exit.SIDEWAYS -> {
                            toast.onDismiss?.invoke()
                            toasts.dismiss(entry.subject)
                        }
                        null -> scope.launch { offset.animateTo(Offset.Zero, Motion.finiteSpec(Motion.toastSpec<Offset>(), reducedMotion)) }
                    }
                }
            }
            .semantics {
                liveRegion = LiveRegionMode.Polite
                customActions = buildList {
                    add(CustomAccessibilityAction("Dismiss") {
                        toast.onDismiss?.invoke()
                        toasts.dismiss(entry.subject)
                        true
                    })
                    if (entry.isTransient && toasts.stack.transientCount > 1) {
                        add(CustomAccessibilityAction("Dismiss all temporary") { toasts.dismissAllTransient(); true })
                    }
                }
            }
            .toastSurface(brand)
            .animateContentSize(Motion.finiteSpec(Motion.toastSpec<IntSize>(), reducedMotion))
            .then(if (toast.more != null) Modifier.clickable { isOpen = !isOpen } else Modifier)
            .heightIn(min = 48.dp)
            .padding(horizontal = 18.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
    ) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
            val tone = when (toast.tone) {
                Toast.Tone.Quiet -> null
                Toast.Tone.Done -> brand.ok
                Toast.Tone.Problem -> brand.flag
            }
            tone?.let { Box(Modifier.size(8.dp).background(it, CircleShape)) }
            BasicText(toast.title, style = heading(brand.ink))
            toast.detail?.let { BasicText(it, style = small(brand.muted)) }
            toast.action?.let { action ->
                BasicText(
                    action.label,
                    Modifier.clickable {
                        toasts.dismiss(entry.subject)
                        action.run()
                    }.padding(horizontal = 8.dp, vertical = 4.dp),
                    style = heading(brand.ai),
                )
            }
        }
        if (isOpen) toast.more?.let { BasicText(it, style = small(brand.muted)) }
    }
}

/** How far a toast is dragged to go. */
private val SWIPE = 48.dp
private val TOAST_TRAVEL = 16.dp
private const val TOAST_SCALE = 0.94f
