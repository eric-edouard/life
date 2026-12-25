package com.ericedouard.life.matters

import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.WireInstant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.people.PersonNow
import com.ericedouard.life.connector.failingAsLifeError

/** A matter in full (`read_matter`). */
suspend fun LifeAPI.readMatter(id: String): Matter {
    val text = call("read_matter", buildJsonObject { put("id", id) })
    return withContext(Dispatchers.Default) { failingAsLifeError { LifeAPI.json.decodeFromString<Matter>(text) } }
}

/** His tap on who moves it next (`matter-holder`): he takes it, or hands it back to Life. */
suspend fun LifeAPI.holdMatter(id: String, isHis: Boolean) = correctMatter(id, "kind" to "matter-holder", "holder" to if (isHis) "owner" else "life")

/** His word, after his yes, that it is over: every open step ends as done, or as won't be done (`isDropped`). */
suspend fun LifeAPI.closeMatter(id: String, isDropped: Boolean) =
    correctMatter(id, "kind" to "outdated", *if (isDropped) arrayOf("outcome" to "dropped") else emptyArray())

/** The iPhone's `MatterCorrection`. Life answers with what it wrote (`done`), nothing when it already stood so; words are why not. */
private suspend fun LifeAPI.correctMatter(id: String, vararg correction: Pair<String, String>) {
    val text = call(
        "correct_memory",
        buildJsonObject {
            put("kind", "memory")
            putJsonObject("correction") {
                put("matter", id)
                correction.forEach { (key, value) -> put(key, value) }
            }
        },
        isChange = true,
    )
    val isWritten = runCatching { "done" in LifeAPI.json.parseToJsonElement(text).jsonObject }.getOrDefault(false)
    if (!isWritten) throw LifeError.Refused(text)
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
    /** His words on it, oldest first. */
    val told: List<Told> = emptyList(),
    val sources: List<Source> = emptyList(),
    /** What Life does not know about it. */
    val unknowns: List<String> = emptyList(),
    /** Optional bespoke visual briefing (A177), lossy-decoded; suppressed when closed (`Matter.activeVisual`). */
    @Serializable(with = RequestForOwner.LossyVisualReader::class) val visual: RequestForOwner.CardVisual? = null,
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

    /** `kind` `redraft`: a change he asked of its draft. */
    @Serializable data class Told(val at: WireInstant, val words: String, val kind: String = "")

    /** What it rests on: the words quoted, optional pendant audio span, and the record they are in. */
    @Serializable data class Source(
        val at: WireInstant,
        val ref: String,
        val channel: String? = null,
        val quote: String? = null,
        val audio: RequestForOwner.Clip.Audio? = null,
    )
}
