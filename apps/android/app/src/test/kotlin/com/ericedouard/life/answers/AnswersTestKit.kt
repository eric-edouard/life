package com.ericedouard.life.answers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import java.time.Instant
import java.time.ZoneOffset

internal fun fixture(name: String): String = File("../../../fixtures/wire/life/$name").readText()
internal inline fun <reified T> decoded(json: String): T = wireJson.decodeFromString(json)

/** 15 Jan 2027, 08:00 UTC. */
internal val t0: Instant = Instant.ofEpochSecond(1_800_000_000)
internal val clock24 = HisClock(ZoneOffset.UTC, is24Hour = true)
internal val clock12 = HisClock(ZoneOffset.UTC, is24Hour = false)

/** What the phone keeps on disk, in memory: a second machine over the same one is the app started again. */
internal class MemoryRecords : AnswerRecords {
    val held = mutableMapOf<String, String>()
    override fun read(name: String) = held[name]
    override fun write(name: String, text: String) = true.also { held[name] = text }
}

/** A Life whose answers a test scripts, each one hearing how to report progress. */
internal class ScriptedCall(vararg answers: suspend (progress: (String) -> Unit) -> String) : AnswerCall {
    val answers = ArrayDeque(answers.toList())
    val keys = mutableListOf<String>()
    val pairings = mutableListOf<String>()
    val requests = mutableListOf<AnswerRequest>()
    override suspend fun answer(request: AnswerRequest, key: String, pairingId: String, onProgress: (String) -> Unit): String {
        keys += key
        pairings += pairingId
        requests += request
        return answers.removeFirst()(onProgress)
    }
}

internal fun events(state: ActionState, vararg events: ActionEvent) = events.fold(state) { s, e -> s.applying(e) }
internal fun succeeded(result: AnswerResult) = ActionState.Succeeded(ActionProof.Answered(result))
internal val recorded = ActionState.Succeeded(ActionProof.Recorded)
internal fun failed(error: CallError) = ActionState.Failed(ActionFailure.of(error))

/** An agent's card with the least the wire always sends, and `more` fields. */
internal fun card(
    options: String = "[]", more: String = "", group: String = "agent question", ref: String = "dec_1", title: String = "t",
    question: String = "q", asker: String = "a", version: String = "0000000000000000",
): RequestForOwner = decoded(
    """{"ref":"$ref","cardVersion":"$version","group":"$group","title":"$title","question":"$question","asker":"$asker",
    "options":$options,"clips":[],"likelyPeople":[],"links":[]${if (more.isEmpty()) "" else ",$more"}}""",
)

@OptIn(SaysItIsHim::class) internal fun passed(): OwnerCheck.Outcome.Passed = OwnerCheck.Outcome.Passed()
@OptIn(SaysItIsHim::class) internal fun unlocked(): HostUnlock.Outcome.Unlocked = HostUnlock.Outcome.Unlocked()

internal fun RequestForOwner.option(id: String) = options.first { it.id == id }

/** Every card `file` holds under `requestsForOwner`, with the role the server gives an option by its id where the fixture
 * was written before roles (the iPhone's `withOptionRoles`). */
internal fun cardsOf(file: String): List<RequestForOwner> {
    fun withRoles(option: JsonObject): JsonObject {
        val role = option.getValue("id").jsonPrimitive.content.takeIf { it in setOf("start", "organization", "later", "not-yet") }
        return if (role == null || option["role"].let { it != null && it !is JsonNull }) option else JsonObject(option + ("role" to JsonPrimitive(role)))
    }
    return wireJson.parseToJsonElement(fixture(file)).jsonObject.getValue("requestsForOwner").jsonArray.map { it.jsonObject }.map { card ->
        val options = JsonArray(card.getValue("options").jsonArray.map { withRoles(it.jsonObject) })
        wireJson.decodeFromJsonElement(JsonObject(card + ("options" to options)))
    }
}

/** One card at least of every group but `fix`, as Life's own server tests wrote them. */
internal val everyKind: List<RequestForOwner> by lazy {
    cardsOf("read_pending_owner_requests.json") +
        cardsOf("read_matter.json").filter { it.group == RequestForOwnerGroup.ENDING }
}

internal fun kind(group: RequestForOwnerGroup) = everyKind.first { it.group == group }

/** The draft cards of a chat page. */
internal fun draftsOf(file: String): List<DraftCard> =
    wireJson.parseToJsonElement(fixture(file)).jsonObject.getValue("drafts").jsonArray.map { DraftCard.of(it.jsonObject) }
