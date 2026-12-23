package com.ericedouard.life.voice

import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.dictation.DictationProblem
import com.ericedouard.life.dictation.DictationStartError
import com.ericedouard.life.voice.OwnerVoiceStatus.State
import com.ericedouard.life.voice.VoiceSample.Phase
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A sample of his voice, over a made-up microphone and computer. */
class VoiceSampleTest {
    private inner class Rig(scope: CoroutineScope) {
        var now = 0L
        var isRefused = false
        var computer: Any? = "home"
        var heard = ByteArray(12 * 32_000)
        var opensAt = CompletableDeferred(Unit)
        var closed = 0
        var ended: () -> Unit = {}
        var answer: suspend () -> OwnerVoiceStatus = { OwnerVoiceStatus(State.Ready, exemplars = 1) }
        val sent = mutableListOf<ByteArray>()
        val sample = VoiceSample(
            scope,
            open = { isWanted, ended ->
                opensAt.await()
                if (!isWanted()) throw DictationStartError(DictationProblem.NotStarted)
                this.ended = ended
                object : SampleMicrophone {
                    override fun level() = 0.1f
                    override suspend fun finish() = heard.also { closed++ }
                }
            },
            encode = { byteArrayOf(1, 2, 3) }, computer = { computer },
            teach = {
                sent += it
                answer()
            },
            isRefused = { isRefused }, clock = { now },
        )

        suspend fun listen() {
            sample.start()
            until { sample.phase == Phase.Listening }
        }

        suspend fun review() {
            listen()
            now += VoiceSample.ENOUGH
            sample.stopOrCancel()
            until { sample.phase is Phase.Review }
        }
    }

    private suspend fun until(condition: () -> Boolean) = withTimeout(30.seconds) { while (!condition()) delay(1) }

    private fun rig(test: suspend Rig.() -> Unit) = runBlocking {
        val work = Job()
        Rig(CoroutineScope(coroutineContext + work)).test()
        work.cancelAndJoin()
    }

    @Test fun `nothing leaves before his yes, then his computer gets it once and it is gone`() = rig {
        review()
        assertEquals(1, closed)
        delay(5)
        assertTrue(sent.isEmpty())
        sample.save()
        sample.save()
        until { sample.phase == Phase.Idle }
        assertArrayEquals(byteArrayOf(1, 2, 3), sent.single())
        assertNull(sample.note)
        sample.save()
        assertEquals("nothing is left to send", 1, sent.size)
    }

    @Test fun `stopped too soon it is dropped, and the microphone closes`() = rig {
        listen()
        now += VoiceSample.ENOUGH - 1
        sample.stopOrCancel()
        assertEquals(Phase.Idle, sample.phase)
        until { closed == 1 }
        assertNull(sample.note)
    }

    @Test fun `it ends by itself with enough to check, or says it stopped`() = rig {
        listen()
        ended()
        until { sample.phase is Phase.Review }
        heard = ByteArray(7 * 32_000)
        listen()
        ended()
        until { sample.phase == Phase.Idle }
        assertNotNull(sample.note)
        assertTrue(sent.isEmpty())
    }

    @Test fun `left while the microphone opens, it never listens`() = rig {
        opensAt = CompletableDeferred()
        sample.start()
        assertEquals(Phase.Opening, sample.phase)
        sample.discard()
        opensAt.complete(Unit)
        delay(10)
        assertEquals(Phase.Idle, sample.phase)
        assertFalse(sample.isRecording)
        assertNull(sample.note)
    }

    @Test fun `leaving the app ends a recording, never one he is checking`() = rig {
        listen()
        sample.interrupted()
        assertEquals(Phase.Idle, sample.phase)
        assertNotNull(sample.note)
        until { closed == 1 }
        review()
        sample.interrupted()
        assertTrue(sample.phase is Phase.Review)
        sample.discard()
        sample.save()
        delay(5)
        assertTrue("gone with the page", sent.isEmpty())
    }

    @Test fun `another computer paired since never gets it`() = rig {
        review()
        computer = "another"
        sample.save()
        delay(5)
        assertTrue(sent.isEmpty())
        assertEquals(Phase.Idle, sample.phase)
        assertNotNull(sample.note)
    }

    @Test fun `what his computer didn't take stays to send again`() = rig {
        review()
        answer = { throw LifeError.Unreachable }
        sample.save()
        until { sample.phase is Phase.Review }
        assertNotNull(sample.note)
        answer = { OwnerVoiceStatus(State.Busy) }
        sample.save()
        until { sent.size == 2 && sample.phase is Phase.Review }
        answer = { OwnerVoiceStatus(State.Retry) }
        sample.save()
        until { sample.phase == Phase.Idle }
        assertTrue(sample.note!!.startsWith("Life needs more"))
    }

    @Test fun `a refused microphone opens nothing`() = rig {
        isRefused = true
        sample.start()
        assertEquals(Phase.Refused, sample.phase)
    }

    @Test fun `the time to go`() {
        assertEquals("Listening, 10 seconds to go", VoiceSample.line(0))
        assertEquals("Listening, 1 second to go", VoiceSample.line(9_999))
        assertEquals("Listening. Stop when you like.", VoiceSample.line(VoiceSample.ENOUGH))
        assertEquals("Listening. Stop when you like.", VoiceSample.line(15_000))
    }

    @Test fun `how far his voice is`() {
        assertEquals("Read a few lines, and Life knows you.", OwnerVoiceStatus(State.Needed).standing)
        assertEquals("1 sample. 2 more and Life knows your voice.", OwnerVoiceStatus(State.Ready, 1).standing)
        assertEquals("3 samples", OwnerVoiceStatus(State.Ready, 3).standing)
        assertNull("an older computer counts none", OwnerVoiceStatus(State.Ready).standing)
        val cannot = OwnerVoiceStatus(State.Unavailable, takesRecordings = false)
        assertTrue("Life’s setup" in cannot.standing!!)
        assertFalse(cannot.canRecord)
        assertFalse(OwnerVoiceStatus(State.Needed, takesRecordings = false).canRecord)
        assertTrue(OwnerVoiceStatus(State.Needed).canRecord)
    }
}
