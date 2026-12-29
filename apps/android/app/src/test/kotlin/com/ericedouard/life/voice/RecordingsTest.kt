package com.ericedouard.life.voice

import com.ericedouard.life.Pairing
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.blocks.recordOf
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.matters.Matter
import com.ericedouard.life.evidence.EvidencePage
import com.ericedouard.life.pageOf
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.nio.file.Files
import java.util.Collections
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import com.ericedouard.life.signedVoice
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * Pure JVM tests for Order T6b (A083, A148, A182):
 * RecordingRef, TurnClip, RecordedConversation, ReadAlongSource word highlight & seek-on-tap,
 * RecordingsAPI, pairing-isolated ClipAudio, stale download cancellation, shared PlaybackStore span bounds
 * & quiet-before-start, ConversationPlaybackController, and evidence hook routing.
 */
class RecordingsTest {
    private val job = "00000000-0000-4000-8000-000000000003"
    private val otherJob = "00000000-0000-4000-8000-000000000004"
    private val convId = "00000000-0000-4000-8000-000000000001"
    private val pairingA = Pairing("http://127.0.0.1:9", "secret-token-alpha")
    private val pairingB = Pairing("http://127.0.0.1:9", "secret-token-beta")
    private val pairingIdOf: (Pairing) -> String = { "${it.server}|${it.macLink?.mac.orEmpty()}|${it.localId}" }

    private class FakeBackend(private val events: MutableList<String>) : AudioBackend {
        override var positionSeconds: Double = 0.0
        override var durationSeconds: Double? = 60.0
        override var isPlaying: Boolean = false
        override var outputLatencySeconds: Double = 0.0
        var lastRate: Float = 1f
        var lastStartSeconds: Double? = null
        var lastLengthSeconds: Double? = null
        var seekHistory: MutableList<Double> = mutableListOf()
        private var completion: (() -> Unit)? = null

        override fun loadBytes(bytes: ByteArray, rate: Float, onCompleted: () -> Unit): Boolean {
            events += "loadBytes"
            lastRate = rate
            completion = onCompleted
            return true
        }

        override fun loadFile(file: File, startSeconds: Double, lengthSeconds: Double?, rate: Float, onCompleted: () -> Unit): Boolean {
            events += "loadFile:${file.name}@$startSeconds+$lengthSeconds"
            lastStartSeconds = startSeconds
            lastLengthSeconds = lengthSeconds
            lastRate = rate
            positionSeconds = startSeconds
            completion = onCompleted
            return true
        }

        override fun start(): Boolean {
            events += "start"
            isPlaying = true
            return true
        }

        override fun pause() {
            events += "pause"
            isPlaying = false
        }

        override fun seekTo(seconds: Double) {
            events += "seek:$seconds"
            seekHistory += seconds
            positionSeconds = seconds
        }

        override fun setRate(rate: Float) {
            events += "rate:$rate"
            lastRate = rate
        }

        override fun release() {
            events += "release"
            isPlaying = false
            completion = null
        }

        fun finish() {
            completion?.invoke()
        }
    }

    private class FakeRoutes(var current: List<OutputPort> = listOf(OutputPort(OutputPort.Kind.SPEAKER))) : AudioRouteMonitor {
        override fun outputs(): List<OutputPort> = current
        override fun watch(onChanged: () -> Unit): () -> Unit = {}
    }

    private class TestPlayerRig(
        pairing: Pairing?,
        val events: MutableList<String> = Collections.synchronizedList(mutableListOf()),
        val routes: FakeRoutes = FakeRoutes(),
    ) {
        var activePairing: Pairing? = pairing
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val backend = FakeBackend(events)
        val outbox = object : QuietRangeOutbox {
            private val delegate = MemoryQuietRangeOutbox()
            override suspend fun save(entry: QuietRangeEntry, extra: QuietSpan?): Boolean {
                events += "quietSave:${entry.finalized}"
                return delegate.save(entry, extra)
            }
            override suspend fun remove(id: String) = delegate.remove(id)
            override suspend fun all() = delegate.all()
        }
        class TestClock(var nowMs: Long = 1_790_000_000_000L)
        val clock = TestClock()
        val playback = PlaybackStore(
            backend = backend,
            routes = routes,
            quietWriter = { _, _, _, _ ->
                events += "quietPost"
                true
            },
            pairingId = { activePairing?.let { "${it.server}|${it.macLink?.mac.orEmpty()}|${it.localId}" } },
            scope = scope,
            nowMs = { clock.nowMs },
            sleepMs = { CompletableDeferred<Unit>().await() },
            quietOutbox = outbox,
        )

        fun close() {
            playback.close()
            scope.cancel()
        }
    }

