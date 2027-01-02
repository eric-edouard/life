package com.ericedouard.life.settings.ai

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError

/** What an act on an AI account came to. Anything but `done` may have happened: `note` says so, never that it failed. */
@Serializable data class AiAccountChanged(val result: String, val note: String? = null) {
    val isDone get() = result == "done"
}

/** Longer than the computer's own wait for the provider. */
private const val PROVIDER_SECONDS = 160L

/** One act on one AI account, after his yes to "Are you sure?" (`change_ai_account`). Sent once: nothing here repeats it. */
suspend fun LifeAPI.changeAiAccount(instanceId: String, act: AiAccountAct): AiAccountChanged {
    val text = try {
        call(
            "change_ai_account",
            buildJsonObject {
                put("act", act.wire)
                put("instanceId", instanceId)
                put("confirmed", true)
                if (act is AiAccountAct.UseSavedReset) {
                    put("savedCount", act.savedCount)
                    act.creditId?.let { put("creditId", it) }
                }
            },
            isChange = true, silenceSeconds = PROVIDER_SECONDS,
        )
    } catch (e: LifeError.Failed) {
        // An older Life has no such tool (the MCP SDK's words): nothing was asked.
        if (e.reason != "Tool change_ai_account not found") throw e
        throw LifeError.Failed("Update Life on your computer to do this from here.", needsUpdate = true)
    }
    // It ran, whatever its answer reads like: never an error from here on.
    return runCatching { LifeAPI.json.decodeFromString<AiAccountChanged>(text) }.getOrElse { AiAccountChanged("unsure") }
}
