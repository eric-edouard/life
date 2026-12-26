package com.ericedouard.life.answers

import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Wire decoding for `RequestForOwner.Clip.voiceKey` and wire serialization for `AnswerRequest.excludeVoices`. */
class VoiceWireTest {
    @Test fun clipDecodesVoiceKeyAndMatchesVoices() {
        val withKey = wireJson.decodeFromString<RequestForOwner.Clip>(
            """
            {
              "at": "2026-12-25T10:00:00Z",
              "text": "See you at seven.",
              "voiceKey": "11111111-1111-1111-1111-111111111111 SPEAKER_01"
            }
            """.trimIndent(),
        )
        assertEquals("11111111-1111-1111-1111-111111111111 SPEAKER_01", withKey.voiceKey)
        assertTrue(withKey.isOf(listOf("11111111-1111-1111-1111-111111111111 SPEAKER_01")))
        assertFalse(withKey.isOf(listOf("22222222-2222-2222-2222-222222222222 SPEAKER_00")))

        val withoutKey = wireJson.decodeFromString<RequestForOwner.Clip>(
            """{"text": "Hello there."}""",
        )
        assertNull(withoutKey.voiceKey)
        assertFalse(withoutKey.isOf(listOf("11111111-1111-1111-1111-111111111111 SPEAKER_01")))
    }

    @Test fun answerRequestSerializesExcludeVoicesOnlyWhenNonEmpty() {
        val base = AnswerRequest(ref = "voice_1", options = listOf("is-them"), cardVersion = "v1")
        assertFalse("excludeVoices" in base.arguments)

        val emptyExcluded = base.leavingOut(emptyList())
        assertNull(emptyExcluded.excludeVoices)
        assertFalse("excludeVoices" in emptyExcluded.arguments)

        val directEmpty = AnswerRequest(
            ref = "voice_1",
            options = listOf("is-them"),
            cardVersion = "v1",
            excludeVoices = emptyList(),
        )
        assertFalse("excludeVoices" in directEmpty.arguments)

        val withExcluded = base.leavingOut(listOf("job-1 SPEAKER_00", "job-2 SPEAKER_01"))
        assertEquals(listOf("job-1 SPEAKER_00", "job-2 SPEAKER_01"), withExcluded.excludeVoices)
        val wireExcluded = withExcluded.arguments["excludeVoices"]?.jsonArray?.map { it.jsonPrimitive.content }
        assertEquals(listOf("job-1 SPEAKER_00", "job-2 SPEAKER_01"), wireExcluded)
    }
}
