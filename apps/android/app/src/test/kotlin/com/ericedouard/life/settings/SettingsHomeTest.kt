package com.ericedouard.life.settings

import com.ericedouard.life.connector.LifeAPI
import java.io.File
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.phone.PhoneSettings
import com.ericedouard.life.settings.privacy.listed
import com.ericedouard.life.settings.phone.pendantLight

class SettingsHomeTest {
    private val nothing = SettingsView(sections = emptyList(), settings = emptyList())
    private fun step(id: String, status: MacStep.Status) = MacStep(id, id, section = "host", status = status, canOpen = true)

    @Test fun lifesOwnConnectionsRead() {
        val all: List<Integration> =
            LifeAPI.json.decodeFromString(File("../../../fixtures/wire/life/read_integrations.json").readText())
        assertTrue(all.any { it.group == "messaging" && it.network != null })
    }

    @Test fun aSwitchThatWaitsForTheComputerSaysItsStep() {
        val on = Setting(key = "screen.remembersWords", given = "x", section = "host", value = JsonPrimitive(true), isChanged = true)
        val view = nothing.copy(settings = listOf(on), macSteps = listOf(step("computer_screen", MacStep.Status.Waiting)))
        assertEquals("computer_screen", view.missingStep(on, JsonPrimitive(true))?.id)
        assertNull(view.missingStep(on, JsonPrimitive(false)))
        assertNull("not known", view.missingStep(on, null))
        assertNull(view.copy(macSteps = listOf(step("computer_screen", MacStep.Status.Done))).missingStep(on, JsonPrimitive(true)))
    }

    @Test fun aPendantsSettingsShowOnlyWithOne() {
        val view = wireSettings()
        val none = com.ericedouard.life.pendant.ReportedPendant.Place.None
        assertTrue(view.listed(none).any { it.key == "phone.pendantLight" })
        val without = view.copy(
            settings = view.settings.map { if (it.key == PhoneSettings.NO_PENDANT) it.copy(value = JsonPrimitive(true)) else it },
        )
        assertTrue(without.listed(none).none { it.needs == "pendant" } && without.listed(none).any { it.key == "engine" })
        assertTrue(without.listed(com.ericedouard.life.pendant.ReportedPendant.Place.Here).any { it.key == "phone.pendantLight" })
        assertEquals(setOf("phone.messagingRows", "phone.siri", PhoneSettings.NO_PENDANT), (view.settings - view.listed(none).toSet()).map { it.key }.toSet())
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
        assertNull("unavailable upload alert makes the combined line unknown", lineOf(asRead(SettingsMap.pendantAlerts.mapNotNull(view::setting))))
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
