package com.ericedouard.life.pendant

import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.onboarding.DayLeave
import com.ericedouard.life.onboarding.DayPage
import com.ericedouard.life.onboarding.DaySwap
import com.ericedouard.life.onboarding.DayWait
import com.ericedouard.life.onboarding.OptionCards
import com.ericedouard.life.onboarding.PendantPicks
import com.ericedouard.life.onboarding.SetupRecord
import com.ericedouard.life.onboarding.SetupStep
import com.ericedouard.life.onboarding.WornPendantPicture
import com.ericedouard.life.pendant.PendantPairing.Reason
import com.ericedouard.life.settings.phone.PhoneReport
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** The pendant: which one he wears, then its pairing. Done once his pendant answered: the first sync goes on behind. */
object PendantStep : SetupStep {
    override val id = SetupRecord.PENDANT
    override val title = "Your pendant"
    override val lead = "It hears your day, so you never take notes. You can add one later."
    override val notNow = "Finish later"

    /** Picked alone isn't paired: he would never see that it didn't answer. */
    override fun isDone(app: App) = app.store.pendant.run { recorder != null && status.value.hasAnswered }

    @Composable override fun onLeave(app: App) = LocalSyncSwitch.current::stopLooking

    @Composable override fun Content(app: App, leave: () -> Unit) {
        var worn by rememberSaveable { mutableStateOf(PendantKind.Omi) }
        var isPairing by rememberSaveable { mutableStateOf(false) }
        val sync = LocalSyncSwitch.current
        if (isPairing) {
            PairPendant(app, worn) {
                isPairing = false
                app.setup.refresh()
            }
            return
        }
        OptionCards(
            listOf(
                Triple(PendantKind.Omi, "Omi", "The round one"),
                Triple(PendantKind.Limitless, "Limitless Pendant", "The small square one"),
                Triple(null, "No pendant", "No Bluetooth needed"),
            ),
            worn,
        ) { picked ->
            if (picked == null) {
                app.sayNoPendant(true)
                leave()
            } else {
                worn = picked
            }
        }
        QuietNote("Once it’s paired, Life copies its recordings to this phone and sends them to your computer.")
        Pill("Pair a pendant", primary = true, Modifier.fillMaxWidth()) {
            sync.askToLook()
            isPairing = true
        }
    }
}

private const val DAY_SCAN_MILLIS = 30_000L
private const val DAY_LISTENS_MILLIS = 2_000L

/** The pairing attempt under way in onboarding, kept at file scope so it outlives a rotation (mirrors `PairPendantRoute.kt:51`). */
private var dayPickingJob by mutableStateOf<Job?>(null)

/**
 * Dedicated Day onboarding pendant step (`DayPendantPage.swift`): model selection via [PendantPicks],
 * smooth [DaySwap] into model-filtered scanning (`matchesWornPendant`), live [WornPendantPicture],
 * Omi firmware update handling, light guide, and a single clean footer with no duplicate exit buttons.
 */
