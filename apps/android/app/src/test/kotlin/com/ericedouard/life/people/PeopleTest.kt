package com.ericedouard.life.people

import com.ericedouard.life.answers.Party
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.personNow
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
        val people = People { store.held?.let { LifeAPI(client, it.pairingId) } }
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
}
