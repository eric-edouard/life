package com.ericedouard.life.messaging

import com.ericedouard.life.ui.dayLine

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** How a chat's messages stand together and what they say: the iPhone's `ChatRunsTests` and `ChatPageLinesTests`. */
class MessageRowsTest {
    private val paris = ZoneId.of("Europe/Paris")
    private val clock = HisClock(paris, is24Hour = true)

    private fun message(id: String, at: String, from: String? = "Ben", chat: String = "chat:whatsapp|a") = ChatMessage(
        id, chat, Instant.parse(at), fromMe = from == null, sender = from?.let { ChatMessage.Sender(name = it) }, text = id,
    )

    private fun <T> asking(name: String, read: suspend (LifeAPI) -> T): T = FakeLife().use { life ->
        life.answer = { File("../../../fixtures/wire/life/$name.json").readText() }
        val store = FakeLife.Memory(life.pair())
        runBlocking { read(LifeAPI(MCPClient(store), store.held!!.pairingId)) }
    }

    @Test fun aRunIsOnePersonsWithinTwoMinutes() {
        val rows = messageRows(
            listOf(
                message("a", "2026-12-09T09:00:00Z"), message("b", "2026-12-09T09:02:00Z"), message("c", "2026-12-09T09:04:01Z"),
                message("d", "2026-12-09T09:04:10Z", from = null), message("e", "2026-12-09T09:04:20Z", from = "Cleo"),
            ),
            firstUnread = emptySet(), paris,
        )
        assertEquals(listOf(true, false, true, true, true), rows.map { it.opensRun })
        assertEquals(listOf(false, true, true, true, true), rows.map { it.closesRun })
    }

    @Test fun aDayANetworkAndWhatIsNewEachBreakARun() {
        val rows = messageRows(
            listOf(
                message("a", "2026-12-09T22:59:00Z"), message("b", "2026-12-09T23:00:00Z"),
                message("c", "2026-12-09T23:00:10Z", chat = "chat:telegram|b"), message("d", "2026-12-09T23:00:20Z", chat = "chat:telegram|b"),
            ),
            firstUnread = setOf("d"), paris,
        )
        assertEquals("midnight in Paris", listOf(LocalDate.of(2026, 12, 9), LocalDate.of(2026, 12, 10), null, null), rows.map { it.newDay })
        assertEquals(listOf(null, null, "telegram", null), rows.map { it.newNetwork })
        assertEquals(listOf(true, true, true, true), rows.map { it.opensRun })
        assertEquals(listOf(false, false, false, true), rows.map { it.isFirstUnread })
    }

    /** Regression: the date line and the room over a message came only with it, after his bubble had settled. */
    @Test fun whatHeSendsStandsAsItsMessagesWill() {
        fun pending(at: String, before: ChatMessage?, chat: String = "chat:whatsapp|a") =
            pendingRows(listOf("b", "c").map { pendingMessage(chat, Instant.parse(at).toEpochMilli(), it) }, before, paris)
        for (from in listOf("Ben", null)) for (at in listOf("2026-12-09T09:01:00Z", "2026-12-09T09:59:00Z", "2026-12-09T10:00:00Z", "2026-12-09T23:00:00Z")) {
            val last = message("a", "2026-12-09T09:00:00Z", from)
            val sent = messageRows(listOf(last, message("b", at, from = null), message("c", at, from = null)), firstUnread = emptySet(), paris).drop(1)
            assertEquals("$from, $at", sent, pending(at, last).map { row -> row.copy(message = row.message.copy(id = row.message.text)) })
        }
        assertEquals(listOf(true, false), pending("2026-12-09T09:00:00Z", before = null).map { it.newDay != null })
        // After a Send still standing on another of a person's networks, its mark is there before either lands.
        val standing = pendingMessage("chat:whatsapp|a", Instant.parse("2026-12-09T09:00:00Z").toEpochMilli())
        assertEquals(listOf("imessage", null), pending("2026-12-09T09:01:00Z", standing, "chat:imessage|a").map { it.newNetwork })
        assertEquals(listOf(false, false), pending("2026-12-09T09:01:00Z", standing).map { it.opensRun })
    }

    /** Regression: a photo or a quote came only with its message, and moved the chat. */
    @Test fun aPendingFileAndQuoteHaveTheSizeAndWordsOfTheirMessages() {
        val photo = OwnerComposedMessage.File("file_1", "Photo.jpg", "image/jpeg", 9)
        assertEquals(ChatMessage.File("photo", "Photo.jpg", "file_1", "image/jpeg", 9, 780, 585), photo.asPending(780 to 585))
        assertEquals("Life tells no size for a HEIC", null, photo.copy(type = "image/heic").asPending(780 to 585).width)
        assertEquals("file", photo.copy(type = "application/pdf").asPending(null).kind)
        assertEquals("Ben" to "a", quoteOf(message("a", "2026-12-09T09:00:00Z")).let { it.senderName to it.line })
        assertEquals("You" to "Photo", quoteOf(message("a", "2026-12-09T09:00:00Z", from = null).copy(text = "", kind = "photo")).let { it.senderName to it.line })
    }

