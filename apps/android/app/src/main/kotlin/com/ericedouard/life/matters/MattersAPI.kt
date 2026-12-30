package com.ericedouard.life.matters

import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.failingAsLifeError
import com.ericedouard.life.ui.PluginAnnotation
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import java.time.LocalDate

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

/** A matter as far as its page and History draw it (the iPhone's `Matter`). Never decodes `situation`, branch names, or prompt titles. */
@Serializable data class Matter(
    val id: String,
    val name: String,
    /** `closing`, `done`, `dormant`, `moving`, `stuck` or `waiting_on_someone`. */
    val status: String,
    /** Where it stands and its open pieces (`matterBriefing`), lossy-decoded so malformed payloads never fail `Matter`. */
    @Serializable(with = LossyBriefingReader::class) val matterBriefing: Briefing? = null,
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
    /** Optional bespoke visual briefing, lossy-decoded; suppressed when closed (`Matter.activeVisual`). */
    @Serializable(with = RequestForOwner.LossyVisualReader::class) val visual: RequestForOwner.CardVisual? = null,
    /** Quiet annotations attached to this matter by enabled plugins. */
    val annotations: List<PluginAnnotation> = emptyList(),
) {
    /** Full decoded cards carried in `requestsForOwner` (for matter-only checks not in the thread read). */
    val requestCards: List<RequestForOwner> get() = requestsForOwner.mapNotNull { it.card }

    /** Model-written headline and open pieces (`matterBriefing`). */
    data class Briefing(val headline: String? = null, val parts: List<Part> = emptyList())
    data class Part(val title: String, val text: String = "", val date: String? = null)

    /** One open request on this matter; decodes the full [RequestForOwner] when present while tolerating minimal refs. */
    @Serializable(with = RequestReader::class)
    data class Request(
        val ref: String,
        val title: String? = null,
        val question: String? = null,
        val card: RequestForOwner? = null,
    )

    object RequestReader : KSerializer<Request> {
        override val descriptor: SerialDescriptor = buildClassSerialDescriptor("life.MatterRequest")

        override fun deserialize(decoder: Decoder): Request {
            val element = (decoder as? JsonDecoder)?.decodeJsonElement()
                ?: throw SerializationException("Expected JSON object for Matter.Request")
            val o = element as? JsonObject
                ?: throw SerializationException("Expected JSON object for Matter.Request")
            val card = runCatching { wireJson.decodeFromJsonElement<RequestForOwner>(o) }.getOrNull()
            val ref = card?.ref
                ?: (o["ref"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                ?: throw SerializationException("Missing ref in Matter.Request")
            val title = card?.title?.ifBlank { null }
                ?: (o["title"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            val question = card?.question?.ifBlank { null }
                ?: (o["question"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            return Request(ref = ref, title = title, question = question, card = card)
        }

        override fun serialize(encoder: Encoder, value: Request) {
            throw SerializationException("Read from Life, never written.")
        }
    }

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
    @Serializable data class Work(val agent: String? = null, val lease: String = "idle")

    /** Only the worker's name and label (`title`), external link, and status timestamp: branch and working notes never enter the phone. */
    @Serializable data class Agent(val id: String, val title: String, val name: String? = null, val link: String? = null, val statusSince: WireInstant? = null)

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

    object LossyBriefingReader : KSerializer<Briefing?> {
        override val descriptor: SerialDescriptor = buildClassSerialDescriptor("life.MatterBriefing")

        override fun deserialize(decoder: Decoder): Briefing? {
            val element = (decoder as? JsonDecoder)?.decodeJsonElement() ?: return null
            val o = element as? JsonObject ?: return null
            val headline = (o["headline"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.ifEmpty { null }
            val parts = (o["parts"] as? JsonArray)?.mapNotNull { item ->
                val po = item as? JsonObject ?: return@mapNotNull null
                val title = (po["title"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.ifEmpty { null }
                    ?: return@mapNotNull null
                val text = (po["text"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim().orEmpty()
                val date = if ("date" in po && po["date"] !is JsonNull) {
                    val raw = (po["date"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                        ?: return@mapNotNull null
                    raw.takeIf { runCatching { LocalDate.parse(it) }.isSuccess }
                } else null
                Part(title = title, text = text, date = date)
            } ?: emptyList()
            return if (headline == null && parts.isEmpty()) null else Briefing(headline = headline, parts = parts)
        }

        override fun serialize(encoder: Encoder, value: Briefing?) {
            throw SerializationException("Read from Life, never written.")
        }
    }
}

@Serializable internal data class ProjectInFull(val project: Project, val matters: List<Row>) {
    @Serializable data class Project(
        val name: String, val status: String, val goal: String? = null, val situation: List<Part>? = null,
    )
    @Serializable data class Part(val markdown: String)
    @Serializable data class Row(val id: String, val name: String)
}

internal suspend fun LifeAPI.readProject(id: String): ProjectInFull {
    val text = call("read_matters", buildJsonObject { put("project", id) })
    return failingAsLifeError { LifeAPI.json.decodeFromString<ProjectInFull>(text) }
}
