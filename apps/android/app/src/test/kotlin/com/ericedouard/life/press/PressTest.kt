package com.ericedouard.life.press

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsMap
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.pendant.LimitlessStatus
import com.ericedouard.life.pendant.RecordingReport
import com.ericedouard.life.push.LiveNotificationSnapshot
import com.ericedouard.life.spokenask.LiveOpusPacket
import com.ericedouard.life.spokenask.QuietInterval
import com.ericedouard.life.spokenask.SpokenAskLiveAudio
import com.ericedouard.life.thread.AskResult
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.PressTurn
import com.ericedouard.life.thread.ThreadEntry
import com.ericedouard.life.thread.ThreadNotification
import com.ericedouard.life.thread.ThreadTimeline
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.thread.WireEntry
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.Assert.*
import org.junit.Test

class PressTest {
    private val ranges = mutableListOf<QuietInterval>()
    private var dictating = false
    private var readable = true
    private var afterCut = {}
    private val audio = SpokenAskLiveAudio(
        { false }, { dictating }, { check(readable); ranges.toList() },
        { packets -> afterCut(); ByteArray(packets.size) { packets[it].first() } },
    )
    private val report = ButtonReport("test", 40_000, elapsedMs = 10_000)
    private val item = report.accept(null, null)!!.copy(previousAt = 39_000)
    private fun append(from: Long, until: Long, page: Long = 1, boot: Long = 1) {
        audio.append((from until until step 20L).map { LiveOpusPacket(it, boot, page, null, byteArrayOf(1)) }, until)
    }

    @Test fun contiguousSuffixExcludesCrossingPacketAndStopsAtPreviousPressOrGap() = runBlocking {
        append(0, 40_020)
        assertEquals(10_000L, audio.pressWindow(40_000, null, "p")!!.fromMs)
        assertEquals(35_020L, audio.pressWindow(40_005, 35_001, "p")!!.fromMs)
        assertEquals(40_000L, audio.pressWindow(40_005, null, "p")!!.toMs)
        append(41_000, 42_000)
        assertNull(audio.pressWindow(42_000, null, "p"))
        ranges += QuietInterval("p", 41_500, 41_611)
        assertEquals(41_620L, audio.pressWindow(42_000, null, "p")!!.fromMs)
        val old = audio.epoch
        audio.clear()
        assertNotEquals(old, audio.epoch)
        assertNull(audio.encodeWindow(0, null, false))
    }

    @Test fun onlyConsecutivePagesProveAMinuteOfSilence() = runBlocking {
        append(1_000, 2_000)
        append(62_000, 67_000, page = 2)
        assertEquals(62_000L, audio.pressWindow(67_000, null, "p")!!.fromMs)
        for ((page, boot) in listOf(3L to 1L, 2L to 2L)) {
            audio.clear()
            append(1_000, 2_000)
            append(62_000, 67_000, page, boot)
            assertNull(audio.pressWindow(67_000, null, "p"))
        }
        audio.clear()
        append(62_000, 67_000)
        assertNull(audio.pressWindow(67_000, null, "p"))
        assertEquals(62_000L, audio.pressWindow(67_000, 62_000, "p")!!.fromMs)
    }

    @Test fun wakeAudioSurvivesFirstAndRepeatedSettingsReadsButOffAudioCannotEnterAPress() = runBlocking {
        append(1_000, 2_000)
        val epoch = audio.epoch
        audio.transcription(null)
        assertNotNull(audio.encodeWindow(1_000, null, false))
        audio.transcription(true, 2_000)
        audio.transcription(true, 2_500)
        assertEquals(epoch, audio.epoch)
        append(2_000, 3_000)
        assertNotNull(audio.encodeWindow(1_000, null, false))
        assertNull(audio.pressWindow(3_000, null, "p"))
        assertEquals(2_000L, audio.pressWindow(3_000, 2_000, "p")!!.fromMs)
        audio.transcription(false)
        assertNull(audio.encodeWindow(1_000, null, false))
        append(2_000, 3_000)
        audio.transcription(false)
        assertNotNull(audio.encodeWindow(2_000, null, false))
        audio.transcription(true, 3_000)
        assertNull(audio.encodeWindow(2_000, null, false))
        append(2_980, 4_000)
        assertNull(audio.pressWindow(4_000, 2_900, "p"))
        assertEquals(3_000L, audio.pressWindow(4_000, 3_000, "p")!!.fromMs)
    }

