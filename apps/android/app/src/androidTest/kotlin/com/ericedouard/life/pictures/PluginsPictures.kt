package com.ericedouard.life.pictures

import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.Light
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Test
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Screen 6 verification pictures for Settings → Security → Plugins:
 * Security placement next to Connected apps, full list (new/on/off/waiting/broken) in light & dark,
 * empty page, Review, Details, Can't run, and live toggle off → on + server refusal.
 */
class PluginsPictures : Pictures() {
    @Test fun security() = at(
        "plugins-security",
        "Settings → Security",
        "Plugins row right next to Connected apps.",
        place = "security",
        Light,
        Dark,
        life = { withPlugins() },
    ) {
        see("Connected apps")
        see("Plugins")
    }

    @Test fun list() = at(
        "plugins-list",
        "Settings → Security → Plugins",
        "New plugin with Review pill, Weather on, Flights off, Strava waiting for approval, Notes export can’t run.",
        place = "plugins",
        Light,
        Dark,
        life = { withPlugins() },
    ) {
        see("GitHub")
        see("New, turned off")
        see("Review")
        see("Weather")
        see("Adds the forecast to your days")
        see("Flights")
        see("Off")
        see("Strava")
        see("Waiting for approval")
        see("Notes export")
        see("Can’t run")
    }

    @Test fun empty() = at(
        "plugins-empty",
        "Settings → Security → Plugins (empty)",
        "Centered empty message when no plugins are installed.",
        place = "plugins",
        Dark,
        life = { withPlugins(empty = true) },
    ) {
        see("No plugins yet.")
    }

    @Test fun details() = at(
        "plugins-details",
        "Plugin details (Weather)",
        "On switch, Reads, Talks to, Chats it sees, and Units.",
        place = "plugins/weather",
        Dark,
        life = { withPlugins() },
    ) {
        see("Weather")
        see("Adds the forecast to your days.")
        see("Reads")
        see("Your days and places")
        see("Talks to")
        see("api.weather.example")
        see("Chats it sees")
        see("Units")
    }

    @Test fun review() = at(
        "plugins-review",
        "New plugin review (GitHub)",
        "Turn on GitHub? with Reads, Talks to, Asks you before, Still needs, Not now, and Turn on.",
        place = "plugins/github",
        Dark,
        life = { withPlugins() },
    ) {
        see("Turn on GitHub?")
        see("Reads")
        see("Talks to")
        see("api.github.com")
        see("Asks you before")
        see("Still needs")
        see("GitHub token")
        see("Not now")
        see("Turn on")
    }

    @Test fun broken() = at(
        "plugins-broken",
        "Broken plugin (Notes export)",
        "Notes export can’t run with path-free error and Close button.",
        place = "plugins/notes-export",
        Dark,
        life = { withPlugins() },
    ) {
        see("Notes export can’t run")
        see("Its plugin.json file is missing.")
        see("Close")
    }

    @Test fun toggleOffOnAndRefusal() = at(
        "plugins-toggle-refused",
        "Plugins toggle off → on + refusal",
        "Weather toggles off then back on following server; Flights shows refusal and stays Off.",
        place = "plugins",
        Dark,
        life = { withPlugins(refuseFlights = true) },
    ) {
        val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
        see("Weather")
        see("Adds the forecast to your days")

        // Tap Weather's switch (first switch in the list: Weather is on, Flights is off).
        val switches1 = device.findObjects(By.checkable(true))
        check(switches1.size >= 2) { "Expected 2 plugin switches, found ${switches1.size}" }
        switches1[0].click()
        waitFor("Weather turned off") {
            device.findObjects(By.checkable(true)).firstOrNull()?.isChecked == false
        }
        seeNo("Adds the forecast to your days")

        // Turn Weather back on.
        device.findObjects(By.checkable(true))[0].click()
        waitFor("Weather turned back on") {
            device.findObjects(By.checkable(true)).firstOrNull()?.isChecked == true
        }
        see("Adds the forecast to your days")

        // Tap Flights' switch (second switch): server refuses -> refusal appears and switch stays off.
        device.findObjects(By.checkable(true))[1].click()
        see("Flights can’t be turned on while offline.")
        check(device.findObjects(By.checkable(true))[1].isChecked == false) {
            "Flights switch stayed checked after server refusal"
        }
    }

