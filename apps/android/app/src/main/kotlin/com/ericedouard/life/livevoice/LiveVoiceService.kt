package com.ericedouard.life.livevoice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.shell.ScreenLink

/**
 * Foreground service of type `microphone` started while Life is in front so an active live voice conversation
 * continues when the app leaves the screen or the phone locks. Always stops with the conversation.
 */
class LiveVoiceService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_END) {
            onEndRequested?.invoke()
            stopSelf()
            return START_NOT_STICKY
        }
        val notification = buildNotification()
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    private fun buildNotification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Live voice", NotificationManager.IMPORTANCE_LOW),
        )
        val openIntent = Intent(Intent.ACTION_VIEW, ScreenLink.THREAD_LINK.toUri(), this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val openPending = PendingIntent.getActivity(this, 0, openIntent, PendingIntent.FLAG_IMMUTABLE)

        val endIntent = Intent(this, LiveVoiceService::class.java).setAction(ACTION_END)
        val endPending = PendingIntent.getService(this, 1, endIntent, PendingIntent.FLAG_IMMUTABLE)

        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_wave)
            .setContentTitle("Talking with Life")
            .setContentText("Tap to return to the conversation")
            .setOngoing(true)
            .setLocalOnly(true)
            .setContentIntent(openPending)
            .addAction(Notification.Action.Builder(null, "End", endPending).build())
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "live-voice"
        private const val NOTIFICATION_ID = 42_100
        private const val ACTION_END = "com.ericedouard.life.livevoice.END"

        /** Registered by Store so tapping End on the notification ends the active session. */
        @Volatile var onEndRequested: (() -> Unit)? = null

        fun start(context: Context) {
            runCatching {
                ContextCompat.startForegroundService(context, Intent(context, LiveVoiceService::class.java))
            }
        }

        fun stop(context: Context) {
            runCatching {
                context.stopService(Intent(context, LiveVoiceService::class.java))
            }
        }
    }
}
