package com.ericedouard.life.thread

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.push.NotificationSounds
import com.ericedouard.life.push.NotificationWordingStore
import com.ericedouard.life.push.PushKind
import com.ericedouard.life.push.StandIns
import com.ericedouard.life.shell.ScreenLink
import java.time.Instant

/** Channel and full-screen routing for reminder notifications (T3b): pure so JVM tests verify every branch. */
internal object ReminderChannelPolicy {
    const val ORDINARY_CHANNEL = "reminders"
    const val ALARM_CHANNEL = "reminder-alarms"
    const val CATEGORY_ALARM = "alarm"
    const val CATEGORY_REMINDER = "reminder"

    data class Route(val channel: String, val category: String, val useFullScreenIntent: Boolean)

    fun route(isAlarm: Boolean, canUseFullScreenIntent: Boolean): Route =
        if (isAlarm) {
            Route(ALARM_CHANNEL, CATEGORY_ALARM, useFullScreenIntent = canUseFullScreenIntent)
        } else {
            Route(ORDINARY_CHANNEL, CATEGORY_REMINDER, useFullScreenIntent = false)
        }
}

/** Whether an alarm may fill the locked screen: always before Android 14, then his own switch in Android's settings. */
internal fun NotificationManager.mayFillScreen(): Boolean = Build.VERSION.SDK_INT < 34 || canUseFullScreenIntent()

/** The thread's notifications in Android's shade. A tap opens the thread. Reply opens it with his words sent; a reminder
 * takes Done and Later where it stands; a running ask offers Stop. Real alarms use `ALARM_CHANNEL` (`USAGE_ALARM`) and
 * optional full-screen intent. All actions require the unlocked phone (3 buttons at most). */
