package com.ericedouard.life.cards

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionProof
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.CardWord
import com.ericedouard.life.answers.DraftAnswers
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.answer
import com.ericedouard.life.answers.cardWords
import com.ericedouard.life.answers.deadlineLine
import com.ericedouard.life.answers.effect
import com.ericedouard.life.answers.isAboutWho
import com.ericedouard.life.answers.isPayment
import com.ericedouard.life.answers.isSignIn
import com.ericedouard.life.answers.needsFoot
import com.ericedouard.life.answers.takesOwnWords
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.thread.parseThread
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Covers K1 rules 1–18: replacedBy, load phases, deadline/needsFoot, multi-select, own words, sign-in safety, overflow menu, running/may-have-gone copy. */
class CardStandingTest {
    private val clock = HisClock(ZoneId.of("UTC"), is24Hour = true)
    private val now = Instant.parse("2026-12-24T10:00:00Z")

    private fun page(vararg cards: String) = LifeAPI.parseThread("""{"items":[${cards.joinToString(",")}]}""")

    private fun cardJson(
        ref: String,
        group: String = "agent question",
        options: String = """[{"id":"yes","label":"Yes"},{"id":"no","label":"No"}]""",
        isOpen: Boolean = true,
        extra: String = "",
        closed: String = "",
    ): String = if (isOpen) {
        """{"kind":"ask","ref":"$ref","state":"needs_you","isOpen":true,"requestForOwner":{"ref":"$ref","cardVersion":"v1","group":"$group","isWaitingOnOwner":true,"title":"Title $ref","question":"Question $ref","asker":"agent","options":$options,"clips":[],"likelyPeople":[],"links":[]$extra}}"""
    } else {
        """{"kind":"ask","ref":"$ref","state":"settled","isOpen":false,"requestForOwner":{"ref":"$ref","cardVersion":"v1","group":"$group","isWaitingOnOwner":false,"title":"Title $ref","question":"Question $ref","asker":"agent","options":$options$closed}}"""
    }

    @Test fun onlyAReplyToAnotherLifeTakesItsOwnRow() {
        fun isReply(options: String) = page(cardJson("c1", options = options)).card("c1")!!.card!!.isReplyToALife
        assertTrue(isReply("""[{"id":"send","label":"Send answer","outgoing":true},{"id":"decline","label":"Don't share"},{"id":"later","label":"Later"}]"""))
        assertFalse(isReply("""[{"id":"send","label":"Send","outgoing":true},{"id":"drop","label":"Drop it"}]"""))
        assertFalse(isReply("""[{"id":"yes","label":"Yes"},{"id":"no","label":"No"}]"""))
    }

    @Test fun latestRefFollowsReplacedByAndStopsOnCycle() {
        val thread = page(
            cardJson("c1", isOpen = false, closed = ""","withdrawn":{"why":"edited","replacedBy":"c2"}"""),
            cardJson("c2", isOpen = false, closed = ""","withdrawn":{"why":"edited","replacedBy":"c3"}"""),
            cardJson("c3", isOpen = true),
        )
        assertEquals("c3", RequestThreadItem.latestRef("c1", thread::card))

        val cycle = page(
            cardJson("a", isOpen = false, closed = ""","withdrawn":{"why":"x","replacedBy":"b"}"""),
            cardJson("b", isOpen = false, closed = ""","withdrawn":{"why":"x","replacedBy":"a"}"""),
        )
        assertEquals("b", RequestThreadItem.latestRef("a", cycle::card))
    }

    @Test fun cardLoadPhaseSeparatesAlreadyHandledDiscardedNotFoundAndOutOfReach() {
        val openAsk = page(cardJson("c1")).card("c1")!!
        val settledAsk = page(cardJson("c2", isOpen = false)).card("c2")!!
        val unconfirmedSend = page(
            cardJson(
                "c3",
                isOpen = false,
                options = """[{"id":"send","label":"Send","outgoing":true}]""",
                closed = ""","answer":{"options":["send"]}""",
            ),
        ).card("c3")!!
        assertEquals(CardLoadPhase.Ask("c1"), cardLoadPhase(openAsk, isOutOfReach = false, isDiscarded = false, hasLoadedThread = true))
        assertEquals(CardLoadPhase.DraftDiscarded, cardLoadPhase(openAsk, isOutOfReach = false, isDiscarded = true, hasLoadedThread = true))
        assertEquals(CardLoadPhase.AlreadyHandled, cardLoadPhase(settledAsk, isOutOfReach = false, isDiscarded = false, hasLoadedThread = true))
        assertEquals(CardLoadPhase.Ask("c3"), cardLoadPhase(unconfirmedSend, isOutOfReach = false, isDiscarded = false, hasLoadedThread = true))
        assertEquals(CardLoadPhase.OutOfReach, cardLoadPhase(null, isOutOfReach = true, isDiscarded = false, hasLoadedThread = true))
        assertEquals(CardLoadPhase.NotFound, cardLoadPhase(null, isOutOfReach = false, isDiscarded = false, hasLoadedThread = true))
        assertEquals(CardLoadPhase.Loading, cardLoadPhase(null, isOutOfReach = false, isDiscarded = false, hasLoadedThread = false))
        assertEquals(CardLoadPhase.Failed("boom"), cardLoadPhase(null, isOutOfReach = false, isDiscarded = false, hasLoadedThread = true, failureReason = "boom"))
    }

