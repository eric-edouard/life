package com.ericedouard.life.pendant

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.pendant.PendantPairing.Reason
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

data object PairPendantPage : Page {
    @Composable override fun Content(app: App) = PageFrame(app, "Pair a pendant") { padding ->
        ScrollingColumn(padding) { PairPendant(app, worn = null, leave = app.pages::back) }
    }
}

/** His pick, until the sync service has it: it outlives a turned screen. */
private var picking by mutableStateOf<Job?>(null)

/** What he picked, for what its light says, until the sync service has it. */
private var pickedKind by mutableStateOf<PendantKind?>(null)

/** Filters discovered pendants by the model selected in setup (`discoverPendant(kind:)` on iOS). */
fun matchesWornPendant(pendant: HeardPendant, worn: PendantKind?): Boolean =
    worn == null || pendant.kind == worn

/** Filters a list of discovered pendants to [worn], or returns all when [worn] is null. */
fun filterHeardPendants(heard: List<HeardPendant>, worn: PendantKind?): List<HeardPendant> =
    if (worn == null) heard else heard.filter { it.kind == worn }

/**
 * Pairing a pendant: look nearby, he picks his, and it is paired once it answered. Its first sync goes on by itself. `worn`: the
 * one he said he wears; `leave`: paired, or he stops.
 */
