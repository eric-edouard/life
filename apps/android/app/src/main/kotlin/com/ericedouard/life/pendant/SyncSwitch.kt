package com.ericedouard.life.pendant

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.ericedouard.life.Store
import com.ericedouard.life.location.mayLocate
import com.ericedouard.life.settings.phone.PhoneSettings.Companion.ANDROID_SYNC_ON
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.isOn
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** His sync switch: the service and its permissions here, its value in Life. What he sets holds on this phone at once,
 * and is owed to Life (`PendantStore.syncOwed`) until Life has it: no read undoes it before. */
class SyncSwitch(
    private val pendant: PendantStore, private val settings: SettingsModel, private val scope: CoroutineScope,
    private val start: () -> Unit, private val stop: () -> Unit,
    private val isGranted: () -> Boolean,
    /** Ends in `answered`. */
    private val askPermissions: () -> Unit,
    private val forgotPendant: () -> Unit = {},
) {
    /** Nearby devices, for the Pendant page and setup alike. Read again as he comes back: he may have changed it in
     * Android's Settings. */
    var access by mutableStateOf(if (isGranted()) NearbyAccess.Allowed else NearbyAccess.NotAsked)
        private set

    /** His tap on it in Settings asks for the permissions first, as his tap in Recorder does. Called, it ends that. */
    val release: () -> Unit = settings.carryOut(ANDROID_SYNC_ON) { set(it.isOn) }

    /** Life's `phone.androidSyncOn`, his switch kept on the Mac, followed whenever the app comes forward, once Life has
     * what this phone owes it. A phone already syncing before Life held the switch owes it that; a new or reinstalled
     * one takes Life's. Unreachable, or while his own tap is on its way, the phone keeps its own. It never opens Android's
     * question: with Nearby devices not granted, an on waits for setup's step or his tap. */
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
        if (lifeOn != pendant.isSyncOn && (!lifeOn || isGranted())) {
            pendant.isOnToLook = false
            turn(lifeOn, owed = null)
        }
        pendant.syncKept(lifeOn)
    }

    /** His switch: on once Nearby devices is granted, off at once, and Life told. */
    fun set(on: Boolean) {
        pendant.isOnToLook = false
        if (on) askPermissions() else hold(false)
    }

    /** Before looking for a pendant: asks for Nearby devices when it must. Else nothing changes until he picks one. */
    fun askToLook() {
        if (access != NearbyAccess.Allowed) look()
    }

    /** Asked to look for a pendant: on, as his switch is. Only this is undone by `stopLooking`, so not where sync was on
     * already, here or in Life, or where nobody knows what Life has. */
    fun look() {
        val lifes = settings.view?.setting(ANDROID_SYNC_ON)?.let(settings::shown)
        pendant.isOnToLook = !pendant.isSyncOn && lifes != null && !lifes.isOn
        askPermissions()
    }

    /** Whether Nearby devices was granted; `isForGood`: Android asks no more. Refused, sync is off in Life too; closed with
     * no answer (`isClosed`), nothing changes. */
    fun answered(isGranted: Boolean, isForGood: Boolean = false, isClosed: Boolean = false) {
        access = when {
            isGranted -> NearbyAccess.Allowed
            isForGood -> NearbyAccess.Refused
            else -> NearbyAccess.NotAsked
        }
        if (!isGranted) pendant.isOnToLook = false
        if (!isClosed) hold(isGranted)
    }

    /** Back in the app. */
    fun cameBack() {
        if (isGranted()) access = NearbyAccess.Allowed else if (access == NearbyAccess.Allowed) access = NearbyAccess.NotAsked
    }

    /** The pendant he picked: the only one ever copied from. */
    fun pair(kind: PendantKind, address: String) {
        pendant.isOnToLook = false
        pendant.uploadAfterForget = false
        val isAnother = pendant.recorder != address || pendant.kind != kind
        // The service connects as soon as the address is there: as what it is.
        pendant.kind = kind
        pendant.recorder = address
        if (isAnother) forgotPendant()
        // Found, so Nearby devices is allowed: nothing to ask.
        if (pendant.isSyncOn) start() else hold(true)
    }

    /** He stops before picking a pendant: sync, turned on by `look`, goes off again. */
    fun stopLooking() {
        if (pendant.isSyncOn && pendant.isOnToLook) set(false)
    }

    private fun hold(on: Boolean) {
        turn(on, owed = on)
        scope.launch { tellLife(on) }
    }

    private fun turn(on: Boolean, owed: Boolean?) {
        pendant.setSync(on, owed)
        if (on) start() else stop()
    }

    private suspend fun tellLife(on: Boolean) {
        if (settings.save(ANDROID_SYNC_ON, JsonPrimitive(on)) == SettingSave.Saved) pendant.syncKept(on)
    }

    companion object {
        /** Android asks and answers for both at once: one stands for the two. */
        private const val ASKED = Manifest.permission.BLUETOOTH_CONNECT
        private val nearbyDevices = arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)

        /** For `activity`, made in its `onCreate`: a permission request is registered before the activity starts. */
        fun of(activity: ComponentActivity, store: Store): SyncSwitch {
            var wasExplained = false
            lateinit var permissions: ActivityResultLauncher<Array<String>>
            val sync = SyncSwitch(
                store.pendant, store.settingsModel, store.scope,
                start = {
                    SyncService.start(activity)
                    UploadWorker.start(activity, now = true)
                },
                stop = {
                    if (SyncService.mayLocateInService(activity)) {
                        SyncService.start(activity)
                    } else {
                        activity.stopService(Intent(activity, SyncService::class.java))
                    }
                    UploadWorker.stop(activity)
                    store.pendantAlerts.syncOff()
                    store.reach.forget()
                },
                isGranted = { nearbyDevices.all { activity.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED } },
                askPermissions = {
                    // Notifications are setup's to ask (`NotificationsStep`): the service runs without its own showing.
                    wasExplained = activity.shouldShowRequestPermissionRationale(ASKED)
                    store.refusals.asking(ASKED, wasExplained)
                    permissions.launch(nearbyDevices)
                },
                forgotPendant = { store.pendantAlerts.forget() },
            )
            permissions = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
                val isGranted = nearbyDevices.all { name -> it[name] == true }
                val isExplained = activity.shouldShowRequestPermissionRationale(ASKED)
                val isForGood = store.refusals.isForGood(ASKED, isGranted, isExplained)
                // Each refusal changes what Android would explain; a question he closed changes nothing.
                sync.answered(isGranted, isForGood, isClosed = !isGranted && !isForGood && isExplained == wasExplained)
            }
            activity.lifecycle.addObserver(LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_START) cameForward(activity, store)
                if (event == Lifecycle.Event.ON_RESUME) sync.cameBack()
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
                if (!activity.mayLocate()) store.fixes.clear()
                store.pendant.change { it.copy(queued = store.outbox.count, phoneFree = activity.filesDir.usableSpace) }
                if (!SyncService.maySyncPendant(activity)) {
                    store.pendantAlerts.phoneLetGo()
                    store.reach.forget()
                }
                store.pendantAlerts.phoneStorage(activity.filesDir.usableSpace)
                if (store.outbox.hasRoom()) store.pendantAlerts.saved(true)
            }
        }
    }
}
