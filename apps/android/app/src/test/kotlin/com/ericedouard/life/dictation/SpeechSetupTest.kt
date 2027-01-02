package com.ericedouard.life.dictation

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.settings.SettingsView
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

    private fun read(models: String? = null, mode: String = "full", step: String? = null): SettingsView {
        val speech = models?.let { ""","speechModels":{"state":"$it","mode":"$mode"}""" }.orEmpty()
        val steps = step?.let { """{"id":"transcription","label":"A","section":"pendant","status":"$it","canOpen":true}""" }.orEmpty()
        return SettingsView.of(
            LifeAPI.json.parseToJsonElement("""{"sections":[],"settings":[],"macSteps":[$steps]$speech}""").jsonObject,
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
