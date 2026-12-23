package com.ericedouard.life.thread

import com.ericedouard.life.connector.ThreadItem
import com.ericedouard.life.connector.ThreadPage
import kotlinx.serialization.Serializable

/**
 * The answers to his asks he was already told, on screen or by a notification. Kept one by one because asks overlap: a
 * later one may end first, and one that ended on an error may still get its answer.
 *
 * Only what answers him is told. A card, or a notice an agent posts by itself, may be one Life keeps quiet (a sensitive
 * subject, a muted chat), and Life does not say which on the wire yet.
 */
@Serializable
data class Told(val entries: Set<String> = emptySet()) {
    /** One notification: an answer, or why an ask ended. A later one of the same `tag` replaces it. */
    data class News(val tag: String, val text: String)

    /** `page` told after this. Only the newest are kept: the page read is the thread's newest. */
    fun after(page: ThreadPage): Told {
        val seen = of(page).entries
        return Told(((entries - seen) + seen).toList().takeLast(KEPT).toSet())
    }

    /** What `page` holds that he was not told. */
    fun newsOf(page: ThreadPage): List<News> = page.answers.filter { it.key !in entries }.map { News("$TAG${it.id}", it.ending!!) }

    companion object {
        /** How the tag of a thread notification starts: the service's own notification has none. */
        const val TAG = "thread/"
        private const val KEPT = 1000

        /** `page` as told whole: the baseline of a first look, which notifies nothing. */
        fun of(page: ThreadPage) = Told(page.answers.map { it.key }.toSet())

        private val ThreadPage.answers
            get() = items.filterIsInstance<ThreadItem.Entry>().filter { (it.words != null || it.follows != null) && it.ending != null }

        /** Life's answer, or why there is none. Blank words say nothing: an ask answered together with a later one, or
         * by a reaction alone. */
        private val ThreadItem.Entry.ending get() = answer?.takeIf { it.isNotBlank() } ?: error?.takeIf { it.isNotBlank() }

        private val ThreadItem.Entry.key get() = if (answer.isNullOrBlank()) "$id/error" else "$id/answer"
    }
}
