package com.ericedouard.life.settings.hub

import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.parts
import com.ericedouard.life.settings.text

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
import com.ericedouard.life.push.NotificationSounds
import com.ericedouard.life.thread.PhoneRing
import com.ericedouard.life.push.ReminderChannelPolicy
import com.ericedouard.life.thread.ReminderRingerStore

internal val MESSAGE_CHANNELS = setOf(SystemChatNotices.CHANNEL_MESSAGES, SystemChatNotices.CHANNEL_MESSAGES_QUIET)

private val CARD_CHANNELS = setOf("card-${PushLevel.ACTIVE.wire}", "card-${PushLevel.TIME_SENSITIVE.wire}")

/** What may interrupt him. What only shows work under way (sync, dictation) is not among them. */
internal val INTERRUPTING_CHANNELS = MESSAGE_CHANNELS + PushLevel.entries.map { "card-${it.wire}" } +
    setOf("thread", "thread-quiet", "news", "computer", "pendant", ReminderChannelPolicy.ORDINARY_CHANNEL, ReminderChannelPolicy.ALARM_CHANNEL)

/** Where each kind of `phone.notificationSounds` plays. The quiet channels never play a chosen sound. */
private val CHANNELS_OF_KIND = mapOf(
    "message" to setOf(SystemChatNotices.CHANNEL_MESSAGES),
    "request" to CARD_CHANNELS, "draftReady" to CARD_CHANNELS,
    "answer" to setOf("thread"), "failure" to setOf("thread"),
    "calendar" to setOf("news"), "exactAlert" to setOf("news"), "voiceWaiting" to setOf("news"),
    "reminder" to setOf(ReminderChannelPolicy.ORDINARY_CHANNEL),
)

/** Those of `channels` he turned off in Android's settings, with the sounds' own (`messages~snd_…`) that still play: chosen
 * for a kind, a person, a chat, a messaging app or a reminder ahead. Android keeps the channel of a sound he left, which
 * says nothing any more, and a sound one card or answer brought is not a choice that stands. */
internal fun blockedChannels(
    manager: NotificationManager, channels: Set<String>, view: SettingsView, sounds: NotificationSounds, reminders: List<PhoneRing>,
): List<NotificationChannel> {
    val kinds = view.setting(SettingsMap.NOTIFICATION_SOUNDS)?.value?.parts.orEmpty()
        .flatMap { (kind, sound) -> CHANNELS_OF_KIND[kind].orEmpty().map { it to sound.text } }
    val messages = view.ownSounds?.let { own -> own.people.map { it.sound } + own.chats.map { it.sound } + own.sources.values }.orEmpty()
        .map { SystemChatNotices.CHANNEL_MESSAGES to it }
    // An alarm keeps the alarm's own sound.
    val rings = reminders.filter { it.alarm != true }.map { ReminderChannelPolicy.ORDINARY_CHANNEL to it.sound }
    val playing = (kinds + messages + rings).filter { it.first in channels }.mapNotNull { (ordinary, sound) -> sounds.ownChannel(ordinary, sound) }
    val inUse = channels + playing
    return manager.notificationChannels.filter { it.importance == NotificationManager.IMPORTANCE_NONE && it.id in inUse }
}

/** One row for each of `blockedChannels`, which a tap opens in Android's settings. Shown only while the app's
 * notifications are on. */
@Composable
internal fun BlockedChannelRows(channels: Set<String>, view: SettingsView, sounds: NotificationSounds, ringer: ReminderRingerStore) {
    val context = LocalContext.current
    val manager = remember(context) { context.getSystemService(NotificationManager::class.java) }
    fun blocked() = blockedChannels(manager, channels, view, sounds, ringer.plan)
    var off by remember(channels, view) { mutableStateOf(blocked()) }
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
