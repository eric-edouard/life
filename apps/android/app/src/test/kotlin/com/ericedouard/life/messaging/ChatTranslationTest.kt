package com.ericedouard.life.messaging

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.files.ThreadFile
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests for Order M7: Translation and better wording (A233, A248, A249). */
class ChatTranslationTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val client = MCPClient(store)
    private val api = { store.held?.let { LifeAPI(client, it.pairingId) } }

    @After fun stop() = life.close()

    @Test fun decodesAdaptMessageToChatLanguageFixture() = runBlocking {
        val fixture = File("../../../fixtures/wire/life/adapt_message_to_chat_language.json").readText()
        life.answer = { tool ->
            assertEquals("adapt_message_to_chat_language", tool)
            fixture
        }
        val answer = api()!!.adaptMessageToChatLanguage("chat:whatsapp|5550001@s.whatsapp.net", "th", "I sent it")
        assertEquals("I have sent it to you", answer.back)
        assertEquals("Thai makes you sound a little more polite here.", answer.differs)
        assertTrue(answer.text.isNotEmpty())
    }

    @Test fun decodesOwnerLanguagesChatLanguagesAndMessageTranslation() = runBlocking {
        life.answer = {
            """{"version":"v1","chats":[],"owner":{"sendsFromHere":true,"languages":["en","fr"],"translateInto":"en"}}"""
        }
        val list: ChatList = api()!!.readChatList(isArchived = false, isByPerson = false, sources = null)
        assertEquals(listOf("en", "fr"), list.ownerLanguages)
        assertEquals("en", list.translateInto)

        val chat = json.decodeFromString<PageChat>("""{"ref":"chat:whatsapp|5550001","name":"Pat","languages":["th","en"]}""")
        assertEquals("th", ChatLanguage.of(chat))

        val msg = json.decodeFromString<ChatMessage>(
            """{"id":"m1","chat":"chat:whatsapp|5550001","at":"2026-12-24T12:00:00Z","text":"Sawadee","translation":{"into":"en","text":"Hello","pending":false}}""",
        )
        assertEquals("en", msg.translation?.into)
        assertEquals("Hello", msg.translation?.text)
        assertEquals(false, msg.translation?.pending)
    }

    @Test fun chatLanguageComparesBaseCodesAndSkipsLetterlessText() {
        assertTrue(ChatLanguage.isSame("fr-FR", "fr"))
        assertTrue(ChatLanguage.isTranslated("th", listOf("en", "fr")))
        assertFalse(ChatLanguage.isTranslated("fr-FR", listOf("en", "fr")))
        assertFalse(ChatLanguage.isTranslated("th", null))
        assertFalse(ChatLanguage.isTranslated(null, listOf("en")))
        assertTrue(ChatLanguage.hasNoLetters("👍 555"))
        assertFalse(ChatLanguage.hasNoLetters("Hello"))
    }

    @Test fun messageTranslationVisibilityTogglesCorrectly() {
        assertTrue(MessageTranslationVisibility.AUTOMATIC.isShown(automatically = true))
        assertFalse(MessageTranslationVisibility.AUTOMATIC.isShown(automatically = false))
        assertEquals(MessageTranslationVisibility.ORIGINAL, MessageTranslationVisibility.AUTOMATIC.toggled(automatically = true))
        assertEquals(MessageTranslationVisibility.TRANSLATED, MessageTranslationVisibility.AUTOMATIC.toggled(automatically = false))
        assertFalse(MessageTranslationVisibility.ORIGINAL.isShown(automatically = true))
        assertTrue(MessageTranslationVisibility.TRANSLATED.isShown(automatically = false))
    }

    @Test fun bubbleIndicesSkipsBlankLetterlessAndAlreadyTranslated() {
        val bubbles = listOf(
            ComposerBubble("Hello"),
            ComposerBubble("👍"),
            ComposerBubble(""),
            ComposerBubble("Done", translated = "เสร็จ", translatedFrom = "Done"),
            ComposerBubble("Same", translated = "Same", translatedFrom = "Same"),
        )
        assertEquals(listOf(0, 3), bubbleIndicesToTranslate(bubbles, "th", isTranslatedChat = true, sendsAsTyped = false))
        assertEquals(emptyList<Int>(), bubbleIndicesToTranslate(bubbles, "th", isTranslatedChat = true, sendsAsTyped = true))
        assertEquals(emptyList<Int>(), bubbleIndicesToTranslate(bubbles, "th", isTranslatedChat = false, sendsAsTyped = false))
    }

    @Test fun translationReviewStandsOnlyWhenReadyAndMatchingLiveBubbles() {
        val unready = ComposerBubble("Hi")
        val ready = ComposerBubble("Hi", translated = "สวัสดี", translatedFrom = "Hi", backTranslation = "Hi")
        val rNotReady = TranslationReview("English", "Thai", "whatsapp", listOf(0), listOf(unready), count = 1)
        assertFalse(rNotReady.isReady)
        assertFalse(rNotReady.stands(listOf(unready)))

        val rReady = TranslationReview("English", "Thai", "whatsapp", listOf(0), listOf(ready), count = 1)
        assertTrue(rReady.isReady)
        assertTrue(rReady.stands(listOf(ready)))
        assertFalse("changed bubble must fail stands()", rReady.stands(listOf(ready.copy(words = "Bye"))))
        assertFalse("added bubble must fail stands()", rReady.stands(listOf(ready, ComposerBubble("Extra"))))
        assertFalse(rReady.differs)
        assertTrue(rReady.copy(bubbles = listOf(ready.copy(differs = "More polite"))).differs)
    }

    @Test fun translateComposerBubblesDropsResultWhenWordsChangedSince() = runBlocking {
        var live = listOf(ComposerBubble("Hello"))
        val gate = CompletableDeferred<TranslatedText>()
        val job = async {
            translateComposerBubbles(
                readBubbles = { live },
                writeBubble = { idx, b -> live = live.toMutableList().apply { set(idx, b) } },
                readPairingId = { "pair-1" },
                translate = { gate.await() },
            )
        }
        yield()
        // Owner edits the text while the computer is translating.
        live = listOf(ComposerBubble("Goodbye"))
        gate.complete(TranslatedText("สวัสดี", "Hello"))
        assertNull(job.await())
        assertEquals("Goodbye", live[0].words)
        assertNull("stale translation must be dropped", live[0].translated)
    }

    @Test fun translateComposerBubblesDropsResultWhenPairingChanged() = runBlocking {
        var pairing: String? = "pair-1"
        var live = listOf(ComposerBubble("Hello"))
        val gate = CompletableDeferred<TranslatedText>()
        val job = async {
            translateComposerBubbles(
                readBubbles = { live },
                writeBubble = { idx, b -> live = live.toMutableList().apply { set(idx, b) } },
                readPairingId = { pairing },
                translate = { gate.await() },
            )
        }
        yield()
        pairing = "pair-2"
        gate.complete(TranslatedText("สวัสดี", "Hello"))
        assertNull(job.await())
        assertNull("cross-pairing translation must be dropped", live[0].translated)
    }

    @Test fun applyBetterWordingDropsStaleOrCrossPairingResult() {
        val result = TranslatedText("Could we move to 6pm?", "Can we move to 6pm?")
        var written: ComposerBubble? = null
        assertFalse(applyBetterWording("move to 6", "p1", "p2", "move to 6", result) { written = it })
        assertNull(written)
        assertFalse(applyBetterWording("move to 6", "p1", "p1", "move to 7", result) { written = it })
        assertNull(written)
        assertTrue(applyBetterWording("move to 6", "p1", "p1", "move to 6", result) { written = it })
        assertEquals("Could we move to 6pm?", written?.words)
    }

    @Test fun staleOrdinarySendNeverDiscardsNewerComposerWords() {
        val store = ComposerStore<ThreadFile>()
        val wa = ChatRef("whatsapp", "5550001@s.whatsapp.net")
        val target = ChatPageTarget.Chat(wa)
        val capturedSlot = ComposerStore.Slot<ThreadFile>(
            bubbles = listOf(ComposerBubble("Old words")),
            seenUpTo = MessageRef("whatsapp", "1"),
        )
        val capturedCard = capturedSlot.ownerComposedMessage(wa, isTranslated = false, files = emptyList(), newest = MessageRef("whatsapp", "1"))
        // User types newer words before a stale Send callback fires.
        store[target] = capturedSlot.withText("Newer words")

        assertNull(tryConsumeSendSlot(store, target, capturedSlot, capturedCard))
        assertEquals("Newer words", store[target].text)
    }

    @Test fun confirmReviewedTranslatedSendRechecksReachAndSeenUpTo() {
        val wa = ChatRef("whatsapp", "5550001@s.whatsapp.net")
        val target = ChatPageTarget.Chat(wa)
        val readyBubble = ComposerBubble("Hello", translated = "สวัสดี", translatedFrom = "Hello", backTranslation = "Hello")
        val review = TranslationReview("English", "Thai", "whatsapp", listOf(0), listOf(readyBubble), count = 1)
        val waOk = listOf(ListedNetwork("whatsapp", "WhatsApp", state = "ready"))
        val waDown = listOf(ListedNetwork("whatsapp", "WhatsApp", state = "disconnected"))

        val store = ComposerStore<ThreadFile>()
        store[target] = ComposerStore.Slot(bubbles = listOf(readyBubble), seenUpTo = null)

        // Missing seenUpTo MUST block translated send and preserve slot.
        assertNull(
            consumeReviewedTranslatedSend(
                store = store,
                pageTarget = target,
                review = review,
                sendsAsTyped = false,
                targetChat = wa,
                isLifeOutOfReach = false,
                sendsFromHere = true,
                networks = waOk,
                newest = null,
            ),
        )
        assertEquals("Hello", store[target].text)

        // Out of reach / disconnected network MUST block translated send and preserve slot.
        assertNull(
            consumeReviewedTranslatedSend(
                store = store,
                pageTarget = target,
                review = review,
                sendsAsTyped = false,
                targetChat = wa,
                isLifeOutOfReach = true,
                sendsFromHere = true,
                networks = waOk,
                newest = MessageRef("whatsapp", "1"),
            ),
        )
        assertNull(
            consumeReviewedTranslatedSend(
                store = store,
                pageTarget = target,
                review = review,
                sendsAsTyped = false,
                targetChat = wa,
                isLifeOutOfReach = false,
                sendsFromHere = true,
                networks = waDown,
                newest = MessageRef("whatsapp", "1"),
            ),
        )
        assertEquals("Hello", store[target].text)

        // Valid reach + seenUpTo consumes slot and sends exact reviewed translation.
        val sent = consumeReviewedTranslatedSend(
            store = store,
            pageTarget = target,
            review = review,
            sendsAsTyped = false,
            targetChat = wa,
            isLifeOutOfReach = false,
            sendsFromHere = true,
            networks = waOk,
            newest = MessageRef("whatsapp", "1"),
        )
        assertNotNull(sent)
        assertEquals("สวัสดี", sent?.draft?.text)
        assertEquals("Hello", sent?.draft?.translation)
        assertTrue(store[target].isEmpty)
    }

    @Test fun consumeReviewedTranslatedSendPreservesFilesAndConsumesTray() {
        val store = ComposerStore<ThreadFile>()
        val wa = ChatRef("whatsapp", "1")
        val target = ChatPageTarget.Chat(wa)
        val file = ThreadFile(id = "file_${"a".repeat(64)}", name = "photo.jpg", type = "image/jpeg", size = 42L)
        store[target] = ComposerStore.Slot(
            bubbles = listOf(
                ComposerBubble(words = "Hello", translated = "สวัสดี", translatedFrom = "Hello"),
            ),
            seenUpTo = MessageRef("whatsapp", "1"),
        )
        val review = TranslationReview(
            his = "English",
            theirs = "Thai",
            channel = "whatsapp",
            indices = listOf(0),
            bubbles = store[target].bubbles,
            count = 1,
        )
        var trayIds = listOf("tray-1")
        var trayConsumed = 0

        // Tray changed after capture -> refused without sending or consuming.
        assertNull(
            consumeReviewedTranslatedSend(
                store = store,
                pageTarget = target,
                review = review,
                sendsAsTyped = false,
                targetChat = wa,
                isLifeOutOfReach = false,
                sendsFromHere = true,
                networks = listOf(ListedNetwork("whatsapp", "WhatsApp", state = "ready")),
                newest = MessageRef("whatsapp", "1"),
                files = listOf(file),
                capturedTrayIds = listOf("tray-stale"),
                readLiveTrayIds = { trayIds },
                consumeTray = { trayConsumed++; trayIds = emptyList() },
            ),
        )
        assertEquals(0, trayConsumed)
        assertFalse(store[target].isEmpty)

        // Matching tray -> includes attached files and consumes tray once.
        val sent = consumeReviewedTranslatedSend(
            store = store,
            pageTarget = target,
            review = review,
            sendsAsTyped = false,
            targetChat = wa,
            isLifeOutOfReach = false,
            sendsFromHere = true,
            networks = listOf(ListedNetwork("whatsapp", "WhatsApp", state = "ready")),
            newest = MessageRef("whatsapp", "1"),
            files = listOf(file),
            capturedTrayIds = listOf("tray-1"),
            readLiveTrayIds = { trayIds },
            consumeTray = { trayConsumed++; trayIds = emptyList() },
        )
        assertNotNull(sent)
        assertEquals(listOf(OwnerComposedMessage.File(file.id, file.name, file.type)), sent?.draft?.files)
        assertEquals(1, trayConsumed)
        assertTrue(trayIds.isEmpty())
        assertTrue(store[target].isEmpty)
    }
}
