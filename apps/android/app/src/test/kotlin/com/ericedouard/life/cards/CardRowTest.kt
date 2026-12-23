package com.ericedouard.life.cards

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.parseThread
import com.ericedouard.life.thread.ThreadTimeline
import com.ericedouard.life.thread.setupLineOf
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.ZoneId

class CardRowTest {
    private val served = File("../../../fixtures/wire/life/read_life_conversation_draft.json").readText()

    private fun page(vararg cards: String) = LifeAPI.parseThread("""{"items":[${cards.joinToString(",")}]}""")

    private fun card(ref: String, group: String, waits: Boolean, state: String = "needs_you") =
        """{"kind":"ask","ref":"$ref","state":"$state","isOpen":true,"requestForOwner":{"ref":"$ref","cardVersion":"0","group":"$group",""" +
            """"isWaitingOnOwner":$waits,"title":"$ref","question":"Q","asker":"life","options":[],"clips":[],"likelyPeople":[],"links":[]}}"""

    /** An agent's question and broken setup are counted; a step of his is not, and still opens. */
    @Test fun whatWaitsOnHimIsCountedUntilItIsAnswered() {
        assertEquals(listOf("dec_000000000001"), LifeAPI.parseThread(served).waiting.map { it.ref })
        assertEquals(emptyList<Any>(), LifeAPI.parseThread(served.replace("\"needs_you\"", "\"settled\"")).waiting)
        val open = page(card("fix:broken/backup", "fix", true), card("move:m/s", "your move", false), card("fix:not-linked/line", "fix", false))
        assertEquals(listOf("fix:broken/backup"), open.waiting.map { it.ref })
        assertEquals("move:m/s", open.card("move:m/s")?.card?.title)
    }

    /** One broken thing is its title, several are one line; what only works with less has none. */
    @Test fun theSetupLineIsOneLineUntilItsFix() {
        val whatsapp = card("fix:signed-out/whatsapp", "fix", true, state = "later")
        assertEquals("fix:signed-out/whatsapp", setupLineOf(page(whatsapp).brokenSetup))
        assertEquals("2 things need you", setupLineOf(page(whatsapp, card("fix:broken/ai", "fix", true)).brokenSetup))
        assertEquals(emptyList<Any>(), page(card("fix:not-linked/line", "fix", false), card("dec_1", "agent question", true)).brokenSetup)
    }

    /** All the badge counts is on the thread: an agent's card as a row at its own time, broken setup as the line above.
     * His own steps and whether one is done are neither counted nor drawn, and a link still opens them. */
    @Test fun allTheBadgeCountsIsARowOrTheLine() {
        val open = page(
            card("dec_1", "agent question", true), card("fix:broken/ai", "fix", true),
            card("move:m/s", "your move", false), card("ending:m", "ending", false), card("voice:1", "voice", false),
        )
        val rows = ThreadTimeline.of(emptyList(), emptyMap(), open.cards, ZoneId.of("UTC")).lines
            .map { (it as ThreadTimeline.Line.Card).card.ref }
        assertEquals(listOf("dec_1", "voice:1"), rows)
        assertEquals(emptyList<String>(), open.waiting.map { it.ref } - rows.toSet() - open.brokenSetup.map { it.ref }.toSet())
        assertEquals(listOf("move:m/s", "ending:m"), listOf("move:m/s", "ending:m").mapNotNull { open.card(it)?.card?.title })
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
