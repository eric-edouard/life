package com.ericedouard.life.connector

import com.ericedouard.life.settings.AutomationChange
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.RegisteredAgents
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.isOn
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

/** His tap on one of his settings, kept by Life (`change_setting`, no words: a tap); `JsonNull` resets it. `confirmed`
 * once he said yes to "Are you sure?". */
suspend fun LifeAPI.changeSetting(key: String, value: JsonElement, confirmed: Boolean) {
    changeSettings(mapOf(key to value), confirmed)
}

/** Sets how much Life does unasked: `value` is a level, or `{undo}` of an earlier change of it. */
suspend fun LifeAPI.changeAutomation(value: JsonElement, confirmed: Boolean): AutomationChange {
    val text = changeSettings(mapOf(AutomationChange.KEY to value), confirmed)
    return AutomationChange.of(runCatching { LifeAPI.json.parseToJsonElement(text) }.getOrDefault(JsonNull))
}

/** Several in one change: Life's answer to it. */
private suspend fun LifeAPI.changeSettings(values: Map<String, JsonElement>, confirmed: Boolean): String {
    val arguments = buildJsonObject {
        putJsonArray("changes") {
            values.forEach { (key, value) -> add(JsonObject(mapOf("key" to JsonPrimitive(key), "value" to value))) }
        }
        if (confirmed) put("confirmed", true)
    }
    return call("change_setting", arguments, isChange = true)
}

/** Ends one pairing (`revoke_paired_app`), after his yes: its next call is refused. */
suspend fun LifeAPI.revokePairedApp(client: String) {
    call("revoke_paired_app", buildJsonObject { put("client", client); put("confirmed", true) }, isChange = true)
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

/** His agents (`read_registered_agents`), every page of them. */
suspend fun LifeAPI.readRegisteredAgents(): RegisteredAgents {
    var all = readAgentsPage(null)
    val seen = mutableSetOf<String>()
    while (true) {
        val next = all.next ?: return all
        failingAsLifeError { require(seen.add(next)) { "the same page again" } }
        val page = readAgentsPage(next)
        all = page.copy(agents = all.agents + page.agents)
    }
}

private suspend fun LifeAPI.readAgentsPage(from: String?): RegisteredAgents {
    val text = call("read_registered_agents", buildJsonObject { put("limit", 100); from?.let { put("cursor", it) } })
    return failingAsLifeError { LifeAPI.json.decodeFromString(text) }
}

/** The two standing reports to Life's developer, which setup shows as one switch (`SettingsView.reportingKeys` on the iPhone). */
private val REPORTING = listOf("reporting.analytics", "reporting.diagnostics")

/** Whether both are on. */
suspend fun LifeAPI.readReporting(): Boolean = readSettings().let { view -> REPORTING.all { view.setting(it)?.value?.isOn == true } }

/** Where his tap on that switch left it: null, nobody knows. `problem`: why it is not what he asked. */
data class ReportingChange(val isOn: Boolean?, val problem: String? = null)

/** His tap on it. An answer that was lost is settled by reading what Life holds. */
suspend fun LifeAPI.setReporting(isOn: Boolean): ReportingChange {
    try {
        changeSettings(REPORTING.associateWith { JsonPrimitive(isOn) }, confirmed = true)
        return ReportingChange(isOn)
    } catch (e: LifeError) {
        if (!e.isLost) return ReportingChange(!isOn, "Not changed. ${e.reason}")
    }
    val held = try {
        readReporting()
    } catch (_: LifeError) {
        return ReportingChange(null, SettingsModel.UNKNOWN)
    }
    return ReportingChange(held, SettingsModel.NOT_KEPT.takeIf { held != isOn })
}
