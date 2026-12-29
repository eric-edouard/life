package com.ericedouard.life.dictation

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeError
import com.sun.net.httpserver.HttpServer
import java.io.IOException
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.util.Collections
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import com.ericedouard.life.signedVoice
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * Pure JVM unit tests for Order V1a: `DictatedText`, `DictationPress` (no slide-to-send `#5340`),
 * `ComposerOwner` (`#5342`), `DictationRecoveryStore`, `ComposerUpload` + `DictationAPI` (`POST /dictation/composer`),
 * and the `Dictation` state machine (including unsure-word guard, recovery lifecycle, and pairing isolation).
 */
class DictationCoreTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun dictatedTextInsertsAtCaretAndHandlesStaleOrPunctuation() {
        val inserted = DictatedText.inserting(
            words = "  very good ",
            into = "Hello, world.",
            caret = DictatedText.Caret(text = "Hello, world.", selectionStart = 6, selectionEnd = 6),
        )
        assertEquals(DictatedText.Insertion("Hello, very good world.", 16), inserted)

        // Replaces selection without adding space before punctuation.
        val replaced = DictatedText.inserting(
            words = "Paris",
            into = "Meet in London!",
            caret = DictatedText.Caret(text = "Meet in London!", selectionStart = 8, selectionEnd = 14),
        )
        assertEquals(DictatedText.Insertion("Meet in Paris!", 13), replaced)

        // Stale caret text falls back to appending at the end.
        val stale = DictatedText.inserting(
            words = "now",
            into = "Updated text",
            caret = DictatedText.Caret(text = "Old text", selectionStart = 0, selectionEnd = 3),
        )
        assertEquals(DictatedText.Insertion("Updated text now", 16), stale)

