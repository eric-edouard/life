package com.ericedouard.life.cards

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.SaidOutcome
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.pairing.PairingStore
import kotlinx.serialization.json.Json

/** The cards' notifications on this phone (`SystemCardNotices`), one per card. */
interface CardNotices {
    /** `isUpdate`: it takes the place of the card's own, without a sound. */
    fun post(ask: RequestThreadItem, isUpdate: Boolean)

    /** What his answer from it did, quietly in its place: it answers nothing more. */
    fun say(ref: String, outcome: SaidOutcome)

    /** The version of each card a notification still asks, by the card's ref: never one that says an outcome. */
    fun asking(): Map<String, String>
    fun remove(ref: String)

    /** Takes all of them down. */
    fun clear()
}

/** The cards he was already told, on disk among what belongs to the pairing (`PairingStore.OF_PAIRING`): refs, never words.
 * Under the pairing's lock, as `ToldStore`. Only a card Life marks with a `pushLevel` is told; one is told again once it was put off. */
class CardsTold(private val prefs: SharedPreferences, private val pairing: PairingStore, private val notices: CardNotices) {
    /** The service read `page`. A first look notifies nothing. */
    fun notify(pairingId: String, page: ThreadPage) = tell(pairingId, page, isInFront = false)

    /** The thread in front shows `page`: its new cards are told by it. Those asked in the shade stay until they are answered. */
    fun shown(pairingId: String, page: ThreadPage) = tell(pairingId, page, isInFront = true)

    private fun tell(pairingId: String, page: ThreadPage, isInFront: Boolean): Unit = synchronized(prefs) {
        if (pairing.load()?.pairingId != pairingId) return
        val before = prefs.getString(NAME, null)?.let { runCatching { Json.decodeFromString<List<String>>(it) }.getOrNull() }
        val asking = notices.asking()
        val open = page.everyCard.filter { it.isAnswerable }
        (asking.keys - open.map { it.ref }.toSet()).forEach(notices::remove)
        // No level on a card still open is no news: Life may have failed to say it this once.
        val ringing = open.filter { it.pushLevel != null }
        // Posted before it is kept: a stop in between posts it again in the same place, never loses it.
        for (ask in ringing) when (val version = asking[ask.ref]) {
            null -> if (before != null && !isInFront && ask.ref !in before) notices.post(ask, isUpdate = false)
            else -> if (version != ask.card?.cardVersion) notices.post(ask, isUpdate = true)
        }
        // A first look counts every open card, marked or not: a computer updated later marks them all at once.
        val told = if (before == null) open else ringing
        val gone = page.everyCard.filter { !it.isAnswerable }.map { it.ref }.toSet()
        val now = (before.orEmpty() - gone - told.map { it.ref }.toSet() + told.map { it.ref }).takeLast(KEPT)
        if (now != before) prefs.edit(commit = true) { putString(NAME, Json.encodeToString(now)) }
    }

    companion object {
        const val NAME = "cardsTold"
        private const val KEPT = 1000
    }
}
