package com.ericedouard.life.toasts

import org.junit.Assert.assertEquals
import org.junit.Test

class ToastsTest {
    /** A toast that stands gets its own room in the page; news passes over it. */
    @Test fun onlyAStandingToastTakesRoom() {
        val toasts = Toasts()
        toasts.stand(Toast("Your computer isn’t answering"), about = "reach")
        assertEquals(0, toasts.room)
        toasts.drawn("reach", 56)
        toasts.say("Copied")
        toasts.drawn("Copied", 48)
        assertEquals(56, toasts.room)
        toasts.dismiss("reach")
        assertEquals(0, toasts.room)
        toasts.withdraw("reach")
        toasts.stand(Toast("Your computer isn’t answering"), about = "reach")
        assertEquals(56, toasts.room)
        // Back: said as news, in the same place.
        toasts.post(Toast("Your computer is back"), about = "reach")
        assertEquals(0, toasts.room)
    }
}
