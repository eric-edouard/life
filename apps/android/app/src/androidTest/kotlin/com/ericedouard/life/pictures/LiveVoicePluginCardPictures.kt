package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import mockwebserver3.MockResponse
import org.junit.Test

/**
 * Plugin approval card (chat row, full screen, answered row) and filterable voice list
 * (Any language, French with a filter, Language page, empty result) in light, dark, and large text.
 */
class LiveVoicePluginCardPictures : Pictures() {

    @Test fun chatRow() = picture(
        "plugin-card-chat-row",
        "Plugin approval card in the Life chat",
        "Plugin tile with wave symbol and accent, Gemini Live, New plugin, Review verb pill, no raw context.",
        Light,
        Dark,
        LargeText,
        life = { withPluginCard(settled = false) },
    ) {
        see("Gemini Live")
        see("New plugin")
        see("Review")
    }

    @Test fun fullCard() = picture(
        "plugin-card-full",
        "Plugin approval card full screen",
        "Large wave tile, Add Gemini Live? headline, description, four plain fact rows including Runs on your computer, Add plugin and Don't add.",
        Light,
        Dark,
        LargeText,
        life = { withPluginCard(settled = false) },
    ) {
        see("Gemini Live")
        tap("Review")
        see("Add Gemini Live?")
        see("Talk with Life out loud.")
        see("Hears you")
        see("Runs on your computer")
        see("Add plugin")
        see("Don’t add")
    }

    @Test fun answeredRow() = picture(
        "plugin-card-answered-row",
        "Settled plugin approval row in the Life chat",
        "Plugin tile, Gemini Live, calm tick and Added in the row.",
        Light,
        Dark,
        LargeText,
        life = { withPluginCard(settled = true) },
    ) {
        see("Gemini Live")
        see("Added")
    }

    @Test fun voiceListAnyLanguage() = at(
        "plugin-voices-any",
        "Voice list on Any language",
        "Language button showing Any language and count, horizontal filter chips, play buttons, named voices with subtitles, tick on Aoede.",
        place = "plugins/gemini-live",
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
        "plugin-voices-french-filtered",
        "Voice list on French with a filter on",
        "French selected with Women chip active, showing filtered French voices with age and place subtitles.",
        place = "plugins/gemini-live",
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
        "plugin-voices-languages",
        "Voice picker Language page",
        "Language page with Any language first and Best if you switch languages, then languages with counts.",
        place = "plugins/gemini-live",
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
        "plugin-voices-empty",
        "Voice list empty result",
        "Empty state in French saying No voice like that in French with Clear filters button.",
        place = "plugins/gemini-live",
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
            put("id", "gemini-live")
            put("name", "Gemini Live")
            put("asks", "add")
            put("description", "Talk with Life out loud.")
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
                            put("icon", "microphone")
                            put("title", "Hears you")
                            put("detail", "Only while you talk with it")
                        },
                    )
                    add(
                        buildJsonObject {
                            put("icon", "chat")
                            put("title", "Sees your Life chat")
                            put("detail", "Recent messages, and names close to one you say")
                        },
                    )
                    add(
                        buildJsonObject {
                            put("icon", "network")
                            put("title", "Sends this to Google")
                            put("detail", "With your own key")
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
            ref = "dec_plugin_gemini",
            at = "09:35",
            title = "Add Gemini Live",
            question = "Add Gemini Live?",
            context = "plugin:gemini-live permissions:live_voice,network:generativelanguage.googleapis.com",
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
                MadeUpDay.turn(1, "09:34", "Install the Gemini Live plugin", null),
                cardItem,
            ),
        )
        return MadeUpLife(says = mapOf("read_life_conversation" to thread))
    }

    private fun withManyVoices(): MadeUpLife {
        val baseSettings = MadeUpLife.fixture("read_settings") ?: """{"sections":[],"settings":[]}"""
        val obj = Json.parseToJsonElement(baseSettings).jsonObject
        val existingSettings = obj["settings"]?.jsonArray.orEmpty()
        val extraSettings = Json.parseToJsonElement(PLUGIN_SETTINGS_JSON).jsonArray
        val plugins = Json.parseToJsonElement(PLUGINS_JSON).jsonArray
        val merged = JsonObject(
            obj +
                ("settings" to JsonArray(existingSettings + extraSettings)) +
                ("plugins" to plugins),
        ).toString()

        return MadeUpLife(
            says = mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_settings" to merged,
            ),
            liveVoice = { request ->
                when (request.url.encodedPath) {
                    "/live-voice" -> MockResponse.Builder()
                        .code(200)
                        .addHeader("content-type", "application/json")
                        .body("""{"id":"gemini-live","name":"Gemini Live","appearance":{"symbol":"wave","accent":"#8AB4F8"}}""")
                        .build()
                    "/live-voice/voices" -> MockResponse.Builder()
                        .code(200)
                        .addHeader("content-type", "application/json")
                        .body(VOICES_JSON)
                        .build()
                    else -> MockResponse(code = 204)
                }
            },
        )
    }

    private companion object {
        val PLUGINS_JSON = """
            [
              {
                "id": "gemini-live",
                "name": "Gemini Live",
                "description": "Talk with Life out loud.",
                "appearance": {"symbol": "wave", "accent": "#8AB4F8"},
                "isEnabled": true,
                "isPendingApproval": false
              }
            ]
        """.trimIndent()

        val PLUGIN_SETTINGS_JSON = """
            [
              {
                "key": "plugin.gemini-live._enabled",
                "label": "On",
                "section": "plugins",
                "control": {"kind": "switch"},
                "value": true,
                "default": false,
                "isChanged": true
              },
              {
                "key": "plugin.gemini-live.voice",
                "label": "Voice",
                "section": "plugins",
                "control": {"kind": "voice"},
                "value": "aoede",
                "default": "aoede",
                "isChanged": false
              }
            ]
        """.trimIndent()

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
