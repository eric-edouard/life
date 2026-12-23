package com.ericedouard.life.pairing

import android.content.SharedPreferences
import com.ericedouard.life.maclink.Seal
import java.util.Base64

/** The phone's tokens, sealed before they reach its preferences and opened once from there. */
internal class Kept(private val prefs: SharedPreferences, private val seal: Seal) {
    /** The phone could not seal or store it: what it had stays. */
    class NotKept(cause: Throwable? = null) : Exception(cause)

    private val held = HashMap<String, String>()

    /** Stored, though `get` cannot open it: not the same as none. */
    @Synchronized fun isUnread(name: String) = this[name] == null && prefs.contains(name)

    /** Null when there is none, or it cannot be opened now (`isUnread`): what is stored stays. */
    @Synchronized operator fun get(name: String): String? = held[name] ?: prefs.getString(name, null)?.let { sealed ->
        runCatching { seal.open(Base64.getDecoder().decode(sealed)).decodeToString() }.getOrNull()?.also { held[name] = it }
    }

    /** Keeps `value` (null: forgets it), and `with` in the same write. */
    @Synchronized fun put(name: String, value: String?, with: SharedPreferences.Editor.() -> Unit = {}) {
        val sealed = try {
            value?.let { Base64.getEncoder().encodeToString(seal.close(it.toByteArray())) }
        } catch (e: Exception) {
            throw NotKept(e)
        }
        val before = prefs.all
        if (!prefs.edit().putString(name, sealed).apply(with).commit()) {
            // Android shows a failed write to every later read all the same: what was there is put back.
            prefs.edit().putString(name, before[name] as String?).apply {
                for ((other, old) in before) if (old is String && other !in prefs.all) putString(other, old)
            }.apply()
            throw NotKept()
        }
        hold(name, value)
    }

    /** A broken key replaced (`Seal.renewIfBroken`): what was open is sealed again with the new one. */
    @Synchronized fun renewIfBroken() {
        if (seal.renewIfBroken()) for ((name, value) in held.toMap()) put(name, value)
    }

    /** `value` until the app ends, unwritten. */
    @Synchronized fun hold(name: String, value: String?) {
        if (value == null) held.remove(name) else held[name] = value
    }
}
