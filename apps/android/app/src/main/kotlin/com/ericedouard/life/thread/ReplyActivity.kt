package com.ericedouard.life.thread

import com.ericedouard.life.connector.AskedFrom

import android.app.Activity
import android.app.KeyguardManager
import android.app.RemoteInput
import android.content.Intent
import android.content.SharedPreferences
import android.os.Bundle
import androidx.core.content.edit
import com.ericedouard.life.connector.MainScreenIntent
import com.ericedouard.life.Store
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Words he typed on a notification of the thread, what they reply to, and a written idempotency key (`AskKey.written`). */
@Serializable
data class Reply(
    val pairingId: String,
    val words: String,
    val context: AskedFrom,
    val key: String = AskKey.written(),
)

/** Keeps a notification reply's idempotency key on disk until the app consumes or drops it (never a duplicate send). */
class ReplyStore(private val prefs: SharedPreferences) {
    @Synchronized
    fun record(pairingId: String, words: String, context: AskedFrom): Reply {
        val existing = load()
        if (existing != null && existing.pairingId == pairingId && existing.words == words && existing.context == context) {
            return existing
        }
        val reply = Reply(pairingId, words, context, key = AskKey.written())
        prefs.edit(commit = true) { putString(KEY, Json.encodeToString(reply)) }
        return reply
    }

    @Synchronized
    fun load(): Reply? = prefs.getString(KEY, null)?.let { runCatching { Json.decodeFromString<Reply>(it) }.getOrNull() }

    @Synchronized
    fun clear() {
        prefs.edit(commit = true) { remove(KEY) }
    }

    internal companion object {
        internal const val KEY = "pendingNotificationReply"
    }
}

/** Takes them from the notification and opens the app, which sends them. Not exported, and apart from `MainActivity`,
 * which any app may open: no other app can put words in his mouth. */
class ReplyActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Android's own shade unlocks the phone first; an app he lets read his notifications can call this without it. It says nothing in his name.
        if (getSystemService(KeyguardManager::class.java).isDeviceLocked) return finish()
        val words = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(WORDS)?.toString()?.trim()
        val pairingId = intent.getStringExtra(PAIRING)
        val store = Store.of(this)
        // Drop replies from an old pairing silently before doing anything.
        if (pairingId == null || store.pairing.load()?.pairingId != pairingId) return finish()
        val tag = intent.getStringExtra(TAG)
        tag?.let(store.told::dismiss)
        if (savedInstanceState == null && !words.isNullOrEmpty()) {
            val context = AskedFrom(tab = intent.getStringExtra(TAB), title = intent.getStringExtra(TITLE))
            store.reply.value = store.replyStore.record(pairingId, words, context)
        }
        startActivity(MainScreenIntent.open(this).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
    }

    companion object {
        const val WORDS = "words"
        const val PAIRING = "pairing"
        const val TAG = "tag"
        const val TAB = "tab"
        const val TITLE = "title"
    }
}
