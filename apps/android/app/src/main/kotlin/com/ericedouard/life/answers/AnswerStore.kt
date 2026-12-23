package com.ericedouard.life.answers

import android.content.SharedPreferences

/** His taps' keys and the answers kept for later, on disk among what belongs to the pairing (`PairingStore.OF_PAIRING`). */
class AnswerStore(private val prefs: SharedPreferences) : AnswerRecords {
    override fun read(name: String): String? = prefs.getString(PREFIX + name, null)
    override fun write(name: String, text: String) = synchronized(prefs) { prefs.edit().putString(PREFIX + name, text).commit() }

    companion object { const val PREFIX = "answers/" }
}
