package com.ericedouard.life.matters

import com.ericedouard.life.answers.clock24
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.files.ThreadFile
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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger

/** Life's real answers (`fixtures/wire/life/`, the iPhone's too), `matterBriefing`, History, and what a matter's page says. */
class MatterTest {
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name.json").readText()
    private fun matter(json: String): Matter = LifeAPI.json.decodeFromString(json)
    private fun made(more: String) = matter("""{"id":"matter_aaaaaaaaaaaa","name":"Move Rowan’s piano to the new flat","status":"moving",$more}""")
    private val now = Instant.parse("2026-12-25T08:00:00Z")

    @Test fun readsAMatterAndItsBriefingAsLifeSendsThem() {
        val watch = matter(fixture("read_matter"))
        assertEquals("Mend Gran's watch", watch.name)
        assertEquals("The shop's quote is all that's missing.", watch.headline)
        assertEquals(listOf("The quote" to "2026-10-16", "A new strap" to null), watch.openParts.map { it.title to it.date })
        assertEquals("The shop's quote", watch.watch?.expects)
        assertEquals(5, watch.requestsForOwner.size)
        assertEquals(listOf(false, true), watch.steps.map { it.ending != null })
        assertNull("idle, and no agent holds it", watch.worker)
    }

    /** One only a card names has no record: open, Life's, no worker. */
    @Test fun readsAMatterLifeHoldsNoRecordOf() {
        val found = matter(fixture("read_matter_found"))
        assertNull(found.matterBriefing)
        assertNull(found.worker)
        assertNull(found.closed)
        assertNull(found.quietLine(clock24))
    }

    @Test fun decodesTheBriefingWithAndWithoutHeadlineAndToleratesMalformedPayloads() {
        val full = made(
            """
            "matterBriefing":{
              "headline":"One call and one yes, before the lift closes on 30 December.",
              "parts":[
                {"title":"Lift booking","text":"The building holds it for you until that evening.","date":"2026-12-30"},
                {"title":"Tuning","text":"Avery has not said which week suits.","date":null}
              ]
            },
            "requestsForOwner":[{"ref":"dec_1","title":"Call the movers before noon"},{"ref":"dec_2","title":"Send Avery the lift times"}]
            """.trimIndent(),
        )
        assertEquals("One call and one yes, before the lift closes on 30 December.", full.headline)
        assertEquals(2, full.openParts.size)
        assertEquals("2026-12-30", full.openParts[0].date)
        assertNull(full.openParts[1].date)
        assertEquals("Also open", full.openPartsHeading)
        assertEquals(listOf("dec_1", "dec_2"), full.requestsForOwner.map { it.ref })

        // Headline absent once open requests changed: parts stay, name takes headline's place.
        val noHeadline = made(
            """
            "matterBriefing":{
              "parts":[{"title":"Fitter’s visit","text":"Booked for the morning.","date":"2026-12-31"}]
            },
            "requestsForOwner":[]
            """.trimIndent(),
        )
        assertNull(noHeadline.headline)
        assertEquals(1, noHeadline.openParts.size)
        assertEquals("Still open", noHeadline.openPartsHeading)

        // Completely malformed matterBriefing never fails the whole Matter decode.
        for (bad in listOf(
            """"matterBriefing":"oops"""",
            """"matterBriefing":42""",
            """"matterBriefing":[]""",
            """"matterBriefing":{"headline":123,"parts":[]}""",
        )) {
            val decoded = made(bad)
            assertEquals("Move Rowan’s piano to the new flat", decoded.name)
            assertNull("malformed should decode null: $bad", decoded.matterBriefing)
        }

        // Single malformed item in parts is skipped individually, preserving headline, valid sibling parts, and visual.
        val partialBadParts = made(
            """
            "matterBriefing":{
              "headline":"One call before Friday.",
              "parts":[
                {"text":"missing title"},
                "not-an-object",
                {"title":"Bad date","text":"Skipped","date":99},
                {"title":"Lift booking","text":"Held until evening.","date":"2026-12-30"}
              ]
            },
            "visual":{"html":"<p>ok</p>","fallback":"fallback text","title":"Status"}
            """.trimIndent(),
        )
        assertEquals("One call before Friday.", partialBadParts.headline)
        assertEquals(1, partialBadParts.openParts.size)
        assertEquals("Lift booking", partialBadParts.openParts.single().title)
        assertEquals("2026-12-30", partialBadParts.openParts.single().date)
        assertNotNull(partialBadParts.activeVisual)

        val badPartsArray = made(""""matterBriefing":{"headline":"Ok","parts":"not-an-array"}""")
        assertEquals("Ok", badPartsArray.headline)
        assertTrue(badPartsArray.openParts.isEmpty())
    }

