package com.ericedouard.life.unlock

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Pure-JVM tests for RFC 7748 X25519 + RFC 9180 Base HPKE (`DHKEM(X25519, HKDF-SHA256)`, `HKDF-SHA256`,
 * `ChaCha20Poly1305`, info `"app.life.unlock.v1"`, 304-byte wire format).
 */
class UnlockSealTest {
    @Test fun rfc7748X25519TestVectors() {
        // RFC 7748 §5.2 test vector 1
        val scalar1 = hex("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4")
        val u1 = hex("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c")
        val out1 = hex("c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552")
        assertArrayEquals(out1, UnlockSeal.x25519(scalar1, u1))

        // RFC 7748 §6.1 Diffie-Hellman test vector
        val alicePriv = hex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
        val alicePub = hex("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a")
        val bobPriv = hex("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb")
        val bobPub = hex("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f")
        val shared = hex("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742")

        assertArrayEquals(alicePub, UnlockSeal.publicKey(alicePriv))
        assertArrayEquals(bobPub, UnlockSeal.publicKey(bobPriv))
        assertArrayEquals(shared, UnlockSeal.x25519(alicePriv, bobPub))
        assertArrayEquals(shared, UnlockSeal.x25519(bobPriv, alicePub))
    }

    /**
     * Cross-implementation RFC 9180 HPKE vector (`DHKEM(X25519, HKDF-SHA256)`, `HKDF-SHA256`, `ChaCha20Poly1305`,
     * info `"app.life.unlock.v1"`): keys from RFC 9180 Appendix A.1.1, ciphertext verified against OpenSSL/cryptography.
     */
    @Test fun rfc9180CrossPlatformVectorMatchesByteForByte() {
        val skR = hex("4612c550263fc8ad58375df3f557aac531d26850903e55a9f23f21d8534e8ac8")
        val pkR = hex("3948cfe0ad1ddb695d780e59077195da6c56506b027329794ab02bca80815c4d")
        val skE = hex("52c4a758a802cd8b936eceea314432798d5baf2d7e9235dc084ab1b9cfa2f736")
        val expectedEnc = hex("37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431")
        val expectedCtHead = hex("dcd95b66db3c97ae1902cd13a1f36026")
        val expectedCtTail = hex("61ff817b1fd9e8af09b79037b6a9daf7")
        val expectedSha256 = "452590168ebe29574d7bbda0390c8f728307d891a0bf08cfbf481f5bdda3d946"

        assertArrayEquals(pkR, UnlockSeal.publicKey(skR))

        val sealed = UnlockSeal.sealWithEphemeral("made-up-password", pkR, skE)
        assertEquals(UnlockSeal.SEALED_BYTES, sealed.size)
        assertArrayEquals(expectedEnc, sealed.copyOfRange(0, 32))
        assertArrayEquals(expectedCtHead, sealed.copyOfRange(32, 48))
        assertArrayEquals(expectedCtTail, sealed.copyOfRange(sealed.size - 16, sealed.size))
        assertEquals(expectedSha256, sha256Hex(sealed))

        // Round-trip decryption recovers the exact password.
        assertEquals("made-up-password", UnlockSeal.open(sealed, skR))
    }

    @Test fun roundTripAcrossLengthsAndUnicodeAlwaysEmits304Bytes() {
        val skR = randomKey()
        val pkR = UnlockSeal.publicKey(skR)
        val cases = listOf(
            "x",
            "made-up-pass",
            "café-🔐-日本語",
            "a".repeat(UnlockSeal.LONGEST_PASSWORD),
        )
        for (pw in cases) {
            assertTrue("Expected fits($pw)", UnlockSeal.fits(pw))
            val sealed = UnlockSeal.seal(pw, pkR)
            assertEquals(UnlockSeal.SEALED_BYTES, sealed.size)
            assertEquals(pw, UnlockSeal.open(sealed, skR))
        }
        // Two seals of the same password use fresh ephemeral keys.
        val first = UnlockSeal.seal("same-pass", pkR)
        val second = UnlockSeal.seal("same-pass", pkR)
        assertFalse(first.contentEquals(second))
        assertEquals("same-pass", UnlockSeal.open(first, skR))
        assertEquals("same-pass", UnlockSeal.open(second, skR))
    }

    @Test fun rejectsBadInputsWrongKeyAndTamperedCiphertext() {
        val skR = randomKey()
        val pkR = UnlockSeal.publicKey(skR)
        val otherSk = randomKey()

        assertFalse(UnlockSeal.fits(""))
        assertFalse(UnlockSeal.fits("a".repeat(UnlockSeal.LONGEST_PASSWORD + 1)))
        assertFalse(UnlockSeal.fits("é".repeat(128))) // 256 UTF-8 bytes

        assertThrowsSeal { UnlockSeal.seal("", pkR) }
        assertThrowsSeal { UnlockSeal.seal("a".repeat(256), pkR) }
        assertThrowsSeal { UnlockSeal.seal("ok", ByteArray(31)) }
        assertThrowsSeal { UnlockSeal.seal("ok", ByteArray(32)) } // all-zero low-order point

        val sealed = UnlockSeal.seal("secret-word", pkR)
        assertThrowsSeal { UnlockSeal.open(sealed, otherSk) }
        assertThrowsSeal { UnlockSeal.open(sealed.copyOf(303), skR) }
        assertThrowsSeal { UnlockSeal.open(sealed + byteArrayOf(0), skR) }

        for (index in listOf(0, 31, 32, 150, 303)) {
            val tampered = sealed.copyOf().also { it[index] = (it[index].toInt() xor 0x01).toByte() }
            assertThrowsSeal { UnlockSeal.open(tampered, skR) }
        }
    }

    private fun randomKey(): ByteArray = ByteArray(32).also(SecureRandom()::nextBytes)

    private fun assertThrowsSeal(block: () -> Unit) {
        try {
            block()
            fail("Expected UnlockSeal.SealError")
        } catch (_: UnlockSeal.SealError) {
            // Expected.
        }
    }

    private fun hex(s: String): ByteArray = ByteArray(s.length / 2) { i ->
        s.substring(i * 2, i * 2 + 2).toInt(16).toByte()
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
