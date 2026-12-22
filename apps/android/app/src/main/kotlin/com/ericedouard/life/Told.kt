package com.ericedouard.life

import com.ericedouard.life.connector.ThreadItem
import com.ericedouard.life.connector.ThreadPage
import kotlinx.serialization.Serializable

/**
 * What of his thread he was already told, on screen or by a notification: the newest answered entry and the cards
 * open then. Android gets no push, so the sync service reads his thread on each cycle and notifies what is new since.
 */
@Serializable
data class Told(val entry: Int, val cards: Set<String>) {
    /** A line for a notification: an answer (or why an ask ended), or a card's title. `id` is one per item. */
    data class News(val id: Int, val text: String)

    /** `page` seen after this: the newest answer of either, the cards open now. */
    fun after(page: ThreadPage) = of(page).let { it.copy(entry = maxOf(entry, it.entry)) }

    /** What `page` holds that he was not told: answers newer than the last one told, cards not open then. */
    // ponytail: one cursor, so an entry answered after a later one was told is not notified; keep ids if asks overlap.
    fun newsOf(page: ThreadPage): List<News> = page.items.mapNotNull { item ->
        when (item) {
            is ThreadItem.Entry -> (item.answer ?: item.error)?.takeIf { item.id > entry }?.let { News(item.id, it) }
            is ThreadItem.OwnerRequest -> item.card?.takeIf { item.isAnswerable && item.ref !in cards }
                ?.let { card -> (card.title ?: card.question)?.let { News(item.ref.hashCode(), it) } }
        }
    }

    companion object {
        /** `page` as told whole: the baseline of a first look, which notifies nothing. */
        fun of(page: ThreadPage) = Told(
            entry = page.items.filterIsInstance<ThreadItem.Entry>()
                .filter { it.answer != null || it.error != null }.maxOfOrNull { it.id } ?: 0,
            cards = page.items.filterIsInstance<ThreadItem.OwnerRequest>().filter { it.isAnswerable }.map { it.ref }.toSet(),
        )
    }
}