    @Test fun decodesFullRequestsForOwnerCachesMatterChecksAndGatesClosedInstructions() = FakeLife().use { life ->
        val watch = matter(fixture("read_matter"))
        assertEquals(5, watch.requestsForOwner.size)
        assertEquals(5, watch.requestCards.size)
        val firstCard = watch.requestCards.first()
        assertEquals(watch.requestsForOwner.first().ref, firstCard.ref)
        assertNotNull(firstCard.draft)

        // Closed matters and blank-id matters hide Instructions in the overflow menu.
        assertTrue(watch.showsInstructionsInMenu)
        assertEquals(listOf("matter:${watch.id}"), watch.instructionSubject?.own)
        assertFalse(made(""""lifecycle":"closed"""").showsInstructionsInMenu)
        assertFalse(matter("""{"id":" ","name":"Blank","status":"moving"}""").showsInstructionsInMenu)

        // Matters.read populates matterChecks so askOnAMatter resolves matter-only checks and clears on forget/update.
        paired(life) { matters, _ ->
            life.answer = { fixture("read_matter") }
            assertNull(matters.read(ID))
            val resolved = matters.askOnAMatter(firstCard.ref)
            assertNotNull(resolved)
            assertEquals(firstCard.ref, resolved?.ref)
            assertTrue(resolved?.isAnswerable == true)
            assertNotNull(resolved?.card?.draft)

            // Subsequent read without that request evicts it from matterChecks.
            life.answer = { open }
            assertNull(matters.read(ID))
            assertNull(matters.askOnAMatter(firstCard.ref))

            // forget() clears matterChecks.
            life.answer = { fixture("read_matter") }
            assertNull(matters.read(ID))
            assertNotNull(matters.askOnAMatter(firstCard.ref))
            matters.forget()
            assertNull(matters.askOnAMatter(firstCard.ref))
        }
    }

    @Test fun branchNamePromptTitleSituationAndIdsNeverReachPageOrHistoryWords() {
        val secretBranch = "feat/rowan-piano-secret-branch"
        val secretPromptTitle = "AGENT_PROMPT_TITLE_CHECK_MOVERS"
        val secretNotes = "Called tool read_chat_history for dec_998877665544"
        val secretSituation = "Internal agent notes with dec_112233445566 and tool_call"
        val basePayload = """
            "situation":[{"markdown":"$secretSituation","cites":[]}],
            "work":{"agent":"agt_secret_99","lease":"running","lastResult":"$secretNotes"},
            "agents":[{"id":"agt_secret_99","title":"$secretPromptTitle","name":"Mover helper","notes":"$secretNotes","outcome":"$secretNotes","branch":"$secretBranch","link":"https://agents.example/1"}],
            "steps":[{"ref":"obs_000000000001","day":"2026-12-24","text":"Lift booked"}],
            "requestsForOwner":[{"ref":"dec_1","title":"Call the movers before noon"}]
        """.trimIndent()

        for (withText in listOf(false, true)) {
            val extra = if (withText) {
                """$basePayload,"matterBriefing":{"headline":"One call before 30 December.","parts":[{"title":"Tuning","text":"Avery has not said which week suits.","date":null}]}"""
            } else {
                basePayload
            }
            val m = made(extra)
            val history = m.historyEntries(emptyList(), clock24, now)
            val allWords = buildList {
                add(m.name)
                m.headline?.let(::add)
                m.quietLine(clock24)?.words?.let(::add)
                m.openParts.forEach { add(it.title); add(it.text); add(it.spoken()) }
                history.forEach { item ->
                    when (item) {
                        is MatterHistoryEntry.ClosedEntry -> add(item.closed.ending)
                        is MatterHistoryEntry.WatchEntry -> { add(item.watch.expects); item.detail?.let(::add) }
                        is MatterHistoryEntry.WorkerEntry -> { add(item.name); add(item.stands); item.link?.let(::add) }
                        is MatterHistoryEntry.AskEntry -> add(item.title)
                        is MatterHistoryEntry.ToldEntry -> { add(item.told.words); add(item.detail) }
                        is MatterHistoryEntry.StepEntry -> { add(item.step.text); item.step.said?.let(::add); item.step.detail?.let(::add) }
                        is MatterHistoryEntry.SourceEntry -> { item.source.quote?.let(::add); add(item.about) }
                    }
                }
            }.joinToString("\n")

            assertFalse("branch leaked (withText=$withText)", secretBranch in allWords)
            assertFalse("prompt title leaked (withText=$withText)", secretPromptTitle in allWords)
            assertFalse("notes leaked (withText=$withText)", secretNotes in allWords)
            assertFalse("situation leaked (withText=$withText)", secretSituation in allWords)
            assertFalse("agent id leaked (withText=$withText)", "agt_secret_99" in allWords)
            assertFalse("dec id leaked (withText=$withText)", "dec_998877665544" in allWords)
            assertEquals("every pending request is listed", listOf("dec_1"), m.requestsForOwner.map { it.ref })
        }
    }

    @Test fun quietLineAndClosingMarkDoneMatchPlanWords() {
        val plain = made(""""control":"life"""")
        assertNull(plain.quietLine(clock24))
        assertEquals("Hidden in Life", plain.quietLine(clock24, isHidden = true)?.words)
        assertEquals("Saving…", plain.quietLine(clock24, isChanging = true)?.words)
        assertEquals(
            "Timed out. It may have gone through. This page says so once your computer answers.",
            plain.quietLine(clock24, mayHaveGone = true, problem = "Timed out.")?.words,
        )
        assertEquals("You’re handling this", made(""""control":"owner"""").quietLine(clock24)?.words)

        val closingNoReq = made(""""lifecycle":"closing","requestsForOwner":[]""")
        assertTrue(closingNoReq.showsClosingMarkDone)
        assertEquals("Life thinks this is done", closingNoReq.quietLine(clock24)?.words)

        val closingWithReq = made(""""lifecycle":"closing","requestsForOwner":[{"ref":"dec_1","title":"Confirm"}]""")
        assertFalse(closingWithReq.showsClosingMarkDone)

        val done = made(""""lifecycle":"closed","closed":{"at":"2026-12-24T09:00:00Z","ending":"done","proof":"owner"}""")
        assertEquals("Done · 24 December", done.quietLine(clock24)?.words)
        assertNull(done.headline)
        assertTrue(done.openParts.isEmpty())

        val dropped = made(""""lifecycle":"closed","closed":{"at":"2026-12-24T09:00:00Z","ending":"dropped","proof":"owner"}""")
        assertEquals("Dropped · 24 December", dropped.quietLine(clock24)?.words)
    }

    @Test fun saysHowItsWorkerStandsAndValidatesLinks() {
        fun working(lease: String, control: String = "life", link: String = "https://agents.example/1", statusSince: String? = null) = made(
            """"control":"$control","work":{"agent":"agt_1","lease":"$lease"},"agents":[{"id":"agt_1","title":"Mend the gate +2 · since 10 Dec","name":null,"link":"$link"${statusSince?.let { ""","statusSince":"$it"""" }.orEmpty()}}]""",
        )
        assertEquals("Mend the gate +2 · since 10 Dec", working("running").worker?.shownName)
        assertEquals("Working now", working("running").workerStands)
        assertEquals("Stopped", working("parked").workerStands)
        assertEquals("Between turns", working("newer").workerStands)
        assertEquals("Paused while you’re handling it", working("running", control = "owner").workerStands)
        assertEquals("https://agents.example/1", working("idle").worker?.page)
        for (link in listOf("intent://x", "file:///etc/hosts", "javascript:alert(1)")) assertNull(link, working("idle", link = link).worker?.page)

        val dated = working("running", statusSince = "2026-12-23T10:15:00Z")
        val workerEntry = dated.historyEntries(emptyList(), clock24, now).filterIsInstance<MatterHistoryEntry.WorkerEntry>().single()
        assertEquals(java.time.Instant.parse("2026-12-23T10:15:00Z"), workerEntry.sortAt)
        assertEquals(java.time.LocalDate.of(2026, 12, 23), workerEntry.date)
        assertEquals("23", workerEntry.day?.number)
    }

    @Test fun hisWordsShowUntilItsRecordHoldsThem() {
        val told = made(""""told":[{"at":"2026-12-20T08:00:00Z","words":"Go on","kind":"ask"},{"at":"2026-12-25T07:59:00Z","words":"Call the movers","kind":"redraft"}]""")
        fun ask(words: String, matter: String? = told.id) = ThreadEntry(words, now, Phase.Waiting, words = words, matter = matter)
        val asks = told.newAsks(listOf(ask("Call the movers"), ask("Go on"), ask("Elsewhere", matter = null), ask("Another", matter = "matter_bbbbbbbbbbbb")))
        assertEquals("said again days later, it is a new ask", listOf("Go on"), asks.map { it.words })
        assertEquals("Goes when your computer is back", asks.single().standing { "Goes when your computer is back" })
        // History includes newAsks immediately, newest first.
        val history = told.historyEntries(asks, clock24, now)
        assertTrue(history.first() is MatterHistoryEntry.AskEntry)

        // History quotes name channels as every screen does ("WhatsApp", "Mail") with time only, never raw ISO dates.
        val withSources = made(
            """
            "sources":[
              {"at":"2026-12-24T13:30:00Z","ref":"msg:wa|1","channel":"whatsapp","quote":"Lift is yours"},
              {"at":"2026-12-24T09:15:00Z","ref":"msg:gm|1","channel":"gmail","quote":"Confirmed"}
            ]
            """.trimIndent(),
        )
        val sourceEntries = withSources.historyEntries(emptyList(), clock24, now).filterIsInstance<MatterHistoryEntry.SourceEntry>()
        assertEquals(listOf("WhatsApp · 13:30", "Mail · 09:15"), sourceEntries.map { it.about })
    }

    /** Life records it with no words: no empty bubble, and it goes on showing by its files. */
    @Test fun anAskOfFilesAloneShowsByItsFiles() {
        val matter = made(""""told":[{"at":"2026-12-25T08:00:00Z","words":" ","kind":"ask"}]""")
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
        val (matters, sent) = changing(his, done) { hold(ID, isHis = true); hold(ID, isHis = true) }
        assertEquals(listOf(mapOf("matter" to ID, "kind" to "matter-holder", "holder" to "owner")), sent)
        assertEquals("owner" to null, matters[ID]?.control to matters.problem(ID))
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
        assertNotNull(changing(closed("done"), says = null) { close(ID, isDropped = true) }.first.problem(ID))
        assertNull(changing(closed("dropped"), says = null) { close(ID, isDropped = true) }.first.problem(ID))
    }

    private fun closed(ending: String) =
        """{"id":"$ID","name":"M","status":"done","lifecycle":"closed","closed":{"at":"2026-12-24T06:30:00Z","ending":"$ending","proof":"owner"}}"""

    private fun paired(life: FakeLife, test: suspend CoroutineScope.(Matters, FakeLife.Memory) -> Unit) {
        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        runBlocking { this.test(Matters({ store.held?.let { LifeAPI(client, it.pairingId) } }, this), store) }
    }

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
