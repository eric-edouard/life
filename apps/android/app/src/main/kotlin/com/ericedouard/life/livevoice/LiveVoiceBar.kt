package com.ericedouard.life.livevoice

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/**
 * The live voice bar at the top of the composer pill: live transcript (owner in `ink`, Life in `ai`, idle "Connecting" then "Listening" in `muted`),
 * level bars that move only while someone speaks, the voice's own settings, Mute, and End. Opens and closes by height and fade (fade only under reduced motion).
 */
@Composable
fun LiveVoiceBar(
    state: LiveVoiceState,
    onToggleMute: () -> Unit,
    onEnd: () -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val reduced = isReducedMotion
    val enter = if (reduced) fadeIn(Motion.standardSpec()) else expandVertically(Motion.riseSpec(), expandFrom = Alignment.Bottom, clip = true) + fadeIn(Motion.standardSpec())
    val exit = if (reduced) fadeOut(Motion.standardSpec()) else shrinkVertically(Motion.riseSpec(), shrinkTowards = Alignment.Bottom, clip = true) + fadeOut(Motion.standardSpec())

    // A plain holder, not state: keeping the last live words must not draw the bar again.
    val lastShown = remember { arrayOf(FrozenLiveBar()) }
    val shown = lastShown[0].updated(state).also { lastShown[0] = it }

    AnimatedVisibility(visible = state.isLive, enter = enter, exit = exit, modifier = modifier) {
        val brand = Brand.current
        val haptics = LocalHapticFeedback.current
        val displayWords = liveVoiceDisplayWords(shown.words, shown.isMuted, shown.phase)
        val wordsColor = when {
            shown.words.isEmpty() -> brand.muted
            shown.speaker == LiveVoiceState.Speaker.Life -> brand.ai
            else -> brand.ink
        }

        Column(Modifier.fillMaxWidth()) {
            // As far from the pill's top as the field's words are from its bottom.
            LiveVoiceWords(displayWords, wordsColor, Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 14.dp))

            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                LiveVoiceLevelBars(
                    speaker = state.speaking,
                    isMuted = shown.isMuted,
                    level = state.level,
                    modifier = Modifier.weight(1f),
                )

                FilledIconButton(
                    onClick = {
                        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                        onOpenSettings()
                    },
                    modifier = Modifier.padding(vertical = 2.dp),
                    colors = IconButtonDefaults.filledIconButtonColors(containerColor = brand.card, contentColor = brand.ink),
                ) {
                    Icon(painterResource(R.drawable.ic_settings), contentDescription = "Voice settings")
                }

                FilledIconButton(
                    onClick = {
                        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                        onToggleMute()
                    },
                    modifier = Modifier.padding(vertical = 2.dp).semantics {
                        contentDescription = if (shown.isMuted) "Unmute your microphone" else "Mute your microphone"
                    },
                    colors = IconButtonDefaults.filledIconButtonColors(
                        containerColor = if (shown.isMuted) brand.ink else brand.card,
                        contentColor = if (shown.isMuted) brand.page else brand.ink,
                    ),
                ) {
                    Icon(
                        painterResource(if (shown.isMuted) R.drawable.ic_mic_off else R.drawable.ic_mic),
                        contentDescription = null,
                    )
                }

                FilledIconButton(
                    onClick = {
                        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                        onEnd()
                    },
                    modifier = Modifier.padding(vertical = 2.dp).semantics {
                        contentDescription = "End the conversation"
                    },
                    colors = IconButtonDefaults.filledIconButtonColors(
                        containerColor = brand.flag,
                        contentColor = brand.page,
                    ),
                ) {
                    Icon(painterResource(R.drawable.ic_close), contentDescription = null)
                }
            }
        }
    }
}

