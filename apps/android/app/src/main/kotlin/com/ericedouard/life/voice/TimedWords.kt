package com.ericedouard.life.voice

/**
 * Timed-word alignment helpers matching `apps/ios/LifeWire/Sources/Wire/TimedWords.swift`.
 * Each word triple is `[startMs, endMs, utf16Length]` where `utf16Length` includes leading whitespace.
 */
object TimedWords {
    /** Maps each word triple to its non-whitespace UTF-16 `IntRange` in `text`, or `null` if malformed/mismatched. */
    fun ranges(words: List<List<Long>>, text: String): List<IntRange>? {
        if (words.isEmpty()) return null
        var from = 0
        val out = ArrayList<IntRange>(words.size)
        for (word in words) {
            if (word.size != 3 || word[2] < 0L) return null
            val length = word[2].toInt()
            if (from + length > text.length) return null
            var spacing = 0
            while (spacing < length && text[from + spacing].isWhitespace()) spacing++
            val start = from + spacing
            val end = from + length
            out += start until end
            from = end
        }
        return if (from == text.length) out else null
    }

    /** Index of the last word whose `startMs <= millis`, or `null` before the first word begins. */
    fun spokenIndex(words: List<List<Long>>, millis: Long): Int? {
        val index = words.indexOfLast { (it.firstOrNull() ?: Long.MAX_VALUE) <= millis }
        return index.takeIf { it >= 0 }
    }

    /** Start time in seconds for word `index`, clamped to `>= 0.0`, or `null` when out of bounds. */
    fun seekSeconds(words: List<List<Long>>, index: Int): Double? {
        val startMs = words.getOrNull(index)?.firstOrNull() ?: return null
        return maxOf(startMs, 0L) / 1000.0
    }
}
