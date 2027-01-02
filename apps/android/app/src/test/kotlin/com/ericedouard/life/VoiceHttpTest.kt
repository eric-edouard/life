package com.ericedouard.life

import com.ericedouard.life.connector.rekeyVoiceQueues
import com.ericedouard.life.connector.voiceHttp

import com.ericedouard.life.maclink.Pairing

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.TokenStore
import java.io.File
import java.io.IOException
import kotlinx.serialization.json.Json
import okhttp3.RequestBody.Companion.asRequestBody
import java.nio.file.Files
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

/** An already-authorized transport for individual API wire tests. */
fun signedVoice(token: String) = OkHttpClient.Builder().addInterceptor {
    it.proceed(it.request().newBuilder().header("Authorization", "Bearer $token").build())
}.build()

class VoiceHttpTest {
    private class DiskStore(private val file: File) : TokenStore {
        override fun load(): LifeCredentials? = if (file.exists()) Json.decodeFromString<LifeCredentials>(file.readText()) else null
        override fun save(credentials: LifeCredentials) = file.writeText(Json.encodeToString(credentials))
        override fun swap(pairingId: String, credentials: LifeCredentials): Boolean {
            if (load()?.pairingId != pairingId) return false
            save(credentials)
            return true
        }
    }

    @Test fun reopensTheFileAndStopsAfterASecondRefusal() {
        for (finalStatus in listOf(200, 401)) FakeLife().use { life ->
            val held = life.pair()
            val store = FakeLife.Memory(held)
            val bodies = java.util.Collections.synchronizedList(mutableListOf<ByteArray>())
            life.voice { exchange ->
                bodies.add(exchange.requestBody.use { it.readBytes() })
                exchange.answer(if (exchange.requestHeaders.getFirst("Authorization") == "Bearer access-2") finalStatus else 401)
            }
            val file = Files.createTempFile("pages", ".bin").toFile()
            try {
                val bytes = ByteArray(131079) { it.toByte() }
                file.writeBytes(bytes)
                val client = MCPClient(store).voiceHttp(Pairing(life.origin + "/voice", "phone"), held, OkHttpClient())
                val request = Request.Builder().url(life.origin + "/voice/backup").put(file.asRequestBody()).build()
                assertEquals(finalStatus, client.newCall(request).execute().use { it.code })
                assertEquals(1, life.refreshes)
                assertEquals(2, bodies.size)
                bodies.forEach { assertArrayEquals(bytes, it) }
                assertArrayEquals(bytes, file.readBytes())
            } finally { file.delete() }
        }
    }

    @Test fun pressChecksAtWriteAndNeverReplaysTheClipAfterRefusal() = FakeLife().use { life ->
        val held = life.pair()
        val target = Pairing(life.origin + "/voice", "phone")
        val bytes = okio.Buffer()
        var attempts = 0
        val transport = OkHttpClient.Builder().addInterceptor {
            attempts++
            val request = it.request()
            assertEquals("Bearer access-1", request.header("Authorization"))
            assertEquals("/voice/dictation/press", request.url.encodedPath)
            assertEquals("1970-01-01T00:00:01Z", request.url.queryParameter("from"))
            assertEquals("1970-01-01T00:00:02Z", request.url.queryParameter("to"))
            request.body!!.writeTo(bytes)
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(401)
                .message("refused").body("".toResponseBody()).build()
        }.build()
        val client = MCPClient(FakeLife.Memory(held)).voiceHttp(target, held, transport)
        val clip = com.ericedouard.life.spokenask.HeyLifeAudioWindow(byteArrayOf(1, 2), 1_000, 2_000)
        fun upload(allowed: Boolean) = kotlinx.coroutines.runBlocking {
            com.ericedouard.life.press.hearPress(target, client, clip) { allowed }
        }
        assertThrows(IOException::class.java) { upload(false) }
        assertEquals(0L, bytes.size)
        assertThrows(IllegalStateException::class.java) { upload(true) }
        assertArrayEquals(clip.ogg, bytes.readByteArray())
        assertEquals(2, attempts)
        assertEquals(0, life.refreshes)
    }

    @Test fun oneRefreshThenStopAndNeverSendToAnotherHost() = FakeLife().use { life ->
        val held = life.pair()
        val store = FakeLife.Memory(held)
        val seen = mutableListOf<String?>()
        val transport = OkHttpClient.Builder().addInterceptor {
            seen += it.request().header("Authorization")
            Response.Builder().request(it.request()).protocol(Protocol.HTTP_1_1).code(401)
                .message("refused").body("".toResponseBody()).build()
        }.build()
        val client = MCPClient(store).voiceHttp(Pairing(life.origin + "/voice", "phone"), held, transport)
        fun ask(origin: String) = client.newCall(Request.Builder().url("$origin/voice/changes").build()).execute().use { it.code }
        assertEquals(401, ask(life.origin))
        assertEquals(1, life.refreshes)
        assertThrows(IOException::class.java) { ask("https://elsewhere.example") }
        store.held = held.copy(pairingId = "other")
        assertThrows(IOException::class.java) { ask(life.origin) }
        assertEquals(listOf("Bearer access-1", "Bearer access-2"), seen)
    }

    @Test fun simultaneousVoiceCallsShareOneRefresh() = FakeLife().use { life ->
        val held = life.pair()
        val file = Files.createTempFile("voice", ".json").toFile()
        DiskStore(file).save(held)
        val waiting = java.util.concurrent.CyclicBarrier(3)
        val transport = OkHttpClient.Builder().addInterceptor {
            val fresh = it.request().header("Authorization") == "Bearer access-2"
            if (!fresh) waiting.await(5, java.util.concurrent.TimeUnit.SECONDS)
            Response.Builder().request(it.request()).protocol(Protocol.HTTP_1_1).code(if (fresh) 200 else 401)
                .message("test").body("".toResponseBody()).build()
        }.build()
        val pool = java.util.concurrent.Executors.newFixedThreadPool(3)
        try {
            val replies = List(3) {
                pool.submit<Int> {
                    val client = MCPClient(DiskStore(file)).voiceHttp(Pairing(life.origin + "/voice", "phone"), held, transport)
                    client.newCall(Request.Builder().url(life.origin + "/voice/changes").build()).execute().use { it.code }
                }
            }
            assertEquals(listOf(200, 200, 200), replies.map { it.get(10, java.util.concurrent.TimeUnit.SECONDS) })
            assertEquals(1, life.refreshes)
        } finally { pool.shutdownNow(); file.delete() }
    }

    @Test fun interruptedQueueRewriteKeepsUnrelatedEntries() {
        val dir = Files.createTempDirectory("voice-queues").toFile()
        try {
            val files = listOf("quiet","cancel").map { dir.resolve(it) }
            val old = """[{"pairingId":"old","startMs":17},{"pairingId":"other"}]"""
            files.forEach { it.writeText(old) }
            rekeyVoiceQueues(files.take(1), "old", "new")
            repeat(2) { rekeyVoiceQueues(files, "old", "new") }
            files.forEach { assertEquals(old.replace("old","new"), it.readText()) }
        } finally { dir.deleteRecursively() }
    }
}
