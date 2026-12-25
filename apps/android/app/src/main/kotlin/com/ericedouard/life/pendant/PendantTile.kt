package com.ericedouard.life.pendant

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.Store
import com.ericedouard.life.shell.ScreenLink
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

/**
 * Quick Settings tile for pausing and resuming a Limitless Pendant (`C134`). Guarded by `BIND_QUICK_SETTINGS_TILE` so only
 * Android's system shade can invoke it, and guarded by `unlockAndRun` so nobody flips recording on a locked phone.
 */
class PendantRecordingTile : TileService() {
    private val tileScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var watchJob: Job? = null

    override fun onStartListening() {
        super.onStartListening()
        render()
        watchJob?.cancel()
        val pendant = Store.of(this).pendant
        watchJob = tileScope.launch {
            combine(pendant.chosen, pendant.status, pendant.syncOn) { chosen, status, isSyncOn ->
                PendantTileState.of(chosen != null, pendant.kind, status, isSyncOn)
            }.distinctUntilChanged().collect { render(it) }
        }
    }

    override fun onStopListening() {
        watchJob?.cancel()
        watchJob = null
        super.onStopListening()
    }

    override fun onDestroy() {
        tileScope.cancel()
        super.onDestroy()
    }

    override fun onClick() {
        super.onClick()
        val tileState = currentTileState()
        when (val action = tileState.action) {
            PendantTileState.Action.None -> render()
            PendantTileState.Action.OpenPendant -> openPendant()
            is PendantTileState.Action.Ask -> {
                if (isLocked) {
                    unlockAndRun { askIfStillAllowed(action.toRecord) }
                } else {
                    askIfStillAllowed(action.toRecord)
                }
            }
        }
    }

    private fun askIfStillAllowed(toRecord: Boolean) {
        val store = Store.of(this)
        val latest = currentTileState()
        if (latest.action != PendantTileState.Action.Ask(toRecord)) {
            render(latest)
            return
        }
        store.pendant.recordingAsked.trySend(toRecord)
        // Show honest waiting state immediately; only the pendant's own report flips it to Recording or Paused.
        render(
            PendantTileState(
                mode = PendantTileState.Mode.Unavailable,
                label = "Waiting",
                subtitle = if (toRecord) "Resuming…" else "Pausing…",
                action = PendantTileState.Action.None,
                isRecordingIcon = toRecord,
            ),
        )
    }

    private fun currentTileState(): PendantTileState {
        val pendant = Store.of(this).pendant
        return PendantTileState.of(
            hasPendant = pendant.chosen.value != null,
            kind = pendant.kind,
            status = pendant.status.value,
            isSyncOn = pendant.isSyncOn,
        )
    }

    private fun render(state: PendantTileState = currentTileState()) {
        val tile = qsTile ?: return
        tile.state = when (state.mode) {
            PendantTileState.Mode.Active -> Tile.STATE_ACTIVE
            PendantTileState.Mode.Inactive -> Tile.STATE_INACTIVE
            PendantTileState.Mode.Unavailable -> Tile.STATE_UNAVAILABLE
        }
        tile.label = state.label
        tile.subtitle = state.subtitle
        tile.icon = Icon.createWithResource(
            this,
            if (state.isRecordingIcon) R.drawable.ic_play else R.drawable.ic_pause,
        )
        tile.updateTile()
    }

    private fun openPendant() {
        val intent = Intent(Intent.ACTION_VIEW, ScreenLink.PENDANT_LINK.toUri(), this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (Build.VERSION.SDK_INT >= 34) {
            val pending = PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            startActivityAndCollapse(pending)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }

    companion object {
        fun requestUpdate(context: Context) {
            runCatching { requestListeningState(context, ComponentName(context, PendantRecordingTile::class.java)) }
        }

        /** Disables the pendant Quick Settings tile when no pendant is paired, and re-enables it once paired. */
        fun setEnabled(context: Context, isEnabled: Boolean) {
            val state = if (isEnabled) {
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            } else {
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED
            }
            runCatching {
                context.packageManager.setComponentEnabledSetting(
                    ComponentName(context, PendantRecordingTile::class.java),
                    state,
                    PackageManager.DONT_KILL_APP,
                )
            }
        }
    }
}
