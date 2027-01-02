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
        see("No AI account is signed in")
        seeNo("Sign in on your computer")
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
        see("Your AI account is signed in now")
        see(WORDS)
    }

    @Test fun spokenSignedInSince() = picture(
        "failed-ask-spoken-signed-in-since", "Life", "The same for what the pendant heard: Edit and ask again, which puts his words in the field.", Light, LargeText,
        life = { signedOut("needed", asks = listOf("spoken" to SPOKEN)) },
    ) {
        tap("Sign in")
        see("Finish at my computer")
        account.set("done")
        back()
        see("Edit and ask again")
        seeNo("Try again")
    }

    @Test fun olderSignedInSince() = picture(
        "failed-ask-older-signed-in-since", "Life", "Two asks failed, the account is in since: the newest has Try again, the older keeps its way to the computer.",
        life = { signedOut("needed", asks = listOf(null, null)) },
    ) {
        tapLast("Sign in")
        see("Finish at my computer")
        account.set("done")
        back()
        see("Try again")
        scrollUp()
        see("Sign in on your computer")
    }

    @Test fun accountUnavailable() = picture(
        "failed-ask-account-unavailable", "Life", "The account can't run now, though the step reads needed: the computer's accounts, no sign-in here.",
        life = { signedOut("needed", action = "open_ai_accounts", why = "Codex isn't available on your computer now.") },
    ) {
        see("AI accounts on your computer")
        seeNo("Sign in")
    }

    @Test fun anotherAccountIn() = picture(
        "failed-ask-account-known", "Life", "The computer has an account in: the way there stays, and no sign-in here is claimed.", life = { signedOut("done") },
    ) {
        see("Sign in on your computer")
        seeNo("Try again")
    }

    @Test fun voiceMissing() = picture(
        "failed-ask-voice-missing", "Life", "His computer knows no voice of his: Record your voice, right under why, and his whole bubble in sight.", Light, Dark, LargeText,
        life = { spoken(NO_VOICE, "needed") },
    ) {
        see("Record your voice")
        see("Record it, then ask again")
    }

    @Test fun voiceMissingOldWords() = picture(
        "failed-ask-voice-missing-old-words", "Life", "The same under the longer words of an older ask: no gap above the button, no directions to an iPhone.", Light, LargeText,
        life = { spoken(OLD_NO_VOICE, "needed") },
    ) {
        see("Record your voice")
        check(!has("on iPhone")) { "the iPhone's directions are on screen" }
    }

    @Test fun voiceUnread() = picture(
        "failed-ask-voice-unread", "Life", "His computer can't say whether it knows his voice: why, and no button.", life = { spoken(NO_VOICE, "unavailable") },
    ) {
        see("know your voice yet")
        seeNo("Record your voice")
    }

    @Test fun voiceNotRecognized() = picture(
        "failed-ask-voice-not-recognized", "Life", "His computer knows his voice and didn't recognize it: no Record your voice.", life = { spoken(NOT_RECOGNIZED, "ready") },
    ) {
        see("recognize your voice")
        see("Edit and ask again")
        seeNo("Record your voice")
    }

    @Test fun voiceOlderLife() = picture(
        "failed-ask-voice-older-life", "Life", "A Life that doesn't say why it refused: its words alone, and no Record your voice.",
        life = { spoken(NO_VOICE, "needed", isVoiceUnverified = null) },
    ) {
        see("know your voice yet")
        seeNo("Record your voice")
    }

    /** `asks`: what each failed ask carries besides, the newest last. */
    private fun signedOut(
        status: String, action: String = "sign_in_on_computer",
        why: String = "On your computer, open Life’s menu and choose AI accounts. Sign in to Codex, then ask again.",
        asks: List<Pair<String, JsonElement>?> = listOf(null),
    ): MadeUpLife {
        account.set(status)
        val thread = MadeUpDay.thread(
            asks.mapIndexed { i, more -> failed(3 + i, why, listOfNotNull("failureAction" to JsonPrimitive(action), more)) },
        )
        return MadeUpLife(
            mapOf("read_life_conversation" to thread),
            plain = mapOf("/computer-sign-in" to MadeUpLife.fixture("computer-sign-in")!!),
            onTool = { tool, _ -> if (tool == "read_settings") settings(account.get()) to false else null },
        )
    }

    private fun spoken(why: String, state: String, isVoiceUnverified: Boolean? = true) = MadeUpLife(
        mapOf(
            "read_life_conversation" to MadeUpDay.thread(
                listOf(failed(3, why, listOfNotNull("spoken" to SPOKEN, isVoiceUnverified?.let { "isVoiceUnverified" to JsonPrimitive(it) }))),
            ),
        ),
        voice = mapOf("/owner-voice" to """{"state":"$state","exemplars":0}"""),
    )

    private fun failed(id: Int, why: String, more: List<Pair<String, JsonElement>>) =
        JsonObject(MadeUpDay.turn(id, "09:2$id", WORDS, answer = null) + ("error" to JsonPrimitive(why)) + more)

    private fun settings(status: String): String {
        val read = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val step = Json.parseToJsonElement(
            """{"id":"agents","label":"AI accounts","caption":"Lets agents work for you","section":"agents","canOpen":true,"status":"$status"}""",
        )
        return JsonObject(read + ("macSteps" to JsonArray(read.getValue("macSteps").jsonArray + step))).toString()
    }

    private companion object {
        val SPOKEN = Json.parseToJsonElement("""{"opening":"Hey Life"}""")
        const val WORDS = "What is left for the party?"
        const val NO_VOICE = "Life didn’t know your voice yet, so it did nothing."
        const val NOT_RECOGNIZED = "Life didn’t recognize your voice. Say “Hey Life” to try again."
        const val OLD_NO_VOICE = "Life doesn’t know your voice yet. Teach it in Life’s setup on your computer, or in Settings › Pendant › Voices and words › Voice recognition on iPhone."
    }
}
