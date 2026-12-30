package com.ericedouard.life.voice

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
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * Inline owner-voice recovery control shared by voice-refused thread entries and Pendant "Maybe you" rows
 * (`OwnerVoiceConfirmControl.swift`, rows A036 & C68).
 *
 * Strictly owner-initiated: tapping "That was me" opens the clip using the shared `PlaybackStore`, prompts
 * "Is this you?", and confirms on "Me" with one automatic retry, then offers the pill again; a rare refusal
 * hides quietly. `confirm` also runs the refused request (`ThreadModel.confirmVoice`).
 */
@Composable
internal fun OwnerVoiceConfirmControl(
    clip: VoiceClip,
    playback: PlaybackStore,
    currentVoicePairingId: () -> String?,
    ownerVoiceFor: (String) -> OwnerVoiceAPI?,
    voicePairingId: String?,
    modifier: Modifier = Modifier,
    actionLabel: String = OwnerVoiceRecovery.ACTION_LABEL,
    confirm: suspend (VoiceClip) -> Boolean,
    onConfirmFinished: (OwnerVoiceRecovery.ConfirmState) -> Unit = {},
) {
    val originVoicePairing = voicePairingId ?: return
    if (currentVoicePairingId() != originVoicePairing) return
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val playbackId = "owner-voice:$originVoicePairing:${clip.id}"
    var state by remember(originVoicePairing, clip.id) { mutableStateOf(OwnerVoiceRecovery.ConfirmState.Ready) }

    LaunchedEffect(state, originVoicePairing, clip.id) {
        if (state != OwnerVoiceRecovery.ConfirmState.Listening) return@LaunchedEffect
        val api = ownerVoiceFor(originVoicePairing) ?: run {
            state = OwnerVoiceRecovery.ConfirmState.Hidden
            onConfirmFinished(OwnerVoiceRecovery.ConfirmState.Hidden)
            return@LaunchedEffect
        }
        val wav = try {
            api.sound(clip)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            return@LaunchedEffect
        }
        if (currentVoicePairingId() != originVoicePairing) {
            playback.stopIf(playbackId)
            state = OwnerVoiceRecovery.ConfirmState.Hidden
            onConfirmFinished(OwnerVoiceRecovery.ConfirmState.Hidden)
            return@LaunchedEffect
        }
        playback.playBytes(playbackId, wav)
    }

    DisposableEffect(originVoicePairing, clip.id) {
        onDispose { playback.stopIf(playbackId) }
    }

    when (state) {
        OwnerVoiceRecovery.ConfirmState.Hidden -> {}
        OwnerVoiceRecovery.ConfirmState.Ready -> Pill(actionLabel, primary = false, modifier = modifier) {
            state = OwnerVoiceRecovery.ConfirmState.Listening
        }
        OwnerVoiceRecovery.ConfirmState.Listening, OwnerVoiceRecovery.ConfirmState.Confirming -> {
            val isConfirming = state == OwnerVoiceRecovery.ConfirmState.Confirming
            Column(
                modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Brand.panel))
                    .background(brand.tint)
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                BasicText(OwnerVoiceRecovery.CONFIRM_PROMPT, style = small(brand.muted))
                BasicText(clip.said, style = body(brand.ink))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Pill(
                        if (isConfirming) "Confirming…" else OwnerVoiceRecovery.CONFIRM_BUTTON_LABEL,
                        primary = true,
                    ) {
                        if (isConfirming) return@Pill
                        playback.stopIf(playbackId)
                        if (currentVoicePairingId() != originVoicePairing || ownerVoiceFor(originVoicePairing) == null) {
                            state = OwnerVoiceRecovery.ConfirmState.Hidden
                            onConfirmFinished(OwnerVoiceRecovery.ConfirmState.Hidden)
                            return@Pill
                        }
                        state = OwnerVoiceRecovery.ConfirmState.Confirming
                        scope.launch {
                            val outcome = OwnerVoiceRecovery.confirmWithSingleRetry(
                                stillValid = { currentVoicePairingId() == originVoicePairing },
                            ) {
                                confirm(clip)
                            }
                            if (currentVoicePairingId() != originVoicePairing) return@launch
                            state = outcome
                            // The pill again: nothing finished, and its clip is still needed.
                            if (outcome != OwnerVoiceRecovery.ConfirmState.Ready) onConfirmFinished(outcome)
                        }
                    }
                    if (!isConfirming) {
                        Pill("Cancel", primary = false) {
                            playback.stopIf(playbackId)
                            state = OwnerVoiceRecovery.ConfirmState.Ready
                        }
                    }
                }
            }
        }
        OwnerVoiceRecovery.ConfirmState.Added -> OwnerVoiceAddedLine(modifier)
    }
}

/** Shared calm-sage confirmation row shown after a clip is confirmed as the owner's voice. */
@Composable
internal fun OwnerVoiceAddedLine(modifier: Modifier = Modifier) {
    val brand = Brand.current
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(16.dp), tint = brand.ok)
        BasicText(OwnerVoiceRecovery.ADDED_MESSAGE, style = small(brand.ink))
    }
}
