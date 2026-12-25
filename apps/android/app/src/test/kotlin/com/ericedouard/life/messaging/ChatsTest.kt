package com.ericedouard.life.messaging

import androidx.compose.foundation.lazy.LazyListItemInfo
import androidx.compose.ui.graphics.ImageBitmap
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import kotlinx.coroutines.CompletableDeferred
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
    private val list = ChatListModel(api, isArchived = false) { ChatListShape(isByPerson) }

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
        ChatListModel(api, isArchived = true) { ChatListShape() }.refresh()
        assertEquals("true", asked.words("archived").last())
    }

    @Test fun readEarlierStopsOnRepeatedOrZeroNewRowCursor() = runBlocking {
        // Repeating cursor with zero new rows clears `earlier` immediately.
        answers { before, _ ->
            if (before == null) page(0..2, "c2") else page(0..2, "c2")
        }
        list.refresh()
        assertEquals(3, list.rows.size)
        list.readEarlier()
        assertEquals(2, asked.size)
        assertEquals(3, list.rows.size)
        list.readEarlier()
        assertEquals("cleared cursor must stop further requests", 2, asked.size)

        // Cyclic cursor (c2 -> c3 -> c2) with new rows stops once c2 repeats.
        val cyclic = ChatListModel(api, isArchived = false) { ChatListShape() }
        answers { before, _ ->
            when (before) {
                null -> page(0..1, "c2")
                "c2" -> page(2..3, "c3")
                else -> page(4..5, "c2")
            }
        }
        cyclic.refresh()
        cyclic.readEarlier()
        cyclic.readEarlier()
        assertEquals(6, cyclic.rows.size)
        val callsAfterCycle = asked.size
        cyclic.readEarlier()
        assertEquals(callsAfterCycle, asked.size)
    }

    /** His filter shows what is held of it at once; whether nothing is there is Life's to say. */
    @Test fun aFilterShowsWhatIsHeldThenWhatLifeHas() = runBlocking {
        val chats = Chats(api) { false }
        answers { _, _ -> page(0..29, "c1") }
        chats.list.refresh()
        chats.toggle("whatsapp")
        chats.toggle("telegram")
        assertEquals(listOf("whatsapp", "telegram"), chats.sources)
        assertEquals("held rows", 30, chats.list.rows.size)
        assertFalse(chats.list.isShapeRead)
        chats.showOnly("telegram")
        assertEquals(0, chats.list.rows.size)
        chats.list.readEarlier { chats.list.isShapeRead }
        assertEquals("no page after another filter's", 1, asked.size)
        answers { _, _ -> page(50..51) }
        chats.list.refresh()
        assertEquals(listOf("telegram"), asked.last()["sources"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertNull("another shape holds no version", asked.last()["ifNot"])
        assertTrue(chats.list.isShapeRead)
        chats.toggle("telegram")
        assertNull("none left is all", chats.sources)
        assertEquals("the whole list is still held", 30, chats.list.rows.size)
    }

    @Test fun hisPickOfRowsShowsAtOnceAndGoesBackWhenNotKept() = runBlocking {
        var kept = false
        val chats = Chats(api) { kept }
        chats.showBy(person = true) { assertTrue(chats.isByPerson); false }
        assertFalse("Life refused", chats.isByPerson)
        chats.showBy(person = true) { true }
        assertTrue("saved, and the settings not read again yet", chats.isByPerson)
        kept = true
        chats.settingsRead()
        kept = false
        assertFalse("from then on Life's own, changed elsewhere too", chats.isByPerson)
    }

    /** Runs `follow` over these polls, each once; the pairing ends after the last. */
    private suspend fun Chats.followPolls(vararg polls: () -> String) {
        val left = ArrayDeque(polls.toList())
        life.answer = { name ->
            if (name != "chat.changed") page(0..0) else {
                val poll = left.removeFirst()
                if (left.isEmpty()) store.held = null
                poll()
            }
        }
        follow()
    }
    private val sent get() = life.bodies.map { Json.parseToJsonElement(it).jsonObject["params"]!!.jsonObject }
        .map { listOf(it["name"], it["cursor"], it["wait"]).map { word -> word?.jsonPrimitive?.content } }
    private fun nothing(cursor: String) = """{"cursor":"$cursor","events":[]}"""

    @Test fun followingReadsTheListAgainOnlyWhenAChatChanged() = runBlocking {
        val isTypingOver = CompletableDeferred<Unit>()
        val chats = Chats(api, pause = { if (it == Chats.TYPING_MILLIS) isTypingOver.await() }, enablePrefetch = false) { false }
        fun typing() = chats.typingIn(chats.list.rows.first().copy(ref = "chat:line|!a", merged = null))
        val onlyTyping = """{"cursor":"k4","events":[{"data":{"changes":["typing"],"chat":"chat:line|!a","typing":["Mai"]}}]}"""
        val seen = mutableListOf<List<String>>()
        chats.followPolls(
            { nothing("k1") }, { fixture("events_poll_chat_changed") }, { seen += typing(); fixture("events_poll_chat_changed_reread") },
            { onlyTyping },
            {
                seen += typing()
                // Nobody says he stopped.
                isTypingOver.complete(Unit)
                repeat(200) { if (typing().isNotEmpty()) Thread.sleep(10) }
                seen += typing()
                nothing("k5")
            },
        )
        val (changed, reread) = listOf("events_poll_chat_changed", "events_poll_chat_changed_reread")
            .map { Json.parseToJsonElement(fixture(it)).jsonObject["cursor"]!!.jsonPrimitive.content }
        val (list, poll) = "read_chat_list" to "chat.changed"
        assertEquals(
            listOf(
                listOf(poll, null, null), listOf(list, null, null), listOf(poll, "k1", "50000"), listOf(list, null, null),
                listOf(poll, changed, "50000"), listOf(list, null, null), listOf(poll, reread, "50000"), listOf(poll, "k4", "50000"),
            ),
            sent,
        )
        assertEquals(listOf(listOf("Mai"), listOf("Mai"), emptyList()), seen)
    }

    /** What a poll told is not passed over because the list could not be read then. */
    @Test fun aChangeNotReadIsNotPassedOver() = runBlocking {
        val pauses = mutableListOf<Long>()
        val chats = Chats(api, pause = { pauses += it; life.mcp = null }) { false }
        life.mcp = { exchange, body ->
            if ("events/poll" in body) exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":${nothing("k1")}}""") else exchange.answer(502)
        }
        chats.followPolls({ nothing("k2") })
        assertEquals(listOf(Chats.RETRY_MILLIS), pauses)
        assertEquals("from now, not from k1", listOf("chat.changed", null, null), sent.last())
    }

    /** Out of reach for two rounds with a cursor held, then back and quiet: the list is read, and called old no longer. */
    @Test fun aListThatCouldNotBeReadIsReadOnceLifeIsBack() = runBlocking {
        var rounds = 0
        val warned = mutableListOf<Boolean>()
        val chats = Chats(api, pause = { if (++rounds == 2) life.mcp = null }, enablePrefetch = false) { false }
        val polls = ArrayDeque(
            listOf<() -> String>(
                { nothing("k1") }, { life.mcp = { exchange, _ -> exchange.close() }; nothing("k2") },
                { warned += chats.list.staleBecause != null; nothing("k3") },
                { warned += chats.list.staleBecause != null; store.held = null; nothing("k4") },
            ),
        )
        life.answer = { name -> if (name == "chat.changed") polls.removeFirst()() else page(0..0) }
        chats.follow()
        assertEquals(listOf(true, false), warned)
        assertEquals(listOf("chat.changed", "k2", null), sent[sent.size - 3])
        assertEquals(listOf("read_chat_list", null, null), sent[sent.size - 2])
        assertEquals("held again", listOf("chat.changed", "k3", "50000"), sent.last())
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
