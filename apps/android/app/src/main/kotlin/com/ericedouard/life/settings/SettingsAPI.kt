package com.ericedouard.life.settings

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.failingAsLifeError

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

/** Opens a setup step on his computer (`open_mac_setup_step`); only he finishes it there. */
suspend fun LifeAPI.openComputerSetup(step: String) {
    call("open_mac_setup_step", buildJsonObject { put("step", step) })
}

/** One setting read alone: what Life checks only when asked for it (`destinationAccess`) comes with it. */
suspend fun LifeAPI.readSetting(key: String): Setting? {
    val text = call("read_settings", buildJsonObject { put("key", key) })
    return failingAsLifeError { SettingsView.of(LifeAPI.json.parseToJsonElement(text).jsonObject, readFrom = pairingId) }.setting(key)
}

/** Skips or brings back a setup step across every phone (`setupSkipped`). */
suspend fun LifeAPI.changeSkippedSetupStep(id: String, isSkipped: Boolean): String {
    val skipped = readSetting("setupSkipped") ?: throw LifeError.Failed("Life didn’t return setup steps.")
    return changeSettings(mapOf("setupSkipped" to skipped.value.with(JsonPrimitive(id), isIn = isSkipped)), confirmed = true)
}

/** His tap on one of his settings, kept by Life (`change_setting`, no words: a tap); `JsonNull` resets it. `confirmed`
 * once he said yes to "Are you sure?". `acceptsRetention` only on his tap of "Use <model>" for a
 * model that may keep a copy. */
suspend fun LifeAPI.changeSetting(key: String, value: JsonElement, confirmed: Boolean, acceptsRetention: String? = null) {
    changeSettings(mapOf(key to value), confirmed, acceptsRetention)
}

/** "Keep using it" on a paused model: accepts that model alone. No choice is sent, so one made meanwhile on another device stands. */
suspend fun LifeAPI.keepUsing(model: String) {
    changeSettings(emptyMap(), confirmed = true, acceptsRetention = model)
}

/** Sets how much Life does unasked: `value` is a level, or `{undo}` of an earlier change of it. */
suspend fun LifeAPI.changeAutomation(value: JsonElement, confirmed: Boolean): AutomationChange {
    val text = changeSettings(mapOf(AutomationChange.KEY to value), confirmed)
    return AutomationChange.of(runCatching { LifeAPI.json.parseToJsonElement(text) }.getOrDefault(JsonNull))
}

/** Several in one change: Life's answer to it. */
internal suspend fun LifeAPI.changeSettings(
    values: Map<String, JsonElement>,
    confirmed: Boolean,
    acceptsRetention: String? = null,
    initialReporting: Boolean = false,
): String {
    val arguments = buildJsonObject {
        putJsonArray("changes") {
            values.forEach { (key, value) -> add(JsonObject(mapOf("key" to JsonPrimitive(key), "value" to value))) }
        }
        if (initialReporting) put("initialReporting", true)
        if (confirmed) put("confirmed", true)
        if (acceptsRetention != null) put("acceptsRetention", acceptsRetention)
    }
    return call("change_setting", arguments, isChange = true)
}

/** Ends one pairing (`revoke_paired_app`), after his yes: its next call is refused. */
suspend fun LifeAPI.revokePairedApp(client: String) {
    call("revoke_paired_app", buildJsonObject { put("client", client); put("confirmed", true) }, isChange = true)
}

/** One change of who he is, his goals or what Life may keep (`change_directory_entry`), in his own words. */
suspend fun LifeAPI.changeDirectoryEntry(change: JsonObject) {
    call("change_directory_entry", change, isChange = true)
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

suspend fun LifeAPI.canInviteReporting(): Boolean {
    val view = readSettings()
    return view.reportingUnanswered == true && listOf("reporting.analytics", "reporting.diagnostics").all { key ->
        view.setting(key)?.takeUnless { it.isUnavailable }?.value == JsonPrimitive(false)
    }
}

suspend fun LifeAPI.setReporting(usage: Boolean, errors: Boolean): Boolean {
    try {
        changeSettings(
            mapOf("reporting.analytics" to JsonPrimitive(usage), "reporting.diagnostics" to JsonPrimitive(errors)),
            confirmed = true, initialReporting = true,
        )
        return true
    } catch (e: LifeError) {
        if (!e.isLost) return false
    }
    return try {
        readSettings().reportingUnanswered == false
    } catch (_: LifeError) {
        false
    }
}
