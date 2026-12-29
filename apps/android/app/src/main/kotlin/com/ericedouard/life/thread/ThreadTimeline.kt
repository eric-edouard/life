package com.ericedouard.life.thread

import androidx.compose.runtime.Immutable
import com.ericedouard.life.answers.RequestForOwnerGroup.ENDING
import com.ericedouard.life.answers.RequestForOwnerGroup.VOICE
import com.ericedouard.life.answers.RequestForOwnerGroup.YOUR_MOVE
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.isBrokenSetup
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.LifeBlock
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
        data class Turn(
            val entry: ThreadEntry,
            val origin: ThreadEntry?,
            val response: ThreadEntry?,
            override val day: LocalDate?,
            val isAnsweredAbove: Boolean = false,
            val isUnderItsQuestions: Boolean = false,
            val isPendingPress: Boolean = false,
        ) : Line {
            override val key get() = entry.id
            /** A late reply, a notice of Life's own, or an answer sitting directly under its question block has no bubble of his. */
            val hasQuestion: Boolean get() = origin == null && entry.isAsked && !isAnsweredAbove

            /** Quiet right-aligned pendant button line shown above every press turn, live or in history. */
            val hasPressLine: Boolean get() = origin == null && entry.pressId != null

            val hasPressStep get() = isPendingPress && response?.pressStep != null

            /** Whether anything of Life's stands under his words. With nothing there, his next words follow them closely. */
            fun showsLife(live: LiveAnswer?, isWorking: Boolean): Boolean = origin != null || response != null && (
                isWorking || hasPressStep || response.isPendantPaused || response.isTimedOutPress || !response.answer.isNullOrBlank() || response.phase == ThreadEntry.Phase.Failed || response.phase == ThreadEntry.Phase.Stopped ||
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

    /** True when `workingId` sits as a contiguous reply turn directly beneath the question turn at `turnAt`. */
    fun hasReplyDirectlyBelow(turnAt: Int, workingId: String): Boolean {
        var next = turnAt + 1
        while (next < lines.size) {
            val turn = (lines[next] as? Line.Turn)?.takeIf { it.isUnderItsQuestions } ?: break
            if (turn.response?.id == workingId || turn.entry.id == workingId) return true
            next += 1
        }
        return false
    }

    /** The question turn directly above `replyAt` when `lines[replyAt]` is one of its contiguous `isUnderItsQuestions` replies. */
    fun questionTurnAbove(replyAt: Int): Line.Turn? {
        val current = lines.getOrNull(replyAt) as? Line.Turn ?: return null
        if (!current.isUnderItsQuestions) return null
        var prev = replyAt - 1
        while (prev >= 0 && (lines[prev] as? Line.Turn)?.isUnderItsQuestions == true) prev -= 1
        return lines.getOrNull(prev) as? Line.Turn
    }

    companion object {
        /** Never a row: his own steps, ending checks, broken setup, and voices (folded into `VoicesRow`, matching iOS `CardRow.swift`). */
        private val RequestThreadItem.isRow: Boolean
            get() = card?.let { it.group != YOUR_MOVE && it.group != ENDING && it.group != VOICE && !it.isBrokenSetup } ?: true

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
            for (index in 1 until turns.size) {
                if (turns[index].origin != null || turns[index - 1].origin != null) continue
                val asked = turns[index].entry.answersQuestionsOf ?: continue
                val above = turns[index - 1]
                val isAnsweredAbove = above.entry.entry == asked ||
                    (above.isAnsweredAbove && above.entry.answersQuestionsOf == asked && above.response?.phase != ThreadEntry.Phase.Answered)
                val isUnderItsQuestions = above.entry.entry == asked ||
                    (above.isUnderItsQuestions && above.entry.answersQuestionsOf == asked)
                turns[index] = turns[index].copy(isAnsweredAbove = isAnsweredAbove, isUnderItsQuestions = isUnderItsQuestions)
            }
            val rowCards = cards.filter { it.isRow }
            // Hide a closed parent card only when its remainder child is actually in what is drawn.
            val drawnRefs = rowCards.mapTo(mutableSetOf()) { it.ref }
            val hiddenParents = rowCards.mapNotNull { c ->
                val parent = (c.card ?: c.asked)?.remainderOf ?: return@mapNotNull null
                parent.takeIf { c.ref in drawnRefs && c.closed?.withdrawn == null }
            }.toSet()
            val visibleCards = rowCards.filter { it.isAnswerable || it.ref !in hiddenParents }
            val lines = (turns.map { it.entry.at to it as Line } + visibleCards.map { (it.at ?: Instant.EPOCH) to Line.Card(it, null) as Line }).sortedBy { it.first }
            // A request the answer above already draws in an `items` block stands there alone, as on iOS. One replaced since
            // is drawn as its replacement only while this phone holds it.
            val held = cards.associateBy { it.ref }
            val remainderByParent = cards.mapNotNull { c -> (c.card ?: c.asked)?.remainderOf?.let { it to c.ref } }.toMap()
            var listed = emptySet<String>()
            val shown = lines.filter { (_, line) ->
                when (line) {
                    is Line.Turn -> true.also { listed = line.listedRefs().map { RequestThreadItem.latestRef(it, held::get, remainderByParent::get) }.toSet() }
                    is Line.Card -> line.card.ref !in listed
                }
            }
            var last: LocalDate? = null
            return ThreadTimeline(shown.map { (at, line) ->
                val day = at.atZone((line as? Line.Turn)?.entry?.timeZone.zoneOr(zone)).toLocalDate()
                val mark = day.takeIf { it != last }
                last = day
                when (line) {
                    is Line.Turn -> line.copy(day = mark)
                    is Line.Card -> line.copy(day = mark)
                }
            })
        }

        private fun Line.Turn.listedRefs(): Set<String> {
            val answer = response?.takeIf { it.phase == ThreadEntry.Phase.Answered }?.answer ?: return emptySet()
            return AnswerPart.of(answer).flatMap { ((it as? AnswerPart.Block)?.block as? LifeBlock.Items)?.refs.orEmpty() }.toSet()
        }

        private fun String?.zoneOr(zone: ZoneId): ZoneId = try {
            this?.let(ZoneId::of) ?: zone
        } catch (_: DateTimeException) {
            zone
        }
    }
}
