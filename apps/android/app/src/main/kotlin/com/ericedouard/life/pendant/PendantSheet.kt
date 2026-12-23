package com.ericedouard.life.pendant

import android.text.format.DateUtils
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
import com.ericedouard.life.SCAN_MILLIS
import com.ericedouard.life.nearbyOmis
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
fun PendantSheet(
    status: PendantStatus, voiceServer: String?, store: PendantStore,
    sendHere: (unlinked: Boolean) -> Unit, sync: (Boolean) -> Unit,
) {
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
        Line("Queue", if (status.waiting.here > 0) brand.ai else brand.ok, "${status.waiting.here} records")
        Line("Voice server", if (voiceServer != null) brand.ok else brand.muted, voiceServer ?: "Not paired")
    }
    LeftBehind("${status.waiting.unclaimed} records on this phone aren’t linked to a computer. They stay here until you choose.",
        status.waiting.unclaimed, status.claiming, voiceServer?.let { "Send them to $it" }) { sendHere(true) }
    LeftBehind("${status.waiting.elsewhere} records are for another computer. They go there when you pair with it again.",
        status.waiting.elsewhere, status.claiming, voiceServer?.let { "Send them to $it instead" }) { sendHere(false) }
    val context = LocalContext.current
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
            }
        }
        if (scanning) BasicText("Looking for your Omi…", style = title(brand.muted))
        else Pill("Scan again", primary = false, Modifier.fillMaxWidth()) { scanning = true }
    }
    Pill(if (status.syncing) "Stop syncing" else "Start syncing", primary = !status.syncing, Modifier.fillMaxWidth()) {
        sync(!status.syncing)
    }
}

/** Records that go nowhere by themselves, and the one tap that sends them to the computer it names. */
@Composable
private fun LeftBehind(words: String, records: Long, claiming: Boolean, action: String?, send: () -> Unit) {
    if (records == 0L) return
    val brand = Brand.current
    BasicText(words, style = small(brand.muted))
    if (claiming) BasicText("Waiting for the sync under way to finish…", style = small(brand.muted))
    else if (action != null) Pill(action, primary = false, Modifier.fillMaxWidth(), onClick = send)
}

fun recorderTone(status: PendantStatus, brand: Brand) = when {
    status.uploadError != null -> brand.flag
    status.recorderConnected || status.syncing -> brand.ok
    else -> brand.muted
}
