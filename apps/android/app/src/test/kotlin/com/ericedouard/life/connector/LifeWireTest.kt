package com.ericedouard.life.connector

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerOutcome
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.LifeActions
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.SendTap
import com.ericedouard.life.answers.canSend
import com.ericedouard.life.answers.card
import com.ericedouard.life.answers.clock24
import com.ericedouard.life.answers.failed
import com.ericedouard.life.answers.heldAnswerWords
import com.ericedouard.life.answers.succeeded
import com.ericedouard.life.answers.whyNotSend
import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.cards.cardToAnswer
import com.ericedouard.life.cards.closedLine
import com.ericedouard.life.cards.offered
import com.ericedouard.life.cards.oneTapOptions
import com.ericedouard.life.cards.primaryOption
import com.ericedouard.life.thread.AskCode
import com.ericedouard.life.thread.AskResult
import com.ericedouard.life.thread.MainSessionLine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant
import com.ericedouard.life.thread.Handed
import com.ericedouard.life.thread.parseThread

/** Life's real answers (`fixtures/wire/life/`, the iPhone's too): a drift in the wire fails here. */
class LifeWireTest {
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name").readText()

    @Test fun readsEveryThreadFixture() {
        val names = File("../../../fixtures/wire/life").list()!!.filter { it.startsWith("read_life_conversation") }
        assertTrue(names.size >= 8)
        for (name in names) {
            val page = LifeAPI.parseThread(fixture(name))
            assertTrue(name, page.entries.isNotEmpty() || page.cards.isNotEmpty())
        }
    }

    @Test fun readsAnEntry() {
        val entry = LifeAPI.parseThread(fixture("read_life_conversation.json")).entries.single()
        assertEquals(listOf(2, Instant.parse("2026-11-18T10:00:00Z"), "When is the dentist?", "An answer.", null), listOf(entry.id, entry.at, entry.words, entry.answer, entry.error))
    }

    /** Work handed over says what it is, and where it stands. */
    @Test fun readsWorkHandedOver() {
        val handed = LifeAPI.parseThread(fixture("read_life_conversation_handed.json")).entries.single().handed
        assertEquals(listOf("Researching it" to "Under way", "Reply" to "Starting soon"), handed.map { it.title to it.standing })
        val matters = listOf("waiting_on_someone" to "Waiting on someone", "closed" to "Matter closed", "stuck" to "Needs attention", "new_word" to "New word")
        for ((status, words) in matters) assertEquals(words, Handed(matterStatus = status).standing)
        assertNull(Handed(activity = "reported", matterStatus = "moving").standing)
        assertEquals("Agent run failed", Handed(activity = "failed").standing)
        assertEquals("Calling the shop", Handed(kind = "booking", running = true, doing = "Calling the shop").title)
        val now = Instant.parse("2026-12-25T15:45:00Z")
        val utc = java.time.ZoneId.of("UTC")
        val waiting = Handed(
            kind = "other", running = false, subject = "Watching for the fix to go live",
            waiting = true, waitUntil = Instant.parse("2026-12-25T16:30:00Z"),
        )
        assertEquals("Watching for the fix to go live", waiting.title)
        assertTrue(waiting.standing(now, utc)!!.startsWith("Next check "))
        assertTrue(!waiting.standing(now, utc)!!.contains("·"))
        assertEquals("Waiting", Handed(kind = "other", running = false, waiting = true).standing(now, utc))
        assertEquals("Follow-up", Handed(kind = "other", running = false).title)
        assertEquals("Starting soon", Handed(kind = "other", running = false).standing(now, utc))
    }

    @Test fun readsADraftCard() {
        val ask = LifeAPI.parseThread(fixture("read_life_conversation_draft.json")).cards.single()
        assertTrue(ask.isAnswerable)
        val card = ask.card!!
        assertEquals("Ask Kit", card.title)
        assertEquals("0000000000000001", card.cardVersion)
        val draft = card.draft!!
        assertEquals(listOf("whatsapp", "Kit Moreau", "Can you come Friday?"), listOf(draft.channel, draft.to, draft.text))
        assertTrue(draft.isShownWhole(DRAWN_DRAFT_FIELDS))
        assertEquals(listOf("send", "wait", "discard", "no-reply"), card.oneTapOptions.map { it.id })
        assertTrue(card.options.first().outgoing)
        assertEquals("send", card.recommended)
    }

