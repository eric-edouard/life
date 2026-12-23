package com.ericedouard.life.connector

import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.cards.closedWords
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Life's real answers (`fixtures/wire/life/`, the iPhone's too): a drift in the wire fails here. */
class LifeWireTest {
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name").readText()

    @Test fun readsEveryThreadFixture() {
        val names = File("../../../fixtures/wire/life").list()!!.filter { it.startsWith("read_life_conversation") }
        assertTrue(names.size >= 8)
        for (name in names) {
            val page = LifeAPI.parseThread(fixture(name))
            assertTrue(name, page.items.isNotEmpty())
            assertTrue(name, page.opening!!.greeting.isNotEmpty())
        }
    }

    @Test fun readsAnEntry() {
        val entry = LifeAPI.parseThread(fixture("read_life_conversation.json")).items.single() as ThreadItem.Entry
        assertEquals(ThreadItem.Entry(2, "2026-11-18T10:00:00.000Z", "When is the dentist?", "An answer.", null), entry)
    }

    @Test fun readsADraftCard() {
        val ask = LifeAPI.parseThread(fixture("read_life_conversation_draft.json")).items.single() as ThreadItem.OwnerRequest
        assertTrue(ask.isAnswerable)
        val card = ask.card!!
        assertEquals("Ask Kit", card.title)
        assertEquals("0000000000000001", card.cardVersion)
        val draft = card.draft!!
        assertEquals(listOf("whatsapp", "Kit Moreau", "Can you come Friday?"), listOf(draft.channel, draft.to, draft.text))
        assertTrue(draft.isShownWhole)
        assertEquals(listOf("send", "wait", "discard", "no-reply"), card.oneTapOptions.map { it.id })
        assertTrue(card.options.first().outgoing)
        assertEquals("send", card.recommended)
    }

    @Test fun anAskLaterOrOutdatedIsNotAnswerable() {
        for (name in listOf("read_life_conversation_later.json", "read_life_conversation_outdated.json", "read_life_conversation_answered.json")) {
            val ask = LifeAPI.parseThread(fixture(name)).items.single() as ThreadItem.OwnerRequest
            assertTrue(name, !ask.isAnswerable)
        }
    }

    @Test fun anItemOfAnotherKindIsLeftOut() {
        val page = LifeAPI.parseThread("""{"items":[{"kind":"someday","at":"x"}],"opening":null}""")
        assertTrue(page.items.isEmpty())
    }

    @Test fun readsEveryAnswer() {
        val names = File("../../../fixtures/wire/life").list()!!.filter { it.startsWith("answer_request_for_owner") }
        assertTrue(names.isNotEmpty())
        for (name in names) assertTrue(name, LifeAPI.json.decodeFromString<AnswerResult>(fixture(name)).ref.isNotEmpty())
        assertNull(LifeAPI.json.decodeFromString<AnswerResult>(fixture("answer_request_for_owner_sent.json")).failure)
        assertEquals(
            "Not sent: someone wrote in Kit Moreau since this card was asked",
            LifeAPI.json.decodeFromString<AnswerResult>(fixture("answer_request_for_owner_not_sent.json")).failure,
        )
    }

    private fun failure(rest: String) = LifeAPI.json.decodeFromString<AnswerResult>("""{"ref":"dec_1",$rest}""").failure

    @Test fun onlyASentSendReadsAsSent() {
        // A run of bubbles stopped after the first: never read as done.
        assertTrue(LifeAPI.json.decodeFromString<AnswerResult>(fixture("answer_request_for_owner_stopped.json")).failure!!.startsWith("may have gone: 1 of its 3"))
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
        fun of(name: String) = LifeAPI.json.decodeFromString<AnswerResult>(fixture("answer_request_for_owner_$name.json")).failure
        assertEquals("Not in your accounts yet", of("not_found"))
        assertNull(of("done_seen"))
        assertNull(of("new_matter_started"))
        assertEquals("still open", failure(""""changed":{"ended":{"error":"still open"}}"""))
        for (state in listOf("not_started", "unconfirmed")) assertTrue(state, failure(""""start":{"state":"$state"}""") != null)
    }

    @Test fun aClosedCardSaysWhenItsSendIsNotConfirmed() {
        val refused = ThreadModel.Answering.Failed("Not done: it is no longer open.")
        fun closed(answer: String, sent: String) = LifeAPI.parseThread(
            """{"items":[{"kind":"ask","ref":"dec_1","at":"x","state":"settled","isOpen":false,"requestForOwner":{
            "options":[{"id":"send","label":"Send","outgoing":true},{"id":"wait","label":"Wait"}],"answer":$answer,"sent":$sent}}]}""",
        ).items.single() as ThreadItem.OwnerRequest
        val unsure = closed("""{"options":["send"],"note":null}""", "null")
        assertTrue(unsure.isSendUnconfirmed)
        assertEquals("Not confirmed as sent. Check the chat." to true, closedWords(unsure, refused))
        // Life saw it go: an earlier failure on this phone never covers that.
        assertEquals("Sent" to false, closedWords(closed("""{"options":["send"],"note":null}""", """{"at":"x"}"""), refused))
        // Closed elsewhere while he tapped Send here: he is told his tap did nothing.
        assertEquals(refused.reason to true, closedWords(closed("""{"options":["wait"],"note":null}""", "null"), refused))
        assertEquals("Settled" to false, closedWords(closed("""{"options":["wait"],"note":null}""", "null"), null))
        assertTrue(!closed("""{"options":["send"],"note":null}""", """{"at":"x"}""").isSendUnconfirmed)
        assertTrue(!closed("""{"options":["send"],"note":"make it shorter"}""", "null").isSendUnconfirmed)
        assertTrue(!closed("""{"options":["wait"],"note":null}""", "null").isSendUnconfirmed)
    }

