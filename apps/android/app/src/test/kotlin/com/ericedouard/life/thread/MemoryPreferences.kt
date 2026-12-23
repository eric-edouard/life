package com.ericedouard.life.thread

import android.content.SharedPreferences

/** Android's preferences in memory, for a store's tests: strings only, which is all these stores keep. On a full disk a
 * commit says it failed and every later read sees it all the same, as on Android. */
class MemoryPreferences : SharedPreferences {
    private val held = mutableMapOf<String, String>()
    var isFull = false

    override fun getAll(): MutableMap<String, *> = held.toMutableMap()
    override fun getString(key: String, default: String?) = held[key] ?: default
    override fun contains(key: String) = key in held
    override fun getStringSet(key: String, default: MutableSet<String>?) = error("strings only")
    override fun getInt(key: String, default: Int) = error("strings only")
    override fun getLong(key: String, default: Long) = error("strings only")
    override fun getFloat(key: String, default: Float) = error("strings only")
    override fun getBoolean(key: String, default: Boolean) = error("strings only")
    override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener) = Unit
    override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener) = Unit

    override fun edit() = object : SharedPreferences.Editor {
        private val changes = mutableMapOf<String, String?>()

        override fun putString(key: String, value: String?) = apply { changes[key] = value }
        override fun remove(key: String) = apply { changes[key] = null }
        override fun clear() = apply { held.keys.forEach { changes[it] = null } }
        override fun putStringSet(key: String, value: MutableSet<String>?) = error("strings only")
        override fun putInt(key: String, value: Int) = error("strings only")
        override fun putLong(key: String, value: Long) = error("strings only")
        override fun putFloat(key: String, value: Float) = error("strings only")
        override fun putBoolean(key: String, value: Boolean) = error("strings only")
        override fun apply() { commit() }
        override fun commit(): Boolean {
            changes.forEach { (key, value) -> if (value == null) held.remove(key) else held[key] = value }
            return !isFull
        }
    }
}
