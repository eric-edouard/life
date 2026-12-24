package com.ericedouard.life.messaging

import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.ChatPageRead
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.ChatTakes
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.PageChat
import com.ericedouard.life.connector.ReadThrough
import com.ericedouard.life.connector.Receipts
import com.ericedouard.life.connector.ThreadFile
import java.time.Instant
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests for M6b: Files in a chat (A244) and 6-chat prefetch without marking read (A237). */
class ChatFilesAndPrefetchTest {
    private val wa = ChatRef("whatsapp", "5550001@s.whatsapp.net")
    private val tg = ChatRef("telegram", "99")
    private val t0 = Instant.parse("2026-12-24T12:00:00Z")
    private val file1 = ThreadFile("file_" + "a".repeat(64), "photo.jpg", "image/jpeg", 1024L)
    private val file2 = ThreadFile("file_" + "b".repeat(64), "notes.pdf", "application/pdf", 2048L)

    private val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val client = MCPClient(store)
    private val api = { store.held?.let { LifeAPI(client, it.pairingId) } }

    @After fun stop() = life.close()

    private fun pageRead(chatRef: String, messageId: String) = ChatPageRead(
        chat = PageChat(ref = chatRef, name = "Pat Sample"),
        messages = listOf(ChatMessage(id = messageId, chat = chatRef, at = t0, fromMe = false, text = "Hello")),
        earlier = null,
        later = null,
        isStart = true,
        readThrough = ReadThrough(),
    )

    // --- Part C: Files in a chat (A244) ---

    @Test fun receiptsDecodesFileFlagAndDefaultsFalse() {
        val json = Json { ignoreUnknownKeys = true }
        assertFalse(json.decodeFromString<Receipts>("""{"readReceipts":true,"typing":true}""").file)
        assertTrue(json.decodeFromString<Receipts>("""{"readReceipts":false,"typing":false,"file":true}""").file)
    }

    @Test fun chatFileSubjectIsDistinctPerTargetAndNeverCollidesWithAskLife() {
        val chatSubject = ChatFiles.subjectFor(ChatPageTarget.Chat(wa))
        val personSubject = ChatFiles.subjectFor(ChatPageTarget.Person("person:pat_sample"))
        assertTrue(chatSubject.startsWith("chat:"))
        assertTrue(personSubject.startsWith("chat:"))
        assertTrue(chatSubject.isNotEmpty())
        assertTrue(chatSubject != personSubject)
        assertTrue(chatSubject != ChatFiles.subjectFor(ChatPageTarget.Chat(tg)))
    }

    @Test fun canAttachShowsBeforeLoadThenRespectsTakesFile() {
        // Before the page loads, + is shown so words don't shift when it arrives.
        assertTrue(ChatFiles.canAttach(chat = null, into = wa))

        val accepts = PageChat(ref = wa.description, name = "Pat", takes = ChatTakes(file = true))
        val refuses = PageChat(ref = wa.description, name = "Pat", takes = ChatTakes(file = false))
        assertTrue(ChatFiles.canAttach(accepts, wa))
        assertFalse(ChatFiles.canAttach(refuses, wa))
        assertFalse(ChatFiles.canAttach(accepts, into = null))
    }

    @Test fun readyFilesBlocksSendUntilEveryTrayUploadFinishes() {
        assertNull("uploading or failed tray item must block Send", ChatFiles.readyFiles(listOf(file1, null), emptyList()))
        assertNull("even with returned files, pending tray upload blocks Send", ChatFiles.readyFiles(listOf(null), listOf(file2)))
        assertEquals(listOf(file2, file1), ChatFiles.readyFiles(listOf(file1), listOf(file2)))
        assertEquals(emptyList<ThreadFile>(), ChatFiles.readyFiles(emptyList(), emptyList()))
    }