    @Test fun deadlineLineAndNeedsFootComeFromWire() {
        val ask = page(
            cardJson(
                "c1",
                extra = ""","deadline":"2026-12-24T18:00:00Z","doneSeenBy":"payment","needs":[{"kind":"amount","line":"42 EUR"}]""",
            ),
        ).card("c1")!!.card!!
        assertNotNull(ask.deadlineLine(clock))
        assertTrue(ask.deadlineLine(clock)!!.startsWith("Answer by "))
        assertEquals("I watch your bank and close this when the transfer shows.", ask.needsFoot)
    }

    @Test fun multiSelectSendsOnceOnDoneAndOnlyPlainNoIsOneTap() {
        val options = """[{"id":"a","label":"Option A"},{"id":"b","label":"Option B"},{"id":"none","label":"Skip all","plainNo":true}]"""
        val card = page(cardJson("m1", options = options, extra = ",\"multiSelect\":true,\"recommended\":\"b\"")).card("m1")!!.card!!
        val rows = card.multiSelectRows(isOutOfReach = false)
        assertEquals(listOf("a", "b"), rows.map { it.id })
        assertEquals(setOf("b"), card.initialTicks(rows))
        assertEquals(listOf("none"), card.oneTapOptions.map { it.id })

        val req = card.answer(setOf("a", "b"))
        assertEquals(AnswerRequest("m1", listOf("a", "b"), "v1"), req)
        assertNull("empty ticks never send", card.answer(emptySet()))
    }

    @Test fun ownWordsRefusedOnSignInCardAndAllowedOnAgentQuestion() {
        val agentCard = page(cardJson("q1", group = "agent question")).card("q1")!!.card!!
        assertTrue(agentCard.takesOwnWords)
        assertEquals("My own words", agentCard.answer("My own words")?.note)

        val signInCard = page(
            cardJson(
                "fix:signed-out/whatsapp",
                group = "fix",
                options = """[{"id":"signin","label":"Sign in","signsIn":true}]""",
                extra = ""","needs":[{"kind":"signin","line":"Sign in to WhatsApp","site":"https://web.whatsapp.com"}]""",
            ),
        ).card("fix:signed-out/whatsapp")!!.card!!
        assertTrue(signInCard.isSignIn)
        assertFalse(signInCard.takesOwnWords)
        assertNull("own words MUST never be sent to a sign-in card", signInCard.answer("secret-password"))
    }

    @Test fun binaryAnswersShareOneRow() {
        val card = page(cardJson("b1")).card("b1")!!.card!!
        assertTrue(isYesNoRow(card.options, isMultiSelect = false))
        assertFalse(isYesNoRow(card.options, isMultiSelect = true))
        assertFalse(isYesNoRow(card.options.map { it.copy(unlocksHost = true) }, isMultiSelect = false))
    }

    @Test fun silenceOrUnconfirmedSendSaysMayHaveGoneNeverNotSent() {
        val card = page(
            cardJson(
                "d1",
                options = """[{"id":"send","label":"Send","outgoing":true}]""",
                extra = ""","draft":{"to":"Ben","channel":"whatsapp","text":"Hi"}""",
            ),
        ).card("d1")!!.card!!
        val given = AnswerRequest("d1", listOf("send"), "v1")
        val timedOut = ActionState.Failed(ActionFailure.of(CallError.TimedOut))
        val line = liveLine(timedOut, given, card, clock)
        assertNotNull(line)
        assertTrue(line!!.isProblem)
        assertTrue("expected may have gone copy, got: ${line.words}", line.words.contains("May have gone", ignoreCase = true))
        assertFalse("must never say not sent on doubt: ${line.words}", line.words.contains("Not sent", ignoreCase = true))
    }

