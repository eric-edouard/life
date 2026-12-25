package com.ericedouard.life.thread

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.clock24
import com.ericedouard.life.connector.Reminder
import com.ericedouard.life.connector.ReminderAnswer
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM unit tests for Order T3b: `#5247` `skipped` + `"Not done?"` Undo, alarm channel routing & receivers. */
class ReminderRowsTest {
    private val now = Instant.parse("2026-12-24T09:00:00Z")

    @Test fun skippedReminderShowsReasonAndNotDoneUndoPayload() {
        val skipped = Reminder(
            id = "rem_rent",
            revision = 3,
            ring = 1,
            state = Reminder.State.DONE,
            title = "Pay the rent",
            answeredAt = Instant.parse("2026-12-24T08:12:00.123Z"),
            skipped = "Paid at 8:12, so I didn’t ring",
            undo = true,
        )
        assertTrue(ReminderRowRules.isStruck(skipped))
        assertTrue(ReminderRowRules.canUndo(skipped, isLatest = false))
        assertEquals("Not done?", ReminderRowRules.undoLabel(skipped))
        assertEquals("Paid at 8:12, so I didn’t ring", ReminderRowRules.rowLine(skipped, now, clock24))

        val undo = ReminderRowRules.undoAnswer(skipped)
        assertEquals(ReminderAnswer.Word.UNDO, undo.answer)
        assertEquals("rem_rent", undo.id)
        assertEquals(3, undo.revision)
        assertEquals(1, undo.ring)
        assertEquals("2026-12-24T08:12:00.123Z", undo.answeredAt)
    }

    @Test fun regularDoneShowsUndoAndOnlyLatestSetReminderCanUndo() {
        val done = Reminder(
            id = "rem_1",
            revision = 1,
            ring = 1,
            state = Reminder.State.DONE,
            title = "Vitamins",
            answeredAt = now,
            undo = true,
        )
        assertEquals("Undo", ReminderRowRules.undoLabel(done))
        assertTrue(ReminderRowRules.canUndo(done, isLatest = false))

        val set = Reminder(
            id = "rem_2",
            revision = 1,
            ring = 0,
            state = Reminder.State.SET,
            title = "Call bank",
            undo = true,
            `when` = "Weekdays at {10:00}",
        )
        assertFalse(ReminderRowRules.canUndo(set, isLatest = false))
        assertTrue(ReminderRowRules.canUndo(set, isLatest = true))
        assertEquals("Weekdays at 10:00", ReminderRowRules.rowLine(set, now, clock24))
        assertEquals("Weekdays at 10:00 AM", ReminderRowRules.rowLine(set, now, HisClock(ZoneOffset.UTC, is24Hour = false)))
        assertEquals("Weekdays at {25:00}", ReminderRowRules.formatWhen("Weekdays at {25:00}", clock24))
        assertEquals(ReminderAnswer.Word.STOP, ReminderRowRules.stopAnswer(set).answer)
        assertTrue(ReminderRowRules.isActive(set))
        assertFalse(ReminderRowRules.isActive(done))
    }

    @Test fun reminderWireDecodesSkippedUndoStoppedAndSetStates() {
        val json = """{"id":"rem_9","revision":2,"ring":1,"state":"stopped","title":"Take pill","skipped":"Already taken","undo":true,"late":false,"line":"In kitchen"}"""
        val decoded = Json.decodeFromString<Reminder>(json)
        assertEquals(Reminder.State.STOPPED, decoded.state)
        assertEquals("Already taken", decoded.skipped)
        assertEquals(true, decoded.undo)
        assertEquals("Stopped", ReminderRowRules.rowLine(decoded, now, clock24))
    }

