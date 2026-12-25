package com.ericedouard.life.connector

import com.ericedouard.life.settings.AgentChange
import com.ericedouard.life.settings.AgentChangeAnswer
import com.ericedouard.life.settings.AgentWork
import com.ericedouard.life.settings.RegisteredAgents
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

/** Who works for him (`read_registered_agents`); `held` itself when nothing changed since. */
suspend fun LifeAPI.readRegisteredAgents(held: RegisteredAgents? = null): RegisteredAgents {
    val text = call("read_registered_agents", buildJsonObject { held?.version?.let { put("ifNot", it) } })
    return withContext(Dispatchers.Default) {
        failingAsLifeError {
            val answer = LifeAPI.json.parseToJsonElement(text).jsonObject
            held?.takeIf { answer["unchanged"] == JsonPrimitive(true) } ?: LifeAPI.json.decodeFromJsonElement<RegisteredAgents>(answer)
        }
    }
}

/** What they are on now (`read_agent_work`). */
suspend fun LifeAPI.readAgentWork(includeHidden: Boolean = false): AgentWork {
    val text = call("read_agent_work", buildJsonObject {
        if (includeHidden) put("includeHidden", true)
    })
    return failingAsLifeError { LifeAPI.json.decodeFromString<AgentWork>(text) }
}

/** His tap on one of them (`change_registered_agent`). Life did or passed on what it answers: an answer this app can't read is
 * no refusal. */
suspend fun LifeAPI.changeRegisteredAgent(agent: String, change: AgentChange): AgentChangeAnswer {
    val text = call("change_registered_agent", change.arguments(agent), isChange = true)
    return runCatching { LifeAPI.json.decodeFromString<AgentChangeAnswer>(text) }.getOrDefault(AgentChangeAnswer())
}
