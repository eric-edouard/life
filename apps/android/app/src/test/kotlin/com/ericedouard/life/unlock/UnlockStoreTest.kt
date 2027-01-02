package com.ericedouard.life.unlock

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.PhoneProtection
import com.ericedouard.life.answers.passed
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.signin.FakeMacPasswordKey
import com.ericedouard.life.signin.MacPassword
import com.ericedouard.life.signin.PhoneBiometry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.security.SecureRandom
import java.util.Base64

/**
 * Pure-JVM unit tests for Order C3 (`UnlockState`, `UnlockResult`, `UnlockMemory`, `UnlockTry`, `UnlockStore`,
 * and `UnlockAPI` over `FakeLife`). Mirrors `UnlockStateTests.swift` and `UnlockStoreTests.swift`.
 */
class UnlockStoreTest {
    private val link = "linkofthepairedcomputer0000000000"
    private val otherLink = "anotherpairedcomputer000000000000"
    private val readyBiometry = PhoneBiometry(available = true)
    private val noBiometry = PhoneBiometry(available = false, status = PhoneBiometry.Status.NotEnrolled)

    private class FakeUnlockTransport(
        var start: () -> UnlockStartAnswer = { throw RuntimeException("offline") },
        var finish: (ByteArray) -> UnlockFinishAnswer = { throw RuntimeException("lost") },
    ) : UnlockTransport {
        val sealedSent = mutableListOf<ByteArray>()
        override suspend fun startUnlock(): UnlockStartAnswer = start()
        override suspend fun finishUnlock(sealed: ByteArray): UnlockFinishAnswer {
            sealedSent += sealed
            return finish(sealed)
        }
    }

    private fun settingsView(isOn: Boolean?, isMac: Boolean = true, isLocked: Boolean? = true): SettingsView {
        val row = """{"key":"${SettingsMap.UNLOCK_FROM_PHONE}","label":"Unlock from phone","section":"host","value":${isOn ?: false},"isChanged":true,"isUnavailable":${isOn == null}}"""
        val host = if (isMac) ""","hostUnlock":{"isLocked":${isLocked?.toString() ?: "null"}}""" else ""
        val obj = Json.parseToJsonElement("""{"sections":[],"settings":[$row],"macSteps":[]$host}""").jsonObject
        return SettingsView.of(obj)
    }

    private fun harness(
        prefs: FakePreferences = FakePreferences(),
        key: FakeMacPasswordKey = FakeMacPasswordKey(),
        biometryAvailable: () -> Boolean = { true },
        biometricOutcome: () -> Outcome = { passed() },
        biometry: () -> PhoneBiometry = { if (biometryAvailable()) readyBiometry else noBiometry },
        feel: (Boolean) -> Unit = {},
    ): Triple<UnlockStore, MacPassword, CoroutineScope> {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val passwords = MacPassword(
            prefs = prefs,
            key = key,
            hasBiometry = biometryAvailable,
            authenticate = { passed() },
            authenticateBiometric = { _, _ -> biometricOutcome() },
        )
        val store = UnlockStore(
            passwords = passwords,
            prefs = prefs,
            scope = scope,
            biometry = biometry,
            feel = feel,
            unlockedForMillis = 20L,
            busyForMillis = 20L,
            slowAfterMillis = 50L,
        )
        store.paired(link)
        return Triple(store, passwords, scope)
    }

    private fun randomKeyPair(): Pair<ByteArray, String> {
        val sk = ByteArray(32).also(SecureRandom()::nextBytes)
        val pk = Base64.getEncoder().encodeToString(UnlockSeal.publicKey(sk))
        return sk to pk
    }

