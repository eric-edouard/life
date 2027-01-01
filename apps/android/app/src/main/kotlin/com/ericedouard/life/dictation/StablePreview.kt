package com.ericedouard.life.dictation

import kotlin.math.abs

/**
 * What he reads while he speaks (iOS `StablePreview`): words two hearings in a row agree on are kept and never change
 * again, so earlier text never jumps; the newest show at once and are corrected in place until then.
 */
internal class StablePreview {
    private val committed = mutableListOf<String>()
    private var previous = emptyList<String>()

    /** Where `previous` goes on after the last committed word. */
    private var consumed = 0

    val shown: String
        get() {
            val tail = previous.drop(consumed)
            val last = tail.lastOrNull()?.trimEnd(*PAUSES).orEmpty()
            return (committed + tail.dropLast(1) + listOf(last).filter { it.isNotEmpty() }).joinToString(" ")
        }

    fun ingest(hypothesis: String) {
        val current = hypothesis.split(SPACES).filter { it.isNotEmpty() }
        if (current.isEmpty()) return
        if (previous.isEmpty()) {
            previous = current
            return
        }
        val start = alignedStart(current)
        if (start >= current.size) {
            // Cut short of what is kept already: only an end on the last kept word moves on.
            if (start == current.size && committed.isNotEmpty() && spelling(current.last()) == spelling(committed.last())) {
                previous = current
                consumed = start
            }
            return
        }
        val agreed = previous.drop(consumed).zip(current.drop(start)).takeWhile { (a, b) -> spelling(a) == spelling(b) }
        agreed.forEachIndexed { index, (_, word) ->
            // A pause to think ends the newest word with a period it may lose.
            val isNewest = start + index == current.lastIndex
            committed += if (isNewest) word.trimEnd(*PAUSES).ifEmpty { word } else word
        }
        previous = current
        consumed = start + agreed.size
    }

    /** Where `words` goes on after the last committed word, two places off at most. */
    private fun alignedStart(words: List<String>): Int {
        if (committed.isEmpty() || consumed == 0) return 0
        val expected = consumed - 1
        val anchor = spelling(committed.last())
        val at = (expected - 2..expected + 2).filter { it in words.indices && spelling(words[it]) == anchor }
            .minByOrNull { abs(it - expected) * 2 - if (it > expected) 1 else 0 }
        return at?.plus(1) ?: minOf(consumed, words.size)
    }

    private companion object {
        val SPACES = Regex("\\s+")
        val PAUSES = charArrayOf('.', ',', ';', ':')

        val EDGES = Regex("^\\p{P}+|\\p{P}+$")

        fun spelling(word: String) = word.replace(EDGES, "").lowercase().ifEmpty { word }
    }
}
