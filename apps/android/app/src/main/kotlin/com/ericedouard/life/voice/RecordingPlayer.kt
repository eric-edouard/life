package com.ericedouard.life.voice

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.small
import kotlin.math.floor
import kotlinx.coroutines.flow.StateFlow

/**
 * Formats a total duration in seconds as `m:ss`, or `h:mm:ss` when `>= 1 hour` (matches `ConversationPlayer.length`).
 */
internal fun formatRecordingLength(seconds: Double): String {
    val total = floor(maxOf(0.0, seconds)).toLong()
    val hours = total / 3600L
    val minutes = (total % 3600L) / 60L
    val secs = total % 60L
    return if (hours > 0L) {
        "$hours:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}"
    } else {
        "$minutes:${secs.toString().padStart(2, '0')}"
    }
}

private sealed interface LoadedRecording {
    data object Loading : LoadedRecording
    data object Nothing : LoadedRecording
    data class Turn(val source: ReadAlongSource) : LoadedRecording
    data class Conversation(val id: String, val spans: List<RecordingSpan>) : LoadedRecording
}

/**
 * A cited recording's Play, above what Life says of it (`RecordingPlayer.swift`).
 * A turn plays as a read-along (`ReadAlong`), a conversation whole (`ConversationPlayer`).
 * Unpaired, unreachable, 404, or empty spans: draws nothing and leaves the words untouched.
 */
@Composable
fun RecordingPlayer(
    recording: RecordingRef,
    voicePairingIdFlow: StateFlow<String?>,
    currentVoicePairingId: () -> String?,
    recordingsFor: (String) -> RecordingsAPI?,
    playback: PlaybackStore,
    clips: ClipAudio,
    coordinator: RecordingPlayCoordinator,
    modifier: Modifier = Modifier,
    onLoadedTurn: (Boolean) -> Unit = {},
) {
    val activeVoicePairingId by voicePairingIdFlow.collectAsStateWithLifecycle()
    var loaded by remember(recording, activeVoicePairingId) { mutableStateOf<LoadedRecording>(LoadedRecording.Loading) }

    LaunchedEffect(recording, activeVoicePairingId) {
        val pairingKey = activeVoicePairingId
        if (pairingKey == null) {
            loaded = LoadedRecording.Nothing
            return@LaunchedEffect
        }
        val api = recordingsFor(pairingKey) ?: run {
            loaded = LoadedRecording.Nothing
            return@LaunchedEffect
        }
        val next = try {
            when (recording) {
                is RecordingRef.Turn -> {
                    val clip = api.turnClip(recording.jobId, recording.index)
                    val span = clip.span
                    if (span == null) {
                        LoadedRecording.Nothing
                    } else {
                        LoadedRecording.Turn(
                            ReadAlongSource(
                                audio = ReadAlongSource.Audio.Clip(span.jobId, span.start, span.end),
                                text = clip.text,
                                words = clip.wordTimings.takeIf { it.isNotEmpty() },
                            ),
                        )
                    }
                }
                is RecordingRef.Conversation -> {
                    val spans = api.recordedConversation(recording.id).spans
                    if (spans.isEmpty()) LoadedRecording.Nothing else LoadedRecording.Conversation(recording.id, spans)
                }
            }
        } catch (_: LifeError) {
            LoadedRecording.Nothing
        }
        if (currentVoicePairingId() == pairingKey) {
            loaded = next
            onLoadedTurn(next is LoadedRecording.Turn)
        }
    }

    when (val current = loaded) {
        LoadedRecording.Loading, LoadedRecording.Nothing -> Unit
        is LoadedRecording.Turn -> ReadAlong(
            source = current.source,
            playback = playback,
            clips = clips,
            pairingId = currentVoicePairingId,
            coordinator = coordinator,
            modifier = modifier.padding(bottom = 12.dp),
        )
        is LoadedRecording.Conversation -> ConversationPlayer(
            conversationId = current.id,
            spans = current.spans,
            playback = playback,
            clips = clips,
            pairingId = currentVoicePairingId,
            modifier = modifier.padding(bottom = 12.dp),
        )
    }
}

