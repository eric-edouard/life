package com.ericedouard.life.pendant

import android.content.Context
import android.text.format.DateFormat
import android.text.format.DateUtils
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Switch
import androidx.compose.runtime.Composable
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
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.pendant.BatteryLife.millisLeft
import com.ericedouard.life.settings.phone.JustHeardSection
import com.ericedouard.life.settings.phone.LatestTurns
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Line
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import java.util.Date

/** The Omi: its state in one line, each problem with what to do, then its battery, what waits, and the sync switch. */
@Composable
fun PendantSheet(
    reading: PendantReading, status: PendantStatus, isSyncOn: Boolean, pairing: PairingStatus, store: PendantStore, now: Long,
    setSync: (Boolean) -> Unit, syncNow: () -> Unit, fix: (PendantFix) -> Unit, pair: () -> Unit, replace: () -> Unit,
    pendantState: PendantState = PendantState.Paired,
    noPendant: () -> Unit = {},
    forget: () -> Unit = {},
    update: OmiUpdateStep = OmiUpdateStep.None, updateNow: (acceptsLoss: Boolean) -> Unit = {},
) {
    val brand = Brand.current
    val context = LocalContext.current
    val offer = store.updateOffer(status.omi)
    val updateCard = @Composable { OmiUpdateCard(update, offer, status.omi, isBehind = status.catchUp != null, updateNow, lookAgain = syncNow) }
    // Until it ends, nothing else about the pendant is his to do, and what is known of it is from before.
    if (update.isRunning) return updateCard()
    BasicText(
        reading.line.words { moment(context, it) }, Modifier.semantics { heading(); liveRegion = LiveRegionMode.Polite },
        style = title(brand.ink),
    )
    status.catchUp?.let { CatchUpLine(it, now, status.recordMillis) }
    // An Omi too old to sync: the update's card says it, with what to do.
    val isTooOld = offer != null && status.failure is CopyFailure.TooOld
    for (problem in reading.problems.filterNot { isTooOld && it == PendantProblem.Copy(status.failure!!) }) {
        Panel {
            BasicText(problem.means, style = body(brand.muted))
            BasicText(problem.todo, style = heading(brand.ink))
            PendantLight.hint(problem, store.kind)?.let { BasicText(it, style = small(brand.muted)) }
            problem.fix?.let { Pill(it.label, primary = true, Modifier.fillMaxWidth()) { fix(it) } }
        }
    }
    if (reading.line == PendantReading.Line.NoPendant) {
        Said("Life copies what your pendant recorded to this phone, then to your computer.")
        if (status.queued > 0 || status.uploadError != null) {
            Panel {
                Line("Waiting to upload", if (status.queued > 0) brand.ai else brand.ok, if (status.queued > 0) audioWords(status.queued, status.recordMillis) else "Nothing", isCount = status.queued > 0)
                Line(
                    "Last upload",
                    if (status.uploadError != null) brand.flag else if (status.lastUpload != null) brand.ok else brand.muted,
                    status.uploadError ?: status.lastUpload?.let { moment(context, it) } ?: "None yet",
                )
                if (!isSyncOn && !store.uploadAfterForget && status.queued > 0) {
                    SwitchRow("Sync with this phone", isOn = false, change = setSync)
                }
            }
        }
        Wide("Pair a pendant", primary = true, pair)
        if (pendantState == PendantState.Undecided) Wide("I don’t use one", primary = false, noPendant)
        if (isSyncOn) SwitchRow("Sync with this phone", isOn = true, change = setSync)
        return
    }
    if (isSyncOn) updateCard()
    if (status.catchUp != null && store.kind == PendantKind.Omi && OmiFirmware.freesOnDelivery(status.omi.firmware)) {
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
        Line("Waiting to upload", if (status.queued > 0) brand.ai else brand.ok, if (status.queued > 0) audioWords(status.queued, status.recordMillis) else "Nothing", isCount = status.queued > 0)
        Line(
            "Last upload",
            if (status.uploadError != null) brand.flag else if (status.lastUpload != null) brand.ok else brand.muted,
            status.uploadError ?: status.lastUpload?.let { moment(context, it) } ?: "None yet",
        )
        if (status.awaitsNextPage) BasicText(AWAITS_NEXT_PAGE, style = small(brand.muted))
        Line("Voice service", if (pairing.server != null) brand.ok else brand.muted, pairing.words(Half.Voice))
    }
    if (store.kind == PendantKind.Limitless && status.link.isUp) {
        RecordingRow(status.recording) { store.recordingAsked.trySend(it) }
    }
    SwitchRow("Sync with this phone", isSyncOn, change = setSync)
    Firmware(status.omi, store.kind)
    LightGuide(store.kind)
    Pill("Replace pendant", primary = false, onClick = replace)
    Pill("Forget pendant", primary = false, onClick = forget)
    BasicText(
        "Say “Hey Life” and make a request with your pendant. Life can reply after the recording syncs and is transcribed. Android doesn’t give instant feedback yet.",
        style = small(brand.muted),
    )
}

