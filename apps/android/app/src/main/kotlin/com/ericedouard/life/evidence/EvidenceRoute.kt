package com.ericedouard.life.evidence

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.blocks.SealedVisualBlock
import com.ericedouard.life.shell.LinkAction
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.WrittenWords
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import com.ericedouard.life.voice.RecordingPlayer
import com.ericedouard.life.voice.RecordingRef
import com.ericedouard.life.voice.RecordingTranscriptFormat

private const val RECORDING_PREVIEW_TURN_LIMIT = 12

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
    var hasTurnPlayer by remember(ref) { mutableStateOf(false) }
    var showAllTurns by remember(ref) { mutableStateOf(false) }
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
                    onLoadedTurn = { hasTurnPlayer = it },
                )
                if (!hasTurnPlayer) {
                    val turns = remember(words) { RecordingTranscriptFormat.turns(words) }
                    val brand = Brand.current
                    val shown = if (showAllTurns) turns else turns.take(RECORDING_PREVIEW_TURN_LIMIT)
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        shown.forEach { turn ->
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                val meta = listOfNotNull(turn.time, turn.speaker).joinToString(" · ")
                                if (meta.isNotEmpty()) {
                                    BasicText(meta, style = small(brand.muted))
                                }
                                BasicText(turn.text, style = body(brand.ink))
                            }
                        }
                        if (!showAllTurns && turns.size > RECORDING_PREVIEW_TURN_LIMIT) {
                            Pill("Show all ${turns.size} lines", primary = false) { showAllTurns = true }
                        }
                    }
                }
            } else {
                WrittenWords(words, hasLinks = LinkAction.isPlain(ref))
            }
        }
        problem == null -> QuietNote("Reading…")
    }
}
