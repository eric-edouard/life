package com.ericedouard.life.dictation

import com.ericedouard.life.dictation.PhoneSpeechError.Why
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The iPhone's `AppleThenHostTests`. */
class PhoneThenComputerTest {
    private val his = DictationPairing("life-a", "voice-a")
    private val recording = Recording(ByteArray(40_000), his)
    private val asked = mutableListOf<Recording>()

    private fun ear(pairing: DictationPairing = his, says: suspend () -> String) = ComputerEar(pairing) {
        asked += it
        says()
    }

    private fun words(
        phone: suspend () -> Heard, computer: ComputerEar?, of: Recording = recording, waits: Long = 10_000,
    ) = runBlocking { PhoneThenComputer({ phone() }, computer, waits.milliseconds, waits.milliseconds).words(of) }

    private inline fun <reified T : Throwable> failing(block: () -> Unit): T {
        try {
            block()
        } catch (e: Throwable) {
            if (e is T) return e
            throw e
        }
        fail("Nothing thrown")
        throw AssertionError()
    }

    @Test fun `each failure of the phone asks the computer once with the same recording`() {
        for (why in Why.entries - Why.StillListening) {
            asked.clear()
            assertEquals("ciao", words({ throw PhoneSpeechError(why) }, ear { "ciao" }))
            assertSame(recording, asked.single())
        }
    }

    @Test fun `with no computer the phone's own word stands`() {
        assertEquals(Why.NoLanguage, failing<PhoneSpeechError> { words({ throw PhoneSpeechError(Why.NoLanguage) }, null) }.why)
        assertEquals("", words({ Heard("") }, null))
        assertEquals("je vous dreis", words({ Heard("je vous dreis", 0.3f) }, null))
    }

    @Test fun `a recording made under another pairing never goes to this computer`() {
        val another = ear(DictationPairing("life-b", "voice-b")) { "heard" }
        failing<PhoneSpeechError> { words({ throw PhoneSpeechError(Why.Failed) }, another) }
        assertEquals("", words({ Heard("") }, another))
        assertEquals("sure?", words({ Heard("sure?", 0.1f) }, another))
        failing<PhoneSpeechError> { words({ throw PhoneSpeechError(Why.Failed) }, another, Recording(ByteArray(40_000), null)) }
        assertTrue(asked.isEmpty())
    }

    @Test fun `words the phone is sure of, or doesn't doubt, never leave it`() {
        assertEquals("Book a table.", words({ Heard("Book a table.", 0.93f) }, ear { "unused" }))
        assertEquals("Book a table.", words({ Heard("Book a table.") }, ear { "unused" }))
        assertTrue(asked.isEmpty())
    }

    @Test fun `nothing heard asks the computer from a second on`() {
        assertEquals("", words({ Heard("") }, ear { "unused" }, Recording(ByteArray(31_998), his)))
        assertTrue(asked.isEmpty())
        assertEquals("Bonjour", words({ Heard(" ") }, ear { "Bonjour" }, Recording(ByteArray(32_000), his)))
    }

    @Test fun `doubtful words take the computer's, and stand when it brings none`() {
        val doubtful: suspend () -> Heard = { Heard("je vous dreis", 0.44f) }
        assertEquals("je voudrais", words(doubtful, ear { "je voudrais" }))
        assertEquals("je vous dreis", words(doubtful, ear { "" }))
        assertEquals("je vous dreis", words(doubtful, ear { throw ComputerSpeechError.NotReached() }))
        assertEquals("je vous dreis", words(doubtful, ear { awaitCancellation() }, waits = 30))
    }

    @Test fun `the computer's failure is told as its own`() {
        val phone: suspend () -> Heard = { throw PhoneSpeechError(Why.NoLanguage) }
        fun problem(says: suspend () -> String) =
            DictationProblem.of(failing<ComputerAskedError> { words(phone, ear(says = says), waits = 1_000) })
        assertEquals(DictationProblem.NotReached, problem { throw ComputerSpeechError.NotReached() })
        assertEquals(DictationProblem.NotReached, problem { awaitCancellation() })
        val refused = problem { throw ComputerSpeechError.Refused(502, "transcription_failed", "some of its words are missing") }
        assertEquals("Your computer could not write it: some of its words are missing.", refused.line)
    }

    @Test fun `a computer with no speech of its own leaves the phone's error`() {
        val busy = ear { throw ComputerSpeechError.Refused(503, "identity_busy", "the speech service is busy or off") }
        assertEquals(Why.LanguageMissing, failing<PhoneSpeechError> { words({ throw PhoneSpeechError(Why.LanguageMissing) }, busy) }.why)
    }

    @Test fun `a run he let go of never reaches the computer`() {
        failing<CancellationException> { words({ throw CancellationException() }, ear { "unused" }) }
        assertTrue(asked.isEmpty())
    }
}
