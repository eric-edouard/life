package com.ericedouard.life.cards

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.answers.CardsSnapshot
import com.ericedouard.life.answers.DraftReadyNotification
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.SaidOutcome
import com.ericedouard.life.pairing.PairingStore
import kotlinx.serialization.json.Json

/** The cards' notifications on this phone (`SystemCardNotices`), one per card. */
interface CardNotices {
    /** The card as it is now, in its own place. `alerts`: it makes its sound, or pops up. */
    fun post(ask: RequestThreadItem, alerts: Boolean)

    /** What his answer from it did, quietly in its place: it answers nothing more. `isUnderWay`: it says only that the answer left. */
    fun say(ref: String, outcome: SaidOutcome, isUnderWay: Boolean = false)

    /** The version of each card a notification still asks, by the card's ref, or `UNDER_WAY`: never one that says an outcome. */
    fun asking(): Map<String, String>

    /** The draft-ready digest kept on the active notification for `ref`, if it was posted as a draft-ready notice. */
    fun draftReadyKept(ref: String): DraftReadyNotification.Kept? = null

    /** Takes down those of `refs`, together: what heads their stack goes with the last of it. */
    fun remove(refs: Set<String>)

    /** A push says the cards of these push ids are answered or withdrawn: those that still ask go. */
    fun removePushed(pushIds: Set<String>)

    /** Takes all of them down. */
    fun clear()

    companion object {
        /** In a version's place: his answer left, and the phone ended the app before it heard how it went. */
        const val UNDER_WAY = ""
    }
}

/** The cards this phone has seen decided, on disk among what belongs to the pairing (`PairingStore.OF_PAIRING`): refs, never
 * words. Under the pairing's lock, as `ToldStore`. Each is told at most once, and only if Life then let it ring (`pushLevel`); of those
 * that come together, after an outage or an update of his computer, only the loudest rings. */
class CardsTold(private val prefs: SharedPreferences, private val pairing: PairingStore, private val notices: CardNotices) {
    /** The service read `page`. A first look notifies nothing. */
    fun notify(pairingId: String, page: CardsSnapshot) = tell(pairingId, page, isInFront = false)

    /** The thread in front shows `page`: its new cards are told by it. Those asked in the shade stay until they are answered. */
    fun shown(pairingId: String, page: CardsSnapshot) = tell(pairingId, page, isInFront = true)

    private fun tell(pairingId: String, page: CardsSnapshot, isInFront: Boolean): Unit = synchronized(prefs) {
        if (pairing.load()?.pairingId != pairingId) return
        val before = prefs.getString(NAME, null)?.let { runCatching { Json.decodeFromString<List<String>>(it) }.getOrNull() }
        val asking = notices.asking()
        val open = page.cards.filter { it.isAnswerable }
        // No level: Life has not decided it, or could not say so this once. It is neither told nor seen, and may ring later.
        val decided = open.filter { it.pushLevel != null }
        val new = decided.filter { before != null && !isInFront && it.ref !in before && it.ref !in asking && it.pushLevel != PushLevel.NONE }
        val loudest = new.maxByOrNull { it.pushLevel!! }
        val revised = decided.filter { ask -> asking[ask.ref].let { it != null && it != ask.card?.cardVersion && it != CardNotices.UNDER_WAY } }
        // Of a revised one the words are old, and Life may keep the new ones quiet: he wrote them himself.
        val quiet = revised.filter { it.pushLevel == PushLevel.NONE }
        val gone = asking.keys - open.map { it.ref }.toSet() + quiet.map { it.ref }
        if (gone.isNotEmpty()) notices.remove(gone)
        // Posted before it is kept: a stop in between posts it again in the same place, never loses it.
        for (ask in decided) if (ask in new || (ask in revised && ask !in quiet)) notices.post(ask, alerts = ask == loudest)
        // A first look at a computer that marks none, an older one, counts them all: updated later, it marks them all at once.
        val seen = (if (before == null && decided.isEmpty()) open else decided).map { it.ref }
        // Never forgotten as it closes or is put off: a card whose Later ends, or whose chat he unmutes, is not new.
        val now = (before.orEmpty() - seen.toSet() + seen).takeLast(KEPT)
        if (now != before) prefs.edit(commit = true) { putString(NAME, Json.encodeToString(now)) }
    }

    companion object {
        const val NAME = "cardsTold"
        private const val KEPT = 1000
    }
}
