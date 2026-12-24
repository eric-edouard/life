package com.ericedouard.life.thread

import com.ericedouard.life.answers.clock24
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.connector.Reminder
import com.ericedouard.life.connector.ReminderAnswer.Word
import com.ericedouard.life.thread.ThreadKit.Companion.asked
import com.ericedouard.life.thread.ThreadKit.Companion.at
import com.ericedouard.life.thread.ThreadKit.Companion.entry
import com.ericedouard.life.thread.ThreadKit.Companion.pageOf
import com.ericedouard.life.thread.ThreadKit.Companion.until
import java.time.Instant
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A reminder's ring in the thread (the iPhone's `ReminderRingTests`). */
class ReminderTest {
    private val kit = ThreadKit()

    @After fun stop() = kit.close()

    private fun ring(id: Int, ring: Int = 1, state: String = "waiting", more: String = "", revision: Int = 2) = entry(
        id, more = """"answer":"Vitamins","reminder":{"id":"rem_1","revision":$revision,"ring":$ring,"state":"$state","title":"Vitamins"$more}""",
    )
    private val ThreadModel.ring get() = entries.single().reminder!!

    @Test fun hisDoneNamesTheRingAndStandsOverAnOlderRead() = kit.run { thread ->
        kit.page = { pageOf(ring(1)) }
        thread.refresh()
        kit.quiet = { """{"done":true}""" }
        assertTrue(thread.answerReminder(thread.ring, Word.DONE))
        val sent = kit.calls.single().arguments
        assertEquals("""{"reminder":{"answer":"done","id":"rem_1","revision":2,"ring":1}}""", sent.toString())
        // The page read after it still says waiting: it was made before.
        assertEquals(Reminder.State.DONE, thread.ring.state)
        kit.page = { pageOf(ring(1, revision = 3)) }
        thread.refresh()
        assertEquals("its time was changed since", Reminder.State.WAITING, thread.ring.state)
    }

    @Test fun anAnswerLifeDoesNotHoldChangesNothing() = kit.run { thread ->
        kit.page = { pageOf(ring(1)) }
        thread.refresh()
        kit.quiet = { """{"done":false,"why":"It is over."}""" }
        assertFalse(thread.answerReminder(thread.ring, Word.LATER))
        kit.isAway = true
        assertFalse(thread.answerReminder(thread.ring, Word.LATER))
        assertEquals(Reminder.State.WAITING, thread.ring.state)
    }

    @Test fun aReminderHasOneRingUntilItNoLongerMatters() = kit.run { thread ->
        kit.page = { pageOf(ring(1)) }
        thread.refresh()
        kit.page = { pageOf(ring(2, ring = 2, more = ""","until":"${at(9)}"""")) }
        thread.refresh()
        assertEquals(2, thread.ring.ring)
        kit.clock = at(9)
        kit.page = { pageOf() }
        thread.refresh()
        assertTrue(thread.entries.isEmpty())
    }

    @Test fun laterSaysWhenItComesBack() {
        val now = Instant.parse("2026-12-23T09:00:00Z")
        val later = Reminder("rem_1", 1, 1, Reminder.State.LATER, "Vitamins", again = Instant.parse("2026-12-24T08:00:00Z"))
        assertEquals("Later, tomorrow 08:00", later.laterLine(now, clock24))
        assertEquals("Later", later.copy(again = null).laterLine(now, clock24))
    }

    /** Words typed on a notification keep its own context, and leave the reply he was writing in the app alone. */
    @Test fun aReplyFromANotificationNamesItsOwnExchange() = kit.run { thread ->
        kit.page = { pageOf(asked(4, "When?", "At eight.")) }
        thread.refresh()
        thread.replyingTo = thread.entries.single()
        kit.script += { reply(5, "Yes.") }
        thread.ask("Sure?", AskedFrom(tab = "Life", title = "Reply to #3 · Life: Friday."))
        assertNotNull(thread.replyingTo)
        until("it left") { kit.asks.size == 1 }
        assertEquals("Reply to #3 · Life: Friday.", kit.asks.single().arguments["screen"]!!.jsonObject.getValue("title").jsonPrimitive.content)
    }
}
