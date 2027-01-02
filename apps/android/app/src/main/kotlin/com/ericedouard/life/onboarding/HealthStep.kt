package com.ericedouard.life.onboarding

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.health.connect.client.PermissionController
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.ericedouard.life.App
import com.ericedouard.life.health.HealthAvailability
import com.ericedouard.life.health.HealthConnectReader
import com.ericedouard.life.health.HealthPermissions
import com.ericedouard.life.health.HealthSyncWorker
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import kotlinx.coroutines.launch

/**
 * Setup step for Health Connect (read-only sleep and workouts, `B29`, `C149`).
 * Skipped cleanly via `buildWalk` when Health Connect is unavailable on the device.
 */
object HealthStep : SetupStep {
    override val id = "health"
    override val title = "How did you sleep?"
    override val lead = "Life reads your sleep and workouts from Health Connect.\nYour computer receives them. If you set up AI, your provider can use them to plan your day."

    override fun isDone(app: App): Boolean = app.store.healthGranted.value.let { granted ->
        HealthPermissions.READ_SLEEP in granted || HealthPermissions.READ_EXERCISE in granted
    }

    @Composable
    override fun Content(app: App, leave: () -> Unit) {
        val context = LocalContext.current
        val scope = rememberCoroutineScope()
        var availability by remember { mutableStateOf(HealthConnectReader.availability(context)) }
        var isAsking by remember { mutableStateOf(false) }

        val launcher = rememberLauncherForActivityResult(
            PermissionController.createRequestPermissionResultContract(),
        ) { granted ->
            isAsking = false
            app.store.setHealthGranted(granted)
            val hasAny = HealthPermissions.READ_SLEEP in granted || HealthPermissions.READ_EXERCISE in granted
            if (hasAny) {
                app.store.healthStore.setEnabled(true)
                HealthSyncWorker.schedule(context)
                HealthSyncWorker.syncNow(context)
                app.setup.refresh()
            }
        }

        LifecycleResumeEffect(Unit) {
            availability = HealthConnectReader.availability(context)
            val job = scope.launch {
                val granted = runCatching { HealthConnectReader.grantedPermissions(context) }.getOrDefault(emptySet())
                app.store.setHealthGranted(granted)
                app.setup.refresh()
            }
            onPauseOrDispose { job.cancel() }
        }

        when (availability) {
            HealthAvailability.Available -> {
                QuietNote("Read-only. Sleep stages, workouts, and active calories burned go only to your paired computer.")
                Pill(if (isAsking) "Opening Health Connect..." else "Allow Health Connect", primary = true, Modifier.fillMaxWidth()) {
                    if (isAsking) return@Pill
                    isAsking = true
                    launcher.launch(HealthConnectReader.readPermissions)
                }
            }
            HealthAvailability.UpdateRequired -> {
                QuietNote("Health Connect needs an update before Life can read sleep and workouts.")
                Pill("Update Health Connect", primary = true, Modifier.fillMaxWidth()) {
                    HealthConnectReader.openUpdate(context)
                }
            }
            HealthAvailability.Unavailable -> {
                QuietNote("Health Connect isn’t available on this phone.")
                Pill("Continue", primary = true, Modifier.fillMaxWidth(), onClick = leave)
            }
        }
    }
}