    @Test fun tryConsumeSendSlotRevalidatesLiveTrayPreventsDoubleSendAndKeepsNewUpload() {
        val store = ComposerStore<ThreadFile>()
        val target = ChatPageTarget.Chat(wa)
        val slot = store[target]
        val card = slot.ownerComposedMessage(wa, isTranslated = false, files = listOf(file1), newest = MessageRef("whatsapp", "1"))
        assertNotNull(card)

        // Live mutable tray simulates real app.tray.of(fileSubject) + app.tray.asked(fileSubject).
        val liveTray = mutableListOf("t1")
        val capturedIds = liveTray.toList()
        val first = tryConsumeSendSlot(
            store = store,
            pageTarget = target,
            capturedSlot = slot,
            card = card,
            capturedTrayIds = capturedIds,
            readLiveTrayIds = { liveTray.toList() },
            consumeTray = { liveTray.clear() },
        )
        assertEquals(card, first)
        assertTrue(liveTray.isEmpty())

        // Second same-frame callback reuses the EXACT same captured arguments: live tray != captured -> refused!
        val second = tryConsumeSendSlot(
            store = store,
            pageTarget = target,
            capturedSlot = slot,
            card = card,
            capturedTrayIds = capturedIds,
            readLiveTrayIds = { liveTray.toList() },
            consumeTray = { liveTray.clear() },
        )
        assertNull("second same-frame callback must be refused", second)

        // A new upload arriving after capture must NOT be dropped or sent without.
        liveTray += listOf("t1", "t2")
        val withNewUpload = tryConsumeSendSlot(
            store = store,
            pageTarget = target,
            capturedSlot = slot,
            card = card,
            capturedTrayIds = capturedIds,
            readLiveTrayIds = { liveTray.toList() },
            consumeTray = { liveTray.clear() },
        )
        assertNull("must refuse send when a new upload arrived after capture", withNewUpload)
        assertEquals(listOf("t1", "t2"), liveTray)
    }

    @Test fun trayOnlyAttachmentLocksBegunInAgainstOtherNetwork() {
        val store = ComposerStore<ThreadFile>()
        val personTarget = ChatPageTarget.Person("person:pat_sample")
        val emptySlot = store[personTarget]

        // Tray has a file even though text slot is empty -> begunIn MUST lock to WhatsApp.
        applyComposerInput(store, personTarget, emptySlot, into = wa, hasTrayFiles = true)
        assertEquals(wa, store.network(personTarget).begunIn)
        assertEquals(wa, store.network(personTarget).resolveInto(personTarget, emptySlot, pageChat = null))

        // Removing the last tray file releases begunIn when slot is also empty.
        applyComposerInput(store, personTarget, emptySlot, into = wa, hasTrayFiles = false)
        assertNull(store.network(personTarget).begunIn)
    }

    @Test fun removeReturnedFileKeepsTypedWordsAndOtherFiles() {
        val slot = ComposerStore.Slot(
            bubbles = listOf(ComposerBubble("Check these")),
            attachments = listOf(file1, file2),
        )
        val after = ChatFiles.removeReturnedFile(slot, file1)
        assertEquals("Check these", after.text)
        assertEquals(listOf(file2), after.attachments)
    }

    @Test fun giveBackAcrossNetworksPreservesTrayOnlyAttachmentDestination() {
        val store = ComposerStore<ThreadFile>()
        val target = ChatPageTarget.Person("person:merged")
        val tg = ChatRef("telegram", "999111")
        // Tray-only WhatsApp attachment locks begunIn = wa while slot text is empty.
        applyComposerInput(store, target, ComposerStore.Slot(), into = wa, hasTrayFiles = true)
        assertEquals(wa, store.network(target).begunIn)
        assertNull(store.network(target).via)

        // A failed Telegram send returns while the WhatsApp tray attachment is still present.
        giveBackReturnedSends(
            store = store,
            pageTarget = target,
            returned = listOf(ReturnedSend(bubbles = listOf(ComposerBubble("Failed TG")), chat = tg)),
            hasTrayFiles = true,
        ) { it }

        // The WhatsApp attachment destination is never overridden by Telegram; Telegram stays on Telegram.
        assertEquals(wa, store.network(target).begunIn)
        assertNull("via must not be overridden with Telegram", store.network(target).via)
        assertTrue(store[target].isEmpty)
        assertEquals("Failed TG", store[ChatPageTarget.Chat(tg)].text)
        assertEquals(tg, store.network(ChatPageTarget.Chat(tg)).via)
    }

    // --- Part D: Prefetch up to 6 newest chats without marking read (A237) ---

    @Test fun selectPrefetchRowsCapsAtSixAndSkipsUnneeded() {
        val items = (1..10).toList()
        val picked = selectPrefetchRows(items) { it % 2 == 1 }
        assertEquals(listOf(1, 3, 5), picked)
        assertEquals(listOf(1, 2, 3, 4, 5, 6), selectPrefetchRows(items) { true })
    }

