package com.ericedouard.life.shell

import com.ericedouard.life.answers.AnswerQueue.Catchup
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.CONNECTION
import com.ericedouard.life.UPDATE_FAILURE
import com.ericedouard.life.syncConnectionNews
import com.ericedouard.life.tellConnection
import com.ericedouard.life.toasts.Toasts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NewsTest {
    private fun Toasts.titles() = stack.shown.map { it.content.title }

    @Test fun lifeOutOfReachStandsUntilItIsBack() {
        val toasts = Toasts()
        toasts.tellConnection(null)
        assertTrue(toasts.titles().isEmpty())
        toasts.tellConnection("09:12")
        assertEquals(listOf("Your computer isn’t answering"), toasts.titles())
        assertNull(toasts.stack.shown.single().millis)
        // The phone lost its network too: the same toast says so.
        toasts.tellConnection("09:12", reason = OutOfReachReason.Offline)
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

    /** Regression #13: dismiss running -> failure -> dismiss failure -> offline -> reconnect -> second identical failure. */
    @Test fun updateFailureUsesDedicatedSubjectAndReappearsForSecondIdenticalFailure() {
        val toasts = Toasts()
        var acknowledged: String? = null

        // 1. Running toast is shown on CONNECTION; user dismisses it.
        toasts.syncConnectionNews(since = null, isUpdating = true)
        assertEquals(listOf("Your computer is updating"), toasts.titles())
        toasts.dismiss(CONNECTION)
        assertTrue(toasts.titles().isEmpty())

        // 2. First failure arrives -> dedicated UPDATE_FAILURE toast still shows!
        toasts.syncConnectionNews(
            since = null,
            unseenFailureKey = "attempt-1",
            unseenFailureTitle = "The update stopped",
            onAcknowledgeFailure = { acknowledged = it },
        )
        assertEquals(listOf("The update stopped"), toasts.titles())
        val firstEntry = toasts.stack.shown.single()
        assertEquals(UPDATE_FAILURE, firstEntry.subject)

        // 3. Offline withdraws UPDATE_FAILURE programmatically WITHOUT acknowledging it!
        toasts.syncConnectionNews(since = "09:12", reason = OutOfReachReason.Offline, unseenFailureKey = "attempt-1", unseenFailureTitle = "The update stopped")
        assertNull(acknowledged)
        assertEquals(listOf("You’re offline"), toasts.titles())

        // Reconnect: failure 1 reappears because it was never user-dismissed.
        toasts.syncConnectionNews(
            since = null,
            unseenFailureKey = "attempt-1",
            unseenFailureTitle = "The update stopped",
            onAcknowledgeFailure = { acknowledged = it },
        )
        assertEquals(listOf("The update stopped"), toasts.titles())

        // 4. User explicitly dismisses failure 1 -> acknowledges ONLY attempt-1.
        val shown = toasts.stack.shown.single()
        shown.content.onDismiss?.invoke()
        toasts.dismiss(shown.subject)
        assertEquals("attempt-1", acknowledged)

        // With attempt-1 acknowledged, unseenFailureKey becomes null -> UPDATE_FAILURE is withdrawn.
        toasts.syncConnectionNews(since = null, unseenFailureKey = null, unseenFailureTitle = null)
        assertTrue(toasts.titles().isEmpty())

        // Offline -> reconnect stays quiet for attempt-1.
        toasts.syncConnectionNews(since = "09:15", reason = OutOfReachReason.Offline)
        toasts.syncConnectionNews(since = null)
        assertEquals(listOf("Back online"), toasts.titles())

        // 5. Second failure arrives with IDENTICAL wording -> re-posts on UPDATE_FAILURE and withdraws CONNECTION!
        toasts.syncConnectionNews(
            since = null,
            unseenFailureKey = "attempt-2",
            unseenFailureTitle = "The update stopped",
            onAcknowledgeFailure = { acknowledged = it },
        )
        assertEquals(listOf("The update stopped"), toasts.titles())
        assertEquals(UPDATE_FAILURE, toasts.stack.shown.single().subject)
    }
}