@Composable
fun DayPendantPage(
    app: App,
    isLit: Boolean,
    leave: (DayLeave) -> Unit,
) {
    val store = app.store.pendant
    val status by store.status.collectAsStateWithLifecycle()
    val chosen by store.chosen.collectAsStateWithLifecycle()
    val isSyncOn by store.syncOn.collectAsStateWithLifecycle()
    val update by app.store.omiUpdater.step.collectAsStateWithLifecycle()
    val sync = LocalSyncSwitch.current
    val activity = LocalActivity.current
    val context = LocalContext.current
    val brand = Brand.current

    var selectedKind by rememberSaveable { mutableStateOf<PendantKind?>(null) }
    var wantsPairHere by rememberSaveable { mutableStateOf(false) }
    var isFreeing by rememberSaveable { mutableStateOf(false) }
    var heard by remember { mutableStateOf(emptyList<HeardPendant>()) }
    var passedOver by remember { mutableStateOf(emptySet<String>()) }
    var isScanning by remember { mutableStateOf(true) }
    var scans by remember { mutableIntStateOf(0) }
    var isShown by remember { mutableStateOf(false) }
    var hasGivenUp by remember { mutableStateOf(false) }

    val access = if (sync.access.needsSettings(isSyncOn)) NearbyAccess.Refused else sync.access
    val isBluetoothOn by remember { isBluetoothOn(context) }.collectAsStateWithLifecycle(true)
    val offer = store.updateOffer(status.omi)
    val isUpdating = update.isRunning || update == OmiUpdateStep.Run(OmiUpdateState.Installed)
    val needsUpdate = offer != null && (update != OmiUpdateStep.None || status.failure is CopyFailure.TooOld)
    val holdsPairing = chosen != null && (update.isRunning || (!status.hasAnswered && (isUpdating || needsUpdate)))
    val isConnected = (isLit || PendantStep.isDone(app)) && !holdsPairing
    val isPicked = dayPickingJob != null || chosen != null
    val activeKind = selectedKind ?: store.kind

    KeepScreenOn(update.isRunning)

    val place = pendantPlace(app)
    val elsewhereReport = if (chosen == null && !wantsPairHere) (place as? ReportedPendant.Place.Elsewhere)?.reported else null

    val isPicking = elsewhereReport == null && !isConnected && selectedKind == null && !holdsPairing
    val mayScan = !isFreeing && elsewhereReport == null && !isPicking && !isConnected && !holdsPairing && access == NearbyAccess.Allowed && isBluetoothOn && !isPicked

    LaunchedEffect(scans, mayScan, selectedKind) {
        if (!mayScan) return@LaunchedEffect
        heard = emptyList()
        isShown = false
        isScanning = true
        withTimeoutOrNull(DAY_SCAN_MILLIS) {
            nearbyPendants(context).catch { }.collect {
                if (matchesWornPendant(it, selectedKind) && it.address !in passedOver) {
                    heard = heard.hearing(it, isShown)
                }
            }
        }
        isScanning = false
    }

    LaunchedEffect(scans, heard.isNotEmpty()) {
        if (heard.isEmpty()) return@LaunchedEffect
        delay(DAY_LISTENS_MILLIS)
        isShown = true
    }

    LaunchedEffect(chosen, isBluetoothOn, holdsPairing) {
        hasGivenUp = false
        if (chosen == null || !isBluetoothOn || holdsPairing) return@LaunchedEffect
        delay(PendantPairing.GIVES_UP_MILLIS)
        hasGivenUp = true
    }

    DisposableEffect(Unit) {
        onDispose {
            if (activity?.isChangingConfigurations != true) sync.stopLooking()
        }
    }

    val prompt = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) {}

    val pickPendant: (HeardPendant) -> Unit = { pendant ->
        selectedKind = pendant.kind
        app.store.scope.launch(start = CoroutineStart.LAZY) {
            try {
                PendantPresence.watch(context, pendant.kind, pendant.address) {
                    prompt.launch(IntentSenderRequest.Builder(it).build())
                }
                if (pendant.kind == PendantKind.Limitless) bond(context, pendant.address)
                sync.pair(pendant.kind, pendant.address)
            } finally {
                dayPickingJob = null
            }
        }.also { dayPickingJob = it }.start()
    }

    val letGo = {
        dayPickingJob?.cancel()
        dayPickingJob = null
        forgetPendant(context, app.store)
    }

    val rescan: () -> Unit = {
        letGo()
        hasGivenUp = false
        isScanning = true
        scans++
    }

    val phase = PendantPairing.of(
        access = access,
        isBluetoothOn = isBluetoothOn,
        heard = if (isShown || !isScanning) heard else emptyList(),
        isScanning = isScanning,
        isPicked = isPicked,
        status = status,
        hasGivenUp = hasGivenUp,
    )

    LaunchedEffect(phase, isPicking) {
        if (isPicking) return@LaunchedEffect
        if (phase == PendantPairing.Paired) {
            app.store.uiFailures.clear("pendant_pair")
            if (app.setup.record.hasNoPendant || app.store.settings.phone.value.hasNoPendant == true) {
                app.sayNoPendant(false)
            }
            app.setup.refresh()
        } else if (phase is PendantPairing.Failed) {
            app.store.reportUiFailure("pendant_pair", "shown")
        }
    }

    val pairingStartedAtMs = remember { android.os.SystemClock.elapsedRealtime() }
    var lastPairingState by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(phase, isPicking) {
        if (isPicking) return@LaunchedEffect
        val kindName = (activeKind ?: PendantKind.Omi).name.lowercase()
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
                PhoneReport.pendant(
                    event = "pendant_pairing_state",
                    kind = kindName,
                    seconds = seconds,
                    state = pairingState,
                ),
            )
        }
        when (phase) {
            is PendantPairing.Failed -> {
                val reason = when (phase.reason) {
                    Reason.NoneHeard -> "scan_timed_out"
                    Reason.DidNotPair -> "did_not_pair"
                    is Reason.TooOld -> "firmware_too_old"
                    else -> "nothing_answered"
                }
                app.store.reportProgress(
                    PhoneReport.pendant(
                        event = "pendant_pairing_failed",
                        kind = kindName,
                        seconds = seconds,
                        reason = reason,
                    ),
                )
            }
            PendantPairing.Paired -> {
                status.omi.firmware?.let { revision ->
                    app.store.reportProgress(
                        PhoneReport.pendantFirmware(
                            kind = kindName,
                            revision = revision,
                            seconds = seconds,
                        ),
                    )
                }
                app.store.reportProgress(
                    PhoneReport.pendant(
                        event = "pendant_paired",
                        kind = kindName,
                        seconds = seconds,
                    ),
                )
            }
            else -> Unit
        }
    }

    val swapMode = when {
        isFreeing -> 3
        elsewhereReport != null -> 2
        isPicking -> 1
        else -> 0
    }
    DaySwap(id = swapMode, value = swapMode) { mode ->
        if (mode == 3) {
            DayPage(
                heading = "",
                middle = {
                    FreePendant(
                        selectedKind, holderOf(place), canPairAnother = selectedKind == null,
                        cancel = {
                            wantsPairHere = false
                            isFreeing = false
                        },
                    ) { model ->
                        selectedKind = model
                        isFreeing = false
                        sync.askToLook()
                        rescan()
                    }
                },
                foot = {},
            )
        } else if (mode == 2 && elsewhereReport != null) {
            DayPage(
                heading = "Your pendant is ready",
                lead = elsewhereReport.linkedLine(ReportedPendant.Viewer.Android),
                picture = { WornPendantPicture(isLit = true, isSquare = false, isConnected = true) },
                foot = {
                    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Pill("Next", primary = true, Modifier.fillMaxWidth()) { leave(DayLeave.Next) }
                        Pill(ReportedPendant.pairHereTitle(ReportedPendant.Viewer.Android) ?: "Move it here", primary = false, Modifier.fillMaxWidth()) {
                            wantsPairHere = true
                            isFreeing = true
                        }
                        Pill("I don’t use one", primary = false, Modifier.fillMaxWidth()) {
                            app.sayNoPendant(true)
                            leave(DayLeave.Next)
                        }
                    }
                },
            )
        } else if (mode == 1) {
            DayPage(
                heading = "Do you wear a pendant?",
                lead = "It hears your day, so you never take notes. You can add one later.",
                picture = {
                    PendantPicks(onPick = { picked ->
                        if (picked == null) {
                            app.sayNoPendant(true)
                            leave(DayLeave.Next)
                        } else {
                            selectedKind = picked
                            isScanning = true
                            sync.askToLook()
                        }
                    })
                },
                foot = {},
            )
        } else {
            val modelName = if (activeKind == PendantKind.Limitless) "Limitless" else "Omi"
            val headingText = when {
                isConnected -> "Your pendant is connected"
                holdsPairing -> "One quick update first"
                phase is PendantPairing.Failed -> "Not connected yet"
                phase is PendantPairing.Choosing -> if (phase.heard.size == 1) "Is this yours?" else "Which one is yours?"
                phase == PendantPairing.Pairing -> "Found one"
                phase == PendantPairing.Asking -> "Allow Nearby devices"
                else -> "Looking for your $modelName"
            }
            val leadText = when {
                isConnected -> if (activeKind == PendantKind.Limitless) {
                    "Older recordings arrive in the background."
                } else {
                    "Older recordings arrive in the background.\nA red light between syncs is normal."
                }
                holdsPairing -> "This Omi needs a quick firmware update before pairing."
                phase == PendantPairing.Asking -> "Life needs Nearby devices to find your pendant and copy its recordings."
                phase == PendantPairing.Looking -> "Keep it close to this phone.\n" +
                    if (activeKind == PendantKind.Limitless) "A steady blue light means it’s ready."
                    else "A red or green light means it’s ready."
                phase is PendantPairing.Choosing -> "Hold yours next to the phone."
                phase == PendantPairing.Pairing -> activeKind?.let { PendantLight.Moment.Found.hint(it) }
                    ?: "Keep it close to this phone."
                phase is PendantPairing.Failed -> ""
                else -> "Keep it close to this phone."
            }

            DayPage(
                heading = headingText,
                lead = leadText,
                picture = {
                    WornPendantPicture(
                        isLit = isConnected || phase !is PendantPairing.Failed,
                        isSquare = activeKind == PendantKind.Limitless,
                        isConnected = isConnected,
                    )
                },
                middle = {
                    if (!isConnected) {
                        Column(
                            Modifier.fillMaxWidth(),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            if (holdsPairing) {
                                OmiUpdateCard(
                                    update,
                                    offer,
                                    status.omi,
                                    isBehind = false,
                                    update = {
                                        SyncService.start(context)
                                        app.store.omiUpdater.ask(it)
                                    },
                                    lookAgain = {
                                        SyncService.start(context)
                                        store.nextCopy.ask()
                                    },
                                )
                            } else {
                                when (phase) {
                                    is PendantPairing.Choosing -> {
                                        phase.heard.forEachIndexed { index, pendant ->
                                            Panel {
                                                BasicText(pendant.name ?: pendant.kind.label, style = heading(brand.ink))
                                                if (phase.heard.size > 1) {
                                                    BasicText(
                                                        if (index == 0) "Closest" else "Farther away",
                                                        style = small(brand.muted),
                                                    )
                                                }
                                                Pill("Use this one", primary = index == 0, Modifier.fillMaxWidth()) {
                                                    pickPendant(pendant)
                                                }
                                            }
                                        }
                                        val kinds = phase.heard.map { it.kind }.distinct()
                                        for (each in kinds) {
                                            PendantLight.Moment.Choosing.hint(each)?.let { hint ->
                                                BasicText(
                                                    if (kinds.size > 1) "${each.label}: $hint" else hint,
                                                    style = small(brand.muted),
                                                )
                                            }
                                        }
                                    }
                                    is PendantPairing.Failed -> {
                                        BasicText(phase.reason.words, style = body(brand.muted))
                                        if (phase.reason == Reason.DidNotPair) {
                                            activeKind?.let {
                                                BasicText("To restart it, ${it.restart}", style = small(brand.muted))
                                            }
                                        }
                                    }
                                    else -> Unit
                                }
                                if (phase !is PendantPairing.Failed || phase.reason != Reason.NotAllowed) {
                                    LightGuide(activeKind)
                                }
                            }
                        }
                    }
                },
                foot = {
                    when {
                        isConnected -> {
                            Pill("Next", primary = true, Modifier.fillMaxWidth()) { leave(DayLeave.Next) }
                        }
                        holdsPairing -> {
                            if (!update.isRunning) {
                                Pill("It’s another model", primary = false, Modifier.fillMaxWidth()) {
                                    letGo()
                                    passedOver = emptySet()
                                    selectedKind = null
                                }
                            }
                        }
                        phase == PendantPairing.Asking -> {
                            Pill("Allow", primary = true, Modifier.fillMaxWidth()) { sync.look() }
                        }
                        phase == PendantPairing.Looking -> {
                            DayWait("Looking")
                        }
                        phase is PendantPairing.Choosing -> {
                            Pill("Scan again", primary = false, Modifier.fillMaxWidth(), onClick = rescan)
                        }
                        phase == PendantPairing.Pairing -> {
                            DayWait("Pairing")
                            Pill("Not this one", primary = false, Modifier.fillMaxWidth()) {
                                chosen?.let { passedOver = passedOver + it }
                                rescan()
                            }
                        }
                        phase is PendantPairing.Failed -> {
                            val fixAction = phase.reason.fix
                            if (fixAction != null) {
                                Pill(fixAction.label, primary = true, Modifier.fillMaxWidth()) {
                                    fix(app, context, fixAction) {}
                                }
                            } else {
                                val label = if (phase.reason == Reason.NoneHeard) "Look again" else "Try again"
                                Pill(label, primary = true, Modifier.fillMaxWidth()) {
                                    app.store.reportUiFailure("pendant_pair", "retry")
                                    if (phase.reason == Reason.NoneHeard) passedOver = emptySet()
                                    rescan()
                                }
                            }
                            if (PendantFreeing.mayHelp(phase.reason, activeKind)) {
                                Pill(PendantFreeing.OFFER, primary = false, Modifier.fillMaxWidth()) {
                                    letGo()
                                    hasGivenUp = false
                                    isFreeing = true
                                }
                            }
                            Pill("It’s another model", primary = false, Modifier.fillMaxWidth()) {
                                letGo()
                                sync.stopLooking()
                                passedOver = emptySet()
                                selectedKind = null
                                hasGivenUp = false
                            }
                        }
                        else -> Unit
                    }
                },
            )
        }
    }
}