    @Test fun waitsForCoverageAndSendsOnlyPressAndScreen() = runBlocking {
        append(39_000, 39_800)
        var sent = 0
        val job = async {
            item.ask(
                audio, "p", AskedFrom(tab = "thread"), { true }, { listOf(PressTurn("other", "tea")) },
                send = { request, key ->
                    assertEquals(item.press.id, key)
                    assertEquals(wireJson.parseToJsonElement(
                        """{"press":{"id":"$key","at":"1970-01-01T00:00:40Z","turns":[{"who":"other","text":"tea"}]},"screen":{"tab":"thread"}}"""
                    ), wireJson.encodeToJsonElement(request))
                    sent++
                },
            )
        }
        yield()
        assertFalse(job.isCompleted)
        append(39_800, 40_000)
        job.await()
        assertEquals(1, sent)
        val result = AskResult.parse("""{"kind":"reply","entry":3,"replyEntry":2,"text":""}""") as AskResult.Reply
        assertEquals("", result.text)
        assertEquals(3, result.entry)
    }

    @Test fun everyFailureLeavesItToTheRecording() = runBlocking {
        append(39_000, 40_000)
        var uploads = 0
        var sends = 0
        suspend fun attempt() = item.ask(audio, "p", null, { true }, { uploads++; error("unavailable") }, send = { _, _ -> sends++ })
        dictating = true
        attempt()
        dictating = false
        readable = false
        attempt()
        readable = true
        afterCut = { ranges += QuietInterval("p", 39_100, 39_200) }
        attempt()
        assertEquals(0, uploads)
        ranges.clear()
        afterCut = {}
        attempt()
        assertEquals(1, uploads)
        assertEquals(0, sends)
    }

    @Test fun clockSurvivesRestartAndNeverSlidesOnDuplicateReports() {
        val prefs = FakePreferences()
        val first = Presses(prefs, now = { 50_000L }).receive(report, "p", null)!!
        assertEquals(first.press.id, UUID.fromString(first.press.id).toString())
        val queue = Presses(prefs, now = { 50_000L })
        assertNull(queue.receive(report.copy(at = 40_999, elapsedMs = 10_999), "p", null))
        assertEquals(40_000L, queue.receive(report.copy(at = 41_000, elapsedMs = 11_000), "p", null)!!.previousAt)
        assertEquals(2, queue.waiting.size)
        queue.reconnect("different")
        assertTrue(Presses(prefs, now = { 50_000L }).waiting.isEmpty())
    }

    @Test fun monotonicRuleIgnoresWallClockJumpsAndDropsFutureBoundary() {
        val queue = Presses(FakePreferences(), now = { 50_000L })
        queue.receive(report, "p", null)!!
        assertNull(queue.receive(report.copy(at = 90_000, elapsedMs = 10_500), "p", null))
        val moved = queue.receive(report.copy(at = 30_000, elapsedMs = 13_100), "p", null)!!
        assertNull(moved.previousAt)
        assertEquals(2, queue.waiting.size)
    }

    @Test fun aSuppressedFirmwareRepeatCannotReturnAfterRestart() {
        val prefs = FakePreferences()
        val queue = Presses(prefs, now = { 50_000L })
        queue.receive(report.copy(event = "1:40000"), "p", null)!!
        val repeat = report.copy(at = 41_000, event = "2:41000", elapsedMs = 10_999)
        assertNull(queue.receive(repeat, "p", null))
        val restarted = Presses(prefs, now = { 50_000L })
        assertNull(restarted.receive(repeat.copy(elapsedMs = 18_000), "p", null))
        assertEquals(40_000L, restarted.receive(report.copy(event = "3:49000", at = 49_000, elapsedMs = 19_000), "p", null)!!.previousAt)
    }

