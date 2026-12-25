package com.ericedouard.life.sealedpage

import java.security.MessageDigest

/** SHA-256 verification and short cache-key digests for sealed visuals and private artifact previews. */
object SealedDigest {
    private val HEX_64 = Regex("^[0-9a-f]{64}$")

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    fun sha256Hex(text: String): String = sha256Hex(text.toByteArray(Charsets.UTF_8))

    /** 16-char lowercase hex prefix of SHA-256 over UTF-8 HTML (matches iOS `RichVisualDigest.of`). */
    fun shortDigest(html: String): String = sha256Hex(html).substring(0, 16)

    /** Constant-time equality for two 64-char SHA-256 hex digests; rejects blank or malformed values. */
    fun equalsHex(a: String?, b: String?): Boolean {
        val normA = a?.trim()?.lowercase() ?: return false
        val normB = b?.trim()?.lowercase() ?: return false
        if (!HEX_64.matches(normA) || !HEX_64.matches(normB)) return false
        return MessageDigest.isEqual(
            normA.toByteArray(Charsets.US_ASCII),
            normB.toByteArray(Charsets.US_ASCII),
        )
    }

    /** Constant-time SHA-256 hex check; rejects blank or malformed expected digests. */
    fun matches(bytes: ByteArray, expectedHex: String?): Boolean = equalsHex(sha256Hex(bytes), expectedHex)

    fun matches(text: String, expectedHex: String?): Boolean = matches(text.toByteArray(Charsets.UTF_8), expectedHex)

    /** Verifies a visual block's optional server-provided SHA-256 digest; a mismatch fails closed. */
    fun verifyVisual(html: String, expectedDigest: String?): Boolean =
        if (expectedDigest == null) true else matches(html, expectedDigest)
}
