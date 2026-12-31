package com.ericedouard.life.answers

import com.ericedouard.life.messaging.ChatPageDraft
import com.ericedouard.life.messaging.DraftReply
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

/** The iPhone's `DraftCardTests`. */
class DraftCardTest {
    private fun options(vararg json: String) = decoded<List<RequestForOwner.Option>>("[${json.joinToString(",")}]")
    private val send = """{"id":"send","label":"Send","outgoing":true,"role":"send"}"""
    private fun chatDraft(json: String) = DraftCard.of(decoded(json))
    private fun page(name: String) = draftsOf("read_messaging_chat_page_$name.json")
    private val now = t0

    @Test fun aChatPageReadsEveryDraftWhole() {
        val card = page("draft").first()
        assertEquals("dec_000000000001", card.requestForOwner)
        assertTrue(card.cardVersion.isNotEmpty())
        assertEquals(listOf("Perfect, see you there"), card.draft?.bubbleWords)
        assertTrue(card.handEditedAt == null && card.bubblesByOwner.isEmpty())
    }

    @Test fun aDraftCardCarriesItsEditAndLater() {
        val card = chatDraft(
            """{"requestForOwner":"dec_9","cardVersion":"v2","multiSelect":false,"options":[],
            "draft":{"to":"Ben","channel":"whatsapp","bubbles":["Hi","15h30"]},"handEditedAt":"2026-12-18T10:00:00Z","bubblesByOwner":[1],
            "laterUntil":"2026-12-19T08:00:00Z"}""",
        )
        assertTrue(card.handEditedAt != null && card.bubblesByOwner == listOf(1) && card.laterUntil != null)
        // A draft shape this build doesn't know is no draft, never a failed page.
        assertNull(chatDraft("""{"requestForOwner":"dec_2","cardVersion":"v","draft":{"bubbles":3}}""").draft)
    }

    @Test fun theAnswerBarPicksItsAnswersByRoleNeverByLabel() {
        val closes = """"closes":{"action":"drop","matterOutcome":"no_matter","remainingSteps":0,"steps":[],"todoItems":[]}"""
        val (sends, none, mine, later) = options(
            send, """{"id":"no-reply-3","label":"Whatever","role":"no-reply",$closes}""", """{"id":"mine","label":"Anything","role":"discard"}""",
            """{"id":"later","label":"Later","role":"later"}""",
        )
        val answers = DraftAnswers(listOf(sends, none, mine, later))
        assertEquals(listOf(sends, mine, none), listOf(answers.send, answers.discard, answers.closes))
        assertTrue(answers.others.isEmpty())
        // Options Life marks as neither stay among the others.
        val drop = options("""{"id":"drop","label":"Discard"}""").single()
        val old = DraftAnswers(listOf(sends, drop))
        assertTrue(old.discard == null && old.closes == null && old.others == listOf(drop))
        // A discard that would send is never "Discard".
        assertNull(DraftAnswers(options("""{"id":"x","label":"x","role":"discard","outgoing":true}""")).discard)
        val marked = DraftAnswers(options("""{"id":"no-reply-2","label":"Leave it","role":"no-reply"}""", """{"id":"a","label":"Mine now","discards":true}""", send))
        assertEquals(listOf("a", "no-reply-2", "send"), listOf(marked.discard?.id, marked.closes?.id, marked.send?.id))
        // A put-off is picked by its role; an id alone never makes one.
        assertTrue(DraftAnswers(options(send, """{"id":"hold-it-9","label":"Hold","role":"put-off"}""")).others.isEmpty())
        assertEquals(listOf("not-now"), DraftAnswers(options(send, """{"id":"not-now","label":"Not now"}""")).others.map { it.id })
        val closesOnly = """{"id":"done","label":"Done",${closes.replace("drop", "done")}}"""
        assertNull(DraftAnswers(options(closesOnly, send)).closes)
    }

