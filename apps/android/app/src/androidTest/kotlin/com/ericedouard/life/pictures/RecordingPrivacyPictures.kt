package com.ericedouard.life.pictures

import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import com.ericedouard.life.App
import com.ericedouard.life.MainActivity
import com.ericedouard.life.Store
import com.ericedouard.life.evidence.EvidencePage
import com.ericedouard.life.onboarding.SetupPage
import com.ericedouard.life.onboarding.SetupRecord
import com.ericedouard.life.onboarding.SetupWalkCursor
import com.ericedouard.life.pendant.OmiFacts
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.shell.Page
import java.util.Base64
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Test

/**
 * Emulator screenshots of every Recording privacy screen and state (Light & Dark):
 * - Recording privacy in each choice (Everyone + Audio, My conversations + Audio, My conversations + Words only)
 * - Blocked by each `myConversationsNeeds` (`local_speech`, `owner_voice`)
 * - New voices with several lines (including an `isUnheard` line), one opened, empty, and the unheard health card
 * - Onboarding Recording privacy page
 * - Playback "Audio not kept" after 404
 */
class RecordingPrivacyPictures : Pictures() {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val store = Store.of(instrumentation.targetContext)

    @After fun cleanState() {
        store.pendant.recorder = null
        store.pendant.change { PendantStatus() }
        store.setup.record = SetupRecord(isBegun = true)
        store.setup.cursor = SetupWalkCursor()
    }

    @Test fun recordingPrivacyEveryone() = at(
        "recording-privacy-everyone",
        "Settings, Recording privacy (Everyone, audio and words)",
        "Default setup: Everyone and Audio and words, both conversations with sound waves.",
        "pendant/recording-privacy",
        Light, Dark,
        life = { lifeWithPrivacy(voices = "everyone", audio = "audio_and_words", needs = "nothing") },
    ) {
        seeSpoken("Lunch with Nadia")
        see("Everything the pendant hears.")
    }

    @Test fun recordingPrivacyMyConversations() = at(
        "recording-privacy-my-conversations",
        "Settings, Recording privacy (My conversations, audio and words)",
        "My conversations picked: second conversation says Deleted, with Use this setting button.",
        "pendant/recording-privacy",
        Light, Dark,
        life = { lifeWithPrivacy(voices = "everyone", audio = "audio_and_words", needs = "nothing") },
    ) {
        see("Whose voices are kept?")
        tap("My conversations")
        seeSpoken("deleted")
        scrollTo("Use this setting")
    }

    @Test fun recordingPrivacyWordsOnly() = at(
        "recording-privacy-words-only",
        "Settings, Recording privacy (My conversations, words only)",
        "My conversations + Words only: second conversation Deleted, sound waves flattened, Use this setting shown.",
        "pendant/recording-privacy",
        Light, Dark,
        life = { lifeWithPrivacy(voices = "everyone", audio = "audio_and_words", needs = "nothing") },
    ) {
        see("Whose voices are kept?")
        tap("My conversations")
        tap("Words only")
        see("Audio is deleted once the words are clear.")
        scrollTo("Use this setting")
    }

    @Test fun recordingPrivacyNeedsLocalSpeech() = at(
        "recording-privacy-needs-local-speech",
        "Settings, Recording privacy (local_speech)",
        "My conversations disabled with local_speech explanation.",
        "pendant/recording-privacy",
        Light, Dark,
        life = { lifeWithPrivacy(voices = "everyone", audio = "audio_and_words", needs = "local_speech") },
    ) {
        see("Your computer can’t tell voices apart")
    }

    @Test fun recordingPrivacyNeedsOwnerVoice() = at(
        "recording-privacy-needs-owner-voice",
        "Settings, Recording privacy (owner_voice)",
        "My conversations blocked until voice is taught, showing Life needs to know your voice first.",
        "pendant/recording-privacy",
        Light, Dark,
        life = { lifeWithPrivacy(voices = "everyone", audio = "audio_and_words", needs = "owner_voice") },
    ) {
        see("Life needs to know your voice first.")
    }

    @Test fun newVoicesList() = at(
        "new-voices-list",
        "Settings, New voices (several lines, including unheard)",
        "Waiting conversations with Today time, Deleted tomorrow, and an unheard conversation.",
        "pendant/new-voices",
        Light, Dark,
        life = { lifeWithNewVoices(SEVERAL_VOICES) },
    ) {
        see("Today 08:20")
        see("Life couldn’t check these voices yet.")
    }

