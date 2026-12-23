package com.ericedouard.life.pictures

import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.connector.LifeTokens
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import kotlinx.serialization.json.addJsonObject
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import java.io.IOException
import java.net.InetAddress
import java.util.UUID

/**
 * A made-up Life on the phone's own loopback. A tool answers `says`' words for it, else the server's own shared fixture
 * of that name (`fixtures/wire/life/<tool>.json`), else a refusal. `voice` is its voice
 * server's answers by path; none: the phone is not paired with one.
 */
class MadeUpLife(
    private val says: Map<String, String> = mapOf("read_life_conversation" to MadeUpDay.thread),
    private val voice: Map<String, String> = emptyMap(),
) : AutoCloseable {
    private val server = MockWebServer().apply {
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                voice[request.url.encodedPath]?.let { return MockResponse.Builder().addHeader("content-type", "application/json").body(it).build() }
                val tool = request.headers["mcp-name"] ?: return MockResponse(code = 404)
                val text = says[tool] ?: fixture(tool)
                val answer = buildJsonObject {
                    put("jsonrpc", "2.0")
                    put("id", 1)
                    putJsonObject("result") {
                        putJsonArray("content") { addJsonObject { put("type", "text"); put("text", JsonPrimitive(text ?: "No made-up answer to $tool.")) } }
                        if (text == null) put("isError", true)
                    }
                }
                return MockResponse.Builder().addHeader("content-type", "application/json").body(answer.toString()).build()
            }
        }
        start(InetAddress.getByName("127.0.0.1"), 0)
    }

    /** The phone paired with it, as a pairing that went through leaves it. */
    val credentials: LifeCredentials
        get() {
            val origin = "http://127.0.0.1:${server.port}"
            return LifeCredentials(
                LifeEndpoint(origin, "made-up-app", "$origin/token", "$origin/mcp"),
                LifeTokens("made-up-access", "made-up-refresh", expiresAt = Long.MAX_VALUE), UUID.randomUUID().toString(),
            )
        }

    val voicePairing: Pairing? get() = if (voice.isEmpty()) null else Pairing("http://127.0.0.1:${server.port}", "made-up-token-0001")

    /** The computer goes out of reach. */
    override fun close() = server.close()

    companion object {
        fun fixture(name: String): String? = try {
            InstrumentationRegistry.getInstrumentation().context.assets.open("$name.json").use { it.readBytes().decodeToString() }
        } catch (_: IOException) {
            null
        }
    }
}
