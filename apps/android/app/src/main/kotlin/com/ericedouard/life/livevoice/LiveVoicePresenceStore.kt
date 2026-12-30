package com.ericedouard.life.livevoice

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.connector.LifeAPI

/**
 * Remembers the last `GET /live-voice` answer per paired Life so the voice key appears on the first frame.
 * Stored under [PREFIX], which is listed in `PairingStore.OF_PAIRING` so unpairing or switching Life clears it.
 */
class LiveVoicePresenceStore(private val prefs: SharedPreferences) {
    fun load(): LiveVoiceInfo? {
        val raw = prefs.getString(KEY_INFO, null) ?: return null
        return runCatching { LifeAPI.json.decodeFromString<LiveVoiceInfo>(raw) }.getOrNull()
    }

    fun save(info: LiveVoiceInfo?) {
        prefs.edit {
            if (info == null) remove(KEY_INFO)
            else putString(KEY_INFO, LifeAPI.json.encodeToString(info))
        }
    }

    fun clear() {
        prefs.edit { remove(KEY_INFO) }
    }

    companion object {
        const val PREFIX = "livevoice."
        private const val KEY_INFO = "${PREFIX}info"
    }
}
