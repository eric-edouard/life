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
        val reading = pendantReading(app, now)
        val update by app.store.omiUpdater.step.collectAsStateWithLifecycle()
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
                    PendantSheet(
                        reading, status, isSyncOn, pairing, store, now,
                        setSync = sync::set, syncNow = syncNow, fix = { fix(app, context, it, syncNow) },
                        pair = {
                            sync.askToLook()
                            app.pages.open(PairPendantPage)
                        },
                        replace = { app.pages.open(ReplacePendantPage) },
                        update = update,
                        updateNow = {
                            SyncService.start(context)
                            app.store.omiUpdater.ask(it)
                        },
                    )
                }
            }
        }
    }
}

/** How the pendant is at `now`, for every screen that says it. */
@Composable
internal fun pendantReading(app: App, now: Long): PendantReading {
    val store = app.store.pendant
    val status by store.status.collectAsStateWithLifecycle()
    val chosen by store.chosen.collectAsStateWithLifecycle()
    val isSyncOn by store.syncOn.collectAsStateWithLifecycle()
    val settings by app.store.settings.phone.collectAsStateWithLifecycle()
    return PendantReading.of(status, hasPendant = chosen != null, isSyncOn, LocalSyncSwitch.current.access, settings, now)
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
