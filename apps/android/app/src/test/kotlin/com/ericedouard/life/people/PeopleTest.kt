package com.ericedouard.life.people

import com.ericedouard.life.connector.ReadCache
import com.ericedouard.life.answers.Party
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Life's real answers (`fixtures/wire/life/`, the iPhone's too), and what the phone keeps of them. */
class PeopleTest {
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name.json").readText()

    @Test fun readsAPersonsPage() {
        val ana = personNow(fixture("read_people_and_organizations_now"))!!
        assertEquals(Party("person:test-ana", "Test Ana", Party.Kind.PERSON, "baker, Test Bakery", Party.Picture("00000000000000000000000000000a01")), ana.party)
        val whatsApp = ana.reach.single()
        assertEquals(listOf("WhatsApp", "Ana B", "https://wa.me/33600000004"), listOf(whatsApp.label, whatsApp.accounts.single().title, whatsApp.accounts.single().open.url))
        assertNotNull(whatsApp.accounts.single().lastAt)
        assertTrue(ana.situation.single().markdown.startsWith("Ana bakes for Test Bakery"))
        assertTrue(ana.requestsForOwner.isNotEmpty())
    }

    @Test fun readsAnOrganizationWithItsPeople() {
        val bakery = personNow(fixture("read_people_and_organizations_organization"))!!
        assertEquals(Party.Kind.ORGANIZATION, bakery.party.kind)
        assertNull("no name on the app: its handle says it", bakery.reach.single().accounts.single().title)
        assertEquals("baker", bakery.people.single().line)
        fun left(until: String) = personNow("""{"ref":"person:x","name":"X","kind":"organization","people":[{"party":{"ref":"person:y","name":"Y","kind":"person"},"role":"Fitter","until":$until}]}""")!!.people.single().line
        // A year is a number, a day a string.
        assertEquals("Fitter · until 2025", left("2025"))
        assertEquals("Fitter · until 2025-03-01", left("\"2025-03-01\""))
    }

    @Test fun aRefOpensAPageOnlyWhenItNamesSomeone() {
        assertEquals("person:ana", People.pageOf("person:ana"))
        assertEquals("person:ana", People.pageOf("person:ana/now"))
        for (ref in listOf("person:", "person:ana/year/2024", "person:ana/latest", "project:move", "area:home", "matter_aaaaaaaaaaaa")) assertNull(ref, People.pageOf(ref))
    }

    @Test fun aPageStaysWhenItCannotBeReadAgainAndGoesWithItsPairing() = FakeLife().use { life ->
        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        val people = People(api = { store.held?.let { LifeAPI(client, it.pairingId) } })
        runBlocking {
            life.answer = { fixture("read_people_and_organizations_now") }
            assertNull(people.read("person:test-ana"))
            assertTrue("\"person:test-ana/now\"" in life.bodies.last())
            life.mcp = { exchange, _ -> exchange.answer(502) }
            assertNotNull(people.read("person:test-ana"))
            assertEquals("Test Ana", people["person:test-ana"]?.party?.name)
            life.mcp = null
            // Someone Life has no page for: its words are shown instead.
            life.answer = { "No one goes by that name." }
            assertFalse(people.hasNoPage("person:nobody"))
            assertNull(people.read("person:nobody"))
            assertTrue(people.hasNoPage("person:nobody"))
            // He pairs again while it is read: whom the last Life knew is not kept.
            life.answer = {
                store.held = store.held!!.copy(pairingId = "another")
                fixture("read_people_and_organizations_now")
            }
            people.forget()
            people.read("person:test-ana")
            assertNull(people["person:test-ana"])
            assertFalse(people.hasNoPage("person:test-ana"))
        }
    }

    @Test fun decodesReachPageAndToleratesExtraFields() {
        val decoded = reachPage(
            """
            {
              "reach": [
                {
                  "network": "whatsapp",
                  "label": "WhatsApp",
                  "accounts": [
                    { "handle": "+33600000004", "title": "Ana B", "open": { "url": "https://wa.me/33600000004" } }
                  ]
                }
              ],
              "next": "cursor_1",
              "extra": true
            }
            """.trimIndent(),
        )!!
        assertEquals("WhatsApp", decoded.reach.single().label)
        assertEquals("cursor_1", decoded.next)
        assertNull(reachPage("No channels known."))
    }

