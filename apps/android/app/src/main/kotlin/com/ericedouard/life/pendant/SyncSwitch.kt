package com.ericedouard.life.pendant

import android.Manifest
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import com.ericedouard.life.SyncService
import com.ericedouard.life.SyncSetting
import com.ericedouard.life.settings.PhoneSettings.Companion.ANDROID_SYNC_ON
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.isOn
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** His sync switch: the service and its permissions here, its value in Life. Made in the activity's `onCreate`: a
 * permission request is registered before the activity starts. */
class SyncSwitch(private val activity: ComponentActivity, private val pendant: PendantStore, private val settings: SettingsModel) {
    private var notifyLifeOnPermission = true

    private val permissions = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        // Notifications are optional: the service runs without its notification showing.
        val isGranted = it[Manifest.permission.BLUETOOTH_SCAN] == true && it[Manifest.permission.BLUETOOTH_CONNECT] == true
        if (isGranted) {
            pendant.isSyncOn = true
            activity.startForegroundService(Intent(activity, SyncService::class.java))
        }
        // Life hears sync on only once it runs; Nearby devices refused, it is off there too, so no open asks again.
        if (SyncSetting.shouldNotifyLife(notifyLifeOnPermission, permissionRefused = !isGranted)) updateLife(isGranted)
        notifyLifeOnPermission = true
    }

    init {
        // His tap on it in Settings asks for the permissions first, as his tap in Recorder does.
        settings.carryOut(ANDROID_SYNC_ON) { set(it.isOn) }
    }

    /** Life's `phone.androidSyncOn`, his switch kept on the Mac, followed whenever the app comes forward. The first time, a phone already syncing
     * tells Life so; a new or reinstalled one takes Life's. Unreachable, or while his own tap is on its way, the phone keeps its own. */
    suspend fun follow() {
        val view = settings.refresh() ?: return
        if (settings.isBusy(ANDROID_SYNC_ON)) return
        val on = (view.setting(ANDROID_SYNC_ON)?.value as? JsonPrimitive)?.booleanOrNull
        val decision = SyncSetting.of(pendant.isSyncOnKept, pendant.isSyncOn, on)
        decision.syncOnForLife?.let {
            if (settings.save(ANDROID_SYNC_ON, JsonPrimitive(it)) is SettingSave.Refused) return
        }
        decision.syncHere?.let { set(it, notifyLife = false) }
        pendant.isSyncOnKept = true
    }

    /** His switch: the service on (once Nearby devices is granted, then Life told) or off here, and Life told. */
    fun set(on: Boolean, notifyLife: Boolean = true) {
        if (on) {
            notifyLifeOnPermission = notifyLife
            permissions.launch(
                arrayOf(
                    Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT,
                    Manifest.permission.POST_NOTIFICATIONS,
                ),
            )
        } else {
            pendant.isSyncOn = false
            activity.stopService(Intent(activity, SyncService::class.java))
            if (SyncSetting.shouldNotifyLife(notifyLife)) updateLife(false)
        }
    }

    /** Life told his switch now stands at `on`; unreachable, the next open follows Life's. */
    private fun updateLife(on: Boolean) {
        activity.lifecycleScope.launch { settings.save(ANDROID_SYNC_ON, JsonPrimitive(on)) }
    }
}
