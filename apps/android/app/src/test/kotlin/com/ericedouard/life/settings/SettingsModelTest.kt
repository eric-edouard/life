package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** His changes end to end against a made-up Life on the loopback: shown at once, asked first, refused, out of reach. */
class SettingsModelTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    private val held = ConcurrentHashMap<String, JsonElement>(mapOf("look" to JsonPrimitive("auto"), "backup" to JsonPrimitive(true), "words" to json("""["a","b"]""")))
    @Volatile private var refusal: String? = null
    @Volatile private var isDown = false
    /** Each change Life got: its key, value and whether he confirmed. */
    private val changes = mutableListOf<Triple<String, JsonElement, Boolean>>()
    private val followed = mutableListOf<SettingsView>()

    @After fun stop() = life.close()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            var isError = false
            val text = if (params["name"]!!.jsonPrimitive.content == "change_setting") {
                val arguments = params["arguments"]!!.jsonObject
                val change = arguments["changes"]!!.jsonArray.single().jsonObject
                val (key, value) = change["key"]!!.jsonPrimitive.content to change["value"]!!
                changes += Triple(key, value, arguments["confirmed"] != null)
                refusal?.also { isError = true } ?: "[]".also { held[key] = value }
            } else {
                settings()
            }
            if (isDown) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":$isError,"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private fun settings(): String {
        fun row(key: String, control: String, default: String, rules: String = "") =
            """{"key":"$key","label":"$key","section":"general","control":{"kind":"$control"},"default":$default,"value":${held[key]},"isChanged":true,"rules":[$rules]}"""
        val rows = listOf(row("look", "pills", "\"auto\""), row("backup", "switch", "true", "\"disable\""), row("words", "list", "null"))
        return """{"sections":[],"settings":[${rows.joinToString(",")}]}"""
    }

    private fun CoroutineScope.model(): SettingsModel {
        store.held = life.pair()
        val client = MCPClient(store)
        return SettingsModel({ store.held?.let { LifeAPI(client, it.pairingId) } }, this, followed::add)
    }

    /** Every change under way ended. */
    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }

    private fun SettingsModel.setting(key: String) = view!!.setting(key)!!

    @Test fun aChangeShowsAtOnceAndLifesReadReplacesIt() = runBlocking<Unit> {
        val model = model()
        assertNotNull(model.refresh())
        model.change(model.setting("look"), JsonPrimitive("dark"))
        assertEquals(JsonPrimitive("dark"), model.shown(model.setting("look")))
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
        model.change(model.setting("look"), JsonPrimitive("blue"))
        assertNull(model.refusal("look"))
        settled()
        assertEquals(JsonPrimitive("auto"), model.shown(model.setting("look")))
        assertEquals("Pick Auto, Light or Dark.", model.refusal("look"))
        refusal = null
        model.change(model.setting("look"), JsonPrimitive("dark"))
        assertNull(model.refusal("look"))
        settled()
        assertEquals(JsonPrimitive("dark"), model.shown(model.setting("look")))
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

    @Test fun outOfReachChangesNothingAndSaysWhy() = runBlocking<Unit> {
        val model = model()
        model.refresh()
        isDown = true
        model.change(model.setting("look"), JsonPrimitive("dark"))
        settled()
        assertEquals(JsonPrimitive("auto"), model.shown(model.setting("look")))
        assertNotNull(model.refusal("look"))
        assertNotNull(model.problem)
        assertNull(model.refresh())
        assertNotNull("what was read stays", model.view)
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
        model.change(old, JsonPrimitive(false))
        val asked = model.question!!
        store.held = life.pair()
        asked.yes()
        settled()
        assertTrue(changes.isEmpty())
        assertNull(model.view)
        assertNull(model.refusal("backup"))
        store.held = null
        assertEquals(SettingSave.Refused("This phone is not paired with Life."), model.save("look", JsonNull))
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
}
