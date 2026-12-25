package com.ericedouard.life.dictation

/**
 * One touch on a field's microphone (port of Swift `DictationPress.swift`, A067).
 * Slide-to-send was removed on `main` (`#5340`): a tap starts/keeps a run going (second tap stops it), a hold talks
 * while held and stops on release, and a touch taken away by the system cancels a tap-start or stops an active run.
 */
class DictationPress {
    enum class Act { Start, Stop, Cancel }

    private var downAtSeconds: Double? = null
    private var downWasRunning: Boolean = false
    var isHolding: Boolean = false
        private set

    val isDown: Boolean get() = downAtSeconds != null

    /** Finger went down; a run at rest starts immediately so a hold captures from its first word. */
    fun press(atSeconds: Double, isRunning: Boolean): Act? {
        if (downAtSeconds != null) return null
        downAtSeconds = atSeconds
        downWasRunning = isRunning
        isHolding = false
        return if (isRunning) null else Act.Start
    }

    /** Called once `HOLD_AFTER_SECONDS` elapsed since `sinceSeconds`: marks this touch as a hold if unchanged. */
    fun held(sinceSeconds: Double) {
        if (downAtSeconds == sinceSeconds) isHolding = true
    }

    /** Finger lifted. A tap that started a run keeps it going; a second tap or end of hold stops it. */
    fun release(atSeconds: Double): Act? {
        val startedAt = downAtSeconds ?: return null
        val wasRunning = downWasRunning
        val wasHold = isHolding || atSeconds - startedAt >= HOLD_AFTER_SECONDS
        reset()
        return if (wasRunning || wasHold) Act.Stop else null
    }

    /** System took the touch (scroll, alert): drops a run it started, stops one already running or held. */
    fun takenAway(): Act? {
        if (downAtSeconds == null) return null
        val wasRunning = downWasRunning
        val wasHold = isHolding
        reset()
        return if (wasRunning || wasHold) Act.Stop else Act.Cancel
    }

    private fun reset() {
        downAtSeconds = null
        downWasRunning = false
        isHolding = false
    }

    companion object {
        const val HOLD_AFTER_SECONDS = 0.3
    }
}