    @Test fun anAskLaterOrOutdatedIsNotAnswerable() {
        for (name in listOf("read_life_conversation_later.json", "read_life_conversation_outdated.json", "read_life_conversation_answered.json")) {
            val ask = LifeAPI.parseThread(fixture(name)).cards.single()
            assertTrue(name, !ask.isAnswerable)
        }
    }

    /** Regression case `own-message-over-draft`: settled as answered by him, with his words, never out of date. */
    @Test fun aDraftHisOwnMessageReplacedSettlesAsAnswered() {
        val text = fixture("read_life_conversation_own_message.json")
        val page = LifeAPI.parseThread(text)
        val ask = page.cards.single()
        assertEquals(RequestThreadItem.State.SETTLED, ask.state)
        assertEquals("You answered Kit Moreau", closedLine(ask, null, null, clock24).words)
        assertEquals(listOf("Can’t do Friday", "Saturday?"), ask.ownMessage?.words)
        assertEquals("Answered", ask.replyLine)
        assertEquals(ask.ref, page.latestRef(ask.ref))
        val unsure = LifeAPI.parseThread(text.replace("\"isSent\": true", "\"isSent\": false")).cards.single()
        assertEquals(RequestThreadItem.State.OUTDATED, unsure.state)
        assertEquals("Your message may have gone", closedLine(unsure, null, null, clock24).words)
    }

    /** A page without its list is a failed read, never an empty thread and never a crash. */
    @Test fun aPageWithoutItsListIsNotReadable() {
        for (text in listOf("{}", """{"items":3}""", """{"items":null}""")) {
            assertTrue(text, runCatching { LifeAPI.parseThread(text) }.exceptionOrNull() is LifeError.Failed)
        }
    }

    @Test fun anItemOfAnotherKindIsLeftOut() {
        val page = LifeAPI.parseThread("""{"items":[{"kind":"someday","at":"x"}]}""")
        assertTrue(page.entries.isEmpty() && page.cards.isEmpty())
    }

    @Test fun readsEveryAnswer() {
        val names = File("../../../fixtures/wire/life").list()!!.filter { it.startsWith("answer_request_for_owner") }
        assertTrue(names.isNotEmpty())
        for (name in names) assertTrue(name, LifeAPI.json.decodeFromString<AnswerResult>(fixture(name)).ref.isNotEmpty())
        assertNull(failureOf(fixture("answer_request_for_owner_sent.json")))
        assertEquals(
            "Not sent: someone wrote in Kit Moreau since this draft was written",
            failureOf(fixture("answer_request_for_owner_not_sent.json")),
        )
    }

    /** Why Life's answer did not do what he asked, as his card says it; null when it did. */
    private fun failureOf(json: String): String? {
        val state = ActionState.Idle.applying(LifeActions.ending(LifeAPI.json.decodeFromString(json)))
        val outcome = AnswerOutcome.of(state, null, emptyList(), clock = clock24)?.takeIf { it.state != AnswerOutcome.State.SETTLED }
        return outcome?.line ?: state.heldAnswerWords("Done", clock24)?.takeIf { !it.isDone }?.words
    }
    private fun failure(rest: String) = failureOf("""{"ref":"dec_1","kind":"k",$rest}""")

    @Test fun onlyASentSendReadsAsSent() {
        // A run of bubbles stopped after the first: never read as done.
        assertTrue(failureOf(fixture("answer_request_for_owner_stopped.json"))!!.startsWith("1 of 3 sent."))
        val states = Json.parseToJsonElement(fixture("server_enums.json")).toString()
            .substringAfter("\"AnswerResult.SendState\":[").substringBefore("]").split(",").map { it.trim('"') }
        assertTrue("sent" in states)
        for (state in states + "someday") {
            assertEquals(state, state == "sent", failure(""""send":{"state":"$state"}""") == null)
        }
        // No send at all (an answer about himself) went as asked.
        assertNull(failure(""""send":null"""))
    }

