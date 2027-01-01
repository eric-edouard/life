package com.ericedouard.life.pendant

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.phone.LatestTurns
import com.ericedouard.life.settings.phone.PendantSettingsRows
import com.ericedouard.life.settings.phone.isLifeReached
import com.ericedouard.life.settings.phone.isMyConversationsChosen
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/** The activity's sync switch: it asks for permissions, which only an activity can. */
val LocalSyncSwitch = staticCompositionLocalOf<SyncSwitch> { error("MainActivity provides it") }

data object PendantPage : Page {
    @OptIn(ExperimentalMaterial3Api::class)
    @Composable override fun Content(app: App) {
        val store = app.store.pendant
        val status by store.status.collectAsStateWithLifecycle()
        val isSyncOn by store.syncOn.collectAsStateWithLifecycle()
        val pairing by app.store.pairing.status.collectAsStateWithLifecycle()
        val sync = LocalSyncSwitch.current
        val context = LocalContext.current
        LifecycleResumeEffect(Unit) {
            store.nextCopy.isWatched.value = true
            onPauseOrDispose {
                store.nextCopy.isWatched.value = false
                app.store.omiUpdater.seen()
            }
        }
        val now = tickingNow()
        val settingsModel = app.store.settingsModel
        LaunchedEffect(settingsModel.view == null) {
            if (settingsModel.view == null) settingsModel.refresh()
        }
        val reading = pendantReading(app, now)
        val state = pendantState(app)
        val place = pendantPlace(app)
        val reportedState by app.store.reportedPendant.state.collectAsStateWithLifecycle()
        val lifecycleOwner = LocalLifecycleOwner.current
        val voicePairingId by app.store.voicePairingIdFlow.collectAsStateWithLifecycle()
        var latestTurns by remember(voicePairingId) { mutableStateOf<LatestTurns?>(null) }
        val isElsewhere = place is ReportedPendant.Place.Elsewhere
        LaunchedEffect(isElsewhere, voicePairingId, lifecycleOwner) {
            if (!isElsewhere) return@LaunchedEffect
            lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                while (true) {
                    app.store.reportedPendant.refreshOnce(isConnectedHere = false)
                    delay(REPORTED_POLL_MILLIS)
                }
            }
        }
        val hasPendant = place != ReportedPendant.Place.None
        LaunchedEffect(hasPendant, voicePairingId, lifecycleOwner) {
            if (!hasPendant) return@LaunchedEffect
            lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                while (true) {
                    val expected = voicePairingId
                    val turns = runCatching { app.store.latestTurnsFor(expected)?.latest() }.getOrNull()
                    if (turns != null && app.store.currentVoicePairingId() == expected) {
                        latestTurns = turns
                    }
                    delay(LATEST_TURNS_POLL_MILLIS)
                }
            }
        }
        val openedAtMs = remember { android.os.SystemClock.elapsedRealtime() }
        val reportedSync = remember { mutableSetOf<String>() }
        LaunchedEffect(reading.line, status.link, isSyncOn) {
            val syncState = when {
                !isSyncOn -> "transcription_off"
                reading.line is PendantReading.Line.NoPendant -> "not_paired"
                reading.line is PendantReading.Line.Checking -> "checking"
                reading.line is PendantReading.Line.OutOfRange || reading.line is PendantReading.Line.NotConnected -> "pendant_away"
                status.link == PendantLink.Copying -> "from_pendant"
                status.isUploading -> "from_phone"
                status.queued > 0 -> "waiting_sync"
                else -> "no_queue"
            }
            if (reportedSync.add(syncState)) {
                val seconds = (android.os.SystemClock.elapsedRealtime() - openedAtMs) / 1000.0
                app.store.reportProgress(
                    com.ericedouard.life.settings.phone.PhoneReport.pendantSyncState(
                        state = syncState,
                        words = "unavailable",
                        audioClock = "unknown",
                        seconds = seconds,
                        phoneBuild = com.ericedouard.life.BuildConfig.VERSION_CODE.toString(),
                    ),
                )
            }
        }
        val update by app.store.omiUpdater.step.collectAsStateWithLifecycle()
        var isConfirmingForget by remember { mutableStateOf(false) }
        KeepScreenOn(update.isRunning || status.catchUp != null || status.isUploading && status.queued >= CatchUp.BACKLOG)

        val syncNow = { SyncService.syncNow(context) }
        var isRefreshing by remember { mutableStateOf(false) }
        LaunchedEffect(isRefreshing) {
            if (!isRefreshing) return@LaunchedEffect
            // Long enough to begin, then until the copy ends; a long one goes on under its own bar.
            delay(BEGINS_MILLIS)
            withTimeoutOrNull(REFRESH_MILLIS) { store.status.first { it.link != PendantLink.Copying || it.catchUp != null } }
            isRefreshing = false
        }
        PageFrame(app, "Pendant") { padding ->
            val pull = rememberPullToRefreshState()
            PullToRefreshBox(
                isRefreshing, onRefresh = { isRefreshing = true; syncNow() }, state = pull,
                // Under the top bar, not behind it.
                indicator = {
                    PullToRefreshDefaults.Indicator(pull, isRefreshing, Modifier.align(Alignment.TopCenter).padding(top = padding.calculateTopPadding()))
                },
            ) {
                ScrollingColumn(padding) {
                    val settings: @Composable () -> Unit = {
                        val view = settingsModel.view
                        val problem = settingsModel.problem
                        if (view != null) {
                            PendantSettingsRows(app, view, forget = { isConfirmingForget = true })
                        } else if (problem != null) {
                            Said(problem)
                            TryAgain(app, "Try again")
                        }
                    }
                    if (place is ReportedPendant.Place.Elsewhere) {
                        val awayReason = app.thread.outOfReachReason ?: reportedState.outOfReachReason.takeIf { reportedState.isHostAway }
                        ReportedPendantSheet(
                            reported = place.reported,
                            now = now,
                            outOfReachReason = awayReason,
                            hasNoPendant = app.setup.record.hasNoPendant,
                            latest = if (awayReason != null) latestTurns?.withoutProgress() else latestTurns,
                            pairHere = {
                                sync.askToLook()
                                app.pages.open(PairPendantPage)
                            },
                            noPendant = if (app.setup.record.hasNoPendant) null else ({ app.sayNoPendant(true) }),
                            settings = settings,
                        )
                    } else {
                        PendantSheet(
                            reading, status, isSyncOn, pairing, store, now,
                            pendantState = state,
                            setSync = sync::set, syncNow = syncNow, fix = { fix(app, context, it, syncNow) },
                            pair = {
                                sync.askToLook()
                                app.pages.open(PairPendantPage)
                            },
                            noPendant = {
                                app.sayNoPendant(true)
                                app.pages.back()
                            },
                            update = update,
                            updateNow = {
                                SyncService.start(context)
                                app.store.omiUpdater.ask(it)
                            },
                            latest = latestTurns?.let { if (app.isLifeReached == false) it.withoutProgress() else it },
                            settings = settings,
                        )
                    }
                    if (isConfirmingForget) {
                        val held = NotOnComputer.of(status, now)
                        val message = if (held.isNothing) {
                            "This phone will forget your pendant. Past recordings stay on your computer."
                        } else {
                            "Some recordings may still be on your pendant. They reach your computer only if you pair it again."
                        }
                        AreYouSure("Forget pendant?", message, "Forget", isDestructive = true) { isYes ->
                            isConfirmingForget = false
                            if (!isYes) return@AreYouSure
                            forgetPendant(context, app.store)
                            app.pages.open(PairPendantPage)
                        }
                    }
                }
            }
        }
    }
}