    private fun tempDir(prefix: String): File = Files.createTempDirectory(prefix).toFile()

    // --- 1. RecordingRef parsing ---

    @Test fun onlyRecordedTurnOrConversationPlays() {
        assertEquals(
            RecordingRef.Turn(job, 2),
            RecordingRef.parse("${job.uppercase()}:2@2026-10-14T10:06:00.000Z"),
        )
        assertEquals(RecordingRef.Conversation(job), RecordingRef.parse(job.uppercase()))
        assertNull(RecordingRef.parse("job-1:3@2026-10-14T10:06:00.000Z"))
        assertNull(RecordingRef.parse("claude:w1"))
        assertNull(RecordingRef.parse("obs_0123456789ab"))
        assertNull(RecordingRef.parse("person:sam"))
        assertNull(RecordingRef.parse("$job:-1@2026-10-14T10:06:00.000Z"))
        assertNull(RecordingRef.parse("$job:2"))
        assertNull(RecordingRef.parse("../$job"))
    }

    // --- 2. Wire fixtures: turn-clip.json and conversation.json ---

    @Test fun decodesTurnClipFixtureAndHandlesSilentClips() {
        val text = File("../../../fixtures/wire/turn-clip.json").readText()
        val clip = LifeAPI.json.decodeFromString<TurnClip>(text)
        assertEquals("Remember the plumber.", clip.text)
        assertEquals(3, clip.wordTimings.size)
        assertEquals(RecordingSpan(job, 0.0, 2.8), clip.span)

        val silent = LifeAPI.json.decodeFromString<TurnClip>("""{"audio":null,"text":"Hi","words":null}""")
        assertNull(silent.span)
        assertTrue(silent.wordTimings.isEmpty())

        val empty = LifeAPI.json.decodeFromString<TurnClip>(
            """{"audio":{"jobId":"$job","start":4.0,"end":4.0},"text":"Zero"}""",
        )
        assertNull(empty.span)
    }

    @Test fun decodesConversationFixtureAndHandlesJoinedStartsAndMalformedSegments() {
        val text = File("../../../fixtures/wire/conversation.json").readText()
        val conv = LifeAPI.json.decodeFromString<RecordedConversation>(text)
        assertEquals(listOf(RecordingSpan(job, 0.0, 40.4)), conv.spans)

        val joined = RecordedConversation(
            captureStartedAt = java.time.Instant.ofEpochSecond(100),
            captureEndedAt = java.time.Instant.ofEpochSecond(200),
            parts = listOf(
                ConversationPart(
                    jobId = job,
                    segments = listOf(listOf(90_000L, 120_000L), listOf(1L), listOf(150_000L, 260_000L)),
                    separatorMs = 400L,
                    starts = listOf(0.0, 5_000.0, 31_000.0),
                ),
                ConversationPart(
                    jobId = otherJob,
                    segments = listOf(listOf(300_000L, 310_000L)),
                    separatorMs = 400L,
                    starts = emptyList(),
                ),
            ),
        )
        assertEquals(listOf(RecordingSpan(job, 10.0, 81.0)), joined.spans)
    }

    // --- 3. ReadAlongSource highlight & seek-on-tap ---