/** Shared reported-pendant view when another paired phone holds the pendant. */
@Composable
fun ReportedPendantSheet(
    reported: ReportedPendant,
    now: Long,
    heyLife: String?,
    outOfReachReason: OutOfReachReason?,
    hasNoPendant: Boolean,
    latest: LatestTurns?,
    pairHere: () -> Unit,
) {
    val brand = Brand.current
    val context = LocalContext.current
    val is24Hour = DateFormat.is24HourFormat(context)
    val facts = reported.facts(now, isHostAway = outOfReachReason != null)
    val stateText = ReportedPendant.stateLine(facts, now, is24Hour = is24Hour)
    BasicText(
        stateText,
        Modifier.semantics { heading(); liveRegion = LiveRegionMode.Polite },
        style = title(brand.ink),
    )
    if (outOfReachReason != null) {
        BasicText(outOfReachReason.shortLine, style = small(brand.muted))
    }
    BasicText(
        if (hasNoPendant) reported.stillLinkedLine(ReportedPendant.Viewer.Android)
        else reported.linkedLine(ReportedPendant.Viewer.Android),
        style = body(brand.muted),
    )
    Panel {
        val batteryText = facts.battery?.let { pct ->
            when {
                !facts.isBatteryCurrent -> "$pct% ${ReportedPendant.whenPhrase(facts.batteryAtMillis, now, is24Hour = is24Hour)}"
                facts.isCharging -> "$pct%, charging"
                else -> "$pct%"
            }
        } ?: "Unknown"
        val batteryColor = when {
            facts.isCharging -> brand.ok
            facts.isLow -> brand.flag
            else -> brand.muted
        }
        Line("Battery", batteryColor, batteryText)
        if (facts.isLow) BasicText("Charge it soon.", style = heading(brand.flag))
        if (heyLife != null) {
            Line("Hey Life", brand.muted, heyLife)
        }
    }
    ReportedPendant.pairHereTitle(ReportedPendant.Viewer.Android)?.let { title ->
        Wide(title, primary = false, pairHere)
    }
    if (latest != null) {
        JustHeardSection(latest, formatTime = { ms -> moment(context, ms) })
    }
}

@Composable
private fun CatchUpLine(catchUp: CatchUp, now: Long, recordMillis: Long) {
    val brand = Brand.current
    LinearProgressIndicator({ catchUp.done }, Modifier.fillMaxWidth(), color = brand.ink, trackColor = brand.tint)
    BasicText(catchUpWords(catchUp, now, recordMillis), style = small(brand.muted))
}

/** Moves at his tap, and says it isn't done until the pendant confirms. */
@Composable
private fun RecordingRow(state: RecordingState, ask: (Boolean) -> Unit) = when (state) {
    is RecordingState.Asked -> SwitchRow(if (state.toRecord) "Resuming…" else "Pausing…", state.toRecord, isEnabled = false, change = ask)
    is RecordingState.Failed -> SwitchRow("Recording", !state.toRecord, change = ask)
    // It hasn’t said since it connected.
    RecordingState.Unknown -> SwitchRow("Recording, not confirmed", isOn = true, change = ask)
    else -> SwitchRow("Recording", state !is RecordingState.Paused, change = ask)
}

@Composable
private fun SwitchRow(title: String, isOn: Boolean, isEnabled: Boolean = true, change: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().toggleable(isOn, enabled = isEnabled, role = Role.Switch, onValueChange = change).heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(title, Modifier.weight(1f).padding(end = 16.dp), style = body(Brand.current.ink))
        // The row is the switch.
        Switch(checked = isOn, onCheckedChange = null, enabled = isEnabled)
    }
}

@Composable
private fun Firmware(omi: OmiFacts, kind: PendantKind) {
    val brand = Brand.current
    val version = OmiFirmware.words(omi.firmware) ?: return
    BasicText("${kind.label} firmware $version", style = small(brand.muted))
    if (kind != PendantKind.Omi || !OmiFirmware.cantUpdateWirelessly(omi.model, omi.firmware)) return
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

/** Paused, silent or lost, it may take long: he sees why nothing goes. */
internal const val AWAITS_NEXT_PAGE = "Some of it waits for your pendant’s next recording. Only that tells Life when it was recorded."

private const val BATTERY_LOW = 20

private fun batteryTone(omi: OmiFacts, brand: Brand) = when {
    omi.isCharging == true -> brand.ok
    (omi.battery ?: 100) <= BATTERY_LOW -> brand.flag
    else -> brand.muted
}

internal fun PendantReading.Line.words(clock: (Long) -> String): String = when (this) {
    PendantReading.Line.NoPendant -> "No pendant"
    PendantReading.Line.SyncOff -> "Sync is off"
    PendantReading.Line.Checking -> "Not synced yet"
    is PendantReading.Line.Syncing -> "Syncing, $percent%"
    is PendantReading.Line.SyncedAt -> "Synced to this phone at ${clock(at).keptTogether()}"
    PendantReading.Line.OutOfRange -> "Out of range"
    PendantReading.Line.NotConnected -> "Not connected"
    PendantReading.Line.Full -> "Full"
    PendantReading.Line.Paused -> "Paused"
}

/** "9:41 AM" never leaves its AM alone on a line. */
private fun String.keptTogether() = if (' ' in this) substringBeforeLast(' ') + '\u00A0' + substringAfterLast(' ') else this

internal fun catchUpWords(catchUp: CatchUp, now: Long, recordMillis: Long = OmiRecord.MILLIS): String {
    if (catchUp.left * recordMillis < 60_000) return "Almost caught up."
    val left = "${audioWords(catchUp.left, recordMillis)} of audio left on your pendant"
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

internal const val BATTERY_FRESH_MILLIS = 15 * 60_000L

/** How much audio `records` hold: "40 sec", "12 min", "1 hr 5 min". */
internal fun audioWords(records: Long, recordMillis: Long = OmiRecord.MILLIS): String {
    val seconds = records * recordMillis / 1_000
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
internal fun moment(context: Context, at: Long): String {
    val hour = DateFormat.getTimeFormat(context).format(Date(at))
    return if (DateUtils.isToday(at)) hour else "$hour, ${DateFormat.getMediumDateFormat(context).format(Date(at))}"
}
