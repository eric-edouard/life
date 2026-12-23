package com.ericedouard.life.dictation

import com.ericedouard.life.dictation.Dictation.Phase
import java.io.IOException
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** The iPhone's `DictationTests`, over a made-up microphone and computer that each wait for the test. */
class DictationTest {
    @get:Rule val folder = TemporaryFolder()

    private class Opened(val run: OpeningRun) {
        val lets = CompletableDeferred<Unit>()
    }

    private class Asked(val recording: Recording) {
        val answer = CompletableDeferred<String>()
    }

    private inner class Rig(scope: CoroutineScope, keeps: Boolean, answersWithin: Duration, isOnPhone: Boolean) {
        var now = 0L
        var isRefused = false
        var sound = ByteArray(40_000)
        var closes: () -> Unit = {}
        val opens = mutableListOf<Opened>()
        val asks = mutableListOf<Asked>()
        var opened = 0
        var closed = 0
        val recordings = if (keeps) DictationRecordings(folder.root) else null

        fun destination(isOnPhone: Boolean = false, asks: MutableList<Asked> = this.asks) = DictationDestination(isOnPhone, open = { run ->
            val it = Opened(run).also(opens::add)
            it.lets.await()
            if (!run.isWanted) throw DictationStartError(DictationProblem.NotStarted)
            opened++
            val waiting = recordings?.begin(DictationMode.Computer, "ask", null)
            object : OpenMicrophone {
                override val recordingId = waiting?.id
                override val pairing = null
                override fun level() = 0.1f
                override suspend fun finish(): Recording {
                    closed++
                    waiting?.let { recordings!!.sound(it.id).writeBytes(sound) }
                    closes()
                    return Recording(sound, null)
                }
            }
        }, words = { Asked(it).also(asks::add).answer.await() })

        val dictation = Dictation(scope, destination(isOnPhone), recordings, { isRefused }, { now }, answersWithin)

        suspend fun listen() {
            dictation.start()
            until { opens.lastOrNull()?.lets?.complete(Unit); dictation.phase == Phase.Listening }
            now += 1000
        }

        /** Listens, stops, and waits for the words to be asked. */
        suspend fun ask(): Asked {
            val before = asks.size
            listen()
            dictation.stop()
            until { asks.size > before }
            return asks.last()
        }

        suspend fun fails(error: Exception = ComputerSpeechError.NotReached()) {
            ask().answer.completeExceptionally(error)
            until { dictation.problem != null }
        }
    }

    private suspend fun until(condition: () -> Boolean) = withTimeout(30.seconds) { while (!condition()) delay(1) }

    private fun rig(
        keeps: Boolean = true, answersWithin: Duration = 30.seconds, isOnPhone: Boolean = false,
        test: suspend Rig.() -> Unit,
    ) = runBlocking {
        val work = Job()
        Rig(CoroutineScope(coroutineContext + work), keeps, answersWithin, isOnPhone).test()
        work.cancelAndJoin()
    }

    @Test fun `words land once, and their recording goes only when the field has them`() = rig {
        ask().answer.complete("the keys")
        until { dictation.landed != null }
        val landed = dictation.landed!!
        assertEquals("the keys", landed.words)
        assertFalse(landed.shouldSend)
        assertEquals(1, recordings!!.waiting().size)
        dictation.confirm(landed)
        assertTrue(recordings.waiting().isEmpty())
        assertNull(dictation.landed)
        assertEquals(1, closed)
    }

    @Test fun `a run let go while the microphone opens closes once and its words land`() = rig {
        dictation.tap()
        assertEquals(Phase.Starting, dictation.phase)
        dictation.tap()
        assertEquals(Phase.Writing, dictation.phase)
        until { opens.size == 1 }
        opens[0].lets.complete(Unit)
        until { asks.size == 1 }
        asks[0].answer.complete("the keys")
        until { dictation.landed?.words == "the keys" }
        assertEquals(1, closed)
    }

    @Test fun `cancelled while the microphone opens, it never does`() = rig {
        dictation.tap()
        dictation.tap()
        dictation.cancel()
        until { opens.size == 1 }
        opens[0].lets.complete(Unit)
        delay(20)
        assertEquals(0, opened)
        assertEquals(Phase.Rest, dictation.phase)
        assertNull(dictation.problem)
    }

