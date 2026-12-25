package com.ericedouard.life.thread

import androidx.compose.runtime.Immutable
import com.ericedouard.life.answers.RequestForOwnerGroup.ENDING
import com.ericedouard.life.answers.RequestForOwnerGroup.YOUR_MOVE
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.isBrokenSetup
import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** The thread as it is drawn, oldest first: his asks with Life's answers, an agent's late replies where they came, and
 * the cards of the newest page, with the day each one starts. Pure. */
class ThreadTimeline private constructor(val lines: List<Line>) {
    sealed interface Line {
        val key: String
        /** The day it starts, in its own zone; null when the line above is of the same day. */
        val day: LocalDate?

        /** `response` is the exchange its answer is drawn from: null when a later ask shows the answer of both. */
        @Immutable
        data class Turn(val entry: ThreadEntry, val origin: ThreadEntry?, val response: ThreadEntry?, override val day: LocalDate?) : Line {
            override val key get() = entry.id
            /** A late reply, or a notice of Life's own, has no words of his. */
            val hasQuestion: Boolean get() = origin == null && entry.isAsked

            /** Whether anything of Life's stands under his words. With nothing there, his next words follow them closely. */
            fun showsLife(live: LiveAnswer?, isWorking: Boolean): Boolean = origin != null || response != null && (
                isWorking || !response.answer.isNullOrBlank() || response.phase == ThreadEntry.Phase.Failed || response.phase == ThreadEntry.Phase.Stopped ||
                    live?.runs?.isNotEmpty() == true || live?.isCutOff == true || response.handed.any { it.standing != null } ||
                    response.memoryReceipt?.isEmpty == false
                )
        }

        data class Card(val card: RequestThreadItem, override val day: LocalDate?) : Line {
            override val key get() = "ask-${card.ref}"
        }
    }

    /** The newest turn: his last ask or a reply after it. */
    val latest: String? get() = lines.lastOrNull { it is Line.Turn }?.key

    companion object {
        /** Never a row: his own steps and whether one is done are Life's to bring up, and broken setup is the line above. */
        private val RequestThreadItem.isRow: Boolean
            get() = card?.let { it.group != YOUR_MOVE && it.group != ENDING && !it.isBrokenSetup } ?: true

        /** `entries` oldest first; `late` gives the replies that came later to an entry of Life's. */
        fun of(entries: List<ThreadEntry>, late: Map<Int, List<ThreadEntry>>, cards: List<RequestThreadItem>, zone: ZoneId): ThreadTimeline {
            val turns = (entries.map { Line.Turn(it, null, it, null) } +
                entries.flatMap { origin -> origin.entry?.let { late[it] }.orEmpty().map { Line.Turn(it, origin, it, null) } })
                .sortedBy { it.entry.at }.toMutableList()
            // Where the answer of each entry is drawn: an ask that shares it moves it below itself.
            val answers = mutableMapOf<Int, Int>()
            for (index in turns.indices) {
                val turn = turns[index]
                if (turn.origin != null) continue
                turn.entry.entry?.let { answers[it] = index }
                val shared = turn.entry.replyEntry ?: continue
                val previous = answers[shared]?.takeIf { it < index } ?: continue
                val response = turns[previous].response ?: continue
                turns[previous] = turns[previous].copy(response = null)
                turns[index] = turn.copy(response = response.copy(handed = response.handed + turn.entry.handed))
                answers[shared] = index
            }
            val lines = (turns.map { it.entry.at to it as Line } + cards.filter { it.isRow }.map { (it.at ?: Instant.EPOCH) to Line.Card(it, null) as Line }).sortedBy { it.first }
            var last: LocalDate? = null
            return ThreadTimeline(lines.map { (at, line) ->
                val day = at.atZone((line as? Line.Turn)?.entry?.timeZone.zoneOr(zone)).toLocalDate()
                val mark = day.takeIf { it != last }
                last = day
                when (line) {
                    is Line.Turn -> line.copy(day = mark)
                    is Line.Card -> line.copy(day = mark)
                }
            })
        }

        private fun String?.zoneOr(zone: ZoneId): ZoneId = try {
            this?.let(ZoneId::of) ?: zone
        } catch (_: DateTimeException) {
            zone
        }
    }
}
