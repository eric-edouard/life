package com.ericedouard.life.thread

import com.ericedouard.life.thread.ThreadEntry.Phase
import com.ericedouard.life.thread.ThreadKit.Companion.asked
import com.ericedouard.life.thread.ThreadKit.Companion.entry
import com.ericedouard.life.thread.ThreadKit.Companion.pageOf
import com.ericedouard.life.thread.ThreadKit.Companion.until
import java.util.UUID
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Life's questions in the thread (the iPhone's `OpenQuestionTests`): each stays tappable while the chat goes on, is
 * answered once, and Life always knows a tap from words he wrote. */
class OpenQuestionTest {
    private val kit = ThreadKit()

    @After fun stop() = kit.close()

    private val keys get() = kit.asks.map { it.key!! }
    private fun then(vararg asks: ThreadKit.Ask.() -> Unit) { kit.script.clear(); kit.script.addAll(asks) }
    private fun ThreadModel.of(words: String) = entries.first { it.words == words }

    private val asking = entry(4, more = """"words":"Book the bike shop","answer":${Json.encodeToString(ASKING)}""")
    private val later = asked(5, "Thanks", "Sure.")
    private fun open(vararg entries: String, questions: String = "[4]") = pageOf(*entries, more = """"openQuestions":$questions""")

    /** Life asked on entry 4 and the chat went on. */
    private suspend fun ThreadModel.readsAQuestion() {
        kit.page = { open(asking, later) }
        refresh()
    }

    @Test fun anOlderQuestionIsAnsweredOnceAsAReplyToItsEntry() = kit.run { thread ->
        thread.readsAQuestion()
        val question = thread.of("Book the bike shop")
        assertTrue(thread.canAnswerQuestion(question))
        assertFalse(thread.canAnswerQuestion(thread.of("Thanks")))
        // What he was replying to in the field is not this.
        thread.replyingTo = thread.of("Thanks")
        then({ reply(6, "Booked.") })
        assertNotNull(thread.answerQuestion(question, "Friday"))
        // The second tap of a double tap asks nothing.
        assertNull(thread.answerQuestion(question, "Saturday"))
        until("its answer") { thread.of("Friday").phase == Phase.Answered }
        assertEquals(listOf(QUESTION), keys)
        val title = kit.asks.single().arguments.getValue("screen").jsonObject.getValue("title").jsonPrimitive.content
        assertEquals("Reply to #4 · Ask: Book the bike shop · Life: Both slots are free. Which one suits you?", title)
        assertFalse(thread.canAnswerQuestion(question))
        assertEquals("Thanks", thread.replyingTo?.words)
    }

