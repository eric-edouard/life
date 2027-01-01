package com.ericedouard.life.pictures

import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.Store
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import org.junit.After
import org.junit.Before
import org.junit.Test

class PendantPictures : Pictures() {
    private val pendantStore get() = Store.of(InstrumentationRegistry.getInstrumentation().targetContext).pendant

    @Before fun pairPendant() {
        pendantStore.recorder = "C0:00:00:00:00:01"
    }

    @After fun clearPendant() {
        pendantStore.recorder = null
    }
    @Test fun pendant() = at("settings-pendant", "Settings, Pendant", "Its state, then how it hears him and the pendant’s own settings.", "pendant", Light, Dark, LargeText, Wide) { scrollTo("What its light means") }

    @Test fun light() = at("settings-pendant-light", "Settings, Light", "How bright the light is, on the pendant.", "pendant/light") { see("Light brightness") }

    @Test fun pendantMore() = at("settings-pendant-more", "Settings, Voices and words", "Voice, speech to text, names, custom words and sync.", "pendant", life = ::withVoice) {
        scrollTo("Voices and words")
        tap("Voices and words")
        see("Not confirmed")
    }

    @Test fun speechToText() = at(
        "settings-speech", "Settings, Speech to text", "Cloud picked and not sent: the button says who hears him.", "voice.transcriber", Light, Dark, LargeText,
    ) {
        tap("Cloud for some languages")
        see("Send to Microsoft")
    }

    @Test fun voice() = at("settings-voice", "Settings, Voice recognition", "Not confirmed yet, and two clips to say yes or no to.", "pendant", Light, Dark, LargeText, life = ::withVoice) {
        scrollTo("Voices and words")
        tap("Voices and words")
        tap("Voice recognition")
        scrollTo("call me back")
    }

    private fun withVoice() = MadeUpLife(
        voice = mapOf(
            "/owner-voice" to """{"state":"ready","exemplars":2}""",
            "/owner-voice/candidates" to """{"candidates":[${clip(0, "Can you call me back later?")},${clip(1, "I’ll bring the bread")}]}""",
        ),
    )

    private fun clip(turn: Int, said: String) =
        """{"jobId":"00000000-0000-4000-8000-000000000042","turnIndex":$turn,"start":0,"end":3,"words":[{"text":"$said"}]}"""
}
