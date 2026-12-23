package com.ericedouard.life.thread

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.pairing.PairingStore
import kotlinx.serialization.json.Json

/** The thread's notifications on this phone (`SystemThreadNotices`). */
interface ThreadNotices {
    fun post(news: Told.News)

    /** Takes all of them down. */
    fun clear()
}

/** `Told` on disk, among what belongs to the pairing (`PairingStore.OF_PAIRING`). Everything runs under the pairing's
 * lock, so a page read under an earlier pairing never counts, or shows, under a newer one. */
class ToldStore(private val prefs: SharedPreferences, private val pairing: PairingStore, private val notices: ThreadNotices) {
    /** The service read `page`: posts what he was not told, nothing on a first look. */
    fun notify(pairingId: String, page: ThreadPage) = tell(pairingId, page) { before ->
        // Posted before it is kept: a stop in between posts it again under the same tag, never loses it.
        before?.newsOf(page)?.forEach(notices::post)
    }

    /** The screen in front shows `page`: he was told all of it. */
    fun shown(pairingId: String, page: ThreadPage) = tell(pairingId, page) { notices.clear() }

    private fun tell(pairingId: String, page: ThreadPage, act: (Told?) -> Unit): Unit = synchronized(prefs) {
        if (pairing.load()?.pairingId != pairingId) return
        val before = prefs.getString(NAME, null)?.let { runCatching { Json.decodeFromString<Told>(it) }.getOrNull() }
        act(before)
        val now = before?.after(page) ?: Told.of(page)
        if (now != before) prefs.edit(commit = true) { putString(NAME, Json.encodeToString(now)) }
    }

    companion object {
        const val NAME = "told"
    }
}
