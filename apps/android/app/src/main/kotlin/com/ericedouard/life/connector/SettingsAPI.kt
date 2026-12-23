package com.ericedouard.life.connector

import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.SettingsView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** His settings as Life keeps them (`read_settings`); `held` itself when Life says nothing changed since. */
suspend fun LifeAPI.readSettings(held: SettingsView? = null): SettingsView {
    val text = call("read_settings", buildJsonObject { held?.version?.let { put("ifNot", it) } })
    // Some hundred kilobytes: never on the main thread.
    return withContext(Dispatchers.Default) {
        failingAsLifeError {
            val answer = LifeAPI.json.parseToJsonElement(text).jsonObject
            held?.takeIf { answer["unchanged"] == JsonPrimitive(true) } ?: SettingsView.of(answer, readFrom = pairingId)
        }
    }
}

/** Opens the setup page `step` on his computer. */
suspend fun LifeAPI.openComputerSetup(step: String) {
    call("open_mac_setup_step", buildJsonObject { put("step", step) })
}

/** His tap on one of his settings, kept by Life (`change_setting`, no words: a tap); `JsonNull` resets it. `confirmed`
 * once he said yes to "Are you sure?". */
suspend fun LifeAPI.changeSetting(key: String, value: JsonElement, confirmed: Boolean) {
    val arguments = buildJsonObject {
        putJsonArray("changes") { add(JsonObject(mapOf("key" to JsonPrimitive(key), "value" to value))) }
        if (confirmed) put("confirmed", true)
    }
    call("change_setting", arguments, isChange = true)
}

/** Opens a setup step on his computer (`open_mac_setup_step`); only he finishes it there. */
suspend fun LifeAPI.openMacSetupStep(step: String) {
    call("open_mac_setup_step", buildJsonObject { put("step", step) })
}

/** Puts his computer to sleep (`sleep_host`), after his yes: Life answers nothing until someone wakes it there. */
suspend fun LifeAPI.sleepHost() {
    call("sleep_host", buildJsonObject { put("confirmed", true) }, isChange = true)
}

/** What he connected to Life (`read_integrations`). */
suspend fun LifeAPI.readIntegrations(): List<Integration> {
    val text = call("read_integrations")
    return failingAsLifeError { LifeAPI.json.decodeFromString(text) }
}
