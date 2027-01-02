package com.ericedouard.life.signin

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.passed
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.security.ProviderException
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Plain-JVM AES-GCM stand-in for `KeystoreAesGcmKey.macPassword()`. */
internal class FakeMacPasswordKey : DeviceAuthAesKey {
    var key: SecretKey? = null
    var isTransientError = false
    var deletedCount = 0

    override fun cipher(iv: ByteArray?): Cipher? {
        if (isTransientError) throw ProviderException("keystore busy")
        return key?.let { secret ->
            Cipher.getInstance("AES/GCM/NoPadding").apply {
                if (iv == null) init(Cipher.ENCRYPT_MODE, secret)
                else init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, iv))
            }
        }
    }

    override fun make() {
        key = SecretKeySpec(ByteArray(32).also(SecureRandom()::nextBytes), "AES")
    }

    override fun delete() {
        key = null
        deletedCount++
    }
}

/** Ports every case of `MacPasswordTests.swift` plus Android Keystore biometric-only & re-enrollment rules. */
class MacPasswordTest {
    private val link = "linkofthepairedcomputer0000000000"
    private val other = "linkofanothercomputer000000000000"

    private val prefs = FakePreferences()
    private val key = FakeMacPasswordKey()
    private var biometry = true
    private var passcodeOutcome: Outcome = passed()
    private var biometricOutcome: Outcome = passed()
    private val passcodePrompts = mutableListOf<String>()
    private val biometricPrompts = mutableListOf<String>()

    private fun store() = MacPassword(
        prefs = prefs,
        key = key,
        hasBiometry = { biometry },
        authenticate = { reason ->
            passcodePrompts += reason
            passcodeOutcome
        },
        authenticateBiometric = { reason, _ ->
            biometricPrompts += reason
            biometricOutcome
        },
    )

    @Test fun deletionDoesNotMistakeUnreadableStorageForAbsence() {
        prefs.edit().putString("macPasswords", "[").commit()
        assertFalse(store().forget(link))
        assertEquals(0, key.deletedCount)
    }

    @Test fun unpairDiscardsTheKeyEvenWhenTheListIsUnreadableAndDiskIsFull() {
        key.make()
        prefs.edit().putString("macPasswords", "[").commit()
        prefs.isFull = true
        store().sweep(null)
        assertEquals(1, key.deletedCount)
        assertTrue(key.key == null)
    }

    @Test fun typedPasswordIsSavedOnlyAfterAcceptedAndEncryptedAtRest() = runBlocking {
        val passwords = store()
        val sent = mutableListOf<String>()
        val approval = passwords.approve(typed = "synthetic-pass", link = link, reason = "Run") { pw ->
            sent += pw
            // Must NOT be persisted before macOS confirms acceptance.
            assertFalse(passwords.isKept(link))
            MacPassword.Verdict.Accepted
        }
        assertEquals(MacPassword.Approval.Sent(MacPassword.Verdict.Accepted), approval)
        assertEquals(listOf("synthetic-pass"), sent)
        assertEquals(listOf("Run"), biometricPrompts)
        assertTrue(passcodePrompts.isEmpty())
        assertTrue(passwords.isKept(link))
        assertFalse(passwords.isKept(other))
        // Plaintext password must never appear in SharedPreferences.
        assertFalse(prefs.all.values.joinToString().contains("synthetic-pass"))
    }

    @Test fun refusedPasswordIsForgottenAndNeverKept() = runBlocking {
        val passwords = store()
        // First store an accepted password, then refuse a later run.
        passwords.approve(typed = "old-pass", link = link, reason = "Run") { MacPassword.Verdict.Accepted }
        assertTrue(passwords.isKept(link))

        val refused = passwords.approve(typed = "wrong", link = link, reason = "Run") { MacPassword.Verdict.Refused }
        assertEquals(MacPassword.Approval.Sent(MacPassword.Verdict.Refused), refused)
        assertFalse(passwords.isKept(link))
        assertEquals(1, key.deletedCount)
    }

    @Test fun notAskedAndLostConnectionNeitherSaveNorForget() = runBlocking {
        val passwords = store()
        passwords.approve(typed = "kept-pass", link = link, reason = "Run") { MacPassword.Verdict.Accepted }
        assertTrue(passwords.isKept(link))

        val notAsked = passwords.approve(typed = "other-pass", link = link, reason = "Run") { MacPassword.Verdict.NotAsked }
        assertEquals(MacPassword.Approval.Sent(MacPassword.Verdict.NotAsked), notAsked)
        assertTrue(passwords.isKept(link))

        var threw = false
        try {
            passwords.approve(typed = "other-pass", link = link, reason = "Run") { throw IOException("offline") }
        } catch (_: IOException) {
            threw = true
        }
        assertTrue(threw)
        assertTrue(passwords.isKept(link))
        // Original kept password is unchanged.
        assertEquals(MacPassword.Kept.Read("kept-pass"), passwords.kept(link, "Read"))
    }

    @Test fun cancelledBiometricsSendsNothingAndDeletesNothing() = runBlocking {
        val passwords = store()
        passwords.approve(typed = "kept-pass", link = link, reason = "Run") { MacPassword.Verdict.Accepted }
        biometricOutcome = Outcome.NotPassed("You cancelled.")
        var sends = 0

        val typedRes = passwords.approve(typed = "new", link = link, reason = "Run") {
            sends++
            MacPassword.Verdict.Accepted
        }
        val keptRes = passwords.approve(typed = null, link = link, reason = "Run") {
            sends++
            MacPassword.Verdict.Accepted
        }
        assertTrue(typedRes is MacPassword.Approval.NotSent)
        assertTrue(keptRes is MacPassword.Approval.NotSent)
        assertEquals(0, sends)
        assertTrue(passwords.isKept(link))
    }

