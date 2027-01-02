package com.ericedouard.life.signin

import android.hardware.biometrics.BiometricPrompt
import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.passed
import com.ericedouard.life.cards.OwnerPrompt
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The cases of the iPhone's `SavedCardsTests`, with one key for logins and cards. The number is a published test one. */
class SavedCardsTest {
    private val prefs = FakePreferences()
    private val key = MadeUpKey()
    private var hasLock = true
    private var outcome: Outcome = passed()
    private val asked = mutableListOf<String>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var whileAsked: suspend () -> Unit = {}
    private val vault = SavedLogins(prefs, key, { hasLock }, scope) { reason, _ ->
        asked += reason
        whileAsked()
        outcome
    }
    private val now = Instant.parse("2026-12-31T12:00:00Z")
    private val visa = PaymentCard.of("4242424242424242", "Sam Made-Up", "2031-04", "123", now)!!
    private val login = ImportCandidate("shop.example.test", "sam", "made-up-pass")

    @After fun stop() = scope.cancel()

    @Test fun oneUnlockSavesLoginsAndCardsAndEachReadAsksAgain() = runBlocking {
        val result = vault.importBatch(listOf(login), listOf(visa, visa))
        assertEquals(ImportBatchResult(1, 0, 0, 0, ImportBatchResult(1, 0, 1, 0)), result)
        assertEquals(listOf("Save 1 login and 1 card on this phone"), asked)
        val saved = vault.cards().single()
        assertTrue(saved.isFor(visa.face))
        for (kept in prefs.all.values) assertFalse(listOf("4242424242424242", "Sam Made").any { it in kept.toString() })
        val read = vault.card(saved, "Pay", now)!!
        assertEquals(listOf("4242424242424242", "Sam Made-Up", "123"), listOf(read.number, read.holder, read.code))
        assertEquals("made-up-pass", (vault.read(vault.list().single()) as SavedLogins.Read.Password).words)
        assertEquals(3, asked.size)
        assertEquals(1, vault.importBatch(emptyList(), listOf(visa)).cards?.skipped)
        assertEquals(4, asked.size)
    }

    @Test fun matchingLabelsKeepTheirOwnNumbers() = runBlocking {
        val other = PaymentCard.of("4000000000024242", "Test", "2031-04", null, now)!!
        assertEquals(2, vault.importBatch(emptyList(), listOf(visa, other)).cards?.saved)
        assertEquals(2, vault.importBatch(emptyList(), listOf(other, visa)).cards?.skipped)
        val rows = vault.cards().sortedBy { it.position }
        assertTrue(rows.first().name != rows.last().name)
        assertTrue(vault.delete(rows.first()))
        assertEquals(other.number, vault.card(vault.cards().single(), "Pay", now)?.number)
    }

    @Test fun aCardOpensOnlyAsItself() = runBlocking {
        vault.importBatch(emptyList(), listOf(visa))
        assertEquals(null, vault.card(vault.cards().single().copy(expiry = "2032-04"), "Pay", now))
    }

    @Test fun aRefusedCheckGivesNoCardAndSavesNone() = runBlocking {
        vault.importBatch(emptyList(), listOf(visa))
        outcome = Outcome.NotPassed("Cancelled")
        assertEquals(null, vault.card(vault.cards().single(), "Pay", now))
        val other = PaymentCard.of("5555555555554444", "Sam", "2031-04", null, now)!!
        assertEquals(1, vault.importBatch(emptyList(), listOf(other)).cards?.failed)
        assertEquals(1, vault.cards().size)
    }

    @Test fun onlyAKnownCauseIsNamed() = runBlocking {
        vault.importBatch(emptyList(), listOf(visa))
        val other = PaymentCard.of("5555555555554444", "Sam", "2031-04", null, now)!!
        for ((ended, refusal) in listOf(
            Outcome.NotPassed.cancelled to VaultRefusal.Cancelled,
            OwnerPrompt.failed(BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL) to VaultRefusal.NoScreenLock,
            OwnerPrompt.failed(BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT) to VaultRefusal.TooManyTries,
            OwnerPrompt.stopped to null,
            OwnerPrompt.failed(BiometricPrompt.BIOMETRIC_ERROR_HW_UNAVAILABLE) to null,
        )) {
            outcome = ended
            var heard: VaultRefusal? = null
            assertEquals(null, vault.card(vault.cards().single(), "Pay", now) { heard = it })
            assertEquals(refusal, heard)
            assertEquals(refusal, vault.importBatch(listOf(login), listOf(other)).refusal)
            // Comparing it with the card already here asks first.
            assertEquals(refusal, vault.importBatch(emptyList(), listOf(visa)).refusal)
        }
        assertEquals(1, vault.cards().size)
        assertTrue(vault.list().isEmpty())
        assertEquals(null, saveProblem(VaultRefusal.Cancelled))
        hasLock = false
        assertEquals(VaultRefusal.NoScreenLock, vault.importBatch(listOf(login)).refusal)
    }

    @Test fun aCardSavedWhileAnotherImportAsksIsKeptOnce() = runBlocking {
        whileAsked = {
            whileAsked = {}
            vault.importBatch(emptyList(), listOf(visa))
        }
        val later = vault.importBatch(emptyList(), listOf(visa)).cards
        assertEquals(listOf(0, 1, 0), listOf(later?.saved, later?.skipped, later?.failed))
        assertEquals(1, vault.cards().size)
    }

    @Test fun deletingTheLastLoginKeepsTheCardsKey() = runBlocking {
        vault.importBatch(listOf(login), listOf(visa))
        vault.delete(vault.list().single())
        vault.importBatch(listOf(login))
        assertEquals("4242424242424242", vault.card(vault.cards().single(), "Pay", now)?.number)
        assertTrue(vault.delete(vault.cards().single()))
        assertTrue(vault.cards().isEmpty())
        assertEquals(1, vault.list().size)
    }

    @Test fun cardsGoWithTheScreenLock() = runBlocking {
        vault.importBatch(emptyList(), listOf(visa))
        hasLock = false
        assertTrue(vault.cards().isEmpty())
        assertTrue(vault.wereLost)
        assertEquals(1, vault.importBatch(emptyList(), listOf(visa)).cards?.failed)
    }

    @Test fun anExpiryIsReadAsItIsTyped() {
        val august = java.time.YearMonth.of(2029, 8)
        for (typed in listOf("08/29", "8/29", "08/2029", " 08 / 29 ", "0829", "082029")) assertEquals(typed, august, typedExpiry(typed))
        for (typed in listOf("", "08", "829", "13/29", "00/29", "08/9", "aa/29")) assertEquals(typed, null, typedExpiry(typed))
    }

    @Test fun anImportSaysWhatItKept() {
        val none = ImportBatchResult(0, 0, 0, 0)
        assertEquals("1 login saved on this phone", loginImportSummary(ImportBatchResult(1, 0, 0, 0), isFile = false).first)
        assertEquals("2 logins and 1 card saved on this phone", loginImportSummary(ImportBatchResult(1, 1, 0, 0, ImportBatchResult(1, 0, 0, 0)), isFile = false).first)
        assertEquals("3 cards saved on this phone", loginImportSummary(none.copy(cards = ImportBatchResult(3, 0, 0, 0)), isFile = false).first)
        assertEquals("Life already has this card", loginImportSummary(none.copy(cards = ImportBatchResult(0, 0, 1, 0)), isFile = false).first)
        assertTrue("1 couldn’t be saved" in loginImportSummary(ImportBatchResult(1, 0, 0, 0, ImportBatchResult(0, 0, 0, 1)), isFile = false).second)
    }
}