    @Test fun anAnswerThatDidNotDoWhatHeAskedSaysSo() {
        fun of(name: String) = failureOf(fixture("answer_request_for_owner_$name.json"))
        assertEquals("Not in your accounts yet", of("not_found"))
        assertNull(of("done_seen"))
        assertNull(of("handed_over"))
        assertEquals("Your answer was recorded. still open", failure(""""changed":{"ended":{"error":"still open"}}"""))
        for (state in listOf("not_started", "unconfirmed")) assertTrue(state, failure(""""start":{"action":"start","state":"$state"}""") != null)
    }

    @Test fun aClosedCardSaysWhenItsSendIsNotConfirmed() {
        val refused = failed(CallError.Refused("Not done: it is no longer open."))
        val at = "2026-11-18T10:00:00.000Z"
        fun closed(answer: String, sent: String) = LifeAPI.parseThread(
            """{"items":[{"kind":"ask","ref":"dec_1","at":"$at","state":"settled","isOpen":false,"requestForOwner":{
            "options":[{"id":"send","label":"Send","outgoing":true},{"id":"wait","label":"Wait"}],"answer":$answer,"sent":$sent}}]}""",
        ).cards.single()
        fun line(ask: RequestThreadItem, state: ActionState?) =
            closedLine(ask, state, AnswerRequest("dec_1", listOf("send")), clock24).let { it.words to it.isProblem }
        val send = """{"options":["send"],"note":null}"""
        val wait = """{"options":["wait"],"note":null}"""
        val unsure = closed(send, "null")
        assertTrue(unsure.isSendUnconfirmed)
        // Not even this phone's own "sent" stands in for Life's record.
        val sentHere = succeeded(LifeAPI.json.decodeFromString(fixture("answer_request_for_owner_sent.json")))
        for (state in listOf(refused, sentHere)) assertEquals("Not confirmed as sent. Check the chat." to true, line(unsure, state))
        // It stopped partway: exactly what went, and where the rest is, until Life's record says it all went.
        val stopped = failed(CallError.Refused("Not sent")).let {
            it.copy(failure = it.failure.copy(stopped = AnswerResult.Stopped(sent = 1, of = 3, why = "Kit wrote since", remainder = "dec_2")))
        }
        assertEquals("1 of 3 sent. Kit wrote since." to true, line(unsure, stopped))
        assertEquals("Sent" to false, line(closed(send, """{"at":"$at"}"""), stopped))
        // Life saw it go: an earlier failure on this phone never covers that.
        assertEquals("Sent" to false, line(closed(send, """{"at":"$at"}"""), refused))
        // Closed elsewhere while he tapped Send here: he is told his tap did nothing.
        assertEquals(refused.failure.reason to true, line(closed(wait, "null"), refused))
        assertEquals("Settled" to false, line(closed(wait, "null"), null))
        // Never left this phone (a check he cancelled), then answered from another: what came of it, not the cancel.
        val cancelled = ActionState.Failed(ActionFailure("You cancelled.", isRetryAllowed = true, kind = CallError.UNSENT), emptyList())
        assertEquals("Settled" to false, line(closed(wait, "null"), cancelled))
        assertTrue(!closed(send, """{"at":"$at"}""").isSendUnconfirmed)
        assertTrue(!closed("""{"options":["send"],"note":"make it shorter"}""", "null").isSendUnconfirmed)
        assertTrue(!closed(wait, "null").isSendUnconfirmed)
        val unanswerableOpen = LifeAPI.parseThread(
            """{"items":[{"kind":"ask","ref":"dec_open","at":"$at","state":"needs_you","isOpen":false,"requestForOwner":{"options":[]}}]}""",
        ).cards.single()
        assertEquals("Open on your computer" to false, line(unanswerableOpen, null))
    }

    /** What a check of him is held against (`Answers.answer`'s `cardNow`), by the thread read last. */
    @Test fun theCardToAnswerIsGoneOnceItClosedElsewhereWentOrWaits() {
        val open = fixture("read_life_conversation_draft.json")
        val ref = "dec_000000000001"
        assertEquals("0000000000000001", LifeAPI.parseThread(open).cardToAnswer(ref)?.cardVersion)
        for (gone in listOf(
            open.replace("\"isOpen\": true", "\"isOpen\": false").replace("needs_you", "settled"),
            open.replace("needs_you", "settled"), open.replace("needs_you", "later"), """{"items":[]}""",
        )) assertNull(LifeAPI.parseThread(gone).cardToAnswer(ref))
        assertNull(null.cardToAnswer(ref))
    }

