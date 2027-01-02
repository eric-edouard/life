package com.ericedouard.life.pendant

import android.content.Context
import android.text.format.DateFormat
import android.text.format.DateUtils
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.pendant.BatteryLife.millisLeft
import com.ericedouard.life.settings.phone.JustHeardSection
import com.ericedouard.life.settings.phone.LatestTurns
import com.ericedouard.life.settings.phone.PendantPicture
import com.ericedouard.life.settings.SwitchRow as SettingSwitchRow
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Line
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.SectionHeading
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.headline
import com.ericedouard.life.ui.small
import java.util.Date

/** The pendant with its state as the page's large words, the same here and when another phone holds it. */
@Composable
private fun PendantHead(words: String, isOn: Boolean, isSquare: Boolean) =
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        PendantPicture(if (isOn) 1f else 0f, isSquare)
        BasicText(
            words, Modifier.semantics { heading(); liveRegion = LiveRegionMode.Polite },
            style = headline(Brand.current.ink).copy(textAlign = TextAlign.Center),
        )
    }

/** What is known of it, in the room of its `lines`, then the one thing to do in a room of its own: neither moves what is below as it changes. */
@Composable
private fun FactsAndAction(lines: Int = 3, facts: @Composable () -> Unit, action: (@Composable () -> Unit)?) {
    Box(Modifier.fillMaxWidth(), Alignment.TopCenter) {
        Column(Modifier.clearAndSetSemantics {}, Arrangement.spacedBy(4.dp)) { repeat(lines) { Fact("") } }
        Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally) { facts() }
    }
    action?.let { Box(Modifier.fillMaxWidth().heightIn(min = ACTION_ROOM), Alignment.Center) { it() } }
}

private val ACTION_ROOM = 56.dp

@Composable
private fun Fact(words: String, color: Color = Brand.current.muted) =
    BasicText(words, style = body(color).copy(textAlign = TextAlign.Center))

@Composable
private fun ProblemPanel(problem: PendantProblem, kind: PendantKind, fix: (PendantFix) -> Unit) = Panel {
    BasicText(problem.means, style = body(Brand.current.muted))
    BasicText(problem.todo, style = heading(Brand.current.ink))
    PendantLight.hint(problem, kind)?.let { BasicText(it, style = small(Brand.current.muted)) }
    problem.fix?.let { Pill(it.label, primary = true, Modifier.fillMaxWidth()) { fix(it) } }
}

