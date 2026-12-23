package com.ericedouard.life.connector

import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.WireInstant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** A matter in full (`read_matter`). */
suspend fun LifeAPI.readMatter(id: String): Matter {
    val text = call("read_matter", buildJsonObject { put("id", id) })
    return withContext(Dispatchers.Default) { failingAsLifeError { LifeAPI.json.decodeFromString<Matter>(text) } }
}

/** A matter as far as its page draws it (the iPhone's `Matter`). One only a card names has no record: open, and Life's. */
@Serializable data class Matter(
    val id: String,
    val name: String,
    /** `closing`, `done`, `dormant`, `moving`, `stuck` or `waiting_on_someone`. */
    val status: String,
    val goal: Goal? = null,
    val project: Project? = null,
    val deadline: WireInstant? = null,
    val situation: List<PersonNow.Situation> = emptyList(),
    val steps: List<Step> = emptyList(),
    val agents: List<Agent> = emptyList(),
    /** What waits on him about it. */
    val requestsForOwner: List<Request> = emptyList(),
    /** `open`, `closing` (Life read it as done, until his word) or `closed`. */
    val lifecycle: String = "open",
    val closed: Closed? = null,
    /** `life` or `owner`: who holds it. */
    val control: String = "life",
    val watch: Watch? = null,
    val work: Work = Work(),
    val sources: List<Source> = emptyList(),
    /** What Life does not know about it. */
    val unknowns: List<String> = emptyList(),
) {
    @Serializable data class Goal(val text: String)
    @Serializable data class Project(val name: String)
    @Serializable data class Request(val ref: String, val title: String? = null, val question: String? = null)

    /** One thing that happened or is to do. `ending`: it is over. */
    @Serializable data class Step(
        val ref: String, val day: String, val text: String, val quote: String = "", val `when`: String? = null, val with: Party? = null, val ending: Ending? = null,
    )
    @Serializable data class Ending(val at: WireInstant)

    /** How it ended (`done`, `dropped`), whose word it was (`owner`, `model`, `code`) and what shows it. */
    @Serializable data class Closed(val at: WireInstant, val ending: String, val proof: String, val refs: List<Proof> = emptyList())
    @Serializable data class Proof(val ref: String)

    /** The fact it waits for, from whom, and when Life looks again. */
    @Serializable data class Watch(val expects: String, val who: String? = null, val until: WireInstant? = null)

    /** Its worker's hold on it: `running`, `parked` or `idle`. */
    @Serializable data class Work(val agent: String? = null, val lease: String = "idle", val lastResult: String? = null)
    @Serializable data class Agent(
        val id: String, val title: String, val name: String? = null, val notes: String = "", val outcome: String? = null,
        val branch: String? = null, val link: String? = null,
    )

    /** What it rests on: the words quoted, and the record they are in. */
    @Serializable data class Source(val at: WireInstant, val ref: String, val channel: String? = null, val quote: String? = null)
}
