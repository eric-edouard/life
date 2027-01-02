package com.ericedouard.life.dictation

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.phone.SpeechFailureStep
import com.ericedouard.life.settings.phone.SpeechSetupStep
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** "Speech isn’t set up" leads to the step that is really left, and back to the same recording (iOS `SpeechSetupTests`). */
class SpeechSetupTest {
    private val pcm = ByteArray(32_000) { 7 }

    private fun read(models: String? = null, mode: String? = "full", step: String? = null, granted: Boolean = false): SettingsView {
        val named = mode?.let { ""","mode":"$it"""" }.orEmpty()
        val speech = models?.let { ""","speechModels":{"state":"$it"$named}""" }.orEmpty()
        val consent = """{"key":"voice.speechModelsConsent","label":"A","section":"pendant","value":$granted,"isChanged":$granted}"""
        val steps = step?.let { """{"id":"transcription","label":"A","section":"pendant","status":"$it","canOpen":true}""" }.orEmpty()
        return SettingsView.of(
            LifeAPI.json.parseToJsonElement("""{"sections":[],"settings":[$consent],"macSteps":[$steps]$speech}""").jsonObject,
        )
    }

    @Test fun itOpensTheStepThatIsLeft() {
        assertEquals(SpeechSetupStep.Models, SpeechSetupStep.of(read("needs_consent", step = "needed")))
        assertEquals(SpeechSetupStep.Models, SpeechSetupStep.of(read("needs_consent", step = "done")))
        assertEquals(SpeechSetupStep.AtComputer(isRepair = false), SpeechSetupStep.of(read(step = "needed")))
        assertEquals(SpeechSetupStep.AtComputer(isRepair = false), SpeechSetupStep.of(read(step = "waiting")))
        assertEquals(SpeechSetupStep.AtComputer(isRepair = true), SpeechSetupStep.of(read(step = "broken")))
    }

    @Test fun whatIsNotMissingIsNeverSetUp() {
        assertNull(SpeechSetupStep.of(null))
        assertNull(SpeechSetupStep.of(read()))
        for (step in listOf("done", "unknown")) assertNull(SpeechSetupStep.of(read(step = step)))
        for (state in listOf("downloading", "failed", "ready")) assertNull(SpeechSetupStep.of(read(state, step = "done")))
        // Only who speaks is missing there, not the words.
        assertNull(SpeechSetupStep.of(read("needs_consent", mode = "recognition", step = "done")))
    }

    /** With Recordings off the `transcription` step stays needed, and full speech writes a field's words all the same. */
    @Test fun fullSpeechNeverAsksForRecordings() {
        for (step in listOf("needed", "waiting", "broken", "done")) {
            assertEquals(SpeechSetupStep.Models, SpeechSetupStep.of(read("needs_consent", step = step)))
            for (state in listOf("downloading", "ready", "failed")) {
                assertNull("$state, $step", SpeechSetupStep.of(read(state, step = step, granted = true)))
            }
        }
    }

    /** Knowing who speaks writes no words: the step is still what is missing. */
    @Test fun recognitionAloneIsNotSpeech() {
        val atComputer = SpeechSetupStep.AtComputer(isRepair = false)
        for (state in listOf("needs_consent", "downloading", "ready", "failed")) {
            assertEquals(atComputer, SpeechSetupStep.of(read(state, mode = "recognition", step = "needed", granted = true)))
        }
        assertEquals(atComputer, SpeechSetupStep.of(read("off", mode = null, step = "needed", granted = true)))
    }

    /** An older computer names no mode once he said yes. Without his yes, nothing says its speech is on the way. */
    @Test fun anOlderComputerNeverTrapsHimInSetup() {
        for (state in listOf("downloading", "ready", "failed")) {
            assertNull(state, SpeechSetupStep.of(read(state, mode = null, step = "needed", granted = true)))
            assertEquals(
                SpeechSetupStep.AtComputer(isRepair = false),
                SpeechSetupStep.of(read(state, mode = null, step = "needed")),
            )
        }
    }

    @Test fun speechThatFailedOffersOnlyWhatHisTapCanDo() {
        fun step(mode: String?, step: String?, granted: Boolean) =
            SpeechFailureStep.of(read("failed", mode = mode, step = step, granted = granted))
        for (mode in listOf("full", "recognition")) {
            // Recordings off leaves the step needed: it isn't what failed.
            assertEquals(SpeechFailureStep.TryAgain, step(mode, "needed", granted = true))
            assertEquals(SpeechFailureStep.CheckAgain, step(mode, "needed", granted = false))
        }
        // Windows installs it from its step, and names no mode until then.
        assertEquals(SpeechFailureStep.SetUp(isRepair = false), step(null, "needed", granted = false))
        assertEquals(SpeechFailureStep.SetUp(isRepair = true), step(null, "broken", granted = false))
        assertEquals(SpeechFailureStep.CheckAgain, step(null, "done", granted = false))
        assertEquals(SpeechFailureStep.CheckAgain, step(null, "needed", granted = true))
        assertEquals(SpeechFailureStep.CheckAgain, SpeechFailureStep.of(null))
    }

    /** Back from Android's Settings, the line goes only once the microphone is allowed, and nothing records by itself. */
    @Test fun aRefusalLiftedInSettingsNoLongerShowsAndOpensNothing() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var refused = true
            var opened = 0
            val dictation = Dictation(
                scope = scope,
                begin = { opened++; DictationRun(level = { 0.2f }, finish = { pcm }) },
                transcribe = { Dictation.Written("Bonjour") },
                isPermissionRefused = { refused },
                sampleEveryMs = Long.MAX_VALUE,
            )
            dictation.start()
            dictation.recheckPermission()
            assertEquals(Dictation.Problem.Refused, dictation.state.value.problem)
            refused = false
            dictation.recheckPermission()
            assertNull(dictation.state.value.problem)
            assertFalse(dictation.state.value.isRefused)
            assertEquals(Dictation.Phase.Rest, dictation.state.value.phase)
            assertEquals(0, opened)
            dictation.markUnsure()
            dictation.recheckPermission()
            assertEquals("another line stays", Dictation.Problem.Unsure, dictation.state.value.problem)
        } finally {
            scope.cancel()
        }
    }

    @Test fun unreadSettingsKeepTheReasonAndTryAgain() {
        val off = Dictation.Problem.HostOff(pcm)
        assertFalse(off.offersSetup(isLeft = null))
        assertEquals("Speech isn’t set up\nYour recording is saved.", off.shownLine(isLeft = null))
        assertEquals("Try again", off.fixLabel)
    }

    @Test fun onlyAComputerWithNoSpeechIsOfferedIt() {
        val off = Dictation.Problem.HostOff(pcm)
        assertTrue(off.offersSetup(isLeft = true))
        assertEquals("Speech isn’t set up\nYour recording is saved.", off.shownLine(isLeft = true))
        for (problem in listOf(
            Dictation.Problem.NotReached(pcm), Dictation.Problem.HostNotReady(pcm), Dictation.Problem.HostFailed("no", pcm),
            Dictation.Problem.LocalUnavailable(pcm), Dictation.Problem.NothingHeard(pcm), Dictation.Problem.NotWrittenRetry(pcm),
            Dictation.Problem.Refused,
        )) {
            assertFalse(problem.offersSetup(isLeft = true))
            assertEquals(problem.line, problem.shownLine(isLeft = true))
        }
        assertFalse(off.offersSetup(isLeft = false))
        assertEquals("Not written yet\nYour recording is saved.", off.shownLine(isLeft = false))
    }

    /** Nothing is asked again and no microphone opens until his tap, which sends the same recording. */
    @Test fun backFromSetupTheSameRecordingGoesAgainOnHisTap() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val heard = mutableListOf<ByteArray>()
            var opened = 0
            val dictation = Dictation(
                scope = scope,
                begin = { opened++; DictationRun(level = { 0.2f }, finish = { pcm }) },
                transcribe = {
                    heard += it
                    if (heard.size < 3) throw DictationHostFailure(DictationServerError(503, "transcription_off", "off"))
                    Dictation.Written("Bonjour", isFromHost = true)
                },
                isPermissionRefused = { false },
                sampleEveryMs = Long.MAX_VALUE,
                retryWaitMs = { 1L },
            )
            dictation.start()
            dictation.pause()
            // Cancelled, or still at it: Life waits.
            delay(60L)
            assertEquals(1, heard.size)
            assertEquals(Dictation.Problem.HostOff(pcm), dictation.state.value.problem)
            // Still blocked: the same recording, still saved.
            dictation.fix {}
            assertEquals(2, heard.size)
            assertEquals(Dictation.Problem.HostOff(pcm), dictation.state.value.problem)
            dictation.fix {}
            val landed = dictation.state.value.landed!!
            assertEquals("Bonjour", landed.words)
            assertFalse(landed.sends)
            assertTrue(heard.size == 3 && heard.all { it.contentEquals(pcm) })
            assertEquals(1, opened)
        } finally {
            scope.cancel()
        }
    }
}