    @Test fun ownWordsOnlyClearedWhenSubmissionAccepted() {
        val agentCard = page(cardJson("q1", group = "agent question")).card("q1")!!.card!!
        assertFalse(submitOwnWords("hello", agentCard, isRunning = true) { true })
        assertFalse(submitOwnWords("hello", agentCard, isRunning = false) { false })
        assertFalse(submitOwnWords("   ", agentCard, isRunning = false) { true })
        assertTrue(submitOwnWords("hello", agentCard, isRunning = false) { true })
        assertFalse(submitOwnWords("hello", agentCard, false, "missing") { true })
        val note = page(cardJson("call", options = """[{"id":"called","label":"Called","takes":"note"}]""")).card("call")!!.card!!
        assertTrue(submitOwnWords(" hello ", note, false, "called") {
            it.options == listOf("called") && it.note == "hello" && it.cardVersion == "v1"
        })
    }

    @Test fun completionTickAndAutoReturnNeverFireOnUncertainSend() {
        val sendCard = page(
            cardJson(
                "s1",
                options = """[{"id":"send","label":"Send","outgoing":true}]""",
                extra = ""","draft":{"to":"Ben","channel":"whatsapp","text":"Hi"}""",
            ),
        ).card("s1")!!.card!!
        val sendReq = AnswerRequest("s1", listOf("send"), "v1")
        val confirmedSend = ActionState.Succeeded(ActionProof.Answered(AnswerResult("s1", "answer", send = AnswerResult.Send(AnswerResult.SendState.SENT))))
        val uncertainSend = ActionState.Succeeded(ActionProof.Answered(AnswerResult("s1", "answer", send = AnswerResult.Send(AnswerResult.SendState.MAY_HAVE_GONE))))
        assertTrue(shouldAutoReturn(confirmedSend, sendReq, sendCard))
        assertEquals("✓ Sent", doneTickLabel(confirmedSend, sendReq, sendCard))
        assertFalse(shouldAutoReturn(uncertainSend, sendReq, sendCard))
        assertNull(doneTickLabel(uncertainSend, sendReq, sendCard))

        val normalCard = page(cardJson("a1")).card("a1")!!.card!!
        val normalReq = AnswerRequest("a1", listOf("yes"), "v1")
        val normalDone = ActionState.Succeeded(ActionProof.Answered(AnswerResult("a1", "answer")))
        assertTrue(shouldAutoReturn(normalDone, normalReq, normalCard))
        assertEquals("✓ Done", doneTickLabel(normalDone, normalReq, normalCard))
    }

    /** From his tap to its settled row the card keeps its room; whatever the card then has to say lets it go. */
    @Test fun aCardHoldsStillOnlyWhileHisAnswerRunsOrLanded() {
        val card = page(
            cardJson(
                "s1",
                options = """[{"id":"send","label":"Send","outgoing":true}]""",
                extra = ""","draft":{"to":"Ben","channel":"whatsapp","text":"Hi"}""",
            ),
        ).card("s1")!!.card!!
        val send = AnswerRequest("s1", listOf("send"), card.cardVersion)
        fun landed(state: AnswerResult.SendState) =
            ActionState.Succeeded(ActionProof.Answered(AnswerResult("s1", "answer", send = AnswerResult.Send(state))))
        assertFalse(holdsStill(null, null, card))
        assertTrue(holdsStill(ActionState.Running(), send, card))
        assertTrue(holdsStill(landed(AnswerResult.SendState.SENT), send, card))
        assertFalse(holdsStill(landed(AnswerResult.SendState.MAY_HAVE_GONE), send, card))
        assertFalse(holdsStill(ActionState.Running(), AnswerRequest.revising("s1", "Shorter", card.cardVersion), card))
        assertFalse(holdsStill(ActionState.Running(), send, card.copy(cardVersion = "v2")))
    }

