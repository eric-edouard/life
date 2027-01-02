package com.ericedouard.life.screen

import com.ericedouard.life.browserturn.BrowserTurnCardPart.Kind
import com.ericedouard.life.browserturn.BrowserTurnCardWrite
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.signin.PaymentCard
import java.io.File
import java.time.Instant
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The cases of the iPhone's `BrowserTurnCardFillTests`. The number is a published test one. */
class BrowserTurnCardFillTest {
    private var answers = ArrayDeque<BrowserTurnCardFillOutcome>()
    private val sent = mutableListOf<Pair<List<Kind>, Boolean>>()
    private val fill = BrowserTurnCardFill { parts, isTapped ->
        sent += parts.map { it.part } to isTapped
        answers.removeFirst()
    }

    private fun card(code: String? = "123", holder: String = "Sam Made-Up") =
        PaymentCard.of("4242424242424242", holder, "2029-08", code, Instant.parse("2026-12-31T12:00:00Z"))!!

    private fun filled(vararg kinds: Kind) = BrowserTurnCardFillOutcome.Filled(kinds.toSet())

    @Test fun theCardGoesAsPartsAndNeverIntoALog() {
        assertEquals(
            """{"ref":"dec_1","cardVersion":"v1","parts":[{"part":"number","value":"4242424242424242"},{"part":"expiry","value":"08/29"},{"part":"code","value":"123"},{"part":"holder","value":"Sam Made-Up"}]}""",
            LifeAPI.json.encodeToString(BrowserTurnCardWrite("dec_1", "v1", card().parts)),
        )
        assertFalse("4242" in card().parts.toString())
        assertEquals(listOf(Kind.Number, Kind.Expiry), card(code = null, holder = "").parts.map { it.part })
    }

    @Test fun aPageThatTakesItAllIsFilledWithOrWithoutTheName() = runBlocking {
        answers += filled(Kind.Number, Kind.Expiry, Kind.Code)
        assertNull(fill.fill { card() })
        assertEquals(BrowserTurnCardFill.Step.Filled, fill.step)
        assertTrue(fill.byHand.isEmpty())
    }

    @Test fun aCardKeptWithoutItsCodeSaysToTypeIt() = runBlocking {
        answers += filled(Kind.Number, Kind.Expiry)
        assertEquals("Type the security code yourself", fill.fill { card(code = null) })
        assertEquals(BrowserTurnCardFill.Step.Filled, fill.step)
    }

    @Test fun aFieldLifeCannotTellIsHisToTap() = runBlocking {
        answers += listOf(filled(Kind.Number, Kind.Expiry), filled(), filled(Kind.Code))
        assertNull(fill.fill { card() })
        assertEquals(listOf(Kind.Number, Kind.Expiry, Kind.Code, Kind.Holder), fill.byHand)
        assertEquals("Tap the field on the page first", fill.put(Kind.Code))
        assertEquals(BrowserTurnCardFill.Step.ByHand, fill.step)
        assertNull(fill.put(Kind.Code))
        assertEquals(listOf(Kind.Code) to true, sent.last())
        assertEquals(BrowserTurnCardFill.Step.Filled, fill.step)
        // The card went with the last field.
        fill.put(Kind.Code)
        assertEquals(3, sent.size)
    }

    @Test fun changingCardsDropsThePreviousManualFields() = runBlocking {
        for (cancel in listOf(true, false)) {
            answers += filled(Kind.Number)
            fill.fill { card() }
            if (!cancel) answers += BrowserTurnCardFillOutcome.Failed("Offline")
            fill.fill { if (cancel) null else card() }
            assertEquals(BrowserTurnCardFill.Step.Ready, fill.step)
            assertTrue(fill.byHand.isEmpty())
            val before = sent.size
            fill.put(Kind.Code)
            assertEquals(before, sent.size)
        }
    }

    @Test fun aRefusedCheckSendsNothing() = runBlocking {
        assertEquals("Card not filled", fill.fill { null })
        assertEquals(BrowserTurnCardFill.Step.Ready, fill.step)
        assertTrue(sent.isEmpty())
    }

    @Test fun aTurnHeLeftKeepsNoCardAndSendsNone() = runBlocking {
        answers += filled()
        fill.fill { card() }
        assertEquals(BrowserTurnCardFill.Step.ByHand, fill.step)
        fill.letGo()
        assertTrue(fill.byHand.isEmpty())
        // Left while his check asked.
        assertNull(fill.fill { fill.letGo(); card() })
        assertEquals(1, sent.size)
        assertEquals(BrowserTurnCardFill.Step.Ready, fill.step)
    }

    @Test fun browserTurnPageHoldsSecureWindowAndOutOfRecents() {
        val pageSource = File("src/main/kotlin/com/ericedouard/life/screen/BrowserTurnScreen.kt").readText()
        assertTrue(pageSource.contains("SecureWindow.hold("))
        assertTrue(pageSource.contains("OutOfRecents()"))
    }

    @Test fun hisAnswerIsToldAsHisAndNeverAsAFactOfTheSite() {
        assertEquals("Marked as paid", markedAs("I paid"))
        assertEquals("Marked as confirmed with bank", markedAs("Confirmed with bank"))
        assertEquals("Done", markedAs("  "))
    }

    @Test fun aTouchLandsOnThePointOfThePageHeSees() {
        val fit = PageFit(400.0, 800.0, 1_200, 2_400)
        assertEquals(100.0, fit.x(300f), 0.001)
        assertEquals(200.0, fit.y(600f), 0.001)
        // A box wider than the page: its sides belong to the page's edge.
        val wide = PageFit(400.0, 800.0, 1_600, 2_400)
        assertEquals(0.0, wide.x(50f), 0.001)
        assertEquals(399.0, wide.x(1_590f), 0.001)
    }
}
