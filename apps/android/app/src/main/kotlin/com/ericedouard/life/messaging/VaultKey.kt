package com.ericedouard.life.messaging

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.PublicKey
import java.security.spec.MGF1ParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import javax.crypto.spec.SecretKeySpec

internal interface VaultKey {
    fun enroll()
    fun recipient(): PublicKey
    fun decryptor(): Cipher
    fun forget()
}

internal class KeystoreVaultKey(scope: String) : VaultKey {
    private val alias = "life.vault.$scope"
    private val store by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

    override fun enroll() {
        if (store.containsAlias(alias)) return
        KeyPairGenerator.getInstance("RSA", "AndroidKeyStore").apply {
            initialize(
                KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_DECRYPT)
                    .setKeySize(2048)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setUserAuthenticationRequired(true)
                    .setUserAuthenticationParameters(30, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
                    .build(),
            )
        }.generateKeyPair()
    }

    override fun recipient(): PublicKey = checkNotNull(store.getCertificate(alias)).publicKey
    override fun decryptor(): Cipher = vaultDecryptor(store.getKey(alias, null) as PrivateKey)
    override fun forget() = store.deleteEntry(alias)
}

private val padding = OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA1, PSource.PSpecified.DEFAULT)

internal fun vaultDecryptor(key: PrivateKey): Cipher = Cipher.getInstance("RSA/ECB/OAEPPadding").apply {
    init(Cipher.DECRYPT_MODE, key, padding)
}

internal fun PublicKey.sealRecord(data: ByteArray): ByteArray {
    val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    val aes = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key) }
    val rsa = Cipher.getInstance("RSA/ECB/OAEPPadding").apply { init(Cipher.ENCRYPT_MODE, this@sealRecord, padding) }
    check(aes.iv.size == 12)
    return rsa.doFinal(key.encoded) + aes.iv + aes.doFinal(data)
}

internal fun Cipher.openRecord(bytes: ByteArray): ByteArray {
    // The first 256 bytes wrap one AES key under the 2048-bit recipient.
    require(bytes.size >= 256 + 12 + 16)
    val raw = doFinal(bytes, 0, 256)
    try {
        return Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.DECRYPT_MODE, SecretKeySpec(raw, "AES"), GCMParameterSpec(128, bytes, 256, 12))
            doFinal(bytes, 268, bytes.size - 268)
        }
    } finally {
        raw.fill(0)
    }
}
