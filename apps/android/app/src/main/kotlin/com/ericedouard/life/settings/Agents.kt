package com.ericedouard.life.settings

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

/** Calmer agent progress ring rotation in ms (`Spinner.swift`, `#5463`: watched for minutes, never 800 ms). */
const val AGENT_RING_TURN_MS = 1_800

/** Short 1-2 character provider mark shown inside `WorkRing` (`ProviderMark`, `#5463`). */
fun providerShortLabel(driver: String?): String = when {
    driver == null -> "•"
    driver.contains("claude", ignoreCase = true) -> "C"
    driver.contains("codex", ignoreCase = true) || driver.contains("openai", ignoreCase = true) -> "O"
    driver.contains("gemini", ignoreCase = true) || driver.contains("antigravity", ignoreCase = true) -> "G"
    else -> driver.take(1).uppercase()
}

/** Life's answer to `read_agent_work`: turns under way and those finished in the last ten minutes (rows A189, A190, #5414, #5463). */
@Serializable data class AgentWork(
    val version: String? = null,
    val running: List<Turn> = emptyList(),
    val finished: List<Turn> = emptyList(),
) {
    /** Compact label shown on the pill above the Life tab's field (`AgentWorkNow.pillLabel`). */
    val pillLabel: String?
        get() {
            if (running.size != 1) return label
            val work = running.first()
            val limit = 20
            val subjects = listOfNotNull(work.doing, work.title.ifBlank { null })
                .map { it.split(Regex("\\s+")).filter(String::isNotEmpty).joinToString(" ") }
                .filter { it.isNotEmpty() }
            subjects.firstOrNull { it.length <= limit }?.let { return it }
            val title = subjects.lastOrNull() ?: return null
            val tail = title.takeLast(limit - 2)
            val space = tail.indexOf(' ')
            return if (space >= 0) "…${tail.substring(space)}" else "…${title.takeLast(limit - 1)}"
        }

    /** Full description for TalkBack and multi-agent counts. */
    val label: String?
        get() = when (running.size) {
            0 -> null
            1 -> running.first().doing?.ifBlank { null } ?: running.first().title.ifBlank { null }
            else -> "${running.size} agents working"
        }

    @Serializable data class Steps(val done: Int, val total: Int)

    @Serializable data class RunsOn(
        val driver: String? = null,
        val label: String = "",
        val model: String? = null,
    ) {
        val words: String get() = listOfNotNull(label.ifBlank { null }, model?.ifBlank { null }).joinToString(" · ")
    }

    /** Active subtask reported by a worker turn (`#5414`). */
    @Serializable data class Subtask(
        val id: String = "",
        val title: String,
        val doing: String? = null,
        val runsOn: RunsOn? = null,
    )

    @Serializable data class Turn(
        val turn: Int = 0,
        val runsOn: RunsOn? = null,
        val title: String = "",
        val matter: String? = null,
        val doing: String? = null,
        val steps: Steps? = null,
        val since: WireInstant? = null,
        val eta: WireInstant? = null,
        val isStarting: Boolean = false,
        val isSilent: Boolean = false,
        val endedAt: WireInstant? = null,
        val outcome: String? = null,
        val subtasks: List<Subtask> = emptyList(),
    ) {
        val isDone: Boolean get() = endedAt != null && (outcome == null || outcome == "finished" || outcome == "waited")

        /** Progress in 0..1 from task steps or elapsed/ETA (capped at 0.9 for estimates). */
        fun progress(now: Instant): Double? {
            if (steps != null && steps.total > 0) {
                return (steps.done.toDouble() / steps.total.toDouble()).coerceIn(0.0, 1.0)
            }
            val start = since ?: return null
            val target = eta ?: return null
            val whole = target.toEpochMilli() - start.toEpochMilli()
            if (whole <= 0L) return null
            return ((now.toEpochMilli() - start.toEpochMilli()).toDouble() / whole.toDouble()).coerceIn(0.0, 0.9)
        }

        /** "Step 3 of 5 · 6 min", "Starting", or "Done 2 min ago". */
        fun meta(now: Instant): String {
            val end = endedAt
            if (end != null) return if (isDone) "Done ${ago(end, now)}" else "Stopped ${ago(end, now)}"
            val elapsed = since?.let { minutes(it, now) }
            if (steps != null && steps.total > 0) {
                val step = minOf(steps.done + 1, steps.total)
                return listOfNotNull("Step $step of ${steps.total}", elapsed).joinToString(" · ")
            }
            return if (isStarting) "Starting" else elapsed ?: "Running"
        }

        private fun minutes(from: Instant, to: Instant): String {
            val m = maxOf(0L, (to.toEpochMilli() - from.toEpochMilli()) / 60_000L)
            return when {
                m < 1L -> "Just now"
                m < 60L -> "$m min"
                else -> "${m / 60L} h ${m % 60L} min"
            }
        }

        private fun ago(from: Instant, to: Instant): String {
            val m = maxOf(0L, (to.toEpochMilli() - from.toEpochMilli()) / 60_000L)
            return if (m < 1L) "just now" else "$m min ago"
        }
    }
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
