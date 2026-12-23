package com.ericedouard.life.answers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Life's real cards and answers (`fixtures/wire/life/`, written by its server tests): a drift in the wire fails here. */
class FixturesTest {
    private val files = File("../../../fixtures/wire/life").list()!!.filter { it.endsWith(".json") }.sorted()
    private fun read(file: String) = wireJson.parseToJsonElement(fixture(file))

    private fun objects(e: JsonElement): List<JsonObject> = when (e) {
        is JsonObject -> listOf(e) + e.values.flatMap(::objects)
        is JsonArray -> e.flatMap(::objects)
        else -> emptyList()
    }

    /** Wherever a fixture holds a whole card, nested ones too. */
    @Test fun everyCardDecodes() {
        val seen = mutableSetOf<String>()
        for (file in files) for (o in objects(read(file)).filter { it.keys.containsAll(listOf("cardVersion", "group", "question", "options", "links")) }) {
            val card = runCatching { wireJson.decodeFromJsonElement<RequestForOwner>(o) }
                .getOrElse { throw AssertionError("$file ${o["ref"]}", it) }
            assertTrue("$file ${card.ref}", card.group != RequestForOwnerGroup.UNKNOWN && card.options.none { it.role == RequestForOwner.Option.Role.UNKNOWN })
            // A draft it could not read whole would be a card with nothing to see.
            assertEquals("$file ${card.ref}", o["draft"] is JsonObject, card.draft != null)
            seen += file
        }
        assertTrue(
            seen.toString(),
            seen.containsAll(listOf("ask_request_parts.json", "read_pending_owner_requests.json", "read_pending_owner_requests_fix.json", "read_matter.json", "read_matter_found.json")),
        )
    }

    @Test fun everyAnswerDecodes() {
        val answers = files.filter { it.startsWith("answer_request_for_owner_") }
        assertTrue(answers.size >= 12)
        for (file in answers) {
            val result = decoded<AnswerResult>(fixture(file))
            assertTrue(file, result.ref.isNotEmpty() && result.send?.state != AnswerResult.SendState.UNKNOWN)
        }
    }

    @Test fun everyAskOfTheThreadDecodes() {
        for (file in files.filter { it.startsWith("read_life_conversation") }) {
            for (o in objects(read(file)).filter { it["kind"]?.toString() == "\"ask\"" && "requestForOwner" in it }) {
                val item = RequestThreadItem.of(o)!!
                assertTrue(file, item.state != RequestThreadItem.State.UNKNOWN)
                if (item.isOpen) assertNotNull(file, item.card) else assertNotNull(file, item.closed)
            }
        }
    }

    @Test fun everyDraftOfAChatPageDecodes() {
        val pages = files.filter { it.startsWith("read_messaging_chat_page") }.filter { it.drafts.isNotEmpty() }
        assertTrue(pages.size >= 6)
        for (file in pages) for ((card, wire) in draftsOf(file).zip(file.drafts)) {
            assertTrue(file, card.requestForOwner.isNotEmpty() && card.cardVersion.isNotEmpty())
            assertEquals(file, wire["draft"] is JsonObject, card.draft != null)
        }
    }
    private val String.drafts get() = (read(this).jsonObject["drafts"] as? JsonArray).orEmpty().map { it.jsonObject }

    @Test fun everyNeedDecodes() {
        val needs = decoded<List<Need>>(fixture("ask_needs.json"))
        assertEquals(Need.Kind.entries.toSet() - Need.Kind.UNKNOWN, needs.map { it.kind }.toSet())
    }

    /** A value Life's server adds to a closed list fails here, instead of reading as `unknown` on the phone. */
    @Test fun lifesEnumsAreTheServers() {
        val server = read("server_enums.json").jsonObject.getValue("enums").jsonObject
        val phone = mapOf<String, List<WireWord>>(
            "AgentChangeResult.State" to AgentChangeResult.State.entries,
            "AnswerIcon" to AnswerIcon.entries,
            "AnswerResult.SendState" to AnswerResult.SendState.entries,
            "FileKind" to Draft.FileKind.entries,
            "OpeningPart" to OpeningPart.entries,
            "Party.Kind" to Party.Kind.entries,
            // `looking` is the phone's own, while the answer runs.
            "RequestForOwner.DoneSeen.State" to RequestForOwner.DoneSeen.State.entries - RequestForOwner.DoneSeen.State.LOOKING,
            "RequestForOwner.DoneSeenBy" to RequestForOwner.DoneSeenBy.entries,
            "RequestForOwner.LifeLink.Kind" to RequestForOwner.LifeLink.Kind.entries,
            "RequestForOwner.Need.Kind" to Need.Kind.entries,
            "RequestForOwner.Need.Scheme" to Need.Scheme.entries,
            "RequestForOwner.Option.Ends" to RequestForOwner.Option.Ends.entries,
            "RequestForOwner.Option.Takes" to RequestForOwner.Option.Takes.entries,
            "RequestForOwner.Revision.State" to RequestForOwner.Revision.State.entries,
            "RequestForOwnerGroup" to RequestForOwnerGroup.entries,
        )
        for ((name, words) in phone) {
            val sent = server.getValue(name).jsonArray.map { it.jsonPrimitive.content }.toSet()
            assertEquals(name, sent - "unknown", words.map { it.wire }.toSet() - "unknown")
        }
    }
}
