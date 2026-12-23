package com.ericedouard.life.dictation

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.dictation.DictationMode.Cloud
import com.ericedouard.life.dictation.DictationMode.Computer
import com.ericedouard.life.dictation.DictationMode.Phone
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.settings.SettingsModel
import java.util.Collections
import kotlinx.coroutines.CoroutineScope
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
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** His pick and both halves of the pairing, end to end against a made-up Life: when his yes holds, and when it ends. */
class DictationChoiceTest {
    private val life = FakeLife()
    private val pairing = PairingStore(FakePreferences(), FlipSeal(), left = {})
    @Volatile private var held: JsonElement = JsonPrimitive("phone")
    @Volatile private var isRefusing = false
    private val changes: MutableList<JsonElement> = Collections.synchronizedList(mutableListOf())
    private val atHome = Pairing("https://home.example/voice", "home-token-1234567")
    private val elsewhere = Pairing("https://elsewhere.example/voice", "else-token-1234567")

    @After fun stop() = life.close()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val isChange = params["name"]!!.jsonPrimitive.content == "change_setting"
            if (isChange) {
                val value = params["arguments"]!!.jsonObject["changes"]!!.jsonArray.single().jsonObject["value"]!!
                changes += value
                if (!isRefusing) held = if (value == JsonNull) JsonPrimitive("phone") else value
            }
            val text = if (isChange) if (isRefusing) "No." else "[]" else
                """{"sections":[],"settings":[{"key":"phone.dictation","label":"Dictation","section":"general","control":{"kind":"pills"},"default":"phone","value":$held,"isChanged":${held != JsonPrimitive("phone")},"rules":["leaves"]}]}"""
            exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":${isChange && isRefusing},"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private fun CoroutineScope.settings(): SettingsModel {
        pairing.save(life.pair())
        pairing.pairing = atHome
        val client = MCPClient(pairing)
        lateinit var choice: DictationChoice
        val model = SettingsModel({ pairing.load()?.let { LifeAPI(client, it.pairingId) } }, this) { choice.follow(it) }
        choice = DictationChoice(pairing, model, this)
        return model
    }

    private suspend fun CoroutineScope.settled() {
        while (coroutineContext.job.children.any()) delay(1)
    }

    private val mode get() = pairing.dictation.mode(pairing.dictationPairing)

    /** He picks, and says yes to "Are you sure?" when asked. */
    private fun SettingsModel.pick(value: String) {
        change(view!!.setting("phone.dictation")!!, JsonPrimitive(value))
        if (question != null) answer(true)
    }

    @Test fun `a wider pick holds once Life has it, never for a refusal or a no`() = runBlocking<Unit> {
        val settings = settings()
        settings.refresh()
        settings.change(settings.view!!.setting("phone.dictation")!!, JsonPrimitive("host"))
        assertNotNull(settings.question)
        settings.answer(false)
        settled()
        assertEquals(Phone, mode)
        isRefusing = true
        settings.pick("host")
        assertEquals(Phone, mode)
        settled()
        assertEquals(Phone, mode)
        isRefusing = false
        settings.pick("host")
        settled()
        assertEquals(Computer, mode)
        settings.pick("remote")
        settled()
        assertEquals(Cloud, mode)
    }

    @Test fun `a narrower pick holds before Life has it, and though it refuses`() = runBlocking<Unit> {
        held = JsonPrimitive("remote")
        val settings = settings()
        settings.refresh()
        assertEquals(Cloud, mode)
        isRefusing = true
        settings.pick("host")
        assertEquals(Computer, mode)
        settled()
        assertEquals(Computer, mode)
        settings.change(settings.view!!.setting("phone.dictation")!!, JsonPrimitive("phone"))
        assertNull("nothing to be sure of", settings.question)
        assertEquals(Phone, mode)
        settled()
        assertEquals("Life still says the cloud", JsonPrimitive("remote"), held)
        assertEquals(Phone, mode)
    }

    @Test fun `another voice server by itself gets nothing, and Life's choice is cleared`() = runBlocking<Unit> {
        held = JsonPrimitive("host")
        val settings = settings()
        settings.refresh()
        assertEquals(Computer, mode)
        pairing.pairing = elsewhere
        assertEquals(Phone, mode)
        settings.refresh()
        assertEquals(Phone, mode)
        settled()
        assertEquals("cleared once, by no name", listOf<JsonElement>(JsonNull), changes)
        assertEquals(JsonPrimitive("phone"), held)
        // His new yes is for this one.
        settings.pick("host")
        settled()
        assertEquals(Computer, mode)
    }

    @Test fun `a new Life beside the voice server of before gets nothing`() = runBlocking<Unit> {
        held = JsonPrimitive("remote")
        val settings = settings()
        settings.refresh()
        assertEquals(Cloud, mode)
        pairing.save(life.pair().copy(pairingId = "another"))
        assertEquals(Phone, mode)
        settings.refresh()
        settled()
        assertEquals(Phone, mode)
        assertEquals(listOf<JsonElement>(JsonNull), changes)
    }

    @Test fun `a half forgotten ends it`() = runBlocking<Unit> {
        held = JsonPrimitive("host")
        val settings = settings()
        settings.refresh()
        pairing.forget(Half.Voice)
        assertEquals(Phone, mode)
        pairing.pairing = atHome
        assertEquals("the same one again is a new pairing", Phone, mode)
        settings.refresh()
        settled()
        assertEquals(Phone, mode)
    }

    @Test fun `the same voice server with a new token keeps it`() = runBlocking<Unit> {
        held = JsonPrimitive("host")
        val settings = settings()
        settings.refresh()
        pairing.pairing = atHome.copy(token = "new-token-12345678")
        assertEquals(Computer, mode)
        settings.refresh()
        settled()
        assertEquals(Computer, mode)
        assertTrue(changes.isEmpty())
    }

    @Test fun `a pairing the phone can't read now sends nothing and loses nothing`() = runBlocking<Unit> {
        val seal = FlipSeal()
        val prefs = FakePreferences()
        val store = PairingStore(prefs, seal, left = {})
        store.save(life.pair())
        store.pairing = atHome
        store.dictation.accepted(Computer, store.dictationPairing)
        seal.isBusy = true
        val later = PairingStore(prefs, seal, left = {})
        assertNull(later.dictationPairing)
        assertEquals(Phone, later.dictation.mode(later.dictationPairing))
        seal.isBusy = false
        assertEquals(Computer, later.dictation.mode(later.dictationPairing))
    }
}
