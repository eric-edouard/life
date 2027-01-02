package com.ericedouard.life

import android.os.SystemClock
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pendant.PendantRecordingTile
import com.ericedouard.life.pendant.PendantTileState
import com.ericedouard.life.pendant.PendantWidget
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.pendant.toPressMode
import com.ericedouard.life.pendant.UploadWorker
import com.ericedouard.life.press.PressMode
import com.ericedouard.life.connector.PhoneReport
import com.ericedouard.life.watchrelay.WatchRelay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield

/** Process-lifetime background observers started during `Store` initialization. */
internal fun Store.startPendantAndNetworkObservers() {
    // An alert whose level he turned off goes at once, not at the next copy.
    scope.launch(Dispatchers.IO) { settings.phone.collect { pendantAlerts.levelsChanged() } }
    // Keep the last-connected-here instant fresh on connect, disconnect while known, and launch if already connected.
    scope.launch(Dispatchers.Default) {
        var seenInitial = false
        pendant.status.map { it.link.isConnectedHere }.distinctUntilChanged().collect { connected ->
            if (connected || (seenInitial && pendant.chosen.value != null)) reportedPendant.noteLocalConnection()
            seenInitial = true
        }
    }
    scope.launch(Dispatchers.Default) { PendantWidget.follow(context, this@startPendantAndNetworkObservers) }
    scope.launch(Dispatchers.Default) {
        combine(pendant.status, pendant.chosen, pendant.syncOn) { status, chosen, isSyncOn ->
            PendantTileState.of(chosen != null, pendant.kind, status, isSyncOn)
        }.distinctUntilChanged().collect { PendantRecordingTile.requestUpdate(context) }
    }
    // Keep Pendant widget and Quick Settings tile disabled unless a pendant is paired.
    scope.launch(Dispatchers.Default) {
        pendant.chosen.map { it != null }.distinctUntilChanged().collect { isPaired ->
            PendantWidget.setEnabled(context, isPaired)
            PendantRecordingTile.setEnabled(context, isPaired)
        }
    }
    // Register eagerly so unpairing still pushes a `cleared = true` wipe even if `watchRelay` was never lazily touched.
    registerReset { watchRelay.clear() }
    scope.launch(Dispatchers.Default) {
        combine(pendant.status, pendant.chosen, pendant.syncOn, settings.phone) { status, chosen, isSyncOn, phone ->
            if (chosen == null) null else WatchRelay.recordingForContext(context, status, true, isSyncOn, phone)
        }.distinctUntilChanged().collect { watchRelay.updateRecording(it) }
    }
    scope.launch(Dispatchers.Default) {
        var paused = false
        pendant.status.collect { status ->
            val nowPaused = status.recording is RecordingState.Paused
            if (nowPaused && !paused) liveAudio.liveAudio.clear()
            paused = nowPaused
            presses.onModeEvidence(status.recording.toPressMode())
            liveAudio.onPendantLinkChanged(status.link.isUp)
        }
    }
    scope.launch(Dispatchers.Default) {
        var changedAtMs = SystemClock.elapsedRealtime()
        network.network.map { it != null }.distinctUntilChanged().drop(1).collect { isOnline ->
            val now = SystemClock.elapsedRealtime()
            val durationSeconds = ((now - changedAtMs).coerceAtLeast(0L)) / 1000.0
            changedAtMs = now
            if (isOnline) presses.flushPaused()
            reportProgress(
                PhoneReport.networkStateChanged(
                    state = if (isOnline) "online" else "offline",
                    durationSeconds = durationSeconds,
                    phoneBuild = phoneBuild,
                ),
            )
        }
    }
}

internal fun Store.startPairingAndOutboxObservers() {
    scope.launch {
        var previous = pendant.chosen.value to pendant.syncOn.value
        combine(pendant.chosen, pendant.syncOn) { recorder, sync -> recorder to sync }
            .distinctUntilChanged().collect { (recorder, sync) ->
                if (previous.first != recorder || (previous.second && !sync)) liveAudio.liveAudio.clear()
                previous = recorder to sync
                if (recorder != null && sync && settingsModel.view == null) settingsModel.refresh()
            }
    }
    // The process could have died between committing a button and scheduling its upload.
    scope.launch {
        yield()
        val queue = pendant.presses
        if (queue.waiting.isNotEmpty() || currentVoicePairingId()?.let { queue.unmarked(it).isNotEmpty() } == true) {
            UploadWorker.start(context, now = false)
        }
        presses.flushPaused()
    }
    registerReset { scope.launch { reminderRinger.forget() } }
    registerReset { unlockStore.paired(pairedMacLink()) }
    syncVoicePairingId()
    if (Half.Life !in pairing.status.value.unread) unlockStore.paired(pairedMacLink())
    scope.launch {
        var lastPairingId = pairing.load()?.pairingId
        pairing.status.collect { status ->
            syncVoicePairingId()
            val currentId = pairing.load()?.pairingId
            liveNotifications.onPairingChanged(currentId)
            if (currentId != lastPairingId) {
                lastPairingId = currentId
                vaultSummary.clearForPairingChange()
            }
            if (Half.Life !in status.unread) unlockStore.paired(pairedMacLink())
            settlePushToken()
        }
    }
    scope.launch { siteSignInProfile.eraseIfMarked() }
    scope.launch(Dispatchers.IO) {
        val waiting = outbox.count
        if (waiting > 0) {
            pendant.change { it.copy(queued = waiting) }
            UploadWorker.start(context, now = false)
        }
    }
}
