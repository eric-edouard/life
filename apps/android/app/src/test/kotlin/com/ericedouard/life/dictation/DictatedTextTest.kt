package com.ericedouard.life.dictation

import com.ericedouard.life.dictation.DictatedText.Caret
import com.ericedouard.life.dictation.DictatedText.Landing
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The iPhone's cases for `DictatedText`. */
class DictatedTextTest {
    private fun at(words: String, text: String, from: Int, to: Int = from, now: String = text) =
        DictatedText.inserting(words, now, Caret(text, from, to))

    @Test fun `words land at the caret with the spaces they need`() {
        assertEquals("the keys", DictatedText.inserting(" the keys ", "", null)?.text)
        assertEquals("The keys are here.", DictatedText.inserting("are here.", "The keys", null)?.text)
        assertEquals(Landing("The keys are here.", 8), at("keys", "The are here.", 4))
        assertEquals(Landing("Keys the keys", 4), at("Keys", "the keys", 0))
        assertEquals("a selection is replaced", Landing("the door, please", 8), at("door", "the keys, please", 4, 8))
        assertEquals("the same words over their selection", Landing("the keys", 8), at("keys", "the keys", 4, 8))
        assertNull(at("  ", "same", 2))
    }

    @Test fun `a caret that no longer fits lands at the end`() {
        assertEquals(Landing("The kays here", 13), at("here", "The keys", 4, now = "The kays"))
        assertEquals("Hello", at("Hello", "", 18)?.text)
        assertEquals("Hi there", at("there", "Hi", 18)?.text)
        assertEquals("inside a character", "ok 😀 now", at("now", "ok 😀", 4)?.text)
        // The same to read, not the same letters: nothing of the kept place is used.
        assertEquals("cafe\u0301 now today", at("today", "caf\u00e9 now", 5, now = "cafe\u0301 now")?.text)
    }
}
