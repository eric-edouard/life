package com.ericedouard.life.browserturn

import com.ericedouard.life.browserturn.BrowserTurnAnswer.Outcome
import com.ericedouard.life.browserturn.BrowserTurnStream.Heard
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.sun.net.httpserver.HttpExchange
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import okio.Buffer
import okio.Source
import okio.Timeout
import okio.buffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** The page as it streams: the cases of Kit's `BrowserTurnStreamTests`. */
class BrowserTurnStreamTest {
    private val state =
        """{"generation":"p1:390x700","width":390,"height":700,"host":"shop.example","url":"https://shop.example/pay","isSecure":true,"isPopup":false,"canGoBack":false,"canFillCard":true,"focusedField":{"inputType":"email","rect":{"x":1,"y":2,"width":3,"height":4}}}"""
    private val jpeg = byteArrayOf(-1, -40, 0)

    private fun Buffer.frame(kind: Int, content: ByteArray) = writeInt(content.size + 1).writeByte(kind).write(content)

    private fun bytes() = Buffer()
        .frame(1, state.encodeToByteArray()).frame(9, "later".encodeToByteArray()).frame(2, jpeg)
        .frame(5, """{"outcome":"closed","why":"Opened on another device."}""".encodeToByteArray())

    /** The same bytes, [size] at a time. */
    private class Cut(private val all: Buffer, private val size: Long) : Source {
        override fun read(sink: Buffer, byteCount: Long) = all.read(sink, minOf(byteCount, size))
        override fun timeout() = Timeout.NONE
        override fun close() = Unit
    }

    private fun view(generation: String, picture: String = "") = BrowserTurnView(generation, 390.0, 700.0, picture, "https://shop.example", "shop.example")
    private fun look(generation: String, picture: String = "") = BrowserTurnAnswer(Outcome.Waiting, view = view(generation, picture))

    @Test fun framesAreReadWhereverTheirBytesAreCut() {
        for (size in listOf(1L, 3L, 7L, 10_000L)) {
            val heard = mutableListOf<Heard>()
            BrowserTurnStream.readFrames(Cut(bytes(), size).buffer()) { heard += it }
            assertEquals("a later Life's kind is skipped", 3, heard.size)
            val page = (heard[0] as Heard.State).view
            assertEquals("p1:390x700", page.generation)
            assertEquals("", page.picture)
            assertEquals("email", page.focusedField?.inputType)
            assertArrayEquals(jpeg, (heard[1] as Heard.Frame).jpeg)
            assertEquals(Outcome.Closed, (heard[2] as Heard.Ended).answer.outcome)
        }
    }

    @Test fun whatIsNoFrameIsRefused() {
        for (length in listOf(0, -1, Int.MAX_VALUE)) {
            assertThrows(LifeError.Failed::class.java) { BrowserTurnStream.readFrames(Buffer().writeInt(length).writeByte(2)) { } }
        }
        assertThrows(LifeError.Failed::class.java) { BrowserTurnStream.readFrames(Buffer().frame(1, "{".encodeToByteArray())) { } }
    }

    @Test fun theStreamAsksForThePageAtItsSizeAndAnOlderLifeIsAskedOnce() = runBlocking {
        FakeLife().use { life ->
            val paired = life.pair()
            var asked = mutableListOf<String>()
            var status = 200
            life.route("/browser-turn/stream") { exchange: HttpExchange ->
                asked += exchange.requestURI.rawQuery
                val body = if (status == 200) bytes().readByteArray() else ByteArray(0)
                exchange.sendResponseHeaders(status, if (body.isEmpty()) -1 else body.size.toLong())
                if (body.isNotEmpty()) exchange.responseBody.write(body)
                exchange.close()
            }
            val api = LifeAPI(MCPClient(FakeLife.Memory(paired), trustsLoopback = true), paired.pairingId)
            val heard = mutableListOf<Heard>()
            api.streamBrowserTurn("dec_1", "v1", BrowserTurnViewport(390, 700)) { heard += it }
            assertEquals(listOf("ref=dec_1&cardVersion=v1&width=390&height=700"), asked)
            assertEquals(3, heard.size)

            asked = mutableListOf()
            status = 404
            val live = BrowserTurnLive(againMs = 1)
            live.run({ hear -> api.streamBrowserTurn("dec_1", "v1", null, hear) }, quiet = {}) { }
            assertEquals(listOf("ref=dec_1&cardVersion=v1"), asked)
            assertFalse("the looks carry the page", live.isLive)
        }
    }

    @Test fun aDropOpensItAgainAndItsEndDoesNot() = runBlocking {
        val live = BrowserTurnLive(againMs = 1)
        var opened = 0
        val heard = mutableListOf<Heard>()
        withTimeout(10_000) {
            live.run({ hear ->
                opened++
                hear(Heard.State(view("a")))
                if (opened == 1) throw LifeError.StreamDropped
                hear(Heard.Ended(BrowserTurnAnswer(Outcome.Closed)))
                // Held open by his computer: the end alone is enough.
                awaitCancellation()
            }, quiet = {}) {
                heard += it
                if (it is Heard.State) assertTrue(live.isLive)
            }
        }
        assertEquals(2, opened)
        assertEquals(3, heard.size)
        assertFalse(live.isLive)
    }

    @Test fun aDeadConnectionIsLetGoAndLeavingEndsIt() = runBlocking {
        val live = BrowserTurnLive(againMs = 1)
        var opened = 0
        val run = launch {
            live.run({ hear ->
                opened++
                hear(Heard.State(view("a")))
                awaitCancellation()
            }, quiet = {}) { }
        }
        withTimeout(10_000) { while (!live.isLive) yield() }
        live.drop()
        assertFalse(live.isLive)
        withTimeout(10_000) { while (opened < 2 || !live.isLive) yield() }
        run.cancelAndJoin()
        assertFalse(live.isLive)
        assertEquals(2, opened)
    }

    @Test fun aTapOnThePageTheStreamBroughtOutlivesTheAnswerToAnEarlierOne() {
        val first = BrowserTurnFlow().after(look("a"), null).press(1.0, 1.0)
        val later = first.after(look("b"), null).press(2.0, 2.0).after(BrowserTurnAnswer(Outcome.Waiting), first.actions.first())
        assertEquals(listOf(BrowserTurnAction.Press("b", 2.0, 2.0)), later.actions)
        assertEquals("an answer with no page keeps the one shown", "b", later.view?.generation)
    }

    @Test fun aLookTheStreamOvertookNeverPutsItsOlderPictureBack() = runBlocking {
        lateinit var hear: (Heard) -> Unit
        val seen = mutableListOf<String?>()
        lateinit var looks: BrowserTurnLooks
        looks = BrowserTurnLooks(CoroutineScope(Dispatchers.Unconfined)) { _, _ ->
            seen += looks.flow.view?.generation
            when (seen.size) {
                1 -> look("a", "first")
                2 -> {
                    hear(Heard.State(view("b")))
                    hear(Heard.Frame(jpeg))
                    while (looks.frame == null) delay(1)
                    looks.lookNow()
                    look("a", "older")
                }
                else -> BrowserTurnAnswer(Outcome.Closed)
            }
        }
        val streaming = launch(Dispatchers.Unconfined) {
            looks.stream { heard ->
                hear = heard
                awaitCancellation()
            }
        }
        withTimeout(10_000) { looks.follow() }
        assertEquals(listOf(null, "a", "b"), seen)
        assertEquals(Outcome.Closed, looks.flow.ended)
        streaming.cancelAndJoin()
    }
}
