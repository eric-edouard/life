package com.ericedouard.life.messaging

import com.ericedouard.life.connector.CodeSaves

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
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
import java.time.Instant
import java.nio.file.Files

/** An open chat over the real client and a made-up Life: the iPhone's `ChatPageStoreTests`, for what this app reads. */
class ChatPageModelTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val client = MCPClient(store)
    private val api = { store.held?.let { LifeAPI(client, it.pairingId) } }
    private val chat = ChatPageModel(api, ChatTarget(chat = CHAT))

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test fun codesKeepOnlyConfirmedCopiesThroughHideRevocationAndRestart() = runBlocking {
        val root = Files.createTempDirectory("vault-controller").toFile()
        val copies = MessageVaultTest.SyntheticKey()
        val linked = MessageVaultTest.SyntheticKey()
        val id = checkNotNull(api()).pairingId
        val folder = root.resolve("message-vault")
        val vault = MessageVault(folder, id, linked) { true }
        val secret = ChatMessage("msg:whatsapp|whatsapp:test/1", "chat:whatsapp|test", Instant.EPOCH, text = "Password: syntheticviolet", cut = false)
        val header = PageChat(merged = listOf(PageChat.Member(secret.chat, ChatRow.Newest(secret.id, secret.at))),
            name = "Test", personNotify = PageChat.PersonNotify("person:test"))
        val page = ChatPageRead(header, listOf(secret), null, null, true, ReadThrough())
        val recovery = VaultRecovery()
        val file = root.resolve("code-copies/records")
        val journal = VaultCopies.enroll(recovery, copies, file)
        val message = VaultMessage(secret.id, secret.chat, secret.at, null, null, VaultMessage.Kind.Password, "syntheticviolet")
        val record = recovery.seal(message, Instant.now())
        val host = CodeSaves(recovery.identity, listOf(record.toCodeSaveRecord()), emptyList())
        journal.reconcile(host, recovery)
        journal.write(file)
        val emptyHost = java.util.concurrent.atomic.AtomicBoolean()
        val offline = java.util.concurrent.atomic.AtomicBoolean()
        life.route("/code-saves") { exchange ->
            when {
                offline.get() -> exchange.answer(503)
                emptyHost.get() && exchange.requestMethod == "GET" -> exchange.answer(200, "null")
                exchange.requestMethod == "GET" -> exchange.answer(200, Json.encodeToString(host))
                else -> exchange.answer(413, "Encrypted saves are full", "text/plain")
            }
        }
        val prompts = java.util.concurrent.atomic.AtomicInteger()
        val timers = TestScope(UnconfinedTestDispatcher())
        val clock = timers.testScheduler
        fun advance(ms: Long) {
            clock.advanceTimeBy(ms)
            clock.runCurrent()
        }
        var approve: suspend () -> Boolean = { advance(35_000); true }
        lateinit var currentVisit: VaultSession.Visit
        fun controller(directory: java.io.File = root) = OwnerCodes(timers, api, directory, com.ericedouard.life.cards.OwnerPrompt(), Chats(api) { false },
            deviceKey = { if (it.startsWith("copies.")) copies else linked },
            newSession = { pairing ->
                val visit = VaultSession.Visit({ clock.currentTime }) { prompts.incrementAndGet(); approve() }
                currentVisit = visit
                VaultSession(this, pairing, api, MessageVault(folder, pairing, linked, visit::approve), visit)
            })
        val codes = controller()
        val restarted = controller()
        try {
            vault.enable()
            fun wire(messages: List<ChatMessage>) = """{"chat":""" + Json.encodeToString(header) + ""","messages":""" + Json.encodeToString(messages) + "}"
            val reference = secret.copy(id = "msg:whatsapp|whatsapp:test/2",
                text = "Recovery phrase: alpha beta gamma delta one two three four five six seven eight")
            vault.capture(page.copy(messages = listOf(secret, reference)), checkNotNull(vault.ticket()))
            for (cancel in listOf(true, false)) {
                val directory = root.resolve("initial-$cancel")
                val records = directory.resolve("code-copies/records")
                val fresh = controller(directory)
                emptyHost.set(true)
                fresh.pair()
                val source = fresh.items.first { !it.sensitive }
                life.answer = { wire(listOf(secret)) }
                fresh.open(source, save = true)
                val offered = checkNotNull(fresh.recoveryCode)
                assertFalse(records.exists())
                if (cancel) {
                    fresh.lock()
                    emptyHost.set(false)
                    fresh.open()
                    assertTrue(fresh.needsKey)
                    fresh.open(code = offered)
                    assertFalse(records.exists())
                    fresh.open(code = recovery.code)
                    assertTrue(fresh.items.any { it.record != null })
                } else {
                    fresh.open(source, save = true, acknowledged = true)
                    assertEquals(offered, VaultCopies.read(records).unlock(copies).code)
                    assertFalse(VaultCopies.read(records).canAdopt(sameComputer = true))
                    emptyHost.set(false)
                    fresh.open(remove = true)
                    assertTrue(fresh.needsKey && !fresh.pending)
                    val cancelled = VaultCopies.read(records)
                    assertFalse(cancelled.canAdopt(sameComputer = false))
                    assertTrue(cancelled.saves.deleted.isEmpty() && cancelled.cancelling != null)
                    fresh.open(code = recovery.code)
                    assertEquals(host.records.single(), fresh.items.single { it.record != null }.record)
                }
                fresh.lock()
            }
            emptyHost.set(false)
            prompts.set(0)
            val hidden = setOf("person:test")
            codes.updateHidden(hidden)
            codes.pair()
            assertEquals(2, codes.items.size)
            life.answer = { wire(listOf(reference)) }
            val sensitive = codes.items.single { it.sensitive }
            codes.open(sensitive)
            assertTrue(codes.hasSource && codes.revealed?.value == null)
            assertEquals(1, prompts.get())
            assertEquals(30_000L, currentVisit.remaining())
            advance(29_999)
            assertTrue(codes.unlocked && codes.hasSource)
            assertEquals(1L, currentVisit.remaining())
            codes.open(sensitive)
            assertEquals(2, prompts.get())
            assertEquals(30_000L, currentVisit.remaining())
            advance(29_999)
            assertTrue(codes.unlocked && codes.hasSource)
            advance(1)
            assertTrue(!codes.unlocked && !codes.hasSource)
            approve = { false }
            codes.open(sensitive)
            assertTrue(!codes.unlocked && !codes.hasSource)
            val started = kotlinx.coroutines.CompletableDeferred<Unit>()
            val resume = kotlinx.coroutines.CompletableDeferred<Boolean>()
            approve = { started.complete(Unit); resume.await() }
            val pending = launch { codes.open(sensitive) }
            kotlinx.coroutines.withTimeout(5_000) { started.await() }
            codes.lock()
            resume.complete(true)
            pending.join()
            assertTrue(!codes.unlocked && !codes.hasSource && !currentVisit.active())
            approve = { true }
            codes.open(sensitive)
            assertTrue(codes.unlocked)
            val denied = Any()
            approve = { false }
            codes.open(sensitive, save = true, presenter = denied)
            assertTrue(!codes.unlocked && codes.failure != null && codes.failedPresenter === denied)
            assertTrue(!currentVisit.active() && VaultCopies.read(file).pending == null)
            approve = { advance(35_000); true }
            codes.open(sensitive)
            advance(29_999)
            codes.open(sensitive, save = true)
            assertTrue(codes.unlocked && codes.pending && codes.failure?.contains("full") == true)
            val prepared = checkNotNull(VaultCopies.read(file).pending?.save)
            assertEquals(VaultMessage.Kind.PhraseCopy, recovery.restore(prepared.decoded()).message.kind)
            advance(29_999)
            assertTrue(codes.unlocked)
            advance(1)
            assertFalse(codes.unlocked)
            approve = { true }
            codes.updateHidden(hidden)
            assertTrue(codes.items.single().record != null)
            codes.open()
            assertTrue(codes.unlocked && codes.pending && codes.failure?.contains("full") == true)
            val saved = codes.items.single()
            codes.updateHidden(hidden)
            assertTrue(codes.unlocked && saved.record != null)
            for (name in listOf("Beach house", "Inês", "Paulo’s garage", "Jean-Luc", "京都")) assertEquals(name, OwnerCodes.safeName(name))
            for (name in listOf("PIN", "code", "OTP", "abc123", "key: blue", "a@b", "abc\nxyz", "one two three four five")) assertNull(OwnerCodes.safeName(name))
            val chatRow = ChatRow(person = "person:test", source = "whatsapp", name = "Beach house",
                last = ChatRow.Last(secret.id, secret.at), merged = listOf(ChatRow.Member(secret.chat, ChatRow.Newest(secret.id, secret.at))))
            fun label(rows: List<ChatRow>, omitted: Set<String> = emptySet()) = OwnerCodes.context(saved, rows, omitted, vault::identifier)
            assertEquals(listOf(saved), OwnerCodes.matching("beach house", listOf(saved)) { label(listOf(chatRow)) })
            assertNull(label(listOf(chatRow), hidden))
            assertNull(label(listOf(chatRow), setOf(secret.chat)))
            assertNull(label(listOf(chatRow.copy(marks = ChatRow.Marks(hiddenInLife = true)))))
            assertNull(label(listOf(chatRow, chatRow.copy(name = "Other"))))
            life.answer = { wire(listOf(secret)) }
            codes.open(saved)
            assertEquals("syntheticviolet", codes.revealed?.value)
            assertFalse(codes.hasSource)
            codes.updateHidden(emptySet())
            val presenter = Any()
            codes.open(saved, presenter = presenter)
            codes.leave(Any())
            assertTrue(codes.presenter === presenter && codes.hasSource)
            codes.leave(presenter)
            assertTrue(codes.revealed == null && !codes.unlocked)
            for (messages in listOf(listOf(secret.copy(text = "Password: different")), emptyList())) {
                life.answer = { wire(messages) }
                codes.open(saved)
                assertFalse(codes.hasSource)
                assertEquals("syntheticviolet", codes.revealed?.value)
            }
            offline.set(true)
            codes.open(saved)
            assertTrue(!codes.hasSource && codes.verified != null && codes.revealed?.value == "syntheticviolet")
            advance(29_999)
            approve = { advance(35_000); true }
            codes.open(showKey = true)
            assertNotNull(codes.recoveryCode)
            advance(29_999)
            assertNotNull(codes.recoveryCode)
            advance(1)
            assertNull(codes.recoveryCode)
            approve = { true }
            codes.open(showKey = true)
            assertNotNull(codes.recoveryCode)
            codes.open(acknowledged = true)
            assertNull(codes.recoveryCode)
            codes.revoke()
            restarted.pair()
            restarted.open()
            assertTrue(!restarted.unlocked && restarted.items.isEmpty())
            store.save(checkNotNull(store.held).copy(pairingId = "new"))
            restarted.pair()
            restarted.toggle()
            assertTrue(restarted.enabled && restarted.items.isEmpty())
            offline.set(false)
            restarted.open()
            assertTrue(restarted.pending && restarted.items.size == 1)
            offline.set(true)
            restarted.open(remove = true)
            assertFalse(restarted.pending)
            restarted.open(saved, remove = true)
            assertTrue(restarted.checkingDeletions)
            assertTrue(restarted.unlocked && restarted.items.isEmpty())
        } finally {
            codes.lock()
            restarted.lock()
            root.deleteRecursively()
        }
    }

    @After fun stop() = life.close()

    private val asked get() = life.bodies.map { Json.parseToJsonElement(it).jsonObject["params"]!!.jsonObject["arguments"]!!.jsonObject }
    private fun words(name: String) = asked.map { it[name]?.jsonPrimitive?.contentOrNull }
    private val texts get() = chat.messages.map { it.text }
    private fun numbers(range: IntRange) = range.map { "Message $it" }

    /** Messages 1 to `newest`, thirty a page, as Life pages them. */
    private var newest = 100
    private fun paged() {
        life.answer = {
            val ask = asked.last()
            fun at(name: String) = ask[name]?.jsonPrimitive?.contentOrNull?.substringAfterLast('/')?.toInt()
            val range = at("before")?.let { it - 30..<it } ?: at("after")?.let { it + 1..it + 30 } ?: at("around")?.let { it - 15..it + 15 } ?: (newest - 29..newest)
            page(range.first.coerceAtLeast(1)..range.last.coerceAtMost(newest))
        }
    }

    @Test fun vaultReadsOnlyOpenVisiblePagesAndChecksOriginalByReference() = runBlocking {
        val root = Files.createTempDirectory("vault-chat").toFile()
        try {
            val vault = MessageVault(root, checkNotNull(api()).pairingId, MessageVaultTest.SyntheticKey()) { true }
            val session = coroutineScope {
                val active = VaultSession(this, checkNotNull(api()).pairingId, api, vault)
                active.start(enroll = true)
                chat.vaultCapture = active::capture
                life.answer = { page(1..1, mapOf(1 to mapOf("text" to JsonPrimitive("Gate code: 4512"), "cut" to JsonPrimitive(false)))) }
                chat.seed(checkNotNull(api()).readChatPage(ChatTarget(chat = CHAT)))
                assertTrue(vault.rows().isEmpty())
                chat.open()
                active
            }
            val row = session.rows().single()
            val shown = session.open(row).message
            assertEquals(id(1), shown.id)
            assertTrue(shown.value == "4512")
            assertEquals(id(1), words("around").last())
            assertFalse(life.bodies.any { it.contains("4512") })
            chat.vaultCapture = { error("must not dispatch in hidden mode") }
            chat.showsHidden = true
            chat.refresh()
            chat.close()
            store.held = null
            assertTrue(runCatching { session.open(row) }.isFailure)
            session.stop(forget = true)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test fun vaultFollowsVisiblePagesOnly() = runBlocking {
        paged()
        chat.open(around = id(50))
        val captured = mutableListOf<String>()
        chat.vaultCapture = { { reply -> captured.addAll(reply.messages.map { it.id }) } }
        chat.readEarlier()
        assertEquals((5..34).map { id(it) }.toSet(), captured.toSet())
        captured.clear()
        chat.readLater()
        assertEquals((66..95).map { id(it) }.toSet(), captured.toSet())
        captured.clear()
        val requested = kotlinx.coroutines.CompletableDeferred<Unit>()
        val resume = java.util.concurrent.CountDownLatch(1)
        life.answer = {
            requested.complete(Unit)
            check(resume.await(5, java.util.concurrent.TimeUnit.SECONDS))
            page(96..100)
        }
        coroutineScope {
            launch { chat.readLater() }
            kotlinx.coroutines.withTimeout(5000) { requested.await() }
            chat.close()
            resume.countDown()
        }
        assertTrue(captured.isEmpty())
    }

    @Test fun olderPagesGoOverWhatIsHeldUpToTheStart() = runBlocking {
        newest = 70
        paged()
        chat.open()
        assertEquals(numbers(41..70), texts)
        assertFalse(chat.isStart)
        chat.readEarlier()
        chat.readEarlier()
        assertEquals(numbers(1..70), texts)
        assertTrue(chat.isStart)
        assertFalse(chat.hasEarlier)
        chat.readEarlier()
        assertEquals("the start: nothing more to ask", 3, asked.size)
    }

    @Test fun anOlderPageThatFailedWaitsForHisTryAgain() = runBlocking {
        paged()
        chat.open()
        life.mcp = { exchange, _ -> exchange.answer(502) }
        chat.readEarlier()
        assertTrue(chat.isEarlierMissing)
        assertNull("what he reads is not old for it", chat.problem)
        val failed = life.bodies.size
        chat.readEarlier()
        assertEquals(failed, life.bodies.size)
        life.mcp = null
        chat.readEarlier(isAsked = true)
        assertFalse(chat.isEarlierMissing)
        assertEquals(numbers(41..100), texts)
    }

    /** He scrolled back, and new ones come: the newest page is read whole, so an edit there shows, and nothing older goes. */
    @Test fun aChangeFoldsTheNewestPageIn() = runBlocking {
        paged()
        chat.open()
        chat.readEarlier()
        newest = 102
        assertTrue(chat.follow(listOf(fact("message"))))
        assertEquals(numbers(41..102), texts)
        life.answer = { page(73..102, mapOf(80 to mapOf("text" to JsonPrimitive("Edited")), 81 to mapOf("hidden" to JsonPrimitive(true)))) }
        chat.follow(listOf(fact("message")))
        assertEquals(numbers(41..79) + "Edited" + numbers(82..102), texts)
        chat.readEarlier()
        assertEquals("the oldest page's own cursor", "c/41", words("before").last())
    }

    /** More came than a page holds: what is held would leave a hole, so the newest page stands alone. */
    @Test fun aGapLeavesNoHole() = runBlocking {
        paged()
        chat.open()
        newest = 200
        chat.follow(null)
        assertEquals(numbers(171..200), texts)
        assertTrue(chat.hasEarlier)
    }

    @Test fun aroundAMessageTheLaterPagesBringTheRest() = runBlocking {
        paged()
        chat.open(around = id(50))
        assertEquals(numbers(35..65), texts)
        assertTrue(chat.hasLater)
        assertTrue(chat.follow(listOf(fact("message"))))
        assertEquals("not joined to the newest: nothing read", 1, asked.size)
        chat.readLater()
        chat.readLater()
        assertEquals(numbers(35..100), texts)
        assertFalse(chat.hasLater)
        newest = 101
        chat.follow(listOf(fact("message")))
        assertEquals(numbers(35..101), texts)
    }

    @Test fun aMessageNotFoundLeavesThePageAsItWas() = runBlocking {
        paged()
        chat.open()
        life.mcp = { exchange, _ -> exchange.answer(502) }
        assertFalse(chat.find(id(12)))
        life.mcp = null
        assertTrue(chat.refresh())
        assertEquals("the newest, not the one he no longer waits for", numbers(71..100), texts)
        assertNull(chat.problem)
        assertTrue(chat.find(id(75)))
        assertEquals("held: nothing read", null, words("around").last())
        assertTrue(chat.find(id(12)))
        assertEquals(numbers(1..27), texts)
    }

    /** A quote older than what Life has: it answers with nothing, or with the chat's calls alone. */
    @Test fun aMessageLifeDoesNotHaveLeavesWhatHeReads() = runBlocking {
        paged()
        val plain = life.answer
        chat.open()
        assertFalse(chat.find(id(500)))
        assertEquals(numbers(71..100), texts)
        assertFalse(chat.hasLater)
        assertNull(chat.problem)
        val call = mapOf("kind" to JsonPrimitive("call"))
        life.answer = { name -> if ("around" in asked.last()) page(1..2, mapOf(1 to call, 2 to call)) else plain(name) }
        assertFalse(chat.find(id(500)))
        assertEquals(numbers(71..100), texts)
        val opened = ChatPageModel(api, ChatTarget(chat = CHAT))
        opened.open(around = id(500))
        assertFalse(opened.isLookingFor)
        assertEquals("nothing held yet: the newest", numbers(71..100), opened.messages.map { it.text })
    }

    @Test fun theArrowGoesToTheNewestInOneRead() = runBlocking {
        paged()
        chat.open(around = id(10))
        assertTrue(chat.hasLater)
        life.mcp = { exchange, _ -> exchange.answer(502) }
        val before = texts
        chat.goToNewest()
        assertTrue("not read: the page stays", chat.hasLater && texts == before)
        life.mcp = null
        chat.goToNewest()
        assertFalse(chat.hasLater)
        assertEquals(numbers(71..100), texts)
    }

    @Test fun aNewerPageThatFailedWaitsForHisTryAgain() = runBlocking {
        paged()
        chat.open(around = id(50))
        life.mcp = { exchange, _ -> exchange.answer(502) }
        chat.readLater()
        assertTrue(chat.isLaterMissing)
        val failed = life.bodies.size
        chat.readLater()
        assertEquals(failed, life.bodies.size)
        life.mcp = null
        chat.readLater(isAsked = true)
        assertFalse(chat.isLaterMissing)
        assertEquals(numbers(35..95), texts)
    }

    @Test fun aChatClosedBehindAnotherTabIsLetGo() = runBlocking {
        val chats = Chats(api) { false }
        val page = chats.page(ChatTarget(chat = CHAT))
        paged()
        page.open()
        life.answer = { name ->
            if (name == "chat.changed") store.held = null
            """{"cursor":"k1","events":[]}"""
        }
        chats.follow { false }
        assertFalse(page.isOpen)
    }

    /** A failed read there would otherwise be owed for ever, and asked without a pause. */
    @Test fun aPageAwayFromTheNewestOwesNothing() = runBlocking {
        paged()
        chat.open(around = id(50))
        life.mcp = { exchange, _ -> exchange.answer(502) }
        chat.find(id(5))
        assertNotNull(chat.problem)
        assertTrue(chat.refresh())
        assertNull(chat.problem)
    }

    @Test fun onlyAChangeOfItsOwnIsRead() = runBlocking {
        paged()
        chat.open()
        assertTrue(chat.follow(emptyList()))
        assertTrue(chat.follow(listOf(fact("message", of = "chat:line|!other"), fact("typing"))))
        assertEquals(1, asked.size)
        chat.follow(listOf(ChatChanges.Fact(changes = listOf("reread"))))
        assertEquals(2, asked.size)
        chat.close()
        assertTrue(chat.follow(null))
        assertEquals("closed: not kept up", 2, asked.size)
    }

    @Test fun ticksFollowTheOtherSide() = runBlocking {
        life.answer = { page(1..6, (1..6).associateWith { mapOf("fromMe" to JsonPrimitive(true)) }, reach = mapOf("delivered" to 4, "theirs" to 2)) }
        chat.open()
        fun ticks() = chat.messages.map(chat::delivery)
        assertEquals(listOf("read", "read", "delivered", "delivered", "sent", "sent"), ticks())
        chat.follow(listOf(fact("receipt").copy(readThrough = ReadThrough(theirs = id(5)))))
        assertEquals("a receipt reads nothing", 1, asked.size)
        assertEquals(listOf("read", "read", "read", "read", "read", "sent"), ticks())
    }

    @Test fun newMessagesStartWhereHeHadReadToAsHeOpened() = runBlocking {
        life.answer = { page(1..6, reach = mapOf("mine" to 3)) }
        chat.open()
        assertEquals(setOf(id(4)), chat.firstUnread)
        life.answer = { page(1..7, reach = mapOf("mine" to 7)) }
        chat.follow(null)
        assertEquals("read since: the line stays while he is here", setOf(id(4)), chat.firstUnread)
        chat.close()
        chat.open()
        assertEquals(emptySet<String>(), chat.firstUnread)
    }

    @Test fun closedItKeepsItsNewestPage() = runBlocking {
        paged()
        chat.open()
        chat.readEarlier()
        chat.close()
        assertEquals(numbers(71..100), texts)
        chat.open(around = id(20))
        chat.close()
        assertEquals("a page in its middle is not its newest", emptyList<String>(), texts)
    }

    @Test fun anAnswerThatComesAfterHeLeftIsDropped() = runBlocking {
        life.mcp = { exchange, _ ->
            chat.close()
            exchange.answer(200, result(page(1..2)))
        }
        chat.open()
        assertNull(chat.chat)
        assertTrue(chat.messages.isEmpty())
    }

    @Test fun aPersonsChatsReadAsOne() = runBlocking {
        life.answer = { fixture("read_messaging_chat_page_person") }
        val person = ChatPageModel(api, ChatTarget(person = "person:ben"))
        person.open()
        assertEquals(listOf("telegram", "whatsapp"), person.chat?.networks)
        assertEquals("Telegram and WhatsApp", person.chat?.subline)
        assertEquals("one chat read to its end, the other to its photo", setOf("$OTHER/3"), person.firstUnread)
        assertEquals("person:ben", asked.single()["person"]!!.jsonPrimitive.content)
        assertNull(asked.single()["chat"])
    }

    @Test fun theChatsHeOpenedAreFollowedWithTheList() = runBlocking {
        val chats = Chats(api, enablePrefetch = false) { false }
        val page = chats.page(ChatTarget(chat = CHAT))
        assertTrue("the same one again", page === chats.page(ChatTarget(chat = CHAT)))
        paged()
        page.open()
        val opened = life.bodies.size
        var polls = 0
        life.answer = { name ->
            when (name) {
                "chat.changed" -> {
                    if (++polls == 2) store.held = null
                    """{"cursor":"k$polls","events":[]}"""
                }
                "read_chat_list" -> fixture("read_chat_list")
                else -> page(72..101)
            }
        }
        chats.follow()
        assertEquals("nothing known since: read again, before the list", listOf("Message 101"), page.messages.takeLast(1).map { it.text })
        assertEquals(opened + 4, life.bodies.size)
        repeat(9) { chats.page(ChatTarget(chat = "chat:line|!$it")) }
        assertTrue("open, it is never let go", page === chats.page(ChatTarget(chat = CHAT)))
        page.close()
        repeat(9) { chats.page(ChatTarget(chat = "chat:line|!$it")) }
        assertFalse(page === chats.page(ChatTarget(chat = CHAT)))
    }

    private fun fact(change: String, of: String = CHAT) = ChatChanges.Fact(changes = listOf(change), chat = of)
    private fun result(text: String) = """{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}"""
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name.json").readText()
    private fun id(number: Int) = "msg:line|line:!a/$number"

    /** Messages `range` of the chat, one a minute; `with` replaces fields of some, `reach` is how far each side got. */
    private fun page(range: IntRange, with: Map<Int, Map<String, JsonElement>> = emptyMap(), reach: Map<String, Int> = emptyMap()): String {
        val page = Json.parseToJsonElement(fixture("read_messaging_chat_page")).jsonObject
        val one = page["messages"]!!.jsonArray.first { it.jsonObject["kind"]!!.jsonPrimitive.content == "text" }.jsonObject
        val messages = range.reversed().map { number ->
            JsonObject(
                one + mapOf(
                    "id" to JsonPrimitive(id(number)), "chat" to JsonPrimitive(CHAT), "fromMe" to JsonPrimitive(false),
                    "at" to JsonPrimitive(Instant.parse("2026-12-09T08:00:00.000Z").plusSeconds(60L * number).toString()), "text" to JsonPrimitive("Message $number"),
                ) + with[number].orEmpty(),
            )
        }
        return JsonObject(
            page + mapOf(
                "chat" to JsonObject(page["chat"]!!.jsonObject + ("ref" to JsonPrimitive(CHAT))), "messages" to JsonArray(messages),
                "earlier" to if (range.first > 1) JsonPrimitive("c/${range.first}") else JsonNull,
                "later" to if (range.last < newest && asked.last().keys.any { it == "around" || it == "after" }) JsonPrimitive("c/${range.last}") else JsonNull,
                "isStart" to JsonPrimitive(range.first <= 1), "readThrough" to JsonObject(reach.mapValues { JsonPrimitive(id(it.value)) }),
            ),
        ).toString()
    }

    private companion object {
        const val CHAT = "chat:line|!a"
        const val OTHER = "msg:whatsapp|whatsapp:33600000001@s.whatsapp.net"
    }
}
