package com.ericedouard.life.settings

import com.ericedouard.life.settings.hub.AutomationModel

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import java.io.File
import java.util.Collections
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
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

/** The four parts and what they draw: the iPhone's cases. */
class AutomationPartsTest {
    private val view = wireSettings()
    private val answer = json(File("../../../fixtures/wire/life/change_setting_automation_level.json").readText())

    @Test fun thePictureFollowsTheParts() {
        fun lives(works: Boolean, asked: Boolean, drafts: Boolean, adds: Boolean) = AutomationParts(works, asked, drafts, adds).examples.map { it.life }
        assertEquals(listOf(null, null, null), lives(works = true, asked = true, drafts = false, adds = false))
        assertEquals(listOf("Life writes it", "Life suggests it", "Life finds 3 options"), lives(works = true, asked = false, drafts = true, adds = false))
        assertEquals(listOf("Life writes it", "Life adds it", "Life finds 3 options"), lives(works = true, asked = false, drafts = true, adds = true))
        assertEquals("off, nothing drafts or adds", listOf(null, null, null), lives(works = false, asked = false, drafts = true, adds = true))
        assertEquals("Works by itself, drafts replies, suggests to-dos.", AutomationParts(true, false, true, false).sentence)
        assertEquals("Automatic work is off.", AutomationParts(false, false, true, true).sentence)
    }

    @Test fun aPartNotKnownDrawsNothingAndNoTodoAppAddsNone() {
        assertNull(AutomationParts.of(needsTodoApp = false) { key -> true.takeIf { key != "messaging.agentReplies" } })
        assertFalse(AutomationParts.of(needsTodoApp = true) { true }!!.addsTodos)
        assertNull("a level to come", view.automationParts("everything"))
        assertNull("a switch whose change was lost", view.automationParts { null })
    }

    @Test fun whatALevelMovesIsSaidBySettingsOwnNames() {
        val now = view.automationParts { it.value }!!
        val label = { key: String -> view.setting(key)!!.label }
        assertEquals("Automatic work on, Draft replies on and New to-dos on", now.movedTo(view.automationParts("small")!!, label))
        assertEquals("Automatic work on and Start only when I ask on", now.movedTo(view.automationParts("wait")!!, label))
        assertNull(now.movedTo(now, label))
    }

    @Test fun lifesAnswerGivesItsUndoAsItCame() {
        val change = AutomationChange.of(answer)
        assertEquals(JsonPrimitive("small"), change.undo!!.parts["level"])
        assertNull(change.note)
        assertEquals("Life did it, whatever it said", AutomationChange(null, null), AutomationChange.of(json("\"done\"")))
    }
}

