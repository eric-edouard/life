package com.ericedouard.life.pendant

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.SyncSettingBridge
import com.ericedouard.life.connector.SyncSettingRefresh
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** His sync switch: the service and its permissions here, its value in Life. What he sets holds on this phone at once,
 * and is owed to Life (`PendantStore.syncOwed`) until Life has it: no read undoes it before. */
class SyncSwitch(
    private val pendant: PendantStore, private val settings: SyncSettingBridge, private val scope: CoroutineScope,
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
    val release: () -> Unit = settings.carryOutAndroidSync { set(it) }

    /** Life's `phone.androidSyncOn`, his switch kept on the Mac, followed whenever the app comes forward, once Life has
     * what this phone owes it. A phone already syncing before Life held the switch owes it that; a new or reinstalled
     * one takes Life's. Unreachable, or while his own tap is on its way, the phone keeps its own. It never opens Android's
     * question: with Nearby devices not granted, an on waits for setup's step or his tap. */
    suspend fun follow() {
        val loaded = settings.refreshAndroidSync() as? SyncSettingRefresh.Loaded ?: return
        if (settings.isAndroidSyncBusy()) return
        val lifeOn = loaded.isOn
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
        val lifes = settings.shownAndroidSyncOn()
        pendant.isOnToLook = !pendant.isSyncOn && lifes == false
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
        if (settings.saveAndroidSyncOn(on)) pendant.syncKept(on)
    }
}