    @Test fun readAlongSourceHighlightsAndSeeksByTimedWords() {
        val words = listOf(listOf(0L, 300L, 3L), listOf(400L, 600L, 3L), listOf(700L, 800L, 3L), listOf(900L, 1200L, 4L))
        val note = ReadAlongSource(audio = ReadAlongSource.Audio.ChatFile("chat_file_1"), text = "See you at ten", words = words)
        assertEquals(0.0, note.start, 0.0001)
        assertEquals("chat_file_1", note.playbackID)
        assertNull(note.litWord(-1L))
        assertEquals(0, note.litWord(0L))
        assertEquals(0, note.litWord(350L))
        assertEquals(1, note.litWord(650L))
        assertEquals(3, note.litWord(5000L))
        assertEquals(0.7, note.seekTimeOfWord(2)!!, 0.0001)
        assertNull(note.seekTimeOfWord(4))

        val clip = LifeAPI.json.decodeFromString<RequestForOwner.Clip>(
            """{"text":"Say hi","words":[[0,300,3],[400,600,3]],"audio":{"jobId":"${job.uppercase()}","start":2.5,"end":3.1},"before":{"by":"Sam","text":"Hey"}}""",
        )
        val source = ReadAlongSource.fromClip(clip)
        assertEquals(ReadAlongSource.Audio.Clip(job, 2.5, 3.1), source.audio)
        assertEquals(2.5, source.start, 0.0001)
        assertEquals(0.6, source.clipDurationSeconds!!, 0.0001)
        assertEquals("$job-2.5", source.playbackID)
        assertEquals("Sam", source.before?.by)

        val wordsOnly = ReadAlongSource.fromClip(RequestForOwner.Clip(text = "Only words"))
        assertNull(wordsOnly.audio)
        assertEquals("", wordsOnly.playbackID)
        assertNull(wordsOnly.litWord(100L))
    }

    // --- 4. RecordingsAPI HTTP contract ---

    @Test fun recordingsApiCallsExpectedEndpointsWithAuthAndHandlesErrors() = runBlocking {
        val turnFixture = File("../../../fixtures/wire/turn-clip.json").readText()
        val convFixture = File("../../../fixtures/wire/conversation.json").readText()
        val audioBytes = byteArrayOf(0x4F, 0x67, 0x67, 0x53, 1, 2, 3)
        val seen = Collections.synchronizedList(mutableListOf<String>())
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { ex ->
            val auth = ex.requestHeaders.getFirst("authorization")
            seen += "${ex.requestURI}|$auth"
            if (auth != "Bearer secret-token-alpha") {
                val body = """{"error":"unauthorized"}""".toByteArray()
                ex.sendResponseHeaders(401, body.size.toLong())
                ex.responseBody.use { it.write(body) }
                return@createContext
            }
            val path = ex.requestURI.path
            when {
                path == "/turns/clip" -> {
                    val body = turnFixture.toByteArray()
                    ex.sendResponseHeaders(200, body.size.toLong())
                    ex.responseBody.use { it.write(body) }
                }
                path == "/conversations/$convId" -> {
                    val body = convFixture.toByteArray()
                    ex.sendResponseHeaders(200, body.size.toLong())
                    ex.responseBody.use { it.write(body) }
                }
                path == "/transcripts/$job/audio" -> {
                    ex.sendResponseHeaders(200, audioBytes.size.toLong())
                    ex.responseBody.use { it.write(audioBytes) }
                }
                else -> {
                    val body = """{"error":"missing"}""".toByteArray()
                    ex.sendResponseHeaders(404, body.size.toLong())
                    ex.responseBody.use { it.write(body) }
                }
            }
        }
        server.start()
        try {
            val base = "http://127.0.0.1:${server.address.port}"
            val api = RecordingsAPI(Pairing(base, "secret-token-alpha"), signedVoice("secret-token-alpha"))
            val clip = api.turnClip(job.uppercase(), 2)
            assertEquals("Remember the plumber.", clip.text)
            val conv = api.recordedConversation(convId.uppercase())
            assertEquals(1, conv.spans.size)
            assertEquals(2, conv.turns.size)
            assertEquals("Speaker 1", conv.turns[0].speaker)
            assertEquals("Remember the plumber.", conv.turns[0].text)
            assertEquals(3, conv.turns[0].words.size)
            val turnSource = conv.turns[0].toReadAlongSource()
            assertEquals("Remember the plumber.", turnSource.text)
            assertEquals(3, turnSource.words?.size)
            assertEquals(0.0, turnSource.start, 0.001)
            assertEquals("Speaker 2", conv.turns[1].speaker)
            assertTrue(conv.turns[1].words.isEmpty())
            assertArrayEquals(audioBytes, api.jobAudio(job.uppercase()))

            try {
                api.recordedConversation(otherJob)
                fail("expected 404 LifeError.Failed")
            } catch (_: LifeError.Failed) {
                // expected
            }

            val badApi = RecordingsAPI(Pairing(base, "wrong"), signedVoice("wrong"))
            try {
                badApi.turnClip(job, 0)
                fail("expected 401 UnknownPhone")
            } catch (_: LifeError.UnknownPhone) {
                // expected
            }

            assertTrue(seen.any { it.startsWith("/turns/clip?jobId=$job&turnIndex=2|Bearer secret-token-alpha") })
            assertTrue(seen.any { it.startsWith("/conversations/$convId|Bearer secret-token-alpha") })
            assertTrue(seen.any { it.startsWith("/transcripts/$job/audio|Bearer secret-token-alpha") })
        } finally {
            server.stop(0)
        }
    }

