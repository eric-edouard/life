package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.ai.AccountShare
import com.ericedouard.life.settings.phone.ComputerSetupSummary
import com.ericedouard.life.settings.phone.ComputerState
import com.ericedouard.life.settings.phone.ComputerSystem
import com.ericedouard.life.settings.phone.FinishStage
import com.ericedouard.life.settings.agents.RegisteredAgents
import com.ericedouard.life.settings.phone.resolveStepSheetStage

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
        val agents = RegisteredAgents(agents = emptyList(), agentService = RegisteredAgents.Service.Ok)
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

    @Test fun skipSetupStepIsolatesPairingDuringRequestAndUndo() = runBlocking {
        FakeLife().use { lifeA ->
            FakeLife().use { lifeB ->
                val arrived = CountDownLatch(1)
                val release = CountDownLatch(1)
                val writesOnB = mutableListOf<String>()
                val credsA = lifeA.pair()
                val credsB = lifeB.pair()
                val memory = FakeLife.Memory(credsA)
                val client = MCPClient(memory)

                lifeA.mcp = { ex, body ->
                    if (body.contains("change_setting")) {
                        arrived.countDown()
                        release.await()
                    }
                    val text = if (body.contains("read_settings")) {
                        """{"sections":[],"settings":[{"key":"setupSkipped","label":"Skipped","section":"host","isChanged":false,"value":[]}]}"""
                    } else "{}"
                    ex.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":false,"content":[{"type":"text","text":${kotlinx.serialization.json.Json.encodeToString(text)}}]}}""")
                }
                lifeB.mcp = { ex, body ->
                    writesOnB += body
                    ex.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":false,"content":[{"type":"text","text":"{}"}]}}""")
                }

                val model = SettingsModel({ memory.held?.let { LifeAPI(client, it.pairingId) } }, this)
                val inFlight = async(Dispatchers.IO) {
                    model.skipSetupStep("backup", isSkipped = true, expectedPairingId = credsA.pairingId)
                }
                assertTrue(
                    "Skip request did not reach lifeA",
                    withContext(Dispatchers.IO) { arrived.await(5, TimeUnit.SECONDS) },
                )

                // Re-pair to lifeB while Skip on lifeA is in flight.
                memory.held = credsB
                release.countDown()
                assertEquals(SettingsModel.SkipResult.PairingChanged, inFlight.await())

                // Undo carrying credsA's pairingId must be a no-op against lifeB.
                assertEquals(
                    SettingsModel.SkipResult.PairingChanged,
                    model.skipSetupStep("backup", isSkipped = false, expectedPairingId = credsA.pairingId),
                )
                assertTrue("lifeB must never receive Skip or Undo from lifeA", writesOnB.isEmpty())
            }
        }
    }

    @Test fun specializedStageUnknownReturnsNullButtonWithoutCrash() {
        val resolved = resolveStepSheetStage(
            stepId = "backup",
            view = null,
            isOutOfReach = false,
            hasOpened = false,
            isRepair = false,
            didNotHold = false,
            system = ComputerSystem.Mac,
            isOpening = false,
        )
        assertEquals(FinishStage.State.Unknown, resolved.state)
        assertNull(resolved.buttonLabel)
    }

    @Test fun stepRowOpensCompletedStepsDirectlyAndUnfinishedInSheet() {
        assertEquals(StepRowAction.OpenDirectly, stepRowAction(MacStep("pair", "Pair", section = "host", status = MacStep.Status.Done, canOpen = true)))
        assertEquals(StepRowAction.OpenSheet, stepRowAction(MacStep("pair", "Pair", section = "host", status = MacStep.Status.Needed, canOpen = true)))
        assertEquals(StepRowAction.OpenSheet, stepRowAction(MacStep("pair", "Pair", section = "host", status = MacStep.Status.Broken, canOpen = true)))
        assertEquals(StepRowAction.OpenSheet, stepRowAction(MacStep("pair", "Pair", section = "host", status = MacStep.Status.Waiting, canOpen = true)))
    }

    @Test fun supportedSwitchesAreEditableInRow() {
        val screenCapture = Setting(
            key = "phone.composerScreenCapture", given = "Screen capture", section = "phone",
            control = SettingControl(SettingControl.Kind.Switch), value = JsonPrimitive(true), isChanged = false,
        )
        val supported = Setting(
            key = "phone.haptics", given = "Haptics", section = "phone",
            control = SettingControl(SettingControl.Kind.Switch), value = JsonPrimitive(true), isChanged = false,
        )
        assertTrue(isEditableInRow(screenCapture, JsonPrimitive(true)))
        assertTrue(isEditableInRow(supported, JsonPrimitive(true)))
    }

    @Test fun replaceListItemMatchesOriginalValueOnConcurrentMutation() {
        val original = JsonPrimitive("beta")
        // Concurrent prepend shifts index 1 -> 2: replaces "beta", never "alpha" or "zero".
        val shifted = JsonArray(listOf(JsonPrimitive("zero"), JsonPrimitive("alpha"), JsonPrimitive("beta")))
        assertEquals(
            JsonArray(listOf(JsonPrimitive("zero"), JsonPrimitive("alpha"), JsonPrimitive("beta-2"))),
            replaceListItem(shifted, original, "beta-2", indexHint = 1),
        )
        // Concurrent removal of original item returns null instead of overwriting a neighbor.
        val removed = JsonArray(listOf(JsonPrimitive("zero"), JsonPrimitive("alpha")))
        assertNull(replaceListItem(removed, original, "beta-2", indexHint = 1))
    }
}
