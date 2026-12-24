package com.ericedouard.life.messaging

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Ported rules from `ComposerTyping.swift`. */
class ComposerTypingTest {
    @Test fun doesNothingWhenNotAllowed() = runBlocking {
        val events = mutableListOf<Boolean>()
        val typing = ComposerTyping(scope = this, wait = { CompletableDeferred<Unit>().await() }) { events += it }
        typing.isAllowed = false
        typing.changed("h")
        typing.changed("hi")
        typing.stop()
        assertTrue(events.isEmpty())
    }

    @Test fun sendsOnFirstKeystrokeRenewsAfterTenSecondsAndStopsOnIdle() = runBlocking {
        var now = 0L
        val events = mutableListOf<Boolean>()
        val timers = ArrayDeque<CompletableDeferred<Unit>>()
        val typing = ComposerTyping(
            scope = this,
            nowMs = { now },
            wait = {
                val d = CompletableDeferred<Unit>()
                timers.addLast(d)
                d.await()
            },
        ) { events += it }
        typing.isAllowed = true

        typing.changed("h")
        typing.changed("hi")
        assertEquals(listOf(true), events)

        // Within 10 s: does not renew.
        now = 9_000L
        typing.changed("hi!")
        assertEquals(listOf(true), events)

        // Past 10 s: renews.
        now = 10_000L
        typing.changed("hi!!")
        assertEquals(listOf(true, true), events)

        // Idle timer fires: turns off once.
        yield()
        timers.removeLast().complete(Unit)
        yield()
        assertEquals(listOf(true, true, false), events)
    }

    @Test fun loadedTextNeverTriggersTypingAndStopIsIdempotent() = runBlocking {
        val events = mutableListOf<Boolean>()
        val typing = ComposerTyping(scope = this, wait = { CompletableDeferred<Unit>().await() }) { events += it }
        typing.isAllowed = true

        typing.load("Returned text")
        typing.changed("Returned text")
        assertTrue(events.isEmpty())

        typing.changed("Returned text!")
        assertEquals(listOf(true), events)
        typing.changed("")
        typing.stop()
        assertEquals(listOf(true, false), events)
    }
}
