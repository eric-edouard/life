package com.ericedouard.life.shell

import com.ericedouard.life.pairing.WaitingLink

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.screenLinkPage
import com.ericedouard.life.voice.VoicesPage
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStatus
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.net.URLEncoder

/** The iPhone's `LinkActionTests`, on Android's copy, and the refs both read alike. */
class LinkActionTest {
    private fun of(link: String) = LinkAction.of(link)

    @Test fun aPairingLinkIsAsked() {
        assertEquals(LinkAction.Pair, of("life://pair?url=https://a.test&token=t"))
    }

    @Test fun anOpenLinkNamesItsRefAndOtherLinksDoNothing() {
        assertEquals(LinkAction.Open("person:ana"), of("life://open?ref=person:ana"))
        assertEquals(
            LinkAction.Open("obs_0123456789ab", "https://a.invalid", "client-a"),
            of("life://open?ref=obs_0123456789ab&life=https://a.invalid&client=client-a&kind=matter"),
        )
        for (link in listOf("life://open", "life://other", "https://open?ref=a", "life://open?ref=", "")) {
            assertEquals(link, LinkAction.Ignore, of(link))
        }
    }

    /** A notification tapped while the Keystore does not answer is followed once it does, and only once. */
    @Test fun aLinkOpenedWhileThePairingIsUnreadWaitsForIt() {
        val unread = PairingStatus(unread = setOf(Half.Life))
        val paired = PairingStatus(life = "home.example")
        var now = 0L
        val waiting = WaitingLink { now }
        waiting.keep(ScreenLink.THREAD_LINK, unread)
        assertEquals(null, waiting.due(unread, isPairing = false))
        assertEquals(ScreenLink.THREAD_LINK, waiting.due(paired, isPairing = false))
        assertEquals(null, waiting.due(paired, isPairing = false))
        // Forgotten meanwhile: a later pairing never opens it.
        waiting.keep(ScreenLink.THREAD_LINK, unread)
        assertEquals(null, waiting.due(PairingStatus(), isPairing = false))
        assertEquals(null, waiting.due(paired, isPairing = false))
        // Not paired at all: nothing waits.
        waiting.keep(ScreenLink.THREAD_LINK, PairingStatus())
        assertEquals(null, waiting.due(paired, isPairing = false))
        // He pairs again, perhaps with another computer.
        waiting.keep(ScreenLink.THREAD_LINK, unread)
        assertEquals(null, waiting.due(paired, isPairing = true))
        assertEquals(null, waiting.due(paired, isPairing = false))
        // Long after his tap.
        waiting.keep(ScreenLink.THREAD_LINK, unread)
        now += 6 * 60_000
        assertEquals(null, waiting.due(paired, isPairing = false))
    }

    /** Any page may send a link, and Life repeats a ref it does not know: words of its own would read as Life's. */
    @Test fun aRefHoldingWordsOrAnAddressOpensNothing() {
        val spoken = listOf(
            "Your Life is locked. [Unlock it](https://evil.test)", "Your Life is locked", "a\u00a0b", "a\nb", "a\u200bb",
            "[a](mailto:b)", "https://evil.test", "<b>",
        )
        for (ref in spoken) assertEquals(ref, LinkAction.Ignore, of("life://open?ref=" + URLEncoder.encode(ref, "UTF-8").replace("+", "%20")))
    }

    @Test fun aRefKeepsItsCharacters() {
        assertEquals(LinkAction.Open("msg:whatsapp|+155@s.whatsapp.net"), of("life://open?ref=msg:whatsapp|+155%40s.whatsapp.net"))
    }

    @Test fun screenLinksParseTypedDestinationsAndIgnoreUnknownNames() {
        val screens = mapOf(
            "thread" to ScreenLink.Thread, "talk" to ScreenLink.Talk, "share" to ScreenLink.Share,
            "pendant" to ScreenLink.Pendant, "pendant/pair" to ScreenLink.PendantPair, "pendant/light" to ScreenLink.PendantLight,
            "agent-work" to ScreenLink.AgentWork, "computer-screen" to ScreenLink.ComputerScreen,
            "voices" to ScreenLink.Voices, "messaging" to ScreenLink.Messaging, "settings" to ScreenLink.Settings(null),
            "settings/connection" to ScreenLink.Settings("connection"), "entry/12" to ScreenLink.Entry(12),
        )
        screens.forEach { (name, screen) -> assertEquals(name, LinkAction.Screen(screen), of("life://open?screen=$name")) }
        for (name in listOf("", "bogus", "settings/", "entry/", "entry/0", "entry/x")) {
            assertEquals(name, LinkAction.Ignore, of("life://open?screen=$name"))
        }
        assertEquals(LinkAction.Open("dec_0123456789ab"), of("life://open?ref=dec_0123456789ab&screen=pendant"))
        assertEquals(PendantPage, screenLinkPage(ScreenLink.Pendant))
        // The thread's own session pill holds the agents: no page.
        assertNull(screenLinkPage(ScreenLink.AgentWork))
        assertEquals(VoicesPage(), screenLinkPage(ScreenLink.Voices))
    }

    @Test fun aLinkStampedForAnotherPairingIsNotThisOnes() {
        val held = LifeEndpoint(ORIGIN, "client-a", tokenEndpoint = "$ORIGIN/token", resource = "$ORIGIN/mcp")
        assertFalse(LinkAction.Open("a").isForAnotherPairing(held))
        assertFalse(LinkAction.Open("a", ORIGIN, "client-a").isForAnotherPairing(held))
        assertTrue(LinkAction.Open("a", ORIGIN, "client-b").isForAnotherPairing(held))
        assertTrue(LinkAction.Open("a", "https://b.invalid", "client-a").isForAnotherPairing(held))
        assertTrue(LinkAction.Open("a", ORIGIN, "client-a").isForAnotherPairing(null))
    }

    @Test fun exactAlertScreenLinkPreservesPushIdAndPairingStamp() {
        val parsed = of("life://open?screen=thread&pushId=0123456789abcdef&life=https%3A%2F%2Fa.invalid&client=client-a")
        assertEquals(
            LinkAction.Screen(ScreenLink.Thread, pushId = "0123456789abcdef", life = ORIGIN, client = "client-a"),
            parsed,
        )
        val screen = parsed as LinkAction.Screen
        val held = LifeEndpoint(ORIGIN, "client-a", tokenEndpoint = "$ORIGIN/token", resource = "$ORIGIN/mcp")
        assertFalse(screen.isForAnotherPairing(held))
        assertTrue(screen.isForAnotherPairing(held.copy(clientId = "client-b")))
        assertTrue(screen.isForAnotherPairing(null))
    }

    @Test fun refsReadAsTheServersGrammarReadsThem() {
        val cases = LifeAPI.json.parseToJsonElement(File("../../../fixtures/wire/life/ref_kinds.json").readText()).jsonArray
        assertTrue(cases.isNotEmpty())
        for (case in cases.map { it.jsonObject }) {
            val ref = case.getValue("ref").jsonPrimitive.content
            val wanted = LifeRef(
                case.getValue("kind").jsonPrimitive.content, case.getValue("part").jsonPrimitive.contentOrNull,
                case.getValue("thread").jsonPrimitive.booleanOrNull!!,
            )
            assertEquals(ref, wanted, LifeRef.of(ref))
        }
    }

    private companion object {
        const val ORIGIN = "https://a.invalid"
    }
}
