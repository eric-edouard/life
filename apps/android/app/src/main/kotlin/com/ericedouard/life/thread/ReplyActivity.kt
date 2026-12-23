package com.ericedouard.life.thread

import android.app.Activity
import android.app.KeyguardManager
import android.app.RemoteInput
import android.content.Intent
import android.os.Bundle
import com.ericedouard.life.MainActivity
import com.ericedouard.life.Store
import com.ericedouard.life.connector.AskedFrom

/** Words he typed on a notification of the thread, and what they reply to. */
data class Reply(val pairingId: String, val words: String, val context: AskedFrom)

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
        intent.getStringExtra(TAG)?.let(store.told::dismiss)
        if (savedInstanceState == null && !words.isNullOrEmpty() && pairingId != null) {
            store.reply.value = Reply(pairingId, words, AskedFrom(tab = intent.getStringExtra(TAB), title = intent.getStringExtra(TITLE)))
        }
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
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
