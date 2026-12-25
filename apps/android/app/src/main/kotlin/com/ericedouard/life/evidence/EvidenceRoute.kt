package com.ericedouard.life.evidence

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.ericedouard.life.App
import com.ericedouard.life.blocks.SealedVisualBlock
import com.ericedouard.life.shell.LinkAction
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.WrittenWords
import com.ericedouard.life.voice.RecordingPlayer
import com.ericedouard.life.voice.RecordingRef

/** What a `life:` ref names, as Life's own words for it. A kind that gets a page of its own leaves here (`App.openRef`). */
data class EvidencePage(val ref: String) : Page {
    @Composable override fun Content(app: App) = PageFrame(app, "From Life’s memory") { padding ->
        ScrollingColumn(padding) { Evidence(app, ref) }
    }
}

/** What was read last shows at once, and is read again on each opening. */
@Composable
fun Evidence(app: App, ref: String) {
    val visual = app.evidence.visuals[ref]
    val words = app.evidence.words[ref]
    var problem by remember(ref) { mutableStateOf<String?>(null) }
    var attempt by remember(ref) { mutableStateOf(0) }
    LaunchedEffect(ref, attempt) {
        problem = null
        problem = app.evidence.read(ref)
    }
    problem?.let {
        QuietNote(it)
        Pill("Try again", primary = false) { attempt++ }
    }
    val recording = remember(ref) { RecordingRef.parse(ref) }
    when {
        visual != null && problem == null -> SealedVisualBlock(app, visual)
        // Life repeats a ref it does not know: a link inside the ref is nobody's.
        words != null -> {
            if (recording != null) {
                RecordingPlayer(
                    recording = recording,
                    voicePairingIdFlow = app.store.voicePairingIdFlow,
                    currentVoicePairingId = app.store::currentVoicePairingId,
                    recordingsFor = app.store::recordingsFor,
                    playback = app.store.playback,
                    clips = app.store.clipAudio,
                    coordinator = app.store.recordingPlay,
                )
            }
            WrittenWords(words, hasLinks = LinkAction.isPlain(ref))
        }
        problem == null -> QuietNote("Reading…")
    }
}