/**
 * A cited recorded conversation's Play, length and speed (`ConversationPlayer.swift`):
 * plays its job spans one after another on the single shared `PlaybackStore`.
 */
@Composable
fun ConversationPlayer(
    conversationId: String,
    spans: List<RecordingSpan>,
    playback: PlaybackStore,
    clips: ClipAudio,
    pairingId: () -> String?,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val controller = remember(conversationId, spans, playback, clips) {
        ConversationPlaybackController(conversationId, spans, playback, clips, pairingId, scope)
    }
    DisposableEffect(controller) { onDispose { controller.dispose() } }

    val totalSeconds = remember(spans) { spans.sumOf { maxOf(0.0, it.end - it.start) } }
    val lengthText = remember(totalSeconds) { formatRecordingLength(totalSeconds) }
    var scrubbingSeconds by remember(conversationId) { mutableStateOf<Double?>(null) }
    val displayedElapsed = scrubbingSeconds ?: controller.elapsedSeconds
    val timeText = if (controller.isCurrent || scrubbingSeconds != null) {
        "${formatRecordingLength(displayedElapsed)} / $lengthText"
    } else {
        lengthText
    }
    val activeSpeed = if (controller.isCurrent) playback.rate else controller.speed
    val label = when {
        controller.isFetching -> "Loading the recording"
        controller.failed -> "Couldn’t load the recording"
        controller.isPlaying -> "Pause"
        else -> "Play"
    }

    Column(
        modifier
            .fillMaxWidth()
            .background(brand.card, RoundedCornerShape(Brand.block))
            .padding(horizontal = 8.dp, vertical = 4.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                Modifier
                    .size(48.dp)
                    .clip(RoundedCornerShape(Brand.control))
                    .clickable(enabled = !controller.isFetching, role = Role.Button) { controller.toggle() }
                    .semantics { contentDescription = label },
                contentAlignment = Alignment.Center,
            ) {
                when {
                    controller.isFetching -> CircularProgressIndicator(Modifier.size(18.dp), color = brand.ink, strokeWidth = 2.dp)
                    controller.failed -> Icon(
                        painter = painterResource(R.drawable.ic_play_off),
                        contentDescription = null,
                        modifier = Modifier.size(20.dp),
                        tint = brand.flag,
                    )
                    controller.isPlaying -> Icon(
                        painter = painterResource(R.drawable.ic_pause),
                        contentDescription = null,
                        modifier = Modifier.size(20.dp),
                        tint = brand.ink,
                    )
                    else -> Icon(
                        painter = painterResource(R.drawable.ic_play),
                        contentDescription = null,
                        modifier = Modifier.size(20.dp),
                        tint = brand.ink,
                    )
                }
            }
            Column(Modifier.weight(1f)) {
                BasicText("The recording", style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold))
                BasicText(timeText, style = small(brand.muted).copy(fontFeatureSettings = "tnum"))
            }
            SpeedPillButton(speed = activeSpeed, ink = brand.ink) { next -> controller.chooseSpeed(next) }
        }
        if (totalSeconds > 0.0) {
            Slider(
                value = displayedElapsed.toFloat().coerceIn(0f, totalSeconds.toFloat()),
                onValueChange = { scrubbingSeconds = it.toDouble() },
                onValueChangeFinished = {
                    val target = scrubbingSeconds
                    scrubbingSeconds = null
                    if (target != null) controller.seekTo(target)
                },
                valueRange = 0f..totalSeconds.toFloat(),
                colors = SliderDefaults.colors(
                    thumbColor = brand.ink,
                    activeTrackColor = brand.ink,
                    inactiveTrackColor = brand.muted.copy(alpha = 0.25f),
                ),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp),
            )
        }
    }
}
