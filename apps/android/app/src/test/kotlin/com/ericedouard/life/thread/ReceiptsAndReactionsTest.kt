package com.ericedouard.life.thread

import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.MemoryRecords
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.settings.InstructionsView
import java.io.File
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Pure JVM tests covering all T2a rules (A078, A079, A080, A259, A260) against shared fixtures. */
class ReceiptsAndReactionsTest {
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name").readText()

    private fun previewJson(
        confirm: String = "a",
        cards: Int = 0,
        matters: Int = 0,
        todos: Int = 0,
        copies: Int = 0,
        aloud: Boolean = false,
    ): String {
        fun ids(count: Int) = (0 until count).joinToString(",", "[", "]") { "\"x$it\"" }
        val retained = (0 until copies).joinToString(",", "[", "]") { "{\"id\":\"ins_$it\"}" }
        return """{"confirm":"$confirm","matters":${ids(matters)},"retained":$retained,"saidAloud":$aloud,"reaches":{"cards":${ids(cards)},"todoItems":${ids(todos)},"matters":["one that stays"]}}"""
    }

    /** A080 — `MemoryReceipt.of(acts)` filters to confirmed `done` acts with title/detail/destination. */
    @Test fun memoryReceiptMapsActsToTitlesDetailsAndDestinations() {
        assertTrue(MemoryReceipt(emptyList()).isEmpty)
        assertNull(MemoryReceipt.of(listOf(MainSessionAct.Done(), MainSessionAct.Setting, MainSessionAct.Fix)))

        val receipt = MemoryReceipt.of(
            listOf(
                MainSessionAct.Done(
                    savedWords = "No parcels at night",
                    what = "Instruction ended",
                    ref = "ins_000000000001",
                ),
                MainSessionAct.Done(
                    savedWords = "Window seat",
                    what = "Saved to memory",
                    ref = "msg:told-life|told-life:x",
                ),
                MainSessionAct.Done(
                    matter = "matter_000000000001",
                    what = "Opened matter \"Trip\"",
                    ref = "matter_000000000001",
                ),
                MainSessionAct.Done(what = "Added to-do \"Milk\""),
                MainSessionAct.Setting,
            ),
        )!!

        assertEquals(
            listOf("No parcels at night", "Window seat", "Opened matter \"Trip\"", "Added to-do \"Milk\""),
            receipt.rows.map { it.title },
        )
        assertEquals(listOf("Instruction ended", "Saved to memory", null, null), receipt.rows.map { it.detail })
        assertEquals(
            listOf(
                MemoryReceipt.Destination.Instruction("ins_000000000001"),
                MemoryReceipt.Destination.SavedWords("Window seat", ref = "msg:told-life|told-life:x"),
                MemoryReceipt.Destination.Record("matter_000000000001"),
                null,
            ),
            receipt.rows.map { it.destination },
        )
    }

    /** A080 — `MemoryReceipt` round-trips its `rows` format cleanly. */
    @Test fun memoryReceiptRoundTripsRows() {
        val receipt = MemoryReceipt(
            listOf(
                MemoryReceipt.Row(what = "Updated your instructions"),
                MemoryReceipt.Row(what = "Saved to memory", savedWords = "No ice"),
            ),
        )
        assertEquals(receipt, wireJson.decodeFromString<MemoryReceipt>(wireJson.encodeToString(receipt)))
    }

    /** A080 — `InstructionsView.inForce(forId)` follows `restoreTarget` chain and returns null for ended/deleted. */
    @Test fun instructionsViewInForceFollowsReplacementChain() {
        fun line(id: String, extra: String = "") =
            """{"id":"$id","scope":"all","label":"x","text":"t","said":"t","at":"2026-11-18T10:00:00Z"$extra}"""
        val json = """
            {"groups":[{"lines":[${line("c")}]}],"history":[
            ${line("b", ""","restoreTarget":"c"""")},
            ${line("a", ""","restoreTarget":"c"""")},
            ${line("ended", ""","until":"2026-11-18T10:00:00Z","restoreTarget":"ended"""")}]}
        """.trimIndent()
        val view = LifeAPI.json.decodeFromString<InstructionsView>(json)
        assertEquals(listOf("c", "c", "c"), listOf("a", "b", "c").map { view.inForce(it)?.id })
        assertNull(view.inForce("ended"))
        assertNull(view.inForce("deleted"))
    }

