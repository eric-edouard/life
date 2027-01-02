package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import java.util.concurrent.atomic.AtomicReference
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Test

/** An ask stopped by a missing setup: the step he can do here, and the controls where that isn't what is missing. */
class FailedAskPictures : Pictures() {
    private val account = AtomicReference("needed")

    @Test fun signIn() = picture(
        "failed-ask-sign-in", "Life", "No AI account is in: Sign in, on this phone, right under why.", Light, Dark, LargeText, life = { signedOut("needed") },
    ) {
        see("Sign in to Codex")
        waitFor("the sign-in here") { !has("Sign in on your computer") }
        seeNo("Try again")
    }

    @Test fun signInSheet() = picture(
        "failed-ask-sign-in-sheet", "Life", "Sign in tapped: the phone's own sign-in, and Finish at my computer.", life = { signedOut("needed") },
    ) {
        tap("Sign in")
        see("Finish at my computer")
    }

    @Test fun signedInSince() = picture(
        "failed-ask-signed-in-since", "Life", "The account is in since: the same ask waits for his Try again, nothing was sent.", life = { signedOut("needed") },
    ) {
        tap("Sign in")
        see("Finish at my computer")
        account.set("done")
        back()
        see("Try again")
        see(WORDS)
    }

    @Test fun anotherAccountIn() = picture(
        "failed-ask-account-known", "Life", "The computer has an account in: the way there stays, and no sign-in here is claimed.", life = { signedOut("done") },
    ) {
        see("Sign in on your computer")
        seeNo("Try again")
    }

    @Test fun voiceMissing() = picture(
        "failed-ask-voice-missing", "Life", "His computer has no voice of his: Record your voice, right under why.", Light, Dark, LargeText, life = { spoken(NO_VOICE, "needed") },
    ) { see("Record your voice") }

    @Test fun voiceUnread() = picture(
        "failed-ask-voice-unread", "Life", "His computer can't say whether it knows his voice: why, and no button.", life = { spoken(NO_VOICE, "unavailable") },
    ) {
        see("know your voice yet")
        seeNo("Record your voice")
    }

    @Test fun voiceNotRecognized() = picture(
        "failed-ask-voice-not-recognized", "Life", "A voice that wasn't recognized is no missing setup: no Record your voice.",
        life = { spoken("Life didn’t recognize your voice. Say “Hey Life” to try again.", "needed") },
    ) {
        see("recognize your voice")
        seeNo("Record your voice")
    }

    private fun signedOut(status: String): MadeUpLife {
        account.set(status)
        val thread = failed(
            "On your computer, open Life’s menu and choose AI accounts. Sign in to Codex, then ask again.",
            "failureAction" to JsonPrimitive("sign_in_on_computer"),
        )
        return MadeUpLife(
            mapOf("read_life_conversation" to thread),
            plain = mapOf("/computer-sign-in" to MadeUpLife.fixture("computer-sign-in")!!),
            onTool = { tool, _ -> if (tool == "read_settings") settings(account.get()) to false else null },
        )
    }

    private fun spoken(why: String, state: String) = MadeUpLife(
        mapOf("read_life_conversation" to failed(why, "spoken" to Json.parseToJsonElement("""{"opening":"Hey Life"}"""))),
        voice = mapOf("/owner-voice" to """{"state":"$state","exemplars":0}"""),
    )

    private fun failed(why: String, more: Pair<String, JsonElement>) =
        MadeUpDay.thread(listOf(JsonObject(MadeUpDay.turn(3, "09:20", WORDS, answer = null) + ("error" to JsonPrimitive(why)) + more)))

    private fun settings(status: String): String {
        val read = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val step = Json.parseToJsonElement(
            """{"id":"agents","label":"AI accounts","caption":"Lets agents work for you","section":"agents","canOpen":true,"status":"$status"}""",
        )
        return JsonObject(read + ("macSteps" to JsonArray(read.getValue("macSteps").jsonArray + step))).toString()
    }

    private companion object {
        const val WORDS = "What is left for the party?"
        const val NO_VOICE = "Life doesn’t know your voice yet. Teach it in Life’s setup on your computer, or in Settings › Pendant › Voices and words › Voice recognition on iPhone."
    }
}
