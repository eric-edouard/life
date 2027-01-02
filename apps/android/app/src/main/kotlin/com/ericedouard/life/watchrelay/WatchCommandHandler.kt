package com.ericedouard.life.watchrelay

import com.ericedouard.life.watch.WatchCommand
import com.ericedouard.life.watch.WatchCommandReply
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.CardNotification
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.notificationOutcome
import com.ericedouard.life.pendant.CopyFailure
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.connector.attempt
import com.ericedouard.life.thread.ThreadPage
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Collections
import java.util.concurrent.atomic.AtomicBoolean

/** Minimal seam over `PendantStore` so `WatchCommandHandler` runs cleanly in pure JVM tests. */
interface WatchPendantControl {
    val hasPendant: Boolean
    val kind: PendantKind
    val isSyncOn: Boolean

    /** Nearby devices is granted. */
    val isAllowed: Boolean
    val status: StateFlow<PendantStatus>
    fun askRecording(toRecord: Boolean)
}

/**
 * Phone-side executor for live watch commands (`WatchWire.COMMAND_PATH`, C145 & C148).
 *
 * Security & honesty invariants:
 * - Never queues commands: if the computer or pendant cannot confirm now, returns `ok = false` with why.
 * - Re-verifies active pairing, non-sensitive card check, untruncated draft check, and `cardVersion` against
 *   a live server read before routing through `Answers` (Life's single answer door).
 * - Sensitive cards (sign-in, admin, verifiesOwner, unlocksHost) are unconditionally refused even on forged commands.
 */
