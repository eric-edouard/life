package com.ericedouard.life.thread

import com.ericedouard.life.settings.OpenRouterRetention
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.OpenRouterRetention
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.OpenRouterRetention
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.agents.AISelection
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull

/**
 * Pure model/provider/thinking-effort selector state for the main thread top pill (Variant A).
 * Only exposes linked providers that have selectable models; hides the provider selector when only one is linked;
 * treats Pi (`pi`) as a first-class provider alongside Claude, Codex, Antigravity, etc.
 */
data class MainSessionPickerModel(
    val setting: Setting?,
    val providers: List<Provider>,
    val currentAccountId: String?,
    val currentModelId: String?,
    val currentEffortLabel: String?,
    val efforts: List<EffortChoice>,
    private val catalogChoices: List<Setting.Choice>,
) {
    data class Provider(
        val id: String,
        val label: String,
        val driver: String?,
    )

    data class ModelChoice(
        val id: String,
        val name: String,
        val isSelected: Boolean,
        /** True when this OpenRouter (`pi`) model may retain data and has not yet been accepted in Settings. */
        val requiresRetentionConsent: Boolean = false,
    )

    data class EffortChoice(
        val id: String,
        val label: String,
        val value: JsonElement,
        /** `(index + 1) / count` so the top effort for this model always fills the speedometer. */
        val fraction: Float,
        val isSelected: Boolean,
    )

    val showsProviderSelector: Boolean get() = providers.size > 1

    val canSwitchModel: Boolean
        get() {
            if (setting == null) return false
            if (providers.size > 1) return true
            val only = providers.firstOrNull() ?: return false
            return models(only.id).size > 1
        }

    val currentEffortFraction: Float? get() = efforts.firstOrNull { it.isSelected }?.fraction

    fun models(accountId: String): List<ModelChoice> {
        val seen = LinkedHashSet<String>()
        val result = ArrayList<ModelChoice>()
        for (choice in catalogChoices) {
            val agent = choice.agent ?: continue
            if (agent.instanceId != accountId) continue
            if (!seen.add(agent.modelId)) continue
            val needsConsent = agent.openRouterModel != null && agent.retention != OpenRouterRetention.Nothing && !agent.isAccepted
            result.add(
                ModelChoice(
                    id = agent.modelId,
                    name = agent.model,
                    isSelected = accountId == currentAccountId && agent.modelId == currentModelId,
                    requiresRetentionConsent = needsConsent,
                ),
            )
        }
        return result
    }

    /**
     * Returns the `askLifeAI` `JsonElement` value for switching to `(accountId, modelId)`, keeping the current
     * thinking effort label if supported by the new model, else preferring `"medium"`, else the first choice.
     * Returns `null` when the choice requires OpenRouter data-retention consent first.
     */
    fun settingValue(modelId: String, accountId: String): JsonElement? {
        val candidates = catalogChoices.filter {
            it.agent?.instanceId == accountId && it.agent.modelId == modelId
        }
        if (candidates.isEmpty()) return null
        val chosen = if (!currentEffortLabel.isNullOrBlank()) {
            candidates.firstOrNull { it.agent?.effort?.equals(currentEffortLabel, ignoreCase = true) == true }
        } else {
            null
        } ?: candidates.firstOrNull { it.agent?.effort?.equals("medium", ignoreCase = true) == true }
            ?: candidates.first()
        val agent = chosen.agent
        if (agent != null && agent.openRouterModel != null && agent.retention != OpenRouterRetention.Nothing && !agent.isAccepted) {
            return null
        }
        return chosen.value
    }

    companion object {
        fun of(status: MainSessionStatus?, settings: SettingsView?): MainSessionPickerModel {
            val askLife = settings?.setting(SettingsMap.ASK_LIFE_AI)
            val agentDefault = settings?.setting(SettingsMap.AGENT_AI)
            val validChoices = askLife?.choices.orEmpty().filter { it.value != JsonNull && it.agent != null }

            val overviewAccounts = settings?.aiOverview?.accounts.orEmpty()
            val seenProviders = LinkedHashSet<String>()
            val linked = ArrayList<Provider>()
            for (choice in validChoices) {
                val agent = choice.agent ?: continue
                if (!seenProviders.add(agent.instanceId)) continue
                val driver = overviewAccounts.firstOrNull { it.instanceId == agent.instanceId }?.driver
                    ?: if (agent.instanceId == "pi") "pi" else agent.instanceId
                linked.add(Provider(id = agent.instanceId, label = agent.account, driver = driver))
            }

            val exactAskLife = askLife?.takeIf { it.value != JsonNull }?.let { s ->
                validChoices.firstOrNull { it.value == s.value }
            }
            val defaultSelection = agentDefault?.let { AISelection.of(it.value) }
            val overviewAsk = settings?.aiOverview?.askLife

            val resolvedAccount = when {
                exactAskLife?.agent?.instanceId != null -> exactAskLife.agent.instanceId
                overviewAsk?.instanceId != null && linked.any { it.id == overviewAsk.instanceId } -> overviewAsk.instanceId
                defaultSelection?.instanceId != null && linked.any { it.id == defaultSelection.instanceId } -> defaultSelection.instanceId
                status?.provider != null -> linked.firstOrNull { it.driver == status.provider || it.id == status.provider }?.id ?: linked.firstOrNull()?.id
                else -> linked.firstOrNull()?.id
            }

            val accountChoices = validChoices.filter { it.agent?.instanceId == resolvedAccount }
            val liveModelName = status?.model?.trim()?.ifEmpty { null }
            val resolvedModel = when {
                exactAskLife?.agent?.modelId != null -> exactAskLife.agent.modelId
                liveModelName != null -> accountChoices.firstOrNull {
                    it.agent?.model?.equals(liveModelName, ignoreCase = true) == true ||
                        it.agent?.modelId?.equals(liveModelName, ignoreCase = true) == true
                }?.agent?.modelId ?: defaultSelection?.model?.takeIf { m -> accountChoices.any { it.agent?.modelId == m } } ?: accountChoices.firstOrNull()?.agent?.modelId
                defaultSelection?.model != null && accountChoices.any { it.agent?.modelId == defaultSelection.model } -> defaultSelection.model
                else -> accountChoices.firstOrNull()?.agent?.modelId
            }

            val liveEffort = status?.effort?.trim()?.ifEmpty { null }
            val resolvedEffort = exactAskLife?.agent?.effort?.trim()?.ifEmpty { null } ?: liveEffort

            val rawModelChoices = accountChoices.filter { it.agent?.modelId == resolvedModel }
            val explicitEfforts = rawModelChoices.filter {
                val e = it.agent?.effort?.trim()
                !e.isNullOrEmpty() && !e.equals("Default", ignoreCase = true)
            }
            val total = explicitEfforts.size
            val efforts = if (total > 0) {
                explicitEfforts.mapIndexed { idx, choice ->
                    val label = choice.agent?.effort.orEmpty()
                    val selected = when {
                        exactAskLife != null -> choice.value == exactAskLife.value
                        resolvedEffort != null -> label.equals(resolvedEffort, ignoreCase = true)
                        else -> false
                    }
                    EffortChoice(
                        id = "${choice.agent?.instanceId}:${choice.agent?.modelId}:$label",
                        label = label,
                        value = choice.value,
                        fraction = (idx + 1).toFloat() / total.toFloat(),
                        isSelected = selected,
                    )
                }
            } else {
                emptyList()
            }

            return MainSessionPickerModel(
                setting = askLife,
                providers = linked,
                currentAccountId = resolvedAccount,
                currentModelId = resolvedModel,
                currentEffortLabel = resolvedEffort,
                efforts = efforts,
                catalogChoices = validChoices,
            )
        }
    }
}
