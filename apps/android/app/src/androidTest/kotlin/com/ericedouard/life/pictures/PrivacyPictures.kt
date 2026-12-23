package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Test

class PrivacyPictures : Pictures() {
    @Test fun sources() = at("settings-sources", "Settings, Data sources", "What Life reads now, each with its state, then what else it could.", "privacy", Light, Dark, LargeText) {
        tap("Data sources")
        see("Pendant")
    }

    @Test fun source() = at("settings-source", "Settings, one data source", "In memory, hidden or off, and what that means.", "privacy", Light, LargeText) {
        tap("Data sources")
        tap("WhatsApp")
        see("Hidden from memory")
    }

    @Test fun hide() = at("settings-source-hide", "Settings, hiding a data source", "What hiding does, before anything changes.", "privacy") {
        tap("Data sources")
        tap("WhatsApp")
        tap("Hidden from memory")
        see("Hide WhatsApp from memory?")
    }

    @Test fun apps() = at("settings-apps", "Settings, Connected apps", "Everything paired with Life, one row for each app.", "privacy", Light, LargeText, life = ::withApps) {
        tap("Connected apps")
        see("Lumio notes")
    }

    @Test fun app() = at("settings-app", "Settings, one connected app", "What it can reach, and Revoke for each pairing.", "privacy", life = ::withApps) {
        tap("Connected apps")
        tap("Claude")
        see("Pairing 2")
    }

    @Test fun thisPhone() = at("settings-app-this-phone", "Settings, revoking this phone", "Which pairing is the phone in his hand, and what ending it does.", "privacy", life = ::withApps) {
        tap("Connected apps")
        tap("Life for Android")
        see("This phone")
        tapIcon("Revoke, Life for Android, This phone")
        see("This phone loses Life")
    }

    @Test fun connect() = at("settings-connect-app", "Settings, Connect an app", "The address to add and a code that works once.", "privacy", Light, LargeText, life = ::withApps) {
        tap("Connected apps")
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
