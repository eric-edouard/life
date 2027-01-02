package com.ericedouard.life.pairing

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.maclink.LifePairing
import com.ericedouard.life.maclink.PairLink
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.maclink.MadeUpComputer
import com.sun.net.httpserver.HttpServer
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import com.ericedouard.life.signedVoice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class PairOfferTest {
    private val link = PairLink(
        LifePairing("https://home.example", "ABC234"), Pairing("https://home.example/voice", "home-token-1234567"),
    )

    /** Answers as told, and says what it was asked. */
    private class Door(
        var takes: Boolean = true, var life: Exception? = null, var voice: Exception? = null, var thread: String? = null,
    ) : PairDoor {
        val asked = mutableListOf<String>()
        override suspend fun takesThisPhone(link: PairLink) = takes.also { asked += "proof" }
        override suspend fun pairLife(life: LifePairing) { asked += "life"; this.life?.let { throw it } }
        override suspend fun pairVoice(voice: Pairing) { asked += "voice"; this.voice?.let { throw it } }
        override suspend fun readThread() = thread.also { asked += "thread" }
    }

    private fun PairOffer.words(half: Half) = lines(half).map { it.words }

    @Test fun bothHalvesPairLineByLine() = runBlocking {
        val door = Door()
        val offer = PairOffer(link)
        assertEquals(PairOffer.Phase.Confirming, offer.phase)
        assertTrue("nothing is asked before his yes", door.asked.isEmpty())
        offer.run(door)
        assertTrue(offer.isPaired)
        assertEquals(listOf("proof", "life", "thread", "voice"), door.asked)
        assertEquals(listOf("The link is valid", "Your computer accepts this phone", "Your thread is ready"), offer.words(Half.Life))
        assertEquals(listOf("The link is valid", "Your server accepts this phone"), offer.words(Half.Voice))
    }

    /** The code is spent by Life's sign-in: a second proof would be refused, so trying again asks for neither. */
    @Test fun tryingAgainKeepsTheHalfThatWorkedAndProvesNothingTwice() = runBlocking {
        val door = Door(voice = PairingFailed("The server answered 503."))
        val offer = PairOffer(link)
        offer.run(door)
        assertFalse(offer.isPaired)
        assertEquals("The server answered 503. Your old pairing still works.", offer.reason(Half.Voice, hadPairing = true))
        assertEquals("The server answered 503.", offer.reason(Half.Voice, hadPairing = false))
        assertNull(offer.reason(Half.Life, hadPairing = true))
        door.voice = null
        door.asked.clear()
        offer.run(door)
        assertTrue(offer.isPaired)
        assertEquals(listOf("voice"), door.asked)
    }

    @Test fun anUnreadThreadIsReadAgainWithoutPairingAgain() = runBlocking {
        val door = Door(thread = "Your computer cannot be reached.")
        val offer = PairOffer(link.copy(server = null))
        offer.run(door)
        assertFalse(offer.isPaired)
        assertEquals("Your thread did not read", offer.words(Half.Life).last())
        assertEquals("this pairing is kept, the old one is gone", "Your computer cannot be reached.", offer.reason(Half.Life, hadPairing = true))
        door.thread = null
        door.asked.clear()
        offer.run(door)
        assertTrue(offer.isPaired)
        assertEquals(listOf("thread"), door.asked)
    }

    @Test fun aFailureSaysWhy() = runBlocking {
        val expired = PairOffer(link).also { it.run(Door(life = LifeError.WrongCode)) }
        assertEquals(listOf("The link did not work"), expired.words(Half.Life))
        assertEquals(
            "This code has expired. On your computer, open Life and click Pair an app for a fresh code.",
            expired.reason(Half.Life, false),
        )
        assertEquals("the voice server pairs alone", 2, expired.lines(Half.Voice).count { it.isPassed == true })
        val refused = Door(takes = false)
        val offer = PairOffer(link).also { it.run(refused) }
        assertEquals("a phone the computer refused asks nothing more", listOf("proof"), refused.asked)
        for (half in Half.entries) {
            assertEquals("Your computer did not pair this phone. Make a new link on your computer.", offer.reason(half, false))
        }
    }

    /** A port no request can have: a reason, never a crash. */
    @Test fun anAddressNoRequestCanBeMadeOfFails() = runBlocking {
        val door = object : PairDoor by Door() {
            override suspend fun pairVoice(voice: Pairing) = voice.check(signedVoice("home-token-1234567"))
        }
        val offer = PairOffer(PairLink(null, Pairing("https://home.example:99999/voice", "home-token-1234567")))
        offer.run(door)
        assertFalse(offer.isPaired)
        assertEquals("This link’s address is not valid. Make a new one on your computer.", offer.reason(Half.Voice, hadPairing = false))
    }

    /** Said of a pairing that ended behind another page: only what is true of each half. */
    @Test fun anEndingSaysWhichHalfIsPaired() = runBlocking {
        suspend fun ending(door: Door) = PairOffer(link).also { it.run(door) }.ending().let { it.title to it.detail }
        assertEquals("Paired" to null, ending(Door()))
        assertEquals("Paired" to "Your thread hasn’t loaded yet. Life keeps trying.", ending(Door(thread = "No answer.")))
        assertEquals(
            "Pairing did not finish" to "Life is paired. Voice service did not pair. Make a new link on your computer.",
            ending(Door(voice = PairingFailed("The server answered 503."))),
        )
        assertEquals("Pairing did not finish", ending(Door(takes = false)).first)
    }

    /** Settings closed: an offer nobody said yes to goes in silence, one that ended there was seen, one that ended elsewhere is said. */
    @Test fun leavingSettingsDropsTheOfferAndSaysAnEndingNotSeen() = runBlocking {
        val computer = MadeUpComputer()
        try {
            val model = PairingModel(PairingStore(FakePreferences(), FlipSeal(), left = {}), computer.phone(), this) { null }
            // An address no request can be made of: it ends at once, asking nobody.
            val broken = "life://pair?life=https%3A%2F%2Fhome.example%3A99999&code=ABC234&phoneProof=ppppppppppppppppppppppppppppppppppppppppppp"
            model.offer(broken)
            assertFalse(model.isUnderWay)
            assertNull(model.leave(wasSeen = false))
            assertNull(model.offer)
            for (wasSeen in listOf(true, false)) {
                model.offer(broken)
                model.start()
                while (model.offer?.phase != PairOffer.Phase.Done) delay(5)
                assertEquals("Pairing did not finish".takeIf { !wasSeen }, model.leave(wasSeen)?.title)
                assertNull(model.offer)
            }
            // A server that takes the call and says nothing.
            ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use {
                model.offer("life://pair?life=https%3A%2F%2F127.0.0.1%3A${it.localPort}&code=ABC234&phoneProof=ppppppppppppppppppppppppppppppppppppppppppp")
                model.start()
                yield()
                assertTrue(model.isUnderWay)
                model.dismiss()
                assertFalse(model.isUnderWay)
            }
        } finally {
            computer.close()
        }
    }

    @Test fun aLinkThatIsNoneLeavesThePairingUnderWayAlone() = runBlocking {
        val computer = MadeUpComputer()
        val scope = CoroutineScope(Job())
        try {
            val model = PairingModel(PairingStore(FakePreferences(), FlipSeal(), left = {}), computer.phone(), scope) { null }
            assertTrue(model.offer("life://pair?life=https%3A%2F%2Fhome.example&code=ABC234&phoneProof=ppppppppppppppppppppppppppppppppppppppppppp"))
            val offer = model.offer
            assertFalse(model.offer("life://pair?nothing=1"))
            assertSame(offer, model.offer)
            assertTrue(model.offer("life://pair?life=https%3A%2F%2Fwork.example&code=ABC234&phoneProof=ppppppppppppppppppppppppppppppppppppppppppp"))
            assertNotSame(offer, model.offer)
        } finally {
            scope.cancel()
            computer.close()
        }
    }

    @Test fun cancelEndsAPairingThatGetsNoAnswer() = runBlocking {
        val never = CompletableDeferred<Unit>()
        val door = object : PairDoor by Door() {
            override suspend fun takesThisPhone(link: PairLink): Boolean { never.await(); return true }
        }
        val offer = PairOffer(link)
        offer.start(this, door)
        yield()
        assertEquals(PairOffer.Phase.Pairing, offer.phase)
        offer.cancel()
        yield()
        assertEquals(PairOffer.Phase.Confirming, offer.phase)
        offer.run(Door())
        assertTrue(offer.isPaired)
    }

    /** The voice server's token is tried before it is kept, so a refused one never replaces a working pairing. */
    @Test fun aVoiceTokenIsCheckedFirst() = runBlocking {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val statuses = listOf(200, 401, 500).iterator()
        val asked = mutableListOf<String>()
        server.createContext("/") { exchange ->
            asked += "${exchange.requestMethod} ${exchange.requestURI} ${exchange.requestHeaders.getFirst("Authorization")}"
            exchange.sendResponseHeaders(statuses.next(), -1)
            exchange.close()
        }
        server.start()
        try {
            val voice = Pairing("http://127.0.0.1:${server.address.port}/voice", "home-token-1234567")
            suspend fun reason() = runCatching { voice.check(signedVoice("home-token-1234567"), pause = {}) }.exceptionOrNull()?.message
            assertNull(reason())
            assertEquals("The server did not accept this link’s token. Make a new one on your computer.", reason())
            assertEquals("The server answered 500.", reason())
            assertEquals("GET /voice/switches Bearer home-token-1234567", asked.first())
            assertEquals(3, asked.size)
        } finally {
            server.stop(0)
        }
    }

    @Test fun voiceCheckRecoversFromTransientBadGatewayAndExhaustsGracefully() = runBlocking {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        var replies = mutableListOf(502, 200)
        var calls = 0
        server.createContext("/") { exchange ->
            calls++
            val status = if (replies.isNotEmpty()) replies.removeAt(0) else 502
            exchange.sendResponseHeaders(status, -1)
            exchange.close()
        }
        server.start()
        try {
            val voice = Pairing("http://127.0.0.1:${server.address.port}/voice", "home-token-1234567")
            val pauses = mutableListOf<Long>()
            voice.check(signedVoice("home-token-1234567")) { pauses += it }
            assertEquals(2, calls)
            assertEquals(listOf(1000L), pauses)

            calls = 0
            pauses.clear()
            replies = MutableList(3) { 503 }
            val error = runCatching { voice.check(signedVoice("home-token-1234567")) { pauses += it } }.exceptionOrNull()
            assertEquals("Your computer’s voice service isn’t ready yet. Try again in a moment.", error?.message)
            assertEquals(2, calls)
            assertEquals(1, pauses.size)
            val cancelled = runCatching {
                voice.check(signedVoice("home-token-1234567")) { throw kotlinx.coroutines.CancellationException() }
            }.exceptionOrNull()
            assertTrue(cancelled is kotlinx.coroutines.CancellationException)
            assertEquals(3, calls)
        } finally {
            server.stop(0)
        }
    }
}
