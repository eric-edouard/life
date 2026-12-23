package com.ericedouard.life.shell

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
        assertEquals(listOf("Can’t reach your computer"), toasts.titles())
        assertNull(toasts.stack.shown.single().millis)
        toasts.tellConnection(null)
        assertEquals(listOf("Back online"), toasts.titles())
    }

    @Test fun putAwayItSaysNothingMoreAndTheNextOutageSpeaksAgain() {
        val toasts = Toasts()
        toasts.tellConnection("09:12")
        toasts.dismiss(toasts.stack.shown.single().subject)
        toasts.tellConnection(null)
        assertTrue(toasts.titles().isEmpty())
        toasts.tellConnection("10:30")
        assertEquals(listOf("Can’t reach your computer"), toasts.titles())
    }
}