    @Test fun unlockStateSaysWhatIsMissing() {
        val saved = UnlockMemory().saved()
        val onLocked = settingsView(isOn = true, isLocked = true)
        val onOpen = settingsView(isOn = true, isLocked = false)

        val readyLocked = UnlockState.of(onLocked, saved, hasBiometry = true)
        assertEquals(UnlockState.Ready(isUntried = true, isOpen = false), readyLocked)
        assertEquals("Unlock your computer", readyLocked.keyTitle)
        assertNull(readyLocked.note(readyBiometry))
        assertTrue(readyLocked.canUnlockNow && !readyLocked.isOpen && readyLocked.isUntried)

        val readyOpen = UnlockState.of(onOpen, saved, hasBiometry = true)
        assertEquals(UnlockState.Ready(isUntried = true, isOpen = true), readyOpen)
        assertEquals("Your computer is unlocked", readyOpen.keyTitle)
        assertEquals("Your computer is unlocked", readyOpen.summary(readyBiometry))
        assertNull(readyOpen.note(readyBiometry))
        assertTrue(!readyOpen.canUnlockNow && readyOpen.isOpen && readyOpen.isUntried)

        // Pending post-save confirmation keeps Unlock ready even while a pre-save view still says off.
        val pendingOpen = UnlockState.of(
            settingsView(isOn = false, isLocked = false),
            saved,
            hasBiometry = true,
            isSwitchConfirmed = true,
        )
        assertEquals(UnlockState.Ready(isUntried = true, isOpen = true), pendingOpen)

        assertEquals(
            UnlockTrouble.NoBiometry.title(noBiometry),
            UnlockState.of(onLocked, saved, hasBiometry = false).note(noBiometry),
        )
        assertEquals("Tap to turn on", UnlockState.of(onLocked, UnlockMemory(), hasBiometry = true).note(readyBiometry))
        assertEquals("Type it again", UnlockState.of(onLocked, UnlockMemory().forgot(UnlockMemory.Again.Wrong), hasBiometry = true).note(readyBiometry))
        assertEquals(UnlockState.Off, UnlockState.of(settingsView(isOn = false), saved, hasBiometry = true))
        assertEquals(UnlockState.AtComputerOnly, UnlockState.of(settingsView(isOn = true, isMac = false), saved, hasBiometry = true))
        assertEquals(UnlockState.Unknown, UnlockState.of(settingsView(isOn = null), saved, hasBiometry = true))
        assertEquals(UnlockState.Unknown, UnlockState.of(null, saved, hasBiometry = true))
    }

    @Test fun everyOutcomeShowsItsScreenAndKeepsOrForgetsThePassword() {
        fun finish(outcome: String, why: String? = null) = UnlockResult.ofFinish(UnlockFinishAnswer(outcome, why))
        val rows = listOf(
            Triple(finish("unlocked"), UnlockResult.Shows.Unlocked, false),
            Triple(finish("refused", "busy"), UnlockResult.Shows.StillUnlocking, false),
            Triple(finish("wrong"), UnlockResult.Shows.Trouble(UnlockTrouble.Wrong), true),
            Triple(finish("unknown"), UnlockResult.Shows.Trouble(UnlockTrouble.Unsure), false),
            Triple(UnlockResult.ofFinish(null), UnlockResult.Shows.Trouble(UnlockTrouble.Unsure), false),
            Triple(finish("unknown", "time-limit"), UnlockResult.Shows.Trouble(UnlockTrouble.Unsure), false),
            Triple(finish("refused", "fill-refused"), UnlockResult.Shows.Trouble(UnlockTrouble.Unsure), false),
            Triple(finish("refused", "field-changed"), UnlockResult.Shows.Trouble(UnlockTrouble.Unsure), false),
            Triple(finish("refused", "ended"), UnlockResult.Shows.Trouble(UnlockTrouble.Unsure), false),
            Triple(finish("refused", "not-typed"), UnlockResult.Shows.Trouble(UnlockTrouble.Unsure), false),
            Triple(finish("not-cleared"), UnlockResult.Shows.Trouble(UnlockTrouble.LeftTyped), false),
            Triple(finish("not-cleared", "wrong"), UnlockResult.Shows.Trouble(UnlockTrouble.LeftTyped), true),
            Triple(UnlockResult.ofRefusal("not-locked"), UnlockResult.Shows.Trouble(UnlockTrouble.AlreadyOpen), false),
            Triple(UnlockResult.ofRefusal("no-field"), UnlockResult.Shows.Trouble(UnlockTrouble.NoField), false),
            Triple(UnlockResult.ofRefusal("other-user"), UnlockResult.Shows.Trouble(UnlockTrouble.AnotherUser), false),
            Triple(UnlockResult.ofRefusal("field-disabled"), UnlockResult.Shows.Trouble(UnlockTrouble.MustWait), false),
            Triple(UnlockResult.outOfReach, UnlockResult.Shows.Trouble(UnlockTrouble.OutOfReach), false),
            Triple(UnlockResult.ofRefusal("off"), UnlockResult.Shows.Off, true),
            Triple(UnlockResult.ofRefusal("no-accessibility"), UnlockResult.Shows.AllowTyping, false),
            Triple(UnlockResult.ofRefusal("no-post-access"), UnlockResult.Shows.AllowTyping, false),
            Triple(UnlockResult.ofRefusal("unavailable"), UnlockResult.Shows.Trouble(UnlockTrouble.Unsure), false),
        )
        for ((result, expectedShows, expectedForgets) in rows) {
            assertEquals(expectedShows, result.shows)
            assertEquals(expectedForgets, result.forgets)
        }
    }

