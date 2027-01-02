package com.ericedouard.life.cards

import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.DraftReadyNotification
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.MemoryRecords
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.RequestThreadItem.State
import com.ericedouard.life.answers.ScriptedCall
import com.ericedouard.life.answers.card
import com.ericedouard.life.answers.clock24
import com.ericedouard.life.answers.t0
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.parseDraftReadyKept
import com.ericedouard.life.thread.ThreadPage
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** A button on a card's notification: what it answers, once, and what it says when it answers nothing. */
class CardTapsTest {
    private var pairing: String? = "mac"
    private val shade = Shade()
    private val call = ScriptedCall({ """{"ref":"dec_1","kind":"agent question"}""" })
    private val options = """[{"id":"yes","label":"Yes"},{"id":"no","label":"No"}]"""
    private val checked = """[{"id":"confirm","label":"It's me","verifiesOwner":true},{"id":"decline","label":"Not me"}]"""
    private val open = ask("dec_1", options = options)

    private var isLocked = false
    /** What happens while the phone is waited for. */
    private var onPause: () -> Unit = {}

    private fun CoroutineScope.taps(call: ScriptedCall = this@CardTapsTest.call, read: suspend () -> ThreadPage) = CardTaps(
        Answers(call, MemoryRecords(), { pairing }, this, { OwnerCheck.Outcome.NotPassed("Not asked here") }, { HostUnlock.Outcome.Cancelled }, now = { t0 }, pause = {}),
        { pairing }, read, shade, { clock24 }, { isLocked }, { onPause() },
    )

    /** A drafted message, its card at `version`. */
    private fun drafted(version: String = "v1") = RequestThreadItem(
        "dec_1", state = State.NEEDS_YOU,
        card = card(
            """[{"id":"send","label":"Send","outgoing":true},{"id":"wait","label":"Wait"}]""", version = version,
            more = """"recommended":"send","draft":{"to":"Kit","channel":"whatsapp","text":"See you at eight"}""",
        ),
    )

    private fun tap(action: String, version: String = "v1") = CardTap("mac", "dec_1", version, action)
    private fun said(now: RequestThreadItem, tap: CardTap, typed: String? = null): String {
        runBlocking { taps { page(now) }.answer(tap, typed) }
        return shade.said.last().run { "$word $line" }
    }

    @Test fun `an answer goes once, for the version shown, and says how it went in its place`() {
        assertEquals("Done Done", said(open, tap("option:yes")))
        assertEquals(listOf(AnswerRequest("dec_1", listOf("yes"), "v1")), call.requests)
        assertEquals("Answering…", shade.said.first().word)
    }

    @Test fun `his own words go to the asker`() {
        said(open, tap("reply"), typed = " Friday ")
        assertEquals("Friday", call.requests.single().note)
    }

    @Test fun `Send sends the draft shown, once`() {
        val call = ScriptedCall({ """{"ref":"dec_1","kind":"agent question","send":{"state":"sent"}}""" })
        runBlocking { taps(call) { page(drafted()) }.answer(tap("send")) }
        assertEquals("Sent to Kit.", shade.said.last().line)
        assertEquals(listOf(AnswerRequest("dec_1", listOf("send"), "v1")), call.requests)
        assertEquals("Sending…", shade.said.first().word)
    }

    @Test fun `a draft that changed since is not sent`() {
        assertEquals("Not sent. It changed. Open Life to answer it.", said(drafted("v2"), tap("send")))
        assertTrue(call.requests.isEmpty())
    }

    @Test fun `a send whose answer was lost may have gone, and a second tap sends nothing`() {
        val call = ScriptedCall({ throw CallError.TimedOut })
        runBlocking {
            val taps = taps(call) { page(drafted()) }
            repeat(2) { taps.answer(tap("send")) }
        }
        assertEquals(1, call.requests.size)
        assertTrue(shade.said.none { it.word == DraftDelivery.Sent.word || it.word == "Not sent." })
    }

    @Test fun `on a locked phone only Later goes, whoever pressed the button`() {
        isLocked = true
        assertEquals("Not sent. Unlock your phone, then open Life to answer it.", said(drafted(), tap("send")))
        assertEquals("Not done Unlock your phone, then open Life to answer it.\nYou wrote: “Friday”", said(open, tap("reply"), "Friday"))
        assertTrue(call.requests.isEmpty())
        said(open, tap("later"))
        assertEquals(listOf(AnswerRequest.later("dec_1")), call.requests)
    }

    @Test fun `a tap on the lock screen goes once his PIN opens the phone, once, and nothing is read before`() {
        isLocked = true
        var waits = 0
        onPause = { if (++waits == 5) isLocked = false }
        runBlocking { taps { assertEquals(false, isLocked); page(open) }.answer(tap("option:yes")) }
        assertEquals("Done", shade.said.last().word)
        assertEquals(listOf(AnswerRequest("dec_1", listOf("yes"), "v1")), call.requests)
    }

    @Test fun `his words stand in the shade while they are on their way`() {
        said(open, tap("reply"), "Friday")
        assertTrue("You wrote: “Friday”" in shade.said.first().line)
    }

    @Test fun `Later goes whatever the card says now`() {
        said(ask("dec_1", "v2"), tap("later"))
        assertEquals(listOf(AnswerRequest.later("dec_1")), call.requests)
    }

