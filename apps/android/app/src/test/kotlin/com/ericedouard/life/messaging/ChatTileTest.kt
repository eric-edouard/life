package com.ericedouard.life.messaging

import org.junit.Assert.assertEquals
import org.junit.Test

/** A chat picture's tile size from its data alone (ported verbatim from the iPhone's `ChatTileTests.swift`). */
class ChatTileTest {
    @Test fun aKnownSizeKeepsItsShapeWithinTheSide() {
        assertEquals(TileSize(260, 195), ChatTile.size(width = 4000, height = 3000, side = 260))
        assertEquals(TileSize(244, 325), ChatTile.size(width = 3000, height = 4000, side = 260))
        assertEquals(TileSize(260, 260), ChatTile.size(width = 500, height = 500, side = 260))
    }

    @Test fun anUnknownOrBrokenSizeIsASquare() {
        val square = TileSize(260, 260)
        assertEquals(square, ChatTile.size(width = null, height = null, side = 260))
        assertEquals(square, ChatTile.size(width = 800, height = null, side = 260))
        assertEquals(square, ChatTile.size(width = 0, height = 600, side = 260))
        assertEquals(square, ChatTile.size(width = -1, height = 600, side = 260))
    }

    @Test fun aPanoramaOrATallPictureIsHeldToTheBounds() {
        assertEquals(TileSize(260, 104), ChatTile.size(width = 10_000, height = 1000, side = 260))
        assertEquals(TileSize(195, 325), ChatTile.size(width = 1080, height = 1920, side = 260))
        assertEquals(TileSize(195, 325), ChatTile.size(width = 1000, height = 10_000, side = 260))
    }
}
