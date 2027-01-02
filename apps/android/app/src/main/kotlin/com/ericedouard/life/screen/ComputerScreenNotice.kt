package com.ericedouard.life.screen

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import kotlinx.coroutines.launch

/** Pure copy table for every `ComputerScreenView.Phase` (ported from `ComputerScreenNotice.swift`, B127). */
internal object ComputerScreenNotice {
    data class Words(val title: String, val line: String? = null)

    fun words(phase: ComputerScreenView.Phase): Words = when (phase) {
        ComputerScreenView.Phase.Connecting, ComputerScreenView.Phase.Live -> Words("")
        ComputerScreenView.Phase.UnknownPhone ->
            Words("Your computer doesn’t know this phone right now", "Pair again to see its screen.")
        is ComputerScreenView.Phase.NeedsUpdate -> Words("Update Life first", phase.why)
        is ComputerScreenView.Phase.Lost -> Words("Your computer’s screen is gone", phase.why)
        is ComputerScreenView.Phase.Ended -> when (phase.why) {
            ComputerScreen.Ending.Another ->
                Words("Open on another phone", "Your computer shows its screen on one phone at a time.")
            ComputerScreen.Ending.Closed, ComputerScreen.Ending.Expired ->
                Words("Closed while you were away")
            ComputerScreen.Ending.Failed ->
                Words("Your computer couldn’t show its screen")
            ComputerScreen.Ending.Locked ->
                Words("Your computer is locked", "Unlock it at the computer to see its screen.")
            ComputerScreen.Ending.NoDisplay ->
                Words("Your computer has no display on", "Connect a display or wake your computer.")
            ComputerScreen.Ending.Off ->
                Words("See my computer is off", "Turn it on to see its screen and use it from here.")
            ComputerScreen.Ending.Permission ->
                Words(
                    "Let Life see your computer’s screen",
                    "On your computer, open System Settings, then Privacy & Security, then Screen & System Audio Recording, and turn on Life.",
                )
            ComputerScreen.Ending.Revoked ->
                Words("This phone is no longer paired", "Pair again to see your computer’s screen.")
            ComputerScreen.Ending.Stopped ->
                Words("Stopped on your computer")
            ComputerScreen.Ending.Unsupported ->
                Words(
                    "This computer can’t show its screen",
                    "A Windows computer needs graphics that can make HEVC video. Try its newest graphics driver.",
                )
        }
    }
}

/** What stands where the screen would, while it opens and once it ended: why, and the one thing to do. */
@Composable
internal fun ComputerScreenNoticeView(
    phase: ComputerScreenView.Phase,
    canUnlock: Boolean,
    unlockCaption: String?,
    macStepId: String?,
    onRefreshSettingsIfNeeded: suspend () -> Unit,
    onTurnOnScreenOnPhone: suspend () -> String?,
    onUnlockHost: suspend () -> HostUnlock.Outcome,
    onOpen: () -> Unit,
    onPair: () -> Unit,
    onOpenUpdates: () -> Unit,
    computerStepButton: @Composable (stepId: String) -> Unit,
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val reducedMotion = isReducedMotion
    var isTurningOn by remember { mutableStateOf(false) }
    var isUnlocking by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(phase) {
        failure = null
        if (phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Off) ||
            phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Permission) ||
            phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Locked)
        ) {
            onRefreshSettingsIfNeeded()
        }
    }

    val transitionMillis = if (reducedMotion) 0 else PHASE_TRANSITION_MILLIS
    Box(
        Modifier
            .fillMaxSize()
            .background(brand.page)
            .safeDrawingPadding()
            .padding(horizontal = 24.dp),
        contentAlignment = Alignment.Center,
    ) {
        AnimatedContent(
            targetState = phase,
            transitionSpec = {
                fadeIn(tween(transitionMillis)) togetherWith fadeOut(tween(transitionMillis))
            },
            label = "computerScreenNoticePhase",
        ) { shownPhase ->
            Column(
                // Large text in a short window scrolls. The same room above and below keeps it centred and clear of Close.
                Modifier.widthIn(max = 360.dp).verticalScroll(rememberScrollState()).padding(vertical = BAR_ROOM),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                // Keep the preparing state visible while fading out into Live so "Try again" never flashes.
                if (shownPhase == ComputerScreenView.Phase.Connecting || shownPhase == ComputerScreenView.Phase.Live) {
                    CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = brand.muted)
                    BasicText("Getting your computer ready…", style = body(brand.muted))
                } else {
                    val words = ComputerScreenNotice.words(shownPhase)
                    val subtitle = failure
                        ?: if (canUnlock) unlockCaption ?: "Unlock it to see its screen."
                        else words.line
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        BasicText(words.title, style = heading(brand.ink).copy(textAlign = TextAlign.Center))
                        subtitle?.let { line ->
                            BasicText(line, style = body(brand.muted).copy(textAlign = TextAlign.Center))
                        }
                    }
                    when {
                        shownPhase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Off) -> {
                            Pill(if (isTurningOn) "Turning on…" else "Turn it on", primary = true) {
                                if (isTurningOn) return@Pill
                                isTurningOn = true
                                failure = null
                                scope.launch {
                                    val error = onTurnOnScreenOnPhone()
                                    if (error == null) onOpen() else failure = error
                                    isTurningOn = false
                                }
                            }
                        }
                        canUnlock -> {
                            Pill(if (isUnlocking) "Unlocking…" else "Unlock", primary = true) {
                                if (isUnlocking) return@Pill
                                isUnlocking = true
                                failure = null
                                scope.launch {
                                    try {
                                        when (val outcome = onUnlockHost()) {
                                            // Opened meanwhile, what this page says is old: its screen can show.
                                            is HostUnlock.Outcome.Unlocked, is HostUnlock.Outcome.AlreadyOpen -> onOpen()
                                            HostUnlock.Outcome.Cancelled -> Unit
                                            is HostUnlock.Outcome.Failed -> failure = outcome.why
                                        }
                                    } finally {
                                        isUnlocking = false
                                    }
                                }
                            }
                        }
                        shownPhase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Unsupported) -> Unit
                        // A pairing that ended can't open it, however often he tries.
                        shownPhase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Revoked) ->
                            Pill("Pair again", primary = true, onClick = onPair)
                        shownPhase == ComputerScreenView.Phase.UnknownPhone -> {
                            Pill("Pair again", primary = true, onClick = onPair)
                            Pill("Try again", primary = false, onClick = onOpen)
                        }
                        shownPhase is ComputerScreenView.Phase.NeedsUpdate -> {
                            Pill("Open Updates", primary = true, onClick = onOpenUpdates)
                            Pill("Try again", primary = false, onClick = onOpen)
                        }
                        else -> {
                            val stepId = if (shownPhase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Permission)) {
                                macStepId
                            } else null
                            if (stepId != null) {
                                computerStepButton(stepId)
                            }
                            Pill("Try again", primary = stepId == null, onClick = onOpen)
                        }
                    }
                }
            }
        }
    }
}

/** The page's top bar: a 44 dp Close and its 12 dp above and below. */
private val BAR_ROOM = 68.dp

internal const val PHASE_TRANSITION_MILLIS = 220
