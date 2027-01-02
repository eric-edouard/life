package com.ericedouard.life.pendant

import com.ericedouard.life.press.Presses
import com.ericedouard.life.press.Press

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.LifeOAuth
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val NOW = 1_800_000_000_000L
private const val SOURCE = "android-omi-c0ffee000001"

/** A press of the pendant's button: heard once, then told to the server once (the iPhone's `PressClockTests`). */
class PressesTest {
    @get:Rule val folder = TemporaryFolder()

    private val gate = PressGate()

    /** When it was made, as accepted; null when it is no press just made. */
    private fun heard(presses: Long, at: Long?, now: Long = NOW, event: Long = 1) =
        gate.accept(LimitlessMessage.Button(event, presses, at), "s", now)?.at

    @Test fun firstStatusAfterRelaunchKeepsTheOriginalEventAndBoundaryPerPendant() {
        val prefs = FakePreferences()
        val button = LimitlessMessage.Button(1, 4, NOW + 5_000)
        val first = gate.accept(button, "s", NOW)!!.copy(device = "one", elapsedMs = 1_000)
        val queue = Presses(prefs)
        queue.receive(first, "p", null)!!
        assertNull(queue.receive(first.copy(device = "two"), "p", null)!!.previousAt)
        val restarted = Presses(prefs)
        val replay = PressGate().accept(button, "s", NOW + 8_000)!!.copy(device = "one", elapsedMs = 9_000)
        assertNull(restarted.receive(replay, "p", null))
        val next = replay.copy(at = NOW + 9_000, event = "5:next", elapsedMs = 10_000)
        assertEquals(first.at, restarted.receive(next, "p", null)!!.previousAt)
        assertEquals(3, restarted.waiting.size)
    }

    @Test fun onlyAPressJustMadeIsTakenAndOnlyOnce() {
        assertNull("an old one, said again as it connects", heard(2, at = NOW - 3_600_000))
        assertNull("said twice", heard(2, at = NOW - 200))
        assertEquals(NOW - 600, heard(3, at = NOW - 600))
        gate.linked()
        assertNull("said again on the next link", heard(3, at = NOW - 600, now = NOW + 2_000))
        assertNull("held, not pressed", heard(4, at = NOW + 4_000, now = NOW + 4_000, event = 2))
        assertEquals("the first thing it says on a link", NOW + 9_000, heard(5, at = NOW + 9_000, now = NOW + 9_100))
        assertEquals("it started again, and counts from the start", NOW + 60_000, heard(1, at = NOW + 60_000, now = NOW + 60_100))
    }

    @Test fun aPressCountedOnThisLinkIsNewWhateverItsClockSays() {
        gate.linked()
        assertNull("no count to compare with, and no time", heard(1, at = null))
        assertEquals(NOW, heard(2, at = null))
        assertEquals("a clock never set", NOW, heard(3, at = 5_000))
        assertEquals("a clock an hour off", NOW - 10_000, heard(4, at = NOW - 3_600_000))
    }

    @Test fun onlyASingleTapOfAnOmiIsAPress() {
        assertTrue(OmiLink.isSingleTap(byteArrayOf(1, 0, 0, 0)))
        assertTrue(OmiLink.isSingleTap(byteArrayOf(1, 0, 0, 0, 9, 0, 0, 0)))
        for (other in listOf(byteArrayOf(2, 0, 0, 0), byteArrayOf(1, 1, 0, 0), byteArrayOf(1), byteArrayOf())) assertFalse(OmiLink.isSingleTap(other))
    }

    @Test fun whatWaitsIsKeptOverARestart() {
        val prefs = FakePreferences()
        val one = Press("1", SOURCE, NOW)
        Presses(prefs).run { add(one); add(one.copy(id = "2")); remove(one) }
        val kept = Presses(prefs)
        assertEquals(listOf("2"), kept.waiting.map { it.id })
        assertFalse("he no longer waits for it", kept.isJustNow(NOW))
    }

    /** Sends one press and one page to a server that answers the press with `status`. */
    private fun upload(status: Int): Pair<List<String>, Presses> = runBlocking {
        val presses = Presses(FakePreferences()).apply { add(Press("p", SOURCE, NOW)) }
        val outbox = Outbox(folder.newFolder()).apply { append(SOURCE, listOf(3L to record(3))); close() }
        val got = mutableListOf<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            val isPress = exchange.requestURI.path.endsWith("/presses")
            val sent = exchange.requestBody.readBytes().decodeToString()
            got += if (isPress) sent else "page"
            val body = if (isPress) """{"id":"p","pressedAt":"2027-01-15T08:00:00.000Z","readyAt":null,"sourceId":"$SOURCE"}"""
            else """{"highestPage":3,"labeledUntil":null}"""
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(if (isPress) status else 200, body.length.toLong())
            exchange.responseBody.use { it.write(body.toByteArray()) }
        }
        server.start()
        try {
            val pairing = Pairing("http://127.0.0.1:${server.address.port}", "test")
            assertTrue(Uploader(pairing, outbox, folder.root, LifeOAuth.defaultHttp, LimitlessClock(PendantStore(FakePreferences())), presses) { error("Unexpected reband") }.upload())
        } finally {
            server.stop(0)
        }
        assertEquals(0L, outbox.count)
        got to presses
    }

    @Test fun aPressGoesBeforeTheRecordingsOnce() {
        val (got, presses) = upload(200)
        assertEquals(2, got.size)
        assertTrue(got[0], "\"id\":\"p\"" in got[0] && "\"pressedAt\":\"2027-01-15T08:00" in got[0])
        assertEquals("page", got[1])
        assertEquals(emptyList<Press>(), presses.waiting)
    }

    @Test fun aPressThatFailsHoldsNoRecordingBackAndIsTriedAgain() {
        val (got, presses) = upload(500)
        assertEquals("again once its pages are there: a new pendant's source begins with them", listOf(false, true, false), got.map { it == "page" })
        assertEquals(1, presses.waiting.size)
        assertEquals("not paired is no fault of the press", 1, upload(401).second.waiting.size)
        assertEquals("one refused for good is not kept", 0, upload(422).second.waiting.size)
    }
}
