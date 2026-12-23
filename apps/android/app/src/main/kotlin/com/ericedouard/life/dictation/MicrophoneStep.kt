package com.ericedouard.life.dictation

import android.Manifest
import androidx.compose.runtime.Composable
import com.ericedouard.life.App
import com.ericedouard.life.onboarding.AskPermission
import com.ericedouard.life.onboarding.SetupStep

/** The microphone, for dictation and a sample of his voice. Not given here, a field asks for it at his first tap. */
object MicrophoneStep : SetupStep {
    override val id = "microphone"
    override val title = "Microphone"
    override val lead = "Speak instead of typing. Life listens only while you dictate or record your voice."

    override fun isDone(app: App) = app.store.dictations.isAllowed

    @Composable override fun Content(app: App, leave: () -> Unit) =
        AskPermission(app, Manifest.permission.RECORD_AUDIO, allow = "Allow microphone", name = "the microphone")
}
