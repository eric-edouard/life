package com.ericedouard.life.settings.privacy

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.CopyButton
import com.ericedouard.life.ui.SecureWindow
import com.ericedouard.life.ui.small
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * "Show backup key", for each backup this phone's Keystore holds (`BackupKeyRows.swift`, B238).
 * Asks the device owner first, needs no computer, holds `FLAG_SECURE` while revealed, and hides on background.
 * `keysKept` changes when this page kept another key: they are listed again. Another pairing starts over: nothing stays revealed.
 */
@Composable
internal fun BackupKeyRows(
    pairing: PairingStore,
    backupKeys: BackupKeys,
    checkOwner: suspend (String) -> OwnerCheck.Outcome,
    keysKept: Int,
) {
    val status by pairing.status.collectAsStateWithLifecycle()
    key(status.pairingId) { KeptKeys(backupKeys, checkOwner, keysKept) }
}

@Composable
private fun KeptKeys(
    backupKeys: BackupKeys,
    checkOwner: suspend (String) -> OwnerCheck.Outcome,
    keysKept: Int,
) {
    val activity = LocalActivity.current
    val scope = rememberCoroutineScope()
    val brand = Brand.current
    val kept = remember(keysKept) { backupKeys.list() }
    var shown by remember { mutableStateOf<Pair<String, String>?>(null) }
    var refused by remember { mutableStateOf<Pair<String, String>?>(null) }

    // Away from the app or under app switcher: hide revealed key immediately.
    LifecycleResumeEffect(Unit) {
        onPauseOrDispose { shown = null }
    }

    if (shown != null) {
        DisposableEffect(activity) {
            val release = SecureWindow.hold(activity?.window)
            onDispose { release() }
        }
    }

    if (kept.isEmpty()) return
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        kept.forEach { backup ->
            val active = shown?.takeIf { it.first == backup.id }
            if (active != null) {
                Row(
                    Modifier.fillMaxWidth()
                        .padding(horizontal = 16.dp)
                        .clip(RoundedCornerShape(Brand.block))
                        .background(brand.card)
                        .padding(16.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    BasicText(
                        active.second,
                        Modifier.weight(1f),
                        style = small(brand.ink).copy(fontFamily = Brand.mono),
                    )
                    CopyButton(active.second, "Copy backup key", isSecret = true)
                }
            } else {
                val dateWord = backup.keptAtMillis?.let {
                    DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)
                        .withZone(ZoneId.systemDefault())
                        .format(Instant.ofEpochMilli(it))
                }
                val detail = refused?.takeIf { it.first == backup.id }?.second
                    ?: listOfNotNull(backup.place, dateWord).joinToString(", ")
                SettingsRow("Show backup key", detail, isFlagged = refused?.first == backup.id) {
                    scope.launch {
                        val problem = backupKeys.reveal(backup.id, checkOwner) { shown = backup.id to it }
                        refused = problem?.let { backup.id to it }
                    }
                }
            }
        }
    }
}

/** Returns the reason the phone couldn’t show the key, if any. */
internal suspend fun BackupKeys.reveal(
    id: String,
    checkOwner: suspend (String) -> OwnerCheck.Outcome,
    show: (String) -> Unit,
): String? {
    if (checkOwner("Show your backup key") !is OwnerCheck.Outcome.Passed) return "Needs your fingerprint, face, or screen lock"
    currentCoroutineContext().ensureActive()
    val key = read(id) ?: return "This phone couldn’t read this key. Try again."
    show(key)
    return null
}