@Composable
fun PairPendant(app: App, worn: PendantKind?, leave: () -> Unit) {
    val store = app.store.pendant
    val status by store.status.collectAsStateWithLifecycle()
    val chosen by store.chosen.collectAsStateWithLifecycle()
    val isSyncOn by store.syncOn.collectAsStateWithLifecycle()
    val sync = LocalSyncSwitch.current
    val context = LocalContext.current
    val access = if (sync.access.needsSettings(isSyncOn)) NearbyAccess.Refused else sync.access
    val isBluetoothOn by remember { isBluetoothOn(context) }.collectAsStateWithLifecycle(true)

    var heard by remember { mutableStateOf(emptyList<HeardPendant>()) }
    var passedOver by remember { mutableStateOf(emptySet<String>()) }
    var isScanning by remember { mutableStateOf(true) }
    var scans by remember { mutableIntStateOf(0) }
    var isShown by remember { mutableStateOf(false) }
    val isPicked = picking != null || chosen != null
    val place = pendantPlace(app)
    // Kept as the page opens: news of the other phone never takes him out of a pairing under way.
    var isFreeing by rememberSaveable { mutableStateOf(chosen == null && place is ReportedPendant.Place.Elsewhere) }
    val mayScan = !isFreeing && access == NearbyAccess.Allowed && isBluetoothOn && !isPicked
    LaunchedEffect(scans, mayScan, worn) {
        if (!mayScan) return@LaunchedEffect
        heard = emptyList()
        isShown = false
        isScanning = true
        withTimeoutOrNull(SCAN_MILLIS) {
            nearbyPendants(context).catch { }.collect {
                if (matchesWornPendant(it, worn) && it.address !in passedOver) {
                    heard = heard.hearing(it, isShown)
                }
            }
        }
        isScanning = false
    }
    LaunchedEffect(scans, heard.isNotEmpty()) {
        if (heard.isEmpty()) return@LaunchedEffect
        // The closest first needs a moment to hear them all.
        delay(LISTENS_MILLIS)
        isShown = true
    }

    var hasGivenUp by remember { mutableStateOf(false) }
    LaunchedEffect(chosen, isBluetoothOn) {
        hasGivenUp = false
        if (chosen == null || !isBluetoothOn) return@LaunchedEffect
        delay(PendantPairing.GIVES_UP_MILLIS)
        hasGivenUp = true
    }

    val prompt = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) {}
    val state = pendantState(app)
    val pick: (HeardPendant) -> Unit = { pendant ->
        pickedKind = pendant.kind
        // Kept before it runs: it may end at once.
        app.store.scope.launch(start = CoroutineStart.LAZY) {
            try {
                // Android's own question first: an Omi already connected can't be found for it.
                PendantPresence.watch(context, pendant.kind, pendant.address) { prompt.launch(IntentSenderRequest.Builder(it).build()) }
                if (pendant.kind == PendantKind.Limitless) bond(context, pendant.address)
                sync.pair(pendant.kind, pendant.address)
            } finally {
                picking = null
            }
        }.also { picking = it }.start()
    }
    val letGo = {
        picking?.cancel()
        picking = null
        forgetPendant(context, app.store)
    }
    val again: () -> Unit = {
        letGo()
        pickedKind = null
        scans++
    }

    val cancel = {
        letGo()
        sync.stopLooking()
        leave()
    }
    if (isFreeing) {
        FreePendant(worn, holderOf(place), canPairAnother = place is ReportedPendant.Place.Elsewhere) {
            isFreeing = false
            scans++
        }
        Wide("Cancel", primary = false, cancel)
        return
    }
    val phase = PendantPairing.of(
        access, isBluetoothOn, if (isShown || !isScanning) heard else emptyList(), isScanning, isPicked, status, hasGivenUp,
    )
    // Clear noPendant only once pairing actually succeeds, so cancelling a failed pair leaves None intact.
    LaunchedEffect(phase) {
        if (phase == PendantPairing.Paired &&
            (app.setup.record.hasNoPendant || app.store.settings.phone.value.hasNoPendant == true)
        ) {
            app.sayNoPendant(false)
        }
    }
    // One too old for Life is updated first, here too: its first copy, and so its pairing, comes after.
    val update by app.store.omiUpdater.step.collectAsStateWithLifecycle()
    val offer = store.updateOffer(status.omi)
    KeepScreenOn(update.isRunning)
    val isUpdating = update.isRunning || update == OmiUpdateStep.Run(OmiUpdateState.Installed)
    val needsUpdate = offer != null && (update != OmiUpdateStep.None || status.failure is CopyFailure.TooOld)
    if (chosen != null && phase != PendantPairing.Paired && (isUpdating || needsUpdate)) {
        OmiUpdateCard(
            update, offer, status.omi, isBehind = false,
            update = {
                SyncService.start(context)
                app.store.omiUpdater.ask(it)
            },
            lookAgain = {
                SyncService.start(context)
                store.nextCopy.ask()
            },
        )
        if (!update.isRunning) Wide("Cancel", primary = false, cancel)
        return
    }
    val pairingStartedAtMs = remember { android.os.SystemClock.elapsedRealtime() }
    var lastPairingState by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(phase) {
        val kindName = ((if (isPicked) pickedKind ?: store.kind else worn) ?: PendantKind.Omi).name.lowercase()
        val seconds = (android.os.SystemClock.elapsedRealtime() - pairingStartedAtMs) / 1000.0
        val pairingState = when (phase) {
            PendantPairing.Asking -> "unauthorized"
            PendantPairing.Looking -> "scanning"
            is PendantPairing.Choosing -> "several_nearby"
            PendantPairing.Pairing -> "connecting"
            PendantPairing.Paired -> "ready"
            is PendantPairing.Failed -> "disconnected"
        }
        if (lastPairingState != pairingState) {
            lastPairingState = pairingState
            app.store.reportProgress(
                com.ericedouard.life.settings.phone.PhoneReport.pendant(
                    event = "pendant_pairing_state",
                    kind = kindName,
                    seconds = seconds,
                    state = pairingState,
                ),
            )
        }
        when (phase) {
            is PendantPairing.Failed -> {
                app.store.reportUiFailure("pendant_pair", "shown")
                val reason = when (phase.reason) {
                    Reason.NoneHeard -> "scan_timed_out"
                    Reason.DidNotPair -> "did_not_pair"
                    is Reason.TooOld -> "firmware_too_old"
                    else -> "nothing_answered"
                }
                app.store.reportProgress(
                    com.ericedouard.life.settings.phone.PhoneReport.pendant(
                        event = "pendant_pairing_failed",
                        kind = kindName,
                        seconds = seconds,
                        reason = reason,
                    ),
                )
            }
            PendantPairing.Paired -> {
                app.store.uiFailures.clear("pendant_pair")
                status.omi.firmware?.let { revision ->
                    app.store.reportProgress(
                        com.ericedouard.life.settings.phone.PhoneReport.pendantFirmware(
                            kind = kindName,
                            revision = revision,
                            seconds = seconds,
                        ),
                    )
                }
                app.store.reportProgress(
                    com.ericedouard.life.settings.phone.PhoneReport.pendant(
                        event = "pendant_paired",
                        kind = kindName,
                        seconds = seconds,
                    ),
                )
            }
            else -> {}
        }
    }
    PairPendantSheet(
        phase, if (isPicked) pickedKind ?: store.kind else worn,
        allow = sync::look, pick = pick,
        scanAgain = {
            if (phase is PendantPairing.Failed) app.store.reportUiFailure("pendant_pair", "retry")
            again()
        },
        notThisOne = {
            chosen?.let { passedOver = passedOver + it }
            again()
        },
        cancel = cancel,
        noPendant = if ((state == PendantState.Undecided || (pendantPlace(app) is ReportedPendant.Place.Elsewhere && !app.setup.record.hasNoPendant)) && !isPicked) {
            {
                app.sayNoPendant(true)
                sync.stopLooking()
                leave()
            }
        } else null,
        done = {
            app.store.uiFailures.clear("pendant_pair")
            leave()
        },
        fix = { fix(app, context, it) {} },
        free = {
            letGo()
            pickedKind = null
            isFreeing = true
        },
        stepsLeft = if (phase == PendantPairing.Paired) stepsLeft(app) else emptyList(),
    )
}

