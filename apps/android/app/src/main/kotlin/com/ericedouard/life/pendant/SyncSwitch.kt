package com.ericedouard.life.pendant

import android.Manifest
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import com.ericedouard.life.Store
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.changeSetting
import com.ericedouard.life.connector.readSetting
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** His sync switch: the service and its permissions here, its value in Life. Made in the activity's `onCreate`: a
 * permission request is registered before the activity starts. */
class SyncSwitch(private val activity: ComponentActivity, private val store: Store) {
    private var notifyLifeOnPermission = true

    private val permissions = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        // Notifications are optional: the service runs without its notification showing.
        val isGranted = it[Manifest.permission.BLUETOOTH_SCAN] == true && it[Manifest.permission.BLUETOOTH_CONNECT] == true
        if (isGranted) {
            store.pendant.isSyncOn = true
            SyncService.start(activity)
            UploadWorker.start(activity, now = true)
        }
        // Life hears sync on only once it runs; Nearby devices refused, it is off there too, so no open asks again.
        if (SyncSetting.shouldNotifyLife(notifyLifeOnPermission, permissionRefused = !isGranted)) updateLife(isGranted)
        notifyLifeOnPermission = true
    }

    /** Life's `phone.androidSyncOn`, his switch kept on the Mac, followed whenever the app comes forward. The first time, a phone already syncing
     * tells Life so; a new or reinstalled one takes Life's. Unreachable, the phone keeps its own. */
    suspend fun follow() {
        // Android may have ended the service, or held an upload back: the app in front is the surest moment for both.
        SyncService.start(activity)
        UploadWorker.start(activity, now = true)
        val api = store.api() ?: return
        try {
            val on = (api.readSetting(SYNC_ON) as? JsonPrimitive)?.booleanOrNull
            val decision = SyncSetting.of(store.pendant.isSyncOnKept, store.pendant.isSyncOn, on)
            decision.syncOnForLife?.let { api.changeSetting(SYNC_ON, JsonPrimitive(it)) }
            decision.syncHere?.let { set(it, notifyLife = false) }
            store.pendant.isSyncOnKept = true
        } catch (_: LifeError) {
        }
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
            store.pendant.isSyncOn = false
            activity.stopService(Intent(activity, SyncService::class.java))
            UploadWorker.stop(activity)
            if (SyncSetting.shouldNotifyLife(notifyLife)) updateLife(false)
        }
    }

    /** Life told his switch now stands at `on`; unreachable, the next open follows Life's. */
    private fun updateLife(on: Boolean) {
        activity.lifecycleScope.launch {
            try {
                store.api()?.changeSetting(SYNC_ON, JsonPrimitive(on))
            } catch (_: LifeError) {
            }
        }
    }

    private companion object {
        /** His sync switch, as Life keeps it. */
        const val SYNC_ON = "phone.androidSyncOn"
    }
}
