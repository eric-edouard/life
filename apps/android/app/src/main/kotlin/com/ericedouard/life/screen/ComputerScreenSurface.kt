package com.ericedouard.life.screen

import android.content.Context
import android.graphics.SurfaceTexture
import android.os.SystemClock
import android.text.InputType
import android.view.KeyEvent
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlin.math.abs

/**
 * Interactive zoom/pan + touch/drag/scroll surface over the hardware-decoded `TextureView` (B115–B118).
 * - 1-finger tap: click (single/double/triple).
 * - 1-finger long press + drag: left button drag (guaranteed release on up or cancel).
 * - 1-finger drag while zoomed: pan the zoomed viewport.
 * - 2-finger tap: right click.
 * - 2-finger pinch: zoom 1x..12x; 2-finger parallel drag: scroll on computer.
 */
@Composable
internal fun InteractiveScreenSurface(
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
internal fun ScreenInputBridge(
    isTyping: Boolean,
    onType: (String) -> Unit,
    onKey: (String) -> Unit,
    /** The keyboard to bring up (`InputType`): letters for a whole screen, whatever one field asks for on a page. */
    inputType: Int = SCREEN_INPUT,
    /** What the other side calls a key; null: it is typed as it is. */
    keyNameOf: (Int) -> String? = ::computerKeyOf,
) {
    AndroidView(
        modifier = Modifier.size(1.dp),
        factory = { ctx -> ScreenInputView(ctx, onType, onKey, keyNameOf) },
        update = { inputView ->
            inputView.onType = onType
            inputView.onKey = onKey
            inputView.setTyping(isTyping, inputType)
        },
    )
}

private class ScreenInputView(
    context: Context,
    var onType: (String) -> Unit,
    var onKey: (String) -> Unit,
    private val keyNameOf: (Int) -> String?,
) : View(context) {
    private var wantsTyping = false
    private var inputType = SCREEN_INPUT

    init {
        isFocusable = true
        isFocusableInTouchMode = true
    }

    override fun onCheckIsTextEditor(): Boolean = true

    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection {
        outAttrs.inputType = inputType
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
                keyNameOf(KeyEvent.KEYCODE_DEL)?.let { delete ->
                    repeat(beforeLength.coerceIn(0, ComputerScreenView.MOST_INPUTS)) { onKey(delete) }
                }
                return true
            }

            override fun sendKeyEvent(event: KeyEvent): Boolean {
                if (event.action == KeyEvent.ACTION_DOWN) {
                    val named = keyNameOf(event.keyCode)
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
        val named = keyNameOf(keyCode)
        if (named != null) {
            onKey(named)
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    fun setTyping(typing: Boolean, type: Int) {
        val isOtherKeyboard = type != inputType
        if (typing == wantsTyping && !(typing && isOtherKeyboard)) return
        wantsTyping = typing
        inputType = type
        val imm = context.getSystemService(InputMethodManager::class.java) ?: return
        post {
            if (wantsTyping) {
                requestFocus()
                if (isOtherKeyboard) imm.restartInput(this)
                imm.showSoftInput(this, InputMethodManager.SHOW_IMPLICIT)
            } else {
                imm.hideSoftInputFromWindow(windowToken, 0)
                clearFocus()
            }
        }
    }
}

private const val SCREEN_INPUT =
    InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD

private fun computerKeyOf(keyCode: Int): String? = when (keyCode) {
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