/** The level changed end to end against a made-up Life: its Undo, a refusal, an answer lost. */
class AutomationModelTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    private val sent: MutableList<JsonObject> = Collections.synchronizedList(mutableListOf())
    /** The level Life stands at: `wait` or `ask`. */
    @Volatile private var level = "wait"
    @Volatile private var refusal: String? = null
    @Volatile private var isAnswerLost = false
    @Volatile private var note: String? = null
    @Volatile private var isUnread = false

    @After fun stop() = life.close()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val isChange = params["name"]!!.jsonPrimitive.content == "change_setting"
            var isError = false
            val text = if (!isChange) settings() else {
                val arguments = params["arguments"]!!.jsonObject
                sent += arguments
                refusal?.also { isError = true } ?: run {
                    val value = arguments["changes"]!!.jsonArray.single().jsonObject["value"]!!
                    level = value.text ?: "wait"
                    val more = if (value.text != null) ""","undo":{"level":"$level","autoAdd":false}""" else note?.let { ""","note":"$it"""" }.orEmpty()
                    """[{"key":"automationLevel","value":"$level"$more}]"""
                }
            }
            if (isAnswerLost && isChange || isUnread && !isChange) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":$isError,"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private fun parts(level: String) = mapOf("agentService" to true, "agentService.requestedWorkSince" to (level == "wait"), "messaging.agentReplies" to (level == "ask"), "autoAdd" to false)

    private fun settings(): String {
        val rows = parts(level).map { (key, isOn) -> """{"key":"$key","label":"$key","section":"tasks","control":{"kind":"switch"},"default":false,"value":$isOn,"isChanged":false,"rules":[]}""" }
        val levels = listOf("wait", "ask").joinToString(",") { """{"id":"$it","label":"$it","needsConfirm":true,"parts":${Json.encodeToString(parts(it))}}""" }
        return """{"sections":[],"settings":[${rows.joinToString(",")}],"automation":{"level":"$level","levels":[$levels],"needsTodoApp":false}}"""
    }

    private suspend fun CoroutineScope.models(): Pair<SettingsModel, AutomationModel> {
        store.held = life.pair()
        val http = LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build()
        val client = MCPClient(store, http = { http })
        val settings = SettingsModel({ store.held?.let { LifeAPI(client, it.pairingId) } }, this)
        assertNotNull(settings.refresh())
        return settings to AutomationModel(settings, this)
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }

    @Test fun aLevelShowsAtOnceThenSaysWhatItMovedAndUndoSendsBackWhatCame() = runBlocking<Unit> {
        val (settings, model) = models()
        model.choose("ask", VISIT, isConfirmed = true)
        assertEquals("ask", model.pending)
        // One at a time: a second tap sends nothing.
        model.choose("wait", VISIT, isConfirmed = true)
        settled()
        assertEquals("ask", settings.view!!.automation!!.level)
        assertEquals("Changed: Start only when I ask off and Draft replies on.", model.outcome(VISIT)!!.words)
        assertNull("another visit says nothing of it", model.outcome(VISIT + 1))
        assertEquals(JsonPrimitive(true), sent.single()["confirmed"])
        note = "Auto-add stays as you set it since."
        model.undo(VISIT)
        settled()
        assertEquals("""{"undo":{"level":"ask","autoAdd":false}}""", sent.last()["changes"]!!.jsonArray.single().jsonObject["value"].toString())
        assertEquals("wait", settings.view!!.automation!!.level)
        assertEquals(note, model.outcome(VISIT)!!.words)
        assertNull("an Undo has none of its own", model.outcome(VISIT)!!.undo)
        model.undo(VISIT)
        settled()
        assertEquals(2, sent.size)
    }

    @Test fun aRefusalSaysWhyAndARefusedUndoIsNotOfferedAgain() = runBlocking<Unit> {
        val (_, model) = models()
        refusal = "Not while your computer is locked."
        model.choose("ask", VISIT, isConfirmed = true)
        settled()
        assertEquals(refusal, model.outcome(VISIT)!!.problem)
        assertNull(model.pending)
        refusal = null
        model.choose("ask", VISIT, isConfirmed = true)
        settled()
        refusal = "You changed it since."
        model.undo(VISIT)
        settled()
        assertEquals(refusal, model.outcome(VISIT)!!.problem)
        assertNull(model.outcome(VISIT)!!.undo)
    }

    @Test fun anAnswerLostIsSettledByWhatLifeHoldsAndNothingIsSentTwice() = runBlocking<Unit> {
        val (_, model) = models()
        isAnswerLost = true
        model.choose("ask", VISIT, isConfirmed = true)
        settled()
        val outcome = model.outcome(VISIT)!!
        assertTrue(outcome.words!!.startsWith("Changed: "))
        assertNull("its way back never came", outcome.undo)
        assertNull(outcome.problem)
        assertEquals(1, sent.size)
    }

    @Test fun theOldLevelIsNeverShownBeforeLifeIsReadAgain() = runBlocking<Unit> {
        val (settings, model) = models()
        isUnread = true
        model.choose("ask", VISIT, isConfirmed = true)
        settled()
        assertEquals("wait", settings.view!!.automation!!.level)
        assertEquals("ask", model.pending)
        isUnread = false
        settings.refresh()
        assertNull(model.pending)
        assertEquals("ask", settings.view!!.automation!!.level)
    }

    @Test fun nothingOfOnePairingIsUndoneOnAnother() = runBlocking<Unit> {
        val (settings, model) = models()
        model.choose("ask", VISIT, isConfirmed = true)
        settled()
        store.held = life.pair()
        settings.refresh()
        assertNull(model.outcome(VISIT))
        model.undo(VISIT)
        settled()
        assertEquals(1, sent.size)
    }

    private companion object {
        const val VISIT = 7L
    }
}
