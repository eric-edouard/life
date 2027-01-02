package com.ericedouard.life.answers

import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

/** Where he is and how his phone writes the time (`DateFormat.is24HourFormat`): every time a card says is said here.
 * Days are in English, as every word of the app. */
data class HisClock(val zone: ZoneId, val is24Hour: Boolean) {
    /** The same clock where something happened; one Life names no zone for, or one this phone does not know, is his. */
    fun at(timeZone: String?): HisClock = try {
        timeZone?.let { copy(zone = ZoneId.of(it)) } ?: this
    } catch (_: DateTimeException) {
        this
    }

    private fun format(at: Instant, pattern: String): String =
        DateTimeFormatter.ofPattern(pattern, Locale.ENGLISH).withZone(zone).format(at)

    /** "09:14", or "9:14 AM". */
    fun time(at: Instant): String = format(at, if (is24Hour) "HH:mm" else "h:mm a")

    /** "Sat 14 Nov". */
    fun day(at: Instant): String = format(at, "EEE d MMM")

    /** "Tue 17 Nov, 09:14". */
    fun moment(at: Instant): String = "${day(at)}, ${time(at)}"

    /** "Thu 18:00": a deadline. */
    fun deadline(at: Instant): String = "${format(at, "EEE")} ${time(at)}"

    /** What TalkBack reads for a deadline: "Answer by Thursday 18:00". */
    fun spokenDeadline(at: Instant): String = "Answer by ${format(at, "EEEE")} ${time(at)}"

    /** "today" (or "tonight", still to come and after 17:00), "tomorrow", the weekday within the week ahead, else "3 Dec". */
    fun nearDay(at: Instant, now: Instant): String {
        val then = at.atZone(zone)
        return when (ChronoUnit.DAYS.between(now.atZone(zone).toLocalDate(), then.toLocalDate())) {
            0L -> if (at > now && then.hour >= 17) "tonight" else "today"
            1L -> "tomorrow"
            in 2L..6L -> format(at, "EEE")
            else -> format(at, "d MMM")
        }
    }

    /** "tomorrow 09:00". */
    fun nearMoment(at: Instant, now: Instant): String = "${nearDay(at, now)} ${time(at)}"

    /** "08:12" today, "Tue" within the week, "3 Dec" this year, "3 Dec 2025" before. */
    fun rowTime(at: Instant, now: Instant): String {
        val (day, today) = at.atZone(zone).toLocalDate() to now.atZone(zone).toLocalDate()
        val pattern = when {
            day >= today -> return time(at)
            ChronoUnit.DAYS.between(day, today) <= 6 -> "EEE"
            day.year == today.year -> "d MMM"
            else -> "d MMM yyyy"
        }
        return DateTimeFormatter.ofPattern(pattern, Locale.ENGLISH).format(day)
    }

    /** When a Later brings a card back: the one wording of every "Back …" line, before the tap and after. */
    fun back(until: Instant, now: Instant): String {
        val (day, today) = until.atZone(zone).toLocalDate() to now.atZone(zone).toLocalDate()
        val near = when (day) {
            today -> "today"
            today.plusDays(1) -> "tomorrow"
            else -> format(until, "EEE")
        }
        return "Back $near ${time(until)}"
    }

    private fun sendDay(at: Instant, now: Instant): String =
        when (ChronoUnit.DAYS.between(now.atZone(zone).toLocalDate(), at.atZone(zone).toLocalDate())) {
            0L -> "today"
            1L -> "tomorrow"
            else -> day(at)
        }

    /** When a message he approved goes: "Goes tomorrow at 09:00". */
    fun goes(at: Instant, now: Instant): String = 
        if (at <= now) "Goes as soon as your computer is ready" else "Goes ${sendDay(at, now)} at ${time(at)}"

    /** The day over a draft's answers, which its button leaves out ("Tomorrow"); its room is where `goes` then stands. */
    fun sendDayBefore(at: Instant, now: Instant): String = sendDay(at, now).replaceFirstChar(Char::uppercase)

    /** Send's own word before he approves it: "Send at 09:00". */
    fun sendLabel(label: String, at: Instant): String = "$label at ${time(at)}"

    /** An instant, or a day (`2026-11-14`, read at noon where he is), as Life writes `until` and `at`. */
    internal fun parse(text: String): Pair<Instant, Boolean>? =
        if (text.length == 10) runCatching { LocalDate.parse(text) }.getOrNull()?.let { it.atTime(12, 0).atZone(zone).toInstant() to true }
        else wireInstant(text)?.let { it to false }
}
