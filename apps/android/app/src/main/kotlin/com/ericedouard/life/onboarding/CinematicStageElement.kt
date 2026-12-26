package com.ericedouard.life.onboarding

import androidx.compose.animation.core.FastOutLinearInEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.isReducedMotion
import kotlinx.coroutines.delay

/** How a Day setup page enters and exits, propagated to every `dayPart` on the stage (`DayPresence` in `DayPage.swift`). */
data class DayPresence(
    val isShown: Boolean = true,
    val direction: Int = 1,
)

val LocalDayPresence = compositionLocalOf { DayPresence() }

private const val ENTER_DURATION_MS = 440
private const val EXIT_DURATION_MS = 200
private const val ENTER_STAGGER_MS = 55
private const val EXIT_STAGGER_MS = 18

/**
 * Staggered cinematic entrance/exit (`CinematicStageElement.swift`): animates opacity, `±12.dp` vertical travel,
 * and `3.dp -> 0.dp` blur (API 31+, minSdk is 33) with `order * 55 ms` enter and `order * 18 ms` exit delays.
 * Falls back to a plain cross-fade with zero travel or blur under [reduceMotion].
 */
@Composable
fun Modifier.stageElement(
    isPresented: Boolean,
    order: Int,
    direction: Int = 1,
    reduceMotion: Boolean = isReducedMotion,
): Modifier {
    val density = LocalDensity.current
    val travelPx = with(density) { 12.dp.toPx() }

    val enterSpec = remember(order, reduceMotion) {
        if (reduceMotion) tween<Float>(durationMillis = Motion.STANDARD_DURATION_MS)
        else tween(durationMillis = ENTER_DURATION_MS, delayMillis = order * ENTER_STAGGER_MS, easing = FastOutSlowInEasing)
    }
    val exitSpec = remember(order, reduceMotion) {
        if (reduceMotion) tween<Float>(durationMillis = Motion.STANDARD_DURATION_MS)
        else tween(durationMillis = EXIT_DURATION_MS, delayMillis = order * EXIT_STAGGER_MS, easing = FastOutLinearInEasing)
    }
    val floatSpec = if (isPresented) enterSpec else exitSpec

    val alpha by animateFloatAsState(
        targetValue = if (isPresented) 1f else 0f,
        animationSpec = floatSpec,
        label = "stageAlpha$order",
    )
    val offsetY by animateFloatAsState(
        targetValue = if (reduceMotion || isPresented) 0f else if (direction >= 0) travelPx else -travelPx,
        animationSpec = floatSpec,
        label = "stageOffset$order",
    )
    val blurDp by animateDpAsState(
        targetValue = if (reduceMotion || isPresented) 0.dp else 3.dp,
        animationSpec = if (reduceMotion) tween(Motion.STANDARD_DURATION_MS)
        else if (isPresented) tween(ENTER_DURATION_MS, delayMillis = order * ENTER_STAGGER_MS, easing = FastOutSlowInEasing)
        else tween(EXIT_DURATION_MS, delayMillis = order * EXIT_STAGGER_MS, easing = FastOutLinearInEasing),
        label = "stageBlur$order",
    )

    val blurModifier = if (blurDp > 0.1.dp) Modifier.blur(blurDp) else Modifier
    return this
        .then(blurModifier)
        .graphicsLayer {
            this.alpha = alpha
            this.translationY = offsetY
        }
}

/**
 * Marks the [order]-th part of a Day page (`0` picture, `1` title, `2` lead, `3` middle, `4` footBar):
 * enters and exits staggered in order and blocks taps while exiting.
 */
@Composable
fun Modifier.dayPart(order: Int): Modifier {
    val presence = LocalDayPresence.current
    val hitGuard = if (presence.isShown) {
        Modifier
    } else {
        Modifier.pointerInput(Unit) {
            awaitPointerEventScope {
                while (true) {
                    val event = awaitPointerEvent()
                    event.changes.forEach { it.consume() }
                }
            }
        }
    }
    return this
        .stageElement(isPresented = presence.isShown, order = order, direction = presence.direction)
        .then(hitGuard)
}

/**
 * Intra-step swap (`DaySwap` in `DayPage.swift`): lets the current sub-view exit part by part before the next enters.
 * While [id] stays the same, updates follow [value] in place.
 */
@Composable
fun <ID, Value> DaySwap(
    id: ID,
    value: Value,
    content: @Composable (Value) -> Unit,
) {
    val presence = LocalDayPresence.current
    val reduceMotion = isReducedMotion
    var held by remember { mutableStateOf<Pair<ID, Value>?>(null) }
    var isIn by remember { mutableStateOf(true) }

    LaunchedEffect(id, reduceMotion) {
        val current = held
        if (current == null || current.first == id) {
            held = id to value
            isIn = true
            return@LaunchedEffect
        }
        if (reduceMotion) {
            held = id to value
            isIn = true
            return@LaunchedEffect
        }
        isIn = false
        delay(OnboardingTimings.STAGE_EXIT_MS)
        held = id to value
        delay(OnboardingTimings.STAGE_HIDDEN_MS)
        isIn = true
    }

    val shown = held ?: (id to value)
    val stays = shown.first == id
    val localPresence = DayPresence(
        isShown = presence.isShown && isIn && stays,
        direction = if (presence.isShown) 1 else presence.direction,
    )
    CompositionLocalProvider(LocalDayPresence provides localPresence) {
        content(if (stays) value else shown.second)
    }
}

/**
 * Calm brand-token ambient glow behind the onboarding stage (`OnboardingAmbientGlow.swift`).
 * Uses `Brand.ai` at low opacity, adapting cleanly to dark and light themes.
 */
@Composable
fun OnboardingAmbientGlow(modifier: Modifier = Modifier) {
    val brand = Brand.current
    val dark = isSystemInDarkTheme()
    val topAlpha = if (dark) 0.14f else 0.09f
    val midAlpha = if (dark) 0.04f else 0.02f
    Box(
        modifier
            .fillMaxSize()
            .drawBehind {
                val radius = (size.maxDimension * 0.58f).coerceAtLeast(1f)
                drawRect(
                    brush = Brush.radialGradient(
                        0.0f to brand.ai.copy(alpha = topAlpha),
                        0.45f to brand.ai.copy(alpha = midAlpha),
                        1.0f to Color.Transparent,
                        center = Offset(size.width / 2f, 0f),
                        radius = radius,
                    ),
                )
            },
    )
}

/**
 * Quiet breathing Life glyph shown while resuming setup (`OnboardingFlowView.swift:38`).
 * Still under `isReducedMotion`.
 */
@Composable
fun BreathingLifeGlyph(modifier: Modifier = Modifier) {
    val brand = Brand.current
    val reduceMotion = isReducedMotion
    val pulse = if (reduceMotion) {
        1f
    } else {
        val transition = rememberInfiniteTransition(label = "lifeResumeBreath")
        val value by transition.animateFloat(
            initialValue = 0.42f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 1_200, easing = FastOutSlowInEasing),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "lifeResumeAlpha",
        )
        value
    }
    Box(
        modifier
            .fillMaxSize()
            .semantics { contentDescription = "Resuming setup" },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(R.drawable.ic_mark),
            contentDescription = null,
            tint = brand.ink,
            modifier = Modifier
                .size(48.dp)
                .graphicsLayer { alpha = pulse },
        )
    }
}