    @Test fun newVoicesOpened() = at(
        "new-voices-opened",
        "Settings, New voices (one opened)",
        "Opened waiting voice with Who is this?, quoted words, Play, Keep, Delete now, and quiet note.",
        "pendant/new-voices",
        Light, Dark,
        life = { lifeWithNewVoices(SEVERAL_VOICES) },
    ) {
        see("Today 08:20")
        tapRow("Today 08:20")
        see("Who is this?")
        see("Is this seat taken?")
        see("Until then, Life doesn’t use what they said.")
    }

    @Test fun newVoicesEmpty() = at(
        "new-voices-empty",
        "Settings, New voices (empty)",
        "Empty state explaining voices from conversations without you show for 24 hours.",
        "pendant/new-voices",
        Light, Dark,
        life = { lifeWithNewVoices("""{"voices":[]}""") },
    ) {
        see("None waiting. Voices from conversations without you show here for 24 hours.")
    }

    @Test fun pendantRowsWithRecordingPrivacyAndNewVoices() {
        store.pendant.recorder = "C0:00:00:00:00:01"
        at(
            "recording-privacy-pendant-rows",
            "Settings, Pendant (Recording privacy and New voices rows)",
            "Settings › Pendant showing Recording privacy and New voices rows right under Speech to text.",
            "pendant",
            Light, Dark,
            life = { lifeWithNewVoices(SEVERAL_VOICES) },
        ) {
            see("Speech to text")
            scrollTo("New voices")
            see("3 waiting")
        }
    }

    @Test fun unheardHealthCard() = at(
        "pendant-unheard-health-card",
        "Settings, Pendant health card (unheard > 24h)",
        "Health alert card when oldest unheard voice ended over 24 hours ago, opening New voices.",
        "",
        Light, Dark,
        life = { lifeWithNewVoices(UNHEARD_OVER_A_DAY, cleanHealth = true) },
    ) {
        see("Life couldn’t check some voices for a day.")
    }

