package com.ericedouard.life.pictures

import com.ericedouard.life.Store
import com.ericedouard.life.livevoice.AudioStartResult
import com.ericedouard.life.livevoice.LiveVoiceAudio
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import mockwebserver3.MockResponse
import okio.Buffer
import org.junit.After
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Live voice composer and Settings plugin pictures in light, dark, and large text:
 * rest, typed, live with his words, live with Life's words, muted, Plugins area, plugin page, and voice list.
 */
class LiveVoicePictures : Pictures() {
    private val silentAudio = object : LiveVoiceAudio {
        override fun start(onPcm: (ByteArray, Float) -> Unit, onSystemEnd: () -> Unit) = AudioStartResult.Started
        override fun setSpeed(speed: Double) = Unit
        override fun play(pcm24k: ByteArray, onLevel: (Float) -> Unit) = onLevel(0.6f)
        override fun flushPlayback() = Unit
        override fun stopMicrophone() = Unit
        override suspend fun awaitPlaybackDrain(maxWaitMs: Long) = Unit
        override fun stop() = Unit
    }

    @Before fun useSilentAudio() {
        Store.liveVoiceAudioOverride = silentAudio
    }

    @After fun clearSilentAudio() {
        Store.liveVoiceAudioOverride = null
    }

    @Test fun rest() = picture(
        "live-voice-rest",
        "Life chat with voice key at rest",
        "Empty field with the wave icon in Send's slot beside the microphone.",
        Light,
        Dark,
        LargeText,
        life = { withLiveVoice() },
    ) {
        seeIcon("Talk with Life")
        seeIcon("Dictate")
    }

    @Test fun typed() = picture(
        "live-voice-typed",
        "Life chat with text typed",
        "Send icon in the right slot and the wave icon directly left of the microphone.",
        Light,
        Dark,
        LargeText,
        life = { withLiveVoice() },
    ) {
        seeIcon("Talk with Life")
        writeLast("What's tomorrow like?")
        seeIcon("Send")
        seeIcon("Talk with Life")
        seeIcon("Dictate")
    }

    @Test fun liveOwnerWords() = picture(
        "live-voice-owner",
        "Live voice bar with owner's words",
        "Live bar open above the field showing owner's words in foreground color, level bars, mute, and end.",
        Light,
        Dark,
        LargeText,
        life = {
            withLiveVoice(
                events = listOf(
                    """{"kind":"ready","conversation":"lv_1","speed":1.0}""",
                    """{"kind":"heard","text":"Did Nora answer about dinner?"}""",
                ),
            )
        },
    ) {
        tapIcon("Talk with Life")
        see("Did Nora answer about dinner?")
        seeIcon("Mute your microphone")
        seeIcon("End the conversation")
    }

    @Test fun liveLifeWords() = picture(
        "live-voice-life",
        "Live voice bar with Life's words",
        "Live bar showing Life's spoken words in ai color, animated level bars, mute, and end.",
        Light,
        Dark,
        LargeText,
        life = {
            withLiveVoice(
                events = listOf(
                    """{"kind":"ready","conversation":"lv_1","speed":1.15}""",
                    """{"kind":"said","text":"Yes, she did. She can do Tuesday or Thursday. Which one suits you?"}""",
                    """{"kind":"sound","pcm":"AAA="}""",
                ),
            )
        },
    ) {
        tapIcon("Talk with Life")
        see("Tuesday or Thursday")
        seeIcon("End the conversation")
    }

    @Test fun liveLongWords() = picture(
        "live-voice-long",
        "Live voice bar with a long answer",
        "The end of a 750-character answer, its first lines fading at the top, and the gear left of the microphone.",
        Light,
        Dark,
        LargeText,
        life = {
            withLiveVoice(
                events = listOf(
                    """{"kind":"ready","conversation":"lv_1","speed":1.0}""",
                    """{"kind":"heard","text":"${"We could leave early and stop for lunch by the lake. ".repeat(8)}"}""",
                    """{"kind":"said","text":"${"The pass is open until six, so nine is a good time. ".repeat(14)}Have a lovely drive."}""",
                ),
            )
        },
    ) {
        tapIcon("Talk with Life")
        see("Have a lovely drive.")
        seeIcon("Voice settings")
        seeIcon("Mute your microphone")
    }

    @Test fun liveMuted() = picture(
        "live-voice-muted",
        "Live voice bar muted",
        "Live bar with the mute button solid and microphone muted.",
        Light,
        Dark,
        LargeText,
        life = {
            withLiveVoice(
                events = listOf(
                    """{"kind":"ready","conversation":"lv_1","speed":1.0}""",
                    """{"kind":"heard","text":"Hold on a second"}""",
                ),
            )
        },
    ) {
        tapIcon("Talk with Life")
        see("Hold on a second")
        tapIcon("Mute your microphone")
        seeIcon("Unmute your microphone")
    }

    @Test fun voiceExchange() = picture(
        "live-voice-exchange",
        "Life chat with a voice's own answer",
        "Heard words in his bubble, the voice's answer as Life's text, and one quiet muted line with the wave icon: Answered by the voice.",
        Light,
        Dark,
        LargeText,
        life = {
            MadeUpLife(
                says = mapOf(
                    "read_life_conversation" to MadeUpDay.thread(
                        listOf(
                            MadeUpDay.turn(
                                1,
                                "09:30",
                                "What's on this afternoon?",
                                "Lunch with Inês at 13:00 and swimming pickup at 18:15.",
                            ),
                            buildJsonObject {
                                put("kind", "entry")
                                put("id", 2)
                                put("at", "2026-12-17T09:40:00.000Z")
                                put("words", JsonNull)
                                put("answer", "You're welcome! Have a good afternoon.")
                                put("answeredAt", "2026-12-17T09:40:01.000Z")
                                put("error", JsonNull)
                                put("follows", JsonNull)
                                put("voiceExchange", buildJsonObject { put("heard", "Thanks, you too") })
                            },
                        ),
                    ),
                ),
            )
        },
    ) {
        see("Thanks, you too")
        see("You're welcome! Have a good afternoon.")
        see("Answered by the voice")
    }

