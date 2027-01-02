package com.ericedouard.life.settings

import kotlinx.serialization.json.JsonElement

/** When his computer may sleep: his two switches read as one choice, and what holds now. */
data class ComputerSleep(
    /** Null when Life couldn't read it. */
    val choice: Choice?,
    val power: SettingsView.HostPower? = null,
    val isWaiting: Boolean = false,
    /** What the computer does now against his choice, in words. */
    val exception: String? = null,
) {
    /** `asleep`: the hours of a made-up day it sleeps. */
    enum class Choice(val title: String, val asleep: Set<Int>) {
        Never("Never", emptySet()),
        WhenIdle("When no agent works", (1..5).toSet()),
        System("System default", (0..6).toSet() + setOf(13, 14, 23)),
    }

    val isPluggedInOnly: Boolean get() = power?.isPluggedInOnly == true
    val line: String? get() = when {
        power?.state == "stillHeld" -> "Sleep is still disabled"
        choice == Choice.Never && isPluggedInOnly -> "Awake while plugged in"
        else -> choice?.title
    }

    companion object {
        fun of(view: SettingsView, shown: (Setting) -> JsonElement?): ComputerSleep {
            fun isOn(key: String): Boolean? = view.setting(key)?.let { setting -> shown(setting)?.takeIf(setting::isKnown)?.isOn }
            val never = isOn(SettingsMap.NEVER_SLEEP) ?: return ComputerSleep(null)
            // A computer without this setting sleeps as its system says; one that couldn't read it is not guessed at.
            val keep = if (view.setting(SettingsMap.KEEP_AWAKE) == null) false else isOn(SettingsMap.KEEP_AWAKE)
            val power = view.hostPower
            return ComputerSleep(
                choice = when {
                    never -> Choice.Never
                    keep == null -> null
                    keep -> Choice.WhenIdle
                    else -> Choice.System
                },
                power = power,
                isWaiting = view.macStep("power")?.status == MacStep.Status.Waiting,
                exception = when (power?.state) {
                    "battery" -> "The battery is low, so it can sleep for now."
                    "heat" -> "It’s too hot, so it can sleep for now."
                    "stillHeld" -> "Sleep is still disabled. Check before closing the lid."
                    "unplugged" -> "Life lets your computer sleep until it detects power."
                    "on" -> if (power.isHeld) null else "Life hasn’t confirmed that the computer will stay awake."
                    "pluggedIn", null -> null
                    else -> if (power.isHeld) "Another app keeps it awake now." else null
                },
            )
        }
    }
}
