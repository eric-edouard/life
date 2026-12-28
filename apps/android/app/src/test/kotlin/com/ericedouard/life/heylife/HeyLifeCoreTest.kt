package com.ericedouard.life.heylife

import com.ericedouard.life.spokenask.*

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeError
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.time.Instant
import java.util.Collections
import java.util.concurrent.Executors
import kotlinx.coroutines.runBlocking
import com.ericedouard.life.signedVoice
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM unit tests for Order V5a: API wire contract, structured 503s, session guards, quiet window, #5390 cues, #5494 silent lines, #5380 stop. */
class HeyLifeCoreTest {
    private val threads = Executors.newCachedThreadPool()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val requests: MutableList<Req> = Collections.synchronizedList(mutableListOf())
    @Volatile private var nextStatus = 200
    @Volatile private var nextJson = """{"text":"Check Birch invoice","words":[{"text":"Check","start":0.0,"end":0.3}]}"""

    private data class Req(val path: String, val query: String?, val contentType: String?, val body: ByteArray)

    init {
        server.createContext("/voice/dictation") { ex ->
            requests += Req(
                path = ex.requestURI.path,
                query = ex.requestURI.rawQuery,
                contentType = ex.requestHeaders.getFirst("Content-Type"),
                body = ex.requestBody.readBytes(),
            )
            if (ex.requestHeaders.getFirst("authorization") != "Bearer $TOKEN") ex.answer(401)
            else ex.answer(nextStatus, nextJson)
        }
        server.executor = threads
        server.start()
    }

    @After fun stop() {
        server.stop(0)
        threads.shutdown()
    }

    private fun api() = HeyLifeAPI(Pairing("http://127.0.0.1:${server.address.port}/voice/", TOKEN), signedVoice(TOKEN))

    @Test fun apiSendsOggParsesStructured503AndRejectsInvalidAudio() = runBlocking<Unit> {
        val client = api()
        val ogg = byteArrayOf(0x4F, 0x67, 0x67, 0x53)
        val from = Instant.parse("2026-12-25T10:00:00Z")
        val to = Instant.parse("2026-12-25T10:00:04Z")

        val preview = client.words(ogg, from, to, isContinuation = true)
        assertEquals("Check Birch invoice", preview.text)
        val req1 = requests.last()
        assertEquals("/voice/dictation/hey-life", req1.path)
        assertTrue(req1.query!!.contains("continuation=1"))
        assertTrue(req1.contentType!!.startsWith("audio/ogg"))
        assertArrayEquals(ogg, req1.body)

        nextJson = """{"text":"Send Cedar draft","isPartlyUnconfirmed":true}"""
        val verified = client.verifiedWords(ogg, from, to, isContinuation = false)
        assertEquals("Send Cedar draft", verified.text)
        assertEquals(true, verified.isPartlyUnconfirmed)
        val req2 = requests.last()
        assertEquals("/voice/dictation/hey-life/verified", req2.path)
        assertTrue(req2.query!!.contains("partlyUnconfirmed=1"))
        assertFalse(req2.query!!.contains("continuation=1"))

        // Structured HTTP 503 preserves `error` code (`held`, `transcription_off`, `identity_busy`).
        for (code in listOf("held", "transcription_off", "identity_busy")) {
            nextStatus = 503
            nextJson = """{"error":"$code","message":"Busy right now ($code)."}"""
            var caught: HeyLifeServerError? = null
            try {
                client.verifiedWords(ogg, from, to)
            } catch (e: HeyLifeServerError) {
                caught = e
            }
            assertNotNull("Expected HeyLifeServerError for $code", caught)
            assertEquals(503, caught!!.status)
            assertEquals(code, caught.code)
            assertEquals("Busy right now ($code).", caught.message)
        }
        nextStatus = 200

        val before = requests.size
        var rejectedEmpty = false
        try {
            client.words(ByteArray(0), from, to)
        } catch (_: LifeError.Failed) {
            rejectedEmpty = true
        }
        var rejectedBig = false
        try {
            client.verifiedWords(ByteArray(HeyLifeAPI.MOST_BYTES + 1), from, to)
        } catch (_: LifeError.Failed) {
            rejectedBig = true
        }
        assertTrue(rejectedEmpty && rejectedBig)
        assertEquals("invalid payloads must not hit network", before, requests.size)
    }