    @Test fun tryAsksBiometricsOnlyWhenComputerIsReadyAndSendsSealedBytes() = runBlocking {
        val (sk, pkB64) = randomKeyPair()
        val transport = FakeUnlockTransport()
        var asked = 0

        suspend fun attempt(kept: MacPassword.Kept) = UnlockTry.run(
            api = transport,
            password = { asked++; kept },
            sending = {},
        )

        assertEquals(UnlockTry.End.OutOfReach, attempt(MacPassword.Kept.Read("made-up")))
        transport.start = { UnlockStartAnswer("refused", why = "no-field") }
        assertEquals(UnlockTry.End.Refused("no-field"), attempt(MacPassword.Kept.Read("made-up")))
        assertEquals(0, asked)

        transport.start = { UnlockStartAnswer("ready", key = pkB64) }
        assertEquals(UnlockTry.End.Cancelled, attempt(MacPassword.Kept.Cancelled("cancelled")))
        assertEquals(UnlockTry.End.BiometryChanged, attempt(MacPassword.Kept.Gone))
        assertTrue(transport.sealedSent.isEmpty())

        // Lost finish response returns Answered(null) and sends only once.
        assertEquals(UnlockTry.End.Answered(null), attempt(MacPassword.Kept.Read("made-up")))
        transport.finish = { UnlockFinishAnswer("unlocked") }
        assertEquals(UnlockTry.End.Answered(UnlockFinishAnswer("unlocked")), attempt(MacPassword.Kept.Read("made-up")))
        assertEquals(2, transport.sealedSent.size)
        assertEquals(UnlockSeal.SEALED_BYTES, transport.sealedSent[0].size)
        assertEquals("made-up", UnlockSeal.open(transport.sealedSent[0], sk))
    }

    @Test fun redCardStaysUntilFieldClearedOrComputerReadsOpen() {
        var held = UnlockMemory().saved().took(UnlockResult.ofFinish(UnlockFinishAnswer("not-cleared")))
        assertTrue(held.isLeftTyped)
        for (result in listOf(UnlockResult.outOfReach, UnlockResult.ofRefusal("no-field"), UnlockResult.ofFinish(null))) {
            held = held.took(result)
            assertTrue(held.isLeftTyped)
        }
        for (clearing in listOf(
            UnlockResult.ofFinish(UnlockFinishAnswer("unknown", cleared = true)),
            UnlockResult.ofFinish(UnlockFinishAnswer("unlocked")),
            UnlockResult.ofRefusal("not-locked"),
        )) {
            assertFalse(held.took(clearing).isLeftTyped)
        }
    }

