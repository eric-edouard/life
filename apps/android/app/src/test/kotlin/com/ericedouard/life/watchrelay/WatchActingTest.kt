package com.ericedouard.life.watchrelay

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.watch.WatchCommand
import com.ericedouard.life.watch.WatchCommandReply
import com.ericedouard.life.watch.WatchSnapshot
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.LifeActions
import com.ericedouard.life.answers.MemoryRecords
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.RequestThreadItem.State
import com.ericedouard.life.answers.ScriptedCall
import com.ericedouard.life.answers.card
import com.ericedouard.life.answers.clock24
import com.ericedouard.life.answers.t0
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.pendant.CopyFailure
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.watch.FaceNote
import com.ericedouard.life.watch.WatchRecordingGlance
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Pure JVM tests for Order W1b phone-side acting: live command serialization, relay FIFO sequence ordering
 * under concurrent `clear()`, safe watch action gating, Limitless pause/resume confirmation, and non-queued
 * card answer security walls.
 */
class WatchActingTest {
    private class FakePendant(
        override var hasPendant: Boolean = true,
        override var kind: PendantKind = PendantKind.Limitless,
        override var isSyncOn: Boolean = true,
        override var isAllowed: Boolean = true,
        initial: PendantStatus = PendantStatus(link = PendantLink.Held, recording = RecordingState.Recording),
        var onAsk: (Boolean, MutableStateFlow<PendantStatus>) -> Unit = { _, _ -> },
    ) : WatchPendantControl {
        override val status = MutableStateFlow(initial)
        val asked = mutableListOf<Boolean>()
        override fun askRecording(toRecord: Boolean) {
            asked += toRecord
            onAsk(toRecord, status)
        }
    }

    private fun draftedItem(
        ref: String = "dec_1",
        version: String = "v1",
        text: String = "See you at eight",
    ) = RequestThreadItem(
        ref = ref,
        state = State.NEEDS_YOU,
        isOpen = true,
        card = card(
            options = """[{"id":"send","label":"Send","outgoing":true},{"id":"wait","label":"Wait"}]""",
            ref = ref,
            version = version,
            more = """"isWaitingOnOwner":true,"recommended":"send","draft":{"to":"Kit","channel":"whatsapp","text":"$text"}""",
        ),
    )

    private fun replyItem(version: String = "v1") = RequestThreadItem(
        ref = "dec_2",
        state = State.NEEDS_YOU,
        isOpen = true,
        card = card(
            options = """[{"id":"yes","label":"Yes"},{"id":"no","label":"No"}]""",
            ref = "dec_2",
            version = version,
            more = """"isWaitingOnOwner":true,"takesOwnWords":true""",
        ),
    )

    private fun sensitiveItem(version: String = "v1") = RequestThreadItem(
        ref = "dec_sec",
        state = State.NEEDS_YOU,
        isOpen = true,
        card = card(
            options = """[{"id":"confirm","label":"It's me","verifiesOwner":true},{"id":"no","label":"No"}]""",
            ref = "dec_sec",
            version = version,
            more = """"isWaitingOnOwner":true,"takesOwnWords":true""",
        ),
    )

    @Test fun commandAndReplyWireRoundTrip() {
        val commands: List<WatchCommand> = listOf(
            WatchCommand.SetRecording(id = "c1", toRecord = false),
            WatchCommand.SetRecording(id = "c2", toRecord = true),
            WatchCommand.AnswerCard(id = "c3", ref = "dec_1", cardVersion = "v1", action = WatchCommand.CardAction.Send),
            WatchCommand.AnswerCard(id = "c4", ref = "dec_2", cardVersion = "v2", action = WatchCommand.CardAction.Reply, replyText = "On my way"),
            WatchCommand.AnswerCard(id = "c5", ref = "dec_3", cardVersion = "", action = WatchCommand.CardAction.Later),
        )
        for (cmd in commands) {
            assertEquals(cmd, WatchCommand.decode(cmd.encode()))
        }
        assertNull(WatchCommand.decode("bad json".toByteArray()))

        val reply = WatchCommandReply(id = "c3", ok = true, outcome = "Sent", detail = "Sent to Kit.")
        assertEquals(reply, WatchCommandReply.decode(reply.encode()))
        assertNull(WatchCommandReply.decode("not json".toByteArray()))

        val note = FaceNote(text = "Paused", detail = "Recording paused.", untilMillis = 60_000L)
        assertEquals(note, FaceNote.decode(note.encode()))
        assertTrue(note.isActive(59_999L))
        assertFalse(note.isActive(60_000L))
    }