    @Test fun aGuessedRecipientOffersNoSend() {
        val card = card(
            """[{"id":"send","label":"Send","outgoing":true},{"id":"discard","label":"Discard"}]""",
            """"recommended":"send","draft":{"to":"Kit","text":"Hi"}""",
        ).copy(confirm = listOf(card(group = "guessed person")))
        assertEquals(listOf("discard"), card.oneTapOptions.map { it.id })
        // Its place is not taken by the next answer.
        assertNull(card.primaryOption)
        assertNull(card.copy(recommended = null).primaryOption)
    }

    @Test fun aCardThatTakesSeveralAnswersOffersOnlyItsPlainNo() {
        val card = card("""[{"id":"tue","label":"Tuesday"},{"id":"none","label":"Neither","plainNo":true}]""", """"multiSelect":true""")
        assertEquals(listOf("none"), card.oneTapOptions.map { it.id })
    }

    @Test fun anOptionThisPhoneCannotCarryOutIsNotOneTap() {
        for (mark in listOf("signsIn", "showsComputer", "adds")) {
            val card = card("""[{"id":"go","label":"Go","$mark":true,"takes":null},{"id":"no","label":"No","takes":null}]""")
            assertEquals(mark, listOf("no"), card.oneTapOptions.map { it.id })
        }
    }

    /** Where to look on his computer's screen: read as sent, absent on an option without it, and drawn only when it lies on the screen. */
    @Test fun anOptionSaysWhereOnTheComputersScreenToLook() {
        fun focus(json: String) = card("""[{"id":"see","label":"See my computer","showsComputer":true$json}]""").options.single().computerFocus
        val focus = focus(""","computerFocus":{"x":0.25,"y":0.5,"width":0.1,"height":0.2}""")!!
        assertEquals(RequestForOwner.Option.ComputerFocus(0.25, 0.5, 0.1, 0.2), focus)
        assertTrue(focus.isValid)
        assertNull(focus(""))
        assertNull(focus(""","computerFocus":null"""))
        for (off in listOf("0.95,0,0.1,1", "0,0.9,1,0.2", "0,0,0,1", "0,0,1,-1", "-0.1,0,0.5,0.5")) {
            val (x, y, width, height) = off.split(",")
            assertFalse(off, focus(""","computerFocus":{"x":$x,"y":$y,"width":$width,"height":$height}""")!!.isValid)
        }
    }

    /** Unlock on an agent card (A141) is one-tap in reach and hidden out of reach with a clear reason. */
    @Test fun anUnlockOptionIsOfferedOnlyInReach() {
        val card = card(
            """[{"id":"unlock","label":"Unlock","verifiesOwner":true,"unlocksHost":true},{"id":"decline","label":"Not now"}]""",
            """"recommended":"unlock"""",
        )
        assertEquals("unlock", card.primaryOption?.id)
        assertEquals(listOf("unlock", "decline"), card.offered(null, null, emptyMap(), isOutOfReach = false).map { it.id })
        assertEquals(listOf("decline"), card.offered(null, null, emptyMap(), isOutOfReach = true).map { it.id })
        assertEquals("Unlocking needs your computer.", card.oneTapOptions.firstNotNullOf { SendTap.outOfReachReason(it, card) })
    }

    /** "It's me" is his to give here, at the full width; out of reach it goes, and the card says why. */
    @Test fun aCheckOfHimIsOfferedOnlyInReach() {
        val card = card(
            """[{"id":"confirm","label":"It's me","verifiesOwner":true},{"id":"decline","label":"Not me"}]""", """"recommended":"confirm"""",
        )
        assertEquals("confirm", card.primaryOption?.id)
        assertEquals(listOf("confirm", "decline"), card.offered(null, null, emptyMap(), isOutOfReach = false).map { it.id })
        assertEquals(listOf("decline"), card.offered(null, null, emptyMap(), isOutOfReach = true).map { it.id })
        assertEquals("Confirming needs your computer.", card.oneTapOptions.firstNotNullOf { SendTap.outOfReachReason(it, card) })
    }

