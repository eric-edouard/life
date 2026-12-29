package com.ericedouard.life.answers

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `AskAnswerTests`, and what a "Not yet" says of `NeedTests`. */
class AnswerWordsTest {
    private fun failureOf(send: String): ActionFailure {
        val event = LifeActions.ending(decoded("""{"ref":"dec_a","kind":"answered","send":$send}"""))
        return (event as ActionEvent.Failed).failure
    }

    private val askParts get() = decoded<List<RequestForOwner>>(fixture("ask_request_parts.json"))

    @Test fun aNotSentWithNoReasonSaysNothingWent() {
        assertEquals("It did not go. Nothing was sent.", failureOf("""{"state":"not_sent"}""").reason)
        assertEquals("It did not go. Nothing was sent.", failureOf("""{"state":"not_sent","reason":""}""").reason)
        assertEquals("Not sent: the bridge is down", failureOf("""{"state":"not_sent","reason":"the bridge is down"}""").reason)
    }

    @Test fun aSendThatMayHaveGoneSaysWhereToLookFirst() {
        val unsure = failureOf("""{"state":"may_have_gone"}""")
        assertEquals("Life isn’t sure if this sent. Check WhatsApp before sending again.", unsure.line(sends = true, channel = "WhatsApp"))
        assertEquals("Life isn’t sure if this sent. Check the chat before sending again.", unsure.line(sends = true, channel = ""))
        val parts = failureOf("""{"state":"may_have_gone","reason":"may have gone: 1 of its 2 parts"}""")
        assertEquals("may have gone: 1 of its 2 parts Check the chat before sending again.", parts.line(sends = true))
        // A reason that already says what to check is shown as is.
        val pending = failureOf("""{"state":"pending"}""")
        assertEquals(pending.reason, pending.line(sends = true, channel = "Mail"))
    }

    @Test fun anAnswerThatSendsNothingNeverSaysCheckTheChat() {
        val unsure = ActionFailure("Life answered, but this app couldn't read it.", isRetryAllowed = false, mayHaveHappened = true)
        assertEquals("Life answered, but this app couldn't read it.", unsure.line(sends = false))
    }

    @Test fun aSendSomeoneWroteBeforeNamesThem() {
        val failure = ActionFailure("not sent: someone wrote", isRetryAllowed = false, wrote = AnswerResult.Wrote(by = "Kit Moreau"))
        assertEquals("Kit Moreau wrote since.", failure.line(sends = true, channel = "WhatsApp"))
        assertEquals("Life is out of reach.", ActionFailure("Life is out of reach.", isRetryAllowed = true).line(sends = true))
    }

    @Test fun anAnswersOutcomeIsLifesWordsFirst() {
        fun outcome(json: String, needs: List<Need> = emptyList()) =
            AnswerOutcome.of(succeeded(decoded("""{"ref":"dec_a","kind":"answered",$json}""")), null, needs, clock = clock24)
        val needs = decoded<List<Need>>("""[{"kind":"event","line":"Fri 10:00"}]""")
        assertEquals(
            AnswerOutcome(AnswerOutcome.State.SETTLED, "In your calendar · Fri 10:00"), outcome(""""changed":{"added":{"eventId":"e1"}}""", needs),
        )
        for ((confirmed, words) in listOf(true to "Popups set", false to "Check popups in Calendar")) {
            val saved = outcome(""""changed":{"added":{"eventId":"e1","popupsConfirmed":$confirmed}}""", needs)
            assertEquals("In your calendar · Fri 10:00 · $words", saved?.line)
        }
        // A failed event says nothing here: the card's failure line does.
        assertNull(outcome(""""changed":{"added":{"error":"no calendar"}}"""))
        assertEquals(AnswerOutcome(AnswerOutcome.State.SETTLED, "Paid on Tue"), outcome(""""doneSeen":{"state":"seen","line":"Paid on Tue"}"""))
        assertEquals(AnswerOutcome.State.WAITING_ON_SOMEONE, outcome(""""doneSeen":{"state":"not_found"}""")?.state)
        assertNull(AnswerOutcome.of(ActionState.Idle, null, emptyList(), clock = clock24))
    }

