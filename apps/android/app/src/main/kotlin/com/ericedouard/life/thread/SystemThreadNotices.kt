package com.ericedouard.life.thread

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R

/** The thread's notifications in Android's shade. A tap opens the thread; none answers or sends anything. */
class SystemThreadNotices(private val context: Context) : ThreadNotices {
    private val manager = context.getSystemService(NotificationManager::class.java)

    override fun post(news: Told.News) {
        manager.createNotificationChannel(NotificationChannel("thread", "Answers and cards", NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(context, "thread")
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle("Life")
            .setContentText(news.text)
            .setStyle(Notification.BigTextStyle().bigText(news.text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        manager.notify(news.tag, 0, notification)
    }

    override fun clear(isGone: (String) -> Boolean) = manager.activeNotifications
        .filter { it.tag?.let(isGone) == true }.forEach { manager.cancel(it.tag, it.id) }
}
