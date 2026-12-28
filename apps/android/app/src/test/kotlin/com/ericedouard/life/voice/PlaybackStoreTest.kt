package com.ericedouard.life.voice

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.dictation.DictationQuiet
import com.ericedouard.life.dictation.DictationRun
import com.ericedouard.life.dictation.openDictation
import com.ericedouard.life.pendant.LimitlessClock
import com.ericedouard.life.pendant.OmiRecord
import com.ericedouard.life.pendant.Outbox
import com.ericedouard.life.pendant.PendantStore
import com.ericedouard.life.pendant.Presses
import com.ericedouard.life.pendant.Uploader
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress
import java.util.Collections
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import com.ericedouard.life.signedVoice
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Covers T6a rules 1–14 and all strict review fixes: quiet-before-start, elapsed server spans, route selection, coalesced resume, pending cancellation, speed, completion, QuietRangesAPI, and SpeedPill. */
class PlaybackStoreTest {
    private class FakeClock(startMs: Long = 1_790_000_000_000L) {
        private val lock = Any()
        private var currentMs = startMs
        private val sleepers = linkedMapOf<Long, Pair<Long, CompletableDeferred<Unit>>>()
        private var nextId = 1L

        val nowMs: () -> Long = { synchronized(lock) { currentMs } }

        val sleepMs: suspend (Long) -> Unit = { durationMs ->
            val deferred = CompletableDeferred<Unit>()
            val id = synchronized(lock) {
                if (durationMs <= 0L) null else {
                    val key = nextId++
                    sleepers[key] = (currentMs + durationMs) to deferred
                    key
                }
            }
            if (id != null) {
                try {
                    deferred.await()
                } catch (e: CancellationException) {
                    synchronized(lock) { sleepers.remove(id) }
                    throw e
                }
            }
        }

        fun advanceBy(durationMs: Long) {
            val ready = synchronized(lock) {
                currentMs += durationMs
                val due = sleepers.entries.filter { it.value.first <= currentMs }
                due.forEach { sleepers.remove(it.key) }
                due.map { it.value.second }
            }
            ready.forEach { it.complete(Unit) }
        }
    }

    private class FakeBackend(private val events: MutableList<String>) : AudioBackend {
        override var positionSeconds: Double = 0.0
        override var durationSeconds: Double? = 60.0
        override var isPlaying: Boolean = false
        override var outputLatencySeconds: Double = 0.0
        var lastRate: Float = 1f
        var startReturns: Boolean = true
        var loadReturns: Boolean = true
        var routedOutputs: List<OutputPort>? = null
        private var completion: (() -> Unit)? = null
        private var focusLost: (() -> Unit)? = null
        private var seekComplete: ((Double) -> Unit)? = null
        private var routeChanged: (() -> Unit)? = null

        override fun loadBytes(bytes: ByteArray, rate: Float, onCompleted: () -> Unit): Boolean {
            events += "load"
            if (!loadReturns) return false
            lastRate = rate
            completion = onCompleted
            return true
        }

        override fun loadFile(file: File, startSeconds: Double, lengthSeconds: Double?, rate: Float, onCompleted: () -> Unit): Boolean {
            events += "loadFile"
            if (!loadReturns) return false
            lastRate = rate
            positionSeconds = startSeconds
            completion = onCompleted
            return true
        }

        override fun start(): Boolean {
            events += "start"
            if (!startReturns) return false
            isPlaying = true
            return true
        }

        override fun pause() {
            events += "pause"
            isPlaying = false
        }

        override fun seekTo(seconds: Double) {
            events += "seek:$seconds"
            positionSeconds = seconds
        }

        override fun setRate(rate: Float) {
            events += "rate:$rate"
            lastRate = rate
        }

        override fun setFocusLost(onLost: () -> Unit) { focusLost = onLost }
        override fun setSeekComplete(onLanded: (Double) -> Unit) { seekComplete = onLanded }
        override fun setRouteChanged(onChanged: () -> Unit) { routeChanged = onChanged }
        override fun activeOutputs(): List<OutputPort>? = routedOutputs

        override fun release() {
            events += "release"
            isPlaying = false
            completion = null
        }

        fun completeNaturally() { completion?.invoke() }
        fun loseFocus() { focusLost?.invoke() }
        fun landSeek(actualSeconds: Double) { seekComplete?.invoke(actualSeconds) }
        fun switchRouted(next: List<OutputPort>) { routedOutputs = next; routeChanged?.invoke() }
    }

    private class FakeRoutes(initial: List<OutputPort>) : AudioRouteMonitor {
        var current: List<OutputPort> = initial
        private var watcher: (() -> Unit)? = null

        override fun outputs(): List<OutputPort> = current

        override fun watch(onChanged: () -> Unit): () -> Unit {
            watcher = onChanged
            return { watcher = null }
        }

        fun switchTo(next: List<OutputPort>) {
            current = next
            watcher?.invoke()
        }
    }


    private data class SavedQuiet(val id: String, val span: QuietSpan, val pairingId: String)

    private class FakeOutbox(
        private val onSave: suspend (QuietRangeEntry) -> Boolean = { true },
    ) : QuietRangeOutbox {
        private val delegate = MemoryQuietRangeOutbox()
        override suspend fun save(entry: QuietRangeEntry, extra: QuietSpan?): Boolean =
            if (onSave(entry)) delegate.save(entry, extra) else false
        override suspend fun remove(id: String) = delegate.remove(id)
        override suspend fun all(): List<QuietRangeEntry> = delegate.all()
    }

    private val speaker = listOf(OutputPort(OutputPort.Kind.SPEAKER, name = "Speaker"))
    private val headphones = listOf(OutputPort(OutputPort.Kind.HEADPHONES, name = "Headphones"))