    @Test fun everyKindOfMessageSaysSomething() {
        val messages = asking("read_messaging_chat_page_kinds") { it.readChatPage(ChatTarget(chat = "chat:whatsapp|a")) }.messages
        fun one(number: Int) = messages.single { it.id.endsWith("/$number") }
        assertEquals("Instagram post\nhttps://www.instagram.com/p/AbC123/", one(23).words)
        assertEquals("Voice message · not on Android yet\nOn arrive dans 10 minutes", one(0).words)
        assertEquals("View-once photo", one(21).unavailable!!.line)
        assertEquals("🎉", one(13).words)
        assertEquals("😊", one(3).words)
        assertEquals("Forget what I said", one(15).words)
        assertTrue(one(15).deleted != null)
        assertEquals("Video call · 2 min", one(14).run { call!!.line(clock.time(at)) })
        assertTrue(one(14).isLine)
        assertTrue(one(19).hidden)
        assertEquals("Photo", one(22).replyTo!!.line)
        assertEquals(listOf("You", "Cleo"), one(17).reactions.first().names)
    }

    @Test fun anEditedMessagesVersionsAreOldestFirst() {
        assertEquals(listOf("See you at 8", "See you at dinner at 8"), asking("read_message_versions") { it.readMessageVersions("msg:a") }.map { it.text })
    }

    @Test fun aCallSaysHowLongOrWhen() {
        fun line(seconds: Int?, video: Boolean = false, missed: Boolean = false) = ChatMessage.Call(seconds, video, missed).line("21:04")
        assertEquals("Missed video call · 21:04", line(null, video = true, missed = true))
        assertEquals("Call · 21:04", line(null))
        assertEquals("Call · 42 s", line(42))
        assertEquals("Call · 12 min", line(720))
        assertEquals("Video call · 1 h 5 min", line(3_900, video = true))
    }

    @Test fun theChatSaysItsNetworksAndPeople() {
        assertEquals("Telegram · 7 people", PageChat(ref = "chat:telegram|a", name = "Padel", isGroup = true, members = 7).subline)
        val ben = PageChat(ref = "chat:imessage|a", name = "Ben")
        assertEquals("iMessage", ben.subline)
        assertEquals("Start of your iMessage history with Ben · since 9 Dec 2026", ben.startLine(Instant.parse("2026-12-09T09:00:00Z"), clock))
        assertEquals("Ana, Ben and Cleo", listed(listOf("Ana", "Ben", "Cleo")))
        assertNull(typingLine(emptyList(), isGroup = true))
    }

    @Test fun aDayIsNamedAsHeWouldSayIt() {
        val today = LocalDate.of(2026, 12, 9)
        assertEquals(
            listOf("Today", "Yesterday", "Thu 3 Dec", "Wed 3 Dec 2025"),
            listOf(today, today.minusDays(1), LocalDate.of(2026, 12, 3), LocalDate.of(2025, 12, 3)).map { dayLine(it, today) },
        )
    }

    /** A stranger wrote it: only web pages open, and only where the words show their address. */
    @Test fun onlyWebAddressesAreLinks() {
        fun links(text: String) = webLinks(text).map { (at, address) -> text.substring(at) to address }
        assertEquals(listOf("https://example.com/a" to "https://example.com/a"), links("Look: https://example.com/a."))
        assertEquals(listOf("www.example.com" to "https://www.example.com"), links("(www.example.com)"))
        assertEquals(2, links("http://a.example and http://b.example").size)
        assertEquals(emptyList<Any>(), links("life://card/1 tel:123 intent://x javascript:alert(1) ana@www.example.com"))
    }

    @Test fun pendingMessageKeepsTranslationOnSentBubble() {
        val tr = ChatMessage.Translation(into = "en", text = "Dinner tomorrow?")
        val pending = pendingMessage("chat:whatsapp|a", Instant.parse("2026-12-09T09:00:00Z").toEpochMilli(), "พรุ่งนี้ไปกินข้าวกันไหม", translation = tr)
        assertEquals(tr, pending.translation)
    }

    @Test(timeout = 5_000) fun aHostileTailFreezesNothing() {
        assertEquals("https://example.com/a", webLinks("https://example.com/a" + ")".repeat(100_000)).single().second)
        assertEquals("https://example.com/a_(b)", webLinks("(https://example.com/a_(b)).").single().second)
    }
}
