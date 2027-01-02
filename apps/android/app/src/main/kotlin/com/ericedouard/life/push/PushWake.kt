package com.ericedouard.life.push

import com.ericedouard.life.answers.CardNotices
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.withTimeoutOrNull

/** What a push does to this phone: it says only that something came. The phone reads what it is from his computer and
 * tells him that; the fixed words stand in only when the computer did not answer in time, until a later read brings the real ones. */
class PushWake(
    private val standIns: StandIns,
    private val cards: CardNotices,
    /** Whether the push can be from the pairing held now (`PushToken.isOfPairing`). */
    private val isPaired: () -> Boolean,
    /** Reads again what he has in front; true when that is his thread, which then tells him by itself. */
    private val showInFront: suspend () -> Boolean,
    /** Reads his thread and notifies what he was not told; false when it could not. */
    private val tellNews: suspend () -> Boolean,
    private val readLater: () -> Unit,
    /** Where a read goes on once the push stops waiting for it: a token refresh under way cannot be cut. */
    private val scope: CoroutineScope,
    private val budgetMillis: Long = BUDGET_MILLIS,
    /** Reads the exact pushed thread entry (`read_life_conversation(pushId)`), including `#5207` `told_now`. */
    private val readPush: suspend (Push) -> Boolean = { false },
    /** Reads and posts an appointment notification (`read_life_calendar_appointment`, C114). */
    private val readAppointment: suspend (Push) -> Boolean = { false },
    /** Handles non-thread pushes in the foreground via [ForegroundNotificationRouter]; true suppresses the system stand-in. */
    private val onForegroundPush: suspend (Push) -> Boolean = { false },
    /** Persists host-move state as soon as a `hostMove.started` push arrives (foreground or background). */
    private val onHostMoving: () -> Unit = {},
    /** Reads and posts (or routes in-app) an incoming chat message notification (`read_chat_notification`). */
    private val readChatNotification: suspend (Push) -> Boolean = { false },
    /** Posts a generic stand-in for `chat.message` under the same `chat/<pushId>` tag on timeout or failure. */
    private val postChatStandIn: (Push) -> Unit = { standIns.post(it) },
    /** Removes active chat notifications for `chat.messages.removed` without wiping `chat-result/<pushId>` error notices. */
    private val removeChatNotifications: (Set<String>) -> Unit = {},
    private val onTimeout: (Push) -> Unit = {},
) {
    suspend fun came(push: Push) {
        // The last pairing's token may live on for a moment.
        if (!isPaired()) return
        if (push.kind == PushKind.REMOVED) {
            standIns.take { it.pushId in push.removed }
            cards.removePushed(push.removed)
            withTimeoutOrNull(budgetMillis) { showInFront() }
            return
        }
        if (push.kind == PushKind.CHAT_MESSAGES_REMOVED) {
            standIns.take { it.kind == PushKind.CHAT_MESSAGE && it.pushId in push.removed }
            removeChatNotifications(push.removed)
            return
        }
        if (push.kind == PushKind.CHAT_MESSAGE && push.pushId != null) {
            val result = scope.async(Dispatchers.IO) { readChatNotification(push) }
                .let { read -> withTimeoutOrNull(budgetMillis) { read.await() } }
            if (result == null) onTimeout(push)
            if (result == true || !isPaired()) return
            postChatStandIn(push)
            return
        }
        // The same exchange, further on.
        if (push.kind.about == PushKind.About.Answer) standIns.take { it.kind == PushKind.HEARD && it.pushId == push.pushId }
        if (push.kind == PushKind.APPOINTMENT && push.pushId != null) {
            val result = scope.async(Dispatchers.IO) { readAppointment(push) }
                .let { read -> withTimeoutOrNull(budgetMillis) { read.await() } }
            if (result == null) onTimeout(push)
            if (result == true || !isPaired()) return
            standIns.post(push)
            return
        }
        if (!push.kind.isInThread) {
            if (push.kind == PushKind.HOST_MOVING) onHostMoving()
            val handledInFront = withTimeoutOrNull(budgetMillis) { onForegroundPush(push) } == true
            if (handledInFront || !isPaired()) return
            standIns.post(push)
            return
        }
        val readResult = scope.async(Dispatchers.IO) {
            showInFront() || (push.kind.about != PushKind.About.Card && readPush(push)) || (push.kind.isRead && tellNews())
        }.let { read -> withTimeoutOrNull(budgetMillis) { read.await() } }
        if (readResult == null) onTimeout(push)
        val isTold = readResult == true
        // The read may have found that the pairing ended: nothing of it stays.
        if (isTold || !isPaired()) return
        standIns.post(push)
        if (push.kind.isRead) readLater()
    }

    private companion object {
        /** Google gives a push about 10 seconds. */
        const val BUDGET_MILLIS = 8_000L
    }
}