    // --- 5. ClipAudio pairing isolation & safety ---

    @Test fun clipAudioIsolatesByPairingHashAndRejectsStaleOrTraversal() = runBlocking {
        val dir = tempDir("clips-isolation")
        try {
            var current: Pairing? = pairingA
            var fetches = 0
            val clips = ClipAudio(dir, pairingIdOf, { current }) { p, id ->
                fetches++
                "${p.localId}:$id".toByteArray()
            }

            // Malformed / traversal job IDs are rejected without fetching.
            assertNull(clips.file("../secret"))
            assertNull(clips.file("not-a-uuid"))
            assertEquals(0, fetches)

            // Cached under hashed folder (raw token never appears in path).
            val fileA = clips.file(job)!!
            assertFalse(fileA.absolutePath.contains("secret-token-alpha"))
            assertEquals("secret-token-alpha:$job", fileA.readText())
            assertEquals(1, fetches)

            // Second read hits cache.
            assertEquals(fileA, clips.file(job.uppercase()))
            assertEquals(1, fetches)

            // Switching pairing fetches separate file and never serves pairing A's clip.
            current = pairingB
            val fileB = clips.file(job)!!
            assertNotEquals(fileA.absolutePath, fileB.absolutePath)
            assertEquals("secret-token-beta:$job", fileB.readText())
            assertEquals(2, fetches)

            // clearOthers drops A while keeping B.
            clips.clearOthers(pairingIdOf(pairingB))
            assertFalse(fileA.exists())
            assertTrue(fileB.exists())

            // Re-pairing mid-download discards stale bytes.
            val gate = CompletableDeferred<Unit>()
            val slowClips = ClipAudio(dir, pairingIdOf, { current }) { p, _ ->
                gate.await()
                "stale-${p.localId}".toByteArray()
            }
            current = pairingA
            val deferred = async { slowClips.file(otherJob) }
            yield()
            current = pairingB
            gate.complete(Unit)
            assertNull(deferred.await())
            val stalePath = File(File(dir, ClipAudio.pairingHash(pairingIdOf(pairingA))), "$otherJob.ogg")
            assertFalse(stalePath.exists())

            clips.clear()
            assertFalse(dir.exists())
        } finally {
            dir.deleteRecursively()
        }
    }

    // --- 6. RecordingPlayCoordinator + PlaybackStore invariants ---

    @Test fun quietRangeIsSavedBeforeSoundStartsAndSeekOnActiveClipDoesNotRefetch() = runBlocking {
        val dir = tempDir("clips-play")
        val rig = TestPlayerRig(pairingA)
        try {
            var fetches = 0
            val clips = ClipAudio(dir, pairingIdOf, { rig.activePairing }) { _, _ ->
                fetches++
                byteArrayOf(1, 2, 3, 4)
            }
            val coordinator = RecordingPlayCoordinator(rig.playback, clips) { rig.activePairing?.let(pairingIdOf) }
            val source = ReadAlongSource(
                audio = ReadAlongSource.Audio.Clip(job, 10.0, 15.0),
                text = "Hello world again",
                words = listOf(listOf(0L, 500L, 5L), listOf(600L, 1200L, 6L), listOf(1300L, 1900L, 6L)),
            )

            val attempt = coordinator.claim()
            val played = coordinator.playClip(source, 0.0, attempt, pairingIdOf(pairingA))
            assertTrue(played)
            assertEquals(1, fetches)
            assertEquals(1f, rig.playback.rate, 0.001f)
            rig.playback.chooseRate(1.5f)
            assertEquals(10.0, rig.backend.lastStartSeconds!!, 0.001)
            assertEquals(5.0, rig.backend.lastLengthSeconds!!, 0.001)

            // Quiet range reservation persisted BEFORE start() ran.
            val quietIdx = rig.events.indexOfFirst { it == "quietSave:false" }
            val startIdx = rig.events.indexOfFirst { it == "start" }
            assertTrue("expected quietSave before start: ${rig.events}", quietIdx in 0 until startIdx)

            // Tapping word 2 while active seeks directly without refetching, clamped to clip span.
            val seekOffset = source.seekTimeOfWord(2)!!
            val seekAttempt = coordinator.claim()
            assertTrue(coordinator.playClip(source, seekOffset, seekAttempt, pairingIdOf(pairingA)))
            assertEquals(1, fetches)
            assertEquals(11.3, rig.playback.position, 0.001)
            assertEquals(1.5f, rig.playback.rate, 0.001f)

            // Direct seek beyond spanEnd clamps cleanly to 15.0.
            rig.playback.seek(99.0)
            assertEquals(15.0, rig.playback.position, 0.001)

            // A fast voice note cannot change the next naming clip.
            assertTrue(rig.playback.playBytes("note", byteArrayOf(1)))
            rig.playback.chooseRate(2f)
            assertTrue(coordinator.playClip(source, 0.0, coordinator.claim(), pairingIdOf(pairingA)))
            assertEquals(1f, rig.backend.lastRate, 0.001f)
        } finally {
            rig.close()
            dir.deleteRecursively()
        }
    }

