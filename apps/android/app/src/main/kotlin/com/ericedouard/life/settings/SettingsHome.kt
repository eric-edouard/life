package com.ericedouard.life.settings

import kotlinx.serialization.Serializable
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

/** The home's line under an area Life's settings alone can say; null when unknown. */
fun SettingsView.homeLine(area: SettingsArea): String? = when (area) {
    SettingsArea.Interruptions ->
        setting(SettingsMap.INTERRUPTION_LEVEL)?.let { level -> level.choices?.firstOrNull { it.value == level.value }?.label }
    SettingsArea.Automation -> automation?.title
    else -> null
}

/** A row's line for a setting, or for several read as one: what is set of them, never each with its name. */
fun lineOf(settings: List<Setting>): String {
    if (settings.any { it.key in SettingsMap.pendantAlerts }) return pendantAlertsLine(settings)
    settings.singleOrNull()?.let { return it.now }
    if (settings.all { it.isUnavailable }) return "Unknown"
    return settings.filter { !it.isUnavailable && it.value != JsonNull && it.value != JsonPrimitive(false) }
        .map { if (it.control.kind == SettingControl.Kind.Switch) it.label else it.now }
        .filter { it != Setting.NOT_SET }.joinToString(", ").ifEmpty { Setting.NOT_SET }
}

/** The pendant alerts that are on, by name. */
private fun pendantAlertsLine(settings: List<Setting>): String {
    if (settings.any { it.isUnavailable }) return "Unknown"
    val names = listOf("low battery", "full storage", "upload")
    return settings.filter { (it.value.amount ?: 0.0) > 0 }.map { names[SettingsMap.pendantAlerts.indexOf(it.key)] }
        .joinToString(", ").replaceFirstChar(Char::uppercase).ifEmpty { "Off" }
}
