package com.ericedouard.life.thread

import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.AiOverview
import com.ericedouard.life.settings.ai.AskLifeReadiness
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** The iPhone's `FailedAskSetupStepTests`. */
class FailedAskSetupStepTest {
    private val on = AiOverview.User("Claude", instanceId = "claude")

    private fun settings(ask: AiOverview.User, agents: MacStep.Status? = MacStep.Status.Done, memory: String = "Claude") = SettingsView(
        sections = emptyList(), settings = emptyList(),
        macSteps = listOfNotNull(agents?.let { MacStep("agents", "AI accounts", section = "agents", status = it, canOpen = true) }),
        aiOverview = AiOverview(AiOverview.Memory(memory), askLife = ask, agents = AiOverview.User("Off")),
    )

    private fun failedAsk(action: String?, code: String? = null, more: String = "", words: String = "What is left?"): ThreadEntry {
        val named = action?.let { ""","failureAction":"$it"""" }.orEmpty()
        val entry = ThreadEntry.of(
            wireJson.decodeFromString<WireEntry>("""{"id":5,"at":"2026-01-01T10:00:00Z","words":"$words","error":"Why"$named$more}"""), "row",
        )
        return if (code == null) entry else entry.copy(code = code)
    }

    private fun step(ask: ThreadEntry, now: AskLifeReadiness, wasMissing: Boolean = true, hasRead: Boolean = true, isLatest: Boolean = true) =
        FailedAskSetupStep.of(ask, now, wasMissing, hasRead, isLatest)

    @Test fun askLifeReadinessComesFromDeclaredStateNeverFromWords() {
        assertEquals(AskLifeReadiness.Unknown, AskLifeReadiness.of(null))
        for ((setup, expected) in listOf(
            "needed" to AskLifeReadiness.NeedsSetup, "paused" to AskLifeReadiness.Paused, "later" to AskLifeReadiness.Unknown,
        )) assertEquals("$setup", expected, AskLifeReadiness.of(settings(AiOverview.User("Off", setup = setup))))
        // What it runs on is a label: its words declare nothing, memory AI missing or not.
        for (words in listOf("Off", "Not set", "No account")) {
            for (memory in listOf("Claude", "Not set up")) {
                val unproven = settings(AiOverview.User(words), memory = memory)
                assertEquals(words, AskLifeReadiness.Unknown, AskLifeReadiness.of(unproven))
                assertNull(MainSessionPillPresentation.offTitle(unproven))
            }
            assertEquals(words, AskLifeReadiness.Ready, AskLifeReadiness.of(settings(on.copy(effective = words))))
        }
        assertEquals(AskLifeReadiness.NeedsAccount, AskLifeReadiness.of(settings(on.copy(hasNoAccount = true))))
        assertEquals(AskLifeReadiness.Ready, AskLifeReadiness.of(settings(on)))
        assertEquals(AskLifeReadiness.Unknown, AskLifeReadiness.of(settings(on.copy(isUnready = true))))
        for (unproven in MacStep.Status.entries - MacStep.Status.Done + null) {
            assertEquals("$unproven", AskLifeReadiness.Unknown, AskLifeReadiness.of(settings(on, agents = unproven)))
        }
    }

    @Test fun aMissingSetupOpensSetupUntilTheComputerProvesItDone() {
        val ask = failedAsk(FailureAction.SET_UP_AI)
        // Setup closed or cancelled, or the computer out of reach since: the same button, and nothing asked again.
        for (wasMissing in listOf(true, false)) {
            for (now in AskLifeReadiness.entries - AskLifeReadiness.Ready - AskLifeReadiness.Paused) {
                assertEquals(FailedAskSetupStep.SetUpAi, step(ask, now, wasMissing))
            }
            // Set up while the app was closed: the first read that says ready is enough, the refusal said it was missing.
            assertEquals(FailedAskSetupStep.Again, step(ask, AskLifeReadiness.Ready, wasMissing))
        }
        assertNull(step(ask, AskLifeReadiness.Ready, isLatest = false))
        assertNull(step(failedAsk(FailureAction.SET_UP_AI, more = ""","pressId":"press-1"""", words = ""), AskLifeReadiness.Ready))
    }

    @Test fun onlyAKnownPauseOpensAutomation() {
        val ask = failedAsk(null, code = AskCode.SERVICE_OFF)
        for (now in AskLifeReadiness.entries) {
            val expected = if (now == AskLifeReadiness.Paused) FailedAskSetupStep.Automation else FailedAskSetupStep.Again
            assertEquals("$now", expected, step(ask, now, wasMissing = false))
            assertNull(step(ask, now, isLatest = false))
        }
    }

    @Test fun aMissingChoiceOpensAiUsageThenAsksAgain() {
        val ask = failedAsk(FailureAction.AGENTS_SETTINGS)
        for (now in AskLifeReadiness.entries - AskLifeReadiness.Ready - AskLifeReadiness.Paused) {
            assertEquals(FailedAskSetupStep.AiUsage, step(ask, now))
        }
        assertEquals(FailedAskSetupStep.Again, step(ask, AskLifeReadiness.Ready))
        // A model that is gone, say: the account was never missing, so ready proves nothing.
        assertEquals(FailedAskSetupStep.AiUsage, step(ask, AskLifeReadiness.Ready, wasMissing = false))
        assertNull(step(ask, AskLifeReadiness.Ready, isLatest = false))
    }

    /** The cause is called over only on a read since the failure that says ready; anything else keeps Life's own words. */
    @Test fun aCauseIsOverOnlyOnANewReadThatSaysReady() {
        for ((ask, words) in listOf(
            failedAsk(FailureAction.SET_UP_AI) to "AI is set up now. You can ask again.",
            failedAsk(FailureAction.AGENTS_SETTINGS) to "Ask Life has an AI account now. You can ask again.",
            failedAsk(null, code = AskCode.SERVICE_OFF) to "Automatic work is on now. You can ask again.",
        )) {
            fun isOver(now: AskLifeReadiness, wasMissing: Boolean = true, hasRead: Boolean = true) =
                FailedAskSetupStep.isRepaired(ask, now, wasMissing, hasRead)
            assertEquals(listOf(AskLifeReadiness.Ready), AskLifeReadiness.entries.filter { isOver(it) })
            assertFalse(isOver(AskLifeReadiness.Ready, hasRead = false))
            // Ready never proves that a missing choice was what stopped it.
            assertEquals(ask.action != FailureAction.AGENTS_SETTINGS, isOver(AskLifeReadiness.Ready, wasMissing = false))
            assertEquals(words, FailedAskSetupStep.repairedWords(ask))
        }
    }

    /** Turned off since it failed for something else: Automation, whether or not what it lacked was repaired before. */
    @Test fun aPauseSinceOpensAutomationOnlyOnANewRead() {
        for ((action, before) in listOf(
            FailureAction.SET_UP_AI to FailedAskSetupStep.SetUpAi, FailureAction.AGENTS_SETTINGS to FailedAskSetupStep.AiUsage,
        )) {
            val ask = failedAsk(action)
            for (wasMissing in listOf(true, false)) {
                assertEquals(FailedAskSetupStep.Automation, step(ask, AskLifeReadiness.Paused, wasMissing))
                // Held from before it failed: its own reason and step stay.
                assertEquals(before, step(ask, AskLifeReadiness.Paused, wasMissing, hasRead = false))
                assertFalse(FailedAskSetupStep.isRepaired(ask, AskLifeReadiness.Paused, wasMissing, hasRead = true))
            }
            assertEquals(
                listOf(AskLifeReadiness.Paused), AskLifeReadiness.entries.filter { FailedAskSetupStep.isPausedSince(ask, it, hasRead = true) },
            )
            assertFalse(FailedAskSetupStep.isPausedSince(ask, AskLifeReadiness.Paused, hasRead = false))
            // On again: the same ask waits for his tap.
            assertEquals(FailedAskSetupStep.Again, step(ask, AskLifeReadiness.Ready))
            assertNull(step(ask, AskLifeReadiness.Paused, isLatest = false))
        }
        // Refused for the pause itself: its own words already say so.
        assertFalse(FailedAskSetupStep.isPausedSince(failedAsk(null, code = AskCode.SERVICE_OFF), AskLifeReadiness.Paused, hasRead = true))
    }

    @Test fun anOutageOffersNoSetup() {
        for (now in AskLifeReadiness.entries) assertNull(step(failedAsk(null, code = AskCode.SERVICE_UNREACHABLE), now))
    }

    @Test fun aPauseIsNeverCalledMissingSetup() {
        // Memory AI was never set up either: still a pause.
        val paused = settings(AiOverview.User("Off", setup = "paused"), memory = "Not set up")
        assertEquals("Automatic work is off", MainSessionPillPresentation.offTitle(paused))
        assertEquals("Automatic work is off", MainSessionPillPresentation.of(status = null, settings = paused).modelTitle)
        assertEquals("Offline", MainSessionPillPresentation.of(status = null, settings = paused, isOutOfReach = true).modelTitle)
        val needed = settings(AiOverview.User("Off", setup = "needed"))
        assertEquals("AI not set up", MainSessionPillPresentation.of(status = null, settings = needed).modelTitle)
        // A reason only a newer computer knows is neither, and no model's name.
        val later = settings(AiOverview.User("Off", setup = "later"))
        assertEquals("Model unavailable", MainSessionPillPresentation.of(status = null, settings = later).modelTitle)
        for (view in listOf(paused, needed, later)) assertFalse(MainSessionPillPresentation.canStartFirstConversation(null, view))
    }
}
