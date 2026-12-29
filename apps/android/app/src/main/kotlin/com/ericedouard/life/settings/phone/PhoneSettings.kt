package com.ericedouard.life.settings.phone

import android.app.UiModeManager
import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.text
import com.ericedouard.life.settings.whole

/**
 * The settings the phone itself carries out (`phone.*`), as Life last gave them; null where Life holds no value. The
 * phone holds none of its own: each is changed in Life (`SettingsModel.change`) and followed from its next read.
 */
@Serializable data class PhoneSettings(
    val appearance: Appearance? = null,
    val messagingRows: MessagingRows? = null,
    val isHapticsOn: Boolean? = null,
    val pendantLight: Int? = null,
    /** Turns the light off over `pendantLight`. */
    val isPendantLightOff: Boolean? = null,
    val pendantBatteryWarning: Int? = null,
    val pendantStorageWarning: Int? = null,
    val hasNoPendant: Boolean? = null,
) {
    /** Effective pendant LED brightness (0..100) to send over BLE; 0 when explicitly turned off, null when unknown. */
    val wantedLight: Int?
        get() = if (isPendantLightOff == true) 0 else pendantLight?.coerceIn(0, 100)
    @Serializable enum class Appearance(val value: String, val nightMode: Int) {
        @SerialName("auto") Auto("auto", UiModeManager.MODE_NIGHT_AUTO),
        @SerialName("light") Light("light", UiModeManager.MODE_NIGHT_NO),
        @SerialName("dark") Dark("dark", UiModeManager.MODE_NIGHT_YES);

        companion object {
            fun of(value: String?): Appearance? = entries.firstOrNull { it.value == value }
        }
    }

    /** One row per app's chat, or one per person. */
    @Serializable enum class MessagingRows {
        @SerialName("chat") Chat,
        @SerialName("person") Person,
    }

    /** What `view` says, over what is kept: a value it lacks keeps the phone's. The light goes to the pendant, so only one
     * Life holds now is ever sent. */
    fun followed(view: SettingsView): PhoneSettings {
        fun value(key: String) = view.setting(key)?.value?.takeIf { it != JsonNull }
        return PhoneSettings(
            appearance = Appearance.of(value(APPEARANCE)?.text) ?: appearance,
            messagingRows = when (value(MESSAGING_ROWS)?.text) {
                "chat" -> MessagingRows.Chat
                "person" -> MessagingRows.Person
                else -> messagingRows
            },
            isHapticsOn = value("phone.haptics")?.isOn ?: isHapticsOn,
            pendantLight = value("phone.pendantLight")?.whole,
            isPendantLightOff = value("phone.pendantLightOff")?.isOn,
            pendantBatteryWarning = value("phone.pendantBatteryWarning")?.whole ?: pendantBatteryWarning,
            pendantStorageWarning = value("phone.pendantStorageWarning")?.whole ?: pendantStorageWarning,
            hasNoPendant = value(NO_PENDANT)?.isOn ?: hasNoPendant,
        )
    }

    companion object {
        const val APPEARANCE = "phone.appearance"
        const val MESSAGING_ROWS = "phone.messagingRows"
        const val NO_PENDANT = "phone.noPendant"
        /** His pendant sync switch: carried out by `SyncSwitch`, which asks for the permissions it needs. */
        const val ANDROID_SYNC_ON = "phone.androidSyncOn"
    }
}

/** What Settings keeps on the phone: its own settings, for a start with no computer in reach, what
 * he put away from the first screen, and whether Developer shows. */
class SettingsStore(private val prefs: SharedPreferences) {
    private val kept = MutableStateFlow(
        prefs.getString("phoneSettings", null)
            ?.let { runCatching { Json.decodeFromString<PhoneSettings>(it) }.getOrNull() } ?: PhoneSettings(),
    )
    val phone: StateFlow<PhoneSettings> get() = kept

    fun follow(view: SettingsView) {
        val next = kept.value.followed(view)
        if (next == kept.value) return
        prefs.edit { putString("phoneSettings", Json.encodeToString(next)) }
        kept.value = next
    }

    private val putAway = MutableStateFlow(
        prefs.getString(REMINDERS, null)
            ?.let { runCatching { Json.decodeFromString<SettingsReminders>(it) }.getOrNull() } ?: SettingsReminders(),
    )
    val reminders: StateFlow<SettingsReminders> get() = putAway

    @Synchronized fun changeReminders(by: (SettingsReminders) -> SettingsReminders) {
        val next = by(putAway.value)
        if (next == putAway.value) return
        prefs.edit { putString(REMINDERS, Json.encodeToString(next)) }
        putAway.value = next
    }

    /** They were about the computer this phone was paired with: the next one's own trouble shows. */
    @Synchronized fun forgetReminders() {
        prefs.edit { remove(REMINDERS) }
        putAway.value = SettingsReminders()
    }

    var isDeveloperShown: Boolean
        get() = prefs.getBoolean("settingsDeveloperShown", false)
        set(value) = prefs.edit { putBoolean("settingsDeveloperShown", value) }

    companion object {
        const val REMINDERS = "settingsReminders"
    }
}