    @Test fun aQuestionGoesOnceAnotherPhoneAnsweredIt() = kit.run { thread ->
        thread.readsAQuestion()
        // Tapped on another phone, before Life's list says so.
        kit.page = { open(asking, later, asked(6, "Friday", "Booked.", """"askKey":"$QUESTION"""")) }
        thread.refresh()
        assertFalse(thread.canAnswerQuestion(thread.of("Book the bike shop")))
    }

    @Test fun aQuestionLifeSettledTakesNoTap() = kit.run { thread ->
        thread.readsAQuestion()
        kit.page = { open(asking, later, questions = "[]") }
        thread.refresh()
        assertNull(thread.answerQuestion(thread.of("Book the bike shop"), "Friday"))
        assertEquals(emptyList<String>(), keys)
    }

    /** Asked again, on this phone or from Life's record alone, a tap is still a tap. */
    @Test fun aTappedAnswerAskedAgainIsStillATap() = kit.run { thread ->
        thread.readsAQuestion()
        then({ end("""{"kind":"error","entry":6,"what":"Couldn't answer"}""") }, { reply(7, "Booked.") })
        val row = thread.answerQuestion(thread.of("Book the bike shop"), "Friday")!!
        until("its failure") { thread.of("Friday").phase == Phase.Failed }
        thread.askAgain(row)
        until("its answer") { thread.of("Friday").phase == Phase.Answered }
        val failed = entry(6, more = """"words":"Friday","error":"Couldn't answer","askKey":"$QUESTION"""")
        ThreadKit().use { elsewhere ->
            elsewhere.page = { open(asking, later, failed) }
            elsewhere.script.add { reply(7, "Booked.") }
            elsewhere.run { other ->
                other.refresh()
                other.askAgain(other.of("Friday").id)
                until("its answer") { elsewhere.asks.size == 1 }
                assertTapped(elsewhere.asks.single().key!!)
            }
        }
        assertEquals(QUESTION, keys.first())
        assertEquals(2, keys.size)
        assertTapped(keys.last())
        // A changed answer of his iPhone's goes under its second reply's key: Try again and Continue keep that a tap.
        val changed = "00000000-0001-4000-8000-000000000004"
        assertTrue(AskKey.isQuestion(changed))
        for ((how, takeUp) in listOf<Pair<String, ThreadModel.(String) -> Unit>>(
            """"error":"Couldn't answer"""" to { askAgain(it) },
            """"error":"Interrupted","canContinue":true""" to { continueAsk(it) },
        )) {
            val recorded = entry(6, more = """"words":"Saturday",$how,"askKey":"$changed"""")
            ThreadKit().use { elsewhere ->
                elsewhere.page = { open(asking, later, recorded) }
                elsewhere.script.add { reply(7, "Booked.") }
                elsewhere.run { other ->
                    other.refresh()
                    other.takeUp(other.of("Saturday").id)
                    until("its answer") { elsewhere.asks.size == 1 }
                    assertTapped(elsewhere.asks.single().key!!)
                }
            }
        }
    }

    @Test fun goingOnWithACutTapIsStillATap() = kit.run { thread ->
        thread.readsAQuestion()
        then({ end("""{"kind":"error","entry":6,"what":"Interrupted","code":"interrupted"}""") }, { reply(7, "Booked.") })
        val row = thread.answerQuestion(thread.of("Book the bike shop"), "Friday")!!
        until("its end") { thread.of("Friday").isInterrupted }
        thread.continueAsk(row)
        until("the answer") { keys.size == 2 }
        assertTapped(keys.last())
    }

    /** Two phones answered one question with other words: both show, and his can still be asked. */
    @Test fun anotherPhonesAnswerNeitherSwallowsHisNorSticks() = kit.run { thread ->
        thread.readsAQuestion()
        kit.isAway = true
        kit.pausing = { until("Life is back") { !kit.isAway } }
        thread.answerQuestion(thread.of("Book the bike shop"), "Saturday")
        until("it waits") { thread.of("Saturday").phase == Phase.Waiting }
        then({ end("""{"kind":"error","what":"Not done: this key asked other words."}""") }, { reply(7, "Moved.") })
        kit.page = { open(asking, later, asked(6, "Friday", "Booked.", """"askKey":"$QUESTION""""), questions = "[]") }
        kit.isAway = false
        thread.refresh()
        until("the refusal") { thread.of("Saturday").phase == Phase.Failed }
        assertEquals("Booked.", thread.of("Friday").answer)
        assertEquals(QUESTION, thread.of("Saturday").key)
        thread.askAgain(thread.of("Saturday").id)
        until("his answer") { thread.of("Saturday").phase == Phase.Answered }
        assertEquals("Booked.", thread.of("Friday").answer)
        assertTapped(keys.last())
    }

    /** Life's agents were off: it is still the answer to that question. */
    @Test fun aTapLifeNeverTookKeepsItsKey() = kit.run { thread ->
        thread.readsAQuestion()
        then({ end("""{"kind":"error","what":"Off","code":"agent_service_off"}""") }, { reply(6, "Booked.") })
        val row = thread.answerQuestion(thread.of("Book the bike shop"), "Friday")!!
        until("its failure") { thread.of("Friday").phase == Phase.Failed }
        thread.askAgain(row)
        until("its answer") { thread.of("Friday").phase == Phase.Answered }
        assertEquals(listOf(QUESTION, QUESTION), keys)
    }

    /** What he writes is his word: its key never looks like a tap. */
    @Test fun writtenWordsAreNoTap() {
        assertFalse(AskKey.isTapped(AskKey.written()))
        assertFalse(AskKey.isTapped(AskKey.again(AskKey.written())))
        assertFalse(AskKey.isTapped(AskKey.again(null)))
        assertTrue(AskKey.isQuestion(AskKey.question(4)))
    }

    private fun assertTapped(key: String) {
        assertTrue(key, key.startsWith("00000000-0000-4000-8000-f"))
        assertEquals(key, UUID.fromString(key).toString())
    }

    private companion object {
        const val QUESTION = "00000000-0000-4000-8000-000000000004"
        val ASKING = "Both slots are free. Which one suits you?\n\n```life:question\n{\"answers\":[\"Friday\",\"Saturday\"],\"recommended\":\"Friday\"}\n```"
    }
}