    @Test fun aboutWhoShowsSkipWithQuoteAndDraftOverflowMovesNoReplyToMenu() {
        val whoCard = page(
            cardJson(
                "w1",
                group = "guessed person",
                extra = ""","said":{"by":"Ben","channel":"whatsapp","text":"See you soon"},"matter":{"id":"m1","name":"Trip"}""",
            ),
        ).card("w1")!!.card!!
        assertTrue(whoCard.isAboutWho)
        val said = whoCard.cardWords.single() as CardWord.Said
        assertEquals("See you soon", said.said.text)

        val draftOptions = """[{"id":"send","label":"Send","outgoing":true},{"id":"nr","label":"No reply needed","role":"no-reply"},{"id":"drop","label":"Drop","icon":"drop"},{"id":"disc","label":"Discard","role":"discard"}]"""
        val draftCard = page(
            cardJson(
                "dr1",
                options = draftOptions,
                extra = ""","draft":{"to":"Ben","channel":"whatsapp","text":"Hi"}""",
            ),
        ).card("dr1")!!.card!!
        val draftAnswers = DraftAnswers(draftCard.options, draftCard.askAgainAt, draftCard.isPayment)
        val buttons = draftCard.splitButtons(draftCard.options, draftAnswers)
        assertEquals(listOf("nr"), buttons.overflow.map { it.id })
        assertTrue(buttons.main.none { it.id == "nr" })
        assertTrue(buttons.main.any { it.id == "send" })
        assertTrue(buttons.main.any { it.id == "disc" })
    }

    @Test fun optionEffectComesFromWireMarksOnly() {
        val options = """[{"id":"drop","label":"Drop","icon":"drop"},{"id":"check","label":"Check","role":"run-check"}]"""
        val card = page(cardJson("e1", options = options)).card("e1")!!.card!!
        assertNull("no effect invented when wire omits marks", card.effect(card.options[0], now, clock))
        assertEquals(
            "If access is ready, Life sends you a test message and unsends it.",
            card.effect(card.options[1], now, clock),
        )
    }

    @Test fun neverOffersOptionsNotSentByLife() {
        val card = page(cardJson("n1", options = """[{"id":"only","label":"Only this"}]""")).card("n1")!!.card!!
        assertEquals(listOf("only"), card.offered(state = null, given = null, unsureSends = emptyMap(), isOutOfReach = false).map { it.id })
    }

    @Test fun pageAutoReturnSurvivesSettlementCoversOwnWordsAndNeverFiresOnReopenOrDoubt() {
        val agentCard = page(cardJson("own1", group = "agent question")).card("own1")!!.card!!
        val ownReq = agentCard.answer("My reply")!!
        val ok = ActionState.Succeeded(ActionProof.Answered(AnswerResult("own1", "answer")))
        assertEquals("✓ Done", pageAutoReturnTick(submittedLocally = true, state = ok, given = ownReq, card = agentCard))
        assertNull(pageAutoReturnTick(submittedLocally = false, state = ok, given = ownReq, card = agentCard))

        val sendCard = page(
            cardJson(
                "s2",
                options = """[{"id":"send","label":"Send","outgoing":true}]""",
                extra = ""","draft":{"to":"Ben","channel":"whatsapp","text":"Hi"}""",
            ),
        ).card("s2")!!.card!!
        val sendReq = AnswerRequest("s2", listOf("send"), "v1")
        val sent = ActionState.Succeeded(ActionProof.Answered(AnswerResult("s2", "answer", send = AnswerResult.Send(AnswerResult.SendState.SENT))))
        val settledDuringDelay = page(cardJson("s2", isOpen = false)).card("s2")!!
        assertEquals(CardLoadPhase.AlreadyHandled, cardLoadPhase(settledDuringDelay, isOutOfReach = false, isDiscarded = false, hasLoadedThread = true))
        // Page keeps `lastSubmittedCard` and latches the confirmed tick even after Answers.saw() removes state and given.
        val latched = pageAutoReturnTick(submittedLocally = true, state = sent, given = sendReq, card = sendCard)
        assertEquals("✓ Sent", latched)
        assertEquals("✓ Sent", pageAutoReturnTick(submittedLocally = true, state = null, given = null, card = sendCard, latchedTick = latched))

        val uncertain = ActionState.Succeeded(ActionProof.Answered(AnswerResult("s2", "answer", send = AnswerResult.Send(AnswerResult.SendState.MAY_HAVE_GONE))))
        assertNull(pageAutoReturnTick(submittedLocally = true, state = uncertain, given = sendReq, card = sendCard))
    }