    @Test fun failedCommitReportsAndActsFromMemoryWithoutASecondInsert() = runBlocking {
        for (wake in listOf(null, 35_000L)) {
            val prefs = FakePreferences().apply { isFull = true }
            var failures = 0
            val queue = Presses(prefs, now = { 50_000L }) { failures++ }
            var work = 0
            var accepted = 0
            val coordinator = PressCoordinator(this, queue, audio, { "p" }, { null }, { error("offline") },
                { null }, { null }, { false }, { _ -> }, { work++ }, pendingMs = 1)
            coordinator.receive(report, PressMode.Recording, wake, 36_500) { accepted++ }
            assertEquals(1, work)
            assertEquals(1, failures)
            assertEquals(1, accepted)
            val before = if (wake == null) queue.waiting.single() else queue.unmarked("p").single().press
            prefs.isFull = false
            if (wake != null) queue.resolve("p", wake, true)
            assertEquals(listOf(before), queue.waiting)
        }
    }

    @Test fun refusedWakeDropsAnUnresolvedHold() {
        for (asked in listOf(true, false)) {
            val prefs = FakePreferences()
            val item = Presses(prefs, now = { 50_000L }).receive(report, "p", 35_000, 36_500)!!
            val queue = Presses(prefs, now = { 50_000L })
            assertTrue(queue.waiting.isEmpty())
            val history = if (asked) listOf(WireEntry(2, Instant.EPOCH, words = "tea",
                wakeStart = Instant.ofEpochMilli(35_000))) else emptyList()
            queue.follow("p", history, item)
            queue.follow("p", emptyList(), item)
            assertTrue(queue.unmarked("p").isEmpty())
            assertTrue(queue.waiting.isEmpty())
        }
    }

    @Test fun steeredPressEndsWhenItsSharedAnswerLands() = runBlocking {
        val queue = Presses(FakePreferences(), now = { 50_000L })
        val coordinator = PressCoordinator(this, queue, audio, { "p" }, { null }, { error("offline") },
            { null }, { null }, { false }, { _ -> }, {}, pendingMs = 20)
        coordinator.receive(report, PressMode.Recording, null, null) {}
        val id = coordinator.pending.value.single().id
        coordinator.trackReply(id, AskResult.parse("""{"kind":"reply","entry":3,"replyEntry":2,"text":""}"""))
        coordinator.follow(listOf(WireEntry(2, Instant.EPOCH)))
        assertEquals(1, coordinator.pending.value.size)
        val press = WireEntry(3, Instant.EPOCH, pressId = id, answer = "", replyEntry = 2)
        val reply = WireEntry(2, Instant.EPOCH, answer = "done")
        val running = listOf(com.ericedouard.life.thread.Handed(running = true))
        coordinator.follow(listOf(press))
        assertEquals(1, coordinator.pending.value.size)
        coordinator.follow(listOf(press.copy(handed = running), reply))
        assertEquals(1, coordinator.pending.value.size)
        coordinator.follow(listOf(press, reply.copy(handed = running)))
        assertEquals(1, coordinator.pending.value.size)
        coordinator.follow(listOf(press, reply))
        assertTrue(coordinator.pending.value.isEmpty())
    }

    @Test fun pendingRowShowsHeardNothingWithoutAnyHistoryEvenWhenAnEntryWasAssigned() = runBlocking {
        val queue = Presses(FakePreferences(), now = { 50_000L })
        val events = mutableListOf<Map<String, String>>()
        val coordinator = PressCoordinator(this, queue, audio, { "p" }, { null }, { error("offline") },
            { null }, { null }, { false }, { _ -> }, {}, onFastEvent = { events += it }, pendingMs = 5)
        coordinator.receive(report, PressMode.Recording, null, null) {}
        assertEquals(queue.waiting, coordinator.pending.value.map { it.press })
        // The RPC result never owns the timer. Only a thread entry with the press id can retire it early.
        coordinator.follow(listOf(WireEntry(42, Instant.EPOCH)))
        assertEquals(1, coordinator.pending.value.size)
        assertFalse(coordinator.pending.value.single().timedOut)
        kotlinx.coroutines.withTimeout(1_000) {
            coordinator.pending.first { it.singleOrNull()?.timedOut == true }
        }
        assertEquals(1, queue.waiting.size)
        assertEquals(listOf("fallback", "no_entry"), events.map { it["outcome"] })
        assertEquals(setOf(queue.waiting.single().id), events.map { it["id"] }.toSet())
    }

