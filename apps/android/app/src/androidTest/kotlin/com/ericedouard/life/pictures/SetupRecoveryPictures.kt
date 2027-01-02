package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Test

/** Speech and OpenRouter that are not ready, each with the one step that is left. */
class SetupRecoveryPictures : Pictures() {
    @Test fun speechFailed() = at(
        "settings-speech-failed", "Settings, Speech, a download that failed",
        "Why it isn’t ready, then Close and Try again side by side. His tap sends the yes he already gave.",
        "computer", Light, Dark, LargeText, life = { speech(isGranted = true) },
    ) {
        openSpeech()
        see("Speech isn’t ready")
        see("Try again")
        seeNo("Speech is ready")
    }

    @Test fun speechFailedWithoutHisYes() = at(
        "settings-speech-check", "Settings, Speech, failed with models already there",
        "Check again in the same place: it reads, and never says yes to a download for him.",
        "computer", life = { speech(isGranted = false) },
    ) {
        openSpeech()
        tap("Check again")
        see("Speech isn’t ready")
        seeNo("Try again")
    }

    @Test fun openRouterNotReady() = at(
        "settings-openrouter-not-ready", "Settings, AI models, OpenRouter turned on and not usable yet",
        "Under the reason, the button that opens its page on the computer.",
        "agentService.defaultSelection", Light, Dark, LargeText, life = ::openRouter,
    ) {
        scrollTo("Turn on")
        tap("Turn on")
        see("Turn on OpenRouter?")
        tapLast("Turn on")
        scrollTo("Open on your computer")
        see("OpenRouter isn’t ready yet.")
    }

    private fun Walk.openSpeech() {
        scrollTo("Speech")
        tap("Speech")
    }

    private val settings get() = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject

    private fun speech(isGranted: Boolean): MadeUpLife {
        val rows = settings.getValue("settings").jsonArray.map {
            if (it.jsonObject["key"] != JsonPrimitive("voice.speechModelsConsent")) it
            else JsonObject(it.jsonObject + ("value" to JsonPrimitive(isGranted)))
        }
        val failed = Json.parseToJsonElement(
            """{"state":"failed","mode":"full","reason":"The speech download didn’t finish. Check your connection and try again."}""",
        )
        return MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_settings" to JsonObject(settings + mapOf("settings" to JsonArray(rows), "speechModels" to failed)).toString(),
            ),
        )
    }

    private fun openRouter() = MadeUpLife(
        mapOf("read_life_conversation" to MadeUpDay.thread, "change_ai_account" to """{"result":"done"}"""),
    )
}
