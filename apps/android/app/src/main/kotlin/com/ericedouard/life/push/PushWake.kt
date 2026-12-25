package com.ericedouard.life.push

import com.ericedouard.life.Store
import com.ericedouard.life.cards.CardNotices
import com.ericedouard.life.cards.readAppointment
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.thread.readLifeConversation
import com.ericedouard.life.pendant.attempt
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
        // The same exchange, further on.
        if (push.kind.about == PushKind.About.Answer) standIns.take { it.kind == PushKind.HEARD && it.pushId == push.pushId }
        if (push.kind == PushKind.APPOINTMENT && push.pushId != null) {
            val shown = scope.async(Dispatchers.IO) { readAppointment(push) }
                .let { read -> withTimeoutOrNull(budgetMillis) { read.await() } } == true
            if (shown || !isPaired()) return
            standIns.post(push)
            return
        }
        val isTold = push.kind.isInThread &&
            scope.async(Dispatchers.IO) {
                showInFront() || (push.kind.about != PushKind.About.Card && readPush(push)) || (push.kind.isRead && tellNews())
            }.let { read -> withTimeoutOrNull(budgetMillis) { read.await() } } == true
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

/** Reads his thread and notifies what he was not told yet, whoever asks: a push, its later try, or the pendant's service every few minutes. */
suspend fun Store.tellNews(api: LifeAPI): Result<ThreadPage> {
    val asked = System.currentTimeMillis()
    return attempt { api.readLifeConversation() }.onSuccess { page ->
        attempt { told.notify(api.pairingId, page) }
        attempt { cardsTold.notify(api.pairingId, page) }
        val shownEntryId = liveNotifications.current?.id?.removePrefix("entry:")?.toIntOrNull()
        val liveEntry = page.entries.firstOrNull { !it.isSettled }
            ?: shownEntryId?.let { id -> page.entries.firstOrNull { it.id == id && it.isSettled } }
        if (liveEntry != null) {
            liveNotifications.onPairingChanged(api.pairingId)
            liveNotifications.publish(LiveNotificationSnapshot.fromEntry(api.pairingId, liveEntry, asked))
        }
        // What this read did not hold is over. One posted since may be about something newer.
        standIns.take { it.kind.isRead && it.postedAt < asked }
    }
}

/** Reads one pushed thread exchange (`#5207` `told_now`, `#5494` failure titles) and notifies it directly. */
suspend fun Store.tellPushedEntry(api: LifeAPI, push: Push): Boolean {
    val pushId = push.pushId ?: return false
    val page = attempt { api.readLifeConversation(pushId = pushId) }.getOrNull() ?: return false
    if (page.entries.isEmpty()) return false
    return attempt { told.notifyPush(api.pairingId, push.kind.wire, page) }.getOrDefault(false)
}

/** Reads a pushed calendar appointment (C114) and posts its rich notification with Calendar & Remove actions. */
suspend fun Store.tellPushedAppointment(api: LifeAPI, push: Push): Boolean {
    val pushId = push.pushId ?: return false
    val appointment = attempt { api.readAppointment(pushId = pushId) }.getOrNull() ?: return false
    if (pairing.load()?.pairingId != api.pairingId) return false
    standIns.postAppointment(push, appointment)
    return true
}
