package com.ericedouard.life.settings

import com.ericedouard.life.connector.LifeAPI
import java.io.File
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SettingsHomeTest {
    private val nothing = SettingsView(sections = emptyList(), settings = emptyList())
    private fun step(id: String, status: MacStep.Status) = MacStep(id, id, section = "host", status = status, canOpen = true)
    private val signedOut = listOf(Integration("network:line", "LINE", "messaging", needsSignIn = true, canReconnectFromPhone = true))

    @Test fun theProblemThatMattersMostLeads() {
        fun kind(outOfReach: String?, view: SettingsView?, all: List<Integration>?) = SettingsProblem.first(outOfReach, view, all)?.kind
        val broken = nothing.copy(macSteps = listOf(step("backup", MacStep.Status.Broken)))
        assertEquals(SettingsProblem.Kind.OutOfReach, kind("Your computer cannot be reached.", broken, signedOut))
        assertEquals(SettingsProblem.Kind.Backup, kind(null, broken, signedOut))
        assertEquals("Fix backup", SettingsProblem.first(null, broken, null)!!.fix!!.button)
        val none = nothing.copy(macSteps = listOf(step("backup", MacStep.Status.Needed)))
        assertEquals("No backup yet", SettingsProblem.first(null, none, null)!!.title)
        // A step under way, or one whose state Life couldn't tell, is no problem of his.
        for (status in listOf(MacStep.Status.Waiting, MacStep.Status.Unknown, MacStep.Status.Done)) {
            assertNull(kind(null, nothing.copy(macSteps = listOf(step("backup", status))), emptyList()))
        }
        val messages = SettingsProblem.first(null, nothing, signedOut)!!
        assertEquals(SettingsProblem.Fix.Page(SettingsPath.ReconnectNetwork("line", "LINE"), "Reconnect"), messages.fix)
        assertNull("only its own page on the computer signs it in", kind(null, nothing, signedOut.map { it.copy(canReconnectFromPhone = null) }))
        val awake = Setting(key = "host.neverSleep", given = "x", section = "host", value = JsonPrimitive(true), isChanged = true)
        val sleepy = nothing.copy(settings = listOf(awake), hostPower = SettingsView.HostPower("needsGrant"))
        assertEquals(SettingsProblem.Kind.Sleep, kind(null, sleepy, emptyList()))
        assertNull(kind(null, null, signedOut))
    }

    @Test fun allGoodIsSaidOnlyOnceEverythingWasRead() {
        assertEquals("All good", SettingsProblem.calmTitle(nothing, emptyList(), isReading = false))
        val short = nothing.copy(unread = 2)
        assertEquals("2 parts of Settings couldn’t be read", SettingsProblem.calmTitle(short, emptyList(), isReading = false))
        assertEquals("One moment", SettingsProblem.calmTitle(nothing, null, isReading = true))
        assertEquals("Unknown right now", SettingsProblem.calmTitle(null, emptyList(), isReading = false))
    }

    @Test fun lifesOwnConnectionsRead() {
        val all: List<Integration> =
            LifeAPI.json.decodeFromString(File("../../../fixtures/wire/life/read_integrations.json").readText())
        assertTrue(all.any { it.group == "messaging" && it.network != null })
    }

    @Test fun aSwitchThatWaitsForTheComputerSaysItsStep() {
        val on = Setting(key = "voice.listensToCalls", given = "x", section = "host", value = JsonPrimitive(true), isChanged = true)
        val view = nothing.copy(settings = listOf(on), macSteps = listOf(step("computer_screen", MacStep.Status.Waiting)))
        assertEquals("computer_screen", view.missingStep(on, JsonPrimitive(true))?.id)
        assertNull(view.missingStep(on, JsonPrimitive(false)))
        assertNull("not known", view.missingStep(on, null))
        assertNull(view.copy(macSteps = listOf(step("computer_screen", MacStep.Status.Done))).missingStep(on, JsonPrimitive(true)))
    }

    @Test fun aPendantsSettingsShowOnlyWithOne() {
        val view = wireSettings()
        assertTrue(view.listed.any { it.key == "phone.pendantLight" })
        val without = view.copy(
            settings = view.settings.map { if (it.key == PhoneSettings.NO_PENDANT) it.copy(value = JsonPrimitive(true)) else it },
        )
        assertTrue(without.listed.none { it.needs == "pendant" } && without.listed.any { it.key == "engine" })
        assertEquals(setOf("phone.messagingRows", "phone.siri"), (view.settings - view.listed.toSet()).map { it.key }.toSet())
    }

    /** The areas' lines on the home, from what Life holds; one it can't tell says nothing. */
    @Test fun eachAreaSaysHowItIsSetNow() {
        val view = wireSettings()
        fun line(area: SettingsArea) = view.homeLine(area) { it.value }
        assertEquals("Auto appearance, haptics on", line(SettingsArea.Phone))
        assertEquals("Life reads 11 sources", line(SettingsArea.Privacy))
        assertEquals("Claude, $25 a month at most", line(SettingsArea.AiUsage))
        assertEquals(
            "Claude, no spending limit",
            view.homeLine(SettingsArea.AiUsage) { if (it.key == SettingsMap.SPENDING_LIMIT) JsonNull else it.value },
        )
        for (area in SettingsArea.entries - SettingsArea.Automation) assertNull("$area", view.homeLine(area) { null })
    }

    @Test fun severalReadAsOneSayWhatIsSet() {
        val view = wireSettings()
        assertNull("one Life can't tell", lineOf(asRead(SettingsMap.pendantAlerts.mapNotNull(view::setting))))
        val alerts = SettingsMap.pendantAlerts.mapNotNull(designSettings()::setting)
        assertEquals("Low battery, full storage, upload", lineOf(asRead(alerts)))
        assertNull("one whose change was lost", lineOf(asRead(alerts) + (alerts[0] to null)))
        assertEquals("Off", lineOf(alerts.associateWith { JsonPrimitive(0) }))
        assertEquals("Not set", lineOf(asRead(listOf("appointmentsCalendar", "pastCalendar").mapNotNull(view::setting))))
    }

    private fun asRead(settings: List<Setting>) = settings.associateWith { it.value }

    @Test fun thePhonesOwnSettingsFollowLifeAndAMissingOneKeepsThePhones() {
        val read = PhoneSettings().followed(designSettings())
        assertEquals(
            PhoneSettings(
                PhoneSettings.Appearance.Dark, PhoneSettings.MessagingRows.Person, isHapticsOn = true, pendantLight = 35,
                isPendantLightOff = read.isPendantLightOff, pendantBatteryWarning = 20, pendantStorageWarning = 80, hasNoPendant = false,
            ),
            read,
        )
        // An older computer that holds none of them; the light is never sent from what is only remembered.
        assertEquals(read.copy(pendantLight = null, isPendantLightOff = null), read.followed(nothing))
    }
}
