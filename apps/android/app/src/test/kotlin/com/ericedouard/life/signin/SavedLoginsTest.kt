package com.ericedouard.life.signin

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.passed
import com.ericedouard.life.signin.SavedLogins.Action
import com.ericedouard.life.signin.SavedLogins.Offer
import com.ericedouard.life.signin.SavedLogins.Read
import java.security.ProviderException
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A key of plain Java, in place of the Keystore's. */
internal class MadeUpKey : DeviceAuthAesKey {
    var key: SecretKey? = null
    var isBroken = false

    override fun cipher(iv: ByteArray?): Cipher? {
        if (isBroken) throw ProviderException("busy")
        return key?.let { key ->
            Cipher.getInstance("AES/GCM/NoPadding").apply {
                if (iv == null) init(Cipher.ENCRYPT_MODE, key) else init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            }
        }
    }

    override fun make() {
        key = SecretKeySpec(ByteArray(32).also(SecureRandom()::nextBytes), "AES")
    }

    override fun delete() {
        key = null
    }
}

/** The cases of the iPhone's `SavedLoginsTests`, and a key that went. */
class SavedLoginsTest {
    private val prefs = FakePreferences()
    private val key = MadeUpKey()
    private var hasLock = true
    private var outcome: Outcome = passed()
    private val asked = mutableListOf<String>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val logins = made()

    private fun made(waitMillis: Long = 600_000) = SavedLogins(prefs, key, { hasLock }, scope, waitMillis) { reason, _ ->
        asked += reason
        outcome
    }

    @After fun stop() = scope.cancel()

    private suspend fun typed(ref: String = "ask_1", url: String = SITE, account: String? = ACCOUNT, password: String = "made-up-pass") {
        logins.began(ref, url, account, password)
        logins.signedIn(ref)
    }

    private suspend fun saved(url: String = SITE, account: String = ACCOUNT, password: String = "made-up-pass") {
        typed(url = url, account = account, password = password)
        assertTrue(logins.save("ask_1"))
    }

    private suspend fun password(login: SavedLogin) = (logins.read(login) as Read.Password).words

    @Test fun aSiteIsOneHttpsAddress() {
        assertEquals("billing.example.test", siteOf(SITE))
        for (same in listOf("HTTPS://Billing.Example.TEST/other", "https://billing.example.test:443/", "https://billing.example.test./")) {
            assertEquals(same, "billing.example.test", siteOf(same))
        }
        for (other in listOf("https://eu.billing.example.test/", "https://example.test/", "https://billing.example.test:8443/")) {
            assertNotEquals(other, "billing.example.test", siteOf(other))
        }
        assertEquals("billing.example.test:8443", siteOf("https://billing.example.test:8443/"))
        for (none in listOf("http://billing.example.test/", "billing.example.test", "", null)) assertNull(none, siteOf(none))
    }

    @Test fun oneTapSavesOneLoginAndItsPasswordIsNowhereToRead() = runBlocking {
        typed()
        assertEquals(Offer("ask_1", "billing.example.test", Action.Save), logins.offered.value)
        assertTrue(logins.save("ask_1"))
        assertNull(logins.offered.value)
        assertFalse("nothing waits any more", logins.save("ask_1"))
        val login = logins.list().single()
        assertEquals("billing.example.test" to ACCOUNT, login.site to login.account)
        assertFalse("made-up-pass" in prefs.all.toString())
        assertEquals("made-up-pass", password(login))
        assertEquals(listOf("Save your login for billing.example.test", "Sign in to billing.example.test"), asked)
    }

    @Test fun aCardListsOnlyItsVerySitesLogins() = runBlocking {
        saved()
        saved(account = "other@example.test")
        saved(url = "https://billing.example.test:8443/")
        saved(url = "https://eu.billing.example.test/")
        assertEquals(listOf("other@example.test", ACCOUNT), logins.matching(SITE).map { it.account })
        assertEquals(1, logins.matching("https://billing.example.test:8443/x").size)
        assertTrue(logins.matching("http://billing.example.test/").isEmpty())
        assertEquals(4, logins.list().size)
    }

    @Test fun theSameLoginIsUpdatedAndAnotherLeftAlone() = runBlocking {
        saved(account = "other@example.test", password = "other-pass")
        saved()
        typed(password = "new-pass")
        assertEquals(Action.Update, logins.offered.value?.action)
        assertTrue(logins.save("ask_1"))
        assertEquals(listOf("other-pass", "new-pass"), logins.list().map { password(it) })
        assertTrue(logins.delete(logins.list().first()))
        assertEquals(listOf(ACCOUNT), logins.list().map { it.account })
    }

