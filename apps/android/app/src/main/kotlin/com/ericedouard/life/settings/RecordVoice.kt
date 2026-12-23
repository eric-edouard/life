package com.ericedouard.life.settings

import android.os.SystemClock
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import com.ericedouard.life.App
import com.ericedouard.life.dictation.KeepScreenOn
import com.ericedouard.life.dictation.Levels
import com.ericedouard.life.dictation.rememberMicrophoneAsked
import com.ericedouard.life.onboarding.openAppSettings
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.voice.ClipPlayer
import com.ericedouard.life.voice.OwnerVoiceStatus
import com.ericedouard.life.voice.VoiceSample
import com.ericedouard.life.voice.VoiceSample.Phase
import kotlinx.coroutines.delay

/** A sample of his voice, recorded in place. True while it has the page to itself: it listens, or asks him whether it is just him. */
@Composable
internal fun recordsVoice(app: App, status: OwnerVoiceStatus?): Boolean {
    val sample = remember(app) { VoiceSample.of(app) { app.toasts.post(Toast("Added to your voice", tone = Toast.Tone.Done)) } }
    // Off screen the microphone closes; off the page the sample is gone.
    LifecycleStartEffect(sample) { onStopOrDispose { sample.interrupted() } }
    DisposableEffect(sample) { onDispose(sample::discard) }
    KeepScreenOn(sample.isRecording)
    val record = rememberMicrophoneAsked(app, sample::start)
    when (val phase = sample.phase) {
        Phase.Idle -> {
            sample.note?.let { Said(it, isProblem = true) }
            if (status?.canRecord == true) Pill("Record your voice", primary = status.isConfirmed == false, action, onClick = record)
        }
        Phase.Opening, Phase.Listening, Phase.Closing -> Recording(sample, isFirst = (status?.exemplars ?: 0) == 0)
        is Phase.Review -> Review(sample, phase.sound, record)
        is Phase.Saving -> {
            SettingsHeading("Is that just you?")
            Said("Your computer is learning from it…")
        }
        Phase.Refused -> {
            val context = LocalContext.current
            SettingsHeading("The microphone is off")
            Said("Allow it for Life in Android’s settings.")
            Answers {
                Pill("Open settings", primary = true) { context.openAppSettings() }
                Pill("Not now", primary = false, onClick = sample::discard)
            }
        }
    }
    return sample.phase != Phase.Idle
}

@Composable
private fun Recording(sample: VoiceSample, isFirst: Boolean) {
    var since by remember { mutableLongStateOf(0L) }
    val isListening = sample.phase == Phase.Listening
    LaunchedEffect(isListening) {
        while (isListening) {
            since = SystemClock.elapsedRealtime() - sample.startedAt
            delay(250)
        }
    }
    SettingsHeading(if (isFirst) "Read this aloud" else "Say anything")
    if (isFirst) BasicText(VoiceSample.LINES, Modifier.inset.padding(vertical = 8.dp), style = body(Brand.current.ink))
    // Never read out by itself: TalkBack would talk into his sample.
    Said(if (isListening) VoiceSample.line(since) else if (sample.phase == Phase.Closing) "Finishing…" else "Opening the microphone…")
    Levels(sample.levels, Modifier.inset.fillMaxWidth())
    if (sample.phase != Phase.Closing) Pill(if (isListening && since >= VoiceSample.ENOUGH) "Stop" else "Cancel", primary = true, action, onClick = sample::stopOrCancel)
}

/** What he hears is the very file his computer would get. */
@Composable
private fun Review(sample: VoiceSample, sound: ByteArray, again: () -> Unit) {
    val context = LocalContext.current
    val player = remember(sound) { ClipPlayer(context) }
    DisposableEffect(player) { onDispose(player::stop) }
    val isPlaying = player.playing != null
    SettingsHeading("Is that just you?")
    Said(sample.note ?: "Listen for other voices. Your computer learns from it, then deletes it.", isProblem = sample.note != null)
    Answers {
        Pill(if (isPlaying) "Stop" else "Play your recording", primary = false) {
            if (isPlaying) player.stop() else if (!player.play("sample", sound)) sample.couldNotPlay()
        }
        Pill("That’s me", primary = true, onClick = sample::save)
        Pill("Record again", primary = false) {
            player.stop()
            again()
        }
    }
}

private val action = Modifier.inset.padding(vertical = 8.dp)

@Composable
private fun Answers(content: @Composable () -> Unit) =
    FlowRow(action, Arrangement.spacedBy(8.dp), Arrangement.spacedBy(8.dp)) { content() }
