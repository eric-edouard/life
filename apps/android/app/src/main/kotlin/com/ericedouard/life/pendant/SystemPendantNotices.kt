package com.ericedouard.life.pendant

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.net.toUri
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.Store
import com.ericedouard.life.press.PressWording
import com.ericedouard.life.shell.ScreenLink
import java.util.concurrent.TimeUnit

/** The pendant's alerts in Android's shade, each under its own tag, and those to come in WorkManager, which outlives the
 * app and a restart. */
class SystemPendantNotices(private val context: Context) : PendantNotices {
    private val manager = context.getSystemService(NotificationManager::class.java)

    override fun post(alert: PendantAlert, body: String) {
        manager.createNotificationChannel(NotificationChannel("pendant", "Pendant", NotificationManager.IMPORTANCE_DEFAULT))
        val notification = Notification.Builder(context, "pendant")
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle(alert.title)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setContentIntent(pendantPage(context))
            .setAutoCancel(true)
            .build()
        manager.notify(tag(alert), 0, notification)
    }

    /** A receipt that he was heard pressing, never that a request was heard. Silent: he has the pendant in his hand. */
    fun pressed(isPaused: Boolean = false) {
        manager.createNotificationChannel(NotificationChannel("press", "Pendant button", NotificationManager.IMPORTANCE_LOW))
        val builder = Notification.Builder(context, "press")
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle(PressWording.PRESSED)
            .setTimeoutAfter(180_000)
            .setContentIntent(PendingIntent.getActivity(context, 0,
                Intent(Intent.ACTION_VIEW, ScreenLink.THREAD_LINK.toUri(), context, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .setAutoCancel(true)
        if (isPaused) builder.setContentText(PressWording.PAUSED_NOTIFICATION)
        manager.notify("pendant-press", 0, builder.build())
    }

    fun clearPress() = manager.cancel("pendant-press", 0)

    override fun clear(alert: PendantAlert) = manager.cancel(tag(alert), 0)

    override fun schedule(alert: PendantAlert, delayMillis: Long) {
        val work = OneTimeWorkRequestBuilder<DueAlert>()
            .setInitialDelay(delayMillis, TimeUnit.MILLISECONDS)
            .setInputData(workDataOf("alert" to alert.name))
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(tag(alert), ExistingWorkPolicy.REPLACE, work)
    }

    override fun unschedule(alert: PendantAlert) {
        WorkManager.getInstance(context).cancelUniqueWork(tag(alert))
    }

    private fun tag(alert: PendantAlert) = "pendant-${alert.name}"
}

class DueAlert(context: Context, parameters: WorkerParameters) : Worker(context, parameters) {
    override fun doWork(): Result {
        val alert = PendantAlert.entries.find { it.name == inputData.getString("alert") }
        val store = Store.of(applicationContext)
        if (alert != null) store.pendantAlerts.due(alert)
        return Result.success()
    }
}

/** A tap opens the Pendant page, whatever he left open. */
internal fun pendantPage(context: Context): PendingIntent = PendingIntent.getActivity(
    context, 0,
    Intent(Intent.ACTION_VIEW, ScreenLink.PENDANT_LINK.toUri(), context, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
    PendingIntent.FLAG_IMMUTABLE,
)
