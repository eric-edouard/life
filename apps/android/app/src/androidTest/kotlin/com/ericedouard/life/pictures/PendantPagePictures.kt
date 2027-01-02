package com.ericedouard.life.pictures

import android.Manifest
import android.content.Intent
import android.widget.FrameLayout
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import com.ericedouard.life.App
import com.ericedouard.life.MainActivity
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.Store
import com.ericedouard.life.pendant.CatchUp
import com.ericedouard.life.pendant.CopyFailure
import com.ericedouard.life.pendant.NearbyAccess
import com.ericedouard.life.pendant.OmiFacts
import com.ericedouard.life.pendant.OmiUpdate
import com.ericedouard.life.pendant.OmiUpdateState
import com.ericedouard.life.pendant.OmiUpdateStep
import com.ericedouard.life.pendant.PendantGlance
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantReading
import com.ericedouard.life.pendant.PendantSheet
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.PendantWidget
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.pendant.ReplacePendantPage
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.hub.SettingsPathPage
import com.ericedouard.life.pendant.SyncService
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import com.ericedouard.life.settings.PhoneSettings
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScreenLink
import com.ericedouard.life.shell.ScrollingColumn
import java.time.Instant
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Before
import org.junit.Test

/** The Pendant page, with an Omi that does not exist: each picture sets what the phone would know of it. */
class PendantPagePictures : Pictures() {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val store = Store.of(instrumentation.targetContext)

