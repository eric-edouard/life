package com.ericedouard.life.maclink

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import computer.iroh.IrohAndroid
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Seals what the phone keeps; `open` throws `Unopenable` for bytes no key of this phone opens, anything else when the
 * phone cannot tell now. */
interface Seal {
    class Unopenable(cause: Throwable? = null) : Exception(cause)

    fun close(open: ByteArray): ByteArray
    fun open(sealed: ByteArray): ByteArray
}

/** An AES key that never leaves Android's Keystore; what it sealed opens on this phone alone. */
class KeystoreSeal(private val alias: String) : Seal {
    private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    override fun close(open: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(AES).apply { init(Cipher.ENCRYPT_MODE, key() ?: made()) }
        return cipher.iv + cipher.doFinal(open)
    }

    override fun open(sealed: ByteArray): ByteArray {
        val key = key() ?: throw Seal.Unopenable()
        if (sealed.size <= IV) throw Seal.Unopenable()
        return try {
            Cipher.getInstance(AES).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed, 0, IV)) }
                .doFinal(sealed, IV, sealed.size - IV)
        } catch (e: AEADBadTagException) {
            throw Seal.Unopenable(e)
        }
    }

    private fun key() = store.getKey(alias, null) as SecretKey?

    private fun made(): SecretKey = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
        init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build(),
        )
        generateKey()
    }

    private companion object {
        const val AES = "AES/GCM/NoPadding"
        const val IV = 12
    }
}

/** The 32 bytes this phone's Mac link key comes from: made once, kept sealed. One no key opens any more is made anew,
 * and the phone pairs again; one that cannot be read just now is null, never replaced. */
class MacLinkSecret(private val seal: Seal, private val kept: () -> String?, private val keep: (String) -> Boolean) {
    private var held: ByteArray? = null

    @Synchronized fun read(): ByteArray? = held ?: runCatching {
        val sealed = kept()?.let { runCatching { Base64.getDecoder().decode(it) }.getOrDefault(byteArrayOf()) }
        val stored = try {
            sealed?.let(seal::open)?.takeIf { it.size == SIZE }
        } catch (_: Seal.Unopenable) {
            null
        }
        stored ?: ByteArray(SIZE).also(SecureRandom()::nextBytes)
            .takeIf { keep(Base64.getEncoder().encodeToString(seal.close(it))) }
    }.getOrNull()?.also { held = it }

    private companion object {
        const val SIZE = 32
    }
}

/** The app's one Mac link: its secret in the app's private preferences, sealed, and a new endpoint on each new network. */
object AppMacLink {
    @Volatile private var shared: MacLink? = null

    fun of(context: Context): MacLink = shared ?: synchronized(this) { shared ?: make(context.applicationContext).also { shared = it } }

    private fun make(context: Context): MacLink {
        val prefs = context.getSharedPreferences("mac-link", Context.MODE_PRIVATE)
        val secret by lazy {
            MacLinkSecret(
                KeystoreSeal("mac-link"), { prefs.getString("secret", null) },
                { prefs.edit().putString("secret", it).commit() },
            )
        }
        val link = MacLink({ secret.read() }, { IrohAndroid.installAndroidContext(context) }, SystemClock::elapsedRealtime, { Log.i("MacLink", it) })
        context.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(
            object : ConnectivityManager.NetworkCallback() {
                private var last: Network? = null

                override fun onAvailable(network: Network) {
                    if (last != null && last != network) link.networkChanged()
                    last = network
                }
            },
        )
        return link
    }
}
