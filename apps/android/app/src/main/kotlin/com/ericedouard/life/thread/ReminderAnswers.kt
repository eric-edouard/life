package com.ericedouard.life.thread

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.text.format.DateFormat
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.Store
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.cards.runAwake
import com.ericedouard.life.connector.Reminder
import com.ericedouard.life.connector.ReminderAnswer
import com.ericedouard.life.connector.ReminderAnswer.Word
import com.ericedouard.life.connector.answerReminder
import com.ericedouard.life.pendant.attempt
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.launch

/** Done and Later under a reminder's ring, then which one he gave. A ring that is over takes no answer. */
@Composable
internal fun ReminderAnswers(reminder: Reminder, app: App) {
    var sending by remember(reminder.id, reminder.ring) { mutableStateOf(false) }
    var hasFailed by remember(reminder.id, reminder.ring) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val clock = HisClock(ZoneId.systemDefault(), DateFormat.is24HourFormat(LocalContext.current))

    @Composable
    fun answer(words: String, word: Word) = Pill(words, primary = false, Modifier.semantics { contentDescription = "$words: ${reminder.title}" }) {
        if (sending) return@Pill
        sending = true
        hasFailed = false
        scope.launch {
            val isSaved = app.thread.answerReminder(reminder, word)
            if (isSaved) app.store.told.answered(reminder.id)
            sending = false
            hasFailed = !isSaved
        }
    }
    when (reminder.state) {
        Reminder.State.WAITING -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                answer("Done", Word.DONE)
                answer("Later", Word.LATER)
            }
            if (sending) QuietNote("Saving…")
            if (hasFailed) QuietNote("Couldn’t save it. Try again.")
        }
        Reminder.State.DONE -> QuietNote("Done")
        Reminder.State.LATER -> QuietNote(reminder.laterLine(Instant.now(), clock))
        Reminder.State.OVER, Reminder.State.UNKNOWN -> {}
    }
}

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

/** A button of a reminder's notification: Android alone calls it (not exported). The notification goes once Life holds his answer. */
class ReminderTapReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val tap = intent.data?.let(ReminderTap::of) ?: return
        val store = Store.of(context)
        val api = store.api()?.takeIf { it.pairingId == tap.pairingId } ?: return
        runAwake(context, store.scope) {
            // Android's own shade asks for the unlocked phone; an app he lets read his notifications can press their buttons without it.
            val isUnlocked = !context.getSystemService(KeyguardManager::class.java).isDeviceLocked
            if (isUnlocked && attempt { api.answerReminder(tap.answer) }.getOrDefault(false)) store.told.answered(tap.answer.id)
            else store.told.notAnswered(tap.pairingId, tap.answer.id)
        }
    }
}