    @Before fun anOmi() {
        // Not notifications: setup's pictures need them not allowed yet, and taking one back ends the app.
        for (permission in listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)) {
            instrumentation.uiAutomation.grantRuntimePermission(instrumentation.targetContext.packageName, permission)
        }
        store.pairing.pairing = Pairing("http://127.0.0.1:4747/voice", "made-up-token-0001", null)
        store.pendant.recorder = "C0:00:00:00:00:01"
        store.pendant.setSync(true, owed = null)
    }

    @After fun noOmi() {
        store.pendant.setSync(false, owed = null)
        store.pendant.recorder = null
        store.pendant.kind = PendantKind.Omi
        store.pendant.change { PendantStatus() }
        store.omiUpdater.step.value = OmiUpdateStep.None
        store.pairing.pairing = null
    }

    @Test fun synced() = pendant(
        "pendant", "The Omi synced two minutes ago and all of it is on the computer.", "To this phone at", Light, Dark, LargeText, Wide,
    ) { fine(it) }

    @Test fun catchingUp() = pendant(
        "pendant-catching-up", "A long backlog on its way to the phone: how much is left and for how long.", "of audio left", Light, Dark,
    ) {
        val left = 40_000L
        fine(it).copy(
            link = PendantLink.Copying, apartSince = it - 8 * HOUR, queued = 9_000,
            catchUp = CatchUp.of(90_000L, it - 5 * MINUTE).after(left, it),
            omi = omi(it).copy(copiedAt = it - 3 * HOUR),
        )
    }

    @Test fun outOfRange() = pendant("pendant-out-of-range", "The phone has not reached the Omi for ten minutes.", "Out of range") {
        fine(it).copy(link = PendantLink.Away, apartSince = it - 10 * MINUTE)
    }

    @Test fun onSettingsHome() = pendant(
        "settings-pendant-needs-him", "Settings' home while the Omi's storage does not answer: its line says what to do.", "Turn the Omi off and on",
        link = "life://open?screen=settings",
    ) { fine(it).copy(failure = CopyFailure.StorageNotReady) }

    @Test fun storageNotAnswering() = pendant(
        "pendant-storage", "The Omi's storage does not answer: what it means and what to do.", "didn’t answer", Light, Dark, LargeText,
    ) { fine(it).copy(failure = CopyFailure.StorageNotReady) }

    @Test fun phoneFull() = pendant("pendant-phone-full", "This phone has no room left for recordings.", "This phone is full") {
        fine(it).copy(failure = CopyFailure.PhoneFull, phoneFree = 10L shl 20)
    }

    @Test fun noOmiYet() {
        store.pendant.recorder = null
        pendant("pendant-none", "Sync is on and no pendant yet: pair one, or turn sync off.", "Pendant sync") {
            PendantStatus(syncing = true)
        }
    }

    @Test fun noOmiAndBluetoothOff() {
        store.pendant.recorder = null
        pendant("pendant-none-bluetooth-off", "No Omi chosen and Bluetooth off: said, with its button and the sync switch.", "Turn on Bluetooth", Light, Dark) {
            PendantStatus(syncing = true, link = PendantLink.BluetoothOff)
        }
    }

    /** Drawn by the layout the launcher draws, on a page of the app: no launcher here to place it on. */
    @Test fun widget() = picture(
        "pendant-widget", "Home screen", "The Pendant widget as it can be, small and wide: in sync, out of range, off, none.", Light, Dark, LargeText,
    ) {
        see(MadeUpDay.WORKING)
        instrumentation.runOnMainSync {
            val activity = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).single() as MainActivity
            ViewModelProvider(activity)[App::class.java].pages.open(WidgetPage)
        }
        see("Widget")
    }

    private object WidgetPage : Page {
        private val glances = listOf(
            PendantGlance("Synced", "9:41", "82%", PendantGlance.Tone.Fine),
            PendantGlance("Out of range", "Bring it within a few metres.", "18% at 8:02", PendantGlance.Tone.NeedsHim),
            PendantGlance("Sync is off", "Last synced 9:41", "82%", PendantGlance.Tone.Off),
            PendantGlance("No pendant", "Open Life to pair one.", null, PendantGlance.Tone.Off),
        )

        @Composable override fun Content(app: App) = PageFrame(app, "Widget") { padding ->
            ScrollingColumn(padding) {
                for (pair in glances.chunked(2)) Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) { for (glance in pair) Widget(glance, 160.dp, 160.dp) }
                Widget(glances[1], 320.dp, 100.dp)
            }
        }

        @Composable private fun Widget(glance: PendantGlance, width: Dp, height: Dp) =
            AndroidView({ context -> FrameLayout(context).also { it.addView(PendantWidget.views(context, glance).apply(context, it)) } }, Modifier.size(width, height))
    }

    /** Taking a permission back ends the app, so the page is handed that state. */
    @Test fun nearbyDevicesTakenBack() = picture(
        "pendant-none-not-allowed", "Pendant", "No Omi chosen and Nearby devices taken back: how to allow it, and the sync switch.", Light, LargeText,
    ) {
        see(MadeUpDay.WORKING)
        store.pendant.recorder = null
        open(NotAllowedPage)
        see("Open settings")
    }

    private fun open(page: Page) = instrumentation.runOnMainSync {
        val activity = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).single() as MainActivity
        ViewModelProvider(activity)[App::class.java].pages.open(page)
    }

    private object NotAllowedPage : Page {
        @Composable override fun Content(app: App) = PageFrame(app, "Pendant") { padding ->
            ScrollingColumn(padding) {
                val now = System.currentTimeMillis()
                val status = PendantStatus()
                PendantSheet(
                    PendantReading.of(status, hasPendant = false, isSyncOn = true, NearbyAccess.NotAsked, PhoneSettings(), now),
                    status, isSyncOn = true, app.store.pairing.status.value, app.store.pendant, now, setSync = {}, syncNow = {}, fix = {}, pair = {},
                )
            }
        }
    }

    @Test fun limitlessPaused() {
        store.pendant.kind = PendantKind.Limitless
        pendant("pendant-limitless-paused", "A Limitless Pendant he paused, and the switch that resumes it.", "Paused", Light, Dark) {
            fine(it).copy(recording = RecordingState.Paused, omi = omi(it).copy(firmware = "1.1.5", model = "Limitless Pendant"))
        }
    }

    @Test fun limitlessNoLongerPaired() {
        store.pendant.kind = PendantKind.Limitless
        pendant("pendant-limitless-unpaired", "This phone's bond with his Limitless Pendant is gone: the button pairs it again.", "Pair again") {
            fine(it).copy(
                link = PendantLink.Away, failure = CopyFailure.NotBonded, failedAt = it - MINUTE, omi = omi(it).copy(firmware = "1.1.5", model = "Limitless Pendant"),
            )
        }
    }

    @Test fun limitlessOutOfRange() {
        store.pendant.kind = PendantKind.Limitless
        pendant("pendant-limitless-out-of-range", "A Limitless Pendant out of reach for ten minutes: what its light means.", "White on it") {
            fine(it).copy(link = PendantLink.Away, apartSince = it - 10 * MINUTE, omi = omi(it).copy(firmware = "1.1.5", model = "Limitless Pendant"))
        }
    }

    @Test fun onAnotherPhone() = onAnotherPhone("pendant-elsewhere", "His iPhone holds the pendant: how it stands there, and the button that moves it here.", battery = 71)

    @Test fun onAnotherPhoneAndLow() =
        onAnotherPhone("pendant-elsewhere-low", "The same with little battery left: said in the same line, and nothing under it moves.", battery = 12)

    private fun onAnotherPhone(name: String, shows: String, battery: Int) {
        store.pendant.setSync(false, owed = null)
        store.pendant.recorder = null
        val now = Instant.now()
        val status = """{"pendant":{"batteryPercent":$battery,"charging":"not_charging","connection":"ready","isAskingPhone":false,"knownAt":"$now",""" +
            """"linkedPlatform":"ios","recording":"recording","recordingKnownAt":"$now"}}"""
        picture(name, "Pendant", shows, Light, Dark, LargeText, life = { MadeUpLife(voice = mapOf("/status/live" to status)) }, link = ScreenLink.PENDANT_LINK) {
            see("Linked to your iPhone")
        }
    }

    @Test fun updateLosingRecordings() = pendant(
        "pendant-update-loses", "An Omi too old for Life: the update, and what it loses, before anything is asked.", "is lost with the update", Light, Dark, LargeText,
    ) { fine(it).copy(link = PendantLink.Away, failure = CopyFailure.TooOld("3.0.19", canUpdate = true), failedAt = it, omi = omi(it).copy(copiedAt = null, firmware = "3.0.19")) }

    @Test fun updating() = pendant(
        "pendant-updating", "The update on its way to the Omi: nothing else on the page is his to do.", "Updating your Omi", Light, Dark,
        step = OmiUpdateStep.Run(OmiUpdateState.Uploading(113_000, 269_100)),
    ) { fine(it) }

    @Test fun updateRefused() = pendant(
        "pendant-update-battery", "Too little battery to start: how much it needs.", "Charge it to 30%",
        step = OmiUpdateStep.Refused(OmiUpdate.Refusal.BatteryLow, 12),
    ) { fine(it) }

    @Test fun updateNotInstalled() = pendant(
        "pendant-update-not-installed", "The Omi came back on its old firmware: one more try.", "The update didn’t install",
        step = OmiUpdateStep.Run(OmiUpdateState.NotInstalled("3.0.24")),
    ) { fine(it) }

    @Test fun updateUnreachable() = pendant(
        "pendant-update-unreachable", "The Omi has not come back in time: it may still be installing.", "Check again",
        step = OmiUpdateStep.Run(OmiUpdateState.Unreachable),
    ) { fine(it) }

    @Test fun changing() = pendant(
        "pendant-change", "What is changing: his phone, his pendant, or none any more.", "What is changing?", Light, Dark, LargeText,
        page = SettingsPathPage(SettingsPath.PendantChange),
    ) { fine(it) }

    @Test fun limitlessRecording() {
        store.pendant.kind = PendantKind.Limitless
        pendant("pendant-limitless-recording", "A Limitless Pendant recording: its switch stands where a problem's button does.", "Battery", Light, Dark, LargeText) {
            fine(it).copy(recording = RecordingState.Recording, omi = omi(it).copy(firmware = "1.1.5", model = "Limitless Pendant"))
        }
    }

    @Test fun replacing() = pendant(
        "pendant-replace", "Replacing a pendant with audio not on the computer yet: how much, and to upload it first or not.", "Upload first", Light, Dark, LargeText,
        page = ReplacePendantPage,
    ) { fine(it).copy(queued = 9_000) }

    @Test fun replacingWithNothingLeft() = pendant(
        "pendant-replace-nothing", "Replacing a pendant whose last sync is all on the computer.", "All it had", page = ReplacePendantPage,
    ) { fine(it) }

    private fun pendant(
        name: String, shows: String, says: String, vararg looks: Look = arrayOf(Light), link: String = ScreenLink.PENDANT_LINK, page: Page? = null,
        step: OmiUpdateStep = OmiUpdateStep.None,
        status: (Long) -> PendantStatus,
    ) =
        picture(name, "Pendant", shows, *looks, life = { MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread, "read_settings" to syncOn)) }, link = link) {
            see("Pendant")
            // The sync service runs here too, and may crash the emulator's Bluetooth on a fake MAC: stop it before writing made-up state.
            runBlocking {
                withTimeoutOrNull(SERVICE_MILLIS) { store.pendant.status.first { it.link == PendantLink.BluetoothOff || it.apartSince != null } }
                instrumentation.targetContext.stopService(Intent(instrumentation.targetContext, SyncService::class.java))
                withTimeoutOrNull(SERVICE_MILLIS) { store.pendant.status.first { !it.syncing } }
            }
            store.pendant.lastRecordAt = System.currentTimeMillis() - 2 * MINUTE
            store.pendant.change { status(System.currentTimeMillis()) }
            store.omiUpdater.step.value = step
            if (page != null) open(page)
            see(says)
        }

    /** Life's settings with his sync switch on: the phone follows Life's. */
    private val syncOn = switchedOn(Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!)).toString()

    private fun switchedOn(held: JsonElement): JsonElement = when (held) {
        is JsonArray -> JsonArray(held.map(::switchedOn))
        is JsonObject ->
            if (held["key"] == JsonPrimitive(PhoneSettings.ANDROID_SYNC_ON)) JsonObject(held + ("value" to JsonPrimitive(true)))
            else JsonObject(held.mapValues { switchedOn(it.value) })
        else -> held
    }

    private fun fine(now: Long) = PendantStatus(
        syncing = true, link = PendantLink.Held, omi = omi(now), phoneFree = 40L shl 30, lastUpload = now - MINUTE,
    )

    private fun omi(now: Long) = OmiFacts(
        copiedAt = now - 2 * MINUTE, storageFree = 0.94, battery = 71, isCharging = false, batteryAt = now - 2 * MINUTE,
        firmware = "3.0.24", model = "Omi CV 1", firmwareAt = now - HOUR,
    )

    private companion object {
        const val MINUTE = 60_000L
        const val HOUR = 60 * MINUTE
        const val SERVICE_MILLIS = 5_000L
    }
}