    /** A078, A079, A080 — `ask_life.json` shared fixture parses reaction line, reply acts, and reply reaction. */
    @Test fun askLifeFixtureParsesReactionLineReplyActsAndReaction() {
        val events = wireJson.parseToJsonElement(fixture("ask_life.json")) as JsonArray
        val lines = events.mapNotNull { MainSessionLine.parse(it.toString()) }
        assertTrue(lines.any { it == MainSessionLine.Reaction("👀") })

        val answerObj = events.last().jsonObject["answer"]!!
        val result = AskResult.parse(answerObj.toString()) as AskResult.Reply
        assertEquals(1, result.entry)
        assertEquals("👍", result.reaction)
        assertTrue(result.acts.any { it is MainSessionAct.Done && it.matter == "mat_000000000001" })
        assertTrue(result.acts.any { it is MainSessionAct.Setting })
    }

    /** A078, A079 — Reaction enum, rating options, WireEntry projection, and same-emoji toggle. */
    @Test fun reactionsDecodeAndToggleCleanly() {
        assertEquals(listOf("👎", "👍", "🤩"), Reaction.rating.map { it.raw })
        assertEquals(Reaction.HANDED_ON, Reaction.fromRaw("👀"))
        assertNull(Reaction.fromRaw("❓"))

        assertEquals("👍", toggleOwnerReaction(current = null, tapped = "👍"))
        assertNull(toggleOwnerReaction(current = "👍", tapped = "👍"))
        assertEquals("👎", toggleOwnerReaction(current = "👍", tapped = "👎"))

        val entry = WireEntry(
            id = 42,
            at = Instant.ofEpochSecond(1_700_000_000L),
            words = "Find me a plumber",
            answer = "On it.",
            reactions = listOf(
                WireEntry.Reaction(by = "life", with = "👀"),
                WireEntry.Reaction(by = "owner", with = "👍"),
                WireEntry.Reaction(by = "owner", with = "🤩"),
            ),
        )
        assertEquals("👀", entry.lifeReaction)
        assertEquals("🤩", entry.ownerReaction)
        val projected = ThreadEntry.of(entry, "entry-42")
        assertEquals("👀", projected.lifeReaction)
        assertEquals("🤩", projected.ownerReaction)
    }

    /** A260 — `SavedLinePreview.message` matches exact iOS copy for singular/plural, aloud, and retained copies. */
    @Test fun savedLinePreviewMessageMatchesExactWording() {
        val facts = "Life hides this line and the facts it learned from it. History and backups keep copies. Restoring an older backup can bring it back."
        assertEquals("Remove this from memory?", SavedLinePreview.TITLE)

        val plain = (SavedLineAnswer.parse(previewJson(), LifeAPI.json) as SavedLineAnswer.Asks).preview
        assertEquals(facts, plain.message)

        val full = (SavedLineAnswer.parse(
            previewJson(cards = 2, matters = 1, todos = 1, copies = 1, aloud = true),
            LifeAPI.json,
        ) as SavedLineAnswer.Asks).preview
        assertEquals(
            """
            $facts
            You said this aloud. The recording stays, so Life can still learn from it.
            This also withdraws 2 cards.
            1 matter goes with it.
            1 to-do goes with it.
            Your chat or instructions still contain these words.
            """.trimIndent(),
            full.message,
        )

        val plural = (SavedLineAnswer.parse(previewJson(cards = 1, matters = 2, todos = 3), LifeAPI.json) as SavedLineAnswer.Asks).preview
        assertEquals(
            """
            $facts
            This also withdraws 1 card.
            2 matters go with it.
            3 to-dos go with it.
            """.trimIndent(),
            plural.message,
        )
    }

    /** A260 — Shared `delete_from_memory.saved_line*.json` fixtures decode cleanly and reject empty objects. */
    @Test fun savedLineFixturesDecodeCleanly() {
        val preview = SavedLineAnswer.parse(fixture("delete_from_memory.saved_line.json"), LifeAPI.json)
        assertTrue(preview is SavedLineAnswer.Asks)
        val asked = (preview as SavedLineAnswer.Asks).preview
        assertEquals("0123456789abcdef", asked.confirm)
        assertEquals("Life hides this line and the facts it learned from it. History and backups keep copies. Restoring an older backup can bring it back.\n1 matter goes with it.", asked.message)

        assertEquals(
            SavedLineAnswer.Removed(),
            SavedLineAnswer.parse(fixture("delete_from_memory.saved_line_done.json"), LifeAPI.json),
        )
        assertEquals(
            SavedLineAnswer.Removed(todosLeft = 2),
            SavedLineAnswer.parse("""{"at":"2026-11-18T10:00:00.000Z","todosLeft":2,"todoError":"left"}""", LifeAPI.json),
        )
        try {
            SavedLineAnswer.parse("{}", LifeAPI.json)
            fail("Expected error on empty object")
        } catch (_: IllegalArgumentException) {
            // expected
        }
    }