    @Test fun staleReadMidSaveAndPostSaveRules() = runBlocking {
        val prefs = FakePreferences()
        val key = FakeMacPasswordKey()
        val (store, passwords, scope) = harness(prefs, key)
        try {
            val offOpen = settingsView(isOn = false, isLocked = false)
            val onOpen = settingsView(isOn = true, isLocked = false)
            val onLocked = settingsView(isOn = true, isLocked = true)

            // Pre-save settings read starts before save finishes.
            val staleToken = store.beginRead()
            assertEquals(
                UnlockStore.Save.Kept,
                store.save("made-up") {
                    store.read(offOpen) // mid-save off read must be ignored
                    null
                },
            )
            assertTrue(passwords.isKept(link) && store.memory.hasPassword && store.memory.isUntried)
            assertEquals(UnlockState.Ready(isUntried = true, isOpen = true), store.state(offOpen))

            // Late pre-save read must NOT undo enablement.
            store.read(offOpen, staleToken)
            assertTrue(passwords.isKept(link) && store.memory.hasPassword)
            assertEquals(UnlockState.Ready(isUntried = true, isOpen = true), store.state(offOpen))

            // Fresh post-save read confirms on.
            val freshOn = store.beginRead()
            store.read(onOpen, freshOn)
            assertEquals(UnlockState.Ready(isUntried = true, isOpen = true), store.state(onOpen))
            assertEquals(UnlockState.Ready(isUntried = true, isOpen = false), store.state(onLocked))

            // Relaunch preserves enabled state for the same pairing.
            val (relaunched, _, scope2) = harness(prefs, key)
            try {
                assertTrue(relaunched.memory.hasPassword && relaunched.memory.isUntried)
                assertEquals(UnlockState.Ready(isUntried = true, isOpen = false), relaunched.state(onLocked))

                // Fresh post-save off read forgets the password.
                val freshOff = relaunched.beginRead()
                relaunched.read(offOpen, freshOff)
                assertFalse(passwords.isKept(link))
                assertFalse(relaunched.memory.hasPassword)
                assertEquals(UnlockState.Off, relaunched.state(offOpen))
            } finally {
                scope2.cancel()
            }
        } finally {
            scope.cancel()
        }
    }

    /** A finger or face not set up is his to add; a phone without the sensor, or one that can't say, has nothing to set up. */
    @Test fun onlyBiometricsNotSetUpAreSaidToBeMissing() = runBlocking {
        for (code in listOf(1, 11, 12, 15, -1)) {
            val biometry = PhoneBiometry.fromCode(code)
            val (store, _, scope) = harness(biometry = { biometry })
            try {
                val failed = store.run(FakeUnlockTransport(), isOutOfReach = false, state = UnlockState.NoBiometry) as HostUnlock.Outcome.Failed
                assertEquals("$code", PhoneProtection.Biometrics.takeIf { code == 11 }, failed.missing)
                assertEquals(biometry.help, failed.why)
            } finally {
                scope.cancel()
            }
        }
    }

    @Test fun nothingIsKeptWhenSwitchRefusesOrBiometryIsLocked() = runBlocking {
        var outcome: Outcome = passed()
        val (store, passwords, scope) = harness(biometricOutcome = { outcome })
        try {
            assertEquals(
                UnlockStore.Save.Refused("Your computer is out of reach"),
                store.save("made-up") { "Your computer is out of reach" },
            )
            assertFalse(passwords.isKept(link) || store.memory.hasPassword)

            outcome = Outcome.NotPassed("Too many tries.", isLockout = true)
            var turnedOn = false
            assertEquals(
                UnlockStore.Save.BiometryLocked,
                store.save("made-up") {
                    turnedOn = true
                    null
                },
            )
            assertFalse(turnedOn || passwords.isKept(link) || store.memory.hasPassword)
        } finally {
            scope.cancel()
        }
    }

