package com.ericedouard.life.settings.phone

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationManager
import android.app.UiModeManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.neverEqualPolicy
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.health.HealthAccess
import com.ericedouard.life.health.HealthAvailability
import com.ericedouard.life.health.HealthConnectReader
import com.ericedouard.life.health.HealthStatus
import com.ericedouard.life.health.HealthSyncWorker
import com.ericedouard.life.health.rememberHealthRequest
import com.ericedouard.life.location.mayAlwaysLocate
import com.ericedouard.life.pendant.PendantState
import com.ericedouard.life.pendant.SyncService
import com.ericedouard.life.pendant.pendantState
import com.ericedouard.life.settings.phone.PhoneSettings.Appearance
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
import kotlinx.serialization.json.JsonElement
import com.ericedouard.life.settings.AskForChange
import com.ericedouard.life.settings.Landing
import com.ericedouard.life.settings.PhonePage
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.RowButton
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SkipSetupStep
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.text
import com.ericedouard.life.thread.mayFillScreen
import kotlinx.coroutines.launch

/** Life light, dark, or as the phone is: his pick at once, what this phone kept while Life is out of reach. Android
 * keeps it for the app, so the next start opens in it. */
@Composable
fun FollowAppearance(app: App) {
    val context = LocalContext.current
    val kept by app.store.settings.phone.collectAsStateWithLifecycle()
    val model = app.store.settingsModel
    val look = Appearance.of(model.view?.setting(PhoneSettings.APPEARANCE)?.let(model::shown)?.text) ?: kept.appearance
    LaunchedEffect(look) { if (look != null) context.getSystemService(UiModeManager::class.java).setApplicationNightMode(look.nightMode) }
}

/** The phone in the look he chose, half and half when it follows the phone; it buzzes while haptics are on. */
@Composable
internal fun PhoneLook(shown: JsonElement?, isHapticsOn: Boolean) {
    val look = Appearance.of(shown?.text) ?: return
    val words = when (look) {
        Appearance.Auto -> "Life is light or dark, as your phone is"
        Appearance.Light -> "Life is light"
        Appearance.Dark -> "Life is dark"
    }
    val ink = Brand.current.ink
    Canvas(
        Modifier.fillMaxWidth().padding(vertical = 16.dp).height(150.dp).semantics {
            contentDescription = "Example. $words" + if (isHapticsOn) ", and taps you can feel are on." else "."
        },
    ) {
        val scale = size.height / 150f
        withTransform({
            translate(left = (size.width - 160f * scale) / 2)
            scale(scale, scale, pivot = Offset.Zero)
        }) {
            handset(Brand(dark = look == Appearance.Dark))
            if (look == Appearance.Auto) clipRect(left = 80f, top = 0f, right = 160f, bottom = 150f) { handset(Brand(dark = true)) }
            if (isHapticsOn) {
                for ((x, top, bend, height) in WAVES) {
                    val wave = Path().apply {
                        moveTo(x, top)
                        quadraticTo(x + bend, top + height / 2, x, top + height)
                    }
                    drawPath(wave, ink, style = Stroke(width = 4f, cap = StrokeCap.Round))
                }
            }
        }
    }
}

private val WAVES = listOf(
    listOf(28f, 56f, -9f, 38f), listOf(12f, 44f, -15f, 62f), listOf(132f, 56f, 9f, 38f), listOf(148f, 44f, 15f, 62f),
)

/** The phone, one notification lit and one dimmed, in the middle of a box 160 by 150. */
internal fun DrawScope.handset(brand: Brand) {
    fun bar(x: Float, y: Float, width: Float, height: Float, radius: Float, color: Color) =
        drawRoundRect(color, Offset(42f + x, y), Size(width, height), CornerRadius(radius))
    val frame = brand.ink.copy(alpha = 0.22f).compositeOver(brand.page)
    bar(0f, 0f, 76f, 150f, 17f, frame)
    bar(4f, 4f, 68f, 142f, 13f, brand.page)
    bar(28f, 9f, 20f, 5f, 2.5f, frame)
    bar(10f, 44f, 56f, 17f, 6f, brand.ink)
    bar(10f, 66f, 56f, 17f, 6f, brand.tint)
}