    @Test fun theAnswerBarsLaterAndEffectsComeFromTheWire() {
        val back = now.plusSeconds(3600 * 20)
        val all = options(send, """{"id":"not-yet","label":"Not yet","role":"not-yet"}""", """{"id":"later","label":"Later","role":"later"}""")
        val bare = DraftAnswers(all)
        assertTrue(!bare.hasLater && bare.laterEffect(now, clock24) == null && bare.others.isEmpty())
        val backed = DraftAnswers(all, askAgainAt = back)
        assertTrue(backed.hasLater)
        assertEquals(listOf(all[1]), backed.others)
        assertEquals("Back tomorrow 04:00", backed.laterEffect(now, clock24))
        assertTrue("Later stands apart, with its time", backed.inOrder.none { it.isPutOff })
        assertEquals("Life asks again tomorrow 04:00", backed.effect(all[1], now, clock24))
        // The put-off option's own time wins over the card's.
        val own = options(send, """{"id":"later","label":"Later","role":"later","askAgainAt":"2027-01-15T09:00:00Z"}""")
        assertEquals(own[1].askAgainAt, DraftAnswers(own, askAgainAt = back).laterAt)
        assertNotNull(own[1].askAgainAt)
        assertEquals(own[1].askAgainAt, chatDraft("""{"requestForOwner":"dec_1","cardVersion":"v","askAgainAt":"2027-01-15T09:00:00Z"}""").askAgainAt)

        val (_, mine, none, other, unmarked) = options(
            send, """{"id":"mine","label":"Discard","role":"discard"}""",
            """{"id":"no-reply-3","label":"No reply needed","role":"no-reply","closes":{"action":"drop","matterOutcome":"no_matter","remainingSteps":0,"steps":[],"todoItems":[]}}""",
            """{"id":"skip","label":"Skip"}""", """{"id":"no-reply","label":"No reply needed"}""",
        )
        val answers = DraftAnswers(listOf(mine, none, other))
        assertNull(answers.effect(mine, now, clock24))
        assertEquals("Closes this. Nothing is sent.", answers.effect(none, now, clock24))
        // The wire says nothing: no line, never one guessed from its words.
        assertNull(answers.effect(other, now, clock24))
        assertNull(DraftAnswers(listOf(unmarked)).effect(unmarked, now, clock24))
    }

    @Test fun theDraftBarsMoreMenuFollowsTheCardsRules() {
        fun closes(outcome: String, left: Int) = """"closes":{"action":"drop","matter":{"id":"m_1","name":"Dinner with Jonas"},"matterOutcome":"$outcome",
            "remainingSteps":$left,"steps":[{"kind":"promise","ref":"obs_1","text":"Reply"}],"todoItems":[]}"""
        val noReply = """{"id":"no-reply-2","label":"No reply needed","role":"no-reply","icon":"drop",${closes("closes_matter", 0)}}"""
        val plainNo = """{"id":"no","label":"Don’t send","icon":"no","plainNo":true}"""
        val whole = DraftAnswers(
            options(
                send, """{"id":"opaque-discard","label":"Custom label","role":"discard","discards":true}""", """{"id":"label-only","label":"I’ll handle it"}""",
                """{"id":"label-only-no-reply","label":"No reply needed"}""", noReply, """{"id":"drop","label":"Don’t send","icon":"drop"}""", plainNo,
            ),
        )
        assertEquals("opaque-discard" to "no-reply-2", whole.discard?.id to whole.closes?.id)
        assertEquals(listOf("no-reply-2"), whole.menu.map { it.id })
        assertEquals(listOf("label-only", "label-only-no-reply"), whole.others.map { it.id })
        assertNull(whole.effect(whole.discard!!, now, clock24))
        assertEquals("Closes Dinner with Jonas. Nothing is sent.", whole.effect(whole.closes!!, now, clock24))
        assertTrue(whole.others.all { whole.effect(it, now, clock24) == null })

        val roleOnly = DraftAnswers(options(send, """{"id":"no-reply-2","label":"No reply needed","role":"no-reply"}""", plainNo))
        assertEquals("no-reply-2", roleOnly.closes?.id)
        assertEquals(listOf("no-reply-2"), roleOnly.menu.map { it.id })
        assertTrue(roleOnly.others.isEmpty())

        val dropIt = """{"id":"drop-it","label":"Drop it","icon":"drop","ends":"step",${closes("keeps_matter_open", 1)}}"""
        val closing = DraftAnswers(options(send, dropIt, """{"id":"discard","label":"I’ll handle it","role":"discard","discards":true}""", noReply))
        assertEquals("no-reply-2", closing.closes?.id)
        assertEquals(listOf("no-reply-2"), closing.menu.map { it.id })
        assertTrue(closing.others.isEmpty())
        val drop = options(dropIt).single()
        assertTrue(closing.isDrop(drop))
        assertEquals("Drops this step. 1 step left.", closing.effect(drop, now, clock24))
        assertEquals("Closes Dinner with Jonas. Nothing is sent.", closing.effect(closing.closes!!, now, clock24))

        val noOnly = DraftAnswers(options(send, plainNo))
        assertTrue(noOnly.menu.map { it.id } == listOf("no") && noOnly.others.isEmpty() && noOnly.closes == null)
        val dropOnly = DraftAnswers(options(send, """{"id":"drop","label":"Don’t send","icon":"drop"}"""))
        assertTrue(dropOnly.menu.map { it.id } == listOf("drop") && dropOnly.others.isEmpty() && dropOnly.menu.all(dropOnly::isDrop))
    }