    @Test fun wakeDedupPreRollQuietFrameEndJoinsCapCancelAndPairingIsolation() {
        val session = HeyLifeSession()
        assertEquals(HeyLifeCheckMode.WAKE, session.checkMode)

        val first = session.onWake("pair-birch", wakeStartMs = 1_000L, wakeEndMs = 1_500L, joinGapMs = 15_000L)!!
        assertEquals(SpokenAskState.idOf(1_000L), first.id)
        // Duplicate wake within 500 ms returns the exact same ask.
        val dup = session.onWake("pair-birch", wakeStartMs = 1_400L, wakeEndMs = 1_800L)!!
        assertEquals(first.id, dup.id)

        // Pre-roll frames before wakeStartMs are ignored.
        assertFalse(session.onSpeechFrame(nowMs = 500L, isVoice = true, frameMs = 400L))
        assertFalse(session.onSpeechFrame(nowMs = 900L, isVoice = false, frameMs = 2_000L))

        // Ongoing voice extends joinsUntilMs; out-of-order older frame keeps lastVoiceMs monotonic.
        assertFalse(session.onSpeechFrame(nowMs = 2_000L, isVoice = true, frameMs = 500L))
        assertEquals(17_500L, session.state!!.joinsUntilMs)
        assertFalse(session.onSpeechFrame(nowMs = 1_600L, isVoice = true, frameMs = 100L))
        // Frame end: (3_500 + 100) - 2_500 = 1_100 ms < 1_200 ms -> still listening.
        assertFalse(session.onSpeechFrame(nowMs = 3_500L, isVoice = false, frameMs = 100L))
        // Frame end: (3_600 + 100) - 2_500 = 1_200 ms >= 1_200 ms -> ends turn into Transcribing.
        assertTrue(session.onSpeechFrame(nowMs = 3_600L, isVoice = false, frameMs = 100L))
        assertEquals(SpokenAskState.Phase.Transcribing, session.state!!.phase)

        // Unsent asks cannot be stopped via beginStop; cancel clears state completely.
        assertFalse(session.beginStop(first.id, "pair-birch"))
        assertTrue(session.cancel())
        assertNull(session.state)

        // 120 s listening cap forces Transcribing and closes continuation window.
        val capped = session.onWake("pair-birch", wakeStartMs = 10_000L, wakeEndMs = 10_500L)!!
        assertTrue(session.onSpeechFrame(nowMs = 10_000L + SpokenAskState.LONGEST_LISTENING_MS, isVoice = true, frameMs = 100L))
        assertEquals(SpokenAskState.Phase.Transcribing, session.state!!.phase)
        assertFalse(session.state!!.acceptsContinuation)

        // Pairing change immediately clears active state and stop progress.
        session.onVerdict(capped.id, HeyLifeVerified("Check notes"), "pair-birch")
        assertTrue(session.beginStop(capped.id, "pair-birch"))
        session.onPairingChanged("pair-oakridge")
        assertNull(session.state)
        assertNull(session.stopState(capped.id))
    }

