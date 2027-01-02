package com.ericedouard.life.settings.privacy

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.SecureWindow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun BackupKeyRows(app: App, keysKept: Int = 0) {
    val pairing by app.store.pairing.status.collectAsStateWithLifecycle()
    val pairingId = remember(pairing) { app.store.pairing.load()?.pairingId }
    key(pairingId) { BackupKeyRows(app.store.backupKeys, app.store.ownerPrompt::check, keysKept) }
}

/** Only this explicit Settings visit can opt into phone custody. Never retain the key in UI state. */
@Composable
internal fun PhoneBackup(app: App, canStart: Boolean, onKeyKept: () -> Unit) {
    val store = app.store
    val pairingId = store.pairing.load()?.pairingId ?: return
    val scope = rememberCoroutineScope()
    var offer by remember(pairingId) { mutableStateOf<HostBackup?>(null) }
    var selected by remember(pairingId) { mutableStateOf<String?>(null) }
    var saving by remember(pairingId) { mutableStateOf(false) }
    var message by remember(pairingId) { mutableStateOf<String?>(null) }
    var confirmed by remember(pairingId) { mutableStateOf(false) }
    var savedId by remember(pairingId) { mutableStateOf<String?>(null) }
    val away = app.thread.outOfReachReason
    LaunchedEffect(pairingId, away) {
        // Out of reach says nothing of the offer: what he was doing with it stays.
        if (away == null) offer = runCatching { store.api()?.takeIf { it.pairingId == pairingId }?.readHostBackup() }.getOrNull() ?: offer
    }

    message?.let { Said(it) }
    val current = offer ?: return
    if (confirmed || (!canStart && !current.isKeyUnsaved)) return
    val target = current.folders.firstOrNull { it.path == selected } ?: current.folders.firstOrNull() ?: return
    val activity = LocalActivity.current
    DisposableEffect(activity) {
        val release = SecureWindow.hold(activity?.window)
        onDispose { release() }
    }
    Said("Keep the recovery key on this phone. Losing the phone or deleting Life can erase it. Save a separate copy somewhere safe.")
    current.folders.forEach { folder ->
        ChoiceRow(folder.name, target.path == folder.path, detail = folder.free, isEnabled = !saving && savedId == null) { selected = folder.path }
    }
    val label = when {
        saving -> "Saving…"
        savedId != null -> "Confirm saved key"
        current.isKeyUnsaved -> "Save key on this phone"
        else -> "Start backup and save key"
    }
    Pill(label, primary = true, Modifier.fillMaxWidth().alpha(if (away == null) 1f else 0.45f)) {
        if (saving || away != null) return@Pill
        saving = true
        message = null
        scope.launch {
            fun sameComputer() = store.pairing.load()?.pairingId == pairingId
            try {
                val api = store.api()?.takeIf { it.pairingId == pairingId } ?: error("Pairing changed")
                val acknowledged = confirmBackupStorage(
                    savedId = savedId,
                    sameComputer = ::sameComputer,
                    start = { api.startHostBackup(target.path) },
                    keep = { secret ->
                        withContext(Dispatchers.IO) {
                            sameComputer() && store.backupKeys.keep(secret, place = target.name)
                        }
                    },
                    stored = {
                        savedId = it
                        onKeyKept()
                    },
                    confirm = { api.saidBackupKeyKept(it) },
                    pending = { api.readHostBackup().isKeyUnsaved },
                )
                confirmed = true
                message = if (acknowledged) "Key saved on this phone and confirmed by your computer."
                else "Key saved on this phone. Your computer has no pending key."
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                message = when {
                    !sameComputer() -> "Pairing changed. Check backup on your computer."
                    savedId == null -> "Couldn’t save the key. Try again or save it on your computer."
                    else -> "Key saved here. Your computer hasn’t confirmed it. Try again or check your computer."
                }

            } finally {
                saving = false
            }
            if (sameComputer()) store.settingsModel.refresh()
        }
    }
}

/** Keeps the computer's recovery key on this phone by itself, so nobody has to save one. Silent: whatever fails is asked
 * again the next time the app comes forward, as the computer tells it until this phone confirms. */
internal suspend fun App.keepRecoveryKey() {
    val api = store.api() ?: return
    keepRecoveryKey(
        sameComputer = { store.pairing.load()?.pairingId == api.pairingId },
        ask = { api.askForRecoveryKey() },
        keep = { secret -> withContext(Dispatchers.IO) { store.backupKeys.keep(secret, place = "Your computer") } },
        confirm = { api.saidBackupKeyKept(it) },
    )
}

internal suspend fun keepRecoveryKey(
    sameComputer: () -> Boolean,
    ask: suspend () -> String?,
    keep: suspend (String) -> Boolean,
    confirm: suspend (String) -> Unit,
) {
    try {
        val secret = ask()
        if (secret.isNullOrBlank() || !sameComputer() || !keep(secret) || !sameComputer()) return
        confirm(BackupKeys.idOf(secret))
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        // Asked again when the app next comes forward.
    }
}

/** A retry sends only the stored key ID. A lost reply can prove absence of a pending key, not who confirmed it. */
internal suspend fun confirmBackupStorage(
    savedId: String?,
    sameComputer: () -> Boolean,
    start: suspend () -> String,
    keep: suspend (String) -> Boolean,
    stored: (String) -> Unit,
    confirm: suspend (String) -> Unit,
    pending: suspend () -> Boolean,
): Boolean {
    check(sameComputer())
    val id = savedId ?: run {
        val secret = start()
        check(secret.isNotBlank() && sameComputer() && keep(secret))
        BackupKeys.idOf(secret).also(stored)
    }
    check(sameComputer())
    try {
        confirm(id)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        if (!sameComputer() || pending() || !sameComputer()) throw error
        return false
    }
    check(sameComputer())
    return true
}
