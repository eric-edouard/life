package com.ericedouard.life.browserturn

import com.ericedouard.life.browserturn.BrowserTurnAnswer.Applied
import com.ericedouard.life.browserturn.BrowserTurnAnswer.Outcome
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The page he finishes himself, as the phone holds it: the cases of Kit's `BrowserTurn.Flow`. */
class BrowserTurnLooksTest {
    private val rect = BrowserTurnRect(0.0, 0.0, 200.0, 40.0)

    private fun look(
        url: String = "https://shop.example/pay", field: BrowserTurnFocusedField? = null,
        select: BrowserTurnSelect? = null, dialog: BrowserTurnDialog? = null, generation: String = "tab1:400x760",
        applied: Applied? = null,
    ) = BrowserTurnAnswer(
        Outcome.Waiting,
        applied = applied,
        view = BrowserTurnView(
            generation, 400.0, 760.0, "", url, "shop.example", dialog = dialog, select = select, focusedField = field,
        ),
    )

    private fun field(y: Double) = BrowserTurnFocusedField("number", BrowserTurnRect(10.0, y, 200.0, 40.0))
    private fun list(picked: Int) = BrowserTurnSelect("Country", (0..2).map { BrowserTurnSelectOption(it, "$it", it == picked, false) }, rect)
    private val open = BrowserTurnFlow().after(look(), null)

    @Test fun aListHeChoseFromStaysShutUntilHePressesThePageAgain() {
        var flow = BrowserTurnFlow().after(look(select = list(0)), null)
        assertNotNull(flow.list)
        assertNull(flow.field)
        flow = flow.select(2)
        assertNull("shut at his tap", flow.list)
        flow = flow.after(look(select = list(2)), flow.actions.first()).after(look(select = list(2)), null)
        assertNull("it keeps the page's focus, and stays shut", flow.list)
        flow = flow.press(20.0, 20.0)
        assertNull("the old picture never opens it again", flow.list)
        assertEquals(list(2), flow.after(look(select = list(2)), flow.actions.first()).list)
    }

    @Test fun aKeyboardHePutAwayComesBackOnNextOrAnotherPage() {
        var flow = BrowserTurnFlow().after(look(field = field(10.0)), null).putInputAway()
        flow = flow.after(look(field = field(90.0)), null)
        assertNull(flow.field)
        flow = flow.key(BrowserTurnFlow.TAB)
        flow = flow.after(look(field = field(90.0)), flow.actions.first())
        assertEquals(field(90.0), flow.field)
        flow = flow.putInputAway().after(look("https://bank.example/code", field(5.0)), null)
        assertEquals(field(5.0), flow.field)
        assertNull("a dialog comes first", flow.after(look(field = field(5.0), dialog = BrowserTurnDialog("confirm", "Sure?")), null).field)
    }

    @Test fun thePageSlidesJustEnoughToKeepTheFieldAboveTheKeyboard() {
        fun slid(y: Double) = BrowserTurnFlow().after(look(field = field(y)), null)
        assertEquals(0.0, slid(100.0).slide(300.0), 0.0)
        assertEquals(96.0, slid(500.0).slide(300.0), 0.0)
        assertEquals(0.0, slid(500.0).slide(0.0), 0.0)
        assertEquals("never past what is covered", 300.0, slid(740.0).slide(300.0), 0.0)
        // A bank's frame names the field's place in the frame: where he pressed tells the truth.
        val pressed = open.press(20.0, 600.0)
        assertEquals(156.0, pressed.after(look(field = field(10.0)), pressed.actions.first()).slide(300.0), 0.0)
    }

    @Test fun whatWaitsGoesAsOneAndTheOneOnItsWayStaysAsItIs() {
        val scrolled = open.scroll(1.0, 1.0, 0.0, 10.0).scroll(1.0, 1.0, 0.0, 20.0).scroll(1.0, 1.0, 0.0, 5_000.0)
        assertEquals(listOf(10.0, 4_000.0), scrolled.actions.map { (it as BrowserTurnAction.Scroll).dy })
        val typed = open.text("1").text("2").text("3").key("Enter").text("4")
        assertEquals(
            listOf("1", "23", "Enter", "4"),
            typed.actions.map { (it as? BrowserTurnAction.Text)?.text ?: (it as BrowserTurnAction.Key).key },
        )
    }

    @Test fun nothingTappedOnAnotherPageOrBeforeTheConnectionDroppedIsSent() {
        val two = open.press(1.0, 1.0).press(2.0, 2.0)
        assertTrue(two.after(look(generation = "tab2:400x760"), two.actions.first()).actions.isEmpty())
        val lost = two.after(LifeError.Unreachable)
        assertTrue(lost.isLost && lost.actions.isEmpty() && lost.view != null && lost.ended == null)
        assertFalse(lost.after(look(), null).isLost)
    }

