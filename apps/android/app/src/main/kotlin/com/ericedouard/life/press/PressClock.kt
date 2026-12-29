package com.ericedouard.life.press

import com.ericedouard.life.pendant.RecordingState
import java.util.UUID
import kotlinx.serialization.Serializable

/** What the phone knew of the pendant's recording mode at the press. Unknown is never collapsed to Recording. */
@Serializable
enum class PressMode {
    Paused, Recording, Unknown;

    companion object {
        fun of(state: RecordingState) = when (state) {
            is RecordingState.Paused -> Paused
            is RecordingState.Recording -> Recording
            else -> Unknown
        }
    }
}

/** A button report has no identity until it passes the shared clock, on either pendant. */
data class ButtonReport(
    val source: String,
    val at: Long,
    val device: String = source,
    val event: String? = null,
    val elapsedMs: Long = System.nanoTime() / 1_000_000,
)

@Serializable
internal data class PressClock(val at: Long, val elapsedMs: Long, val event: String?)

@Serializable
data class AcceptedPress(
    val press: Press,
    val previousAt: Long?,
    val wakeStart: Long? = null,
    val wakeEnd: Long? = null,
    val marked: Boolean = false,
    val mode: PressMode = PressMode.Recording,
)

internal fun ButtonReport.accept(
    previous: PressClock?,
    wakeStart: Long?,
    mode: PressMode = PressMode.Recording,
): AcceptedPress? {
    if (previous != null) {
        if (event != null && previous.event == event) return null
        if (elapsedMs - previous.elapsedMs in 0L until 1_000L) return null
    }
    val boundary = previous?.at?.takeIf { it < at }
    return AcceptedPress(Press(UUID.randomUUID().toString(), source, at), boundary, wakeStart, mode = mode)
}
