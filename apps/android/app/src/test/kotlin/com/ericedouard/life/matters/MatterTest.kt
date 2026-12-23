package com.ericedouard.life.matters

import com.ericedouard.life.answers.clock24
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.Matter
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant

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

    @Test fun aRefOpensAPageOnlyWhenItNamesAMatter() {
        assertTrue(Matters.hasPage("matter_0123456789ab"))
        assertTrue(Matters.hasPage("entry_0123456789ab"))
        for (ref in listOf("matter_0123456789ab/thread", "person:ana", "obs_0123456789ab", "matter_x")) assertEquals(ref, false, Matters.hasPage(ref))
    }

    @Test fun aMatterStaysWhenItCannotBeReadAgainAndGoesWithItsPairing() = FakeLife().use { life ->
        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        val matters = Matters { store.held?.let { LifeAPI(client, it.pairingId) } }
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
}