/** 24 vertical level bars that animate smoothly to and from rest while someone speaks (never snapping). */
@Composable
private fun LiveVoiceLevelBars(
    speaker: LiveVoiceState.Speaker,
    isMuted: Boolean,
    level: Float,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val reduced = isReducedMotion
    val isMoving = speaker != LiveVoiceState.Speaker.None && !(isMuted && speaker == LiveVoiceState.Speaker.Owner)
    val activity by animateFloatAsState(
        targetValue = if (isMoving) 1f else 0f,
        animationSpec = Motion.finiteSpec(tween(240), reduced),
        label = "liveVoiceBarActivity",
    )
    val smoothedLevel by animateFloatAsState(
        targetValue = if (isMoving) (if (level > 0.05f) level else 0.55f).coerceIn(0.25f, 1f) else 0f,
        animationSpec = Motion.finiteSpec(tween(140), reduced),
        label = "liveVoiceBarLevel",
    )
    val barColor by animateColorAsState(
        targetValue = when (speaker) {
            LiveVoiceState.Speaker.Owner -> if (isMuted) brand.muted else brand.ink
            LiveVoiceState.Speaker.Life -> brand.ai
            LiveVoiceState.Speaker.None -> brand.muted
        },
        label = "liveVoiceBarColor",
    )
    val keepWaveRunning = (isMoving || activity > 0.01f) && !reduced
    val phase = if (keepWaveRunning) {
        val t by rememberInfiniteTransition(label = "liveVoiceBars").animateFloat(
            initialValue = 0f,
            targetValue = (2.0 * PI).toFloat(),
            animationSpec = infiniteRepeatable(tween(1_000, easing = LinearEasing), RepeatMode.Restart),
            label = "liveVoicePhase",
        )
        t
    } else 0f

    Row(
        modifier = modifier.height(28.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val envelope = (if (smoothedLevel > 0.01f) smoothedLevel else 0.55f) * activity
        repeat(BAR_COUNT) { i ->
            val wave = if (reduced) 0.55f else abs(sin(phase + i * 0.8f) * cos(phase * 0.6f + i * 0.33f))
            val h = 4f + wave * 22f * envelope
            Box(
                Modifier
                    .width(3.5.dp)
                    .height(h.dp)
                    .clip(CircleShape)
                    .background(barColor),
            )
        }
    }
}

/** One-shot notice shown in the composer status strip on `ended` with a message or microphone permission refusal, over the
 * one step that settles it when it is known. That step only opens a page: the notice stays until it is settled or he
 * dismisses it, so coming back moves nothing. */
@Composable
fun LiveVoiceStatusBar(
    state: LiveVoiceState,
    onDismiss: () -> Unit,
    onOpenStep: (LiveVoiceStep) -> Unit,
    modifier: Modifier = Modifier,
) {
    val notice = state.notice ?: return
    if (state.isLive) return
    val context = LocalContext.current
    val brand = Brand.current
    Column(
        modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        BasicText(
            notice,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            style = small(brand.muted),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (state.isPermissionRefused) {
                Pill("Open settings", primary = false) {
                    onDismiss()
                    context.startActivity(
                        Intent(
                            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.parse("package:${context.packageName}"),
                        ),
                    )
                }
            }
            state.step?.let { step -> Pill(step.label, primary = false) { onOpenStep(step) } }
            Pill("Dismiss", primary = false, onClick = onDismiss)
        }
    }
}

private const val BAR_COUNT = 24

/** Frozen snapshot of the bar's last live words, speaker color, and mute state so closing never blinks to "Listening". */
internal data class FrozenLiveBar(
    val speaker: LiveVoiceState.Speaker = LiveVoiceState.Speaker.None,
    val words: String = "",
    val isMuted: Boolean = false,
    val phase: LiveVoiceState.Phase = LiveVoiceState.Phase.Active,
) {
    fun updated(state: LiveVoiceState): FrozenLiveBar =
        if (state.isLive) {
            // Reconnecting, no word stands: the bar says why the open microphone answers nothing.
            val words = if (state.phase == LiveVoiceState.Phase.Reconnecting) "" else state.words
            FrozenLiveBar(state.speaker, words, state.isMuted, state.phase)
        } else {
            this
        }
}

/** Words shown in the live voice bar: spoken words, else "Connecting" until the voice is there to hear him, "Reconnecting" once lost, "Muted", or "Listening". */
internal fun liveVoiceDisplayWords(words: String, isMuted: Boolean, phase: LiveVoiceState.Phase): String =
    words.ifEmpty {
        when {
            phase == LiveVoiceState.Phase.Connecting -> "Connecting"
            phase == LiveVoiceState.Phase.Reconnecting -> "Reconnecting"
            isMuted -> "Muted"
            else -> "Listening"
        }
    }