    @Test fun aReplacedCardIsFollowedToTheNewestOneKnown() {
        fun item(json: String) = RequestThreadItem.of(wireJson.parseToJsonElement(json).jsonObject)!!
        fun closed(ref: String, by: String) =
            item("""{"ref":"$ref","state":"outdated","isOpen":false,"requestForOwner":{"withdrawn":{"replacedBy":"$by"}}}""")
        val asks = mapOf(
            "a" to closed("a", "b"), "b" to closed("b", "c"), "c" to item("""{"ref":"c","state":"needs_you"}"""),
            "x" to closed("x", "y"), "y" to closed("y", "x"),
        )
        // A card not read yet, or a loop, stops where it is.
        assertEquals(listOf("c", "c", "y", "q"), listOf("a", "c", "x", "q").map { RequestThreadItem.latestRef(it, asks::get) })
    }

    /** A reply to a closed card says how it ended from his tap on, as Life's record will. */
    @Test fun aReplyToAClosedCardSaysHowItEnded() {
        fun line(state: String, card: String, isOpen: Boolean = false) = RequestThreadItem.of(
            wireJson.parseToJsonElement("""{"ref":"a","state":"$state","isOpen":$isOpen,"requestForOwner":{$card}}""").jsonObject,
        )!!.replyLine
        val options = """"options":[{"id":"no","label":"Discard","discards":true},{"id":"yes","label":"Yes"}]"""
        assertNull(line("needs_you", "", isOpen = true))
        assertEquals("Sent", line("settled", """"answer":{"options":["yes"]},"sent":{"at":"2026-11-18T10:00:00.000Z"}"""))
        assertEquals("No longer needed", line("outdated", ""))
        assertEquals("Discarded", line("settled", """"answer":{"options":["no"]},$options"""))
        assertEquals("Answered", line("settled", """"answer":{"options":["yes"]},$options"""))
        assertEquals("Done", line("settled", ""))
        // He said he paid, and Life saw it: his answer stands, and it is done.
        val card = askParts.first().copy(doneSeen = RequestForOwner.DoneSeen(RequestForOwner.DoneSeen.State.SEEN))
        val paid = RequestThreadItem(
            "a", state = RequestThreadItem.State.SETTLED, isOpen = false, asked = card,
            closed = RequestThreadItem.Closed(answer = RequestThreadItem.Closed.Answer(options = listOf("yes"))),
        )
        assertEquals("Done", paid.replyLine)
    }

    @Test fun hisNewestChangeToADraftComesFirst() {
        val redoing = askParts.first { it.isRedoing }
        val revised = askParts.first { it.revised != null }
        assertEquals(DraftChange("Shorter, please", DraftChange.State.REDOING), redoing.change(null))
        assertEquals(DraftChange("In Thai, please", DraftChange.State.CHANGED), revised.change(null))
        // His words on their way win over what Life last said.
        assertEquals(DraftChange("Warmer", DraftChange.State.REDOING), revised.change("Warmer"))
    }

    private val signInCard get() = askParts.first { card -> card.options.any { it.signsIn } }

    @Test fun aSignInCardsSignInIsItsFormAlone() {
        val need = signInCard.needs.first { it.kind == Need.Kind.SIGNIN }
        assertTrue(signInCard.isSignIn)
        assertEquals("accounts.example.com" to "work", need.signInSite to need.signInAccount)
        assertEquals(listOf("accounts.example.com", "work"), need.rows.map { it.text })
    }

    /** A password typed as words would be an ordinary answer: no door of the card or its notification takes any. */
    @Test fun aSignInCardTakesNoWordsByAnyDoor() {
        val card = signInCard
        val signIn = card.options.first { it.signsIn }
        assertFalse(card.takesOwnWords)
        assertNull(card.answer(words = "hunter2"))
        assertNull(card.answer(words = "hunter2", option = signIn.id))
        val actions = CardNotification.actions(card).map { it.id }
        assertFalse(CardNotification.REPLY in actions)
        assertFalse("option:${signIn.id}" in actions)
        assertTrue(CardNotification.LATER in actions)
        assertNull(CardNotification.answer(CardNotification.REPLY, "hunter2", card))
        assertNull(CardNotification.answer("option:${signIn.id}", null, card))
        assertFalse(CardNotification.isOneTap(signIn, card))
        assertNotNull(CardNotification.answer(CardNotification.LATER, null, card))
    }

