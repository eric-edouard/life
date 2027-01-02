package com.ericedouard.life.signin

import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import com.ericedouard.life.answers.OwnerCheck.Outcome
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Hardware-backed Keystore key sealing the shared Mac password (`MacPassword`, C5 Admin & C3 Unlock). */
interface MacPasswordKey {
    fun cipher(iv: ByteArray?): Cipher?
    fun make()
    fun delete()

    companion object {
        const val IV = 12
        const val ALIAS = "life.mac-password"
    }
}

/** One AES-GCM key in `AndroidKeyStore` behind `BIOMETRIC_STRONG`, invalidated when biometrics are re-enrolled. */
class KeystoreMacPasswordKey : MacPasswordKey {
    private val store by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

    override fun cipher(iv: ByteArray?): Cipher? {
        val key = try {
            store.getKey(MacPasswordKey.ALIAS, null) as SecretKey? ?: return null
        } catch (e: UnrecoverableKeyException) {
            if (e.cause == null) return null else throw e
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        return try {
            if (iv == null) cipher.init(Cipher.ENCRYPT_MODE, key)
            else cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            cipher
        } catch (_: KeyPermanentlyInvalidatedException) {
            null
        }
    }

    override fun make() {
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(
                    MacPasswordKey.ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setUserAuthenticationRequired(true)
                    .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
                    .setInvalidatedByBiometricEnrollment(true)
                    .build(),
            )
            generateKey()
        }
    }

    override fun delete() {
        runCatching {
            if (store.containsAlias(MacPasswordKey.ALIAS)) store.deleteEntry(MacPasswordKey.ALIAS)
        }
    }
}

/**
 * Shared computer password store on this phone (`MacPassword.swift`, `#5311`, `#5407`, `#5413`), used by C5 Admin
 * (`POST /admin/run`) and C3 Unlock:
 * - Sealed by one hardware-backed Android Keystore key behind `BIOMETRIC_STRONG` (`setInvalidatedByBiometricEnrollment(true)`).
 * - Keyed strictly by the paired computer's Mac link ID, bound into AES-GCM AAD.
 * - Saved ONLY after macOS accepts it (and never if the pairing swept meanwhile).
 * - Deleted on refusal, biometric re-enrollment, unpairing, re-pairing to another computer, or deletion in Saved logins.
 * - A phone without strong biometrics confirms one-shot approvals with its device passcode (`authenticate`) and keeps nothing.
 */
