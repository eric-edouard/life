package com.ericedouard.life.cards

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class EarlierDraftTest {
    @Test fun initialDraftShowsNoEarlierRow() {
        val state = EarlierDraftState().advance(
            currentRef = "req_1",
            replacesRef = null,
            currentWords = listOf("Hi Noa, I'll be late, sorry!"),
        )
        assertNull(state.earlierWords)
        assertEquals(listOf("Hi Noa, I'll be late, sorry!"), state.lastWords)
    }

    @Test fun sameCardRevisionCapturesPreviousDraftAsParagraphs() {
        val first = EarlierDraftState().advance(
            currentRef = "req_1",
            replacesRef = null,
            currentWords = listOf("Hey Pat", "Running ten minutes behind."),
        )
        val revised = first.advance(
            currentRef = "req_1",
            replacesRef = null,
            currentWords = listOf("Running 10 min late, see you soon!"),
        )
        assertEquals("Hey Pat\n\nRunning ten minutes behind.", revised.earlierWords)
        assertEquals(listOf("Running 10 min late, see you soon!"), revised.lastWords)
    }

    @Test fun unchangedDraftPreservesExistingEarlierDraft() {
        val revised = EarlierDraftState()
            .advance("req_1", null, listOf("Draft one"))
            .advance("req_1", null, listOf("Draft two"))
        val repeated = revised.advance("req_1", null, listOf("Draft two"))
        assertEquals("Draft one", repeated.earlierWords)
    }

    @Test fun replacementCardViaReplacesPreservesPreviousDraft() {
        val first = EarlierDraftState().advance("req_1", null, listOf("First version"))
        val replaced = first.advance("req_2", replacesRef = "req_1", currentWords = listOf("Shorter version"))
        assertEquals("First version", replaced.earlierWords)
        assertEquals("req_2", replaced.lastRef)
    }

    @Test fun unrelatedCardResetsEarlierDraft() {
        val revised = EarlierDraftState()
            .advance("req_1", null, listOf("Draft one"))
            .advance("req_1", null, listOf("Draft two"))
        val other = revised.advance("req_99", replacesRef = null, currentWords = listOf("Different card"))
        assertNull(other.earlierWords)
        assertEquals("req_99", other.lastRef)
    }

    @Test fun emptyPreviousDraftDoesNotProduceEarlierRow() {
        val empty = EarlierDraftState().advance("req_1", null, emptyList())
        val filled = empty.advance("req_1", null, listOf("Now written"))
        assertNull(filled.earlierWords)
    }
}