    @Test fun aGuessedRecipientOffersNoSend() {
        val card = LifeAPI.json.decodeFromString<RequestForOwner>(
            """{"options":[{"id":"send","label":"Send","outgoing":true},{"id":"discard","label":"Discard"}],
            "recommended":"send","confirm":[{"ref":"person:inf_kit"}],"draft":{"to":"Kit","text":"Hi"}}""",
        )
        assertEquals(listOf("discard"), card.oneTapOptions.map { it.id })
        // Its place is not taken by the next answer.
        assertNull(card.primaryOption)
        assertNull(card.copy(recommended = null).primaryOption)
    }

    @Test fun aCardThatTakesSeveralAnswersOffersOnlyItsPlainNo() {
        val card = LifeAPI.json.decodeFromString<RequestForOwner>(
            """{"multiSelect":true,"options":[{"id":"tue","label":"Tuesday"},{"id":"none","label":"Neither","plainNo":true}]}""",
        )
        assertEquals(listOf("none"), card.oneTapOptions.map { it.id })
    }

    @Test fun anOptionThisPhoneCannotCarryOutIsNotOneTap() {
        for (mark in listOf("signsIn", "verifiesOwner", "unlocksHost", "showsComputer", "adds")) {
            val card = LifeAPI.json.decodeFromString<RequestForOwner>(
                """{"options":[{"id":"go","label":"Go","$mark":true,"takes":null},{"id":"no","label":"No","takes":null}]}""",
            )
            assertEquals(mark, listOf("no"), card.oneTapOptions.map { it.id })
        }
    }

    @Test fun readsTheAskLines() {
        val lines = Json.parseToJsonElement(fixture("ask_life.json")).jsonArray.map { MainSessionLine.parse(it.toString()) }
        assertEquals(MainSessionLine.Status("queued"), lines[0])
        assertEquals(MainSessionLine.Thinking, lines[1])
        assertEquals(MainSessionLine.Step("Opening", "the matter"), lines[2])
        assertEquals(MainSessionLine.Words("Done. "), lines[3])
        // A block or a reaction: not drawn here yet, and no error.
        assertNull(lines[4])
    }

    @Test fun readsTheAskEnd() {
        assertEquals(AskResult.Reply(3, "Hi"), AskResult.parse("""{"kind":"reply","entry":3,"text":"Hi","refs":[]}"""))
        assertEquals(AskResult.Working, AskResult.parse("""{"entry":3}"""))
        assertEquals(
            AskResult.Error("Run agents is off (settings: agentService)"),
            AskResult.parse("""{"kind":"error","what":"Run agents is off (settings: agentService)","code":"agent_service_off"}"""),
        )
    }

    /** The card of `read_life_conversation_draft.json` with its draft's fields replaced by `fields`. */
    private fun cardWith(fields: String): RequestForOwner {
        val base = """"channel":"whatsapp","to":"Kit Moreau","chat":"155@s.whatsapp.net""""
        return LifeAPI.json.decodeFromString(
            """{"title":"Ask Kit","draft":{$base,$fields},"recommended":"send",
            "options":[{"id":"send","label":"Send it","outgoing":true,"takes":null},{"id":"wait","label":"Wait","takes":null}]}""",
        )
    }

    @Test fun aDraftNotShownWholeOffersNoSend() {
        for (fields in listOf(
            """"text":"Here","files":[{"mime":"image/png","name":"a.png","path":"/a.png","sha256":"${"0".repeat(64)}","size":1}]""",
            """"text":"@Kit hi","mentions":[{"name":"Kit","sender":"kit"}]""",
            """"text":"Yes","onMessage":"m1"""",
            """"text":"Hi","sendBlocked":"WhatsApp isn't on this Mac"""",
            """"text":"Hi","somethingNew":"x"""",
        )) {
            val card = cardWith(fields)
            assertTrue(fields, !card.draft!!.isShownWhole)
            assertEquals(fields, listOf("wait"), card.oneTapOptions.map { it.id })
        }
    }

    @Test fun aMailDraftShowsEveryFieldThatGoes() {
        val card = cardWith(
            """"from":"me@example.com","cc":"ana@example.com","subject":"Friday","text":"Can you come?",
            "onMessage":"m1","quoted":{"sender":"Kit","subject":"Plans","text":"Are you around?"},"translation":"Peux-tu venir ?"""",
        )
        val draft = card.draft!!
        assertTrue(draft.isShownWhole)
        assertEquals(listOf("me@example.com", "ana@example.com", "Friday"), listOf(draft.from, draft.cc, draft.subject))
        assertEquals(Draft.Quoted("Kit", "Plans", "Are you around?"), draft.quoted)
        assertEquals(listOf("send", "wait"), card.oneTapOptions.map { it.id })
    }

    @Test fun aReactionDraftHasNoText() {
        val draft = cardWith(""""reaction":"👍","onMessage":"m1","quoted":{"sender":"Kit","text":"Done!"}""").draft!!
        assertEquals(listOf(null, "👍"), listOf(draft.text, draft.reaction))
        assertTrue(draft.isShownWhole)
    }

    @Test fun aReactionToAFileAloneShowsTheFileAndAnUndrawnQuoteFieldKeepsTheSendOff() {
        val photo = cardWith(
            """"reaction":"👍","onMessage":"m1","quoted":{"sender":"Kit","text":"","file":{"kind":"photo","name":"boat.jpg"}}""",
        ).draft!!
        assertEquals("boat.jpg", photo.quoted?.words)
        assertTrue(photo.isShownWhole)
        val later = cardWith(""""reaction":"👍","onMessage":"m1","quoted":{"sender":"Kit","text":"ok","place":"x"}""").draft!!
        assertTrue(!later.isShownWhole)
    }
}
