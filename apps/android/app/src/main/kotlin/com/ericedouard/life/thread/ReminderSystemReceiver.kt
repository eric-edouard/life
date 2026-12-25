package com.ericedouard.life.thread

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.ericedouard.life.Store
import com.ericedouard.life.cards.runAwake
import java.time.Instant
import java.time.ZoneId

/** Actions that require re-checking `canScheduleExactAlarms()`, timezone, and due locked-boot rings (T3b). */
internal object ReminderEnvironmentAction {
    const val BOOT_COMPLETED = "android.intent.action.BOOT_COMPLETED"
    const val USER_UNLOCKED = "android.intent.action.USER_UNLOCKED"
    const val MY_PACKAGE_REPLACED = "android.intent.action.MY_PACKAGE_REPLACED"
    const val TIMEZONE_CHANGED = "android.intent.action.TIMEZONE_CHANGED"
    const val TIME_SET = "android.intent.action.TIME_SET"
    const val EXACT_ALARM_CHANGED = "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED"

    val ALL = setOf(BOOT_COMPLETED, USER_UNLOCKED, MY_PACKAGE_REPLACED, TIMEZONE_CHANGED, TIME_SET, EXACT_ALARM_CHANGED)

    fun shouldSync(action: String?): Boolean = action in ALL

    // `ACTION_USER_UNLOCKED` is registered-only; for non-directBootAware apps `BOOT_COMPLETED` arrives once CE storage unlocks.
    fun shouldCheckLockedBoot(action: String?): Boolean = action == BOOT_COMPLETED || action == USER_UNLOCKED
}

/**
 * Re-runs `ReminderRinger.onEnvironmentChanged` on boot, first unlock (posting due rings with `LOCKED_BOOT_NOTICE`
 * because reminder words stay in credential-encrypted storage), app update, time/timezone change, and exact-alarm grant.
 */
class ReminderSystemReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (!ReminderEnvironmentAction.shouldSync(action)) return
        val store = Store.of(context)
        store.refreshExactAlarmState()
        val creds = store.pairing.load() ?: return
        val ringPairing = RingPairing(creds.pairingId, creds.endpoint.origin, creds.endpoint.clientId)
        val checkLockedBoot = ReminderEnvironmentAction.shouldCheckLockedBoot(action)
        runAwake(context, store.scope) {
            if (checkLockedBoot) store.postLockedBootRingsIfDue(creds.pairingId)
            store.reminderRinger.onEnvironmentChanged(ringPairing, now = Instant.now(), zone = ZoneId.systemDefault())
        }
    }
}
