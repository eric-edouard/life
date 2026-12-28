package com.ericedouard.life.pendant

import com.ericedouard.life.press.ButtonReport
import kotlin.math.abs

/** Which of a Limitless Pendant's button reports is a press just made, as the iPhone's `PressGate`: it says its last one again
 * as it connects, and may say one twice. */
class PressGate {
    /** Its count of presses, as last said on this link; null before. */
    private var counted: Long? = null

    /** By its own clock, the last one taken. */
    private var lastEvent: String? = null

    fun linked() {
        counted = null
    }

    fun accept(button: LimitlessMessage.Button, source: String, now: Long): ButtonReport? {
        val before = counted
        counted = button.presses
        if (!button.isShort || button.presses == before) return null
        val at = button.at?.takeIf { it > EARLIEST_PLAUSIBLE }
        // Counted on this link, it is new whatever its clock says. Else only its time tells.
        val isNext = before != null && button.presses > before
        val event = at?.let { "${button.presses}:$it" }
        if (!isNext && (at == null || abs(at - now) > LIVE_MILLIS || event == lastEvent)) return null
        lastEvent = event
        // Its pages carry the same clock, so the press falls where its sound does.
        return ButtonReport(source, at?.coerceIn(now - LIVE_MILLIS, now + AHEAD_MILLIS) ?: now,
            event = event)
    }

    private companion object {
        /** 1 January 2020: a clock never set says less. */
        const val EARLIEST_PLAUSIBLE = 1_577_836_800_000L
        const val LIVE_MILLIS = 10_000L
        const val AHEAD_MILLIS = 2_000L
    }
}
