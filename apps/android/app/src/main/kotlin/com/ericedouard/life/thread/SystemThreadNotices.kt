package com.ericedouard.life.thread

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.shell.ScreenLink

/** The thread's notifications in Android's shade. A tap opens the thread; none answers or sends anything. */
class SystemThreadNotices(private val context: Context) : ThreadNotices {
    private val manager = context.getSystemService(NotificationManager::class.java)

    override fun post(news: Told.News) {
        manager.createNotificationChannel(NotificationChannel("thread", "Answers", NotificationManager.IMPORTANCE_DEFAULT))
        // The thread's own link: it closes what he left open over it. Whatever stands over the app goes too (the scanner).
        val thread = Intent(Intent.ACTION_VIEW, ScreenLink.THREAD_LINK.toUri(), context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val open = PendingIntent.getActivity(context, 0, thread, PendingIntent.FLAG_IMMUTABLE)
        val words = AnswerPart.plainText(AnswerPart.of(news.text)).ifEmpty { "Life answered." }
        val notification = Notification.Builder(context, "thread")
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle("Life")
            .setContentText(words)
            .setStyle(Notification.BigTextStyle().bigText(words))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        manager.notify(news.tag, 0, notification)
    }

    override fun clear() = manager.activeNotifications
        .filter { it.tag?.startsWith(Told.TAG) == true }.forEach { manager.cancel(it.tag, it.id) }
}
