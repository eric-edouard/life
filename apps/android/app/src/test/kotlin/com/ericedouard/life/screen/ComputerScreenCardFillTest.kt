package com.ericedouard.life.screen

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.screen.ComputerScreen.CardPart.Kind
import com.ericedouard.life.screen.ComputerScreenView.CardFillOutcome
import com.ericedouard.life.signin.PaymentCard
import java.time.Instant
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The cases of the iPhone's `ComputerScreenCardFillTests`. The number is a published test one. */
class ComputerScreenCardFillTest {
    private var answers = ArrayDeque<CardFillOutcome>()
    private val sent = mutableListOf<Pair<List<Kind>, Boolean>>()
    private val fill = ComputerScreenCardFill { parts, isTapped ->
        sent += parts.map { it.part } to isTapped
        answers.removeFirst()
    }

    private fun card(code: String? = "123", holder: String = "Sam Made-Up") =
        PaymentCard.of("4242424242424242", holder, "2029-08", code, Instant.parse("2026-12-31T12:00:00Z"))!!

    private fun filled(vararg kinds: Kind) = CardFillOutcome.Filled(kinds.toSet())

    /** The screen shows why, with Open Updates: nothing counts as filled, and only his tap fills again. */
    @Test fun anOlderComputerLeavesTheCardUnfilled() = runBlocking {
        answers += listOf(CardFillOutcome.NeedsUpdate, filled(Kind.Number, Kind.Expiry), CardFillOutcome.NeedsUpdate)
        assertNull(fill.fill { card() })
        assertEquals(ComputerScreenCardFill.Step.Ready, fill.step)
        assertEquals(1, sent.size)
        assertNull(fill.fill { card() })
        assertNull(fill.put(Kind.Code))
        assertEquals(ComputerScreenCardFill.Step.ByHand, fill.step)
        assertEquals(3, sent.size)
    }

    @Test fun theCardGoesAsPartsAndNeverIntoALog() {
        assertEquals(
            """{"view":"v1","parts":[{"part":"number","value":"4242424242424242"},{"part":"expiry","value":"08/29"},{"part":"code","value":"123"},{"part":"holder","value":"Sam Made-Up"}]}""",
            LifeAPI.json.encodeToString(ComputerScreen.CardWrite("v1", card().parts)),
        )
        assertFalse("4242" in card().parts.toString())
        assertEquals(listOf(Kind.Number, Kind.Expiry), card(code = null, holder = "").parts.map { it.part })
    }

    @Test fun aPageThatTakesItAllIsFilledWithOrWithoutTheName() = runBlocking {
        answers += filled(Kind.Number, Kind.Expiry, Kind.Code)
        assertNull(fill.fill { card() })
        assertEquals(ComputerScreenCardFill.Step.Filled, fill.step)
        assertTrue(fill.byHand.isEmpty())
    }

    @Test fun aCardKeptWithoutItsCodeSaysToTypeIt() = runBlocking {
        answers += filled(Kind.Number, Kind.Expiry)
        assertEquals("Type the security code yourself", fill.fill { card(code = null) })
        assertEquals(ComputerScreenCardFill.Step.Filled, fill.step)
    }

    @Test fun aFieldLifeCannotTellIsHisToTap() = runBlocking {
        answers += listOf(filled(Kind.Number, Kind.Expiry), filled(), filled(Kind.Code))
        assertNull(fill.fill { card() })
        assertEquals(listOf(Kind.Number, Kind.Expiry, Kind.Code, Kind.Holder), fill.byHand)
        assertEquals("Tap the field on the page first", fill.put(Kind.Code))
        assertEquals(ComputerScreenCardFill.Step.ByHand, fill.step)
        assertNull(fill.put(Kind.Code))
        assertEquals(listOf(Kind.Code) to true, sent.last())
        assertEquals(ComputerScreenCardFill.Step.Filled, fill.step)
        // The card went with the last field.
        fill.put(Kind.Code)
        assertEquals(3, sent.size)
    }

    @Test fun changingCardsDropsThePreviousManualFields() = runBlocking {
        for (cancel in listOf(true, false)) {
            answers += filled(Kind.Number)
            fill.fill { card() }
            if (!cancel) answers += CardFillOutcome.Failed("Offline")
            fill.fill { if (cancel) null else card() }
            assertEquals(ComputerScreenCardFill.Step.Ready, fill.step)
            assertTrue(fill.byHand.isEmpty())
            val before = sent.size
            fill.put(Kind.Code)
            assertEquals(before, sent.size)
        }
    }

    @Test fun aRefusedCheckSendsNothing() = runBlocking {
        assertEquals("Card not filled", fill.fill { null })
        assertEquals(ComputerScreenCardFill.Step.Ready, fill.step)
        assertTrue(sent.isEmpty())
    }

    @Test fun aScreenHeLeftKeepsNoCardAndSendsNone() = runBlocking {
        answers += filled()
        fill.fill { card() }
        assertEquals(ComputerScreenCardFill.Step.ByHand, fill.step)
        fill.letGo()
        assertTrue(fill.byHand.isEmpty())
        // Left while his check asked.
        assertNull(fill.fill { fill.letGo(); card() })
        assertEquals(1, sent.size)
        assertEquals(ComputerScreenCardFill.Step.Ready, fill.step)
    }
}
