package com.ericedouard.life.thread

import android.content.SharedPreferences
import androidx.core.content.edit
import java.util.UUID

/** Where the key of each tap of his is kept until Life answers it (`AnswerKeyStore`, on disk). */
interface AnswerKeys {
    fun keyOf(pairingId: String, ref: String, option: String): String
    fun forget(pairingId: String, ref: String, option: String)
}

/** The answer keys on disk, among what belongs to the pairing (`PairingStore.OF_PAIRING`): a new pairing drops them. */
class AnswerKeyStore(private val prefs: SharedPreferences) : AnswerKeys {
    /** The key of his tap on `option` of card `ref`, made once and kept on disk until Life answers it: a retry, even
     * after the app was closed or rotated, is the same tap. */
    override fun keyOf(pairingId: String, ref: String, option: String): String = synchronized(prefs) {
        val name = "$PREFIX$pairingId/$ref/$option"
        prefs.getString(name, null) ?: UUID.randomUUID().toString().also { prefs.edit(commit = true) { putString(name, it) } }
    }

    override fun forget(pairingId: String, ref: String, option: String) = synchronized(prefs) {
        prefs.edit(commit = true) { remove("$PREFIX$pairingId/$ref/$option") }
    }

    companion object {
        const val PREFIX = "answerKey/"
    }
}