    @Test fun sharedMacPasswordWithAdminAndRedCardAndBusyUnlock() = runBlocking {
        val (store, passwords, scope) = harness()
        try {
            assertEquals(UnlockStore.Save.Kept, store.save("made-up") { null })
            assertTrue(passwords.isKept(link))

            // Admin refusal updates Unlock memory.
            passwords.forget(link)
            store.adminRefused()
            assertEquals(UnlockMemory.Again.Wrong, store.memory.again)
            assertFalse(store.memory.hasPassword)

            // Save again, trigger not-cleared + wrong: forgets password AND keeps red card.
            assertEquals(UnlockStore.Save.Kept, store.save("made-up-2") { null })
            val (_, pkB64) = randomKeyPair()
            val transport = FakeUnlockTransport(
                start = { UnlockStartAnswer("ready", key = pkB64) },
                finish = { UnlockFinishAnswer("not-cleared", why = "wrong") },
            )
            val ready = UnlockState.Ready(isUntried = true, isOpen = false)
            assertTrue(store.run(transport, isOutOfReach = false, state = ready) is HostUnlock.Outcome.Failed)
            assertFalse(passwords.isKept(link) || store.memory.hasPassword)
            assertTrue(store.memory.isLeftTyped && store.trouble == UnlockTrouble.LeftTyped)

            // Computer reading locked/unknown keeps red card; open clears it.
            store.read(settingsView(isOn = true, isLocked = null))
            store.read(settingsView(isOn = true, isLocked = true))
            assertTrue(store.memory.isLeftTyped && store.trouble == UnlockTrouble.LeftTyped)
            store.read(settingsView(isOn = true, isLocked = false))
            assertFalse(store.memory.isLeftTyped)
            assertNull(store.trouble)

            // Busy computer returns to idle, then successful unlock returns HostUnlock.Outcome.Unlocked.
            assertEquals(UnlockStore.Save.Kept, store.save("made-up-3") { null })
            transport.start = { UnlockStartAnswer("refused", why = "busy") }
            assertTrue(store.run(transport, isOutOfReach = false, state = ready) is HostUnlock.Outcome.Failed)
            assertEquals(UnlockStore.Phase.Sending(isSlow = true), store.phase)
            delay(60)
            assertEquals(UnlockStore.Phase.Idle, store.phase)

            transport.start = { UnlockStartAnswer("ready", key = pkB64) }
            transport.finish = { UnlockFinishAnswer("unlocked") }
            val unlocked = store.run(transport, isOutOfReach = false, state = ready)
            assertTrue(unlocked is HostUnlock.Outcome.Unlocked)
            assertEquals(UnlockStore.Phase.Unlocked, store.phase)
            assertFalse(store.memory.isUntried)
            delay(60)
            assertEquals(UnlockStore.Phase.Idle, store.phase)
        } finally {
            scope.cancel()
        }
    }

    /** See my computer kept offering Unlock to a computer that was open already, because its answer read as a failure. */
    @Test fun aComputerOpenAlreadyIsNoFailureAndNoUnlock() = runBlocking {
        val felt = mutableListOf<Boolean>()
        val (store, _, scope) = harness(feel = { felt += it })
        try {
            assertEquals(UnlockStore.Save.Kept, store.save("made-up") { null })
            val transport = FakeUnlockTransport(start = { UnlockStartAnswer("refused", why = "not-locked") })
            val ready = UnlockState.Ready(isUntried = false, isOpen = false)
            var refreshes = 0
            assertTrue(store.run(transport, isOutOfReach = false, state = ready) { refreshes++ } is HostUnlock.Outcome.AlreadyOpen)
            assertEquals(1, refreshes)
            assertEquals(listOf(true), felt)
            assertTrue(transport.sealedSent.isEmpty())
            transport.start = { UnlockStartAnswer("refused", why = "no-field") }
            assertTrue(store.run(transport, isOutOfReach = false, state = ready) is HostUnlock.Outcome.Failed)
            assertEquals(listOf(true, false), felt)
        } finally {
            scope.cancel()
        }
    }

