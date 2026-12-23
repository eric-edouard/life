package com.ericedouard.life.matters

import com.ericedouard.life.answers.clock24
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.Matter
import com.ericedouard.life.connector.ThreadFile
import com.ericedouard.life.thread.ThreadEntry
import com.ericedouard.life.thread.ThreadEntry.Phase
import com.ericedouard.life.thread.ThreadKit.Companion.hold
import com.ericedouard.life.thread.ThreadKit.Companion.until
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger

/** Life's real answers (`fixtures/wire/life/`, the iPhone's too), and what a matter's page says of them. */
class MatterTest {
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name.json").readText()
    private fun matter(json: String): Matter = LifeAPI.json.decodeFromString(json)
    private fun made(more: String) = matter("""{"id":"matter_aaaaaaaaaaaa","name":"Mend the watch","status":"moving",$more}""")
    private val now = Instant.parse("2026-10-14T08:00:00Z")

    @Test fun readsAMatter() {
        val watch = matter(fixture("read_matter"))
        assertEquals("Mend Gran's watch" to "Gran has her watch back", watch.name to watch.goal?.text)
        assertEquals("Moving" to MatterTone.Good, watch.badge)
        assertEquals("Waiting on someone", watch.mover)
        assertEquals("The shop's quote", watch.watch?.expects)
        assertEquals("Shop fit-out", watch.about(clock24, now))
        assertEquals(5, watch.requestsForOwner.size)
        assertEquals(listOf(false, true), watch.steps.map { it.ending != null })
        assertEquals("2026-10-12 · Robin", watch.steps.last().about)
        assertNull("idle, and no agent holds it", watch.worker)
    }

    /** One only a card names has no record: open, Life's, no worker. */
    @Test fun readsAMatterLifeHoldsNoRecordOf() {
        val found = matter(fixture("read_matter_found"))
        assertEquals("Life moves next", found.mover)
        assertNull(found.worker)
        assertNull(found.closed)
    }

