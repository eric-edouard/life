package com.ericedouard.life.pictures

import android.content.Context
import android.util.Base64
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Before
import org.junit.Test

class SignInPictures : Pictures() {
    @Before fun noSavedLogin() {
        InstrumentationRegistry.getInstrumentation().targetContext.getSharedPreferences("life", Context.MODE_PRIVATE)
            .edit().remove("savedLogins").remove("savedCards").remove("savedLoginsLost").commit()
    }

    @Test fun form() = picture("sign-in-form", "A sign-in card", "The site, his account filled in, a hidden password, then Sign in.", Light, Dark, LargeText, life = ::life) {
        open()
        writeInCard("made-up-password")
        scrollTo("Your password goes only")
    }

    @Test fun code() = picture("sign-in-code", "A sign-in card", "The site asked for a code: its field, and Start over.", life = ::life) {
        open()
        writeInCard("made-up-password")
        tap("Sign in")
        see("Enter the code")
    }

    @Test fun captcha() = picture("sign-in-captcha", "A sign-in card", "The site's CAPTCHA, whole, on the card: the puzzle from its first line to its button, and Start over, with no scrolling.", Light, Dark, life = {
        life("""{"outcome":"captchaNeeded","why":"the site shows a CAPTCHA"}""")
    }) {
        open()
        writeInCard("made-up-password")
        tap("Sign in")
        // Where the page stops by itself: nobody scrolls to the puzzle.
        seeSpoken("CAPTCHA from")
        see("Start over")
    }

    @Test fun pageCaptcha() = picture("page-captcha", "A card that waits on a CAPTCHA", "A public page's CAPTCHA, whole, right on the card, then one quiet Skip this site and where his taps go.", Light, Dark, life = {
        val card = MadeUpDay.card(
            "dec_made_up_captcha", "09:30", CAPTCHA_TITLE, "Solve it so Life can read the opening hours?", "Life is reading its opening hours for you.",
            options = listOf(MadeUpDay.option("skip", "Skip this site")), recommended = "skip",
        )
        val needs = Json.parseToJsonElement("""[{"kind":"browser","mode":"captcha","line":"CAPTCHA on example.com","browser":"web_0123456789abcdef","site":"example.com"}]""")
        val asked = JsonObject(card.getValue("requestForOwner").jsonObject + ("needs" to needs))
        MadeUpLife(
            mapOf("read_life_conversation" to MadeUpDay.thread(listOf(JsonObject(card + ("requestForOwner" to asked))))),
            plain = mapOf("/browser-turn" to CAPTCHA),
        )
    }) {
        tap(CAPTCHA_TITLE)
        seeSpoken("CAPTCHA from")
        see("Skip this site")
    }

    @Test fun refused() = picture("sign-in-refused", "A sign-in card", "The site refused the password: why, and an empty field.", life = {
        life("""{"outcome":"failed","why":"the site shows its password form again"}""")
    }) {
        open()
        writeInCard("made-up-password")
        tap("Sign in")
        see("shows its password form again")
    }

    @Test fun onePasswordOnTheCard() = picture("sign-in-1password", "A sign-in card", "The site, then one login of 1Password for it, full width, then Sign in.", Light, LargeText, life = {
        life(matches = """{"matches":[{"source":"1password","vaultId":"v","itemId":"i","itemVersion":"1","title":"Trains","username":"ines@example.com"}]}""")
    }) {
        tap(TITLE)
        scrollTo("Sign in with 1Password")
        see("Sign in to accounts.example.com")
    }

    @Test fun saveLogin() = picture("sign-in-save-login", "A sign-in card", "He typed his password and it signed in: the toast offers to save the login.", life = ::signedIn) {
        withScreenLock {
            open()
            writeInCard("made-up-password")
            tap("Sign in")
            see("Save login")
        }
    }

    /** With Android's real key: only the PIN lets it seal the password, and open it. The lock removed, the logins are gone. */
    @Test fun savedLogin() {
        picture("sign-in-saved-login", "A sign-in card", "The site, then the login he saved on this phone for it, full width, then Sign in.", life = ::signedIn) {
            withScreenLock {
                save()
                tapIcon("Back")
                tap(TITLE)
                tap(SAVED)
                enterPin()
                waitFor("the saved password") { signIns.size == 2 }
                check("\"password\":\"made-up-password\"" in signIns.last()) { "It sent something else" }
                tapIcon("Back")
                tap(TITLE)
                scrollTo(SAVED)
                see("Sign in to accounts.example.com")
            }
        }
        at("saved-logins-gone", "Settings, Your Vault", "The screen lock was removed: the saved logins are gone, and why.", "security", life = {
            vault(NO_VAULT)
        }) {
            scrollTo("Your Vault")
            tap("Your Vault")
            tap("Logins")
            see("Your saved logins and cards are gone")
        }
    }

    @Test fun savedLoginsShown() = picture("saved-logins-on-phone", "Settings, Your Vault", "After the PIN: the site and account of the login saved on this phone, and Delete.", life = ::signedIn) {
        withScreenLock {
            save()
            tapIcon("Back")
            tapIcon("Settings")
            scrollTo("Security")
            tap("Security")
            scrollTo("Your Vault")
            tap("Your Vault")
            tap("Logins")
            tap("Show with screen lock")
            enterPin()
            see("ines@example.com")
        }
    }