    @Test fun keptPasswordIsReadBehindBiometricsAndUsedOnce() = runBlocking {
        val passwords = store()
        passwords.approve(typed = "kept-pass", link = link, reason = "Run") { MacPassword.Verdict.Accepted }
        biometricPrompts.clear()

        var sent: String? = null
        val approval = passwords.approve(typed = null, link = link, reason = "Run on Mac") { pw ->
            sent = pw
            MacPassword.Verdict.Accepted
        }
        assertEquals(MacPassword.Approval.Sent(MacPassword.Verdict.Accepted), approval)
        assertEquals("kept-pass", sent)
        assertEquals(listOf("Run on Mac"), biometricPrompts)
        assertTrue(passcodePrompts.isEmpty())
    }

    @Test fun phoneWithoutStrongBiometricsUsesPasscodeAndKeepsNothing() = runBlocking {
        biometry = false
        val passwords = store()
        assertFalse(passwords.canKeep)

        var sent: String? = null
        val approval = passwords.approve(typed = "one-shot", link = link, reason = "Run") { pw ->
            sent = pw
            MacPassword.Verdict.Accepted
        }
        assertEquals(MacPassword.Approval.Sent(MacPassword.Verdict.Accepted), approval)
        assertEquals("one-shot", sent)
        assertEquals(listOf("Run"), passcodePrompts)
        assertTrue(biometricPrompts.isEmpty())
        assertFalse(passwords.isKept(link))
        assertEquals(null, key.key)
    }

    @Test fun sweepRemovesOtherComputersAndUnpairDeletesAllWithoutPrompting() = runBlocking {
        val passwords = store()
        passwords.approve(typed = "pass-1", link = link, reason = "Run") { MacPassword.Verdict.Accepted }
        passwords.approve(typed = "pass-2", link = other, reason = "Run") { MacPassword.Verdict.Accepted }
        biometricPrompts.clear()
        passcodePrompts.clear()

        assertTrue(passwords.isKept(link))
        assertTrue(passwords.isKept(other))
        assertTrue(biometricPrompts.isEmpty() && passcodePrompts.isEmpty())

        // Re-paired / loaded with `link`: `other` is swept, `link` remains.
        passwords.sweep(keeping = link)
        assertTrue(passwords.isKept(link))
        assertFalse(passwords.isKept(other))

        // Unpaired (`keeping = null`): everything goes and Keystore alias is deleted.
        passwords.sweep(keeping = null)
        assertFalse(passwords.isKept(link))
        assertEquals(null, key.key)
    }

    @Test fun biometricReEnrollmentInvalidatesKeyAndRemovesStoredItem() = runBlocking {
        val passwords = store()
        passwords.approve(typed = "kept-pass", link = link, reason = "Run") { MacPassword.Verdict.Accepted }
        assertTrue(passwords.isKept(link))

        // Transient Keystore error must NOT delete the stored password.
        key.isTransientError = true
        assertTrue(passwords.kept(link, "Run") is MacPassword.Kept.Cancelled)
        assertTrue(passwords.isKept(link))
        key.isTransientError = false

        // Keystore key invalidated by biometric re-enrollment (`cipher(iv) == null`).
        key.key = null
        val approval = passwords.approve(typed = null, link = link, reason = "Run") { MacPassword.Verdict.Accepted }
        assertEquals(MacPassword.Approval.NotSent(MacPassword.BIOMETRY_CHANGED), approval)
        assertFalse(passwords.isKept(link))
    }

    @Test fun sweepDuringInFlightCheckPreventsSavingAcceptedPassword() = runBlocking {
        for (keeping in listOf(null, link)) {
            val passwords = store()
            val approval = passwords.approve(typed = "pass", link = link, reason = "Run") {
                passwords.sweep(keeping = keeping)
                MacPassword.Verdict.Accepted
            }
            assertEquals(MacPassword.Approval.Sent(MacPassword.Verdict.Accepted), approval)
            assertFalse("Must not save after sweep(keeping=$keeping)", passwords.isKept(link))
        }
    }

    @Test fun readPasswordNeverWritesItselfOutAndDirectKeepWorksForUnlock() = runBlocking {
        val read = MacPassword.Kept.Read("made-up-secret")
        assertFalse(read.toString().contains("made-up-secret"))
        assertEquals("Read(redacted)", read.toString())

        val passwords = store()
        assertTrue(passwords.keep("unlock-pass", link = link, reason = "Save for Unlock"))
        assertEquals(MacPassword.Kept.Read("unlock-pass"), passwords.kept(link, "Unlock"))

        biometry = false
        assertFalse(passwords.keep("nope", link = other, reason = "Save"))
        assertFalse(passwords.isKept(other))
    }

    @Test fun tamperedLinkInStoredJsonFailsAadAndDeletesEntry() = runBlocking {
        val passwords = store()
        passwords.approve(typed = "kept-pass", link = link, reason = "Run") { MacPassword.Verdict.Accepted }
        val raw = checkNotNull(prefs.getString("macPasswords", null))
        assertTrue(raw.contains(link))
        prefs.edit().putString("macPasswords", raw.replace(link, other)).commit()

        assertEquals(MacPassword.Kept.Gone, passwords.kept(other, "Run"))
        assertFalse(passwords.isKept(other))
    }

    @Test fun sweepDuringKeepAfterPreventsStoringPassword() = runBlocking {
        for (keeping in listOf(null, link)) {
            val passwords = store()
            val result = passwords.keepAfter("unlock-pass", link = link, reason = "Save") {
                passwords.sweep(keeping = keeping)
                null
            }
            assertEquals(MacPassword.KeepAfter.Cancelled, result)
            assertFalse("Must not store after sweep(keeping=$keeping)", passwords.isKept(link))
        }
    }
}
