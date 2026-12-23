package com.ericedouard.life.pendant

import android.content.Context
import android.text.format.DateFormat
import android.text.format.DateUtils
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Switch
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.pendant.BatteryLife.millisLeft
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Line
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import java.util.Date
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.withTimeoutOrNull

/** The Omi: its state in one line, each problem with what to do, then its battery, what waits, and the sync switch. */
@Composable
fun PendantSheet(
    reading: PendantReading, status: PendantStatus, isSyncOn: Boolean, pairing: PairingStatus, store: PendantStore, now: Long,
    setSync: (Boolean) -> Unit, syncNow: () -> Unit, fix: (PendantFix) -> Unit,
) {
    val brand = Brand.current
    val context = LocalContext.current
    BasicText(
        reading.line.words { moment(context, it) }, Modifier.semantics { heading(); liveRegion = LiveRegionMode.Polite },
        style = title(brand.ink),
    )
    status.catchUp?.let { CatchUpLine(it, now) }
    for (problem in reading.problems) {
        Panel {
            BasicText(problem.means, style = body(brand.muted))
            BasicText(problem.todo, style = heading(brand.ink))
            problem.fix?.let { Pill(it.label, primary = true, Modifier.fillMaxWidth()) { fix(it) } }
        }
    }
    if (reading.line == PendantReading.Line.NoPendant) {
        if (isSyncOn) {
            // A scan hears nothing until its problem above is over, and starts anew then.
            if (reading.problems.isEmpty()) OmiChoice(store)
            SyncRow(isOn = true, setSync)
        } else {
            BasicText("Life copies what your Omi recorded to this phone, then to your computer.", style = body(brand.muted))
            Pill("Pair a pendant", primary = true, Modifier.fillMaxWidth()) { setSync(true) }
        }
        return
    }
    if (status.catchUp != null && OmiFirmware.freesOnDelivery(status.omi.firmware)) {
        BasicText(
            "This Omi erases audio as it sends it. Keep it near your phone, with the phone on, until this ends.", style = small(brand.muted),
        )
    }
    if (status.link == PendantLink.Resting && reading.problems.isEmpty()) {
        BasicText("A steady red light is normal between syncs off the charger.", style = small(brand.muted))
    }
    if (isSyncOn && status.catchUp == null && reading.problems.none { it.fix != null }) {
        Pill("Sync now", primary = false, Modifier.fillMaxWidth(), onClick = syncNow)
    }
    val batterySteps = remember(status.omi.batteryAt) { store.batterySteps }
    Panel {
        status.omi.battery?.let {
            Line("Battery", batteryTone(status.omi, brand), batteryWords(status.omi, batterySteps.millisLeft(it, now), now) { at -> moment(context, at) })
        }
        val lastRecordAt = store.lastRecordAt
        // A first copy that stopped halfway brought some all the same: what waits says it.
        if (lastRecordAt > 0 || status.queued == 0L) Line("Last recording", brand.muted, if (lastRecordAt > 0) moment(context, lastRecordAt) else "None yet")
        Line("Waiting to upload", if (status.queued > 0) brand.ai else brand.ok, if (status.queued > 0) audioWords(status.queued) else "Nothing", isCount = status.queued > 0)
        Line(
            "Last upload",
            if (status.uploadError != null) brand.flag else if (status.lastUpload != null) brand.ok else brand.muted,
            status.uploadError ?: status.lastUpload?.let { moment(context, it) } ?: "None yet",
        )
        Line("Voice server", if (pairing.server != null) brand.ok else brand.muted, pairing.words(Half.Voice))
    }
    SyncRow(isSyncOn, setSync)
    Firmware(status.omi)
    BasicText(
        "Say “Hey Life” and make a request with your Omi. Life can reply after the recording syncs and is transcribed. Android doesn’t give instant feedback yet.",
        style = small(brand.muted),
    )
}

@Composable
private fun CatchUpLine(catchUp: CatchUp, now: Long) {
    val brand = Brand.current
    LinearProgressIndicator({ catchUp.done }, Modifier.fillMaxWidth(), color = brand.ink, trackColor = brand.tint)
    BasicText(catchUpWords(catchUp, now), style = small(brand.muted))
}

@Composable
private fun SyncRow(isOn: Boolean, setSync: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().toggleable(isOn, role = Role.Switch, onValueChange = setSync).heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText("Sync with this phone", Modifier.weight(1f).padding(end = 16.dp), style = body(Brand.current.ink))
        // The row is the switch.
        Switch(checked = isOn, onCheckedChange = null)
    }
}

