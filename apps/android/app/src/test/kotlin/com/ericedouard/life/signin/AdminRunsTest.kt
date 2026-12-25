package com.ericedouard.life.signin

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.AdminCommand
import com.ericedouard.life.answers.AnswerOutcome
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CardNotification
import com.ericedouard.life.answers.DeliveryMode
import com.ericedouard.life.answers.Need
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.SendTap
import com.ericedouard.life.answers.answer
import com.ericedouard.life.answers.isAdmin
import com.ericedouard.life.answers.passed
import com.ericedouard.life.answers.takesOwnWords
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.cards.OwnerPrompt
import com.ericedouard.life.cards.adminHere
import com.ericedouard.life.cards.oneTapOptions
import com.ericedouard.life.connector.AdminRunOutcome
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.runAsAdmin
import com.ericedouard.life.thread.ThreadKit.Companion.until
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import javax.crypto.Cipher

/**
 * Pure JVM tests for C5: `Need.adminCommand`, `takesOwnWords` excluding admin cards, `SendTap`/`CardNotification`,
 * `AnswerOutcome` for closed admin runs, `POST /admin/run` wire & Mac-link enforcement, `PhoneBiometry` copy,
 * `OwnerPrompt.checkBiometric`, and `AdminRuns` tap-only state machine.
 */
class AdminRunsTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @After fun stop() = scope.cancel()

    private fun adminCard(ref: String = "dec_admin0000001", cardVersion: String = "v1"): RequestForOwner =
        wireJson.decodeFromString(
            """
            {
              "ref": "$ref",
              "cardVersion": "$cardVersion",
              "group": "agent question",
              "title": "Restart DNS",
              "question": "Run this command as administrator?",
              "asker": "agent",
              "options": [
                {"id": "run", "label": "Run once", "runsAdmin": true},
                {"id": "no", "label": "Don’t run", "plainNo": true}
              ],
              "needs": [
                {
                  "kind": "admin",
                  "line": "Run /usr/bin/dscacheutil -flushcache on Studio",
                  "commandLine": "/usr/bin/dscacheutil -flushcache",
                  "computer": "Studio",
                  "affects": "Clears the local DNS cache.",
                  "uses": [{"path": "/tmp/custom.conf"}]
                }
              ],
              "clips": [],
              "likelyPeople": [],
              "links": []
            }
            """.trimIndent(),
        )

    @Test fun adminCardDecodesCommandExcludesOwnWordsAndNeverQueuesOrNotifiesOneTap() {
        val card = adminCard()
        assertTrue(card.isAdmin)
        // Non-negotiable: admin cards NEVER take typed words (password must never go as an ordinary note).
        assertFalse(card.takesOwnWords)
        assertNull(card.answer(words = "my-secret"))

        val command = card.needs.firstNotNullOfOrNull { it.adminCommand }
        assertEquals(
            AdminCommand(
                commandLine = "/usr/bin/dscacheutil -flushcache",
                computer = "Studio",
                affects = "Clears the local DNS cache.",
                uses = listOf("/tmp/custom.conf"),
            ),
            command,
        )

        // Never a one-tap option; exposed via adminHere.
        assertEquals(listOf("no"), card.oneTapOptions.map { it.id })
        assertEquals("run", card.adminHere?.first?.id)
        assertEquals(command, card.adminHere?.second)

        // Outward act: refused offline and never queued.
        val runOption = card.options.first { it.runsAdmin }
        assertEquals("Running it needs your computer.", SendTap.outOfReachReason(runOption, card))
        assertEquals(DeliveryMode.SEND_NOW, SendTap.delivery(AnswerRequest(card.ref, listOf("run"), card.cardVersion), card))

        // Notification never offers Run once or Reply.
        val notifActions = CardNotification.actions(card).map { it.id }
        assertEquals(listOf(CardNotification.LATER), notifActions)
        assertNull(CardNotification.answer("option:run", null, card))
        assertNull(CardNotification.answer(CardNotification.REPLY, "secret", card))

        // Generic biometry copy never hardcodes Face ID (#5407).
        val available = PhoneBiometry(available = true)
        val unavailable = PhoneBiometry(available = false)
        assertEquals("Used once on Studio. It stays on this phone behind biometrics.", available.adminNote("Studio", isKept = true))
        assertEquals("Used once on Studio, then kept on this phone behind biometrics.", available.adminNote("Studio", isKept = false))
        assertEquals("Used once on Studio. Biometrics are unavailable, so it isn’t kept.", unavailable.adminNote("Studio", isKept = false))
        assertFalse(available.adminNote("Studio", isKept = true).contains("Face ID"))
    }

    @Test fun closedAdminCardDecodesRanAndFormatsEveryOutcome() {
        val asked = adminCard()
        fun closed(ranJson: String?): RequestThreadItem.Closed = wireJson.decodeFromString(
            """
            {
              "options": [{"id": "run", "label": "Run once", "runsAdmin": true}],
              "answer": {"options": ["run"]}
              ${ranJson?.let { ""","ran": $it""" }.orEmpty()}
            }
            """.trimIndent(),
        )
        assertEquals(
            AnswerOutcome(AnswerOutcome.State.LOOKING, "Running on Studio"),
            AnswerOutcome.of(closed(null), asked),
        )
        assertEquals(
            AnswerOutcome(AnswerOutcome.State.SETTLED, "Done on Studio"),
            AnswerOutcome.of(closed("""{"result":"done"}"""), asked),
        )
        assertEquals(
            AnswerOutcome(AnswerOutcome.State.WAITING_ON_SOMEONE, "It ended with an error: permission denied"),
            AnswerOutcome.of(closed("""{"result":"failed","lastLine":"permission denied"}"""), asked),
        )
        assertEquals(
            AnswerOutcome(AnswerOutcome.State.WAITING_ON_SOMEONE, "Nothing ran: file changed"),
            AnswerOutcome.of(closed("""{"result":"nothing","error":"file changed"}"""), asked),
        )
        assertEquals(
            AnswerOutcome(AnswerOutcome.State.WAITING_ON_SOMEONE, "No result yet: It may still be running, or Life stopped"),
            AnswerOutcome.of(closed("""{"result":"newer_state"}"""), asked),
        )
    }

    @Test fun adminApiPostsExactBodyAndEnforcesMacLinkOnly() = FakeLife().use { life ->
        val paired = life.pair()
        val store = FakeLife.Memory(paired)
        val received = mutableListOf<Pair<String, String>>()
        var responseCode = 200
        var responseBody = """{"outcome":"accepted"}"""
        life.signIn = { path, body ->
            received += path to body
            responseCode to responseBody
        }

        // Without Mac link AND with trustsLoopback = false (release builds), POST /admin/run MUST refuse locally.
        val releaseClient = MCPClient(store, trustsLoopback = false)
        val releaseApi = LifeAPI(releaseClient, paired.pairingId)
        runBlocking {
            var error: LifeError? = null
            try {
                releaseApi.runAsAdmin("dec_admin0000001", "v1", "pw")
            } catch (e: LifeError) {
                error = e
            }
            assertEquals(MCPClient.NOT_ENCRYPTED, error?.reason)
            assertTrue("Must not hit network without Mac link", received.isEmpty())
        }

        // With trustsLoopback = true (debug test loopback), verifies exact JSON body and all outcomes.
        val debugClient = MCPClient(store, trustsLoopback = true)
        val debugApi = LifeAPI(debugClient, paired.pairingId)
        runBlocking {
            assertEquals(AdminRunOutcome.ACCEPTED, debugApi.runAsAdmin("dec_admin0000001", "v1", "synthetic-pw"))
            assertEquals("/admin/run", received.single().first)
            assertEquals("""{"ref":"dec_admin0000001","cardVersion":"v1","password":"synthetic-pw"}""", received.single().second)

            responseBody = """{"outcome":"refused"}"""
            assertEquals(AdminRunOutcome.REFUSED, debugApi.runAsAdmin("dec_admin0000001", "v1", "bad"))

            responseBody = """{"outcome":"notAsked"}"""
            assertEquals(AdminRunOutcome.NOT_ASKED, debugApi.runAsAdmin("dec_admin0000001", "v1", "pw"))

            responseBody = """{"outcome":"future_value"}"""
            assertEquals(AdminRunOutcome.UNKNOWN, debugApi.runAsAdmin("dec_admin0000001", "v1", "pw"))

            responseCode = 403
            responseBody = "only over the link to your computer"
            var refused403: LifeError? = null
            try {
                debugApi.runAsAdmin("dec_admin0000001", "v1", "pw")
            } catch (e: LifeError) {
                refused403 = e
            }
            assertNotNull(refused403)
        }
    }

    @Test fun adminRunsOnlySendsOnExplicitTapAndHandlesAllVerdicts() = FakeLife().use { life ->
        val paired = life.pair()
        val tokenStore = FakeLife.Memory(paired)
        val client = MCPClient(tokenStore, trustsLoopback = true)
        val prefs = FakePreferences()
        val key = FakeMacPasswordKey()
        val passwords = MacPassword(
            prefs = prefs,
            key = key,
            hasBiometry = { true },
            authenticate = { passed() },
            authenticateBiometric = { _, _ -> passed() },
        )
        var currentPairing: Pair<String, String?>? = paired.pairingId to "mac-link-id-1"
        val runs = AdminRuns(
            life = { LifeAPI(client, it) },
            pairing = { currentPairing },
            scope = scope,
            passwords = passwords,
        )

        var requests = 0
        var serverOutcome = "accepted"
        life.signIn = { _, _ ->
            requests++
            200 to """{"outcome":"$serverOutcome"}"""
        }

        val card = adminCard()
        runBlocking {
            // Opening the form NEVER sends anything.
            runs.open(card)
            assertEquals(0, requests)
            assertNotNull(runs.flows.value[card.ref])
            assertFalse(runs.flows.value[card.ref]!!.isBusy)

            // Explicit tap sends once, saves password on accepted, and triggers onSettled.
            var settled = 0
            runs.run(card, typed = "synthetic-pw", computer = "Studio") { settled++ }
            until("accepted") { runs.flows.value[card.ref]?.accepted == true }
            assertEquals(1, requests)
            assertEquals(1, settled)
            assertTrue(passwords.isKept("mac-link-id-1"))

            // Refused deletes kept password and reports exact Swift wording.
            serverOutcome = "refused"
            val card2 = adminCard("dec_admin0000002")
            runs.run(card2, typed = null, computer = "Studio") { settled++ }
            until("refused") { runs.flows.value[card2.ref]?.isBusy == false && runs.flows.value[card2.ref]?.said != null }
            assertEquals("Studio didn’t accept that password.", runs.flows.value[card2.ref]?.said)
            assertFalse(passwords.isKept("mac-link-id-1"))

            // notAsked reports exact Swift wording.
            serverOutcome = "notAsked"
            val card3 = adminCard("dec_admin0000003")
            runs.run(card3, typed = "synthetic-pw", computer = "Studio")
            until("notAsked") { runs.flows.value[card3.ref]?.isBusy == false && runs.flows.value[card3.ref]?.said != null }
            assertEquals("macOS didn’t ask for the password, so nothing ran.", runs.flows.value[card3.ref]?.said)

            // Missing Mac link refuses locally without hitting the server.
            val beforeNoLink = requests
            currentPairing = paired.pairingId to null
            val card4 = adminCard("dec_admin0000004")
            runs.run(card4, typed = "synthetic-pw", computer = "Studio")
            assertEquals(beforeNoLink, requests)
            assertEquals(MCPClient.NOT_ENCRYPTED, runs.flows.value[card4.ref]?.said)
        }
    }

    @Test fun ownerPromptCheckBiometricUsesBiometricOnlyPath() = runBlocking {
        var biometricCalls = 0
        val prompt = OwnerPrompt()
        prompt.came(
            object : OwnerPrompt.Screen {
                override fun ask(reason: String, cipher: Cipher?, ended: (Outcome) -> Unit): () -> Unit {
                    ended(Outcome.NotPassed("wrong path"))
                    return {}
                }

                override fun askBiometric(reason: String, cipher: Cipher?, ended: (Outcome) -> Unit): () -> Unit {
                    biometricCalls++
                    ended(passed())
                    return {}
                }
            },
        )
        val result = async { prompt.checkBiometric("Run this on Studio", null) }
        yield()
        assertTrue(result.await() is Outcome.Passed)
        assertEquals(1, biometricCalls)
    }
}
