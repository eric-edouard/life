package com.ericedouard.life.voice

import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeError
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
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

/** Pure JVM tests for Order V2: state machine, validation/retry, wire calls, pairing isolation, rays, and copy. */
class VoiceTeachingTest {
    private val threads = Executors.newCachedThreadPool()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val recorded: MutableList<RecordedRequest> = Collections.synchronizedList(mutableListOf())
    @Volatile private var nextVoiceJson = """{"state":"ready","exemplars":1}"""
    @Volatile private var nextWakeSeedsJson = """{"count":1,"state":"needed","target":3}"""
    @Volatile private var failStatus: Int? = null

    private data class RecordedRequest(
        val method: String,
        val path: String,
        val contentType: String?,
        val consent: String?,
        val body: ByteArray,
    )

    init {
        server.createContext("/voice/owner-voice") { exchange ->
            val bytes = exchange.requestBody.readBytes()
            recorded += RecordedRequest(
                method = exchange.requestMethod,
                path = exchange.requestURI.path,
                contentType = exchange.requestHeaders.getFirst("Content-Type"),
                consent = exchange.requestHeaders.getFirst(OwnerVoiceAPI.WAKE_SEED_CONSENT_HEADER),
                body = bytes,
            )
            val err = failStatus
            when {
                exchange.requestHeaders.getFirst("authorization") != "Bearer $TOKEN" -> exchange.answer(401)
                err != null -> exchange.answer(err)
                exchange.requestURI.path.endsWith("/wake-seeds") -> exchange.answer(200, nextWakeSeedsJson)
                else -> exchange.answer(200, nextVoiceJson)
            }
        }
        server.executor = threads
        server.start()
    }

    @After fun stop() {
        server.stop(0)
        threads.shutdown()
    }

    private fun api() = OwnerVoiceAPI(
        Pairing("http://127.0.0.1:${server.address.port}/voice/", TOKEN),
        signedVoice(TOKEN),
    )

    @Test fun phraseLifecycleSupportsSaveRetryAndKept() {
        val session = VoiceSampleSession(VoiceSampleMode.Phrase, initialVoicePairingId = "pair-birch")
        val sample = byteArrayOf(10, 20, 30, 40)

        val run = session.beginOpening("pair-birch")!!
        assertTrue(session.isRecording)
        assertTrue(session.onListening(run, startedAtMs = 1_000L, activeVoicePairingId = "pair-birch"))
        assertFalse("9 s is too short for a phrase", session.shouldStopOrCancel(10_000L))
        assertTrue("10 s is enough for a phrase", session.shouldStopOrCancel(11_000L))
        assertTrue(session.beginClosing(run))
        assertTrue(session.onRecorded(run, sample, "pair-birch"))
        assertTrue(session.phase is VoiceSampleSession.Phase.Review)
        assertTrue(session.canSave("pair-birch"))

        val (saveRun, sent) = session.beginSave("pair-birch")!!
        assertArrayEquals(sample, sent)
        assertTrue(session.phase is VoiceSampleSession.Phase.Saving)

        // Failed save keeps recorded bytes in Review for retry.
        assertTrue(session.onSaveFailed(saveRun, "pair-birch"))
        assertEquals(VoiceSampleSession.SAVE_FAILED, session.note)
        assertArrayEquals(sample, (session.phase as VoiceSampleSession.Phase.Review).sound)

        // Busy reply also keeps recorded bytes in Review with reason.
        val (retryRun, _) = session.beginSave("pair-birch")!!
        assertTrue(session.onPhraseSaved(retryRun, OwnerVoiceStatus(OwnerVoiceStatus.State.Busy), "pair-birch"))
        assertTrue(session.phase is VoiceSampleSession.Phase.Review)
        assertNotNull(session.note)

        // Ready reply moves to Kept.
        val (finalRun, _) = session.beginSave("pair-birch")!!
        val kept = OwnerVoiceStatus(OwnerVoiceStatus.State.Ready, exemplars = 3)
        assertTrue(session.onPhraseSaved(finalRun, kept, "pair-birch"))
        assertEquals(kept, (session.phase as VoiceSampleSession.Phase.Kept).status)
        assertNull(session.note)
    }