class MacPassword(
    private val prefs: SharedPreferences,
    private val key: MacPasswordKey,
    private val hasBiometry: () -> Boolean,
    /** Passcode or biometric owner check (`DEVICE_CREDENTIAL`) used when strong biometrics are unavailable. */
    private val authenticate: suspend (reason: String) -> Outcome,
    /** Strong-biometrics-only prompt (`BIOMETRIC_STRONG` + `CryptoObject`) for hardware Keystore cipher ops. */
    private val authenticateBiometric: suspend (reason: String, cipher: Cipher) -> Outcome,
) {
    /** What the computer said of the password it was sent. */
    enum class Verdict { Accepted, Refused, NotAsked }

    /** What an approval came to: the computer's verdict, or nothing sent. */
    sealed interface Approval {
        data class Sent(val verdict: Verdict) : Approval

        /** Biometrics/passcode cancelled, failed, or a kept password was invalidated: nothing left this phone. */
        data class NotSent(val why: String? = null) : Approval
    }

    /** What a read behind strong biometrics gave. Never writes a read password out in `toString()`. */
    sealed interface Kept {
        class Read(val password: String) : Kept {
            override fun toString(): String = "Read(redacted)"
            override fun equals(other: Any?): Boolean = other is Read && password == other.password
            override fun hashCode(): Int = password.hashCode()
        }

        /** User cancelled or biometrics failed/locked out; stored item is NOT deleted. */
        data class Cancelled(val why: String) : Kept

        /** Missing or permanently invalidated (e.g. biometrics re-enrolled), so removed: user must type again. */
        data object Gone : Kept
    }

    @Serializable
    private data class Stored(val link: String, val sealed: String)

    /** Incremented on every `sweep`: a password sent before unpairing/re-pairing is never saved after it. */
    @Volatile private var sweeps = 0

    /** Whether an accepted password can be kept on this phone: only behind strong biometrics. */
    val canKeep: Boolean get() = hasBiometry()

    /** Whether this phone keeps a password for `link`: metadata only, never prompts biometrics. */
    fun isKept(link: String?): Boolean = !link.isNullOrBlank() && stored().any { it.link == link }

    /**
     * One explicit tap on "Run once".
     * - `typed != null`: confirms owner first (behind `BIOMETRIC_STRONG` encrypt cipher when `canKeep`, else device
     *   passcode), sends once via `send`, saves ONLY on `Verdict.Accepted` (when `canKeep` and pairing did not sweep),
     *   deletes on `Verdict.Refused`, leaves untouched on `Verdict.NotAsked` or exception.
     * - `typed == null`: reads the kept password behind `BIOMETRIC_STRONG`, sends once via `send`, deletes on
     *   `Verdict.Refused`, never re-saves on `Verdict.Accepted`.
     */
    suspend fun approve(
        typed: String?,
        link: String,
        reason: String,
        keepTyped: Boolean = true,
        send: suspend (String) -> Verdict,
    ): Approval {
        if (link.isBlank()) return Approval.NotSent("Running as administrator needs Life’s encrypted link.")

        val pairing = sweeps
        var encryptCipher: Cipher? = null
        val password: String
        if (typed != null) {
            if (canKeep) {
                val cipher = withContext(Dispatchers.IO) { runCatching { cipherToSave() }.getOrNull() }
                if (cipher != null) {
                    when (val outcome = authenticateBiometric(reason, cipher)) {
                        is Outcome.NotPassed -> return Approval.NotSent(outcome.why)
                        is Outcome.Passed -> encryptCipher = cipher
                    }
                } else {
                    when (val outcome = authenticate(reason)) {
                        is Outcome.NotPassed -> return Approval.NotSent(outcome.why)
                        is Outcome.Passed -> {}
                    }
                }
            } else {
                // Phone with no strong biometrics uses its device passcode and keeps NOTHING.
                when (val outcome = authenticate(reason)) {
                    is Outcome.NotPassed -> return Approval.NotSent(outcome.why)
                    is Outcome.Passed -> {}
                }
            }
            password = typed
        } else {
            when (val read = kept(link, reason)) {
                is Kept.Read -> password = read.password
                is Kept.Cancelled -> return Approval.NotSent(read.why)
                Kept.Gone -> return Approval.NotSent(BIOMETRY_CHANGED)
            }
        }

        val verdict = send(password)
        when (verdict) {
            Verdict.Accepted -> {
                if (keepTyped && typed != null && canKeep && pairing == sweeps && encryptCipher != null) {
                    withContext(Dispatchers.IO) {
                        sealAndStore(password, link, encryptCipher, expectedSweeps = pairing)
                    }
                }
            }
            Verdict.Refused -> forget(link)
            Verdict.NotAsked -> {}
        }
        return Approval.Sent(verdict)
    }

    /** Reads the kept password for `link` behind `BIOMETRIC_STRONG` (shared by C5 Admin and C3 Unlock). */
    suspend fun kept(link: String, reason: String): Kept {
        if (link.isBlank()) return Kept.Gone
        val item = stored().firstOrNull { it.link == link } ?: return Kept.Gone
        val bytes = try {
            Base64.getDecoder().decode(item.sealed)
        } catch (_: IllegalArgumentException) {
            forget(link)
            return Kept.Gone
        }
        if (bytes.size <= MacPasswordKey.IV) {
            forget(link)
            return Kept.Gone
        }
        val iv = bytes.copyOf(MacPasswordKey.IV)
        val cipher = try {
            withContext(Dispatchers.IO) { key.cipher(iv) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return Kept.Cancelled("This phone couldn’t read the saved password. Try again.")
        }
        if (cipher == null) {
            // Biometrics re-enrolled or screen lock removed invalidated the Keystore key: remove unreadable entry.
            forget(link)
            return Kept.Gone
        }
        return when (val outcome = authenticateBiometric(reason, cipher)) {
            is Outcome.NotPassed -> Kept.Cancelled(outcome.why)
            is Outcome.Passed -> try {
                withContext(Dispatchers.IO) {
                    cipher.updateAAD(boundTo(link))
                    val plain = cipher.doFinal(bytes, MacPasswordKey.IV, bytes.size - MacPasswordKey.IV)
                    Kept.Read(plain.decodeToString())
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                forget(link)
                Kept.Gone
            }
        }
    }

    /** Outcome of `keepAfter`: one strong biometric prompt, then a host check (`beforeSave`), then sealed storage. */
    sealed interface KeepAfter {
        data object Kept : KeepAfter
        data object Cancelled : KeepAfter
        data object BiometryLocked : KeepAfter
        data class Refused(val why: String) : KeepAfter
        data object NotKept : KeepAfter
    }

    /**
     * Direct save behind `BIOMETRIC_STRONG` (for C3 Unlock reuse). Returns `false` when strong biometrics are
     * unavailable, authentication is cancelled, or the pairing swept meanwhile.
     */
    suspend fun keep(password: String, link: String, reason: String): Boolean =
        keepAfter(password, link, reason) { null } == KeepAfter.Kept

    /**
     * Single-prompt save for C3 Unlock: prepares the hardware Keystore cipher, authenticates `BIOMETRIC_STRONG` once,
     * runs `beforeSave` (e.g. turning on `host.unlockFromPhone` on the Mac), and seals/stores ONLY if `beforeSave`
     * returns `null`, `isCancelled` is still false, and no pairing `sweep` happened meanwhile.
     */
    suspend fun keepAfter(
        password: String,
        link: String,
        reason: String,
        isCancelled: () -> Boolean = { false },
        beforeSave: suspend () -> String?,
    ): KeepAfter {
        if (!canKeep || link.isBlank() || password.isEmpty()) return KeepAfter.NotKept
        val pairing = sweeps
        val cipher = try {
            withContext(Dispatchers.IO) { cipherToSave() }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return KeepAfter.NotKept
        }
        when (val outcome = authenticateBiometric(reason, cipher)) {
            is Outcome.NotPassed -> return if (outcome.isLockout) KeepAfter.BiometryLocked else KeepAfter.Cancelled
            is Outcome.Passed -> {}
        }
        if (pairing != sweeps || isCancelled()) return KeepAfter.Cancelled
        val refusal = beforeSave()
        if (refusal != null) return KeepAfter.Refused(refusal)
        if (pairing != sweeps || isCancelled()) return KeepAfter.Cancelled
        val stored = withContext(Dispatchers.IO) { sealAndStore(password, link, cipher, expectedSweeps = pairing) }
        return if (stored) KeepAfter.Kept else if (pairing != sweeps) KeepAfter.Cancelled else KeepAfter.NotKept
    }

    /** Deletes the stored password for `link` (and deletes the Keystore alias when no items remain). */
    fun forget(link: String): Boolean = synchronized(this) {
        val emptyAfter = writeStored { list -> list.filterNot { it.link == link } } ?: return false
        sweeps++
        if (emptyAfter) key.delete()
        true
    }

    /** Unpaired, or paired with another computer: deletes every password whose link ID is not `keeping`. */
    fun sweep(keeping: String?) {
        synchronized(this) {
            sweeps++
            if (keeping.isNullOrBlank()) {
                // Even unreadable records or a failed preferences write must lose their key on unpair.
                prefs.edit().remove(PREF_KEY).commit()
                key.delete()
            } else if (writeStored { list -> list.filter { it.link == keeping } } == true) {
                key.delete()
            }
        }
    }

    private fun cipherToSave(): Cipher {
        val held = try {
            key.cipher(null)
        } catch (e: Exception) {
            if (stored().isEmpty()) null else throw e
        }
        if (held != null) return held
        if (stored().isNotEmpty()) writeStored { emptyList() }
        key.make()
        return checkNotNull(key.cipher(null))
    }

    private fun sealAndStore(
        password: String,
        link: String,
        cipher: Cipher,
        expectedSweeps: Int? = null,
    ): Boolean = runCatching {
        cipher.updateAAD(boundTo(link))
        val sealed = Base64.getEncoder().encodeToString(cipher.iv + cipher.doFinal(password.toByteArray(Charsets.UTF_8)))
        var wrote = false
        synchronized(this) {
            if (expectedSweeps != null && sweeps != expectedSweeps) return@synchronized
            val before = prefs.getString(PREF_KEY, null)
            val next = stored().filterNot { it.link == link } + Stored(link, sealed)
            wrote = prefs.edit().putString(PREF_KEY, Json.encodeToString(next)).commit()
            if (!wrote) prefs.edit().putString(PREF_KEY, before).apply()
        }
        wrote
    }.getOrDefault(false)

    private fun stored(): List<Stored> = synchronized(this) {
        prefs.getString(PREF_KEY, null)?.let { raw ->
            runCatching { Json.decodeFromString<List<Stored>>(raw) }.getOrNull()
        }.orEmpty()
    }

    /** Updates stored items atomically; null on a failed commit, otherwise whether no items remain. */
    private fun writeStored(transform: (List<Stored>) -> List<Stored>): Boolean? = synchronized(this) {
        val before = prefs.getString(PREF_KEY, null)
        val current = if (before == null) emptyList() else
            runCatching { Json.decodeFromString<List<Stored>>(before) }.getOrNull() ?: return@synchronized null
        val next = transform(current)
        if (next == current) return@synchronized next.isEmpty()
        val editor = prefs.edit()
        if (next.isEmpty()) editor.remove(PREF_KEY) else editor.putString(PREF_KEY, Json.encodeToString(next))
        if (!editor.commit()) {
            prefs.edit().putString(PREF_KEY, before).apply()
            return@synchronized null
        }
        next.isEmpty()
    }

    companion object {
        const val BIOMETRY_CHANGED = "Biometrics changed, so this phone forgot the computer password. Type it again."
        private const val PREF_KEY = "macPasswords"

        private fun boundTo(link: String): ByteArray = "mac-password\n$link".toByteArray(Charsets.UTF_8)
    }
}
