package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Test

class PrivacyPictures : Pictures() {
    @Test fun map() = at("settings-privacy", "Settings, Privacy", "What Life reads, where it is kept, and who receives some of it.", "privacy", Light, Dark, LargeText, Wide) {
        see("Memory stored here")
    }

    @Test fun activity() = at("settings-activity", "Recent AI activity", "A partial list of attempts from this computer.", "privacy", Light, Dark, LargeText, Wide, life = {
        val raw = requireNotNull(MadeUpLife.fixture("read_settings"))
        val activity = """{"coverage":"partial","since":"2026-12-29T11:00:00Z","events":[{"at":"2026-12-29T18:00:00Z","recipient":"openrouter","categories":["text"],"outcome":"attempted"},{"at":"2026-12-29T17:00:00Z","recipient":"openrouter","categories":["text","image"],"outcome":"attempted"},{"at":"2026-12-29T16:00:00Z","recipient":"openrouter","categories":["text"],"outcome":"blocked"},{"at":"2026-12-29T15:00:00Z","recipient":"openrouter","categories":["text"],"outcome":"attempted"},{"at":"2026-12-29T14:00:00Z","recipient":"openrouter","categories":["text"],"outcome":"attempted"},{"at":"2026-12-29T13:00:00Z","recipient":"openrouter","categories":["text"],"outcome":"attempted"},{"at":"2026-12-29T12:00:00Z","recipient":"openrouter","categories":["text"],"outcome":"attempted"},{"at":"2026-12-29T11:00:00Z","recipient":"openrouter","categories":["text"],"outcome":"attempted"}]}"""
        MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread, "read_settings" to raw.replaceFirst(
            """"aiOverview": {""", """"aiOverview": {"privacy":$activity,""",
        )))
    }) {
        scrollTo("Data sources")
        tap("Recent AI activity")
        scrollTo("Attempted means")
        scrollTo("Text and pictures")
    }

    @Test fun sharedWithAi() = at("settings-shared-ai", "Settings, Privacy, the memory's AI", "What it gets, how long it keeps it, and its setting.", "privacy", Light, LargeText, life = ::withSeparateAgent) {
        scrollTo("New messages, notes, talks")
        tap("New messages, notes, talks")
        scrollTo("Data kept")
    }

    /** The shared fixture's agents, on Studio so Claude builds memory alone. */
    private fun withSeparateAgent() = MadeUpLife(
        mapOf(
            "read_life_conversation" to MadeUpDay.thread,
            "read_registered_agents" to MadeUpLife.fixture("read_registered_agents")!!.replace("\"runtime\": \"claude\"", "\"runtime\": \"studio\""),
        ),
    )

    @Test fun sharedWithGoogle() = at("settings-shared-google", "Settings, Privacy, Google", "The code scanner and location help, as SECURITY.md says them.", "privacy") {
        tap("Google")
        see("Not shared")
    }

    @Test fun diagnostics() = at("settings-diagnostics", "Settings, Usage and diagnostics", "The three switches, what goes now and what never does.", "privacy", Light, Dark, LargeText) {
        scrollTo("Usage and diagnostics")
        tap("Usage and diagnostics")
        scrollTo("Not shared")
    }

    @Test fun problemReport() = at("settings-problem-report", "Settings, Report a problem", "His words go to Life, which drafts the report for him to read.", "privacy", Light, LargeText) {
        scrollTo("Usage and diagnostics")
        tap("Usage and diagnostics")
        scrollTo("Send a problem report")
        tap("Send a problem report")
        see("Say what went wrong")
    }

    @Test fun aboutYou() = at("settings-about-you", "Settings, About you", "What he told Life of himself, then what Life writes.", "privacy", Light, LargeText, life = ::withProfile) {
        scrollTo("About you")
        tap("About you")
        see("2 goals")
    }

    @Test fun calledPage() = at("settings-called", "Settings, What Life calls you", "One line of his words, and Save.", "privacy", life = ::withProfile) {
        openPart("What Life calls you")
        see("Your name")
    }

    @Test fun goals() = at("settings-goals", "Settings, Goals", "His goals in his order, one open to reword or remove.", "privacy", Light, Dark, LargeText, life = ::withProfile) {
        openPart("Goals")
        tap("Run a half marathon")
        see("Remove")
    }

    @Test fun languages() = at("settings-languages", "Settings, Languages", "The languages he reads, each with its Remove.", "privacy", life = ::withProfile) {
        openPart("Languages")
        see("Language code")
    }

    private fun Walk.openPart(title: String) {
        scrollTo("About you")
        tap("About you")
        tap(title)
    }

    private fun withProfile(): MadeUpLife {
        val settings = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val profile = """{"called":"Sam","about":"Teaches pottery, lives by the river.","mayKeep":"Nothing about my health.","languages":["en","fr"],
            "goals":[{"number":1,"text":"Run a half marathon","projects":[]},{"number":2,"text":"Open the pottery studio","projects":["studio"]}]}"""
        return MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_settings" to JsonObject(settings + ("profile" to Json.parseToJsonElement(profile))).toString(),
            ),
        )
    }

    @Test fun sources() = at("settings-sources", "Settings, Data sources", "What Life reads now, each with its state, then what else it could.", "privacy", Light, Dark, LargeText) {
        scrollTo("Data sources")
        tap("Data sources")
        see("Recordings")
    }

    @Test fun source() = at("settings-source", "Settings, one data source", "In memory, hidden or off, and what that means.", "privacy", Light, LargeText) {
        // Past the row so the floating bar never covers Data sources at 200% text.
        scrollTo("About you")
        tap("Data sources")
        tap("WhatsApp")
        see("Hidden from memory")
    }

    @Test fun googleAccounts() = at("settings-google-accounts", "Settings, Google accounts", "Each account and what Life does with it, one to sign in to again.", "privacy/google-accounts", Light, Dark, LargeText, life = ::withGoogle) {
        see("nora@home.example")
        scrollTo("Add another")
    }

    @Test fun googleAccount() = at("settings-google-account", "Settings, removing a Google account", "What its removal changes, before anything does.", "privacy/google-accounts", Light, LargeText, life = ::withGoogle) {
        tap("nora@home.example")
        scrollTo("Remove")
        tap("Remove")
        see("Remove nora@home.example?")
        tap("Remove")
        see("is removed")
    }

    @Test fun googleAdd() = at("settings-google-add", "Settings, one more Google account", "Which address, then Google's own page.", "privacy/google-accounts", Light, Dark, life = ::withGoogle) {
        scrollTo("Add another")
        tap("Add another")
        see("Which Google address?")
    }

    @Test fun googleUnread() = at("settings-google-unread", "Settings, Google accounts unread", "A read that failed says so, never none.", "privacy/google-accounts") {
        see("Try again")
    }

    private fun withGoogle() = MadeUpLife(
        plain = mapOf(
            "/google-accounts" to MadeUpLife.fixture("google-accounts")!!,
            "/google-accounts/remove" to """{"done":true}""",
            "/computer-sign-in" to MadeUpLife.fixture("computer-sign-in")!!,
        ),
    )

    @Test fun hide() = at("settings-source-hide", "Settings, hiding a data source", "What hiding does, before anything changes.", "privacy") {
        scrollTo("Data sources")
        tap("Data sources")
        tap("WhatsApp")
        tap("Hidden from memory")
        see("Hide WhatsApp from memory?")
    }

    @Test fun apps() = at("settings-apps", "Settings, Connected apps", "Everything paired with Life, one row for each app.", "security", Light, LargeText, life = ::withApps) {
        scrollTo("Connected apps")
        tap("Connected apps")
        see("Lumio notes")
    }

    @Test fun app() = at("settings-app", "Settings, one connected app", "What it can reach, and Revoke for each pairing.", "security", life = ::withApps) {
        scrollTo("Connected apps")
        tap("Connected apps")
        tap("Claude")
        see("Pairing 2")
    }

    @Test fun thisPhone() = at("settings-app-this-phone", "Settings, revoking this phone", "Which pairing is the phone in his hand, and what ending it does.", "security", life = ::withApps) {
        scrollTo("Connected apps")
        tap("Connected apps")
        tap("Life for Android")
        see("This phone")
        tapIcon("Revoke, Life for Android, This phone")
        see("This phone loses Life")
    }

    @Test fun connect() = at("settings-connect-app", "Settings, Connect an app", "The address to add and a code that works once.", "security", Light, LargeText, life = ::withApps) {
        scrollTo("Connected apps")
        tap("Connected apps")
        scrollTo("Connect an app")
        tap("Connect an app")
        tap("Get a pairing code")
        see("ABC234")
    }

    private fun withApps(): MadeUpLife {
        val settings = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val apps = """[{"client":"a","name":"Life for iPhone","isPhone":true},{"client":"b","name":"Claude","isPhone":false},
            {"client":"made-up-app","name":"Life for Android","isPhone":true},{"client":"e","name":"Life for Android","isPhone":true},
            {"client":"c","name":"Claude","isPhone":false},{"client":"d","name":"Lumio notes","agent":"codex","isPhone":false}]"""
        return MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_settings" to JsonObject(settings + ("pairedApps" to Json.parseToJsonElement(apps))).toString(),
                "mint_pairing_code" to """{"code":"ABC234","expiresAt":"2099-01-01T00:00:00.000Z"}""",
            ),
        )
    }
}
