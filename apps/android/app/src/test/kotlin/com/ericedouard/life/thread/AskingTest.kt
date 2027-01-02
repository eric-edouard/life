package com.ericedouard.life.thread

import com.ericedouard.life.connector.AskedFrom

import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.thread.ThreadEntry.Phase
import com.ericedouard.life.thread.ThreadKit.Companion.asked
import com.ericedouard.life.thread.ThreadKit.Companion.at
import com.ericedouard.life.thread.ThreadKit.Companion.entry
import com.ericedouard.life.thread.ThreadKit.Companion.hold
import com.ericedouard.life.thread.ThreadKit.Companion.pageOf
import com.ericedouard.life.thread.ThreadKit.Companion.until
import java.util.concurrent.CountDownLatch
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** His asks from the tap to their end (`ThreadAdoptTests`, `LifeThreadTests`): asked once, whatever the connection does. */
class AskingTest {
    private val kit = ThreadKit()

    @After fun stop() = kit.close()

    private val ThreadModel.phases get() = entries.map { it.phase }
    private val keys get() = kit.asks.map { it.key }
    private fun then(vararg asks: ThreadKit.Ask.() -> Unit) { kit.script.clear(); kit.script.addAll(asks) }
    /** The rows as drawn, each with its own words of Life's. */
    private val ThreadModel.drawn get() = timeline.lines.filterIsInstance<ThreadTimeline.Line.Turn>().map { it.entry.answer }

    @Test fun aStopSavedBeforeTheUpdateNeverResendsItsAsk() = kit.run {
        kit.records.write("asks", """
            {"pairingId":"${kit.api().pairingId}","asks":[{"id":"old","at":"2026-12-24T10:00:00Z",
            "phase":"Sending","words":"Order the cake","key":"old-ask","mayHaveGone":true,"isStopping":true}]}
        """.trimIndent())
        val restarted = kit.model(this)
        restarted.refresh()
        assertEquals(listOf(Phase.Stopped), restarted.phases)
        assertTrue(keys.isEmpty())
    }

    @Test fun anAskIsOnDiskBeforeItLeavesAndKeepsItsKeyThroughADrop() = kit.run { thread ->
        var onDisk = false
        then({ onDisk = "Hello" in kit.records.held["asks"].orEmpty(); drop() }, { line("""{"kind":"status","state":"received"}"""); reply(4, "Done.") })
        thread.ask(" Hello ")
        assertEquals(listOf(Phase.Sending), thread.phases)
        until("its answer") { thread.phases == listOf(Phase.Answered) }
        assertTrue(onDisk)
        assertEquals("Done.", thread.entries.single().answer)
        assertEquals(1, keys.toSet().size)
        assertEquals(2, keys.size)
        assertEquals(listOf(1, 0, 1, 1, 0), listOf(thread.asksTaken, thread.asksHeld, thread.answersBegun, thread.answersLanded, thread.asksFailed))
    }

    /** The server takes a file's id, name and type and nothing more; with files, he may say nothing. */
    @Test fun filesGoWithHisWordsOrAlone() = kit.run { thread ->
        val file = ThreadFile("file_" + "a".repeat(64), "Boiler.jpg", "image/jpeg", size = 12)
        then({ reply(4, "A boiler.") })
        assertNull(thread.ask(" "))
        thread.ask("", files = listOf(file))
        until("its answer") { thread.phases == listOf(Phase.Answered) }
        thread.ask("And this one?", files = listOf(file, file.copy(name = "Pipe.jpg")))
        until("its answer") { thread.phases.last() == Phase.Answered && kit.asks.size == 2 }
        val (alone, both) = kit.asks.map { it.arguments }
        assertFalse("words" in alone)
        assertEquals("""[{"id":"${file.id}","name":"Boiler.jpg","type":"image/jpeg"}]""", alone["files"].toString())
        assertEquals("And this one?", both["words"]!!.jsonPrimitive.content)
        assertEquals(2, both["files"]!!.jsonArray.size)
        assertTrue((thread.timeline.lines.first() as ThreadTimeline.Line.Turn).hasQuestion)
    }

