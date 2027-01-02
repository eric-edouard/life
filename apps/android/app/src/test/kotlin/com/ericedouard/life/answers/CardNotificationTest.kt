package com.ericedouard.life.answers

import com.ericedouard.life.connector.MCPClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/** The iPhone's `DraftReadySendTests` and `OwnerRequestNotification`'s words, as Android shows them. */
class CardNotificationTest {
    private val options = """[{"id":"send","label":"Send","outgoing":true},{"id":"wait","label":"Wait"}]"""
    private fun drafted(more: String = "", fields: String = """"text":"See you at eight"""", options: String = this.options) =
        card(options, """"recommended":"send","draft":{"to":"Kit","channel":"whatsapp",$fields}$more""")
    private fun ids(card: RequestForOwner, isWhole: Boolean = true) = CardNotification.actions(card, isWhole).map { it.id }

    @Test fun sendIsOfferedOnlyWhenTheCardCanBeSentFromIt() {
        assertEquals(listOf("send", "option:wait", "later"), ids(drafted()))
        val guess = """{"ref":"person:inf_kit","cardVersion":"1","group":"guessed person","title":"t","question":"q","asker":"life",
            "options":[],"clips":[],"likelyPeople":[],"links":[]}"""
        for (card in listOf(
            drafted(""","confirm":[$guess]"""),
            drafted(""","revision":{"at":"2026-12-18T10:00:00Z","words":"Shorter","state":"redoing"}"""),
            drafted(""","blockedBy":{"at":"2026-12-18T10:00:00Z","by":"Kit","text":"Make it nine?"}"""),
            // More goes out than the notification says.
            drafted(fields = """"text":"Hi","somethingNew":"x""""),
            drafted(fields = """"text":"Hi","files":[{"name":"plan.pdf","size":3}]"""),
            drafted(fields = """"text":"Hi","replacesMessage":"m1","quoted":{"sender":"You","text":"Hello"}"""),
            drafted(fields = """"text":"Hi","sendBlocked":"Not on this computer""""),
        )) {
            assertEquals(card.toString(), listOf("option:wait", "reply", "later"), ids(card))
            assertNull(CardNotification.answer("send", null, card))
        }
    }

    /** A card that checks him, signs him in or unlocks his computer is answered on the card, even with its plain option or his words. */
    @Test fun aCardThatChecksHimIsNeverAnsweredFromItsNotification() {
        for (check in listOf("verifiesOwner", "signsIn", "unlocksHost")) for (outgoing in listOf(true, false)) {
            val card = drafted(options = """[{"id":"send","label":"Send","outgoing":$outgoing,"$check":true},{"id":"wait","label":"Wait"}]""")
            assertEquals("$check $outgoing", listOf("later"), ids(card))
            for (action in listOf("send", "option:send", "option:wait", "reply")) assertNull("$check $action", CardNotification.answer(action, "Yes", card))
        }
    }

    /** What the app carries out itself is done on the card: a tap here would only send a plain answer, which Life refuses. */
    @Test fun aNotificationNeverOffersWhatTheAppCarriesOut() {
        for (act in MCPClient.CARRIES_OUT) {
            val id = if (act == "open_encryption") act else "go"
            val mark = if (act == "open_encryption") "" else ""","$act":true"""
            val card = card("""[{"id":"$id","label":"Go"$mark},{"id":"decline","label":"Not now","icon":"no"}]""", asker = "life")
            assertNull(act, CardNotification.answer("option:$id", null, card))
        }
        val encrypt = card("""[{"id":"open_encryption","label":"Encrypt"},{"id":"decline","label":"Not now","icon":"no"}]""", asker = "life")
        assertNotNull(CardNotification.answer("option:decline", null, encrypt))
    }

    /** Words Android cut are answered on the card, but for his own words and Later. */
    @Test fun aCardCutShortOffersNoneOfItsAnswers() = assertEquals(listOf("reply", "later"), ids(drafted(), isWhole = false))

    @Test fun threeButtonsAtMostTheCardsOwnFirst() {
        val three = """[{"id":"a","label":"A"},{"id":"b","label":"B"},{"id":"c","label":"C"}]"""
        assertEquals(listOf("option:b", "option:a", "later"), ids(card(three, """"recommended":"b"""")))
        assertEquals(listOf("reply", "later"), ids(card()))
        assertEquals(listOf("option:a", "option:b", "option:c"), ids(card(three, group = "guessed person")))
    }

    /** What an answer adds to his calendar shows on the card alone. */
    @Test fun anAnswerThatWritesInHisCalendarIsNotOneTap() =
        assertEquals(listOf("reply", "later"), ids(card("""[{"id":"add","label":"Add","adds":true}]""")))

    @Test fun aDraftIsWrittenWholeWithWhoAndWhere() {
        assertEquals("Draft for Kit is ready", CardNotification.title(drafted()))
        assertEquals("To Kit on WhatsApp: \"See you at eight\"", CardNotification.body(drafted()))
        assertEquals("To Kit on WhatsApp: \"Hi\"\n\"There\"", CardNotification.body(drafted(fields = """"bubbles":["Hi","There"]""")))
        assertEquals(
            "To Kit on WhatsApp: \"Yes\"\nReply to Mia: \"Dinner?\"\nMentions Mia",
            CardNotification.body(drafted(fields = """"text":"Yes","quoted":{"sender":"Mia","text":"Dinner?"},"mentions":[{"name":"Mia"}]""")),
        )
        assertEquals("To Kit on WhatsApp\nReaction 👍 to Mia: \"Dinner?\"", CardNotification.body(drafted(fields = """"reaction":"👍","quoted":{"sender":"Mia","text":"Dinner?"}""")))
        val mail = card(options, """"draft":{"to":"kit@example.com","from":"me@example.com","cc":"mia@example.com","subject":"Dinner","text":"Eight?"}""", title = "Mail Kit")
        assertEquals("Mail Kit", CardNotification.title(mail))
        assertEquals("To kit@example.com: \"Eight?\"\nFrom me@example.com\nCc mia@example.com\nSubject Dinner", CardNotification.body(mail))
        assertNotNull(CardNotification.answer("send", null, mail))
    }

    @Test fun aQuestionSaysWhoAsksWhatForAndWhatHeNeeds() {
        val card = card(
            more = """"matter":{"id":"matter_1","name":"Flat move"},"deadline":"2026-12-24T18:00:00Z","needs":[{"kind":"amount","line":"€120 deposit"}]""",
            title = "Book the van?", question = "Friday at nine?", asker = "Movers",
        )
        assertEquals("Book the van?", CardNotification.title(card))
        assertEquals("Movers · Flat move · Thu 18:00", CardNotification.subtitle(card, clock24))
        assertEquals("Friday at nine?\n€120 deposit", CardNotification.body(card))
        assertEquals("", CardNotification.subtitle(card(asker = "life"), clock24))
    }

    @Test fun proofBoundApprovalsFailClosedInNotificationsWhileDeclinesStayAvailable() {
        val sha = "a".repeat(64)
        val review = ""","reviewFiles":[{"index":0,"id":"file_$sha","name":"proof.png","mime":"image/png","size":128,"sha256":"$sha","available":true}]"""
        val proofDraft = drafted(
            more = review,
            options = """[{"id":"send","label":"Send","outgoing":true,"requiresProofReview":true},{"id":"discard","label":"Discard","role":"discard","requiresProofReview":false},{"id":"drop","label":"Don't send","plainNo":true,"requiresProofReview":false}]""",
        )
        assertEquals(proofDraft.title, CardNotification.title(proofDraft))
        assertEquals(listOf("option:discard", "option:drop", "later"), ids(proofDraft))
        assertNull(CardNotification.answer("send", null, proofDraft))
        assertNotNull(CardNotification.answer("option:discard", null, proofDraft))
        assertNotNull(CardNotification.answer("option:drop", null, proofDraft))

        val proofChoice = card(
            options = """[{"id":"approve","label":"Use this version","requiresProofReview":true},{"id":"reject","label":"Decline","icon":"drop","plainNo":true,"requiresProofReview":false}]""",
            more = """"recommended":"approve"$review""",
        )
        assertEquals(listOf("option:reject", "reply", "later"), ids(proofChoice))
        assertNull(CardNotification.answer("option:approve", null, proofChoice))
        assertNotNull(CardNotification.answer("option:reject", null, proofChoice))
        assertNotNull(CardNotification.answer("reply", "Fix the header", proofChoice))
        assertEquals(CardNotification.PROOF_REVIEW_NOTICE, CardNotification.summary(proofDraft, isWhole = true))
    }

    @Test fun truncatedCardHidesSendAndTellsOwnerToOpenLife() {
        assertEquals(CardNotification.TRUNCATED_NOTICE, CardNotification.summary(drafted(), isWhole = false))
        assertEquals(listOf("reply", "later"), ids(drafted(), isWhole = false))
    }

    @Test fun brokenSetupShowsFixItAlone() {
        val fix = card(
            options = """[{"id":"fix","label":"Fix"},{"id":"drop","label":"Drop"}]""",
            more = """"isWaitingOnOwner":true""",
            group = "fix",
            title = "WhatsApp stopped answering messages right now",
            question = "Open Life to reconnect it.",
        )
        assertEquals(listOf(CardNotification.Action(CardNotification.FIX, "Fix it")), CardNotification.actions(fix))
        assertEquals("", CardNotification.subtitle(fix, clock24))
        assertNull(CardNotification.answer(CardNotification.FIX, null, fix))
        assertNull(CardNotification.answer(CardNotification.LATER, null, fix))
    }

    @Test fun draftReadyDigestDetectsSplitsAndPreservesRecipientInTitle() {
        val shown = listOf("On my way", "Ten minutes")
        val kept = DraftReadyNotification.Kept(DraftReadyNotification.digest(shown), isSendable = true)
        assertEquals(64, kept.digest.length)
        assertEquals(true, DraftReadyNotification.isUnchanged(shown, kept))
        assertEquals(false, DraftReadyNotification.isUnchanged(listOf("On my way", "Twenty minutes"), kept))
        assertEquals(false, DraftReadyNotification.digest(listOf("ab", "c")) == DraftReadyNotification.digest(listOf("a", "bc")))
        assertEquals("Mai", DraftReadyNotification.nameInTitle(DraftReadyNotification.title("Mai")))
        assertNull(DraftReadyNotification.nameInTitle("Reply to Mai"))
        assertEquals(
            "Mai · Reply ready",
            DraftReadyNotification.title("Reply ready", over = "Draft for Mai is ready", to = "Mai"),
        )
        assertEquals(
            "Draft for Mai is ready now",
            DraftReadyNotification.title("Draft for Mai is ready now", over = "Draft for Mai is ready", to = "Mai"),
        )
        assertEquals("Mail Kit", CardNotification.displayTitle(card(options, """"draft":{"to":"kit@example.com","from":"me@example.com","subject":"Hi","text":"Yo"}""", title = "Mail Kit"), "Custom"))
        assertEquals(DraftReadyNotification.CHANGED, DraftReadyNotification.refusal(drafted(), null))
    }

    @Test fun concernedPartyAndNeedsFootFollowRules() {
        val withParty = drafted(
            more = ""","networkIdentity":{"network":"whatsapp","handle":"+1000","party":{"ref":"person:kit","name":"Kit","kind":"person"}}""",
        )
        assertEquals("person:kit", CardNotification.concernedParty(withParty)?.ref)
        val guessed = drafted(
            more = ""","confirm":[{"ref":"person:kit","cardVersion":"1","group":"guessed person","title":"t","question":"q","asker":"life","options":[],"clips":[],"likelyPeople":[],"links":[]}],"networkIdentity":{"network":"whatsapp","handle":"+1000","party":{"ref":"person:kit","name":"Kit","kind":"person"}}""",
        )
        assertNull(CardNotification.concernedParty(guessed))
        val guessedIdentity = drafted(
            more = ""","networkIdentity":{"network":"whatsapp","handle":"+1000","isPartyGuessed":true,"party":{"ref":"person:kit","name":"Kit","kind":"person"}}""",
        )
        assertNull(CardNotification.concernedParty(guessedIdentity))
        val malformedGuessedIdentity = drafted(
            more = ""","networkIdentity":{"network":"whatsapp","handle":"+1000","isPartyGuessed":"false","party":{"ref":"person:kit","name":"Kit","kind":"person"}}""",
        )
        assertNull(CardNotification.concernedParty(malformedGuessedIdentity))
        val calendarCard = card(options = """[{"id":"add","label":"Add","adds":true}]""")
        assertEquals("Add blocks busy time with popup reminders. No guests or email.", CardNotification.needsFoot(calendarCard))
        val paymentCard = card(more = """"doneSeenBy":"payment"""")
        assertEquals("I watch your bank and close this when the transfer shows.", CardNotification.needsFoot(paymentCard))
    }

    @Test fun onlyInLifeNamesOmittedActions() {
        val four = card("""[{"id":"a","label":"A"},{"id":"b","label":"B"},{"id":"c","label":"C"},{"id":"d","label":"D"}]""")
        assertEquals(3, CardNotification.actions(four).size)
        assertEquals("In Life: C, D, your own words", CardNotification.onlyInLife(four))
    }
}