/** Three-state pendant model for Android screens: Paired, Undecided, or None (including devices without BLE). */
@Composable
internal fun pendantState(app: App): PendantState {
    val chosen by app.store.pendant.chosen.collectAsStateWithLifecycle()
    val phoneSettings by app.store.settings.phone.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val hasBle = remember(context) { context.hasBluetoothLe() }
    val hasNoPendant = app.setup.record.hasNoPendant || phoneSettings.hasNoPendant == true
    return PendantState.of(hasKnownPendant = chosen != null, hasNoPendant = hasNoPendant, hasBle = hasBle)
}

/** Where the pendant is (here, elsewhere, or none), read by every surface. */
@Composable
internal fun pendantPlace(app: App): ReportedPendant.Place {
    val status by app.store.pendant.status.collectAsStateWithLifecycle()
    val chosen by app.store.pendant.chosen.collectAsStateWithLifecycle()
    val reportedState by app.store.reportedPendant.state.collectAsStateWithLifecycle()
    return reportedState.place(
        isConnectedHere = status.link.isConnectedHere,
        hasKnownPendant = chosen != null,
    )
}

/** How the pendant is at `now`, for every screen that says it. */
@Composable
internal fun pendantReading(app: App, now: Long): PendantReading {
    val store = app.store.pendant
    val status by store.status.collectAsStateWithLifecycle()
    val chosen by store.chosen.collectAsStateWithLifecycle()
    val isSyncOn by store.syncOn.collectAsStateWithLifecycle()
    val settings by app.store.settings.phone.collectAsStateWithLifecycle()
    val settingsModel = app.store.settingsModel
    val hasUnheardForADay = isMyConversationsChosen(settingsModel.view, settingsModel::shown) &&
        app.newVoices.hasUnheardForADay(java.time.Instant.ofEpochMilli(now))
    return PendantReading.of(
        status, hasPendant = chosen != null, isSyncOn, LocalSyncSwitch.current.access, settings, now,
        hasUnheardForADay = hasUnheardForADay,
    )
}

