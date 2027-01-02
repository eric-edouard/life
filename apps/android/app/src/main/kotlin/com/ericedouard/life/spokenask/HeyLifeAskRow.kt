package com.ericedouard.life.spokenask

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import kotlin.math.PI
import kotlin.math.sin

/**
 * Calm borderless Thread banner for an active spoken "Hey Life" ask (`Listening`, live words, `Transcribing`,
 * `Answering`, `#5380` `Stop` on accepted/sent turns, `×` cancel on unsent wakes, `Send` once his words show, and
 * `#5494` refusal lines).
 */
@Composable
fun HeyLifeAskRow(
    state: SpokenAskState,
    isStopping: Boolean,
    onCancel: () -> Unit,
    onSend: () -> Unit,
    onStop: (askId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val phase = state.phase
    if (!state.showsBanner) return
    val brand = Brand.current
    val label = when (phase) {
        SpokenAskState.Phase.Listening -> "Listening…"
        SpokenAskState.Phase.Transcribing -> if (state.sent != null) "Sending…" else state.waitLine ?: state.waitingOn?.title ?: "Writing it down…"
        is SpokenAskState.Phase.Answering -> phase.step?.takeIf { it.isNotBlank() } ?: "Answering…"
        is SpokenAskState.Phase.EntryEnded -> phase.line
        is SpokenAskState.Phase.Ended -> when (phase.reason) {
            HeyLifeEnd.TranscriptionOff -> "Transcription is off."
            HeyLifeEnd.NoNews -> "No answer came back."
            HeyLifeEnd.SpokenCancelled -> HeyLifeCueRouter.SPOKEN_CANCELLED_LINE
            else -> return
        }
        is SpokenAskState.Phase.Answered -> return
    }
    val shownWords = state.sent ?: state.words
    val isWaitingForTap = state.waitingOn == HeyLifeWait.NeedsSend
    val isStoppable = phase is SpokenAskState.Phase.Answering || (state.sent != null && !state.isFinal)
    val isError = when (phase) {
        is SpokenAskState.Phase.Ended -> phase.reason != HeyLifeEnd.SpokenCancelled
        is SpokenAskState.Phase.EntryEnded ->
            phase.line.isNotBlank() && !HeyLifeCueRouter.isCalmWakeDismissal(phase.line)
        else -> false
    }

    Column(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.card)
            .padding(horizontal = 14.dp, vertical = 10.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (phase == SpokenAskState.Phase.Listening || phase == SpokenAskState.Phase.Transcribing || phase is SpokenAskState.Phase.Answering) {
                HeyLifeWaveformMark(
                    isListening = phase == SpokenAskState.Phase.Listening,
                    color = when {
                        isWaitingForTap -> brand.muted
                        phase == SpokenAskState.Phase.Listening -> brand.ink
                        else -> brand.ai
                    },
                    isStill = isWaitingForTap,
                )
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                BasicText(
                    label,
                    style = small(if (isError) brand.flag else brand.muted),
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!shownWords.isNullOrBlank() && phase !is SpokenAskState.Phase.EntryEnded && phase !is SpokenAskState.Phase.Ended) {
                    BasicText(
                        shownWords,
                        style = body(brand.ink),
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            when {
                isStoppable -> Pill(if (isStopping) "Stopping…" else "Stop", primary = false) {
                    if (!isStopping) onStop(state.id)
                }
                state.canCancel -> IconButton(
                    onClick = onCancel,
                    modifier = Modifier.size(48.dp).semantics { contentDescription = "Cancel Hey Life" },
                ) {
                    Icon(
                        painterResource(R.drawable.ic_close),
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                        tint = brand.muted,
                    )
                }
            }
        }
        // Under his words, so the × stays where it was when they appear.
        if (state.canSend) Pill("Send", primary = true, Modifier.align(Alignment.End), onClick = onSend)
    }
}

/** Lightweight 5-bar Canvas waveform / breathing mark mirroring iOS `HeyLifeMark` (zero per-frame recompositions). */
@Composable
private fun HeyLifeWaveformMark(isListening: Boolean, color: Color, isStill: Boolean, modifier: Modifier = Modifier) {
    val reducedMotion = isReducedMotion || isStill
    val phase = if (reducedMotion) {
        null
    } else {
        rememberInfiniteTransition(label = "heyLifeMark").animateFloat(
            initialValue = 0f,
            targetValue = (2.0 * PI).toFloat(),
            animationSpec = infiniteRepeatable(
                tween(durationMillis = if (isListening) 1_200 else 2_400, easing = LinearEasing),
                RepeatMode.Restart,
            ),
            label = "heyLifePhase",
        )
    }
    Canvas(modifier.size(20.dp)) {
        val bars = Motion.HEY_LIFE_PROFILE.size
        val barWidth = size.width * 0.12f
        val gap = size.width * 0.09f
        val pitch = barWidth + gap
        val radius = CornerRadius(barWidth / 2f, barWidth / 2f)
        val radians = phase?.value ?: 0f
        val alpha = if (isListening || reducedMotion) 1f else 0.65f + 0.35f * sin(radians)
        val drawColor = color.copy(alpha = alpha.coerceIn(0.45f, 1f))
        for (index in 0 until bars) {
            val fraction = if (isListening) {
                Motion.heyLifeBarFraction(index, radians, reducedMotion)
            } else {
                Motion.heyLifeBarFraction(index, 0f, reducedMotion = true) * 0.72f
            }
            val barHeight = (size.height * fraction).coerceAtLeast(barWidth)
            val centerX = size.width / 2f + (index - bars / 2) * pitch
            drawRoundRect(
                color = drawColor,
                topLeft = Offset(centerX - barWidth / 2f, (size.height - barHeight) / 2f),
                size = Size(barWidth, barHeight),
                cornerRadius = radius,
            )
        }
    }
}