    @Test fun rapidTapAndRePairingCancelStaleDownloads() = runBlocking {
        val dir = tempDir("clips-stale")
        val rig = TestPlayerRig(pairingA)
        try {
            val gateA = CompletableDeferred<Unit>()
            val gateB = CompletableDeferred<Unit>()
            val clips = ClipAudio(dir, pairingIdOf, { rig.activePairing }) { _, id ->
                if (id == job) gateA.await() else gateB.await()
                byteArrayOf(7, 8, 9)
            }
            val coordinator = RecordingPlayCoordinator(rig.playback, clips) { rig.activePairing?.let(pairingIdOf) }
            val srcA = ReadAlongSource(ReadAlongSource.Audio.Clip(job, 0.0, 4.0), "First")
            val srcB = ReadAlongSource(ReadAlongSource.Audio.Clip(otherJob, 0.0, 4.0), "Second")

            val attemptA = coordinator.claim()
            val taskA = async { coordinator.playClip(srcA, 0.0, attemptA, pairingIdOf(pairingA)) }
            yield()

            val attemptB = coordinator.claim()
            val taskB = async { coordinator.playClip(srcB, 0.0, attemptB, pairingIdOf(pairingA)) }
            yield()

            gateB.complete(Unit)
            assertTrue(withTimeout(2_000) { taskB.await() })
            assertEquals(srcB.playbackID, rig.playback.playingID)

            // Late completion of clip A must NOT hijack clip B.
            gateA.complete(Unit)
            assertFalse(withTimeout(2_000) { taskA.await() })
            assertEquals(srcB.playbackID, rig.playback.playingID)

            // Re-pairing mid-download prevents playing stale clip and clears caller isFetching without setting failed.
            val repairDir = tempDir("clips-repair")
            try {
                val gateC = CompletableDeferred<Unit>()
                val repairClips = ClipAudio(repairDir, pairingIdOf, { rig.activePairing }) { _, _ ->
                    gateC.await()
                    byteArrayOf(1, 2)
                }
                val repairCoordinator = RecordingPlayCoordinator(rig.playback, repairClips) { rig.activePairing?.let(pairingIdOf) }
                val attemptC = repairCoordinator.claim()
                var isFetchingC = true
                var failedC = false
                val taskC = async {
                    val played = repairCoordinator.playClip(srcA, 0.0, attemptC, pairingIdOf(pairingA))
                    isFetchingC = false
                    if (!played && repairCoordinator.isCurrent(attemptC, pairingIdOf(pairingA))) failedC = true
                    played
                }
                yield()
                rig.activePairing = pairingB
                rig.playback.forget()
                gateC.complete(Unit)
                assertFalse(withTimeout(2_000) { taskC.await() })
                assertFalse("isFetching must clear when pairing changes mid-download", isFetchingC)
                assertFalse("failed must stay false when pairing changes mid-download", failedC)
                assertNull(rig.playback.playingID)
            } finally {
                repairDir.deleteRecursively()
            }
        } finally {
            rig.close()
            dir.deleteRecursively()
        }
    }

