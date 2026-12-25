package com.ericedouard.life.heylife

/** Fast intent and request-end reading from the paired computer (`read_hey_life_request_end`). */
sealed interface HeyLifeRequestEndReading {
    data class Request(val last: Int) : HeyLifeRequestEndReading
    data object Cancelled : HeyLifeRequestEndReading
    data object NoRequest : HeyLifeRequestEndReading
}

/**
 * Pure port of `HeyLifeRequestEnd.swift`: tracks preview borders as instants and closes or cancels a spoken request
 * once two consecutive readings agree.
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

    sealed interface Outcome {
        data class Close(val lines: List<Line>) : Outcome
        data object Cancelled : Outcome
    }

    private sealed interface Agreed {
        data class Stretch(val stretch: Int) : Agreed
        data object Cancelled : Agreed
    }

    private var askId: String? = null
    private val borders = mutableListOf<Long>()
    private var lastWords = ""
    private var waiting: Question? = null
    private var named: Agreed? = null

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
     * Weighs the server's reading for `question`:
     * - Two consecutive `Request(last)` naming the same stretch with words after it close the request there.
     * - Two consecutive `Cancelled` readings cancel the request as spoken-cancelled.
     * - `NoRequest` never cuts mid-speech; only speech-end screening decides.
     */
    fun answered(reading: HeyLifeRequestEndReading?, to: Question): Outcome? {
        val before = named
        named = null
        return when (reading) {
            is HeyLifeRequestEndReading.Request -> {
                if (reading.last < 1 || reading.last >= to.lines.size) return null
                val next = Agreed.Stretch(to.lines[reading.last - 1].stretch)
                named = next
                if (next == before) Outcome.Close(to.lines.subList(0, reading.last).toList()) else null
            }
            HeyLifeRequestEndReading.Cancelled -> {
                named = Agreed.Cancelled
                if (before == Agreed.Cancelled) Outcome.Cancelled else null
            }
            HeyLifeRequestEndReading.NoRequest, null -> null
        }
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
