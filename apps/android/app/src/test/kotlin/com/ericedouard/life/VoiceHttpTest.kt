package com.ericedouard.life

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.MCPClient
import java.io.IOException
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
        val store = FakeLife.Memory(held)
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
                    val client = MCPClient(store).voiceHttp(Pairing(life.origin + "/voice", "phone"), held, transport)
                    client.newCall(Request.Builder().url(life.origin + "/voice/changes").build()).execute().use { it.code }
                }
            }
            assertEquals(listOf(200, 200, 200), replies.map { it.get(10, java.util.concurrent.TimeUnit.SECONDS) })
            assertEquals(1, life.refreshes)
        } finally { pool.shutdownNow() }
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
