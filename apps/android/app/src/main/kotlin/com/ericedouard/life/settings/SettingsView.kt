package com.ericedouard.life.settings

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * Life's answer to `read_settings`: the sections in its order, every setting, and what the home and the rows read beside
 * them. Each part is absent from an older computer's answer or a read narrowed past it. The parts only one area draws
 * (his profile, paired apps, AI accounts, yesterday's notifications) are for that area to add.
 */
@Serializable data class SettingsView(
    val version: String? = null,
    val sections: List<Section>,
    val settings: List<Setting>,
    val macSteps: List<MacStep> = emptyList(),
    val automation: Automation? = null,
    val hostPower: HostPower? = null,
) {
    @Serializable data class Section(val id: String, val title: String)

    /** What never sleep is doing on his computer now: `needsGrant` waits for the computer's own password step. */
    @Serializable data class HostPower(val state: String)

    /** How much Life does without being asked: four settings under one name. */
    @Serializable data class Automation(val level: String, val levels: List<Level> = emptyList()) {
        @Serializable data class Level(val id: String, val label: String)

        /** Null for a level this app can't name. */
        val title: String? get() = if (level == "custom") "Custom" else levels.firstOrNull { it.id == level }?.label
    }

    fun setting(key: String): Setting? = settings.firstOrNull { it.key == key }
    fun macStep(id: String): MacStep? = macSteps.firstOrNull { it.id == id }

    /** The settings this phone lists: a pendant's only with one, and none of `NOT_LISTED`. */
    val listed: List<Setting>
        get() {
            val hasPendant = setting(PhoneSettings.NO_PENDANT)?.value?.isOn != true
            return settings.filter { it.key !in NOT_LISTED && (it.needs != "pendant" || hasPendant) }
        }

    /** The step at the computer that a switch he turned on still waits for: until then it does nothing. */
    fun missingStep(setting: Setting): MacStep? =
        SettingsMap.setupStep(setting.key)?.takeIf { setting.value.isOn }?.let(::macStep)
            ?.takeIf { it.needsHim || it.status == MacStep.Status.Waiting }

    companion object {
        /** How chats are grouped is picked in the chat list. Siri is the iPhone's: this phone has none to turn off, as the
         * iPhone leaves out this phone's pendant sync. */
        private val NOT_LISTED = setOf(PhoneSettings.MESSAGING_ROWS, "phone.siri")
    }
}

/** A sign-in, key or permission only his computer takes. */
@Serializable data class MacStep(
    val id: String,
    val label: String,
    val caption: String? = null,
    val section: String,
    val status: Status = Status.Unknown,
    val canOpen: Boolean,
) {
    @Serializable enum class Status {
        @SerialName("done") Done,
        @SerialName("needed") Needed,
        @SerialName("waiting") Waiting,
        @SerialName("broken") Broken,
        @SerialName("unknown") Unknown,
    }

    /** Not set up, or stopped working. */
    val needsHim: Boolean get() = status == Status.Needed || status == Status.Broken
}
