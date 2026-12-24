package com.ericedouard.life.messaging

import androidx.compose.ui.graphics.ImageBitmap
import com.ericedouard.life.connector.CHAT_FILE_TOKEN
import com.ericedouard.life.connector.ChatFileForm
import com.ericedouard.life.connector.ChatMessage
import com.ericedouard.life.connector.ChatOpen
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.LifeTokens
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.readChatFile
import com.ericedouard.life.connector.readChatFileBytes
import com.ericedouard.life.connector.readChatPage
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.lang.reflect.Proxy
import java.net.InetSocketAddress
import java.time.Instant
import java.util.Collections
import kotlin.io.path.createTempDirectory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** Chat media wire decoding, token validation, pairing isolation, temp-file lifecycle, and captioning rules (M1). */
class ChatMediaTest {
    private fun bitmapStub(id: Int): ImageBitmap = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(ImageBitmap::class.java)) { proxy, method, given ->
        when (method.name) {
            "equals" -> proxy === given?.getOrNull(0)
            "hashCode" -> id
            else -> null
        }
    } as ImageBitmap

    private fun apiFor(pairingId: String): LifeAPI =
        LifeAPI(MCPClient(FakeLife.Memory(null)), pairingId)

    @Test fun decodesChatFilesStickersUnavailableAndOpenLinkFromKindsFixture() {
        val page = FakeLife().use { life ->
            life.answer = { File("../../../fixtures/wire/life/read_messaging_chat_page_kinds.json").readText() }
            val store = FakeLife.Memory(life.pair())
            runBlocking { LifeAPI(MCPClient(store), store.held!!.pairingId).readChatPage(ChatTarget(chat = "chat:whatsapp|a")) }
        }
        assertEquals(ChatOpen("Open in WhatsApp", "whatsapp://send?phone=33600000001"), page.chat.open)
        assertEquals(page.chat.open, page.chat.openFor("chat:whatsapp|33600000001@s.whatsapp.net"))

        fun msg(num: Int) = page.messages.single { it.id.endsWith("/$num") }
        val missingPhoto = msg(23).files.single()
        assertEquals("photo", missingPhoto.kind)
        assertEquals("image/jpeg", missingPhoto.mime)
        assertEquals("cf_token", missingPhoto.token)
        assertFalse(missingPhoto.present)

        val voiceFile = msg(20).files.single()
        assertEquals(9000L, voiceFile.size)
        assertTrue(voiceFile.present)

        assertEquals("image", msg(10).sticker!!.format)
        assertFalse(msg(10).sticker!!.animated)
        assertEquals("video", msg(11).sticker!!.format)
        assertTrue(msg(11).sticker!!.animated)
        assertEquals("lottie", msg(12).sticker!!.format)
        assertEquals("unknown", msg(13).sticker!!.format)
        assertEquals("cf_token", msg(10).sticker!!.token)

        val unavailable = msg(21).unavailable!!
        assertEquals("photo", unavailable.kind)
        assertEquals("view-once", unavailable.reason)
        assertEquals("View-once photo", unavailable.line)
    }

    @Test fun unknownFileKindAndStickerFormatNeverDropMessages() {
        val json = """
            {"chat":{"name":"Ben","ref":"chat:whatsapp|a","merged":[
              {"ref":"chat:whatsapp|a","last":{"id":"m1","at":"2026-12-09T10:00:00Z"},"open":{"label":"WhatsApp","url":"whatsapp://send?phone=1"}}
            ]},"messages":[{
              "id":"m1","chat":"chat:whatsapp|a","at":"2026-12-09T10:00:00Z","kind":"unknown",
              "files":[{"kind":"hologram","mime":"application/x-holo","token":"cf_holo","width":800,"height":600,"present":true}],
              "sticker":{"format":"newfmt","animated":true,"alt":"✨","token":"cf_stk"}
            }]}
        """.trimIndent()
        val page = FakeLife().use { life ->
            life.answer = { json }
            val store = FakeLife.Memory(life.pair())
            runBlocking { LifeAPI(MCPClient(store), store.held!!.pairingId).readChatPage(ChatTarget(chat = "chat:whatsapp|a")) }
        }
        assertEquals(1, page.messages.size)
        assertEquals("hologram", page.messages.single().files.single().kind)
        assertEquals("newfmt", page.messages.single().sticker!!.format)
        assertEquals(ChatOpen("WhatsApp", "whatsapp://send?phone=1"), page.chat.openFor("chat:whatsapp|a"))
    }

    @Test fun validatesChatFileTokenAndRejectsTraversal() {
        assertTrue(CHAT_FILE_TOKEN.matches("cf_token"))
        assertTrue(CHAT_FILE_TOKEN.matches("cf_AbC-123_xyz"))
        for (bad in listOf("", "cf_", "../etc/passwd", "cf_a/b", "cf_a?form=full", "cf_a#b", "file_123")) {
            assertFalse(bad, CHAT_FILE_TOKEN.matches(bad))
        }
    }

    @Test fun readChatFileAndBytesHitExpectedRouteAndSurface404And410() = runBlocking {
        val seen = Collections.synchronizedList(mutableListOf<String>())
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val origin = "http://127.0.0.1:${server.address.port}"
        server.createContext("/chat-files/") { exchange ->
            seen += "${exchange.requestMethod} ${exchange.requestURI} auth=${exchange.requestHeaders.getFirst("authorization")}"
            when {
                exchange.requestURI.path.endsWith("/cf_ok") -> exchange.answer(200, "bytes-here", "image/jpeg")
                exchange.requestURI.path.endsWith("/cf_icloud") -> exchange.answer(410, """{"reason":"On iCloud"}""")
                else -> exchange.answer(404, "not found")
            }
        }
        server.start()
        val temp = createTempDirectory().toFile()
        try {
            val credentials = LifeCredentials(
                LifeEndpoint(origin, "client-1", "$origin/token", "$origin/mcp"),
                LifeTokens("tok-1", "ref-1", Long.MAX_VALUE),
                "p1",
            )
            val api = LifeAPI(MCPClient(FakeLife.Memory(credentials)), "p1")
            assertArrayEquals("bytes-here".toByteArray(), api.readChatFileBytes("cf_ok", ChatFileForm.THUMB))
            val out = File(temp, "loop.mp4")
            api.readChatFile("cf_ok", ChatFileForm.PLAYABLE, out)
            assertEquals("bytes-here", out.readText())
            assertFalse(File(temp, "loop.mp4.part").exists())
            assertTrue(seen.any { it == "GET /chat-files/cf_ok?form=thumb auth=Bearer tok-1" })
            assertTrue(seen.any { it == "GET /chat-files/cf_ok?form=playable auth=Bearer tok-1" })

            assertTrue(runCatching { api.readChatFileBytes("cf_icloud", ChatFileForm.FULL) }.exceptionOrNull() is LifeError.Failed)
            assertTrue(runCatching { api.readChatFileBytes("cf_gone", ChatFileForm.FULL) }.exceptionOrNull() is LifeError.Failed)
            assertTrue(runCatching { api.readChatFileBytes("../secret", ChatFileForm.FULL) }.exceptionOrNull() is LifeError.Failed)
            assertEquals(4, seen.size)
        } finally {
            server.stop(0)
            temp.deleteRecursively()
        }
    }

    @Test fun thumbCachesInMemoryMarksFailuresAndIsolatesPairings() = runBlocking {
        var current = apiFor("p1")
        val bmp1 = bitmapStub(1)
        val bmp2 = bitmapStub(2)
        val gate = CompletableDeferred<Unit>()
        var calls = 0
        val media = ChatMedia(
            api = { current },
            decodeThumb = { bytes -> if (bytes.decodeToString() == "1") bmp1 else bmp2 },
            readBytesCall = { api, token, form ->
                calls++
                assertEquals(ChatFileForm.THUMB, form)
                when (token) {
                    "cf_good" -> if (api.pairingId == "p1") "1".toByteArray() else "2".toByteArray()
                    "cf_slow" -> {
                        gate.await()
                        "1".toByteArray()
                    }
                    else -> throw LifeError.Failed("not found", 404)
                }
            },
        )
        assertSame(bmp1, media.thumb("cf_good"))
        assertSame(bmp1, media.thumb("cf_good"))
        assertEquals(1, calls)

        assertNull(media.thumb("cf_bad"))
        assertTrue(media.isThumbFailed("cf_bad"))
        assertNull(media.thumb("cf_bad"))
        assertEquals(2, calls)

        // Pairing switches while cf_slow is in flight: late bytes from p1 are dropped and never cached.
        val slow = launch { assertNull(media.thumb("cf_slow")) }
        yield()
        current = apiFor("p2")
        gate.complete(Unit)
        slow.join()
        assertNull(media.cachedThumb("cf_good"))
        assertFalse(media.isThumbFailed("cf_bad"))
        assertSame(bmp2, media.thumb("cf_good"))
    }

    @Test fun loopFileWritesOnceDropsOnCloseAndClearsOnForget() = runBlocking {
        val dir = createTempDirectory().toFile()
        try {
            var current = apiFor("p1")
            var downloads = 0
            val media = ChatMedia(
                api = { current },
                cacheDir = dir,
                readFileCall = { _, _, _, to ->
                    downloads++
                    to.writeText("mp4-$downloads")
                },
            )
            val first = media.loopFile("chat:a", "cf_gif", ChatFileForm.PLAYABLE, "mp4")
            val second = media.loopFile("chat:a", "cf_gif", ChatFileForm.PLAYABLE, "mp4")
            assertNotNull(first)
            assertEquals(first, second)
            assertEquals(1, downloads)

            val otherChat = media.loopFile("chat:b", "cf_gif", ChatFileForm.PLAYABLE, "mp4")
            assertNotNull(otherChat)
            media.dropChat("chat:a")
            assertFalse(first!!.exists())
            assertTrue(otherChat!!.exists())

            media.forget()
            assertFalse(dir.exists())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun loopFileDoesNotMarkUnreadOnCancellation() = runBlocking {
        val dir = createTempDirectory().toFile()
        try {
            val gate = CompletableDeferred<Unit>()
            var attempt = 0
            val media = ChatMedia(
                api = { apiFor("p1") },
                cacheDir = dir,
                readFileCall = { _, _, _, to ->
                    attempt++
                    if (attempt == 1) gate.await()
                    to.writeText("mp4")
                },
            )
            val job = launch {
                try {
                    media.loopFile("chat:a", "cf_gif", ChatFileForm.PLAYABLE, "mp4")
                } catch (_: CancellationException) {
                }
            }
            yield()
            job.cancel()
            job.join()
            assertFalse(media.isLoopUnread("chat:a", "cf_gif", ChatFileForm.PLAYABLE))
            assertNotNull(media.loopFile("chat:a", "cf_gif", ChatFileForm.PLAYABLE, "mp4"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun captionedFileOnlyCaptionsSinglePhotoOrVideoWhenTextIsPresentAndNotImessage() {
        fun msg(chat: String = "chat:whatsapp|a", text: String = "Hi", files: List<ChatMessage.File>) =
            ChatMessage("m1", chat, Instant.EPOCH, text = text, files = files)
        val photo = ChatMessage.File("photo", token = "cf_1")
        val video = ChatMessage.File("video", token = "cf_2")
        val gif = ChatMessage.File("gif", token = "cf_3")
        val doc = ChatMessage.File("file", token = "cf_4")
        val voice = ChatMessage.File("voice", token = "cf_5")

        assertEquals(photo, captionedFile(msg(files = listOf(photo))))
        assertEquals(video, captionedFile(msg(files = listOf(video))))
        assertNull(captionedFile(msg(chat = "chat:imessage|a", files = listOf(photo))))
        assertNull(captionedFile(msg(text = "", files = listOf(photo))))
        assertNull(captionedFile(msg(files = listOf(photo, video))))
        assertNull(captionedFile(msg(files = listOf(gif))))
        assertNull(captionedFile(msg(files = listOf(doc))))
        assertNull(captionedFile(msg(files = listOf(voice))))
    }

    @Test fun unavailableLinesMatchSwift() {
        assertEquals("View-once photo", ChatMessage.Unavailable("photo", "view-once").line)
        assertEquals("Video no longer available", ChatMessage.Unavailable("video", "expired").line)
        assertEquals("Waiting for this message", ChatMessage.Unavailable("message", "undecryptable").line)
        assertEquals("File didn’t come through", ChatMessage.Unavailable("file", "failed").line)
        assertEquals("Location", ChatMessage.Unavailable("location", "unsupported").line)
        assertEquals("Life can’t show this message", ChatMessage.Unavailable("message", "withheld").line)
    }
}
