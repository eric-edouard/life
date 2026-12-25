package com.ericedouard.life.thread

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import com.ericedouard.life.Store
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.cards.runAwake
import com.ericedouard.life.connector.Reminder
import com.ericedouard.life.connector.ReminderAnswer
import com.ericedouard.life.connector.ReminderAnswer.Word
import com.ericedouard.life.connector.answerReminder
import java.time.Instant

/** Under his Later: when it comes back, with its day. */
internal fun Reminder.laterLine(now: Instant, clock: HisClock): String =
    again?.let { "Later, ${clock.back(it, now).removePrefix("Back ")}" } ?: "Later"

/** Done or Later tapped on a reminder's notification: under which pairing, and the ring it showed. */
data class ReminderTap(val pairingId: String, val answer: ReminderAnswer) {
    /** All of it in its intent's address: two taps never share one. */
    val uri: Uri
        get() = Uri.Builder().scheme(SCHEME).authority("tap").appendPath(pairingId).appendPath(answer.id)
            .appendPath("${answer.revision}").appendPath("${answer.ring}").appendPath(answer.answer.name).build()

    companion object {
        private const val SCHEME = "life-reminder"

        fun of(uri: Uri): ReminderTap? {
            val (pairingId, id, revision, ring, word) = uri.pathSegments.takeIf { uri.scheme == SCHEME && it.size == 5 } ?: return null
            return ReminderTap(pairingId, ReminderAnswer(Word.valueOf(word), id, revision.toInt(), ring.toInt()))
        }
    }
}

/** A button of a reminder's notification: Android alone calls it (not exported). */
class ReminderTapReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val tap = intent.data?.let(ReminderTap::of) ?: return
        val store = Store.of(context)
        val api = store.api()?.takeIf { it.pairingId == tap.pairingId } ?: return
        runAwake(context, store.scope) {
            store.told.answer(tap, isLocked = { context.getSystemService(KeyguardManager::class.java).isDeviceLocked }) { api.answerReminder(it) }
        }
    }
}
