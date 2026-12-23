package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Test

class SignInPictures : Pictures() {
    @Test fun form() = picture("sign-in-form", "A sign-in card, from Inbox", "The site, his account filled in, a hidden password, then Sign in.", Light, Dark, LargeText, life = ::life) {
        open()
        writeLast("made-up-password")
        scrollTo("Your password goes only")
    }

    @Test fun code() = picture("sign-in-code", "A sign-in card, from Inbox", "The site asked for a code: its field, and Start over.", life = ::life) {
        open()
        writeLast("made-up-password")
        tap("Sign in")
        see("Enter the code")
    }

    @Test fun refused() = picture("sign-in-refused", "A sign-in card, from Inbox", "The site refused the password: why, and an empty field.", life = {
        life("""{"outcome":"failed","why":"the site shows its password form again"}""")
    }) {
        open()
        writeLast("made-up-password")
        tap("Sign in")
        see("shows its password form again")
    }

    @Test fun onePasswordOnTheCard() = picture("sign-in-1password", "A sign-in card, from Inbox", "The site, then one login of 1Password for it, full width, then Sign in.", Light, LargeText, life = {
        life(matches = """{"matches":[{"source":"1password","vaultId":"v","itemId":"i","itemVersion":"1","title":"Trains","username":"ines@example.com"}]}""")
    }) {
        tap("Inbox")
        tap(TITLE)
        scrollTo("Sign in with 1Password")
        see("Sign in to accounts.example.com")
    }

    @Test fun onePasswordConnected() = at("saved-logins", "Settings, Saved logins", "1Password connected to one vault, and Disconnect.", "privacy", Light, Dark, life = {
        vault("""{"connected":true,"opFound":true,"opSupported":true,"opVersion":"2.30.0","vaultName":"For Life"}""")
    }) {
        tap("Saved logins")
        see("Disconnecting deletes")
    }

    @Test fun onePasswordConnecting() = at("saved-logins-connect", "Settings, Saved logins", "Connect tapped: the three steps and the field for the token.", "privacy", Light, LargeText, life = {
        vault("""{"connected":false,"opFound":true,"opSupported":true,"opVersion":"2.30.0"}""")
    }) {
        tap("Saved logins")
        tap("Connect")
        see("Put the logins")
    }

    @Test fun onePasswordWithoutItsTool() = at("saved-logins-no-tool", "Settings, Saved logins", "1Password’s tool is missing on the computer: what to install.", "privacy", life = {
        vault("""{"connected":false,"opFound":false,"opSupported":false}""")
    }) {
        tap("Saved logins")
        see("Install 1Password")
    }

    private fun vault(status: String) = MadeUpLife(plain = mapOf("/vault/1password" to status))

    private fun Walk.open() {
        tap("Inbox")
        tap(TITLE)
        tap("Sign in")
        see("Sign in to accounts.example.com")
        // In large text the fields are further down.
        scrollTo("Your password goes only")
    }

    private fun life() = life("""{"outcome":"codeNeeded","why":"the site asks for a one-use code"}""")

    private fun life(answer: String = "", matches: String = """{"matches":[]}"""): MadeUpLife {
        val card = MadeUpDay.card(
            "dec_made_up_sign_in", "09:30", TITLE, "Can you sign in, so the agent can book the train?", "It needs your account there for this one booking.",
            options = listOf(JsonObject(MadeUpDay.option("in", "Sign in") + ("signsIn" to JsonPrimitive(true))), MadeUpDay.option("no", "I’ll book it myself")),
            recommended = "in", part = "now",
        )
        val needs = Json.parseToJsonElement("""[{"kind":"signin","line":"Sign in","url":"https://accounts.example.com/login","account":"ines@example.com"}]""")
        val asked = JsonObject(card.getValue("requestForOwner").jsonObject + ("needs" to needs))
        return MadeUpLife(
            mapOf("read_life_conversation" to MadeUpDay.thread(listOf(JsonObject(card + ("requestForOwner" to asked))), now = listOf("dec_made_up_sign_in"))),
            plain = mapOf("/sign-in" to answer, "/sign-in/matches" to matches),
        )
    }

    private companion object {
        const val TITLE = "A login for the train site"
    }
}