    @Test fun crossRowRapidTapSharesCoordinatorAndNeverSticksOrHijacks() = runBlocking {
        val dir = tempDir("clips-cross-row")
        val rig = TestPlayerRig(pairingA)
        try {
            val gateRowA = CompletableDeferred<Unit>()
            val gateRowB = CompletableDeferred<Unit>()
            val clips = ClipAudio(dir, pairingIdOf, { rig.activePairing }) { _, id ->
                if (id == job) gateRowA.await() else gateRowB.await()
                byteArrayOf(4, 5, 6)
            }
            // One shared coordinator across two distinct callers (e.g. ReadAlong + MatterEvidenceRow).
            val shared = RecordingPlayCoordinator(rig.playback, clips) { rig.activePairing?.let(pairingIdOf) }
            val srcA = ReadAlongSource(ReadAlongSource.Audio.Clip(job, 0.0, 3.0), "Row A")
            val srcB = ReadAlongSource(ReadAlongSource.Audio.Clip(otherJob, 0.0, 3.0), "Row B")

            val rowALatest = shared.claim()
            var rowAFetching = true
            var rowAFailed = false
            val rowATask = async {
                val played = shared.playClip(srcA, 0.0, rowALatest, pairingIdOf(pairingA))
                rowAFetching = false
                if (!played && shared.isCurrent(rowALatest, pairingIdOf(pairingA))) rowAFailed = true
                played
            }
            yield()

            val rowBLatest = shared.claim()
            var rowBFetching = true
            var rowBFailed = false
            val rowBTask = async {
                val played = shared.playClip(srcB, 0.0, rowBLatest, pairingIdOf(pairingA))
                rowBFetching = false
                if (!played && shared.isCurrent(rowBLatest, pairingIdOf(pairingA))) rowBFailed = true
                played
            }
            yield()

            // Row B finishes first and plays.
            gateRowB.complete(Unit)
            assertTrue(withTimeout(2_000) { rowBTask.await() })
            assertFalse(rowBFetching)
            assertFalse(rowBFailed)
            assertEquals(srcB.playbackID, rig.playback.playingID)

            // Row A finishes late: must NOT steal playback, must clear isFetching, and must NOT show failed.
            gateRowA.complete(Unit)
            assertFalse(withTimeout(2_000) { rowATask.await() })
            assertFalse("row A isFetching must clear after being superseded", rowAFetching)
            assertFalse("row A failed must stay false after being superseded", rowAFailed)
            assertEquals(srcB.playbackID, rig.playback.playingID)

            // Also verify PlaybackStore.playBytes positional/named call still works cleanly after begin() reorder.
            assertTrue(rig.playback.playBytes("voice-note-pos", byteArrayOf(1, 2, 3)))
            assertEquals("voice-note-pos", rig.playback.playingID)
        } finally {
            rig.close()
            dir.deleteRecursively()
        }
    }

    // --- 7. ConversationPlaybackController ---

    @Test fun conversationControllerPlaysSpansSequentiallyAndRespectsTakeover() = runBlocking {
        val dir = tempDir("clips-conv")
        val rig = TestPlayerRig(pairingA)
        try {
            val clips = ClipAudio(dir, pairingIdOf, { rig.activePairing }) { _, _ -> byteArrayOf(1, 2, 3) }
            val spans = listOf(RecordingSpan(job, 2.0, 5.0), RecordingSpan(otherJob, 10.0, 14.0))
            val controller = ConversationPlaybackController(
                conversationId = convId,
                spans = spans,
                playback = rig.playback,
                clips = clips,
                pairingId = { rig.activePairing?.let(pairingIdOf) },
                scope = rig.scope,
            )

            controller.chooseSpeed(2f)
            controller.playFrom(0)
            withTimeout(2_000) { while (controller.isFetching) delay(5) }
            assertEquals("conversation-$convId", rig.playback.playingID)
            assertEquals(0, controller.currentSpanIndex)
            assertEquals(2.0, rig.backend.lastStartSeconds!!, 0.001)
            assertEquals(3.0, rig.backend.lastLengthSeconds!!, 0.001)
            assertEquals(2f, rig.playback.rate, 0.001f)

            // Finishing span 0 automatically starts span 1 at the remembered speed.
            rig.backend.finish()
            withTimeout(2_000) { while (controller.isFetching) delay(5) }
            assertEquals(1, controller.currentSpanIndex)
            assertEquals(10.0, rig.backend.lastStartSeconds!!, 0.001)
            assertEquals(4.0, rig.backend.lastLengthSeconds!!, 0.001)
            assertEquals(2f, rig.playback.rate, 0.001f)

            // Finishing the final span leaves player idle.
            rig.backend.finish()
            assertNull(rig.playback.playingID)

            // Disposal stops owned playback.
            controller.playFrom(0)
            withTimeout(2_000) { while (controller.isFetching) delay(5) }
            assertTrue(controller.isCurrent)
            controller.dispose()
            assertNull(rig.playback.playingID)
        } finally {
            rig.close()
            dir.deleteRecursively()
        }
    }