    /** Failed in Life's record, his files are asked again with it. */
    @Test fun aRecordedAskOfFilesAloneIsAskedAgainWithThem() = kit.run { thread ->
        val id = "file_" + "b".repeat(64)
        kit.page = { pageOf(entry(4, more = """"words":"","files":[{"id":"$id","name":"Lease.pdf","type":"application/pdf","size":null}],"error":"It broke."""")) }
        then({ reply(5, "Done.") })
        thread.refresh()
        assertTrue(thread.entries.single().canAskAgain)
        thread.askAgain(thread.entries.single().id)
        until("it went") { kit.asks.size == 1 }
        assertEquals(id, kit.asks.single().arguments["files"]!!.jsonArray.single().jsonObject["id"]!!.jsonPrimitive.content)
    }

    /** Silence and a break both leave an ask Life may have: joined again under its key, each pause twice the last. */
    @Test fun silenceIsJoinedAgainWithLongerPauses() = kit.run(idleMillis = 200) { thread ->
        then({ Thread.sleep(600) }, { drop() }, { drop() }, { reply(4, "Done.") })
        thread.ask("Hello")
        until("its answer") { thread.phases == listOf(Phase.Answered) }
        assertEquals(listOf(1_000L, 2_000L, 4_000L), kit.pauses.toList())
        assertEquals(1, keys.toSet().size)
    }

    /** Life's record of the thread does not say which matter an ask was on: the phone does, after a restart too. */
    @Test fun whatHeToldAMatterStaysItsOwnOnceLifesRecordHoldsIt() = kit.run { thread ->
        then({ reply(4, "On Friday.") })
        thread.ask("When is it ready?", matter = "matter_aaaaaaaaaaaa")
        until("its answer") { thread.phases == listOf(Phase.Answered) }
        kit.page = { pageOf(asked(4, "When is it ready?", "On Friday.", """"askKey":"${keys.first()}""""), asked(5, "Hello", "Hi.")) }
        thread.refresh()
        assertEquals("both from the record", listOf("", ""), thread.entries.map { it.key })
        assertEquals(listOf("matter_aaaaaaaaaaaa", null), thread.entries.map { it.matter })
        val restarted = kit.model(this)
        restarted.refresh()
        assertEquals(listOf("matter_aaaaaaaaaaaa", null), restarted.entries.map { it.matter })
    }

    /** The record may hold the answer before the stream is joined again: settled by its key, asked no second time. */
    @Test fun aDroppedAskIsSettledByLifesRecord() = kit.run { thread ->
        then({ drop() })
        val row = thread.ask("Hello")
        kit.page = { pageOf(asked(4, "Hello", "Done.", """"askKey":"${keys.first()}"""")) }
        until("its answer") { thread.entries.single().answer == "Done." }
        assertEquals(row, thread.entries.single().id)
        assertEquals(1, keys.size)
        assertEquals(listOf(1, 1), listOf(thread.answersBegun, thread.answersLanded))
        // Nothing of it is left to send, now or after a restart.
        assertFalse("Hello" in kit.records.held.getValue("asks"))
    }

    /** Its sign-in failed on Life's side: the ask itself never left, so trying again is a new one. */
    @Test fun anAskWhoseSignInFailedNeverLeft() = kit.run { thread ->
        kit.life.accessToken = "access-2"
        kit.life.token = { exchange, _ -> exchange.answer(500) }
        thread.ask("Hello")
        until("it failed") { thread.phases == listOf(Phase.Failed) }
        assertFalse(thread.entries.single().mayHaveGone)
        assertEquals("Life could not sign this phone in just now.", thread.entries.single().why)
        assertTrue(keys.isEmpty())
    }

    @Test fun joiningAgainKeepsTheWordsDrawnAndSkipsTheirReplay() = kit.run { thread ->
        val prefix = listOf(
            """{"kind":"status","state":"received"}""", """{"kind":"words","text":"Tuesday."}""",
            """{"kind":"step","verb":"Reading","what":"your messages"}""", """{"kind":"words","text":"On Thurs"}""",
        )
        val again = CompletableDeferred<Unit>()
        val finish = CountDownLatch(1)
        kit.pausing = { again.await() }
        then({ prefix.forEach(::line); drop() }, { prefix.forEach(::line); line("""{"kind":"words","text":"day."}"""); finish.hold(); reply(4, "Thursday.") })
        val row = thread.ask("When?")!!
        until("the drop") { thread.live[row]?.stage == LiveAnswer.Stage.Reconnecting }
        val live = thread.live.getValue(row)
        assertEquals(listOf("Tuesday.", "On Thurs"), live.runs.toList())
        assertEquals(listOf(Phase.Sending), thread.phases)
        again.complete(Unit)
        until("the rest") { live.runs.toList() == listOf("Tuesday.", "On Thursday.") }
        assertSame(live, thread.live[row])
        assertEquals(LiveAnswer.Stage.Thinking to null, live.stage to live.step)
        finish.countDown()
        until("its end") { thread.live.isEmpty() }
        assertEquals(1, thread.answersBegun)
    }

    /** Written out of reach, kept through a restart, sent in the order he wrote them, each once. */
    @Test fun whatHeWroteOutOfReachGoesInOrderOnceLifeIsBack() {
        kit.isAway = true
        kit.run { thread ->
            thread.ask("First")
            kit.clock = at(1)
            thread.ask("Second")
            until("both wait") { thread.phases == listOf(Phase.Waiting, Phase.Waiting) }
        }
        assertTrue(kit.asks.isEmpty())
        kit.isAway = false
        kit.clock = at(60)
        kit.run { thread ->
            then({ reply(1, "One.") }, { reply(2, "Two.") })
            thread.refresh()
            until("both answered") { thread.phases == listOf(Phase.Answered, Phase.Answered) }
            thread.refresh()
        }
        assertEquals(listOf("First", "Second"), kit.asks.map { it.words })
        // Life hears when he wrote them, not when they went.
        assertEquals(listOf(at(0), at(1)).map { it.toString() }, kit.asks.map { it.arguments["wroteAt"]!!.jsonPrimitive.content })
    }

    /** `ReplyActivity`'s words reach `ask` with what the notification said (`App.replied`): his own, under a written key, and
     * no reply to the answer the field was replying to. */
    @Test fun aReplyTypedInANotificationIsHisWordAndGoesOnceAfterARestart() {
        kit.isAway = true
        kit.run { thread ->
            // The first look at the pairing drops a reply in the field: taken before there is one.
            thread.refresh()
            thread.replyingTo = ThreadEntry("a", at(0), Phase.Answered, words = "Call them?", entry = 3, answer = "Shall I?")
            thread.ask("Yes, call them", AskedFrom(tab = "thread", title = "Reminder: the vet"))
            until("it waits") { thread.phases == listOf(Phase.Waiting) }
        }
        assertTrue(kit.asks.isEmpty())
        kit.isAway = false
        kit.run { thread ->
            then({ reply(4, "Noted.") })
            thread.refresh()
            until("its answer") { thread.phases == listOf(Phase.Answered) }
            thread.refresh()
        }
        val sent = kit.asks.single()
        assertEquals("Yes, call them", sent.words)
        assertFalse(AskKey.isTapped(sent.key))
        assertEquals("Reminder: the vet", sent.arguments.getValue("screen").jsonObject.getValue("title").jsonPrimitive.content)
    }

    /** An ask waiting behind a long one reaches Life once the long one is Life's, not once it is answered. */
    @Test fun aWaitingAskDoesNotWaitForTheAnswerBeforeIt() = kit.run { thread ->
        kit.isAway = true
        thread.ask("Long")
        kit.clock = at(1)
        thread.ask("Short")
        until("both wait") { thread.phases == listOf(Phase.Waiting, Phase.Waiting) }
        val finish = CountDownLatch(1)
        then({ line("""{"kind":"status","state":"received"}"""); finish.hold(); reply(1, "One.") }, { reply(2, "Two.") })
        kit.isAway = false
        thread.refresh()
        until("the short one's answer") { thread.phases == listOf(Phase.Sending, Phase.Answered) }
        finish.countDown()
        until("the long one's") { thread.phases == listOf(Phase.Answered, Phase.Answered) }
    }

    @Test fun anAskThatWaitsCanBeLetGo() = kit.run { thread ->
        kit.isAway = true
        val row = thread.ask("Never mind")!!
        until("it waits") { thread.phases == listOf(Phase.Waiting) }
        thread.drop(row)
        assertTrue(thread.entries.isEmpty())
        kit.isAway = false
        thread.refresh()
        delay(50)
        assertTrue(thread.entries.isEmpty())
        assertTrue(kit.asks.isEmpty())
    }

    @Test fun stoppedWhileJoiningAgainItNeverGoesAgain() = kit.run { thread ->
        val gate = CompletableDeferred<Unit>()
        kit.pausing = { gate.await() }
        then({ drop() })
        val row = thread.ask("Hello")!!
        until("the drop") { thread.live[row]?.stage == LiveAnswer.Stage.Reconnecting }
        thread.stop()
        gate.complete(Unit)
        thread.refresh()
        until("Stop on the wire") { kit.calls.any { it.arguments["stop"]?.jsonPrimitive?.content == "true" } }
        until("Life confirmed it") { thread.phases == listOf(Phase.Stopped) }
        assertEquals(1, kit.asks.size)
        assertEquals(keys.single(), kit.calls.last { it.words == null }.key)
        assertEquals(0, thread.asksFailed)
    }

    /** Behind another app nothing is tried again; the read of his coming back sends it. */
    @Test fun nothingIsTriedAgainBehindAnotherApp() = kit.run { thread ->
        then({ drop() }, { reply(1, "Done.") })
        thread.isInFront = false
        thread.ask("Hello")
        until("its pause") { kit.pauses.isNotEmpty() }
        delay(50)
        assertEquals(1, kit.asks.size)
        thread.isInFront = true
        thread.refresh()
        until("its answer") { thread.phases == listOf(Phase.Answered) }
        assertEquals(1, keys.toSet().size)
    }

    /** Regression case `messages-keep-their-order`. */
    @Test fun whatLifeSaidStaysAboveTheMessageSentAfterIt() = kit.run { thread ->
        val (accept, finish) = CountDownLatch(1) to CountDownLatch(1)
        then(
            { line("""{"kind":"thinking","entry":4}"""); line("""{"kind":"words","text":"Two are open."}"""); line("""{"kind":"step","verb":"Checking","what":"open matters"}"""); finish.hold(); reply(4, "Two are open.") },
            { line("""{"kind":"status","state":"queued"}"""); accept.hold(); line("""{"kind":"thinking","entry":5}"""); finish.hold(); reply(5, "Done.") },
        )
        val root = thread.ask("Review the list")!!
        until("its step") { thread.live[root]?.step != null }
        kit.clock = at(1)
        val steer = thread.ask("Only the open ones")!!
        until("it waits its turn") { thread.live[steer]?.stage == LiveAnswer.Stage.Queued }
        // The one working line is under his newest message from the start: nothing moves once Life takes it.
        assertEquals(steer, thread.working?.id)
        accept.countDown()
        until("Life took it") { thread.live[steer]?.stage == LiveAnswer.Stage.Thinking }
        assertEquals(steer, thread.working?.id)
        finish.countDown()
        until("the answer") { thread.live.isEmpty() }
        assertEquals(listOf(root, steer), thread.entries.map { it.id })
        assertEquals(listOf("Two are open.", "Done."), thread.drawn)
        assertEquals(2, thread.answersLanded)
    }

    /** A follow-up answered while the earlier ask still runs keeps its own answer (`quick-question-during-long-work`). */
    @Test fun aFollowUpAnsweredEarlyKeepsItsOwnAnswer() = kit.run { thread ->
        val finish = CountDownLatch(1)
        then(
            { line("""{"kind":"thinking","entry":4}"""); line("""{"kind":"step","verb":"Comparing","what":"offers"}"""); finish.hold(); reply(4, "Done.") },
            { line("""{"kind":"thinking","entry":5}"""); reply(5, "At 9:40.") },
        )
        val work = thread.ask("Compare the two offers")!!
        until("its step") { thread.live[work]?.step != null }
        kit.clock = at(1)
        thread.ask("When is my flight?")
        until("the quick answer") { thread.entries.last().phase == Phase.Answered }
        assertEquals(work, thread.working?.id)
        assertEquals(listOf(null, "At 9:40."), thread.drawn)
        finish.countDown()
        until("the long one") { thread.live.isEmpty() }
        assertEquals(listOf("Done.", "At 9:40."), thread.entries.map { it.answer })
    }

    @Test fun anInterruptedAskIsContinuedNeverSentAgain() = kit.run { thread ->
        then({ end("""{"kind":"error","entry":4,"what":"Interrupted","code":"interrupted"}""") }, { reply(5, "Done.") })
        val cut = thread.ask("Compare the two offers")!!
        until("its end") { thread.phases == listOf(Phase.Failed) }
        assertTrue(thread.entries.single().isInterrupted)
        thread.askAgain(cut)
        assertEquals(1, thread.entries.size)
        kit.clock = at(1)
        thread.rowsInView = { listOf("entry:4") }
        thread.continueAsk(cut)
        thread.continueAsk(cut)
        until("the answer") { thread.entries.last().phase == Phase.Answered }
        assertEquals(2, thread.entries.size)
        val next = kit.asks.last()
        assertEquals("Continue" to "4", next.words to next.arguments["continues"]!!.jsonPrimitive.content)
        assertEquals("""{"tab":"thread","visible":["entry:4"]}""", next.arguments["screen"].toString())
    }

    /** A limit hides Continue until Life says it can go on, and the row stays the same one. */
    @Test fun aBlockedAskOffersNothingUntilLifeSaysItCanGoOn() = kit.run { thread ->
        then({ end("""{"kind":"error","entry":12,"what":"Limit until 18:00.","code":"blocked"}""") })
        val row = thread.ask("Check calendar")!!
        until("its end") { thread.phases == listOf(Phase.Failed) }
        assertTrue(thread.entries.single().let { it.isBlocked && !it.isInterrupted && !it.canAskAgain })
        kit.page = { pageOf(asked(12, "Check calendar", more = """"error":"Limit passed.","canContinue":true""")) }
        thread.refresh()
        assertTrue(thread.entries.single().let { it.id == row && it.isInterrupted && it.failure == "Limit passed." })
        kit.page = { pageOf(asked(12, "Check calendar", more = """"error":"Limit until 20:00.","isBlocked":true""")) }
        thread.refresh()
        assertTrue(thread.entries.single().let { it.id == row && it.isBlocked })
        assertEquals(1, kit.asks.size)
    }

    /** With no word from Life the ask may be there: the same key. After Life's own word it is a new ask. */
    @Test fun askedAgainItKeepsItsKeyUnlessLifeAnswered() = kit.run { thread ->
        val off = """{"kind":"error","what":"Off","code":"agent_service_off"}"""
        then(
            { end(off) }, { refuse("words: too long", "invalid_arguments") }, { fail(502) }, { end(off) },
            { end("""{"kind":"error","entry":4,"what":"No answer"}""") }, { reply(5, "Done.") },
        )
        val row = thread.ask("Hello")!!
        val failures = mutableListOf<String>()
        repeat(5) { time ->
            until("failure $time") { thread.asksFailed == time + 1 }
            failures += thread.entries.single().failure
            thread.askAgain(row)
        }
        until("the answer") { thread.phases == listOf(Phase.Answered) }
        // Nothing ran, twice: new asks. A proxy's error, then a refusal of the repeat: still the ask Life may hold, until its own word.
        assertEquals(listOf(0, 1, 2, 2, 2, 3), keys.map { keys.distinct().indexOf(it) })
        assertEquals("Life’s agents are off, so nothing can answer yet.", failures[0])
        assertEquals("Life couldn’t accept this message. Check the text and attachments, then try again.", failures[1])
    }

    /** The refusal is of the repeat: the try cut off before it may have run, and is asked again as the same one. */
    @Test fun aCutAskThenRefusedIsNeverASecondAsk() = kit.run { thread ->
        then({ line("""{"kind":"status","state":"received"}"""); drop() }, { refuse("Not now", "busy") }, { reply(4, "Sent.") })
        val row = thread.ask("Send Bo the address")!!
        until("the refusal") { thread.phases == listOf(Phase.Failed) }
        thread.askAgain(row)
        until("the answer") { thread.phases == listOf(Phase.Answered) }
        assertEquals(3, keys.size)
        assertEquals(1, keys.toSet().size)
    }

    /** Life may have it: out of reach it is no ask that waits, so it can be stopped, never let go. */
    @Test fun aCutAskOutOfReachIsNeverLetGo() = kit.run { thread ->
        var pauses = 0
        kit.pausing = { if (pauses++ == 0) kit.isAway = true }
        then({ drop() }, { reply(4, "Done.") })
        val row = thread.ask("Hello")!!
        until("out of reach") { kit.pauses.size >= 2 }
        assertEquals(LiveAnswer.Stage.Reconnecting, thread.live[row]?.stage)
        assertEquals(0, thread.asksHeld)
        thread.drop(row)
        assertEquals(listOf(Phase.Sending), thread.phases)
        assertTrue(thread.canStop)
        kit.isAway = false
        thread.refresh()
        until("its answer") { thread.phases == listOf(Phase.Answered) }
        assertEquals(1, keys.toSet().size)
    }

    @Test fun anAnswerLifeGaveReplacesAStopItNeverHeard() = kit.run { thread ->
        val gate = CompletableDeferred<Unit>()
        kit.pausing = { gate.await() }
        then({ drop() })
        val row = thread.ask("Hello")!!
        until("the drop") { thread.live[row]?.stage == LiveAnswer.Stage.Reconnecting }
        kit.isAway = true
        thread.stop()
        delay(100)
        // Life may still answer it: it is not stopped until Life says so.
        assertTrue(thread.isStopping(row) && !thread.canStop)
        assertEquals(listOf(Phase.Sending), thread.phases)
        kit.isAway = false
        assertEquals(1, kit.calls.size)
        kit.page = { pageOf(asked(4, "Hello", "Done.", """"askKey":"${keys.single()}"""")) }
        thread.refresh()
        assertTrue(thread.entries.single().let { it.id == row && it.answer == "Done." })
        assertFalse(thread.isStopping(row))
    }

    /** Its agent service down, or an answer that is none: the Stop stays owed, over a restart too, and the ask never goes again. */
    @Test fun aStopIsOwedUntilLifeConfirmsIt() {
        for (answer in listOf("""{"kind":"error","code":"agent_service_unreachable","what":"Life’s agent service is unreachable"}""", "nonsense")) {
            val kit = ThreadKit()
            kit.quiet = { answer }
            lateinit var row: String
            kit.run { thread ->
                kit.pausing = { awaitCancellation() }
                kit.script.add { drop() }
                row = thread.ask("Order the cake")!!
                until("the drop") { thread.live[row]?.stage == LiveAnswer.Stage.Reconnecting }
                thread.stop()
                until("its try") { kit.calls.size == 2 }
                delay(50)
                assertTrue(thread.isStopping(row))
                assertEquals(listOf(Phase.Sending), thread.phases)
            }
            kit.quiet = { """{"done":true}""" }
            kit.run { thread ->
                thread.refresh()
                assertEquals(row, thread.entries.single().id)
                until("Life confirmed it") { thread.phases == listOf(Phase.Stopped) }
                assertFalse(thread.isStopping(row))
            }
            assertEquals(1, kit.asks.size)
            kit.close()
        }
    }

    /** An older computer says the same of an ask it never had: owed until the record shows it ended. A newer one says it ended,
     * and asked again under its key, how. */
    @Test fun onlyAnEndedAskLetsAStopGo() = kit.run { thread ->
        kit.quiet = { """{"done":false,"why":"Life is not answering anything now."}""" }
        val gate = CompletableDeferred<Unit>()
        kit.pausing = { gate.await() }
        then({ drop() }, { reply(4, "At 9.") })
        val row = thread.ask("When is the train?")!!
        until("the drop") { thread.live[row]?.stage == LiveAnswer.Stage.Reconnecting }
        thread.stop()
        until("its try") { kit.calls.size == 2 }
        delay(50)
        assertTrue(thread.isStopping(row))
        assertEquals(1, kit.asks.size)
        kit.quiet = { """{"done":false,"ended":true,"why":"Life is not answering anything now."}""" }
        gate.complete(Unit)
        until("its answer") { thread.phases == listOf(Phase.Answered) }
        assertFalse(thread.isStopping(row))
        assertEquals(1, keys.toSet().size)
    }

    /** Only a question's key is used again, so only its Stop says when; an older computer refuses that field. */
    @Test fun aQuestionsStopSaysWhenAndGoesWithoutItToAnOlderComputer() = kit.run { thread ->
        kit.quiet = {
            if ("wroteAt" in it) """{"kind":"error","code":"agent_service_unreachable","what":"Life’s agent service refused: 400"}"""
            else """{"done":true}"""
        }
        kit.pausing = { awaitCancellation() }
        then({ drop() })
        val row = thread.ask("Friday", key = AskKey.question(7))!!
        until("the drop") { thread.live[row]?.stage == LiveAnswer.Stage.Reconnecting }
        thread.stop()
        until("Life confirmed it") { thread.phases == listOf(Phase.Stopped) }
        assertEquals(listOf(true, false), kit.calls.filter { !it.isAsk }.map { "wroteAt" in it.arguments })
    }

    /** With no thread open, his Stop on a notification is kept for it; one Life confirms leaves nothing. */
    @Test fun aNotificationsStopIsKeptForTheThread() {
        kit.quiet = { """{"kind":"error","code":"agent_service_unreachable","what":"Unavailable"}""" }
        kit.page = { pageOf(asked(4, "Look", more = """"askKey":"elsewhere"""")) }
        kit.run { _ -> assertFalse(kit.api().stopNotified(kit.records, "elsewhere", kit.clock)) }
        kit.quiet = { """{"done":true}""" }
        kit.run { thread ->
            thread.refresh()
            until("the Stop again") { kit.calls.count { it.key == "elsewhere" } == 2 }
            assertTrue(thread.stopNotified("elsewhere"))
        }
    }

    /** Android ended the app while the call was out: after the restart it is the ask Life may have, not one that waits. */
    @Test fun anAskTheAppsEndCutOffIsJoinedAgain() {
        val finish = CountDownLatch(1)
        kit.run { thread ->
            then({ finish.hold() }, { reply(4, "Done.") })
            thread.ask("Hello")
            until("it left") { kit.asks.size == 1 }
        }
        kit.isAway = true
        kit.run { thread ->
            thread.refresh()
            val row = thread.entries.single()
            assertEquals(Phase.Sending to LiveAnswer.Stage.Reconnecting, row.phase to thread.live[row.id]?.stage)
            thread.drop(row.id)
            assertEquals(listOf(Phase.Sending), thread.phases)
            assertTrue(thread.canStop)
            kit.isAway = false
            thread.refresh()
            until("its answer") { thread.phases == listOf(Phase.Answered) }
        }
        finish.countDown()
        assertEquals(2, keys.size)
        assertEquals(1, keys.toSet().size)
    }

    /** "Life is on it" is said once Life has it, never at the tap: one that waits, or stands behind one, is said to wait. */
    @Test fun anAskCountsAsTakenOnlyOnceLifeSaysSo() = kit.run { thread ->
        kit.isAway = true
        thread.ask("First")
        kit.clock = at(1)
        thread.ask("Second")
        until("both wait") { thread.phases == listOf(Phase.Waiting, Phase.Waiting) }
        until("both said to wait") { thread.asksHeld == 2 }
        assertEquals(0, thread.asksTaken)
        val received = """{"kind":"status","state":"received"}"""
        then({ line(received); drop() }, { line(received); reply(1, "One.") }, { line(received); reply(2, "Two.") })
        kit.isAway = false
        thread.refresh()
        until("both answered") { thread.phases == listOf(Phase.Answered, Phase.Answered) }
        assertEquals(listOf(2, 2), listOf(thread.asksTaken, thread.asksHeld))
    }

    /** Android ended the app before the stopped call did: the ask stays stopped and never goes again. */
    @Test fun aStopSurvivesTheAppsEnd() {
        val finish = CountDownLatch(1)
        kit.run { thread ->
            then({ line("""{"kind":"status","state":"received"}"""); finish.hold() })
            thread.ask("Hello")
            until("Life has it") { thread.asksTaken == 1 }
            thread.stop()
            assertFalse(thread.canStop)
            until("Stop on the wire") { kit.calls.any { it.words == null } }
        }
        finish.countDown()
        kit.run { thread ->
            thread.refresh()
            until("it is stopped") { thread.phases == listOf(Phase.Stopped) }
        }
        assertEquals(1, kit.asks.size)
    }

    /** Life is back and the phone has not read it yet: what he writes now still goes after what waits. */
    @Test fun newWordsNeverOvertakeThoseThatWait() = kit.run { thread ->
        kit.pausing = { awaitCancellation() }
        kit.isAway = true
        thread.ask("First")
        until("it waits") { thread.phases == listOf(Phase.Waiting) }
        kit.isAway = false
        kit.clock = at(1)
        then({ reply(1, "One.") }, { reply(2, "Two.") })
        thread.ask("Second")
        until("both answered") { thread.phases == listOf(Phase.Answered, Phase.Answered) }
        assertEquals(listOf("First", "Second"), kit.asks.map { it.words })
    }

    /** Held only by the words before it, it does not blame the connection. */
    @Test fun wordsBehindOthersSayWhatTheyWaitFor() = kit.run { thread ->
        kit.pausing = { awaitCancellation() }
        then({ drop() })
        thread.ask("First")
        kit.clock = at(1)
        thread.ask("Second")
        until("it waits") { thread.phases == listOf(Phase.Sending, Phase.Waiting) }
        assertEquals("Goes after your message before it", thread.waitsFor(thread.entries.last()))
        kit.isAway = true
        kit.clock = at(2)
        thread.stop()
        thread.ask("Third")
        until("none left") { thread.phases == listOf(Phase.Stopped, Phase.Waiting, Phase.Waiting) }
        assertEquals(List(2) { "Waiting for a connection" }, thread.entries.drop(1).map(thread::waitsFor))
    }

    /** Written the very moment a try failed, before the phone is done with that try: both still go, in order, once each. */
    @Test fun wordsWrittenAsATryFailsGoAfterIt() = kit.run { thread ->
        kit.pausing = { awaitCancellation() }
        kit.isAway = true
        thread.ask("First")
        // Yielding, this test runs again right after the step that failed the try, and before the flush hears of it.
        val end = System.nanoTime() + 10_000_000_000
        while (thread.phases != listOf(Phase.Waiting)) {
            check(System.nanoTime() < end) { "The first try never failed" }
            yield()
        }
        assertEquals("the flush was already over", 0, thread.asksHeld)
        kit.isAway = false
        kit.clock = at(1)
        then({ reply(1, "One.") }, { reply(2, "Two.") })
        thread.ask("Second")
        until("both answered") { thread.phases == listOf(Phase.Answered, Phase.Answered) }
        assertEquals(listOf("First", "Second"), kit.asks.map { it.words })
        assertEquals(2, keys.toSet().size)
    }

    /** The new ask stands for the failure, after a restart too, whatever Life's record still holds. */
    @Test fun aFailureAskedAgainNeverStandsBesideTheNewAsk() {
        kit.run { thread ->
            then({ end("""{"kind":"error","entry":4,"what":"No answer"}""") }, { reply(5, "Done.") })
            val row = thread.ask("Hello")!!
            until("the failure") { thread.phases == listOf(Phase.Failed) }
            thread.askAgain(row)
            until("the answer") { thread.phases == listOf(Phase.Answered) }
        }
        kit.page = {
            pageOf(asked(4, "Hello", more = """"error":"No answer","askKey":"${keys[0]}""""), asked(5, "Hello", "Done.", """"askKey":"${keys[1]}""""))
        }
        kit.run { thread ->
            thread.refresh()
            assertEquals(listOf("Done."), thread.entries.map { it.answer })
        }
    }

    /** Life took an ask whose answer was a proxy's error: its record stands, not a failure that never was. */
    @Test fun aFailureWithNoWordOfLifesGivesWayToItsRecord() = kit.run { thread ->
        then({ fail(502) })
        val row = thread.ask("Hello")!!
        until("the failure") { thread.phases == listOf(Phase.Failed) }
        kit.page = { pageOf(asked(4, "Hello", "Done.", """"askKey":"${keys.single()}"""")) }
        thread.refresh()
        assertTrue(thread.entries.single().let { it.id == row && it.answer == "Done." })
    }

    @Test fun aRefusalKeepsItsNextStep() = kit.run { thread ->
        then({ end("""{"kind":"error","entry":15,"what":"Choose an account.","action":"open_agents_settings"}""") })
        thread.ask("Check my day")
        until("its end") { thread.phases == listOf(Phase.Failed) }
        assertEquals(FailureAction.AGENTS_SETTINGS, thread.entries.single().action)
        kit.page = { pageOf(asked(16, "Hi", more = """"error":"Codex isn't available.","failureAction":"open_ai_accounts"""")) }
        thread.refresh()
        assertEquals(FailureAction.AI_ACCOUNTS, thread.entries.first { it.entry == 16 }.action)
    }

    /** Deleted elsewhere before this phone knew its number: its late answer lands nowhere, and what waits still goes. */
    @Test fun whatHeDeletedNeverComesBack() {
        val finish = CountDownLatch(1)
        kit.run { thread ->
            kit.page = { pageOf(asked(1, "Old", "Old reply"), asked(2, "Keep", "Kept")) }
            thread.refresh()
            kit.clock = at(10)
            then({ finish.hold(); reply(4, "Late") })
            val lost = thread.ask("Lost")!!
            until("it left") { kit.asks.size == 1 }
            kit.page = { pageOf(asked(1, "Old", "Old reply"), more = """"deleted":[{"id":1},{"id":4,"askKey":"${keys.single()}"}]""") }
            thread.refresh()
            assertEquals(listOf("Keep"), thread.entries.map { it.words })
            assertNull(thread.live[lost])
            finish.countDown()
            delay(100)
            assertEquals(0, thread.answersLanded + thread.asksFailed)
        }
        kit.run { thread ->
            kit.isAway = true
            thread.refresh()
            assertEquals(listOf("Keep"), thread.entries.map { it.words })
        }
        assertEquals(1, kit.asks.size)
    }

    /** A spoken capture is his to read before it goes as typed words. */
    @Test fun whatThePendantHeardIsNeverSentAgainAsTyped() = kit.run { thread ->
        kit.page = { pageOf(asked(5, "Hey Life, check the weather.", more = """"error":"Not answered","spoken":{"opening":"Hey Life"}""")) }
        thread.refresh()
        val entry = thread.entries.single()
        assertTrue(entry.isSpoken && entry.phase == Phase.Failed && !entry.canAskAgain)
        thread.askAgain(entry.id)
        assertTrue(kit.asks.isEmpty())
    }

    /** A failure only Life's record holds, asked again: a new ask in its place. */
    @Test fun aFailureOfAnotherPhoneIsAskedAgainFromHere() = kit.run { thread ->
        kit.page = { pageOf(asked(5, "Look", more = """"error":"No answer"""")) }
        thread.refresh()
        kit.clock = at(9)
        then({ reply(6, "Done.") })
        thread.askAgain(thread.entries.single().id)
        until("the answer") { thread.phases == listOf(Phase.Answered) }
        assertEquals("Done.", thread.entries.single().answer)
    }

    @Test fun whatChangedOnThePhoneGoesWithHisNextWordsOnce() = kit.run { thread ->
        thread.noteState("notifications", "not asked")
        thread.noteState("notifications", "not asked")
        then({ reply(1, "One.") })
        thread.ask("One")
        until("the first") { thread.phases == listOf(Phase.Answered) }
        assertNull(kit.asks.single().arguments["phoneChanges"])
        thread.noteState("notifications", "allowed")
        thread.note("opened", "settings")
        thread.note("opened", "pendant")
        // Refused by a proxy, they are not Life's yet.
        then({ fail(502) }, { reply(2, "Two.") }, { reply(3, "Three.") })
        val row = thread.ask("Two")!!
        until("the failure") { thread.asksFailed == 1 }
        thread.askAgain(row)
        until("the second") { thread.phases.count { it == Phase.Answered } == 2 }
        thread.ask("Three")
        until("the third") { thread.phases.count { it == Phase.Answered } == 3 }
        val told = kit.asks.map { sent ->
            sent.arguments["phoneChanges"]?.jsonArray?.map { it.jsonObject.run { getValue("key").jsonPrimitive.content to getValue("value").jsonPrimitive.content } }
        }
        val changes = listOf("notifications" to "allowed", "opened" to "pendant")
        assertEquals(listOf(null, changes, changes, null), told)
    }

    /** What the thread showed him goes with his words, a retry too, whatever it shows by then. */
    @Test fun hisWordsNameWhatTheThreadShowedHimAsHeAsked() = kit.run { thread ->
        thread.rowsInView = { listOf("entry:3", "dec_a") }
        then({ drop() }, { reply(4, "Done.") })
        thread.ask("Yes to this", AskedFrom(tab = THREAD_TAB))
        thread.rowsInView = { listOf("entry:9") }
        until("its answer") { thread.phases == listOf(Phase.Answered) }
        assertEquals(
            List(2) { listOf("entry:3", "dec_a") },
            kit.asks.map { ask -> ask.arguments["screen"]!!.jsonObject.getValue("visible").jsonArray.map { it.jsonPrimitive.content } },
        )
    }

    @Test fun aReplyNamesTheAnswerAndGoesOnce() = kit.run { thread ->
        kit.page = { pageOf(asked(4, "When?", "x".repeat(300))) }
        thread.refresh()
        thread.replyingTo = thread.entries.single()
        kit.clock = at(9)
        then({ reply(5, "Yes.") })
        thread.ask("Sure?", AskedFrom(tab = "Life"))
        assertNull(thread.replyingTo)
        until("it left") { kit.asks.size == 1 }
        val sent = kit.asks.single()
        assertEquals("Sure?", sent.words)
        assertEquals("Reply to #4 · Ask: When? · Life: ${"x".repeat(220)}", sent.arguments["screen"]!!.jsonObject.getValue("title").jsonPrimitive.content)
    }

    /** An opening is told once, and only while he does nothing; the thread is read again only when Life spoke. */
    @Test fun openingTheAppLetsLifeSpeakFirstOnce() = kit.run { thread ->
        thread.refresh()
        kit.quiet = { if ("opened" in it) """{"spoke":true}""" else "{}" }
        kit.page = { pageOf(asked(1, "", "Good morning.")) }
        thread.opened(isAtRest = true)
        assertEquals("Good morning.", thread.entries.single().answer)
        thread.opened(isAtRest = true)
        assertEquals(1, kit.calls.size)
        thread.wentToBackground()
        thread.opened(isAtRest = false)
        thread.opened(isAtRest = true)
        assertEquals(1, kit.calls.size)
    }

    @Test fun hisPresenceIsToldAtMostEveryFifteenSeconds() = kit.run { thread ->
        thread.keepWarm()
        thread.keepWarm()
        until("the first") { kit.calls.size == 1 }
        kit.clock = kit.clock.plusSeconds(20)
        thread.keepWarm()
        until("the next") { kit.calls.size == 2 }
        assertEquals("{}", Json.encodeToString(kit.calls.last().arguments))
    }

    @Test fun twoAsksHaveTwoKeys() = kit.run { thread ->
        then({ reply(1, "One.") }, { reply(2, "Two.") })
        thread.ask("Same words")
        until("the first") { thread.phases == listOf(Phase.Answered) }
        thread.ask("Same words")
        until("the second") { thread.phases == listOf(Phase.Answered, Phase.Answered) }
        assertNotEquals(keys[0], keys[1])
    }

    /** A refused ask (typed or phone-sent Hey Life) fails with its words kept and never goes by itself. */
    @Test fun aRefusedAskNeverGoesByItselfTypedOrHeyLife() = kit.run { thread ->
        kit.life.accessToken = "access-2"
        kit.life.token = { exchange, _ -> exchange.answer(400, """{"error":"invalid_grant"}""") }
        val typed = thread.ask("Send the invoice")!!
        val spoken = thread.ask("Call the dentist", key = "wake:1000")!!
        until("both failed") { thread.phases == listOf(Phase.Failed, Phase.Failed) }
        val (typedRow, spokenRow) = thread.entries
        assertEquals("Send the invoice", typedRow.words)
        assertEquals("Call the dentist", spokenRow.words)
        assertEquals("Your computer doesn’t know this phone right now.", typedRow.why)
        assertEquals("Your computer doesn’t know this phone right now.", spokenRow.why)
        assertTrue(keys.isEmpty())

        // Computer answers again: refresh (which runs sendWaiting) and a rebuilt model make zero ask calls.
        kit.life.token = null
        kit.life.accessToken = "access-1"
        then({ reply(10, "Sent.") }, { reply(11, "Called.") })
        thread.refresh()
        assertTrue(keys.isEmpty())

        val restarted = kit.model(this)
        restarted.refresh()
        assertTrue(keys.isEmpty())
        assertEquals(listOf(Phase.Failed, Phase.Failed), restarted.phases)
        assertEquals(listOf("Send the invoice", "Call the dentist"), restarted.entries.map { it.words })

        // Only explicit askAgain sends them.
        restarted.askAgain(typed)
        restarted.askAgain(spoken)
        until("both answered") { restarted.phases == listOf(Phase.Answered, Phase.Answered) }
        assertEquals(2, keys.size)
    }
}
