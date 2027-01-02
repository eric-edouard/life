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
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import mockwebserver3.MockResponse
import okio.Buffer
import org.junit.After
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Live voice composer and Settings pictures in light, dark, and large text:
 * rest, typed, live with his words, live with Life's words, muted, Plugins area, Live voice page, key, and voice list.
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

    @Test fun needsAKey() = picture(
        "live-voice-needs-key",
        "Live voice ended for want of a key, after its page was opened and left",
        "Why it ended, over Add key and Dismiss, and the field at rest: no live bar.",
        Light,
        Dark,
        LargeText,
        life = {
            withLiveVoice(
                events = listOf(
                    """{"kind":"ended","reason":"failed","message":"Live voice needs your Google key.","setup":"missing_key","provider":"gemini"}""",
                ),
                isReady = false,
            )
        },
    ) {
        tapIcon("Talk with Life")
        tap("Add key")
        see("Get a key from Google")
        back()
        see("Live voice needs your Google key.")
        see("Add key")
        seeIcon("Dictate")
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
        "Plugins list showing one that is on, plus a plugin pending approval.",
        place = "plugins",
        Light,
        Dark,
        LargeText,
        life = { withPlugins() },
    ) {
        see("Tide times")
        see("Waiting for approval")
    }

    @Test fun settingsPage() = at(
        "live-voice-settings",
        "Settings Live voice page",
        "The wave, who he talks with, Voice, Language, Speed, Soft ticks, and the keys on his computer.",
        place = "pendant/live-voice",
        Light,
        Dark,
        LargeText,
        life = { withVoices(on = "gemini", keys = setOf("gemini")) },
    ) {
        see("ChatGPT")
        see("Aoede")
        scrollTo("Soft ticks")
        scrollTo("Google key")
    }

    @Test fun settingsWithoutKey() = at(
        "live-voice-settings-none",
        "Settings Live voice page before any key",
        "What it is, and one row for each voice he can add a key for.",
        place = "pendant/live-voice",
        Light,
        Dark,
        LargeText,
        life = { withVoices(on = null, keys = emptySet()) },
    ) {
        see("Add your OpenAI key")
        see("Add your Google key")
    }

    @Test fun addKey() = at(
        "live-voice-key",
        "Settings adding a live voice key",
        "Who bills and hears him, a hidden field for the key, Save, and where to get one.",
        place = "pendant/live-voice",
        Light,
        Dark,
        LargeText,
        life = { withVoices(on = null, keys = emptySet()) },
    ) {
        tap("Add your OpenAI key")
        see("Get a key from OpenAI")
    }

    @Test fun voiceList() = at(
        "live-voice-voice-list",
        "Settings voice list",
        "Voices that name no language, gender or pitch: no language button and no filters, play buttons for Aoede, Charon, and Puck, and a tick on Aoede.",
        place = "pendant/live-voice",
        Light,
        Dark,
        LargeText,
        life = { withVoices(on = "gemini", keys = setOf("gemini")) },
    ) {
        scrollTo("Voice")
        tap("Voice")
        see("Aoede")
        see("Light and relaxed")
        see("Charon")
        see("Puck")
    }

    /** `isReady`: false for a computer that turns out to lack something once he starts to talk. */
    private fun withLiveVoice(events: List<String> = emptyList(), isReady: Boolean = true): MadeUpLife {
        val streamHold = CountDownLatch(1)
        val hasAsked = AtomicBoolean()
        return MadeUpLife(
            says = mapOf("read_life_conversation" to MadeUpDay.thread),
            liveVoice = { request ->
                when (request.url.encodedPath) {
                    "/live-voice" -> if (!isReady && hasAsked.get()) MockResponse(code = 204) else MockResponse.Builder()
                        .code(200)
                        .addHeader("content-type", "application/json")
                        .body(INFO_JSON)
                        .build()
                    "/live-voice/conversation" -> {
                        hasAsked.set(true)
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

    private fun withPlugins(): MadeUpLife {
        val settings = Json.parseToJsonElement(checkNotNull(MadeUpLife.fixture("read_settings"))).jsonObject
        val plugins = Json.parseToJsonElement(PLUGINS_JSON).jsonArray
        return MadeUpLife(
            says = mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_settings" to JsonObject(settings + ("plugins" to plugins)).toString(),
            ),
        )
    }

    private fun withVoices(on: String?, keys: Set<String>) = lifeWithVoices(on, keys, VOICES_JSON)

    private companion object {
        val INFO_JSON = """{"id":"gemini","name":"Gemini Live","appearance":{"symbol":"wave","accent":"#8AB4F8"}}"""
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
                "id": "tide-times",
                "name": "Tide times",
                "description": "High and low water near you.",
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
    }
}

/** A made-up Life that offers both live voices: `on` is the one he talks with, `keys` whose keys his computer has. */
internal fun lifeWithVoices(on: String?, keys: Set<String>, voices: String): MadeUpLife {
    val settings = Json.parseToJsonElement(checkNotNull(MadeUpLife.fixture("read_settings"))).jsonObject
    val providers = settings.getValue("liveVoice").jsonArray.map { row ->
        val provider = row.jsonObject
        val id = provider.getValue("id").jsonPrimitive.content
        JsonObject(provider + mapOf("hasKey" to JsonPrimitive(id in keys), "isOn" to JsonPrimitive(id == on)))
    }
    return MadeUpLife(
        says = mapOf(
            "read_life_conversation" to MadeUpDay.thread,
            "read_settings" to JsonObject(settings + ("liveVoice" to JsonArray(providers))).toString(),
        ),
        liveVoice = { request ->
            fun json(body: String) = MockResponse.Builder().code(200).addHeader("content-type", "application/json").body(body).build()
            when (request.url.encodedPath) {
                "/live-voice" -> if (on == null) MockResponse(code = 204) else json("""{"id":"$on","name":"Gemini Live","appearance":{"symbol":"wave","accent":"#8AB4F8"}}""")
                "/live-voice/voices" -> json(voices)
                else -> MockResponse(code = 204)
            }
        },
    )
}
