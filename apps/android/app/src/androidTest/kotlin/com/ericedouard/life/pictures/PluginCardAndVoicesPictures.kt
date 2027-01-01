package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Test

/**
 * Plugin approval card (chat row, full screen, answered row) and filterable voice list
 * (Any language, French with a filter, Language page, empty result) in light, dark, and large text.
 */
class PluginCardAndVoicesPictures : Pictures() {

    @Test fun chatRow() = picture(
        "plugin-card-chat-row",
        "Plugin approval card in the Life chat",
        "Plugin tile with wave symbol and accent, Tide times, New plugin, Review verb pill, no raw context.",
        Light,
        Dark,
        LargeText,
        life = { withPluginCard(settled = false) },
    ) {
        see("Tide times")
        see("New plugin")
        see("Review")
    }

    @Test fun fullCard() = picture(
        "plugin-card-full",
        "Plugin approval card full screen",
        "Large wave tile, Add Tide times? headline, description, four plain fact rows including Runs on your computer, Add plugin and Don't add.",
        Light,
        Dark,
        LargeText,
        life = { withPluginCard(settled = false) },
    ) {
        see("Tide times")
        tap("Review")
        see("Add Tide times?")
        see("Shows the tides near you.")
        see("Gives Life new tools")
        see("Runs on your computer")
        // Below the fold at 200% text.
        scrollTo("Don’t add")
        see("Add plugin")
    }

    @Test fun answeredRow() = picture(
        "plugin-card-answered-row",
        "Settled plugin approval row in the Life chat",
        "Plugin tile, Tide times, calm tick and Added in the row.",
        Light,
        Dark,
        LargeText,
        life = { withPluginCard(settled = true) },
    ) {
        see("Tide times")
        see("Added")
    }

    @Test fun voiceListAnyLanguage() = at(
        "live-voice-voices-any",
        "Voice list on Any language",
        "Language button showing Any language and count, horizontal filter chips, play buttons, named voices with subtitles, tick on Aoede.",
        place = "pendant/live-voice",
        Light,
        Dark,
        LargeText,
        life = { withManyVoices() },
    ) {
        scrollTo("Voice")
        tap("Voice")
        see("Any language")
        see("Women")
        see("Aoede")
        see("Woman, soft, calm, and soothing")
    }

    @Test fun voiceListFrenchFiltered() = at(
        "live-voice-voices-french-filtered",
        "Voice list on French with a filter on",
        "French selected with Women chip active, showing filtered French voices with age and place subtitles.",
        place = "pendant/live-voice",
        Light,
        Dark,
        LargeText,
        life = { withManyVoices() },
    ) {
        scrollTo("Voice")
        tap("Voice")
        see("Any language")
        tap("Any language")
        see("French")
        tap("French")
        see("Women")
        tap("Women")
        see("Textured, resonant and soothing")
        see("Woman, 53, Montreal")
    }

    @Test fun languagePage() = at(
        "live-voice-voices-languages",
        "Voice picker Language page",
        "Language page with Any language first and Best if you switch languages, then languages with counts.",
        place = "pendant/live-voice",
        Light,
        Dark,
        LargeText,
        life = { withManyVoices() },
    ) {
        scrollTo("Voice")
        tap("Voice")
        see("Any language")
        tap("Any language")
        see("Best if you switch languages")
        see("French")
        see("English")
        see("German")
    }

    @Test fun emptyResult() = at(
        "live-voice-voices-empty",
        "Voice list empty result",
        "Empty state in French saying No voice like that in French with Clear filters button.",
        place = "pendant/live-voice",
        Light,
        Dark,
        LargeText,
        life = { withManyVoices() },
    ) {
        scrollTo("Voice")
        tap("Voice")
        see("Any language")
        tap("Any language")
        tap("French")
        tap("Men")
        tap("Low pitch")
        see("No voice like that in French")
        see("Clear filters")
    }

