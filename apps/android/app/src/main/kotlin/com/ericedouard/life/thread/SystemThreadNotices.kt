package com.ericedouard.life.thread

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.ReminderAnswer
import com.ericedouard.life.push.NotificationWordingStore
import com.ericedouard.life.push.PushKind
import com.ericedouard.life.push.StandIns
import com.ericedouard.life.shell.ScreenLink
import java.time.Instant

/** The thread's notifications in Android's shade. A tap opens the thread. Reply opens it with his words sent; a reminder
 * takes Done and Later where it stands; a running ask offers Stop. All require the unlocked phone (3 buttons at most). */
class SystemThreadNotices(
    private val context: Context,
    private val standIns: StandIns,
    private val wording: NotificationWordingStore? = null,
    private val pairing: () -> LifeCredentials?,
) : ThreadNotices {
    private val manager = context.getSystemService(NotificationManager::class.java)

    override fun post(news: Told.News, alerts: Boolean) {
        val credentials = pairing() ?: return
        val pairingId = credentials.pairingId
        val reminder = news.reminder
        val baseWords = if (reminder == null) AnswerPart.plainText(AnswerPart.of(news.text)).ifEmpty { "Life answered." } else news.text
        val template = if (reminder == null) {
            wording?.read(news.kind, credentials.endpoint.origin, credentials.endpoint.clientId)
        } else null
        val title = template?.titleOf(news.title) ?: news.title
        val words = template?.bodyOf(baseWords) ?: baseWords
        val notification = builder(isReminder = reminder != null)
            .setContentTitle(title)
            .setContentText(words)
            .setStyle(Notification.BigTextStyle().bigText(words))
        // Its push was heard already, in fixed words.
        val isHeard = standIns.take { it.kind.about == PushKind.About.Answer || (news.kind == PushKind.HEARD.wire && it.kind == PushKind.HEARD) }
        // The one way to post on a channel without its sound.
        if (!alerts || isHeard) notification.setGroup(news.tag).setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
        val actions = mutableListOf<Notification.Action>()
        if (reminder != null) {
            notification.setCategory(Notification.CATEGORY_REMINDER)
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

    private fun builder(isReminder: Boolean): Notification.Builder {
        // A reminder comes at its time: it shows over what he does.
        val channel = if (isReminder) "reminders".also { manager.createNotificationChannel(NotificationChannel(it, "Reminders", NotificationManager.IMPORTANCE_HIGH)) }
        else threadChannel(manager)
        // The thread's own link: it closes what he left open over it. Whatever stands over the app goes too (the scanner).
        val thread = Intent(Intent.ACTION_VIEW, ScreenLink.THREAD_LINK.toUri(), context, MainActivity::class.java)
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

internal fun threadChannel(manager: NotificationManager): String =
    "thread".also { manager.createNotificationChannel(NotificationChannel(it, "Answers", NotificationManager.IMPORTANCE_DEFAULT)) }
