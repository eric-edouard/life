package com.ericedouard.life.pictures

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

/** One made-up morning: nobody in it exists. Cards are the server's own fixture card with other words, so their shape stays Life's. */
object MadeUpDay {
    /** What the phone's clock says in every picture (UTC). */
    const val NOW = "2026-12-17T09:41"

    const val DRAFT_TITLE = "Move lunch to 13:30"
    const val WORKING = "Find a plumber who can come before Saturday"

    private const val DAY = "2026-12-17T"

    val thread: String = thread(
        listOf(
            turn(
                1, "07:52", "What’s on today?",
                "A light day until lunch:\n\n- 10:30 Dentist, 40 minutes\n- 13:00 Lunch with Inês at Café Moinho\n- 18:15 Pick up Theo from swimming\n\n" +
                    "It rains from four, so take the car to the pool.",
            ),
            card(
                "dec_made_up_bike", "08:10", "Which bike shop?", "Two can fix the rear wheel this week. Which one do you want?",
                "Oficina Azul is 5 minutes away and free on Friday. Rodas & Co is cheaper and free tomorrow.",
                options = listOf(option("azul", "Oficina Azul"), option("rodas", "Rodas & Co")), recommended = "azul", part = "questions",
            ),
            turn(
                2, "08:31", "Did the landlord answer about the boiler?",
                "Yes, last night. Marta Lindqvist is sending someone on Friday between 9 and 11, and she asks if you’ll be home.",
            ),
            card(
                "dec_made_up_lunch", "09:05", DRAFT_TITLE, "Send Inês this message?",
                "The dentist moved you to 12:15, so lunch at 13:00 is tight.",
                options = null, recommended = "send", part = "now",
                draft = buildJsonObject {
                    put("channel", "whatsapp")
                    put("to", "Inês Carvalho")
                    put("text", "Hi Inês! My dentist runs late today. Can we make it 13:30 instead of 13:00? Same place.")
                },
            ),
            card(
                "dec_made_up_boiler", "09:12", "Be home on Friday morning?", "Marta needs a yes for the boiler visit, 9 to 11.",
                "Your calendar is free until noon that day.",
                options = listOf(option("yes", "I’ll be home"), option("no", "I can’t")), recommended = "yes", part = "now",
            ),
            turn(3, "09:38", WORKING, answer = null),
        ),
        now = listOf("dec_made_up_lunch", "dec_made_up_boiler"), questions = listOf("dec_made_up_bike"),
    )

    /** Life's answer to `read_life_conversation`. */
    fun thread(items: List<JsonObject>, now: List<String> = emptyList(), questions: List<String> = emptyList()): String = buildJsonObject {
        put("earlier", JsonNull)
        put("items", JsonArray(items))
        put(
            "opening",
            buildJsonObject {
                put("asks", JsonArray(emptyList()))
                put("greeting", "Good morning")
                put("subtitle", if (now.isEmpty()) "Nothing’s waiting on you." else "${now.size} things are waiting on you.")
                put("parts", JsonArray(listOf("now" to now, "questions" to questions).filter { it.second.isNotEmpty() }.map { (part, refs) ->
                    buildJsonObject {
                        put("part", part)
                        put("refs", JsonArray(refs.map(::JsonPrimitive)))
                        put("says", "")
                    }
                }))
            },
        )
        // Life works out which questions wait; here, every one asked.
        put("openQuestions", JsonArray(items.filter { "life:question" in it["answer"].toString() }.mapNotNull { it["id"] }))
        put("askJoinGapMs", 15_000)
        put("version", "made-up")
    }.toString()

    /** His words and Life's answer; `answer` null while Life is on it. */
    fun turn(id: Int, at: String, words: String, answer: String?) = buildJsonObject {
        put("kind", "entry")
        put("id", id)
        put("at", "$DAY$at:00.000Z")
        put("words", words)
        put("answer", answer?.let(::JsonPrimitive) ?: JsonNull)
        put("error", JsonNull)
        put("follows", JsonNull)
    }

    fun option(id: String, label: String) = buildJsonObject {
        put("id", id)
        put("label", label)
        put("takes", JsonNull)
    }

    /** An open card; with no `options`, the fixture's own: send, wait, discard, no reply. */
    fun card(
        ref: String, at: String, title: String, question: String, context: String,
        options: List<JsonObject>?, recommended: String, part: String, draft: JsonObject? = null,
    ): JsonObject {
        val given = Json.parseToJsonElement(MadeUpLife.fixture("read_life_conversation_draft")!!).jsonObject.getValue("items").jsonArray[0].jsonObject
        val instant = JsonPrimitive("$DAY$at:00.000Z")
        val words = buildMap<String, JsonElement> {
            for ((key, value) in listOf("ref" to ref, "title" to title, "question" to question, "context" to context, "recommended" to recommended, "openingPart" to part)) {
                put(key, JsonPrimitive(value))
            }
            put("at", instant)
            put("deadline", JsonNull)
            put("onSilence", JsonNull)
            put("draft", draft ?: JsonNull)
            put("head", JsonNull)
            put("networkIdentity", JsonNull)
            if (options != null) put("options", JsonArray(options))
        }
        val card = JsonObject(given.getValue("requestForOwner").jsonObject + words)
        return JsonObject(given + mapOf("ref" to JsonPrimitive(ref), "at" to instant, "timeZone" to JsonPrimitive("UTC"), "requestForOwner" to card))
    }
}
