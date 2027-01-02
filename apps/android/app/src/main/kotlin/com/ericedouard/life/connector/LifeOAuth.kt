package com.ericedouard.life.connector

import com.ericedouard.life.maclink.LifePairing
import com.ericedouard.life.maclink.MacLinkAddress
import com.ericedouard.life.maclink.MacLink
import com.ericedouard.life.maclink.MacLinkKeyUnusable
import com.ericedouard.life.maclink.MacLinkNotPaired
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.FormBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Life's own sign-in (`oauth.ts`) from the phone, as the iPhone does it (`LifeConnector/OAuth.swift`): discovery,
 * registration, PKCE, and the approval by the pairing code. No browser: the code in the link is the approval. Redirects
 * are never followed; the address registered is never opened. Blocking calls: run them off the main thread.
 */
class LifeOAuth(
    /** The client of a pairing's Mac link (`MacLink.client`), or the direct one for none. */
    private val http: (MacLinkAddress?) -> OkHttpClient = directHttp,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** Registers this app, has the pairing code approve it and trades the approval for tokens: a new pairing, with its
     * own id. */
    fun pair(link: LifePairing): LifeCredentials = failingAsLifeError {
        val http = http(link.macLink)
        val found = discover(http, link.origin.trimEnd('/'))
        val clientId = register(http, found.registration)
        val verifier = newVerifier()
        val state = newVerifier()
        val approval = approve(http, found, clientId, link.code, challenge(verifier), state, link.phoneProof)
        val tokens = tokens(
            http, found.token,
            listOf(
                "grant_type" to "authorization_code", "code" to approval, "code_verifier" to verifier,
                "client_id" to clientId, "redirect_uri" to REDIRECT, "resource" to found.resource,
            ),
        )
        LifeCredentials(
            LifeEndpoint(link.origin.trimEnd('/'), clientId, found.token, found.resource, link.macLink), tokens,
            pairingId = UUID.randomUUID().toString(),
        )
    }

    /** New tokens for the refresh token held. Life refusing it (`invalid_grant`): `UnknownPhone`. */
    fun refresh(credentials: LifeCredentials): LifeTokens = failingAsLifeError {
        val endpoint = credentials.endpoint
        val http = http(endpoint.macLink)
        val form = listOf(
            "grant_type" to "refresh_token", "refresh_token" to credentials.tokens.refresh,
            "client_id" to endpoint.clientId, "resource" to endpoint.resource,
        )
        try {
            // A lost reply (no connection, a proxy's 502 while Life did rotate it) is asked once more: Life returns
            // the same successor until the phone uses it.
            try {
                tokens(http, endpoint.tokenEndpoint, form)
            } catch (refused: LifeError.Refused) {
                throw refused
            } catch (unknown: LifeError.UnknownPhone) {
                throw unknown
            } catch (_: LifeError) {
                tokens(http, endpoint.tokenEndpoint, form)
            }
        } catch (_: LifeError.Refused) {
            throw LifeError.UnknownPhone
        }
    }

    private class Found(val resource: String, val authorization: String, val token: String, val registration: String)

    @Serializable private class ResourceMetadata(
        val resource: String,
        @SerialName("authorization_servers") val authorizationServers: List<String>,
    )

    @Serializable private class ServerMetadata(
        @SerialName("authorization_endpoint") val authorization: String,
        @SerialName("token_endpoint") val token: String,
        @SerialName("registration_endpoint") val registration: String,
    )

    @Serializable private class Registered(@SerialName("client_id") val clientId: String)

    @Serializable private class Issued(
        @SerialName("access_token") val access: String,
        @SerialName("refresh_token") val refresh: String,
        @SerialName("expires_in") val expiresIn: Double,
    )

    @Serializable private class Refusal(val error: String)

    private fun discover(http: OkHttpClient, origin: String): Found {
        val well = "$origin/.well-known"
        val resource = first<ResourceMetadata>(
            http,
            listOf("$well/oauth-protected-resource/mcp", "$well/oauth-protected-resource"),
        )
        val issuer = resource.authorizationServers.firstOrNull()?.toHttpUrl()
            ?: throw LifeError.Failed("Life names no sign-in server.")
        // RFC 8414: the well-known path goes between the host and the issuer's own path.
        val root = "$well/oauth-authorization-server"
        val path = issuer.encodedPath.trimEnd('/')
        val server = first<ServerMetadata>(http, listOf(root + path, root).distinct())
        return Found(resource.resource, server.authorization, server.token, server.registration)
    }

    /** The first of `urls` that answers 200 with `T`. */
    private inline fun <reified T> first(http: OkHttpClient, urls: List<String>): T {
        var last: LifeError = LifeError.Failed("Life has no sign-in to pair with.")
        for (url in urls) {
            val request = Request.Builder().url(url).header("accept", "application/json").build()
            val (code, body) = exchange(http, request)
            if (code != 200) continue
            try {
                return json.decodeFromString<T>(body)
            } catch (_: IllegalArgumentException) {
                last = LifeError.Failed("Life's sign-in is not readable.")
            }
        }
        throw last
    }

    private fun register(http: OkHttpClient, url: String): String {
        val body = buildJsonObject {
            put("client_name", "Life for Android")
            put("redirect_uris", buildJsonArray { add(JsonPrimitive(REDIRECT)) })
        }.toString().toRequestBody("application/json".toMediaType())
        val (code, text) = exchange(http, Request.Builder().url(url).post(body).build())
        if (code != 201) throw LifeError.Failed("Life did not register this app ($code).")
        return runCatching { json.decodeFromString<Registered>(text).clientId }.getOrNull()
            ?: throw LifeError.Failed("Life did not register this app ($code).")
    }

    /** The pairing code approves the registration: Life answers a redirect with the authorization code, or the form
     * again (a 200) when the code is wrong or has expired. */
    private fun approve(http: OkHttpClient, found: Found, clientId: String, code: String, challenge: String, state: String, phoneProof: String?): String {
        val form = form(
            listOf(
                "client_id" to clientId, "code_challenge" to challenge, "code_challenge_method" to "S256",
                "redirect_uri" to REDIRECT, "resource" to found.resource, "response_type" to "code",
                "state" to state, "pairing" to code,
            ) + listOfNotNull(phoneProof?.let { "phoneProof" to it }),
        )
        val (status, header) = call(http, Request.Builder().url(found.authorization).post(form).build())
            .use { it.code to it.header("location") }
        if (status == 200) throw LifeError.WrongCode
        val location = header?.let { runCatching { it.toHttpUrl() }.getOrNull() }
        val approval = location?.queryParameter("code")
        if (status != 302 || location?.queryParameter("state") != state || approval == null) {
            throw LifeError.Failed("Life did not approve this app ($status).")
        }
        return approval
    }

    private fun tokens(http: OkHttpClient, url: String, form: List<Pair<String, String>>): LifeTokens {
        val (code, text) = exchange(http, Request.Builder().url(url).post(form(form)).build())
        val issued = if (code == 200) runCatching { json.decodeFromString<Issued>(text) }.getOrNull() else null
        if (issued == null) {
            // Only Life's own word that the grant is dead ends the pairing; a proxy's 400 or a 502 changes nothing.
            val refusal = runCatching { json.decodeFromString<Refusal>(text).error }.getOrNull()
            if (code == 400 && refusal == "invalid_grant") throw LifeError.Refused(refusal)
            throw LifeError.Failed("Life gave no tokens ($code).", code)
        }
        return LifeTokens(issued.access, issued.refresh, now() + (issued.expiresIn * 1000).toLong())
    }

    private fun call(http: OkHttpClient, request: Request) = try {
        http.newCall(request).execute()
    } catch (e: IOException) {
        throw LifeError.of(e)
    }

    /** The status and the whole body: a body cut off is `Unreachable`, as a connection that never opened. */
    private fun exchange(http: OkHttpClient, request: Request): Pair<Int, String> = call(http, request).use {
        try {
            it.code to it.body.string()
        } catch (e: IOException) {
            throw LifeError.of(e)
        }
    }

    companion object {
        private const val REDIRECT = "http://127.0.0.1/life-app"
        private val json = Json { ignoreUnknownKeys = true }
        private val random = SecureRandom()

        /** Redirects never followed: the approval's `code` is read from its location, not opened. */
        val defaultHttp: OkHttpClient = MacLink.defaultHttp

        /** Without a Mac link to go over: a pairing that has one is never sent to its loopback address directly. */
        val directHttp: (MacLinkAddress?) -> OkHttpClient = {
            check(it == null) { "This pairing goes over its Mac link" }
            defaultHttp
        }

        // PKCE (RFC 7636).
        fun newVerifier(): String = ByteArray(32).also(random::nextBytes).base64Url()

        fun challenge(verifier: String): String =
            MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()).base64Url()

        private fun ByteArray.base64Url() = Base64.getUrlEncoder().withoutPadding().encodeToString(this)

        private fun form(fields: List<Pair<String, String>>) =
            FormBody.Builder().apply { fields.forEach { (name, value) -> add(name, value) } }.build()
    }
}

