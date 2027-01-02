package com.ericedouard.life.onboarding

import androidx.compose.runtime.Composable
import com.ericedouard.life.App
import com.ericedouard.life.FakePreferences
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.connector.LifeTokens
import com.ericedouard.life.maclink.MacLink
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.PairOffer
import com.ericedouard.life.pairing.PairingModel
import com.ericedouard.life.pairing.PairingStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests for S1b: first-pairing scan auto-connect (B227), interview ask (B39), and reopen after isPutOff. */
class SetupB227AndB39Test {
    private class DummyStep(override val id: String) : SetupStep {
        override val title = id
        override val lead = ""
        override fun isDone(app: App) = false
        @Composable override fun Content(app: App, leave: () -> Unit) = Unit
    }

    private val sampleLink = "life://pair?life=https%3A%2F%2Fhome.example&code=ABC123"

    @Test fun firstPairingScanAutoStartsOnlyWhenUnpairedAndRequested() {
        val prefs = FakePreferences()
        val store = PairingStore(prefs, FlipSeal(), left = {})
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val model = PairingModel(store, MacLink({ null }, now = { 0L }), scope, readThread = { null })

            // Pasted/external link (autoStartIfFirst = false) stays Confirming.
            assertTrue(model.offer(sampleLink, autoStartIfFirst = false))
            assertEquals(PairOffer.Phase.Confirming, model.offer?.phase)
            model.dismiss()

            // In-app scan when unpaired (autoStartIfFirst = true) starts pairing immediately (B227).
            assertTrue(model.offer(sampleLink, autoStartIfFirst = true))
            assertEquals(PairOffer.Phase.Pairing, model.offer?.phase)
            model.dismiss()

            // When already paired with voice server only, never auto-start without confirmation.
            store.pairing = Pairing("https://voice.example", "voice-token-1234567")
            assertTrue(model.offer(sampleLink, autoStartIfFirst = true))
            assertEquals(PairOffer.Phase.Confirming, model.offer?.phase)
            model.dismiss()

            // When already paired with Life, even an in-app scan asks confirmation first.
            store.save(
                LifeCredentials(
                    LifeEndpoint("https://home.example", "c", "https://home.example/t", "https://home.example/m"),
                    LifeTokens("a", "r", 1),
                    "pair-1",
                ),
            )
            assertTrue(model.offer(sampleLink, autoStartIfFirst = true))
            assertEquals(PairOffer.Phase.Confirming, model.offer?.phase)
            model.dismiss()
        } finally {
            scope.cancel()
        }
    }

    @Test fun reopenAfterPutOffClearsPutOffAndShowsSetupImmediately() {
        val prefs = FakePreferences()
        val store = SetupStore(prefs)
        val setup = Setup(
            listOf(DummyStep("notifications")),
            { store.record }, { store.record = it }, { false },
            { store.cursor }, { store.cursor = it },
        )
        setup.begin(on = "MACKEY_1")
        assertTrue(setup.isShowing)
        setup.dayStage = DayStage.Finale
        setup.isPutOff = true
        assertFalse(setup.isShowing)
        assertTrue(setup.record.isOpen)

        // Tapping "Set up your phone" in Settings immediately clears isPutOff and re-opens setup!
        setup.reopen()
        assertTrue(setup.isShowing)
        assertFalse(setup.isPutOff)
        assertEquals(DayStage.Intro, setup.dayStage)
    }

    @Test fun askInterviewReopensAndFinishClearsFlag() {
        val prefs = FakePreferences()
        val store = SetupStore(prefs)
        val setup = Setup(listOf(DummyStep("notifications")), { store.record }, { store.record = it }, { false })
        setup.finishInterview()
        assertTrue(setup.record.isInterviewDone)
        assertFalse(setup.isInterviewAsked)

        setup.askInterview()
        assertTrue(setup.isInterviewAsked)
        assertFalse(setup.record.isInterviewDone)

        setup.finishInterview()
        assertFalse(setup.isInterviewAsked)
        assertTrue(setup.record.isInterviewDone)
    }
}