    @Test fun pluginsArea() = at(
        "live-voice-plugins-area",
        "Settings Plugins area",
        "Plugins list showing Gemini Live with its wave icon and accent, plus a plugin pending approval.",
        place = "plugins",
        Light,
        Dark,
        LargeText,
        life = { withPluginSettings() },
    ) {
        see("Gemini Live")
        see("Waiting for approval")
    }

    @Test fun pluginPage() = at(
        "live-voice-plugin-page",
        "Settings Gemini Live plugin page",
        "Generic plugin page with accent hero wave, description, On switch, Language, Speed pills, Soft ticks, and Voice.",
        place = "plugins/gemini-live",
        Light,
        Dark,
        LargeText,
        life = { withPluginSettings() },
    ) {
        see("Gemini Live")
        see("Talk with Life out loud.")
        see("Speed")
    }

    @Test fun voiceList() = at(
        "live-voice-voice-list",
        "Settings voice list",
        "Voices that name no language, gender or pitch: no language button and no filters, play buttons for Aoede, Charon, and Puck, and a tick on Aoede.",
        place = "plugins/gemini-live",
        Light,
        Dark,
        LargeText,
        life = { withPluginSettings() },
    ) {
        scrollTo("Voice")
        tap("Voice")
        see("Aoede")
        see("Light and relaxed")
        see("Charon")
        see("Puck")
    }

    private fun withLiveVoice(events: List<String> = emptyList()): MadeUpLife {
        val streamHold = CountDownLatch(1)
        return MadeUpLife(
            says = mapOf("read_life_conversation" to MadeUpDay.thread),
            liveVoice = { request ->
                when (request.url.encodedPath) {
                    "/live-voice" -> MockResponse.Builder()
                        .code(200)
                        .addHeader("content-type", "application/json")
                        .body(INFO_JSON)
                        .build()
                    "/live-voice/conversation" -> {
                        val payload = events.joinToString("\n", postfix = "\n")
                        // First 512 bytes (the scripted events) flush immediately; trailing `alive` lines keep the stream open during screenshot capture.
                        val keepalive = """{"kind":"alive"}""" + "\n"
                        val body = Buffer().writeUtf8(payload + keepalive.repeat(250))
                        MockResponse.Builder()
                            .code(200)
                            .addHeader("content-type", "application/x-ndjson")
                            .throttleBody(bytesPerPeriod = 512, period = 2, unit = TimeUnit.SECONDS)
                            .body(body)
                            .build()
                    }
                    "/live-voice/input" -> MockResponse.Builder()
                        .code(200)
                        .addHeader("content-type", "application/json")
                        .body("""{"taken":"taken"}""")
                        .build()
                    "/live-voice/screen" -> MockResponse(code = 204)
                    "/live-voice/end" -> {
                        streamHold.countDown()
                        MockResponse(code = 204)
                    }
                    else -> MockResponse(code = 404)
                }
            },
        )
    }

    private fun withPluginSettings(): MadeUpLife {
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
                        .body(INFO_JSON)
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
        val INFO_JSON = """{"id":"gemini-live","name":"Gemini Live","appearance":{"symbol":"wave","accent":"#8AB4F8"}}"""
        val VOICES_JSON = """
            {
              "voices": [
                {"id":"aoede","name":"Aoede","detail":"Light and relaxed"},
                {"id":"charon","name":"Charon","detail":"Steady and low"},
                {"id":"puck","name":"Puck","detail":"Upbeat"}
              ]
            }
        """.trimIndent()
        val PLUGINS_JSON = """
            [
              {
                "id": "gemini-live",
                "name": "Gemini Live",
                "description": "Talk with Life out loud.",
                "appearance": {"symbol": "wave", "accent": "#8AB4F8"},
                "isEnabled": true,
                "isPendingApproval": false
              },
              {
                "id": "notes-sync",
                "name": "Notes Sync",
                "description": "Syncs external notes into Life.",
                "appearance": {"symbol": "doc", "accent": "#9AA8EC"},
                "isEnabled": false,
                "isPendingApproval": true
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
              },
              {
                "key": "plugin.gemini-live.language",
                "label": "Language",
                "section": "plugins",
                "control": {"kind": "text"},
                "value": "Automatic",
                "default": "Automatic",
                "isChanged": false
              },
              {
                "key": "plugin.gemini-live.speed",
                "label": "Speed",
                "section": "plugins",
                "control": {"kind": "pills"},
                "choices": [
                  {"label": "Slower", "value": "Slower"},
                  {"label": "Normal", "value": "Normal"},
                  {"label": "Faster", "value": "Faster"},
                  {"label": "Fastest", "value": "Fastest"}
                ],
                "value": "Normal",
                "default": "Normal",
                "isChanged": false
              },
              {
                "key": "plugin.gemini-live.softTicks",
                "label": "Soft ticks",
                "section": "plugins",
                "control": {"kind": "switch"},
                "value": true,
                "default": true,
                "isChanged": false
              }
            ]
        """.trimIndent()
    }
}
