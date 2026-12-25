package com.ericedouard.life.onboarding

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.failingAsLifeError
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The computer's AI and Google sign-ins this phone may finish (`GET /computer-sign-in`, `computer-sign-in-routes.ts`). */
@Serializable
data class ComputerSignInOffer(
    val accounts: List<Account> = emptyList(),
    val googleAddress: String? = null,
) {
    @Serializable
    data class Account(val id: String, val label: String)

    companion object {
        /** The computer steps that are only a sign-in: this phone does them itself. */
        val steps: Set<String> = setOf("agents", "google")
    }
}

/** What `POST /computer-sign-in/start` answered: the page to open here, or that only the computer can. */
@Serializable
data class ComputerSignInStart(
    val flow: String? = null,
    val url: String? = null,
    val atComputer: Boolean? = null,
)

/** Reads the sign-ins the computer can hand to this phone. Encrypted Mac link only. */
suspend fun LifeAPI.readComputerSignIn(): ComputerSignInOffer {
    val reply = exchange("/computer-sign-in", isSecret = true)
    if (reply.code !in 200..299) throw LifeError.Failed(reply.text.ifBlank { "Life answered ${reply.code}." }, reply.code)
    return failingAsLifeError { LifeAPI.json.decodeFromString(reply.text) }
}

/** Starts an AI account or Google sign-in on this phone. Encrypted Mac link only. */
suspend fun LifeAPI.startComputerSignIn(body: Map<String, String>): ComputerSignInStart {
    val payload = JsonObject(body.mapValues { (_, v) -> JsonPrimitive(v) }).toString()
    val reply = exchange("/computer-sign-in/start", body = payload, isSecret = true)
    if (reply.code !in 200..299) throw LifeError.Failed(reply.text.ifBlank { "Life answered ${reply.code}." }, reply.code)
    return failingAsLifeError { LifeAPI.json.decodeFromString(reply.text) }
}

/** Hands the browser's loopback callback URL back to the computer once. Never logged or included in errors. */
suspend fun LifeAPI.finishComputerSignIn(flow: String, callback: String) {
    val payload = buildJsonObject {
        put("flow", flow)
        put("callback", callback)
    }.toString()
    val reply = exchange("/computer-sign-in/finish", body = payload, isSecret = true)
    if (reply.code !in 200..299) throw LifeError.Failed("Sign-in wasn’t accepted. Try again.", reply.code)
}

/** Cancels an unfinished phone sign-in flow on the computer. */
suspend fun LifeAPI.cancelComputerSignIn(flow: String) {
    val payload = buildJsonObject { put("flow", flow) }.toString()
    exchange("/computer-sign-in/cancel", body = payload, isSecret = true)
}
