package com.ericedouard.life.heylife

/**
 * Pure port of `HeyLifeRequestEnd.swift`: tracks preview borders as instants and closes a spoken request once two
 * consecutive readings name the same stretch with words after it.
 */
class HeyLifeRequestEnd {
    data class TimedWord(val text: String, val startMs: Long, val endMs: Long)

    data class Preview(
        val askId: String,
        val words: String,
        val timed: List<TimedWord>,
        val audioStartMs: Long,
        val audioEndMs: Long,
    )

    data class Line(val stretch: Int, val text: String, val endMs: Long)

    data class Question(val lines: List<Line>, val audioStartMs: Long, val audioEndMs: Long)

    private var askId: String? = null
    private val borders = mutableListOf<Long>()
    private var lastWords = ""
    private var waiting: Question? = null
    private var named: Int? = null

    /** Records one preview; queues its lines when it brought new words spanning at least two stretches. */
    fun heard(preview: Preview) {
        if (preview.askId != askId) {
            reset()
            askId = preview.askId
        }
        val lines = linesOf(preview)
        if (lines.size > 1 && preview.words != lastWords) {
            waiting = Question(lines, preview.audioStartMs, preview.audioEndMs)
        }
        lastWords = preview.words
        if (preview.audioEndMs > (borders.lastOrNull() ?: Long.MIN_VALUE)) {
            borders += preview.audioEndMs
        }
    }

    /** Returns the newest queued question once. */
    fun next(): Question? = waiting.also { waiting = null }

    /** Clears pending state so two fresh readings must agree again. */
    fun forget() {
        waiting = null
        named = null
    }

    /** Resets borders and agreement state for a new ask or pairing change. */
    fun reset() {
        askId = null
        borders.clear()
        lastWords = ""
        waiting = null
        named = null
    }

    /**
     * Weighs the server's 1-based `last` line for `question`. Returns lines `0..<last` only when this answer and the
     * one immediately before it name the same stretch with words after it.
     */
    fun answered(last: Int?, to: Question): List<Line>? {
        val before = named
        named = null
        if (last == null || last < 1 || last >= to.lines.size) return null
        named = to.lines[last - 1].stretch
        return if (named == before) to.lines.subList(0, last).toList() else null
    }

    private fun linesOf(preview: Preview): List<Line> {
        val out = mutableListOf<Line>()
        for (word in preview.timed) {
            val stretch = borders.count { it <= word.startMs }
            val last = out.lastOrNull()
            if (last != null && last.stretch >= stretch) {
                out[out.lastIndex] = Line(last.stretch, "${last.text} ${word.text}", maxOf(last.endMs, word.endMs))
            } else {
                out += Line(stretch, word.text, word.endMs)
            }
        }
        return out
    }
}
