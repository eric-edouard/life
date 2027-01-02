package com.ericedouard.life.screen

import android.view.accessibility.AccessibilityManager
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DrawnTick
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import kotlinx.coroutines.delay

/** The last thing he sees here: drawn tick, calm title, optional reason, and tap-anywhere to move on once drawn. */
@Composable
internal fun ComputerScreenFinishView(
    finish: ComputerScreenFinish,
    onMoveOn: () -> Unit,
) {
    val brand = Brand.current
    val context = LocalContext.current
    val reduceMotion = isReducedMotion
    val risePx = if (reduceMotion) 0f else with(LocalDensity.current) { 12.dp.toPx() }
    val (word, why) = when (finish) {
        is ComputerScreenFinish.Done -> finish.label to finish.why
        is ComputerScreenFinish.Solved -> "Solved" to finish.why
        ComputerScreenFinish.Elsewhere, ComputerScreenFinish.Expired -> null to null
    }
    var isPresented by remember(finish) { mutableStateOf(false) }
    var canMoveOnByTap by remember(finish) { mutableStateOf(false) }

    val tickAlpha = remember(finish) { Animatable(0f) }
    val titleAlpha = remember(finish) { Animatable(0f) }
    val reasonAlpha = remember(finish) { Animatable(0f) }

    BackHandler { onMoveOn() }

    LaunchedEffect(finish) {
        if (word == null) {
            onMoveOn()
            return@LaunchedEffect
        }
        delay(ComputerScreenOutcomeTiming.LEAVE_DELAY_MILLIS)
        isPresented = true
        delay(ComputerScreenOutcomeTiming.TAP_UNLOCK_FROM_PRESENTED_MILLIS)
        canMoveOnByTap = true
        val accessibility = context.getSystemService(AccessibilityManager::class.java)
        val screenReader = accessibility?.isTouchExplorationEnabled == true
        val total = ComputerScreenOutcomeTiming.holdMillis(hasReason = why != null, isScreenReaderRunning = screenReader)
        val remaining = total - ComputerScreenOutcomeTiming.TAP_UNLOCK_AFTER_MILLIS
        if (remaining > 0L) delay(remaining)
        onMoveOn()
    }

    LaunchedEffect(isPresented, reduceMotion) {
        if (!isPresented) return@LaunchedEffect
        if (reduceMotion) tickAlpha.snapTo(1f)
        else tickAlpha.animateTo(1f, spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = ENTER_STIFFNESS))
    }
    LaunchedEffect(isPresented, reduceMotion) {
        if (!isPresented) return@LaunchedEffect
        if (reduceMotion) {
            titleAlpha.snapTo(1f)
        } else {
            delay(STAGGER_MILLIS)
            titleAlpha.animateTo(1f, spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = ENTER_STIFFNESS))
        }
    }
    LaunchedEffect(isPresented, reduceMotion) {
        if (!isPresented || why == null) return@LaunchedEffect
        if (reduceMotion) {
            reasonAlpha.snapTo(1f)
        } else {
            delay(STAGGER_MILLIS * 2)
            reasonAlpha.animateTo(1f, spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = ENTER_STIFFNESS))
        }
    }

    val interactionSource = remember { MutableInteractionSource() }
    Box(
        Modifier
            .fillMaxSize()
            .safeDrawingPadding()
            .padding(horizontal = 24.dp)
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                role = Role.Button,
                onClickLabel = "Continue",
                onClick = { if (canMoveOnByTap) onMoveOn() },
            )
            .semantics(mergeDescendants = true) {
                liveRegion = LiveRegionMode.Polite
                onClick(label = "Continue") {
                    onMoveOn()
                    true
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        if (word == null) return@Box
        Column(
            Modifier.widthIn(max = 360.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(24.dp),
        ) {
            Box(
                Modifier.graphicsLayer {
                    alpha = tickAlpha.value
                    translationY = (1f - tickAlpha.value) * risePx
                },
            ) {
                DrawnTick(isPresented = isPresented)
            }
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                BasicText(
                    word,
                    Modifier.graphicsLayer {
                        alpha = titleAlpha.value
                        translationY = (1f - titleAlpha.value) * risePx
                    },
                    style = heading(brand.ink),
                )
                why?.let {
                    BasicText(
                        it,
                        Modifier.graphicsLayer {
                            alpha = reasonAlpha.value
                            translationY = (1f - reasonAlpha.value) * risePx
                        },
                        style = body(brand.muted).copy(textAlign = TextAlign.Center),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

/** Matches SwiftUI `.smooth(duration: 0.44)` critically damped entrance spring. */
private const val ENTER_STIFFNESS = 204f
private const val STAGGER_MILLIS = 55L