/** The pendant this phone holds: its state, each problem with what to do, what waits, its settings, then what was just heard. */
@Composable
fun PendantSheet(
    reading: PendantReading, status: PendantStatus, isSyncOn: Boolean, pairing: PairingStatus, store: PendantStore, now: Long,
    setSync: (Boolean) -> Unit, syncNow: () -> Unit, fix: (PendantFix) -> Unit, pair: () -> Unit,
    pendantState: PendantState = PendantState.Paired,
    noPendant: () -> Unit = {},
    update: OmiUpdateStep = OmiUpdateStep.None, updateNow: (acceptsLoss: Boolean) -> Unit = {},
    latest: LatestTurns? = null,
    settings: @Composable () -> Unit = {},
) {
    val brand = Brand.current
    val context = LocalContext.current
    val offer = store.updateOffer(status.omi)
    val updateCard = @Composable { OmiUpdateCard(update, offer, status.omi, isBehind = status.catchUp != null, updateNow, lookAgain = syncNow) }
    // Until it ends, nothing else about the pendant is his to do, and what is known of it is from before.
    if (update.isRunning) return updateCard()
    PendantHead(
        // One line: when it synced is said under it.
        if (reading.line is PendantReading.Line.SyncedAt) "Synced" else reading.line.words { moment(context, it) },
        // Lit only while it is known to record.
        isOn = status.link.isUp && status.recording == RecordingState.Recording,
        isSquare = store.kind == PendantKind.Limitless,
    )
    // An Omi too old to sync: the update's card says it, with what to do.
    val isTooOld = offer != null && status.failure is CopyFailure.TooOld
    val problems = reading.problems.filterNot { isTooOld && it == PendantProblem.Copy(status.failure!!) }
    if (reading.line == PendantReading.Line.NoPendant) {
        for (problem in problems) ProblemPanel(problem, store.kind, fix)
        BasicText(
            "Life copies what your pendant recorded to this phone, then to your computer.",
            Modifier.fillMaxWidth(), style = body(brand.muted).copy(textAlign = TextAlign.Center),
        )
        if (status.queued > 0 || status.uploadError != null) {
            Panel {
                Line("Waiting to upload", if (status.queued > 0) brand.ai else brand.ok, if (status.queued > 0) audioWords(status.queued, status.recordMillis) else "Nothing", isCount = status.queued > 0)
                Line(
                    "Last upload",
                    if (status.uploadError != null) brand.flag else if (status.lastUpload != null) brand.ok else brand.muted,
                    status.uploadError ?: status.lastUpload?.let { moment(context, it) } ?: "None yet",
                )
                if (!isSyncOn && !store.uploadAfterForget && status.queued > 0) {
                    SwitchRow("Pendant sync", isOn = false, change = setSync)
                }
            }
        }
        Wide("Pair a pendant", primary = true, pair)
        if (pendantState == PendantState.Undecided) Wide("I don’t use one", primary = false, noPendant)
        if (isSyncOn) SwitchRow("Pendant sync", isOn = true, change = setSync)
        settings()
        return
    }
    val problem = problems.firstOrNull()
    val hasSwitch = store.kind == PendantKind.Limitless && status.link.isUp
    val asksForSwitch = hasSwitch && problem is PendantProblem.RecordingUnconfirmed
    val batterySteps = remember(status.omi.batteryAt) { store.batterySteps }
    FactsAndAction(
        // An Omi's light takes one more to explain.
        lines = if (store.kind == PendantKind.Omi) 4 else 3,
        facts = {
            val catchUp = status.catchUp
            if (problem != null) {
                Fact(problem.means)
                // Without a button, what to do stands in the button's place.
                if (problem.fix != null || asksForSwitch) Fact(problem.todo, brand.ink)
                PendantLight.hint(problem, store.kind)?.let { Fact(it) }
            } else if (catchUp != null) {
                CatchUpLine(catchUp, now, status.recordMillis)
            }
            if (reading.line is PendantReading.Line.SyncedAt) Fact("To this phone at ${moment(context, reading.line.at).keptTogether()}")
            status.omi.battery?.let {
                val words = batteryWords(status.omi, batterySteps.millisLeft(it, now), now) { at -> moment(context, at) }
                Fact("Battery $words", if (batteryTone(status.omi, brand) == brand.flag) brand.flag else brand.muted)
            }
        },
        // With nothing else wrong, the update right below is the one thing to do.
        action = if (isTooOld && isSyncOn && problem == null) null else ({
            val fixNow = problem?.fix
            when {
                fixNow != null -> Pill(fixNow.label, primary = true, Modifier.fillMaxWidth()) { fix(fixNow) }
                problem != null && !asksForSwitch -> BasicText(problem.todo, style = heading(brand.ink).copy(textAlign = TextAlign.Center))
                hasSwitch -> RecordingRow(status.recording) { store.recordingAsked.trySend(it) }
                isSyncOn && status.catchUp == null -> Pill("Sync now", primary = false, Modifier.fillMaxWidth(), onClick = syncNow)
            }
        }),
    )
    if (problem != null) status.catchUp?.let { CatchUpLine(it, now, status.recordMillis) }
    for (more in problems.drop(1)) ProblemPanel(more, store.kind, fix)
    if (isSyncOn) updateCard()
    if (store.kind == PendantKind.Omi && OmiFirmware.freesOnDelivery(status.omi.firmware)) {
        BasicText(
            "This Omi erases audio as it sends it. Keep it near your phone, with the phone on, while it syncs.", style = small(brand.muted),
        )
    }
    if (store.kind == PendantKind.Omi) {
        BasicText("A steady red light is normal between syncs off the charger.", style = small(brand.muted))
    }
    Panel {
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
    SwitchRow("Pendant sync", isSyncOn, change = setSync)
    Firmware(status.omi, store.kind)
    settings()
    // Last: it grows while he looks, and nothing above it moves.
    JustHeard(latest)
}

@Composable
private fun JustHeard(latest: LatestTurns?) {
    if (latest == null) return
    val context = LocalContext.current
    SectionHeading("Just heard")
    JustHeardSection(latest, formatTime = { ms -> moment(context, ms) })
}

/** Shared reported-pendant view when another paired phone holds the pendant. */
@Composable
fun ReportedPendantSheet(
    reported: ReportedPendant,
    now: Long,
    outOfReachReason: OutOfReachReason?,
    hasNoPendant: Boolean,
    latest: LatestTurns?,
    pairHere: () -> Unit,
    /** "I don't use one", while he hasn't said. */
    noPendant: (() -> Unit)?,
    settings: @Composable () -> Unit,
) {
    val brand = Brand.current
    val context = LocalContext.current
    val is24Hour = DateFormat.is24HourFormat(context)
    val facts = reported.facts(now, isHostAway = outOfReachReason != null)
    val stateText = ReportedPendant.stateLine(facts, now, is24Hour = is24Hour)
    PendantHead(stateText, isOn = facts.isRecording == true, isSquare = false)
    FactsAndAction(
        facts = {
            Fact(
                if (hasNoPendant) reported.stillLinkedLine(ReportedPendant.Viewer.Android)
                else reported.linkedLine(ReportedPendant.Viewer.Android),
            )
            outOfReachReason?.let { Fact(it.shortLine) }
        },
        action = ReportedPendant.pairHereTitle(ReportedPendant.Viewer.Android)?.let { title -> { Wide(title, primary = false, pairHere) } },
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
    }
    settings()
    noPendant?.let { Wide("I don’t use one", primary = false, it) }
    JustHeard(latest)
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

/** The app's own switch row, from edge to edge of the page. */
@Composable
private fun SwitchRow(title: String, isOn: Boolean, isEnabled: Boolean = true, change: (Boolean) -> Unit) =
    SettingSwitchRow(title, isOn = isOn, isEnabled = isEnabled, isInset = false, set = change)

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
    val left = "${audioWords(catchUp.left, recordMillis)} of audio left."
    return catchUp.millisLeft(now)?.let { "$left Done in about ${roughWords(it)}." } ?: left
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
