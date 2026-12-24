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

/** The key saved logins are sealed with. */
interface LoginKey {
    /** For one use, once his check let it through: to seal, or to open what `iv` began. Null when there is no key, or it
     * went with the phone's screen lock; throws when it cannot tell now. */
    fun cipher(iv: ByteArray?): Cipher?

    /** Makes one in place of any other: what that one sealed is lost. */
    fun make()

    companion object {
        const val IV = 12
    }
}

/** An AES key that never leaves Android's Keystore, which lets each use through only after a strong fingerprint or face,
 * or the phone's screen lock, and ends it when that lock is removed. */
class KeystoreLoginKey : LoginKey {
    private val store by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

    override fun cipher(iv: ByteArray?): Cipher? {
        val key = try {
            store.getKey(ALIAS, null) as SecretKey? ?: return null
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
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setUserAuthenticationRequired(true)
                    .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
                    .build(),
            )
            generateKey()
        }
    }

    private companion object {
        const val ALIAS = "saved-logins"
    }
}
