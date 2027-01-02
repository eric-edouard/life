package com.ericedouard.life.thread

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.R
import com.ericedouard.life.cards.SecuritySettingsPill
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * In-place biometric check on a live Ask Life answer (`InlineFaceIDRow.swift`, row A097).
 * Launches Android's framework `BiometricPrompt` automatically once while `RESUMED`;
 * verified shows a calm sage tick and fades out after 0.8s; cancel/error shows "Not confirmed" + "Try again".
 */
@Composable
internal fun InlineFaceIDRow(
    live: LiveAnswer,
    confirm: suspend (ref: String, cardVersion: String) -> Boolean,
    modifier: Modifier = Modifier,
) {
    val check = live.faceID ?: return
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current
    var isGone by remember(check.ref) { mutableStateOf(false) }

    fun confirmIfReady() {
        if (!lifecycle.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        if (live.faceID?.ref != check.ref) return
        if (!check.begin()) return
        val job = scope.launch {
            runBegunInlineFaceIDCheck(live, check, confirm)
        }
        job.invokeOnCompletion { cause ->
            if (cause != null) check.ended(isVerified = false)
        }
    }

    LaunchedEffect(check.ref, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            confirmIfReady()
        }
    }

    LaunchedEffect(check.ref, check.phase) {
        when (check.phase) {
            InlineFaceID.Phase.Verified -> {
                delay(800)
                isGone = true
            }
            InlineFaceID.Phase.Confirming -> confirmIfReady()
            InlineFaceID.Phase.NotConfirmed -> {}
        }
    }

    AnimatedVisibility(visible = !isGone, exit = fadeOut(), modifier = modifier.fillMaxWidth()) {
        Column(
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                when (check.phase) {
                    InlineFaceID.Phase.Confirming -> CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = brand.muted)
                    InlineFaceID.Phase.Verified -> Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(16.dp), tint = brand.ok)
                    InlineFaceID.Phase.NotConfirmed -> Icon(painterResource(R.drawable.ic_lock), contentDescription = null, Modifier.size(16.dp), tint = brand.muted)
                }
                BasicText(
                    check.line,
                    style = body(if (check.phase == InlineFaceID.Phase.Confirming) brand.muted else brand.ink),
                )
                if (check.phase == InlineFaceID.Phase.NotConfirmed) {
                    Pill("Try again", primary = false) { check.retry() }
                }
            }
            check.refusal?.takeIf { check.phase == InlineFaceID.Phase.NotConfirmed }?.let { refusal ->
                BasicText(refusal.why, style = small(brand.flag))
                if (refusal.missing != null) SecuritySettingsPill()
            }
        }
    }
}

/** Runs an already-begun inline biometric check, resetting it to `NotConfirmed` on cancellation or error. */
internal suspend fun runBegunInlineFaceIDCheck(
    live: LiveAnswer,
    check: InlineFaceID,
    confirm: suspend (ref: String, cardVersion: String) -> Boolean,
) {
    var completed = false
    try {
        val isVerified = confirm(check.ref, check.cardVersion)
        completed = true
        // Ignore stale outcome if a newer check replaced this one meanwhile.
        if (live.faceID?.ref == check.ref) check.ended(isVerified) else check.ended(isVerified = false)
    } finally {
        if (!completed) check.ended(isVerified = false)
    }
}