    @Test fun onboardingRecordingPrivacy() {
        store.pendant.recorder = "C0:00:00:00:00:01"
        picture(
            "onboarding-recording-privacy",
            "Onboarding, Recording privacy",
            "Whose voices should Life keep?, example, My conversations chosen, Keep the audio switch on, Continue.",
            Light, Dark,
            life = {
                store.pendant.change {
                    PendantStatus(omi = OmiFacts(copiedAt = System.currentTimeMillis() - 60_000L, storageFree = 0.9))
                }
                store.setup.record = SetupRecord(isBegun = true, isOpen = true)
                lifeForOnboarding()
            },
        ) {
            see("Start with the night")
            instrumentation.runOnMainSync {
                val activity = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).single() as MainActivity
                val setup = ViewModelProvider(activity)[App::class.java].setup
                setup.refresh()
                setup.leavePage(SetupPage.Health)
                setup.leavePage(SetupPage.Notifications)
                setup.leavePage(SetupPage.Place)
            }
            tap("Start with the night")
            see("Whose voices should Life keep?")
            see("Keep the audio")
            scrollTo("Continue")
        }
    }

    @Test fun playbackAudioNotKept() = picture(
        "playback-audio-not-kept",
        "Evidence, Audio not kept",
        "Words-only recording player after 404 on /transcripts/{jobId}/audio: Audio not kept, no retry.",
        Light, Dark,
        life = {
            MadeUpLife(
                says = mapOf(
                    "read_life_conversation" to MadeUpDay.thread,
                    "fetch $CONV_ID" to "Lunch with Nadia at Café Moinho.\n\nYou: Shall we eat outside?\nNadia: I’ll bring the bread.",
                ),
                voice = mapOf(
                    "/conversations/$CONV_ID" to """{"captureStartedAt":"2026-12-17T08:00:00.000Z","captureEndedAt":"2026-12-17T08:00:40.000Z","parts":[{"jobId":"$JOB_ID","segments":[[1797494400000,1797494440000]],"separatorMs":400}]}""",
                ),
            )
        },
    ) {
        see(MadeUpDay.WORKING)
        open(EvidencePage(CONV_ID))
        see("The recording")
        tapIcon("Play")
        see("Audio not kept")
    }

    private fun open(page: Page) = instrumentation.runOnMainSync {
        val activity = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).single() as MainActivity
        ViewModelProvider(activity)[App::class.java].pages.open(page)
    }

    private fun lifeWithPrivacy(voices: String, audio: String, needs: String): MadeUpLife =
        MadeUpLife(
            says = mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_settings" to settingsJson(voices = voices, audio = audio, needs = needs),
            ),
        )

    private fun lifeWithNewVoices(voicesJson: String, cleanHealth: Boolean = false): MadeUpLife {
        val b64 = Base64.getEncoder().encodeToString(byteArrayOf(0x4F, 0x67, 0x67, 0x53, 0, 2))
        val settings = if (cleanHealth) {
            val base = Json.parseToJsonElement(
                settingsJson(voices = "my_conversations", audio = "audio_and_words", needs = "nothing"),
            ).jsonObject
            JsonObject(base + mapOf("setupSteps" to JsonArray(emptyList()), "macSteps" to JsonArray(emptyList()))).toString()
        } else {
            settingsJson(voices = "my_conversations", audio = "audio_and_words", needs = "nothing")
        }
        return MadeUpLife(
            says = buildMap {
                put("read_life_conversation", MadeUpDay.thread)
                put("read_settings", settings)
                if (cleanHealth) put("read_integrations", "[]")
            },
            voice = mapOf(
                "/new-voices" to voicesJson,
                "/new-voices/$VOICE_1/clip" to """{"audio":"$b64","words":"Is this seat taken?"}""",
                "/new-voices/$VOICE_2/clip" to """{"audio":"$b64","words":null}""",
            ),
        )
    }

    private fun lifeForOnboarding(): MadeUpLife {
        val steps = listOf("power", "backup", "how_far_back", "agents", "google", "pendant", "transcription", "owner_voice", "messaging")
            .map { id ->
                buildJsonObject {
                    put("id", id)
                    put("label", id)
                    put("gain", "Works")
                    put("state", "done")
                }
            }
        val base = Json.parseToJsonElement(settingsJson(voices = "everyone", audio = "audio_and_words", needs = "nothing")).jsonObject
        val withSteps = JsonObject(base + ("setupSteps" to JsonArray(steps)))
        return MadeUpLife(
            says = mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_settings" to withSteps.toString(),
                "read_integrations" to "[]",
            ),
        )
    }

    private fun settingsJson(voices: String, audio: String, needs: String): String {
        val root = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val updatedRows = root.getValue("settings").jsonArray.map { element ->
            val obj = element.jsonObject
            when (obj["key"]) {
                JsonPrimitive("voice.keptVoices") -> JsonObject(
                    obj + mapOf(
                        "value" to JsonPrimitive(voices),
                        "isUnavailable" to JsonPrimitive(false),
                        "isChanged" to JsonPrimitive(voices != "everyone"),
                    ),
                )
                JsonPrimitive("voice.keptAudio") -> JsonObject(
                    obj + mapOf(
                        "value" to JsonPrimitive(audio),
                        "isUnavailable" to JsonPrimitive(false),
                        "isChanged" to JsonPrimitive(audio != "audio_and_words"),
                    ),
                )
                else -> element
            }
        }
        return JsonObject(
            root + mapOf(
                "settings" to JsonArray(updatedRows),
                "myConversationsNeeds" to JsonPrimitive(needs),
            ),
        ).toString()
    }

    private companion object {
        const val VOICE_1 = "00000000-0000-4000-8000-000000000011"
        const val VOICE_2 = "00000000-0000-4000-8000-000000000022"
        const val VOICE_3 = "00000000-0000-4000-8000-000000000033"
        const val CONV_ID = "00000000-0000-4000-8000-000000000001"
        const val JOB_ID = "00000000-0000-4000-8000-000000000003"

        val SEVERAL_VOICES = """
            {"voices":[
                {"id":"$VOICE_1","startedAt":"2026-12-17T08:20:00.000Z","endedAt":"2026-12-17T08:24:00.000Z","deletedAt":"2026-12-18T08:20:00.000Z","isUnheard":false},
                {"id":"$VOICE_2","startedAt":"2026-12-17T07:05:00.000Z","endedAt":"2026-12-17T07:09:00.000Z","deletedAt":"2026-12-18T07:05:00.000Z","isUnheard":false},
                {"id":"$VOICE_3","startedAt":"2026-12-16T07:15:00.000Z","endedAt":"2026-12-16T07:18:00.000Z","deletedAt":"2026-12-23T07:18:00.000Z","isUnheard":true}
            ]}
        """.trimIndent()

        val UNHEARD_OVER_A_DAY = """
            {"voices":[
                {"id":"$VOICE_3","startedAt":"2026-12-16T07:15:00.000Z","endedAt":"2026-12-16T07:18:00.000Z","deletedAt":"2026-12-23T07:18:00.000Z","isUnheard":true}
            ]}
        """.trimIndent()
    }
}
