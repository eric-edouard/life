package com.ericedouard.life.settings

import com.ericedouard.life.connector.LifeAPI
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SettingsDepthTest {
    @Test fun alertThingMapsToTheRightArea() {
        assertEquals(SettingsArea.Phone, SettingsAlert.Offline.thing)
        assertEquals(SettingsArea.Phone, SettingsAlert.SignedOut("whatsapp", "WhatsApp").thing)
        assertEquals(SettingsArea.Pendant, SettingsAlert.PendantFull.thing)
        assertEquals(SettingsArea.Computer, SettingsAlert.BackupStopped.thing)
        assertEquals(SettingsArea.Computer, SettingsAlert.AccessGone.thing)
        assertEquals(SettingsArea.Computer, SettingsAlert.OutOfReach.thing)
    }

    @Test fun accountShareLineMatchesHealthOrder() {
        fun share(name: String, left: Double?) = AccountShare(name, name, listOf(AccountShare.Job.Memory), left)
        assertNull(AccountShare.line(emptyList()))
        assertNull(AccountShare.line(listOf(share("Claude", null))))
        assertEquals("Claude is used up", AccountShare.line(listOf(share("Claude", 0.0), share("Codex", 0.8))))
        assertEquals("Partly unknown", AccountShare.line(listOf(share("Claude", 0.8), share("Codex", null))))
        assertEquals("Almost used up", AccountShare.line(listOf(share("Claude", 0.1))))
        assertEquals("Plenty left", AccountShare.line(listOf(share("Claude", 0.5))))
    }

    @Test fun privacySummaryCountsRecipientsOrStaysHonestWhenUnread() {
        val view = wireSettings()
        assertNull(view.privacySummary(agents = null, isPushed = false) { it.value })
        val agents = RegisteredAgents(agents = emptyList(), agentService = RegisteredAgents.Service.On)
        val summary = view.privacySummary(agents, isPushed = false) { it.value }
        assertTrue(summary == "Partly unknown" || summary!!.contains("service"))
    }

    @Test fun skippableFindsOnlyLeftSkippableStepsAtPlace() {
        val view = SettingsView(
            sections = emptyList(),
            settings = emptyList(),
            setupSteps = listOf(
                ListedSetupStep("backup", "Backup", "Safe copy", ListedSetupStep.State.Needed, isSkippable = true, macStep = "backup"),
                ListedSetupStep("ai", "AI", "Memory", ListedSetupStep.State.Needed, isSkippable = false, macStep = "ai"),
                ListedSetupStep("interview", "Interview", "Knows you", ListedSetupStep.State.Unknown, isSkippable = true),
            ),
        )
        assertEquals(listOf("backup"), ListedSetupStep.skippable(Landing.ComputerStep("backup"), view, emptyMap()).map { it.id })
        assertTrue(ListedSetupStep.skippable(Landing.ComputerStep("ai"), view, emptyMap()).isEmpty())
        assertEquals(
            listOf("interview"),
            ListedSetupStep.skippable(Landing.Page(SettingsPath.ComputerSetup), view, mapOf("interview" to false)).map { it.id },
        )
    }

    @Test fun computerStateSaysUnknownInsteadOfClaimingAwakeOrLost() {
        assertEquals("State unknown", ComputerState.of(null, isReached = true, isAsleep = false).line(isReached = true))
        assertEquals("Not connected", ComputerState.of(null, isReached = false, isAsleep = false).line(isReached = false))
        assertNull(ComputerState.of(null, isReached = null, isAsleep = false).line(isReached = null))
        assertEquals("Asleep", ComputerState.of(null, isReached = true, isAsleep = true).line(isReached = true))
    }

    @Test fun voiceUnavailableDistinguishesVoiceServerSilence() {
        val voice = LifeAPI.json.decodeFromString<Setting>(
            """{"key":"voice.speakers","label":"Speakers","section":"voice","isChanged":false,"isUnavailable":true}""",
        )
        val other = Setting(
            key = "other", given = "Other", section = "general",
            default = JsonPrimitive(true), isChanged = false,
        )
        assertTrue(voice.isUnavailable)
        assertTrue(voice.isVoiceUnavailable)
        assertTrue(other.isUnavailable)
        assertFalse(other.isVoiceUnavailable)
    }

    @Test fun computerSetupSummaryReportsStoppedUnknownAndLeft() {
        val stopped = SettingsView(
            sections = emptyList(),
            settings = emptyList(),
            macSteps = listOf(
                MacStep("a", "A", section = "host", status = MacStep.Status.Broken, canOpen = true),
                MacStep("b", "B", section = "host", status = MacStep.Status.Done, canOpen = true),
            ),
        )
        val summary = ComputerSetupSummary.of(stopped)
        assertEquals("1 step stopped working", summary.summary)
        assertTrue(summary.hasStopped)
        assertEquals(listOf(ComputerSetupSummary.Mark.Stopped, ComputerSetupSummary.Mark.Done), summary.marks)

        val unknown = ComputerSetupSummary.of(
            SettingsView(sections = emptyList(), settings = emptyList(), macSteps = listOf(MacStep("a", "A", section = "host", status = MacStep.Status.Unknown, canOpen = true))),
        )
        assertEquals("Partly unknown", unknown.summary)
        assertFalse(unknown.hasStopped)
    }
}
