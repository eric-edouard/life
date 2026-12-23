package com.ericedouard.life.dictation

import org.junit.Assert.assertEquals
import org.junit.Test

/** The iPhone's `ComposerPreviewTests`, on what he reads. */
class StableWordsTest {
    private val words = StableWords()

    private fun after(vararg hearings: String): String {
        hearings.forEach(words::take)
        return words.shown
    }

    @Test fun `every heard word shows at once, never with a pause's period`() {
        assertEquals("Please bring the", after("Please bring the."))
        assertEquals("Please bring the blue note", after("Please bring the blue note"))
        assertEquals("Please bring the blue notebook from", after("Please bring the blue notebook from"))
    }

    @Test fun `a settled word never changes, nor goes`() {
        after("Please bring the", "Please bring the blue note", "Please bring the blue notebook from")
        assertEquals("Please bring the blue notebook from the", after("Please bring the green notebook from the"))
        assertEquals("Please bring the blue notebook from the", after("Please bring"))
    }

    @Test fun `hearings that join earlier words don't double or lose later ones`() {
        after("Please bring the blue notebook from", "Please bring the blue notebook from the")
        after("Please bring green notebook from the kitchen", "Please bring green notebook from the kitchen now")
        after("Bring green notebook from the kitchen now please", "Green notebook from the kitchen now please thanks")
        assertEquals("Please bring the blue notebook from the kitchen now please thanks", after("Green notebook from the kitchen now please thanks."))
    }

    @Test fun `words taken back are no trouble, however many`() {
        after("please bring the blue", "please bring the blue notebook", "please bring", "please bring the", "please")
        assertEquals("please bring the blue", words.shown.removeSuffix(" notebook"))
        assertEquals("please bring the blue", StableWords().apply { take(""); take("please bring the blue") }.shown)
    }
}
