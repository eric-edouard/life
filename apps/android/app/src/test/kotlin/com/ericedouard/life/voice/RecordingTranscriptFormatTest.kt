package com.ericedouard.life.voice

import org.junit.Assert.assertEquals
import org.junit.Test

class RecordingTranscriptFormatTest {
    @Test
    fun stripsModelHeaderAndFormatsSpeakers() {
        val raw = """
            Conversation 00000000-0000-8000-8000-000000000001: 693-892 of 1375
            19:28 person:ana: See you Friday
            19:28 person:me: Sure.
            19:29 unknown:speaker_0: Sounds good.
            19:30 person:inf_marc-dupont: On my way
            (more: fetch 00000000-0000-8000-8000-000000000001 --from 892)
        """.trimIndent()

        val turns = RecordingTranscriptFormat.turns(raw)
        assertEquals(
            listOf(
                RecordingTranscriptFormat.TurnLine("19:28", "Ana", "See you Friday"),
                RecordingTranscriptFormat.TurnLine("19:28", "You", "Sure."),
                RecordingTranscriptFormat.TurnLine("19:29", "Someone", "Sounds good."),
                RecordingTranscriptFormat.TurnLine("19:30", "Marc Dupont", "On my way"),
            ),
            turns,
        )
    }
}
