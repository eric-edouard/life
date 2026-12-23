package com.ericedouard.life.update

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.readNewestVersion
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NewVersionTest {
    @Test fun onlyALaterVersionIsOffered() {
        for ((offered, installed) in listOf("0.19.0" to "0.18.4", "1.0.0" to "0.99.9", "0.18.10" to "0.18.9")) assertTrue(isNewer(offered, installed))
        for ((offered, installed) in listOf(
            "0.18.0" to "0.18.0", "0.18.0" to "0.18.4", "0.9.0" to "0.10.0", null to "0.18.0", "0.19.0" to null,
            "0.19" to "0.18.0", "0.19.x" to "0.18.0", "https://x.example" to "0.18.0",
        )) assertFalse("$offered over $installed", isNewer(offered, installed))
    }

    @Test fun hisComputerSaysTheNewestVersion() = FakeLife().use { life ->
        val held = life.pair()
        val api = LifeAPI(MCPClient(FakeLife.Memory(held)), held.pairingId)
        life.newestVersion = "0.19.0"
        assertEquals("0.19.0", runBlocking { api.readNewestVersion() })
        // None out, update checks off, or a computer from before Android had a release.
        life.newestVersion = null
        assertNull(runBlocking { api.readNewestVersion() })
        life.accessToken = "another"
        assertTrue(runBlocking { runCatching { api.readNewestVersion() }.exceptionOrNull() } is LifeError.Failed)
    }

    @Test fun theOfferGoesWithThePairing() = FakeLife().use { life ->
        val held = life.pair()
        val api = LifeAPI(MCPClient(FakeLife.Memory(held)), held.pairingId)
        life.newestVersion = "0.19.0"
        var paired: LifeAPI? = api
        val later = LaterVersion("0.18.0") { paired }
        runBlocking { later.read() }
        assertEquals("0.19.0", later.offered)
        paired = null
        later.forget()
        assertNull(later.offered)
        runBlocking { later.read() }
        assertNull(later.offered)
    }

    @Test fun aLateAnswerOfTheLastComputerIsDropped() = FakeLife().use { life ->
        val held = life.pair()
        val api = LifeAPI(MCPClient(FakeLife.Memory(held)), held.pairingId)
        life.newestVersion = "0.19.0"
        // Forgotten, then paired with another, while the computer answered.
        for (now in listOf(null, LifeAPI(MCPClient(FakeLife.Memory()), "another"))) {
            val paired = ArrayDeque(listOf(api, now))
            val later = LaterVersion("0.18.0") { paired.removeFirst() }
            runBlocking { later.read() }
            assertTrue("The computer answered", paired.isEmpty())
            assertNull(later.offered)
        }
    }
}
