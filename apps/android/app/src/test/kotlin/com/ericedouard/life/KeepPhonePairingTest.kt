package com.ericedouard.life

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionProof
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerQueue
import com.ericedouard.life.answers.AnswerRecords
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.connection.ConnectionCheck
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.settings.SettingsAlert
import com.ericedouard.life.settings.SettingsFacts
import com.ericedouard.life.settings.phone.ComputerStepStage
import com.ericedouard.life.settings.phone.FinishStage
import com.ericedouard.life.settings.phone.FinishStep
import com.ericedouard.life.settings.phone.SettingsReminders
import com.ericedouard.life.shell.tellConnection
import com.ericedouard.life.toasts.Toasts
import java.io.IOException
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KeepPhonePairingTest {
    @Test fun second401AfterGoodRefreshIsUnknownPhoneAndKeepsPairing() = FakeLife().use { life ->
        val held = life.pair()
        val store = FakeLife.Memory(held)
        var mcpCalls = 0
        life.mcp = { exchange, _ ->
            mcpCalls++
            exchange.sendResponseHeaders(401, -1)
            exchange.close()
        }
        val error = runBlocking {
            runCatching { MCPClient(store).call(held.pairingId, "read_life_conversation") }.exceptionOrNull()
        }
        assertEquals(LifeError.UnknownPhone, error)
        assertEquals(2, mcpCalls)
        assertEquals(held.pairingId, store.held?.pairingId)
        assertEquals("refresh-2", store.held?.tokens?.refresh)
    }

    @Test fun refusalDuringFlushKeepsBothQueuedAnswersUnderSameKeysThenSendsEachOnce() = runBlocking {
        val records = object : AnswerRecords {
            private val values = mutableMapOf<String, String>()
            override fun read(name: String): String? = values[name]
            override fun write(name: String, text: String): Boolean {
                values[name] = text
                return true
            }
        }
        val queue = AnswerQueue(records, now = { Instant.parse("2026-12-28T10:00:00Z") })
        val req1 = AnswerRequest("dec_1", listOf("allow"), cardVersion = "v1")
        val req2 = AnswerRequest("dec_2", listOf("allow"), cardVersion = "v1")
        queue.add(req1, "key-1", "p1")
        queue.add(req2, "key-2", "p1")

        // First flush hits UnknownPhone -> CallError.Unsent -> canTryAgain == true -> both stay, nothing dropped.
        val failure = ActionFailure.of(CallError.of(LifeError.UnknownPhone))
        assertTrue(failure.canTryAgain)
        assertTrue(failure.isSameTap)
        assertFalse(failure.mayHaveHappened)
        queue.flush("p1") { ActionState.Failed(failure) }
        assertEquals(listOf("key-1", "key-2"), queue.entries.value.map { it.key })
        assertEquals(null, queue.caughtUp.value)

        // Next flush succeeds -> each sent once under its exact key.
        val sentKeys = mutableListOf<String>()
        queue.flush("p1") { entry ->
            sentKeys += entry.key
            ActionState.Succeeded(ActionProof.Recorded)
        }
        assertEquals(listOf("key-1", "key-2"), sentKeys)
        assertTrue(queue.entries.value.isEmpty())
        assertEquals(AnswerQueue.Catchup(sent = 2, dropped = 0), queue.caughtUp.value)
    }

    @Test fun cutOffTryThenRefusalInLaterFlushReadsMayHaveGoneAndStaysQueued() {
        val refusedState = ActionState.Failed(ActionFailure.of(CallError.of(LifeError.UnknownPhone)))
        // Without a prior cut-off tap, it reads NotSent.
        assertEquals(DraftDelivery.NotSent, DraftDelivery.of(refusedState, isTapMayBeLost = false))
        // When the tap record marks an earlier cut-off try, it reads MayHaveGone while keeping canTryAgain == true.
        assertEquals(DraftDelivery.MayHaveGone(0), DraftDelivery.of(refusedState, isTapMayBeLost = true))
        assertTrue(refusedState.failure.canTryAgain)
        assertFalse(refusedState.failure.mayHaveHappened)
    }

    @Test fun connectionCheckAndVoiceLineUseExactWordsOnUnknownPhone() {
        val lifeCheck = ConnectionCheck.of(Half.Life, LifeError.UnknownPhone, hasNetwork = true, at = 1_000L)
        assertEquals(ConnectionCheck.Found.NotPaired, lifeCheck.found)
        assertEquals(OutOfReachReason.UNKNOWN_PHONE_CONNECTION_LINE, lifeCheck.reason)
        val lines = ConnectionCheck.lines(Half.Life, lifeCheck)
        assertEquals(true, lines[0].isPassed)
        assertEquals(false, lines[1].isPassed)
        assertEquals(true, lines[1].isFailed)

        val wrappedVoice = IOException("Voice authorization unavailable", LifeError.UnknownPhone)
        assertEquals(LifeError.UnknownPhone, LifeError.of(wrappedVoice))
        val voiceCheck = ConnectionCheck.of(Half.Voice, LifeError.of(wrappedVoice), hasNetwork = true, at = 1_000L)
        assertEquals(ConnectionCheck.Found.NotPaired, voiceCheck.found)
        assertEquals(OutOfReachReason.UNKNOWN_PHONE_VOICE_LINE, voiceCheck.reason)
    }

    @Test fun settingsAlertChecksUnknownPhoneBeforeOutOfReachAndNeverRemindOutOfReachDoesNotHideIt() {
        val reminders = SettingsReminders().putAway(SettingsAlert.OutOfReach.id, SettingsReminders.Choice.Never, 1_000L, ZoneOffset.UTC)
        val facts = SettingsFacts(view = null, integrations = null, isOutOfReach = true, isOffline = false, isUnknownPhone = true)
        val needs = facts.needs(reminders, 1_000L)
        val alert = needs.alerts.single() as SettingsAlert.NotLetIn
        assertEquals(OutOfReachReason.UNKNOWN_PHONE_CONNECTION_LINE, alert.why)
        assertEquals("Open Connection", alert.button)
    }

    @Test fun outOfReachReasonWordsAcrossAllThreeReasonsAndSurfaces() {
        for (reason in OutOfReachReason.entries) {
            val toasts = Toasts()
            var openedConnection = false
            toasts.tellConnection("09:12", reason = reason, waiting = 1, openConnection = { openedConnection = true })
            val toast = toasts.stack.shown.single().content
            if (reason == OutOfReachReason.UnknownPhone) {
                assertEquals("Your computer doesn’t know this phone", toast.title)
                assertEquals(
                    "Life keeps trying. Nothing is sent until your computer knows this phone again. If this stays, or you removed this phone, open Connection.\n1 answer waits for your computer.",
                    toast.more,
                )
                assertEquals("Open Connection", toast.action?.label)
                toast.action?.run?.invoke()
                assertTrue(openedConnection)
                for (text in listOf(
                    toast.title,
                    toast.more.orEmpty(),
                    reason.messagingWords,
                    reason.shortLine,
                    reason.pageLoadLine,
                    reason.chatLoadLine,
                    reason.draftBlockedLine,
                    ComputerStepStage.of("backup", null, isOutOfReach = true, outOfReachReason = reason).lead,
                    FinishStage.of(FinishStep.Backup, null, isOutOfReach = true, outOfReachReason = reason).lead,
                )) {
                    assertFalse("Must not say isn't answering: $text", text.contains("isn’t answering", ignoreCase = true))
                    assertFalse("Must not say offline: $text", text.contains("offline", ignoreCase = true))
                    assertFalse("Must not say can't reach: $text", text.contains("can’t reach", ignoreCase = true))
                }
            } else if (reason == OutOfReachReason.Offline) {
                assertEquals("You’re offline", toast.title)
            } else {
                assertEquals("Your computer isn’t answering", toast.title)
            }
        }
        assertEquals("Your computer doesn’t know this phone right now.", LifeError.UnknownPhone.reason)
        assertFalse(LifeError.UnknownPhone.reason.contains("keeps trying"))
    }
}
