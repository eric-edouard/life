package com.ericedouard.life.dictation

import androidx.compose.foundation.text.input.TextFieldState
import com.ericedouard.life.thread.consumeAside
import com.ericedouard.life.voice.FileQuietRangeOutbox
import com.ericedouard.life.voice.QuietRangeEntry
import com.ericedouard.life.voice.QuietSpan
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * Pure JVM unit tests for Order V1b: RFC 3533 Ogg Opus framing & CRC-32, `QuietRangeOutbox` legacy dictation drop,
 * `DictationCapture.rmsOf`, and `DictationHost` (`ComposerOwner` continuity `#5342` + pairing reset isolation).
 */
class DictationV1bTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun oggOpusWriterEmitsValidHeadersGranulesLacingAndCrc() {
        val writer = OggOpusWriter(serial = 42, sampleRate = 16_000, channels = 1, preSkip = 312, vendor = "life-android")
        val smallPacket = byteArrayOf(0xf8.toByte(), 1, 2, 3)
        val bigPacket = ByteArray(300) { (it and 0xff).toByte() }
        writer.writePacket(smallPacket, samples48k = 960L)
        writer.writePacket(bigPacket, samples48k = 960L, isLast = true)
        val bytes = writer.finish()

        val pages = parseOggPages(bytes)
        assertEquals(4, pages.size) // OpusHead, OpusTags, packet 1, packet 2 (EOS)

        // Page 0: BOS + OpusHead (19 bytes).
        assertEquals(OggOpusWriter.FLAG_BOS, pages[0].headerType)
        assertEquals(0, pages[0].sequence)
        assertEquals(0L, pages[0].granule)
        assertEquals(42, pages[0].serial)
        assertEquals("OpusHead", pages[0].payload.copyOfRange(0, 8).decodeToString())
        assertEquals(19, pages[0].payload.size)
        assertEquals(1, pages[0].payload[9].toInt()) // mono

        // Page 1: OpusTags.
        assertEquals(1, pages[1].sequence)
        assertEquals("OpusTags", pages[1].payload.copyOfRange(0, 8).decodeToString())

        // Page 2 & 3: advancing 48 kHz granule + multi-segment lacing for 300-byte packet + EOS.
        assertEquals(960L, pages[2].granule)
        assertEquals(1920L, pages[3].granule)
        assertEquals(OggOpusWriter.FLAG_EOS, pages[3].headerType)
        assertEquals(listOf(255, 45), pages[3].lacing.map { it.toInt() and 0xff })

