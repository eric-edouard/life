package com.ericedouard.life.thread

import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import com.ericedouard.life.Store
import com.ericedouard.life.cards.runAwake
import java.time.Instant
import kotlinx.serialization.json.Json

/**
 * Android `AlarmManager` implementation of `RingAlarmScheduler`.
 * - Uses `setExactAndAllowWhileIdle` ONLY when `canScheduleExactAlarms()` is true (eligible to be reported `held`).
 * - Falls back to `setAndAllowWhileIdle` otherwise (never reported `held`).
 */
class SystemRingAlarmScheduler(private val context: Context) : RingAlarmScheduler, RingPermission {
    private val alarmManager = context.getSystemService(AlarmManager::class.java)
    private val notificationManager = context.getSystemService(NotificationManager::class.java)

    override fun canScheduleExact(): Boolean = alarmManager.canScheduleExactAlarms()

    override fun isNotificationsAllowed(): Boolean = notificationManager.areNotificationsEnabled()

    override fun schedule(ring: LocalRing, at: Instant, exact: Boolean): Boolean {
        val intent = intentFor(ring)
        val pending = PendingIntent.getBroadcast(
            context,
            ring.identifier.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return try {
            if (exact) {
                if (!canScheduleExact()) return false
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at.toEpochMilli(), pending)
            } else {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at.toEpochMilli(), pending)
            }
            true
        } catch (e: SecurityException) {
            Log.w(TAG, "Exact alarm denied: ${e.message}")
            // Return false when exact was requested so ReminderRinger never falsely reports this ring as held.
            if (exact) false else runCatching {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at.toEpochMilli(), pending)
            }.isSuccess
        }
    }

    override fun cancel(identifiers: Set<String>) {
        for (identifier in identifiers) {
            val pending = PendingIntent.getBroadcast(
                context,
                identifier.hashCode(),
                Intent(context, RingAlarmReceiver::class.java).setData(uriOf(identifier)),
                PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
            )
            if (pending != null) {
                alarmManager.cancel(pending)
                pending.cancel()
            }
        }
    }

    override fun silence(identifiers: Set<String>) {
        for (identifier in identifiers) {
            val reminderId = identifier.removePrefix(LocalRing.PREFIX).substringBefore('.')
            notificationManager.cancel(Told.tagOf(reminderId), 0)
        }
    }

    override fun removeDelivered(reminders: Set<String>) {
        for (id in reminders) {
            notificationManager.cancel(Told.tagOf(id), 0)
        }
    }

    override fun removeAllDelivered() {
        notificationManager.activeNotifications
            .filter { it.tag?.startsWith(Told.RING) == true }
            .forEach { notificationManager.cancel(it.tag, it.id) }
    }

    private fun intentFor(ring: LocalRing): Intent =
        Intent(context, RingAlarmReceiver::class.java)
            .setData(uriOf(ring.identifier))
            .putExtra(EXTRA_RING, Json.encodeToString(ring))

    companion object {
        const val EXTRA_RING = "ring"
        private const val TAG = "LifeRingAlarm"
        private fun uriOf(identifier: String): Uri = Uri.fromParts("life-ring", identifier, null)
    }
}

/**
 * Fires a locally scheduled reminder alarm (`AlarmManager`), non-exported.
 * Marks `(id, revision, ring)` told in `ToldStore` **before** sounding so `Told.ringsOf` never duplicates it.
 * An unpaired phone rings nothing.
 */
class RingAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val raw = intent.getStringExtra(SystemRingAlarmScheduler.EXTRA_RING) ?: return
        val ring = runCatching { Json.decodeFromString<LocalRing>(raw) }.getOrNull() ?: return
        val store = Store.of(context)
        val currentPairing = store.pairing.load()?.pairingId
        // Invariant: mark told BEFORE posting notification; unpaired phone rings nothing.
        if (!store.reminderRinger.onRingFired(ring, currentPairing)) return
        runAwake(context, store.scope) {
            store.postLocalRing(ring)
        }
    }
}