    private fun bar(action: ActionState = ActionState.Idle, tapped: String? = null, isRedrafting: Boolean = false, later: Instant? = null) =
        DraftBarState.of(action, tapped, send = "send", isRedrafting = isRedrafting, laterUntil = later)

    @Test fun theAnswerBarStateMachine() {
        assertEquals(DraftBarState.Open(), bar())
        assertEquals(DraftBarState.Redrafting, bar(isRedrafting = true))
        assertEquals(DraftBarState.Later(Instant.EPOCH), bar(later = Instant.EPOCH))
        assertEquals(DraftBarState.Sending, bar(ActionState.Running(), "send"))
        val failed = ActionState.Failed(ActionFailure("WhatsApp is down", isRetryAllowed = true))
        assertEquals(DraftBarState.NotSent("WhatsApp is down"), bar(failed, "send"))
        // A failed answer that sends nothing leaves every answer, with why.
        assertEquals(DraftBarState.Open("WhatsApp is down"), bar(failed, "discard"))
        val unsure = ActionState.Failed(ActionFailure("Dropped", isRetryAllowed = false, mayHaveHappened = true))
        assertEquals(DraftBarState.MayHaveGone, bar(unsure, "send"))
        // Someone wrote first: every answer stays, and the card says who.
        val wrote = ActionState.Failed(failed.failure.copy(wrote = AnswerResult.Wrote(by = "Ben")))
        assertEquals(DraftBarState.Open(), bar(wrote, "send"))
        assertEquals(DraftBarState.Busy("mine"), bar(ActionState.Running(), "mine"))
        // Life's answer proves a send; one that says nothing of it does not.
        assertEquals(DraftBarState.Done, bar(succeeded(decoded(fixture("answer_request_for_owner_sent.json"))), "send"))
        assertEquals(DraftBarState.MayHaveGone, bar(recorded, "send"))
    }

    /** A Send that may have gone is never offered twice. */
    @Test fun theRowUnderADraftFollowsWhereItStands() {
        fun row(state: DraftBarState) = state.controls.joinToString(" ")
        assertEquals("STOP", row(DraftBarState.Writing))
        assertEquals("DISCARD EDIT CHANGE SEND", row(DraftBarState.Open()))
        assertEquals("STOP", row(DraftBarState.Redrafting))
        assertEquals("DISCARD EDIT CHANGE TRY_AGAIN", row(DraftBarState.NotSent("WhatsApp is down")))
        assertEquals("CHECK", row(DraftBarState.MayHaveGone))
        for (state in listOf(DraftBarState.Sending, DraftBarState.Done, DraftBarState.Later(null))) assertEquals("", row(state))
    }

    @Test fun whereADraftGoesInItsWords() {
        val chat = DraftDestination("Jonas Weber", "WhatsApp")
        assertEquals("Send to Jonas" to "To Jonas Weber on WhatsApp", chat.sendLabel to chat.sentTo)
        assertEquals("Send to group", DraftDestination("Atelier Nord", "LINE", people = 6).sendLabel)
        assertEquals("Send to group", DraftDestination("Ana, Ben", "LINE", people = 2).sendLabel)
        assertEquals("Send to nora@example.test + 1", DraftDestination("nora@example.test", null, cc = "pierre@example.test").sendLabel)
    }

    private val thursday = Instant.ofEpochSecond(1_766_044_800)  // Thu 18 Dec 2025 08:00 UTC

