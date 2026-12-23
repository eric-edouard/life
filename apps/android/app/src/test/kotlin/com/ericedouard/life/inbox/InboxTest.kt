package com.ericedouard.life.inbox

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.cards.rowLine
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.parseThread
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.ZoneId

class InboxTest {
    private val served = File("../../../fixtures/wire/life/read_life_conversation_draft.json").readText()

    @Test fun whatWaitsOnHimIsCountedAndListedUntilItIsAnswered() {
        val open = LifeAPI.parseThread(served)
        assertEquals(listOf("dec_000000000001"), open.waiting.map { it.ref })
        assertEquals(listOf("Waiting on you" to listOf("Ask Kit")), sectionsOf(open).map { (title, cards) -> title to cards.map { it.title } })
        val answered = LifeAPI.parseThread(served.replace("\"needs_you\"", "\"settled\""))
        assertEquals(emptyList<Any>(), answered.waiting)
        assertEquals(emptyList<Any>(), sectionsOf(answered))
    }

    /** The opening names cards older than the page of the thread it comes with. */
    @Test fun aCardOnlyTheOpeningHoldsIsListedToo() {
        // The served card, older and under another ref.
        val served = Json.parseToJsonElement(served).jsonObject["items"]!!.jsonArray.single().toString()
        val card = served.replace("dec_000000000001", "dec_000000000002").replace("\"Ask Kit\"", "\"Older\"")
        val page = LifeAPI.parseThread(
            """{"items":[],"opening":{"greeting":"Hi","asks":[$card,{"kind":"ask"}],"parts":[{"part":"questions","refs":["dec_000000000002","move:x"],"says":"Q"}]}}""",
        )
        assertEquals(listOf("Questions" to listOf("Older")), sectionsOf(page).map { (title, cards) -> title to cards.map { it.title } })
        assertEquals(emptyList<Any>(), page.waiting)
    }

    /** A row says how his answer stands before what the card asks, and a send that may have gone as a problem. */
    @Test fun aRowSaysHowHisAnswerStands() {
        val ask = LifeAPI.parseThread(served).waiting.single()
        val clock = HisClock(ZoneId.of("UTC"), true)
        val card = ask.card!!
        val given = AnswerRequest(ask.ref, listOf(card.options.first { it.outgoing }.id), card.cardVersion)
        assertEquals("Goes when your computer is back.", rowLine(ask, null, given, isQueued = true, unsureSends = emptyMap(), clock)?.words)
        assertEquals("Sending…", rowLine(ask, ActionState.Running(), given, isQueued = false, unsureSends = emptyMap(), clock)?.words)
        val unsure = rowLine(ask, ActionState.Failed(ActionFailure.of(CallError.TimedOut)), given, isQueued = false, unsureSends = emptyMap(), clock)!!
        assertTrue(unsure.words, unsure.isProblem && unsure.words.startsWith("May have gone."))
    }
}