    /** A260 — `SavedLineRemoval` handles preview→confirm, changed digest re-ask, and `already_removed` idempotence. */
    @Test fun savedLineRemovalStateMachine() = runBlocking {
        val first = (SavedLineAnswer.parse(previewJson("a"), LifeAPI.json) as SavedLineAnswer.Asks).preview
        val second = (SavedLineAnswer.parse(previewJson("b", cards = 1), LifeAPI.json) as SavedLineAnswer.Asks).preview

        // Preview read once, then changed set asks again, then second confirm removes.
        val confirms = mutableListOf<String?>()
        val script = ArrayDeque<Result<SavedLineAnswer>>(
            listOf(
                Result.success(SavedLineAnswer.Asks(first)),
                Result.success(SavedLineAnswer.Asks(second)),
                Result.success(SavedLineAnswer.Removed()),
            ),
        )
        val removal = SavedLineRemoval { confirm ->
            confirms += confirm
            script.removeFirst().getOrThrow()
        }
        removal.read()
        removal.read()
        assertEquals(SavedLineRemoval.Phase.Open, removal.phase)
        assertEquals(first, removal.preview)
        assertTrue(removal.remove(first))
        assertEquals(SavedLineRemoval.Phase.Open, removal.phase)
        assertEquals(second, removal.preview)
        assertFalse(removal.remove(second))
        assertEquals(SavedLineRemoval.Phase.Removed, removal.phase)
        assertEquals(listOf(null, "a", "b"), confirms)

        // To-dos his list app kept are counted, and said in words.
        val leftScript = ArrayDeque(listOf(SavedLineAnswer.Asks(first), SavedLineAnswer.Removed(todosLeft = 2)))
        val left = SavedLineRemoval { leftScript.removeFirst() }
        left.read()
        assertFalse(left.remove(first))
        assertEquals(SavedLineRemoval.Phase.Removed, left.phase)
        assertEquals(2, left.todosLeft)
        assertEquals("Removed from memory. 2 to-dos may still be on your list. Check there.", SavedLineAnswer.leftWords(2))
        assertEquals("Removed from memory. 1 to-do may still be on your list. Check there.", SavedLineAnswer.leftWords(1))

        // Already removed on initial read sets AlreadyRemoved.
        val alreadyGone = SavedLineRemoval {
            throw LifeError.Refused(LifeError.ALREADY_REMOVED, isAlreadyRemoved = true)
        }
        alreadyGone.read()
        assertEquals(SavedLineRemoval.Phase.AlreadyRemoved, alreadyGone.phase)
        assertNull(alreadyGone.failure)

        // Lost answer on confirm followed by already_removed treats removal as done.
        val lostScript = ArrayDeque<Result<SavedLineAnswer>>(
            listOf(
                Result.success(SavedLineAnswer.Asks(first)),
                Result.failure(LifeError.Unreachable),
                Result.failure(LifeError.Refused(LifeError.ALREADY_REMOVED, isAlreadyRemoved = true)),
            ),
        )
        val retried = SavedLineRemoval { lostScript.removeFirst().getOrThrow() }
        retried.read()
        assertFalse(retried.remove(first))
        assertEquals(SavedLineRemoval.Phase.Open, retried.phase)
        assertNotNull(retried.failure)
        assertFalse(retried.remove(first))
        assertEquals(SavedLineRemoval.Phase.Removed, retried.phase)
        assertNull(retried.failure)
        assertEquals(0, retried.todosLeft)

        // What became of its to-dos was in the lost answer: he is told to look.
        val withTodos = (SavedLineAnswer.parse(previewJson("a", todos = 2), LifeAPI.json) as SavedLineAnswer.Asks).preview
        val unknownScript = ArrayDeque<Result<SavedLineAnswer>>(
            listOf(
                Result.success(SavedLineAnswer.Asks(withTodos)),
                Result.failure(LifeError.Unreachable),
                Result.failure(LifeError.Refused(LifeError.ALREADY_REMOVED, isAlreadyRemoved = true)),
            ),
        )
        val unknown = SavedLineRemoval { unknownScript.removeFirst().getOrThrow() }
        unknown.read()
        assertFalse(unknown.remove(withTodos))
        assertEquals(0, unknown.todosLeft)
        assertFalse(unknown.remove(withTodos))
        assertEquals(2, unknown.todosLeft)
    }