    @Test fun lateWaitingAndStateLinesRenderPlainly() {
        val late = Reminder(
            id = "rem_late",
            revision = 1,
            ring = 1,
            state = Reminder.State.WAITING,
            title = "Call dentist",
            due = Instant.parse("2026-12-24T08:00:00Z"),
            late = true,
            line = "Ask for Friday",
        )
        assertEquals("Late, was today 08:00 · Ask for Friday", ReminderRowRules.rowLine(late, now, clock24))
        assertFalse(ReminderRowRules.isStruck(late))
        assertTrue(ReminderRowRules.isActive(late))
        val far = late.copy(late = false, line = null, due = Instant.parse("2027-01-05T08:00:00Z"))
        assertEquals("5 Jan 08:00", ReminderRowRules.rowLine(far, now, clock24))
    }

    @Test fun alarmChannelRoutesUsageAlarmAndRespectsFullScreenIntentFallback() {
        val alarmWithFullScreen = ReminderChannelPolicy.route(isAlarm = true, canUseFullScreenIntent = true)
        assertEquals(ReminderChannelPolicy.ALARM_CHANNEL, alarmWithFullScreen.channel)
        assertEquals(ReminderChannelPolicy.CATEGORY_ALARM, alarmWithFullScreen.category)
        assertTrue(alarmWithFullScreen.useFullScreenIntent)

        // Denied full-screen intent: stays on loud alarm channel without full-screen intent.
        val alarmWithoutFullScreen = ReminderChannelPolicy.route(isAlarm = true, canUseFullScreenIntent = false)
        assertEquals(ReminderChannelPolicy.ALARM_CHANNEL, alarmWithoutFullScreen.channel)
        assertEquals(ReminderChannelPolicy.CATEGORY_ALARM, alarmWithoutFullScreen.category)
        assertFalse(alarmWithoutFullScreen.useFullScreenIntent)

        val ordinary = ReminderChannelPolicy.route(isAlarm = false, canUseFullScreenIntent = true)
        assertEquals(ReminderChannelPolicy.ORDINARY_CHANNEL, ordinary.channel)
        assertEquals(ReminderChannelPolicy.CATEGORY_REMINDER, ordinary.category)
        assertFalse(ordinary.useFullScreenIntent)
    }

    @Test fun environmentReceiverMatchesAllSixSystemActionsAndUnlockFlag() {
        val expected = listOf(
            ReminderEnvironmentAction.BOOT_COMPLETED,
            ReminderEnvironmentAction.USER_UNLOCKED,
            ReminderEnvironmentAction.MY_PACKAGE_REPLACED,
            ReminderEnvironmentAction.TIMEZONE_CHANGED,
            ReminderEnvironmentAction.TIME_SET,
            ReminderEnvironmentAction.EXACT_ALARM_CHANGED,
        )
        for (action in expected) {
            assertTrue("expected sync for $action", ReminderEnvironmentAction.shouldSync(action))
        }
        assertTrue(ReminderEnvironmentAction.shouldCheckLockedBoot(ReminderEnvironmentAction.USER_UNLOCKED))
        assertTrue(ReminderEnvironmentAction.shouldCheckLockedBoot(ReminderEnvironmentAction.BOOT_COMPLETED))
        assertFalse(ReminderEnvironmentAction.shouldCheckLockedBoot(ReminderEnvironmentAction.TIMEZONE_CHANGED))
        assertFalse(ReminderEnvironmentAction.shouldCheckLockedBoot(ReminderEnvironmentAction.TIME_SET))
        assertFalse(ReminderEnvironmentAction.shouldCheckLockedBoot(ReminderEnvironmentAction.MY_PACKAGE_REPLACED))
        assertFalse(ReminderEnvironmentAction.shouldCheckLockedBoot(ReminderEnvironmentAction.EXACT_ALARM_CHANGED))
        assertFalse(ReminderEnvironmentAction.shouldSync("android.intent.action.AIRPLANE_MODE"))
        assertFalse(ReminderEnvironmentAction.shouldSync(null))
        assertNull(ReminderRowRules.rowLine(Reminder("r", 1, 0, Reminder.State.UNKNOWN, "t"), now, clock24))
    }
}
