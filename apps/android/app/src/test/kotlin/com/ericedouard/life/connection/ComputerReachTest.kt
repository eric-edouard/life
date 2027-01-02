package com.ericedouard.life.connection

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.connector.ComputerReach
import com.ericedouard.life.connector.ComputerReach.Change
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.PairingStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's cases (`MacReachTests.swift`, regression `host-down-notified`), through the store that posts and keeps. */
class ComputerReachTest {
    private val prefs = FakePreferences()
    private val posted = mutableListOf<Change>()
    private var isShown = true
    private var isSyncOn = true
    private var cleared = 0
    private val notice = object : ComputerNotice {
        override fun post(change: Change) = isShown.also { if (it) posted += change }
        override fun clear() { cleared++ }
    }
    private val pairing = PairingStore(prefs, FlipSeal(), left = {})
    private val credentials = FakeLife().use { it.pair() }.also(pairing::save)

    private fun reach() = ReachStore(prefs, pairing, notice, isSyncOn = { isSyncOn })

    /** A new store each time: the app may start again between two reads. */
    private fun hear(error: Throwable?, seconds: Long, hasNetwork: Boolean = true, pairingId: String = credentials.pairingId) =
        reach().heard(pairingId, error, hasNetwork, 1_800_000_000_000 + seconds * 1000)

    @Test fun silentForTwoMinutesTellsDownOnceThenBackOnce() {
        for (seconds in listOf(0L, 119)) hear(LifeError.Unreachable, seconds)
        assertTrue(posted.isEmpty())
        for (seconds in listOf(120L, 600)) hear(LifeError.Unreachable, seconds)
        assertEquals(listOf(Change.Down), posted)
        for (seconds in listOf(601L, 602)) hear(null, seconds)
        assertEquals(listOf(Change.Down, Change.Back), posted)
    }

    @Test fun onlyAFirstSilenceAsksForAnotherLookSoon() {
        assertFalse(hear(null, 0))
        assertTrue(hear(LifeError.Unreachable, 300))
        assertFalse(hear(LifeError.Unreachable, 420))
        assertFalse(hear(LifeError.Unreachable, 720))
    }

    @Test fun anyAnswerOfTheComputerBreaksTheSilence() {
        // Its refusal is an answer too.
        for ((turn, answer) in listOf(null, LifeError.Refused("No.")).withIndex()) {
            val start = turn * 1_000L
            hear(LifeError.Unreachable, start)
            hear(answer, start + 90)
            hear(LifeError.Unreachable, start + 121)
            hear(null, start + 130)
        }
        assertTrue(posted.isEmpty())
    }

    @Test fun unknownPhoneNeverCountsAsBackOrDown() {
        for (seconds in listOf(0L, 120)) hear(LifeError.Unreachable, seconds)
        assertEquals(listOf(Change.Down), posted)
        for (seconds in listOf(130L, 300)) hear(LifeError.UnknownPhone, seconds)
        assertEquals(listOf(Change.Down), posted)
    }

    @Test fun thePhoneOfflineBreaksTheSilenceAndNeverCounts() {
        hear(LifeError.Unreachable, 0)
        hear(LifeError.Unreachable, 60, hasNetwork = false)
        hear(LifeError.Unreachable, 121)
        hear(null, 130)
        for (seconds in listOf(200L, 600)) hear(LifeError.Unreachable, seconds, hasNetwork = false)
        assertTrue(posted.isEmpty())
    }

    @Test fun anErrorThatProvesNothingSaysNothing() {
        for (error in listOf(LifeError.Failed("Life answered 500.", 500), LifeError.StreamDropped, LifeError.KeyUnusable)) {
            for (seconds in listOf(0L, 300)) hear(error, seconds)
        }
        assertTrue(posted.isEmpty())
    }

    /** Over HTTPS a proxy answers for a computer that is gone, as the iPhone's test has it. */
    @Test fun aProxysAnswerForAComputerThatIsGoneIsSilence() {
        for ((seconds, status) in listOf(0L to 530, 60L to 502, 120L to 503)) hear(LifeError.Failed("Life answered $status.", status), seconds)
        assertEquals(listOf(Change.Down), posted)
    }

    @Test fun turningSyncOffForgetsTheOutageAndItsNotification() {
        for (seconds in listOf(0L, 120)) hear(LifeError.Unreachable, seconds)
        isSyncOn = false
        reach().forget()
        assertEquals(1, cleared)
        // A read that was under way.
        hear(LifeError.Unreachable, 130)
        assertFalse(ReachStore.NAME in prefs.all)
        isSyncOn = true
        hear(null, 2_000_000)
        assertEquals("no back from nowhere", listOf(Change.Down), posted)
    }

    @Test fun aDownThePhoneDidNotShowIsAskedAgain() {
        isShown = false
        for (seconds in listOf(0L, 120)) hear(LifeError.Unreachable, seconds)
        // Never told down: back is no news either.
        hear(null, 130)
        for (seconds in listOf(200L, 320)) hear(LifeError.Unreachable, seconds)
        isShown = true
        hear(LifeError.Unreachable, 330)
        assertEquals(listOf(Change.Down), posted)
    }

    @Test fun whatOneComputerDidSaysNothingOfTheNext() {
        for (seconds in listOf(0L, 120)) hear(LifeError.Unreachable, seconds)
        pairing.save(credentials.copy(pairingId = "another"))
        // A read of the last pairing that lands late.
        hear(null, 130)
        hear(null, 140, pairingId = "another")
        assertEquals(listOf(Change.Down), posted)
    }
}
