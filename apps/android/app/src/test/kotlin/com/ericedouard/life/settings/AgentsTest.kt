package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import java.io.File
import java.time.Instant
import java.util.Collections
import java.util.concurrent.TimeUnit
import kotlin.time.Duration.Companion.milliseconds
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
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.agents.AgentChange
import com.ericedouard.life.settings.agents.AgentWork
import com.ericedouard.life.settings.agents.AgentsModel
import com.ericedouard.life.settings.agents.RegisteredAgent
import com.ericedouard.life.settings.agents.RegisteredAgents

/** His agents as Life's server really answers them. */
class AgentsTest {
    @Test fun pillBlocksOnlyOpenTheirOwnChat() {
        val work = Json.decodeFromString<AgentWork>(
            """{"running":[],"finished":[],"pillBlocks":[
                {"pluginId":"timer","headline":"18:24","detail":"Second round","progress":0.5,"accent":"ok","action":"openChat"},
                {"pluginId":"quiet","headline":"Ready"}]}""",
        )
        assertEquals(listOf("18:24", "Ready"), work.pillBlocks.map { it.headline })
        assertEquals(0.5f, work.pillBlocks.first().progress)
        assertTrue(work.pillBlocks.first().opensChat("timer"))
        assertFalse(work.pillBlocks.first().opensChat("other"))
        assertFalse(work.pillBlocks.last().opensChat("quiet"))
        assertEquals(null, work.label)
        assertTrue(Json.decodeFromString<AgentWork>("{}").pillBlocks.isEmpty())
    }

    private val read = LifeAPI.json.decodeFromString<RegisteredAgents>(File("../../../fixtures/wire/life/read_registered_agents.json").readText())
    private val first = read.agents[0]
    private val second = read.agents[1]

    @Test fun lifesAnswerIsReadWhole() {
        assertTrue(read.isServed)
        assertEquals(2, read.present.size)
        assertEquals("medium", first.picked("effort"))
        assertEquals("Studio", read.label("studio"))
        assertEquals("one no longer offered says its id", "claude", read.label(first.runtime))
        assertEquals(listOf("Low", "Medium"), read.choices.single().models.single().reasoning!!.values.map { it.label })
        assertFalse(read.copy(helper = RegisteredAgents.Helper.NotRunning).isServed)
        assertTrue("not known is not off", read.copy(agentService = RegisteredAgents.Service.Unknown).isServed)
    }

    @Test fun whatEachIsOnIsItsStepThenItsWaitThenThatItIsActive() {
        val before = Instant.parse("2026-10-15T09:00:00Z")
        assertEquals("Active", first.doing(null, before))
        assertEquals("his answer", second.doing(null, before))
        assertEquals("the wait is over", "Active", second.doing(null, Instant.parse("2026-10-17T09:00:00Z")))
        val step = AgentWork.Turn(matter = first.matter!!.id, doing = "Comparing two shops")
        assertEquals("Comparing two shops", first.doing(AgentWork(running = listOf(step)), before))
        assertEquals("two turns on one matter: whose step it is isn’t known", "Active", first.doing(AgentWork(running = listOf(step, step)), before))
        assertEquals("Stopped", first.copy(status = RegisteredAgent.Status.Stopped).doing(AgentWork(running = listOf(step)), before))
        assertNull(first.copy(status = RegisteredAgent.Status.Unknown).doing(null, before))
    }
}