    @Test fun itEndsOnceAndADroppedConnectionNeverEndsIt() {
        val ended = open.after(BrowserTurnAnswer(Outcome.TimedOut), null)
        assertEquals(Outcome.TimedOut, ended.ended)
        assertNull("the page goes with it", ended.view)
        assertEquals(ended, ended.after(look(), null).after(LifeError.Unreachable).press(1.0, 1.0))
        assertNull(open.after(LifeError.TimedOut).ended)
        assertEquals(Outcome.Failed, open.after(LifeError.NotPaired).ended)
    }

    @Test fun theRoomStaysWithinWhatHisComputerTakes() {
        assertEquals(BrowserTurnViewport(402, 690), browserTurnViewport(402.4f, 690.4f))
        assertEquals(BrowserTurnViewport(280, 1600), browserTurnViewport(100f, 5_000f))
    }

    @Test fun whatHeDoesIsSentOnceInOrderUntilTheTurnEnds() = runBlocking {
        val sent = mutableListOf<BrowserTurnAction?>()
        val looks = BrowserTurnLooks(CoroutineScope(Dispatchers.Unconfined)) { action, _ ->
            sent += action
            if (sent.size == 4) BrowserTurnAnswer(Outcome.Closed) else look()
        }
        looks.act { open.press(1.0, 1.0).key("Enter") }
        looks.follow()
        assertEquals(listOf("Press", "Key", null, null), sent.map { it?.javaClass?.simpleName })
        assertEquals(Outcome.Closed, looks.flow.ended)
    }

    @Test fun whatHeDoesCutsShortALookThatOnlyReadsAndNeverOneThatActs() = runBlocking {
        val sent = mutableListOf<BrowserTurnAction?>()
        val ended = mutableListOf<BrowserTurnAction?>()
        val landed = CompletableDeferred<BrowserTurnAnswer>()
        val looks = BrowserTurnLooks(CoroutineScope(Dispatchers.Unconfined)) { action, _ ->
            sent += action
            when (sent.size) {
                1 -> look()
                // An idle look that would never come back.
                2 -> CompletableDeferred<BrowserTurnAnswer>().await()
                3 -> landed.await().also { ended += action }
                else -> BrowserTurnAnswer(Outcome.Closed)
            }
        }
        val following = launch(Dispatchers.Unconfined) { looks.follow() }
        looks.lookNow()
        assertEquals("the idle look hangs", listOf(null, null), sent)
        looks.act { it.press(1.0, 1.0) }
        assertEquals("the press left at once", listOf(null, null, "Press"), sent.map { it?.javaClass?.simpleName })
        assertFalse(looks.flow.isLost)
        looks.act { it.press(2.0, 2.0) }
        assertEquals("the press on its way goes on", 3, sent.size)
        assertEquals("both are kept", 2, looks.flow.actions.size)
        landed.complete(look(applied = Applied.Sent))
        following.join()
        assertEquals("once each, in order", listOf(1.0, 2.0), sent.filterIsInstance<BrowserTurnAction.Press>().map { it.x })
        assertEquals(1, ended.size)
    }

    @Test fun whatNeverReachedThePageIsSaidUntilTheNextOneDoesOrThePageIsAnother() {
        for (applied in listOf(Applied.Stale, Applied.Missed)) {
            val two = open.press(1.0, 1.0).press(2.0, 2.0)
            val missed = two.after(look(applied = applied), two.actions.first())
            assertEquals("That tap didn’t land. Tap again.", missed.notLanded)
            assertEquals("the next one still goes", 1, missed.actions.size)
            assertNotNull("a look that only reads leaves it up", missed.after(look(), null).notLanded)
            assertNull(missed.after(look(applied = Applied.Sent), missed.actions.first()).notLanded)
            assertNull(missed.after(look(generation = "tab2:400x760"), missed.actions.first()).notLanded)
        }
        // Tapped on a picture since replaced: never sent, so said too.
        val two = open.press(1.0, 1.0).press(2.0, 2.0)
        val replaced = two.after(look(generation = "b", applied = Applied.Sent), two.actions.first())
        assertEquals("That tap didn’t land. Tap again.", replaced.notLanded)
        assertNull(replaced.after(look(generation = "c"), null).notLanded)
        val scrolled = open.scroll(1.0, 1.0, 0.0, 9.0)
        assertNull("a scroll says nothing", scrolled.after(look(applied = Applied.Stale), scrolled.actions.first()).notLanded)
    }

    @Test fun whatBecameOfAnActionIsReadAndNothingFromAnOlderOrALaterHost() {
        fun read(more: String) = LifeAPI.json.decodeFromString<BrowserTurnAnswer>("""{"outcome":"waiting","why":""$more}""").applied
        assertNull(read(""))
        assertEquals(Applied.Sent, read(""","applied":"sent""""))
        assertEquals(Applied.Stale, read(""","applied":"stale""""))
        assertEquals(Applied.Missed, read(""","applied":"missed""""))
        assertNull(read(""","applied":"of a later Life""""))
    }
}
