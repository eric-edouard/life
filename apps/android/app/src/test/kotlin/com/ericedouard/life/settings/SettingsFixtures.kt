package com.ericedouard.life.settings

import com.ericedouard.life.connector.LifeAPI
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.jsonObject

/** Life's own answer, which its server's test writes. */
fun wireSettings(): SettingsView = settingsOf(File("../../../fixtures/wire/life/read_settings.json").readText())

/** The made-up one, made from it with values changed. */
fun designSettings(): SettingsView = settingsOf(File("../../../fixtures/design/read_settings.json").readText())

fun settingsOf(text: String): SettingsView = SettingsView.of(json(text).jsonObject)
fun settingOf(text: String): Setting = LifeAPI.json.decodeFromString(text)
fun json(text: String): JsonElement = Json.parseToJsonElement(text)
