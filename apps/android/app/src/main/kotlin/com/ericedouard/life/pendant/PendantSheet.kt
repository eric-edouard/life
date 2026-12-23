package com.ericedouard.life.pendant

import android.text.format.DateUtils
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.ericedouard.life.onboarding.OpenSettings
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Line
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.small

/** The Omi: what the last drain did, the last upload, the queue, and the sync switch. */
@Composable
fun PendantSheet(status: PendantStatus, pairing: PairingStatus, store: PendantStore, sync: SyncSwitch, set: (Boolean) -> Unit) {
    val brand = Brand.current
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
        Line("Queue", if (status.queued > 0) brand.ai else brand.ok, "${status.queued} records", isCount = true)
        Line("Voice server", if (pairing.server != null) brand.ok else brand.muted, pairing.words(Half.Voice))
    }
    var hasOmi by remember { mutableStateOf(store.recorder != null) }
    if (status.syncing && !hasOmi) OmiPicker(sync) { hasOmi = true }
    if (!status.syncing && sync.isRefused) return OpenSettings("nearby devices")
    Pill(if (status.syncing) "Stop syncing" else "Start syncing", primary = !status.syncing, Modifier.fillMaxWidth()) {
        set(!status.syncing)
    }
}

fun recorderTone(status: PendantStatus, brand: Brand) = when {
    status.uploadError != null -> brand.flag
    status.recorderConnected || status.syncing -> brand.ok
    else -> brand.muted
}
