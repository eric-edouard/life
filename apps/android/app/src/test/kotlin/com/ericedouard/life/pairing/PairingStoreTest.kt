package com.ericedouard.life.pairing

import com.ericedouard.life.LifePairing
import com.ericedouard.life.MacLinkAddress
import com.ericedouard.life.PairLink
import com.ericedouard.life.Pairing
import com.ericedouard.life.answers.AnswerStore
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.connector.LifeTokens
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.maclink.Seal
import com.ericedouard.life.thread.MemoryPreferences
import com.ericedouard.life.thread.ToldStore
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PairingStoreTest {
    private val prefs = MemoryPreferences()
    private val seal = FlipSeal()
    private val store = PairingStore(prefs, seal, left = {})
    private val home = Pairing("https://home.example", "home-token-1234567", MacLinkAddress("a".repeat(52), "https://relay.example"))
    private fun credentials(id: String = "one", access: String = "access-1") = LifeCredentials(
        LifeEndpoint("https://home.example", "client", "https://home.example/token", "https://home.example/mcp"),
        LifeTokens(access, "refresh", 1), id,
    )

    private fun restarted(seal: Seal = this.seal) = PairingStore(prefs, seal, left = {})

    @Test fun bothPairingsSurviveARestartAndNoTokenIsReadableOnDisk() {
        store.pairing = home
        store.save(credentials())
        assertEquals(home, restarted().pairing)
        assertEquals(credentials(), restarted().load())
        assertEquals(PairingStatus("home.example", "home.example"), restarted().status.value)
        assertFalse(prefs.all.toString(), "token" in prefs.all.values.toString() || "access-1" in prefs.all.values.toString())
    }

    /** A phone paired before the pairings were sealed stays paired, and its plain tokens go. */
    @Test fun aPlainPairingIsSealedOnce() {
        prefs.edit().putString("server", home.server).putString("token", home.token)
            .putString("lifeCredentials", Json.encodeToString(credentials())).commit()
        // The Keystore does not answer at first: nothing is lost, and the next start does it.
        restarted(FlipSeal(isBusy = true))
        assertEquals(home.token, prefs.getString("token", null))
        val sealed = restarted()
        assertEquals(home.copy(macLink = null), sealed.pairing)
        assertEquals(credentials(), sealed.load())
        assertEquals(setOf("sealedVoicePairing", "sealedLifePairing"), prefs.all.keys)
    }

    @Test fun aPairingThePhoneCannotKeepLeavesTheOneBefore() {
        store.pairing = home
        store.save(credentials())
        prefs.isFull = true
        assertThrows(Kept.NotKept::class.java) { store.pairing = home.copy(token = "work-token-1234567") }
        prefs.isFull = false
        seal.isBusy = true
        assertThrows(Kept.NotKept::class.java) { store.save(credentials("two")) }
        assertEquals(home, store.pairing)
        assertEquals("one", store.load()?.pairingId)
        // Cannot be opened now: not paired for now, and what is stored stays.
        assertNull(restarted().load())
        seal.isBusy = false
        assertEquals(credentials(), restarted().load())
    }

    /** Life spent the last refresh token when it gave these: they serve on, though the phone cannot store them. */
    @Test fun refreshedTokensThatCannotBeStoredStillServe() {
        store.save(credentials())
        seal.isBusy = true
        assertTrue(store.swap("one", credentials(access = "access-2")))
        assertEquals("access-2", store.load()?.tokens?.access)
        assertFalse(store.swap("two", null))
    }

    @Test fun forgettingAHalfLeavesTheOther() {
        prefs.edit().putString("${AnswerStore.PREFIX}one/dec/send", "key").commit()
        store.pairing = home
        store.save(credentials())
        store.forget(Half.Voice)
        assertNull(restarted().pairing)
        assertEquals(credentials(), restarted().load())
        store.forget(Half.Life)
        assertNull(restarted().load())
        assertEquals(PairingStatus(), store.status.value)
        assertTrue(prefs.all.isEmpty())
    }

    @Test fun whatBelongsToAPairingGoesWithIt() {
        val mine = listOf(AnswerStore.PREFIX + "answer_taps", ToldStore.NAME, "omi")
        for (name in mine + "answerKey/dec_1") prefs.edit().putString(name, "x").apply()
        val pairing = restarted()
        // The last app's tap keys go as soon as this one starts.
        assertEquals(mine.toSet(), prefs.all.keys)
        pairing.save(credentials())
        assertEquals(setOf("omi", "sealedLifePairing"), prefs.all.keys)
    }

    /** Android shows a write that failed to every later read: a first pairing not kept must not look kept. */
    @Test fun aFirstPairingThatFailsOnAFullDiskLeavesNone() {
        prefs.edit().putString("${AnswerStore.PREFIX}one/dec/send", "key").commit()
        prefs.isFull = true
        assertThrows(Kept.NotKept::class.java) { store.pairing = home }
        assertThrows(Kept.NotKept::class.java) { store.save(credentials()) }
        assertNull(store.pairing)
        assertNull(store.load())
        assertEquals("what goes with a pairing stays with it", setOf("${AnswerStore.PREFIX}one/dec/send"), prefs.all.keys)
    }

    /** Life refused the pairing for good and the disk is full: the call says not paired, and nothing crashes. */
    @Test fun aRefusedPairingThatCannotBeClearedStillReadsNotPaired() = FakeLife().use { life ->
        val held = life.pair()
        store.save(held.copy(tokens = held.tokens.copy(refresh = "unknown", expiresAt = 0)))
        life.token = { exchange, _ -> exchange.answer(400, """{"error":"invalid_grant"}""") }
        prefs.isFull = true
        val failure = runBlocking { runCatching { MCPClient(store).call(held.pairingId, "read_life_conversation") }.exceptionOrNull() }
        assertEquals(LifeError.NotPaired, failure)
    }

    @Test fun aBrokenKeyIsReplacedAsHePairsAndABusyOneIsKept() {
        store.pairing = home
        seal.isBroken = true
        assertThrows(Kept.NotKept::class.java) { store.pairing = home.copy(token = "work-token-1234567") }
        store.renewIfBroken()
        store.pairing = home.copy(token = "work-token-1234567")
        assertEquals("work-token-1234567", restarted().pairing?.token)
        seal.isBusy = true
        seal.isBroken = true
        store.renewIfBroken()
        assertTrue("a failure that may pass drops nothing", seal.isBroken)
    }

    @Test fun aLinkElsewhereIsToldFromTheSamePlace() {
        val mac = home.macLink!!
        val other = mac.copy(mac = "b".repeat(52))
        assertFalse("nothing to replace", store.isElsewhere(PairLink(null, home)))
        store.pairing = home
        store.save(credentials())
        assertFalse(store.isElsewhere(PairLink(LifePairing("https://home.example", "ABC234"), home.copy(token = "another-token-123"))))
        assertTrue(store.isElsewhere(PairLink(null, home.copy(server = "https://work.example"))))
        assertTrue(store.isElsewhere(PairLink(LifePairing("https://work.example", "ABC234"), null)))
        assertTrue("the same loopback address, another computer", store.isElsewhere(PairLink(null, home.copy(macLink = other))))
    }
}
