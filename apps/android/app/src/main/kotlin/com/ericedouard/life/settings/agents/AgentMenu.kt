package com.ericedouard.life.settings.agents

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.parts
import com.ericedouard.life.settings.text
import com.ericedouard.life.settings.whole
import com.ericedouard.life.settings.with

/** What an AI setting picks: an account, and its model when he chose one. No model: the account's own. */
class AISelection private constructor(val instanceId: String, val model: String?, private val whole: JsonElement) {
    /** "Claude, Opus, high effort", the parts he chose alone; without its account, "Opus, high effort". */
    fun words(choices: List<Setting.Choice>, withAccount: Boolean = true): String {
        val mine = choices.mapNotNull { it.agent }.filter { it.instanceId == instanceId }
        val exact = choices.firstOrNull { it.agent != null && of(it.value)?.whole == whole }?.agent
        val name = model?.let { id -> mine.firstOrNull { it.modelId == id }?.modelName ?: id }
        return listOfNotNull(
            (mine.firstOrNull()?.account ?: instanceId).takeIf { withAccount }, name,
            exact?.effort?.let { "${it.lowercase()} effort" },
        ).joinToString(", ").ifEmpty { "Default model" }
    }

    companion object {
        /** `agentService.defaultSelection`'s value, or `roleSelections`', which holds Ask Life's under `main`. */
        fun of(value: JsonElement): AISelection? {
            val parts = value.parts
            parts["main"]?.let { return of(it) }
            return parts["instanceId"]?.text?.let { AISelection(it, parts["model"]?.text, value) }
        }

        /** An account's own default model and effort. */
        fun account(id: String): JsonElement = JsonObject(mapOf("instanceId" to JsonPrimitive(id)))

        /** `selection` as Ask Life's own; null follows the agents'. */
        fun forAskLife(selection: JsonElement): JsonElement =
            if (selection !is JsonObject || "main" in selection) selection else JsonObject(mapOf("main" to selection))
    }
}

/** Provider, then model, then effort, as he picks them: a draft, written whole from Life's own choices on Save. */
data class AgentMenu(
    private val choices: List<Setting.Choice>,
    val account: String? = null,
    val model: String? = null,
    /** The choice the draft adds up to; null while it is not complete. */
    val selected: JsonElement? = null,
) {
    /** One choice per account, the inherited one (no agent) first when Life offers it. */
    val accounts: List<Setting.Choice>
        get() = choices.filter { it.agent != null || it.value == JsonNull }.distinctBy { it.agent?.instanceId }

    val models: List<Setting.AgentOption>
        get() = choices.mapNotNull { it.agent }.filter { it.instanceId == account }.distinctBy { it.modelId }

    val efforts: List<Setting.Choice>
        get() = if (account == null || model == null) emptyList()
        else choices.filter { it.agent?.instanceId == account && it.agent?.modelId == model }

    fun chooseAccount(id: String?): AgentMenu {
        val inherited = JsonNull.takeIf { id == null && choices.any { it.value == JsonNull } }
        val next = copy(account = id, model = null, selected = inherited)
        return next.models.singleOrNull()?.let { next.chooseModel(it.modelId) } ?: next
    }

    /** The account's own default model, even when it has one model alone. */
    fun chooseDefaultModel(account: String) = copy(account = account, model = null, selected = null)

    fun chooseModel(id: String): AgentMenu =
        copy(model = id).let { it.copy(selected = it.efforts.singleOrNull()?.value) }

    fun chooseEffort(value: JsonElement) = copy(selected = efforts.firstOrNull { it.value == value }?.value)

    /** What Save writes: Life's own choice when the draft is one, else the account, with the model when he picked one. */
    val draft: JsonElement?
        get() = selected ?: account?.let { AISelection.account(it).with("model", model?.let(::JsonPrimitive)) }

    companion object {
        /** Opened on what is stored, a model or an effort he never chose left open. */
        fun of(choices: List<Setting.Choice>, stored: JsonElement): AgentMenu {
            choices.firstOrNull { it.value == stored }
                ?.let { return AgentMenu(choices, it.agent?.instanceId, it.agent?.modelId, it.value) }
            val held = AISelection.of(stored) ?: return AgentMenu(choices)
            val menu = AgentMenu(choices).chooseDefaultModel(held.instanceId)
            return held.model?.let(menu::chooseModel) ?: menu
        }
    }
}