    @Test fun readsTheAskLines() {
        val lines = Json.parseToJsonElement(fixture("ask_life.json")).jsonArray.map { MainSessionLine.parse(it.toString()) }
        assertEquals(MainSessionLine.Status(isQueued = true), lines[0])
        assertEquals(MainSessionLine.Thinking(), lines[1])
        assertEquals(MainSessionLine.Step("Opening", "the matter"), lines[2])
        assertEquals(MainSessionLine.Words("Done. "), lines[3])
        assertEquals(MainSessionLine.BlockLoading("visual"), lines[4])
        assertEquals(MainSessionLine.Block, lines[6])
        assertEquals(MainSessionLine.Reaction("👀"), lines[7])
        assertEquals(MainSessionLine.Compacting(true), lines[8])
        assertEquals(MainSessionLine.FaceID("dec_000000000001", "0000000000000001"), lines[9])
        // Streaming block delta and final answer are handled outside MainSessionLine.
        for (index in listOf(5, 10)) assertNull(lines[index])
    }

    @Test fun readsTheAskEnd() {
        assertEquals(AskResult.Reply(3, "Hi"), AskResult.parse("""{"kind":"reply","entry":3,"text":"Hi","refs":[]}"""))
        assertEquals(AskResult.Working, AskResult.parse("""{"entry":3}"""))
        assertEquals(
            AskResult.Error("Run agents is off (settings: agentService)", code = AskCode.SERVICE_OFF),
            AskResult.parse("""{"kind":"error","what":"Run agents is off (settings: agentService)","code":"agent_service_off"}"""),
        )
    }

    /** The card of `read_life_conversation_draft.json` with its draft's fields replaced by `fields`. */
    private fun cardWith(fields: String): RequestForOwner {
        val base = """"channel":"whatsapp","to":"Kit Moreau","chat":"155@s.whatsapp.net""""
        return card(
            """[{"id":"send","label":"Send it","outgoing":true,"takes":null},{"id":"wait","label":"Wait","takes":null}]""",
            """"draft":{$base,$fields},"recommended":"send"""", title = "Ask Kit",
        )
    }

    @Test fun aDraftNotShownWholeOffersNoSend() {
        for (fields in listOf(
            // A mention the words do not hold, two kinds of words, copies outside a mail: something would go unseen.
            """"text":"Kit, hi","mentions":[{"name":"Kit","sender":"kit"}]""",
            """"text":"Hi","bubbles":["Hello","there"]""",
            """"text":"Hi","cc":"ana@example.com"""",
            """"text":"Yes","onMessage":"m1"""",
            // An edit without the words it replaces, and a mention with more than Life's name check covers.
            """"text":"Yes","replacesMessage":"m1"""",
            """"text":"@Kit hi","mentions":[{"name":"Kit","sender":"kit","role":"admin"}]""",
            """"text":"Hi","sendBlocked":"WhatsApp isn't on this Mac"""",
            """"text":"Hi","somethingNew":"x"""",
        )) {
            val card = cardWith(fields)
            assertTrue(fields, !card.draft!!.isShownWhole(DRAWN_DRAFT_FIELDS))
            assertEquals(fields, listOf("wait"), card.oneTapOptions.map { it.id })
        }
    }

