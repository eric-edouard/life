package com.ericedouard.life.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NewWordsTest {
    @Test fun wordsComeInOneAfterTheOtherAndNeverFallBehind() {
        val words = NewWords()
        words.grew(20, now = 0)
        assertEquals(listOf(NewWords.Fresh(0, 20, 0, 20 * NewWords.GLYPH)), words.fresh)
        // The next ones wait for those before them.
        words.grew(30, now = 10 * NewWords.GLYPH)
        assertEquals(20 * NewWords.GLYPH, words.fresh.last().begins)
        // However fast they come, the last is in one sweep after it came.
        for (step in 1..40) words.grew(30 + step * 20, now = 10 * NewWords.GLYPH + step * 10_000_000L)
        val now = 10 * NewWords.GLYPH + 400_000_000L
        assertEquals(now + NewWords.SWEEP, words.fresh.last().ends)
        assertTrue(words.fresh.zipWithNext().all { (a, b) -> a.ends <= b.begins && b.begins <= b.ends })
        assertTrue(words.isMoving(now))
        assertFalse(words.isMoving(now + NewWords.SWEEP + NewWords.FADE))
    }

    @Test fun whatWasShownOrCameWholeNeverFades() {
        val whole = NewWords()
        whole.grew(NewWords.MOST + 1, now = 0)
        assertFalse(whole.isMoving(0))
        // A mark healed away and back takes only what is new.
        whole.grew(NewWords.MOST - 1, now = 1)
        assertFalse(whole.isMoving(1))
        whole.grew(NewWords.MOST + 4, now = 2)
        assertEquals(listOf(NewWords.MOST - 1), whole.fresh.map { it.from })
    }

    /** A link's address folds away as it closes: the words after it come in once. */
    @Test fun wordsWrittenOverComeInOnce() {
        val words = NewWords()
        words.grew(50, now = 0)
        words.grew(10, now = 1)
        words.grew(55, now = 2)
        assertEquals(listOf(10 to 55), words.fresh.map { it.from to it.to })
    }
}