    @Test fun markedHoldExpiresOnlyAfterOneDayEvenIfHistoryLaterSaysNoRequest() {
        val prefs = FakePreferences()
        var now = 35_000L
        val queue = Presses(prefs, now = { now })
        val saved = queue.receive(report, "p", now, 36_500)!!
        queue.marked("p", saved)
        now += 86_400_001L
        assertTrue(queue.resolve("p", 35_000, true).isEmpty())
        now = 35_000L
        assertTrue(queue.resolve("p", 35_000, true).isEmpty())
        assertTrue(queue.waiting.isEmpty())
    }

    @Test fun restartWaitsForWakeAndChangingComputersErasesIt() = runBlocking {
        for (end in listOf("noRequest", "notYou", "voiceUnknown", "wordsFailed", "asked", "unpaired")) {
            val prefs = FakePreferences()
            val saved = Presses(prefs, now = { 50_000L }).receive(report, "p", 35_000, 36_500)!!
            val queue = Presses(prefs, now = { 50_000L })
            val coordinator = PressCoordinator(this, queue, audio, { "p" }, { null }, { error("offline") },
                { null }, { null }, { false }, { _ -> }, {})
            val entry = WireEntry(1, Instant.EPOCH, wakeStart = Instant.ofEpochMilli(35_000))
            assertEquals(listOf(saved), queue.unmarked("p"))
            queue.marked("p", saved)
            coordinator.follow(listOf(entry))
            assertTrue(queue.waiting.isEmpty())
            assertTrue(queue.resolve("other", 35_000, true).isEmpty())
            if (end == "unpaired") { coordinator.forget(); queue.reconnect("other") }
            coordinator.follow(listOf(if (end == "asked") entry.copy(words = "tea") else
                entry.copy(markedWakeEnd = if (end == "unpaired") "noRequest" else end)))
            coordinator.follow(listOf(entry.copy(markedWakeEnd = "noRequest")))
            assertEquals(if (end == "noRequest") listOf(saved.press) else emptyList<Press>(), queue.waiting)
        }
        coroutineContext[kotlinx.coroutines.Job]!!.children.forEach { it.cancel() }
    }

    @Test fun liveAudioWaitsAtMostTwoSecondsAndNeverSendsStalePackets() = runBlocking {
        append(35_000, 39_800)
        kotlinx.coroutines.withTimeout(3_000) {
            assertNull(audio.pressWindow(40_000, null, "p"))
        }
    }