private const val SCAN_MILLIS = 30_000L
private const val LISTENS_MILLIS = 2_000L

/** What his computer still needs before it can transcribe, read as he pairs. */
@Composable
private fun stepsLeft(app: App): List<MacStep> {
    val steps by produceState(emptyList<MacStep>()) {
        value = app.store.settingsModel.refresh()?.macSteps.orEmpty().filter { it.section == "pendant" && it.needsHim }
    }
    return steps
}

@Composable
fun PairPendantSheet(
    phase: PendantPairing, kind: PendantKind?, allow: () -> Unit, pick: (HeardPendant) -> Unit, scanAgain: () -> Unit, notThisOne: () -> Unit,
    cancel: () -> Unit, done: () -> Unit, fix: (PendantFix) -> Unit, stepsLeft: List<MacStep>,
    noPendant: (() -> Unit)? = null,
    /** Frees it from another phone first. */
    free: () -> Unit = {},
) {
    val brand = Brand.current
    BasicText(
        when (phase) {
            PendantPairing.Asking -> "Allow Nearby devices"
            PendantPairing.Looking -> "Looking nearby"
            is PendantPairing.Choosing -> if (phase.heard.size == 1) "Is this yours?" else "Which one is yours?"
            PendantPairing.Pairing -> "Pairing"
            PendantPairing.Paired -> "Paired"
            is PendantPairing.Failed -> "Not paired"
        },
        Modifier.semantics { heading(); liveRegion = LiveRegionMode.Polite },
        style = title(
            when (phase) {
                PendantPairing.Paired -> brand.ok
                is PendantPairing.Failed -> brand.flag
                else -> brand.ink
            },
        ),
    )
    when (phase) {
        PendantPairing.Asking -> {
            Said("Life needs it to find your pendant and copy its recordings.")
            Wide("Allow", primary = true, allow)
        }
        PendantPairing.Looking -> {
            Busy()
            for (each in PendantKind.entries) if (kind == null || kind == each) Said("${each.label}: ${PendantLight.Moment.Looking.hint(each)}")
        }
        is PendantPairing.Choosing -> {
            Said("Hold yours next to the phone.")
            phase.heard.forEachIndexed { index, pendant ->
                Panel {
                    BasicText(pendant.name ?: pendant.kind.label, style = heading(brand.ink))
                    if (phase.heard.size > 1) BasicText(if (index == 0) "Closest" else "Farther away", style = small(brand.muted))
                    Wide("Use this one", primary = index == 0) { pick(pendant) }
                }
            }
            val kinds = phase.heard.map { it.kind }.distinct()
            // With both models heard, each hint says whose light it means.
            for (each in kinds) PendantLight.Moment.Choosing.hint(each)?.let { Said(if (kinds.size > 1) "${each.label}: $it" else it) }
            Wide("Scan again", primary = false, scanAgain)
        }
        PendantPairing.Pairing -> {
            Busy()
            kind?.let { PendantLight.Moment.Found.hint(it) }?.let { Said(it) }
            Wide("Not this one", primary = false, notThisOne)
        }
        PendantPairing.Paired -> {
            Said("Life copies what it recorded to this phone, then to your computer.")
            if (stepsLeft.isNotEmpty()) {
                Panel {
                    BasicText("To finish on your computer", style = heading(brand.ink))
                    for (step in stepsLeft) BasicText(listOfNotNull(step.label, step.caption).joinToString("\n"), style = body(brand.muted))
                }
            }
            Wide("Done", primary = true, done)
        }
        is PendantPairing.Failed -> {
            Said(phase.reason.words)
            if (phase.reason == Reason.DidNotPair) kind?.let { Said("To restart it, ${it.restart}") }
            val fixes = phase.reason.fix
            if (fixes != null) Wide(fixes.label, primary = true) { fix(fixes) }
            else Wide(if (phase.reason == Reason.NoneHeard) "Scan again" else "Try again", primary = true) {
                scanAgain()
            }
            if (PendantFreeing.mayHelp(phase.reason, kind)) Wide(PendantFreeing.OFFER, primary = false, free)
        }
    }
    if (phase != PendantPairing.Paired) {
        if (noPendant != null) Wide("I don’t use one", primary = false, noPendant)
        Wide("Cancel", primary = false, cancel)
        LightGuide(kind)
    }
}

@Composable
internal fun Busy() = LinearProgressIndicator(Modifier.fillMaxWidth(), color = Brand.current.ink, trackColor = Brand.current.tint)

@Composable
internal fun Said(words: String) = BasicText(words, style = body(Brand.current.muted))

@Composable
internal fun Wide(label: String, primary: Boolean, onClick: () -> Unit) = Pill(label, primary, Modifier.fillMaxWidth(), onClick = onClick)
