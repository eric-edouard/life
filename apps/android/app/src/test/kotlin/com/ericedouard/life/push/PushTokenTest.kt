package com.ericedouard.life.push

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStore
import com.sun.net.httpserver.HttpServer
import java.io.IOException
import java.net.InetSocketAddress
import kotlinx.coroutines.runBlocking
import com.ericedouard.life.signedVoice
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which computer may push to this phone, and when Google knows of it at all. */
class PushTokenTest {
    private val life = FakeLife()
    private val prefs = FakePreferences()
    private val pairing = PairingStore(prefs, FlipSeal(), left = {})
    private val done = mutableListOf<String>()
    private var isAllowed = true
    private var isDown = false
    private var now = 1_800_000_000_000L
    private val google = object : GoogleToken {
        private var made = 0
        override suspend fun make() = "token-${++made}".also { done += "make" }
        override suspend fun delete() { done += "delete" }
    }

    private fun push(store: PairingStore = pairing) = PushToken(
        prefs, store, { isAllowed }, google,
        send = { computer, token ->
            if (isDown) throw IOException("made up")
            done += "$token to ${computer.localId}"
        },
        now = { now },
    )

    private fun pair(name: String) {
        pairing.save(life.pair())
        pairing.pairing = Pairing("https://$name.example/", name)
    }
    private fun settle(push: PushToken = push()) = runBlocking { push.settle() }

    @After fun stop() = life.close()

    @Test fun `Google is asked nothing until he is paired and lets Life notify`() {
        settle()
        isAllowed = false
        pair("home")
        assertFalse(push().isDue())
        settle()
        assertEquals(emptyList<String>(), done)
        isAllowed = true
        settle()
        assertEquals(listOf("make", "token-1 to home"), done)
        assertFalse(push().isDue())
    }

    /** What the privacy page says Google gets (`DataRecipient.google`). */
    @Test fun `Google knows this phone while push is on, or until its token is deleted`() {
        fun busy() = push(PairingStore(prefs, FlipSeal(isBusy = true), left = {}))
        assertFalse(push().isKnownToGoogle())
        pair("home")
        assertTrue("on, before Google is even asked", push().isKnownToGoogle())
        assertFalse("unread, and Google was never asked", busy().isKnownToGoogle())
        settle()
        assertTrue("the pairing can't be read for a moment", busy().isKnownToGoogle())
        isAllowed = false
        assertTrue("turned off, the token not deleted yet", push().isKnownToGoogle())
        settle()
        assertFalse(push().isKnownToGoogle())
        isAllowed = true
        settle()
        pairing.forget(Half.Life)
        assertTrue("unpaired, the token not deleted yet", push().isKnownToGoogle())
        settle()
        assertFalse(push().isKnownToGoogle())
    }

    @Test fun `the token is deleted once he turns notifications off, or the pairing ends`() {
        pair("home")
        settle()
        isAllowed = false
        settle()
        assertEquals("delete", done.last())
        isAllowed = true
        settle()
        pairing.forget(Half.Life)
        settle()
        assertEquals("delete", done.last())
        assertEquals(2, done.count { it == "delete" })
        assertFalse(push().isDue())
    }

    @Test fun `another computer gets a token of its own, the first one's deleted before`() {
        pair("home")
        settle()
        done.clear()
        pair("office")
        settle()
        assertEquals(listOf("delete", "make", "token-2 to office"), done)
    }

    @Test fun `a push counts only while the token held is this pairing's`() {
        pair("home")
        assertFalse(push().isOfPairing())
        settle()
        assertTrue(push().isOfPairing())
        pair("office")
        assertFalse("the first computer's token still stands", push().isOfPairing())
        settle()
        assertTrue(push().isOfPairing())
        pairing.forget(Half.Life)
        assertFalse(push().isOfPairing())
    }

    @Test fun `a pairing the Keystore cannot open now does not drop a push`() {
        fun busy() = push(PairingStore(prefs, FlipSeal(isBusy = true), left = {}))
        pair("home")
        assertFalse("no token, so no push is his", busy().isOfPairing())
        settle()
        assertTrue(busy().isOfPairing())
    }

    @Test fun `it is sent again each day, when Google changes it, and until the computer took it`() {
        pair("home")
        isDown = true
        assertThrows(IOException::class.java) { settle() }
        assertTrue(push().isDue())
        isDown = false
        settle()
        now += 23 * 60 * 60_000L
        assertFalse(push().isDue())
        now += 60 * 60_000L
        assertTrue(push().isDue())
        settle()
        push().changed()
        assertTrue(push().isDue())
        assertEquals("never deleted for that", 0, done.count { it == "delete" })
    }

    @Test fun `the computer is given it over the pairing's own way, and a refusal is not a yes`() {
        val asked = mutableListOf<String>()
        var status = 200
        val computer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/") {
                asked += "${it.requestMethod} ${it.requestURI} ${it.requestHeaders.getFirst("authorization")} ${it.requestBody.readBytes().decodeToString()}"
                it.sendResponseHeaders(status, -1)
                it.close()
            }
            start()
        }
        try {
            val his = Pairing("http://127.0.0.1:${computer.address.port}/voice/", "device")
            runBlocking { PushToken.put(his, "a:b", signedVoice("device")) }
            assertEquals(listOf("""PUT /voice/notifications/push-token Bearer device {"token":"a:b"}"""), asked)
            status = 401
            assertThrows(IOException::class.java) { runBlocking { PushToken.put(his, "a:b", signedVoice("device")) } }
        } finally {
            computer.stop(0)
        }
    }
}