    @Test fun saysHowItStands() {
        assertEquals("You’re handling it", made(""""control":"owner","watch":{"expects":"A quote","who":"the shop"}""").mover)
        assertEquals("Waiting on the shop", made(""""watch":{"expects":"A quote","who":"the shop"}""").mover)
        assertEquals("Looks done" to MatterTone.Flag, made(""""lifecycle":"closing"""").badge)
        val dropped = made(""""lifecycle":"closed","closed":{"at":"2026-10-14T06:30:00Z","ending":"dropped","proof":"owner"}""")
        assertEquals("Dropped" to MatterTone.Quiet, dropped.badge)
        assertEquals("Closed", dropped.mover)
        assertTrue(dropped.moverDetail(clock24, now)!!.startsWith("Dropped on your word · today "))
        // A state this build does not know claims nothing.
        assertEquals("Matter" to MatterTone.Quiet, matter("""{"id":"matter_aaaaaaaaaaaa","name":"M","status":"newer"}""").badge)
    }

    @Test fun saysHowItsWorkerStands() {
        fun working(lease: String, control: String = "life", link: String = "https://agents.example/1") = made(
            """"control":"$control","work":{"agent":"agt_1","lease":"$lease","lastResult":" "},"agents":[{"id":"agt_1","title":"Mend it","notes":"The shop quotes by Friday.","link":"$link"}]""",
        )
        assertEquals("Working now", working("running").workerStands)
        assertEquals("Stopped", working("parked").workerStands)
        assertEquals("Between turns", working("newer").workerStands)
        assertEquals("Paused while you’re handling it", working("running", control = "owner").workerStands)
        assertEquals("The shop quotes by Friday.", working("idle").workerSays)
        assertEquals("https://agents.example/1", working("idle").worker?.page)
        for (link in listOf("intent://x", "file:///etc/hosts", "javascript:alert(1)")) assertNull(link, working("idle", link = link).worker?.page)
    }

    @Test fun saysWhatClosesIt() {
        fun closing(cards: Int) = made(""""lifecycle":"closing","requestsForOwner":[${List(cards) { """{"ref":"entry:$it"}""" }.joinToString()}]""")
        fun Matter.says(hasDraft: Boolean = false) = moverDetail(clock24, now, hasDraft)
        assertEquals("All steps look complete. Mark done to close.", closing(0).says())
        assertEquals("Answer what’s waiting below, or mark done to close.", closing(1).says())
        assertEquals("Review the final draft below, or mark done to close.", closing(1).says(hasDraft = true))
        assertEquals("2 items still wait on you below. Review them, or mark done to close.", closing(2).says())
    }

    @Test fun hisWordsShowUntilItsRecordHoldsThem() {
        val told = made(""""told":[{"at":"2026-10-10T08:00:00Z","words":"Go on","kind":"ask"},{"at":"2026-10-14T07:59:00Z","words":"Call the shop","kind":"redraft"}]""")
        fun ask(words: String, matter: String? = told.id) = ThreadEntry(words, now, Phase.Waiting, words = words, matter = matter)
        val asks = told.newAsks(listOf(ask("Call the shop"), ask("Go on"), ask("Elsewhere", matter = null), ask("Another", matter = "matter_bbbbbbbbbbbb")))
        assertEquals("said again days later, it is a new ask", listOf("Go on"), asks.map { it.words })
        assertEquals("Goes when your computer is back", asks.single().standing { "Goes when your computer is back" })
    }

    /** Life records it with no words: no empty bubble, and it goes on showing by its files. */
    @Test fun anAskOfFilesAloneShowsByItsFiles() {
        val matter = made(""""told":[{"at":"2026-10-14T08:00:00Z","words":" ","kind":"ask"}]""")
        val ask = ThreadEntry("a", now, Phase.Answered, matter = matter.id, files = listOf(ThreadFile("file_aa", "receipt.pdf", "application/pdf")))
        assertTrue(matter.said.isEmpty())
        assertEquals(listOf(ask), matter.newAsks(listOf(ask)))
    }

    /** Runs `act` on a paired phone's matters to its end. Life answers `says` to `correct_memory` (null: its answer is lost), `after` to `read_matter`. */
    private fun changing(after: String, says: String?, act: Matters.() -> Unit): Pair<Matters, List<Map<String, String>>> = FakeLife().use { life ->
        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        life.answer = { tool -> if (tool == "correct_memory") says!! else after }
        if (says == null) life.mcp = { exchange, body ->
            val text = LifeAPI.json.encodeToString(after)
            if ("correct_memory" in body) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":$text}]}}""")
        }
        lateinit var matters: Matters
        // Ends once every call it started has.
        runBlocking {
            matters = Matters({ store.held?.let { LifeAPI(client, it.pairingId) } }, this)
            matters.act()
            assertTrue(matters.isChanging(ID))
        }
        val sent = life.bodies.filter { "correct_memory" in it }.map { body ->
            val arguments = LifeAPI.json.parseToJsonElement(body).jsonObject.getValue("params").jsonObject.getValue("arguments").jsonObject
            assertEquals("memory", arguments.getValue("kind").jsonPrimitive.content)
            arguments.getValue("correction").jsonObject.mapValues { it.value.jsonPrimitive.content }
        }
        assertEquals(false, matters.isChanging(ID))
        matters to sent
    }

    private val open = """{"id":"$ID","name":"M","status":"moving"}"""
    private val his = """{"id":"$ID","name":"M","status":"moving","control":"owner"}"""

    @Test fun aTapChangesTheMatterOnceAndShowsWhatLifeHoldsThen() {
        val done = """{"done":[]}"""
        // Tapped twice: one goes.
        val (matters, sent) = changing(his, done) { hold(ID, isHis = true); hold(ID, isHis = true) }
        assertEquals(listOf(mapOf("matter" to ID, "kind" to "matter-holder", "holder" to "owner")), sent)
        assertEquals("You’re handling it" to null, matters[ID]?.mover to matters.problem(ID))
        assertEquals(listOf(mapOf("matter" to ID, "kind" to "matter-holder", "holder" to "life")), changing(open, done) { hold(ID, isHis = false) }.second)
        assertEquals(listOf(mapOf("matter" to ID, "kind" to "outdated")), changing(open, done) { close(ID, isDropped = false) }.second)
        assertEquals(listOf(mapOf("matter" to ID, "kind" to "outdated", "outcome" to "dropped")), changing(open, done) { close(ID, isDropped = true) }.second)
    }

    @Test fun aRefusalIsSaid() {
        val (matters, sent) = changing(open, "Not done: it is closed.") { close(ID, isDropped = false) }
        assertEquals("Not done: it is closed." to 1, matters.problem(ID) to sent.size)
    }

    /** Never sent again by itself; the matter as read then says whether it went. */
    @Test fun aLostAnswerIsSettledByTheMatter() {
        val (went, sent) = changing(closed("done"), says = null) { close(ID, isDropped = false) }
        assertEquals(null to 1, went.problem(ID) to sent.size)
        val (unknown, tries) = changing(open, says = null) { close(ID, isDropped = false) }
        assertNotNull(unknown.problem(ID))
        assertEquals("read since: he may tap again", false, unknown.mayHaveGone(ID))
        assertEquals(1, tries.size)
        // Over, but not as he asked.
        assertNotNull(changing(closed("done"), says = null) { close(ID, isDropped = true) }.first.problem(ID))
        assertNull(changing(closed("dropped"), says = null) { close(ID, isDropped = true) }.first.problem(ID))
    }

    private fun closed(ending: String) =
        """{"id":"$ID","name":"M","status":"done","lifecycle":"closed","closed":{"at":"2026-10-14T06:30:00Z","ending":"$ending","proof":"owner"}}"""

    /** A paired phone's matters, by its connector as it stands at each call. */
    private fun paired(life: FakeLife, test: suspend CoroutineScope.(Matters, FakeLife.Memory) -> Unit) {
        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        runBlocking { this.test(Matters({ store.held?.let { LifeAPI(client, it.pairingId) } }, this), store) }
    }

    /** The read right after is lost with it: whichever read comes back first says, and a later one still can. */
    @Test fun aLostAnswerIsSettledByALaterRead() = FakeLife().use { life ->
        paired(life) { matters, _ ->
            life.mcp = { exchange, _ -> exchange.answer(502) }
            matters.hold(ID, isHis = true)
            until("its end") { !matters.isChanging(ID) }
            assertTrue(matters.mayHaveGone(ID))
            assertNotNull(matters.problem(ID))
            life.mcp = null
            life.answer = { open }
            matters.read(ID)
            assertEquals(false, matters.mayHaveGone(ID))
            assertNotNull(matters.problem(ID))
            assertTrue("Life may still be at it", matters.isUnsettled(ID))
            life.answer = { his }
            matters.read(ID)
            assertNull(matters.problem(ID))
            assertEquals(false, matters.isUnsettled(ID))
        }
    }

    /** Life took it, and the page could not be read since: it never offers the old state's buttons. */
    @Test fun aChangeThatWentIsNotOfferedAgainUntilItIsRead() = FakeLife().use { life ->
        paired(life) { matters, _ ->
            life.answer = { open }
            matters.read(ID)
            life.mcp = { exchange, body ->
                if ("read_matter" in body) exchange.answer(502)
                else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\"done\":[]}"}]}}""")
            }
            matters.hold(ID, isHis = true)
            until("its end") { !matters.isChanging(ID) }
            assertTrue(matters.mayHaveGone(ID))
            assertNotNull(matters.problem(ID))
            life.mcp = null
            life.answer = { his }
            matters.read(ID)
            assertEquals(null to false, matters.problem(ID) to matters.isUnsettled(ID))
        }
    }

    @Test fun aReadStartedBeforeANewerOneSaysNothing() = FakeLife().use { life ->
        paired(life) { matters, _ ->
            val asked = AtomicInteger()
            val newerIsHere = CountDownLatch(1)
            life.answer = {
                if (asked.incrementAndGet() > 1) his else {
                    newerIsHere.hold()
                    open
                }
            }
            val older = launch { matters.read(ID) }
            until("the first read") { asked.get() == 1 }
            matters.read(ID)
            newerIsHere.countDown()
            older.join()
            assertEquals("owner", matters[ID]?.control)
        }
    }

    /** Paired with another computer, or unable to read its pairing, while a change is on its way. */
    @Test fun aChangeOnItsWaySaysNothingToTheNextPairingAndNeverStaysOpen() {
        FakeLife().use { life ->
            paired(life) { matters, store ->
                val hasPaired = CountDownLatch(1)
                val asked = AtomicInteger()
                life.answer = {
                    asked.incrementAndGet()
                    hasPaired.hold()
                    "Not done: it is closed."
                }
                matters.close(ID, isDropped = false)
                until("the call") { asked.get() == 1 }
                store.held = store.held!!.copy(pairingId = "another")
                matters.forget()
                hasPaired.countDown()
                coroutineContext.job.children.forEach { it.join() }
                assertNull(matters.problem(ID))
                assertNull(matters[ID])
                assertEquals(false, matters.isChanging(ID))
                assertEquals("not read for the last one either", 1, asked.get())
            }
        }
        FakeLife().use { life ->
            paired(life) { matters, store ->
                life.answer = {
                    store.held = null
                    "Not done: it is closed."
                }
                matters.close(ID, isDropped = false)
                until("its end") { !matters.isChanging(ID) }
                assertNotNull(matters.problem(ID))
            }
        }
    }

    @Test fun aRefOpensAPageOnlyWhenItNamesAMatter() {
        assertTrue(Matters.hasPage("matter_0123456789ab"))
        assertTrue(Matters.hasPage("entry_0123456789ab"))
        for (ref in listOf("matter_0123456789ab/thread", "person:ana", "obs_0123456789ab", "matter_x")) assertEquals(ref, false, Matters.hasPage(ref))
    }

    @Test fun aMatterStaysWhenItCannotBeReadAgainAndGoesWithItsPairing() = FakeLife().use { life ->
        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        val matters = Matters({ store.held?.let { LifeAPI(client, it.pairingId) } }, CoroutineScope(Dispatchers.Unconfined))
        val id = "matter_aaaaaaaaaaaa"
        runBlocking {
            life.answer = { fixture("read_matter") }
            assertNull(matters.read(id))
            life.mcp = { exchange, _ -> exchange.answer(502) }
            assertNotNull(matters.read(id))
            assertEquals("Mend Gran's watch", matters[id]?.name)
            life.mcp = null
            life.answer = {
                store.held = store.held!!.copy(pairingId = "another")
                fixture("read_matter")
            }
            matters.forget()
            matters.read(id)
            assertNull(matters[id])
        }
    }

    private companion object { const val ID = "matter_aaaaaaaaaaaa" }
}
