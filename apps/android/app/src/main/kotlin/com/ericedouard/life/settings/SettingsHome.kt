package com.ericedouard.life.settings

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/** Something he connects to Life (`read_integrations`), as far as Settings reads it. */
@Serializable data class Integration(
    val id: String, val name: String, val group: String, val needsSignIn: Boolean? = null,
    val canReconnectFromPhone: Boolean? = null, val state: State = State.Unknown,
    /** The source it reads, by Life's name for it; null for the AI and payments. */
    val source: String? = null,
    /** What Life has of it, how far its history is, and why it stopped, each in Life's words. */
    val holds: String? = null, val backfill: String? = null, val why: String? = null,
    /** What setting a messaging network up asks next; null for anything else, and for one his computer can't offer. */
    val setup: Setup? = null,
    val requirements: List<Requirement> = emptyList(), val isHiddenInSetup: Boolean? = null,
) {
    @Serializable enum class State {
        @SerialName("off") Off,
        @SerialName("waiting_on_user") WaitingOnUser,
        @SerialName("connecting") Connecting,
        @SerialName("working") Working,
        @SerialName("broken") Broken,
        @SerialName("unknown") Unknown,
    }

    @Serializable enum class Setup {
        @SerialName("connected") Connected,
        /** Started at his computer, never signed in. */
        @SerialName("finish") Finish,
        /** Its own keys are missing, which only the computer takes. */
        @SerialName("needs_keys") NeedsKeys,
        /** He turned it off. */
        @SerialName("off") Off,
        /** Never touched. */
        @SerialName("offered") Offered,
        @SerialName("sign_in_again") SignInAgain,
        @SerialName("unknown") Unknown,
    }

    @Serializable data class Requirement(val kind: String? = null, val check: String? = null, val done: Boolean? = null)

    val isOff: Boolean get() = setup == Setup.Off
    val isNotSetUp: Boolean get() = setup == Setup.Finish || setup == Setup.NeedsKeys || setup == Setup.Offered
    /** It was signed in and is no longer. */
    val hasStopped: Boolean get() = needsSignIn == true && !isOff && !isNotSetUp
    val needsFullDiskAccess: Boolean get() = requirements.any { it.kind == "permission" && it.check == "full_disk_access" && it.done == false }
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
                it.group == "messaging" && it.network != null && it.canReconnectFromPhone == true && it.hasStopped
            }?.let {
                return SettingsProblem(
                    Kind.Messages, "${it.name} stopped", "Life can’t read or send its messages.",
                    // One that finishes on his computer says so on its page first.
                    if (signsInOnItsSite(it.network!!)) Fix.Page(SettingsPath.MessagingNetworks, "Open")
                    else Fix.Page(SettingsPath.ReconnectNetwork(it.network!!, it.name), "Reconnect"),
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

/** The home's line under an area: how it is set now, as far as Life's settings say (`shown` is a row's value). The pendant's
 * and the computer's own state are the home's to add. */
fun SettingsView.homeLine(area: SettingsArea, shown: (Setting) -> JsonElement?): String? {
    fun now(key: String): String? = setting(key)?.let { it.now(shown(it)) }
    fun held(key: String): JsonElement? = setting(key)?.let { setting -> shown(setting)?.takeIf(setting::isKnown) }
    return when (area) {
        SettingsArea.Pendant, SettingsArea.Computer -> null
        SettingsArea.Phone -> listOfNotNull(
            now(PhoneSettings.APPEARANCE)?.let { "$it appearance" }, held("phone.haptics")?.let { if (it.isOn) "haptics on" else "haptics off" },
        ).joinToString(", ").replaceFirstChar(Char::uppercase).ifEmpty { null }
        SettingsArea.Interruptions -> now(SettingsMap.INTERRUPTION_LEVEL)
        SettingsArea.Automation -> automation?.title
        SettingsArea.Privacy -> held("sources")?.items?.size?.let { if (it == 1) "Life reads 1 source" else "Life reads $it sources" }
        SettingsArea.AiUsage -> listOfNotNull(
            now(SettingsMap.MEMORY_AI),
            held(SettingsMap.SPENDING_LIMIT)?.let { if (it.amount == null) "no spending limit" else "${now(SettingsMap.SPENDING_LIMIT)} a month at most" },
        ).joinToString(", ").replaceFirstChar(Char::uppercase).ifEmpty { null }
    }
}

/** A row's line for a setting, or for several read as one: what is set of them, never each with its name. Each comes with
 * what its row shows (`SettingsModel.shown`). Null when it isn't known. */
fun lineOf(settings: Map<Setting, JsonElement?>): String? {
    settings.entries.singleOrNull()?.let { (setting, shown) -> if (setting.key !in SettingsMap.pendantAlerts) return setting.now(shown) }
    if (settings.keys.map { it.key } == SettingsMap.speakerNames) return speakerNames(settings)
    val known = settings.mapNotNull { (setting, shown) -> shown?.takeIf(setting::isKnown)?.let { setting to it } }
    if (settings.keys.any { it.key in SettingsMap.pendantAlerts }) {
        if (known.size < settings.size) return null
        val names = listOf("low battery", "full storage", "upload")
        return known.filter { (_, shown) -> (shown.amount ?: 0.0) > 0 }
            .joinToString(", ") { (setting) -> names[SettingsMap.pendantAlerts.indexOf(setting.key)] }
            .replaceFirstChar(Char::uppercase).ifEmpty { "Off" }
    }
    if (known.isEmpty()) return null
    return known.filter { (_, shown) -> shown != JsonNull && shown != JsonPrimitive(false) }
        .mapNotNull { (setting, shown) -> if (setting.control.kind == SettingControl.Kind.Switch) setting.label else setting.now(shown) }
        .filter { it != Setting.NOT_SET }.joinToString(", ").ifEmpty { Setting.NOT_SET }
}

/** The usual sets by name; another mix says so. */
private fun speakerNames(settings: Map<Setting, JsonElement?>): String? {
    if (settings.any { (setting, shown) -> shown == null || !setting.isKnown(shown) }) return null
    return when (settings.values.map { it!!.isOn }) {
        listOf(false, false, false) -> "Off"
        listOf(true, false, false) -> "People you named"
        listOf(true, true, true) -> "Also suggestions"
        else -> "Custom"
    }
}
