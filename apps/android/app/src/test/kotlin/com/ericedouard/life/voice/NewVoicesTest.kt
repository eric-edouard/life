package com.ericedouard.life.voice

import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.signedVoice
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.time.Instant
import java.time.ZoneId
import java.util.Base64
import java.util.Collections
import java.util.concurrent.Executors
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** End-to-end tests for `/new-voices` API, in-memory model, formatting, 404 handling, and 24h unheard health rule. */
class NewVoicesTest {
    private val threads = Executors.newCachedThreadPool()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val seen = Collections.synchronizedList(mutableListOf<String>())
    @Volatile private var clipStatus = 200
    @Volatile private var clipWords: String? = "Is this seat taken?"
    @Volatile private var keepStatus = 204
    @Volatile private var deleteStatus = 204

    private val id1 = "00000000-0000-4000-8000-000000000011"
    private val id2 = "00000000-0000-4000-8000-000000000022"
    private val oggBytes = byteArrayOf(0x4F, 0x67, 0x67, 0x53, 0, 2, 10, 20)

    init {
        server.createContext("/voice/new-voices") { ex ->
            val auth = ex.requestHeaders.getFirst("authorization")
            val cache = ex.requestHeaders.getFirst("cache-control").orEmpty()
            seen += "${ex.requestMethod} ${ex.requestURI.path}|$cache"
            if (auth != "Bearer $TOKEN") {
                ex.sendResponseHeaders(401, -1)
                ex.close()
                return@createContext
            }
            val path = ex.requestURI.path
            when {
                ex.requestMethod == "GET" && path == "/voice/new-voices" -> {
                    val body = """
                        {"voices":[
                            {"id":"$id1","startedAt":"2026-12-28T15:20:00.000Z","endedAt":"2026-12-28T15:23:00.000Z","deletedAt":"2026-12-29T15:20:00.000Z","isUnheard":false},
                            {"id":"$id2","startedAt":"2026-12-27T10:00:00.000Z","endedAt":"2026-12-27T10:05:00.000Z","deletedAt":"2027-01-03T10:05:00.000Z","isUnheard":true}
                        ]}
                    """.trimIndent().toByteArray()
                    ex.responseHeaders.add("Cache-Control", "no-store")
                    ex.sendResponseHeaders(200, body.size.toLong())
                    ex.responseBody.use { it.write(body) }
                }
                ex.requestMethod == "GET" && path == "/voice/new-voices/$id1/clip" -> {
                    if (clipStatus != 200) {
                        val body = """{"error":"not_found","message":"it waits no more"}""".toByteArray()
                        ex.sendResponseHeaders(clipStatus, body.size.toLong())
                        ex.responseBody.use { it.write(body) }
                    } else {
                        val b64 = Base64.getEncoder().encodeToString(oggBytes)
                        val w = clipWords?.let { "\"$it\"" } ?: "null"
                        val body = """{"audio":"$b64","words":$w}""".toByteArray()
                        ex.responseHeaders.add("Cache-Control", "no-store")
                        ex.sendResponseHeaders(200, body.size.toLong())
                        ex.responseBody.use { it.write(body) }
                    }
                }
                ex.requestMethod == "POST" && path == "/voice/new-voices/$id1/keep" -> {
                    ex.sendResponseHeaders(keepStatus, -1)
                    ex.close()
                }
                ex.requestMethod == "DELETE" && path == "/voice/new-voices/$id1" -> {
                    ex.sendResponseHeaders(deleteStatus, -1)
                    ex.close()
                }
                else -> {
                    ex.sendResponseHeaders(404, -1)
                    ex.close()
                }
            }
        }
        server.executor = threads
        server.start()
    }

    @After fun stop() {
        server.stop(0)
        threads.shutdown()
    }

    private fun api(token: String = TOKEN) =
        NewVoicesAPI(Pairing("http://127.0.0.1:${server.address.port}/voice", token), signedVoice(token))

