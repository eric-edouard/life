package com.ericedouard.life.settings

import com.ericedouard.life.settings.DestinationAccess.State
import com.ericedouard.life.settings.DestinationAccessLine.Fix
import com.ericedouard.life.settings.phone.ComputerSystem
import com.ericedouard.life.settings.phone.DraftSignIn
import com.ericedouard.life.settings.phone.resolveStepSheetStage
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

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

    /** Regression case `destination-access-one-answer`: "Access unverified" stood above what the computer had checked. */
    @Test fun aChosenDestinationSaysItsAccessOnce() {
        fun setting(key: String, value: String) = settingOf(
            """{"key":"$key","label":"One","section":"todosAndCalendar","isChanged":true,"caption":"Access unverified.","value":$value,
                "info":{"title":"One","what":"What","effect":"Dates only","default":"Off"}}""",
        )
        for (key in DestinationAccessLine.keys) {
            val chosen = setting(key, """{"account":"nora@home.example"}""")
            assertNull(DestinationAccessLine.lead(chosen, chosen.value, hasAbout = true))
            assertEquals("Dates only", DestinationAccessLine.lead(chosen, chosen.value, hasAbout = false))
            // Just picked or turned off: the caption is still of the value before.
            assertNull(DestinationAccessLine.lead(chosen, JsonNull, hasAbout = true))
            val off = setting(key, "null")
            assertNull(DestinationAccessLine.lead(off, chosen.value, hasAbout = true))
            assertEquals("Access unverified.", DestinationAccessLine.lead(off, off.value, hasAbout = true))
        }
        val other = setting("pastCalendar", """{"account":"nora@home.example"}""")
        assertEquals("Access unverified.", DestinationAccessLine.lead(other, other.value, hasAbout = true))
    }

    /** Regression case `destination-access-alarm-zone`: the zone stood in the caption alone, beside an unchecked access. */
    @Test fun aRemindersListKeepsItsAlarmZone() {
        val chosen = settingOf(
            """{"key":"todoList","label":"One","section":"todosAndCalendar","isChanged":true,"reminderZone":"America/New_York",
                "caption":"Timed alarms. America/New_York. Access unverified.","value":{"backend":"reminders"},
                "info":{"title":"One","what":"What","effect":"Dates and alarms.","default":"Off"}}""",
        )
        val zone = "Timed alarms ring in America/New York time."
        assertEquals(zone, DestinationAccessLine.lead(chosen, chosen.value, hasAbout = true))
        assertEquals("Dates and alarms. $zone", DestinationAccessLine.lead(chosen, chosen.value, hasAbout = false))
        // Another app just picked: the zone is of the one before.
        assertNull(DestinationAccessLine.lead(chosen, google, hasAbout = true))
    }

    /** The server's own list (`server_enums.json`): a state added there fails here instead of reading as unknown. */
    @Test fun itsStatesAreTheServers() {
        val sent = json(File("../../../fixtures/wire/life/server_enums.json").readText()).jsonObject
            .getValue("enums").jsonObject.getValue("DestinationAccess.State").jsonArray.map { it.text }
        assertEquals(sent.toSet(), State.entries.map { Json.encodeToJsonElement(State.serializer(), it).text }.toSet())
    }

    /** The computer's Google step speaks for every account: its "done" never ends the sign-in of this one. */
    @Test fun aDoneGoogleStepStillAsksAgain() {
        val view = SettingsView(
            sections = emptyList(), settings = emptyList(),
            macSteps = listOf(MacStep("google", "Google", section = "host", status = MacStep.Status.Done, canOpen = true)),
        )
        fun resolved(asksAgain: Boolean, draft: DraftSignIn? = null) = resolveStepSheetStage(
            "google", view, isOutOfReach = false, hasOpened = false, isRepair = false, didNotHold = false,
            system = ComputerSystem.Mac, isOpening = false, asksAgain = asksAgain, draftSignIn = draft,
        )
        assertEquals("Open it on my computer", resolved(asksAgain = true).buttonLabel)
        assertNull(resolved(asksAgain = true).back)
        // Anywhere else in Settings it is done, and a refused mail keeps its way back.
        assertEquals("Done", resolved(asksAgain = false).buttonLabel)
        assertEquals("Back to the draft", resolved(asksAgain = false, DraftSignIn("nora@home.example")).back)
    }
}
