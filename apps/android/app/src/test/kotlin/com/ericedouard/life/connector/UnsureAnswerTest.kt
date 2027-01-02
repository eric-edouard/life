package com.ericedouard.life.connector

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.LifeActions
import com.ericedouard.life.answers.MemoryRecords
import com.ericedouard.life.answers.answer
import com.ericedouard.life.answers.card
import com.ericedouard.life.answers.option
import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.connector.FakeLife.Companion.cutOff
import com.sun.net.httpserver.HttpExchange
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.answers.answerRequestForOwner

/** A send Life gave no answer to, from the tap to the wire and back: the errors are the ones the app really makes. */
class UnsureAnswerTest {
    private val life = FakeLife()
    private val card = card("""[{"id":"send","label":"Send","outgoing":true}]""", """"draft":{"to":"Kit","channel":"whatsapp","text":"Hi"}""")

    @After fun stop() = life.close()

    /** His Send while Life answers as `mcp` does: how it ended, and whether Send may go again. */
    private fun send(mcp: (HttpExchange, String) -> Unit): ActionFailure = runBlocking {
        val held = life.pair()
        val client = MCPClient(FakeLife.Memory(held), actionIdleMillis = 300)
        life.mcp = mcp
        val answers = Answers(
            call = { request, key, pairingId, onProgress -> LifeAPI(client, pairingId).answerRequestForOwner(request, key, onProgress) },
            MemoryRecords(), { held.pairingId }, this, { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled }, pause = {},
        )
        val tap = card.answer(card.option("send"))!!
        answers.answer(tap, card, DRAWN_DRAFT_FIELDS)!!.join()
        val state = answers.states.value.getValue(card.ref) as ActionState.Failed
        assertEquals(DraftDelivery.MayHaveGone(0), DraftDelivery.of(state))
        assertNull(answers.answer(tap, card, DRAWN_DRAFT_FIELDS))
        state.failure
    }

    private fun progress(body: String): String {
        val token = Regex("\"progressToken\":\"([^\"]+)\"").find(body)!!.groupValues[1]
        return """data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"$token","message":"{\"step\":\"handed\"}"}}""" + "\n\n"
    }

    @Test fun anAnswerThatTimesOutLeavesOnce() {
        val beforeHeaders = send { exchange, _ -> with(life) { exchange.hang() } }
        assertEquals(1, life.bodies.size)
        val afterProgress = send { exchange, body -> with(life) { exchange.hang(progress(body)) } }
        assertEquals(2, life.bodies.size)
        for (failure in listOf(beforeHeaders, afterProgress)) {
            assertEquals("timedOut", failure.kind)
            assertTrue(failure.mayHaveHappened)
            assertFalse(failure.canTryAgain)
        }
    }

    @Test fun anAnswerCutOffRepeatsAsTheSameTap() {
        val failure = send { exchange, _ -> exchange.cutOff(5000, ": hi\n\n", "text/event-stream") }
        assertEquals("dropped", failure.kind)
        assertEquals(LifeActions.TRIES, life.bodies.size)
        assertEquals(1, life.bodies.indices.map { life.meta(it)["life/answerKey"]!!.jsonPrimitive.content }.toSet().size)
    }

    /** Closed before a byte of an answer, or a proxy's page: the computer had the request, so it may have gone. */
    @Test fun anAnswerLostBeforeItsFirstByteMayHaveGone() {
        val lost = send { exchange, _ -> exchange.close() }
        assertEquals("dropped", lost.kind)
        val proxied = send { exchange, _ -> with(FakeLife) { exchange.answer(502) } }
        assertTrue(lost.mayBeLost && proxied.mayBeLost)
    }

    /** A read runs nothing: silence is his computer out of reach, as ever. */
    @Test fun aReadIsNeverUnsure() = runBlocking {
        val held = life.pair()
        life.mcp = { exchange, _ -> with(life) { exchange.hang() } }
        val error = runCatching { MCPClient(FakeLife.Memory(held), actionIdleMillis = 300).call(held.pairingId, "read_day") {} }.exceptionOrNull()
        assertTrue(error is LifeError.Unreachable)
    }
}
