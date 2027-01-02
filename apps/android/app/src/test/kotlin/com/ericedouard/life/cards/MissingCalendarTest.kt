package com.ericedouard.life.cards

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CardAnswer
import com.ericedouard.life.answers.DeliveryMode
import com.ericedouard.life.answers.DraftEditStore
import com.ericedouard.life.answers.NeedRow
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.SendTap
import com.ericedouard.life.answers.answer
import com.ericedouard.life.answers.hasCalendar
import com.ericedouard.life.answers.isMissingCalendar
import com.ericedouard.life.answers.needsCalendar
import com.ericedouard.life.answers.wireJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** An event card with no calendar to go in: Add's place opens the setting, and only a new tap adds it (the iPhone's `MissingCalendarTests`). */
class MissingCalendarTest {
    private fun card(missing: String = "", kind: String = "event", adds: Boolean = true): RequestForOwner = wireJson.decodeFromString(
        """{"ref":"dec_row","cardVersion":"v1","group":"agent question","title":"Rowing class","question":"Add it?","asker":"agent_service",
        "options":[{"id":"add","label":"Add to calendar"${if (adds) ""","adds":true""" else ""}},{"id":"no","label":"No"}],"clips":[],"likelyPeople":[],"links":[],
        "needs":[{"kind":"$kind","line":"Rowing class · Busy Tue 10:00 · No calendar chosen"$missing}]}""",
    )

    @Test fun lifesTypedWordAloneAsksForACalendar() {
        val missing = card(""","missingCalendar":true""")
        assertTrue(missing.isMissingCalendar)
        // Add's place chooses a calendar and answers nothing; his no still does.
        assertTrue(missing.needsCalendar(missing.options.first()))
        assertNull(missing.answer(missing.options.first()))
        assertEquals(AnswerRequest("dec_row", listOf("no"), "v1"), missing.answer(missing.options.last()))
        // An older Life sends nothing, and the line's words decide nothing.
        for (other in listOf("", ""","missingCalendar":false""", ""","missingCalendar":null""", ""","missingCalendar":{}"""))
            assertFalse(other, card(other).isMissingCalendar)
        assertFalse(card(""","missingCalendar":true""", kind = "text").isMissingCalendar)
        assertFalse(card(""","missingCalendar":true""", adds = false).isMissingCalendar)
    }

    @Test fun addIsAnOrdinaryAnswerOfTheCardShown() {
        fun offered(card: RequestForOwner, isOutOfReach: Boolean = false) =
            card.offered(null, null, emptyMap(), isOutOfReach).map { it.id }
        // Back from the setting, Life's new card: a tap names its version, never the one he left.
        val ready = card().copy(cardVersion = "v2")
        val add = ready.options.first()
        assertEquals(listOf("add", "no"), offered(ready))
        assertEquals(add, ready.primaryOption)
        val tap = ready.answer(add)!!
        assertEquals(AnswerRequest("dec_row", listOf("add"), "v2"), tap)
        // It needs his computer now: not offered out of reach, and never kept for later.
        assertEquals(listOf("no"), offered(ready, isOutOfReach = true))
        assertEquals(DeliveryMode.SEND_NOW, SendTap.delivery(tap, ready))
        // One that may have been added is never offered again.
        val unsure = ActionState.Failed(ActionFailure("No word.", isRetryAllowed = false, mayHaveHappened = true))
        assertEquals(listOf("no"), ready.offered(unsure, tap, emptyMap(), isOutOfReach = false).map { it.id })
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

        store.cardVersionChanged("dec_row", "version-2", hasCalendar = true)
        assertNull(store.answer)
        val after = before.copy(cardVersion = "version-2")
        assertEquals("Ask the coach first", store.field(after.target).text.toString())

        // A later change is not the calendar's.
        store.cardVersionChanged("dec_row", "v3", hasCalendar = true)
        assertEquals("", store.field(before.copy(cardVersion = "v3").target).text.toString())
    }

    @Test fun wordsLeftWithoutChoosingACalendarNeverFollowAnotherChange() {
        val other = card(""","missingCalendar":true""").copy(cardVersion = "v2")
        val chosen = card().copy(cardVersion = "v3")
        assertFalse(other.hasCalendar)
        assertTrue(chosen.hasCalendar)
        assertFalse(card(kind = "text").hasCalendar)

        val store = DraftEditStore()
        val before = CardAnswer("dec_row", "v1", null, "Something else", "Rowing class", null)
        store.openAnswer(before)
        store.field(before.target).setTextAndPlaceCursorAtEnd("Ask the coach first")
        store.choosesCalendar("dec_row", "v1")
        for (next in listOf(other, chosen)) {
            store.cardVersionChanged("dec_row", next.cardVersion, next.hasCalendar)
            assertEquals("", store.field(before.copy(cardVersion = next.cardVersion!!).target).text.toString())
        }
    }
}
