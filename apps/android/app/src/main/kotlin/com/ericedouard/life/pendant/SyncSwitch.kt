package com.ericedouard.life.pendant

import android.Manifest
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.ericedouard.life.Store
import com.ericedouard.life.SyncService
import com.ericedouard.life.settings.PhoneSettings.Companion.ANDROID_SYNC_ON
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.isOn
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** His sync switch: the service and its permissions here, its value in Life. What he sets holds on this phone at once,
 * and is owed to Life (`PendantStore.syncOwed`) until Life has it: no read undoes it before. */
class SyncSwitch(
    private val pendant: PendantStore, private val settings: SettingsModel, private val scope: CoroutineScope,
    private val start: () -> Unit, private val stop: () -> Unit,
    /** Ends in `answered`. */
    private val askPermissions: () -> Unit,
) {
    private var isHisTap = true

    /** Nearby devices refused, and Android asks no more: only its Settings can allow it. */
    var isRefused by mutableStateOf(false)
        private set

    /** His tap on it in Settings asks for the permissions first, as his tap in Recorder does. Called, it ends that. */
    val release: () -> Unit = settings.carryOut(ANDROID_SYNC_ON) { set(it.isOn) }

    /** Life's `phone.androidSyncOn`, his switch kept on the Mac, followed whenever the app comes forward, once Life has
     * what this phone owes it. A phone already syncing before Life held the switch owes it that; a new or reinstalled
     * one takes Life's. Unreachable, or while his own tap is on its way, the phone keeps its own. */
    suspend fun follow() {
        val view = settings.refresh() ?: return
        if (settings.isBusy(ANDROID_SYNC_ON)) return
        val lifeOn = (view.setting(ANDROID_SYNC_ON)?.value as? JsonPrimitive)?.booleanOrNull
        val owed = pendant.syncOwed ?: true.takeIf { !pendant.isSyncOnKept && pendant.isSyncOn }
        if (owed != null) {
            if (owed == lifeOn) pendant.syncKept(owed) else tellLife(owed)
            return
        }
        if (lifeOn == null) return
        if (lifeOn != pendant.isSyncOn) set(lifeOn, isHisTap = false)
        pendant.syncKept(lifeOn)
    }

    /** His switch, or Life's followed: the service on (once Nearby devices is granted) or off here, and Life told of his. */
    fun set(on: Boolean, isHisTap: Boolean = true) {
        if (on) {
            this.isHisTap = isHisTap
            askPermissions()
        } else {
            pendant.setSync(false, owed = false.takeIf { isHisTap })
            stop()
            if (isHisTap) scope.launch { tellLife(false) }
        }
    }

    /** Whether Nearby devices was granted. Refused, sync is off in Life too, even one it asked for: no open asks again. */
    fun answered(isGranted: Boolean) {
        val isOwed = isHisTap || !isGranted
        isHisTap = true
        pendant.setSync(isGranted, owed = isGranted.takeIf { isOwed })
        if (isGranted) start() else stop()
        if (isOwed) scope.launch { tellLife(isGranted) }
    }

    private suspend fun tellLife(on: Boolean) {
        if (settings.save(ANDROID_SYNC_ON, JsonPrimitive(on)) == SettingSave.Saved) pendant.syncKept(on)
    }

    companion object {
        /** For `activity`, made in its `onCreate`: a permission request is registered before the activity starts. */
        fun of(activity: ComponentActivity, store: Store): SyncSwitch {
            lateinit var permissions: ActivityResultLauncher<Array<String>>
            val service = Intent(activity, SyncService::class.java)
            val sync = SyncSwitch(
                store.pendant, store.settingsModel, store.scope,
                start = { activity.startForegroundService(service) }, stop = { activity.stopService(service) },
                askPermissions = {
                    // Notifications are setup's to ask (`NotificationsStep`): the service runs without its own showing.
                    permissions.launch(arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT))
                },
            )
            permissions = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
                val isGranted = it[Manifest.permission.BLUETOOTH_SCAN] == true && it[Manifest.permission.BLUETOOTH_CONNECT] == true
                sync.isRefused = !isGranted && !activity.shouldShowRequestPermissionRationale(Manifest.permission.BLUETOOTH_CONNECT)
                sync.answered(isGranted)
            }
            activity.lifecycle.addObserver(LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_DESTROY) sync.release() })
            return sync
        }
    }
}