/** What Life asks this phone for, as Android groups it. */
internal enum class PhonePermission(val title: String, val why: String, val names: List<String>) {
    Nearby("Nearby devices", "Finds your pendant and gets its recordings", listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)),
    Notifications("Notifications", "Tells you when Life has answered", listOf(Manifest.permission.POST_NOTIFICATIONS)),
    Microphone("Microphone", "Lets you speak to Life in the app", listOf(Manifest.permission.RECORD_AUDIO)),
    Alarms("Alarms", "Rings your alarm reminders on time", emptyList()),
    FullScreenAlarms("Full-screen alarms", "Shows a ringing alarm over your lock screen", emptyList()),
    Location("Location", "Notes where you were, for your days and conversations", listOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION));

    fun isAllowed(context: Context) = when (this) {
        Alarms -> (context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager)?.canScheduleExactAlarms() == true
        FullScreenAlarms -> context.getSystemService(NotificationManager::class.java).mayFillScreen()
        else -> names.all { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }
    }

    fun state(context: Context) = when {
        !isAllowed(context) -> "Off"
        this == Location && !context.mayAlwaysLocate() -> "On while you use the app"
        else -> "On"
    }

    /** Android's page for what it never asks about in a prompt; null for the rest. */
    fun settingsIntent(packageName: String): Intent? = when (this) {
        Alarms -> Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM
        FullScreenAlarms -> Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT
        else -> null
    }?.let { Intent(it, "package:$packageName".toUri()) }

    companion object {
        /** Nearby devices is omitted when the owner has no pendant, and full-screen alarms before Android 14, which has no switch for
         * them; Location is shown to everyone. */
        fun asked(pendantState: PendantState, sdk: Int = Build.VERSION.SDK_INT) =
            entries.filter { (it != Nearby || pendantState != PendantState.None) && (it != FullScreenAlarms || sdk >= 34) }
    }
}

/** What is allowed now, read again each time he comes back from Android's settings. */
@Composable
private fun rememberAllowed(pendantState: PendantState): MutableState<List<PhonePermission>> {
    val context = LocalContext.current
    // Drawn again though the list is the same: location may have gone from "while you use the app" to always.
    val allowed = remember(pendantState) { mutableStateOf(PhonePermission.asked(pendantState).filter { it.isAllowed(context) }, neverEqualPolicy()) }
    WhileInFront { allowed.value = PhonePermission.asked(pendantState).filter { it.isAllowed(context) } }
    return allowed
}

@Composable
internal fun permissionsSummary(app: App): String {
    val context = LocalContext.current
    val state = pendantState(app)
    val allowed = rememberAllowed(state).value.size
    val total = PhonePermission.asked(state).size
    var healthAvailability by remember { mutableStateOf(HealthConnectReader.availability(context)) }
    val store = app.store
    val healthAccess by store.health.state.collectAsStateWithLifecycle()
    val healthEnabled by store.healthStore.isEnabled.collectAsStateWithLifecycle()
    WhileInFront {
        healthAvailability = HealthConnectReader.availability(context)
        if (healthAvailability == HealthAvailability.Available) store.refreshHealth()
    }
    if (healthAvailability != HealthAvailability.Available) return "$allowed of $total allowed"
    val healthStatus = HealthStatus.of(healthAvailability, healthAccess, healthEnabled)
    val extra = if (healthStatus.isActive) 1 else 0
    return "${allowed + extra} of ${total + 1} allowed"
}

