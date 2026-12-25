package com.ericedouard.life.settings.phone

import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlinx.serialization.Serializable

/** What he put away from Settings' first screen, and until when (epoch milliseconds). Kept on this phone. It changes no
 * setting, and each thing's own page still shows it (the iPhone's `SettingsReminders`). */
@Serializable data class SettingsReminders(private val rests: Map<String, Rest> = emptyMap()) {
    /** `until` null: for good. */
    @Serializable data class Rest(val from: Long, val until: Long?)

    enum class Choice(val words: String) {
        Tomorrow("Remind me tomorrow"), InAWeek("Remind me in a week"), Never("Never remind me"),
    }

    fun putAway(id: String, choice: Choice, now: Long, zone: ZoneId): SettingsReminders {
        val until = when (choice) {
            Choice.Tomorrow -> nextMorning(now, zone)
            Choice.InAWeek -> now + WEEK_MILLIS
            Choice.Never -> null
        }
        return SettingsReminders(rests + (id to Rest(now, until)))
    }

    fun remindAgain(id: String) = SettingsReminders(rests - id)

    /** Tomorrow and a week end once a read says it is solved, so the next time says so at once. Never holds. */
    fun forgetSolved(isSolved: (String) -> Boolean) = SettingsReminders(rests.filter { (id, rest) -> rest.until == null || !isSolved(id) })

    /** A clock set back before his tap shows it again, so no change of clock hides it for ever. */
    fun isAway(id: String, now: Long): Boolean = rests[id]?.let { it.until == null || now in it.from until it.until } == true

    /** When it is asked again: null when it isn't put away, `NEVER` for never. */
    fun back(id: String, now: Long): Long? = if (isAway(id, now)) rests[id]!!.until ?: NEVER else null

    companion object {
        const val NEVER = Long.MAX_VALUE
        /** The setup card's own, beside each `SettingsAlert.id`. */
        const val SETUP = "setup"
        private const val WEEK_MILLIS = 7 * 24 * 60 * 60_000L
        /** When a morning starts; before `NIGHT_ENDS`, "tomorrow" is the morning about to come. */
        private const val MORNING = 8
        private const val NIGHT_ENDS = 4

        private fun nextMorning(now: Long, zone: ZoneId): Long {
            val here = Instant.ofEpochMilli(now).atZone(zone)
            val day = here.toLocalDate().plusDays(if (here.hour < NIGHT_ENDS) 0 else 1)
            return day.atTime(LocalTime.of(MORNING, 0)).atZone(zone).toInstant().toEpochMilli()
        }

        /** "You’ll be reminded tomorrow", "on Wednesday", or the date from a week on, when a weekday would read as today. */
        fun words(back: Long, now: Long, zone: ZoneId): String {
            if (back == NEVER) return "You won’t be reminded"
            val day = Instant.ofEpochMilli(back).atZone(zone).toLocalDate()
            fun format(pattern: String) = day.format(DateTimeFormatter.ofPattern(pattern, Locale.UK))
            return "You’ll be reminded " + when (ChronoUnit.DAYS.between(Instant.ofEpochMilli(now).atZone(zone).toLocalDate(), day)) {
                in Long.MIN_VALUE..0L -> "today"
                1L -> "tomorrow"
                in 2L..6L -> "on ${format("EEEE")}"
                else -> "on ${format("d MMMM")}"
            }
        }
    }
}
