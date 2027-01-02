package com.ericedouard.life.onboarding

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.health.HealthAvailability
import com.ericedouard.life.health.HealthConnectReader
import com.ericedouard.life.health.HealthPermissions
import com.ericedouard.life.health.HealthStatus
import com.ericedouard.life.health.HealthSyncWorker
import com.ericedouard.life.health.rememberHealthRequest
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

    override fun isDone(app: App): Boolean = app.store.health.state.value.isAllowed

    @Composable
    override fun Content(app: App, leave: () -> Unit) {
        val context = LocalContext.current
        val scope = rememberCoroutineScope()
        var availability by remember { mutableStateOf(HealthConnectReader.availability(context)) }
        val access by app.store.health.state.collectAsStateWithLifecycle()
        suspend fun refresh(answer: Set<String>? = null) {
            app.store.refreshHealth(answer)
            app.setup.refresh()
        }
        val request = rememberHealthRequest(app.store.health) { refresh(it) }

        LifecycleResumeEffect(Unit) {
            availability = HealthConnectReader.availability(context)
            val job = scope.launch { refresh() }
            onPauseOrDispose { job.cancel() }
        }

        when (HealthStatus.of(availability, access, isEnabled = true)) {
            HealthStatus.Unread -> {
                QuietNote("Life couldn’t check Health Connect.")
                Pill("Try again", primary = true, Modifier.fillMaxWidth()) { scope.launch { refresh() } }
            }
            HealthStatus.Refused -> {
                QuietNote("Allow sleep or workouts for Life in Health Connect, then come back.")
                Pill("Open Health Connect", primary = true, Modifier.fillMaxWidth()) { HealthConnectReader.openSettings(context) }
            }
            HealthStatus.NeedsPermission, HealthStatus.Off, HealthStatus.Partial, HealthStatus.On -> {
                QuietNote("Read-only. Sleep stages, workouts, and active calories burned go only to your paired computer.")
                Pill(if (request.isAsking) "Opening Health Connect..." else "Allow Health Connect", primary = true, Modifier.fillMaxWidth(), onClick = request.ask)
            }
            HealthStatus.UpdateRequired -> {
                QuietNote("Health Connect needs an update before Life can read sleep and workouts.")
                Pill("Update Health Connect", primary = true, Modifier.fillMaxWidth()) {
                    HealthConnectReader.openUpdate(context)
                }
            }
            HealthStatus.Unavailable -> {
                QuietNote("Health Connect isn’t available on this phone.")
                Pill("Continue", primary = true, Modifier.fillMaxWidth(), onClick = leave)
            }
        }
    }
}