class WatchCommandHandler(
    private val pairing: () -> String?,
    private val pendant: WatchPendantControl,
    private val answers: Answers,
    private val readConversation: suspend () -> ThreadPage,
    private val clock: () -> HisClock,
    private val onCardSettled: () -> Unit = {},
    private val mainDispatcher: CoroutineDispatcher = Dispatchers.Main.immediate,
    private val recordingTimeoutMillis: Long = RECORDING_TIMEOUT_MILLIS,
) {
    private val recordingBusy = AtomicBoolean(false)
    private val busyCards = Collections.synchronizedSet(mutableSetOf<String>())

    suspend fun handle(command: WatchCommand): WatchCommandReply = when (command) {
        is WatchCommand.SetRecording -> handleRecording(command)
        is WatchCommand.AnswerCard -> handleCard(command)
    }

    private suspend fun handleRecording(command: WatchCommand.SetRecording): WatchCommandReply {
        if (pairing() == null) {
            return WatchCommandReply(command.id, ok = false, outcome = "Not paired", detail = "Open Life on your phone.")
        }
        if (!pendant.hasPendant) {
            return WatchCommandReply(command.id, ok = false, outcome = "No pendant", detail = "No pendant is paired with your phone.")
        }
        if (pendant.kind != PendantKind.Limitless) {
            return WatchCommandReply(
                command.id,
                ok = false,
                outcome = "No Limitless",
                detail = "Only Limitless pendants can pause or resume from the watch.",
            )
        }
        if (!pendant.isSyncOn) {
            return WatchCommandReply(command.id, ok = false, outcome = "Sync off", detail = "Turn pendant sync on in Life.")
        }
        if (!pendant.isAllowed) {
            return WatchCommandReply(command.id, ok = false, outcome = "Not allowed", detail = "Allow Nearby devices for Life on your phone.")
        }
        val current = pendant.status.value
        if (current.link == PendantLink.BluetoothOff) {
            return WatchCommandReply(command.id, ok = false, outcome = "Bluetooth off", detail = "Turn on Bluetooth on your phone.")
        }
        if (!current.link.isUp && current.failure == CopyFailure.NotBonded) {
            return WatchCommandReply(command.id, ok = false, outcome = "Pair again", detail = "Open Pendant in Life on your phone.")
        }
        if (!current.link.isUp) {
            return WatchCommandReply(
                command.id,
                ok = false,
                outcome = "Not connected",
                detail = "Pendant is not connected to your phone.",
            )
        }
        val target = if (command.toRecord) RecordingState.Recording else RecordingState.Paused
        if (current.recording == target) {
            return WatchCommandReply(
                command.id,
                ok = true,
                outcome = if (command.toRecord) "Recording" else "Paused",
                detail = if (command.toRecord) "Already recording." else "Already paused.",
            )
        }
        if (current.recording is RecordingState.Asked || !recordingBusy.compareAndSet(false, true)) {
            return WatchCommandReply(
                command.id,
                ok = false,
                outcome = "Busy",
                detail = "Wait for the current pendant change to finish.",
            )
        }
        return try {
            var leftOldFailure = current.recording !is RecordingState.Failed
            pendant.askRecording(command.toRecord)
            val settled = withTimeoutOrNull(recordingTimeoutMillis) {
                pendant.status.first { status ->
                    if (status.recording !is RecordingState.Failed) leftOldFailure = true
                    status.recording == target ||
                        !status.link.isUp ||
                        (leftOldFailure && status.recording is RecordingState.Failed)
                }
            }
            when {
                settled == null -> WatchCommandReply(
                    command.id,
                    ok = false,
                    outcome = "No answer",
                    detail = "Pendant did not confirm in time.",
                )
                settled.recording == target -> WatchCommandReply(
                    command.id,
                    ok = true,
                    outcome = if (command.toRecord) "Recording" else "Paused",
                    detail = if (command.toRecord) "Recording resumed." else "Recording paused.",
                )
                !settled.link.isUp -> WatchCommandReply(
                    command.id,
                    ok = false,
                    outcome = "Disconnected",
                    detail = "Pendant disconnected before confirming.",
                )
                else -> WatchCommandReply(
                    command.id,
                    ok = false,
                    outcome = "Not confirmed",
                    detail = if (command.toRecord) "Pendant did not resume." else "Pendant did not pause.",
                )
            }
        } finally {
            recordingBusy.set(false)
        }
    }

    private suspend fun handleCard(command: WatchCommand.AnswerCard): WatchCommandReply {
        val activePairing = pairing()
            ?: return WatchCommandReply(command.id, ok = false, outcome = "Not paired", detail = "Open Life on your phone.")
        val isSend = command.action == WatchCommand.CardAction.Send
        val notDone = if (isSend) "Not sent" else "Not done"
        if (!busyCards.add(command.ref)) {
            return WatchCommandReply(command.id, ok = false, outcome = "Busy", detail = "Already answering this card.")
        }
        return try {
            val page = attempt { readConversation() }.getOrElse {
                return WatchCommandReply(
                    command.id,
                    ok = false,
                    outcome = notDone,
                    detail = "Your computer isn't answering. Open Life on your phone.",
                )
            }
            if (pairing() != activePairing) {
                return WatchCommandReply(command.id, ok = false, outcome = "Not paired", detail = "Pairing changed.")
            }
            val card = page.card(command.ref)?.takeIf { it.isAnswerable }?.card
                ?: return WatchCommandReply(command.id, ok = false, outcome = "Gone", detail = "This card is no longer waiting.")

            // Hard wall: sensitive cards NEVER execute from the watch, even if a client forges a command.
            if (WatchSnapshotBuilder.isSensitiveCard(card)) {
                return WatchCommandReply(command.id, ok = false, outcome = "Open phone", detail = "Confirm this on your phone.")
            }
            if (command.action != WatchCommand.CardAction.Later &&
                (command.cardVersion.isBlank() || card.cardVersion != command.cardVersion)
            ) {
                return WatchCommandReply(command.id, ok = false, outcome = "Changed", detail = "It changed. Open Life on your phone.")
            }
            if (isSend && !WatchSnapshotBuilder.canSendOnWatch(card)) {
                return WatchCommandReply(command.id, ok = false, outcome = "Open phone", detail = "Open Life on your phone to send this.")
            }

            val actionId = when (command.action) {
                WatchCommand.CardAction.Send -> CardNotification.SEND
                WatchCommand.CardAction.Reply -> CardNotification.REPLY
                WatchCommand.CardAction.Later -> CardNotification.LATER
            }
            val request = CardNotification.answer(actionId, command.replyText, card)
                ?: return WatchCommandReply(command.id, ok = false, outcome = "Open phone", detail = "Open Life on your phone to answer this.")

            val (state, settledOk) = withContext(mainDispatcher) {
                if (pairing() != activePairing) return@withContext null to false
                answers.reached()
                if (answers.isOutOfReach.value) return@withContext null to false
                // Always `queueIfOutOfReach = false`: watch taps are NEVER queued.
                val job = if (request == AnswerRequest.later(card.ref)) {
                    answers.tell(request, queueIfOutOfReach = false)
                } else {
                    answers.answer(request, card, WATCH_DRAWN, queueIfOutOfReach = false)
                }
                job?.join()
                val finalState = answers.states.value[card.ref]?.takeIf { job != null && answers.answerGiven(card.ref) == request }
                finalState to (finalState?.isConfirmed(isSend) == true)
            }

            if (state == null) {
                return WatchCommandReply(
                    command.id,
                    ok = false,
                    outcome = "Not sure",
                    detail = "Open Life on your phone to check ${card.title}.",
                )
            }
            val said = state.notificationOutcome(card, request, clock())
            if (settledOk) onCardSettled()
            WatchCommandReply(
                id = command.id,
                ok = settledOk,
                outcome = said.word,
                detail = said.line,
            )
        } finally {
            busyCards -= command.ref
        }
    }

    companion object {
        const val RECORDING_TIMEOUT_MILLIS = 10_000L

        /** Exact draft fields rendered on the watch (`WatchCardDetailScreen`): recipient, channel, and plain bubbles. */
        val WATCH_DRAWN = setOf("to", "channel", "text", "bubbles")
    }
}
