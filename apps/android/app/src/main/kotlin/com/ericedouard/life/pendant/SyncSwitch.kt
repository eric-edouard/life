package com.ericedouard.life.pendant

import android.Manifest
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.ericedouard.life.Store
import com.ericedouard.life.settings.PhoneSettings.Companion.ANDROID_SYNC_ON
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.isOn
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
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

    /** He refused Nearby devices when asked: the page says how to allow it. */
    val isRefused = MutableStateFlow(false)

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
            // Not in this screen's scope: he may leave it before Life has answered.
            if (owed == lifeOn) pendant.syncKept(owed) else scope.launch { tellLife(owed) }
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
        isRefused.value = !isGranted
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
            val sync = SyncSwitch(
                store.pendant, store.settingsModel, store.scope,
                start = {
                    SyncService.start(activity)
                    UploadWorker.start(activity, now = true)
                },
                stop = {
                    activity.stopService(Intent(activity, SyncService::class.java))
                    UploadWorker.stop(activity)
                    store.pendantAlerts.forget()
                    store.reach.forget()
                },
                askPermissions = {
                    permissions.launch(
                        arrayOf(
                            Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT,
                            Manifest.permission.POST_NOTIFICATIONS,
                        ),
                    )
                },
            )
            permissions = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
                // Notifications are optional: the service runs without its notification showing.
                sync.answered(it[Manifest.permission.BLUETOOTH_SCAN] == true && it[Manifest.permission.BLUETOOTH_CONNECT] == true)
            }
            activity.lifecycle.addObserver(LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_START) cameForward(activity, store)
                if (event == Lifecycle.Event.ON_DESTROY) sync.release()
            })
            return sync
        }

        /** Android may have ended the service, or held an upload back: the app in front is the surest moment for both. What
         * waits is counted from the files: with sync off, nothing else does. An alert he just acted on goes too. */
        private fun cameForward(activity: ComponentActivity, store: Store) {
            SyncService.start(activity)
            UploadWorker.start(activity, now = true)
            store.scope.launch(Dispatchers.IO) {
                store.pendant.change { it.copy(queued = store.outbox.count, phoneFree = activity.filesDir.usableSpace) }
                if (!SyncService.mayRun(activity)) store.pendantAlerts.phoneLetGo()
                store.pendantAlerts.phoneStorage(activity.filesDir.usableSpace)
                if (store.outbox.hasRoom()) store.pendantAlerts.saved(true)
            }
        }
    }
}
