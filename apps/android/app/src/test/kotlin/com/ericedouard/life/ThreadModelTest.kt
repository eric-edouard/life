package com.ericedouard.life

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ThreadModelTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val client = MCPClient(store)
    private val api = { store.held?.let { LifeAPI(client, it.pairingId) } }
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name").readText()

    @After fun stop() = life.close()

    /** The answer keys `answer_request_for_owner` was sent with, in order. */
    private fun answerKeys() = life.bodies.indices.filter { "\"answer_request_for_owner\"" in life.bodies[it] }
        .map { life.meta(it)["life/answerKey"]!!.jsonPrimitive.content }

    @Test fun aRetryAfterTheScreenWasMadeAgainIsTheSameTap() {
        life.mcp = { exchange, _ -> exchange.answer(502) }
        runBlocking { ThreadModel(api, store, this).answer("dec_000000000001", "send") }
        // The activity is made again (a rotation, a restart): a new model, the keys kept where they were.
        life.mcp = null
        life.answer = { tool -> fixture(if (tool == "answer_request_for_owner") "answer_request_for_owner_sent.json" else "read_life_conversation.json") }
        runBlocking { ThreadModel(api, store, this).answer("dec_000000000001", "send") }
        val (first, retry) = answerKeys()
        assertEquals(first, retry)
        // Answered: the key goes, and his next tap is a new one.
        assertTrue(store.keys.isEmpty())
    }

    @Test fun pairingAgainDropsWhatTheLastPairingHad() {
        lateinit var model: ThreadModel
        runBlocking {
            model = ThreadModel(api, store, this)
            life.answer = { fixture("read_life_conversation_draft.json") }
            model.refresh()
            assertNotNull(model.page)
            // He pairs again while the old pairing's answer is on its way, and Life says it was not sent.
            val new = life.pair()
            life.answer = { tool ->
                if (tool == "answer_request_for_owner") store.save(new)
                fixture(if (tool == "answer_request_for_owner") "answer_request_for_owner_not_sent.json" else "read_life_conversation_draft.json")
            }
            model.answer("dec_000000000001", "send")
        }
        // Nothing of the old pairing shows under the new one: not its failure, not its thread.
        assertTrue(model.answering.isEmpty())
        assertNull(model.page)
        // A read under way when he pairs again is dropped too.
        val newer = life.pair()
        life.answer = { tool ->
            store.save(newer)
            fixture("read_life_conversation_draft.json")
        }
        runBlocking { model.refresh() }
        assertNull(model.page)
    }
}
