package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import java.util.Collections
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.ConnectionPool
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.privacy.Profile
import com.ericedouard.life.settings.privacy.ProfileChange
import com.ericedouard.life.settings.privacy.ProfileChanges
import com.ericedouard.life.settings.privacy.ProfilePart

/** What each change of his profile sends to a made-up Life, by the iPhone's cases (`SettingsPartsTests.swift`), and when it sends nothing. */
class ProfileTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    @Volatile private var goals = listOf("Run", "Read")
    @Volatile private var refusal: String? = null
    /** Life's answer to a change is lost. */
    @Volatile private var isAnswerLost = false
    /** What Life does with a change, answered or not. */
    @Volatile private var takes: () -> Unit = {}
    private val changes = Collections.synchronizedList(mutableListOf<JsonObject>())

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val isChange = params["name"]!!.jsonPrimitive.content == "change_directory_entry"
            if (isChange) {
                changes += params["arguments"]!!.jsonObject
                takes()
            }
            val text = if (isChange) refusal ?: "Changed." else settings()
            if (isChange && isAnswerLost) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":${isChange && refusal != null},"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    @After fun stop() = life.close()

    private fun settings() = """{"sections":[],"settings":[],"profile":{"about":null,"called":"Sam","mayKeep":null,"languages":["en"],
        "goals":[${goals.withIndex().joinToString(",") { (at, text) -> """{"number":${at + 1},"text":"$text","projects":[]}""" }}]}}"""

    private val client by lazy {
        val http = LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build()
        MCPClient(store, http = { http })
    }

    private fun CoroutineScope.model(): SettingsModel {
        store.held = life.pair()
        return SettingsModel({ store.held?.let { LifeAPI(client, it.pairingId) } }, this)
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }

    private fun json(text: String) = Json.parseToJsonElement(text)

    @Test fun eachChangeIsOneDirectoryEntryInHisWords() {
        val goals = listOf(Profile.Goal(1, "Run"), Profile.Goal(2, "Read"), Profile.Goal(3, "Rest"))
        assertEquals(json("""{"kind":"me","action":"edit","said":"Sam","called":"Sam"}"""), ProfileChange.called("Sam"))
        assertEquals(json("""{"kind":"me","action":"edit","said":"I cook","text":"I cook"}"""), ProfileChange.about("I cook"))
        assertEquals(json("""{"kind":"may_keep","action":"edit","said":"Not health","text":"Not health"}"""), ProfileChange.mayKeep("Not health"))
        assertEquals(
            json("""{"kind":"person","action":"edit","said":"en, fr","id":"me","languages":["en","fr"]}"""), ProfileChange.languages(listOf("en", "fr")),
        )
        assertEquals(json("""{"kind":"goal","action":"add","said":"Swim","text":"Swim"}"""), ProfileChange.addGoal("Swim"))
        assertEquals(json("""{"kind":"goal","action":"edit","said":"Swim","number":2,"text":"Swim","goalsShown":["Read"]}"""), ProfileChange.editGoal(goals[1], "Swim"))
        assertEquals(json("""{"kind":"goal","action":"remove","said":"Read","number":2,"goalsShown":["Read"]}"""), ProfileChange.removeGoal(goals[1]))
        assertEquals(json("""{"kind":"goal","action":"reorder","said":"Move down: Run","order":[2,1,3],"goalsShown":["Run","Read","Rest"]}"""), ProfileChange.moveGoal(goals, goals[0], 1))
        assertEquals(json("""{"kind":"goal","action":"reorder","said":"Move up: Rest","order":[1,3,2],"goalsShown":["Run","Read","Rest"]}"""), ProfileChange.moveGoal(goals, goals[2], -1))
        assertNull(ProfileChange.moveGoal(goals, goals[0], -1))
        assertNull(ProfileChange.moveGoal(goals, goals[2], 1))
    }

    @Test fun aGoalMovedElsewhereIsNeverTheOneRemoved() = runBlocking<Unit> {
        val model = model()
        val shown = model.refresh()!!.profile!!
        goals = listOf("Read", "Run")
        val profile = ProfileChanges(model, this)
        profile.send(shown, ProfileChange.removeGoal(shown.goals[0])) { error("nothing was kept") }
        settled()
        assertTrue(changes.isEmpty())
        assertEquals(ProfileChanges.CHANGED, profile.refusal)
        assertEquals("the page shows what Life holds now", listOf("Read", "Run"), model.view!!.profile!!.goals.map { it.text })
        assertFalse(profile.isBusy)
    }

    @Test fun aChangeIsKeptOnlyWhenLifeTookIt() = runBlocking<Unit> {
        val model = model()
        val shown = model.refresh()!!.profile!!
        val profile = ProfileChanges(model, this)
        var kept = 0
        suspend fun add() {
            profile.send(shown, ProfileChange.addGoal("Swim")) { kept++ }
            // One at a time: a second tap meanwhile sends nothing.
            profile.send(shown, ProfileChange.addGoal("Swim")) { kept++ }
            settled()
        }
        refusal = "Not now."
        add()
        assertEquals("Not now.", profile.refusal)
        refusal = null
        isAnswerLost = true
        add()
        assertEquals("lost, and Life holds what it held", SettingsModel.NOT_KEPT, profile.refusal)
        assertEquals(0, kept)
        takes = { goals = goals + "Swim" }
        add()
        assertNull("lost, and Life took it", profile.refusal)
        assertEquals(1, kept)
        assertEquals(3, changes.size)
    }

    @Test fun aPartHeNeverSetSaysSo() {
        val profile = Profile(goals = listOf(Profile.Goal(1, "Run")), languages = listOf("fr"))
        assertEquals(listOf("Not set", "Not set", "1 goal", "Not set", "French"), ProfilePart.entries.map { it.summary(profile) })
        assertEquals("Not set", ProfilePart.Goals.summary(Profile()))
        assertEquals("Test", wireSettings().profile!!.called)
    }
}
