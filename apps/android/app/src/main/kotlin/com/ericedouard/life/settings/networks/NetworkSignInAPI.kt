package com.ericedouard.life.settings.networks

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.failingAsLifeError

/** Longer than the computer holds a wait, or a network takes to answer. */
private const val NETWORK_SECONDS = 40L

/** Starts signing in to `network` from his phone (`reconnect_messaging_network`), by `flow` or the one Life prefers. */
suspend fun LifeAPI.startNetworkSignIn(network: String, flow: String?): SignInReply = signIn(network, flow, null, emptyMap())

/** One step answered, or its wait asked again. `answers`: what he typed. It leaves in this one call: never kept, logged or
 * sent again. */
suspend fun LifeAPI.answerNetworkSignIn(network: String, step: SignInStep, answers: Map<String, String>): SignInReply =
    signIn(network, null, step, answers)

private suspend fun LifeAPI.signIn(network: String, flow: String?, step: SignInStep?, answers: Map<String, String>): SignInReply {
    // Not a change that outlives its page: leaving cuts the call, as on the iPhone.
    val text = call(
        "reconnect_messaging_network",
        buildJsonObject {
            put("network", network)
            flow?.let { put("flow", it) }
            step?.let {
                put("loginId", it.loginId)
                put("stepId", it.stepId)
                put("type", it.type.wire)
            }
            if (answers.isNotEmpty()) putJsonObject("answers") { answers.forEach { (id, typed) -> put(id, typed) } }
        },
        // Adding a network's bridge takes minutes, with a word every few seconds.
        silenceSeconds = NETWORK_SECONDS, isSecret = true, onProgress = {},
    )
    return failingAsLifeError { LifeAPI.json.decodeFromString<WireReply>(text).read() }
}

@Serializable private data class WireReply(
    val status: String, val step: SignInStep? = null, val loginId: String? = null, val stepId: String? = null,
) {
    fun read(): SignInReply = when {
        status == "done" -> SignInReply.Done
        status == "step" && step != null -> SignInReply.Next(step)
        status == "waiting" && loginId != null && stepId != null -> SignInReply.StillWaiting
        else -> throw LifeError.Failed("Life’s sign-in answer can’t be read.")
    }
}
