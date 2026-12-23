package com.ericedouard.life.dictation

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * One touch on a field's microphone, the iPhone's `DictationPress`: a tap starts a run and keeps it going (a tap on a run
 * stops it), a hold talks while held, a slide up while holding arms Send, and a touch the system takes away drops the run
 * it started. Times are milliseconds on one clock, distances dp.
 */
class DictationPress(private val canSend: Boolean) {
    /** What the touch asks of the run. */
    enum class Act { Start, Stop, Send, Cancel }

    private class Down(val at: Long, val wasRunning: Boolean)

    private var down: Down? = null
    var isHolding by mutableStateOf(false)
        private set
    /** How far up the thumb is from where it went down, 0 or more. */
    var rise by mutableStateOf(0f)
        private set
    var isArmed by mutableStateOf(false)
        private set

    val isDown get() = down != null

    /** How far the microphone follows the thumb: one to one up to `ARM_AT`, then a third (it resists). */
    val lift get() = if (rise < ARM_AT) rise else ARM_AT + (rise - ARM_AT) / 3

    /** The finger went down; a run at rest starts at once (a hold talks from its first word). */
    fun press(at: Long, isRunning: Boolean): Act? {
        if (down != null) return null
        reset()
        down = Down(at, isRunning)
        return if (isRunning) null else Act.Start
    }

    /** `HOLD_AFTER` has passed since the press at `since`: a hold, if it is still that touch. */
    fun held(since: Long) {
        if (down?.at == since) isHolding = true
    }

    /** The thumb is `up` above where it went down. Only a hold with a Send arms. */
    fun move(up: Float) {
        if (down == null) return
        rise = maxOf(0f, up)
        if (!canSend || !isHolding) return
        if (rise >= ARM_AT) isArmed = true else if (rise < DISARM_UNDER) isArmed = false
    }

    fun release(at: Long): Act? {
        val was = down ?: return null
        val wasHold = isHolding || at - was.at >= HOLD_AFTER
        val armed = isArmed
        reset()
        return when {
            armed -> Act.Send
            // A tap that started the run keeps it going; a tap on a run, or the end of a hold, stops it.
            was.wasRunning || wasHold -> Act.Stop
            else -> null
        }
    }

    /** The system took the touch (a scroll, an alert): the run it started is dropped, a run going or held stops. */
    fun takenAway(): Act? {
        val was = down ?: return null
        val wasHold = isHolding
        reset()
        return if (was.wasRunning || wasHold) Act.Stop else Act.Cancel
    }

    private fun reset() {
        down = null
        isHolding = false
        rise = 0f
        isArmed = false
    }

    companion object {
        const val HOLD_AFTER = 300L
        const val ARM_AT = 56f
        /** Under `ARM_AT`, so it doesn't chatter at the edge. */
        const val DISARM_UNDER = 44f
    }
}
