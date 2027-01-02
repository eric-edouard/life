package com.ericedouard.life

import com.ericedouard.life.connector.ReadCache

import com.ericedouard.life.connector.OutOfReachReason

import androidx.compose.runtime.snapshots.Snapshot
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.MemoryRecords
import com.ericedouard.life.answers.answer
import com.ericedouard.life.answers.card
import com.ericedouard.life.answers.failed
import com.ericedouard.life.answers.sendOutcome
import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.thread.WireEntry
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.FakeLife.Companion.cutOff
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.answers.answerRequestForOwner
import com.ericedouard.life.maclink.MacLinkNotPaired
import com.ericedouard.life.pendant.Uploader
import com.ericedouard.life.thread.ThreadModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.time.ZoneId
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import kotlin.io.path.createTempDirectory

class ThreadModelTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val client = MCPClient(store)
    private val api = { store.held?.let { LifeAPI(client, it.pairingId) } }
    private val records = MemoryRecords()

    /** Life's client and the phone's records as they stay when the app starts again. */
    private fun answers(scope: CoroutineScope) = Answers(
        { request, key, pairingId, onProgress -> LifeAPI(client, pairingId).answerRequestForOwner(request, key, onProgress) },
        records, { store.held?.pairingId }, scope, check = { OwnerCheck.Outcome.NotPassed("") }, unlock = { HostUnlock.Outcome.Cancelled }, pause = {},
    )
    private fun model(scope: CoroutineScope, reads: ReadCache? = null) = ThreadModel(api, answers(scope), scope, records, reads)

    /** His tap on Send, on a card drawn at `version`. */
    private suspend fun Answers.send(version: String = "0000000000000001") {
        val card = card("""[{"id":"send","label":"Send","outgoing":true}]""", ref = "dec_000000000001", version = version)
        answer(card.answer(card.options.single())!!, card, DRAWN_DRAFT_FIELDS)!!.join()
    }
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name").readText()

    @After fun stop() = life.close()

    /** The answer keys `answer_request_for_owner` was sent with, in order. */
    private fun answerKeys() = life.bodies.indices.filter { "\"answer_request_for_owner\"" in life.bodies[it] }
        .map { life.meta(it)["life/answerKey"]!!.jsonPrimitive.content }

    @Test fun aRetryAfterTheScreenWasMadeAgainIsTheSameTap() {
        life.mcp = { exchange, _ -> exchange.answer(502) }
        runBlocking { answers(this).send() }
        // The activity is made again (a rotation, a restart): a new model, the keys kept where they were.
        life.mcp = null
        life.answer = { tool -> fixture(if (tool == "answer_request_for_owner") "answer_request_for_owner_sent.json" else "read_life_conversation.json") }
        runBlocking { answers(this).send() }
        val (first, retry) = answerKeys()
        assertEquals(first, retry)
        // Answered: the key goes, and his next tap is a new one.
        runBlocking { answers(this).send() }
        assertNotEquals(first, answerKeys().last())
    }

    /** Life refuses an answer that does not name the card it was on: what he saw, never a newer read. */
    @Test fun anAnswerNamesTheVersionOfTheCardHeSaw() {
        life.answer = { tool -> fixture(if (tool == "answer_request_for_owner") "answer_request_for_owner_sent.json" else "read_life_conversation_draft.json") }
        runBlocking { answers(this).send("seen-by-him") }
        val body = life.bodies.single { "\"answer_request_for_owner\"" in it }
        val arguments = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject["arguments"]
        assertEquals(
            Json.parseToJsonElement("""{"ref":"dec_000000000001","options":["send"],"cardVersion":"seen-by-him"}"""),
            arguments,
        )
    }

    /** Life may have run a call that got no answer: only a call that never left reads as not reached. */
    @Test fun aCallThatWentAndGotNoAnswerMayHaveGone() {
        life.mcp = { exchange, _ -> exchange.close() }
        lateinit var answers: Answers
        runBlocking { answers = answers(this).also { it.send() } }
        val state = answers.states.value.getValue("dec_000000000001")
        assertEquals("May have gone.", state.sendOutcome("Kit", "Ask Kit", "whatsapp", HisClock(ZoneId.of("UTC"), is24Hour = true)).word)
        assertEquals("Not sent.", failed(CallError.Unreachable).sendOutcome("Kit", "Ask Kit", "whatsapp", HisClock(ZoneId.of("UTC"), is24Hour = true)).word)
        // Each try is the same tap.
        assertEquals(1, answerKeys().toSet().size)
    }

    @Test fun aCardThatChangedIsAnsweredUnderANewKey() {
        life.mcp = { exchange, _ -> exchange.answer(502) }
        for (version in listOf("v1", "v1", "v2")) {
            runBlocking { answers(this).send(version) }
        }
        val (first, again, changed) = answerKeys()
        assertEquals(first, again)
        assertTrue(first != changed)
    }

    @Test fun pairingAgainDropsWhatTheLastPairingHad() {
        lateinit var model: ThreadModel
        runBlocking {
            model = model(this)
            life.answer = { fixture("read_life_conversation_draft.json") }
            model.refresh()
            assertNotNull(model.page)
            // He pairs again while the old pairing's answer is on its way, and Life says it was not sent.
            val new = life.pair()
            life.answer = { tool ->
                if (tool == "answer_request_for_owner") store.save(new)
                fixture(if (tool == "answer_request_for_owner") "answer_request_for_owner_not_sent.json" else "read_life_conversation_draft.json")
            }
            model.answers.send()
        }
        // Nothing of the old pairing shows under the new one: not its failure, not its thread.
        assertTrue(model.answers.states.value.isEmpty())
        // The read every ended answer asks for (`Shell`) fails: the old thread is gone all the same.
        life.mcp = { exchange, _ -> exchange.answer(502) }
        runBlocking { model.refresh() }
        assertNull(model.page)
        life.mcp = null
        // A read under way when he pairs again is dropped too.
        val newer = life.pair()
        life.answer = { tool ->
            store.save(newer)
            fixture("read_life_conversation_draft.json")
        }
        runBlocking { model.refresh() }
        assertNull(model.page)
    }

    /** Life out of reach: the last page stays, on screen and after a restart, and the first failure's time stands. */
    @Test fun whatWasReadLastStaysWhileLifeCannotBeReached() {
        val dir = createTempDirectory().toFile()
        val reads = ReadCache(dir) { store.held?.pairingId }
        life.answer = { fixture("read_life_conversation_draft.json") }
        runBlocking {
            val model = model(this, reads)
            assertTrue(model.refresh())
            assertNull(model.outOfReachSince)
        }
        val held = store.held!!
        // Nothing listens there.
        store.held = held.copy(endpoint = held.endpoint.copy(origin = "http://127.0.0.1:1", resource = "http://127.0.0.1:1/mcp"))
        runBlocking {
            val again = model(this, reads)
            assertFalse(again.refresh())
            assertEquals(1, again.page?.cards?.size)
            assertEquals(0, again.pagesRead)
            // One read that failed (the app came back before the network did) says nothing yet.
            assertNull(again.outOfReachSince)
            again.refresh()
            val since = again.outOfReachSince
            assertNotNull(since)
            assertTrue(again.answers.isOutOfReach.value)
            again.refresh()
            assertEquals(since, again.outOfReachSince)
            // Another pairing never sees it.
            store.held = store.held!!.copy(pairingId = "another")
            again.refresh()
            assertNull(again.page)
        }
        dir.deleteRecursively()
    }

    /** No network on this phone is known at once, and is not the computer's silence. */
    @Test fun aPhoneThatLostItsNetworkIsOfflineUntilLifeAnswers() {
        var hasNetwork = true
        life.answer = { fixture("read_life_conversation.json") }
        val held = store.held!!
        runBlocking {
            val model = ThreadModel(api, answers(this), this, records, hasNetwork = { hasNetwork })
            model.refresh()
            hasNetwork = false
            model.lostNetwork()
            assertNotNull(model.outOfReachSince)
            assertTrue(model.outOfReachReason == OutOfReachReason.Offline && model.answers.isOutOfReach.value)
            // A network again, and the computer silent.
            hasNetwork = true
            store.held = held.copy(endpoint = held.endpoint.copy(origin = "http://127.0.0.1:1", resource = "http://127.0.0.1:1/mcp"))
            val since = model.outOfReachSince
            model.refresh()
            assertEquals(OutOfReachReason.NotAnswering, model.outOfReachReason)
            assertEquals(since, model.outOfReachSince)
            store.held = held
            assertTrue(model.refresh())
            assertNull(model.outOfReachSince)
            // Not paired, nothing is out of reach.
            store.held = null
            model.lostNetwork()
            assertNull(model.outOfReachSince)
        }
    }

    @Test fun aNetworkThatIsBackWithTheComputerDownIsNoLongerThePhoneOffline() {
        life.mcp = { exchange, _ -> exchange.answer(502) }
        runBlocking {
            val model = ThreadModel(api, answers(this), this, records, hasNetwork = { true })
            model.lostNetwork()
            val since = model.outOfReachSince
            assertTrue(model.outOfReachReason == OutOfReachReason.Offline && since != null)
            assertFalse(model.refresh())
            assertEquals(OutOfReachReason.NotAnswering, model.outOfReachReason)
            assertEquals(since, model.outOfReachSince)
        }
    }

    /** Regression case `own-message-moves-nothing`: a draft his own message replaced stands as it was while he looks, and
     * takes its settled form once he looks elsewhere. */
    @Test fun aCardHeLooksAtStandsAsItWas() {
        val ended = fixture("read_life_conversation_own_message.json")
        val open = ended.replace("\"isOpen\": false", "\"isOpen\": true").replace("\"state\": \"outdated\"", "\"state\": \"needs_you\"")
        for (isSeen in listOf(true, false)) runBlocking {
            val model = model(this)
            model.looks(isSeen)
            life.answer = { open }
            model.refresh()
            val ref = model.shownPage!!.cards.single().ref
            assertTrue(model.shownPage!!.card(ref)!!.isAnswerable)
            assertNull(model.replacedInView(ref))
            assertEquals(listOf("a", ref, "b"), model.withReplacedInView(listOf("a", ref, "b"), "mat"))
            life.answer = { ended }
            repeat(2) { model.refresh() }
            assertEquals(isSeen, model.shownPage!!.card(ref)!!.isAnswerable)
            assertEquals("You answered Kit Moreau".takeIf { isSeen }, model.replacedInView(ref)?.ownMessageLine)
            assertEquals(if (isSeen) listOf("a", ref, "b") else listOf("a", "b"), model.withReplacedInView(listOf("a", "b"), "mat"))
            assertFalse("never answered again", model.knownPage!!.card(ref)!!.isAnswerable)
            model.looks(false)
            model.looks(true)
            assertNotNull("compact when he comes back", model.shownPage!!.card(ref)!!.ownMessage)
            assertNull(model.replacedInView(ref))
        }
    }

    /** A 502 or a cut answer is no sign Life is back; a page or a refusal is. */
    @Test fun lifeIsBackOnlyOnceItAnswers() {
        life.answer = { fixture("read_life_conversation.json") }
        val held = store.held!!
        runBlocking {
            val model = model(this)
            model.refresh()
            store.held = held.copy(endpoint = held.endpoint.copy(origin = "http://127.0.0.1:1", resource = "http://127.0.0.1:1/mcp"))
            repeat(2) { model.refresh() }
            val since = model.outOfReachSince
            assertNotNull(since)
            store.held = held
            life.mcp = { exchange, _ -> exchange.answer(502) }
            model.refresh()
            assertEquals(since, model.outOfReachSince)
            life.mcp = { exchange, _ -> exchange.cutOff(1_000, "{") }
            model.refresh()
            assertEquals(since, model.outOfReachSince)
            assertNull(model.staleBecause)
            life.mcp = null
            model.refresh()
            assertNull(model.outOfReachSince)
            assertFalse(model.answers.isOutOfReach.value)
        }
    }

    /** The computer refuses this phone: it stays out of reach with UnknownPhone, and nothing leaves. */
    @Test fun aComputerThatForgotThisPhoneEndsTheOutageAndSendsNothing() = runBlocking {
        var refusal: IOException = IOException("silent")
        val http = LifeOAuth.defaultHttp.newBuilder().addInterceptor { throw refusal }.build()
        val refusing = MCPClient(store, { http })
        val model = ThreadModel({ LifeAPI(refusing, store.held!!.pairingId) }, answers(this), this, records)
        repeat(2) { model.refresh() }
        assertNotNull(model.outOfReachSince)
        refusal = MacLinkNotPaired()
        model.refresh()
        assertNotNull(model.outOfReachSince)
        assertEquals(OutOfReachReason.UnknownPhone, model.outOfReachReason)
        assertTrue("nothing leaves", model.answers.isOutOfReach.value)
    }

    @Test fun aReadStoppedByMovingAroundIsNoFailure() {
        val asked = Semaphore(0)
        life.mcp = { exchange, _ -> asked.release(); with(life) { exchange.hang() } }
        runBlocking {
            val model = model(this)
            // Twice in a row, as a page opened and closed over the thread: two misses would say Life is out of reach.
            repeat(2) {
                val reading = launch(Dispatchers.Default) { model.refresh() }
                assertTrue(asked.tryAcquire(10, TimeUnit.SECONDS))
                reading.cancelAndJoin()
            }
            assertNull(model.problem)
            assertNull(model.outOfReachSince)
        }
    }

    /** Life reached but failing: the page kept says it may be old, once a second read failed. */
    @Test fun failuresOverAPageAreSaid() {
        life.answer = { fixture("read_life_conversation.json") }
        runBlocking {
            val model = model(this)
            model.refresh()
            life.mcp = { exchange, _ -> exchange.answer(500) }
            model.refresh()
            assertNull(model.staleBecause)
            model.refresh()
            assertNotNull(model.staleBecause)
            assertNull(model.outOfReachSince)
            life.mcp = null
            model.refresh()
            assertNull(model.staleBecause)
        }
    }

    /** A proxy's or tunnel's answer for a computer it cannot reach: out of reach like silence, with what was read kept. */
    @Test fun aGatewayForAComputerGoneIsOutOfReach() {
        for (code in listOf(502, 503, 504, 530)) runBlocking {
            life.mcp = null
            life.answer = { fixture("read_life_conversation_draft.json") }
            val model = model(this)
            assertTrue(model.refresh())
            val page = model.page!!
            val entries = model.entries
            life.mcp = { exchange, _ -> exchange.answer(code) }
            assertFalse(model.refresh())
            assertEquals("$code", OutOfReachReason.NotAnswering, model.outOfReachReason)
            assertTrue("no send is offered on a doubt", model.answers.isOutOfReach.value)
            assertNull("one miss is not said yet", model.outOfReachSince)
            assertFalse(model.refresh())
            val since = model.outOfReachSince
            assertNotNull("$code", since)
            assertFalse(model.refresh())
            assertEquals(since, model.outOfReachSince)
            assertNull(model.staleBecause)
            assertEquals(page, model.page)
            assertEquals(entries, model.entries)
            life.mcp = null
            assertTrue(model.refresh())
            assertNull(model.outOfReachSince)
            assertNull(model.outOfReachReason)
            assertNull(model.problem)
            assertFalse(model.answers.isOutOfReach.value)
            assertEquals(page, model.page)
        }
    }

    @Test fun aDamagedKeptPageIsNoPage() {
        val dir = createTempDirectory().toFile()
        val reads = ReadCache(dir) { store.held?.pairingId }
        for (damaged in listOf("", "{\"items\":[{\"kind\"", "[]", "{\"items\":3}")) {
            reads.write(store.held!!.pairingId, "thread", damaged)
            life.mcp = { exchange, _ -> exchange.answer(502) }
            runBlocking {
                val model = model(this, reads)
                model.refresh()
                assertNull(damaged, model.page)
                life.mcp = null
                life.answer = { fixture("read_life_conversation.json") }
                model.refresh()
                assertNotNull(damaged, model.page)
            }
        }
        dir.deleteRecursively()
    }

    /** Asked from a card, Life hears which: its title before his words is what Life takes off (`hisOwnWordsOf`). */
    @Test fun anAskFromACardSaysWhichCard() {
        life.answer = { fixture("read_life_conversation.json") }
        runBlocking { model(this).ask("Why him?", AskedFrom(open = "dec_000000000001", title = "Ask Kit")) }
        val body = life.bodies.first { "\"ask_life\"" in it }
        val arguments = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject["arguments"]!!.jsonObject
        assertEquals("About Ask Kit: Why him?", arguments["words"]!!.jsonPrimitive.content)
        assertEquals(Json.parseToJsonElement("""{"open":"dec_000000000001","title":"Ask Kit"}"""), arguments["screen"])
    }

    /** Its bubble names the card from the tap on, as Life's record does after, and never says the title twice. */
    @Test fun aReplyShowsWhatItIsAbout() {
        val abouts = Json.decodeFromString<List<WireEntry.About>>(fixture("reply_about.json"))
        val mail = abouts.first()
        assertEquals(listOf("mail", "message", "request", "matter", "person"), abouts.map { it.kind })
        for (about in abouts.drop(2)) {
            assertEquals(about, WireEntry.About.of(AskedFrom(open = about.ref, title = about.title)) { null })
        }
        assertNull(WireEntry.About.of(AskedFrom(open = mail.ref)) { null })
        assertEquals("Send it to Sam", mail.own("About ${mail.title}: Send it to Sam"))
        assertEquals("", mail.own("About ${mail.title}"))
        assertEquals("Send it to Sam", mail.own("Send it to Sam"))
        life.answer = { fixture("read_life_conversation.json") }
        runBlocking {
            val model = model(this)
            model.ask("Why him?", AskedFrom(open = "dec_00000000aaaa", title = "Ask Kit"))
            assertEquals("Ask Kit", model.entries.last().about?.title)
        }
    }

    @Test fun askDispatchesProgressOnScopeThreadInOrderWithoutOverwritingCompletion() {
        val mainExecutor = Executors.newSingleThreadExecutor { Thread(it, "fake-main") }
        val mainDispatcher = mainExecutor.asCoroutineDispatcher()
        val finishStream = CountDownLatch(1)
        val mutationThreads = mutableListOf<String>()
        val observer = Snapshot.registerGlobalWriteObserver {
            synchronized(mutationThreads) { mutationThreads += Thread.currentThread().name }
        }
        try {
            life.mcp = { exchange, body ->
                val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
                if (params["name"]!!.jsonPrimitive.content != "ask_life") {
                    val text = Json.encodeToString(fixture("read_life_conversation.json"))
                    exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":$text}]}}""")
                } else {
                    val token = params["_meta"]!!.jsonObject["progressToken"]!!.jsonPrimitive.content
                    exchange.responseHeaders.add("content-type", "text/event-stream")
                    exchange.sendResponseHeaders(200, 0)
                    fun writeEvent(json: String) {
                        exchange.responseBody.write("data: $json\n\n".toByteArray())
                        exchange.responseBody.flush()
                    }
                    fun progress(payload: String) =
                        """{"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"$token","message":${Json.encodeToString(payload)}}}"""
                    writeEvent(progress("""{"kind":"thinking"}"""))
                    writeEvent(progress("""{"kind":"words","text":"Hello "}"""))
                    writeEvent(progress("""{"kind":"words","text":"world"}"""))
                    assertTrue(finishStream.await(5, TimeUnit.SECONDS))
                    val reply = Json.encodeToString("""{"kind":"reply","entry":900,"text":"Hello world"}""")
                    writeEvent("""{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":$reply}]}}""")
                    exchange.responseBody.close()
                    exchange.close()
                }
            }
            runBlocking {
                val model = withContext(mainDispatcher) { model(CoroutineScope(mainDispatcher)) }
                withContext(mainDispatcher) { model.ask("Hi") }
                suspend fun until(isSo: () -> Boolean) = repeat(500) { if (withContext(mainDispatcher) { isSo() }) return@repeat else delay(10) }
                until { model.live.values.singleOrNull()?.runs?.toList() == listOf("Hello world") }
                assertEquals(listOf("Hello world"), withContext(mainDispatcher) { model.live.values.single().runs.toList() })
                finishStream.countDown()
                until { model.live.isEmpty() && model.page != null }
                assertEquals("Hello world", withContext(mainDispatcher) { model.entries.last { it.words == "Hi" }.answer })
            }
            val offMain = synchronized(mutationThreads) { mutationThreads.filter { !it.startsWith("fake-main") } }
            assertEquals(emptyList<String>(), offMain)
            assertTrue(synchronized(mutationThreads) { mutationThreads.isNotEmpty() })
        } finally {
            observer.dispose()
            mainDispatcher.close()
            mainExecutor.shutdownNow()
        }
    }

    @Test fun uploaderConcatJoinsBatchRecordsInOrder() {
        val batch = listOf(1L to byteArrayOf(1, 2), 2L to byteArrayOf(), 3L to byteArrayOf(3, 4, 5))
        assertArrayEquals(byteArrayOf(1, 2, 3, 4, 5), Uploader.concat(batch))
        assertArrayEquals(byteArrayOf(), Uploader.concat(emptyList()))
    }

    @Test fun stopHandedUpdatesSyncedHistoryEntryWithoutTouchingSiblingWork() {
        val conversation = """
            {
              "deleted": [],
              "earlier": null,
              "items": [
                {
                  "answer": "Thursday at 10:30.",
                  "answeredAt": "2026-11-16T06:55:00.000Z",
                  "at": "2026-11-16T06:55:00.000Z",
                  "error": null,
                  "files": [],
                  "follows": null,
                  "handed": [
                    {"kind": "other", "running": true, "doing": "Calling the repair shop", "since": "2026-11-16T06:55:00.000Z"},
                    {"kind": "lookup", "running": true, "since": "2026-11-16T06:55:00.000Z"}
                  ],
                  "id": 103,
                  "kind": "entry",
                  "reactions": [],
                  "refs": [],
                  "words": "When is the dentist?"
                }
              ],
              "openQuestions": [],
              "setupTurnedOff": []
            }
        """.trimIndent()
        var stopReply = """{"done":true,"outcome":"Stopped"}"""
        life.answer = { tool -> if (tool == "ask_life") stopReply else conversation }
        runBlocking {
            val model = model(this)
            model.refresh()
            val row = model.entries.single { it.entry == 103 }
            assertNull(model.stopHanded(row.id, "other"))

            val updated = model.entries.single { it.id == row.id }.handed
            val stopped = updated.single { it.kind == "other" }
            assertFalse(stopped.running)
            assertEquals("stopped", stopped.activity)
            assertEquals("Stopped", stopped.outcome)
            val sibling = updated.single { it.kind == "lookup" }
            assertTrue(sibling.running)

            stopReply = """{"done":false,"why":"Already finished."}"""
            assertEquals("Already finished.", model.stopHanded(row.id, "lookup"))
            assertTrue(model.entries.single { it.id == row.id }.handed.single { it.kind == "lookup" }.running)
        }
    }
}
