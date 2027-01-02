package com.ericedouard.life.messaging

import com.ericedouard.life.connector.ReadCache
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Covers A193: offline chat list metadata cache (no message words, first page only, stale until live read, cleared on pairing change). */
class ChatOfflineListTest {
    private val tempDir: File = Files.createTempDirectory("chat-offline-list").toFile()

    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name.json").readText()

    @After fun cleanup() {
        tempDir.deleteRecursively()
    }

    @Test fun cachesFirstPageOnlyAndStripsMessageWordsAndDrafts() = runBlocking {
        FakeLife().use { life ->
            val store = FakeLife.Memory(life.pair())
            val pairingId = store.held!!.pairingId
            val api = LifeAPI(MCPClient(store), pairingId)
            val cache = ReadCache(tempDir) { store.held?.pairingId }

            life.answer = { fixture("read_chat_list_draft_send") }
            val model = ChatListModel({ api }, isArchived = false, cache = cache) { ChatListShape() }
            assertTrue(model.refresh())
            assertFalse(model.isStaleFromCache)

            val raw = cache.read(pairingId, ChatListModel.CACHE_NAME)
            assertNotNull("first page of default list must be cached", raw)
            assertFalse("last message preview words must never touch disk: $raw", raw!!.contains("Dinner at 8 tonight?"))
            assertFalse("draft preview words must never touch disk: $raw", raw.contains("Perfect, see you there"))
            assertFalse("draft object must never touch disk: $raw", raw.contains("\"draft\":{"))
            assertTrue("chat metadata must still be cached", raw.contains("\"Ben\""))

            // Filtered list and archived list must NOT overwrite the cache.
            val archivedModel = ChatListModel({ api }, isArchived = true, cache = cache) { ChatListShape() }
            val before = raw
            assertTrue(archivedModel.refresh())
            assertEquals(before, cache.read(pairingId, ChatListModel.CACHE_NAME))

            val filteredModel = ChatListModel({ api }, isArchived = false, cache = cache) { ChatListShape(sources = listOf("whatsapp")) }
            assertTrue(filteredModel.refresh())
            assertEquals(before, cache.read(pairingId, ChatListModel.CACHE_NAME))
        }
    }

    @Test fun hydratesAsStaleUntilLiveReadLandsAndIgnoresCorruptCache() = runBlocking {
        FakeLife().use { life ->
            val store = FakeLife.Memory(life.pair())
            val pairingId = store.held!!.pairingId
            val api = LifeAPI(MCPClient(store), pairingId)
            val cache = ReadCache(tempDir) { store.held?.pairingId }

            // Corrupt cache is ignored cleanly.
            cache.write(pairingId, ChatListModel.CACHE_NAME, "{not valid json")
            val fromCorrupt = ChatListModel({ api }, isArchived = false, cache = cache) { ChatListShape() }
            assertNull(fromCorrupt.newest)
            assertFalse(fromCorrupt.isStaleFromCache)

            // Seed valid cache via live read, then open a fresh model simulating relaunch.
            life.answer = { fixture("read_chat_list_draft_send") }
            assertTrue(fromCorrupt.refresh())

            val relaunched = ChatListModel({ api }, isArchived = false, cache = cache) { ChatListShape() }
            assertNotNull("cached list must be shown immediately on launch", relaunched.newest)
            assertTrue("hydrated cache must be marked stale until live read lands", relaunched.isStaleFromCache)
            assertNotNull(relaunched.staleBecause)
            assertEquals("hydrated row must carry no draft words", null, relaunched.rows.single().draft)
            assertEquals("hydrated row must carry no preview words", "", relaunched.rows.single().last.preview)

            // Live read clears stale flag and restores live preview words.
            assertTrue(relaunched.refresh())
            assertFalse(relaunched.isStaleFromCache)
            assertNull(relaunched.staleBecause)
            assertNotNull(relaunched.rows.single().draft)
        }
    }

    @Test fun pairingChangeOrUnpairClearsCachedChatList() = runBlocking {
        FakeLife().use { life ->
            val store = FakeLife.Memory(life.pair())
            val oldPairing = store.held!!.pairingId
            var activePairing: String? = oldPairing
            val api = LifeAPI(MCPClient(store), oldPairing)
            val cache = ReadCache(tempDir) { activePairing }

            life.answer = { fixture("read_chat_list") }
            val model = ChatListModel({ api }, isArchived = false, cache = cache) { ChatListShape() }
            assertTrue(model.refresh())
            assertNotNull(cache.read(oldPairing, ChatListModel.CACHE_NAME))

            // Pairing changes: old pairing's file is removed and never read back.
            activePairing = "pair-new"
            model.forget()
            assertNull(cache.read(oldPairing, ChatListModel.CACHE_NAME))
            assertFalse(File(File(tempDir, oldPairing), ChatListModel.CACHE_NAME).exists())

            // Unpair clears everything.
            activePairing = null
            cache.dropOthers()
            assertTrue(tempDir.listFiles().orEmpty().isEmpty())
        }
    }
}
