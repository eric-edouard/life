package com.ericedouard.life.signin

import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.decoded
import com.ericedouard.life.cards.signInHere
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.OnePasswordMatch
import com.ericedouard.life.connector.connectOnePassword
import com.ericedouard.life.connector.disconnectOnePassword
import com.ericedouard.life.connector.readOnePassword
import com.ericedouard.life.connector.signIn
import com.ericedouard.life.connector.signInMatches
import com.ericedouard.life.signin.SiteSignIns.Flow
import com.ericedouard.life.signin.SiteSignIns.Step
import java.util.Collections
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A card's sign-in against a made-up Life, by the cases of the iPhone's `SiteSignIn.Flow`. */
class SiteSignInsTest {
    private val sent: MutableList<Pair<String, String>> = Collections.synchronizedList(mutableListOf())
    private var isAwake = 0
    private val card = decoded<RequestForOwner>(
        """{"ref":"dec_1","cardVersion":"v1","group":"agent question","title":"Sign in","question":"?","asker":"worker","clips":[],"likelyPeople":[],"links":[],
        "options":[{"id":"in","label":"Sign in","signsIn":true},{"id":"no","label":"Skip it"}],
        "needs":[{"kind":"signin","line":"Sign in","url":"https://accounts.example.com/login","account":"ines@example.com"}]}""",
    )

    private fun with(run: suspend CoroutineScope.(FakeLife, SiteSignIns, (Int, String) -> Unit) -> Unit) = FakeLife().use { life ->
        val held = life.pair()
        val client = MCPClient(FakeLife.Memory(held))
        runBlocking {
            val signIns = SiteSignIns({ LifeAPI(client, it) }, { held.pairingId }, this) { isAwake++ }
            run(life, signIns) { code, text -> life.signIn = { path, body -> sent += path to body; code to text } }
        }
    }

    private suspend fun SiteSignIns.settled(): Flow = withTimeout(10_000) { flows.first { !it.getValue("dec_1").isBusy }.getValue("dec_1") }

    @Test fun aPasswordThenACodeEachLeaveOnceAndAreKeptNowhere() = with { _, signIns, says ->
        assertEquals("in" to "accounts.example.com", card.signInHere?.let { (option, need) -> option.id to need.signInSite })
        signIns.open(card)
        says(200, """{"outcome":"codeNeeded","why":"the site asks for a one-use code"}""")
        signIns.signIn("dec_1", null, "hunter2 ")
        // A second tap while the first is on its way.
        signIns.signIn("dec_1", null, "hunter2 ")
        assertFalse("hunter2" in signIns.flows.value.toString())
        assertEquals(Step.Code to null, signIns.settled().let { it.step to it.said })
        says(200, """{"outcome":"codeNeeded","why":"the site asks for a one-use code"}""")
        signIns.enterCode("dec_1", "000000")
        assertEquals("a wrong code is said", Step.Code to "The site asks for a one-use code", signIns.settled().let { it.step to it.said })
        says(200, """{"outcome":"signedIn","why":"the site's sign-in form is gone"}""")
        signIns.enterCode("dec_1", "123456")
        assertTrue(signIns.settled().isSignedIn)
        assertFalse("123456" in signIns.flows.value.toString())
        assertEquals(
            listOf(
                "/sign-in" to """{"ref":"dec_1","cardVersion":"v1","password":"hunter2 "}""", "/sign-in/code" to """{"ref":"dec_1","code":"000000"}""",
                "/sign-in/code" to """{"ref":"dec_1","code":"123456"}""",
            ),
            sent,
        )
        assertEquals("each step holds the app awake", 3, isAwake)
        signIns.left("dec_1")
        assertNull(signIns.flows.value["dec_1"])
    }

    @Test fun whatDidNotSignHimInSaysWhyAndNothingGoesAgain() = with { life, signIns, says ->
        for ((code, text, said) in listOf(
            Triple(200, """{"outcome":"failed","why":"the site shows its password form again"}""", "The site shows its password form again"),
            Triple(200, """{"outcome":"of a later Life"}""", "The site didn’t sign you in."),
            Triple(409, "the card changed since his form showed it: open it again.", "The card changed since his form showed it: open it again."),
            Triple(403, "his phone's app only", "Your computer allows this from a phone paired by scanning its code. Pair this one again that way."),
            Triple(500, "", "Life answered 500."), Triple(200, "[]", "Life's answer is not readable."),
        )) {
            sent.clear()
            signIns.open(card)
            says(200, """{"outcome":"codeNeeded"}""")
            signIns.signIn("dec_1", "work", "hunter2")
            signIns.settled()
            says(code, text)
            signIns.enterCode("dec_1", "123456")
            assertEquals("$code $text", Flow(signIns.flows.value.getValue("dec_1").pairingId, "v1", Step.Login, said = said), signIns.settled())
            assertEquals(listOf("/sign-in", "/sign-in/code"), sent.map { it.first })
        }
        // No answer at all: it may have signed in, so it says so and waits for his tap.
        life.signIn = { _, _ -> error("the connection is cut") }
        signIns.signIn("dec_1", null, "hunter2")
        assertEquals("Your computer didn’t answer. If it did sign in, this card closes by itself.", signIns.settled().said)
    }

