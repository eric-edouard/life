package com.ericedouard.life.settings

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/** Something he connects to Life (`read_integrations`), as far as the home's problem reads it. */
@Serializable data class Integration(
    val id: String, val name: String, val group: String, val needsSignIn: Boolean? = null,
    val canReconnectFromPhone: Boolean? = null,
) {
    /** The messaging network it is; null for anything else. */
    val network: String? get() = id.removePrefix("network:").takeIf { it != id }
}

/** The one thing in Life's own state that needs him now, always from a read. */
data class SettingsProblem(val kind: Kind, val title: String, val why: String, val fix: Fix? = null) {
    enum class Kind { OutOfReach, Backup, Messages, Sleep }

    /** The one button that fixes it: a step opened on his computer, or a page here. */
    sealed interface Fix {
        val button: String

        data class OnComputer(val step: String, override val button: String) : Fix
        data class Page(val path: SettingsPath, override val button: String) : Fix
    }

    companion object {
        /** The problem that matters most; null when there is none, or none can be told yet (`calmTitle`). */
        fun first(outOfReach: String?, view: SettingsView?, integrations: List<Integration>?): SettingsProblem? {
            if (outOfReach != null) return SettingsProblem(Kind.OutOfReach, "Not connected", outOfReach)
            if (view == null) return null
            val backup = view.macStep("backup")
            if (backup?.status == MacStep.Status.Broken) {
                return SettingsProblem(
                    Kind.Backup, "Backup stopped", "Nothing new in Life is being backed up.",
                    Fix.OnComputer("backup", "Fix backup"),
                )
            }
            if (backup?.status == MacStep.Status.Needed) {
                return SettingsProblem(
                    Kind.Backup, "No backup yet", "If your computer breaks, everything in Life is lost.",
                    Fix.OnComputer("backup", "Set up backup"),
                )
            }
            integrations?.firstOrNull {
                it.group == "messaging" && it.network != null && it.canReconnectFromPhone == true && it.needsSignIn == true
            }?.let {
                return SettingsProblem(
                    Kind.Messages, "${it.name} stopped", "Life can’t read or send its messages.",
                    Fix.Page(SettingsPath.ReconnectNetwork(it.network!!, it.name), "Reconnect"),
                )
            }
            if (view.setting("host.neverSleep")?.value?.isOn == true && view.hostPower?.state == "needsGrant") {
                return SettingsProblem(
                    Kind.Sleep, "Never sleep isn’t set up", "Your computer can sleep, and Life pauses with it.",
                    Fix.OnComputer("power", "Finish setup"),
                )
            }
            return null
        }

        /** The home's title with no problem: "All good" only once everything a problem is read from has been. */
        fun calmTitle(view: SettingsView?, integrations: List<Integration>?, isReading: Boolean): String = when {
            view != null && integrations != null -> view.unreadLine ?: "All good"
            isReading -> "One moment"
            else -> "Unknown right now"
        }
    }
}

/** The home's line under an area: how it is set where Life's settings alone can say (`shown` is a row's value), else what
 * is in it. */
fun SettingsView.homeLine(area: SettingsArea, shown: (Setting) -> JsonElement?): String = when (area) {
    SettingsArea.Pendant -> "Light, Hey Life, speech to text"
    SettingsArea.Phone -> "Appearance, haptics, text size"
    SettingsArea.Computer -> "Sleep, backup, updates, connection"
    SettingsArea.Interruptions -> setting(SettingsMap.INTERRUPTION_LEVEL)?.let { it.now(shown(it)) } ?: Setting.UNKNOWN
    SettingsArea.Automation -> automation?.title ?: Setting.UNKNOWN
    SettingsArea.Privacy -> "Data sources, about you, receipts"
    SettingsArea.AiUsage -> "Memory AI, agents, spending limit"
}

/** A row's line for a setting, or for several read as one: what is set of them, never each with its name. Each comes with
 * what its row shows (`SettingsModel.shown`). */
fun lineOf(settings: Map<Setting, JsonElement?>): String {
    settings.entries.singleOrNull()?.let { (setting, shown) -> if (setting.key !in SettingsMap.pendantAlerts) return setting.now(shown) }
    if (settings.keys.map { it.key } == SettingsMap.speakerNames) return speakerNames(settings)
    val known = settings.mapNotNull { (setting, shown) -> shown?.takeIf(setting::isKnown)?.let { setting to it } }
    if (settings.keys.any { it.key in SettingsMap.pendantAlerts }) {
        if (known.size < settings.size) return Setting.UNKNOWN
        val names = listOf("low battery", "full storage", "upload")
        return known.filter { (_, shown) -> (shown.amount ?: 0.0) > 0 }
            .joinToString(", ") { (setting) -> names[SettingsMap.pendantAlerts.indexOf(setting.key)] }
            .replaceFirstChar(Char::uppercase).ifEmpty { "Off" }
    }
    if (known.isEmpty()) return Setting.UNKNOWN
    return known.filter { (_, shown) -> shown != JsonNull && shown != JsonPrimitive(false) }
        .map { (setting, shown) -> if (setting.control.kind == SettingControl.Kind.Switch) setting.label else setting.now(shown) }
        .filter { it != Setting.NOT_SET }.joinToString(", ").ifEmpty { Setting.NOT_SET }
}

/** The usual sets by name; another mix, or one Life couldn't read, says so. */
private fun speakerNames(settings: Map<Setting, JsonElement?>): String {
    if (settings.any { (setting, shown) -> shown == null || !setting.isKnown(shown) }) return Setting.UNKNOWN
    return when (settings.values.map { it!!.isOn }) {
        listOf(false, false, false) -> "Off"
        listOf(true, false, false) -> "People you named"
        listOf(true, true, true) -> "Also suggestions"
        else -> "Custom"
    }
}
