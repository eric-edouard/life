package com.ericedouard.life.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.dp

/** The onboarding checkmark, drawn along its stroke in `brand.ok` with one Confirm haptic as the stroke begins. */
@Composable
fun DrawnTick(isPresented: Boolean, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val reduceMotion = isReducedMotion
    val progress = remember { Animatable(0f) }

    LaunchedEffect(isPresented, reduceMotion) {
        if (isPresented) {
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
            if (reduceMotion) {
                progress.snapTo(1f)
            } else {
                progress.animateTo(
                    1f,
                    animationSpec = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = DRAW_STIFFNESS),
                )
            }
        } else {
            progress.snapTo(0f)
        }
    }

    Canvas(modifier.size(TICK_BOX_DP.dp)) {
        val fraction = progress.value
        if (fraction <= 0f) return@Canvas
        val full = Path().apply {
            moveTo(size.width * 0.14f, size.height * 0.54f)
            lineTo(size.width * 0.40f, size.height * 0.79f)
            lineTo(size.width * 0.86f, size.height * 0.24f)
        }
        val segment = Path()
        val measure = PathMeasure().apply { setPath(full, false) }
        measure.getSegment(0f, measure.length * fraction, segment, true)
        drawPath(
            path = segment,
            color = brand.ok,
            style = Stroke(
                width = TICK_STROKE_DP.dp.toPx(),
                cap = StrokeCap.Round,
                join = StrokeJoin.Round,
            ),
        )
    }
}

private const val TICK_BOX_DP = 52
private const val TICK_STROKE_DP = 3.5f
/** Matches SwiftUI `.smooth(duration: 0.72)` critically damped spring. */
private const val DRAW_STIFFNESS = 76f