    @Test fun aCardInTheVault() = picture("vault-card", "Settings, Your Vault", "A made-up card typed once, after the PIN: its brand, last four digits and expiry, and Delete.", Light, Dark, life = { vault(NO_VAULT) }) {
        withScreenLock {
            tapIcon("Settings")
            scrollTo("Security")
            tap("Security")
            scrollTo("Your Vault")
            tap("Your Vault")
            tap("Payment cards")
            tap("Add a card")
            writeAll("4242424242424242", "Ines Made-Up", "08/39", "123")
            tap("Save card")
            enterPin()
            see("Visa ending 4242")
            see("Expires 08/39")
        }
    }

    @Test fun onePasswordConnected() = at("saved-logins", "Settings, Your Vault", "1Password connected to one vault, and Disconnect.", "security", Light, Dark, life = {
        vault("""{"connected":true,"opFound":true,"opSupported":true,"opVersion":"2.30.0","vaultName":"For Life"}""")
    }) {
        scrollTo("Your Vault")
        tap("Your Vault")
        tap("1Password")
        see("1Password is connected")
    }

    @Test fun connectedWithoutTool() = at("vault-missing-tool", "Settings, Your Vault", "The token remains removable when the tool is missing.", "security", life = {
        vault("""{"connected":true,"opFound":false,"opSupported":false}""")
    }) {
        scrollTo("Your Vault")
        tap("Your Vault")
        tap("1Password")
        see("1Password needs attention")
        scrollTo("Disconnect")
        check(countOf("Disconnect") == 1)
    }

    @Test fun onePasswordConnecting() = at("saved-logins-connect", "Settings, Your Vault", "Connect tapped: the three steps and the field for the token.", "security", Light, LargeText, life = {
        vault("""{"connected":false,"opFound":true,"opSupported":true,"opVersion":"2.30.0"}""")
    }) {
        scrollTo("Your Vault")
        tap("Your Vault")
        tap("1Password")
        tap("I have the token")
        see("Paste the token")
    }

    @Test fun onePasswordWithoutItsTool() = at("saved-logins-no-tool", "Settings, Your Vault", "1Password’s tool is missing on the computer: what to install.", "security", life = {
        vault("""{"connected":false,"opFound":false,"opSupported":false}""")
    }) {
        scrollTo("Your Vault")
        tap("Your Vault")
        tap("1Password")
        see("One thing is missing")
    }

    private fun vault(status: String) = MadeUpLife(plain = mapOf("/vault/1password" to status))

    private fun Walk.save() {
        open()
        writeInCard("made-up-password")
        tap("Sign in")
        tap("Save login")
        enterPin()
        see("Login saved")
    }

    private fun Walk.open() {
        tap(TITLE)
        tap("Sign in")
        see("Sign in to accounts.example.com")
        // In large text the fields are further down.
        scrollTo("Your password goes only")
    }

    private fun signedIn() = life("""{"outcome":"signedIn","why":"the site's sign-in form is gone"}""")

    private fun life() = life("""{"outcome":"codeNeeded","why":"the site asks for a one-use code"}""")

    private fun life(answer: String = "", matches: String = """{"matches":[]}"""): MadeUpLife {
        val card = MadeUpDay.card(
            "dec_made_up_sign_in", "09:30", TITLE, "Can you sign in, so the agent can book the train?", "It needs your account there for this one booking.",
            options = listOf(JsonObject(MadeUpDay.option("in", "Sign in") + ("signsIn" to JsonPrimitive(true))), MadeUpDay.option("no", "I’ll book it myself")),
            recommended = "in",
        )
        val needs = Json.parseToJsonElement("""[{"kind":"signin","line":"Sign in","url":"https://accounts.example.com/login","account":"ines@example.com"}]""")
        val asked = JsonObject(card.getValue("requestForOwner").jsonObject + ("needs" to needs))
        return MadeUpLife(
            mapOf("read_life_conversation" to MadeUpDay.thread(listOf(JsonObject(card + ("requestForOwner" to asked))))),
            plain = mapOf("/sign-in" to answer, "/browser-turn" to CAPTCHA, "/sign-in/matches" to matches, "/vault/1password" to NO_VAULT),
        )
    }

    private companion object {
        const val NO_VAULT = """{"connected":false,"opFound":true,"opSupported":true}"""
        val CAPTCHA by lazy {
            val picture = InstrumentationRegistry.getInstrumentation().context.assets.open("captcha.jpg").use { Base64.encodeToString(it.readBytes(), Base64.NO_WRAP) }
            """{"outcome":"waiting","why":"the site shows a CAPTCHA","view":{"generation":"made-up","width":360,"height":520,"picture":"$picture"}}"""
        }
        const val CAPTCHA_TITLE = "example.com is showing a CAPTCHA"
        const val TITLE = "A login for the train site"
        const val SAVED = "Sign in with saved login · ines@example.com"
    }
}
