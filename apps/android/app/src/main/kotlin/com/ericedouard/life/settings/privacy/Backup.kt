package com.ericedouard.life.settings.privacy

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import com.ericedouard.life.App
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.settings.ListedSetupStep
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.OnComputer
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.RemindAgain
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingLine
import com.ericedouard.life.settings.SettingsAlert
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.isOn

internal const val BACKUP = "backup"

/** The computer's backup as Life reads it. When it last ran is in no read the phone has, so no time is shown. */
enum class ComputerBackup(
    val words: String,
    /** For his memory, in one sentence. */
    val means: String,
) {
    On("On", "Encrypted backup is configured. Check your computer for the last completed copy."),
    Off("Off", "No new copies are made."),
    NotSetUp("Not set up", "Setup not finished on your computer. No copies are made yet."),
    Waiting("Waiting for your computer", "Setup not finished on your computer. No copies are made yet."),
    Broken("Stopped working", "Nothing new is being copied."),
    Unknown("Unknown", "Life can’t tell whether copies are being made.");

    companion object {
        fun of(view: SettingsView): ComputerBackup {
            val step = view.macStep(BACKUP)?.status
            // Before it is set up the setting has no value yet: the step says so.
            if (step == MacStep.Status.Needed) return NotSetUp
            if (step == MacStep.Status.Waiting) return Waiting
            val setting = view.setting(BACKUP)?.takeIf { !it.isUnavailable } ?: return Unknown
            val listed = view.setupStep(BACKUP)?.state
            return when {
                !setting.value.isOn -> Off
                step == MacStep.Status.Broken || listed == ListedSetupStep.State.Broken -> Broken
                // Switched on proves no copy: only both lists saying it works do.
                step == MacStep.Status.Done && listed == ListedSetupStep.State.Done -> On
                else -> Unknown
            }
        }
    }
}

/** Whether copies are made, the way to have them made, and the computer's switch. */
data object BackupPage : SettingsPlace {
    @Composable override fun Content(app: App) {
        var keysKept by remember { mutableIntStateOf(0) }
        // First: what the computer says under them comes, goes and changes height, and they must not move with it.
        SettingsFrame(app, "Backup", ask = SettingsAsk.of(SettingsArea.Computer), lost = lossOf(app), lead = { BackupKeyRows(app, keysKept) }) { view ->
            Copies(app, view, onKeyKept = { keysKept++ })
        }
    }

    /** Why the computer is out of reach, said on the page from the first miss: the toast about it would cover the key. */
    fun lossOf(app: App): String? {
        val away = app.thread.outOfReachReason ?: return null
        return if (away != OutOfReachReason.Offline && app.hostUpdates.isUpdatingComputer) "Your computer is updating." else away.shortLine
    }

    @Composable private fun Copies(app: App, view: SettingsView, onKeyKept: () -> Unit) {
        val state = ComputerBackup.of(view)
        val canFinish = state == ComputerBackup.NotSetUp || state == ComputerBackup.Waiting || state == ComputerBackup.Broken
        Said(if (state == ComputerBackup.On) state.means else view.setupStep(BACKUP)?.reason ?: state.means, isLarge = true)
        // What he can do here waits for his computer: why, over it.
        val lost = lossOf(app)
        if (lost != null) {
            // Spoken as it comes, as the toast is.
            Box(Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }) {
                Said("Last known, from before the connection was lost. $lost", isEmphasized = true)
            }
        }
        RemindAgain(app, "When backup stops", SettingsAlert.BackupStopped.id)
        if (canFinish) {
            PlainRow("Computer", state.words, isFlagged = state != ComputerBackup.Waiting && lost == null)
            OnComputer(app, BACKUP, if (state == ComputerBackup.Broken) "Fix backup" else "Set up backup", isPrimary = true)
        }
        // Broken and on: he can still turn it off.
        if (!canFinish || state == ComputerBackup.Broken) {
            view.setting(BACKUP)?.let { SettingLine(app, view, it) } ?: PlainRow("Computer", state.words)
        }
        PhoneBackup(app, canStart = state == ComputerBackup.NotSetUp || state == ComputerBackup.Off, onKeyKept)
        Said("Recordings stay on this phone only until your computer has them.")
    }
}
