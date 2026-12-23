package com.ericedouard.life.push

import com.ericedouard.life.Store
import com.ericedouard.life.cards.CardNotices
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.connector.readLifeConversation
import com.ericedouard.life.pendant.attempt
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
    private val budgetMillis: Long = BUDGET_MILLIS,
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
        val isTold = push.kind.isInThread &&
            withTimeoutOrNull(budgetMillis) { showInFront() || push.kind.isRead && tellNews() } == true
        if (isTold) return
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
        // What this read did not hold is over. One posted since may be about something newer.
        standIns.take { it.kind.isRead && it.postedAt < asked }
    }
}