    @Test fun quietRangeSavedBeforeStartAndAbortsOnFailure() = runBlocking {
        val events = mutableListOf<String>()
        val saves = mutableListOf<SavedQuiet>()
        val clock = FakeClock()
        val backend = FakeBackend(events)
        val routes = FakeRoutes(speaker)
        var shouldFail = false
        val outbox = FakeOutbox { entry ->
            events += "reserve"
            if (shouldFail) false else true
        }
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = routes,
            quietWriter = { id, span, pairing, _ ->
                events += "post"
                saves += SavedQuiet(id, span, pairing)
                true
            },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
            quietOutbox = outbox,
        )
        try {
            val t0 = clock.nowMs()
            assertTrue(store.playBytes("clip-1", byteArrayOf(1, 2, 3)))
            val reserveIdx = events.indexOf("reserve")
            val startIdx = events.indexOf("start")
            assertTrue("30 s reservation must be persisted locally before start: $events", reserveIdx in 0 until startIdx)
            assertTrue("30 s reservation must NOT be posted to append-only server yet", saves.isEmpty())
            assertTrue(store.isHeardByPendant)
            val entry = outbox.all().single()
            assertFalse(entry.finalized)
            assertEquals("voice-pair-1", entry.pairingId)
            assertEquals(QuietSpan(t0 - 2_000L, t0 + 30_000L), entry.span)
            assertEquals(QuietSpan(t0 - 2_000L, t0 + 30_000L), store.localQuietReservation)

            store.stop()
            repeat(5) { yield() }
            assertEquals(1, saves.size)
            assertEquals(QuietSpan(t0 - 2_000L, t0 + 2_000L), saves.single().span)
            assertTrue("outbox must remove finalized entry after server 200", outbox.all().isEmpty())

            events.clear()
            shouldFail = true
            assertFalse("local save failure must abort playback", store.playBytes("clip-2", byteArrayOf(4, 5, 6)))
            assertFalse("start must never be called when local quiet save fails: $events", "start" in events)
            assertFalse(store.isPlaying)
            assertNull(store.playingID)
            assertNull(store.pendingID)
            assertFalse(store.isHeardByPendant)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun closingAfterThreeSecondsNeverPostsThirtySecondRangeToServer() = runBlocking {
        val saves = mutableListOf<SavedQuiet>()
        val clock = FakeClock()
        val backend = FakeBackend(mutableListOf())
        val outbox = MemoryQuietRangeOutbox()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(speaker),
            quietWriter = { id, span, pairing, _ ->
                saves += SavedQuiet(id, span, pairing)
                true
            },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
            quietOutbox = outbox,
        )
        try {
            val t0 = clock.nowMs()
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)))
            repeat(5) { yield() }
            assertTrue("no server POST while playing before finalize", saves.isEmpty())
            assertEquals(QuietSpan(t0 - 2_000L, t0 + 30_000L), outbox.all().single().span)

            clock.advanceBy(3_000L)
            repeat(5) { yield() }
            val closeMs = clock.nowMs()
            store.stop()
            repeat(5) { yield() }

            // Stopping after 3 s posts ONLY the shortened 5 s span (t0-2s..t0+5s), never the 30 s reservation.
            assertEquals(1, saves.size)
            assertEquals(QuietSpan(t0 - 2_000L, closeMs + 2_000L), saves.single().span)
            assertEquals(QuietSpan(t0 - 2_000L, closeMs + 2_000L), store.localQuietReservation)
            assertTrue(outbox.all().isEmpty())
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun crashBeforeRenewalFlushesFullThirtySecondReservationBeforeAudioUpload() = runBlocking {
        val dir = java.nio.file.Files.createTempDirectory("quiet-crash-test").toFile()
        val threads = Executors.newCachedThreadPool()
        val requestOrder = Collections.synchronizedList(mutableListOf<String>())
        var postedQuietBody = ""
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/quiet-ranges") { ex ->
                postedQuietBody = ex.requestBody.readBytes().decodeToString()
                requestOrder += "POST /quiet-ranges"
                val reply = "{}".toByteArray()
                ex.sendResponseHeaders(200, reply.size.toLong())
                ex.responseBody.use { it.write(reply) }
            }
            createContext("/sources/") { ex ->
                ex.requestBody.readBytes()
                requestOrder += "PUT ${ex.requestURI.path}"
                val reply = """{"highestPage":1,"labeledUntil":null}""".toByteArray()
                ex.responseHeaders.add("Content-Type", "application/json")
                ex.sendResponseHeaders(200, reply.size.toLong())
                ex.responseBody.use { it.write(reply) }
            }
            executor = threads
            start()
        }
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        try {
            val outboxFile = File(dir, FileQuietRangeOutbox.FILE_NAME)
            val proc1Outbox = FileQuietRangeOutbox(outboxFile) { 0L }
            val clock = FakeClock(startMs = 1_790_000_000_000L)
            val t0 = clock.nowMs()
            val pairing = Pairing("http://127.0.0.1:${server.address.port}", "tok")
            val pairingId = "pair-1"
            val proc1Player = PlaybackStore(
                backend = FakeBackend(mutableListOf()),
                routes = FakeRoutes(speaker),
                quietWriter = { _, _, _, _ -> fail("proc-1 must NOT post 30 s reservation live"); false },
                pairingId = { pairingId },
                scope = scope,
                nowMs = clock.nowMs,
                sleepMs = clock.sleepMs,
                quietOutbox = proc1Outbox,
                sessionId = "proc-1",
            )
            assertTrue(proc1Player.playBytes("clip-1", byteArrayOf(1)))
            assertTrue("nothing posted before crash", requestOrder.isEmpty())
            assertTrue("reservation must be persisted on disk", outboxFile.exists())

            // Simulate crash at t0 + 10s (before 15 s renewal) by abandoning proc-1 without calling stop().
            clock.advanceBy(10_000L)

            // Queue a pendant audio page to upload in proc-2.
            val audioOutbox = Outbox(File(dir, "audio"))
            val scratch = File(dir, "scratch").apply { mkdirs() }
            audioOutbox.append(Uploader.SHARED_SOURCE, listOf(1L to ByteArray(OmiRecord.SIZE) { it.toByte() }))
            audioOutbox.close()

            // New process (sessionId = "proc-2") runs Uploader.upload() BEFORE any audio page leaves.
            val proc2Outbox = FileQuietRangeOutbox(outboxFile)
            val uploader = Uploader(
                pairing = pairing,
                outbox = audioOutbox,
                scratch = scratch,
                http = OkHttpClient(),
                clock = LimitlessClock(PendantStore(FakePreferences())),
                presses = Presses(FakePreferences()),
                rebandFrom = { error("Unexpected reband") },
                quietOutbox = proc2Outbox,
                quietPairingId = pairingId,
                sessionId = "proc-2",
            )
            assertTrue(uploader.upload())
            assertEquals("POST /quiet-ranges", requestOrder.first())
            assertTrue(requestOrder.any { it.startsWith("PUT /sources/") })
            val posted = Json.parseToJsonElement(postedQuietBody).jsonObject
            assertEquals(java.time.Instant.ofEpochMilli(t0 - 2_000L).toString(), posted["startedAt"]!!.jsonPrimitive.content)
            assertEquals(java.time.Instant.ofEpochMilli(t0 + 30_000L).toString(), posted["endedAt"]!!.jsonPrimitive.content)
            assertTrue("flushed reservation must be removed from disk", proc2Outbox.all().isEmpty())
        } finally {
            scope.cancel()
            server.stop(0)
            threads.shutdownNow()
            dir.deleteRecursively()
        }
    }

    @Test fun concurrentPlaybackDefersAudioUploadUntilFinalizedAndFlushed() = runBlocking {
        val dir = java.nio.file.Files.createTempDirectory("quiet-concurrent-test").toFile()
        val threads = Executors.newCachedThreadPool()
        val requestOrder = Collections.synchronizedList(mutableListOf<String>())
        val quietPosted = CountDownLatch(1)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/quiet-ranges") { ex ->
                ex.requestBody.readBytes()
                requestOrder += "POST /quiet-ranges"
                val reply = "{}".toByteArray()
                ex.sendResponseHeaders(200, reply.size.toLong())
                ex.responseBody.use { it.write(reply) }
                quietPosted.countDown()
            }
            createContext("/sources/") { ex ->
                ex.requestBody.readBytes()
                requestOrder += "PUT ${ex.requestURI.path}"
                val reply = """{"highestPage":1,"labeledUntil":null}""".toByteArray()
                ex.responseHeaders.add("Content-Type", "application/json")
                ex.sendResponseHeaders(200, reply.size.toLong())
                ex.responseBody.use { it.write(reply) }
            }
            executor = threads
            start()
        }
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        try {
            val outboxFile = File(dir, FileQuietRangeOutbox.FILE_NAME)
            val quietOutbox = FileQuietRangeOutbox(outboxFile) { 0L }
            val clock = FakeClock(startMs = 1_790_000_000_000L)
            val pairing = Pairing("http://127.0.0.1:${server.address.port}", "tok")
            val pairingId = "pair-1"
            val http = OkHttpClient()
            val player = PlaybackStore(
                backend = FakeBackend(mutableListOf()),
                routes = FakeRoutes(speaker),
                quietWriter = { id, span, _, source -> QuietRangesAPI(pairing, http).put(id, span, source) },
                pairingId = { pairingId },
                scope = scope,
                nowMs = clock.nowMs,
                sleepMs = clock.sleepMs,
                quietOutbox = quietOutbox,
                sessionId = "proc-live",
            )
            val audioOutbox = Outbox(File(dir, "audio"))
            val scratch = File(dir, "scratch").apply { mkdirs() }
            audioOutbox.append(Uploader.SHARED_SOURCE, listOf(1L to ByteArray(OmiRecord.SIZE) { it.toByte() }))
            audioOutbox.close()

            assertTrue(player.playBytes("clip-1", byteArrayOf(1)))
            val uploader = Uploader(
                pairing = pairing,
                outbox = audioOutbox,
                scratch = scratch,
                http = http,
                clock = LimitlessClock(PendantStore(FakePreferences())),
                presses = Presses(FakePreferences()),
                quietOutbox = quietOutbox,
                quietPairingId = pairingId,
                sessionId = "proc-live",
            ) { error("Unexpected reband") }

            // While playback is active in the same process, audio upload MUST defer with IOException and send zero PUT /sources/.
            try {
                uploader.upload()
                fail("expected IOException while quiet reservation is active")
            } catch (_: IOException) {
            }
            assertTrue("no audio or quiet POST may leave while reservation is active: $requestOrder", requestOrder.isEmpty())

            // Stop playback: finalized range flushes, then audio uploads cleanly.
            clock.advanceBy(2_000L)
            player.stop()
            assertTrue("expected finalized quiet range POST", withContext(Dispatchers.IO) { quietPosted.await(5, TimeUnit.SECONDS) })
            withTimeout(5_000L) {
                while (quietOutbox.all().isNotEmpty()) yield()
            }
            assertEquals(listOf("POST /quiet-ranges"), requestOrder)
            assertTrue(uploader.upload())
            assertTrue(requestOrder.any { it.startsWith("PUT /sources/") })
        } finally {
            scope.cancel()
            server.stop(0)
            threads.shutdownNow()
            dir.deleteRecursively()
        }
    }

    @Test fun corruptQuietOutboxFailsClosedAndPreservesFile() = runBlocking {
        val dir = java.nio.file.Files.createTempDirectory("quiet-corrupt-test").toFile()
        try {
            val outboxFile = File(dir, FileQuietRangeOutbox.FILE_NAME).apply { writeText("{not valid json") }
            val corruptOutbox = FileQuietRangeOutbox(outboxFile)
            try {
                corruptOutbox.all()
                fail("corrupt outbox file must throw IOException")
            } catch (_: IOException) {
            }
            assertFalse("save must fail closed without overwriting corrupt file", corruptOutbox.save(
                QuietRangeEntry("id-1", "pair-1", 0L, 30_000L, finalized = false, sessionId = "s1"),
            ))
            assertEquals("{not valid json", outboxFile.readText())

            val audioOutbox = Outbox(File(dir, "audio"))
            val scratch = File(dir, "scratch").apply { mkdirs() }
            audioOutbox.append(Uploader.SHARED_SOURCE, listOf(1L to ByteArray(OmiRecord.SIZE) { it.toByte() }))
            audioOutbox.close()
            val uploader = Uploader(
                pairing = Pairing("http://127.0.0.1:1", "tok"),
                outbox = audioOutbox,
                scratch = scratch,
                http = OkHttpClient(),
                clock = LimitlessClock(PendantStore(FakePreferences())),
                presses = Presses(FakePreferences()),
                quietOutbox = corruptOutbox,
                quietPairingId = "pair-1",
            ) { error("Unexpected reband") }
            for (contents in listOf("{not valid json",
                """[{"id":"q","pairingId":"p","startMs":1,"endMs":86400002,"finalized":true,"sessionId":"old"}]""",
                """[{"id":"q","pairingId":"p","startMs":1,"endMs":9223372036854775807,"finalized":true,"sessionId":"old"}]""")) {
                outboxFile.writeText(contents)
                assertFalse(corruptOutbox.flushDue("p", "new") { _, _, _, _ -> fail("damaged entry sent"); false })
                val failure = runCatching { uploader.upload() }.exceptionOrNull()
                assertEquals("Recordings are waiting because your computer couldn’t save which audio to skip.", failure?.message)
                assertEquals(contents, outboxFile.readText())
                assertEquals(1L, audioOutbox.count)
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun cancelledStartsExpireAtThirtyElapsedSecondsInTheSameProcess() = runBlocking {
        val dir = java.nio.file.Files.createTempDirectory("quiet-cancel").toFile()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        try {
            var tick = 100L
            val disk = FileQuietRangeOutbox(File(dir, "quiet")) { tick }
            val committed = CompletableDeferred<Unit>()
            val interrupted = object : QuietRangeOutbox by disk {
                override suspend fun save(entry: QuietRangeEntry, extra: QuietSpan?): Boolean {
                    check(disk.save(entry, extra))
                    if (committed.complete(Unit)) kotlinx.coroutines.awaitCancellation()
                    return true
                }
            }
            val posted = mutableListOf<QuietSpan>()
            val player = PlaybackStore(FakeBackend(mutableListOf()), FakeRoutes(speaker),
                { _, span, _, _ -> posted.add(span) }, { "p" }, scope, nowMs = { tick },
                quietOutbox = interrupted, sessionId = "live")
            val playback = async { player.playBytes("clip", byteArrayOf(1)) }
            committed.await()
            playback.cancel()
            playback.join()
            assertFalse(player.isHeardByPendant)
            assertNull(player.pendingID)
            assertNull(player.localQuietReservation)

            val ready = CompletableDeferred<Unit>()
            val release = CountDownLatch(1)
            var finished = false
            val abandoned = DictationQuiet(disk, "p", "live", tick, { tick }, { tick - 100 })
            val dictation = async {
                openDictation {
                    check(abandoned.mark(false))
                    ready.complete(Unit)
                    check(release.await(5, TimeUnit.SECONDS))
                    DictationRun(level = { 0f }) { finished = true; byteArrayOf() }
                }
            }
            ready.await()
            dictation.cancel()
            release.countDown()
            dictation.join()
            assertTrue("cancelled handoff must finish the microphone", finished)
            assertEquals(listOf(100L, 100L), disk.all().map { it.reservedAtElapsedMs })
            val pages = Outbox(dir)
            pages.append(Uploader.SHARED_SOURCE, listOf(1L to ByteArray(OmiRecord.SIZE)))
            pages.close()
            FakeLife().use { host ->
                val sent = Collections.synchronizedList(mutableListOf<String>())
                host.voice { request ->
                    request.requestBody.readBytes()
                    sent += "audio"
                    request.answer(200, """{"highestPage":1,"labeledUntil":null}""")
                }
                val prefs = FakePreferences()
                val uploader = Uploader(Pairing(host.origin + "/voice", "phone"), pages, dir, OkHttpClient(),
                    LimitlessClock(PendantStore(prefs)), Presses(prefs), quietOutbox = disk,
                    quietWriter = QuietRangeWriter { _, _, _, source -> sent.add(source) },
                    quietPairingId = "p", sessionId = "live") { error("Unexpected reband") }
                tick += 29_999
                assertTrue(runCatching { uploader.upload() }.exceptionOrNull() is IOException)
                assertTrue(sent.isEmpty())
                tick++
                assertTrue(uploader.upload())
                assertEquals(listOf("playback", "dictation", "audio"), sent)
                assertEquals(0L, pages.count)
            }
            tick += 26 * 3_600_000L
            player.stop()
            assertFalse(abandoned.mark(true))
            assertTrue(posted.isEmpty())
            assertTrue(disk.all().isEmpty())
            val start = tick
            assertTrue(player.playBytes("real", byteArrayOf(1)))
            tick += 3_000
            player.stop()
            withTimeout(5_000) { while (disk.all().isNotEmpty()) yield() }
            assertEquals(listOf(QuietSpan(start - 2_000, start + 5_000)), posted)
            val next = DictationQuiet(disk, "p", "live", tick, { tick }, { tick - start - 3_000 })
            assertTrue(next.mark(false))
            tick += 4_000
            assertTrue(next.mark(true))
            assertEquals(8_000L, disk.all().single().span.durationMs)
            assertTrue(disk.flushDue("p", "live") { _, _, _, _ -> true })
            assertTrue(disk.all().isEmpty())
        } finally {
            scope.cancel()
            dir.deleteRecursively()
        }
    }

    @Test fun failedResumeReleasesPlayerAndLateStopCannotExtendLastReservation() = runBlocking {
        val events = mutableListOf<String>()
        val backend = FakeBackend(events)
        var tick = 0L
        val outbox = MemoryQuietRangeOutbox()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val player = PlaybackStore(backend, FakeRoutes(speaker), { _, _, _, _ -> true }, { "p" }, scope,
            nowMs = { tick }, quietOutbox = outbox)
        try {
            assertTrue(player.playBytes("clip", byteArrayOf(1)))
            player.pause()
            repeat(5) { yield() }
            events.clear()
            backend.startReturns = false
            assertFalse(player.resume())
            assertEquals(listOf("start", "release"), events)
            assertNull(player.playingID)
            assertFalse(player.isHeardByPendant)
            repeat(5) { yield() }
            backend.startReturns = true
            assertTrue(player.playBytes("clip", byteArrayOf(1)))
            tick += 7_200_000
            player.stop()
            repeat(5) { yield() }
            assertEquals(30_000L, outbox.all().single().endMs)
        } finally { scope.cancel() }
    }

    @Test fun dictationRetriesWithinItsReservationAndStopsExtendingAfterFailure() = runBlocking {
        var tick = 0L
        var failures = 0
        val disk = FakeOutbox { if (failures > 0) { failures--; false } else true }
        val mark = DictationQuiet(disk, "p", "live", 0L, { tick }, { tick })
        assertTrue(mark.mark(false))
        tick = 15_000
        failures = 1
        assertTrue(mark.renew { tick += it })
        assertEquals(20_000L, tick)
        assertEquals(50_000L, disk.all().single().endMs)
        tick += 15_000
        failures = 2
        assertFalse(mark.renew { tick += it })
        assertEquals(40_000L, tick)
        assertTrue(mark.mark(true))
        assertEquals(42_000L, disk.all().single().endMs)
    }

    @Test fun successfulRenewalsCoverTheWholeRecordingAndItsFinalPadding() = runBlocking {
        var tick = 0L
        val disk = MemoryQuietRangeOutbox()
        val mark = DictationQuiet(disk, "p", "live", 0L, { tick }, { tick })
        assertTrue(mark.mark(false))
        repeat(39) {
            tick += 15_000
            assertTrue(mark.renew { error("unexpected retry") })
        }
        tick += 15_000
        assertTrue(mark.mark(true))
        assertEquals(QuietSpan(-2_000L, 602_000L), disk.all().single().span)
    }

    @Test fun aJumpCannotExpirePlaybackAndRestartPostsBothSavedIntervals() = runBlocking {
        val dir = java.nio.file.Files.createTempDirectory("quiet-jump").toFile()
        try {
            val file = File(dir, FileQuietRangeOutbox.FILE_NAME)
            var tick = 0L
            val disk = FileQuietRangeOutbox(file) { tick }
            val start = 1_790_000_000_000L
            val spans = quietSpans(start, 15_000, start + 21_615_000, false)
            val entry = QuietRangeEntry("q", "p", spans.first().startMs, spans.first().endMs, false, "live")
            assertTrue(disk.save(entry))
            tick = 15_000L
            assertTrue(disk.save(entry, spans.last()))
            tick = 30_000L
            assertTrue(disk.flushDue("p", "live") { _, _, _, _ -> error("live reservation") })
            assertEquals(2, disk.all().size)
            val sent = mutableListOf<QuietSpan>()
            assertTrue(FileQuietRangeOutbox(file).flushDue("p", "restart") { _, span, _, _ -> sent.add(span) })
            assertEquals(spans, sent)
            assertTrue(disk.all().isEmpty())
            assertTrue(disk.save(entry, spans.last()))
            assertTrue(disk.save(entry.copy(finalized = true)))
            assertEquals(listOf(entry.copy(finalized = true)), disk.all())
        } finally { dir.deleteRecursively() }
    }

    @Test fun restartPostsValidPiecesForClockJumpsAndPreviouslyStoredBadRanges() = runBlocking {
        val dir = java.nio.file.Files.createTempDirectory("quiet-clock").toFile()
        try {
            val file = File(dir, FileQuietRangeOutbox.FILE_NAME)
            val disk = FileQuietRangeOutbox(file) { 0L }
            val start = 1_790_000_000_000L
            assertTrue(disk.save(QuietRangeEntry("dictation-old", "p", start, start + 900_000L,
                false, "crashed", "dictation")))
            assertTrue(disk.save(QuietRangeEntry("bad", "p", start, start - 60_000, true, "old", "")))
            assertTrue(disk.save(QuietRangeEntry("zero", "p", start, start, true, "old", "x".repeat(201))))
            val sent = mutableListOf<Pair<String, QuietSpan>>()
            val restarted = FileQuietRangeOutbox(file)
            assertTrue(restarted.flushDue("p", "new") { id, span, _, source ->
                assertEquals(id, UUID.fromString(id).toString())
                assertTrue(span.durationMs in 1L..600_000L)
                sent += source to span
                true
            })
            assertEquals(listOf("dictation", "dictation", "playback", "playback"), sent.map { it.first })
            val tenMinutes = QuietSpan(start, start + 600_000L)
            assertEquals(listOf(tenMinutes, QuietSpan(tenMinutes.endMs, start + 900_000L), tenMinutes, tenMinutes),
                sent.map { it.second })
            assertTrue(restarted.all().isEmpty())
        } finally { dir.deleteRecursively() }
    }

    @Test fun retryableQuietFlushFailureThrowsSoWorkerRetries() = runBlocking {
        val dir = java.nio.file.Files.createTempDirectory("quiet-retry-test").toFile()
        val threads = Executors.newCachedThreadPool()
        val requestOrder = Collections.synchronizedList(mutableListOf<String>())
        var quietStatus = 503
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/quiet-ranges") { ex ->
                ex.requestBody.readBytes()
                requestOrder += "POST /quiet-ranges:$quietStatus"
                val reply = "{}".toByteArray()
                ex.sendResponseHeaders(quietStatus, reply.size.toLong())
                ex.responseBody.use { it.write(reply) }
            }
            createContext("/sources/") { ex ->
                ex.requestBody.readBytes()
                requestOrder += "PUT ${ex.requestURI.path}"
                val reply = """{"highestPage":1,"labeledUntil":null}""".toByteArray()
                ex.responseHeaders.add("Content-Type", "application/json")
                ex.sendResponseHeaders(200, reply.size.toLong())
                ex.responseBody.use { it.write(reply) }
            }
            executor = threads
            start()
        }
        try {
            val outboxFile = File(dir, FileQuietRangeOutbox.FILE_NAME)
            val quietOutbox = FileQuietRangeOutbox(outboxFile) { 0L }
            var first = true
            val audioOutbox = Outbox(File(dir, "audio"))
            val scratch = File(dir, "scratch").apply { mkdirs() }
            audioOutbox.append(Uploader.SHARED_SOURCE, listOf(1L to ByteArray(OmiRecord.SIZE) { it.toByte() }))
            val uploader = Uploader(
                pairing = Pairing("http://127.0.0.1:${server.address.port}", "tok"),
                outbox = audioOutbox,
                scratch = scratch,
                http = OkHttpClient(),
                clock = LimitlessClock(PendantStore(FakePreferences())),
                presses = Presses(FakePreferences()),
                quietOutbox = quietOutbox,
                quietPairingId = "pair-1",
                flushWakeCancels = {
                    // A recording closes while the worker waits. Its new mark must precede the first PUT.
                    if (first) {
                        first = false
                        assertTrue(quietOutbox.save(QuietRangeEntry("q1", "pair-1", 1000L, 6000L, true, "s1")))
                        audioOutbox.close()
                    }
                    true
                },
            ) { error("Unexpected reband") }

            for (refusal in listOf(503, 401, 400)) {
                quietStatus = refusal
                requestOrder.clear()
                val failure = runCatching { uploader.upload() }.exceptionOrNull()
                assertTrue(failure is IOException)
                assertEquals("Recordings are waiting because your computer couldn’t save which audio to skip.", failure?.message)
                assertEquals(listOf("POST /quiet-ranges:$refusal"), requestOrder)
                assertEquals(1, quietOutbox.all().size)
                assertEquals(1L, audioOutbox.count)
            }

            // Once server recovers, quiet range flushes strictly before audio upload.
            quietStatus = 200
            assertTrue(uploader.upload())
            assertEquals("POST /quiet-ranges:200", requestOrder[1])
            assertTrue(requestOrder[2].startsWith("PUT /sources/"))
            assertTrue(quietOutbox.all().isEmpty())
        } finally {
            server.stop(0)
            threads.shutdownNow()
            dir.deleteRecursively()
        }
    }

    @Test fun finalizingBetweenFlushDueAndCheckStillDefersAudioUpload() = runBlocking {
        val dir = java.nio.file.Files.createTempDirectory("quiet-interleave-test").toFile()
        try {
            val backing = MemoryQuietRangeOutbox()
            val entry = QuietRangeEntry("q-race", "pair-1", 1000L, 31_000L, finalized = false, sessionId = "s1")
            backing.save(entry)
            // Deterministic interleaving: playback finalizes the entry right after flushDue finds nothing due.
            val racingOutbox = object : QuietRangeOutbox by backing {
                override suspend fun flushDue(
                    pairingId: String,
                    activeSessionId: String,
                    writer: QuietRangeWriter,
                ): Boolean {
                    val ok = backing.flushDue(pairingId, activeSessionId, writer)
                    backing.save(entry.copy(endMs = 6000L, finalized = true))
                    return ok
                }
            }
            val audioOutbox = Outbox(File(dir, "audio"))
            val scratch = File(dir, "scratch").apply { mkdirs() }
            audioOutbox.append(Uploader.SHARED_SOURCE, listOf(1L to ByteArray(OmiRecord.SIZE) { it.toByte() }))
            audioOutbox.close()
            val uploader = Uploader(
                pairing = Pairing("http://127.0.0.1:1", "tok"),
                outbox = audioOutbox,
                scratch = scratch,
                http = OkHttpClient(),
                clock = LimitlessClock(PendantStore(FakePreferences())),
                presses = Presses(FakePreferences()),
                quietOutbox = racingOutbox,
                quietPairingId = "pair-1",
                sessionId = "s1",
            ) { error("Unexpected reband") }

            try {
                uploader.upload()
                fail("Uploader must defer audio when a finalized quiet range remains in the outbox")
            } catch (e: IOException) {
                assertEquals("Quiet range still pending; audio upload deferred", e.message)
            }
            assertEquals(1L, audioOutbox.count)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun outputLatencyAccountsForHalBufferAndBluetoothRouteFloor() {
        assertEquals(0.0, halOutputBufferSeconds(null, 48_000), 0.0001)
        assertEquals(0.01, halOutputBufferSeconds(480, 48_000), 0.0001)
        assertEquals(0.01, estimateOutputLatencySeconds(0.0, speaker, 0.01), 0.0001)
        assertEquals(0.01, estimateOutputLatencySeconds(0.0, headphones, 0.01), 0.0001)
        assertEquals(
            BLUETOOTH_A2DP_LATENCY_FLOOR_SECONDS,
            estimateOutputLatencySeconds(0.0, listOf(OutputPort(OutputPort.Kind.BLUETOOTH_A2DP)), 0.01),
            0.0001,
        )
        assertEquals(
            BLUETOOTH_LE_LATENCY_FLOOR_SECONDS,
            estimateOutputLatencySeconds(0.0, listOf(OutputPort(OutputPort.Kind.BLUETOOTH_LE)), 0.01),
            0.0001,
        )
        assertEquals(
            0.35,
            estimateOutputLatencySeconds(0.35, listOf(OutputPort(OutputPort.Kind.BLUETOOTH_A2DP)), 0.01),
            0.0001,
        )
    }

    @Test fun clipListenControllerSupersedesPendingClipBeforeDownloadStarts() = runBlocking {
        val events = mutableListOf<String>()
        val gateA = CompletableDeferred<Boolean>()
        val gateBDownload = CompletableDeferred<ByteArray>()
        val clock = FakeClock()
        val backend = FakeBackend(events)
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        var gateFirst = true
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(speaker),
            quietWriter = { _, _, _, _ -> true },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
            quietOutbox = FakeOutbox {
                if (gateFirst) {
                    gateFirst = false
                    gateA.await()
                } else true
            },
        )
        try {
            val controller = ClipListenController(store)
            val aJob = async {
                controller.toggle("clip-a") {
                    events += "download-a"
                    byteArrayOf(1)
                }
            }
            repeat(5) { yield() }
            assertEquals("clip-a", store.pendingID)
            assertFalse("clip-a must not have started yet", "start" in events)

            // User taps clip-b while clip-a is awaiting quiet confirmation: clip-a must be cancelled BEFORE clip-b downloads.
            val bJob = async {
                controller.toggle("clip-b") {
                    events += "download-b-start"
                    assertNull("clip-a pendingID must be cleared before clip-b downloads", store.pendingID)
                    gateBDownload.await()
                }
            }
            repeat(5) { yield() }
            assertTrue("download-b-start" in events)

            // Now clip-a's quiet gate resolves — clip-a must NEVER start.
            gateA.complete(true)
            aJob.await()
            assertFalse("superseded clip-a must never start: $events", "start" in events)

            gateBDownload.complete(byteArrayOf(2))
            bJob.await()
            assertEquals("clip-b", store.playingID)
            assertTrue(store.isPlaying)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun doubleResumeCoalescesAroundPendingQuietSaveAndAbortsOnFailure() = runBlocking {
        val events = mutableListOf<String>()
        var gateResumes = false
        var resumeQuietCalls = 0
        val gate = CompletableDeferred<Boolean>()
        val clock = FakeClock()
        val backend = FakeBackend(events)
        val outbox = FakeOutbox {
            if (!gateResumes) true else {
                resumeQuietCalls++
                gate.await()
            }
        }
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(speaker),
            quietWriter = { _, _, _, _ -> true },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
            quietOutbox = outbox,
        )
        try {
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)))
            repeat(5) { yield() }
            store.pause()
            repeat(5) { yield() }
            events.clear()
            gateResumes = true

            val r1 = async { store.resume() }
            val r2 = async { store.resume() }
            repeat(5) { yield() }
            assertEquals("concurrent resumes must coalesce to one quiet reservation", 1, resumeQuietCalls)
            assertFalse("neither resume may start before quiet confirms: $events", "start" in events)

            gate.complete(false)
            assertFalse(r1.await())
            assertFalse(r2.await())
            assertFalse("failed quiet save must block both resumes: $events", "start" in events)
            assertEquals(1, events.count { it == "release" })
            assertNull(store.playingID)
            assertFalse(store.isPlaying)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun stopIfCancelsPendingStartBeforeQuietSaveCompletes() = runBlocking {
        val events = mutableListOf<String>()
        val gate = CompletableDeferred<Boolean>()
        val clock = FakeClock()
        val backend = FakeBackend(events)
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(speaker),
            quietWriter = { _, _, _, _ -> true },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
            quietOutbox = FakeOutbox { gate.await() },
        )
        try {
            val attempt = async { store.playBytes("clip-1", byteArrayOf(1)) }
            repeat(5) { yield() }
            assertEquals("clip-1", store.pendingID)
            assertNull(store.playingID)

            // User taps Yes/No or leaves the page while quiet POST is still in flight.
            store.stopIf("clip-1")
            gate.complete(true)
            assertFalse(attempt.await())
            assertFalse("dismissed clip must never start: $events", "start" in events)
            assertFalse(store.isPlaying)
            assertNull(store.playingID)
            assertNull(store.pendingID)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun pairingChangeDuringQuietSaveAbortsWithoutStarting() = runBlocking {
        val events = mutableListOf<String>()
        val clock = FakeClock()
        val backend = FakeBackend(events)
        val gate = CompletableDeferred<Boolean>()
        var currentPairing: String? = "voice-old"
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(speaker),
            quietWriter = { _, _, _, _ -> true },
            pairingId = { currentPairing },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
            quietOutbox = FakeOutbox {
                events += "quiet"
                gate.await()
            },
        )
        try {
            val attempt = async { store.playBytes("clip-1", byteArrayOf(1)) }
            repeat(5) { yield() }
            currentPairing = "voice-new"
            gate.complete(true)
            assertFalse(attempt.await())
            assertFalse("start must never be called after voice pairing changed: $events", "start" in events)
            assertFalse(store.isPlaying)
            assertFalse(store.isHeardByPendant)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun unpairedPlaybackPlaysWithoutArmingDeadline() = runBlocking {
        val events = mutableListOf<String>()
        val clock = FakeClock()
        val backend = FakeBackend(events)
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(speaker),
            quietWriter = { _, _, _, _ -> fail("must not write quiet range when unpaired"); false },
            pairingId = { null },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
        )
        try {
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)))
            repeat(5) { yield() }
            assertTrue(store.isPlaying)
            assertFalse(store.isHeardByPendant)
            clock.advanceBy(60_000L)
            repeat(5) { yield() }
            assertTrue("unpaired playback must not stop at 28s", store.isPlaying)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun playingNewStopsPreviousAndFiresNoOnEndedForOld() = runBlocking {
        val backend = FakeBackend(mutableListOf())
        val clock = FakeClock()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(headphones),
            quietWriter = { _, _, _, _ -> true },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
        )
        try {
            var oldEnded = 0
            var newEnded = 0
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)) { oldEnded++ })
            assertTrue(store.playBytes("clip-2", byteArrayOf(2)) { newEnded++ })
            assertEquals("clip-2", store.playingID)
            assertEquals(0, oldEnded)
            backend.completeNaturally()
            assertEquals(0, oldEnded)
            assertEquals(1, newEnded)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun pauseHoldsPositionResumeRewritesQuietWhenOutLoudAndStopClosesQuiet() = runBlocking {
        val events = mutableListOf<String>()
        val saves = mutableListOf<SavedQuiet>()
        val clock = FakeClock()
        val backend = FakeBackend(events)
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(speaker),
            quietWriter = { id, span, pairing, _ ->
                saves += SavedQuiet(id, span, pairing)
                true
            },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
            quietOutbox = FakeOutbox {
                events += "quiet"
                true
            },
        )
        try {
            val t0 = clock.nowMs()
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)))
            repeat(5) { yield() }
            store.seek(12.5)
            clock.advanceBy(5_000L)
            repeat(5) { yield() }
            store.pause()
            repeat(5) { yield() }
            assertFalse(store.isPlaying)
            assertEquals("clip-1", store.playingID)
            assertEquals(12.5, store.position, 0.001)
            assertFalse(store.isHeardByPendant)
            assertEquals(QuietSpan(t0 - 2_000L, t0 + 7_000L), saves.last().span)

            events.clear()
            assertTrue(store.resume())
            repeat(5) { yield() }
            val quietIdx = events.indexOf("quiet")
            val startIdx = events.indexOf("start")
            assertTrue("resume out loud must save quiet before start: $events", quietIdx in 0 until startIdx)
            assertTrue(store.isPlaying)
            assertTrue(store.isHeardByPendant)

            val tResume = clock.nowMs()
            clock.advanceBy(3_000L)
            repeat(5) { yield() }
            store.stop()
            repeat(5) { yield() }
            assertFalse(store.isPlaying)
            assertNull(store.playingID)
            assertEquals(QuietSpan(tResume - 2_000L, tResume + 5_000L), saves.last().span)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun routeChangeAndRoutedDevicePreferSelectedHeadphonesOverAllOutputs() = runBlocking {
        val events = mutableListOf<String>()
        val saves = mutableListOf<SavedQuiet>()
        val clock = FakeClock()
        val backend = FakeBackend(events)
        val routes = FakeRoutes(speaker)
        backend.routedOutputs = headphones
        var failQuiet = false
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = routes,
            quietWriter = { id, span, pairing, _ ->
                events += "quiet"
                saves += SavedQuiet(id, span, pairing)
                true
            },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
            quietOutbox = FakeOutbox {
                events += "reserve"
                !failQuiet
            },
        )
        try {
            // Even if fallback routes list speaker, backend.routedOutputs (headphones) wins.
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)))
            repeat(5) { yield() }
            assertTrue("routed headphones must not write quiet range", saves.isEmpty())

            // Headphones -> speaker pauses until quiet reservation is saved, then resumes.
            events.clear()
            val tSpeaker = clock.nowMs()
            backend.switchRouted(speaker)
            repeat(5) { yield() }
            assertTrue(store.isPlaying)
            assertTrue(store.isHeardByPendant)
            assertEquals(listOf("pause", "reserve", "start"), events)
            assertEquals(QuietSpan(tSpeaker - 2_000L, tSpeaker + 30_000L), store.localQuietReservation)
            assertTrue("30 s reservation must stay local until closed", saves.isEmpty())

            // Speaker -> headphones closes padded span and posts ONLY the elapsed 4 s span.
            clock.advanceBy(4_000L)
            repeat(5) { yield() }
            backend.switchRouted(headphones)
            repeat(5) { yield() }
            assertFalse(store.isHeardByPendant)
            assertEquals(QuietSpan(tSpeaker - 2_000L, tSpeaker + 6_000L), saves.last().span)

            // Headphones -> speaker when save fails must stop playback.
            failQuiet = true
            backend.switchRouted(speaker)
            repeat(5) { yield() }
            assertFalse(store.isPlaying)
            assertNull(store.playingID)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun routeSwitchBackToHeadphonesDuringSaveDoesNotLeaveRefreshRunning() = runBlocking {
        val events = mutableListOf<String>()
        val saves = mutableListOf<SavedQuiet>()
        val gate = CompletableDeferred<Boolean>()
        val clock = FakeClock()
        val backend = FakeBackend(events)
        val routes = FakeRoutes(headphones)
        var reserveCount = 0
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = routes,
            quietWriter = { id, span, pairing, _ ->
                saves += SavedQuiet(id, span, pairing)
                true
            },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
            quietOutbox = FakeOutbox {
                reserveCount++
                if (reserveCount == 1) gate.await() else true
            },
        )
        try {
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)))
            repeat(5) { yield() }
            routes.switchTo(speaker)
            repeat(5) { yield() }
            routes.switchTo(headphones)
            repeat(5) { yield() }
            gate.complete(true)
            repeat(5) { yield() }
            assertTrue(store.isPlaying)
            assertFalse(store.isHeardByPendant)
            val countAfter = saves.size
            clock.advanceBy(30_000L)
            repeat(5) { yield() }
            assertTrue("deadline from cancelled speaker save must not stop headphones playback", store.isPlaying)
            assertEquals("no quiet refresh should run once back on headphones", countAfter, saves.size)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun quietRenewalExtendsEvery15SecondsKeepingOriginalStart() = runBlocking {
        val saves = mutableListOf<SavedQuiet>()
        val clock = FakeClock()
        val backend = FakeBackend(mutableListOf())
        val outbox = MemoryQuietRangeOutbox()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(speaker),
            quietWriter = { id, span, pairing, _ ->
                saves += SavedQuiet(id, span, pairing)
                true
            },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
            quietOutbox = outbox,
        )
        try {
            val t0 = clock.nowMs()
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)))
            // Yield so startQuietRefresh registers its 15 s sleeper before advancing the fake clock.
            repeat(5) { yield() }
            assertTrue("no server POST before close/crash", saves.isEmpty())
            assertEquals(QuietSpan(t0 - 2_000L, t0 + 30_000L), outbox.all().single().span)
            assertEquals(QuietSpan(t0 - 2_000L, t0 + 30_000L), store.localQuietReservation)
            val id0 = outbox.all().single().id

            clock.advanceBy(15_000L)
            repeat(10) { yield() }
            assertTrue(saves.isEmpty())
            assertEquals("same id renewed in place", id0, outbox.all().single().id)
            assertEquals(QuietSpan(t0 - 2_000L, t0 + 45_000L), outbox.all().single().span)
            assertEquals(QuietSpan(t0 - 2_000L, t0 + 45_000L), store.localQuietReservation)

            clock.advanceBy(15_000L)
            repeat(10) { yield() }
            assertTrue(saves.isEmpty())
            assertEquals(id0, outbox.all().single().id)
            assertEquals(QuietSpan(t0 - 2_000L, t0 + 60_000L), outbox.all().single().span)
            assertEquals(QuietSpan(t0 - 2_000L, t0 + 60_000L), store.localQuietReservation)

            // Stopping posts the elapsed span once (t0-2s..t0+32s) and removes the outbox entry.
            store.stop()
            repeat(5) { yield() }
            assertEquals(1, saves.size)
            assertEquals(QuietSpan(t0 - 2_000L, t0 + 32_000L), saves.single().span)
            assertTrue(outbox.all().isEmpty())
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun speedHoldsAcrossPauseResumeSeekAndResetsOnStopOrNewRecording() = runBlocking {
        val backend = FakeBackend(mutableListOf())
        val clock = FakeClock()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(headphones),
            quietWriter = { _, _, _, _ -> true },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
        )
        try {
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)))
            assertEquals(1f, store.rate, 0.001f)
            store.chooseRate(1.5f)
            assertEquals(1.5f, store.rate, 0.001f)

            store.pause()
            assertEquals(1.5f, store.rate, 0.001f)
            // Selecting 1x while paused updates backend pendingRate before resume.
            store.chooseRate(1f)
            assertEquals(1f, store.rate, 0.001f)
            assertEquals(1f, backend.lastRate, 0.001f)
            assertTrue(store.resume())
            assertEquals(1f, store.rate, 0.001f)

            store.chooseRate(1.5f)
            store.seek(10.0)
            assertEquals(1.5f, store.rate, 0.001f)

            // Same recording keeps current rate.
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)))
            assertEquals(1.5f, store.rate, 0.001f)

            // A different recording starts at 1×.
            assertTrue(store.playBytes("clip-2", byteArrayOf(2)))
            assertEquals(1f, store.rate, 0.001f)

            store.stop()
            assertEquals(1f, store.rate, 0.001f)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun seekNeverRegressesPositionAndReconcilesOnSeekComplete() = runBlocking {
        val backend = FakeBackend(mutableListOf())
        backend.outputLatencySeconds = 0.25
        val clock = FakeClock()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(headphones),
            quietWriter = { _, _, _, _ -> true },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
        )
        try {
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)))
            repeat(5) { yield() }
            store.seek(10.0)
            // Backend briefly reports stale pre-seek time.
            backend.positionSeconds = 2.0
            clock.advanceBy(33L)
            repeat(5) { yield() }
            assertEquals(10.0, store.position, 0.001)
            assertEquals("heardPosition must clamp at seekStart", 10.0, store.heardPosition, 0.001)

            // Reconciles once MediaPlayer finishes seeking.
            backend.landSeek(9.9)
            assertEquals(9.9, store.position, 0.001)

            backend.positionSeconds = 11.0
            clock.advanceBy(33L)
            repeat(5) { yield() }
            assertEquals(11.0, store.position, 0.001)
            assertEquals(10.75, store.heardPosition, 0.001)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun onEndedOnlyOnNaturalCompletionNotStopOrFocusLoss() = runBlocking {
        val backend = FakeBackend(mutableListOf())
        val clock = FakeClock()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(headphones),
            quietWriter = { _, _, _, _ -> true },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
        )
        try {
            var ended = 0
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)) { ended++ })
            store.stop()
            assertEquals(0, ended)

            assertTrue(store.playBytes("clip-2", byteArrayOf(2)) { ended++ })
            backend.loseFocus()
            assertEquals(0, ended)
            assertFalse(store.isPlaying)

            assertTrue(store.playBytes("clip-3", byteArrayOf(3)) { ended++ })
            backend.completeNaturally()
            assertEquals(1, ended)
            assertFalse(store.isPlaying)
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun forgetOnPairingChangeKeepsQuietForNextComputer() = runBlocking {
        val saves = mutableListOf<SavedQuiet>()
        val clock = FakeClock()
        val backend = FakeBackend(mutableListOf())
        val outbox = MemoryQuietRangeOutbox()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val store = PlaybackStore(
            backend = backend,
            routes = FakeRoutes(speaker),
            quietWriter = { id, span, pairing, _ ->
                saves += SavedQuiet(id, span, pairing)
                true
            },
            pairingId = { "voice-pair-1" },
            scope = scope,
            nowMs = clock.nowMs,
            sleepMs = clock.sleepMs,
            quietOutbox = outbox,
        )
        try {
            assertTrue(store.playBytes("clip-1", byteArrayOf(1)))
            assertEquals(1, outbox.all().size)
            assertTrue(saves.isEmpty())
            store.forget()
            repeat(5) { yield() }
            assertFalse(store.isPlaying)
            assertNull(store.playingID)
            assertNull(store.localQuietReservation)
            assertFalse(store.isHeardByPendant)
            assertTrue(outbox.hasAnyReservation())
            val sent = mutableListOf<String>()
            assertTrue(outbox.flushDue("new-computer", FileQuietRangeOutbox.PROCESS_SESSION_ID) { _, _, pairing, _ ->
                sent += pairing
                true
            })
            assertEquals(listOf("new-computer"), sent)
            assertFalse(outbox.hasAnyReservation())
            assertTrue("forget must not send a closing span", saves.isEmpty())
        } finally {
            store.close()
            scope.cancel()
        }
    }

    @Test fun quietRangesApiPostsExactSchemaAndSurfacesErrors() = runBlocking {
        val seen = Collections.synchronizedList(mutableListOf<Triple<String, String?, String>>())
        var status = 200
        val threads = Executors.newCachedThreadPool()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/voice/quiet-ranges") { ex ->
                val body = ex.requestBody.readBytes().decodeToString()
                seen += Triple("${ex.requestMethod} ${ex.requestURI.path}", ex.requestHeaders.getFirst("authorization"), body)
                val reply = "{}".toByteArray()
                ex.sendResponseHeaders(status, reply.size.toLong())
                ex.responseBody.use { it.write(reply) }
            }
            executor = threads
            start()
        }
        try {
            val api = QuietRangesAPI(Pairing("http://127.0.0.1:${server.address.port}/voice/", "tok_0123456789abcdef"), signedVoice("tok_0123456789abcdef"))
            val id = UUID.randomUUID().toString()
            val span = QuietSpan(1_790_000_000_000L, 1_790_000_030_000L)
            assertTrue(api.put(id, span))
            val (req, auth, raw) = seen.single()
            assertEquals("POST /voice/quiet-ranges", req)
            assertEquals("Bearer tok_0123456789abcdef", auth)
            val json = Json.parseToJsonElement(raw).jsonObject
            assertEquals(id, json["id"]!!.jsonPrimitive.content)
            assertEquals("2026-09-21T14:13:20Z", json["startedAt"]!!.jsonPrimitive.content)
            assertEquals("2026-09-21T14:13:50Z", json["endedAt"]!!.jsonPrimitive.content)
            assertEquals("playback", json["source"]!!.jsonPrimitive.content)

            // Empty/inverted span sends nothing.
            assertFalse(api.put(id, QuietSpan(100L, 100L)))
            assertEquals(1, seen.size)

            status = 401
            try {
                api.put(id, span)
                fail("expected UnknownPhone")
            } catch (_: LifeError.UnknownPhone) {
            }

            status = 502
            try {
                api.put(id, span)
                fail("expected Failed")
            } catch (_: LifeError.Failed) {
            }
        } finally {
            server.stop(0)
            threads.shutdown()
        }
    }

    @Test fun speedPillCyclesAndFormats() {
        assertEquals(1.5f, SpeedPill.next(1f), 0.001f)
        assertEquals(2f, SpeedPill.next(1.5f), 0.001f)
        assertEquals(1f, SpeedPill.next(2f), 0.001f)
        assertEquals(1f, SpeedPill.normalized(3f), 0.001f)
        assertEquals("1", SpeedPill.label(1f))
        assertEquals("1.5", SpeedPill.label(1.5f))
        assertEquals("2", SpeedPill.label(2f))
    }
}
