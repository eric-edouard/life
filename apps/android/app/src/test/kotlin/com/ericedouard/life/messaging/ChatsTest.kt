package com.ericedouard.life.messaging

import androidx.compose.foundation.lazy.LazyListItemInfo
import androidx.compose.ui.graphics.ImageBitmap
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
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
import java.io.File
import java.lang.reflect.Proxy

/** The list over the real client and a made-up Life: the iPhone's `ChatListStoreTests`, for what this app reads. */
class ChatsTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val client = MCPClient(store)
    private var isByPerson = false
    private val api = { store.held?.let { LifeAPI(client, it.pairingId) } }
    private val list = ChatListModel(api, isArchived = false) { isByPerson }

    @After fun stop() = life.close()

    /** What each read asked, in order. */
    private val asked get() = life.bodies.map { Json.parseToJsonElement(it).jsonObject["params"]!!.jsonObject["arguments"]!!.jsonObject }
    private fun List<JsonObject>.words(name: String) = map { it[name]?.jsonPrimitive?.contentOrNull }
    private val names get() = list.rows.map { it.name }
    private fun numbers(range: IntRange) = range.map { "Chat $it" }

    /** Each read's answer, by its cursor and the version it held. */
    private fun answers(page: (before: String?, ifNot: String?) -> String) {
        life.answer = { asked.last().let { page(it["before"]?.jsonPrimitive?.content, it["ifNot"]?.jsonPrimitive?.content) } }
    }

    @Test fun theNextPageIsReadNearTheEndAndOnce() = runBlocking {
        answers { before, _ -> if (before == null) page(0..29, earlier = "c1") else page(28..49) }
        list.refresh()
        list.reached(list.rows[14].key)
        assertEquals("16 from the end: not yet", 1, asked.size)
        // He scrolls on while it is read.
        val key = list.rows[15].key
        listOf(async { list.reached(key) }, async { list.reached(key) }).forEach { it.await() }
        assertEquals(listOf(null, "c1"), asked.words("before"))
        assertEquals("each chat once", numbers(0..49), names)
        list.reached(list.rows.last().key)
        assertEquals("the end", 2, asked.size)
    }

    /** At the end of the list the spinner of a read pushes what stands under it off screen, and its failure brings that back. */
    @Test fun aNextPageThatFailedWaitsForHisTapOrTheListsNextRead() = runBlocking {
        answers { before, _ -> if (before == null) page(0..19, earlier = "c1") else page(20..20) }
        list.refresh()
        life.mcp = { exchange, _ -> exchange.answer(502) }
        list.reached(list.rows.last().key)
        assertEquals(20, names.size)
        assertFalse(list.isReadingEarlier)
        assertTrue(list.isEarlierMissing)
        val failed = life.bodies.size
        list.reached(list.rows.last().key)
        assertEquals("not again by itself", failed, life.bodies.size)
        life.mcp = null
        list.readEarlier()
        assertEquals(21, names.size)
        assertFalse(list.isEarlierMissing)
    }

    @Test fun theListsNextReadLetsTheNextPageBeAskedAgain() = runBlocking {
        answers { before, _ -> if (before == null) page(0..19, earlier = "c1") else page(20..20) }
        list.refresh()
        life.mcp = { exchange, _ -> exchange.answer(502) }
        list.reached(list.rows.last().key)
        life.mcp = null
        list.refresh()
        assertFalse(list.isEarlierMissing)
        list.reached(list.rows.last().key)
        assertEquals(21, names.size)
    }

    /** The spinner, "Try again" and the way to the archived ones come and go under the chats: none is where he is. */
    @Test fun onlyAChatSaysHowFarHeIs() {
        assertEquals("b", listOf(item("head"), item("a", "chat"), item("b", "chat"), item("earlier"), item("archived")).lastChat)
        assertNull(listOf(item("head"), item("nothing read"), item("archived")).lastChat)
    }

    private fun item(name: String, type: String? = null) = object : LazyListItemInfo {
        override val index = 0
        override val key = name
        override val offset = 0
        override val size = 0
        override val contentType = type
    }

    @Test fun leftTheListIsItsNewestPageAlone() = runBlocking {
        answers { before, _ -> if (before == null) page(0..29, "c29") else page(30..59) }
        list.refresh()
        list.readEarlier()
        assertEquals(60, names.size)
        list.keepNewest()
        assertEquals(numbers(0..29), names)
        list.refresh()
        assertEquals("one read, whatever he had scrolled to", 3, asked.size)
        list.reached(list.rows.last().key)
        assertEquals(numbers(0..59), names)
    }

    /** A page that comes after he left would leave a hole behind the newest. */
    @Test fun aPageReadWhileHeLeftIsNotAdded() = runBlocking {
        answers { before, _ -> page(if (before == null) 0..29 else if (before == "c29") 30..59 else 60..89, if (before == null) "c29" else "c59") }
        list.refresh()
        list.readEarlier()
        val answer = life.answer
        life.answer = { list.keepNewest(); answer(it) }
        list.readEarlier()
        assertEquals(numbers(0..29), names)
        assertFalse(list.isEarlierMissing)
    }

    /** A message lands in chat 40, on page two: it goes on top, and chat 29, pushed off page one, is not lost between them. */
    @Test fun aChangeReadsEveryPageShownAgain() = runBlocking {
        var version = "v1"
        answers { before, ifNot ->
            when {
                ifNot == version -> """{"version":"$version","unchanged":true}"""
                version == "v1" -> if (before == null) page(0..29, "c29") else page(30..59)
                before == null -> page(listOf(40) + (0..28), "c28", version = "v2")
                else -> page((29..59) - 40, version = "v2")
            }
        }
        list.refresh()
        list.readEarlier()
        assertEquals(numbers(0..59), names)
        list.refresh()
        assertEquals("nothing changed: one read, held by its version", listOf(null, null, "v1"), asked.words("ifNot"))
        assertEquals(60, names.size)
        version = "v2"
        list.refresh()
        assertEquals(numbers(40..40) + numbers(0..39) + numbers(41..59), names)
        assertEquals(listOf(null, "c28"), asked.words("before").takeLast(2))
    }

    /** What he reads never shrinks, nor counts as read, because a later page did not come. */
    @Test fun aChangeReadHalfwayLeavesTheListAndIsReadAgain() = runBlocking {
        var version = "v1"
        answers { before, _ -> page(if (before == null) 0..29 else 30..59, "c29".takeIf { before == null }, version) }
        list.refresh()
        list.readEarlier()
        version = "v2"
        life.mcp = { exchange, body -> if ("\"before\"" in body) exchange.answer(502) else exchange.answer(200, result(page(1..29, "c29", "v2"))) }
        list.refresh()
        assertEquals(numbers(0..59), names)
        assertEquals("v1", list.newest?.version)
        assertNull("one miss says nothing", list.staleBecause)
        list.refresh()
        assertNotNull(list.staleBecause)
        life.mcp = null
        list.refresh()
        assertEquals("v2", list.newest?.version)
        assertNull(list.staleBecause)
    }

    @Test fun byPersonIsAnotherListAndSoIsTheArchivedOne() = runBlocking {
        answers { before, _ -> page(0..29, "c1".takeIf { before == null }) }
        list.refresh()
        isByPerson = true
        list.refresh()
        assertEquals(listOf(null, "true"), asked.words("merged"))
        assertEquals("another shape holds no version", listOf(null, null), asked.words("ifNot"))
        list.readEarlier()
        assertEquals("the same list goes on", "true", asked.words("merged").last())
        ChatListModel(api, isArchived = true) { false }.refresh()
        assertEquals("true", asked.words("archived").last())
    }

    @Test fun theCountIsLifesAndNoneWithoutANetwork() = runBlocking {
        answers { _, _ -> page(0..1, unread = 3, archived = 12) }
        list.refresh()
        assertEquals(3, list.unreadChats)
        assertEquals(12, list.newest?.archivedCount)
        answers { _, _ -> fixture("read_chat_list_no_source") }
        list.refresh()
        assertEquals(0, list.unreadChats)
        assertEquals(emptyList<Any>(), list.newest?.networks)
    }

    @Test fun anotherPairingsAnswerIsNeverShown() = runBlocking {
        life.mcp = { exchange, _ ->
            store.held = store.held!!.copy(pairingId = "another")
            exchange.answer(200, result(page(0..1)))
        }
        list.refresh()
        assertNull(list.newest)
        assertNull(list.problem)
    }

    @Test fun aRowThisAppCannotReadIsLeftOutAlone() = runBlocking {
        answers { _, _ -> page(0..2).replaceFirst("\"name\":\"Chat 1\"", "\"title\":\"Chat 1\"") }
        list.refresh()
        assertEquals(listOf("Chat 0", "Chat 2"), names)
    }

    @Test fun aPictureIsReadOnceAndOneThatFailedAgain() = runBlocking {
        val (a, b, gone) = listOf("a", "b", "c").map { it.repeat(32) }
        val pictures = ChatPictures(api) { drawn }
        life.answer = { """{"missing":["$gone"],"pictures":[{"id":"$a","mime":"image/jpeg","data":"/9j/2Q=="}]}""" }
        // Life refuses the whole call for one id it does not know the shape of.
        pictures.want(listOf(a, gone, "p_ben", a))
        assertEquals(listOf(a, gone), asked.single()["ids"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertNotNull(pictures[a])
        assertNull(pictures[gone])
        pictures.want(listOf(gone, a))
        assertEquals("both known", 1, asked.size)
        life.mcp = { exchange, _ -> exchange.answer(502) }
        pictures.want(listOf(b))
        life.mcp = null
        pictures.want(listOf(b))
        assertEquals(3, asked.size)
        pictures.forget()
        assertNull(pictures[a])
    }

    @Test fun picturesLongScrolledPastGo() = runBlocking {
        val ids = (0..<ChatPictures.KEPT + 1).map { "%032x".format(it) }
        val pictures = ChatPictures(api) { drawn }
        life.answer = { """{"pictures":[${asked.last()["ids"]!!.jsonArray.joinToString(",") { """{"id":$it,"data":"/9j/2Q=="}""" }}]}""" }
        pictures.want(ids.dropLast(1))
        // Seen again: no longer the oldest.
        pictures.want(ids.take(1))
        pictures.want(ids.takeLast(1))
        assertNotNull(pictures[ids[0]])
        assertNull(pictures[ids[1]])
        assertTrue(asked.all { it["ids"]!!.jsonArray.size <= 64 })
    }

    private val drawn = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(ImageBitmap::class.java)) { proxy, method, given ->
        when (method.name) {
            "equals" -> proxy === given[0]
            "hashCode" -> 1
            else -> null
        }
    } as ImageBitmap

    private fun result(text: String) = """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}"""

    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name.json").readText()

    private fun page(chats: Iterable<Int>, earlier: String? = null, version: String = "v1", unread: Int = 0, archived: Int = 0): String {
        val list = Json.parseToJsonElement(fixture("read_chat_list")).jsonObject
        val row = list["chats"]!!.jsonArray.first().jsonObject
        return JsonObject(
            list + mapOf<String, JsonElement>(
                "chats" to JsonArray(chats.map { JsonObject(row + mapOf("ref" to JsonPrimitive("chat:whatsapp|$it"), "name" to JsonPrimitive("Chat $it"))) }),
                "earlier" to JsonPrimitive(earlier), "version" to JsonPrimitive(version),
                "unreadChats" to JsonPrimitive(unread), "archivedCount" to JsonPrimitive(archived),
            ),
        ).toString()
    }
}
