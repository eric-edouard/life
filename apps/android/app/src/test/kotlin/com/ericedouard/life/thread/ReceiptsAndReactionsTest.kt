package com.ericedouard.life.thread

import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.connector.AskResult
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MainSessionAct
import com.ericedouard.life.connector.MainSessionLine
import com.ericedouard.life.connector.WireEntry
import com.ericedouard.life.settings.InstructionsView
import java.io.File
import java.time.Instant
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

    /** A080 — Legacy `{changes, words}` receipt format decodes and re-encodes cleanly. */
    @Test fun memoryReceiptDecodesLegacyFormatAndRoundTrips() {
        val old = wireJson.decodeFromString<MemoryReceipt>("""{"words":["No ice"],"changes":["Updated your instructions"]}""")
        assertEquals(listOf("Updated your instructions", "No ice"), old.rows.map { it.title })
        assertEquals(
            listOf(null, MemoryReceipt.Destination.SavedWords("No ice", ref = null)),
            old.rows.map { it.destination },
        )
        assertEquals(old, wireJson.decodeFromString<MemoryReceipt>(wireJson.encodeToString(old)))

        val older = wireJson.decodeFromString<MemoryReceipt>("""{"words":["No ice"]}""")
        assertEquals(listOf("Saved to memory"), older.rows.map { it.detail })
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
        val facts = "Life forgets this and the facts it took from it."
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
        assertEquals("Life forgets this and the facts it took from it.\n1 matter goes with it.", asked.message)

        assertEquals(
            SavedLineAnswer.Removed,
            SavedLineAnswer.parse(fixture("delete_from_memory.saved_line_done.json"), LifeAPI.json),
        )
        assertEquals(
            SavedLineAnswer.Removed,
            SavedLineAnswer.parse("""{"at":"2026-11-18T10:00:00.000Z","todoError":"left"}""", LifeAPI.json),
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
                Result.success(SavedLineAnswer.Removed),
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
    }

    /** A080 — `MemoryReceipt.of` caps inline rows at 3 with the expected constant. */
    @Test fun inlineChangesCapMatchesIos() {
        assertEquals(3, MemoryReceipt.INLINE_CHANGES_CAP)
    }
}
