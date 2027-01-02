package com.ericedouard.life.livevoice

import com.ericedouard.life.settings.LiveVoiceProvider
import com.ericedouard.life.settings.SettingsPath

/** What his computer proved a conversation needs before it can start (`ended.setup`), and whose key it is when known. */
data class LiveVoiceSetup(val need: Need, val provider: String? = null) {
    enum class Need(val wire: String) { Off("off"), MissingKey("missing_key"), RefusedKey("refused_key"), Unpaired("unpaired") }

    /** The key's page, or the Live voice page: turned off, no provider named, or settings read before this that say otherwise about its key. */
    fun page(providers: List<LiveVoiceProvider>): SettingsPath {
        val key = providers.firstOrNull { need != Need.Off && it.id == provider && it.hasKey == (need == Need.RefusedKey) }
        return if (key == null) SettingsPath.LiveVoice else SettingsPath.LiveVoiceKey(key.id)
    }
}

/** Where he settles what ended a conversation. Opening it changes nothing by itself, and the next one waits for his tap. */
sealed interface LiveVoiceStep {
    val label: String

    data class Setup(val setup: LiveVoiceSetup) : LiveVoiceStep {
        override val label get() = when (setup.need) {
            LiveVoiceSetup.Need.Off -> "Set up"
            LiveVoiceSetup.Need.MissingKey -> "Add key"
            LiveVoiceSetup.Need.RefusedKey -> "Change key"
            LiveVoiceSetup.Need.Unpaired -> Pair.label
        }
    }

    /** His computer refused this phone's pairing, or this phone holds none. */
    data object Pair : LiveVoiceStep {
        override val label get() = "Pair again"
    }
}