    private fun withPluginCard(settled: Boolean): MadeUpLife {
        val pluginJson = buildJsonObject {
            put("id", "tide-times")
            put("name", "Tide times")
            put("asks", "add")
            put("description", "Shows the tides near you.")
            put(
                "appearance",
                buildJsonObject {
                    put("symbol", "wave")
                    put("accent", "#8AB4F8")
                },
            )
            put(
                "facts",
                buildJsonArray {
                    add(
                        buildJsonObject {
                            put("icon", "tool")
                            put("title", "Gives Life new tools")
                        },
                    )
                    add(
                        buildJsonObject {
                            put("icon", "chat")
                            put("title", "Adds a chat")
                            put("detail", "Your messages, and the context you choose")
                        },
                    )
                    add(
                        buildJsonObject {
                            put("icon", "network")
                            put("title", "Connects to tides.example.com")
                        },
                    )
                    add(
                        buildJsonObject {
                            put("icon", "computer")
                            put("title", "Runs on your computer")
                            put("detail", "Add only plugins you trust")
                        },
                    )
                },
            )
        }

        val options = listOf(
            MadeUpDay.option("allow", "Add plugin"),
            buildJsonObject {
                put("id", "deny")
                put("label", "Don’t add")
                put("icon", "no")
                put("takes", JsonNull)
            },
        )

        val baseCard = MadeUpDay.card(
            ref = "dec_plugin_tides",
            at = "09:35",
            title = "Add Tide times",
            question = "Add Tide times?",
            context = "plugin:tide-times permissions:tools,network:tides.example.com",
            options = options,
            recommended = "allow",
            more = buildJsonObject { put("plugin", pluginJson) },
        )

        val cardItem = if (settled) {
            val closedRequest = JsonObject(
                baseCard.getValue("requestForOwner").jsonObject + mapOf(
                    "answer" to buildJsonObject {
                        put("at", "2026-12-17T09:36:00.000Z")
                        put("options", buildJsonArray { add(JsonPrimitive("allow")) })
                    },
                ),
            )
            JsonObject(
                baseCard + mapOf(
                    "state" to JsonPrimitive("settled"),
                    "isOpen" to JsonPrimitive(false),
                    "requestForOwner" to closedRequest,
                ),
            )
        } else {
            baseCard
        }

        val thread = MadeUpDay.thread(
            listOf(
                MadeUpDay.turn(1, "09:34", "Install the Tide times plugin", null),
                cardItem,
            ),
        )
        return MadeUpLife(says = mapOf("read_life_conversation" to thread))
    }

    private fun withManyVoices() = lifeWithVoices(on = "gemini", keys = setOf("gemini"), VOICES_JSON)

    private companion object {
        val VOICES_JSON = """
            {
              "voices": [
                {"id":"aoede","name":"Aoede","detail":"Soft, calm, and soothing","gender":"female","pitch":"medium"},
                {"id":"charon","name":"Charon","detail":"Informative and steady","gender":"male","pitch":"low"},
                {"id":"puck","name":"Puck","detail":"Upbeat, bright, and energetic","gender":"male","pitch":"high"},
                {"id":"fr_1","name":"Textured, resonant and soothing","language":"fr-CA","gender":"female","pitch":"low","place":"Montreal","age":53},
                {"id":"fr_2","name":"Warm and engaging","language":"fr-FR","gender":"female","pitch":"medium","place":"Paris","age":34},
                {"id":"fr_3","name":"Confident and clear","language":"fr-CA","gender":"male","pitch":"medium","place":"Montreal","age":41},
                {"id":"fr_4","name":"Light, airy and precise","language":"fr-FR","gender":"male","pitch":"high","place":"Paris","age":28},
                {"id":"en_1","name":"Crisp and eager","language":"en-GB","gender":"female","pitch":"high","place":"London","age":29},
                {"id":"en_2","name":"Deep, velvety and unhurried","language":"en-US","gender":"male","pitch":"low","place":"New York","age":47},
                {"id":"de_1","name":"Natural and clear","language":"de-DE","gender":"male","pitch":"low","place":"Berlin","age":45},
                {"id":"ja_1","name":"Reflective and reassuring","language":"ja-JP","gender":"female","pitch":"medium","place":"Tokyo","age":38}
              ]
            }
        """.trimIndent()
    }
}