    @Test fun `nothing goes for a card that changed, closed, left or needs the app, and his words are kept`() {
        assertEquals("Not done It changed. Open Life to answer it.\nYou wrote: “Friday”", said(ask("dec_1", "v2", options = options), tap("reply"), "Friday"))
        assertTrue("no longer waits" in said(ask("dec_1", options = options, state = State.SETTLED), tap("option:yes")))
        assertTrue("no longer waits" in said(ask("dec_2"), tap("option:yes")))
        assertEquals("Not sent. Open Life to answer it.", said(open, tap("send")))
        for (action in listOf("option:confirm", "option:decline", "reply")) {
            assertEquals(action, "Not done Open Life to answer it.", said(ask("dec_1", options = checked), tap(action)))
        }
        assertTrue(call.requests.isEmpty())
    }

    @Test fun `a computer out of reach gets nothing, and he is told`() {
        runBlocking { taps { throw LifeError.Unreachable }.answer(tap("option:yes")) }
        assertEquals("Not done", shade.said.last().word)
        assertTrue(call.requests.isEmpty())
    }

    @Test fun `another pairing's notification does nothing, nor one whose pairing ends meanwhile`() {
        runBlocking { taps { page(open) }.answer(tap("option:yes").copy(pairingId = "old")) }
        assertTrue(shade.said.isEmpty())
        runBlocking { taps { pairing = "new"; page(open) }.answer(tap("option:yes")) }
        assertEquals(1, shade.said.size)
        assertTrue(call.requests.isEmpty())
    }

    @Test fun `a second tap while the first is on its way does nothing`() = runBlocking {
        val read = CompletableDeferred<ThreadPage>()
        val taps = taps { read.await() }
        val first = launch(start = CoroutineStart.UNDISPATCHED) { taps.answer(tap("option:yes")) }
        taps.answer(tap("option:yes"))
        read.complete(page(open))
        first.join()
        assertEquals(1, call.requests.size)
    }

    @Test fun `a proof-bound notification tap fails closed and opens Life`() {
        val sha = "d".repeat(64)
        val proofCard = RequestThreadItem(
            "dec_1",
            state = State.NEEDS_YOU,
            card = card(
                """[{"id":"approve","label":"Approve","requiresProofReview":true},{"id":"decline","label":"Decline","icon":"drop","plainNo":true,"requiresProofReview":false}]""",
                version = "v1",
                more = """"reviewFiles":[{"index":0,"id":"file_$sha","name":"proof.png","mime":"image/png","size":64,"sha256":"$sha","available":true}]""",
            ),
        )
        assertEquals("Not done Open Life to answer it.", said(proofCard, tap("option:approve")))
        assertTrue(call.requests.isEmpty())
        assertEquals("Done Done", said(proofCard, tap("option:decline")))
        assertEquals(1, call.requests.size)
    }

    @Test fun `a RemoteInput reply keeps the same idempotency key across a retry`() {
        val flaky = ScriptedCall({ throw CallError.Unreachable }, { """{"ref":"dec_1","kind":"agent question"}""" })
        runBlocking {
            val taps = taps(flaky) { page(open) }
            taps.answer(tap("reply"), typed = "See you Friday")
        }
        assertEquals(2, flaky.keys.size)
        assertEquals(1, flaky.keys.distinct().size)
    }

    @Test fun `a FIX action on a notification never calls Life`() {
        val fix = RequestThreadItem(
            "dec_fix",
            state = State.NEEDS_YOU,
            card = card(
                """[{"id":"fix","label":"Fix"}]""",
                more = """"isWaitingOnOwner":true""",
                group = "fix",
                ref = "dec_fix",
                version = "v1",
            ),
        )
        assertEquals("Not done Open Life to answer it.", said(fix, CardTap("mac", "dec_fix", "v1", "fix")))
        assertTrue(call.requests.isEmpty())
    }

    @Test fun `draft-ready notification Send refuses when kept digest no longer matches or is not sendable`() {
        val item = drafted()
        shade.keptDrafts["dec_1"] = DraftReadyNotification.Kept(
            digest = DraftReadyNotification.digest(listOf("Different words")),
            isSendable = true,
        )
        assertEquals("Not sent. ${DraftReadyNotification.CHANGED}", said(item, tap("send")))
        assertTrue(call.requests.isEmpty())

        shade.keptDrafts["dec_1"] = DraftReadyNotification.Kept(
            digest = DraftReadyNotification.digest(listOf("See you at eight")),
            isSendable = false,
        )
        assertEquals("Not sent. ${DraftReadyNotification.CHANGED}", said(item, tap("send")))
        assertTrue(call.requests.isEmpty())

        shade.keptDrafts["dec_1"] = DraftReadyNotification.Kept(
            digest = DraftReadyNotification.digest(listOf("See you at eight")),
            isSendable = true,
        )
        val sendCall = ScriptedCall({ """{"ref":"dec_1","kind":"agent question","send":{"state":"sent"}}""" })
        runBlocking { taps(sendCall) { page(item) }.answer(tap("send")) }
        assertEquals("Sent to Kit.", shade.said.last().line)
        assertEquals(1, sendCall.requests.size)
        assertEquals(
            DraftReadyNotification.Kept("abc123", true),
            parseDraftReadyKept("""{"digest":"abc123","isSendable":true}"""),
        )
    }
}
