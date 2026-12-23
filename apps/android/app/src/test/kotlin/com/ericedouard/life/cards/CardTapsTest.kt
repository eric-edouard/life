package com.ericedouard.life.cards

import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.MemoryRecords
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.RequestThreadItem.State
import com.ericedouard.life.answers.ScriptedCall
import com.ericedouard.life.answers.clock24
import com.ericedouard.life.answers.t0
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.ThreadPage
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** A button on a card's notification: what it answers, once, and what it says when it answers nothing. */
class CardTapsTest {
    private var pairing: String? = "mac"
    private val shade = Shade()
    private val call = ScriptedCall({ """{"ref":"dec_1","kind":"agent question"}""" })
    private val options = """[{"id":"yes","label":"Yes"},{"id":"no","label":"No"}]"""
    private val checked = """[{"id":"confirm","label":"It's me","verifiesOwner":true},{"id":"decline","label":"Not me"}]"""
    private val open = ask("dec_1", options = options)

    private fun CoroutineScope.taps(read: suspend () -> ThreadPage) = CardTaps(
        Answers(call, MemoryRecords(), { pairing }, this, { OwnerCheck.Outcome.NotPassed("Not asked here") }, { HostUnlock.Outcome.Cancelled }, now = { t0 }, pause = {}),
        { pairing }, read, shade, { clock24 },
    )

    private fun tap(action: String, version: String = "v1") = CardTap("mac", "dec_1", version, action)
    private fun said(now: RequestThreadItem, tap: CardTap, typed: String? = null): String {
        runBlocking { taps { page(now) }.answer(tap, typed) }
        return shade.said.last().run { "$word $line" }
    }

    @Test fun `an answer goes once, for the version shown, and says how it went in its place`() {
        assertEquals("Done Done", said(open, tap("option:yes")))
        assertEquals(listOf(AnswerRequest("dec_1", listOf("yes"), "v1")), call.requests)
        assertEquals("Answering…", shade.said.first().word)
    }

    @Test fun `his own words go to the asker`() {
        said(open, tap("reply"), typed = " Friday ")
        assertEquals("Friday", call.requests.single().note)
    }

    @Test fun `Later goes whatever the card says now`() {
        said(ask("dec_1", "v2"), tap("later"))
        assertEquals(listOf(AnswerRequest.later("dec_1")), call.requests)
    }

    @Test fun `nothing goes for a card that changed, closed, left or needs the app, and his words are kept`() {
        assertEquals("Not done It changed. Open Life to answer it.\nYou wrote: “Friday”", said(ask("dec_1", "v2", options = options), tap("reply"), "Friday"))
        assertTrue("no longer waits" in said(ask("dec_1", options = options, state = State.SETTLED), tap("option:yes")))
        assertTrue("no longer waits" in said(ask("dec_2"), tap("option:yes")))
        assertEquals("Not sent. Open Life to answer it.", said(open, tap("send")))
        for (action in listOf("option:confirm", "option:decline", "reply")) {
            assertEquals(action, "Not done Open Life to answer it.", said(ask("dec_1", options = checked), tap(action)))
        }
        assertTrue(call.requests.isEmpty())
    }

    @Test fun `a computer out of reach gets nothing, and he is told`() {
        runBlocking { taps { throw LifeError.Unreachable }.answer(tap("option:yes")) }
        assertEquals("Not done", shade.said.last().word)
        assertTrue(call.requests.isEmpty())
    }

    @Test fun `another pairing's notification does nothing, nor one whose pairing ends meanwhile`() {
        runBlocking { taps { page(open) }.answer(tap("option:yes").copy(pairingId = "old")) }
        assertTrue(shade.said.isEmpty())
        runBlocking { taps { pairing = "new"; page(open) }.answer(tap("option:yes")) }
        assertEquals(1, shade.said.size)
        assertTrue(call.requests.isEmpty())
    }

    @Test fun `a second tap while the first is on its way does nothing`() = runBlocking {
        val read = CompletableDeferred<ThreadPage>()
        val taps = taps { read.await() }
        val first = launch(start = CoroutineStart.UNDISPATCHED) { taps.answer(tap("option:yes")) }
        taps.answer(tap("option:yes"))
        read.complete(page(open))
        first.join()
        assertEquals(1, call.requests.size)
    }
}