    @Test fun postedWakeNamesOnlyTheWakeAndItsEndAndSurvivesRestart() = runBlocking {
        val prefs = FakePreferences()
        val saved = Presses(prefs, now = { 50_000L }).receive(report, "p", 35_000, 36_500)!!
        val queue = Presses(prefs, now = { 50_000L })
        assertEquals(listOf(saved), queue.unmarked("p"))
        assertTrue(queue.unmarked("other").isEmpty())
        val paths = mutableListOf<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            paths += exchange.requestURI.path
            exchange.requestBody.readBytes()
            val response = """{"accepted":true}""".toByteArray()
            exchange.sendResponseHeaders(200, response.size.toLong())
            exchange.responseBody.use { it.write(response) }
        }
        server.start()
        try {
            val pairing = Pairing("http://127.0.0.1:${server.address.port}/voice", "test")
            assertTrue(saved.markWake(pairing, LifeOAuth.defaultHttp))
            queue.marked("p", saved)
            assertEquals(listOf("/voice/sources/test/wakes", "/voice/sources/test/wakes/speech-end"), paths)
            assertTrue(Presses(prefs, now = { 50_000L }).unmarked("p").isEmpty())
            assertTrue(queue.waiting.isEmpty())
            assertEquals(saved.press, queue.resolve("p", 35_000, true).single().press)
        } finally {
            server.stop(0)
        }
    }

    @Test fun settingIsOnPendantPage() {
        assertEquals(SettingsMap.Home.Page(SettingsArea.Pendant), SettingsMap.home("voice.pressInstruction", "pendant"))
    }

    @Test fun noHeardWordsOrOnItInEitherPressNotification() {
        val entry = WireEntry(1, Instant.EPOCH, pressId = "button", words = "secret", progress = WireEntry.Progress("read", "secret"))
        val live = LiveNotificationSnapshot.fromEntry("p", entry, 100)
        val heard = ThreadNotification.of(null, ThreadPage(listOf(entry)))!!
        assertFalse(live.toString().contains("secret"))
        assertFalse(heard.toString().contains("secret"))
        assertFalse(live.toString().contains("On it"))
        assertFalse(heard.toString().contains("On it"))
        assertEquals(PressWording.PRESSED, live.title)
        assertEquals(PressWording.WORKING, live.body)
        assertEquals(PressWording.PRESSED_CHIP, live.shortChip)
        assertEquals(PressWording.PRESSED, heard.title)
        assertEquals(PressWording.WORKING, heard.body)

        val paused = LiveNotificationSnapshot.fromEntry("p", entry.copy(isPendantPaused = true), 100)
        assertEquals(PressWording.PRESSED, paused.title)
        assertEquals(PressWording.PAUSED_NOTIFICATION, paused.body)
        assertEquals(PressWording.PAUSED_CHIP, paused.shortChip)
    }

    @Test fun pressStartsOnLifesWorkingLineThenShowsThePendantQuestionAndAnswer() {
        val wire = WireEntry(1, Instant.EPOCH, pressId = "button", words = "")
        fun turn(entry: ThreadEntry) = ThreadTimeline.Line.Turn(entry, null, entry, null)
        val empty = ThreadEntry.of(wire, "1")
        for (entry in listOf(empty.copy(entry = null), empty)) {
            assertFalse(turn(entry).hasQuestion)
            assertTrue(turn(entry).hasPressLine)
            assertTrue(turn(entry).copy(isPendingPress = true).showsLife(null, false))
            assertFalse(turn(entry).showsLife(null, false))
            assertEquals(PressWording.WORKING, entry.pressStep)
        }
        val asking = ThreadEntry.of(wire.copy(words = "Check tomorrow"), "1")
        assertTrue(turn(asking).hasQuestion)
        assertTrue(turn(asking).hasPressLine)
        assertNull(asking.pressStep)
        val known = ThreadEntry.of(wire.copy(words = "Check tomorrow", answer = "Free"), "1")
        assertTrue(turn(known).hasQuestion && known.isSpoken)
        assertTrue("press line stays above turn in history", turn(known).hasPressLine)
        assertEquals("Check tomorrow", known.words)
        assertNull(known.pressStep)
        assertEquals("Free", turn(known).response?.answer)
        assertNull(empty.copy(replyEntry = 2).pressStep)
        assertNull(ThreadEntry.of(wire.copy(answer = "Done"), "1").pressStep)

        val paused = ThreadEntry.of(wire.copy(isPendantPaused = true), "1")
        assertTrue(turn(paused).hasPressLine)
        assertTrue(turn(paused).showsLife(null, false))
        assertNull(paused.pressStep)
        assertTrue(PressWording.isFixedPausedAnswer(PressWording.PAUSED_LINE))
        assertTrue(PressWording.isFixedPausedAnswer("Your pendant is paused, so Life didn't hear you."))
    }

    @Test fun speed2SilenceBeforePressCutsAtLastSoundOnlyWithStopMarkerAndNextPageStatus() = runBlocking {
        // Predecessor page proves the silent gap before speech; speech ended 10 s before the press (at 30_000, press at 40_000).
        append(1_000, 2_000, page = 4, boot = 1)
        append(28_000, 30_000, page = 5, boot = 1)
        // Without stop marker or status probe, 10 s silence cannot take the fast path.
        audio.recordPageEnd(boot = 1, pageIndex = 5, endsWithStopSession = false, hasAudio = true)
        assertNull(
            audio.pressWindow(40_000, null, "p") {
                LimitlessStatus(LimitlessStatus.Storage(1, 6, 90, 100), isCharging = false, recording = RecordingReport.NotRecording)
            },
        )
        // With stop marker AND numbered NOT_RECORDING status with newest == 6 (page 5 + 1): cuts cleanly at last sound!
        audio.recordPageEnd(boot = 1, pageIndex = 5, endsWithStopSession = true, hasAudio = true)
        val proved = audio.pressWindowWithOutcome(40_000, null, "p") {
            LimitlessStatus(LimitlessStatus.Storage(1, 6, 90, 100), isCharging = false, recording = RecordingReport.NotRecording)
        }
        assertEquals("silence_proof", proved.via)
        assertEquals(28_000L, proved.window!!.fromMs)
        assertEquals(30_000L, proved.window!!.toMs)

        // Status says Recording (sound restarted and still open): must NOT cut early.
        assertNull(
            audio.pressWindow(40_000, null, "p") {
                LimitlessStatus(LimitlessStatus.Storage(1, 6, 90, 100), isCharging = false, recording = RecordingReport.Recording)
            },
        )
        // Status says NOT_RECORDING but newest == 7 (page 6 was sealed in between): must NOT cut early.
        assertNull(
            audio.pressWindow(40_000, null, "p") {
                LimitlessStatus(LimitlessStatus.Storage(1, 7, 90, 100), isCharging = false, recording = RecordingReport.NotRecording)
            },
        )
        // No status reply: must NOT cut early.
        assertNull(audio.pressWindow(40_000, null, "p") { null })
        // Privacy guards still block even when silence proof holds.
        dictating = true
        assertNull(
            audio.pressWindow(40_000, null, "p") {
                LimitlessStatus(LimitlessStatus.Storage(1, 6, 90, 100), isCharging = false, recording = RecordingReport.NotRecording)
            },
        )
        dictating = false
        ranges += QuietInterval("p", 28_000, 30_000)
        assertNull(
            audio.pressWindow(40_000, null, "p") {
                LimitlessStatus(LimitlessStatus.Storage(1, 6, 90, 100), isCharging = false, recording = RecordingReport.NotRecording)
            },
        )
        ranges.clear()
        // If sound restarted and the new page arrives within 2 s, the last correction is never lost.
        val lateJob = async {
            audio.pressWindowWithOutcome(40_000, null, "p") {
                LimitlessStatus(LimitlessStatus.Storage(1, 6, 90, 100), isCharging = false, recording = RecordingReport.Recording)
            }
        }
        yield()
        assertFalse(lateJob.isCompleted)
        append(39_000, 40_000, page = 6, boot = 1)
        val lateResult = lateJob.await()
        assertEquals("live", lateResult.via)
        assertEquals(40_000L, lateResult.window!!.toMs)
    }

    @Test fun pausedPressNeverEntersRecordingQueueAndSurvivesRestartAndFalseWake() {
        val prefs = FakePreferences()
        var now = 50_000L
        val queue = Presses(prefs, now = { now })
        val paused = queue.receive(report, "p", wakeStart = null, mode = PressMode.Paused)!!
        assertTrue("paused never enters recording queue", queue.waiting.isEmpty())
        assertEquals(listOf(paused.press), Presses(prefs, now = { now }).pausedFor("p"))
        // False wake preserves Paused mode.
        val heldPaused = queue.receive(report.copy(at = 52_000, elapsedMs = 12_000), "p", wakeStart = 51_000, wakeEnd = 51_500, mode = PressMode.Paused)!!
        assertTrue(queue.waiting.isEmpty())
        val released = Presses(prefs, now = { now }).resolve("p", 51_000, isFalseWake = true)
        assertEquals(listOf(heldPaused), released)
        assertTrue("released paused press never enters recording queue", queue.waiting.isEmpty())
        assertEquals(listOf(paused.press, heldPaused.press), queue.pausedFor("p"))
        // Acknowledgement removes only that id.
        queue.landed("p", setOf(paused.press.id))
        assertEquals(listOf(heldPaused.press), queue.pausedFor("p"))
        // Dropped after 24 h.
        now += 86_420_000L
        assertTrue(Presses(prefs, now = { now }).pausedFor("p").isEmpty())
    }

    @Test fun unknownPressEntersRecordingAtOnceAndResolvesOnFirstModeEvidenceAcrossRestart() {
        val prefs = FakePreferences()
        var now = 50_000L
        val queue = Presses(prefs, now = { now })
        val item = queue.receive(report, "p", wakeStart = null, mode = PressMode.Unknown)!!
        assertEquals(listOf(item.press), queue.waiting)
        assertEquals(listOf(item.press), Presses(prefs, now = { now }).unknownFor("p"))
        // After restart, paused evidence moves it to PAUSED under the same id.
        val restarted = Presses(prefs, now = { now })
        val moved = restarted.resolveUnknown("p", PressMode.Paused)
        assertEquals(listOf(item.press), moved)
        assertTrue(restarted.unknownFor("p").isEmpty())
        assertEquals(listOf(item.press), restarted.pausedFor("p"))

        // Recording evidence clears unknown and adds nothing to paused.
        val item2 = restarted.receive(report.copy(at = 55_000, elapsedMs = 15_000), "p", wakeStart = null, mode = PressMode.Unknown)!!
        assertEquals(listOf(item2.press), restarted.unknownFor("p"))
        assertTrue(restarted.resolveUnknown("p", PressMode.Recording).isEmpty())
        assertTrue(restarted.unknownFor("p").isEmpty())
        assertEquals(listOf(item.press), restarted.pausedFor("p"))

        // Unknown dropped after 24 h.
        restarted.receive(report.copy(at = 60_000, elapsedMs = 20_000), "p", wakeStart = null, mode = PressMode.Unknown)!!
        now += 86_420_000L
        assertTrue(Presses(prefs, now = { now }).unknownFor("p").isEmpty())
    }

    @Test fun fastEventEmitsTimingsAndNeverWords() = runBlocking {
        append(39_000, 40_000)
        var clock = 1_000L
        val metrics = item.ask(
            audio, "p", null,
            stillRecording = { true },
            hear = { clock += 250L; listOf(PressTurn("owner", "secret words")) },
            send = { _, _ -> clock += 120L },
            clockMs = { clock },
        )
        val fields = metrics.toFields()
        assertEquals("sent", fields["outcome"])
        assertEquals("live", fields["via"])
        assertEquals("250", fields["check_ms"])
        assertEquals("120", fields["send_ms"])
        assertFalse(fields.toString().contains("secret"))
    }

    private val silent: suspend () -> LimitlessStatus? = {
        LimitlessStatus(LimitlessStatus.Storage(1, 7, 90, 100), isCharging = false, recording = RecordingReport.NotRecording)
    }

    @Test fun aLostPageBeforeTheSilenceNeverCutsItsWordsOff() = runBlocking {
        append(1_000, 2_000, page = 4)
        append(28_000, 30_000, page = 5)
        // Page 6 held sound that never reached the buffer.
        audio.recordPageEnd(boot = 1, pageIndex = 6, endsWithStopSession = true, hasAudio = true)
        assertNull(audio.pressWindow(40_000, null, "p", silent))
        // Page 6 only closes page 5's sound: nothing is missing.
        audio.recordPageEnd(boot = 1, pageIndex = 6, endsWithStopSession = true, hasAudio = false)
        assertEquals(30_000L, audio.pressWindow(40_000, null, "p", silent)!!.toMs)
        // An older page that comes again changes nothing.
        audio.recordPageEnd(boot = 1, pageIndex = 5, endsWithStopSession = false, hasAudio = true)
        assertEquals(30_000L, audio.pressWindow(40_000, null, "p", silent)!!.toMs)
    }

    @Test fun anAnsweredUnknownPressIsNeverSaidPausedLater() = runBlocking {
        val queue = Presses(FakePreferences(), now = { 50_000L })
        val receipts = mutableListOf<Boolean>()
        val coordinator = PressCoordinator(this, queue, audio, { "p" }, { null }, { error("offline") },
            { null }, { null }, { false }, { receipts += it }, {})
        coordinator.receive(report, PressMode.Unknown, null, null) {}
        val id = coordinator.pending.value.single().id
        coordinator.follow(listOf(WireEntry(1, Instant.EPOCH, pressId = id, words = "Tea", answer = "Done")))
        coordinator.onModeEvidence(PressMode.Paused)
        assertTrue(queue.unknownFor("p").isEmpty() && queue.pausedFor("p").isEmpty())
        assertTrue(coordinator.pending.value.isEmpty())
        assertEquals(listOf(false), receipts)
        coordinator.forget()
    }

    @Test fun aPressHeldUnderAWakeLearnsItWasPausedBeforeItsRelease() {
        val queue = Presses(FakePreferences(), now = { 50_000L })
        val item = queue.receive(report, "p", wakeStart = 35_000, wakeEnd = 36_500, mode = PressMode.Unknown)!!
        assertTrue(queue.resolveUnknown("p", PressMode.Paused).isEmpty())
        assertEquals(PressMode.Paused, queue.resolve("p", 35_000, isFalseWake = true).single().mode)
        assertEquals(listOf(item.press), queue.pausedFor("p"))
        assertTrue(queue.waiting.isEmpty() && queue.unknownFor("p").isEmpty())
    }
}
