package com.ericedouard.life.signin

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.decoded
import com.ericedouard.life.answers.passed
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.cards.signInHere
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.signin.SiteSignIns.Flow
import com.ericedouard.life.signin.SiteSignIns.Step
import java.util.Collections
import java.util.concurrent.CountDownLatch
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.jsonObject
import org.junit.After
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

    private val need = card.signInHere!!.second
    private var outcome: Outcome = passed()
    /** Its own scope: the wait for his Save outlives a test. */
    private val waiting = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val saved = SavedLogins(FakePreferences(), MadeUpKey(), { true }, waiting) { _, _ -> outcome }

    @After fun stop() = waiting.cancel()

    private fun with(run: suspend CoroutineScope.(FakeLife, SiteSignIns, (Int, String) -> Unit) -> Unit) = FakeLife().use { life ->
        val held = life.pair()
        val client = MCPClient(FakeLife.Memory(held))
        runBlocking {
            val signIns = SiteSignIns({ LifeAPI(client, it) }, { held.pairingId }, this, saved) { isAwake++ }
            run(life, signIns) { code, text -> life.signIn = { path, body -> sent += path to body; code to text } }
        }
    }

    private suspend fun SiteSignIns.settled(): Flow = withTimeout(10_000) { flows.first { !it.getValue("dec_1").isBusy }.getValue("dec_1") }

    @Test fun aPasswordThenACodeEachLeaveOnceAndAreKeptNowhere() = with { _, signIns, says ->
        assertEquals("in" to "accounts.example.com", card.signInHere?.let { (option, need) -> option.id to need.signInSite })
        signIns.open(card)
        says(200, """{"outcome":"codeNeeded","why":"the site asks for a one-use code"}""")
        signIns.signIn("dec_1", need, null, "hunter2 ")
        // A second tap while the first is on its way.
        signIns.signIn("dec_1", need, null, "hunter2 ")
        assertFalse("hunter2" in signIns.flows.value.toString())
        assertEquals(Step.Code to null, signIns.settled().let { it.step to it.said })
        says(200, """{"outcome":"codeNeeded","why":"the site asks for a one-use code"}""")
        signIns.enterCode("dec_1", "000000")
        assertEquals("a wrong code is said", Step.Code to "The site asks for a one-use code", signIns.settled().let { it.step to it.said })
        says(200, """{"outcome":"signedIn","why":"the site's sign-in form is gone"}""")
        signIns.enterCode("dec_1", "123456")
        assertTrue(signIns.settled().isDone)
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

    @Test fun aBrowserTurnTakesEveryPressAndDragInOrderThenTheSignInGoesOn() = with { life, signIns, says ->
        fun look(generation: String) =
            """{"outcome":"waiting","why":"the site shows a CAPTCHA","view":{"generation":"$generation","width":300,"height":400,"picture":"AAEC"}}"""
        suspend fun until(what: (Flow) -> Boolean) = withTimeout(10_000) { signIns.flows.first { what(it.getValue("dec_1")) }.getValue("dec_1") }
        signIns.open(card)
        says(200, """{"outcome":"captchaNeeded","why":"the site shows a CAPTCHA"}""")
        signIns.signIn("dec_1", need, null, "hunter2")
        assertEquals(Step.Captcha to null, signIns.settled().let { it.step to it.said })
        signIns.pressBrowserTurn("dec_1", 1.0, 1.0)
        assertTrue("no picture, no action", signIns.flows.value.getValue("dec_1").actions.isEmpty())
        says(200, look("a"))
        val following = launch { signIns.followBrowserTurn("dec_1") }
        until { it.view?.generation == "a" }
        sent.clear()
        signIns.pressBrowserTurn("dec_1", 10.0, 20.0)
        signIns.dragBrowserTurn("dec_1", 15.0, 25.0, 140.0, 25.0)
        until { it.actions.isEmpty() }
        fun acted() = sent.toList().filter { "\"action\"" in it.second }
        assertEquals(
            listOf(
                """{"generation":"a","kind":"press","x":10.0,"y":20.0}""",
                """{"generation":"a","kind":"drag","fromX":15.0,"fromY":25.0,"toX":140.0,"toY":25.0}""",
            ).map {
                "/browser-turn" to """{"ref":"dec_1","cardVersion":"v1","action":$it}"""
            },
            acted(),
        )
        // Out of reach, his computer still holds it: the picture stays, and an action that may have gone is never sent again.
        life.signIn = { path, body -> sent += path to body; error("the connection is cut") }
        signIns.pressBrowserTurn("dec_1", 50.0, 60.0)
        val cut = until { it.said != null && it.actions.isEmpty() }
        assertEquals(Step.Captcha to "a", cut.step to cut.view?.generation)
        says(200, """{"outcome":"codeNeeded","why":"the site asks for a one-use code"}""")
        assertEquals(Triple(Step.Code, null, null), until { it.step == Step.Code }.let { Triple(it.step, it.said, it.view) })
        following.join()
        assertEquals(3, acted().size)
        assertFalse("the password is asked and sent once", sent.any { it.first == "/sign-in" })
    }

    /** Over the real client: a press never waits behind a look that only reads, and a press on its way is never cut. */
    @Test fun aPressCutsShortAnIdleLookAndNeverAPressOnItsWay() = with { life, signIns, _ ->
        val view = """"view":{"generation":"a","width":300,"height":400,"picture":"AAEC"}"""
        val isHung = CountDownLatch(1)
        val mayEnd = CountDownLatch(1)
        suspend fun until(what: (Flow) -> Boolean) = withTimeout(10_000) { signIns.flows.first { what(it.getValue("dec_1")) }.getValue("dec_1") }
        fun presses() = sent.toList().filter { "\"action\"" in it.second }
        life.signIn = { path, body ->
            sent += path to body
            when {
                "\"action\"" in body && presses().size == 2 -> 200 to """{"outcome":"waiting","why":"",$view,"applied":"missed"}"""
                "\"action\"" in body -> 200.also { Thread.sleep(300) } to """{"outcome":"waiting","why":"",$view,"applied":"sent"}"""
                sent.size == 2 -> {
                    isHung.countDown()
                    mayEnd.await()
                    200 to """{"outcome":"waiting","why":"",$view}"""
                }
                else -> 200 to """{"outcome":"waiting","why":"",$view}"""
            }
        }
        signIns.open(card, Step.Captcha)
        val following = launch { signIns.followBrowserTurn("dec_1") }
        withTimeout(10_000) { withContext(Dispatchers.IO) { isHung.await() } }
        signIns.pressBrowserTurn("dec_1", 1.0, 1.0)
        signIns.pressBrowserTurn("dec_1", 2.0, 2.0)
        val landed = until { it.actions.isEmpty() }
        assertNull("no news of the connection", landed.said)
        assertEquals("That tap didn’t land. Tap again.", landed.notLanded)
        assertEquals("once each", listOf("1.0", "2.0"), presses().map { it.second.substringAfter("\"x\":").substringBefore(",") })
        mayEnd.countDown()
        life.signIn = { _, _ -> 200 to """{"outcome":"solved","why":""}""" }
        following.join()
    }

    @Test fun aCaptchaHisComputerNoLongerHoldsStartsOver() = with { _, signIns, says ->
        signIns.open(card)
        says(200, """{"outcome":"captchaNeeded"}""")
        signIns.signIn("dec_1", need, null, "hunter2")
        signIns.settled()
        says(409, "this CAPTCHA is closed: start the sign-in again.")
        signIns.followBrowserTurn("dec_1")
        assertEquals(Step.Login to "This CAPTCHA is closed: start the sign-in again.", signIns.flows.value.getValue("dec_1").let { it.step to it.said })
    }

    @Test fun aPublicPagesCaptchaIsSolvedOnItsOwnCard() = with { _, signIns, says ->
        signIns.open(card, Step.Captcha)
        says(200, """{"outcome":"solved","why":""}""")
        signIns.followBrowserTurn("dec_1")
        assertTrue(signIns.flows.value.getValue("dec_1").isDone)
        assertEquals(listOf("/browser-turn"), sent.map { it.first })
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
            signIns.signIn("dec_1", need, "work", "hunter2")
            signIns.settled()
            says(code, text)
            signIns.enterCode("dec_1", "123456")
            assertEquals("$code $text", Flow(signIns.flows.value.getValue("dec_1").pairingId, "v1", Step.Login, said = said), signIns.settled())
            assertEquals(listOf("/sign-in", "/sign-in/code"), sent.map { it.first })
        }
        // No answer at all: it may have signed in, so it says so and waits for his tap.
        life.signIn = { _, _ -> error("the connection is cut") }
        signIns.signIn("dec_1", need, null, "hunter2")
        assertEquals("Your computer didn’t answer. If it did sign in, this card closes by itself.", signIns.settled().said)
    }

    @Test fun aPasswordNeverLeavesOutsideTheEncryptedLink() = FakeLife().use { life ->
        val held = life.pair()
        // Reached directly, as by a web address: no Mac link.
        val direct = held.copy(endpoint = held.endpoint.copy(origin = "https://life.example.com"))
        runBlocking {
            val signIns = SiteSignIns({ LifeAPI(MCPClient(FakeLife.Memory(direct)), it) }, { direct.pairingId }, this, saved) {}
            signIns.open(card)
            signIns.signIn("dec_1", need, null, "hunter2")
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
            // A computer that says nothing of it reads as off.
            assertFalse(api.setOnePasswordAutoSignIn(true).autoSignIn)
        }
        assertEquals(
            listOf("/vault/1password" to "", "/vault/1password/connect" to """{"token":"made-up-token"}""", "/vault/1password/disconnect" to "{}", "/vault/1password/auto-sign-in" to """{"enabled":true}"""), sent,
        )
    }

    @Test fun signInWithoutAskingIsReadFromTheStatus() {
        val status = wireJson.decodeFromString<OnePassword>("""{"connected":true,"opFound":true,"opSupported":true,"autoSignIn":true}""")
        assertTrue(status.autoSignIn)
    }

    @Test fun aSignInLifeMadeByItselfSaysSo() {
        fun closed(via: String, title: String) = RequestThreadItem.of(
            wireJson.parseToJsonElement(
                """{"ref":"dec_1","isOpen":false,"state":"settled","requestForOwner":{"ref":"dec_1","cardVersion":"v1",
                "group":"agent question","title":"$title","question":"Sign in?","asker":"agent",
                "needs":[{"kind":"signin","line":"Sign in","url":"https://example.com/login"}],
                "options":[{"id":"signin","label":"Sign in","signsIn":true}],"clips":[],"likelyPeople":[],"links":[],
                "answer":{"options":["signin"],"via":"$via"}}}""",
            ).jsonObject,
        )!!
        assertEquals("Signed in to example.com for November invoice", closed("auto", "November invoice").autoSignInLine)
        assertEquals("Signed in to example.com", closed("auto", "").autoSignInLine)
        assertNull(closed("connector", "November invoice").autoSignInLine)
    }

    @Test fun aTypedLoginIsOfferedOnceItSignedInThenUsedByHisTap() = with { _, signIns, says ->
        signIns.open(card)
        says(200, """{"outcome":"codeNeeded"}""")
        signIns.signIn("dec_1", need, null, "hunter2")
        signIns.settled()
        assertNull("not before the site let him in", saved.offered.value)
        says(200, """{"outcome":"signedIn"}""")
        signIns.enterCode("dec_1", "123456")
        assertEquals(
            SavedLogins.Offer("dec_1", "accounts.example.com", SavedLogins.Action.Save), withTimeout(10_000) { saved.offered.filterNotNull().first() },
        )
        assertTrue(saved.save("dec_1"))
        val login = saved.matching(need.url).single()
        assertEquals("ines@example.com", login.account)
        signIns.left("dec_1")
        sent.clear()
        signIns.signInWith(card, need, login)
        withTimeout(10_000) { signIns.flows.first { it["dec_1"]?.isDone == true } }
        assertEquals(listOf("/sign-in" to """{"ref":"dec_1","cardVersion":"v1","password":"hunter2"}"""), sent)
        assertFalse("what was saved already is not offered", saved.save("dec_1"))
    }

    @Test fun aSavedLoginGoesNowhereWithoutHisCheckOrToAnotherSite() = with { _, signIns, says ->
        saved.began("dec_0", need.url, "ines@example.com", "hunter2")
        assertTrue(saved.save("dec_0"))
        val login = saved.list().single()
        says(200, """{"outcome":"signedIn"}""")
        signIns.signInWith(card, need.copy(url = "https://example.com/login"), login)
        assertTrue(signIns.flows.value.isEmpty())
        outcome = Outcome.NotPassed("You cancelled.")
        signIns.signInWith(card, need, login)
        val flow = withTimeout(10_000) { signIns.flows.first { it["dec_1"]?.said != null }.getValue("dec_1") }
        assertEquals("You cancelled." to false, flow.said to flow.isDone)
        assertTrue(sent.isEmpty())
    }

    @Test fun aRefusalAndStartOverDropWhatHeTyped() = with { _, signIns, says ->
        signIns.open(card)
        says(200, """{"outcome":"failed","why":"no"}""")
        signIns.signIn("dec_1", need, null, "hunter2")
        signIns.settled()
        assertFalse(saved.save("dec_1"))
        says(200, """{"outcome":"codeNeeded"}""")
        signIns.signIn("dec_1", need, null, "hunter2")
        signIns.settled()
        signIns.startOver("dec_1")
        assertFalse(saved.save("dec_1"))
    }

    @Test fun startOverAndAnotherPairingLeaveNothing() = with { _, signIns, says ->
        signIns.open(card)
        says(200, """{"outcome":"codeNeeded"}""")
        signIns.signIn("dec_1", need, null, "hunter2")
        signIns.settled()
        signIns.startOver("dec_1")
        assertEquals(Step.Login, signIns.settled().step)
        signIns.forget()
        signIns.signIn("dec_1", need, null, "hunter2")
        assertEquals("nothing leaves for a card he has not opened", 1, sent.size)
        assertTrue(signIns.flows.value.isEmpty())
    }

    @Test fun staySignedInOptInSendsFlag() = with { _, signIns, says ->
        signIns.open(card)
        says(200, """{"outcome":"signedIn"}""")
        signIns.signIn("dec_1", need, null, "hunter2", staySignedIn = true)
        signIns.settled()
        assertEquals(
            listOf("/sign-in" to """{"ref":"dec_1","cardVersion":"v1","password":"hunter2","staySignedIn":true}"""),
            sent,
        )
    }

    @Test fun retainedSessionsListAndRevoke() = FakeLife().use { life ->
        val held = life.pair()
        val api = LifeAPI(MCPClient(FakeLife.Memory(held)), held.pairingId)
        var revokeReply = """{"outcome":"revoked"}"""
        life.signIn = { path, body ->
            sent += path to body
            200 to if (path == "/sign-in/sessions") {
                """{"sessions":[{"id":"prof_0123456789abcdef01234567","origin":"https://accounts.example.com","account":"ines@example.com","createdAt":"2026-12-30T00:00:00Z","lastUsedAt":"2026-12-30T01:00:00Z","state":"active"}]}"""
            } else {
                revokeReply
            }
        }
        runBlocking {
            val listed = api.readRetainedSessions()
            assertEquals(1, listed.size)
            assertEquals("accounts.example.com", listed.single().siteLabel)
            assertEquals(RevokeSessionOutcome.Revoked, api.revokeRetainedSession("prof_0123456789abcdef01234567"))
            revokeReply = """{"outcome":"pending"}"""
            assertEquals(RevokeSessionOutcome.Pending, api.revokeRetainedSession("prof_0123456789abcdef01234567"))
        }
        assertEquals(
            listOf(
                "/sign-in/sessions" to "",
                "/sign-in/sessions/revoke" to """{"id":"prof_0123456789abcdef01234567"}""",
                "/sign-in/sessions/revoke" to """{"id":"prof_0123456789abcdef01234567"}""",
            ),
            sent,
        )
    }
}