/** Whether a pendant connected now has no room left; null: none is, or it hasn't said. */
@Composable
internal fun isPendantFull(app: App): Boolean? {
    val status by app.store.pendant.status.collectAsStateWithLifecycle()
    val isSyncOn by app.store.pendant.syncOn.collectAsStateWithLifecycle()
    if (!isSyncOn || status.link == PendantLink.Away || status.link == PendantLink.BluetoothOff || status.omi.storageFree == null) return null
    return PendantProblem.PendantFull in pendantReading(app, tickingNow()).problems
}

/** The pendant's line on Settings' home, and its icon over the tabs. */
@Composable
internal fun pendantInShort(app: App): PendantReading.InShort {
    val status by app.store.pendant.status.collectAsStateWithLifecycle()
    val isSyncOn by app.store.pendant.syncOn.collectAsStateWithLifecycle()
    val context = LocalContext.current
    return pendantReading(app, tickingNow()).inShort(status.uploadError, isSyncOn) { moment(context, it) }
}

private const val BEGINS_MILLIS = 1_500L
private const val REFRESH_MILLIS = 15_000L
private const val REPORTED_POLL_MILLIS = 5_000L
private const val LATEST_TURNS_POLL_MILLIS = 2_000L

/** The time, while he looks: what depends on it alone (out of range, time left) follows. */
@Composable
internal fun tickingNow(): Long {
    val owner = LocalLifecycleOwner.current
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(owner) {
        owner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                now = System.currentTimeMillis()
                delay(CLOCK_MILLIS)
            }
        }
    }
    return now
}

private const val CLOCK_MILLIS = 10_000L

/** While a backlog moves and he watches it, the screen stays lit. */
@Composable
internal fun KeepScreenOn(isOn: Boolean) {
    val view = LocalView.current
    DisposableEffect(view, isOn) {
        view.keepScreenOn = isOn
        onDispose { view.keepScreenOn = false }
    }
}

@SuppressLint("MissingPermission") // Bluetooth is only said off once Nearby devices is allowed.
internal fun fix(app: App, context: Context, fix: PendantFix, syncNow: () -> Unit) {
    val screen = when (fix) {
        PendantFix.SyncNow -> return syncNow()
        PendantFix.PairAgain -> {
            forgetPendant(context, app.store)
            app.pages.open(PairPendantPage)
            return
        }
        PendantFix.OpenNewVoices -> {
            app.openSettings(SettingsOpening(listOf(SettingsPath.NewVoices)))
            return
        }
        PendantFix.OpenSettings -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, "package:${context.packageName}".toUri())
        PendantFix.TurnOnBluetooth -> Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE)
        PendantFix.FreeSpace -> Intent(Settings.ACTION_INTERNAL_STORAGE_SETTINGS)
    }
    try {
        context.startActivity(screen)
    } catch (_: ActivityNotFoundException) {
        app.toasts.say("Open your phone’s settings to do this.")
    }
}

/** The same lights, on a page of their own. */
data object LightGuidePage : Page {
    @Composable override fun Content(app: App) {
        val chosen by app.store.pendant.chosen.collectAsStateWithLifecycle()
        PageFrame(app, LIGHT_GUIDE_TITLE) { padding ->
            // A pendant another phone holds: this one doesn't know its model.
            ScrollingColumn(padding) { Lights(if (chosen != null) app.store.pendant.kind else null) }
        }
    }
}
