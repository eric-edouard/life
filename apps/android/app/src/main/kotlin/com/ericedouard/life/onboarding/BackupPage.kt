package com.ericedouard.life.onboarding

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.privacy.HostBackup
import com.ericedouard.life.settings.privacy.readHostBackup
import com.ericedouard.life.settings.privacy.saidBackupKeyKept
import com.ericedouard.life.settings.privacy.startHostBackup
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.SecureWindow
import com.ericedouard.life.ui.small
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Starts the computer's encrypted backup from this phone and seals its recovery key in the Keystore (`BackupPage.swift`,
 * B221). Holds `FLAG_SECURE` while active; falls back to `ComputerMomentPage("backup")` when no cloud folders are offered.
 */
@Composable
fun BackupPage(
    app: App,
    isLit: Boolean,
    leave: (DayLeave) -> Unit,
) {
    val activity = LocalActivity.current
    DisposableEffect(activity) {
        val release = SecureWindow.hold(activity?.window)
        onDispose { release() }
    }

    val scope = rememberCoroutineScope()
    var offer by remember { mutableStateOf<HostBackup?>(null) }
    var isAtComputer by remember { mutableStateOf(false) }
    var selectedPath by remember { mutableStateOf<String?>(null) }
    var isSaving by remember { mutableStateOf(false) }
    var isKept by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(isLit) {
        if (isLit || offer != null) return@LaunchedEffect
        val api = app.store.api() ?: run {
            isAtComputer = true
            return@LaunchedEffect
        }
        val found = runCatching { api.readHostBackup() }.getOrNull()
        if (found == null || found.folders.isEmpty()) {
            isAtComputer = true
        } else {
            offer = found
        }
    }

    val folders = offer?.folders.orEmpty()
    val folder = folders.firstOrNull { it.path == selectedPath } ?: folders.firstOrNull()
    val isOn = isKept || (isLit && !isSaving && failure == null)
    val doneLead = if (isKept) {
        "The first copy is made tonight.\nIts key is sealed on this phone."
    } else {
        "A new copy is made every night."
    }

    fun keep(target: HostBackup.Folder) {
        if (isSaving) return
        val pairingId = app.store.pairing.load()?.pairingId ?: return
        isSaving = true
        failure = null
        scope.launch {
            val api = app.store.api()?.takeIf { it.pairingId == pairingId }
            if (api == null) {
                failure = LifeError.NotPaired.reason
                isSaving = false
                return@launch
            }
            val refusal = try {
                val key = api.startHostBackup(target.path)
                if (app.store.pairing.load()?.pairingId != pairingId) {
                    "This phone is paired with another computer now. Try again."
                } else if (!withContext(Dispatchers.IO) { app.store.backupKeys.keep(key, place = target.name) }) {
                    "Your backup is on, but this phone couldn’t keep its key. Try again, or save it on your computer."
                } else {
                    // If this ack is lost, the computer simply shows the same key once more.
                    runCatching { api.saidBackupKeyKept() }
                    null
                }
            } catch (e: LifeError) {
                e.reason
            }
            val refreshed = if (refusal == null) offer else runCatching { api.readHostBackup() }.getOrNull() ?: offer
            val nowhere = refusal != null && refreshed?.folders.isNullOrEmpty()
            if (refusal == null || nowhere) app.store.settingsModel.refresh()
            isKept = refusal == null
            failure = refusal
            offer = refreshed
            isAtComputer = nowhere
            isSaving = false
        }
    }

    DaySwap(id = isAtComputer, value = isAtComputer) { atComputer ->
        if (atComputer) {
            ComputerMomentPage(
                app = app,
                words = ComputerMomentWords(
                    title = "Keep a spare copy",
                    lead = BACKUP_LEAD,
                    doneTitle = "Backup is on",
                    doneLead = "The first copy is made tonight.\nSave the recovery key your computer shows.",
                ),
                stepId = "backup",
                isLit = isLit,
                leave = leave,
                picture = { BackupPicture(isOn = it) },
            )
        } else {
            DayPage(
                heading = if (isOn) "Backup is on" else "Keep a spare copy",
                lead = if (isOn) doneLead else BACKUP_LEAD,
                picture = { BackupPicture(isOn = isOn) },
                middle = {
                    if (!isOn && folder != null) {
                        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (folders.size > 1) {
                                Column(Modifier.fillMaxWidth().selectableGroup()) {
                                    folders.forEach { option ->
                                        ChoiceRow(option.name, option.path == folder.path, isEnabled = !isSaving) {
                                            selectedPath = option.path
                                        }
                                    }
                                }
                            }
                            val place = listOfNotNull(
                                if (folders.size == 1) "In ${folder.name}" else null,
                                folder.free,
                            ).joinToString(", ")
                            if (place.isNotEmpty()) QuietNote(place)
                            failure?.let { BasicText(it, style = small(Brand.current.flag)) }
                        }
                    }
                },
                foot = {
                    when {
                        isOn -> Pill("Next", primary = true, Modifier.fillMaxWidth()) { leave(DayLeave.Next) }
                        folder != null -> {
                            val label = when {
                                isSaving -> "Starting…"
                                failure == null -> "Keep a copy"
                                else -> "Try again"
                            }
                            Pill(label, primary = true, Modifier.fillMaxWidth()) { keep(folder) }
                            Pill("Do it on my computer", primary = false, Modifier.fillMaxWidth()) {
                                if (!isSaving) isAtComputer = true
                            }
                        }
                        else -> DayWait("Looking for a place on your computer")
                    }
                },
            )
        }
    }
}

private const val BACKUP_LEAD = "It’s locked on your computer first.\nOnly you can open it."