/** Changes end to end against a made-up Life: a move followed to its end, an answer lost, another pairing. */
class AgentsModelTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    private val sent: MutableList<JsonObject> = Collections.synchronizedList(mutableListOf())
    @Volatile private var status = "running"
    @Volatile private var runtime = "one"
    @Volatile private var move: String? = null
    @Volatile private var helper = "running"
    /** Off, Life names none of his agents. */
    @Volatile private var service = "ok"
    @Volatile private var isUnread = false
    @Volatile private var refusal: String? = null
    @Volatile private var isAnswerLost = false
    @Volatile private var isDown = false
    /** What Life does as it gets a change, and what it answers. */
    @Volatile private var takes: () -> String = { """{"state":"done"}""" }
    /** Run at each read. */
    @Volatile private var onRead: () -> Unit = {}

    @After fun stop() = life.close()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val isChange = params["name"]!!.jsonPrimitive.content == "change_registered_agent"
            val text = if (isChange) {
                sent += params["arguments"]!!.jsonObject
                refusal ?: takes()
            } else {
                onRead()
                val row = """{"id":"agt_1","title":"Trains","status":"$status","runtime":"$runtime","model":"a"${move?.let { ",\"switch\":$it" }.orEmpty()}}"""
                """{"agents":[${row.takeIf { service == "ok" }.orEmpty()}],"agentService":"$service","helper":"$helper","choices":[{"instanceId":"one","label":"One"},{"instanceId":"two","label":"Two"}]}"""
            }
            if (isDown || isAnswerLost && isChange || isUnread && !isChange) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":${isChange && refusal != null},"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private fun moveOf(ask: String, phase: String, reason: String? = null) = """{"ask":"$ask","to":"two","phase":"$phase"${reason?.let { ",\"reason\":\"$it\"" }.orEmpty()}}"""

    private suspend fun CoroutineScope.model(): AgentsModel {
        store.held = life.pair()
        val http = LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build()
        val client = MCPClient(store, http = { http })
        return AgentsModel({ store.held?.let { LifeAPI(client, it.pairingId) } }, this, every = 1.milliseconds).also { assertNotNull(it.refresh()) }
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }
    private val toTwo = AgentChange.Runtime("two", "Two")
    private val stopped = AgentChange.Activity(false)

    @Test fun oneIsStoppedOnceAndShowsItAtOnce() = runBlocking<Unit> {
        val model = model()
        takes = { status = "stopped"; """{"state":"done"}""" }
        model.change(ID, stopped)
        model.change(ID, stopped)
        assertEquals(false, model.turned(ID))
        settled()
        assertNull(model.turned(ID))
        assertTrue(model.view!!.agent(ID)!!.isStopped)
        assertEquals("""{"agent":"agt_1","said":"Stopped","action":"stop"}""", sent.single().toString())
    }

    @Test fun aRefusalSaysWhyUntilTheNextTry() = runBlocking<Unit> {
        val model = model()
        refusal = "That model isn’t offered any more."
        model.change(ID, AgentChange.Model("b", "B"))
        settled()
        assertEquals(refusal, model.refusal(ID))
        assertNull(model.picked(ID))
        refusal = null
        model.change(ID, AgentChange.Model("b", "B"))
        assertNull(model.refusal(ID))
        settled()
    }

    @Test fun aMoveIsFollowedToItsEndAndAnOlderOneSaysNothing() = runBlocking<Unit> {
        move = moveOf("ask_old", "failed", "Two did not start.")
        val model = model()
        assertFalse(model.isMoving(ID))
        takes = { """{"state":"asked","move":"ask_new"}""" }
        model.change(ID, toTwo)
        settled()
        assertTrue("the old move’s end is not this one’s", model.isMoving(ID))
        assertNull(model.refusal(ID))
        var reads = 0
        // Longer than Life may show nothing of a change: a recorded move lasts as long as it lasts.
        onRead = {
            reads++
            move = moveOf("ask_new", if (reads < 30) "starting" else "done")
            if (reads >= 30) runtime = "two"
        }
        model.watch(ID)
        assertFalse(model.isMoving(ID))
        assertNull(model.refusal(ID))
        assertEquals("two", model.view!!.agent(ID)!!.runtime)
        assertEquals(1, sent.size)
    }

    @Test fun aMoveThatFailedSaysWhyInLifesWords() = runBlocking<Unit> {
        val model = model()
        takes = { move = moveOf("ask_new", "failed", "Two can’t run on your computer right now."); """{"state":"asked","move":"ask_new"}""" }
        model.change(ID, toTwo)
        settled()
        assertEquals("Two can’t run on your computer right now.", model.refusal(ID))
        assertFalse(model.isMoving(ID))
    }

    @Test fun aHelperThatStoppedNeverLeavesAMoveSpinning() = runBlocking<Unit> {
        move = moveOf("ask_other", "starting")
        val model = model()
        assertTrue("one asked for elsewhere shows too", model.isMoving(ID))
        helper = "not running"
        model.watch(ID)
        assertFalse(model.isMoving(ID))
    }

    @Test fun anAnswerLostIsSettledByLifesReadsAndNeverSentTwice() = runBlocking<Unit> {
        val model = model()
        isAnswerLost = true
        takes = { status = "stopped"; "" }
        model.change(ID, stopped)
        settled()
        assertNull(model.turned(ID))
        assertNull(model.refusal(ID))
        // One Life shows nothing of: after a while that is said, and Life is read before it goes again.
        takes = { "" }
        model.change(ID, AgentChange.Activity(true))
        settled()
        assertTrue(model.isUnsettled(ID))
        model.watch(ID)
        assertEquals("Life hasn’t confirmed this yet.", model.refusal(ID))
        isDown = true
        model.change(ID, AgentChange.Activity(true))
        settled()
        assertEquals(SettingsModel.UNKNOWN, model.refusal(ID))
        isDown = false
        status = "running"
        model.change(ID, AgentChange.Activity(true))
        settled()
        assertNull(model.refusal(ID))
        assertEquals("it had landed", 2, sent.size)
    }

    @Test fun anotherLifePairedKeepsNothingOfTheFirst() = runBlocking<Unit> {
        val model = model()
        model.change(ID, stopped)
        store.held = life.pair()
        settled()
        model.refresh()
        assertNull(model.turned(ID))
        assertNull(model.refusal(ID))
    }

    @Test fun oneStopsWhileItMovesAndTheMoveIsStillFollowed() = runBlocking<Unit> {
        val model = model()
        takes = { move = moveOf("ask_new", "starting"); """{"state":"asked","move":"ask_new"}""" }
        model.change(ID, toTwo)
        settled()
        assertFalse("a second move can’t go", model.canChangeRun(ID))
        takes = { status = "stopped"; """{"state":"done"}""" }
        model.change(ID, stopped)
        settled()
        assertEquals(listOf("hand_over", "stop"), sent.map { it["action"]!!.jsonPrimitive.content })
        assertTrue(model.view!!.agent(ID)!!.isStopped)
        assertTrue(model.isMoving(ID))
        assertNull(model.refusal(ID))
    }

    @Test fun aServiceThatIsOffIsSaidAndNeverReadAsNoAgent() = runBlocking<Unit> {
        val model = model()
        isAnswerLost = true
        takes = { service = "off"; "" }
        model.change(ID, stopped)
        settled()
        assertFalse(model.view!!.isServed)
        assertTrue(model.view!!.present.isEmpty())
        assertNull(model.turned(ID))
        assertEquals(AgentsModel.NOT_SERVED, model.refusal(ID))
    }

    @Test fun aMoveAlreadyUnderWayIsFollowedAndNeverAskedForTwice() = runBlocking<Unit> {
        val model = model()
        isAnswerLost = true
        takes = { "" }
        model.change(ID, toTwo)
        settled()
        model.watch(ID)
        assertEquals("Life hasn’t confirmed this yet.", model.refusal(ID))
        // It lands late.
        move = moveOf("ask_new", "starting")
        model.change(ID, toTwo)
        settled()
        assertTrue(model.isMoving(ID))
        assertNull(model.refusal(ID))
        assertEquals(1, sent.size)
        onRead = { move = moveOf("ask_new", "done"); runtime = "two" }
        model.watch(ID)
        assertNull(model.picked(ID))
    }

    @Test fun aStopLifeDidShowsUntilLifeIsRead() = runBlocking<Unit> {
        val model = model()
        takes = { status = "stopped"; isUnread = true; """{"state":"done"}""" }
        model.change(ID, stopped)
        settled()
        assertEquals("its old state is not told", false, model.turned(ID))
        isUnread = false
        model.watch(ID)
        assertNull(model.turned(ID))
        assertTrue(model.view!!.agent(ID)!!.isStopped)
        assertNull(model.refusal(ID))
    }

    private companion object {
        const val ID = "agt_1"
    }
}
