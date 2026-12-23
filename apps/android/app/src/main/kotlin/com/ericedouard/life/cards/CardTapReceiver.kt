package com.ericedouard.life.cards

import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import com.ericedouard.life.Store
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** A button of a card's notification: Android alone calls it (not exported). */
class CardTapReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val tap = intent.data?.let(CardTap::of) ?: return
        val typed = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(SystemCardNotices.WORDS)?.toString()
        val store = Store.of(context)
        runAwake(context, store.scope) { store.cardTaps.answer(tap, typed) }
    }
}

/** Runs what a button of a notification does with the app, never cut off here, the phone awake for up to a minute. */
internal fun BroadcastReceiver.runAwake(context: Context, scope: CoroutineScope, act: suspend () -> Unit) {
    val pending = goAsync()
    val awake = context.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "life:tap").apply { setReferenceCounted(false) }
    awake.acquire(AWAKE_MILLIS)
    val acting = scope.launch { act() }
    acting.invokeOnCompletion { awake.release() }
    scope.launch {
        withTimeoutOrNull(BROADCAST_MILLIS) { acting.join() }
        pending.finish()
    }
}

/** Under the 10 seconds Android gives a reply typed in the shade, past which it calls the app stuck. */
private const val BROADCAST_MILLIS = 8_000L
private const val AWAKE_MILLIS = 60_000L