    /** The owner's case: a phone that doesn't keep the password says so before the tap, and never answers with a settings label. */
    @Test fun aPhoneWithoutThePasswordAsksForItAndEveryRefusalSaysWhatToDo() = runBlocking {
        val (store, passwords, scope) = harness()
        try {
            val on = settingsView(isOn = true)
            assertTrue(store.needsSetUp && store.state(on).needsPassword && store.state(settingsView(isOn = false)).needsPassword)
            assertEquals(UnlockStore.Save.Kept, store.save("made-up") { null })
            assertFalse(store.needsSetUp || store.state(on).needsPassword)
            // Gone from the keystore behind its back, as on a phone it was never typed on.
            passwords.forget(link)
            assertTrue(store.needsSetUp && store.state(on).needsPassword)

            fun why(state: UnlockState) = runBlocking {
                (store.run(FakeUnlockTransport(), isOutOfReach = false, state = state) as HostUnlock.Outcome.Failed).why
            }
            assertEquals("This phone doesn’t have your computer’s password yet. Tap Unlock to type it.", why(store.state(on)))
            assertEquals("Your computer didn’t answer. Try again.", why(UnlockState.Unknown))
            assertEquals("A Windows computer can’t be unlocked from a phone.", why(UnlockState.AtComputerOnly))
        } finally {
            scope.cancel()
        }
        // Without biometrics it can't be set up here: nothing is promised.
        val (bare, _, bareScope) = harness(biometryAvailable = { false })
        assertFalse(bare.needsSetUp)
        bareScope.cancel()
    }

    @Test fun vaultDeleteKeepsThePasswordOnWriteFailureAndAllowsRetry() = runBlocking {
        val prefs = FakePreferences()
        val (store, passwords, scope) = harness(prefs)
        try {
            assertEquals(UnlockStore.Save.Kept, store.save("first") { null })
            assertFalse(store.forget(otherLink))
            prefs.isFull = true
            assertFalse(store.forget(link))
            assertTrue(store.memory.hasPassword && passwords.isKept(link))
            prefs.isFull = false
            assertTrue(store.forget(link))
            assertFalse(store.memory.hasPassword || passwords.isKept(link))
            assertTrue(store.forget(link))
        } finally {
            scope.cancel()
        }
    }

    @Test fun pairingChangeAndConcurrentForgetClearUnlockAndIgnoreOldReads() = runBlocking {
        val (store, passwords, scope) = harness()
        try {
            val onLocked = settingsView(isOn = true, isLocked = true)
            val offLocked = settingsView(isOn = false, isLocked = true)

            assertEquals(UnlockStore.Save.Kept, store.save("first") { null })
            val oldToken = store.beginRead()

            // Turning off mid-change wins over the older save.
            val cancelled = store.save("second") {
                assertTrue(store.forget(link))
                null
            }
            assertEquals(UnlockStore.Save.Cancelled, cancelled)
            assertFalse(passwords.isKept(link) || store.memory.hasPassword)

            // Save again, then swap pairing: old password swept & old token ignored.
            assertEquals(UnlockStore.Save.Kept, store.save("first-again") { null })
            store.paired(otherLink)
            assertFalse(passwords.isKept(link))
            assertFalse(store.memory.hasPassword)

            assertEquals(UnlockStore.Save.Kept, store.save("other-pass") { null })
            store.read(offLocked, oldToken)
            assertTrue(passwords.isKept(otherLink) && store.memory.hasPassword)
            assertEquals(UnlockState.Ready(isUntried = true, isOpen = false), store.state(onLocked))

            // Unpair wipes everything.
            store.paired(null)
            assertFalse(passwords.isKept(otherLink))
            assertFalse(store.memory.hasPassword)
        } finally {
            scope.cancel()
        }
    }

    @Test fun unlockOffReadDoesNotWipeAdminOnlyPassword() = runBlocking {
        val (store, passwords, scope) = harness()
        try {
            // Password stored directly by C5 Admin; Unlock memory has hasPassword == false.
            assertTrue(passwords.keep("admin-only-pass", link, "Save password"))
            assertTrue(passwords.isKept(link))
            assertFalse(store.memory.hasPassword)

            store.read(settingsView(isOn = false, isLocked = true))
            assertTrue("Admin-only password must survive Unlock off read", passwords.isKept(link))
            assertFalse(store.memory.hasPassword)
        } finally {
            scope.cancel()
        }
    }

