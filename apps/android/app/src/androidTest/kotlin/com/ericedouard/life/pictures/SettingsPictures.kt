package com.ericedouard.life.pictures

import android.Manifest
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.junit.Test

class SettingsPictures : Pictures() {
    @Test fun home() = at("settings", "Settings", "What needs him first, with its button, then the seven areas.", "", Light, Dark, LargeText, Wide) { see("Pendant") }

    @Test fun ask() = at("settings-ask", "Settings, Ask for any change", "What he can ask, before he types.", "") {
        tap("Ask for any change")
        see("Only use my computer")
    }

    @Test fun all() = at("settings-all", "All settings", "Every setting, A to Z, with what each is now.", "", Light, LargeText, Wide) {
        tap("Ask for any change")
        tap("All settings")
        see("Search settings")
    }

    @Test fun choice() = at("settings-choice", "Settings, Interruptions", "One of a few choices, then its other settings.", "interruptions") { see("More") }

    @Test fun question() = at("settings-question", "Settings, a question before a change", "What turning App connections off does, before it is sent.", "connector", Light, Dark) {
        tap("App connections")
        see("Cancel")
    }

    @Test fun structured() = at("settings-structured", "Settings, Computer alerts", "A value of two parts, each in its field.", "mail") { see("From") }

    @Test fun dictating() {
        InstrumentationRegistry.getInstrumentation().run { uiAutomation.grantRuntimePermission(targetContext.packageName, Manifest.permission.RECORD_AUDIO) }
        at("settings-dictating", "Settings, Vocabulary", "A word spoken into a setting's field: the time left over it, and Stop at its end.", "vocabulary", Light, Dark, LargeText) {
            tapIcon("Dictate")
            see(" left")
            seeIcon("Stop dictating")
        }
    }

    @Test fun date() = at("settings-date", "Settings, Photo descriptions", "A day picked in a calendar.", "describePhotos.from", Light, LargeText) { see("Photo descriptions") }

    @Test fun agents() = at("settings-agent", "Settings, Agent AI", "Whose AI runs agents, its model, then how hard it thinks.", "agentService.defaultSelection", Light, LargeText, life = ::withAgents) {
        tap("Work account")
        tap("Large")
        see("High")
    }

    private fun withAgents() = MadeUpLife(
        mapOf(
            "read_life_conversation" to MadeUpDay.thread,
            "read_settings" to buildJsonObject {
                Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject.forEach { (name, held) ->
                    put(name, if (name != "settings") held else JsonArray(held.jsonArray.map(::offeringAgents)))
                }
            }.toString(),
        ),
    )

    private fun offeringAgents(setting: JsonElement): JsonElement =
        if (setting.jsonObject["key"] != JsonPrimitive("agentService.defaultSelection")) setting
        else JsonObject(setting.jsonObject + ("choices" to JsonArray(
            setting.jsonObject.getValue("choices").jsonArray + agent("Home account", "small", "Small", "Low") +
                agent("Work account", "small", "Small", "Low") + agent("Work account", "large", "Large", "Low") + agent("Work account", "large", "Large", "High"),
        )))

    private fun agent(account: String, model: String, name: String, effort: String) = buildJsonObject {
        val id = account.substringBefore(' ').lowercase()
        put("label", "$account, $name, $effort")
        putJsonObject("agent") { put("account", account); put("instanceId", id); put("modelId", model); put("model", name); put("effort", effort) }
        putJsonObject("value") { put("instanceId", id); put("model", model); putJsonArray("options") { add(effort) } }
    }
}
