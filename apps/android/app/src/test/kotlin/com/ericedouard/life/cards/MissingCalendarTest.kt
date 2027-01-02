package com.ericedouard.life.cards

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import com.ericedouard.life.answers.CardAnswer
import com.ericedouard.life.answers.DraftEditStore
import com.ericedouard.life.answers.NeedRow
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.isMissingCalendar
import com.ericedouard.life.answers.wireJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** An event card with no calendar to go in: this phone opens the setting, and adds nothing (the iPhone's `MissingCalendarTests`). */
class MissingCalendarTest {
    private fun card(missing: String = "", kind: String = "event", adds: Boolean = true): RequestForOwner = wireJson.decodeFromString(
        """{"ref":"dec_row","cardVersion":"v1","group":"agent question","title":"Rowing class","question":"Add it?","asker":"agent_service",
        "options":[{"id":"add","label":"Add to calendar"${if (adds) ""","adds":true""" else ""}},{"id":"no","label":"No"}],"clips":[],"likelyPeople":[],"links":[],
        "needs":[{"kind":"$kind","line":"Rowing class · Busy Tue 10:00 · No calendar chosen"$missing}]}""",
    )

    @Test fun lifesTypedWordAloneAsksForACalendar() {
        val missing = card(""","missingCalendar":true""")
        assertTrue(missing.isMissingCalendar)
        // Add itself is never a tap here; his no still is.
        assertEquals(listOf("no"), missing.oneTapOptions.map { it.id })
        // An older Life sends nothing, and the line's words decide nothing.
        for (other in listOf("", ""","missingCalendar":false""", ""","missingCalendar":null""", ""","missingCalendar":{}"""))
            assertFalse(other, card(other).isMissingCalendar)
        assertFalse(card(""","missingCalendar":true""", kind = "text").isMissingCalendar)
        assertFalse(card(""","missingCalendar":true""", adds = false).isMissingCalendar)
    }

    @Test fun aPlaceNamedLikeItsCalendarIsStillShown() {
        fun lines(vararg texts: String) = splitEventRows(texts.map { NeedRow(NeedRow.Glyph.NOTE, it) }).lines
        val event = "Dinner · Busy Fri 19:00 · Calendar: Family"
        assertEquals(listOf(event, "Family"), lines(event, "Family"))
        assertEquals(1, lines("Dinner at Main Hall · Busy Fri 19:00", "Main Hall").size)
    }

    @Test fun hisWordsFollowTheCardThroughTheCalendarChoice() {
        val store = DraftEditStore()
        val before = CardAnswer("dec_row", "v1", null, "Something else", "Rowing class", null)
        store.openAnswer(before)
        store.field(before.target).setTextAndPlaceCursorAtEnd("Ask the coach first")
        store.choosesCalendar("dec_row", "v1")
        store.cardVersionChanged("dec_row", "v1")
        assertEquals(before, store.answer)

        store.cardVersionChanged("dec_row", "version-2")
        assertNull(store.answer)
        val after = before.copy(cardVersion = "version-2")
        assertEquals("Ask the coach first", store.field(after.target).text.toString())

        // A later change is not the calendar's.
        store.cardVersionChanged("dec_row", "v3")
        assertEquals("", store.field(before.copy(cardVersion = "v3").target).text.toString())
    }
}
