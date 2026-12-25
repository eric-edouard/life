package com.ericedouard.life.connection

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.pairing.PairingStore
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import java.security.Principal
import java.security.PublicKey
import java.util.Base64
import java.util.Date
import javax.security.auth.x500.X500Principal
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests for Order C4b (`WebAddressProof`, `WebAddressProver`, `normalizeChain`, and pairing cleanup). */
class WebAddressProofTest {
    private val sampleChallenge = Base64.getEncoder().encodeToString(byteArrayOf(1, 2, 3, 4))
    private val sampleChallengeObj = WebAddressProof.Challenge(
        challenge = sampleChallenge,
        macId = "mac-123",
        accountUri = "https://acme.invalid/acct/1",
    )

    @Test fun clientDataHashMatchesSha256VectorAndRejectsInvalidBase64() {
        val expected = MessageDigest.getInstance("SHA-256").digest(
            byteArrayOf(1, 2, 3, 4) +
                "mac-123".toByteArray(Charsets.UTF_8) +
                "https://acme.invalid/acct/1".toByteArray(Charsets.UTF_8),
        )
        assertArrayEquals(expected, sampleChallengeObj.clientDataHash())
        assertNull(WebAddressProof.Challenge("", "mac", "uri").clientDataHash())
        assertNull(WebAddressProof.Challenge("not-valid-base64!!!", "mac", "uri").clientDataHash())
    }

