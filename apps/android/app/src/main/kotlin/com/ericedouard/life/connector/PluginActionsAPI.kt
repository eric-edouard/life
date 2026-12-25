package com.ericedouard.life.connector

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Serializable
data class PluginActionProposalResponse(
    val id: String,
    val ok: Boolean,
    val title: String? = null,
)

/**
 * Proposes a 1-tap plugin annotation action as an owner approval card (`POST /plugins/propose-action`).
 * Never executes directly without owner card approval.
 */
suspend fun LifeAPI.proposePluginAction(
    pluginId: String,
    action: String,
    params: JsonObject? = null,
): PluginActionProposalResponse {
    val body = buildJsonObject {
        put("pluginId", pluginId)
        put("action", action)
        if (params != null) put("params", params)
    }.toString()
    val reply = exchange("/plugins/propose-action", body = body)
    if (reply.code !in 200..299) {
        val reason = reply.text.trim().ifEmpty { "Could not propose action (${reply.code})" }
        throw LifeError.Refused(reason)
    }
    return failingAsLifeError {
        LifeAPI.json.decodeFromString<PluginActionProposalResponse>(reply.text)
    }
}