    @Test fun `a microphone that opened for a run already gone is closed, with nothing kept`() = rig {
        var isClosed = false
        dictation.route(DictationDestination(false, open = {
            delay(20)
            val waiting = recordings!!.begin(DictationMode.Computer, "ask", null)
            object : OpenMicrophone {
                override val recordingId = waiting.id
                override val pairing = null
                override fun level() = 0f
                override suspend fun finish(): Recording {
                    isClosed = true
                    recordings.sound(waiting.id).writeBytes(sound)
                    return Recording(sound, null)
                }
            }
        }, words = { error("nothing is asked") }))
        dictation.start()
        delay(1)
        dictation.suspend()
        until { isClosed }
        delay(5)
        assertTrue(recordings!!.waiting().isEmpty())
    }

    @Test fun `under half a second closes at once and asks nothing`() = rig {
        listen()
        now = dictation.startedAt + 499
        dictation.stop()
        assertEquals(Phase.Rest, dictation.phase)
        until { closed == 1 }
        assertTrue(asks.isEmpty())
        assertNull(dictation.problem)
        listen()
        now = dictation.startedAt + 500
        dictation.stop()
        until { asks.size == 1 }
    }

    @Test fun `a cancelled run's words never land and the next one's do`() = rig {
        val first = ask()
        dictation.cancel()
        val second = ask()
        first.answer.complete("old words")
        second.answer.complete("new words")
        until { dictation.landed != null }
        assertEquals("new words", dictation.landed!!.words)
    }

    @Test fun `it stops on its own and the same recording goes again`() = rig {
        listen()
        opens[0].run.ended()
        until { asks.size == 1 }
        asks[0].answer.completeExceptionally(ComputerSpeechError.NotReached())
        until { dictation.problem == DictationProblem.NotReached }
        assertTrue(dictation.hasRecording)
        dictation.tryAgain()
        until { asks.size == 2 }
        assertSame(asks[0].recording, asks[1].recording)
        asks[1].answer.completeExceptionally(ComputerSpeechError.Refused(502, "transcription_failed", ""))
        until { dictation.problem == DictationProblem.NotWrittenSaved }
        dictation.tryAgain()
        until { asks.size == 3 }
        assertEquals("one microphone for all of it", 1, closed)
        opens[0].run.ended()
        assertEquals("an old run's end stops nothing", Phase.Writing, dictation.phase)
    }

    @Test fun `a refused microphone says so and opens nothing`() = rig {
        isRefused = true
        dictation.tap()
        assertEquals(DictationProblem.Refused, dictation.problem)
        assertEquals(Phase.Rest, dictation.phase)
        assertFalse(dictation.hasRecording)
        assertTrue(opens.isEmpty())
    }

    @Test fun `an answer that never comes ends, its recording kept`() {
        rig(answersWithin = 50.milliseconds) {
            ask()
            until { dictation.problem == DictationProblem.NotReached }
            assertTrue(dictation.hasRecording)
        }
        rig(answersWithin = 50.milliseconds, isOnPhone = true) {
            ask()
            until { dictation.problem == DictationProblem.PhoneSilent }
        }
    }

    @Test fun `a timeout inside the asking never leaves it writing`() = rig {
        dictation.route(DictationDestination(false, destination().open, words = { withTimeout(1.milliseconds) { delay(10_000) }; "" }))
        listen()
        dictation.stop()
        until { dictation.problem != null }
        assertEquals(Phase.Rest, dictation.phase)
        assertTrue(dictation.hasRecording)
    }

    @Test fun `Send whose microphone never opened leaves the next run unsent`() = rig {
        dictation.start()
        dictation.send()
        assertTrue(dictation.isSending)
        until { opens.size == 1 }
        opens[0].lets.completeExceptionally(DictationStartError(DictationProblem.Busy))
        until { dictation.problem == DictationProblem.Busy }
        assertFalse(dictation.isSending)
        ask().answer.complete("later words")
        until { dictation.landed != null }
        assertFalse(dictation.landed!!.shouldSend)
    }

    @Test fun `Send sends the words that landed, and never a field no words came for`() = rig {
        listen()
        dictation.send()
        until { asks.size == 1 }
        asks[0].answer.complete("hello")
        until { dictation.landed != null }
        assertTrue(dictation.landed!!.shouldSend)
        dictation.confirm(dictation.landed!!)
        listen()
        dictation.send()
        until { asks.size == 2 }
        asks[1].answer.complete(" ")
        until { dictation.problem == DictationProblem.NotWrittenSaved }
        assertNull(dictation.landed)
        assertFalse(dictation.isSending)
    }

    @Test fun `nothing written keeps the recording, a quick stop only rests`() = rig {
        ask().answer.complete(" ")
        until { dictation.problem == DictationProblem.NotWrittenSaved }
        assertNull(dictation.landed)
        assertEquals("a second he spoke is never dropped in silence", 1, recordings!!.waiting().size)
        dictation.cancel()
        sound = ByteArray(15_998)
        ask().answer.complete("")
        until { dictation.phase == Phase.Rest }
        assertNull(dictation.problem)
        assertTrue(recordings.waiting().isEmpty())
    }

