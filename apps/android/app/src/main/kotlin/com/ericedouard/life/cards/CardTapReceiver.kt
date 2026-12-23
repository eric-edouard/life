package com.ericedouard.life.cards

import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import com.ericedouard.life.Store
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** A button of a card's notification: Android alone calls it (not exported). */
class CardTapReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val tap = intent.data?.let(CardTap::of) ?: return
        val typed = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(SystemCardNotices.WORDS)?.toString()
        val store = Store.of(context)
        val pending = goAsync()
        val awake = context.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "life:card").apply { setReferenceCounted(false) }
        awake.acquire(AWAKE_MILLIS)
        // The answer runs with the app, never cut off here.
        val answering = store.scope.launch { store.cardTaps.answer(tap, typed) }
        answering.invokeOnCompletion { awake.release() }
        store.scope.launch {
            withTimeoutOrNull(BROADCAST_MILLIS) { answering.join() }
            pending.finish()
        }
    }

    private companion object {
        /** Under the 10 seconds Android gives a reply typed in the shade, past which it calls the app stuck. */
        const val BROADCAST_MILLIS = 8_000L
        const val AWAKE_MILLIS = 60_000L
    }
}
