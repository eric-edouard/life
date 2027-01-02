package com.ericedouard.life.pendant

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small

/** The pendant on its cord, its light as bright as `light`, 0 to 1, or in the lamp’s own colour (`led`). The words beside it say the same. */
@Composable
internal fun PendantPicture(light: Float, isSquare: Boolean = false, led: Color? = null) {
    val brand = Brand.current
    val case = brand.ink.copy(alpha = 0.22f).compositeOver(brand.page)
    Box(Modifier.fillMaxWidth().padding(vertical = 8.dp), Alignment.Center) {
        Canvas(Modifier.size(width = 108.dp, height = 216.dp)) {
            scale(size.width / 120f, size.height / 240f, pivot = Offset.Zero) {
                val cord = Path().apply {
                    moveTo(12f, 0f)
                    cubicTo(16f, 90f, 34f, 140f, 60f, 166f)
                    cubicTo(86f, 140f, 104f, 90f, 108f, 0f)
                }
                val center = Offset(60f, 180f)
                drawPath(cord, case, style = Stroke(width = 4f))
                if (led != null) drawCircle(led.copy(alpha = 0.2f), 58f, center)
                else drawCircle(brand.ink.copy(alpha = light * 0.13f), 20f + 40f * light, center)
                if (isSquare) {
                    drawRoundRect(case, Offset(24f, 144f), Size(72f, 72f), CornerRadius(20f))
                    drawRoundRect(brand.card, Offset(29f, 149f), Size(62f, 62f), CornerRadius(15f))
                } else {
                    drawCircle(case, 36f, center)
                    drawCircle(brand.card, 31f, center)
                }
                drawCircle(led ?: brand.ink.copy(alpha = light), if (led != null) 8f else 7f, center)
            }
        }
    }
}

private fun formatHeldAudioDuration(ms: Long): String {
    val totalSeconds = (ms / 1_000L).coerceAtLeast(1L)
    if (totalSeconds < 60L) return "${totalSeconds}s"
    val minutes = totalSeconds / 60L
    if (minutes < 60L) return "${minutes}m"
    val hours = minutes / 60L
    val remMinutes = minutes % 60L
    return if (remMinutes == 0L) "${hours}h" else "${hours}h ${remMinutes}m"
}

@Composable
internal fun JustHeardSection(latest: LatestTurns?, formatTime: (Long) -> String) {
    val brand = Brand.current
    val wordless = latest?.wordless
    if (wordless != null && wordless.seconds > 0.0 && wordless.blockedBy == null) {
        val duration = formatHeldAudioDuration((wordless.seconds * 1_000.0).toLong())
        val label = when {
            wordless.writingSeconds > 0.0 -> "Transcribing, $duration of audio left"
            wordless.queuedSeconds > 0.0 -> "$duration of audio waiting for transcription"
            else -> "Receiving audio, $duration"
        }
        Panel { BasicText(label, style = body(brand.muted)) }
    }
    val passages = latest?.passages?.filter { it.lines.isNotEmpty() }.orEmpty()
    if (passages.isEmpty()) {
        QuietNote(
            if (latest == null) "Waiting for your computer…"
            else "Words appear here after your computer transcribes speech.",
        )
        return
    }
    for (passage in passages) {
        key(passage.jobId) {
            var mediaOpen by remember(passage.jobId) { mutableStateOf(false) }
            Panel {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        BasicText(
                            passage.startMillis?.let(formatTime) ?: "",
                            style = small(brand.muted),
                        )
                        val voiceStatus = when (passage.voices) {
                            LatestTurns.Listening.Waiting -> "Waiting to identify"
                            LatestTurns.Listening.Identifying -> "Identifying voices"
                            LatestTurns.Listening.Off -> "Voices aren’t identified"
                            LatestTurns.Listening.Done, LatestTurns.Listening.Unknown -> null
                        }
                        voiceStatus?.let { BasicText(it, style = small(brand.muted)) }
                    }
                    if (passage.isMediaStretch && !mediaOpen) {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clickable(role = Role.Button) { mediaOpen = true }
                                .padding(vertical = 8.dp),
                        ) {
                            BasicText(passage.mediaFoldLabel, style = small(brand.muted))
                        }
                    } else {
                        for (line in passage.lines) {
                            JustHeardLine(line)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun JustHeardLine(line: LatestTurns.Turn) {
    val brand = Brand.current
    val isGuess = line.speaker.state == LatestTurns.VoiceState.Guess
    val label = line.speaker.displayName
    Row(
        Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {
                contentDescription = "${line.speaker.spokenName}. ${line.text}"
            },
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            Modifier
                .size(28.dp)
                .clip(CircleShape)
                .background(if (isGuess) brand.ai.copy(alpha = 0.16f) else brand.tint),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                painterResource(R.drawable.ic_person),
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = if (isGuess) brand.ai else brand.ink,
            )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            if (label != null) {
                BasicText(label, style = small(if (isGuess) brand.ai else brand.ink))
            }
            BasicText(line.text, style = body(brand.ink))
        }
    }
}

@Composable
internal fun PendantSwitchRow(title: String, isOn: Boolean, isEnabled: Boolean = true, set: (Boolean) -> Unit) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .toggleable(isOn, isEnabled, role = Role.Switch) {
                haptics.performHapticFeedback(if (it) HapticFeedbackType.ToggleOn else HapticFeedbackType.ToggleOff)
                set(it)
            }
            .padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(title, Modifier.weight(1f), style = body(if (isEnabled) brand.ink else brand.muted))
        Switch(
            isOn,
            onCheckedChange = null,
            enabled = isEnabled,
            colors = SwitchDefaults.colors(uncheckedTrackColor = brand.tint, uncheckedBorderColor = Color.Transparent),
        )
    }
}

@Composable
internal fun PendantChoiceRow(title: String, isPicked: Boolean, pick: () -> Unit) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .selectable(isPicked, role = Role.RadioButton) {
                haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                pick()
            }
            .padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(isPicked, onClick = null)
        BasicText(title, Modifier.weight(1f), style = body(brand.ink))
    }
}
