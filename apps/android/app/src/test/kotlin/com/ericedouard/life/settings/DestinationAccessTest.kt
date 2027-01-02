package com.ericedouard.life.settings

import com.ericedouard.life.settings.DestinationAccess.State
import com.ericedouard.life.settings.DestinationAccessLine.Fix
import com.ericedouard.life.settings.phone.ComputerStepStage
import com.ericedouard.life.settings.phone.FinishStage
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** Regression case `destination-access-typed` (the iPhone's `DestinationAccessTests`). */
class DestinationAccessTest {
    private val google = json("""{"backend":"google","account":"nora@home.example"}""")
    private val reminders = "permission:reminders"

    private fun line(state: State, step: String? = null, value: JsonElement = google) =
        DestinationAccessLine.of("todoList", value, DestinationAccess(state, step))

    private fun access(part: String) = settingOf(
        """{"key":"todoList","label":"To-do list","section":"todosAndCalendar","isChanged":true,
            "caption":"Access denied. No list. Calendar allows edits."$part}""",
    ).destinationAccess

    @Test fun itDecodesAndNeverReadsTheCaption() {
        assertEquals(
            DestinationAccess(State.RemindersDenied, reminders),
            access(""","destinationAccess":{"state":"reminders_denied","openStep":"$reminders"}"""),
        )
        assertEquals(State.Unknown, access(""","destinationAccess":{"state":"a_newer_one"}""")?.state)
        assertNull(access(""))
    }

    @Test fun onlyGooglesOwnStatesOfferItsSignIn() {
        for (state in State.entries) {
            val fix = line(state, reminders)?.fix
            when (state) {
                State.GoogleSignIn, State.GoogleScope -> assertEquals(Fix.SignIn("nora@home.example"), fix)
                State.FullDiskAccess, State.RemindersMissing, State.RemindersDenied -> {
                    assertEquals(Fix.AtComputer(reminders), fix)
                    assertNull(line(state)?.fix)
                }
                else -> assertNull(fix)
            }
        }
        // No address to sign in to: none is guessed.
        assertNull(line(State.GoogleSignIn, value = json("""{"backend":"google"}"""))?.fix)
    }

    @Test fun readingNeverProvesAdding() {
        assertEquals(listOf(State.CalendarEditor), State.entries.filter { line(it)?.isWritable == true })
        assertFalse(line(State.Unknown)!!.isFlagged || line(State.Readable)!!.isFlagged)
    }

    @Test fun nothingChosenHasNoAccessToShow() {
        assertNull(line(State.Off))
        assertNull(line(State.Readable, value = JsonNull))
        assertEquals("Checking", DestinationAccessLine.of("todoList", google, null)?.detail)
    }

    /** The computer's Google step speaks for every account: its "done" never ends the sign-in of this one. */
    @Test fun aDoneGoogleStepStillAsksAgain() {
        val view = SettingsView(
            sections = emptyList(), settings = emptyList(),
            macSteps = listOf(MacStep("google", "Google", section = "host", status = MacStep.Status.Done, canOpen = true)),
        )
        assertEquals(FinishStage.State.Done, ComputerStepStage.of("google", view, isOutOfReach = false).state)
        assertEquals(FinishStage.State.Ask, ComputerStepStage.of("google", view, isOutOfReach = false, asksAgain = true).state)
    }
}
