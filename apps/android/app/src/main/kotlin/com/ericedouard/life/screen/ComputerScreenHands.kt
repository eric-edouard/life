package com.ericedouard.life.screen

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.ComputerScreen.Button
import com.ericedouard.life.connector.ComputerScreen.Input
import com.ericedouard.life.connector.ComputerScreen.Modifier
import kotlin.math.hypot

/** A place on the computer's screen, in fractions of it. */
data class Place(val x: Double, val y: Double)

/** What his fingers and the keyboard do on the computer: gestures and keys in, its mouse and keyboard's acts out (the
 * iPhone's `ComputerScreenHands`). */
class ComputerScreenHands(private val view: ComputerScreenView) {
    private class Tap(val at: Long, val place: Place, val count: Int)

    /** The phone's keyboard is up, typing on the computer. */
    var isTyping by mutableStateOf(false)
    /** Held for the next key or click, then let go. */
    var modifiers by mutableStateOf(emptySet<Modifier>())
        private set

    private var lastTap: Tap? = null
    private var scrolledX = 0f
    private var scrolledY = 0f

    fun toggle(modifier: Modifier) {
        modifiers = if (modifier in modifiers) modifiers - modifier else modifiers + modifier
    }

    /** A click at once, and a double or triple one as taps follow. */
    fun tap(place: Place, atMillis: Long) {
        val count = lastTap?.takeIf { atMillis - it.at < DOUBLE_TAP_MILLIS && hypot(place.x - it.place.x, place.y - it.place.y) < NEAR }
            ?.let { it.count % 3 + 1 } ?: 1
        lastTap = Tap(atMillis, place, count)
        click(Button.Left, place, count)
    }

    fun secondaryTap(place: Place) = click(Button.Right, place, count = 1)

    private fun click(button: Button, place: Place, count: Int) {
        val held = letGo()
        view.act(Input.button(button, true, place.x, place.y, count, held), Input.button(button, false, place.x, place.y, count, held))
    }

    fun press(place: Place) = view.act(Input.button(Button.Left, true, place.x, place.y, modifiers = letGo()))
    fun drag(place: Place) = view.act(Input.move(place.x, place.y))
    fun release(place: Place) = view.act(Input.button(Button.Left, false, place.x, place.y))

    /** Two fingers moved by `x` and `y` points: the page under them follows, as on his phone. */
    fun scroll(x: Float, y: Float, place: Place) {
        scrolledX += x
        scrolledY += y
        val (dx, dy) = scrolledX.toInt() to scrolledY.toInt()
        if (dx == 0 && dy == 0) return
        scrolledX -= dx
        scrolledY -= dy
        view.act(Input.scroll(dx, dy, place.x, place.y))
    }

    /** Words from the keyboard: one character with ⌘ or ⌃ held is a shortcut, else they are typed as they are. */
    fun type(text: String) = when (text) {
        "\n" -> press("return")
        "\t" -> press("tab")
        else -> view.type(text, letGo())
    }

    fun press(key: String) = view.act(Input.key(key, letGo()))

    private fun letGo(): List<Modifier> = Modifier.entries.filter(modifiers::contains).also { modifiers = emptySet() }

    private companion object {
        /** A second tap this soon and this near is a double click (a fraction of the screen's width). */
        const val DOUBLE_TAP_MILLIS = 400L
        const val NEAR = 0.03
    }
}
