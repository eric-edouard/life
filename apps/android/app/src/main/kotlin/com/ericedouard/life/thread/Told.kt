package com.ericedouard.life.thread

import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.connector.Reminder
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.connector.WireEntry
import com.ericedouard.life.shell.Tab
import java.time.Instant
import kotlinx.serialization.Serializable

/**
 * Pure notification preview rules for `thread.*` pushes (`#5207` `told_now`, `#5494` failure titles), matching
 * Swift's `ThreadNotification.swift`.
 */
object ThreadNotification {
    const val FAILED_TITLE = "Life couldn’t finish this"
    const val FAILED_BODY = "Open Life to see what happened."
    const val HIDDEN_ANSWER = "Open Life to read."
    const val HIDDEN_REMINDER_TITLE = "Private reminder"
    private const val PREVIEW_LIMIT = 180
    private const val ASK_SNIPPET_LIMIT = 110
    private const val TITLE_LIMIT = 60

    data class Preview(
        val kind: String,
        val entryId: Int,
        val title: String,
        val body: String,
        val askKey: String? = null,
        val reminder: Reminder? = null,
        val holderId: Int? = null,
        /** True when the server redacted a `#5468` hidden-subject entry so no hidden text or toast leaks. */
        val isHiddenRedacted: Boolean = false,
    ) {
        val isRunning: Boolean get() = kind == "thread.heard" && !askKey.isNullOrBlank()
    }

    /** First sentence becomes title when short (`<= 60`), single-line and followed by more text; else generic title. */
    internal fun failure(reason: String): Pair<String, String> {
        val whole = clipped(reason, PREVIEW_LIMIT)
        val stop = whole.indexOf(". ")
        if (stop <= 0 || whole.substring(0, stop).contains('\n')) return FAILED_TITLE to whole
        val first = whole.substring(0, stop)
        val rest = whole.substring(stop + 2).trim()
        if (first.isEmpty() || first.length > TITLE_LIMIT || rest.isEmpty()) return FAILED_TITLE to whole
        return first to rest
    }

    /** Builds a private preview from a `read_life_conversation(pushId)` response (`told_now` included). */
    fun of(kind: String?, page: ThreadPage): Preview? {
        val entry = page.matchedEntryId?.let { id -> page.entries.firstOrNull { it.id == id } }
            ?: page.entries.firstOrNull { it.follows == null }
            ?: page.entries.firstOrNull()
            ?: return null
        val shared = entry.replyEntry?.let { id -> page.entries.firstOrNull { it.id == id } }

        entry.reminder?.let { reminder ->
            val isHidden = reminder.title == HIDDEN_REMINDER_TITLE && entry.answer == HIDDEN_ANSWER
            if (isHidden) {
                return Preview(
                    kind = "thread.answered",
                    entryId = entry.id,
                    title = HIDDEN_REMINDER_TITLE,
                    body = HIDDEN_ANSWER,
                    reminder = reminder,
                    isHiddenRedacted = true,
                )
            }
            val said = entry.answer.orEmpty()
            val rest = if (said.startsWith(reminder.title)) said.removePrefix(reminder.title) else said
            return Preview(
                kind = "thread.answered",
                entryId = entry.id,
                title = reminder.title,
                body = clipped(plainPreview(rest), PREVIEW_LIMIT),
                reminder = reminder,
            )
        }
        entry.answer?.trim()?.takeIf { it.isNotEmpty() }?.let { answer ->
            if (answer == HIDDEN_ANSWER && entry.words == null) {
                return Preview("thread.answered", entry.id, "Life", HIDDEN_ANSWER, isHiddenRedacted = true)
            }
            val clean = plainPreview(answer)
            val preview = if (clean.isEmpty()) handedSummary(entry) ?: "Tap to read the answer." else clipped(clean, PREVIEW_LIMIT)
            return Preview("thread.answered", entry.id, "Life", preview)
        }
        entry.error?.trim()?.takeIf { it.isNotEmpty() }?.let { error ->
            val (title, body) = failure(error)
            return Preview("thread.failed", entry.id, title, body)
        }
        shared?.answer?.trim()?.takeIf { it.isNotEmpty() }?.let { answer ->
            val clean = plainPreview(answer)
            val preview = if (clean.isEmpty()) handedSummary(shared) ?: "Tap to read the answer." else clipped(clean, PREVIEW_LIMIT)
            return Preview("thread.answered", entry.id, "Life", preview, holderId = shared.id)
        }
        if (kind == "thread.failed") {
            return Preview("thread.failed", entry.id, FAILED_TITLE, FAILED_BODY)
        }
        entry.progress?.let { progress ->
            return Preview("thread.heard", entry.id, "Life heard you", clipped("${progress.verb} ${progress.what}", PREVIEW_LIMIT), askKey = entry.askKey)
        }
        entry.words?.trim()?.takeIf { it.isNotEmpty() }?.let { words ->
            return Preview("thread.heard", entry.id, "Life heard you", "“${clipped(words, ASK_SNIPPET_LIMIT)}”", askKey = entry.askKey)
        }
        return Preview("thread.heard", entry.id, "Life heard you", "On it.", askKey = entry.askKey)
    }