    @Test fun laterSaysWhenItComesBack() {
        assertEquals("Back today 18:00", clock24.back(thursday.plusSeconds(3600 * 10), thursday))
        assertEquals("Back tomorrow 09:00", clock24.back(thursday.plusSeconds(3600 * 25), thursday))
        assertEquals("Back Sun 08:00", clock24.back(thursday.plusSeconds(3600 * 72), thursday))
    }

    @Test fun everyBackLineIsOneFormatOnHisClock() {
        val back = thursday.plusSeconds(3600 * 26)
        assertEquals("Back tomorrow 10:00 AM", clock12.back(back, thursday))
        assertEquals("Back tomorrow 10:00", clock24.back(back, thursday))
        assertEquals("Back tomorrow 10:00", DraftAnswers(emptyList(), askAgainAt = back).laterEffect(thursday, clock24))
        val card = card("""[{"id":"later","label":"Later","role":"later"}]""").copy(askAgainAt = back)
        assertEquals("Back tomorrow 10:00", card.effect(card.options[0], thursday, clock24))
        val tapped = decoded<AnswerResult>("""{"ref":"dec_1","kind":"agent question","changed":{"answer":"later","until":"2025-12-19T10:00:00Z"}}""")
        assertEquals("Back tomorrow 10:00 AM.", tapped.changed?.askAgainLine(clock12, thursday))
        assertEquals("Back tomorrow 10:00.", tapped.changed?.askAgainLine(clock24, thursday))
    }

    @Test fun anEditedDraftHasOneProvenanceAndTheMatterHeaderFollowsTheSend() {
        val edited = DraftProvenance.of(isHandEdited = true, isRedrafting = false)
        assertEquals("Your own words · not sent", edited.headerLine(DraftDelivery.NotSent))
        assertEquals("Your own words", edited.note)
        val life = DraftProvenance.of(isHandEdited = false, isRedrafting = false)
        assertNull(life.note)
        assertEquals("Life’s draft · not sent", life.headerLine(DraftDelivery.NotSent))
        for (went in listOf(DraftDelivery.Handed(1), DraftDelivery.Sent, DraftDelivery.MayHaveGone(), DraftDelivery.PartlySent(1, 2))) {
            assertEquals("Life’s draft" to "Your own words", life.headerLine(went) to edited.headerLine(went))
        }
        assertEquals("Life is redrafting…", DraftProvenance.of(isHandEdited = true, isRedrafting = true).headerLine(DraftDelivery.NotSent))
        assertNotNull(page("draft_edited").first().handEditedAt)
    }

