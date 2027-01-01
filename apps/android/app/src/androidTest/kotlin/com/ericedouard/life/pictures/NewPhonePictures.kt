package com.ericedouard.life.pictures

import androidx.compose.runtime.Composable
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import com.ericedouard.life.App
import com.ericedouard.life.MainActivity
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.settings.phone.NewPhoneLook
import com.ericedouard.life.settings.phone.NewPhoneStage
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import org.junit.Test

/** "Move to a new phone", over a made-up code as long as a real one. */
class NewPhonePictures : Pictures() {
    @Test fun start() = shown("new-phone-start", "What the new phone needs first.", NewPhoneStage.Start)

    @Test fun code() = shown("new-phone-code", "The code to scan, and how long it has left.", NewPhoneStage.Code)

    @Test fun paired() = shown("new-phone-paired", "The code was used: what stays on this phone.", NewPhoneStage.Paired)

    private fun shown(name: String, shows: String, stage: NewPhoneStage) = picture(name, NewPhoneStage.NAME, shows, Light, Dark, LargeText) {
        see(MadeUpDay.WORKING)
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val activity = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).single() as MainActivity
            ViewModelProvider(activity)[App::class.java].pages.open(MadeUp(stage))
        }
        see(stage.title)
    }

    private class MadeUp(private val stage: NewPhoneStage) : Page {
        @Composable override fun Content(app: App) = PageFrame(app, NewPhoneStage.NAME) { padding ->
            ScrollingColumn(padding) {
                NewPhoneLook(stage, "life://pair?made-up=" + "made-up-".repeat(45), left = 0.7f, isAsking = false, failure = null) {}
            }
        }
    }
}
