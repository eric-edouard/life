package com.ericedouard.life.onboarding

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.ui.Brand

/**
 * Setup's progress at the top of each Day page (`DayTrack.swift`): the sun (or moon at night) along the day's arc,
 * and the hour underneath.
 */
@Composable
fun DayTrack(page: SetupPage, pages: List<SetupPage>, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val index = pages.indexOf(page).coerceAtLeast(0)
    val count = pages.size.coerceAtLeast(1)
    val targetPart = DayArc.part(index, count).toFloat()
    val part by animateFloatAsState(targetPart, tween(450), label = "daySunPart")

    Box(
        modifier
            .width(168.dp)
            .height(48.dp)
            .clearAndSetSemantics {
                contentDescription = "Setup, ${page.label}"
                stateDescription = "${index + 1} of $count"
                progressBarRangeInfo = ProgressBarRangeInfo(part, 0f..1f)
            },
        contentAlignment = Alignment.BottomCenter,
    ) {
        Canvas(Modifier.fillMaxWidth().height(40.dp).align(Alignment.TopCenter)) {
            drawArcTrack(brand, part, page.isAtNight, sunRadius = 4.5.dp.toPx(), strokeWidth = 2.dp.toPx())
        }
        BasicText(
            page.time,
            style = TextStyle(
                fontFamily = Brand.mono,
                fontWeight = FontWeight.Medium,
                fontSize = 13.sp,
                color = brand.muted,
            ),
        )
    }
}

/**
 * Interactive arc for `DayFinale` (`DayScrubber` in `DayTrack.swift`): every moment shown as a dot (filled once on),
 * and a sun/moon the user can tap or drag between moments.
 */
@Composable
fun DayScrubber(
    pages: List<SetupPage>,
    selected: SetupPage,
    isOn: (SetupPage) -> Boolean,
    onSelect: (SetupPage) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (pages.isEmpty()) return
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val index = pages.indexOf(selected).coerceAtLeast(0)
    val targetPart = DayArc.part(index, pages.size).toFloat()
    val part by animateFloatAsState(targetPart, tween(350), label = "dayScrubberSun")

    fun moveTo(x: Float, width: Float) {
        if (width <= 0f) return
        val nextIndex = DayArc.index(x, width, pages.size)
        val next = pages.getOrNull(nextIndex) ?: return
        if (next != selected) {
            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
            onSelect(next)
        }
    }

    Canvas(
        modifier
            .fillMaxWidth()
            .height(84.dp)
            .pointerInput(pages, selected) {
                detectTapGestures { offset -> moveTo(offset.x, size.width.toFloat()) }
            }
            .pointerInput(pages, selected) {
                detectHorizontalDragGestures { change, _ ->
                    change.consume()
                    moveTo(change.position.x, size.width.toFloat())
                }
            }
            .clearAndSetSemantics {
                contentDescription = "Time of day"
                stateDescription = "${selected.time}, ${selected.label}, ${if (isOn(selected)) "on" else "off"}"
            },
    ) {
        val full = arcPath(size.width, size.height)
        drawPath(full, brand.tint, style = Stroke(width = 2.5.dp.toPx(), cap = StrokeCap.Round))
        pages.forEachIndexed { idx, moment ->
            val pt = DayArc.point(DayArc.part(idx, pages.size), size.width, size.height)
            val center = Offset(pt.x, pt.y)
            val dotRadius = 5.dp.toPx()
            drawCircle(brand.page, dotRadius + 2.dp.toPx(), center)
            if (isOn(moment)) {
                drawCircle(brand.ink, dotRadius, center)
            } else {
                drawCircle(brand.muted, dotRadius, center, style = Stroke(width = 1.5.dp.toPx()))
            }
        }
        val sun = DayArc.point(part.toDouble(), size.width, size.height)
        drawSunOrMoon(Offset(sun.x, sun.y), 9.dp.toPx(), selected.isAtNight, brand.ink, brand.page)
    }
}

private fun DrawScope.drawArcTrack(
    brand: Brand,
    part: Float,
    isAtNight: Boolean,
    sunRadius: Float,
    strokeWidth: Float,
) {
    val full = arcPath(size.width, size.height)
    drawPath(full, brand.tint, style = Stroke(width = strokeWidth, cap = StrokeCap.Round))
    val measure = PathMeasure().apply { setPath(full, false) }
    val done = Path()
    measure.getSegment(0f, measure.length * part.coerceIn(0f, 1f), done, true)
    drawPath(
        done,
        brand.ink.copy(alpha = if (isAtNight) 0.45f else 1f),
        style = Stroke(width = strokeWidth, cap = StrokeCap.Round),
    )
    val sun = DayArc.point(part.toDouble(), size.width, size.height)
    drawSunOrMoon(Offset(sun.x, sun.y), sunRadius, isAtNight, brand.ink, brand.page)
}

private fun arcPath(width: Float, height: Float): Path {
    fun sx(x: Float) = x * width / DayArc.BOX_WIDTH
    fun sy(y: Float) = y * height / DayArc.BOX_HEIGHT
    return Path().apply {
        moveTo(sx(DayArc.p0.x), sy(DayArc.p0.y))
        cubicTo(
            sx(DayArc.p1.x), sy(DayArc.p1.y),
            sx(DayArc.p2.x), sy(DayArc.p2.y),
            sx(DayArc.p3.x), sy(DayArc.p3.y),
        )
    }
}

private fun DrawScope.drawSunOrMoon(
    center: Offset,
    radius: Float,
    isAtNight: Boolean,
    ink: Color,
    page: Color,
) {
    drawCircle(page, radius + 3.dp.toPx(), center)
    drawCircle(ink, radius, center)
    if (isAtNight) {
        // Carve out a quiet crescent with the page background.
        drawCircle(page, radius * 0.92f, Offset(center.x + radius * 0.56f, center.y - radius * 0.36f))
    }
}