/** Each permission: a tap asks for it, or opens Android's settings where only they can change it. */
@Composable
internal fun PermissionsContent(app: App) {
    val context = LocalContext.current
    val activity = LocalActivity.current
    val state = pendantState(app)
    var allowed by rememberAllowed(state)
    val locationOn by app.store.locationSwitch.isEnabled.collectAsStateWithLifecycle()
    var healthAvailability by remember { mutableStateOf(HealthConnectReader.availability(context)) }
    val healthAccess by app.store.health.state.collectAsStateWithLifecycle()
    val healthEnabled by app.store.healthStore.isEnabled.collectAsStateWithLifecycle()
    WhileInFront {
        healthAvailability = HealthConnectReader.availability(context)
        app.store.refreshHealth()
    }
    val scope = rememberCoroutineScope()
    val healthRequest = rememberHealthRequest(app.store.health) { app.store.refreshHealth(it) }
    fun explains(permission: PhonePermission) = permission.names.any { activity?.shouldShowRequestPermissionRationale(it) == true }
    fun openSettings() =
        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, "package:${context.packageName}".toUri()))
    var wasExplained by remember { mutableStateOf(false) }
    val asking = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { answers ->
        allowed = PhonePermission.asked(state).filter { it.isAllowed(context) }
        // The service takes location up at once.
        if (PhonePermission.Location in allowed) SyncService.start(context)
        val permission = PhonePermission.entries.firstOrNull { it.names.firstOrNull() in answers } ?: return@rememberLauncherForActivityResult
        // Refused twice, Android asks no more and answers no by itself: only its settings can allow it.
        val isForGood = app.store.refusals.isForGood(permission.names.last(), permission in allowed, explains(permission))
        if (isForGood && !wasExplained) openSettings()
    }
    PageFrame(app, "Permissions", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Phone)) }) { padding ->
        SettingsColumn(padding) {
            Said("What this phone lets Life do", isLarge = true)
            for (permission in PhonePermission.asked(state)) {
                val isAllowed = permission in allowed
                if (permission == PhonePermission.Location && isAllowed) {
                    SwitchRow(
                        permission.title,
                        if (locationOn) "${permission.state(context)}\n${permission.why}" else "Off in Life\n${permission.why}",
                        isOn = locationOn,
                    ) { enabled ->
                        app.store.locationSwitch.set(enabled) { app.store.fixes.clear() }
                        if (enabled) SyncService.start(context)
                    }
                    PlainRow("Location access", "Change in Android settings", trailing = {
                        RowButton("Change", permission.title) { openSettings() }
                    })
                } else {
                    PlainRow(permission.title, "${permission.state(context)}\n${permission.why}", trailing = {
                        RowButton(if (isAllowed) "Change" else "Allow", permission.title) {
                            val page = permission.settingsIntent(context.packageName)
                            if (page != null) {
                                context.startActivity(page)
                            } else if (isAllowed) {
                                openSettings()
                            } else {
                                wasExplained = explains(permission)
                                app.store.refusals.asking(permission.names.last(), wasExplained)
                                asking.launch(permission.names.toTypedArray())
                            }
                        }
                    })
                }
            }
            HealthPermissionRow(
                availability = healthAvailability,
                access = healthAccess,
                isEnabled = healthEnabled,
                onToggle = { enabled ->
                    app.store.healthStore.setEnabled(enabled)
                    if (enabled) {
                        HealthSyncWorker.schedule(context)
                        HealthSyncWorker.syncNow(context)
                    } else {
                        HealthSyncWorker.cancel(context)
                    }
                },
                onAllow = healthRequest.ask,
                onCheck = { scope.launch { app.store.refreshHealth() } },
                onUpdate = { HealthConnectReader.openUpdate(context) },
                onOpenSettings = { HealthConnectReader.openSettings(context) },
            )
            SkipSetupStep(app, Landing.Page(SettingsPath.Phone(PhonePage.Permissions)))
        }
    }
}

@Composable
private fun HealthPermissionRow(
    availability: HealthAvailability,
    access: HealthAccess.State,
    isEnabled: Boolean,
    onToggle: (Boolean) -> Unit,
    onAllow: () -> Unit,
    onCheck: () -> Unit,
    onUpdate: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    val why = "Reads sleep and workouts, read-only"
    val status = HealthStatus.of(availability, access, isEnabled)
    when (status) {
        HealthStatus.Unavailable -> PlainRow("Health Connect", "${status.label}\n$why")
        HealthStatus.UpdateRequired -> PlainRow("Health Connect", "${status.label}\n$why", trailing = {
            RowButton("Update", "Health Connect", onUpdate)
        })
        HealthStatus.Unread -> PlainRow("Health Connect", "${status.label}\n$why", trailing = {
            RowButton("Try again", "Health Connect", onCheck)
        })
        HealthStatus.Refused -> PlainRow("Health Connect", "${status.label}\nAllow sleep or workouts in Health Connect", trailing = {
            RowButton("Open", "Health Connect", onOpenSettings)
        })
        HealthStatus.NeedsPermission -> PlainRow("Health Connect", "${status.label}\n$why", trailing = {
            RowButton("Allow", "Health Connect", onAllow)
        })
        HealthStatus.Off, HealthStatus.Partial, HealthStatus.On -> {
            SwitchRow("Health Connect", "${status.label}\n$why", isOn = isEnabled, set = onToggle)
            PlainRow("Health Connect access", "Change in Health Connect", trailing = {
                RowButton("Change", "Health Connect", onOpenSettings)
            })
        }
    }
}
