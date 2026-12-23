package com.ericedouard.life.pendant

import android.text.format.DateUtils
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Line
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.withTimeoutOrNull

/** The Omi: what the last drain did, the last upload, the queue, and the sync switch. */
@Composable
fun PendantSheet(status: PendantStatus, pairing: PairingStatus, store: PendantStore, sync: (Boolean) -> Unit) {
    val brand = Brand.current
    BasicText("Recorder", style = title(brand.ink))
    BasicText(
        "Say “Hey Life” and make a request with your Omi. Life can reply after the recording syncs and is transcribed. Android doesn’t give instant feedback yet.",
        style = small(brand.muted),
    )
    Panel {
        Line("Recorder", recorderTone(status, brand), if (status.syncing) status.recorder else "Sync off")
        Line(
            "Last upload",
            if (status.uploadError != null) brand.flag else if (status.lastUpload != null) brand.ok else brand.muted,
            status.uploadError
                ?: status.lastUpload?.let { DateUtils.getRelativeTimeSpanString(it).toString() }
                ?: "None yet",
        )
        Line("Queue", if (status.queued > 0) brand.ai else brand.ok, "${status.queued} records")
        Line("Voice server", if (pairing.server != null) brand.ok else brand.muted, pairing.words(Half.Voice))
    }
    val context = LocalContext.current
    val confirm = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) {}
    var saved by remember { mutableStateOf(store.recorder) }
    if (status.syncing && saved == null) {
        var devices by remember { mutableStateOf(setOf<String>()) }
        var scanning by remember { mutableStateOf(true) }
        LaunchedEffect(scanning) {
            if (scanning) {
                devices = emptySet()
                withTimeoutOrNull(SCAN_MILLIS) {
                    nearbyOmis(context).catch { }.collect { devices += it.address }
                }
                scanning = false
            }
        }
        devices.forEach { address ->
            Pill("Use Omi $address", primary = false, Modifier.fillMaxWidth()) {
                store.recorder = address
                saved = address
                PendantPresence.watch(context, address) { confirm.launch(IntentSenderRequest.Builder(it).build()) }
            }
        }
        if (scanning) BasicText("Looking for your Omi…", style = title(brand.muted))
        else Pill("Scan again", primary = false, Modifier.fillMaxWidth()) { scanning = true }
    }
    Pill(if (status.syncing) "Stop syncing" else "Start syncing", primary = !status.syncing, Modifier.fillMaxWidth()) {
        sync(!status.syncing)
    }
}

fun recorderTone(status: PendantStatus, brand: Brand) = when {
    status.uploadError != null -> brand.flag
    status.recorderConnected || status.syncing -> brand.ok
    else -> brand.muted
}
