package com.ericedouard.life.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.snapshots.Snapshot
import com.ericedouard.life.App
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.settings.hub.SettingsPage
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.toasts.Toasts
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.ConnectionPool
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.phone.SleepChoices
import com.ericedouard.life.settings.privacy.choose

/** His changes end to end against a made-up Life on the loopback: shown at once, asked first, refused, out of reach. */
class SettingsModelTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    private val held = ConcurrentHashMap<String, JsonElement>(mapOf("look" to JsonPrimitive("auto"), "share" to JsonPrimitive(true), "backup" to JsonPrimitive(true), "words" to json("""["a","b"]"""),
        "sources" to json("""["mail","chat"]"""), NEVER to JsonPrimitive(true), KEEP to JsonPrimitive(false), LIGHT_OFF to JsonPrimitive(false)))
    @Volatile private var refusal: String? = null
    /** Life takes the change, then its answer is lost; and reads too when `isDown`. */
    @Volatile private var isAnswerLost = false
    @Volatile private var isDown = false
    /** Runs as Life gets a change, before it answers. */
    @Volatile private var onChange: () -> Unit = {}
    /** Each change Life got: its key, value and whether he confirmed. */
    private val changes: MutableList<Triple<String, JsonElement, Boolean>> = Collections.synchronizedList(mutableListOf())
    private val followed = mutableListOf<SettingsView>()

    @After fun stop() = life.close()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            var isError = false
            val name = params["name"]!!.jsonPrimitive.content
            val isChange = name == "change_setting"
            if (isChange) onChange()
            val text = if (name == "read_integrations") {
                "[]"
            } else if (isChange) {
                val arguments = params["arguments"]!!.jsonObject
                val change = arguments["changes"]!!.jsonArray.single().jsonObject
                val (key, value) = change["key"]!!.jsonPrimitive.content to change["value"]!!
                changes += Triple(key, value, arguments["confirmed"] != null)
                // A proxy's 502 alone (`isDown`) says nothing of whether Life ran it: here it did not.
                refusal?.also { isError = true } ?: "[]".also { if (!isDown || isAnswerLost) held[key] = value }
            } else {
                settings()
            }
            if (isDown || isAnswerLost && isChange) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":$isError,"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private fun settings(): String {
        fun row(key: String, control: String, default: String, rules: String = "", more: String = "", options: String = "[]") =
            """{"key":"$key","label":"$key","section":"general","control":{"kind":"$control","options":$options},"default":$default,"value":${held[key]},"isChanged":true,"rules":[$rules]$more}"""
        val rows = listOf(row("look", "pills", "\"auto\""), row("share", "switch", "false", "\"leaves\""), row("backup", "switch", "true", "\"disable\""), row("words", "list", "null"), row("sources", "multi", "null", options = """["mail","chat","notes"]"""), row(LIGHT_OFF, "switch", "false", "\"confirm\"", INFO),
            row(NEVER, "switch", "false"), row(KEEP, "switch", "false"))
        return """{"sections":[],"settings":[${rows.joinToString(",")}]}"""
    }

    private fun CoroutineScope.model(
        picked: (String, Boolean) -> Unit = { _, _ -> },
        answered: (String, Boolean) -> Unit = { _, _ -> },
    ): SettingsModel {
        store.held = life.pair()
        // No connection is kept between calls: one to a Life that stopped never opens, so the call never leaves.
        val http = LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build()
        val client = MCPClient(store, http = { http })
        return SettingsModel({ store.held?.let { LifeAPI(client, it.pairingId) } }, this, followed::add, onReportingPick = picked, onReportingAnswer = answered)
    }

    private data object Elsewhere : Page {
        @Composable override fun Content(app: App) = Unit
    }

    /** A link followed while Life is down, the first read failed, over Settings' home. */
    private suspend fun CoroutineScope.linkWhileDown(model: SettingsModel, link: String, pages: TabbedPages): Deferred<SettingsLinkEnd> {
        isDown = true
        pages.open(SettingsPage)
        val end = async(start = CoroutineStart.UNDISPATCHED) { model.endOfLink(link, pages) }
        model.refresh()
        Snapshot.sendApplyNotifications()
        yield()
        assertTrue(end.isActive)
        isDown = false
        return end
    }

    @Test fun aLinkOpensOnTheFirstReadThatLandsHoweverManyFailed() = runBlocking<Unit> {
        val model = model()
        val end = linkWhileDown(model, "look", TabbedPages())
        model.refresh()
        Snapshot.sendApplyNotifications()
        assertEquals(SettingsLinkEnd.Opens(SettingsMap.openingOfLink("look", model.view)!!), withTimeout(5_000) { end.await() })
    }

    @Test fun aLinkHeLeftNeverOpens() = runBlocking<Unit> {
        for (leave in listOf<(TabbedPages) -> Unit>({ it.back() }, { it.open(Elsewhere) }, { it.back(); it.open(SettingsPage) })) {
            val (model, pages) = model() to TabbedPages()
            val end = linkWhileDown(model, "look", pages)
            leave(pages)
            model.refresh()
            Snapshot.sendApplyNotifications()
            assertEquals(SettingsLinkEnd.Left, withTimeout(5_000) { end.await() })
        }
    }

    @Test fun onlyALifeThatAnsweredSaysASettingIsNowhere() = runBlocking<Unit> {
        val model = model()
        // What is kept from before is not this answer.
        model.refresh()
        val end = linkWhileDown(model, "notASetting", TabbedPages())
        model.refresh()
        Snapshot.sendApplyNotifications()
        assertEquals(SettingsLinkEnd.IsNowhere, withTimeout(5_000) { end.await() })
    }

    @Test fun reportingStopsBeforeALostReplyAndFailedRead() = runBlocking<Unit> {
        val key = "reporting.diagnostics"
        val calls = mutableListOf<String>()
        val model = model(
            picked = { name, on -> calls += "pick $name $on" },
            answered = { name, enabled -> calls += "answer $name $enabled" },
        )
        model.refresh()
        isAnswerLost = true
        isDown = true
        val save = model.save(key, JsonPrimitive(false), confirmed = true)
        assertTrue(save is SettingSave.Unknown)
        assertEquals(JsonPrimitive(false), held[key])
        assertEquals(listOf("pick $key false", "answer $key false"), calls)
        assertEquals(1, followed.size)
    }

    /** Every change under way ended. */
    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }

    private fun SettingsModel.setting(key: String) = view!!.setting(key)!!

    @Test fun aChangeShowsAtOnceAndLifesReadReplacesIt() = runBlocking<Unit> {
        val model = model()
        assertNotNull(model.refresh())
        val release = CountDownLatch(1)
        onChange = { release.await(5, TimeUnit.SECONDS) }
        try {
            model.change(model.setting("look"), JsonPrimitive("dark"))
            assertEquals(JsonPrimitive("dark"), model.shown(model.setting("look")))
        } finally {
            release.countDown()
        }
        settled()
        assertEquals(JsonPrimitive("dark"), model.setting("look").value)
        assertEquals(listOf(Triple("look", JsonPrimitive("dark"), false)), changes)
        assertEquals("each read is followed", 2, followed.size)
        // The same value again sends nothing.
        model.change(model.setting("look"), JsonPrimitive("dark"))
        settled()
        assertEquals(1, changes.size)
    }

    @Test fun aRefusalPutsTheOldValueBackAndSaysWhyUntilTheNextTry() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        refusal = "Pick Auto, Light or Dark."
        val release = CountDownLatch(1)
        onChange = { release.await(5, TimeUnit.SECONDS) }
        try {
            model.change(model.setting("look"), JsonPrimitive("blue"))
            assertNull(model.refusal("look"))
        } finally {
            release.countDown()
        }
        settled()
        assertEquals(JsonPrimitive("auto"), model.shown(model.setting("look")))
        assertEquals("Pick Auto, Light or Dark.", model.refusal("look"))
        refusal = null
        model.change(model.setting("look"), JsonPrimitive("dark"))
        assertNull(model.refusal("look"))
        settled()
        assertEquals(JsonPrimitive("dark"), model.shown(model.setting("look")))
    }

    @Test fun aButtonThatSaidWhatItDoesIsHisYes() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        model.change(model.setting("backup"), JsonPrimitive(false), isConfirmed = true)
        assertNull(model.question)
        settled()
        assertEquals(listOf(Triple("backup", JsonPrimitive(false), true)), changes)
    }

    @Test fun aChangeThatNeedsHisYesGoesOnlyWithIt() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        model.change(model.setting("backup"), JsonPrimitive(false))
        assertEquals("Turn off Backup?", model.question!!.title)
        assertTrue(model.question!!.isDestructive)
        assertEquals("nothing moves before his yes", JsonPrimitive(true), model.shown(model.setting("backup")))
        model.answer(isYes = false)
        settled()
        assertTrue(changes.isEmpty() && model.question == null)
        model.change(model.setting("backup"), JsonPrimitive(false))
        model.answer(isYes = true)
        model.answer(isYes = true)
        settled()
        assertEquals(listOf(Triple("backup", JsonPrimitive(false), true)), changes)
    }

    // Regression case: android-not-yet-setting-claims-effect.
    @Test fun aQuestionNeverPromisesWhatThisAppDoesNotDoYet() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        model.change(model.setting(LIGHT_OFF), JsonPrimitive(true))
        assertTrue(model.question!!.message != "Not on Android yet")
        model.answer(isYes = false)
        settled()
        assertTrue(changes.isEmpty())
    }

    @Test fun twoWordsRemovedQuicklyBothGoAndATypedOneIsClearedOnlyOnceKept() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        val words = model.setting("words")
        for (word in listOf("a", "b")) {
            model.changePart(words) { it.with(JsonPrimitive(word), isIn = false) }
            assertEquals("Remove $word?", model.question!!.title)
            model.answer(isYes = true)
        }
        assertEquals(json("[]"), model.shown(words))
        settled()
        assertEquals(json("[]"), model.setting("words").value)
        var kept = 0
        refusal = "Life is busy."
        model.changePart(model.setting("words"), kept = { kept++ }) { it.with(JsonPrimitive("c"), isIn = true) }
        settled()
        assertEquals(0, kept)
        assertEquals("Life is busy.", model.refusal("words"))
        refusal = null
        model.changePart(model.setting("words"), kept = { kept++ }) { it.with(JsonPrimitive("c"), isIn = true) }
        settled()
        assertEquals(1, kept)
    }

    /** The call never left: Life holds what it held, and that is what shows. */
    @Test fun outOfReachChangesNothingAndSaysWhy() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        life.close()
        model.change(model.setting("look"), JsonPrimitive("dark"))
        settled()
        assertTrue(changes.isEmpty())
        assertEquals(JsonPrimitive("auto"), model.shown(model.setting("look")))
        assertNotNull(model.refusal("look"))
        assertNotNull(model.problem)
        assertNull(model.refresh())
        assertNotNull("what was read stays", model.view)
    }

    // Regression case: android-setting-lost-answer.
    @Test fun aLostAnswerIsNeverSaidAsTheOldValueUntilLifeCanBeAsked() = runBlocking<Unit> {
        for (wasKept in listOf(true, false)) {
            held["share"] = JsonPrimitive(false)
            isDown = false
            val model = model()
            model.refresh()
            model.change(model.setting("share"), JsonPrimitive(true))
            isAnswerLost = wasKept
            isDown = true
            model.answer(isYes = true)
            settled()
            assertNull("not known", model.shown(model.setting("share")))
            assertEquals(SettingsModel.UNKNOWN, model.refusal("share"))
            assertNull(model.refresh())
            assertNull("still not known", model.shown(model.setting("share")))
            assertEquals(SettingsModel.UNKNOWN, model.refusal("share"))
            // Whatever Life holds, turning it on asks again.
            model.change(model.setting("share"), JsonPrimitive(true))
            assertNotNull(model.question)
            model.answer(isYes = false)
            isAnswerLost = false
            isDown = false
            model.refresh()
            assertEquals(JsonPrimitive(wasKept), model.shown(model.setting("share")))
            assertEquals(if (wasKept) null else SettingsModel.NOT_KEPT, model.refusal("share"))
        }
    }

    @Test fun aLostAnswerThatTheReadShowsKeptIsNoRefusal() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        isAnswerLost = true
        model.change(model.setting("look"), JsonPrimitive("dark"))
        settled()
        assertEquals(JsonPrimitive("dark"), model.shown(model.setting("look")))
        assertNull(model.refusal("look"))
    }

    // Regression case: android-setting-off-on-skips-question.
    @Test fun backOnRightAfterOffAsksThoughLifeStillReadsOn() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        val row = model.setting("share")
        // Keep the first write pending so the second tap sees the original row.
        val release = CountDownLatch(1)
        onChange = { release.await(5, TimeUnit.SECONDS) }
        try {
            model.change(row, JsonPrimitive(false))
            assertNull("narrowing asks nothing", model.question)
            assertEquals(JsonPrimitive(false), model.shown(row))
            assertEquals(JsonPrimitive(true), model.setting("share").value)
            model.change(row, JsonPrimitive(true))
            assertNotNull(model.question)
            model.answer(isYes = true)
        } finally {
            release.countDown()
        }
        settled()
        assertEquals(Triple("share", JsonPrimitive(true), true), changes.last())
        assertEquals(JsonPrimitive(true), model.setting("share").value)
    }

    /** A read under way when he changes something ends after it, with the old value: it is never shown nor followed. */
    @Test fun aReadOlderThanHisChangeIsDropped() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        val (reading, changed) = CountDownLatch(1) to CountDownLatch(1)
        val answers = life.mcp!!
        var isFirst = true
        life.mcp = { exchange, body ->
            if (isFirst) {
                isFirst = false
                val old = settings()
                Thread {
                    changed.await()
                    exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":${Json.encodeToString(old)}}]}}""")
                }.start()
                reading.countDown()
            } else {
                answers(exchange, body)
            }
        }
        val refreshing = async { model.refresh() }
        while (reading.count > 0) delay(5)
        assertEquals(SettingSave.Saved, model.save("look", JsonPrimitive("dark")))
        changed.countDown()
        val refreshed = refreshing.await()
        assertEquals(JsonPrimitive("dark"), model.setting("look").value)
        assertEquals(JsonPrimitive("dark"), refreshed!!.setting("look")!!.value)
        assertEquals(JsonPrimitive("dark"), followed.last().setting("look")!!.value)
    }

    /** A row read from one computer never changes another's. */
    @Test fun pairingAgainDropsWhatWasHeldAndSendsNoneOfIt() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        val old = model.setting("backup")
        val words = model.setting("words")
        model.change(old, JsonPrimitive(false))
        val asked = model.question!!
        store.held = life.pair()
        asked.yes()
        settled()
        // A row still on screen from before: neither before this pairing's first read nor after it.
        for (isRead in listOf(false, true)) {
            if (isRead) model.refresh()
            model.change(old, JsonPrimitive(false))
            model.changePart(words) { it.with(JsonPrimitive("a"), isIn = false) }
            model.answer(isYes = true)
            settled()
            assertTrue(changes.isEmpty())
            assertNull(model.question)
        }
        store.held = life.pair()
        model.change(old, JsonPrimitive(false))
        assertTrue(changes.isEmpty())
        assertNull(model.view)
        assertNull(model.refusal("backup"))
        store.held = null
        assertEquals(SettingSave.Refused("This phone is not paired with Life."), model.save("look", JsonNull))
    }

    @Test fun eachListKeepsWhyItsLastReadFailed() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        model.refreshIntegrations()
        assertNull(model.failure)
        assertNull(model.integrationsFailure)
        isDown = true
        model.refresh()
        model.refreshIntegrations()
        assertNotNull("what was read stays", model.view)
        assertEquals(emptyList<Integration>(), model.integrations)
        assertNotNull(model.failure)
        assertNotNull(model.integrationsFailure)
        isDown = false
        model.refresh()
        model.refreshIntegrations()
        assertNull(model.failure)
        assertNull(model.integrationsFailure)
    }

    private val stopChat = WayOut("sources", "chat", "Stop using Chat", "Stop using Chat?", "Life no longer reads it.", "Stop using it", "Life stopped using Chat")

    @Test fun undoPutsBackHisOwnChangeAndKeepsAnotherPhones() = runBlocking<Unit> {
        val (model, toasts) = model() to Toasts()
        model.refresh()
        var changed = 0
        model.leave(stopChat, model.view!!, toasts) { changed++ }
        assertTrue("nothing before his yes", changes.isEmpty())
        model.answer(isYes = true)
        settled()
        assertEquals(json("""["mail"]"""), held["sources"])
        val said = toasts.stack.shown.single().content
        assertEquals("Life stopped using Chat", said.title)
        held["sources"] = json("""["mail","notes"]""")
        said.action!!.run()
        settled()
        assertEquals(setOf("mail", "chat", "notes"), held["sources"]!!.items.map { it.text }.toSet())
        assertEquals(2, changed)
    }

    @Test fun aWayOutThatFailedNeverSaysItIsDoneAndAFailedUndoSaysSo() = runBlocking<Unit> {
        val (model, toasts) = model() to Toasts()
        model.refresh()
        isDown = true
        model.leave(stopChat, model.view!!, toasts) {}
        model.answer(isYes = true)
        settled()
        assertTrue(toasts.stack.shown.isEmpty())
        assertNotNull("said on its card", model.refusal("sources"))
        isDown = false
        model.refresh()
        model.leave(stopChat, model.view!!, toasts) {}
        model.answer(isYes = true)
        settled()
        val undo = toasts.stack.shown.single().content.action!!
        isDown = true
        undo.run()
        settled()
        assertTrue(toasts.stack.shown.any { it.content.title == "Undo didn’t work" })
    }

    /** Life answers after he paired another computer: nothing is said over the new pairing, and an old Undo changes nothing. */
    @Test fun pairingAgainBeforeTheAnswerSaysNothingOfTheLastOne() = runBlocking<Unit> {
        val (model, toasts) = model() to Toasts()
        model.refresh()
        model.leave(stopChat, model.view!!, toasts) {}
        model.answer(isYes = true)
        settled()
        val undo = toasts.stack.shown.single().content.action!!
        toasts.clear()
        val (setting, next) = model.setting("sources") to life.pair()
        onChange = { store.held = next }
        var ended = 0
        model.changePart(setting, isConfirmed = true, kept = { ended++ }, lost = { ended++ }) { setting.withOption(it, "mail", false) }
        settled()
        assertEquals(2, changes.size)
        assertEquals(0, ended)
        undo.run()
        settled()
        assertEquals(2, changes.size)
        assertTrue(toasts.stack.shown.isEmpty())
    }

    @Test fun aSettingThePhoneCarriesOutIsHandedToIt() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        val taken = mutableListOf<JsonElement>()
        model.carryOut("look", taken::add)
        model.change(model.setting("look"), JsonPrimitive("dark"))
        model.change(model.setting("look"), JsonNull)
        settled()
        assertEquals(listOf(JsonPrimitive("dark"), JsonPrimitive("auto")), taken)
        assertTrue(changes.isEmpty())
        assertFalse(model.isBusy("look"))
    }

    // Regression case: android-setting-standing-hides-lifes-value.
    @Test fun whatThisPhoneStoodForNeverHidesWhatLifeHoldsLater() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        // Turned off on this phone: Life has it, but neither its answer nor its read arrives.
        isAnswerLost = true
        isDown = true
        assertEquals(SettingSave.Unknown(SettingsModel.UNKNOWN), model.save("share", JsonPrimitive(false)))
        assertEquals("it stands on this phone", JsonPrimitive(false), model.shown(model.setting("share")))
        isAnswerLost = false
        isDown = false
        model.refresh()
        // On again from elsewhere: it shows on, and his tap on off is sent.
        held["share"] = JsonPrimitive(true)
        model.refresh()
        assertEquals(JsonPrimitive(true), model.shown(model.setting("share")))
        changes.clear()
        model.change(model.setting("share"), JsonPrimitive(false))
        settled()
        assertEquals(listOf("share" to JsonPrimitive(false)), changes.map { it.first to it.second })
    }

    private fun sleeps() = changes.filter { it.first == NEVER || it.first == KEEP }.map { it.first to it.second }

    @Test fun anotherSleepChoiceIsDroppedWhileOneIsOnItsWay() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        val choices = SleepChoices(model, this)
        choices.choose(ComputerSleep.Choice.WhenIdle)
        assertEquals("shown at once", ComputerSleep.Choice.WhenIdle, choices.pending)
        choices.choose(ComputerSleep.Choice.System)
        settled()
        assertNull(choices.pending)
        assertEquals(listOf(NEVER to JsonPrimitive(false), KEEP to JsonPrimitive(true)), sleeps())
        assertEquals(ComputerSleep.Choice.WhenIdle, ComputerSleep.of(model.view!!, model::shown).choice)
        choices.choose(ComputerSleep.Choice.System)
        settled()
        assertEquals(KEEP to JsonPrimitive(false), sleeps().last())
    }

    @Test fun hisTapOnTheSwitchItselfStandsOverAChoiceOnItsWay() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        SleepChoices(model, this).choose(ComputerSleep.Choice.WhenIdle)
        model.change(model.setting(KEEP), JsonPrimitive(true))
        model.change(model.setting(KEEP), JsonPrimitive(false))
        settled()
        assertEquals(JsonPrimitive(false), held[KEEP])
        assertEquals(JsonPrimitive(false), held[NEVER])
    }

    @Test fun aSleepChoiceLifeRefusesEndsThere() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        val choices = SleepChoices(model, this)
        refusal = "Not now."
        choices.choose(ComputerSleep.Choice.WhenIdle)
        settled()
        assertEquals("the second switch never goes", 1, sleeps().size)
        assertEquals("Not now.", model.refusal(NEVER))
        assertNull(choices.pending)
    }

    @Test fun refusedEditsStayListedUntilDismissedOrPairingChanges() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        refusal = "Pick Auto, Light or Dark."
        model.change(model.setting("look"), JsonPrimitive("dark"))
        settled()
        assertEquals(listOf("look" to "Pick Auto, Light or Dark."), model.refusedEdits)
        // A plain refresh clears inline `refusal`, while Connection's list holds it until dismissed.
        refusal = null
        model.refresh()
        assertNull(model.refusal("look"))
        assertEquals(listOf("look" to "Pick Auto, Light or Dark."), model.refusedEdits)
        model.dismissRefusal("look")
        assertTrue(model.refusedEdits.isEmpty())

        // Pairing switch also wipes kept refusals so another Life's edit never leaks.
        refusal = "Not now."
        model.change(model.setting("look"), JsonPrimitive("dark"))
        settled()
        assertEquals(1, model.refusedEdits.size)
        store.held = store.held!!.copy(pairingId = "pairing-2")
        model.refresh()
        assertTrue(model.refusedEdits.isEmpty())
    }

    private companion object {
        const val NEVER = SettingsMap.NEVER_SLEEP
        const val KEEP = SettingsMap.KEEP_AWAKE
        const val LIGHT_OFF = "phone.pendantLightOff"
        const val INFO = ""","info":{"title":"Light","what":"The light.","effect":"The light goes dark.","default":"Off"}"""
    }
}
