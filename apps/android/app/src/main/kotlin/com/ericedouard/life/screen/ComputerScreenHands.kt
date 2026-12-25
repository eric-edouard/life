package com.ericedouard.life.screen

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.answers.RequestForOwner.Option.ComputerFocus
import com.ericedouard.life.screen.ComputerScreen.Button
import com.ericedouard.life.screen.ComputerScreen.Input
import com.ericedouard.life.screen.ComputerScreen.Modifier
import kotlin.math.hypot

/**
 * Pure gesture and keyboard translator for the live computer screen (`ComputerScreenHands.swift`):
 * converts taps (single/double/triple), secondary taps, drag press/move/release, accumulated two-finger scrolls,
 * typed text, and one-shot sticky modifiers into [ComputerScreen.Input] commands.
 */
class ComputerScreenHands(
    private val sendInputs: (List<Input>) -> Unit,
    private val sendTyped: (String, List<Modifier>) -> Unit,
) {
    constructor(view: ComputerScreenView) : this(view::act, view::type)

    /** Whether the phone's software keyboard is up, typing into the computer. */
    var isTyping by mutableStateOf(false)

    /** Sticky modifiers held for the next key or click, then released automatically. */
    var modifiers by mutableStateOf<Set<Modifier>>(emptySet())
        private set

    private data class LastTap(val atMillis: Long, val x: Double, val y: Double, val count: Int)

    private var lastTap: LastTap? = null
    private var scrolledX = 0.0
    private var scrolledY = 0.0

    fun toggle(modifier: Modifier) {
        modifiers = if (modifier in modifiers) modifiers - modifier else modifiers + modifier
    }

    fun clearModifiers() {
        modifiers = emptySet()
    }

    /** Tap at normalized `(x, y)`: single click at once, or double/triple click when repeated within 400 ms and 3%. */
    fun tap(x: Double, y: Double, nowMillis: Long) {
        val cx = x.coerceIn(0.0, 1.0)
        val cy = y.coerceIn(0.0, 1.0)
        val prev = lastTap
        val count = if (
            prev != null &&
            nowMillis - prev.atMillis < DOUBLE_TAP_MILLIS &&
            hypot(cx - prev.x, cy - prev.y) < NEAR_FRACTION
        ) {
            (prev.count % 3) + 1
        } else {
            1
        }
        lastTap = LastTap(nowMillis, cx, cy, count)
        click(Button.Left, cx, cy, count)
    }

    /** Two-finger tap: secondary (right) click at normalized `(x, y)`. */
    fun secondaryTap(x: Double, y: Double) {
        click(Button.Right, x.coerceIn(0.0, 1.0), y.coerceIn(0.0, 1.0), clicks = 1)
    }

    private fun click(button: Button, x: Double, y: Double, clicks: Int) {
        val held = letGo()
        sendInputs(
            listOf(
                Input.button(button, isDown = true, x = x, y = y, clicks = clicks, modifiers = held),
                Input.button(button, isDown = false, x = x, y = y, clicks = clicks, modifiers = held),
            ),
        )
    }

    fun press(x: Double, y: Double) {
        sendInputs(listOf(Input.button(Button.Left, isDown = true, x = x.coerceIn(0.0, 1.0), y = y.coerceIn(0.0, 1.0), modifiers = letGo())))
    }

    fun drag(x: Double, y: Double) {
        sendInputs(listOf(Input.move(x.coerceIn(0.0, 1.0), y.coerceIn(0.0, 1.0))))
    }

    fun release(x: Double, y: Double) {
        sendInputs(listOf(Input.button(Button.Left, isDown = false, x = x.coerceIn(0.0, 1.0), y = y.coerceIn(0.0, 1.0))))
    }

    /** Two-finger scroll in logical dp; accumulates sub-integer movement and emits integer deltas when non-zero. */
    fun scroll(dx: Double, dy: Double, x: Double, y: Double) {
        scrolledX += dx
        scrolledY += dy
        val intDx = scrolledX.toInt()
        val intDy = scrolledY.toInt()
        if (intDx == 0 && intDy == 0) return
        scrolledX -= intDx
        scrolledY -= intDy
        sendInputs(listOf(Input.scroll(intDx, intDy, x.coerceIn(0.0, 1.0), y.coerceIn(0.0, 1.0))))
    }

    /** Text from Android's `InputConnection`: newline/tab become named keys, else typed (or shortcut if modifier held). */
    fun type(text: String) {
        when (text) {
            "\n" -> pressKey("return")
            "\t" -> pressKey("tab")
            "" -> return
            else -> sendTyped(text, letGo())
        }
    }

    fun pressKey(key: String) {
        sendInputs(listOf(Input.key(key, letGo())))
    }

    private fun letGo(): List<Modifier> {
        val held = modifiers
        if (held.isEmpty()) return emptyList()
        modifiers = emptySet()
        return Modifier.entries.filter { it in held }
    }

    companion object {
        const val DOUBLE_TAP_MILLIS = 400L
        const val NEAR_FRACTION = 0.03
    }
}

