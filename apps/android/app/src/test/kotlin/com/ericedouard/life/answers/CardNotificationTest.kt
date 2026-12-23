package com.ericedouard.life.answers

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** The iPhone's `DraftReadySendTests`. */
class CardNotificationTest {
    private val options = """[{"id":"send","label":"Send","outgoing":true},{"id":"wait","label":"Wait"}]"""
    private fun drafted(text: String = "See you at eight", more: String = "") =
        card(options, """"recommended":"send","draft":{"to":"Kit","channel":"whatsapp","text":"$text"}$more""")
    private fun ids(kept: Map<String, String>) = CardNotification.expandedActions(kept)?.map { it.id }

    @Test fun aDraftReadyNotificationOffersSendOnlyWhenTheCardCanBeSentFromIt() {
        val sendable = CardNotification.kept(drafted(), "{}")
        assertEquals(listOf("send", "edit", "later"), ids(sendable))
        // Ids alone on disk: never the words, nor to whom.
        assertFalse(sendable.values.any { "eight" in it || "Kit" in it })
        val guess = """{"ref":"person:inf_kit","cardVersion":"1","group":"guessed person","title":"t","question":"q","asker":"life",
            "options":[],"clips":[],"likelyPeople":[],"links":[]}"""
        assertEquals(listOf("edit", "later"), ids(CardNotification.kept(drafted(more = ""","confirm":[$guess]"""), "{}")))
        // Nor while its draft is redone, or once someone wrote.
        val redoing = ""","revision":{"at":"2026-12-18T10:00:00Z","words":"Shorter","state":"redoing"}"""
        assertEquals(listOf("edit", "later"), ids(CardNotification.kept(drafted(more = redoing), "{}")))
        assertEquals(listOf("edit", "later"), ids(CardNotification.kept(drafted(more = ""","wroteSince":{"at":"2026-12-18T10:00:00Z"}"""), "{}")))
    }

    @Test fun aDraftReadyNotificationWhoseKeptIdsDontReadNeverSends() {
        val old = mapOf(CardNotification.DRAFT_READY to """{"digest":"0000"}""")
        assertEquals("That draft changed. Open the chat", CardNotification.refusal(drafted(), old))
        assertEquals(listOf("edit", "later"), ids(old))
        assertNull(CardNotification.refusal(drafted(), emptyMap()))
        // The words shown are the words there, or nothing goes.
        val kept = CardNotification.kept(drafted(), "{}")
        assertNull(CardNotification.refusal(drafted(), kept))
        assertEquals("That draft changed. Open the chat", CardNotification.refusal(drafted("See you at nine"), kept))
    }

    @Test fun aCardNotificationThatKeptNoCardKeepsItsOwnActions() {
        assertNull(CardNotification.expandedActions(mapOf("kind" to "requestForOwner.new")))
        assertNull(CardNotification.expandedActions(emptyMap()))
    }

    /** An answer from a notification names the version it showed, never the one of the card read again. */
    @Test fun aNotificationsAnswerNamesTheVersionItShowed() {
        val shown = card(options, version = "shown")
        val now = card(options, version = "now")
        val kept = CardNotification.kept(shown, "{}")
        assertEquals("shown", CardNotification.bound(CardNotification.answer("option:wait", null, now)!!, kept)?.cardVersion)
        assertNull(CardNotification.bound(now.answer(now.option("wait"))!!, emptyMap()))
        assertEquals(AnswerRequest.later("dec_1"), CardNotification.bound(AnswerRequest.later("dec_1"), emptyMap()))
    }
}
