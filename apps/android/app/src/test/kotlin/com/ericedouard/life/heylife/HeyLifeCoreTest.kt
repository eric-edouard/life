package com.ericedouard.life.heylife

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeError
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.time.Instant
import java.util.Collections
import java.util.concurrent.Executors
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM unit tests for Order V5a: API wire contract, session state machine, #5390 cues, #5494 silent lines, #5496 default, #5380 stop. */
class HeyLifeCoreTest {
    private val threads = Executors.newCachedThreadPool()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val requests: MutableList<Req> = Collections.synchronizedList(mutableListOf())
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
            else ex.answer(200, nextJson)
        }
        server.executor = threads
        server.start()
    }

    @After fun stop() {
        server.stop(0)
        threads.shutdown()
    }

    private fun api() = HeyLifeAPI(Pairing("http://127.0.0.1:${server.address.port}/voice/", TOKEN), OkHttpClient())

    @Test fun apiSendsOggAndVerificationQueryParametersAndRejectsInvalidAudio() = runBlocking<Unit> {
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

    @Test fun wakeDedupCapSpeechEndAndPairingIsolation() {
        val session = HeyLifeSession()
        assertEquals(HeyLifeCheckMode.WAKE, session.checkMode)

        val first = session.onWake("pair-birch", wakeStartMs = 1_000L, wakeEndMs = 1_500L)!!
        assertEquals(HeyLifeState.idOf(1_000L), first.id)
        // Duplicate wake within 500 ms returns the exact same ask.
        val dup = session.onWake("pair-birch", wakeStartMs = 1_400L, wakeEndMs = 1_800L)!!
        assertEquals(first.id, dup.id)

        // 500 ms spoken + 1200 ms quiet ends the turn.
        assertFalse(session.onSpeechFrame(nowMs = 2_000L, isVoice = true, frameMs = 500L))
        assertFalse(session.onSpeechFrame(nowMs = 3_000L, isVoice = false, frameMs = 100L))
        assertTrue(session.onSpeechFrame(nowMs = 3_700L, isVoice = false, frameMs = 100L))
        assertEquals(HeyLifeState.Phase.Transcribing, session.state!!.phase)

        // Pairing change immediately clears active state and stop progress.
        assertTrue(session.beginStop(first.id, "pair-birch"))
        session.onPairingChanged("pair-oakridge")
        assertNull(session.state)
        assertNull(session.stopState(first.id))
    }

    @Test fun checkModeDefaultWakeAllowsPartlyUnconfirmedWhileEverythingRefuses() {
        assertEquals(HeyLifeCheckMode.WAKE, HeyLifeCheckMode.of(null))
        assertEquals(HeyLifeCheckMode.WAKE, HeyLifeCheckMode.of("future_mode"))
        assertEquals(HeyLifeCheckMode.EVERYTHING, HeyLifeCheckMode.of("everything"))

        val wakeSession = HeyLifeSession(HeyLifeCheckMode.WAKE)
        wakeSession.onWake("pair-maple", 10_000L, 10_500L)
        val kept = wakeSession.onVerdict(HeyLifeVerified("Message Cedar", isPartlyUnconfirmed = true), "pair-maple")
        assertEquals("Message Cedar", kept)
        assertTrue(wakeSession.state!!.isPartlyUnconfirmed)

        val strictSession = HeyLifeSession(HeyLifeCheckMode.EVERYTHING)
        strictSession.onWake("pair-maple", 20_000L, 20_500L)
        val refused = strictSession.onVerdict(HeyLifeVerified("Message Cedar", isPartlyUnconfirmed = true), "pair-maple")
        assertNull(refused)
        assertEquals(HeyLifeState.Phase.Ended(HeyLifeEnd.WakeRefused), strictSession.state!!.phase)
    }

    @Test fun stopAcceptedRequestTracksProgressFailureAndServerStopped() {
        val session = HeyLifeSession()
        val ask = session.onWake("pair-birch", 5_000L, 5_500L)!!
        session.onVerdict(HeyLifeVerified("Draft note"), "pair-birch")
        session.onAnswering(entry = 42, step = "Thinking", pairingId = "pair-birch")
        assertFalse("sent ask cannot be cancelled via X", session.cancel())

        assertTrue(session.beginStop(ask.id, "pair-birch"))
        assertFalse("duplicate stop ignored", session.beginStop(ask.id, "pair-birch"))
        assertEquals(HeyLifeStopState.Stopping, session.stopState(ask.id))

        session.onStopReply(ask.id, done = false, why = "Already finished.", pairingId = "pair-birch")
        assertEquals(HeyLifeStopState.Failed("Already finished."), session.stopState(ask.id))

        session.onEntryEnded(entry = 42, line = HeyLifeAPI.SERVER_STOPPED_MESSAGE, pairingId = "pair-birch")
        assertNull("settled entry clears stop state", session.stopState(ask.id))
        assertEquals(null, HeyLifeCueRouter.kindFor(session.state!!))
    }

    @Test fun cueRouterCoversFourCuesDeduplicationHapticsAndAllEightSilentRefusals() {
        val router = HeyLifeCueRouter()
        val base = HeyLifeState(id = "ask-1", wakeStartMs = 0L, wakeEndMs = 500L, joinsUntilMs = 15_500L)
        val bg = HeyLifeCueRouter.Context(isOnMainScreen = false)

        // Four distinct cues, each played once per (askId, kind).
        assertEquals(HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.WAKE), router.follow(base, bg))
        assertEquals(HeyLifeCueRouter.Output.Silent, router.follow(base, bg))
        assertEquals(
            HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.SENT),
            router.follow(base.copy(phase = HeyLifeState.Phase.Answering(1)), bg),
        )
        assertEquals(
            HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.ANSWERED),
            router.follow(base.copy(phase = HeyLifeState.Phase.Answered(1, "Done")), bg),
        )
        assertEquals(
            HeyLifeCueRouter.Output.Sound(HeyLifeCueRouter.Kind.FAILURE),
            router.follow(base.copy(phase = HeyLifeState.Phase.Ended(HeyLifeEnd.TranscriptionOff)), bg),
        )

        // Fallback notification wake sound claims WAKE once and suppresses in foreground/quiet/recording.
        val wakeRouter = HeyLifeCueRouter()
        assertFalse(wakeRouter.shouldAttachWakeSound(base, isFirst = true, isInForeground = true, context = bg))
        assertFalse(wakeRouter.shouldAttachWakeSound(base, isFirst = true, isInForeground = false, context = HeyLifeCueRouter.Context(isQuiet = true)))
        assertTrue(wakeRouter.shouldAttachWakeSound(base, isFirst = true, isInForeground = false, context = bg))
        assertFalse(wakeRouter.shouldAttachWakeSound(base, isFirst = true, isInForeground = false, context = bg))

        // Main-screen feedback uses haptics only (light on wake/sent, silent on answered, error on unsent failure).
        val main = HeyLifeCueRouter.Context(isOnMainScreen = true)
        assertEquals(HeyLifeCueRouter.Output.PlayHaptic(HeyLifeCueRouter.Haptic.LIGHT), HeyLifeCueRouter().follow(base, main))
        assertEquals(
            HeyLifeCueRouter.Output.Silent,
            HeyLifeCueRouter().follow(base.copy(phase = HeyLifeState.Phase.Answered(2)), main),
        )
        assertEquals(
            HeyLifeCueRouter.Output.PlayHaptic(HeyLifeCueRouter.Haptic.ERROR),
            HeyLifeCueRouter().follow(base.copy(phase = HeyLifeState.Phase.Ended(HeyLifeEnd.NoNews)), main),
        )

        // All 8 #5494 refusal lines (plus stop lines) stay silent; real failures play FAILURE.
        assertEquals(10, HeyLifeCueRouter.nonFailureEntryLines.size)
        for (line in HeyLifeCueRouter.nonFailureEntryLines) {
            val ended = base.copy(phase = HeyLifeState.Phase.EntryEnded(9, line, canContinue = false))
            assertNull("Must stay silent: $line", HeyLifeCueRouter.kindFor(ended))
        }
        val smartQuoteVariant = base.copy(
            phase = HeyLifeState.Phase.EntryEnded(9, "That wasn't your voice, so Life did nothing.", canContinue = false),
        )
        assertNull(HeyLifeCueRouter.kindFor(smartQuoteVariant))
        assertEquals(
            HeyLifeCueRouter.Kind.FAILURE,
            HeyLifeCueRouter.kindFor(base.copy(phase = HeyLifeState.Phase.EntryEnded(9, "Something broke.", canContinue = true))),
        )
        assertNotNull(HeyLifeCueRouter.kindFor(base.copy(phase = HeyLifeState.Phase.Ended(HeyLifeEnd.TranscriptionOff))))
        assertNull(HeyLifeCueRouter.kindFor(base.copy(phase = HeyLifeState.Phase.Ended(HeyLifeEnd.Offline))))
    }

    private companion object {
        const val TOKEN = "test-heylife-token"
    }
}
