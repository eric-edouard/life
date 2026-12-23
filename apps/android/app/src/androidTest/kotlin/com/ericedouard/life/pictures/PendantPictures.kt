package com.ericedouard.life.pictures

import android.Manifest
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import org.junit.Test

class PendantPictures : Pictures() {
    @Test fun pendant() = at("settings-pendant", "Settings, Pendant", "The light with its picture, then speech to text and Hey Life.", "pendant", Light, Dark, LargeText, Wide) { see("Light brightness") }

    @Test fun pendantMore() = at("settings-pendant-more", "Settings, Pendant, More", "Voice, alerts, names, custom words and sync.", "pendant", life = ::withVoice) {
        see("Light brightness")
        scrollTo("More")
        tap("More")
        see("Not confirmed")
    }

    @Test fun speechToText() = at(
        "settings-speech", "Settings, Speech to text", "Cloud picked and not sent: the button says who hears him.", "voice.transcriber", Light, Dark, LargeText,
    ) {
        tap("Cloud for some languages")
        see("Send to Microsoft")
    }

    @Test fun voice() = at("settings-voice", "Settings, Voice recognition", "Not confirmed yet, and two clips to say yes or no to.", "pendant", Light, Dark, LargeText, life = ::withVoice) {
        see("Light brightness")
        scrollTo("More")
        tap("More")
        tap("Voice recognition")
        scrollTo("call me back")
    }

    @Test fun recordVoice() {
        InstrumentationRegistry.getInstrumentation().run { uiAutomation.grantRuntimePermission(targetContext.packageName, Manifest.permission.RECORD_AUDIO) }
        at(
            "settings-voice-recording", "Settings, Voice recognition", "His first sample: the lines he reads and how long still.", "pendant", Light, Dark, LargeText,
            life = { MadeUpLife(voice = mapOf("/owner-voice" to """{"state":"needed","exemplars":0}""", "/owner-voice/candidates" to """{"candidates":[]}""")) },
        ) {
            see("Light brightness")
            scrollTo("More")
            tap("More")
            tap("Voice recognition")
            tap("Record your voice")
            see("Listening")
        }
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
