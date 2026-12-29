package com.ericedouard.life.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LandedWordsTest {
    @Test fun aLongDictationFadesInWholeWithinOneSweep() {
        val words = NewWords()
        words.landed(40, 4_000, now = 0)
        assertEquals(listOf(NewWords.Fresh(40, 4_000, 0, NewWords.SWEEP)), words.fresh)
        assertTrue(words.isMoving(NewWords.SWEEP))
        assertFalse(words.isMoving(NewWords.SWEEP + NewWords.FADE))
    }

    @Test fun theFieldRestsOnTheirEndAndATextThatFitsNeverMoves() {
        assertEquals(600, LandedWords.rest(at = 0, viewport = 400, top = 960, bottom = 1_000))
        assertEquals(0, LandedWords.rest(at = 0, viewport = 400, top = 200, bottom = 240))
        assertEquals("words put in above what shows", 80, LandedWords.rest(at = 300, viewport = 400, top = 80, bottom = 120))
    }
}
