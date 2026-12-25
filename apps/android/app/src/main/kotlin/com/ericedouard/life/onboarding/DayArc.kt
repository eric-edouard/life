package com.ericedouard.life.onboarding

import kotlin.math.abs

/** The way of the sun over the day (`DayArc.swift`): one cubic bezier curve shared by `DayTrack` and `DayScrubber`. */
object DayArc {
    const val BOX_WIDTH = 353f
    const val BOX_HEIGHT = 84f

    data class Pt(val x: Float, val y: Float)

    val p0 = Pt(8f, 72f)
    val p1 = Pt(90f, -18f)
    val p2 = Pt(263f, -18f)
    val p3 = Pt(345f, 72f)

    private val points = listOf(p0, p1, p2, p3)

    /** Where the sun stands at `part` of the day (clamped 0..1), scaled to `width × height`. */
    fun point(part: Double, width: Float, height: Float): Pt {
        val t = part.coerceIn(0.0, 1.0)
        val r = 1.0 - t
        val w = doubleArrayOf(r * r * r, 3.0 * r * r * t, 3.0 * r * t * t, t * t * t)
        val x = points.indices.sumOf { w[it] * points[it].x }
        val y = points.indices.sumOf { w[it] * points[it].y }
        return Pt((x * width / BOX_WIDTH).toFloat(), (y * height / BOX_HEIGHT).toFloat())
    }

    /** The middle of one of `count` equal parts of the day. */
    fun part(index: Int, count: Int): Double = if (count > 0) (index + 0.5) / count else 0.0

    /** The index whose sun position is nearest to `x`, for a finger dragging on the arc. */
    fun index(x: Float, width: Float, count: Int): Int {
        if (count <= 0) return 0
        return (0 until count).minByOrNull { abs(point(part(it, count), width, BOX_HEIGHT).x - x) } ?: 0
    }
}