    @Test fun `another choice takes over nothing of what was said before it`() = rig {
        fails()
        val asksOfNew = mutableListOf<Asked>()
        dictation.route(destination(asks = asksOfNew))
        assertNull(dictation.problem)
        dictation.tryAgain()
        val under = ask0(asksOfNew)
        assertEquals(1, asks.size)
        assertEquals(1, asksOfNew.size)
        // Also while it is being asked again.
        dictation.route(destination())
        under.answer.complete("too late")
        delay(20)
        assertNull(dictation.landed)
        assertEquals("both wait on disk", 2, recordings!!.waiting().size)
    }

    private suspend fun Rig.ask0(of: List<Asked>): Asked {
        listen()
        dictation.stop()
        until { of.isNotEmpty() }
        return of.last()
    }

    @Test fun `leaving keeps the recording, and it is offered without being sent`() = rig {
        listen()
        dictation.suspend()
        until { closed == 1 }
        val waiting = recordings!!.waiting().single()
        dictation.offer(waiting, recordings.read(waiting.id)!!)
        assertEquals(DictationProblem.NotWrittenSaved, dictation.problem)
        assertTrue(dictation.hasRecording)
        assertTrue(asks.isEmpty())
        dictation.tryAgain()
        until { asks.size == 1 }
        asks[0].answer.complete("recovered")
        until { dictation.landed != null }
        assertEquals(1, recordings.waiting().size)
        dictation.confirm(dictation.landed!!)
        assertTrue(recordings.waiting().isEmpty())
    }

    @Test fun `dropping a run leaves an earlier recording he said nothing about`() = rig {
        fails()
        val earlier = recordings!!.waiting().single()
        listen()
        dictation.cancel()
        until { closed == 2 }
        assertEquals(listOf(earlier), recordings.waiting().filter { it.id == earlier.id })
        dictation.offer(earlier, recordings.read(earlier.id)!!)
        dictation.cancel()
        assertNull(recordings.read(earlier.id))
        dictation.tryAgain()
        delay(5)
        assertEquals("nothing left to try", 1, asks.size)
    }

    @Test fun `a microphone that failed to close offers what is on disk`() {
        rig {
            closes = { throw IOException("a hole") }
            listen()
            dictation.stop()
            until { dictation.problem == DictationProblem.NotWrittenSaved }
            assertTrue(dictation.hasRecording)
            assertTrue(asks.isEmpty())
        }
        rig(keeps = false) {
            closes = { throw IOException("a hole") }
            listen()
            dictation.stop()
            until { dictation.problem == DictationProblem.NotWritten }
            assertFalse(dictation.hasRecording)
        }
    }

    @Test fun `the bars follow the loudness of their moment`() = rig {
        assertEquals(0f, Dictation.barOf(0f, 0f))
        assertEquals(0f, Dictation.barOf(0.001f, 0f), 1e-4f)
        assertEquals(0.5f, Dictation.barOf(0.01f, 0f), 1e-4f)
        assertEquals(1f, Dictation.barOf(0.1f, 0f), 1e-4f)
        assertEquals(0.5f, Dictation.barOf(0f, 1f), 1e-4f)
        listen()
        until { dictation.levels.isNotEmpty() }
        assertEquals(1f, dictation.levels.last(), 1e-4f)
        assertNotNull(withTimeoutOrNull(5.seconds) { until { dictation.levels.size > 1 } })
    }

    @Test fun `what is heard live is only read, and goes as the whole recording's words land`() = rig {
        var closes = 0
        var hearings = 0
        val live = object : LiveEar {
            override suspend fun words(): String? = when (hearings++) {
                0 -> null
                1 -> throw ComputerSpeechError.NotReached()
                else -> "part"
            }
            override fun close() { closes++ }
        }
        dictation.route(destination().let { DictationDestination(false, it.open, it.words, live = { live }) })
        listen()
        until { dictation.live == "part" }
        assertNull(dictation.landed)
        dictation.send()
        until { asks.size == 1 && closes == 1 }
        val heard = hearings
        delay(300)
        assertEquals("nothing more is heard once he stopped", heard, hearings)
        assertEquals("it stays in sight meanwhile", "part", dictation.live)
        asks[0].answer.complete("the whole sentence")
        until { dictation.landed != null }
        assertEquals("the whole sentence" to "", dictation.landed!!.words to dictation.live)
        dictation.confirm(dictation.landed!!)
        listen()
        until { dictation.live == "part" }
        dictation.cancel()
        assertEquals("", dictation.live)
        until { closes == 2 }
    }
}
