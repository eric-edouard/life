package com.ericedouard.life.voice

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.messaging.TimedWords
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * A passage of spoken words with read-along highlighting and Play (`ReadAlong.swift`).
 * Reuses the app's single shared `PlaybackStore` (one sound at a time, quiet ranges guaranteed before sound starts)
 * and `SpeedPillButton`.
 */
@Composable
fun ReadAlong(
    source: ReadAlongSource,
    playback: PlaybackStore,
    clips: ClipAudio,
    pairingId: () -> String?,
    modifier: Modifier = Modifier,
    isDimmedBeforePlay: Boolean = true,
    isVoiceCard: Boolean = false,
    showsSpeed: Boolean = true,
    ink: Color = Brand.current.ink,
    unlitColor: Color = Brand.current.muted,
    waiting: String? = null,
    anotherMoment: (() -> Unit)? = null,
    coordinator: RecordingPlayCoordinator = remember(playback, clips) { RecordingPlayCoordinator(playback, clips, pairingId) },
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val id = source.playbackID
    val hasAudio = source.audio is ReadAlongSource.Audio.Clip
    val isCurrent = hasAudio && playback.playingID == id
    val isPlaying = isCurrent && playback.isPlaying
    var speed by remember(id) { mutableStateOf(1f) }
    val activeSpeed = if (isCurrent) playback.rate else speed

    var isFetching by remember(id) { mutableStateOf(false) }
    var showSpinner by remember(id) { mutableStateOf(false) }
    var failed by remember(id) { mutableStateOf(false) }
    var latestAttempt by remember(id) { mutableStateOf(0L) }
    var isAlive by remember(id) { mutableStateOf(true) }

    LaunchedEffect(isFetching) {
        if (isFetching) {
            delay(SPINNER_DELAY_MS)
            showSpinner = true
        } else {
            showSpinner = false
        }
    }

    DisposableEffect(id, coordinator) {
        isAlive = true
        onDispose {
            isAlive = false
            coordinator.cancel(id.takeIf { hasAudio })
        }
    }

    fun chooseSpeed(next: Float) {
        speed = next
        if (playback.playingID == id) playback.chooseRate(next)
    }

    fun begin(atSeconds: Double) {
        if (!hasAudio || isFetching) return
        val expectedPairing = pairingId()
        if (expectedPairing == null) {
            failed = true
            return
        }
        val attempt = coordinator.claim()
        latestAttempt = attempt
        if (isCurrent) {
            scope.launch {
                val ok = coordinator.playClip(source, atSeconds, attempt, expectedPairing) { isAlive }
                if (!ok && isAlive && attempt == latestAttempt && coordinator.isCurrent(attempt, expectedPairing)) failed = true
            }
            return
        }
        isFetching = true
        failed = false
        scope.launch {
            val played = coordinator.playClip(source, atSeconds, attempt, expectedPairing, speed) { isAlive }
            if (!isAlive) return@launch
            if (played && playback.playingID == id && playback.rate != speed) playback.chooseRate(speed)
            if (attempt == latestAttempt) isFetching = false
            if (!played && attempt == latestAttempt && coordinator.isCurrent(attempt, expectedPairing)) failed = true
        }
    }

    val duration = source.clipDurationSeconds ?: playback.duration
    val progress = if (isCurrent && duration != null && duration > 0.0) {
        ((playback.heardPosition - source.start) / duration).coerceIn(0.0, 1.0).toFloat()
    } else {
        0f
    }

    Row(
        modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.Top,
    ) {
        if (hasAudio) {
            if (isVoiceCard) {
                ReadAlongPlayButton(
                    isPlaying = isPlaying,
                    isFetching = isFetching,
                    showSpinner = showSpinner,
                    failed = failed,
                    ink = ink,
                    discBackground = brand.card,
                    onClick = {
                        when {
                            isPlaying -> playback.pause()
                            isCurrent -> scope.launch { playback.resume() }
                            else -> begin(0.0)
                        }
                    },
                )
            } else {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    ReadAlongPlayButton(
                        isPlaying = isPlaying,
                        isFetching = isFetching,
                        showSpinner = showSpinner,
                        failed = failed,
                        ink = ink,
                        discBackground = Color.Transparent,
                        onClick = {
                            when {
                                isPlaying -> playback.pause()
                                isCurrent -> scope.launch { playback.resume() }
                                else -> begin(0.0)
                            }
                        },
                    )
                    if (showsSpeed) {
                        SpeedPillButton(speed = activeSpeed, ink = ink, onChanged = ::chooseSpeed)
                    }
                }
            }
        }

        Column(
            Modifier.weight(1f).padding(top = if (isVoiceCard) 2.dp else 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (isVoiceCard) {
                source.before?.takeIf { it.text.isNotEmpty() }?.let { before ->
                    PrecedingLine(before, brand.muted)
                }
            }

            if (waiting != null && source.text.isEmpty()) {
                BasicText(waiting, style = small(unlitColor))
            } else {
                ReadAlongWords(
                    source = source,
                    isCurrent = isCurrent,
                    heardPositionSeconds = playback.heardPosition,
                    isDimmedBeforePlay = isDimmedBeforePlay,
                    lit = ink,
                    unlit = unlitColor,
                    isVoiceCard = isVoiceCard,
                    onSeek = ::begin,
                )
            }

            if (isVoiceCard && isCurrent) {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .height(3.dp)
                        .clip(RoundedCornerShape(50))
                        .background(brand.tint),
                ) {
                    Box(
                        Modifier
                            .fillMaxWidth(progress)
                            .height(3.dp)
                            .background(ink, RoundedCornerShape(50)),
                    )
                }
            }

            if (isVoiceCard && ((showsSpeed && hasAudio) || anotherMoment != null)) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (showsSpeed && hasAudio) {
                        SpeedPillButton(speed = activeSpeed, ink = ink, onChanged = ::chooseSpeed)
                    }
                    if (anotherMoment != null) {
                        Box(
                            Modifier
                                .defaultMinSize(minHeight = 48.dp)
                                .clip(RoundedCornerShape(Brand.control))
                                .clickable(role = Role.Button, onClick = anotherMoment)
                                .padding(horizontal = 4.dp),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            BasicText(
                                "Another moment",
                                style = small(brand.muted).copy(fontWeight = FontWeight.SemiBold),
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * Colour-only timed transcript (`ReadAlongWords.swift`): words never change weight or size while lighting up,
 * so lines never shift. Tapping a timed word calls `onSeek` with its offset in seconds from the passage start.
 */
@Composable
fun ReadAlongWords(
    source: ReadAlongSource,
    isCurrent: Boolean,
    heardPositionSeconds: Double,
    modifier: Modifier = Modifier,
    isDimmedBeforePlay: Boolean = true,
    lit: Color = Brand.current.ink,
    unlit: Color = Brand.current.muted,
    isVoiceCard: Boolean = false,
    onSeek: (Double) -> Unit,
) {
    val isWhole = !isCurrent && !isDimmedBeforePlay
    val heardIndex = if (isCurrent) {
        source.litWord(((heardPositionSeconds - source.start) * 1000.0).toLong())
    } else {
        null
    }
    val wordRanges = remember(source.words, source.text) {
        source.words?.let { TimedWords.ranges(it, source.text) }
    }
    val isTappable = source.audio != null

    val annotated = remember(source.text, wordRanges, heardIndex, isWhole, isCurrent, isTappable, lit, unlit) {
        buildAnnotatedString {
            append(source.text)
            if (wordRanges == null || wordRanges.isEmpty()) {
                addStyle(SpanStyle(color = if (isWhole || isCurrent) lit else unlit), 0, source.text.length)
            } else {
                addStyle(SpanStyle(color = if (isWhole) lit else unlit), 0, source.text.length)
                wordRanges.forEachIndexed { index, range ->
                    val isLit = isWhole || (heardIndex != null && index <= heardIndex)
                    if (isLit) {
                        addStyle(SpanStyle(color = lit), range.first, range.last + 1)
                    }
                    if (isTappable) {
                        val seekAt = source.seekTimeOfWord(index)
                        if (seekAt != null) {
                            addLink(
                                LinkAnnotation.Clickable(
                                    tag = "word-$index",
                                    styles = TextLinkStyles(SpanStyle(color = if (isLit) lit else unlit)),
                                ) { onSeek(seekAt) },
                                range.first,
                                range.last + 1,
                            )
                        }
                    }
                }
            }
        }
    }

    val textStyle = if (isVoiceCard) {
        body(lit).copy(fontSize = 19.sp, lineHeight = 27.sp)
    } else {
        body(lit).copy(fontSize = 15.sp, lineHeight = 22.sp)
    }
    BasicText(
        text = annotated,
        modifier = modifier.semantics { contentDescription = source.text },
        style = textStyle,
    )
}

@Composable
private fun PrecedingLine(before: RequestForOwner.Clip.Before, color: Color) {
    val line = remember(before) {
        buildAnnotatedString {
            val speaker = before.by?.takeIf { it.isNotEmpty() }
            if (speaker != null) {
                withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append("$speaker: ") }
            }
            append(before.text)
        }
    }
    BasicText(line, style = small(color))
}

@Composable
internal fun ReadAlongPlayButton(
    isPlaying: Boolean,
    isFetching: Boolean,
    showSpinner: Boolean,
    failed: Boolean,
    ink: Color,
    discBackground: Color,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val label = when {
        isFetching -> "Loading the recording"
        failed -> "Couldn’t load the recording"
        isPlaying -> "Pause"
        else -> "Play"
    }
    Box(
        Modifier
            .size(48.dp)
            .clip(CircleShape)
            .background(discBackground)
            .clickable(enabled = !isFetching, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        if (showSpinner && isFetching) {
            CircularProgressIndicator(Modifier.size(18.dp), color = ink, strokeWidth = 2.dp)
        } else {
            val iconRes = when {
                failed -> R.drawable.ic_play_off
                isPlaying -> R.drawable.ic_pause
                else -> R.drawable.ic_play
            }
            Icon(
                painter = painterResource(iconRes),
                contentDescription = null,
                modifier = Modifier.size(20.dp),
                tint = if (failed) brand.flag else ink,
            )
        }
    }
}

private const val SPINNER_DELAY_MS = 250L