@Composable
private fun Firmware(omi: OmiFacts) {
    val brand = Brand.current
    val version = OmiFirmware.words(omi.firmware) ?: return
    BasicText("Omi firmware $version", style = small(brand.muted))
    if (!OmiFirmware.cantUpdateWirelessly(omi.model, omi.firmware)) return
    var isOpen by remember { mutableStateOf(false) }
    Pill("Why updates are off", primary = false) { isOpen = !isOpen }
    if (isOpen) {
        BasicText(
            "Recording and sync still work. Some Omis on this version can’t install an update when they restart, and Life can’t tell which ones. " +
                "Ask Omi support about service or replacement, at help@omi.me. Include your model (CV1) and firmware $version.",
            style = small(brand.muted),
        )
    }
}

/** He picks his Omi from those in range. */
@Composable
private fun OmiChoice(store: PendantStore) {
    val context = LocalContext.current
    val confirm = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) {}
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
            PendantPresence.watch(context, address) { confirm.launch(IntentSenderRequest.Builder(it).build()) }
        }
    }
    if (scanning) BasicText("Looking for your Omi…", style = body(Brand.current.muted))
    else Pill("Scan again", primary = false, Modifier.fillMaxWidth()) { scanning = true }
}

fun recorderTone(status: PendantStatus, brand: Brand) = when {
    status.needsHim -> brand.flag
    status.syncing -> brand.ok
    else -> brand.muted
}

private const val BATTERY_LOW = 20

private fun batteryTone(omi: OmiFacts, brand: Brand) = when {
    omi.isCharging == true -> brand.ok
    (omi.battery ?: 100) <= BATTERY_LOW -> brand.flag
    else -> brand.muted
}

internal fun PendantReading.Line.words(clock: (Long) -> String): String = when (this) {
    PendantReading.Line.NoPendant -> "No pendant"
    PendantReading.Line.SyncOff -> "Sync is off"
    PendantReading.Line.Checking -> "Looking for your Omi"
    is PendantReading.Line.Syncing -> "Syncing, $percent%"
    is PendantReading.Line.SyncedAt -> "Synced to this phone at ${clock(at).keptTogether()}"
    PendantReading.Line.OutOfRange -> "Out of range"
    PendantReading.Line.NotConnected -> "Not connected"
    PendantReading.Line.Full -> "Full"
}

/** "9:41 AM" never leaves its AM alone on a line. */
private fun String.keptTogether() = if (' ' in this) substringBeforeLast(' ') + '\u00A0' + substringAfterLast(' ') else this

internal fun catchUpWords(catchUp: CatchUp, now: Long): String {
    if (catchUp.left * OmiRecord.MILLIS < 60_000) return "Almost caught up."
    val left = "${audioWords(catchUp.left)} of audio left on your pendant"
    return catchUp.millisLeft(now)?.let { "$left, about ${roughWords(it)} to catch up." } ?: "$left."
}

/** A reading a few copies old is no longer said as now, and tells no time left. */
internal fun batteryWords(omi: OmiFacts, millisLeft: Long?, now: Long, clock: (Long) -> String): String {
    val level = "${omi.battery}%"
    return when {
        now - omi.batteryAt > BATTERY_FRESH_MILLIS -> "$level at ${clock(omi.batteryAt)}"
        omi.isCharging == true -> "$level, charging"
        millisLeft != null -> "$level, about ${roughWords(millisLeft)} left"
        else -> level
    }
}

private const val BATTERY_FRESH_MILLIS = 15 * 60_000L

/** How much audio `records` hold: "40 sec", "12 min", "1 hr 5 min". */
internal fun audioWords(records: Long): String {
    val seconds = records * OmiRecord.MILLIS / 1_000
    val minutes = seconds / 60
    return when {
        seconds < 60 -> "${maxOf(seconds, 1)} sec"
        minutes < 60 -> "$minutes min"
        minutes % 60 == 0L -> "${minutes / 60} hr"
        else -> "${minutes / 60} hr ${minutes % 60} min"
    }
}

/** An estimate, never finer than it is. */
internal fun roughWords(millis: Long): String {
    val minutes = maxOf(millis / 60_000, 1)
    return when {
        minutes < 60 -> "$minutes min"
        minutes < 2 * 24 * 60 -> "${minutes / 60} hr"
        else -> "${minutes / (24 * 60)} days"
    }
}

/** The hour, and the day when it isn't today. */
private fun moment(context: Context, at: Long): String {
    val hour = DateFormat.getTimeFormat(context).format(Date(at))
    return if (DateUtils.isToday(at)) hour else "$hour, ${DateFormat.getMediumDateFormat(context).format(Date(at))}"
}
