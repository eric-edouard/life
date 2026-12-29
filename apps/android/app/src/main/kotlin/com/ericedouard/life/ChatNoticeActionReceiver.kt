package com.ericedouard.life

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import com.ericedouard.life.cards.runAwake
import com.ericedouard.life.messaging.ChatNoticeTap
import com.ericedouard.life.messaging.SystemChatNotices

/** Non-exported receiver for Reply, Mark as read, Mute 1h, and Unmute actions on incoming message notifications. */
class ChatNoticeActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val tap = intent.data?.let(ChatNoticeTap::of) ?: return
        val typed = RemoteInput.getResultsFromIntent(intent)
            ?.getCharSequence(SystemChatNotices.KEY_REPLY_TEXT)
            ?.toString()
        val store = Store.of(context)
        runAwake(context, store.scope) {
            store.chatNoticeActions.handle(tap, typed)
        }
    }
}