    @Test fun reachFastPathShortCircuitsAndClearsOnceNowArrives() = FakeLife().use { life ->
        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        val people = People(api = { store.held?.let { LifeAPI(client, it.pairingId) } })
        runBlocking {
            life.answer = {
                """{"reach":[{"network":"whatsapp","label":"WhatsApp","accounts":[{"handle":"+33600000004","open":{"url":"https://wa.me/33600000004"}}]}]}"""
            }
            assertNull(people.readReach("person:test-ana"))
            assertTrue("\"person:test-ana/reach\"" in life.bodies.last())
            assertEquals("WhatsApp", people.reach("person:test-ana").single().label)

            life.answer = { fixture("read_people_and_organizations_now") }
            assertNull(people.read("person:test-ana"))
            val callsBeforeShortCircuit = life.bodies.size
            assertNull(people.readReach("person:test-ana"))
            assertEquals(callsBeforeShortCircuit, life.bodies.size)
        }
    }

    @Test fun diskCacheHydratesNonHiddenPeopleSkipsHiddenAndPurgesOnlyPeople() = FakeLife().use { life ->
        val dir = kotlin.io.path.createTempDirectory("people-cache-test").toFile()
        try {
            val store = FakeLife.Memory(life.pair())
            val pairingId = store.held!!.pairingId
            val client = MCPClient(store)
            val cache = ReadCache(dir) { store.held?.pairingId }
            cache.write(pairingId, "design", """{"ok":true}""")

            var isHidden = false
            var showsHidden = false
            val people = People(
                api = { store.held?.let { LifeAPI(client, it.pairingId) } },
                cache = cache,
                showsHiddenInLife = { showsHidden },
                isPersonHidden = { isHidden && it == "person:secret" },
            )
            runBlocking {
                life.answer = { fixture("read_people_and_organizations_now") }
                assertNull(people.read("person:test-ana"))

                val restarted = People(
                    api = { store.held?.let { LifeAPI(client, it.pairingId) } },
                    cache = cache,
                )
                restarted.seedCached("person:test-ana")
                assertEquals("Test Ana", restarted["person:test-ana"]?.party?.name)

                // Hidden person is never written to or seeded from disk.
                isHidden = true
                assertNull(people.read("person:secret"))
                assertNull(cache.read(pairingId, People.cacheKey("person:secret")))
                cache.write(pairingId, People.cacheKey("person:secret"), fixture("read_people_and_organizations_now"))
                val hiddenRestart = People(
                    api = { store.held?.let { LifeAPI(client, it.pairingId) } },
                    cache = cache,
                    isPersonHidden = { it == "person:secret" },
                )
                hiddenRestart.seedCached("person:secret")
                assertNull(hiddenRestart["person:secret"])

                // Revealed mode never writes or seeds from disk.
                showsHidden = true
                assertNull(people.read("person:revealed"))
                assertNull(cache.read(pairingId, People.cacheKey("person:revealed")))
                val revealedRestart = People(
                    api = { store.held?.let { LifeAPI(client, it.pairingId) } },
                    cache = cache,
                    showsHiddenInLife = { true },
                )
                revealedRestart.seedCached("person:test-ana")
                assertNull(revealedRestart["person:test-ana"])

                // Unknown hidden-in-life state fails closed for both writes and reads.
                showsHidden = false
                val unknownHidden = People(
                    api = { store.held?.let { LifeAPI(client, it.pairingId) } },
                    cache = cache,
                    isHiddenKnown = { false },
                )
                assertNull(unknownHidden.read("person:unknown-hidden"))
                assertNull(cache.read(pairingId, People.cacheKey("person:unknown-hidden")))
                unknownHidden.seedCached("person:test-ana")
                assertNull(unknownHidden["person:test-ana"])

                // Canonical party.ref hidden check also blocks persistence even when queried by alias ref.
                val aliasHidden = People(
                    api = { store.held?.let { LifeAPI(client, it.pairingId) } },
                    cache = cache,
                    isPersonHidden = { it == "person:test-ana" },
                )
                assertNull(aliasHidden.read("person:alias-ana"))
                assertNull(cache.read(pairingId, People.cacheKey("person:alias-ana")))

                // forget() clears people memory + disk entries while keeping unrelated cache files.
                restarted.forget()
                assertNull(restarted["person:test-ana"])
                assertNull(cache.read(pairingId, People.cacheKey("person:test-ana")))
                assertEquals("""{"ok":true}""", cache.read(pairingId, "design"))
            }
        } finally {
            dir.deleteRecursively()
        }
    }
}
