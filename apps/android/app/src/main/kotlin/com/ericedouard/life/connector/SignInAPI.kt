package com.ericedouard.life.connector

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** What the site showed after a step, and why, in Life's words with no secret in them (`SiteSignIn.Answer`). */
@Serializable
data class SiteSignInAnswer(val outcome: Outcome = Outcome.Unknown, val why: String = "") {
    @Serializable
    enum class Outcome { @SerialName("signedIn") SignedIn, @SerialName("codeNeeded") CodeNeeded, @SerialName("failed") Failed, @SerialName("unknown") Unknown }
}

/** His card's sign-in form, to his computer alone, which signs in on the card's site and keeps nothing. `account`: only
 * one he changed. `cardVersion`: of the card his form was opened on. */
suspend fun LifeAPI.signIn(ref: String, cardVersion: String, account: String?, password: String): SiteSignInAnswer =
    signInStep("/sign-in", buildJsonObject {
        put("ref", ref)
        put("cardVersion", cardVersion)
        account?.let { put("account", it) }
        put("password", password)
    })

/** The one-use code a sign-in waits on. */
suspend fun LifeAPI.enterSignInCode(ref: String, code: String): SiteSignInAnswer =
    signInStep("/sign-in/code", buildJsonObject { put("ref", ref); put("code", code) })

/** Sent once. A refusal comes back in Life's own words (`sign-in-routes.ts`). */
private suspend fun LifeAPI.signInStep(path: String, body: JsonObject): SiteSignInAnswer {
    val reply = exchange(path, body.toString(), SITE_SECONDS, isSecret = true)
    return when (reply.code) {
        200 -> runCatching { LifeAPI.json.decodeFromString<SiteSignInAnswer>(reply.text) }.getOrNull()
            ?: throw LifeError.Failed("Life's answer is not readable.")
        401 -> throw LifeError.Failed(MCPClient.NOT_SIGNED_IN, reply.code, hasGone = false)
        403 -> throw LifeError.Failed("To sign in from this phone, pair it again by scanning the code on your computer.", reply.code)
        400, 409, 413 -> throw LifeError.Failed(reply.text.ifBlank { "Life refused it." }, reply.code)
        else -> throw LifeError.Failed("Life answered ${reply.code}.", reply.code)
    }
}

/** His computer opens a clean browser and waits on the site. */
private const val SITE_SECONDS = 120L
