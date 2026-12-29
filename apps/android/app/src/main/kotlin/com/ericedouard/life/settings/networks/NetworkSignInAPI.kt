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

@Serializable
data class NetworkRemoveReply(
    val network: String,
    val label: String,
    val removed: Boolean,
    val logoutWarning: String? = null,
)

/** Removes a bridged messaging network (`remove_messaging_network`); archived messages stay. */
suspend fun LifeAPI.removeMessagingNetwork(network: String): NetworkRemoveReply {
    val text = call(
        "remove_messaging_network",
        buildJsonObject {
            put("network", network)
            put("confirmed", true)
        },
        silenceSeconds = 60L,
    )
    return failingAsLifeError { LifeAPI.json.decodeFromString<NetworkRemoveReply>(text) }
}

@Serializable
data class HistoryEstimate(
    val from: String,
    val hours: Double,
    val tokens: Long,
    val usd: Double? = null,
    val engine: String,
    val engineLabel: String,
    val isBilled: Boolean,
    val earliest: String? = null,
    val countingSources: List<String> = emptyList(),
    val readySources: Int = 0,
) {
    /** Formatted duration matching `ui-proposals.html` (never "0 hours" when tokens > 0). */
    fun durationDisplay(): Pair<String, String> {
        if (hours < 1.0) return "Takes under" to "1 hour"
        val rounded = kotlin.math.max(1, kotlin.math.round(hours).toInt())
        return "Takes about" to if (rounded == 1) "1 hour" else "$rounded hours"
    }

    /** Formatted cost matching `ui-proposals.html` (never "$0" or "$0.00" when tokens > 0). */
    fun costDisplay(): Triple<String, String, String> {
        val amount = usd
        if (!isBilled || amount == null) {
            return Triple("Costs", "No extra", "In your $engineLabel plan")
        }
        val figure = when {
            amount < 0.01 -> "< $0.01"
            amount >= 10.0 -> "$${kotlin.math.round(amount).toInt()}"
            else -> String.format(java.util.Locale.US, "$%.2f", amount)
        }
        return Triple("Costs about", figure, "On $engineLabel")
    }
}

/** Estimates time and AI cost for reading older history from `from` (`YYYY-MM-DD`). */
suspend fun LifeAPI.estimateHistory(from: String): HistoryEstimate {
    val text = call(
        "estimate_history",
        buildJsonObject { put("from", from) },
    )
    return failingAsLifeError { LifeAPI.json.decodeFromString<HistoryEstimate>(text) }
}