    @Test fun wakeSeedModeUsesThreeSecondFloorAndHandlesRetryAndUnavailable() {
        val session = VoiceSampleSession(VoiceSampleMode.WakeSeed, initialVoicePairingId = "pair-cedar")
        val clip = byteArrayOf(5, 6, 7)

        val run = session.beginOpening("pair-cedar")!!
        assertTrue(session.onListening(run, startedAtMs = 500L, activeVoicePairingId = "pair-cedar"))
        assertFalse("2.9 s is too short for a wake seed", session.shouldStopOrCancel(3_400L))
        assertTrue("3 s is enough for a wake seed", session.shouldStopOrCancel(3_500L))
        assertTrue(session.beginClosing(run))
        assertTrue(session.onRecorded(run, clip, "pair-cedar"))

        // Unavailable keeps bytes in Review with note.
        val (save1, _) = session.beginSave("pair-cedar")!!
        assertTrue(session.onWakeSeedSaved(save1, WakeSeeds(0, WakeSeeds.State.Unavailable, 3), "pair-cedar"))
        assertTrue(session.phase is VoiceSampleSession.Phase.Review)
        assertEquals(VoiceSampleSession.WAKE_SEED_UNAVAILABLE, session.note)

        // Retry moves to Unclear.
        val (save2, _) = session.beginSave("pair-cedar")!!
        assertTrue(session.onWakeSeedSaved(save2, WakeSeeds(0, WakeSeeds.State.Retry, 3), "pair-cedar"))
        assertEquals(VoiceSampleSession.Phase.Unclear, session.phase)

        // New run saves wake seed 2 of 3.
        val run2 = session.beginOpening("pair-cedar")!!
        assertTrue(session.onListening(run2, 0L, "pair-cedar"))
        assertTrue(session.beginClosing(run2))
        assertTrue(session.onRecorded(run2, clip, "pair-cedar"))
        val (save3, _) = session.beginSave("pair-cedar")!!
        val saved = WakeSeeds(count = 2, state = WakeSeeds.State.Needed, target = 3)
        assertTrue(session.onWakeSeedSaved(save3, saved, "pair-cedar"))
        assertEquals(saved, (session.phase as VoiceSampleSession.Phase.WakeSeedSaved).seeds)
    }

    @Test fun sampleValidationRejectsEmptyAndOversizedAndStaleRuns() {
        val session = VoiceSampleSession(VoiceSampleMode.Phrase, initialVoicePairingId = "pair-maple")
        assertNull("unpaired cannot open", session.beginOpening(null))
        assertEquals(VoiceSampleSession.NOT_PAIRED, session.note)

        val run1 = session.beginOpening("pair-maple")!!
        assertTrue(session.onListening(run1, 0L, "pair-maple"))
        assertTrue(session.beginClosing(run1))
        assertFalse(session.onRecorded(run1, ByteArray(0), "pair-maple"))
        assertEquals(VoiceSampleSession.Phase.Idle, session.phase)
        assertEquals(VoiceSampleSession.STOPPED, session.note)

        val run2 = session.beginOpening("pair-maple")!!
        assertTrue(session.onListening(run2, 0L, "pair-maple"))
        assertTrue(session.beginClosing(run2))
        assertFalse(session.onRecorded(run2, ByteArray(OwnerVoiceAPI.MOST_BYTES + 1), "pair-maple"))
        assertEquals(VoiceSampleSession.Phase.Idle, session.phase)
        assertEquals(VoiceSampleSession.TOO_LARGE, session.note)

        // Stale runId callback cannot mutate current state.
        val run3 = session.beginOpening("pair-maple")!!
        assertFalse(session.onPermissionDenied(run1))
        assertEquals(VoiceSampleSession.Phase.Opening, session.phase)
        assertTrue(session.onPermissionDenied(run3))
        assertEquals(VoiceSampleSession.Phase.Refused, session.phase)
    }

    @Test fun pairingChangeClearsInFlightSampleAndBlocksUpload() {
        val session = VoiceSampleSession(VoiceSampleMode.Phrase, initialVoicePairingId = "pair-oakridge")
        val run = session.beginOpening("pair-oakridge")!!
        assertTrue(session.onListening(run, 0L, "pair-oakridge"))
        assertTrue(session.beginClosing(run))
        assertTrue(session.onRecorded(run, byteArrayOf(1, 2, 3), "pair-oakridge"))
        assertTrue(session.canSave("pair-oakridge"))
        assertFalse(session.canSave("pair-other"))
        assertNull(session.beginSave("pair-other"))

        session.onPairingChanged("pair-other")
        assertEquals(VoiceSampleSession.Phase.Idle, session.phase)
        assertNull(session.originVoicePairingId)
        assertFalse(session.canSave("pair-oakridge"))
        assertFalse(session.canSave("pair-other"))
    }

