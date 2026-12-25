package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.settings.networks.FilteredChats
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import java.io.File
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.ConnectionPool
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import com.ericedouard.life.settings.networks.ChatFilter
import com.ericedouard.life.settings.networks.ChatFilterChange
import com.ericedouard.life.settings.networks.ChatFiltersModel

/** His chat filters end to end against a made-up Life that holds two of them. */
class ChatFiltersTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory()
    private val sent: MutableList<JsonObject> = Collections.synchronizedList(mutableListOf())
    private val read: MutableList<JsonObject> = Collections.synchronizedList(mutableListOf())
    /** What Life holds: words and on by id; who the ads filter keeps out. */
    private val held: MutableMap<String, Pair<String, Boolean>> =
        Collections.synchronizedMap(linkedMapOf("cf_ads" to ("Ads" to true), "cf_foot" to ("Football groups" to false)))
    private val out: MutableList<String> = Collections.synchronizedList(mutableListOf("shop", "bank"))
    private enum class Answer { Kept, Refused, LostKept, LostDropped }
    @Volatile private var answer = Answer.Kept
    @Volatile private var reads = true
    /** Runs as Life gets a change, before it answers. */
    @Volatile private var onChange: () -> Unit = {}

    @After fun stop() = life.close()

    private fun keep(change: JsonObject) {
        val filter = change["filter"]?.jsonObject ?: return Unit.also { out.removeAll { change.toString().contains("chat:whatsapp|$it") } }
        val id = filter["id"]?.jsonPrimitive?.content ?: "cf_new"
        val was = held[id] ?: ("" to true)
        if ("remove" in filter) held.remove(id)
        else held[id] = (filter["words"]?.jsonPrimitive?.content ?: was.first) to (filter["on"]?.jsonPrimitive?.content?.toBoolean() ?: was.second)
    }

    private fun list(asked: JsonObject): String {
        val filters = held.entries.joinToString(",") { (id, f) -> """{"id":"$id","words":"${f.first}","on":${f.second},"caught":2,"toRead":0}""" }
        val after = asked["before"]?.jsonPrimitive?.content
        val chats = if (asked["filter"]?.jsonPrimitive?.content != "cf_ads") emptyList() else out.toList()
        // One chat a page.
        val page = chats.drop(if (after == null) 0 else chats.indexOf(after) + 1).take(1)
        val earlier = page.lastOrNull()?.takeIf { it != chats.last() }
        val rows = page.joinToString(",") { """{"ref":"chat:whatsapp|$it","name":"$it","source":"whatsapp","caught":[{"filter":"cf_ads","why":"Only offers"}]}""" }
        return """{"filters":[$filters],"chats":[$rows],"earlier":${earlier?.let { "\"$it\"" }}}"""
    }

    init {
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val arguments = params["arguments"]!!.jsonObject
            val isChange = params["name"]!!.jsonPrimitive.content == "change_local_chat_state"
            if (isChange) {
                sent += arguments
                onChange()
                if (answer == Answer.Kept || answer == Answer.LostKept) keep(arguments)
            } else {
                read += arguments
            }
            val isLost = if (isChange) answer == Answer.LostKept || answer == Answer.LostDropped else !reads
            val text = if (!isChange) list(arguments) else if (answer == Answer.Refused) "Another filter already says that." else """{"marks":[]}"""
            if (isLost) exchange.answer(502)
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":${isChange && answer == Answer.Refused},"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }
    }

    private val client by lazy { MCPClient(store, http = { LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build() }) }
    private fun api() = store.held?.let { LifeAPI(client, it.pairingId) }

    private suspend fun CoroutineScope.model(): ChatFiltersModel {
        store.held = life.pair()
        return ChatFiltersModel(::api, this).also { it.refresh("cf_ads") }
    }

    private suspend fun CoroutineScope.settled() = coroutineContext.job.children.forEach { it.join() }
    private fun ChatFiltersModel.isOn(id: String) = isOn(filter(id)!!)

    @Test fun eachChangeGoesInItsOwnShape() = runBlocking<Unit> {
        val model = model()
        val ends = mutableListOf<String?>()
        val changes = listOf(
            ChatFilterChange.Add("Deliveries"), ChatFilterChange.Reword("cf_ads", "Ads and sales"), ChatFilterChange.Turn("cf_foot", true),
            ChatFilterChange.Remove("cf_foot"), ChatFilterChange.Keep("chat:whatsapp|shop", "cf_ads"),
        )
        for (change in changes) {
            model.change(change) { ends += it }
            settled()
        }
        assertEquals(List<String?>(5) { null }, ends)
        assertEquals(
            listOf(
                json("""{"filter":{"words":"Deliveries"}}"""), json("""{"filter":{"id":"cf_ads","words":"Ads and sales"}}"""),
                json("""{"filter":{"id":"cf_foot","on":true}}"""), json("""{"filter":{"id":"cf_foot","remove":true}}"""),
                json("""{"chats":[{"chat":"chat:whatsapp|shop"}],"archived":false}"""),
            ),
            sent.toList<Any>(),
        )
        assertEquals(listOf("Ads and sales", "Deliveries"), model.filters!!.map { it.words })
        assertEquals("the one he kept is gone from it", listOf("bank"), model.caughtBy("cf_ads")!!.chats.map { it.name })
    }

    @Test fun aSwitchShowsAtOnceAndGoesBackWithWhy() = runBlocking<Unit> {
        val model = model()
        answer = Answer.Refused
        val release = CountDownLatch(1)
        onChange = { release.await(5, TimeUnit.SECONDS) }
        try {
            model.change(ChatFilterChange.Turn("cf_ads", false))
            assertEquals(false, model.isOn("cf_ads"))
        } finally {
            release.countDown()
        }
        settled()
        assertEquals(true, model.isOn("cf_ads"))
        assertEquals("Another filter already says that.", model.refusal("cf_ads"))
    }

    @Test fun aLostAnswerIsSettledByWhatLifeHoldsAndSentOnce() = runBlocking<Unit> {
        val model = model()
        answer = Answer.LostKept
        model.change(ChatFilterChange.Turn("cf_ads", false))
        settled()
        assertEquals(false, model.isOn("cf_ads"))
        assertNull(model.refusal("cf_ads"))
        answer = Answer.LostDropped
        reads = false
        model.change(ChatFilterChange.Turn("cf_ads", true))
        settled()
        assertNull("nobody knows", model.isOn("cf_ads"))
        assertEquals(SettingsModel.UNKNOWN, model.refusal("cf_ads"))
        reads = true
        model.refresh()
        assertEquals(false, model.isOn("cf_ads"))
        assertEquals(SettingsModel.NOT_KEPT, model.refusal("cf_ads"))
        assertEquals(2, sent.size)
    }

    @Test fun onlyHisNewestTapOfASwitchThatWaitsIsSent() = runBlocking<Unit> {
        val model = model()
        val firstArrived = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        onChange = { if (firstArrived.complete(Unit)) release.await(5, TimeUnit.SECONDS) }
        try {
            model.change(ChatFilterChange.Turn("cf_ads", false))
            assertEquals(false, model.isOn("cf_ads"))
            withTimeout(5_000) { firstArrived.await() }
            model.change(ChatFilterChange.Turn("cf_ads", true))
            assertEquals(true, model.isOn("cf_ads"))
            model.change(ChatFilterChange.Turn("cf_ads", false))
            assertEquals(false, model.isOn("cf_ads"))
            assertEquals(1, sent.size)
        } finally {
            release.countDown()
        }
        settled()
        assertEquals(false, model.isOn("cf_ads"))
        assertEquals(listOf("false", "false"), sent.map { it["filter"]!!.jsonObject["on"]!!.jsonPrimitive.content })
    }

    @Test fun showMoreReadsOnePageMoreAndARefreshKeepsThem() = runBlocking<Unit> {
        val model = model()
        fun names() = model.caughtBy("cf_ads")!!.chats.map { it.name }
        assertEquals(listOf("shop"), names())
        model.showMore("cf_ads")
        settled()
        assertEquals(listOf("shop", "bank"), names())
        assertNull(model.caughtBy("cf_ads")!!.earlier)
        model.refresh("cf_ads")
        assertEquals(listOf("shop", "bank"), names())
        assertEquals("shop", read.last()["before"]!!.jsonPrimitive.content)
    }

    @Test fun anotherPairingStartsAfresh() = runBlocking<Unit> {
        val model = model()
        store.held = life.pair()
        model.refresh()
        assertNull("its chats were the other Life's", model.caughtBy("cf_ads"))
    }

    @Test fun aRowSaysWhatItDoesNow() {
        val filter = ChatFilter("cf", "Ads", isOn = true)
        assertEquals("No chats kept out", filter.detail(true))
        assertEquals("None kept out yet", filter.copy(toRead = 3).detail(true))
        assertEquals("1 chat kept out", filter.copy(caught = 1).detail(true))
        assertEquals("Off", filter.copy(caught = 4).detail(false))
        assertNull("not known", filter.detail(null))
    }

    @Test fun lifesOwnAnswerReads() {
        val held: FilteredChats = LifeAPI.json.decodeFromString(File("../../../fixtures/wire/life/read_chat_list_archived.json").readText())
        assertEquals(listOf(ChatFilter("cf_ads", "Ads and sales", isOn = true, caught = 0, toRead = 2)), held.filters)
        assertEquals("Dinner club", held.chats.single().name)
    }
}