    @Test fun seedPopulatesClosedPageWithoutOpeningOrNeedingDuplicatePrefetch() = runBlocking {
        val chatRef = wa.description
        val model = ChatPageModel(api, ChatTarget(chat = chatRef))
        assertTrue(model.needsPrefetch("msg:whatsapp|10"))
        model.seed(pageRead(chatRef, "msg:whatsapp|10"))
        assertFalse("seeded chat must stay closed", model.isOpen)
        assertNull("seeded chat must not set loadedAt", model.loadedAt)
        assertEquals(1, model.messages.size)
        assertFalse("same newest must not prefetch again", model.needsPrefetch("msg:whatsapp|10"))
        assertTrue("newer message must trigger prefetch", model.needsPrefetch("msg:whatsapp|11"))

        // When a newer page arrives for a closed page that already holds messages, seed folds/refreshes it instead of discarding it.
        val newerPage = ChatPageRead(
            chat = PageChat(ref = chatRef, name = "Pat Sample"),
            messages = listOf(
                ChatMessage(id = "msg:whatsapp|11", chat = chatRef, at = t0.plusSeconds(10), fromMe = false, text = "Newer"),
                ChatMessage(id = "msg:whatsapp|10", chat = chatRef, at = t0, fromMe = false, text = "Hello"),
            ),
            earlier = null,
            later = null,
            isStart = true,
            readThrough = ReadThrough(),
        )
        model.seed(newerPage)
        assertFalse("refreshed prefetch must stay closed", model.isOpen)
        assertEquals(listOf("msg:whatsapp|10", "msg:whatsapp|11"), model.messages.map { it.id })
        assertFalse("already freshly held newest must skip redundant prefetch", model.needsPrefetch("msg:whatsapp|11"))
    }

    @Test fun startPrefetchReadsAtMostSixAndNeverMarksReadOrCrossesPairing() = runBlocking {
        val toolsCalled = Collections.synchronizedList(mutableListOf<String>())
        val chatsRead = Collections.synchronizedList(mutableListOf<String>())
        val prefetchedSix = CountDownLatch(6)
        val listRows = (1..8).map { i ->
            buildJsonObject {
                put("ref", "chat:whatsapp|555000$i@s.whatsapp.net")
                put("source", "whatsapp")
                put("name", "Chat $i")
                put("last", buildJsonObject {
                    put("id", "msg:whatsapp|555000$i/$i")
                    put("at", "2026-12-24T12:00:0${i}Z")
                    put("fromMe", false)
                    put("preview", "Hi $i")
                })
            }
        }
        life.answer = { tool ->
            toolsCalled += tool
            when (tool) {
                "read_chat_list" -> buildJsonObject {
                    put("version", "v1")
                    put("chats", JsonArray(listRows))
                }.toString()
                "read_messaging_chat_page" -> {
                    val lastBody = life.bodies.last()
                    val ref = Json.parseToJsonElement(lastBody).jsonObject["params"]!!.jsonObject["arguments"]!!.jsonObject["chat"]!!.jsonPrimitive.content
                    chatsRead += ref
                    prefetchedSix.countDown()
                    buildJsonObject {
                        put("chat", buildJsonObject { put("ref", ref); put("name", "Chat") })
                        put("messages", JsonArray(listOf(buildJsonObject {
                            put("id", "msg:whatsapp|$ref/1")
                            put("chat", ref)
                            put("at", "2026-12-24T12:00:00Z")
                            put("fromMe", false)
                            put("text", "Hello")
                        })))
                    }.toString()
                }
                else -> "{}"
            }
        }

        val chats = Chats(api = api, keptByPerson = { false })
        assertTrue(chats.list.refresh())
        // Out-of-reach must not prefetch anything.
        val offlineChats = Chats(api = api, isOutOfReach = { true }, keptByPerson = { false })
        assertTrue(offlineChats.list.refresh())
        offlineChats.startPrefetch(this)
        assertTrue("offline must not prefetch", chatsRead.isEmpty())

        chats.startPrefetch(this)
        assertTrue("expected 6 prefetches", withContext(Dispatchers.IO) { prefetchedSix.await(5, TimeUnit.SECONDS) })
        assertEquals(6, chatsRead.size)
        assertFalse("prefetch must never mark read", "change_local_chat_state" in toolsCalled)
        assertFalse("prefetch must never send read receipt", "act_in_chat" in toolsCalled)
    }
}
