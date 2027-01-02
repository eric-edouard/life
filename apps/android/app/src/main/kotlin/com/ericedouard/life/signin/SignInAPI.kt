package com.ericedouard.life.signin

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.phoneOnly
import com.ericedouard.life.connector.readable

/** What explicit one-attempt approval the sign-in pauses for. */
@Serializable
enum class ApprovalKind {
    @SerialName("redirect") Redirect,
    @SerialName("uncertainAccount") UncertainAccount,
    Unknown,
}

/** Pending one-attempt approval metadata returned with `Outcome.ApprovalNeeded`. */
@Serializable
data class SignInApproval(
    val kind: ApprovalKind = ApprovalKind.Unknown,
    val targetOrigin: String = "",
    val targetHost: String = "",
)

/** Non-secret 1Password binding metadata enabling an owner-confirmed OTP on the active code challenge. */
@Serializable
data class OnePasswordOtp(
    val vaultId: String,
    val itemId: String,
    val itemVersion: String,
    val challengeOrigin: String,
)

/** What the site showed after a sign-in or code step, and why, in Life's words with no secret in them (`SiteSignIn.Answer`). */
@Serializable
data class SiteSignInAnswer(
    val outcome: Outcome = Outcome.Unknown,
    val why: String = "",
    val approval: SignInApproval? = null,
    val onePasswordOtp: OnePasswordOtp? = null,
) {
    @Serializable
    enum class Outcome {
        @SerialName("signedIn") SignedIn,
        @SerialName("approvalNeeded") ApprovalNeeded,
        @SerialName("captchaNeeded") CaptchaNeeded,
        @SerialName("codeNeeded") CodeNeeded,
        @SerialName("failed") Failed,
        @SerialName("unknown") Unknown,
    }
}

/** His card's sign-in form, to his computer alone, which signs in on the card's site and keeps nothing. `account`: only
 * one he changed. `cardVersion`: of the card his form was opened on. */
suspend fun LifeAPI.signIn(
    ref: String,
    cardVersion: String,
    account: String?,
    password: String,
    staySignedIn: Boolean = false,
): SiteSignInAnswer =
    signInStep("/sign-in", buildJsonObject {
        put("ref", ref)
        put("cardVersion", cardVersion)
        account?.let { put("account", it) }
        put("password", password)
        if (staySignedIn) put("staySignedIn", true)
    })

/** The one-use code a sign-in waits on. */
suspend fun LifeAPI.enterSignInCode(ref: String, code: String): SiteSignInAnswer =
    signInStep("/sign-in/code", buildJsonObject { put("ref", ref); put("code", code) })

/** Owner-confirmed bound 1Password OTP on the active challenge only. */
suspend fun LifeAPI.enterOnePasswordCode(
    ref: String,
    cardVersion: String,
    otp: OnePasswordOtp,
): SiteSignInAnswer =
    signInStep("/sign-in/code/1password", buildJsonObject {
        put("ref", ref)
        put("cardVersion", cardVersion)
        put("vaultId", otp.vaultId)
        put("itemId", otp.itemId)
        put("itemVersion", otp.itemVersion)
        put("challengeOrigin", otp.challengeOrigin)
    })

/** One-attempt owner approval for a post-submit HTTPS GET redirect or uncertain account handoff. */
suspend fun LifeAPI.approveSignIn(
    ref: String,
    cardVersion: String,
    approval: SignInApproval,
): SiteSignInAnswer =
    signInStep("/sign-in/approve", buildJsonObject {
        put("ref", ref)
        put("cardVersion", cardVersion)
        put("approvalKind", when (approval.kind) {
            ApprovalKind.Redirect -> "redirect"
            ApprovalKind.UncertainAccount -> "uncertainAccount"
            ApprovalKind.Unknown -> "unknown"
        })
        put("targetOrigin", approval.targetOrigin)
    })

/** Sent once. A refusal comes back in Life's own words (`sign-in-routes.ts`). */
private suspend fun LifeAPI.signInStep(path: String, body: JsonObject): SiteSignInAnswer =
    readable(phoneOnly(path, body, SITE_SECONDS, isSecret = true))

/** One of his 1Password logins for the card's very site, by name alone: its password never comes to this phone. */
@Serializable
data class OnePasswordMatch(
    val source: String, val vaultId: String, val itemId: String, val itemVersion: String, val title: String, val username: String? = null,
) {
    val words: String get() = listOfNotNull("Sign in with 1Password", title, username?.trim()?.ifEmpty { null }).joinToString(" · ")
}

