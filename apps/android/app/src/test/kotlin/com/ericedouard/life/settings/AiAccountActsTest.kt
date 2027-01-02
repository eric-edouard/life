package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import java.io.File
import java.time.Instant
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
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.ai.AiAccountAct
import com.ericedouard.life.settings.ai.AiAccountActs

/** A saved reset is spent once, whatever becomes of its answer, end to end against a made-up Life. */
class AiAccountActsTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    private val sent: MutableList<JsonObject> = Collections.synchronizedList(mutableListOf())
    @Volatile private var answer: String? = fixture("change_ai_account")
    @Volatile private var isRefused = false
    @Volatile private var rpcError: String? = null
    @Volatile private var checkedAt = "2026-12-22T10:00:00Z"
    private var now = Instant.parse("2026-12-22T10:05:00Z")

    @After fun stop() = life.close()

    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name.json").readText()

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val isAct = params["name"]!!.jsonPrimitive.content == "change_ai_account"
            if (isAct) sent += params["arguments"]!!.jsonObject
            val text = if (isAct) answer else
                """{"sections":[],"settings":[{"key":"k","label":"","section":"ai","control":{"kind":"pills"},"default":null,"value":null,"isChanged":false,"rules":[]}],
                    "aiOverview":{"memory":{"provider":"OpenRouter"},"askLife":{"effective":"Work"},"agents":{"effective":"Work"},
                    "accounts":[{"instanceId":"work","driver":"claudeAgent","label":"Work","checkedAt":"$checkedAt","savedResets":{"count":2}}]}}"""
            val error = rpcError.takeIf { isAct }
            if (error != null) exchange.answer(200, """{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"$error"}}""")
            else if (text == null) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":${isAct && isRefused},"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private val client by lazy { MCPClient(store, http = { LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build() }) }
    private fun api() = store.held?.let { LifeAPI(client, it.pairingId) }

    private suspend fun CoroutineScope.models(): Pair<SettingsModel, AiAccountActs> {
        store.held = life.pair()
        val settings = SettingsModel(::api, this)
        assertNotNull(settings.refresh())
        return settings to AiAccountActs(::api, settings, this) { now }
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }
    private val SettingsModel.account get() = view!!.aiOverview!!.account("work")!!
    private val SettingsModel.readFrom get() = view!!.setting("k")!!.readFrom
    private val use = AiAccountAct.UseSavedReset(savedCount = 2, creditId = "c1")

    @Test fun twoTapsSpendOneAndLifeIsToldWhatHeSaw() = runBlocking<Unit> {
        val (settings, acts) = models()
        acts.act(settings.account, use, settings.readFrom)
        acts.act(settings.account, use, settings.readFrom)
        assertEquals("work", acts.busy)
        settled()
        assertNull(acts.busy)
        assertNull(acts.unsure(settings.account))
        assertEquals(listOf(json("""{"act":"use_saved_reset","instanceId":"work","confirmed":true,"savedCount":2,"creditId":"c1"}""")), sent.toList<Any>())
    }

    @Test fun oneThatMayHaveGoneHoldsBackTheNextUntilTheAccountIsReadAgain() = runBlocking<Unit> {
        val (settings, acts) = models()
        for ((hour, lost) in listOf("10" to fixture("change_ai_account_unsure"), "11" to null, "12" to "not what was asked")) {
            now = Instant.parse("2026-12-22T$hour:05:00Z")
            sent.clear()
            answer = lost
            checkedAt = "2026-12-22T$hour:00:00Z"
            settings.refresh()
            acts.act(settings.account, use, settings.readFrom)
            settled()
            assertNotNull("$lost", acts.unsure(settings.account))
            assertNull("never said as failed", acts.refusal("work"))
            acts.act(settings.account, use, settings.readFrom)
            settled()
            assertEquals("read before it, the account tells nothing", 1, sent.size)
            checkedAt = "2026-12-22T$hour:06:00Z"
            settings.refresh()
            assertNull(acts.unsure(settings.account))
        }
    }

    @Test fun aRefusalSaysWhyAndHoldsNothingBack() = runBlocking<Unit> {
        val (settings, acts) = models()
        answer = "Your saved resets changed."
        isRefused = true
        acts.act(settings.account, use, settings.readFrom)
        settled()
        assertEquals(answer, acts.refusal("work")?.reason)
        assertNull(acts.unsure(settings.account))
        isRefused = false
        answer = fixture("change_ai_account")
        acts.act(settings.account, AiAccountAct.AllowUsageAccess, settings.readFrom)
        settled()
        assertNull(acts.refusal("work"))
        assertEquals(json("""{"act":"allow_usage_access","instanceId":"work","confirmed":true}"""), sent.last())
    }

    /** The iPhone's `anOlderLifeSaysToUpdateAndABrokenAnswerIsUnsure`. */
    @Test fun anOlderLifeSaysToUpdateAndABrokenAnswerIsUnsure() = runBlocking<Unit> {
        val (settings, acts) = models()
        rpcError = "Tool change_ai_account not found"
        acts.act(settings.account, use, settings.readFrom)
        settled()
        val refusal = acts.refusal("work") as LifeError.Failed
        assertTrue(refusal.needsUpdate)
        assertEquals("Update Life on your computer to do this from here.", refusal.reason)
        assertNull("nothing was asked", acts.unsure(settings.account))
        rpcError = "Internal error"
        acts.act(settings.account, use, settings.readFrom)
        settled()
        assertNull(acts.refusal("work"))
        assertNotNull(acts.unsure(settings.account))
    }

    @Test fun anAccountOfAnotherPairingIsNeverActedOn() = runBlocking<Unit> {
        val (settings, acts) = models()
        val (account, readFrom) = settings.account to settings.readFrom
        store.held = life.pair()
        acts.act(account, use, readFrom)
        settled()
        assertEquals(0, sent.size)
    }
}
