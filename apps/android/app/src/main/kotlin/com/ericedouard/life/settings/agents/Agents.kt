package com.ericedouard.life.settings.agents

import com.ericedouard.life.answers.WireInstant
import java.time.Instant
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.text

/** Life's answer to `read_registered_agents`: who works for him, and what each can run on. */
@Serializable data class RegisteredAgents(
    val version: String? = null,
    val agents: List<RegisteredAgent>,
    val agentService: Service = Service.Unknown,
    val helper: Helper = Helper.Unknown,
    /** What his agents can run on now; empty before Life first read it. */
    val choices: List<AgentChoice> = emptyList(),
) {
    @Serializable enum class Service {
        @SerialName("ok") Ok,
        @SerialName("off") Off,
        @SerialName("unreadable") Unreadable,
        @SerialName("unknown") Unknown,
    }

    @Serializable enum class Helper {
        @SerialName("running") Running,
        @SerialName("not running") NotRunning,
        @SerialName("unknown") Unknown,
    }

    /** Whether something can carry out what he asks of an agent now. */
    val isServed: Boolean get() = agentService != Service.Off && agentService != Service.Unreadable && helper != Helper.NotRunning

    /** Those that still work for him. */
    val present: List<RegisteredAgent> get() = agents.filter { !it.isOver }

    fun agent(id: String): RegisteredAgent? = agents.firstOrNull { it.id == id }

    /** Its words, else the id itself: one Life no longer offers. */
    fun label(runtime: String): String = choices.firstOrNull { it.instanceId == runtime }?.label ?: runtime
}

/** One account agents can run on, its models and their options, named as they come. */
@Serializable data class AgentChoice(val instanceId: String, val label: String, val models: List<Model> = emptyList()) {
    @Serializable data class Model(val id: String, val name: String, val isDefault: Boolean = false, val options: List<Option> = emptyList()) {
        /** How hard it thinks, when it can be chosen. */
        val reasoning: Option? get() = options.firstOrNull { it.role == "reasoning" && it.values.isNotEmpty() }
    }

    @Serializable data class Option(val id: String, val label: String, val role: String? = null, val values: List<Value> = emptyList())
    @Serializable data class Value(val id: String, val label: String)
}

@Serializable data class RegisteredAgent(
    val id: String,
    val title: String,
    val name: String? = null,
    val status: Status = Status.Unknown,
    val runtime: String,
    val model: String? = null,
    /** What it runs with; null when it takes its account's own. */
    val options: List<Option>? = null,
    val matter: Matter? = null,
    val wait: Wait? = null,
    /** Its last move to another account, while under way or within the hour. */
    @SerialName("switch") val move: Move? = null,
) {
    @Serializable enum class Status {
        @SerialName("running") Running,
        @SerialName("waiting") Waiting,
        @SerialName("stopped") Stopped,
        @SerialName("ended") Ended,
        @SerialName("handed_over") HandedOver,
        @SerialName("unknown") Unknown,
    }

    @Serializable data class Option(val id: String, val value: JsonElement) {
        /** Its value as a choice's id. */
        val picked: String? get() = value.text ?: (value as? JsonPrimitive)?.let { if (it.isOn) "on" else "off" }
    }

    @Serializable data class Matter(val id: String)
    @Serializable data class Wait(val reason: String = "", val until: WireInstant, val isDefault: Boolean = false)

    @Serializable data class Move(val ask: String, val to: String, val phase: Phase = Phase.Unknown, val reason: String? = null) {
        @Serializable enum class Phase {
            @SerialName("starting") Starting,
            @SerialName("waiting") Waiting,
            @SerialName("done") Done,
            @SerialName("failed") Failed,
            @SerialName("unknown") Unknown,
        }
    }

    val shownName: String get() = name ?: title

    /** Ended, or its work went to another. */
    val isOver: Boolean get() = status == Status.Ended || status == Status.HandedOver
    val isStopped: Boolean get() = status == Status.Stopped
    fun picked(option: String): String? = options?.firstOrNull { it.id == option }?.picked

    /** Stopped, the step it says it is on, what it waits for, else that it is active. Its work names only its matter, so a step
     * shows when one turn alone runs for that matter. Null for a state this app doesn't know. */
    fun doing(work: AgentWork?, now: Instant): String? {
        if (isStopped) return "Stopped"
        val step = matter?.let { mine -> work?.running?.filter { it.matter == mine.id }?.singleOrNull()?.doing?.ifEmpty { null } }
        val waits = wait?.takeIf { !it.isDefault && it.until > now }?.reason?.ifEmpty { null }
        return step ?: waits ?: "Active".takeIf { status != Status.Unknown }
    }
}

/** Life's answer to `read_agent_work`: the turns under way. */
@Serializable data class AgentWork(val version: String? = null, val running: List<Turn> = emptyList()) {
    @Serializable data class Turn(val matter: String? = null, val doing: String? = null)
}

/** What his tap changes of an agent; `said`, the words he tapped. */
sealed interface AgentChange {
    val said: String

    data class Activity(val isActive: Boolean) : AgentChange {
        override val said get() = if (isActive) "Active" else "Stopped"
    }
    /** The whole agent, to another account. */
    data class Runtime(val to: String, override val said: String) : AgentChange
    data class Model(val model: String, override val said: String) : AgentChange
    data class Effort(val model: String?, val option: String, val value: String, override val said: String) : AgentChange

    /** Whether `agent` stands as this leaves it. */
    fun isIn(agent: RegisteredAgent): Boolean = when (this) {
        is Activity -> agent.isStopped != isActive
        is Runtime -> agent.runtime == to
        is Model -> agent.model == model
        is Effort -> agent.model == model && agent.picked(option) == value
    }

    /** `change_registered_agent`'s arguments. */
    fun arguments(agent: String): JsonObject = buildJsonObject {
        val change = this@AgentChange
        put("agent", agent)
        put("said", said)
        when (change) {
            is Activity -> put("action", if (change.isActive) "resume" else "stop")
            is Runtime -> {
                put("action", "hand_over")
                put("runtime", change.to)
            }
            is Model -> {
                put("action", "change_model")
                put("model", change.model)
            }
            is Effort -> {
                put("action", "change_model")
                change.model?.let { put("model", it) }
                putJsonArray("options") { add(JsonObject(mapOf("id" to JsonPrimitive(change.option), "value" to JsonPrimitive(change.value)))) }
            }
        }
    }
}

/** Life's answer to one. */
@Serializable data class AgentChangeAnswer(
    val state: State = State.Unknown,
    /** The ask a move goes by, which the agent's own `move` then names. */
    val move: String? = null,
) {
    @Serializable enum class State {
        @SerialName("done") Done,
        /** A move Life began. */
        @SerialName("asked") Asked,
        /** Passed on, and not seen done yet. */
        @SerialName("unconfirmed") Unconfirmed,
        @SerialName("unknown") Unknown,
    }
}
