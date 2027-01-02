package com.ericedouard.life.signin

import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import com.ericedouard.life.answers.OwnerCheck.Outcome
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Separate Keystore key for optional Vault recovery-key retention so invalidation never touches saved logins or cards. */
internal interface RememberedVaultKey {
    fun cipher(iv: ByteArray?): Cipher?
    fun make()
    fun delete()
}

internal class KeystoreRememberedVaultKey : RememberedVaultKey {
    private val store by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

    override fun cipher(iv: ByteArray?): Cipher? {
        val key = try {
            store.getKey(ALIAS, null) as SecretKey? ?: return null
        } catch (e: UnrecoverableKeyException) {
            if (e.cause == null) return null else throw e
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        return try {
            if (iv == null) cipher.init(Cipher.ENCRYPT_MODE, key) else cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            cipher
        } catch (_: KeyPermanentlyInvalidatedException) {
            null
        }
    }

    override fun make() {
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setUserAuthenticationRequired(true)
                    .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
                    .build(),
            )
            generateKey()
        }
    }

    override fun delete() {
        if (store.containsAlias(ALIAS)) store.deleteEntry(ALIAS)
    }

    private companion object {
        const val ALIAS = "life.vault.remembered-key"
    }
}

/** Optional device-authenticated retention of the Vault sync recovery key, scoped to one pairing and vault. */
internal class VaultKeyRetention(
    private val prefs: SharedPreferences,
    private val key: RememberedVaultKey,
    private val check: suspend (reason: String, cipher: Cipher) -> Outcome,
) {
    @Serializable
    private data class Entry(val pairingId: String, val vault: String, val sealed: String)

    sealed interface Read {
        class Found(val keyText: String) : Read
        data object Missing : Read
        data class Invalidated(val why: String) : Read
        data class NotPassed(val why: String) : Read
        data class Failed(val why: String) : Read
    }

    sealed interface Save {
        data object Saved : Save
        data class NotPassed(val why: String) : Save
        data class Failed(val why: String) : Save
    }

    fun hasRemembered(pairingId: String, vault: String? = null): Boolean {
        val entry = load(pairingId) ?: return false
        return vault == null || entry.vault == vault
    }

    suspend fun remember(pairingId: String, vault: String, keyText: String): Save = try {
        val cipher = withContext(Dispatchers.IO) { cipherToSave() }
        when (val outcome = check("Remember your Vault key on this phone", cipher)) {
            is Outcome.NotPassed -> Save.NotPassed(outcome.why)
            is Outcome.Passed -> withContext(Dispatchers.IO) {
                cipher.updateAAD(aad(pairingId, vault))
                val sealed = Base64.getEncoder().encodeToString(cipher.iv + cipher.doFinal(keyText.toByteArray()))
                val written = prefs.edit().apply {
                    prefs.all.keys.filter { it.startsWith(PREFIX) }.forEach(::remove)
                    putString(storageKey(pairingId), Json.encodeToString(Entry(pairingId, vault, sealed)))
                }.commit()
                if (written) Save.Saved else Save.Failed("Couldn’t remember your Vault key on this phone.")
            }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        Save.Failed("Couldn’t remember your Vault key on this phone.")
    }

    suspend fun read(pairingId: String, expectedVault: String?): Read {
        val entry = load(pairingId) ?: return Read.Missing
        if (entry.pairingId != pairingId || (expectedVault != null && entry.vault != expectedVault)) {
            forget()
            return Read.Missing
        }
        return try {
            val bytes = Base64.getDecoder().decode(entry.sealed)
            val cipher = withContext(Dispatchers.IO) { key.cipher(bytes.copyOf(LoginKey.IV)) }
            if (cipher == null) {
                forget()
                return Read.Invalidated(INVALIDATED)
            }
            when (val outcome = check("Unlock your remembered Vault key", cipher)) {
                is Outcome.NotPassed -> Read.NotPassed(outcome.why)
                is Outcome.Passed -> withContext(Dispatchers.IO) {
                    cipher.updateAAD(aad(entry.pairingId, entry.vault))
                    val text = cipher.doFinal(bytes, LoginKey.IV, bytes.size - LoginKey.IV).decodeToString(throwOnInvalidSequence = true)
                    if (VaultItemsKey.parse(text).vault != entry.vault) {
                        forget()
                        Read.Invalidated(INVALIDATED)
                    } else {
                        Read.Found(text)
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            forget()
            Read.Invalidated(INVALIDATED)
        }
    }

    fun forget() {
        val keys = prefs.all.keys.filter { it.startsWith(PREFIX) }
        if (keys.isEmpty()) return
        prefs.edit().apply { keys.forEach(::remove) }.commit()
    }

    private fun load(pairingId: String): Entry? = prefs.getString(storageKey(pairingId), null)?.let {
        runCatching { Json.decodeFromString<Entry>(it) }.getOrNull()
    }

    private fun cipherToSave(): Cipher {
        val held = try {
            key.cipher(null)
        } catch (_: Exception) {
            null
        }
        if (held != null) return held
        forget()
        key.make()
        return checkNotNull(key.cipher(null))
    }

    private fun storageKey(pairingId: String) = "$PREFIX$pairingId"
    private fun aad(pairingId: String, vault: String) = "vault-remembered\n$pairingId\n$vault".toByteArray()

    companion object {
        const val PREFIX = "vaultSyncRememberedKey/"
        const val INVALIDATED = "Your remembered Vault key was cleared. Enter your recovery key again."
    }
}
