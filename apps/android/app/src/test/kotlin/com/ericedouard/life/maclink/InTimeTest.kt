package com.ericedouard.life.maclink

import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A bind of iroh's that hangs, ends late, or fails (`MacLink.bind`). */
class InTimeTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val closed = CompletableDeferred<String>()

    @After fun stop() = scope.cancel()

    private suspend fun bind(millis: Long, make: suspend () -> String) = scope.inTime(millis, late = { closed.complete(it) }, make)

    @Test fun oneThatHangsIsGivenUpAndClosedIfItEndsLater() = runBlocking {
        val gate = CompletableDeferred<String>()
        assertNull(bind(20) { gate.await() })
        assertFalse(closed.isCompleted)
        gate.complete("endpoint")
        assertEquals("endpoint", withTimeout(5_000) { closed.await() })
    }

    @Test fun oneInTimeIsKeptOpen() = runBlocking {
        assertEquals("endpoint", bind(5_000) { "endpoint" })
        assertFalse(closed.isCompleted)
    }

    @Test fun aFailureIsItsOwn() = runBlocking {
        assertTrue(runCatching { bind(5_000) { throw IOException("no") } }.exceptionOrNull() is IOException)
        assertEquals("the next one still works", "endpoint", bind(5_000) { "endpoint" })
    }
}
