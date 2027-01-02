package com.ericedouard.life.wake

import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.LifeError
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.abs
import kotlin.math.sin
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import com.ericedouard.life.signedVoice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure JVM tests + real ONNX Runtime parity check for Order V4 (on-device Hey Life wake word, C72/C73/C86):
 * - PCM normalization & real `lk_ship_std.onnx` CPU inference (determinism, chunk invariance, reset parity)
 * - `HeyLifeWakeGate` exact port of iOS clock/overflow/threshold/refractory/quiet rules
 * - `#5496` `WakeCheckMode` default-on rule (`wake` vs `everything`)
 * - `WakeModelAPI` HTTP contract (`200`, `304`, `404`, `401`, threshold bounds, `If-None-Match`)
 * - `WakeModelCache` SHA-256 verification, atomic flip, 304-deadlock guard, pruning, clear
 * - `HeyLifeDetector` state machine (inactive/busy drops, discontinuity reset, quiet suppression, hot-swap, pairing fence)
 */
class HeyLifeWakeTest {
    private val validClock = 1_800_000_000_000L

    private fun pcmTone(samples: Int, frequencyHz: Double = 440.0): ShortArray =
        ShortArray(samples) { i ->
            val t = i.toDouble() / WakeModelConstants.SAMPLE_RATE
            (sin(2.0 * Math.PI * frequencyHz * t) * 12_000.0).toInt().toShort()
        }

    private fun fakeDownloaded(
        bytes: ByteArray = "fake-onnx-model".toByteArray(),
        threshold: Float = 0.91f,
        name: String = "lk_priv_test.onnx",
        etagSuffix: String = ":0.91",
    ): WakeModelDownload.Downloaded {
        val sha = WakeModelConstants.sha256Hex(bytes)
        return WakeModelDownload.Downloaded(bytes = bytes, sha256 = "$sha$etagSuffix", threshold = threshold, name = name)
    }

    private class FakeSession(private val scoreOf: (ShortArray) -> Float = { 0f }) : WakeWordSession {
        var resets = 0
        var closed = false
        var calls = 0

        override fun predict(pcm: ShortArray): Float {
            calls++
            return scoreOf(pcm)
        }

        override fun reset() {
            resets++
        }

        override fun close() {
            closed = true
        }
    }

    @Test fun normalizePcm16MatchesLiveKitFloat32Scale() {
        val pcm = shortArrayOf(Short.MIN_VALUE, -16_384, 0, 16_384, Short.MAX_VALUE)
        val out = FloatArray(pcm.size)
        normalizePcm16(pcm, 0, pcm.size, out)
        assertEquals(-1.0f, out[0], 1e-6f)
        assertEquals(-0.5f, out[1], 1e-6f)
        assertEquals(0.0f, out[2], 1e-6f)
        assertEquals(0.5f, out[3], 1e-6f)
        assertEquals(32_767f / 32_768f, out[4], 1e-6f)
    }

    @Test fun realOnnxShippedModelMatchesAcrossChunkSizesAndReset() {
        val modelFile = File("../../voice-server/assets/lk_ship_std.onnx")
        assertTrue("Expected shipped model at ${modelFile.path}", modelFile.isFile)

        val clip = pcmTone(WakeModelConstants.CHUNK_SAMPLES * 30) // 2.4 s @ 16 kHz
        val zeros = ShortArray(WakeModelConstants.CHUNK_SAMPLES)

        OnnxWakeWordEngine.open(modelFile).use { session80 ->
            val zeroScore1 = session80.predict(zeros)
            assertTrue("Zero score must be finite in [0,1]: $zeroScore1", zeroScore1.isFinite() && zeroScore1 in 0f..1f)
            session80.reset()
            val zeroScore2 = session80.predict(zeros)
            assertEquals("Reset must reproduce zero-PCM score", zeroScore1, zeroScore2, 1e-6f)

            session80.reset()
            val perFrame80 = FloatArray(30) { idx ->
                val chunk = clip.copyOfRange(idx * 1_280, (idx + 1) * 1_280)
                session80.predict(chunk)
            }
            val max80 = perFrame80.max()
            assertTrue("Tone max score must be finite in [0,1]: $max80", max80.isFinite() && max80 in 0f..1f)

            // Feed exact same clip as 60 half-chunks (40 ms / 640 samples each).
            session80.reset()
            val perFrame40 = mutableListOf<Float>()
            for (idx in 0 until 60) {
                val half = clip.copyOfRange(idx * 640, (idx + 1) * 640)
                val s = session80.predict(half)
                if (idx % 2 == 0) assertEquals("Half chunk must wait for full 1,280 samples", 0f, s, 0f)
                else perFrame40 += s
            }
            assertEquals(30, perFrame40.size)
            for (i in 0 until 30) {
                assertTrue(
                    "Frame $i mismatch: 80ms=${perFrame80[i]} 40ms=${perFrame40[i]}",
                    abs(perFrame80[i] - perFrame40[i]) < 1e-5f,
                )
            }

            // Full clip in one call returns exact same peak score.
            OnnxWakeWordEngine.open(modelFile).use { fullSession ->
                val maxFull = fullSession.predict(clip)
                assertEquals("Full-clip peak score must match streaming peak", max80, maxFull, 1e-5f)
            }
        }
    }

