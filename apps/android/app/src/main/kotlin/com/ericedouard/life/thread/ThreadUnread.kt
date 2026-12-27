package com.ericedouard.life.thread

import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.thread.ThreadTimeline.Line
import java.time.Instant

/** What Life said since he last read the thread on this phone (`ThreadModel.readThrough`): the iPhone's `ThreadUnread.swift`. */
data class ThreadUnread(
    /** The oldest unread line, and where it stands among the lines drawn. */
    val first: String,
    val index: Int,
    /** When Life said it. */
    val since: Instant,
    val count: Int,
) {
    companion object {
        fun of(lines: List<Line>, readThrough: Instant): ThreadUnread? {
            val unread = lines.indices.mapNotNull { index -> lifeSpokeAt(lines, index)?.takeIf { it > readThrough }?.let { index to it } }
            return unread.firstOrNull()?.let { (index, since) -> ThreadUnread(lines[index].key, index, since, unread.size) }
        }

        /** When Life last said something. */
        fun lifeLastSpokeAt(lines: List<Line>): Instant? = lines.indices.mapNotNull { lifeSpokeAt(lines, it) }.maxOrNull()

        /** When Life said this line's words: null while it says nothing, for an ask that failed, and for what he already settled. */
        private fun lifeSpokeAt(lines: List<Line>, index: Int): Instant? = when (val line = lines[index]) {
            is Line.Turn -> {
                val reminder = line.entry.reminder
                if (reminder != null) line.entry.at.takeIf { reminder.state == Reminder.State.WAITING }
                else line.response?.takeIf { it.phase == ThreadEntry.Phase.Answered && !it.answer.isNullOrEmpty() }?.let { it.answeredAt ?: it.at }
            }
            is Line.Card -> line.card.at.takeIf { line.card.state == RequestThreadItem.State.NEEDS_YOU && !isPartOfAnswer(lines, index, line.card) }
        }

        /** One under the answer that names it is part of that answer. */
        private fun isPartOfAnswer(lines: List<Line>, index: Int, card: RequestThreadItem): Boolean {
            val answer = lines.subList(0, index).lastOrNull { it is Line.Turn }.let { (it as? Line.Turn)?.response?.answer } ?: return false
            return listOfNotNull(card.ref, card.card?.replaces).any(answer::contains)
        }
    }
}
