package com.ericedouard.life.settings

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Intent
import android.provider.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.messaging.SystemChatNotices
import com.ericedouard.life.thread.ReminderChannelPolicy

internal val MESSAGE_CHANNELS = setOf(SystemChatNotices.CHANNEL_MESSAGES, SystemChatNotices.CHANNEL_MESSAGES_QUIET)

/** What may interrupt him. What only shows work under way (sync, dictation) is not among them. */
internal val INTERRUPTING_CHANNELS = MESSAGE_CHANNELS + PushLevel.entries.map { "card-${it.wire}" } +
    setOf("thread", "thread-quiet", "news", "computer", "pendant", ReminderChannelPolicy.ORDINARY_CHANNEL, ReminderChannelPolicy.ALARM_CHANNEL)

/** One row for each of `channels` he turned off in Android's settings, which a tap opens at that one. A sound's own
 * channel (`messages~snd_…`) counts with its ordinary one. Shown only while the app's notifications are on. */
@Composable
internal fun BlockedChannelRows(channels: Set<String>) {
    val context = LocalContext.current
    val manager = remember(context) { context.getSystemService(NotificationManager::class.java) }
    fun blocked(): List<NotificationChannel> = manager.notificationChannels
        .filter { it.importance == NotificationManager.IMPORTANCE_NONE && it.id.substringBefore('~') in channels }
    var off by remember(channels) { mutableStateOf(blocked()) }
    WhileInFront { off = blocked() }
    for (channel in off) {
        SettingsRow(channel.name.toString(), "Notifications off in Android settings", isFlagged = true) {
            context.startActivity(
                Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                    .putExtra(Settings.EXTRA_CHANNEL_ID, channel.id),
            )
        }
    }
}