    private fun withPlugins(empty: Boolean = false, refuseFlights: Boolean = false): MadeUpLife {
        val weatherOn = AtomicBoolean(true)
        val flightsOn = AtomicBoolean(false)

        fun buildSettingsJson(): String {
            val baseSettings = MadeUpLife.fixture("read_settings") ?: """{"sections":[],"settings":[]}"""
            val obj = Json.parseToJsonElement(baseSettings).jsonObject
            val existingSettings = obj["settings"]?.jsonArray.orEmpty()
            val extraSettings = if (empty) JsonArray(emptyList()) else Json.parseToJsonElement(
                settingsJson(weatherOn = weatherOn.get(), flightsOn = flightsOn.get())
            ).jsonArray
            val plugins = if (empty) JsonArray(emptyList()) else Json.parseToJsonElement(
                pluginsJson(weatherOn = weatherOn.get(), flightsOn = flightsOn.get())
            ).jsonArray
            return JsonObject(
                obj +
                    ("settings" to JsonArray(existingSettings + extraSettings)) +
                    ("plugins" to plugins),
            ).toString()
        }

        return MadeUpLife(
            says = mapOf("read_life_conversation" to MadeUpDay.thread),
            onTool = { tool, body ->
                when (tool) {
                    "read_settings" -> buildSettingsJson() to false
                    "change_setting" -> {
                        val args = runCatching {
                            Json.parseToJsonElement(body).jsonObject["params"]?.jsonObject?.get("arguments")?.jsonObject
                        }.getOrNull()
                        val changes = args?.get("changes")?.jsonArray.orEmpty()
                        var refusal: String? = null
                        for (entry in changes) {
                            val key = entry.jsonObject["key"]?.jsonPrimitive?.content ?: continue
                            val value = entry.jsonObject["value"]?.jsonPrimitive?.booleanOrNull
                            if (key == "plugin.weather._enabled" && value != null) {
                                weatherOn.set(value)
                            } else if (key == "plugin.flights._enabled" && value == true) {
                                if (refuseFlights) {
                                    refusal = "Flights can’t be turned on while offline."
                                } else {
                                    flightsOn.set(true)
                                }
                            }
                        }
                        if (refusal != null) {
                            refusal to true
                        } else {
                            """{"ok":true}""" to false
                        }
                    }
                    else -> null
                }
            },
        )
    }

    private companion object {
        fun pluginsJson(weatherOn: Boolean, flightsOn: Boolean) = """
            [
              {
                "id": "github",
                "name": "GitHub",
                "description": "It adds your issues and reviews to Life.",
                "isEnabled": false,
                "isPendingApproval": false,
                "needsApproval": true,
                "reads": ["people"],
                "talksTo": ["api.github.com"],
                "capabilities": ["tools", "actions"],
                "missingSecrets": ["GitHub token"],
                "appearance": {"symbol": "sparkle", "accent": "#8AB4F8"}
              },
              {
                "id": "weather",
                "name": "Weather",
                "description": "Adds the forecast to your days.",
                "isEnabled": $weatherOn,
                "isPendingApproval": false,
                "reads": ["day", "places"],
                "talksTo": ["api.weather.example"],
                "appearance": {"symbol": "sparkle", "accent": "#F2AD5B"}
              },
              {
                "id": "flights",
                "name": "Flights",
                "description": "Looks up flight times.",
                "isEnabled": $flightsOn,
                "isPendingApproval": false,
                "appearance": {"symbol": "sparkle", "accent": "#6CD0C4"}
              },
              {
                "id": "strava",
                "name": "Strava",
                "description": "Adds your runs to memory.",
                "isEnabled": false,
                "isPendingApproval": true,
                "appearance": {"symbol": "sparkle", "accent": "#F0896F"}
              },
              {
                "id": "notes-export",
                "name": "Notes export",
                "isEnabled": false,
                "isPendingApproval": false,
                "error": "Its plugin.json file is missing."
              }
            ]
        """.trimIndent()

        fun settingsJson(weatherOn: Boolean, flightsOn: Boolean) = """
            [
              {
                "key": "plugin.github._enabled",
                "label": "GitHub: Enabled",
                "section": "plugins",
                "control": {"kind": "switch"},
                "value": false,
                "default": false,
                "now": "Off",
                "isChanged": false,
                "rules": [],
                "info": {"explanation": "Enable or disable GitHub.", "default": "false", "affects": []}
              },
              {
                "key": "plugin.weather._enabled",
                "label": "Weather: Enabled",
                "section": "plugins",
                "control": {"kind": "switch"},
                "value": $weatherOn,
                "default": false,
                "now": "${if (weatherOn) "On" else "Off"}",
                "isChanged": $weatherOn,
                "rules": [],
                "info": {"explanation": "Enable or disable Weather.", "default": "false", "affects": []}
              },
              {
                "key": "plugin.weather._chats",
                "label": "Weather: Allowed chats",
                "section": "plugins",
                "control": {"kind": "text"},
                "value": "",
                "default": "",
                "now": "None",
                "isChanged": false,
                "rules": [],
                "info": {"explanation": "Chats Weather can see.", "default": "", "affects": []}
              },
              {
                "key": "plugin.weather.units",
                "label": "Weather: Units",
                "section": "plugins",
                "control": {"kind": "pills"},
                "value": "celsius",
                "default": "celsius",
                "now": "Celsius",
                "isChanged": false,
                "choices": [
                  {"label": "Celsius", "value": "celsius"},
                  {"label": "Fahrenheit", "value": "fahrenheit"}
                ],
                "rules": [],
                "info": {"explanation": "Temperature units.", "default": "celsius", "affects": []}
              },
              {
                "key": "plugin.flights._enabled",
                "label": "Flights: Enabled",
                "section": "plugins",
                "control": {"kind": "switch"},
                "value": $flightsOn,
                "default": false,
                "now": "${if (flightsOn) "On" else "Off"}",
                "isChanged": $flightsOn,
                "rules": [],
                "info": {"explanation": "Enable or disable Flights.", "default": "false", "affects": []}
              }
            ]
        """.trimIndent()
    }
}
