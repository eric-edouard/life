package com.ericedouard.life.location

import android.Manifest
import android.app.Application
import android.content.pm.PackageManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.ericedouard.life.App
import com.ericedouard.life.onboarding.AskPermission
import com.ericedouard.life.onboarding.SetupStep
import com.ericedouard.life.pendant.SyncService
import com.ericedouard.life.ui.QuietNote

/** Location: nothing to ask until this phone has its pendant. Android asks in two parts, while he uses the app and all the time;
 * the second is its own choice, in its Settings. */
object LocationStep : SetupStep {
    override val id = "location"
    override val title = "Location"
    override val lead = "Life notes where you were every few minutes, also while the app is closed, so your days and conversations show where they happened."

    override fun isDone(app: App) = app.store.pendant.recorder == null || app.getApplication<Application>().mayAlwaysLocate()

    @Composable override fun Content(app: App, leave: () -> Unit) {
        val context = LocalContext.current
        var isAllowed by remember { mutableStateOf(context.mayLocate()) }
        fun isRoughOnly() = !context.mayLocate() && context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        var isRough by remember { mutableStateOf(isRoughOnly()) }
        LifecycleResumeEffect(Unit) {
            isAllowed = context.mayLocate()
            isRough = isRoughOnly()
            // The service takes it up at once.
            if (isAllowed) SyncService.start(context)
            onPauseOrDispose {}
        }
        if (isAllowed) {
            QuietNote("You allowed it while you use the app. To keep going after your phone restarts, choose “Allow all the time”.")
            AskPermission(app.store.refusals, app.setup::refresh, Manifest.permission.ACCESS_BACKGROUND_LOCATION, allow = "Choose in Settings", name = "location all the time")
        } else {
            if (isRough) QuietNote("With approximate location only, Life records no places. Allow precise location for them.")
            QuietNote("This phone sends it only to your computer. There, the AI that builds your memory gets each day’s places, and your agents can read them.")
            AskPermission(
                app.store.refusals, app.setup::refresh, Manifest.permission.ACCESS_FINE_LOCATION, allow = "Allow location", name = "precise location",
                // Android ignores the exact one asked alone.
                with = Manifest.permission.ACCESS_COARSE_LOCATION,
            )
        }
    }
}
