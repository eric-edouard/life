package com.ericedouard.life.dictation

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R

/** What the notification of a dictation for Life's chat says; null: there is none. */
internal sealed interface DictationOutside {
    data class Recording(val sinceMs: Long) : DictationOutside
    /** Stopped: its words are being written. */
    data object Writing : DictationOutside

    companion object {
        fun of(phase: Dictation.Phase, target: String?, sinceMs: Long): DictationOutside? = when {
            target != "thread" -> null
            phase == Dictation.Phase.Listening -> Recording(sinceMs)
            phase == Dictation.Phase.Writing -> Writing
            else -> null
        }
    }
}

/**
 * Foreground service of type `microphone`, started while Life is in front, so a dictation for Life's chat goes on when
 * he leaves the app or the phone locks. Its notification has Stop; it goes once the words are written.
 */
class DictationService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            onStopRequested?.invoke() ?: stopSelf()
            return START_NOT_STICKY
        }
        val sinceMs = intent?.getLongExtra(SINCE, 0L)?.takeIf { it > 0 }
        // Android refuses it once he has left: the recording then goes on only as long as Android lets it.
        runCatching {
            startForeground(
                NOTIFICATION_ID, notification(this, sinceMs), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
            )
        }.onFailure { stopSelf() }
        return START_NOT_STICKY
    }

    companion object {
        private const val CHANNEL_ID = "dictation"
        /** Matches `ScreenLink.THREAD_LINK` without coupling `dictation` back to `shell`. */
        private const val THREAD_LINK = "life://open?screen=thread"
        private const val NOTIFICATION_ID = 42_101
        private const val SINCE = "since"
        private const val ACTION_STOP = "com.ericedouard.life.dictation.STOP"

        /** Registered by App: Stop on the notification ends the recording and keeps its words. */
        @Volatile internal var onStopRequested: (() -> Unit)? = null

        internal fun show(context: Context, now: DictationOutside?, isAppInFront: Boolean) {
            when (now) {
                is DictationOutside.Recording -> if (isAppInFront) {
                    runCatching {
                        context.startService(Intent(context, DictationService::class.java).putExtra(SINCE, now.sinceMs))
                    }
                }
                DictationOutside.Writing -> {
                    val manager = context.getSystemService(NotificationManager::class.java)
                    if (manager.activeNotifications.any { it.id == NOTIFICATION_ID }) {
                        manager.notify(NOTIFICATION_ID, notification(context, null))
                    }
                }
                null -> context.stopService(Intent(context, DictationService::class.java))
            }
        }

        /** `sinceMs`: when the recording began; null once it stopped and its words are being written. */
        private fun notification(context: Context, sinceMs: Long?): Notification {
            val manager = context.getSystemService(NotificationManager::class.java)
            // A low channel's notifications fold under "Silent", Stop hidden: this one only makes no sound.
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "Dictation", NotificationManager.IMPORTANCE_DEFAULT).apply {
                    setSound(null, null)
                    enableVibration(false)
                    setShowBadge(false)
                },
            )
            val open = Intent(Intent.ACTION_VIEW, THREAD_LINK.toUri(), context, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            val builder = Notification.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_wave)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setLocalOnly(true)
                .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
                .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
            // Android 16: its time in the status bar, and the card open with Stop.
            if (Build.VERSION.SDK_INT >= 36 && manager.canPostPromotedNotifications()) builder.setRequestPromotedOngoing(true)
            if (sinceMs == null) {
                return builder.setContentTitle("Writing your words").setContentText("They go in Life’s chat").build()
            }
            val stop = Intent(context, DictationService::class.java).setAction(ACTION_STOP)
            val stopPending = PendingIntent.getService(context, 1, stop, PendingIntent.FLAG_IMMUTABLE)
            return builder.setContentTitle("Dictating to Life").setContentText("Tap to go back")
                .setWhen(sinceMs).setShowWhen(true).setUsesChronometer(true)
                .addAction(Notification.Action.Builder(null, "Stop", stopPending).build())
                .build()
        }
    }
}
