package com.ericedouard.life.connector

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

/** One of his settings as Life keeps it (`read_settings`), null when Life has none by that key. */
suspend fun LifeAPI.readSetting(key: String): JsonElement? {
    val text = call("read_settings", buildJsonObject { put("key", key) })
    return failingAsLifeError {
        val settings = LifeAPI.json.parseToJsonElement(text).jsonObject["settings"] as? JsonArray
        (settings?.firstOrNull() as? JsonObject)?.get("value")
    }
}

/** His tap on one of his settings, kept by Life (`change_setting`, no words: a tap). */
suspend fun LifeAPI.changeSetting(key: String, value: JsonElement) {
    val arguments = buildJsonObject {
        put("changes", buildJsonArray { add(buildJsonObject { put("key", key); put("value", value) }) })
    }
    call("change_setting", arguments)
}
