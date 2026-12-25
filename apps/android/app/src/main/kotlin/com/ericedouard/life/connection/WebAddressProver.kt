package com.ericedouard.life.connection

import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.core.content.edit
import com.ericedouard.life.connector.LifeAPI
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** Produces a base64 DER X.509 certificate chain attesting [clientDataHash], or null if unavailable. */
fun interface KeystoreAttester {
    fun attest(clientDataHash: ByteArray): List<String>?
}

/**
 * Generates an ephemeral EC `secp256r1` key in `AndroidKeyStore` (hardware TEE or StrongBox; never forces StrongBox),
 * reads the attestation certificate chain, normalizes it, and always deletes the alias in `finally`.
 */
object AndroidKeystoreAttester : KeystoreAttester {
    private const val KEYSTORE = "AndroidKeyStore"
    private const val ALIAS = "web-address-attest"

    override fun attest(clientDataHash: ByteArray): List<String>? {
        val keyStore = runCatching { KeyStore.getInstance(KEYSTORE).apply { load(null) } }.getOrNull() ?: return null
        return try {
            runCatching { keyStore.deleteEntry(ALIAS) }
            val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE)
            val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setAttestationChallenge(clientDataHash)
                .build()
            generator.initialize(spec)
            generator.generateKeyPair()
            val chain = keyStore.getCertificateChain(ALIAS)?.filterIsInstance<X509Certificate>() ?: return null
            normalizeChain(chain)
        } catch (_: Exception) {
            null
        } finally {
            runCatching { keyStore.deleteEntry(ALIAS) }
        }
    }
}

/**
 * Validates and base64-encodes an attestation certificate chain.
 * Strips a trailing self-signed root when `certs.size > 2` so even PQC chains stay under the 16 KB request cap.
 */
internal fun normalizeChain(certs: List<X509Certificate>): List<String>? {
    if (certs.size < 2) return null
    val trimmed = if (certs.size > 2 && certs.last().subjectX500Principal == certs.last().issuerX500Principal) {
        certs.dropLast(1)
    } else {
        certs
    }
    val encoder = Base64.getEncoder()
    return runCatching { trimmed.map { encoder.encodeToString(it.encoded) } }.getOrNull()
}

/**
 * Silent, once-per-day-per-pairing web address proof driver (Order C4b / B57).
 * Mirrors `apps/ios/Life/Connector/LifeStore+WebAddress.swift`: checks `POST /web-address/proof`, guards against
 * concurrent runs, persists cooldown before invoking Keystore, and fences all writes on the starting pairing ID.
 */
class WebAddressProver(
    private val prefs: SharedPreferences,
    private val api: () -> LifeAPI?,
    private val pairingId: () -> String?,
    private val attester: KeystoreAttester = AndroidKeystoreAttester,
    private val clock: () -> Long = System::currentTimeMillis,
    private val proofCall: suspend LifeAPI.(WebAddressProof.Proof?) -> WebAddressProof.Answer = { webAddressProof(it) },
) {
    private val mutex = Mutex()
    private val inFlight = mutableSetOf<String>()

    suspend fun prove() {
        val captured = pairingId()?.takeIf { it.isNotBlank() } ?: return
        val acquired = mutex.withLock {
            if (prefs.getBoolean(DONE_KEY, false) || captured in inFlight) {
                false
            } else {
                inFlight += captured
                true
            }
        }
        if (!acquired) return
        try {
            val activeApi = api() ?: return
            when (val answer = activeApi.proofCall(null)) {
                WebAddressProof.Answer.Done -> markDoneIfSame(captured)
                is WebAddressProof.Answer.Prove -> {
                    val now = clock()
                    val lastTried = prefs.getLong(TRIED_AT_KEY, Long.MIN_VALUE)
                    if (lastTried != Long.MIN_VALUE && now - lastTried < COOLDOWN_MILLIS) return
                    val hash = answer.challenge.clientDataHash() ?: return
                    if (pairingId() != captured) return
                    // Persist cooldown before invoking Keystore so failed attestations also wait 24 hours.
                    prefs.edit { putLong(TRIED_AT_KEY, now) }
                    val chain = attester.attest(hash) ?: return
                    if (pairingId() != captured) return
                    val result = activeApi.proofCall(
                        WebAddressProof.Proof(challenge = answer.challenge.challenge, chain = chain),
                    )
                    if (result is WebAddressProof.Answer.Done) markDoneIfSame(captured)
                }
                WebAddressProof.Answer.Later -> Unit
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Silent: never blocks UI or surfaces attestation errors.
        } finally {
            withContext(NonCancellable) {
                mutex.withLock { inFlight -= captured }
            }
        }
    }

    private fun markDoneIfSame(captured: String) {
        if (pairingId() == captured) {
            prefs.edit { putBoolean(DONE_KEY, true) }
        }
    }

    companion object {
        const val PREFIX = "webAddress."
        internal const val DONE_KEY = "${PREFIX}done"
        internal const val TRIED_AT_KEY = "${PREFIX}triedAt"
        internal const val COOLDOWN_MILLIS = 86_400_000L
    }
}
