package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import java.time.YearMonth
import java.util.Collections
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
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
import com.ericedouard.life.settings.ai.SpendingModel

/** One tap to another AI account and back, and the months read beside it, end to end against a made-up Life. */
class SettingSwitchTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    private val sent: MutableList<JsonElement> = Collections.synchronizedList(mutableListOf())
    private val monthsRead: MutableList<String?> = Collections.synchronizedList(mutableListOf())
    @Volatile private var held: JsonElement = JsonPrimitive("one")
    @Volatile private var isChanged = true
    @Volatile private var refusal: String? = null
    @Volatile private var isDown = false

    @After fun stop() = life.close()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            var isError = false
            val text = when (params["name"]!!.jsonPrimitive.content) {
                "change_setting" -> {
                    val value = params["arguments"]!!.jsonObject["changes"]!!.jsonArray.single().jsonObject["value"]!!
                    sent += value
                    refusal?.also { isError = true } ?: "[]".also { held = value }
                }
                "read_model_spending" -> {
                    monthsRead += params["arguments"]!!.jsonObject["month"]?.jsonPrimitive?.content
                    """{"byKind":[{"kind":"night","tokens":10}]}"""
                }
                else -> """{"sections":[],"settings":[{"key":"$KEY","label":"","section":"ai","control":{"kind":"pills"},"default":null,"value":$held,"isChanged":$isChanged,"rules":[]}]}"""
            }
            if (isDown) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":$isError,"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private val client by lazy { MCPClient(store, http = { LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build() }) }
    private fun api() = store.held?.let { LifeAPI(client, it.pairingId) }

    private suspend fun CoroutineScope.models(): Pair<SettingsModel, SettingSwitch> {
        store.held = life.pair()
        val settings = SettingsModel(::api, this)
        assertNotNull(settings.refresh())
        return settings to SettingSwitch(settings, this, KEY)
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }

    @Test fun itMovesOnceAndUndoPutsBackWhatStood() = runBlocking<Unit> {
        val (_, switch) = models()
        switch.use(JsonPrimitive("two"), "Two", VISIT)
        switch.use(JsonPrimitive("two"), "Two", VISIT)
        assertTrue(switch.isBusy)
        settled()
        assertEquals("Using Two now.", switch.outcome(VISIT)!!.words)
        assertNull("another visit offers no Undo", switch.outcome(VISIT + 1))
        switch.undo(VISIT)
        settled()
        assertEquals(listOf<JsonElement>(JsonPrimitive("two"), JsonPrimitive("one")), sent.toList())
        assertEquals("Back to how it was.", switch.outcome(VISIT)!!.words)
        assertNull(switch.outcome(VISIT)!!.undo)
    }

    @Test fun lifesOwnDefaultIsPutBackAsTheDefault() = runBlocking<Unit> {
        isChanged = false
        val (_, switch) = models()
        switch.use(JsonPrimitive("two"), "Two", VISIT)
        settled()
        switch.undo(VISIT)
        settled()
        assertEquals(JsonNull, sent.last())
    }

    @Test fun aRefusalSaysWhyAndAnotherPairingHasNoUndo() = runBlocking<Unit> {
        val (settings, switch) = models()
        refusal = "Two is signed out."
        switch.use(JsonPrimitive("two"), "Two", VISIT)
        settled()
        assertEquals(refusal, switch.outcome(VISIT)!!.problem)
        assertFalse(switch.isBusy)
        refusal = null
        switch.use(JsonPrimitive("two"), "Two", VISIT)
        settled()
        store.held = life.pair()
        settings.refresh()
        assertNull(switch.outcome(VISIT))
        switch.undo(VISIT)
        settled()
        assertEquals(2, sent.size)
    }

    @Test fun aMonthThatIsOverIsReadOnceAndNoneIsShownEmpty() = runBlocking<Unit> {
        store.held = life.pair()
        val spending = SpendingModel(::api)
        val december = YearMonth.of(2026, 12)
        spending.refresh(december)
        assertEquals("only what was read", listOf(december), spending.months(december).map { it.month })
        spending.refreshEarlier(december)
        assertEquals(listOf(null, "2026-11", "2026-10", "2026-09", "2026-08"), monthsRead.toList())
        spending.refresh(december)
        spending.refreshEarlier(december)
        assertEquals(6, monthsRead.size)
        assertEquals(5, spending.months(december).size)
        // Out of reach, what was read stays.
        isDown = true
        spending.refresh(december)
        assertEquals(10L, spending.months(december).last().memory)
        isDown = false
        store.held = life.pair()
        spending.refresh(december)
        assertEquals(1, spending.months(december).size)
    }

    private companion object {
        const val KEY = "agentService.defaultSelection"
        const val VISIT = 7L
    }
}
