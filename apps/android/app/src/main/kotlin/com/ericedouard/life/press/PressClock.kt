package com.ericedouard.life.press

import java.util.UUID
import kotlinx.serialization.Serializable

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
)

internal fun ButtonReport.accept(previous: PressClock?, wakeStart: Long?): AcceptedPress? {
    if (previous != null) {
        if (event != null && previous.event == event) return null
        if (elapsedMs - previous.elapsedMs in 0L until 1_000L) return null
    }
    val boundary = previous?.at?.takeIf { it < at }
    return AcceptedPress(Press(UUID.randomUUID().toString(), source, at), boundary, wakeStart)
}
