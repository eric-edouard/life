package com.ericedouard.life.pendant

/**
 * How a backlog moves along, as the iPhone's `CatchUpProgress`: the first amount is where it started, and the pace it
 * shrank at over the last few minutes gives a rough time left.
 */
data class CatchUp(
    private val from: Long,
    val left: Long,
    /** The amounts seen within `WINDOW_MILLIS`, oldest first. */
    private val samples: List<Pair<Long, Long>>,
    private val lastDrop: Long?,
) {
    fun after(left: Long, now: Long) = copy(
        left = left,
        samples = samples.filter { now - it.first <= WINDOW_MILLIS } + (now to left),
        lastDrop = if (left < this.left) now else lastDrop,
    )

    /** 0 to 1. More recorded meanwhile never moves it below empty. */
    val done: Float get() = (1 - left.toFloat() / from).coerceIn(0f, 1f)

    /** Null without enough signal, on a stall, or when it is no estimate worth showing. */
    fun millisLeft(now: Long): Long? {
        if (lastDrop == null || now - lastDrop > STALL_MILLIS) return null
        val span = samples.last().first - samples.first().first
        val drop = samples.first().second - samples.last().second
        if (span < MINIMUM_SPAN_MILLIS || drop <= 0) return null
        return (left.toDouble() / drop * span).toLong().takeIf { it in 60_000L..48 * 3_600_000L }
    }

    companion object {
        /** Fewer records than this is a routine copy: it shows no progress. */
        const val BACKLOG = 300L
        private const val WINDOW_MILLIS = 300_000L
        private const val MINIMUM_SPAN_MILLIS = 60_000L
        private const val STALL_MILLIS = 90_000L

        fun of(left: Long, now: Long) = CatchUp(from = maxOf(left, 1), left, listOf(now to left), lastDrop = null)
    }
}
