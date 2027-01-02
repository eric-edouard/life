package com.ericedouard.life.signin

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** A device-authenticated AES-GCM key held in Android's Keystore (saved logins, remembered Vault key, Mac password). */
interface DeviceAuthAesKey {
    /** For one use, once his check let it through: to seal, or to open what `iv` began. Null when there is no key, or it
     * went with the phone's screen lock or biometrics; throws when it cannot tell now. */
    fun cipher(iv: ByteArray?): Cipher?

    /** Makes one in place of any other: what that one sealed is lost. */
    fun make()

    /** Deletes the key entry when present. */
    fun delete()

    companion object {
        const val IV = 12
    }
}

/**
 * Parameterized `AndroidKeyStore` AES-GCM key behind `userAuthenticationRequired = true`.
 * Preserves per-use Keystore aliases, auth flags, and biometric-enrollment invalidation rules.
 */
class KeystoreAesGcmKey(
    private val alias: String,
    private val authTypes: Int,
    private val invalidateOnBiometricEnrollment: Boolean = false,
) : DeviceAuthAesKey {
    private val store by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

    override fun cipher(iv: ByteArray?): Cipher? {
        val key = try {
            store.getKey(alias, null) as SecretKey? ?: return null
        } catch (e: UnrecoverableKeyException) {
            // How `getKey` says the lock took the key; a Keystore that failed gives its cause (`AndroidKeyStoreSpi`).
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
                KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setUserAuthenticationRequired(true)
                    .setUserAuthenticationParameters(0, authTypes)
                    .apply { if (invalidateOnBiometricEnrollment) setInvalidatedByBiometricEnrollment(true) }
                    .build(),
            )
            generateKey()
        }
    }

    override fun delete() {
        runCatching {
            if (store.containsAlias(alias)) store.deleteEntry(alias)
        }
    }

    companion object {
        private const val STRONG_OR_CREDENTIAL =
            KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL

        /** Saved logins and payment cards (`SavedLogins`): strong biometrics or device credential, alias `"saved-logins"`. */
        fun savedLogins(): KeystoreAesGcmKey = KeystoreAesGcmKey(
            alias = "saved-logins",
            authTypes = STRONG_OR_CREDENTIAL,
        )

        /** Optional Vault recovery-key retention (`VaultKeyRetention`): separate alias `"life.vault.remembered-key"`. */
        fun rememberedVaultKey(): KeystoreAesGcmKey = KeystoreAesGcmKey(
            alias = "life.vault.remembered-key",
            authTypes = STRONG_OR_CREDENTIAL,
        )

        /** Shared Mac password (`MacPassword`, C5 Admin & C3 Unlock): `BIOMETRIC_STRONG` only, invalidated on biometric enrollment, alias `"life.mac-password"`. */
        fun macPassword(): KeystoreAesGcmKey = KeystoreAesGcmKey(
            alias = "life.mac-password",
            authTypes = KeyProperties.AUTH_BIOMETRIC_STRONG,
            invalidateOnBiometricEnrollment = true,
        )
    }
}