    @Test fun unlockApiEnforcesMacLinkOnlyAndWireContract() = runBlocking {
        FakeLife().use { life ->
            val credentials = life.pair()
            val memory = FakeLife.Memory(credentials)
            val requests = mutableListOf<Pair<String, String>>()
            val (sk, pkB64) = randomKeyPair()
            life.signIn = { path, body ->
                requests += path to body
                when (path) {
                    "/unlock/start" -> 200 to """{"status":"ready","key":"$pkB64"}"""
                    "/unlock/finish" -> 200 to """{"outcome":"unlocked","cleared":true}"""
                    else -> 404 to ""
                }
            }

            // Production mode (`trustsLoopback = false`) without a Mac link refuses locally and hits nothing.
            val strictApi = LifeAPI(MCPClient(memory, trustsLoopback = false), credentials.pairingId)
            try {
                strictApi.startUnlock()
                fail("Expected strictApi.startUnlock() to refuse without Mac link")
            } catch (e: LifeError.Failed) {
                assertEquals(MCPClient.NOT_ENCRYPTED, e.reason)
            }
            try {
                strictApi.finishUnlock(ByteArray(UnlockSeal.SEALED_BYTES))
                fail("Expected strictApi.finishUnlock() to refuse without Mac link")
            } catch (e: LifeError.Failed) {
                assertEquals(MCPClient.NOT_ENCRYPTED, e.reason)
            }
            assertTrue("No network request may leave without Mac link", requests.isEmpty())

            // Over trusted loopback test channel, verify exact POST /unlock/start + /unlock/finish JSON wire contract.
            val api = LifeAPI(MCPClient(memory, trustsLoopback = true), credentials.pairingId)
            val start = api.startUnlock()
            assertEquals("ready", start.status)
            val sealed = UnlockSeal.seal("wire-pass", checkNotNull(UnlockSeal.decodePublicKey(start.key)))
            val finish = api.finishUnlock(sealed)
            assertEquals("unlocked", finish.outcome)
            assertEquals(true, finish.cleared)

            assertEquals(listOf("/unlock/start", "/unlock/finish"), requests.map { it.first })
            val sentSealedB64 = Json.parseToJsonElement(requests[1].second).jsonObject["sealed"]?.jsonPrimitive?.content
            assertNotNull(sentSealedB64)
            val sentBytes = Base64.getDecoder().decode(sentSealedB64)
            assertEquals(UnlockSeal.SEALED_BYTES, sentBytes.size)
            assertEquals("wire-pass", UnlockSeal.open(sentBytes, sk))
        }
    }

    @Test fun wakingCaptionDoesNotPromptBiometricsBeforeComputerIsReady() = runBlocking {
        assertEquals("Waking your computer…", UnlockStore.Phase.Looking.caption)
        assertEquals("Checking it’s you…", UnlockStore.Phase.Confirming.caption)
        assertTrue(UnlockStore.Phase.Confirming.isBusy)

        var prompted = 0
        val (store, passwords, scope) = harness(
            biometricOutcome = {
                prompted++
                passed()
            },
        )
        try {
            assertEquals(UnlockStore.Save.Kept, passwords.keep("made-up", link, "Save").let { if (it) UnlockStore.Save.Kept else UnlockStore.Save.NotKept })
            prompted = 0
            val transport = FakeUnlockTransport(
                start = { UnlockStartAnswer(status = "refused", why = "no-field") },
            )
            store.run(
                api = transport,
                isOutOfReach = false,
                state = UnlockState.Ready(isUntried = true, isOpen = false),
            )
            assertEquals("Must not prompt biometrics when start is refused", 0, prompted)
            assertEquals(UnlockStore.Phase.Idle, store.phase)
            assertEquals(UnlockTrouble.NoField, store.trouble)
        } finally {
            scope.cancel()
        }
    }
}