    @Test fun verdictNullStaysTranscribingAndLateAskIdsAreIgnored() {
        assertEquals(HeyLifeCheckMode.WAKE, HeyLifeCheckMode.of(null))
        assertEquals(HeyLifeCheckMode.WAKE, HeyLifeCheckMode.of("future_mode"))
        assertEquals(HeyLifeCheckMode.EVERYTHING, HeyLifeCheckMode.of("everything"))

        val session = HeyLifeSession()
        val first = session.onWake("pair-maple", 10_000L, 10_500L)!!

        // Unverified / null verdict skips auto-send and leaves ask in Transcribing (NOT WakeRefused).
        assertNull(session.onVerdict(first.id, HeyLifeVerified(text = null, why = "short_greeting"), "pair-maple"))
        assertEquals(SpokenAskState.Phase.Transcribing, session.state!!.phase)

        assertEquals(HeyLifeWait.Recording, session.state?.waitingOn)
        assertTrue(session.resumeListening(first.id, 11_000L, 200L, "pair-maple"))
        assertNull(session.state?.waitingOn)

        // Server verdict is trusted authoritatively (no redundant local isPartlyUnconfirmed re-filtering).
        val kept = session.onVerdict(first.id, HeyLifeVerified("Message Cedar", isPartlyUnconfirmed = true), "pair-maple")
        assertEquals("Message Cedar", kept)
        assertTrue(session.state!!.isPartlyUnconfirmed)

        // Start a newer wake; late callbacks carrying the old askId must be ignored completely.
        val second = session.onWake("pair-maple", 20_000L, 20_500L)!!
        session.onWords(first.id, "Stale words")
        assertNull(session.state!!.words)
        assertNull(session.onVerdict(first.id, HeyLifeVerified("Stale verdict"), "pair-maple"))
        assertNull(session.state!!.sent)
        session.onSendHeld(first.id, "stale hold", "pair-maple")
        assertNull(session.state!!.sendHeld)
        session.onAnswering(first.id, entry = 7, step = "Stale", pairingId = "pair-maple")
        assertEquals(SpokenAskState.Phase.Listening, session.state!!.phase)
        session.onAnswered(first.id, entry = 7, firstLine = "Stale", pairingId = "pair-maple")
        assertEquals(SpokenAskState.Phase.Listening, session.state!!.phase)
        session.onEntryEnded(first.id, entry = 7, line = "Stale", pairingId = "pair-maple")
        assertEquals(SpokenAskState.Phase.Listening, session.state!!.phase)
        session.onEnded(first.id, HeyLifeEnd.NoNews, pairingId = "pair-maple")
        assertEquals(SpokenAskState.Phase.Listening, session.state!!.phase)

        // Final ask rejects subsequent mutations even with the matching askId.
        session.onAnswered(second.id, entry = 8, firstLine = "Done", pairingId = "pair-maple")
        session.onEnded(second.id, HeyLifeEnd.TranscriptionOff, pairingId = "pair-maple")
        assertEquals(SpokenAskState.Phase.Answered(8, "Done"), session.state!!.phase)
    }

    @Test fun stopAcceptedRequestTracksProgressFailureAndServerStopped() {
        val session = HeyLifeSession()
        val ask = session.onWake("pair-birch", 5_000L, 5_500L)!!
        // Unsent Listening/Transcribing cannot be stopped.
        assertFalse(session.beginStop(ask.id, "pair-birch"))
        session.onVerdict(ask.id, HeyLifeVerified("Draft note"), "pair-birch")
        session.onAnswering(ask.id, entry = 42, step = "Thinking", pairingId = "pair-birch")
        assertFalse("sent ask cannot be cancelled via X", session.cancel())

        assertTrue(session.beginStop(ask.id, "pair-birch"))
        assertFalse("duplicate stop ignored", session.beginStop(ask.id, "pair-birch"))
        assertEquals(HeyLifeStopState.Stopping, session.stopState(ask.id))

        session.onStopReply(ask.id, done = false, why = "Already finished.", pairingId = "pair-birch")
        assertEquals(HeyLifeStopState.Failed("Already finished."), session.stopState(ask.id))

        session.onEntryEnded(ask.id, entry = 42, line = HeyLifeAPI.SERVER_STOPPED_MESSAGE, pairingId = "pair-birch")
        assertNull("settled entry clears stop state", session.stopState(ask.id))
        assertEquals(null, HeyLifeCueRouter.kindFor(session.state!!))
    }

