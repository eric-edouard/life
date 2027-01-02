package com.ericedouard.life.signin

import android.content.SharedPreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import java.util.Base64
import javax.crypto.Cipher
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Optional device-authenticated retention of the Vault sync recovery key, scoped to one pairing and vault. */
internal class VaultKeyRetention(
    private val prefs: SharedPreferences,
    private val key: DeviceAuthAesKey,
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
            val cipher = withContext(Dispatchers.IO) { key.cipher(bytes.copyOf(DeviceAuthAesKey.IV)) }
            if (cipher == null) {
                forget()
                return Read.Invalidated(INVALIDATED)
            }
            when (val outcome = check("Unlock your remembered Vault key", cipher)) {
                is Outcome.NotPassed -> Read.NotPassed(outcome.why)
                is Outcome.Passed -> withContext(Dispatchers.IO) {
                    cipher.updateAAD(aad(entry.pairingId, entry.vault))
                    val text = cipher.doFinal(bytes, DeviceAuthAesKey.IV, bytes.size - DeviceAuthAesKey.IV).decodeToString(throwOnInvalidSequence = true)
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
