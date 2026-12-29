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
import com.ericedouard.life.App
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.SecureWindow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Only this explicit Settings visit can opt into phone custody. Never retain the key in UI state. */
@Composable
internal fun PhoneBackup(app: App, canStart: Boolean) {
    val store = app.store
    val pairingId = store.pairing.load()?.pairingId ?: return
    val scope = rememberCoroutineScope()
    var offer by remember(pairingId) { mutableStateOf<HostBackup?>(null) }
    var selected by remember(pairingId) { mutableStateOf<String?>(null) }
    var saving by remember(pairingId) { mutableStateOf(false) }
    var message by remember(pairingId) { mutableStateOf<String?>(null) }
    var confirmed by remember(pairingId) { mutableStateOf(false) }
    var savedId by remember(pairingId) { mutableStateOf<String?>(null) }
    LaunchedEffect(pairingId) {
        offer = runCatching { store.api()?.takeIf { it.pairingId == pairingId }?.readHostBackup() }.getOrNull()
    }

    message?.let { Said(it) }
    key(savedId) { BackupKeyRows(store.backupKeys, store.ownerPrompt::check) }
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
    Pill(label, primary = true, Modifier.fillMaxWidth()) {
        if (saving) return@Pill
        saving = true
        message = null
        scope.launch {
            fun sameComputer() = store.pairing.load()?.pairingId == pairingId
            try {
                val api = store.api()?.takeIf { it.pairingId == pairingId } ?: error("Pairing changed")
                val id = savedId ?: run {
                    val secret = api.startHostBackup(target.path)
                    val saved = withContext(Dispatchers.IO) {
                        sameComputer() && store.backupKeys.keep(secret, place = target.name)
                    }
                    check(saved)
                    BackupKeys.idOf(secret).also { savedId = it }
                }
                check(sameComputer())
                api.saidBackupKeyKept(id)
                check(sameComputer())
                confirmed = true
                message = "Key saved on this phone and confirmed by your computer."
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                val refreshed = runCatching { store.api()?.takeIf { it.pairingId == pairingId }?.readHostBackup() }.getOrNull()
                if (refreshed != null) offer = refreshed
                message = when {
                    !sameComputer() -> "Pairing changed. Check backup on your computer."
                    savedId == null -> "Couldn’t save the key. Try again or save it on your computer."
                    refreshed?.isKeyUnsaved == false -> "Key saved on this phone. Your computer has no pending key."
                    else -> "Key saved here. Your computer hasn’t confirmed it. Try again or check your computer."
                }

            } finally {
                saving = false
            }
            if (sameComputer()) store.settingsModel.refresh()
        }
    }
}