    @Test fun aCheckHeDidNotPassSavesAndReadsNothing() = runBlocking {
        saved()
        outcome = Outcome.NotPassed("You cancelled.")
        assertEquals(Read.Not("You cancelled."), logins.read(logins.list().single()))
        typed(password = "new-pass")
        assertFalse(logins.save("ask_1"))
        outcome = passed()
        assertEquals("made-up-pass", password(logins.list().single()))
    }

    @Test fun aSealedPasswordOpensAsItsOwnLoginAlone() = runBlocking {
        saved()
        saved(url = "https://example.test/", password = "other-pass")
        val (one, other) = logins.list()
        assertTrue(logins.read(one.copy(sealed = other.sealed)) is Read.Not)
    }

    @Test fun nothingWaitsWithoutAScreenLockOrAnAccount() = runBlocking {
        hasLock = false
        typed()
        assertEquals(Offer("ask_1", "billing.example.test", null), logins.offered.value)
        // Nor does a lock set before his tap bring it back.
        hasLock = true
        assertFalse(logins.save("ask_1"))
        typed(account = "  ")
        assertNull(logins.offered.value!!.action)
        assertFalse(logins.save("ask_1"))
        assertTrue(asked.isEmpty() && logins.list().isEmpty())
    }

    @Test fun anotherSignInAnEndOrTheTimeDropsWhatWaits() = runBlocking {
        typed(ref = "ask_1")
        typed(ref = "ask_2")
        assertFalse("an earlier toast never saves a later login", logins.save("ask_1"))
        assertEquals("ask_2", logins.offered.value?.ref)
        logins.drop("ask_1")
        assertEquals("another card's end leaves it", "ask_2", logins.offered.value?.ref)
        logins.drop("ask_2")
        assertNull(logins.offered.value)
        assertFalse(logins.save("ask_2"))
        val brief = made(waitMillis = 50)
        brief.began("ask_3", SITE, ACCOUNT, "made-up-pass")
        brief.signedIn("ask_3")
        withTimeout(10_000) { brief.offered.first { it == null } }
        assertFalse(brief.save("ask_3"))
        assertTrue(logins.list().isEmpty())
    }

    @Test fun aKeyThatWentWithTheScreenLockTakesTheLoginsAndSaysSo() = runBlocking {
        saved()
        val login = logins.list().single()
        key.key = null
        assertEquals(Read.Not(SavedLogins.LOST), logins.read(login))
        assertEquals("he is not asked for what cannot open", 1, asked.size)
        assertTrue(logins.wereLost && logins.list().isEmpty())
        saved(password = "new-pass")
        assertFalse(logins.wereLost)
        assertEquals("new-pass", password(logins.list().single()))
        // Seen from the list, and with the lock itself.
        key.key = null
        assertTrue(logins.list().isEmpty() && logins.wereLost)
        saved()
        hasLock = false
        assertTrue(logins.list().isEmpty() && logins.wereLost)
        // A login saved as the key went: the old ones cannot open any more, the new one does.
        hasLock = true
        saved(account = "other@example.test")
        key.key = null
        saved()
        assertEquals(listOf(ACCOUNT), logins.list().map { it.account })
    }

    @Test fun aKeystoreThatDoesNotAnswerLosesNothing() = runBlocking {
        saved()
        key.isBroken = true
        val login = logins.list().single()
        val said = logins.read(login)
        assertTrue(said is Read.Not && said != Read.Not(SavedLogins.LOST))
        typed(password = "new-pass")
        assertFalse(logins.save("ask_1"))
        key.isBroken = false
        assertEquals("made-up-pass", password(logins.list().single()))
        assertFalse(logins.wereLost)
    }

    @Test fun aFullDiskSaysNotSavedAndKeepsWhatWasThere() = runBlocking {
        saved()
        typed(password = "new-pass")
        prefs.isFull = true
        assertFalse(logins.save("ask_1"))
        assertFalse(logins.delete(logins.list().single()))
        prefs.isFull = false
        assertEquals("made-up-pass", password(logins.list().single()))
    }

    private companion object {
        const val SITE = "https://billing.example.test/login"
        const val ACCOUNT = "someone@example.test"
    }

    /** The token field closing leaves the listed logins hidden. */
    @Test fun thePictureComesBackOnlyAsTheLastPartLetsGo() {
        val shown = mutableListOf<Boolean>()
        val list = Recents.hold(shown::add)
        val field = Recents.hold(shown::add)
        field()
        assertFalse(shown.last())
        list()
        assertTrue(shown.last())
    }
}