    @Test fun conversationControllerDoesNotStealPlayerIfUserSwitchedMidDownload() = runBlocking {
        val dir = tempDir("clips-conv-steal")
        val rig = TestPlayerRig(pairingA)
        try {
            val gate = CompletableDeferred<Unit>()
            val clips = ClipAudio(dir, pairingIdOf, { rig.activePairing }) { _, _ ->
                gate.await()
                byteArrayOf(1, 2, 3)
            }
            val controller = ConversationPlaybackController(
                conversationId = convId,
                spans = listOf(RecordingSpan(job, 0.0, 3.0)),
                playback = rig.playback,
                clips = clips,
                pairingId = { rig.activePairing?.let(pairingIdOf) },
                scope = rig.scope,
            )

            controller.playFrom(0)
            assertTrue(controller.isFetching)
            // User starts a voice note while the conversation clip downloads.
            assertTrue(rig.playback.playBytes("voice-note-9", byteArrayOf(9, 9)))
            gate.complete(Unit)
            withTimeout(2_000) { while (controller.isFetching) delay(5) }
            assertEquals("voice-note-9", rig.playback.playingID)
            assertFalse(controller.isFetching)
        } finally {
            rig.close()
            dir.deleteRecursively()
        }
    }

    @Test fun playbackStoreStopsAtSpanEndAndInvokesOnEnd() = runBlocking {
        val dir = tempDir("clips-span-end")
        val tickGate = CompletableDeferred<Unit>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val backend = FakeBackend(Collections.synchronizedList(mutableListOf()))
        val playback = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(listOf(OutputPort(OutputPort.Kind.HEADPHONES))),
            quietWriter = { _, _, _, _ -> true },
            pairingId = { pairingIdOf(pairingA) },
            scope = scope,
            sleepMs = { ms -> if (ms == 33L) tickGate.await() else CompletableDeferred<Unit>().await() },
        )
        try {
            val file = File(dir, "$job.ogg").apply { writeBytes(byteArrayOf(1, 2, 3)) }
            var ended = false
            assertTrue(playback.playFile("span-1", file, startSeconds = 5.0, lengthSeconds = 3.0) { ended = true })
            assertEquals(5.0, playback.position, 0.001)

            backend.positionSeconds = 8.0
            tickGate.complete(Unit)
            withTimeout(1_000) { while (!ended) delay(5) }
            assertTrue(ended)
            assertNull(playback.playingID)
            assertFalse(playback.isPlaying)
        } finally {
            playback.close()
            scope.cancel()
            dir.deleteRecursively()
        }
    }

    // --- 8. Formatting & evidence hook routing ---

    @Test fun formatRecordingLengthFormatsMinutesAndHours() {
        assertEquals("0:00", formatRecordingLength(0.0))
        assertEquals("0:40", formatRecordingLength(40.4))
        assertEquals("2:05", formatRecordingLength(125.9))
        assertEquals("1:00:00", formatRecordingLength(3600.0))
        assertEquals("1:05:09", formatRecordingLength(3909.0))
    }

    @Test fun evidenceHookRoutingAndMatterSourceAudioDecoding() {
        val turnRef = "$job:2@2026-10-14T10:06:00.000Z"
        assertTrue(pageOf(turnRef) is EvidencePage)
        assertTrue(pageOf(convId) is EvidencePage)
        assertEquals(turnRef, recordOf("life:$turnRef"))
        assertEquals(convId, recordOf("life:$convId"))
        assertTrue(RecordingRef.parse(turnRef) is RecordingRef.Turn)
        assertTrue(RecordingRef.parse(convId) is RecordingRef.Conversation)
        assertNull(RecordingRef.parse("obs_0123456789ab"))

        val withAudio = LifeAPI.json.decodeFromString<Matter.Source>(
            """{"at":"2026-10-14T10:00:00.000Z","ref":"$turnRef","channel":"voice","quote":"Call Monday","audio":{"jobId":"$job","start":1.5,"end":4.0}}""",
        )
        assertEquals(RequestForOwner.Clip.Audio(job, 1.5, 4.0), withAudio.audio)

        val withoutAudio = LifeAPI.json.decodeFromString<Matter.Source>(
            """{"at":"2026-10-14T10:00:00.000Z","ref":"msg:whatsapp|1","channel":"whatsapp","quote":"Ok"}""",
        )
        assertNull(withoutAudio.audio)
    }

    // --- 9. Words-only 404 ("Audio not kept", no retry) ---

    @Test fun audio404MarksAudioNotKeptWithoutRetry() = runBlocking {
        val dir = tempDir("clips-not-kept")
        val rig = TestPlayerRig(pairingA)
        try {
            var fetches = 0
            val clips = ClipAudio(dir, pairingIdOf, { rig.activePairing }) { _, _ ->
                fetches++
                throw LifeError.Failed("Your computer answered 404.", status = 404)
            }
            assertEquals(ClipAudio.Result.NotKept, clips.fetch(job))
            assertEquals(1, fetches)
            assertFalse("404 must cache nothing on disk", File(dir, ClipAudio.pairingHash(pairingIdOf(pairingA))).exists())

            val coordinator = RecordingPlayCoordinator(rig.playback, clips) { rig.activePairing?.let(pairingIdOf) }
            val src = ReadAlongSource(ReadAlongSource.Audio.Clip(job, 0.0, 4.0), "Words only")
            assertEquals(
                RecordingPlayCoordinator.PlayOutcome.NotKept,
                coordinator.playClipResult(src, 0.0, coordinator.claim(), pairingIdOf(pairingA)),
            )

            val controller = ConversationPlaybackController(
                conversationId = convId,
                spans = listOf(RecordingSpan(job, 0.0, 4.0)),
                playback = rig.playback,
                clips = clips,
                pairingId = { rig.activePairing?.let(pairingIdOf) },
                scope = rig.scope,
            )
            val beforeConv = fetches
            controller.toggle()
            withTimeout(2_000) { while (controller.isFetching) delay(5) }
            assertTrue(controller.audioNotKept)
            assertFalse(controller.failed)
            assertEquals(beforeConv + 1, fetches)

            // Tapping again does not retry.
            controller.toggle()
            controller.playFrom(0)
            assertEquals("must not retry after 404", beforeConv + 1, fetches)
        } finally {
            rig.close()
            dir.deleteRecursively()
        }
    }

    @Test fun conversationControllerSeekAndPlayFromJobCancelInFlightFetch() = runBlocking {
        val dir = tempDir("clips-seek-cancel")
        val rig = TestPlayerRig(pairingA)
        try {
            val secondJob = "00000000-0000-4000-8000-000000000099"
            val clips = ClipAudio(dir, pairingIdOf, { rig.activePairing }) { _, id ->
                if (id == job) delay(300)
                byteArrayOf(0x4F, 0x67, 0x67, 0x53, 1, 2, 3)
            }
            val controller = ConversationPlaybackController(
                conversationId = convId,
                spans = listOf(
                    RecordingSpan(job, 0.0, 10.0),
                    RecordingSpan(secondJob, 5.0, 20.0),
                ),
                playback = rig.playback,
                clips = clips,
                pairingId = { rig.activePairing?.let(pairingIdOf) },
                scope = rig.scope,
            )
            // Start loading first span (slow), then immediately jump to a word in secondJob while isFetching is true.
            controller.toggle()
            assertTrue(controller.isFetching)
            controller.playFromJob(secondJob, 8.5)
            withTimeout(2_000) { while (controller.isFetching) delay(5) }
            assertEquals(1, controller.currentSpanIndex)
            assertTrue(controller.isCurrent)
            assertEquals(8.5, rig.playback.position, 0.01)

            // Seeking inside the active span seeks directly without refetching.
            controller.seek(14.0)
            assertEquals(1, controller.currentSpanIndex)
            assertEquals(9.0, rig.playback.position, 0.01)
            controller.dispose()
        } finally {
            rig.close()
            dir.deleteRecursively()
        }
    }
}