        // Blank words insert nothing.
        assertNull(DictatedText.inserting("   \n ", into = "Hi"))
    }

    @Test fun dictationPressSupportsTapHoldAndCancelWithZeroSlideToSend() {
        var press = DictationPress()
        assertEquals(DictationPress.Act.Start, press.press(atSeconds = 1.0, isRunning = false))
        assertTrue(press.isDown)
        // Quick tap lift keeps the run listening.
        assertNull(press.release(atSeconds = 1.1))
        assertFalse(press.isDown)

        // Second tap stops it.
        assertNull(press.press(atSeconds = 2.0, isRunning = true))
        assertEquals(DictationPress.Act.Stop, press.release(atSeconds = 2.05))

        // Hold talks while down and stops on lift.
        assertEquals(DictationPress.Act.Start, press.press(atSeconds = 3.0, isRunning = false))
        press.held(sinceSeconds = 3.0)
        assertTrue(press.isHolding)
        assertEquals(DictationPress.Act.Stop, press.release(atSeconds = 3.4))

        // System taking away a tap-start cancels; taking away an active hold stops.
        assertEquals(DictationPress.Act.Start, press.press(atSeconds = 4.0, isRunning = false))
        assertEquals(DictationPress.Act.Cancel, press.takenAway())
        assertEquals(DictationPress.Act.Start, press.press(atSeconds = 5.0, isRunning = false))
        press.held(sinceSeconds = 5.0)
        assertEquals(DictationPress.Act.Stop, press.takenAway())
    }

    @Test fun composerOwnerGuardsLoadingAndContinuityAcrossMatterToThread() {
        val loadingAsk = ComposerOwner.Ask("a1", ref = null)
        val readyAsk = ComposerOwner.Ask("a1", ref = "dec_1")
        assertFalse(loadingAsk.canSend)
        assertTrue(readyAsk.canSend)
        assertTrue(loadingAsk.resolvedInto(readyAsk))
        assertTrue(loadingAsk.continuesComposer(readyAsk))
        assertFalse(loadingAsk.disarmsPendingSend(readyAsk))

        val loadingMatter = ComposerOwner.Matter("m1", resolved = false)
        val readyMatter = ComposerOwner.Matter("m1", resolved = true)
        assertFalse(loadingMatter.canSend)
        assertTrue(readyMatter.canSend)
        assertTrue(loadingMatter.resolvedInto(readyMatter))

        // `#5342`: Matter -> Thread keeps dictation alive while disarming pending auto-send.
        assertTrue(readyMatter.continuesComposer(ComposerOwner.Thread))
        assertTrue(readyMatter.disarmsPendingSend(ComposerOwner.Thread))
        // Reverse navigation and chats never carry across.
        assertFalse(ComposerOwner.Thread.continuesComposer(readyMatter))
        assertFalse(readyMatter.continuesComposer(ComposerOwner.Chat("whatsapp|123")))
    }

    @Test fun recoveryStorePersistsExpiresIsolatesTargetsAndDiscardsByTarget() {
        val store = DictationRecoveryStore(temp.newFolder("recovery"))
        val t0 = 1_000_000L
        val old = store.begin(target = "thread", createdAtMs = t0, id = "old")
        old.pcmFile.writeBytes(byteArrayOf(1, 2, 3))
        val matter = store.begin(target = "matter:m1", createdAtMs = t0 + 10, id = "m1")
        matter.pcmFile.writeBytes(byteArrayOf(4, 5))
        val empty = store.begin(target = "thread", createdAtMs = t0 + 20, id = "empty")
        assertTrue(empty.pcmFile.exists())

        // Empty PCM is omitted from pending; target isolation keeps matter separate from thread.
        assertEquals(listOf("old"), store.pending(target = "thread", nowMs = t0 + 100).map { it.id })
        assertArrayEquals(byteArrayOf(4, 5), store.loadPcm("m1"))

        // Past 7 days, expired entry is deleted automatically.
        val pastExpiry = t0 + DictationRecoveryStore.KEPT_FOR_MILLIS + 1
        assertTrue(store.pending(target = "thread", nowMs = pastExpiry).isEmpty())
        assertEquals(listOf("m1"), store.pending(nowMs = t0 + 100).map { it.id })

        store.deleteAll("matter:m1")
        assertTrue(store.pending(nowMs = t0 + 100).isEmpty())
    }

    @Test fun composerUploadStreamsIncrementalOffsetsAndRetriesWholeOn409() = runBlocking {
        data class Call(val body: ByteArray, val isPreview: Boolean, val rec: String?, val sha: String?, val kept: Int)
        val calls = mutableListOf<Call>()
        val transport = object : DictationTransport {
            override suspend fun sendComposer(
                ogg: ByteArray,
                isPreview: Boolean,
                recordingId: String?,
                sha256: String?,
                kept: Int,
            ): ComposerAnswer {
                calls += Call(ogg.copyOfRange(kept, ogg.size), isPreview, recordingId, sha256, kept)
                if (calls.size == 2) throw DictationServerError(409, "send_whole", "send it all")
                return ComposerAnswer(text = "hello", held = if (isPreview) ogg.size else null, unsure = !isPreview)
            }
        }
        val upload = ComposerUpload(transport)
        upload.begin(id = "rec-1")

        val part1 = byteArrayOf(1, 2, 3, 4)
        val first = upload.words(part1, isPreview = true)
        assertEquals(ComposerWords("hello", isUnsure = false), first)
        assertEquals(0, calls[0].kept)
        assertEquals(4, calls[0].body.size)

        // Second preview sends only delta (kept = 4); server returns 409 send_whole -> single retry sends kept = 0.
        val part2 = byteArrayOf(1, 2, 3, 4, 5, 6)
        upload.words(part2, isPreview = true)
        assertEquals(4, calls[1].kept)
        assertEquals(2, calls[1].body.size)
        assertEquals(0, calls[2].kept)
        assertEquals(6, calls[2].body.size)
        assertEquals(ComposerUpload.sha256Hex(part2), calls[2].sha)

        // Final send sends delta from confirmed held=6 and resets session for next upload.
        val part3 = byteArrayOf(1, 2, 3, 4, 5, 6, 7)
        val finalWords = upload.words(part3, isPreview = false)
        assertTrue(finalWords.isUnsure)
        assertEquals(6, calls[3].kept)
        assertEquals(1, calls[3].body.size)

        // After final send, a retry goes whole with no X-Recording header.
        upload.words(part3, isPreview = false)
        assertNull(calls[4].rec)
        assertEquals(0, calls[4].kept)
    }

    @Test fun dictationApiSendsHeadersAndMapsErrorsOverLoopback() = runBlocking {
        val seenHeaders = Collections.synchronizedList(mutableListOf<Map<String, String>>())
        var statusToReturn = 200
        var bodyToReturn = """{"text":"Call Ana","held":3,"unsure":false}"""
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/dictation/composer") { ex ->
            val headers = mapOf(
                "auth" to ex.requestHeaders.getFirst("authorization").orEmpty(),
                "type" to ex.requestHeaders.getFirst("content-type").orEmpty(),
                "preview" to ex.requestHeaders.getFirst("x-preview").orEmpty(),
                "rec" to ex.requestHeaders.getFirst("x-recording").orEmpty(),
                "kept" to ex.requestHeaders.getFirst("x-kept").orEmpty(),
            )
            seenHeaders += headers
            ex.requestBody.readBytes()
            val bytes = bodyToReturn.encodeToByteArray()
            ex.sendResponseHeaders(statusToReturn, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val api = DictationAPI(Pairing("http://127.0.0.1:${server.address.port}", "tok"), signedVoice("tok"))
            val ok = api.sendComposer(byteArrayOf(1, 2, 3), isPreview = true, recordingId = "r1", sha256 = "abc", kept = 0)
            assertEquals(ComposerAnswer("Call Ana", held = 3, unsure = false), ok)
            assertEquals("Bearer tok", seenHeaders.first()["auth"])
            assertTrue(seenHeaders.first()["type"]!!.startsWith("audio/ogg"))
            assertEquals("1", seenHeaders.first()["preview"])
            assertEquals("r1", seenHeaders.first()["rec"])

            // 503 identity_busy maps to NotReached (safe to retry).
            statusToReturn = 503
            bodyToReturn = """{"error":"identity_busy","message":"busy"}"""
            val err = runCatching { api.sendComposer(byteArrayOf(1, 2, 3), isPreview = false) }.exceptionOrNull()
            assertNotNull(err)
            assertEquals(DictationFailure.NotReached, DictationFailure.of(err!!))
            assertEquals(DictationFailure.NotReached, DictationFailure.of(SocketTimeoutException("timeout")))
            assertEquals(DictationFailure.NotReached, DictationFailure.of(LifeError.NotPaired))
            assertEquals(DictationFailure.NotWritten, DictationFailure.of(DictationServerError(400, "bad_audio", "bad")))
            assertEquals(DictationFailure.NotWritten, DictationFailure.of(IOException("x").let { DictationServerError(500, "fail", "fail") }))
        } finally {
            server.stop(0)
        }
    }

    @Test fun partialRecoveryCannotReplaceCompleteRetryAcrossUnpairAndRepair() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val recovery = DictationRecoveryStore(temp.newFolder("partial"))
            val clip = recovery.begin("thread", System.currentTimeMillis())
            val id = clip.recording.id
            val prefix = ByteArray(3 * 16_000 * 2) { 1 }
            val encoded = "OggS complete sentence".toByteArray()
            var attempts = 0
            lateinit var engine: Dictation
            engine = Dictation(
                scope = scope,
                begin = {
                    recovery.writePcm(id) { clip.pcmFile.writeBytes(prefix) }
                    recovery.writePcm(id) { throw IOException("disk full") }
                    recovery.writePcm(id) { clip.pcmFile.appendBytes(byteArrayOf(2)) }
                    DictationRun(level = { 0f }, recoveryId = id) { encoded }
                },
                transcribe = { audio ->
                    if (engine.localPcm(audio) != null) Dictation.Written("first few words")
                    else {
                        assertArrayEquals(encoded, audio)
                        Dictation.Written(if (++attempts == 1) "" else "first few words and the rest", isFromHost = true)
                    }
                },
                isPermissionRefused = { false },
                recoveryStore = recovery,
            )
            engine.configure(Dictation.Target.Composer, suspending = false)
            engine.start()
            engine.send("thread")
            assertEquals(Dictation.Problem.NotWrittenRetry(encoded), engine.state.value.problem)
            assertTrue(clip.pcmFile.exists())
            val host = DictationHost(engine, scope)
            host.onPairingChanged()
            assertNull(engine.state.value.problem)
            assertNull(engine.state.value.activeRecoveryId)
            host.restorePendingRecovery(recovery)
            assertEquals(1, attempts)
            assertEquals(id, engine.state.value.activeRecoveryId)
            assertEquals(Dictation.Problem.NotWrittenRetry(prefix + byteArrayOf(2)), engine.state.value.problem)
            assertFalse(engine.state.value.isSending)
            assertArrayEquals(prefix + byteArrayOf(2), recovery.loadPcm(id))
            engine.fix { error("unexpected settings") }
            val landed = engine.state.value.landed!!
            assertFalse(landed.sends)
            assertEquals("first few words", landed.words)
            assertEquals(prefix.size + 1L, clip.pcmFile.length())
            engine.confirmLanded(landed.recoveryId)
            assertFalse(clip.pcmFile.exists())
        } finally { scope.cancel() }
    }

    @Test fun dictationStateMachineGuardsUnsureSendRecoveryAndPairingReset() = runBlocking {
        val testScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val recovery = DictationRecoveryStore(temp.newFolder("dictation-state"))
            var now = 1_000L
            var refused = false
            var writtenToReturn = Dictation.Written("Check the stove", isUnsure = true)
            var transcribeGate: CompletableDeferred<Unit>? = null
            var failWith: Throwable? = null
            var nextRunId = 0

            val dictation = Dictation(
                scope = testScope,
                begin = {
                    val rec = recovery.begin("matter:m1", now, id = "rec-${++nextRunId}")
                    rec.pcmFile.writeBytes(byteArrayOf(1, 2, 3, 4))
                    DictationRun(level = { 0.5f }, recoveryId = rec.recording.id, finish = { byteArrayOf(1, 2, 3, 4) })
                },
                transcribe = {
                    transcribeGate?.await()
                    failWith?.let { throw it }
                    writtenToReturn
                },
                isPermissionRefused = { refused },
                recoveryStore = recovery,
                recoveryTarget = "matter:m1",
                liveDestination = { "matter:m1" },
                nowMs = { now },
                sampleEveryMs = Long.MAX_VALUE,
            )

            // Refused permission shows Refused problem without entering Listening.
            refused = true
            dictation.start()
            assertEquals(Dictation.Problem.Refused, dictation.state.value.problem)
            assertEquals("Open Settings", dictation.state.value.problem?.fixLabel)

            // Unsure words NEVER auto-send even when stopped by Send.
            refused = false
            dictation.start()
            assertEquals(Dictation.Phase.Listening, dictation.state.value.phase)
            now += 1_000L
            dictation.send()
            val landedUnsure = dictation.state.value.landed!!
            assertTrue(landedUnsure.isUnsure)
            assertFalse(dictation.shouldSend(landedUnsure, Dictation.Target.Composer))
            assertEquals(Dictation.Problem.Unsure, dictation.state.value.problem)
            assertTrue(dictation.claimLanded(landedUnsure))
            assertFalse(dictation.claimLanded(landedUnsure))
            // Recovery stays on disk until confirmLanded.
            assertEquals(1, recovery.pending("matter:m1", now).size)
            dictation.confirmLanded(landedUnsure.recoveryId)
            assertTrue(recovery.pending("matter:m1", now).isEmpty())

            // Short stop (<500ms) drops run cleanly and deletes its recovery file.
            dictation.start()
            now += 100L
            dictation.stop(now)
            assertEquals(Dictation.Phase.Rest, dictation.state.value.phase)
            assertTrue(recovery.pending("matter:m1", now).isEmpty())

            // disarmSend blocks auto-send after completion (e.g. Matter -> Thread).
            writtenToReturn = Dictation.Written("Book Friday", isUnsure = false)
            dictation.start()
            now += 1_000L
            dictation.send("matter:m1")
            val landedSure = dictation.state.value.landed!!
            assertTrue(dictation.shouldSend(landedSure, Dictation.Target.Composer))
            dictation.disarmSend()
            assertFalse(dictation.shouldSend(landedSure, Dictation.Target.Composer))
            dictation.confirmLanded(landedSure.recoveryId)

            // Host failure keeps audio for Try again; retry succeeds.
            failWith = DictationHostFailure(DictationServerError(503, "transcription_off", "Transcription is off"))
            dictation.start()
            now += 1_000L
            dictation.pause()
            val hostProblem = dictation.state.value.problem as Dictation.Problem.HostFailed
            assertEquals("Transcription is off", hostProblem.reason)
            assertTrue(hostProblem.hasSavedAudio)
            failWith = null
            dictation.fix(openSettings = {})
            assertEquals("Book Friday", dictation.state.value.landed?.words)
            dictation.confirmLanded(dictation.state.value.landed?.recoveryId)

            // Suspend preserves recovery on disk; pairing reset does too.
            transcribeGate = CompletableDeferred()
            dictation.start()
            val activeRecId = dictation.state.value.activeRecoveryId!!
            dictation.suspend(clearProblem = false)
            assertEquals(1, recovery.pending("matter:m1", now).size)
            assertTrue(recovery.loadPcm(activeRecId).isNotEmpty())
            dictation.onPairingChanged()
            assertEquals(activeRecId, recovery.pending(nowMs = now).single().id)
            assertNull(dictation.state.value.landed)
            assertNull(dictation.state.value.problem)

            // Log-scale bar clamps cleanly and decays by half.
            assertEquals(0.0, Dictation.bar(0f, 0.0), 1e-6)
            assertEquals(1.0, Dictation.bar(1f, 0.0), 1e-6)
            assertEquals(0.5, Dictation.bar(0f, 1.0), 1e-6)
        } finally {
            testScope.cancel()
        }
    }

    @Test fun timeoutsInCloseAndWriteNeverWedgeWritingPhase() = runBlocking {
        val testScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val recovery = DictationRecoveryStore(temp.newFolder("dictation-timeout"))
            var hangFinish = true
            var hangTranscribe = false
            val finished = CompletableDeferred<Unit>()
            val dictation = Dictation(
                scope = testScope,
                begin = {
                    val rec = recovery.begin("thread", 1_000L, id = "to-rec")
                    rec.pcmFile.writeBytes(byteArrayOf(7, 8, 9))
                    DictationRun(
                        level = { 0.2f },
                        recoveryId = rec.recording.id,
                        finish = {
                            if (hangFinish) delay(5_000L)
                            byteArrayOf(7, 8, 9)
                        },
                    )
                },
                transcribe = {
                    if (hangTranscribe) delay(5_000L)
                    finished.complete(Unit)
                    Dictation.Written("done")
                },
                isPermissionRefused = { false },
                recoveryStore = recovery,
                recoveryTarget = "thread",
                answerTimeoutMs = 50L,
                sampleEveryMs = Long.MAX_VALUE,
            )

            // Timeout in closed() exits Writing and keeps recovery PCM for retry.
            dictation.start()
            dictation.pause()
            delay(200L)
            assertEquals(Dictation.Phase.Rest, dictation.state.value.phase)
            assertEquals(
                Dictation.Problem.NotWrittenRetry(byteArrayOf(7, 8, 9)),
                dictation.state.value.problem,
            )

            // Timeout in write() exits Writing and surfaces LocalUnavailable with saved audio.
            hangFinish = false
            hangTranscribe = true
            dictation.start()
            dictation.pause()
            delay(200L)
            assertEquals(Dictation.Phase.Rest, dictation.state.value.phase)
            assertEquals(
                Dictation.Problem.LocalUnavailable(byteArrayOf(7, 8, 9)),
                dictation.state.value.problem,
            )
            // Problem equality uses contentEquals; HostFailed trims trailing period.
            assertEquals(
                "Your computer could not write it: Busy right now.",
                Dictation.Problem.HostFailed("Busy right now.", byteArrayOf(1)).line,
            )
        } finally {
            testScope.cancel()
        }
    }

    @Test fun dictationMicSemanticsMarksWritingDisabled() {
        assertEquals(DictationMicSemantics("Dictate", isDisabled = false), dictationMicSemantics(Dictation.Phase.Rest))
        assertEquals(DictationMicSemantics("Stop dictation", isDisabled = false), dictationMicSemantics(Dictation.Phase.Starting))
        assertEquals(DictationMicSemantics("Stop dictation", isDisabled = false), dictationMicSemantics(Dictation.Phase.Listening))
        assertEquals(DictationMicSemantics("Dictate", isDisabled = true), dictationMicSemantics(Dictation.Phase.Writing))
    }
}