    @Test fun draftWithFilesAllowsSendUnlessBlocked() {
        val photo = cardWith(""""text":"Here","files":[{"mime":"image/png","name":"a.png","path":"/a.png","sha256":"${"0".repeat(64)}","size":1}]""")
        assertTrue(photo.draft!!.isShownWhole(DRAWN_DRAFT_FIELDS))
        assertTrue(photo.canSend(DRAWN_DRAFT_FIELDS))
        assertNull(photo.whyNotSend(DRAWN_DRAFT_FIELDS))
        assertEquals(listOf("send", "wait"), photo.oneTapOptions.map { it.id })

        val doc = cardWith(""""files":[{"mime":"application/pdf","name":"a.pdf","path":"/a.pdf","sha256":"${"1".repeat(64)}","size":42}]""")
        assertTrue(doc.draft!!.isShownWhole(DRAWN_DRAFT_FIELDS))
        assertTrue(doc.canSend(DRAWN_DRAFT_FIELDS))
        assertEquals(listOf("send", "wait"), doc.oneTapOptions.map { it.id })

        val withUnknown = cardWith(""""files":[{"mime":"image/png","name":"a.png","size":1}],"somethingNew":"x"""")
        assertTrue(!withUnknown.canSend(DRAWN_DRAFT_FIELDS))
        assertEquals("Review and send on your computer", withUnknown.whyNotSend(DRAWN_DRAFT_FIELDS))

        val blocked = cardWith(""""files":[{"mime":"image/png","name":"a.png","size":1}],"sendBlocked":"WhatsApp isn't on this Mac"""")
        assertTrue(!blocked.canSend(DRAWN_DRAFT_FIELDS))
        assertNull(blocked.whyNotSend(DRAWN_DRAFT_FIELDS))
    }

    @Test fun severalMessagesAndAMentionShowWhole() {
        for (fields in listOf(
            """"bubbles":["@Kit hi","See you at 8"],"mentions":[{"name":"Kit","sender":"kit"}],"translations":["Salut","À 8 h"]""",
            """"text":"@Kit hi","mentions":[{"name":"Kit","sender":"kit"}]""",
        )) assertEquals(fields, listOf("send", "wait"), cardWith(fields).oneTapOptions.map { it.id })
    }

    @Test fun aSendThatIsOffSaysWhy() {
        val whole = cardWith(""""text":"Hi"""")
        fun why(card: RequestForOwner) = card.whyNotSend(DRAWN_DRAFT_FIELDS)
        assertNull(why(whole))
        // Someone wrote since: Send stays, as "Send anyway".
        assertNull(why(whole.copy(blockedBy = RequestForOwner.BlockedBy("2026-11-18T10:05:00Z", "Kit", "Make it nine?"))))
        assertEquals(
            "Life isn’t sure who this goes to. Say who on your computer, then send.",
            why(whole.copy(confirm = listOf(card(group = "guessed person")))),
        )
        assertEquals("Review and send on your computer", why(cardWith(""""text":"Hi","somethingNew":"x"""")))
        // The draft itself says Life's reason.
        assertNull(why(cardWith(""""text":"Hi","sendBlocked":"WhatsApp isn't on this Mac"""")))
    }

    @Test fun aMailDraftShowsEveryFieldThatGoes() {
        val card = cardWith(
            """"from":"me@example.com","cc":"ana@example.com","subject":"Friday","text":"Can you come?",
            "onMessage":"m1","quoted":{"sender":"Kit","subject":"Plans","text":"Are you around?"},"translation":"Peux-tu venir ?"""",
        )
        val draft = card.draft!!
        assertTrue(draft.isShownWhole(DRAWN_DRAFT_FIELDS))
        assertEquals(listOf("me@example.com", "ana@example.com", "Friday"), listOf(draft.from, draft.cc, draft.subject))
        assertEquals(Draft.Quoted("Kit", "Plans", "Are you around?"), draft.quoted)
        assertEquals(listOf("send", "wait"), card.oneTapOptions.map { it.id })
    }

    @Test fun aReactionDraftHasNoText() {
        val draft = cardWith(""""reaction":"👍","onMessage":"m1","quoted":{"sender":"Kit","text":"Done!"}""").draft!!
        assertEquals(listOf(null, "👍"), listOf(draft.text, draft.reaction))
        assertTrue(draft.isShownWhole(DRAWN_DRAFT_FIELDS))
    }

    @Test fun aReactionToAFileAloneShowsTheFileAndAnUndrawnQuoteFieldKeepsTheSendOff() {
        val photo = cardWith(
            """"reaction":"👍","onMessage":"m1","quoted":{"sender":"Kit","text":"","file":{"kind":"photo","name":"boat.jpg"}}""",
        ).draft!!
        assertEquals("boat.jpg", photo.quoted?.file?.name)
        assertTrue(photo.isShownWhole(DRAWN_DRAFT_FIELDS))
        val later = cardWith(""""reaction":"👍","onMessage":"m1","quoted":{"sender":"Kit","text":"ok","place":"x"}""").draft!!
        assertTrue(!later.isShownWhole(DRAWN_DRAFT_FIELDS))
    }
}
