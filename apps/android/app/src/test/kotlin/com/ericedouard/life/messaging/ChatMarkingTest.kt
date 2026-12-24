package com.ericedouard.life.messaging

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.connector.ChatRow
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.ReadReceipt
import com.ericedouard.life.connector.Receipts
import com.ericedouard.life.connector.readReceipt
import com.sun.net.httpserver.HttpExchange
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.CountDownLatch

/** His marks and read receipts, over the real client and a made-up Life: the iPhone's `ChatMarkingTests`. */
class ChatMarkingTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val client = MCPClient(store)
    private var isOutOfReach = false
    private val chats = Chats({ store.held?.let { LifeAPI(client, it.pairingId) } }, isOutOfReach = { isOutOfReach }) { true }
    /** The networks his read receipts are on for, and whether this phone may send. */
    private var receiptsOn = emptySet<String>()
    private var sendsFromHere = true
    private var marksAnswer = """{"marks":[{"scope":"$TELEGRAM"}]}"""
    private var receiptAnswer = """{"done":true}"""
    private val ben get() = chats.list.rows.first { it.person == "person:ben" }

    @After fun stop() = life.close()

    init {
        life.answer = { name ->
            when (name) {
                "read_chat_list" -> list()
                "read_messaging_chat_page" -> page()
                "change_local_chat_state" -> marksAnswer
                else -> receiptAnswer
            }
        }
    }

    /** Every change asked: the tool, and its arguments. */
    private val changes get() = life.bodies.map { Json.parseToJsonElement(it).jsonObject["params"]!!.jsonObject }
        .map { it["name"]!!.jsonPrimitive.content to it["arguments"]!!.jsonObject }.filter { (name) -> !name.startsWith("read_") }
    private fun json(text: String) = Json.parseToJsonElement(text).jsonObject
    private fun fixture(name: String) = json(File("../../../fixtures/wire/life/$name.json").readText())
    private fun signals(source: String) = mapOf("signals" to json("""{"readReceipts":${source in receiptsOn}}"""), "takes" to json("""{"readReceipts":true}"""))

    private fun list(): String = fixture("read_chat_list_merged").let { list ->
        val rows = list["chats"]!!.jsonArray.map { it.jsonObject }.map { row ->
            val members = (row["merged"] as? JsonArray)?.map { member -> JsonObject(member.jsonObject + signals(member.jsonObject["ref"]!!.jsonPrimitive.content.sourceName)) }
            JsonObject(row + signals(row["source"]!!.jsonPrimitive.content) + if (members == null) emptyMap() else mapOf("merged" to JsonArray(members)))
        }
        JsonObject(list + mapOf("chats" to JsonArray(rows), "owner" to json("""{"sendsFromHere":$sendsFromHere}"""))).toString()
    }

    private val String.sourceName get() = removePrefix("chat:").substringBefore('|')

    private fun page(): String = fixture("read_messaging_chat_page").let { page ->
        JsonObject(page + ("chat" to JsonObject(page["chat"]!!.jsonObject + signals("whatsapp")))).toString()
    }

    private fun HttpExchange.refuse(why: String) =
        answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"type":"text","text":"$why"}]}}""")

    @Test fun aMarkIsOneChangeOfEveryChatOfItsRow() = runBlocking {
        chats.list.refresh()
        chats.mark(ben, ChatMark.Unread)
        chats.mark(ben, ChatMark.Pin(true))
        chats.mark(ben, ChatMark.Mute("always"))
        chats.mark(ben, ChatMark.Mute(null))
        chats.mark(ben, ChatMark.Archive(true))
        val both = """"chats":[{"chat":"$TELEGRAM"},{"chat":"$WHATSAPP"}]"""
        assertEquals(
            listOf(""""markedUnread":true""", """"pinned":1""", """"mutedUntil":"always"""", """"mutedUntil":null""", """"archived":true""")
                .map { "change_local_chat_state" to json("{$both,$it}") },
            changes,
        )
    }

    /** Shown while it is asked, and gone back with why. */
    @Test fun aMarkShowsAtOnceAndGoesBackWhenRefused() = runBlocking {
        chats.list.refresh()
        val was = ben
        var shown: List<ChatRow> = emptyList()
        life.mcp = { exchange, _ ->
            // Not the list's own read after it.
            if (shown.isEmpty()) shown = chats.list.rows
            exchange.refuse("Marks are per chat")
        }
        chats.mark(was, ChatMark.Archive(true))
        assertTrue("gone from his chats at once", shown.none { it.person == "person:ben" })
        assertEquals(was, ben)
        assertEquals("Not saved. Marks are per chat", chats.notSaved(ChatTarget(person = "person:ben"))?.words)
        life.mcp = null
        val group = chats.list.rows.last()
        life.answer = { shown = chats.list.rows; marksAnswer }
        chats.mark(group, ChatMark.Pin(true))
        assertEquals("pinned, it goes to the top", group.key, shown.first().key)
    }

    @Test fun outOfReachNothingIsAskedNorKeptForLater() = runBlocking {
        chats.list.refresh()
        isOutOfReach = true
        chats.mark(ben, ChatMark.Pin(true))
        assertNull(ben.marks.pinned)
        assertEquals("Not saved. ${Chats.OUT_OF_REACH}", chats.notSaved(ChatTarget(person = "person:ben"))?.words)
        isOutOfReach = false
        chats.list.refresh()
        assertEquals(emptyList<Any>(), changes)
    }

    @Test fun anAnswerThatNeverCameIsNotCalledARefusal() = runBlocking {
        chats.list.refresh()
        life.mcp = { exchange, _ -> exchange.close() }
        chats.mark(ben, ChatMark.Pin(true))
        assertTrue(chats.notSaved(ChatTarget(person = "person:ben"))!!.words.startsWith("May not be saved."))
    }

    /** What an older read says is not the last word on a newer tap. */
    @Test fun aTapStandsUntilAReadBegunAfterItWasSaved() {
        val (taps, target) = Taps() to ChatTarget(chat = TELEGRAM)
        val (pin, unread) = Tap(ChatMark.Pin(true)) to Tap(ChatMark.Unread)
        taps.add(target, pin)
        val before = taps.saved()
        pin.isSaved = true
        taps.settle(before)
        assertEquals(1, taps.shown(target, ChatRow.Marks()).pinned)
        val since = taps.saved()
        taps.add(target, unread)
        taps.settle(since)
        assertEquals("the one after it stays", ChatRow.Marks(markedUnread = true), taps.shown(target, ChatRow.Marks()))
        taps.remove(target, unread)
        assertEquals(ChatRow.Marks(), taps.shown(target, ChatRow.Marks()))
    }

    // Read receipts.

    @Test fun aReceiptNeedsHisSwitchAndTheChat() {
        val (yes, no) = Receipts(true) to Receipts(false)
        assertEquals(ReadReceipt("chat:a|b", "msg:a|1"), readReceipt("chat:a|b", "msg:a|1", yes, yes))
        for ((signals, takes) in listOf(no to yes, yes to no, null to yes, yes to null)) assertNull(readReceipt("chat:a|b", "msg:a|1", signals, takes))
        assertNull("nobody else wrote", readReceipt("chat:a|b", null, yes, yes))
    }

    /** A receipt is Life's read of its chat too: no chat is in two calls. */
    @Test fun readSendsAReceiptOnlyWhereHeAllowedIt() = runBlocking {
        receiptsOn = setOf("telegram")
        chats.list.refresh()
        assertEquals("May send read receipts on Telegram", receiptNote(chats.sent(ben.receipts)))
        chats.mark(ben, ChatMark.Read)
        assertEquals(
            setOf(
                "act_in_chat" to json("""{"act":"read","chat":"$TELEGRAM","message":"msg:telegram|telegram:4400000001/7"}"""),
                "change_local_chat_state" to json("""{"chats":[{"chat":"$WHATSAPP","readInLifeThrough":"$NEWEST"}],"markedUnread":false}"""),
            ),
            changes.toSet(),
        )
        assertEquals(2, changes.size)
    }

    @Test fun withNoSwitchOnReadIsLifesAlone() = runBlocking {
        chats.list.refresh()
        assertNull(receiptNote(chats.sent(ben.receipts)))
        chats.mark(ben, ChatMark.Read)
        assertEquals(listOf("change_local_chat_state"), changes.map { it.first })
        assertEquals(2, changes.single().second["chats"]!!.jsonArray.size)
    }

    @Test fun aPhonePairedByATypedCodeSendsNone() = runBlocking {
        receiptsOn = setOf("telegram", "whatsapp")
        sendsFromHere = false
        chats.list.refresh()
        assertNull(receiptNote(chats.sent(ben.receipts)))
        chats.mark(ben, ChatMark.Read)
        assertEquals(listOf("change_local_chat_state"), changes.map { it.first })
    }

    // Read as he sees it.

    /** The page on screen for a moment, its newest message there or not. */
    private suspend fun ChatPageModel.look(isOnScreen: Boolean = true) {
        withTimeoutOrNull(300) { keepRead({ isOnScreen }, pause = { awaitCancellation() }) { to, receipts -> chats.readAsSeen(this@look, to, receipts) } }
    }

    @Test fun aChatIsReadOnceItsNewestMessageIsSeen() = runBlocking {
        receiptsOn = setOf("whatsapp")
        chats.list.refresh()
        val page = chats.page(ChatTarget(chat = WHATSAPP))
        page.look()
        assertEquals("not read before it is open", 0, changes.size)
        page.open()
        page.look(isOnScreen = false)
        assertEquals(0, changes.size)
        page.look()
        val receipt = "act_in_chat" to json("""{"act":"read","chat":"$WHATSAPP","message":"$NEWEST"}""")
        assertEquals(listOf(receipt), changes)
        page.refresh()
        page.look()
        assertEquals("each newest message once", 1, changes.size)
        page.close()
        page.open()
        page.look()
        assertEquals("opened again: he may have marked it unread", 2, changes.size)
    }

    @Test fun aReadNotKeptWaitsForTheChatToBeReadAgain() = runBlocking {
        chats.list.refresh()
        val page = chats.page(ChatTarget(chat = WHATSAPP))
        page.open()
        life.mcp = { exchange, _ -> exchange.refuse("Not now") }
        page.look()
        page.look()
        assertEquals(1, changes.size)
        assertNull("he asked nothing: no word of it", chats.notSaved(page.target))
        life.mcp = null
        page.refresh()
        page.look()
        assertEquals(2, changes.size)
    }

    /** The next read is Life's alone, opened again or not; his own tap may send it again. */
    @Test fun aReceiptThatMayHaveGoneGoesAgainOnlyByHisTap() = runBlocking {
        receiptsOn = setOf("whatsapp")
        chats.list.refresh()
        val page = chats.page(ChatTarget(chat = WHATSAPP))
        page.open()
        life.mcp = { exchange, _ -> exchange.close() }
        page.look()
        life.mcp = null
        page.refresh()
        page.look()
        assertEquals(listOf("act_in_chat", "change_local_chat_state"), changes.map { it.first })
        page.close()
        page.open()
        page.look()
        assertEquals(1, changes.count { it.first == "act_in_chat" })
        chats.mark(page, ChatMark.Read)
        assertEquals(2, changes.count { it.first == "act_in_chat" })
    }

    /** Telegram's receipt went, WhatsApp's mark did not: only the mark is asked again. */
    @Test fun aReceiptThatWentIsNotRepeatedForAnotherChatsFailure() = runBlocking {
        receiptsOn = setOf("telegram")
        chats.list.refresh()
        val page = chats.page(ChatTarget(chat = WHATSAPP))
        page.open()
        life.mcp = { exchange, body ->
            if ("change_local_chat_state" in body) exchange.refuse("Not now")
            else exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\"done\":true}"}]}}""")
        }
        val row = ben
        assertFalse(chats.readAsSeen(page, row.readTo, row.receipts))
        assertEquals(setOf("act_in_chat", "change_local_chat_state"), changes.map { it.first }.toSet())
        life.mcp = null
        assertTrue(chats.readAsSeen(page, row.readTo, row.receipts))
        assertEquals(3, changes.size)
        val (tool, asked) = changes.last()
        assertEquals("change_local_chat_state", tool)
        assertEquals("both chats, in Life alone", 2, asked["chats"]!!.jsonArray.size)
    }

    @Test fun aReceiptThatNeverLeftGoesLater() = runBlocking {
        receiptsOn = setOf("whatsapp")
        chats.list.refresh()
        val page = chats.page(ChatTarget(chat = WHATSAPP))
        page.open()
        isOutOfReach = true
        page.look()
        assertEquals(0, changes.size)
        isOutOfReach = false
        // Life refuses the token, and no new one comes: the receipt was asked, and did not run.
        life.mcp = { exchange, _ -> exchange.answer(401) }
        life.token = { exchange, _ -> exchange.answer(503) }
        page.refresh()
        assertFalse(chats.readAsSeen(page, page.readTo, page.receipts))
        life.mcp = null
        page.refresh()
        page.look()
        assertEquals(listOf("act_in_chat", "act_in_chat"), changes.map { it.first })
    }

    /** The first is stuck, his tap's goes through, then the first proves never to have run: the one that went still counts. */
    @Test fun aReceiptThatWentOutlivesAnOlderCallThatNeverRan() = runBlocking {
        receiptsOn = setOf("whatsapp")
        chats.list.refresh()
        val page = chats.page(ChatTarget(chat = WHATSAPP))
        page.open()
        val arrived = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        life.mcp = { exchange, _ ->
            life.mcp = null
            arrived.complete(Unit)
            release.await()
            exchange.answer(401)
        }
        life.token = { exchange, _ -> exchange.answer(503) }
        val first = async { chats.readAsSeen(page, page.readTo, page.receipts) }
        arrived.await()
        assertTrue("one on its way is not sent beside itself", chats.readAsSeen(page, page.readTo, page.receipts))
        chats.mark(page, ChatMark.Read)
        release.countDown()
        assertFalse(first.await())
        assertTrue(chats.readAsSeen(page, page.readTo, page.receipts))
        assertEquals(listOf("act_in_chat", "change_local_chat_state", "act_in_chat", "change_local_chat_state"), changes.map { it.first })
    }

    /** Life may have moved the read before the network said no: the lists are read again, with no word of it. */
    @Test fun aRefusedReadAsSeenReadsTheListsAgain() = runBlocking {
        receiptsOn = setOf("whatsapp")
        chats.list.refresh()
        val page = chats.page(ChatTarget(chat = WHATSAPP))
        page.open()
        receiptAnswer = fixture("act_in_chat_refused").toString()
        val asked = life.bodies.size
        assertFalse(chats.readAsSeen(page, page.readTo, page.receipts))
        assertEquals("the act, then the list", asked + 2, life.bodies.size)
        assertTrue("read_chat_list" in life.bodies.last())
        assertNull(chats.notSaved(page.target))
    }

    /** Life's no comes inside an answer that is no error. */
    @Test fun aRefusedReceiptIsSaidAndNotRepeated() = runBlocking {
        receiptsOn = setOf("whatsapp")
        chats.list.refresh()
        val page = chats.page(ChatTarget(chat = WHATSAPP))
        page.open()
        receiptAnswer = fixture("act_in_chat_refused").toString()
        val reads = life.bodies.size
        chats.mark(page, ChatMark.Read)
        assertEquals("Not saved. Not deleted: this chat allows unsending for 2 minutes after it was sent.", chats.notSaved(page.target)?.words)
        assertEquals("the act, then the list: Life may have moved the read", reads + 2, life.bodies.size)
        page.look()
        assertEquals(listOf("act_in_chat", "change_local_chat_state"), changes.map { it.first })
    }

    /** One it skipped, or is not sure of, is read in Life: no word of it. */
    @Test fun aSkippedReceiptIsStillARead() = runBlocking {
        receiptsOn = setOf("whatsapp")
        chats.list.refresh()
        val page = chats.page(ChatTarget(chat = WHATSAPP))
        page.open()
        for (name in listOf("act_in_chat_skipped", "act_in_chat_unsure")) {
            receiptAnswer = fixture(name).toString()
            chats.mark(page, ChatMark.Read)
            assertNull(name, chats.notSaved(page.target))
        }
    }

    // Hidden messages, notifications, words.

    @Test fun aMessageHeHidesLeavesAtOnceAndComesBackWhenRefused() = runBlocking {
        val page = chats.page(ChatTarget(chat = WHATSAPP))
        page.open()
        val newest = page.messages.last()
        val count = page.messages.size
        assertNull(chats.hide(page, newest, isHidden = true))
        assertEquals(listOf("change_local_chat_state" to json("""{"chats":[{"chat":"$WHATSAPP"}],"hide":["$NEWEST"]}""")), changes)
        assertEquals(count - 1, page.messages.size)
        page.showsHidden = true
        assertTrue(page.messages.last().hidden)
        life.mcp = { exchange, _ -> exchange.refuse("Too many") }
        assertEquals("Too many", chats.hide(page, newest, isHidden = false))
        assertTrue(page.messages.last().hidden)
        page.close()
        assertFalse("until he leaves", page.showsHidden)
    }

    @Test fun aNotifyLevelIsKeptOnlyWhenLifeSaysSo() = runBlocking {
        val page = chats.page(ChatTarget(chat = WHATSAPP))
        page.open()
        chats.mark(page, ChatMark.Notify("off"))
        assertEquals("Not saved. Your computer kept the earlier choice.", chats.notSaved(page.target)?.words)
        assertNull(page.marks?.notify)
        marksAnswer = """{"marks":[]}"""
        chats.notifyPerson(page, "quiet")
        assertEquals("Your computer didn’t confirm it.", chats.notSavedFor("person:ben")?.why)
        assertNull(page.chat?.personNotify?.notify)
        assertEquals(json("""{"person":"person:ben","notify":"quiet"}"""), changes.last().second)
        marksAnswer = """{"marks":[{"scope":"$WHATSAPP","notify":"off"}]}"""
        chats.mark(page, ChatMark.Notify("off"))
        assertNull(chats.notSaved(page.target))
        assertEquals("off", page.marks?.notify)
    }

    @Test fun aMuteEndsInHisZone() {
        val paris = ZoneId.of("Europe/Paris")
        val now = Instant.parse("2026-10-20T10:00:00.250Z")
        assertEquals("2026-10-20T18:00:00Z", MuteFor.EightHours.until(now, paris))
        assertEquals("the same hour, over a clock change", "2026-10-27T11:00:00Z", MuteFor.Week.until(now, paris))
        assertEquals("always", MuteFor.Always.until(now, paris))
        val clock = HisClock(paris, is24Hour = true)
        assertEquals(
            listOf("Off", "Off", "Always", "Until 13:00", "Until Tue 27 Oct, 12:00"),
            listOf(null, "2026-10-20T09:00:00Z", "always", "2026-10-20T11:00:00Z", "2026-10-27T11:00:00Z").map { muteWords(it, now, clock) },
        )
    }

    @Test fun onlyARowTakenOverOthersLosesItsPlace() {
        val rows = listOf("a", "b", "c", "d")
        assertTrue(isTakenUp(rows, listOf("c", "a", "b", "d"), first = 2))
        assertFalse("another one", isTakenUp(rows, listOf("d", "a", "b", "c"), first = 2))
        assertFalse("one over it left", isTakenUp(rows, listOf("b", "c", "d"), first = 2))
        assertFalse("it left", isTakenUp(rows, listOf("a", "b", "d"), first = 2))
        assertFalse("the top", isTakenUp(rows, rows.reversed(), first = 0))
        assertFalse("above the rows", isTakenUp(rows, rows.reversed(), first = -1))
    }

    private companion object {
        const val TELEGRAM = "chat:telegram|4400000001"
        const val WHATSAPP = "chat:whatsapp|33600000001@s.whatsapp.net"
        const val NEWEST = "msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/3"
    }
}
