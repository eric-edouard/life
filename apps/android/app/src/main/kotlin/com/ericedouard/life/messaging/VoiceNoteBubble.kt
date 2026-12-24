package com.ericedouard.life.messaging

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import com.ericedouard.life.connector.ChatFileForm
import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.ChatOpen
import com.ericedouard.life.connector.sourceOf
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.chatColours
import com.ericedouard.life.ui.small
import com.ericedouard.life.voice.PlaybackStore
import com.ericedouard.life.voice.SpeedPillButton
import kotlinx.coroutines.launch

/**
 * A chat voice note (`VoiceNoteBubble.swift`): words first, no waveform (owner's 23 Dec 2026 pick), lit as heard via
 * the app's single shared `PlaybackStore` (one sound at a time, quiet ranges included), tap any word to jump, and
 * length/elapsed clock + `SpeedPillButton` at the foot with reserved space so Play moves nothing.
 * Played strictly from memory (`readBytes`), never written to disk.
 */
@Composable
internal fun VoiceNoteBubble(
    message: ChatMessage,
    file: ChatMessage.File,
    shape: Shape,
    media: ChatMedia,
    playback: PlaybackStore,
    loadWords: suspend (String) -> List<List<Long>>?,
    open: ChatOpen?,
    isFlashed: Boolean,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val colours = chatColours(sourceOf(message.chat))
    val isMine = message.fromMe
    val ink = if (isMine) colours.text else brand.ink
    val unlit = ink.copy(alpha = 0.45f)
    val token = file.token
    val voice = message.voice
    val transcript = voice?.transcript.orEmpty()
    val durationMs = voice?.durationMs ?: 0L
    val scope = rememberCoroutineScope()

    var words by remember(message.id, transcript) { mutableStateOf<List<List<Long>>?>(null) }
    var isFetching by remember(token) { mutableStateOf(false) }
    var failed by remember(token) { mutableStateOf(false) }

    LaunchedEffect(message.id, transcript) {
        if (transcript.isNotEmpty()) words = loadWords(message.id)
    }

    val isCurrent = token != null && playback.playingID == token
    val isPlaying = isCurrent && playback.isPlaying
    val measuredDurationMs = VoiceNoteState.measuredDurationMs(durationMs, isCurrent, playback.duration)

    // Stop playback when this bubble leaves the screen, only if it owns the active sound.
    var isDisposed by remember(token) { mutableStateOf(false) }
    DisposableEffect(token) {
        isDisposed = false
        onDispose {
            isDisposed = true
            if (token != null && playback.playingID == token) playback.stop()
        }
    }

    fun begin(atSeconds: Double) {
        if (token == null || isFetching) return
        if (isCurrent) {
            playback.seek(atSeconds)
            if (!playback.isPlaying) scope.launch { playback.resume() }
            return
        }
        isFetching = true
        failed = false
        val attempt = VoiceNotePlayCoordinator.shared.claim { playback.stop() }
        scope.launch {
            val bytes = media.readBytes(token, ChatFileForm.PLAYABLE)
            isFetching = false
            if (isDisposed || !VoiceNotePlayCoordinator.shared.isOwner(attempt)) return@launch
            if (bytes == null) {
                failed = true
                return@launch
            }
            val played = playback.playBytes(token, bytes, applyPreferredSpeed = true)
            if (isDisposed || !VoiceNotePlayCoordinator.shared.isOwner(attempt)) {
                if (played && playback.playingID == token) playback.stop()
                return@launch
            }
            if (!played) {
                failed = true
                return@launch
            }
            if (atSeconds > 0.0 && playback.playingID == token) {
                playback.seek(atSeconds)
            }
        }
    }

    val bg = if (isMine) colours.sent else SolidColor(brand.card)
    Box(
        modifier
            .clip(shape)
            .background(bg)
            .background(if (isFlashed) brand.ai.copy(alpha = 0.25f) else Color.Transparent)
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        if (!file.present || token == null) {
            CouldntShow(icon = R.drawable.ic_wave, words = "Not on your computer", ink = ink, open = open)
            return@Box
        }

        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                // Play / Pause / Loading / Error disc
                val discLabel = when {
                    isFetching -> "Loading the recording"
                    failed -> "Couldn’t load the recording"
                    isPlaying -> "Pause"
                    else -> "Play"
                }
                Box(
                    Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(ink.copy(alpha = 0.12f))
                        .clickable(enabled = !isFetching, role = Role.Button) {
                            when {
                                isPlaying -> playback.pause()
                                isCurrent -> scope.launch { playback.resume() }
                                else -> begin(0.0)
                            }
                        }
                        .semantics { contentDescription = discLabel },
                    contentAlignment = Alignment.Center,
                ) {
                    when {
                        isFetching -> CircularProgressIndicator(Modifier.size(16.dp), color = ink, strokeWidth = 2.dp)
                        failed -> Icon(
                            painterResource(R.drawable.ic_play_off),
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                            tint = brand.flag,
                        )
                        isPlaying -> Icon(
                            painterResource(R.drawable.ic_pause),
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                            tint = ink,
                        )
                        else -> Icon(
                            painterResource(R.drawable.ic_play),
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                            tint = ink,
                        )
                    }
                }

                // Read-along transcript words (words first, no waveform)
                Column(Modifier.weight(1f, fill = false).padding(top = 4.dp)) {
                    if (transcript.isEmpty()) {
                        BasicText(
                            VoiceNoteState.waitingLabel(voice?.state),
                            style = small(unlit),
                        )
                    } else {
                        val heardIndex = if (isCurrent) {
                            words?.let { TimedWords.spokenIndex(it, (playback.heardPosition * 1000.0).toLong()) }
                        } else null
                        val wordRanges = remember(words, transcript) { words?.let { TimedWords.ranges(it, transcript) } }
                        val annotated = remember(transcript, wordRanges, heardIndex, isCurrent, ink, unlit) {
                            buildAnnotatedString {
                                append(transcript)
                                if (wordRanges == null || words == null) {
                                    addStyle(SpanStyle(color = ink), 0, transcript.length)
                                } else {
                                    addStyle(SpanStyle(color = if (isCurrent) unlit else ink), 0, transcript.length)
                                    wordRanges.forEachIndexed { index, range ->
                                        val isLit = !isCurrent || (heardIndex != null && index <= heardIndex)
                                        if (isLit) {
                                            addStyle(SpanStyle(color = ink), range.first, range.last + 1)
                                        }
                                        val seekAt = TimedWords.seekSeconds(words!!, index)
                                        if (seekAt != null) {
                                            addLink(
                                                LinkAnnotation.Clickable(
                                                    tag = "word-$index",
                                                    styles = TextLinkStyles(SpanStyle(color = if (isLit) ink else unlit)),
                                                ) { begin(seekAt) },
                                                range.first,
                                                range.last + 1,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                        BasicText(
                            annotated,
                            style = body(ink).copy(fontSize = 16.sp, lineHeight = 21.sp),
                        )
                    }
                }
            }

            // Foot: elapsed/length clock + speed pill (space always reserved so Play moves nothing)
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                BasicText(
                    VoiceNoteState.clockText(isCurrent, playback.heardPosition, measuredDurationMs),
                    style = small(ink.copy(alpha = 0.72f)).copy(fontFeatureSettings = "tnum"),
                )
                if (isCurrent) {
                    SpeedPillButton(
                        speed = playback.rate,
                        ink = ink,
                        onChanged = { next -> playback.chooseRate(next) },
                    )
                } else {
                    Spacer(Modifier.size(48.dp))
                }
            }
        }
    }
}