/**
 * Pure pinch-zoom and pan viewport state (`1f..12f`) for mapping container-space touch points to normalized
 * `[0.0, 1.0]` coordinates on the aspect-fitted computer screen.
 */
data class ScreenViewport(
    val scale: Float = 1f,
    val panX: Float = 0f,
    val panY: Float = 0f,
) {
    val isZoomed: Boolean get() = scale > 1.01f

    /** Aspect-fitted rectangle `(left, top, width, height)` of the video inside `(containerW, containerH)` at scale 1. */
    data class FittedRect(val left: Float, val top: Float, val width: Float, val height: Float)

    /** `room`: what floats over the top and the bottom, each, so an edge of the screen can be brought clear of it. */
    fun clamped(containerW: Float, containerH: Float, videoW: Int, videoH: Int, room: Float = 0f): ScreenViewport {
        val nextScale = scale.coerceIn(MIN_SCALE, MAX_SCALE)
        val fit = fittedRect(containerW, containerH, videoW, videoH)
        val maxPanX = ((fit.width * nextScale - containerW) / 2f).coerceAtLeast(0f)
        val maxPanY = ((fit.height * nextScale - (containerH - 2 * room)) / 2f).coerceAtLeast(0f)
        return ScreenViewport(
            scale = nextScale,
            panX = panX.coerceIn(-maxPanX, maxPanX),
            panY = panY.coerceIn(-maxPanY, maxPanY),
        )
    }

    /** Applies a pinch `zoomChange` and `panDelta` anchored around `(focusX, focusY)` inside the container. */
    fun transform(
        zoomChange: Float,
        panDeltaX: Float,
        panDeltaY: Float,
        focusX: Float,
        focusY: Float,
        containerW: Float,
        containerH: Float,
        videoW: Int,
        videoH: Int,
        room: Float = 0f,
    ): ScreenViewport {
        val nextScale = (scale * zoomChange).coerceIn(MIN_SCALE, MAX_SCALE)
        val ratio = if (scale > 0f) nextScale / scale else 1f
        val cx = containerW / 2f
        val cy = containerH / 2f
        val nextPanX = (panX - (focusX - cx)) * ratio + (focusX - cx) + panDeltaX
        val nextPanY = (panY - (focusY - cy)) * ratio + (focusY - cy) + panDeltaY
        return ScreenViewport(nextScale, nextPanX, nextPanY).clamped(containerW, containerH, videoW, videoH, room)
    }

    /** Maps a touch point `(touchX, touchY)` in container pixels to normalized `[0.0, 1.0]` display coordinates. */
    fun toNormalized(
        touchX: Float,
        touchY: Float,
        containerW: Float,
        containerH: Float,
        videoW: Int,
        videoH: Int,
    ): Pair<Double, Double> {
        val fit = fittedRect(containerW, containerH, videoW, videoH)
        val cx = containerW / 2f
        val cy = containerH / 2f
        val unzoomedX = (touchX - cx - panX) / scale + cx
        val unzoomedY = (touchY - cy - panY) / scale + cy
        val nx = ((unzoomedX - fit.left) / fit.width.coerceAtLeast(1f)).toDouble().coerceIn(0.0, 1.0)
        val ny = ((unzoomedY - fit.top) / fit.height.coerceAtLeast(1f)).toDouble().coerceIn(0.0, 1.0)
        return nx to ny
    }

    companion object {
        const val MIN_SCALE = 1f
        const val MAX_SCALE = 12f

        fun fittedRect(containerW: Float, containerH: Float, videoW: Int, videoH: Int): FittedRect {
            if (containerW <= 0f || containerH <= 0f) return FittedRect(0f, 0f, 1f, 1f)
            val aspect = if (videoW > 0 && videoH > 0) videoW.toFloat() / videoH.toFloat() else 16f / 10f
            val containerAspect = containerW / containerH
            val drawW: Float
            val drawH: Float
            if (containerAspect > aspect) {
                drawH = containerH
                drawW = containerH * aspect
            } else {
                drawW = containerW
                drawH = containerW / aspect
            }
            return FittedRect(
                left = (containerW - drawW) / 2f,
                top = (containerH - drawH) / 2f,
                width = drawW,
                height = drawH,
            )
        }
    }
}

