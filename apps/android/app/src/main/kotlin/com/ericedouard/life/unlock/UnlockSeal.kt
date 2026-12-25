package com.ericedouard.life.unlock

import java.math.BigInteger
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Seals the computer password to the one-use Curve25519 key the Mac sent in `POST /unlock/start`
 * (`UnlockSeal.swift`, RFC 9180 Base HPKE: `DHKEM(X25519, HKDF-SHA256)`, `HKDF-SHA256`, `ChaCha20Poly1305`,
 * info `"app.life.unlock.v1"`).
 *
 * Output is always 304 bytes (`enc` 32B + ChaCha20Poly1305 ciphertext 256B + tag 16B) so password length never leaks.
 */
object UnlockSeal {
    /** Always 304 bytes: 32-byte encapsulated ephemeral key + 256-byte padded plaintext + 16-byte tag. */
    const val SEALED_BYTES = 304
    const val LONGEST_PASSWORD = 255
    private const val PADDED_BYTES = 256
    private const val KEY_BYTES = 32
    private const val NONCE_BYTES = 12

    private val INFO = "app.life.unlock.v1".toByteArray(Charsets.UTF_8)
    private val HPKE_V1 = "HPKE-v1".toByteArray(Charsets.UTF_8)
    private val KEM_SUITE_ID = byteArrayOf('K'.code.toByte(), 'E'.code.toByte(), 'M'.code.toByte(), 0x00, 0x20)
    private val HPKE_SUITE_ID = byteArrayOf(
        'H'.code.toByte(), 'P'.code.toByte(), 'K'.code.toByte(), 'E'.code.toByte(),
        0x00, 0x20, // DHKEM(X25519, HKDF-SHA256)
        0x00, 0x01, // HKDF-SHA256
        0x00, 0x03, // ChaCha20Poly1305
    )
    private val ZERO_SALT = ByteArray(32)
    private val P: BigInteger = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19))
    private val A24: BigInteger = BigInteger.valueOf(121665)
    private val BASE_POINT: ByteArray = ByteArray(KEY_BYTES).also { it[0] = 9 }
    private val random = SecureRandom()

    class SealError(message: String) : IllegalArgumentException(message)

    /** Whether `password` fits the 255-byte UTF-8 unlock wire limit (non-empty). */
    fun fits(password: String): Boolean {
        val bytes = password.toByteArray(Charsets.UTF_8)
        val ok = bytes.isNotEmpty() && bytes.size <= LONGEST_PASSWORD
        bytes.fill(0)
        return ok
    }

    /** Seals `password` to the computer's raw 32-byte X25519 public key `recipientPublicKey`. */
    fun seal(password: String, recipientPublicKey: ByteArray): ByteArray {
        val ephemeral = ByteArray(KEY_BYTES).also(random::nextBytes)
        return try {
            sealWithEphemeral(password, recipientPublicKey, ephemeral)
        } finally {
            ephemeral.fill(0)
        }
    }

    /** Deterministic single-shot seal for RFC 9180 / cross-platform test vectors. */
    internal fun sealWithEphemeral(
        password: String,
        recipientPublicKey: ByteArray,
        ephemeralPrivateKey: ByteArray,
    ): ByteArray {
        if (recipientPublicKey.size != KEY_BYTES) throw SealError("Invalid recipient key")
        val utf8 = password.toByteArray(Charsets.UTF_8)
        if (utf8.isEmpty() || utf8.size > LONGEST_PASSWORD) {
            utf8.fill(0)
            throw SealError("Password out of range")
        }
        val plain = ByteArray(PADDED_BYTES)
        plain[0] = utf8.size.toByte()
        utf8.copyInto(plain, destinationOffset = 1)
        utf8.fill(0)

        var dh: ByteArray? = null
        var sharedSecret: ByteArray? = null
        var key: ByteArray? = null
        var nonce: ByteArray? = null
        return try {
            val enc = x25519(ephemeralPrivateKey, BASE_POINT)
            dh = x25519(ephemeralPrivateKey, recipientPublicKey)
            if (isAllZero(dh)) throw SealError("Invalid Curve25519 shared secret")
            sharedSecret = extractAndExpand(dh, enc + recipientPublicKey)
            val (aeadKey, baseNonce) = keySchedule(sharedSecret, INFO)
            key = aeadKey
            nonce = baseNonce
            val cipher = Cipher.getInstance("ChaCha20-Poly1305")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(aeadKey, "ChaCha20"), IvParameterSpec(baseNonce))
            val ciphertext = cipher.doFinal(plain)
            val sealed = enc + ciphertext
            check(sealed.size == SEALED_BYTES) { "Expected $SEALED_BYTES sealed bytes, got ${sealed.size}" }
            sealed
        } finally {
            plain.fill(0)
            dh?.fill(0)
            sharedSecret?.fill(0)
            key?.fill(0)
            nonce?.fill(0)
        }
    }

    /** Opens a 304-byte sealed unlock payload with `recipientPrivateKey` (used in tests to verify round-trips). */
    internal fun open(sealed: ByteArray, recipientPrivateKey: ByteArray): String {
        if (sealed.size != SEALED_BYTES || recipientPrivateKey.size != KEY_BYTES) throw SealError("Invalid sealed payload")
        val enc = sealed.copyOfRange(0, KEY_BYTES)
        val ciphertext = sealed.copyOfRange(KEY_BYTES, sealed.size)
        val pkR = x25519(recipientPrivateKey, BASE_POINT)
        val dh = x25519(recipientPrivateKey, enc)
        if (isAllZero(dh)) throw SealError("Invalid Curve25519 shared secret")
        val sharedSecret = extractAndExpand(dh, enc + pkR)
        val (aeadKey, baseNonce) = keySchedule(sharedSecret, INFO)
        val plain = try {
            val cipher = Cipher.getInstance("ChaCha20-Poly1305")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(aeadKey, "ChaCha20"), IvParameterSpec(baseNonce))
            cipher.doFinal(ciphertext)
        } catch (e: Exception) {
            throw SealError("Decryption failed: ${e.message}")
        } finally {
            dh.fill(0)
            sharedSecret.fill(0)
            aeadKey.fill(0)
            baseNonce.fill(0)
        }
        return try {
            if (plain.size != PADDED_BYTES) throw SealError("Bad padded length")
            val length = plain[0].toInt() and 0xFF
            if (length == 0 || length > LONGEST_PASSWORD) throw SealError("Bad password length")
            plain.copyOfRange(1, 1 + length).decodeToString()
        } finally {
            plain.fill(0)
        }
    }

    /** Derives the raw 32-byte X25519 public key for a 32-byte private key (for tests). */
    internal fun publicKey(privateKey: ByteArray): ByteArray = x25519(privateKey, BASE_POINT)

    /** Decodes base64 public key from `/unlock/start`, returning null if malformed or not 32 bytes. */
    internal fun decodePublicKey(base64: String?): ByteArray? =
        base64?.let { runCatching { Base64.getDecoder().decode(it) }.getOrNull() }?.takeIf { it.size == KEY_BYTES }

    private fun extractAndExpand(dh: ByteArray, kemContext: ByteArray): ByteArray {
        val eaePrk = labeledExtract(ByteArray(0), "eae_prk", dh, KEM_SUITE_ID)
        return try {
            labeledExpand(eaePrk, "shared_secret", kemContext, KEY_BYTES, KEM_SUITE_ID)
        } finally {
            eaePrk.fill(0)
        }
    }

    private fun keySchedule(sharedSecret: ByteArray, info: ByteArray): Pair<ByteArray, ByteArray> {
        val pskIdHash = labeledExtract(ByteArray(0), "psk_id_hash", ByteArray(0), HPKE_SUITE_ID)
        val infoHash = labeledExtract(ByteArray(0), "info_hash", info, HPKE_SUITE_ID)
        val context = byteArrayOf(0x00) + pskIdHash + infoHash
        val secret = labeledExtract(sharedSecret, "secret", ByteArray(0), HPKE_SUITE_ID)
        return try {
            val key = labeledExpand(secret, "key", context, KEY_BYTES, HPKE_SUITE_ID)
            val nonce = labeledExpand(secret, "base_nonce", context, NONCE_BYTES, HPKE_SUITE_ID)
            key to nonce
        } finally {
            secret.fill(0)
        }
    }

    private fun labeledExtract(salt: ByteArray, label: String, ikm: ByteArray, suiteId: ByteArray): ByteArray =
        hkdfExtract(salt, HPKE_V1 + suiteId + label.toByteArray(Charsets.UTF_8) + ikm)

    private fun labeledExpand(prk: ByteArray, label: String, info: ByteArray, length: Int, suiteId: ByteArray): ByteArray {
        val len = byteArrayOf(((length ushr 8) and 0xFF).toByte(), (length and 0xFF).toByte())
        return hkdfExpand(prk, len + HPKE_V1 + suiteId + label.toByteArray(Charsets.UTF_8) + info, length)
    }

    private fun hkdfExtract(salt: ByteArray, ikm: ByteArray): ByteArray =
        hmacSha256(if (salt.isEmpty()) ZERO_SALT else salt, ikm)

    private fun hkdfExpand(prk: ByteArray, info: ByteArray, length: Int): ByteArray {
        val out = ByteArray(length)
        var t = ByteArray(0)
        var offset = 0
        var counter = 1
        while (offset < length) {
            t = hmacSha256(prk, t + info + byteArrayOf(counter.toByte()))
            val take = minOf(t.size, length - offset)
            t.copyInto(out, destinationOffset = offset, startIndex = 0, endIndex = take)
            offset += take
            counter++
        }
        return out
    }

    private fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray =
        Mac.getInstance("HmacSHA256").run {
            init(SecretKeySpec(key, "HmacSHA256"))
            doFinal(data)
        }

    /** RFC 7748 X25519 Montgomery ladder over GF(2^255 - 19): deterministic across JVM and every Android API 33+ build. */
    internal fun x25519(scalar: ByteArray, uCoordinate: ByteArray): ByteArray {
        if (scalar.size != KEY_BYTES || uCoordinate.size != KEY_BYTES) throw SealError("X25519 expects 32-byte inputs")
        val clamped = scalar.copyOf()
        clamped[0] = (clamped[0].toInt() and 248).toByte()
        clamped[31] = ((clamped[31].toInt() and 127) or 64).toByte()
        val k = decodeLittleEndian(clamped)

        val maskedU = uCoordinate.copyOf()
        maskedU[31] = (maskedU[31].toInt() and 127).toByte()
        val x1 = decodeLittleEndian(maskedU).mod(P)

        var x2 = BigInteger.ONE
        var z2 = BigInteger.ZERO
        var x3 = x1
        var z3 = BigInteger.ONE
        var swap = 0

        for (t in 254 downTo 0) {
            val kt = if (k.testBit(t)) 1 else 0
            swap = swap xor kt
            if (swap != 0) {
                val tx = x2; x2 = x3; x3 = tx
                val tz = z2; z2 = z3; z3 = tz
            }
            swap = kt

            val a = x2.add(z2).mod(P)
            val aa = a.multiply(a).mod(P)
            val b = x2.subtract(z2).mod(P)
            val bb = b.multiply(b).mod(P)
            val e = aa.subtract(bb).mod(P)
            val c = x3.add(z3).mod(P)
            val d = x3.subtract(z3).mod(P)
            val da = d.multiply(a).mod(P)
            val cb = c.multiply(b).mod(P)

            val daPlusCb = da.add(cb).mod(P)
            x3 = daPlusCb.multiply(daPlusCb).mod(P)
            val daMinusCb = da.subtract(cb).mod(P)
            z3 = x1.multiply(daMinusCb.multiply(daMinusCb).mod(P)).mod(P)
            x2 = aa.multiply(bb).mod(P)
            z2 = e.multiply(aa.add(A24.multiply(e).mod(P)).mod(P)).mod(P)
        }
        if (swap != 0) {
            val tx = x2; x2 = x3; x3 = tx
            val tz = z2; z2 = z3; z3 = tz
        }
        val result = x2.multiply(z2.modPow(P.subtract(BigInteger.TWO), P)).mod(P)
        clamped.fill(0)
        return encodeLittleEndian(result)
    }

    private fun decodeLittleEndian(bytes: ByteArray): BigInteger = BigInteger(1, bytes.reversedArray())

    private fun encodeLittleEndian(value: BigInteger): ByteArray {
        val bigEndian = value.toByteArray()
        val out = ByteArray(KEY_BYTES)
        var outIndex = 0
        var inIndex = bigEndian.size - 1
        while (outIndex < KEY_BYTES && inIndex >= 0) {
            out[outIndex++] = bigEndian[inIndex--]
        }
        return out
    }

    private fun isAllZero(bytes: ByteArray): Boolean {
        var acc = 0
        for (b in bytes) acc = acc or (b.toInt() and 0xFF)
        return acc == 0
    }
}
