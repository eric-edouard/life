package com.ericedouard.life.thread

import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.connector.Reminder
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.connector.WireEntry
import com.ericedouard.life.shell.Tab
import java.time.Instant
import kotlinx.serialization.Serializable

/**
 * The answers to his asks he was already told, on screen or by a notification. Kept one by one because asks overlap: a
 * later one may end first, and one that ended on an error may still get its answer.
 *
 * Only what answers him is told, and the reminders he asked for. A card is `CardsTold`'s; a notice an agent posts by itself
 * may be one Life keeps quiet, and Life does not say which on the wire yet.
 */
@Serializable
data class Told(val entries: Set<String> = emptySet()) {
    /** One notification: an answer, or why an ask ended. A later one of the same `tag` replaces it. */
    data class News(
        val tag: String, val text: String, val title: String = "Life",
        /** The entry a reply to it names, as `Composer.replying` writes it. */
        val context: AskedFrom = AskedFrom(),
        /** The ring it is, which Done and Later answer. */
        val reminder: Reminder? = null,
        /** True when this reminder sounds on the alarm channel (`USAGE_ALARM`), bypassing silent mode. */
        val isAlarm: Boolean = false,
    )

    /** `page` told after this. Only the newest are kept: the page read is the thread's newest. */
    fun after(page: ThreadPage): Told {
        val seen = of(page).entries
        return Told(((entries - seen) + seen).toList().takeLast(KEPT).toSet())
    }

    /** Marks a single locally sounded ring `(id, revision, ring)` told before it sounds so `ringsOf` skips it. */
    fun withRingTold(ring: Reminder): Told {
        val key = "$RING${ring.id}/${ring.revision}/${ring.ring}"
        return Told(((entries - key) + key).toList().takeLast(KEPT).toSet())
    }

    /** What `page` holds that he was not told. */
    fun newsOf(page: ThreadPage): List<News> = page.answers.filter { it.key !in entries }.map {
        News("$TAG${it.id}", it.ending!!, context = Composer.replying(AskedFrom(tab = Tab.Life.name), it.id, it.words.orEmpty(), it.ending!!))
    }

    /** The reminders that ring in `page` and that he was not told: one stands in the shade until he answers it, the thread in front or not. */
    fun ringsOf(page: ThreadPage, now: Instant): List<News> =
        page.rings.filter { (entry, ring) -> ring.state == Reminder.State.WAITING && !ring.isOver(now) && entry.key !in entries }.map { (entry, ring) ->
            val rest = entry.answer.orEmpty().removePrefix(ring.title).trim()
            News(
                tagOf(ring.id), rest, ring.title,
                Composer.replying(AskedFrom(tab = Tab.Life.name), entry.id, "", entry.answer.orEmpty()), ring,
            )
        }

    /** Whether this very ring was told before: his Undo or a change of its words shows it again, and it never sounds twice. */
    fun hasRung(ring: Reminder): Boolean = entries.any { it.startsWith("$RING${ring.id}/") && it.endsWith("/${ring.ring}") }

    companion object {
        /** How the tag of a thread notification starts: the service's own notification has none. */
        const val TAG = "thread/"
        /** How a reminder's starts: it stays when the thread is read. */
        const val RING = "reminder/"

        fun tagOf(reminder: String) = "$RING$reminder"

        /** The reminders `page` shows answered, or over: nothing is left to ask. */
        fun answeredIn(page: ThreadPage): List<String> = page.rings.filter { (_, ring) -> ring.state != Reminder.State.WAITING }.map { (_, ring) -> ring.id }
        private const val KEPT = 1000

        /** `page` as told whole: the baseline of a first look, which notifies nothing. */
        fun of(page: ThreadPage) = Told((page.answers + page.rings.map { it.first }).map { it.key }.toSet())

        private val ThreadPage.answers
            get() = entries.filter { it.reminder == null && (it.words != null || it.follows != null) && it.ending != null }

        private val ThreadPage.rings get() = entries.mapNotNull { entry -> entry.reminder?.let { entry to it } }

        /** Life's answer, or why there is none. Blank words say nothing: an ask answered together with a later one, or
         * by a reaction alone. */
        private val WireEntry.ending get() = answer?.takeIf { it.isNotBlank() } ?: error?.takeIf { it.isNotBlank() }

        private val WireEntry.key get() = if (reminder != null) "$RING${reminder.id}/${reminder.revision}/${reminder.ring}" else if (answer.isNullOrBlank()) "$id/error" else "$id/answer"
    }
}
