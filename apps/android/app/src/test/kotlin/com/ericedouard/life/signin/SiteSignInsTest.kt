package com.ericedouard.life.signin

import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.decoded
import com.ericedouard.life.cards.signInHere
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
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
            Triple(403, "his phone's app only", "To sign in from this phone, pair it again by scanning the code on your computer."),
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
        }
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
