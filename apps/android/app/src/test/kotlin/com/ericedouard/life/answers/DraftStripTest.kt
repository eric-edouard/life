package com.ericedouard.life.answers

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

/** The iPhone's `ChatStripTests`: what a draft's drawing says. */
class DraftStripTest {
    private fun draft(fields: String) = decoded<Draft>("""{"to":"Halden house",$fields}""")
    private fun message(who: String, text: String, at: String = "2026-11-12T09:00:00.000Z", zone: String = "UTC"): String {
        val ref = if (who == "me") "person:me" else "person:inf_${who.lowercase()}"
        return """{"at":"$at","timeZone":"$zone","sender":{"kind":"person","name":"$who Keller","ref":"$ref"},"text":"$text"}"""
    }
    private fun lines(vararg messages: String) = draft(""""text":"Yes","recent":[${messages.joinToString(",")}]""").chatLines(clock24)

    @Test fun aGroupNamesEachRunOfItsSendersAndHisOwnLinesAreHis() {
        val lines = lines(
            message("Idris", "The supplier can deliver Tuesday"), message("Idris", "Or Wednesday"), message("me", "Tuesday is better"),
            message("Nora", "Tuesday works", at = "2026-11-13T08:00:00.000Z"),
        )
        assertEquals(listOf(false, false, true, false), lines.map { it.isMine })
        assertEquals(listOf("Idris", null, null, "Nora"), lines.map { it.sender })
        assertEquals(listOf(null, null, null, LocalDate.of(2026, 11, 13)), lines.map { it.newDay })
        // One other alone is named nowhere: the head says who.
        assertTrue(lines(message("Jun", "Signed?"), message("me", "Soon")).all { it.sender == null })
    }

    @Test fun aDayChangesByEachMessagesOwnZone() {
        val lines = lines(
            message("Kim", "a", at = "2026-11-12T17:30:00.000Z", zone = "Asia/Bangkok"), message("Kim", "b", at = "2026-11-13T08:00:00.000Z", zone = "Europe/Paris"),
            message("Kim", "c", at = "2026-11-13T18:00:00.000Z", zone = "Asia/Bangkok"),
        )
        assertEquals(listOf(false, false, true), lines.map { it.newDay != null })
        assertEquals("a zone this phone does not know is his", clock24, clock24.at("Nowhere/Land"))
    }

    private fun runs(words: String, vararg names: String) =
        Draft("Kit", text = words, mentions = names.map(Draft::Mention)).textRuns.map { it.text to it.isMention }

    /** As the send cuts them (`mentionsAt`), code unit for code unit. */
    @Test fun theMentionsTheDraftNamesAreCutOutOfItsWords() {
        assertEquals(
            listOf("@Idris" to true, " let's say Tuesday, " to false, "@Nora" to true, " too" to false),
            runs("@Idris let's say Tuesday, @Nora too", "Idris", "Nora"),
        )
        assertEquals(listOf("No one" to false), runs("No one"))
        assertEquals("a name only whole", listOf("@Anna, then " to false, "@Ann" to true), runs("@Anna, then @Ann", "Ann"))
        assertEquals("half of a pair is no letter", listOf("@Ann" to true, "\uD842\uDFB7, then @Ann" to false), runs("@Ann\uD842\uDFB7, then @Ann", "Ann"))
        assertEquals(listOf("@Cafe\u0301, then " to false, "@Caf\u00E9" to true), runs("@Cafe\u0301, then @Caf\u00E9", "Caf\u00E9"))
        assertEquals("one the send would not find ends the search", listOf("@Anna only, @Bo" to false), runs("@Anna only, @Bo", "Ann", "Bo"))
        assertEquals("a name twice is two mentions", listOf("@Kit" to true, " and " to false, "@Kit" to true), runs("@Kit and @Kit", "Kit", "Kit"))
        assertEquals("named once, its first alone", listOf("@Kit" to true, " and @Kit" to false), runs("@Kit and @Kit", "Kit"))
        val (rami, hello) = "\u0631\u0627\u0645\u064A" to "\u0645\u0631\u062D\u0628\u0627"
        assertEquals("right to left, in the order it is written", listOf("$hello " to false, "@$rami" to true, " $hello" to false), runs("$hello @$rami $hello", rami))
        assertEquals("a longer name written so", listOf("@$rami$hello" to false), runs("@$rami$hello", rami))
        assertEquals(emptyList<TextRun>(), Draft("Kit", reaction = "\uD83D\uDC4D").textRuns)
    }

    @Test fun theHeadNamesTheChatAndAGuessAsItsNetworkDoes() {
        val more = """"draft":{"to":"kit@s","text":"Hi"},"head":{"network":"WhatsApp","name":"Kit Moreau"},"networkIdentity":{"shownName":"Kitty"}"""
        assertEquals("Kit Moreau", card(more = more).recipientName)
        assertEquals("Kitty", card(more = more).copy(confirm = listOf(card(group = "guessed person"))).recipientName)
        assertEquals("kit@s", card(more = """"draft":{"to":"kit@s","text":"Hi"}""").recipientName)
    }

    @Test fun theNoteSaysWhoseWordsOrWhatItReplaces() {
        val card = card(more = """"draft":{"to":"Kit","text":"Hi"}""")
        assertNull(card.draftNote)
        assertEquals("Replaces an older draft", card.copy(replaces = "dec_0").draftNote)
        assertEquals("Your own words", card.copy(replaces = "dec_0", handEditedAt = "2026-12-18T10:00:00Z").draftNote)
    }

    /** A2: Handed stays dashed; 2 of 4 confirmed then connection lost keeps 2 solid and 3 & 4 dashed. */
    @Test fun bubblesTurnSolidOnlyWhenConfirmedAndKeepCountOnDrop() {
        val t0 = java.time.Instant.EPOCH
        var state: ActionState = ActionState.Running()
        state = state.applying(ActionEvent.Passed("handed", t0, mapOf("part" to "1", "of" to "4")))
        assertTrue(DraftDelivery.of(state).isDrafted(0))
        state = state.applying(ActionEvent.Passed("confirmed", t0.plusSeconds(1), mapOf("part" to "1", "of" to "4")))
        state = state.applying(ActionEvent.Passed("handed", t0.plusSeconds(2), mapOf("part" to "2", "of" to "4")))
        state = state.applying(ActionEvent.Passed("confirmed", t0.plusSeconds(3), mapOf("part" to "2", "of" to "4")))
        state = state.applying(ActionEvent.Passed("handed", t0.plusSeconds(4), mapOf("part" to "3", "of" to "4")))
        val mid = DraftDelivery.of(state)
        assertEquals(listOf(false, false, true, true), (0..3).map(mid::isDrafted))
        state = state.applying(ActionEvent.Failed(ActionFailure.of(CallError.StreamDropped)))
        val dropped = DraftDelivery.of(state)
        assertEquals(DraftDelivery.MayHaveGone(2), dropped)
        assertEquals(listOf(false, false, true, true), (0..3).map(dropped::isDrafted))
    }
}
