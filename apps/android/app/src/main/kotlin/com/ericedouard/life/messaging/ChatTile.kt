package com.ericedouard.life.messaging

import kotlin.math.roundToInt

/** A chat picture tile's size in dp, decided from the message's data alone before any byte loads. */
data class TileSize(val width: Int, val height: Int)

/**
 * The one size a chat picture's tile takes (a photo, a video, a GIF), ported from the iPhone's `ChatTile.swift`: its tint,
 * its picture and its failure all draw in this box, so a row never changes height as it loads. An unknown or broken size is
 * a `side` square; a panorama or tall video is held to the bounds and cropped (a tap shows it whole).
 */
object ChatTile {
    /** The widest and narrowest aspect ratio a tile gets: a tall video keeps room for its play mark and time. */
    const val WIDEST = 2.5
    const val NARROWEST = 0.6
    /** A tile's most height in widths: a portrait stands taller than a landscape is wide. */
    const val TALLEST = 1.25
    const val SIDE = 260

    fun size(width: Int?, height: Int?, side: Int = SIDE): TileSize {
        if (width == null || height == null || width <= 0 || height <= 0) return TileSize(side, side)
        val aspect = (width.toDouble() / height.toDouble()).coerceIn(NARROWEST, WIDEST)
        val shownWidth = minOf(side.toDouble(), side * TALLEST * aspect)
        return TileSize(shownWidth.roundToInt(), (shownWidth / aspect).roundToInt())
    }
}
