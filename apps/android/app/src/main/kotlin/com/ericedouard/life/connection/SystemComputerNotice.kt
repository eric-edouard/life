package com.ericedouard.life.connection

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import com.ericedouard.life.connector.ComputerReach
import com.ericedouard.life.connector.MainScreenIntent
import com.ericedouard.life.R

/** `ComputerNotice` in Android's shade. A tap opens the app. */
class SystemComputerNotice(private val context: Context) : ComputerNotice {
    private val manager = context.getSystemService(NotificationManager::class.java)

    override fun post(change: ComputerReach.Change): Boolean {
        if (!manager.areNotificationsEnabled()) return false
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Your computer", NotificationManager.IMPORTANCE_DEFAULT))
        if (manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) return false
        val (title, words) = when (change) {
            ComputerReach.Change.Down ->
                "Your computer isn’t answering" to "Life can’t reach it right now. Everything waits safely on this phone until it’s back."
            ComputerReach.Change.Back -> "Your computer is back" to "Life can reach it again."
        }
        val open = PendingIntent.getActivity(context, 0, MainScreenIntent.open(context), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle(title)
            .setContentText(words)
            .setStyle(Notification.BigTextStyle().bigText(words))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        manager.notify(CHANNEL, 0, notification)
        return true
    }

    override fun clear() = manager.cancel(CHANNEL, 0)

    private companion object {
        /** Its channel, and its tag: it never takes the service's own notification's place. */
        const val CHANNEL = "computer"
    }
}