/** `error`: why 1Password on his computer gave none. `waiting`: an already-waiting code/CAPTCHA step from automatic sign-in. */
@Serializable data class OnePasswordMatches(
    val matches: List<OnePasswordMatch> = emptyList(),
    val error: String? = null,
    val waiting: SiteSignInAnswer? = null,
)

/** The logins he may tap on the open sign-in card `ref`; with `refresh`, as 1Password has them now. */
suspend fun LifeAPI.signInMatches(ref: String, refresh: Boolean): OnePasswordMatches =
    readable<OnePasswordMatches>(phoneOnly("/sign-in/matches", buildJsonObject { put("ref", ref); if (refresh) put("refresh", true) }, OP_SECONDS, isSecret = true))
        .let { found -> found.copy(matches = found.matches.filter { it.source == "1password" }) }

/** Signs in with the login he tapped: his computer reads it from 1Password itself. */
suspend fun LifeAPI.signInWithOnePassword(
    ref: String,
    cardVersion: String,
    match: OnePasswordMatch,
    staySignedIn: Boolean = false,
): SiteSignInAnswer =
    signInStep("/sign-in/1password", buildJsonObject {
        put("ref", ref)
        put("cardVersion", cardVersion)
        put("vaultId", match.vaultId)
        put("itemId", match.itemId)
        put("itemVersion", match.itemVersion)
        if (staySignedIn) put("staySignedIn", true)
    })

/** One explicitly opted-in retained browser session kept on his computer (`GET /sign-in/sessions`). */
@Serializable
data class RetainedSession(
    val id: String,
    val origin: String,
    val account: String,
    val state: String,
) {
    val siteLabel: String
        get() = siteOf(origin) ?: origin
}

@Serializable
data class RetainedSessionsAnswer(val sessions: List<RetainedSession> = emptyList())

/** Wire outcome of revoking a retained browser session (`POST /sign-in/sessions/revoke`). */
@Serializable
enum class RevokeSessionOutcome {
    @SerialName("revoked") Revoked,
    @SerialName("pending") Pending,
    Unknown,
}

@Serializable
data class RevokeSessionAnswer(val outcome: RevokeSessionOutcome = RevokeSessionOutcome.Unknown)

suspend fun LifeAPI.readRetainedSessions(): List<RetainedSession> =
    readable<RetainedSessionsAnswer>(phoneOnly("/sign-in/sessions", null, OP_SECONDS)).sessions

suspend fun LifeAPI.revokeRetainedSession(id: String): RevokeSessionOutcome =
    readable<RevokeSessionAnswer>(phoneOnly("/sign-in/sessions/revoke", buildJsonObject { put("id", id) }, OP_SECONDS)).outcome

/** 1Password on his computer: its command-line tool, and the one vault he granted. */
@Serializable
data class OnePassword(
    val connected: Boolean, val opFound: Boolean, val opSupported: Boolean, val opVersion: String? = null, val vaultName: String? = null,
    /** "Sign in without asking"; false from a computer that doesn't say. */
    val autoSignIn: Boolean = false,
) {
    val line: String
        get() = if (connected && (!opFound || !opSupported)) "Needs attention" else if (connected) listOfNotNull("Connected", vaultName, opVersion?.let { "op $it" }).joinToString(", ") else "Not connected"
}

suspend fun LifeAPI.readOnePassword(): OnePassword = readable(phoneOnly("/vault/1password", null, OP_SECONDS))

/** `token`: a service account's, sent once; his computer keeps it, this phone never does. */
suspend fun LifeAPI.connectOnePassword(token: String): OnePassword =
    readable(phoneOnly("/vault/1password/connect", buildJsonObject { put("token", token) }, OP_SECONDS, isSecret = true))

suspend fun LifeAPI.disconnectOnePassword(): OnePassword = readable(phoneOnly("/vault/1password/disconnect", JsonObject(emptyMap()), OP_SECONDS))

suspend fun LifeAPI.setOnePasswordAutoSignIn(enabled: Boolean): OnePassword =
    readable(phoneOnly("/vault/1password/auto-sign-in", buildJsonObject { put("enabled", enabled) }, OP_SECONDS))

/** His computer opens a clean browser and waits on the site. */
private const val SITE_SECONDS = 120L
/** It asks 1Password's own servers. */
private const val OP_SECONDS = 30L
