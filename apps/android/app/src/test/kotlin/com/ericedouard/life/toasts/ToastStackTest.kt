package com.ericedouard.life.toasts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `ToastStackTests`, on Android's copy. */
class ToastStackTest {
    private var stack = ToastStack<String>()
    private fun says() = stack.shown.map { it.content }
    private fun post(content: String, about: String, millis: Long? = 4_000) {
        stack = stack.post(content, about, millis)
    }

    @Test fun toastsStandNewestFirstAndASubjectKeepsItsPlace() {
        post("offline", "connection", null)
        post("copied", "copy")
        assertEquals(listOf("copied", "offline"), says())
        post("back online", "connection")
        assertEquals(listOf("copied", "back online"), says())
    }

    /** The page leaves room at its top for what stands: news above it would push it over the page. */
    @Test fun whatStandsIsDrawnFirst() {
        post("copied", "copy")
        post("offline", "connection", null)
        post("sent", "send")
        assertEquals(listOf("offline", "sent", "copied"), stack.drawn.map { it.content })
        post("back online", "connection")
        assertEquals(listOf("sent", "back online", "copied"), stack.drawn.map { it.content })
    }

    @Test fun aFourthToastSendsTheOldestToWaitForRoom() {
        for (n in 1..4) post("$n", "$n")
        assertEquals(listOf("4", "3", "2"), says())
        assertTrue(stack.holds("1"))
        stack = stack.dismiss("3")
        assertEquals(listOf("4", "2", "1"), says())
    }

    @Test fun aStandingToastHePutAwayStaysQuietUntilItEndsOrTurnsIntoNews() {
        post("offline", "connection", null)
        stack = stack.dismiss("connection")
        post("offline, 2 waiting", "connection", null)
        assertTrue(says().isEmpty())
        post("back online", "connection")
        assertEquals(listOf("back online"), says())
        // The next outage speaks again.
        stack = stack.dismiss("connection")
        post("offline", "connection", null)
        assertEquals(listOf("offline"), says())
        stack = stack.dismiss("connection").withdraw("connection")
        post("offline", "connection", null)
        assertEquals(listOf("offline"), says())
    }

    @Test fun aToastThatComesBackIsANewOne() {
        post("offline", "connection", null)
        val first = stack.shown.map { it.id }
        post("offline, 1 waiting", "connection", null)
        assertEquals(first, stack.shown.map { it.id })
        stack = stack.dismiss("connection")
        post("back online", "connection")
        assertNotEquals(first, stack.shown.map { it.id })
    }

    @Test fun anOldTimeNeverTakesWhatReplacedItsToast() {
        post("back online", "connection")
        val first = stack.shown.first().posting
        post("back online, 1 sent", "connection")
        stack = stack.expire(first)
        assertEquals(listOf("back online, 1 sent"), says())
        val second = stack.shown.first().posting
        post("offline", "connection", null)
        stack = stack.expire(second)
        assertEquals(listOf("offline"), says())
        post("back online", "connection")
        stack = stack.expire(stack.shown.first().posting)
        assertTrue(says().isEmpty())
    }
}
