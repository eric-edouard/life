package com.ericedouard.life.toasts

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.VectorConverter
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

/** Every toast, under the top bar: a standing one in the room the page leaves it (`ToastRoom`), news under it over the
 * page, newest first. A touch beside one reaches the page. */
@Composable
fun ToastHost(toasts: Toasts, modifier: Modifier = Modifier) {
    Column(
        modifier.padding(horizontal = 16.dp), horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        toasts.stack.drawn.forEach { entry ->
            key(entry.id) {
                Box(Modifier.onSizeChanged { toasts.drawn(entry.subject, it.height) }.padding(bottom = 8.dp)) { ToastView(entry, toasts) }
            }
        }
    }
}

/** The room a page leaves under its top bar for the toasts that stand. */
@Composable
fun ToastRoom(toasts: Toasts) {
    val height = with(LocalDensity.current) { toasts.room.toDp() }
    // Filled: the page scrolls behind it.
    Spacer(Modifier.fillMaxWidth().height(height).background(Brand.current.page))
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

/** One toast: a tap opens its second line; a swipe up clears temporary toasts together, sideways puts one away; news goes by
 * itself, its time stopped while he holds it or reads its second line, and longer when his accessibility settings ask for more. */
@Composable
private fun ToastView(entry: ToastStack.Entry<Toast>, toasts: Toasts) {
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
            .pointerInput(entry.subject, entry.isTransient) {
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
                        ToastSwipe.Exit.SIDEWAYS -> toasts.dismiss(entry.subject)
                        null -> scope.launch { offset.animateTo(Offset.Zero) }
                    }
                }
            }
            .semantics {
                liveRegion = LiveRegionMode.Polite
                customActions = buildList {
                    add(CustomAccessibilityAction("Dismiss") { toasts.dismiss(entry.subject); true })
                    if (entry.isTransient && toasts.stack.transientCount > 1) {
                        add(CustomAccessibilityAction("Dismiss all temporary") { toasts.dismissAllTransient(); true })
                    }
                }
            }
            .widthIn(max = 560.dp)
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.page)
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
