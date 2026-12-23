package com.ericedouard.life.dictation

/**
 * What he reads while he speaks, the iPhone's `StablePreview`: each hearing is of everything said so far, and may change its
 * mind. A word two hearings in a row agree on is settled and never changes; those after it show at once, corrected in place.
 */
class StableWords {
    private val settled = mutableListOf<String>()
    private var last = emptyList<String>()
    /** Where in `last` the word after the settled ones is: hearings join and split words, so it is not their number. */
    private var next = 0

    val shown: String
        get() {
            val open = last.drop(next)
            return (settled + open.dropLast(1) + listOfNotNull(open.lastOrNull()?.let(::unpaused)?.ifEmpty { null })).joinToString(" ")
        }

    fun take(hearing: String) {
        val now = hearing.split(BLANKS).filter { it.isNotEmpty() }
        if (now.isEmpty()) return
        val start = startIn(now)
        if (last.isEmpty() || (next >= last.size && start < now.size)) {
            last = now
            next = start
            return
        }
        if (start >= now.size) {
            // It took words back: what is settled stays. It counts only when it ends on the last settled word.
            if (start == now.size && settled.isNotEmpty() && spelled(now.last()) == spelled(settled.last())) {
                last = now
                next = start
            }
            return
        }
        val agreed = last.drop(next).zip(now.drop(start)).takeWhile { (before, after) -> spelled(before) == spelled(after) }.map { it.second }
        // A pause to think ends a hearing with a period that isn't his.
        val isAtTheEnd = start + agreed.size == now.size
        agreed.forEachIndexed { at, word -> settled += if (isAtTheEnd && at == agreed.lastIndex) unpaused(word).ifEmpty { word } else word }
        last = now
        next = start + agreed.size
    }

    /** The word after the last settled one in `words`, looked for up to two places from where it was. */
    private fun startIn(words: List<String>): Int {
        val anchor = settled.lastOrNull()?.let(::spelled) ?: return 0
        if (next == 0) return 0
        val expected = next - 1
        return listOf(0, 1, -1, 2, -2).map { expected + it }.firstOrNull { it in words.indices && spelled(words[it]) == anchor }?.plus(1)
            ?: minOf(next, words.size)
    }

    private fun unpaused(word: String) = word.trimEnd('.', ',', ';', ':')

    private fun spelled(word: String) = word.trim { !it.isLetterOrDigit() }.lowercase().ifEmpty { word }

    private companion object {
        val BLANKS = Regex("\\s+")
    }
}
