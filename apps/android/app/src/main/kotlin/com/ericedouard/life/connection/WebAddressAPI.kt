package com.ericedouard.life.connection

import com.ericedouard.life.connector.LifeAPI
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

/**
 * Android hardware-backed key attestation contract for `POST /web-address/proof` (Order C4b / B57).
 * Mirrors `apps/ios/Kit/Sources/LifeTransport/WebAddressProof.swift`.
 */
object WebAddressProof {
    const val PATH = "/web-address/proof"
    internal const val MAX_RESPONSE_BYTES = 32_768
    internal val JSON_MEDIA_TYPE = "application/json".toMediaType()
    internal val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    /** What the host asks the phone to attest: relay challenge, host id, and ACME account URI. */
    @Serializable
    data class Challenge(
        val challenge: String,
        val macId: String,
        val accountUri: String,
    ) {
        /** `SHA-256(base64Decode(challenge) || macId || accountUri)` as UTF-8, or null on blank/invalid base64. */
        fun clientDataHash(): ByteArray? {
            if (challenge.isBlank()) return null
            val bytes = try {
                Base64.getDecoder().decode(challenge)
            } catch (_: IllegalArgumentException) {
                return null
            }
            val digest = MessageDigest.getInstance("SHA-256")
            digest.update(bytes)
            digest.update(macId.toByteArray(Charsets.UTF_8))
            digest.update(accountUri.toByteArray(Charsets.UTF_8))
            return digest.digest()
        }
    }

    /** Android Key Attestation proof payload sent back to `POST /web-address/proof`. */
    @Serializable
    data class Proof(
        val kind: String = "android",
        val challenge: String,
        val chain: List<String>,
    )

    sealed interface Answer {
        data object Done : Answer
        data class Prove(val challenge: Challenge) : Answer
        data object Later : Answer
    }

    /** Parses the host's JSON answer; anything unexpected returns [Answer.Later]. */
    fun parseAnswer(text: String): Answer {
        val obj = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return Answer.Later
        val done = (obj["done"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        if (done != null) return Answer.Done
        val challenge = (obj["challenge"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        val macId = (obj["macId"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        val accountUri = (obj["accountUri"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        return if (challenge != null && macId != null && accountUri != null) {
            Answer.Prove(Challenge(challenge = challenge, macId = macId, accountUri = accountUri))
        } else {
            Answer.Later
        }
    }

    internal fun readBounded(response: Response, limit: Int = MAX_RESPONSE_BYTES): String? {
        val stream = response.body.byteStream()
        val out = ByteArrayOutputStream()
        val buf = ByteArray(4_096)
        var total = 0
        while (true) {
            val read = stream.read(buf)
            if (read <= 0) break
            total += read
            if (total > limit) return null
            out.write(buf, 0, read)
        }
        return out.toString(Charsets.UTF_8.name())
    }
}

/**
 * Posts an empty body to ask whether to prove, or a [WebAddressProof.Proof] to complete attestation.
 * Uses `MCPClient`'s lambda `exchange` overload (`POST`, 60 s idle timeout, single 401 retry).
 */
suspend fun LifeAPI.webAddressProof(proof: WebAddressProof.Proof?): WebAddressProof.Answer = try {
    val body = proof?.let { WebAddressProof.json.encodeToString(it) } ?: ""
    exchange(
        path = WebAddressProof.PATH,
        ask = { post(body.toRequestBody(WebAddressProof.JSON_MEDIA_TYPE)) },
        read = { response ->
            if (!response.isSuccessful) {
                WebAddressProof.Answer.Later
            } else {
                WebAddressProof.readBounded(response)?.let(WebAddressProof::parseAnswer) ?: WebAddressProof.Answer.Later
            }
        },
    )
} catch (e: CancellationException) {
    throw e
} catch (_: Exception) {
    WebAddressProof.Answer.Later
}