    @Test fun wireCallsSendOggAndWakeSeedConsentHeader() = runBlocking<Unit> {
        val client = api()
        val ogg = byteArrayOf(0x4F, 0x67, 0x67, 0x53)

        val taught = client.teach(ogg)
        assertEquals(OwnerVoiceStatus.State.Ready, taught.state)
        assertEquals(1, taught.exemplars)
        val teachReq = recorded.last()
        assertEquals("POST", teachReq.method)
        assertEquals("/voice/owner-voice", teachReq.path)
        assertTrue(teachReq.contentType!!.startsWith("audio/ogg"))
        assertNull(teachReq.consent)
        assertArrayEquals(ogg, teachReq.body)

        val readSeeds = client.readWakeSeeds()
        assertEquals(1, readSeeds.count)
        assertEquals(3, readSeeds.target)
        assertEquals(WakeSeeds.State.Needed, readSeeds.state)
        assertEquals("GET", recorded.last().method)
        assertEquals("/voice/owner-voice/wake-seeds", recorded.last().path)

        nextWakeSeedsJson = """{"count":3,"state":"ready","target":3}"""
        val savedSeeds = client.saveWakeSeed(ogg)
        assertTrue(savedSeeds.isComplete)
        assertEquals(3, savedSeeds.count)
        val wakeReq = recorded.last()
        assertEquals("POST", wakeReq.method)
        assertEquals("/voice/owner-voice/wake-seeds", wakeReq.path)
        assertTrue(wakeReq.contentType!!.startsWith("audio/ogg"))
        assertEquals(OwnerVoiceAPI.WAKE_SEED_CONSENT_VALUE, wakeReq.consent)
        assertArrayEquals(ogg, wakeReq.body)

        // Unknown wake seed state tolerates future server values.
        nextWakeSeedsJson = """{"count":1,"state":"future_state","target":3}"""
        assertEquals(WakeSeeds.State.Unknown, client.readWakeSeeds().state)
    }

    @Test fun wireCallsRejectEmptyAndOversizedSamplesWithoutNetwork() = runBlocking<Unit> {
        val client = api()
        var emptyFailed = false
        try {
            client.teach(ByteArray(0))
        } catch (_: LifeError.Failed) {
            emptyFailed = true
        }
        var bigFailed = false
        try {
            client.saveWakeSeed(ByteArray(OwnerVoiceAPI.MOST_BYTES + 1))
        } catch (_: LifeError.Failed) {
            bigFailed = true
        }
        assertTrue(emptyFailed)
        assertTrue(bigFailed)
        assertTrue("invalid payloads must not hit network", recorded.isEmpty())
    }

    @Test fun raysAndCopyStayCalmAndDashFree() {
        assertEquals(24.0, VoiceRays.count(0.0), 0.001)
        assertEquals(30.0, VoiceRays.count(30.0), 0.001)
        assertEquals(72.0, VoiceRays.count(120.0), 0.001)
        assertEquals(0.0, VoiceRays.growth(1.0), 0.001)
        assertTrue(VoiceRays.growth(2.0) > 0.0)
        assertEquals(1.0, VoiceRays.samples(0, 1.0), 0.001)
        assertEquals(2.0, VoiceRays.samples(0, 73.0), 0.001)

        val trace = SoundTrace()
        trace.hear(0.8f, 0L)
        trace.hear(0.2f, 120L)
        assertTrue(trace.level(0L) > 0.7f)
        assertEquals(0f, trace.level(-10L), 0.001f)

        val unavailable = OwnerVoiceStatus(OwnerVoiceStatus.State.Unavailable, takesRecordings = false)
        assertFalse(unavailable.canRecord)
        assertTrue(unavailable.unavailableLine.contains("computer"))
        assertEquals("Life knows your voice", VoiceRecognitionWords.saved(OwnerVoiceStatus(OwnerVoiceStatus.State.Ready, 3)).first)
        assertEquals("Your sample is saved", VoiceRecognitionWords.saved(OwnerVoiceStatus(OwnerVoiceStatus.State.Ready, 1)).first)
        assertEquals("2 of 3 saved", VoiceRecognitionWords.wakeSeedSummary(WakeSeeds(2, WakeSeeds.State.Needed, 3)))

        val allCopy = listOf(
            VoiceRecognitionWords.LINES,
            VoiceRecognitionWords.WAKE_PHRASE,
            VoiceRecognitionWords.saved(OwnerVoiceStatus(OwnerVoiceStatus.State.Ready, 3)).first,
            VoiceRecognitionWords.saved(OwnerVoiceStatus(OwnerVoiceStatus.State.Ready, 3)).second,
            VoiceRecognitionWords.wakeSeedSummary(WakeSeeds(0, WakeSeeds.State.Needed, 3)),
            unavailable.unavailableLine,
            VoiceSampleSession.STOPPED,
            VoiceSampleSession.SAVE_FAILED,
            VoiceSampleSession.PLAY_FAILED,
            VoiceSampleSession.WAKE_SEED_UNAVAILABLE,
        )
        assertTrue("UI copy must never contain em or en dashes", allCopy.none { it.contains('—') || it.contains('–') })
    }

    private companion object {
        const val TOKEN = "test-voice-token"
    }
}
