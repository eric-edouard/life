package com.ericedouard.life.pendant

import kotlin.math.pow
import kotlinx.serialization.Serializable

/** The battery's level as the phone saw it change. */
@Serializable data class BatteryStep(
    val at: Long,
    val percent: Int,
    /** Seen all along since the last reading, off the charger. */
    val isWatched: Boolean,
)

/**
 * How long the pendant's battery lasts, learned from this one as the iPhone's `BatteryLife` does. Only whole steps
 * count: the time from one drop of the level to the next, watched throughout. A step a week old counts half. An Omi
 * always records while on, so there is one pace.
 */
object BatteryLife {
    /** `steps` with this reading, kept only when something changed. `lastSeenAt`: the reading before, changed or not. */
    fun List<BatteryStep>.seeing(percent: Int, isCharging: Boolean?, lastSeenAt: Long, now: Long): List<BatteryStep> {
        val isWatched = isNotEmpty() && isCharging == false && now - lastSeenAt in 0..WATCHED_MILLIS
        val last = lastOrNull()
        if (last != null && last.percent == percent && last.isWatched == isWatched) return this
        return (this + BatteryStep(now, percent, isWatched)).takeLast(KEPT)
    }

    /** Percent an hour; null until enough was seen. */
    fun List<BatteryStep>.pace(now: Long): Double? {
        var drop = 0.0
        var hours = 0.0
        var seen = 0
        var anchor: BatteryStep? = null
        for ((before, step) in zipWithNext()) {
            // The watch begins at a reading taken unwatched: that one ends nothing.
            if (!step.isWatched || step.percent > before.percent) {
                anchor = null
                continue
            }
            if (step.percent == before.percent) continue
            anchor?.let {
                val weight = 0.5.pow((now - step.at).toDouble() / HALF_LIFE_MILLIS)
                drop += weight * (it.percent - step.percent)
                hours += weight * (step.at - it.at) / 3_600_000.0
                seen += it.percent - step.percent
            }
            anchor = step
        }
        return if (seen >= ENOUGH_DROP && hours > 0) drop / hours else null
    }

    fun List<BatteryStep>.millisLeft(percent: Int, now: Long): Long? = pace(now)?.let { (percent / it * 3_600_000).toLong() }

    /** Two readings further apart than a few copies saw nothing of what happened between. */
    private const val WATCHED_MILLIS = 20 * 60_000L
    private const val HALF_LIFE_MILLIS = 7 * 86_400_000L

    /** Points of drop before anything is said: the level moves in whole percents, so fewer is mostly rounding. */
    private const val ENOUGH_DROP = 5

    /** A few discharges. */
    private const val KEPT = 400
}