    @Test fun wakeGateMatchesIosClockFallbackRefractoryAndQuietRules() {
        val gate = HeyLifeWakeGate()

        // Valid device clock: 75 packets * 20 ms = 1,500 ms.
        val span = HeyLifeWakeGate.pageSpan(validClock, packetCount = 75, receivedAtMillis = validClock + 2_000)
        assertTrue(span.hasValidDeviceClock)
        assertEquals(HeyLifeWakeGate.Range(validClock, validClock + 1_500), span.interval)

        // Invalid pre-2020 clock falls back to receivedAtMillis.
        val fallback = HeyLifeWakeGate.pageSpan(deviceTimeMillis = 0L, packetCount = 50, receivedAtMillis = validClock + 5_000)
        assertFalse(fallback.hasValidDeviceClock)
        assertEquals(HeyLifeWakeGate.Range(validClock + 4_000, validClock + 5_000), fallback.interval)

        // Addition overflow falls back safely to receivedAtMillis without throwing.
        val overflow = HeyLifeWakeGate.pageSpan(Long.MAX_VALUE - 10L, packetCount = 5, receivedAtMillis = validClock + 3_000)
        assertFalse(overflow.hasValidDeviceClock)
        assertEquals(validClock + 3_000, overflow.pageEndMillis)

        // Below threshold and NaN never fire.
        assertNull(gate.candidate(0.939f, 0.94f, validClock, 75, validClock + 1_500))
        assertNull(gate.candidate(Float.NaN, 0.94f, validClock, 75, validClock + 1_500))

        // Exact threshold fires without consuming refractory until accept().
        val first = gate.candidate(0.94f, 0.94f, validClock, 75, validClock + 1_500)
        assertNotNull(first)
        assertNull(gate.lastCandidateMillis)
        assertEquals(validClock, first!!.startMillis)
        assertEquals(validClock + 1_500, first.endMillis)

        // Suppressed candidate does NOT block a prompt subsequent candidate.
        val prompt = gate.candidate(0.99f, 0.94f, validClock + 500, 75, validClock + 2_000)
        assertNotNull(prompt)

        // Accepting advances refractory window by exactly 2,000 ms.
        gate.accept(first)
        assertEquals(validClock, gate.lastCandidateMillis)
        assertNull(gate.candidate(0.99f, 0.94f, validClock + 1_999, 75, validClock + 3_499))
        assertNotNull(gate.candidate(0.99f, 0.94f, validClock + 2_000, 75, validClock + 3_500))

        gate.reset()
        assertNull(gate.lastCandidateMillis)
    }

    @Test fun wakeCheckModeDefaultsToWakeEnoughPer5496() {
        assertEquals(WakeCheckMode.Wake, WakeCheckMode.of(null))
        assertEquals(WakeCheckMode.Wake, WakeCheckMode.of(""))
        assertEquals(WakeCheckMode.Wake, WakeCheckMode.of("wake"))
        assertEquals(WakeCheckMode.Wake, WakeCheckMode.of("future-mode"))
        assertTrue(WakeCheckMode.of(null).isWakeEnough)
        assertEquals(WakeCheckMode.Everything, WakeCheckMode.of("everything"))
        assertFalse(WakeCheckMode.of("everything").isWakeEnough)
    }

