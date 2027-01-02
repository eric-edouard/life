package com.ericedouard.life.connection

import androidx.compose.runtime.snapshots.Snapshot
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connection.ConnectionCheck.Found
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.thread.ThreadKit
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import com.ericedouard.life.signedVoice
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectionCheckTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val api get() = LifeAPI(MCPClient(store), store.held!!.pairingId)

    @After fun stop() = life.close()

    private var hasNetwork = true
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name").readText()
    private fun checkLife() = runBlocking { ConnectionCheck.ofLife(api, { hasNetwork }) { 7 } }

    /** Each line with its mark: passed, failed, under way. */
    private fun lines(half: Half, check: ConnectionCheck?) = ConnectionCheck.lines(half, check)
        .map { (if (it.isFailed) "- " else if (it.isPassed == true) "+ " else "… ") + it.words }

    @Test fun aLifeThatReadsPassesEachLine() {
        life.answer = { fixture("read_life_conversation.json") }
        val check = checkLife()
        assertEquals(ConnectionCheck(Found.Works, at = 7), check)
        assertEquals(listOf("+ Your computer answers", "+ It knows this phone", "+ Your thread is ready"), lines(Half.Life, check))
    }

    @Test fun theLineAFailureReachesIsTheLast() {
        life.answer = { "not a thread" }
        val unread = checkLife()
        assertEquals(Found.Unreadable, unread.found)
        assertEquals(listOf("+ Your computer answers", "+ It knows this phone", "- Your thread did not read"), lines(Half.Life, unread))

        val held = store.held!!
        store.held = held.copy(endpoint = held.endpoint.copy(origin = "http://127.0.0.1:1", resource = "http://127.0.0.1:1/mcp"))
        val silent = checkLife()
        assertEquals("Your computer did not answer. It may be asleep or offline.", silent.reason)
        assertEquals(listOf("- Your computer did not answer"), lines(Half.Life, silent))
        assertEquals(listOf("… Your computer answers"), lines(Half.Life, null))
    }

    @Test fun aComputerThatForgotThisPhoneSaysToPairAgain() {
        val check = ConnectionCheck.of(Half.Life, LifeError.UnknownPhone, hasNetwork = true, at = 7)
        assertEquals(Found.NotPaired, check.found)
        assertEquals("Your computer doesn’t know this phone right now. Life keeps trying. If this stays, or you removed this phone, pair again.", check.reason)
        assertEquals(listOf("+ Your computer answers", "- It does not know this phone"), lines(Half.Life, check))
        // The phone's own key failed: nothing says the computer answered.
        assertEquals(listOf("- Your computer did not answer"), lines(Half.Life, ConnectionCheck.of(Half.Life, LifeError.KeyUnusable, hasNetwork = true, at = 7)))
    }

    @Test fun theVoiceServerIsAskedWithThisPhonesToken() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        var code = 200
        var bearer: String? = null
        server.createContext("/voice/switches") {
            bearer = it.requestHeaders.getFirst("authorization")
            it.answer(code)
        }
        server.start()
        val pairing = Pairing("http://127.0.0.1:${server.address.port}/voice", "home-token-1234567")
        fun check() = runBlocking { ConnectionCheck.ofVoice(pairing, signedVoice("home-token-1234567"), { hasNetwork }) { 7 } }
        try {
            assertEquals(listOf("+ Your server answers", "+ It knows this phone"), lines(Half.Voice, check()))
            assertEquals("Bearer home-token-1234567", bearer)
            code = 401
            assertEquals(listOf("+ Your server answers", "- It does not know this phone"), lines(Half.Voice, check()))
            code = 503
            assertEquals("The server answered 503. Recordings wait on this phone.", check().reason)
        } finally {
            server.stop(0)
        }
        assertEquals("The server did not answer. Recordings wait on this phone.", check().reason)
        hasNetwork = false
        assertEquals(ConnectionCheck(Found.Offline, at = 7, "Recordings wait on this phone."), check())
        assertEquals(emptyList<String>(), lines(Half.Voice, check()))
    }

    @Test fun aGatewayOrAFailedSignInNeverSaysTheComputerAnswered() {
        val silent = listOf("- Your computer did not answer")
        for (code in listOf(502, 503, 504, 530)) {
            life.mcp = { exchange, _ -> exchange.answer(code) }
            assertEquals("$code", silent, lines(Half.Life, checkLife()))
        }
        // Life itself answered: only its thread failed.
        life.mcp = { exchange, _ -> exchange.answer(500) }
        assertEquals("- Your thread did not read", lines(Half.Life, checkLife()).last())
        // The tokens ran out, and the refresh gives none: the call never left.
        store.held = store.held!!.let { it.copy(tokens = it.tokens.copy(expiresAt = 0)) }
        for ((code, line) in listOf(500 to "- This phone could not sign in", 503 to silent.single())) {
            life.token = { exchange, _ -> exchange.answer(code) }
            assertEquals("$code", listOf(line), lines(Half.Life, checkLife()))
        }
    }

    @Test fun aPhoneOfflineSaysSoAndNothingOfTheComputer() {
        val held = store.held!!
        store.held = held.copy(endpoint = held.endpoint.copy(origin = "http://127.0.0.1:1"))
        hasNetwork = false
        val check = checkLife()
        assertEquals(Found.Offline, check.found)
        assertEquals(emptyList<String>(), lines(Half.Life, check))
    }

    @Test fun askedAgainWhileItChecksTheNewerAnswerStands() = runBlocking {
        val answers = listOf(Found.Works, Found.NoAnswer).map { ConnectionCheck(it, at = 7) to CompletableDeferred<Unit>() }
        var asked = 0
        val checks = ConnectionChecks { answers[asked++].let { (check, comes) -> comes.await(); check } }
        val first = launch { checks.ask() }
        yield()
        // The computer goes while the first is under way: twice said, once more checked.
        checks.ask()
        checks.ask()
        assertTrue(checks.isUnderWay)
        answers.forEach { it.second.complete(Unit) }
        first.join()
        assertEquals(2, asked)
        assertEquals(Found.NoAnswer, checks.last!!.found)
        assertFalse(checks.isUnderWay)
    }

    @Test fun theComputerGoneOrBackOrAnotherNetworkAsksAgain() = ThreadKit().use { kit ->
        kit.run { thread ->
            val network = MutableStateFlow(1)
            var asked = 0
            suspend fun askedFor(what: String, times: Int) {
                Snapshot.sendApplyNotifications()
                ThreadKit.until(what) { asked == times }
            }
            assertTrue(thread.refresh())
            launch { changesOfReach(thread, network).collect { asked++ } }
            delay(50)
            // A public address that answers for a computer gone: the app never calls that out of reach.
            val answering = kit.life.mcp
            kit.life.mcp = { exchange, _ -> exchange.answer(502) }
            repeat(3) { thread.refresh() }
            askedFor("the computer gone", 1)
            kit.life.mcp = answering
            thread.refresh()
            askedFor("the computer back", 2)
            network.value = 2
            askedFor("another network", 3)
        }
    }

    @Test fun whatWaitsSaysWhyItStays() {
        assertEquals("None", waitingWords(0, isSyncOn = false))
        assertEquals("1 record", waitingWords(1, isSyncOn = true))
        assertEquals("2 records. Sync is off, so they stay on this phone.", waitingWords(2, isSyncOn = false))
    }

    @Test fun aPairingCodeCountsDownToItsEnd() {
        life.answer = { tool -> if (tool == "mint_pairing_code") fixture("mint_pairing_code.json") else error(tool) }
        val minted = runBlocking { api.mintPairingCode() }
        assertEquals("ABC234", minted.code)
        val end = Instant.parse("2026-11-18T10:00:00Z")
        assertEquals("5:00", minted.left(end.minusSeconds(300)))
        assertEquals("1:05", minted.left(end.minusMillis(64_200)))
        assertEquals("0:01", minted.left(end.minusMillis(1)))
        assertNull(minted.left(end))
        assertNull(minted.left(end.plusSeconds(60)))
    }
}