/** Where Life is and which app the phone registered as. */
@Serializable data class LifeEndpoint(
    val origin: String,
    val clientId: String,
    val tokenEndpoint: String,
    /** The `resource` Life named (`<origin>/mcp`), sent again when a token is asked. */
    val resource: String,
    /** The Mac link its requests go over; null: directly. */
    val macLink: MacLinkAddress? = null,
)

/** The secret half. The refresh token is replaced each time it is used. */
@Serializable data class LifeTokens(val access: String, val refresh: String, val expiresAt: Long)

/** One pairing: its endpoint, its tokens, and its id, new on each pairing (a refresh keeps it). Every call, refresh and
 * clear is bound to the id it started with, so nothing of an earlier pairing reaches a newer one. */
@Serializable data class LifeCredentials(val endpoint: LifeEndpoint, val tokens: LifeTokens, val pairingId: String)

/** Runs `block`, turning a cut connection or an unreadable answer into `LifeError`: a normal failure never crashes. */
inline fun <T> failingAsLifeError(block: () -> T): T = try {
    block()
} catch (e: LifeError) {
    throw e
} catch (e: IOException) {
    throw LifeError.of(e)
} catch (e: IllegalArgumentException) {
    // Kotlin serialization's errors, a malformed URL, a JSON value of the wrong kind.
    throw LifeError.Failed("Life's answer is not readable.")
}

