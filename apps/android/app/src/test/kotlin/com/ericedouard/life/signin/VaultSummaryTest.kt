package com.ericedouard.life.signin

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.passed
import com.ericedouard.life.settings.hub.securityVaultSummaryLine
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VaultSummaryTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @After fun stop() = scope.cancel()

    @Test fun fallibleReadsSurfaceCorruptDataAndKeystoreErrorsInsteadOfEmptyOrFalse() = runBlocking {
        val prefs = FakePreferences()
        val key = MadeUpKey()
        val saved = SavedLogins(prefs, key, { true }, scope) { _, _ -> passed() }

        // Corrupt JSON in savedLogins / savedCards fails instead of returning empty.
        prefs.edit().putString("savedLogins", "{not-json").putString("savedCards", "[broken").commit()
        assertTrue(saved.readAvailableLogins().isFailure)
        assertTrue(saved.readAvailableCards().isFailure)

        // Keystore probe exception when non-empty fails instead of silently collapsing.
        prefs.edit().remove("savedLogins").remove("savedCards").commit()
        saved.importBatch(listOf(ImportCandidate("shop.example", "sam", "secret")))
        assertEquals(1, saved.readAvailableLogins().getOrThrow().size)
        key.isBroken = true
        assertTrue(saved.readAvailableLogins().isFailure)
        key.isBroken = false

        // Corrupt JSON in macPasswords returns null instead of false.
        val macKey = FakeMacPasswordKey()
        val macPassword = MacPassword(
            prefs = prefs,
            key = macKey,
            hasBiometry = { true },
            authenticate = { passed() },
            authenticateBiometric = { _, _ -> passed() },
        )
        assertEquals(false, macPassword.readPresence("mac-1"))
        prefs.edit().putString("macPasswords", "corrupt").commit()
        assertNull(macPassword.readPresence("mac-1"))
        assertEquals(false, macPassword.readPresence(null))
    }

    @Test fun summaryPreservesLastKnownOnComputerFailureAndClearsOnPairingChange() = runBlocking {
        var now = Instant.parse("2027-01-02T09:12:00Z")
        var failComputer = false
        var pairingId: String? = "pair-1"
        val validCard = SavedCard("Visa", "4242", "2029-08", "sealed", "wrapped", 1)
        val expiredCard = SavedCard("Mastercard", "4444", "2026-03", "sealed2", "wrapped2", 1)

        val summary = VaultSummary(
            readLogins = { Result.success(listOf(SavedLogin("shop.example", "sam", "s"), SavedLogin("bank.example", "sam", "s2"))) },
            readCards = { Result.success(listOf(validCard, expiredCard)) },
            hasScreenLock = { true },
            loginsWereLost = { false },
            readComputerPasswordPresence = { true },
            currentPairingId = { pairingId },
            readSessions = {
                if (failComputer) throw RuntimeException("offline")
                listOf(
                    RetainedSession("s1", "https://trains.example", "sam", "active", "2026-12-19T10:00:00.123Z"),
                    RetainedSession("s2", "https://shop.example", "sam@mail.example", "active", "2026-12-28T15:30:00.500Z"),
                )
            },
            readOnePassword = {
                if (failComputer) throw RuntimeException("offline")
                OnePassword(connected = true, opFound = true, opSupported = true, opVersion = "2.30.0", vaultName = "Household")
            },
            clock = { now },
        )

        // Unread initially; Security row reserves empty line.
        assertEquals("" to false, securityVaultSummaryLine(summary.state.value))

        summary.refreshLocal()
        summary.refreshComputer()
        val loaded = summary.state.value
        assertEquals(VaultSummary.Read.Known(2, now), loaded.logins)
        assertEquals(VaultSummary.Read.Known(VaultSummary.Cards(count = 2, expired = 1), now), loaded.cards)
        assertEquals(VaultSummary.Read.Known(true, now), loaded.isComputerPasswordSaved)
        // Security row NEVER counts computer password.
        assertEquals("2 logins, 2 cards" to false, securityVaultSummaryLine(loaded))
        // Retained sessions sorted last-used-first!
        val sessions = (loaded.retainedSessions as VaultSummary.Read.Known).value
        assertEquals(listOf("shop.example", "trains.example"), sessions.map { it.siteLabel })

        // Computer goes offline: last-known values & timestamp preserved!
        val firstAt = now
        now = Instant.parse("2027-01-02T09:20:00Z")
        failComputer = true
        summary.refreshComputer()
        val offline = summary.state.value
        assertTrue(offline.retainedSessions is VaultSummary.Read.Failed)
        assertEquals(sessions, offline.retainedSessions.lastValue)
        assertEquals(firstAt, offline.retainedSessions.lastAt)
        assertTrue(offline.onePassword is VaultSummary.Read.Failed)
        assertEquals("Household", offline.onePassword.lastValue?.vaultName)

        // Sync comparison recorded, then pairing change clears computer + computer-password + compared only.
        summary.recordCompared(toDecide = 2, toCopy = 3)
        assertEquals(2, summary.state.value.compared?.toDecide)
        pairingId = "pair-2"
        summary.clearForPairingChange()
        val cleared = summary.state.value
        assertEquals(VaultSummary.Read.Known(2, firstAt), cleared.logins)
        assertEquals(VaultSummary.Read.Unread, cleared.isComputerPasswordSaved)
        assertEquals(VaultSummary.Read.Unread, cleared.retainedSessions)
        assertEquals(VaultSummary.Read.Unread, cleared.onePassword)
        assertNull(cleared.compared)
    }

    @Test fun cardOrdinalsDistinguishMatchingBrandAndLastFourRegardlessOfExpiry() {
        val c1 = SavedCard("Visa", "4242", "2029-08", "s1", "w1", position = 1)
        val c2 = SavedCard("Visa", "4242", "2028-11", "s2", "w2", position = 1)
        val c3 = SavedCard("Mastercard", "4444", "2026-03", "s3", "w3", position = 1)
        assertEquals(
            listOf("Visa ending 4242, card 1", "Visa ending 4242, card 2", "Mastercard ending 4444"),
            cardDisplayNames(listOf(c1, c2, c3)),
        )
    }

    @Test fun retainedSessionParsesFractionalIsoAndFormatsLastUsedDate() {
        val s1 = RetainedSession("1", "https://shop.example", "sam@mail.example", "active", "2026-12-28T08:15:30.987Z")
        val s2 = RetainedSession("2", "https://bank.example", "sam", "active", null)
        val s3 = RetainedSession("3", "https://trains.example", "sam.rivera", "active", "2026-12-30T12:00:00Z")
        assertEquals(
            listOf("trains.example", "shop.example", "bank.example"),
            listOf(s1, s2, s3).sortedLastUsedFirst().map { it.siteLabel },
        )
        assertEquals("sam@mail.example, last used 28 December", retainedSessionDetail(s1, ZoneOffset.UTC))
        assertEquals("sam", retainedSessionDetail(s2, ZoneOffset.UTC))
    }

    @Test fun securitySummaryLineReportsFailureWhenReadFailsWithoutPriorValue() {
        val failed = VaultSummary.State(
            logins = VaultSummary.Read.Failed(null, null),
            cards = VaultSummary.Read.Known(VaultSummary.Cards(0, 0), Instant.EPOCH),
        )
        assertEquals("Couldn’t read what’s saved" to true, securityVaultSummaryLine(failed))
        val empty = VaultSummary.State(
            logins = VaultSummary.Read.Known(0, Instant.EPOCH),
            cards = VaultSummary.Read.Known(VaultSummary.Cards(0, 0), Instant.EPOCH),
            isComputerPasswordSaved = VaultSummary.Read.Known(true, Instant.EPOCH),
        )
        assertFalse(securityVaultSummaryLine(empty).second)
        assertEquals("Logins and cards. None yet", securityVaultSummaryLine(empty).first)
    }
}
