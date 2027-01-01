package com.ericedouard.life.livevoice

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveVoiceVoicesTest {
    private val life = FakeLife()

    @After fun stop() = life.close()

    @Test fun decodesVoiceMetadataAndIgnoresUnknownValues() {
        val json = """
            {
              "voices": [
                {
                  "id": "fr-ca-1",
                  "name": "Textured, resonant and soothing",
                  "language": "fr-CA",
                  "gender": "female",
                  "pitch": "low",
                  "place": "Montreal",
                  "age": 53
                },
                {
                  "id": "aoede",
                  "name": "Aoede",
                  "detail": "Soft, calm, and soothing",
                  "gender": "unknown_kind",
                  "pitch": "ultrasonic"
                },
                {
                  "id": "minimal",
                  "name": "Plain"
                }
              ]
            }
        """.trimIndent()
        val decoded = LifeAPI.json.decodeFromString<LiveVoiceVoicesResponse>(json).voices
        assertEquals(3, decoded.size)

        val first = decoded[0]
        assertEquals("fr-CA", first.language)
        assertEquals(VoiceGender.FEMALE, first.gender)
        assertEquals(VoicePitch.LOW, first.pitch)
        assertEquals("Montreal", first.place)
        assertEquals(53, first.age)

        val second = decoded[1]
        assertNull(second.language)
        assertNull(second.gender)
        assertNull(second.pitch)
        assertEquals("Soft, calm, and soothing", second.detail)

        val third = decoded[2]
        assertNull(third.detail)
        assertNull(third.language)
        assertNull(third.gender)
        assertNull(third.pitch)
        assertNull(third.place)
        assertNull(third.age)
    }

    @Test fun reads2150VoicesBodyOver32KiBWithoutRaisingPlainReadLimit() = runBlocking {
        val count = 2_150
        val voicesJson = buildString(count * 160) {
            append("""{"voices":[""")
            for (i in 0 until count) {
                if (i > 0) append(',')
                val lang = if (i < 30) null else if (i % 2 == 0) "fr-CA" else "en-US"
                val gender = if (i % 2 == 0) "female" else "male"
                val pitch = when (i % 3) { 0 -> "low"; 1 -> "medium"; else -> "high" }
                append("""{"id":"v_$i","name":"Warm and clear voice number $i","gender":"$gender","pitch":"$pitch"""")
                if (lang != null) {
                    append(""","language":"$lang","place":"Montreal","age":${22 + (i % 50)}""")
                } else {
                    append(""","detail":"Soft, calm, and soothing"""")
                }
                append('}')
            }
            append("]}")
        }
        assertTrue("Expected > 250 KB payload, got ${voicesJson.length}", voicesJson.toByteArray().size > 250_000)

        life.route("/live-voice/voices") { exchange ->
            exchange.answer(200, voicesJson, "application/json")
        }
        life.route("/plain-large") { exchange ->
            exchange.answer(200, "p".repeat(2_097_153), "application/json")
        }

        val credentials = life.pair()
        val client = MCPClient(FakeLife.Memory(credentials))
        val api = LifeAPI(client, credentials.pairingId)

        val voices = api.readLiveVoiceVoices()
        assertEquals(count, voices.size)
        assertEquals("v_0", voices.first().id)
        assertEquals("v_${count - 1}", voices.last().id)

        // A plain read takes a CAPTCHA's picture, and still stops at 2 MiB (MAX_PLAIN_BYTES).
        val picture = "p".repeat(300_000)
        life.route("/plain-picture") { it.answer(200, picture, "application/json") }
        assertEquals(picture, client.exchange(credentials.pairingId, "/plain-picture").text)
        val plainFailure = runCatching { client.exchange(credentials.pairingId, "/plain-large") }.exceptionOrNull()
        assertTrue(plainFailure is LifeError.Failed)
        assertEquals("Life's answer is too long.", (plainFailure as LifeError.Failed).reason)
    }
}
