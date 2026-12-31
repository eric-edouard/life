package com.ericedouard.life.settings

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class SamplePlayerTest {
    private val started = mutableListOf<String>()
    private val stopped = mutableListOf<String>()
    private val ends = mutableMapOf<String, (Boolean) -> Unit>()

    private fun start(wav: ByteArray, onEnd: (Boolean) -> Unit): () -> Unit {
        val name = wav.decodeToString()
        started += name
        ends[name] = onEnd
        return { stopped += name }
    }

    @Test fun anotherVoiceTakesThePlaceOfOneStillLoading() = runTest {
        val player = SamplePlayer(this, start = ::start)
        val first = CompletableDeferred<ByteArray>()
        val second = CompletableDeferred<ByteArray>()
        player.toggle("a") { first.await() }
        runCurrent()
        player.toggle("b") { second.await() }
        runCurrent()
        assertEquals("b", player.loadingId)
        assertNull(player.problem)

        second.complete("b".toByteArray())
        runCurrent()
        assertEquals("b", player.playingId)
        assertNull(player.loadingId)
        assertEquals(listOf("b"), started)
    }

    @Test fun stoppingOneStillLoadingSaysNothing() = runTest {
        val player = SamplePlayer(this, start = ::start)
        player.toggle("a") { CompletableDeferred<ByteArray>().await() }
        runCurrent()
        player.toggle("a") { error("never read") }
        runCurrent()
        assertNull(player.loadingId)
        assertNull(player.problem)
        assertEquals(emptyList<String>(), started)
    }

    @Test fun whatAnEarlierVoiceSaysLateTouchesNothing() = runTest {
        val player = SamplePlayer(this, start = ::start)
        player.toggle("a") { "a".toByteArray() }
        runCurrent()
        player.toggle("b") { "b".toByteArray() }
        ends.getValue("a")(true)
        assertEquals("b", player.loadingId)
        runCurrent()
        ends.getValue("a")(false)
        assertEquals("b", player.playingId)
        assertNull(player.problem)
        assertEquals(listOf("a"), stopped)
    }

    @Test fun oneThatEndsAsItStartsIsLetGo() = runTest {
        val player = SamplePlayer(this) { wav, onEnd -> start(wav, onEnd).also { onEnd(true) } }
        player.toggle("a") { "a".toByteArray() }
        runCurrent()
        assertNull(player.playingId)
        assertEquals("Could not play this voice.", player.problem)
        assertEquals(listOf("a"), stopped)
    }

    @Test fun endsStopsAndFailures() = runTest {
        val player = SamplePlayer(this, start = ::start)
        player.toggle("a") { "a".toByteArray() }
        runCurrent()
        ends.getValue("a")(false)
        assertNull(player.playingId)
        assertNull(player.problem)
        assertEquals(listOf("a"), stopped)

        player.toggle("b") { throw IOException("gone") }
        runCurrent()
        assertNull(player.loadingId)
        assertEquals("Could not play this voice.", player.problem)

        player.toggle("c") { "c".toByteArray() }
        runCurrent()
        assertNull(player.problem)
        ends.getValue("c")(true)
        assertNull(player.playingId)
        assertEquals("Could not play this voice.", player.problem)
        assertEquals(listOf("a", "c"), stopped)
    }
}