/** Where the part of the screen a card points at stands in the viewport. */
object ComputerScreenFocus {
    /** The viewport that shows `focus` as large as it fits, centred, never past the content's edges; the whole screen when a size is not known yet. */
    fun computeTransform(
        focus: ComputerFocus,
        contentWidth: Float,
        contentHeight: Float,
        viewportWidth: Float,
        viewportHeight: Float,
        minScale: Float = ScreenViewport.MIN_SCALE,
        maxScale: Float = ScreenViewport.MAX_SCALE,
    ): ScreenViewport {
        if (!focus.isValid || minOf(contentWidth, contentHeight, viewportWidth, viewportHeight) <= 0f) return ScreenViewport()
        val scale = minOf(
            viewportWidth / (focus.width.toFloat() * contentWidth),
            viewportHeight / (focus.height.toFloat() * contentHeight),
        ).coerceIn(minScale, maxScale)
        fun pan(center: Double, content: Float, viewport: Float): Float {
            val most = ((content * scale - viewport) / 2f).coerceAtLeast(0f)
            return ((0.5 - center).toFloat() * content * scale).coerceIn(-most, most)
        }
        return ScreenViewport(
            scale = scale,
            panX = pan(focus.x + focus.width / 2, contentWidth, viewportWidth),
            panY = pan(focus.y + focus.height / 2, contentHeight, viewportHeight),
        )
    }
}

/** What he sees of the computer's screen: framed on the card's `focus` until he moves it, and again on Refocus. */
class ScreenFraming(focus: ComputerFocus? = null) {
    /** Null once another display or the phone screen is shown: the card's part is not on it. */
    var focus by mutableStateOf(focus?.takeIf { it.isValid })
        private set

    /** Where he moved the view himself; null: as framed. */
    var moved by mutableStateOf<ScreenViewport?>(null)

    val canRefocus: Boolean get() = focus != null && moved != null

    private var firstDisplay: Long? = null
    private var size: Triple<Long, Int, Int>? = null

    /** The computer shows `screen` now. */
    fun shown(screen: ComputerScreen.Screen) {
        val first = firstDisplay ?: screen.display.also { firstDisplay = it }
        if (screen.isPhoneScreen || screen.display != first) focus = null
        val next = Triple(screen.display, screen.width, screen.height)
        if (size != null && size != next) moved = null
        size = next
    }

    fun refocus() {
        moved = null
    }

    /** `focus` framed in a container whose top and bottom hold `room` each. */
    fun framed(containerW: Float, containerH: Float, videoW: Int, videoH: Int, room: Float): ScreenViewport {
        val focus = focus ?: return ScreenViewport()
        val fit = ScreenViewport.fittedRect(containerW, containerH, videoW, videoH)
        return ComputerScreenFocus.computeTransform(focus, fit.width, fit.height, containerW, containerH - 2 * room)
    }
}
