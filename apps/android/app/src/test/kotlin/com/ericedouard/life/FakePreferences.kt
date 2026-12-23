package com.ericedouard.life

import android.content.SharedPreferences

/** Preferences in memory: one map, each edit one write. `afterRead` runs once a read is answered, as another thread's
 * write between two reads would. On a full disk (`isFull`) a commit says it failed and every later read sees it all the
 * same, as on Android. */
class FakePreferences : SharedPreferences {
    private var values = mapOf<String, Any?>()
    var afterRead: () -> Unit = {}
    var isFull = false

    @Suppress("UNCHECKED_CAST")
    private fun <T> read(key: String?, default: T): T = (values[key] as T? ?: default).also { afterRead() }

    override fun getAll(): Map<String, *> = values.also { afterRead() }
    override fun getString(key: String?, default: String?) = read(key, default)
    override fun getStringSet(key: String?, default: Set<String>?) = read(key, default)
    override fun getInt(key: String?, default: Int) = read(key, default)
    override fun getLong(key: String?, default: Long) = read(key, default)
    override fun getFloat(key: String?, default: Float) = read(key, default)
    override fun getBoolean(key: String?, default: Boolean) = read(key, default)
    override fun contains(key: String?) = key in values
    override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
    override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit

    override fun edit() = object : SharedPreferences.Editor {
        private val next = values.toMutableMap()

        private fun put(key: String?, value: Any?) = apply { if (value == null) next.remove(key) else next[key!!] = value }

        override fun putString(key: String?, value: String?) = put(key, value)
        override fun putStringSet(key: String?, value: Set<String>?) = put(key, value)
        override fun putInt(key: String?, value: Int) = put(key, value)
        override fun putLong(key: String?, value: Long) = put(key, value)
        override fun putFloat(key: String?, value: Float) = put(key, value)
        override fun putBoolean(key: String?, value: Boolean) = put(key, value)
        override fun remove(key: String?) = put(key, null)
        override fun clear() = apply { next.clear() }
        override fun commit(): Boolean {
            values = next.toMap()
            return !isFull
        }
        override fun apply() { commit() }
    }
}