    @Test fun cueRouterCoversFourCuesRecordingSendHeldMainSilenceAndAllSilentRefusals() {
        val router = HeyLifeCueRouter()
        val base = SpokenAskState(id = "ask-1", wakeStartMs = 0L, wakeEndMs = 500L, joinsUntilMs = 15_500L)
        val bg = HeyLifeCueRouter.Context(isOnMainScreen = false)

        // Four distinct cues, each played once per (askId, kind).
        assertEquals(HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.WAKE), router.follow(base, bg))
        assertEquals(HeyLifeCueRouter.Output.Silent, router.follow(base, bg))
        assertEquals(
            HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.SENT),
            router.follow(base.copy(phase = SpokenAskState.Phase.Answering(1)), bg),
        )
        assertEquals(
            HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.ANSWERED),
            router.follow(base.copy(phase = SpokenAskState.Phase.Answered(1, "Done")), bg),
        )
        assertEquals(
            HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.FAILURE),
            router.follow(base.copy(phase = SpokenAskState.Phase.Ended(HeyLifeEnd.TranscriptionOff)), bg),
        )

        // Recording mode suppresses both background sound and fallback notification wake sound.
        val rec = HeyLifeCueRouter.Context(isRecording = true)
        assertEquals(HeyLifeCueRouter.Output.Silent, HeyLifeCueRouter().follow(base, rec))
        assertFalse(HeyLifeCueRouter().shouldAttachWakeSound(base, isFirst = true, isInForeground = false, context = rec))

        // sendHeld waiting/stopped lines stay silent; real send errors emit FAILURE.
        assertNull(HeyLifeCueRouter.kindFor(base.copy(sent = "hi", sendHeld = "Waiting for a connection")))
        assertNull(HeyLifeCueRouter.kindFor(base.copy(phase = SpokenAskState.Phase.Transcribing, sent = "hi", sendHeld = "Stopped")))
        assertEquals(
            HeyLifeCueRouter.Kind.FAILURE,
            HeyLifeCueRouter.kindFor(base.copy(sent = "hi", sendHeld = "Your computer refused that.")),
        )

        // Fallback notification wake sound claims WAKE once and suppresses in foreground/quiet.
        val wakeRouter = HeyLifeCueRouter()
        assertFalse(wakeRouter.shouldAttachWakeSound(base, isFirst = true, isInForeground = true, context = bg))
        assertFalse(wakeRouter.shouldAttachWakeSound(base, isFirst = true, isInForeground = false, context = HeyLifeCueRouter.Context(isQuiet = true)))
        assertTrue(wakeRouter.shouldAttachWakeSound(base, isFirst = true, isInForeground = false, context = bg))
        assertFalse(wakeRouter.shouldAttachWakeSound(base, isFirst = true, isInForeground = false, context = bg))

        // Main-screen feedback uses haptics only; sent != null failure stays silent on main screen.
        val main = HeyLifeCueRouter.Context(isOnMainScreen = true)
        assertEquals(HeyLifeCueRouter.Output.PlayHaptic(HeyLifeCueRouter.Haptic.LIGHT), HeyLifeCueRouter().follow(base, main))
        assertEquals(
            HeyLifeCueRouter.Output.Silent,
            HeyLifeCueRouter().follow(base.copy(phase = SpokenAskState.Phase.Answered(2)), main),
        )
        assertEquals(
            HeyLifeCueRouter.Output.PlayHaptic(HeyLifeCueRouter.Haptic.ERROR),
            HeyLifeCueRouter().follow(base.copy(phase = SpokenAskState.Phase.Ended(HeyLifeEnd.NoNews)), main),
        )
        assertEquals(
            HeyLifeCueRouter.Output.Silent,
            HeyLifeCueRouter().follow(base.copy(sent = "hi", sendHeld = "Failed to send."), main),
        )

        // All 8 #5494 refusal lines, 2 stop lines, and 2 calm wake-dismissal lines stay silent; real failures play FAILURE.
        assertEquals(12, HeyLifeCueRouter.nonFailureEntryLines.size)
        for (line in HeyLifeCueRouter.nonFailureEntryLines) {
            val ended = base.copy(phase = SpokenAskState.Phase.EntryEnded(9, line, canContinue = false))
            assertNull("Must stay silent: $line", HeyLifeCueRouter.kindFor(ended))
        }
        assertNull(HeyLifeCueRouter.kindFor(base.copy(phase = SpokenAskState.Phase.Ended(HeyLifeEnd.SpokenCancelled))))
        val smartQuoteVariant = base.copy(
            phase = SpokenAskState.Phase.EntryEnded(9, "That wasn't your voice, so Life did nothing.", canContinue = false),
        )
        assertNull(HeyLifeCueRouter.kindFor(smartQuoteVariant))
        assertEquals(
            HeyLifeCueRouter.Kind.FAILURE,
            HeyLifeCueRouter.kindFor(base.copy(phase = SpokenAskState.Phase.EntryEnded(9, "Something broke.", canContinue = true))),
        )
        assertNotNull(HeyLifeCueRouter.kindFor(base.copy(phase = SpokenAskState.Phase.Ended(HeyLifeEnd.TranscriptionOff))))
        assertNull(HeyLifeCueRouter.kindFor(base.copy(phase = SpokenAskState.Phase.Ended(HeyLifeEnd.Offline))))
    }

    private companion object {
        const val TOKEN = "test-heylife-token"
    }
}