    /** Renders `contact` blocks cleanly (#5410) and strips other fenced blocks, tables and lightweight Markdown. */
    internal fun plainPreview(markdown: String): String {
        val parts = AnswerPart.of(markdown)
        val hasContact = parts.any { (it as? AnswerPart.Block)?.block is LifeBlock.Contact }
        if (hasContact) {
            return parts.mapNotNull { part ->
                when (part) {
                    is AnswerPart.Words -> plainMarkdown(part.markdown)
                    is AnswerPart.Block -> when (val block = part.block) {
                        is LifeBlock.Contact -> block.contacts.joinToString(", ") { "${it.name}: ${it.number}" }
                        is LifeBlock.Visual -> plainMarkdown(block.fallback)
                        else -> null
                    }
                }
            }.filter { it.isNotEmpty() }.joinToString(" ")
        }
        return plainMarkdown(markdown)
    }

    private fun plainMarkdown(markdown: String): String {
        val lines = mutableListOf<String>()
        var inFence = false
        for (raw in markdown.split('\n')) {
            val trimmed = raw.trim()
            if (trimmed.startsWith("|")) continue
            if (trimmed.startsWith("```")) {
                inFence = !inFence
                continue
            }
            if (inFence || trimmed.isEmpty()) continue
            var text = trimmed
            while (true) {
                val open = text.indexOf('[')
                val close = if (open >= 0) text.indexOf("](", open) else -1
                val paren = if (close >= 0) text.indexOf(')', close + 2) else -1
                if (open < 0 || close < 0 || paren < 0) break
                val label = text.substring(open + 1, close)
                text = text.replaceRange(open, paren + 1, label)
            }
            text = text.replace("**", "").replace("__", "").replace("`", "")
            while (text.startsWith("#") || text.startsWith(">") || text.startsWith("- ") || text.startsWith("* ")) {
                text = text.drop(if (text.startsWith("- ") || text.startsWith("* ")) 2 else 1).trim()
            }
            if (text.isNotEmpty()) lines += text
        }
        return lines.joinToString(" ").split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")
    }

    private fun handedSummary(entry: WireEntry): String? {
        val work = entry.handed.firstOrNull() ?: return null
        if (!work.running && !work.matterStatus.isNullOrEmpty()) {
            return "${work.title} (${work.matterStatus.replace('_', ' ')})"
        }
        return work.title
    }

    internal fun clipped(text: String, limit: Int): String {
        val trimmed = text.trim()
        if (trimmed.length <= limit) return trimmed
        return trimmed.take((limit - 1).coerceAtLeast(1)).trimEnd() + "…"
    }
}

/**
 * The answers to his asks he was already told, on screen or by a notification. Kept one by one because asks overlap: a
 * later one may end first, and one that ended on an error may still get its answer.
 *
 * Only what answers him is told, `told_now` pushed via `read_life_conversation(pushId)`, and the reminders he asked
 * for. A card is `CardsTold`'s.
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
        /** Wire push kind (`thread.answered`, `thread.failed`, `thread.heard`) for owner wording templates. */
        val kind: String = "thread.answered",
        /** Set when the notification represents a running ask that Stop may halt. */
        val askKey: String? = null,
        /** True when the server redacted a `#5468` hidden-subject entry. */
        val isHiddenRedacted: Boolean = false,
    )

    /** `page` told after this. Only the newest are kept: the page read is the thread's newest. */
    fun after(page: ThreadPage): Told {
        val seen = of(page).entries
        return Told(((entries - seen) + seen).toList().takeLast(KEPT).toSet())
    }

    /** Marks a single pushed key (e.g. a `#5207` `told_now` entry absent from `page.answers`) as already told. */
    fun withSeen(key: String): Told = Told(((entries - key) + key).toList().takeLast(KEPT).toSet())

    /** What `page` holds that he was not told. */
    fun newsOf(page: ThreadPage): List<News> = page.answers.filter { it.key !in entries }.map {
        val isError = it.answer.isNullOrBlank()
        val (title, body) = if (isError) ThreadNotification.failure(it.error.orEmpty()) else "Life" to it.ending!!
        News(
            tag = "$TAG${it.id}",
            text = body,
            title = title,
            context = Composer.replying(AskedFrom(tab = Tab.Life.name), it.id, it.words.orEmpty(), it.ending!!),
            kind = if (isError) "thread.failed" else "thread.answered",
        )
    }

    /** A `told_now` or pushed entry resolved via `read_life_conversation(pushId)`. */
    fun newsOfPush(kind: String?, page: ThreadPage): News? {
        val preview = ThreadNotification.of(kind, page) ?: return null
        val entry = page.entries.firstOrNull { it.id == preview.entryId }
        val key = pushKey(preview, entry)
        if (preview.kind != "thread.heard" && key in entries) return null
        return News(
            tag = if (preview.reminder != null) tagOf(preview.reminder.id) else "$TAG${preview.entryId}",
            text = preview.body,
            title = preview.title,
            context = if (preview.isHiddenRedacted) AskedFrom(tab = Tab.Life.name) else Composer.replying(
                AskedFrom(tab = Tab.Life.name),
                preview.entryId,
                entry?.words.orEmpty(),
                entry?.ending.orEmpty(),
            ),
            reminder = preview.reminder,
            kind = preview.kind,
            askKey = preview.askKey,
            isHiddenRedacted = preview.isHiddenRedacted,
        )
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

        /** Single key shared by `newsOfPush` and `ToldStore.notifyPush` so deduplication stays exact. */
        internal fun pushKey(preview: ThreadNotification.Preview, entry: WireEntry?): String {
            val reminder = entry?.reminder ?: preview.reminder
            return if (reminder != null) "$RING${reminder.id}/${reminder.revision}/${reminder.ring}"
            else "${preview.entryId}/${if (preview.kind == "thread.failed") "error" else "answer"}"
        }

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
