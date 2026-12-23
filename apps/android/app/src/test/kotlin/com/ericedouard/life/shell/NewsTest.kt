package com.ericedouard.life.shell

import com.ericedouard.life.toasts.Toasts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NewsTest {
    private fun Toasts.titles() = stack.shown.map { it.content.title }

    @Test fun lifeOutOfReachStandsUntilItIsBack() {
        val toasts = Toasts()
        toasts.tellConnection(null)
        assertTrue(toasts.titles().isEmpty())
        toasts.tellConnection("09:12")
        assertEquals(listOf("Can’t reach your computer"), toasts.titles())
        assertNull(toasts.stack.shown.single().millis)
        toasts.tellConnection(null)
        assertEquals(listOf("Back online"), toasts.titles())
    }

    @Test fun putAwayItSaysNothingMoreAndTheNextOutageSpeaksAgain() {
        val toasts = Toasts()
        toasts.tellConnection("09:12")
        toasts.dismiss(toasts.stack.shown.single().subject)
        toasts.tellConnection(null)
        assertTrue(toasts.titles().isEmpty())
        toasts.tellConnection("10:30")
        assertEquals(listOf("Can’t reach your computer"), toasts.titles())
    }
}