/** Why a call to Life did not give its answer (`MCPError.swift`). Nothing retries inside the client. */
sealed class LifeError(val reason: String) : Exception(reason) {
    /** A change went and its answer did not come back: it may have run. */
    val isLost get() = this is StreamDropped || this is TimedOut || this is Failed && hasGone && !needsUpdate

    data object Unreachable : LifeError("Your computer cannot be reached.")
    data object NotPaired : LifeError("This phone is not paired with Life.")
    /** The computer refused this phone's pairing (refused refresh, refused Mac link, or a second 401): nothing ran,
     * and the tokens held stay until Forget or pairing again. */
    data object UnknownPhone : LifeError("Your computer doesn’t know this phone right now.")
    /** The phone's own key fails (`MacLinkKeyUnusable`): nothing left this phone. */
    data object KeyUnusable : LifeError("This phone cannot use its key for your computer. Try again, or pair again.")
    data object WrongCode : LifeError("That pairing code did not match, or it expired.")
    /** Life answered `isError`: the text is why. `isInvalid`: what the phone sent does not fit, so the text is technical. */
    class Refused(why: String, val isInvalid: Boolean = false, val isAlreadyRemoved: Boolean = false) : LifeError(why)
    /** A 5xx (`status`), a JSON-RPC error, an answer that is not what was asked. `hasGone` false: the call itself never
     * left this phone, so nothing ran. `needsUpdate`: one side is proven too old for it and nothing ran; the words say which, Updates is the way on. */
    class Failed(why: String, val status: Int? = null, val hasGone: Boolean = true, val needsUpdate: Boolean = false) : LifeError(why) {
        /** What a proxy or a tunnel answers for a computer it cannot reach (the iPhone's `MacReach`). */
        val isGateways = status in setOf(502, 503, 504, 530)
        /** Voice routes refused before or at routing (`403` / `404`): older host without voice setup. */
        val refusesVoiceSetup = status == 403 || status == 404
    }
    /** The stream ended with no result: the call may or may not have run. */
    data object StreamDropped : LifeError("The connection dropped before Life answered.")
    /** A tap of his left, then no byte in time: it may have run, so nothing repeats it by itself. */
    data object TimedOut : LifeError("Life did not answer in time.")

    companion object {
        const val ALREADY_REMOVED = "Already removed from memory"

        fun of(error: IOException): LifeError {
            var cur: Throwable? = error
            while (cur != null) {
                when (cur) {
                    is LifeError -> return cur
                    is MacLinkNotPaired -> return UnknownPhone
                    is MacLinkKeyUnusable -> return KeyUnusable
                }
                cur = cur.cause
            }
            return Unreachable
        }
    }
}