    @Test fun aPasswordNeverLeavesOutsideTheEncryptedLink() = FakeLife().use { life ->
        val held = life.pair()
        // Reached directly, as by a web address: no Mac link.
        val direct = held.copy(endpoint = held.endpoint.copy(origin = "https://life.example.com"))
        runBlocking {
            val signIns = SiteSignIns({ LifeAPI(MCPClient(FakeLife.Memory(direct)), it) }, { direct.pairingId }, this) {}
            signIns.open(card)
            signIns.signIn("dec_1", null, "hunter2")
            assertEquals(MCPClient.NOT_ENCRYPTED, signIns.settled().said)
            val api = LifeAPI(MCPClient(FakeLife.Memory(direct)), direct.pairingId)
            assertEquals(MCPClient.NOT_ENCRYPTED, (runCatching { api.connectOnePassword("made-up-token") }.exceptionOrNull() as LifeError.Failed).reason)
            // In the app he uses, nor to whatever listens on this phone.
            val onPhone = LifeAPI(MCPClient(FakeLife.Memory(held), trustsLoopback = false), held.pairingId)
            life.signIn = { path, body -> sent += path to body; 200 to "{}" }
            for (call in listOf<suspend () -> Any>(
                { onPhone.connectOnePassword("made-up-token") }, { onPhone.signIn("dec_1", "v1", null, "hunter2") }, { onPhone.signInMatches("dec_1", false) },
            )) {
                assertEquals(MCPClient.NOT_ENCRYPTED, (runCatching { call() }.exceptionOrNull() as LifeError.Failed).reason)
            }
            assertTrue(sent.isEmpty())
        }
    }

    @Test fun aLoginTappedAfterTheCardChangedNamesTheCardHeSaw() = with { _, signIns, says ->
        val match = OnePasswordMatch("1password", "v", "i", "3", "Trains")
        signIns.open(card)
        says(409, "the card changed")
        signIns.signInWith(card.copy(cardVersion = "v2"), match)
        assertEquals("the form opened on the card before is no matter", "The card changed", signIns.settled().said)
        signIns.signInWith(card, match)
        assertEquals("one he saw before is refused", "The card changed", signIns.settled().said)
        assertEquals(listOf("v2", "v1"), sent.map { (_, body) -> Regex("\"cardVersion\":\"(v.)\"").find(body)!!.groupValues[1] })
    }

    @Test fun aLoginOf1PasswordIsNamedNeverRead() = with { life, signIns, says ->
        says(200, """{"matches":[{"source":"1password","vaultId":"v","itemId":"i","itemVersion":"3","title":"Trains","username":"ines"},
            {"source":"of a later Life","vaultId":"v","itemId":"j","itemVersion":"1","title":"Other"}]}""")
        val match = signIns.matches("dec_1", refresh = true)!!.matches.single()
        assertEquals("Sign in with 1Password · Trains · ines", match.words)
        says(409, "1Password was disconnected during sign-in.")
        signIns.signInWith(card, match)
        assertEquals(Step.Login to "1Password was disconnected during sign-in.", signIns.settled().let { it.step to it.said })
        assertEquals(
            listOf(
                "/sign-in/matches" to """{"ref":"dec_1","refresh":true}""",
                "/sign-in/1password" to """{"ref":"dec_1","cardVersion":"v1","vaultId":"v","itemId":"i","itemVersion":"3"}""",
            ),
            sent,
        )
        // Why it gave none is said, whoever says it.
        says(200, """{"matches":[],"error":"op needs an update"}""")
        assertEquals("op needs an update", signIns.matches("dec_1", refresh = false)!!.error)
        life.signIn = { _, _ -> 503 to "" }
        assertEquals("Life answered 503.", signIns.matches("dec_1", refresh = false)!!.error)
    }

    @Test fun onePasswordIsConnectedByATokenSentOnce() = FakeLife().use { life ->
        val held = life.pair()
        val api = LifeAPI(MCPClient(FakeLife.Memory(held)), held.pairingId)
        life.signIn = { path, body ->
            sent += path to body
            200 to if (path.endsWith("/connect")) """{"connected":true,"opFound":true,"opSupported":true,"opVersion":"2.30.0","vaultName":"For Life"}"""
            else """{"connected":false,"opFound":true,"opSupported":true}"""
        }
        runBlocking {
            assertEquals("Not connected", api.readOnePassword().line)
            assertEquals("Connected, For Life, op 2.30.0", api.connectOnePassword("made-up-token").line)
            assertFalse(api.disconnectOnePassword().connected)
        }
        assertEquals(
            listOf("/vault/1password" to "", "/vault/1password/connect" to """{"token":"made-up-token"}""", "/vault/1password/disconnect" to "{}"), sent,
        )
    }

    @Test fun startOverAndAnotherPairingLeaveNothing() = with { _, signIns, says ->
        signIns.open(card)
        says(200, """{"outcome":"codeNeeded"}""")
        signIns.signIn("dec_1", null, "hunter2")
        signIns.settled()
        signIns.startOver("dec_1")
        assertEquals(Step.Login, signIns.settled().step)
        signIns.forget()
        signIns.signIn("dec_1", null, "hunter2")
        assertEquals("nothing leaves for a card he has not opened", 1, sent.size)
        assertTrue(signIns.flows.value.isEmpty())
    }
}