    @Test fun onlyAWordsDraftStandsInAsSentBubbles() {
        fun isWords(fields: String) =
            chatDraft("""{"requestForOwner":"dec_9","cardVersion":"v","options":[],"draft":{"to":"Ben","channel":"whatsapp",$fields}}""").draft?.isWordsOnly
        assertEquals(true, isWords(""""bubbles":["Hi","15h30"]"""))
        assertEquals(false, isWords(""""files":[{"name":"a.jpg","size":3,"mime":"image/jpeg"}]"""))
        assertEquals(false, isWords(""""text":"Look","files":[{"name":"a.jpg","size":3}]"""))
        assertEquals(false, isWords(""""reaction":"👍""""))
    }

    @Test fun aGuessedRecipientKeepsItsTildeOnEveryLine() {
        val draft = Draft("Kit Moreau", "whatsapp", "See you at eight")
        val guessed = DraftDestination.of(draft, "Kit Moreau", "WhatsApp", isGuessed = true)
        assertEquals("Send to ~ Kit Moreau" to "To ~ Kit Moreau on WhatsApp", guessed.sendLabel to guessed.sentTo)
        assertEquals("Send to Kit", DraftDestination.of(draft, "Kit Moreau", "WhatsApp").sendLabel)
        val mail = decoded<Draft>("""{"to":"nora@example.test","from":"me@example.test","text":"Hello","cc":"pierre@example.test"}""")
        val guessedMail = DraftDestination.of(mail, "nora@example.test", null, isGuessed = true)
        assertEquals("Send to ~ nora@example.test + 1" to "To ~ nora@example.test", guessedMail.sendLabel to guessedMail.sentTo)
        assertEquals("~ nora@example.test", mail.mailSheet(isRecipientGuessed = true)?.fields?.first { it.label == "To" }?.value)
    }

    // Scheduled sends: approved now, sent by Life at its time, with Cancel and Send now until then.

    private fun scheduledBar(action: ActionState = ActionState.Idle, tapped: String? = null, at: Instant? = thursday) =
        DraftBarState.of(action, tapped, send = "send", isRedrafting = false, scheduledFor = at)

    @Test fun aSendWithATimeAheadIsScheduledNeverSent() {
        val result = decoded<AnswerResult>("""{"ref":"dec_1","kind":"agent question","scheduledFor":"2025-12-18T08:00:00Z"}""")
        val state = succeeded(result)
        assertEquals(DraftBarState.Scheduled(thursday), scheduledBar(state, "send", at = null))
        assertEquals("UNSCHEDULE SEND_NOW", DraftBarState.Scheduled(thursday).controls.joinToString(" "))
        assertEquals(DraftDelivery.NotSent, DraftDelivery.of(state))
        assertTrue(result.leavesOpen)
        assertEquals("Scheduled.", state.sendOutcome("Ana", "Reply", "whatsapp", clock24).word)
    }

    @Test fun aScheduledDraftOffersCancelAndSendNow() {
        val cancel = AnswerRequest.UNSCHEDULE_TAP
        assertEquals(DraftBarState.Scheduled(thursday), scheduledBar())
        assertEquals(DraftBarState.Scheduled(thursday, isCancelling = true), scheduledBar(ActionState.Running(), cancel))
        val late = ActionState.Failed(ActionFailure("It is being sent", isRetryAllowed = false))
        assertEquals(DraftBarState.Scheduled(thursday, failure = "It is being sent"), scheduledBar(late, cancel))
        assertEquals(DraftBarState.Open(), scheduledBar(recorded, cancel))
        // Life's read caught up with his Cancel.
        assertEquals(DraftBarState.Open(), scheduledBar(recorded, cancel, at = null))
        assertEquals(DraftBarState.Sending, scheduledBar(ActionState.Running(), "send"))
        assertEquals("""{"ref":"dec_1","options":[],"unschedule":true}""", AnswerRequest.unscheduling("dec_1").arguments.toString())
    }

    @Test fun aScheduledCardKeepsItsWordsHisToEditAndWaitsOnNothing() {
        val item = RequestThreadItem.of(
            decoded(
                """{"ref":"dec_1","isOpen":true,"state":"scheduled","requestForOwner":{"ref":"dec_1","cardVersion":"v1","group":"agent question",
                "title":"Reply","question":"Send?","asker":"owner","options":[$send],"clips":[],"likelyPeople":[],"links":[],
                "scheduledFor":"2025-12-18T08:00:00Z"}}""",
            ),
        )!!
        assertTrue(!item.isAnswerable && item.takesHandEdit && item.card?.scheduledFor == thursday)
        val page = ChatPageDraft.decode(
            decoded("""{"requestForOwner":"dec_1","cardVersion":"v","scheduledFor":"2025-12-18T08:00:00Z","sendAt":"2025-12-18T08:00:00Z"}"""),
        )
        assertEquals(listOf(thursday, thursday), listOf(page.scheduledFor, page.sendAt))
        assertTrue(DraftReply.waitingDrafts(listOf(page)).isEmpty())
    }

    @Test fun aNotificationNeverSendsAMessageWithATimeAhead() {
        val now = card("[$send]").copy(draft = Draft("Ana", "whatsapp", "Hi"))
        assertNotNull(CardNotification.answer(CardNotification.SEND, null, now))
        assertNull(CardNotification.answer(CardNotification.SEND, null, now.copy(sendAt = thursday)))
        assertNull(CardNotification.answer(CardNotification.SEND, null, now.copy(scheduledFor = thursday)))
    }

    @Test fun theWordsSayWhenItGoes() {
        val tomorrow = thursday.plusSeconds(3600 * 25)
        assertEquals("Goes tomorrow at 09:00", clock24.goes(tomorrow, thursday))
        assertEquals("Goes Sun 21 Dec at 08:00", clock24.goes(thursday.plusSeconds(3600 * 72), thursday))
        assertEquals("Tomorrow" to "Today", clock24.sendDayBefore(tomorrow, thursday) to clock24.sendDayBefore(thursday.plusSeconds(60), thursday))
        assertEquals("Goes as soon as your computer is ready", clock24.goes(thursday, thursday))
        assertEquals("Send at 09:00", clock24.sendLabel("Send", tomorrow))
    }
}
