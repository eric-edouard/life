package com.ericedouard.life.settings

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.connector.LifeAPI
import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.phone.DayPicture
import com.ericedouard.life.settings.phone.Yesterday

private fun wire(name: String) = File("../../../fixtures/wire/life/$name.json").readText()
private val clock = HisClock(ZoneOffset.UTC, is24Hour = true)

/** His instructions as Life's server really answers them, and what a tap on one asks. */
class InstructionsTest {
    private val view = LifeAPI.json.decodeFromString<InstructionsView>(wire("read_instructions"))
    private val now = Instant.parse("2026-12-23T09:00:00Z")
    private val drafts = Instruction("ins_9", "all", label = "", text = "Keep replies short", at = now)

    @Test fun lifesAnswerIsReadWhole() {
        assertEquals(listOf("Keep quiet", "Interrupt me about Test Ana, always"), view.inForce.map { it.text })
        assertTrue(view.inForce.all { it.isException })
        assertNull("his words are the instruction", view.inForce[0].saidOtherwise)
        assertEquals("Always", view.inForce[1].saidOtherwise)
        assertEquals("Applies now. About Test Ana", view.inForce[1].status(now, clock))
        assertEquals("Limit interruptions", view.defaults.single().now)
    }

    @Test fun anEndIsSaidBeforeAndAfter() {
        assertEquals("Until Wed 23 Dec, 10:00", drafts.copy(until = now.plusSeconds(3600)).status(now, clock))
        assertEquals("Ended Wed 23 Dec", drafts.copy(until = now.minusSeconds(60)).status(now, clock))
        assertNull(drafts.status(now, clock))
    }

    @Test fun newWordsReplaceTheLineAndOneWithAnEndOrAnEffectGoesToLife() {
        assertEquals(InstructionRequest("all", "Shorter still", "Shorter still", replaces = "ins_9"), drafts.rewritten("Shorter still"))
        assertNull("only Life can say when the new words end", drafts.copy(until = now.plusSeconds(3600)).rewritten("Shorter still"))
        assertNull("its effect was read from the old words", view.inForce[0].rewritten("Louder"))
    }

    /** 26 Dec 2026: "remove that preference" amended a rule, and its page offered those words to edit as if they were the rule. */
    @Test fun wordsThatAmendedOneNeverStandInForIt() {
        val amended = drafts.copy(text = "Open a fresh thread with my exact words", said = "Can you remove that preference?")
        assertEquals("Can you remove that preference?", amended.saidOtherwise)
        assertEquals(amended.text, amended.copy(restoreTarget = "ins_10").restoration(now)!!.said)
    }

    @Test fun oneIsRestoredAsItWasWithoutAnEndThatPassed() {
        val old = view.history.single()
        val request = old.restoration(now)!!
        assertEquals(
            InstructionRequest("person:test-ana", old.text, old.text, "person:test-ana", "interrupt", null, "ins_000000000002", "ins_000000000003"), request,
        )
        assertNull(old.copy(until = now.minusSeconds(60)).restoration(now)!!.until)
        assertEquals("2026-12-23T10:00:00Z", old.copy(until = now.plusSeconds(3600)).restoration(now)!!.until)
        assertNull("not safe to put back", old.copy(restoreTarget = null).restoration(now))
    }

    @Test fun aDefaultsPickReplacesItsLineAndTheUsualEndsIt() {
        val row = view.defaults.single()
        fun pick(label: String) = row.pick(row.choices.first { it.label == label })
        assertEquals(InstructionRequest("all", "Interrupt me", "Interrupt me", "all", "interrupt", "never", "ins_000000000001"), pick("Interrupt me"))
        assertEquals(InstructionRequest("all", "Normal", "Normal", "all", "quiet", "now", "ins_000000000001"), pick("Normal"))
        assertNull("nothing to end", row.copy(effect = null, line = null).run { pick(choices.first { it.effect == null }) })
    }
}

/** Yesterday as each level would have made it: the iPhone's cases, on the same fixture. */
class DayPictureTest {
    private val yesterday = LifeAPI.json.decodeFromString<Yesterday>(wire("read_settings_yesterday"))
    private fun of(day: Yesterday, level: String?, isPicked: Boolean = true) =
        DayPicture.of(day, level, isPicked, clock) { id -> "Keep quiet".takeIf { id == "ins_000000000001" } }

    private fun card(hour: Int, result: String, levels: String?) =
        """{"at":"2026-12-21T%02d:00:00.000Z","title":"At $hour","result":"$result"${levels?.let { ",\"atLevels\":$it" }.orEmpty()}}""".format(hour)
    private fun day(vararg cards: String) = LifeAPI.json.decodeFromString<Yesterday>("""{"day":"2026-12-21","notifications":[${cards.joinToString(",")}]}""")

    @Test fun aLevelThatChangesNothingShowsWhatReallyCameAndWhatHeldTheRest() {
        val picture = of(yesterday, "medium")!!
        assertEquals("Yesterday", picture.caption)
        assertEquals("1 notification", picture.figure)
        assertEquals("2 waiting quietly", picture.side)
        assertEquals(listOf(null, "Held: Keep quiet", "Held: Keep quiet"), picture.notices.map { it.reason })
        assertEquals(listOf(true, false, false), picture.notices.map { it.isShown })
        assertEquals("09:00", picture.notices[0].time)
    }

    @Test fun anotherLevelSaysAboutHowManyAndOnlyWhatLifeCanAnswerFor() {
        val levels = """{"high":{"result":"silent"},"medium":{"result":"%s"},"asked":{"result":"earlier"}}"""
        val day = day(card(18, "pushed", levels.format("pushed")), card(9, "pushed", levels.format("silent")), card(12, "pushed", null))
        val medium = of(day, "medium")!!
        assertEquals("Yesterday, with this choice", medium.caption)
        assertEquals("About 1 notification", medium.figure)
        assertEquals("oldest first, one no answer covers left out", listOf(false, true), medium.notices.map { it.isShown })
        assertEquals("No notifications", of(day, "high")!!.figure)
        assertEquals("its push came before that day", "No notifications", of(day, "asked")!!.figure)
    }

    @Test fun withNoAnswerForALevelItSaysItIsTheRealDay() {
        val day = day(card(12, "pushed", null))
        assertEquals("Yesterday, as it really was", of(day, "high")!!.caption)
        assertEquals("1 notification", of(day, "high")!!.figure)
        assertEquals("Yesterday", of(day, "high", isPicked = false)!!.caption)
        assertEquals("Yesterday, as it really was", of(day, "a level to come")!!.caption)
        assertNull("nothing to show", of(day(), "high"))
    }

    @Test fun onlyTheNewestAreDrawnAndTheRestCounted() {
        val picture = of(day(*Array(8) { card(it + 1, "pushed", null) }), null, isPicked = false)!!
        assertEquals("8 notifications", picture.figure)
        assertEquals(2, picture.earlier)
        assertEquals(listOf("At 3", "At 8"), picture.notices.run { listOf(first().title, last().title) })
    }

    @Test fun theMadeUpDaySaysSoAndGrowsWithTheLevel() {
        assertEquals(listOf(1, 3, 4), listOf("asked", "high", "medium").map { DayPicture.example(it)!!.notices.size })
        assertEquals("Example", DayPicture.example("asked")!!.caption)
        assertNull("nothing is claimed for a level this app doesn’t know", DayPicture.example("a level to come"))
        assertTrue(DayPicture.rest("a level to come").startsWith("This is only about"))
    }
}