        // Verify RFC 3533 CRC-32 on every page with CRC field zeroed.
        for (page in pages) {
            val zeroed = page.raw.copyOf()
            zeroed[22] = 0; zeroed[23] = 0; zeroed[24] = 0; zeroed[25] = 0
            assertEquals("CRC mismatch on page ${page.sequence}", page.crc, OggOpusWriter.oggCrc32(zeroed))
        }
    }

    @Test fun quietRangeOutboxDropsLegacyDictationEntriesAndKeepsPlayback() = runBlocking {
        val file = File(temp.newFolder("quiet"), FileQuietRangeOutbox.FILE_NAME)
        val legacyJson = """[
            {"id":"old-1","pairingId":"p1","startMs":100,"endMs":5000,"finalized":true,"sessionId":"s0"},
            {"id":"dic-1","pairingId":"p1","startMs":10000,"endMs":16000,"finalized":true,"sessionId":"s1","source":"dictation"}
        ]"""
        file.writeText(legacyJson)

        val outbox = FileQuietRangeOutbox(file)
        assertEquals(listOf("old-1"), outbox.all().map { it.id })
        assertEquals(QuietRangeEntry.SOURCE_PLAYBACK, outbox.all().single().source)

        val seen = mutableListOf<Pair<String, QuietSpan>>()
        assertTrue(
            outbox.flushDue("p1", activeSessionId = "s1") { _, span, _, source ->
                seen += source to span
                true
            },
        )
        assertEquals(listOf("playback"), seen.map { it.first })
        assertTrue(outbox.all().isEmpty())

        // Verify PCM vs Ogg magic check & Opus TOC / pre-skip helpers.
        assertTrue(DictationCapture.isOggAudio("OggS\u0000\u0002".encodeToByteArray()))
        assertFalse(DictationCapture.isOggAudio(byteArrayOf(0, 1, 2, 3)))
        assertEquals(960L, OggOpusWriter.packetSamples48k(byteArrayOf(0x48))) // config 9 (20 ms), 1 frame
        assertEquals(1920L, OggOpusWriter.packetSamples48k(byteArrayOf(0x49))) // config 9 (20 ms), 2 frames
        val head = ByteArray(19).also {
            "OpusHead".encodeToByteArray().copyInto(it, 0)
            it[10] = 0x38; it[11] = 0x01 // 312 LE
        }
        assertEquals(312, OggOpusWriter.readOpusHeadPreSkip(head))

        // Verify RMS helper clamps silence to 0 and computes full-scale sine/square cleanly.
        assertEquals(0f, DictationCapture.rmsOf(ByteArray(0), 0), 1e-6f)
        assertEquals(0f, DictationCapture.rmsOf(ByteArray(64), 64), 1e-6f)
        val halfScale = ByteArray(4) { i -> if (i % 2 == 0) 0 else 0x40 } // 0x4000 = 16384 = 0.5
        assertEquals(0.5f, DictationCapture.rmsOf(halfScale, 4), 1e-3f)
    }

    @Test fun dictationHostPreservesMatterToThreadWhileDisarmingSendAndResetsOnPairingChange() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val recovery = DictationRecoveryStore(temp.newFolder("host-rec"))
            var uploadResets = 0
            val engine = Dictation(
                scope = scope,
                begin = {
                    val rec = recovery.begin("matter:m1", 1_000L, id = "m-rec")
                    rec.pcmFile.writeBytes(byteArrayOf(1, 2, 3))
                    DictationRun(level = { 0.4f }, recoveryId = rec.recording.id, finish = { byteArrayOf(1, 2, 3) })
                },
                transcribe = { Dictation.Written("Check with Ana", isUnsure = false) },
                isPermissionRefused = { false },
                recoveryStore = recovery,
                nowMs = { 1_000L },
                sampleEveryMs = Long.MAX_VALUE,
            )
            val host = DictationHost(engine, scope) { uploadResets++ }

            // Start on Matter and tap Send to arm auto-send.
            host.focus(ComposerOwner.Matter("m1", resolved = true), "matter:m1", "matter:m1")
            engine.start()
            assertEquals(Dictation.Phase.Listening, engine.state.value.phase)
            engine.send("matter:m1")
            val landed = engine.state.value.landed!!
            assertTrue(engine.shouldSend(landed, Dictation.Target.Composer))

            // Navigate Matter -> Thread (`#5342`): owner switches, dictation survives, auto-send is disarmed.
            host.focus(ComposerOwner.Thread, "thread", "thread")
            assertEquals(ComposerOwner.Thread, host.owner)
            assertFalse(engine.shouldSend(landed, Dictation.Target.Composer))

            // Pairing change stops everything, resets uploader, resets owner to Thread, and keeps recovery.
            engine.start()
            assertEquals(Dictation.Phase.Listening, engine.state.value.phase)
            host.onPairingChanged()
            assertEquals(Dictation.Phase.Rest, engine.state.value.phase)
            assertEquals(ComposerOwner.Thread, host.owner)
            assertEquals(1, uploadResets)
            assertEquals("m-rec", recovery.pending(nowMs = 1_000L).single().id)
        } finally {
            scope.cancel()
        }
    }

    /** Words carried back from a matter's page are still being written when he pairs another computer: they land nowhere. */
    @Test fun anotherPairingDropsWordsStillBeingWrittenForThePageHeLeft() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val landed = mutableListOf<String>()
            val written = kotlinx.coroutines.CompletableDeferred<Unit>()
            lateinit var host: DictationHost
            fun engine(words: String, wait: suspend () -> Unit = {}): Dictation {
                lateinit var made: Dictation
                made = Dictation(
                    scope = scope,
                    begin = {
                        host.yieldTo(made)
                        DictationRun(level = { 0f }, finish = { byteArrayOf(1, 2, 3) })
                    },
                    transcribe = { wait(); Dictation.Written(words) },
                    isPermissionRefused = { false },
                    sampleEveryMs = Long.MAX_VALUE,
                )
                return made
            }
            host = DictationHost(
                engine("to Life"), scope, newPage = { engine("about the matter") { written.await() } },
                landAside = { run, words -> if (run.claimLanded(words)) landed += words.words },
            )
            host.focus(ComposerOwner.Thread, "thread", "thread")
            host.dictation.start()
            host.focus(ComposerOwner.Matter("m1", resolved = false), "matter:m1", "matter:m1")
            val page = host.dictation
            page.start()
            host.focus(ComposerOwner.Thread, "thread", "thread")
            assertEquals(Dictation.Phase.Writing, page.state.value.phase)
            assertEquals(listOf("to Life"), landed)
            host.onPairingChanged()
            written.complete(Unit)
            assertEquals(Dictation.Phase.Rest, page.state.value.phase)
            assertEquals(listOf("to Life"), landed)
        } finally {
            scope.cancel()
        }
    }

    /** His words to Life go on over a card, a chat or a field in Settings, and land in the thread; a recording begun there
     * ends the thread's, whose words still land. */
    @Test fun aThreadDictationGoesOnWhileAnotherFieldHasHim() = runBlocking {
        for (other in listOf(ComposerOwner.Ask("dec_1", "dec_1"), ComposerOwner.Chat("chat:1"), ComposerOwner.Naming("settings:words"))) {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            try {
                val landed = mutableListOf<String>()
                lateinit var host: DictationHost
                fun engine(words: String): Dictation {
                    lateinit var made: Dictation
                    made = Dictation(
                        scope = scope,
                        begin = {
                            host.yieldTo(made)
                            DictationRun(level = { 0f }, finish = { byteArrayOf(1, 2, 3) })
                        },
                        transcribe = { Dictation.Written(words) },
                        isPermissionRefused = { false },
                        sampleEveryMs = Long.MAX_VALUE,
                    )
                    return made
                }
                val main = engine("to Life")
                host = DictationHost(
                    main, scope, newPage = { engine("to the page") },
                    landAside = { run, words -> if (run.claimLanded(words)) landed += words.words },
                )
                host.focus(ComposerOwner.Thread, "thread", "thread")
                main.start()
                host.focus(other, "other", "other")
                assertEquals(Dictation.Phase.Listening, main.state.value.phase)
                assertEquals("the other field is at rest", Dictation.Phase.Rest, host.dictation.state.value.phase)
                host.focus(ComposerOwner.Thread, "thread", "thread")
                assertTrue(host.dictation === main)
                assertEquals(Dictation.Phase.Listening, main.state.value.phase)
                assertEquals(null, main.state.value.problem)

                host.focus(other, "other", "other")
                host.dictation.start()
                assertEquals(listOf("to Life"), landed)
                assertEquals(Dictation.Phase.Listening, host.dictation.state.value.phase)
                host.dictation.pause()
                assertEquals("its own field takes those", listOf("to Life"), landed)
                assertEquals("other", host.dictation.state.value.landed?.recoveryTarget)
            } finally {
                scope.cancel()
            }
        }
    }

    /** Settings and the chat list have no field of their own: the thread's words still land and his Send still goes. */
    @Test fun aThreadDictationStoppedOnAPageWithNoFieldLandsAtOnce() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            var isAway = false
            val landed = mutableListOf<Pair<String, Boolean>>()
            val engine = Dictation(
                scope = scope,
                begin = { DictationRun(level = { 0f }, audioSoFar = { byteArrayOf(1) }, finish = { byteArrayOf(1, 2, 3) }) },
                transcribe = { Dictation.Written("to Life") },
                isPermissionRefused = { false },
                listenAhead = { " to Li " },
                sampleEveryMs = Long.MAX_VALUE,
                aheadEveryMs = 5,
            )
            val host = DictationHost(
                engine, scope,
                landAside = { run, words ->
                    if (run.claimLanded(words)) landed += words.words to run.shouldSend(words, Dictation.Target.Composer)
                },
                isAwayFromThread = { isAway }, newPage = { error("no page has a field") },
            )
            engine.configure(Dictation.Target.Composer, suspending = false)
            engine.recoveryTarget = "thread"
            engine.liveDestination = { "thread" }
            host.thread.start()
            withTimeout(5_000) { engine.state.first { it.heardSoFar == "to Li" } }
            engine.pause()
            assertEquals("left to its own field", emptyList<Any>(), landed)
            assertTrue(engine.claimLanded(checkNotNull(engine.state.value.landed)))

            engine.start()
            assertEquals("the next one starts over", null, engine.state.value.heardSoFar)
            isAway = true
            engine.send()
            assertEquals(listOf("to Life" to true), landed)
        } finally {
            scope.cancel()
        }
    }

    @Test fun changingAnswersWhileWritingKeepsTheOriginalTargetAndDisarmsSend() = changeAnswer(false)

    @Test fun retryAfterChangingAnswersKeepsTheOriginalTargetAndDisarmsSend() = changeAnswer(true)

    @Test fun retryAfterReturningFromMatterWritesOnThread() = changeAnswer(true, fromMatter = true)

    @Test fun threadWordsLandBehindAnOpenAnswer() = changeAnswer(false, fromThread = true)

    @Test fun retriedThreadWordsLandBehindAnOpenAnswer() = changeAnswer(true, fromThread = true)

    private fun changeAnswer(failFirst: Boolean, fromMatter: Boolean = false, fromThread: Boolean = false) = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val words = CompletableDeferred<Dictation.Written>()
            var retry = false
            val engine = Dictation(
                scope = scope,
                begin = { DictationRun(level = { 0f }, finish = { byteArrayOf(1, 2, 3) }) },
                transcribe = { if (retry) Dictation.Written("Retried", isUnsure = false) else words.await() },
                isPermissionRefused = { false },
                sampleEveryMs = Long.MAX_VALUE,
            )
            val host = DictationHost(engine, scope) {}
            val first = if (fromMatter) "matter:m1" else if (fromThread) "thread" else "answer:call:v1:called"
            val next = if (fromMatter) "thread" else "answer:call:v1:other"
            host.focus(if (fromMatter) ComposerOwner.Matter("m1", resolved = true) else ComposerOwner.Thread, first, first)
            engine.start()
            engine.send(first)
            host.focus(ComposerOwner.Thread, next, next)
            if (failFirst) {
                words.completeExceptionally(java.io.IOException())
                retry = true
                engine.fix {}
            } else words.complete(Dictation.Written("Left a voicemail", isUnsure = false))
            val landed = engine.state.value.landed!!
            if (fromThread) {
                val thread = TextFieldState()
                val answer = TextFieldState()
                engine.consumeAside(landed, next, "", { thread }, { answer })
                assertEquals(if (failFirst) "Retried" else "Left a voicemail", thread.text.toString())
                assertEquals("", answer.text.toString())
                assertFalse(engine.claimLanded(landed))
            }
            assertEquals(if (fromMatter) next else first, landed.recoveryTarget)
            assertFalse(engine.shouldSend(landed, Dictation.Target.Composer))
        } finally {
            scope.cancel()
        }
    }

    private data class OggPage(
        val headerType: Int,
        val granule: Long,
        val serial: Int,
        val sequence: Int,
        val crc: Int,
        val lacing: ByteArray,
        val payload: ByteArray,
        val raw: ByteArray,
    )

    private fun parseOggPages(bytes: ByteArray): List<OggPage> {
        val pages = mutableListOf<OggPage>()
        var offset = 0
        while (offset < bytes.size) {
            assertEquals("OggS", bytes.copyOfRange(offset, offset + 4).decodeToString())
            val buf = ByteBuffer.wrap(bytes, offset, 27).slice().order(ByteOrder.LITTLE_ENDIAN)
            buf.position(5)
            val headerType = buf.get().toInt() and 0xff
            val granule = buf.getLong()
            val serial = buf.getInt()
            val sequence = buf.getInt()
            val crc = buf.getInt()
            val segmentCount = buf.get().toInt() and 0xff
            val lacing = bytes.copyOfRange(offset + 27, offset + 27 + segmentCount)
            val payloadSize = lacing.sumOf { it.toInt() and 0xff }
            val payloadStart = offset + 27 + segmentCount
            val payloadEnd = payloadStart + payloadSize
            pages += OggPage(
                headerType = headerType,
                granule = granule,
                serial = serial,
                sequence = sequence,
                crc = crc,
                lacing = lacing,
                payload = bytes.copyOfRange(payloadStart, payloadEnd),
                raw = bytes.copyOfRange(offset, payloadEnd),
            )
            offset = payloadEnd
        }
        return pages
    }
}