    @Test fun wakeModelApiHandlesHttpStatusesEtagAndThresholdBounds() = runBlocking {
        val modelBytes = "onnx-bytes".toByteArray()
        val expectedSha = WakeModelConstants.sha256Hex(modelBytes)
        var status = 200
        var headerThreshold = "0.88"
        var lastIfNoneMatch: String? = null
        var lastAuth: String? = null

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/wake-model") { ex ->
            lastIfNoneMatch = ex.requestHeaders.getFirst("If-None-Match")
            lastAuth = ex.requestHeaders.getFirst("authorization")
            when (status) {
                200 -> {
                    ex.responseHeaders.add("ETag", "\"$expectedSha:$headerThreshold\"")
                    ex.responseHeaders.add("X-Wake-Threshold", headerThreshold)
                    ex.responseHeaders.add("X-Wake-Model-Name", "lk_priv.onnx")
                    ex.sendResponseHeaders(200, modelBytes.size.toLong())
                    ex.responseBody.use { it.write(modelBytes) }
                }
                304 -> {
                    ex.sendResponseHeaders(304, -1)
                    ex.close()
                }
                else -> {
                    ex.sendResponseHeaders(status, -1)
                    ex.close()
                }
            }
        }
        server.start()
        try {
            val api = WakeModelAPI(
                Pairing("http://127.0.0.1:${server.address.port}", "tok-1"),
                signedVoice("tok-1"),
            )
            val got = api.download(ifNoneMatch = null) as WakeModelDownload.Downloaded
            assertEquals("Bearer tok-1", lastAuth)
            assertEquals("$expectedSha:0.88", got.sha256)
            assertEquals(0.88f, got.threshold, 1e-6f)
            assertEquals("lk_priv.onnx", got.name)
            assertTrue(got.bytes.contentEquals(modelBytes))

            // Invalid out-of-range threshold falls back to 0.94f.
            headerThreshold = "0.2"
            val clamped = api.download() as WakeModelDownload.Downloaded
            assertEquals(WakeModelConstants.DEFAULT_THRESHOLD, clamped.threshold, 1e-6f)

            status = 304
            assertEquals(WakeModelDownload.NotModified, api.download(ifNoneMatch = "\"$expectedSha:0.88\""))
            assertEquals("\"$expectedSha:0.88\"", lastIfNoneMatch)

            status = 404
            assertEquals(WakeModelDownload.NotFound, api.download())

            status = 401
            var gotUnknown = false
            try {
                api.download()
            } catch (_: LifeError.UnknownPhone) {
                gotUnknown = true
            }
            assertTrue(gotUnknown)
        } finally {
            server.stop(0)
        }
    }

    @Test fun wakeModelCacheVerifiesShaPrunesAvoids304DeadlockAndClears() {
        val dir = Files.createTempDirectory("wake-cache-test").toFile()
        try {
            val cache = WakeModelCache(dir)
            val first = fakeDownloaded("model-v1".toByteArray(), threshold = 0.92f)
            val bad = WakeModelDownload.Downloaded("tampered".toByteArray(), first.sha256, 0.92f, "bad.onnx")

            // SHA mismatch rejected without writing meta.json.
            assertEquals(
                CommitResult.Rejected("sha_mismatch"),
                cache.commit(bad, loadAndSmokeTest = { FakeSession() }),
            )
            assertNull(cache.readMeta())

            // Target SHA mismatch rejected.
            assertEquals(
                CommitResult.Rejected("target_sha_mismatch"),
                cache.commit(first, expectedTargetSha = "0".repeat(64), loadAndSmokeTest = { FakeSession() }),
            )
            assertNull(cache.readMeta())

            // Valid commit stores file and meta, and exposes ETag.
            val c1 = cache.commit(first, loadAndSmokeTest = { FakeSession() }) as CommitResult.Committed
            assertEquals(first.sha256, cache.cachedEtagIfModelPresent())
            assertTrue(c1.file.isFile)

            // Cancelled commit after smoke-test closes session, leaves old meta intact, and deletes candidate file.
            val aborted = fakeDownloaded("model-aborted".toByteArray(), threshold = 0.89f)
            val abortedSession = FakeSession()
            assertEquals(
                CommitResult.Rejected("cancelled"),
                cache.commit(aborted, loadAndSmokeTest = { abortedSession }, canCommit = { false }),
            )
            assertTrue(abortedSession.closed)
            assertEquals(first.sha256, cache.cachedEtagIfModelPresent())
            assertFalse(File(dir, "model-${WakeModelConstants.shaPrefix(aborted.sha256)}.onnx").exists())

            // Threshold update persists valid values and ignores out-of-range.
            assertFalse(cache.updateThreshold(0.2f))
            assertTrue(cache.updateThreshold(0.85f))
            assertEquals(0.85f, cache.readMeta()!!.threshold, 1e-6f)

            // Second model prunes the first .onnx file.
            val second = fakeDownloaded("model-v2".toByteArray(), threshold = 0.90f)
            val c2 = cache.commit(second, loadAndSmokeTest = { FakeSession() }) as CommitResult.Committed
            assertFalse(c1.file.exists())
            assertTrue(c2.file.isFile)

            // Deleted .onnx file returns null ETag (prevents 304 Not Modified deadlock).
            c2.file.delete()
            assertNull(cache.cachedEtagIfModelPresent())

            cache.clear()
            assertFalse(dir.exists())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun detectorHandlesDropsDiscontinuityQuietHotSwapAndPairingReset() = runBlocking {
        val dir = Files.createTempDirectory("wake-detector-test").toFile()
        try {
            val cache = WakeModelCache(dir)
            val v1 = fakeDownloaded("model-v1".toByteArray(), threshold = 0.94f)
            val v2 = fakeDownloaded("model-v2".toByteArray(), threshold = 0.90f)
            val v1Sha = WakeModelConstants.shaPrefix(v1.sha256)
            val v2Sha = WakeModelConstants.shaPrefix(v2.sha256)

            var nextDownload: WakeModelDownload = v1
            var downloadGate: CompletableDeferred<Unit>? = null
            var downloadStarted: CompletableDeferred<Unit>? = null
            var nextScore = 0.5f
            var quietNow = false
            val sessions = mutableListOf<FakeSession>()
            val wakes = mutableListOf<Triple<Long, Long, Float>>()
            val quietChecks = AtomicInteger(0)

            val detector = HeyLifeDetector(
                cache = cache,
                engineFactory = WakeWordEngineFactory { FakeSession { nextScore }.also { sessions += it } },
                download = {
                    downloadStarted?.complete(Unit)
                    downloadGate?.await()
                    nextDownload
                },
                isQuiet = { _, _ ->
                    quietChecks.incrementAndGet()
                    quietNow
                },
                onWakeCandidate = { start, end, score -> wakes += Triple(start, end, score) },
                nowMillis = { validClock + 1_500 },
            )

            // Inactive page dropped cleanly without touching busy counter.
            assertFalse(detector.observe(WakeAudioPage(1, validClock, 75, validClock + 1_500, pcmTone(1_280))))
            assertEquals(0, detector.health().droppedPages)

            // Enable while disconnected does not load yet.
            detector.setEnabled(true)
            assertFalse(detector.health().isLoaded)

            // Connect loads and smoke-tests v1 (1 predict + 1 reset during smoke test).
            detector.setConnected(true)
            assertTrue(detector.health().isLoaded)
            assertEquals(v1Sha, detector.health().loadedModelSha)
            assertEquals(1, sessions.single().calls)
            assertEquals(1, sessions.single().resets)

            // Discontinuity resets streaming state before predicting.
            nextScore = 0.96f
            quietNow = true
            assertTrue(detector.observe(WakeAudioPage(1, validClock, 75, validClock + 1_500, pcmTone(1_280))))
            assertEquals(0, wakes.size)
            assertEquals(1, quietChecks.get())
            // Gap from page 1 -> page 5 triggers reset.
            quietNow = false
            assertTrue(detector.observe(WakeAudioPage(5, validClock + 500, 75, validClock + 2_000, pcmTone(1_280))))
            assertEquals(2, sessions.single().resets)
            // Previous suppressed candidate did NOT consume refractory!
            assertEquals(1, wakes.size)

            // Synced threshold update applies live.
            detector.setEnabled(true, threshold = 0.98f)
            assertEquals(0.98f, detector.health().threshold, 1e-6f)
            assertTrue(detector.observe(WakeAudioPage(6, validClock + 5_000, 75, validClock + 6_500, pcmTone(1_280))))
            assertEquals("0.96 < 0.98 must not fire", 1, wakes.size)

            // Hot-swap on new modelSha swaps session and closes old one.
            nextDownload = v2
            detector.setEnabled(true, modelSha = v2Sha)
            assertEquals(v2Sha, detector.health().loadedModelSha)
            assertTrue(sessions[0].closed)

            // Pairing reset wipes cache and fences in-flight download.
            detector.resetForPairingChange()
            assertFalse(detector.health().isLoaded)
            assertFalse(dir.exists())

            downloadStarted = CompletableDeferred()
            downloadGate = CompletableDeferred()
            nextDownload = v1
            val pending = async {
                detector.setEnabled(true)
                detector.setConnected(true)
            }
            downloadStarted.await()
            detector.resetForPairingChange()
            downloadGate.complete(Unit)
            pending.await()
            assertFalse("Stale download must never install after pairing reset", detector.health().isLoaded)
            assertFalse(dir.exists())

            // Late wipe from an older pairing must NOT clear a newer pairing that already re-initialized.
            downloadStarted = null
            downloadGate = null
            nextDownload = v1
            detector.setEnabled(true)
            detector.setConnected(true)
            assertTrue(detector.health().isLoaded)
            assertEquals(v1Sha, detector.health().loadedModelSha)
            // Old pairing fences synchronously; new pairing loads v2 BEFORE the delayed wipe coroutine runs.
            detector.fenceForPairingChange()
            nextDownload = v2
            detector.setEnabled(true)
            detector.setConnected(true)
            assertTrue(detector.health().isLoaded)
            assertEquals(v2Sha, detector.health().loadedModelSha)
            // Delayed wipe arrives after new pairing is live: must be a no-op.
            detector.wipePendingForPairingChange()
            assertTrue("Late wipe must not unload the new pairing", detector.health().isLoaded)
            assertEquals(v2Sha, detector.health().loadedModelSha)
            assertEquals(v2.sha256, cache.cachedEtagIfModelPresent())
        } finally {
            dir.deleteRecursively()
        }
    }
}
