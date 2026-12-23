package com.ericedouard.life.cards

import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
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
        // The answer runs with the app, never cut off here: this only asks Android to keep the app awake for it.
        val answering = store.scope.launch { store.cardTaps.answer(tap, typed) }
        store.scope.launch {
            withTimeoutOrNull(AWAKE_MILLIS) { answering.join() }
            pending.finish()
        }
    }

    private companion object {
        /** Under the minute Android gives a broadcast in the background. */
        const val AWAKE_MILLIS = 50_000L
    }
}
