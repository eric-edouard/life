package com.ericedouard.life.onboarding

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import kotlin.math.ceil
import kotlin.math.roundToInt

/** A range of the past in the setup's own words and dots (`PastRange.swift`). */
object PastRange {
    private const val WEEK_SECONDS = 7.0 * 86_400.0

    /** Whole weeks from a `"YYYY-MM-DD"` day to `now`, at least 1; 0 when `day` isn't a valid ISO date. */
    fun weeks(since: String, now: Instant): Int {
        val date = runCatching { LocalDate.parse(since) }.getOrNull() ?: return 0
        val fromSeconds = date.atStartOfDay(ZoneOffset.UTC).toEpochSecond().toDouble()
        val nowSeconds = now.epochSecond + now.nano / 1_000_000_000.0
        return maxOf(1, ceil((nowSeconds - fromSeconds) / WEEK_SECONDS).toInt())
    }

    /** The computer's label at the width of one of three choices. */
    fun short(label: String): String =
        if (label == "The last year") "1 year" else label.replace("The last ", "")

    /** What reading it takes: its time, and its price where the reading is billed. */
    fun words(hours: Double, usd: Double?): String {
        val roundedHours = hours.roundToInt()
        val time = when {
            hours < 1.0 -> "Less than an hour of reading"
            hours < 48.0 -> "About $roundedHours ${if (roundedHours == 1) "hour" else "hours"} of reading"
            else -> "About ${(hours / 24.0).roundToInt()} days of reading"
        }
        if (usd == null || usd <= 0.0) return "$time."
        return time + if (usd < 1.0) ", less than $1." else ", about $${ceil(usd).toInt()}."
    }
}
