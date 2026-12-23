package com.ericedouard.life.thread

import com.ericedouard.life.connector.ThreadItem
import com.ericedouard.life.connector.ThreadPage
import kotlinx.serialization.Serializable

/**
 * What of his thread he was already told, on screen or by a notification: each ended entry, and the cards open then.
 * Entries are kept one by one because asks overlap: a later one may end first, and one that ended on an error may
 * still get its answer.
 */
@Serializable
data class Told(val entries: Set<String> = emptySet(), val cards: Set<String> = emptySet()) {
    /** One notification: an answer (or why an ask ended), or a card's title. A later one of the same `tag` replaces it. */
    data class News(val tag: String, val text: String)

    /** `page` told after this. Only the newest entries are kept: the page read is the thread's newest. */
    fun after(page: ThreadPage): Told {
        val seen = of(page)
        return seen.copy(entries = ((entries - seen.entries) + seen.entries).toList().takeLast(KEPT).toSet())
    }

    /** What `page` holds that he was not told. */
    fun newsOf(page: ThreadPage): List<News> = page.items.mapNotNull { item ->
        when (item) {
            is ThreadItem.Entry -> item.ending?.takeIf { item.key !in entries }?.let { News("$ENTRY${item.id}", it) }
            is ThreadItem.OwnerRequest -> item.takeIf { it.isTold && it.ref !in cards }
                ?.let { it.card?.title ?: it.card?.question }?.let { News("$CARD${item.ref}", it) }
        }
    }

    companion object {
        /** How a thread notification's tag starts, and a card's: the service's own notification has none. */
        const val THREAD = "thread/"
        const val CARD = "${THREAD}card/"
        private const val ENTRY = "${THREAD}entry/"
        private const val KEPT = 1000

        /** `page` as told whole: the baseline of a first look, which notifies nothing. */
        fun of(page: ThreadPage) = Told(
            entries = page.items.filterIsInstance<ThreadItem.Entry>().filter { it.ending != null }.map { it.key }.toSet(),
            cards = page.items.filterIsInstance<ThreadItem.OwnerRequest>().filter { it.isTold }.map { it.ref }.toSet(),
        )

        /** Life's answer, or why there is none. Blank words say nothing: an ask answered together with a later one, or
         * by a reaction alone. */
        private val ThreadItem.Entry.ending get() = answer?.takeIf { it.isNotBlank() } ?: error?.takeIf { it.isNotBlank() }

        private val ThreadItem.Entry.key get() = if (answer.isNullOrBlank()) "$id/error" else "$id/answer"

        /** An open card an agent asks. Life's own checks wait in the thread and push nothing, as on the iPhone. */
        private val ThreadItem.OwnerRequest.isTold get() = isAnswerable && card?.group == "agent question"
    }
}
