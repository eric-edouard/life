package com.ericedouard.life.messaging

import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.VoiceNoteWords
import com.ericedouard.life.connector.readVoiceNoteTranscript
import java.io.File
import java.time.Instant
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests for Order M2 (A223 voice notes + A224 documents). */
class VoiceNoteTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val client = MCPClient(store)
    private val api = { store.held?.let { LifeAPI(client, it.pairingId) } }

    @After fun stop() = life.close()

    @Test fun decodesVoiceStateAndToleratesUnknown() {
        val pending = json.decodeFromString<ChatMessage.Voice>("""{"state":"pending","transcript":null,"durationMs":null}""")
        assertEquals(ChatMessage.Voice.State.PENDING, pending.state)
        assertNull(pending.transcript)
        assertNull(pending.durationMs)

        val ready = json.decodeFromString<ChatMessage.Voice>("""{"state":"ready","transcript":"Hi there","durationMs":4200}""")
        assertEquals(ChatMessage.Voice.State.READY, ready.state)
        assertEquals("Hi there", ready.transcript)
        assertEquals(4200L, ready.durationMs)

        val noSpeech = json.decodeFromString<ChatMessage.Voice>("""{"state":"no_speech"}""")
        assertEquals(ChatMessage.Voice.State.NO_SPEECH, noSpeech.state)

        val unknown = json.decodeFromString<ChatMessage.Voice>("""{"state":"brand_new_future_state"}""")
        assertEquals(ChatMessage.Voice.State.UNKNOWN, unknown.state)
    }

    @Test fun decodesReadVoiceNoteTranscriptFixtureAndCallsTool() = runBlocking {
        val fixture = File("../../../fixtures/wire/life/read_voice_note_transcript.json").readText()
        life.answer = { tool ->
            assertEquals("read_voice_note_transcript", tool)
            fixture
        }
        val decoded = api()!!.readVoiceNoteTranscript("msg:whatsapp|5550001/1")
        assertEquals(1000L, decoded.durationMs)
        assertEquals(2, decoded.words.size)
        val ranges = TimedWords.ranges(decoded.words, decoded.text)!!
        assertEquals(listOf(0..6, 8..10), ranges)
    }

    @Test fun timedWordsRangesSkipsLeadingWhitespaceAndRejectsMismatch() {
        val words = listOf(listOf(0L, 400L, 5L), listOf(420L, 800L, 6L))
        val text = "Hello world"
        val ranges = TimedWords.ranges(words, text)!!
        assertEquals("Hello", text.substring(ranges[0].first, ranges[0].last + 1))
        assertEquals("world", text.substring(ranges[1].first, ranges[1].last + 1))

        assertNull("empty words", TimedWords.ranges(emptyList(), text))
        assertNull("length mismatch", TimedWords.ranges(listOf(listOf(0L, 400L, 4L)), text))
        assertNull("bad tuple", TimedWords.ranges(listOf(listOf(0L, 400L)), text))
        assertNull("negative length", TimedWords.ranges(listOf(listOf(0L, 400L, -1L)), text))
    }

    @Test fun spokenIndexAndSeekSecondsFollowHeardPosition() {
        val words = listOf(listOf(200L, 500L, 5L), listOf(600L, 1100L, 6L), listOf(1300L, 1800L, 4L))
        assertNull(TimedWords.spokenIndex(words, 0L))
        assertNull(TimedWords.spokenIndex(words, 199L))
        assertEquals(0, TimedWords.spokenIndex(words, 200L))
        assertEquals(0, TimedWords.spokenIndex(words, 599L))
        assertEquals(1, TimedWords.spokenIndex(words, 600L))
        assertEquals(2, TimedWords.spokenIndex(words, 5000L))

        assertEquals(0.2, TimedWords.seekSeconds(words, 0)!!, 0.0001)
        assertEquals(1.3, TimedWords.seekSeconds(words, 2)!!, 0.0001)
        assertNull(TimedWords.seekSeconds(words, 3))
        assertEquals(0.0, TimedWords.seekSeconds(listOf(listOf(-50L, 100L, 2L)), 0)!!, 0.0001)
    }

    @Test fun waitingLabelAndIsComingMatchSwiftVoiceNoteBubble() {
        assertTrue(VoiceNoteState.isComing(null))
        assertTrue(VoiceNoteState.isComing(ChatMessage.Voice.State.PENDING))
        assertTrue(VoiceNoteState.isComing(ChatMessage.Voice.State.UNKNOWN))
        assertEquals("Transcribing…", VoiceNoteState.waitingLabel(ChatMessage.Voice.State.PENDING))

        assertFalse(VoiceNoteState.isComing(ChatMessage.Voice.State.NO_SPEECH))
        assertEquals("Nothing said", VoiceNoteState.waitingLabel(ChatMessage.Voice.State.NO_SPEECH))

        assertFalse(VoiceNoteState.isComing(ChatMessage.Voice.State.FAILED))
        assertEquals("No transcript", VoiceNoteState.waitingLabel(ChatMessage.Voice.State.FAILED))
        assertEquals("No transcript", VoiceNoteState.waitingLabel(ChatMessage.Voice.State.UNAVAILABLE))
        assertEquals("No transcript", VoiceNoteState.waitingLabel(ChatMessage.Voice.State.NOT_TRANSCRIBED))
        assertEquals("No transcript", VoiceNoteState.waitingLabel(ChatMessage.Voice.State.READY))
    }

    @Test fun clockTextShowsElapsedWhenCurrentLengthWhenIdleOrFallback() {
        assertEquals("Voice message", VoiceNoteState.clockText(isCurrent = false, heardSeconds = 0.0, durationMs = 0L))
        assertEquals("0:42", VoiceNoteState.clockText(isCurrent = false, heardSeconds = 0.0, durationMs = 42_000L))
        assertEquals("1:05", VoiceNoteState.clockText(isCurrent = false, heardSeconds = 0.0, durationMs = 65_000L))
        assertEquals("0:07", VoiceNoteState.clockText(isCurrent = true, heardSeconds = 7.8, durationMs = 42_000L))
        assertEquals("0:00", VoiceNoteState.clockText(isCurrent = true, heardSeconds = -1.5, durationMs = 0L))
    }

    @Test fun transcriptCacheCachesPerMessageAndDropsOnPairingChange() = runBlocking {
        var calls = 0
        val cache = VoiceNoteTranscriptCache(api = api) { _, _ ->
            calls++
            VoiceNoteWords("Hi", listOf(listOf(0L, 300L, 2L)), 300L)
        }
        assertEquals(listOf(listOf(0L, 300L, 2L)), cache.words("m1"))
        assertEquals(listOf(listOf(0L, 300L, 2L)), cache.words("m1"))
        assertEquals("cached hit must not refetch", 1, calls)

        // Pairing change clears cache so another Life's timings never leak.
        store.held = store.held!!.copy(pairingId = "pair-other")
        assertEquals(listOf(listOf(0L, 300L, 2L)), cache.words("m1"))
        assertEquals(2, calls)

        cache.forget()
        assertEquals(listOf(listOf(0L, 300L, 2L)), cache.words("m1"))
        assertEquals(3, calls)
    }

    @Test fun textWordsOmitsVoicePlaceholderWhileKeepingCaptionText() {
        val voiceOnly = ChatMessage(
            id = "m1",
            chat = "chat:whatsapp|5550001@s.whatsapp.net",
            at = Instant.parse("2026-12-24T12:00:00Z"),
            kind = "voice",
            files = listOf(ChatMessage.File(kind = "voice", token = "cf_tok")),
            voice = ChatMessage.Voice(state = ChatMessage.Voice.State.READY, transcript = "On my way"),
        )
        assertNull(voiceOnly.textWords)

        val voiceWithText = voiceOnly.copy(text = "Listen to this")
        assertEquals("Listen to this", voiceWithText.textWords)
    }

    @Test fun competingVoiceNoteDownloadsNeverInterruptNewerTap() {
        val coordinator = VoiceNotePlayCoordinator()
        var stops = 0
        val attemptA = coordinator.claim { stops++ }
        assertTrue(coordinator.isOwner(attemptA))

        // User taps B while A is still downloading.
        val attemptB = coordinator.claim { stops++ }
        assertEquals(2, stops)
        assertFalse("A must be superseded as soon as B is tapped", coordinator.isOwner(attemptA))
        assertTrue("B must own playback when it finishes first", coordinator.isOwner(attemptB))

        // A finishes downloading late: ownership check rejects it so B is never interrupted.
        assertFalse(coordinator.isOwner(attemptA))
    }

    @Test fun idleVoiceNoteWithoutDurationNeverBorrowsAnotherRecordingsLength() {
        val idle = VoiceNoteState.measuredDurationMs(durationMs = 0L, isCurrent = false, playerDurationSeconds = 42.0)
        assertEquals(0L, idle)
        assertEquals("Voice message", VoiceNoteState.clockText(isCurrent = false, heardSeconds = 0.0, durationMs = idle))

        val active = VoiceNoteState.measuredDurationMs(durationMs = 0L, isCurrent = true, playerDurationSeconds = 42.0)
        assertEquals(42_000L, active)
    }
}
