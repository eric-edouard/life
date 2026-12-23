package com.ericedouard.life.shell

import com.ericedouard.life.answers.AnswerQueue.Catchup
import com.ericedouard.life.thread.ThreadModel.Asking
import com.ericedouard.life.toasts.Toasts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NewsTest {
    private val sent = Asking("Hi", "key-1", "Sending…")
    private fun Toasts.titles() = stack.shown.map { it.content.title }

    @Test fun anAskIsAnsweredOnlyByLifesReplyToIt() {
        assertEquals(AskTurn.Sent, askTurn(null, sent, null))
        assertEquals(AskTurn.Began, askTurn(sent, sent.copy(hasBegun = true), null))
        assertEquals(AskTurn.Answered, askTurn(sent, null, "key-1"))
        // Life still works on it, or he paired again: it is gone from the screen, not answered.
        assertNull(askTurn(sent, null, null))
        assertNull(askTurn(sent, null, "key-0"))
        assertNull(askTurn(null, null, "key-1"))
    }

    @Test fun aFailureIsSaidAndTheRetryIsANewSend() {
        val failed = sent.copy(failure = "The connection dropped.")
        assertEquals(AskTurn.Failed, askTurn(sent, failed, null))
        assertEquals(AskTurn.Sent, askTurn(failed, sent, null))
        assertNull(askTurn(failed, failed, null))
    }

    @Test fun lifeOutOfReachStandsUntilItIsBack() {
        val toasts = Toasts()
        toasts.tellConnection(null)
        assertTrue(toasts.titles().isEmpty())
        toasts.tellConnection("09:12")
        assertEquals(listOf("Your computer isn’t answering"), toasts.titles())
        assertNull(toasts.stack.shown.single().millis)
        // The phone lost its network too: the same toast says so.
        toasts.tellConnection("09:12", isOffline = true)
        assertEquals(listOf("You’re offline"), toasts.titles())
        toasts.tellConnection(null)
        assertEquals(listOf("Back online"), toasts.titles())
    }

    @Test fun whatWaitsIsCountedAndSaidOnceItWent() {
        val toasts = Toasts()
        fun shown() = toasts.stack.shown.single()
        toasts.tellConnection("09:12")
        assertEquals("Nothing is lost.", shown().content.more?.lines()?.last())
        assertEquals(2, shown().content.more?.lines()?.size)
        toasts.tellConnection("09:12", waiting = 1)
        assertTrue("1 answer waits for your computer." in shown().content.more!!)
        toasts.tellConnection("09:12", waiting = 2)
        assertTrue("2 answers wait for your computer." in shown().content.more!!)
        // Life answers: they are on their way, then gone.
        toasts.tellConnection(null, waiting = 2)
        assertEquals("sending 2 answers", shown().content.detail)
        toasts.tellConnection(null, caughtUp = Catchup(sent = 2, dropped = 0))
        assertEquals("Back online" to "2 sent", shown().content.title to shown().content.detail)
        // The count was said: nothing says it over.
        val posting = shown().posting
        toasts.tellConnection(null)
        assertEquals(posting, shown().posting)
        toasts.expire(posting)
        assertTrue(toasts.titles().isEmpty())
        // None went: never "sent".
        toasts.tellConnection(null, caughtUp = Catchup(sent = 0, dropped = 1))
        assertEquals("Back" to "caught up", shown().content.title to shown().content.detail)
    }

    /** Life refused this phone (`ThreadModelTest`): it answers, and what waits stays. */
    @Test fun answersThatDoNotLeaveAreNeverSaidToBeSent() {
        val toasts = Toasts()
        toasts.tellConnection("09:12", waiting = 2)
        toasts.tellConnection(null, waiting = 2, isSending = false)
        assertEquals("Back online" to null, toasts.stack.shown.single().content.let { it.title to it.detail })
    }

    @Test fun putAwayItSaysNothingMoreAndTheNextOutageSpeaksAgain() {
        val toasts = Toasts()
        toasts.tellConnection("09:12")
        toasts.dismiss(toasts.stack.shown.single().subject)
        toasts.tellConnection(null)
        assertTrue(toasts.titles().isEmpty())
        toasts.tellConnection("10:30")
        assertEquals(listOf("Your computer isn’t answering"), toasts.titles())
    }
}
