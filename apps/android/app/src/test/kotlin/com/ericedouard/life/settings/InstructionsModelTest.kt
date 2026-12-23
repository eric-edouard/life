package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.readInstructions
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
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
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** His instructions changed end to end against a made-up Life: refused, an answer lost, read by pages, another Life paired. */
class InstructionsModelTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    /** The lines in force, by id. */
    private val lines = ConcurrentHashMap(mapOf("ins_1" to "Quiet at dinner"))
    private val changes: MutableList<JsonObject> = Collections.synchronizedList(mutableListOf())
    @Volatile private var refusal: String? = null
    /** The answer to a change is lost; Life does it only when `takes`. */
    @Volatile private var isAnswerLost = false
    @Volatile private var takes = true
    @Volatile private var isDown = false

    @After fun stop() = life.close()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val sent = params["arguments"]!!.jsonObject
            fun said(name: String) = sent[name]?.jsonPrimitive?.content
            var isChange = false
            var isError = false
            val text = when (params["name"]!!.jsonPrimitive.content) {
                "read_instructions" -> page(said("cursor"))
                "delete_from_memory" -> if (said("confirm") == null) """{"confirm":"digest-1"}""" else {
                    isChange = true
                    changes += sent
                    if (takes) lines.remove("ins_1")
                    "{}"
                }
                "apply_owner_instruction" -> {
                    isChange = true
                    changes += sent
                    refusal?.also { isError = true } ?: "{}".also {
                        if (takes) {
                            said("replaces")?.let { lines.remove(it) }
                            lines["ins_${changes.size + 1}"] = said("text")!!
                        }
                    }
                }
                else -> error("no such tool here")
            }
            if (isDown || isAnswerLost && isChange) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":$isError,"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private fun line(id: String, words: String) = """{"id":"$id","scope":"all","label":"","text":"$words","said":"$words","at":"2026-12-20T10:00:00.000Z"}"""

    private fun page(cursor: String?): String {
        val held = lines.entries.sortedBy { it.key }.joinToString(",") { line(it.key, it.value) }
        val (old, next) = if (cursor == null) "ins_01" to ""","next":"older"""" else "ins_00" to ""
        return """{"groups":[{"lines":[$held]}],"history":[${line(old, "Old")}]$next}"""
    }

    private fun api(): LifeAPI? = store.held?.let { LifeAPI(client, it.pairingId) }
    private val client by lazy {
        val http = LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build()
        MCPClient(store, http = { http })
    }

    private suspend fun CoroutineScope.model(): InstructionsModel {
        store.held = life.pair()
        return InstructionsModel(::api, this).also { assertNotNull(it.refresh()) }
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }
    private fun reworded(words: String) = InstructionChange.Apply(InstructionRequest("all", words, words, replaces = "ins_1"))
    private fun InstructionsModel.words() = view!!.inForce.map { it.ownWords }

    @Test fun everyPageOfWhatHeEndedIsRead() = runBlocking<Unit> {
        assertEquals(listOf("ins_01", "ins_00"), model().view!!.history.map { it.id })
    }

    @Test fun anUnchangedAnswerKeepsWhatIsHeld() = runBlocking<Unit> {
        val held = model().view!!.copy(version = "v1")
        life.mcp = null
        life.answer = { """{"unchanged":true,"version":"v1"}""" }
        assertTrue(api()!!.readInstructions(held) === held)
        assertTrue("\"ifNot\":\"v1\"" in life.bodies.last())
    }

    @Test fun aChangeGoesAsHisTapThenLifesReadShowsIt() = runBlocking<Unit> {
        val model = model()
        var ended = 0
        model.change("ins_1", reworded("Quiet all evening")) { why -> assertNull(why); ended++ }
        assertEquals("ins_1", model.busy)
        // One at a time: a second tap sends nothing.
        model.change("ins_1", reworded("Quiet all evening"))
        settled()
        assertNull(model.busy)
        assertEquals(listOf("Quiet all evening"), model.words())
        assertEquals("tap", changes.single()["via"]!!.jsonPrimitive.content)
        assertEquals("only what is set goes", setOf("scope", "text", "said", "replaces", "via"), changes.single().keys)
        assertEquals(1, ended)
    }

    @Test fun oneIsRemovedOnLifesOwnPreview() = runBlocking<Unit> {
        val model = model()
        model.change("ins_1", InstructionChange.Remove("ins_1", "Quiet at dinner"))
        settled()
        assertEquals("digest-1", changes.single()["confirm"]!!.jsonPrimitive.content)
        assertTrue(model.words().isEmpty())
    }

    @Test fun aRefusalSaysWhyUntilTheNextTry() = runBlocking<Unit> {
        val model = model()
        refusal = "That one ended already."
        model.change("ins_1", reworded("Quiet"))
        settled()
        assertEquals("That one ended already.", model.refusal("ins_1"))
        refusal = null
        model.change("ins_1", reworded("Quiet"))
        assertNull(model.refusal("ins_1"))
        settled()
        assertEquals(listOf("Quiet"), model.words())
    }

    @Test fun anAnswerLostIsSettledByWhatLifeHolds() = runBlocking<Unit> {
        val model = model()
        isAnswerLost = true
        model.change("ins_1", reworded("Quiet"))
        settled()
        assertNull("Life has it", model.refusal("ins_1"))
        assertEquals(listOf("Quiet"), model.words())
    }

    @Test fun oneThatMayHaveLandedIsNeverSentAgainBeforeLifeIsRead() = runBlocking<Unit> {
        val model = model()
        isAnswerLost = true
        takes = false
        model.change("ins_1", reworded("Quiet"))
        settled()
        assertEquals(SettingsModel.NOT_KEPT, model.refusal("ins_1"))
        // It lands late, and Life is out of reach: nothing more is sent.
        lines.remove("ins_1")
        lines["ins_2"] = "Quiet"
        isDown = true
        model.change("ins_1", reworded("Quiet"))
        settled()
        assertEquals(SettingsModel.UNKNOWN, model.refusal("ins_1"))
        assertEquals(1, changes.size)
        isDown = false
        model.change("ins_1", reworded("Quiet"))
        settled()
        assertNull(model.refusal("ins_1"))
        assertEquals("it was there all along", 1, changes.size)
    }

    @Test fun anotherLifePairedKeepsNothingOfTheFirst() = runBlocking<Unit> {
        val model = model()
        var isEnded = false
        model.change("ins_1", reworded("Quiet")) { isEnded = true }
        store.held = life.pair()
        settled()
        assertFalse(isEnded)
        model.refresh()
        assertNull(model.busy)
        assertNotNull(model.view)
    }
}