    @Test fun cardVisualDecodesTolerantlyAndSuppressesWhenHandEdited() {
        val withVisual = page(
            cardJson(
                "v1",
                extra = ""","visual":{"html":"<p>Summary</p>","fallback":"Summary fallback","title":"Overview","refs":["life:matter:m1"]}""",
            ),
        ).card("v1")!!.card!!
        val active = withVisual.activeVisual
        assertNotNull(active)
        assertEquals("<p>Summary</p>", active!!.html)
        assertEquals("Summary fallback", active.fallback)
        assertEquals("Overview", active.title)
        assertEquals(listOf("matter:m1"), active.refs)

        val handEditedAt = page(
            cardJson(
                "v2",
                extra = ""","handEditedAt":"2026-12-24T10:00:00Z","visual":{"html":"<p>Old</p>","fallback":"Old fallback"}""",
            ),
        ).card("v2")!!.card!!
        assertNull("hand-edited card must suppress stale visual", handEditedAt.activeVisual)

        val editHandChanged = page(
            cardJson(
                "v3",
                extra = ""","changed":["edit:hand"],"visual":{"html":"<p>Old</p>","fallback":"Old fallback"}""",
            ),
        ).card("v3")!!.card!!
        assertNull("changed edit:hand must suppress stale visual", editHandChanged.activeVisual)

        // Malformed/oversized visuals decode as null without dropping the card.
        val badString = page(cardJson("v4", extra = ",\"visual\":\"not-an-object\"")).card("v4")!!.card!!
        assertNull(badString.visual)
        val missingFallback = page(cardJson("v5", extra = ""","visual":{"html":"<p>Hi</p>"}""")).card("v5")!!.card!!
        assertNull(missingFallback.visual)
        val badRefs = page(cardJson("v6", extra = ""","visual":{"html":"<p>Hi</p>","fallback":"Hi","refs":[123]}""")).card("v6")!!.card!!
        assertNull(badRefs.visual)
    }

    @Test fun proofBoundOptionsAreExcludedFromAndroidOneTapAndMultiSelectRows() {
        val sha = "c".repeat(64)
        val review = ""","reviewFiles":[{"index":0,"id":"file_$sha","name":"proof.png","mime":"image/png","size":64,"sha256":"$sha","optionId":"approve","available":true}]"""
        val single = page(
            cardJson(
                "p1",
                options = """[{"id":"approve","label":"Approve","requiresProofReview":true},{"id":"other","label":"Other","requiresProofReview":false},{"id":"drop","label":"Drop","plainNo":true,"requiresProofReview":false}]""",
                extra = ""","recommended":"approve"$review""",
            ),
        ).card("p1")!!.card!!
        assertEquals(listOf("other", "drop"), single.oneTapOptions.map { it.id })
        assertNull("must not promote another option when proof-bound primary is withheld", single.primaryOption)

        val multi = page(
            cardJson(
                "p2",
                options = """[{"id":"approve","label":"Approve","requiresProofReview":true},{"id":"other","label":"Other","requiresProofReview":false},{"id":"none","label":"None","plainNo":true,"requiresProofReview":false}]""",
                extra = ""","multiSelect":true$review""",
            ),
        ).card("p2")!!.card!!
        assertEquals(listOf("other"), multi.multiSelectRows(isOutOfReach = false).map { it.id })
        assertEquals(listOf("none"), multi.oneTapOptions.map { it.id })
    }

    @Test fun matterRowExistsForDraftSettledAndQueuedRequests() {
        val matterJson = ""","matter":{"id":"matter_aaaaaaaaaaaa","name":"Move Rowan’s piano to the new flat"}"""
        val draftItem = page(
            cardJson(
                "dr_piano",
                options = """[{"id":"send","label":"Send","outgoing":true}]""",
                extra = """$matterJson,"draft":{"to":"Avery","channel":"whatsapp","text":"Lift is free at 2 pm."}""",
            ),
        ).card("dr_piano")!!
        val settledItem = page(
            cardJson(
                "set_piano",
                isOpen = false,
                closed = matterJson,
            ),
        ).card("set_piano")!!
        val queuedItem = page(
            cardJson(
                "q_piano",
                isOpen = true,
                extra = matterJson,
            ),
        ).card("q_piano")!!

        assertEquals("Move Rowan’s piano to the new flat", draftItem.matterRef?.name)
        assertEquals("matter_aaaaaaaaaaaa", draftItem.matterRef?.id)
        assertEquals("Move Rowan’s piano to the new flat", settledItem.matterRef?.name)
        assertEquals("matter_aaaaaaaaaaaa", settledItem.matterRef?.id)
        assertEquals("Move Rowan’s piano to the new flat", queuedItem.matterRef?.name)
        assertEquals("matter_aaaaaaaaaaaa", queuedItem.matterRef?.id)
    }
}
