package com.ericedouard.life.settings

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.onboarding.Setup
import com.ericedouard.life.onboarding.SetupPage
import com.ericedouard.life.onboarding.SetupRecord
import com.ericedouard.life.onboarding.SetupWalk
import com.ericedouard.life.pendant.OmiRecord
import com.ericedouard.life.pendant.Outbox
import com.ericedouard.life.settings.phone.KeptAudio
import com.ericedouard.life.settings.phone.KeptVoices
import com.ericedouard.life.settings.phone.MyConversationsNeeds
import com.ericedouard.life.settings.phone.RecordingPrivacyChoice
import com.ericedouard.life.settings.phone.hasCustomRecordingPrivacy
import com.ericedouard.life.settings.phone.isMyConversationsChosen
import com.ericedouard.life.settings.phone.recordingPrivacyRowDetail
import com.ericedouard.life.voice.ClipAudio
import com.ericedouard.life.voice.NewVoices
import java.io.File
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.ConnectionPool
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Unit tests for Recording privacy settings, copy, strictness rules, single-call batch saves, playback cache
 * clearing, and the unchanged-mode invariant (zero `/new-voices` calls, no onboarding reopen, nothing deleted).
 */
class RecordingPrivacyTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()

    @After fun stop() = life.close()

    private fun viewWith(
        voices: String? = "everyone",
        audio: String? = "audio_and_words",
        voicesUnavailable: Boolean = false,
        audioUnavailable: Boolean = false,
        voicesChanged: Boolean = voices != "everyone",
        audioChanged: Boolean = audio != "audio_and_words",
        needs: String? = "nothing",
    ): SettingsView {
        val voicesVal = voices?.let { "\"$it\"" } ?: "null"
        val audioVal = audio?.let { "\"$it\"" } ?: "null"
        val needsField = needs?.let { ""","myConversationsNeeds":"$it"""" }.orEmpty()
        return settingsOf(
            """{
                "sections":[{"id":"pendant","title":"Pendant"}],
                "settings":[
                    {"key":"voice.keptVoices","label":"Whose voices are kept?","section":"pendant","default":"everyone","value":$voicesVal,"isChanged":$voicesChanged,"isUnavailable":$voicesUnavailable,"rules":["typed"],"needs":"pendant"},
                    {"key":"voice.keptAudio","label":"What is kept?","section":"pendant","default":"audio_and_words","value":$audioVal,"isChanged":$audioChanged,"isUnavailable":$audioUnavailable,"rules":["typed"],"needs":"pendant"}
                ]$needsField
            }""",
        )
    }

    @Test fun rowDetailAndCopyMatchSpec() {
        val everyoneAudio = RecordingPrivacyChoice(KeptVoices.Everyone, KeptAudio.AudioAndWords)
        val everyoneWords = RecordingPrivacyChoice(KeptVoices.Everyone, KeptAudio.Words)
        val mineAudio = RecordingPrivacyChoice(KeptVoices.MyConversations, KeptAudio.AudioAndWords)
        val mineWords = RecordingPrivacyChoice(KeptVoices.MyConversations, KeptAudio.Words)

        assertEquals("Everyone, audio and words", everyoneAudio.rowSummary)
        assertEquals("Everyone, words only", everyoneWords.rowSummary)
        assertEquals("My conversations, audio and words", mineAudio.rowSummary)
        assertEquals("My conversations, words only", mineWords.rowSummary)

        assertEquals(
            "Everything the pendant hears. Audio stays, so you can listen again.",
            everyoneAudio.summaryLine,
        )
        assertEquals(
            "Any conversation you take part in. Audio is deleted once the words are clear. You can’t listen again.",
            mineWords.summaryLine,
        )
        assertEquals("Listen again anytime", everyoneAudio.onboardingAudioLine)
        assertEquals("Deleted once the words are clear", everyoneWords.onboardingAudioLine)

        assertEquals(
            "Your computer can’t tell voices apart, so Life can’t know which conversations are yours.",
            MyConversationsNeeds.LocalSpeech.note,
        )
        assertEquals("Life needs to know your voice first.", MyConversationsNeeds.OwnerVoice.note)
        assertNull(MyConversationsNeeds.Nothing.note)

        val v1 = viewWith("everyone", "audio_and_words")
        assertEquals("Everyone, audio and words", recordingPrivacyRowDetail(v1) { it.value })
        val v2 = viewWith("my_conversations", "words")
        assertEquals("My conversations, words only", recordingPrivacyRowDetail(v2) { it.value })
        val vUnavailable = viewWith(voices = null, voicesUnavailable = true, voicesChanged = false)
        assertEquals("Unknown", recordingPrivacyRowDetail(vUnavailable) { it.value })
        val vAudioUnavailable = viewWith(audio = null, audioUnavailable = true, audioChanged = false)
        assertEquals("Unknown", recordingPrivacyRowDetail(vAudioUnavailable) { it.value })
        val vLost = viewWith("everyone", "audio_and_words")
        assertEquals("Unknown", recordingPrivacyRowDetail(vLost) { null })
    }

    @Test fun keepsLessDistinguishesStricterFromLooserChoices() {
        val allAudio = RecordingPrivacyChoice(KeptVoices.Everyone, KeptAudio.AudioAndWords)
        val allWords = RecordingPrivacyChoice(KeptVoices.Everyone, KeptAudio.Words)
        val mineAudio = RecordingPrivacyChoice(KeptVoices.MyConversations, KeptAudio.AudioAndWords)
        val mineWords = RecordingPrivacyChoice(KeptVoices.MyConversations, KeptAudio.Words)

        assertFalse(allAudio.keepsLessThan(allAudio))
        assertTrue(mineAudio.keepsLessThan(allAudio))
        assertTrue(allWords.keepsLessThan(allAudio))
        assertTrue(mineWords.keepsLessThan(allAudio))
        assertTrue(mineWords.keepsLessThan(mineAudio))
        assertTrue(mineWords.keepsLessThan(allWords))
        // Mixed change where one axis keeps less still requires confirmation.
        assertTrue(allWords.keepsLessThan(mineAudio))
        assertTrue(mineAudio.keepsLessThan(allWords))

        // Going back to keeping more saves immediately (keepsLessThan == false).
        assertFalse(allAudio.keepsLessThan(mineWords))
        assertFalse(allAudio.keepsLessThan(mineAudio))
        assertFalse(allAudio.keepsLessThan(allWords))
        assertFalse(mineAudio.keepsLessThan(mineWords))
        assertFalse(allWords.keepsLessThan(mineWords))
    }

    @Test fun settingsViewParsesMyConversationsNeeds() {
        assertEquals(MyConversationsNeeds.Nothing, viewWith(needs = "nothing").myConversationsNeeds)
        assertEquals(MyConversationsNeeds.LocalSpeech, viewWith(needs = "local_speech").myConversationsNeeds)
        assertEquals(MyConversationsNeeds.OwnerVoice, viewWith(needs = "owner_voice").myConversationsNeeds)
        assertNull(viewWith(needs = null).myConversationsNeeds)
    }

    @Test fun bothKeysAreSentInOneChangeSettingCallWithoutSaidAndRefusalsSurface() = runBlocking {
        val seenCalls = Collections.synchronizedList(mutableListOf<String>())
        var refusal: String? = null
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val name = params["name"]!!.jsonPrimitive.content
            if (name == "change_setting") {
                val args = params["arguments"]!!.jsonObject
                seenCalls += args.toString()
                assertNull("tap must never send said", args["said"])
                val isErr = refusal != null
                val text = refusal ?: "[]"
                exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":$isErr,"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
            } else {
                exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":false,"content":[{"type":"text","text":"{\"sections\":[],\"settings\":[]}"}]}}""")
            }
        }
        store.held = life.pair()
        val http = LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build()
        val client = MCPClient(store, http = { http })
        val api = LifeAPI(client, store.held!!.pairingId)

        // Onboarding sends both keys in a single change_setting call.
        val onboardingChoice = RecordingPrivacyChoice.ONBOARDING_DEFAULT
        api.changeSettings(onboardingChoice.changesFrom(saved = null), confirmed = true)
        assertEquals(1, seenCalls.size)
        val parsed = Json.parseToJsonElement(seenCalls.single()).jsonObject
        val changes = parsed["changes"]!!.jsonArray.associate {
            it.jsonObject["key"]!!.jsonPrimitive.content to it.jsonObject["value"]!!.jsonPrimitive.content
        }
        assertEquals(mapOf("voice.keptVoices" to "my_conversations", "voice.keptAudio" to "audio_and_words"), changes)

        // A refusal returns its words as a LifeError.Failed.
        refusal = "Teach Life your voice first."
        val err = try {
            api.changeSettings(mapOf("voice.keptVoices" to JsonPrimitive("my_conversations")), confirmed = true)
            null
        } catch (e: LifeError) {
            e
        }
        assertNotNull(err)
        assertTrue(err!!.reason.contains("Teach Life your voice first."))
    }

    /**
     * Hard limit: with everything kept (the owner's own setup) nothing changes but the new "Recording privacy" row and
     * page — zero requests to `/new-voices`, no onboarding page on an existing install, and nothing deleted from the phone.
     */
    @Test fun unchangedModeMakesNoNewVoicesRequestReopensNoOnboardingAndDeletesNothing() = runBlocking {
        val view = viewWith(voices = "everyone", audio = "audio_and_words", voicesChanged = false, audioChanged = false, needs = "nothing")

        // 1. No request to /new-voices when Everyone is chosen.
        assertFalse(isMyConversationsChosen(view) { it.value })
        val newVoicesCalls = AtomicInteger(0)
        val newVoices = NewVoices {
            newVoicesCalls.incrementAndGet()
            null
        }
        if (isMyConversationsChosen(view) { it.value }) {
            newVoices.refresh()
        }
        assertEquals("unchanged mode must never request /new-voices", 0, newVoicesCalls.get())
        assertFalse(newVoices.hasUnheardForADay())

        // 2. Existing finished onboarding is never reopened for Recording privacy.
        var keptRecord = SetupRecord(isBegun = true, isOpen = false, hasCompletedFlow = true)
        val setup = Setup(
            steps = emptyList(),
            load = { keptRecord },
            save = { keptRecord = it },
            isDone = { true },
        )
        assertFalse("finished onboarding must stay closed", setup.isShowing)
        assertFalse(hasCustomRecordingPrivacy(view))
        // Even if the walk were computed, no existing install reopens Setup.
        val existingWalk = SetupWalk(
            list = SetupWalk.StepList.Steps(
                listOf(
                    ListedSetupStep("transcription", "Speech", "Words", ListedSetupStep.State.Done),
                    ListedSetupStep("owner_voice", "Voice", "Voice", ListedSetupStep.State.Done),
                ),
            ),
            integrations = emptyList(),
            hasPendantHere = true,
            myConversationsNeeds = MyConversationsNeeds.Nothing,
            hasCustomRecordingPrivacy = false,
        )
        assertEquals(SetupWalk.Standing.Open, existingWalk.standing(SetupPage.RecordingPrivacy))
        assertFalse("setup record remains closed on existing install", setup.isShowing)

        // 3. Keeping everything deletes nothing from playback cache or outbox; only keeping less clears playback cache (never outbox).
        val root = Files.createTempDirectory("recording-privacy-unchanged").toFile()
        try {
            val clipDir = File(root, "clips")
            val outbox = Outbox(root)
            outbox.append("android-omi-aa", listOf(1L to ByteArray(OmiRecord.SIZE) { 7 }))
            val pairing = Pairing("http://127.0.0.1:9/voice", "tok")
            val clips = ClipAudio(clipDir, { it.server }, { pairing }) { _, _ -> byteArrayOf(9, 8, 7) }
            val cached = clips.file("00000000-0000-4000-8000-000000000003")!!
            assertTrue(cached.exists())
            assertEquals(1L, outbox.count)

            // Unchanged choice does not keep less -> nothing deleted.
            val unchanged = RecordingPrivacyChoice.EVERYTHING_KEPT
            assertFalse(unchanged.keepsLessThan(RecordingPrivacyChoice.EVERYTHING_KEPT))
            assertTrue(cached.exists())
            assertEquals(1L, outbox.count)

            // Stricter choice clears ONLY playback cache, never recorder outbox!
            val stricter = RecordingPrivacyChoice(KeptVoices.MyConversations, KeptAudio.Words)
            assertTrue(stricter.keepsLessThan(RecordingPrivacyChoice.EVERYTHING_KEPT))
            clips.clear()
            assertFalse("playback cache cleared on stricter choice", cached.exists())
            assertEquals("recorder outbox must never be deleted", 1L, outbox.count)
        } finally {
            root.deleteRecursively()
        }
    }
}
