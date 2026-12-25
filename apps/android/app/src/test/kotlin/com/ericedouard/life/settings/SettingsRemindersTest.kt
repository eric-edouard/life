package com.ericedouard.life.settings

import java.time.LocalDateTime
import java.time.ZoneId
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.phone.SettingsReminders

class SettingsRemindersTest {
    private val bangkok = ZoneId.of("Asia/Bangkok")
    private fun at(day: Int, hour: Int, zone: ZoneId = bangkok) = LocalDateTime.of(2026, 12, day, hour, 0).atZone(zone).toInstant().toEpochMilli()
    private fun away(id: String, choice: SettingsReminders.Choice, now: Long, zone: ZoneId = bangkok) = SettingsReminders().putAway(id, choice, now, zone)

    @Test fun tomorrowIsTheNextMorningWhereHeIs() {
        for (zone in listOf(bangkok, ZoneId.of("America/Los_Angeles"))) {
            // In the evening; just after midnight, when "tomorrow" is the morning about to come; and early, before eight.
            for ((day, hour, back) in listOf(Triple(10, 22, 11), Triple(11, 1, 11), Triple(11, 6, 12))) {
                val tap = at(day, hour, zone)
                val reminders = away("backup", SettingsReminders.Choice.Tomorrow, tap, zone)
                assertTrue(reminders.isAway("backup", tap) && reminders.isAway("backup", at(back, 8, zone) - 1))
                assertFalse(reminders.isAway("backup", at(back, 8, zone)))
            }
        }
    }

    @Test fun aWeekIsSevenDaysAndNeverIsForGood() {
        val week = away("backup", SettingsReminders.Choice.InAWeek, at(1, 12))
        assertTrue(week.isAway("backup", at(8, 11)))
        assertFalse(week.isAway("backup", at(8, 12)))
        // Put away while the clock was ahead, then set right: shown.
        assertFalse(week.isAway("backup", at(1, 11)))
        val never = away("access", SettingsReminders.Choice.Never, at(1, 12))
        assertTrue(never.isAway("access", Long.MAX_VALUE) && never.isAway("access", 0))
        assertNull(never.remindAgain("access").back("access", at(1, 12)))
    }

    @Test fun aSolvedProblemEndsAWaitButNotANever() {
        val now = at(1, 12)
        val all = away("backup", SettingsReminders.Choice.InAWeek, now).putAway("access", SettingsReminders.Choice.Never, now, bangkok)
            .putAway("memoryAI", SettingsReminders.Choice.Tomorrow, now, bangkok).forgetSolved { it != "memoryAI" }
        assertEquals(listOf(false, true, true), listOf("backup", "access", "memoryAI").map { all.isAway(it, now) })
        assertEquals("kept as written", all, Json.decodeFromString<SettingsReminders>(Json.encodeToString(all)))
    }

    @Test fun aReminderSaysItsDay() {
        // 10 December 2026 is a Thursday.
        fun words(day: Int) = SettingsReminders.words(at(day, 8), at(10, 22), bangkok)
        assertEquals("You’ll be reminded today", words(10))
        assertEquals("You’ll be reminded tomorrow", words(11))
        assertEquals("You’ll be reminded on Wednesday", words(16))
        // The same weekday as today would read as today.
        assertEquals("You’ll be reminded on 17 December", words(17))
        assertEquals("You won’t be reminded", SettingsReminders.words(SettingsReminders.NEVER, at(10, 22), bangkok))
    }
}