    /** A080 — `MemoryReceipt.of` caps inline rows at 3 with the expected constant. */
    @Test fun inlineChangesCapMatchesIos() {
        assertEquals(3, MemoryReceipt.INLINE_CHANGES_CAP)
    }

    /** Astra P1 #1 — `createSavedLineRemoval` rejects a pairing change between preview and confirm. */
    @Test fun savedLineRemovalRejectsPairingChangeBetweenPreviewAndConfirm() = runBlocking {
        FakeLife().use { life ->
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            val originPairing = creds.held!!.pairingId
            val preview = (SavedLineAnswer.parse(previewJson("digest-1"), LifeAPI.json) as SavedLineAnswer.Asks).preview
            val calls = mutableListOf<Pair<String, String?>>()

            val removal = createSavedLineRemoval(
                apiProvider = { creds.held?.let { LifeAPI(client, it.pairingId) } },
                originPairingId = originPairing,
                lineRef = "msg:told-life|told-life:1",
                said = "Remember this",
                call = { api, _, _, confirm ->
                    calls += api.pairingId to confirm
                    if (confirm == null) SavedLineAnswer.Asks(preview) else SavedLineAnswer.Removed()
                },
            )

            removal.read()
            assertEquals(preview, removal.preview)
            assertEquals(listOf(originPairing to null), calls)

            // Re-pair before confirming: confirm MUST NOT be sent to the new pairing!
            creds.held = creds.held!!.copy(pairingId = "other-pairing")
            assertFalse(removal.remove(preview))
            assertEquals(SavedLineRemoval.Phase.Open, removal.phase)
            assertEquals(LifeError.NotPaired.reason, removal.failure)
            assertEquals(1, calls.size)
        }
    }