class SystemThreadNotices(
    private val context: Context,
    private val standIns: StandIns,
    private val wording: NotificationWordingStore? = null,
    private val sounds: NotificationSounds? = null,
    private val pairing: () -> LifeCredentials?,
) : ThreadNotices {
    private val manager = context.getSystemService(NotificationManager::class.java)

    override fun post(news: Told.News, alerts: Boolean) {
        val credentials = pairing() ?: return
        val pairingId = credentials.pairingId
        val reminder = news.reminder
        val policy = reminder?.let { ReminderChannelPolicy.route(news.isAlarm, manager.mayFillScreen()) }
        val baseWords = if (reminder == null) AnswerPart.plainText(AnswerPart.of(news.text)).ifEmpty { "Life answered." } else news.text
        val template = if (reminder == null) {
            wording?.read(news.kind, credentials.endpoint.origin, credentials.endpoint.clientId)
        } else null
        val title = template?.titleOf(news.title) ?: news.title
        val words = template?.bodyOf(baseWords) ?: baseWords
        val notification = builder(
            isReminder = reminder != null,
            isAlarm = news.isAlarm,
            sound = if (alerts) sounds?.soundOf(if (reminder == null) news.sound else reminder.sound, if (reminder == null) news.kind else NotificationSounds.REMINDER) else null,
            openLink = if (news.startsLiveVoice && news.entryId != null) "life://open?screen=entry/${news.entryId}" else ScreenLink.THREAD_LINK,
        )
            .setContentTitle(title)
            .setContentText(words)
            .setStyle(Notification.BigTextStyle().bigText(words))
        // Its push was heard already, in fixed words.
        val isHeard = standIns.take { it.kind.about == PushKind.About.Answer || (news.kind == PushKind.HEARD.wire && it.kind == PushKind.HEARD) }
        // The one way to post on a channel without its sound.
        if (!alerts || isHeard) notification.setGroup(news.tag).setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
        val actions = mutableListOf<Notification.Action>()
        if (reminder != null && policy != null) {
            notification.setCategory(policy.category)
            if (policy.useFullScreenIntent && !news.isHiddenRedacted) {
                val open = Intent(Intent.ACTION_VIEW, ScreenLink.THREAD_LINK.toUri(), context, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                notification.setFullScreenIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE), true)
            }
            // It stops mattering then, seen or not.
            reminder.until?.let { notification.setTimeoutAfter(maxOf(1, it.toEpochMilli() - Instant.now().toEpochMilli())) }
            if (!news.isHiddenRedacted) {
                actions += answer("Done", ReminderTap(pairingId, ReminderAnswer(ReminderAnswer.Word.DONE, reminder)))
                actions += answer("Later", ReminderTap(pairingId, ReminderAnswer(ReminderAnswer.Word.LATER, reminder)))
            }
        } else if (news.kind == PushKind.HEARD.wire && !news.askKey.isNullOrBlank()) {
            actions += stop(news, pairingId)
        }
        if (!news.isHiddenRedacted) actions += reply(news, pairingId)
        actions.take(MOST_ACTIONS).forEach(notification::addAction)
        manager.notify(news.tag, 0, notification.build())
    }

    override fun notAnswered(tag: String) {
        val title = manager.activeNotifications.firstOrNull { it.tag == tag }?.notification?.extras?.getCharSequence(Notification.EXTRA_TITLE)
        manager.notify(
            tag, 0,
            builder(isReminder = true).setContentTitle(title ?: "Reminder").setContentText("Couldn’t save your answer. Open Life to answer it.")
                .setOnlyAlertOnce(true).build(),
        )
    }

    override fun actionFailed(tag: String, why: String) {
        val title = manager.activeNotifications.firstOrNull { it.tag == tag }?.notification?.extras?.getCharSequence(Notification.EXTRA_TITLE)
        manager.notify(
            tag, 0,
            builder(isReminder = false).setContentTitle(title ?: "Life").setContentText(why)
                .setStyle(Notification.BigTextStyle().bigText(why)).setOnlyAlertOnce(true).build(),
        )
    }

    override fun remove(tag: String) = manager.cancel(tag, 0)
    override fun clearAnswers() {
        standIns.take { it.kind.isInThread }
        clear { it.startsWith(Told.TAG) }
    }

    override fun clear() {
        standIns.clear()
        clear { it.startsWith(Told.TAG) || it.startsWith(Told.RING) }
    }

    private fun clear(isOne: (String) -> Boolean) = manager.activeNotifications.filter { it.tag?.let(isOne) == true }.forEach { manager.cancel(it.tag, it.id) }

    private fun builder(isReminder: Boolean, isAlarm: Boolean = false, sound: String? = null, openLink: String = ScreenLink.THREAD_LINK): Notification.Builder {
        val ordinary = when {
            isReminder && isAlarm -> ReminderChannelPolicy.ALARM_CHANNEL.also { id ->
                val alarmChannel = NotificationChannel(id, "Alarms", NotificationManager.IMPORTANCE_HIGH).apply {
                    setBypassDnd(true)
                    setSound(
                        android.provider.Settings.System.DEFAULT_ALARM_ALERT_URI,
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ALARM)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build(),
                    )
                }
                manager.createNotificationChannel(alarmChannel)
            }
            isReminder -> ReminderChannelPolicy.ORDINARY_CHANNEL.also {
                manager.createNotificationChannel(NotificationChannel(it, "Reminders", NotificationManager.IMPORTANCE_HIGH))
            }
            else -> threadChannel(manager)
        }
        // An alarm keeps the alarm's own sound.
        val channel = if (isAlarm) ordinary else sounds?.channel(ordinary, sound) ?: ordinary
        // The thread's own link: it closes what he left open over it. Whatever stands over the app goes too (the scanner).
        val thread = Intent(Intent.ACTION_VIEW, openLink.toUri(), context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return Notification.Builder(context, channel).setSmallIcon(R.drawable.ic_mark).setAutoCancel(true).setLocalOnly(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(Notification.Builder(context, channel).setSmallIcon(R.drawable.ic_mark).setContentTitle("Life").build())
            .setContentIntent(PendingIntent.getActivity(context, 0, thread, PendingIntent.FLAG_IMMUTABLE))
    }

    private fun answer(words: String, tap: ReminderTap): Notification.Action {
        val intent = Intent(context, ReminderTapReceiver::class.java).setData(tap.uri)
        return Notification.Action.Builder(null, words, PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE))
            .setAuthenticationRequired(true).build()
    }

    private fun stop(news: Told.News, pairingId: String): Notification.Action {
        val tap = ThreadActionTap(pairingId, ThreadActionTap.Kind.STOP, news.askKey.orEmpty(), news.tag)
        val intent = Intent(context, ThreadActionReceiver::class.java).setData(tap.uri)
        return Notification.Action.Builder(null, "Stop", PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE))
            .setAuthenticationRequired(true).build()
    }

    private fun reply(news: Told.News, pairingId: String): Notification.Action {
        // Its address keeps one notification's apart from another's.
        val intent = Intent(context, ReplyActivity::class.java).setData(Uri.fromParts("life-reply", "$pairingId/${news.tag}", null))
            .putExtra(ReplyActivity.PAIRING, pairingId).putExtra(ReplyActivity.TAG, news.tag)
            .putExtra(ReplyActivity.TAB, news.context.tab).putExtra(ReplyActivity.TITLE, news.context.title)
        // Android writes his words into the intent, so it alone may change.
        val sent = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return Notification.Action.Builder(null, "Reply", sent).setAuthenticationRequired(true)
            // Words Android would suggest are not his.
            .setAllowGeneratedReplies(false)
            .addRemoteInput(RemoteInput.Builder(ReplyActivity.WORDS).setLabel("Reply to Life").build()).build()
    }

    private companion object {
        const val MOST_ACTIONS = 3
    }
}

internal fun threadChannel(manager: NotificationManager, isQuiet: Boolean = false): String {
    val (id, name, importance) = if (isQuiet) {
        Triple("thread-quiet", "Answers, quietly", NotificationManager.IMPORTANCE_LOW)
    } else {
        Triple("thread", "Answers", NotificationManager.IMPORTANCE_DEFAULT)
    }
    return id.also { manager.createNotificationChannel(NotificationChannel(it, name, importance)) }
}
