package com.ericedouard.life.settings

import com.ericedouard.life.settings.agents.AISelection
import com.ericedouard.life.settings.ai.AccountDefaults
import com.ericedouard.life.settings.ai.AiAccountAct
import kotlinx.serialization.json.JsonElement

/**
 * The one AI everything runs on (`OneAIPick.swift`), and what a tap on its account or real model sends.
 * Uses real model IDs and thinking efforts (never Fast/Normal/Deep presets).
 */
class OneAIPick(
    private val choices: List<Setting.Choice>,
    value: JsonElement,
    private val accountDefaults: JsonElement,
    running: String?,
) {
    private val selection = AISelection.of(value)
    private val held: Setting.AgentOption? = choices.firstOrNull { it.value == value }?.agent

    val instanceId: String? = selection?.instanceId ?: running

    private fun options(onId: String?, model: String?): List<Setting.Choice> {
        val mine = choices.filter { it.agent?.instanceId == onId }
        val chosen = model ?: mine.firstOrNull()?.agent?.modelId
        return mine.filter { it.agent?.modelId == chosen }
    }

    private fun option(effort: String, inOptions: List<Setting.Choice>): JsonElement? =
        inOptions.firstOrNull { it.agent?.effort?.equals(effort, ignoreCase = true) == true }?.value

    private fun pickValue(among: List<Setting.Choice>): JsonElement? =
        held?.effort?.let { option(it, among) }
            ?: option("medium", among)
            ?: among.firstOrNull()?.value

    /** Another real model of the same account, keeping the current thinking effort where available. */
    fun valueForModel(modelId: String): JsonElement? = pickValue(options(instanceId, modelId))

    /** Everything moved to `accountId`: user's own default for it, else its first model with matching effort. */
    fun valueForAccount(accountId: String): JsonElement {
        val own = AccountDefaults(accountDefaults).selection(accountId)
        val bare = AISelection.account(accountId)
        if (own != bare) return own
        return pickValue(options(accountId, null)) ?: bare
    }
}

/** Whether OpenRouter (`pi`) is already listed among the agent account choices. */
internal fun hasOpenRouterAccount(choices: List<Setting.Choice>): Boolean =
    choices.any { it.agent?.instanceId == AiAccountAct.OPEN_ROUTER }

/** Human summary for the `"Different AI for one thing"` row on the One AI screen. */
internal fun differentAiSummary(
    askLifeCustomWords: String?,
    customScopeCount: Int,
): String {
    val parts = listOfNotNull(
        askLifeCustomWords?.let { "Ask Life: $it" },
        when (customScopeCount) {
            0 -> null
            1 -> "1 project"
            else -> "$customScopeCount projects"
        },
    )
    return if (parts.isEmpty()) "None" else parts.joinToString(", ")
}

/** Counts scoped entries with an explicit AI selection in `agentService.scopes`. */
internal fun countCustomAgentScopes(scopesValue: JsonElement?): Int {
    val entries = scopesValue?.parts ?: return 0
    return entries.values.count { raw ->
        val obj = raw.parts
        obj["selection"] != null || obj["model"] != null || obj["instanceId"] != null
    }
}
