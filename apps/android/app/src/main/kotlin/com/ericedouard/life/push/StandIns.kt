package com.ericedouard.life.push

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.cards.cardChannel
import com.ericedouard.life.shell.ScreenLink
import com.ericedouard.life.thread.threadChannel

/** The notifications made of a push's fixed words alone, each until its real ones come or it is over. */
interface StandIns {
    data class Shown(val kind: PushKind, val pushId: String?, val postedAt: Long)

    fun post(push: Push)

    /** Takes down those `isOne` names. True: at least one stood, so he already heard of it. */
    fun take(isOne: (Shown) -> Boolean): Boolean
}

/** `StandIns` in Android's shade. A tap opens the thread, which reads what it is. */
class SystemStandIns(private val context: Context) : StandIns {
    private val manager = context.getSystemService(NotificationManager::class.java)

    override fun post(push: Push) {
        val open = Intent(Intent.ACTION_VIEW, ScreenLink.THREAD_LINK.toUri(), context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val notification = Notification.Builder(context, channel(push))
            .setSmallIcon(R.drawable.ic_mark).setAutoCancel(true)
            // Google may bring one push twice.
            .setOnlyAlertOnce(true)
            .setContentTitle(push.kind.title).setContentText(push.kind.body)
            .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
        // Its answer may come under another ask's: "On it." never stands for good.
        if (push.kind == PushKind.HEARD) notification.setTimeoutAfter(HEARD_MILLIS)
        manager.notify("$TAG${push.kind.wire}/${push.pushId.orEmpty()}", 0, notification.build())
    }

    override fun take(isOne: (StandIns.Shown) -> Boolean): Boolean {
        val gone = manager.activeNotifications.filter { active ->
            val (wire, pushId) = active.tag?.takeIf { it.startsWith(TAG) }?.removePrefix(TAG)?.split('/') ?: return@filter false
            val kind = PushKind.entries.firstOrNull { it.wire == wire } ?: return@filter false
            isOne(StandIns.Shown(kind, pushId.ifEmpty { null }, active.postTime))
        }
        gone.forEach { manager.cancel(it.tag, it.id) }
        return gone.isNotEmpty()
    }

    private fun channel(push: Push): String = when (push.kind.about) {
        PushKind.About.Card -> cardChannel(manager, push.level ?: PushLevel.ACTIVE)
        PushKind.About.Answer, PushKind.About.Ask -> threadChannel(manager)
        PushKind.About.Other -> "news".also { manager.createNotificationChannel(NotificationChannel(it, "Other news", NotificationManager.IMPORTANCE_DEFAULT)) }
    }

    private companion object {
        const val TAG = "push/"
        const val HEARD_MILLIS = 10 * 60_000L
    }
}