    /** Astra P1 #2, P2 #3 & P2 #4 — `ThreadModel.react` rejects pairing change, rolls back failures, and works on late replies. */
    @Test fun reactRejectsPairingChangeRollsBackOnFailureAndWorksOnLateReply() = runBlocking {
        FakeLife().use { life ->
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            val dir = kotlin.io.path.createTempDirectory().toFile()
            val reads = com.ericedouard.life.connector.ReadCache(dir) { creds.held?.pairingId }
            val records = MemoryRecords()
            var reactShouldFail = false
            var reactCalls = 0
            val latePage = ThreadKit.pageOf(
                ThreadKit.asked(1, "Find me a plumber", answer = "Looking."),
                ThreadKit.entry(2, minutes = 5, more = """"follows":1,"answer":"Found one."""" + ""),
            )
            life.mcp = { exchange, body ->
                if (body.contains("\"ask_life\"")) {
                    reactCalls += 1
                    val payload = when {
                        reactShouldFail && reactCalls == 1 -> """{"done":false,"why":"No entry 2 to react to."}"""
                        reactShouldFail -> """{"kind":"error","what":"Run agents is off","code":"agent_service_off"}"""
                        else -> """{"done":true}"""
                    }
                    exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":${wireJson.encodeToString(payload)}}]}}""")
                } else {
                    val pageJson = if (reactCalls > 0 && !reactShouldFail) {
                        ThreadKit.pageOf(
                            ThreadKit.asked(1, "Find me a plumber", answer = "Looking."),
                            ThreadKit.entry(2, minutes = 5, more = """"follows":1,"answer":"Found one.","reactions":[{"by":"owner","with":"👍"}]""" + ""),
                        )
                    } else latePage
                    exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":${wireJson.encodeToString(pageJson)}}]}}""")
                }
            }
            val job = Job()
            val scope = CoroutineScope(coroutineContext + job)
            try {
                val answers = Answers({ _, _, _, _ -> error("none") }, MemoryRecords(), { creds.held?.pairingId }, scope, { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled })
                val model = ThreadModel({ creds.held?.let { LifeAPI(client, it.pairingId) } }, answers, scope, records, reads)
                assertTrue(model.refresh())

                val lateRowId = model.timeline.lines.filterIsInstance<ThreadTimeline.Line.Turn>().first { it.origin != null }.entry.id

                // 1a. Refusal JSON (`done: false`) on late reply rolls back optimistic reaction.
                reactShouldFail = true
                model.react(lateRowId, "👍")
                ThreadKit.until("refused react settles") { reactCalls == 1 }
                ThreadKit.until("reaction rolled back on done:false") {
                    model.timeline.lines.filterIsInstance<ThreadTimeline.Line.Turn>().first { it.entry.id == lateRowId }.entry.ownerReaction == null
                }

                // 1b. Agent-service error JSON rolls back optimistic reaction.
                model.react(lateRowId, "👍")
                ThreadKit.until("error react settles") { reactCalls == 2 }
                ThreadKit.until("reaction rolled back on error payload") {
                    model.timeline.lines.filterIsInstance<ThreadTimeline.Line.Turn>().first { it.entry.id == lateRowId }.entry.ownerReaction == null
                }

                // 2. Successful reaction (`done: true`) on late reply persists and reconciles with authoritative refresh.
                reactShouldFail = false
                model.react(lateRowId, "👍")
                ThreadKit.until("succeeded react reconciled") {
                    reactCalls == 3 &&
                        model.timeline.lines.filterIsInstance<ThreadTimeline.Line.Turn>().first { it.entry.id == lateRowId }.entry.ownerReaction == "👍"
                }

                // 3. Pairing change before react() sends nothing.
                creds.held = creds.held!!.copy(pairingId = "new-pairing")
                model.react(lateRowId, "👎")
                kotlinx.coroutines.delay(50)
                assertEquals("Pairing change must not send reaction for previous pairing", 3, reactCalls)
            } finally {
                job.cancel()
                dir.deleteRecursively()
            }
        }
    }

    /** "That was me" on a refused wake names its entry, and the request it releases is read when it arrives. */
    @Test fun confirmedWakeGoesWithItsEntryAndItsRequestArrives() = runBlocking {
        FakeLife().use { life ->
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            val dir = kotlin.io.path.createTempDirectory().toFile()
            val reads = com.ericedouard.life.connector.ReadCache(dir) { creds.held?.pairingId }
            val asks = java.util.concurrent.CopyOnWriteArrayList<String>()
            life.mcp = { exchange, body ->
                val text = if (body.contains("\"ask_life\"")) {
                    asks += body
                    """{"state":"added","reason":null}"""
                } else if (asks.isEmpty()) {
                    ThreadKit.pageOf(ThreadKit.asked(1, "", answer = "Not recognized."))
                } else {
                    ThreadKit.pageOf(ThreadKit.asked(1, "", answer = "Not recognized."), ThreadKit.asked(2, "Book the dentist", answer = "Booked."))
                }
                exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":${wireJson.encodeToString(text)}}]}}""")
            }
            val job = Job()
            val scope = CoroutineScope(coroutineContext + job)
            try {
                val answers = Answers({ _, _, _, _ -> error("none") }, MemoryRecords(), { creds.held?.pairingId }, scope, { OwnerCheck.Outcome.NotPassed("") }, { HostUnlock.Outcome.Cancelled })
                val model = ThreadModel({ creds.held?.let { LifeAPI(client, it.pairingId) } }, answers, scope, MemoryRecords(), reads)
                assertTrue(model.refresh())
                assertTrue(model.confirmVoice(model.entries.first { it.entry == 1 }.id, 1.5, 4.0))
                assertEquals(1, asks.size)
                assertTrue(asks[0], asks[0].contains(""""confirmVoice":{"entry":1,"start":1.5,"end":4.0}"""))
                ThreadKit.until("its request arrived") { model.entries.any { it.entry == 2 } }
            } finally {
                job.cancel()
                dir.deleteRecursively()
            }
        }
    }

    /** Astra P2 #5 — `showsLife` returns true for a settled response that carries only a non-empty receipt. */
    @Test fun showsLifeReturnsTrueForReceiptOnlySettledEntry() {
        val receipt = MemoryReceipt(listOf(MemoryReceipt.Row(what = "Saved to memory", savedWords = "Window seat")))
        val entry = ThreadEntry(
            id = "entry-7",
            at = Instant.ofEpochSecond(1_700_000_000L),
            phase = ThreadEntry.Phase.Answered,
            words = "Remember window seat",
            entry = 7,
            answer = "",
            memoryReceipt = receipt,
        )
        val turn = ThreadTimeline.of(listOf(entry), emptyList(), emptyList(), ZoneId.of("UTC"))
            .lines.single() as ThreadTimeline.Line.Turn
        assertTrue(turn.showsLife(live = null, isWorking = false))
    }
}
