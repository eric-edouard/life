package com.ericedouard.life.pendant

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.settings.phone.PhoneSettings
import com.ericedouard.life.settings.phone.PhoneSettings.Companion.ANDROID_SYNC_ON
import com.ericedouard.life.settings.SettingsModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** His sync switch end to end: the real store on made-up preferences, the real settings path, a made-up Life. */
class SyncSwitchTest {
    private val life = FakeLife()
    private val credentials = life.pair()
    private val client = MCPClient(FakeLife.Memory(credentials))
    private val prefs = FakePreferences()
    @Volatile private var lifeOn: Boolean? = null
    @Volatile private var isDown = false
    /** Runs as Life is told, before it answers. */
    @Volatile private var asLifeIsTold: () -> Unit = {}
    /** Each value Life was told. */
    private val told = mutableListOf<Boolean>()
    private var isRunning = false
    private var asks = 0
    private var isGranted = true

    @After fun stop() = life.close()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            if (isDown) {
                exchange.answer(502)
            } else {
                if (params["name"]!!.jsonPrimitive.content == "change_setting") {
                    asLifeIsTold()
                    val change = params["arguments"]!!.jsonObject["changes"]!!.jsonArray.single().jsonObject
                    lifeOn = change["value"]!!.jsonPrimitive.boolean.also(told::add)
                }
                val row = """{"key":"$ANDROID_SYNC_ON","label":"Sync","section":"pendant","control":{"kind":"switch"},"value":$lifeOn,"isChanged":true}"""
                val text = Json.encodeToString("""{"sections":[],"settings":[$row]}""")
                exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":$text}]}}""")
            }
        }
    }

    /** The app as it starts: everything read again from what the phone keeps. */
    private class App(val pendant: PendantStore, val settings: SettingsModel, val sync: SyncSwitch)

    private fun CoroutineScope.app(): App {
        val pendant = PendantStore(prefs)
        val settings = SettingsModel({ LifeAPI(client, credentials.pairingId) }, this)
        val sync = SyncSwitch(
            pendant, settings, this, start = { isRunning = true }, stop = { isRunning = false }, isGranted = { isGranted },
            askPermissions = { asks++ },
        )
        return App(pendant, settings, sync)
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }

    /** What an app from before this change left on the phone. */
    private fun kept(isOn: Boolean, isKept: Boolean) = prefs.edit().putBoolean("syncOn", isOn).putBoolean("syncOnKept", isKept).commit()

    // Regression case: android-sync-off-out-of-reach.
    @Test fun offOutOfReachHoldsHereAndReachesLifeLater() = runBlocking<Unit> {
        kept(isOn = true, isKept = true)
        lifeOn = true
        isRunning = true
        val app = app()
        app.sync.follow()
        isDown = true
        app.sync.set(false)
        assertFalse("off at once", isRunning || PendantStore(prefs).isSyncOn)
        settled()
        app.sync.follow()
        isDown = false
        // A read of Settings alone neither undoes it nor shows it on.
        app.settings.refresh()
        assertFalse(isRunning)
        assertEquals(JsonPrimitive(false), app.settings.shown(app.settings.view!!.setting(ANDROID_SYNC_ON)!!))
        // The app is started again before Life ever had it.
        val later = app()
        assertEquals(false, later.pendant.syncOwed)
        later.sync.follow()
        settled()
        assertEquals(listOf(false), told)
        assertEquals(0, asks)
        assertFalse(isRunning || later.pendant.isSyncOn)
        assertNull("no longer owed", later.pendant.syncOwed)
        // From here on Life's wins again.
        lifeOn = true
        later.sync.follow()
        assertEquals(0, asks)
        assertTrue(isRunning && later.pendant.isSyncOn)
        settled()
        assertEquals("Life's own value is never echoed", listOf(false), told)
    }

    /** An app from before Life held the switch, updated: a sync it had on goes up, an off he sets first is what goes up. */
    @Test fun anUpdatedAppGivesLifeItsOwnSwitchFirst() = runBlocking<Unit> {
        for (before in listOf(null, false)) {
            told.clear()
            kept(isOn = true, isKept = false)
            lifeOn = before
            val app = app()
            app.sync.follow()
            settled()
            assertEquals(listOf(true), told)
            assertTrue(app.pendant.isSyncOn && app.pendant.isSyncOnKept)
        }
        told.clear()
        kept(isOn = true, isKept = false)
        lifeOn = true
        isDown = true
        app().sync.set(false)
        settled()
        isDown = false
        val updated = app()
        updated.sync.follow()
        settled()
        assertEquals(listOf(false), told)
        assertFalse(updated.pendant.isSyncOn)
        assertEquals(0, asks)
    }

    // Regression case: android-sync-owed-outlives-the-screen.
    @Test fun whatIsOwedIsSettledThoughHeLeavesTheScreen() = runBlocking<Unit> {
        kept(isOn = true, isKept = false)
        lifeOn = false
        val app = app()
        val screen = launch { app.sync.follow() }
        asLifeIsTold = { screen.cancel() }
        // What it leaves running in the app's scope starts only as it ends.
        screen.join()
        settled()
        assertEquals(listOf(true), told)
        assertTrue("no longer owed", app.pendant.isSyncOnKept && app.pendant.syncOwed == null)
        // Turned off in Life since: nothing this phone stood for hides it.
        lifeOn = false
        app.settings.refresh()
        assertEquals(JsonPrimitive(false), app.settings.shown(app.settings.view!!.setting(ANDROID_SYNC_ON)!!))
    }

    // Regression case: android-sync-setting. Every first-run, kept, local and server combination, with nothing owed.
    @Test fun followReconcilesEveryCombination() = runBlocking<Unit> {
        val either = listOf(false, true)
        for (granted in either) for (isKept in either) for (isOn in either) for (remote in listOf(null, false, true)) {
            isGranted = granted
            told.clear()
            asks = 0
            isRunning = isOn
            kept(isOn, isKept)
            lifeOn = remote
            val app = app()
            app.sync.follow()
            settled()
            val name = "granted=$granted kept=$isKept local=$isOn remote=$remote"
            val goesUp = !isKept && isOn && remote != true
            assertEquals(name, if (goesUp) listOf(true) else emptyList<Boolean>(), told)
            assertEquals("following never opens Android's question: $name", 0, asks)
            assertEquals(name, if (isOn) goesUp || remote != false else remote == true && granted, app.pendant.isSyncOn)
            assertEquals(name, app.pendant.isSyncOn, isRunning)
        }
    }

    // Regression case: android-sync-resume-without-echo.
    @Test fun lifesOnWaitsForNearbyDevicesAndARefusedTapTurnsLifeOff() = runBlocking<Unit> {
        lifeOn = true
        isGranted = false
        val app = app()
        app.sync.follow()
        assertFalse(isRunning)
        assertTrue(told.isEmpty())
        isGranted = true
        app.sync.follow()
        assertTrue(isRunning)
        settled()
        assertTrue("Life's own value is never echoed", told.isEmpty())
        app.sync.answered(isGranted = false)
        settled()
        assertEquals(listOf(false), told)
        app.sync.follow()
        assertFalse(isRunning)
        assertEquals(0, asks)
    }

    /** On in Life, wanted on this phone, and Android's question closed unanswered: he refused nothing. */
    @Test fun aQuestionClosedUnansweredLeavesSyncAsItWasInLife() = runBlocking<Unit> {
        lifeOn = true
        isGranted = false
        val app = app()
        app.sync.follow()
        app.sync.set(true)
        app.sync.answered(isGranted = false, isClosed = true)
        settled()
        assertTrue("Life is told nothing", told.isEmpty())
        assertFalse(isRunning)
        assertEquals("his next tap asks again", NearbyAccess.NotAsked, app.sync.access)
        isGranted = true
        app.sync.follow()
        assertTrue("allowed since, Life's on holds here", isRunning)
    }

    /** The Pendant page and setup's step both send him to Android's Settings, or neither does. Else their button asks. */
    private fun App.sendsToSettings(): Boolean {
        val page = PendantReading.of(pendant.status.value, hasPendant = false, pendant.isSyncOn, sync.access, PhoneSettings(), now = 0).problems
        return sync.access.needsSettings(pendant.isSyncOn).also { assertEquals("the page says as setup does", it, PendantProblem.NotAllowed in page) }
    }

    @Test fun nearbyDevicesRefusedTakenBackOrAllowedIsSaidTheSameOnThePageAndInSetup() = runBlocking<Unit> {
        isGranted = false
        val app = app()
        assertFalse("never asked", app.sendsToSettings())
        app.sync.answered(isGranted = false)
        app.sync.cameBack()
        assertEquals(NearbyAccess.NotAsked, app.sync.access)
        assertFalse("refused once, Android asks again", app.sendsToSettings())
        app.sync.answered(isGranted = false, isForGood = true)
        app.sync.cameBack()
        assertTrue("refused for good", app.sendsToSettings())
        // Allowed in Android's Settings: his next tap asks nothing, and turns sync on.
        isGranted = true
        app.sync.cameBack()
        assertEquals(NearbyAccess.Allowed, app.sync.access)
        assertFalse(app.sendsToSettings() || app.pendant.isSyncOn)
        app.sync.answered(isGranted = true)
        assertFalse(app.sendsToSettings())
        assertTrue(app.pendant.isSyncOn)
        settled()
        // Taken back there with sync on: Android ends the app, and it starts again; or it is still there.
        isGranted = false
        val again = app()
        app.sync.cameBack()
        for (one in listOf(app, again)) assertTrue("taken back later", one.pendant.isSyncOn && one.sendsToSettings())
        isGranted = true
        again.sync.cameBack()
        assertFalse(again.sendsToSettings())
        assertTrue("sync was never turned off", again.pendant.isSyncOn)
        settled()
    }

    @Test fun leavingBeforeAnOmiIsPickedTurnsTheLookingOffAlone() = runBlocking<Unit> {
        val app = app()
        app.settings.refresh()
        app.sync.look()
        app.sync.answered(isGranted = true)
        settled()
        // The app was ended meanwhile.
        val again = app()
        again.sync.stopLooking()
        settled()
        assertFalse(isRunning || again.pendant.isSyncOn)
        assertEquals(false, lifeOn)
        // Twice, with Life not told yet of the first.
        app.settings.refresh()
        repeat(2) {
            app.sync.look()
            app.sync.answered(isGranted = true)
            app.sync.stopLooking()
            assertFalse(isRunning)
        }
        settled()
        app.sync.look()
        app.sync.answered(isGranted = true)
        app.sync.pair(PendantKind.Omi, "AA:BB:CC:DD:EE:FF")
        app.sync.stopLooking()
        settled()
        assertTrue(isRunning && app.pendant.isSyncOn)
    }

    /** An Omi picked after a Limitless Pendant was forgotten is an Omi, and sync goes on with it. */
    @Test fun whatHePicksIsKeptAsWhatItIs() = runBlocking<Unit> {
        lifeOn = false
        val app = app()
        app.pendant.kind = PendantKind.Limitless
        app.sync.askToLook()
        assertTrue("Nearby devices is allowed: nothing to ask, nothing on yet", asks == 0 && !app.pendant.isSyncOn)
        app.sync.pair(PendantKind.Omi, "AA:BB:CC:DD:EE:FF")
        settled()
        assertEquals(PendantKind.Omi, app.pendant.kind)
        assertEquals("AA:BB:CC:DD:EE:FF", app.pendant.recorder)
        assertTrue(isRunning && app.pendant.isSyncOn)
    }

    // Regression case: android-setup-back-keeps-sync-on.
    @Test fun leavingNeverTurnsOffWhatLookingDidNotTurnOn() = runBlocking<Unit> {
        // On in Life, waiting here for Nearby devices.
        lifeOn = true
        isGranted = false
        val app = app()
        app.sync.follow()
        app.sync.look()
        isGranted = true
        app.sync.answered(isGranted = true)
        app.sync.stopLooking()
        settled()
        assertTrue(isRunning && app.pendant.isSyncOn && lifeOn == true)
        // On here already.
        app.sync.stopLooking()
        // Turned on by his own switch, after a look he left.
        lifeOn = false
        app.sync.follow()
        app.sync.look()
        app.sync.answered(isGranted = true)
        app.sync.set(true)
        app.sync.answered(isGranted = true)
        app.sync.stopLooking()
        settled()
        assertTrue(isRunning && app.pendant.isSyncOn && lifeOn == true)
    }

    /** What Life has was never read: nobody knows whether his switch was on there. */
    @Test fun leavingChangesNothingWhileLifesSwitchIsUnknown() = runBlocking<Unit> {
        val app = app()
        app.sync.look()
        app.sync.answered(isGranted = true)
        app.sync.stopLooking()
        settled()
        assertTrue(isRunning && app.pendant.isSyncOn)
    }

    @Test fun hisTapOnGoesToLifeOnceItRunsHere() = runBlocking<Unit> {
        lifeOn = false
        val app = app()
        app.settings.refresh()
        app.settings.change(app.settings.view!!.setting(ANDROID_SYNC_ON)!!, JsonPrimitive(true))
        settled()
        assertEquals(1, asks)
        assertTrue("Life hears nothing before it runs", told.isEmpty())
        app.sync.answered(isGranted = true)
        settled()
        assertEquals(listOf(true), told)
        assertTrue(isRunning && app.pendant.isSyncOn && app.pendant.syncOwed == null)
    }

    /** A turned screen makes the switch again before or after the old one ends: the new one keeps his taps in Settings. */
    @Test fun aSwitchMadeAgainKeepsHisTaps() = runBlocking<Unit> {
        lifeOn = true
        val app = app()
        val again = SyncSwitch(app.pendant, app.settings, this, start = {}, stop = { isRunning = false }, isGranted = { true }, askPermissions = {})
        app.sync.release()
        app.settings.refresh()
        app.settings.change(app.settings.view!!.setting(ANDROID_SYNC_ON)!!, JsonPrimitive(false))
        settled()
        assertEquals(listOf(false), told)
        assertNull(app.pendant.syncOwed)
        again.release()
    }

    @Test fun pairingAnotherPendantClearsTheOldOne() = runBlocking<Unit> {
        var forgotten = 0
        val pendant = PendantStore(prefs)
        val settings = SettingsModel({ LifeAPI(client, credentials.pairingId) }, this)
        val sync = SyncSwitch(
            pendant, settings, this, start = { isRunning = true }, stop = { isRunning = false }, isGranted = { true },
            askPermissions = {}, forgotPendant = { forgotten++ },
        )
        lifeOn = true
        sync.pair(PendantKind.Limitless, "AA:BB:CC:DD:EE:01")
        assertEquals(1, forgotten)
        sync.pair(PendantKind.Limitless, "AA:BB:CC:DD:EE:01")
        assertEquals("same pendant keeps what was known", 1, forgotten)
        sync.pair(PendantKind.Omi, "AA:BB:CC:DD:EE:02")
        assertEquals("another pendant clears it", 2, forgotten)
        settled()
    }
}
