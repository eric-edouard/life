package com.ericedouard.life.screen

import android.text.InputType
import android.view.KeyEvent
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.ericedouard.life.browserturn.BrowserTurnFlow
import com.ericedouard.life.browserturn.BrowserTurnView
import com.ericedouard.life.browserturn.image
import com.ericedouard.life.browserturn.pageImage
import com.ericedouard.life.ui.Brand
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Where a page of [width] by [height] points is drawn whole in a box, and back from a point of the box to the page. */
internal class PageFit(private val width: Double, private val height: Double, boxWidth: Int, boxHeight: Int) {
    val scale = min(boxWidth / width.coerceAtLeast(1.0), boxHeight / height.coerceAtLeast(1.0)).coerceAtLeast(0.001)
    val left = (boxWidth - width * scale) / 2
    val top = (boxHeight - height * scale) / 2

    fun x(px: Float) = ((px - left) / scale).coerceIn(0.0, (width - 1).coerceAtLeast(0.0))
    fun y(px: Float) = ((px - top) / scale).coerceIn(0.0, (height - 1).coerceAtLeast(0.0))
}

private class Shown(val url: String?, val image: ImageBitmap, val view: BrowserTurnView)

/** The page on his computer under his fingers (`BrowserTurnPicture.swift`): a tap presses, one finger scrolls up and down
 * and drags sideways (a slider), a mouse drags either way. [slide] is how far the keyboard pushes it up. */
@Composable
internal fun BrowserTurnPicture(
    view: BrowserTurnView,
    /** The stream's newest picture of it; null: the view's own. */
    frame: ByteArray?,
    slide: () -> Float,
    isOn: Boolean,
    act: ((BrowserTurnFlow) -> BrowserTurnFlow) -> Unit,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    // The last picture stays until the next one is ready.
    val seen by rememberUpdatedState(view)
    val newest by rememberUpdatedState(frame)
    var shown by remember { mutableStateOf<Shown?>(null) }
    LaunchedEffect(Unit) {
        var drawn: Any? = null
        // One picture at a time, and a newer one overtakes any that wait.
        snapshotFlow { seen to newest }.conflate().collect { (page, jpeg) ->
            val source: Any? = jpeg ?: page.picture.ifEmpty { null }
            if (source == null || source == drawn) return@collect
            val image = withContext(Dispatchers.Default) { if (jpeg == null) page.image() else pageImage(jpeg) }
            if (image != null) {
                drawn = source
                shown = Shown(page.url, image, page)
            }
        }
    }
    val haptics = LocalHapticFeedback.current
    // Where he touched, at once: the page itself answers a look later.
    var mark by remember { mutableStateOf(Offset.Zero) }
    val markAlpha = remember { Animatable(0f) }
    Box(
        modifier
            .semantics { contentDescription = view.host.orEmpty() }
            .graphicsLayer { translationY = -slide() }
            .pointerInput(isOn) {
                if (!isOn) return@pointerInput
                fun marks(at: Offset) {
                    mark = at
                    scope.launch { markAlpha.snapTo(MARK_ALPHA) }
                }
                fun fadeMark() = scope.launch { markAlpha.animateTo(0f, tween(400, delayMillis = 150)) }
                awaitEachGesture {
                    val down = awaitFirstDown()
                    val fit = PageFit(seen.width, seen.height, size.width, size.height)
                    val speed = VelocityTracker().apply { addPosition(down.uptimeMillis, down.position) }
                    var last = down.position
                    // Null until he moved far enough to tell a tap from a drag or a scroll.
                    var isDrag: Boolean? = null
                    fun scroll(by: Offset) = act {
                        it.scroll(fit.x(last.x), fit.y(last.y), -by.x / fit.scale, -by.y / fit.scale)
                    }
                    // A touch the system took away is no tap: it presses nothing.
                    var isLifted = false
                    while (!isLifted) {
                        val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                        if (change.isConsumed) break
                        val from = change.position - down.position
                        if (isDrag == null && from.getDistance() >= viewConfiguration.touchSlop) {
                            isDrag = change.type == PointerType.Mouse || abs(from.x) > abs(from.y)
                        }
                        val by = change.position - last
                        last = change.position
                        speed.addPosition(change.uptimeMillis, change.position)
                        if (isDrag == true) marks(last)
                        if (isDrag == false && by != Offset.Zero) scroll(by)
                        if (isDrag != null) change.consume()
                        isLifted = !change.pressed
                    }
                    if (isLifted) when (isDrag) {
                        null -> {
                            marks(last)
                            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                            act { it.press(fit.x(last.x), fit.y(last.y)) }
                        }
                        true -> act {
                            it.drag(fit.x(down.position.x), fit.y(down.position.y), fit.x(last.x), fit.y(last.y))
                        }
                        // A flick goes on a little, as it does on the phone's own pages.
                        false -> {
                            val left = speed.calculateVelocity()
                            scroll(Offset(left.x * GLIDE_SECONDS, left.y * GLIDE_SECONDS))
                        }
                    }
                    fadeMark()
                }
            }
            .drawWithContent {
                drawContent()
                if (markAlpha.value > 0f) drawCircle(brand.ai.copy(alpha = markAlpha.value), 12.dp.toPx(), mark)
            },
    ) {
        // Another page fades in; the same one changes in place, as it does on the computer.
        AnimatedContent(
            targetState = shown,
            transitionSpec = { fadeIn(tween(PAGE_FADE_MS)) togetherWith fadeOut(tween(PAGE_FADE_MS)) },
            contentKey = { it?.url },
            label = "browserTurnPage",
        ) { now ->
            Canvas(Modifier.fillMaxSize()) {
                if (now == null) return@Canvas
                val fit = PageFit(now.view.width, now.view.height, size.width.roundToInt(), size.height.roundToInt())
                drawImage(
                    now.image,
                    dstOffset = IntOffset(fit.left.roundToInt(), fit.top.roundToInt()),
                    dstSize = IntSize((now.view.width * fit.scale).roundToInt(), (now.view.height * fit.scale).roundToInt()),
                )
            }
        }
    }
}

/** The keyboard a field of the page asks for. */
internal fun browserInputTypeOf(field: String?): Int = when (field) {
    "number", "oneTimeCode" -> InputType.TYPE_CLASS_NUMBER
    "tel" -> InputType.TYPE_CLASS_PHONE
    "email" -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
    "password" -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
    else -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
}

/** What the browser calls a key. */
internal fun browserKeyOf(keyCode: Int): String? = when (keyCode) {
    KeyEvent.KEYCODE_DEL -> "Backspace"
    KeyEvent.KEYCODE_FORWARD_DEL -> "Delete"
    KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> "Enter"
    KeyEvent.KEYCODE_TAB -> BrowserTurnFlow.TAB
    KeyEvent.KEYCODE_DPAD_UP -> "ArrowUp"
    KeyEvent.KEYCODE_DPAD_DOWN -> "ArrowDown"
    KeyEvent.KEYCODE_DPAD_LEFT -> "ArrowLeft"
    KeyEvent.KEYCODE_DPAD_RIGHT -> "ArrowRight"
    KeyEvent.KEYCODE_MOVE_HOME -> "Home"
    KeyEvent.KEYCODE_MOVE_END -> "End"
    else -> null
}

private const val MARK_ALPHA = 0.5f
private const val GLIDE_SECONDS = 0.2f
private const val PAGE_FADE_MS = 220
