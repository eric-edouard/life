package com.ericedouard.life.press

import java.util.UUID
import kotlinx.serialization.Serializable

/** A button report has no identity until it passes the shared clock, on either pendant. */
data class ButtonReport(val source: String, val at: Long)

@Serializable
data class AcceptedPress(
    val press: Press,
    val previousAt: Long?,
    val wakeStart: Long? = null,
    val wakeEnd: Long? = null,
    val marked: Boolean = false,
)

fun ButtonReport.accept(previousAt: Long?, wakeStart: Long?): AcceptedPress? {
    if (previousAt != null && at <= previousAt + 3_000) return null
    return AcceptedPress(Press(UUID.randomUUID().toString(), source, at), previousAt, wakeStart)
}