    @Test fun aSignInSiteKeepsItsPort() {
        fun site(url: String) = decoded<Need>("""{"kind":"signin","url":"$url","account":"work","line":"x"}""").signInSite
        assertEquals("accounts.example.com:8443", site("https://accounts.example.com:8443/login"))
        assertNull(site("http://a.example.com/"))
        assertEquals("a look-alike shows itself", "exampie.com", site("https://exampIe.com/login"))
    }

    /** A card that checks him has no one-tap answer on its notification, not even "Not me" (the iPhone's has that one): he answers it
     * on the card. The check is never queued, and only one that passed puts `ownerVerified` on the wire. */
    @Test fun aFaceIdOptionIsNotOneTapAndEncodesOwnerVerified() = runBlocking {
        val card = card(
            """[{"id":"confirm","label":"It's me","verifiesOwner":true},{"id":"decline","label":"Not me","icon":"no"}]""",
            """"recommended":"confirm"""",
        )
        val (confirm, decline) = card.options
        assertEquals(listOf(false, false), card.options.map { CardNotification.isOneTap(it, card) })
        assertFalse(CardNotification.actions(card).any { it.id == "option:confirm" })
        assertNull(CardNotification.answer("option:confirm", null, card))
        assertEquals("Confirming needs your computer.", SendTap.outOfReachReason(confirm, card))
        val request = card.answer(confirm)!!
        assertTrue(card.verifiesOwner(request))
        assertEquals(DeliveryMode.SEND_NOW, SendTap.delivery(request, card))
        assertFalse(card.verifiesOwner(card.answer(decline)!!))
        assertNull(request.arguments["ownerVerified"])
        val verified = request.copy(ownerVerified = OwnerProof.from(passed()))
        assertEquals(JsonPrimitive(true), verified.arguments["ownerVerified"])
        // Never read back: no stored or received text makes one.
        assertTrue(runCatching { decoded<AnswerRequest>(verified.arguments.toString()) }.isFailure)
    }

    @Test fun anUnlockOptionUnlocksFirstAndNeedsTheComputer() {
        val card = card(
            """[{"id":"unlock","label":"Unlock","verifiesOwner":true,"unlocksHost":true},{"id":"decline","label":"Not now","icon":"no"}]""",
        )
        val (unlock, decline) = card.options
        assertEquals(true to false, unlock.unlocksHost to decline.unlocksHost)
        assertFalse(CardNotification.isOneTap(unlock, card))
        assertEquals("Unlocking needs your computer.", SendTap.outOfReachReason(unlock, card))
        val request = card.answer(unlock)!!
        assertTrue(card.unlocksHost(request))
        assertEquals(DeliveryMode.SEND_NOW, SendTap.delivery(request, card))
        assertFalse(card.unlocksHost(card.answer(decline)!!))
    }

    @Test fun seeMyComputerIsTheAppsOwnAndNeedsTheComputer() {
        val card = card("""[{"id":"see","label":"See my computer","showsComputer":true},{"id":"done","label":"Done"}]""", asker = "agt_1")
        val (see, done) = card.options
        assertEquals(true to false, see.showsComputer to done.showsComputer)
        assertEquals(listOf(false, true), card.options.map { CardNotification.isOneTap(it, card) })
        assertTrue(SendTap.isOutwardAction(see, card))
        assertEquals("Seeing it needs your computer.", SendTap.outOfReachReason(see, card))
    }

    @Test fun notYetSaysTheDayTheCardComesBack() {
        fun put(answer: String, until: String) =
            decoded<AnswerResult>("""{"ref":"move:m/s","kind":"your move","changed":{"answer":"$answer","until":"$until"}}""")
        val notYet = put("not-yet", "2026-11-24")
        assertEquals("Life asks again Tue 24 Nov.", notYet.changed?.askAgainLine(clock24))
        assertEquals(HeldWords("Life asks again Tue 24 Nov.", isDone = true), succeeded(notYet).heldAnswerWords("Not yet", clock24))
        assertEquals("Back Tue 24 Nov.", put("later", "2026-11-24").changed?.askAgainLine(clock24))
        // Life's own instant shows its time, not only its day.
        val instant = put("later", "2026-12-19T11:30:00Z")
        assertEquals("Back Sat 19 Dec, 11:30.", instant.changed?.askAgainLine(clock24))
        assertEquals(
            AnswerOutcome(AnswerOutcome.State.LATER, "Back Sat 19 Dec, 11:30"),
            AnswerOutcome.of(succeeded(instant), null, emptyList(), clock = clock24),
        )
    }
}