    @Test fun parsesWireAnswersAndEncodesAndroidProofShape() {
        assertEquals(WebAddressProof.Answer.Done, WebAddressProof.parseAnswer("""{"done":"home.invalid"}"""))
        assertEquals(
            WebAddressProof.Answer.Prove(sampleChallengeObj),
            WebAddressProof.parseAnswer(
                """{"challenge":"$sampleChallenge","macId":"mac-123","accountUri":"https://acme.invalid/acct/1"}""",
            ),
        )
        assertEquals(WebAddressProof.Answer.Later, WebAddressProof.parseAnswer("""{"waiting":true}"""))
        assertEquals(WebAddressProof.Answer.Later, WebAddressProof.parseAnswer("not json"))

        val encoded = WebAddressProof.json.encodeToString(
            WebAddressProof.Proof(challenge = sampleChallenge, chain = listOf("leaf", "inter")),
        )
        assertTrue(encoded.contains(""""kind":"android""""))
        assertTrue(encoded.contains(""""challenge":"$sampleChallenge""""))
        assertTrue(encoded.contains(""""chain":["leaf","inter"]"""))
    }

    @Test fun cooldownIsPersistedBeforeAttesterAndBlocksRetryFor24Hours() = FakeLife().use { life ->
        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        val prefs = FakePreferences()
        var now = 10_000_000L
        var attestCalls = 0
        var proofCalls = 0

        val prover = WebAddressProver(
            prefs = prefs,
            api = { LifeAPI(client, store.held!!.pairingId) },
            pairingId = { store.held?.pairingId },
            attester = {
                attestCalls++
                // Cooldown must already be written before attest() runs.
                assertEquals(now, prefs.getLong(WebAddressProver.TRIED_AT_KEY, -1L))
                null
            },
            clock = { now },
            proofCall = { proof ->
                proofCalls++
                if (proof == null) WebAddressProof.Answer.Prove(sampleChallengeObj) else WebAddressProof.Answer.Done
            },
        )
        runBlocking {
            prover.prove()
            assertEquals(1, attestCalls)
            assertEquals(1, proofCalls)
            assertFalse(prefs.getBoolean(WebAddressProver.DONE_KEY, false))

            // Within 24h cooldown, attester is not called again.
            now += WebAddressProver.COOLDOWN_MILLIS - 1L
            prover.prove()
            assertEquals(1, attestCalls)

            // At 24h, attester may retry.
            now += 1L
            prover.prove()
            assertEquals(2, attestCalls)
        }
    }

    @Test fun concurrentProveCallsDeduplicateInFlight() = FakeLife().use { life ->
        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        val prefs = FakePreferences()
        val started = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<Unit>()
        var calls = 0

        val prover = WebAddressProver(
            prefs = prefs,
            api = { LifeAPI(client, store.held!!.pairingId) },
            pairingId = { store.held?.pairingId },
            clock = { 10_000L },
            proofCall = {
                calls++
                started.complete(Unit)
                gate.await()
                WebAddressProof.Answer.Later
            },
        )
        runBlocking {
            val first = async { prover.prove() }
            started.await()
            val second = async { prover.prove() }
            gate.complete(Unit)
            first.await()
            second.await()
            assertEquals(1, calls)
            assertFalse(prefs.getBoolean(WebAddressProver.DONE_KEY, false))
        }
    }

    @Test fun rePairMidFlightNeverWritesDoneOrTriedAtToNewPairing() = FakeLife().use { life ->
        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        val prefs = FakePreferences()
        var currentPairing = "pairing-old"
        var attestCalls = 0

        val doneProver = WebAddressProver(
            prefs = prefs,
            api = { LifeAPI(client, store.held!!.pairingId) },
            pairingId = { currentPairing },
            attester = {
                attestCalls++
                listOf("leaf", "inter")
            },
            clock = { 50_000L },
            proofCall = {
                currentPairing = "pairing-new"
                WebAddressProof.Answer.Done
            },
        )
        val proveProver = WebAddressProver(
            prefs = prefs,
            api = { LifeAPI(client, store.held!!.pairingId) },
            pairingId = { currentPairing },
            attester = {
                attestCalls++
                listOf("leaf", "inter")
            },
            clock = { 50_000L },
            proofCall = {
                currentPairing = "pairing-newest"
                WebAddressProof.Answer.Prove(sampleChallengeObj)
            },
        )
        runBlocking {
            doneProver.prove()
            assertEquals(0, attestCalls)
            assertFalse(prefs.getBoolean(WebAddressProver.DONE_KEY, false))
            assertEquals(-1L, prefs.getLong(WebAddressProver.TRIED_AT_KEY, -1L))

            proveProver.prove()
            assertEquals(0, attestCalls)
            assertFalse(prefs.getBoolean(WebAddressProver.DONE_KEY, false))
            assertEquals(-1L, prefs.getLong(WebAddressProver.TRIED_AT_KEY, -1L))
        }
    }

    @Test fun normalizeChainStripsTrailingSelfSignedRootOnlyAboveTwo() {
        val leaf = fakeCert("CN=leaf", "CN=inter", byteArrayOf(10))
        val inter = fakeCert("CN=inter", "CN=root", byteArrayOf(20))
        val root = fakeCert("CN=root", "CN=root", byteArrayOf(30))
        val nonSelfSignedTail = fakeCert("CN=tail", "CN=other", byteArrayOf(40))

        assertNull(normalizeChain(emptyList()))
        assertNull(normalizeChain(listOf(leaf)))
        val enc = Base64.getEncoder()
        assertEquals(
            listOf(enc.encodeToString(leaf.encoded), enc.encodeToString(inter.encoded)),
            normalizeChain(listOf(leaf, inter)),
        )
        assertEquals(
            listOf(enc.encodeToString(leaf.encoded), enc.encodeToString(inter.encoded)),
            normalizeChain(listOf(leaf, inter, root)),
        )
        assertEquals(
            listOf(
                enc.encodeToString(leaf.encoded),
                enc.encodeToString(inter.encoded),
                enc.encodeToString(nonSelfSignedTail.encoded),
            ),
            normalizeChain(listOf(leaf, inter, nonSelfSignedTail)),
        )
    }

    @Test fun pairingStoreClearsWebAddressPrefixOnReset() {
        assertTrue(WebAddressProver.PREFIX in PairingStore.OF_PAIRING)
    }

    private fun fakeCert(subject: String, issuer: String, der: ByteArray): X509Certificate {
        val subjectDn = X500Principal(subject)
        val issuerDn = X500Principal(issuer)
        return object : X509Certificate() {
            override fun getEncoded(): ByteArray = der
            override fun getSubjectX500Principal(): X500Principal = subjectDn
            override fun getIssuerX500Principal(): X500Principal = issuerDn
            override fun checkValidity() = Unit
            override fun checkValidity(date: Date?) = Unit
            override fun getVersion(): Int = 3
            override fun getSerialNumber(): BigInteger = BigInteger.ONE
            override fun getIssuerDN(): Principal = issuerDn
            override fun getSubjectDN(): Principal = subjectDn
            override fun getNotBefore(): Date = Date(0)
            override fun getNotAfter(): Date = Date(1)
            override fun getTBSCertificate(): ByteArray = der
            override fun getSignature(): ByteArray = der
            override fun getSigAlgName(): String = "SHA256withECDSA"
            override fun getSigAlgOID(): String = "1.2.840.10045.4.3.2"
            override fun getSigAlgParams(): ByteArray? = null
            override fun getIssuerUniqueID(): BooleanArray? = null
            override fun getSubjectUniqueID(): BooleanArray? = null
            override fun getKeyUsage(): BooleanArray? = null
            override fun getBasicConstraints(): Int = -1
            override fun verify(key: PublicKey?) = Unit
            override fun verify(key: PublicKey?, sigProvider: String?) = Unit
            override fun toString(): String = subject
            override fun getPublicKey(): PublicKey =
                KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair().public
            override fun hasUnsupportedCriticalExtension(): Boolean = false
            override fun getCriticalExtensionOIDs(): MutableSet<String>? = null
            override fun getNonCriticalExtensionOIDs(): MutableSet<String>? = null
            override fun getExtensionValue(oid: String?): ByteArray? = null
        }
    }
}