    @Test fun listsClipsKeepsDeletesAndHandles404WithoutError() = runBlocking {
        val api = api()
        val list = api.list()
        assertEquals(2, list.size)
        assertEquals(id1, list[0].id)
        assertFalse(list[0].isUnheard)
        assertEquals(id2, list[1].id)
        assertTrue(list[1].isUnheard)

        // Clip decodes base64 Ogg Opus and keeps words in memory without leaking in toString().
        val loaded = api.clip(id1) as NewVoicesAPI.ClipResult.Loaded
        assertArrayEquals(oggBytes, loaded.clip.audio)
        assertEquals("Is this seat taken?", loaded.clip.words)
        assertFalse("toString must never leak words", "seat taken" in loaded.clip.toString())

        // Null words stays null.
        clipWords = null
        val noWords = api.clip(id1) as NewVoicesAPI.ClipResult.Loaded
        assertNull(noWords.clip.words)

        // 404 on clip returns Gone without throwing.
        clipStatus = 404
        assertEquals(NewVoicesAPI.ClipResult.Gone, api.clip(id1))

        // Keep 204 and 404 both succeed without error.
        assertEquals(NewVoicesAPI.AnswerResult.Done, api.keep(id1))
        keepStatus = 404
        assertEquals(NewVoicesAPI.AnswerResult.Gone, api.keep(id1))

        // Delete 204 and 404 both succeed without error.
        assertEquals(NewVoicesAPI.AnswerResult.Done, api.deleteNow(id1))
        deleteStatus = 404
        assertEquals(NewVoicesAPI.AnswerResult.Gone, api.deleteNow(id1))

        // Path traversal is rejected without hitting the server.
        val countBefore = seen.size
        try {
            api.clip("../secret")
            fail("expected LifeError.Failed")
        } catch (_: LifeError.Failed) {
            // expected
        }
        assertEquals(countBefore, seen.size)

        // Every request enforces no-cache.
        assertTrue(seen.all { "no-cache" in it })
    }

    @Test fun modelTracksRemovalAndForget() = runBlocking {
        val model = NewVoices { api() }
        assertNull(NewVoices.rowSummary(model.voices))
        model.refresh()
        assertEquals("2 waiting", NewVoices.rowSummary(model.voices))
        model.remove(id1)
        assertEquals("1 waiting", NewVoices.rowSummary(model.voices))
        model.remove(id2)
        assertEquals("None waiting", NewVoices.rowSummary(model.voices))
        model.forget()
        assertNull(model.voices)
        assertNull(model.problem)
    }

    @Test fun unheardHealthCardTriggersOnlyWhenOldestUnheardEndedOver24HoursAgo() {
        val now = Instant.parse("2026-12-28T16:00:00Z")
        fun voice(endedAt: String, isUnheard: Boolean) = NewVoice(
            id = id1,
            startedAt = Instant.parse(endedAt).minusSeconds(120),
            endedAt = Instant.parse(endedAt),
            deletedAt = Instant.parse(endedAt).plusSeconds(7 * 86400),
            isUnheard = isUnheard,
        )
        assertFalse(NewVoices.hasUnheardForADay(emptyList(), now))
        assertFalse("23h59m ago", NewVoices.hasUnheardForADay(listOf(voice("2026-12-27T16:01:00Z", isUnheard = true)), now))
        assertFalse("exact 24h00m ago", NewVoices.hasUnheardForADay(listOf(voice("2026-12-27T16:00:00Z", isUnheard = true)), now))
        assertTrue("24h01m ago", NewVoices.hasUnheardForADay(listOf(voice("2026-12-27T15:59:00Z", isUnheard = true)), now))
        assertFalse("heard voice over 24h ago does not trigger", NewVoices.hasUnheardForADay(listOf(voice("2026-12-26T10:00:00Z", isUnheard = false)), now))
    }

    @Test fun formatsWhenAndDeletedAtInLocalZone() {
        val utc = ZoneId.of("UTC")
        val now = Instant.parse("2026-12-28T18:00:00Z")
        assertEquals("Today 15:20", NewVoices.formatWhen(Instant.parse("2026-12-28T15:20:00Z"), now, utc))
        assertEquals("Yesterday 09:05", NewVoices.formatWhen(Instant.parse("2026-12-27T09:05:00Z"), now, utc))
        assertEquals("26 Dec 14:30", NewVoices.formatWhen(Instant.parse("2026-12-26T14:30:00Z"), now, utc))

        assertEquals("Deleted today at 22:00", NewVoices.formatDeletedAt(Instant.parse("2026-12-28T22:00:00Z"), now, utc))
        assertEquals("Deleted tomorrow at 15:20", NewVoices.formatDeletedAt(Instant.parse("2026-12-29T15:20:00Z"), now, utc))
        assertEquals("Deleted 4 Jan at 10:15", NewVoices.formatDeletedAt(Instant.parse("2027-01-04T10:15:00Z"), now, utc))
    }

    private companion object {
        const val TOKEN = "made-up-token"
    }
}
