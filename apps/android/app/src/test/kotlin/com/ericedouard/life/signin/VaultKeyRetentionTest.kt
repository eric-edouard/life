package com.ericedouard.life.signin

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.passed
import com.ericedouard.life.pairing.PairingStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

private class FakeRememberedKey : RememberedVaultKey {
    var key: SecretKey? = null
    override fun cipher(iv: ByteArray?): Cipher? = key?.let { k ->
        Cipher.getInstance("AES/GCM/NoPadding").apply {
            if (iv == null) init(Cipher.ENCRYPT_MODE, k) else init(Cipher.DECRYPT_MODE, k, GCMParameterSpec(128, iv))
        }
    }

    override fun make() {
        key = SecretKeySpec(ByteArray(32).also(SecureRandom()::nextBytes), "AES")
    }

    override fun delete() {
        key = null
    }
}

class VaultKeyRetentionTest {
    private val prefs = FakePreferences()
    private val key = FakeRememberedKey()
    private var outcome: Outcome = passed()
    private val retention = VaultKeyRetention(prefs, key) { _, _ -> outcome }
    private val recoveryText = VaultItemsKey.generate()
    private val vault = VaultItemsKey.parse(recoveryText).vault

    @Test fun remembersAndReadsScopedToPairingAndVault() = runBlocking {
        assertEquals(VaultKeyRetention.Save.Saved, retention.remember("pair-1", vault, recoveryText))
        assertTrue(retention.hasRemembered("pair-1", vault))
        assertFalse(retention.hasRemembered("pair-2", vault))
        assertFalse(retention.hasRemembered("pair-1", "other-vault"))

        val found = retention.read("pair-1", vault)
        assertTrue(found is VaultKeyRetention.Read.Found)
        assertEquals(recoveryText, (found as VaultKeyRetention.Read.Found).keyText)

        // Wrong pairing returns Missing without leaking key.
        assertEquals(VaultKeyRetention.Read.Missing, retention.read("pair-2", vault))
    }

    @Test fun authDenialKeepsRememberedKey() = runBlocking {
        assertEquals(VaultKeyRetention.Save.Saved, retention.remember("pair-1", vault, recoveryText))
        outcome = Outcome.NotPassed("Cancelled")
        val denied = retention.read("pair-1", vault)
        assertTrue(denied is VaultKeyRetention.Read.NotPassed)
        assertTrue(retention.hasRemembered("pair-1", vault))
    }

    @Test fun invalidationClearsOnlyRememberedKey() = runBlocking {
        prefs.edit().putString("savedLogins", "keep-me").commit()
        assertEquals(VaultKeyRetention.Save.Saved, retention.remember("pair-1", vault, recoveryText))
        key.key = null
        val invalidated = retention.read("pair-1", vault)
        assertTrue(invalidated is VaultKeyRetention.Read.Invalidated)
        assertFalse(retention.hasRemembered("pair-1", vault))
        assertEquals("keep-me", prefs.getString("savedLogins", null))
    }

    @Test fun unpairClearsRememberedKeyViaPairingStorePrefix() {
        assertTrue(VaultKeyRetention.PREFIX in PairingStore.OF_PAIRING)
    }
}