    @Test fun relayFifoEnqueueStrictlyMatchesMonotonicSequenceUnderConcurrentClear() = runBlocking {
        val prefs = FakePreferences()
        val received = CopyOnWriteArrayList<WatchSnapshot>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            var tick = 1_000L
            val relay = WatchRelay(
                prefs = prefs,
                transport = { raw -> WatchSnapshot.decode(raw)?.let { received += it } },
                scope = scope,
                currentPairingId = { "pair-1" },
                now = { synchronized(prefs) { tick += 1L; tick } },
                ioDispatcher = Dispatchers.Default,
            )
            val jobs = (1..25).map { idx ->
                scope.launch {
                    if (idx % 5 == 0) {
                        relay.clear()
                    } else {
                        relay.updateRecording(WatchRecordingGlance(connected = true, statusHeadline = "State $idx"))
                    }
                }
            }
            jobs.forEach { it.join() }
            delay(100)
            assertTrue("Expected snapshots delivered", received.size >= 5)
            for (i in 1 until received.size) {
                assertTrue(
                    "Out-of-order FIFO delivery: ${received[i - 1].sequence} -> ${received[i].sequence}",
                    received[i].sequence > received[i - 1].sequence,
                )
            }
        } finally {
            scope.cancel()
        }
    }

    @Test fun cardsOfGatesWatchSendOnUntruncatedPlainDraftsAndRedactsSensitive() {
        val shortDraft = draftedItem(text = "Short reply")
        val longItem = draftedItem(ref = "dec_long", text = "A".repeat(WatchSnapshot.MAX_DRAFT_CHARS + 10))
        val mentionsItem = RequestThreadItem(
            ref = "dec_mentions",
            state = State.NEEDS_YOU,
            isOpen = true,
            card = card(
                options = """[{"id":"send","label":"Send","outgoing":true}]""",
                ref = "dec_mentions",
                version = "v1",
                more = """"isWaitingOnOwner":true,"recommended":"send","draft":{"to":"Team","channel":"whatsapp","text":"Hi @Nora","mentions":[{"name":"Nora"}]}""",
            ),
        )
        val sensitive = sensitiveItem()
        val page = ThreadPage(entries = emptyList(), cards = listOf(shortDraft, longItem, mentionsItem, sensitive))

        val (_, _, cards) = WatchSnapshotBuilder.cardsOf(page, 1_000L, showsHiddenInLife = false)!!
        val byRef = cards.associateBy { it.ref }

        val cShort = byRef["dec_1"]!!
        assertTrue(cShort.canSend)
        assertTrue(cShort.canLater)
        assertEquals("v1", cShort.cardVersion)
        assertEquals("Kit on WhatsApp", cShort.recipient)

        val cLong = byRef["dec_long"]!!
        assertFalse("Truncated draft MUST NOT allow one-tap Send from watch", cLong.canSend)

        val cMentions = byRef["dec_mentions"]!!
        assertFalse("Draft with mentions MUST NOT allow one-tap Send from watch", cMentions.canSend)

        val cSec = byRef["dec_sec"]!!
        assertTrue(cSec.isSensitive)
        assertFalse(cSec.canSend)
        assertFalse(cSec.canReply)
        assertFalse(cSec.canLater)
        assertNull(cSec.recipient)
        assertNull(cSec.draftPreview)
    }

    @Test fun setRecordingConfirmsLiveHandlesRetryAfterFailedAndFailsFastOnTimeout() = runBlocking {
        var activePairing: String? = null
        val pendant = FakePendant()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val answers = Answers(
                ScriptedCall({ "{}" }),
                MemoryRecords(),
                { activePairing },
                scope,
                { OwnerCheck.Outcome.NotPassed("n/a") },
                { HostUnlock.Outcome.Cancelled },
                now = { t0 },
                pause = {},
            )
            val handler = WatchCommandHandler(
                pairing = { activePairing },
                pendant = pendant,
                answers = answers,
                readConversation = { ThreadPage(emptyList(), emptyList()) },
                clock = { clock24 },
                mainDispatcher = Dispatchers.Unconfined,
                recordingTimeoutMillis = 150L,
            )

            // Unpaired refuses immediately.
            val rUnpaired = handler.handle(WatchCommand.SetRecording("1", toRecord = false))
            assertFalse(rUnpaired.ok)
            assertEquals("Not paired", rUnpaired.outcome)
            assertTrue(pendant.asked.isEmpty())

            activePairing = "pair-1"

            // Non-Limitless pendant refuses.
            pendant.kind = PendantKind.Omi
            val rOmi = handler.handle(WatchCommand.SetRecording("2", toRecord = false))
            assertFalse(rOmi.ok)
            assertEquals("No Limitless", rOmi.outcome)
            pendant.kind = PendantKind.Limitless

            // Disconnected refuses.
            pendant.status.value = PendantStatus(link = PendantLink.Away, recording = RecordingState.Recording)
            val rDisc = handler.handle(WatchCommand.SetRecording("3", toRecord = false))
            assertFalse(rDisc.ok)
            assertEquals("Not connected", rDisc.outcome)

            // A cause the phone knows is named, never "Not connected", and nothing is asked of the pendant.
            suspend fun refused() = handler.handle(WatchCommand.SetRecording("3b", toRecord = false)).also { assertFalse(it.ok) }.outcome
            pendant.status.value = PendantStatus(link = PendantLink.Away, failure = CopyFailure.NotBonded)
            assertEquals("Pair again", refused())
            pendant.status.value = PendantStatus(link = PendantLink.BluetoothOff)
            assertEquals("Bluetooth off", refused())
            pendant.isAllowed = false
            assertEquals("Not allowed", refused())
            pendant.isSyncOn = false
            assertEquals("Sync off", refused())
            pendant.hasPendant = false
            assertEquals("No pendant", refused())
            pendant.hasPendant = true
            pendant.isSyncOn = true
            pendant.isAllowed = true
            assertTrue(pendant.asked.isEmpty())

            // Connected Limitless confirms Pause cleanly.
            pendant.status.value = PendantStatus(link = PendantLink.Held, recording = RecordingState.Recording)
            pendant.onAsk = { toRecord, flow ->
                scope.launch {
                    flow.value = PendantStatus(link = PendantLink.Held, recording = RecordingState.Asked(toRecord))
                    delay(10)
                    flow.value = PendantStatus(link = PendantLink.Held, recording = RecordingState.Paused)
                }
            }
            val rPause = handler.handle(WatchCommand.SetRecording("4", toRecord = false))
            assertTrue(rPause.ok)
            assertEquals("Paused", rPause.outcome)

            // Retry after a previous Failed state skips the stale Failed and awaits new confirmation.
            pendant.status.value = PendantStatus(link = PendantLink.Held, recording = RecordingState.Failed(toRecord = true))
            pendant.onAsk = { toRecord, flow ->
                scope.launch {
                    delay(15)
                    flow.value = PendantStatus(link = PendantLink.Held, recording = RecordingState.Asked(toRecord))
                    delay(15)
                    flow.value = PendantStatus(link = PendantLink.Held, recording = RecordingState.Recording)
                }
            }
            val rRetry = handler.handle(WatchCommand.SetRecording("5", toRecord = true))
            assertTrue("Retry after previous Failed should confirm cleanly", rRetry.ok)
            assertEquals("Recording", rRetry.outcome)

            // Silent pendant times out cleanly (never queued).
            pendant.onAsk = { toRecord, flow ->
                flow.value = PendantStatus(link = PendantLink.Held, recording = RecordingState.Asked(toRecord))
            }
            val rTimeout = handler.handle(WatchCommand.SetRecording("6", toRecord = false))
            assertFalse(rTimeout.ok)
            assertEquals("No answer", rTimeout.outcome)
        } finally {
            scope.cancel()
        }
    }

    @Test fun answerCardEnforcesSecurityWallsVersionMatchAndNeverQueues() = runBlocking {
        var activePairing: String? = "pair-1"
        val pendant = FakePendant()
        var currentPage = ThreadPage(emptyList(), listOf(draftedItem(), replyItem(), sensitiveItem()))
        var readShouldFail = false
        var settledCount = 0
        val call = ScriptedCall(
            { """{"ref":"dec_1","kind":"agent question","send":{"state":"sent"}}""" },
            { """{"ref":"dec_2","kind":"agent question"}""" },
        )
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val answers = Answers(
                call,
                MemoryRecords(),
                { activePairing },
                scope,
                { OwnerCheck.Outcome.NotPassed("never asked") },
                { HostUnlock.Outcome.Cancelled },
                now = { t0 },
                pause = {},
            )
            val handler = WatchCommandHandler(
                pairing = { activePairing },
                pendant = pendant,
                answers = answers,
                readConversation = {
                    if (readShouldFail) throw LifeError.Unreachable
                    currentPage
                },
                clock = { clock24 },
                onCardSettled = { settledCount += 1 },
                mainDispatcher = Dispatchers.Unconfined,
            )

            // Forged command on a sensitive card is unconditionally refused.
            val rSec = handler.handle(
                WatchCommand.AnswerCard("a1", "dec_sec", "v1", WatchCommand.CardAction.Reply, replyText = "ok"),
            )
            assertFalse(rSec.ok)
            assertEquals("Open phone", rSec.outcome)
            assertTrue(call.requests.isEmpty())

            // Stale cardVersion on Send is refused.
            val rStale = handler.handle(
                WatchCommand.AnswerCard("a2", "dec_1", "v0", WatchCommand.CardAction.Send),
            )
            assertFalse(rStale.ok)
            assertEquals("Changed", rStale.outcome)
            assertTrue(call.requests.isEmpty())

            // Offline read fails immediately and never queues.
            readShouldFail = true
            val rOffline = handler.handle(
                WatchCommand.AnswerCard("a3", "dec_1", "v1", WatchCommand.CardAction.Later),
            )
            assertFalse(rOffline.ok)
            assertTrue(answers.queued.value.isEmpty())
            readShouldFail = false

            // Valid Send goes through Answers once and confirms.
            val rSend = handler.handle(
                WatchCommand.AnswerCard("a4", "dec_1", "v1", WatchCommand.CardAction.Send),
            )
            assertTrue(rSend.ok)
            assertEquals("Sent.", rSend.outcome)
            assertEquals("Sent to Kit.", rSend.detail)
            assertEquals(1, settledCount)

            // Valid Reply sends dictated words.
            val rReply = handler.handle(
                WatchCommand.AnswerCard("a5", "dec_2", "v1", WatchCommand.CardAction.Reply, replyText = "Sounds good"),
            )
            assertTrue(rReply.ok)
            assertEquals("Sounds good", call.requests.last().note)
            assertEquals(2, settledCount)

            // Mid-call network drop on Later exhausts transient tries, fails immediately, and NEVER enters AnswerQueue!
            val failingCall = ScriptedCall(
                { throw CallError.Unreachable },
                { throw CallError.Unreachable },
                { throw CallError.Unreachable },
            )
            val failingAnswers = Answers(
                failingCall,
                MemoryRecords(),
                { activePairing },
                scope,
                { OwnerCheck.Outcome.NotPassed("never asked") },
                { HostUnlock.Outcome.Cancelled },
                now = { t0 },
                pause = {},
            )
            val failingHandler = WatchCommandHandler(
                pairing = { activePairing },
                pendant = pendant,
                answers = failingAnswers,
                readConversation = { currentPage },
                clock = { clock24 },
                mainDispatcher = Dispatchers.Unconfined,
            )
            val rLaterFail = failingHandler.handle(
                WatchCommand.AnswerCard("a6", "dec_2", "v1", WatchCommand.CardAction.Later),
            )
            assertFalse(rLaterFail.ok)
            assertTrue("Watch Later must NEVER enter AnswerQueue", failingAnswers.queued.value.isEmpty())
            assertEquals(LifeActions.TRIES, failingCall.requests.size)
            assertTrue(failingCall.requests.all { it == AnswerRequest.later("dec_2") })
        } finally {
            scope.cancel()
        }
    }
}
